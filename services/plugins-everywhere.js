'use strict';
// "Plugins on every device" ("Plugins on every device" in docs/design/plugin-market.md): a plugin of the market is installed on every linked engine. The
// Plugin market of Settings › Shared adds it to one shared list, and every engine installs or removes it itself when the list reaches it.
//
//   Stored    system_state `plugins_installed_v1` = { plugins: { <name>: entry } } (shared; settings sync group `plugins-installed`, a core group).
//             entry = { installed: true, kind, source, version, commit, at, by }   wanted on every engine
//                   | { installed: false, kind?, at, by }                           removed from every engine (a tombstone)
//             `source` is { type: 'index' } (the plugin of that name in the market's indexes) or { type: 'git', url, ref, path } (a Git address); a
//             folder linked on one device is never in the list. `at` is when the entry was made (ms), `by` the engine (instance id) that made it.
//   Merge     per entry: the later `at` wins (a tie: the greater `by`), so two devices that change different plugins at the same time keep both, and a
//             removal beats an older install. Without a main engine the value is merged on import and an engine that holds a newer entry sends the merge
//             back (`aheadOfSync`); once a main engine is marked the page writes there (lib/main-settings-routes.js), so the main engine merges every
//             change and the other engines take its value as it is.
//   Reconcile each engine, company computers included, when the list is saved here, when it arrives from the sync, at start and on Retry
//             (services/attention-market.js does the work: prepare, then install with confirm):
//               installed   missing here: installed from its source; installed here with another commit and an entry newer than this install: updated
//               removed     installed here from an index or Git: removed (its stored settings stay, as a plain Remove without purge)
//             A built-in plugin and a folder linked on this device are never changed. A name with no entry is never touched, so nothing is removed
//             because of the list alone. A failure is kept per plugin (`last`, memory only) and shown on the plugin's page; Retry runs it again.
//   First run every engine adds what it has installed from an index or Git to the list once (`plugins_installed_seed_v1`, this engine's own mark), for
//             names the list does not hold yet, with the time of its own install, so the list starts as the union over the engines and any later
//             change wins over it. With a main engine marked the seed goes to it (POST …/installed/seed, which only adds missing names); while it cannot
//             be reached the seed is tried again at the next apply.
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');

const KEY = 'plugins_installed_v1';
const SEED_KEY = 'plugins_installed_seed_v1';
const GROUP = 'plugins-installed';
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const SHA = /^[0-9a-f]{40}$/;
const KINDS = ['listener', 'notifier', 'vscode'];
const MAX_PLUGINS = 200;
const MAX_CHANGES = 50;

const invalid = (message, code = 'PLUGINS_INSTALLED_INVALID') => Object.assign(new Error(message), { statusCode: 400, code });
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

// One source as it is kept: { type: 'index' } or { type: 'git', url, ref, path }; null for anything else.
function cleanSource(value) {
  if (!isPlainObject(value)) return null;
  if (value.type === 'index') return { type: 'index' };
  if (value.type !== 'git' || typeof value.url !== 'string' || !value.url.trim() || value.url.length > 500) return null;
  return { type: 'git', url: value.url.trim(), ref: text(value.ref, 200), path: text(value.path, 300) };
}

// One entry as it travels, or null when it is not one.
function cleanEntry(value) {
  if (!isPlainObject(value) || typeof value.installed !== 'boolean') return null;
  if (!Number.isSafeInteger(value.at) || value.at < 0) return null;
  const by = typeof value.by === 'string' && INSTANCE_ID.test(value.by) ? value.by : '';
  const kind = KINDS.includes(value.kind) ? value.kind : null;
  if (!value.installed) return { installed: false, ...(kind ? { kind } : {}), at: value.at, by };
  const source = cleanSource(value.source);
  if (!kind || !source) return null;
  return { installed: true, kind, source, version: text(value.version, 40), commit: typeof value.commit === 'string' && SHA.test(value.commit) ? value.commit : '', at: value.at, by };
}

// The list as it travels: { plugins: { <name>: entry } } with at most 200 well-formed names, or null.
function validValue(value) {
  if (!isPlainObject(value) || !isPlainObject(value.plugins)) return null;
  const entries = Object.entries(value.plugins);
  if (entries.length > MAX_PLUGINS) return null;
  const plugins = {};
  for (const [name, raw] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const entry = cleanEntry(raw);
    if (!NAME.test(name) || !entry) return null;
    plugins[name] = entry;
  }
  return { plugins };
}

// Whether entry `a` beats entry `b` (b may be missing).
const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && String(a.by) > String(b.by));

// The two lists merged per entry.
function merge(a, b) {
  const plugins = { ...((a && a.plugins) || {}) };
  for (const [name, entry] of Object.entries((b && b.plugins) || {})) if (newer(entry, plugins[name])) plugins[name] = entry;
  return validValue({ plugins });
}

const readList = db => validValue(readState(db, KEY));

// Whether a main engine is marked (services/main-engine.js): then its value is the truth and is taken as it is.
function mainMarked(db) {
  try { return Boolean(require('./main-engine').cleanMark(readState(db, 'main_engine_v1'))); } catch { return false; }
}

// ---- The settings sync group plugins-installed (services/settings-sync.js) ----
function exportForSync({ db }) {
  return readList(db);
}
function importFromSync({ db }, owner, value) {
  if (value === null) return; // the list is never cleared: a null from a peer changes nothing
  const incoming = validValue(value);
  if (!incoming) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  writeState(db, KEY, mainMarked(db) ? incoming : merge(readList(db), incoming));
  if (shared) shared.scheduleApply('sync');
}
// After an import without a main engine: this engine holds an entry that the peer's value lacks or has older, so the merge goes back to it.
function aheadOfSync({ db }, owner, value) {
  if (mainMarked(db)) return false;
  const incoming = validValue(value);
  const mine = readList(db);
  if (!incoming || !mine) return false;
  return Object.entries(mine.plugins).some(([name, entry]) => newer(entry, incoming.plugins[name]) && JSON.stringify(entry) !== JSON.stringify(incoming.plugins[name]));
}

// options: db, getMarket() -> services/attention-market.js (null until server.js sets it), identity() -> { instance_id, name }, isCompany() -> bool,
// mainEngine() -> services/main-engine.js (forward, mark), log { info, warn }, now() -> ms.
// The market of this server (services/attention-market.js), set by server.js once it is made.
let marketOfServer = null;
const useMarket = market => { marketOfServer = market; };

function createPluginsEverywhere({
  db,
  getMarket = () => marketOfServer,
  identity = () => { const { engine_id: instanceId, name } = require('./engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
  isCompany = () => { try { return require('./device-tier').getDeviceTier().isCompany(); } catch { return false; } },
  mainEngine = () => require('./main-engine').getMainEngine(),
  log = console,
  now = Date.now,
} = {}) {
  const last = {}; // { <name>: { state, at, code?, message? } }: what the latest reconcile did per plugin, in memory only
  let appliedAt = null;
  let chain = Promise.resolve();
  let running = 0;
  const me = () => { try { return identity().instance_id || ''; } catch { return ''; } };
  const stamp = previous => Math.max(now(), previous ? previous.at + 1 : 0);

  function view() {
    const stored = readList(db);
    return { configured: Boolean(stored), plugins: stored ? stored.plugins : {}, seeded: Boolean(readState(db, SEED_KEY)) };
  }

  const builtInNames = () => {
    const market = getMarket();
    try { return new Set(market ? market.installed().builtIn.map(item => item.name) : []); } catch { return new Set(); }
  };

  // Changes the entries named in `input` ({ <name>: { installed, kind, source, version, commit } }); the other names keep theirs. `seed`: only names
  // the list does not hold yet are added, with the time each one gives (`at`), and a built-in name is skipped instead of refused.
  function write(input, { seed = false } = {}) {
    if (!isPlainObject(input)) throw invalid('plugins must be an object of plugin names.');
    const entries = Object.entries(input);
    if (!entries.length || entries.length > MAX_CHANGES) throw invalid(`Change 1 to ${MAX_CHANGES} plugins at once.`);
    const builtIn = builtInNames();
    const stored = readList(db) || { plugins: {} };
    const plugins = { ...stored.plugins };
    let changed = false;
    for (const [name, raw] of entries) {
      if (!NAME.test(name)) throw invalid(`Not a plugin name: ${String(name).slice(0, 60)}`);
      if (builtIn.has(name)) { if (seed) continue; throw invalid(`${name} is built in: it is on every device already.`, 'PLUGIN_BUILT_IN'); }
      if (!isPlainObject(raw) || typeof raw.installed !== 'boolean') throw invalid(`${name}: installed must be true or false.`);
      if (seed && plugins[name]) continue;
      const at = seed && Number.isSafeInteger(raw.at) && raw.at > 0 && raw.at <= now() ? raw.at : stamp(plugins[name]);
      const entry = cleanEntry({ ...raw, at, by: me() });
      if (!entry) throw invalid(`${name}: an installed plugin needs its kind and its source (the market's index or a Git address).`);
      plugins[name] = entry;
      changed = true;
    }
    if (!changed) return view();
    const next = validValue({ plugins });
    if (!next) throw invalid(`At most ${MAX_PLUGINS} plugins.`);
    writeState(db, KEY, next);
    settingChanged(GROUP);
    scheduleApply(seed ? 'seed' : 'save');
    return view();
  }
  const save = input => write(input);
  const addSeed = input => write(input, { seed: true });

  function record(name, state, extra = {}) { last[name] = { state, at: new Date(now()).toISOString(), ...extra }; }
  const failure = (name, error, action) => {
    const code = String((error && (error.code || error.message)) || 'PLUGIN_INSTALL_FAILED').slice(0, 64);
    const message = String((error && error.message) || 'The plugin could not be changed').slice(0, 300);
    record(name, 'failed', { code: /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'PLUGIN_INSTALL_FAILED', message, action });
    log.warn(`[plugins] ${name} could not be ${action === 'remove' ? 'removed' : 'installed'} for every device: ${message}`);
  };
  const sourceBody = (name, entry) => (entry.source.type === 'index' ? { source: { name } } : { source: { url: entry.source.url, ref: entry.source.ref || undefined, path: entry.source.path || undefined } });

  // The first-run start: what this engine installed from an index or Git, added once for the names the list does not hold yet.
  async function seed() {
    if (readState(db, SEED_KEY)) return { seeded: false };
    const market = getMarket();
    if (!market) return { seeded: false };
    const stored = readList(db);
    const changes = {};
    for (const item of market.installed().plugins) {
      if (item.dev || item.origin === 'link' || (stored && stored.plugins[item.name])) continue;
      const source = item.source && item.source.type === 'git' ? { type: 'git', url: item.source.url || '', ref: item.source.ref || '', path: item.source.path || '' } : { type: 'index' };
      if (source.type === 'git' && !source.url) continue;
      const at = Date.parse(item.installedAt || '');
      changes[item.name] = { installed: true, kind: item.kind, source, version: item.version || '', at: Number.isFinite(at) && at > 0 ? at : 1 };
    }
    const names = Object.keys(changes).slice(0, MAX_CHANGES);
    if (names.length) {
      const body = Object.fromEntries(names.map(name => [name, changes[name]]));
      let mark = null;
      try { mark = mainEngine().mark(); } catch { mark = null; }
      if (!mark || mark.instance_id === me()) addSeed(body);
      else {
        const answer = await mainEngine().forward({ method: 'POST', path: '/plugin-market/installed/seed', body: { plugins: body } });
        if (!answer || answer.status >= 300) throw Object.assign(new Error((answer && answer.body && answer.body.error) || 'MAIN_ENGINE_FAILED'), { code: 'PLUGINS_SEED_FAILED' });
      }
    }
    writeState(db, SEED_KEY, { at: new Date(now()).toISOString(), names });
    if (names.length) log.info(`[plugins] the plugins of this device were added to the list of every device: ${names.join(', ')}`);
    return { seeded: true, names };
  }

  // Brings this machine in line with the list, one plugin at a time. `only`: one name (Retry).
  async function reconcile(reason, only = null) {
    try { await seed(); } catch (error) { log.warn(`[plugins] the plugins of this device could not be added to the shared list yet: ${error && error.message}`); }
    const stored = readList(db);
    const market = getMarket();
    if (!stored || !market) return { skipped: stored ? 'no-market' : 'no-list' };
    const results = {};
    const builtIn = builtInNames();
    for (const [name, entry] of Object.entries(stored.plugins)) {
      if (only && name !== only) continue;
      if (builtIn.has(name)) continue;
      const here = market.installed().plugins.find(item => item.name === name) || null;
      try {
        if (entry.installed) {
          if (here && (here.dev || here.origin === 'link')) { record(name, 'kept', { code: 'PLUGIN_LINKED', message: 'A folder linked on this device has this name' }); continue; }
          if (here && here.kind !== entry.kind) { record(name, 'failed', { code: 'NAME_TAKEN', message: `${name} is installed here as a ${here.kind}` }); continue; }
          const installedAt = here ? Date.parse(here.installedAt || '') : NaN;
          const update = here && entry.commit && here.source && here.source.commit && here.source.commit !== entry.commit && (!Number.isFinite(installedAt) || entry.at > installedAt);
          if (here && !update) { if (!last[name] || last[name].state !== 'installed') record(name, 'installed'); continue; }
          record(name, 'installing');
          const prepared = await market.prepare(update ? { update: name } : sourceBody(name, entry));
          await market.install({ prepareId: prepared.prepareId, confirm: true });
          record(name, 'installed');
          results[name] = update ? 'updated' : 'installed';
          log.info(`[plugins] ${update ? 'updated' : 'installed'} ${name} (${reason}: every device)`);
        } else {
          if (!here) { record(name, 'absent'); continue; }
          if (here.dev || here.origin === 'link') { record(name, 'kept', { code: 'PLUGIN_LINKED', message: 'A folder linked on this device has this name' }); continue; }
          market.remove(name);
          record(name, 'absent');
          results[name] = 'removed';
          log.info(`[plugins] removed ${name} (${reason}: every device)`);
        }
      } catch (error) {
        failure(name, error, entry.installed ? 'install' : 'remove');
        results[name] = 'failed';
      }
    }
    appliedAt = new Date(now()).toISOString();
    return { results };
  }

  // One reconcile after another (installs are not run twice at once); never rejects. Returns the promise of this run.
  function scheduleApply(reason = 'manual', only = null) {
    running += 1;
    const run = chain.then(() => reconcile(reason, only)).catch(error => { log.warn(`[plugins] applying the plugins of every device failed: ${error && error.message}`); return { error: true }; })
      .finally(() => { running -= 1; });
    chain = run;
    return run;
  }
  const apply = (reason = 'manual') => scheduleApply(reason);

  // Retry of one plugin on this engine: the failure is forgotten and the plugin is reconciled again, in the background.
  function retry(name) {
    if (typeof name !== 'string' || !NAME.test(name)) throw invalid('Not a plugin name.');
    delete last[name];
    const stored = readList(db);
    if (stored && stored.plugins[name] && stored.plugins[name].installed) record(name, 'installing');
    scheduleApply('retry', name);
    return status();
  }

  // This engine's status, for the plugin pages of every engine (GET /api/plugin-market/status, also through /api/device-settings/<id>/…):
  //   { supported, instance_id, name, company_computer, configured, applied_at, busy,
  //     plugins: [{ name, kind, builtIn, installed, version, commit, origin, wanted, state, code?, message? }] }
  // state: builtin | installed | installing | failed | pending (wanted, not here yet) | absent | kept (a linked folder).
  function status() {
    const market = getMarket();
    let here = { plugins: [], builtIn: [] };
    try { if (market) here = market.installed(); } catch { /* an empty answer */ }
    const stored = readList(db);
    const wanted = stored ? stored.plugins : {};
    const plugins = here.builtIn.map(item => ({ name: item.name, kind: item.kind, builtIn: true, installed: true, version: item.version || '', commit: '', origin: 'builtin', wanted: null, state: 'builtin' }));
    const seen = new Set(plugins.map(item => item.name));
    const stateOf = (name, installed) => {
      const done = last[name];
      if (done && (done.state === 'installing' || done.state === 'failed' || done.state === 'kept')) return done;
      if (installed) return { state: 'installed' };
      return { state: wanted[name] && wanted[name].installed ? 'pending' : 'absent' };
    };
    for (const item of here.plugins) {
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      const linked = item.dev || item.origin === 'link';
      const current = linked ? { state: 'kept' } : stateOf(item.name, true);
      plugins.push({ name: item.name, kind: item.kind, builtIn: false, installed: true, version: item.version || '', commit: (item.source && item.source.commit) || '', origin: item.origin, wanted: wanted[item.name] ? wanted[item.name].installed : null, ...pick(current) });
    }
    for (const [name, entry] of Object.entries(wanted)) {
      if (seen.has(name)) continue;
      plugins.push({ name, kind: entry.kind || '', builtIn: false, installed: false, version: '', commit: '', origin: null, wanted: entry.installed, ...pick(stateOf(name, false)) });
    }
    plugins.sort((a, b) => (a.name < b.name ? -1 : 1));
    const self = (() => { try { return identity(); } catch { return { instance_id: '', name: '' }; } })();
    let company = false;
    try { company = Boolean(isCompany()); } catch { company = false; }
    return { supported: true, instance_id: self.instance_id || '', name: self.name || '', company_computer: company, configured: Boolean(stored), applied_at: appliedAt, busy: running > 0, plugins };
  }
  const pick = value => ({ state: value.state, ...(value.code ? { code: value.code } : {}), ...(value.message ? { message: value.message } : {}) });

  // Waits for the reconciles scheduled so far (tests).
  const settled = () => chain;

  return { view, save, addSeed, seed, apply, scheduleApply, retry, status, settled };
}

let shared = null;
function getPluginsEverywhere() {
  if (!shared) shared = createPluginsEverywhere({ db: require('../db') });
  return shared;
}
const setPluginsEverywhere = service => { shared = service; };

module.exports = { createPluginsEverywhere, getPluginsEverywhere, setPluginsEverywhere, useMarket, exportForSync, importFromSync, aheadOfSync, validValue, merge, KEY, SEED_KEY, GROUP };
