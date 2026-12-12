'use strict';
// "Enable and pin on the server" ("Server state" and "Migration" step 3 in docs/design/apps-and-navigation.md): which apps of the registry
// (lib/apps-registry.mjs) are on, the same on every engine and every device of the person, and which are pinned to the phone bar and the wide rail.
//
//   Stored    system_state `apps_enabled_v1` = { apps: { <id>: { on, at, by } } } (shared; settings sync group `apps-enabled`, a core group).
//             `on` is the person's choice, `at` when it was made (ms), `by` the engine (instance id) that made it. No entry: the registry's `default`.
//             An id this engine's registry does not know (a newer engine's app) is kept and sent on. A core entry is always on, whatever is stored.
//   Merge     per app: the later `at` wins (a tie: the greater `by`), so two devices that change different apps at the same time keep both, and for
//             one app the later choice wins. Without a main engine the value is merged on import and an engine that holds a newer entry sends the merge
//             back (`aheadOfSync`); once a main engine is marked the page writes there (lib/main-settings-routes.js), so the main engine merges every
//             change and the other engines take its value as it is. The list is never cleared by a peer's null.
//   Pins      NOT in this row: the shared page state key `h5-apps-pinned` (services/page-state-merge.js `FLAT_SIGNED_MAPS`, "Pins" in
//             docs/design/shared-page-state.md): { <id>: +ms (pinned) | -ms (unpinned) }, merged per app by the later time. The pins in order of their time
//             are one list: the phone bar shows the first (`PIN_BAR_MAX` 1), the wide rail the first three (`PIN_RAIL_MAX` 3). Only an app that is on, can be
//             pinned (`pinnable` of the registry) and has a screen of the page counts.
//   First pin The first pin comes from use, once per person ("Usage decides" and "Built in step 6" in docs/design/apps-built-steps-6-11.md): while the pins map of the
//             shared page state has no entry at all and the marker `h5-apps-seeded` is missing, the one of Mind maps, Learn (when it is on) and Prototypes with the most
//             `usage_time` page seconds of the last 30 days is pinned (Mind maps on a tie and without data), at the fixed time `SEED_AT`, in the SAME change that writes the
//             marker (`migrated`: this person already had pages and sessions, so the old bar changes for them; `fresh`: nothing was there). The marker is a key of the shared
//             page state, so every engine and device sees it; a person who later unpins everything is not seeded again. With a main engine marked, only the main engine seeds.
//   Learn     `learn_enabled_v1` (services/learn-enabled.js) stays as the older engines' twin: the switch "English learning" and the app `learn` are one
//             choice. A change of either writes the other (`setLearn` writes both rows; `learn-enabled.js` calls it), an arrival from the sync of
//             either does the same, and an engine whose list has no `learn` entry yet takes the twin (off) as an entry made at time 0, so nothing is lost.
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');

const KEY = 'apps_enabled_v1';
const GROUP = 'apps-enabled';
const PINNED_NAME = 'h5-apps-pinned';
const LEARN = 'learn';
const PIN_BAR_MAX = 1;
const PIN_RAIL_MAX = 3;
const SEEDED_NAME = 'h5-apps-seeded';
const SEED_AT = 1; // the pin time of the seeded app: fixed, so two engines that seed the same app write the same version, and any real pin or unpin is later
const SEED_FROM = ['maps', 'learn', 'protos']; // the apps the old bar showed, in the order that wins a tie
const SEED_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const PLATFORMS = ['web', 'android', 'ios', 'mac'];
const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const MAX_APPS = 200;

const fault = (code, message, statusCode) => Object.assign(new Error(message), { code, statusCode });
// The registry is pure ESM data with no imports; Node 24 (the minimum, install.sh) loads it with require().
const registry = () => require('../lib/apps-registry.mjs');

// ---- The stored value ----
function cleanEntry(value) {
  if (!isPlainObject(value) || typeof value.on !== 'boolean') return null;
  if (!Number.isSafeInteger(value.at) || value.at < 0) return null;
  return { on: value.on, at: value.at, by: typeof value.by === 'string' && INSTANCE_ID.test(value.by) ? value.by : '' };
}
// The list as it travels and is kept: { apps: { <id>: entry } } with at most 200 well-formed ids, or null for anything else.
function validValue(value) {
  if (!isPlainObject(value) || !isPlainObject(value.apps)) return null;
  const entries = Object.entries(value.apps);
  if (entries.length > MAX_APPS) return null;
  const apps = {};
  for (const [id, raw] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const entry = cleanEntry(raw);
    if (!ID.test(id) || id.length > 40 || !entry) return null;
    apps[id] = entry;
  }
  return { apps };
}
// Whether entry `a` beats entry `b` (b may be missing).
const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && String(a.by) > String(b.by));
// The two lists merged per app.
function merge(a, b) {
  const apps = { ...((a && a.apps) || {}) };
  for (const [id, entry] of Object.entries((b && b.apps) || {})) if (newer(entry, apps[id])) apps[id] = entry;
  return validValue({ apps });
}

// The twin of Learn (services/learn-enabled.js), read without going through its module state.
const twinOff = db => { const stored = readState(db, 'learn_enabled_v1'); return isPlainObject(stored) && stored.enabled === false; };
const writeTwin = (db, on) => writeState(db, 'learn_enabled_v1', on ? null : { enabled: false });

// The list this engine holds: the stored one, and for `learn` without an entry the twin's "off" as an entry made at time 0 (it loses to any real choice).
function readList(db) {
  const stored = validValue(readState(db, KEY));
  if (stored && stored.apps[LEARN]) return stored;
  if (!twinOff(db)) return stored;
  return { apps: { ...(stored ? stored.apps : {}), [LEARN]: { on: false, at: 0, by: '' } } };
}

// Whether a main engine is marked (services/main-engine.js): then its value is the truth and is taken as it is.
function mainMarked(db) {
  try { return Boolean(require('./main-engine').cleanMark(readState(db, 'main_engine_v1'))); } catch { return false; }
}

// ---- What an entry of the registry is now ----
const entryOf = id => { try { return registry().appById(id); } catch { return null; } };
// Whether an app is on: a core app always, else the stored choice, else the registry's default. An id this engine does not know is on unless chosen off.
function isOn(db, id) {
  const known = entryOf(id);
  if (known && !known.canDisable) return true;
  const stored = readList(db);
  const entry = stored && stored.apps[id];
  if (entry) return entry.on;
  return known ? known.default === 'on' : true;
}

// ---- The settings sync group apps-enabled (services/settings-sync.js) ----
function exportForSync({ db }) {
  return readList(db);
}
// Writes the twin of Learn when the list says another thing than the twin does (the sync of this group is the one that is newer).
function followLearn(db) {
  const on = isOn(db, LEARN);
  if (on === !twinOff(db)) return;
  writeTwin(db, on);
}
function importFromSync({ db }, owner, value) {
  if (value === null) return; // the list is never cleared: a null from a peer changes nothing
  const incoming = validValue(value);
  if (!incoming) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  writeState(db, KEY, mainMarked(db) ? incoming : merge(readList(db), incoming));
  followLearn(db);
}
// After an import without a main engine: this engine holds an entry that the peer's value lacks or has older, so the merge goes back to it.
function aheadOfSync({ db }, owner, value) {
  if (mainMarked(db)) return false;
  const incoming = validValue(value);
  const mine = readList(db);
  if (!incoming || !mine) return false;
  return Object.entries(mine.apps).some(([id, entry]) => newer(entry, incoming.apps[id]) && JSON.stringify(entry) !== JSON.stringify(incoming.apps[id]));
}

// The instance id of this engine from the database it is asked of (the row `instance_id` of engine_identity), '' when there is none (a bare test database).
function selfId(db) {
  try {
    const row = db.prepare("SELECT value FROM engine_identity WHERE key = 'instance_id'").get();
    return row && INSTANCE_ID.test(row.value) ? row.value : '';
  } catch { return ''; }
}
const stamp = (entry, now) => Math.max(now, entry ? entry.at + 1 : 0);

// Learn's switch is set to `on`: the app `learn` and its twin `learn_enabled_v1` are written together (services/learn-enabled.js `setEnabled`, and an arrival of the
// twin from the sync, call it). The entry is written when the choice differs from what the list says now (no entry, or the one derived from the twin, counts as
// "on" unless the twin is off), with a time later than the old one, so it wins over the older choice of any other device. `told`: the save path of this engine,
// which tells the sync; a value that arrived from the sync does not (the sync sees the changed hash by itself).
function setLearn(db, on, { told = false, by = selfId(db), now = Date.now() } = {}) {
  const before = (readList(db) || { apps: {} }).apps[LEARN] || null;
  const same = before ? before.on === on : on === true;
  if (!same) {
    const stored = validValue(readState(db, KEY)) || { apps: {} };
    writeState(db, KEY, validValue({ apps: { ...stored.apps, [LEARN]: { on, at: stamp(before, now), by } } }));
  }
  writeTwin(db, on);
  if (told) settingChanged(GROUP);
  return !same;
}

// ---- The service ----
// options: db, pageState() -> services/page-state.js (read(owner), change(owner, body)), identity() -> { instance_id }, now() -> ms.
// `seed`: whether the first pin is seeded from use (the production service does; the unit tests of the rest switch it off).
function createAppsEnabled({
  db,
  pageState = () => require('./page-state').getPageState(),
  identity = () => ({ instance_id: selfId(db) }),
  now = Date.now,
  seed = false,
} = {}) {
  const me = () => { try { return identity().instance_id || ''; } catch { return ''; } };
  // One platform, or several joined by commas (`web,android`: the page inside the Android app lists its own screens and the native ones in one answer); the name is echoed as sent.
  const platformOf = platform => {
    const name = platform === undefined || platform === null || platform === '' ? 'web' : platform;
    const names = typeof name === 'string' ? name.split(',') : [];
    if (!names.length || names.some(item => !PLATFORMS.includes(item)) || new Set(names).size !== names.length) throw fault('VALIDATION_FAILED', 'platform must be web, android, ios or mac (or several of them joined by commas)', 400);
    return name;
  };
  const known = id => {
    const entry = typeof id === 'string' ? registry().findApp(id) : null;
    if (!entry) throw fault('APP_UNKNOWN', 'There is no app with that id', 404);
    return entry;
  };

  // The pins as the shared page state holds them: [{ id, at }] in the order of their time (the earliest first), the unpinned left out.
  function pinRecords(owner) {
    let map = null;
    try { map = pageState().read(owner).keys[PINNED_NAME]; } catch { map = null; }
    if (!isPlainObject(map)) return { map: {}, list: [] };
    const list = Object.entries(map).filter(([id, at]) => ID.test(id) && Number.isFinite(at) && at > 0).map(([id, at]) => ({ id, at })).sort((a, b) => (a.at - b.at) || (a.id < b.id ? -1 : 1));
    return { map, list };
  }
  // The pins that count: the app is known, can be pinned and is on. Their order is the pin time.
  function activePins(owner) {
    return pinRecords(owner).list.map(item => item.id).filter(id => { const entry = entryOf(id); return entry && entry.pinnable && isOn(db, id); });
  }
  const pinsView = owner => {
    const order = activePins(owner);
    return { order, bar: order.slice(0, PIN_BAR_MAX)[0] || null, rail: order.slice(0, PIN_RAIL_MAX), max_bar: PIN_BAR_MAX, max_rail: PIN_RAIL_MAX };
  };

  // ---- The first pin, from use ----
  // The page seconds per surface since `since` (usage_time, "Usage time and memories" in docs/design/usage-time.md), every engine's rows; {} when there is no table.
  function surfaceSeconds(since) {
    try {
      const rows = db.prepare('SELECT surface, SUM(page_s) AS seconds FROM usage_time WHERE start >= ? GROUP BY surface').all(since);
      return Object.fromEntries(rows.map(row => [row.surface, Number(row.seconds) || 0]));
    } catch { return {}; }
  }
  // Whether this person already had the page and sessions before the bar changed: recent sessions in the shared page state, or any usage time.
  function hadHistory(page) {
    if (page && Array.isArray(page.recent) && page.recent.length) return true;
    try { return Boolean(db.prepare('SELECT 1 AS found FROM usage_time LIMIT 1').get()); } catch { return false; }
  }
  // The app that the first pin goes to: the one of Mind maps, Learn (when on) and Prototypes with the most seconds in the last 30 days; Mind maps on a tie or with no data.
  function seedChoice() {
    const seconds = surfaceSeconds(now() - SEED_DAYS * DAY_MS);
    let best = null;
    let bestSeconds = -1;
    for (const id of SEED_FROM) {
      const entry = entryOf(id);
      if (!entry || !entry.pinnable || !isOn(db, id)) continue;
      const used = entry.surface ? seconds[entry.surface] || 0 : 0;
      if (used > bestSeconds) { best = entry.id; bestSeconds = used; }
    }
    return best;
  }
  // Seeds the first pin once per person and returns the marker ('migrated', 'fresh') or null (not decided on this engine). Idempotent: with the marker there, nothing happens.
  function ensureSeeded(owner) {
    if (!seed) return null;
    let page;
    try { page = pageState().read(owner); } catch { return null; }
    const marker = page.keys[SEEDED_NAME];
    if (marker === 'migrated' || marker === 'fresh') return marker;
    let main = null;
    try { main = require('./main-engine').cleanMark(readState(db, 'main_engine_v1')); } catch { main = null; }
    if (main && main.instance_id !== me()) return null; // the main engine seeds; the shared page state brings its answer here
    const value = hadHistory(page) ? 'migrated' : 'fresh';
    const keys = { [SEEDED_NAME]: value };
    const pins = page.keys[PINNED_NAME];
    const chosen = isPlainObject(pins) && Object.keys(pins).length ? null : seedChoice();
    if (chosen) keys[PINNED_NAME] = { [chosen]: SEED_AT };
    try { pageState().change(owner, { keys }); } catch { return null; }
    return value;
  }

  // { platform, apps: [{ id, title, summary, icon, kind, platforms, default, on, can_disable, pinnable, pinned }], pins: { order, bar, rail, max_bar, max_rail }, seeded }
  // The entries of the registry that have a screen on the platform (the core ones too, always on), in the registry's order. `seeded`: 'migrated' (the person had the old bar
  // when the first pin was seeded), 'fresh' or null (not decided: "One-time notice" in docs/design/apps-and-navigation.md).
  function view(owner, platform) {
    const name = platformOf(platform);
    const seeded = ensureSeeded(owner) || readMarker(owner);
    const pins = pinsView(owner);
    const names = name.split(',');
    const apps = registry().REGISTRY.filter(entry => names.some(item => entry.platforms.includes(item))).map(entry => ({
      id: entry.id, title: entry.title, summary: entry.summary, icon: entry.icon, kind: entry.kind, platforms: [...entry.platforms], default: entry.default,
      on: isOn(db, entry.id), can_disable: entry.canDisable, pinnable: entry.pinnable, pinned: pins.order.includes(entry.id),
    }));
    return { platform: name, apps, pins, seeded };
  }
  function readMarker(owner) {
    try { const marker = pageState().read(owner).keys[SEEDED_NAME]; return marker === 'migrated' || marker === 'fresh' ? marker : null; } catch { return null; }
  }

  // Turns an app on or off for every engine. A core app cannot be turned off (400 APP_CORE). Learn's twin is written with it.
  function setEnabled(id, on) {
    const entry = known(id);
    if (typeof on !== 'boolean') throw fault('VALIDATION_FAILED', 'on must be true or false', 400);
    if (!entry.canDisable) {
      if (on) return false;
      throw fault('APP_CORE', 'This app is part of T-Agent and cannot be turned off', 400);
    }
    if (entry.id === LEARN) {
      const changed = setLearn(db, on, { told: true, by: me(), now: now() });
      settingChanged('learn-enabled');
      return changed;
    }
    const stored = validValue(readState(db, KEY)) || { apps: {} };
    const before = stored.apps[entry.id] || null;
    if (before && before.on === on) return false;
    if (!before && (entry.default === 'on') === on) return false; // the default is the choice: no entry
    writeState(db, KEY, validValue({ apps: { ...stored.apps, [entry.id]: { on, at: stamp(before, now()), by: me() } } }));
    settingChanged(GROUP);
    return true;
  }

  // Pins or unpins an app in the shared page state. `replace`: the pin to drop when the places are full. 409 APP_PINS_FULL names the pins.
  function setPinned(owner, id, pinned, { replace = null } = {}) {
    const entry = known(id);
    if (typeof pinned !== 'boolean') throw fault('VALIDATION_FAILED', 'pinned must be true or false', 400);
    if (replace !== null && replace !== undefined && (typeof replace !== 'string' || !pinned)) throw fault('VALIDATION_FAILED', 'replace names the pinned app to drop, with pinned: true', 400);
    if (!entry.pinnable) {
      if (!pinned) return false;
      throw fault('APP_NOT_PINNABLE', 'This app cannot be pinned', 400);
    }
    const { map } = pinRecords(owner);
    const active = activePins(owner);
    const at = Math.max(now(), Math.abs(map[entry.id] || 0) + 1);
    if (!pinned) {
      if (!(map[entry.id] > 0)) return false;
      pageState().change(owner, { keys: { [PINNED_NAME]: { [entry.id]: -at } } });
      return true;
    }
    if (!isOn(db, entry.id)) throw fault('APP_OFF', 'This app is off: turn it on to pin it', 409);
    if (active.includes(entry.id)) return false;
    const change = {};
    if (active.length >= PIN_RAIL_MAX) {
      const dropped = replace ? known(replace).id : null;
      if (!dropped || !active.includes(dropped)) throw Object.assign(fault('APP_PINS_FULL', 'At most 3 apps can be pinned: unpin one first', 409), { pins: pinsView(owner) });
      change[dropped] = -Math.max(now(), Math.abs(map[dropped] || 0) + 1);
    }
    change[entry.id] = at;
    pageState().change(owner, { keys: { [PINNED_NAME]: change } });
    return true;
  }

  // One request of the page: { on } or { pinned, replace? } for one app. Exactly one of the two (400 VALIDATION_FAILED).
  function change(owner, id, body, platform) {
    const input = isPlainObject(body) ? body : {};
    ensureSeeded(owner); // the first pin is there before a person's own pin or unpin, so an unpin of the seeded app is not seeded again
    const hasOn = Object.hasOwn(input, 'on');
    const hasPinned = Object.hasOwn(input, 'pinned');
    if (hasOn === hasPinned) throw fault('VALIDATION_FAILED', 'Send on (true or false) or pinned (true or false), not both and not neither', 400);
    const changed = hasOn ? setEnabled(id, input.on) : setPinned(owner, id, input.pinned, { replace: input.replace });
    return { changed, ...view(owner, platform) };
  }

  return { view, setEnabled, setPinned, change, isOn: id => isOn(db, id), pins: pinsView };
}

let shared = null;
function getAppsEnabled() {
  if (!shared) shared = createAppsEnabled({ db: require('../db'), seed: true });
  return shared;
}
const setAppsEnabled = service => { shared = service; };

module.exports = {
  createAppsEnabled, getAppsEnabled, setAppsEnabled, exportForSync, importFromSync, aheadOfSync, setLearn, validValue, merge, isOn,
  KEY, GROUP, PINNED_NAME, SEEDED_NAME, SEED_AT, PIN_BAR_MAX, PIN_RAIL_MAX,
};
