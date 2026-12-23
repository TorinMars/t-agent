// "Terminal" and "Chat", the two views of one Claude session ("Switching between terminal and chat" in docs/design/claude-chat.md; "One kind, two
// views" and "Each device remembers its view" in docs/design/claude-chat-page.md). The session runs one way at a time (the row's `ui` on the server);
// what a device keeps is the view it WANTS for a session, and the page brings the session to it only when the person comes to the session here. This
// module holds that memory and decides what to do; h5.js gives it the requests, the sessions and the notices.

export const WISHES_KEY = 'h5-session-views';
export const DEFAULT_KEY = 'h5-claude-view-default';
export const OFFERED_KEY = 'h5-claude-view-offered';
export const WISHES_MAX = 500;
export const CAPABILITY = 'terminal:claude-chat-switch';
// The engine refuses every switch of a busy session without `force`. Without it the page asks by its own data.
export const GATE_CAPABILITY = 'terminal:claude-chat-switch-gate';
const VIEWS = new Set(['terminal', 'chat']);
const BUSY_DELAY_MS = 200; // a refusal comes back faster than this: no "Switching…" flashes for it
// Refusals after which the control is off (with the server's sentence as its title) until the person comes to the session again.
const REFUSALS = new Set(['CHAT_SWITCH_UNSUPPORTED', 'CHAT_SWITCH_BACKGROUND', 'CHAT_SWITCH_FORK_PENDING', 'TASK_ARCHIVED']);

export const viewOf = row => (row && row.ui === 'chat' ? 'chat' : 'terminal');
// A session the server can switch by its kind: a Claude session, not the default terminal.
export const switchableRow = row => Boolean(row) && row.agent === 'claude' && row.terminal_id !== 'default';

// The memory of one browser. `storage`: getItem / setItem / removeItem over the declared keys (public/js/local-keys.js). `ident`: the engine-neutral
// name of a session, `<instance>|<task>|<terminal>`.
export function createViewMemory(storage, now = () => Date.now()) {
  const read = () => {
    try {
      const value = JSON.parse(storage.getItem(WISHES_KEY) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  };
  const write = map => {
    const keys = Object.keys(map);
    if (keys.length > WISHES_MAX) for (const key of keys.sort((a, b) => map[a][1] - map[b][1]).slice(0, keys.length - WISHES_MAX)) delete map[key];
    if (Object.keys(map).length) storage.setItem(WISHES_KEY, JSON.stringify(map)); else storage.removeItem(WISHES_KEY);
  };
  const fallback = () => { const value = storage.getItem(DEFAULT_KEY); return VIEWS.has(value) ? value : null; };
  const own = ident => { const entry = read()[ident]; return Array.isArray(entry) && VIEWS.has(entry[0]) ? entry[0] : null; };
  return {
    own,
    fallback,
    wish: ident => own(ident) || fallback(),
    set(ident, view) { if (!ident || !VIEWS.has(view)) return; const map = read(); map[ident] = [view, now()]; write(map); },
    setDefault(view) { if (VIEWS.has(view)) storage.setItem(DEFAULT_KEY, view); else storage.removeItem(DEFAULT_KEY); },
    offered: () => storage.getItem(OFFERED_KEY) === '1',
    markOffered() { storage.setItem(OFFERED_KEY, '1'); },
    // The sessions of one task (`<instance>|<task>`) that are no longer in its list are forgotten.
    keepTask(prefix, terminalIds) {
      const map = read();
      let gone = false;
      for (const key of Object.keys(map)) {
        if (key.startsWith(`${prefix}|`) && !terminalIds.has(key.slice(prefix.length + 1))) { delete map[key]; gone = true; }
      }
      if (gone) write(map);
    },
  };
}

// A target is { key (this page's `<source>|<task>|<terminal>`), ident (or '' while the engine's instance id is not known), from (the source),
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
//   offer(view)                    the one-time capsule of the device default
//   phone()                        the narrow layout
export function createViewSwitch(deps, memory) {
  let shownKey = null;     // the session the person came to last: another key is an arrival
  let shownView = null;    // the view it had when last seen
  let bar = null;          // { kind: 'wish' | 'elsewhere', view: the view it has }
  let refused = null;      // { key, reason }
  let busy = null;         // { key, to }
  let ask = null;          // { target, to, state, queued }
  let lastStatus = null;
  let arriving = null;     // the key whose row is being read again after the person came to it
  let offering = null;     // the key of the switch after which the device default is offered (kept while the person is asked)
  const notContinued = new Set(); // sessions whose cut turn the server did not continue after a switch

  const publish = () => {
    const target = deps.current();
    let state = null;
    if (target && switchableRow(target.row)) {
      const view = viewOf(target.row);
      const off = !deps.capable(target.from) ? { code: 'CAPABILITY', engine: deps.engineName(target.from) } : refused && refused.key === target.key ? { message: refused.reason } : null;
      const kind = view === 'terminal' && notContinued.has(target.key) ? 'skipped' : bar && bar.key === target.key ? bar.kind : null;
      state = { key: target.key, view, off, bar: kind ? { kind, view } : null };
    }
    deps.publish({ viewSwitch: state, viewBusy: busy && target && busy.key === target.key ? { to: busy.to } : null, viewAsk: ask ? { to: ask.to, state: ask.state, queued: ask.queued, attached: ask.attached, busy: Boolean(busy) } : null });
  };

  // One request. `auto`: asked by the page itself (a device's wish), never forced.
  async function run(target, to, { force = false, auto = false } = {}) {
    if (busy) return;
    // An engine that would switch a busy session anyway: only a session that is positively idle goes without the question.
    if (!force && !deps.gated(target.from)) {
      const status = deps.status(target);
      if (status !== 'idle') {
        if (auto) { bar = { key: target.key, kind: 'wish' }; lastStatus = status; } else ask = { target, to, state: status, queued: 0, attached: 0 };
        publish();
        return;
      }
    }
    const mine = { key: target.key, to };
    busy = mine;
    const timer = setTimeout(publish, BUSY_DELAY_MS);
    let answer;
    try {
      answer = await deps.post(target, { ui: to, ...(force ? { force: true } : {}) });
    } catch (error) {
      clearTimeout(timer);
      busy = null;
      const code = error && error.data && error.data.error;
      if (code === 'CHAT_SESSION_BUSY' && !force) {
        if (auto) { bar = { key: target.key, kind: 'wish' }; lastStatus = 'running'; } // the next idle the page sees applies the wish
        else ask = { target, to, state: error.data.state || null, queued: Number(error.data.queued) || 0, attached: Number(error.data.attached) || 0 };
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
    if (!auto) memory.set(target.ident, to); // the person's choice on this device; a question that was cancelled chose nothing
    if (bar && bar.key === target.key) bar = null;
    target.row.ui = to === 'chat' ? 'chat' : null;
    if (to !== 'chat') delete target.row.ui;
    if (shownKey === target.key) shownView = to;
    try { await deps.switched(target, to, answer || {}); } finally { busy = null; publish(); }
    if (offering === `${target.key}|${to}`) { offering = null; memory.markOffered(); deps.offer(to); }
  }

  // The person came to the session here (selected it, the page started with it, or came to the foreground with it): this device's wish applies.
  // The row is read again first: another device may have switched it while this page was not looking.
  async function arrive(target) {
    bar = null;
    refused = null;
    ask = null;
    const wish = target.ident ? memory.wish(target.ident) : null;
    arriving = target.key;
    try { await deps.fresh(target); } catch { /* the row as it was */ }
    if (arriving !== target.key) return;
    arriving = null;
    const now = deps.current();
    if (!now || now.key !== target.key) return;
    shownView = viewOf(now.row);
    publish();
    if (wish && wish !== shownView && deps.capable(now.from)) await run(now, wish, { auto: true });
  }

  return {
    memory,
    // The session shown, or its row, changed. A change of its view that this page did not ask for is followed, with a bar that offers the way back.
    sync() {
      const target = deps.current();
      if (!target || !target.row) { publish(); return; }
      if (target.key !== shownKey) {
        if (!deps.ready() || !target.ident) { publish(); return; } // the next call tries again
        shownKey = target.key;
        shownView = viewOf(target.row);
        lastStatus = null;
        arriving = null;
        publish();
        if (switchableRow(target.row)) void arrive(target);
        return;
      }
      const view = viewOf(target.row);
      if (switchableRow(target.row)) {
        if (view !== shownView && !busy && arriving !== target.key) {
          shownView = view;
          bar = { key: target.key, kind: 'elsewhere' };
        }
        if (bar && bar.kind === 'wish' && memory.wish(target.ident) === view) bar = null;
      }
      shownView = view;
      publish();
    },
    // The page came to the foreground with the session shown: an arrival.
    foreground() {
      const target = deps.current();
      if (target && target.key === shownKey && switchableRow(target.row) && !busy) void arrive(target);
    },
    // The activity of the sessions changed: a wish that waited for the session to become idle is applied now, once.
    activity() {
      const target = deps.current();
      if (!target || target.key !== shownKey) { lastStatus = null; return; }
      const status = deps.status(target);
      const became = status === 'idle' && lastStatus && lastStatus !== 'idle';
      lastStatus = status;
      if (became && bar && bar.kind === 'wish' && bar.key === target.key) void run(target, memory.wish(target.ident), { auto: true });
    },
    // The person's own switch: it always wins, and once done this device remembers it. A bar stays until the session is switched.
    request(target, to) {
      if (!target || !switchableRow(target.row) || viewOf(target.row) === to) return;
      const offer = !memory.offered() && ((deps.phone() && to === 'chat' && memory.fallback() !== 'chat') || (!deps.phone() && to === 'terminal' && memory.fallback() === 'chat'));
      offering = offer ? `${target.key}|${to}` : null;
      void run(target, to);
    },
    confirm() { if (ask && !busy) { const { target, to } = ask; void run(target, to, { force: true }); publish(); } },
    cancel() { if (!busy) { ask = null; offering = null; publish(); } },
    dismiss() {
      const target = deps.current();
      if (!target || !notContinued.delete(target.key)) bar = null;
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
