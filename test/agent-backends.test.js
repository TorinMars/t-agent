// The registry of agent backends (lib/agent-backends.js, "Agent backends" in docs/design/agent-backends.md): the environment of a Claude terminal for
// every backend and region, the key only where it belongs, the markers, the validation and the capabilities.
// No terminal is started and no provider is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib/agent-backends');

const KEY = 'sk-test-AGENT-BACKENDS-KEY-0001';
const claude = (backend, config = {}) => lib.claudeEnv(backend, { apiKey: KEY, ...config });

test('Claude on DeepSeek: every variable of the table', () => {
  const { set, settingsEnv } = claude('deepseek');
  assert.deepEqual(set, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_MODEL: 'deepseek-flash[1m]',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-v4-pro[1m]',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-flash[1m]',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash',
    ANTHROPIC_SMALL_FAST_MODEL: 'deepseek-flash',
    CLAUDE_CODE_SUBAGENT_MODEL: 'deepseek-flash',
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '786432',
    CLAUDE_CODE_EFFORT_LEVEL: 'max',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_AUTH_TOKEN: KEY,
    TA_AGENT_BACKEND: 'deepseek',
    TA_CLAUDE_BACKEND: 'deepseek',
  });
  for (const name of ['ANTHROPIC_DEFAULT_FABLE_MODEL', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'API_TIMEOUT_MS', 'DISABLE_TELEMETRY', 'CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT']) assert.equal(name in set, false, `${name} is not set`);
  assert.equal(settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro[1m]');
});

test('Claude on GLM, China: every variable of the table', () => {
  for (const config of [{}, { region: 'cn' }, { region: '' }, { region: 'nowhere' }]) {
    const { set } = claude('glm', config);
    assert.deepEqual(set, {
      ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
      ANTHROPIC_MODEL: 'glm-5.4[1m]',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4[1m]',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'glm-5.4[1m]',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash[1m]',
      ANTHROPIC_SMALL_FAST_MODEL: 'glm-5.3-flash[1m]',
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '512000',
      API_TIMEOUT_MS: '3000000',
      DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ANTHROPIC_AUTH_TOKEN: KEY,
      TA_AGENT_BACKEND: 'glm',
      TA_CLAUDE_BACKEND: 'glm',
    }, JSON.stringify(config));
  }
});

test('Claude on GLM, international: every variable of the table', () => {
  const { set } = claude('glm', { region: 'intl' });
  assert.deepEqual(set, {
    ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
    ANTHROPIC_MODEL: 'glm-5.4[1m]',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4[1m]',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash[1m]',
    ANTHROPIC_SMALL_FAST_MODEL: 'glm-5.3-flash[1m]',
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000',
    API_TIMEOUT_MS: '3000000',
    DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: '0',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_AUTH_TOKEN: KEY,
    TA_AGENT_BACKEND: 'glm',
    TA_CLAUDE_BACKEND: 'glm',
  });
});

test('the person\'s models win; the opus tier of DeepSeek stays Pro and of GLM follows the model', () => {
  const ds = claude('deepseek', { claudeModel: 'deepseek-v4-pro', claudeSmallModel: 'deepseek-flash[1m]' }).set;
  assert.equal(ds.ANTHROPIC_MODEL, 'deepseek-v4-pro');
  assert.equal(ds.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-v4-pro');
  assert.equal(ds.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro[1m]');
  assert.equal(ds.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'deepseek-flash[1m]');
  assert.equal(ds.CLAUDE_CODE_SUBAGENT_MODEL, 'deepseek-flash[1m]');
  const glm = claude('glm', { claudeModel: 'glm-5-turbo', claudeSmallModel: 'glm-5.3-flash' }).set;
  assert.equal(glm.ANTHROPIC_MODEL, 'glm-5-turbo');
  assert.equal(glm.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5-turbo');
  assert.equal(glm.ANTHROPIC_DEFAULT_FABLE_MODEL, 'glm-5-turbo');
  assert.equal(glm.ANTHROPIC_SMALL_FAST_MODEL, 'glm-5.3-flash');
});

test('the key is only in `set`, never in the part for the settings JSON', () => {
  for (const [backend, config] of [['deepseek', {}], ['glm', {}], ['glm', { region: 'intl' }]]) {
    const { set, settingsEnv } = claude(backend, config);
    assert.equal(set.ANTHROPIC_AUTH_TOKEN, KEY);
    assert.equal(JSON.stringify(settingsEnv).includes(KEY), false);
    assert.equal('ANTHROPIC_AUTH_TOKEN' in settingsEnv, false);
    assert.equal('TA_AGENT_BACKEND' in settingsEnv || 'TA_CLAUDE_BACKEND' in settingsEnv, false, 'no marker in the settings JSON');
    for (const [name, value] of Object.entries(settingsEnv)) assert.equal(set[name], value, `${name} is the same in both`);
  }
  assert.throws(() => lib.claudeEnv('nope', { apiKey: KEY }), /INVALID_BACKEND/);
  assert.throws(() => lib.claudeEnv('official', { apiKey: KEY }), /INVALID_BACKEND/);
});

test('applyClaudeEnv removes the host\'s conflicting variables, keeps the others and does not change the host object', () => {
  const host = { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'host-key', ANTHROPIC_BASE_URL: 'https://host.example', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_DEFAULT_FABLE_MODEL: 'f', ANTHROPIC_DEFAULT_MODEL: 'm', CLAUDE_CODE_MAX_CONTEXT_TOKENS: '9' };
  const { env } = lib.applyClaudeEnv(host, 'deepseek', { apiKey: KEY });
  for (const name of lib.CONFLICTING_ENV) if (!(name in env && ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'].includes(name))) assert.equal(env[name], undefined, name);
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.HOME, '/h');
  assert.equal(host.ANTHROPIC_API_KEY, 'host-key');
  for (const name of ['ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_DEFAULT_MODEL', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS']) assert.ok(lib.CONFLICTING_ENV.includes(name));
  // GLM international sets CLAUDE_CODE_MAX_CONTEXT_TOKENS itself; the host's value of 9 does not survive.
  assert.equal(lib.applyClaudeEnv(host, 'glm', { apiKey: KEY, region: 'intl' }).env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '1000000');
  assert.equal(lib.applyClaudeEnv(host, 'glm', { apiKey: KEY }).env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, undefined);
});

test('there is no launch of a Codex terminal and no Codex part in a backend', () => {
  assert.equal('codexLaunch' in lib, false);
  assert.equal('CODEX_KEY_ENV' in lib, false);
  for (const spec of Object.values(lib.BACKENDS)) assert.equal('codex' in spec, false);
});

test('cleanBackend: every agent and value', () => {
  for (const agent of ['claude']) {
    for (const empty of [undefined, null, '', 'official']) assert.equal(lib.cleanBackend(agent, empty), null);
    assert.equal(lib.cleanBackend(agent, 'deepseek'), 'deepseek');
    assert.equal(lib.cleanBackend(agent, 'glm'), 'glm');
    for (const bad of ['openai', 'DeepSeek', 'toString', 5, {}, true]) assert.throws(() => lib.cleanBackend(agent, bad), e => e.message === 'INVALID_BACKEND' && e.statusCode === 400, String(bad));
  }
  for (const agent of ['opencode', 'notebook', 'plain', 'codex', undefined, null, 'toString']) {
    for (const empty of [undefined, null, '', 'official']) assert.equal(lib.cleanBackend(agent, empty), null);
    for (const value of ['deepseek', 'glm', 'nope']) assert.throws(() => lib.cleanBackend(agent, value), e => e.message === 'INVALID_BACKEND' && e.statusCode === 400);
  }
});

test('isBackend and regionOf', () => {
  assert.equal(lib.isBackend('deepseek'), true);
  assert.equal(lib.isBackend('glm'), true);
  for (const v of ['official', '', null, undefined, 'toString', 'constructor', 3]) assert.equal(lib.isBackend(v), false);
  assert.equal(lib.regionOf('deepseek', {}), null);
  assert.equal(lib.regionOf('nope', {}), null);
  assert.equal(lib.regionOf('glm', {}).id, 'cn');
  assert.equal(lib.regionOf('glm', null).id, 'cn');
  assert.equal(lib.regionOf('glm', { region: 'intl' }).host, 'api.z.ai');
  assert.equal(lib.regionOf('glm', { region: 'cn' }).host, 'open.bigmodel.cn');
  assert.equal(lib.regionOf('glm', { region: 'bogus' }).id, 'cn');
});

test('a server started inside a backend terminal passes neither the provider nor the key on', () => {
  const clean = { PATH: '/bin', HOME: '/h' };
  for (const [backend, config] of [['deepseek', {}], ['glm', {}], ['glm', { region: 'intl' }]]) {
    const inside = lib.applyClaudeEnv(clean, backend, { apiKey: KEY, ...config }).env;
    assert.deepEqual(lib.withoutBackendEnv(inside), clean, backend);
    // Either marker alone is enough (an older server set only TA_CLAUDE_BACKEND).
    const onlyOld = { ...inside }; delete onlyOld.TA_AGENT_BACKEND;
    assert.deepEqual(lib.withoutBackendEnv(onlyOld), clean);
    const onlyNew = { ...inside }; delete onlyNew.TA_CLAUDE_BACKEND;
    assert.deepEqual(lib.withoutBackendEnv(onlyNew), clean);
  }
  const plain = { PATH: '/bin', ANTHROPIC_API_KEY: 'person\'s own', DISABLE_TELEMETRY: '1' };
  assert.equal(lib.withoutBackendEnv(plain), plain, 'an environment without a marker is returned as it is');
  assert.equal(lib.withoutBackendEnv(null), null);
});

test('backendOfModel and capabilityOf', () => {
  assert.equal(lib.backendOfModel('deepseek-flash[1m]'), 'deepseek');
  assert.equal(lib.backendOfModel('DeepSeek-V4-Pro'), 'deepseek');
  assert.equal(lib.backendOfModel('glm-5.4'), 'glm');
  assert.equal(lib.backendOfModel('GLM-5.3-flash[1m]'), 'glm');
  for (const m of ['claude-opus-4', 'gpt-5', '', null, undefined, 'my-deepseek', 7]) assert.equal(lib.backendOfModel(m), null);
  assert.equal(lib.capabilityOf('claude', 'deepseek'), 'terminal:claude-backend');
  assert.equal(lib.capabilityOf('claude', 'glm'), 'terminal:backend:claude:glm');
  assert.deepEqual([...lib.CAPABILITIES], ['terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend-switch', 'terminal:fork']);
  assert.equal(lib.CAPABILITIES.some(name => /codex/i.test(name)), false, 'no Codex capability');
  for (const agent of lib.AGENTS_WITH_BACKENDS) for (const backend of Object.keys(lib.BACKENDS)) assert.ok(lib.CAPABILITIES.includes(lib.capabilityOf(agent, backend)), `${agent} ${backend}`);
});

test('constants: markers, model names', () => {
  assert.equal(lib.MARKER, 'TA_AGENT_BACKEND');
  assert.equal(lib.CLAUDE_MARKER, 'TA_CLAUDE_BACKEND');
  assert.deepEqual([...lib.AGENTS_WITH_BACKENDS], ['claude']);
  for (const m of ['deepseek-flash', 'deepseek-flash[1m]', 'glm-5.4[1m]', 'vendor/model:tag']) assert.match(m, lib.MODEL_NAME);
  for (const m of ['', 'a b', '-x', 'x;rm', 'x$(y)', 'x'.repeat(81)]) assert.doesNotMatch(m, lib.MODEL_NAME);
  assert.ok(Object.isFrozen(lib.BACKENDS) && Object.isFrozen(lib.BACKENDS.glm.regions.cn));
});

test('a chat on a provider: its own models, main first, one entry per model, with the levels that make a difference', () => {
  assert.deepEqual(lib.providerModels('deepseek', null).map(entry => [entry.id, entry.name, entry.efforts, entry.default_effort, entry.provider]), [
    ['deepseek-flash[1m]', 'DeepSeek Flash', ['low', 'high', 'max'], 'max', true],
    ['deepseek-v4-pro[1m]', 'DeepSeek V4 Pro', ['low', 'high', 'max'], 'max', true],
  ]);
  assert.deepEqual(lib.providerModels('glm', {}).map(entry => [entry.id, entry.name, entry.efforts, entry.default_effort]), [
    ['glm-5.4[1m]', 'GLM-5.4', ['low', 'high', 'max'], 'high'],
    ['glm-5.3-flash[1m]', 'GLM-5.3 Flash', ['low', 'high', 'max'], 'high'],
  ]);
  const own = lib.providerModels('glm', { claudeModel: 'glm-5.2', claudeSmallModel: 'glm-4.7' });
  assert.deepEqual(own.map(entry => [entry.id, entry.efforts, entry.default_effort]), [['glm-5.2', ['high', 'max'], 'high'], ['glm-4.7', [], undefined]]);
});

test('a saved choice that the provider lacks falls back to its default', () => {
  const list = lib.providerModels('deepseek', {});
  assert.deepEqual(lib.providerChoice(list, { model: 'opus', effort: 'xhigh' }), { model: 'deepseek-flash[1m]', effort: 'max' });
  assert.deepEqual(lib.providerChoice(list, { model: 'deepseek-v4-pro', effort: 'low' }), { model: 'deepseek-v4-pro[1m]', effort: 'low' });
  assert.deepEqual(lib.providerChoice(list, {}), { model: 'deepseek-flash[1m]', effort: 'max' });
  assert.deepEqual(lib.providerChoice(lib.providerModels('glm', { claudeModel: 'glm-4.7' }), { effort: 'max' }), { model: 'glm-4.7', effort: null });
});
