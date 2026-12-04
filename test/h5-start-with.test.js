// "Start with" of the New task dialog (scripts/h5-shell/start-with.mjs, "New task starts with a session" in docs/design/page-task-list.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);

test('every engine offers the choices it can run; an engine without OpenCode does not offer it', async () => {
  const { offeredStarts } = await load('start-with.mjs');
  assert.deepEqual(offeredStarts(() => true).map(([value]) => value), ['claude', 'opencode', 'terminal', 'none']);
  assert.deepEqual(offeredStarts(agent => agent !== 'opencode').map(([value]) => value), ['claude', 'terminal', 'none']);
});

test('the remembered choice is used when the engine offers it, else the default', async () => {
  const { offeredStarts, resolveStart } = await load('start-with.mjs');
  const all = offeredStarts(() => true);
  const old = offeredStarts(agent => agent !== 'opencode');
  assert.equal(resolveStart('codex', all), 'claude', 'a kind that is gone (saved earlier) falls back to the default');
  assert.equal(resolveStart('none', old), 'none');
  assert.equal(resolveStart('opencode', all), 'opencode');
  assert.equal(resolveStart('opencode', old), 'claude', 'an older engine falls back to the default');
  assert.equal(resolveStart(null, all), 'claude');
  assert.equal(resolveStart('bogus', all), 'claude');
});

test('the default is not stored; the options of each kind', async () => {
  const { startToStore, startOptions, START_KEY } = await load('start-with.mjs');
  assert.equal(START_KEY, 'h5-create-start');
  assert.equal(startToStore('claude'), null);
  assert.equal(startToStore('none'), 'none');
  assert.deepEqual(startOptions('claude'), { agent: 'claude' });
  assert.deepEqual(startOptions('opencode'), { agent: 'opencode' });
  assert.deepEqual(startOptions('terminal'), {});
  assert.equal(startOptions('none'), null);
});

test('the key is shared page state with a registry entry', () => {
  const { MOVED } = require('../public/js/page-state.js');
  assert.ok(MOVED.includes('h5-create-start'));
});
