// Agent backends settings (docs/design/agent-backends.md, "Settings"): resolve per backend, the view (never a key), the save rules, the two stores
// (the DeepSeek key in the old claude-backends row, GLM in agent-backends), the sync value and the routes. No terminal is started and no provider is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-agent-backends-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const db = require('../db');
const SECRET = 'agent-backends-test-secret-agent-backends-test';
const registry = require('../lib/agent-backends');
const { createAgentBackends, exportForSync, importFromSync, SYNC_GROUP } = require('../services/agent-backends');
const { createClaudeBackends, exportForSync: exportClaude } = require('../services/claude-backends');
const syncStore = require('../services/settings-sync-store');

const DS_KEY = 'sk-test-deepseek-OWN-KEY-0001';
const TR_KEY = 'sk-test-deepseek-TRANSLATOR-KEY-0002';
const GLM_KEY = 'sk-test-glm-OWN-KEY-0003';
const rawRow = key => db.prepare('SELECT value FROM system_state WHERE key = ?').get(key);
const make = (translatorKey = () => '') => createAgentBackends({ db, sessionSecret: SECRET, translatorKey });

test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('resolve: no key is null; an own key resolves for each backend; DeepSeek falls back to the translator key', () => {
  const service = make(owner => (owner === 'tia' ? TR_KEY : ''));
  assert.equal(service.resolve('amy', 'deepseek'), null);
  assert.equal(service.resolve('amy', 'glm'), null);
  assert.equal(service.resolve('amy', 'official'), null);
  assert.equal(service.resolve('amy', 'nonsense'), null);
  assert.equal(service.resolve('amy', 'toString'), null);
  service.save('amy', { backend: 'deepseek', api_key: DS_KEY, claude_model: 'deepseek-v4-pro' });
  assert.deepEqual(service.resolve('amy', 'deepseek'), { apiKey: DS_KEY, keySource: 'own', region: '', claudeModel: 'deepseek-v4-pro', claudeSmallModel: '' });
  service.save('amy', { backend: 'glm', api_key: GLM_KEY, region: 'intl', claude_model: 'glm-5.4', claude_small_model: 'glm-5.3-flash' });
  assert.deepEqual(service.resolve('amy', 'glm'), { apiKey: GLM_KEY, keySource: 'own', region: 'intl', claudeModel: 'glm-5.4', claudeSmallModel: 'glm-5.3-flash' });
  const viaTranslator = service.resolve('tia', 'deepseek');
  assert.equal(viaTranslator.apiKey, TR_KEY);
  assert.equal(viaTranslator.keySource, 'translator');
  assert.equal(service.resolve('tia', 'glm'), null, 'the translator key never serves GLM');
  // Owners do not see each other's keys.
  assert.equal(service.resolve('bob', 'glm'), null);
  // The config is what the registry takes.
  const env = registry.claudeEnv('glm', service.resolve('amy', 'glm')).set;
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, GLM_KEY);
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
});

test('the view shows status, the models in effect and the defaults, and never a key', () => {
  const service = make();
  const empty = service.view('cat');
  assert.deepEqual(Object.keys(empty), ['backends']);
  assert.deepEqual(empty.backends.deepseek, {
    label: 'DeepSeek', keySet: false, keySource: null,
    claude: { model: 'deepseek-flash[1m]', small_model: 'deepseek-flash', default_model: 'deepseek-flash[1m]', default_small_model: 'deepseek-flash' },
  });
  assert.deepEqual(empty.backends.glm, {
    label: 'GLM', keySet: false, keySource: null, region: 'cn',
    regions: [{ id: 'cn', label: 'China', host: 'open.bigmodel.cn' }, { id: 'intl', label: 'International', host: 'api.z.ai' }],
    claude: { model: 'glm-5.4[1m]', small_model: 'glm-5.3-flash[1m]', default_model: 'glm-5.4[1m]', default_small_model: 'glm-5.3-flash[1m]' },
  });
  service.save('cat', { backend: 'glm', api_key: GLM_KEY, region: 'intl' });
  service.save('cat', { backend: 'deepseek', api_key: DS_KEY });
  const after = service.view('cat');
  assert.equal(JSON.stringify(after).includes(GLM_KEY), false);
  assert.equal(JSON.stringify(after).includes(DS_KEY), false);
  assert.equal(after.backends.glm.keySet, true);
  assert.equal(after.backends.glm.keySource, 'own');
  assert.equal(after.backends.glm.region, 'intl');
  assert.equal('codex' in after.backends.glm, false, 'no Codex part any more');
  assert.equal('codex' in after.backends.deepseek, false);
  assert.equal(after.backends.deepseek.keySource, 'own');
});

test('save rules: an empty key keeps the saved one, clear removes only the key, an empty model is the default', () => {
  const service = make();
  service.save('dan', { backend: 'glm', api_key: GLM_KEY, claude_model: 'glm-5.4', region: 'intl' });
  service.save('dan', { backend: 'glm', api_key: '' });
  assert.equal(service.resolve('dan', 'glm').apiKey, GLM_KEY, 'an empty key keeps the saved one');
  assert.equal(service.resolve('dan', 'glm').claudeModel, 'glm-5.4', 'a field that is not sent stays');
  service.save('dan', { backend: 'glm', claude_model: '' });
  assert.equal(service.view('dan').backends.glm.claude.model, 'glm-5.4[1m]', 'an empty model is the default');
  service.save('dan', { backend: 'glm', clear: true });
  assert.equal(service.resolve('dan', 'glm'), null);
  assert.equal(service.view('dan').backends.glm.keySet, false);
  assert.equal(service.view('dan').backends.glm.region, 'intl', 'the other fields stay');
  service.save('dan', { backend: 'glm', region: '' });
  assert.equal(rawRow('agent-backends:dan'), undefined, 'nothing useful is kept: the row is removed');
  assert.equal(service.view('dan').backends.glm.region, 'cn');
});

test('save rules: bad input is refused with an English message and nothing is written', () => {
  const service = make();
  const refuse = (body, pattern) => assert.throws(() => service.save('eve', body), error => error.statusCode === 400 && pattern.test(error.message) && !error.message.includes('sk-bad'));
  refuse({ backend: 'official', api_key: 'x' }, /Unknown backend/);
  refuse({ api_key: 'x' }, /Unknown backend/);
  refuse({ backend: 'glm', api_key: 'sk-bad key' }, /The GLM API key contains invalid characters/);
  refuse({ backend: 'glm', api_key: 'sk-bad\nkey' }, /invalid characters/);
  refuse({ backend: 'glm', api_key: 'sk-bad\u0000' }, /invalid characters/);
  refuse({ backend: 'glm', api_key: 'sk-bad'.padEnd(513, 'a') }, /too long \(at most 512 characters\)/);
  refuse({ backend: 'deepseek', api_key: 'sk-bad key' }, /The DeepSeek API key contains invalid characters/);
  refuse({ backend: 'glm', region: 'moon' }, /Unknown region/);
  refuse({ backend: 'glm', claude_model: 'bad model' }, /Invalid model name/);
  refuse({ backend: 'glm', claude_small_model: '-x' }, /Invalid model name/);
  refuse({ backend: 'glm', claude_model: 'x'.repeat(81) }, /Invalid model name/);
  refuse({ backend: 'deepseek', claude_model: 'a b' }, /Invalid model name/);
  assert.equal(service.save('eve', { backend: 'glm', api_key: 'k'.repeat(512) }).backends.glm.keySet, true, '512 characters is allowed');
  // A refused DeepSeek save leaves the old store untouched, too.
  assert.throws(() => service.save('fay', { backend: 'deepseek', api_key: DS_KEY, claude_model: 'a b' }), /Invalid model name/);
  assert.equal(service.resolve('fay', 'deepseek'), null);
  assert.equal(rawRow('claude-backends:fay'), undefined);
  assert.equal(rawRow('agent-backends:fay'), undefined);
});

test('the DeepSeek key lands in the old store and syncs through claude-backends; GLM lands in the new one', () => {
  const service = make();
  service.save('gus', { backend: 'deepseek', api_key: DS_KEY, claude_model: 'deepseek-v4-pro' });
  const exported = { db, sessionSecret: SECRET };
  assert.deepEqual(exportClaude(exported, 'gus'), { deepseek: { apiKey: DS_KEY, model: 'deepseek-v4-pro', smallModel: '' } });
  assert.equal(exportForSync(exported, 'gus'), null, 'nothing of DeepSeek is in the new store');
  assert.equal(createClaudeBackends({ db, sessionSecret: SECRET }).resolve('gus', 'deepseek').apiKey, DS_KEY);
  service.save('gus', { backend: 'glm', api_key: GLM_KEY });
  assert.equal(exportClaude(exported, 'gus').glm, undefined, 'GLM never enters the old row');
  assert.equal(exportForSync(exported, 'gus').glm.apiKey, GLM_KEY);
  // Both rows are encrypted at rest.
  for (const key of ['claude-backends:gus', 'agent-backends:gus']) {
    const raw = rawRow(key).value;
    assert.equal(raw.includes(DS_KEY) || raw.includes(GLM_KEY), false, `${key} holds no plain key`);
  }
  // The save calls the sync hook of each group.
  const groups = [];
  const off = syncStore.onSettingChanged(group => groups.push(group));
  try {
    service.save('gus', { backend: 'glm', region: 'intl' });
    service.save('gus', { backend: 'deepseek', api_key: 'sk-test-deepseek-NEW-KEY-0009' });
  } finally { off(); }
  assert.ok(groups.includes(SYNC_GROUP) && groups.includes('claude-backends'));
});

test('sync: export and import round trip, and a malformed value is refused before anything is written', () => {
  const service = make();
  service.save('hal', { backend: 'glm', api_key: GLM_KEY, region: 'intl', claude_model: 'glm-5.4', codex_model: 'glm-5-turbo' }); // a Codex model of an older page is ignored
  service.save('hal', { backend: 'deepseek', codex_model: 'deepseek-v4-pro' });
  assert.equal(SYNC_GROUP, 'agent-backends');
  const exported = exportForSync({ db, sessionSecret: SECRET }, 'hal');
  assert.deepEqual(exported, { glm: { apiKey: GLM_KEY, region: 'intl', claudeModel: 'glm-5.4', claudeSmallModel: '' } });
  importFromSync({ db, sessionSecret: SECRET }, 'ivy', JSON.parse(JSON.stringify(exported)));
  assert.deepEqual(exportForSync({ db, sessionSecret: SECRET }, 'ivy'), exported);
  assert.deepEqual(make().resolve('ivy', 'glm'), { apiKey: GLM_KEY, keySource: 'own', region: 'intl', claudeModel: 'glm-5.4', claudeSmallModel: '' });
  // A null value removes the row.
  importFromSync({ db, sessionSecret: SECRET }, 'ivy', null);
  assert.equal(exportForSync({ db, sessionSecret: SECRET }, 'ivy'), null);
  // Refusals leave the stored value as it was.
  for (const bad of ['sk-plain', ['glm'], 7, { glm: { apiKey: 'a b' } }, { glm: { region: 'moon' } }, { glm: { claudeModel: 'bad model' } }, { other: {} }]) {
    assert.throws(() => importFromSync({ db, sessionSecret: SECRET }, 'hal', bad), /INVALID_SYNC_VALUE/, JSON.stringify(bad));
  }
  assert.deepEqual(exportForSync({ db, sessionSecret: SECRET }, 'hal'), exported);
  // Unknown fields are dropped, known ones kept.
  importFromSync({ db, sessionSecret: SECRET }, 'jon', { glm: { apiKey: GLM_KEY, region: 'cn', extra: 'x' }, other: { a: 1 } });
  assert.deepEqual(exportForSync({ db, sessionSecret: SECRET }, 'jon'), { glm: { apiKey: GLM_KEY, region: 'cn', claudeModel: '', claudeSmallModel: '' } });
  // An older engine still sends its Codex models: they are ignored, also when they are all there is, and the pull does not fail.
  importFromSync({ db, sessionSecret: SECRET }, 'kay', { glm: { apiKey: GLM_KEY, codexModel: 'glm-5-turbo' }, deepseek: { codexModel: 'deepseek-v4-pro' } });
  assert.deepEqual(exportForSync({ db, sessionSecret: SECRET }, 'kay'), { glm: { apiKey: GLM_KEY, region: '', claudeModel: '', claudeSmallModel: '' } });
  importFromSync({ db, sessionSecret: SECRET }, 'lee', { deepseek: { codexModel: 'deepseek-v4-pro' } });
  assert.equal(exportForSync({ db, sessionSecret: SECRET }, 'lee'), null);
});

test('the routes answer 200 with status only, 400 with the English message, and never a key', async () => {
  const service = make();
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: 'kim' } }; next(); });
  app.use('/api/agent-backends', require('../routes/agent-backends').createAgentBackendsRouter({ service, requireAuth: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/agent-backends/settings`;
  try {
    const call = async (method, body) => {
      const response = await fetch(base, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, cache: response.headers.get('cache-control'), text: await response.text() };
    };
    const first = await call('GET');
    assert.equal(first.status, 200);
    assert.equal(first.cache, 'no-store');
    assert.equal(JSON.parse(first.text).backends.glm.keySet, false);
    const put = await call('PUT', { backend: 'glm', api_key: GLM_KEY, region: 'intl' });
    assert.equal(put.status, 200);
    assert.equal(put.text.includes(GLM_KEY), false);
    assert.equal(JSON.parse(put.text).backends.glm.region, 'intl');
    assert.equal((await call('GET')).text.includes(GLM_KEY), false);
    const ds = await call('PUT', { backend: 'deepseek', api_key: DS_KEY });
    assert.equal(ds.status, 200);
    assert.equal(ds.text.includes(DS_KEY), false);
    assert.equal(JSON.parse(ds.text).backends.deepseek.keySource, 'own');
    for (const [body, pattern] of [[{ backend: 'glm', api_key: 'has space' }, /GLM API key contains invalid characters/], [{ backend: 'glm', region: 'moon' }, /Unknown region/],
      [{ backend: 'deepseek', api_key: 'has space' }, /DeepSeek API key contains invalid characters/], [{ backend: 'x' }, /Unknown backend/], [{ backend: 'glm', claude_model: 'a b' }, /Invalid model name/]]) {
      const bad = await call('PUT', body);
      assert.equal(bad.status, 400);
      assert.match(JSON.parse(bad.text).error, pattern);
      assert.equal(bad.text.includes('has space'), false, 'the refused key is not echoed');
    }
    assert.equal((await call('PUT', { backend: 'glm', clear: true })).status, 200);
    assert.equal(JSON.parse((await call('GET')).text).backends.glm.keySet, false);
  } finally { await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }); }
});
