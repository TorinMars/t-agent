'use strict';
// Agent reports: agents working in a T-Agent terminal (on any linked engine) report problems with T-Agent itself, or features it lacks, with
// `tcli report`; the development session lists them, reads them and records what was done. See "Agent reports" in docs/design/agent-reports.md.
//
// Storage: system_state rows, one per report (no schema bump, like the site library): the key is `agent_report_v1:<id>` and a report is one JSON entry.
// A removed (or pruned) report leaves a tombstone in the single row `agent_reports_tombstones_v1` ({ id: { updated_at, updated_by } }), so the removal
// also travels. Each entry carries its own sync clock (updated_at in ms, updated_by the engine's instance id, version), so settings-sync (group
// `agent-reports`, scope shared, "not core": written by the machines) can merge per report, last writer wins, as the site library does.
//
// The reporter sets kind, title, body and the optional fields; the server sets everything else (engine, version, platform, task, terminal, agent,
// times, count, status, history) and never takes them from a client. Text goes through the canonical redaction (lib/browser-redact scanText) and a
// value that still looks like a secret is refused (REPORT_HAS_SECRET), as SITE_HAS_SECRET does for the site library.
const crypto = require('node:crypto');
const { scanText, isRedacted } = require('../lib/browser-redact');
const { residualSecretPath } = require('../lib/browser-site-secret');

const ROW_PREFIX = 'agent_report_v1:';
const TOMBSTONES_KEY = 'agent_reports_tombstones_v1';
const DAY_MS = 24 * 60 * 60 * 1000;

const LIMITS = Object.freeze({
  titleChars: 200,
  areaChars: 80,
  textBytes: 16 * 1024,          // each text field: body, expected, steps, command, error, a status note
  entryBytes: 64 * 1024,         // the whole entry serialised
  totalBytes: 2 * 1024 * 1024,   // every report together: the set travels in one settings-sync value (the envelope takes 4 MiB)
  reports: 1000,                 // reports kept; over it the oldest closed ones go first
  closedMaxAgeMs: 180 * DAY_MS,  // a closed report older than this (since it was last changed) is pruned
  tombstoneMaxAgeMs: 180 * DAY_MS,
  perTerminalPerDay: 30,         // new reports (not repeats) from one terminal in 24 hours
  occurrences: 20,
  history: 50,
  listDefault: 100,
});

const KINDS = Object.freeze(['bug', 'request']);
const SEVERITIES = Object.freeze(['low', 'normal', 'high']);
const STATUSES = Object.freeze(['open', 'accepted', 'fixed', 'wontfix', 'duplicate']);
const OPEN_STATUSES = Object.freeze(['open', 'accepted']);
const ID = /^r-[0-9a-f]{8}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

class AgentReportError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'AgentReportError'; this.code = code; this.statusCode = statusCode; }
}
const invalid = message => new AgentReportError('INVALID_REPORT', message);

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const byteLength = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value ?? ''), 'utf8');
const isClosed = entry => !OPEN_STATUSES.includes(entry.status);
const iso = ms => new Date(ms).toISOString();

// ---- Field checks ----
// A one-line text: line breaks and runs of spaces become one space.
const oneLine = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
// What makes two titles or areas "the same" for the repeat check: case, punctuation and spacing do not count.
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Redacts what the canonical rule knows (a token inside a text is masked), then refuses what still looks like a secret.
function guardText(field, text) {
  const masked = scanText(text);
  if (!isRedacted(masked) && residualSecretPath(masked) !== null) {
    throw new AgentReportError('REPORT_HAS_SECRET', `${field}: the text still holds a value that looks like a secret (a key, token or password); remove it and report again`);
  }
  return masked;
}

function textField(input, name, { required = false, maxBytes = LIMITS.textBytes } = {}) {
  const value = input[name];
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(`${name}: is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw invalid(`${name}: must be text`);
  if (!value.trim()) {
    if (required) throw invalid(`${name}: is required`);
    return undefined;
  }
  if (byteLength(value) > maxBytes) throw new AgentReportError('REPORT_TOO_LARGE', `${name}: is too large (over ${maxBytes} bytes)`);
  return guardText(name, value.replace(/\r\n/g, '\n').trimEnd());
}

function lineField(input, name, { required = false, maxChars }) {
  const value = input[name];
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(`${name}: is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw invalid(`${name}: must be text`);
  const line = oneLine(value);
  if (!line) {
    if (required) throw invalid(`${name}: is required`);
    return undefined;
  }
  if ([...line].length > maxChars) throw new AgentReportError('REPORT_TOO_LARGE', `${name}: is too long (over ${maxChars} characters)`);
  return guardText(name, line);
}

// The fields a reporter may set. Anything else in the input (engine, status, count, task_id, ...) is ignored: the server sets those.
function cleanInput(input) {
  if (!isObject(input)) throw invalid('The report must be an object');
  const kind = input.kind;
  if (!KINDS.includes(kind)) throw invalid(`kind: must be ${KINDS.join(' or ')}`);
  const severity = input.severity === undefined || input.severity === null || input.severity === '' ? 'normal' : input.severity;
  if (!SEVERITIES.includes(severity)) throw invalid(`severity: must be ${SEVERITIES.join(', ')}`);
  const clean = {
    kind,
    title: lineField(input, 'title', { required: true, maxChars: LIMITS.titleChars }),
    body: textField(input, 'body', { required: true }),
    severity,
  };
  const area = lineField(input, 'area', { maxChars: LIMITS.areaChars });
  if (area !== undefined) clean.area = area;
  for (const name of ['expected', 'steps', 'command', 'error']) {
    const value = textField(input, name);
    if (value !== undefined) clean[name] = value;
  }
  if (input.exit_code !== undefined && input.exit_code !== null && input.exit_code !== '') {
    const code = typeof input.exit_code === 'string' && /^-?\d{1,6}$/.test(input.exit_code.trim()) ? Number(input.exit_code) : input.exit_code;
    if (!Number.isInteger(code) || Math.abs(code) > 999999) throw invalid('exit_code: must be a whole number');
    clean.exit_code = code;
  }
  return clean;
}

// "7d", "12h", "30m", "2w" or an ISO date or time -> milliseconds since 1970.
function parseSince(text, nowMs) {
  const value = String(text || '').trim();
  const match = /^(\d{1,6})([smhdw])$/i.exec(value);
  if (match) return nowMs - Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: DAY_MS, w: 7 * DAY_MS }[match[2].toLowerCase()];
  const at = Date.parse(value);
  if (!value || Number.isNaN(at)) throw invalid('since: use a time like 7d, 12h or 2w, or a date such as 2026-12-01');
  return at;
}

// a beats b (both { updated_at, updated_by }): the later time wins, a tie goes to the greater writer, as in the site library.
function newer(a, b) {
  const aAt = Number(a && a.updated_at) || 0;
  const bAt = Number(b && b.updated_at) || 0;
  if (aAt !== bAt) return aAt > bAt;
  return String((a && a.updated_by) || '') > String((b && b.updated_by) || '');
}

function createAgentReports({
  db = require('../db'),
  now = Date.now,
  // This engine: { id, name }.
  engine = () => { try { const identity = require('./engine-identity').getEngineIdentity(); return { id: identity.engine_id, name: identity.name }; } catch { return { id: 'unknown', name: 'this engine' }; } },
  version = () => { try { return require('../VERSION.json').app_version; } catch { return null; } },
  platform = () => process.platform,
  // The agent (claude, codex, ...) that runs in a terminal of a task, or null.
  agentOf = (taskId, terminalId) => {
    try { const row = db.prepare('SELECT agent FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(taskId, terminalId); return row && row.agent ? String(row.agent) : null; } catch { return null; }
  },
  randomId = () => `r-${crypto.randomBytes(4).toString('hex')}`,
  // Called after a local change so settings-sync starts a round (importFromSync must not call it, or sync would loop).
  settingChanged = group => { try { require('./settings-sync-store').settingChanged(group); } catch { /* sync not loaded in a test */ } },
} = {}) {
  const rowKey = id => `${ROW_PREFIX}${id}`;

  function readRow(id) {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(rowKey(id));
    if (!row) return null;
    try { const value = JSON.parse(row.value); return isObject(value) ? value : null; } catch { return null; }
  }
  function writeRow(id, entry) {
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(rowKey(id), JSON.stringify(entry));
  }
  const deleteRow = id => { db.prepare('DELETE FROM system_state WHERE key = ?').run(rowKey(id)); };
  const allIds = () => db.prepare('SELECT key FROM system_state WHERE key LIKE ?').all(`${ROW_PREFIX}%`).map(row => row.key.slice(ROW_PREFIX.length));
  const allEntries = () => allIds().map(readRow).filter(Boolean);

  function readTombstones() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(TOMBSTONES_KEY);
    if (!row) return {};
    try { const value = JSON.parse(row.value); return isObject(value) ? value : {}; } catch { return {}; }
  }
  function writeTombstones(map) {
    const entries = Object.entries(map).filter(([, meta]) => isObject(meta) && Number.isFinite(Number(meta.updated_at)));
    if (!entries.length) { db.prepare('DELETE FROM system_state WHERE key = ?').run(TOMBSTONES_KEY); return; }
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(TOMBSTONES_KEY, JSON.stringify(entries.reduce((out, [id, meta]) => ({ ...out, [id]: meta }), {})));
  }

  // Stamps the sync clock. updated_at never goes backwards for an id, so a change on the same millisecond still wins over the stored one.
  function stamp(entry, previous, tombstone, by) {
    const floor = Math.max(previous ? Number(previous.updated_at) || 0 : 0, tombstone ? Number(tombstone.updated_at) || 0 : 0);
    return { ...entry, updated_at: Math.max(now(), floor + 1), updated_by: by, version: (previous && Number(previous.version) ? Number(previous.version) : 0) + 1 };
  }

  const who = (me, origin) => ({ engine: me, task_id: origin.task_id, terminal_id: origin.terminal_id });
  const sameTerminal = (entry, me, origin) => entry.engine && entry.engine.id === me.id && String(entry.task_id) === String(origin.task_id) && entry.terminal_id === origin.terminal_id;

  // Drops what the limits do not allow, leaving tombstones: closed reports past their age, then (over the count or the size) the oldest closed ones,
  // then the oldest others. Returns the number dropped.
  function prune() {
    const at = now();
    const sizes = new Map();
    const entries = allEntries().map(entry => { sizes.set(entry.id, byteLength(entry)); return entry; });
    const drop = new Set();
    for (const entry of entries) if (isClosed(entry) && at - (Number(entry.updated_at) || 0) > LIMITS.closedMaxAgeMs) drop.add(entry.id);
    let kept = entries.filter(entry => !drop.has(entry.id));
    let total = kept.reduce((sum, entry) => sum + sizes.get(entry.id), 0);
    if (kept.length > LIMITS.reports || total > LIMITS.totalBytes) {
      const order = [...kept].sort((a, b) => {
        if (isClosed(a) !== isClosed(b)) return isClosed(a) ? -1 : 1;
        return isClosed(a) ? (Number(a.updated_at) || 0) - (Number(b.updated_at) || 0) : Date.parse(a.created_at) - Date.parse(b.created_at);
      });
      for (const entry of order) {
        if (kept.length <= LIMITS.reports && total <= LIMITS.totalBytes) break;
        drop.add(entry.id);
        kept = kept.filter(item => item.id !== entry.id);
        total -= sizes.get(entry.id);
      }
    }
    if (!drop.size) return 0;
    const tombstones = readTombstones();
    const by = engine().id;
    for (const id of drop) {
      const entry = entries.find(item => item.id === id);
      deleteRow(id);
      tombstones[id] = { updated_at: Math.max(at, (Number(entry.updated_at) || 0) + 1, tombstones[id] ? Number(tombstones[id].updated_at) + 1 : 0), updated_by: by };
    }
    writeTombstones(tombstones);
    return drop.size;
  }

  // ---- Create ----
  // origin: { task_id, terminal_id } of the terminal that reports (from its token, never from the body). Returns { report, deduplicated }.
  function create(input, origin) {
    const clean = cleanInput(input);
    if (!isObject(origin) || origin.task_id === undefined || !origin.terminal_id) throw invalid('The report must come from a T-Agent terminal');
    const me = engine();
    const at = now();
    const entries = allEntries();
    const key = [clean.kind, normalize(clean.area), normalize(clean.title)].join('\u0000');

    // The same report again, still open: count it instead of making another.
    const same = entries.filter(entry => !isClosed(entry) && [entry.kind, normalize(entry.area), normalize(entry.title)].join('\u0000') === key)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
    if (same) {
      const occurrences = [...(Array.isArray(same.occurrences) ? same.occurrences : []), { ...who(me, origin), at: iso(at) }].slice(-LIMITS.occurrences);
      const updated = stamp({ ...same, count: (Number(same.count) || 1) + 1, occurrences }, same, readTombstones()[same.id], me.id);
      writeRow(same.id, updated);
      settingChanged('agent-reports');
      return { report: updated, deduplicated: true };
    }

    const recent = entries.filter(entry => sameTerminal(entry, me, origin) && at - Date.parse(entry.created_at) < DAY_MS).length;
    if (recent >= LIMITS.perTerminalPerDay) {
      throw new AgentReportError('REPORT_TOO_MANY', `This terminal has already made ${LIMITS.perTerminalPerDay} new reports in the last 24 hours; no more now. Tell the user what you found instead`, 429);
    }

    const taken = new Set(allIds());
    let id = randomId();
    while (taken.has(id)) id = randomId();
    const entry = {
      id, ...clean,
      engine: me, t_agent_version: version(), platform: platform(),
      task_id: Number(origin.task_id), terminal_id: String(origin.terminal_id), agent: agentOf(Number(origin.task_id), String(origin.terminal_id)),
      created_at: iso(at), count: 1, occurrences: [{ ...who(me, origin), at: iso(at) }],
      status: 'open', history: [],
    };
    const stamped = stamp(entry, null, readTombstones()[id], me.id);
    if (byteLength(stamped) > LIMITS.entryBytes) throw new AgentReportError('REPORT_TOO_LARGE', `The whole report is too large (over ${LIMITS.entryBytes} bytes); shorten the longer fields`);
    writeRow(id, stamped);
    prune();
    settingChanged('agent-reports');
    return { report: stamped, deduplicated: false };
  }

  // ---- Reads ----
  function get(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    return readRow(id);
  }

  const summary = entry => ({
    id: entry.id, kind: entry.kind, status: entry.status, severity: entry.severity, count: entry.count || 1, area: entry.area || null, title: entry.title,
    engine: entry.engine || null, t_agent_version: entry.t_agent_version || null, created_at: entry.created_at, updated_at: entry.updated_at || 0,
    ...(entry.fixed_in ? { fixed_in: entry.fixed_in } : {}), ...(entry.duplicate_of ? { duplicate_of: entry.duplicate_of } : {}),
  });

  // filters: { status: 'open' | ... | 'all' (default: open and accepted), kind, area (a part of it, any case), since, mine, limit }.
  function list(filters = {}, origin = null) {
    const f = isObject(filters) ? filters : {};
    const status = f.status === undefined || f.status === null || f.status === '' ? null : String(f.status).toLowerCase();
    if (status !== null && status !== 'all' && !STATUSES.includes(status)) throw invalid(`status: must be ${STATUSES.join(', ')} or all`);
    if (f.kind !== undefined && f.kind !== null && f.kind !== '' && !KINDS.includes(f.kind)) throw invalid(`kind: must be ${KINDS.join(' or ')}`);
    const since = f.since ? parseSince(f.since, now()) : null;
    const area = f.area ? normalize(f.area) : '';
    const limit = f.limit === undefined || f.limit === null || f.limit === '' ? LIMITS.listDefault : Number(f.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw invalid('limit: must be a whole number from 1 to 1000');
    const me = engine();
    const mine = f.mine === true || f.mine === 'true' || f.mine === '1';
    if (mine && !origin) throw invalid('mine: needs a T-Agent terminal');
    const kept = allEntries().filter(entry => {
      if (status === 'all' ? false : status === null ? isClosed(entry) : entry.status !== status) return false;
      if (f.kind && entry.kind !== f.kind) return false;
      if (area && !normalize(entry.area).includes(area)) return false;
      if (since !== null && Date.parse(entry.created_at) < since) return false;
      if (mine && !sameTerminal(entry, me, origin) && !(entry.occurrences || []).some(item => item && item.engine && item.engine.id === me.id && String(item.task_id) === String(origin.task_id) && item.terminal_id === origin.terminal_id)) return false;
      return true;
    }).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || String(b.id).localeCompare(String(a.id)));
    return { reports: kept.slice(0, limit).map(summary), total: kept.length };
  }

  // ---- Update and remove ----
  // changes: { status, fixed_in, note, duplicate_of }. A fixed_in alone means "fixed"; a duplicate_of alone means "duplicate".
  function update(id, changes, origin) {
    const current = get(id);
    if (!current) throw new AgentReportError('REPORT_NOT_FOUND', `No report ${id}`, 404);
    if (!isObject(changes)) throw invalid('The changes must be an object');
    if (!isObject(origin) || !origin.terminal_id) throw invalid('The change must come from a T-Agent terminal');
    let status = changes.status === undefined || changes.status === null || changes.status === '' ? null : String(changes.status).toLowerCase();
    if (status !== null && !STATUSES.includes(status)) throw invalid(`status: must be ${STATUSES.join(', ')}`);
    let fixedIn = null;
    if (changes.fixed_in !== undefined && changes.fixed_in !== null && changes.fixed_in !== '') {
      fixedIn = String(changes.fixed_in).trim().replace(/^v/i, '');
      if (!VERSION.test(fixedIn)) throw invalid('fixed_in: must be a version such as 2.223.0');
    }
    let duplicateOf = null;
    if (changes.duplicate_of !== undefined && changes.duplicate_of !== null && changes.duplicate_of !== '') {
      duplicateOf = String(changes.duplicate_of).trim();
      if (!ID.test(duplicateOf)) throw invalid('duplicate_of: must be a report id such as r-1a2b3c4d');
      if (duplicateOf === id) throw invalid('duplicate_of: a report cannot be a duplicate of itself');
      if (!readRow(duplicateOf)) throw new AgentReportError('REPORT_NOT_FOUND', `No report ${duplicateOf} (duplicate_of)`, 404);
    }
    const note = textField(changes, 'note');
    if (status === null && fixedIn === null && duplicateOf === null && note === undefined) throw invalid('Nothing to change: give a status, --fixed-in, --duplicate-of or a note');
    if (status === null) status = duplicateOf !== null ? 'duplicate' : fixedIn !== null ? 'fixed' : current.status;
    if (fixedIn !== null && status !== 'fixed') throw invalid('fixed_in: only for a report that is fixed');
    if (duplicateOf !== null && status !== 'duplicate') throw invalid('duplicate_of: only for a report that is a duplicate');
    if (status === 'duplicate' && duplicateOf === null && !current.duplicate_of) throw invalid('duplicate_of: name the report this one repeats (--duplicate-of <id>)');

    const me = engine();
    const at = now();
    const next = { ...current, status };
    if (status === 'fixed') { if (fixedIn !== null) next.fixed_in = fixedIn; } else delete next.fixed_in;
    if (status === 'duplicate') { if (duplicateOf !== null) next.duplicate_of = duplicateOf; } else delete next.duplicate_of;
    if (note !== undefined) next.resolution_note = note;
    next.history = [...(Array.isArray(current.history) ? current.history : []), {
      by: who(me, origin), at: iso(at), from: current.status, to: status, ...(note !== undefined ? { note } : {}),
    }].slice(-LIMITS.history);
    const stamped = stamp(next, current, readTombstones()[id], me.id);
    // The history is the one list that grows by the reader's hand: keep the newest steps when the entry gets too big.
    while (byteLength(stamped) > LIMITS.entryBytes && stamped.history.length > 1) stamped.history.shift();
    if (byteLength(stamped) > LIMITS.entryBytes) throw new AgentReportError('REPORT_TOO_LARGE', `The whole report is too large (over ${LIMITS.entryBytes} bytes); shorten the note`);
    writeRow(id, stamped);
    settingChanged('agent-reports');
    return stamped;
  }

  function remove(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw invalid('A report id such as r-1a2b3c4d is required');
    const current = readRow(id);
    if (!current) throw new AgentReportError('REPORT_NOT_FOUND', `No report ${id}`, 404);
    const tombstones = readTombstones();
    const floor = Math.max(Number(current.updated_at) || 0, tombstones[id] ? Number(tombstones[id].updated_at) || 0 : 0);
    deleteRow(id);
    tombstones[id] = { updated_at: Math.max(now(), floor + 1), updated_by: engine().id };
    writeTombstones(tombstones);
    settingChanged('agent-reports');
    return { removed: true, id };
  }

  // ---- Settings sync adapters (registry group 'agent-reports', scope 'shared', not core) ----
  // The whole set: every report and the tombstones. The sync hashes this value; the merge per report happens on import.
  function exportForSync() {
    prune();
    const reports = {};
    for (const entry of allEntries()) reports[entry.id] = entry;
    const cutoff = now() - LIMITS.tombstoneMaxAgeMs;
    const stored = readTombstones();
    const tombstones = {};
    let pruned = false;
    for (const [id, meta] of Object.entries(stored)) {
      const at = Number(meta && meta.updated_at) || 0;
      if (reports[id] || at < cutoff) { pruned = true; continue; } // a live report shadows a tombstone; an old tombstone is dropped
      tombstones[id] = { updated_at: at, updated_by: meta.updated_by || null };
    }
    if (pruned) writeTombstones(tombstones);
    if (!Object.keys(reports).length && !Object.keys(tombstones).length) return null;
    return { reports, tombstones };
  }

  // A report from a peer is kept only when it is plausible and holds no secret (a peer that leaked one is dropped, not stored).
  function acceptable(id, entry) {
    if (!ID.test(id) || !isObject(entry) || entry.id !== id) return false;
    if (!KINDS.includes(entry.kind) || !STATUSES.includes(entry.status) || typeof entry.title !== 'string' || typeof entry.body !== 'string') return false;
    if (byteLength(entry) > LIMITS.entryBytes) return false;
    for (const name of ['title', 'body', 'expected', 'steps', 'command', 'error', 'area', 'resolution_note']) {
      if (typeof entry[name] === 'string' && residualSecretPath(scanText(entry[name])) !== null && !isRedacted(scanText(entry[name]))) return false;
    }
    return true;
  }

  // Applies a peer's set: per id, the newer of (local report, local tombstone, incoming report, incoming tombstone) wins. Never calls settingChanged
  // (the sync forwards applied values itself). Returns true when anything changed.
  function importFromSync(value) {
    if (value === null || value === undefined) return false; // a peer that never had the feature: nothing to do
    if (!isObject(value)) throw new AgentReportError('INVALID_REPORT', 'The synced value must be an object');
    const incomingReports = isObject(value.reports) ? value.reports : {};
    const incomingTombs = isObject(value.tombstones) ? value.tombstones : {};
    const tombstones = readTombstones();
    let changed = false;
    const local = id => {
      const entry = readRow(id);
      if (entry) return entry;
      return tombstones[id] || { updated_at: 0, updated_by: '' };
    };
    for (const [id, incoming] of Object.entries(incomingReports)) {
      if (!acceptable(id, incoming)) continue;
      if (newer(incoming, local(id))) {
        writeRow(id, incoming);
        if (tombstones[id]) delete tombstones[id];
        changed = true;
      }
    }
    for (const [id, meta] of Object.entries(incomingTombs)) {
      if (!ID.test(id) || !isObject(meta)) continue;
      if (newer(meta, local(id))) {
        deleteRow(id);
        tombstones[id] = { updated_at: Number(meta.updated_at) || 0, updated_by: meta.updated_by || null };
        changed = true;
      }
    }
    if (changed) writeTombstones(tombstones);
    if (prune()) changed = true;
    return changed;
  }

  // After an import: whether this store holds a report or a removal that the peer's value lacks or has older. The sync then makes the merge a new
  // version of its own, so the peer (and the engines behind it) get what only this store has, without waiting for the next local change.
  function aheadOfSync(value) {
    if (!isObject(value)) return false;
    const reports = isObject(value.reports) ? value.reports : {};
    const tombs = isObject(value.tombstones) ? value.tombstones : {};
    for (const entry of allEntries()) {
      const theirs = reports[entry.id];
      if (!theirs ? !(tombs[entry.id] && newer(tombs[entry.id], entry)) : newer(entry, theirs)) return true;
    }
    const cutoff = now() - LIMITS.tombstoneMaxAgeMs;
    for (const [id, meta] of Object.entries(readTombstones())) {
      if ((Number(meta && meta.updated_at) || 0) < cutoff || readRow(id)) continue;
      const theirs = tombs[id] || reports[id];
      if (!theirs || newer(meta, theirs)) return true;
    }
    return false;
  }

  return { create, get, list, update, remove, exportForSync, importFromSync, aheadOfSync, prune, LIMITS };
}

let shared = null;
function getAgentReports() {
  if (!shared) shared = createAgentReports();
  return shared;
}

// A service bound to a given db (for settings-sync, which passes its own db). Cached per db so repeated calls reuse one service.
const byDb = new WeakMap();
function reportsFor(db) {
  if (!db) return getAgentReports();
  let service = byDb.get(db);
  if (!service) { service = createAgentReports({ db }); byDb.set(db, service); }
  return service;
}

// The settings-sync registry adapters (`module().exportForSync(deps, owner)` / `importFromSync(deps, owner, value)`).
const exportForSync = (deps, owner) => reportsFor(deps && deps.db).exportForSync(owner);
const importFromSync = (deps, owner, value) => reportsFor(deps && deps.db).importFromSync(value);
const aheadOfSync = (deps, owner, value) => reportsFor(deps && deps.db).aheadOfSync(value);

module.exports = {
  createAgentReports, getAgentReports, reportsFor, exportForSync, importFromSync, aheadOfSync, AgentReportError, LIMITS, KINDS, SEVERITIES, STATUSES, OPEN_STATUSES,
  ROW_PREFIX, TOMBSTONES_KEY, normalize, parseSince,
};
