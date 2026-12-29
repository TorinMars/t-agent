// The backends the agent CLI (Claude Code) can run on ("Agent backends" in docs/design/agent-backends.md). A session always runs the CLI of its
// agent; a backend other than Official points that CLI at another provider through the environment of the terminal's PTY. Official is stored as NULL
// and needs nothing.
//
// Everything that may change when a provider changes is a constant here, so a change is one line:
//  - the base URLs, the models, the context windows and the other variables of each backend and region;
//  - the variables the CLI reads, and the ones of the host that must not reach it.
// Sources, read 2026-12-02:
//  - DeepSeek, Claude Code: https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/ (the variables and the model ids; the opus tier is Pro on
//    purpose, see below) and https://api-docs.deepseek.com/guides/anthropic_api (the base URL and the model name mapping)
//  - DeepSeek models: https://api-docs.deepseek.com/quick_start/pricing/ (`deepseek-flash` and `deepseek-v4-pro`, both 1M context; Pro has no vision)
//  - GLM, Claude Code: https://docs.bigmodel.cn/cn/coding-plan/tool/claude.md (China) and https://docs.z.ai/devpack/tool/claude.md (international)
// The opus tier of DeepSeek is Pro (the name mapping of the anthropic_api page maps "claude-opus" to `deepseek-v4-pro`); the environment block of the Claude Code
// page keeps every tier on Flash, which leaves no way to reach Pro inside a session. A session starts on the main model, `/model opus` switches to Pro.
// GLM: the manual block of Zhipu's page (GLM-5.4) is followed, not its "default" list (all tiers GLM-5.3-Flash).
//  - Effort in a chat session, read 2026-12-29 ("Models and effort of a provider session" in docs/design/agent-backends.md):
//    https://api-docs.deepseek.com/guides/thinking_mode (low, high, max; medium and xhigh are high) and https://docs.z.ai/devpack/latest-model with
//    https://docs.z.ai/guides/capabilities/thinking (GLM-5.4 and 5.3: low, high, max; GLM-5.2: low and medium are high; older GLM: none).

const AGENTS_WITH_BACKENDS = Object.freeze(['claude']);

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
      // The effort levels that differ for the provider, by model (the first match), and the level of a chat where nothing is chosen.
      efforts: Object.freeze([Object.freeze([/./, Object.freeze(['low', 'high', 'max'])])]),
      defaultEffort: 'max',
    }),
  }),
  glm: Object.freeze({
    label: 'GLM',
    defaultRegion: 'cn',
    // A key of bigmodel.cn and a key of z.ai are different accounts, so the region is a setting. The key's kind (plan or standard) decides the billing.
    regions: Object.freeze({
      cn: Object.freeze({
        label: 'China', host: 'open.bigmodel.cn',
        claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
        claudeFableModel: true, claudeEnv: Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '512000' }),
      }),
      intl: Object.freeze({
        label: 'International', host: 'api.z.ai',
        claudeBaseUrl: 'https://api.z.ai/api/anthropic',
        claudeFableModel: false, claudeEnv: Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000', CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000' }),
      }),
    }),
    claude: Object.freeze({
      model: 'glm-5.4[1m]',
      smallModel: 'glm-5.3-flash[1m]',
      proModel: null, // the opus tier is the main model
      subagentModel: null,
      env: Object.freeze({ API_TIMEOUT_MS: '3000000', DISABLE_TELEMETRY: '1', CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: '0' }),
      efforts: Object.freeze([
        Object.freeze([/^glm-5\.[34](?!\d)/i, Object.freeze(['low', 'high', 'max'])]),
        Object.freeze([/^glm-5\.2(?!\d)/i, Object.freeze(['high', 'max'])]),
      ]),
      defaultEffort: 'high', // what Claude Code sends for these models when nothing is set
    }),
  }),
});

const isBackend = value => typeof value === 'string' && Object.hasOwn(BACKENDS, value);
const invalid = () => Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });

// The `backend` of a request for `agent`: null (Official: absent, null, '' or 'official'), or a known backend. An unknown id, or any provider for an agent
// that has no backends (a plain terminal, a notebook), is INVALID_BACKEND (400).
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
// What a backend terminal sets beyond CONFLICTING_ENV (everything claudeEnv can put into the environment).
const SET_ENV = Object.freeze([
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'API_TIMEOUT_MS', 'DISABLE_TELEMETRY',
  'CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT', MARKER, CLAUDE_MARKER,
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

// ---- the models and effort of a chat session on a provider ----
// A model without its context-window suffix (`glm-5.4[1m]` -> `glm-5.4`): the CLI reports both forms.
const baseModel = model => String(model || '').replace(/\[\d+m\]$/i, '');
const word = part => (/^v\d/i.test(part) ? part.toUpperCase() : `${part.charAt(0).toUpperCase()}${part.slice(1)}`);
// A readable name of a provider's model; a name of another form is shown as it is.
function providerModelName(model) {
  const id = baseModel(model);
  if (/^deepseek-/i.test(id)) return ['DeepSeek', ...id.split('-').slice(1).map(word)].join(' ');
  const glm = /^glm-([\d.]+)(?:-(.+))?$/i.exec(id);
  return glm ? [`GLM-${glm[1]}`, ...(glm[2] ? glm[2].split('-').map(word) : [])].join(' ') : id;
}
// What a chat on `backend` offers: the provider's own models, the person's configured ones first (main, then the opus tier, then the small one), one
// entry per model. The first is the default. `provider: true` tells the page that the list is the provider's and its efforts are real.
function providerModels(backend, config) {
  const spec = BACKENDS[backend];
  if (!spec) return [];
  const claude = spec.claude;
  const main = (config && config.claudeModel) || claude.model;
  const small = (config && config.claudeSmallModel) || claude.smallModel;
  const found = new Map();
  for (const id of [main, claude.proModel, small]) if (id && !found.has(baseModel(id).toLowerCase())) found.set(baseModel(id).toLowerCase(), id);
  return [...found.values()].map(id => {
    const efforts = [...((claude.efforts.find(([pattern]) => pattern.test(baseModel(id))) || [null, []])[1])];
    return { id, name: providerModelName(id), efforts, ...(efforts.length ? { default_effort: claude.defaultEffort } : {}), provider: true };
  });
}

// The entry of `models` (a list of providerModels) that `model` and `effort` stand for: the named model, else the default; the named level when the
// model has it, else its default (null: the model has none). A session row may hold a Claude name or a level the provider lacks. -> { model, effort }
function providerChoice(models, { model, effort } = {}) {
  const entry = models.find(item => item.id === model) || models.find(item => model && baseModel(item.id).toLowerCase() === baseModel(model).toLowerCase()) || models[0];
  if (!entry) return { model: null, effort: null };
  return { model: entry.id, effort: entry.efforts.includes(effort) ? effort : entry.default_effort || null };
}

// The capability of an Engine that can start `agent` on `backend` (/v1/info). Claude on DeepSeek keeps its first name.
const capabilityOf = (agent, backend) => (agent === 'claude' && backend === 'deepseek' ? 'terminal:claude-backend' : `terminal:backend:${agent}:${backend}`);
const SWITCH_CAPABILITY = 'terminal:backend-switch';
// POST …/terminals takes `fork_from` ("Fork" in docs/design/agent-backends.md): a copy of a Claude session continues in a new terminal, on any backend.
const FORK_CAPABILITY = 'terminal:fork';
const CAPABILITIES = Object.freeze(['terminal:claude-backend', 'terminal:backend:claude:glm', SWITCH_CAPABILITY, FORK_CAPABILITY]);

module.exports = {
  AGENTS_WITH_BACKENDS, BACKENDS, CONFLICTING_ENV, MARKER, CLAUDE_MARKER, MODEL_NAME, CAPABILITIES, SWITCH_CAPABILITY, FORK_CAPABILITY,
  isBackend, cleanBackend, regionOf, claudeEnv, applyClaudeEnv, withoutBackendEnv, backendOfModel, capabilityOf,
  baseModel, providerModelName, providerModels, providerChoice,
};
