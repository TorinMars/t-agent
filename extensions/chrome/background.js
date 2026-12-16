import { redact, cut, redactUrl } from './redact.js';
import { pageAction, installRecorder } from './page.js';
import { captures, dialogs, cdp, attach, detach, hold, capturing, lost, setHeldCheck, setCaptureEmitter, setPageListener, setInputHook, summary, detail, matches, takeDialogs, idleState, IDLE_LONG_MS } from './capture.js';
import { runAction, ACTION_METHODS } from './actions.js';
import { FRAME, frameWorthy, framePicture } from './frames.js';
import { DOWNLOAD_METHODS, noteCommand, runDownload, initDownloads } from './downloads.js';
import { createGate, isRead, isSessionless, stoppedError, labelOf } from './gate.js';
import { classify, INSPECTED } from './risk.js';
import { inspectTarget } from './risk-page.js';
import { siteOf } from './site.js';
import { stepOf, stepText, stepImperative } from './steps.js';
import { keyParams, typingSteps, isMac } from './keys.js';
import { paintOverlay } from './overlay.js';
import { paintCover } from './cover.js';
import { FEATURE, MSG, REQ, EVENT, PANEL, PILL, CROSSING_ANSWERS, APPROVAL_ANSWERS, OPTIONS, MODES } from './wire.js';
// Features beyond the method names, sent in the hello: the bridge refuses a new option that an older extension would silently ignore
// (PARAM_FEATURES in services/browser-bridge.js). 1.0.4: `tabs.open` with `record`, record type filters and a body size limit, agent
// actions in recordings (source 'agent' / 'user'), click target context and the texts of what appeared in DOM change items.
// 1.0.5 ("Focus and closing" in docs/design/browser-extension.md): tabs open in T-Agent's own background window, `tabs.open` with `keep`,
// `tabs.close` with `auto` (closes only an owned tab that is not kept), a visible screenshot of a tab that is not active, page dialogs answered
// while the debugger is attached, `tab.used` when the person uses a T-Agent tab, and the `reload` request of the bridge.
// 1.0.7: a closed T-Agent tab leaves its group first (`closeTab`), so Chrome keeps no saved "T-Agent" group in the bookmarks bar.
// 1.0.6: `tabs.open` with `window` ('front' / 'back': a recording's own window, "The recording's own window" in docs/design/browser-extension.md)
// and recordings that follow the tabs and windows the recorded page opens (`tab.opened`, "A recording follows the windows the page opens").
// 1.0.8 ("Actions: drag, upload, fill, check, dialogs" in docs/design/browser-extension.md): the methods input.drag, input.upload,
// input.fill, input.check and page.dialog (actions.js); page.screenshot with `zoom` / `scale` and `annotate`; page.snapshot with `filter`
// and `diff`, elements of open shadow roots and same-origin iframes, and refs that stay the same for the same node; page.console with
// `pattern` and `levels`.
// record.frames: `frames` / `max_frames` in the record options, a masked picture after each action (frames.js, "Pictures of a recording").
// 1.1.0 ("The gate: session, site, stop" in docs/design/browser-permissions.md): `session.bind` (a handover is bound to one session and its
// sites, the commands carry their session), `ext.req` (requests to the server) and `tab.state`; the side panel; `downloads`.
// 1.2.0 ("The gate: questions, rules, modes" in docs/design/browser-permissions.md): `approval` (risky actions wait for the person).
// 1.2.1 ("Tab ownership" in docs/design/browser-extension.md): `tab.released`: a tab the person used is remembered for 10 minutes (`released`), tab.used carries
// host and since_command_ms, a command that targets it answers TAB_RELEASED, and tabs.list lists it in `released`.
// 1.3.0 ("Keys, typing, pasting and focus" in docs/design/browser-extension.md): `input.keys` (type --keys), `input.focused` (type --focused),
// `input.paste` (the method), `snapshot.focus` (the focused element is marked) and `click.expect` (click x,y --expect-text).
// 1.4.0 ("Recording keyboard input" and "Marks" in docs/design/browser-extension.md): `record.input` (the page recorder also listens inside
// same-origin iframes and records keys, typed text, pastes and input-method text), `record.mark` (the method: a line the person or the agent
// adds to a recording) and `record.menu_frames` (a picture of a recording also when a menu, listbox or dialog appears).
// 1.5.0 ("Pictures of a region, waiting, and scripts with an argument (1.5.0)" in docs/design/browser-extension.md): `shot.region` (shot --scale alone,
// a region outside the viewport refused, `region` and `scale` in the answer) and `wait.idle_ignore` (wait --idle leaves out event streams, WebSocket and
// long-lived requests, and the requests --idle-ignore names; wait --text and --selector look into shadow roots and same-origin iframes).
// 1.0.9 ("Tab ownership" in docs/design/browser-extension.md): tab.replaced (chrome.tabs.onReplaced moves everything a tab id carries to the new id),
// a group change releases a tab only when it really left the "T-Agent" group, TAB_AMBIGUOUS instead of a guess when no tab is named, a close that is
// checked (TAB_NOT_CLOSED), tab.adopted (an unmanaged tab in T-Agent's own window is adopted) and `unmanaged` in the tabs.list answer.
// 1.6.0 ("Cover and Take control" in docs/design/browser-extension.md): `tab.cover`. The person can no longer take a tab away from T-Agent by using
// it: activating, clicking, typing or scrolling in a tab T-Agent controls releases nothing. A cover over the page (cover.js) stops the person's
// input from reaching it, and its "Take control" button (a trusted click) is the one way to let the tab go (tab.used `how: 'take-control'`, then
// TAB_RELEASED), besides taking the tab out of T-Agent's group and Take back in the side panel.
export const features = ['open.record', 'record.types', 'record.max_body', 'record.agent_actions', 'record.dom_text', 'open.keep', 'close.auto', 'shot.inactive', 'dialog.answer', 'tab.used', 'reload', 'open.window', 'record.tabs', 'input.drag', 'input.upload', 'input.fill', 'input.check', 'page.dialog', 'shot.zoom', 'shot.annotate', 'snapshot.filter', 'snapshot.diff', 'snapshot.frames', 'snapshot.stable_refs', 'console.filter', 'record.frames', 'tab.replaced', 'tab.adopted', 'tab.unmanaged', 'close.verified', 'tab.released', 'tab.cover', 'input.keys', 'input.focused', 'input.paste', 'snapshot.focus', 'click.expect', 'record.input', 'record.mark', 'record.menu_frames', 'shot.region', 'wait.idle_ignore', FEATURE.SESSION_BIND, FEATURE.EXT_REQ, FEATURE.TAB_STATE, FEATURE.APPROVAL, ...(DOWNLOAD_METHODS.length ? ['downloads'] : [])];
export const methods = ['tabs.list', 'tabs.open', 'tabs.close', 'tabs.navigate', 'tabs.activate', 'page.snapshot', 'page.query', 'input.click', 'input.type', 'input.press', 'input.hover', 'input.scroll', 'input.select', 'page.eval', 'page.wait', 'page.screenshot', 'page.console', 'net.start', 'net.stop', 'net.list', 'net.get', 'page.fetch', 'record.start', 'record.stop', 'debug.detach', 'tabs.reveal', 'input.paste', 'record.mark', ...ACTION_METHODS, ...DOWNLOAD_METHODS];
const recordings = new Map(),
  owned = new Set(),
  handed = new Set(),
  grouping = new Set(),
  // Owned tabs opened with `keep` (tcli browser open --keep, or a recorded tab the person used): never closed automatically.
  kept = new Set(),
  // Owned tabs that a recorded tab opened (a popup, a target=_blank link, window.open): tab id -> the tab that opened it. They joined that
  // recording, stay where Chrome put them (maybe a popup window, outside any group) and are T-Agent tabs like the ones it opens itself.
  joined = new Map(),
  // Tab id -> until when an activation of that tab is T-Agent's own (open, activate, a new window's first tab), not the person's.
  quietUntil = new Map(),
  // Tab id -> number of commands running on it, and until when its trusted input events are still the command's own (CDP input).
  busy = new Map(),
  calmUntil = new Map(),
  // Window id -> when a tab of it was closed or moved out last: Chrome then activates a neighbour by itself.
  removedAt = new Map(),
  // Windows T-Agent made just for a recording (tabs.open with `window`): T-Agent's own, like agentWindowId, for the adoption of "Unmanaged tabs".
  ownWindows = new Set(),
  // Tab id -> { to, at }: the tab was replaced by another id (chrome.tabs.onReplaced) a moment ago, so a later onRemoved of the old id is no close.
  replacedTo = new Map(),
  // Tab id -> { at, how, host, session }: a T-Agent tab the person used (or took out of the group) in the last 10 minutes. Not T-Agent's any more, but a
  // command that names it answers TAB_RELEASED, not "gone" ("Tab ownership" in docs/design/browser-extension.md). Kept in storage.session, at most 50.
  released = new Map(),
  // What `released` knew of a tab that onRemoved dropped a moment ago, for an onReplaced that arrives after it.
  goneReleased = new Map(),
  // Tab id -> when the last command on it ended (the `since_command_ms` of tab.used).
  lastCommandAt = new Map(),
  // Tabs whose pages carry the cover now ("Cover and Take control" in docs/design/browser-extension.md). Kept in storage.session (`covered`), so a
  // restarted worker still knows which pages to take the cover from.
  coverOn = new Set(),
  // Tab id -> what T-Agent knew of a tab that onRemoved dropped a moment ago, for an onReplaced that arrives after it.
  gone = new Map();
let lastTab,
  socket,
  retry = 0,
  retryTimer,
  pingTimer,
  blocked = false,
  status = 'needs pairing',
  // The window T-Agent opens its tabs in, behind the person's windows ("Focus and closing" in docs/design/browser-extension.md).
  agentWindowId = null,
  windowLock = null,
  inflight = 0,
  reloadWanted = false;
const RELOAD_STATE_MS = 2 * 60000;
const RELEASED_MEMORY_MS = 10 * 60000,
  RELEASED_MAX = 50,
  RELEASED_LISTED = 20;
const ready = (async () => {
  const s = await chrome.storage.session.get(['handed', 'owned', 'kept', 'joined', 'agent_window', 'own_windows', 'blocked', 'handovers', 'stops', 'owners', 'activity', 'released', 'covered']);
  // chrome.storage.session is cleared when the extension reloads itself (the bridge's `reload`): the state written just before it comes back.
  let saved = null;
  try {
    saved = (await chrome.storage.local.get(['reload_state'])).reload_state || null;
    if (saved) await chrome.storage.local.remove?.('reload_state');
  } catch {/* No saved state. */}
  const fresh = saved && Date.now() - saved.at < RELOAD_STATE_MS ? saved : {};
  for (const id of [...(s.handed || []), ...(fresh.handed || [])]) handed.add(id);
  for (const id of [...(s.owned || []), ...(fresh.owned || [])]) owned.add(id);
  for (const id of [...(s.kept || []), ...(fresh.kept || [])]) kept.add(id);
  for (const [id, opener] of [...(s.joined || []), ...(fresh.joined || [])]) if (owned.has(id)) joined.set(id, opener);
  agentWindowId = Number.isInteger(s.agent_window) ? s.agent_window : Number.isInteger(fresh.agent_window) ? fresh.agent_window : null;
  for (const id of [...(s.own_windows || []), ...(fresh.own_windows || [])]) if (Number.isInteger(id)) ownWindows.add(id);
  blocked = !!s.blocked;
  for (const id of s.covered || []) if (Number.isInteger(id)) coverOn.add(id);
  for (const [id, entry] of [...(s.released || []), ...(fresh.released || [])]) if (Number.isInteger(id) && entry && Number.isFinite(entry.at)) released.set(id, entry);
  pruneReleased();
  gate.restore(s, fresh);
})();
const persist = () => {
  const done = chrome.storage.session.set({
    released: releasedState(),
    handed: [...handed],
    owned: [...owned],
    kept: [...kept],
    joined: [...joined],
    agent_window: agentWindowId,
    own_windows: [...ownWindows],
    covered: [...coverOn],
    blocked,
    ...gate.snapshot()
  });
  // Every change of who owns a tab goes through here: the cover follows it ("Cover and Take control").
  coverSweep();
  return done;
};
const quiet = (id, ms = 1500) => quietUntil.set(id, Date.now() + ms);
// ---- Released tabs ("Tab ownership" in docs/design/browser-extension.md) ----
function pruneReleased() {
  for (const [id, entry] of released) if (Date.now() - entry.at > RELEASED_MEMORY_MS) released.delete(id);
  while (released.size > RELEASED_MAX) released.delete(released.keys().next().value);
}
function releasedState() {
  pruneReleased();
  return [...released];
}
// The released entry of a tab that is neither owned nor handed now (a tab handed over again is the person's gift, not released).
function releasedOf(id) {
  pruneReleased();
  const entry = released.get(id);
  return entry && !owned.has(id) && !handed.has(id) ? entry : null;
}
// The newest released tab of a session (a command that named no tab and found none).
function releasedOfSession(session) {
  pruneReleased();
  const key = session?.key ?? null;
  let best = null;
  for (const [id, entry] of released) if (entry.session === key && !owned.has(id) && !handed.has(id) && (!best || entry.at >= best.at)) best = entry;
  return best;
}
const releasedError = entry => new Error(`TAB_RELEASED: ${entry.how === 'take-control' ? 'The person took control of this tab' : `The person used this tab (${entry.how}, ${Math.max(0, Math.round((Date.now() - entry.at) / 1000))}s ago)`}, so T-Agent let go of it`);
const sinceCommand = id => lastCommandAt.has(id) ? Math.max(0, Date.now() - lastCommandAt.get(id)) : null;
// The host name of a tab's address (never the path or query), or null.
async function hostOfTab(id) {
  try {
    const t = await chrome.tabs.get(id);
    const u = new URL(t.url || t.pendingUrl || '');
    return /^https?:$/.test(u.protocol) ? u.hostname : null;
  } catch {
    return null;
  }
}
function rememberReleased(id, how, session) {
  released.delete(id);
  released.set(id, {
    at: Date.now(),
    how,
    host: null,
    session
  });
  pruneReleased();
  return released.get(id);
}
// onReplaced: the memory moves to the new id (also when onRemoved of the old id came first). Answers whether it moved something.
function moveReleased(from, to) {
  let entry = released.get(from);
  if (entry) released.delete(from);else {
    const gone = recent(goneReleased, from);
    if (gone) entry = gone.entry;
  }
  goneReleased.delete(from);
  if (!entry) return false;
  released.set(to, entry);
  return true;
}
// ---- The cover ("Cover and Take control" in docs/design/browser-extension.md, extension 1.6.0) ----
// A page of a tab T-Agent controls (owned, handed, kept, joined; not one that is recorded: the person acts there on purpose, and not one that is not
// scriptable) carries the cover of cover.js: the person's own mouse, touch, wheel and key input does not reach the page, and its button "Take control"
// is the way to let the tab go. T-Agent's own input (CDP Input.dispatch*) goes through setInputHook below, which opens the cover's "agent window" in the
// tab for the time of the call, so the same events pass for T-Agent.
const COVER_WINDOW_MS = 2000,
  COVER_LINGER_MS = 80,
  coverChain = new Map(),
  coverWindows = new Map();
// The pages that carry the cover, written at once (a restarted worker must know which pages to take it from).
const persistCovered = () => void chrome.storage.session.set({
  covered: [...coverOn]
}).catch(() => {});
const coverWanted = id => (owned.has(id) || handed.has(id)) && !recordings.has(id);
// Runs paintCover in a tab: every frame (default), the top frame (`top`) or one frame. Always `injectImmediately`: without it Chrome waits for the
// page to finish loading, and the cover (and a command that waits for it) would hang on a slow page, as the page recorder's install notes.
async function coverRun(id, state, {
  top = false,
  frameId = null
} = {}) {
  try {
    await chrome.scripting.executeScript({
      target: frameId !== null ? {
        tabId: id,
        frameIds: [frameId]
      } : top ? {
        tabId: id,
        frameIds: [0]
      } : {
        tabId: id,
        allFrames: true
      },
      func: paintCover,
      args: [state],
      injectImmediately: true
    });
    return true;
  } catch {
    return false;
  }
}
async function coverApply(id, force) {
  await ready;
  if (!coverWanted(id)) {
    if (!coverOn.has(id) && !force) return;
    coverOn.delete(id);
    coverWindows.delete(id);
    await coverRun(id, {
      on: false
    });
    persistCovered();
    return;
  }
  if (coverOn.has(id) && !force) return;
  let t;
  try {
    t = await chrome.tabs.get(id);
  } catch {
    coverOn.delete(id);
    return;
  }
  // A page that cannot be scripted (chrome://, the web store) has no cover.
  if (!scriptable(t.url || t.pendingUrl)) {
    coverOn.delete(id);
    return;
  }
  if (await coverRun(id, {
    on: true
  })) {
    if (!coverOn.has(id)) {
      coverOn.add(id);
      persistCovered();
    }
  }
}
// One sync of a tab at a time (the cover follows ownership, which can flip quickly); `force` paints again even when the tab is known to carry it.
function coverSync(id, {
  force = false
} = {}) {
  const run = (coverChain.get(id) || Promise.resolve()).then(() => coverApply(id, force)).catch(() => {});
  coverChain.set(id, run);
  void run.then(() => coverChain.get(id) === run && coverChain.delete(id));
  return run;
}
// Every tab whose cover is not what its ownership says (called by persist, which every ownership change goes through).
function coverSweep() {
  for (const id of new Set([...owned, ...handed, ...coverOn])) if (coverWanted(id) !== coverOn.has(id)) void coverSync(id);
}
// The worker (re)started or the extension reloaded: every tab it controls gets the cover again (a page of the old extension instance has dead listeners
// that take themselves away at the person's first event).
void ready.then(() => {
  for (const id of new Set([...owned, ...handed, ...coverOn])) void coverSync(id, {
    force: true
  });
}).catch(() => {});
// The agent window ("Cover and Take control"): opened before the first Input call of a command, closed COVER_LINGER_MS after the last one.
async function coverOpenWindow(id) {
  if (!coverOn.has(id)) return;
  const w = coverWindows.get(id);
  if (w) {
    clearTimeout(w.timer);
    w.timer = null;
    if (w.until - Date.now() > COVER_WINDOW_MS / 2) return;
  }
  coverWindows.set(id, {
    until: Date.now() + COVER_WINDOW_MS,
    timer: null
  });
  await coverRun(id, {
    agent_ms: COVER_WINDOW_MS
  });
}
function coverCloseWindow(id) {
  const w = coverWindows.get(id);
  if (!w) return;
  clearTimeout(w.timer);
  w.timer = setTimeout(() => {
    if (coverWindows.get(id) !== w) return;
    coverWindows.delete(id);
    void coverRun(id, {
      agent_ms: 0
    });
  }, COVER_LINGER_MS);
  w.timer.unref?.();
}
setInputHook(async (id, run) => {
  await coverOpenWindow(id);
  try {
    return await run();
  } finally {
    coverCloseWindow(id);
  }
});
// The pill moves out of the way of the point a command is about to click (so a target under it is reached, not refused as T-Agent's own control).
const coverAvoid = (id, point) => coverOn.has(id) && Number.isFinite(point?.x) && Number.isFinite(point?.y) ? coverRun(id, {
  avoid: {
    x: point.x,
    y: point.y
  }
}, {
  top: true
}) : Promise.resolve();
// Hidden for the moment of a screenshot, like the overlay.
const coverHide = (id, hidden) => coverOn.has(id) ? coverRun(id, {
  hidden
}, {
  top: true
}) : Promise.resolve();
const fail = (code, message) => {
  throw new Error(`${code}: ${message}`);
};
function send(message, raw = false) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const payload = raw ? message : redact(message);
  let data = JSON.stringify(payload);
  if (new TextEncoder().encode(data).length > 32 * 1024 * 1024) {
    // Cap large binary/text results while preserving the command's result shape.
    const trim = value => {
      if (!value || typeof value !== 'object') return;
      for (const [key, v] of Object.entries(value)) {
        if (typeof v === 'string' && v.length > 1024 * 1024) {
          value[key] = cut(v, 1024 * 1024).text;
          value.truncated = true;
        } else if (typeof v === 'object') trim(v);
      }
    };
    trim(payload.result || payload.data);
    if (payload.result) payload.result.truncated = true;
    data = JSON.stringify(payload);
    while (new TextEncoder().encode(data).length > 32 * 1024 * 1024) {
      let changed = false;
      const shrink = value => {
        if (!value || typeof value !== 'object') return;
        for (const [key, v] of Object.entries(value)) {
          if (Array.isArray(v) && v.length > 1) {
            value[key] = v.slice(0, Math.ceil(v.length / 2));
            changed = true;
          } else if (typeof v === 'object') shrink(v);
        }
      };
      shrink(payload.result || payload.data);
      if (!changed) {
        if (payload.result) payload.result = {
          truncated: true
        };else return;
      }
      data = JSON.stringify(payload);
    }
  }
  socket.send(data);
}
const event = (name, data) => send({
  type: 'event',
  event: name,
  data
});
// A base line of extension 1.1.0 (kept verbatim by the other packages): the downloads module gets what it needs from the worker once. It
// registers its own chrome.downloads and chrome.tabs listeners and keeps its own state in chrome.storage.session.
initDownloads({
  ready,
  event,
  // A base line of extension 1.2.0 (kept verbatim): a download a command started is paused and the person is asked (gate.askDownload).
  ask: info => (typeof gate.askDownload === 'function' ? gate.askDownload(info) : Promise.resolve('allowed'))
});
// The gate ("The gate: session, site, stop" in docs/design/browser-permissions.md). Its events go out unredacted on purpose: they carry the
// session key, which the redaction rule would take for a secret (the word "session"); the addresses in them are redacted here.
const gateEvents = {
  emit(name, data) {
    const clean = value => value && typeof value === 'object' && typeof value.url === 'string' ? { ...value, url: redactUrl(value.url) } : value;
    send({
      type: 'event',
      event: name,
      data: name.startsWith('approval.') ? { ...data, from: clean(data.from), to: clean(data.to) } : data
    }, true);
  }
};
const gate = createGate({
  siteOf,
  stepOf,
  stepText,
  stepImperative, // a base line of 1.2.0: the text of a decision
  emit: gateEvents.emit,
  onState: (id, state, info) => gateState(id, state, info),
  onChange: () => broadcast(),
  onMute: (id, muted) => {
    const s = captures.get(id);
    if (s) s.muted = muted;
  },
  // The idle timer must not keep a test (or anything) alive.
  setTimer: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h?.unref?.();
    return h;
  },
  clearTimer: h => clearTimeout(h)
});
// The panel, the overlay, the requests to the server: state of this block is read by the gate's callbacks above (at run time, never at load).
const painted = new Set(),
  // Tabs whose overlay is hidden for the moment of a screenshot.
  hiddenOverlay = new Set(),
  panelPorts = new Map(),
  pendingReqs = new Map(),
  sessions = {
    status: 'idle',
    list: [],
    total: 0,
    error: null,
    at: 0
  };
let serverName = null,
  shortcutKeys = 'Alt+Shift+S',
  reqSeq = 0,
  lastPost = 0,
  postTimer = null,
  persistTimer = null;
const scriptable = url => /^https?:\/\//i.test(url || '') && !/^https?:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)(\/|$)/i.test(url);
async function allowed(t) {
  if (!scriptable(t.url || t.pendingUrl)) fail('TAB_NOT_SCRIPTABLE', 'This page cannot be controlled');
  if (handed.has(t.id)) return 'handed';
  if (owned.has(t.id) && joined.has(t.id)) return 'group';
  if (owned.has(t.id) && t.groupId >= 0) {
    const g = await chrome.tabGroups.get(t.groupId);
    if (g.title === 'T-Agent') return 'group';
  }
  fail('TAB_NOT_ALLOWED', 'Hand this tab over using the extension button');
}
// Closes a tab of T-Agent's group. Chrome keeps the group of a closed tab as a saved tab group in the bookmarks bar (it only forgets it when the
// group is emptied by ungrouping), so the tab leaves the group first: no empty "T-Agent" group is left behind ("Focus and closing" in
// docs/design/browser-extension.md).
async function closeTab(id) {
  try {
    await chrome.tabs.ungroup(id);
  } catch {/* Not grouped, or already closed. */}
  await chrome.tabs.remove(id);
}
const sleep = ms => new Promise(done => setTimeout(done, ms));
// A close is checked ("Tab ownership" in docs/design/browser-extension.md): chrome.tabs.remove answers before the tab is gone, and a page can keep
// it open (a beforeunload prompt asking to confirm leaving). The tab is polled for CLOSE_CHECK_MS; a tab that stays gets its beforeunload dialog
// accepted through the debugger (the way page dialogs are answered, "Page dialogs" in "Focus and closing") and is polled again; one that still
// stays goes back into the "T-Agent" group (it was ungrouped for the close) and the answer is TAB_NOT_CLOSED. `grouping` keeps the group changes
// of all this from releasing the tab.
const CLOSE_CHECK_MS = 1500,
  CLOSE_POLL_MS = 50;
async function stillOpen(id, ms) {
  for (const end = Date.now() + ms;;) {
    try {
      await chrome.tabs.get(id);
    } catch {
      return false;
    }
    if (Date.now() >= end) return true;
    await sleep(CLOSE_POLL_MS);
  }
}
// Puts a tab into the "T-Agent" group of its own window (made if there is none). A tab of a window the person made (a joined popup) has no group.
async function joinGroup(t) {
  const groups = await chrome.tabGroups.query({
    title: 'T-Agent',
    windowId: t.windowId
  });
  // A new group needs its window named: without createProperties.windowId Chrome makes it in the "current" window and moves the tab
  // there, out of T-Agent's window into the person's.
  const gid = await chrome.tabs.group({
    tabIds: [t.id],
    ...(groups[0] ? {
      groupId: groups[0].id
    } : {
      createProperties: {
        windowId: t.windowId
      }
    })
  });
  await chrome.tabGroups.update(gid, {
    title: 'T-Agent',
    color: 'blue'
  });
  return gid;
}
async function closeVerified(id) {
  let before = null;
  try {
    before = await chrome.tabs.get(id);
  } catch {/* Gone already. */}
  const wasGrouped = !!before && before.groupId >= 0 && !joined.has(id);
  grouping.add(id);
  try {
    await closeTab(id);
    if (!(await stillOpen(id, CLOSE_CHECK_MS))) return;
    let accepted = false;
    if (!capturing(id)) try {
      // Chrome tells a debugger about a dialog only when it opens, so an open beforeunload prompt is answered directly (page.dialog accept).
      await runAction('page.dialog', id, {
        action: 'accept'
      });
      accepted = true;
    } catch {/* DevTools holds the debugger, or no dialog can be answered. */}
    if (accepted && !(await stillOpen(id, CLOSE_CHECK_MS))) return;
    if (wasGrouped && owned.has(id)) await joinGroup(await chrome.tabs.get(id)).catch(() => {});
    fail('TAB_NOT_CLOSED', 'The page did not close (it may be asking to confirm leaving). Close it in Chrome, or answer the dialog with tcli browser dialog accept');
  } finally {
    grouping.delete(id);
  }
}
async function getTab(id, session = null) {
  await ready;
  // A tab the person used in the last 10 minutes: not T-Agent's any more, and said so (it is not "gone", nor "hand it over").
  if (Number.isInteger(id)) {
    const entry = releasedOf(id);
    if (entry) throw releasedError(entry);
  }
  if (id === undefined) {
    // Another session's tab is not a candidate: not the last tab used, not the person's active tab, not the only one.
    if (lastTab !== undefined && !gate.foreign(lastTab, session)) id = lastTab;else {
      // No tab named and none used before: the person's active tab when it may be used (a handed tab is a clear intent), else the only
      // T-Agent tab there is. With several, a guess could send the command to the wrong page: TAB_AMBIGUOUS.
      for (const t of await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true
      })) try {
        if (gate.foreign(t.id, session)) continue;
        await allowed(t);
        id = t.id;
        break;
      } catch {/* Not allowed. */}
      if (id === undefined) {
        const candidates = [];
        for (const t of await chrome.tabs.query({})) if ((owned.has(t.id) || handed.has(t.id)) && !gate.foreign(t.id, session)) try {
          await allowed(t);
          candidates.push(t);
        } catch {/* Not allowed. */}
        if (candidates.length > 1) fail('TAB_AMBIGUOUS', 'Several T-Agent tabs are open. Pass --tab (see tcli browser tabs)');
        if (candidates.length === 1) id = candidates[0].id;
      }
    }
  }
  if (!Number.isInteger(id)) {
    // Nothing to use: when this session's tab was released a moment ago, that is the reason.
    const entry = releasedOfSession(session);
    if (entry) throw releasedError(entry);
    fail('TAB_NOT_FOUND', 'No controllable tab');
  }
  let t;
  try {
    t = await chrome.tabs.get(id);
  } catch {
    fail('TAB_NOT_FOUND', 'Tab no longer exists');
  }
  await allowed(t);
  lastTab = t.id;
  return t;
}
async function tabInfo(t) {
  return {
    tab_id: t.id,
    window_id: t.windowId,
    url: t.url,
    title: t.title,
    active: t.active,
    how: await allowed(t),
    ...(kept.has(t.id) ? {
      keep: true
    } : {}),
    capturing: capturing(t.id),
    recording_id: recordings.get(t.id)?.id || null
  };
}
// One call of the page script. `meta` (a command's) adds what the gate needs: the checkpoint of Stop before the script starts, and the site
// guard of the tab, which the script checks against its own `location` ("The page script checks again" in docs/design/browser-permissions.md).
const GUARD_FREE = new Set(['invalidate', 'annotate.clear']);
// The site test the MAIN-world scripts run first: the page's own location is on one of the sites (keys such as https://acme.example; the port counts
// for IP addresses and single-label hosts only, as in the site key). The same rule is in the guard at the start of pageAction (page.js).
const GUARD_TEST = `(keys => keys.some(k => { try { const u = new URL(k), h = u.hostname, l = location.hostname; const ip = /^[\\d.]+$/.test(h) || h.includes(':') || !h.includes('.'); return location.protocol === u.protocol && (l === h || l.endsWith('.' + h)) && (!ip || location.port === u.port); } catch { return false; } }))`;
async function pageCall(id, method, p = {}, meta = null) {
  meta?.check?.();
  await allowed(await chrome.tabs.get(id));
  meta?.check?.();
  const guardKeys = meta && !GUARD_FREE.has(method) ? gate.guardOf(id) : null;
  const boundGuard = meta && !GUARD_FREE.has(method) ? meta.guard : null;
  const guard = guardKeys || boundGuard ? { ...(guardKeys || {}), ...(boundGuard || {}) } : null;
  try {
    const [r] = await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: pageAction,
      args: [method, guard ? { ...p, __guard: guard } : p]
    });
    if (!r.result?.ok) throw new Error(r.result?.error || 'INTERNAL: Page script returned no result');
    return r.result.result;
  } catch (e) {
    if (/^(REF_NOT_FOUND|ELEMENT_NOT_FOUND|ELEMENT_NOT_INTERACTABLE|UNKNOWN_METHOD|BAD_PARAMS|SITE_NOT_ALLOWED|STOPPED_BY_USER|TARGET_CHANGED|EXPECT_MISMATCH):/.test(e.message)) throw e;
    throw new Error(`BAD_PARAMS: ${e.message}`);
  }
}
const page = (id, method, p = {}) => pageCall(id, method, p);
// The badge: REC has priority; then, with a server that binds sessions, the tab's state (blue while working, orange ! while waiting for the
// person, red while stopped); else ON for a handed tab.
const BADGES = {
  working: ['ON', '#1e88e5'],
  paused: ['!', '#ef6c00'],
  waiting: ['!', '#ef6c00'],
  stopped: ['STOP', '#c62828']
};
async function badge(id) {
  const [text, color] = recordings.has(id) ? ['REC', '#b3261e'] : gate.conn.on && BADGES[gate.stateOf(id)] || [handed.has(id) ? 'ON' : '', '#40566b'];
  await chrome.action.setBadgeText({
    tabId: id,
    text
  }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({
    tabId: id,
    color
  }).catch(() => {});
  // The panel shows "Mark this step" while its tab records.
  broadcast();
}
// The address a recorded tab shows now: r.url for the tab the recording started in, r.tabs for the tabs it opened.
const urlOf = (r, id) => id === r.main ? r.url : r.tabs.get(id)?.url;
function setUrl(r, id, url) {
  if (id === r.main) r.url = url;else if (r.tabs.has(id)) r.tabs.get(id).url = url;
}
// The text of a mark: one line, at most MARK_MAX characters ("Marks" in docs/design/browser-extension.md).
const MARK_MAX = 200;
function markText(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) fail('BAD_PARAMS', 'A mark needs a text');
  if ([...text].length > MARK_MAX) fail('BAD_PARAMS', `A mark is at most ${MARK_MAX} characters`);
  return text;
}
function item(id, kind, data) {
  const r = recordings.get(id);
  if (!r) return;
  // A paused tab is at another site than its handover: nothing of it goes into a recording.
  if (gate.mutes(id)) return;
  if (kind === 'dom' && !r.dom) return;
  const safe = redact(data);
  const seq = ++r.count;
  r.queue.push({
    ...safe,
    seq,
    at: Number.isFinite(safe.at) ? safe.at : Date.now(),
    kind,
    tab_id: id,
    // The tab of the item: a recording follows the tabs its page opens, so its items come from several tabs.
    tab: id,
    url: safe.url || urlOf(r, id)
  });
  if (r.queue.length >= 200) flush(r);
  if (r.frames && frameWorthy(kind, safe)) frameAfter(id, r, seq, kind);
}
// Pictures of a recording ("Pictures of a recording" in docs/design/browser-extension.md): a picture is taken a moment after a frame-worthy
// item, once the command on the tab ended and the page loaded; a newer item on the same tab before that replaces the wait, so a burst of
// clicks gets one picture. One picture at a time per recording (f.chain); `final` (the recording stops) takes the waiting ones at once.
function frameAfter(id, r, seq, kind) {
  const f = r.frames;
  // A menu or dialog that appeared: no picture when one is already waiting for this tab (it will show the menu too) or was taken a moment
  // ago; the pictures of actions are not limited this way.
  if (kind === 'dom' && (f.pending.has(id) || Date.now() - (f.lastAt || 0) < FRAME.menuGapMs)) return;
  clearTimeout(f.pending.get(id)?.timer);
  const entry = {
    seq,
    kind
  };
  entry.timer = setTimeout(() => void takeFrame(id, r, entry), kind === 'nav' ? FRAME.navDelayMs : FRAME.delayMs);
  f.pending.set(id, entry);
}
function takeFrame(id, r, entry) {
  const f = r.frames;
  if (f.pending.get(id) === entry) f.pending.delete(id);
  f.chain = f.chain.then(async () => {
    if (recordings.get(id) !== r) return;
    if (f.count >= f.max) {
      if (!f.capped) item(id, 'frame', {
        for_seq: entry.seq,
        skipped: 'limit'
      });
      f.capped = true;
      return;
    }
    for (const end = Date.now() + (entry.final ? 1500 : FRAME.settleMs); Date.now() < end;) {
      const t = await chrome.tabs.get(id).catch(() => null);
      if (!t) return;
      if ((entry.final || !(busy.get(id) > 0)) && t.status === 'complete') break;
      await new Promise(done => setTimeout(done, 100));
    }
    if (recordings.get(id) !== r) return;
    const shot = await framePicture(id, {
      cdp,
      executeScript: injection => chrome.scripting.executeScript(injection),
      debuggerOn: captures.has(id)
    });
    if (recordings.get(id) !== r) return;
    if (!shot.skipped && f.bytes + shot.bytes > FRAME.totalBytes) {
      if (!f.capped) item(id, 'frame', {
        for_seq: entry.seq,
        skipped: 'limit'
      });
      f.capped = true;
      return;
    }
    if (!shot.skipped) {
      f.lastAt = Date.now();
      f.count++;
      f.bytes += shot.bytes;
    }
    item(id, 'frame', {
      for_seq: entry.seq,
      ...shot
    });
  }).catch(() => {});
  return f.chain;
}
// The pictures still waiting when a recording (or one of its tabs) stops are taken now.
async function settleFrames(r, ids) {
  if (!r.frames) return;
  for (const id of ids) {
    const entry = r.frames.pending.get(id);
    if (!entry) continue;
    clearTimeout(entry.timer);
    entry.final = true;
    void takeFrame(id, r, entry);
  }
  await r.frames.chain;
}
function flush(r) {
  while (r.queue.length) {
    const batch = [];
    let bytes = 0;
    while (r.queue.length && batch.length < 200) {
      const next = r.queue[0],
        size = new TextEncoder().encode(JSON.stringify(next)).length;
      if (batch.length && bytes + size > 28 * 1024 * 1024) break;
      batch.push(r.queue.shift());
      bytes += size;
    }
    event('record.items', {
      recording_id: r.id,
      items: batch
    });
  }
}
// The network items of a recording, after its filters ("Recording" in docs/design/browser-extension.md): a request of a type outside
// `types` keeps its item but loses its bodies (`body_omitted: 'type'`), or is dropped with `drop_other_types`; bodies over `max_body_bytes`
// are cut (`body_truncated: true`; `body_bytes` / `post_data_bytes` keep the size before the cut).
const cutBase64 = (b64, bytes) => b64.slice(0, Math.floor(bytes / 3) * 4);
export function shapeNetwork(r, kind, data) {
  if (kind === 'request') return !r.types || r.types.has(String(data.type || '').toLowerCase()) || !r.dropOthers ? data : null;
  const wanted = !r.types || r.types.has(kind === 'ws' ? 'websocket' : String(data.type || '').toLowerCase());
  if (!wanted && r.dropOthers) return null;
  if (wanted && r.maxBody === null) return data;
  const out = { ...data };
  const fit = (holder, key, flag) => {
    if (typeof holder[key] !== 'string') return;
    const c = cut(holder[key], r.maxBody);
    if (c.truncated) {
      holder[key] = c.text;
      holder[flag] = true;
    }
  };
  if (kind === 'ws') {
    if (wanted) fit(out, 'data', 'truncated');else {
      delete out.data;
      out.body_omitted = 'type';
    }
    return out;
  }
  out.request = { ...data.request };
  out.response = { ...data.response };
  if (Array.isArray(data.frames)) out.frames = data.frames.map(f => ({ ...f }));
  if (!wanted) {
    delete out.request.post_data;
    delete out.response.body;
    delete out.response.body_base64;
    if (out.frames) for (const f of out.frames) delete f.data;
    out.body_omitted = 'type';
    return out;
  }
  fit(out.request, 'post_data', 'post_data_truncated');
  fit(out.response, 'body', 'body_truncated');
  if (typeof out.response.body_base64 === 'string' && out.response.body_base64.length > Math.ceil(r.maxBody / 3) * 4) {
    out.response.body_base64 = cutBase64(out.response.body_base64, r.maxBody);
    out.response.body_truncated = true;
  }
  if (out.frames) for (const f of out.frames) fit(f, 'data', 'truncated');
  return out;
}
setCaptureEmitter((id, kind, data) => {
  const r = recordings.get(id);
  if (!r) return;
  if (['request', 'response', 'ws'].includes(kind)) {
    if (!r.network) return;
    data = shapeNetwork(r, kind, data);
    if (!data) return;
  }
  item(id, kind, data);
});
// What keeps the debugger on a tab for good: a recording, or a net capture the person started. The quiet timer of a kept short attach leaves such a tab alone.
setHeldCheck(id => recordings.has(id) || !!captures.get(id)?.manual);
// A stopped service worker leaves no timer behind, but Chrome may keep the debugger attached to the tabs it had (the yellow bar stays), and this
// worker has no record of them: at start it lets go of every tab it does not track. A tab that another debugger (DevTools) holds is not ours,
// so the detach only fails there. Recordings and captures live in memory, so none of them survives a restart.
async function letGoOfStaleDebuggers() {
  let targets = [];
  try {
    targets = await chrome.debugger.getTargets();
  } catch {/* No such API call (tests), or no permission. */}
  for (const t of targets) {
    if (!t.attached || !Number.isInteger(t.tabId) || captures.has(t.tabId)) continue;
    try {
      await chrome.debugger.detach({
        tabId: t.tabId
      });
    } catch {/* Not ours. */}
  }
}
void letGoOfStaleDebuggers();
// A recorded tab committed a new document (or reached DOMContentLoaded): the page recorder goes in at once, so the DOM changes and the
// person's actions of the first load are recorded too. installRecorder is a no-op when it already runs for this recording.
setPageListener((id, event, url) => {
  if (!recordings.has(id) || !owned.has(id) && !handed.has(id)) return;
  if (event === 'commit' && !scriptable(url)) return;
  void install(id, true, event === 'commit' ? 'debugger' : 'dom').catch(() => {});
});
// Where the debugger is not attached in time (a tab the recorded page opened) or its event is late, the browser's own report of the new document
// starts the page recorder: a main frame of a recorded tab committed. Named by documentId, so it goes into exactly that document.
chrome.webNavigation?.onCommitted?.addListener(d => {
  if (d.frameId !== 0 || !recordings.has(d.tabId) || !owned.has(d.tabId) && !handed.has(d.tabId) || !scriptable(d.url)) return;
  void ensureRecorder(d.tabId, 'commit', {
    documentId: d.documentId
  });
});
// One tab leaves its recording: its page recorder stops and the debugger detaches (unless `net start` runs there).
async function untrack(id) {
  try {
    await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: () => globalThis.__tagentRecorder?.stop()
    });
  } catch {/* Navigated or closed. */}
  if (!captures.get(id)?.manual) await detach(id);
  await badge(id);
  // A tab that left its recording is covered again (a recorded tab has no cover).
  void coverSync(id);
}
// Stops the recording that tab `id` is in. A tab the recorded page opened only leaves the recording (it closed, went to a page that
// cannot be recorded, the debugger left it): the recording goes on in its other tabs. `all: true` (record.stop) stops it in every tab.
async function stopRecord(id, reason, {
  all = false
} = {}) {
  const r = recordings.get(id);
  if (!r) return null;
  if (reason !== 'tab closed') await settleFrames(r, id !== r.main && !all ? [id] : [r.main, ...r.tabs.keys()]);
  if (recordings.get(id) !== r) return null;
  if (id !== r.main && !all) {
    if (reason === 'tab closed') item(id, 'tab', {
      action: 'closed',
      tab: id,
      opener: r.tabs.get(id)?.opener ?? null
    });
    recordings.delete(id);
    r.tabs.delete(id);
    await untrack(id);
    return null;
  }
  const ids = [r.main, ...r.tabs.keys()];
  for (const tab of ids) recordings.delete(tab);
  r.tabs.clear();
  clearInterval(r.timer);
  flush(r);
  for (const tab of ids) await untrack(tab);
  watchEarly();
  if (reason) event('record.stopped', {
    recording_id: r.id,
    reason
  });
  maybeReload();
  return {
    recording_id: r.id,
    items: r.count,
    duration_ms: Date.now() - r.started
  };
}
async function release(id) {
  await stopRecord(id, 'taken back');
  await detach(id);
  handed.delete(id);
  owned.delete(id);
  joined.delete(id);
  kept.delete(id);
  released.delete(id);
  gate.forget(id);
  await persist();
  await badge(id);
  event('tab.released', {
    tab_id: id
  });
}
// Puts the page recorder into the current document of tab `id` (`documentId`: exactly that document, so a script that comes late never lands
// in the document that is going away). Answers { state: 'started' | 'present', ready_state } or null when no recording runs there. `via` names the
// path in the recording's `recorder` item.
async function install(id, immediate = false, via = null, documentId = null) {
  const r = recordings.get(id);
  if (!r) return null;
  const [done] = await chrome.scripting.executeScript({
    target: documentId ? {
      tabId: id,
      documentIds: [documentId]
    } : {
      tabId: id
    },
    func: installRecorder,
    args: [r.id, {
      dom: r.dom,
      ...(via ? {
        via
      } : {})
    }],
    ...(immediate ? {
      injectImmediately: true
    } : {})
  });
  return done?.result ?? null;
}
// The page recorder goes in at once and is checked: executeScript fails while a tab has no document yet or while it swaps its document, so the
// install is tried again (every `gap` ms, `tries` times) until it answers. Answers what install answers, or null when it never got in
// ("Early actions" in docs/design/browser-recording.md).
async function ensureRecorder(id, via, {
  documentId = null,
  tries = 8,
  gap = 100
} = {}) {
  for (let n = 0; n < tries; n++) {
    if (!recordings.has(id)) return null;
    try {
      const done = await install(id, true, via, n === 0 ? documentId : null);
      if (done) return done;
    } catch {/* No document to script yet, or it went away. */}
    await new Promise(r => setTimeout(r, gap));
  }
  return null;
}
// The options of record.start and of tabs.open's `record`, checked. `types` are CDP resource types (Document, XHR, Fetch, Script, ...), any case.
function recordOptions(p) {
  for (const key of ['network', 'dom', 'bodies', 'drop_other_types', 'frames']) if (p[key] !== undefined && typeof p[key] !== 'boolean') fail('BAD_PARAMS', `${key} must be true or false`);
  const o = {
    network: p.network ?? true,
    dom: p.dom ?? true,
    bodies: p.bodies ?? true,
    types: null,
    dropOthers: false,
    maxBody: null
  };
  if (p.types !== undefined) {
    if (!Array.isArray(p.types) || !p.types.length || p.types.length > 32 || p.types.some(type => typeof type !== 'string' || !/^[A-Za-z]{1,32}$/.test(type))) fail('BAD_PARAMS', 'types must be a list of resource types such as XHR, Fetch, Document');
    o.types = new Set(p.types.map(type => type.toLowerCase()));
  }
  if (p.drop_other_types) {
    if (!o.types) fail('BAD_PARAMS', 'drop_other_types needs types');
    o.dropOthers = true;
  }
  if (p.max_body_bytes !== undefined) {
    if (!Number.isInteger(p.max_body_bytes) || p.max_body_bytes < 0) fail('BAD_PARAMS', 'max_body_bytes must be a non-negative integer');
    o.maxBody = Math.min(p.max_body_bytes, 2097152);
  }
  if (p.max_frames !== undefined) {
    if (!p.frames) fail('BAD_PARAMS', 'max_frames needs frames');
    if (!Number.isInteger(p.max_frames) || p.max_frames < 1 || p.max_frames > FRAME.maxFrames) fail('BAD_PARAMS', `max_frames must be a whole number from 1 to ${FRAME.maxFrames}`);
  }
  o.frames = p.frames ? p.max_frames ?? FRAME.defaultFrames : null;
  return o;
}
// Starts a recording of tab `id` (attaching the debugger). `inject: false` when the tab has no page yet (tabs.open with `record`): the
// recorder then goes in when the first document commits (setPageListener).
async function startRecording(id, p, url, {
  inject = true
} = {}) {
  if (recordings.has(id)) fail('BAD_PARAMS', 'Recording already running');
  const o = recordOptions(p);
  const fresh = !capturing(id);
  // A capture that `net start` runs keeps its own body rules; the recording's filters then apply to its items only (shapeNetwork).
  await attach(id, {
    bodies: o.bodies,
    ...(fresh ? {
      body_types: o.types ? [...o.types] : null,
      ...(o.maxBody !== null ? {
        max_body_bytes: o.maxBody
      } : {})
    } : {})
  });
  const r = {
    id: `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`,
    started: Date.now(),
    count: 0,
    queue: [],
    url,
    // The tab the recording started in, and the tabs it opened that joined it (tab id -> { url, opener }); `opened` counts every tab that
    // joined, for the limit of MAX_RECORDING_TABS.
    main: id,
    tabs: new Map(),
    opened: 0,
    dom: o.dom,
    network: o.network,
    types: o.types,
    dropOthers: o.dropOthers,
    maxBody: o.maxBody,
    // --frames: the pictures taken (count, bytes), the waits per tab, and the one picture being taken (chain).
    frames: o.frames ? {
      max: o.frames,
      count: 0,
      bytes: 0,
      capped: false,
      pending: new Map(),
      chain: Promise.resolve()
    } : null,
    options: {
      network: o.network,
      dom: o.dom,
      bodies: o.bodies,
      types: o.types ? [...o.types] : null,
      drop_other_types: o.dropOthers,
      max_body_bytes: o.maxBody,
      ...(o.frames ? {
        frames: true,
        max_frames: o.frames
      } : {})
    }
  };
  recordings.set(id, r);
  // A recorded tab has no cover: the person acts in the page on purpose. The cover is gone before the start is answered, so what the person types
  // first is recorded ("Early actions" in docs/design/browser-recording.md).
  await coverSync(id);
  watchEarly();
  r.timer = setInterval(() => flush(r), 1000);
  if (inject) try {
    // Immediately: a page that is still loading would otherwise make the recorder wait for its load event.
    await install(id, true, 'start');
  } catch (e) {
    await stopRecord(id);
    throw e;
  }
  await badge(id);
  return r;
}
// A recording follows the tabs and windows its page opens ("A recording follows the windows the page opens" in
// docs/design/browser-extension.md): a tab whose opener is a recorded tab joins the same recording at once (chrome.tabs.onCreated with
// openerTabId, chrome.webNavigation.onCreatedNavigationTarget for popup windows, which Chrome reports without an opener tab), with the
// debugger attached before its first document commits where Chrome allows it. It stays where Chrome put it, is owned (closed by the same
// rules, kept when the person uses it) and its items carry its `tab`. At most MAX_RECORDING_TABS tabs per recording, popups of popups included.
const MAX_RECORDING_TABS = 10;
const RECORDER_WAIT_MS = 3000;
const joinable = url => !url || url === 'about:blank' || scriptable(url);
function join(sourceId, id, url) {
  const r = recordings.get(sourceId);
  if (!r || !Number.isInteger(id) || recordings.has(id) || owned.has(id) || handed.has(id) || !joinable(url)) return;
  if (r.opened >= MAX_RECORDING_TABS - 1) {
    if (!r.capped) item(sourceId, 'tab', {
      action: 'opened',
      tab: id,
      opener: sourceId,
      url: url || 'about:blank',
      recorded: false,
      reason: `at most ${MAX_RECORDING_TABS} tabs per recording`
    });
    r.capped = true;
    return;
  }
  // Synchronous up to here, so the two events of the same new tab join it once.
  r.opened++;
  recordings.set(id, r);
  void coverSync(id);
  r.tabs.set(id, {
    url: url || 'about:blank',
    opener: sourceId,
    // Until the debugger is attached, chrome.webRequest records the tab's requests (earlyRequest).
    gap: true
  });
  owned.add(id);
  joined.set(id, sourceId);
  // A tab a handed tab's recorded page opened is bound like it (same session, same sites).
  gate.inherit(sourceId, id);
  // A popup window takes the focus by itself: that activation is the page's, not the person's.
  quiet(id, 3000);
  item(id, 'tab', {
    action: 'opened',
    tab: id,
    opener: sourceId,
    url: url || 'about:blank'
  });
  event('tab.opened', {
    tab_id: id,
    opener_tab_id: sourceId,
    recording_id: r.id,
    url: url || 'about:blank'
  });
  for (const [kind, d] of early.get(id) || []) earlyRequest(kind, d);
  early.delete(id);
  // The first document may be there before the debugger is ("Early actions" in docs/design/browser-recording.md): the page recorder does not wait
  // for the attach (the browser's report of the commit, onCommitted above, covers every document after this call).
  void chrome.tabs.get(id).then(t => scriptable(t.url) && ensureRecorder(id, 'join')).catch(() => {});
  void (async () => {
    await persist();
    try {
      await attach(id, {
        bodies: r.options.bodies,
        ...(!capturing(id) ? {
          body_types: r.types ? [...r.types] : null,
          ...(r.maxBody !== null ? {
            max_body_bytes: r.maxBody
          } : {})
        } : {})
      });
    } catch {/* DevTools on that tab, or it closed: its page recorder still records it. */}
    const state = r.tabs.get(id);
    if (state && captures.has(id)) state.gap = false;
    if (recordings.get(id) !== r) {
      if (!captures.get(id)?.manual) await detach(id);
      return;
    }
    await badge(id);
    // The document may have committed before the debugger was there: the recorder goes in now (a no-op when it already runs).
    const t = await chrome.tabs.get(id).catch(() => null);
    if (t && scriptable(t.url)) await ensureRecorder(id, 'join');
  })().catch(() => {});
}
// The first requests of an opened tab: Chrome often starts its first document (and the fetches of that page) before the debugger can attach,
// and no CDP command of the opener reaches a popup (Target.setAutoAttach on the opener reports frames and workers, not new windows). Until
// the debugger is attached, chrome.webRequest records them: a request and a response item with `via: 'webRequest'`, headers redacted as
// always, no bodies (`body_omitted: 'early'`). Events of tabs no recording knows yet wait EARLY_MS (they can come before tabs.onCreated).
// The listeners exist only while a recording runs (watchEarly), so the worker is never woken for the requests of the browser.
const EARLY_MS = 3000;
const early = new Map(),
  earlyIds = new Map();
const WR_TYPES = {
  main_frame: 'Document',
  sub_frame: 'Document',
  stylesheet: 'Stylesheet',
  script: 'Script',
  image: 'Image',
  font: 'Font',
  xmlhttprequest: 'Fetch',
  ping: 'Ping',
  media: 'Media',
  websocket: 'WebSocket'
};
const headerObject = list => Object.fromEntries((list || []).filter(h => h?.name).map(h => [h.name, h.value ?? '']));
function earlyRequest(kind, d) {
  const r = recordings.get(d.tabId),
    state = r?.tabs.get(d.tabId);
  if (!state) {
    if (recordings.has(d.tabId)) return;
    if (recordings.size && Number.isInteger(d.tabId) && d.tabId >= 0 && kind === 'request' || early.has(d.tabId)) {
      const list = early.get(d.tabId) || [];
      if (!list.length) setTimeout(() => early.delete(d.tabId), EARLY_MS);
      if (list.length < 50 && early.size < 20) list.push([kind, d]);
      if (list.length) early.set(d.tabId, list);
    }
    return;
  }
  const reqId = `wr-${d.requestId}`;
  // A request that started in the gap is finished here too; one that started after the debugger came is the debugger's.
  if (kind === 'request' ? !state.gap : earlyIds.get(reqId) !== d.tabId) return;
  if (!r.network) return;
  const base = {
    req_id: reqId,
    method: d.method,
    url: d.url,
    type: d.type === 'xmlhttprequest' && r.types?.has('xhr') && !r.types.has('fetch') ? 'XHR' : WR_TYPES[d.type] || 'Other',
    via: 'webRequest'
  };
  let data;
  if (kind === 'request') {
    earlyIds.set(reqId, d.tabId);
    data = {
      ...base,
      at: Math.round(d.timeStamp || Date.now()),
      status: 0
    };
  } else {
    earlyIds.delete(reqId);
    data = {
      ...base,
      status: d.statusCode || 0,
      request: {
        headers: {}
      },
      response: {
        headers: headerObject(d.responseHeaders),
        mime: String(headerObject(d.responseHeaders)['content-type'] || headerObject(d.responseHeaders)['Content-Type'] || '').split(';')[0]
      },
      from_cache: !!d.fromCache,
      body_omitted: 'early',
      ...(kind === 'failed' ? {
        failed: String(d.error || 'failed')
      } : {})
    };
  }
  data = shapeNetwork(r, kind === 'request' ? 'request' : 'response', data);
  if (data) item(d.tabId, kind === 'request' ? 'request' : 'response', data);
}
const onEarlyRequest = d => earlyRequest('request', d),
  onEarlyDone = d => earlyRequest('response', d),
  onEarlyFailed = d => earlyRequest('failed', d);
let earlyOn = false;
function watchEarly() {
  const wr = chrome.webRequest;
  if (!wr || earlyOn === recordings.size > 0) return;
  earlyOn = recordings.size > 0;
  const filter = {
    urls: ['<all_urls>']
  };
  if (earlyOn) {
    wr.onBeforeRequest.addListener(onEarlyRequest, filter);
    wr.onCompleted.addListener(onEarlyDone, filter, ['responseHeaders']);
    wr.onErrorOccurred.addListener(onEarlyFailed, filter);
  } else {
    wr.onBeforeRequest.removeListener(onEarlyRequest);
    wr.onCompleted.removeListener(onEarlyDone);
    wr.onErrorOccurred.removeListener(onEarlyFailed);
    early.clear();
    earlyIds.clear();
  }
}
chrome.tabs.onCreated?.addListener(tab => {
  if (Number.isInteger(tab?.openerTabId) && recordings.has(tab.openerTabId)) join(tab.openerTabId, tab.id, tab.pendingUrl || tab.url);
});
chrome.webNavigation?.onCreatedNavigationTarget?.addListener(d => {
  if (recordings.has(d.sourceTabId)) join(d.sourceTabId, d.tabId, d.url);
});
// Actions of tcli commands in a recording ("Recording" in docs/design/browser-extension.md): one item per command, source 'agent',
// emitted before the action so the requests it causes come after it. The page recorder leaves out the events the command causes:
// agentWindow marks the tab's isolated world for `ms` milliseconds (page.js installRecorder reads __tagentAgentUntil).
const CONSOLE_LEVELS = ['log', 'info', 'warn', 'warning', 'error', 'debug', 'dialog'];
const AGENT_KINDS = {
  'input.click': 'click',
  'input.type': 'input',
  'input.press': 'key',
  'input.paste': 'input',
  'input.select': 'change',
  'input.hover': 'hover',
  'input.scroll': 'scroll'
};
function agentWindow(ms) {
  globalThis.__tagentAgentUntil = Date.now() + ms;
}
async function markAgent(id, ms) {
  try {
    await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: agentWindow,
      args: [ms]
    });
  } catch {/* A new document is loading. */}
}
const brief = d => d ? d.recorded || {
  tag: d.tag,
  role: d.role,
  name: d.name,
  selector: d.selector,
  rect: d.rect,
  ...(d.type ? {
    type: d.type
  } : {}),
  ...(d.sensitive ? {
    sensitive: true
  } : {})
} : undefined;
const hidden = target => !!(target && (target.sensitive || String(target.type || '').toLowerCase() === 'password'));
function agentItem(id, method, p, target) {
  if (!recordings.has(id) || !AGENT_KINDS[method]) return;
  const data = {
    source: 'agent',
    command: method,
    ...(target ? {
      target
    } : {})
  };
  if (method === 'input.click') Object.assign(data, {
    button: p.button || 'left',
    count: p.count ?? 1
  });
  if (method === 'input.type') Object.assign(data, {
    value: hidden(target) ? `<redacted:${p.text.length}>` : p.text,
    ...(p.clear ? {
      clear: true
    } : {}),
    ...(p.submit ? {
      submit: true
    } : {})
  });
  // A printable key without Control or Meta may be a character of a password: kept as its length only, like typed text in a secret field.
  // A paste is a typed value too: its text (its html is only counted), redacted for a secret field.
  if (method === 'input.paste') Object.assign(data, {
    value: hidden(target) ? `<redacted:${String(p.text ?? '').length}>` : String(p.text ?? ''),
    paste: true,
    ...(typeof p.html === 'string' ? {
      html_length: p.html.length
    } : {})
  });
  if (method === 'input.press') data.key = p.key.length === 1 && !(p.modifiers || []).some(m => m === 'Control' || m === 'Meta') ? '<redacted:1>' : p.key;
  if (method === 'input.select') data.values = hidden(target) ? p.values.map(v => `<redacted:${String(v).length}>`) : p.values;
  if (method === 'input.scroll') Object.assign(data, {
    dx: p.dx ?? 0,
    dy: p.dy ?? 600
  });
  if (p.modifiers?.length) data.modifiers = p.modifiers;
  item(id, AGENT_KINDS[method], data);
}
async function waitLoaded(id, timeout = 15000, meta = null) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    meta?.check?.();
    const t = await chrome.tabs.get(id);
    if (t.status === 'complete') return t;
    await new Promise(r => setTimeout(r, 50));
  }
  fail('TIMEOUT', 'Navigation timed out');
}
// Back and forward. Chrome's own back skips history entries that were left without a user gesture (its history
// manipulation intervention), and every navigation the extension starts (a click, a submit, tabs.navigate) is one, so
// chrome.tabs.goBack often answers "Cannot find a next page in history" while the page's own history still has the
// page. Then the step is taken inside the page with history.back() / history.forward(), which does not skip, and it
// counts once the tab starts loading or its URL changes. Nothing within HISTORY_STEP_MS: there is no such page.
const HISTORY_STEP_MS = 3000;
async function historyStep(id, action, meta = null) {
  meta?.check?.();
  try {
    if (action === 'back') await chrome.tabs.goBack(id);else await chrome.tabs.goForward(id);
    return;
  } catch {}
  const { url } = await chrome.tabs.get(id);
  meta?.check?.();
  await chrome.scripting.executeScript({
    target: {
      tabId: id
    },
    world: 'MAIN',
    func: step => {
      if (step === 'back') history.back();else history.forward();
    },
    args: [action]
  });
  const start = Date.now();
  while (Date.now() - start < HISTORY_STEP_MS) {
    meta?.check?.();
    const t = await chrome.tabs.get(id);
    if (t.status === 'loading' || t.url !== url) return;
    await new Promise(r => setTimeout(r, 50));
  }
  fail('BAD_PARAMS', action === 'back' ? 'There is no earlier page in this tab' : 'There is no later page in this tab');
}
const modifiers = p => (p.modifiers || []).reduce((n, m) => n | ({
  Alt: 1,
  Control: 2,
  Meta: 4,
  Shift: 8
}[m] || 0), 0);
// The tab of a command that opened a page with a recording, while it still shows about:blank: tabInfo needs a scriptable page.
async function waitCommitted(id, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const t = await chrome.tabs.get(id);
    if (scriptable(t.url)) return t;
    await new Promise(r => setTimeout(r, 50));
  }
  return chrome.tabs.get(id);
}
// T-Agent's own window for the tabs it opens: one normal window, created behind the person's windows without the focus (never minimized, so its
// pages are drawn), reused while it holds a tab T-Agent owns. Chrome closes it when its last tab closes; T-Agent never closes a window itself.
async function reusableWindow() {
  if (!Number.isInteger(agentWindowId)) return null;
  try {
    const w = await chrome.windows.get(agentWindowId, {
      populate: true
    });
    if (w.type === 'normal' && (w.tabs || []).some(t => owned.has(t.id))) return w.id;
  } catch {/* Closed. */}
  return null;
}
// A new tab of T-Agent in that window (owned at once, so a second open waiting on the lock reuses the window). Never active, never focused.
// `own` ('front' or 'back', tabs.open with `window`): a new window just for this tab, a recording's own window ("The recording's own
// window" in docs/design/browser-extension.md), focused for 'front'. It is never T-Agent's shared window, so no later open reuses it, and
// Chrome closes it with its last tab.
function agentTab(url, own = null) {
  const run = async () => {
    const windowId = own ? null : await reusableWindow();
    let t;
    if (own) {
      const w = await chrome.windows.create({
        url,
        focused: own === 'front',
        state: 'normal'
      });
      t = w.tabs?.[0] || (await chrome.tabs.query({
        windowId: w.id
      }))[0];
      if (!t) fail('INTERNAL', 'The new window has no tab');
      ownWindows.add(w.id);
    } else if (windowId !== null) t = await chrome.tabs.create({
      windowId,
      url,
      active: false
    });else {
      const w = await chrome.windows.create({
        url,
        focused: false,
        state: 'normal'
      });
      agentWindowId = w.id;
      t = w.tabs?.[0] || (await chrome.tabs.query({
        windowId: w.id
      }))[0];
      if (!t) fail('INTERNAL', 'The new window has no tab');
    }
    quiet(t.id);
    owned.add(t.id);
    await persist();
    return t;
  };
  const next = (windowLock || Promise.resolve()).then(run, run);
  windowLock = next.catch(() => {});
  return next;
}
// Brings a tab to the front: only for a command that asks for it (tabs.activate, tabs.open with `active`).
async function show(id, windowId) {
  quiet(id);
  await chrome.tabs.update(id, {
    active: true
  });
  await chrome.windows.update(windowId, {
    focused: true
  });
}
// The person used a T-Agent tab (activated it, or clicked or typed in it). Since extension 1.6.0 that releases nothing ("Cover and Take control" in
// docs/design/browser-extension.md): the person cannot take a tab away from T-Agent by using it, and the cover keeps their input from the page. The
// one exception is a recorded tab (the person's actions are what a recording is for, and it has no cover): it stays T-Agent's but becomes kept, never
// closed automatically (`tab.used { kept: true }`). Inside a command's own input (CDP events are trusted too) nothing happens.
export async function userUsed(id, how) {
  await ready;
  if (!owned.has(id) || handed.has(id) || grouping.has(id)) return false;
  if (busy.get(id) || Date.now() < (calmUntil.get(id) || 0)) return false;
  if (!recordings.has(id) || kept.has(id)) return false;
  const since = sinceCommand(id);
  kept.add(id);
  const host = await hostOfTab(id);
  await persist();
  event('tab.used', {
    tab_id: id,
    how,
    host,
    since_command_ms: since,
    kept: true
  });
  return true;
}
// The person pressed "Take control" on the cover of a tab (cover.js, a trusted click): the one way to let a tab of T-Agent go, besides taking it out of
// its group or window and Take back in the side panel. The tab is no longer T-Agent's, the cover goes, the tab is remembered as released for 10 minutes
// (`how: 'take-control'`) and the next command on it answers TAB_RELEASED. A running command on the tab ends with its error.
export async function takeControl(id) {
  await ready;
  if (!Number.isInteger(id) || !owned.has(id) && !handed.has(id) || grouping.has(id)) return false;
  const since = sinceCommand(id);
  const session = gate.ownerOf(id)?.key ?? null;
  const host = await hostOfTab(id);
  coverWindows.delete(id);
  if (handed.has(id)) await takeBack(id, 'cover');
  else {
    await stopRecord(id, 'tab released');
    owned.delete(id);
    joined.delete(id);
    kept.delete(id);
    await detach(id);
    if (lastTab === id) lastTab = undefined;
    try {
      await chrome.tabs.ungroup(id);
    } catch {/* Closed or already outside the group. */}
  }
  const entry = rememberReleased(id, 'take-control', session);
  entry.host = host;
  await persist();
  await badge(id);
  event('tab.used', {
    tab_id: id,
    how: 'take-control',
    host,
    since_command_ms: since
  });
  return true;
}
// Watches an owned tab's page for the person's own input (trusted pointer and key events), in the extension's isolated world, once per document.
function userWatch() {
  if (globalThis.__tagentUserWatch) return;
  globalThis.__tagentUserWatch = true;
  let sent = 0;
  const on = e => {
    // The person's click on T-Agent's own pill is not use of the page.
    if (!e.isTrusted || Date.now() - sent < 500 || e.target?.closest?.('[data-tagent-overlay]')) return;
    sent = Date.now();
    try {
      chrome.runtime.sendMessage({
        type: 'user.input',
        kind: e.type
      }).catch(() => {});
    } catch {/* The extension reloaded. */}
  };
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, on, true);
}
async function watchUser(id) {
  if (!owned.has(id) || handed.has(id)) return;
  try {
    await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: userWatch
    });
  } catch {/* Not scriptable yet. */}
}
const newer = (a, b) => {
  const x = String(a || '').split('.').map(Number),
    y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
};
// The bridge's `reload` request ("The extension updates itself" in docs/design/browser-extension.md): T-Agent's folder holds a newer version.
// Chrome does not reload an unpacked extension when its files change, but it serves them from disk: the folder's manifest.json is read here,
// and only when it is newer than the running one, and not already tried for that version in the last 10 minutes, does the extension reload,
// once no command and no recording runs. The tabs it owns and its window are kept across the reload (storage.session is cleared by it).
export async function reloadRequest() {
  const running = chrome.runtime.getManifest?.().version;
  let disk;
  try {
    disk = (await (await fetch(chrome.runtime.getURL('manifest.json'), {
      cache: 'no-store'
    })).json()).version;
  } catch {
    return {
      reload: false,
      reason: 'manifest not readable'
    };
  }
  if (!newer(disk, running)) return {
    reload: false,
    reason: 'not newer',
    version: disk
  };
  const last = (await chrome.storage.local.get(['last_reload'])).last_reload;
  if (last && last.version === disk && Date.now() - last.at < 10 * 60000) return {
    reload: false,
    reason: 'tried recently',
    version: disk
  };
  await chrome.storage.local.set({
    last_reload: {
      version: disk,
      at: Date.now()
    }
  });
  reloadWanted = true;
  await maybeReload();
  return {
    reload: true,
    version: disk
  };
}
async function maybeReload() {
  // A question to the person also waits (a download question holds no command): the overlay and the panel must not vanish under it.
  if (!reloadWanted || recordings.size || inflight || gate.openCount() > 0) return;
  reloadWanted = false;
  await chrome.storage.local.set({
    reload_state: {
      at: Date.now(),
      handed: [...handed],
      owned: [...owned],
      kept: [...kept],
      joined: [...joined],
      agent_window: agentWindowId,
      own_windows: [...ownWindows],
      released: releasedState(),
      ...gate.snapshot()
    }
  });
  chrome.runtime.reload();
}
// One command. `meta.tab` gets { tab_id, how, keep } of the tab it used, which the result message carries to the bridge (its per-terminal tab
// care, "Closing T-Agent's tabs" in docs/design/browser-extension.md); a result gets the page dialogs answered since the tab's last command.
export async function dispatch(method, p = {}, meta = {}) {
  gate.armMeta(meta);
  // The command races its own cancellation: a Stop answers STOPPED_BY_USER at once, and the work (which stops at its next checkpoint) is let go.
  const work = run(method, p, meta);
  work.catch(() => {});
  try {
    const result = await Promise.race([work, meta.cancel]);
    const id = meta.tab?.tab_id;
    if (Number.isInteger(id) && result && typeof result === 'object') {
      const answered = takeDialogs(id);
      if (answered.length) result.dialogs = answered;
    }
    gate.nameStep(meta, result);
    await afterAct(method, p, meta);
    gate.endStep(meta, 'done', result);
    return result;
  } catch (e) {
    const code = /^([A-Z_]+):/.exec(String(e?.message))?.[1];
    // A refusal is not a failure of the action: the person said no, did not answer in time, or the page changed (D.1).
    const refused = ['SITE_NOT_ALLOWED', 'ACTION_DENIED', 'ACTION_TIMEOUT', 'WAITING_FOR_USER', 'TARGET_CHANGED'].includes(code);
    gate.endStep(meta, code === 'STOPPED_BY_USER' ? meta.step?.state === 'waiting' ? 'refused' : 'cancelled' : refused ? 'refused' : 'failed');
    throw e;
  } finally {
    gate.leave(meta);
    // The tab may have been replaced while the command ran (chrome.tabs.onReplaced): the answer names its new id.
    if (Number.isInteger(meta.tab?.tab_id)) meta.tab.tab_id = liveId(meta.tab.tab_id);
    const id = meta.tab?.tab_id;
    if (Number.isInteger(id)) {
      const n = (busy.get(id) || 1) - 1;
      if (n > 0) busy.set(id, n);else busy.delete(id);
      calmUntil.set(id, Date.now() + 1000);
      lastCommandAt.set(id, Date.now());
    }
  }
}
// After an acting command on a handed tab: did the tab leave its sites? (4.1 step 8) A `tabs.navigate` that ended on another site answers
// SITE_NOT_ALLOWED instead of the tab's info.
async function afterAct(method, p, meta) {
  const id = liveId(meta.gateTab);
  if (!Number.isInteger(id) || isRead(method, p) || !gate.handoverOf(id)?.session) return;
  let t;
  try {
    t = await chrome.tabs.get(id);
  } catch {
    return;
  }
  const url = t.url || t.pendingUrl;
  gate.settle(id, url, {
    afterStep: meta.step?.text || null
  });
  if (method === 'tabs.navigate' && gate.siteDenied(id, url)) fail('SITE_NOT_ALLOWED', `The page is on ${siteOf(url).label}, which this handover does not cover. Waiting for the person to allow it.`);
}
// The tab's address, read again right before a trusted input event: the page script cannot be asked there.
async function siteGuard(id, meta) {
  meta?.check?.();
  if (!gate.guardOf(id)) return;
  const t = await chrome.tabs.get(id);
  const url = t.url || t.pendingUrl;
  if (gate.siteDenied(id, url)) fail('SITE_NOT_ALLOWED', `The page is on ${siteOf(url)?.label}, which this handover does not cover. Waiting for the person to allow it.`);
  meta?.check?.();
}
// ---- The question about a risky action ("Holding a command" in docs/design/browser-permissions.md) ----
// The commands whose element is bound to the question by a fingerprint (gate.js keeps the guard; page.js checks it before acting).
const BOUND = ['input.click', 'input.type', 'input.paste', 'input.check', 'input.select', 'input.upload', 'input.press'];
// The page inspector of risk-page.js, run in the page's isolated world. `{ found: false }` when it cannot run: the command then fails by itself.
async function inspect(id, method, p, meta) {
  meta?.check?.();
  try {
    const [r] = await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: inspectTarget,
      args: [method, p]
    });
    return r.result && typeof r.result === 'object' ? r.result : {
      found: false
    };
  } catch {
    return {
      found: false
    };
  }
}
// The type of an open page dialog, from the debugger: only `accept` is judged by it, and a dialog that cannot be read asks.
async function dialogStatus(id) {
  try {
    return await runAction('page.dialog', id, {
      action: 'status'
    }, {});
  } catch {
    return null;
  }
}
// What the person's question carries of the action: page text is shown, never sent as markup; addresses are redacted and cut, a script is
// redacted and cut to 600 characters (the events themselves carry no redaction by the gate).
const cleanTarget = target => {
  const clean = {
    ...target
  };
  if (typeof clean.href === 'string') clean.href = shown(clean.href, 300);
  if (clean.request && typeof clean.request === 'object' && typeof clean.request.url === 'string') clean.request = {
    ...clean.request,
    url: shown(clean.request.url, 300)
  };
  if (clean.script && typeof clean.script === 'object' && typeof clean.script.text === 'string') clean.script = {
    ...clean.script,
    text: cut(String(redact(clean.script.text)), 600).text
  };
  return clean;
};
// The noun of "No answer in 5 minutes; … was not done." by the verb of the step ("Hold a command…" in browser-permissions.md).
const TIMEOUT_NOUNS = {
  click: 'the click',
  type: 'the typing',
  press: 'the key press',
  fill: 'the fill',
  check: 'the change',
  select: 'the choice',
  upload: 'the upload',
  drag: 'the drag',
  request: 'the request',
  script: 'the script',
  dialog: 'the dialog answer'
};
const stepVerb = step => {
  const key = String(step?.key || '');
  if (key.startsWith('input.click')) return 'click';
  if (key.startsWith('input.type') || key.startsWith('input.paste')) return 'type';
  if (key.startsWith('input.press')) return 'press';
  if (key === 'input.fill') return 'fill';
  if (key.startsWith('input.check') || key.startsWith('input.uncheck')) return 'check';
  if (key.startsWith('input.select')) return 'select';
  if (key === 'input.upload') return 'upload';
  if (key.startsWith('input.drag')) return 'drag';
  if (key.startsWith('page.fetch')) return 'request';
  if (key === 'page.eval') return 'script';
  if (key.startsWith('page.dialog')) return 'dialog';
  return null;
};
// The error a question that did not end with `allowed` answers, for the held command: denied, expired (the five minutes), or cancelled for
// one of the five reasons the gate gives (stop, take back, a closed tab, a new document, the socket).
export function refusalOf(answer, step) {
  if (answer && answer.outcome === 'denied') {
    const text = stepText(step || {});
    return new Error(`ACTION_DENIED: The person did not allow ${text.charAt(0).toLowerCase()}${text.slice(1)}`);
  }
  if (answer && answer.outcome === 'expired') return new Error(`ACTION_TIMEOUT: No answer in 5 minutes; ${TIMEOUT_NOUNS[stepVerb(step)] || 'the action'} was not done.`);
  switch (answer && answer.reason) {
    case 'stopped':
      return stoppedError();
    case 'taken_back':
      return new Error('TAB_NOT_ALLOWED: The person took this tab back');
    case 'tab_closed':
      return new Error('TAB_NOT_FOUND: Tab no longer exists');
    case 'page_changed':
      return new Error('TARGET_CHANGED: The page changed while the person was deciding; nothing was done');
    default:
      return new Error('INTERNAL: The connection to T-Agent closed while the person was deciding');
  }
}
const cdpFor = meta => (...args) => {
  meta?.check?.();
  return cdp(...args);
};
function using(meta, t) {
  meta.tab = {
    tab_id: t.id,
    how: handed.has(t.id) ? 'handed' : 'group',
    ...(kept.has(t.id) ? {
      keep: true
    } : {}),
    // The address, for tcli's "Using tab <id> · <url>" line when a command without --tab went to another tab than the one before.
    ...(t.url || t.pendingUrl ? {
      url: String(t.url || t.pendingUrl).slice(0, 300)
    } : {})
  };
  busy.set(t.id, (busy.get(t.id) || 0) + 1);
}
async function run(method, p, meta) {
  await ready;
  if (!methods.includes(method)) fail('UNKNOWN_METHOD', method);
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail('BAD_PARAMS', 'params must be an object');
  // With a server that binds sessions every command of a session carries it; one without a session (a call from outside any terminal) may only
  // do T-Agent's own tab care, show the tabs, or bring T-Agent's page forward.
  if (gate.conn.on && !meta.session && !isSessionless(method, p)) fail('TAB_NOT_ALLOWED', 'This command comes from no T-Agent session, so it cannot use a browser tab');
  // The page script and the debugger of this command: each call first asks whether the command was stopped, and the page script gets the
  // site guard of its tab.
  const page = (i, m, q) => pageCall(i, m, q, meta);
  const check = () => meta.check?.();
  const cdp = cdpFor(meta);
  for (const key of ['max_bytes', 'max_body_bytes', 'limit', 'timeout_ms', 'network_idle_ms', 'idle_long_ms']) if (p[key] !== undefined && (!Number.isInteger(p[key]) || p[key] < 0)) fail('BAD_PARAMS', `${key} must be a non-negative integer`);
  if (method === 'input.type' && typeof p.text !== 'string') fail('BAD_PARAMS', 'text must be a string');
  if (method === 'input.press' && (typeof p.key !== 'string' || !p.key)) fail('BAD_PARAMS', 'key is required');
  if (method === 'input.type') {
    if (p.keys !== undefined && typeof p.keys !== 'boolean') fail('BAD_PARAMS', 'keys must be true or false');
    if (p.focused !== undefined && typeof p.focused !== 'boolean') fail('BAD_PARAMS', 'focused must be true or false');
    if (p.focused === true && p.target) fail('BAD_PARAMS', 'focused takes no target');
  }
  if (method === 'input.paste') {
    if (p.text !== undefined && typeof p.text !== 'string' || p.html !== undefined && typeof p.html !== 'string') fail('BAD_PARAMS', 'text and html must be strings');
    if (p.text === undefined && p.html === undefined) fail('BAD_PARAMS', 'text or html is required');
    if (String(p.text ?? '').length + String(p.html ?? '').length > 1048576) fail('BAD_PARAMS', 'The paste is larger than 1 MiB');
  }
  if (p.expect_text !== undefined) {
    if (method !== 'input.click' || typeof p.expect_text !== 'string' || !p.expect_text) fail('BAD_PARAMS', 'expect_text is a non-empty string for a click');
    if (!Number.isFinite(p.target?.x) || !Number.isFinite(p.target?.y)) fail('BAD_PARAMS', 'expect_text goes with a click at x,y');
  }
  if (method === 'input.select' && !Array.isArray(p.values)) fail('BAD_PARAMS', 'values must be an array');
  if (method === 'page.query' && typeof p.selector !== 'string') fail('BAD_PARAMS', 'selector is required');
  if (p.mode && !['outline', 'text', 'html'].includes(p.mode)) fail('BAD_PARAMS', 'Unknown snapshot mode');
  if (p.button && !['left', 'right', 'middle'].includes(p.button)) fail('BAD_PARAMS', 'Unknown mouse button');
  if (p.count !== undefined && (!Number.isInteger(p.count) || p.count < 1 || p.count > 3)) fail('BAD_PARAMS', 'count must be 1, 2, or 3');
  if (p.modifiers !== undefined && (!Array.isArray(p.modifiers) || p.modifiers.some(m => !['Control', 'Meta', 'Shift', 'Alt'].includes(m)))) fail('BAD_PARAMS', 'Invalid modifiers');
  for (const types of [p.types, p.filter?.types]) if (types !== undefined && !Array.isArray(types)) fail('BAD_PARAMS', 'types must be an array');
  if (method === 'page.snapshot') {
    if (p.filter !== undefined && p.filter !== 'interactive') fail('BAD_PARAMS', 'filter must be interactive');
    if (p.diff !== undefined && typeof p.diff !== 'boolean') fail('BAD_PARAMS', 'diff must be true or false');
  }
  if (method === 'page.console') {
    if (p.levels !== undefined && (!Array.isArray(p.levels) || !p.levels.length || p.levels.some(l => !CONSOLE_LEVELS.includes(l)))) fail('BAD_PARAMS', `levels must be a list of ${CONSOLE_LEVELS.join(', ')}`);
    if (p.pattern !== undefined) {
      if (typeof p.pattern !== 'string' || !p.pattern || p.pattern.length > 500) fail('BAD_PARAMS', 'pattern must be a regular expression of at most 500 characters');
      try {
        new RegExp(p.pattern, 'i');
      } catch (e) {
        fail('BAD_PARAMS', `pattern is not a regular expression: ${e.message}`);
      }
    }
  }
  if (method === 'page.wait' && p.idle_ignore !== undefined) {
    if (typeof p.idle_ignore !== 'string' || !p.idle_ignore || p.idle_ignore.length > 500) fail('BAD_PARAMS', 'idle_ignore must be a regular expression of at most 500 characters');
    try {
      new RegExp(p.idle_ignore, 'i');
    } catch (e) {
      fail('BAD_PARAMS', `idle_ignore is not a regular expression: ${e.message}`);
    }
  }
  if (method === 'page.screenshot') {
    if (p.zoom !== undefined) {
      const z = p.zoom;
      if (!z || typeof z !== 'object' || !['x', 'y', 'w', 'h'].every(k => Number.isFinite(z[k])) || z.w <= 0 || z.h <= 0) fail('BAD_PARAMS', 'zoom must be { x, y, w, h } with a positive w and h');
      if (p.full_page || p.target) fail('BAD_PARAMS', 'zoom takes neither full_page nor target');
    }
    if (p.scale !== undefined && (!Number.isFinite(p.scale) || p.scale < 0.1 || p.scale > 4)) fail('BAD_PARAMS', 'scale must be 0.1 to 4');
    if (p.annotate !== undefined && typeof p.annotate !== 'boolean') fail('BAD_PARAMS', 'annotate must be true or false');
  }
  if (method === 'tabs.list') {
    // Tabs of a "T-Agent" group that T-Agent lost track of: those in its own windows are adopted first, the rest are only listed.
    const {
      unmanaged
    } = await adoptUnmanaged().catch(() => ({
      unmanaged: []
    }));
    const tabs = [];
    for (const t of await chrome.tabs.query({})) try {
      tabs.push(await tabInfo(t));
    } catch {/* Only allowed tabs. */}
    pruneReleased();
    return {
      tabs,
      released: [...released].filter(([id]) => !owned.has(id) && !handed.has(id)).reverse().slice(0, RELEASED_LISTED).map(([id, e]) => ({
        tab_id: id,
        url_host: e.host,
        how: e.how,
        ago_s: Math.max(0, Math.round((Date.now() - e.at) / 1000))
      })),
      unmanaged: unmanaged.slice(0, UNMANAGED_MAX).map(t => ({
        tab_id: t.id,
        url: cut(String(t.url || t.pendingUrl || ''), 300).text,
        title: cut(String(t.title || ''), 120).text,
        window_id: t.windowId
      }))
    };
  }
  if (method === 'tabs.open') {
    if (!scriptable(p.url)) fail('TAB_NOT_SCRIPTABLE', 'Use an HTTP or HTTPS page');
    if (p.record !== undefined && (!p.record || typeof p.record !== 'object' || Array.isArray(p.record))) fail('BAD_PARAMS', 'record must be an object');
    if (p.record) recordOptions(p.record);
    for (const key of ['active', 'keep']) if (p[key] !== undefined && typeof p[key] !== 'boolean') fail('BAD_PARAMS', `${key} must be true or false`);
    if (p.window !== undefined && !['front', 'back'].includes(p.window)) fail('BAD_PARAMS', 'window must be front or back');
    if (p.window !== undefined && !p.record) fail('BAD_PARAMS', 'window is for a recording: it needs record');
    // With `record`, the tab starts on about:blank, the debugger and the recording attach there, and only then does the tab load the
    // address: the first load's requests are recorded once, with no reload ("Recording from the first load" in docs/design/browser-extension.md).
    // The tab goes into T-Agent's own window, in the background ("Focus and closing"); `active` brings it to the front afterwards. With
    // `window` it gets a new window of its own instead, in front ('front', tcli browser open --record) or behind ('back', --background).
    check();
    const t = await agentTab(p.record ? 'about:blank' : p.url, p.window || null);
    const ownWindow = p.window ? {
      window: {
        window_id: t.windowId,
        focused: p.window === 'front',
        own: true
      }
    } : {};
    if (p.keep) kept.add(t.id);
    grouping.add(t.id);
    using(meta, t);
    // The session that opened the tab owns it (its steps, its Stop); the tab gets a step like any command's.
    if (meta.session) gate.setOwner(t.id, meta.session);
    gate.attach(meta, t.id);
    gate.begin(meta, t.id, method, p, false);
    try {
      await joinGroup(t);
      await persist();
      lastTab = t.id;
      if (p.active) await show(t.id, t.windowId);
      if (!p.record) return {
        tab: await tabInfo(await chrome.tabs.get(t.id))
      };
      const r = await startRecording(t.id, p.record, p.url, {
        inject: false
      });
      // Changes of the tab's address to about:blank that Chrome reports late must not end the recording.
      r.openingUntil = Date.now() + 15000;
      item(t.id, 'nav', {
        source: 'agent',
        action: 'open',
        from: 'about:blank',
        to: p.url,
        transition: 'navigation'
      });
      await chrome.tabs.update(t.id, {
        url: p.url
      });
      const now = await waitCommitted(t.id);
      setUrl(r, t.id, now.url || p.url);
      r.openingUntil = Date.now() + 3000;
      // The answer tells the agent (who then tells the person to go ahead) that the page recorder is listening in the page: it waits for that,
      // at most RECORDER_WAIT_MS, and says when it could not confirm it ("Early actions" in docs/design/browser-recording.md).
      const listening = await ensureRecorder(t.id, 'open', {
        tries: Math.ceil(RECORDER_WAIT_MS / 100)
      });
      let tab;
      try {
        tab = await tabInfo(now);
      } catch {
        tab = {
          tab_id: now.id,
          window_id: now.windowId,
          url: now.pendingUrl || now.url || p.url,
          title: now.title,
          active: now.active,
          how: 'group',
          capturing: capturing(now.id),
          recording_id: r.id
        };
      }
      return {
        tab,
        recording_id: r.id,
        options: r.options,
        recorder: listening ? {
          ready: true,
          ready_state: listening.ready_state
        } : {
          ready: false,
          reason: 'not confirmed within ' + RECORDER_WAIT_MS + ' ms'
        },
        ...ownWindow
      };
    } catch (e) {
      if (recordings.has(t.id)) await stopRecord(t.id);
      owned.delete(t.id);
      joined.delete(t.id);
      kept.delete(t.id);
      await persist();
      await closeTab(t.id).catch(() => {});
      throw e;
    } finally {
      grouping.delete(t.id);
      void chrome.tabs.get(t.id).then(x => x.status === 'complete' && watchUser(t.id)).catch(() => {});
      // The tab may have finished loading while onUpdated ignored it (grouping): the recorder goes in now (a no-op when it already runs).
      if (recordings.has(t.id)) void chrome.tabs.get(t.id).then(x => x.status === 'complete' && install(t.id)).catch(() => {});
    }
  }
  // Brings the tab of a T-Agent page to the front (the desktop window's Open session): the tab whose address has this origin and is a top-level page
  // (no `pane` parameter, so not a column of the multi-column view). It reads nothing of any page, so it needs no handed tab. The active tab of the
  // last focused window when it is one, else the one used last.
  if (method === 'tabs.reveal') {
    let origin = null;
    try {
      const u = new URL(p.origin);
      if (/^https?:$/.test(u.protocol) && u.origin === p.origin) origin = u.origin;
    } catch {/* Not a URL. */}
    if (!origin) fail('BAD_PARAMS', 'origin must be an http or https origin');
    const page = t => {
      try {
        const u = new URL(t.url || t.pendingUrl || '');
        return u.origin === origin && !u.searchParams.has('pane');
      } catch {
        return false;
      }
    };
    const candidates = (await chrome.tabs.query({})).filter(page);
    if (!candidates.length) return {
      focused: false
    };
    const front = (await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true
    })).find(page);
    const chosen = front || candidates.reduce((a, b) => (b.lastAccessed || 0) > (a.lastAccessed || 0) || (b.lastAccessed || 0) === (a.lastAccessed || 0) && b.id > a.id ? b : a);
    await chrome.tabs.update(chosen.id, {
      active: true
    });
    await chrome.windows.update(chosen.windowId, {
      focused: true
    });
    return {
      focused: true,
      tab_id: chosen.id
    };
  }
  if (DOWNLOAD_METHODS.includes(method)) return runDownload(method, p, { session: meta.session || null });
  if ((method === 'record.stop' || method === 'record.mark') && p.recording_id) {
    const r = [...recordings.values()].find(v => v.id === p.recording_id);
    if (!r) fail('NOT_CAPTURING', 'Recording not found');
    p = {
      ...p,
      tab_id: r.main
    };
  }
  const before = lastTab;
  const t = await getTab(p.tab_id, meta.session),
    id = t.id;
  // The gate's checks 1 to 3 (4.1) and the registration of the command are one synchronous stretch: a Stop cannot fall between them.
  gate.preflight(meta, method, p, t);
  using(meta, t);
  noteCommand(id, method, meta.session || null);
  gate.attach(meta, id);
  // The cover's pill moves out of the way of a click point named by x,y before the gate or the page look at what is there.
  if (method.startsWith('input.')) await coverAvoid(id, p.target);
  {
    const queued = gate.conn.on && !isRead(method, p) && !isSessionless(method, p);
    gate.begin(meta, id, method, p, queued && gate.slotBusy(id));
    if (queued) {
      // One acting command at a time per tab, in arrival order; the page may have moved while this one waited.
      const waited = gate.slotBusy(id);
      await gate.enter(meta, id);
      gate.startStep(meta);
      if (waited) {
        check();
        gate.preflight(meta, method, p, await chrome.tabs.get(id));
        check();
      }
    }
  }
  // A risky action waits for the person ("Holding a command" in docs/design/browser-permissions.md): inspect the target, classify the
  // command, name its step, bind the element, ask. The command holds here until the person answers; Stop cancels the race.
  if (gate.conn.approval && meta.session && !isRead(method, p) && !isSessionless(method, p)) {
    const url = t.url || t.pendingUrl;
    const seen = INSPECTED.includes(method) ? await inspect(id, method, p, meta) : null;
    const dialog = method === 'page.dialog' && p.action === 'accept' ? await dialogStatus(id) : null;
    const risk = classify(method, p, seen, {
      url,
      ownOrigins: gate.conn.ownOrigins,
      dialog
    });
    if (seen?.name) gate.nameStep(meta, {
      clicked: {
        name: seen.name
      }
    });
    if (seen?.found && seen.ref && BOUND.includes(method)) {
      meta.guard = {
        ref: seen.ref,
        fp: seen.fp,
        asked: false,
        // The focused element is the target of a key press, of type --focused and of a paste without a target.
        ...(method === 'input.press' || method === 'input.type' && p.focused === true || method === 'input.paste' && !p.target ? {
          focus: true
        } : {})
      };
      // The target is the inspected element itself (the click point does not move); an x,y target stays and is checked against the node.
      if (p.target && !Number.isFinite(p.target.x)) p = {
        ...p,
        target: {
          ref: seen.ref
        }
      };
    }
    const site = siteOf(url);
    if (risk && site && gate.asks(id, meta.session, risk, {
      handed: handed.has(id) || !!gate.handoverOf(id),
      siteKey: site.key
    })) {
      const {
        done
      } = gate.openApproval(id, meta, {
        risk: risk.kind,
        method,
        action: risk.action,
        target: cleanTarget(risk.target),
        site: {
          key: site.key,
          label: site.label
        },
        url: shown(url, 300),
        can_always: risk.can_always,
        ring: seen?.rect ? {
          ref: seen.ref,
          rect: seen.rect
        } : null
      });
      const answer = await Promise.race([done, meta.cancel]); // Stop rejects meta.cancel
      check();
      if (answer.outcome !== 'allowed') throw refusalOf(answer, meta.step);
      if (meta.guard) meta.guard.asked = true;
    }
  }
  if (ACTION_METHODS.includes(method)) return runAction(method, id, p, {
    page: (m, q) => page(id, m, q),
    recording: recordings.has(id),
    item: (kind, data) => item(id, kind, data),
    brief,
    markAgent: ms => markAgent(id, ms)
  });
  if (method === 'tabs.close') {
    // T-Agent's own closing (the bridge, when the agent's turn ended or the terminal closed): only an owned tab that is not kept, never a
    // handed one (which a person's `close` would release). It leaves the command's last tab as it was.
    if (p.auto === true) {
      lastTab = before === id ? undefined : before;
      if (handed.has(id) || kept.has(id) || !owned.has(id)) fail('TAB_NOT_ALLOWED', 'This tab is not closed automatically');
    }
    removedAt.set(t.windowId, Date.now());
    if (handed.has(id)) {
      await release(id);
      return {
        released: true
      };
    }
    await closeVerified(id);
    return {
      closed: true
    };
  }
  if (method === 'tabs.activate') {
    await show(id, t.windowId);
    return {
      tab: await tabInfo(await chrome.tabs.get(id))
    };
  }
  if (method === 'tabs.navigate') {
    if (p.url && !scriptable(p.url)) fail('TAB_NOT_SCRIPTABLE', 'Use an HTTP or HTTPS page');
    const action = ['back', 'forward', 'reload'].includes(p.action) ? p.action : 'go';
    if (action === 'go' && !p.url) fail('BAD_PARAMS', 'Supply url or action');
    // In a recording, the address changes this command causes are nav items with source 'agent' (onUpdated reads r.agentNav); a reload
    // (the address stays) is one item here, and its own address change, if Chrome reports one, is left out.
    const r = recordings.get(id);
    if (r) {
      r.agentNav = {
        action,
        until: Infinity,
        seen: false,
        quiet: action === 'reload'
      };
      if (action === 'reload') item(id, 'nav', {
        source: 'agent',
        action,
        from: t.url,
        to: t.url,
        transition: 'reload'
      });
    }
    try {
      check();
      if (action === 'back' || action === 'forward') await historyStep(id, action, meta);else if (action === 'reload') await chrome.tabs.reload(id);else await chrome.tabs.update(id, {
        url: p.url
      });
      const now = p.wait === 'none' ? await chrome.tabs.get(id) : await waitLoaded(id, 15000, meta);
      if (r && recordings.get(id) === r && !r.agentNav.quiet && !r.agentNav.seen && p.wait !== 'none') {
        if (now.url !== t.url) await new Promise(done => setTimeout(done, 150));
        // The address did not change (go to the same page): still one item for the command.
        if (!r.agentNav.seen) item(id, 'nav', {
          source: 'agent',
          action,
          from: t.url,
          to: now.url,
          transition: 'navigation'
        });
      }
      return {
        tab: await tabInfo(now)
      };
    } finally {
      if (r) r.agentNav.until = Date.now() + (p.wait === 'none' ? 5000 : 300);
    }
  }
  if (method === 'page.eval') {
    if (typeof p.expression !== 'string') fail('BAD_PARAMS', 'expression is required');
    let value, valueType;
    // The script runs in the page itself: on a handed tab its first statement checks the page's own `location` against the handover's sites.
    const guard = gate.guardOf(id);
    try {
      if (capturing(id)) {
        const r = await cdp(id, 'Runtime.evaluate', {
          expression: guard ? `(function(){if(!(${GUARD_TEST})(${JSON.stringify(guard.keys)}))throw new Error('SITE_NOT_ALLOWED: The page is on another site than this handover covers');return (0,eval)(${JSON.stringify(p.expression)});})()` : p.expression,
          awaitPromise: p.await_promise ?? true,
          returnByValue: true
        });
        if (r.exceptionDetails) throw new Error(guard ? r.exceptionDetails.exception?.description || r.exceptionDetails.text : r.exceptionDetails.text);
        value = r.result.value;
        valueType = r.result.type;
      } else {
        check();
        const [r] = await chrome.scripting.executeScript({
          target: {
            tabId: id
          },
          world: 'MAIN',
          func: async (expression, wait, guard, test) => {
            try {
              if (guard && !(0, eval)(test)(guard)) throw new Error('SITE_NOT_ALLOWED: The page is on another site than this handover covers');
              let v = (0, eval)(expression);
              if (wait) v = await v;
              return {
                ok: true,
                value: JSON.parse(JSON.stringify(v) ?? 'null'),
                type: v === null ? 'null' : typeof v
              };
            } catch (error) {
              return {
                ok: false,
                error: error.message
              };
            }
          },
          args: [p.expression, p.await_promise ?? true, guard ? guard.keys : null, GUARD_TEST]
        });
        if (!r.result?.ok) throw new Error(r.result?.error || 'Evaluation failed');
        value = r.result.value;
        valueType = r.result.type;
      }
      value = redact(value);
      const type = valueType || (value === null ? 'null' : typeof value);
      const c = cut(JSON.stringify(value) ?? 'null', 1048576);
      return {
        value: c.truncated ? c.text : value ?? null,
        type,
        truncated: c.truncated
      };
    } catch (e) {
      if (/SITE_NOT_ALLOWED/.test(e.message)) fail('SITE_NOT_ALLOWED', e.message.replace(/^.*?SITE_NOT_ALLOWED:\s*/s, '').replace(/\n[\s\S]*$/, ''));
      fail('EVAL_FAILED', e.message);
    }
  }
  if (method === 'page.fetch') {
    check();
    const guard = gate.guardOf(id);
    const [r] = await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      world: 'MAIN',
      func: async (p, guard, test) => {
        try {
          if (guard && !(0, eval)(test)(guard)) throw new Error('SITE_NOT_ALLOWED: The page is on another site than this handover covers');
          const r = await fetch(p.url, {
            method: p.method || 'GET',
            headers: p.headers || {},
            body: p.body,
            credentials: p.credentials || 'include'
          });
          const data = new Uint8Array(await r.arrayBuffer()),
            limit = 2097152,
            b = data.slice(0, limit),
            text = /text|json|xml|javascript|form/.test(r.headers.get('content-type') || '');
          return {
            ok: true,
            value: {
              status: r.status,
              headers: Object.fromEntries(r.headers),
              ...(text ? {
                body: new TextDecoder().decode(data)
              } : {
                body_base64: btoa(Array.from(b, c => String.fromCharCode(c)).join(''))
              }),
              truncated: data.length > limit
            }
          };
        } catch (error) {
          return {
            ok: false,
            error: error.message
          };
        }
      },
      args: [p, guard ? guard.keys : null, GUARD_TEST]
    });
    if (/^SITE_NOT_ALLOWED/.test(r.result?.error || '')) fail('SITE_NOT_ALLOWED', r.result.error.replace(/^SITE_NOT_ALLOWED:\s*/, ''));
    if (!r.result?.ok) fail('EVAL_FAILED', r.result?.error || 'Fetch failed');
    const value = redact(r.result.value);
    if (value.body !== undefined) {
      const c = cut(value.body, 2097152);
      value.body = c.text;
      value.truncated ||= c.truncated;
    }
    return value;
  }
  if (method === 'net.start') {
    const s = await attach(id, {
      ...p,
      body_types: null
    });
    s.manual = true;
    return {
      capturing: true
    };
  }
  if (method === 'net.stop') {
    const s = captures.get(id);
    if (!s || s.kept) fail('NOT_CAPTURING', 'Capture is not running');
    const count = s.requests.size;
    s.manual = false;
    if (!recordings.has(id)) await detach(id);
    return {
      count
    };
  }
  if (method === 'net.list' || method === 'net.get' || method === 'page.console') {
    const s = captures.get(id);
    if (!s || s.kept) fail('NOT_CAPTURING', 'Start capture first');
    if (method === 'page.console') {
      // --level and --pattern (case-insensitive) filter before the limit; `warn` is CDP's `warning`.
      const levels = p.levels ? new Set(p.levels.map(l => l === 'warn' ? 'warning' : l)) : null;
      const re = p.pattern ? new RegExp(p.pattern, 'i') : null;
      return {
        entries: s.console.filter(e => (!p.since || e.at >= p.since) && (!levels || levels.has(e.level)) && (!re || re.test(String(e.text)))).slice(-Math.max(1, Math.min(p.limit ?? 200, 2000)))
      };
    }
    if (method === 'net.list') return {
      requests: [...s.requests.values()].filter(r => matches(r, p)).slice(-Math.max(1, Math.min(p.limit ?? 200, 2000))).map(summary)
    };
    const r = s.requests.get(p.req_id);
    if (!r) fail('REQUEST_NOT_FOUND', 'Request not found');
    return p.raw ? detail(r, p.body !== false, true) : redact(detail(r, p.body !== false));
  }
  if (method === 'record.start') {
    const r = await startRecording(id, p, t.url);
    return {
      recording_id: r.id,
      tab_id: id,
      url: t.url,
      options: r.options
    };
  }
  if (method === 'record.stop') {
    // In any tab of the recording (one the recorded page opened too) it stops the whole recording.
    const r = await stopRecord(id, 'stopped', {
      all: true
    });
    if (!r) fail('NOT_CAPTURING', 'Recording not running');
    return r;
  }
  if (method === 'record.mark') {
    // A line in the recording of this tab (also a tab the recorded page opened), "Marks" in docs/design/browser-extension.md.
    const r = recordings.get(id);
    if (!r) fail('NOT_CAPTURING', 'Recording not running');
    const mark = markText(p.text);
    const at = Date.now();
    item(id, 'mark', { source: 'agent', text: mark, at });
    return { recording_id: r.id, tab_id: id, seq: r.count, at, text: mark };
  }
  if (method === 'debug.detach') {
    await stopRecord(id, 'detached');
    await detach(id);
    return {};
  }
  if (method === 'page.wait') {
    if (!p.selector && !p.text && !p.url_includes && p.network_idle_ms === undefined) fail('BAD_PARAMS', 'Supply a wait condition');
    // The idle wait needs the debugger: it is held for the wait and kept after it (hold in capture.js).
    const held = p.network_idle_ms !== undefined ? await hold(id) : null;
    try {
      const start = Date.now(),
        timeout = Math.min(p.timeout_ms ?? 15000, 120000);
      // wait --idle: WebSocket, event stream and long-lived requests, and the requests --idle-ignore names, are not network activity.
      const idle = {
        longMs: p.idle_long_ms ?? IDLE_LONG_MS,
        ignore: p.idle_ignore ? new RegExp(p.idle_ignore, 'i') : null
      };
      let state = null;
      while (Date.now() - start < timeout) {
        check();
        const matched = await page(id, 'page.wait.check', p);
        if (matched) return {
          matched
        };
        const s = captures.get(id);
        state = p.network_idle_ms !== undefined && s ? idleState(s, Date.now(), idle) : null;
        if (state && !state.active && Date.now() - state.last >= p.network_idle_ms) return {
          matched: 'network_idle',
          ...(state.long || state.ignored ? {
            left_out: {
              long: state.long,
              ignored: state.ignored
            }
          } : {})
        };
        await new Promise(r => setTimeout(r, 100));
      }
      // The answer says what kept the network from being idle, so the caller can leave it out (--idle-ignore).
      const busy = state?.open.slice(0, 3).map(e => `${e.type === 'Fetch' || e.type === 'XHR' ? '' : `${e.type || 'request'} `}${redactUrl(e.url).slice(0, 100)}`);
      fail('TIMEOUT', busy?.length ? `Wait timed out (the network was not idle: ${state.active} request${state.active === 1 ? ' was' : 's were'} open, such as ${busy.join(', ')}; --idle-ignore RE leaves such requests out)` : 'Wait timed out');
    } finally {
      held?.release();
    }
  }
  if (method === 'page.screenshot') {
    // shot --annotate: the refs of the last snapshot are drawn on the page for the moment of the picture.
    const marks = p.annotate ? await page(id, 'annotate') : null;
    // The overlay is not part of the picture.
    hiddenOverlay.add(id);
    await paint(id);
    await coverHide(id, true);
    try {
      const r = await screenshot(id, t, p, meta);
      return marks ? {
        ...r,
        annotated: marks.annotated
      } : r;
    } finally {
      if (marks) await page(id, 'annotate.clear').catch(() => {});
      hiddenOverlay.delete(id);
      await paint(id);
      await coverHide(id, false);
    }
  }
  // type --keys and type --focused need real (trusted) keys and the focus as it is, so they take the debugger for the command even without a
  // capture (a kept short attach, as drag and upload do).
  let trusted = method === 'input.type' && (p.keys === true || p.focused === true);
  // A key press into an editor (a contentEditable) needs a real key event too: a script's event edits nothing there. A form field is still
  // handled in the page, which keeps the debugger (and Chrome's yellow bar) away from ordinary forms.
  if (method === 'input.press' && !capturing(id)) trusted = await page(id, 'focus.editable').then(r => r.editable === true, () => false);
  if (capturing(id) && ['input.click', 'input.hover', 'input.type', 'input.press', 'input.scroll'].includes(method) || trusted) {
    const held = !capturing(id) ? await hold(id) : null;
    try {
      const rec = recordings.has(id);
      if (!rec) return await cdpInput(id, method, p, false, meta);
      await markAgent(id, 10000);
      try {
        return await cdpInput(id, method, p, true, meta);
      } finally {
        await markAgent(id, 150);
      }
    } finally {
      held?.release();
    }
  }
  // The page path (input.select, and input without a debugger). In a recording the target is resolved first, so the agent item comes
  // before the events of the action; pageAction itself keeps the recorder from recording those events (__tagentAgentBusy).
  if (recordings.has(id) && AGENT_KINDS[method]) {
    const d = p.target ? await page(id, 'resolve', {
      target: p.target,
      focus: false,
      record_target: true
    }) : method === 'input.paste' ? await page(id, 'resolve', {
      focused: true,
      focus: false,
      record_target: true
    }) : null;
    agentItem(id, method, p, brief(d));
  }
  return page(id, method, p);
}
// page.screenshot: the viewport, the whole page, an element (`target`) or a part of the viewport (`zoom`).
async function screenshot(id, t, p, meta = null) {
  const page = (i, m, q) => pageCall(i, m, q, meta);
  const cdp = cdpFor(meta);
  const format = p.format || 'png';
  if (!['png', 'jpeg'].includes(format)) fail('BAD_PARAMS', 'Unsupported screenshot format');
  // shot --clip x,y,w,h (the `zoom` param) is a region of the viewport: one that is not wholly inside it is refused, with the size to use.
  // shot --scale N alone is the viewport itself at that scale (1 = CSS pixels, so a place of the picture is a place for click x,y). Both read
  // the viewport once the debugger is attached: Chrome's yellow bar takes some of its height.
  const zoom = p.zoom;
  const viewportScale = !zoom && !p.full_page && !p.target && p.scale !== undefined;
  if (!p.full_page && !p.target && !zoom && !viewportScale) {
    // The visible area through the debugger, so the tab need not be active or its window in front (nothing is brought forward). Only when the
    // debugger cannot attach (DevTools is open on the tab) and the tab is the active one of its window does captureVisibleTab take it.
    const v = await page(id, 'viewport');
    const size = {
      mime: `image/${format}`,
      width: Math.round(v.width * v.device_scale_factor),
      height: Math.round(v.height * v.device_scale_factor)
    };
    let held;
    try {
      held = await hold(id);
    } catch (e) {
      if (!/DEBUGGER_BUSY/.test(e.message) || !(await chrome.tabs.get(id)).active) throw e;
      const data = await chrome.tabs.captureVisibleTab(t.windowId, {
        format,
        ...(p.quality !== undefined ? {
          quality: p.quality
        } : {})
      });
      return {
        data_base64: data.split(',')[1],
        ...size
      };
    }
    try {
      let timer;
      const r = await Promise.race([cdp(id, 'Page.captureScreenshot', {
        format,
        ...(p.quality !== undefined ? {
          quality: p.quality
        } : {})
      }), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('TIMEOUT: The tab did not draw a picture in time; activate it (tcli browser activate) and try again')), 15000);
      })]).finally(() => clearTimeout(timer));
      return {
        data_base64: r.data,
        ...size,
        ...imageSize(r.data, format)
      };
    } finally {
      held.release();
    }
  }
  const held = await hold(id);
  try {
    let clip, region, zoomed = zoom, wanted;
    // Chrome multiplies a clip's scale by the device pixel ratio of the screen (a clip of 40x40 at scale 1 is 80x80 pixels on a Retina screen), so
    // the scale asked for is divided by it: a picture is the region in CSS pixels times the scale, as the answer says.
    const v = await page(id, 'viewport');
    const dsf = v.device_scale_factor > 0 ? v.device_scale_factor : 1;
    if (zoom || viewportScale) {
      if (!zoom) zoomed = {
        x: 0,
        y: 0,
        w: v.width,
        h: v.height
      };
      else if (zoom.x < 0 || zoom.y < 0 || zoom.x + zoom.w > v.width + 0.5 || zoom.y + zoom.h > v.height + 0.5) fail('BAD_PARAMS', `The region ${zoom.x},${zoom.y},${zoom.w},${zoom.h} is outside the viewport (${v.width}x${v.height} CSS pixels): scroll the page, give a region inside it, or use --full`);
    }
    if (p.target) {
      const d = await page(id, 'resolve', p);
      const m = await cdp(id, 'Page.getLayoutMetrics');
      wanted = p.scale ?? 1;
      clip = {
        x: d.rect.x + m.cssLayoutViewport.pageX,
        y: d.rect.y + m.cssLayoutViewport.pageY,
        width: d.rect.w,
        height: d.rect.h
      };
      region = {
        x: d.rect.x,
        y: d.rect.y,
        w: d.rect.w,
        h: d.rect.h
      };
    } else if (zoomed) {
      // shot --zoom x,y,w,h: that part of the viewport (CSS pixels, like x,y targets) at `scale` (2 by default).
      const m = await cdp(id, 'Page.getLayoutMetrics');
      wanted = p.scale ?? 2;
      clip = {
        x: zoomed.x + m.cssLayoutViewport.pageX,
        y: zoomed.y + m.cssLayoutViewport.pageY,
        width: zoomed.w,
        height: zoomed.h
      };
      region = {
        x: zoomed.x,
        y: zoomed.y,
        w: zoomed.w,
        h: zoomed.h
      };
    } else {
      const m = await cdp(id, 'Page.getLayoutMetrics');
      wanted = p.scale ?? 1;
      clip = {
        ...m.cssContentSize
      };
    }
    const r = await cdp(id, 'Page.captureScreenshot', {
      format,
      captureBeyondViewport: true,
      clip: {
        ...clip,
        scale: wanted / dsf
      },
      ...(p.quality !== undefined ? {
        quality: p.quality
      } : {})
    });
    return {
      data_base64: r.data,
      mime: `image/${format}`,
      // The size of the picture as it is (the header), else as asked.
      width: Math.round(clip.width * wanted),
      height: Math.round(clip.height * wanted),
      ...imageSize(r.data, format),
      // Where the picture lies in the viewport (CSS pixels) and its scale: a place (px, py) of the picture is x + px / scale, y + py / scale
      // for click x,y. Not for the whole page, which has no such place.
      ...(region ? {
        region,
        scale: wanted
      } : {})
    };
  } finally {
    held.release();
  }
}
// The width and height of a picture from its header (a PNG's IHDR, a JPEG's start-of-frame marker), `{}` when it cannot be read: the size a
// screenshot reports is the size of the bitmap, whatever the page's device pixel ratio or Chrome's yellow bar did to the viewport meanwhile.
function imageSize(base64, format) {
  try {
    const bytes = Uint8Array.from(atob(base64.slice(0, 65536)), c => c.charCodeAt(0));
    if (format === 'png') {
      const view = new DataView(bytes.buffer);
      return bytes[1] === 0x50 && view.getUint32(16) > 0 ? {
        width: view.getUint32(16),
        height: view.getUint32(20)
      } : {};
    }
    for (let i = 2; i + 9 < bytes.length;) {
      if (bytes[i] !== 0xff) return {};
      const marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return {
        height: bytes[i + 5] * 256 + bytes[i + 6],
        width: bytes[i + 7] * 256 + bytes[i + 8]
      };
      i += 2 + bytes[i + 2] * 256 + bytes[i + 3];
    }
  } catch {/* The size as asked. */}
  return {};
}
// Mouse and keyboard through the debugger (trusted events). `rec`: the tab is recording, so the agent item is written before the input.
async function cdpInput(id, method, p, rec = false, meta = null) {
  const page = (i, m, q) => pageCall(i, m, q, meta);
  const cdp = cdpFor(meta);
  if (method === 'input.press') {
    // The key goes to the focused element: the guard checks the focus in the page before any key event (C.5 of "Holding a command").
    if (meta?.guard?.fp) await pageCall(id, 'viewport', {}, meta);
    await siteGuard(id, meta);
    if (rec) agentItem(id, method, p);
    // The key as a keyboard sends it: `code`, the character as `text` and `unmodifiedText`, and on macOS the editing shortcuts as `commands`
    // ("Keys, typing, pasting and focus" in docs/design/browser-extension.md).
    const key = keyParams(p.key, p.modifiers);
    await cdp(id, 'Input.dispatchKeyEvent', key.down);
    await cdp(id, 'Input.dispatchKeyEvent', key.up);
    return {};
  }
  // type --focused writes to the element that has the focus already: it is looked up, not focused again (the page's own focus call would skip
  // the caret logic of an editor).
  const onFocus = method === 'input.type' && p.focused === true;
  const d = await page(id, 'resolve', {
    ...p,
    focus: method === 'input.type' && !onFocus,
    editable: method === 'input.type',
    focused: onFocus || undefined,
    record_target: rec || undefined,
    target: onFocus ? undefined : p.target || {
      x: 10,
      y: 10
    }
  });
  if (rec) agentItem(id, method, p, p.target ? brief(d) : undefined);
  const x = p.target?.x ?? d.rect.x + d.rect.w / 2,
    y = p.target?.y ?? d.rect.y + d.rect.h / 2;
  await coverAvoid(id, {
    x,
    y
  });
  // The pill (T-Agent's own control) moves away from a click or a hover on its place, and no input lands on it.
  const pointer = method === 'input.click' || method === 'input.hover';
  if (painted.has(id)) {
    if (pointer) await paint(id, {
      avoid: d.rect
    });
    if (await overlayAt(id, x, y)) {
      await paint(id);
      fail('ELEMENT_NOT_INTERACTABLE', 'This is T-Agent\'s own control');
    }
  }
  // The click point is checked in the page right before the mouse events: another element may have covered the target while the person
  // was deciding (check 4 of the fingerprint, page.js).
  if (method === 'input.click' && meta?.guard?.fp) {
    meta.guard = {
      ...meta.guard,
      point: {
        x,
        y
      }
    };
    try {
      await pageCall(id, 'viewport', {}, meta);
    } finally {
      delete meta.guard.point;
    }
  }
  await siteGuard(id, meta);
  // A click at x,y reports what is at that point now, right before the mouse events, and does not click when --expect-text is not found there.
  const point = method === 'input.click' && Number.isFinite(p.target?.x) && Number.isFinite(p.target?.y);
  const hit = point ? await page(id, 'point.hit', {
    x,
    y,
    expect_text: p.expect_text
  }) : null;
  if (method === 'input.type') {
    if (p.clear && onFocus) {
      // Nothing to resolve: select everything and delete it, as a person does.
      for (const key of [keyParams('a', [isMac() ? 'Meta' : 'Control']), keyParams('Backspace')]) {
        await cdp(id, 'Input.dispatchKeyEvent', key.down);
        await cdp(id, 'Input.dispatchKeyEvent', key.up);
      }
    } else if (p.clear) await page(id, 'input.type', {
      ...p,
      text: '',
      clear: true,
      submit: false
    });
    // --keys: one key press per character (an input-method composition for the characters no key makes), else the whole text at once.
    if (p.keys === true) for (const [name, params] of typingSteps(p.text)) await cdp(id, name, params);else await cdp(id, 'Input.insertText', {
      text: p.text
    });
    if (p.submit) await cdpInput(id, 'input.press', {
      tab_id: id,
      key: 'Enter'
    }, false, meta);
    return {};
  }
  if (method === 'input.scroll') await cdp(id, 'Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: p.dx ?? 0,
    deltaY: p.dy ?? 600
  });else if (method === 'input.hover') await cdp(id, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    modifiers: modifiers(p)
  });else for (let n = 1; n <= (p.count ?? 1); n++) {
    await cdp(id, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: p.button || 'left',
      clickCount: n,
      modifiers: modifiers(p)
    });
    await cdp(id, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: p.button || 'left',
      clickCount: n,
      modifiers: modifiers(p)
    });
  }
  if (pointer && painted.has(id)) await paint(id);
  return method === 'input.click' ? {
    clicked: {
      ref: (hit || d).ref,
      tag: (hit || d).tag,
      name: (hit || d).name,
      ...(hit ? {
        text: hit.text
      } : {})
    }
  } : {};
}
// How this extension was installed: 'development' when it is loaded unpacked (T-Agent's folder), for the bridge's reload rule.
async function installType() {
  try {
    return (await chrome.management?.getSelf?.())?.installType || null;
  } catch {
    return null;
  }
}
async function connect() {
  await ready;
  if (blocked || socket?.readyState === 0 || socket?.readyState === 1) return;
  // Tabs in T-Agent's own window that lost their ownership are taken back before the hello, so `owned_tabs` lists them.
  await adoptUnmanaged().catch(() => {});
  const config = await chrome.storage.local.get(['server_url', 'token', 'name']);
  const install = await installType();
  if (!config.token) {
    status = 'needs pairing';
    return;
  }
  try {
    const u = new URL('/api/browser-ext/ws', config.server_url || 'http://127.0.0.1:3000');
    if (!['http:', 'https:'].includes(u.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || u.username || u.password) throw new Error('Use a loopback server');
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(u);
    status = 'connecting';
  } catch {
    status = 'invalid server URL';
    return;
  }
  const ws = socket;
  ws.onopen = () => {
    send({
      type: 'hello',
      token: config.token,
      version: chrome.runtime.getManifest?.().version || null, // the version in manifest.json
      protocol: 1,
      browser: {
        name: config.name || `Chrome on ${navigator.platform}`,
        user_agent: navigator.userAgent
      },
      methods,
      features,
      install_type: install,
      // The tabs T-Agent owns now, so a T-Agent server that restarted still closes them in time (its tab care adopts them).
      owned_tabs: [...owned].slice(0, 500).map(id => ({
        tab_id: id,
        ...(kept.has(id) ? {
          keep: true
        } : {})
      })),
      // The bound handovers, so a server that restarted knows which session holds which tab.
      ...(helloHandovers().length ? {
        handovers: helloHandovers()
      } : {})
    }, true);
    clearInterval(pingTimer);
    pingTimer = setInterval(() => send({
      type: 'ping'
    }), 20000);
  };
  ws.onmessage = async e => {
    if (typeof e.data !== 'string' || new TextEncoder().encode(e.data).length > 32 * 1024 * 1024) return;
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m.type === 'welcome') {
      status = 'connected';
      retry = 0;
      serverName = typeof m.server_name === 'string' ? m.server_name.slice(0, 40) : null;
      gate.configure(m);
      // A server that restarted knows nothing of the site questions that are still open: they are announced again under their ids (C.9).
      gate.announce();
      sessions.status = gate.conn.on && gate.conn.features.includes(FEATURE.EXT_REQ) ? 'idle' : 'unsupported';
      sessions.list = [];
      sessions.total = 0;
      sessions.error = null;
      void checkHandovers().catch(() => {});
      broadcast();
      return;
    }
    if (m.type === MSG.RES) {
      onResponse(m);
      return;
    }
    if (m.type === 'reload') {
      void reloadRequest().catch(() => {});
      return;
    }
    // The person answered on the T-Agent page ("The page answers" in docs/design/browser-permissions.md): the same gates as a panel answer.
    if (m.type === MSG.APPROVAL_ANSWER) {
      const found = gate.findApproval(m.id);
      if (found?.kind === 'action') {
        // An answer the question does not offer changes nothing (the server sends only the answers it was given).
        try {
          gate.answerApproval(m.id, m.answer, 'page');
        } catch {/* Refused: nothing was open for that answer any more. */}
        return;
      }
      if (found?.kind === 'site') {
        // A page answers a site question with taking the tab back or allowing the site once; nothing else is accepted from it.
        if (m.answer !== 'take_back' && m.answer !== 'allow_once') return;
        const effect = gate.answerCrossing(found.tab_id, m.answer, 'page');
        if (effect.take_back) await takeBack(found.tab_id, 'panel');
        await persist();
        return;
      }
      // A question this worker does not have (the server restarted, or it was answered here): the server gets its confirmation (C.11).
      gateEvents.emit('approval.resolved', {
        id: String(m.id).slice(0, 40),
        outcome: 'cancelled',
        scope: null,
        by: 'system',
        reason: 'offline',
        resolved_at: Date.now()
      });
      return;
    }
    // The server removed a rule: the local additions of "always" answers no longer stand alone (C.8).
    if (m.type === MSG.RULES_CHANGED) {
      gate.dropLocalRules();
      return;
    }
    if (m.type !== 'cmd') return;
    let timer,
      rejectCommand = null;
    const meta = {
      session: m.session || null,
      cmd_id: m.id
    };
    gate.armMeta(meta);
    // A command for a server that asks the person carries the rules of its session ("Rules and local additions" in docs/design/browser-permissions.md): the gate keeps the last list per session.
    if (meta.session && Array.isArray(m.rules)) gate.noteRules(meta.session, m.rules);
    inflight++;
    const limit = Math.max(1, Math.min(m.timeout_ms ?? 30000, 120000));
    const timedOut = () => {
      // A command still waiting in its tab's queue gives up with its answer: it must not run later.
      const error = new Error('TIMEOUT: Command timed out');
      gate.dropQueued(meta, error);
      rejectCommand?.(error);
    };
    // A question to the person pauses the command's timer; an allowed answer starts it again with its full value ("The timers" in docs/design/browser-permissions.md).
    meta.hold = () => clearTimeout(timer);
    meta.unhold = () => {
      clearTimeout(timer);
      timer = setTimeout(timedOut, limit);
    };
    try {
      const result = await Promise.race([dispatch(m.method, m.params || {}, meta), new Promise((_, reject) => {
        rejectCommand = reject;
        timer = setTimeout(timedOut, limit);
      })]);
      send({
        type: 'result',
        id: m.id,
        ok: true,
        result,
        ...(meta.tab ? {
          tab: meta.tab
        } : {})
      }, m.method === 'net.get' && m.params?.raw === true);
    } catch (e) {
      const match = e.message.match(/(TAB_NOT_ALLOWED|TAB_HANDED_TO_OTHER|SITE_NOT_ALLOWED|STOPPED_BY_USER|ACTION_DENIED|ACTION_TIMEOUT|WAITING_FOR_USER|TARGET_CHANGED|EXPECT_MISMATCH|DOWNLOAD_NOT_FOUND|DOWNLOAD_NOT_READY|TAB_NOT_FOUND|TAB_RELEASED|TAB_NOT_SCRIPTABLE|TAB_AMBIGUOUS|TAB_NOT_CLOSED|REF_NOT_FOUND|ELEMENT_NOT_FOUND|ELEMENT_NOT_INTERACTABLE|TIMEOUT|EVAL_FAILED|DEBUGGER_BUSY|NOT_CAPTURING|NO_DIALOG|REQUEST_NOT_FOUND|BAD_PARAMS|UNKNOWN_METHOD|INTERNAL):\s*(.*)/s);
      send({
        type: 'result',
        id: m.id,
        ok: false,
        error: {
          code: match?.[1] || 'INTERNAL',
          message: match?.[2] || e.message
        },
        ...(meta.tab ? {
          tab: meta.tab
        } : {})
      });
    } finally {
      clearTimeout(timer);
      inflight--;
      void maybeReload().catch(() => {});
    }
  };
  ws.onclose = async e => {
    if (socket !== ws) return;
    clearInterval(pingTimer);
    socket = null;
    failRequests('The connection to T-Agent closed');
    // The person cannot answer any more and the commands are gone: every open question is cancelled as offline (C.3).
    gate.cancelAll('offline');
    broadcast();
    if (e.code === 4401) {
      clearTimeout(retryTimer);
      blocked = true;
      status = 'needs pairing';
      await persist();
      return;
    }
    status = 'disconnected';
    schedule();
  };
  ws.onerror = () => ws.close();
}
function schedule() {
  clearTimeout(retryTimer);
  if (!blocked) retryTimer = setTimeout(connect, [1000, 2000, 5000, 10000, 30000][Math.min(retry++, 4)]);
}
chrome.alarms.create('browser-reconnect', {
  periodInMinutes: 1
});
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'browser-reconnect') void connect();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.token || changes.server_url)) {
    blocked = false;
    void persist();
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    if (socket) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
    void connect();
  }
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  const run = async () => {
    await ready;
    if (m.type === 'record.item') {
      const id = sender.tab?.id,
        r = recordings.get(id);
      if (r?.id === m.recording_id) {
        await allowed(await chrome.tabs.get(id));
        // Pictures are the worker's own (frames.js); a page recorder never sends one.
        if (m.item.kind !== 'nav' && m.item.kind !== 'frame') item(id, m.item.kind, m.item);
      }
      return {};
    }
    if (m.type === 'user.input') {
      if (Number.isInteger(sender.tab?.id)) await userUsed(sender.tab.id, 'input');
      return {};
    }
    // The cover's "Take control" button (cover.js runs in the page's isolated world, so `sender.tab` is set): only for the sender's own tab.
    if (m.type === 'cover.take') {
      if (sender.id === chrome.runtime.id && Number.isInteger(sender.tab?.id) && !(sender.frameId > 0)) await takeControl(sender.tab.id);
      return {};
    }
    // The pill of the overlay (the page's isolated world, so `sender.tab` is set): only these three, and only for its own tab.
    if (Object.values(PILL).includes(m.type)) return pillMessage(m, sender);
    if (!sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`) && sender.tab) return {};
    if (m.type === 'status') return {
      status,
      blocked
    };
    if (m.type === 'popup.state') {
      const [t] = await chrome.tabs.query({
        active: true,
        currentWindow: true
      });
      let how = null;
      try {
        how = await allowed(t);
      } catch {/* No permission. */}
      return {
        tab_id: t?.id,
        how,
        status,
        scriptable: scriptable(t?.url),
        recording: recordings.has(t?.id),
        server_name: serverName,
        legacy: status === 'connected' && !gate.conn.on,
        kind: t ? kindOf(t.id) : 'yours',
        side_panel: true
      };
    }
    if (m.type?.startsWith('panel.') || m.type?.startsWith('options.')) return panelMessage(m, sender);
    if (m.type === 'handover') {
      // With a server that binds sessions a tab is handed to a session from the side panel (panel.handover); this one is the older way.
      if (gate.conn.on) fail('BAD_PARAMS', 'Choose the session in the T-Agent side panel');
      const t = await chrome.tabs.get(m.tab_id);
      if (!scriptable(t.url)) fail('TAB_NOT_SCRIPTABLE', 'This page cannot be controlled');
      handed.add(t.id);
      await persist();
      await badge(t.id);
      event('tab.handed', {
        tab_id: t.id,
        url: t.url,
        title: t.title
      });
      return {};
    }
    if (m.type === 'takeback') {
      if (gate.conn.on) await stopTab(m.tab_id, 'panel');
      await release(m.tab_id);
      return {};
    }
    return {};
  };
  run().then(reply, e => reply({
    error: e.message
  }));
  return true;
});
chrome.tabs.onRemoved.addListener((id, info) => {
  if (info?.windowId !== undefined) removedAt.set(info.windowId, Date.now());
  void (async () => {
    await ready;
    // The tab was replaced by another id (onReplaced came first): everything moved already, nothing closed.
    if (recent(replacedTo, id)) return;
    const was = owned.has(id) || handed.has(id);
    // Remembered for a moment: an onReplaced that arrives after this takes the ownership over to the new id.
    if (was) {
      for (const key of [...gone.keys()]) recent(gone, key);
      gone.set(id, {
        at: Date.now(),
        owned: owned.has(id),
        handed: handed.has(id),
        kept: kept.has(id),
        opener: joined.get(id),
        gate: gate.snapshotTab(id)
      });
    }
    // A closed tab is gone, not released: its memory is dropped (kept a moment for an onReplaced that comes after).
    if (released.has(id)) {
      for (const key of [...goneReleased.keys()]) recent(goneReleased, key);
      goneReleased.set(id, {
        at: Date.now(),
        entry: released.get(id)
      });
      released.delete(id);
    }
    lastCommandAt.delete(id);
    gate.forget(id, new Error('TAB_NOT_FOUND: Tab no longer exists'));
    painted.delete(id);
    coverOn.delete(id);
    coverWindows.delete(id);
    await stopRecord(id, 'tab closed');
    await detach(id);
    owned.delete(id);
    joined.delete(id);
    handed.delete(id);
    kept.delete(id);
    quietUntil.delete(id);
    calmUntil.delete(id);
    await persist();
    if (lastTab === id) lastTab = undefined;
    if (was) event('tab.closed', {
      tab_id: id
    });
  })();
});
// Chrome gives a tab a new id when it replaces its page (a prerendered page that is activated, a discarded tab that comes back, some process
// swaps) and fires onReplaced(added, removed). Everything a tab id carries moves to the new id ("Tab ownership" in docs/design/browser-extension.md).
const REPLACE_MEMORY_MS = 10000;
function recent(map, id) {
  const entry = map.get(id);
  if (entry && Date.now() - entry.at > REPLACE_MEMORY_MS) {
    map.delete(id);
    return undefined;
  }
  return entry;
}
// The id a tab has now (a command that started on the old id answers with the new one).
function liveId(id) {
  for (let n = 0; n < 8; n++) {
    const entry = recent(replacedTo, id);
    if (!entry) break;
    id = entry.to;
  }
  return id;
}
// Synchronous: sets and maps keyed by the tab id. Returns whether T-Agent owned or held the tab.
function moveState(from, to) {
  let known = false;
  for (const set of [owned, handed, kept]) if (set.delete(from)) {
    set.add(to);
    known = true;
  }
  if (joined.has(from)) {
    joined.set(to, joined.get(from));
    joined.delete(from);
  }
  for (const [tab, opener] of joined) if (opener === from) joined.set(tab, to);
  if (grouping.delete(from)) grouping.add(to);
  if (gate.handoverOf(from) || gate.ownerOf(from)) known = true;
  gate.move(from, to);
  if (painted.delete(from)) painted.add(to);
  for (const map of [quietUntil, calmUntil, busy, dialogs, lastCommandAt]) if (map.has(from)) {
    map.set(to, map.get(from));
    map.delete(from);
  }
  if (lastTab === from) lastTab = to;
  return known;
}
// The recording the tab is in: its map key, its main tab, the tabs it opened (and their openers) and the picture waiting for the old id.
function moveRecording(from, to) {
  const r = recordings.get(from);
  if (!r) return null;
  recordings.delete(from);
  recordings.set(to, r);
  if (r.main === from) r.main = to;
  if (r.tabs.has(from)) {
    r.tabs.set(to, r.tabs.get(from));
    r.tabs.delete(from);
  }
  for (const state of r.tabs.values()) if (state.opener === from) state.opener = to;
  const pending = r.frames?.pending.get(from);
  if (pending) {
    clearTimeout(pending.timer);
    r.frames.pending.delete(from);
  }
  return r;
}
// The debugger session of the old id is gone: the capture (its requests and console lines too) is attached again on the new id. When that is not
// possible (DevTools holds it), a recording that started in the tab ends with that reason; a joined tab only leaves the recording.
async function moveCapture(from, to, r) {
  const old = captures.get(from);
  if (!old) return;
  // A kept short attach is not carried over: the next command on the new id attaches again.
  if (old.kept) {
    await detach(from);
    return;
  }
  captures.delete(from);
  try {
    await chrome.debugger.detach({
      tabId: from
    });
  } catch {/* The session went with the old tab. */}
  try {
    const next = await attach(to, {
      ...old.options
    });
    next.requests = old.requests;
    next.console = old.console;
    next.manual = old.manual;
  } catch (e) {
    if (r && recordings.get(to) === r) await stopRecord(to, `tab replaced and the debugger could not attach (${String(e.message).split(':')[0]})`);
  }
}
async function replaceTab(addedTabId, removedTabId) {
  await ready;
  if (!Number.isInteger(addedTabId) || !Number.isInteger(removedTabId) || addedTabId === removedTabId) return;
  replacedTo.set(removedTabId, {
    to: addedTabId,
    at: Date.now()
  });
  const snap = recent(gone, removedTabId);
  gone.delete(removedTabId);
  let known = moveState(removedTabId, addedTabId);
  const movedReleased = moveReleased(removedTabId, addedTabId);
  if (!known && snap) {
    // onRemoved of the old id was handled first: the ownership it dropped comes back (the recording of that tab has ended).
    if (snap.owned) owned.add(addedTabId);
    if (snap.handed) handed.add(addedTabId);
    if (snap.kept) kept.add(addedTabId);
    if (Number.isInteger(snap.opener)) joined.set(addedTabId, snap.opener);
    gate.restoreTab(addedTabId, snap.gate);
    known = true;
  }
  const r = moveRecording(removedTabId, addedTabId);
  if (!known && !r) {
    // Not a tab T-Agent knew: it may still be an unmanaged tab of T-Agent's own window.
    if (movedReleased) await persist();
    await adoptUnmanaged().catch(() => {});
    return;
  }
  await persist();
  event('tab.replaced', {
    from: removedTabId,
    to: addedTabId
  });
  if (r) item(addedTabId, 'tab', {
    action: 'replaced',
    tab: addedTabId,
    from: removedTabId
  });
  await moveCapture(removedTabId, addedTabId, r);
  await badge(addedTabId);
  // The new document has no page recorder, no input watcher and no cover yet.
  coverOn.delete(removedTabId);
  coverWindows.delete(removedTabId);
  void coverSync(addedTabId, {
    force: true
  });
  if (r && recordings.get(addedTabId) === r) await install(addedTabId, true).catch(() => {});
  void watchUser(addedTabId);
}
chrome.tabs.onReplaced?.addListener((addedTabId, removedTabId) => {
  void replaceTab(addedTabId, removedTabId).catch(() => {});
});
// A main frame committed a document: an allow-once ends with the next one ("The site question (the crossing)" in docs/design/browser-permissions.md), and the address is checked.
chrome.webNavigation?.onCommitted?.addListener(d => {
  if (d.frameId !== 0) return;
  void (async () => {
    await ready;
    // A new document has no fingerprint to keep: a question about the old one is cancelled as a changed page (own tabs' questions too).
    gate.pageChanged(d.tabId);
    if (!gate.handoverOf(d.tabId)?.session) return;
    gate.committed(d.tabId, d.url);
    gate.settle(d.tabId, d.url);
    await persist();
  })().catch(() => {});
});
// The cover goes onto every new document of a controlled tab as early as Chrome lets an extension: at the commit, before the page's own scripts run
// (injectImmediately), so there is no moment when the person's input reaches the new page. Frames of the page (an iframe commits its own document) get
// their listeners too; only the top frame draws the pill.
chrome.webNavigation?.onCommitted?.addListener(d => {
  void (async () => {
    await ready;
    if (!coverWanted(d.tabId) || !scriptable(d.url)) return;
    if (d.frameId === 0) {
      // A new document: the old agent window is over with it.
      const w = coverWindows.get(d.tabId);
      if (w) clearTimeout(w.timer);
      coverWindows.delete(d.tabId);
    }
    if (await coverRun(d.tabId, {
      on: true
    }, {
      frameId: d.frameId
    }) && d.frameId === 0 && !coverOn.has(d.tabId)) {
      coverOn.add(d.tabId);
      persistCovered();
    }
  })().catch(() => {});
});
// Tabs of a "T-Agent" group that are in none of the sets ("Unmanaged tabs" in docs/design/browser-extension.md): the person's drag took the tab
// out and back, a restart lost the state, a tab id was replaced unnoticed. In T-Agent's own windows (its shared window, a recording's own window)
// nothing but T-Agent puts a tab into the group, so such a tab is adopted (owned, not kept; the bridge hears `tab.adopted` and its 30 minutes
// apply). In any other window the person may have moved the tab there on purpose: it is only listed (`unmanaged` of tabs.list), never closed.
const UNMANAGED_MAX = 50;
async function personLooksAt(t) {
  if (!t.active) return false;
  try {
    return !!(await chrome.windows.get(t.windowId)).focused;
  } catch {
    return false;
  }
}
export async function adoptUnmanaged() {
  await ready;
  let groups;
  try {
    groups = await chrome.tabGroups.query({
      title: 'T-Agent'
    });
  } catch {
    return {
      adopted: [],
      unmanaged: []
    };
  }
  const mine = new Set([...(Number.isInteger(agentWindowId) ? [agentWindowId] : []), ...ownWindows]);
  const adopted = [],
    unmanaged = [];
  for (const g of groups) {
    let list;
    try {
      list = await chrome.tabs.query({
        groupId: g.id
      });
    } catch {
      continue;
    }
    for (const t of list) {
      if (!Number.isInteger(t.id) || owned.has(t.id) || handed.has(t.id) || grouping.has(t.id)) continue;
      if (mine.has(t.windowId ?? g.windowId) && !(await personLooksAt(t))) {
        owned.add(t.id);
        adopted.push(t.id);
      } else unmanaged.push(t);
    }
  }
  if (adopted.length) {
    await persist();
    for (const id of adopted) {
      event('tab.adopted', {
        tab_id: id
      });
      void watchUser(id);
    }
  }
  return {
    adopted,
    unmanaged
  };
}
// Whether tab `id` is really outside the "T-Agent" group now (re-read, the event's tab can be stale): ungrouped, or in a group with another title.
// A tab that is gone is onRemoved's; a group that cannot be read is tried once more after a moment, and when it still cannot be read the tab
// keeps its ownership.
const GROUP_RETRY_MS = 300;
async function leftGroup(id) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let t;
    try {
      t = await chrome.tabs.get(id);
    } catch {
      return false;
    }
    if (!(t.groupId >= 0)) return true;
    try {
      return (await chrome.tabGroups.get(t.groupId)).title !== 'T-Agent';
    } catch {
      if (attempt === 0) await sleep(GROUP_RETRY_MS);
    }
  }
  return false;
}
async function releaseUngrouped(id) {
  const since = sinceCommand(id);
  await stopRecord(id, 'tab released');
  await detach(id);
  owned.delete(id);
  joined.delete(id);
  kept.delete(id);
  const entry = rememberReleased(id, 'ungrouped', gate.ownerOf(id)?.key ?? null);
  entry.host = await hostOfTab(id);
  await persist();
  event('tab.used', {
    tab_id: id,
    how: 'ungrouped',
    host: entry.host,
    since_command_ms: since
  });
}
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  void (async () => {
    await ready;
    if (grouping.has(id) || !owned.has(id) && !handed.has(id)) return;
    // A handed tab that went to another site (a redirect, a followed link, the person typing an address) pauses the session for that tab.
    if (change.url && gate.handoverOf(id)?.session) {
      gate.settle(id, change.url);
      void persist();
    }
    // A new document has no overlay yet.
    if (change.status === 'complete' && gate.conn.on && gate.stateOf(id) !== 'idle') void paint(id);
    // The person took the tab out of the group (or out of T-Agent's window): theirs from now on, like a tab they used. Only the group facts
    // decide ("Tab ownership"): a page that is not scriptable for the moment (it navigates, a chrome:// address) or a failing lookup keeps it.
    if (change.groupId !== undefined && !handed.has(id) && !joined.has(id) && (await leftGroup(id)) && owned.has(id) && !grouping.has(id)) await releaseUngrouped(id);
    if (change.url) {
      const r = recordings.get(id);
      // tabs.open with `record`: Chrome may still report the about:blank the tab started on.
      // A tab the recorded page opened may start on about:blank too (window.open() and then a new address).
      if (r && change.url === 'about:blank' && (id !== r.main || Date.now() < (r.openingUntil || 0))) return;
      if (r) {
        // Inside a tcli go / back / forward: the item has source 'agent'. Other address changes (a followed link, a redirect, the
        // person typing an address) have no source: they are what happened, not an action.
        const agent = r.agentNav && Date.now() < r.agentNav.until ? r.agentNav : null;
        // An opened tab's first address is in its `tab` item already.
        if (!agent?.quiet && !(id !== r.main && change.url === urlOf(r, id))) item(id, 'nav', {
          from: urlOf(r, id),
          to: change.url,
          transition: change.status === 'loading' ? 'navigation' : 'history',
          ...(agent ? {
            source: 'agent',
            action: agent.action
          } : {})
        });
        if (agent) agent.seen = true;
        setUrl(r, id, change.url);
      }
      if (!scriptable(change.url)) {
        await stopRecord(id, 'page not scriptable');
        await detach(id);
      } else try {
        await page(id, 'invalidate');
      } catch {/* A new document is loading. */}
    }
    // The cover is checked again on the finished document (idempotent; it covers a document the earlier injection missed).
    if (change.status === 'complete') void coverSync(id, {
      force: true
    });
    if (change.status === 'complete') try {
      await allowed(tab);
      await install(id, false, 'complete');
      await watchUser(id);
    } catch {/* Protected page or released. */}
  })();
});
chrome.tabs.onDetached?.addListener((id, info) => removedAt.set(info.oldWindowId, Date.now()));
// The person activated a T-Agent tab: it counts only in a window that has the focus (the person is there), not for T-Agent's own activations
// (quietUntil) and not when Chrome picked it because a tab of that window closed or moved out a moment ago.
const ACTIVATION_SETTLE_MS = 300;
// An activation of a T-Agent tab that the agent is using is not the person's use ("Focus and closing" in docs/design/browser-extension.md): a command
// is running on it, the last one ended less than AGENT_GRACE_MS ago, or the page is still loading. Since extension 1.6.0 an activation releases nothing
// at all (the cover keeps the tab T-Agent's: "Cover and Take control"); the guard only decides, for a recorded tab, whether the activation is the
// person's (the tab becomes kept) or the agent's own.
const AGENT_GRACE_MS = 60000;
async function agentGuard(id) {
  if (busy.get(id)) return true;
  if (lastCommandAt.has(id) && Date.now() - lastCommandAt.get(id) < AGENT_GRACE_MS) return true;
  try {
    return (await chrome.tabs.get(id)).status === 'loading';
  } catch {
    return false;
  }
}
chrome.tabs.onActivated?.addListener(({
  tabId,
  windowId
}) => {
  void (async () => {
    await ready;
    if (!owned.has(tabId) || handed.has(tabId)) return;
    await new Promise(r => setTimeout(r, ACTIVATION_SETTLE_MS));
    if (Date.now() < (quietUntil.get(tabId) || 0) || Date.now() - (removedAt.get(windowId) || 0) < 1500) return;
    let w;
    try {
      w = await chrome.windows.get(windowId);
    } catch {
      return;
    }
    if (!w.focused || !owned.has(tabId) || handed.has(tabId)) return;
    // Since extension 1.6.0 the person's activation releases nothing: a recorded tab becomes kept, every other tab only reports `tab.touched`.
    if (recordings.has(tabId) && !await agentGuard(tabId)) {
      await userUsed(tabId, 'activated');
      return;
    }
    event('tab.touched', {
      tab_id: tabId,
      how: 'activated'
    });
  })().catch(() => {});
});
chrome.debugger.onDetach.addListener((source, reason) => {
  // Also a kept short attach: the person pressed Cancel on the bar or opened DevTools; the next command attaches again.
  const s = lost(source.tabId);
  if (s) void stopRecord(source.tabId, reason === 'target_closed' ? 'tab closed' : 'debugger detached');
});
// ---- The gate's hooks: overlay, requests to the server, the panel ("The gate: session, site, stop" in docs/design/browser-permissions.md) ----
const OVERLAY_MODES = {
  working: 'work',
  paused: 'wait',
  waiting: 'wait',
  stopped: 'stopped',
  idle: 'none'
};
// A tab's state changed: its badge and its overlay follow.
function gateState(id, state, info) {
  // With an older server there is no state to show: the worker behaves as extension 1.0.9 did.
  if (!gate.conn.on) return;
  void badge(id).catch(() => {});
  void paint(id).catch(() => {});
  if (info?.changed) persistSoon();
}
function persistSoon() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      void persist().catch(() => {});
    } catch {/* The extension is shutting down. */}
  }, 300);
  persistTimer.unref?.();
}
// Paints the overlay (frame and pill, overlay.js) into the tab for its state: `extra.avoid` is the rect of a target the pill must move away from.
// Hidden for the moment of a screenshot. Only with a server that binds sessions (an older one has no state to show).
async function paint(id, extra = {}) {
  if (!gate.conn.on) return;
  const mode = hiddenOverlay.has(id) ? 'none' : OVERLAY_MODES[gate.stateOf(id)] || 'none';
  if (mode === 'none' && !painted.has(id)) return;
  try {
    const t = await chrome.tabs.get(id);
    if (!scriptable(t.url || t.pendingUrl)) {
      painted.delete(id);
      return;
    }
    await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: paintOverlay,
      args: [{
        mode,
        session_name: labelOf(gate.sessionOf(id)),
        shortcut: shortcutKeys,
        avoid: extra.avoid || null,
        // The ring of an open question ("The ring" in docs/design/browser-permissions.md): around the element the question is about.
        ring: (a => a && a.ring ? {
          ref: a.ring.ref,
          rect: a.ring.rect,
          label: 'Waiting for you'
        } : null)(gate.approvalOf(id))
      }]
    });
    if (mode === 'none') painted.delete(id);else painted.add(id);
  } catch {/* The page is loading or gone: the next state paints again. */}
}
// Whether the point (x, y) of the page is T-Agent's own overlay (the pill): no input of a command lands there.
async function overlayAt(id, x, y) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: {
        tabId: id
      },
      func: (x, y) => {
        const el = document.elementFromPoint(x, y);
        return !!(el && (el.hasAttribute('data-tagent-overlay') || el.closest?.('[data-tagent-overlay]')));
      },
      args: [x, y]
    });
    return !!r?.result;
  } catch {
    return false;
  }
}
// ---- Requests to the server (`req` / `res`; "Wire: sessions and requests" in docs/design/browser-permissions.md) ----
function request(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (socket?.readyState !== WebSocket.OPEN || !gate.conn.features.includes(FEATURE.EXT_REQ)) {
      reject(new Error('UNSUPPORTED: This server does not answer requests from the browser'));
      return;
    }
    const id = `q_${++reqSeq}`;
    const timer = setTimeout(() => {
      pendingReqs.delete(id);
      reject(new Error('TIMEOUT: The server did not answer in time'));
    }, 10000);
    timer.unref?.();
    pendingReqs.set(id, {
      resolve,
      reject,
      timer
    });
    send({
      type: MSG.REQ,
      id,
      method,
      params
    }, true);
  });
}
function onResponse(m) {
  const entry = pendingReqs.get(m?.id);
  if (!entry) return;
  pendingReqs.delete(m.id);
  clearTimeout(entry.timer);
  if (m.ok) entry.resolve(m.result ?? {});else entry.reject(new Error(`${m.error?.code || 'INTERNAL'}: ${m.error?.message || 'The server refused the request'}`));
}
function failRequests(message) {
  for (const [id, entry] of pendingReqs) {
    clearTimeout(entry.timer);
    entry.reject(new Error(`TIMEOUT: ${message}`));
    pendingReqs.delete(id);
  }
}
const str = (value, n) => typeof value === 'string' ? value.slice(0, n) : null;
async function loadSessions(force = false) {
  if (!gate.conn.on || !gate.conn.features.includes(FEATURE.EXT_REQ)) {
    sessions.status = 'unsupported';
    return;
  }
  if (!force && sessions.status === 'ready' && Date.now() - sessions.at < 5000) return;
  sessions.status = 'loading';
  broadcast();
  try {
    const r = await request(REQ.SESSIONS_LIST, {});
    sessions.list = (Array.isArray(r.sessions) ? r.sessions : []).slice(0, 50).filter(x => x && typeof x.key === 'string').map(x => ({
      key: x.key.slice(0, 200),
      task_id: str(x.task_id, 40),
      terminal_id: str(x.terminal_id, 80),
      name: str(x.name, 60),
      task_title: str(x.task_title, 80),
      agent: ['claude'].includes(x.agent) ? x.agent : null,
      engine: str(x.engine, 40),
      state: ['running', 'waiting', 'done', 'idle'].includes(x.state) ? x.state : 'idle',
      last_browser_at: Number.isFinite(x.last_browser_at) ? x.last_browser_at : null
    }));
    sessions.total = Number.isInteger(r.total) ? r.total : sessions.list.length;
    sessions.status = 'ready';
    sessions.error = null;
  } catch (e) {
    sessions.status = 'error';
    sessions.error = String(e.message).slice(0, 200);
  }
  sessions.at = Date.now();
  broadcast();
}
// ---- The options page: the default mode and the saved permissions ("Modes, saved permissions and the default" in
// docs/design/browser-permissions.md) ----
let defaultMode = 'ask',
  prefsFor = null; // the socket whose prefs.get answer is in defaultMode
async function loadPrefs(force = false) {
  // A server that keeps no permissions has no preference to read; the default is the one of extension 1.1.0.
  if (!gate.conn.approval || !gate.conn.features.includes(FEATURE.EXT_REQ)) {
    defaultMode = 'ask';
    return;
  }
  if (!force && prefsFor === socket) return;
  try {
    const r = await request(REQ.PREFS_GET, {});
    defaultMode = MODES.includes(r.default_mode) ? r.default_mode : 'ask';
    prefsFor = socket;
    broadcast();
  } catch {/* An error keeps the value that is in effect. */}
}
// The requests of the options page need a server that keeps the permissions.
function needServer() {
  if (!gate.conn.approval) fail('UNSUPPORTED', 'This T-Agent does not keep browser permissions; update it');
}
// A rule as the options page draws it (`rules.list`; "Rules and the default mode" in docs/design/browser-permissions.md): plain values, cut strings.
function cleanRule(x) {
  if (!x || typeof x !== 'object') return null;
  const session = x.session && typeof x.session === 'object' ? x.session : {};
  return {
    id: str(x.id, 20),
    session_key: str(x.session_key, 200),
    session: {
      name: str(session.name, 60),
      task_title: str(session.task_title, 80),
      agent: ['claude'].includes(session.agent) ? session.agent : null
    },
    site: str(x.site, 200),
    kinds: (Array.isArray(x.kinds) ? x.kinds : []).filter(k => typeof k === 'string').slice(0, 12).map(k => k.slice(0, 40)),
    created_at: Number.isFinite(x.created_at) ? x.created_at : null,
    live: x.live === true
  };
}
const helloHandovers = () => [...handed].filter(id => gate.handoverOf(id)?.session).slice(0, 100).map(id => {
  const h = gate.handoverOf(id);
  return {
    tab_id: id,
    session_key: h.session.key,
    site: h.sites[0]?.key || null,
    mode: h.mode
  };
});
// After a start or a new welcome: a handed tab that is on another site than its handover raises its question again (it is a fact of the tab).
async function checkHandovers() {
  await ready;
  for (const id of [...handed]) {
    if (!gate.handoverOf(id)?.session) continue;
    try {
      const t = await chrome.tabs.get(id);
      gate.settle(id, t.url || t.pendingUrl);
    } catch {/* Gone: onRemoved has it. */}
  }
}
// ---- Stop, Resume, Take back ----
const controlled = id => handed.has(id) || owned.has(id) || gate.tabIds().includes(id);
async function stopLoading(id) {
  try {
    // A kept short attach is used as it is; otherwise the debugger attaches for the moment (no Network.enable: a page that hangs while it loads).
    if (captures.has(id)) {
      await cdp(id, 'Page.stopLoading');
      return;
    }
    await chrome.debugger.attach({
      tabId: id
    }, '1.3');
    try {
      await chrome.debugger.sendCommand({
        tabId: id
      }, 'Page.stopLoading');
    } finally {
      await chrome.debugger.detach({
        tabId: id
      }).catch(() => {});
    }
  } catch {/* Another debugger is attached, or the tab is gone: the Stop still holds the session. */}
}
async function stopTab(id, by) {
  await ready;
  if (!Number.isInteger(id) || !controlled(id)) return {
    cancelled: 0,
    refused: 0
  };
  // A navigation in flight is stopped in the page too.
  if (gate.runningOf(id).some(m => m.stepMethod === 'tabs.navigate')) await chrome.scripting.executeScript({
    target: {
      tabId: id
    },
    func: () => window.stop()
  }).catch(() => {});
  // window.stop() does not end a navigation the browser started (tabs.update): Chrome's own "stop loading" does, through the debugger.
  if (gate.runningOf(id).some(m => m.stepMethod === 'tabs.navigate')) await stopLoading(id);
  const r = gate.stop(id, by);
  await persist();
  return r;
}
async function stopAll(by) {
  await ready;
  let cancelled = 0,
    refused = 0;
  for (const id of gate.tabIds()) if (['working', 'waiting'].includes(gate.stateOf(id))) {
    const r = await stopTab(id, by);
    cancelled += r.cancelled;
    refused += r.refused;
  }
  return {
    cancelled,
    refused
  };
}
async function resumeTab(id) {
  await ready;
  gate.resume(id);
  await persist();
}
async function takeBack(id, by) {
  // A question open on the tab ends as taken back, not as a Stop: the release alone ends its held command, which answers "the person took
  // this tab back" (D.1). Without a question a Take back is a Stop and then a release, as it always was.
  const question = gate.closeApproval(id, 'cancelled', 'taken_back', null, by);
  if (!question) await stopTab(id, by);
  await release(id);
}
chrome.commands?.onCommand?.addListener(command => {
  if (command !== 'stop-session') return;
  void (async () => {
    await ready;
    const [t] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true
    });
    // On a tab that has a session: that tab. Anywhere else the key stops everything: a panic key must always do something, and Resume undoes it.
    if (t && gate.sessionOf(t.id)) await stopTab(t.id, 'shortcut');else await stopAll('shortcut');
  })().catch(() => {});
});
void chrome.commands?.getAll?.().then(list => {
  const key = (list || []).find(c => c.name === 'stop-session')?.shortcut;
  if (key) shortcutKeys = key;
}).catch(() => {});
try {
  void chrome.sidePanel?.setPanelBehavior?.({
    openPanelOnActionClick: false
  })?.catch?.(() => {});
} catch {/* No side panel API. */}
// ---- The pill ----
async function pillMessage(m, sender) {
  const id = sender.tab?.id;
  if (!Number.isInteger(id) || sender.id !== chrome.runtime.id || !controlled(id)) return {};
  if (m.type === PILL.STOP) await stopTab(id, 'pill');
  else if (m.type === PILL.RESUME) await resumeTab(id);
  else if (m.type === PILL.REVIEW) await chrome.sidePanel?.open?.({
    windowId: sender.tab.windowId
  })?.catch?.(() => {});
  return {};
}
// ---- The side panel ----
const kindOf = id => handed.has(id) ? gate.handoverOf(id)?.session ? 'handed' : 'unbound' : owned.has(id) ? 'owned' : 'yours';
const ownerWindow = windowId => windowId === agentWindowId ? 'agent' : ownWindows.has(windowId) ? 'own' : 'other';
const shown = (value, n) => cut(redactUrl(String(value || '')), n).text;
async function tabView(t) {
  const id = t.id,
    kind = kindOf(id),
    v = gate.view(id),
    url = t.url || t.pendingUrl || '',
    site = siteOf(url);
  return {
    tab_id: id,
    title: cut(String(t.title || ''), 200).text,
    url: shown(url, 300),
    favicon: typeof t.favIconUrl === 'string' && /^https?:/.test(t.favIconUrl) ? t.favIconUrl.slice(0, 300) : null,
    site: site ? {
      key: site.key,
      label: site.label
    } : null,
    scriptable: scriptable(url),
    kind,
    session: kind === 'yours' ? null : v.session && {
      key: v.session.key,
      name: v.session.name,
      task_title: v.session.task_title,
      agent: v.session.agent,
      engine: v.session.engine
    },
    handover: kind === 'handed' ? v.handover : null,
    state: kind === 'yours' ? 'idle' : v.state,
    idle_since: kind === 'yours' ? null : v.idle_since,
    step_no: v.step_no,
    queued: v.queued,
    current: v.current,
    steps: v.steps,
    stop: v.stop,
    crossing: v.crossing && {
      ...v.crossing,
      from: {
        ...v.crossing.from,
        url: shown(v.crossing.from.url, 300)
      },
      to: {
        ...v.crossing.to,
        url: shown(v.crossing.to.url, 300)
      }
    },
    approval: v.approval,
    decisions: v.decisions,
    owned: kind === 'owned' ? {
      window: ownerWindow(t.windowId),
      keep: kept.has(id)
    } : null,
    // A running recording of this tab (also a tab the recorded page opened): the panel offers "Mark this step".
    recording: recordings.has(id)
  };
}
async function panelState(windowId) {
  const [active] = await chrome.tabs.query(Number.isInteger(windowId) ? {
    active: true,
    windowId
  } : {
    active: true,
    lastFocusedWindow: true
  });
  const rows = [];
  for (const t of await chrome.tabs.query({})) if (handed.has(t.id) || owned.has(t.id)) {
    const v = gate.view(t.id),
      site = siteOf(t.url || t.pendingUrl || '');
    rows.push({
      tab_id: t.id,
      title: cut(String(t.title || ''), 200).text,
      site_label: site?.label || '',
      favicon: typeof t.favIconUrl === 'string' && /^https?:/.test(t.favIconUrl) ? t.favIconUrl.slice(0, 300) : null,
      kind: kindOf(t.id),
      session: v.session && {
        name: v.session.name,
        agent: v.session.agent,
        engine: v.session.engine
      },
      state: v.state
    });
  }
  return {
    v: 1,
    connection: {
      status,
      server_name: serverName,
      legacy: status === 'connected' && !gate.conn.on,
      features: [...gate.conn.features]
    },
    tab: active ? await tabView(active) : null,
    tabs: rows,
    counts: {
      tabs: rows.length,
      working: rows.filter(r => r.state === 'working').length
    },
    sessions: {
      status: sessions.status,
      list: sessions.list,
      total: sessions.total,
      error: sessions.error
    },
    prefs: {
      default_mode: defaultMode
    },
    shortcut: shortcutKeys
  };
}
// At most one state per 100 ms to every connected panel.
function broadcast() {
  if (!panelPorts.size) return;
  const wait = lastPost + 100 - Date.now();
  if (wait > 0) {
    if (!postTimer) {
      postTimer = setTimeout(() => {
        postTimer = null;
        broadcast();
      }, wait);
      postTimer.unref?.();
    }
    return;
  }
  lastPost = Date.now();
  for (const [port, windowId] of [...panelPorts]) void panelState(windowId).then(state => port.postMessage({
    type: PANEL.STATE,
    state
  })).catch(() => panelPorts.delete(port));
}
chrome.runtime.onConnect?.addListener(port => {
  if (port.name !== PANEL.PORT) return;
  const origin = `chrome-extension://${chrome.runtime.id}/`;
  // Only the extension's own pages: not a page of the web, not another extension.
  if (port.sender?.id !== undefined && port.sender.id !== chrome.runtime.id || port.sender?.url && !port.sender.url.startsWith(origin)) {
    port.disconnect?.();
    return;
  }
  panelPorts.set(port, null);
  port.onDisconnect?.addListener(() => panelPorts.delete(port));
  port.onMessage?.addListener(m => {
    if (m?.type !== PANEL.HELLO) return;
    panelPorts.set(port, Number.isInteger(m.window_id) ? m.window_id : null);
    lastPost = 0;
    broadcast();
    void loadSessions().catch(() => {});
    void loadPrefs().catch(() => {});
  });
});
async function panelMessage(m, sender) {
  const origin = `chrome-extension://${chrome.runtime.id}/`;
  if (sender.url !== undefined && !sender.url.startsWith(origin)) return {};
  await ready;
  const id = m.tab_id;
  const needTab = () => {
    if (!Number.isInteger(id)) fail('BAD_PARAMS', 'tab_id is required');
  };
  switch (m.type) {
    case PANEL.SESSIONS:
      await loadSessions(m.refresh === true);
      return {
        ok: true
      };
    case PANEL.TAB:
      {
        needTab();
        const t = await chrome.tabs.get(id);
        if (!handed.has(id) && !owned.has(id)) fail('TAB_NOT_ALLOWED', 'Not a T-Agent tab');
        return {
          ok: true,
          tab: await tabView(t)
        };
      }
    case PANEL.HANDOVER:
      {
        needTab();
        if (!gate.conn.on) fail('BAD_PARAMS', 'This server does not bind sessions; use the older handover');
        const t = await chrome.tabs.get(id);
        if (!scriptable(t.url)) fail('TAB_NOT_SCRIPTABLE', 'This page cannot be controlled');
        let session = sessions.list.find(x => x.key === m.session_key);
        if (!session) {
          await loadSessions(true);
          session = sessions.list.find(x => x.key === m.session_key);
        }
        if (!session) fail('BAD_PARAMS', 'Unknown session');
        const h = gate.handOver(t.id, {
          session,
          url: t.url,
          mode: m.mode
        });
        handed.add(t.id);
        await persist();
        await badge(t.id);
        gateEvents.emit(EVENT.TAB_HANDED, {
          tab_id: t.id,
          url: redactUrl(t.url),
          title: redact(t.title),
          session_key: h.session.key,
          site: h.sites[0].key,
          mode: h.mode
        });
        return {
          ok: true
        };
      }
    case PANEL.MARK:
      {
        // "Marks" in docs/design/browser-extension.md: a line the person adds to the recording of this tab.
        needTab();
        const r = recordings.get(id);
        if (!r) fail('NOT_CAPTURING', 'This tab is not being recorded');
        item(id, 'mark', {
          source: 'user',
          text: markText(m.text),
          at: Date.now()
        });
        return {
          ok: true
        };
      }
    case PANEL.TAKEBACK:
      needTab();
      await takeBack(id, 'panel');
      return {
        ok: true
      };
    case PANEL.STOP:
      needTab();
      return {
        ok: true,
        ...(await stopTab(id, 'panel'))
      };
    case PANEL.RESUME:
      needTab();
      await resumeTab(id);
      return {
        ok: true
      };
    case PANEL.STOP_ALL:
      return {
        ok: true,
        ...(await stopAll('stop_all'))
      };
    case PANEL.ANSWER:
      {
        if (typeof m.approval_id !== 'string' || !APPROVAL_ANSWERS.includes(m.answer)) fail('BAD_PARAMS', 'Unknown answer');
        const r = gate.answerApproval(m.approval_id, m.answer, 'panel');
        await persist();
        return {
          ok: true,
          won: r.won
        };
      }
    case PANEL.REVEAL:
      {
        const found = gate.findApproval(m.approval_id);
        if (found?.kind !== 'action') fail('BAD_PARAMS', 'No question is open');
        const t = await chrome.tabs.get(found.tab_id);
        await show(found.tab_id, t.windowId);
        // The page's own node, when the ref still names one: scrolling the ring's rectangle would be a guess after the page moved.
        const ring = gate.approvalOf(found.tab_id)?.ring;
        if (ring?.ref) try {
          await chrome.scripting.executeScript({
            target: {
              tabId: found.tab_id
            },
            func: ref => globalThis.__tagentPage?.refs?.get(ref)?.scrollIntoView({
              block: 'center',
              inline: 'nearest'
            }),
            args: [ring.ref]
          });
        } catch {/* The document changed: the overlay paints the ring's last rectangle. */}
        await paint(found.tab_id);
        return {
          ok: true
        };
      }
    case PANEL.INTERRUPT:
      {
        needTab();
        const session = gate.sessionOf(id);
        if (!session || !gate.stoppedTab(id)) fail('BAD_PARAMS', 'The session is not stopped');
        return {
          ok: true,
          ...(await request(REQ.SESSION_INTERRUPT, {
            session_key: session.key
          }))
        };
      }
    case PANEL.CROSSING:
      {
        needTab();
        if (!CROSSING_ANSWERS.includes(m.answer)) fail('BAD_PARAMS', 'Unknown answer');
        const effect = gate.answerCrossing(id, m.answer, 'panel');
        if (effect.take_back) await takeBack(id, 'panel');
        else if (effect.go_back) await chrome.tabs.update(id, {
          url: effect.go_back
        });
        await persist();
        return {
          ok: true
        };
      }
    case PANEL.CLOSE_TAB:
      {
        needTab();
        if (!owned.has(id) || handed.has(id)) fail('TAB_NOT_ALLOWED', 'Only a tab a session opened can be closed here');
        await stopTab(id, 'panel');
        await closeVerified(id);
        return {
          ok: true
        };
      }
    case PANEL.SHOW_TAB:
      {
        needTab();
        const t = await chrome.tabs.get(id);
        await show(id, t.windowId);
        return {
          ok: true
        };
      }
    case PANEL.OPEN_TAGENT:
      {
        const config = await chrome.storage.local.get(['server_url']);
        await chrome.tabs.create({
          url: gate.conn.ownOrigins[0] || config.server_url || 'http://127.0.0.1:3000'
        });
        return {
          ok: true
        };
      }
    case PANEL.MODE:
      needTab();
      gate.setMode(id, m.mode);
      await persist();
      return {
        ok: true
      };
    // The options page (the saved rules and the default mode); "Modes, saved permissions and the default" in docs/design/browser-permissions.md.
    case OPTIONS.RULES:
      {
        needServer();
        const r = await request(REQ.RULES_LIST, {});
        if (MODES.includes(r.default_mode)) defaultMode = r.default_mode;
        return {
          ok: true,
          default_mode: defaultMode,
          rules: (Array.isArray(r.rules) ? r.rules : []).slice(0, 300).map(cleanRule).filter(Boolean),
          free: gate.freeHandovers()
        };
      }
    case OPTIONS.REMOVE:
      needServer();
      if (typeof m.id !== 'string') fail('BAD_PARAMS', 'id is required');
      await request(REQ.RULES_REMOVE, {
        id: m.id
      });
      return {
        ok: true
      };
    case OPTIONS.CLEAR:
      {
        needServer();
        const r = await request(REQ.RULES_CLEAR, {});
        return {
          ok: true,
          removed: Number.isInteger(r.removed) ? r.removed : 0
        };
      }
    case OPTIONS.DEFAULT:
      {
        needServer();
        if (!MODES.includes(m.mode)) fail('BAD_PARAMS', 'Unknown mode');
        const r = await request(REQ.PREFS_SET, {
          default_mode: m.mode
        });
        defaultMode = MODES.includes(r.default_mode) ? r.default_mode : m.mode;
        broadcast();
        return {
          ok: true,
          default_mode: defaultMode
        };
      }
    default:
      return {};
  }
}
void connect();
// A handed tab that is on another site than its handover (a restart in between): the question is raised again.
void ready.then(checkHandovers).catch(() => {});
chrome.tabGroups.onUpdated.addListener(group => {
  if (group.title !== 'T-Agent') void (async () => {
    await ready;
    // The group is read again (the event can be stale) and a group that cannot be read releases nothing; a tab of it that a recorded page
    // opened (joined) keeps its ownership, like a handed one.
    try {
      if ((await chrome.tabGroups.get(group.id)).title === 'T-Agent') return;
    } catch {
      return;
    }
    for (const t of await chrome.tabs.query({
      groupId: group.id
    })) if (owned.has(t.id) && !handed.has(t.id) && !joined.has(t.id) && !grouping.has(t.id)) await releaseUngrouped(t.id);
  })().catch(() => {});
});
