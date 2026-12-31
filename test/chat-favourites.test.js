// The favourite "model + effort" combinations of the chat's model menu ("Favourite combinations" in docs/design/claude-chat-page.md): the pure rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../scripts/h5-shell/chat/chat-favourites.mjs');
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const model = (id, name, efforts = LEVELS, more = {}) => ({ id, name, efforts, ...more });
const info = {
  model: 'claude-sonnet-5-6', effort: 'high',
  models: [model('default', 'Default (recommended)'), model('claude-fable-5-2', 'Fable 5.2'), model('sonnet', 'Sonnet 5.6 (1M context)', ['low', 'high']),
    model('claude-haiku-4-5', 'Haiku 4.5', [])],
};

test('a slot never set has its default, an emptied one stays empty', async () => {
  const f = await load();
  assert.deepEqual(f.favouritesOf([null, null, null]), f.FAVOURITE_DEFAULTS);
  assert.deepEqual(f.favouritesOf(['{"model":"","effort":""}', 'not json', '{"model":"opus","effort":"low"}']),
    [{ model: '', effort: '' }, { model: 'sonnet', effort: 'high' }, { model: 'opus', effort: 'low' }]);
  assert.equal(f.favouriteText({ model: '', effort: 'max' }), '{"model":"","effort":""}');
  assert.equal(f.favouriteView(info, { model: '', effort: '' }), null);
});

test('a stored model is found by id, then by family; a provider session matches by id alone', async () => {
  const f = await load();
  assert.equal(f.matchModel(info, 'sonnet').id, 'sonnet');
  assert.equal(f.matchModel(info, 'fable').id, 'claude-fable-5-2');
  assert.equal(f.matchModel(info, 'opus'), null);
  assert.equal(f.matchModel({ backend: 'glm', models: [model('glm-5', 'GLM-5', [], { provider: true })] }, 'fable'), null);
  assert.equal(f.matchModel({ backend: 'glm', models: [model('glm-5', 'GLM-5', [], { provider: true })] }, 'glm-4'), null);
});

test('the words, the effort sent and the mark of the current one', async () => {
  const f = await load();
  const fable = f.favouriteView(info, { model: 'fable', effort: 'max' });
  assert.deepEqual([fable.name, fable.full, fable.effort, fable.current], ['Fable', 'Fable 5.2', 'max', false]);
  const sonnet = f.favouriteView(info, { model: 'sonnet', effort: 'high' });
  assert.deepEqual([sonnet.name, sonnet.effort, sonnet.current], ['Sonnet', 'high', true]);
  assert.equal(f.favouriteView(info, { model: 'sonnet', effort: 'low' }).current, false);
  assert.equal(f.favouriteView(info, { model: 'sonnet', effort: 'max' }).effort, '', 'a level the model has not is not sent');
  assert.equal(f.favouriteView(info, { model: 'haiku', effort: 'high' }).effort, '');
  const opus = f.favouriteView(info, { model: 'opus', effort: 'low' });
  assert.deepEqual([opus.entry, opus.name, opus.level, opus.current], [null, 'Opus', 'low', false]);
});

test('Save writes only the changed rows, so a model this session does not list is kept', async () => {
  const f = await load();
  const before = [{ model: 'opus', effort: 'low' }, { model: 'fable', effort: 'max' }, { model: '', effort: '' }].map(combo => f.favouriteRow(info, combo));
  assert.deepEqual(before.map(row => row.model), ['opus', 'claude-fable-5-2', '']);
  assert.deepEqual(f.favouriteChanges(before, before), []);
  const after = [before[0], before[1], f.withModel(info, before[2], 'sonnet')];
  assert.deepEqual(f.favouriteChanges(before, after), [{ slot: 2, text: '{"model":"sonnet","effort":""}' }]);
  assert.deepEqual(f.withModel(info, before[1], 'sonnet'), { model: 'sonnet', effort: '' });
  assert.deepEqual(f.rowLevels(info, 'opus'), LEVELS);
  assert.deepEqual(f.rowLevels(info, ''), []);
});

test('each slot is a shared page state key of its own', async () => {
  const { FAVOURITE_KEYS } = await load();
  const { MOVED } = require('../public/js/page-state.js');
  const keys = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'local-keys.js'), 'utf8');
  assert.equal(FAVOURITE_KEYS.length, 3);
  for (const key of FAVOURITE_KEYS) {
    assert.ok(MOVED.includes(key), key);
    assert.ok(keys.includes(`['${key}', 'local', 'cache-of-shared-state'`), key);
  }
});
