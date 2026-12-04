// The page side of Claude on DeepSeek (scripts/h5-shell/claude-backend.mjs, "Claude backends" in docs/design/claude-backends.md): the backend of a row, the
// create and resume bodies, the refusals, the capability and the settings card state.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'claude-backend.mjs')).href);

test('a row names a backend only when it is a known one', async () => {
  const { backendOf, badgeOf } = await load();
  assert.equal(backendOf({ backend: 'deepseek' }), 'deepseek');
  assert.equal(badgeOf({ backend: 'deepseek' }), 'DeepSeek');
  for (const row of [null, {}, { backend: 'other' }, { backend: null }, { backend: 5 }, { backend: 'toString' }]) { assert.equal(backendOf(row), null); assert.equal(badgeOf(row), ''); }
});

test('the create and the resume send the backend of the session', async () => {
  const { createOptions, resumeOptions } = await load();
  assert.deepEqual(createOptions('deepseek'), { agent: 'claude', backend: 'deepseek' });
  assert.deepEqual(resumeOptions('claude', { id: 's1', backend: 'deepseek' }), { agent: 'claude', session_id: 's1', backend: 'deepseek' });
  assert.deepEqual(resumeOptions('claude', { id: 's2' }), { agent: 'claude', session_id: 's2' });
  assert.deepEqual(resumeOptions('opencode', { id: 's3', backend: 'deepseek' }), { agent: 'opencode', session_id: 's3' }, 'an agent that is gone has no backend');
});

test('the refusals of the server are told apart by their code', async () => {
  const { keyMissingBackend, isBackendMismatch, failureText } = await load();
  assert.equal(keyMissingBackend({ status: 409, data: { error: 'DEEPSEEK_KEY_MISSING', message: 'x' }, message: 'translated' }), 'deepseek');
  assert.equal(keyMissingBackend({ message: 'DEEPSEEK_KEY_MISSING' }), 'deepseek');
  assert.equal(keyMissingBackend({ data: { error: 'OTHER_KEY_MISSING' } }), null);
  assert.equal(keyMissingBackend({ data: { error: 'TASK_ARCHIVED' } }), null);
  assert.equal(keyMissingBackend(null), null);
  assert.equal(isBackendMismatch({ data: { error: 'BACKEND_MISMATCH' } }), true);
  assert.equal(isBackendMismatch({ data: { error: 'INVALID_BACKEND' } }), false);
  assert.match(failureText({ data: { error: 'BACKEND_MISMATCH' } }), /another backend/);
  assert.match(failureText({ data: { error: 'CLAUDE_BACKEND_UNSUPPORTED' } }), /needs an update/);
  assert.equal(failureText({ data: { error: 'NOPE' } }), null);
});

test('an engine runs the row when it is this machine or lists the capability', async () => {
  const { backendRuns, CAPABILITY } = await load();
  assert.equal(CAPABILITY, 'terminal:claude-backend');
  assert.equal(backendRuns({ key: 'local' }), true);
  assert.equal(backendRuns({ key: 'remote:1', capabilities: ['terminal:claude-backend'] }), true);
  assert.equal(backendRuns({ key: 'remote:1', capabilities: ['terminal:notebook'] }), false);
  assert.equal(backendRuns({ key: 'remote:1' }), false, 'not read yet: the row waits');
});

test('the settings card: states of the key line, Save and Clear key', async () => {
  const { cardState, emptyDraft, saveBody } = await load();
  const defaults = { default_model: 'deepseek-flash[1m]', default_small_model: 'deepseek-flash' };
  const none = { keySet: false, keySource: null, model: 'deepseek-flash[1m]', small_model: 'deepseek-flash', ...defaults };
  const translator = { ...none, keySet: true, keySource: 'translator' };
  const own = { ...none, keySet: true, keySource: 'own', model: 'deepseek-v4-pro', small_model: 'deepseek-flash' };
  assert.deepEqual(emptyDraft(none), { key: '', model: '', small: '' }, 'defaults show as placeholders, the fields stay empty');
  assert.deepEqual(emptyDraft(own), { key: '', model: 'deepseek-v4-pro', small: '' });
  assert.equal(cardState(none, emptyDraft(none)).line, 'none');
  assert.equal(cardState(translator, emptyDraft(translator)).line, 'translator');
  assert.equal(cardState(own, emptyDraft(own)).line, 'own');
  assert.equal(cardState(own, emptyDraft(own)).canClear, true);
  assert.equal(cardState(translator, emptyDraft(translator)).canClear, false);
  assert.equal(cardState(own, emptyDraft(own)).changed, false, 'Save is off until something changes');
  assert.equal(cardState(none, { key: ' k ', model: '', small: '' }).changed, true);
  assert.equal(cardState(own, { key: '', model: '', small: '' }).changed, true, 'emptying a model changes it back to the default');
  assert.equal(cardState(none, { key: '', model: 'deepseek-v4-pro', small: '' }).changed, true);
  assert.deepEqual(saveBody({ key: ' k ', model: ' m ', small: '' }), { backend: 'deepseek', api_key: 'k', model: 'm', small_model: '' });
  assert.deepEqual(saveBody({ key: '  ', model: '', small: '' }), { backend: 'deepseek', model: '', small_model: '' }, 'an empty key keeps the saved one');
  assert.equal(cardState(null, { key: '', model: '', small: '' }).line, 'none');
});
