// The pure rules of the assignees of T-Attention (scripts/h5-shell/attention-assignees-model.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/attention-assignees-model.mjs');
const ASSIGNEE = { id: 'as_1', name: 'TAGENT', session: { instance: 'inst-a', task: 3, terminal: 't1' } };
const SOURCES = [{ key: 'local', instanceId: 'inst-a' }, { key: 'remote:2', instanceId: 'inst-b' }];
const item = (id, more = {}) => ({ id, engine: 'local', status: 'working', created_at: `2026-12-0${id}T00:00:00Z`, ...more });

test('the default short label follows the script of the name', async () => {
  const { defaultShort } = await load();
  assert.equal(defaultShort('tagent'), 'TAG');
  assert.equal(defaultShort('vpn'), 'VPN');
  assert.equal(defaultShort('  4k video '), '4K');
  assert.equal(defaultShort('\u8fd0\u7ef4\u52a9\u624b'), '\u8fd0\u7ef4');
  assert.equal(defaultShort(''), '');
});

test('the tasks of an assignee are the ones that name it or its session', async () => {
  const { tasksOf, instanceLookup } = await load();
  const instanceOf = instanceLookup(SOURCES);
  const items = [
    item(1, { context: { assignee: 'as_1' } }),
    item(2, { context: { tagent: { task_id: '3', terminal_id: 't1' } } }),
    item(3, { context: JSON.stringify({ tagent: { task_id: 3, terminal_id: 't1', instance: 'inst-b' } }) }),
    item(4, { engine: 'remote:2', context: { tagent: { task_id: 3, terminal_id: 't1' } } }),
    item(5, { context: { tagent: { task_id: 9, terminal_id: 'x', instance: 'inst-b', moved_to: { instance: 'inst-a', task_id: 3, terminal_id: 't1' } } } }),
    item(6, {}),
  ];
  assert.deepEqual(tasksOf(ASSIGNEE, items, instanceOf).map(entry => entry.id), [1, 2, 5]);
  // With the tasks on the main engine, this page's own list belongs to that engine.
  assert.deepEqual(tasksOf(ASSIGNEE, [items[1]], instanceLookup(SOURCES, 'inst-main')), []);
});

test('File under offers the open tasks of this server, newest first, at most twenty', async () => {
  const { openTasks, instanceLookup } = await load();
  const mine = { context: { assignee: 'as_1' } };
  const items = [item(1, mine), item(2, { ...mine, status: 'done' }), item(3, mine), item(4, { ...mine, engine: 'remote:2' }), item(5, { ...mine, copy: true })];
  const instanceOf = instanceLookup(SOURCES);
  assert.deepEqual(openTasks(ASSIGNEE, items, instanceOf).map(entry => entry.id), [3, 1]);
  assert.deepEqual(openTasks(ASSIGNEE, items, instanceOf, { except: 3 }).map(entry => entry.id), [1]);
  assert.equal(openTasks(ASSIGNEE, Array.from({ length: 30 }, (_, i) => ({ ...item(1, mine), id: i })), instanceOf).length, 20);
});

test('the tile: needs you before running, then open, stopped and unreachable', async () => {
  const { tileState, instanceLookup } = await load();
  const instanceOf = instanceLookup(SOURCES);
  const ok = (activity, running = true) => ({ state: 'ok', item: { activity, running } });
  const waiting = [item(1, { status: 'waiting_user', context: { assignee: 'as_1' } }), item(2, { status: 'review', context: { assignee: 'as_1' } })];
  assert.deepEqual(tileState(ASSIGNEE, waiting, instanceOf, ok('working')), { look: 'need', word: 'needs you', badge: 2, dim: false });
  assert.deepEqual(tileState(ASSIGNEE, [], instanceOf, ok('working')), { look: 'run', word: 'running', badge: 0, dim: false });
  assert.equal(tileState(ASSIGNEE, [], instanceOf, ok('needs')).look, 'need');
  assert.equal(tileState(ASSIGNEE, [], instanceOf, ok('idle')).look, 'open');
  assert.equal(tileState(ASSIGNEE, [], instanceOf, ok('idle', false)).look, 'off');
  assert.deepEqual(tileState(ASSIGNEE, [], instanceOf, { state: 'missing', item: null }), { look: 'off', word: 'session not found', badge: 0, dim: true });
  assert.equal(tileState(ASSIGNEE, waiting, instanceOf, { state: 'offline', item: null }).word, 'engine offline');
  assert.equal(tileState(ASSIGNEE, [], instanceOf, { state: 'loading', item: null }).look, null);
});

test('the capsule says where the command went, and offers Undo only while it waits', async () => {
  const { capsuleText, capsuleActions } = await load();
  assert.equal(capsuleText({ name: 'VPN', filed: 'new', waiting: false }), 'Sent to VPN · new task');
  assert.equal(capsuleText({ name: 'VPN', filed: 'joined', title: 'Fix it', waiting: true }), 'Waiting for VPN to be free · added to “Fix it”');
  assert.deepEqual(capsuleActions({ filed: 'new', waiting: true }), ['file', 'undo']);
  assert.deepEqual(capsuleActions({ filed: 'new', waiting: false }), ['file']);
  assert.deepEqual(capsuleActions({ filed: 'joined', event: 7, waiting: false }), ['split']);
  assert.deepEqual(capsuleActions({ filed: 'joined', event: null, waiting: true }), ['undo']);
});

test('a command is unsent until the session has it', async () => {
  const { isUnsent } = await load();
  assert.equal(isUnsent(item(1, { context: { command: { sent_at: null } } })), true);
  assert.equal(isUnsent(item(1, { context: { command: { sent_at: '2026-12-01T00:00:00Z' } } })), false);
  assert.equal(isUnsent(item(1, { status: 'done', context: { command: { sent_at: null } } })), false);
  assert.equal(isUnsent(item(1, {})), false);
});
