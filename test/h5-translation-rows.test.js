'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/translation-rows.mjs');
const providers = { deepseek: { label: 'DeepSeek', has_key: true, model: 'deepseek-chat' }, glm: { label: 'GLM', hasApiKey: false, model: 'glm-4' } };

test('the translation row says the service, its key, the model and how it sends', async () => {
  const { translationRow } = await load();
  assert.deepEqual(translationRow(null), { state: null, desc: null });
  assert.deepEqual(translationRow({ provider: 'deepseek', providers, review: true }), { state: { text: 'DeepSeek', tone: 'success' }, desc: { text: '{1} · review before sending', args: ['deepseek-chat'] } });
  assert.deepEqual(translationRow({ provider: 'deepseek', providers, review: false }).desc, { text: '{1} · sent at once', args: ['deepseek-chat'] });
  assert.deepEqual(translationRow({ provider: 'glm', providers, review: false }).state, { text: 'No key', tone: 'warning' });
  assert.deepEqual(translationRow({ provider: '', providers, review: false }), { state: { text: 'Not set up', tone: 'default' }, desc: null });
});

test('a row of a linked service names it instead of this device', async () => {
  const { translationRow, recognitionRow } = await load();
  assert.deepEqual(translationRow({ provider: 'glm', providers, shared: { name: 'K01', online: true } }), { state: { text: 'Provided by {1}', tone: 'success', args: ['K01'] }, desc: null });
  assert.deepEqual(recognitionRow({ engine: 'Alibaba Cloud Bailian', shared: { name: 'K01', online: false } }).state, { text: 'Provided by {1} (offline)', tone: 'warning', args: ['K01'] });
});

test('the recognition row says the engine, its key and what is set of region, language and model', async () => {
  const { recognitionRow } = await load();
  assert.deepEqual(recognitionRow(null), { state: null, desc: null });
  assert.deepEqual(recognitionRow({ engine: 'Alibaba Cloud Bailian', hasKey: true, region: 'China', language: 'Chinese', model: 'asr-1' }), { state: { text: 'Alibaba Cloud Bailian', tone: 'success' }, desc: { text: 'China · Chinese · asr-1' } });
  assert.deepEqual(recognitionRow({ engine: 'Tencent Cloud', hasKey: false, region: '', language: 'Chinese', model: '' }), { state: { text: 'No key', tone: 'warning' }, desc: { text: 'Chinese' } });
  assert.deepEqual(recognitionRow({ engine: '', hasKey: false }), { state: { text: 'Not set up', tone: 'default' }, desc: null });
});
