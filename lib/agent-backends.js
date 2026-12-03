// The backends the agent CLIs (Claude Code and Codex) can run on ("Agent backends" in docs/design/agent-backends.md). A session always runs the CLI of its
// agent; a backend other than Official points that CLI at another provider through the environment of the terminal's PTY (Claude Code) or through
// command-line overrides plus variables of the PTY (Codex). Official is stored as NULL and needs nothing.
//
// Everything that may change when a provider changes is a constant here, so a change is one line:
//  - the base URLs, the models, the context windows and the other variables of each backend and region;
//  - the variables the CLI reads, and the ones of the host that must not reach it;
//  - the fields of the Codex model catalog that differ from Codex's own bundled catalog (lib/codex-catalog.js builds the file).
// Sources, read 2026-12-02:
//  - DeepSeek, Claude Code: https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/ (the variables and the model ids; the opus tier is Pro on
//    purpose, see below) and https://api-docs.deepseek.com/guides/anthropic_api (the base URL and the model name mapping)
//  - DeepSeek, Codex: https://api-docs.deepseek.com/quick_start/agent_integrations/codex/ (Responses API, the base URL, the model catalog)
//  - DeepSeek models: https://api-docs.deepseek.com/quick_start/pricing/ (`deepseek-flash` and `deepseek-v4-pro`, both 1M context; Pro has no vision)
//  - GLM, Claude Code: https://docs.bigmodel.cn/cn/coding-plan/tool/claude.md (China) and https://docs.z.ai/devpack/tool/claude.md (international)
//  - GLM, Codex: https://docs.bigmodel.cn/cn/coding-plan/tool/codex.md and https://docs.z.ai/devpack/tool/codex.md (Responses endpoint, `wire_api = "responses"`)
//  - Codex configuration: https://learn.chatgpt.com/docs/config-file/config-reference (`model_providers.<id>.*`, `env_key`, `-c key=value`)
// The opus tier of DeepSeek is Pro (the name mapping of the anthropic_api page maps "claude-opus" to `deepseek-v4-pro`); the environment block of the Claude Code
// page keeps every tier on Flash, which leaves no way to reach Pro inside a session. A session starts on the main model, `/model opus` switches to Pro.
// GLM: the manual block of Zhipu's page (GLM-5.4) is followed, not its "default" list (all tiers GLM-5.3-Flash).

const AGENTS_WITH_BACKENDS = Object.freeze(['claude', 'codex']);

// Fields of the Codex model catalog that T-Agent overrides on the template taken from Codex's own bundled catalog (lib/codex-catalog.js). `description` and
// `display_name` are shown by the model picker. Reasoning levels are { effort, description } as Codex's catalog has them.
const LEVELS = Object.freeze([
  Object.freeze({ effort: 'low', description: 'Fast responses with lighter reasoning' }),
  Object.freeze({ effort: 'high', description: 'Greater reasoning depth for complex problems' }),
  Object.freeze({ effort: 'max', description: 'Maximum reasoning depth' }),
]);
const catalogModel = (slug, displayName, description, contextWindow, modalities, defaultLevel, priority) => Object.freeze({
  slug, display_name: displayName, description, context_window: contextWindow, max_context_window: contextWindow,
  input_modalities: Object.freeze([...modalities]), supported_reasoning_levels: LEVELS, default_reasoning_level: defaultLevel,
  supports_search_tool: false, apply_patch_tool_type: 'freeform', shell_type: 'shell_command', support_verbosity: false, prefer_websockets: false,
  visibility: 'list', priority, upgrade: null, availability_nux: null,
});

const BACKENDS = Object.freeze({
  deepseek: Object.freeze({
    label: 'DeepSeek',
    claude: Object.freeze({
      baseUrl: 'https://api.deepseek.com/anthropic',
      // The page of DeepSeek uses `deepseek-flash[1m]` (1M context window) for the main model and `deepseek-flash` for the small one.
      model: 'deepseek-flash[1m]',
      smallModel: 'deepseek-flash',
      // The Pro model, for the opus tier. The `[1m]` suffix is the one the page uses for the 1M window of Flash.
      proModel: 'deepseek-v4-pro[1m]',
      // Set on the sub-agents: the small model ('small'), or not set (null).
      subagentModel: 'small',
      // Variables beyond the common ones (the base URL, the token, the models, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).
      env: Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '786432', CLAUDE_CODE_EFFORT_LEVEL: 'max' }),
    }),
    codex: Object.freeze({
      provider: 'ta-deepseek',
      baseUrl: 'https://api.deepseek.com/',
      model: 'deepseek-flash',
      effort: 'high',
      contextWindow: 1048576,
      // The model catalog of DeepSeek names `minimal_client_version: 0.164.0`: an older Codex cannot run the pair (BACKEND_UNAVAILABLE, CODEX_TOO_OLD).
      minVersion: '0.164.0',
      models: Object.freeze({
        'deepseek-flash': catalogModel('deepseek-flash', 'DeepSeek Flash', 'DeepSeek V4 Flash', 1048576, ['text', 'image'], 'high', 1),
        'deepseek-v4-pro': catalogModel('deepseek-v4-pro', 'DeepSeek Pro', 'DeepSeek V4 Pro (no image input)', 1048576, ['text'], 'high', 2),
      }),
    }),
  }),
  glm: Object.freeze({
    label: 'GLM',
    defaultRegion: 'cn',
    // A key of bigmodel.cn and a key of z.ai are different accounts, so the region is a setting. The key's kind (plan or standard) decides the billing.
    regions: Object.freeze({
      cn: Object.freeze({
        label: 'China', host: 'open.bigmodel.cn',
        claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic', codexBaseUrl: 'https://open.bigmodel.cn/api/v1',
        claudeFableModel: true, claudeEnv: Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '512000' }), codexContextWindow: 512000,
      }),
      intl: Object.freeze({
        label: 'International', host: 'api.z.ai',
        claudeBaseUrl: 'https://api.z.ai/api/anthropic', codexBaseUrl: 'https://api.z.ai/api/v1',
        claudeFableModel: false, claudeEnv: Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000', CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000' }), codexContextWindow: null,
      }),
    }),
    claude: Object.freeze({
      model: 'glm-5.4[1m]',
      smallModel: 'glm-5.3-flash[1m]',
      proModel: null, // the opus tier is the main model
      subagentModel: null,
      env: Object.freeze({ API_TIMEOUT_MS: '3000000', DISABLE_TELEMETRY: '1', CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: '0' }),
    }),
    codex: Object.freeze({
      provider: 'ta-glm',
      model: 'glm-5.4',
      effort: 'max',
      minVersion: null,
      models: Object.freeze({
        'glm-5.4': catalogModel('glm-5.4', 'GLM-5.4', 'GLM-5.4', 1048576, ['text', 'image', 'audio'], 'max', 1),
        'glm-5-turbo': catalogModel('glm-5-turbo', 'GLM-5 Turbo', 'GLM-5 Turbo', 204800, ['text'], 'max', 2),
      }),
    }),
  }),
});

const isBackend = value => typeof value === 'string' && Object.hasOwn(BACKENDS, value);
const invalid = () => Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });

// The `backend` of a request for `agent`: null (Official: absent, null, '' or 'official'), or a known backend. An unknown id, or any provider for an agent
// that has no backends (OpenCode, a plain terminal, a notebook), is INVALID_BACKEND (400).
function cleanBackend(agent, value) {
  if (value === undefined || value === null || value === '' || value === 'official') return null;
  if (!isBackend(value) || !AGENTS_WITH_BACKENDS.includes(agent)) throw invalid();
  return value;
}

// The region object of a backend for `config.region` ('cn' | 'intl' | ''), the default region for an empty or unknown one; null for a backend without regions.
function regionOf(backend, config) {
  const spec = BACKENDS[backend];
  if (!spec || !spec.regions) return null;
  const id = config && typeof config.region === 'string' && Object.hasOwn(spec.regions, config.region) ? config.region : spec.defaultRegion;
  return { id, ...spec.regions[id] };
}

// Variables of the host that would send Claude Code to another provider or give it another credential: removed from the PTY of a backend terminal.
const CONFLICTING_ENV = Object.freeze([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_DEFAULT_MODEL', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
]);
// The markers of a backend terminal's PTY. A server started from inside such a terminal sees one and drops what the terminal set (withoutBackendEnv).
// A Claude terminal sets both, so an older server started inside it still strips.
const MARKER = 'TA_AGENT_BACKEND';
const CLAUDE_MARKER = 'TA_CLAUDE_BACKEND';
const CODEX_KEY_ENV = 'TA_CODEX_API_KEY';
const CODEX_ENV = Object.freeze([CODEX_KEY_ENV, 'TA_CODEX_BASE_URL', 'TA_CODEX_MODEL', 'TA_CODEX_CATALOG']);
// What a backend terminal sets beyond CONFLICTING_ENV (everything claudeEnv or codexLaunch can put into the environment).
const SET_ENV = Object.freeze([
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'API_TIMEOUT_MS', 'DISABLE_TELEMETRY',
  'CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT', MARKER, CLAUDE_MARKER, ...CODEX_ENV,
]);

// A model name as the CLI takes it: `deepseek-flash`, `deepseek-flash[1m]`, `vendor/model:tag`.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/\-[\]]{0,79}$/;

// The environment of the PTY of a Claude terminal on `backend`: { set, settingsEnv }. `set` holds every variable (the key and the markers included);
// `settingsEnv` the part that is no secret, which also goes into the `env` of the terminal's --settings JSON so a different value in the person's own
// Claude settings cannot take the terminal back to another provider. `config`: { apiKey, region, claudeModel, claudeSmallModel } (empty = the constants).
function claudeEnv(backend, config) {
  const spec = BACKENDS[backend];
  if (!spec) throw invalid();
  const cfg = config || {};
  const claude = spec.claude;
  const region = regionOf(backend, cfg);
  const model = cfg.claudeModel || claude.model;
  const small = cfg.claudeSmallModel || claude.smallModel;
  const settingsEnv = {
    ANTHROPIC_BASE_URL: region ? region.claudeBaseUrl : claude.baseUrl,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: claude.proModel || model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ...(region && region.claudeFableModel ? { ANTHROPIC_DEFAULT_FABLE_MODEL: model } : {}),
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
    ANTHROPIC_SMALL_FAST_MODEL: small,
    ...(claude.subagentModel ? { CLAUDE_CODE_SUBAGENT_MODEL: small } : {}),
    ...claude.env,
    ...(region ? region.claudeEnv : {}),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  return { set: { ...settingsEnv, ANTHROPIC_AUTH_TOKEN: cfg.apiKey, [MARKER]: backend, [CLAUDE_MARKER]: backend }, settingsEnv };
}

// `env` (an environment object) for a Claude terminal on a backend: the host's conflicting variables removed, then the backend's set.
function applyClaudeEnv(env, backend, config) {
  const { set, settingsEnv } = claudeEnv(backend, config);
  const next = { ...env };
  for (const name of CONFLICTING_ENV) delete next[name];
  return { env: { ...next, ...set }, settingsEnv };
}

// A TOML basic string, for a value that is passed through a variable and read by Codex's -c parser ("TA_PEER_MCP_COMMAND" does the same).
const tomlString = value => JSON.stringify(String(value));

// The launch of a Codex terminal on `backend`: { env, flags }. `env`: the variables to add to the PTY (the key included); `flags`: the string typed after
// `codex` or `codex resume <id>` and before the peer flags. The flags hold no secret: the key is read by Codex from the variable named by `env_key`, the base
// URL, the catalog path and the model from the other variables. `catalog`: the path of the model catalog file, or null (the flag is then left out).
// Never passed: forced_login_method, preferred_auth_method, experimental_bearer_token, a profile, another CODEX_HOME (they would touch the person's login).
function codexLaunch(backend, config, { catalog = null } = {}) {
  const spec = BACKENDS[backend];
  if (!spec) throw invalid();
  const cfg = config || {};
  const codex = spec.codex;
  const region = regionOf(backend, cfg);
  const P = codex.provider;
  const model = cfg.codexModel || codex.model;
  const contextWindow = region ? region.codexContextWindow : codex.contextWindow;
  const env = {
    [CODEX_KEY_ENV]: cfg.apiKey,
    TA_CODEX_BASE_URL: tomlString(region ? region.codexBaseUrl : codex.baseUrl),
    TA_CODEX_MODEL: model,
    ...(catalog ? { TA_CODEX_CATALOG: tomlString(catalog) } : {}),
    [MARKER]: backend,
  };
  const flags = [
    `-c model_provider=${P}`,
    `-c model_providers.${P}.name=${spec.label}`,
    `-c "model_providers.${P}.base_url=$TA_CODEX_BASE_URL"`,
    `-c model_providers.${P}.env_key=${CODEX_KEY_ENV}`,
    `-c model_providers.${P}.wire_api=responses`,
    ...(catalog ? ['-c "model_catalog_json=$TA_CODEX_CATALOG"'] : []),
    `-c model_reasoning_effort=${codex.effort}`,
    ...(contextWindow ? [`-c model_context_window=${contextWindow}`] : []),
    '-c web_search=disabled',
    '-m "$TA_CODEX_MODEL"',
  ].join(' ');
  return { env, flags };
}

// An environment from a terminal that ran a backend (the server was started inside one): what that terminal set is removed, so no other terminal
// inherits its provider or key.
function withoutBackendEnv(env) {
  if (!env || (!env[MARKER] && !env[CLAUDE_MARKER])) return env;
  const next = { ...env };
  for (const name of [...CONFLICTING_ENV, ...SET_ENV]) delete next[name];
  return next;
}

// The backend a transcript's model name hints at (`deepseek-flash`, `glm-5.4`), else null.
function backendOfModel(model) {
  const name = typeof model === 'string' ? model : '';
  if (/^deepseek/i.test(name)) return 'deepseek';
  if (/^glm/i.test(name)) return 'glm';
  return null;
}

// The capability of an Engine that can start `agent` on `backend` (/v1/info). Claude on DeepSeek keeps its first name.
const capabilityOf = (agent, backend) => (agent === 'claude' && backend === 'deepseek' ? 'terminal:claude-backend' : `terminal:backend:${agent}:${backend}`);
const SWITCH_CAPABILITY = 'terminal:backend-switch';
const CAPABILITIES = Object.freeze(['terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend:codex:deepseek', 'terminal:backend:codex:glm', SWITCH_CAPABILITY]);

module.exports = {
  AGENTS_WITH_BACKENDS, BACKENDS, CONFLICTING_ENV, MARKER, CLAUDE_MARKER, MODEL_NAME, CODEX_KEY_ENV, CAPABILITIES, SWITCH_CAPABILITY,
  isBackend, cleanBackend, regionOf, claudeEnv, applyClaudeEnv, codexLaunch, withoutBackendEnv, backendOfModel, capabilityOf,
};
