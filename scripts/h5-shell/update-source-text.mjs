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
  return tf(ERRORS[code] || ERRORS.UPDATE_MAIN_FAILED, name || tf('The main engine'));
}

// The line under the versions of an update status, or '' when there is nothing to add.
export function sourceNote(status, tf) {
  if (!status) return '';
  if (status.source === 'main') {
    if (status.status === 'local_newer') return tf('{1} has not updated yet. A new version appears here after it has.', status.source_engine);
    if (status.status === 'current') return tf('A new version appears here after {1} has it.', status.source_engine);
    return '';
  }
  if (status.source_note === 'MAIN_CANNOT_SERVE') return tf('{1} cannot give updates yet (an older version, or not a Git install), so this engine uses GitHub.', status.source_engine);
  return '';
}
