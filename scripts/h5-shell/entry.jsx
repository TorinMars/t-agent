// The Material UI shell of the phone page (/h5). It is drawn at once, while the page is still being parsed (flushSync), so that the scripts after it
// (voice-input.js, h5.js ...) find #h5-translate-input, #h5-voice and the rest where they have always been.
import { BOUND_LIMIT_MS, PAUSE_REASON, boundPath, boundQuestion, mergeBound, pausedNote, sessionKey, taskKey } from './bound-schedules.mjs';
import { afterKey, afterPaste, hidesAfterDraftSend } from './osk-hide.mjs';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { PartBoundary } from './PartBoundary.jsx';
import { createStore, initialState, isApp } from './store.mjs';
import { addNotice, makeNotice, newest, removeKeys, removeNotice } from './notices-model.mjs';
import { createBackLayers } from './back.mjs';
import { showSessions } from './app-open.mjs';
import { startAttentionFeed } from './attention-feed.mjs';
import { createMapTaskLinks } from './map-task-links.mjs';
import { createMapSessionLinks } from './map-session-links.mjs';
import { startNeeds } from './needs-sheet-state.mjs';
import { startComposerTip } from './composer-swipe-state.mjs';
import { settingAnswerBase, startBrowserRequests } from './attention-browser-requests.mjs';
import { startMacAppWatch } from './mac-app-watch.mjs';
import { startPlanUsage } from './plan-usage-feed.mjs';
import { api, errorText, t } from './common.jsx';
import OwnLink from '../../lib/own-link.js';
import { createUndoableDeletes } from './undoable-delete.mjs';
import { onShared, readShared, writeShared } from './shared-store.mjs';
import { localForget, localGet, localSet } from './local-keys.mjs';
import { createViewMemory, createViewSwitch } from './view-switch.mjs';
import { RAW_KINDS, kindOf } from './file-kinds.mjs';
import { arrangeTasks, mergeOrder, moveKey, sameOrder, stepTarget } from './task-order.mjs';
import { orderDevices } from './device-order.mjs';
import { trackWaiting } from './waiting.mjs';
import { activeInput, createUploadQueue, imageFilesOf, linkDestination } from './upload-model.mjs';
import { AGENTS, BACKENDS, CHOICES, backendOf, createOptions, failureText, keyMissingBackend, pairRuns, resumeOptions } from './agent-backend.mjs';
import { defaultSessionName, sessionName, takesDefault } from './session-default-name.mjs';
import { CHOICE_KEY, choiceOf, choiceStep, rowBackend, rowCaption, rowRuns, resumeRuns, stepChoice } from './new-session-backend.mjs';
import { RECENT_MAX, editRecent, noteRecent, parseRecent, pruneRecent, recentKey, replacedEntry } from './recent-sessions.mjs';
import { startAppsRecent } from './apps-recent.mjs';
import { startPanels } from './panels.mjs';
import { startAppsNav } from './apps-nav.mjs';
// Settings, with the Plugin market and its plugin pages, is a chunk of its own (screen-settings.jsx), loaded when Settings first opens (lazy-screens.jsx).
import { ChatToolsScreen, ViewControlScreen, preloadOnIntent } from './lazy-screens.jsx';
import { startUsageTracking } from './usage-track.mjs';
import { startUsageTime } from './usage-time.mjs';
import { leaveSettings, registerCard } from './unsaved-cards.mjs';
import { errorCode as backendErrorCode, failureText as backendFailure, keyMissingBackend as backendKeyMissing, switchRuns, forkRuns, forkDefault } from './agent-backend.mjs';
import { switchView } from './backend-switch.mjs';
import { onSubsChange, openSubs, openSurfaces, trackSurface } from './layer-subs.mjs';

// The Mac app's merged title bar: the title rows of the panels drag the window. They are marked as the pointer comes to them (the app reads the
// attribute at the press), so the frames of the panels need no code for it; the attribute does nothing outside the Mac app.
const TITLE_ROWS = '.h5-layer[data-full] [data-layer-bar], .h5-design-panel [data-layer-bar], header.h5-sheet-header, .h5-all-apps-header, #h5-mindmap .mm-top';
const markTitleRow = event => {
  if (document.documentElement.dataset.windowChrome !== 'merged') return;
  const row = event.target instanceof Element ? event.target.closest(TITLE_ROWS) : null;
  if (row && !row.hasAttribute('data-window-drag')) row.setAttribute('data-window-drag', '');
};
document.addEventListener('pointerover', markTitleRow, true);
document.addEventListener('pointerdown', markTitleRow, true);
// One breakpoint for the shell and for h5.js (which reads it from `H5UI.media.wideQuery`), so the two can never disagree.
const wideQuery = window.matchMedia('(min-width: 900px)');
// The input mode is separate from the width and never read from the user agent: 'pointer' when the main pointer is fine and can hover and no coarse
// pointer (a touch screen) exists at all, else 'touch'. An iPad with a trackpad still reports a coarse pointer, so it stays 'touch'.
const fineQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
const coarseQuery = window.matchMedia('(any-pointer: coarse)');
const inputMode = () => (fineQuery.matches && !coarseQuery.matches ? 'pointer' : 'touch');
// The layout of this view is the person's, the same on every device and engine (the shared page state, shared-store.mjs).
const SIDEBAR_KEY = 'h5-sidebar-collapsed';
const readCollapsed = () => readShared(SIDEBAR_KEY) === '1';

const ui = createStore({ ...initialState(), wide: wideQuery.matches, input: inputMode(), sidebarCollapsed: readCollapsed() });
ui.media = { wideQuery, inputMode };
// The Claude chat view is a chunk of its own (chat/chat-mount.jsx), asked for by h5.js `showChat`.
ui.loadChat = () => import('./chat/chat-mount.jsx');
// Before a chat is opened (h5.js `prefetchChat`): the view and the chunks of the composer's chat parts and of the header's Terminal | Chat.
ui.preloadChat = () => {
  for (const part of [ChatToolsScreen, ViewControlScreen]) void part.preload().catch(() => {});
  return ui.loadChat();
};
// The kind of a file (file-kinds.mjs), for h5.js: it decides how the file sheet reads a file (text, image or raw bytes).
ui.fileKinds = { kindOf, isRaw: kind => RAW_KINDS.has(kind) };
// The rules of the shared task order (task-order.mjs), for h5.js: where each task goes, and the whole order to save after a move.
ui.taskOrder = { arrangeTasks, mergeOrder, moveKey, sameOrder, stepTarget };
ui.uploads = { createQueue: createUploadQueue, imageFilesOf, activeInput, linkDestination }; // one upload at a time, the next waits (upload-model.mjs; h5.js `upload`)
ui.orderDevices = orderDevices; // the one order of devices on every page (device-order.mjs): h5.js sorts its services with it
// The recent sessions of the session switcher (recent-sessions.mjs), for h5.js, which notes every session it shows.
ui.settingAnswerBase = settingAnswerBase; // where a request of `tcli settings` is answered (h5.js `publishActivity`)
ui.oskHide = { afterKey, afterPaste, hidesAfterDraftSend }; // when a send folds away the terminal's keyboard (h5.js)
ui.waiting = { track: trackWaiting }; // when each waiting session was first seen waiting (h5.js `publishActivity`)
// The rules of the Switch backend dialog (agent-backend.mjs; "Switch backend" in docs/design/agent-backends.md), for h5.js `openBackendSwitch` and `backendSwitchGo`.
ui.backendSwitch = { errorCode: backendErrorCode, failureText: backendFailure, keyMissingBackend: backendKeyMissing, pairRuns, switchRuns, forkRuns, forkDefault, switchView };
// The prompt schedules bound to a session or a task, asked before a delete (bound-schedules.mjs; "Deleting a session" in docs/design/attention-prompt-schedules.md), for h5.js `deleteTerminal`, `taskDelete` and `taskArchive`.
ui.boundSchedules = { BOUND_LIMIT_MS, PAUSE_REASON, sessionKey, taskKey, boundPath, mergeBound, boundQuestion, pausedNote };
// The two views of a Claude session and what this device wants (view-switch.mjs): h5.js makes the controller with its own requests and sessions.
ui.createViewSwitch = deps => createViewSwitch(deps, createViewMemory(window.TALocalKeys.storage()));
ui.recent = { max: RECENT_MAX, key: recentKey, note: noteRecent, prune: pruneRecent, parse: parseRecent, edit: editRecent, replaced: replacedEntry }; // parse: the old per-browser list, imported once (h5.js)
// Claude sessions on another backend (agent-backend.mjs, new-session-backend.mjs; "Agent backends" in docs/design/agent-backends.md), for h5.js: the New session chips and rows,
// the create and resume bodies, the refusals.
ui.backend = { AGENTS, BACKENDS, CHOICES, CHOICE_KEY, backendOf, choiceOf, choiceStep, createOptions, failureText, keyMissingBackend, pairRuns, readChoice: () => choiceOf(readShared(CHOICE_KEY)), resumeOptions, resumeRuns, rowBackend, rowCaption, rowRuns, stepChoice, writeChoice: choice => writeShared(CHOICE_KEY, choice) };
// The default name of a new session (session-default-name.mjs; "The default name of a new session" in docs/design/page-task-list.md), for h5.js `startSession` and the New session dialog's hint.
ui.sessionName = { defaultName: defaultSessionName, pick: sessionName, takesDefault };
let notices = 0;
// A notice of the page ("In-app notices" in docs/design/toast.md). `ui.notify(message, type, options)` is FEEDBACK by default (the answer to what the person
// just did): a capsule. With `options.event` ({ title, kind, time, open }) it is an EVENT (something that happened elsewhere): a banner on a phone, a
// card on a computer; `ui.notifyEvent({ title, message, ... })` is the same call spelled for an event. Returns the id of the notice (0 for an empty one).
// Options: `action` ({ label, run }, an English label, a function) or `actions` (several, in that order); `lead` (English words before the message, which is
// then a name in bold, never translated), `detail` (a second line), `close` (a close button) for the "Continue <session>" hint; `ms`: how long it stays.
// A notice a caller takes back with `ui.dismissNotice(id)`.
// `key`: a string naming the CONDITION the notice describes (a state that can end, e.g. `terminal-offline:<instance>|<task>|<terminal>`). A new notice with the key
// of a live one replaces it (one copy, its timer restarted), and `ui.dismissNotices(match)` takes back every live notice whose key matches: `match` is a key
// (exact) or a function of the key (`key => key.startsWith('terminal-offline:')`); it returns how many went. Use it when the condition has ended, never for
// the error of an action the person took.
ui.notify = (message, type = 'info', options = {}) => {
  const record = makeNotice(++notices, message, type, options);
  if (!record) return 0;
  const list = addNotice(ui.get().notices || [], record);
  ui.set({ notices: list, notice: newest(list) });
  return record.id;
};
ui.notifyEvent = ({ title, message = '', type = 'info', kind, time, open, ...options } = {}) => ui.notify(message, type, { ...options, event: { title, kind, time, open } });
ui.dismissNotice = id => {
  const list = removeNotice(ui.get().notices || [], id);
  if (list !== (ui.get().notices || [])) ui.set({ notices: list, notice: newest(list) });
};
ui.dismissNotices = match => {
  const before = ui.get().notices || [];
  const list = removeKeys(before, match);
  if (list === before) return 0;
  ui.set({ notices: list, notice: newest(list) });
  return before.length - list.length;
};
ui.clearNotices = () => ui.set({ notices: [], notice: null });
// The one confirm dialog (Confirm.jsx): `await ui.confirm({ title, body, confirmLabel, cancelLabel, destructive })` is true when confirmed and false when
// cancelled (Cancel, Escape, a press outside); with `extraLabel` a third button answers 'extra' (in the error colour with `extraDestructive`). `body`: a string or a list of lines, already translated; a line that is user content (a name, an address)
// is `{ raw: 'text', lead: 'Task' }`: never translated, with the optional words `lead` before it. A new question answers the open one with false.
let questions = 0;
let openQuestion = null;
ui.confirm = ({ title = '', body = [], confirmLabel = '', cancelLabel = '', extraLabel = '', extraDestructive = false, extraTrack = '', destructive = false, ids = null } = {}) => new Promise(resolve => {
  if (openQuestion) openQuestion.resolve(false);
  const id = ++questions;
  openQuestion = { id, resolve };
  const lines = (Array.isArray(body) ? body : [body]).map(line => (line && typeof line === 'object'
    ? { text: String(line.raw === undefined || line.raw === null ? '' : line.raw), raw: true, lead: String(line.lead || '') }
    : { text: String(line === undefined || line === null ? '' : line), raw: false, lead: '' })).filter(line => line.text);
  ui.set({ confirm: { id, title: String(title), body: lines, confirmLabel: String(confirmLabel || t('Confirm')), cancelLabel: String(cancelLabel || t('Cancel')), extraLabel: String(extraLabel || ''), extraDestructive: Boolean(extraDestructive), extraTrack: String(extraTrack || ''), destructive: Boolean(destructive), ids } });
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
// A card with edits that is not one of the React tree's (and the browser tests): the same question covers it.
ui.registerSettingsCard = registerCard;
window.H5UI = ui;
window.TAOwnLink = OwnLink; // links to this T-Agent's own pages (lib/own-link.js; h5.js reads them)
// Voice input turned off (voice-input.js owns the setting, but runs after the first paint can happen): the microphone button must not show and then vanish.
if (localGet('voice-enabled') === '0') document.documentElement.setAttribute('data-voice-off', ''); // storage blocked: on
// The multi-column view is gone: the keys it kept for each column (`pane:<id>:...`) are forgotten, once per browser (the marker `h5-pane-keys-purged`).
if (localGet('h5-pane-keys-purged') !== '1') { localForget('pane:'); localSet('h5-pane-keys-purged', '1'); }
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

// The search and command bar (CommandBar.jsx, a lazy chunk; "Built in step 4" in docs/design/apps-built-steps-1-5.md): `state.commandBar` is `{ seq }` while it is open.
// `openCommandBar` opens it (and does nothing when it is open), `toggleCommandBar`
// is Ctrl or Cmd+K, which closes it too. Each app that comes to the front is noted for the Recent apps of its empty state (apps-recent.mjs).
let commandSeq = 0;
ui.actions.openCommandBar = options => {
  if (ui.get().commandBar) return;
  if (ui.get().needsOpen && ui.actions.closeNeeds) ui.actions.closeNeeds(); // the Needs you sheet and the search take turns (needs-sheet-state.mjs)
  ui.set({ commandBar: { seq: ++commandSeq, how: options && options.how ? String(options.how) : 'icon' } });
};
ui.actions.closeCommandBar = () => { if (ui.get().commandBar) ui.set({ commandBar: null }); };
ui.actions.toggleCommandBar = options => { if (ui.get().commandBar) ui.actions.closeCommandBar(); else ui.actions.openCommandBar(options); };
// The list of the apps (AllApps.jsx, a lazy chunk; "Navigation (layout C)" in docs/design/apps-and-navigation.md): `state.allApps` is `{ seq }` while it is open: the panel
// beside the rail on a computer, the bottom sheet on a phone. The Apps button of the rail toggles it (a phone's rail is in the drawer).
let allAppsSeq = 0;
ui.actions.openAllApps = () => {
  if (ui.get().allApps) return;
  if (ui.get().needsOpen && ui.actions.closeNeeds) ui.actions.closeNeeds(); // the Needs you sheet and the list take turns (needs-sheet-state.mjs)
  ui.set({ allApps: { seq: ++allAppsSeq } });
};
// A phone: a session asked for from anywhere (the drawer's list over another page, a notice) shows on the Sessions page (h5.js `openRow`).
ui.actions.showSessions = () => showSessions(ui);
ui.actions.closeAllApps = () => { if (ui.get().allApps) ui.set({ allApps: null }); };
ui.actions.toggleAllApps = () => { if (ui.get().allApps) ui.actions.closeAllApps(); else ui.actions.openAllApps(); };
// The one panel of the wide layout: one at a time, how it changes and where the focus goes back (panels.mjs).
startPanels(ui);
startAppsRecent(ui);
// The pins of the rail and the "New app" notice (apps-nav.mjs; "Built in step 6" in docs/design/apps-built-steps-6-11.md). The pins from the page state's cache are in
// the store before the first render; the server's list (GET /api/apps) follows.
startAppsNav(ui, { api, t });

// Folded or unfolded on another device: this page follows.
onShared(() => { const collapsed = readCollapsed(); if (collapsed !== ui.get().sidebarCollapsed) ui.set({ sidebarCollapsed: collapsed }); });

const root = createRoot(document.getElementById('h5-root'));
flushSync(() => root.render(<PartBoundary ui={ui} inline root><App ui={ui} /></PartBoundary>)); // each part has a boundary of its own (App.jsx); this one is for App itself

// The back button closes the open sheet, dialog or menu (scripts/h5-shell/back.mjs). The modals, the panel of the wide layout included, are found by themselves.
const back = createBackLayers({
  extra: () => {
    const s = ui.get();
    const layers = [];
    // The mind map view (view -> editor -> dialog): a back press goes from the editor to the list before it leaves the view. It lies over everything else.
    for (const close of s.mindmapLayers || []) layers.push({ close });
    // Settings, Prototypes and Learn are layers (TopLayer.jsx, a modal drawer found by itself): the group, the viewer or the mode inside goes first through the layer's `onStep` (Escape). Each open
    // sub-page counts as a step of its own (layer-subs.mjs), so the history keeps an entry for it and a quick second Back press does not leave the page.
    for (let i = 0; i < openSubs(); i += 1) layers.push({ close: () => {} });
    // The session switcher (Switcher.jsx) is not a modal either; it lies over the terminal.
    if (s.switcher) layers.push({ close: () => ui.actions.closeSwitcher() });
    return layers;
  },
  over: openSurfaces, // menus drawn in place, side panels, the notices' list (use-back-surface.mjs)
});
ui.backSurface = trackSurface; // for the plain DOM views outside this bundle (the notebook)
ui.subscribe(back.sync);
onSubsChange(back.sync);
// The Android app asks the page to take its Back first (docs/design/android-edge-drawer.md); a browser never calls it.
window.h5PageBack = () => back.pop();

// In the Mac app on this Mac's own server: says when the running app is not the installed one and offers to reopen it (mac-app-watch.mjs).
const macApp = startMacAppWatch(ui, { api, t, get: localGet, set: localSet });
if (macApp) ui.actions.macApp = macApp;
// T-Attention: the list, its live stream and the reminders run from the start (the badge on the Attention button); the panel is drawn when opened.
startAttentionFeed(ui, { t, api });
// Mind map topics linked to tasks (map-task-links.mjs): h5.js hands this to the mind map view as `options.tasks`.
ui.mapTasks = createMapTaskLinks(ui, { t, api });
ui.mapSessions = createMapSessionLinks(ui, { t, api });
// The Needs you sheet (needs-sheet-state.mjs): its open and close actions and the shortcut Cmd or Ctrl+Shift+Y.
startNeeds(ui, { apple: /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '') });
// The one-time tip of the swipe up on a chat's composer (composer-swipe-state.mjs).
startComposerTip(ui, { t });
// Browser requests that wait for the person: one event notice per request, answered from the notice or from its card in T-Attention ("Browser
// requests" in docs/design/page-attention.md)..
const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
startBrowserRequests(ui, { api, t, tf });

// Plan usage in the session header (plan-usage-feed.mjs): the readings of the shown engine, polled while the page is visible.
startPlanUsage(ui, { api });
// "Sign in faster next time": only after a sign-in with a code (the login page's one-time marker); the part that decides loads on that visit only.
if (localGet('ta-code-login', 'session')) {
  setTimeout(() => { import('./passkey-hint.mjs').then(hint => hint.offerPasskey({ ui, keys: { get: localGet, set: localSet }, request: api })).catch(() => {}); }, 1500);
}

// The chunk of an on-demand screen is asked for as soon as the pointer, a finger or the focus reaches the button that opens it.
preloadOnIntent(document);

// Usage data (usage-track.mjs, "Usage data" in docs/design/usage-data.md): which buttons are pressed, sent in batches to this server while the
// switch in Settings > Usage data is on.
startUsageTracking(ui);
// Page time (usage-time.mjs, "Page time" in docs/design/usage-time-page.md): 15-second beats while the page is visible and in use, sent in batches while
// the switch "Record time" is on.
startUsageTime(ui);
