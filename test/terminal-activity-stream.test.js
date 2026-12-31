// The pushed terminal activity (lib/terminal-activity-stream.js): a snapshot on connect, a new one on every change, only the owner's tasks,
// one shared sub-agent refresh for all streams, and a heartbeat comment.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createActivityStream } = require('../lib/terminal-activity-stream');

const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

function fakeStream() {
  const req = new EventEmitter();
  const res = new EventEmitter();
  res.headers = {};
  res.chunks = [];
  res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
  res.flushHeaders = () => {};
  res.write = chunk => { res.chunks.push(chunk); return true; };
  // The `event: activity` messages as parsed objects.
  res.events = () => res.chunks.filter(chunk => chunk.startsWith('event: activity\n')).map(chunk => JSON.parse(chunk.split('\n')[1].slice(6)));
  return { req, res };
}

test('a stream gets the snapshot of its own tasks on connect and again after each change', async () => {
  let activity = { 1: { default: 'running' }, 2: { other: 'done' } };
  const hub = createActivityStream({ activity: ids => Object.fromEntries(ids.filter(id => activity[id]).map(id => [id, activity[id]])), subagents: () => ({}), debounceMs: 5 });
  const { req, res } = fakeStream();
  hub.serve(req, res, () => [1]);
  assert.equal(res.headers['content-type'], 'text/event-stream');
  assert.equal(res.headers['x-accel-buffering'], 'no');
  assert.deepEqual(res.events(), [{ activity: { 1: { default: 'running' } }, subagents: {}, waiting_kind: {} }], 'task 2 belongs to someone else');

  activity = { 1: { default: 'done' }, 2: { other: 'done' } };
  hub.notify();
  hub.notify(); // a burst is one message
  await tick(30);
  assert.deepEqual(res.events().at(-1), { activity: { 1: { default: 'done' } }, subagents: {}, waiting_kind: {} });
  assert.equal(res.events().length, 2);

  // Nothing changed for this stream (only another owner's task did): no message.
  activity = { 1: { default: 'done' }, 2: {} };
  hub.notify();
  await tick(30);
  assert.equal(res.events().length, 2);

  activity = {};
  hub.notify();
  await tick(30);
  assert.deepEqual(res.events().at(-1), { activity: {}, subagents: {}, waiting_kind: {} }, 'acknowledged: idle terminals are left out');

  req.emit('close');
  assert.equal(hub.size(), 0);
});

test('sub-agent counts are read once per refresh for every stream, and only changes are sent', async () => {
  let reads = 0;
  let subagents = { 1: { c1: 2 }, 2: { c2: 1 } };
  const hub = createActivityStream({ activity: () => ({}), subagents: () => { reads += 1; return subagents; }, subagentMs: 20, debounceMs: 1 });
  const a = fakeStream();
  const b = fakeStream();
  hub.serve(a.req, a.res, () => [1]);
  hub.serve(b.req, b.res, () => [2]);
  assert.deepEqual(a.res.events()[0].subagents, { 1: { c1: 2 } }, 'the first snapshot already has the counts');
  assert.deepEqual(b.res.events()[0].subagents, { 2: { c2: 1 } });
  await tick(70);
  const readsWithTwo = reads;
  assert.ok(readsWithTwo >= 2 && readsWithTwo <= 6, `one shared timer, not one per stream (${readsWithTwo} reads)`);
  assert.equal(a.res.events().length, 1, 'no change: nothing sent');

  subagents = { 2: { c2: 1 } }; // terminals without running sub-agents are left out
  await tick(60);
  assert.deepEqual(a.res.events().at(-1).subagents, {}, 'the sub-agent finished');
  assert.equal(b.res.events().length, 1, 'the other stream saw no change');

  a.req.emit('close');
  b.req.emit('close');
  const stopped = reads;
  await tick(60);
  assert.equal(reads, stopped, 'no stream: the sub-agent timer stops');
});

test('a heartbeat comment keeps an idle stream open', async () => {
  const hub = createActivityStream({ activity: () => ({}), subagents: () => ({}), heartbeatMs: 15 });
  const { req, res } = fakeStream();
  hub.serve(req, res, () => []);
  await tick(50);
  assert.ok(res.chunks.filter(chunk => chunk === ': ping\n\n').length >= 2);
  assert.ok(res.chunks.includes('retry: 5000\n\n'));
  req.emit('close');
});

test('the tracker change callback, a closed session and an ack reach the stream (routes/terminal.js wiring)', () => {
  const source = require('node:fs').readFileSync(require.resolve('../routes/terminal.js'), 'utf8');
  // The tracker's change callback tells the stream (and pokes a rename that waits for a permission question, "Rename reaches the agent").
  assert.match(source, /createActivityTracker\(pty, shell, \(\) => \{\s*activityStream\.notify\(\);/);
  assert.equal((source.match(/activityStream\.notify\(\)/g) || []).length, 10,
    'tracker changes, a new shell (the feed\'s `live`), natural exit, close / restart / delete, a Claude session rebind (also a naming request after /clear opening or closing), '
    + 'the /clear follow-up that moves the binding once the new session has a message, ending a naming request, a chat\'s /clear that opens one, a row taking the name of a /rename done inside Claude, and a notebook cell that starts or ends (notifyActivity)');
  assert.match(source, /UPDATE task_terminals SET agent_session_id = \? WHERE task_id = \? AND terminal_id = \?'\)\.run\(sessionId, taskId, id\);\n\s*if \(rebind \|\| naming \|\| running !== sessionId\) activityStream\.notify\(\);/,
    'a rebind, a naming request opening or closing, or a /clear that changes the live session, pushes the sub-agent count of the new session');
  // "/clear follows after the first message" in docs/design/terminals.md: once the new session's transcript exists, the binding moves and the stream is told.
  assert.match(source, /function followClearedSession\([^)]*\) \{[\s\S]*?\n\s*activityStream\.notify\(\);\n\s*return true;\n\}/, 'the /clear follow-up notifies once it moves the binding');
  // "Asking for a name after /clear" in docs/design/terminals.md: a name saved, a skip, a new shell or a newer /clear ends the request and tells the stream.
  assert.match(source, /function endNamingRequest\([^)]*\) \{[\s\S]*?\n\s*if \(had\) activityStream\.notify\(\);\n\s*return had;\n\}/, 'ending a naming request notifies the stream');
});

test('the kinds of the questions ride on the snapshot, only of the stream\'s own tasks, and a change of kind alone is sent', async () => {
  const activity = { 1: { a: 'done' }, 2: { b: 'done' } };
  let kinds = { 1: { a: 'select' }, 2: { b: 'accept' } };
  const pick = (all, ids) => Object.fromEntries(ids.filter(id => all[id]).map(id => [id, all[id]]));
  const hub = createActivityStream({ activity: ids => pick(activity, ids), waitingKinds: ids => pick(kinds, ids), subagents: () => ({}), debounceMs: 5 });
  const { req, res } = fakeStream();
  hub.serve(req, res, () => [1]);
  assert.deepEqual(res.events(), [{ activity: { 1: { a: 'done' } }, subagents: {}, waiting_kind: { 1: { a: 'select' } } }]);
  kinds = { 1: { a: 'accept' }, 2: { b: 'accept' } };
  hub.notify();
  await tick(30);
  assert.deepEqual(res.events().at(-1).waiting_kind, { 1: { a: 'accept' } });
  assert.equal(res.events().length, 2);
  req.emit('close');
});

test('extra adds its fields only when it has some, a change of them is pushed after notify, and without them the bytes are as before', async () => {
  let extra = () => ({});
  const hub = createActivityStream({
    activity: () => ({ 1: { default: 'running' } }), subagents: () => ({}), extra: ids => extra(ids), debounceMs: 5,
  });
  const { req, res } = fakeStream();
  hub.serve(req, res, () => [1]);
  assert.deepEqual(res.events(), [{ activity: { 1: { default: 'running' } }, subagents: {}, waiting_kind: {} }]);
  assert.equal(JSON.stringify(res.events()[0]), '{"activity":{"1":{"default":"running"}},"subagents":{},"waiting_kind":{}}', 'an empty extra changes no byte');

  extra = ids => ({ browser_requests: [{ id: 'ap_extra01', task_id: String(ids[0]) }] });
  hub.notify();
  await tick(30);
  assert.equal(res.events().length, 2, 'a change of extra alone is sent');
  assert.deepEqual(res.events()[1], {
    activity: { 1: { default: 'running' } }, subagents: {}, waiting_kind: {},
    browser_requests: [{ id: 'ap_extra01', task_id: '1' }],
  });
  req.emit('close');
});

test('counts held in memory are in the snapshot of the same change, not of the next refresh', async () => {
  let state = 'running';
  let background = {};
  const hub = createActivityStream({
    activity: () => ({ 1: { chat: state } }), subagents: () => ({ 1: { term: 2 } }), liveSubagents: () => background, subagentMs: 60000, debounceMs: 1,
  });
  const { req, res } = fakeStream();
  hub.serve(req, res, () => [1]);
  state = 'done';
  background = { 1: { chat: 1 } };
  hub.notify();
  await tick(20);
  assert.deepEqual(res.events().at(-1).subagents, { 1: { term: 2, chat: 1 } });
  background = {};
  hub.notify();
  await tick(20);
  assert.deepEqual(res.events().at(-1).subagents, { 1: { term: 2 } });
  req.emit('close');
});
