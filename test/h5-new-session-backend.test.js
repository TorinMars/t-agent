// The backend chips of the New session dialog (scripts/h5-shell/new-session-backend.mjs; "New session" in docs/design/agent-backends.md).
const test = require('node:test');
const assert = require('node:assert/strict');

let mod;
test.before(async () => { mod = await import('../scripts/h5-shell/new-session-backend.mjs'); });

test('the remembered chip falls back to Official for anything unknown', () => {
  assert.equal(mod.CHOICE_KEY, 'new-session-backend');
  for (const value of ['official', 'deepseek', 'glm']) assert.equal(mod.choiceOf(value), value);
  for (const value of [null, undefined, '', 'GLM', 'opencode', 7]) assert.equal(mod.choiceOf(value), 'official');
});

test('stepping wraps in both directions and the arrow keys map to a step', () => {
  assert.equal(mod.stepChoice('official', 1), 'deepseek');
  assert.equal(mod.stepChoice('glm', 1), 'official');
  assert.equal(mod.stepChoice('official', -1), 'glm');
  assert.equal(mod.choiceStep({ key: 'ArrowRight' }), 1);
  assert.equal(mod.choiceStep({ key: 'ArrowLeft' }), -1);
  assert.equal(mod.choiceStep({ key: 'ArrowLeft', shiftKey: true }), 0);
  assert.equal(mod.choiceStep({ key: 'ArrowUp' }), 0);
  assert.deepEqual(mod.chipsOf('glm').map(chip => [chip.id, chip.label, chip.on]), [['official', 'Official', false], ['deepseek', 'DeepSeek', false], ['glm', 'GLM', true]]);
});

test('only the Claude row follows a provider chip', () => {
  assert.equal(mod.rowBackend('claude', 'glm'), 'glm');
  assert.equal(mod.rowBackend('codex', 'deepseek'), null, 'an agent that is gone has no backend');
  assert.equal(mod.rowBackend('claude', 'official'), null);
  assert.equal(mod.rowBackend('opencode', 'glm'), null, 'an agent that is gone has no backend');
  assert.equal(mod.rowBackend('notebook', 'glm'), null);
  assert.equal(mod.rowCaption('claude', 'glm'), 'Claude Code through the GLM API');
  assert.equal(mod.rowCaption('claude', 'official'), '');
});

test('a row runs on an engine that lists the pair; Official and other kinds always do', () => {
  const local = { key: 'local' };
  const old = { key: 'remote:7', capabilities: ['terminal:control'] };
  const newer = { key: 'remote:8', capabilities: ['terminal:backend:claude:glm'] };
  assert.equal(mod.rowRuns(local, 'claude', 'glm'), true);
  assert.equal(mod.rowRuns(old, 'claude', 'official'), true);
  assert.equal(mod.rowRuns(old, 'notebook', 'glm'), true);
  assert.equal(mod.rowRuns(old, 'claude', 'glm'), false);
  assert.equal(mod.rowRuns(newer, 'claude', 'glm'), true);
  assert.equal(mod.rowRuns(newer, 'claude', 'deepseek'), false);
  assert.equal(mod.resumeRuns(old, 'claude', { backend: 'glm' }), false);
  assert.equal(mod.resumeRuns(old, 'claude', {}), true);
  assert.equal(mod.resumeRuns(old, 'notebook', { backend: 'glm' }), true);
});
