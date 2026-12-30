'use strict';
// The route log ("Recent connections" in docs/design/vpn-log.md): the connections the phone's VPN made. Host names are browsing history, so they are kept apart
// from the VPN log, for a short time and within a size limit: <data home>/vpn-core/logs/routes-YYYY-MM-DD.jsonl (mode 0600, the local date), 3 days, at most
// 4 MB a day (then nothing more that day). Never synced. A line: { t, last?, app?, host, port, net, rule?, route, group?, node?, ok, error?, n, dev?, up }.
// Never a path, a query, a header or content; an error is one of a few words.
const fs = require('node:fs');
const path = require('node:path');

const LIMITS = Object.freeze({ keepDays: 3, dayBytes: 4 * 1024 * 1024, uploadEntries: 500, readLimit: 200, readLimitMax: 5000 });
const ERRORS = Object.freeze(['timeout', 'refused', 'reset', 'unreachable', 'dns', 'tls', 'closed', 'other']);
const ROUTES = Object.freeze(['direct', 'proxy', 'reject']);
const FILE = /^routes-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const pad = number => String(number).padStart(2, '0');
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const text = (value, max) => (typeof value === 'string' && value && !/[\u0000-\u001f\u007f]/.test(value) ? value.slice(0, max) : undefined);

// One entry of an upload, checked, or null. Unknown fields are dropped.
function cleanEntry(raw, at) {
  if (!raw || typeof raw !== 'object') return null;
  // A host is a name or an address: nothing that could be a URL, a path or a query.
  const host = typeof raw.host === 'string' && /^[A-Za-z0-9._:-]{1,253}$/.test(raw.host) ? raw.host.toLowerCase() : null;
  if (!host || !Number.isInteger(raw.port) || raw.port < 0 || raw.port > 65535 || !['tcp', 'udp'].includes(raw.net) || !ROUTES.includes(raw.route) || typeof raw.ok !== 'boolean') return null;
  const time = value => {
    const when = typeof value === 'string' ? Date.parse(value) : Number.NaN;
    return Number.isFinite(when) && when <= at + 60_000 && when >= at - LIMITS.keepDays * 86_400_000 ? new Date(when).toISOString() : null;
  };
  const t = time(raw.t);
  if (!t) return null;
  const last = time(raw.last);
  const out = { t, ...(last && last !== t ? { last } : {}) };
  const app = text(raw.app, 200);
  if (app) out.app = app;
  Object.assign(out, { host, port: raw.port, net: raw.net });
  const rule = text(raw.rule, 200);
  if (rule) out.rule = rule;
  out.route = raw.route;
  for (const name of ['group', 'node']) { const value = text(raw[name], 200); if (value) out[name] = value; }
  out.ok = raw.ok;
  if (!raw.ok) out.error = ERRORS.includes(raw.error) ? raw.error : 'other';
  out.n = Number.isInteger(raw.n) && raw.n > 0 && raw.n < 1e7 ? raw.n : 1;
  return out;
}

function createVpnRouteLog({ dir, now = Date.now, log = console, limits = {} } = {}) {
  const lim = { ...LIMITS, ...limits };
  let cleanedDay = null;
  const fileOf = day => path.join(dir, `routes-${day}.jsonl`);
  const names = () => { try { return fs.readdirSync(dir).filter(name => FILE.test(name)).sort(); } catch { return []; } };
  const sizeOf = day => { try { return fs.statSync(fileOf(day)).size; } catch { return 0; } };

  function cleanup() {
    const oldest = dayOf(now() - (lim.keepDays - 1) * 86_400_000);
    for (const name of names()) if (FILE.exec(name)[1] < oldest) { try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* tried again the next day */ } }
    cleanedDay = dayOf(now());
  }

  // An upload of a phone: { accepted, rejected }. A day that is full takes no more of that day (counted as rejected).
  function add(entries, dev) {
    const at = now();
    let accepted = 0;
    let rejected = 0;
    const byDay = new Map();
    const label = text(dev, 64);
    for (const raw of Array.isArray(entries) ? entries : []) {
      const entry = cleanEntry(raw, at);
      if (!entry) { rejected += 1; continue; }
      const day = dayOf(Date.parse(entry.t));
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(`${JSON.stringify({ ...entry, ...(label ? { dev: label } : {}), up: new Date(at).toISOString() })}\n`);
    }
    try {
      if (cleanedDay !== dayOf(at)) cleanup();
      for (const [day, lines] of byDay) {
        let size = sizeOf(day);
        const kept = lines.filter(line => { if (size + Buffer.byteLength(line) > lim.dayBytes) return false; size += Buffer.byteLength(line); return true; });
        rejected += lines.length - kept.length;
        accepted += kept.length;
        if (!kept.length) continue;
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.appendFileSync(fileOf(day), kept.join(''), { mode: 0o600 });
      }
    } catch (error) { log.warn(`VPN route log: ${error && error.message}`); }
    return { accepted, rejected };
  }

  // Entries since `since` (ms), newest first. host and app are substrings; route 'direct' | 'proxy' | 'reject'; failed: only the failed ones.
  function read({ since = null, host = '', app = '', route = '', failed = false, limit = lim.readLimit } = {}) {
    if (cleanedDay !== dayOf(now())) { try { cleanup(); } catch { /* reading goes on */ } }
    const from = since === null ? null : dayOf(since);
    const needle = String(host || '').toLowerCase();
    const who = String(app || '').toLowerCase();
    const out = [];
    for (const name of names()) {
      if (from !== null && FILE.exec(name)[1] < from) continue;
      let content = '';
      try { content = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
      for (const raw of content.split('\n')) {
        if (!raw) continue;
        let line;
        try { line = JSON.parse(raw); } catch { continue; }
        const when = Date.parse(line && (line.last || line.t));
        if (!Number.isFinite(when) || (since !== null && when < since)) continue;
        if (needle && !String(line.host).includes(needle)) continue;
        if (who && !String(line.app || 'unknown').toLowerCase().includes(who)) continue;
        if (route && line.route !== route) continue;
        if (failed && line.ok !== false) continue;
        out.push(line);
      }
    }
    out.sort((a, b) => Date.parse(b.last || b.t) - Date.parse(a.last || a.t));
    const max = Math.max(1, Math.min(Number(limit) || lim.readLimit, lim.readLimitMax));
    return out.slice(0, max);
  }

  function clear() {
    let removed = 0;
    for (const name of names()) { try { fs.rmSync(path.join(dir, name), { force: true }); removed += 1; } catch { /* kept */ } }
    return removed;
  }

  return { add, read, clear, cleanup, dir };
}

let shared = null;
function sharedVpnRouteLog() {
  if (!shared) shared = createVpnRouteLog({ dir: path.join(require('../lib/data-home').paths().root, 'vpn-core', 'logs') });
  return shared;
}

module.exports = { createVpnRouteLog, sharedVpnRouteLog, cleanEntry, dayOf, LIMITS, ERRORS, ROUTES };
