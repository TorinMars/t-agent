// One key per provider ("One key per provider" in docs/design/settings-sync.md): the API key of a provider is typed once and kept in the provider's own
// place, and the services that only use it (the translator, the voice input) read it from there.
//
//   provider   the provider's own place (system_state, encrypted with the session secret)          the old copies of the same key
//   bailian    `learn-voice:<owner>`      { bailian: { apiKey, workspace } }  (group learn-voice)    the voice input's key (`speech:<owner>`, group voice)
//   deepseek   `claude-backends:<owner>`  { deepseek: { apiKey, model, smallModel } } (group claude-backends)   the translator's DeepSeek key (`translator:<owner>`, group translate)
//   glm        `agent-backends:<owner>`   { glm: { apiKey, codingPlanKey, ... } } (group agent-backends)       the translator's GLM key (`translator:<owner>`, group translate)
//   cos        `oss-images:<owner>`   the Tencent Cloud COS settings (group oss): SecretId, SecretKey and the bucket, read by the voice input
//                                     and the cloud voice (services/tencent-tts.js) with cos() below. Read only here: it is written by services/oss-images.js alone and has no old copy.
//
// The rules (all of them keep what an older linked engine reads, because the old rows keep their shape and their sync groups):
//  - ensure(): while the provider's place has no key and an old copy has one, the old copy is copied into the provider's place (once; it is a no-op after
//    that, so it is safe to call on every read). The old copy stays where it is.
//  - resolve(): the provider's key wins for the users; the old copy is used only when it cannot be copied (a key the provider's place would refuse).
//  - put(): a key typed in an old place (an older page, an older engine's call) is written to the provider's place too, so there is one key.
//  - forget(): removing the key in the provider's place also empties the old copies, or the next ensure() would bring it back.
// Nothing here reads or writes another table: a test needs only `system_state`.
const syncStore = require('./settings-sync-store');

const MAX_KEY = 512;
const CONTROLS = /[\x00-\x20\x7f]/;
const WORKSPACE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// `entry`: the key of the provider inside its row.
const PROVIDERS = Object.freeze({
  bailian: { state: 'learn-voice', group: 'learn-voice', entry: 'bailian' },
  deepseek: { state: 'claude-backends', group: 'claude-backends', entry: 'deepseek' },
  glm: { state: 'agent-backends', group: 'agent-backends', entry: 'glm' },
});
const isProvider = id => typeof id === 'string' && Object.hasOwn(PROVIDERS, id);
const isUsable = key => typeof key === 'string' && key !== '' && !CONTROLS.test(key) && key.length <= MAX_KEY;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const str = value => (typeof value === 'string' ? value : '');

function createProviderKeys({ db, sessionSecret }) {
  if (!db) throw new Error('createProviderKeys needs db');
  function readKey(key) {
    const value = syncStore.readState(db, key, sessionSecret);
    return isObject(value) ? value : null;
  }
  const writeKey = (key, value) => syncStore.writeState(db, key, value, sessionSecret);
  // The row of a provider's own place: `<state>:<owner>` of PROVIDERS (the keys are declared in lib/server-state-keys.js by the services that own them).
  const rowKey = (provider, owner) => `${PROVIDERS[provider].state}:${owner}`;
  const speechKey = owner => `speech:${owner}`;
  const translatorKey = owner => `translator:${owner}`;
  const readRow = (provider, owner) => readKey(rowKey(provider, owner));
  const writeRow = (provider, owner, value) => writeKey(rowKey(provider, owner), value);

  // The key saved in the provider's own place, or ''.
  function get(owner, provider) {
    if (!isProvider(provider)) return '';
    const row = readRow(provider, owner);
    const entry = row && isObject(row[PROVIDERS[provider].entry]) ? row[PROVIDERS[provider].entry] : null;
    return entry && isUsable(entry.apiKey) ? entry.apiKey : '';
  }

  // The old copies of the key: [{ where, key }] in the order of preference.
  function legacy(owner, provider) {
    if (!isProvider(provider)) return [];
    if (provider === 'bailian') {
      const row = readKey(speechKey(owner));
      return row && typeof row.apiKey === 'string' && row.apiKey ? [{ where: 'speech', key: row.apiKey }] : [];
    }
    const row = readKey(translatorKey(owner));
    if (!row) return [];
    // An old version stored one flat DeepSeek configuration (see services/translator.js).
    const key = isObject(row.providers) ? (isObject(row.providers[provider]) ? str(row.providers[provider].apiKey) : '') : (provider === 'deepseek' ? str(row.apiKey) : '');
    return key ? [{ where: 'translator', key }] : [];
  }

  // Writes `key` as the provider's key, keeping the rest of the provider's row. The row's other fields are kept as they are.
  function write(owner, provider, key) {
    const spec = PROVIDERS[provider];
    const row = readRow(provider, owner) || {};
    const old = isObject(row[spec.entry]) ? row[spec.entry] : {};
    let entry;
    if (provider === 'bailian') entry = { apiKey: key, workspace: WORKSPACE.test(str(old.workspace)) ? old.workspace : '' };
    else if (provider === 'deepseek') entry = { apiKey: key, model: str(old.model), smallModel: str(old.smallModel) };
    else entry = { apiKey: key, codingPlanKey: str(old.codingPlanKey), region: str(old.region), claudeModel: str(old.claudeModel), claudeSmallModel: str(old.claudeSmallModel) };
    writeRow(provider, owner, { ...row, [spec.entry]: entry });
    syncStore.settingChanged(spec.group);
  }

  // Copies an old copy into the provider's place while that has no key. True when it copied.
  function ensure(owner, provider) {
    if (!isProvider(provider) || get(owner, provider)) return false;
    const found = legacy(owner, provider).find(item => isUsable(item.key));
    if (!found) return false;
    write(owner, provider, found.key);
    return true;
  }

  // The Tencent Cloud key of the COS settings (services/oss-images.js): { secretId, secretKey, bucket }, or null without both halves.
  function cos(owner) {
    const stored = readKey(`oss-images:${owner}`);
    if (!stored) return null;
    const service = require('./oss-images').fromStored(stored).providers.cos;
    return isUsable(service.accessKeyId) && isUsable(service.accessKeySecret)
      ? { secretId: service.accessKeyId, secretKey: service.accessKeySecret, bucket: service.bucket } : null;
  }

  return {
    PROVIDERS,
    cos,
    get,
    legacy,
    ensure,
    // The key the users of the provider use: { key, from } where `from` is the provider's id when the key is the provider's, '' for the old copy
    // `own` that could not be copied (or '' with no key).
    resolve(owner, provider, own = '') {
      if (!isProvider(provider)) return { key: str(own), from: '' };
      ensure(owner, provider);
      const key = get(owner, provider);
      return key ? { key, from: provider } : { key: str(own), from: '' };
    },
    // A key typed in an old place becomes the provider's key. False when the provider's place would refuse it (the caller has checked it already).
    put(owner, provider, key) {
      if (!isProvider(provider) || !isUsable(key)) return false;
      if (get(owner, provider) !== key) write(owner, provider, key);
      return true;
    },
    // The key was removed in the provider's place: the old copies go too, so ensure() does not bring it back. A no-op while the provider has a key.
    forget(owner, provider) {
      if (!isProvider(provider) || get(owner, provider)) return;
      if (provider === 'bailian') {
        const row = readKey(speechKey(owner));
        if (row && row.apiKey) {
          writeKey(speechKey(owner), { ...row, apiKey: '' });
          syncStore.settingChanged('voice');
        }
        return;
      }
      const row = readKey(translatorKey(owner));
      if (!row) return;
      let next = null;
      if (isObject(row.providers)) {
        if (isObject(row.providers[provider]) && row.providers[provider].apiKey) next = { ...row, providers: { ...row.providers, [provider]: { ...row.providers[provider], apiKey: '' } } };
      } else if (provider === 'deepseek' && row.apiKey) next = { ...row, apiKey: '' };
      if (!next) return;
      writeKey(translatorKey(owner), next);
      syncStore.settingChanged('translate');
    },
  };
}

module.exports = { PROVIDERS, MAX_KEY, createProviderKeys, isProvider };
