// Claude backends (docs/design/claude-backends.md): the environment of a backend terminal (lib/claude-backends.js), the saved key and models
// (services/claude-backends.js: encrypted, never in a view, a key typed for the translator copied here once), the settings routes and the settings sync value.
// No terminal is started and no provider is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-backends-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const db = require('../db');
const SECRET = 'claude-backends-test-secret-claude-backends-test';
const lib = require('../lib/claude-backends');
const { createClaudeBackends, exportForSync, importFromSync } = require('../services/claude-backends');
const { createTranslator } = require('../services/translator');

const KEY = 'sk-test-deepseek-OWN-KEY-0001';
const TRANSLATOR_KEY = 'sk-test-deepseek-TRANSLATOR-KEY-0002';
const rawRow = owner => db.prepare('SELECT value FROM system_state WHERE key = ?').get(`claude-backends:${owner}`);

test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('the environment of a backend terminal: the provider, the models, the key, and none of the host\'s conflicting variables', () => {
  const host = { PATH: '/bin', ANTHROPIC_API_KEY: 'host-anthropic-key', ANTHROPIC_BASE_URL: 'https://host.example', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_MODEL: 'host-model', HOME: '/h' };
  const { env, settingsEnv } = lib.applyBackendEnv(host, 'deepseek', { apiKey: KEY, model: '', smallModel: '' });
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, KEY);
  assert.equal(env.ANTHROPIC_API_KEY, undefined, 'the host\'s Anthropic key does not reach it');
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(env.ANTHROPIC_MODEL, lib.BACKENDS.deepseek.model);
  assert.equal(env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro[1m]', 'the opus tier is Pro');
  assert.equal(env.CLAUDE_CODE_EFFORT_LEVEL, 'max');
  assert.equal(settingsEnv.CLAUDE_CODE_EFFORT_LEVEL, 'max', 'the effort level is repeated in the settings env');
  assert.equal(settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro[1m]');
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, lib.BACKENDS.deepseek.model);
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, lib.BACKENDS.deepseek.smallModel);
  assert.equal(env.ANTHROPIC_SMALL_FAST_MODEL, lib.BACKENDS.deepseek.smallModel);
  assert.equal(env.CLAUDE_CODE_SUBAGENT_MODEL, lib.BACKENDS.deepseek.smallModel);
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(env.TA_CLAUDE_BACKEND, 'deepseek');
  assert.equal(env.HOME, '/h', 'unrelated variables stay');
  assert.equal(host.ANTHROPIC_API_KEY, 'host-anthropic-key', 'the host object is not changed');
  assert.equal(JSON.stringify(settingsEnv).includes(KEY), false, 'the part for the settings JSON holds no key');
  assert.equal(settingsEnv.ANTHROPIC_AUTH_TOKEN, undefined);
  // The person's own models win over the constants.
  const custom = lib.applyBackendEnv(host, 'deepseek', { apiKey: KEY, model: 'deepseek-v4-pro', smallModel: 'deepseek-flash' });
  assert.equal(custom.env.ANTHROPIC_MODEL, 'deepseek-v4-pro');
  assert.equal(custom.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-v4-pro', 'the sonnet tier follows the person\'s model');
  assert.equal(custom.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro[1m]', 'the opus tier stays Pro');
  assert.equal(custom.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'deepseek-flash');
  assert.throws(() => lib.applyBackendEnv(host, 'nope', { apiKey: KEY }), /INVALID_BACKEND/);
});

test('a server started inside a backend terminal passes neither its provider nor its key on', () => {
  const inside = lib.applyBackendEnv({ PATH: '/bin' }, 'deepseek', { apiKey: KEY }).env;
  const clean = lib.withoutBackendEnv(inside);
  assert.deepEqual(Object.keys(clean), ['PATH']);
  assert.equal('CLAUDE_CODE_EFFORT_LEVEL' in clean, false);
  const plain = { PATH: '/bin', ANTHROPIC_API_KEY: 'mine' };
  assert.equal(lib.withoutBackendEnv(plain), plain, 'an environment without the marker is left alone');
});

test('cleanBackend: none is the default, only a Claude terminal has one, unknown is refused', () => {
  assert.equal(lib.cleanBackend('claude', undefined), null);
  assert.equal(lib.cleanBackend('claude', null), null);
  assert.equal(lib.cleanBackend('claude', ''), null);
  assert.equal(lib.cleanBackend('claude', 'deepseek'), 'deepseek');
  for (const [agent, value] of [['claude', 'gpt'], ['claude', 5], ['codex', 'deepseek'], ['opencode', 'deepseek'], [undefined, 'deepseek']]) {
    assert.throws(() => lib.cleanBackend(agent, value), error => error.message === 'INVALID_BACKEND' && error.statusCode === 400, `${agent} ${value}`);
  }
});

test('the saved key is encrypted, never in a view, and an empty key keeps it; clear removes it and keeps the models', () => {
  const service = createClaudeBackends({ db, sessionSecret: SECRET });
  assert.deepEqual(service.view('alice').deepseek, { keySet: false, keySource: null, model: lib.BACKENDS.deepseek.model, small_model: lib.BACKENDS.deepseek.smallModel, default_model: lib.BACKENDS.deepseek.model, default_small_model: lib.BACKENDS.deepseek.smallModel });
  assert.equal(service.resolve('alice', 'deepseek'), null);
  const saved = service.save('alice', { api_key: ` ${KEY} `, model: 'deepseek-v4-pro' });
  assert.deepEqual([saved.deepseek.keySet, saved.deepseek.keySource, saved.deepseek.model, saved.deepseek.small_model], [true, 'own', 'deepseek-v4-pro', lib.BACKENDS.deepseek.smallModel]);
  assert.equal(JSON.stringify(saved).includes(KEY), false, 'the answer holds no key');
  assert.equal(rawRow('alice').value.includes(KEY), false, 'the row is encrypted');
  assert.equal(service.resolve('alice', 'deepseek').apiKey, KEY);
  // An empty key keeps the saved one; only the model changes.
  service.save('alice', { api_key: '', small_model: 'deepseek-flash' });
  assert.deepEqual([service.resolve('alice', 'deepseek').apiKey, service.resolve('alice', 'deepseek').model, service.resolve('alice', 'deepseek').smallModel], [KEY, 'deepseek-v4-pro', 'deepseek-flash']);
  // Other people have their own.
  assert.equal(service.resolve('bob', 'deepseek'), null);
  const cleared = service.save('alice', { clear: true });
  assert.equal(cleared.deepseek.keySet, false);
  assert.equal(cleared.deepseek.model, 'deepseek-v4-pro', 'the models stay');
  assert.equal(service.resolve('alice', 'deepseek'), null);
  // An empty model means the default again.
  assert.equal(service.save('alice', { model: '', small_model: '' }).deepseek.model, lib.BACKENDS.deepseek.model);
  assert.equal(rawRow('alice'), undefined, 'nothing is kept when nothing is set');
});

test('validation: odd keys and model names are refused before anything is written', () => {
  const service = createClaudeBackends({ db, sessionSecret: SECRET });
  for (const body of [{ api_key: 'a b' }, { api_key: 'line\nbreak' }, { api_key: 'x'.repeat(513) }, { model: 'bad model' }, { model: 'x'.repeat(81) }, { small_model: '$(rm)' }, { backend: 'gpt' }]) {
    assert.throws(() => service.save('carol', body), error => error.statusCode === 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal(rawRow('carol'), undefined);
  for (const good of ['deepseek-flash[1m]', 'deepseek-v4-pro', 'vendor/model:tag']) assert.doesNotThrow(() => service.save('carol', { model: good }), good);
});

test('a DeepSeek key typed for the translator is copied here once, the translator\'s copy stays, and a key saved here wins', () => {
  const translator = createTranslator({ db, sessionSecret: SECRET });
  translator.saveConfig('dave', { provider: 'deepseek', apiKey: TRANSLATOR_KEY });
  const service = createClaudeBackends({ db, sessionSecret: SECRET });
  const view = service.view('dave').deepseek;
  assert.deepEqual([view.keySet, view.keySource], [true, 'own'], 'the key is kept here now');
  assert.equal(JSON.stringify(service.view('dave')).includes(TRANSLATOR_KEY), false);
  assert.equal(service.resolve('dave', 'deepseek').apiKey, TRANSLATOR_KEY);
  assert.ok(rawRow('dave'), 'copied here');
  assert.equal(translator.providerConfig('dave', 'deepseek').apiKey, TRANSLATOR_KEY, 'the translator still has its key');
  service.save('dave', { api_key: KEY });
  assert.deepEqual([service.view('dave').deepseek.keySource, service.resolve('dave', 'deepseek').apiKey], ['own', KEY]);
  assert.equal(translator.providerConfig('dave', 'deepseek').apiKey, KEY, 'the translator uses the key of this place');
  // Removing the key here removes the translator's old copy too, or it would be copied back.
  service.save('dave', { clear: true });
  assert.deepEqual([service.view('dave').deepseek.keySet, service.view('dave').deepseek.keySource], [false, null]);
  assert.equal(translator.providerConfig('dave', 'deepseek').apiKey, '');
});

test('the settings routes answer status only, accept the key and the models, and refuse a bad value', async () => {
  const service = createClaudeBackends({ db, sessionSecret: SECRET });
  const app = express();
  app.use((req, res, next) => { req.session = { user: { login: 'erin' } }; next(); });
  app.use('/api/claude-backends', require('../routes/claude-backends').createClaudeBackendsRouter({ service, requireAuth: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/claude-backends/settings`;
  try {
    const call = async (method, body) => {
      const response = await fetch(base, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, text: await response.text() };
    };
    const first = await call('GET');
    assert.equal(first.status, 200);
    assert.deepEqual(JSON.parse(first.text).deepseek.keySet, false);
    const put = await call('PUT', { api_key: KEY, model: 'deepseek-v4-pro', small_model: 'deepseek-flash' });
    assert.equal(put.status, 200);
    assert.equal(put.text.includes(KEY), false);
    assert.deepEqual(JSON.parse(put.text).deepseek, { keySet: true, keySource: 'own', model: 'deepseek-v4-pro', small_model: 'deepseek-flash', default_model: lib.BACKENDS.deepseek.model, default_small_model: lib.BACKENDS.deepseek.smallModel });
    assert.equal((await call('GET')).text.includes(KEY), false);
    const bad = await call('PUT', { api_key: 'has space' });
    assert.equal(bad.status, 400);
    assert.match(JSON.parse(bad.text).error, /API key contains invalid characters/);
    assert.equal(bad.text.includes('has space'), false, 'the refused key is not echoed');
    assert.equal((await call('PUT', { clear: true })).status, 200);
    assert.equal(JSON.parse((await call('GET')).text).deepseek.keySet, false);
  } finally { await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }); }
});

test('the settings sync value: exported with the key, imported only when well-formed', () => {
  const deps = { db, sessionSecret: SECRET };
  const service = createClaudeBackends(deps);
  service.save('fred', { api_key: KEY, model: 'deepseek-v4-pro' });
  assert.deepEqual(exportForSync(deps, 'fred'), { deepseek: { apiKey: KEY, model: 'deepseek-v4-pro', smallModel: '' } });
  importFromSync(deps, 'gina', { deepseek: { apiKey: KEY, model: '', smallModel: 'deepseek-flash' }, unknown: { apiKey: 'x' } });
  assert.deepEqual(exportForSync(deps, 'gina'), { deepseek: { apiKey: KEY, model: '', smallModel: 'deepseek-flash' } }, 'only the known backends are kept');
  for (const bad of ['text', ['x'], { deepseek: { apiKey: 'has space' } }, { deepseek: { model: 'bad model' } }, { gpt: {} }]) {
    assert.throws(() => importFromSync(deps, 'hank', bad), /INVALID_SYNC_VALUE/, JSON.stringify(bad));
  }
  assert.equal(rawRow('hank'), undefined);
  importFromSync(deps, 'gina', null);
  assert.equal(exportForSync(deps, 'gina'), null, 'null removes it');
});
