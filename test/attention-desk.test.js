// The desk's server side (docs/design/attention-desk.md): the stored ask and report, the report's ticks, say and hand out over the real attention
// service with a scripted stand-in for the message service, `t-attention ask` / `report`, and askOf of a stored ask.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const { createAttentionService } = require('../services/attention');
const { createAttentionRoutes } = require('../routes/attention');
const store = require('../services/attention-assignees');
const { createAttentionCommands, createItemsPort } = require('../services/attention-commands');
const { allowsHomeRequest } = require('../services/attention-main');
const { handoutText } = require('../lib/assignee-command');
const cli = require('../scripts/t-attention');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const SESSION = { instance: 'engine-a', task: 3, terminal: 't-1' };
const failure = (code, statusCode) => Object.assign(new Error(code), { code, statusCode });

// A message service whose runs the test ends by hand.
function fakeMessages() {
  const fake = { sent: [], runs: new Map(), fail: null, checkFail: null, serial: 0 };
  fake.end = async (id, state) => {
    const run = fake.runs.get(id);
    run.view = { state };
    if (run.options.onEnd) await run.options.onEnd(run.view);
  };
  fake.service = {
    async check() { if (fake.checkFail) throw fake.checkFail; },
    async send(who, body, options) {
      if (fake.fail) throw fake.fail;
      fake.serial += 1;
      const id = `sm_${String(fake.serial).padStart(16, '0')}`;
      fake.sent.push({ who, body, options, id });
      fake.runs.set(id, { view: { state: 'waiting' }, options });
      return { run_id: id, state: 'waiting', target: {} };
    },
    async status(who, id) { const run = fake.runs.get(id); return run ? { id, ...run.view } : null; },
    async cancel(who, id) {
      const run = fake.runs.get(id);
      if (run && run.view.state === 'waiting') await fake.end(id, 'cancelled');
      return run ? { id, ...run.view } : null;
    },
  };
  return fake;
}

async function setup(t) {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  t.after(() => db.close());
  const service = createAttentionService({ db });
  const assignees = store.createAttentionAssignees({ db, identity: () => ({ instance_id: 'engine-a' }) });
  const messages = fakeMessages();
  const port = createItemsPort({ service, instance: () => 'engine-a', session: id => (assignees.get(id) || {}).session || null });
  const commands = createAttentionCommands({ assignees, messages: messages.service, items: port, log: { warn() {} } });
  const routes = createAttentionRoutes({ service, assignees, commands });
  const app = express();
  app.use('/api/attention', routes.bearer);
  app.use('/api/attention', (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, express.json(), routes.router);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { routes.closeStreams(); server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${base}/api/attention${route}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const make = async (extra = {}) => (await call('POST', '/assignees', { name: 'TAGENT', session: SESSION, ...extra })).body.assignee;
  const activities = id => service.events(id).filter(event => event.type === 'activity').reverse().map(event => event.data);
  const task = (extra = {}) => service.create({ title: 'Ship the release', status: 'working', context: { tagent: { task_id: '7', terminal_id: 't-7' } }, ...extra });
  return { db, service, assignees, messages, commands, base, call, make, activities, task };
}

const ASK = { question: 'Which port?', why: 'Two are free.', options: [{ label: 'Use 3000', then: 'Nothing changes' }, { label: 'Use 3100', recommended: true }], unanswered: 'I wait.' };
const REPORT = { conclusion: 'The button works.', did: ['Fixed it'], verified: ['Unit tests'], unverified: ['A real phone'], needs: ['Tap the button', 'Reload'], outputs: [{ label: 'PR', url: 'https://example.com/1' }, { label: 'Notes' }] };

test('the stored ask: the fields it sets, the event, and removal when the task stops waiting', async t => {
  const { call, service, activities, task } = await setup(t);
  const made = task();
  const item = (await call('PATCH', `/${made.id}`, { ask: ASK })).body;
  assert.deepEqual([item.status, item.attention_reason], ['waiting_user', 'Which port?']);
  const { id, at, ...rest } = item.context.ask;
  assert.match(id, /^ask_[0-9a-f]{8}$/);
  assert.match(at, /^\d{4}-/);
  assert.deepEqual(rest, ASK);
  assert.deepEqual(activities(made.id), [{ kind: 'ask', text: 'Which port?', ask: item.context.ask }]);

  assert.equal(service.update(made.id, { status: 'working' }).context.ask, undefined);
  service.update(made.id, { ask: ASK });
  assert.equal((await call('PATCH', `/${made.id}`, { ask: null })).body.context.ask, undefined);
  service.update(made.id, { ask: { question: 'Q' }, attention_reason: 'own words' });
  assert.equal(service.get(made.id).attention_reason, 'own words');
  assert.deepEqual(service.get(made.id).context.ask.options, []);

  const created = (await call('POST', '/', { title: 'New', ask: { question: 'Go?', plan: 'a\nb' } })).body;
  assert.deepEqual([created.status, created.context.ask.plan], ['waiting_user', 'a\nb']);
  assert.equal((await call('PATCH', `/${created.id}`, { status: 'done' })).body.context, null);
});

test('the listener\'s end of a turn does not take a question back, its resume does', async t => {
  const { service, task } = await setup(t);
  const made = task({ context: {} });
  service.update(made.id, { ask: ASK });
  const stop = { status: 'review', attention_reason: 'the last reply', activity: { kind: 'turn_end', text: 'done' } };
  const after = service.update(made.id, stop);
  assert.deepEqual([after.status, after.attention_reason, Boolean(after.context.ask)], ['waiting_user', 'Which port?', true]);
  assert.equal(service.update(made.id, { status: 'working', activity: { kind: 'note', text: 'Waiting for 2 sub-agents' } }).status, 'waiting_user');
  const resumed = service.update(made.id, { status: 'working', activity: { kind: 'resumed', text: 'Claude continued' } });
  assert.deepEqual([resumed.status, resumed.context], ['working', null]);
  service.update(made.id, { report: REPORT });
  assert.equal(service.update(made.id, stop).attention_reason, 'Check 2 steps and confirm.');
});

test('the stored report: what it sets, its ticks, its errors', async t => {
  const { call, service, activities, task } = await setup(t);
  const made = task();
  const item = (await call('PATCH', `/${made.id}`, { report: REPORT })).body;
  assert.deepEqual([item.status, item.result, item.attention_reason], ['review', 'The button works.', 'Check 2 steps and confirm.']);
  assert.match(item.context.report.id, /^rp_[0-9a-f]{8}$/);
  assert.deepEqual(item.context.report.needs, [{ text: 'Tap the button', done: false }, { text: 'Reload', done: false }]);
  assert.deepEqual(item.context.report.outputs, REPORT.outputs);
  assert.equal(activities(made.id).at(-1).kind, 'report');

  const ticked = await call('POST', `/${made.id}/report/checks`, { index: 1, done: true });
  assert.deepEqual(ticked.body.item.context.report.needs.map(step => step.done), [false, true]);
  for (const body of [{ index: 2, done: true }, { index: -1, done: true }, { index: 0 }, {}]) assert.equal((await call('POST', `/${made.id}/report/checks`, body)).status, 400, JSON.stringify(body));
  assert.equal((await call('POST', '/999/report/checks', { index: 0, done: true })).body.error, 'ITEM_NOT_FOUND');
  const token = { Authorization: `Bearer ${service.createToken({ name: 'cli' }).token}` };
  assert.equal((await call('POST', `/${made.id}/report/checks`, { index: 0, done: true }, token)).status, 200);

  // It stays when the task is done or goes back to work; a new one replaces it.
  assert.ok(service.update(made.id, { status: 'done' }).context.report);
  const plain = service.update(made.id, { report: { conclusion: 'Again.\nTwice.' } });
  assert.deepEqual([plain.status, plain.result, plain.attention_reason, plain.context.report.needs], ['review', 'Again. Twice.', 'Finished. Read the report.', []]);
  const none = service.create({ title: 'x' });
  assert.deepEqual([(await call('POST', `/${none.id}/report/checks`, { index: 0, done: true })).status, (await call('POST', `/${none.id}/report/checks`, {})).body.error], [409, 'NO_REPORT']);
});

test('bad shapes and limits of ask and report are refused and nothing is written', async t => {
  const { call, service, task } = await setup(t);
  const made = task();
  const long = n => 'x'.repeat(n);
  const bad = [
    { ask: 'q' }, { ask: {} }, { ask: { question: '' } }, { ask: { question: long(301) } }, { ask: { question: 'a\nb' } }, { ask: { question: 'q', why: long(1001) } },
    { ask: { question: 'q', options: Array.from({ length: 7 }, () => ({ label: 'a' })) } }, { ask: { question: 'q', options: [{ label: long(61) }] } },
    { ask: { question: 'q', options: [{ label: 'a', then: long(201) }] } }, { ask: { question: 'q', options: [{ label: 'a', recommended: true }, { label: 'b', recommended: true }] } },
    { ask: { question: 'q', unanswered: long(301) } }, { ask: { question: 'q', plan: long(4001) } }, { ask: { question: 'q' }, status: 'review' }, { ask: { question: 'q' }, report: { conclusion: 'c' } },
    { report: {} }, { report: { conclusion: long(501) } }, { report: { conclusion: 'c', did: Array.from({ length: 9 }, () => 'a') } }, { report: { conclusion: 'c', verified: [long(201)] } },
    { report: { conclusion: 'c', needs: Array.from({ length: 13 }, () => 'a') } }, { report: { conclusion: 'c', needs: [long(301)] } }, { report: { conclusion: 'c', outputs: [{ url: 'https://x.test' }] } },
    { report: { conclusion: 'c', outputs: [{ label: 'a', url: 'javascript:alert(1)' }] } },
  ];
  for (const body of bad) {
    const answer = await call('PATCH', `/${made.id}`, body);
    assert.deepEqual([answer.status, answer.body.error], [400, 'VALIDATION_FAILED'], JSON.stringify(body).slice(0, 80));
  }
  assert.equal(service.get(made.id).status, 'working');
  service.update(made.id, { context: { files: Array.from({ length: 30 }, () => ({ path: long(1000) })) } });
  const full = await call('PATCH', `/${made.id}`, { ask: { question: 'q', plan: long(4000) } });
  assert.match(full.body.message, /context cannot exceed 32768 bytes/);
});

test('askOf of a stored ask', async () => {
  const { askOf } = await import('../lib/attention-ask.mjs');
  const item = context => ({ status: 'waiting_user', source: 'cli', context });
  const tagent = { task_id: '1', terminal_id: 't' };
  const plain = askOf(item({ tagent, ask: { question: 'Which?' }, pending: { kind: 'error', text: 'old' } }), { session: { open: true, live: false } });
  assert.deepEqual([plain.kind, plain.label, plain.text, plain.detail], ['question', 'Question', 'Which?', null]);
  assert.deepEqual(plain.actions.map(action => action.id), ['open_session', 'handled']);
  assert.equal(askOf(item(JSON.stringify({ tagent, ask: { question: 'Go?', plan: 'do it' } }))).label, 'Plan');
});

test('say: an answer goes back to work and is sent to the task\'s session', async t => {
  const { call, service, messages, activities, task, make } = await setup(t);
  const made = task();
  service.update(made.id, { ask: ASK, context: { pending: { kind: 'question', text: 'old' } } });
  const answer = await call('POST', `/${made.id}/say`, { option: 1, text: 'Please', via: 'voice' });
  assert.equal(answer.status, 202);
  const { kind, item, event, run } = answer.body;
  assert.deepEqual([kind, item.status, item.attention_reason, item.context.ask, item.context.pending, run.state], ['answer', 'working', null, undefined, undefined, 'waiting']);
  const data = activities(made.id).at(-1);
  assert.deepEqual([data.kind, data.text, data.option, data.via, data.sent_at], ['answer', 'Use 3100\nPlease', 1, 'voice', null]);
  assert.match(data.ask, /^ask_/);
  assert.equal(service.events(made.id).find(entry => entry.id === event).data.kind, 'answer');
  const sent = messages.sent[0];
  assert.equal(sent.body.target, 'engine-a/7:t-7');
  assert.equal(sent.options.origin, `[T-Attention: the user's answer for task #${made.id} "Ship the release". You asked: "Which port?".]`);
  assert.equal(sent.body.text, 'Use 3100\nPlease');
  await messages.end(run.run_id, 'sent');
  assert.match(activities(made.id).at(-1).sent_at, /^\d{4}-/);

  // The assignee's session, when the task has one.
  const assignee = await make();
  const owned = service.create({ title: 'Owned', status: 'waiting_user', context: { assignee: assignee.id, tagent: { task_id: '7', terminal_id: 't-7' } } });
  const line = (await call('POST', `/${owned.id}/say`, { text: 'Hello' })).body;
  assert.deepEqual([line.kind, line.item.status], ['instruction', 'waiting_user']);
  assert.equal(messages.sent[1].body.target, 'engine-a/3:t-1');
  assert.equal(messages.sent[1].options.origin, `[T-Attention: a command from the user to TAGENT, for task #${owned.id} "Owned".]`);
  // A removed assignee: the task's own session.
  await call('DELETE', `/assignees/${assignee.id}`);
  await call('POST', `/${owned.id}/say`, { text: 'Still there?' });
  assert.equal(messages.sent[2].body.target, 'engine-a/7:t-7');
  assert.equal(messages.sent[2].options.origin, `[T-Attention: a message from the user for task #${owned.id} "Owned".]`);
});

test('say: a report sent back, instructions, a finished task opened again, and undo', async t => {
  const { call, service, messages, activities, task } = await setup(t);
  const made = task();
  service.update(made.id, { report: REPORT });
  const back = (await call('POST', `/${made.id}/say`, { text: 'Not right', send_back: true })).body;
  assert.deepEqual([back.kind, back.item.status, back.item.attention_reason, Boolean(back.item.context.report)], ['send_back', 'working', null, true]);
  assert.deepEqual([activities(made.id).at(-1).kind, activities(made.id).at(-1).send_back], ['instruction', true]);
  assert.equal(messages.sent[0].options.origin, `[T-Attention: the user sent your report for task #${made.id} "Ship the release" back.]`);
  assert.deepEqual((await call('POST', '/assignees/commands/undo', { run_id: back.run.run_id })).body, { ok: true });
  assert.deepEqual([service.get(made.id).status, service.get(made.id).attention_reason], ['review', 'Check 2 steps and confirm.']);
  assert.equal(activities(made.id).filter(data => data.kind === 'instruction').length, 0);

  service.update(made.id, { status: 'done' });
  const completed = service.get(made.id).completed_at;
  const again = (await call('POST', `/${made.id}/say`, { text: 'One more', send_back: true })).body;
  assert.deepEqual([again.kind, again.item.status, again.item.completed_at], ['instruction', 'working', null]);
  await call('POST', '/assignees/commands/undo', { run_id: again.run.run_id });
  assert.deepEqual([service.get(made.id).status, service.get(made.id).completed_at], ['done', completed]);

  // Undo of an answer puts the question back.
  service.update(made.id, { ask: ASK });
  const askId = service.get(made.id).context.ask.id;
  const answered = (await call('POST', `/${made.id}/say`, { option: 0 })).body;
  await call('POST', '/assignees/commands/undo', { run_id: answered.run.run_id });
  const restored = service.get(made.id);
  assert.deepEqual([restored.status, restored.attention_reason, restored.context.ask.id], ['waiting_user', 'Which port?', askId]);
  // Sent already: no undo.
  const late = (await call('POST', `/${made.id}/say`, { option: 0 })).body;
  await messages.end(late.run.run_id, 'sent');
  assert.equal((await call('POST', '/assignees/commands/undo', { run_id: late.run.run_id })).body.error, 'ALREADY_SENT');
});

test('say: refusals leave the task as it was', async t => {
  const { call, service, messages, activities, task } = await setup(t);
  const made = task();
  service.update(made.id, { ask: ASK });
  for (const body of [{}, { text: ' ' }, { text: 'x'.repeat(4001) }, { option: 2 }, { option: -1 }, { option: 'a' }, { text: 'x', via: 'mail' }]) {
    assert.equal((await call('POST', `/${made.id}/say`, body)).body.error, 'VALIDATION_FAILED', JSON.stringify(body).slice(0, 40));
  }
  const alone = service.create({ title: 'Mine' });
  assert.deepEqual([(await call('POST', `/${alone.id}/say`, { text: 'x' })).status, (await call('POST', `/${alone.id}/say`, { text: 'x' })).body.error], [409, 'NO_SESSION']);
  assert.equal((await call('POST', '/999/say', { text: 'x' })).body.error, 'ITEM_NOT_FOUND');
  assert.equal((await call('POST', `/${alone.id}/say`, { option: 0 })).body.error, 'VALIDATION_FAILED');
  messages.checkFail = failure('SESSION_SHELL', 409);
  assert.equal((await call('POST', `/${made.id}/say`, { option: 0 })).body.error, 'SESSION_SHELL');
  messages.checkFail = null;
  messages.fail = failure('ENGINE_OFFLINE', 503);
  assert.equal((await call('POST', `/${made.id}/say`, { option: 0 })).body.error, 'ENGINE_OFFLINE');
  assert.deepEqual([service.get(made.id).status, Boolean(service.get(made.id).context.ask), activities(made.id).map(data => data.kind)], ['waiting_user', true, ['ask']]);
  const headers = { Authorization: `Bearer ${service.createToken({ name: 'cli' }).token}` };
  for (const route of ['say', 'handout']) assert.equal((await call('POST', `/${made.id}/${route}`, {}, headers)).body.error, 'TOKEN_NOT_ALLOWED');
});

test('hand out: an own task becomes a command task, and undo gives it back', async t => {
  const { call, service, messages, make } = await setup(t);
  const assignee = await make();
  const at = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  const own = service.create({ title: 'Water the plants', notes: 'The big ones', schedule: { kind: 'once', at } });
  const answer = await call('POST', `/${own.id}/handout`, { assignee: assignee.id });
  assert.equal(answer.status, 202);
  const { item, run } = answer.body;
  assert.deepEqual([item.status, item.schedule, item.next_at, item.title], ['working', null, null, 'Water the plants']);
  assert.deepEqual(item.context, { assignee: assignee.id, tagent: { task_id: '3', terminal_id: 't-1', instance: 'engine-a' }, command: { tag: null, via: 'text', auto: false, sent_at: null, text: 'Water the plants\n\nThe big ones' } });
  assert.equal(messages.sent[0].options.origin, `[T-Attention: a command from the user to TAGENT. It is T-Attention task #${own.id}.]`);
  assert.equal(messages.sent[0].body.text, `Water the plants\n\nThe big ones\n(Track this work on task #${own.id} instead of adding a task for it.)`);
  assert.equal((await call('POST', `/${own.id}/handout`, { assignee: assignee.id })).body.error, 'HAS_SESSION');

  assert.deepEqual((await call('POST', '/assignees/commands/undo', { run_id: run.run_id })).body, { ok: true });
  const back = service.get(own.id);
  assert.deepEqual([back.status, back.context, back.next_at, Boolean(back.schedule)], ['todo', null, own.next_at, true]);

  const sent = (await call('POST', `/${own.id}/handout`, { assignee: assignee.id })).body;
  await messages.end(sent.run.run_id, 'sent');
  assert.match(service.get(own.id).context.command.sent_at, /^\d{4}-/);

  const other = service.create({ title: 'x' });
  messages.fail = failure('ENGINE_OFFLINE', 503);
  assert.equal((await call('POST', `/${other.id}/handout`, { assignee: assignee.id })).body.error, 'ENGINE_OFFLINE');
  assert.deepEqual([service.get(other.id).status, service.get(other.id).context], ['todo', null]);
  assert.equal((await call('POST', `/${other.id}/handout`, { assignee: 'as_ffffffff' })).body.error, 'ASSIGNEE_NOT_FOUND');
  assert.equal((await call('POST', '/999/handout', { assignee: assignee.id })).body.error, 'ITEM_NOT_FOUND');
  assert.equal(handoutText('t', 'n'.repeat(9000)).length, 4000);
});

test('the main engine runs the desk\'s writes for another engine', () => {
  for (const route of ['report/checks', 'say/record', 'handout/record', 'handout/record/remove']) assert.equal(allowsHomeRequest('POST', `/attention-home/5/${route}`), true, route);
});

test('t-attention ask, report and show', async t => {
  const { base, service, task } = await setup(t);
  const made = task();
  const token = service.createToken({ name: 'cli' }).token;
  const out = [];
  const run = args => cli.main([...args, '--url', base, '--token', token], { env: {}, print: line => out.push(line), printError: line => out.push(line) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = path.join(dir, 'plan.txt');
  fs.writeFileSync(plan, 'step one\nstep two');
  assert.equal(await run(['ask', String(made.id), '--question', 'Which port?', '--why', 'Two are free.', '--option', 'Use 3000 :: Nothing changes', '--option', 'Use http://[::1] :: x', '--recommend', '2', '--unanswered', 'I wait.', '--plan-file', plan]), 0, out.join('\n'));
  const ask = service.get(made.id).context.ask;
  assert.deepEqual([ask.options, ask.plan, ask.unanswered], [[{ label: 'Use 3000', then: 'Nothing changes' }, { label: 'Use http://[::1]', then: 'x', recommended: true }], 'step one\nstep two', 'I wait.']);
  out.length = 0;
  await run(['show', String(made.id)]);
  assert.match(out.join('\n'), /Asks\n {2}Which port\?[\s\S]*2\. Use http:\/\/\[::1\] \(recommended\) - x[\s\S]*Plan:\n {4}step one/);

  out.length = 0;
  assert.equal(await run(['report', `#${made.id}`, '--conclusion', 'Done.', '--did', 'one', '--did', 'two', '--verified', 'v', '--unverified', 'u', '--needs', 'look', '--output', 'PR :: https://example.com/2', '--output', 'Notes']), 0, out.join('\n'));
  const report = service.get(made.id).context.report;
  assert.deepEqual([report.did, report.needs, report.outputs], [['one', 'two'], [{ text: 'look', done: false }], [{ label: 'PR', url: 'https://example.com/2' }, { label: 'Notes' }]]);
  out.length = 0;
  await run(['show', String(made.id)]);
  assert.match(out.join('\n'), /Report\n {2}Done\.[\s\S]*Not verified:\n {4}- u[\s\S]*\[ \] look/);

  for (const args of [['ask', '1'], ['ask', '1', '--question', 'q', '--recommend', '1'], ['report', '1'], ['report', '1', '--conclusion', 'c', '--question', 'q']]) assert.equal(await run(args), cli.EXIT.usage, args.join(' '));
  out.length = 0;
  await run(['help']);
  assert.match(out.join('\n'), /ask <id\|ref:R> --question[\s\S]*report <id\|ref:R> --conclusion/);
});

// While another engine is the main one, this engine sends the line and the main engine records it (the `record` routes).
test('say and hand out through a main engine', async t => {
  const { call, service, assignees, messages, task, make, activities } = await setup(t);
  const assignee = await make();
  const main = {
    mode: () => 'through',
    status: () => ({ instance_id: 'engine-m' }),
    handle: async ({ method, path: route, body }) => call(method, route, body),
  };
  const items = createItemsPort({ service: null, main: () => main, instance: () => 'engine-a' });
  const commands = createAttentionCommands({ assignees, messages: messages.service, items, log: { warn() {} } });
  const who = { owner: 'me', task_id: 0, terminal_id: 'page' };

  const made = task();
  service.update(made.id, { ask: ASK });
  const answered = await commands.say(who, made.id, { option: 0 });
  assert.deepEqual([answered.kind, answered.item.status, messages.sent[0].body.target], ['answer', 'working', 'engine-m/7:t-7']);
  await commands.undo(who, { run_id: answered.run.run_id });
  assert.deepEqual([service.get(made.id).status, activities(made.id).map(data => data.kind)], ['waiting_user', ['ask']]);

  const own = service.create({ title: 'Own' });
  const handed = await commands.handout(who, own.id, { assignee: assignee.id });
  assert.equal(handed.item.context.assignee, assignee.id);
  await commands.undo(who, { run_id: handed.run.run_id });
  assert.deepEqual([service.get(own.id).status, service.get(own.id).context], ['todo', null]);
});
