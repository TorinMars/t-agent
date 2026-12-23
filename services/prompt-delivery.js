// Delivering a scheduled prompt to a conversation ("Delivering a prompt" in docs/design/attention-prompt-schedules.md). It runs on the engine that holds the session
// (this engine, or another one through services/attention-prompt-host.js) and works for ONE prompt:
//   1. the task must exist and not be archived;
//   2. the terminal is found: a deleted agent terminal is replaced by a NEW terminal of the same task that continues the saved conversation (`claude --resume <id>`),
//      or starts a new conversation with a note in front of the prompt when the conversation cannot be resumed; a stopped agent terminal is started again (its
//      reopen command resumes the conversation, so its id stays);
//   3. it waits until the session is idle (checked every `pollMs`, and at once when the sessions adapter reports activity), at most `busy_wait_min` minutes, and at
//      least three minutes for a session that was just started so the agent can get ready;
//   4. it types the prompt and reads the conversation id again (a /clear or a fork can change it).
// The module has no database and no terminals of its own: `sessions` is the adapter of routes/terminal.js (`deliverySessions`), or a fake in the tests.
//   sessions: { taskState(taskId) -> 'ok' | 'archived' | 'gone', inspect(taskId, terminalId) -> { state: 'gone' | 'stopped' | 'busy' | 'idle', agent: 'claude' | null },
//     conversationExists(taskId, conversationId) -> boolean, openSession(taskId, { title, resumeId, replaces }) -> { terminal_id, title, resumed },
//     startTerminal(taskId, terminalId) -> boolean, send(taskId, terminalId, text) -> boolean, agentSession(taskId, terminalId) -> { agent, id } | null,
//     onActivity?(fn) -> unsubscribe }
// start(order, hooks) -> { cancel(), done: Promise }.
//   order: { task_id, terminal_id, text, agent_session?: { agent, id }, busy_wait_min?, title?, wait_until_ms? (an earlier deadline, after a restart),
//            rebound?: { from, resumed } (an earlier rebind, after a restart), open?: false (`tcli session send --no-open`: a terminal that is gone or
//            stopped is not opened; the delivery fails with 'not_open') }
//   hooks.onProgress({ wait_until, terminal_id, rebound_from?, resumed? }): called when the wait begins and when a new terminal was made, so the caller can keep it.
//   hooks.onEnd(result): once. result: { state: 'sent' | 'failed' | 'cancelled', reason?, minutes?, message?, terminal_id, rebound, rebound_from, resumed, started,
//     agent_session, wait_until }; `started`: a stopped terminal was started again.
//   reason: 'task_gone' | 'task_archived' | 'busy' (a wait of 0 minutes) | 'busy_timeout' | 'not_ready' (Claude's input box was not on the screen) | 'not_found' | 'not_running' | 'not_open' (open: false) | 'send_failed' |
//     'open_failed' | 'cancelled'.
const MINUTE = 60 * 1000;
const POLL_MS = 30 * 1000;
const FRESH_MIN = 3; // a session that was just started or resumed gets at least this long (minutes) to become idle
const DEFAULT_WAIT_MIN = 30;
const RESTARTS = 3; // how many times a session that goes away while we wait is looked for again
const NOT_READY_POLL_MS = 1000; // Claude's input box shows without any activity report
const SLOW_WAIT_MS = 20 * 1000; // a wait for the input box longer than this is logged, to find slow starts later
// Put in front of the prompt when the earlier conversation could not be resumed.
const NOT_RESUMED = '(The earlier conversation could not be resumed; this is a new conversation.)\n\n';

function createPromptDelivery({ sessions, now = () => Date.now(), pollMs = POLL_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const adapter = () => (typeof sessions === 'function' ? sessions() : sessions);

  function start(order, hooks = {}) {
    const api = adapter();
    const onProgress = typeof hooks.onProgress === 'function' ? hooks.onProgress : () => {};
    const onEnd = typeof hooks.onEnd === 'function' ? hooks.onEnd : () => {};
    const taskId = Number(order.task_id);
    let terminalId = String(order.terminal_id);
    const state = {
      rebound: Boolean(order.rebound), rebound_from: order.rebound ? order.rebound.from || null : null, resumed: order.rebound ? order.rebound.resumed === true : false,
      prefix: order.rebound && order.rebound.resumed === false ? NOT_RESUMED : '', started: false,
    };
    const mayOpen = order.open !== false;
    let ended = false;
    let cancelled = false;
    let timer = null;
    let wake = null;
    let unsubscribe = null;
    const waitMin = Number.isInteger(order.busy_wait_min) ? order.busy_wait_min : DEFAULT_WAIT_MIN;
    const startedAt = now();
    let deadline = Number.isFinite(order.wait_until_ms) ? order.wait_until_ms : startedAt + waitMin * MINUTE;
    let fresh = false;
    let held = null; // { since, kind }: the wait for Claude's input box (`notReady` or `waits` of the adapter)

    const sleep = () => new Promise(resolve => {
      wake = () => { clearTimer(timer); wake = null; resolve(); };
      timer = setTimer(wake, Math.max(1, Math.min(held ? Math.min(pollMs, NOT_READY_POLL_MS) : pollMs, Math.max(1, deadline - now()))));
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    const base = () => ({ terminal_id: terminalId, rebound: state.rebound, rebound_from: state.rebound_from, resumed: state.resumed, started: state.started, agent_session: null, wait_until: new Date(deadline).toISOString() });
    const finish = result => {
      if (ended) return;
      ended = true;
      clearTimer(timer);
      // The kind of screen and the time only, never what it shows.
      if (held && now() - held.since > SLOW_WAIT_MS) console.debug(`[terminal] ${taskId}:${terminalId} waited ${Math.round((now() - held.since) / 1000)} s for Claude's input box (last: ${held.kind}; ${result.state})`);
      if (unsubscribe) { try { unsubscribe(); } catch { /* gone */ } }
      try { onEnd({ ...base(), ...result }); } catch (error) { console.warn(`[attention] a prompt delivery could not be recorded: ${error.message}`); }
    };
    const progress = () => { try { onProgress({ wait_until: new Date(deadline).toISOString(), terminal_id: terminalId, ...(state.rebound ? { rebound_from: state.rebound_from, resumed: state.resumed } : {}) }); } catch { /* the caller's own problem */ } };
    // A session that was just started has at least FRESH_MIN minutes to become idle, even when the wait is shorter.
    const extendForFresh = () => { fresh = true; deadline = Math.max(deadline, now() + FRESH_MIN * MINUTE); };

    // Finds the terminal. -> null when it can be waited for, else the failure result.
    function locate(attempt) {
      const info = api.inspect(taskId, terminalId);
      if (!mayOpen && (info.state === 'gone' || info.state === 'stopped')) return { state: 'failed', reason: 'not_open' };
      // A Claude chat that was deleted: the message fails, and no terminal takes its place.
      if (info.closed) return { state: 'failed', reason: 'not_found' };
      if (info.state === 'gone') {
        const conversation = order.agent_session && order.agent_session.id;
        if (!conversation) return { state: 'failed', reason: 'not_found' };
        let exists = false;
        try { exists = Boolean(api.conversationExists(taskId, conversation)); } catch { exists = false; }
        let opened;
        try { opened = api.openSession(taskId, { title: order.title || null, resumeId: exists ? conversation : null, replaces: terminalId }); } catch (error) {
          if (error && error.message === 'TASK_ARCHIVED') return { state: 'failed', reason: 'task_archived' };
          return { state: 'failed', reason: 'open_failed', message: String((error && error.message) || 'The session could not be opened').slice(0, 200) };
        }
        state.rebound_from = state.rebound_from || terminalId;
        state.rebound = true;
        state.resumed = Boolean(opened.resumed);
        state.prefix = opened.resumed ? '' : NOT_RESUMED;
        terminalId = String(opened.terminal_id);
        extendForFresh();
        progress();
        return null;
      }
      if (info.state === 'stopped') {
        if (!info.agent) return { state: 'failed', reason: 'not_running' };
        let started = false;
        try { started = Boolean(api.startTerminal(taskId, terminalId)); } catch { started = false; }
        if (!started) return { state: 'failed', reason: 'not_running' };
        state.started = true;
        extendForFresh();
        return null;
      }
      return attempt > RESTARTS ? { state: 'failed', reason: 'not_found' } : null;
    }

    async function run() {
      const task = api.taskState(taskId);
      if (task === 'archived') return finish({ state: 'failed', reason: 'task_archived' });
      if (task !== 'ok') return finish({ state: 'failed', reason: 'task_gone' });
      // One more reason to look at the session early: the first look decides whether it is replaced or started.
      let attempts = 0;
      let failure = locate(attempts);
      if (failure) return finish(failure);
      progress();
      if (typeof api.onActivity === 'function') { try { unsubscribe = api.onActivity(() => { if (wake) wake(); }); } catch { unsubscribe = null; } }
      for (;;) {
        if (ended) return undefined;
        if (cancelled) return finish({ state: 'cancelled', reason: 'cancelled' });
        const current = api.taskState(taskId);
        if (current === 'archived') return finish({ state: 'failed', reason: 'task_archived' });
        if (current !== 'ok') return finish({ state: 'failed', reason: 'task_gone' });
        const info = api.inspect(taskId, terminalId);
        const holding = info.notReady || info.waits;
        if (holding) held = { since: held ? held.since : now(), kind: holding };
        if (info.state === 'gone' || info.state === 'stopped') {
          if (!mayOpen) return finish({ state: 'failed', reason: 'not_open' });
          attempts += 1;
          if (attempts > RESTARTS) return finish({ state: 'failed', reason: info.state === 'gone' ? 'not_found' : 'not_running' });
          failure = locate(attempts);
          if (failure) return finish(failure);
          continue;
        }
        if (info.state === 'idle') {
          let typed = false;
          try { typed = api.send(taskId, terminalId, `${state.prefix}${order.text}`) === true; } catch { typed = false; }
          if (!typed) return finish({ state: 'failed', reason: 'send_failed' });
          let agentSession = null;
          try { agentSession = api.agentSession(taskId, terminalId) || null; } catch { agentSession = null; }
          return finish({ state: 'sent', agent_session: agentSession });
        }
        if (now() >= deadline && info.notReady) return finish({ state: 'failed', reason: 'not_ready', minutes: Math.round((deadline - startedAt) / MINUTE) });
        if (now() >= deadline) return finish(waitMin === 0 && !fresh && !Number.isFinite(order.wait_until_ms) ? { state: 'failed', reason: 'busy' } : { state: 'failed', reason: 'busy_timeout', minutes: Math.max(1, Math.round((deadline - startedAt) / MINUTE)) });
        await sleep();
      }
    }
    const done = Promise.resolve().then(run).catch(error => finish({ state: 'failed', reason: 'open_failed', message: String((error && error.message) || error).slice(0, 200) }));
    return {
      done,
      cancel() { cancelled = true; if (wake) wake(); else if (!ended && !timer) finish({ state: 'cancelled', reason: 'cancelled' }); },
      get ended() { return ended; },
      get fresh() { return fresh; },
    };
  }

  return { start };
}

let shared = null;
// The delivery of this server, over the terminals of routes/terminal.js (required on first use, so this file can be required early).
function getPromptDelivery() {
  if (!shared) shared = createPromptDelivery({ sessions: () => require('../routes/terminal').deliverySessions });
  return shared;
}

module.exports = { getPromptDelivery, createPromptDelivery, NOT_RESUMED, FRESH_MIN, DEFAULT_WAIT_MIN, POLL_MS };
