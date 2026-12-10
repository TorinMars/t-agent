'use strict';
// The VPN profile of the Android app ("Server side" in docs/design/android-vpn.md): the person enters the subscription address of a Clash profile once, in
// Settings on the page. The address is kept encrypted (`vpn:<owner>`, lib/token-crypto.js like `translator:<owner>`) and synced to every linked engine by
// services/settings-sync.js (group `vpn`, encrypted in transit). Each engine fetches the profile itself from that address and keeps its own copy (`vpn_profile_v1:<owner>`,
// a cache, never synced); the Android app, and any other Clash app that is given the profile address, fetch the profile from their engine.
//
// - The stored value: { subscription_url, update_hours?, hours_set?, apps, engine_core? } (update_hours: 0 = manual, 1 (default), 6, 12, 24 or 48, kept only
//   once the person chose one, so a person who never chose follows the default; hours_set: true marks a chosen 24, which older engines wrote as the default; apps: { mode: 'all' | 'allow' |
//   'deny', packages }, the apps the VPN carries, chosen on the phone and sent to the engine, so every device has the same choice; engine_core: false while the
//   switch "Test nodes and download rule sets on the main engine" is off, absent while it is on, the default: docs/design/vpn-engine-core.md).
// - The cache: { url_hash, text, sha256, content_key, updated_at, checked_at, proxies, groups, error } (encrypted: the profile holds the keys of the proxies). `updated_at` is the
//   time of the last good fetch, `checked_at` of the last attempt, `error` the last failure ({ message, at }) or null. A cache made for another address is ignored.
// - The page never gets the address or the profile: `view` gives a hint of the address (its scheme and host, and its last 4 characters), the time, the counts of
//   proxies and groups and the last error. The address is edited in the Android app ("The subscription in the app" in docs/design/android-vpn.md), which reads it
//   whole through `subscriptionUrl` (routes/vpn.js createVpnAppConfigRouter) to show it masked with a reveal toggle and to echo it in its edit form.
// - The profile address for another app: a random token per engine (`vpn_token_v1:<owner>`, only its SHA-256 is kept, compared in constant time). It is shown once,
//   when it is made; making a new one ends the old one.
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const YAML = require('yaml');
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const syncStore = require('./settings-sync-store');

const GROUP = 'vpn';
const LIMITS = Object.freeze({
  urlChars: 2048,
  maxBytes: 5 * 1024 * 1024,
  timeoutMs: 30_000,
  redirects: 5,
  groupNames: 100,
  groupNameChars: 80,
  errorChars: 200,
  forceGapMs: 30_000, // a forced refresh within this time of the last attempt is not made again
  dueSlackMs: 60_000, // a fetch takes up to 30 s and `checked_at` is its end: a timer tick this much short of the interval counts as due (else a 1-hour interval would run every 70 minutes)
  checkEveryMs: 10 * 60 * 1000,
  firstCheckMs: 30_000,
  retryHours: 1, // after a failed fetch the next one is tried after this many hours at most
});
const UPDATE_HOURS = Object.freeze([0, 1, 6, 12, 24, 48]);
const DEFAULT_HOURS = 1;
// Before the default became 1 hour, every saved subscription stored 24 (the old default) whether chosen or not. A stored 24 without `hours_set` is that old default,
// not a choice: it follows the new default ("The profile (engine side)" in docs/design/android-vpn.md).
const LEGACY_DEFAULT_HOURS = 24;
// Which apps the VPN carries: every app, only the listed ones (allow), or every app except the listed ones (deny). Package names, at most 500.
const APP_MODES = Object.freeze(['all', 'allow', 'deny']);
const MAX_APPS = 500;
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const DEFAULT_APPS = Object.freeze({ mode: 'all', packages: Object.freeze([]) });
const USER_AGENT = 'clash.meta';

class VpnError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'VpnError'; this.code = code; this.statusCode = statusCode; }
}

const stateKey = owner => `vpn:${owner}`;
const cacheKey = owner => `vpn_profile_v1:${owner}`;
const tokenKey = owner => `vpn_token_v1:${owner}`;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// ---- The address ----
// The checked address (http or https only), or throws VpnError.
function checkUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new VpnError('VPN_URL_INVALID', 'Enter the subscription address');
  if (text.length > LIMITS.urlChars) throw new VpnError('VPN_URL_INVALID', `The subscription address is too long (at most ${LIMITS.urlChars} characters)`);
  if (/[\x00-\x20\x7f]/.test(text)) throw new VpnError('VPN_URL_INVALID', 'The subscription address contains spaces or invalid characters');
  let url;
  try { url = new URL(text); } catch { throw new VpnError('VPN_URL_INVALID', 'The subscription address is not a valid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new VpnError('VPN_URL_INVALID', 'Only http and https addresses are allowed');
  if (!url.hostname) throw new VpnError('VPN_URL_INVALID', 'The subscription address is not a valid URL');
  return text;
}

// What the page may show of the address: its scheme and host and the last 4 characters ("https://sub.example.com/…ab12"). Never the whole address.
function hintOf(address) {
  try {
    const url = new URL(address);
    return `${url.protocol}//${url.host}/…${address.slice(-4)}`;
  } catch { return ''; }
}

// The checked apps setting { mode, packages } (packages sorted, without repeats), or throws VpnError VPN_APPS_INVALID.
function checkApps(value) {
  const bad = message => new VpnError('VPN_APPS_INVALID', message);
  if (!isObject(value)) throw bad('The apps setting must be { mode, packages }');
  if (!APP_MODES.includes(value.mode)) throw bad('The mode must be all, allow or deny');
  if (!Array.isArray(value.packages)) throw bad('The packages must be a list');
  const names = new Set();
  for (const name of value.packages) {
    if (typeof name !== 'string' || name.length > 255 || !PACKAGE.test(name)) throw bad('A package name is not valid');
    names.add(name);
  }
  if (names.size > MAX_APPS) throw bad(`At most ${MAX_APPS} apps can be listed`);
  return { mode: value.mode, packages: [...names].sort() };
}
const isDefaultApps = apps => apps.mode === 'all' && apps.packages.length === 0;
// What a stored or synced value holds of the apps: the checked setting, or the default for a missing or damaged one.
function appsOf(value) {
  try { return checkApps(value); } catch { return { mode: 'all', packages: [] }; }
}

// What a stored or synced value says of the interval: { update_hours (the one in effect), hours_chosen (false: the default applies) }.
function hoursOf(value) {
  const hours = isObject(value) ? value.update_hours : undefined;
  if (!UPDATE_HOURS.includes(hours) || (hours === LEGACY_DEFAULT_HOURS && value.hours_set !== true)) return { update_hours: DEFAULT_HOURS, hours_chosen: false };
  return { update_hours: hours, hours_chosen: true };
}

function checkHours(value) {
  if (value === undefined) return DEFAULT_HOURS;
  const hours = value;
  if (typeof hours !== 'number' || !UPDATE_HOURS.includes(hours)) throw new VpnError('VPN_HOURS_INVALID', 'Update every must be 1, 6, 12, 24 or 48 hours, or 0 for manual updates');
  return hours;
}

// ---- The profile ----
// Reads a fetched profile: { proxies, groups } of a Clash profile, or throws VpnError VPN_NOT_CLASH. A Clash profile is a YAML (or JSON) map with
// `proxies` (a list) or `proxy-providers` (a map).
function inspectProfile(text) {
  const notClash = () => new VpnError('VPN_NOT_CLASH', 'This subscription is not a Clash profile', 502);
  let doc;
  try { doc = YAML.parse(text, { maxAliasCount: 100, merge: true }); } catch { throw notClash(); }
  if (!isObject(doc)) throw notClash();
  const hasProxies = Array.isArray(doc.proxies);
  const hasProviders = isObject(doc['proxy-providers']);
  if (!hasProxies && !hasProviders) throw notClash();
  const groups = (Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : [])
    .map(group => (isObject(group) && typeof group.name === 'string' ? group.name.slice(0, LIMITS.groupNameChars) : ''))
    .filter(Boolean).slice(0, LIMITS.groupNames);
  return { proxies: hasProxies ? doc.proxies.length : 0, groups };
}

// The sections of a profile that decide what the VPN does: the nodes, the groups, the rules, and the providers that bring more nodes and rule sets. A change in
// any other part (a comment, a header line with usage or expiry, a timestamp, `dns`, `log-level`, ...) is not a change of the profile for the phone.
const CONTENT_SECTIONS = Object.freeze(['proxies', 'proxy-groups', 'rules', 'proxy-providers', 'rule-providers']);
// A value as text that does not depend on the order of the keys of a map (the order of a list is kept: the order of rules and of group members matters).
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  if (typeof value === 'number' && !Number.isFinite(value)) return JSON.stringify(String(value));
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  const text = JSON.stringify(value);
  return text === undefined ? 'null' : text;
}
// The content key of a profile text: the SHA-256 of the canonical form of CONTENT_SECTIONS, parsed like `inspectProfile` does. A text that cannot be parsed into a
// map has the key `raw:` + its SHA-256, so any change of it counts and nothing is ever missed.
function contentKeyOf(text) {
  let doc;
  try { doc = YAML.parse(text, { maxAliasCount: 100, merge: true }); } catch { doc = null; }
  if (!isObject(doc)) return `raw:${sha256(String(text))}`;
  const kept = {};
  for (const name of CONTENT_SECTIONS) if (doc[name] !== undefined) kept[name] = doc[name];
  return sha256(canonical(kept));
}

// The real fetch: GET with the User-Agent of the Clash apps, redirects followed (at most 5, http and https only), at most 5 MB, 30 s for all. Resolves
// { status, body (a Buffer) } or throws VpnError (VPN_FETCH_*).
function fetchProfileDefault(address, { timeoutMs = LIMITS.timeoutMs, maxBytes = LIMITS.maxBytes } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let current = null;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { try { if (current) current.destroy(); } catch { /* closed already */ } reject(error); } else resolve(value);
    };
    const timer = setTimeout(() => finish(new VpnError('VPN_FETCH_TIMEOUT', 'The subscription address did not answer in time', 502)), timeoutMs);
    const get = (target, left) => {
      let url;
      try { url = new URL(target); } catch { return finish(new VpnError('VPN_FETCH_FAILED', 'The subscription address could not be reached', 502)); }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return finish(new VpnError('VPN_FETCH_FAILED', 'The subscription address redirects to an address that is not http or https', 502));
      const request = (url.protocol === 'https:' ? https : http).get(url, { headers: { 'User-Agent': USER_AGENT, Accept: '*/*', 'Accept-Encoding': 'identity' } }, response => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          if (left <= 0) return finish(new VpnError('VPN_FETCH_FAILED', 'The subscription address redirects too many times', 502));
          let next;
          try { next = new URL(response.headers.location, url).toString(); } catch { return finish(new VpnError('VPN_FETCH_FAILED', 'The subscription address could not be reached', 502)); }
          return get(next, left - 1);
        }
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) return finish(new VpnError('VPN_FETCH_TOO_LARGE', 'The subscription is larger than 5 MB', 502));
          chunks.push(chunk);
          return undefined;
        });
        response.on('end', () => {
          let body = Buffer.concat(chunks);
          try {
            const encoding = String(response.headers['content-encoding'] || '').toLowerCase();
            if (encoding === 'gzip' || encoding === 'x-gzip') body = zlib.gunzipSync(body, { maxOutputLength: maxBytes });
            else if (encoding === 'deflate') body = zlib.inflateSync(body, { maxOutputLength: maxBytes });
            else if (encoding === 'br') body = zlib.brotliDecompressSync(body, { maxOutputLength: maxBytes });
          } catch { return finish(new VpnError('VPN_FETCH_FAILED', 'The subscription could not be read', 502)); }
          return finish(null, { status, body });
        });
        response.on('error', () => finish(new VpnError('VPN_FETCH_FAILED', 'The subscription address could not be reached', 502)));
      });
      current = request;
      request.on('error', () => finish(new VpnError('VPN_FETCH_FAILED', 'The subscription address could not be reached', 502)));
    };
    get(address, LIMITS.redirects);
  });
}

// ---- The service ----
const inflightByDb = new WeakMap();
// options: db, sessionSecret, now (a clock in ms), fetchProfile(address) -> { status, body }, settingChanged (the sync is told after a local change),
// owner() (the login this engine's profile belongs to, for the timer and for the app's token), event(owner, topic) (tells the Android app that the
// profile it fetches, `vpn-profile`, or the apps, `vpn-apps`, changed: services/engine-events.js; made after the save, here or by the sync).
function createVpn({
  db = require('../db'),
  sessionSecret = require('../config').sessionSecret,
  now = Date.now,
  fetchProfile = fetchProfileDefault,
  settingChanged = group => { try { syncStore.settingChanged(group); } catch { /* no sync in a test */ } },
  owner: ownerOf = () => require('./single-user').ensureSingleUser(db).login,
  log = console,
  event = (name, topic) => require('./engine-events').emit(topic, { owner: name }),
} = {}) {
  const tell = (name, topic) => { try { event(name, topic); } catch (error) { log.warn(`VPN: ${error && error.message}`); } };
  // the fetch that is running for an owner and an address; shared by every service on the same database (the sync adapters make their own).
  if (!inflightByDb.has(db)) inflightByDb.set(db, new Map());
  const inflight = inflightByDb.get(db);

  // The stored value, with defaults: { subscription_url ('' when none), update_hours, apps }. The row exists while there is an address or an apps choice.
  const readValue = owner => {
    const value = syncStore.readState(db, stateKey(owner), sessionSecret);
    if (!isObject(value)) return { subscription_url: '', ...hoursOf(null), apps: appsOf(null), engine_core: true };
    return {
      subscription_url: typeof value.subscription_url === 'string' ? value.subscription_url : '',
      ...hoursOf(value),
      apps: appsOf(value.apps),
      engine_core: value.engine_core !== false,
    };
  };
  // The stored value; `engine_core` is written only while it is off (the default is on), so a value without it is the value an older engine wrote. The same goes
  // for the interval: `update_hours` is written only once the person chose one (and `hours_set` beside a chosen 24), so a default follows later changes of the default.
  const stored = value => ({
    subscription_url: value.subscription_url,
    ...(value.hours_chosen ? { update_hours: value.update_hours, ...(value.update_hours === LEGACY_DEFAULT_HOURS ? { hours_set: true } : {}) } : {}),
    apps: value.apps,
    ...(value.engine_core === false ? { engine_core: false } : {}),
  });
  const writeValue = (owner, value) => {
    const empty = !value.subscription_url && isDefaultApps(value.apps) && value.engine_core !== false;
    syncStore.writeState(db, stateKey(owner), empty ? null : stored(value), sessionSecret);
  };
  // The subscription part, or null while there is no address.
  const readConfig = owner => {
    const value = readValue(owner);
    return value.subscription_url ? value : null;
  };
  const readCache = owner => {
    const config = readConfig(owner);
    const value = syncStore.readState(db, cacheKey(owner), sessionSecret);
    if (!config || !isObject(value) || value.url_hash !== sha256(config.subscription_url)) return null; // made for another address: ignored
    return value;
  };
  const writeCache = (owner, value) => syncStore.writeState(db, cacheKey(owner), value, sessionSecret);

  const tokenInfo = owner => {
    const value = syncStore.readState(db, tokenKey(owner));
    return isObject(value) && typeof value.hash === 'string' ? value : null;
  };

  // ---- What the page shows ----
  function view(owner) {
    const config = readConfig(owner);
    const cache = readCache(owner);
    const token = tokenInfo(owner);
    return {
      has_subscription: Boolean(config),
      subscription_hint: config ? hintOf(config.subscription_url) : '',
      update_hours: config ? config.update_hours : DEFAULT_HOURS,
      apps: { mode: readValue(owner).apps.mode, count: readValue(owner).apps.packages.length },
      profile: {
        updated_at: cache && cache.text ? cache.updated_at : null,
        proxies: cache && cache.text ? cache.proxies : 0,
        groups: cache && cache.text ? cache.groups : [],
        error: cache && cache.error ? cache.error.message : null,
      },
      token: { has_token: Boolean(token), created_at: token ? token.created_at : null },
    };
  }

  // The whole address ('' while none is set), for the Android app's edit form only (createVpnAppConfigRouter). Never logged.
  const subscriptionUrl = owner => {
    const config = readConfig(owner);
    return config ? config.subscription_url : '';
  };

  // ---- Fetching ----
  // One fetch of the profile; the answer is kept (a failure keeps the last good copy and notes the error). Several callers share one fetch.
  function refresh(owner, { force = false } = {}) {
    const config = readConfig(owner);
    if (!config) return Promise.reject(new VpnError('VPN_NO_SUBSCRIPTION', 'No subscription is set. Enter its address in the Android app: Settings › VPN.', 404));
    const address = config.subscription_url;
    const slot = `${owner}\0${sha256(address)}`; // a fetch for another address is another fetch
    if (inflight.has(slot)) return inflight.get(slot);
    const before = readCache(owner);
    if (force && before && now() - (before.checked_at || 0) < LIMITS.forceGapMs) return Promise.resolve(view(owner));
    const run = (async () => {
      let result = null;
      let failure = null;
      try {
        const answer = await fetchProfile(address, { timeoutMs: LIMITS.timeoutMs, maxBytes: LIMITS.maxBytes });
        if (!answer || answer.status !== 200) throw new VpnError('VPN_FETCH_STATUS', `The subscription address answered with status ${answer ? answer.status : 'none'}`, 502);
        const body = Buffer.isBuffer(answer.body) ? answer.body : Buffer.from(String(answer.body || ''), 'utf8');
        if (body.length > LIMITS.maxBytes) throw new VpnError('VPN_FETCH_TOO_LARGE', 'The subscription is larger than 5 MB', 502);
        const text = body.toString('utf8').replace(/^﻿/, '');
        result = { text, ...inspectProfile(text) };
      } catch (error) {
        failure = error instanceof VpnError ? error : new VpnError('VPN_FETCH_FAILED', 'The subscription address could not be reached', 502);
      }
      // The address may have changed while the fetch ran: the result is then for an address that is no longer set.
      const current = readConfig(owner);
      if (!current || current.subscription_url !== address) return view(owner);
      const at = now();
      const old = readCache(owner);
      if (result) {
        const digest = sha256(result.text);
        const key = contentKeyOf(result.text);
        writeCache(owner, {
          url_hash: sha256(address), text: result.text, sha256: digest, content_key: key, updated_at: old && old.sha256 === digest ? old.updated_at : at, checked_at: at,
          proxies: result.proxies, groups: result.groups, error: null,
        });
        // The cache always holds the newest text (its SHA-256 is the ETag the app fetches with). The app is told only when the content changed: its proxies, groups,
        // rules or providers (`contentKeyOf`), not a comment, a usage line or a timestamp that some servers change on every request. No copy before, or a copy made
        // before the key existed (its key is made from its text): the key of the old text decides.
        const hadCopy = Boolean(old && old.text);
        if (!hadCopy || (old.content_key || contentKeyOf(old.text)) !== key) tell(owner, 'vpn-profile');
      } else {
        writeCache(owner, {
          url_hash: sha256(address), text: old ? old.text : null, sha256: old ? old.sha256 : null, ...(old && old.content_key ? { content_key: old.content_key } : {}),
          updated_at: old ? old.updated_at : null, checked_at: at,
          proxies: old ? old.proxies : 0, groups: old ? old.groups : [], error: { message: failure.message.slice(0, LIMITS.errorChars), at },
        });
      }
      return view(owner);
    })().finally(() => inflight.delete(slot));
    inflight.set(slot, run);
    return run;
  }

  // ---- Saving ----
  // { subscription_url?, update_hours? }: an empty address clears the subscription (and the cached profile); a new address is fetched at once. The answer is the
  // view; a failed fetch is in `profile.error`, the address is kept.
  async function save(owner, body) {
    const input = isObject(body) ? body : {};
    const current = readConfig(owner);
    const value = readValue(owner);
    let address = current ? current.subscription_url : '';
    if (input.subscription_url !== undefined) {
      if (typeof input.subscription_url !== 'string') throw new VpnError('VPN_URL_INVALID', 'The subscription address must be text');
      address = input.subscription_url.trim() === '' ? '' : checkUrl(input.subscription_url);
    }
    // A given interval is a choice; without one the person's earlier choice (or the default) stays.
    const chosen = input.update_hours !== undefined;
    const hours = chosen ? checkHours(input.update_hours) : (current ? current.update_hours : DEFAULT_HOURS);
    const hoursChosen = chosen || Boolean(current && current.hours_chosen);
    if (!address) {
      if (current) { writeValue(owner, { ...value, subscription_url: '' }); writeCache(owner, null); settingChanged(GROUP); tell(owner, 'vpn-profile'); }
      return view(owner);
    }
    const changedUrl = !current || current.subscription_url !== address;
    if (changedUrl || !current || current.update_hours !== hours || current.hours_chosen !== hoursChosen) {
      writeValue(owner, { ...value, subscription_url: address, update_hours: hours, hours_chosen: hoursChosen });
      settingChanged(GROUP);
    }
    if (changedUrl) await refresh(owner);
    return view(owner);
  }

  // ---- The apps the VPN carries (set from the phone) ----
  const getApps = owner => readValue(owner).apps;
  // { mode, packages }: checked, stored, and the sync is told when it changed. The answer is the stored setting.
  function saveApps(owner, body) {
    const apps = checkApps(body);
    const value = readValue(owner);
    if (JSON.stringify(value.apps) !== JSON.stringify(apps)) {
      writeValue(owner, { ...value, apps });
      settingChanged(GROUP);
      tell(owner, 'vpn-apps');
    }
    return getApps(owner);
  }

  // ---- The engine's twin core (services/vpn-core.js) ----
  // Whether the main engine tests the nodes and downloads the rule sets for the phone (the switch of the VPN screen; on by default).
  const engineCoreEnabled = owner => readValue(owner).engine_core;
  // Sets the switch; the sync is told when it changed. Returns the new state.
  function setEngineCore(owner, on) {
    if (typeof on !== 'boolean') throw new VpnError('VPN_ENGINE_CORE_INVALID', 'enabled must be true or false');
    const value = readValue(owner);
    if (value.engine_core !== on) {
      writeValue(owner, { ...value, engine_core: on });
      settingChanged(GROUP);
    }
    return on;
  }
  // The engine's copy of the profile, { text, sha256, content_key }, or null: never fetches (the twin follows the content the phone gets: it restarts when the
  // key changes, not for a changed comment). A copy cached before the key existed gets its key from its text (kept for the last text, so a tick does not parse again).
  let lastKey = { sha: null, key: null };
  function cachedProfile(owner) {
    const cache = readCache(owner);
    if (!cache || !cache.text) return null;
    let key = cache.content_key;
    if (!key) {
      if (lastKey.sha !== cache.sha256) lastKey = { sha: cache.sha256, key: contentKeyOf(cache.text) };
      key = lastKey.key;
    }
    return { text: cache.text, sha256: cache.sha256, content_key: key };
  }

  // The refresh of the page's "Update now" and of the app's "Update": the answer is the view; a failure is in `profile.error`.
  const refreshNow = (owner, options = {}) => refresh(owner, { force: options.force !== false });

  // ---- For the app ----
  // The profile for a phone or another Clash app: { text, sha256 } of the cached copy; with `refresh` the engine asks the address first. Throws VpnError 404 when no
  // subscription is set, 502 (with the last error) when there is no copy.
  async function profile(owner, { refresh: ask = false } = {}) {
    const config = readConfig(owner);
    if (!config) throw new VpnError('VPN_NO_SUBSCRIPTION', 'No subscription is set. Enter its address in the Android app: Settings › VPN.', 404);
    let cache = readCache(owner);
    if (ask || !cache || !cache.text) {
      try { await refresh(owner, { force: ask }); } catch (error) { if (!(error instanceof VpnError)) log.warn(`VPN: ${error && error.message}`); }
      cache = readCache(owner);
    }
    if (!cache || !cache.text) {
      throw new VpnError('VPN_PROFILE_UNAVAILABLE', cache && cache.error ? cache.error.message : 'The subscription could not be fetched', 502);
    }
    return { text: cache.text, sha256: cache.sha256 };
  }

  // ---- The profile address for another app ----
  // A new token (64 hex characters); the old one stops working. Only its hash is kept, so the token is shown now and never again.
  function makeToken(owner) {
    const token = crypto.randomBytes(32).toString('hex');
    const created_at = now();
    syncStore.writeState(db, tokenKey(owner), { hash: sha256(token), created_at });
    return { token, created_at };
  }
  function removeToken(owner) {
    syncStore.writeState(db, tokenKey(owner), null);
    return view(owner);
  }
  // Whether `token` is this engine's current one (constant-time compare of the hashes).
  function checkToken(owner, token) {
    const saved = tokenInfo(owner);
    if (!saved || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
    const a = Buffer.from(sha256(token), 'hex');
    const b = Buffer.from(saved.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // ---- The timer ----
  // Fetches the profile when it is due: every `update_hours` (not at all for 0), and an hour after a failure at the latest. The check of a tick allows
  // `LIMITS.dueSlackMs` for the time the last fetch took; a retry after a failure never comes sooner than the hour.
  async function refreshDue() {
    const name = ownerOf();
    const config = readConfig(name);
    if (!config || config.update_hours === 0) return false;
    const cache = readCache(name);
    const failed = Boolean(cache && cache.error);
    const hours = failed ? Math.min(config.update_hours, LIMITS.retryHours) : config.update_hours;
    if (cache && cache.checked_at && now() - cache.checked_at < hours * 3600_000 - (failed ? 0 : LIMITS.dueSlackMs)) return false;
    await refresh(name);
    return true;
  }
  let interval = null;
  let first = null;
  function start() {
    if (interval) return;
    const tick = () => { refreshDue().catch(error => log.warn(`VPN: the scheduled update failed: ${error && error.message}`)); };
    first = setTimeout(tick, LIMITS.firstCheckMs);
    interval = setInterval(tick, LIMITS.checkEveryMs);
    for (const timer of [first, interval]) if (timer.unref) timer.unref();
  }
  function stop() {
    clearTimeout(first);
    clearInterval(interval);
    first = null;
    interval = null;
  }

  // ---- The settings sync ----
  // The whole value: { subscription_url, update_hours? (a chosen one), hours_set?, apps, engine_core? }, or null while there is neither an address nor an apps choice and the switch is on.
  function exportForSync(name) {
    const value = readValue(name);
    return !value.subscription_url && isDefaultApps(value.apps) && value.engine_core ? null : stored(value);
  }
  // A value from a peer, or null (everything was cleared). The engine fetches the profile on its own.
  function importFromSync(name, value) {
    const refused = () => Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
    if (value === null || value === undefined) {
      const before = readValue(name);
      writeValue(name, { subscription_url: '', ...hoursOf(null), apps: appsOf(null), engine_core: true });
      writeCache(name, null);
      if (before.subscription_url) tell(name, 'vpn-profile');
      if (!isDefaultApps(before.apps)) tell(name, 'vpn-apps');
      return;
    }
    if (!isObject(value) || typeof value.subscription_url !== 'string') throw refused();
    let address = '';
    if (value.subscription_url) { try { address = checkUrl(value.subscription_url); } catch { throw refused(); } }
    let apps = appsOf(null);
    if (value.apps !== undefined) { try { apps = checkApps(value.apps); } catch { throw refused(); } }
    const hours = hoursOf(value);
    if (value.engine_core !== undefined && typeof value.engine_core !== 'boolean') throw refused();
    const old = readConfig(name);
    const oldApps = readValue(name).apps;
    writeValue(name, { subscription_url: address, ...hours, apps, engine_core: value.engine_core !== false });
    if (JSON.stringify(oldApps) !== JSON.stringify(apps)) tell(name, 'vpn-apps');
    if (!address) { writeCache(name, null); if (old) tell(name, 'vpn-profile'); }
    // A new address: the fetch tells the app when it brings the profile.
    else if (!old || old.subscription_url !== address) setImmediate(() => { refresh(name).catch(() => {}); });
  }

  return { view, subscriptionUrl, save, getApps, saveApps, engineCoreEnabled, setEngineCore, cachedProfile, refresh: refreshNow, profile, makeToken, removeToken, checkToken, refreshDue, start, stop, exportForSync, importFromSync, owner: ownerOf };
}

// ---- Shared instance and the settings-sync adapters ----
let shared = null;
function getVpn() {
  if (!shared) shared = createVpn();
  return shared;
}
const byDb = new WeakMap();
function vpnFor({ db, sessionSecret }) {
  if (!db) return getVpn();
  let service = byDb.get(db);
  if (!service) { service = createVpn({ db, sessionSecret }); byDb.set(db, service); }
  return service;
}
const exportForSync = ({ db, sessionSecret }, owner) => vpnFor({ db, sessionSecret }).exportForSync(owner);
const importFromSync = ({ db, sessionSecret }, owner, value) => vpnFor({ db, sessionSecret }).importFromSync(owner, value);

module.exports = {
  createVpn, getVpn, exportForSync, importFromSync, VpnError, inspectProfile, contentKeyOf, CONTENT_SECTIONS, checkUrl, checkApps, hintOf, APP_MODES, MAX_APPS, fetchProfileDefault, GROUP, LIMITS, UPDATE_HOURS, DEFAULT_HOURS, USER_AGENT,
};
