// Assignees and commands of T-Attention (docs/design/attention-assignees.md): the store and its merge, the message texts, the routes over the real
// attention service with a test double of the message service, join and split, undo, sending again, the change feed and `t-attention join`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const { createAttentionService } = require('../services/attention');
const { createAttentionRoutes } = require('../routes/attention');
const store = require('../services/attention-assignees');
const { createAttentionCommands, createItemsPort } = require('../services/attention-commands');
const { createSessionMessages } = require('../services/session-messages');
const { commandFields, newTaskMessage, instructionMessage } = require('../lib/assignee-command');
const cli = require('../scripts/t-attention');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const SESSION = { instance: 'engine-a', task: 3, terminal: 't-1' };

function database(t) {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  t.after(() => db.close());
  return db;
}

// A message service whose runs the test ends by hand (`idle` true: a send is delivered at once).
function fakeMessages() {
  const fake = { sent: [], runs: new Map(), idle: false, fail: null, checkFail: null, serial: 0 };
  const end = async (id, state, reason) => {
    const run = fake.runs.get(id);
    run.view = { state, ...(reason ? { reason } : {}) };
    if (run.options.onEnd) await run.options.onEnd(run.view);
  };
  fake.end = end;
  fake.service = {
    async check() { if (fake.checkFail) throw fake.checkFail; },
    async send(who, body, options) {
      if (fake.fail) throw fake.fail;
      fake.serial += 1;
      const id = `sm_${String(fake.serial).padStart(16, '0')}`;
      fake.sent.push({ who, body, options, id });
      fake.runs.set(id, { view: { state: 'waiting' }, options });
      if (fake.idle) await end(id, 'sent');
      return { run_id: id, state: 'waiting', target: {} };
    },
    async status(who, id) { const run = fake.runs.get(id); return run ? { id, ...run.view } : null; },
    async cancel(who, id) {
      const run = fake.runs.get(id);
      if (run && run.view.state === 'waiting') await end(id, 'cancelled');
      return run ? { id, ...run.view } : null;
    },
  };
  return fake;
}
const failure = (code, statusCode) => Object.assign(new Error(code), { code, statusCode });

async function setup(t) {
  const db = database(t);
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
  const make = async (extra = {}) => (await call('POST', '/assignees', { name: 'TAGENT', session: SESSION, tags: ['phone', 'ui'], ...extra })).body.assignee;
  return { db, service, assignees, messages, commands, base, call, make };
}

test('the store: defaults, validation, limits, order, tombstones', t => {
  const db = database(t);
  let clock = 1000;
  const list = store.createAttentionAssignees({ db, identity: () => ({ instance_id: 'engine-a' }), now: () => (clock += 1) });
  const first = list.add({ name: ' TBROWSER ', session: { ...SESSION, extra: 1 } });
  assert.match(first.id, /^as_[0-9a-f]{8}$/);
  assert.deepEqual([first.name, first.short, first.session, first.tags, first.order], ['TBROWSER', 'TBR', SESSION, [], 1]);
  assert.equal(list.add({ name: '\u8d1f\u8d23\u4eba', session: SESSION }).short, '\u8d1f\u8d23');
  const code = value => ({ code: value });
  assert.throws(() => list.add({ name: 'tbrowser', session: SESSION }), code('NAME_TAKEN'));
  for (const bad of [{ name: '', session: SESSION }, { name: 'x'.repeat(25), session: SESSION }, { name: 'a\nb', session: SESSION }, { name: 'ok' }, { name: 'ok', session: { instance: 'a', task: 0, terminal: 't' } },
    { name: 'ok', session: SESSION, short: 'abcde' }, { name: 'ok', session: SESSION, tags: ['a', 'A'] }, { name: 'ok', session: SESSION, tags: ['x'.repeat(13)] }, { name: 'ok', session: SESSION, tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }]) {
    assert.throws(() => list.add(bad), code('VALIDATION_FAILED'), JSON.stringify(bad));
  }
  for (let i = 0; i < 10; i += 1) list.add({ name: `n${i}`, session: SESSION });
  assert.throws(() => list.add({ name: 'thirteenth', session: SESSION }), code('TOO_MANY'));
  const ids = list.list().map(entry => entry.id);
  assert.deepEqual(list.order({ ids: [ids[2], ids[0]] }).slice(0, 3).map(entry => entry.id), [ids[2], ids[0], ids[1]]);
  assert.throws(() => list.order({ ids: ['as_ffffffff'] }), code('ASSIGNEE_NOT_FOUND'));
  assert.equal(list.update(first.id, { name: 'TB', tags: ['x'] }).short, 'TBR', 'the label stays unless it is given');
  list.remove(first.id);
  assert.equal(list.get(first.id), null);
  assert.throws(() => list.remove(first.id), code('ASSIGNEE_NOT_FOUND'));
  assert.equal(store.validValue(store.exportForSync({ db })).assignees[first.id].deleted, true);
});

test('the sync merge: per assignee the later change wins, a removal is not undone, a null changes nothing', t => {
  const entry = (name, at, by = 'a') => ({ name, short: 'X', session: SESSION, tags: [], order: 1, at, by });
  const A = 'as_00000001';
  const B = 'as_00000002';
  const merged = store.merge({ assignees: { [A]: entry('old', 5), [B]: { deleted: true, at: 9, by: 'a' } } }, { assignees: { [A]: entry('new', 6), [B]: entry('back', 8) } });
  assert.equal(merged.assignees[A].name, 'new');
  assert.equal(merged.assignees[B].deleted, true);
  assert.equal(store.merge({ assignees: { [A]: entry('one', 5, 'a') } }, { assignees: { [A]: entry('two', 5, 'b') } }).assignees[A].name, 'two', 'a tie: the greater engine');
  const db = database(t);
  let told = 0;
  t.after(store.createAttentionAssignees({ db }).onChange(() => { told += 1; }));
  store.importFromSync({ db }, 'me', { assignees: { [A]: entry('x', 5) } });
  store.importFromSync({ db }, 'me', null);
  assert.equal(told, 1);
  assert.equal(store.aheadOfSync({ db }, 'me', { assignees: {} }), true);
  assert.equal(store.aheadOfSync({ db }, 'me', store.exportForSync({ db })), false);
  assert.throws(() => store.importFromSync({ db }, 'me', { assignees: { bad: 1 } }), /INVALID_SYNC_VALUE/);
});

test('the texts of a command', () => {
  assert.deepEqual(newTaskMessage({ name: 'TAGENT', tag: 'phone', id: 7, text: 'Fix it', auto: true }), {
    header: '[T-Attention: a command from the user to TAGENT, tag "phone". It is T-Attention task #7.]',
    body: 'Fix it\n(Track this work on task #7 instead of adding a task for it. If it continues one of your open T-Attention tasks, run: t-attention join 7 <that task\'s id>.)',
  });
  assert.equal(newTaskMessage({ name: 'T', id: 7, text: 'x' }).body, 'x\n(Track this work on task #7 instead of adding a task for it.)');
  assert.deepEqual(instructionMessage({ name: 'T', id: 9, title: `say "hi" ${'y'.repeat(80)}`, text: 'go' }), {
    header: `[T-Attention: a command from the user to T, for task #9 "say 'hi' ${'y'.repeat(50)}\u2026".]`, body: 'go',
  });
  assert.deepEqual(commandFields('Short'), { title: 'Short', notes: null });
  assert.deepEqual(commandFields('First\nSecond'), { title: 'First', notes: 'First\nSecond' });
  const long = commandFields('a'.repeat(100));
  assert.equal(long.title.length, 80);
  assert.equal(long.notes.length, 100);
});

test('the assignee routes and their errors', async t => {
  const { call, make } = await setup(t);
  const made = await make();
  const list = (await call('GET', '/assignees')).body;
  assert.deepEqual(list.limits, { assignees: 12, name: 24, short: 4, tags: 8, tag: 12, text: 4000 });
  assert.deepEqual(list.assignees, [made]);
  assert.deepEqual([(await call('POST', '/assignees', { name: 'tagent', session: SESSION })).body.error, (await call('POST', '/assignees', {})).body.error], ['NAME_TAKEN', 'VALIDATION_FAILED']);
  assert.equal((await call('PATCH', `/assignees/${made.id}`, { short: 'TA' })).body.assignee.short, 'TA');
  assert.equal((await call('PATCH', '/assignees/as_ffffffff', {})).status, 404);
  assert.equal((await call('POST', '/assignees/order', { ids: [made.id] })).body.assignees.length, 1);
  for (let i = 0; i < 11; i += 1) await make({ name: `n${i}` });
  const many = await call('POST', '/assignees', { name: 'more', session: SESSION });
  assert.deepEqual([many.status, many.body.error], [409, 'TOO_MANY']);
  assert.deepEqual((await call('DELETE', `/assignees/${made.id}`)).body, { ok: true });
  assert.equal((await call('DELETE', `/assignees/${made.id}`)).body.error, 'ASSIGNEE_NOT_FOUND');
});

test('a command as a new task: the task, the message, sent_at, and nothing recorded when it cannot start', async t => {
  const { call, make, messages, service } = await setup(t);
  const assignee = await make();
  const route = `/assignees/${assignee.id}/commands`;
  const answer = await call('POST', route, { text: 'Fix the button\nIt is small', tag: 'phone' });
  assert.equal(answer.status, 202);
  const { item, run, filed, event, auto } = answer.body;
  assert.deepEqual([filed, event, auto, run.state], ['new', null, true, 'waiting']);
  assert.deepEqual([item.title, item.notes, item.status, item.source], ['Fix the button', 'Fix the button\nIt is small', 'working', 'user']);
  assert.deepEqual(item.context, { assignee: assignee.id, tagent: { task_id: '3', terminal_id: 't-1', instance: 'engine-a' }, command: { tag: 'phone', via: 'text', auto: true, sent_at: null, text: 'Fix the button\nIt is small' } });
  const sent = messages.sent[0];
  assert.deepEqual([sent.body.target, sent.body.wait_min, sent.options.live, sent.who], ['engine-a/3:t-1', 240, true, { owner: 'me', task_id: 0, terminal_id: 'page' }]);
  assert.equal(sent.options.origin, `[T-Attention: a command from the user to TAGENT, tag "phone". It is T-Attention task #${item.id}.]`);
  assert.match(sent.body.text, /^Fix the button\nIt is small\n\(Track this work on task #\d+ .*run: t-attention join/);
  assert.equal((await call('GET', `/assignees/runs/${run.run_id}`)).body.state, 'waiting');
  assert.equal((await call('GET', '/assignees/runs/sm_none')).body.error, 'RUN_NOT_FOUND');
  await messages.end(run.run_id, 'sent');
  assert.match(service.get(item.id).context.command.sent_at, /^\d{4}-/);

  messages.idle = true;
  const voice = await call('POST', route, { text: 'Say', via: 'voice', to: 'new' });
  assert.deepEqual([voice.body.auto, voice.body.run.state, voice.body.item.context.command.via], [false, 'sent', 'voice']);
  assert.ok(voice.body.item.context.command.sent_at);

  const before = service.list({ includeDone: true }).length;
  for (const [body, code] of [[{ text: '' }, 'VALIDATION_FAILED'], [{ text: 'x'.repeat(4001) }, 'VALIDATION_FAILED'], [{ text: 'x', tag: 'other' }, 'VALIDATION_FAILED'], [{ text: 'x', via: 'mail' }, 'VALIDATION_FAILED'], [{ text: 'x', to: { item: 'z' } }, 'VALIDATION_FAILED']]) {
    assert.equal((await call('POST', route, body)).body.error, code, JSON.stringify(body));
  }
  assert.equal((await call('POST', '/assignees/as_ffffffff/commands', { text: 'x' })).body.error, 'ASSIGNEE_NOT_FOUND');
  assert.equal((await call('POST', route, { text: 'x', to: { item: 999 } })).body.error, 'ITEM_NOT_FOUND');
  messages.checkFail = failure('SESSION_SHELL', 409);
  assert.deepEqual([(await call('POST', route, { text: 'x' })).status, (await call('POST', route, { text: 'x' })).body.error], [409, 'SESSION_SHELL']);
  messages.checkFail = null;
  messages.fail = failure('ENGINE_OFFLINE', 503);
  assert.equal((await call('POST', route, { text: 'x' })).body.error, 'ENGINE_OFFLINE');
  assert.equal(service.list({ includeDone: true }).length, before, 'the task made for a send that did not start is removed');
});

test('a command as an instruction, and undo while it waits', async t => {
  const { call, make, messages, service } = await setup(t);
  const assignee = await make();
  const route = `/assignees/${assignee.id}/commands`;
  const target = service.create({ title: 'Older work', status: 'done' });
  const completed = service.get(target.id).completed_at;
  const added = (await call('POST', route, { text: 'One more', to: { item: target.id } })).body;
  assert.deepEqual([added.filed, added.auto, added.item.status, added.item.id], ['joined', false, 'working', target.id]);
  const event = service.events(target.id).find(entry => entry.id === added.event);
  assert.deepEqual([event.type, event.data], ['activity', { kind: 'instruction', text: 'One more', tag: null, via: 'text', assignee: assignee.id, sent_at: null }]);
  assert.equal(messages.sent[0].options.origin, `[T-Attention: a command from the user to TAGENT, for task #${target.id} "Older work".]`);
  assert.equal(messages.sent[0].body.text, 'One more');

  const undone = await call('POST', '/assignees/commands/undo', { run_id: added.run.run_id, filed: 'joined', item: target.id, event: added.event });
  assert.deepEqual(undone.body, { ok: true });
  assert.deepEqual([service.get(target.id).status, service.get(target.id).completed_at], ['done', completed]);
  assert.equal(service.events(target.id).some(entry => entry.id === added.event), false);
  assert.equal(messages.runs.get(added.run.run_id).view.state, 'cancelled');

  const fresh = (await call('POST', route, { text: 'New one' })).body;
  assert.equal((await call('POST', '/assignees/commands/undo', { run_id: fresh.run.run_id })).status, 200);
  assert.equal(service.get(fresh.item.id), null);

  const late = (await call('POST', route, { text: 'Late', to: { item: target.id } })).body;
  await messages.end(late.run.run_id, 'sent');
  assert.ok(service.events(target.id).find(entry => entry.id === late.event).data.sent_at);
  const refused = await call('POST', '/assignees/commands/undo', { run_id: late.run.run_id });
  assert.deepEqual([refused.status, refused.body.error], [409, 'ALREADY_SENT']);
  assert.ok(service.events(target.id).some(entry => entry.id === late.event));
  assert.equal((await call('POST', '/assignees/commands/undo', {})).body.error, 'VALIDATION_FAILED');
});

test('join and split', async t => {
  const { call, make, messages, service, commands } = await setup(t);
  const assignee = await make();
  const other = await make({ name: 'VPN', session: { instance: 'engine-a', task: 9, terminal: 't-9' } });
  const send = async (id, body) => (await call('POST', `/assignees/${id}/commands`, body)).body;
  const first = await send(assignee.id, { text: 'Base work', to: 'new' });
  const second = await send(assignee.id, { text: 'Also this\nwith detail', tag: 'ui' });
  const foreign = await send(other.id, { text: 'Tunnel' });
  const plain = service.create({ title: 'Own session task', status: 'todo', context: { tagent: { task_id: '3', terminal_id: 't-1' } } });
  const child = service.create({ title: 'Sub', parent_id: second.item.id });
  const sentBefore = messages.sent.length;

  assert.equal((await call('POST', `/${plain.id}/join`, { into: first.item.id })).body.error, 'NOT_A_COMMAND');
  assert.equal((await call('POST', `/${second.item.id}/join`, { into: foreign.item.id })).body.error, 'OTHER_ASSIGNEE');
  assert.equal((await call('POST', `/${second.item.id}/join`, { into: 999 })).body.error, 'ITEM_NOT_FOUND');
  assert.equal((await call('POST', `/999/join`, { into: first.item.id })).body.error, 'ITEM_NOT_FOUND');

  const joined = await call('POST', `/${second.item.id}/join`, { into: first.item.id });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.item.id, first.item.id);
  assert.equal(service.get(second.item.id), null);
  assert.equal(service.get(child.id).parent_id, first.item.id);
  assert.deepEqual(service.events(first.item.id).find(entry => entry.id === joined.body.event).data,
    { kind: 'instruction', text: 'Also this\nwith detail', tag: 'ui', via: 'text', assignee: assignee.id, sent_at: null });
  // The delivery that was still waiting marks the instruction, where the command is now.
  await messages.end(second.run.run_id, 'sent');
  assert.ok(service.events(first.item.id).find(entry => entry.id === joined.body.event).data.sent_at);

  const split = await call('POST', `/${first.item.id}/split`, { event: joined.body.event });
  assert.equal(split.status, 200);
  const made = split.body.item;
  assert.deepEqual([made.title, made.notes, made.status, made.context.assignee, made.context.command.tag, made.context.command.auto], ['Also this', 'Also this\nwith detail', 'working', assignee.id, 'ui', false]);
  assert.ok(made.context.command.sent_at);
  assert.equal(service.events(first.item.id).some(entry => entry.id === joined.body.event), false);
  assert.equal((await call('POST', `/${first.item.id}/split`, { event: joined.body.event })).body.error, 'EVENT_NOT_FOUND');
  assert.equal(messages.sent.length, sentBefore, 'join and split send nothing');

  // A task of the assignee's session is one of its tasks too.
  assert.equal((await call('POST', `/${made.id}/join`, { into: plain.id })).status, 200);
  assert.equal(service.get(plain.id).status, 'working');
  assert.ok(commands.items);
});

test('sending a command again', async t => {
  const { call, make, messages, service } = await setup(t);
  const assignee = await make();
  const first = (await call('POST', `/assignees/${assignee.id}/commands`, { text: 'Try me' })).body;
  const route = `/${first.item.id}/command/send`;
  // While it still waits, no second delivery starts.
  assert.equal((await call('POST', route)).body.run.run_id, first.run.run_id);
  await messages.end(first.run.run_id, 'failed', 'open_failed');
  assert.equal(service.get(first.item.id).context.command.sent_at, null);
  await call('PATCH', `/assignees/${assignee.id}`, { session: { instance: 'engine-a', task: 4, terminal: 't-4' } });
  const again = await call('POST', route);
  assert.equal(again.status, 202);
  assert.notEqual(again.body.run.run_id, first.run.run_id);
  assert.deepEqual([messages.sent[1].body.target, service.get(first.item.id).context.tagent.terminal_id], ['engine-a/4:t-4', 't-4']);
  await messages.end(again.body.run.run_id, 'sent');
  assert.equal((await call('POST', route)).body.error, 'ALREADY_SENT');
  const plain = service.create({ title: 'x' });
  assert.equal((await call('POST', `/${plain.id}/command/send`)).body.error, 'NOT_A_COMMAND');
  assert.equal((await call('POST', '/999/command/send')).body.error, 'ITEM_NOT_FOUND');
});

test('tokens cannot manage assignees or send; the change feed tells of the list', async t => {
  const { base, service, assignees, call } = await setup(t);
  const headers = { Authorization: `Bearer ${service.createToken({ name: 'cli' }).token}` };
  for (const [method, route] of [['GET', '/assignees'], ['POST', '/assignees'], ['POST', '/assignees/as_1/commands'], ['POST', '/1/command/send']]) {
    assert.equal((await call(method, route, method === 'GET' ? undefined : {}, headers)).body.error, 'TOKEN_NOT_ALLOWED', route);
  }
  const controller = new AbortController();
  const stream = await fetch(`${base}/api/attention/stream`, { signal: controller.signal });
  const reader = stream.body.getReader();
  let text = '';
  assignees.add({ name: 'A', session: SESSION });
  while (!/"kind":"assignees"/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  assert.match(text, /event: change\ndata: \{"kind":"assignees"\}/);
});

test('t-attention join', async t => {
  const { base, service, call, make } = await setup(t);
  const assignee = await make();
  const send = async text => (await call('POST', `/assignees/${assignee.id}/commands`, { text })).body.item;
  const first = await send('Base');
  const second = await send('More');
  const token = service.createToken({ name: 'cli' }).token;
  const out = [];
  const code = await cli.main(['join', String(second.id), `#${first.id}`, '--url', base, '--token', token], { env: {}, print: line => out.push(line), printError: line => out.push(line) });
  assert.equal(code, 0, out.join('\n'));
  assert.equal(out[0], `Added #${second.id} to #${first.id} Base`);
  assert.equal(service.get(second.id), null);
  assert.equal(await cli.main(['join', '1', '--url', base, '--token', token], { env: {}, print() {}, printError() {} }), cli.EXIT.usage);
});

test('the real message service: check() refuses what send() would, and onEnd runs before status() answers', async () => {
  const sessions = [{ task_id: 3, terminal_id: 't-1', agent: 'claude', state: 'idle', task_title: 'W', title: '' }, { task_id: 3, terminal_id: 'sh', agent: 'shell', state: 'idle', task_title: 'W', title: 'sh' }];
  let hooks = null;
  const messages = createSessionMessages({
    directory: { list: async () => sessions }, identity: () => ({ instance_id: 'engine-a', name: 'A' }),
    delivery: { start: (order, given) => { hooks = given; return { cancel() {} }; } },
  });
  const who = { owner: 'me', task_id: 0, terminal_id: 'page' };
  await assert.rejects(messages.check(who, { target: 'engine-a/3:sh', text: 'x' }), { code: 'SESSION_SHELL' });
  await messages.check(who, { target: 'engine-a/3:t-1', text: 'x' });
  assert.equal(messages.size(), 0);
  let ended = false;
  const run = await messages.send(who, { target: 'engine-a/3:t-1', text: 'x' }, { origin: '[h]', textMax: 100, onEnd: async view => { await new Promise(resolve => setTimeout(resolve, 20)); ended = view.state === 'sent'; } });
  hooks.onEnd({ state: 'sent' });
  assert.equal((await messages.status(who, run.run_id, 1000)).state, 'sent');
  assert.equal(ended, true);
});
