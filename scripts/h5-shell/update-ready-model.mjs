// The rules of the notice "T-Agent {version} is ready" (update-ready.mjs; "Updates are prepared in the background" in
// docs/design/update-check-and-versions.md). Pure, so they are tested alone (test/update-ready-model.test.js).
export const NOTICE_KEY = 'update-ready';
// The shared page state: the versions answered with "Later" ({ v: { <version>: ms } }, merged per version by services/page-state-merge.js).
// What applying a prepared version costs, the one wording of the notice and of the Update dialog.
export const RESTART_COST = 'Sessions restart: agent conversations resume, but running commands and terminal history are lost.';
export const KEEPS_RUNNING = 'Running sessions keep running.';
export const LATER_KEY = 'update-later';

const parts = version => String(version || '').split(/[.+-]/).slice(0, 3).map(Number);
export function compareVersions(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let index = 0; index < 3; index += 1) if ((x[index] || 0) !== (y[index] || 0)) return (x[index] || 0) > (y[index] || 0) ? 1 : -1;
  return 0;
}
// "Later" covers that version and every older one, so only a newer version shows the notice again.
export const isLater = (kept, version) => Object.keys((kept && kept.v) || {}).some(name => compareVersions(name, version) >= 0);
export const withLater = (kept, version, now) => ({ v: { ...((kept && kept.v) || {}), [version]: now } });

// The prepared version to tell about, or null. `status` is update-status; `page`: { dialogOpen, updatedNotice, kept, known } (`known`: the shared page
// state was read, so an answer given on another device is known).
export function readyToTell(status, page) {
  const prepared = status && status.prepared;
  if (!prepared || !prepared.version || !status.is_update_admin) return null;
  if (status.status === 'updating' || status.status === 'blocked' || (status.update_when_idle && status.update_when_idle.requested)) return null;
  // It needs no restart, so the engine installs it by itself: nothing to ask. A failure shows as the red dot and in the Update dialog.
  if (prepared.restart_required === false) return null;
  if (page.dialogOpen || page.updatedNotice === 'pending' || !page.known || isLater(page.kept, prepared.version)) return null;
  return prepared;
}
