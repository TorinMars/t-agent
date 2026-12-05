// Backend of the voice input. The browser streams the microphone straight to Alibaba Cloud Model Studio real-time speech recognition (Fun-ASR), so no audio passes through this server.
// This service only keeps the configuration and hands the browser a short-lived token, so the real API key never leaves the server.
// Configuration is saved per user in system_state, the API key is stored encrypted and never sent back to the frontend. DASHSCOPE_API_KEY in the server environment is used when no key is saved.
// The key is the Bailian key of Alibaba Cloud, kept once in the learn-voice store (services/learn-voice-keys.js, "One key per provider" in docs/design/settings-sync.md):
// that key wins here; the key of this row is the older copy (copied there at the first read, kept in place for an older linked engine).
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const syncStore = require('./settings-sync-store');
const { createProviderKeys } = require('./provider-keys');

const REGIONS = {
  beijing: { label: 'China (Beijing)', endpoint: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference' },
  singapore: { label: 'Singapore', endpoint: 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference' },
};
const LANGUAGES = { '': 'Auto detect', zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean' };
const DEFAULT_REGION = 'beijing';
const DEFAULT_MODEL = 'fun-asr-realtime';
const DEFAULT_LANGUAGE = 'zh';
const TOKEN_TTL_SECONDS = 60; // the token only has to survive the WebSocket handshake; a connected session keeps running
const TIMEOUT_MS = 10_000;

class SpeechError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'SpeechError'; this.statusCode = statusCode; }
}
const controls = /[\x00-\x20\x7f]/;
const text = value => (typeof value === 'string' ? value.trim() : '');
const defaults = () => ({ enabled: false, apiKey: '', region: DEFAULT_REGION, endpoint: '', model: DEFAULT_MODEL, language: DEFAULT_LANGUAGE, noiseThreshold: null, vocabularyId: '', hotwords: '' });

// How sure the service must be that a sound is speech and not noise: -1 to 1, nearer 1 filters more noise (and can cut quiet speech). null = the service default.
function noiseThreshold(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < -1 || number > 1) throw new SpeechError('The noise threshold must be a number from -1 to 1');
  return Math.round(number * 10) / 10;
}
// The ID of a hot word list made in advance on the service.
function vocabularyId(value) {
  const raw = text(value);
  if (raw && !/^[\w.-]{1,80}$/.test(raw)) throw new SpeechError('Invalid hot word list ID');
  return raw;
}
// Words the speech should favor (names, product and code terms), one per line or separated by commas: kept as one clean list. The service reads at most 400 characters.
const MAX_HOTWORDS = 400;
function hotwords(value) {
  const words = [...new Set(text(value).split(/[\n\r,，、;；]+/).map(word => word.trim()).filter(Boolean))];
  const joined = words.join(', ');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(joined)) throw new SpeechError('Invalid hot words');
  if (joined.length > MAX_HOTWORDS) throw new SpeechError(`The hot words can be at most ${MAX_HOTWORDS} characters`);
  return joined;
}

function endpointUrl(value) {
  const raw = text(value);
  if (!raw) return '';
  try {
    if (controls.test(raw) || raw.includes('\\')) throw Error();
    const url = new URL(raw);
    if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) throw Error();
    return url.href.replace(/\/+$/, '');
  } catch { throw new SpeechError('The endpoint must be a wss:// URL without credentials or query parameters'); }
}
// The token endpoint lives on the same host as the WebSocket endpoint, over HTTPS.
const tokenUrl = endpoint => `https://${new URL(endpoint).host}/api/v1/tokens?expire_in_seconds=${TOKEN_TTL_SECONDS}`;

function createSpeech({ db, sessionSecret, env = process.env, fetchImpl = (...args) => fetch(...args) }) {
  const key = owner => `speech:${owner}`;
  const providerKeys = createProviderKeys({ db, sessionSecret });
  function read(owner) {
    const base = defaults();
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(key(owner));
    if (!row) return base;
    const stored = JSON.parse(decryptToken(row.value, sessionSecret));
    return {
      ...base, ...stored, saved: true,
      region: Object.hasOwn(REGIONS, stored.region) ? stored.region : DEFAULT_REGION,
      language: Object.hasOwn(LANGUAGES, stored.language) ? stored.language : DEFAULT_LANGUAGE,
    };
  }
  const envKey = () => text(env.DASHSCOPE_API_KEY);
  // The key in use: the Bailian key of the learn-voice store, else the key of this row, else the environment's. `from` is 'bailian' for the first.
  function keyOf(owner, config) {
    const resolved = providerKeys.resolve(owner, 'bailian', config.apiKey);
    if (resolved.key) return { key: resolved.key, from: resolved.from, source: 'saved' };
    return envKey() ? { key: envKey(), from: '', source: 'environment' } : { key: '', from: '', source: 'none' };
  }
  const safe = (config, owner) => ({
    enabled: config.enabled, region: config.region, model: config.model, language: config.language,
    noiseThreshold: config.noiseThreshold === undefined ? null : config.noiseThreshold, vocabularyId: config.vocabularyId || '', hotwords: config.hotwords || '',
    // Echo the custom endpoint (blank = the region default) and also say which address is really in effect.
    endpoint: config.endpoint, effectiveEndpoint: config.endpoint || REGIONS[config.region].endpoint,
    // `has_key` / `key_from`: the key is the Bailian key of Alibaba Cloud (key_from 'bailian'), typed once there; null when it is the older copy or the environment's.
    // `hasApiKey` and `keySource` keep their old meaning for an older page.
    ...(() => { const used = keyOf(owner, config); return { hasApiKey: Boolean(used.key) && used.source === 'saved', has_key: Boolean(used.key), key_from: used.from || null, keySource: used.source }; })(),
    regions: Object.fromEntries(Object.entries(REGIONS).map(([id, item]) => [id, { label: item.label, endpoint: item.endpoint }])),
    languages: LANGUAGES,
  });
  // The settings that voice input really uses; null when it is not available.
  function resolve(owner) {
    const config = read(owner);
    const used = keyOf(owner, config);
    const apiKey = used.key;
    // Voice input is something the person turns on (saves its settings), also when the Bailian key is already there; the environment's key alone is
    // enough as it always was. A saved configuration that is switched off is off.
    if (!apiKey || (used.source === 'saved' && !(config.saved && config.enabled))) return null;
    return { apiKey, url: config.endpoint || REGIONS[config.region].endpoint, model: config.model, language: config.language, noiseThreshold: config.noiseThreshold, vocabularyId: config.vocabularyId, hotwords: config.hotwords };
  }

  return {
    getConfig: owner => safe(read(owner), owner),
    // The condition `createToken` refuses on, for the routes that may send the call to a linked service (services/linked-capabilities.js).
    isConfigured: owner => Boolean(resolve(owner)),
    saveConfig(owner, body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SpeechError('Invalid voice input configuration');
      const current = read(owner);
      // The key of the learn-voice store counts as saved: a form without a key field saves, and a row that has no key of its own gets a copy of it (for an older engine).
      const shared = providerKeys.resolve(owner, 'bailian', '').key;
      const region = text(body.region) || current.region;
      if (!Object.hasOwn(REGIONS, region)) throw new SpeechError('Unsupported region');
      const language = body.language === undefined ? current.language : text(body.language);
      if (!Object.hasOwn(LANGUAGES, language)) throw new SpeechError('Unsupported language');
      const next = {
        // An empty key keeps the key already saved.
        apiKey: text(body.apiKey) || current.apiKey || shared,
        region, language,
        endpoint: body.endpoint === undefined ? current.endpoint : endpointUrl(body.endpoint),
        model: text(body.model) || DEFAULT_MODEL,
        noiseThreshold: body.noiseThreshold === undefined ? (current.noiseThreshold === undefined ? null : current.noiseThreshold) : noiseThreshold(body.noiseThreshold),
        vocabularyId: body.vocabularyId === undefined ? (current.vocabularyId || '') : vocabularyId(body.vocabularyId),
        hotwords: body.hotwords === undefined ? (current.hotwords || '') : hotwords(body.hotwords),
        enabled: body.enabled !== false,
      };
      if (next.apiKey && (controls.test(next.apiKey) || next.apiKey.length > 512)) throw new SpeechError('Invalid API key');
      if (!next.apiKey && !envKey()) throw new SpeechError('Enter the Alibaba Cloud API key');
      if (!/^[\w.\-:/]{1,80}$/.test(next.model)) throw new SpeechError('Invalid model name');
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(key(owner), encryptToken(JSON.stringify(next), sessionSecret));
      syncStore.settingChanged(SYNC_GROUP);
      // A key typed here becomes the Bailian key too (one key; a form of an older page or an older engine's call still types it here).
      if (text(body.apiKey)) providerKeys.put(owner, 'bailian', next.apiKey);
      return safe(read(owner), owner);
    },
    // Removes this service's settings (region, model, hot words ...). The Bailian key stays where it is kept: it is not this service's to remove.
    clearConfig(owner) {
      db.prepare('DELETE FROM system_state WHERE key = ?').run(key(owner));
      syncStore.settingChanged(SYNC_GROUP);
      return safe(read(owner), owner);
    },
    // Asks Alibaba for a short-lived token and returns what the browser needs to open the WebSocket by itself.
    async createToken(owner) {
      const settings = resolve(owner);
      if (!settings) throw new SpeechError('Voice input not configured yet', 409);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetchImpl(tokenUrl(settings.url), { method: 'POST', headers: { Authorization: `Bearer ${settings.apiKey}` }, signal: controller.signal });
        if (response.status === 401 || response.status === 403) throw new SpeechError('The speech recognition API key is invalid or lacks permission (keys only work in the region they were created in)', 502);
        if (response.status === 429) throw new SpeechError('Speech recognition rate limit reached; please retry later', 502);
        if (!response.ok) throw new SpeechError(`The speech recognition service returned an error (HTTP ${response.status})`, 502);
        const data = await response.json();
        const token = text(data && data.token);
        if (!token) throw new SpeechError('The speech recognition service returned no token', 502);
        // Only what was set is sent, so a service default stays a service default.
        return {
          url: settings.url, token, model: settings.model, language: settings.language,
          ...(typeof settings.noiseThreshold === 'number' ? { noiseThreshold: settings.noiseThreshold } : {}),
          ...(settings.vocabularyId ? { vocabularyId: settings.vocabularyId } : {}),
          ...(settings.hotwords ? { hotwords: settings.hotwords } : {}),
        };
      } catch (error) {
        if (error instanceof SpeechError) throw error;
        if (error && error.name === 'AbortError') throw new SpeechError('The speech recognition service timed out; please retry', 504);
        throw new SpeechError('Cannot reach the speech recognition service; check the network and endpoint address', 502);
      } finally { clearTimeout(timer); }
    },
  };
}

// Settings sync across linked devices (services/settings-sync.js): the whole stored configuration, the API key included, or null. Only the sync
// calls these, and it sends the value encrypted; a page never gets it. The key in the server environment (DASHSCOPE_API_KEY) is not part of it.
const SYNC_GROUP = 'voice';
const exportForSync = ({ db, sessionSecret }, owner) => syncStore.readState(db, `speech:${owner}`, sessionSecret);
const importFromSync = ({ db, sessionSecret }, owner, value) => syncStore.writeState(db, `speech:${owner}`, syncStore.objectOrNull(value), sessionSecret);

module.exports = { SYNC_GROUP, exportForSync, importFromSync, REGIONS, LANGUAGES, TOKEN_TTL_SECONDS, TIMEOUT_MS, createSpeech, SpeechError };
