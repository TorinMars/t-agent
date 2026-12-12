// "Not opened in 30 days" ("Usage decides" and "Built in step 11" in docs/design/apps-built-steps-6-11.md; AllApps.jsx, AppPage.jsx): which apps the page marks and suggests to turn off.
// Pure: no React and no requests. The input is the rows of `appRows` (command-index.mjs) and the answer of `GET /api/usage-time/summary?range=30d`.
//
// An app is marked only when all of these hold, so a mark is never a guess:
//   - it is an app (never a core entry), it is on, and it can be turned off;
//   - it has a screen of the page and a usage surface, so opening it is recorded (Browser extension has no screen; the four Android-only apps have no surface);
//   - recording is on now and has been going for at least 30 days: the oldest row of the usage data is 30 days older than the answer (`data.first_at`, `until`), so the
//     30 days are covered by the recording and zero seconds mean "not opened", not "not measured";
//   - the answer names the app's surface and its page seconds in the 30 days are 0.
// Nothing is turned off by itself: the mark comes with a suggestion and the person turns the app off (with Undo).
import { appById } from './apps-registry.mjs';

export const STALE_DAYS = 30;
export const STALE_MS = STALE_DAYS * 24 * 60 * 60 * 1000;
export const STALE_MARK = 'Not opened in 30 days';
export const STALE_HINT = 'You have not opened this app in 30 days. You can turn it off. Its data stays, and you can turn it on again at any time.';

// Whether the 30 days of `summary` were recorded: recording is on and the usage data is at least 30 days old (no data, an older engine without `data`, or a recording that
// started later: false). The server's own clock (`until`) decides when it is there, else `now`.
export function recordedLong(summary, now = Date.now()) {
  if (!summary || typeof summary !== 'object' || summary.enabled === false) return false;
  const first = summary.data && summary.data.first_at;
  if (!Number.isFinite(first)) return false;
  const at = Number.isFinite(summary.until) ? summary.until : now;
  return first <= at - STALE_MS;
}

// Whether `row` (a row of `appRows`) is marked.
export function isStale(row, summary, now = Date.now()) {
  if (!row || !row.on || !row.canDisable) return false;
  const entry = appById(row.id);
  if (!entry || entry.kind !== 'app' || !entry.surface || entry.screen === 'none' || entry.screen === 'native') return false;
  if (!recordedLong(summary, now)) return false;
  const seconds = summary.surfaces && summary.surfaces[entry.surface];
  return typeof seconds === 'number' && seconds === 0;
}

// The ids of the marked rows (a Set), for the grid of All apps.
export function staleIds(rows, summary, now = Date.now()) {
  return new Set((Array.isArray(rows) ? rows : []).filter(row => isStale(row, summary, now)).map(row => row.id));
}
