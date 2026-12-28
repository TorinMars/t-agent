// "Start with" of the New task dialog (scripts/h5-shell/start-with.mjs, "New task starts with a session" in docs/design/page-task-list.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);

test('every engine offers the choices it can run; Terminal and Nothing are always offered', async () => {
  const { offeredStarts } = await load('start-with.mjs');
  assert.deepEqual(offeredStarts(() => true).map(([value]) => value), ['claude', 'terminal', 'none']);
  assert.deepEqual(offeredStarts(agent => !agent.startsWith('claude')).map(([value]) => value), ['terminal', 'none']);
});

test('where a new Claude session starts in the chat view, its choice says so', async () => {
  const { offeredStarts } = await load('start-with.mjs');
  assert.equal(offeredStarts(() => true, true)[0][1], 'Claude session (chat)');
  assert.equal(offeredStarts(() => true)[0][1], 'Claude session');
});

test('the remembered choice is used when the engine offers it, else the default', async () => {
  const { offeredStarts, resolveStart } = await load('start-with.mjs');
  const all = offeredStarts(() => true);
  const old = offeredStarts(agent => !agent.startsWith('claude'));
  assert.equal(resolveStart('codex', all), 'claude', 'a kind that is gone (saved earlier) falls back to the default');
  assert.equal(resolveStart('none', old), 'none');
  assert.equal(resolveStart('opencode', all), 'claude', 'a kind that is gone (saved earlier) falls back to the default');
  assert.equal(resolveStart('claude', old), 'terminal', 'an engine that cannot run Claude falls back to a plain terminal');
  assert.equal(resolveStart('claude-chat', all), 'claude', 'the chat is a view of a Claude session, not a kind of its own');
  assert.equal(resolveStart(null, all), 'claude');
  assert.equal(resolveStart('bogus', all), 'claude');
});

test('the default is not stored; the options of each kind', async () => {
  const { startToStore, startOptions, START_KEY } = await load('start-with.mjs');
  assert.equal(START_KEY, 'h5-create-start');
  assert.equal(startToStore('claude'), null);
  assert.equal(startToStore('none'), 'none');
  assert.deepEqual(startOptions('claude'), { agent: 'claude' });
  assert.deepEqual(startOptions('terminal'), {});
  assert.equal(startOptions('none'), null);
});

test('the key is shared page state with a registry entry', () => {
  const { MOVED } = require('../public/js/page-state.js');
  assert.ok(MOVED.includes('h5-create-start'));
});
