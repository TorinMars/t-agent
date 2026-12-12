// The automatic mode of the study bubble ("The automatic mode" in docs/design/study-spelling.md): when the bubble opens by itself and when it gives way to the agent.
// Pure (no React, no DOM, no clock of its own): `autoStep(model, input)` takes what the page knows now and returns the next model and what to do. The controller
// (`createStudyAuto`) holds the model, the timer and the session; test/study-auto.test.js drives both with a fake clock.
//
// The rules (the prototype `pr-zsavhmjl0m`, "The agent comes first"):
//  - The bubble opens by itself when the agent of the shown session has worked for the start time (the Learn setting `study_start_s`, 15 s by default), with
//    "Study with the handle" on and the fan's Study button switched on. A session without an agent (a plain shell, a notebook) never starts it.
//  - When the agent asks something (needs you, a question, a permission) or finishes, the bubble collapses at once into a chip ("pause"). The round keeps its
//    word and its letters. It comes back after the agent has worked for the start time again, or on a tap of the chip; after a finish only by the chip, or
//    when the agent starts a new turn of work.
//  - A bubble the person closes does not reopen by itself during that turn (a stretch of work); the next turn may start it again.
import { columnStatus } from './columns.mjs';

export const START_CHOICES = Object.freeze([5, 15, 30, 60]); // seconds, the choices of the Learn setting `study_start_s`
export const DEFAULT_START_S = 15;
export const FINISH_GRACE_MS = 1000; // the agent must stay not working this long before it counts as finished (a flicker between two steps is no finish)

// The start time in ms from the Learn settings (`values.study_start_s`); an unknown value is the default.
export const startMsOf = values => {
  const seconds = values && START_CHOICES.includes(values.study_start_s) ? values.study_start_s : DEFAULT_START_S;
  return seconds * 1000;
};

// What the agent of the shown session is doing, from the page's own state (the same state as the session header's dot and the Needs you look, columns.mjs
// `columnStatus`): 'none' (no terminal, a plain shell or a notebook: study never starts), 'working', 'asks' (a question, a permission or a T-Attention task
// waits for the person), 'finished' (finished and not seen yet) or 'idle' (an agent at rest). `state` is the page's store state.
export function agentOf(state) {
  const target = state && state.shownTarget;
  const agent = state && state.terminalAgent;
  if (!target || !agent || agent === 'notebook' || (state && state.notebook)) return 'none';
  const status = columnStatus({ target }, { activity: state.terminalActivity, items: state.attention && state.attention.items });
  if (status.state === 'running') return 'working';
  if (status.state === 'waiting') {
    if (status.kind || status.count > 0) return 'asks';
    return 'finished';
  }
  return 'idle';
}

// The ring and the badge of the handle from the day's numbers (`today`: { done, goal, due } of the Learn summary, `session.getState().today`): the ring fills with
// the words done today over the Learn daily goal (`goal`, the same number the Learn page shows), and it is full when nothing is due any more after some words;
// the badge is the number of due words (0: none, at most 99).
export function ringOf(today) {
  if (!today) return { fraction: 0, badge: 0 };
  const done = Math.max(0, Number(today.done) || 0);
  const goal = Number(today.goal);
  const due = Math.max(0, Number(today.due) || 0);
  const share = goal >= 1 ? Math.min(1, done / goal) : done > 0 ? 1 : 0;
  return { fraction: due === 0 && done > 0 ? 1 : share, badge: Math.min(99, due) };
}

// The words of the chip that stands for a collapsed bubble ("The agent comes first"): its title and the colour of its dot ('asks' orange, 'finished' green, 'working'
// blue while the agent works again and the bubble is still on its way back) and the line under it ("Round paused at 2 / 5", with `round` = progress() of the round).
export function chipWords({ paused, agent, round }) {
  const working = agent === 'working';
  const title = working ? 'Agent working' : paused === 'finished' ? 'Agent finished' : 'Agent needs you';
  const dot = working ? 'working' : paused === 'finished' ? 'finished' : 'asks';
  const sub = round && round.total > 0 ? { template: 'Round paused at {1} / {2}', values: [round.position, round.total] } : '';
  return { title, dot, sub };
}

export const initialAuto = () => ({ agent: 'none', target: '', workStart: null, idleAt: null, after: null, dismissed: false, wasOpen: false });

// One step. `input`: { now, target (a string naming the shown session), agent (agentOf), enabled (the Learn setting and the fan's Study switch), startMs,
// open (the bubble is up), paused (null, 'asks' or 'finished': the bubble is collapsed into its chip) }.
// Returns { model, act, wait }: `act` is null, { type: 'open' }, { type: 'pause', reason: 'asks' | 'finished' } or { type: 'clear' } (drop the chip); `wait` is the
// number of ms after which the controller must step again (null: nothing to wait for). The agent's state is followed even while the mode is off, so a mode
// switched on in the middle of a long turn counts that turn from its start; only the acts need `enabled`.
// A pause happens only when something CHANGES (the agent starts to ask, or its stretch of work ends): a bubble the person opens afterwards, with the chip's
// tap or by hand, is theirs and stays up.
export function autoStep(model, input) {
  const { now, target, enabled, startMs, open, paused } = input;
  let next = target !== model.target ? { ...initialAuto(), target, wasOpen: open } : { ...model };
  // The bubble was closed by the person: it was up, now it is down, and it is not collapsed (our own pause leaves `paused` set).
  if (model.wasOpen && !open && !paused && target === model.target) next.dismissed = true;
  next.wasOpen = open;
  const agent = input.agent;
  let ended = false; // the stretch of work ended in this step
  if (agent === 'working') {
    if (next.workStart === null) { next.workStart = now; next.after = null; next.dismissed = false; } // a new turn: the person's own close is forgotten
    next.idleAt = null;
  } else {
    // A short flicker of "not working" inside a stretch does not end it; 'asks', 'finished' and 'none' end it at once.
    if (agent === 'idle' && next.workStart !== null) {
      if (next.idleAt === null) next.idleAt = now;
      if (now - next.idleAt < FINISH_GRACE_MS) return { model: next, act: null, wait: FINISH_GRACE_MS - (now - next.idleAt) };
    }
    if (next.workStart !== null) { ended = true; next.after = agent === 'asks' ? 'asks' : 'finished'; }
    next.workStart = null;
    next.idleAt = null;
    next.dismissed = false;
  }
  const before = next.agent;
  next.agent = agent;
  if (!enabled) return { model: next, act: paused ? { type: 'clear' } : null, wait: null };
  if (target !== model.target && paused) return { model: next, act: { type: 'clear' }, wait: null }; // another session: its own story

  if (agent === 'working') {
    if (open || next.dismissed) return { model: next, act: null, wait: null };
    const left = startMs - (now - next.workStart);
    return left <= 0 ? { model: next, act: { type: 'open' }, wait: null } : { model: next, act: null, wait: left };
  }
  if (agent === 'none') return { model: next, act: paused ? { type: 'clear' } : null, wait: null };
  // The agent asks, finished or rests: only a change counts.
  const reason = agent === 'asks' ? 'asks' : ended || agent === 'finished' || before === 'asks' ? 'finished' : null; // a question that went away without work (Esc) is a stop too
  const changed = ended || before !== agent;
  if (reason && changed && (open || (paused && paused !== reason))) return { model: next, act: { type: 'pause', reason }, wait: null };
  return { model: next, act: null, wait: null };
}

// The controller: holds the model and one timer, reads the session (open, paused, the fan's Study switch, the Learn settings), and does what a step says.
// `session` needs getState(), subscribe(), open(), pause(reason), clearPause() and setAgent(agent). `setTimer`, `clearTimer` and `now` are handed in (the tests
// use a fake clock). `update({ target, agent })` is what the page knows: the shown session (a string) and `agentOf(state)`.
export function createStudyAuto({ session, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  let model = initialAuto();
  let input = { target: '', agent: 'none' };
  let timer = 0;
  let running = false;
  const stopTimer = () => { if (timer) clearTimer(timer); timer = 0; };
  const run = () => {
    if (running) return; // the session's own change events caused by our act: the loop below steps again
    running = true;
    try {
      stopTimer();
      for (let guard = 0; guard < 4; guard += 1) {
        const state = session.getState();
        if (state.agent !== input.agent) session.setAgent(input.agent);
        const settings = state.settings;
        const enabled = Boolean(state.mode && settings && settings.enabled);
        const result = autoStep(model, { ...input, enabled, startMs: startMsOf(settings && settings.values), now: now(), open: state.open, paused: state.paused || null });
        model = result.model;
        if (result.act) {
          if (result.act.type === 'open') session.open();
          else if (result.act.type === 'pause') session.pause(result.act.reason);
          else if (result.act.type === 'clear') session.clearPause();
          // The act changed the session: step again with the new state (it may need nothing more).
          const after = session.getState();
          if (after.open !== state.open || (after.paused || null) !== (state.paused || null)) continue;
        }
        if (result.wait !== null) timer = setTimer(() => { timer = 0; run(); }, Math.max(0, result.wait));
        break;
      }
    } finally { running = false; }
  };
  const off = session.subscribe(run);
  return {
    update(patch) { input = { ...input, ...patch }; run(); },
    stop() { stopTimer(); off(); },
    model: () => model,
  };
}
