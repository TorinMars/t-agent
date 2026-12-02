// The old names of "Claude backends" (docs/design/claude-backends.md), kept as a thin view over lib/agent-backends.js so everything that imports this file
// keeps working: the store `claude-backends:<owner>` (services/claude-backends.js), the Recent merge and the terminal routes until they move to the registry.
// It knows one backend, DeepSeek, and Claude only: that is what the old store, an older linked engine and a cached older page know.
// New code uses lib/agent-backends.js ("Agent backends" in docs/design/agent-backends.md).
const registry = require('./agent-backends');

const deepseek = registry.BACKENDS.deepseek;
// The old flat shape of a backend.
const BACKENDS = Object.freeze({
  deepseek: Object.freeze({
    label: deepseek.label,
    baseUrl: deepseek.claude.baseUrl,
    model: deepseek.claude.model,
    smallModel: deepseek.claude.smallModel,
    autoCompactWindow: deepseek.claude.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,
    proModel: deepseek.claude.proModel,
    effortLevel: deepseek.claude.env.CLAUDE_CODE_EFFORT_LEVEL,
  }),
});

const isBackend = value => typeof value === 'string' && Object.hasOwn(BACKENDS, value);

// The old config { apiKey, model, smallModel } as the registry takes it.
const toConfig = config => ({ apiKey: config && config.apiKey, claudeModel: config && config.model, claudeSmallModel: config && config.smallModel });

function backendEnv(backend, config) {
  if (!isBackend(backend)) throw Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });
  return registry.claudeEnv(backend, toConfig(config));
}

function applyBackendEnv(env, backend, config) {
  if (!isBackend(backend)) throw Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });
  return registry.applyClaudeEnv(env, backend, toConfig(config));
}

// The old rule: only a Claude terminal, only DeepSeek.
function cleanBackend(agent, value) {
  const backend = registry.cleanBackend(agent, value);
  if (backend && (agent !== 'claude' || !isBackend(backend))) throw Object.assign(new Error('INVALID_BACKEND'), { statusCode: 400 });
  return backend;
}

module.exports = {
  BACKENDS, CONFLICTING_ENV: registry.CONFLICTING_ENV, MARKER: registry.CLAUDE_MARKER, MODEL_NAME: registry.MODEL_NAME,
  isBackend, backendEnv, applyBackendEnv, withoutBackendEnv: registry.withoutBackendEnv, cleanBackend,
};
