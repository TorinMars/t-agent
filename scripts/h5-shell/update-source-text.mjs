import { keep } from './keep.mjs';
// What the page says about where an engine gets its updates ("Updates from the main engine" in docs/design/update-check-and-versions.md). Used by the
// Update dialog, the rows of the linked engines and Settings. `tf` is tfill of common.jsx; `name` is the main engine's name.
const ERRORS = {
  UPDATE_MAIN_NOT_LINKED: 'This engine gets updates from {1}, but has no link to it. Link them, or choose GitHub in Settings.',
  UPDATE_MAIN_UNREACHABLE: 'Updates come from {1}, which cannot be reached now.',
  UPDATE_MAIN_UNAUTHORIZED: 'Updates come from {1}, which no longer accepts this engine’s link.',
  UPDATE_MAIN_BUSY: '{1} is busy sending updates. Try again in a minute.',
  UPDATE_MAIN_MOVED: '{1} changed its version while this engine was fetching it. Try again.',
  UPDATE_MAIN_OTHER_BRANCH: '{1} is on another Git branch, so it gives no updates now.',
  UPDATE_MAIN_VERSION_MISMATCH: 'The code from {1} does not hold the announced version. Nothing was changed.',
  UPDATE_MAIN_TIP_MISMATCH: 'The code from {1} is not the announced commit. Nothing was changed.',
  UPDATE_MAIN_BUNDLE_INVALID: 'The code from {1} could not be verified. Nothing was changed.',
  UPDATE_MAIN_ARCHIVE_CHECKSUM: 'The package from {1} does not match its checksum. Nothing was changed.',
  UPDATE_MAIN_TOO_LARGE: 'The download from {1} is too large. Nothing was changed.',
  UPDATE_MAIN_FAILED: '{1} could not give the update. See the log of that engine.',
};

// The text of an error code of an update from the main engine, or null for any other code.
export function mainErrorText(code, name, tf) {
  if (!/^UPDATE_MAIN_/.test(String(code || ''))) return null;
  return tf(ERRORS[code] || ERRORS.UPDATE_MAIN_FAILED, keep(name) || tf('The main engine'));
}

// The line under the versions of an update status, or '' when there is nothing to add.
export function sourceNote(status, tf) {
  if (!status) return '';
  if (status.source === 'main') {
    if (status.source_note === 'GITHUB_UNREADABLE') return tf('GitHub could not be read, so this engine uses {1}.', keep(status.source_engine));
    if (status.status === 'local_newer') return tf('{1} has not updated yet. A new version appears here after it has.', keep(status.source_engine));
    if (status.status === 'current') return tf('A new version appears here after {1} has it.', keep(status.source_engine));
    return '';
  }
  if (status.source_note === 'MAIN_CANNOT_SERVE') return tf('{1} cannot give updates yet (an older version, or not a Git install), so this engine uses GitHub.', keep(status.source_engine));
  return '';
}

// Whether version `a` is higher than `b` (release numbers only, as VERSION.json has them).
function higher(a, b) {
  const left = String(a || '').split(/[.+-]/);
  const right = String(b || '').split(/[.+-]/);
  for (let index = 0; index < 3; index += 1) {
    const difference = (Number(left[index]) || 0) - (Number(right[index]) || 0);
    if (difference) return difference > 0;
  }
  return false;
}
// The phases of a row of the Engines list in which `target` is a version that engine has not installed yet. Not `done` (it has it), not
// `checking` or `check_failed` (it is not known or not reachable).
const NOT_INSTALLED = new Set(['ready', 'asking', 'starting', 'accepted', 'updating', 'waiting', 'failed', 'timeout', 'unavailable']);

// The main engine's own row of the Engines list (`rows`, with `instance_id`), or null.
export function mainRowOf(status, rows) {
  if (!status || status.source !== 'main' || !status.source_engine_id) return null;
  return (rows || []).find(row => row.instance_id === status.source_engine_id) || null;
}

// { name, version } when this engine has all the main engine gives now, but the main engine itself has a newer version still to install: this engine
// can take it only after that. null in every other case (then the usual texts stay).
export function mainAhead(status, rows) {
  if (!status || (status.status !== 'current' && status.status !== 'local_newer')) return null;
  const row = mainRowOf(status, rows);
  if (!row || !NOT_INSTALLED.has(row.phase) || !row.target) return null;
  if (!higher(row.target, row.current) || !higher(row.target, status.local_version) || !higher(row.target, status.remote_version)) return null;
  return { name: status.source_engine || row.name, version: row.target };
}

// Why "Update all" would not update an engine with an update at once: `update_when_idle.blocked_by` of its status ([{ code, count }]). The first
// reason is the one said (the next one appears when it clears); '' when nothing is in the way or the engine does not say.
export function blockedText(blocked, tf) {
  const first = Array.isArray(blocked) ? blocked[0] : null;
  if (!first) return '';
  if (first.code === 'terminal_running') {
    const count = Math.max(1, Number(first.count) || 1);
    return count === 1 ? tf('Update all waits for 1 terminal to be idle') : tf('Update all waits for {1} terminals to be idle', count);
  }
  if (first.code === 'terminal_program') return tf('Update all waits for an open program such as vim or ssh to close');
  if (first.code === 'recent_input') return tf('Update all waits until typing has stopped');
  return '';
}
