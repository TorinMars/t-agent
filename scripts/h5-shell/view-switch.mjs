// "Terminal" and "Chat", the two views of one Claude session ("Switching between terminal and chat" in docs/design/claude-chat.md; "One kind, two
// views" and "One view on every device" in docs/design/claude-chat-page.md). The session runs one way at a time (the row's `ui` on the server), and
// every device shows it that way: only the person's own switch changes it. This module decides what a switch does and what the page says about one;
// h5.js gives it the requests, the sessions and the notices.

export const CAPABILITY = 'terminal:claude-chat-switch';
// The engine refuses every switch of a busy session without `force`. Without it the page asks by its own data.
export const GATE_CAPABILITY = 'terminal:claude-chat-switch-gate';
const BUSY_DELAY_MS = 200; // a refusal comes back faster than this: no "Switching…" flashes for it
// Refusals after which the control is off (with the server's sentence as its title) until the person comes to the session again.
const REFUSALS = new Set(['CHAT_SWITCH_UNSUPPORTED', 'CHAT_SWITCH_BACKGROUND', 'CHAT_SWITCH_FORK_PENDING', 'TASK_ARCHIVED']);

export const viewOf = row => (row && row.ui === 'chat' ? 'chat' : 'terminal');
// A session the server can switch by its kind: a Claude session, not the default terminal.
export const switchableRow = row => Boolean(row) && row.agent === 'claude' && row.terminal_id !== 'default';

// A target is { key (this page's `<source>|<task>|<terminal>`), from (the source),
// taskId, terminalId, row }. `deps`:
//   publish(patch)                 sets ui state (viewSwitch, viewBusy, viewAsk)
//   post(target, body)             POST .../chat/switch
//   current()                      the target shown, or null
//   fresh(target)                  reads the sessions of the shown task again
//   ready()                        false while the page is still choosing the session it opens at start
//   status(target)                 'running' | 'waiting' | 'idle' | 'unknown' (no activity data of that engine)
//   gated(from)                    true: that engine refuses a switch of a busy session itself
//   capable(from)                  false: that engine cannot switch
//   engineName(from)
//   switched(target, view, answer) the server switched: show it, keep `answer.returned`
//   say(message)                   a failure, once
export function createViewSwitch(deps) {
  let shownKey = null;     // the session the person came to last: another key is an arrival
  let shownView = null;    // the view it had when last seen
  let bar = null;          // the key of the session whose view was changed elsewhere
  let refused = null;      // { key, reason }
  let busy = null;         // { key, to }
  let ask = null;          // { target, to, state, queued }
  let arriving = null;     // the key whose row is being read again after the person came to it
  let moved = null;        // the key of the session that moved to the chat when it was opened
  const notContinued = new Set(); // sessions whose cut turn the server did not continue after a switch

  const publish = () => {
    const target = deps.current();
    let state = null;
    if (target && switchableRow(target.row)) {
      const view = viewOf(target.row);
      const off = !deps.capable(target.from) ? { code: 'CAPABILITY', engine: deps.engineName(target.from) } : refused && refused.key === target.key ? { message: refused.reason } : null;
      const kind = view === 'terminal' && notContinued.has(target.key) ? 'skipped' : bar === target.key ? 'elsewhere' : moved === target.key && view === 'chat' ? 'auto' : null;
      state = { key: target.key, view, off, bar: kind ? { kind, view } : null };
    }
    deps.publish({ viewSwitch: state, viewBusy: busy && target && busy.key === target.key ? { to: busy.to } : null, viewAsk: ask ? { to: ask.to, state: ask.state, queued: ask.queued, attached: ask.attached, busy: Boolean(busy) } : null });
  };

  // One request, only ever for the person.
  async function run(target, to, { force = false, command } = {}) {
    if (busy) return;
    // An engine that would switch a busy session anyway: only a session that is positively idle goes without the question.
    if (!force && !deps.gated(target.from)) {
      const status = deps.status(target);
      if (status !== 'idle') {
        ask = { target, to, command, state: status, queued: 0, attached: 0 };
        publish();
        return;
      }
    }
    const mine = { key: target.key, to };
    busy = mine;
    const timer = setTimeout(publish, BUSY_DELAY_MS);
    let answer;
    try {
      answer = await deps.post(target, { ui: to, ...(force ? { force: true } : {}), ...(command ? { command } : {}) });
    } catch (error) {
      clearTimeout(timer);
      busy = null;
      const code = error && error.data && error.data.error;
      if (code === 'CHAT_SESSION_BUSY' && !force) {
        ask = { target, to, command, state: error.data.state || null, queued: Number(error.data.queued) || 0, attached: Number(error.data.attached) || 0 };
      } else {
        ask = null;
        const message = (error && error.data && error.data.message) || (error && error.message) || '';
        if (REFUSALS.has(code)) refused = { key: target.key, reason: message };
        deps.say(code === 'CHAT_SWITCHING' ? 'This session is being switched.' : message || 'The session could not be switched', to);
      }
      publish();
      return;
    }
    clearTimeout(timer);
    ask = null;
    if (bar === target.key) bar = null;
    moved = null;
    target.row.ui = to === 'chat' ? 'chat' : null;
    if (to !== 'chat') delete target.row.ui;
    if (shownKey === target.key) shownView = to;
    try { await deps.switched(target, to, answer || {}); } finally { busy = null; publish(); }
  }

  // A terminal session the server marks (`chat_auto`) moves to the chat when the person opens it. The server decides whether it can; nothing is asked
  // and nothing is said when it cannot.
  async function moveToChat(target) {
    if (busy) return;
    busy = { key: target.key, to: 'chat' };
    const timer = setTimeout(publish, BUSY_DELAY_MS);
    let answer = null;
    try { answer = await deps.post(target, { ui: 'chat', auto: true }); } catch { /* it stays a terminal */ }
    clearTimeout(timer);
    if (!answer || !answer.changed) {
      busy = null;
      if (answer && answer.refusal && REFUSALS.has(answer.refusal.error)) refused = { key: target.key, reason: answer.refusal.message };
      publish();
      return;
    }
    moved = target.key;
    target.row.ui = 'chat';
    if (shownKey === target.key) shownView = 'chat';
    try { await deps.switched(target, 'chat', answer); } finally { busy = null; publish(); }
  }

  // The person came to the session here (selected it, the page started with it, or came to the foreground with it). The row is read again: another
  // device may have switched it while this page was not looking, and the page shows the view the session has now. `open`: not the foreground case; a
  // marked terminal session then moves to the chat.
  async function arrive(target, open = false) {
    bar = null;
    refused = null;
    ask = null;
    arriving = target.key;
    try { await deps.fresh(target); } catch { /* the row as it was */ }
    if (arriving !== target.key) return;
    arriving = null;
    const now = deps.current();
    if (!now || now.key !== target.key) return;
    shownView = viewOf(now.row);
    publish();
    if (open && now.row.chat_auto === true && shownView === 'terminal' && switchableRow(now.row) && deps.capable(now.from)) await moveToChat(now);
  }

  return {
    // The session shown, or its row, changed. A change of its view that this page did not ask for is followed, with a bar that offers the way back.
    sync() {
      const target = deps.current();
      if (!target || !target.row) { publish(); return; }
      if (target.key !== shownKey) {
        if (!deps.ready()) { publish(); return; } // the next call tries again
        shownKey = target.key;
        shownView = viewOf(target.row);
        arriving = null;
        moved = null;
        publish();
        if (switchableRow(target.row)) void arrive(target, true);
        return;
      }
      const view = viewOf(target.row);
      if (switchableRow(target.row)) {
        if (view !== shownView && !busy && arriving !== target.key) {
          shownView = view;
          bar = target.key;
        }
      }
      shownView = view;
      publish();
    },
    // The page came to the foreground with the session shown: an arrival.
    foreground() {
      const target = deps.current();
      if (target && target.key === shownKey && switchableRow(target.row) && !busy) void arrive(target);
    },
    // The person's own switch: the only thing that changes a session's view. A bar stays until the session is switched.
    // `command`: typed into Claude's input box once the terminal shows it (never sent).
    request(target, to, command) {
      if (!target || !switchableRow(target.row) || viewOf(target.row) === to) return;
      void run(target, to, { command });
    },
    confirm() { if (ask && !busy) { const { target, to, command } = ask; void run(target, to, { force: true, command }); publish(); } },
    cancel() { if (!busy) { ask = null; publish(); } },
    dismiss() {
      const target = deps.current();
      if (!target || !notContinued.delete(target.key)) bar = null;
      moved = null;
      publish();
    },
    // The server says whether the cut turn of a switched session was left alone.
    skipped(key, on) {
      if (on === notContinued.has(key)) return;
      if (on) notContinued.add(key); else notContinued.delete(key);
      publish();
    },
    switching: key => Boolean(busy && busy.key === key),
  };
}
