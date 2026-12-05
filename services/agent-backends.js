// The saved settings of the agent backends ("Agent backends" in docs/design/agent-backends.md): the key, the region and the models of GLM.
// One view over two stores:
//  - `agent-backends:<owner>` (this file): { glm?: { apiKey, codingPlanKey?, region, claudeModel, claudeSmallModel } }, encrypted with the session secret, settings sync group
//    `agent-backends`. An older engine does not know the group and ignores it. A `codexModel` field (from before Codex was removed) is ignored on read and
//    dropped on the next write; a `deepseek` entry holds nothing (the DeepSeek settings are in the store below).

//  - `claude-backends:<owner>` (services/claude-backends.js): the DeepSeek key and its Claude models. It keeps its shape and its sync group, so an older linked
//    engine keeps receiving the key. The DeepSeek key is written there and nowhere else.
// GLM has two keys: the API key (billed by use) and an optional Coding Plan key (a subscription meant for coding tools). A Claude session on GLM uses the Coding
// Plan key when one is saved, else the API key; anything else that uses GLM keeps the API key ("Coding Plan key" in docs/design/agent-backends.md). Both travel in
// the one group agent-backends. An older engine does not know `codingPlanKey`: it drops the field when it next writes the entry.
// The key never leaves this process: view() says only whether a key is usable and where it comes from; the one reader of a key is resolve(), called by the
// terminal launch, which puts it into the environment of the one PTY that runs on that backend.
// "One key per provider" (docs/design/settings-sync.md): the GLM API key is kept here and the translator reads it from here; a key that was typed for the
// translator first is copied here at the first read (services/provider-keys.js). The DeepSeek key is kept by the old store, the same way.
const syncStore = require('./settings-sync-store');
const { createProviderKeys } = require('./provider-keys');
const registry = require('../lib/agent-backends');

const { BACKENDS, MODEL_NAME, regionOf } = registry;
const SYNC_GROUP = 'agent-backends';
const MAX_KEY = 512;
const CONTROLS = /[\x00-\x20\x7f]/;
const REGIONS = ['', 'cn', 'intl'];
const IDS = Object.freeze(['deepseek', 'glm']);

class AgentBackendError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'AgentBackendError'; this.statusCode = statusCode; }
}

const stateKey = owner => `agent-backends:${owner}`;
const isId = value => typeof value === 'string' && Object.hasOwn(BACKENDS, value) && IDS.includes(value);

// One stored entry: strings only, '' = none / the default. null when a field is not what save() keeps.
const cleanEntry = (id, value) => {
  const entry = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = field => (typeof entry[field] === 'string' ? entry[field] : '');
  const modelOk = name => !name || MODEL_NAME.test(name);
  if (id === 'deepseek') return {};
  const out = { apiKey: text('apiKey'), codingPlanKey: text('codingPlanKey'), region: text('region'), claudeModel: text('claudeModel'), claudeSmallModel: text('claudeSmallModel') };
  for (const key of [out.apiKey, out.codingPlanKey]) if (key && (CONTROLS.test(key) || key.length > MAX_KEY)) return null;
  if (!REGIONS.includes(out.region)) return null;
  if (![out.claudeModel, out.claudeSmallModel].every(modelOk)) return null;
  return out;
};
const isEmpty = entry => Object.values(entry).every(value => !value);
// The whole stored value, or null when nothing useful is kept.
const clean = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const id of IDS) {
    const entry = Object.hasOwn(value, id) ? cleanEntry(id, value[id]) : null;
    if (entry && !isEmpty(entry)) out[id] = entry;
  }
  return Object.keys(out).length ? out : null;
};
const blank = id => cleanEntry(id, {});

// `translatorKey(owner)`: the DeepSeek key saved for the Chinese-to-English input, or ''. Injected so a test needs no translator (passed to the old store).
function createAgentBackends({ db, sessionSecret, translatorKey = null }) {
  if (!db) throw new Error('createAgentBackends needs db');
  const claudeStore = require('./claude-backends').createClaudeBackends({ db, sessionSecret, translatorKey });
  const providerKeys = createProviderKeys({ db, sessionSecret });
  const read = owner => {
    providerKeys.ensure(owner, 'glm');
    return clean(syncStore.readState(db, stateKey(owner), sessionSecret)) || {};
  };
  const entryOf = (stored, id) => stored[id] || blank(id);

  const view = owner => {
    const stored = read(owner);
    const deepseekClaude = claudeStore.view(owner).deepseek;
    const deepseekSpec = BACKENDS.deepseek;
    const glmEntry = entryOf(stored, 'glm');
    const glmSpec = BACKENDS.glm;
    const region = regionOf('glm', { region: glmEntry.region });
    return {
      deepseek: {
        label: deepseekSpec.label, keySet: deepseekClaude.keySet, keySource: deepseekClaude.keySource,
        claude: { model: deepseekClaude.model, small_model: deepseekClaude.small_model, default_model: deepseekClaude.default_model, default_small_model: deepseekClaude.default_small_model },
      },
      glm: {
        label: glmSpec.label, keySet: Boolean(glmEntry.apiKey), keySource: glmEntry.apiKey ? 'own' : null,
        codingPlanKeySet: Boolean(glmEntry.codingPlanKey), codingPlanKeySource: glmEntry.codingPlanKey ? 'own' : null, region: region.id,
        regions: Object.entries(glmSpec.regions).map(([id, spec]) => ({ id, label: spec.label, host: spec.host })),
        claude: {
          model: glmEntry.claudeModel || glmSpec.claude.model, small_model: glmEntry.claudeSmallModel || glmSpec.claude.smallModel,
          default_model: glmSpec.claude.model, default_small_model: glmSpec.claude.smallModel,
        },
      },
    };
  };

  return {
    // Server side only: { apiKey, keySource, region, claudeModel, claudeSmallModel } (the saved choices, '' = the registry default) or null when the
    // backend has no usable key. Never send it to a page. This is the config of a Claude session: for GLM `apiKey` is the Coding Plan key when one is saved
    // (keySource 'coding-plan'), else the API key (keySource 'own'); either key is enough to start.
    resolve(owner, backend) {
      if (!isId(backend)) return null;
      const entry = entryOf(read(owner), backend);
      if (backend === 'deepseek') {
        const old = claudeStore.resolve(owner, 'deepseek');
        if (!old) return null;
        return { apiKey: old.apiKey, keySource: old.keySource, region: '', claudeModel: old.model, claudeSmallModel: old.smallModel };
      }
      const plan = Boolean(entry.codingPlanKey);
      const apiKey = entry.codingPlanKey || entry.apiKey;
      if (!apiKey) return null;
      return { apiKey, keySource: plan ? 'coding-plan' : 'own', region: entry.region, claudeModel: entry.claudeModel, claudeSmallModel: entry.claudeSmallModel };
    },
    view(owner) { return { backends: view(owner) }; },
    // { backend, api_key?, coding_plan_key?, clear?, clear_coding_plan_key?, region?, claude_model?, claude_small_model? }: an empty key keeps the one saved,
    // `clear: true` removes the saved API key and `clear_coding_plan_key: true` the saved Coding Plan key (GLM only; the other fields stay), an empty model is the default. Everything is checked before anything is written. The answer is view().
    save(owner, body) {
      const value = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      if (!isId(value.backend)) throw new AgentBackendError('Unknown backend');
      const id = value.backend;
      const label = BACKENDS[id].label;
      const text = field => (typeof value[field] === 'string' ? value[field].trim() : '');
      const given = field => value[field] !== undefined;
      const entered = text('api_key');
      if (CONTROLS.test(entered)) throw new AgentBackendError(`The ${label} API key contains invalid characters such as spaces or line breaks`);
      if (entered.length > MAX_KEY) throw new AgentBackendError(`The ${label} API key is too long (at most ${MAX_KEY} characters)`);
      const enteredPlan = id === 'glm' ? text('coding_plan_key') : '';
      if (CONTROLS.test(enteredPlan)) throw new AgentBackendError(`The ${label} Coding Plan key contains invalid characters such as spaces or line breaks`);
      if (enteredPlan.length > MAX_KEY) throw new AgentBackendError(`The ${label} Coding Plan key is too long (at most ${MAX_KEY} characters)`);
      for (const field of ['claude_model', 'claude_small_model']) if (given(field) && text(field) && !MODEL_NAME.test(text(field))) throw new AgentBackendError('Invalid model name');
      if (id === 'glm' && given('region') && !REGIONS.includes(text('region'))) throw new AgentBackendError('Unknown region');

      const stored = read(owner);
      const old = entryOf(stored, id);
      let next;
      if (id === 'deepseek') {
        // The key and the Claude models belong to the old store (an older linked engine still reads them there); this store keeps nothing for DeepSeek.
        claudeStore.save(owner, {
          backend: 'deepseek', api_key: entered, clear: value.clear === true,
          ...(given('claude_model') ? { model: text('claude_model') } : {}), ...(given('claude_small_model') ? { small_model: text('claude_small_model') } : {}),
        });
        next = {};
      } else {
        next = {
          apiKey: value.clear === true ? '' : (entered || old.apiKey),
          codingPlanKey: value.clear_coding_plan_key === true ? '' : (enteredPlan || old.codingPlanKey),
          region: given('region') ? text('region') : old.region,
          claudeModel: given('claude_model') ? text('claude_model') : old.claudeModel,
          claudeSmallModel: given('claude_small_model') ? text('claude_small_model') : old.claudeSmallModel,
        };
      }
      const all = { ...stored };
      if (isEmpty(next)) delete all[id]; else all[id] = next;
      syncStore.writeState(db, stateKey(owner), Object.keys(all).length ? all : null, sessionSecret);
      syncStore.settingChanged(SYNC_GROUP);
      // The key was removed here: the translator's old copy goes too, or it would be copied back at the next read.
      if (id === 'glm' && value.clear === true) providerKeys.forget(owner, 'glm');
      return this.view(owner);
    },
  };
}

// Settings sync across linked devices (services/settings-sync.js): the stored value, the key included, or null. Only the sync calls these, and it sends the value
// encrypted; a page never gets it. A value that is not what save() keeps is refused before anything is written. The DeepSeek key travels in the group
// claude-backends, not here.
const exportForSync = ({ db, sessionSecret }, owner) => syncStore.readState(db, stateKey(owner), sessionSecret);
function importFromSync({ db, sessionSecret }, owner, value) {
  const object = syncStore.objectOrNull(value);
  // Refused: a value with no known backend in it, or whose entries are all invalid. An entry of an older engine that only holds `codexModel` is valid (and empty).
  const known = object === null ? false : IDS.some(id => Object.hasOwn(object, id) && cleanEntry(id, object[id]) !== null);
  if (object !== null && clean(object) === null && Object.keys(object).length && !known) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  syncStore.writeState(db, stateKey(owner), object === null ? null : clean(object), sessionSecret);
}

module.exports = { SYNC_GROUP, AgentBackendError, createAgentBackends, exportForSync, importFromSync };
