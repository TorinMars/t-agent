// The Material UI shell of the phone page (/h5). It is drawn at once, while the page is still being parsed (flushSync), so that the scripts after it
// (voice-input.js, h5.js ...) find #h5-translate-input, #h5-voice and the rest where they have always been.
import { BOUND_LIMIT_MS, PAUSE_REASON, boundPath, boundQuestion, mergeBound, pausedNote, sessionKey, taskKey } from './bound-schedules.mjs';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { createStore, initialState, isApp } from './store.mjs';
import { addNotice, keyMatcher, makeNotice, newest, removeKeys, removeNotice } from './notices-model.mjs';
import { createBackLayers } from './back.mjs';
import { startAttentionFeed } from './attention-feed.mjs';
import { startNeeds } from './needs-sheet-state.mjs';
import { startBrowserRequests } from './attention-browser-requests.mjs';
import { startPlanUsage } from './plan-usage-feed.mjs';
import { detectPane, paneKeyPrefix, startPane } from './pane.mjs';
import { api, errorText, t } from './common.jsx';
import { createUndoableDeletes } from './undoable-delete.mjs';
import { onShared, readShared, writeShared } from './shared-store.mjs';
import { localGet, localSet } from './local-keys.mjs';
import { RAW_KINDS, kindOf } from './file-kinds.mjs';
import { arrangeTasks, mergeOrder, moveKey, sameOrder, stepTarget } from './task-order.mjs';
import { orderDevices } from './device-order.mjs';
import { trackWaiting } from './waiting.mjs';
import { createUploadQueue } from './upload-model.mjs';
import { AGENTS, BACKENDS, CHOICES, backendOf, createOptions, failureText, keyMissingBackend, pairRuns, resumeOptions } from './agent-backend.mjs';
import { CHOICE_KEY, choiceOf, choiceStep, rowBackend, rowCaption, rowRuns, resumeRuns, stepChoice } from './new-session-backend.mjs';
import { RECENT_MAX, editRecent, noteRecent, parseRecent, pruneRecent, recentKey } from './recent-sessions.mjs';
import { startColumns } from './Columns.jsx';
import { startAppsRecent } from './apps-recent.mjs';
import { startAppsNav } from './apps-nav.mjs';
// Settings, with the Plugin market and its plugin pages, is a chunk of its own (screen-settings.jsx), loaded when Settings first opens (lazy-screens.jsx).
import { preloadOnIntent } from './lazy-screens.jsx';
import { startUsageTracking } from './usage-track.mjs';
import { startUsageTime } from './usage-time.mjs';
import { leaveSettings } from './unsaved-cards.mjs';
import { errorCode as backendErrorCode, failureText as backendFailure, keyMissingBackend as backendKeyMissing, switchRuns, forkRuns, forkDefault } from './agent-backend.mjs';
import { switchView } from './backend-switch.mjs';

// One breakpoint for the shell and for h5.js (which reads it from `H5UI.media.wideQuery`), so the two can never disagree.
const wideQuery = window.matchMedia('(min-width: 900px)');
// The input mode is separate from the width and never read from the user agent: 'pointer' when the main pointer is fine and can hover and no coarse
// pointer (a touch screen) exists at all, else 'touch'. An iPad with a trackpad still reports a coarse pointer, so it stays 'touch'.
const fineQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
const coarseQuery = window.matchMedia('(any-pointer: coarse)');
const inputMode = () => (fineQuery.matches && !coarseQuery.matches ? 'pointer' : 'touch');
// Pane mode (pane.mjs): this page is one column of the multi-column view. Decided once, before anything is read from storage.
const paneId = detectPane(window);
// The layout of this view: per pane (a pane key stays in this browser); the top page's is the person's, the same on every device and engine (the
// shared page state, shared-store.mjs).
const SIDEBAR_KEY = `${paneId ? paneKeyPrefix(paneId) : ''}h5-sidebar-collapsed`;
const readCollapsed = () => readShared(SIDEBAR_KEY) === '1';

const ui = createStore({ ...initialState(), wide: wideQuery.matches, input: inputMode(), sidebarCollapsed: readCollapsed(), pane: paneId });
if (paneId) startPane(ui, paneId);
ui.media = { wideQuery, inputMode };
// The kind of a file (file-kinds.mjs), for h5.js: it decides how the file sheet reads a file (text, image or raw bytes).
ui.fileKinds = { kindOf, isRaw: kind => RAW_KINDS.has(kind) };
// The rules of the shared task order (task-order.mjs), for h5.js: where each task goes, and the whole order to save after a move.
ui.taskOrder = { arrangeTasks, mergeOrder, moveKey, sameOrder, stepTarget };
ui.uploads = { createQueue: createUploadQueue }; // one upload at a time, the next waits (upload-model.mjs; h5.js `upload`)
ui.orderDevices = orderDevices; // the one order of devices on every page (device-order.mjs): h5.js sorts its services with it
// The recent sessions of the session switcher (recent-sessions.mjs), for h5.js, which notes every session it shows.
ui.waiting = { track: trackWaiting }; // when each waiting session was first seen waiting (h5.js `publishActivity`)
// The rules of the Switch backend dialog (agent-backend.mjs; "Switch backend" in docs/design/agent-backends.md), for h5.js `openBackendSwitch` and `backendSwitchGo`.
ui.backendSwitch = { errorCode: backendErrorCode, failureText: backendFailure, keyMissingBackend: backendKeyMissing, pairRuns, switchRuns, forkRuns, forkDefault, switchView };
// The prompt schedules bound to a session or a task, asked before a delete (bound-schedules.mjs; "Deleting a session" in docs/design/attention-prompt-schedules.md), for h5.js `deleteTerminal`, `taskDelete` and `taskArchive`.
ui.boundSchedules = { BOUND_LIMIT_MS, PAUSE_REASON, sessionKey, taskKey, boundPath, mergeBound, boundQuestion, pausedNote };
ui.recent = { max: RECENT_MAX, key: recentKey, note: noteRecent, prune: pruneRecent, parse: parseRecent, edit: editRecent }; // parse: the old per-browser list, imported once (h5.js)
// Claude sessions on another backend (agent-backend.mjs, new-session-backend.mjs; "Agent backends" in docs/design/agent-backends.md), for h5.js: the New session chips and rows,
// the create and resume bodies, the refusals.
ui.backend = { AGENTS, BACKENDS, CHOICES, CHOICE_KEY, backendOf, choiceOf, choiceStep, createOptions, failureText, keyMissingBackend, pairRuns, readChoice: () => choiceOf(readShared(CHOICE_KEY)), resumeOptions, resumeRuns, rowBackend, rowCaption, rowRuns, stepChoice, writeChoice: choice => writeShared(CHOICE_KEY, choice) };
let notices = 0;
const paneNoticeKeys = new Map(); // a pane's keyed notices that the top page shows: id -> key (`ui.dismissNotices` in a pane)
const paneNotices = new Map(); // a pane's notices that the top page shows: id -> the actions to run when the top page asks
// A notice of the page ("In-app notices" in docs/design/toast.md). `ui.notify(message, type, options)` is FEEDBACK by default (the answer to what the person
// just did): a capsule. With `options.event` ({ title, kind, time, open }) it is an EVENT (something that happened elsewhere): a banner on a phone, a
// card on a computer; `ui.notifyEvent({ title, message, ... })` is the same call spelled for an event. Returns the id of the notice (0 for an empty one).
// Options: `action` ({ label, run }, an English label, a function) or `actions` (several, in that order); `lead` (English words before the message, which is
// then a name in bold, never translated), `detail` (a second line), `close` (a close button) for the "Continue <session>" hint; `ms`: how long it stays.
// A notice a caller takes back with `ui.dismissNotice(id)` (the VS Code launcher's "Starting…").
// `key`: a string naming the CONDITION the notice describes (a state that can end, e.g. `terminal-offline:<instance>|<task>|<terminal>`). A new notice with the key
// of a live one replaces it (one copy, its timer restarted), and `ui.dismissNotices(match)` takes back every live notice whose key matches: `match` is a key
// (exact) or a function of the key (`key => key.startsWith('terminal-offline:')`); it returns how many went. Use it when the condition has ended, never for
// the error of an action the person took. In a pane both go through the top page (the same ids as `ui.dismissNotice`).
ui.notify = (message, type = 'info', options = {}) => {
  const record = makeNotice(++notices, message, type, options);
  if (!record) return 0;
  if (paneId) { forwardNotice(record); return record.id; } // the notices belong to the top page, not to a column
  const list = addNotice(ui.get().notices || [], record);
  ui.set({ notices: list, notice: newest(list) });
  return record.id;
};
ui.notifyEvent = ({ title, message = '', type = 'info', kind, time, open, ...options } = {}) => ui.notify(message, type, { ...options, event: { title, kind, time, open } });
ui.dismissNotice = id => {
  if (paneId) { if (paneNotices.delete(id)) window.H5Pane.post('notice-gone', { noticeId: id }); return; }
  const list = removeNotice(ui.get().notices || [], id);
  if (list !== (ui.get().notices || [])) ui.set({ notices: list, notice: newest(list) });
};
ui.dismissNotices = match => {
  if (paneId) {
    const test = keyMatcher(match);
    const gone = [...paneNoticeKeys].filter(([, key]) => test(key)).map(([id]) => id);
    for (const id of gone) { paneNoticeKeys.delete(id); paneNotices.delete(id); window.H5Pane.post('notice-gone', { noticeId: id }); }
    return gone.length;
  }
  const before = ui.get().notices || [];
  const list = removeKeys(before, match);
  if (list === before) return 0;
  ui.set({ notices: list, notice: newest(list) });
  return before.length - list.length;
};
ui.clearNotices = () => ui.set({ notices: [], notice: null });
// In a column the notice is sent to the top page (pane.mjs `notice`), which shows it; a tap on one of its actions comes back as `notice-action`.
function forwardNotice(record) {
  if (record.actions.length) { paneNotices.set(record.id, record.actions); if (paneNotices.size > 40) paneNotices.delete(paneNotices.keys().next().value); }
  if (record.key) { paneNoticeKeys.set(record.id, record.key); if (paneNoticeKeys.size > 40) paneNoticeKeys.delete(paneNoticeKeys.keys().next().value); }
  const { id, message, type, ms, lead, detail, close, key } = record;
  window.H5Pane.post('notice', { notice: { id, message, type, ms, lead, detail, close, key, labels: record.actions.map(action => action.label), ...(record.shape === 'event' ? { event: { title: record.title, kind: record.kind } } : null) } });
}
ui.paneNoticeAction = (id, index) => { const actions = paneNotices.get(id); const action = actions && actions[index]; if (action) action.run(); };
// The one confirm dialog (Confirm.jsx): `await ui.confirm({ title, body, confirmLabel, cancelLabel, destructive })` is true when confirmed and false when
// cancelled (Cancel, Escape, a press outside); with `extraLabel` a third button answers 'extra'. `body`: a string or a list of lines, already translated; a line that is user content (a name, an address)
// is `{ raw: 'text', lead: 'Task' }`: never translated, with the optional words `lead` before it. A new question answers the open one with false.
let questions = 0;
let openQuestion = null;
ui.confirm = ({ title = '', body = [], confirmLabel = '', cancelLabel = '', extraLabel = '', destructive = false } = {}) => new Promise(resolve => {
  if (openQuestion) openQuestion.resolve(false);
  const id = ++questions;
  openQuestion = { id, resolve };
  const lines = (Array.isArray(body) ? body : [body]).map(line => (line && typeof line === 'object'
    ? { text: String(line.raw === undefined || line.raw === null ? '' : line.raw), raw: true, lead: String(line.lead || '') }
    : { text: String(line === undefined || line === null ? '' : line), raw: false, lead: '' })).filter(line => line.text);
  ui.set({ confirm: { id, title: String(title), body: lines, confirmLabel: String(confirmLabel || t('Confirm')), cancelLabel: String(cancelLabel || t('Cancel')), extraLabel: String(extraLabel || ''), destructive: Boolean(destructive) } });
});
ui.answerConfirm = (value, id) => {
  if (!openQuestion || (id !== undefined && id !== null && id !== openQuestion.id)) return;
  const { resolve } = openQuestion;
  openQuestion = null;
  ui.set({ confirm: null });
  resolve(value === 'extra' ? 'extra' : Boolean(value));
};
// Deleting with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md): `await ui.undoableDelete.run({ text, remove, restore, gone, fallback })`.
// One helper for the page, so deletions made while a capsule shows are one group that Undo puts back together.
const GONE_FOR_GOOD = new Set(['UNDO_EXPIRED', 'DELETE_NOT_UNDOABLE']);
ui.undoableDelete = createUndoableDeletes({
  notify: ui.notify,
  live: id => (ui.get().notices || []).some(notice => notice.id === id),
  confirm: ui.confirm,
  translate: t,
  report: (entry, error) => ui.notify(GONE_FOR_GOOD.has(error && error.data && error.data.error) ? t('The delete can no longer be undone') : `${t('Could not undo')}: ${errorText(error)}`, 'error'),
});
// Before the Settings page closes or a tab changes: `true` when no card has unsaved edits, else a promise of the answer to "Discard changes?"
// (unsaved-cards.mjs). `group` limits it to the cards of one group.
ui.settingsLeave = (options = {}) => leaveSettings({ ...options, t, confirm: ui.confirm });
window.H5UI = ui;
// Voice input turned off (voice-input.js owns the setting, but runs after the first paint can happen): the microphone button must not show and then vanish.
if (localGet('voice-enabled') === '0') document.documentElement.setAttribute('data-voice-off', ''); // storage blocked: on
// The floating notices of every script of the page (voice input, chat, uploads) go through the shell.
window.notify = (message, type) => ui.notify(message, type);
window.Toast = { show: (message, options = {}) => ui.notify(message, options.type), error: message => ui.notify(message, 'error'), success: message => ui.notify(message, 'success') };

// The input mode follows the media queries (a mouse plugged in, a tablet docked) and is also on <html data-input> for CSS.
function syncInput() {
  const input = inputMode();
  document.documentElement.dataset.input = input;
  if (ui.get().input !== input) ui.set({ input });
}
syncInput();
fineQuery.addEventListener('change', syncInput);
coarseQuery.addEventListener('change', syncInput);

// A hardware keyboard on a touch device (an iPad with a keyboard): the first trusted keydown while the visual viewport is at its full height for this
// width (no on-screen keyboard is open) turns on the computer shortcuts and typing to the terminal. The touch bars stay as they are.
let tallest = 0;
let tallestWidth = 0;
const viewportHeight = () => (window.visualViewport ? window.visualViewport.height : window.innerHeight);
function measureViewport() {
  if (window.innerWidth !== tallestWidth) { tallestWidth = window.innerWidth; tallest = 0; }
  tallest = Math.max(tallest, viewportHeight());
}
measureViewport();
window.visualViewport?.addEventListener('resize', measureViewport);
window.addEventListener('resize', measureViewport);
document.addEventListener('keydown', event => {
  if (ui.get().hasKeyboard || !event.isTrusted || event.isComposing || event.keyCode === 229 || !event.key || event.key === 'Unidentified') return;
  measureViewport();
  if (tallest - viewportHeight() > 8) return; // an on-screen keyboard is open: its keys say nothing about a hardware keyboard
  document.documentElement.dataset.keyboard = 'hardware';
  ui.set({ hasKeyboard: true });
}, true);

// Wide layout: fold the permanent sidebar away and back. The terminal refits to the new width by itself (a real layout change, so a PTY resize is right).
ui.actions.toggleSidebar = () => {
  const collapsed = !ui.get().sidebarCollapsed;
  writeShared(SIDEBAR_KEY, collapsed ? '1' : null);
  // The rename field and the popup of a row are drawn inside the sidebar or point into it: they go with it (as with the sheet of a phone, h5.js `closeTasks`).
  const menu = ui.get().menu;
  if (collapsed && menu && (menu.rename || menu.anchor)) ui.actions.menuCancel();
  ui.set({ sidebarCollapsed: collapsed });
};

// The search and command bar (CommandBar.jsx, a lazy chunk; "Built in step 4" in docs/design/apps-built-steps-1-5.md): `state.commandBar` is `{ seq }` while it is open. The top page
// only: a column of the multi-column view has none (its Ctrl/Cmd+K and header are the single view's). `openCommandBar` opens it (and does nothing when it is open), `toggleCommandBar`
// is Ctrl or Cmd+K, which closes it too. Each app that comes to the front is noted for the Recent apps of its empty state (apps-recent.mjs).
let commandSeq = 0;
ui.actions.openCommandBar = options => {
  if (paneId || ui.get().commandBar) return;
  if (ui.get().needsOpen && ui.actions.closeNeeds) ui.actions.closeNeeds(); // the Needs you sheet and the search take turns (needs-sheet-state.mjs)
  ui.set({ commandBar: { seq: ++commandSeq, how: options && options.how ? String(options.how) : 'icon' } });
};
ui.actions.closeCommandBar = () => { if (ui.get().commandBar) ui.set({ commandBar: null }); };
ui.actions.toggleCommandBar = options => { if (ui.get().commandBar) ui.actions.closeCommandBar(); else ui.actions.openCommandBar(options); };
// The All apps page (AllApps.jsx, a lazy chunk; "Built in step 5" in docs/design/apps-built-steps-1-5.md): `state.allApps` is `{ seq }` while it is open; the top page only.
let allAppsSeq = 0;
ui.actions.openAllApps = () => {
  if (paneId || ui.get().allApps) return;
  if (ui.get().needsOpen && ui.actions.closeNeeds) ui.actions.closeNeeds(); // the Needs you sheet and All apps take turns (needs-sheet-state.mjs)
  ui.set({ allApps: { seq: ++allAppsSeq } });
};
ui.actions.closeAllApps = () => { if (ui.get().allApps) ui.set({ allApps: null }); };
if (!paneId) startAppsRecent(ui);
// The pins of the bar and the rail, and the one-time notice "The bar has changed" (apps-nav.mjs; "Built in step 6" in docs/design/apps-built-steps-6-11.md). The pins from the page state's cache are in
// the store before the first render; the server's list (GET /api/apps) follows.
startAppsNav(ui, { api, t, pane: Boolean(paneId) });

// Folded or unfolded on another device: this page follows.
onShared(() => { const collapsed = readCollapsed(); if (collapsed !== ui.get().sidebarCollapsed) ui.set({ sidebarCollapsed: collapsed }); });

// The multi-column view (Columns.jsx): its remembered state is read before the first render, so a restored strip is drawn at once and h5.js finds
// `columns.shown` when it starts (it then opens no terminal socket of its own).
startColumns(ui);

const root = createRoot(document.getElementById('h5-root'));
flushSync(() => root.render(<App ui={ui} />));

// The back button closes the open sheet, dialog or menu (scripts/h5-shell/back.mjs). The panel beside the terminal on a wide screen (T-Attention) is not a
// modal, so it is named here; the modals are found by themselves. Not in a pane: a frame's history entries are joined with the top page's, so a pane's
// `history.go` could move another column or the top page; there Escape and the close buttons close what is open.
const back = paneId ? null : createBackLayers({
  extra: () => {
    const s = ui.get();
    const layers = [];
    if (s.wide && s.attention && s.attention.open) layers.push({ close: () => ui.actions.closeAttention() });
    // The mind map view (view -> editor -> dialog): a back press goes from the editor to the list before it leaves the view. It lies over everything else.
    for (const close of s.mindmapLayers || []) layers.push({ close });
    // Settings on a computer is a page beside the rail, not a modal (Settings.jsx); on a phone it is a modal and found by itself.
    if (s.wide && s.settingsOpen) layers.push({ close: () => ui.actions.closeSettings() });
    // So is the Learn page on a computer (Learn.jsx); on a phone it is a modal too.
    if (s.wide && isApp(s, 'learn')) layers.push({ close: () => ui.actions.closeLearn() });
    // So is the Prototypes page on a computer (Prototypes.jsx): the viewer closes first, then the list; on a phone both are modals.
    if (s.wide && isApp(s, 'protos')) { layers.push({ close: () => ui.actions.closePrototypes() }); if (s.protoViewer) layers.push({ close: () => ui.actions.closePrototypeViewer() }); }
    // The session switcher (Switcher.jsx) is not a modal either; it lies over the terminal.
    if (s.switcher) layers.push({ close: () => ui.actions.closeSwitcher() });
    return layers;
  },
});
if (back) ui.subscribe(back.sync);

// T-Attention: the list, its live stream and the reminders run from the start (the badge on the Attention button); the panel is drawn when opened.
// A pane has no Attention button and leaves the stream and the reminders to the top page (`passive`).
startAttentionFeed(ui, { t, api, passive: Boolean(paneId) });
// The Needs you sheet (needs-sheet-state.mjs): its open and close actions, the shortcut Cmd or Ctrl+Shift+Y and the one-time tip "Swipe up on the bar for what needs you".
startNeeds(ui, { t, pane: Boolean(paneId), apple: /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '') });
// Browser requests that wait for the person: one event notice per request, answered from the notice or from its card in T-Attention ("Browser
// requests" in docs/design/page-attention.md). A pane raises none: the top page does, once for all its columns.
const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
startBrowserRequests(ui, { api, t, tf, passive: Boolean(paneId) });

// Plan usage in the session header (plan-usage-feed.mjs): the readings of the shown engine, polled while the page is visible. A pane has no session
// header of its own (the top page draws the column headers), so it reads nothing.
if (!paneId) startPlanUsage(ui, { api });
// "Sign in faster next time": only after a sign-in with a code (the login page's one-time marker); the part that decides loads on that visit only.
if (!paneId && localGet('ta-code-login', 'session')) {
  setTimeout(() => { import('./passkey-hint.mjs').then(hint => hint.offerPasskey({ ui, keys: { get: localGet, set: localSet }, request: api })).catch(() => {}); }, 1500);
}

// The chunk of an on-demand screen is asked for as soon as the pointer, a finger or the focus reaches the button that opens it.
preloadOnIntent(document);

// Usage data (usage-track.mjs, "Usage data" in docs/design/usage-data.md): which buttons are pressed, sent in batches to this server while the
// switch in Settings > Usage data is on. A pane records its own presses (its document is its own).
startUsageTracking(ui);
// Page time (usage-time.mjs, "Page time" in docs/design/usage-time-page.md): 15-second beats while the page is visible and in use, sent in batches while
// the switch "Record time" is on. A pane only tells its top page that the person is active in it.
startUsageTime(ui);
