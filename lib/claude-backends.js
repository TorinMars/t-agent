// The backends a Claude terminal can run on ("Claude backends" in docs/design/claude-backends.md). A Claude terminal always runs the Claude Code CLI; a backend
// other than the default (Anthropic) points that CLI at another Anthropic-compatible API through the environment of the terminal's PTY.
//
// Everything that may change when the provider changes is a constant here, so a change is one line:
//  - the base URL, the main model and the small / fast model (also used for the sub-agents) of each backend;
//  - the variables the CLI reads, and the ones of the host that must not reach it.
// Sources, read 2026-12-01:
//  - https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/ (the variables and the model ids)
//  - https://api-docs.deepseek.com/guides/anthropic_api (the base URL, the model name mapping and the unsupported fields)
//  - https://api-docs.deepseek.com/quick_start/pricing/ (the two models: `deepseek-flash` and `deepseek-v4-pro`, both 1M context and thinking mode; Pro has no vision)
// The three tiers (read 2026-12-02): the opus tier is Pro, as the name mapping of the anthropic_api page says ("claude-opus" is mapped to `deepseek-v4-pro`, billed at the
// V4 Pro price). The environment block of the Claude Code page keeps every tier on Flash, which leaves no way to reach Pro from inside a session, so the opus line differs
// from it on purpose: a session starts on the main model (Flash, as the block does), `/model opus` switches to Pro and `/model sonnet` back.
const BACKENDS = Object.freeze({
  deepseek: Object.freeze({
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/anthropic',
    // The page of DeepSeek uses `deepseek-flash[1m]` (1M context window) for the main model and `deepseek-flash` for the small one.
    model: 'deepseek-flash[1m]',
    smallModel: 'deepseek-flash',
    // CLAUDE_CODE_AUTO_COMPACT_WINDOW of the same page, for the 1M window of the main model.
    autoCompactWindow: '786432',
    // The Pro model, for the opus tier. The page of DeepSeek shows no block for it; the `[1m]` suffix is the one the page uses for the 1M window of Flash.
    proModel: 'deepseek-v4-pro[1m]',
    // CLAUDE_CODE_EFFORT_LEVEL of the same page.
    effortLevel: 'max',
  }),
});

const isBackend = value => typeof value === 'string' && Object.hasOwn(BACKENDS, value);

// Variables of the host that would send the CLI to another provider or give it another credential: removed from the PTY of a backend terminal.
const CONFLICTING_ENV = Object.freeze([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL',
]);
// The marker of a backend terminal's PTY. A server started from inside such a terminal sees it and drops what the terminal set (terminalLaunch).
const MARKER = 'TA_CLAUDE_BACKEND';

// A model name as the CLI takes it: `deepseek-flash`, `deepseek-flash[1m]`, `vendor/model:tag`.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/\-[\]]{0,79}$/;

// The environment of the PTY of a backend terminal: { set, settingsEnv } where `set` holds every variable (the key included) and `settingsEnv` the
// part that is no secret, which also goes into the `env` of the terminal's --settings JSON so a different value in the person's own Claude settings
// cannot take the terminal back to another provider. `config`: { apiKey, model, smallModel } (the person's choice; empty means the constants above).
function backendEnv(backend, config) {
  const spec = BACKENDS[backend];
  if (!spec) throw Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });
  const model = (config && config.model) || spec.model;
  const small = (config && config.smallModel) || spec.smallModel;
  const settingsEnv = {
    ANTHROPIC_BASE_URL: spec.baseUrl,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: spec.proModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
    ANTHROPIC_SMALL_FAST_MODEL: small,
    CLAUDE_CODE_SUBAGENT_MODEL: small,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: spec.autoCompactWindow,
    CLAUDE_CODE_EFFORT_LEVEL: spec.effortLevel,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  return { set: { ...settingsEnv, ANTHROPIC_AUTH_TOKEN: config.apiKey, [MARKER]: backend }, settingsEnv };
}

// `env` (an environment object) for a backend terminal: the host's conflicting variables removed, then the backend's set.
function applyBackendEnv(env, backend, config) {
  const { set, settingsEnv } = backendEnv(backend, config);
  const next = { ...env };
  for (const name of CONFLICTING_ENV) delete next[name];
  return { env: { ...next, ...set }, settingsEnv };
}

// An environment from a terminal that ran a backend (the server was started inside one): what that terminal set is removed, so no other terminal
// inherits its provider or key.
function withoutBackendEnv(env) {
  if (!env || !env[MARKER]) return env;
  const next = { ...env };
  for (const name of [...CONFLICTING_ENV, 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', MARKER]) delete next[name];
  return next;
}

// The `backend` of a create request for `agent`: null (the default), or a known backend. Only a Claude terminal can have one.
function cleanBackend(agent, value) {
  if (value === undefined || value === null || value === '') return null;
  if (!isBackend(value) || agent !== 'claude') throw Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });
  return value;
}

module.exports = { BACKENDS, CONFLICTING_ENV, MARKER, MODEL_NAME, isBackend, backendEnv, applyBackendEnv, withoutBackendEnv, cleanBackend };
