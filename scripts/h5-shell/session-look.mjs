// What a session's state border looks like ("The state of a session" in docs/design/page-task-list.md): one of four looks, from the state words of the
// pushed activity and from whether the terminal's process runs. 'off' (no border: ended, stopped or its engine offline), 'open' (a thin green line: the
// process runs and nothing is busy), 'run' (a green arc that travels around), 'need' (a breathing orange border). null: nothing is known yet. Pure
// functions; the borders and their motion are in public/css/h5.css (`.h5-ind`), drawn by SessionIndicator.jsx.
export const LOOK_PERIODS = { run: 1600, need: 1800 };

export function sessionLook({ status = null, open = false, offline = false } = {}) {
  if (offline) return 'off';
  if (status === 'running') return 'run';
  if (status === 'waiting') return 'need';
  if (status === 'idle') return open ? 'open' : 'off';
  return null;
}

// Is this terminal's process running, from a { taskId: [terminalId] } map (the feed's `live` of one source)?
export const openIn = (live, taskId, terminalId) => Boolean(live && Array.isArray(live[taskId]) && live[taskId].includes(String(terminalId)));

// The word for a session that runs nothing, read out instead of its border.
export const quietWord = look => (look === 'open' ? 'Session open' : 'Idle');

// A negative animation delay that puts every loop of one look on the page's one clock, so that rows that run at once turn and breathe together.
export const phaseDelay = (now, look) => (LOOK_PERIODS[look] ? `-${Math.round(now % LOOK_PERIODS[look])}ms` : null);
