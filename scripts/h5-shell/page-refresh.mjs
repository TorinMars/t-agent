// A release that needs no restart installs itself (services/update-manager.js), so the page that is open is then older than what the server serves. This
// decides what the page does about it ("A page older than the install" in docs/design/update-check-and-versions.md): one notice with Refresh and Later,
// one reload by itself when the person comes back to the page and is not busy, and a way out when a chunk of the old build cannot be loaded. It is part
// of the first-screen bundle: it must work when the old chunks are gone. No DOM of its own; Update.jsx wires it.
import { compareVersions } from './update-ready-model.mjs';

// How long the page was hidden before coming back counts as opening it again.
export const AWAY_MS = 60_000;

// The installed version, when it is newer than the one the page was loaded with and reloading is all it takes; else null. While an update runs, is
// blocked or waits for a restart, the new page files could belong to a server that is not running yet.
export function newerInstalled(loaded, status) {
  if (!loaded || !status || !status.local_version) return null;
  if (status.restart_pending || ['updating', 'blocked', 'restart_pending'].includes(status.status)) return null;
  return compareVersions(status.local_version, loaded) > 0 ? status.local_version : null;
}

// busy(): the person has something a reload would take away; claim(key): true once per key and tab; reload(); show(version): the notice.
export function createPageRefresh({ busy, claim, reload, show, now = () => Date.now() }) {
  let loaded = null; // the version of the first answer: what this page was loaded with
  let newer = null;
  let told = null; // the version the notice was shown for: "Later" or not, it is not shown again by itself
  let hiddenAt = null;
  let reloading = false;
  const tell = (version, again = false) => {
    if (reloading || (told === version && !again)) return;
    told = version;
    show(version);
  };
  const reloadOnce = () => {
    if (reloading || !newer || busy() || !claim(`version:${newer}`)) return false;
    reloading = true;
    reload();
    return true;
  };
  return {
    // Every status read. `quiet`: another reload is on its way (the restart "Update all" asked for, the Update dialog following an update).
    observe(status, { quiet = false } = {}) {
      if (!status || !status.local_version) return;
      if (!loaded) { loaded = status.local_version; return; }
      newer = newerInstalled(loaded, status);
      if (newer && !quiet) tell(newer);
    },
    hidden() { if (hiddenAt === null) hiddenAt = now(); },
    // The page is visible again: true when it was away long enough to count as opened again.
    returned() {
      const since = hiddenAt;
      hiddenAt = null;
      return since !== null && now() - since >= AWAY_MS;
    },
    reloadOnce,
    // A part of the page could not be loaded, after a fresh status was observed. True when a newer version explains it (it reloads, or says so).
    partFailed() {
      if (!newer) return false;
      if (!reloadOnce()) tell(newer, true);
      return true;
    },
  };
}
