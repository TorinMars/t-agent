// The rules of "Defaults for new sessions" in Settings (scripts/h5-shell/session-defaults.mjs; "Defaults for new Claude sessions" in docs/design/agent-backends.md).
const test = require('node:test');
const assert = require('node:assert/strict');

let mod;
test.before(async () => { mod = await import('../scripts/h5-shell/session-defaults.mjs'); });

test('an empty or unknown saved value is "Claude Code\'s default", never a dangerous level', () => {
  for (const saved of [null, undefined, {}, [], 'x', { model: 5, effort: null, permission: {} }]) {
    assert.deepEqual(mod.draftOf(saved), { model: '', custom: false, effort: '', permission: '' });
  }
  assert.equal(mod.draftOf({ permission: 'default' }).permission, '', 'the older `default` is no value');
  assert.notEqual(mod.DANGEROUS, mod.PERMISSIONS[0][0]);
  assert.equal(mod.PERMISSIONS[0][0], '', 'the first option, and so the start, is no value');
});

test('a model that is not an alias is shown as Other with its name', () => {
  assert.deepEqual(mod.draftOf({ model: 'sonnet' }), { model: 'sonnet', custom: false, effort: '', permission: '' });
  const own = mod.draftOf({ model: 'claude-opus-4-5-20251101', effort: 'max', permission: 'plan' });
  assert.deepEqual(own, { model: 'claude-opus-4-5-20251101', custom: true, effort: 'max', permission: 'plan' });
  assert.equal(mod.modelChoice(own), mod.OTHER);
  assert.equal(mod.modelChoice(mod.draftOf({ model: 'haiku' })), 'haiku');
  assert.equal(mod.modelChoice(mod.draftOf({})), '');
});

test('choosing a model: an alias replaces the name, Other keeps what was typed', () => {
  const typed = mod.chooseModel(mod.draftOf({ model: 'opus' }), mod.OTHER);
  assert.deepEqual([typed.custom, typed.model], [true, ''], 'Other starts empty after an alias');
  const again = mod.chooseModel({ ...typed, model: 'my-model' }, mod.OTHER);
  assert.equal(again.model, 'my-model');
  const back = mod.chooseModel(again, 'sonnet');
  assert.deepEqual([back.custom, back.model], [false, 'sonnet']);
  assert.deepEqual([mod.chooseModel(back, '').custom, mod.chooseModel(back, '').model], [false, '']);
});

test('the options are the ones the installed Claude Code lists', () => {
  assert.deepEqual(mod.EFFORTS.map(([value]) => value), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(mod.PERMISSIONS.map(([value]) => value), ['', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
  assert.deepEqual(mod.MODELS.map(([value]) => value), ['', 'fable', 'opus', 'sonnet', 'haiku', mod.OTHER]);
});

test('saving keeps the other saved keys and replaces the three choices, trimmed', () => {
  const saved = { language: 'Chinese', model: 'opus', effort: 'low', permission: 'plan' };
  const draft = { ...mod.draftOf(saved), model: '  sonnet ', effort: '', permission: 'auto' };
  assert.deepEqual(mod.saveValues(saved, draft), { language: 'Chinese', model: 'sonnet', effort: '', permission: 'auto' });
  assert.deepEqual(mod.saveValues(null, mod.draftOf(null)), { model: '', effort: '', permission: '' });
});

test('changed is true only for a real difference', () => {
  const saved = { model: 'opus', effort: 'high', permission: 'plan', language: 'Chinese' };
  assert.equal(mod.changed(saved, mod.draftOf(saved)), false);
  assert.equal(mod.changed({}, mod.draftOf(null)), false);
  assert.equal(mod.changed({ permission: 'default' }, mod.draftOf(null)), false, '`default` and no value are the same');
  assert.equal(mod.changed(saved, { ...mod.draftOf(saved), model: 'opus ' }), false, 'trailing spaces are not a change');
  assert.equal(mod.changed(saved, { ...mod.draftOf(saved), effort: 'max' }), true);
});

test('the model name is checked as the server checks it', () => {
  for (const model of ['', 'opus', 'claude-opus-4-5-20251101', 'sonnet[1m]', 'a.b_c:d/e']) assert.equal(mod.modelProblem({ model }), null, model);
  for (const model of ['two words', 'x; id', '$(id)', '-x', 'a'.repeat(81)]) assert.match(mod.modelProblem({ model }), /^Use letters/, model);
});

test('the dangerous level asks once, when it is new', () => {
  const bypass = { ...mod.draftOf(null), permission: mod.DANGEROUS };
  assert.equal(mod.needsConfirm(null, bypass), true);
  assert.equal(mod.needsConfirm({ permission: 'plan' }, bypass), true);
  assert.equal(mod.needsConfirm({ permission: mod.DANGEROUS }, bypass), false, 'already saved: saving a model change does not ask again');
  assert.equal(mod.needsConfirm(null, { ...bypass, permission: 'plan' }), false);
});
