import { useLayoutEffect, useState } from 'react';
import CssBaseline from '@mui/material/CssBaseline';
import { Notice } from './Notice.jsx';
import { ConfirmDialog } from './Confirm.jsx';
import { Header } from './Header.jsx';
import { BACKEND_SWITCH_KEYS, BackendSwitchDialog } from './BackendSwitch.jsx';
import { NewSessionDialog, NewTaskDialog, TaskDrawer } from './TaskDrawer.jsx';
import { BottomArea, TerminalArea } from './Terminal.jsx';
import { NavRail } from './NavRail.jsx';
import { DrawerGestures } from './DrawerGestures.jsx';
import { CommandGestures } from './CommandGestures.jsx';
import { MindmapLayer } from './MindmapLayer.jsx';
import { ListenDock } from './ListenDock.jsx';
import { PhoneAppGate } from './PhoneAppGate.jsx';
import { PanelPlate } from './PanelPlate.jsx';
import { measureTerminalBox, trackTerminalBox } from './terminal-box.mjs';
import { TermMenu } from './TermMenu.jsx';
import { PageTheme } from './PageTheme.jsx';
import { PartBoundary } from './PartBoundary.jsx';
import { VoiceHold } from './VoiceBubbles.jsx';
import { FloatKeysGate } from './FloatKeysGate.jsx';
import { TaskLinkBar, TaskLinkPopups } from './TaskLinks.jsx';
import { countRender, useStore, useStoreKeys } from './use-store.mjs';
import { isApp, shallowEqual } from './store.mjs';
import { rowShown } from './recent-row.mjs';
// Drawn from chunks that are loaded when first opened (lazy-screens.jsx).
import {
  LinksDialogScreen, LinksSheetScreen, AllAppsScreen, AttentionLaterMenu, AttentionPanel, CommandBarScreen, CopyScreen, DesignSheet, MouseBallScreen, NameAskScreen, FileTreeSheet, NeedsScreen, RestartListScreen, PasteScreen, RetainScreen, SettingsDrawer, SwitcherScreen, RecentStripScreen, TaskDialogScreen, StartCommandDialog, ViewDialogScreen,
} from './lazy-screens.jsx';
import { appScreen } from './apps-screens.jsx';

// A sheet or dialog that is closed when the page starts is not drawn at all until it is opened the first time (the first render of the page is
// shorter); from then on it stays mounted, so MUI runs its closing animation and gives the focus back as usual.
// `close(ui)`: closes it when it cannot be drawn (PartBoundary.jsx); the next opening tries again. The screens of lazy-screens.jsx have that of their own.
function Lazy({ open, ui, close, children }) {
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  if (!seen && !open) return null;
  return close ? <PartBoundary ui={ui} resetKey={open} onError={() => close(ui)}>{children}</PartBoundary> : children;
}
const closeMenu = ui => ui.set({ menu: null });
const closeBackendSwitch = ui => ui.set({ backendSwitch: null });
const closeNewTask = ui => ui.set({ newTaskOpen: false });
// The place of the wide layout's task list, for the line that stands there when the list cannot be drawn; on a phone the drawer closes and a notice says it.
const SIDEBAR_PLACE = { position: 'fixed', top: 0, left: 'var(--h5-nav-width, 0px)', width: 'var(--h5-sidebar-width)', zIndex: 1 };
// The bottom bar's line keeps clear of a phone's home indicator.
const BOTTOM_PLACE = { pb: 'calc(4px + env(safe-area-inset-bottom))' };

// A part of the page drawn from the named keys of the state (use-store.mjs `useStoreKeys`): a change of another key does not draw it again.
function Part({ ui, keys, part: Component }) {
  const state = useStoreKeys(ui, keys);
  return <Component state={state} ui={ui} />;
}
// A part that reads keys all over its tree (the settings sheet): the whole state. Closed, it draws only its empty sheet.
const WHOLE = state => state;
function Whole({ ui, part: Component }) {
  const state = useStore(ui, WHOLE);
  return <Component state={state} ui={ui} />;
}
// The popup of a session row closes when its row goes away: it looks again whenever the list or the sidebar changes (TermMenu.jsx).
const TERM_MENU_KEYS = ['menu', 'wide', 'taskList', 'sidebarCollapsed', 'tasksOpen'];
const LINKS_SHEET_KEYS = ['linksPopup'];
const LINKS_DIALOG_KEYS = ['linksDialog'];
const COPY_KEYS = ['copyText', 'copyStale', 'terminalWidth'];
const SHEET_KEYS = ['files', 'design', 'wide'];
const DESIGN_KEYS = [...SHEET_KEYS, 'shownTarget']; // the file viewer's More menu inserts a path into the shown session (Design.jsx)
// shownTarget: the row of the shown session is marked (Attention.jsx); sources: what each linked engine can do (`attention:yearly`, `attention:duration`,
// `attention:runs`; attention-schedule.mjs, attention-runs.mjs); browserRequests: the cards of the browser requests at the top of "Needs you".
const ATTENTION_KEYS = ['attention', 'taskList', 'wide', 'input', 'shownTarget', 'sources', 'browserRequests'];
const LATER_KEYS = ['attentionLater'];
// The Needs you sheet (NeedsSheet.jsx): its open flag, the layout (a bottom sheet or a side sheet), the tasks and the sessions it can open.
const NEEDS_KEYS = ['needsOpen', 'wide', 'input', 'attention', 'taskList', 'sources', 'browserRequests'];
const RESTART_KEYS = ['restartList', 'wide'];
const RETAIN_KEYS = ['retainUrl'];
const PASTE_KEYS = ['pasteSheet'];
const TASK_DIALOG_KEYS = ['taskDialog'];
const NEW_SESSION_KEYS = ['menu', 'input']; // input: the name field takes the focus only with a keyboard (not in touch input mode)
const START_COMMAND_KEYS = ['startCommandDialog'];
const NAME_ASK_KEYS = ['nameAsk'];
const NEW_TASK_KEYS = ['newTaskOpen', 'sources', 'creatingTask'];
const NOTICE_KEYS = ['notices', 'input'];
const CONFIRM_KEYS = ['confirm'];
// The apps that open over the page, in the order they are drawn: the screen of each is found by its id (apps-screens.jsx `appScreen`), the keys are what it reads of the
// store beside `app` (the one open app, store.mjs). A closed one stays mounted for its fade out, and each is drawn from the first time it opens.
const OPEN_APPS = [
  { id: 'learn', keys: ['app', 'wide', 'input', 'hasKeyboard'] }, // beside the rail on a computer, a layer over the page on a phone (Learn.jsx)
  { id: 'protos', keys: ['app', 'wide', 'input'] }, // the same (Prototypes.jsx)
  { id: 'mail', keys: ['app', 'wide', 'input'] }, // the inbox of the Mail plugin: the panel, a top layer on a phone (Mail.jsx)
  { id: 'news', keys: ['app', 'wide', 'input'] }, // the news reader (NewsApp.jsx)
  { id: 'usage-time', keys: ['app', 'wide', 'input'] }, // the Time view as an app: the panel, a top layer on a phone (UsageTimeApp.jsx)
  { id: 'memories', keys: ['app', 'wide', 'input'] }, // the Memories view as an app, the same (MemoriesApp.jsx)
  { id: 'engine-proxy', keys: ['app', 'wide', 'input'] }, // the switch of this engine's proxy as an app, the same (EngineProxyApp.jsx)
  { id: 'mesh', keys: ['app', 'wide', 'input'] }, // the private network as an app, the same (MeshApp.jsx)
  { id: 'clipboard', keys: ['app', 'wide', 'input'] }, // the shared clipboard as an app, the same (ClipboardApp.jsx)
  { id: 'editor', keys: ['app', 'wide', 'input', 'editorTarget', 'softKeyboard'] }, // the file editor (EditorApp.jsx)
];
// The mouse handle and ball (MouseBall.jsx): what covers or replaces the terminal.
const MAP_KEYS = ['app', 'wide', 'mindmapMenuHost'];
const BALL_KEYS = ['empty', 'notebook', 'chat', 'copyText', 'app', 'input']; // input: the study bubble takes the keyboard focus only on a computer (StudyBubble.jsx)
const PLATE_KEYS = ['wide', 'settingsOpen', 'app', 'attention']; // the surface under the panel (PanelPlate.jsx)
const DOCK_KEYS = ['wide', 'learnEnabled']; // the Listen mini bar (ListenDock.jsx) reads the rest from listen-dock.mjs
const COMMAND_KEYS = ['commandBar', 'wide', 'input']; // the open bar reads the rest itself (CommandBar.jsx)
const ALL_APPS_KEYS = ['allApps', 'wide', 'input', 'settingsOpen']; // the open page reads the rest itself (AllApps.jsx)
const SWITCHER_KEYS = ['switcher']; // the open switcher reads the rest itself (Switcher.jsx), so closed it draws nothing on an activity push
const VIEW_ASK_KEYS = ['viewAsk'];
// What the page itself needs: the layout flags and which sheets and dialogs are open.
const OPEN = state => ({
  tasksModal: state.tasksOpen && !state.wide,
  folded: state.wide && state.sidebarCollapsed,
  settings: state.settingsOpen,
  viewAsk: Boolean(state.viewAsk),
  wide: state.wide,
  learn: isApp(state, 'learn'),
  protos: isApp(state, 'protos'),
  mail: isApp(state, 'mail'),
  'usage-time': isApp(state, 'usage-time'),
  memories: isApp(state, 'memories'),
  news: isApp(state, 'news'),
  'engine-proxy': isApp(state, 'engine-proxy'),
  mesh: isApp(state, 'mesh'),
  clipboard: isApp(state, 'clipboard'),
  editor: isApp(state, 'editor'),
  menu: Boolean(state.menu),
  copy: state.copyText !== null,
  files: Boolean(state.files && state.files.open),
  design: Boolean(state.design && state.design.open),
  attention: Boolean(state.attention && state.attention.open),
  needs: Boolean(state.needsOpen),
  restart: Boolean(state.restartList && state.restartList.open),
  later: Boolean(state.attentionLater),
  retain: state.retainUrl !== null,
  paste: Boolean(state.pasteSheet),
  taskDialog: Boolean(state.taskDialog),
  linksSheet: Boolean(state.linksPopup && state.linksPopup.kind === 'sheet'),
  linksDialog: Boolean(state.linksDialog),
  backendSwitch: Boolean(state.backendSwitch),
  naming: Boolean(state.menu && state.menu.naming),
  newTask: state.newTaskOpen,
  startCommand: Boolean(state.startCommandDialog),
  nameAsk: Boolean(state.nameAsk),
  switcher: Boolean(state.switcher),
  recentRow: rowShown({ input: state.input, count: (state.recent || []).length }),
  commandBar: Boolean(state.commandBar),
  allApps: Boolean(state.allApps),
  ball: !(state.empty || state.notebook || state.chat || state.copyText !== null || isApp(state, 'maps') || isApp(state, 'learn') || isApp(state, 'protos')), // a terminal is shown: the mouse handle may draw (MouseBall.jsx `covered`)
});

// The whole phone page. Every part subscribes to the slice of the store it draws (the header, the terminal area, the bottom rows, the task list and its
// rows read theirs themselves; the sheets and dialogs through `Part`), so a change is drawn only where it shows (see "Page store" in
// docs/design/page-shell.md). The image picker is a plain element of h5.html, outside of React.
export function App({ ui }) {
  const open = useStore(ui, OPEN, shallowEqual);
  countRender('App');
  const { tasksModal, folded } = open;
  useLayoutEffect(() => {
    document.body.classList.toggle('h5-tasks-open', tasksModal);
    return () => {
      document.body.classList.remove('h5-tasks-open');
    };
  }, [tasksModal]);
  // The wide layout's folded sidebar changes the page's left offset in h5.css (with the navigation rail, which sets `data-nav-rail` itself: left to
  // right, the rail, the task list, then the header, terminal and bottom row; "Page layout" in docs/design/page-navigation.md). The T-Attention side
  // sheet floats over the page and changes no offset.
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-sidebar-collapsed', folded);
    measureTerminalBox(); // in the same frame as the new layout
  }, [folded]);
  // The top sheets line up with the terminal area on a wide screen (terminal-box.mjs). It always runs, so a sheet has the right place from its first frame.
  useLayoutEffect(() => trackTerminalBox(), []);
  return (
    <PageTheme>
      <CssBaseline />
      <div className="h5-app" id="h5-app" inert={tasksModal}>
        <PartBoundary ui={ui} inline><Header ui={ui} /></PartBoundary>
        {/* The links of the shown task (TaskLinks.jsx): the computer's bar under the header; the terminal's ResizeObserver fits it to the room left. */}
        <PartBoundary silent><TaskLinkBar ui={ui} /></PartBoundary>
        <PartBoundary ui={ui} inline sx={{ mb: 'auto' }}><TerminalArea ui={ui} /></PartBoundary>
        <PartBoundary ui={ui} inline sx={BOTTOM_PLACE}><BottomArea ui={ui} /></PartBoundary>
        {/* Touch input mode: every recent session as one tile, the last row of the page (RecentStrip.jsx, "Recent row" in docs/design/session-switcher.md). */}
        {open.recentRow ? <PartBoundary silent><RecentStripScreen ui={ui} /></PartBoundary> : null}
      </div>
      <PartBoundary ui={ui} inline={open.wide} sx={SIDEBAR_PLACE} resetKey={tasksModal} onError={() => ui.actions.closeTasks && ui.actions.closeTasks()}><TaskDrawer ui={ui} /></PartBoundary>
      {/* The finger on the Sessions drawer of a phone: the edge swipe that opens it, the drag that closes it, a touch that catches it (DrawerGestures.jsx). */}
      <PartBoundary ui={ui}><DrawerGestures ui={ui} /></PartBoundary>
      {/* The pull down on the session header that opens the search and command bar (CommandGestures.jsx). */}
      <PartBoundary ui={ui}><CommandGestures ui={ui} /></PartBoundary>
      {/* The navigation rail of the wide layout (NavRail.jsx; a phone has the same rail inside its drawer). */}
      <PartBoundary ui={ui}><NavRail ui={ui} /></PartBoundary>
      {/* The Listen mini player bar: on every destination while a mix is loaded and the Listen screen is not on screen (ListenDock.jsx). */}
      <PartBoundary ui={ui}><Part ui={ui} keys={DOCK_KEYS} part={ListenDock} /></PartBoundary>
      {/* The scrim and the grip of the mind maps layer (its box is a plain element of h5.html, placed by h5.js): MindmapLayer.jsx. */}
      <PartBoundary ui={ui}><Part ui={ui} keys={MAP_KEYS} part={MindmapLayer} /></PartBoundary>
      <PartBoundary ui={ui}><Part ui={ui} keys={PLATE_KEYS} part={PanelPlate} /></PartBoundary>
      <Lazy open={open.settings}><Whole ui={ui} part={SettingsDrawer} /></Lazy>
      {/* The open app: the Learn page, the Prototypes page, the inbox of Mail, Usage time, Memories or Engine proxy (`OPEN_APPS`). */}
      {OPEN_APPS.map(({ id, keys }) => <Lazy key={id} open={open[id]}><Part ui={ui} keys={keys} part={appScreen(id)} /></Lazy>)}
      <Lazy open={open.menu} ui={ui} close={closeMenu}><Part ui={ui} keys={TERM_MENU_KEYS} part={TermMenu} /></Lazy>
      <Lazy open={open.copy}><Part ui={ui} keys={COPY_KEYS} part={CopyScreen} /></Lazy>
      {/* The file tree comes first: a file opened from it lies over it (a modal sheet opened after it). */}
      <Lazy open={open.files}><Part ui={ui} keys={SHEET_KEYS} part={FileTreeSheet} /></Lazy>
      <Lazy open={open.design}><Part ui={ui} keys={DESIGN_KEYS} part={DesignSheet} /></Lazy>
      <Lazy open={open.attention}><Part ui={ui} keys={ATTENTION_KEYS} part={AttentionPanel} /></Lazy>
      <Lazy open={open.needs}><Part ui={ui} keys={NEEDS_KEYS} part={NeedsScreen} /></Lazy>
      <Lazy open={open.later}><Part ui={ui} keys={LATER_KEYS} part={AttentionLaterMenu} /></Lazy>
      <Lazy open={open.restart}><Part ui={ui} keys={RESTART_KEYS} part={RestartListScreen} /></Lazy>
      <Lazy open={open.retain}><Part ui={ui} keys={RETAIN_KEYS} part={RetainScreen} /></Lazy>
      <Lazy open={open.paste}><Part ui={ui} keys={PASTE_KEYS} part={PasteScreen} /></Lazy>
      <Lazy open={open.taskDialog}><Part ui={ui} keys={TASK_DIALOG_KEYS} part={TaskDialogScreen} /></Lazy>
      {/* A task's links: the phone's sheet and the Links dialog (lazy), and the computer's Links menu and a link's own menu (TaskLinks.jsx). */}
      <Lazy open={open.linksSheet}><Part ui={ui} keys={LINKS_SHEET_KEYS} part={LinksSheetScreen} /></Lazy>
      <Lazy open={open.linksDialog}><Part ui={ui} keys={LINKS_DIALOG_KEYS} part={LinksDialogScreen} /></Lazy>
      <PartBoundary ui={ui}><TaskLinkPopups ui={ui} /></PartBoundary>
      {/* The Switch backend dialog (BackendSwitch.jsx): over the page, from the session header's menu, its blue tag or a session row's menu. */}
      <Lazy open={open.backendSwitch} ui={ui} close={closeBackendSwitch}><Part ui={ui} keys={BACKEND_SWITCH_KEYS} part={BackendSwitchDialog} /></Lazy>
      <Lazy open={open.viewAsk}><Part ui={ui} keys={VIEW_ASK_KEYS} part={ViewDialogScreen} /></Lazy>
      {/* The two create dialogs: they lie over the task sheet of a phone, outside it, so it closing after a create does not take them away mid-animation. */}
      <Lazy open={open.naming} ui={ui} close={closeMenu}><Part ui={ui} keys={NEW_SESSION_KEYS} part={NewSessionDialog} /></Lazy>
      <Lazy open={open.startCommand}><Part ui={ui} keys={START_COMMAND_KEYS} part={StartCommandDialog} /></Lazy>
      {/* "Name this session" after a /clear (screen-name-ask.jsx): over the page, opened by h5.js when the shown terminal has a naming request. */}
      <Lazy open={open.nameAsk}><Part ui={ui} keys={NAME_ASK_KEYS} part={NameAskScreen} /></Lazy>
      <Lazy open={open.newTask} ui={ui} close={closeNewTask}><Part ui={ui} keys={NEW_TASK_KEYS} part={NewTaskDialog} /></Lazy>
      {/* The session switcher of the single view, over the terminal (Switcher.jsx; opened by the switch button, `#h5-cycle`). */}
      <Lazy open={open.switcher}><Part ui={ui} keys={SWITCHER_KEYS} part={SwitcherScreen} /></Lazy>
      {/* The search and command bar (CommandBar.jsx; the header's search icon, Ctrl or Cmd+K, the pull down of a phone). */}
      <Lazy open={open.commandBar}><Part ui={ui} keys={COMMAND_KEYS} part={CommandBarScreen} /></Lazy>
      {/* The list of the apps (AllApps.jsx): the panel beside the rail or the phone's sheet, with pin and unpin; the Apps button, "All apps ›" of the search and command bar. */}
      <Lazy open={open.allApps}><Part ui={ui} keys={ALL_APPS_KEYS} part={AllAppsScreen} /></Lazy>
      {/* The mouse handle and ball over the terminal, in both input modes (lazy-screens.jsx `MouseBallScreen`); its chunk is asked for when the first terminal is shown, not at start. */}
      <Lazy open={open.ball}><Part ui={ui} keys={BALL_KEYS} part={MouseBallScreen} /></Lazy>
      {/* The choice bubbles of a held microphone, at whichever microphone of the session's input was pressed (VoiceBubbles.jsx, voice-hold.mjs). */}
      <PartBoundary silent><VoiceHold ui={ui} /></PartBoundary>
      {/* The floating window "Keys and tools" over a session, and the keys that come while Claude asks (FloatKeysGate.jsx; in the handle's chunk). */}
      <PartBoundary ui={ui}><FloatKeysGate ui={ui} /></PartBoundary>
      {/* A question that cannot be drawn is answered with false. The notices have no other place to say that they failed. */}
      <PartBoundary ui={ui} onError={() => ui.answerConfirm(false)}><Part ui={ui} keys={CONFIRM_KEYS} part={ConfirmDialog} /></PartBoundary>
      <PartBoundary silent><Part ui={ui} keys={NOTICE_KEYS} part={Notice} /></PartBoundary>
      {/* Inside a phone app signed in to an engine that is not the main one: a screen over everything (PhoneAppGate.jsx). */}
      <PartBoundary ui={ui}><PhoneAppGate /></PartBoundary>
    </PageTheme>
  );
}
