'use strict';
// The diagnostic events of T-Agent Browser on the engines ("Diagnostics" in docs/design/browser-app-diagnostics.md). The browser sends them over
// its bridge (the request `diag.upload`); the engine that is not the main one hands them to the main one through services/personal-home.js
// (feature `browser-diag`), and only the main one stores them. An event is answered as accepted only when it is stored, so the browser keeps it
// until then. Reading (`tcli browser diag`) goes the same way, so any engine shows the main one's record.
//
// Storage: JSON lines in <data home>/browser-diag/diag-YYYY-MM-DD.jsonl (the day it was received, mode 0600), kept 14 days, at most `dayBytes` a
// day. No database table and no state key. What arrives is scrubbed again with the browser's own rules (lib/browser-app-contract/diag-scrub.js, a copy of the t-browser file): the
// engine does not rely on the sender having done it.
const fs = require('node:fs');
const path = require('node:path');
const { cleanEvent, KINDS } = require('../lib/browser-app-contract/diag-scrub');

const FEATURE = 'browser-diag';
const REQUEST = 'diag.upload';
const DAY_MS = 86_400_000;
const LIMITS = Object.freeze({ keepDays: 14, dayBytes: 5 * 1024 * 1024, uploadEvents: 100, uploadBytes: 64 * 1024, readDefault: 50, readMax: 1000, groups: 50, engineName: 60 });
const FILE_NAME = /^diag-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const SIG = /^[0-9a-f]{8}$/;
const ID = /^[0-9a-f]{16}$/;

const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const cleanName = value => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, LIMITS.engineName);
const fault = (code, statusCode, message = code) => Object.assign(new Error(message), { code, statusCode });

// The events of an upload: a list of at most 100 of them in at most 64 KB.
function checkUpload(events) {
  if (!Array.isArray(events) || events.length > LIMITS.uploadEvents) throw fault('DIAG_INVALID', 400, `events must be a list of at most ${LIMITS.uploadEvents} events`);
  if (Buffer.byteLength(JSON.stringify(events)) > LIMITS.uploadBytes) throw fault('DIAG_TOO_LARGE', 413, 'The upload is larger than 64 KB');
  return events;
}

// "30m", "12h", "7d" or an ISO date -> milliseconds; null for none, NaN for anything else.
function parseSince(value, now = Date.now()) {
  return require('./vpn-log').parseSince(value, now);
}

function createBrowserDiagStore({ dir, now = Date.now, log = console, limits = {} }) {
  const max = { ...LIMITS, ...limits };
  let ids = null; // the ids of the kept events, so a batch sent twice is stored once
  let prunedDay = null;
  let fullDay = null;

  const files = () => {
    try { return fs.readdirSync(dir).filter(name => FILE_NAME.test(name)).sort(); } catch { return []; }
  };
  function linesOf(name) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return []; }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch { /* a line cut by a crash */ }
    }
    return out;
  }
  function prune() {
    const today = dayOf(now());
    if (prunedDay === today) return;
    prunedDay = today;
    const oldest = dayOf(now() - (max.keepDays - 1) * DAY_MS);
    let removed = false;
    for (const name of files()) {
      if (FILE_NAME.exec(name)[1] >= oldest) continue;
      fs.rmSync(path.join(dir, name), { force: true });
      removed = true;
    }
    if (removed) ids = null;
  }
  function known() {
    if (!ids) ids = new Set(files().flatMap(name => linesOf(name).map(event => event.id)));
    return ids;
  }

  // `engine`: { id, name } of the engine the browser is paired with. -> { accepted: [ids], rejected: [ids] }
  function add(events, { engine = null } = {}) {
    checkUpload(events);
    prune();
    const accepted = [];
    const rejected = [];
    const seen = known();
    const lines = [];
    const fresh = [];
    for (const input of events) {
      const event = cleanEvent(input);
      if (!event) {
        if (input && typeof input.id === 'string' && ID.test(input.id)) rejected.push(input.id);
        continue;
      }
      accepted.push(event.id);
      if (seen.has(event.id) || fresh.includes(event.id)) continue;
      if (engine && typeof engine.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(engine.id)) event.engine = engine.id;
      const name = cleanName(engine && engine.name);
      fresh.push(event.id);
      lines.push(JSON.stringify({ ...event, ...(name ? { engine_name: name } : {}), received: new Date(now()).toISOString() }));
    }
    if (lines.length) {
      const file = path.join(dir, `diag-${dayOf(now())}.jsonl`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      let size = 0;
      try { size = fs.statSync(file).size; } catch { size = 0; }
      const text = `${lines.join('\n')}\n`;
      // Over the cap of a day the rest is dropped (and answered as taken: sending it again would not help).
      if (size + Buffer.byteLength(text) > max.dayBytes) {
        if (fullDay !== dayOf(now())) log.warn(`Browser diagnostics: today's record is full; further events are dropped`);
        fullDay = dayOf(now());
      } else {
        fs.appendFileSync(file, text, { mode: 0o600 });
        for (const id of fresh) seen.add(id);
      }
    }
    return { accepted, rejected };
  }

  // The kept events that match, newest first. `engine` is an engine id or name; `source` is main, ui, extension, extension:<id> or an id.
  function all({ since = null, engine = null, source = null, kind = null } = {}) {
    prune();
    const wanted = engine ? String(engine).toLowerCase() : null;
    const matches = event => {
      if (since !== null && Date.parse(event.last) < since) return false;
      if (wanted && String(event.engine_name || '').toLowerCase() !== wanted && String(event.engine || '').toLowerCase() !== wanted) return false;
      if (source && event.source !== source && !event.source.startsWith(`${source}:`) && event.source !== `extension:${source}`) return false;
      return !kind || event.kind === kind;
    };
    return files().flatMap(linesOf).filter(matches).sort((a, b) => Date.parse(b.last) - Date.parse(a.last));
  }

  const limitOf = value => Math.min(max.readMax, Number.isInteger(value) && value > 0 ? value : max.readDefault);

  function list({ limit, ...filters } = {}) {
    const found = all(filters);
    return { events: found.slice(0, limitOf(limit)), total: found.length };
  }
  // One event by its id, or the newest of a signature.
  function show(key) {
    const found = all().filter(event => (ID.test(key) ? event.id === key : event.sig === key));
    if (!found.length) return null;
    return { event: found[0], same: all().filter(event => event.sig === found[0].sig).reduce((total, event) => total + event.count, 0) };
  }
  // Grouped by signature, the most frequent first.
  function summary({ limit, ...filters } = {}) {
    const groups = new Map();
    let events = 0;
    for (const event of all(filters)) {
      events += event.count;
      let group = groups.get(event.sig);
      if (!group) {
        group = { sig: event.sig, count: 0, first: event.t, last: event.last, kind: event.kind, source: event.source, level: event.level || null, api: event.api || null, ext: event.ext || null, message: event.message, engines: [] };
        groups.set(event.sig, group);
      }
      group.count += event.count;
      if (event.t < group.first) group.first = event.t;
      const engine = event.engine_name || event.engine;
      if (engine && !group.engines.includes(engine)) group.engines.push(engine);
    }
    const sorted = [...groups.values()].sort((a, b) => b.count - a.count || Date.parse(b.last) - Date.parse(a.last));
    return { groups: sorted.slice(0, Math.min(limitOf(limit), max.groups)), total: sorted.length, events };
  }

  return { add, list, show, summary, dir };
}

// ---- The service of an engine: stores here or on the main engine ----
// `home`: () => services/personal-home.js, or null (no main engine concept: the events stay here).
function createBrowserDiagService({ store, home = () => null, identity, now = Date.now }) {
  const elsewhere = () => {
    const helper = home();
    return helper && helper.mode() === 'other' ? helper : null;
  };
  async function viaMain(helper, path_, body) {
    let answer;
    try { answer = await helper.call(FEATURE, { method: 'POST', path: path_, body }, { timeoutMs: 8_000 }); } catch (error) {
      throw fault('DIAG_MAIN_UNREACHABLE', 502, `The main engine cannot be reached (${(error && error.message) || 'no connection'})`);
    }
    if (answer.status < 200 || answer.status >= 300) throw fault((answer.body && answer.body.error) || 'DIAG_MAIN_UNREACHABLE', answer.status, (answer.body && answer.body.message) || 'The main engine refused the request (is it up to date?)');
    return answer.body;
  }

  return {
    // The upload of this engine's own paired browser.
    async upload(events) {
      checkUpload(events);
      // Scrubbed before it leaves this engine too.
      const cleaned = events.map(event => cleanEvent(event) || { id: event && event.id });
      const { id, name } = identity();
      const helper = elsewhere();
      if (helper) return viaMain(helper, '/browser-diag/events', { engine: { id, name }, events: cleaned });
      return store.add(cleaned, { engine: { id, name } });
    },
    // what: 'list' | 'show' | 'summary'
    async read(what, query = {}) {
      const helper = elsewhere();
      if (helper) return viaMain(helper, '/browser-diag/query', { what, query });
      return this.readHere(what, query);
    },
    readHere(what, query = {}) {
      if (what === 'show') {
        const key = String(query.id || '');
        if (!ID.test(key) && !SIG.test(key)) throw fault('DIAG_INVALID', 400, 'id is the event id or the signature of tcli browser diag list or summary');
        const found = store.show(key);
        if (!found) throw fault('DIAG_NOT_FOUND', 404, 'No event has this id (events are kept 14 days)');
        return found;
      }
      const since = parseSince(query.since === undefined ? '7d' : query.since, now());
      if (Number.isNaN(since)) throw fault('DIAG_INVALID', 400, 'since is a time like 12h, 7d or 30m, or an ISO date');
      if (query.kind !== undefined && !KINDS.includes(query.kind)) throw fault('DIAG_INVALID', 400, `kind is one of: ${KINDS.join(', ')}`);
      const limit = query.limit === undefined ? undefined : Number(query.limit);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw fault('DIAG_INVALID', 400, 'limit is a whole number of 1 or more');
      const filters = { since, limit, engine: query.engine || null, source: query.source || null, kind: query.kind || null };
      const answer = what === 'summary' ? store.summary(filters) : store.list(filters);
      return { ...answer, since: since === null ? null : new Date(since).toISOString() };
    },
    store,
  };
}

// The request of the paired T-Agent Browser over the bridge (services/browser-bridge.js onRequest); an extension may not send it.
function register(bridge, { service = () => sharedBrowserDiag(), BridgeError = require('./browser-bridge').BridgeError } = {}) {
  return bridge.onRequest(REQUEST, async (params, { browserId }) => {
    const browser = bridge.list().find(item => item.browser_id === browserId);
    if (!browser || browser.kind !== 'app') throw new BridgeError('DIAG_NOT_ALLOWED', 'Only T-Agent Browser sends diagnostics', 403);
    try { return await service().upload(params.events); } catch (error) {
      throw new BridgeError(error.code || 'DIAG_FAILED', error.statusCode ? error.message : 'The events could not be stored', error.statusCode || 500);
    }
  });
}

// The requests of the diagnostics routes that the main engine runs for a linked engine: these two, nothing else.
const allowsHomeRequest = (method, path_) => method === 'POST' && (path_ === '/browser-diag/events' || path_ === '/browser-diag/query');

let shared = null;
function sharedBrowserDiag() {
  if (shared) return shared;
  const dataHome = require('../lib/data-home');
  shared = createBrowserDiagService({
    store: createBrowserDiagStore({ dir: path.join(dataHome.paths().root, 'browser-diag') }),
    home: () => require('./personal-home').getPersonalHome(),
    identity: () => { const found = require('./engine-identity').getEngineIdentity(); return { id: found.engine_id, name: found.name }; },
  });
  return shared;
}

module.exports = { FEATURE, REQUEST, LIMITS, createBrowserDiagStore, createBrowserDiagService, sharedBrowserDiag, register, allowsHomeRequest, checkUpload };
