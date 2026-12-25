// What the rows of "Keys and storage" say (scripts/h5-shell/keys-rows.mjs; "Settings rows" in docs/design/settings-rows.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/keys-rows.mjs');
const claude = (model = 'd-big', small = 'd-small') => ({ model, small_model: small, default_model: 'd-big', default_small_model: 'd-small' });

test('a storage service says its region and bucket once complete, and whether uploads go to it', async () => {
  const { storageState, storageSummary } = await load();
  assert.deepEqual(storageSummary({ region: 'oss-cn-hangzhou', bucket: 'images' }, true), { text: 'oss-cn-hangzhou · images' });
  assert.deepEqual(storageSummary({ region: 'x', bucket: '' }, false), { label: 'Not set up' });
  assert.deepEqual(storageState(true, true), { text: 'Used for uploads', tone: 'success' });
  assert.deepEqual(storageState(true, false), { text: 'Not used', tone: 'default' });
  assert.equal(storageState(false, false), null);
});

test('a model provider says which key is saved, or that there is none', async () => {
  const { backendState } = await load();
  assert.equal(backendState('glm', null), null);
  assert.deepEqual(backendState('glm', { claude: claude() }), { text: 'No key', tone: 'default' });
  assert.deepEqual(backendState('glm', { keySet: true, keySource: 'own', claude: claude() }), { text: 'Key saved', tone: 'success' });
  assert.deepEqual(backendState('glm', { keySet: true, keySource: 'own', codingPlanKeySet: true, claude: claude() }), { text: 'Coding Plan key saved', tone: 'success' });
  assert.deepEqual(backendState('deepseek', { keySet: true, keySource: 'own', claude: claude() }), { text: 'Own key saved', tone: 'success' });
  assert.deepEqual(backendState('deepseek', { keySet: true, keySource: 'translator', claude: claude() }), { text: 'Key from translation', tone: 'success' });
});

test('the dim line is what is set up: GLM its region and host, DeepSeek the models the person set', async () => {
  const { backendSummary } = await load();
  const regions = [{ id: 'cn', label: 'China', host: 'open.bigmodel.cn' }];
  assert.deepEqual(backendSummary('glm', { region: 'cn', regions, claude: claude() }), { label: 'China', text: 'open.bigmodel.cn' });
  assert.equal(backendSummary('glm', null), null);
  assert.equal(backendSummary('deepseek', { claude: claude() }), null);
  assert.deepEqual(backendSummary('deepseek', { claude: claude('mine', 'd-small') }), { text: 'mine' });
  assert.deepEqual(backendSummary('deepseek', { claude: claude('mine', 'quick') }), { text: 'mine · quick' });
});

test('Bailian says whether a key is saved, with its region and workspace; nothing while that is not known', async () => {
  const { voiceRowState, voiceSummary } = await load();
  const saved = { ready: true, reason: null, hasKey: true, workspace: 'ws-1' };
  assert.deepEqual(voiceRowState(saved), { text: 'Key saved', tone: 'success' });
  assert.deepEqual(voiceRowState({ ready: false, reason: 'no_key', hasKey: false, workspace: '' }), { text: 'No key', tone: 'default' });
  for (const reason of ['unsupported', 'home_older', 'offline', 'failed']) assert.equal(voiceRowState({ ready: false, reason, hasKey: false, workspace: '' }), null, reason);
  assert.equal(voiceRowState({ ready: null, reason: null, hasKey: false, workspace: '' }), null);
  assert.deepEqual(voiceSummary(saved, 'Beijing'), { region: 'Beijing', workspace: 'ws-1' });
  assert.equal(voiceSummary(saved, undefined), null);
  assert.equal(voiceSummary({ ...saved, hasKey: false }, 'Beijing'), null);
});
