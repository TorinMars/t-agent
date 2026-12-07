// The run records of a T-Attention task with a schedule or a then-action ("Run records" in docs/design/page-attention.md): the requests (the one
// place that knows the routes of the runs API), the time, duration and outcome texts, the colour of an outcome and the merging of pages. Pure logic,
// no DOM and no React; the requests take the page's request function (`api` of common.jsx) as their first argument, so the tests give their own
// (test/h5-attention-runs.test.js). Only AttentionRuns.jsx (the T-Attention chunk) imports it.
import { scheduleOf, thenOf } from './attention-model.mjs';

// An engine lists this capability in `/v1/info` when it keeps run records; a page shows the Runs section only for an engine that lists it.
export const RUNS_CAPABILITY = 'attention:runs';
export const PAGE_SIZE = 20;

// Whether an engine keeps run records: this machine always (the page and its engine are one version; an engine that still answers 501 hides the
// section anyway), another engine when the capabilities read from its `/info` (`sources` of h5.js) list it; null while that is not known (a read copy
// of an engine that is not linked here): the request is tried and its answer decides.
export function runsOn(sources, engine) {
  if (engine === 'local') return true;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === engine);
  if (!source || !Array.isArray(source.capabilities)) return null;
  return source.capabilities.includes(RUNS_CAPABILITY);
}

// A task that can have runs: it has a schedule, or a then-action other than a reminder (a prompt or a script, which run now can start).
export const hasRuns = item => Boolean(item) && (Boolean(scheduleOf(item)) || thenOf(item).kind !== 'remind');

// The fields of the item whose change means a run started or ended: the list is read again when they change while the view is open.
export const refreshKey = item => (item ? [item.last_fired_at, item.schedule_state, item.status, item.last_exit].map(value => (value == null ? '' : String(value))).join('|') : '');

// ── Requests (on the item's own engine: `base` is `baseOf(engine)` of attention-feed.mjs, so a linked engine goes through the remote proxy) ──
export const runsUrl = (base, id, { before = null, limit = PAGE_SIZE, failed = false } = {}) => {
  const query = [`limit=${encodeURIComponent(limit)}`];
  if (before != null && before !== '') query.push(`before=${encodeURIComponent(before)}`);
  if (failed) query.push('outcome=failed'); // the failed and the stopped runs only
  return `${base}/${encodeURIComponent(id)}/runs?${query.join('&')}`;
};
export const logUrl = (base, id, runId) => `${base}/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/log`;

const OUTCOME_VALUES = new Set(['running', 'ok', 'failed', 'stopped', 'skipped', 'busy']);
const KIND_VALUES = new Set(['remind', 'prompt', 'script']);
const numberOr = value => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
// One record as the page uses it: the fields of the contract, with anything unknown made safe.
export function normalizeRun(raw) {
  if (!raw || typeof raw !== 'object' || raw.id == null) return null;
  return {
    id: raw.id,
    kind: KIND_VALUES.has(raw.kind) ? raw.kind : 'remind',
    trigger: raw.trigger === 'manual' ? 'manual' : 'schedule',
    started_at: typeof raw.started_at === 'string' ? raw.started_at : null,
    finished_at: typeof raw.finished_at === 'string' ? raw.finished_at : null,
    outcome: OUTCOME_VALUES.has(raw.outcome) ? raw.outcome : 'failed',
    exit_code: numberOr(raw.exit_code),
    duration_ms: numberOr(raw.duration_ms),
    summary: raw.summary == null ? '' : String(raw.summary),
    terminal_id: raw.terminal_id == null ? null : String(raw.terminal_id),
    run_id: raw.run_id == null ? null : String(raw.run_id), // a run in the background: no terminal, its log is read while it runs
    has_log: Boolean(raw.has_log),
    log_truncated: Boolean(raw.log_truncated),
    log_removed: Boolean(raw.log_removed), // the record is kept, its log was removed by the retention rule
    log_live: raw.kind === 'script' && raw.outcome === 'running' && raw.run_id != null, // the log so far can be read
  };
}
// A page of the answer: { runs (normalized, newest first), hasMore }.
export function readPage(data) {
  const runs = (data && Array.isArray(data.runs) ? data.runs : []).map(normalizeRun).filter(Boolean);
  return { runs: sortRuns(runs), hasMore: Boolean(data && data.has_more) };
}
// GET <base>/:id/runs: the newest page, or the page before the run `before`.
export async function fetchRuns(request, base, id, { before = null, limit = PAGE_SIZE, failed = false } = {}) {
  return readPage(await request('GET', runsUrl(base, id, { before, limit, failed })));
}
// GET <base>/:id/runs/:runId/log -> { log, truncated, bytes, running } (`running`: the run is still open, this is the log so far).
export async function fetchLog(request, base, id, runId) {
  const data = await request('GET', logUrl(base, id, runId));
  return { log: data && typeof data.log === 'string' ? data.log : '', truncated: Boolean(data && data.truncated), bytes: numberOr(data && data.bytes), running: Boolean(data && data.running) };
}
// "View log" of a row in the list of tasks opens the task with the log of its newest run open: the request is kept here until the Runs section of that
// task has read its list (`takeWantedLog` consumes it once).
let wanted = null;
export const wantLog = key => { wanted = key; };
export const takeWantedLog = key => { if (wanted !== null && wanted === key) { wanted = null; return true; } return false; };
// The records that can show a log: a script run that has one, or one that runs in the background right now (its log so far).
export const showsLog = run => Boolean(run) && run.kind === 'script' && (run.has_log || run.log_live);

// What a failed request means for the section: 'offline' (409 ATTENTION_OWNER_OFFLINE: the owner engine is not reachable), 'unsupported' (501
// ATTENTION_RUNS_UNSUPPORTED, or a 404 of the list: an older engine without the route; the section is hidden), 'gone' (404 RUN_NOT_FOUND or
// LOG_NOT_FOUND of a log), else 'error'.
export function failureOf(error, { log = false } = {}) {
  const status = error && error.status;
  const code = error && error.data && error.data.error;
  if (status === 409 && code === 'ATTENTION_OWNER_OFFLINE') return 'offline';
  if (status === 501 || code === 'ATTENTION_RUNS_UNSUPPORTED' || code === 'ATTENTION_SCHEDULE_UNSUPPORTED') return 'unsupported';
  if (status === 404) return log ? 'gone' : 'unsupported';
  return 'error';
}

// ── Pages ──
const compareIds = (a, b) => {
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return y - x;
  return String(b).localeCompare(String(a));
};
const timeOf = run => { const at = Date.parse(run.started_at || ''); return Number.isFinite(at) ? at : -Infinity; };
// Newest first: by start, then by id (a later id first).
export const sortRuns = runs => [...runs].sort((a, b) => (timeOf(b) - timeOf(a)) || compareIds(a.id, b.id));
// The list after a page came: a record of the page replaces the one with its id (a run that ended since), the others stay, newest first.
export function mergeRuns(current, incoming) {
  const byId = new Map((current || []).map(run => [String(run.id), run]));
  for (const run of incoming || []) byId.set(String(run.id), run);
  return sortRuns([...byId.values()]);
}
// Whether more records are left after the newest page was read again: with only that page loaded its answer decides; with older pages loaded too,
// what was known stays.
export const moreAfterRefresh = (loaded, page, before) => (loaded <= page.runs.length ? page.hasMore : before);
// The id to ask for the page before (the oldest record shown).
export const oldestId = runs => (runs && runs.length ? runs[runs.length - 1].id : null);

// ── Texts (English; the Chinese is in public/js/i18n-zh-ui.js, templates for the numbers) ──
const pad = n => String(n).padStart(2, '0');
// The local time of a run: "MM-DD HH:mm" ('' when there is none).
export function runTime(value) {
  const at = Date.parse(value || '');
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
// "<1 s", "12 s", "3 min 4 s", "5 min", "1 h 5 min", "2 h"; '' for none.
export function durationText(ms) {
  const value = Number(ms);
  if (ms == null || ms === '' || !Number.isFinite(value) || value < 0) return '';
  if (value < 1000) return '<1 s';
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}
export const KIND_LABELS = { remind: 'Reminder', prompt: 'Prompt', script: 'Script' };
// The dot of an outcome (theme colours): green ok, red failed, amber busy or skipped, grey stopped; a running one has a small spinner instead.
export const OUTCOME_COLORS = { ok: 'success.main', failed: 'error.main', busy: 'warning.main', skipped: 'warning.main', stopped: 'text.disabled', running: 'primary.main' };
export const outcomeColor = outcome => OUTCOME_COLORS[outcome] || 'text.disabled';
// The outcome in words: a script by its exit code, a prompt "Sent" or "Session busy", a reminder "Reminded".
export function outcomeText(run) {
  if (!run) return '';
  switch (run.outcome) {
    case 'running': return 'Running';
    case 'ok': return run.kind === 'script' ? `Exit ${run.exit_code == null ? 0 : run.exit_code}` : run.kind === 'prompt' ? 'Sent' : 'Reminded';
    case 'failed': return run.kind === 'script' && run.exit_code != null ? `Exit ${run.exit_code}` : 'Failed';
    case 'stopped': return 'Stopped';
    case 'skipped': return 'Skipped';
    case 'busy': return 'Session busy';
    default: return '';
  }
}
// The file name of a downloaded log: "<title>-run-<id>.log", the title cut to letters, digits and dashes of any language.
export function logFileName(title, runId) {
  const name = String(title || '').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'task';
  return `${name}-run-${String(runId).replace(/[^\w.-]+/g, '_')}.log`;
}
