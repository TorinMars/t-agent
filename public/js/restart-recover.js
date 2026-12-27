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

  // ---- What a restart interrupted ("Telling the person" in docs/design/terminals.md) ----
  // `report` is `restart_report` of GET /api/system/version and GET /v1/info: { boot_id, at, enabled, done, interrupted, continued, waiting }, left out when no session was
  // interrupted. The notice comes once per boot id and device, when the server has typed or given up every continue (`done`), and only while the report is recent
  // (a page that is opened days later does not announce an old restart).
  const REPORT_POLL_MS = 5000;
  const REPORT_POLL_TRIES = 48;               // 4 minutes: the server gives an agent 3 minutes to become ready
  const REPORT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const REPORT_TITLE = 'Service restarted';
  // 'none' (nothing to say), 'wait' (the server has not finished: ask again) or 'show'. `noticed`: the boot id this device told the person about last.
  function reportState(report, noticed, now = Date.now()) {
    if (!report || typeof report !== 'object' || typeof report.boot_id !== 'string' || !report.boot_id || !(report.interrupted > 0)) return 'none';
    if (report.boot_id === noticed || !(now - Number(report.at) < REPORT_MAX_AGE_MS)) return 'none';
    return report.done ? 'show' : 'wait';
  }
  // The sentences of the notice, in English (the page translates each whole sentence). With `need` (the names of the sessions that need the person, from the
  // list of interrupted sessions): that they need the person, by name, and how many continued by themselves. Without names (nothing needs the person, or an
  // engine that cannot say): what was interrupted, how many continued, how many wait. With the switch off (`enabled` false) only the first of those.
  const NAMES_IN_NOTICE = 3;
  function reportSentences(report, need = [], stopped = []) {
    const n = Number(report.interrupted) || 0;
    const m = Number(report.continued) || 0;
    const k = Number(report.waiting) || 0;
    if (need.length) {
      const shown = need.slice(0, NAMES_IN_NOTICE).join(', ');
      const more = need.length - NAMES_IN_NOTICE;
      const named = more > 0 ? `${need.length} sessions need you: ${shown} and ${more} more.`
        : need.length === 1 ? `1 session needs you: ${shown}.` : `${need.length} sessions need you: ${shown}.`;
      const out = ['The service restarted.', named];
      if (m > 0) out.push(m === 1 ? '1 continued by itself.' : `${m} continued by themselves.`);
      return [...out, ...stoppedSentence(stopped)];
    }
    const out = [n === 1 ? 'The service restarted and interrupted 1 session.' : `The service restarted and interrupted ${n} sessions.`];
    if (report.enabled === false) return out;
    if (m > 0) out.push(m === 1 ? '1 continued by itself.' : `${m} continued by themselves.`);
    if (k > 0) out.push(k === 1 ? '1 is waiting for you.' : `${k} are waiting for you.`);
    return [...out, ...stoppedSentence(stopped)];
  }
  // The sessions whose sub-agents the restart stopped (`stopped`, their names): they do not come back by themselves, also when the session itself went on.
  const stoppedSentence = names => (!names.length ? [] : [names.length > NAMES_IN_NOTICE
    ? `Sub-agents were running in ${names.slice(0, NAMES_IN_NOTICE).join(', ')} and ${names.length - NAMES_IN_NOTICE} more.`
    : `Sub-agents were running in ${names.join(', ')}.`]);
  const stoppedNames = detail => openRows(detail).filter(row => row.subagents && !NEEDS_PERSON.includes(row.outcome)).map(shortName); // the others are named already

  // ---- The list "Interrupted by the restart" ("The list and the reminder" in docs/design/terminals.md) ----
  // `detail` of GET /api/restart-continue/report (a linked engine's through its proxy): { boot_id, done, sessions: [{ task_id, task_title, terminal_id, title,
  // kind, outcome, reason, at, subagents, settled }] }.
  const NEEDS_PERSON = ['waiting', 'not_continued', 'off'];
  const CAN_CONTINUE = ['not_continued', 'off'];
  const OUTCOME_WORDS = { continued: 'Continued by itself', waiting: 'Waiting for your answer', not_continued: 'Not continued', off: 'Not continued', pending: 'Continuing soon' };
  // The server's reasons in plain words.
  const REASON_WORDS = {
    'cut off too long ago': 'it was cut off more than 30 minutes earlier',
    'the conversation cannot be resumed': 'the conversation cannot be resumed',
    'the session was used meanwhile': 'someone typed into it first',
    'a new turn had started already': 'it had already started a new turn',
    'the agent did not start (the shell prompt is showing)': 'Claude did not start',
    'the service stopped': 'the service stopped again',
    'the agent was not ready in time': 'Claude was not ready in time',
    'the shell could not start': 'the shell could not start',
    'left for a page to open': 'too many sessions for one restart',
    'too many sessions were working': 'too many sessions for one restart',
  };
  const REFUSAL_WORDS = {
    BUSY: 'The session is busy.',
    SHELL_PROMPT: 'Claude is not running here: a shell prompt is showing.',
    NOT_RUNNING: 'The session is not running. Open it first.',
    GONE: 'This session is not there any more.',
    NOT_INTERRUPTED: 'This session no longer waits to be continued.',
  };
  const refusalWords = code => REFUSAL_WORDS[code] || 'It could not be continued.';
  // The words of a row: the outcome, then why, then that sub-agents were running; each part is translated by itself.
  function rowParts(row) {
    const parts = [OUTCOME_WORDS[row.outcome] || 'Interrupted by a restart'];
    if (row.outcome === 'off') parts.push('continuing is switched off');
    else if (row.outcome === 'not_continued' && REASON_WORDS[row.reason]) parts.push(REASON_WORDS[row.reason]);
    if (row.subagents) parts.push('sub-agents were running');
    if (row.earlier) parts.push('interrupted by an earlier restart');
    return parts;
  }
  const canContinue = row => CAN_CONTINUE.includes(row.outcome);
  // The name of a row: the task and the session.
  const rowName = row => [row.task_title, row.title].filter((part, index, all) => part && all.indexOf(part) === index).join(' \u00B7 ');
  // What the notice calls a session: its own name, with the task when the name says nothing ("Claude 2").
  const shortName = row => (!row.title || /^(Claude|Terminal) \d+$/.test(row.title) ? rowName(row) : row.title);
  // The rows the list shows (the ones not settled), and the names of those that need the person.
  const openRows = detail => ((detail && Array.isArray(detail.sessions)) ? detail.sessions : []).filter(row => row && !row.settled);
  const needNames = detail => openRows(detail).filter(row => NEEDS_PERSON.includes(row.outcome)).map(shortName);

  // ---- Which session opens at start ----
  // A recent entry is { sourceKey, taskId, terminalId } (the page's form of the shared list, most recently looked at first).
  const entryKey = entry => (entry ? `${entry.sourceKey}|${entry.taskId}|${entry.terminalId}` : null);
  // The session to open: the first of `recent` that `usable` accepts, else the first of `own` (what this window showed last) that it accepts, else null.
  // `usable(entry)`: its engine can be reached and the task is there (the terminal itself is checked when the task's list is read).
  // Whether the T-Attention panel opens over the session a start chose ("Which session opens at start" in docs/design/shared-page-state.md). `setting`:
  // the shared "Open at start" (`attention`, the default when nothing is stored, or `session`). `link`: the address asked for a target of its own.
  // `reload`: what the page showed when it reloaded by itself ('attention' or 'session'), null for any other start: such a reload only puts back.
  function opensAttention({ setting = null, link = false, reload = null } = {}) {
    if (setting === 'session' || link) return false;
    return !reload || reload === 'attention';
  }
  function chooseStart({ recent = [], own = [], usable = () => true } = {}) {
    for (const entry of Array.isArray(recent) ? recent : []) if (entry && usable(entry)) return { entry, via: 'recent' };
    for (const entry of Array.isArray(own) ? own : []) if (entry && usable(entry)) return { entry, via: 'own' };
    return null;
  }
  // Whether this start applies the rule: not for a deep link (`?openTerminal=`), which keeps its own target.
  const startsFromRecent = ({ deepLink = false } = {}) => !deepLink;

  // The one switch after the server's list answers. The page opened what its cached copy of the list said; when the server's first usable entry
  // is another session it switches, once, only while the person has done nothing (no key, no tap, no typed draft) and the page is still new.
  const SWITCH_WINDOW_MS = 6000;
  function shouldSwitch({ openedKey = null, wantedKey = null, interacted = false, sinceStartMs = 0, switched = false, windowMs = SWITCH_WINDOW_MS } = {}) {
    if (switched || interacted || !wantedKey) return false;
    if (!(sinceStartMs >= 0) || sinceStartMs > windowMs) return false;
    return wantedKey !== openedKey;
  }

  return { rowParts, canContinue, rowName, shortName, openRows, needNames, stoppedNames, refusalWords, REPORT_POLL_MS, REPORT_POLL_TRIES, REPORT_MAX_AGE_MS, REPORT_TITLE, reportState, reportSentences, FAST_MS, SLOW_MS, FAST_WINDOW_MS, GIVE_UP_MS, EXIT_WATCH_MS, SWITCH_WINDOW_MS, pollDelay, bootChanged, watched, engines, toReconnect, entryKey, chooseStart, opensAttention, startsFromRecent, shouldSwitch };
})();
if (typeof module !== 'undefined') module.exports = TARestart;
