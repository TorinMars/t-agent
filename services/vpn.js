'use strict';
// The VPN profile of the Android app ("Server side" in docs/design/android-vpn.md): the person enters the subscription address of a Clash profile once, in
// Settings on the page. The address is kept encrypted (`vpn:<owner>`, lib/token-crypto.js like `translator:<owner>`) and synced to every linked engine by
// services/settings-sync.js (group `vpn`, encrypted in transit). Each engine fetches the profile itself from that address and keeps its own copy (`vpn_profile_v1:<owner>`,
// a cache, never synced); the Android app, and any other Clash app that is given the profile address, fetch the profile from their engine.
//
// - The stored value: { subscription_url, update_hours?, hours_set?, apps, subscriptions?, subscriptions_gone?, app_subscription?, rules?, rules_gone? } (subscription_url is the DEFAULT
//   subscription; `app_subscription` { id, at, by } is the one the person's phones use, absent = the default;
//   `subscriptions` are the added ones and `subscriptions_gone` the tombstones of deleted ones, merged per id by the sync: "Several subscriptions" in docs/design/android-vpn.md;update_hours: 0 = manual, 1 (default), 6, 12, 24 or 48, kept only
//   once the person chose one, so a person who never chose follows the default; hours_set: true marks a chosen 24, which older engines wrote as the default; apps: { mode: 'all' | 'allow' |
//   'deny', packages }, the apps the VPN carries, chosen on the phone and sent to the engine, so every device has the same choice. A stored or synced value
//   may still have `engine_core` (the removed switch of the engine's node tests): it is accepted and dropped).
// - The cache (`vpn_profile_v1:<owner>` for the default, `vpn_profile_v1:<owner>:<id>` for an added subscription): { url_hash, text, sha256, content_key, updated_at, checked_at, proxies, groups, error, changes } (encrypted: the profile holds the keys of the proxies). `updated_at` is the
//   time of the last good fetch, `checked_at` of the last attempt, `error` the last failure ({ message, at }) or null. A cache made for another address is ignored.
//   `changes` is the last 20 changes of the content (`summarizeChange`: which sections changed and counts, never a name, a server or a key; "What changed" in
//   docs/design/android-vpn.md).
// - The page never gets the address or the profile: `view` gives a hint of the address (its scheme and host, and its last 4 characters), the time, the counts of
//   proxies and groups and the last error. The address is edited in the Android app ("The subscription in the app" in docs/design/android-vpn.md), which reads it
//   whole through `subscriptionUrl` (routes/vpn.js createVpnAppConfigRouter) to show it masked with a reveal toggle and to echo it in its edit form.
// - The profile address for another app: a random token per engine (`vpn_token_v1:<owner>`, only its SHA-256 is kept, compared in constant time). It is shown once,
//   when it is made; making a new one ends the old one.
const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const YAML = require('yaml');
const ownRules = require('./vpn-rules');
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
// Several subscriptions ("Several subscriptions" in docs/design/android-vpn.md): the single `subscription_url` of the value is the DEFAULT subscription (id `default`, name
// "Default": the one the Android app uses); the others are `subscriptions` entries { id, name, url, update_hours?, hours_set?, at, by } and, for a deleted
// one, `subscriptions_gone[id]` = { at, by } (a tombstone). The two lists are merged per entry id by the settings sync (`mergeSubscriptions`).
// The phone's choice (`app_subscription`) is merged by itself: the later `at` wins (`mergeChoice`). A chosen entry that no longer exists falls back to the default.
const DEFAULT_ID = 'default';
const DEFAULT_NAME = 'Default';
const SUB_ID = /^[a-z0-9][a-z0-9-]{1,23}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const SUB = Object.freeze({
  max: 20, // the default and the added ones together, when a person adds one
  maxSynced: 50, // what a value from a peer may hold (two devices may add at the same time)
  nameChars: 60,
  goneMax: 100,
  goneMaxAgeMs: 90 * 24 * 3600_000,
});

class VpnError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'VpnError'; this.code = code; this.statusCode = statusCode; }
}

const stateKey = owner => `vpn:${owner}`;
const cacheKey = owner => `vpn_profile_v1:${owner}`;
const subCacheKey = (owner, id) => `vpn_profile_v1:${owner}:${id}`;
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

// ---- The subscriptions ----
// The checked name of a subscription: free text on one line, 1 to SUB.nameChars characters. Throws VpnError VPN_SUBSCRIPTION_NAME_INVALID.
function checkName(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) throw new VpnError('VPN_SUBSCRIPTION_NAME_INVALID', 'Enter a name for the subscription');
  if ([...text].length > SUB.nameChars) throw new VpnError('VPN_SUBSCRIPTION_NAME_INVALID', `The name is too long (at most ${SUB.nameChars} characters)`);
  if (/[\x00-\x1f\x7f]/.test(text)) throw new VpnError('VPN_SUBSCRIPTION_NAME_INVALID', 'The name contains invalid characters');
  return text;
}
const byOf = value => (typeof value === 'string' && INSTANCE_ID.test(value) ? value : '');
// One stored or synced entry, cleaned; null when it is not a valid entry.
function cleanSub(raw) {
  if (!isObject(raw) || typeof raw.id !== 'string' || !SUB_ID.test(raw.id) || raw.id === DEFAULT_ID) return null;
  if (!Number.isSafeInteger(raw.at) || raw.at < 0) return null;
  let name;
  let url;
  try { name = checkName(raw.name); url = checkUrl(raw.url); } catch { return null; }
  const hours = hoursOf(raw);
  return { id: raw.id, name, url, ...(hours.hours_chosen ? { update_hours: hours.update_hours, ...(hours.update_hours === LEGACY_DEFAULT_HOURS ? { hours_set: true } : {}) } : {}), at: raw.at, by: byOf(raw.by) };
}
// The lists of a value, or null when a list is damaged: { subscriptions: [entry] sorted by id, gone: { id: { at, by } } }.
function cleanSubscriptions(rawList, rawGone, { limit = SUB.maxSynced } = {}) {
  if (rawList !== undefined && !Array.isArray(rawList)) return null;
  if (rawGone !== undefined && !isObject(rawGone)) return null;
  const list = rawList || [];
  if (list.length > limit) return null;
  const seen = new Map();
  for (const raw of list) {
    const entry = cleanSub(raw);
    if (!entry) return null;
    if (!seen.has(entry.id) || subNewer(entry, seen.get(entry.id))) seen.set(entry.id, entry);
  }
  const gone = {};
  for (const [id, mark] of Object.entries(rawGone || {})) {
    if (!SUB_ID.test(id) || id === DEFAULT_ID || !isObject(mark) || !Number.isSafeInteger(mark.at) || mark.at < 0) return null;
    gone[id] = { at: mark.at, by: byOf(mark.by) };
  }
  return { subscriptions: [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), gone };
}
// Whether a beats b (b may be missing): the later `at`, a tie goes to the greater `by`.
const subNewer = (a, b) => !b || a.at > b.at || (a.at === b.at && String(a.by) > String(b.by));
// The two sets merged per entry id. The newest edit of an entry wins; an entry that only one side has is kept (an add is never lost); a deleted entry leaves
// a tombstone with a time, which wins over an entry that is not later than it, and loses to a later edit of the same entry. Tombstones older than
// SUB.goneMaxAgeMs (and beyond SUB.goneMax) are dropped. Pure: both arguments and the result are { subscriptions, gone } as `cleanSubscriptions` makes them.
function mergeSubscriptions(a, b, { now = Date.now() } = {}) {
  const entries = new Map();
  for (const entry of [...a.subscriptions, ...b.subscriptions]) if (subNewer(entry, entries.get(entry.id))) entries.set(entry.id, entry);
  const gone = {};
  for (const source of [a.gone, b.gone]) for (const [id, mark] of Object.entries(source)) if (subNewer(mark, gone[id])) gone[id] = mark;
  for (const id of Object.keys(gone)) {
    const entry = entries.get(id);
    if (entry && entry.at > gone[id].at) delete gone[id]; // edited after the deletion: the entry stays
    else if (entry) entries.delete(id); // a deletion that is not older than the entry wins
  }
  const cutoff = now - SUB.goneMaxAgeMs;
  const kept = Object.entries(gone).filter(([, mark]) => mark.at >= cutoff).sort((x, y) => y[1].at - x[1].at).slice(0, SUB.goneMax);
  return { subscriptions: [...entries.values()].sort((x, y) => (x.id < y.id ? -1 : 1)), gone: Object.fromEntries(kept.sort((x, y) => (x[0] < y[0] ? -1 : 1))) };
}
const sameSubscriptions = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- The subscription the phone uses ----
// A stored or synced choice { id, at, by }; undefined when there is none, null when it is damaged.
function cleanChoice(raw) {
  if (raw === undefined) return undefined;
  if (!isObject(raw) || typeof raw.id !== 'string' || (raw.id !== DEFAULT_ID && !SUB_ID.test(raw.id))) return null;
  if (!Number.isSafeInteger(raw.at) || raw.at < 0) return null;
  return { id: raw.id, at: raw.at, by: byOf(raw.by) };
}
// The newer of two choices (either may be missing): the later `at`, a tie to the greater `by`.
const mergeChoice = (a, b) => (!a ? b : !b ? a : subNewer(b, a) ? b : a);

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

// ---- What changed ----
// When the content key moves, the engine keeps a small summary of the change (the last CHANGES_KEPT of them, in the cache), so that the person can see which
// parts of the profile keep changing and decide whether a part that changes all the time should stop counting. A summary holds the names of the sections
// that changed with their sizes before and after, and for the proxies only counts: how many were added, removed, changed (same name, other fields) and renamed
// (the same fields except `name`), whether the change is names only, and how many changed proxies differ in each field (the field's name, such as `server`,
// never its value). No proxy name, server, port or key is ever kept in it.
const CHANGES_KEPT = 20;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const MAX_FIELDS = 20;
const parseDoc = text => {
  try { const doc = YAML.parse(text, { maxAliasCount: 100, merge: true }); return isObject(doc) ? doc : null; } catch { return null; }
};
const sizeOf = value => (Array.isArray(value) ? value.length : isObject(value) ? Object.keys(value).length : value === undefined || value === null ? 0 : 1);
// The counts of the change of the `proxies` lists of two profiles (a proxy is known by its `name`).
function proxyChanges(before, after) {
  const index = value => {
    const map = new Map();
    for (const proxy of Array.isArray(value) ? value : []) if (isObject(proxy)) map.set(typeof proxy.name === 'string' ? proxy.name : '', proxy);
    return map;
  };
  const olds = index(before);
  const news = index(after);
  const withoutName = proxy => { const { name, ...rest } = proxy; return canonical(rest); };
  let changed = 0;
  const fields = new Map();
  const onlyOld = [];
  const onlyNew = [];
  for (const [name, proxy] of olds) {
    const other = news.get(name);
    if (!other) { onlyOld.push(proxy); continue; }
    if (canonical(proxy) === canonical(other)) continue;
    changed++;
    for (const key of new Set([...Object.keys(proxy), ...Object.keys(other)])) {
      if (key !== 'name' && FIELD_NAME.test(key) && canonical(proxy[key]) !== canonical(other[key])) fields.set(key, (fields.get(key) || 0) + 1);
    }
  }
  for (const [name, proxy] of news) if (!olds.has(name)) onlyNew.push(proxy);
  // A removed and an added proxy with the same fields but the name: renamed, not removed and added.
  const pool = new Map();
  for (const proxy of onlyOld) { const key = withoutName(proxy); pool.set(key, (pool.get(key) || 0) + 1); }
  let renamed = 0;
  let added = 0;
  for (const proxy of onlyNew) {
    const key = withoutName(proxy);
    if (pool.get(key) > 0) { pool.set(key, pool.get(key) - 1); renamed++; } else added++;
  }
  const removed = onlyOld.length - renamed;
  return {
    added, removed, changed, renamed,
    names_only: renamed > 0 && added === 0 && removed === 0 && changed === 0, // only the names moved: every proxy kept its server and its keys
    reordered: renamed + added + removed + changed === 0, // the same proxies in another order
    fields: Object.fromEntries([...fields].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_FIELDS)),
  };
}
// The summary of the change from `oldText` to `newText` (both parsed like `contentKeyOf` does), made at time `at`.
function summarizeChange(oldText, newText, at) {
  const before = parseDoc(oldText);
  const after = parseDoc(newText);
  if (!before || !after) return { at, sections: [], counts: {}, unreadable: true };
  const sections = [];
  const counts = {};
  for (const name of CONTENT_SECTIONS) {
    if (canonical(before[name]) === canonical(after[name])) continue;
    sections.push(name);
    counts[name] = [sizeOf(before[name]), sizeOf(after[name])];
  }
  return { at, sections, counts, ...(sections.includes('proxies') ? { proxies: proxyChanges(before.proxies, after.proxies) } : {}), ...(isQuietChange(oldText, newText) ? { quiet: true } : {}) };
}
// ---- A quiet change ----
// The change from `oldText` to `newText` is quiet when the only differences in the five content sections are the `server` values of existing proxies (the same
// names in the same order, every other field equal) and every changed server keeps its parent domain (the last two labels): a subscription that gives each
// proxy a new subdomain on every fetch. An IP address that changes is never quiet. Such a change is kept, but the phone is not woken for it ("What counts as a
// change" in docs/design/android-vpn.md). Pure: nothing is read or written.
const parentDomain = host => {
  const value = String(host).trim().toLowerCase().replace(/\.$/, '');
  if (!value || net.isIP(value) || value.startsWith('[')) return null;
  const labels = value.split('.');
  return labels.length >= 2 && labels.every(Boolean) ? labels.slice(-2).join('.') : null;
};
function isQuietChange(oldText, newText) {
  const before = parseDoc(oldText);
  const after = parseDoc(newText);
  if (!before || !after) return false;
  for (const name of CONTENT_SECTIONS) {
    if (name !== 'proxies' && canonical(before[name]) !== canonical(after[name])) return false;
  }
  const a = before.proxies;
  const b = after.proxies;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  let moved = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (canonical(x) === canonical(y)) continue;
    if (!isObject(x) || !isObject(y) || typeof x.name !== 'string' || x.name !== y.name) return false;
    const { server: serverX, ...restX } = x;
    const { server: serverY, ...restY } = y;
    if (canonical(restX) !== canonical(restY)) return false;
    if (typeof serverX !== 'string' || typeof serverY !== 'string') return false;
    const parent = parentDomain(serverX);
    if (parent === null || parent !== parentDomain(serverY)) return false;
    moved++;
  }
  return moved > 0;
}

// What the page and the app get of a stored summary: only the known keys and numbers (a value from an older or damaged cache is cut to this shape).
function publicChange(entry) {
  if (!isObject(entry) || !Number.isFinite(entry.at)) return null;
  const number = value => (Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
  const sections = (Array.isArray(entry.sections) ? entry.sections : []).filter(name => CONTENT_SECTIONS.includes(name));
  const counts = {};
  for (const name of sections) {
    const pair = isObject(entry.counts) ? entry.counts[name] : null;
    counts[name] = Array.isArray(pair) ? [number(pair[0]), number(pair[1])] : [0, 0];
  }
  const out = { at: entry.at, sections, counts };
  if (entry.unreadable === true) out.unreadable = true;
  if (entry.quiet === true) out.quiet = true;
  const proxies = entry.proxies;
  if (isObject(proxies)) {
    out.proxies = {
      added: number(proxies.added), removed: number(proxies.removed), changed: number(proxies.changed), renamed: number(proxies.renamed),
      names_only: proxies.names_only === true, reordered: proxies.reordered === true,
      fields: Object.fromEntries(Object.entries(isObject(proxies.fields) ? proxies.fields : {}).filter(([key]) => FIELD_NAME.test(key)).slice(0, MAX_FIELDS).map(([key, count]) => [key, number(count)])),
    };
  }
  return out;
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
// profile it fetches, `vpn-profile`, or the apps, `vpn-apps`, changed: services/engine-events.js; made after the save, here or by the sync),
// usedIds() (the ids of the added subscriptions that something on this computer uses now: the timer fetches those and the default; services/vpn-core.js's
// engine proxy chooses one), newId() (a new subscription id), selfId() (the instance id of this engine, for the times of the entries).
function createVpn({
  db = require('../db'),
  sessionSecret = require('../config').sessionSecret,
  now = Date.now,
  fetchProfile = fetchProfileDefault,
  settingChanged = group => { try { syncStore.settingChanged(group); } catch { /* no sync in a test */ } },
  owner: ownerOf = () => require('./single-user').ensureSingleUser(db).login,
  log = console,
  vpnLog, // services/vpn-log.js (undefined: the shared log of this engine; null: none)
  event = (name, topic) => require('./engine-events').emit(topic, { owner: name }),
  usedIds = () => {
    try {
      const setting = require('./vpn-core-proxy-setting').createProxySetting({ db }).read();
      return setting.enabled && setting.subscription !== DEFAULT_ID ? [setting.subscription] : [];
    } catch { return []; }
  },
  newId = () => crypto.randomBytes(5).toString('hex'),
  selfId = () => {
    try {
      const row = db.prepare("SELECT value FROM engine_identity WHERE key = 'instance_id'").get();
      return row && INSTANCE_ID.test(row.value) ? row.value : '';
    } catch { return ''; }
  },
} = {}) {
  // The VPN log of this engine (never a reason for anything to fail; none while the tests run).
  const noteLog = (kind, fields) => {
    try {
      const target = vpnLog !== undefined ? vpnLog : (require('../lib/data-home').runningTests() ? null : require('./vpn-log').sharedVpnLog());
      if (target) target.engine(kind, fields);
    } catch { /* the log is optional */ }
  };
  const tell = (name, topic) => { try { event(name, topic); } catch (error) { log.warn(`VPN: ${error && error.message}`); } };
  // the fetch that is running for an owner, a subscription and an address; shared by every service on the same database (the sync adapters make their own).
  if (!inflightByDb.has(db)) inflightByDb.set(db, new Map());
  const inflight = inflightByDb.get(db);

  // The stored value, with defaults: { subscription_url ('' when none), update_hours, apps, subscriptions, subscriptions_gone }. The row exists while there is an address, an apps choice or a subscription.
  const readValue = owner => {
    const value = syncStore.readState(db, stateKey(owner), sessionSecret);
    if (!isObject(value)) return { subscription_url: '', ...hoursOf(null), apps: appsOf(null), subscriptions: [], gone: {}, choice: undefined, rules: [], rulesGone: {} };
    const lists = cleanSubscriptions(value.subscriptions, value.subscriptions_gone, { limit: Infinity }) || { subscriptions: [], gone: {} };
    const own = ownRules.cleanRules(value.rules, value.rules_gone, { limit: Infinity }) || { rules: [], gone: {} };
    return {
      rules: own.rules,
      rulesGone: own.gone,
      subscription_url: typeof value.subscription_url === 'string' ? value.subscription_url : '',
      ...hoursOf(value),
      apps: appsOf(value.apps),
      ...lists,
      choice: cleanChoice(value.app_subscription) || undefined,
    };
  };
  // The stored value. For the interval: `update_hours` is written only once the person chose one (and `hours_set` beside a chosen 24), so a default follows later changes of the default.
  // The lists of subscriptions are written only while they are not empty.
  const stored = value => ({
    subscription_url: value.subscription_url,
    ...(value.hours_chosen ? { update_hours: value.update_hours, ...(value.update_hours === LEGACY_DEFAULT_HOURS ? { hours_set: true } : {}) } : {}),
    apps: value.apps,
    ...(value.subscriptions.length ? { subscriptions: value.subscriptions } : {}),
    ...(Object.keys(value.gone).length ? { subscriptions_gone: value.gone } : {}),
    ...(value.choice ? { app_subscription: value.choice } : {}),
    ...(value.rules.length ? { rules: value.rules } : {}),
    ...(Object.keys(value.rulesGone).length ? { rules_gone: value.rulesGone } : {}),
  });
  const isEmpty = value => !value.subscription_url && isDefaultApps(value.apps) && !value.subscriptions.length && !Object.keys(value.gone).length && !value.choice && !value.rules.length && !Object.keys(value.rulesGone).length;
  const writeValue = (owner, value) => {
    const empty = isEmpty(value);
    syncStore.writeState(db, stateKey(owner), empty ? null : stored(value), sessionSecret);
  };
  // The subscription part, or null while there is no address.
  const readConfig = owner => {
    const value = readValue(owner);
    return value.subscription_url ? value : null;
  };
  // One subscription as { id, name, url, update_hours, hours_chosen } (the default from the single address), or null.
  const targetOf = (owner, id) => {
    const value = readValue(owner);
    if (id === DEFAULT_ID) return value.subscription_url ? { id, name: DEFAULT_NAME, url: value.subscription_url, update_hours: value.update_hours, hours_chosen: value.hours_chosen } : null;
    const entry = value.subscriptions.find(item => item.id === id);
    if (!entry) return null;
    const hours = hoursOf(entry);
    return { id, name: entry.name, url: entry.url, update_hours: hours.update_hours, hours_chosen: hours.hours_chosen };
  };
  // The cache of the default keeps its key (the Android flow and the engine proxy read it); an added subscription has `:<id>` after it.
  const readCache = (owner, id = DEFAULT_ID) => {
    const config = targetOf(owner, id);
    const value = id === DEFAULT_ID ? syncStore.readState(db, cacheKey(owner), sessionSecret) : syncStore.readState(db, subCacheKey(owner, id), sessionSecret);
    if (!config || !isObject(value) || value.url_hash !== sha256(config.url)) return null; // made for another address: ignored
    return value;
  };
  // The subscription the phones use now: the chosen one while it exists, else the default.
  const appIdOf = (owner, value = readValue(owner)) => {
    const id = value.choice ? value.choice.id : DEFAULT_ID;
    return id !== DEFAULT_ID && value.subscriptions.some(item => item.id === id) ? id : DEFAULT_ID;
  };
  const appId = owner => appIdOf(owner);
  // Whether the chosen subscription no longer exists (the phones use the default instead).
  const appMissing = owner => {
    const value = readValue(owner);
    return Boolean(value.choice && value.choice.id !== DEFAULT_ID && appIdOf(owner, value) === DEFAULT_ID);
  };
  const writeCache = (owner, id, value) => (id === DEFAULT_ID ? syncStore.writeState(db, cacheKey(owner), value, sessionSecret) : syncStore.writeState(db, subCacheKey(owner, id), value, sessionSecret));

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
        changes: cache && Array.isArray(cache.changes) ? cache.changes.map(publicChange).filter(Boolean) : [],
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
  // One fetch of the profile of subscription `id`; the answer is kept (a failure keeps the last good copy and notes the error). Several callers share one fetch.
  // Resolves when the cache is written (a new content of the default is told to the phone; the other subscriptions have no phone).
  function fetchInto(owner, id, { force = false, silent = false } = {}) {
    const config = targetOf(owner, id);
    if (!config) {
      return Promise.reject(id === DEFAULT_ID
        ? new VpnError('VPN_NO_SUBSCRIPTION', 'No subscription is set. Enter its address in the Android app: Settings › VPN.', 404)
        : new VpnError('VPN_SUBSCRIPTION_NOT_FOUND', 'No such subscription', 404));
    }
    const address = config.url;
    const slot = `${owner}\0${id}\0${sha256(address)}`; // a fetch for another address is another fetch
    if (inflight.has(slot)) return inflight.get(slot);
    const before = readCache(owner, id);
    if (force && before && now() - (before.checked_at || 0) < LIMITS.forceGapMs) return Promise.resolve();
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
      const current = targetOf(owner, id);
      if (!current || current.url !== address) return;
      const at = now();
      const old = readCache(owner, id);
      if (result) {
        const digest = sha256(result.text);
        const key = contentKeyOf(result.text);
        const hadCopy = Boolean(old && old.text);
        const moved = !hadCopy || (old.content_key || contentKeyOf(old.text)) !== key;
        // A change of the content of a copy that existed is kept as a summary ("What changed" above); the first copy is not a change.
        const changes = old && Array.isArray(old.changes) ? old.changes.slice(-CHANGES_KEPT) : [];
        let quiet = false;
        if (hadCopy && moved) {
          try {
            const entry = summarizeChange(old.text, result.text, at);
            quiet = entry.quiet === true;
            changes.push(entry);
          } catch (error) { log.warn(`VPN: ${error && error.message}`); }
        }
        // A quiet change is not told ("A quiet change" above): `quiet_since` is the time of the first one the phone has not taken yet. A normal change is told at once and
        // covers the quiet ones before it; a fetch that changes nothing keeps the mark.
        const quietSince = moved ? (quiet ? ((old && old.quiet_since) || at) : null) : ((old && old.quiet_since) || null);
        writeCache(owner, id, {
          url_hash: sha256(address), text: result.text, sha256: digest, content_key: key, updated_at: old && old.sha256 === digest ? old.updated_at : at, checked_at: at,
          proxies: result.proxies, groups: result.groups, error: null, changes: changes.slice(-CHANGES_KEPT),
          ...(quietSince ? { quiet_since: quietSince } : {}),
        });
        // The cache always holds the newest text (its SHA-256 is the ETag the app fetches with). The app is told only when the content changed: its proxies, groups,
        // rules or providers (`contentKeyOf`), not a comment, a usage line or a timestamp that some servers change on every request, and not a quiet change. No copy before,
        // or a copy made before the key existed (its key is made from its text): the key of the old text decides. Only the phone's subscription is told.
        const phones = id === appId(owner);
        if (moved && hadCopy && phones) noteLog('profile', { quiet, sections: changes.length ? (changes[changes.length - 1].sections || []).length : 0 });
        if (moved && phones && !quiet && !silent) tell(owner, 'vpn-profile');
      } else {
        writeCache(owner, id, {
          url_hash: sha256(address), text: old ? old.text : null, sha256: old ? old.sha256 : null, ...(old && old.content_key ? { content_key: old.content_key } : {}),
          updated_at: old ? old.updated_at : null, checked_at: at,
          proxies: old ? old.proxies : 0, groups: old ? old.groups : [], error: { message: failure.message.slice(0, LIMITS.errorChars), at },
          ...(old && Array.isArray(old.changes) ? { changes: old.changes } : {}),
          ...(old && old.quiet_since ? { quiet_since: old.quiet_since } : {}),
        });
      }
    })().finally(() => inflight.delete(slot));
    inflight.set(slot, run);
    return run;
  }
  // The default subscription's fetch; the answer is the view.
  const refresh = (owner, options = {}) => fetchInto(owner, DEFAULT_ID, options).then(() => view(owner));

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
      if (current) {
        writeValue(owner, { ...value, subscription_url: '' });
        writeCache(owner, DEFAULT_ID, null);
        settingChanged(GROUP);
        if (appId(owner) === DEFAULT_ID) tell(owner, 'vpn-profile');
      }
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

  // ---- Several subscriptions ----
  // What the page shows of one subscription: the name, a hint of the address (never the address), the interval and the counts of its cached profile.
  function subscriptionView(owner, id) {
    const config = targetOf(owner, id);
    if (!config) return null;
    const cache = readCache(owner, id);
    return {
      id, name: config.name, default: id === DEFAULT_ID, has_url: true, hint: hintOf(config.url), update_hours: config.update_hours,
      profile: { updated_at: cache && cache.text ? cache.updated_at : null, proxies: cache && cache.text ? cache.proxies : 0, groups: cache && cache.text && Array.isArray(cache.groups) ? cache.groups.length : 0, error: cache && cache.error ? cache.error.message : null },
    };
  }
  // The list for the page: the default first (also while it has no address: `has_url` false), then the others by name.
  function list(owner) {
    const value = readValue(owner);
    const first = subscriptionView(owner, DEFAULT_ID) || {
      id: DEFAULT_ID, name: DEFAULT_NAME, default: true, has_url: false, hint: '', update_hours: DEFAULT_HOURS,
      profile: { updated_at: null, proxies: 0, groups: 0, error: null },
    };
    const others = value.subscriptions.map(entry => subscriptionView(owner, entry.id)).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    const inUse = appIdOf(owner, value);
    return { subscriptions: [first, ...others].map(item => ({ ...item, in_use_by_app: item.id === inUse })), max: SUB.max };
  }
  // The time of a change of an entry: later than its old one, so the change wins at every device.
  const stampOf = old => Math.max(now(), old ? old.at + 1 : 0);
  const freshId = value => {
    for (let tries = 0; tries < 20; tries += 1) {
      const id = String(newId());
      if (SUB_ID.test(id) && id !== DEFAULT_ID && !value.subscriptions.some(item => item.id === id) && !value.gone[id]) return id;
    }
    throw new VpnError('VPN_SUBSCRIPTION_FAILED', 'A subscription could not be added', 500);
  };
  // { name, url, update_hours? } -> the view of the new subscription; its profile is fetched at once (a failed fetch is in `profile.error`, the entry is kept).
  async function addSubscription(owner, body) {
    const input = isObject(body) ? body : {};
    const value = readValue(owner);
    if (value.subscriptions.length + 1 >= SUB.max) throw new VpnError('VPN_SUBSCRIPTION_LIMIT', `At most ${SUB.max} subscriptions can be kept`, 409);
    const name = checkName(input.name);
    if (typeof input.url !== 'string') throw new VpnError('VPN_URL_INVALID', 'The subscription address must be text');
    const url = checkUrl(input.url);
    const chosen = input.update_hours !== undefined;
    const hours = chosen ? checkHours(input.update_hours) : DEFAULT_HOURS;
    const id = freshId(value);
    const entry = { id, name, url, ...(chosen ? { update_hours: hours, ...(hours === LEGACY_DEFAULT_HOURS ? { hours_set: true } : {}) } : {}), at: stampOf(null), by: selfId() };
    writeValue(owner, { ...value, subscriptions: [...value.subscriptions, entry].sort((a, b) => (a.id < b.id ? -1 : 1)) });
    settingChanged(GROUP);
    await fetchInto(owner, id);
    return subscriptionView(owner, id);
  }
  // { name?, url?, update_hours? } -> the view. The default cannot be renamed (VPN_SUBSCRIPTION_DEFAULT); its address and interval are saved as `save` does.
  async function updateSubscription(owner, id, body) {
    const input = isObject(body) ? body : {};
    if (id === DEFAULT_ID) {
      if (input.name !== undefined) throw new VpnError('VPN_SUBSCRIPTION_DEFAULT', 'The default subscription cannot be renamed', 409);
      await save(owner, { ...(input.url !== undefined ? { subscription_url: checkUrl(input.url) } : {}), ...(input.update_hours !== undefined ? { update_hours: input.update_hours } : {}) });
      return subscriptionView(owner, id) || list(owner).subscriptions[0];
    }
    const value = readValue(owner);
    const old = value.subscriptions.find(item => item.id === id);
    if (!old) throw new VpnError('VPN_SUBSCRIPTION_NOT_FOUND', 'No such subscription', 404);
    const name = input.name !== undefined ? checkName(input.name) : old.name;
    let url = old.url;
    if (input.url !== undefined) {
      if (typeof input.url !== 'string') throw new VpnError('VPN_URL_INVALID', 'The subscription address must be text');
      url = checkUrl(input.url);
    }
    const had = hoursOf(old);
    const chosen = input.update_hours !== undefined;
    const hours = chosen ? checkHours(input.update_hours) : had.update_hours;
    const hoursChosen = chosen || had.hours_chosen;
    const next = { id, name, url, ...(hoursChosen ? { update_hours: hours, ...(hours === LEGACY_DEFAULT_HOURS ? { hours_set: true } : {}) } : {}), at: old.at, by: old.by };
    if (JSON.stringify(next) !== JSON.stringify(old)) {
      next.at = stampOf(old);
      next.by = selfId();
      writeValue(owner, { ...value, subscriptions: value.subscriptions.map(item => (item.id === id ? next : item)) });
      settingChanged(GROUP);
    }
    if (url !== old.url) await fetchInto(owner, id);
    return subscriptionView(owner, id);
  }
  // Deletes a subscription: a tombstone with a time goes to the other devices; its cached profile is dropped. The default is never deleted here.
  function removeSubscription(owner, id) {
    if (id === DEFAULT_ID) throw new VpnError('VPN_SUBSCRIPTION_DEFAULT', 'The default subscription cannot be deleted here. Remove its address in the Android app.', 409);
    const value = readValue(owner);
    const old = value.subscriptions.find(item => item.id === id);
    if (!old) throw new VpnError('VPN_SUBSCRIPTION_NOT_FOUND', 'No such subscription', 404);
    const wasInUse = appId(owner) === id;
    const merged = mergeSubscriptions({ subscriptions: value.subscriptions, gone: value.gone }, { subscriptions: [], gone: { [id]: { at: stampOf(old), by: selfId() } } }, { now: now() });
    writeValue(owner, { ...value, ...merged });
    writeCache(owner, id, null);
    settingChanged(GROUP);
    if (wasInUse) tell(owner, 'vpn-profile'); // the phones go back to the default
    return list(owner);
  }
  // Whether the copy of a subscription is missing or older than its interval (one that nothing used may be days old: it is fetched before the phones take it).
  const isDue = (owner, id) => {
    const config = targetOf(owner, id);
    if (!config) return false;
    const cache = readCache(owner, id);
    if (!cache || !cache.text) return true;
    return config.update_hours !== 0 && now() - (cache.checked_at || 0) >= config.update_hours * 3600_000;
  };
  // The person chooses the subscription their phones use. An unknown id is refused; the default may be chosen while it has no address (the state is then
  // "no subscription"). A changed choice is stored with its time, synced, and the phones are told after the profile was fetched when it was due.
  async function useSubscription(owner, id) {
    if (typeof id !== 'string' || (id !== DEFAULT_ID && !targetOf(owner, id))) throw new VpnError('VPN_SUBSCRIPTION_NOT_FOUND', 'No such subscription', 404);
    const value = readValue(owner);
    const old = value.choice;
    if (old ? old.id === id : id === DEFAULT_ID) return list(owner);
    const before = appIdOf(owner, value);
    writeValue(owner, { ...value, choice: { id, at: stampOf(old), by: selfId() } });
    settingChanged(GROUP);
    if (appId(owner) !== before) {
      if (isDue(owner, id) && targetOf(owner, id)) await fetchInto(owner, id, { silent: true }).catch(() => {});
      const cache = readCache(owner, id);
      // With no copy (the fetch failed) the phone keeps what it has; without an address at all it learns that there is no subscription.
      if ((cache && cache.text) || !targetOf(owner, id)) tell(owner, 'vpn-profile');
    }
    return list(owner);
  }
  // "Update now" of one subscription: the answer is its view; a failure is in `profile.error`.
  const refreshSubscription = (owner, id, options = {}) => fetchInto(owner, id, { force: options.force !== false }).then(() => subscriptionView(owner, id));
  // One subscription with its whole address, for the Android app's edit form only (createVpnAppConfigRouter). Never logged.
  function subscriptionDetail(owner, id) {
    const config = targetOf(owner, id);
    if (!config) throw new VpnError('VPN_SUBSCRIPTION_NOT_FOUND', 'No such subscription', 404);
    return { id, name: config.name, default: id === DEFAULT_ID, url: config.url, update_hours: config.update_hours };
  }
  // What the app's screen shows of the list ("The subscription in the app" in docs/design/android-vpn.md): no address, the one in use marked, and the changes
  // of its profile.
  function appList(owner) {
    const { subscriptions, max } = list(owner);
    const inUse = appId(owner);
    const cache = readCache(owner, inUse);
    return {
      subscriptions: subscriptions.map(({ in_use_by_app: used, ...item }) => ({ ...item, in_use: used })),
      max, app_subscription: inUse, app_subscription_missing: appMissing(owner),
      app_changes: cache && Array.isArray(cache.changes) ? cache.changes.map(publicChange).filter(Boolean) : [],
    };
  }
  // What the engine proxy needs of a subscription: { id, name, copy: { text, sha256, content_key } | null, failed, proxies, groups }, or null when there is none
  // (never set, or deleted). Never fetches.
  function subscriptionState(owner, id) {
    const config = targetOf(owner, id);
    if (!config) return null;
    const cache = readCache(owner, id);
    return {
      id, name: config.name, copy: cachedProfile(owner, id), failed: Boolean(cache && cache.error && !cache.text),
      proxies: cache && cache.text ? cache.proxies : 0, groups: cache && cache.text && Array.isArray(cache.groups) ? cache.groups.length : 0,
    };
  }
  // The engine needs the profile of a subscription that was never tried: one fetch, not forced; the timer takes over the retries.
  function ensureProfile(owner, id) {
    if (!targetOf(owner, id) || readCache(owner, id)) return Promise.resolve(false);
    return fetchInto(owner, id).then(() => true, () => false);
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

  // ---- The own rules ("Own rules" in docs/design/android-vpn.md) ----
  // The profile text as served: the cached copy with the person's own rules before all of its rules. Kept per subscription until the copy or the rules change.
  const served = new Map();
  function withRules(owner, id, cache) {
    const { rules } = readValue(owner);
    if (!rules.length) return { text: cache.text, sha256: cache.sha256, changed: false };
    const mark = `${cache.sha256}\0${JSON.stringify(rules)}`;
    const slot = `${owner}\0${id}`;
    let kept = served.get(slot);
    if (!kept || kept.mark !== mark) {
      const made = ownRules.applyRules(cache.text, rules);
      const changed = made.text !== cache.text;
      kept = { mark, value: { text: made.text, sha256: changed ? sha256(made.text) : cache.sha256, changed, ...(changed ? { content_key: contentKeyOf(made.text) } : {}) } };
      served.set(slot, kept);
    }
    return kept.value;
  }
  // The groups of the profile the phones use (none without a copy): what a rule may name besides DIRECT and REJECT.
  const phoneGroups = owner => {
    const cache = readCache(owner, appId(owner));
    return cache && cache.text && Array.isArray(cache.groups) ? cache.groups.filter(ownRules.groupNameOk) : [];
  };
  // The list as the screens show it: one row per (type, value), newest first; `applied` is false when the profile in use has no such group.
  function rulesView(owner) {
    const groups = phoneGroups(owner);
    const rows = ownRules.effective(readValue(owner).rules).sort((a, b) => b.at - a.at)
      .map(({ by: _by, ...rule }) => ({ ...rule, applied: ownRules.applies(rule, groups) }));
    return { rules: rows, groups, max: ownRules.LIMITS.max };
  }
  const invalid = (code, message) => new VpnError(code, message);
  function checkTarget(owner, target) {
    if (typeof target !== 'string' || !ownRules.groupNameOk(target) || !(ownRules.BUILT_IN.includes(target) || phoneGroups(owner).includes(target))) {
      throw invalid('VPN_RULE_TARGET_UNKNOWN', 'The profile has no such group');
    }
    return target;
  }
  function commitRules(owner, value, next) {
    const before = appliedText(owner);
    writeValue(owner, { ...value, rules: next.rules, rulesGone: next.gone });
    settingChanged(GROUP);
    if (appliedText(owner) !== before) tell(owner, 'vpn-profile');
  }
  // The hash of what the phones get now, to know whether a change of the rules changes it.
  const appliedText = owner => {
    const id = appId(owner);
    const cache = readCache(owner, id);
    return cache && cache.text ? withRules(owner, id, cache).sha256 : '';
  };
  // { type: 'host' | 'suffix' | 'ip', value, target }: a rule for the same match is replaced.
  function addRule(owner, body) {
    const input = isObject(body) ? body : {};
    if (!ownRules.TYPES.includes(input.type)) throw invalid('VPN_RULE_INVALID', 'Choose what the rule matches');
    const match = ownRules.cleanValue(input.type, input.value);
    if (!match) {
      throw invalid('VPN_RULE_VALUE_INVALID', input.type === 'ip' ? 'Enter a valid IP address' : input.type === 'suffix' ? 'This domain is shared by many owners and cannot be a whole-domain rule' : 'Enter a valid host name');
    }
    const target = checkTarget(owner, input.target);
    const value = readValue(owner);
    const same = value.rules.filter(rule => rule.type === input.type && rule.value === match);
    if (!same.length && ownRules.effective(value.rules).length >= ownRules.LIMITS.max) throw new VpnError('VPN_RULE_LIMIT', 'There are too many own rules: delete some first', 409);
    const newest = same.reduce((best, rule) => (!best || rule.at > best.at ? rule : best), null);
    const rule = { id: newest ? newest.id : newId(), type: input.type, value: match, target, at: stampOf(newest), by: selfId() };
    const gone = { ...value.rulesGone };
    delete gone[rule.id];
    commitRules(owner, value, { rules: [...value.rules.filter(item => !same.includes(item)), rule].sort((a, b) => (a.id < b.id ? -1 : 1)), gone: withGone(gone, same.filter(item => item.id !== rule.id), now()) });
    return { ...rulesView(owner), id: rule.id };
  }
  const withGone = (gone, rules, at) => {
    const next = { ...gone };
    for (const rule of rules) next[rule.id] = { at: Math.max(at, rule.at + 1), by: selfId() };
    return next;
  };
  const ruleById = (value, id) => {
    const rule = value.rules.find(item => item.id === id);
    if (!rule) throw new VpnError('VPN_RULE_NOT_FOUND', 'No such rule', 404);
    return rule;
  };
  // { target }: another route for the same match.
  function updateRule(owner, id, body) {
    const value = readValue(owner);
    const old = ruleById(value, id);
    return addRule(owner, { type: old.type, value: old.value, target: isObject(body) ? body.target : undefined });
  }
  // Deletes every entry of the rule's match (two devices may each have added one).
  function removeRule(owner, id) {
    const value = readValue(owner);
    const old = ruleById(value, id);
    const same = value.rules.filter(rule => rule.type === old.type && rule.value === old.value);
    commitRules(owner, value, { rules: value.rules.filter(rule => !same.includes(rule)), gone: withGone(value.rulesGone, same, now()) });
    return rulesView(owner);
  }
  // The whole rule set of the profile in use, for tcli (names, types and values only).
  function ruleSet(owner) {
    const cache = readCache(owner, appId(owner));
    return cache && cache.text ? ownRules.ruleRows(cache.text, readValue(owner).rules) : null;
  }

  // The engine's copy of the profile of subscription `id` (the default unless told), { text, sha256, content_key }, or null: never fetches (the engine proxy follows the
  // content the phone gets: it restarts when the key changes, not for a changed comment). A copy cached before the key existed gets its key from its text (kept
  // for the last text of each subscription, so a tick does not parse again).
  const lastKeys = new Map();
  function cachedProfile(owner, id = DEFAULT_ID) {
    const cache = readCache(owner, id);
    if (!cache || !cache.text) return null;
    let key = cache.content_key;
    if (!key) {
      const last = lastKeys.get(id);
      if (!last || last.sha !== cache.sha256) lastKeys.set(id, { sha: cache.sha256, key: contentKeyOf(cache.text) });
      key = lastKeys.get(id).key;
    }
    // `quiet`: the last change of the content was a quiet one (the engine proxy's core then takes it in place, "Lifecycle" in docs/design/vpn-engine-core.md); `quiet_since`: ms, or null.
    const last = Array.isArray(cache.changes) && cache.changes.length ? cache.changes[cache.changes.length - 1] : null;
    const made = withRules(owner, id, cache);
    if (made.changed) key = made.content_key;
    return { text: made.text, sha256: made.sha256, content_key: key, quiet: Boolean(last && last.quiet === true), quiet_since: Number.isFinite(cache.quiet_since) ? cache.quiet_since : null };
  }

  // The refresh of the page's "Update now" and of the app's "Update": the answer is the view; a failure is in `profile.error`.
  const refreshNow = (owner, options = {}) => refresh(owner, { force: options.force !== false });

  // ---- For the app ----
  // The profile for a phone or another Clash app: { text, sha256, subscription } of the cached copy of the subscription the phones use; with `refresh` the engine
  // asks the address first. Throws VpnError 404 when no subscription is set, 502 (with the last error) when there is no copy.
  // `taken`: the phone's own fetch (not a Clash app with the token): what the phone has not taken yet (`quiet_since`) is then taken.
  async function profile(owner, { refresh: ask = false, taken = false } = {}) {
    const id = appId(owner);
    if (!targetOf(owner, id)) throw new VpnError('VPN_NO_SUBSCRIPTION', 'No subscription is set. Enter its address in the Android app: Settings › VPN.', 404);
    let cache = readCache(owner, id);
    if (ask || !cache || !cache.text) {
      try { await fetchInto(owner, id, { force: ask }); } catch (error) { if (!(error instanceof VpnError)) log.warn(`VPN: ${error && error.message}`); }
      cache = readCache(owner, id);
    }
    if (!cache || !cache.text) {
      throw new VpnError('VPN_PROFILE_UNAVAILABLE', cache && cache.error ? cache.error.message : 'The subscription could not be fetched', 502);
    }
    if (taken && cache.quiet_since) { const { quiet_since: _gone, ...rest } = cache; writeCache(owner, id, rest); }
    const made = withRules(owner, id, cache);
    return { text: made.text, sha256: made.sha256, subscription: id };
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
  // `LIMITS.dueSlackMs` for the time the last fetch took; a retry after a failure never comes sooner than the hour. The default is always looked at; of the
  // added subscriptions only the ones in use: the phones' (`appId`) and this computer's (`usedIds`, the engine proxy's choice): the others are fetched on demand only.
  async function refreshDueOne(name, id) {
    const config = targetOf(name, id);
    if (!config || config.update_hours === 0) return false;
    const cache = readCache(name, id);
    const failed = Boolean(cache && cache.error);
    const hours = failed ? Math.min(config.update_hours, LIMITS.retryHours) : config.update_hours;
    if (cache && cache.checked_at && now() - cache.checked_at < hours * 3600_000 - (failed ? 0 : LIMITS.dueSlackMs)) return false;
    await fetchInto(name, id);
    return true;
  }
  async function refreshDue() {
    const name = ownerOf();
    let any = await refreshDueOne(name, DEFAULT_ID);
    let used = [];
    try { used = usedIds(); } catch { used = []; }
    for (const id of new Set([appId(name), ...used])) {
      if (id === DEFAULT_ID) continue;
      try { if (await refreshDueOne(name, id)) any = true; } catch (error) { log.warn(`VPN: the scheduled update of a subscription failed: ${error && error.message}`); }
    }
    return any;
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
  // The whole value: { subscription_url, update_hours? (a chosen one), hours_set?, apps, subscriptions?, subscriptions_gone? }, or null while there is
  // nothing in it (no address, the default apps choice, no subscription and no tombstone).
  function exportForSync(name) {
    const value = readValue(name);
    return isEmpty(value) ? null : stored(value);
  }
  const listsOf = value => ({ subscriptions: value.subscriptions, gone: value.gone });
  // A value from a peer, or null (everything was cleared). The engine fetches the profile on its own. The default part (address, interval, apps)
  // is the peer's as a whole (the sync took it because it is newer); the added subscriptions are merged per entry with this engine's own, so none is lost
  // ("Several subscriptions" in docs/design/settings-sync.md), and the phones' choice is the newer of the two. A null clears the default part but keeps the
  // subscriptions and the choice.
  function importFromSync(name, value) {
    const refused = () => Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
    const mine = readValue(name);
    if (value === null || value === undefined) {
      writeValue(name, { subscription_url: '', ...hoursOf(null), apps: appsOf(null), ...listsOf(mine), choice: mine.choice, rules: mine.rules, rulesGone: mine.rulesGone });
      writeCache(name, DEFAULT_ID, null);
      if (mine.subscription_url && appId(name) === DEFAULT_ID) tell(name, 'vpn-profile');
      if (!isDefaultApps(mine.apps)) tell(name, 'vpn-apps');
      return;
    }
    if (!isObject(value) || typeof value.subscription_url !== 'string') throw refused();
    let address = '';
    if (value.subscription_url) { try { address = checkUrl(value.subscription_url); } catch { throw refused(); } }
    let apps = appsOf(null);
    if (value.apps !== undefined) { try { apps = checkApps(value.apps); } catch { throw refused(); } }
    const hours = hoursOf(value);
    const incoming = cleanSubscriptions(value.subscriptions, value.subscriptions_gone);
    const theirs = cleanChoice(value.app_subscription);
    const theirRules = ownRules.cleanRules(value.rules, value.rules_gone);
    if (!incoming || theirs === null || !theirRules) throw refused();
    const rules = ownRules.mergeRules({ rules: mine.rules, gone: mine.rulesGone }, theirRules, { now: now() });
    const textBefore = appliedText(name);
    const merged = mergeSubscriptions(listsOf(mine), incoming, { now: now() });
    const inUse = appIdOf(name, mine);
    const inUseBefore = targetOf(name, inUse);
    const old = readConfig(name);
    const oldApps = mine.apps;
    writeValue(name, { subscription_url: address, ...hours, apps, ...merged, choice: mergeChoice(mine.choice, theirs), rules: rules.rules, rulesGone: rules.gone });
    const rulesChanged = textBefore && appliedText(name) !== textBefore;
    for (const entry of mine.subscriptions) if (!merged.subscriptions.some(item => item.id === entry.id)) writeCache(name, entry.id, null); // deleted elsewhere
    if (JSON.stringify(oldApps) !== JSON.stringify(apps)) tell(name, 'vpn-apps');
    if (!address) writeCache(name, DEFAULT_ID, null);
    // A new address: the fetch tells the app when it brings the profile.
    else if (!old || old.subscription_url !== address) setImmediate(() => { refresh(name).catch(() => {}); });
    const now_ = appId(name);
    if (now_ !== inUse || (now_ === DEFAULT_ID && !address && old) || rulesChanged) tell(name, 'vpn-profile'); // another subscription for the phones, none, or other rules
    // The phones' subscription has no copy here (chosen or edited elsewhere): fetched now; the fetch tells the app.
    const target = targetOf(name, now_);
    if (now_ !== DEFAULT_ID && target && !readCache(name, now_) && (now_ !== inUse || !inUseBefore || inUseBefore.url !== target.url)) {
      setImmediate(() => { fetchInto(name, now_).catch(() => {}); });
    }
  }
  // After an import: whether this engine holds a subscription or a deletion that the peer's value lacks or has older (so the merge is a new version of its own
  // and goes back to the peer). `value` may be null (a peer that cleared everything).
  function aheadOfSync(name, value) {
    const incoming = isObject(value) ? cleanSubscriptions(value.subscriptions, value.subscriptions_gone) : { subscriptions: [], gone: {} };
    if (!incoming) return false;
    const mine = readValue(name);
    const theirs = isObject(value) ? cleanChoice(value.app_subscription) : undefined;
    const newer = Boolean(mine.choice && theirs !== null && (!theirs || subNewer(mine.choice, theirs)));
    const theirRules = isObject(value) ? ownRules.cleanRules(value.rules, value.rules_gone) : { rules: [], gone: {} };
    const rulesAhead = Boolean(theirRules) && JSON.stringify(theirRules) !== JSON.stringify(ownRules.mergeRules({ rules: mine.rules, gone: mine.rulesGone }, theirRules, { now: now() }));
    return newer || rulesAhead || !sameSubscriptions(incoming, mergeSubscriptions(listsOf(mine), incoming, { now: now() }));
  }

  return {
    view, subscriptionUrl, save, getApps, saveApps, cachedProfile, refresh: refreshNow, profile, makeToken, removeToken, checkToken, refreshDue, start, stop,
    exportForSync, importFromSync, aheadOfSync, owner: ownerOf,
    list, addSubscription, updateSubscription, removeSubscription, refreshSubscription, subscriptionState, ensureProfile,
    appId, appList, useSubscription, subscriptionDetail,
    rulesView, addRule, updateRule, removeRule, ruleSet,
  };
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
const aheadOfSync = ({ db, sessionSecret }, owner, value) => vpnFor({ db, sessionSecret }).aheadOfSync(owner, value);

module.exports = {
  createVpn, getVpn, exportForSync, importFromSync, aheadOfSync, VpnError, mergeSubscriptions, cleanSubscriptions, mergeChoice, checkName, DEFAULT_ID, SUB, inspectProfile, contentKeyOf, summarizeChange, isQuietChange, parentDomain, CHANGES_KEPT, CONTENT_SECTIONS, checkUrl, checkApps, hintOf, APP_MODES, MAX_APPS, fetchProfileDefault, GROUP, LIMITS, UPDATE_HOURS, DEFAULT_HOURS, USER_AGENT,
};
