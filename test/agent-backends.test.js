// The registry of agent backends (lib/agent-backends.js, "Agent backends" in docs/design/agent-backends.md): the environment of a Claude terminal and the
// launch of a Codex terminal for every backend and region, the key only where it belongs, the markers, the validation and the capabilities.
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

const codex = (backend, config = {}, options) => lib.codexLaunch(backend, { apiKey: KEY, ...config }, options);

test('Codex on DeepSeek: the flags in order and the variables', () => {
  const { env, flags } = codex('deepseek');
  assert.equal(flags, '-c model_provider=ta-deepseek -c model_providers.ta-deepseek.name=DeepSeek -c "model_providers.ta-deepseek.base_url=$TA_CODEX_BASE_URL" '
    + '-c model_providers.ta-deepseek.env_key=TA_CODEX_API_KEY -c model_providers.ta-deepseek.wire_api=responses -c model_reasoning_effort=high '
    + '-c model_context_window=1048576 -c web_search=disabled -m "$TA_CODEX_MODEL"');
  assert.deepEqual(env, { TA_CODEX_API_KEY: KEY, TA_CODEX_BASE_URL: '"https://api.deepseek.com/"', TA_CODEX_MODEL: 'deepseek-flash', TA_AGENT_BACKEND: 'deepseek' });
});

test('Codex on GLM: China has a context window, international leaves the flag out', () => {
  const cn = codex('glm');
  assert.equal(cn.flags, '-c model_provider=ta-glm -c model_providers.ta-glm.name=GLM -c "model_providers.ta-glm.base_url=$TA_CODEX_BASE_URL" '
    + '-c model_providers.ta-glm.env_key=TA_CODEX_API_KEY -c model_providers.ta-glm.wire_api=responses -c model_reasoning_effort=max '
    + '-c model_context_window=512000 -c web_search=disabled -m "$TA_CODEX_MODEL"');
  assert.deepEqual(cn.env, { TA_CODEX_API_KEY: KEY, TA_CODEX_BASE_URL: '"https://open.bigmodel.cn/api/v1"', TA_CODEX_MODEL: 'glm-5.4', TA_AGENT_BACKEND: 'glm' });
  const intl = codex('glm', { region: 'intl' });
  assert.equal(intl.env.TA_CODEX_BASE_URL, '"https://api.z.ai/api/v1"');
  assert.equal(intl.flags.includes('model_context_window'), false);
  assert.equal(intl.flags, cn.flags.replace(' -c model_context_window=512000', ''));
});

test('Codex: the catalog adds its flag and its variable, the person\'s model wins', () => {
  const none = codex('deepseek');
  const withCatalog = codex('deepseek', { codexModel: 'deepseek-v4-pro' }, { catalog: '/data/codex-backends/deepseek.json' });
  assert.equal(withCatalog.env.TA_CODEX_CATALOG, '"/data/codex-backends/deepseek.json"');
  assert.equal(withCatalog.env.TA_CODEX_MODEL, 'deepseek-v4-pro');
  assert.equal(withCatalog.flags, none.flags.replace('-c model_reasoning_effort', '-c "model_catalog_json=$TA_CODEX_CATALOG" -c model_reasoning_effort'));
  assert.equal('TA_CODEX_CATALOG' in none.env, false, 'no catalog, no variable');
  assert.equal(codex('glm', { codexModel: '' }).env.TA_CODEX_MODEL, 'glm-5.4', 'empty is the default');
  assert.throws(() => lib.codexLaunch('nope', { apiKey: KEY }), /INVALID_BACKEND/);
});

test('Codex: the flags hold no secret and every -c value parses as TOML where it must', () => {
  for (const [backend, config] of [['deepseek', {}], ['glm', {}], ['glm', { region: 'intl' }]]) {
    const { env, flags } = codex(backend, config, { catalog: '/tmp/a b/c.json' });
    assert.equal(flags.includes(KEY), false);
    for (const forbidden of ['experimental_bearer_token', 'forced_login_method', 'preferred_auth_method', 'profile', 'CODEX_HOME']) assert.equal(flags.includes(forbidden), false, forbidden);
    // The two values that come through variables are TOML basic strings, so a path with a space stays one string.
    assert.equal(JSON.parse(env.TA_CODEX_BASE_URL).startsWith('https://'), true);
    assert.equal(JSON.parse(env.TA_CODEX_CATALOG), '/tmp/a b/c.json');
    assert.match(flags, /-c model_context_window=\d+(?= |$)|^(?!.*model_context_window)/);
    const window = /model_context_window=(\S+)/.exec(flags);
    if (window) assert.equal(String(Number(window[1])), window[1], 'a number, so TOML reads an integer');
    assert.equal(env.TA_CODEX_API_KEY, KEY);
  }
});

test('cleanBackend: every agent and value', () => {
  for (const agent of ['claude', 'codex']) {
    for (const empty of [undefined, null, '', 'official']) assert.equal(lib.cleanBackend(agent, empty), null);
    assert.equal(lib.cleanBackend(agent, 'deepseek'), 'deepseek');
    assert.equal(lib.cleanBackend(agent, 'glm'), 'glm');
    for (const bad of ['openai', 'DeepSeek', 'toString', 5, {}, true]) assert.throws(() => lib.cleanBackend(agent, bad), e => e.message === 'INVALID_BACKEND' && e.statusCode === 400, String(bad));
  }
  for (const agent of ['opencode', 'notebook', 'plain', undefined, null, 'toString']) {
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
    // Either marker alone is enough (an older server set only TA_CLAUDE_BACKEND; Codex terminals set only TA_AGENT_BACKEND).
    const onlyOld = { ...inside }; delete onlyOld.TA_AGENT_BACKEND;
    assert.deepEqual(lib.withoutBackendEnv(onlyOld), clean);
    const onlyNew = { ...inside }; delete onlyNew.TA_CLAUDE_BACKEND;
    assert.deepEqual(lib.withoutBackendEnv(onlyNew), clean);
    const codexInside = { ...clean, ...lib.codexLaunch(backend, { apiKey: KEY, ...config }, { catalog: '/x.json' }).env };
    assert.deepEqual(lib.withoutBackendEnv(codexInside), clean, `codex ${backend}`);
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
  assert.equal(lib.capabilityOf('codex', 'deepseek'), 'terminal:backend:codex:deepseek');
  assert.equal(lib.capabilityOf('codex', 'glm'), 'terminal:backend:codex:glm');
  assert.deepEqual([...lib.CAPABILITIES], ['terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend:codex:deepseek', 'terminal:backend:codex:glm', 'terminal:backend-switch']);
  for (const agent of lib.AGENTS_WITH_BACKENDS) for (const backend of Object.keys(lib.BACKENDS)) assert.ok(lib.CAPABILITIES.includes(lib.capabilityOf(agent, backend)), `${agent} ${backend}`);
});

test('constants: markers, key variable, model names, catalog models', () => {
  assert.equal(lib.MARKER, 'TA_AGENT_BACKEND');
  assert.equal(lib.CLAUDE_MARKER, 'TA_CLAUDE_BACKEND');
  assert.equal(lib.CODEX_KEY_ENV, 'TA_CODEX_API_KEY');
  assert.deepEqual([...lib.AGENTS_WITH_BACKENDS], ['claude', 'codex']);
  for (const m of ['deepseek-flash', 'deepseek-flash[1m]', 'glm-5.4[1m]', 'vendor/model:tag']) assert.match(m, lib.MODEL_NAME);
  for (const m of ['', 'a b', '-x', 'x;rm', 'x$(y)', 'x'.repeat(81)]) assert.doesNotMatch(m, lib.MODEL_NAME);
  for (const [id, spec] of Object.entries(lib.BACKENDS)) {
    for (const [slug, model] of Object.entries(spec.codex.models)) {
      assert.equal(model.slug, slug);
      assert.equal(typeof model.context_window, 'number');
      assert.equal(model.supports_search_tool, false);
      assert.equal(model.upgrade, null);
    }
    assert.ok(spec.codex.models[spec.codex.model], `${id}: the default Codex model is in the catalog`);
  }
  assert.deepEqual([...lib.BACKENDS.deepseek.codex.models['deepseek-v4-pro'].input_modalities], ['text']);
  assert.equal(lib.BACKENDS.deepseek.codex.minVersion, '0.164.0');
  assert.ok(Object.isFrozen(lib.BACKENDS) && Object.isFrozen(lib.BACKENDS.glm.regions.cn));
});
