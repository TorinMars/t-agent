// The steward of T-Attention (docs/design/attention-steward.md): set-up with a real chat session row, the state and its sync, the commands and who
// may call them, every refusal, the wake-ups. A real database in a temporary data folder and the real sessions of routes/terminal.js; only the
// message service (nothing is typed, no Claude starts) and the timers are stand-ins.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-steward-'));
process.env.TAGENT_HOME = dataDir;
process.env.CLAUDE_CONFIG_DIR = path.join(dataDir, 'claude-home');

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const db = require('../db');
const { createAttentionService } = require('../services/attention');
const { createAttentionRoutes } = require('../routes/attention');
const assigneeStore = require('../services/attention-assignees');
const { createAttentionCommands, createItemsPort } = require('../services/attention-commands');
const { allowsHomeRequest } = require('../services/attention-main');
const { ensureSingleUser } = require('../services/single-user');
const stewardModule = require('../services/attention-steward');
const rules = require('../lib/steward-rules');
const cli = require('../scripts/t-attention');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const SESSION = { instance: 'engine-a', task: 3, terminal: 't-1' };
const REPORT = { conclusion: 'It works.', needs: ['Look'] };

function fakeMessages() {
  const fake = { sent: [], runs: new Map(), serial: 0, sessions: [], engines: [{ instance_id: 'engine-a' }] };
  fake.service = {
    async check() {},
    async send(who, body, options) {
      fake.serial += 1;
      const id = `sm_${String(fake.serial).padStart(16, '0')}`;
      fake.sent.push({ who, body, options, id });
      fake.runs.set(id, { state: 'waiting' });
      return { run_id: id, state: 'waiting', target: {} };
    },
    async status(who, id) { const run = fake.runs.get(id); return run ? { id, ...run } : null; },
    async cancel(who, id) { fake.runs.set(id, { state: 'cancelled' }); return { id, state: 'cancelled' }; },
    async list() { return { engines: fake.engines, sessions: fake.sessions }; },
  };
  return fake;
}

async function setup(t, { main = () => null } = {}) {
  for (const table of ['attention_events', 'attention_items']) db.prepare(`DELETE FROM ${table}`).run();
  db.prepare("DELETE FROM system_state WHERE key IN ('attention_steward_v1', 'attention_assignees_v1')").run();
  const service = createAttentionService({ db });
  const assignees = assigneeStore.createAttentionAssignees({ db, identity: () => ({ instance_id: 'engine-a' }) });
  const messages = fakeMessages();
  const port = createItemsPort({ service, instance: () => 'engine-a', session: id => (assignees.get(id) || {}).session || null });
  const commands = createAttentionCommands({ assignees, messages: messages.service, items: port, log: { warn() {} } });
  const clock = { now: Date.parse('2026-12-28T00:00:00Z') };
  const timers = [];
  const logs = [];
  const folder = path.join(dataDir, 'steward');
  const steward = stewardModule.createAttentionSteward({
    db, service, commands: () => commands, assignees: () => assignees, messages: () => messages.service, main, instance: () => 'engine-a',
    owner: () => ensureSingleUser(db).login, folder: () => folder, now: () => clock.now, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer() {}, log: { warn: line => logs.push(line) },
  });
  steward.start();
  t.after(() => steward.stop());
  const routes = createAttentionRoutes({ service, assignees, commands, steward: () => steward });
  const app = express();
  app.use('/api/attention', routes.bearer);
  app.use('/api/attention', (req, res, next) => { req.session = { user: { login: ensureSingleUser(db).login } }; next(); }, express.json(), routes.router);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { routes.closeStreams(); server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, body, token) => {
    const response = await fetch(`${base}/api/attention${route}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const setUp = async body => (await call('POST', '/steward/setup', body || {})).body.steward;
  const tokenOf = (task, terminal) => service.issueTerminalToken({ taskId: task, terminalId: terminal }).token;
  const stewardToken = state => tokenOf(state.session.task, state.session.terminal);
  // The delayed wake-up fires; what it sends is awaited.
  const fire = async () => { for (const timer of timers.splice(0)) timer.fn(); await new Promise(resolve => setTimeout(resolve, 20)); };
  return { service, assignees, messages, commands, steward, base, call, setUp, tokenOf, stewardToken, clock, timers, logs, folder, fire };
}

const taskRow = id => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
const chatRow = (task, terminal) => db.prepare('SELECT * FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(task, terminal);

test('set-up: the folder, the session, the state, the brief; twice changes nothing; a gone session is made again', async t => {
  const { call, service, setUp, folder } = await setup(t);
  assert.deepEqual((await call('GET', '/steward')).body.steward, { set_up: false, session: null, enabled: false, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, permission_mode: 'default', bypass_blocked: null, state: 'missing', home: 'engine-a' });
  assert.equal((await call('PATCH', '/steward', { tidy: false })).body.error, 'STEWARD_NOT_SET_UP');
  for (const body of [{ brief_time: '9:00' }, { model: 'a b' }, { tidy: 'yes' }]) assert.equal((await call('POST', '/steward/setup', body)).body.error, 'VALIDATION_FAILED', JSON.stringify(body));

  const state = await setUp({ model: 'opus', brief_time: '08:30', tidy: false });
  assert.deepEqual([state.set_up, state.enabled, state.tidy, state.brief, state.model, state.state, state.session.instance], [true, true, false, { enabled: true, time: '08:30' }, 'opus', 'idle', 'engine-a']);
  const task = taskRow(state.session.task);
  assert.deepEqual([task.title, task.work_dir], ['T-Attention steward', folder]);
  const row = chatRow(state.session.task, state.session.terminal);
  assert.deepEqual([row.agent, row.ui, row.title, row.work_dir], ['claude', 'chat', 'Steward', folder]);
  const chat = JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(`claude_chat_v1:${state.session.task}:${state.session.terminal}`).value);
  assert.deepEqual([chat.model, chat.permission_mode], ['opus', 'default']);
  assert.equal(fs.readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8'), rules.rulesText());
  assert.equal(fs.readFileSync(path.join(folder, '.claude', 'settings.json'), 'utf8'), rules.settingsJson());
  assert.ok(fs.statSync(path.join(folder, 't-attention')).mode & 0o100);
  assert.ok(fs.readFileSync(path.join(folder, 'tcli'), 'utf8').includes('tcli.js'));

  const brief = service.getByRef('steward:brief');
  assert.deepEqual([brief.title, brief.schedule.rule, brief.then_action.kind, brief.then_action.terminal_id, brief.then_action.text], ['Daily brief', { freq: 'daily', time: '08:30' }, 'prompt', state.session.terminal, rules.BRIEF_PROMPT]);

  assert.deepEqual(await setUp({ model: 'haiku' }), state);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_terminals WHERE task_id = ?').get(state.session.task).n, 1);

  db.prepare('DELETE FROM task_terminals WHERE task_id = ? AND terminal_id = ?').run(state.session.task, state.session.terminal);
  assert.equal((await call('GET', '/steward')).body.steward.state, 'missing');
  const again = await setUp();
  assert.deepEqual([again.session.task, again.session.terminal !== state.session.terminal, again.tidy, again.model], [state.session.task, true, false, 'opus']);
  assert.equal(service.getByRef('steward:brief').then_action.terminal_id, again.session.terminal);
  db.prepare('UPDATE tasks SET archived_at = ? WHERE id = ?').run('2026-12-28T00:00:00Z', again.session.task);
  assert.notEqual((await setUp()).session.task, again.session.task);
});

test('the permission mode: chosen at set-up and later, validated, applied to the session, followed from inside it, applied again', async t => {
  const { call, setUp, steward, stewardToken, service } = await setup(t);
  assert.equal((await call('POST', '/steward/setup', { permission_mode: 'plan' })).body.error, 'VALIDATION_FAILED');
  const state = await setUp({ permission_mode: 'acceptEdits' });
  const { task, terminal } = state.session;
  const key = `claude_chat_v1:${task}:${terminal}`;
  const saved = () => JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get(key).value).permission_mode;
  assert.deepEqual([state.permission_mode, saved()], ['acceptEdits', 'acceptEdits']);
  for (const mode of ['plan', 'dontAsk', '', null, 1]) assert.equal((await call('PATCH', '/steward', { permission_mode: mode })).body.error, 'VALIDATION_FAILED', String(mode));
  assert.equal((await call('PATCH', '/steward', { permission_mode: 'bypassPermissions' })).body.steward.permission_mode, 'bypassPermissions');
  assert.equal(saved(), 'bypassPermissions');
  // What the token may not do stays refused in full permission.
  const review = service.create({ title: 'Report', report: REPORT, context: { tagent: { task_id: '7', terminal_id: 't-7' } } });
  for (const [method, route, body] of [['PATCH', `/${review.id}`, { status: 'done' }], ['DELETE', `/${review.id}`], ['POST', `/${review.id}/say`, { option: 0 }]]) {
    const answer = await call(method, route, body, stewardToken(state));
    assert.deepEqual([answer.status, answer.body.error], [403, 'STEWARD_MAY_NOT'], `${method} ${route}`);
  }
  // A change inside the conversation is followed; a mode the steward has no choice for, or another session, is not.
  steward.sessionMode(task, terminal, 'auto');
  assert.equal(steward.view().permission_mode, 'auto');
  steward.sessionMode(task, terminal, 'plan');
  steward.sessionMode(task, 't-other', 'default');
  assert.equal(steward.view().permission_mode, 'auto');
  // The session's settings differ (another engine chose): the start of the service applies the stored choice.
  db.prepare('UPDATE system_state SET value = ? WHERE key = ?').run(JSON.stringify({ permission_mode: 'default' }), key);
  steward.stop();
  steward.start();
  assert.equal(saved(), 'auto');
});

test('the rules file is rewritten at start only when its version line differs', async t => {
  const { steward, setUp, folder } = await setup(t);
  await setUp();
  const file = path.join(folder, 'CLAUDE.md');
  fs.writeFileSync(file, `${rules.VERSION_LINE}\nkept`);
  steward.writeFiles();
  assert.equal(fs.readFileSync(file, 'utf8'), `${rules.VERSION_LINE}\nkept`);
  fs.writeFileSync(file, '<!-- old -->\n');
  steward.writeFiles();
  assert.equal(fs.readFileSync(file, 'utf8'), rules.rulesText());
  // A folder of the version before is brought up to date when the service starts.
  fs.writeFileSync(file, rules.VERSION_LINE.replace(`v${rules.RULES_VERSION} `, 'v1 '));
  steward.stop();
  steward.start();
  assert.equal(fs.readFileSync(file, 'utf8'), rules.rulesText());
});

test('the reading of spoken answers: stored with the state, validated, synced; a record without it reads', async t => {
  const { call, setUp } = await setup(t);
  await setUp();
  assert.deepEqual((await call('GET', '/steward')).body.steward.voice, { read: true });
  for (const voice of [true, {}, { read: 'no' }, null]) assert.equal((await call('PATCH', '/steward', { voice })).body.error, 'VALIDATION_FAILED', JSON.stringify(voice));
  assert.deepEqual((await call('PATCH', '/steward', { voice: { read: false } })).body.steward.voice, { read: false });
  assert.deepEqual((await call('PATCH', '/steward', { tidy: false })).body.steward.voice, { read: false }, 'another choice leaves it');
  const stored = stewardModule.exportForSync({ db });
  assert.deepEqual(stored.voice, { read: false });
  const older = { ...stored, at: stored.at + 1 };
  delete older.voice;
  assert.deepEqual(stewardModule.validValue(older).voice, { read: true });
  stewardModule.importFromSync({ db }, null, { ...stored, voice: { read: true }, at: stored.at + 1 });
  assert.deepEqual((await call('GET', '/steward')).body.steward.voice, { read: true });
});

test('a spoken message gets the voice header, also as a question about a task; a typed one gets none', async t => {
  const { call, service, messages, setUp } = await setup(t);
  await setUp();
  assert.equal((await call('POST', '/steward/messages', { text: 'What waits?', via: 'voice' })).status, 202);
  assert.equal(messages.sent.at(-1).options.origin, rules.voiceHeader());
  assert.equal(messages.sent.at(-1).body.text, 'What waits?');
  assert.equal((await call('POST', '/steward/messages', { text: 'What waits?', via: 'text' })).status, 202);
  assert.equal(messages.sent.at(-1).options.origin, undefined);
  const { id } = service.create({ title: 'Port', status: 'todo' }, { actor: 'user', defaultSource: 'user' });
  await call('POST', '/steward/messages', { text: 'How far?', via: 'voice', about: id });
  assert.equal(messages.sent.at(-1).options.origin, rules.aboutHeader({ id, title: 'Port' }, { voice: true }));
});

test('the state: PATCH pauses and moves the brief, the change feed tells, tokens may not, the sync keeps the later record', async t => {
  const { call, service, base, setUp, stewardToken } = await setup(t);
  const state = await setUp();
  const abort = new AbortController();
  const stream = await fetch(`${base}/api/attention/stream`, { signal: abort.signal });
  const reader = stream.body.getReader();
  let heard = '';
  const patched = (await call('PATCH', '/steward', { enabled: false, tidy: false, brief: { time: '18:05' } })).body.steward;
  assert.deepEqual([patched.enabled, patched.tidy, patched.brief], [false, false, { enabled: true, time: '18:05' }]);
  while (!/"kind":"steward"/.test(heard)) heard += new TextDecoder().decode((await reader.read()).value);
  abort.abort();
  let brief = service.getByRef('steward:brief');
  assert.deepEqual([Boolean(brief.paused_at), brief.schedule.rule.time], [true, '18:05']);
  await call('PATCH', '/steward', { enabled: true });
  assert.equal(service.getByRef('steward:brief').paused_at, null);
  await call('PATCH', '/steward', { brief: { enabled: false }, model: 'sonnet' });
  brief = service.getByRef('steward:brief');
  assert.equal(Boolean(brief.paused_at), true);
  assert.equal((await call('GET', '/steward')).body.steward.model, 'sonnet');

  const token = stewardToken(state);
  for (const [method, route] of [['GET', '/steward'], ['PATCH', '/steward'], ['POST', '/steward/setup'], ['POST', '/steward/messages'], ['POST', '/steward/auto']]) {
    assert.equal((await call(method, route, method === 'GET' ? undefined : {}, token)).body.error, 'TOKEN_NOT_ALLOWED', `${method} ${route}`);
  }

  const mine = stewardModule.exportForSync({ db });
  assert.equal(stewardModule.aheadOfSync({ db }, 'me', { ...mine, at: mine.at - 1, tidy: true }), true);
  stewardModule.importFromSync({ db }, 'me', { ...mine, at: mine.at - 1, enabled: false });
  stewardModule.importFromSync({ db }, 'me', null);
  assert.deepEqual(stewardModule.exportForSync({ db }), mine);
  stewardModule.importFromSync({ db }, 'me', { ...mine, at: mine.at + 1, enabled: false });
  assert.equal(stewardModule.exportForSync({ db }).enabled, false);
  assert.throws(() => stewardModule.importFromSync({ db }, 'me', { at: -1 }), /INVALID_SYNC_VALUE/);
});

test('messages and auto: the headers, the refusals when off', async t => {
  const { call, service, messages, setUp } = await setup(t);
  assert.equal((await call('POST', '/steward/messages', { text: 'hi' })).body.error, 'STEWARD_NOT_SET_UP');
  const state = await setUp();
  const target = `engine-a/${state.session.task}:${state.session.terminal}`;
  const plain = await call('POST', '/steward/messages', { text: 'What waits?', via: 'text' });
  assert.deepEqual([plain.status, plain.body.run.state], [202, 'waiting']);
  assert.deepEqual([messages.sent[0].body.target, messages.sent[0].body.text, messages.sent[0].body.plain, messages.sent[0].options.origin], [target, 'What waits?', true, undefined]);
  assert.equal((await call('GET', `/assignees/runs/${plain.body.run.run_id}`)).body.state, 'waiting');
  assert.deepEqual((await call('POST', '/assignees/commands/undo', { run_id: plain.body.run.run_id })).body, { ok: true });

  const made = service.create({ title: 'Login page' });
  await call('POST', '/steward/messages', { text: 'How far?', about: made.id });
  assert.equal(messages.sent[1].options.origin, `[T-Attention: the user asks about task #${made.id} "Login page". Answer with: t-attention note ${made.id} "<your answer>", and say it here too.]`);
  await call('POST', '/steward/auto', { text: 'Fix it', tag: 'phone' });
  assert.equal(messages.sent[2].options.origin, '[T-Attention: the user gave this to "Auto", tag "phone". File it: decide whose it is and whether it continues an open task.]');
  assert.equal((await call('POST', '/steward/messages', { text: 'x', about: 9999 })).body.error, 'ITEM_NOT_FOUND');
  for (const body of [{}, { text: ' ' }, { text: 'x'.repeat(4001) }, { text: 'x', via: 'mail' }]) assert.equal((await call('POST', '/steward/auto', body)).body.error, 'VALIDATION_FAILED');
  await call('PATCH', '/steward', { enabled: false });
  for (const route of ['messages', 'auto']) assert.equal((await call('POST', `/steward/${route}`, { text: 'x' })).body.error, 'STEWARD_OFF');
  assert.equal(messages.sent.length, 3);
});

test('a question about a task is noted on it, and taken away when it does not reach the steward', async t => {
  const { call, service, messages, setUp, timers } = await setup(t);
  await setUp();
  const task = service.create({ title: 'Login page', status: 'waiting_user', ask: { question: 'Which?' } });
  timers.splice(0);
  const changes = [];
  t.after(service.onChange(change => changes.push(change)));
  const notes = () => service.events(task.id).filter(event => event.data && event.data.to === 'steward');
  const ask = async (text, via) => (await call('POST', '/steward/messages', { text, about: task.id, ...(via ? { via } : {}) })).body.run.run_id;

  const first = await ask('How far?', 'voice');
  assert.deepEqual(notes().map(event => [event.actor, event.data]), [['user', { kind: 'note', text: 'How far?', to: 'steward', via: 'voice' }]]);
  assert.deepEqual([service.get(task.id).status, service.get(task.id).attention_reason, changes.length, changes[0].previous.status], ['waiting_user', task.attention_reason, 1, 'waiting_user']);
  assert.equal(timers.length, 0);
  assert.equal((await call('POST', '/assignees/commands/undo', { run_id: first })).status, 200);
  assert.deepEqual([notes().length, service.get(task.id).status, changes.length], [0, 'waiting_user', 2]);

  await ask('Again?');
  await messages.sent.at(-1).options.onEnd({ state: 'sent' });
  assert.equal(notes().length, 1);
  await ask('Lost?');
  await messages.sent.at(-1).options.onEnd({ state: 'failed' });
  assert.deepEqual(notes().map(event => event.data.text), ['Again?']);
  await call('POST', '/steward/messages', { text: 'No task' });
  assert.equal(notes().length, 1);
});

test('assignees, send, handout and note, and who may call them', async t => {
  const { call, service, assignees, messages, setUp, stewardToken, tokenOf } = await setup(t);
  const state = await setUp();
  const token = stewardToken(state);
  const other = tokenOf(7, 't-7');
  const assignee = assignees.add({ name: 'TAGENT', session: SESSION, tags: ['phone'] });
  messages.sessions = [{ instance_id: 'engine-a', task_id: 3, terminal_id: 't-1', state: 'busy', asking: true }];
  const open = service.create({ title: 'Open one', status: 'working', context: { assignee: assignee.id } });
  service.create({ title: 'Closed one', status: 'done', context: { assignee: assignee.id } });
  const listed = await call('GET', '/assignees/overview', undefined, other);
  assert.deepEqual(listed.body.assignees, [{ id: assignee.id, name: 'TAGENT', short: 'TAG', tags: ['phone'], state: 'waiting', tasks: [{ id: open.id, status: 'working', title: 'Open one' }] }]);

  for (const [route, body] of [['/steward/send', { to: 'TAGENT', text: 'x' }], ['/steward/handout', { id: open.id, to: 'TAGENT' }]]) {
    assert.deepEqual([(await call('POST', route, body, other)).body.error, (await call('POST', route, body)).body.error], ['STEWARD_ONLY', 'STEWARD_ONLY'], route);
  }
  const sent = await call('POST', '/steward/send', { to: 'tagent', tag: 'phone', text: 'Fix the login page' }, token);
  assert.equal(sent.status, 202);
  assert.deepEqual([sent.body.filed, sent.body.item.context.command.by, sent.body.item.context.assignee, sent.body.assignee.name], ['new', 'steward', assignee.id, 'TAGENT']);
  assert.equal(messages.sent[0].options.origin, `[T-Attention: a task from the user, passed on by the steward, to TAGENT, tag "phone". It is T-Attention task #${sent.body.item.id}.]`);
  const into = await call('POST', '/steward/send', { to: assignee.id, into: open.id, text: 'Also this' }, token);
  assert.equal(into.body.filed, 'joined');
  assert.equal(messages.sent[1].options.origin, `[T-Attention: an instruction from the user, passed on by the steward, to TAGENT, for task #${open.id} "Open one".]`);
  assert.equal(service.events(open.id).find(event => event.data && event.data.kind === 'instruction').data.by, 'steward');
  const asking = service.create({ title: 'Asks', ask: { question: 'Which?' }, context: { assignee: assignee.id } });
  assert.equal((await call('POST', '/steward/send', { to: 'TAGENT', into: asking.id, text: 'Port 1' }, token)).body.error, 'STEWARD_MAY_NOT');

  const own = (await call('POST', '/', { title: 'Buy a cable' }, token)).body;
  assert.deepEqual([own.context, own.status], [{ steward_made: true }, 'todo']);
  const handed = await call('POST', '/steward/handout', { id: own.id, to: 'TAGENT' }, token);
  assert.deepEqual([handed.status, handed.body.item.context.command.by], [202, 'steward']);
  const persons = service.create({ title: 'Mine, waiting', status: 'review' });
  assert.equal((await call('POST', '/steward/handout', { id: persons.id, to: 'TAGENT' }, token)).body.error, 'STEWARD_MAY_NOT');
  assert.equal((await call('POST', '/steward/send', { to: 'nobody', text: 'x' }, token)).body.error, 'ASSIGNEE_NOT_FOUND');

  const noted = await call('POST', `/${asking.id}/note`, { text: 'It waits for a port.' }, token);
  assert.equal(noted.status, 200);
  assert.deepEqual(service.events(asking.id)[0].data, { kind: 'note', text: 'It waits for a port.', by: 'steward' });
  assert.equal(service.get(asking.id).context.tagent, undefined);
  await call('POST', `/${asking.id}/note`, { text: 'Seen.' }, other);
  assert.deepEqual(service.events(asking.id)[0].data, { kind: 'note', text: 'Seen.' });
  assert.equal((await call('POST', `/${asking.id}/note`, { text: '' }, other)).body.error, 'VALIDATION_FAILED');
  assert.equal((await call('POST', '/999/note', { text: 'x' }, other)).status, 404);
  assert.equal(allowsHomeRequest('POST', `/attention-home/5/note`), true);
  for (const [method, route] of [['GET', 'steward'], ['PATCH', 'steward'], ['POST', 'steward/setup']]) assert.equal(allowsHomeRequest(method, `/attention-home/${route}`), true, route);
});

test('the steward\'s token is refused what only the person may do', async t => {
  const { call, service, setUp, stewardToken, tokenOf } = await setup(t);
  const token = stewardToken(await setUp());
  const theirs = { context: { tagent: { task_id: '7', terminal_id: 't-7' } } };
  const review = service.create({ title: 'Report', report: REPORT, ...theirs });
  const waiting = service.create({ title: 'Asks', ask: { question: 'Which?' }, ...theirs });
  const refused = [
    ['POST', `/${waiting.id}/say`, { option: 0 }], ['POST', `/${waiting.id}/say/record`, {}], ['POST', `/${review.id}/report/checks`, { index: 0, done: true }],
    ['DELETE', `/${review.id}`], ['DELETE', `/${review.id}/`], ['POST', `/${review.id}/undoable-delete`, {}], ['DELETE', '/copies/x/1'], ['PATCH', '/copies/x/1', { status: 'done' }],
    ['POST', `/${review.id}/undo-delete`, {}], ['POST', `/${waiting.id}/snooze`, { until: '2099-01-01T10:00' }], ['POST', `/${review.id}/restore`, {}], ['POST', `/${waiting.id}/run-now`, {}],
    ['PATCH', `/${review.id}`, { status: 'done' }], ['PATCH', `/${review.id}`, { status: 'working' }], ['POST', `/${review.id}/move`, { position: 'top', status: 'done' }],
    ['PATCH', `/${review.id}`, { ask: { question: 'Sure?' } }], ['PATCH', `/${review.id}`, { report: null }], ['PATCH', `/${review.id}`, { context: null }],
    ['PATCH', `/${waiting.id}`, { status: 'working' }], ['PATCH', `/${waiting.id}`, { status: 'done' }], ['PATCH', `/${waiting.id}`, { ask: null }],
    ['PATCH', `/${waiting.id}`, { report: REPORT }], ['PATCH', `/${waiting.id}`, { context: { tagent: null } }], ['PATCH', `/${waiting.id}`, { schedule: { kind: 'once', at: '2099-01-01T10:00' } }],
    ['POST', '/', { title: 'x', schedule: { kind: 'once', at: '2099-01-01T10:00' }, then_action: { kind: 'prompt', task_id: 7, terminal_id: 't-7', text: 'yes' } }],
    ['POST', '/', { title: 'x', then_action: { kind: 'script', task_id: 7, script: 'true' } }],
    ['PATCH', `/${review.id}`, { then_action: { kind: 'script', task_id: 7, script: 'true' } }],
  ];
  for (const [method, route, body] of refused) {
    const answer = await call(method, route, body, token);
    assert.deepEqual([answer.status, answer.body.error], [403, 'STEWARD_MAY_NOT'], `${method} ${route} ${JSON.stringify(body)}`);
  }
  assert.match((await call('DELETE', `/${review.id}`, undefined, token)).body.message, /The person does that/);
  assert.deepEqual([service.get(review.id).status, service.get(waiting.id).status, Boolean(service.get(waiting.id).context.ask)], ['review', 'waiting_user', true]);
  service.upsertByRef('claude:other', { title: 'By ref', status: 'review' });
  assert.equal((await call('PUT', '/by-ref/claude:other', { status: 'done' }, token)).body.error, 'STEWARD_MAY_NOT');

  // Rewriting in the same status is its work; nothing of the task's session changes.
  const rewritten = (await call('PATCH', `/${review.id}`, { report: { conclusion: 'Again.' } }, token)).body;
  assert.deepEqual([rewritten.status, rewritten.context.tagent.terminal_id], ['review', 't-7']);
  const bare = service.create({ title: 'No session', status: 'waiting_user' });
  assert.deepEqual((await call('PATCH', `/${bare.id}`, { ask: { question: 'Go?' } }, token)).body.context.tagent, undefined);
  // Its own tasks are free, and another session is not limited.
  const own = (await call('POST', '/', { title: 'Mine', status: 'review' }, token)).body;
  assert.equal((await call('PATCH', `/${own.id}`, { status: 'done' }, token)).body.status, 'done');
  assert.equal((await call('PATCH', `/${review.id}`, { status: 'done' }, tokenOf(7, 't-7'))).body.status, 'done');
});

test('the listener task of the steward is marked and tells nobody', async t => {
  const { call, service, setUp, stewardToken, timers } = await setup(t);
  const state = await setUp();
  const token = stewardToken(state);
  const listener = (await call('PUT', '/by-ref/claude:steward-1', { title: 'Daily brief run', status: 'working' }, token)).body;
  assert.deepEqual([listener.context.steward, listener.context.tagent.terminal_id], [true, state.session.terminal]);
  const done = (await call('PUT', '/by-ref/claude:steward-1', { status: 'review' }, token)).body;
  assert.deepEqual([done.status, done.context.steward], ['review', true]);
  assert.equal(timers.length, 0);
  assert.equal((await call('PATCH', `/${done.id}`, { status: 'done' }, token)).body.status, 'done');
  // The notifications stop before they look for whom to tell.
  let asked = 0;
  const notify = require('../services/attention-notify').createAttentionNotify({ db, sessionSecret: 'x'.repeat(32), onChange: null, getOwner: () => { asked += 1; return 'owner'; }, notifiers: [], log: () => {} });
  t.after(() => notify.stop());
  const changed = item => { asked = 0; notify.handle({ kind: 'updated', item, previous: { ...item, status: 'working' } }); return asked > 0; };
  assert.deepEqual([changed({ ...done, status: 'review' }), changed({ ...done, status: 'review', context: {} })], [false, true]);
  assert.ok(service.get(done.id).context.steward);
});

test('tidy: which tasks, one message after the delay, once per entry, the limits, off when off', async t => {
  const { call, service, messages, setUp, timers, fire, clock, logs } = await setup(t);
  await setUp();
  const tagent = { task_id: '7', terminal_id: 't-7' };
  const wait = (extra = {}, context = {}) => service.create({ title: 'w', status: 'waiting_user', context: { tagent, ...context }, ...extra });
  const question = wait({}, { pending: { kind: 'question', text: 'q' } });
  const bare = wait();
  wait({}, { pending: { kind: 'permission', text: 'p' } });
  wait({}, { pending: { kind: 'error', text: 'e' } });
  wait({ source: 'access-log' });
  wait({ source: 'restart' });
  service.create({ title: 'has ask', ask: { question: 'q' } });
  service.create({ title: 'has report', report: REPORT });
  const finished = service.create({ title: 'finished', status: 'working' });
  service.update(finished.id, { status: 'review' });
  const gone = wait();
  service.update(gone.id, { status: 'working' });
  assert.deepEqual(timers.map(timer => timer.ms), [45000]);
  await fire();
  assert.equal(messages.sent.length, 1);
  assert.equal(messages.sent[0].body.text, `[T-Attention: rewrite these tasks into the stored format if their record allows it: #${question.id} (ask), #${bare.id} (ask), #${finished.id} (report).]`);
  assert.equal(messages.sent[0].body.plain, true);

  service.update(bare.id, { title: 'still waiting' });
  assert.equal(timers.length, 0);
  service.update(bare.id, { status: 'working' });
  service.update(bare.id, { status: 'waiting_user' });
  await fire();
  assert.equal(messages.sent[1].body.text, `[T-Attention: rewrite these tasks into the stored format if their record allows it: #${bare.id} (ask).]`);

  for (let i = 0; i < 25; i += 1) wait();
  await fire();
  assert.equal(messages.sent[2].body.text.match(/#\d+/g).length, 20);
  assert.match(logs.at(-1), /5 task\(s\) not sent/);
  for (let i = 0; i < 9; i += 1) { wait(); await fire(); }
  assert.equal(messages.sent.length, 12);
  wait();
  await fire();
  assert.equal(messages.sent.length, 12);
  assert.match(logs.at(-1), /over the limit \(6 since/);
  clock.now += 60 * 60 * 1000 + 1;
  wait();
  await fire();
  assert.equal(messages.sent.length, 13);

  await call('PATCH', '/steward', { tidy: false });
  wait();
  await call('PATCH', '/steward', { tidy: true, enabled: false });
  wait();
  assert.equal(timers.length, 0);
});

test('approving is gone: its routes and levels answer why, a stored or synced level is ignored', async t => {
  const { call, setUp, stewardToken } = await setup(t);
  const state = await setUp();
  const token = stewardToken(state);
  for (const action of ['allow', 'leave']) {
    const answer = await call('POST', `/steward/approvals/4f2a9c01b7de/${action}`, {}, token);
    assert.deepEqual([answer.status, answer.body.error], [410, 'STEWARD_APPROVALS_REMOVED'], action);
  }
  for (const level of ['safe', 'most']) {
    const answer = await call('PATCH', '/steward', { tidy: false, approvals: { level } });
    assert.deepEqual([answer.status, answer.body.error], [410, 'STEWARD_APPROVALS_REMOVED'], level);
  }
  assert.equal((await call('GET', '/steward')).body.steward.tidy, true);
  const off = await call('PATCH', '/steward', { approvals: { level: 'off' } });
  assert.deepEqual([off.status, 'approvals' in off.body.steward], [200, false]);

  const stored = () => JSON.parse(db.prepare("SELECT value FROM system_state WHERE key = 'attention_steward_v1'").get().value);
  const older = { ...stored(), approvals: { level: 'most' }, at: stored().at + 1, by: 'engine-b', tidy: false };
  stewardModule.importFromSync({ db }, null, older);
  assert.deepEqual([stored().tidy, 'approvals' in stored()], [false, false]);
  assert.equal(stewardModule.aheadOfSync({ db }, null, older), false);
  db.prepare("UPDATE system_state SET value = ? WHERE key = 'attention_steward_v1'").run(JSON.stringify(older));
  assert.equal('approvals' in stewardModule.exportForSync({ db }), false);
  assert.equal((await call('GET', '/steward')).status, 200);
});

test('from another engine: the state comes from the main engine, a message leaves from here', async t => {
  const session = { instance: 'engine-main', task: 5, terminal: 't-5' };
  const answers = { offline: false };
  const main = () => ({
    mode: () => 'through', owns: () => false, status: () => ({ instance_id: 'engine-main' }), onChange: () => () => {},
    handle: async () => (answers.offline ? { status: 503, body: { error: 'ATTENTION_MAIN_OFFLINE', message: 'away' } } : { status: 200, body: { steward: { set_up: true, enabled: true, session } } }),
  });
  const { call, messages } = await setup(t, { main });
  assert.equal((await call('POST', '/steward/auto', { text: 'x' })).status, 202);
  assert.equal(messages.sent[0].body.target, 'engine-main/5:t-5');
  answers.offline = true;
  assert.deepEqual([(await call('POST', '/steward/auto', { text: 'x' })).status, (await call('POST', '/steward/messages', { text: 'x' })).body.error], [503, 'ATTENTION_MAIN_OFFLINE']);
});

test('the command line', async t => {
  const { base, service, assignees, setUp, stewardToken } = await setup(t);
  const token = stewardToken(await setUp());
  assignees.add({ name: 'TAGENT', session: SESSION });
  const out = [];
  const run = args => cli.main([...args, '--url', base, '--token', token], { env: {}, print: line => out.push(line), printError: line => out.push(line) });
  assert.equal(await run(['send', '--to', 'TAGENT', 'Fix it']), 0, out.join('\n'));
  assert.match(out.at(-1), /^Task #\d+ for TAGENT: it is sent when the session is free$/);
  const made = service.create({ title: 'Mine' });
  assert.equal(await run(['handout', `#${made.id}`, '--to', 'TAGENT']), 0, out.join('\n'));
  assert.equal(await run(['note', String(made.id), 'On it.']), 0);
  assert.equal(await run(['assignees']), 0);
  assert.match(out.at(-1), /TAGENT \(TAG\) {2}session: missing\n(?: {4}#\d+ Working: .*\n)* {4}#\d+ Working: Fix it/);
  assert.doesNotMatch(out.at(-1), /Permission requests/);
  // A steward session from before approving was removed is told so.
  for (const args of [['allow', '4f2a9c01b7de'], ['leave', '4f2a9c01b7de', 'why']]) {
    assert.equal(await run(args), cli.EXIT.usage);
    assert.match(out.slice(-2).join('\n'), /the steward no longer approves permission requests\. They go to the person/);
  }
  assert.equal(await run(['send', 'x']), cli.EXIT.usage);
  assert.equal(await run(['note', '1']), cli.EXIT.usage);
});
