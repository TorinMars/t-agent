// The state the phone page shows. public/js/h5.js (the controller: terminals, sockets, the chat, the tasks) writes it with `set` and registers what a tap
// does in `actions`; the React / MUI shell (App.jsx) reads it and calls the actions. Neither side touches the other's DOM.
// `set(patch)` changes the state (and tells the listeners) only when some key of the patch gets another value (Object.is): a patch that repeats what
// is there draws nothing. The values are never changed in place, so a slice that did not change keeps its identity and the components that read it
// (use-store.mjs `useStore`) are not drawn again. `share(before, next)` gives `next` with every part that equals the same part of `before` (deeply)
// replaced by that part, and `before` itself when nothing differs: h5.js builds its lists afresh each time and passes them through it.
export function createStore(initial) {
  let state = initial;
  const listeners = new Set();
  const store = {
    get: () => state,
    set(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      if (!next || typeof next !== 'object') return;
      let changed = false;
      for (const key of Object.keys(next)) if (!Object.is(state[key], next[key])) { changed = true; break; }
      if (!changed) return;
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    share: sharePlain,
    actions: {},
    // The one open app (`state.app`, see `initialState`). `openApp(id, target)` closes the app that is open through its own close action (`APP_CLOSE_ACTIONS`: the mind
    // maps flush a waiting save and fade out) and then shows `id`; asked again for the open one it only takes a new `target` (none: nothing changes).
    // `closeApp(id)` closes `id` only while it is the open one. The registered wrappers (h5.js: openLearn, openPrototypes, openMail, openMindmaps and their close twins) call these.
    openApp(id, target = null) {
      const open = state.app;
      if (open && open.id === id) { if (target) store.set({ app: { id, target } }); return; }
      // An app with something unsaved asks before it gives way (`store.appLeave[<id>]`: true when it may go, else a promise of the answer).
      const may = open && store.appLeave && store.appLeave[open.id] ? store.appLeave[open.id]() : true;
      if (may !== true) { void may.then(ok => { if (ok) store.openApp(id, target); }); return; }
      const close = open && store.actions[APP_CLOSE_ACTIONS[open.id]];
      if (close) close();
      store.set({ app: { id, target } });
    },
    closeApp(id) {
      const may = state.app && state.app.id === id && store.appLeave && store.appLeave[id] ? store.appLeave[id]() : true;
      if (may !== true) { void may.then(ok => { if (ok) store.closeApp(id); }); return; }
      store.set(current => (current.app && current.app.id === id ? { app: null } : null));
    },
  };
  return store;
}

// The close action of each app that can be open (the registry's learn, protos, mail and maps), run by `openApp` for the app it replaces.
export const APP_CLOSE_ACTIONS = { learn: 'closeLearn', protos: 'closePrototypes', mail: 'closeMail', maps: 'closeMindmaps', 'usage-time': 'closeUsageTime', memories: 'closeMemories', news: 'closeNews', 'engine-proxy': 'closeEngineProxy', mesh: 'closeMesh', clipboard: 'closeClipboard', editor: 'closeEditor' };

// Same keys and Object.is values (one level).
export function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && Object.is(a[key], b[key]));
}

// Structural sharing of plain data (objects and arrays of the state, see `share` above). Anything else (a function, a DOM node, a class instance) is
// compared by identity only.
const plain = value => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
};
export function sharePlain(before, next) {
  if (Object.is(before, next) || !plain(before) || !plain(next) || Array.isArray(before) !== Array.isArray(next)) return next;
  if (Array.isArray(next)) {
    let same = before.length === next.length;
    const out = next.map((value, index) => {
      const kept = index < before.length ? sharePlain(before[index], value) : value;
      if (kept !== before[index]) same = false;
      return kept;
    });
    return same ? before : out;
  }
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(before).length;
  const out = {};
  for (const key of keys) {
    const had = Object.prototype.hasOwnProperty.call(before, key);
    out[key] = had ? sharePlain(before[key], next[key]) : next[key];
    if (!had || out[key] !== before[key]) same = false;
  }
  return same ? before : out;
}

// The open app (state.app, see `initialState`): whether it is `id`, and the target it was opened with (null when it is another app or has none).
export const isApp = (state, id) => Boolean(state && state.app && state.app.id === id);
export const appTarget = (state, id) => (isApp(state, id) && state.app.target) || null;
// The app took its target (it opens on it once): clears it, and does nothing when another app is open by now.
export const clearAppTarget = (ui, id) => ui.set(state => (isApp(state, id) && state.app.target ? { app: { id, target: null } } : null));

export const initialState = () => ({
  wide: false,
  draftNote: null, // where the draft box's text came from: { kind: 'took' | 'offer', text } (h5.js "Drafts that follow their session"), drawn above the box
  // How the page is used, decided by media queries (never by the user agent; entry.jsx keeps it current):
  // 'pointer' = a mouse or trackpad and no touch screen (a computer), 'touch' = everything else (phones, tablets, an iPad with a trackpad).
  input: 'touch',
  keysTools: false, // the floating window "Keys and tools" is shown on this device (FloatKeysGate.jsx keeps it; `ui.actions.toggleKeysTools()` changes it)
  hasKeyboard: false, // a hardware keyboard was used (a trusted keydown while no on-screen keyboard was open): the computer shortcuts work in touch mode too
  sidebarCollapsed: false, // wide layout only: the permanent task sidebar is folded away (remembered in localStorage)
  tasksOpen: false,
  mindmapMenuHost: null, // the node of the mind maps' title row that holds a phone's menu button (h5.js `openMindmaps`, MindmapLayer.jsx)
  searchBusy: false, // the sessions of the tasks are being read for the session search (h5.js `searchTasks`)
  settingsOpen: false,
  settingsTarget: null, // { id, seq }: the group (and part) of the settings sheet to open, from ui.actions.openSettings(id) (settings-target.mjs)
  // The one open app of the registry (apps-registry.mjs `kind: 'app'` with a screen: learn, protos, mail, maps), or null: `{ id, target }`. Opening an app closes the one that was
  // open (h5.js `openApp`), so two apps are never open together. `target` is what the app opens on, taken once and cleared by the app (`target: null`):
  // learn `{ view, seq }` (ui.actions.openLearn('chat' | 'mistakes' | 'progress' | 'listen' …), the links /h5?learn=coach …), protos `{ id, screen, seq }` (the prototype and
  // screen of ui.actions.openPrototypes({ id, screen }), the link /h5?proto=<id>&screen=<id>), mail `{ id, seq }` (the message of ui.actions.openMail({ id }), the link /h5?mail=<id>),
  // maps none. Read it with `isApp` / `appTarget` below; the wrappers openLearn, openPrototypes, openMail and openMindmaps (and their close twins) stay the doors.
  // "Built in step 2" in docs/design/apps-built-steps-1-5.md.
  app: null,
  // The task the Editor app edits: the one of the shown session (h5.js `syncEditor`, EditorApp.jsx; docs/design/file-editor.md).
  editorTarget: null,
  appPins: [], // the apps pinned to the bar and the rail, in the order of their pin time (apps-nav.mjs; the first is on the phone bar, the first three on the wide rail)
  learnEnabled: true, // the shared switch "English learning" (GET /api/learn/enabled, h5.js `loadLearnEnabled`): off hides the Learn destination everywhere and closes the page; true until the first answer
  // The search and command bar (CommandBar.jsx, "Built in step 4" in docs/design/apps-built-steps-1-5.md): `{ seq }` while it is open, else null. `ui.actions.openCommandBar` and
  // `closeCommandBar` (entry.jsx) are the doors: the header's search icon, Ctrl or Cmd+K and the pull down of a phone (CommandGestures.jsx).
  commandBar: null,
  // The All apps page (AllApps.jsx, "Built in step 5" in docs/design/apps-built-steps-1-5.md): `{ seq }` while it is open, else null. `ui.actions.openAllApps` and `closeAllApps` (entry.jsx)
  // are the doors: "All apps ›" and the tile of the search and command bar.
  appsOn: null, // the apps that are on and have a screen of the page (apps-nav.mjs), for the wide rail; null while not known
  allApps: null,
  protoViewer: false, // a prototype is open in the viewer over the list (Prototypes.jsx): the back button closes it before it closes the page
  taskName: '', // empty: "Choose a session"
  sessionName: '',
  terminalBackend: null, // 'deepseek' or 'glm' when the current Claude session runs on that backend (the blue tag of the header), else null
  backendSwitch: null, // the open Switch backend dialog (BackendSwitch.jsx; h5.js `openBackendSwitch`), else null
  terminalAgent: null, // 'claude' / 'notebook' when the current session is that agent's, null for a plain shell: picks the presets of the saved commands list
  terminalCell: 0, // the shown terminal's cell height in CSS px (h5.js `publishCell`), 0 while it is hidden or not measured: the input row is one of them high (input-block.mjs `boxSize`)
  terminalPromptRow: null, // how many rows of the shown terminal's screen are under Claude's input (h5.js `readPromptRow`), null while not known: the input row lies on it
  terminalPromptGone: null, // h5.js `readPromptRow`: true, the live screen has no prompt row; false, it has one; null, not read (scrolled back)
  terminalPromptKind: null, // 'prompt' or 'option' (the text field of an option in a dialog) of the last input the shown terminal had (h5.js `readPromptRow`)
  terminalPromptLeft: 0, // where that input's text begins, as a share of the terminal's width: the row starts there
  terminalPromptCell: 0, // one column, as the same share: the width of the program's own marker left of the text is two
  terminalPromptLines: 1, // the rows of the program's own input
  terminalPromptHad: false, // the shown terminal has had a prompt row on its screen
  promptAway: false, // the prompt row has been gone for a moment (input-block.mjs `createAwayGate`, written by Terminal.jsx): no input row, and on a touch screen the keys of FloatKeysGate.jsx
  // The shell notebook shown instead of a terminal (h5.js `showNotebook`): { path, saved, live, kernel: { text, tone } | null }; null when none is. The
  // session header shows it (Header.jsx) and its menu acts on it (`ui.actions.notebookAction`).
  notebook: null,
  viewSwitch: null, // the two views of the Claude session shown: { key, view, off, bar } (view-switch.mjs)
  viewBusy: null, // { to } while it is being switched
  viewAsk: null, // the question before a busy session is switched: { to, state, queued, busy }
  chat: null, // the Claude chat session shown: { key, state, running, info, unsupported } (h5.js publishChat)
  chatImages: [],
  chatShell: false,
  sources: [{ key: 'local', label: 'This machine' }], // every connected service: { key, label, name, offline, hidden, listed, instanceId, capabilities }
  sourceKey: 'local', // the service of the shown task
  sourceLabel: '', // its name when it is not this machine (shown in the header)
  hiddenDevices: { supported: false, keys: [] }, // the devices left out of the list ("Show in task list"); `supported`: false on an older server
  // The task list: a note (loading, an error, no tasks), or `tasks`, every listed device's tasks in one flat list in the shared order (h5.js "Task order"), each with
  // its `source`, `device` tag (null with one device), `movable` and the sessions listed under it; `sortable`: the order can be changed. `groups` is this machine's
  // tasks by group, for T-Attention's way back.
  taskList: { note: null, groups: [], tasks: [], sortable: false },
  archived: { supported: false, open: false, status: 'idle', busy: null, count: null, rows: [] }, // the Archived section at the end of the task list (h5.js `showArchived`)
  creatingTask: false,
  restartList: null, // "Interrupted by the restart" (h5.js, RestartList.jsx): { open, loading, rows, problems }
  restartPending: false, // the current boot of some engine has sessions that are not settled: the task list's menu offers the list
  needsOpen: false, // the Needs you sheet (NeedsSheet.jsx) is open: a bottom sheet on a phone, a side sheet on the wide layout (needs-sheet-state.mjs: ui.actions.openNeeds, closeNeeds)
  newTaskOpen: false, // the New task dialog (TaskDrawer.jsx `NewTaskDialog`) is open
  // { title, items: [{ label, kind }], naming, task, name, rename, renameValue } while the terminal / chat actions or the New session dialog are open.
  // naming: the New session dialog of the "+" of task `task` (its ref), with { sub, taskTitle, service, busy, error } (TaskDrawer.jsx `NewSessionDialog`);
  // rename: { kind, id, task } of the row whose name field is shown in its place;
  // anchor: the "⋯" button of a session row, whose actions are a popup under it (TermMenu.jsx); null for the sheet from the bottom.
  menu: null,
  startCommandDialog: null, // the terminal endpoint being edited by StartCommandDialog
  nameAsk: null, // { key, sourceKey, taskId, terminalId, taskTitle, engine } while the "Name this session" dialog (screen-name-ask.jsx) asks after a /clear (h5.js `syncNaming`)
  empty: 'Choose a session', // what the terminal area says when there is no terminal; null when one is shown
  emptyCreate: false, // the terminal area also offers a "New session" button (no session is open, or the task has no terminal; h5.js decides); with no task chosen the bottom bar is not shown
  mods: {},
  osk: false, // the terminal on-screen keyboard (Osk.jsx) is shown; the "Terminal keyboard" button of row 2 toggles it (h5.js `toggleKeyboard`)
  softKeyboard: false, // touch input: the system keyboard is up (h5.js `fitViewport`: the visual viewport is much shorter)
  translating: false,
  copyText: null, // the text of the copy view while it is open
  copyStale: false, // new output arrived while the user holds a selection in the copy view
  // The copy bar (public/js/terminal-clipboard.js): { id, kind, text, preview, chars, ttl, holding, round, translating, translation }. kind 'ask': a program's copy without a recent gesture
  // of the user, written only on Copy; kind 'tap': the browser refused a copy (page selection or program), Copy on the bar writes it.
  clipboard: null,
  // The link bar (h5.js, docs/design/open-links.md): a web link a program in the shown terminal opened, waiting for Open.
  // { id, url, program ('Claude' | ''), more (links queued behind it), ttl, holding, round }
  openLink: null,
  upload: null, // { name, progress, loaded, size, count, waiting } while images or files go up (the row above the draft box; progress of the current file: 0-100, or null when it is not known; loaded / size: its bytes; count: { index, total } of the batch; waiting: batches queued behind it)
  retainUrl: null, // the link (several joined with spaces) of what was uploaded after its terminal went away
  pasteSheet: null, // { open } the Paste sheet (Dialogs.jsx `PasteDialog`) after the browser refused to read the clipboard (h5.js `paste`)
  design: null, // { open, status: loading | ready | missing | folder | no-dir | no-task | error, dir, path, link, line, content, message } of the file sheet (DESIGN.md, or a terminal file link)
  files: null, // { open, key, base, dir } of the read-only file tree (FileTree.jsx): base = `<tasksBase>/<task>/files` (null without a task); a new key (task, working directory or Engine) draws a new tree
  taskDialog: null, // { kind: 'delete' | 'workdir' | 'archive' | 'visibility', id, title, workDir, error, busy, status, devices } a confirmation or form of a task; `status` (loading | ready | error) and `devices` belong to 'visibility'
  confirm: null, // { id, title, body: { text, raw, lead }[], confirmLabel, cancelLabel, destructive } the open question of the one confirm dialog (Confirm.jsx, `ui.confirm`)
  notice: null, // the newest live notice (older readers); the record of notices-model.mjs `makeNotice`
  notices: [], // every live notice, oldest first (Notice.jsx; "In-app notices" in docs/design/toast.md)
  // T-Attention (attention-feed.mjs, Attention.jsx): { open, status: idle | loading | ready | error, items, needs (the count of Needs you: waiting for you, in
  // review and reminders that are due, `needsCount`; the badge on the rail's Attention item), live (the stream is connected), focus (a task id whose edit view opens) }; with several engines also engines, failed, noMove
  // (see "Every engine in one list" in docs/design/page-attention.md)
  attention: { open: false, status: 'idle', items: null, needs: 0, live: false, focus: null },
  // The browser requests that wait for the person, published by h5.js `publishActivity` from every listed source's activity snapshot (oldest first;
  // each with `source`, `engine_name` and `answer_base`): the cards at the top of "Needs you" and their notices ("Browser requests" in
  // docs/design/page-attention.md; attention-browser-requests.mjs).
  browserRequests: [],
  browserAnswers: [],
  attentionLater: null, // the Later menu of a due reminder: { key, x, y, align, nonce } (AttentionLater.jsx)
  // Plan usage (plan-usage-feed.mjs, PlanUsage.jsx): the last reading of each engine { status: 'ok' | 'offline' | 'missing', answer, fetchedAt }, by
  // its key; `open`: the details are shown; `refreshing`: a Refresh is on its way.
  planUsage: { readings: {}, open: false, refreshing: false },
  updatedNotice: null, // the "Updated to v…" capsule: 'pending' from the update status that announces it until it is shown or known to be nothing, then 'done' (the "New app" notice of apps-nav.mjs comes after it)
  updateDot: false, // the header updater (Update.jsx `UpdateButton`) sees an update or a needed restart: the red dot of the Update button
  // The Recent sessions sheet (Switcher.jsx, docs/design/session-switcher.md): `recent` the sessions shown on this device, most recent first, without the ones
  // that are gone ({ sourceKey, taskId, terminalId, title, agent }; h5.js "Recent sessions"); `switcher` null while closed, else { seq, press (counts the
  // presses of the switch button while open), pull? (while a finger draws it out of the Recent row, recent-row.mjs `createPull`) }.
  recent: [],
  switcher: null,
  // Usage data (usage-track.mjs): whether this server records button use; null until the page has read the switch (Settings > Usage data sets it).
  usageRecording: null,
  // Page time (usage-time.mjs): whether this server records time on the page ("Record time"); null until the page has read the switch.
  usageTimeRecording: null,
});
