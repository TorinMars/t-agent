// The screens that open on demand: Settings (with the plugin market, engines, pairing, remote access, rule sync and the notifiers inside it), the
// T-Attention panel, the Needs you sheet, the design document and file tree sheets, the session switcher, the Learn page, the Prototypes page, the task dialogs (delete, working directory, archive,
// visibility), the Update dialog and the terminal's dialogs (copy view, upload progress, Paste sheet, uploaded link). They are not in
// public/js/h5-shell.js: each is a chunk of its own (scripts/build-page-bundles.js) that is imported the first time it opens, so the first screen
// downloads and parses only what it draws.
//
// Each export has the name and the props of the component it stands for, so App.jsx draws it as before. While its chunk loads, nothing is drawn (the
// sheet opens with its own animation once it is there, a few milliseconds on a cached page). The chunk is asked for early when the pointer
// rests on, a finger touches, or the focus reaches the button that opens it (`preloadOnIntent`). A chunk that cannot be loaded (the network is gone)
// closes the screen and says to reload the page: browsers remember a module that failed to load for the life of the page (Chromium answers the same
// import with the same error at once), so only a reload fetches it again. The next opening still tries (a browser that does not remember it loads it).
// When a newer version installed itself, the chunk is gone for good: the updater (Update.jsx) then reloads or offers to.
import { Component, Suspense, lazy, useState } from 'react';
import Box from '@mui/material/Box';
import { t } from './common.jsx';
import { safeFoot } from './theme.mjs';
import { noticePartFailed, reportPartError } from './PartBoundary.jsx';
import { isApp } from './store.mjs';

const FAILED = 'This part of the page could not be loaded. Check the connection and reload the page.';

// Also a screen that is loaded but cannot be drawn ends here: it closes the same way, and the notice says that instead ("When a part cannot be drawn" in
// docs/design/page-shell.md). Draws nothing for its children's errors and reports each one (`onError`); a new `attempt` starts over.
class LoadBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: null }; }
  static getDerivedStateFromError(error) { return { failed: error }; }
  componentDidCatch(error) { this.props.onError(error); }
  componentDidUpdate(previous) { if (previous.attempt !== this.props.attempt && this.state.failed) this.setState({ failed: null }); }
  render() { return this.state.failed ? null : this.props.children; }
}

// Says that a chunk could not be loaded, unless the updater knows why: a newer version installed itself, so it reloads or offers that.
function sayLoadFailed(ui) {
  if (!ui || !ui.notify) return;
  const say = () => ui.notify(t(FAILED), 'error');
  const explain = ui.actions && ui.actions.partLoadFailed;
  if (explain) explain().then(explained => { if (!explained) say(); }, say);
  else say();
}

// `load`: imports the chunk; `name`: its export to draw; `isOpen(state, props)`: whether the screen is open; `close(ui, props)`: closes it after a
// failed load. (`props` serves a screen whose open state is its owner's, not the store's: the Update dialog.) `space`: drawn while the chunk loads, for a
// part that takes room in the page.
function screen(load, name, isOpen, close, space = null) {
  let loading = null;
  let loadError = null; // what the last failed import answered: any other error is one of drawing
  let ready = false; // the chunk is there: from then on the screen stays drawn while it is closed (its closing animation, as before)
  const preload = () => {
    if (!loading) {
      loading = load();
      loading.then(() => { ready = true; }, error => { loading = null; loadError = error; }); // after a failure the next opening (or hover) asks again
    }
    return loading;
  };
  const make = () => lazy(() => preload().then(module => ({ default: module[name] })));
  let Loaded = make();
  function Screen(props) {
    const [attempt, setAttempt] = useState(0);
    // A failed load of a screen that `close` cannot close (the upload progress, the Recent tab) is not asked for again until it has closed and opens
    // again: a browser that remembers the failure would otherwise answer at once, over and over.
    const [gaveUp, setGaveUp] = useState(false);
    const open = isOpen(props.state, props);
    if (gaveUp && !open) setGaveUp(false);
    if (!ready && !open) return null; // closed after a failed load: nothing is asked for until it opens again
    if (gaveUp) return null;
    const failed = error => {
      Loaded = make(); // React.lazy remembers a failure for good: the next opening gets a new one
      setAttempt(value => value + 1);
      setGaveUp(true);
      close(props.ui, props);
      if (error !== loadError) { reportPartError(error); noticePartFailed(props.ui, error); return; }
      sayLoadFailed(props.ui);
    };
    return (
      <LoadBoundary attempt={attempt} onError={failed}>
        <Suspense fallback={space}><Loaded {...props} /></Suspense>
      </LoadBoundary>
    );
  }
  Screen.preload = preload;
  Screen.displayName = `Lazy(${name})`;
  return Screen;
}

export const SettingsDrawer = screen(() => import('./screen-settings.jsx'), 'SettingsDrawer', state => Boolean(state.settingsOpen), ui => ui.actions.closeSettings && ui.actions.closeSettings());
export const AttentionPanel = screen(() => import('./screen-attention.jsx'), 'AttentionPanel', state => Boolean(state.attention && state.attention.open), ui => ui.actions.closeAttention && ui.actions.closeAttention());
// The Later menu of a due reminder (AttentionLater.jsx), opened from a row or from the toast of the reminder, also while the panel is closed.
export const AttentionLaterMenu = screen(() => import('./screen-attention.jsx'), 'AttentionLater', state => Boolean(state.attentionLater), ui => ui.actions.closeAttentionLater && ui.actions.closeAttentionLater());
// The Needs you sheet (NeedsSheet.jsx): a bottom sheet on a phone, a side sheet on the wide layout.
export const NeedsScreen = screen(() => import('./screen-needs.jsx'), 'NeedsSheet', state => Boolean(state.needsOpen), ui => ui.actions.closeNeeds && ui.actions.closeNeeds());
// The sessions a restart interrupted (RestartList.jsx): the notice's Show, the task list's menu and the link of the T-Attention task open it.
export const RestartListScreen = screen(() => import('./screen-restart.jsx'), 'RestartList', state => Boolean(state.restartList && state.restartList.open), ui => ui.actions.closeRestartList && ui.actions.closeRestartList());
export const DesignSheet = screen(() => import('./screen-design.jsx'), 'DesignSheet', state => Boolean(state.design && state.design.open), ui => ui.actions.closeDesign && ui.actions.closeDesign());
export const FileTreeSheet = screen(() => import('./screen-files.jsx'), 'FileTreeSheet', state => Boolean(state.files && state.files.open), ui => ui.actions.closeFiles && ui.actions.closeFiles());
// The search and command bar (CommandBar.jsx), opened by the header's search icon, Ctrl or Cmd+K and the pull down of a phone.
export const CommandBarScreen = screen(() => import('./screen-command.jsx'), 'CommandBar', state => Boolean(state.commandBar), ui => ui.actions.closeCommandBar && ui.actions.closeCommandBar());
// The list of the apps (AllApps.jsx): the Apps button of the rail and the bar, "All apps ›" of the search and command bar open it.
export const AllAppsScreen = screen(() => import('./screen-all-apps.jsx'), 'AllApps', state => Boolean(state.allApps), ui => ui.actions.closeAllApps && ui.actions.closeAllApps());
export const SwitcherScreen = screen(() => import('./screen-switcher.jsx'), 'Switcher', state => Boolean(state.switcher), ui => ui.actions.closeSwitcher && ui.actions.closeSwitcher());
// The Recent row, the last row of the session page in touch input mode (RecentStrip.jsx): drawn once there are two recent sessions or more; nothing to close.
// Its room is kept while the chunk loads: the terminal is fitted to the page with the row at once, so the program gets one size, not two.
const recentRowSpace = <Box id="h5-recent-space" sx={theme => ({ flex: '0 0 auto', height: theme.recentRow.height + 1, pb: safeFoot(theme.recentRow.below), boxSizing: 'content-box', 'html[data-osk] &, html[data-listen-bar] &': { pb: 0 } })} />;
export const RecentStripScreen = screen(() => import('./screen-recent-strip.jsx'), 'RecentStrip', () => true, () => {}, recentRowSpace);
// The Recent tab of the task list (TaskDrawer.jsx draws it only while the tab is chosen); nothing to close after a failed load.
export const RecentScreen = screen(() => import('./screen-recent.jsx'), 'RecentList', () => true, () => {});
export const LearnScreen = screen(() => import('./screen-learn.jsx'), 'LearnPage', state => isApp(state, 'learn'), ui => ui.actions.closeLearn && ui.actions.closeLearn());
export const PrototypesScreen = screen(() => import('./screen-prototypes.jsx'), 'PrototypesPage', state => isApp(state, 'protos'), ui => ui.actions.closePrototypes && ui.actions.closePrototypes());
// The inbox page of the Mail plugin (Mail.jsx), a dialog opened from the plugin's page or by the link /h5?mail=1; it is not a destination of the rail.
export const MailScreen = screen(() => import('./screen-mail.jsx'), 'MailPage', state => isApp(state, 'mail'), ui => ui.actions.closeMail && ui.actions.closeMail());
// The Usage time and Memories apps (UsageTimeApp.jsx, MemoriesApp.jsx): the Time view and the Memories view full size, opened from All apps, the search and command bar or a pin.
export const UsageTimeScreen = screen(() => import('./screen-usage-time.jsx'), 'UsageTimePage', state => isApp(state, 'usage-time'), ui => ui.actions.closeUsageTime && ui.actions.closeUsageTime());
export const MemoriesScreen = screen(() => import('./screen-memories.jsx'), 'MemoriesPage', state => isApp(state, 'memories'), ui => ui.actions.closeMemories && ui.actions.closeMemories());
// The Engine proxy app (EngineProxyApp.jsx): the switch of the proxy of this engine, a dialog opened from All apps, the search and command bar or a pin.
export const EngineProxyScreen = screen(() => import('./screen-engine-proxy.jsx'), 'EngineProxyPage', state => isApp(state, 'engine-proxy'), ui => ui.actions.closeEngineProxy && ui.actions.closeEngineProxy());
// The Shared clipboard app (ClipboardApp.jsx): the history and the device switches, a dialog opened from All apps or the search and command bar.
export const ClipboardScreen = screen(() => import('./screen-clipboard.jsx'), 'ClipboardPage', state => isApp(state, 'clipboard'), ui => ui.actions.closeClipboard && ui.actions.closeClipboard());
// The News app (NewsApp.jsx): the feeds' articles and the reader, opened from All apps, the search and command bar, a pin or the link /h5?news=1.
export const NewsScreen = screen(() => import('./screen-news.jsx'), 'NewsPage', state => isApp(state, 'news'), ui => ui.actions.closeNews && ui.actions.closeNews());
// The Editor app (EditorApp.jsx, with CodeMirror): the files of the shown session's folder.
export const EditorScreen = screen(() => import('./screen-editor.jsx'), 'EditorPage', state => isApp(state, 'editor'), ui => ui.actions.closeEditor && ui.actions.closeEditor());
// The Private network app (MeshApp.jsx): the member of this engine in the mesh, a dialog opened from All apps or the search and command bar.
export const MeshScreen = screen(() => import('./screen-mesh.jsx'), 'MeshPage', state => isApp(state, 'mesh'), ui => ui.actions.closeMesh && ui.actions.closeMesh());
export const TaskDialogScreen = screen(() => import('./screen-task-dialog.jsx'), 'TaskDialog', state => Boolean(state.taskDialog), ui => ui.set && ui.set({ taskDialog: null }));
// The Update dialog of UpdateButton (Update.jsx), which keeps its open state and passes `open` / `onClose`.
export const UpdateDialogScreen = screen(() => import('./screen-update.jsx'), 'UpdateDialog', (state, props) => Boolean(props.open), (ui, props) => props.onClose());
// The start command line of the New session dialog (TaskDrawer.jsx `NewSessionDialog`), drawn under its Terminal row; nothing to close.
const startCommand = () => import('./screen-start-command.jsx');
export const StartCommand = screen(startCommand, 'StartCommand', () => true, () => {});
export const StartCommandDialog = screen(startCommand, 'StartCommandDialog', state => Boolean(state.startCommandDialog), ui => ui.set({ startCommandDialog: null }));
// "Name this session" after /clear (NameAsk, screen-name-ask.jsx; h5.js `syncNaming` opens it); nothing to close after a failed load but the request itself.
export const NameAskScreen = screen(() => import('./screen-name-ask.jsx'), 'NameAskDialog', state => Boolean(state.nameAsk), ui => ui.set({ nameAsk: null }));
// The banner of an engine on an older version (VersionSkew.jsx): TaskDrawer.jsx draws it only while the update status names one; nothing to close.
export const VersionSkewBanner = screen(() => import('./screen-skew.jsx'), 'VersionSkewBanner', () => true, () => {});
// The links of a task (TaskLinksDialog.jsx): the phone's sheet and the Links dialog.
const taskLinks = () => import('./screen-task-links.jsx');
export const LinksSheetScreen = screen(taskLinks, 'LinksSheet', state => Boolean(state.linksPopup && state.linksPopup.kind === 'sheet'), ui => ui.set({ linksPopup: null }));
export const LinksDialogScreen = screen(taskLinks, 'LinksDialog', state => Boolean(state.linksDialog), ui => ui.set({ linksDialog: null }));
// The terminal's dialogs (Dialogs.jsx), one chunk. An upload that cannot show its progress goes on (h5.js ends the row when it is over).
const dialogs = () => import('./screen-dialogs.jsx');
export const CopyScreen = screen(dialogs, 'CopyDialog', state => state.copyText !== null, ui => ui.actions.copyClose && ui.actions.copyClose());
export const PasteScreen = screen(dialogs, 'PasteDialog', state => Boolean(state.pasteSheet && state.pasteSheet.open), ui => ui.actions.pasteSheetClose && ui.actions.pasteSheetClose());
export const RetainScreen = screen(dialogs, 'RetainDialog', state => state.retainUrl !== null, ui => ui.actions.retainClose && ui.actions.retainClose());
// The mouse handle and the mouse ball over the terminal (MouseBall.jsx; the handle scrolls and the ball comes out of it): loaded in both input modes,
// when the first terminal is shown (App.jsx `Lazy`), not at start. Nothing to close after a failed load.
const mouseBall = () => import('./screen-mouse-ball.jsx');
export const MouseBallScreen = screen(mouseBall, 'MouseBall', () => true, () => {});
// The floating window "Keys and tools" that the handle's fan shows, and the keys that come while Claude asks (FloatKeys.jsx), in the handle's chunk:
// FloatKeysGate.jsx says when (`shown`, `ask`). Nothing to close after a failed load.
export const FloatKeysScreen = screen(mouseBall, 'FloatKeys', (state, props) => Boolean(props.shown || props.ask), () => {});

// The parts of a Claude chat's composer (ChatComposer.jsx): drawn only while one is shown.
export const ChatToolsScreen = screen(() => import('./ChatComposer.jsx'), 'ChatTools', state => Boolean(state.chatView), () => {});
// The chat's rows of the header's More menu (the same chunk, loaded while a chat is shown).
export const ChatMoreScreen = screen(() => import('./ChatComposer.jsx'), 'ChatMoreItems', state => Boolean(state.chat), () => {});
export const ChatSuggestionsScreen = screen(() => import('./ChatComposer.jsx'), 'ChatSuggestions', state => Boolean(state.chat), () => {});

// "Terminal" and "Chat" of a Claude session (ViewSwitch.jsx), one chunk: the header's control, the bar and switching state over the terminal, and the
// question before a busy session is switched. Nothing to close after a failed load.
const viewSwitch = () => import('./screen-view-switch.jsx');
export const ViewControlScreen = screen(viewSwitch, 'ViewControl', state => Boolean(state.viewSwitch), () => {});
export const ViewOverlayScreen = screen(viewSwitch, 'ViewOverlay', state => Boolean(state.viewSwitch || state.viewBusy), () => {});
export const ViewDialogScreen = screen(viewSwitch, 'ViewDialog', state => Boolean(state.viewAsk), ui => ui.set({ viewAsk: null }));

// "Updated to v…" (UpdatedNotice.jsx): no button opens it. The updater calls this when the update status says the person has a notice to see; the
// chunk asks for the notice, waits until the page is free and draws the dialog in a root of its own. A chunk that cannot be loaded shows nothing.
// "T-Agent {version} is ready" (update-ready.mjs): loaded when the update status names a prepared version, and to take the notice back.
export const showUpdateReady = (ui, status) => import('./screen-update-ready.jsx').then(module => module.syncUpdateReady(ui, status), () => {});
export const showUpdatedNotice = ui => import('./screen-updated.jsx').then(module => module.showUpdatedNotice(ui), () => {});

// The Run dialog of a browser workflow ("Run from the page" in docs/design/browser-workflows.md): Settings opens it with `{ workflow }` (a workflow or its
// id; the session is chosen), `{ session }` (`ui.get().shownTarget`; the workflow is chosen) has no button on the page now. Its own chunk
// (screen-workflow-run.jsx, loaded the first time it opens); one dialog at a time.
export function openWorkflowRun(ui, options) {
  import('./screen-workflow-run.jsx').then(module => module.runWorkflowDialog(ui, options), () => sayLoadFailed(ui));
}

// The buttons that open each screen (by id, so their components need not know about chunks). `pointerover` covers a mouse resting on it,
// `pointerdown` a finger (about 100 ms before the click), `focusin` the keyboard. The terminal's dialogs open from the terminal itself (a long press
// opens the copy view, a pasted or dropped file the upload), the image button, the saved commands (Paste text) and the session menus (Copy text).
const OPENERS = [
  ['#h5-nav-settings', SettingsDrawer],
  ['#h5-attention, #h5-nav-attention', AttentionPanel],
  ['#h5-nav-attention', NeedsScreen],
  ['#h5-design, #h5-commands-docs, #h5-files-design', DesignSheet],
  ['#h5-design-files', FileTreeSheet],
  ['#h5-cycle, #h5-recent-row', SwitcherScreen], // the row: a swipe up on it
  ['#h5-search', CommandBarScreen],
  ['#h5-command-all, .h5-command-tile[data-kind="all-apps"], #h5-apps-manage-all, #h5-nav-apps', AllAppsScreen],
  ['#h5-tab-recent', RecentScreen],
  ['#h5-nav-learn', LearnScreen],
  ['#h5-nav-protos, #h5-tasks-protos', PrototypesScreen],
  ['#h5-mail-open', MailScreen],
  ['#h5-nav-editor, #h5-header-editor, #h5-design-edit', EditorScreen],
  ['#h5-update, #h5-header-update', UpdateDialogScreen],
  ['.h5-xterm, #h5-image, #h5-commands, #h5-more-commands, #h5-session-menu, #h5-term-menu', CopyScreen, PasteScreen, RetainScreen],
];
export function preloadOnIntent(root = document) {
  const handle = event => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    for (const [selector, ...screens] of OPENERS) {
      if (target.closest(selector)) for (const Screen of screens) Screen.preload().catch(() => { /* tried again on open */ });
    }
  };
  for (const type of ['pointerover', 'pointerdown', 'focusin']) root.addEventListener(type, handle, { capture: true, passive: true });
}
