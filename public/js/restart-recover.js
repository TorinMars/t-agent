// The decisions of two behaviours of the page, kept pure so they can be tested without a browser (public/js/h5.js uses them through `TARestart`):
//
// - Recovery after a service restart: the page polls the service while a terminal is disconnected and reconnects at once when it answers
//   ("Recovery after a service restart" in docs/design/terminals.md). The polling schedule, which sessions to reconnect and what a new `boot_id` means.
// - Which session the page opens at start: the first of the shared Recent list that still exists, else the one this window showed last
//   ("Which session opens at start" in docs/design/shared-page-state.md), and the one switch the page makes when the server's list differs.
const TARestart = (() => {
  // ---- Polling schedule ----
  const FAST_MS = 2000; // every 2 s for the first minute
  const SLOW_MS = 5000; // then every 5 s
  const FAST_WINDOW_MS = 60 * 1000;
  const GIVE_UP_MS = 10 * 60 * 1000; // then the banner's "Reconnect now" is all that is left
  // A terminal that was closed with 1000 / 1008 ("terminal exited", also what a service shutdown sends) is watched for this long only: after that it
  // ended by itself (a shell that exited), and the page does not poll for it.
  const EXIT_WATCH_MS = 2 * 60 * 1000;

  // The wait before the next poll after `elapsedMs` of polling, or null when polling has run its time.
  function pollDelay(elapsedMs) {
    if (!(elapsedMs >= 0)) return FAST_MS;
    if (elapsedMs >= GIVE_UP_MS) return null;
    return elapsedMs < FAST_WINDOW_MS ? FAST_MS : SLOW_MS;
  }

  // ---- Boot ids ----
  // The service restarted when two ids are known and differ (a missing id says nothing: an older engine sends none).
  const bootChanged = (seen, now) => typeof seen === 'string' && seen !== '' && typeof now === 'string' && now !== '' && seen !== now;

  // ---- Sessions to reconnect ----
  // `sessions`: [{ key, sourceKey, connected, disposed, shown, closedBy, closedAt }]. `closedBy`: 'lost' (a socket that dropped), 'exit' (close code
  // 1000 / 1008), 'owner' (4009 / 4010: another device holds it, only the person decides), 'archived' (its task is archived), or nothing (never connected).
  // A session that is ended by the person is disposed by the page and is not in the list.
  function watched(session, now) {
    if (!session || session.disposed || session.connected) return false;
    if (session.closedBy === 'owner' || session.closedBy === 'archived') return false;
    if (session.closedBy === 'exit') return now - (Number(session.closedAt) || 0) < EXIT_WATCH_MS;
    return true;
  }
  // The engines that have a session worth polling for.
  function engines(sessions, now = Date.now()) {
    return [...new Set((Array.isArray(sessions) ? sessions : []).filter(session => watched(session, now)).map(session => session.sourceKey))];
  }
  // The keys of the sessions of `sourceKey` to reconnect now that it answers, the shown one first. A session closed with 1000 / 1008 comes back only when
  // the service restarted (`restarted`): otherwise its shell ended by itself or was closed elsewhere.
  function toReconnect(sessions, sourceKey, { restarted = false } = {}) {
    const list = (Array.isArray(sessions) ? sessions : []).filter(session => session.sourceKey === sourceKey && !session.disposed && !session.connected
      && session.closedBy !== 'owner' && session.closedBy !== 'archived' && (session.closedBy !== 'exit' || restarted));
    return [...list.filter(session => session.shown), ...list.filter(session => !session.shown)].map(session => session.key);
  }

  // ---- Which session opens at start ----
  // A recent entry is { sourceKey, taskId, terminalId } (the page's form of the shared list, most recently looked at first).
  const entryKey = entry => (entry ? `${entry.sourceKey}|${entry.taskId}|${entry.terminalId}` : null);
  // The session to open: the first of `recent` that `usable` accepts, else the first of `own` (what this window showed last) that it accepts, else null.
  // `usable(entry)`: its engine can be reached and the task is there (the terminal itself is checked when the task's list is read).
  function chooseStart({ recent = [], own = [], usable = () => true } = {}) {
    for (const entry of Array.isArray(recent) ? recent : []) if (entry && usable(entry)) return { entry, via: 'recent' };
    for (const entry of Array.isArray(own) ? own : []) if (entry && usable(entry)) return { entry, via: 'own' };
    return null;
  }
  // Whether this start applies the rule: not for a deep link (`?openTerminal=`, `?openChat=`), a pane of the multi-column view and a page opened in
  // the columns view (they keep their own target).
  const startsFromRecent = ({ deepLink = false, pane = false, columns = false } = {}) => !deepLink && !pane && !columns;

  // The one switch after the server's list answers. The page opened what its cached copy of the list said; when the server's first usable entry
  // is another session it switches, once, only while the person has done nothing (no key, no tap, no typed draft) and the page is still new.
  const SWITCH_WINDOW_MS = 6000;
  function shouldSwitch({ openedKey = null, wantedKey = null, interacted = false, sinceStartMs = 0, switched = false, windowMs = SWITCH_WINDOW_MS } = {}) {
    if (switched || interacted || !wantedKey) return false;
    if (!(sinceStartMs >= 0) || sinceStartMs > windowMs) return false;
    return wantedKey !== openedKey;
  }

  return { FAST_MS, SLOW_MS, FAST_WINDOW_MS, GIVE_UP_MS, EXIT_WATCH_MS, SWITCH_WINDOW_MS, pollDelay, bootChanged, watched, engines, toReconnect, entryKey, chooseStart, startsFromRecent, shouldSwitch };
})();
if (typeof module !== 'undefined') module.exports = TARestart;
