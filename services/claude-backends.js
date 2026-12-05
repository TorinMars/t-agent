// The settings of the backends of Claude terminals ("Claude backends" in docs/design/claude-backends.md): the saved DeepSeek key of a person and the models.
// Saved per person in system_state (`claude-backends:<owner>`), encrypted with the session secret like the keys of the translation service
// (services/translator.js). The key never leaves this process: view() says only whether a key is usable and where it comes from; the one reader of the
// key is resolve(), called by the terminal launch (routes/terminal.js), which puts it into the PTY environment of that terminal and nowhere else.
// The settings sync carries the whole row between linked engines (group claude-backends, sent encrypted), as it does the translator's keys.
// The DeepSeek key lives here and nowhere else for the users ("One key per provider" in docs/design/settings-sync.md): the translator reads it from here, and
// a key that was typed for the translator first is copied here at the first read (services/provider-keys.js).
const syncStore = require('./settings-sync-store');
const { createProviderKeys } = require('./provider-keys');
const { BACKENDS, MODEL_NAME, isBackend } = require('../lib/claude-backends');

const SYNC_GROUP = 'claude-backends';
const MAX_KEY = 512;
const CONTROLS = /[\x00-\x20\x7f]/;

class ClaudeBackendError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'ClaudeBackendError'; this.statusCode = statusCode; }
}

const stateKey = owner => `claude-backends:${owner}`;

// One backend's stored value as it is kept: { apiKey, model, smallModel }, every field a string ('' = none / the default).
const cleanEntry = value => {
  const entry = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = field => (typeof entry[field] === 'string' ? entry[field] : '');
  const apiKey = text('apiKey');
  const model = text('model');
  const smallModel = text('smallModel');
  if (apiKey && (CONTROLS.test(apiKey) || apiKey.length > MAX_KEY)) return null;
  if ((model && !MODEL_NAME.test(model)) || (smallModel && !MODEL_NAME.test(smallModel))) return null;
  return { apiKey, model, smallModel };
};
// The whole stored value: { <backend>: entry } for the known backends, or null when nothing useful is kept.
const clean = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const id of Object.keys(BACKENDS)) {
    const entry = Object.hasOwn(value, id) ? cleanEntry(value[id]) : null;
    if (entry && (entry.apiKey || entry.model || entry.smallModel)) out[id] = entry;
  }
  return Object.keys(out).length ? out : null;
};

// `translatorKey(owner)`: the DeepSeek key saved for the Chinese-to-English input, or ''. Injected so a test needs no translator.
function createClaudeBackends({ db, sessionSecret, translatorKey = null }) {
  if (!db) throw new Error('createClaudeBackends needs db');
  const providerKeys = createProviderKeys({ db, sessionSecret });
  const read = owner => {
    providerKeys.ensure(owner, 'deepseek');
    return clean(syncStore.readState(db, stateKey(owner), sessionSecret)) || {};
  };
  const fromTranslator = owner => {
    try {
      if (translatorKey) return translatorKey(owner) || '';
      const config = require('./translator').createTranslator({ db, sessionSecret }).providerConfig(owner, 'deepseek');
      return (config && config.apiKey) || '';
    } catch { return ''; }
  };
  // Where the key of a backend comes from: the one saved here wins; the translator's is the fallback for a key that could not be copied here.
  const source = (owner, id, entry) => {
    if (id !== 'deepseek') return null;
    if (entry.apiKey) return 'own';
    return fromTranslator(owner) ? 'translator' : null;
  };
  const entryOf = (stored, id) => stored[id] || { apiKey: '', model: '', smallModel: '' };

  return {
    // Server side only (routes/terminal.js): { apiKey, model, smallModel, keySource } or null when the backend has no key. Never send it to a page.
    resolve(owner, id) {
      if (!isBackend(id)) return null;
      const entry = entryOf(read(owner), id);
      const keySource = source(owner, id, entry);
      if (!keySource) return null;
      return { apiKey: keySource === 'own' ? entry.apiKey : fromTranslator(owner), model: entry.model, smallModel: entry.smallModel, keySource };
    },
    // What a page may see. model / small_model are what a terminal will use (the saved choice, else the default); the defaults are named too.
    view(owner) {
      const stored = read(owner);
      const out = {};
      for (const [id, spec] of Object.entries(BACKENDS)) {
        const entry = entryOf(stored, id);
        const keySource = source(owner, id, entry);
        out[id] = {
          keySet: Boolean(keySource), keySource,
          model: entry.model || spec.model, small_model: entry.smallModel || spec.smallModel,
          default_model: spec.model, default_small_model: spec.smallModel,
        };
      }
      return out;
    },
    // { backend: 'deepseek', api_key, model, small_model, clear }: an empty key keeps the one saved, `clear: true` removes the saved key (the models stay),
    // an empty model means the default. The answer is view().
    save(owner, body) {
      const value = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const id = value.backend === undefined ? 'deepseek' : value.backend;
      if (!isBackend(id)) throw new ClaudeBackendError('Unknown backend');
      const label = BACKENDS[id].label;
      const text = field => (typeof value[field] === 'string' ? value[field].trim() : '');
      const entered = text('api_key');
      if (CONTROLS.test(entered)) throw new ClaudeBackendError(`The ${label} API key contains invalid characters such as spaces or line breaks`);
      if (entered.length > MAX_KEY) throw new ClaudeBackendError(`The ${label} API key is too long (at most ${MAX_KEY} characters)`);
      const model = value.model === undefined ? undefined : text('model');
      const small = value.small_model === undefined ? undefined : text('small_model');
      for (const name of [model, small]) if (name && !MODEL_NAME.test(name)) throw new ClaudeBackendError('Invalid model name');
      const stored = read(owner);
      const old = entryOf(stored, id);
      const next = {
        apiKey: value.clear === true ? '' : (entered || old.apiKey),
        model: model === undefined ? old.model : model,
        smallModel: small === undefined ? old.smallModel : small,
      };
      const all = { ...stored };
      if (next.apiKey || next.model || next.smallModel) all[id] = next; else delete all[id];
      syncStore.writeState(db, stateKey(owner), Object.keys(all).length ? all : null, sessionSecret);
      syncStore.settingChanged(SYNC_GROUP);
      // The key was removed here: the translator's old copy goes too, or it would be copied back at the next read.
      if (id === 'deepseek' && value.clear === true) providerKeys.forget(owner, 'deepseek');
      return this.view(owner);
    },
  };
}

// Settings sync across linked devices (services/settings-sync.js): the stored value, the key included, or null. Only the sync calls these, and it
// sends the value encrypted; a page never gets it. A value that is not what save() keeps is refused before anything is written.
const exportForSync = ({ db, sessionSecret }, owner) => syncStore.readState(db, stateKey(owner), sessionSecret);
function importFromSync({ db, sessionSecret }, owner, value) {
  const object = syncStore.objectOrNull(value);
  if (object !== null && clean(object) === null && Object.keys(object).length) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  syncStore.writeState(db, stateKey(owner), object === null ? null : clean(object), sessionSecret);
}

module.exports = { SYNC_GROUP, ClaudeBackendError, createClaudeBackends, exportForSync, importFromSync };
