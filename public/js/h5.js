// The page (/ and /h5, for every device): tasks, terminals, image upload and translate-and-send. Its task terminals are shared with other open copies
// of the page and other Clients; only one client at a time is attached to a terminal, and the other one can take it over with a button.
// This file is the controller: the tasks, the terminals and their sockets, the viewport. What the page looks like is the Material UI shell
// (scripts/h5-shell, js/h5-shell.js): this file writes the state the shell shows (`ui.set`) and registers what a tap does (`ui.actions`).
(() => {
  const $ = id => document.getElementById(id);
  const ui = window.H5UI;
  const OwnLink = window.TAOwnLink; // lib/own-link.js, in the shell bundle
  // Input mode, decided by the shell from media queries (scripts/h5-shell/entry.jsx; never from the user agent): 'pointer' on a computer with a mouse or
  // trackpad and no touch screen, 'touch' otherwise. The on-screen keyboard handling below runs only in touch mode.
  const pointerMode = () => ui.get().input === 'pointer';
  // The computer keyboard shortcuts (typing to the terminal, Escape back to it, Cmd/Ctrl+K): on a computer, and on a touch device once a hardware keyboard was used.
  const deskKeys = () => pointerMode() || Boolean(ui.get().hasKeyboard);
  const terminalFontSize = () => (pointerMode() ? 13 : 12); // a phone: 12px (11px until the single-view redesign); no user setting
  const TERMINAL_FONT_FAMILY = 'Menlo, Monaco, "Courier New", monospace';
  // The terminal's colours (the input line over it takes them from here through `state.terminalLook`; `foreground` is xterm's own default).
  const TERMINAL_THEME = { background: '#121212', foreground: '#ffffff' };
  const APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
  const tell = (message, type = 'info') => notify(message, type);
  const tr = text => (typeof I18n !== 'undefined' ? I18n.t(text) : text);
  // The person's own words inside a sentence or title that is translated (I18n.keep, public/js/i18n.js).
  const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);
  const errorOf = body => (typeof I18n !== 'undefined' ? I18n.errorOf(body) : body && body.error);
  const SUBMIT_DELAY_MS = 120; // type the text first, then Enter, so a TUI does not see a pasted newline
  const DEFAULT_GROUPS = [
    { key: 'personal', name: 'Personal tasks', sort_order: 0 },
    { key: 'doing', name: 'In progress', sort_order: 1000 },
    { key: 'todo', name: 'To do', sort_order: 2000 },
    { key: 'done', name: 'Done', sort_order: 3000 },
  ];

  async function api(method, url, body) {
    if (method === 'GET' && early.has(url)) { const answer = early.get(url); early.delete(url); return answer; }
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* plain-text error */ }
    if (!res.ok) throw Object.assign(new Error(errorOf(data) || text || `HTTP ${res.status}`), { data, status: res.status }); // `data`: the whole error body (a `reason` ...)
    return data;
  }
  // Remembered choices are a convenience only; private mode or blocked storage just starts fresh.
  // Kept in this browser (docs/design/shared-page-state.md, "Key audit"): `source`, `task:<source>` and `terminal:<source>:<task>` say which session this
  // window opens at start (they decide the first requests before any answer, and the session last looked at anywhere is the top of the shared Recent
  // list), the terminal width (the screen's size) and its one-time hint (this device's gesture). The person's own choices are the shared page state's.
  const storeKey = key => `h5-${key}`;
  // Through the registry of browser storage (public/js/local-keys.js), where each of these keys is declared with its reason.
  const LocalKeys = window.TALocalKeys || { get: () => null, set: () => false };
  const store = {
    get(key) { return LocalKeys.get(storeKey(key)); },
    set(key, value) { LocalKeys.set(storeKey(key), value == null ? null : value); },
  };

  // ── Early requests (start) ──
  // A slow phone network pays a full round trip for each request that waits for another one. At start the page therefore asks at once for what it
  // will need: the list of services, the tasks and groups of this machine and of the remembered service, and for the remembered task its terminals; and it opens the
  // WebSocket of the remembered terminal. An early answer is used when the normal code asks for the same URL (in `api`, once, within EARLY_MS); the
  // early socket is taken by `open` when the terminal shown is that one, and closed cleanly when it is not (the task or the terminal is gone, another
  // one was chosen), so the server never keeps a stray attachment.
  const EARLY_MS = 20000;
  const early = new Map(); // url -> the promise of its answer
  function prefetch(url) {
    const answer = api('GET', url);
    answer.catch(() => {}); // a failure is handled by whoever uses it
    early.set(url, answer);
    setTimeout(() => { if (early.get(url) === answer) early.delete(url); }, EARLY_MS);
  }
  let earlySocket = null; // { source, taskId, terminalId, ws, events, timer }
  const socketUrl = (from, taskId, id, takeover) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${from.wsPath}?taskId=${taskId}&terminalId=${encodeURIComponent(id)}${TerminalOwner.query(takeover)}${TerminalProtocol.query()}${deviceQuery()}`;
  // The id of this browser for the access log ("Devices and sign-ins" in docs/design/page-files-and-settings.md); nothing without TALocalKeys.
  const deviceQuery = () => { try { const keys = window.TALocalKeys; const id = keys && typeof keys.deviceId === 'function' ? keys.deviceId() : ''; return id ? `&device=${encodeURIComponent(id)}` : ''; } catch { return ''; } };
  function openEarlySocket(from, taskId, id) {
    const ws = new WebSocket(socketUrl(from, taskId, id, false));
    ws.binaryType = 'arraybuffer';
    const entry = { source: from, taskId, terminalId: id, ws, events: [] };
    // Until `open` takes it, what arrives is kept in order and handed over then (the history snapshot usually comes before the terminal exists).
    ws.onopen = event => entry.events.push(['onopen', event]);
    ws.onmessage = event => entry.events.push(['onmessage', event]);
    ws.onclose = event => entry.events.push(['onclose', event]);
    ws.onerror = () => {};
    entry.timer = setTimeout(dropEarlySocket, EARLY_MS);
    earlySocket = entry;
  }
  function dropEarlySocket() {
    const entry = earlySocket;
    earlySocket = null;
    if (!entry) return;
    clearTimeout(entry.timer);
    try { entry.ws.close(1000); } catch { /* already closed */ }
  }
  function takeEarlySocket(s) {
    const entry = earlySocket;
    if (!entry || entry.source !== s.source || entry.taskId !== s.task.id || entry.terminalId !== s.terminalId) { dropEarlySocket(); return null; }
    earlySocket = null;
    clearTimeout(entry.timer);
    return entry;
  }

  // A source is one service whose tasks are in the list: this machine, or a connected service (a remote Engine or a linked service). Each keeps its own list:
  // `tasks`, `groups`, `status` ('new' until its first answer, 'ready', or 'offline' when its last read failed) and `failure` (what that read said).
  // `instanceId`: the device's own id (`instance_id` of /api/system/version for this machine, of its /api/remote-servers row for a service), which names its tasks in
  // the shared order (`<instance id>:<task id>`, see "Task order" below); null until known, and on an older Engine.
  const withList = from => Object.assign(from, { tasks: [], groups: DEFAULT_GROUPS, status: 'new', failure: '', loadSeq: 0, checkedAt: 0, tasksAt: 0, instanceId: null });
  // `label` stays the "This machine" text the shell translates; `name` is this machine's engine name ('' until known, and on an older server; `readLocalName`).
  const LOCAL = withList({ key: 'local', label: 'This machine', name: '', tasksBase: '/api/tasks', groupsBase: '/api/task-groups', wsPath: '/terminal/ws', activityBase: '/api/tasks', mindmapBase: '/api/mindmaps' });
  const remoteSource = (id, name) => withList({
    key: `remote:${id}`, label: name,
    tasksBase: `/api/remote-servers/${id}/tasks`,
    groupsBase: `/api/remote-servers/${id}/task-groups`,
    wsPath: `/api/remote-servers/${id}/terminal/ws`,
    activityBase: `/api/remote-servers/${id}`, // {activityBase}/terminal-activity and /terminal-subagents
    mindmapBase: `/api/remote-servers/${id}/mindmaps`, // the mind map view lists and edits its maps there
  });
  let sources = [LOCAL];
  // The shared page state (public/js/page-state.js, docs/design/shared-page-state.md), and the devices of this page as it names them: { key,
  // instanceId } (it maps instance ids to source keys and back).
  const PageState = window.TAPageState || null;
  const pageSources = () => sources.filter(item => item === LOCAL || item.label).map(from => ({ key: from.key, instanceId: from.instanceId || null }));
  // The devices left out of the task list ("Show in task list" in Settings, `/api/task-list/hidden-devices`). Display only: a hidden device stays connected.
  const HIDDEN_URL = '/api/task-list/hidden-devices';
  let hiddenDevices = new Set();
  let hiddenSupported = false; // an older server has no such route: nothing is hidden and the switches do not appear
  let hiddenSeq = 0;
  let listReady = false; // both the services and what is hidden are known: until then the list says "Loading…", so a hidden device never flashes by
  let mindmap = null; // the open mind map view (see "Mind maps" below); here because publishSources tells it when the services change
  let mindmapSourcesSent = '';
  // The sources of the list, in list order. At least one device always stays visible. A source without a name is the remembered one, assumed before the list of services has answered.
  function listedSources() {
    const named = sources.filter(item => item === LOCAL || item.label);
    const visible = named.filter(item => !hiddenDevices.has(item.key));
    return visible.length ? visible : named;
  }
  // Task ids repeat between services: everything kept per task is keyed by this. The shell hands it back from a row of the list.
  const taskRef = (from, taskId) => `${from.key}|${taskId}`;
  const findTask = (from, taskId) => from.tasks.find(entry => String(entry.id) === String(taskId));
  // The state of the task links section below, declared early: the list and activity publishers call into it.
  let linksReading = null; // the ref whose links are being read
  let shownRunning = ''; // the shown session while its program runs
  let linksDialogSeq = 0;
  let linksClock = 0; // counts the link lists this page took from a request of its own
  const linksSet = new Map(); // task ref -> { at, links }: the last of them for that task
  // The row a ref names. A bare id (T-Attention's way back) is a task of this machine.
  function resolveRef(ref) {
    const text = String(ref);
    const cut = text.lastIndexOf('|');
    const from = cut < 0 ? LOCAL : sources.find(item => item.key === text.slice(0, cut));
    const item = from && findTask(from, text.slice(cut + 1));
    return item ? { from, item } : null;
  }
  // What an Engine can do: the `capabilities` of its `/info` (`/v1/info` through the proxy), kept on its source object each time the page reads it
  // (the list of a task that is not selected reads it again, so an upgraded Engine is seen). The local Client has no such list and can do everything the
  // page asks for here. One read at a time per Engine.
  const infoUrl = from => `${from.tasksBase.replace(/\/tasks$/, '')}/info`;
  function readInfo(from) {
    if (from.infoPending) return from.infoPending;
    const pending = api('GET', infoUrl(from)).then(info => {
      const before = Array.isArray(from.capabilities) ? from.capabilities.join('\n') : null;
      from.capabilities = Array.isArray(info && info.capabilities) ? info.capabilities : [];
      if (from.capabilities.join('\n') !== before && sources.includes(from)) publishSources(); // T-Attention reads an Engine that has 'attention:remote'
      return info;
    }).finally(() => { if (from.infoPending === pending) from.infoPending = null; });
    from.infoPending = pending;
    return pending;
  }
  // Files at any path of the Engine machine (`/fs/content`, `/fs/image`): the local Client always, a remote Engine with 'fs:read-any'.
  const readsAnyPath = from => from.key === 'local' || Boolean(Array.isArray(from.capabilities) && from.capabilities.includes('fs:read-any'));
  const fsBase = from => `${from.tasksBase.replace(/\/tasks$/, '')}/fs`; // /api/fs, or /api/remote-servers/:id/fs
  // Archiving tasks: the local Client always, a remote Engine with 'tasks:archive'. An Engine that has not said yet shows no archive UI.
  // `archiveMissing`: its answers showed that this source does not implement archiving (`noArchiving`), which holds until the page is loaded again.
  const archives = from => !from.archiveMissing && (from.key === 'local' || Boolean(Array.isArray(from.capabilities) && from.capabilities.includes('tasks:archive')));
  // Sorting the sessions of a task ("Session order" below): the local Client always, a remote Engine with 'terminals:order'. An Engine that has not said
  // yet offers no sorting; one whose proxy answered TERMINAL_ORDER_UNSUPPORTED (an older Engine) loses the capability until its info is read again.
  const ordersTerminals = from => from.key === 'local' || Boolean(Array.isArray(from.capabilities) && from.capabilities.includes('terminals:order'));
  // The service of the task that is shown, set by selecting a task (this machine when none is shown). There is no switch: all the services are in one list.
  let source = LOCAL;
  let task = null;
  const isShown = (from, taskId) => from === source && Boolean(task) && String(task.id) === String(taskId);
  let terminals = [];
  let terminalsState = 'none'; // what `terminals` is for the selected task: 'loading', 'ready' or 'error'
  // While the same task's list is read again (`loadTerminals`: a view switch, a chat that is gone), `terminals` is empty and the list under the task
  // keeps drawing these rows, so they stay in place and an open "⋯" menu keeps its row. Only drawing reads them: a press on one waits for the answer.
  let terminalsRef = null; // the task (`taskRef`) `terminals` was last read for
  let heldRows = null;
  let terminalsAt = 0; // when the read that gave `terminals` was asked (this page's clock; 0: not read by this page, e.g. rows handed over): see `publishRecent`
  let terminalsSeq = 0; // the newest `loadTerminals`: an older one is ignored when it answers, also when the same task was selected again
  // The session order ("Session order" below). `dragging`: a session row is being dragged, and the list is not drawn again until the drop (`later`: it was
  // asked to be). `saves`: by task ref, the order last saved from here, { order, end }, `end` being the `clock` when the save settled (null while it runs);
  // `clock` counts the starts and the ends of the saves, so a list read can tell whether it started before one settled.
  const sessionOrder = { dragging: false, later: false, saves: new Map(), clock: 0 };
  let terminalId = null;
  const expanded = new Set(); // the refs (`taskRef`) of the tasks whose sessions are listed in the task sheet (a tap on a task opens and closes its list; it does not open the task); any number can be open
  const peeks = new Map(); // ref -> the sessions of an expanded task that is not the selected one: { source, taskId, status, terminals }
  // The recent sessions of the switcher (see "Recent sessions" below; here, before anything is shown).
  // The list is the shared page state's (public/js/page-state.js, docs/design/shared-page-state.md): the same on every device and engine.
  // `h5-recent-sessions` is the list this browser kept before that: sent once as an import, then removed (`importOldRecent`).
  const RECENT_STORE = 'recent-sessions';
  let recentList = [];
  let peekSeq = 0;
  const PEEK_WAIT_MS = 10000; // a list still on "Loading…" after this long says it could not be read (a late answer still replaces that)
  // The Restart and Delete requests on their way, by Engine and task (a promise that ends when all of them have). A list of that task read meanwhile would
  // show the old row, or connect to a terminal that is going away, so `loadTerminals` and `loadPeek` wait for it. Without one there is nothing to wait for.
  const actionsRunning = new Map();
  const actionsDone = (from, taskId) => actionsRunning.get(taskRef(from, taskId));
  // How many of them were ever started, by Engine and task: a list read while one started may be older than that action (`loadTerminals` reads it again).
  const actionStarts = new Map();
  const actionsStarted = (from, taskId) => actionStarts.get(taskRef(from, taskId)) || 0;
  function trackAction(target, pending) {
    const key = taskRef(target.from, target.taskId);
    actionStarts.set(key, (actionStarts.get(key) || 0) + 1);
    const all = Promise.all([actionsRunning.get(key), pending.catch(() => {})]).then(() => { if (actionsRunning.get(key) === all) actionsRunning.delete(key); });
    actionsRunning.set(key, all);
    return pending;
  }
  let wantedTerminal = null; // the terminal to show when the terminals of the task just selected arrive
  let terminalsLoaded = Promise.resolve(); // settles when the list of the task just selected has been read
  let session = null;
  // The shell notebook shown instead of a terminal ({ key, source, taskId, terminalId, view, status }), see `showNotebook`; null when none is.
  let notebook = null;
  let chat = null; // the Claude chat session shown (`showChat`)
  // Which of the two inputs of a terminal session the person was last in, 'field' (the draft box) or 'terminal': where both are on the screen (the
  // classic bar), an uploaded file's link goes there (`runUpload`).
  let typedIn = 'terminal';
  let chatCodeAsked = false; // the chat view's code was asked for (`preloadChatCode`)
  let chatModule = null; // the chat view's code once it is there: from then on a view is made in the click that asks for it
  let viewer = null; // "Terminal" and "Chat" of a Claude session (view-switch.mjs), made below
  let startState = 'idle'; // 'waiting' from the start of the page until the server's list was weighed (or the person did something), then 'done' ("Which session opens at start")
  let mods = {};

  const terminalHost = $('h5-terminal');
  const translateForm = $('h5-translate');
  const translateInput = $('h5-translate-input');
  // The draft box's text follows its session across devices (public/js/continue-drafts.js, kept in the shared page state; "Drafts" in
  // docs/design/continue-and-drafts.md); wired below, after the box's own handlers ("Drafts that follow their session").
  const drafts = PageState && window.TAContinue ? window.TAContinue.createDrafts({
    // While the box holds the text of a dialog's field (`optionBox`), the drafts see and change the prompt's draft, which is set aside.
    input: { get value() { return optionBox ? optionBox.main.text : translateInput.value; }, get element() { return optionBox ? null : translateInput; } },
    store: PageState,
    setText: (text, pastes) => { if (optionBox) optionBox.main = { text, pastes: { ...pastes }, review: null }; else setDraftText(text, pastes); },
    getPastes: () => (!optionBox ? pastedBlocks() : PasteFold ? PasteFold.attached(optionBox.main.text, optionBox.main.pastes) : {}), onNote: note => showDraftNote(note) }) : null;
  const bottomArea = $('h5-bottom'); // the function keys and the message bar; this box is what grows over the terminal
  const picker = $('h5-image-picker');
  const UPLOAD_MAX_FILES = 9; // files per pick or paste; more are refused before anything goes up

  // ── Layout: follow the visual viewport so the on-screen keyboard pushes the keys up instead of covering them ──
  // The terminal itself keeps the size it had before the keyboard opened and is shifted up instead: a smaller terminal would
  // resize the PTY, and a full-screen program (Claude Code, vim, tmux) redraws its whole screen on every resize.
  const KEYBOARD_MIN_SHRINK = 8;
  const TERMINAL_MIN_HEIGHT = 48; // px; below this the terminal box is treated as collapsed (about three rows)
  const KEYBOARD_CLOSE_MS = 1000; // how long after the focus left a keyboard may still be going down
  // The elements that take typed text. The computer keyboard shortcuts below use this too.
  const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
  const editing = el => Boolean(el && el.closest && el.closest(EDITABLE));
  const NO_KEYBOARD_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
  // Can this focused element have an on-screen keyboard up? Not the terminal's textarea (`noScreenKeyboard` gives it inputmode="none"), and not a field that takes no typing.
  // What has the focus inside an iframe cannot be seen from here, so an iframe counts.
  function raisesKeyboard(el) {
    if (el && el.tagName === 'IFRAME') return true;
    if (!editing(el)) return false;
    const field = el.closest(EDITABLE);
    if (field.tagName === 'INPUT' && NO_KEYBOARD_INPUTS.has(field.type)) return false;
    return field.getAttribute('inputmode') !== 'none' && !field.readOnly && !field.disabled;
  }
  let fullHeight = 0;
  let fullWidth = 0;
  let closedTerminalHeight = 0; // the terminal box height while the keyboard is closed
  let keyboardOpen = false;
  let focusLeftAt = 0;
  function fitViewport() {
    if (pointerMode()) {
      // A computer has no on-screen keyboard: a shorter window is just a shorter window. The page follows the window height and the terminal refits
      // (a real size change, so the PTY resize is right); nothing is pinned or shifted, and no keyboard timers run.
      keyboardOpen = false;
      fullHeight = 0;
      fullWidth = 0;
      if (ui.get().softKeyboard) ui.set({ softKeyboard: false });
      document.documentElement.style.setProperty('--h5-height', `${Math.round(window.innerHeight)}px`);
      if (window.scrollY) window.scrollTo(0, 0);
      holdTerminalSize();
      return;
    }
    const reading = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    if (window.innerWidth !== fullWidth) { fullWidth = window.innerWidth; fullHeight = 0; } // rotated: measure again
    // A shorter visual viewport is the on-screen keyboard only while something that raises one has the focus. With nothing like that, a small reading is not believed
    // (iOS in standalone mode was seen with a page about 200px tall and the terminal box at height 0): the page takes the larger of the two heights, and that is also the
    // new full height, so a bad reading cannot make a later one look like a keyboard. `innerHeight` still follows a real change (a shorter window, the Safari URL bar).
    // After a blur a keyboard that also shortens the window (Android, interactive-widget=resizes-content) is still going down for a moment: the terminal stays pinned, or it
    // would resize the PTY twice.
    const closing = keyboardOpen && window.innerHeight < fullHeight - KEYBOARD_MIN_SHRINK && performance.now() - focusLeftAt < KEYBOARD_CLOSE_MS;
    const typing = raisesKeyboard(document.activeElement) || closing;
    const height = typing ? reading : Math.max(reading, window.innerHeight);
    fullHeight = typing ? Math.max(fullHeight, height) : height;
    const wasOpen = keyboardOpen;
    keyboardOpen = fullHeight - height > KEYBOARD_MIN_SHRINK;
    if (ui.get().softKeyboard !== keyboardOpen) ui.set({ softKeyboard: keyboardOpen }); // the shell's rows and sheets follow it
    if (wasOpen !== keyboardOpen) keyboardSwap(keyboardOpen);
    if (wasOpen && !keyboardOpen) {
      // The keyboard went away: the translate box returns to rest at once (no timer; blur runs the focusout handler, which collapses the box, the bar and the terminal
      // shift in the same tick). One animation frame of grace only, because iOS can report the full height for a moment while focus moves between two inputs.
      requestAnimationFrame(() => { if (!keyboardOpen && document.activeElement === translateInput) translateInput.blur(); });
    }
    document.documentElement.style.setProperty('--h5-height', `${Math.round(height)}px`);
    if (window.scrollY) window.scrollTo(0, 0);
    holdTerminalSize();
  }
  // The terminal is never resized for the translate bar or the keyboard, only moved. While the keyboard is open it keeps its closed height, aligned to the
  // bottom of the (shorter) box; the translate bar growing over the terminal (`barExtra`, see syncBar()) hides more of the bottom. Both are covered by ONE
  // translateY, so the two never add up twice. The shift is capped so the cursor row stays on screen (a shell prompt near the top).
  let barOverlap = 0;
  let barExtra = 0; // px the translate bar currently extends over the bottom of the terminal box
  function holdTerminalSize() {
    const el = session && session.el;
    if (!el) return;
    // The terminal's own keyboard over the terminal (the input row over the prompt on a touch screen) is treated like the system keyboard: the terminal
    // keeps its closed height and is moved up by what the keyboard covers (`oskCover`), so it is not resized and the row does not jump.
    const pinned = (keyboardOpen || oskFloats()) && closedTerminalHeight;
    if (!pinned && !barExtra) {
      el.style.removeProperty('height');
      el.style.removeProperty('bottom');
      el.style.removeProperty('transform');
      if (ui.actions.placeInputRow) ui.actions.placeInputRow();
      return;
    }
    const hidden = (pinned ? Math.max(0, closedTerminalHeight - (terminalHost.clientHeight - oskCover())) : 0) + barExtra;
    const screen = el.querySelector('.xterm-screen');
    // A whole number of device pixels: moved by a part of one (300px at a ratio of 2.625 is 787.5 of them), the terminal's rows are painted a device pixel off
    // the place their boxes report, and the input row, placed by that report, does not cover them.
    const dots = window.devicePixelRatio || 1;
    const shift = Math.round(TerminalViewport.keyboardShift(session.term, screen ? screen.clientHeight : 0, hidden) * dots) / dots;
    if (pinned) {
      el.style.height = `${closedTerminalHeight - 6}px`; // the terminal sits 4px from the top and 2px from the bottom of its box
      el.style.bottom = 'auto';
    } else {
      el.style.removeProperty('height');
      el.style.removeProperty('bottom');
    }
    el.style.transform = shift ? `translateY(${-shift}px)` : '';
    if (ui.actions.placeInputRow) ui.actions.placeInputRow(); // the input row goes with its prompt row (Terminal.jsx `useRowPlace`)
  }
  ui.actions.holdTerminal = holdTerminalSize; // the floating keyboard came, changed its height or went (Terminal.jsx `OskFloat`)
  // The input row lies over the terminal on a touch screen (`data-block` of a terminal): there the terminal's own keyboard floats.
  const rowFloats = () => !pointerMode() && ['open', 'collapsed', 'none'].includes(bottomArea.getAttribute('data-block'));
  const oskFloats = () => Boolean(ui.get().osk) && rowFloats();
  function oskCover() {
    const layer = oskFloats() ? document.getElementById('h5-osk-float') : null;
    return layer ? layer.offsetHeight : 0;
  }
  // The box also changes by itself while a keyboard is up: the header folds and unfolds one frame after the viewport was read (React draws it then). The shift
  // is measured again before that frame is painted, or the terminal and its input row stand 8px off until the next settle timer.
  new ResizeObserver(() => {
    if (keyboardOpen || oskFloats()) holdTerminalSize();
    else if (terminalHost.clientHeight >= TERMINAL_MIN_HEIGHT) closedTerminalHeight = terminalHost.clientHeight;
  }).observe(terminalHost);
  window.visualViewport?.addEventListener('resize', fitViewport);
  window.visualViewport?.addEventListener('scroll', fitViewport);
  window.addEventListener('resize', fitViewport);
  fitViewport();
  // iOS Safari animates the keyboard and sometimes reports its final height without a last resize event (for example when
  // focus moves from the terminal to the translate box), which leaves the page shorter than the visible area. Measure again
  // while focus changes, while the keyboard is up, and when the page comes back (iOS can report late then as well).
  let settleTimers = [];
  function settleViewport() {
    settleTimers.forEach(clearTimeout);
    settleTimers = [];
    if (pointerMode()) return; // touch only: there is no on-screen keyboard to wait for
    settleTimers = [0, 100, 250, 500, 1000].map(delay => setTimeout(measureAgain, delay));
  }
  function measureAgain() {
    fitViewport();
    if (mindmap) fitMindmapView();
    if (notebook) fitNotebookView();
  }
  document.addEventListener('focusin', settleViewport);
  document.addEventListener('focusout', () => { focusLeftAt = performance.now(); settleViewport(); });
  window.addEventListener('pageshow', settleViewport);
  window.addEventListener('orientationchange', settleViewport);
  setInterval(() => { if (keyboardOpen && !pointerMode()) fitViewport(); }, 500);

  // ── Tasks ──
  // The list is built afresh on every drawing; `share` (scripts/h5-shell/store.mjs) keeps every row (and part of one) that did not change the same object,
  // so the shell draws again only the rows that changed, and nothing at all when the list is the same.
  const setTaskList = next => ui.set({ taskList: ui.share(ui.get().taskList, next) });
  function note(text) { setTaskList({ note: text, groups: [], tasks: [], sortable: false }); }
  // The task list the shell draws: a note (loading, an error, no tasks), or the tasks of every listed device in one flat list in the shared order (see
  // "Task order" below), each task with its device tag and the sessions listed under it when it is open. `groups` is this machine's own, for T-Attention's way back.
  // `sources` also tells T-Attention (attention-feed.mjs) which Engines to read: `listed` (in the task list: known and not hidden; false for all until the
  // services and what is hidden are known), `instanceId` (the colour of its tag) and `capabilities` (null until its `/info` was read; this machine: null).
  function publishSources() {
    const listed = listReady ? listedSources() : [];
    ui.set({
      sources: ui.share(ui.get().sources, sources.filter(item => item === LOCAL || item.label).map(item => ({
        key: item.key, label: item.label, name: item.name || '', offline: item.status === 'offline', hidden: hiddenDevices.has(item.key),
        listed: listed.includes(item), instanceId: item.instanceId || null, capabilities: item !== LOCAL && Array.isArray(item.capabilities) ? item.capabilities : null,
      }))),
      sourceKey: source.key,
      sourceLabel: task && source !== LOCAL ? source.label : '', // the header says which service the shown task is on when it is not this machine
    });
    if (PageState) PageState.setSources(pageSources()); // the shared page state names devices by instance id (public/js/page-state.js)
    syncEditor();
    syncMindmapSources();
  }

  // Reads the connected services. One that is still there keeps its object: requests in flight, sockets and warm terminals compare it.
  // This machine's own engine name comes with them (`engine_name` of /api/system/version; an older server has none, and the page says just "This machine").
  async function loadSources() {
    let servers;
    const version = api('GET', '/api/system/version').then(answer => answer, () => null);
    try { servers = await api('GET', '/api/remote-servers'); }
    catch { sources = sources.filter(item => item === LOCAL || item.label); await readLocalName(version); sources = inOrder(sources); publishSources(); return; } // this time only: what was known stays
    await readLocalName(version);
    const before = new Map(sources.map(item => [item.key, item]));
    sources = inOrder([LOCAL, ...(Array.isArray(servers) ? servers : []).filter(server => server.enabled !== false).map(server => {
      const kept = before.get(`remote:${server.id}`);
      const from = kept ? Object.assign(kept, { label: server.name }) : remoteSource(server.id, server.name);
      from.instanceId = instanceIdOf(server.instance_id);
      from.baseUrl = server.base_url || ''; // its own links are told apart by it (ownLinkOf)
      if (!kept && server.status === 'offline') from.status = 'offline'; // the first read of its tasks says for sure
      return from;
    })]);
    for (const from of before.values()) if (!sources.includes(from)) forgetSource(from);
    publishSources();
  }
  // The services in the one order of devices (device-order.mjs: by name, then instance id), this machine among them, so the page of every engine lists them
  // alike: the task list (new tasks before the shared order has them), "Create on", the mind maps and T-Attention ("Devices in one order" in
  // docs/design/entry-symmetry.md). An older server without its engine name is "This machine" here too.
  const sourceName = from => (from === LOCAL ? LOCAL.name || LOCAL.label : from.label);
  const byDevice = (list, describe) => (ui.orderDevices ? ui.orderDevices(list, describe) : list);
  const inOrder = list => byDevice(list, from => ({ name: sourceName(from), instanceId: from.instanceId, key: from.key }));
  // A failed read keeps the name (and the instance id) that was known.
  async function readLocalName(pending) {
    const answer = await pending;
    if (answer && typeof answer === 'object') {
      LOCAL.name = typeof answer.engine_name === 'string' ? answer.engine_name.trim() : '';
      LOCAL.instanceId = instanceIdOf(answer.instance_id);
      if (answer.restart_report && !LOCAL.restartChecked) { LOCAL.restartChecked = true; setTimeout(() => noteRestartReport(LOCAL, answer.restart_report, 0), 1500); } // the page opened after a restart (an update reloads it)
    }
  }
  const instanceIdOf = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
  // A service that is no longer connected: nothing of it is kept and, when its task was shown, nothing is shown.
  function forgetSource(from) {
    const prefix = `${from.key}|`;
    for (const ref of [...expanded]) if (ref.startsWith(prefix)) expanded.delete(ref);
    for (const ref of [...peeks.keys()]) if (ref.startsWith(prefix)) peeks.delete(ref);
    if (archived.rows) archived.rows = archived.rows.filter(row => row.from !== from);
    closeWarm(item => item.source === from);
    if (earlySocket && earlySocket.source === from) dropEarlySocket();
    if (store.get('source') === from.key) store.set('source', null);
    if (source === from && task) { closeTerminalMenu(); selectTask(LOCAL, null, null, { stay: true }); }
    else if (menuScope && menuScope.from === from) closeTerminalMenu();
  }

  // Reads one service. It fails on its own: a slow or offline one neither delays nor blanks the others. An older read that answers late is ignored.
  async function loadSource(from) {
    const seq = (from.loadSeq += 1);
    const stale = () => seq !== from.loadSeq || !sources.includes(from);
    const askedAt = (from.checkedAt = Date.now());
    const linksAsked = linksClock;
    try {
      const [list, groupRows] = await Promise.all([
        api('GET', from.tasksBase),
        api('GET', from.groupsBase).catch(() => []),
      ]);
      if (stale()) return false;
      const back = from.status !== 'ready';
      // A task that was in the list and is not any more: deleted, archived, or hidden from this machine by the machine that owns it (only a real list says so).
      const gone = Array.isArray(list) ? from.tasks.filter(row => !list.some(next => next.id === row.id)) : [];
      from.tasks = Array.isArray(list) ? list : [];
      for (const row of from.tasks) { const newer = newerLinks(from, row.id, linksAsked); if (newer) row.links = newer; }
      from.tasksAt = Array.isArray(list) ? askedAt : 0; // when this list was asked: a Recent entry learned later is not judged by it (`publishRecent`)
      from.lastKnown = null;
      from.status = 'ready';
      from.failure = '';
      // This machine has no capability list, but every row of a server that can archive has the key `archived_at` (null while in use): an older process, serving
      // these newer page files until it is restarted, leaves it out. An empty list says nothing. A remote Engine is decided by its capability instead.
      if (from.key === 'local' && from.tasks.length && from.tasks.every(row => !row || !('archived_at' in row))) noArchiving(from);
      from.groups = Array.isArray(groupRows) && groupRows.length ? groupRows : DEFAULT_GROUPS;
      for (const row of gone) taskGone(from, row.id);
      renderTasks();
      publishActivity();
      if (back) { publishSources(); syncFeeds(); } // it came back without a reload: its feed too, and what it can do is read again below
      if (from.key !== 'local' && !Array.isArray(from.capabilities)) {
        readInfo(from).catch(() => { /* an older or offline Engine: no archive UI */ }).finally(() => { publishTaskLinks(); showArchived(); if (archives(from)) refreshArchived(); });
      }
      return true;
    } catch (error) {
      if (stale()) return false;
      from.status = 'offline';
      from.failure = error.message;
      // A linked engine that did not answer in this page load: its tasks as this engine last read them (`last_known`, services/linked-last-tasks.js),
      // dimmed and not opened until it is back ("Tasks of an offline engine" in docs/design/failover-and-one-login.md).
      const last = error.data && error.data.last_known;
      if (!from.tasks.length && last && Array.isArray(last.tasks)) { from.tasks = last.tasks; from.lastKnown = last.at || true; }
      renderTasks();
      publishActivity();
      publishSources();
      syncFeeds();
      return false;
    }
  }
  function loadTasks() { return Promise.all([...listedSources().map(from => loadSource(from)), loadOrder()]); }
  // One read of a service's list after one of its tasks answered 404, however many of its tasks did: the list then drops the rows that are really gone.
  function recheckSource(from) {
    if (!from.recheck) from.recheck = loadSource(from).finally(() => { from.recheck = null; });
    return from.recheck;
  }
  // A slow check of the services that are offline, while the page is visible: a service that returns comes back without a reload.
  const OFFLINE_POLL_MS = 30000;
  const retryOffline = () => { for (const from of listedSources()) if (from.status === 'offline') void loadSource(from); };
  setInterval(() => { if (document.visibilityState === 'visible') retryOffline(); }, OFFLINE_POLL_MS);

  // The directory of a terminal that kept its own after the task's working directory changed (null when it is the task's).
  const otherDir = (row, item) => {
    const own = item && (item.work_dir || (item.md_path ? item.md_path.replace(/\/[^/]*$/, '') : ''));
    return row.work_dir && own && row.work_dir !== own ? row.work_dir : null;
  };
  // The kind of the question a terminal waits at ('select' | 'accept', "Two waiting kinds" in docs/design/terminals.md), from a feed snapshot; null
  // when it does not wait at one (an older Engine sends no kinds: its waits are plain "needs you"). Such a terminal needs the person even while
  // its sub-agents run.
  const waitKind = (snap, taskId, id) => {
    const kind = ((snap.waiting_kind[taskId] || {})[id]) || null;
    return (kind === 'select' || kind === 'accept') && ((snap.activity[taskId] || {})[id]) === 'done' ? kind : null;
  };
  // The live state of a session row, from the pushed terminal activity of its service (the feed snapshot that also drives the Running and Needs you
  // filters): 'running' (also a running sub-agent), 'waiting' (at a question, or finished and not seen yet: it needs the person), 'idle', or null while
  // the service's activity is not known (hidden, offline, no feed yet). TaskDrawer.jsx shows it as the row's dot and status line, with `sessionKind`
  // naming the question; a change redraws only the rows it changes (`share`).
  function sessionState(from, taskId, id) {
    const snap = snapshotOf(from);
    if (!snap) return null;
    if (waitKind(snap, taskId, id)) return 'waiting';
    if (((snap.activity[taskId] || {})[id]) === 'running' || Number((snap.subagents[taskId] || {})[id]) > 0) return 'running';
    return ((snap.activity[taskId] || {})[id]) === 'done' ? 'waiting' : 'idle';
  }
  // Whether the terminal's process runs, from the feed's `live` (an older Engine sends none: its sessions that run nothing stay grey, as before).
  const sessionOpen = (from, taskId, id) => { const snap = snapshotOf(from); return Boolean(snap && snap.live && Array.isArray(snap.live[taskId]) && snap.live[taskId].includes(String(id))); };
  // The ids of a task's live terminals, for T-Attention's session chip of a task whose sessions are not listed (left out when there is none).
  const sessionLive = (from, taskId) => { const snap = snapshotOf(from); const ids = snap && snap.live && snap.live[taskId]; return Array.isArray(ids) && ids.length ? { sessionLive: ids } : {}; };
  const sessionKind = (from, taskId, id) => { const snap = snapshotOf(from); return snap ? waitKind(snap, taskId, id) : null; };
  // Whether a restart interrupted the session and the person has not opened it or started its next turn yet: "Interrupted by a restart" under its name (`restart_marks` of the feed).
  const sessionInterrupted = (from, taskId, id) => { const snap = snapshotOf(from); return Boolean(snap && snap.restart_marks && snap.restart_marks[taskId] && snap.restart_marks[taskId][id]); };
  // The states of a task's terminals that are not idle, `{ <terminal id>: 'running' | 'waiting' | 'select' | 'accept' }` (the last two: waiting at that
  // kind of question), from the activity feed (null while none is known): T-Attention's session chip reads them for a task whose sessions are not
  // listed (a folded task; `sessionOf` in attention-model.mjs).
  function sessionStates(from, taskId) {
    const snap = snapshotOf(from);
    if (!snap) return null;
    const states = {};
    for (const id of new Set([...Object.keys(snap.activity[taskId] || {}), ...Object.keys(snap.subagents[taskId] || {})])) {
      const state = sessionState(from, taskId, id);
      if (state !== 'idle') states[id] = waitKind(snap, taskId, id) || state;
    }
    return states;
  }
  // A session row of the task list: a terminal, or a shell notebook whose second line says what its shell does ("Notebook · Running cell 3" while it is
  // shown here, from its view; "Notebook · Running" / "Notebook · Idle" from the activity feed otherwise: the feed knows only whether a cell runs).
  function sessionRow(from, item, row, current) {
    const status = sessionState(from, item.id, row.terminal_id);
    const entry = { kind: 'terminal', id: row.terminal_id, title: row.title, agent: row.agent || null, ...(row.ui === 'chat' ? { ui: 'chat' } : {}), backend: ui.backend.backendOf(row), otherDir: otherDir(row, item), current, more: true, status, waiting: sessionKind(from, item.id, row.terminal_id), interrupted: sessionInterrupted(from, item.id, row.terminal_id), ...(sessionOpen(from, item.id, row.terminal_id) ? { open: true } : {}), ...(from.status === 'offline' ? { offline: true } : {}) };
    if (row.agent !== 'notebook') return entry;
    const live = notebook && notebook.key === warmKey(from, item.id, row.terminal_id) && notebook.status ? notebook.status : null;
    const running = live ? live.running : status === 'running';
    return { ...entry, waiting: null, status: status === null && !live ? null : running ? 'running' : 'idle', line: live ? live.line : running ? 'Notebook · Running' : 'Notebook · Idle' };
  }
  // The sessions of the selected task: its terminals, each with "⋯" actions.
  function ownSessions(list) {
    return {
      label: 'Phone terminals', note: null, movable: ordersTerminals(source) && list.length > 1,
      rows: [
        ...list.map(row => sessionRow(source, task, row, row.terminal_id === terminalId)),
      ],
    };
  }
  // The sessions under an expanded task that is not selected: its terminals, as in the list of the selected task. Each has "⋯" too (see `openOtherMenu`).
  function peekSessions(from, item) {
    const label = item.title;
    const peek = peeks.get(taskRef(from, item.id));
    if (!peek || peek.status === 'loading') return { label, note: 'Loading…', rows: [] };
    if (peek.status === 'error') return { label, note: 'Could not load the sessions', rows: [] };
    const rows = [
      ...peek.terminals.map(row => sessionRow(from, item, row, false)),
    ];
    if (!rows.length) rows.push({ kind: 'open', id: 'open', title: tr('Open this task'), agent: null, current: false, more: false });
    return { label, note: null, rows, movable: ordersTerminals(from) && peek.terminals.length > 1 };
  }

  // The groups of one service in the order they are drawn, each with its tasks in list order (groups without tasks left out).
  function groupedTasks(from) {
    const ordered = [...from.groups].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    const known = new Set(ordered.map(group => group.key));
    for (const item of from.tasks) {
      if (!known.has(item.status)) { known.add(item.status); ordered.push({ key: item.status, name: item.status }); }
    }
    return ordered.map(group => ({ group, members: from.tasks.filter(item => item.status === group.key) })).filter(entry => entry.members.length);
  }

  function taskRow(from, item) {
    const ref = taskRef(from, item.id);
    const selected = isShown(from, item.id);
    // A search opens the task that has a matching session, like a tap would (what is typed in the list: `searchTasks`).
    const open = expanded.has(ref) || searchOpens(from, item, selected);
    // A tap opens or closes the list of sessions under the task. Going to a session is a tap on that session.
    const own = !selected ? [] : terminals.length || terminalsState !== 'loading' ? terminals : heldRows || [];
    const hasSessions = own.length > 0;
    // The selected task: "+" on the right of its row adds a terminal.
    const ownList = hasSessions ? ownSessions(own) : terminalsState === 'error' ? { label: item.title, note: 'Could not load the sessions', rows: [] } : null;
    const peek = peeks.get(ref);
    // An offline service's rows are dimmed; the ones only known from what this engine last read (`lastKnown`) cannot be opened or changed.
    const offline = from.status === 'offline';
    if (offline && from.lastKnown) return { id: item.id, ref, title: item.title, selected: false, expanded: false, add: false, offline, stale: true, count: null, sessions: null };
    return {
      id: item.id, ref, title: item.title, selected, expanded: open, add: true, offline, ...activeIn(from, item.id), sessionStates: sessionStates(from, item.id), ...sessionLive(from, item.id),
      count: open ? (selected ? (hasSessions ? own.length : null) : (peek && peek.status === 'ready' ? peek.terminals.length : null)) : null,
      sessions: open ? (selected ? ownList : peekSessions(from, item)) : null,
    };
  }
  // The session search of the task list (`ui.actions.searchTasks`): the lowercase text, and whether the sessions of the tasks are still being read for it.
  let searchNeedle = '';
  const matchesSearch = row => String((row && row.title) || '').toLowerCase().includes(searchNeedle);
  function searchOpens(from, item, selected) {
    if (!searchNeedle || expanded.has(taskRef(from, item.id))) return false;
    if (selected) return terminalsState === 'ready' && terminals.some(matchesSearch);
    const peek = peeks.get(taskRef(from, item.id));
    return Boolean(peek && peek.status === 'ready' && peek.terminals.some(matchesSearch));
  }
  const sectionGroups = from => groupedTasks(from).map(({ group, members }) => ({ key: group.key, name: group.name, tasks: members.map(item => taskRow(from, item)) }));

  // ── Task order: one flat list in the order every client shares (`GET` / `PUT /api/task-order`; rules in scripts/h5-shell/task-order.mjs) ──
  // The list has no section per device and no group headers (it never showed group titles): every task of the listed devices, in the shared order. A task
  // is named in it by `<instance id>:<task id>`. The tasks not in the order (new, restored) come first, each device in its own order (groups by `sort_order`,
  // then its list), the devices by name (`inOrder`); the tasks of a device without an instance id (an older Engine) come last and cannot be moved. The keys in the order
  // that match no task shown here (a hidden or offline device, a task not visible here) are kept in their places when a new order is saved.
  // An older server answers 404: then the list keeps today's order (each device after the other) and offers no sorting.
  const ORDER_URL = '/api/task-order';
  const ORDER_POLL_MS = 30000; // while the list is shown and the page visible
  // `known`: an order was read (sorting is offered only then: a save is the whole order, and one made without it would drop the keys of other devices).
  // `seq`: raised by each move, so a read that was on its way meanwhile is dropped. `deferred`: an answer that came during a drag, applied when it ends.
  const taskOrder = { supported: false, known: false, order: [], updatedAt: null, seq: 0, saving: 0, readAt: 0, pending: null, dragging: false, deferred: null };
  const sortable = () => taskOrder.supported && taskOrder.known;
  const orderKey = (from, item) => (from.instanceId ? `${from.instanceId}:${item.id}` : null);
  // Every task of the list, in list order: { from, item, key }. An offline device keeps the tasks it had, where they were.
  function orderedTasks() {
    const rows = listedSources().flatMap(from => groupedTasks(from).flatMap(entry => entry.members).map(item => ({ from, item, key: orderKey(from, item) })));
    return ui.taskOrder.arrangeTasks(rows, taskOrder.known ? taskOrder.order : null);
  }
  const shownKeys = () => orderedTasks().filter(row => row.key).map(row => row.key);
  function applyOrder(answer) {
    taskOrder.order = answer.order.filter(key => typeof key === 'string');
    taskOrder.updatedAt = answer.updated_at === undefined ? null : answer.updated_at;
    renderTasks();
  }
  // Reads the shared order: when the list is loaded or refreshed, when the page is shown again, and every ORDER_POLL_MS while the list is open. A newer one
  // is applied at once, also under an open menu (its actions look at the order when they run); during a drag it waits for the drop.
  function loadOrder() {
    if (taskOrder.pending) return taskOrder.pending;
    const seq = taskOrder.seq;
    taskOrder.readAt = Date.now();
    const pending = taskOrder.pending = (async () => {
      let answer;
      try { answer = await api('GET', ORDER_URL); }
      catch (error) {
        if (error.status === 404 && seq === taskOrder.seq && (taskOrder.supported || taskOrder.known)) { // the server went back to an older version
          Object.assign(taskOrder, { supported: false, known: false, order: [], updatedAt: null });
          renderTasks();
        }
        return; // any other failure keeps what was known
      }
      if (seq !== taskOrder.seq || taskOrder.saving || !answer || !Array.isArray(answer.order)) return; // a move made meanwhile is newer
      const first = !taskOrder.known;
      taskOrder.supported = true;
      taskOrder.known = true;
      if (!first && answer.updated_at === taskOrder.updatedAt && ui.taskOrder.sameOrder(answer.order, taskOrder.order)) return;
      if (taskOrder.dragging) { taskOrder.deferred = answer; return; }
      applyOrder(answer);
    })().finally(() => { if (taskOrder.pending === pending) taskOrder.pending = null; });
    return pending;
  }
  // A remote row can answer `instance_id: null` for about a minute after the page loads (the server fills it from the Engine's /v1/info in the background), and
  // an older Engine never has one. While a listed service has none, its rows are read again every ID_RETRY_MS for ID_RETRY_FOR_MS; its tasks are placed by
  // the fallback rule (after the others, not movable) until it is known.
  const ID_RETRY_MS = 15000;
  const ID_RETRY_FOR_MS = 180000;
  const startedAt = Date.now();
  const missingIds = () => listedSources().some(from => from !== LOCAL && !from.instanceId);
  setInterval(async () => {
    if (!listReady || document.visibilityState !== 'visible' || Date.now() - startedAt > ID_RETRY_FOR_MS || !missingIds()) return;
    const before = sources.map(from => from.instanceId).join('\n');
    await loadSources();
    if (sources.map(from => from.instanceId).join('\n') !== before) renderTasks();
  }, ID_RETRY_MS);
  const orderShown = () => listReady && document.visibilityState === 'visible' && (isWide() ? !ui.get().sidebarCollapsed : Boolean(ui.get().tasksOpen));
  setInterval(() => { if (orderShown()) void loadOrder(); }, ORDER_POLL_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && listReady) void loadOrder(); });
  // Saves the whole new order once (the keys this page does not show stay in their places; the server also keeps any key a PUT leaves out, and its answer
  // is the new truth). The list moves at once; when the save fails it moves back and says so.
  async function saveOrder(order) {
    const before = { order: taskOrder.order, updated_at: taskOrder.updatedAt };
    const seq = (taskOrder.seq += 1);
    taskOrder.order = order;
    taskOrder.saving += 1;
    renderTasks();
    try {
      const answer = await api('PUT', ORDER_URL, { order });
      if (seq === taskOrder.seq && answer && Array.isArray(answer.order)) applyOrder(answer);
    } catch (error) {
      if (seq === taskOrder.seq) applyOrder(before);
      tell(`Could not save the task order: ${error.message}`, 'error');
    } finally { taskOrder.saving -= 1; }
  }
  // Moves the task `ref` before the task `target` (or after it, with `after`). From a drop of a drag (TaskDrawer.jsx) and the task menu.
  function reorderTask(ref, target, after = false) {
    if (!sortable()) return;
    const rows = orderedTasks();
    const keyOf = wanted => { const row = rows.find(entry => taskRef(entry.from, entry.item.id) === wanted); return row ? row.key : null; };
    const key = keyOf(ref);
    const to = keyOf(target);
    if (!key || !to) return;
    const display = rows.filter(row => row.key).map(row => row.key);
    const next = ui.taskOrder.moveKey(display, key, to, after);
    if (next) void saveOrder(ui.taskOrder.mergeOrder(taskOrder.order, display, next));
  }
  // A drag in the list (TaskDrawer.jsx): while it runs, an order read meanwhile waits, so the rows do not move under the finger; it is applied before the drop.
  function endDrag() {
    taskOrder.dragging = false;
    const answer = taskOrder.deferred;
    taskOrder.deferred = null;
    if (answer) applyOrder(answer);
  }
  ui.actions.taskDragging = on => { if (on) taskOrder.dragging = true; else endDrag(); };
  ui.actions.reorderTask = (ref, target, after = false) => { endDrag(); reorderTask(ref, target, after); };

  // ── Session order: the terminals of a task in the order the person put them (a held row is dragged in TaskDrawer.jsx; "Move up" / "Move down" in its "⋯") ──
  // The server keeps the order of each task (`PUT {tasksBase}/:id/terminals/order` with the whole order; `GET …/terminals` answers in it, new terminals
  // last), so every client lists the same order on its next read; nothing is pushed. A move here shows at once (the rows slide) and saves the task's whole
  // order. A list read that started before a save settled may be older than it, so it is put in the saved order (`inSavedOrder`). A failed save moves the
  // rows back and says so. Everything that lists the selected task's terminals (the task sheet, the next running or pending session) reads `terminals` in
  // its order; nothing sorts it.
  // The rows in the order of `ids` (terminal ids); rows that `ids` does not name keep their order after them.
  function arrangeRows(rows, ids) {
    const place = new Map(ids.map((id, index) => [id, index]));
    const at = row => (place.has(row.terminal_id) ? place.get(row.terminal_id) : Infinity);
    return rows.map((row, index) => ({ row, index })).sort((a, b) => at(a.row) - at(b.row) || a.index - b.index).map(entry => entry.row);
  }
  const sameRows = (a, b) => a.length === b.length && a.every((row, index) => row === b[index]);
  // A terminal row that names an agent this page no longer has (an older engine's 'opencode', or any unknown value) is a plain terminal here: its `agent` is dropped.
  const KNOWN_AGENTS = new Set(['claude', 'notebook']);
  const knownAgents = rows => {
    if (Array.isArray(rows)) for (const row of rows) if (row && row.agent && !KNOWN_AGENTS.has(row.agent)) row.agent = null;
    return rows;
  };
  function inSavedOrder(ref, rows, asked) {
    rows = knownAgents(rows);
    const saved = sessionOrder.saves.get(ref);
    if (!saved || !Array.isArray(rows) || (saved.end !== null && asked >= saved.end)) return rows;
    return arrangeRows(rows, saved.order);
  }
  // The terminals listed under a task: `terminals` for the selected one, its peek for another (null while they are not read).
  function sessionRows(from, item) {
    if (isShown(from, item.id)) return terminalsState === 'ready' ? terminals : null;
    const peek = peeks.get(taskRef(from, item.id));
    return peek && peek.status === 'ready' ? peek.terminals : null;
  }
  function putSessionRows(from, item, rows) {
    if (isShown(from, item.id)) terminals = rows;
    else { const peek = peeks.get(taskRef(from, item.id)); if (peek) peek.terminals = rows; }
  }
  // Puts the sessions of the task `ref` in the order `ids` and saves it. False when nothing changed.
  function reorderSessions(ref, ids) {
    const hit = resolveRef(ref);
    if (!hit || !ordersTerminals(hit.from)) return false;
    const { from, item } = hit;
    const rows = sessionRows(from, item);
    if (!rows) return false;
    const next = arrangeRows(rows, ids);
    if (sameRows(next, rows)) return false;
    putSessionRows(from, item, next);
    renderTasks();
    void saveSessionOrder(from, item, next.map(row => row.terminal_id), rows.map(row => row.terminal_id));
    return true;
  }
  async function saveSessionOrder(from, item, order, before) {
    const ref = taskRef(from, item.id);
    const mine = { order, end: null };
    sessionOrder.clock += 1;
    sessionOrder.saves.set(ref, mine);
    try {
      const answer = await api('PUT', `${from.tasksBase}/${item.id}/terminals/order`, { order });
      if (sessionOrder.saves.get(ref) !== mine) return; // a newer move is on its way
      if (answer && Array.isArray(answer.order)) mine.order = answer.order.filter(id => typeof id === 'string');
      mine.end = (sessionOrder.clock += 1);
      const rows = sessionRows(from, item);
      const next = rows && arrangeRows(rows, mine.order);
      if (next && !sameRows(next, rows)) { putSessionRows(from, item, next); renderTasks(); }
    } catch (error) {
      if (error.message === 'TERMINAL_ORDER_UNSUPPORTED' && Array.isArray(from.capabilities)) from.capabilities = from.capabilities.filter(name => name !== 'terminals:order');
      if (sessionOrder.saves.get(ref) === mine) {
        sessionOrder.saves.delete(ref);
        const rows = sessionRows(from, item);
        if (rows) putSessionRows(from, item, arrangeRows(rows, before));
      }
      renderTasks();
      tell(`Could not save the session order: ${error.message}`, 'error');
    }
  }
  // The live region of the task list (TaskDrawer.jsx) says where a session went.
  const sayOrder = text => { const node = document.getElementById('h5-task-order-live'); if (node) node.textContent = text; };
  // "Move up" / "Move down" behind "More" in the "⋯" of a session row of the task list (`openTerminalMenu`, `openOtherMenu`): each only where the row can go that way.
  function sessionSteps(from, item, id) {
    const rows = ordersTerminals(from) ? sessionRows(from, item) : null;
    const at = rows ? rows.findIndex(row => row.terminal_id === id) : -1;
    if (at < 0 || rows.length < 2) return [];
    const move = by => {
      closeTerminalMenu();
      const ids = (sessionRows(from, item) || []).map(row => row.terminal_id);
      const index = ids.indexOf(id);
      const to = index + by;
      if (index < 0 || to < 0 || to >= ids.length) return;
      ids.splice(index, 1);
      ids.splice(to, 0, id);
      if (reorderSessions(taskRef(from, item.id), ids)) sayOrder(tr(`Moved to position ${to + 1} of ${ids.length}`));
    };
    return [...(at > 0 ? [['Move up', () => move(-1)]] : []), ...(at < rows.length - 1 ? [['Move down', () => move(1)]] : [])];
  }
  // A drag of a session row (TaskDrawer.jsx): while it runs the list is not drawn again (a terminal list read meanwhile is kept and shown at the drop), so
  // the rows do not move under the finger. The drop puts the task's sessions in the order shown.
  ui.actions.sessionDragging = on => {
    sessionOrder.dragging = Boolean(on);
    if (!on && sessionOrder.later) { sessionOrder.later = false; renderTasks(); }
  };
  ui.actions.reorderSessions = (ref, ids) => {
    const later = sessionOrder.later;
    Object.assign(sessionOrder, { dragging: false, later: false });
    if (!reorderSessions(ref, ids) && later) renderTasks(); // one drawing for the drop and what came meanwhile
  };
  // The engine tag at the left edge of a task row (TaskDrawer.jsx draws it): shown whenever the order can be changed (it is the drag grip) or more than
  // one device is listed. Only an older server (no sorting) with this machine alone has no tags.
  const deviceTag = from => ({ key: from.key, local: from === LOCAL, label: from.label, name: from.name || '', instanceId: from.instanceId, offline: from.status === 'offline' });

  function renderTasks() {
    preloadChatCode();
    persistExpanded();
    readOpenLists();
    if (sessionOrder.dragging) { sessionOrder.later = true; return; } // a session row is being dragged: the list is drawn again at the drop
    publishTaskLinks();
    showArchived(); // first: the entry is there with an empty list too, and `readInfo` of an expanded list may just have changed what the Engine can do
    if (!listReady) { note('Loading…'); return; }
    const listed = listedSources();
    if (listed.length === 1 && listed[0] === LOCAL) { // this machine alone: it says so when the list is empty
      const message = LOCAL.status === 'new' ? 'Loading…'
        : LOCAL.status === 'offline' ? `Could not load tasks: ${LOCAL.failure}`
          : LOCAL.tasks.length ? null : 'No tasks yet. Create one above';
      if (message) { note(message); return; }
    }
    const canSort = sortable();
    const tagged = listed.length > 1 || canSort;
    const tasks = orderedTasks().map(({ from, item, key }) => ({
      ...taskRow(from, item), source: from.key, movable: canSort && Boolean(key), device: tagged ? deviceTag(from) : null, unplaced: canSort && !key,
    }));
    if (!tasks.length) {
      note(listed.some(from => from.status === 'new') ? 'Loading…' : listed.includes(LOCAL) && LOCAL.status === 'offline' ? `Could not load tasks: ${LOCAL.failure}` : 'No tasks yet. Create one above');
      return;
    }
    // `groups`: this machine's tasks by group, for T-Attention's way back. `offline`: the names of the listed services that are offline and still have
    // rows in the list (one info line each above the list).
    const offline = listed.filter(from => from !== LOCAL && from.status === 'offline' && from.tasks.length).map(sourceName);
    setTaskList({ note: null, groups: listed.includes(LOCAL) ? sectionGroups(LOCAL) : [], tasks, sortable: canSort, offline });
  }

  // Keep the screen on while a task is open, so the phone does not sleep in the middle of a session and drop the connection.
  // The browser lets go of the lock whenever the page is hidden, so it is asked for again when the page comes back. Browsers without the API just sleep.
  let wakeLock = null;
  async function syncWakeLock() {
    const wanted = !pointerMode() && Boolean(task) && document.visibilityState === 'visible'; // touch only: a computer manages its own screen sleep
    if (!wanted) {
      if (wakeLock) { const lock = wakeLock; wakeLock = null; try { await lock.release(); } catch { /* already released */ } }
      return;
    }
    if (wakeLock || !navigator.wakeLock) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      if (!task || document.visibilityState !== 'visible') void syncWakeLock(); // the page moved on while the request was pending
    } catch { /* refused (low battery, power saver): not worth telling the person */ }
  }

  // from, item: the task and its service (`item` null: no task is shown). target: where to go in the task, { terminal: id }; without one, the task opens on its terminal. stay: the task sheet of a phone stays open (the "+" of a task that was not selected opens the New session
  // dialog over the sheet). remember: false for a fallback at page load, so the service that was remembered is tried again on the next one.
  function selectTask(from, item, target = null, { stay = false, remember = true } = {}) {
    const next = item ? from : LOCAL;
    const leftFrom = source;
    const left = task && !(item && isShown(next, item.id)) && expanded.has(taskRef(leftFrom, task.id)) ? task : null;
    // The task being left is listed from `peeks` from now on, and nothing else would read it until the next `openTasks`: it keeps what is known at once and is read again.
    if (left && terminalsState === 'ready') peeks.set(taskRef(leftFrom, left.id), { source: leftFrom, taskId: left.id, status: 'ready', terminals: [...terminals], at: terminalsAt, seq: (peekSeq += 1) });
    if (!item && leftFrom !== next) store.set(`task:${leftFrom.key}`, null);
    source = next;
    task = item;
    if (left) void loadPeek(leftFrom, left);
    void syncWakeLock();
    const ref = item ? taskRef(next, item.id) : null;
    // What is already listed under its row (a task that was expanded, or selected before) is carried over to `terminals`, so its sessions and count stay on screen.
    const peek = item ? peeks.get(ref) : null;
    const known = peek && peek.status === 'ready' ? peek.terminals : null;
    const knownAt = peek && known === peek.terminals ? peek.at || 0 : 0; // when the carried list was read
    if (item) { peeks.delete(ref); expanded.add(ref); } // the other open lists stay open
    // The New session dialog acts on the selected task, so it cannot stay open for another one (the "+" of a task lands here too, and then opens its own).
    const menu = ui.get().menu;
    if (menu && menu.naming && !(item && menu.task === ref)) closeTerminalMenu();
    wantedTerminal = target && target.terminal ? target.terminal : null;
    store.set(`task:${next.key}`, item ? item.id : null);
    if (remember) store.set('source', next === LOCAL ? null : next.key);
    ui.set({ taskName: item ? item.title : '' });
    publishSources();
    syncFeeds(); // the service of the shown task comes first for a live stream
    syncFiles();
    if (!stay) closeTasks();
    terminalsLoaded = loadTerminals(known, knownAt);
  }

  // Opens or closes the list of sessions under a task, without going anywhere.
  function toggleTask(from, item) {
    if (from.status === 'offline' && from.lastKnown) return; // only known from what this engine last read: nothing to open until it is back
    const ref = taskRef(from, item.id);
    if (expanded.has(ref)) { expanded.delete(ref); peeks.delete(ref); closeListMenu(ref); renderTasks(); return; }
    expanded.add(ref);
    if (!isShown(from, item.id)) void loadPeek(from, item);
    else retryTerminals();
    renderTasks();
  }
  // The text of the session search (TaskDrawer.jsx): a match inside a task that is closed opens it, so the sessions of every task are read, the way an opened task's
  // list is (`loadPeek`, the same request), and dropped again when the search ends. Offline tasks known only from the last read have none.
  ui.actions.searchTasks = text => {
    const needle = String(text || '').trim().toLowerCase();
    if (needle === searchNeedle) return;
    searchNeedle = needle;
    const reading = [];
    if (needle) {
      for (const from of listedSources()) {
        if (from.status === 'offline' && from.lastKnown) continue;
        for (const item of from.tasks) if (!isShown(from, item.id) && !peeks.has(taskRef(from, item.id))) reading.push(loadPeek(from, item));
      }
    } else for (const ref of [...peeks.keys()]) if (!expanded.has(ref)) peeks.delete(ref);
    if (ui.get().searchBusy !== Boolean(reading.length)) ui.set({ searchBusy: Boolean(reading.length) });
    if (reading.length) void Promise.all(reading).finally(() => { if (needle === searchNeedle && ui.get().searchBusy) ui.set({ searchBusy: false }); });
    renderTasks();
  };
  // "Expand all" / "Collapse all" in the header of the task list: every service in the list.
  function setAllExpanded(open) {
    expanded.clear();
    peeks.clear();
    if (!open) closeListMenu();
    if (open) for (const from of listedSources()) for (const item of from.tasks) { expanded.add(taskRef(from, item.id)); if (!isShown(from, item.id)) void loadPeek(from, item); }
    renderTasks();
  }
  // The lists the person opened are a list choice of the shared page state (`h5-tasks-expanded`, "List choices" in docs/design/shared-page-state.md): the same on every
  // device and after a reload. `persistExpanded` writes the set when it changed (called by `renderTasks`); `followExpanded` takes what the state says, the first time,
  // the shown task's list (opened by `selectTask`) is kept besides, and a change made elsewhere afterwards is taken as it is.
  const EXPANDED_KEY = 'h5-tasks-expanded';
  const sharesExpanded = Boolean(PageState);
  let expandedSig = null; // what the state and this page agree on; null until the first read
  let expandedAnswered = false; // the server's state was read (not only this browser's copy of it) and taken
  const signatureOf = refs => JSON.stringify([...refs].sort());
  function persistExpanded() {
    if (!sharesExpanded || expandedSig === null) return;
    const sig = signatureOf(expanded);
    if (sig === expandedSig) return;
    expandedSig = sig;
    try { PageState.store.setItem(EXPANDED_KEY, JSON.stringify([...expanded])); } catch { /* not remembered */ }
  }
  function followExpanded() {
    if (!sharesExpanded || (expandedSig === null && !LOCAL.instanceId)) return; // the state names this machine's tasks by its instance id
    let text = null;
    try { text = PageState.store.getItem(EXPANDED_KEY); } catch { text = null; }
    let list = null;
    try { list = text === null ? null : JSON.parse(text); } catch { list = null; }
    const union = !expandedAnswered; // until the server's state is taken, what is open here (the shown task's list at start) stays besides it
    if (PageState.answered && PageState.answered()) expandedAnswered = true;
    if (!Array.isArray(list)) { if (expandedSig === null) expandedSig = signatureOf(expanded); return; } // nothing kept yet: what is open now is the start
    const next = new Set(list.map(String));
    for (const ref of expanded) { // a device without an instance id is not in the state: its lists stay as they are here
      const key = ref.slice(0, ref.lastIndexOf('|'));
      const from = key === 'local' ? LOCAL : sources.find(item => item.key === key);
      if (union || !from || !from.instanceId) next.add(ref);
    }
    const sig = signatureOf(next);
    if (sig === signatureOf(expanded) && expandedSig !== null) { expandedSig = sig; return; }
    expandedSig = union ? signatureOf(expanded) : sig; // `persistExpanded` then sends what this page added
    const closed = [...expanded].filter(ref => !next.has(ref));
    expanded.clear();
    for (const ref of next) expanded.add(ref);
    for (const ref of closed) { peeks.delete(ref); closeListMenu(ref); }
    renderTasks();
  }
  // The lists of the open tasks that are not read yet (a task of the state that this page learned about after the state, or a list that came from another device).
  function readOpenLists() {
    for (const ref of expanded) {
      if (peeks.has(ref)) continue;
      const hit = resolveRef(ref);
      if (hit && !isShown(hit.from, hit.item.id) && !(hit.from.status === 'offline' && hit.from.lastKnown)) void loadPeek(hit.from, hit.item);
    }
  }
  if (sharesExpanded) PageState.subscribe(what => { if (!what || what.includes(EXPANDED_KEY) || what.includes('sources')) followExpanded(); });
  // The terminals of a task that is not the selected one, read when its list is opened. `from` is the service of the row.
  async function loadPeek(from, item) {
    const ref = taskRef(from, item.id);
    const mine = { source: from, taskId: item.id, status: 'loading', terminals: [], at: 0, seq: (peekSeq += 1) };
    const before = peeks.get(ref);
    if (!before) peeks.set(ref, mine); // a list that is already shown stays until the new one is read
    const noAnswer = setTimeout(() => {
      if (peeks.get(ref) !== mine || mine.status !== 'loading') return;
      mine.status = 'error';
      renderTasks();
    }, PEEK_WAIT_MS);
    await actionsDone(from, item.id);
    const asked = sessionOrder.clock;
    const askedAt = Date.now();
    const [rows] = await Promise.all([
      api('GET', `${from.tasksBase}/${item.id}/terminals`).catch(error => { if (error.status === 404) void recheckSource(from); return null; }),
      // What the Engine can do decides the actions of these rows (`controlsTerminals`). An Engine that does not answer must not hold the list back.
      from.key === 'local' ? null : Promise.race([readInfo(from).catch(() => null), new Promise(resolve => setTimeout(resolve, PEEK_WAIT_MS))]),
    ]);
    clearTimeout(noAnswer);
    if ((!expanded.has(ref) && !searchNeedle) || isShown(from, item.id) || (peeks.get(ref) && peeks.get(ref).seq > mine.seq)) return; // the selected task is listed from `terminals`
    peeks.set(ref, mine);
    mine.status = Array.isArray(rows) ? 'ready' : 'error';
    mine.terminals = Array.isArray(rows) ? inSavedOrder(ref, rows, asked) : [];
    mine.at = Array.isArray(rows) ? askedAt : 0;
    renderTasks();
  }
  // A wide screen (a computer, a landscape tablet) shows the task list as a permanent sidebar next to the terminal: it is never closed,
  // the page behind it stays usable, and a phone-sized screen keeps the sheet that slides over the page.
  const wideQuery = (ui.media && ui.media.wideQuery) || window.matchMedia('(min-width: 900px)'); // the same query object as the shell's
  const isWide = () => wideQuery.matches;
  function openTasks() {
    const wide = isWide();
    if (task) expanded.add(taskRef(source, task.id)); // the sheet opens with the sessions of the task that is shown; the lists the person opened stay open
    retryTerminals();
    for (const from of listedSources()) for (const item of from.tasks) if (expanded.has(taskRef(from, item.id)) && !isShown(from, item.id)) void loadPeek(from, item); // read again: they may have changed
    ui.set({ tasksOpen: true, wide });
    renderTasks();
    void loadTasks();
    void loadHidden(); // set on another device too
    void loadLinks();
    void refreshTerminals();
    clearInterval(namesTimer);
    namesTimer = setInterval(() => void refreshTerminals(), 8000);
  }
  // Claude terminals are named after their session, which can change inside the agent (rename, first prompt): refresh while the list is open.
  let namesTimer = null;
  async function refreshTerminals() {
    const current = task;
    const from = source;
    if (!current || !terminals.some(row => row.agent)) return;
    let rows;
    try { rows = knownAgents(await api('GET', `${from.tasksBase}/${current.id}/terminals`)); } catch { return; }
    if (current !== task || !Array.isArray(rows)) return;
    const fresh = new Map(rows.map(row => [row.terminal_id, row]));
    let changed = false;
    let flipped = false; // the session shown runs the other way now (switched elsewhere): its view follows
    for (const row of terminals) {
      const next = fresh.get(row.terminal_id);
      if (next && (next.title !== row.title || next.agent !== row.agent || (next.backend || null) !== (row.backend || null) || (next.ui || null) !== (row.ui || null))) {
        if ((next.ui || null) !== (row.ui || null) && row.terminal_id === terminalId && !viewer.switching(warmKey(from, current.id, row.terminal_id))) flipped = true;
        row.title = next.title; row.agent = next.agent; changed = true;
        if (next.backend) row.backend = next.backend; else delete row.backend; // a switch made on another device or engine: the tag follows
        if (next.ui) row.ui = next.ui; else delete row.ui;
      }
    }
    if (flipped) { disconnect(); connect(); }
    if (changed) renderTabs();
    else viewer.sync(); // an arrival that waited for this read (the page came to the foreground)
  }
  function closeTasks() {
    if (isWide()) return; // the sidebar stays
    // The rename field and the popup of a row are drawn inside the sheet or point into it: they go with it. The New session dialog lies over the page and stays.
    const menu = ui.get().menu;
    if (menu && (menu.rename || menu.anchor)) closeTerminalMenu();
    clearInterval(namesTimer);
    ui.set({ tasksOpen: false });
  }
  // Crossing the breakpoint (a window resized, a tablet rotated) turns the sheet into the sidebar or back into a sheet that is closed.
  function syncLayout() {
    ui.set({ wide: isWide() });
    if (isWide()) openTasks();
    else if (ui.get().tasksOpen) closeTasks();
    fitViewport();
    if (mindmap) fitMindmapView();
    if (notebook) fitNotebookView();
  }
  wideQuery.addEventListener('change', syncLayout);

  // The task name in the header (and Cmd/Ctrl+K): on a wide screen with the sidebar folded away, it brings the sidebar back first.
  ui.actions.openTasks = () => {
    if (isWide() && ui.get().sidebarCollapsed && ui.actions.toggleSidebar) ui.actions.toggleSidebar();
    openTasks();
  };
  ui.actions.expandAll = () => setAllExpanded(true);
  ui.actions.collapseAll = () => setAllExpanded(false);
  ui.actions.closeTasks = closeTasks;
  // On a phone the drawer lies over every destination's page ("The rail on a phone" in docs/design/page-navigation.md). A page that opens while the drawer
  // is open (a link, a notice's tap, the command bar, the start of the page) would be hidden under it: the drawer closes. The menu button and the edge
  // swipe open the drawer over a page that is shown already, which changes no page and is left alone.
  const pageKey = state => (state.settingsOpen ? 'settings' : state.attention && state.attention.open ? 'attention' : state.app ? `app:${state.app.id}` : '');
  let shownPage = pageKey(ui.get());
  ui.subscribe(() => {
    const state = ui.get();
    const next = pageKey(state);
    if (next === shownPage) return;
    shownPage = next;
    if (next && state.tasksOpen && !isWide()) closeTasks();
  });
  // Force refresh: forget what the browser kept for this site (Cache Storage) and load the page again from the network, so a phone that holds an old
  // copy of the scripts gets the new ones. The login, the settings and the open task are kept (they are in the cookie and localStorage).
  ui.actions.refresh = async () => {
    try {
      if (window.caches) for (const name of await caches.keys()) await caches.delete(name);
      if (navigator.serviceWorker) for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.update().catch(() => {});
    } catch { /* reload anyway */ }
    location.reload();
  };
  // The settings themselves are the shell's (scripts/h5-shell/Settings.jsx). `group` (optional) opens one group of the sheet and shows one part of it:
  // a group id (connection, translation, ...), a part id (remote, shared-rules, ...) or a group id from before the sheet was tidied up (engines, translate,
  // access, ...); see scripts/h5-shell/settings-target.mjs. Without it the sheet opens with every group folded.
  // Inside the Android or iPhone app (its `tagentApp` message handler) the page's own Settings button opens the app's native settings instead: their first
  // level lists the app's own items and "Service settings", which opens this sheet (openServiceSettings; "The settings tree" in docs/design/android-app-settings.md).
  // A call with a group or part (a link into one setting) still opens the sheet there. Only an app that has those settings says so in its user agent
  // (`T-AgentSettings/1`): an older build of an app keeps the page's sheet behind the button, since its own sheet has no way to the page's settings.
  let settingsSeq = 0;
  const showSettings = group => ui.set({ settingsOpen: true, settingsTarget: typeof group === 'string' && group ? { id: group, seq: ++settingsSeq } : null });
  const appHasSettings = () => /(^|\s)T-AgentSettings\/\d+/.test(String((window.navigator && window.navigator.userAgent) || ''));
  const appSettingsHandler = () => (appHasSettings() && typeof OpenLink !== 'undefined' ? OpenLink.appHandler(window, 'tagentApp') : null);
  ui.actions.openSettings = group => {
    const app = typeof group === 'string' && group ? null : appSettingsHandler();
    if (app) {
      try { app.postMessage('settings'); return; } catch { /* the app is gone: the page's own sheet */ }
    }
    showSettings(group);
  };
  ui.actions.settingsInApp = () => Boolean(appSettingsHandler());
  // The Android-only apps (T-Music, VPN, Skip ads, Floating ball: native screens of the Android app; All apps, search and Manage apps list them inside the app, scripts/h5-shell/android-apps.mjs):
  // a tap posts `openApp:<registry id>` to the `tagentApp` listener and the app opens the screen. Only an app that says so in its user agent (`T-AgentApps/1`) knows the message; an older
  // build of the app gets `settings` instead (App settings lists the same four), and a page outside the app opens the page's own Settings ("Built in step 10" in docs/design/apps-built-steps-6-11.md).
  const appHasApps = () => /(^|\s)T-AgentApps\/\d+/.test(String((window.navigator && window.navigator.userAgent) || ''));
  ui.actions.openNativeApp = id => {
    const app = typeof OpenLink !== 'undefined' ? OpenLink.appHandler(window, 'tagentApp') : null;
    if (app && appHasApps() && typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(id)) {
      try { app.postMessage(`openApp:${id}`); return; } catch { /* the app is gone: App settings or the page's own sheet */ }
    }
    ui.actions.openSettings();
  };
  // The page's own Settings sheet, as it is: the app's "Service settings" (the apps run this in the page; ?settings=service does the same).
  ui.actions.openServiceSettings = () => showSettings(null);
  // While a settings card has edits that are not saved, "Discard changes?" is asked first (unsaved-cards.mjs through `ui.settingsLeave`); nothing is asked, and nothing waits, otherwise.
  // `{ confirmed: true }`: the Settings page asked already (its close button and Escape).
  ui.actions.closeSettings = options => {
    const close = () => ui.set({ settingsOpen: false, settingsTarget: null });
    const leave = options && options.confirmed === true ? true : ui.settingsLeave ? ui.settingsLeave() : true;
    if (leave === true) close(); else void leave.then(ok => { if (ok) close(); });
  };
  // The one open app (`state.app = { id, target }`, store.mjs `openApp` / `closeApp`; "Built in step 2" in docs/design/apps-built-steps-1-5.md): Learn, Prototypes, Mail and the
  // mind maps. Opening one closes the one that is open, through its own close action.
  const openApp = (id, target) => ui.openApp(id, target);
  const closeApp = id => ui.closeApp(id);
  // The Learn page (scripts/h5-shell/Learn.jsx, a destination of the rail; "The Learn page" in docs/design/learn-english-page.md).
  // `view` 'chat' opens it on the English coach (the link /h5?learn=coach of the coach's reminder; "Which chat opens" in docs/design/learn-english-coach-page.md).
  let learnSeq = 0;
  const LEARN_VIEWS = /^(?:chat|coach|mistakes|reports|progress|material|settings|settings-study|how|review|practice|spell|dictation|fill|say|listen)$/;
  // `view`: a Learn view to open with it (learn-coach.mjs `screenView`: chat, coach, mistakes, reports, progress, material, settings, how, review,
  // practice, spell, dictation, fill, say; and listen, the Listen player of Learn.jsx); Learn opens it once and clears the target of `state.app`.
  // While the shared switch "English learning" is off (`learnEnabled`, "English learning switch" in docs/design/learn-english-page.md) Learn does not open, from a link, the
  // Listen bar or anywhere else: the page stays on what it shows (Sessions).
  ui.actions.openLearn = view => {
    if (ui.get().learnEnabled === false) return;
    openApp('learn', typeof view === 'string' && LEARN_VIEWS.test(view) ? { view, seq: ++learnSeq } : null);
  };
  ui.actions.closeLearn = () => closeApp('learn');
  // The Prototypes page (scripts/h5-shell/Prototypes.jsx, a destination of the rail; "The page" in docs/design/prototypes.md).
  // `target`: { id, screen? } opens that prototype in the viewer (the link /h5?proto=<id>&screen=<id>); Prototypes opens it once and clears the target of `state.app`.
  // Opening it closes the app that is open (the Learn page lies in the same place).
  let protoSeq = 0;
  ui.actions.openPrototypes = target => {
    const id = target && typeof target === 'object' && /^pr-[a-z0-9]{10}$/.test(target.id) ? target.id : '';
    const screen = id && typeof target.screen === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(target.screen) ? target.screen : '';
    openApp('protos', id ? { id, screen, link: target.link === true, seq: ++protoSeq } : null); // `link`: tapped over a terminal, so Back returns to it
  };
  // The inbox of the Mail plugin (scripts/h5-shell/Mail.jsx; "The inbox page" in docs/design/mail.md): a dialog, not a destination of the rail. `target`: { id }
  // opens that message (the link /h5?mail=<message id>); Mail clears the target of `state.app`.
  let mailSeq = 0;
  ui.actions.openMail = target => {
    const id = target && typeof target === 'object' && /^ma-[a-z0-9]{8}\.[A-Za-z0-9_-]+\.\d+\.\d+$/.test(target.id) ? target.id : '';
    openApp('mail', id ? { id, seq: ++mailSeq } : null);
  };
  ui.actions.closeMail = () => closeApp('mail');
  // The Usage time and Memories apps (scripts/h5-shell/UsageTimeApp.jsx, MemoriesApp.jsx; "Built in step 9" in docs/design/apps-built-steps-6-11.md): the Time view and the Memories view, dialogs over
  // the page with no target. They open from All apps, the search and command bar and a pin; recording of time goes on when an app is off.
  ui.actions.openUsageTime = () => openApp('usage-time');
  ui.actions.closeUsageTime = () => closeApp('usage-time');
  ui.actions.openMemories = () => openApp('memories');
  ui.actions.closeMemories = () => closeApp('memories');
  // The Engine proxy app (scripts/h5-shell/EngineProxyApp.jsx): the switch of the proxy of the engine the page is open on, a dialog over the page with no target.
  ui.actions.openEngineProxy = () => openApp('engine-proxy');
  ui.actions.closeEngineProxy = () => closeApp('engine-proxy');
  // The Private network app (scripts/h5-shell/MeshApp.jsx): the same, a dialog over the page with no target.
  ui.actions.openMesh = () => openApp('mesh');
  ui.actions.closeMesh = () => closeApp('mesh');
  // The Shared clipboard app (scripts/h5-shell/ClipboardApp.jsx): the same, a dialog over the page with no target.
  ui.actions.openClipboard = () => openApp('clipboard');
  ui.actions.closeClipboard = () => closeApp('clipboard');
  // The News app (scripts/h5-shell/NewsApp.jsx): the same, a dialog over the page with no target.
  ui.actions.openNews = () => openApp('news');
  ui.actions.closeNews = () => closeApp('news');
  // The Editor app (scripts/h5-shell/EditorApp.jsx): the files of the shown session's folder. `target`: { path, line, column } opens a file (the viewer's Edit button).
  let editorSeq = 0;
  ui.actions.openEditor = target => { syncEditor(); openApp('editor', target && target.path ? { ...target, seq: ++editorSeq } : null); };
  ui.actions.closeEditor = () => closeApp('editor');
  ui.actions.closePrototypes = () => { closeApp('protos'); if (!(ui.get().app && ui.get().app.id === 'protos')) ui.set({ protoViewer: false }); };
  // The open viewer closes itself (Prototypes.jsx replaces this while it is mounted: its state is the component's); the back layer of entry.jsx calls it.
  ui.actions.closePrototypeViewer = () => ui.set({ protoViewer: false });
  // The switch is one choice for every device and engine (GET /api/learn/enabled, written by Settings → Plugin market → English learning). It is read at start, when the tab becomes
  // visible or gets the focus (at most every 3 s) and every 60 s while visible, so a change made on another device shows without a reload. A failed read keeps what was known
  // (an older server without the route: on). Turned off, the Learn page closes and its destination goes from the rail.
  const LEARN_ENABLED_POLL_MS = 60000;
  const LEARN_ENABLED_GAP_MS = 3000;
  let learnEnabledAt = 0;
  ui.actions.setLearnEnabled = enabled => {
    const on = enabled !== false;
    if (ui.get().learnEnabled === on) return;
    ui.set(state => (on ? { learnEnabled: true } : { learnEnabled: false, ...(state.app && state.app.id === 'learn' ? { app: null } : {}) }));
  };
  async function loadLearnEnabled() {
    learnEnabledAt = Date.now();
    try {
      const answer = await api('GET', '/api/learn/enabled');
      if (answer && typeof answer.enabled === 'boolean') ui.actions.setLearnEnabled(answer.enabled);
    } catch { /* keeps what was known */ }
  }
  ui.actions.loadLearnEnabled = loadLearnEnabled;
  const learnEnabledFirst = loadLearnEnabled();
  const learnEnabledLater = () => { if (document.visibilityState === 'visible' && Date.now() - learnEnabledAt >= LEARN_ENABLED_GAP_MS) void loadLearnEnabled(); };
  setInterval(() => { if (document.visibilityState === 'visible') void loadLearnEnabled(); }, LEARN_ENABLED_POLL_MS);
  document.addEventListener('visibilitychange', learnEnabledLater);
  window.addEventListener('focus', learnEnabledLater);
  ui.actions.toggleTask = ref => { const hit = resolveRef(ref); if (hit) toggleTask(hit.from, hit.item); };
  // A tap on a session row: on the selected task it goes to the terminal; on another task it selects that task and shows the session.
  // A session asked for from somewhere else shows: T-Attention's panel of a wide screen covers the terminal, so it goes.
  // On a phone the session is on the Sessions page: the page that is open over it (Settings, T-Attention, an app; the drawer's list is over every one) goes away first.
  const uncoverTerminal = () => {
    if (!isWide()) { if (ui.actions.showSessions) ui.actions.showSessions(); return; }
    if (ui.get().attention && ui.get().attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  };
  ui.actions.openRow = (ref, row) => {
    const hit = resolveRef(ref);
    if (!hit) return;
    uncoverTerminal();
    const { from, item } = hit;
    if (isShown(from, item.id)) {
      if (row.kind === 'terminal') {
        closeTasks();
        // Tapping the current terminal reconnects one that was disconnected.
        if (row.id === terminalId && session && (session.ws || session.timer)) return;
        const entry = terminals.find(candidate => candidate.terminal_id === row.id);
        if (entry) switchTerminal(entry);
        else if (terminalsState === 'loading') wantedTerminal = row.id; // a row kept during a re-read: shown when the answer is here
      }
      return;
    }
    if (row.kind === 'terminal') selectTask(from, item, { terminal: row.id });
    else selectTask(from, item);
  };
  // ── Recent sessions: the session switcher (`#h5-cycle`, Switcher.jsx; "Session switcher" in docs/design/session-switcher.md) ──
  // The terminal sessions this page showed, most recently shown first (scripts/h5-shell/recent-sessions.mjs, through `ui.recent`), noted whenever the
  // shown terminal changes by any path (`noteShown`, from `renderSessionName`) and kept in the shared page state, the same on every device and engine. `state.recent` is the list without the
  // sessions that are gone (their task left the list, or the terminal is not among the task's known terminals).
  let switcherSeq = 0;
  // The sessions of the tasks whose list this page holds, with when that list was asked: { '<source key>|<task id>': { ids, at } }.
  function knownTerminals() {
    const out = {};
    if (task && terminalsState === 'ready') out[taskRef(source, task.id)] = { ids: terminals.map(row => String(row.terminal_id)), at: terminalsAt };
    for (const [ref, peek] of peeks) if (peek.status === 'ready') out[ref] = { ids: peek.terminals.map(row => String(row.terminal_id)), at: peek.at || 0 };
    return out;
  }
  // A session is gone only by a list read after it was known ("A session is gone only by a list read after it was known" in docs/design/shared-page-state.md).
  // The lists this page holds (the sessions of the shown task and of the open lists, the tasks of each service) are as old as their last read: a session or a task
  // made on another device since then is not in them. So each entry keeps the moment this page first had it (`recentSeen`, this page's clock), a list counts
  // against an entry only when it was asked after that moment, and a list that cannot say is read again (`recheckRecent`, one read per list in RECHECK_MS).
  const recentSeen = new Map(); // this page's key of an entry -> when this page first had it
  const recentChecks = new Map(); // a task ref or a source key -> when its list was last read again for an entry
  const RECHECK_MS = 10000;
  let recheckLater = null;
  function recheckRecent(name, read) {
    const now = Date.now();
    const wait = RECHECK_MS - (now - (recentChecks.get(name) || 0));
    // Read a moment ago: looked at again when that time is over (a second new session of the same task, noted right after the first).
    if (wait > 0) { if (!recheckLater) recheckLater = setTimeout(() => { recheckLater = null; publishRecent(true); }, wait + 50); return; }
    recentChecks.set(name, now);
    void Promise.resolve().then(read).catch(() => { /* the list stays as it is; the entry is not judged */ }).then(() => publishRecent(true));
  }
  const sharedEntry = entry => (PageState ? PageState.toShared(entry, pageSources()) : null);
  // `listChanged`: called because the task list was drawn again, so it matches what the devices answered (only then is anything forgotten).
  function publishRecent(listChanged = false) {
    if (PageState) recentList = PageState.recentForPage(PageState.recent(), pageSources());
    const have = new Set(recentList.map(ui.recent.key));
    for (const key of [...recentSeen.keys()]) if (!have.has(key)) recentSeen.delete(key);
    for (const key of have) if (!recentSeen.has(key)) recentSeen.set(key, Date.now());
    const seenAt = entry => recentSeen.get(ui.recent.key(entry)) || 0;
    const list = ui.get().taskList;
    const ready = Boolean(listReady && list && Array.isArray(list.tasks));
    const known = knownTerminals();
    const ids = Object.fromEntries(Object.entries(known).map(([ref, value]) => [ref, value.ids]));
    const proves = entry => { const value = known[`${entry.sourceKey}|${entry.taskId}`]; return Boolean(value) && value.at > seenAt(entry); };
    const shown = ready ? ui.recent.prune(recentList, list.tasks, ids, proves) : [];
    // What the lists cannot say yet is read again: the sessions of a task whose list is older than the entry, the tasks of a service whose list is.
    if (ready) {
      const listed = new Set(list.tasks.map(row => `${row.source}|${row.id}`));
      for (const entry of recentList) {
        const ref = `${entry.sourceKey}|${entry.taskId}`;
        if (listed.has(ref)) {
          if (!known[ref] || known[ref].ids.includes(entry.terminalId) || proves(entry)) continue;
          recheckRecent(ref, () => {
            if (task && taskRef(source, task.id) === ref) return refreshShownRows();
            const hit = resolveRef(ref);
            return hit && peeks.has(ref) ? loadPeek(hit.from, hit.item) : null;
          });
        } else {
          const from = listedSources().find(item => item.key === entry.sourceKey);
          if (from && from.status === 'ready' && !(from.tasksAt > seenAt(entry))) recheckRecent(`source:${from.key}`, () => loadSource(from));
        }
      }
    }
    // A session that is gone for sure leaves the shared list (a tombstone, so every device forgets it): its task is listed here with its sessions
    // known and it is not among them, or it is a task of this machine that left the list (once that list answered, while it is listed). A task of
    // another engine that is not in the list is only left out here: this page may not see all its tasks (per-task visibility).
    if (PageState && listChanged && shown !== recentList && ready) {
      const kept = new Set(shown.map(ui.recent.key));
      const listed = new Set(list.tasks.map(row => `${row.source}|${row.id}`));
      const ownGone = LOCAL.status === 'ready' && listedSources().includes(LOCAL);
      const gone = recentList.filter(entry => {
        const ref = `${entry.sourceKey}|${entry.taskId}`;
        if (kept.has(ui.recent.key(entry))) return false;
        // Left out for its session: `prune` only does that with a list asked after the entry was known. Left out for its task: the same rule for the task list.
        return (listed.has(ref) && Boolean(known[ref])) || (entry.sourceKey === LOCAL.key && ownGone && LOCAL.tasksAt > seenAt(entry));
      }).map(sharedEntry).filter(Boolean);
      if (gone.length) PageState.noteRecent(gone.map(entry => ({ ...entry, gone: true }))); // it publishes again (the list without them)
    }
    ui.set({ recent: ui.share(ui.get().recent, shown) });
    if (!hintDone) maybeHint();
  }
  // The entries that differ between two lists of this page go to the shared page state (the new top, the one left with its time, a new name).
  function sendRecent(before, next) {
    if (!PageState) return;
    const old = new Map(before.map(entry => [ui.recent.key(entry), entry]));
    const changed = next.filter(entry => { const was = old.get(ui.recent.key(entry)); return !was || was.title !== entry.title || was.agent !== entry.agent || was.backend !== entry.backend || was.ui !== entry.ui || was.lastUsed !== entry.lastUsed; });
    PageState.noteRecent(changed.map(sharedEntry).filter(Boolean));
  }
  // The list this browser kept before the shared page state, sent once (its order kept: an entry without a time gets a small one), then removed.
  function importOldRecent() {
    if (!PageState) return;
    const old = ui.recent.parse(store.get(RECENT_STORE));
    if (old.length) PageState.importRecent(old.map((entry, index) => sharedEntry({ ...entry, lastUsed: entry.lastUsed || old.length - index })).filter(Boolean));
    store.set(RECENT_STORE, null);
  }
  if (PageState) PageState.subscribe(what => { if (!what || what.includes('recent') || what.includes('sources')) publishRecent(); });
  let recentTaskList = null;
  ui.subscribe(() => { const list = ui.get().taskList; if (list !== recentTaskList) { recentTaskList = list; publishRecent(true); } });
  // The `backend` of the Recent entry of a session shown by its row: the tag it has, else (it went back to Official: its entry still names a backend) the explicit
  // 'official', stored and never drawn, so the tag goes away on every device; a session that never had one keeps no field.
  const noteBackend = (row, prior) => (ui.backend.backendOf(row) ? { backend: row.backend } : prior && prior.backend && row.agent === 'claude' ? { backend: 'official' } : {});
  // The `ui` of the Recent entry the same way: 'chat' for a chat, else (its entry named a view: the session was switched) the explicit 'terminal', stored and
  // never drawn; a session that was never a chat keeps no field.
  const noteUi = (row, prior) => (row.ui === 'chat' ? { ui: 'chat' } : prior && prior.ui && row.agent === 'claude' ? { ui: 'terminal' } : {});
  // A session switched from this page, shown or not (the menu of another row): its entry follows at once ("Switching between terminal and chat").
  function noteSwitched(from, taskId, id, to) {
    const key = ui.recent.key({ sourceKey: from.key, taskId: String(taskId), terminalId: id });
    const old = recentList.find(entry => ui.recent.key(entry) === key);
    const updated = old && { ...old, ...noteUi({ agent: 'claude', ui: to }, old) };
    if (!updated || updated.ui === old.ui) return;
    const was = recentList;
    recentList = was.map(entry => (entry === old ? updated : entry));
    sendRecent(was, recentList);
    publishRecent();
  }
  let recentShownKey = null; // the entry this page showed last: when it is still the first, leaving it stamps the time it was last used (`leave`)
  let notedHere = new Map(); // the sessions this page came to since it opened (or came back), with their entry before that: the "Continue" hint reads those
  function noteShown(target, row) {
    // Only a terminal of the task's list: while another task's list loads, the terminal id is still the one left (not a session of this task).
    if (!target || !row) return;
    // The session opened at start from the cached Recent list is not noted until the server's list has answered (or the person did something): noted at once, it
    // would stamp it newer than the server's first entry and the page could never switch to it ("Which session opens at start").
    // A second, different session shown while the first is still held was not the start's choice (a link, a script, another path than a tap): that counts as the
    // person's own move, so the start is over, the held session is noted and this one too (the held one is never replaced and lost).
    if (startState === 'waiting' && startHeld && ui.recent.key(startHeld.target) !== ui.recent.key(target)) { startInteracted = true; resolveStart(); }
    if (startState === 'waiting') { startHeld = { target, row }; evaluateStart(); return; }
    const before = recentList[0];
    const same = before && ui.recent.key(before) === ui.recent.key(target);
    const leave = Boolean(before) && ui.recent.key(before) === recentShownKey; // first because another device showed it: not stamped from here
    // Where it was seen (the "Continue" hint of another device): this device when it just came to this session; else what the entry says.
    const fresh = recentShownKey !== ui.recent.key(target);
    if (fresh && !notedHere.has(ui.recent.key(target))) notedHere.set(ui.recent.key(target), recentList.find(entry => ui.recent.key(entry) === ui.recent.key(target)) || null);
    const seen = drafts && (fresh || !same) ? { client: drafts.kind, device: drafts.device } : same ? { client: before.client, device: before.device } : {};
    const next = ui.recent.note(recentList, { ...target, title: row ? row.title || '' : same ? before.title : '', agent: row ? row.agent || null : same ? before.agent : null, ...noteUi(row, recentList.find(entry => ui.recent.key(entry) === ui.recent.key(target))), ...(row ? noteBackend(row, recentList.find(entry => ui.recent.key(entry) === ui.recent.key(target))) : same && before.backend ? { backend: before.backend } : {}), ...seen }, undefined, { now: Date.now(), leave });
    recentShownKey = ui.recent.key(target);
    if (!same && ui.get().switcher) ui.actions.closeSwitcher(); // shown another way (the task list, T-Attention): the switcher is out of date
    if (next === recentList) return;
    const was = recentList;
    recentList = next;
    sendRecent(was, next);
    publishRecent();
  }
  // ── The "Continue <session>" hint ("The continue hint" in docs/design/continue-and-drafts.md) ──
  // Once on entry (and when the page comes back after 5 minutes or more hidden), after the task list and a fresh shared state are known: when the
  // session last looked at anywhere (the shared Recent list past what this page itself came to) is another one than this device shows, was looked at
  // on another device in the last 12 hours and still exists, a notice offers it ("Open"). It never switches by itself and goes after 10 s.
  let hintDone = !drafts;
  let hintFresh = Boolean(PageState && PageState.answered && PageState.answered()); // a state read or pushed since the page opened (or came back), not only the cache
  const HINT_START = Date.now();
  function maybeHint() {
    if (hintDone || !listReady || !hintFresh) return;
    const shown = ui.get().shownTarget || null;
    if (!shown && Date.now() - HINT_START < 4000) { setTimeout(maybeHint, 4100 - (Date.now() - HINT_START)); return; } // let the page open its own first
    hintDone = true;
    // The session last looked at anywhere before this page came: an entry this page noted since counts as it was before.
    let top = null;
    for (const entry of PageState.recentForPage(PageState.recent(), pageSources(), 24)) {
      const before = notedHere.has(ui.recent.key(entry)) ? notedHere.get(ui.recent.key(entry)) : entry;
      if (before && (!top || (Number(before.lastUsed) || 0) > (Number(top.lastUsed) || 0))) top = before;
    }
    const listed = Boolean(top) && ui.get().recent.some(entry => ui.recent.key(entry) === ui.recent.key(top));
    const now = Date.now();
    const hint = window.TAContinue.hintFor({ top, listed, shown, device: drafts.device, now });
    if (!hint) return;
    const taskRow = (ui.get().taskList.tasks || []).find(row => row.source === top.sourceKey && String(row.id) === String(top.taskId));
    const name = top.title || (taskRow ? taskRow.title : '') || tr('Terminal');
    const resume = () => ui.actions.openRow(`${top.sourceKey}|${top.taskId}`, { kind: 'terminal', id: top.terminalId });
    // An event notice: a session offered from another device ("In-app notices" in docs/design/toast.md); a tap or Open resumes it.
    ui.notifyEvent({ title: `${tr('Continue')} · ${keep(name)}`, message: window.TAContinue.lastViewedText(hint.client, hint.at, now), kind: 'session', open: resume, actions: [{ label: 'Open', run: resume }], ms: window.TAContinue.HINT_MS });
  }
  if (!hintDone) {
    PageState.subscribe(what => { if (!what) { hintFresh = true; maybeHint(); } });
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      if (!hiddenAt || Date.now() - hiddenAt < 5 * 60 * 1000) return;
      notedHere = new Map();
      hintDone = false; hintFresh = false; // the read that coming back starts decides
    });
  }
  // A session renamed (`title`) or deleted (null) from a menu: its entry follows at once, also when its task's terminals are not known to the page.
  function changeRecent(target, terminal, title) {
    const key = ui.recent.key({ sourceKey: target.from.key, taskId: String(target.taskId), terminalId: String(terminal) });
    const next = ui.recent.edit(recentList, key, title);
    if (next === recentList) return;
    if (title === null && key === recentShownKey) recentShownKey = null; // the shown one went: the next first entry was not in use until now
    const entry = sharedEntry(recentList.find(item => ui.recent.key(item) === key));
    recentList = next;
    if (entry && PageState) PageState.noteRecent([title === null ? { ...entry, gone: true } : { ...entry, title: String(title).slice(0, 120) }]);
    publishRecent();
  }
  // ── Remove from Recent and Clear list ("Remove from Recent and Clear list" in docs/design/shared-page-state.md) ──
  // Only the Recent list changes: the session, its task, its terminal and its draft stay, and showing the session again puts it back on top
  // (`noteShown`). The shown session is never removed (it is in use: it would come back at once). Both go to every device and engine through the
  // shared page state (a tombstone per entry; a clear is the server's clear mark), and a snackbar offers Undo, which notes the same entries again
  // with their times (so the order and "when" come back as they were).
  const shownKey = () => { const shown = ui.get().shownTarget; return shown ? ui.recent.key({ sourceKey: shown.sourceKey, taskId: String(shown.taskId), terminalId: String(shown.terminalId) }) : null; };
  // The shared entries of the list by this page's key (`<source>|<task>|<terminal>`).
  function sharedByKey() {
    const out = new Map();
    for (const entry of PageState.recent()) { const row = PageState.toPage(entry, pageSources()); if (row && !out.has(ui.recent.key(row))) out.set(ui.recent.key(row), entry); }
    return out;
  }
  const undoRecent = (message, removed) => ui.notify(message, 'info', { action: { label: 'Undo', run: () => PageState.noteRecent(removed) } });
  // `keys`: this page's keys of the entries to remove (a row of the Recent tab, a card of the switcher). True when one went.
  ui.actions.removeRecent = keys => {
    if (!PageState) return false;
    const current = shownKey();
    const byKey = sharedByKey();
    const removed = (Array.isArray(keys) ? keys : [keys]).filter(key => key !== current).map(key => byKey.get(key)).filter(Boolean);
    if (!removed.length) return false;
    PageState.noteRecent(removed.map(entry => ({ ...entry, gone: true }))); // it publishes again (the list without them)
    undoRecent('Removed from Recent', removed);
    return true;
  };
  // "Clear list": every entry but the shown session, also the ones this page cannot name (another engine's tasks it does not see).
  ui.actions.clearRecent = () => {
    if (!PageState) return false;
    const current = shownKey();
    const keep = current ? [sharedByKey().get(current)].filter(Boolean) : [];
    const removed = PageState.recent().filter(entry => !keep.includes(entry));
    if (!removed.length) return false;
    PageState.clearRecent(keep);
    undoRecent('Recent list cleared', removed);
    return true;
  };
  // "Remove from Recent" in the popup of a row of the Recent tab: above the destructive items, not for the shown session.
  const removeStep = (from, taskId, terminal) => {
    const key = ui.recent.key({ sourceKey: from.key, taskId: String(taskId), terminalId: String(terminal) });
    return key === shownKey() ? [] : [['Remove from Recent', () => { closeTerminalMenu(); ui.actions.removeRecent([key]); }, 'list']];
  };
  // The "⋯" of a row of the Recent tab (RecentList.jsx): the menu of a session row of the task list, with "Remove from Recent". The task's terminals
  // are known when it is shown or open in the list; otherwise they are read first, and the menu opens under the button if it is still there.
  ui.actions.recentMore = async (ref, row, anchor) => {
    const hit = resolveRef(ref);
    if (!hit) return;
    const { from, item } = hit;
    const peek = peeks.get(ref);
    if (isShown(from, item.id) || (peek && peek.status === 'ready')) { ui.actions.rowMore(ref, row, anchor, { recent: true }); return; }
    const rows = await api('GET', `${from.tasksBase}/${item.id}/terminals`).catch(() => null);
    const entry = Array.isArray(rows) ? rows.find(candidate => String(candidate.terminal_id) === String(row.id)) : null;
    if (!entry) { if (Array.isArray(rows)) changeRecent({ from, taskId: item.id }, row.id, null); return; } // gone meanwhile
    if (anchor && anchor.isConnected && !ui.get().menu) openOtherMenu(from, item, entry, anchor, { recent: true });
  };
  ui.actions.openSwitcher = () => {
    if (ui.get().switcher) return;
    // The keyboards close first: the switcher covers the key row and the draft box.
    if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    setOsk(false);
    publishRecent();
    ui.set({ switcher: { seq: ++switcherSeq, press: 0 } });
  };
  // A pull up on the Recent row (RecentStrip.jsx): the sheet is there while the finger draws it out, and nothing else changes yet. `settleSwitcher` is the
  // opening: only then the keyboards close and the focus moves; a pull that goes back is `closeSwitcher`, which leaves both as they were.
  ui.actions.pullSwitcher = pull => {
    if (ui.get().switcher) return false;
    publishRecent();
    ui.set({ switcher: { seq: ++switcherSeq, press: 0, pull } });
    return true;
  };
  ui.actions.settleSwitcher = pull => {
    const open = ui.get().switcher;
    if (!open || open.pull !== pull) return;
    if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    setOsk(false);
    ui.set({ switcher: { seq: open.seq, press: open.press } });
  };
  ui.actions.closeSwitcher = () => { if (ui.get().switcher) ui.set({ switcher: null }); };
  // The switch button: the first press opens the sheet; a press while it is open switches to its selected row (Switcher.jsx watches `press`).
  ui.actions.pressSwitcher = () => {
    const open = ui.get().switcher;
    if (open) ui.set({ switcher: { ...open, press: open.press + 1 } });
    else ui.actions.openSwitcher();
  };
  // The "⋯" of a session row, of the task the row is under (`ref`), which may not be the selected one.
  // `opts.recent`: opened from a row of the Recent tab (it adds "Remove from Recent" and has no "Move up" / "Move down").
  ui.actions.rowMore = (ref, row, anchor, opts = {}) => {
    const hit = resolveRef(ref);
    if (!hit) return;
    const { from, item } = hit;
    if (isShown(from, item.id)) {
      const entry = terminals.find(candidate => candidate.terminal_id === row.id);
      if (entry) openTerminalMenu(entry, anchor, opts);
      // A "⋯" of a row kept during a re-read: its menu opens when the answer is here, on the row as it is then.
      else if (terminalsState === 'loading') void terminalsLoaded.then(() => { if (anchor.isConnected && !ui.get().menu) ui.actions.rowMore(ref, row, anchor, opts); });
      return;
    }
    const peek = peeks.get(taskRef(from, item.id));
    if (!peek) return;
    const entry = peek.terminals.find(candidate => candidate.terminal_id === row.id);
    if (entry) openOtherMenu(from, item, entry, anchor, opts);
  };
  // Resolves to whether the task was made (the shell then empties its input).
  // workDir: an absolute path, or empty for the default rule (a folder named after the task under the tasks folder); the default is never sent.
  // on: the key of the service it is made on ("Create on" in the form); without one, this machine.
  // start: the kind of session the new task opens with ("Start with" in the form: claude, terminal or none); any other value (a kind this page no longer has,
  // such as a saved 'opencode') falls back to Claude.
  ui.actions.createTask = async (title, workDir = '', on = null, start = 'none') => {
    const current = sources.find(item => item.key === on) || LOCAL;
    ui.set({ creatingTask: true });
    try {
      const created = await api('POST', current.tasksBase, workDir ? { title, work_dir: workDir } : { title });
      ui.set({ newTaskOpen: false }); // the New task dialog closes once the task is made
      if (!sources.includes(current)) return true;
      await loadSource(current);
      selectTask(current, findTask(current, created.id) || created);
      const kind = start === 'none' || start === 'terminal' ? start : 'claude';
      if (kind !== 'none') void createTerminal(kind === 'terminal' ? {} : { agent: kind }).catch(error => tell(`Could not create the terminal: ${error.message}`, 'error')); // the task is open: its first session starts at once
      return true;
    } catch (error) {
      tell(`Could not create the task: ${error.message}`, 'error');
      return false;
    } finally { ui.set({ creatingTask: false }); }
  };
  // The New task dialog (`NewTaskDialog` in TaskDrawer.jsx), opened by "New task" at the end of the task list. It cannot be closed while the task is being made.
  ui.actions.openNewTask = () => ui.set({ newTaskOpen: true });
  ui.actions.closeNewTask = () => { if (!ui.get().creatingTask) ui.set({ newTaskOpen: false }); };
  // The service a new task is made on, for the new-task form: its default folder rule is shown only for this machine (a remote one keeps its own).
  ui.actions.newTaskTarget = (key = 'local') => {
    const from = sources.find(item => item.key === key) || LOCAL;
    return { local: from.key === 'local', label: from.label, runsAgent: agent => runsAgent(from, agent), chats: chatRuns(from) };
  };
  // The capabilities of the service a new task goes to (they decide which kinds "Start with" offers); resolves when they are known.
  ui.actions.loadTargetInfo = key => {
    const from = sources.find(item => item.key === key) || LOCAL;
    return from.key === 'local' || Array.isArray(from.capabilities) ? Promise.resolve() : readInfo(from).then(() => {});
  };

  // ── Task actions (the "⋯" of a task): move to another group, change the working directory, delete (optionally with the directory) ──
  // The task endpoints, through the task base of the engine, so local, Engine and proxied tasks work alike.
  // Every action below belongs to the row it was started from: the service of that row, whichever task is shown.
  // The name a dialog or menu shows beside the title (tasks of two services can have the same title): with more than one device, every task's device,
  // this machine's too, so the same task reads the same on every engine's page; with this machine alone, none.
  const serviceOf = from => (from === LOCAL ? (sources.length > 1 && LOCAL.name) || null : from.label);
  const dialogFor = (kind, from, item, extra = {}) => ({ kind, sourceKey: from.key, service: serviceOf(from), id: item.id, title: item.title, workDir: item.work_dir || '', error: '', busy: false, ...extra });
  const dialogSource = dialog => (dialog ? sources.find(item => item.key === dialog.sourceKey) : null);
  // anchor: the "⋯" it was opened from: the actions are a popup under it, like those of a session row (TermMenu.jsx `SessionPopup`), which lists only
  // what can be done (no disabled items). On a touch screen the row has no "+", so the popup starts with New session. It has two levels: "Move to" holds
  // the groups (the current one ticked) and, below a divider, the steps in the shared order.
  ui.actions.taskMore = (ref, anchor) => {
    const hit = resolveRef(ref);
    if (!hit || !anchor) return;
    const { from, item } = hit;
    menuRow = null;
    menuTask = taskRef(from, item.id); // so that the task leaving the list closes this sheet too (`leaveTask`)
    void loadLinks(); // for the next time: the menu never waits for it
    const ordered = [...from.groups].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    // Its place in the shared order: each step is disabled where the task cannot go (already first or last). They look at the order when they run.
    const key = sortable() ? orderKey(from, item) : null;
    const display = key ? shownKeys() : [];
    const steps = key && display.length > 1 ? [['Move to top', 'top'], ['Move up', 'up'], ['Move down', 'down'], ['Move to bottom', 'bottom']] : [];
    const moveStep = step => {
      closeTerminalMenu();
      const to = ui.taskOrder.stepTarget(shownKeys(), key, step);
      const target = to && orderedTasks().find(row => row.key === to.target);
      if (target) reorderTask(taskRef(from, item.id), taskRef(target.from, target.item.id), to.after);
    };
    const groups = ordered.map(group => [tr(group.name), () => void moveTask(from, item, group.key), 'raw', false, null, false, { level: 1, checked: item.status === group.key }]);
    const moves = steps.filter(([, step]) => ui.taskOrder.stepTarget(display, key, step))
      .map(([label, step], at) => [label, () => moveStep(step), null, false, null, false, { level: 1, rule: at === 0 && groups.length > 0 }]);
    const items = [
      ...(!pointerMode() ? [['New session', () => { closeTerminalMenu(); ui.actions.addSession(taskRef(from, item.id)); }]] : []),
      ...(groups.length || moves.length ? [['Move to', null, 'more'], ...groups, ...moves] : []),
      ['Rename', () => void askTaskRename(from, item)],
      ['Remember this', () => askRemember(from, item, null, '')],
      ['Edit working directory', () => { closeTerminalMenu(); ui.set({ taskDialog: dialogFor('workdir', from, item) }); }],
      ...linksItem(from, item),
      ...(choosesVisibility(from) ? [['Visible to', () => void askVisibility(from, item)]] : []),
      ...(movesTasks(from) ? [['Move to another machine\u2026', () => void askTaskMove(from, item)]] : []),
      ...(archives(from) ? [['Archive', () => void askArchive(from, item)]] : []),
      ['Delete', () => { closeTerminalMenu(); ui.set({ taskDialog: dialogFor('delete', from, item) }); }, 'danger'],
    ];
    showMenu(keep(serviceOf(from) ? `${item.title} \u00B7 ${serviceOf(from)}` : item.title), items, { anchor });
  };
  async function moveTask(from, item, status) {
    closeTerminalMenu();
    if (item.status === status) return;
    try {
      await api('PUT', `${from.tasksBase}/${item.id}`, { status });
      await loadSource(from);
    } catch (error) { tell(`Could not update task: ${error.message}`, 'error'); }
  }
  const patchDialog = patch => ui.set(state => ({ taskDialog: state.taskDialog && { ...state.taskDialog, ...patch } }));
  ui.actions.taskDialogClose = () => {
    const dialog = ui.get().taskDialog || {};
    if (dialog.busy) return;
    ui.set({ taskDialog: null });
    // A rename that closed the shown terminal and then did not happen: the terminal opens again where it was.
    if (dialog.kind === 'rename' && dialog.reopen && isShown(dialogSource(dialog), dialog.id) && terminalId === dialog.reopen && !session) connect();
  };
  const DELETE_ERRORS = { DIRECTORY_NOT_SAFE_TO_DELETE: 'This directory cannot be deleted (protected or shared with other tasks); the task was not deleted' };
  ui.actions.taskDelete = async deleteDirectory => {
    const dialog = ui.get().taskDialog;
    const from = dialogSource(dialog);
    const item = from && (findTask(from, dialog.id) || archivedByRef(taskRef(from, dialog.id))); // also from the Archived section
    if (!item || dialog.busy) return;
    patchDialog({ busy: true, error: '' });
    // The scheduled tasks that send to a session of this task (a session of the task is asked with the task: `tasks=`).
    const gate = await boundGate('task-delete', from, { tasks: [ui.boundSchedules.taskKey(sessionInstance(from), item.id)] }, [{ raw: item.title }]);
    if (!gate.go) { patchDialog({ busy: false }); return; }
    let result;
    try {
      result = await api('DELETE', `${from.tasksBase}/${item.id}${deleteDirectory ? '?delete_directory=1' : ''}`);
    } catch (error) {
      const data = error.data || {};
      const label = tr(DELETE_ERRORS[error.message] || error.message);
      patchDialog({ busy: false, error: data.reason ? `${label}: ${data.reason}` : label });
      return;
    }
    ui.set({ taskDialog: null });
    if (deleteDirectory && result && result.directory_error) tell(`${tr('Task deleted, but deleting the directory failed:')} ${result.directory_error}`, 'error');
    else if (deleteDirectory && result && result.directory_deleted === undefined) tell('Task deleted, but the remote service is older and did not delete the directory.', 'error');
    else tell('Task deleted', 'success');
    const ref = taskRef(from, item.id);
    expanded.delete(ref);
    peeks.delete(ref);
    if (isShown(from, item.id)) selectTask(LOCAL, null);
    from.tasks = from.tasks.filter(entry => entry.id !== item.id);
    dropArchivedRow(ref);
    await loadSource(from);
  };
  // ── Archiving a task (`POST {tasksBase}/:id/archive`, `/restore`; `GET {tasksBase}?archived=1`), for this machine and an Engine with 'tasks:archive' ──
  // An archived task leaves the task list and has no terminals; the Archived section at the end of the list (ArchivedTasks.jsx) reads its rows when it is opened.
  // The rows of every service in the list that can archive, each with its service (`from`); one that cannot adds none. `busy`: the ref being restored.
  const archived = { open: false, status: 'idle', rows: null, busy: null, seq: 0 }; // status: 'idle', 'loading', 'ready', 'error'
  const archivedByRef = ref => (archived.rows || []).find(row => taskRef(row.from, row.id) === ref);
  // A source that does not implement archiving: its rows and the Archived entry and Archive item of that source go away for this page load.
  function noArchiving(from) {
    if (from.archiveMissing) return;
    from.archiveMissing = true;
    if (archived.rows) archived.rows = archived.rows.filter(row => row.from !== from);
    showArchived();
  }
  // The rows of an answer to `?archived=1` that are really archived. A server without archiving ignores the parameter and answers its whole list of tasks in use,
  // where Restore and Delete must never appear, so a row without `archived_at` is never used, and an answer with only such rows ends archiving for this source.
  function archivedRowsOf(from, answer) {
    const list = Array.isArray(answer) ? answer : [];
    const rows = list.filter(row => row && row.archived_at);
    if (list.length && !rows.length) noArchiving(from);
    return rows;
  }
  function showArchived() {
    ui.set({ archived: {
      supported: listedSources().some(archives), open: archived.open, status: archived.status, busy: archived.busy, count: archived.rows ? archived.rows.length : null,
      rows: (archived.rows || []).map(row => ({ ref: taskRef(row.from, row.id), id: row.id, title: row.title, archivedAt: row.archived_at || null, service: serviceOf(row.from) })),
    } });
  }
  async function loadArchived() {
    const seq = (archived.seq += 1);
    if (!archived.rows) { archived.status = 'loading'; showArchived(); } // rows already shown stay until the new ones are read
    const readable = listedSources().filter(from => archives(from) && from.status !== 'offline');
    const answers = await Promise.all(readable.map(from => api('GET', `${from.tasksBase}?archived=1`).then(answer => ({ from, answer }), () => ({ from, failed: true }))));
    const fresh = answers.flatMap(entry => (entry.failed ? [] : archivedRowsOf(entry.from, entry.answer).map(row => ({ ...row, from: entry.from })))); // `archivedRowsOf` before the check below: `noArchiving` takes this source's rows away
    if (seq !== archived.seq) return;
    if (answers.length && answers.every(entry => entry.failed) && !archived.rows) { archived.status = 'error'; showArchived(); return; }
    const failed = new Set(answers.filter(entry => entry.failed).map(entry => entry.from));
    archived.status = 'ready';
    archived.rows = [...(archived.rows || []).filter(row => failed.has(row.from)), ...fresh]; // a service that did not answer this time keeps its rows
    showArchived();
  }
  function dropArchivedRow(ref) {
    if (!archivedByRef(ref)) return;
    archived.seq += 1; // a read still on its way may have this row
    archived.status = 'ready';
    archived.rows = archived.rows.filter(row => taskRef(row.from, row.id) !== ref);
    showArchived();
  }
  const refreshArchived = () => { if (archived.rows) void loadArchived(); }; // never read yet: nothing to keep right until it is opened
  ui.actions.toggleArchived = () => {
    archived.open = !archived.open;
    showArchived();
    if (archived.open) void loadArchived();
  };
  // Back in the list, on no terminal: its rows stay and connect when opened, as after a service restart. The task that is shown stays shown.
  ui.actions.archivedRestore = async ref => {
    const row = archivedByRef(ref);
    if (!row || archived.busy) return;
    const { from } = row;
    archived.busy = ref;
    showArchived();
    try { await api('POST', `${from.tasksBase}/${row.id}/restore`); }
    catch (error) {
      archived.busy = null;
      showArchived();
      tell(`Could not restore the task: ${error.message}`, 'error');
      return;
    }
    archived.busy = null;
    dropArchivedRow(ref);
    showArchived();
    tell('Task restored', 'success');
    await loadSource(from);
  };
  ui.actions.archivedDelete = ref => {
    const row = archivedByRef(ref);
    if (row) ui.set({ taskDialog: dialogFor('delete', row.from, row) });
  };
  // Terminals running now (a running state or a running sub-agent), as the next-session button counts them.
  function runningIn(snapshot, taskId) {
    const states = (snapshot.activity || {})[taskId] || {};
    const subs = (snapshot.subagents || {})[taskId] || {};
    return [...new Set([...Object.keys(states), ...Object.keys(subs)])].filter(id => states[id] === 'running' || Number(subs[id]) > 0).length;
  }
  // The confirmation. What is running comes from the pushed snapshot, else from one read; until that answers Archive waits, so the warning is not missed.
  async function askArchive(from, item) {
    closeTerminalMenu();
    const f = feeds.get(from.key);
    const pushed = f && f.live && f.snapshot;
    ui.set({ taskDialog: dialogFor('archive', from, item, { workDir: '', running: pushed ? runningIn(pushed, item.id) : null, checking: !pushed }) });
    if (pushed) return;
    let running = null; // unknown: the general sentence only
    try { const [activity, subagents] = await readActivity(from); running = runningIn({ activity, subagents }, item.id); } catch { /* an offline Engine: Archive itself will say */ }
    const dialog = ui.get().taskDialog;
    if (dialog && dialog.kind === 'archive' && dialog.id === item.id && dialog.sourceKey === from.key) patchDialog({ running, checking: false });
  }
  ui.actions.taskArchive = async () => {
    const dialog = ui.get().taskDialog;
    if (!dialog || dialog.busy) return;
    const from = dialogSource(dialog);
    const item = from && findTask(from, dialog.id);
    if (!item) { ui.set({ taskDialog: null }); return; } // it left the list meanwhile
    patchDialog({ busy: true, error: '' });
    const gate = await boundGate('task-archive', from, { tasks: [ui.boundSchedules.taskKey(sessionInstance(from), item.id)] }, [{ raw: item.title }]);
    if (!gate.go) { patchDialog({ busy: false }); return; }
    try { await api('POST', `${from.tasksBase}/${item.id}/archive`); }
    catch (error) {
      // No such route on this server (an HTML 404, unlike the JSON of a task that is gone), or the proxy says the Engine is too old: the task stays.
      const unsupported = (error.status === 404 && !(error.data && error.data.error)) || error.message === 'ARCHIVE_UNSUPPORTED';
      if (unsupported) noArchiving(from);
      patchDialog({ busy: false, error: tr(unsupported ? 'This server is too old to archive tasks. Restart or update it first' : error.message) });
      return;
    }
    ui.set({ taskDialog: null });
    tell('Task archived', 'success');
    leaveTask(from, item.id);
    await loadSource(from);
    refreshArchived();
  };
  // A task that left the list by being archived, here or on another device: its terminals and sockets close for good (none is kept warm, so nothing reconnects)
  // and, when it was the shown task, the page goes where deleting the shown task goes (`taskDelete`): no task selected.
  function leaveTask(from, taskId, { stay = false } = {}) {
    const ref = taskRef(from, taskId);
    if (menuTask === ref || (menuScope && menuScope.from === from && menuScope.taskId === taskId)) closeTerminalMenu();
    if (isShown(from, taskId)) disconnect();
    closeWarm(item => item.source === from && item.task.id === taskId);
    if (earlySocket && earlySocket.source === from && earlySocket.taskId === taskId) dropEarlySocket();
    store.set(`terminal:${from.key}:${taskId}`, null);
    expanded.delete(ref);
    peeks.delete(ref);
    if (isShown(from, taskId)) selectTask(LOCAL, null, null, { stay });
    from.tasks = from.tasks.filter(entry => entry.id !== taskId);
  }
  // A task that is no longer in its service's list: it goes the same quiet way, without a word and with the task sheet left as it is. Only the owner of a task can hide it
  // from this machine, so on this side it looks just like a deleted one (404, or a terminal closed with 1008).
  function taskGone(from, taskId) {
    const dialog = ui.get().taskDialog;
    if (dialog && !dialog.busy && dialog.sourceKey === from.key && String(dialog.id) === String(taskId)) ui.set({ taskDialog: null });
    leaveTask(from, taskId, { stay: true });
  }
  // Another device archived a task this page still has (`TASK_ARCHIVED` on a connect or a new terminal): say so once and read the list again.
  function archivedElsewhere(from, taskId) {
    const shown = isShown(from, taskId);
    leaveTask(from, taskId);
    if (shown) ui.notifyEvent({ title: tr('This task was archived on another device'), kind: 'device' }); // an event: it happened on another device
    void loadSource(from);
    refreshArchived();
  }
  // The server ended the shown terminal's connection for good and gave no reason: when the task turns out to be archived, the same as above.
  async function checkArchived(s) {
    const from = s.source;
    const id = s.task.id;
    if (!archives(from)) return;
    const rows = await api('GET', `${from.tasksBase}?archived=1`).catch(() => null);
    if (!s.disposed && archivedRowsOf(from, rows).some(row => row.id === id)) archivedElsewhere(from, id);
  }
  // A connection of the shown terminal ended: is the task still there at all? A task that is gone must end here, or the page keeps retrying a terminal it can no longer open.
  // A read that fails says nothing (a lost connection also fails it), so this does not touch the state of the list.
  async function checkGone(s) {
    const from = s.source;
    const id = s.task.id;
    const list = await api('GET', from.tasksBase).catch(() => null);
    if (s.disposed || !Array.isArray(list) || list.some(row => row.id === id)) return;
    taskGone(from, id);
    renderTasks();
    publishActivity();
  }
  // ── Which linked machines can see a task of this machine (`GET` and `PUT /api/tasks/:id/visibility`). Only the owner of a task decides, so never on another service's task ──
  let hasLinks = false; // this machine has a service link that is not over: from `GET /api/service-links` (at start, and each time the list or a task menu opens)
  let linksSeq = 0;
  let visibilityMissing = false; // this server's answer showed that it has no such route, which holds until the page is loaded again
  async function loadLinks() {
    const seq = (linksSeq += 1);
    let answer;
    try { answer = await api('GET', '/api/service-links'); }
    catch (error) { if (seq === linksSeq && error.status === 404) hasLinks = false; return; } // an older server; any other failure says nothing and what was known stays
    if (seq !== linksSeq) return;
    hasLinks = Boolean(answer && answer.supported === true && Array.isArray(answer.links) && answer.links.some(link => link.state !== 'revoked'));
  }
  const choosesVisibility = from => from === LOCAL && hasLinks && !visibilityMissing;
  const VISIBILITY_TOO_OLD = 'This server is too old to choose who can see a task. Restart or update it first';
  const VISIBILITY_ERRORS = { INVALID_VISIBILITY: 'The list of machines has changed. Close this and try again' };
  // No such route on this server (an HTML 404, unlike the JSON of a task that is gone): the item goes away.
  function visibilityError(error) {
    const code = error.data && error.data.error;
    if (error.status === 404 && !code) visibilityMissing = true;
    return tr(error.status === 404 && !code ? VISIBILITY_TOO_OLD : VISIBILITY_ERRORS[code] || error.message);
  }
  const visibilityDialog = () => { const dialog = ui.get().taskDialog; return dialog && dialog.kind === 'visibility' ? dialog : null; };
  let visibilitySeq = 0;
  async function askVisibility(from, item) {
    closeTerminalMenu();
    const seq = (visibilitySeq += 1);
    ui.set({ taskDialog: dialogFor('visibility', from, item, { workDir: '', status: 'loading', devices: [], seq }) });
    let patch;
    try {
      const answer = await api('GET', `${from.tasksBase}/${item.id}/visibility`);
      if (Array.isArray(answer && answer.devices)) patch = { status: 'ready', devices: byDevice(answer.devices.filter(Boolean), device => ({ name: device.name, key: String(device.link_id) })) }; // by name, as every list of devices
      else { visibilityMissing = true; patch = { status: 'error', error: tr(VISIBILITY_TOO_OLD) }; }
    } catch (error) { patch = { status: 'error', error: visibilityError(error) }; }
    const dialog = visibilityDialog();
    if (dialog && dialog.seq === seq) patchDialog(patch);
  }
  ui.actions.taskVisibilitySet = (linkId, allowed) => {
    const dialog = visibilityDialog();
    if (dialog && !dialog.busy) patchDialog({ error: '', devices: dialog.devices.map(device => (device.link_id === linkId ? { ...device, allowed } : device)) });
  };
  // Only the unchecked machines are sent: a machine linked later is allowed, as every machine is by default. None checked is valid: no other machine sees this task.
  ui.actions.taskVisibilitySave = async () => {
    const dialog = visibilityDialog();
    const from = dialogSource(dialog);
    if (!from || dialog.busy || dialog.status !== 'ready') return;
    patchDialog({ busy: true, error: '' });
    try { await api('PUT', `${from.tasksBase}/${dialog.id}/visibility`, { denied: dialog.devices.filter(device => !device.allowed).map(device => device.link_id) }); }
    catch (error) { patchDialog({ busy: false, error: visibilityError(error) }); return; }
    ui.set({ taskDialog: null });
    tell('Saved', 'success');
  };
  // An existing task's working directory: the form shows the saved one; an absolute path is required (the server keeps the old one for an empty value).
  ui.actions.taskWorkdirSave = async value => {
    const dialog = ui.get().taskDialog;
    const from = dialogSource(dialog);
    const item = from && findTask(from, dialog.id);
    if (!item || dialog.busy) return;
    const workDir = String(value || '').trim();
    if (!isAbsolutePath(workDir)) { patchDialog({ error: 'Enter an absolute path' }); return; }
    if (workDir === (item.work_dir || '')) { ui.set({ taskDialog: null }); return; }
    patchDialog({ busy: true, error: '' });
    try {
      await api('PUT', `${from.tasksBase}/${item.id}`, { work_dir: workDir });
    } catch (error) { patchDialog({ busy: false, error: tr(error.message) }); return; }
    ui.set({ taskDialog: null });
    await loadSource(from);
    if (isShown(from, item.id)) { const fresh = findTask(from, item.id); if (fresh) task = fresh; }
    syncFiles(); // a new working directory: a new tree
    peeks.delete(taskRef(from, item.id));
    // Existing terminals keep their directory; the list says which one each has now (a default terminal never started follows the task).
    if (isShown(from, item.id)) {
      const current = task;
      try {
        const rows = await api('GET', `${from.tasksBase}/${current.id}/terminals`);
        if (current === task && Array.isArray(rows)) {
          const fresh = new Map(rows.map(row => [row.terminal_id, row]));
          for (const row of terminals) { const next = fresh.get(row.terminal_id); if (next) row.work_dir = next.work_dir; }
          renderTabs();
        }
      } catch { /* the list is read again on the next visit */ }
    }
    tell('Saved', 'success');
  };
  // ── Moving a task to another machine (the "Move to another machine…" of its "⋯"; services/task-move.js, docs/design/task-move.md). The task's own engine
  // does the move: `GET {tasksBase}/:id/move` says what it would do (size, terminals, the machines it can go to), `POST` starts it, `/move/progress` is read
  // every 700 ms while a move started or seen here runs (the dialog can be closed: the move goes on, and the same menu item shows its progress again),
  // `/move/cancel` stops it until the target has verified the copy. The dialog is MoveTaskDialog in TaskDialogs.jsx (the task dialogs chunk). Offered
  // for a task of this machine when it has a service link, and of an online Engine that lists 'tasks:move'.
  const movesTasks = from => from.status !== 'offline' && (from === LOCAL ? hasLinks : Boolean(Array.isArray(from.capabilities) && from.capabilities.includes('tasks:move')));
  const moveDialog = (from, id) => { const dialog = ui.get().taskDialog; return dialog && dialog.kind === 'move' && (!from || (dialog.sourceKey === from.key && String(dialog.id) === String(id))) ? dialog : null; };
  const movePolls = new Map(); // task ref -> timer of the progress read
  async function askTaskMove(from, item) {
    closeTerminalMenu();
    ui.set({ taskDialog: dialogFor('move', from, item, { stage: 'loading', preview: null, progress: null, from: serviceOf(from) || sourceName(from) }) });
    let preview;
    try { preview = await api('GET', `${from.tasksBase}/${item.id}/move`); } catch (error) {
      if (moveDialog(from, item.id)) patchDialog({ stage: 'error', error: (error.data && error.data.error) || error.message });
      return;
    }
    if (!moveDialog(from, item.id)) return;
    const named = preview && preview.self && preview.self.name ? { from: preview.self.name } : {}; // the engine's own name, the same on every page
    if (preview && preview.active) { patchDialog({ stage: 'progress', preview, progress: preview.active, ...named }); pollMove(from, item.id); return; }
    patchDialog({ stage: 'ready', preview, ...named });
  }
  ui.actions.taskMoveStart = async ({ target, tierAck = false } = {}) => {
    const dialog = moveDialog();
    const from = dialogSource(dialog);
    if (!dialog || !from || dialog.busy) return;
    patchDialog({ busy: true, error: '' });
    try {
      const progress = await api('POST', `${from.tasksBase}/${dialog.id}/move`, { target, tier_ack: tierAck === true });
      if (moveDialog(from, dialog.id)) patchDialog({ busy: false, stage: 'progress', progress });
      pollMove(from, dialog.id);
    } catch (error) {
      const data = error.data || {};
      if (moveDialog(from, dialog.id)) patchDialog({ busy: false, error: data.error || error.message, reason: data.reason || null });
    }
  };
  ui.actions.taskMoveCancel = async () => {
    const dialog = moveDialog();
    const from = dialogSource(dialog);
    if (!dialog || !from || dialog.busy) return;
    patchDialog({ busy: true });
    try {
      const answer = await api('POST', `${from.tasksBase}/${dialog.id}/move/cancel`);
      if (moveDialog(from, dialog.id)) patchDialog({ busy: false, progress: answer && answer.move ? answer.move : dialog.progress });
    } catch (error) {
      if (moveDialog(from, dialog.id)) patchDialog({ busy: false, error: (error.data && error.data.error) || error.message });
    }
  };
  function pollMove(from, taskId) {
    const ref = taskRef(from, taskId);
    if (movePolls.has(ref)) return;
    const step = async () => {
      let move = null;
      try { move = (await api('GET', `${from.tasksBase}/${taskId}/move/progress`) || {}).move; } catch { /* asked again */ }
      const open = moveDialog(from, taskId);
      if (open && move) patchDialog({ progress: move });
      if (!move || !['done', 'failed', 'cancelled'].includes(move.phase)) { movePolls.set(ref, setTimeout(step, 700)); return; }
      movePolls.delete(ref);
      await moveEnded(from, taskId, move, Boolean(open));
    };
    movePolls.set(ref, setTimeout(step, 700));
  }
  async function moveEnded(from, taskId, move, open) {
    const name = move.target ? move.target.name : '';
    if (move.phase !== 'done') {
      if (!open) tell(move.phase === 'cancelled' ? 'Move cancelled' : `The task was not moved; nothing was changed: ${move.error || ''}`, move.phase === 'cancelled' ? 'info' : 'error');
      return;
    }
    const shown = isShown(from, taskId);
    if (open) ui.set({ taskDialog: null });
    tell(`Moved \u201C${keep(move.title)}\u201D to ${keep(name)}`, 'success');
    const to = move.target && sources.find(item => item.instanceId && item.instanceId === move.target.instance_id);
    await Promise.all([loadSource(from), to ? loadSource(to) : null]);
    const item = to && findTask(to, move.new_task_id);
    if (shown && item) selectTask(to, item); // the task that was open opens at its new place (its terminals resume their carried sessions)
  }
  // ── Renaming a task (the "Rename" of its "⋯"): the title through `PUT {tasksBase}/:id`, or the title and the folder through `POST {tasksBase}/:id/rename-folder`
  // (services/task-rename.js), which moves the folder's Claude Code sessions with it. The folder part is offered on this machine and on an Engine with
  // 'tasks:rename-folder' (asked for when not known yet: `folderSupported` is null until then). A task with open terminals is refused (TASK_BUSY with their ids):
  // the dialog then offers to close them (the same path as a terminal's Close) and try again. See "Task rename" in docs/design/architecture-data.md.
  const renamesFolder = from => from.key === 'local' || Boolean(Array.isArray(from.capabilities) && from.capabilities.includes('tasks:rename-folder'));
  const renameDialog = () => { const dialog = ui.get().taskDialog; return dialog && dialog.kind === 'rename' ? dialog : null; };
  async function askTaskRename(from, item) {
    closeTerminalMenu();
    const known = from.key === 'local' || Array.isArray(from.capabilities);
    ui.set({ taskDialog: dialogFor('rename', from, item, { folderSupported: known ? renamesFolder(from) : null, blocked: null }) });
    if (known) return;
    try { await readInfo(from); } catch { /* an older or offline Engine: the title only */ }
    const dialog = renameDialog();
    if (dialog && dialog.sourceKey === from.key && dialog.id === item.id) patchDialog({ folderSupported: renamesFolder(from) });
  }
  const RENAME_ERRORS = {
    TASK_NOT_FOUND: 'This task no longer exists',
    TITLE_REQUIRED: 'Enter a title',
    INVALID_FOLDER_NAME: 'Enter a folder name without / or \\',
    FOLDER_NAME_UNCHANGED: 'The folder already has this name',
    FOLDER_EXISTS: 'A folder with this name already exists',
    FOLDER_MISSING: 'The working directory does not exist',
    FOLDER_NOT_RENAMABLE: 'This folder cannot be renamed',
    RENAME_FOLDER_UNSUPPORTED: 'This server is too old to rename folders. Update it first',
    RENAME_FAILED: 'The folder was not renamed; everything was put back',
    RENAME_ROLLBACK_FAILED: 'Renaming failed and not everything could be put back',
  };
  // A closed terminal's shell (and an agent in it) is given a moment to write its last lines and exit before the folder moves.
  const CLOSE_SETTLE_MS = 1500;
  ui.actions.taskRenameSave = async ({ title, folder = null } = {}) => {
    const dialog = renameDialog();
    const from = dialogSource(dialog);
    const item = from && findTask(from, dialog.id);
    if (!item || dialog.busy) return;
    const value = String(title || '').trim();
    if (!value) { patchDialog({ error: tr('Enter a title') }); return; }
    if (!folder && value === item.title) { ui.set({ taskDialog: null }); return; }
    patchDialog({ busy: true, error: '', blocked: null });
    try {
      if (folder) await api('POST', `${from.tasksBase}/${item.id}/rename-folder`, { name: folder, ...(value !== item.title ? { title: value } : {}) });
      else await api('PUT', `${from.tasksBase}/${item.id}`, { title: value });
    } catch (error) {
      const data = error.data || {};
      if (error.message === 'TASK_BUSY') { patchDialog({ busy: false, blocked: { terminals: Array.isArray(data.terminals) ? data.terminals : [] } }); return; }
      if (error.message === 'RENAME_FOLDER_UNSUPPORTED' && from.capabilities) from.capabilities = from.capabilities.filter(name => name !== 'tasks:rename-folder');
      const label = tr(RENAME_ERRORS[error.message] || error.message);
      patchDialog({ busy: false, error: data.reason ? `${label}: ${data.reason}` : label, ...(error.message === 'RENAME_FOLDER_UNSUPPORTED' ? { folderSupported: false } : {}) });
      return;
    }
    ui.set({ taskDialog: null });
    tell(folder ? 'Task and folder renamed' : 'Task renamed', 'success');
    await loadSource(from);
    const fresh = findTask(from, item.id);
    if (isShown(from, item.id) && fresh) { task = fresh; ui.set({ taskName: fresh.title }); }
    if (!folder) return;
    peeks.delete(taskRef(from, item.id));
    if (!isShown(from, item.id)) return;
    syncFiles(); // a new folder: a new tree
    const current = task;
    try {
      const rows = await api('GET', `${from.tasksBase}/${current.id}/terminals`);
      if (current === task && Array.isArray(rows)) {
        const next = new Map(rows.map(row => [row.terminal_id, row]));
        for (const row of terminals) { const update = next.get(row.terminal_id); if (update) row.work_dir = update.work_dir; }
        renderTabs();
      }
    } catch { /* the list is read again on the next visit */ }
    // The terminal that was shown was closed for the rename: it opens again in the new folder and resumes its agent session.
    if (dialog.reopen && current === task && terminalId === dialog.reopen && !session) connect();
  };
  // TASK_BUSY: close the terminals the server named (as a terminal's Close does: the view is ended first), wait a moment, then save again.
  ui.actions.taskRenameCloseRetry = async ({ title, folder } = {}) => {
    const dialog = renameDialog();
    const from = dialogSource(dialog);
    if (!dialog || dialog.busy || !dialog.blocked || !from) return;
    patchDialog({ busy: true, error: '' });
    let reopen = dialog.reopen || null;
    try {
      for (const id of dialog.blocked.terminals) {
        const wasCurrent = await controlTerminal({ from, taskId: dialog.id, row: { terminal_id: id } }, 'close');
        if (wasCurrent) reopen = id;
      }
    } catch (error) {
      patchDialog({ busy: false, error: `${tr('Could not close the terminals:')} ${tr(error.message)}` });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, CLOSE_SETTLE_MS));
    patchDialog({ busy: false, blocked: null, reopen });
    await ui.actions.taskRenameSave({ title, folder });
  };
  // The same rule as the server (path.isAbsolute): a POSIX path, or a Windows drive path.
  function isAbsolutePath(value) { return /^\//.test(value) || /^[A-Za-z]:[\\/]/.test(value); }
  ui.actions.isAbsolutePath = isAbsolutePath;

  // The Engines settings (scripts/h5-shell/Engines.jsx) or the linked services connected, edited or removed a service: the combined list and the feeds follow. `changedKey`
  // is the service whose connection changed; when its task is the one shown, its terminals are opened again.
  ui.actions.enginesChanged = async (changedKey = null) => {
    await Promise.all([loadSources(), loadHidden(), loadLinks()]);
    const changed = sources.find(item => item.key === changedKey);
    if (changed && changed !== LOCAL) changed.capabilities = undefined; // read again (it may have been upgraded)
    if (changed && changed === source && task) {
      closeTerminalMenu();
      closeWarm(item => item.source === changed);
      terminalsLoaded = loadTerminals();
    }
    syncFeeds();
    renderTasks();
    await loadTasks();
  };

  // ── Which devices are in the list ("Show in task list", scripts/h5-shell/Engines.jsx) ──
  // Per service, so the phone and the computer agree. Hiding the device of the shown task leaves that terminal open until the person opens something else.
  function applyHidden(list) {
    const before = hiddenDevices;
    hiddenDevices = new Set(list);
    ui.set({ hiddenDevices: { supported: hiddenSupported, keys: [...hiddenDevices] } });
    if (archived.rows) archived.rows = archived.rows.filter(row => !hiddenDevices.has(row.from.key));
    publishSources();
    syncFeeds();
    publishActivity();
    renderTasks();
    for (const from of sources) if (before.has(from.key) && !hiddenDevices.has(from.key)) void loadSource(from); // shown again: its list is read
    if (archived.open) void loadArchived();
  }
  async function loadHidden() {
    const seq = (hiddenSeq += 1);
    let answer = null;
    try { answer = await api('GET', HIDDEN_URL); }
    catch (error) {
      if (seq === hiddenSeq && error.status === 404 && hiddenSupported) { hiddenSupported = false; applyHidden([]); } // the server went back to an older version
      return;
    }
    if (seq !== hiddenSeq) return;
    hiddenSupported = Boolean(answer && Array.isArray(answer.hidden));
    const list = hiddenSupported ? answer.hidden : [];
    if (list.length !== hiddenDevices.size || list.some(key => !hiddenDevices.has(key)) || !ui.get().hiddenDevices.supported !== !hiddenSupported) applyHidden(list);
  }
  // Rejects with the server's error, which the settings row shows. A device that was removed drops out here.
  ui.actions.setDeviceVisible = async (key, visible) => {
    const next = new Set([...hiddenDevices].filter(item => sources.some(from => from.key === item)));
    if (visible) next.delete(key); else next.add(key);
    hiddenSeq += 1;
    const saved = await api('PUT', HIDDEN_URL, { hidden: [...next] });
    applyHidden(saved && Array.isArray(saved.hidden) ? saved.hidden : [...next]);
  };

  // ── Phone terminals ──
  function showEmpty(text, { create = false } = {}) { ui.set({ empty: text, emptyCreate: create }); }
  // The selected task has no terminal: nothing connects and nothing is spawned, and nothing of a terminal that is gone is kept (the one remembered for this task,
  // an early socket, hidden warm views). A terminal only comes from the person: the button of the empty state opens the same New session dialog as the "+" of the task.
  function showNoTerminal() {
    closeNotebook();
    closeChat();
    terminalId = null;
    wantedTerminal = null;
    const from = source;
    const taskId = task.id;
    store.set(`terminal:${from.key}:${taskId}`, null);
    dropEarlySocket();
    closeWarm(item => item.source === from && item.task.id === taskId);
    showEmpty('This task has no terminal yet', { create: true });
  }
  // The dialog lies over the page: neither the phone's task sheet nor a folded sidebar is opened for it. With no session open (no task shown) it is the
  // dialog of the task of the last used session, else of the first task of the list; with no task at all, New task.
  ui.actions.newSessionFromEmpty = () => {
    if (task) { ui.actions.addSession(taskRef(source, task.id)); return; }
    const last = PageState ? PageState.recentForPage(PageState.recent(), pageSources()).find(startUsable) : null;
    const from = last ? sources.find(item => item.key === last.sourceKey) : null;
    const next = last ? { from, item: findTask(from, last.taskId) } : orderedTasks().find(row => row.from.status === 'ready');
    if (next) ui.actions.addSession(taskRef(next.from, next.item.id));
    else ui.actions.openNewTask();
  };

  // The list of the selected task could not be read: the next open of the list reads it again.
  function retryTerminals() { if (task && terminalsState === 'error') terminalsLoaded = loadTerminals(); }
  // known: the terminals of this task that the list already shows (the sessions under its expanded row, see `selectTask`). They are carried over, so the row keeps
  // its sessions and count without a gap while the list is read again, and the terminal to show (the tapped one, else the saved one, else the first) is shown and
  // connected at once instead of after that read: a remote service answers in hundreds of milliseconds. The answer then reconciles: rows, names and count are
  // the server's, and a terminal that is gone meanwhile is closed and the same rules choose another. Nothing connects early while a Restart or Delete of that task
  // is on its way (the terminal may be the one going away). Without known terminals the list is read first, as for a task never expanded ("Loading…").
  async function loadTerminals(known = null, knownAt = 0) {
    hideShown(); // another task: the terminal shown so far stays warm (WARM_MAX)
    if (notebook && !(task && notebook.source === source && String(notebook.taskId) === String(task.id))) closeNotebook(); // a notebook is not kept warm
    if (chat && !(task && chat.source === source && String(chat.taskId) === String(task.id))) closeChat();
    const carried = task && Array.isArray(known) && known.length ? [...known] : null;
    const ref = task ? taskRef(source, task.id) : null;
    heldRows = !carried && ref && ref === terminalsRef ? (terminals.length ? [...terminals] : heldRows) : null;
    terminalsRef = ref;
    terminals = carried || [];
    terminalsAt = carried ? knownAt : 0;
    terminalsState = carried ? 'ready' : 'loading';
    const seq = (terminalsSeq += 1);
    if (!task) { renderTabs(); showEmpty('Choose a session', { create: true }); return; }
    const current = task;
    const from = source;
    const savedKey = `terminal:${from.key}:${current.id}`;
    const early = Boolean(carried && !actionsDone(from, current.id));
    if (early) {
      terminalId = [wantedTerminal, store.get(savedKey)].find(id => id && carried.some(row => row.terminal_id === id)) || carried[0].terminal_id;
      if (earlySocket && earlySocket.terminalId !== terminalId) dropEarlySocket();
      renderTabs();
      connect(); // a warm one is shown as it is
    } else {
      if (carried) terminalId = null; // the id of the task left (every older task has a `default`) must not mark one of these rows as the current one
      renderTabs();
      showEmpty('Loading…');
    }
    let rows;
    let askedAt = 0;
    try {
      for (;;) {
        await actionsDone(from, current.id); // a Restart or Delete started from its row before it was selected, or from a carried row since
        if (seq !== terminalsSeq) return;
        const started = actionsStarted(from, current.id);
        const asked = sessionOrder.clock;
        askedAt = Date.now();
        rows = inSavedOrder(taskRef(from, current.id), await api('GET', `${from.tasksBase}/${current.id}/terminals`), asked);
        if (seq !== terminalsSeq) return;
        if (actionsStarted(from, current.id) === started) break; // else this list may be older than that action: read again once it is done
      }
    } catch (error) {
      // A 404: the task may be gone from this service (deleted, or hidden from this machine). The list says, and when it is, `taskGone` has already moved the page on.
      if (error.status === 404) await recheckSource(from);
      if (seq !== terminalsSeq) return;
      // The row says the list could not be read, and the next open of the list reads it again. A terminal connected early stays shown (a lost one reconnects or
      // ends by itself); only the terminal area of a task with nothing shown says so.
      terminals = [];
      heldRows = null;
      terminalsState = 'error';
      wantedTerminal = null;
      if (!(early && session && !session.disposed)) showEmpty(`Could not load terminals: ${error.message}`);
      renderTabs();
      return;
    }
    terminalsState = 'ready';
    heldRows = null;
    terminals = Array.isArray(rows) ? rows : [];
    terminalsAt = askedAt;
    const listed = id => terminals.some(row => row.terminal_id === id);
    // A terminal of this task that is no longer listed was ended elsewhere: its views here go too (the shown one included, so its socket does not linger).
    closeWarm(item => item.source === from && String(item.task.id) === String(current.id) && !listed(item.terminalId));
    if (!terminals.length) { showNoTerminal(); renderTabs(); return; }
    const wanted = wantedTerminal; // a session that was tapped in the task sheet
    wantedTerminal = null;
    if (early && terminalId && listed(terminalId) && session && !session.disposed && session.terminalId === terminalId) {
      // Still there and shown: it stays connected; only the rows, names and count follow the server.
      if (wanted && terminalId === wanted) store.set(savedKey, terminalId);
      const own = terminals.find(row => row.terminal_id === terminalId);
      session.workDir = (own && own.work_dir) || null;
      renderTabs();
      return;
    }
    const saved = store.get(savedKey);
    terminalId = (early && terminalId && listed(terminalId) ? terminalId : null) // chosen meanwhile (another row tapped) and not shown yet
      || [wanted, saved].find(id => id && listed(id)) || terminals[0].terminal_id;
    if (earlySocket && earlySocket.terminalId !== terminalId) dropEarlySocket();
    if (wanted && terminalId === wanted) store.set(savedKey, terminalId);
    renderTabs();
    connect();
  }

  // The terminals of the selected task are a second-level list under it in the task sheet (ownSessions); "⋯" opens the actions of one terminal.
  function switchTerminal(row) {
    terminalId = row.terminal_id;
    store.set(`terminal:${source.key}:${task.id}`, terminalId);
    renderTabs();
    connect();
  }

  // ── Terminal actions: rename, reopen, restart in the working directory, delete ──
  // One `menu` state serves the actions of a terminal and the choices of the New session dialog of the "+" of a task. Its items are
  // { label, kind } in the state and their functions are kept here, in the order shown. The actions of a session row are a popup under its "⋯" (`menu.anchor`, TermMenu.jsx); the
  // actions of a task are a sheet from the bottom (TermMenu.jsx); the New session choices (`naming`, for the task `task`) are a dialog (`NewSessionDialog` in TaskDrawer.jsx) and
  // the rename field (`rename`, in place of that row) is drawn in the task list (TaskDrawer.jsx), where the person tapped.
  let menuRuns = [];
  let menuRow = null;
  // { from, taskId, row, taskTitle }: the Engine and the task of that terminal, and the row. Rename, Restart and Delete go there, whichever task is selected
  // by then. `taskTitle` is only set for a task that is not selected, so its name can be shown in the confirmation.
  let menuScope = null;
  // The optional name typed in the New session dialog. It is kept while moving between its lists (Claude session, Back) and names what is created.
  let newName = '';
  // The initial command typed in the New session dialog ("Initial command" in docs/design/terminals.md): sent only with New Terminal, then cleared.
  let newCommand = '';
  let menuCreate = -1; // the item that Enter in the name field runs in a sub-list (New Claude session)
  // The keyboard way of each item of the first list of the New session dialog (Claude session, New Terminal): Enter on the
  // highlighted choice makes a NEW session of that kind at once, where a press on a session kind opens its sub-list (`menuPick`, `NewSessionDialog`). null: not a choice.
  let menuQuick = [];
  let menuTask = null; // the ref (`taskRef`) of the task whose "+" opened the New session dialog (or whose "⋯" opened its sheet)
  // The backend chip of the New session dialog ('official', 'deepseek', 'glm'; "New session" in docs/design/agent-backends.md): null until the dialog opens, then the
  // shared choice of last time; changed by a press on a chip, written to the shared page state only when a session was created from a chip row (`startSession`).
  let newBackend = null;
  let menuList = 0; // counts the lists the New session dialog showed: a redraw of the same list (a chip, the Engine's `/info`) keeps the highlighted choice
  let creating = 0; // counts the terminals asked for from the New session dialog; closing the dialog counts too, so an answer for a dialog that was closed is dropped
  let replaceOnCreate = null; // this page's key of the session shown when the fan's New session was pressed: its Recent entry goes once the new session is shown (`startSession`); null for every other way in

  function closeTerminalMenu() {
    menuRow = null;
    menuScope = null;
    menuRuns = [];
    menuCreate = -1;
    menuQuick = [];
    menuTask = null;
    newName = '';
    newCommand = '';
    newBackend = null;
    replaceOnCreate = null;
    creating += 1;
    ui.set({ menu: null });
  }
  // The rename field drawn under a task goes when that task is collapsed (without an id: under any task). The New session dialog, the sheet and the popup of actions are modal:
  // nothing behind them can be tapped (a popup whose row has gone closes by itself, TermMenu.jsx).
  function closeListMenu(ref = null) {
    const menu = ui.get().menu;
    const owner = menu && menu.rename ? menu.rename.task : null;
    if (owner != null && (ref === null || ref === owner)) closeTerminalMenu();
  }
  // The typed name, as the server will keep it (an empty name: `ui.sessionName.defaultName` of the task in `startSession`, else the server's "Terminal N" / "Claude N").
  const takeName = () => newName.replace(/\s+/g, ' ').trim();
  // items: [label, run, kind, create, quick, disabled, look]; kind 'danger' is drawn as a warning, 'raw' is a name that is not translated; create: Enter in the name field runs it;
  // quick: the item is a choice of the keyboard list (`pick` in the state), and Enter on it runs `quick` instead of `run`; look: in the New session dialog
  // { icon, note }, the mark at the start of the row ('claude', 'shell', 'notebook' or 'back') and a second line already in the page's language; in the popup
  // { level: 1 } an item behind the 'more' row (`sessionMenu`, the task's "Move to"), { rule: true } a divider above the item and { checked } one choice of
  // a set, ticked when true.
  // naming: the New session dialog of the task `menuTask`, with the optional name field above the choices; `extra` adds its own fields (the task's title and service,
  // the sub-list shown, busy and error).
  // anchor: the "⋯" of a session row: the actions are a popup under it instead of the sheet from the bottom.
  function showMenu(title, items, { naming = false, anchor = null, extra = null } = {}) {
    menuRuns = items.map(item => (item[5] ? null : item[1])); // item[5]: disabled
    menuCreate = items.findIndex(item => item[3]);
    menuQuick = items.map(item => item[4] || null);
    ui.set({ menu: { title, items: items.map(([label, , kind, , quick, disabled, look]) => ({ label, kind: kind || null, pick: Boolean(quick), disabled: Boolean(disabled), icon: (look && look.icon) || null, note: (look && look.note) || '', more: Boolean(look && look.more), backend: (look && look.backend) || null, hint: (look && look.hint) || '', level: (look && look.level) || 0, rule: Boolean(look && look.rule), checked: look && look.checked !== undefined ? Boolean(look.checked) : null })), rename: null, renameValue: '', naming, task: naming ? menuTask : null, name: newName, anchor, ...extra } });
  }
  // The rename field takes the place of the row in the task list ({ kind, id, task } of the row, `task` being its ref: `default` is a terminal id in every task); the sheet of
  // actions goes away.
  const askRename = value => ui.set(state => ({
    menu: state.menu && { ...state.menu, rename: { kind: 'terminal', id: menuRow && menuRow.terminal_id, task: menuScope && taskRef(menuScope.from, menuScope.taskId) }, renameValue: value },
  }));
  // Only plain shells have a start command. Keep the dialog bound to the row's Engine and task even when a different task is shown.
  function startCommandSteps({ from, taskId, row }) {
    if (row.agent) return [];
    const support = startCommandState(from);
    if (!support.on) return [[support.note ? 'This computer needs an update first' : 'Start command…', null, null, false, null, true]];
    return [['Start command…', () => {
      closeTerminalMenu();
      ui.set({ startCommandDialog: `${from.tasksBase}/${taskId}/terminals/${encodeURIComponent(row.terminal_id)}` });
    }]];
  }
  function refreshStartCommandMenu({ from, row }, reopen) {
    if (row.agent || from.key === 'local' || Array.isArray(from.capabilities)) return;
    const shown = ui.get().menu;
    readInfo(from).then(() => { if (ui.get().menu === shown) reopen(); }, () => {});
  }
  // The "⋯" of a session row has two levels (TermMenu.jsx): `first` and then "More", which opens `rare` and, below a divider, `restart`; `last`
  // (Remove from Recent stays in `first`, Delete session is `last`, below a divider). A second level of one item is that item in the place of "More".
  const looked = ([label, run, kind, create, quick, disabled, look], extra) => [label, run, kind, create, quick, disabled, { ...look, ...extra }];
  function sessionMenu(first, rare, restart, last) {
    const second = [...rare, ...(rare.length ? restart.map(item => looked(item, { rule: true })) : restart)];
    const more = second.length > 1;
    return [...first, ...(more ? [['More', null, 'more']] : second), ...last.map(item => looked(item, { rule: true })), ...(more ? second.map(item => looked(item, { level: 1 })) : [])];
  }
  // "Delete session" (not "Delete"): beside "Remove from Recent" the two must not be mixed up.
  function openTerminalMenu(row, anchor, { recent = false } = {}) {
    menuRow = row;
    const target = menuScope = { from: source, taskId: task.id, row };
    // "Copy text" is for the terminal that is open (the copy view reads its buffer); the long press on the terminal body is the other way in.
    const open = row.terminal_id === terminalId && session && !session.disposed;
    // The order of the rows inside the task is changed from the task list only: Recent is ordered by time.
    showMenu(keep(row.title), sessionMenu(
      [
        // Agent terminals too: a name given here is kept (title_custom) and wins over the Claude session title from then on.
        ['Rename', () => askRename(row.title)],
        ...viewStep(source, task, row),
        ...switchBackendStep(source, task, row),
        ...(recent ? removeStep(source, task.id, row.terminal_id) : []),
      ],
      [
        ...(open ? [['Copy text', () => { closeTerminalMenu(); closeTasks(); uncoverTerminal(); openCopy(); }]] : []),
        ['Remember this', () => askRemember(source, task, row.terminal_id, row.title)],
        ...startCommandSteps(target),
        ...forkStep(source, task, row),
        ['Reopen', () => { closeTerminalMenu(); closeTasks(); uncoverTerminal(); switchTerminal(row); }],
        ...(recent ? [] : sessionSteps(source, task, row.terminal_id)),
      ],
      row.ui === 'chat' ? [] : [['Restart in the working directory', () => void restartTerminal(target), 'danger']],
      [['Delete session', () => void deleteTerminal(target), 'danger']],
    ), { anchor });
    refreshStartCommandMenu(target, () => openTerminalMenu(row, anchor, { recent }));
  }
  // A remote Engine that says what it can do and does not list 'terminal:control' cannot restart or delete a terminal; one that has not said is asked (it answers with an error).
  const controlsTerminals = from => from.key === 'local' || !Array.isArray(from.capabilities) || from.capabilities.includes('terminal:control');
  // The actions of a session of a task that is not selected (a press on its row opens it): Rename, Restart and Delete go to the row's own Engine and task
  // (`target`) and leave the task, the terminal and the socket that are shown alone.
  function openOtherMenu(from, item, entry, anchor, { recent = false } = {}) {
    menuRow = entry;
    const target = menuScope = { from, taskId: item.id, row: entry, taskTitle: item.title };
    const controls = controlsTerminals(from);
    showMenu(keep(entry.title), sessionMenu(
      [
        ['Rename', () => askRename(entry.title)],
        ...viewStep(from, item, entry),
        ...switchBackendStep(from, item, entry),
        ...(recent ? removeStep(from, item.id, entry.terminal_id) : []),
      ],
      [
        ['Remember this', () => askRemember(from, item, entry.terminal_id, entry.title)],
        ...startCommandSteps(target),
        ...forkStep(from, item, entry),
        ...(recent ? [] : sessionSteps(from, item, entry.terminal_id)),
      ],
      controls && entry.ui !== 'chat' ? [['Restart in the working directory', () => void restartTerminal(target), 'danger']] : [],
      controls ? [['Delete session', () => void deleteTerminal(target), 'danger']] : [],
    ), { anchor });
    refreshStartCommandMenu(target, () => openOtherMenu(from, item, entry, anchor, { recent }));
  }
  // ── "Remember this" ("Remember this" in docs/design/usage-time-page.md): a note of the person's own with the time, the task and the session ──
  // From a session's "⋯" (its row) or a task's "⋯": the dialog of the task dialogs chunk
  // (TaskDialogs.jsx `RememberDialog`), saved with POST /api/memories on this page's server. The task and session are named by engine-neutral ids
  // (`<instance id>|<task id>[|<terminal id>]`, usage-beats.mjs), so a note opens its session from any device; a device whose instance id is not
  // known yet saves the note without them. Never the terminal text.
  function askRemember(from, item, terminal, sessionTitle) {
    closeTerminalMenu();
    const instance = from && from.instanceId;
    const task = instance ? `${instance}|${item.id}` : null;
    ui.set({ taskDialog: dialogFor('remember', from, item, { task, session: task && terminal ? `${task}|${terminal}` : null, sessionTitle: sessionTitle || '' }) });
  }
  // The title of a waiting session that the Recent list does not hold, for "Next session that needs you · <name>" (`state.waitNames`, waiting.mjs): read once
  // from its task's sessions (the shown task's own list, else a read).
  const waitAsked = new Set();
  ui.actions.nameWaiting = async next => {
    if (!next || waitAsked.has(next.key)) return;
    const hit = resolveRef(next.ref);
    if (!hit) return;
    waitAsked.add(next.key);
    let rows = isShown(hit.from, hit.item.id) && terminals.length ? terminals : null;
    try { if (!rows) rows = await api('GET', `${hit.from.tasksBase}/${hit.item.id}/terminals`); } catch { waitAsked.delete(next.key); return; }
    const row = (Array.isArray(rows) ? rows : []).find(entry => String(entry.terminal_id) === next.terminalId);
    if (row && row.title) ui.set(state => ({ waitNames: { ...(state.waitNames || {}), [next.key]: row.title } }));
  };
  ui.actions.rememberSave = async text => {
    const dialog = ui.get().taskDialog;
    const note = String(text || '').trim().slice(0, 500);
    if (!dialog || dialog.kind !== 'remember' || dialog.busy || !note) return;
    patchDialog({ busy: true, error: '' });
    try {
      await api('POST', '/api/memories', { text: note, ...(dialog.task ? { task: dialog.task } : {}), ...(dialog.session ? { session: dialog.session } : {}) });
      ui.set({ taskDialog: null });
      tell('Saved to Memories', 'success');
    } catch (error) { patchDialog({ busy: false, error: `${tr('Could not save the note')}: ${tr(error.message)}` }); }
  };
  // Shows a saved name: in the list of the selected task, or under a task that is not selected. That list is read again too, so that an older read still on
  // its way cannot bring the old name back, and a name the server cleaned up is shown as it was kept.
  async function showRenamed(scope, id, title) {
    if (isSelected(scope)) {
      const entry = terminals.find(candidate => candidate.terminal_id === id);
      if (entry) entry.title = title;
      renderTabs();
      return;
    }
    const ref = taskRef(scope.from, scope.taskId);
    const peek = peeks.get(ref);
    const entry = peek && peek.terminals.find(candidate => candidate.terminal_id === id);
    if (entry) entry.title = title;
    renderTasks();
    const item = findTask(scope.from, scope.taskId);
    if (item && expanded.has(ref)) void loadPeek(scope.from, item);
  }
  // Is the task of this target the selected one, now?
  const isSelected = target => isShown(target.from, target.taskId);
  // Under a confirmation (the one confirm dialog, `ui.confirm`): which session it is, and "Task <task> · <engine>" for a task that is not selected (`default`
  // is a terminal id in every older task); the engine only while several are shown.
  const whichSession = target => {
    const engine = serviceOf(target.from);
    const place = target.taskTitle ? { lead: tr('Task'), raw: engine ? `${target.taskTitle} · ${engine}` : target.taskTitle } : engine ? { raw: engine } : null;
    return [{ raw: target.row.title }, place].filter(Boolean);
  };
  // After a Restart or Delete under a task that is not selected. `removed` ('terminal'): the row goes at once. That list is read again; a read already on its way
  // was sent before this and could bring the row back, so it stops counting. When the task has become the selected one meanwhile, its own read is waiting for the action (`actionsDone`).
  function showPeekChange(target, removed = null) {
    const ref = taskRef(target.from, target.taskId);
    const peek = peeks.get(ref);
    if (peek) {
      if (removed === 'terminal') peek.terminals = peek.terminals.filter(entry => entry.terminal_id !== target.row.terminal_id);
      peek.seq = (peekSeq += 1);
    }
    renderTasks();
    const item = findTask(target.from, target.taskId);
    if (item && expanded.has(ref) && !isSelected(target)) void loadPeek(target.from, item);
  }
  // Ends every view of that terminal of that task in this page, then asks the server. The shown one is only ended when it is the target itself: another task's `default` is another terminal.
  async function controlTerminal(target, action) {
    const { row, from, taskId } = target;
    const wasCurrent = isSelected(target) && row.terminal_id === terminalId;
    if (wasCurrent) disconnect(); // end the view first, so the server closing the shell is not shown as a lost connection
    closeWarm(item => item.key === warmKey(from, taskId, row.terminal_id)); // a hidden warm view of it too
    if (earlySocket && earlySocket.source === from && earlySocket.taskId === taskId && earlySocket.terminalId === row.terminal_id) dropEarlySocket();
    try {
      await trackAction(target, api('POST', `${from.tasksBase}/${taskId}/terminal/control`, { action, terminal_id: row.terminal_id }));
    } catch (error) {
      if (wasCurrent && isSelected(target)) connect();
      throw error;
    }
    return wasCurrent;
  }
  async function restartTerminal(target) {
    if (!await ui.confirm({ title: tr('Restart this session?'), body: [...whichSession(target), tr('This ends the terminal, clears its history and reopens it from the task working directory.')], confirmLabel: tr('Restart'), destructive: true })) return;
    closeTerminalMenu();
    const selected = isSelected(target);
    try {
      await controlTerminal(target, 'restart-workdir');
      if (selected && isSelected(target)) { closeTasks(); switchTerminal(target.row); }
      else showPeekChange(target); // no view is left: the next Open connects to the new shell
    } catch (error) { tell(`Could not restart the terminal: ${error.message}`, 'error'); }
  }
  // "Delete session" ("Delete with Undo" in docs/design/terminals.md): no confirmation. The session leaves every list at once and a capsule "Session deleted" offers Undo
  // for UNDO_MS. Ending a session kills its terminal process, which cannot be undone, so the ENGINE only hides it and deletes it for real when its own, slightly longer
  // time is over (control action `delete-later`; `undo-delete` takes the mark away): it works when this page closes and on every device. An engine that does not list
  // 'terminal:delete-undo' (an older version, a linked engine not updated yet) cannot do that, so for it the question "Delete this session?" is asked as before.
  const UNDO_MS = 8000;
  async function deleteUndoRuns(from) {
    if (from.key === 'local') return true;
    if (!Array.isArray(from.capabilities)) await readInfo(from).catch(() => {});
    return Array.isArray(from.capabilities) && from.capabilities.includes('terminal:delete-undo');
  }
  // The row leaves the lists (this page's own and the Recent list); `restore` puts them back. Answers what undo needs.
  function hideDeleted(target, wasCurrent) {
    const { row } = target;
    const key = ui.recent.key({ sourceKey: target.from.key, taskId: String(target.taskId), terminalId: String(row.terminal_id) });
    const recentEntry = sharedEntry(recentList.find(item => ui.recent.key(item) === key));
    changeRecent(target, row.terminal_id, null);
    const undo = { recentEntry, at: -1, opened: null };
    if (!isSelected(target)) { showPeekChange(target, 'terminal'); return undo; }
    undo.at = terminals.findIndex(item => item.terminal_id === row.terminal_id);
    terminals = terminals.filter(item => item.terminal_id !== row.terminal_id);
    // The next session in the task's list opens (the one before it when the deleted one was the last), not the first.
    if (wasCurrent && terminals.length) {
      const next = terminals[Math.max(0, Math.min(undo.at, terminals.length - 1))];
      switchTerminal(next);
      closeTasks();
      undo.opened = next.terminal_id;
    } else {
      if (wasCurrent) showNoTerminal();
      renderTabs();
    }
    return undo;
  }
  async function undoDelete(target, wasCurrent, hidden) {
    const { row, from, taskId } = target;
    try {
      await trackAction(target, api('POST', `${from.tasksBase}/${taskId}/terminal/control`, { action: 'undo-delete', terminal_id: row.terminal_id }));
    } catch (error) {
      tell(`${tr('Could not undo')}: ${tr(error.status === 404 ? 'The session is already deleted' : error.message)}`, 'error');
      return;
    }
    if (hidden.recentEntry && PageState) PageState.noteRecent([hidden.recentEntry]); // the times come back as they were
    if (!isSelected(target)) { showPeekChange(target); return; }
    if (!terminals.some(item => item.terminal_id === row.terminal_id)) terminals.splice(hidden.at < 0 ? terminals.length : Math.min(hidden.at, terminals.length), 0, row);
    // Back to it only when the person has not gone anywhere else since: the session the delete opened by itself, or none.
    if (wasCurrent && (!terminalId || terminalId === hidden.opened)) { switchTerminal(row); closeTasks(); }
    else renderTabs();
  }
  // ── The scheduled tasks bound to what is deleted ("Deleting a session" in docs/design/attention-prompt-schedules.md) ──
  // Before a session is deleted, or a task is deleted or archived, the page asks the engine that keeps the tasks `GET .../attention/bound` (the prompt schedules
  // that send to it), at most BOUND_LIMIT_MS: this machine's route (which goes to the main engine when there is one) and, for a session of another engine, that
  // engine's own through the proxy (an older one answers 501 and has none). A failed or late answer is never taken as "none": the question then says it could not check.
  const attentionBaseOf = from => (from === LOCAL ? '/api/attention' : `${from.activityBase}/attention`);
  async function boundAsk(from, query) {
    const bound = ui.boundSchedules;
    const bases = [...new Set(['/api/attention', attentionBaseOf(from)])];
    const asks = bases.map(base => api('GET', bound.boundPath(base, query)).then(answer => ({ base, items: answer && Array.isArray(answer.items) ? answer.items : [] }), error => {
      if (error && error.status === 501) return { base, items: [] }; // an engine without the route has no such schedule
      throw error;
    }));
    let timer = null;
    const limit = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), bound.BOUND_LIMIT_MS); });
    try {
      const answers = await Promise.race([Promise.all(asks), limit]);
      return { items: bound.mergeBound(answers), failed: false };
    } catch { return { items: [], failed: true }; } finally { clearTimeout(timer); }
  }
  // The question before a delete or an archive: `kind` 'session' | 'task-delete' | 'task-archive'. -> { go: false } (Cancel), { go: true, paused: n } (the schedules
  // were paused first when the person chose "Pause them and ..."), or { go: true, asked: true/false } when nothing was bound. `lead`: the lines that name the session or task.
  async function boundGate(kind, from, query, lead) {
    const bound = ui.boundSchedules;
    const found = await boundAsk(from, query);
    const question = bound.boundQuestion(kind, { items: found.items, failed: found.failed, lead, say: tr });
    if (!question) return { go: true, paused: 0, asked: false };
    const answer = await ui.confirm(question);
    if (!answer) return { go: false };
    if (answer !== 'extra') return { go: true, paused: 0, asked: true };
    let paused = 0;
    for (const item of found.items) {
      if (item.paused) continue;
      try { await api('POST', `${item.base}/${encodeURIComponent(item.id)}/pause`, { reason: bound.PAUSE_REASON }); paused += 1; }
      catch (error) { tell(`${tr('Could not pause the scheduled task')} ${keep(item.title)}: ${error.message}`, 'error'); }
    }
    return { go: true, paused, asked: true };
  }
  const sessionInstance = from => from.instanceId || '';
  async function deleteTerminal(target) {
    const { row } = target;
    const bound = ui.boundSchedules;
    const gate = await boundGate('session', target.from, { sessions: [bound.sessionKey(sessionInstance(target.from), target.taskId, row.terminal_id)] }, whichSession(target));
    if (!gate.go) return;
    if (await deleteUndoRuns(target.from)) {
      closeTerminalMenu();
      let wasCurrent;
      try { wasCurrent = await controlTerminal(target, 'delete-later'); }
      catch (error) { tell(`Could not delete the terminal: ${error.message}`, 'error'); return; }
      const hidden = hideDeleted(target, wasCurrent);
      // Undo brings the session back, not the schedules that were paused: the notice says so.
      ui.notify(bound.pausedNote(gate.paused, tr), 'info', { action: { label: 'Undo', run: () => void undoDelete(target, wasCurrent, hidden) }, ms: UNDO_MS });
      return;
    }
    if (!gate.asked && !await ui.confirm({ title: tr('Delete this session?'), body: [...whichSession(target), tr('It ends the programs in it. Its terminal and the history on this page are removed.')], confirmLabel: tr('Delete'), destructive: true })) return;
    closeTerminalMenu();
    try {
      const wasCurrent = await controlTerminal(target, 'delete');
      changeRecent(target, row.terminal_id, null);
      if (!isSelected(target)) { showPeekChange(target, 'terminal'); return; }
      const at = terminals.findIndex(item => item.terminal_id === row.terminal_id);
      terminals = terminals.filter(item => item.terminal_id !== row.terminal_id);
      // The next session in the task's list opens (the one before it when the deleted one was the last), not the first.
      if (wasCurrent && terminals.length) { switchTerminal(terminals[Math.max(0, Math.min(at, terminals.length - 1))]); closeTasks(); }
      else {
        if (wasCurrent) showNoTerminal();
        renderTabs();
      }
    } catch (error) { tell(`Could not delete the terminal: ${error.message}`, 'error'); }
  }
  ui.actions.menuRun = index => { const run = menuRuns[index]; if (run && !(ui.get().menu || {}).busy) run(); }; // nothing more while a new terminal is being made
  ui.actions.menuCancel = closeTerminalMenu;
  // "<Backend> key missing", one line in the New session dialog (`menu.keyMissing`: the backend id, NewSessionDialog): a press on a backend clears it; Open settings
  // goes to Settings → DeepSeek or Settings → GLM (the New session dialog closes; nothing was created).
  ui.actions.menuKeySettings = () => { const backend = (ui.get().menu || {}).keyMissing; closeTerminalMenu(); closeTasks(); ui.actions.openSettings(backend === 'glm' ? 'glm' : 'deepseek'); };
  // ── Switch backend ("Switch backend" in docs/design/agent-backends.md): a running Claude session continues on Official, DeepSeek or GLM ──
  // The dialog is `state.backendSwitch` (BackendSwitch.jsx, App.jsx); its rules are `ui.backendSwitch` (entry.jsx: agent-backend.mjs and backend-switch.mjs). Two ways
  // in: its blue tag and the menu of a session row (this task's or another task's). The routes are the terminal's own
  // (`GET …/terminals/:id/backends`, `POST …/backend`, through the proxy for a linked engine); the server starts the new shell itself, so after an answer this page
  // only reads the list again and connects.
  const BACKEND_NAMES = { official: 'Official', deepseek: 'DeepSeek', glm: 'GLM' };
  let backendSwitchSeq = 0;
  const hasBackends = row => Boolean(row) && row.agent === 'claude' && row.ui !== 'chat';
  // The menu entry of a session row: only a Claude session; off when the engine's `/info` was read and lists no `terminal:backend-switch`. An entry that is off says why
  // in its own label (the session header's More menu used to have the reason as a second line; its row menu has one line per entry).
  const switchBackendStep = (from, item, row) => {
    if (!hasBackends(row)) return [];
    const off = Array.isArray(from.capabilities) && !ui.backendSwitch.switchRuns(from);
    return [[off ? `Switch backend: ${from.label || 'This engine'} needs an update first` : 'Switch backend…', () => openBackendSwitch(from, item, row), null, false, null, off]];
  };
  // The same for the fork entry: off when the engine's `/info` was read and lists no `terminal:fork`.
  const forkStep = (from, item, row) => {
    if (!hasBackends(row)) return [];
    const off = Array.isArray(from.capabilities) && !ui.backendSwitch.forkRuns(from);
    return [[off ? `Fork to another backend: ${from.label || 'This engine'} needs an update first` : 'Fork to another backend…', () => openBackendSwitch(from, item, row, 'fork'), null, false, null, off]];
  };
  const patchBackendSwitch = (seq, patch) => {
    const now = ui.get().backendSwitch;
    if (now && now.seq === seq) ui.set({ backendSwitch: { ...now, ...(typeof patch === 'function' ? patch(now) : patch) } });
  };
  function openBackendSwitch(from, item, row, mode = 'switch') {
    if (!hasBackends(row) || !item) return;
    closeTerminalMenu();
    const rules = ui.backendSwitch;
    const seq = (backendSwitchSeq += 1);
    const base = `${from.tasksBase}/${item.id}/terminals/${encodeURIComponent(row.terminal_id)}`;
    ui.set({ backendSwitch: {
      seq, mode, sourceKey: from.key, taskId: String(item.id), terminalId: String(row.terminal_id), base, agent: row.agent, name: row.title || '', taskTitle: item.title || '',
      engine: from.key === 'local' ? '' : from.label || '', blocked: [], info: null, loadError: '', picked: undefined, busy: '', error: '', busyState: '',
    } });
    void (async () => {
      try {
        if (from.key !== 'local' && !Array.isArray(from.capabilities)) await readInfo(from).catch(() => {}); // an engine not read yet: its capabilities decide the rows
        if (Array.isArray(from.capabilities) && mode === 'fork' && !rules.forkRuns(from)) throw Object.assign(new Error('Unsupported'), { data: { error: 'FORK_UNSUPPORTED' } });
        if (Array.isArray(from.capabilities) && !rules.switchRuns(from)) throw Object.assign(new Error('Unsupported'), { data: { error: 'BACKEND_SWITCH_UNSUPPORTED' } });
        const info = await api('GET', `${base}/backends`);
        if (!info || !Array.isArray(info.options)) throw new Error('The engine sent no backends');
        const known = Array.isArray(from.capabilities);
        const blocked = known ? ['deepseek', 'glm'].filter(id => !rules.pairRuns(from, row.agent, id)) : [];
        // A fork starts on the first other backend that can be used (an Official session: DeepSeek); a switch starts on the current one.
        const usable = { ...info, options: info.options.map(option => (option.id && blocked.includes(option.id) ? { ...option, available: false } : option)) };
        patchBackendSwitch(seq, { info, blocked, picked: mode === 'fork' ? rules.forkDefault(usable) : info.current || 'official' });
      } catch (error) {
        patchBackendSwitch(seq, { loadError: rules.failureText(error) ? tr(rules.failureText(error)) : `${tr('Could not load the backends')}: ${tr(error.message)}` });
      }
    })();
  }
  ui.actions.openBackendFork = () => {
    const row = task && terminalId ? terminals.find(entry => entry.terminal_id === terminalId) : null;
    if (row) openBackendSwitch(source, task, row, 'fork');
  };
  ui.actions.openBackendSwitch = () => {
    const row = task && terminalId ? terminals.find(entry => entry.terminal_id === terminalId) : null;
    if (row) openBackendSwitch(source, task, row);
  };
  ui.actions.backendSwitchPick = id => {
    const now = ui.get().backendSwitch;
    if (!now || now.busy || !now.info) return;
    ui.set({ backendSwitch: { ...now, picked: id ? String(id) : 'official', error: '' } });
  };
  ui.actions.backendSwitchClose = () => { const now = ui.get().backendSwitch; if (now && !now.busy) ui.set({ backendSwitch: null }); };
  // "Add key": a provider with no key opens its own group (Settings → DeepSeek or Settings → GLM). Nothing was changed on the session.
  ui.actions.backendSwitchAddKey = id => { const now = ui.get().backendSwitch; if (!now || now.busy) return; ui.set({ backendSwitch: null }); closeTasks(); ui.actions.openSettings(id === 'glm' ? 'glm' : 'deepseek'); };
  // The tag of the session in the Recent list follows the switch (the explicit 'official' clears it on every device); the session's own entry only.
  function changeRecentBackend(target, terminal, backend) {
    const key = ui.recent.key({ sourceKey: target.from.key, taskId: String(target.taskId), terminalId: String(terminal) });
    const old = recentList.find(entry => ui.recent.key(entry) === key);
    const value = backend || 'official';
    if (!old || old.backend === value || (!old.backend && !backend)) return;
    const updated = { ...old, backend: value };
    recentList = recentList.map(entry => (entry === old ? updated : entry));
    const shared = sharedEntry(updated);
    if (shared && PageState) PageState.noteRecent([shared]);
    publishRecent();
  }
  // The fork ("Fork" in docs/design/agent-backends.md): POST …/terminals { agent, backend?, fork_from } makes a NEW terminal in the same task that runs a copy of the
  // conversation; the shown session is not touched (no disconnect, no restart). The new one is opened like any other session.
  async function forkGo(dialog, from, body, label) {
    const seq = dialog.seq;
    const { taskId } = dialog;
    try {
      const row = await api('POST', `${from.tasksBase}/${taskId}/terminals`, body);
      if (!row || !row.terminal_id) throw new Error('The engine returned no terminal');
      const shownTask = isShown(from, taskId);
      if (shownTask && !terminals.some(entry => entry.terminal_id === row.terminal_id)) terminals.push(row);
      const now = ui.get().backendSwitch;
      if (now && now.seq === seq) ui.set({ backendSwitch: null });
      closeTerminalMenu();
      if (shownTask) renderTabs();
      ui.actions.openRow(taskRef(from, taskId), { kind: 'terminal', id: row.terminal_id });
      tell(tr(`Forked to ${label}`), 'success');
    } catch (error) {
      const text = ui.backendSwitch.failureText(error) || (error.data && typeof error.data.message === 'string' && error.data.message) || error.message;
      patchBackendSwitch(seq, { busy: '', error: `${tr('Could not fork')}: ${tr(text)}` });
    }
  }
  ui.actions.backendSwitchGo = async () => {
    const dialog = ui.get().backendSwitch;
    if (!dialog || dialog.busy || !dialog.info) return;
    const { decision, options } = ui.backendSwitch.switchView(dialog, ui.get().terminalActivity);
    if (!decision.canSwitch) return;
    const from = sources.find(item => item.key === dialog.sourceKey) || (dialog.sourceKey === 'local' ? LOCAL : null);
    if (!from) return;
    const seq = dialog.seq;
    const chosen = options.find(option => (option.id || 'official') === (decision.body.backend || 'official'));
    const label = (chosen && chosen.label) || BACKEND_NAMES[decision.body.backend || 'official'];
    patchBackendSwitch(seq, { busy: label, error: '' });
    if (dialog.mode === 'fork') { await forkGo(dialog, from, decision.body, label); return; }
    const { taskId, terminalId: id } = dialog;
    const target = { from, taskId, row: { terminal_id: id } };
    // Every view of that terminal ends first (as Restart does), so the old shell closing is not shown as a lost connection and nothing reconnects into the shell the
    // server is about to start; a refused or failed switch connects it again.
    const wasCurrent = isShown(from, taskId) && String(terminalId) === id;
    if (wasCurrent) disconnect();
    closeWarm(item => item.key === warmKey(from, taskId, id));
    if (earlySocket && earlySocket.source === from && String(earlySocket.taskId) === taskId && earlySocket.terminalId === id) dropEarlySocket();
    const back = () => { if (wasCurrent && isShown(from, taskId) && String(terminalId) === id) connect(); };
    let answer;
    try {
      answer = await trackAction(target, api('POST', `${dialog.base}/backend`, decision.body));
    } catch (error) {
      back();
      const code = ui.backendSwitch.errorCode(error);
      if (code === 'AGENT_BUSY') { patchBackendSwitch(seq, { busy: '', error: '', busyState: error.data && error.data.state === 'waiting' ? 'waiting' : 'running' }); return; }
      const text = ui.backendSwitch.failureText(error) || (error.data && typeof error.data.message === 'string' && error.data.message) || error.message;
      patchBackendSwitch(seq, { busy: '', error: `${tr('Could not switch')}: ${tr(text)}` });
      if (code === 'BACKEND_SWITCH_FAILED') { if (isShown(from, taskId)) void refreshTerminals(); } // the server put the row back on its old backend
      return;
    }
    const next = answer && answer.backend ? answer.backend : null;
    const setBackend = rows => { const row = (rows || []).find(entry => entry.terminal_id === id); if (row) { if (next) row.backend = next; else delete row.backend; } };
    if (isShown(from, taskId)) setBackend(terminals);
    const peek = peeks.get(taskRef(from, taskId));
    if (peek) setBackend(peek.terminals);
    changeRecentBackend(target, id, next);
    const now = ui.get().backendSwitch;
    if (now && now.seq === seq) ui.set({ backendSwitch: null });
    tell(tr(`Now on ${BACKEND_NAMES[next || 'official']}`), 'success');
    if (isShown(from, taskId)) {
      renderTabs();
      back();
      void refreshTerminals(); // the list is read again: the row, its tag and its name as the server has them now
    } else showPeekChange(target);
  };
  ui.actions.menuName = value => { newName = String(value || ''); };
  ui.actions.menuCommand = value => { newCommand = String(value || ''); };
  ui.actions.menuNameSubmit = () => { const run = menuRuns[menuCreate]; if (run) run(); };
  // Enter on the highlighted choice of the New session dialog (from the name field or from the choice itself): a new session of that kind, with the typed name.
  ui.actions.menuPick = index => { const run = menuQuick[index]; if (run && !(ui.get().menu || {}).busy) run(); };
  ui.actions.menuRename = async value => {
    const row = menuRow;
    const scope = menuScope;
    const title = String(value || '').trim();
    if (!scope) return;
    const base = `${scope.from.tasksBase}/${scope.taskId}`;
    if (!row || !title) return;
    try {
      const renamed = await api('PATCH', `${base}/terminals/${encodeURIComponent(row.terminal_id)}`, { title });
      closeTerminalMenu();
      changeRecent(scope, row.terminal_id, (renamed && renamed.title) || title);
      await showRenamed(scope, row.terminal_id, (renamed && renamed.title) || title);
    } catch (error) { tell(`Could not rename the terminal: ${error.message}`, 'error'); }
  };
  // The name of the current terminal in small text under the task name.
  function renderSessionName() {
    let name = '';
    const current = terminalId ? terminals.find(entry => entry.terminal_id === terminalId) : null;
    const agent = (current && current.agent) || null; // the kind of the current terminal, as the task list shows it: picks the saved commands presets
    if (ui.get().terminalAgent !== agent) ui.set({ terminalAgent: agent });
    const backend = (current && ui.backend.backendOf(current)) || null; // the API a Claude terminal runs on ('deepseek' or 'glm'): the header's blue tag, a button that opens Switch backend
    if (ui.get().terminalBackend !== backend) ui.set({ terminalBackend: backend });
    // The terminal shown.
    const target = task && terminalId ? { sourceKey: source.key, taskId: task.id, terminalId: String(terminalId) } : null;
    const shownBefore = ui.get().shownTarget || null;
    if (JSON.stringify(shownBefore) !== JSON.stringify(target)) ui.set({ shownTarget: target });
    noteShown(target, current); // the recent sessions of the switcher
    syncLink(); // the lost-connection banner follows the shown session
    if (drafts && (!target || current)) drafts.bind(target && { ident: sharedEntry({ ...target, title: '' }), pageKey: ui.recent.key(target) }); // its draft
    if (terminalId) {
      const row = terminals.find(entry => entry.terminal_id === terminalId);
      name = (row && row.title) || '';
    }
    if (ui.get().sessionName !== name) ui.set({ sessionName: name });
    viewer?.sync();
    if (ui.actions.syncNaming) ui.actions.syncNaming(); // a terminal that asks for a name opens its dialog when it is shown
  }
  function renderTabs() { renderTasks(); renderSessionName(); }

  // ── Session: a plain terminal, a Claude session of the task directory (new or resumed), or a shell notebook ──
  // The kinds of the first list in their order; New Terminal comes after the agents, the shell notebook ("Shell notebook: the page" in
  // docs/design/shell-notebook-page.md) after New Terminal. A kind's caption (`KIND_NOTES`) is its second line.
  const SESSION_KINDS = [['claude', 'Claude session'], ['notebook', 'Shell notebook']];
  const AFTER_TERMINAL = new Set(['notebook']);
  const KIND_NOTES = { notebook: 'cells that share one shell' };
  // An agent that came after the first Engines: offered only on an Engine whose `/info` lists its capability (this machine always runs it). An older Engine
  // would start a plain shell for it, so the row is greyed with "<engine> needs an update first" ("Session menu" in docs/design/page-task-list.md).
  const AGENT_CAPABILITY = { notebook: 'terminal:notebook' };
  const runsAgent = (from, agent) => !AGENT_CAPABILITY[agent] || from.key === 'local' || Boolean(Array.isArray(from.capabilities) && from.capabilities.includes(AGENT_CAPABILITY[agent]));
  // Whether a new Claude session of this engine starts in the chat view ("The session kind" in docs/design/claude-chat-page.md). Else: in the terminal.
  const chatRuns = from => from.key === 'local' || Boolean(Array.isArray(from.capabilities) && from.capabilities.includes('terminal:claude-chat'));
  // The time an earlier session was last used, on the second line of its row in a sub-list: "11-22 18:40" (local time), '' without a time.
  const two = value => String(value).padStart(2, '0');
  const sessionTime = at => {
    const date = new Date(Number(at));
    return Number(at) > 0 && Number.isFinite(date.getTime()) ? `${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}` : '';
  };
  // The New session dialog (`NewSessionDialog` in TaskDrawer.jsx). sub: null for the first list (Claude session, New Terminal), else the
  // label of the sub-list shown (Claude session: New Claude session, the earlier sessions, Back). The dialog names the task and, when it is not on this machine, its service.
  function showSessionMenu(sub, items, { same = false, chips = false } = {}) {
    const hit = resolveRef(menuTask);
    if (!same) menuList += 1;
    // defaultName: the name a session made now gets when none is typed (the field's hint); none for the notebook list (its name is a file name) and for a task without a name.
    const defaultName = sub === 'Shell notebook' || !hit ? '' : ui.sessionName.defaultName(hit.item.title);
    // notebookName: what the server calls a notebook made now with no name ("Notebook N", N the task's sessions and one; routes/terminal.js), for the field's hint.
    const notebookName = () => (hit && isShown(hit.from, hit.item.id) ? `Notebook ${terminals.length + 1}` : '');
    const extra = { sub, taskTitle: hit ? hit.item.title : '', defaultName, notebookName: notebookName(), service: hit ? serviceOf(hit.from) : null, busy: false, error: '', startCommand: startCommandState(hit ? hit.from : source), list: menuList, backend: chips ? chosenBackend() : null };
    showMenu(tr(sub || 'New session'), items, { naming: true, extra });
    const list = menuList;
    terminalsLoaded.then(() => { // the sessions of the task may still be on their way when the dialog opens
      const menu = ui.get().menu;
      if (menu && menu.naming && menu.list === list && menu.notebookName !== notebookName()) ui.set({ menu: { ...menu, notebookName: notebookName() } });
    }, () => {});
  }
  // Whether the task's Engine can persist a start command (capability `terminal:start-command`; this machine always can): { on, note }. An older Engine
  // may only run it once, so the field is disabled with a note; while a remote Engine has not said what it can do, it is disabled
  // without one (its `/info` is read and the list drawn again).
  function startCommandState(from) {
    if (from.key === 'local') return { on: true, note: '' };
    const known = Array.isArray(from.capabilities);
    const on = known && from.capabilities.includes('terminal:start-command');
    return { on, note: known && !on ? tr('This computer needs an update to run a command at start') : '' };
  }
  // A press on a kind starts a new session of it at once (with the typed name); `more` gives the row a chevron button that opens the earlier sessions of that kind.
  // The first list, in the order of the keyboard choices: Claude session (highlighted first), New Terminal. A press on a session
  // kind opens its sub-list; Enter on the highlighted one (`menuPick`) makes a new session of that kind at once, as "New Claude session" in the sub-list does.
  // A kind the task's Engine cannot run (`runsAgent`) is a greyed row that is not a choice. While a remote Engine has not said what it can do, its `/info` is
  // read once and the list drawn again (still the same list: not after Back, a sub-list or closing).
  function openSessionMenu() { showSessionKinds(true); }
  const chosenBackend = () => { if (newBackend === null) newBackend = ui.backend.readChoice(); return newBackend; };
  // The first list under the chip chosen (`newBackend`): the Claude row carries the backend's tag and caption, and is greyed on an engine that cannot run the pair
  // (`pairRuns`). `same`: a redraw of the list on screen (a chip was pressed, the engine's
  // `/info` came) that keeps the highlighted choice.
  function showSessionKinds(ask, same = false) {
    menuRow = null;
    const hit = resolveRef(menuTask);
    const from = hit ? hit.from : source;
    const known = from.key === 'local' || Array.isArray(from.capabilities);
    const choice = chosenBackend();
    const kind = ([name, label]) => {
      const agent = name;
      // The backend of the Claude row is its segmented control: no tag and no caption of its own.
      const note = KIND_NOTES[name] || (name === 'claude' && chatRuns(from) ? 'Opens in chat' : '');
      const caption = note ? tr(note) : '';
      const mark = { icon: name };
      if (!runsAgent(from, name)) return [label, null, null, false, null, true, { ...mark, note: known ? tr(`${keep(sourceName(from))} needs an update first`) : caption }];
      if (!ui.backend.rowRuns(from, agent, choice)) return [label, null, null, false, null, true, { ...mark, note: known ? tr(`${keep(sourceName(from))} needs an update first`) : caption }];
      return [label, () => void openAgentSessions(name, label), null, false, () => void startSession(ui.backend.createOptions(agent, choice)), false, { ...mark, note: caption, more: true }];
    };
    showSessionMenu(null, [
      ...SESSION_KINDS.filter(([agent]) => !AFTER_TERMINAL.has(agent)).map(kind),
      ['New Terminal', () => void startSession({}), null, false, () => void startSession({}), false, { icon: 'shell' }],
      ...SESSION_KINDS.filter(([agent]) => AFTER_TERMINAL.has(agent)).map(kind),
    ], { same, chips: true });
    if (known || !ask) return;
    const shown = ui.get().menu;
    readInfo(from).catch(() => { /* an offline Engine: the rows stay greyed */ }).finally(() => { if (ui.get().menu === shown) showSessionKinds(false, true); });
  }
  // A press on a chip (or ←→ in the dialog): the first list is drawn again under that backend. Nothing is remembered until a session is created.
  ui.actions.menuBackend = choice => {
    const menu = ui.get().menu;
    if (!menu || !menu.naming || menu.busy || menu.sub || !ui.backend.CHOICES.includes(choice)) return;
    newBackend = choice;
    showSessionKinds(false, true);
  };
  ui.actions.openSessionMenu = openSessionMenu;
  // A choice of the New session dialog. The dialog stays while the terminal is made (busy: nothing in it can be pressed and it cannot be closed), shows a failure in
  // place, and closes when the terminal is there; the new terminal opens and the phone's task sheet closes, as before.
  async function startSession(options) {
    const menu = ui.get().menu;
    if (!menu || !menu.naming || menu.busy) return;
    // No name typed: a new session is named "<task name> <date>" ("The default name of a new session" in docs/design/page-task-list.md); the server keeps it like a typed name. An earlier session continued, a fork and a notebook keep their own names.
    const taskHit = resolveRef(menuTask);
    const title = takeName() || (ui.sessionName.takesDefault(options) ? ui.sessionName.defaultName(taskHit ? taskHit.item.title : '') : '');
    const command = options.agent ? '' : newCommand.trim(); // only a plain terminal runs an initial command
    const run = (creating += 1);
    const patchMenu = patch => ui.set(state => ({ menu: state.menu && { ...state.menu, ...patch } }));
    patchMenu({ busy: true, error: '', keyMissing: null });
    let made = false;
    let failure = null;
    const replace = replaceOnCreate; // read now: `closeTerminalMenu` below clears it
    try { made = await createTerminal({ ...options, ...(title ? { title } : {}), ...(command ? { command } : {}) }); } catch (error) { failure = error; }
    if (run !== creating) return; // the dialog was closed meanwhile (another task was selected, the task left the list)
    // No key for the backend: the line "DeepSeek key missing" instead of the generic failure (409 DEEPSEEK_KEY_MISSING); nothing was created.
    if (failure && ui.backend.keyMissingBackend(failure)) { patchMenu({ busy: false, error: '', keyMissing: ui.backend.keyMissingBackend(failure) }); return; }
    if (failure) { patchMenu({ busy: false, error: tr(ui.backend.failureText(failure) || `Could not create the terminal: ${failure.message}`) }); return; }
    if (made && command && typeof ui.actions.startCommandUsed === 'function') ui.actions.startCommandUsed(command); // the Recent menu (start-commands.mjs)
    // A Claude session made from a chip row (not an earlier session): its chip is the one the dialog opens on next time, on every device.
    if (made && ui.backend.AGENTS.includes(options.agent) && !options.session_id && newBackend !== null) ui.backend.writeChoice(newBackend);
    closeTerminalMenu();
    if (made) { closeTasks(); uncoverTerminal(); }
    if (made && replace) replaceRecent(replace);
  }
  // A session made through the fan's New session replaces the one shown at the press in Recent ("Recent sessions (h5.js)" in docs/design/shared-page-state.md): the
  // old entry gets a tombstone (so every device and engine drops it), the session itself stays in its task. The new session was noted by `noteShown` already.
  function replaceRecent(oldKey) {
    const gone = ui.recent.replaced(recentList, oldKey, shownKey());
    const entry = gone && sharedByKey().get(ui.recent.key(gone));
    if (!entry || !PageState) return;
    PageState.noteRecent([{ ...entry, gone: true }]); // it publishes again (the list without it)
  }
  // The "+" of any task (`opts.replaceCurrent`: the fan's button, see `replaceOnCreate`): a task that is not shown is selected first (the phone's sheet stays open), then the New session dialog adds a session to it.
  ui.actions.addSession = (ref, opts = {}) => {
    const hit = resolveRef(ref);
    if (!hit) return;
    const { from, item } = hit;
    const own = taskRef(from, item.id);
    const replace = opts && opts.replaceCurrent ? shownKey() : null; // before a task is selected: the session shown at the press
    if (!isShown(from, item.id)) selectTask(from, item, null, { stay: true });
    else if (!expanded.has(own)) { expanded.add(own); renderTasks(); } // as for a task that is not selected: its sessions are listed, so the new one is seen there
    menuTask = own;
    newName = ''; // a new dialog starts with an empty name
    newCommand = '';
    openSessionMenu();
    replaceOnCreate = replace;
  };

  // ── Mind maps (public/js/mindmap.js): a full-window view over the terminal, independent of the tasks; the terminal stays connected underneath ──
  const mindmapView = $('h5-mindmap');
  const MAP_GRIP = 24; // px: the grip strip under the mind map layer (MindmapLayer.jsx)
  // The services whose maps the view lists: the same ones, in the same order, as the task list (a device hidden from the list is left out). Until the
  // services and what is hidden are known, none: the view says "Loading…", so a hidden device's maps never flash by.
  const mindmapSources = () => (listReady ? listedSources() : []).map(from => ({ key: from.key, label: sourceName(from), base: from.mindmapBase, online: from.status !== 'offline', instanceId: from.instanceId || null }));
  function syncMindmapSources() {
    const list = mindmapSources();
    const text = JSON.stringify(list);
    // `publishSources` runs on every selection; a view hears only of a real change
    if (mindmap && text !== mindmapSourcesSent) { mindmapSourcesSent = text; mindmap.setSources(list); }
  }
  // A phone's full-window views end above the Listen mini player bar (ListenDock.jsx) while a mix is loaded.
  const listenSpace = () => {
    const listen = isWide() ? null : document.getElementById('h5-listen-dock');
    return listen ? listen.getBoundingClientRect().height : 0;
  };
  // The same height rule as fitViewport: visualViewport.height is believed only while something that raises a keyboard is focused (iOS Home Screen apps report wrong small heights).
  function fitMindmapView() {
    const viewport = window.visualViewport;
    const offset = viewport ? viewport.offsetTop : 0;
    const visible = viewport ? offset + viewport.height : window.innerHeight;
    const typing = pointerMode() || keyboardOpen || raisesKeyboard(document.activeElement);
    const bottom = (typing ? visible : Math.max(visible, window.innerHeight)) - listenSpace();
    // The mind maps are a top layer ("The layers" in docs/design/page-navigation.md). Phone: at most 88% of the window high, less when the keyboard or the Listen mini bar takes room,
    // and a grip strip under it (MindmapLayer.jsx; `--h5-map-height` is the box's height, the grip lies right under it). Computer: the whole height, the same rectangle as the
    // Prototypes layer (TopLayer.jsx `full`), so the height is left to CSS and follows a resized window and the Listen mini bar by itself; no grip.
    const room = Math.max(0, bottom - offset);
    // While the keyboard is open the view takes the whole visible room (the bar and the edited topic stay above it), without the grip.
    const keys = !pointerMode() && keyboardOpen;
    if (isWide() && !keys) {
      mindmapView.style.top = '0px';
      mindmapView.style.height = 'calc(100% - var(--h5-listen-bar, 0px))';
      document.documentElement.style.removeProperty('--h5-map-height');
    } else {
      const grip = isWide() ? 0 : MAP_GRIP;
      const height = keys ? room : Math.max(0, Math.min(room - grip, Math.round(window.innerHeight * 0.88) - grip));
      mindmapView.style.top = `${offset}px`;
      mindmapView.style.height = `${height}px`;
      document.documentElement.style.setProperty('--h5-map-height', `${height}px`);
    }
    mindmapView.style.zIndex = isWide() ? '1200' : '1250'; // a computer: the level of the other panels (the theme's drawer)
    mindmapView.toggleAttribute('data-keyboard', !pointerMode() && keyboardOpen);
  }
  // A top layer ("The layers" in docs/design/page-motion.md): the view slides down from the top, and once closed it slides back up quickly, inert, before it
  // is taken away (the state has changed at once). `mindmapLeaving` ends that fade at once when the view opens again meanwhile.
  let mindmapLeaving = null;
  function closeMindmaps() {
    if (!mindmap) return;
    const view = mindmap;
    mindmap = null;
    window.visualViewport?.removeEventListener('resize', fitMindmapView);
    window.visualViewport?.removeEventListener('scroll', fitMindmapView);
    window.removeEventListener('resize', fitMindmapView);
    const finish = () => {
      if (mindmapLeaving === finish) mindmapLeaving = null;
      view.destroy();
      if (mindmap) return; // opened again meanwhile: the view is the new one's
      if (window.TAMotion && window.TAMotion.panelClear) window.TAMotion.panelClear(mindmapView);
      mindmapView.inert = false;
      mindmapView.hidden = true;
      mindmapView.style.height = mindmapView.style.top = mindmapView.style.transform = mindmapView.style.transition = '';
      document.documentElement.style.removeProperty('--h5-map-height');
    };
    const leave = () => {
      // The view goes back up: a computer's panel or a phone's layer.
      const out = window.TAMotion && (isWide() ? window.TAMotion.panelOut : window.TAMotion.layerOut);
      const going = out ? out(mindmapView) : null;
      if (going) { mindmapView.inert = true; mindmapLeaving = finish; going.onfinish = going.oncancel = () => { if (mindmapLeaving === finish) finish(); }; } else finish();
    };
    mindmapView.inert = true;
    mindmapLeaving = finish;
    ui.set(state => ({ mindmapLayers: [], ...(state.app && state.app.id === 'maps' ? { app: null } : {}) }));
    // Whether another panel takes its place is known once the whole action has run (a change of app is two steps): then the view stays still under the new
    // one until that has arrived.
    queueMicrotask(() => {
      if (mindmapLeaving !== finish) return;
      const state = ui.get();
      const replaced = isWide() && (state.settingsOpen || state.app || (state.attention && state.attention.open));
      if (replaced && window.TAMotion && window.TAMotion.panelHold) window.TAMotion.panelHold(mindmapView, () => { if (mindmapLeaving === finish) finish(); }); else leave();
    });
  }
  ui.actions.closeMindmaps = () => { if (mindmap) { void mindmap.flush(); closeMindmaps(); } }; // the rail's other destinations (a waiting save is sent)
  function openMindmaps() {
    if (mindmap) return;
    if (!isWide()) closeTasks();
    if (mindmapLeaving) mindmapLeaving(); // the last view's way out ends now
    mindmapView.inert = false;
    mindmapView.hidden = false;
    window.visualViewport?.addEventListener('resize', fitMindmapView);
    window.visualViewport?.addEventListener('scroll', fitMindmapView);
    // A plain window resize (dragging the window's edge, no keyboard involved) does not reliably raise `visualViewport`'s own
    // `resize` event on every engine (`fitViewport` and `refitBox` keep the same fallback); without it a computer's window
    // made smaller after the layer opened left `--h5-map-height` at its old, larger pixel value (the user's report, 2026-12-16).
    window.addEventListener('resize', fitMindmapView);
    const list = mindmapSources();
    mindmapSourcesSent = JSON.stringify(list);
    const menuHost = document.createElement('span');
    menuHost.className = 'mm-nav-host';
    mindmap = MindMap.mount(mindmapView, { start: menuHost, onClose: closeMindmaps, notify: (message, kind, options) => (options ? ui.notify(message, kind || 'info', options) : tell(message, kind)), onLayers: layers => ui.set({ mindmapLayers: layers }), sources: list, tasks: ui.mapTasks, sessions: ui.mapSessions });
    ui.set({ mindmapMenuHost: menuHost });
    openApp('maps');
    fitMindmapView();
    // It comes down from the top: a computer's panel (over the one that was open, if any) or a phone's layer.
    if (isWide() && window.TAMotion && window.TAMotion.panelIn) window.TAMotion.panelIn(mindmapView, { switching: Boolean(ui.panelSwitching && ui.panelSwitching()) });
    else if (window.TAMotion && window.TAMotion.layerIn) window.TAMotion.layerIn(mindmapView);
  }
  ui.actions.openMindmaps = openMindmaps;
  // A map opened at a topic (the way back of a task, and the link ?map=<instance>|<mapId>&topic=<topicId>; "Opening a map at a topic" in
  // docs/design/mind-map-task-links.md). The view's `open` answers false when the map or the topic is not there.
  ui.actions.openMindmap = async ({ instance, map, topic } = {}) => {
    const { appsOn, settingsOpen, attention } = ui.get();
    if (appsOn && !appsOn.includes('maps')) {
      const turnOn = async () => { if (ui.actions.turnOnApp && await ui.actions.turnOnApp('maps')) await ui.actions.openMindmap({ instance, map, topic }); };
      ui.notify(tr('Mind maps is turned off'), 'info', { action: { label: 'Turn on', run: () => void turnOn() } });
      return false;
    }
    if (settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings();
    if (attention && attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
    openMindmaps();
    const view = mindmap;
    if (!view || typeof view.open !== 'function') return false;
    let found = false;
    try { found = await view.open({ instance, map, topic }); } catch { /* the view says what went wrong */ return false; }
    if (found === false && mindmap === view) ui.notifyEvent({ title: tr('This topic is no longer in the mind map'), kind: 'device' });
    return found !== false;
  };
  // ── Shell notebook ("Shell notebook: the page" in docs/design/shell-notebook-page.md): a session row with agent 'notebook' has no terminal. Its view
  // (public/js/notebook.js, the bundle notebook-ui.js) lies over the terminal area: below the page header, down to the
  // window's bottom, following the visual viewport (the on-screen keyboard). It is not kept warm: another row or task unmounts it (what was typed is sent).
  const notebookHost = $('h5-notebook');
  const notebookApi = { get: url => api('GET', url), post: (url, body) => api('POST', url, body) };
  function fitNotebookView() {
    const header = document.querySelector('.h5-header');
    const top = header ? header.getBoundingClientRect().bottom : 0;
    const viewport = window.visualViewport;
    const visible = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
    const bottom = (pointerMode() || keyboardOpen || raisesKeyboard(document.activeElement) ? visible : Math.max(visible, window.innerHeight)) - listenSpace();
    notebookHost.style.top = `${top}px`;
    notebookHost.style.height = `${Math.max(0, bottom - top)}px`;
  }
  // What the page header shows for the notebook (Header.jsx): its path and save state, the shell's state, its buttons and its menu.
  const notebookHeader = status => ({
    path: (status && status.path) || '', saved: (status && status.saved) || '', live: Boolean(status && status.live), everLive: Boolean(status && status.everLive),
    kernel: status ? status.kernel : null, running: Boolean(status && status.running), queued: (status && status.queued) || 0, code: (status && status.code) || 0,
  });
  // The terminal's look for the notebook: its font and size, and the row height xterm gives that font (measured, `publishTermLook`).
  function notebookTerm() {
    publishTermLook();
    return { font: TERMINAL_FONT_FAMILY, size: terminalFontSize(), row: ui.get().terminalCell };
  }
  // The capsule of a cell deleted in the notebook ("Delete with Undo" in docs/design/shell-notebook-page.md): `end` runs once the capsule is gone.
  // The capsule goes before its action runs, so the end waits a turn and an Undo comes first. Answers a function that takes it down.
  function notebookUndoable(text, undo, end, ms) {
    const id = ui.notify(text, 'info', { ms, action: { label: 'Undo', run: undo } });
    if (!id) return null;
    const shown = () => (ui.get().notices || []).some(notice => notice.id === id);
    const stop = ui.subscribe(() => { if (shown()) return; stop(); queueMicrotask(end); });
    return () => { stop(); ui.dismissNotice(id); };
  }
  function showNotebook(row) {
    const from = source;
    const current = task;
    const key = warmKey(from, current.id, row.terminal_id);
    if (earlySocket && earlySocket.source === from && earlySocket.taskId === current.id && earlySocket.terminalId === row.terminal_id) dropEarlySocket(); // it never becomes a terminal
    ui.set({ empty: null });
    if (notebook && notebook.key === key) { fitNotebookView(); return; }
    closeNotebook();
    closeChat();
    notebookHost.hidden = false;
    window.visualViewport?.addEventListener('resize', fitNotebookView);
    window.visualViewport?.addEventListener('scroll', fitNotebookView);
    fitNotebookView();
    const mine = { key, source: from, taskId: current.id, terminalId: row.terminal_id, view: null, status: null };
    notebook = mine;
    mine.view = Notebook.mount(notebookHost, {
      api: notebookApi, base: `${from.tasksBase}/${current.id}/notebooks/${encodeURIComponent(row.terminal_id)}`, notebookId: row.terminal_id,
      title: row.title, active: true, term: notebookTerm(), undoable: notebookUndoable, reducedMotion,
      notify: (message, kind) => tell(message, kind || 'error'),
      onTitle: title => {
        const entry = isShown(from, current.id) ? terminals.find(item => item.terminal_id === row.terminal_id) : null;
        if (entry && title && entry.title !== title) { entry.title = title; renderTabs(); }
      },
      onStatus: status => {
        if (notebook !== mine) return;
        mine.status = status;
        ui.set({ notebook: notebookHeader(status) });
        renderTasks();
      },
      onOpenTerminal: () => void openTerminalBeside(from, current),
      // The row was deleted (here or on another device): the list is read again, which closes the view and shows another session.
      onGone: () => { if (notebook === mine && isShown(from, current.id)) terminalsLoaded = loadTerminals(); },
      onRename: () => renameShown(),
    });
    ui.set({ notebook: notebookHeader(null) });
    ackNotebook();
  }
  function closeNotebook() {
    if (!notebook) return;
    const { view } = notebook;
    notebook = null;
    view.destroy(); // sends what was typed first
    notebookHost.hidden = true;
    notebookHost.style.height = notebookHost.style.top = '';
    window.visualViewport?.removeEventListener('resize', fitNotebookView);
    window.visualViewport?.removeEventListener('scroll', fitNotebookView);
    ui.set({ notebook: null });
  }
  // A notebook whose cell finished while it is shown is seen (as `ackShown` does for a terminal).
  function ackNotebook() {
    if (!notebook || document.visibilityState !== 'visible') return;
    api('POST', `${notebook.source.tasksBase}/${notebook.taskId}/terminal/ack`, { terminal_id: notebook.terminalId }).catch(() => { /* an older Engine, or offline */ });
  }
  // "Open in a terminal" of a cell whose program draws a full screen: a New Terminal in the same task, as the New session dialog makes it.
  async function openTerminalBeside(from, current) {
    if (!isShown(from, current.id)) return;
    try { await createTerminal({}); } catch (error) { tell(`Could not create the terminal: ${error.message}`, 'error'); }
  }
  // Rename of the session shown (the notebook's menu): the task sheet opens with the name field in place of its row.
  function renameShown() {
    const row = task && terminalId ? terminals.find(entry => entry.terminal_id === terminalId) || null : null;
    if (!row) return false;
    ui.actions.openTasks();
    menuRow = row;
    menuScope = { from: source, taskId: task.id, row };
    menuRuns = [];
    menuCreate = -1;
    menuQuick = [];
    ui.set({ menu: { title: row.title, items: [], rename: { kind: 'terminal', id: row.terminal_id, task: taskRef(source, task.id) }, renameValue: row.title, naming: false, task: null, name: '', anchor: null } });
    return true;
  }
  // The buttons and the menu of the page header while a notebook is shown (Header.jsx): Run all, Stop, Rename, Download .ipynb, Clear outputs,
  // Stop shell, Restart shell.
  ui.actions.notebookAction = name => {
    if (name === 'rename') { renameShown(); return; }
    if (notebook) notebook.view.action(name);
  };

  // ── A Claude chat session ("The view" in docs/design/claude-chat-page.md) ──
  // Its view (chat/chat-mount.jsx, a chunk of its own) is drawn into the terminal area; the composer is the page's own input box (`chatSubmit`).
  function showChat(row) {
    const from = source;
    const current = task;
    const key = warmKey(from, current.id, row.terminal_id);
    if (earlySocket && earlySocket.source === from && earlySocket.taskId === current.id && earlySocket.terminalId === row.terminal_id) dropEarlySocket();
    ui.set({ empty: null });
    if (chat && chat.key === key) return;
    closeChat();
    const el = document.createElement('div');
    el.className = 'h5-chat';
    terminalHost.append(el);
    const mine = { key, source: from, taskId: current.id, terminalId: row.terminal_id, el, view: null, status: null, ready: null };
    chat = mine;
    // A copy by a program of the session shows the copy bar, like a program's copy of a terminal.
    if (typeof TerminalClipboard !== 'undefined') mine.copies = TerminalClipboard.source({ isActive: () => chat === mine, foreground: () => document.visibilityState === 'visible' && document.hasFocus() });
    // While the view's code is still on its way (a click right after the start on a slow line), the area says so only after a moment.
    const waiting = chatModule ? 0 : setTimeout(() => { if (chat === mine && !mine.view) el.classList.add('h5-chat-wait'); }, 300);
    refreshOwnAddresses();
    publishChat();
    publishChatImages();
    const base = `${from.tasksBase}/${current.id}/terminals/${encodeURIComponent(row.terminal_id)}/chat`;
    const make = module => {
      chatModule = module;
      clearTimeout(waiting);
      if (chat !== mine) return null;
      el.classList.remove('h5-chat-wait');
      mine.view = module.createChatView(el, {
        ui,
        base,
        notify: message => tell(message, 'error'),
        openFile: (path, line) => openChatFile(mine, path, line),
        fileSource: path => chatFileSource(mine, path),
        openChange: path => openChatChange(mine, path),
        openLink: (event, url) => ui.actions.openChatLink(event, url),
        offerLink: (message, answer) => void takeLink(mine, message, answer),
        offerCopy: text => { if (chat === mine) mine.copies?.copy(text); },
        // Rewind and fork need a server that has them (an older linked engine does not).
        can: name => from.key === 'local' || (from.capabilities || []).includes(`terminal:claude-chat-${name}`),
        // `/rename` in the chat box ("Rename" in docs/design/claude-chat.md): the bare command asks for the name; one with a name was saved by the engine.
        onRename: () => { if (chat === mine) askSessionName(from, mine.taskId, mine.terminalId); },
        onRenamed: title => void chatRenamed(from, mine.taskId, mine.terminalId, title),
        // Words for the box (a question's quote where `quote` is missing).
        edit: text => { if (chat !== mine) return; setBox(text); translateInput.focus({ preventScroll: true }); },
        // "Other…" of a question that waits: the quote is put before what is typed.
        quote: build => { if (chat !== mine) return; setBox(build(translateInput.value)); translateInput.focus({ preventScroll: true }); },
        // The pictures of a message put back by "Edit" wait beside the box again. Resolves to what takes them out (Undo).
        attach: async files => {
          if (chat !== mine) return null;
          const ids = await addChatImages(files, { first: true });
          return () => {
            chatImages.set(mine.key, (chatImages.get(mine.key) || []).filter(image => !ids.includes(image.id)));
            if (chat === mine) publishChatImages();
          };
        },
        // The row was deleted or became a terminal: the list is read again, which shows what is there.
        onGone: () => { if (chat === mine && isShown(from, mine.taskId)) terminalsLoaded = loadTerminals(); },
        onStatus: status => { if (chat !== mine) return; mine.status = status; publishChat(); },
        onSwitched: () => { if (chat === mine && !viewer.switching(mine.key)) void followSwitch(from, mine.taskId, mine.terminalId, 'terminal'); },
      });
      return mine.view;
    };
    // With the code at hand the view is drawn now: a kept conversation is there in the first frame.
    mine.ready = chatModule ? Promise.resolve(make(chatModule))
      : ui.loadChat().then(make, () => {
        const say = () => { if (chat === mine) tell('This part of the page could not be loaded. Check the connection and reload the page.', 'error'); };
        // A newer version that installed itself explains it: the updater reloads or offers to (Update.jsx).
        if (ui.actions.partLoadFailed) void ui.actions.partLoadFailed().then(explained => { if (!explained) say(); }, say); else say();
        return null;
      });
    ackChat();
    if (pointerMode()) translateInput.focus({ preventScroll: true });
    autosize();
  }
  // ── A chat session asked for before it is opened ("Coming back to a session" in docs/design/claude-chat-page.md) ──
  // At the press on its row (the task list, Recent, the sheet), or when the pointer rests on it, the view's code and its conversation are asked for;
  // what is not opened is dropped unused. The code alone is loaded at an idle moment once the page knows of a chat session.
  const CHAT_HOVER_MS = 150;
  let chatHover = 0;
  const chatCode = () => ui.preloadChat().then(module => (chatModule = module), () => null); // a failure: opening the session says so
  function prefetchChat(value) {
    const [sourceKey, taskId, id] = value.split('|');
    const hit = resolveRef(`${sourceKey}|${taskId}`);
    if (!hit || hit.from.status === 'offline' || (chat && chat.key === warmKey(hit.from, hit.item.id, id))) return;
    const base = `${hit.from.tasksBase}/${hit.item.id}/terminals/${encodeURIComponent(id)}/chat`;
    void chatCode().then(module => module && module.prefetch(base));
  }
  const chatRowAt = event => (event.target && event.target.closest ? event.target.closest('[data-chat]') : null);
  document.addEventListener('pointerdown', event => { const row = chatRowAt(event); if (row) prefetchChat(row.dataset.chat); }, { capture: true, passive: true });
  document.addEventListener('pointerover', event => {
    const row = event.pointerType === 'mouse' ? chatRowAt(event) : null;
    if (!row || row.contains(event.relatedTarget)) return;
    clearTimeout(chatHover);
    chatHover = setTimeout(() => { if (row.dataset.chat) prefetchChat(row.dataset.chat); }, CHAT_HOVER_MS); // gone when it became a terminal meanwhile
  }, { capture: true, passive: true });
  document.addEventListener('pointerout', event => { const row = chatRowAt(event); if (row && !row.contains(event.relatedTarget)) clearTimeout(chatHover); }, { capture: true, passive: true });
  // The page's lists hold a chat session: its code is loaded when the page has nothing else to do.
  function preloadChatCode() {
    if (chatCodeAsked) return;
    const chats = rows => Array.isArray(rows) && rows.some(row => row && row.ui === 'chat');
    if (!chats(terminals) && !chats(recentList) && ![...peeks.values()].some(peek => chats(peek.terminals))) return;
    chatCodeAsked = true;
    const load = () => void chatCode();
    if (window.requestIdleCallback) window.requestIdleCallback(load, { timeout: 4000 }); else setTimeout(load, 1500);
  }

  // ── "Terminal" and "Chat", the two views of one Claude session (scripts/h5-shell/view-switch.mjs; "One kind, two views" in docs/design/claude-chat-page.md) ──
  const viewTarget = (from, taskId, row) => ({ key: warmKey(from, taskId, row.terminal_id), from, taskId, terminalId: row.terminal_id, row });
  const shownViewTarget = () => {
    const row = task && terminalId ? terminals.find(entry => entry.terminal_id === terminalId) : null;
    return row ? viewTarget(source, task.id, row) : null;
  };
  viewer = ui.createViewSwitch({
    publish: patch => {
      // Unchanged parts keep their object, so nothing is drawn again for them.
      for (const [name, value] of Object.entries(patch)) if (JSON.stringify(ui.get()[name] ?? null) !== JSON.stringify(value)) ui.set({ [name]: value });
    },
    post: (target, body) => api('POST', `${target.from.tasksBase}/${target.taskId}/terminals/${encodeURIComponent(target.terminalId)}/chat/switch`, body),
    current: shownViewTarget,
    fresh: () => refreshTerminals(),
    ready: () => listReady && startState !== 'waiting',
    status: target => {
      if (!snapshotOf(target.from)) return 'unknown';
      const state = (((ui.get().terminalActivity || {})[target.from.key] || {})[target.taskId] || {})[target.terminalId];
      return !state || state === 'done' ? 'idle' : state === 'running' ? 'running' : 'waiting';
    },
    capable: from => from.key === 'local' || !Array.isArray(from.capabilities) || from.capabilities.includes('terminal:claude-chat-switch'),
    gated: from => from.key === 'local' || (Array.isArray(from.capabilities) && from.capabilities.includes('terminal:claude-chat-switch-gate')),
    engineName: from => sourceName(from),
    say: message => tell(message, 'error'),
    // The server switched it: every view of the old way ends, the new one is shown, and what waited to be sent goes back to its draft.
    switched: async (target, to, answer) => {
      const { from, taskId, terminalId: id } = target;
      closeWarm(item => item.key === target.key);
      for (const rows of [isShown(from, taskId) ? terminals : null, (peeks.get(taskRef(from, taskId)) || {}).terminals]) {
        const row = (rows || []).find(entry => entry.terminal_id === id);
        if (row) { if (to === 'chat') row.ui = 'chat'; else delete row.ui; }
      }
      noteSwitched(from, taskId, id, to);
      if (drafts && Array.isArray(answer.returned) && answer.returned.length) {
        drafts.append({ ident: sharedEntry({ sourceKey: from.key, taskId: String(taskId), terminalId: id, title: '' }), pageKey: ui.recent.key({ sourceKey: from.key, taskId: String(taskId), terminalId: id }) }, answer.returned.join('\n\n'));
      }
      if (isShown(from, taskId)) {
        if (String(terminalId) === id) { disconnect(); closeChat(); renderTabs(); connect(); } else renderTabs();
        await refreshTerminals();
      } else showPeekChange(target);
    },
  });
  ui.actions.viewSwitch = (to, command) => viewer.request(shownViewTarget(), to, command);
  ui.actions.viewConfirm = () => viewer.confirm();
  ui.actions.viewCancel = () => viewer.cancel();
  ui.actions.viewDismiss = () => viewer.dismiss();
  // The page came to the foreground: the list is read again (another device may have switched), and the session is shown as it runs.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') viewer.foreground(); });
  // The menu item of a session row: the other view of this Claude session.
  const viewStep = (from, item, row) => {
    if (row.agent !== 'claude' || row.terminal_id === 'default') return [];
    const to = row.ui === 'chat' ? 'terminal' : 'chat';
    const off = from.key !== 'local' && Array.isArray(from.capabilities) && !from.capabilities.includes('terminal:claude-chat-switch');
    const label = to === 'chat' ? 'Switch to chat' : 'Switch to terminal';
    return [[off ? `${label}: ${from.label || 'This engine'} needs an update first` : label, () => { closeTerminalMenu(); closeTasks(); viewer.request(viewTarget(from, item.id, row), to); }, null, false, null, off]];
  };

  // The server is moving a session between terminal and chat: the list is read until it says so, and the view then follows it. Each way the old
  // view does not reconnect. It gives up after 15 s (the server takes about 10); the next list refresh shows what is there.
  async function followSwitch(from, taskId, terminalId, wanted) {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!isShown(from, taskId)) return;
      const rows = await api('GET', `${from.tasksBase}/${taskId}/terminals`).catch(() => null);
      const row = rows && rows.find(item => item.terminal_id === terminalId);
      if (rows && (!row || (row.ui === 'chat') === (wanted === 'chat'))) break;
    }
    if (isShown(from, taskId)) terminalsLoaded = loadTerminals();
  }
  function closeChat() {
    if (!chat) return;
    const { view, el } = chat;
    dropLinks(chat); // its links waiting on the link bar go away with it
    chat.copies?.dispose();
    chat = null;
    if (view) view.destroy();
    el.remove();
    ui.set({ chat: null, chatImages: [] });
    autosize();
  }
  // What the header and the composer draw of the chat shown.
  function publishChat() {
    const status = chat.status || {};
    ui.set({ chat: { key: chat.key, state: status.state || 'none', running: Boolean(status.running), info: status.info || null, unsupported: Boolean(status.unsupported), empty: Boolean(status.empty), request: Boolean(status.request), panel: Boolean(status.panel) } });
  }
  function ackChat() {
    if (!chat || document.visibilityState !== 'visible') return;
    api('POST', `${chat.source.tasksBase}/${chat.taskId}/terminal/ack`, { terminal_id: chat.terminalId }).catch(() => { /* an older Engine, or offline */ });
  }
  // "Copy output" of a command of a chat: inside its tap, so the browser allows the write.
  ui.actions.chatCommand = text => Boolean(chat && chat.view && chat.view.command(text));
  ui.actions.chatCopy = text => { void TerminalClipboard.writeText(text).then(ok => tell(ok ? 'Copied' : 'Could not copy', ok ? 'success' : 'error')); };
  // The send button of the suggestion line: the text as it is; the draft and the waiting images stay. Resolves false when it did not go.
  ui.actions.chatSendSuggestion = async text => {
    if (!chat || !chat.view) return false;
    try { await chat.view.send({ text }); return true; } catch (error) { tell(error.message, 'error'); return false; }
  };
  ui.actions.chatStop = () => { if (chat && chat.view) void chat.view.interrupt(); };
  ui.actions.chatSettings = change => { if (chat && chat.view) void chat.view.settings(change); };
  // The More menu's entries of a chat (ChatComposer.jsx): 'find', 'pick' (rewind), 'fork', 'export'.
  ui.actions.chatTool = name => { if (chat && chat.view) chat.view.tool(name); };
  ui.actions.chatCan = name => Boolean(chat && chat.view && chat.view.can(name));
  // The session a fork made: listed, shown, and `draft` (the message it was forked from) put into its box.
  ui.actions.chatForked = (row, draft = '') => {
    if (!row || !task) return;
    if (!terminals.some(item => item.terminal_id === row.terminal_id)) terminals.push(row);
    switchTerminal(row);
    if (draft) setBox(draft);
    tell('Forked into a new session. Both use the same folder.', 'success');
  };
  ui.actions.chatOpenSession = id => {
    const row = terminals.find(item => item.terminal_id === id);
    if (row) switchTerminal(row); else tell('That session is not there any more', 'error');
  };
  ui.actions.chatPanel = () => { if (chat && chat.view) chat.view.togglePanel(); };
  // The commands of the chat's session for the composer's slash menu; before the first turn the server knows those of the folder.
  ui.actions.chatCommands = () => (chat && chat.view ? chat.view.commands().then(answer => (answer && answer.commands) || [], () => []) : Promise.resolve([]));
  // A path of a tool line opens in the file viewer: inside the working directory, or anywhere on an Engine that reads any path.
  function openChatFile(mine, path, line = null) {
    if (chat !== mine || !task || typeof TerminalFileLinks === 'undefined') return;
    const row = terminals.find(item => item.terminal_id === mine.terminalId);
    const root = (row && row.work_dir) || taskDir(task);
    const cwd = (mine.status && mine.status.info && mine.status.info.cwd) || root;
    const target = TerminalFileLinks.locatePath(path, root, cwd, { anyPath: readsAnyPath(mine.source) });
    if (!target) { tell(`Outside the working directory: ${path}`, 'error'); return; }
    if (target.absolute) { void openFileSheet(target.absolute, { link: true, line, absolute: true, from: mine.source }); return; }
    const elsewhere = row && row.work_dir && row.work_dir !== taskDir(task) ? mine.terminalId : null;
    void openFileSheet(target.relative || '.', { link: true, line, directory: !target.relative, terminal: elsewhere, terminalDir: row && row.work_dir });
  }

  // The addresses of a file an answer shows as a thumbnail or a chip, by the rule of `openChatFile`: anywhere on an Engine that reads any path
  // (`{fs}/image|raw?path=`), else the task file API inside the working directory.
  async function chatFileSource(mine, path) {
    const from = mine.source;
    if (from.key !== 'local' && !Array.isArray(from.capabilities)) await readInfo(from).catch(() => { /* an older or offline Engine */ });
    if (chat !== mine || !task || typeof TerminalFileLinks === 'undefined') return null;
    const row = terminals.find(item => item.terminal_id === mine.terminalId);
    const root = (row && row.work_dir) || taskDir(task);
    const cwd = (mine.status && mine.status.info && mine.status.info.cwd) || root;
    const target = TerminalFileLinks.locatePath(path, root, cwd, { anyPath: true });
    if (!target) return { error: 'File not found' };
    const urls = (files, query) => ({ image: `${files}/image?${query}`, raw: `${files}/raw?${query}` });
    const absolute = target.absolute || (String(root || '').startsWith('/') ? `${String(root).replace(/\/+$/, '')}/${target.relative}` : null);
    if (readsAnyPath(from) && absolute) return urls(fsBase(from), `path=${encodeURIComponent(absolute)}`);
    if (target.relative == null) return { error: 'Outside the working directory' };
    const scope = row && row.work_dir && row.work_dir !== taskDir(task) ? `terminal=${encodeURIComponent(mine.terminalId)}&` : '';
    return urls(`${from.tasksBase}/${mine.taskId}/files`, `${scope}path=${encodeURIComponent(target.relative)}`);
  }

  // A file of "View changes": in the Editor, with its changes against git when it has some; outside the Editor's folder, in the file viewer.
  function openChatChange(mine, path) {
    if (chat !== mine || !task || typeof TerminalFileLinks === 'undefined') return;
    const row = terminals.find(item => item.terminal_id === mine.terminalId);
    const cwd = (mine.status && mine.status.info && mine.status.info.cwd) || (row && row.work_dir) || taskDir(task);
    const target = mine.source === source && TerminalFileLinks.locatePath(path, taskDir(task), cwd, {});
    if (target && !target.absolute && target.relative) ui.actions.openEditor({ path: target.relative, diff: true });
    else openChatFile(mine, path);
  }

  // Images of a chat message wait beside the box until it is sent, per session (not in the draft that follows the session: they stay on this page).
  const chatImages = new Map();
  const CHAT_IMAGES = 10;
  let chatImageId = 0;
  const heldImages = () => (chat && chatImages.get(chat.key)) || [];
  function publishChatImages() { ui.set({ chatImages: heldImages().map(image => ({ id: image.id, url: image.url, name: image.name })) }); }
  const readDataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the image'));
    reader.readAsDataURL(blob);
  });
  // `first`: they go before the ones that wait (a message put back by "Edit"). Resolves to the ids of those that were added.
  async function addChatImages(files, { first = false } = {}) {
    const mine = chat;
    const added = [];
    if (!mine) return added;
    const arrange = () => {
      if (!first) return;
      const list = chatImages.get(mine.key) || [];
      chatImages.set(mine.key, [...list.filter(image => added.includes(image.id)), ...list.filter(image => !added.includes(image.id))]);
      if (chat === mine) publishChatImages();
    };
    for (const file of files) {
      const list = chatImages.get(mine.key) || [];
      if (list.length >= CHAT_IMAGES) { tell('A message takes at most 10 images', 'error'); break; }
      try {
        // Up to 20 MB; drawn again, smaller, when the model would not take it (chat/chat-image.mjs).
        const blob = await ui.fitChatImage(file);
        const url = await readDataUrl(blob);
        const next = chatImages.get(mine.key) || [];
        if (next.length >= CHAT_IMAGES) { tell('A message takes at most 10 images', 'error'); break; }
        chatImages.set(mine.key, [...next, { id: (chatImageId += 1), url, name: file.name || 'image', media_type: blob.type, data: url.slice(url.indexOf(',') + 1) }]);
        added.push(chatImageId);
      } catch (error) {
        tell(error && error.code === 'IMAGE_TOO_LARGE' ? 'An image of a message can be at most 20 MB' : 'This image cannot be sent to Claude', 'error');
        continue;
      }
      if (chat === mine) publishChatImages();
    }
    arrange();
    return added;
  }
  ui.actions.chatImageRemove = id => {
    if (!chat) return;
    chatImages.set(chat.key, heldImages().filter(image => image.id !== id));
    publishChatImages();
  };
  // Sends one message to a chat with the images waiting for it. Rejects with a sentence for the person; the box and the images then stay.
  async function chatSend(mine, text, translated = false) {
    const view = await mine.ready;
    if (!view) throw new Error('Send failed');
    const images = chatImages.get(mine.key) || [];
    // "!" runs a shell command in the session folder ("Shell commands" in docs/design/claude-chat-commands.md); it is not a message to Claude.
    if (!translated && text.startsWith('!')) {
      if (images.length) throw new Error('Images cannot go with a shell command');
      const command = text.slice(1).trim();
      if (!command) throw new Error('Type a command after !');
      await view.runShell(command);
      return;
    }
    // A command the page answers itself ("Command screens" in docs/design/claude-chat-commands.md).
    if (!translated && !images.length && view.command(text)) return;
    await view.send({ text, images, translated });
    chatImages.set(mine.key, (chatImages.get(mine.key) || []).filter(image => !images.includes(image)));
    if (chat === mine) publishChatImages();
  }

  async function openAgentSessions(name, label) {
    const agent = name;
    const current = task;
    const from = source;
    showSessionMenu(label, [['Loading…', () => {}]]);
    const loading = ui.get().menu; // the answer belongs to this list only: not to one opened after this one was closed
    let rows = [];
    try { rows = await api('GET', `${from.tasksBase}/${current.id}/agent-sessions?agent=${agent}`); }
    catch (error) { if (current === task) tell(`Could not load sessions: ${error.message}`, 'error'); }
    if (current !== task || ui.get().menu !== loading) return;
    // An earlier session continues on the backend it last ran on (its tag; `resumeOptions`), whatever chip is chosen; "New <agent> session" uses the chip. A row whose
    // backend the engine cannot run is greyed ("<engine> needs an update first"), as in the first list.
    const choice = chosenBackend();
    const start = (sessionId, backend) => () => void startSession({ ...(sessionId ? ui.backend.resumeOptions(agent, { id: sessionId, backend }, from) : ui.backend.createOptions(agent, choice)) });
    const known = from.key === 'local' || Array.isArray(from.capabilities);
    const rowLook = (row, text) => ({ icon: name, note: text });
    const resume = (title, row, kindName, text) => (ui.backend.resumeRuns(from, agent, row)
      ? [title, start(row.id, row.backend), kindName, false, null, false, rowLook(row, text)]
      : [title, null, kindName, false, null, true, rowLook(row, known ? tr(`${keep(sourceName(from))} needs an update first`) : text)]);
    // A notebook's row says its file and when it last changed ("release-check.ipynb · 11-23 14:21"); New notebook makes notebooks/<name>.ipynb.
    const withBackend = (row, text) => { const name = ui.backend.backendOf(row) && ui.backend.BACKENDS[row.backend].badge; return name ? [name, text].filter(Boolean).join(' \u00b7 ') : text; };
    const note = row => (agent === 'notebook' ? [String(row.id || '').split('/').pop(), sessionTime(row.updated_at)].filter(Boolean).join(' \u00b7 ') : sessionTime(row.updated_at));
    showSessionMenu(label, [
      [agent === 'notebook' ? 'New notebook' : `New ${label}`, start(undefined), null, true, null, ui.backend.rowRuns(from, agent, choice) ? false : true, { icon: name, ...(ui.backend.rowBackend(agent, choice) ? { backend: ui.backend.rowBackend(agent, choice), note: tr(ui.backend.rowCaption(agent, choice)) } : {}) }],
      ...(Array.isArray(rows) ? rows : []).map(row => resume(row.title, row, 'raw', withBackend(row, note(row)))),
      ['Back', openSessionMenu, null, false, null, false, { icon: 'back' }],
    ]);
  }

  // Makes a terminal in the selected task and opens it. Resolves to true when it was made and opened, false when there is nothing more to do (no task, another task
  // was selected meanwhile, the task was archived on another device); rejects with the server's error, which the New session dialog shows.
  async function createTerminal(options = {}) {
    if (!task) return false;
    const current = task;
    const from = source;
    try {
      await terminalsLoaded; // a new one made while the list is on its way is not wiped by that list (a task with no terminal answers an empty one)
      // A new Claude session starts in the chat view; an earlier session, a fork and a session with a command of its own are made as terminals.
      let body = options;
      if (options.agent === 'claude' && options.session_id === undefined && options.fork_from === undefined && !options.command) {
        if (from.key !== 'local' && !Array.isArray(from.capabilities)) await readInfo(from).catch(() => { /* offline: the request says so */ });
        if (chatRuns(from)) body = { ...options, ui: 'chat' };
      }
      if (current !== task) return false;
      const row = await api('POST', `${from.tasksBase}/${current.id}/terminals`, body);
      if (!row || !row.terminal_id) throw new Error('The engine returned no terminal');
      if (current !== task) return false;
      // A notebook file that already has a row answers that row (`existing: true`): it is opened, not listed twice.
      if (!terminals.some(entry => entry.terminal_id === row.terminal_id)) terminals.push(row);
      terminalId = row.terminal_id;
      store.set(`terminal:${from.key}:${current.id}`, terminalId);
      renderTabs();
      connect();
      return true;
    } catch (error) {
      if (error.message === 'TASK_ARCHIVED') { archivedElsewhere(from, current.id); return false; }
      throw error;
    }
  }

  const connected = s => Boolean(s && s === session && !s.paused && s.ws && s.ws.readyState === WebSocket.OPEN);
  // A send that cannot go ("Lost connection" in docs/design/page-terminal-and-bottom-bar.md): the notice offers Reconnect; the draft stays as it was.
  // It describes a state that ends, so it is keyed by the terminal ("Notices that go away by themselves" in docs/design/toast.md): the notice is taken back
  // when that terminal's socket opens again (`ws.onopen`) and when another session is shown (`hideShown`, `disposeSession`).
  const OFFLINE_KEY = 'terminal-offline:';
  const offlineKey = s => `${OFFLINE_KEY}${s.source.instanceId || s.source.key}|${s.task.id}|${s.terminalId}`;
  const dropOffline = s => ui.dismissNotices(s ? offlineKey(s) : key => key.startsWith(OFFLINE_KEY));
  const notSent = (message = 'Not sent: the terminal is not connected') => ui.notify(message, 'error', { key: session ? offlineKey(session) : `${OFFLINE_KEY}none`, action: { label: 'Reconnect', run: () => ui.actions.reconnectNow() } });
  ui.actions.notSent = () => notSent();
  // The lost connection of the shown session for its banner (Terminal.jsx `LostBanner`): `s.lost` = { retryAt } while it is down (null: no retry planned).
  // Nothing is written into the terminal output.
  function syncLink() {
    const s = session;
    const lost = s && !s.disposed && s.lost ? s.lost : null;
    const next = lost ? { sourceKey: s.source.key, taskId: String(s.task.id), terminalId: String(s.terminalId), retryAt: lost.retryAt, ...(s.trying ? { trying: true } : {}) } : null;
    if (JSON.stringify(next) !== JSON.stringify(ui.get().link || null)) ui.set({ link: next });
  }
  // "Reconnect now": the next try at once, without waiting for the countdown (also when no retry was planned: the connection was closed by the server).
  ui.actions.reconnectNow = () => {
    const s = session;
    if (!s || s.disposed || s.ws) return;
    clearTimeout(s.timer);
    s.timer = null;
    s.attempts = 0;
    s.lost = { retryAt: null };
    syncLink();
    open(s);
  };
  function send(s, data) {
    if (!connected(s)) return false;
    s.imePairs?.observe(data); // an Enter, Ctrl+C or Ctrl+U from any path: the next auto-paired quote opens again
    s.ws.send(data);
    // Input (typed, a key of the key bar or the on-screen keyboard, a paste) brings the cursor of a wide terminal back into view. A mouse report (a
    // wheel step, a click or a motion report for a program in mouse mode) points at a cell the person sees, so it leaves the view where it is.
    if (!TerminalGestures.isMouseReport(data)) {
      s.follow = true;
      followCursor(s);
    }
    return true;
  }
  // Typed input. While the saved screen is replayed it is kept (modifiers stay latched until the text is really sent).
  function typed(s, data) {
    if (s !== session || !s.ws || s.ws.readyState !== WebSocket.OPEN) return;
    if (s.paused) { if (!s.queued || s.queued.length < 4096) s.queued = (s.queued || '') + withModifiers(data); return; }
    send(s, withModifiers(data));
  }
  function flushQueued(s) {
    const data = s.queued;
    s.queued = '';
    if (data) send(s, data);
  }
  // A box with no usable height (the page collapsed for a moment) says nothing about the size the terminal should have: a fit would give it one or two rows and a
  // full-screen program would redraw for them. The size stays as it is; the box's ResizeObserver fits the terminal again when it has room.
  const usableBox = s => s.el.clientHeight >= TERMINAL_MIN_HEIGHT;
  // Resizing in step with the PTY ("Resizing in step with the PTY" in docs/design/terminals.md). A server that sends `resize_sync` in its history answers
  // every `resize` with a `resized` frame in the output stream, right where its own snapshot changes size; the page then keeps drawing at the PTY's
  // size (`s.ptySize`) until that frame, because the output before it was written for the old size. `s.asked` is the last size sent. An older server
  // (no `resize_sync`) is not waited for: the page resizes its xterm at once, as it always did.
  // An answer can get lost (a refused size, a dropped frame): after ASK_WAIT_MS the ask is forgotten and made again, at most ASK_RETRIES times for one size;
  // then the page waits for the next change of the box, or for being shown again (`checkSize`).
  const ASK_WAIT_MS = 2000;
  const ASK_RETRIES = 3;
  function forgetAsk(s) {
    clearTimeout(s.askTimer);
    s.askTimer = 0;
    s.asked = null;
    s.askedFor = null;
  }
  function awaitAnswer(s, size) {
    clearTimeout(s.askTimer);
    const again = s.askedFor && s.askedFor.cols === size.cols && s.askedFor.rows === size.rows;
    s.askedFor = size;
    s.retries = again ? s.retries : 0;
    s.askTimer = setTimeout(() => {
      s.askTimer = 0;
      if (s.disposed || !s.asked || s.retries >= ASK_RETRIES) return; // given up: `asked` stays, so the same box says nothing
      s.retries += 1;
      s.asked = null;
      sendResize(s); // a hidden or disconnected one sends nothing and asks when it is shown or connected again
    }, ASK_WAIT_MS);
  }
  // Is the PTY's size still the box's? For the moments at which a change may have been missed: the end of a history's pause and the page shown again.
  function checkSize(s) {
    if (!s || s.disposed || s !== session || s.paused) return;
    if (s.asked && !s.askTimer) forgetAsk(s); // given up earlier: this is a new occasion
    refit(s);
    // An older server: a fit during the pause already changed the xterm, so only the size sent last says whether the PTY has it.
    if (!s.sync && s.sentSize && (s.sentSize.cols !== s.term.cols || s.sentSize.rows !== s.term.rows)) sendResize(s);
  }
  function sendResize(s) {
    if (s !== session) return; // a hidden warm terminal leaves the PTY size alone
    if (!usableBox(s)) { s.sizeUnsent = true; return; }
    if (!(s.ws && s.ws.readyState === WebSocket.OPEN)) return;
    let size = { cols: s.term.cols, rows: s.term.rows };
    if (s.sync) {
      size = TerminalViewport.propose(s.term, s.fit, s.el, wideMin());
      if (!size) { s.sizeUnsent = true; return; }
      const known = s.asked || s.ptySize;
      if (known && known.cols === size.cols && known.rows === size.rows) { s.sizeUnsent = false; return; } // nothing to say
      s.asked = size;
      awaitAnswer(s, size);
    }
    if (size.cols && size.rows) {
      s.sizeUnsent = false;
      s.sentSize = size;
      TerminalProtocol.send(s.ws, { type: 'resize', cols: size.cols, rows: size.rows });
    }
  }
  // The server's `resized` frame: the PTY has this size from here on. Frames of a connection that has no history yet are ignored (the history has the size).
  function resized(s, message) {
    if (!s.sync || !Number.isInteger(message.cols) || !Number.isInteger(message.rows) || message.cols < 2 || message.rows < 1) return;
    s.ptySize = { cols: message.cols, rows: message.rows };
    if (s.asked && s.asked.cols === message.cols && s.asked.rows === message.rows) forgetAsk(s);
    // xterm parses what it was given a little later: the resize waits in its write queue behind the output that came before the frame.
    s.term.write('', () => {
      if (s.disposed) return;
      TerminalViewport.apply(s.term, message.cols, message.rows);
      if (s === session) { layoutWide(s); publishCell(s); }
    });
  }
  // The shown terminal's cell height in CSS px (the height of a drawn row: not the screen's height over its rows, which the layout's rounding of each row leaves a
  // fraction apart) goes to `state.terminalCell`, which keeps the last measure while the terminal is hidden (0 until the first one): the input row
  // is one of these high, like a row of Claude Code's own prompt ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md). It is measured when the
  // terminal is fitted (a new session, another one shown, a font size change, the input mode) and when the drawn screen changes size (`s.cellObserver`), never by a timer.
  function publishCell(s) {
    if (s.disposed || s !== session) return;
    readPromptRow(s);
    const screen = s.el.querySelector('.xterm-screen');
    const row = screen && !s.el.hidden ? screen.querySelector('.xterm-rows > div') : null;
    const cell = row ? row.getBoundingClientRect().height : 0;
    if (cell > 0 && ui.get().terminalCell !== cell) ui.set({ terminalCell: cell });
    if (ui.actions.placeInputRow) ui.actions.placeInputRow(); // the rows were drawn anew: the input row goes with its prompt row
    // How the terminal looks, for the input line that stands over it (InputLine.jsx): the theme's colours and the font.
    const { theme = TERMINAL_THEME, fontFamily, fontSize } = s.term.options;
    const look = ui.get().terminalLook;
    if (!look || look.background !== theme.background || look.foreground !== theme.foreground || look.font !== fontFamily || look.size !== fontSize) {
      ui.set({ terminalLook: { background: theme.background, foreground: theme.foreground, font: fontFamily, size: fontSize } });
    }
  }
  // The notebook is drawn in the terminal's look, also when this page has not drawn a terminal of this font size yet: the look of a new terminal here, and
  // the row height xterm gives this font (its measured height, up to a whole device pixel).
  function publishTermLook() {
    const size = terminalFontSize();
    const look = ui.get().terminalLook;
    if (look && look.size === size && ui.get().terminalCell > 0) return;
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = `${size}px ${TERMINAL_FONT_FAMILY}`;
    const box = pen.measureText('W');
    const high = (box.fontBoundingBoxAscent || 0) + (box.fontBoundingBoxDescent || 0) || size * 1.17;
    const dots = window.devicePixelRatio || 1;
    ui.set({ terminalCell: Math.ceil(high * dots) / dots, terminalLook: { ...TERMINAL_THEME, font: TERMINAL_FONT_FAMILY, size } });
  }
  // Where the program's input line is on the shown terminal's screen, as the rows under it (`state.terminalPromptRow`), for the input row that follows it. Only while the
  // line mode is on (the shell then sets `ui.actions.followPrompt`), after a redraw of the screen (xterm's `onRender`, at most once a frame, so the row moves in the
  // frame that shows the new rows). The recogniser is public/js/terminal-input-line.js. A Claude session asks about agent programs only (a shell's prompt is not Claude's); every other terminal
  // asks about all, agent ones first, so that a `claude` started by hand is found too, else the shell's own input line.
  // `terminalPromptGone`: true, the live screen has no input line of the program; false, it has one; null, not read (scrolled back; for Claude also when it
  // cannot be told: in a shell that is a running command, and the row goes). A shell's prompt on the alternate screen (a full-screen program's text) is none.
  // `terminalPromptHad`: this terminal has shown one before. The input is Claude's prompt or the text field of an option in one of its dialogs
  // (`terminalPromptKind`, 'prompt' | 'option'); `terminalPromptRow` counts the rows under its last one, `terminalPromptLines` its rows, `terminalPromptLeft`
  // is where its text begins and `terminalPromptCell` one column, both as shares of the width (the row covers the text's cells only). All but the row are kept
  // while there is none, so a row that is about to go (input-block.mjs `createAwayGate`) does not move. A search field is no input for the row.
  function readPromptRow(s) {
    if (s.disposed || s !== session) return;
    const buffer = s.term.buffer.active;
    let row = null;
    let text = false;
    let gone = null;
    if (!ui.actions.followPrompt && optionBox) leaveOptionBox(true); // the row no longer lies over a field
    if (ui.actions.followPrompt && window.TerminalInputLine && buffer.viewportY === buffer.baseY) {
      const claude = ui.get().terminalAgent === 'claude';
      const profiles = claude ? TerminalInputLine.PROFILES.filter(profile => profile.family === 'agent') : TerminalInputLine.PROFILES;
      let found = TerminalInputLine.recognise(buffer, { cursorVisible: s.cursor.visible(), profiles });
      if (found.profile === 'shell' && buffer.type === 'alternate') found = { state: 'none' };
      // `text`: does Claude's own input hold text (its grey suggestion is none)? The row's prompt mark says so while the row covers it.
      if (found.state === 'input' && found.kind !== 'search') {
        row = s.term.rows - 1 - found.lastRow;
        text = found.hasText;
        gone = false;
        s.promptSeen = true;
        s.field = { kind: found.kind, lines: found.lastRow - found.firstRow + 1, left: found.column / s.term.cols, cell: 1 / s.term.cols };
        if (found.kind === 'option') enterOptionBox(s);
        else { s.optionDraft = null; if (optionBox && optionBox.s === s) leaveOptionBox(false); } // the dialog is over
      } else if (found.state !== 'unknown' || !claude) gone = true;
    }
    const had = Boolean(s.promptSeen);
    const kind = s.field ? s.field.kind : null;
    const left = s.field ? s.field.left : 0;
    const lines = s.field ? s.field.lines : 1;
    const cell = s.field ? s.field.cell : 0;
    const now = ui.get();
    if (now.terminalPromptKind !== kind || now.terminalPromptLeft !== left || now.terminalPromptLines !== lines || now.terminalPromptCell !== cell || now.terminalPromptRow !== row || Boolean(now.terminalPromptText) !== text || now.terminalPromptGone !== gone || now.terminalPromptHad !== had) ui.set({ terminalPromptRow: row, terminalPromptKind: kind, terminalPromptLeft: left, terminalPromptLines: lines, terminalPromptCell: cell, terminalPromptText: text, terminalPromptGone: gone, terminalPromptHad: had });
  }
  ui.actions.readPromptRow = () => { if (session) readPromptRow(session); };
  function refit(s) { // a hidden one has no size
    if (s.disposed || s !== session || !usableBox(s)) return;
    if (s.sync) { if (!s.paused) sendResize(s); } // the xterm follows the PTY (`resized`), it is not fitted ahead of it
    else TerminalViewport.fit(s.term, s.fit, s.el, wideMin());
    layoutWide(s);
    publishCell(s);
    if (s.sizeUnsent && !s.paused) sendResize(s); // refused while the box was collapsed, and the fit changed nothing that would send it
  }

  // ── Recent terminals stay connected (WARM_MAX, the shown one included) ──
  // Going back to one of them shows it at once: its xterm is kept, hidden, and its socket keeps receiving output, so nothing is reconnected or replayed.
  // Only the shown one is acked, sends input and sends its size (a hidden terminal must not resize the PTY of someone else's view); the least recently
  // shown one is closed when a new one opens. A hidden terminal that another device takes over is closed quietly (shown again, it connects normally and
  // asks to take over). After WARM_IDLE_MS on a hidden page all of them are closed; the shown one connects again when the page is shown.
  const WARM_MAX = 3;
  const WARM_IDLE_MS = 60000;
  let warm = []; // the connected sessions, most recently shown first (the shown one, `session`, is first)
  const warmKey = (from, taskId, id) => `${from.key}|${taskId}|${id}`;
  // The link bar's queue ("Links opened by programs" below): declared here, because hideShown can run before that part of the script.
  const LINK_TTL_MS = 30000;
  const LINK_QUEUE_MAX = 5;
  let links = [];
  let linkIds = 0;
  let linkTimer = 0;
  let linkHold = { on: false, round: 0 };
  // The notice "This terminal is in use on another device" of a session (terminal-owner.js `prompt`, drawn over the box all terminals share).
  function clearOwnerPrompt(s) {
    if (!s.ownerPrompt) return;
    s.ownerPrompt();
    s.ownerPrompt = null;
  }
  function hideShown() {
    const s = session;
    session = null;
    dropOffline(); // a notice about the terminal that was shown does not apply to the next one
    if (!s) return;
    if (optionBox) leaveOptionBox(true); // the prompt's draft is back before the next session's is bound
    s.el.hidden = true;
    s.term.blur();
    clearOwnerPrompt(s); // its "in use on another device" notice sits on the box every terminal shares: it must not stay over the next one (showing it again connects again and asks again)
    s.clipboard?.dismiss(); // a copy request of a terminal that is no longer shown goes away
    dropLinks(s); // and so do its links waiting on the link bar
    syncPresence();
  }
  function showWarm(s) {
    warm = [s, ...warm.filter(item => item !== s)];
    session = s;
    s.el.hidden = false;
    ui.set({ empty: null });
    holdTerminalSize();
    refit(s);
    sendResize(s); // the size may have changed (another view, the keyboard) while it was hidden
    if (!s.ws) { clearTimeout(s.timer); s.timer = null; open(s); }
    ackShown();
    focusTerminalSoon(s);
    syncPresence();
  }
  // ── Foreground presence (`{ type: 'presence', foreground }`, a binary control frame; routes/terminal.js, lib/terminal-presence.js) ──
  // Every connected terminal socket tells the server whether this terminal is in the foreground: it is the one shown in this page (not hidden
  // by another view), the page is visible, and the person used the page (pointerdown, keydown, touchstart, wheel, input; loading the page counts) in
  // the last PRESENCE_IDLE_MS. The T-Attention notifiers send nothing for a session in the foreground. It is sent once after every (re)connect (with the
  // history snapshot) and then only when the value changes: a terminal shown or hidden, visibilitychange, the idle timer
  // running out, activity after it ran out. Only to a server that speaks the binary protocol: an old text-protocol server would type it into the shell.
  // A page that is left (pagehide: the app switched, the tab closed or put in the page cache) says false at once, even where the browser still
  // reports it visible; the server also stops believing a "true" from a socket that went quiet (a frozen page sends no pings, lib/terminal-presence.js).
  const PRESENCE_IDLE_MS = 5 * 60 * 1000;
  let pageLeft = false;
  const activity = { at: Date.now(), listeners: new Set() };
  window.__tAgentActivity = activity;
  const activeNow = () => Date.now() - activity.at < PRESENCE_IDLE_MS;
  function noteActivity() {
    const now = Date.now();
    const before = activity.at;
    activity.at = now;
    if (now - before < 1000) return; // nobody changes state within a second; the idle timers read `at` when they fire
    for (const fn of [...activity.listeners]) { try { fn(); } catch { activity.listeners.delete(fn); } }
  }
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'input']) document.addEventListener(type, noteActivity, { capture: true, passive: true });
  let idleTimer = 0;
  function onActivityChange() {
    clearTimeout(idleTimer);
    idleTimer = 0;
    const left = activity.at + PRESENCE_IDLE_MS - Date.now();
    if (left > 0) idleTimer = setTimeout(onActivityChange, left + 50);
    syncPresence();
  }
  activity.listeners.add(onActivityChange);
  window.addEventListener('pagehide', () => { activity.listeners.delete(onActivityChange); pageLeft = true; syncPresence(); });
  window.addEventListener('pageshow', () => { pageLeft = false; activity.listeners.add(onActivityChange); onActivityChange(); }); // back from the page cache
  document.addEventListener('visibilitychange', () => syncPresence());
  const foregroundOf = s => !pageLeft && shownTerminal() === s && activeNow();
  function sendPresence(s, force = false) {
    const ws = s.ws;
    if (s.disposed || !ws || ws.readyState !== WebSocket.OPEN || TerminalProtocol.state(ws).mode !== 'binary') return;
    const foreground = foregroundOf(s);
    if (!force && s.presenceWs === ws && s.presence === foreground) return;
    s.presenceWs = ws;
    s.presence = foreground;
    try { TerminalProtocol.send(ws, { type: 'presence', foreground }); } catch { /* closing */ }
  }
  function syncPresence() {
    for (const s of warm) sendPresence(s);
  }
  queueMicrotask(onActivityChange); // starts the idle timer once the whole page script has run

  // Closes the warm sessions of one terminal (it is restarted or deleted), or all of them.
  function closeWarm(match = () => true) {
    for (const s of warm.filter(match)) disposeSession(s);
  }

  function connect() {
    hideShown();
    if (!task || !terminalId) { closeNotebook(); closeChat(); return; }
    // A shell notebook has no terminal socket: its view is mounted over the terminal area instead (`showNotebook`).
    const shownRow = terminals.find(row => row.terminal_id === terminalId);
    if (shownRow && shownRow.agent === 'notebook') { showNotebook(shownRow); return; }
    closeNotebook();
    // A Claude chat session has no terminal socket either (`showChat`).
    if (shownRow && shownRow.ui === 'chat') { showChat(shownRow); return; }
    closeChat();
    const key = warmKey(source, task.id, terminalId);
    const kept = warm.find(item => item.key === key && !item.disposed);
    if (kept) { showWarm(kept); return; }
    ui.set({ empty: null });
    const el = document.createElement('div');
    el.className = 'h5-xterm';
    el.dataset.terminalId = terminalId;
    el.dataset.taskId = String(task.id);
    terminalHost.append(el);
    const term = new Terminal({
      allowProposedApi: true, // needed by the Unicode 11 addon
      cursorBlink: true,
      fontSize: terminalFontSize(), // 13px on a computer, 12px on a phone
      fontFamily: TERMINAL_FONT_FAMILY,
      theme: { ...TERMINAL_THEME },
      scrollback: 5000,
      // Hyperlinks printed by programs with OSC 8 (the visible text may differ from the real address): only http(s) is opened, after
      // the real address is confirmed; any other scheme (javascript:, data:, file:) is ignored silently.
      linkHandler: {
        allowNonHttpProtocols: false,
        activate(event, uri) {
          if (/^https?:\/\//i.test(uri)) void activateLink(event, uri, s);
        },
      },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11'; // same width rules as the server snapshot
    const cursor = TerminalInputLine.trackCursor(term); // is the cursor shown: what `readPromptRow` and translate-and-send go by
    term.open(el);
    // Tapping the terminal must not open the on-screen keyboard (xterm focuses its helper textarea on every touch): the
    // textarea stays focusable for a hardware keyboard but asks for no on-screen keyboard, ever: the "Terminal keyboard" key shows the page's own keyboard instead.
    noScreenKeyboard(term);
    // workDir: the terminal's own directory (it keeps the one it was created in when the task's directory changes later); an older Engine sends none.
    const own = terminals.find(row => row.terminal_id === terminalId);
    const s = { term, fit, el, cursor, ws: null, timer: null, attempts: 0, paused: false, disposed: false, task, terminalId, source, key, workDir: (own && own.work_dir) || null };
    session = s;
    refreshOwnAddresses(); // a link of this terminal is told apart by them
    warm = [s, ...warm];
    while (warm.length > WARM_MAX) disposeSession(warm[warm.length - 1]);
    // Both input modes (terminal-clipboard.js), one rule: copy on select. A finished mouse selection, Cmd+C / Ctrl+Shift+C, the double / triple tap
    // below and a program's OSC 52 copy right after the user's own gesture on this terminal are written at once; a program's copy without one
    // shows the bar with a preview first (`state.clipboard`). Only the shown terminal may copy.
    if (typeof TerminalClipboard !== 'undefined') s.clipboard = TerminalClipboard.attach(term, el, { isActive: () => session === s && !s.disposed && !s.el.hidden, foreground: () => foregroundOf(s) });
    attachFileLinks(s);
    attachOwnAddresses(s);
    attachGestures(s); // a sideways pan moves the wide terminal; vertical scrolling is xterm's and the mouse handle's
    // Pasted images or files (long-press paste in the xterm textarea, files copied in the file manager) are uploaded like picked ones, all of them
    // in order (at most UPLOAD_MAX_FILES, checked by upload); plain text keeps xterm's own paste.
    el.addEventListener('paste', event => {
      const files = [...(event.clipboardData?.items || [])].filter(entry => entry.kind === 'file');
      if (!files.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void upload(s, files.map(entry => entry.getAsFile()));
    }, true);
    // Files dropped on the terminal are uploaded too (without this the browser opens the file and leaves the page); the link goes where typing goes.
    el.addEventListener('dragover', event => { if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault(); });
    el.addEventListener('drop', event => {
      const files = [...(event.dataTransfer?.files || [])];
      if (!files.length) return;
      event.preventDefault();
      void upload(s, files);
    });
    // An input method's auto-paired “” or 【】 followed by its Left key becomes one character (terminal-ime-pairs.js); all of xterm's data goes through it.
    s.imePairs = TerminalImePairs.attach(term, data => typed(s, data));
    term.onData(data => s.imePairs.forward(data));
    TerminalIme.attach(term, data => s.imePairs.forward(data)); // the Apple Chinese keyboard's spaces and punctuation, which xterm drops
    term.onResize(() => { if (!s.paused && !s.sync) sendResize(s); requestAnimationFrame(() => layoutWide(s)); }); // only the shown one (sendResize)
    term.onWriteParsed(() => { if (s.follow && session === s) followCursor(s); }); // the wide terminal keeps the cursor in view
    term.onRender(() => readPromptRow(s)); // the input line follows the program's prompt row
    let cursorFrame = 0;
    term.onCursorMove(() => { // the cursor decides how far the terminal is shifted while the keyboard is open
      if (!keyboardOpen || cursorFrame) return;
      cursorFrame = requestAnimationFrame(() => { cursorFrame = 0; if (session === s && !s.disposed) holdTerminalSize(); });
    });
    s.observer = new ResizeObserver(() => refit(s));
    s.observer.observe(el);
    const screen = el.querySelector('.xterm-screen');
    if (screen) { s.cellObserver = new ResizeObserver(() => publishCell(s)); s.cellObserver.observe(screen); }
    holdTerminalSize();
    refit(s);
    open(s);
    ackShown();
    focusTerminalSoon(s);
  }
  // With a keyboard (a computer, or a tablet with a hardware keyboard) the terminal that was just shown takes the focus, so typing goes there at once;
  // not when the person is typing somewhere else or a dialog is open. On a touch screen without a keyboard nothing is focused (no on-screen keyboard).
  // While our input row lies open over the prompt row it is where typing goes, so it takes the focus in the terminal's place; `own` asks for the
  // terminal itself (the row was just handed to it).
  function focusTerminalSoon(s, own = false) {
    if (!deskKeys()) return;
    setTimeout(() => {
      if (session !== s || s.disposed || modalOpen() || editing(document.activeElement)) return;
      if (ui.get().wide && ui.get().attention && ui.get().attention.open) return; // the T-Attention panel lies over it (the panel's close hands the focus back)
      if (!own && bottomArea.getAttribute('data-block') === 'open') translateInput.focus({ preventScroll: true });
      else s.term.focus();
    }, 0);
  }
  // A layer that opened by itself before the terminal took the focus (the "Updated to v…" dialog, UpdatedNotice.jsx) hands it back here once it is gone.
  ui.actions.focusTerminal = own => { if (session && !session.disposed) focusTerminalSoon(session, own === true); };
  // ── Sideways: the wide terminal (public/js/terminal-gestures.js; "Terminal width" in docs/design/page-terminal-and-bottom-bar.md) ──
  // Terminal width, one setting for this device (localStorage): 'fit' gives the PTY the columns that fit the screen; 'wide' gives it `cols`
  // (200 / 500 / 1000 / 2000, never fewer than fit), so programs that wrap their own output (Claude Code) keep whole sentences, and the screen,
  // wider than the view, moves sideways. Only the shown terminal sizes its PTY (sendResize), and the server lets one client own a terminal.
  const widthPref = { mode: store.get('terminal-width') === 'wide' ? 'wide' : 'fit', cols: TerminalGestures.wideCols(store.get('terminal-wide-cols')) };
  const wideMin = () => (widthPref.mode === 'wide' ? widthPref.cols : 0);
  const screenOf = s => s.el.querySelector('.xterm-screen');
  function wideGeometry(s) {
    const screen = screenOf(s);
    return { content: screen ? screen.offsetWidth : 0, visible: s.el.clientWidth };
  }
  const maxOffsetOf = s => { const { content, visible } = wideGeometry(s); return TerminalGestures.maxOffset(content, visible); };
  // The sideways offset is a transform on .xterm-screen: xterm reads its mouse, selection and link positions from that element's bounding box,
  // which includes the transform, and the viewport (xterm's own vertical scroller) keeps the visible width.
  function setOffset(s, px) {
    const { content, visible } = wideGeometry(s);
    s.offset = TerminalGestures.clampOffset(px, content, visible);
    const screen = screenOf(s);
    if (screen) screen.style.transform = s.offset ? `translateX(${-s.offset}px)` : '';
  }
  function layoutWide(s) {
    if (s.disposed) return;
    s.el.classList.toggle('h5-wide', maxOffsetOf(s) > 0);
    setOffset(s, s.offset || 0);
    if (s === session) publishWidth();
  }
  function publishWidth() {
    const current = session && !session.disposed ? session.term.cols : 0;
    const now = ui.get().terminalWidth;
    if (now && now.mode === widthPref.mode && now.cols === widthPref.cols && now.current === current) return;
    ui.set({ terminalWidth: { mode: widthPref.mode, cols: widthPref.cols, current } });
  }
  function cursorBox(s) {
    const { content } = wideGeometry(s);
    const cell = s.term.cols ? content / s.term.cols : 0;
    const x = s.term.buffer.active.cursorX;
    return { left: x * cell, right: (x + 1) * cell, cell };
  }
  function cursorInView(s) {
    if (!maxOffsetOf(s)) return true;
    const box = cursorBox(s);
    return TerminalGestures.inView(s.offset || 0, box.left, box.right, wideGeometry(s).visible);
  }
  // Keeps the cursor (where the user types) in view after input and output, while the user has not panned it away (`s.follow`; input sets it again).
  function followCursor(s) {
    // The class first: in Fit mode nothing is measured (this runs on every chunk of output).
    if (s.disposed || s !== session || !s.follow || !s.el.classList.contains('h5-wide') || (s.gestures && s.gestures.panning()) || !maxOffsetOf(s)) return;
    const { content, visible } = wideGeometry(s);
    const box = cursorBox(s);
    setOffset(s, TerminalGestures.followOffset({ offset: s.offset || 0, left: box.left, right: box.right, visible, content, margin: box.cell * TerminalGestures.FOLLOW_MARGIN }));
  }
  function setTerminalWidth({ mode = widthPref.mode, cols = widthPref.cols } = {}) {
    const next = { mode: mode === 'wide' ? 'wide' : 'fit', cols: TerminalGestures.wideCols(cols) };
    if (next.mode === widthPref.mode && next.cols === widthPref.cols) return;
    Object.assign(widthPref, next);
    store.set('terminal-width', next.mode);
    store.set('terminal-wide-cols', next.cols);
    if (!store.get('terminal-width-noted')) {
      store.set('terminal-width-noted', '1');
      tell('The new width applies to new output. Text that is already wrapped stays as it is; full-screen programs redraw.');
    }
    publishWidth();
    const s = session; // a hidden warm terminal refits when it is shown again (showWarm)
    if (s && !s.disposed) { s.follow = true; refit(s); followCursor(s); }
  }
  ui.actions.setTerminalWidth = setTerminalWidth;
  ui.actions.toggleTerminalWidth = () => setTerminalWidth({ mode: widthPref.mode === 'wide' ? 'fit' : 'wide' });
  // The sideways position indicator: a thin bar at the bottom of the wide terminal, shown only while the user pans it. It is never a control.
  let indicator = null;
  function showScroll(s) {
    if (s !== session || s.disposed) return;
    const { content, visible } = wideGeometry(s);
    const max = TerminalGestures.maxOffset(content, visible);
    if (!max) return;
    if (!indicator || !indicator.isConnected) {
      indicator = document.createElement('div');
      indicator.className = 'h5-scroll-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      terminalHost.append(indicator);
    }
    const size = Math.max(24, Math.round(visible * visible / content));
    indicator.style.setProperty('--h5-ind-size', `${size}px`);
    indicator.style.setProperty('--h5-ind-pos', `${Math.round((visible - size) * (s.offset || 0) / max)}px`);
    indicator.classList.add('shown');
    clearTimeout(indicator.hideTimer);
    indicator.hideTimer = setTimeout(() => indicator.classList.remove('shown'), 700);
  }
  function attachGestures(s) {
    s.offset = 0;
    s.follow = true;
    if (typeof TerminalGestures === 'undefined') return;
    s.gestures = TerminalGestures.attach(s.el, {
      // Not while the copy view is open.
      active: () => session === s && !s.disposed && ui.get().copyText === null,
      offset: { get: () => s.offset || 0, set: px => setOffset(s, px), max: () => maxOffsetOf(s) },
      onScroll: () => showScroll(s),
      onHorizontalEnd: () => { s.follow = cursorInView(s); },
    });
  }

  function open(s, takeover = false) {
    clearOwnerPrompt(s);
    const taken = takeover ? (dropEarlySocket(), null) : takeEarlySocket(s);
    const ws = taken ? taken.ws : new WebSocket(socketUrl(s.source, s.task.id, s.terminalId, takeover));
    ws.binaryType = 'arraybuffer';
    s.ws = ws;
    s.sync = false; // decided again by the history of this connection
    forgetAsk(s);
    s.sentSize = null;
    if (s.heartbeat) s.heartbeat.stop();
    // A half-open connection never fires onclose (phone slept): close it ourselves and go through the normal reconnect.
    const heartbeat = s.heartbeat = TerminalProtocol.heartbeat(ws, () => {
      try { ws.close(); } catch { /* already closed */ }
      closed({ code: 1006 });
    });
    ws.onopen = () => {
      if (s.ws !== ws || s.disposed) return;
      s.attempts = 0;
      s.lost = null;
      s.trying = false;
      s.closedBy = null;
      dropOffline(s); // the terminal is back: "Not sent" is no longer true
      syncLink();
      refit(s);
      sendResize(s);
    };
    ws.onmessage = event => {
      if (s.ws !== ws || s.disposed) return;
      heartbeat.touch();
      const message = TerminalProtocol.parse(ws, event.data); // null: terminal output, never a control message
      if (message) {
        if (message.type === 'history') {
          if (noteBoot(s.source, message.boot_id)) reconnectEngine(s.source, true); // the service restarted: the terminals it ended come back too
          replay(s, ws, message);
          sendPresence(s, true); // once after every (re)connect
          viewer?.skipped(warmKey(s.source, s.task.id, s.terminalId), message.continue_skipped === true);
        }
        else if (message.type === 'continue_skipped') viewer?.skipped(warmKey(s.source, s.task.id, s.terminalId), message.skipped === true);
        else if (message.type === 'resized') resized(s, message);
        else if (message.type === 'open-link') offerLink(s, ws, message);
        return; // history-page, pong
      }
      s.term.write(typeof event.data === 'string' ? event.data : new Uint8Array(event.data));
    };
    function closed(event) {
      heartbeat.stop();
      if (s.ws !== ws || s.disposed) return;
      s.ws = null;
      s.trying = false;
      s.closedAt = Date.now();
      if (/task[_ ]archived/i.test(event.reason || '')) { s.closedBy = 'archived'; archivedElsewhere(s.source, s.task.id); return; } // never reconnects
      if (event.code === 4011) { // switched to a Claude chat: this terminal is over
        const shown = s === session;
        const own = viewer.switching(warmKey(s.source, s.task.id, s.terminalId)); // this page asked: its answer shows the chat
        disposeSession(s);
        if (shown) { showEmpty('Loading…'); if (!own) void followSwitch(s.source, s.task.id, s.terminalId, 'chat'); }
        return;
      }
      if (TerminalOwner.isBlocked(event.code)) {
        s.closedBy = 'owner';
        if (session !== s) { disposeSession(s); return; } // a hidden warm terminal taken over elsewhere: shown again, it asks then
        clearOwnerPrompt(s);
        s.ownerPrompt = TerminalOwner.prompt(s.el.parentElement || s.el, event.code, () => { s.ownerPrompt = null; if (session === s && !s.disposed) open(s, true); });
        return;
      }
      if (event.code === 1000 || event.code === 1008) {
        s.closedBy = 'exit';
        s.lost = { retryAt: null }; // "Disconnected." with Reconnect now, no retry is planned (a service restart brings it back: `watchRecovery`)
        syncLink();
        if (s === session) void checkArchived(s).then(() => { if (!s.disposed) return checkGone(s); });
        watchRecovery();
        return;
      }
      s.closedBy = 'lost';
      if (s === session) void checkGone(s); // a task that is gone can also be refused before a socket opens, which reads as a lost connection
      const delay = Math.min(1000 * (2 ** s.attempts), 30000);
      s.attempts += 1;
      s.lost = { retryAt: Date.now() + delay };
      syncLink();
      s.timer = setTimeout(() => { s.timer = null; if (session === s && !s.disposed) open(s); }, delay);
      watchRecovery();
    }
    ws.onclose = closed;
    ws.onerror = () => {};
    // The early socket: what it got before this terminal existed is handled now, in order.
    if (taken) for (const [handler, event] of taken.events) { if (s.ws !== ws || s.disposed) break; ws[handler](event); }
  }

  // The server sends the saved screen first; input is held back until it has been drawn.
  function replay(s, ws, message) {
    s.paused = true;
    s.queued = '';
    s.term.reset();
    s.cursor.reset(); // the replayed screen says whether it is hidden
    if (s.fileLinks) s.fileLinks.resetCwd(); // the shell may be a new one; it reports again at its next prompt, the server knows meanwhile
    if (Number.isInteger(message.cols) && Number.isInteger(message.rows) && message.cols >= 2 && message.cols <= 1000 && message.rows >= 1 && message.rows <= 1000) {
      s.term.resize(message.cols, message.rows);
    }
    s.sync = message.resize_sync === true && Number.isInteger(message.cols) && Number.isInteger(message.rows);
    s.ptySize = s.sync ? { cols: message.cols, rows: message.rows } : null;
    forgetAsk(s);
    // `onopen` sent a size before this history said how to ask: the history may carry the size from before it, and the PTY takes it. So it counts as asked.
    if (s.sync && s.sentSize && (s.sentSize.cols !== message.cols || s.sentSize.rows !== message.rows)) awaitAnswer(s, s.asked = s.sentSize);
    const history = typeof message.data === 'string' ? message.data : '';
    const write = s.clipboard ? (data, done) => s.clipboard.writeHistory(data, done) : (data, done) => s.term.write(data, done); // a replayed OSC 52 never asks again
    write(history, () => {
      if (s.ws !== ws || s.disposed) return;
      refit(s);
      s.term.scrollToBottom();
      sendResize(s);
      // Animation frames do not run in a hidden tab, so a timer clears the flag there (and as a fallback when frames stall).
      // The box may have changed during the pause (the page still lays itself out), when `refit` and `term.onResize` send nothing.
      const unpause = () => { if (s.ws === ws && s.paused) { s.paused = false; flushQueued(s); checkSize(s); } };
      if (document.visibilityState === 'hidden') unpause();
      else { requestAnimationFrame(() => requestAnimationFrame(unpause)); setTimeout(unpause, 300); }
    });
  }

  // Ends the shown terminal's connection and view for good (it is restarted or deleted, or the page shows something else for a long time).
  function disconnect() {
    const s = session;
    session = null;
    if (s) disposeSession(s);
    closeNotebook();
    closeChat();
  }
  function disposeSession(s) {
    if (s.disposed) return;
    if (optionBox && optionBox.s === s) leaveOptionBox(false);
    if (session === s) { session = null; dropOffline(); }
    warm = warm.filter(item => item !== s);
    clearOwnerPrompt(s);
    s.disposed = true;
    forgetAsk(s);
    s.gestures?.dispose();
    clearTimeout(s.timer);
    s.imePairs?.dispose();
    s.heartbeat?.stop();
    s.observer?.disconnect();
    s.cellObserver?.disconnect();
    s.clipboard?.dispose();
    if (s.ws) { const ws = s.ws; s.ws = null; try { ws.close(); } catch { /* already closed */ } }
    disposeTerm(s.term);
    s.el.remove();
  }
  // xterm 5.5 never disposes its screen-DPR monitor, which keeps a window `resize` listener and a matchMedia listener per terminal: two leaked listeners
  // for every terminal ever opened. It is disposed here after the terminal (a private field; nothing happens when a later xterm renames it).
  function disposeTerm(term) {
    const monitor = term._core && term._core._coreBrowserService && term._core._coreBrowserService._screenDprMonitor;
    term.dispose();
    try { if (monitor && typeof monitor.dispose === 'function') monitor.dispose(); } catch { /* already gone */ }
  }

  // Phones drop sockets in the background; reconnect when the page comes back.
  let warmIdle = 0;
  function sleepWarm() { // the page has been hidden for WARM_IDLE_MS: close every socket; the shown terminal keeps its view and connects when shown
    warmIdle = 0;
    for (const s of warm) {
      if (s !== session) { disposeSession(s); continue; }
      clearTimeout(s.timer);
      s.timer = null;
      s.heartbeat?.stop();
      if (s.ws) { const ws = s.ws; s.ws = null; try { ws.close(); } catch { /* already closed */ } }
    }
  }
  window.addEventListener('pageshow', () => checkSize(session));
  document.addEventListener('visibilitychange', () => {
    void syncWakeLock();
    clearTimeout(warmIdle);
    warmIdle = 0;
    if (document.visibilityState !== 'visible') { warmIdle = setTimeout(sleepWarm, WARM_IDLE_MS); return; }
    fitViewport();
    settleViewport(); // iOS can report the real height late and send no event
    ackShown(); // the person is looking again: a terminal that finished meanwhile is seen now
    checkSize(session); // nothing is sent when the sizes agree
    if (session && !session.ws && !session.timer) open(session);
    else if (session && !session.ws && session.timer) { clearTimeout(session.timer); session.timer = null; open(session); } // do not wait out the backoff
  });

  // ── Recovery after a service restart ("Recovery after a service restart" in docs/design/terminals.md; decisions in public/js/restart-recover.js) ──
  // While a terminal of an engine is disconnected the page asks that engine whether it is back (this machine: GET /api/system/version; a linked engine:
  // GET {activityBase}/info, the proxy's live read of its /v1/info, which carries `boot_id` too) every 2 s for the first minute and then every 5 s, for at most
  // 10 minutes, only while the page is visible (shown again, it asks at once). The first answer reconnects every disconnected terminal of that engine at once
  // (the shown one first). A terminal closed with 1000 / 1008
  // (what a shutdown sends) comes back only when the `boot_id` is another one than this page saw last: the service restarted. The `boot_id` is also in the
  // `history` message of every connection, so an engine that has no `boot_id` in its info is found out there. A restart also reads again what the page
  // keeps from the engine (task list, the open lists, the activity feed). The ordinary backoff of `open` / `closed` goes on beside it.
  const bootSeen = new Map(); // source key -> the boot_id last seen
  const recover = { timer: 0, startedAt: 0, probing: false };
  const recoverRows = () => warm.filter(s => !s.disposed).map(s => ({ key: s.key, sourceKey: s.source.key, connected: Boolean(s.ws), disposed: s.disposed, shown: s === session, closedBy: s.closedBy || null, closedAt: s.closedAt || 0 }));
  // Records the boot id of an engine; true when it is another one than before (the engine restarted), and what the page keeps from it is read again.
  function noteBoot(from, id) {
    if (typeof id !== 'string' || !id) return false;
    const was = bootSeen.get(from.key);
    bootSeen.set(from.key, id);
    if (!TARestart.bootChanged(was, id)) return false;
    serviceRestarted(from);
    return true;
  }
  function reconnectSession(s) {
    if (s.disposed || s.ws) return;
    clearTimeout(s.timer);
    s.timer = null;
    s.attempts = 0;
    s.trying = true;
    if (s === session) { s.lost = { retryAt: null }; syncLink(); }
    open(s);
  }
  function reconnectEngine(from, restarted) {
    for (const key of TARestart.toReconnect(recoverRows(), from.key, { restarted })) {
      const s = warm.find(item => item.key === key);
      if (s) reconnectSession(s);
    }
  }
  // What the page keeps from an engine that restarted: its task list and services, the open lists of its tasks, the rows of the shown task, the activity feed
  // (its reconnect backoff may be 30 s) and the shared page state. T-Attention's stream is the EventSource of attention-feed.mjs, which the browser retries by itself.
  function serviceRestarted(from) {
    const hit = from === LOCAL ? listedSources() : [from];
    for (const item of hit) {
      void loadSource(item);
      const f = feeds.get(item.key);
      if (f && !f.live) { f.retry = 0; void connectFeed(f); }
    }
    for (const peek of [...peeks.values()]) {
      const row = hit.includes(peek.source) ? findTask(peek.source, peek.taskId) : null;
      if (row) void loadPeek(peek.source, row);
    }
    if (hit.includes(source)) void refreshShownRows();
    if (from === LOCAL && PageState && PageState.load) void PageState.load();
    for (const item of hit) void recheckRestartReport(item, 0);
  }
  // What the restart interrupted ("Telling the person" in docs/design/terminals.md): the engine's `restart_report` (GET /api/system/version, a linked engine's /v1/info through
  // its proxy). One notice per boot id and device (the id is kept in this browser, so the reload after an update does not tell it again), once the server has typed or given up
  // every continue; until then the page asks again every few seconds.
  const restartTimers = new Map(); // source key -> the timer of the next ask
  const restartNoticed = () => { try { const value = JSON.parse(LocalKeys.get('h5-restart-noticed') || '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
  function noteRestartReport(from, report, tries) {
    if (!report) return;
    const noticed = restartNoticed();
    const verdict = TARestart.reportState(report, noticed[from.key], Date.now());
    clearTimeout(restartTimers.get(from.key));
    restartTimers.delete(from.key);
    if (verdict === 'wait' && tries < TARestart.REPORT_POLL_TRIES) {
      restartTimers.set(from.key, setTimeout(() => void recheckRestartReport(from, tries + 1), TARestart.REPORT_POLL_MS));
      return;
    }
    if (verdict !== 'show') return;
    LocalKeys.set('h5-restart-noticed', JSON.stringify({ ...noticed, [from.key]: report.boot_id }));
    void tellRestart(from, report);
  }
  // The notice names the sessions that need the person, from the list of interrupted sessions; an engine that cannot say (an older one) gets the counts only.
  async function tellRestart(from, report) {
    const detail = await readRestartDetail(from);
    const need = TARestart.needNames(detail).map(keep);
    const stopped = TARestart.stoppedNames(detail).map(keep);
    const where = from === LOCAL ? '' : ` \u00B7 ${keep(from.label)}`;
    ui.notifyEvent({
      title: `${tr(TARestart.REPORT_TITLE)}${where}`, message: TARestart.reportSentences(report, need, stopped).map(sentence => tr(sentence)).join(' '), kind: 'session', key: `restart-report:${from.key}:${report.boot_id}`,
      ...(need.length || stopped.length ? { open: () => ui.actions.openRestartList(), actions: [{ label: 'Show', run: () => ui.actions.openRestartList() }], ms: 30000 } : null),
    });
  }
  // ── The list "Interrupted by the restart" ("The list and the reminder" in docs/design/terminals.md; RestartList.jsx) ──
  const restartApi = from => (from === LOCAL ? '/api/restart-continue/report' : `${from.tasksBase.replace(/\/tasks$/, '')}/restart-report`);
  // The engine's detail, or null when it cannot be read (offline, an older engine).
  const readRestartDetail = from => api('GET', restartApi(from)).catch(() => null);
  const restartList = () => ui.get().restartList;
  const setRestartList = change => { const now = restartList(); if (now) ui.set({ restartList: { ...now, ...change(now) } }); };
  let restartSeq = 0;
  async function loadRestartList() {
    const seq = ++restartSeq;
    const asked = listedSources().filter(from => from.status !== 'offline');
    const answers = await Promise.all(asked.map(async from => {
      try { return { from, detail: await api('GET', restartApi(from)) }; }
      catch (error) { return { from, error }; }
    }));
    if (seq !== restartSeq || !restartList() || !restartList().open) return;
    const previous = new Map(restartList().rows.map(row => [row.key, row]));
    const rows = [];
    const problems = [];
    for (const { from, detail, error } of answers) {
      const marked = from !== LOCAL && Object.keys((snapshotOf(from) || {}).restart_marks || {}).length > 0;
      if (error && (from === LOCAL || marked)) problems.push(`The interrupted sessions of ${from === LOCAL ? 'this machine' : from.label} could not be read.`);
      for (const row of TARestart.openRows(detail)) {
        const key = `${from.key}:${row.task_id}:${row.terminal_id}`;
        const before = previous.get(key);
        rows.push({ ...row, key, sourceKey: from.key, engine: from === LOCAL ? '' : from.label, ...(before && before.error ? { error: before.error } : {}), ...(before && before.busy ? { busy: true } : {}) });
      }
    }
    setRestartList(() => ({ loading: false, rows, problems }));
  }
  const restartRow = key => (restartList() ? restartList().rows.find(row => row.key === key) : null);
  const patchRestartRow = (key, change) => setRestartList(now => ({ rows: now.rows.map(row => (row.key === key ? { ...row, ...change } : row)) }));
  ui.actions.openRestartList = () => {
    ui.set({ restartList: { open: true, loading: true, rows: [], problems: [] } });
    void listsKnown.then(loadRestartList);
  };
  ui.actions.closeRestartList = () => setRestartList(() => ({ open: false }));
  ui.actions.restartOpen = key => {
    const row = restartRow(key);
    if (!row) return;
    ui.actions.closeRestartList();
    void ui.actions.openTerminalLink({ sourceKey: row.sourceKey, taskId: row.task_id, terminalId: row.terminal_id });
  };
  ui.actions.restartContinue = async key => {
    const row = restartRow(key);
    const from = row && sources.find(item => item.key === row.sourceKey);
    if (!from || row.busy) return;
    patchRestartRow(key, { busy: true, error: '' });
    try {
      await api('POST', `${restartApi(from)}/continue`, { task_id: row.task_id, terminal_id: row.terminal_id });
      setRestartList(now => ({ rows: now.rows.filter(item => item.key !== key) }));
    } catch (error) { patchRestartRow(key, { busy: false, error: TARestart.refusalWords(error.message) }); }
  };
  ui.actions.restartContinueAll = async () => {
    const keys = (restartList() ? restartList().rows : []).filter(row => TARestart.canContinue(row) && !row.busy).map(row => row.key);
    for (const key of keys) await ui.actions.restartContinue(key);
  };
  // The marks of the feeds are the unsettled sessions: the menu entry follows them, and an open list reads again when they change.
  let restartMarksSeen = '';
  function syncRestartMarks() {
    const marks = listedSources().map(from => [from.key, (snapshotOf(from) || {}).restart_marks || {}]).filter(([, value]) => Object.keys(value).length);
    const text = JSON.stringify(marks);
    if (text === restartMarksSeen) return;
    restartMarksSeen = text;
    ui.set({ restartPending: marks.length > 0 });
    if (restartList() && restartList().open) void loadRestartList();
  }
  async function recheckRestartReport(from, tries) {
    if (document.visibilityState !== 'visible') return;
    const answer = await readAlive(from === LOCAL ? '/api/system/version' : infoUrl(from));
    if (answer && answer.restart_report) noteRestartReport(from, answer.restart_report, tries);
  }
  async function refreshShownRows() {
    const current = task;
    const from = source;
    if (!current || terminalsState !== 'ready') return;
    const seq = terminalsSeq;
    const asked = sessionOrder.clock;
    const askedAt = Date.now();
    let rows;
    try { rows = await api('GET', `${from.tasksBase}/${current.id}/terminals`); } catch { return; }
    if (task !== current || seq !== terminalsSeq || !Array.isArray(rows)) return;
    terminals = inSavedOrder(taskRef(from, current.id), rows, asked);
    terminalsAt = askedAt;
    if (terminalId && !terminals.some(row => row.terminal_id === terminalId)) { terminalsLoaded = loadTerminals(); return; } // the shown one did not survive
    renderTabs();
  }
  async function readAlive(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(url, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, cache: 'no-store', signal: ctrl.signal });
      return res.ok ? await res.json().catch(() => ({})) : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }
  async function probeEngine(key) {
    const from = sources.find(item => item.key === key);
    if (!from) return;
    const answer = await readAlive(from === LOCAL ? '/api/system/version' : infoUrl(from));
    if (!answer) return; // still down
    const restarted = noteBoot(from, answer.boot_id);
    reconnectEngine(from, restarted);
  }
  async function recoverTick() {
    recover.timer = 0;
    if (document.visibilityState !== 'visible') return; // shown again: `resumeRecovery`
    const engines = TARestart.engines(recoverRows());
    if (!engines.length || TARestart.pollDelay(Date.now() - recover.startedAt) === null) return;
    recover.probing = true;
    try { await Promise.all(engines.map(probeEngine)); } finally { recover.probing = false; }
    const next = TARestart.pollDelay(Date.now() - recover.startedAt);
    if (next !== null && !recover.timer && document.visibilityState === 'visible' && TARestart.engines(recoverRows()).length) recover.timer = setTimeout(recoverTick, next);
  }
  // A terminal was lost: start asking (a poll already on its way goes on with its own clock).
  function watchRecovery() {
    if (recover.timer || recover.probing || document.visibilityState !== 'visible' || !TARestart.engines(recoverRows()).length) return;
    recover.startedAt = Date.now();
    recover.timer = setTimeout(recoverTick, TARestart.FAST_MS);
  }
  // The page is shown again: ask at once (a hidden page paused the polling), for 10 minutes more.
  function resumeRecovery() {
    clearTimeout(recover.timer);
    recover.timer = 0;
    if (recover.probing || !TARestart.engines(recoverRows()).length) return;
    recover.startedAt = Date.now();
    void recoverTick();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeRecovery();
    else { clearTimeout(recover.timer); recover.timer = 0; }
  });

  // ── Terminal "done" acknowledgement ──
  // The server keeps each terminal's activity state: running, done (finished, not yet seen) or idle (lib/terminal-activity.js). Seeing a finished
  // terminal is what clears 'done': when a terminal is shown while the page is visible, when the shown one turns 'done' while it is visible (pushed, see below), and when
  // the page becomes visible again, `POST {tasksBase}/{task}/terminal/ack` tells the server (local, Engine `/v1` and the remote proxy alike; the server
  // ignores it unless the state is 'done'). The next-session button then sees that terminal as idle.
  const shownTerminal = () => (session && !session.disposed && document.visibilityState === 'visible' ? session : null);
  function ackShown() {
    const s = shownTerminal();
    if (!s) { ackNotebook(); ackChat(); return; }
    api('POST', `${s.source.tasksBase}/${s.task.id}/terminal/ack`, { terminal_id: s.terminalId }).catch(() => { /* an older Engine, or offline: it stays pending */ });
  }

  // ── Terminal activity push (`GET {activityBase}/terminal-activity/stream`, server-sent events read with fetch) ──
  // The server sends `event: activity` with { activity, subagents } (the answers of the two polling endpoints) on connect and on every change
  // (lib/terminal-activity-stream.js). It drives the session states, the Recent sessions switcher and the "done" ack of the shown terminal.
  // fetch, not EventSource, so the status is seen: 404 / 405 / 501 means an Engine older than the stream (also through the remote proxy), and the page then
  // polls slowly instead (FALLBACK_POLL_MS). Other failures reconnect with a backoff (1 s doubling to 30 s), polling slowly meanwhile. A stream that is
  // silent for STALL_MS (the server sends a comment every 20 s) is taken as dead. The stream is closed while the page is hidden and opened again, with a
  // fresh snapshot, when it is shown: nothing on a hidden page needs the state, and phones drop background connections anyway. Each tab has its own stream.
  // This machine's stream asks for `?state=1`: the shared page state rides on it (`event: page-state`, given to TAPageState.pushed), so a change made
  // on another device or engine shows here in about a second ("The page push" in docs/design/shared-page-state.md).
  const FALLBACK_POLL_MS = 30000;
  const STALL_MS = 50000;
  // One feed per listed service with its own backoff (`feeds`, by source key), none for a service that is hidden or offline. Every stream is a long-lived fetch to this
  // origin and HTTP/1.1 allows about 6 connections: the page keeps at most MAX_STREAMS live (this machine and the service of the shown task first) and polls the others
  // every FALLBACK_POLL_MS, so normal requests are never blocked. WebSockets do not count against that limit; T-Attention has one stream of its own, so 2 stay free.
  const MAX_STREAMS = 3;
  const MAX_STREAMS_H2 = 16; // one connection carries them all
  const streamLimit = () => {
    const nav = performance.getEntriesByType('navigation')[0];
    return /^h[23]/.test((nav && nav.nextHopProtocol) || '') ? MAX_STREAMS_H2 : MAX_STREAMS;
  };
  const feeds = new Map();
  const namingAsked = { opened: new Set(), toasted: new Set() }; // the naming requests this page asked about (syncNaming)
  function feedOf(from) {
    let f = feeds.get(from.key);
    if (!f || f.source !== from) {
      if (f) stopFeed(f);
      f = { source: from, live: false, snapshot: null, ctrl: null, retry: 0, retryTimer: null, poll: null, stall: null, wanted: null, noStream: false };
      feeds.set(from.key, f);
    }
    return f;
  }
  const feedRuns = f => Boolean(f.ctrl || f.retryTimer || f.poll);
  // Decides which feeds run and how: after a change of the services, of what is shown, of what is hidden, of a service going offline or back, and of the page being shown.
  function syncFeeds() {
    if (!listReady) return; // what is listed and hidden is not known yet
    const listed = listedSources();
    for (const [key, f] of feeds) {
      if (listed.includes(f.source) && sources.includes(f.source) && f.source.status !== 'offline') continue;
      stopFeed(f);
      feeds.delete(key);
    }
    if (document.visibilityState !== 'visible') { for (const f of feeds.values()) stopFeed(f); publishActivity(); return; }
    const online = listed.filter(from => from.status !== 'offline');
    const order = [LOCAL, source, ...online].filter((from, index, all) => online.includes(from) && all.indexOf(from) === index);
    const max = streamLimit();
    let streams = 0;
    for (const from of order) {
      const f = feedOf(from);
      const stream = !f.noStream && streams < max;
      if (stream) streams += 1;
      const wanted = stream ? 'stream' : 'poll';
      if (f.wanted === wanted && feedRuns(f)) continue;
      stopFeed(f);
      f.wanted = wanted;
      if (stream) void connectFeed(f); else startFallbackPoll(f);
    }
    publishActivity();
  }
  // The requests that wait for the person, of one snapshot: the browser's and the ones about settings and operations of T-Agent (`setting_requests`,
  // "tcli settings" in docs/design/agent-settings.md). One list: the same cards, notices and counts draw both.
  const requestsIn = snap => [...(Array.isArray(snap && snap.browser_requests) ? snap.browser_requests : []), ...(Array.isArray(snap && snap.setting_requests) ? snap.setting_requests : [])];
  // -> [activity, subagents, waiting_kind, browser_requests, restart_marks, naming_requests, live, browser_answers]. `?kinds=1` answers { activity, waiting_kind, browser_requests?, restart_marks?, naming_requests? }; an older Engine answers
  // the bare activity (task ids are numbers, so it has no "activity" key) and no kinds. The browser requests are left out when the list is empty.
  async function readActivity(from) {
    const [answer, subagents] = await Promise.all([
      api('GET', `${from.activityBase}/terminal-activity?kinds=1`),
      api('GET', `${from.activityBase}/terminal-subagents`).catch(() => ({})), // an Engine older than this feature: no sub-agent information
    ]);
    const withKinds = Boolean(answer && answer.activity && typeof answer.activity === 'object');
    return [withKinds ? answer.activity : answer, subagents, withKinds ? answer.waiting_kind : null, withKinds ? requestsIn(answer) : [], withKinds ? answer.restart_marks : null, withKinds ? answer.naming_requests : null, withKinds ? answer.live : null, withKinds ? answer.browser_answers : null];
  }
  // A failed feed may mean that the service went away: the list is read at once (at most every few seconds), which says so.
  function checkSource(from) {
    if (from.status === 'offline' || Date.now() - from.checkedAt < 5000) return;
    void loadSource(from);
  }
  const snapshotOf = from => {
    const f = feeds.get(from.key);
    return f && from.status !== 'offline' && !hiddenDevices.has(from.key) ? f.snapshot : null;
  };
  // The running and pending terminals of one task, for the Running and Pending filters of the list.
  function activeIn(from, taskId) {
    const snap = snapshotOf(from);
    if (!snap) return { running: 0, pending: 0 };
    const states = snap.activity[taskId] || {};
    const subs = snap.subagents[taskId] || {};
    let running = 0;
    let pending = 0;
    for (const id of new Set([...Object.keys(states), ...Object.keys(subs)])) {
      if (waitKind(snap, taskId, id)) pending += 1; // both kinds of question count as Needs you
      else if (states[id] === 'running' || Number(subs[id]) > 0) running += 1;
      else if (states[id] === 'done') pending += 1;
    }
    return { running, pending };
  }
  // The running ('running', also a running sub-agent), waiting ('select' / 'accept': at that kind of question) and finished-not-seen ('done') terminals of
  // every listed service, for the session header, the Recent list and the switcher (session-state.mjs
  // `columnStatus`): `state.terminalActivity` = { sourceKey: { taskId: { terminalId: state } } }. Set only when it changed.
  // A linked engine that says a request of it can be answered from here, while what is known of it does not list that (not read yet, or updated since):
  // its info is read once per request and the list is published again.
  const answeringAsked = new Set();
  function learnAnswering(from, request) {
    if (ui.settingAnswerBase(request, from) !== null || answeringAsked.has(`${from.key} ${request.id}`)) return;
    answeringAsked.add(`${from.key} ${request.id}`);
    readInfo(from).then(publishActivity, () => { /* an older or offline Engine: no buttons */ });
  }
  function publishActivity() {
    const all = {};
    for (const from of listedSources()) {
      const snap = snapshotOf(from);
      if (!snap) continue;
      const tasks = {};
      for (const taskId of new Set([...Object.keys(snap.activity), ...Object.keys(snap.subagents)])) {
        const states = snap.activity[taskId] || {};
        const subs = snap.subagents[taskId] || {};
        const row = {};
        for (const id of new Set([...Object.keys(states), ...Object.keys(subs)])) {
          const kind = waitKind(snap, taskId, id);
          if (kind) row[id] = kind;
          else if (states[id] === 'running' || Number(subs[id]) > 0) row[id] = 'running';
          else if (states[id] === 'done') row[id] = 'done';
        }
        if (Object.keys(row).length) tasks[taskId] = row;
      }
      if (Object.keys(tasks).length) all[from.key] = tasks;
    }
    if (JSON.stringify(all) !== JSON.stringify(ui.get().terminalActivity || {})) { ui.set({ terminalActivity: all }); }
    noteShownRun(all);
    // The terminals whose process runs, { sourceKey: { taskId: [terminalId] } }: the header's and the Recent list's green dot (session-look.mjs).
    const live = {};
    for (const from of listedSources()) { const snap = snapshotOf(from); if (snap && snap.live && Object.keys(snap.live).length) live[from.key] = snap.live; }
    if (JSON.stringify(live) !== JSON.stringify(ui.get().terminalLive || {})) ui.set({ terminalLive: live });
    // When each waiting session was first seen waiting: "Next session that needs you" opens the one that waited longest (waiting.mjs).
    const since = ui.waiting.track(ui.get().waitSince, all, Date.now());
    if (since !== ui.get().waitSince) ui.set({ waitSince: since });
    // The browser requests that wait for the person on listed tasks ("Browser requests" in docs/design/page-attention.md): the request with what answers
    // it (`answer_base`) and the source and engine that raised it. Only this page publishes them; an Engine without the field contributes nothing.
    const requests = [];
    for (const from of listedSources()) {
      const snap = snapshotOf(from);
      if (!snap) continue;
      const listed = new Set(from.tasks.map(item => String(item.id)));
      for (const request of Array.isArray(snap.browser_requests) ? snap.browser_requests : []) {
        if (!request || !listed.has(String(request.task_id))) continue;
        const setting = request.kind === 'setting';
        // A linked engine's request about its settings has buttons only when that engine takes the answer from here (`ui.settingAnswerBase`).
        if (setting && from.key !== 'local' && request.linked_answer === true) learnAnswering(from, request);
        requests.push({ ...request, source: from.key, engine_name: from.name || from.label, answer_base: setting
          ? ui.settingAnswerBase(request, from)
          : from.key === 'local' ? '/api/browser-approvals' : `${from.activityBase}/browser-approvals` });
      }
    }
    requests.sort((a, b) => (Number(a.created_at) || 0) - (Number(b.created_at) || 0));
    // How the last questions ended (`state.browserAnswers`), set first: a card that leaves finds why in the same draw.
    const answers = [];
    for (const from of listedSources()) {
      const snap = snapshotOf(from);
      for (const answer of (snap && snap.browser_answers) || []) answers.push({ ...answer, source: from.key });
    }
    const changes = {};
    if (JSON.stringify(answers) !== JSON.stringify(ui.get().browserAnswers || [])) changes.browserAnswers = answers;
    if (JSON.stringify(requests) !== JSON.stringify(ui.get().browserRequests || [])) changes.browserRequests = requests;
    if (Object.keys(changes).length) ui.set(changes);
    syncNaming();
  }
  // ── Naming a session after /clear ("Asking for a name after /clear" in docs/design/terminals.md) ──
  // The engine keeps a request on the terminal until the person names the session or skips (`naming_requests` of the activity feed, the same on every device).
  // The page that shows that terminal opens the "Name this session" dialog (screen-name-ask.jsx) at once; a page that shows another session raises a banner with
  // "Name", and the dialog opens when that terminal is shown. Both ask once per request on this page (the request is told apart by its session id). A request
  // that is gone (named or skipped on another device, the shell ended, a newer /clear) closes its dialog and takes its banner back.
  const namingList = () => {
    const list = [];
    for (const from of listedSources()) {
      const snap = snapshotOf(from);
      if (!snap) continue;
      for (const [taskId, byTerminal] of Object.entries(snap.naming_requests || {})) {
        for (const [terminalId, request] of Object.entries(byTerminal || {})) {
          if (!request || typeof request.session_id !== 'string') continue;
          list.push({ from, taskId: String(taskId), terminalId: String(terminalId), key: `naming:${from.instanceId || from.key}|${taskId}|${terminalId}|${request.session_id}` });
        }
      }
    }
    return list;
  };
  function openNameAsk(item) {
    namingAsked.opened.add(item.key);
    ui.dismissNotices(item.key);
    const found = findTask(item.from, item.taskId);
    ui.set({ nameAsk: { key: item.key, sourceKey: item.from.key, taskId: item.taskId, terminalId: item.terminalId, taskTitle: (found && found.title) || '', engine: serviceOf(item.from) || '' } });
  }
  function syncNaming() {
    const list = namingList();
    const live = new Set(list.map(item => item.key));
    const ask = ui.get().nameAsk;
    if (ask && !ask.manual && !live.has(ask.key)) {
      const from = sources.find(item => item.key === ask.sourceKey);
      if (from && snapshotOf(from)) ui.set({ nameAsk: null }); // named or skipped elsewhere, or the shell ended
    }
    ui.dismissNotices(key => key.startsWith('naming:') && !live.has(key));
    const shown = ui.get().shownTarget;
    for (const item of list) {
      if (namingAsked.opened.has(item.key)) continue;
      const here = Boolean(shown) && shown.sourceKey === item.from.key && String(shown.taskId) === item.taskId && String(shown.terminalId) === item.terminalId;
      if (here) { if (!ui.get().nameAsk) openNameAsk(item); continue; }
      if (namingAsked.toasted.has(item.key)) continue;
      namingAsked.toasted.add(item.key);
      const found = findTask(item.from, item.taskId);
      const where = [found && found.title, serviceOf(item.from)].filter(Boolean).join(' \u00B7 ');
      const open = () => openNameAsk(item);
      ui.notifyEvent({ title: tr('Name this session'), message: keep(where), kind: 'session', key: item.key, open, actions: [{ label: 'Name', run: open }], ms: 15000 });
    }
  }
  ui.actions.syncNaming = syncNaming;
  // The "Name this session" dialog the person asked for (a bare `/rename` in a chat): it belongs to no request, so the feed does not close it.
  function askSessionName(from, taskId, terminalId) {
    const found = findTask(from, String(taskId));
    ui.set({ nameAsk: { key: `rename:${from.key}|${taskId}|${terminalId}|${Date.now()}`, manual: true, sourceKey: from.key, taskId: String(taskId), terminalId: String(terminalId), taskTitle: (found && found.title) || '', engine: serviceOf(from) || '' } });
  }
  // `/rename <name>` was saved by the engine: the header, the list and Recent show the name at once.
  async function chatRenamed(from, taskId, terminalId, title) {
    const scope = { from, taskId: String(taskId) };
    changeRecent(scope, String(terminalId), title);
    tell('Session renamed', 'success');
    await showRenamed(scope, String(terminalId), title);
  }
  const nameAskBase = ask => {
    const from = sources.find(item => item.key === ask.sourceKey);
    return from ? { from, url: `${from.tasksBase}/${ask.taskId}/terminals/${encodeURIComponent(ask.terminalId)}` } : null;
  };
  // "Name": the terminal's own rename (it types /rename into Claude); resolves { error } when it failed, the dialog stays.
  ui.actions.nameAskSave = async name => {
    const ask = ui.get().nameAsk;
    const target = ask && nameAskBase(ask);
    if (!target) return { error: tr('Could not name the session') };
    try {
      const renamed = await api('PATCH', target.url, { title: name });
      const title = (renamed && renamed.title) || name;
      const scope = { from: target.from, taskId: ask.taskId };
      const now = ui.get().nameAsk;
      if (now && now.key === ask.key) ui.set({ nameAsk: null });
      changeRecent(scope, ask.terminalId, title);
      await showRenamed(scope, ask.terminalId, title);
      return {};
    } catch (error) { return { error: `${tr('Could not name the session')}: ${tr(error.message)}` }; }
  };
  // Skip (also Escape): the request ends on every device; nothing is renamed.
  ui.actions.nameAskSkip = () => {
    const ask = ui.get().nameAsk;
    if (!ask) return;
    ui.set({ nameAsk: null });
    if (ask.manual) return; // Cancel of a dialog the person opened: nothing to end
    const target = nameAskBase(ask);
    if (target) void api('PATCH', target.url, { dismiss_naming: true }).catch(() => { /* the request ends with the shell or the next /clear anyway */ });
  };
  // A session with a browser question open waits for the person, whatever its agent is doing (the command that asked is still "running"): it shows
  // and counts as a wait for an approval until the question ends.
  function markBrowserWaits(next) {
    const asked = next.browser_requests.filter(request => request && (request.kind === 'action' || request.kind === 'site'));
    if (!asked.length) return;
    next.activity = { ...next.activity };
    next.waiting_kind = { ...next.waiting_kind };
    for (const { task_id: task, terminal_id: id } of asked) {
      next.activity[task] = { ...next.activity[task], [id]: 'done' };
      next.waiting_kind[task] = { ...next.waiting_kind[task], [id]: 'accept' };
    }
  }
  function applyActivity(f, snap) {
    const from = f.source;
    if (feeds.get(from.key) !== f) return;
    const object = value => (value && typeof value === 'object' ? value : {});
    const next = {
      activity: object(snap && snap.activity), subagents: object(snap && snap.subagents), waiting_kind: object(snap && snap.waiting_kind),
      browser_requests: requestsIn(snap),
      restart_marks: object(snap && snap.restart_marks), // { task: { terminal: outcome } }: the sessions that carry "Interrupted by a restart"
      naming_requests: object(snap && snap.naming_requests), // { task: { terminal: { session_id, at } } }: the sessions that ask for a name after /clear (syncNaming)
      live: object(snap && snap.live), // { task: [terminal] }: the terminals whose process runs
      browser_answers: Array.isArray(snap && snap.browser_answers) ? snap.browser_answers : [], // how the browser questions of the last minutes ended
    };
    markBrowserWaits(next);
    const changed = JSON.stringify(next) !== JSON.stringify(f.snapshot);
    f.snapshot = next;
    publishActivity();
    if (changed) syncRestartMarks();
    if (changed) renderTasks(); // the Running and Pending filters
    // The shown terminal finished while the person is looking at it: it is seen (a question stays until it is answered; the server keeps it).
    const s = shownTerminal();
    if (s && s.source === from && ((next.activity[s.task.id] || {})[s.terminalId]) === 'done' && !waitKind(next, s.task.id, s.terminalId)) ackShown();
    else if (!s && notebook && notebook.source === from && ((next.activity[notebook.taskId] || {})[notebook.terminalId]) === 'done') ackNotebook();
    else if (!s && chat && chat.source === from && ((next.activity[chat.taskId] || {})[chat.terminalId]) === 'done') ackChat();
  }
  function stopFeed(f) {
    if (f.ctrl) f.ctrl.abort();
    clearTimeout(f.retryTimer);
    clearTimeout(f.stall);
    clearInterval(f.poll);
    Object.assign(f, { live: false, ctrl: null, retryTimer: null, stall: null, poll: null });
  }
  function startFallbackPoll(f) {
    if (f.poll) return;
    const from = f.source;
    const tick = async () => {
      if (document.visibilityState !== 'visible' || f.live || feeds.get(from.key) !== f) return;
      try {
        const [activity, subagents, kinds, requests, marks, naming, live, answers] = await readActivity(from);
        applyActivity(f, { activity, subagents, waiting_kind: kinds, browser_requests: requests, restart_marks: marks, naming_requests: naming, live, browser_answers: answers });
      } catch { checkSource(from); /* keep the last state */ }
    };
    f.poll = setInterval(() => void tick(), FALLBACK_POLL_MS);
    void tick();
  }
  function retryFeed(f) {
    f.live = false;
    startFallbackPoll(f);
    clearTimeout(f.retryTimer);
    f.retryTimer = setTimeout(() => void connectFeed(f), Math.min(30000, 1000 * 2 ** f.retry++));
    checkSource(f.source);
  }
  async function connectFeed(f) {
    const from = f.source;
    if (f.ctrl) f.ctrl.abort();
    clearTimeout(f.retryTimer);
    clearTimeout(f.stall);
    Object.assign(f, { ctrl: null, retryTimer: null, stall: null, live: false });
    if (document.visibilityState !== 'visible' || feeds.get(from.key) !== f) return;
    const ctrl = new AbortController();
    f.ctrl = ctrl;
    const stalled = () => { clearTimeout(f.stall); f.stall = setTimeout(() => ctrl.abort(), STALL_MS); };
    let res;
    try {
      res = await fetch(`${from.activityBase}/terminal-activity/stream${from === LOCAL && PageState ? '?state=1' : ''}`, { headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/event-stream' }, cache: 'no-store', signal: ctrl.signal });
    } catch { if (f.ctrl === ctrl) retryFeed(f); return; }
    if (f.ctrl !== ctrl) return;
    if (!res.ok || !res.body || !/text\/event-stream/.test(res.headers.get('content-type') || '')) {
      ctrl.abort();
      if ([404, 405, 501].includes(res.status) || res.ok) { f.ctrl = null; f.noStream = true; startFallbackPoll(f); } // no stream on this Engine: poll slowly
      else retryFeed(f);
      return;
    }
    f.live = true;
    f.retry = 0;
    clearInterval(f.poll);
    f.poll = null;
    stalled();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        stalled();
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '');
          }
          if (event === 'activity' && data) { try { applyActivity(f, JSON.parse(data)); } catch { /* a broken message: wait for the next */ } }
          else if (event === 'page-state' && data && from === LOCAL && PageState && PageState.pushed) PageState.pushed(data);
        }
      }
    } catch { /* aborted or dropped */ }
    if (f.ctrl !== ctrl) return; // closed on purpose (hidden page, a service gone)
    clearTimeout(f.stall);
    retryFeed(f);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { syncFeeds(); retryOffline(); }
    else for (const f of feeds.values()) stopFeed(f);
  });

  // ── A hardware keyboard: type to the terminal, Escape back to it, Cmd/Ctrl+K for the search (deskKeys: a computer, or a tablet with a keyboard) ──
  // A dialog, a temporary drawer (task sheet, settings, menus) or the copy view is open: keys belong to it.
  const modalOpen = () => Boolean(document.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]')) || ui.get().copyText !== null || Boolean(ui.get().switcher);
  const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS', 'AltGraph', 'Dead', 'Unidentified', 'Process', 'Compose']);
  // Cmd+K (Apple) or Ctrl+K (others) opens (and closes) the search and command bar. Without the bar (a page that did not load it) it focuses the session search, and on a wide screen
  // a folded sidebar comes back first. Inside the terminal, Ctrl+K stays the shell's own key (kill to the end of the line), so on other systems it works only outside the terminal.
  document.addEventListener('keydown', event => {
    if (mindmap || !deskKeys() || event.defaultPrevented || event.repeat || event.shiftKey || event.altKey || (event.key || '').toLowerCase() !== 'k') return; // the mind map view keeps its keys
    if (APPLE ? !(event.metaKey && !event.ctrlKey) : !(event.ctrlKey && !event.metaKey)) return;
    if (!APPLE && document.activeElement && document.activeElement.closest && document.activeElement.closest('.xterm')) return;
    if (document.querySelector('dialog[open]') || ui.get().copyText !== null) return;
    event.preventDefault();
    event.stopPropagation();
    // The top page: the search and command bar ("Built in step 4" in docs/design/apps-built-steps-1-5.md; it finds apps, sessions, tasks and settings).
    if (ui.actions.toggleCommandBar) { ui.actions.toggleCommandBar({ how: 'key' }); return; }
    ui.actions.openTasks();
    const focusSearch = (tries = 0) => {
      const box = $('h5-task-search-input');
      if (box) { box.focus(); box.select(); } else if (tries < 10) setTimeout(() => focusSearch(tries + 1), 30);
    };
    setTimeout(focusSearch, 0);
  }, true);
  // Cmd+J (Apple) or Ctrl+J (others) opens the Recent sessions sheet of the single view. Ctrl+J is the terminal's line feed, so on other systems
  // Ctrl+J works only outside the terminal (as Ctrl+K above), and Ctrl+Shift+J works also inside it (it would be sent to the terminal as the same key
  // otherwise). It does nothing with a dialog, a menu, a drawer or the copy view open (the sheet itself is not one: the key closes it).
  document.addEventListener('keydown', event => {
    if (mindmap || !deskKeys() || event.defaultPrevented || event.repeat || event.altKey || (event.key || '').toLowerCase() !== 'j') return;
    if (APPLE ? !(event.metaKey && !event.ctrlKey) || event.shiftKey : !(event.ctrlKey && !event.metaKey)) return;
    const inTerminal = Boolean(document.activeElement && document.activeElement.closest && document.activeElement.closest('.xterm'));
    if (!APPLE && !event.shiftKey && inTerminal) return;
    if (document.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]') || ui.get().copyText !== null) return;
    event.preventDefault();
    event.stopPropagation();
    // Pressed again in touch input mode (a tablet's keyboard) it is another press of an opener (the previous session); with a pointer it closes the sheet.
    if (!ui.get().switcher) ui.actions.openSwitcher(); else if (ui.get().input !== 'pointer') ui.actions.pressSwitcher(); else ui.actions.closeSwitcher();
  }, true);
  // Cmd+Shift+O (Apple) or Ctrl+Shift+O (others) opens the New session dialog for the task shown, on its own service, also from inside the terminal: this listens
  // in the capture phase, before xterm (Ctrl+O alone stays the terminal's). The browser's own Cmd/Ctrl+Shift+O (the bookmarks manager in Chrome and Firefox) is
  // prevented whenever the page gets the key. With no task shown, another dialog, a menu or the copy view open (the phone's task sheet does not count), it does
  // nothing; a held key opens the dialog once.
  const otherModalOpen = () => Boolean(document.querySelector('.MuiModal-root:not(.MuiModal-hidden):not(#h5-tasks), dialog[open]')) || ui.get().copyText !== null;
  document.addEventListener('keydown', event => {
    if (mindmap || !deskKeys() || event.defaultPrevented || !event.shiftKey || event.altKey) return;
    if (APPLE ? !(event.metaKey && !event.ctrlKey) : !(event.ctrlKey && !event.metaKey)) return;
    const key = (event.key || '').toLowerCase();
    if (key !== 'o' && !(event.code === 'KeyO' && !/^[a-z]$/.test(key))) return; // another layout: the key in the place of O
    const menu = ui.get().menu;
    const already = Boolean(menu && menu.naming); // the dialog is open already: the key stays with it
    if (!already && (!task || otherModalOpen())) return;
    event.preventDefault();
    event.stopPropagation();
    if (already || event.repeat) return;
    ui.actions.addSession(taskRef(source, task.id));
  }, true);
  // Typing with nothing editable focused goes to the terminal: the key is sent and the terminal takes the focus, so the next keys go to it directly.
  // Keys with Cmd stay the browser's (and Ctrl ones on other systems: reload, tabs ...); function keys (F1-F12) and lone modifiers are left alone. A focused
  // button or link keeps Enter, Space, Tab and the arrows; only characters go on from there. A dialog and the side panel keep their keys.
  document.addEventListener('keydown', event => {
    if (mindmap || !deskKeys() || event.defaultPrevented || !event.key || MODIFIER_KEYS.has(event.key) || event.metaKey) return; // nothing goes to the terminal while the mind map view is open
    if (event.ctrlKey && !APPLE) return;
    const s = session;
    if (!s || s.disposed || modalOpen()) return;
    const active = document.activeElement;
    if (editing(active) || (active && active.closest && active.closest('#h5-design-sheet, #h5-files-sheet, #h5-attention-sheet'))) return;
    const onBody = !active || active === document.body || active === document.documentElement;
    const printable = Array.from(event.key).length === 1;
    if (!onBody && (!printable || event.key === ' ')) return;
    if (event.isComposing || event.keyCode === 229) { s.term.focus(); return; } // an IME starts: let it compose in the terminal
    const data = printable && !event.ctrlKey && (!event.altKey || APPLE) ? event.key // Option on a Mac types its own characters
      : TerminalKeys.encode(event.key, { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey });
    if (data === null || data === undefined) return;
    event.preventDefault();
    s.term.focus();
    typed(s, data);
  });
  // A click on the terminal gives it the focus (xterm does this on mouse down too; this also covers a click on its padding).
  terminalHost.addEventListener('click', event => {
    const s = session;
    if (!deskKeys() || !s || s.disposed || s.term.hasSelection() || (event.target.closest && event.target.closest('#h5-clipboard-bar'))) return;
    s.term.focus();
  });

  // ── Keys ──
  function renderMods() { ui.set({ mods: { ...mods } }); }
  function clearMods() { if (Object.values(mods).some(Boolean)) { mods = {}; renderMods(); } else mods = {}; }
  // A latched Ctrl / Alt / Shift also applies to the next character typed on the on-screen keyboard.
  function withModifiers(data) {
    if (!Object.values(mods).some(Boolean) || Array.from(data).length !== 1) return data;
    const encoded = TerminalKeys.encode(data, mods);
    clearMods();
    return encoded ?? data;
  }
  function sendKey(key, modifiers) {
    const data = TerminalKeys.encode(key, modifiers);
    clearMods();
    if (data === null) return false;
    const sent = send(session, data);
    if (!sent) notSent();
    return sent;
  }
  // A key combination of the saved commands list ("Keys", scripts/h5-shell/commands.mjs): its exact bytes, or a list of byte strings sent one after another
  // KEY_GAP ms apart, so "Esc Esc" reaches the program as two presses and not as one Alt+Esc. The entry already is the whole key, so a latched Ctrl / Alt / Shift
  // from row 1 is dropped, not added to it (and not left for the next typed character).
  const KEY_GAP = 120;
  function sendBytes(data) {
    const parts = Array.isArray(data) ? data : [data];
    const target = session;
    clearMods();
    if (!send(target, parts[0])) { notSent(); return; }
    parts.slice(1).forEach((part, index) => setTimeout(() => send(target, part), KEY_GAP * (index + 1)));
  }
  function noScreenKeyboard(term) {
    if (term.textarea) term.textarea.setAttribute('inputmode', 'none');
  }
  // The "Terminal keyboard" key shows and hides the terminal's own on-screen keyboard (`state.osk`, drawn by scripts/h5-shell/Osk.jsx); the system keyboard
  // is never opened for the terminal. Opening it closes a system keyboard that is up: the draft box and the terminal's textarea lose the focus, and the
  // textarea keeps inputmode="none". The keyboard takes room under row 2, so the terminal box gets shorter and refits (its ResizeObserver) like on any
  // size change; nothing here waits for the visual viewport. Its keys call `ui.actions.key`, like row 1.
  function setOsk(open) {
    if (Boolean(ui.get().osk) === open) return;
    if (open) {
      typedIn = 'terminal'; // the terminal's own keyboard types into the terminal
      if (document.activeElement === translateInput) translateInput.blur();
      const textarea = session && session.term && session.term.textarea;
      if (textarea) { noScreenKeyboard(session.term); if (document.activeElement === textarea) textarea.blur(); }
    }
    oskTyped = 0;
    oskHidePending = false;
    clearTimeout(oskSwapTimer);
    oskSwap = null;
    ui.set({ osk: open });
    if (rowFloats()) holdTerminalSize(); // pinned before the page lays out again, so the terminal is moved and not resized
  }
  // The two keyboards of a touch screen with the input row over the prompt ("The two keyboards" in docs/design/page-terminal-and-bottom-bar.md): the system
  // keyboard types into our row, the terminal's own keyboard into the terminal. `rowKeyboard(which)` brings 'terminal', 'system' or none (null). A swap
  // waits for the system keyboard: the terminal's comes when the system one is down, and goes when the system one is up (or after OSK_SWAP_MS where the
  // browser tells nothing), so the terminal is never moved for both at once; the row then stands on the keyboard that is up, whatever its height.
  const OSK_SWAP_MS = 600;
  let oskSwap = null; // 'show' or 'hide': what waits for the system keyboard
  let oskSwapTimer = 0;
  function oskLater(what) {
    clearTimeout(oskSwapTimer);
    oskSwap = what;
    oskSwapTimer = setTimeout(() => { if (oskSwap === what) setOsk(what === 'show'); }, OSK_SWAP_MS);
  }
  function keyboardSwap(up) {
    if (oskSwap === 'show' && !up) setOsk(true);
    else if (oskSwap === 'hide' && up) setOsk(false);
  }
  ui.actions.rowKeyboard = which => {
    if (pointerMode()) return;
    if (which === 'terminal') {
      if (!session) return;
      if (document.activeElement === translateInput) translateInput.blur();
      if (keyboardOpen) oskLater('show'); else setOsk(true);
    } else if (which === 'system') {
      if (document.activeElement !== translateInput) translateInput.focus({ preventScroll: true }); // its focusin lets the terminal's keyboard go
    } else {
      if (document.activeElement === translateInput) translateInput.blur();
      setOsk(false);
    }
  };
  // The keyboard folds away after a message typed with it was sent ("Hiding after a send" in docs/design/page-terminal-and-bottom-bar.md;
  // osk-hide.mjs). `oskTyped`: what was typed on the line of the session `oskSession` since the keyboard was shown or since the last Enter.
  let oskTyped = 0;
  let oskSession = null;
  let oskHidePending = false; // its Enter is still held down
  const typedOnLine = () => (oskSession === session ? oskTyped : 0);
  // A key of the terminal's keyboard or of row 1 that reached the terminal.
  function noteOskKey(item, { ctrl, alt }) {
    if (!ui.get().osk) return;
    const next = ui.oskHide.afterKey(typedOnLine(), { key: item.key, fromKeyboard: Boolean(item.osk), ctrl, alt, agent: ui.get().terminalAgent });
    oskTyped = next.typed;
    oskSession = session;
    // Its own Enter is sent on pointerdown: the keyboard goes when the key is released (`oskReleased`), so the rest of the tap lands on nothing else.
    if (next.hide && item.osk) oskHidePending = true;
    else if (next.hide) setOsk(false);
    else oskHidePending = false;
  }
  function noteOskPaste(target, text) {
    if (!ui.get().osk || target !== session) return;
    oskTyped = ui.oskHide.afterPaste(typedOnLine(), text);
    oskSession = session;
  }
  ui.actions.oskReleased = () => { if (oskHidePending) setOsk(false); };
  function toggleKeyboard() {
    if (!ui.get().osk && !session) return; // nothing to type into
    setOsk(!ui.get().osk);
  }
  // The "Draft keyboard" key: focus the draft box (it is hidden until it has the focus, see TranslateBar), so the on-screen keyboard types into it; a second tap closes the keyboard.
  // The terminal's textarea loses the focus (it always has inputmode none). The terminal's own keyboard is hidden first.
  function toggleDraftKeyboard() {
    if (document.activeElement === translateInput) { translateInput.blur(); return; }
    if (ui.actions.openInputRow) ui.actions.openInputRow(); // a folded input row comes back first: its field has no size while folded
    if (!oskFloats()) setOsk(false);
    translateInput.focus();
    autosize();
    relayoutBar();
  }
  // Which keyboard key is blue: the draft one while the draft box has the focus (the terminal one follows `state.osk`, see ActionBar).
  const keyboardTarget = el => (el === translateInput ? 'draft' : null);
  document.addEventListener('focusin', event => {
    ui.set({ keyboard: keyboardTarget(event.target) });
    if (event.target === translateInput) typedIn = 'field';
    else if (event.target.closest?.('.xterm')) typedIn = 'terminal';
    // The system keyboard comes up for the draft box: the terminal keyboard steps aside (over the terminal it waits until the system one is up, so the
    // input row does not drop and rise again).
    if (event.target === translateInput) { if (oskFloats() && !keyboardOpen) oskLater('hide'); else setOsk(false); }
  });
  document.addEventListener('focusout', event => ui.set({ keyboard: keyboardTarget(event.relatedTarget) }));
  // ── Paste (the "Paste text" row of the saved commands list) ──
  // ONE clipboard read per tap, started synchronously in the tap's click handler (TerminalClipboard.readClipboard): WebKit, so every iOS browser, allows
  // a read only inside the user gesture and shows its "Paste" callout for each read, so a second read (or a read after an await) is refused. An image
  // goes to the upload, text to the terminal as one paste (xterm keeps bracketed paste). When the browser refuses the read, the user dismisses the
  // callout or there is no clipboard API, the Paste sheet opens: a box where the system's own paste (long-press, Paste) always works.
  let pasteReading = false;
  function paste() {
    if (!session || pasteReading || typeof TerminalClipboard === 'undefined') return;
    const target = session;
    pasteReading = true;
    const reading = TerminalClipboard.readClipboard(navigator.clipboard); // no await before this line: it must run inside the tap
    reading.then(result => {
      if (result.kind === 'image') { pasteImage(target, new File([result.blob], 'pasted-image', { type: result.type })); return; }
      if (result.kind === 'text') { pasteInto(target, result.text); return; }
      if (result.kind === 'empty') { tell('The clipboard is empty'); return; }
      if (!window.isSecureContext) tell('Paste needs HTTPS or localhost; the browser blocks clipboard reads here', 'error');
      openPasteSheet(target);
    }).finally(() => { pasteReading = false; });
  }
  function pasteInto(target, text) {
    if (!text) return false;
    if (!connected(target)) { notSent(); return false; }
    target.clipboard?.gesture();
    target.term.paste(text);
    noteOskPaste(target, text);
    return true;
  }
  // `files`: one File or an array of them (a paste can carry several); upload takes them all in order.
  function pasteImage(target, files) {
    if (target && !target.disposed) void upload(target, files);
  }
  // The Paste sheet (Dialogs.jsx `PasteDialog`, `state.pasteSheet`). The element that had the focus (usually the terminal's textarea) gets it back on close.
  let pasteSheet = null; // { target, focus }
  function openPasteSheet(target) {
    pasteSheet = { target, focus: document.activeElement };
    ui.set({ pasteSheet: { open: true } });
  }
  function closePasteSheet() {
    const was = pasteSheet;
    pasteSheet = null;
    ui.set({ pasteSheet: null });
    const focus = was && was.focus;
    if (focus && focus.isConnected && focus !== document.body && typeof focus.focus === 'function') setTimeout(() => { try { focus.focus({ preventScroll: true }); } catch { /* gone */ } }, 0);
  }
  ui.actions.pasteSheetSend = text => {
    const target = pasteSheet ? pasteSheet.target : session;
    if (!text) return;
    if (pasteInto(target, text)) closePasteSheet();
  };
  // `files`: the pasted Files in order (PasteDialog), or a single File.
  ui.actions.pasteSheetFile = files => {
    const target = pasteSheet ? pasteSheet.target : session;
    const list = Array.isArray(files) ? files : [files];
    if (!list.some(Boolean)) return;
    closePasteSheet();
    pasteImage(target, list);
  };
  ui.actions.pasteSheetClose = () => closePasteSheet();

  // ── Copy text: the terminal buffer as plain text in an overlay, so the browser's own selection handles work ──
  function bufferText(term) {
    const buffer = term.buffer.active;
    const lines = [];
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      if (!line) continue;
      // A row that a wrapped row continues must keep its trailing spaces (a space in the last cell is real text); only the end of a logical line is trimmed.
      const next = buffer.getLine(i + 1);
      const text = line.translateToString(!(next && next.isWrapped));
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join('\n');
  }
  let copyWatch = null; // { term, listener, timer }: refreshes the open copy view when new output arrives
  function stopCopyWatch() {
    if (!copyWatch) return;
    clearTimeout(copyWatch.timer);
    copyWatch.listener.dispose();
    copyWatch = null;
  }
  function copyBoxSelected() { // the user holds a text selection inside the copy view
    const box = $('h5-copy-text');
    const selection = window.getSelection();
    return Boolean(box && selection && !selection.isCollapsed && selection.rangeCount && box.contains(selection.anchorNode));
  }
  function refreshCopy(force = false) {
    if (ui.get().copyText === null || !session || session.disposed) return;
    const text = bufferText(session.term);
    if (!text || text === ui.get().copyText) { if (ui.get().copyStale) ui.set({ copyStale: false }); return; }
    if (!force && copyBoxSelected()) { ui.set({ copyStale: true }); return; } // never replace text under an active selection
    if (force) window.getSelection()?.removeAllRanges();
    ui.set({ copyText: text, copyStale: false });
  }
  function openCopy() {
    const text = session && !session.disposed ? bufferText(session.term) : '';
    if (!text) { tell('Nothing to copy'); return; }
    stopCopyWatch();
    const term = session.term;
    copyWatch = { term, timer: 0, listener: term.onWriteParsed(() => { // debounced: a busy program must not rebuild the text on every chunk
      clearTimeout(copyWatch.timer);
      copyWatch.timer = setTimeout(() => refreshCopy(false), 400);
    }) };
    searchState = { query: '', from: 0 };
    ui.set({ copyText: text, copyStale: false });
  }
  function closeCopy() { stopCopyWatch(); clearCopyHighlight(); ui.set({ copyText: null, copyStale: false }); }

  // Search in the copy view: jump to the next match (wrapping around) and mark it. The Custom Highlight API marks it without touching the user's
  // selection; without it the match is selected instead.
  let searchState = { query: '', from: 0 };
  function clearCopyHighlight() { try { window.CSS?.highlights?.delete('h5-copy-match'); } catch { /* not supported */ } }
  function copySearch(query) {
    const box = $('h5-copy-text');
    const text = ui.get().copyText || '';
    const node = box && box.firstChild;
    clearCopyHighlight();
    if (!query || !node || node.nodeType !== 3) { searchState = { query, from: 0 }; return false; }
    const hay = text.toLowerCase();
    const needle = query.toLowerCase();
    const from = searchState.query === query ? searchState.from : 0;
    let at = hay.indexOf(needle, from);
    if (at < 0) at = hay.indexOf(needle); // wrap around
    if (at < 0) { searchState = { query, from: 0 }; return false; }
    searchState = { query, from: at + needle.length };
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + needle.length);
    if (window.CSS?.highlights && typeof Highlight === 'function') {
      CSS.highlights.set('h5-copy-match', new Highlight(range));
    } else {
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    const row = text.slice(0, at).split('\n').length - 1; // one terminal row is one line, so the row decides the scroll position
    const lineHeight = parseFloat(getComputedStyle(box).lineHeight) || 13;
    box.scrollTop = Math.max(0, row * lineHeight - box.clientHeight / 2);
    return true;
  }
  async function copyAll() {
    const text = ui.get().copyText || '';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard API (plain HTTP): select everything and use the legacy copy command.
      const copyText = $('h5-copy-text');
      const range = document.createRange();
      range.selectNodeContents(copyText);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand || !document.execCommand('copy')) { tell('Could not copy. Select the text and copy it by hand', 'error'); return; }
    }
    tell('Copied', 'success');
  }
  ui.actions.openCopy = openCopy;
  ui.actions.copyClose = closeCopy;
  ui.actions.copyAll = () => void copyAll();
  ui.actions.copyRefresh = () => refreshCopy(true);
  ui.actions.copySearch = query => {
    if (copySearch(query) === false && query) tell('No match');
  };

  // No long press on the terminal body any more (removed on 2026-11-27 at the user's request: it opened the copy view by accident while holding the mouse
  // ball or the mouse handle). The copy view stays in the terminal actions menu, "Copy text" behind "More". `lastPointerTouch` tells the double tap that the last
  // press was a finger.
  let lastPointerTouch = false;
  terminalHost.addEventListener('pointerdown', event => {
    lastPointerTouch = event.pointerType !== 'mouse'; // a mouse keeps xterm's own double-click selection
  });

  // Double tap selects a word and triple tap a line, with xterm's own selection (term.select / selectLines), and copies it at once, inside the
  // tap (copy on select, terminal-clipboard.js `copy`: the same notice and bar as a program's OSC 52 copy). Only while the program has no mouse
  // mode (term.modes.mouseTrackingMode === 'none'): vim, tmux and Claude Code get every tap as a click, never swallowed. The cell comes from the
  // bounding box of .xterm-screen, which already includes the 4px inset, any transform (scale) and the keyboard shift. New output, or a tap
  // elsewhere, clears the highlight.
  const MULTI_TAP_MS = 400;
  const MULTI_TAP_SLOP = 24; // px between taps of one multi-tap
  let tapChain = { count: 0, at: 0, x: 0, y: 0 };
  function cellAt(s, x, y) {
    const screen = s.el.querySelector('.xterm-screen');
    if (!screen || !s.term.cols || !s.term.rows) return null;
    const rect = screen.getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return null;
    const col = Math.min(s.term.cols - 1, Math.floor((x - rect.left) / (rect.width / s.term.cols)));
    const row = Math.min(s.term.rows - 1, Math.floor((y - rect.top) / (rect.height / s.term.rows)));
    return { col, row: s.term.buffer.active.viewportY + row, screenRow: row };
  }
  const WORD_BREAK = /[\s()[\]{}<>'"`,;|]/;
  function wordRange(line, col, cols) {
    const at = c => { // the text of a cell; the second half of a wide character belongs to the first
      let cell = line.getCell(c);
      if (cell && cell.getWidth() === 0 && c > 0) { c -= 1; cell = line.getCell(c); }
      return cell ? { chars: cell.getChars() || ' ', start: c, width: Math.max(1, cell.getWidth()) } : null;
    };
    const hit = at(col);
    if (!hit || WORD_BREAK.test(hit.chars)) return null;
    let start = hit.start;
    while (start > 0) {
      const previous = at(start - 1);
      if (!previous || WORD_BREAK.test(previous.chars)) break;
      start = previous.start;
    }
    let end = hit.start + hit.width;
    while (end < cols) {
      const next = at(end);
      if (!next || WORD_BREAK.test(next.chars)) break;
      end = next.start + next.width;
    }
    return { start, length: end - start };
  }
  function selectAt(s, cell, count) {
    const buffer = s.term.buffer.active;
    if (count === 2) {
      const line = buffer.getLine(cell.row);
      const range = line && wordRange(line, cell.col, s.term.cols);
      if (!range) return false;
      s.term.select(range.start, cell.row, range.length);
    } else {
      let first = cell.row;
      let last = cell.row;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
      while (buffer.getLine(last + 1)?.isWrapped) last++;
      s.term.selectLines(first, last);
    }
    return true;
  }
  function hookSelection(s) {
    if (s.selectionHooked) return;
    s.selectionHooked = true;
    s.term.onWriteParsed(() => { if (s.term.hasSelection()) s.term.clearSelection(); }); // new output moves the text under the highlight
  }
  terminalHost.addEventListener('click', event => {
    const s = session;
    if (!s || s.disposed || !lastPointerTouch || !event.target.closest || !event.target.closest('.h5-xterm')) return;
    if (s.gestures?.recentlyPanned()) return; // the end of a pan, not a tap
    const now = Date.now();
    const chain = now - tapChain.at < MULTI_TAP_MS && Math.hypot(event.clientX - tapChain.x, event.clientY - tapChain.y) < MULTI_TAP_SLOP ? tapChain.count + 1 : 1;
    tapChain = { count: chain, at: now, x: event.clientX, y: event.clientY };
    hookSelection(s);
    if (chain > 1) cancelPendingLink(); // a double or triple tap on a file link selects; it does not open the file
    if (chain === 1) { if (s.term.hasSelection()) s.term.clearSelection(); return; } // a tap elsewhere
    if (chain > 3) { tapChain.count = 1; return; }
    if (s.term.modes.mouseTrackingMode !== 'none') return; // the program owns the taps
    const cell = cellAt(s, event.clientX, event.clientY);
    if (cell && selectAt(s, cell, chain) && s.term.hasSelection()) void s.clipboard?.copy(s.term.getSelection()); // inside this tap's user activation
  });
  // ── Mouse ball (docs/design/page-terminal-mouse-ball.md; scripts/h5-shell/MouseBall.jsx, a chunk of its own) ──
  // It comes out of the mouse handle (MouseBall.jsx: a slide toward the inside). The ball asks for the shown terminal at each touch: its xterm, its
  // screen, the copy path of the double tap (the same notice, the same refusal bar) and the gesture mark for a program's own copy, or null while no
  // terminal is shown (empty, the copy view, a notebook).
  ui.actions.mouseBallTarget = () => {
    const s = session;
    if (!s || s.disposed || s.el.hidden || ui.get().copyText !== null) return null;
    const screen = s.el.querySelector('.xterm-screen');
    if (!screen) return null;
    return {
      term: s.term,
      el: s.el,
      screen,
      copy: text => s.clipboard?.copy(text), // call it inside the lift (pointerup): the write needs the user activation
      hookSelection: () => hookSelection(s), // new output clears the highlight, as after a double tap
      // The lift that releases a program's mouse button (the program copies on it): the user's gesture, so its OSC 52 copy is written at once.
      gesture: () => s.clipboard?.gesture(),
    };
  };
  // ── The web links of a task ("The page" in docs/design/task-links.md; TaskLinks.jsx, TaskLinksDialog.jsx). The links come with every task list
  // (`links` of each task); `state.taskLinks` is the shown task's: { ref, title, ok, hint, links }. `ok`: its engine keeps links ('tasks:links'); `hint`: why
  // not (English, shown on the disabled entries), '' while that is not known yet. ──
  function LINKS_OLD_HINT() { return 'This engine\'s version does not support links yet'; }
  function linksState(from, item) {
    if (from.status === 'offline') return { ok: false, hint: `${keep(sourceName(from))} is offline, so this is not available right now` };
    if (from.linksUnsupported) return { ok: false, hint: LINKS_OLD_HINT() };
    // This machine has no capability list: a server with links sends the array with every task (an older process serving newer page files does not).
    if (from.key === 'local') return Array.isArray(item.links) ? { ok: true, hint: '' } : { ok: false, hint: LINKS_OLD_HINT() };
    if (!Array.isArray(from.capabilities)) return { ok: false, hint: '' };
    return from.capabilities.includes('tasks:links') ? { ok: true, hint: '' } : { ok: false, hint: LINKS_OLD_HINT() };
  }
  function publishTaskLinks() {
    const item = task && findTask(source, task.id);
    let next = null;
    if (item) {
      const state = linksState(source, item);
      const links = state.ok ? item.links || [] : [];
      if (links.length) refreshOwnAddresses();
      next = { ref: taskRef(source, item.id), title: item.title, ...state, links: links.map(link => ({ id: link.id, url: link.url, name: link.name, added_by: link.added_by || '', own: Boolean(ownLinkOf(link.url, { source })) })) };
    }
    if (JSON.stringify(next) === JSON.stringify(ui.get().taskLinks || null)) return;
    const before = ui.get().taskLinks;
    const patch = { taskLinks: next };
    // Another task (or none) is shown: the open menu or sheet of the old one goes.
    const another = !next || !before || before.ref !== next.ref;
    if (another) { if (ui.get().linksPopup) patch.linksPopup = null; if (ui.get().linkMenu) patch.linkMenu = null; }
    ui.set(patch);
    // The list the page holds may be older than the task's links (added in another window): read them for the task that is now shown.
    if (next && next.ok && (another || !before.ok)) refreshTaskLinks();
  }
  // The list of tasks of `from` keeps the links its requests answered with.
  function setTaskItemLinks(from, taskId, links) {
    const item = findTask(from, taskId);
    if (!item || !Array.isArray(links)) return;
    item.links = links;
    linksSet.set(taskRef(from, item.id), { at: (linksClock += 1), links });
    publishTaskLinks();
  }
  // A task list or a links read asked before `asked` (a `linksClock` value) may answer after a newer change: the newer links stay.
  const newerLinks = (from, taskId, asked) => { const set = linksSet.get(taskRef(from, taskId)); return set && set.at > asked ? set.links : null; };
  const linksPath = (from, taskId) => `${from.tasksBase}/${taskId}/links`;
  // A refusal that says the engine has no links: its entries are disabled from then on.
  function noteLinksRefusal(from, error) {
    if (!error || !error.data || error.data.code !== 'LINKS_UNSUPPORTED') return false;
    from.linksUnsupported = true;
    publishTaskLinks();
    return true;
  }
  // Links changed elsewhere (another device, `tcli task link add` by a program) have no push: the shown task's links are read again when the window gets
  // the focus or becomes visible, when the menu or the sheet opens, and when the shown session's program stops running.
  function refreshTaskLinks() {
    const shown = ui.get().taskLinks;
    const hit = shown && shown.ok && resolveRef(shown.ref);
    if (!hit || linksReading === shown.ref) return;
    linksReading = shown.ref;
    const asked = linksClock;
    api('GET', linksPath(hit.from, hit.item.id))
      .then(answer => { if (!newerLinks(hit.from, hit.item.id, asked)) setTaskItemLinks(hit.from, hit.item.id, answer && answer.links); }, error => { noteLinksRefusal(hit.from, error); })
      .finally(() => { linksReading = null; });
  }
  window.addEventListener('focus', refreshTaskLinks);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshTaskLinks(); });
  function noteShownRun(activity) {
    const shown = ui.get().shownTarget;
    const key = shown && shown.terminalId ? `${shown.sourceKey}|${shown.taskId}|${shown.terminalId}` : '';
    const running = key && activity[shown.sourceKey]?.[shown.taskId]?.[shown.terminalId] === 'running' ? key : '';
    if (shownRunning && shownRunning === key && !running) refreshTaskLinks();
    shownRunning = running;
  }
  function linksItem(from, item) {
    const state = linksState(from, item);
    if (!state.ok && !state.hint) return [];
    const ref = taskRef(from, item.id);
    const open = () => { closeTerminalMenu(); ui.actions.openTaskLinks(ref, { focus: (item.links || []).length ? 'first' : 'paste' }); };
    return [['Links\u2026', open, null, false, null, !state.ok, { hint: state.hint }]];
  }
  ui.actions.openLinksList = anchor => {
    const shown = ui.get().taskLinks;
    if (!shown || !shown.ok) return;
    ui.set({ linksPopup: { kind: ui.get().wide ? 'menu' : 'sheet', ref: shown.ref, anchor } });
    refreshTaskLinks();
  };
  const dialogSame = seq => { const dialog = ui.get().linksDialog; return dialog && dialog.seq === seq ? dialog : null; };
  const patchLinksDialog = (seq, patch) => { const dialog = dialogSame(seq); if (dialog) ui.set({ linksDialog: { ...dialog, ...patch } }); };
  // `focus`: 'paste', 'first' or the id of a link whose name is edited. The rows are read fresh, so `seen` of the save is what the person saw.
  ui.actions.openTaskLinks = (ref, { focus = 'paste' } = {}) => {
    const hit = resolveRef(ref);
    if (!hit || !linksState(hit.from, hit.item).ok) return;
    const { from, item } = hit;
    const seq = ++linksDialogSeq;
    ui.set({ linksPopup: null, linkMenu: null, linksDialog: { seq, ref, title: item.title, focus, stage: 'loading', links: [], error: '', errorIndex: null, busy: false } });
    api('GET', linksPath(from, item.id)).then(answer => {
      setTaskItemLinks(from, item.id, answer && answer.links);
      patchLinksDialog(seq, { stage: 'ready', links: (answer && answer.links) || [] });
    }, error => {
      noteLinksRefusal(from, error);
      patchLinksDialog(seq, { stage: 'error', error: (error.data && error.data.error) || error.message });
    });
  };
  ui.actions.closeTaskLinks = () => { if (!ui.get().linksDialog?.busy) ui.set({ linksDialog: null }); };
  ui.actions.saveTaskLinks = async body => {
    const dialog = ui.get().linksDialog;
    const hit = dialog && resolveRef(dialog.ref);
    if (!hit || dialog.busy) return;
    patchLinksDialog(dialog.seq, { busy: true, error: '', errorIndex: null });
    try {
      const answer = await api('PUT', linksPath(hit.from, hit.item.id), body);
      setTaskItemLinks(hit.from, hit.item.id, answer && answer.links);
      if (dialogSame(dialog.seq)) ui.set({ linksDialog: null });
    } catch (error) {
      noteLinksRefusal(hit.from, error);
      const data = error.data || {};
      patchLinksDialog(dialog.seq, { busy: false, error: data.error || error.message, errorIndex: Number.isInteger(data.index) ? data.index : null });
    }
  };
  // Removes at once; Undo sends the removed entry back to its place, with who added it.
  ui.actions.removeTaskLink = async (ref, linkId) => {
    const hit = resolveRef(ref);
    if (!hit) return;
    const { from, item } = hit;
    try {
      const answer = await api('DELETE', `${linksPath(from, item.id)}/${linkId}`);
      setTaskItemLinks(from, item.id, answer.links);
      const { at, ...removed } = answer.removed;
      ui.notify('Link removed', 'success', {
        action: {
          label: 'Undo',
          run: () => void api('POST', linksPath(from, item.id), { links: [removed], at }).then(back => setTaskItemLinks(from, item.id, back && back.links), error => tell(`Could not restore the link: ${error.message}`, 'error')),
        },
      });
    } catch (error) {
      if (!noteLinksRefusal(from, error)) tell(`Could not remove the link: ${error.message}`, 'error');
    }
  };
  // Opens a link of the task `ref`: a page of this T-Agent in place, any other through OpenLink (a new tab; the apps hand it to the system). With a
  // modified click the browser keeps its own new tab or window, except in the apps.
  ui.actions.openTaskLink = (ref, url, event) => {
    const hit = resolveRef(ref);
    const env = OpenLink.environment();
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey) && !env.app) return;
    if (event) event.preventDefault();
    refreshOwnAddresses();
    const own = hit ? ownLinkOf(url, { source: hit.from }) : null;
    if (!own) { OpenLink.open(url, env); return; }
    void ownLinkThere(own).then(there => { if (there) openOwnLink(own); else if (env.app) OpenLink.open(url, env); else askLink(url); });
  };
  // Every link of the tasks of every listed engine, for the search (command-index.mjs).
  ui.actions.linkIndex = () => listedSources().flatMap(from => from.tasks.filter(item => linksState(from, item).ok).flatMap(item => (item.links || []).map(link => ({
    ref: taskRef(from, item.id), id: link.id, url: link.url, name: link.name, taskTitle: item.title,
  }))));

  // ── Links to this T-Agent's own pages open in place ("Links to this T-Agent's own pages open in place" in docs/design/open-links.md; lib/own-link.js) ──
  // The engines' addresses (GET /api/system/own-addresses, and each service's base URL), read at the first terminal or chat and again when a link comes, at most
  // every OWN_ADDRESSES_MS; a tap is decided with what was read (the page's own address always counts).
  const OWN_ADDRESSES_MS = 30_000;
  let ownAddresses = null;
  let ownAddressesAt = 0;
  function refreshOwnAddresses() {
    if (Date.now() - ownAddressesAt < OWN_ADDRESSES_MS) return;
    ownAddressesAt = Date.now();
    void api('GET', '/api/system/own-addresses').then(answer => { if (answer && Array.isArray(answer.urls)) { ownAddresses = answer; publishTaskLinks(); } }, () => {});
  }
  function ownLinkOf(url, s) {
    const known = ownAddresses || { urls: [], linked: [] };
    const engines = { local: { port: known.port || null, urls: known.urls } };
    for (const from of sources) {
      if (from === LOCAL) continue;
      const told = (known.linked || []).find(entry => from.instanceId && entry.instance_id === from.instanceId);
      engines[from.key] = { urls: [...(told ? told.urls : []), ...(from.baseUrl ? [from.baseUrl] : [])] };
    }
    const own = OwnLink.recognise(url, { session: s.source.key, pageOrigin: location.origin, engines });
    return own && canOpenOwnLink(own) ? own : null;
  }
  // Addresses written as plain text (no OSC 8, as in an agent's sentence) are links too, but only those of an own page; every other one stays text.
  // Soft-wrapped rows are joined. A tap waits out the double-tap time like a file link, so a double tap still selects.
  function attachOwnAddresses(s) {
    if (typeof TerminalFileLinks === 'undefined') return;
    s.term.registerLinkProvider({
      provideLinks(line, callback) {
        const row = line - 1;
        const { text, cells } = TerminalFileLinks.softGroup(s.term.buffer.active, row);
        const found = [];
        for (const { index, url } of OwnLink.findAddresses(text)) {
          const start = cells[index];
          const end = cells[index + url.length - 1];
          if (!start || !end || row < start.y || row > end.y) continue;
          const own = ownLinkOf(url, s);
          if (!own || !OwnLink.wholeTarget(own)) continue;
          found.push({
            range: { start: { x: start.x + 1, y: start.y + 1 }, end: { x: end.x + end.width, y: end.y + 1 } },
            text: url,
            decorations: { pointerCursor: true, underline: true },
            activate: event => {
              cancelPendingLink();
              if (session !== s || s.disposed || ui.get().copyText !== null || s.gestures?.recentlyPanned()) return;
              if (event.metaKey || event.ctrlKey) { void activateLink(event, url, s); return; } // a new tab needs the click itself
              pendingLink = setTimeout(() => { pendingLink = 0; if (session === s && !s.disposed && ui.get().copyText === null) void activateLink(event, url, s); }, MULTI_TAP_MS);
            },
          });
        }
        callback(found.length ? found : undefined);
      },
    });
  }
  // What this page can show: everything of its own engine; of a linked engine only what is not the engine's own (Learn, the person's; mind maps, named by
  // the instance; prototypes, when this page's Prototypes has that id: ownLinkThere).
  function canOpenOwnLink({ engine, kind, value }) {
    if (engine !== 'local' && !['proto', 'map', 'learn'].includes(kind)) return false;
    if (kind === 'learn') return LEARN_VIEWS.test(value) && ui.get().learnEnabled !== false;
    if (kind === 'attention') return Boolean(ui.actions.openAttention);
    if (kind === 'restart') return Boolean(ui.actions.openRestartList);
    return true;
  }
  async function ownLinkThere({ engine, kind, value }) {
    if (engine === 'local' || kind !== 'proto') return true;
    if (!/^pr-[a-z0-9]{10}$/.test(value.id)) return false;
    try { await api('GET', `/api/prototypes/${value.id}/head`); return true; } catch { return false; }
  }
  // The address last opened here by a tap. A program that has the mouse gets the same tap and may open the address itself, which comes back as an
  // offered link (offerLink): that one is taken and nothing more happens.
  const TAPPED_MS = 5000;
  let tapped = { url: '', s: null, at: 0 };
  function openOwnLink({ kind, value }) {
    if (kind === 'proto') ui.actions.openPrototypes({ ...value, link: true });
    else if (kind === 'map') void ui.actions.openMindmap(value);
    else if (kind === 'attention') ui.actions.openAttention(value === 'updates' ? { view: 'updates' } : { item: value });
    else if (kind === 'terminal') void ui.actions.openTerminalLink(value);
    else if (kind === 'learn') ui.actions.openLearn(value === 'coach' ? 'chat' : value);
    else if (kind === 'mail') ui.actions.openMail(value);
    else if (kind === 'restart') ui.actions.openRestartList();
    else if (kind === 'clipboard') ui.actions.openClipboard();
    else if (kind === 'news') ui.actions.openNews();
    else if (value === 'service') ui.actions.openServiceSettings();
    else ui.actions.openSettings(value);
  }
  // A tap or click on a link of the terminal `s` (the OSC 8 linkHandler). A link to an own page opens in place without a question; a browser's Cmd / Ctrl
  // click still opens a new tab. Any other link is asked about and opens where the person is (the Mac app's default browser, Safari or the default browser
  // from a Home Screen app: open-link.js).
  const askLink = url => void ui.confirm({ title: tr('Open this link?'), body: [{ raw: url }], confirmLabel: tr('Open') }).then(open => { if (open) OpenLink.open(url); });
  async function activateLink(event, uri, s) {
    const ask = () => askLink(uri);
    refreshOwnAddresses();
    const own = ownLinkOf(uri, s);
    if (!own) return ask();
    if (s.gestures?.recentlyPanned()) return; // a pan is not a tap
    const env = OpenLink.environment();
    if ((event.metaKey || event.ctrlKey) && !env.app) { OpenLink.open(uri, env); return; }
    if (!await ownLinkThere(own)) return ask();
    if (session !== s || s.disposed) return;
    tapped = { url: uri, s, at: Date.now() };
    openOwnLink(own);
  }

  // A click or tap on a link of the chat view (ChatView.jsx's one handler): the same rule, for the engine of the shown chat's session. Only an own page
  // that this page can show is taken (the default is stopped at once); every other link does what its <a target="_blank"> does.
  ui.actions.openChatLink = (event, url) => {
    const mine = chat;
    if (!mine) return;
    refreshOwnAddresses();
    const own = ownLinkOf(url, mine);
    if (!own) return;
    const env = OpenLink.environment();
    if ((event.metaKey || event.ctrlKey || event.shiftKey) && !env.app) return; // the browser's own new tab or window
    event.preventDefault();
    void ownLinkThere(own).then(there => {
      // Not there: like any other link. A browser needs a fresh tap to open a window after the request.
      if (!there) { if (env.app) OpenLink.open(url, env); else askLink(url); return; }
      if (chat === mine) openOwnLink(own);
    });
  };

  // ── Links opened by programs (docs/design/open-links.md; routes/open-link.js and offerLink in routes/terminal.js) ──
  // A program in a terminal or a chat session opened a web link; the server offers it to this page as { type: 'open-link', id, url, agent }: a
  // terminal on its socket, a chat on its event stream. The page takes it only when that session is in the foreground (the one shown, the page
  // visible and used lately: the presence rule) and answers { id, shown } at once; when it says no, the engine opens the link as before. A chat
  // may be shown by several pages, so there the page acts only when the server says it was the first ({ taken }). The Mac app opens a taken link at
  // once (OpenLink); elsewhere the link bar (`state.openLink`) waits for Open, which opens inside its click. Links in a row queue (at most
  // LINK_QUEUE_MAX, the bar shows the first and "+N"); the bar of a link goes away after LINK_TTL_MS like Dismiss (held while a mouse is
  // over it or the focus is in it), and the links of a terminal that is hidden go away with it.
  // (The queue's state is declared next to the warm terminals: hideShown runs before this part of the script.)
  function showLinks() {
    clearTimeout(linkTimer);
    const first = links[0];
    if (first && !linkHold.on) linkTimer = setTimeout(() => dropLink(first), LINK_TTL_MS);
    ui.set({ openLink: first ? { id: first.id, url: first.url, program: first.program, more: links.length - 1, ttl: LINK_TTL_MS, holding: linkHold.on, round: linkHold.round } : null });
  }
  function dropLink(item) {
    if (!item || !links.includes(item)) return;
    links = links.filter(other => other !== item);
    if (!links.length) linkHold = { on: false, round: 0 };
    showLinks();
  }
  function dropLinks(s) {
    if (!links.some(item => item.s === s)) return;
    links = links.filter(item => item.s !== s);
    showLinks();
  }
  // A terminal's offer, answered on its socket: the one page attached takes what it says it shows.
  function offerLink(s, ws, message) {
    return takeLink(s, message, shown => { try { TerminalProtocol.send(ws, { type: 'open-link-result', id: message.id, shown }); } catch { /* closing */ } return true; });
  }
  // `s` is a terminal session or the chat (`showChat`); `answer(shown)` tells the server, and gives true (or a promise of it) when the link is ours.
  const linkShownNow = s => (s.term ? foregroundOf(s) : !pageLeft && chat === s && document.visibilityState === 'visible' && activeNow());
  async function takeLink(s, message, answer) {
    if (typeof OpenLink === 'undefined' || !OpenLink.valid(message.url)) return answer(false);
    if (tapped.s === s && tapped.url === message.url && Date.now() - tapped.at < TAPPED_MS) return answer(true); // the tap opened it already
    if (!linkShownNow(s)) return answer(false);
    refreshOwnAddresses();
    let own = ownLinkOf(message.url, s);
    if (own && own.engine !== 'local') { if (!await ownLinkThere(own)) own = null; if (!linkShownNow(s)) return answer(false); }
    // A loopback link that cannot open in place here only works on its engine: refused, so the engine opens it.
    if (!own && OwnLink.isLoopbackLink(message.url)) return answer(false);
    const taken = answer(true);
    if (taken !== true && (!await taken || chat !== s)) return; // another page was first, or the chat is not shown any more
    const env = OpenLink.environment();
    if (env.app) { if (own) openOwnLink(own); else OpenLink.open(message.url, env); return; }
    links = [...links, { id: ++linkIds, s, own, url: message.url, program: OpenLink.programName(message.agent) }].slice(-LINK_QUEUE_MAX);
    showLinks();
  }
  // Open on the bar: inside this click's user activation.
  ui.actions.openLinkOpen = () => {
    const item = links[0];
    dropLink(item);
    if (item && (item.s === chat || (item.s === session && !item.s.disposed))) { if (item.own) openOwnLink(item.own); else OpenLink.open(item.url); }
  };
  ui.actions.openLinkCopy = () => {
    const item = links[0];
    if (!item) return;
    dropLink(item);
    void TerminalClipboard.writeText(item.url).then(ok => tell(ok ? 'Link copied' : 'Could not copy the link', ok ? 'success' : 'error'));
  };
  ui.actions.openLinkDismiss = () => dropLink(links[0]);
  ui.actions.openLinkHold = on => {
    if (!links.length || linkHold.on === Boolean(on)) return;
    linkHold = { on: Boolean(on), round: linkHold.round + (on ? 0 : 1) };
    showLinks();
  };

  // The copy bar (terminal-clipboard.js, `state.clipboard`): a program's copy waiting for Copy, or a copy the browser refused (kind tap).
  // The button writes inside its own tap, Cancel drops it; it hides by itself after TerminalClipboard.BAR_TTL_MS.
  // `translate`: the bar's Translate button, the text into Chinese by this page's own engine (POST /api/translate/zh; the engine hands it to a linked service when it has none).
  if (typeof TerminalClipboard !== 'undefined') TerminalClipboard.setHost({ show: request => ui.set({ clipboard: request }), translate: text => api('POST', '/api/translate/zh', { text }) });
  ui.actions.clipboardConfirm = () => { if (typeof TerminalClipboard !== 'undefined') void TerminalClipboard.confirm(); };
  ui.actions.clipboardCancel = () => { if (typeof TerminalClipboard !== 'undefined') TerminalClipboard.cancel(); };
  ui.actions.clipboardTranslate = () => { if (typeof TerminalClipboard !== 'undefined') void TerminalClipboard.translate(); };
  ui.actions.clipboardConfirmTranslation = () => { if (typeof TerminalClipboard !== 'undefined') void TerminalClipboard.confirmTranslation(); };
  // The user is on the bar (a mouse over it, the keyboard focus inside it): the bar does not hide by itself until they leave it.
  ui.actions.clipboardHold = on => { if (typeof TerminalClipboard !== 'undefined') TerminalClipboard.hold(on); };

  // A tap on a key of the key bar (the shell keeps the focus where it is, so tapping keys does not open or close the on-screen keyboard).
  // "Edit before sending" (the pencil of a saved command): types the command into the terminal like a paste, WITHOUT Enter, so the user can add to it.
  // Returns whether it was typed (the list counts it as a use only then).
  ui.actions.insertCommand = command => {
    if (chat) return ui.actions.insertIntoDraft(command);
    if (!connected(session)) { notSent(); return false; }
    session.clipboard?.gesture();
    session.term.paste(command);
    noteOskPaste(session, command);
    return true;
  };
  // The text blocks behind the pasted-text markers of the box (public/js/terminal-paste-fold.js; "Pasted text in the text box" in
  // docs/design/page-terminal-and-bottom-bar.md). A block whose marker was deleted is kept (undo may bring the marker back) but is neither sent nor shared.
  const PasteFold = window.TAPasteFold || null;
  let pasteBlocks = {};
  let boxEmptied = true; // the box was empty since the last block: the next paste is #1 again
  const pastedBlocks = () => (PasteFold ? PasteFold.attached(translateInput.value, pasteBlocks) : {});
  const withPastes = (text, blocks) => (PasteFold ? PasteFold.expand(text, blocks) : text);
  const withoutMarkers = (text, blocks) => (PasteFold ? PasteFold.strip(text, blocks) : text);
  // "Insert path into terminal" of the file viewer: puts the text into the draft box at the caret (a space is added where it would touch a word), sends nothing,
  // closes nothing. Returns whether it went in: there has to be a session shown.
  ui.actions.insertIntoDraft = text => {
    if ((!chat && (!session || session.disposed)) || !text) return false;
    const input = translateInput;
    const from = input.selectionStart == null ? input.value.length : input.selectionStart;
    const to = input.selectionEnd == null ? from : input.selectionEnd;
    const before = input.value.slice(0, from);
    const after = input.value.slice(to);
    const piece = `${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}`;
    input.setRangeText(piece, from, to, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true })); // autosize, the bar's layout and the draft kept across devices follow
    return true;
  };
  // A tap on a saved command: types it as the send arrow types text (`sendTyped`: a short line goes in as keys, so a "/command" acts as typed), then one
  // Enter after SUBMIT_DELAY_MS, as translate-and-send does. No confirmation, /clear included (the user's decision). Returns whether it was sent.
  ui.actions.sendCommand = command => {
    if (chat) { const mine = chat; chatSend(mine, typedText(command)).catch(error => tell(error.message, 'error')); return true; }
    const target = session;
    if (!connected(target)) { notSent(); return false; }
    target.clipboard?.gesture();
    if (!sendTyped(target, command)) return false;
    setTimeout(() => send(target, '\r'), SUBMIT_DELAY_MS);
    oskTyped = 0; // the line went with its Enter
    return true;
  };
  ui.actions.key = item => {
    if (session && !session.disposed && (item.send || item.key || item.shortcut)) session.clipboard?.gesture(); // a key the user sent to this terminal (key bar, on-screen keyboard)
    if (item.modifier) {
      mods[item.modifier] = !mods[item.modifier];
      renderMods();
    } else if (item.action === 'keyboard') toggleKeyboard();
    else if (item.action === 'draft') toggleDraftKeyboard();
    else if (item.action === 'paste') void paste();
    else if (item.action === 'image') pickImage();
    else if (item.send) sendBytes(item.send);
    else if (item.shortcut === 'ctrl-c') sendKey('c', { ctrl: true });
    else if (item.key) {
      const latched = { ctrl: Boolean(mods.ctrl), alt: Boolean(mods.alt) }; // before the send drops them
      if (sendKey(item.key, mods)) noteOskKey(item, latched);
    }
  };

  // ── Translate and send ──
  let translating = false;
  // The one place that sets the height of the translate box: while it has focus it grows with its text and shows ALL of it (wrapped lines and Enter
  // new lines included), measured from the textarea's own scrollHeight. Only a safety cap makes it scroll inside: half of the visible viewport height
  // (visualViewport, so the on-screen keyboard is already subtracted), cut down to whole lines, so the key row, the buttons and part of the terminal stay in view.
  // The touch draft box (one row with its send buttons, "Draft box" in docs/design/page-terminal-and-bottom-bar.md) stops at PHONE_MAX_LINES lines instead,
  // so the terminal above it keeps its room while the system keyboard is up.
  // Called on input, on focus changes, after a send, when the viewport changes and at start.
  const TRANSLATE_MAX_VIEWPORT_FRACTION = 0.5;
  const PHONE_MAX_LINES = 4;
  let oneLineInput = 0;
  function publishDraft() {
    // Whether the box holds text, for the small dot on the Draft keyboard key while the touch draft box is hidden (Terminal.jsx).
    const held = Boolean(translateInput.value && translateInput.value.trim());
    if (Boolean(ui.get().draftHeld) !== held) ui.set({ draftHeld: held });
    // Whether it holds Chinese: the input row of a touch screen then has its "Translate and send" button (InputLine.jsx).
    const chinese = held && Boolean(window.TerminalTranslate) && TerminalTranslate.hasChinese(translateInput.value);
    if (Boolean(ui.get().draftChinese) !== chinese) ui.set({ draftChinese: chinese });
    // A chat's input box is two rows while it holds any text (chat-box-rows.mjs): said before the box is measured.
    if (ui.actions.syncChatBox) ui.actions.syncChatBox();
  }
  function autosize() {
    const input = translateInput;
    // A chat's box that holds a command is in shell mode.
    const shellMode = Boolean(chat) && input.value.startsWith('!');
    if (Boolean(ui.get().chatShell) !== shellMode) ui.set({ chatShell: shellMode });
    publishDraft();
    // A chat's composer on a touch screen: whether the text takes two lines is measured in the one-row layout (the attribute off), so the wider layout
    // that follows cannot turn itself off again ("The composer" in docs/design/claude-chat-composer.md). Its scroll is kept over the measuring.
    const composer = translateForm.closest('.h5-composer');
    const scrolled = input.scrollTop;
    composer?.removeAttribute('data-multi');
    input.style.height = '';
    input.style.overflowY = 'hidden';
    oneLineInput = input.offsetHeight; // rows=1 with no height set: the one-line box (the resting line that a computer's layout keeps room for)
    // One line while the box is empty, or while it has no focus (keyboard dismissed): the text stays in the box, clipped to the first line, and is shown in full again on focus.
    // A pressed bar button (data-hold) keeps the current size so the button does not move under the finger.
    // A chat's two-row input box keeps the whole draft shown without the focus too.
    const resting = document.activeElement !== input && !translateForm.hasAttribute('data-hold') && !composer?.hasAttribute('data-two');
    if (!input.value || resting) { if (resting) input.scrollTop = 0; syncBar(); return; } // the natural height of rows=1
    if (composer && chat && !pointerMode() && input.scrollHeight > oneLineInput + 1) composer.setAttribute('data-multi', '');
    const style = getComputedStyle(input);
    const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 15) * 1.4375;
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    const visible = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const phoneBox = !pointerMode();
    const fitLines = Math.max(2, Math.floor((visible * TRANSLATE_MAX_VIEWPORT_FRACTION - padding) / lineHeight));
    const maxLines = phoneBox ? Math.min(PHONE_MAX_LINES, fitLines) : fitLines; // a phone on its side keeps the half-viewport cap too
    const cap = Math.round(lineHeight * maxLines + padding); // scrollHeight includes the padding
    const wanted = Math.min(input.scrollHeight, cap);
    input.style.height = `${style.boxSizing === 'border-box' ? wanted + border : wanted - padding}px`;
    input.style.overflowY = input.scrollHeight > cap + 1 ? 'auto' : 'hidden';
    if (chat && document.activeElement === input) { input.scrollTop = scrolled; revealCaret(input); } // the caret's line stays in view
    syncBar(); // the bar grows over the terminal; the terminal is moved, not resized
  }
  // The TRANSLATION (machine output the user has not seen) keeps its line breaks only when the program in the terminal reads a paste as one paste (bracketed paste
  // mode, as Claude Code does). Then it goes in as ONE bracketed paste, so no line is run on its own. Without that mode a shell would run every line at once, so the
  // lines are joined with spaces. Control characters (ESC included) are removed in both cases, so the text cannot carry its own paste end marker or any key sequence.
  const LINE_CONTROLS = new RegExp('[\\u0000-\\u0009\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]+', 'g');
  function pasteText(raw) {
    const lines = String(raw).replace(/\r\n?|\u2028|\u2029/g, '\n').replace(LINE_CONTROLS, ' ').split('\n').map(line => line.replace(/\s+/g, ' ').trim());
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // A long single line must go in as one bracketed paste too. The PTY hands the program its input in pieces of about 1 KB, and Claude Code reads a big
  // unbracketed piece as a paste of its own: the first piece became a "[Pasted text #1]" chip and the rest was typed after it, so the line seemed to start in
  // the middle of a word. A short line (at most PASTE_LINE_CHARS, so at most 800 bytes of UTF-8: always one piece) is still typed as keys, so a "/command" or
  // a "!" at the start keeps working as if it was typed.
  const PASTE_LINE_CHARS = 200;
  const bracketedPaste = target => Boolean(target.term && target.term.modes && target.term.modes.bracketedPasteMode);
  const asPaste = (target, text) => bracketedPaste(target) && (/[\n\t]/.test(text) || text.length > PASTE_LINE_CHARS);
  // Does the terminal's input line already hold typed text? Read from the xterm screen (public/js/terminal-input-line.js); a line it cannot understand counts
  // as empty, which keeps the plain send.
  function inputLineHasText(target) {
    try {
      return Boolean(window.TerminalInputLine && target.term && TerminalInputLine.read(target.term.buffer.active, { cursorVisible: target.cursor.visible() }).hasText);
    } catch { return false; }
  }
  // The owner's rule: when the input line is empty the translation is typed as before; when it already has text, the translation goes on a NEW line after
  // it, and the caller's Enter then sends the whole input. The line break is a carriage return inside ONE bracketed paste (Claude Code and zsh take a
  // pasted line break as a new line, not as Enter). Without bracketed paste a line break would make a shell run the line, so a space joins the two instead.
  // `blocks`: the pasted text behind the markers of `raw`. It goes in after the translation is tidied, as typed text does (`typedText`): spaces, tabs and blank
  // lines kept, only invisible control characters dropped.
  // ── The text field of an option in a dialog ("Dialog fields" in docs/design/page-terminal-and-bottom-bar.md) ──
  // While the row lies on such a field the box holds a text of its own: the prompt's draft is set aside, untouched by typing here and not shared as this
  // text, and comes back with the prompt (or with another session). The field's text lives as long as the dialog, in this page only.
  let optionBox = null; // { s, main: { text, pastes, review } }
  function enterOptionBox(s) {
    if (optionBox && optionBox.s === s) return;
    leaveOptionBox(true);
    if (translating) return; // the text in the box is on its way: the field gets its own box at a later look
    if (drafts) drafts.flush();
    optionBox = { s, main: { text: translateInput.value, pastes: pasteBlocks, review } };
    const kept = s.optionDraft || { text: '', pastes: {} };
    setDraftText(kept.text, kept.pastes);
  }
  function leaveOptionBox(keep) {
    if (!optionBox) return;
    const { s, main } = optionBox;
    s.optionDraft = keep ? { text: translateInput.value, pastes: pasteBlocks } : null;
    optionBox = null;
    setDraftText(main.text, main.pastes);
    review = main.review;
  }
  // Is a dialog's field still the program's input?
  function fieldThere(target) {
    const profiles = TerminalInputLine.PROFILES.filter(profile => profile.family === 'agent');
    return TerminalInputLine.recognise(target.term.buffer.active, { cursorVisible: target.cursor.visible(), profiles }).kind === 'option';
  }
  function sendTranslation(target, raw, blocks = {}) {
    const tidy = pasteText(raw);
    if (!tidy) return false;
    const full = text => typedText(withPastes(text, blocks));
    const keys = text => text.replace(/\n/g, '\r');
    if (inputLineHasText(target)) {
      if (bracketedPaste(target)) return send(target, `\x1b[200~\r${keys(full(tidy))}\x1b[201~`);
      return send(target, ` ${keys(full(TerminalTranslate.sanitize(tidy)))}`);
    }
    const text = full(tidy);
    if (asPaste(target, text)) return send(target, `\x1b[200~${keys(text)}\x1b[201~`);
    if (!text.includes('\n')) return send(target, text);
    return send(target, keys(full(TerminalTranslate.sanitize(tidy))));
  }
  // What the user TYPED (the send arrow) reaches the terminal as typed: any length, every character, spaces, tabs, blank lines and indentation kept, nothing trimmed.
  // Line breaks become carriage returns (what the Enter key sends). Text with a line break or a tab, or one line longer than PASTE_LINE_CHARS, goes in as ONE
  // bracketed paste when the program has that mode on, so a shell or Claude Code neither runs a line early, completes on the tab nor cuts a long line in two;
  // without the mode it is typed key by key, as a desktop paste into xterm is.
  // Only invisible control characters (ESC, NUL, C1 and the like, which a keyboard cannot type but a paste can carry) are dropped: they could end the paste early
  // or act as key sequences. Tab and line breaks are kept.
  const TYPED_CONTROLS = new RegExp('[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]', 'g');
  const typedText = raw => String(raw).replace(/\r\n?|\u2028|\u2029/g, '\n').replace(TYPED_CONTROLS, '');
  function sendTyped(target, raw) {
    const text = typedText(raw);
    if (!text) return false;
    const keys = text.replace(/\n/g, '\r');
    return send(target, asPaste(target, text) ? `\x1b[200~${keys}\x1b[201~` : keys);
  }
  // Two ways to send what is in the box. The plain send (Enter, the send arrow: `#h5-translate-send`, the form's submit) sends the text as typed (sendTyped), with
  // no translation and no request to the translator. Translate and send (Option/Alt+Enter, `#h5-translate-button`, the menu row) translates first, then sends the
  // English result (sendTranslation). The owner's decision, 2026-12-24. Both are followed by one Enter (after text already on the input line, the translation
  // goes on a new line first, so that Enter sends both). A box with only spaces sends nothing.
  // The box never blocks typing: while a translation runs the user can keep typing; after the send only the text that was sent is taken out of the box, and the
  // focus stays in the box. When the translation fails nothing is sent, the error is shown and the text stays in the box.
  //
  // "Review before sending" (the switch of the Translation settings, `review_before_send` of GET /api/translate/config): the Translate action puts the English in the
  // box and sends nothing; the person reads it and edits it. `review` remembers { chinese, english } while the box is still that translation (or an edit of it).
  // While it is, the Translate action (the button, or Option/Alt+Enter from a hardware keyboard) SENDS the box as it is, with no new request, as the plain send does, and
  // hands the pair (the text that went out, the remembered Chinese) to the Learn collection; if the box has Chinese in it again, Translate translates as usual.
  // Escape in the box, while it holds the unchanged English, puts the Chinese back. Clearing the box or typing something else drops the memory. "Review before
  // sending" in docs/design/page-terminal-and-bottom-bar.md.
  let review = null;
  // Is the box still (an edit of) the translation it was given? The text kept at the start and at the end must be at least half of the shorter text.
  function stillTranslation(value) {
    if (!review || !String(value).trim()) return false;
    const a = String(value);
    const b = review.english;
    const most = Math.min(a.length, b.length);
    let head = 0;
    while (head < most && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    return head + tail >= Math.ceil(most / 2);
  }
  // Fills the box with `value` the way typing does (the `input` event: height, bar and draft follow) and keeps the focus there, the caret at the end.
  function setBox(value) {
    translateInput.value = value;
    translateInput.dispatchEvent(new Event('input', { bubbles: true }));
    if (document.activeElement !== translateInput) translateInput.focus({ preventScroll: true });
    translateInput.setSelectionRange(value.length, value.length);
  }
  // The end of the last answer as the buffer TerminalTranslate.context reads, so the same lines are left out of a chat as of a terminal.
  const textBuffer = value => { const lines = String(value).split('\n'); return { length: lines.length, getLine: y => ({ isWrapped: false, translateToString: () => lines[y] }) }; };
  // `toBox`, for one Translate action only (the bubbles of the held mic, InputLine.jsx): true puts the English in the box and sends nothing, false sends it,
  // whatever "Review before sending" says; undefined follows the setting, which this never changes.
  async function submitBox(translateFirst, toBox) {
    const typed = translateInput.value;
    const text = typed.trim();
    const mine = chat; // a chat session takes the box as a message of its own
    if (translating || (!text && !(mine && heldImages().length))) return;
    if (!text) translateFirst = false;
    const blocks = pastedBlocks(); // as they are now: the box may change while the translation runs
    // A shell command is run as it is typed, never translated.
    if (mine && typed.startsWith('!')) translateFirst = false;
    // A reviewed translation without Chinese in it: the Translate action sends the box as it is (the send arrow's path), it does not translate again.
    if (translateFirst && stillTranslation(typed) && !TerminalTranslate.hasChinese(typed)) {
      if (toBox === true) return; // asked for the translation in the box: it is there
      translateFirst = false;
    }
    const target = mine || session;
    if (!mine && !connected(target)) { notSent(); return; }
    // A dialog's field: the text goes there or nowhere (a dialog may close, or open, while a translation runs).
    const field = mine ? null : optionBox;
    const gone = 'The dialog field is not there any more; the text was not sent';
    const fieldGone = () => !mine && (optionBox !== field || Boolean(field) && !fieldThere(target));
    if (field && fieldGone()) { tell(gone, 'error'); return; }
    const draftId = drafts ? drafts.id : '';
    translating = true;
    ui.set({ translating: true });
    try {
      let outgoing = text;
      let translated = false;
      const taskTitle = task ? task.title : '';
      const fromReview = !translateFirst && stillTranslation(typed) ? review : null; // the box holds a reviewed translation
      if (translateFirst) {
        // The task and the end of the terminal go with the text, so the model knows what "this" and "the window" are ("Session context" in docs/design/page-terminal-and-bottom-bar.md).
        const context = window.TerminalTranslate ? TerminalTranslate.context(mine ? textBuffer(mine.view ? mine.view.context() : '') : target.term && target.term.buffer && target.term.buffer.active, taskTitle) : null;
        // The switch is read at the same time as the translation, so it costs no waiting; a read that fails counts as off.
        const reviewing = typeof toBox === 'boolean' ? Promise.resolve(toBox)
          : api('GET', '/api/translate/config').then(config => Boolean(config && config.review_before_send === true), () => false);
        const result = await api('POST', '/api/translate', context ? { text, context } : { text });
        outgoing = result && result.text;
        translated = Boolean(result && result.translated !== false);
        if (!pasteText(outgoing)) throw new Error('Translation result is empty');
        if (PasteFold) outgoing = PasteFold.restore(outgoing, text, blocks); // the markers come back as they were, or their blocks go at the end
        if (!translated && toBox === true) return; // nothing to translate (English already): it stays in the box
        if (fieldGone()) throw new Error(gone);
        if (translated && await reviewing) { // review mode: the English goes into the box, nothing is sent
          if (translateInput.value !== typed) { tell('The text changed while it was translating; press Translate again', 'info'); return; }
          const english = String(outgoing).replace(/\r\n?/g, '\n').trim();
          review = { chinese: typed, english };
          setBox(english);
          // Undo (and Escape) put the text back while the box holds the unchanged translation.
          const back = () => { if (review && translateInput.value === review.english) { const chinese = review.chinese; review = null; setBox(chinese); } };
          ui.notify(hardwareEnter() ? 'Translated: check it, then press Enter to send. Esc puts your text back.' : 'Translated: check it, then tap Send', 'success', { action: { label: 'Undo', run: back } });
          return;
        }
      } else if (!mine && !typedText(typed).trim()) throw new Error('Nothing to send');
      if (mine) await chatSend(mine, typedText(withPastes(translateFirst ? pasteText(outgoing) : typed, blocks)).trim(), translated || Boolean(fromReview));
      else {
        if (fieldGone()) throw new Error(gone);
        if (!(translateFirst ? sendTranslation(target, outgoing, blocks) : sendTyped(target, withPastes(typed, blocks)))) throw new Error('Terminal not connected; the text was not sent');
        setTimeout(() => send(target, '\r'), SUBMIT_DELAY_MS);
      }
      // Sent after a real translation: the sentence becomes a study card ("Collection hooks" in docs/design/learn-english.md), in the background.
      if (translated && window.LearnCollect) window.LearnCollect.sentence(withoutMarkers(outgoing, blocks), withoutMarkers(text, blocks), taskTitle);
      // A reviewed translation sent with the plain send: the text that went out and the Chinese it came from.
      if (fromReview && window.LearnCollect) window.LearnCollect.sentence(withoutMarkers(text, blocks), withoutMarkers(fromReview.chinese, blocks), taskTitle);
      review = null;
      const now = translateInput.value; // typed on while the translation ran: keep what came after the sent text
      translateInput.value = now === typed ? '' : now.startsWith(typed) ? now.slice(typed.length) : now;
      if (!translateInput.value) { pasteBlocks = {}; boxEmptied = true; }
      translateForm.removeAttribute('data-hold'); // the press on the send button is over: do not keep the box shown
      if (drafts && !field) drafts.sent(draftId); // a sent draft is cleared on every device
      // Sent: the focus stays in the box, on a computer and on a touch screen (the user's rule, 2026-11-19), so the next message can be typed at once; on a
      // touch screen the on-screen keyboard stays open and the box stays shown. The bar buttons keep the box's focus on press (mousedown is cancelled), and
      // the focus is put back here in case something else took it.
      // Exception (the user's rules, 2026-11-28 and 2026-12-06): on a touch screen with its on-screen keyboard up, a send that finished closes the keyboard
      // (the box is blurred, so a third-party keyboard goes down too), both translate-and-send and the plain send. A computer and a hardware keyboard
      // keep the focus.
      const closeKeyboard = !hardwareEnter();
      if (target === (mine ? chat : session) && !target.disposed && !closeKeyboard) {
        if (document.activeElement !== translateInput) translateInput.focus({ preventScroll: true });
      } else if (document.activeElement === translateInput) {
        translateInput.blur();
        if (closeKeyboard) hideAppKeyboard();
      }
      // The terminal's own keyboard folds away with them (it can have been opened while the translation ran).
      if (ui.oskHide.hidesAfterDraftSend({ sent: true, closeKeyboard, sameSession: target === (mine ? chat : session) })) setOsk(false);
      autosize();
      relayoutBar();
    } catch (error) {
      const message = error.message || (translateFirst ? 'Translation failed' : 'Send failed');
      tell(message, 'error');
      if (/not configured/i.test(message)) tell('Set up the translation service in Settings');
    } finally {
      translating = false;
      ui.set({ translating: false });
    }
  }
  // "When you press Send" and "When you release the mic" (the Translation settings, "Send rules" in the same document). Read at start, when the page
  // or the box comes back and at each voice press; the labels follow `typedSend` and `voiceRelease`. A change made elsewhere is seen at the next read.
  let sendPrefs = null; // null until the first answer
  let prefsReadAt = 0;
  function publishSendFirst(config) {
    if (!window.TerminalTranslate) return;
    sendPrefs = TerminalTranslate.sendFirst(config);
    ui.set({ typedSend: sendPrefs.typed, voiceRelease: sendPrefs.release });
  }
  const refreshSendFirst = () => { prefsReadAt = Date.now(); return api('GET', '/api/translate/config').then(publishSendFirst, () => {}); };
  const firstPrefs = refreshSendFirst();
  const PREFS_AGE_MS = 10000;
  const prefsAgain = () => { if (Date.now() - prefsReadAt > PREFS_AGE_MS) void refreshSendFirst(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') prefsAgain(); });
  translateForm.addEventListener('focusin', prefsAgain);
  ui.actions.refreshSendFirst = refreshSendFirst;
  // A typed send; `other`: the second control. Only Chinese sent by the plain send before the first read waits for it.
  let deciding = false;
  async function sendTypedBox(other) {
    if (deciding) return;
    if (!sendPrefs && !other && window.TerminalTranslate && TerminalTranslate.hasChinese(translateInput.value)) {
      deciding = true;
      try { await firstPrefs; } finally { deciding = false; }
    }
    const value = translateInput.value;
    // The unchanged translation that lies in the box is sent, never translated again, also when it keeps some Chinese.
    const reviewed = !other && review && value === review.english;
    const plan = window.TerminalTranslate ? TerminalTranslate.typedPlan(sendPrefs && sendPrefs.typed, other, value.trim()) : { translate: other };
    await submitBox(reviewed ? false : plan.translate, plan.toBox);
  }
  translateForm.addEventListener('submit', event => { event.preventDefault(); void sendTypedBox(false); }); // the plain send
  ui.actions.translateDraft = () => void sendTypedBox(true); // the second control: translate and send, or as typed while "When you press Send" translates
  // What voice input does with the box: `translate` it first or not; `toBox` as in submitBox; `auto`: the translation comes from the setting, so text with
  // nothing to translate goes as it is.
  ui.actions.sendSpoken = (translate, toBox, auto) => void submitBox(translate && (!auto || !window.TerminalTranslate || TerminalTranslate.translatable(translateInput.value)), toBox);
  ui.actions.refitDraft = () => { autosize(); relayoutBar(); }; // the input line: its font, row height or width changed
  // The keys of the box (the user's rule; there is one box for the phone and the computer layouts):
  // - Enter sends the text as typed (the same submitBox, so an empty box or a running translation does nothing). It never adds a line. That is a hardware
  //   keyboard's Enter and the Return of an on-screen keyboard alike (the owner's decision, 2026-12-25).
  // - Cmd+Enter or Ctrl+Enter inserts a new line at the caret, replacing a selection. Only a hardware keyboard can press them. Browsers do nothing for these, so it is done here.
  // - A hardware keyboard: Shift+Enter is a new line (the browser's own), Option+Enter (Alt+Enter) translates and sends.
  // - An on-screen keyboard makes a new line by holding the send arrow (InputLine.jsx). Its Shift is not read: a keyboard with its capitals on can report
  //   Shift with Return.
  // - Some on-screen keyboards give no usable keydown for Return (keyCode 229): the `beforeinput` of the line break sends then. Pasted or dropped text is
  //   not such an input and keeps its line breaks.
  // - An Enter that confirms an IME candidate is left alone in every combination: isComposing, or keyCode 229 (Safari ends the composition before this keydown).
  // A browser cannot name the keyboard, so "hardware" is: a computer (pointer mode), or a touch device where a hardware key was seen (`hasKeyboard`, entry.jsx) and no
  // on-screen keyboard is open right now (`hasKeyboard` is never cleared, so a keyboard taken away later must not turn the on-screen Return into a send).
  const hardwareEnter = () => pointerMode() || (Boolean(ui.get().hasKeyboard) && !keyboardOpen);
  // In the iPhone app (apps/ios) and the Android app (apps/android) the app closes the keyboard itself as well, so a third-party keyboard that
  // ignores the blur goes down too (the `tagentKeyboard` handler; "The page and the app" in docs/design/ios-app.md and android-app.md). Nothing
  // in a browser.
  const hideAppKeyboard = () => {
    try {
      const handler = typeof OpenLink !== 'undefined' ? OpenLink.appHandler(window, 'tagentKeyboard') : null;
      if (handler) handler.postMessage('hide');
    } catch { /* not the app */ }
  };
  let addingLine = false; // our own new line is not a Return
  function insertNewline() {
    const input = translateInput;
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    addingLine = true;
    // insertText is what typing does: it keeps the undo history and fires `input`, which runs autosize.
    let inserted = false;
    try { inserted = document.execCommand('insertText', false, '\n'); } catch { /* not supported: below */ }
    if (!inserted) {
      input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    addingLine = false;
    revealCaret(input);
  }
  ui.actions.insertNewline = insertNewline; // the held send arrow of the input row
  // Return was taken by its keydown: a keyboard that reports the line break all the same is not sent twice.
  const RETURN_ECHO_MS = 100;
  let returnAt = -RETURN_ECHO_MS;
  // At its height cap the box scrolls inside, and autosize (which collapses the box to measure it, during the `input` event) loses the scroll the browser just made
  // for the caret. A copy of the text up to the caret, wrapped at the same width, gives the caret's line; only that line is scrolled into view.
  function revealCaret(input) {
    if (input.scrollHeight <= input.clientHeight + 1) return;
    const style = getComputedStyle(input);
    const mirror = document.createElement('div');
    for (const name of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'wordSpacing', 'lineHeight', 'tabSize', 'wordBreak', 'overflowWrap']) mirror.style[name] = style[name];
    Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', whiteSpace: 'pre-wrap', width: `${input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px` });
    mirror.textContent = `${input.value.slice(0, input.selectionStart)}\u200b`; // the mark gives a last empty line its height
    document.body.appendChild(mirror);
    const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 15) * 1.4375;
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    const bottom = paddingTop + mirror.offsetHeight;
    mirror.remove();
    const top = bottom - lineHeight;
    if (bottom + paddingBottom > input.scrollTop + input.clientHeight) input.scrollTop = bottom + paddingBottom - input.clientHeight;
    else if (top - paddingTop < input.scrollTop) input.scrollTop = Math.max(0, top - paddingTop);
  }
  translateInput.addEventListener('keydown', event => {
    // On a dialog's field an empty box lets Up and Down through: they move the highlight, away from the field.
    if (optionBox && !translateInput.value && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !optionBox.s.disposed) {
      event.preventDefault();
      send(optionBox.s, `\x1b${optionBox.s.term.modes.applicationCursorKeysMode ? 'O' : '['}${event.key === 'ArrowUp' ? 'A' : 'B'}`);
      return;
    }
    // Escape on the unchanged translation of "Review before sending" puts the Chinese back (the focus stays in the box).
    if (event.key === 'Escape' && !event.isComposing && review && !translating && translateInput.value === review.english) {
      event.preventDefault();
      const chinese = review.chinese;
      review = null;
      setBox(chinese);
      return;
    }
    // With a keyboard, Escape leaves the draft box for the terminal (the text stays in the box).
    // In the input row (Terminal.jsx) the same Escape also folds the row (the first Escape of the saved commands list only closes the list).
    if (event.key === 'Escape' && deskKeys() && !event.isComposing && session && !session.disposed) {
      event.preventDefault();
      session.term.focus();
      if (ui.actions.collapseInputBlock) ui.actions.collapseInputBlock();
      return;
    }
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || (event.shiftKey && hardwareEnter())) return;
    if (event.metaKey || event.ctrlKey) { event.preventDefault(); insertNewline(); return; }
    event.preventDefault();
    returnAt = performance.now();
    if (!event.repeat) void sendTypedBox(event.altKey); // a held key sends once
  });
  translateInput.addEventListener('beforeinput', event => {
    if (event.inputType !== 'insertLineBreak' || event.isComposing || addingLine || hardwareEnter()) return;
    event.preventDefault();
    if (performance.now() - returnAt < RETURN_ECHO_MS) return;
    returnAt = performance.now();
    void sendTypedBox(false);
  });
  // An image copied and pasted (or dropped) into the box is uploaded like "Upload image or file" and its link is put into the box at the caret, so text can
  // be added around it before sending ("Images in the text box" in docs/design/page-terminal-and-bottom-bar.md). Text paste is not touched. A failed
  // upload leaves the box as it is (runUpload tells why).
  const boxImages = (event, data) => {
    const images = ui.uploads.imageFilesOf(data);
    if (!images.length) return;
    event.preventDefault();
    if (chat) { void addChatImages(images); return; }
    if (!session || session.disposed) { tell('Open a terminal first', 'error'); return; }
    upload(session, images, { intoBox: true });
  };
  // A long pasted or dropped text becomes a marker at the caret; the text is kept beside the box. Returns whether it did (else the browser inserts it).
  function foldPaste(event, data) {
    if (!PasteFold || event.defaultPrevented) return false;
    const raw = data ? data.getData('text/plain') : '';
    if (!raw || !PasteFold.folds(raw)) return false;
    event.preventDefault();
    const input = translateInput;
    const from = input.selectionStart == null ? input.value.length : input.selectionStart;
    const to = input.selectionEnd == null ? from : input.selectionEnd;
    const before = input.value.slice(0, from);
    const after = input.value.slice(to);
    // A box whose whole text is replaced counts as emptied, for the numbering.
    const next = PasteFold.add(before + after, pasteBlocks, boxEmptied || !(before + after), raw);
    pasteBlocks = next.blocks;
    boxEmptied = false;
    const piece = `${before && !/\s$/.test(before) ? ' ' : ''}${next.marker}${after && !/^\s/.test(after) ? ' ' : ''}`;
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    input.setSelectionRange(from, to);
    typeInBox('insertText', piece, () => input.setRangeText(piece, from, to, 'end'));
    revealCaret(input);
    return true;
  }
  // What typing does (the undo history is kept and `input` fires); `otherwise` for a browser without it.
  function typeInBox(command, value, otherwise) {
    let done = false;
    try { done = document.execCommand(command, false, value); } catch { /* not supported: below */ }
    if (done) return;
    otherwise();
    translateInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  translateInput.addEventListener('paste', event => { boxImages(event, event.clipboardData); foldPaste(event, event.clipboardData); });
  translateInput.addEventListener('dragover', event => { if (ui.uploads.imageFilesOf(event.dataTransfer).length || [...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault(); });
  let draggingOwnText = false; // text moved inside the box is left to the browser
  translateInput.addEventListener('dragstart', () => { draggingOwnText = true; });
  translateInput.addEventListener('dragend', () => { draggingOwnText = false; });
  translateInput.addEventListener('drop', event => { boxImages(event, event.dataTransfer); if (!draggingOwnText) foldPaste(event, event.dataTransfer); });
  // Backspace right after a marker and Delete right before it take the whole marker (`beforeinput`, so an on-screen keyboard does it too).
  translateInput.addEventListener('beforeinput', event => {
    const backward = event.inputType === 'deleteContentBackward';
    if (!PasteFold || (!backward && event.inputType !== 'deleteContentForward') || event.isComposing) return;
    const input = translateInput;
    if (input.selectionStart !== input.selectionEnd) return;
    const marker = PasteFold.markerAt(input.value, input.selectionStart, pasteBlocks, backward);
    if (!marker || !event.cancelable) return;
    event.preventDefault();
    input.setSelectionRange(marker.from, marker.to);
    typeInBox('delete', undefined, () => input.setRangeText('', marker.from, marker.to, 'end'));
  });
  translateInput.addEventListener('input', () => { if (!translateInput.value) boxEmptied = true; if (review && !stillTranslation(translateInput.value)) review = null; autosize(); relayoutBar(); }); // the bar also changes layout when the box gains or loses text
  // ── Drafts that follow their session ("Drafts" in docs/design/continue-and-drafts.md) ──
  // Typing is written to the shared page state at most every 2 s, at once on blur and when the page hides; a draft from another device comes into an
  // empty box that does not have the focus (with the caption "Draft from your <device>"), or is offered when this box has its own text.
  function setDraftText(text, pastes) { review = null; translateInput.value = text; pasteBlocks = { ...pastes }; boxEmptied = !text; autosize(); relayoutBar(); }
  function showDraftNote(note) {
    const C = window.TAContinue;
    const next = note ? { kind: note.kind, text: note.kind === 'offer' ? C.useDraftText(note.client) : C.draftFromText(note.client, note.at, Date.now()) } : null;
    if (JSON.stringify(ui.get().draftNote) !== JSON.stringify(next)) ui.set({ draftNote: next });
  }
  if (drafts) {
    translateInput.addEventListener('input', () => { if (!optionBox) drafts.input(); });
    translateInput.addEventListener('blur', () => drafts.blur());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') drafts.flush(); });
    window.addEventListener('pagehide', () => drafts.flush());
    // The top page clears drafts older than 7 days (and the oldest beyond 20) once the server's state is read.
    let swept = false;
    const sweep = () => { if (!swept && PageState.answered && PageState.answered()) { swept = true; drafts.sweep(); } };
    PageState.subscribe(() => { drafts.changed(); sweep(); });
    sweep();
    ui.actions.useDraft = () => drafts.useOffer();
  }
  // The draft box's own Send (translate, then send) is remounted when the input mode changes, so its click is heard on the bottom area, which stays. The plain
  // send buttons (`#h5-translate-send`) submit the form; the menu rows, drawn outside this area, call `translateDraft` themselves.
  bottomArea.addEventListener('click', event => { if (event.target.closest && event.target.closest('#h5-translate-button')) void sendTypedBox(true); });
  // The draft box is hidden (no height) until it has the focus, a button is pressed, voice is recording or a translation runs (CSS only, see TranslateBar). It covers the terminal:
  // the page layout reserves nothing for it (`--h5-bar-extra` is a negative top margin of `#h5-bottom`), so no fit and no PTY resize happens. The terminal is moved up by the
  // covered height with one transform (holdTerminalSize), and that move and the bar's own growth or shrink animate over the same time (nothing at all with prefers-reduced-motion).
  const FLIP_MS = 180;
  const FLIP_EASING = 'cubic-bezier(0.2, 0.7, 0.2, 1)';
  let barHeight = barOuterHeight();
  let flips = [];
  let movingTimer = 0;
  const finishFlips = () => { flips.forEach(animation => { try { animation.finish(); } catch { /* already gone */ } }); flips = []; };
  const reducedMotion = () => Boolean(window.TAMotion && window.TAMotion.reduced()); // the page's one door to the setting (scripts/h5-shell/motion.mjs)
  // The bar keeps no height in the page layout: it is hidden until the draft box has the focus, and then it covers the terminal. Its outer height (the margin above it counts) is all `--h5-bar-extra`.
  function barOuterHeight() {
    const style = getComputedStyle(translateForm);
    return translateForm.getBoundingClientRect().height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
  }
  // Called whenever the bar height may have changed. The page layout always gets exactly the reserved height (the margin takes the difference, positive or
  // negative), so the terminal box cannot change by even a fraction of a pixel; what the bar covers is moved, not resized.
  function syncBar(animate = false) {
    const height = barOuterHeight();
    // Touch: the whole box covers the terminal (it is hidden at rest). Computer: the box is always shown and its resting line has its own room in the
    // layout, so only the growth beyond one line covers the terminal (the terminal is moved for it, never resized while typing).
    // The input row (`data-block`, Terminal.jsx): the bar floats over the terminal and keeps no room in the layout, and the terminal is never moved for it:
    // the row covers what it covers, the terminal does not change ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md).
    const block = bottomArea.getAttribute('data-block');
    const overlap = block || chat ? 0 : pointerMode() ? Math.max(0, translateInput.offsetHeight - oneLineInput) : height;
    const extra = block ? 0 : Math.max(0, overlap);
    if (overlap !== barOverlap) bottomArea.style.setProperty('--h5-bar-extra', `${overlap}px`);
    barOverlap = overlap;
    const delta = height - barHeight;
    const moved = Math.abs(extra - barExtra) > 0.5;
    barHeight = height;
    barExtra = extra;
    const el = session && session.el;
    const motion = moved && !reducedMotion() && el && el.animate;
    if (motion) {
      el.classList.add('h5-bar-moving'); // CSS: transform transition + will-change, only while it moves
      clearTimeout(movingTimer);
      movingTimer = setTimeout(() => { if (el) el.classList.remove('h5-bar-moving'); }, FLIP_MS + 60);
    }
    holdTerminalSize();
    if (motion && delta && bottomArea.animate && !pointerMode()) { // the computer row's box grows out of its row, which a clip of the row would hide
      const grow = delta > 0;
      const d = Math.abs(delta);
      const frames = grow ? [{ clipPath: `inset(${d}px 0 0 0)` }, { clipPath: 'inset(0)' }] : [{ boxShadow: `0 -${d}px 0 0 var(--h5-bg)` }, { boxShadow: '0 0 0 0 var(--h5-bg)' }];
      flips.push(bottomArea.animate(frames, { duration: FLIP_MS, easing: FLIP_EASING }));
    }
  }
  // The bar has one layout, so a change of its height is all there is to follow. Both the focus events and the mutation observer call this; the second call finds nothing new.
  function relayoutBar() { syncBar(); }
  new MutationObserver(records => {
    if (records.some(record => record.attributeName === 'data-hold')) autosize(); // the press ended: a box that lost focus meanwhile collapses now
    relayoutBar();
  }).observe(translateForm, { attributes: true, subtree: true, attributeFilter: ['class', 'data-hold'] });
  // The bar becomes the input row (or the bottom bar again): the box's height, the overlap and the terminal's shift are measured again.
  new MutationObserver(() => { autosize(); relayoutBar(); }).observe(bottomArea, { attributes: true, attributeFilter: ['data-block'] });
  // The bar size also changes when the window turns or the font loads: keep the overlap and the measured layout current (no animation).
  new ResizeObserver(() => { if (!flips.length) syncBar(false); }).observe(translateForm);
  autosize(); // the first height (and the first syncBar) once the bar state exists
  // The cap follows the visible height: the keyboard opening or closing, or a rotation, changes it.
  const refitBox = () => { autosize(); relayoutBar(); };
  window.visualViewport?.addEventListener('resize', refitBox);
  window.addEventListener('resize', refitBox);
  // A press on a button: the controls jump to their final places first and the button captures the pointer, so a tap during the animation still ends
  // on the same button. `data-hold` keeps an already active layout from collapsing until a moment after the release; a press at rest does not expand it.
  const PRESS_HOLD_MS = 400;
  let pressTimer = 0;
  bottomArea.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse') return; // a mouse does not slide off a button while the layout animates, and its focus is kept by mousedown
    const button = event.target.closest && event.target.closest('button');
    if (!button) return;
    finishFlips();
    if (button.setPointerCapture) { try { button.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ } }
    clearTimeout(pressTimer);
    // The two keyboard keys move the focus themselves, so the box must follow the focus at once; any other button keeps a shown box until the press ends.
    if (translateForm.getBoundingClientRect().height > 0 && !button.matches('[data-action="keyboard"], [data-action="draft"]')) translateForm.setAttribute('data-hold', '');
  });
  const endPress = () => {
    if (!translateForm.hasAttribute('data-hold')) return;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => translateForm.removeAttribute('data-hold'), PRESS_HOLD_MS);
  };
  window.addEventListener('pointerup', endPress);
  window.addEventListener('pointercancel', endPress);
  // Focus decides the box height (autosize): expand on focus, collapse to one line on blur, then switch the bar layout.
  translateForm.addEventListener('focusin', () => { autosize(); relayoutBar(); });
  translateForm.addEventListener('focusout', () => { autosize(); relayoutBar(); });

  // ── Image and file upload: the browser uploads to OSS and the link goes into the active input (our draft box or the terminal), without Enter ──
  // The file input covers the upload button (Terminal.jsx), so a tap opens the picker natively, inside the user's own gesture: iOS WebKit (the Home Screen
  // web app above all) ignores a script click() on a hidden file input from another button's handler. The checks run on the input's click and cancel it.
  let pickedFor = null;
  picker.addEventListener('click', event => {
    if (!chat && !connected(session)) { event.preventDefault(); notSent('The original terminal is not connected. Reconnect and retry'); return; }
    pickedFor = chat || session;
    picker.value = '';
  });
  // The image action from code (for example a hardware keyboard): the same input, through its click.
  function pickImage() { picker.click(); }
  // The picker takes several files (`multiple`); they all go to one upload, in the order the picker gives them.
  picker.addEventListener('change', () => {
    const files = [...(picker.files || [])];
    const target = pickedFor;
    pickedFor = null;
    picker.value = '';
    if (!files.length || !target) return;
    if (target !== chat && !target.el?.classList.contains('h5-chat')) { void upload(target, files); return; }
    // A chat takes pictures with the message; other files are uploaded and their links go into the box.
    const images = files.filter(file => String(file.type).startsWith('image/'));
    const others = files.filter(file => !images.includes(file));
    if (images.length && target === chat) void addChatImages(images);
    if (others.length) void upload(target, others, { intoBox: true });
  });

  // The upload row above the draft box (Terminal.jsx `UploadRow`, `state.upload`): the page is not locked. `name` is the file going up now, `count` ({ index, total })
  // which file of the batch it is, `loaded` / `size` the bytes sent, `waiting` the batches queued behind it. The row's Cancel aborts the running batch.
  function showUpload(patch) { ui.set(state => ({ upload: state.upload && { ...state.upload, ...patch } })); }
  // One batch at a time (upload-model.mjs `createUploadQueue`): a batch started while another runs waits behind it.
  const uploads = ui.uploads.createQueue({
    run: (job, signal) => runUpload(job, signal),
    onChange: ({ running, waiting }) => {
      if (!running) { if (ui.get().upload) ui.set({ upload: null }); return; }
      if (!ui.get().upload) ui.set({ upload: { name: '', progress: 0, loaded: 0, size: 0, count: { index: 1, total: running.list.length }, waiting } });
      else showUpload({ waiting });
    },
  });
  ui.actions.cancelUpload = () => { uploads.cancel(); };

  // The image or file goes from this browser straight to OSS (oss-direct.js); the Client only signs the upload.
  const transfer = (file, signal) => OssDirect.upload(file, {
    status: () => {},
    progress: value => showUpload({ progress: value }),
    bytes: (loaded, size) => showUpload({ loaded, size }),
  }, { signal });

  // When the terminal went away during the upload, keep the link (or the links, joined with spaces) on screen so it is not lost.
  function retain(url) { ui.set({ retainUrl: url }); }
  ui.actions.retainClose = () => ui.set({ retainUrl: null });

  // ── Design document: DESIGN.md of the task's working directory, in a sheet from the bottom (scripts/h5-shell/Design.jsx) ──
  // Read through the task file API (`GET {tasksBase}/{task}/files/content?path=DESIGN.md`, local, Engine and remote proxy alike), which takes only paths
  // relative to the working directory and follows no symbolic links. Read only: nothing is written. Opening blurs the focused input first, so the on-screen
  // keyboard closes; the terminal keeps its size, so no resize reaches the PTY.
  let designSeq = 0;
  const taskDir = item => (item && (item.work_dir || (item.md_path ? item.md_path.replace(/\/[^/]*$/, '') : ''))) || '';
  // Opens one file of the task's working directory in the sheet: DESIGN.md from the row 2 button, any file from a terminal link (`link`: true, with the
  // line the link named). `filePath` is relative to the working directory. A folder is not listed on the phone; the sheet says so.
  // `terminal`: the id of a terminal whose own directory is not the task's: the file is read from that directory (`&terminal=` on the file API).
  // `forTask`: a task of this machine other than the shown one whose working directory holds the file (T-Attention's context files).
  // `absolute`: `filePath` is an absolute (or '~/...') path outside the working directory, read with the any-path read of the Engine `from`
  // (`GET {fs}/content?path=`; see openAnyFile).
  async function openFileSheet(filePath, { link = false, line = null, directory = false, terminal = null, terminalDir = null, forTask = null, absolute = false, from = source } = {}) {
    if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    const seq = ++designSeq;
    if (absolute) { await openAnyFile(seq, filePath, { link, line, directory, from }); return; }
    const current = forTask || task;
    const base = { open: true, path: filePath, link, line };
    if (!current) { ui.set({ design: { ...base, status: 'no-task' } }); return; }
    const dir = (terminal && terminalDir) || taskDir(current);
    if (directory) { ui.set({ design: { ...base, status: 'folder', dir } }); return; }
    const files = `${from.tasksBase}/${current.id}/files`;
    const scope = terminal ? `terminal=${encodeURIComponent(terminal)}&` : '';
    // An image or a PDF / audio / video file is not read as text: the sheet shows it from its address (see fileByUrl).
    const kind = link ? fileKind(filePath) : 'markdown'; // DESIGN.md from the Docs button is always Markdown
    if (kind === 'image' || isRawKind(kind)) {
      await fileByUrl(seq, { ...base, kind, dir }, from, `${files}/${kind === 'image' ? 'image' : 'raw'}?${scope}path=${encodeURIComponent(filePath)}`);
      return;
    }
    ui.set({ design: { ...base, kind, status: 'loading', dir } });
    try {
      const file = await api('GET', `${files}/content?${scope}path=${encodeURIComponent(filePath)}`);
      if (seq !== designSeq) return;
      // imageBase: relative images of a Markdown file are read through the same file API (`…/files/image?path=`, images only, at most 5 MB).
      // The viewer's Edit button: a text file of the shown task's own folder.
      const editable = !terminal && !forTask && from === source && current === task;
      ui.set({ design: { ...base, kind, status: 'ready', editable, dir, content: String((file && file.content) || ''), imageBase: `${files}/image?${scope}path=` } });
    } catch (error) {
      if (seq !== designSeq) return;
      let code = error.message;
      // A folder named without a trailing slash: the content read refuses it; a listing tells a folder from a binary file.
      if (link && code === 'FILE_UNSUPPORTED') {
        try { await api('GET', `${files}?${scope}path=${encodeURIComponent(filePath)}&offset=0`); code = 'FOLDER'; } catch { /* not a folder */ }
        if (seq !== designSeq) return;
      }
      const status = code === 'FOLDER' ? 'folder' : code === 'FILE_NOT_FOUND' ? 'missing' : code === 'TASK_ROOT_UNAVAILABLE' ? 'no-dir' : 'error';
      ui.set({ design: { ...base, kind, status, dir, message: code } });
    }
  }
  // How the sheet reads a file (scripts/h5-shell/file-kinds.mjs, through the shell): markdown, json, csv, html and code are read as text
  // (`…/content`); an image through the image read (`…/image?path=`); pdf, audio and video as raw bytes (`…/raw?path=`, with Range, so a video seeks).
  const fileKind = filePath => (ui.fileKinds ? ui.fileKinds.kindOf(filePath) : 'code');
  const isRawKind = kind => Boolean(ui.fileKinds && ui.fileKinds.isRaw(kind));
  // The raw read needs 'files:raw': the local Client always has it, a remote Engine says so in its /info (read once here when not known yet).
  async function readsRaw(from) {
    if (from.key === 'local') return true;
    if (!Array.isArray(from.capabilities)) await readInfo(from).catch(() => { /* an older or offline Engine */ });
    return Array.isArray(from.capabilities) && from.capabilities.includes('files:raw');
  }
  // One byte of a raw file (Range: bytes=0-0), to know before the sheet shows it whether it can be read at all: an <iframe>, <audio> or <video>
  // cannot tell why it failed. The answer's body is not read (the request is cut off). null when it can be read, else the server's error code.
  async function probeRaw(url) {
    const controller = new AbortController();
    try {
      const res = await fetch(url, { headers: { Range: 'bytes=0-0', 'X-Requested-With': 'XMLHttpRequest' }, signal: controller.signal });
      if (res.ok || res.status === 416) { controller.abort(); return null; } // 416: an empty file, which the viewer shows as empty
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { /* plain-text error */ }
      return (data && data.error) || `HTTP ${res.status}`;
    } catch {
      return 'NETWORK';
    }
  }
  // An image, PDF, audio or video file: `design.src` is its address. An image is shown at once (the sheet reads the error itself when it does not
  // load); a raw file waits for probeRaw. An Engine without 'files:raw' gets the note "This Engine cannot show this file type" (RAW_UNSUPPORTED).
  async function fileByUrl(seq, base, from, src) {
    if (base.kind === 'image') { ui.set({ design: { ...base, status: 'ready', src } }); return; }
    ui.set({ design: { ...base, status: 'loading' } });
    let code = (await readsRaw(from)) ? await probeRaw(src) : 'RAW_UNSUPPORTED';
    if (seq !== designSeq) return;
    if (code === 'RAW_UNSUPPORTED' && Array.isArray(from.capabilities)) from.capabilities = from.capabilities.filter(name => name !== 'files:raw');
    if (code === 'FS_READ_UNSUPPORTED') { anyPathUnsupported(from, base.path); return; }
    if (!code) { ui.set({ design: { ...base, status: 'ready', src } }); return; }
    if (code === 'HTTP 404') code = 'NOT_FOUND';
    const status = code === 'FILE_NOT_FOUND' || code === 'NOT_FOUND' ? 'missing' : code === 'IS_DIRECTORY' ? 'folder' : code === 'TASK_ROOT_UNAVAILABLE' ? 'no-dir' : 'error';
    ui.set({ design: { ...base, status, message: code } });
  }
  // The proxy says the remote Engine has no any-path read (an older Engine after all): forget the capability and say so, as before.
  function anyPathUnsupported(from, filePath) {
    if (Array.isArray(from.capabilities)) from.capabilities = from.capabilities.filter(name => name !== 'fs:read-any');
    ui.actions.closeDesign();
    tell(`Outside the working directory: ${filePath}`, 'error');
  }
  ui.actions.openDesign = () => openFileSheet('DESIGN.md');
  // A file outside the working directory (Engines with 'fs:read-any'): `GET {fs}/content?path=` (local `/api/fs`, remote `/api/remote-servers/:id/fs`),
  // read only, as the terminal user, regular files only. The sheet's title is the file name and its second line the full path (the Engine's normalized
  // `path`, so '~/x.md' shows where it is). Relative images of a Markdown file are read with `{fs}/image?path=` from the file's folder.
  async function openAnyFile(seq, filePath, { link, line, directory, from }) {
    const base = { open: true, path: filePath, link, line, absolute: true, dir: '' };
    if (directory) { ui.set({ design: { ...base, status: 'folder' } }); return; }
    const fs = fsBase(from);
    const kind = fileKind(filePath);
    if (kind === 'image' || isRawKind(kind)) {
      await fileByUrl(seq, { ...base, kind }, from, `${fs}/${kind === 'image' ? 'image' : 'raw'}?path=${encodeURIComponent(filePath)}`);
      return;
    }
    ui.set({ design: { ...base, kind, status: 'loading' } });
    try {
      const file = await api('GET', `${fs}/content?path=${encodeURIComponent(filePath)}`);
      if (seq !== designSeq) return;
      const shown = file && typeof file.path === 'string' && /^\/./.test(file.path) ? file.path : filePath;
      // Design.jsx resolves an image against the folder of `path` without its leading '/' and appends it encoded: the '/' goes in front here.
      const imageBase = `${fs}/image?path=${shown.startsWith('/') ? encodeURIComponent('/') : ''}`;
      ui.set({ design: { ...base, kind, path: shown, status: 'ready', content: String((file && file.content) || ''), imageBase } });
    } catch (error) {
      if (seq !== designSeq) return;
      const code = error.message;
      if (code === 'FS_READ_UNSUPPORTED') { anyPathUnsupported(from, filePath); return; }
      const status = code === 'IS_DIRECTORY' ? 'folder' : code === 'NOT_FOUND' ? 'missing' : 'error';
      ui.set({ design: { ...base, kind, status, message: code } });
    }
  }

  // ── File links in the terminal (public/js/terminal-file-links.js): a tap on a path inside the working directory opens it in the sheet above ──
  // The tap waits out the double-tap time first, so a double or triple tap on a path still selects the word or the line and opens nothing. A long press
  // (the copy view) or an open copy view also open nothing. Nothing is read from the server until the tap.
  let pendingLink = 0;
  function cancelPendingLink() { clearTimeout(pendingLink); pendingLink = 0; }
  function attachFileLinks(s) {
    if (typeof TerminalFileLinks === 'undefined') return;
    s.fileLinks = TerminalFileLinks.attach(s.term, {
      // Links resolve against the terminal's own directory (the task's when the Engine does not send one).
      root: () => s.workDir || taskDir(s.task) || null,
      // Relative paths come from the shell's live directory: its OSC 7 report, else the server reads it (an older Engine: the work dir).
      liveCwd: () => api('GET', `${s.source.tasksBase}/${s.task.id}/terminals/${encodeURIComponent(s.terminalId)}/cwd`).catch(() => null),
      // Paths outside it are links too when the Engine reads any path (the local Client; a remote Engine with 'fs:read-any', known after its /info).
      anyPath: () => readsAnyPath(s.source),
      activate: link => {
        cancelPendingLink();
        if (session !== s || s.disposed || ui.get().copyText !== null || s.gestures?.recentlyPanned()) return; // a pan is not a tap
        pendingLink = setTimeout(async () => {
          pendingLink = 0;
          if (session !== s || s.disposed || ui.get().copyText !== null) return;
          const target = await link.locate();
          if (session !== s || s.disposed) return;
          // Outside the working directory: an Engine that reads any path opens it; an older one cannot (the old note).
          if (target && target.absolute && readsAnyPath(s.source)) {
            void openFileSheet(target.absolute, { link: true, line: link.line, directory: link.directory, absolute: true, from: s.source });
            return;
          }
          const relative = target && target.relative != null ? target.relative : null;
          if (relative == null) { tell(`Outside the working directory: ${link.path}`, 'error'); return; }
          const elsewhere = s.workDir && s.workDir !== taskDir(s.task) ? s.terminalId : null;
          void openFileSheet(relative || '.', { link: true, line: link.line, directory: link.directory || !relative, terminal: elsewhere, terminalDir: s.workDir });
        }, MULTI_TAP_MS);
      },
    });
    if (s.source.key !== 'local' && !Array.isArray(s.source.capabilities)) readInfo(s.source).catch(() => { /* an older or offline Engine: the old rule */ });
  }
  ui.actions.closeDesign = () => { designSeq += 1; ui.set(state => ({ design: state.design ? { ...state.design, open: false } : null })); };

  // ── Files: the read-only tree of the task's working directory (scripts/h5-shell/FileTree.jsx), "Files" in row 2 ──
  // The tree reads folders itself through `base` (`GET {tasksBase}/{task}/files?path=`, local, Engine and remote proxy alike); a file opens in the sheet
  // above with `openFileSheet`. `key` names the tree: another task, working directory or Engine draws a new one (folders closed, scroll at the top).
  const filesFor = () => (task
    ? { key: `${source.key}:${task.id}:${taskDir(task)}`, base: `${source.tasksBase}/${task.id}/files`, dir: taskDir(task) }
    : { key: `${source.key}:`, base: null, dir: '' });
  // What the Editor app edits: the task of the shown session ("What it edits" in docs/design/file-editor.md). `key` names it in the page; `instance` in the shared state.
  function syncEditor() {
    let next = null;
    if (task) {
      const instance = source.instanceId || null;
      const dir = task.work_dir || (task.md_path ? task.md_path.replace(/\/[^/]*$/, '') : '');
      if (source !== LOCAL && !Array.isArray(source.capabilities)) readInfo(source).catch(() => { /* an older or offline Engine: nothing new is used */ });
      next = {
        key: `${instance || `~${source.key}`}:${task.id}`, instanceId: instance, taskId: task.id, base: `${source.tasksBase}/${task.id}/files`, dir,
        engine: source === LOCAL ? source.name || '' : source.label, hidden: hiddenDevices.has(source.key), offline: source.status === 'offline',
        capabilities: source === LOCAL ? null : source.capabilities || [],
      };
    }
    if (JSON.stringify(next) !== JSON.stringify(ui.get().editorTarget)) ui.set({ editorTarget: next });
  }
  function syncFiles() {
    syncEditor();
    const files = ui.get().files;
    if (!files) return;
    const next = filesFor();
    if (next.key !== files.key) ui.set({ files: { ...files, ...next } });
  }
  ui.actions.openFiles = () => {
    if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    const state = ui.get();
    const viewer = Boolean(state.design && state.design.open);
    // A file shown over the tree goes, so the tree is seen.
    if (viewer) ui.actions.closeDesign();
    const files = state.files && state.files.key === filesFor().key ? state.files : filesFor();
    ui.set({ files: { ...files, open: true } });
  };
  ui.actions.closeFiles = () => ui.set(state => ({ files: state.files ? { ...state.files, open: false } : null }));
  ui.actions.openTreeFile = filePath => openFileSheet(filePath, { link: true });
  // T-Attention (scripts/h5-shell/Attention.jsx): a file named by a task's context is an absolute path. It opens in the file sheet when it lies inside
  // the working directory of a task of this machine (the deepest one); the file API checks the path again (relative, no symbolic links).
  const localTaskFor = absolute => {
    if (typeof absolute !== 'string' || !absolute.startsWith('/') || /(^|\/)\.\.?(\/|$)/.test(absolute)) return null;
    let best = null;
    for (const item of LOCAL.tasks) {
      const dir = taskDir(item).replace(/\/+$/, '');
      if (dir && absolute.startsWith(`${dir}/`) && (!best || dir.length > best.dir.length)) best = { item, dir };
    }
    return best;
  };
  ui.actions.canOpenLocalPath = absolute => Boolean(localTaskFor(absolute));
  // The preview of any path for T-Attention: the central list belongs to this Client, so its files are read with the local Engine's any-path read
  // (`GET /api/fs/content`, read only, as the terminal user), whatever Engine the page shows. Attention.jsx calls it only for a context of this machine.
  // An item of another Engine (`sourceKey`, its T-Attention list is read there) opens its files on that Engine, when it reads any path ('fs:read-any').
  ui.actions.canOpenAnyPath = (sourceKey = 'local') => {
    const from = sources.find(item => item.key === sourceKey);
    return Boolean(from && (from === LOCAL || (from.status !== 'offline' && readsAnyPath(from))));
  };
  ui.actions.openAnyPath = (absolute, sourceKey = 'local') => {
    if (typeof absolute !== 'string' || !(absolute.startsWith('/') || absolute === '~' || absolute.startsWith('~/'))) return false;
    if (!ui.actions.canOpenAnyPath(sourceKey)) return false;
    void openFileSheet(absolute, { link: true, absolute: true, from: sources.find(item => item.key === sourceKey) });
    return true;
  };
  ui.actions.openLocalPath = absolute => {
    const found = localTaskFor(absolute);
    if (!found) return false;
    void openFileSheet(absolute.slice(found.dir.length + 1), { link: true, forTask: found.item, from: LOCAL });
    return true;
  };

  // Uploads one File or several (an array, in order): the picker, a paste or drop onto the terminal or the box and the Paste sheet all come here. More than
  // UPLOAD_MAX_FILES are refused before anything is read. The OSS settings are read once for the batch; the files then go up one after another,
  // and an empty or failed file does not stop the others. The links of the files that went up are delivered together at the end.
  function upload(target, files, options = {}) {
    const list = Array.isArray(files) ? files : [files];
    if (list.length > UPLOAD_MAX_FILES) { tell(`Upload at most ${UPLOAD_MAX_FILES} files at a time`, 'error'); return; }
    // The type and size limits (images 10 MiB, other files 100 MiB) are checked by OssDirect, which reads the first bytes.
    const errors = list.map(file => (!file || file.size <= 0 ? 'The file is empty' : null));
    if (!list.length || errors.every(Boolean)) { tell(errors.find(Boolean) || 'The file is empty', 'error'); return; }
    uploads.add({ target, list, errors, intoBox: Boolean(options.intoBox) });
  }
  async function runUpload({ target, list, errors, intoBox }, signal) {
    const first = () => errors.find(Boolean);
    const urls = [];
    try {
      let config;
      try { config = await api('GET', '/api/oss/config'); ui.dismissNotices('upload-oss-config'); } // read again: the earlier "Could not read" no longer applies
      catch { throw Object.assign(new Error('Could not read OSS settings. Check the connection and retry'), { temporary: true }); }
      // `shared_from`: not set up here, but a linked service signs the upload.
      if (!config || (!config.enabled && !config.shared_from && config.uploadProvider !== 'engine')) throw Object.assign(new Error('Image and file upload is not set up'), { setUp: true });
      for (let index = 0; index < list.length; index++) {
        if (errors[index]) continue;
        if (signal.aborted) break;
        showUpload({ name: list[index].name || '', progress: 0, loaded: 0, size: list[index].size || 0, count: { index: index + 1, total: list.length } });
        try { urls.push((await transfer(list[index], signal)).url); }
        catch (error) { if (error && error.cancelled) break; errors[index] = (error && error.message) || 'Upload failed'; }
      }
    } catch (error) {
      // A dead end names its next step: the notice opens Settings at the upload card.
      if (error.setUp) ui.notify(error.message, 'warning', { action: { label: 'Set up', run: () => ui.actions.openSettings('oss') } });
      else if (error.temporary) ui.notify(error.message, 'error', { key: 'upload-oss-config' });
      else tell(error.message, 'error');
      return;
    }
    if (signal.aborted) { tell('Upload cancelled', 'info'); return; } // nothing is linked
    if (!urls.length) { tell(first(), 'error'); return; }
    if (urls.length < list.length) tell(`${urls.length} of ${list.length} files uploaded. ${first()}`, 'error');
    deliverLinks(target, urls.join(' '), intoBox);
  }
  // Decided now, not at the tap ("Where an uploaded file's link goes" in docs/design/page-terminal-and-bottom-bar.md). Into the box: at the caret, nothing
  // typed into the terminal. Into the terminal: xterm's paste keeps bracketed-paste semantics; one paste carries every link, a trailing space lets typing
  // continue, and no Enter is sent.
  function deliverLinks(target, text, intoBox) {
    const to = ui.uploads.linkDestination({
      active: ui.uploads.activeInput({ row: bottomArea.getAttribute('data-block'), hollow: bottomArea.hasAttribute('data-hollow'), typedIn }),
      shown: chat ? chat.key === target.key : target === session,
      connected: connected(target),
      intoBox,
    });
    if (to === 'field' && ui.actions.insertIntoDraft(text)) {
      // A computer whose focus is nowhere (the file picker): typing goes on in the box. A touch screen's keyboard is left as it is.
      if (deskKeys() && !modalOpen() && document.activeElement === document.body) translateInput.focus({ preventScroll: true });
      return;
    }
    if (connected(target)) { target.term.paste(`${text} `); noteOskPaste(target, `${text} `); }
    else retain(text);
  }

  // ── A link to a terminal (`?openTerminal=<engine>:<task id>:<terminal id>`, engine `local` or `remote:<id>`; the T-Attention desktop window opens it): that
  // task is selected on that service and that terminal is shown. `pending`: the read of
  // that service's tasks already on its way. Resolves to whether it went there; a service, task or terminal that is not there any more is false.
  async function openTerminalFromLink({ sourceKey, taskId, terminalId }, pending = null) {
    const from = sources.find(item => item.key === sourceKey && (item === LOCAL || item.label));
    if (!from) return false;
    if (pending) await pending;
    if (from.status !== 'ready' || !findTask(from, taskId)) await loadSource(from);
    const item = from.status === 'ready' ? findTask(from, taskId) : null;
    if (!item) return false;
    const rows = await api('GET', `${from.tasksBase}/${item.id}/terminals`).catch(() => null);
    if (!Array.isArray(rows) || !rows.some(row => row.terminal_id === terminalId)) return false;
    if (isShown(from, item.id)) { const entry = terminals.find(row => row.terminal_id === terminalId); if (entry) switchTerminal(entry); closeTasks(); return true; }
    selectTask(from, item, { terminal: terminalId });
    return true;
  }
  // The service worker makes the page installable as a Home Screen app and shows public/offline.html while this engine is down (public/sw.js); it
  // shows no notifications. A hand-over this page was opened with when it was signed in already is taken off the address ("One login for linked engines").
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (/^#handover=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  // The offline page's "Continue on <engine>" needs this engine's name and the linked engines' addresses while this one is down: kept from
  // /api/sign-in-handover/peers in `ta-linked-engines`, a little after the start. An engine the answer has no address for keeps
  // the addresses known before. "The page while its engine is down" in docs/design/failover-and-one-login.md.
  setTimeout(() => api('GET', '/api/sign-in-handover/peers').then(answer => {
    if (!answer || !Array.isArray(answer.peers)) return;
    // The linked engines were just asked: what they told is read again at once ("Links to this T-Agent's own pages" above).
    if (ownAddressesAt) { ownAddressesAt = 0; refreshOwnAddresses(); }
    let before = [];
    try { before = (JSON.parse(LocalKeys.get('ta-linked-engines') || '{}') || {}).peers || []; } catch { /* written again below */ }
    const peers = answer.peers.filter(peer => peer && peer.instance_id).map(peer => {
      const old = before.find(item => item && item.instance_id === peer.instance_id);
      return { instance_id: peer.instance_id, name: peer.name, addresses: peer.addresses && peer.addresses.length ? peer.addresses : (old && old.addresses) || [] };
    });
    LocalKeys.set('ta-linked-engines', JSON.stringify({ self: { instance_id: answer.instance_id, name: answer.name }, peers }));
  }, () => { /* an older server: no offline page offers */ }), 4000);

  // The input mode can change while the page is open (a mouse or a touch screen attached): the terminal font, the layout measurements and the wake lock follow.
  let lastInput = ui.get().input;
  ui.subscribe(() => {
    const input = ui.get().input;
    if (input === lastInput) return;
    lastInput = input;
    if (session && !session.disposed) { session.term.options.fontSize = terminalFontSize(); refit(session); }
    if (notebook) notebook.view.setTerminal(notebookTerm());
    fitViewport();
    autosize();
    void syncWakeLock();
  });

  // ── Which session opens at start ("Which session opens at start" in docs/design/shared-page-state.md; decisions in public/js/restart-recover.js) ──
  // A fresh load, a reload and the Mac or Home Screen app starting open the first session of the shared Recent list that still exists (the session looked at
  // last on any device), else the next, else the one this window showed last (`h5-source`, `h5-task:*`, `h5-terminal:*:*`, still written as before), else
  // the fallback. A link (`?openTerminal=`) keeps its own target. The first requests cannot
  // wait for the server, so the choice is made from this browser's cached copy of the list; when the server's list answers and its first usable entry is
  // another session, the page switches to it once, only while the person has done nothing and the page is a few seconds old. After that it never jumps.
  const START_AT = Date.now();
  let startReady = false; // the page has opened its first session
  let startInteracted = false;
  let startHeld = null; // the first `noteShown` while 'waiting'
  let startTimer = 0;
  const startUsable = entry => {
    const from = sources.find(item => item.key === entry.sourceKey);
    return Boolean(from && listedSources().includes(from) && from.status === 'ready' && findTask(from, entry.taskId));
  };
  function resolveStart() {
    if (startState !== 'waiting') return;
    startState = 'done';
    clearTimeout(startTimer);
    const held = startHeld;
    startHeld = null;
    if (held) noteShown(held.target, held.row); // the session stays shown as today's rule: it is noted now
    viewer.sync();
  }
  function openStartEntry(entry) {
    const from = sources.find(item => item.key === entry.sourceKey);
    const item = from && findTask(from, entry.taskId);
    if (!item) return false;
    if (isShown(from, item.id)) {
      const row = terminals.find(next => next.terminal_id === entry.terminalId);
      if (row) { switchTerminal(row); closeTasks(); return true; }
    }
    selectTask(from, item, { terminal: entry.terminalId });
    return true;
  }
  function evaluateStart() {
    if (startState !== 'waiting' || !startReady || !PageState || !PageState.answered()) return;
    if (task && terminalsState === 'loading') return; // the terminal of the task is not chosen yet (`noteShown` asks again)
    const opened = task && terminalId ? { sourceKey: source.key, taskId: task.id, terminalId } : null;
    const pick = TARestart.chooseStart({ recent: PageState.recentForPage(PageState.recent(), pageSources()), usable: startUsable });
    if (pick && TARestart.shouldSwitch({ openedKey: TARestart.entryKey(opened), wantedKey: TARestart.entryKey(pick.entry), interacted: startInteracted, sinceStartMs: Date.now() - START_AT })) {
      const held = startHeld;
      startState = 'done';
      clearTimeout(startTimer);
      startHeld = null;
      if (!openStartEntry(pick.entry) && held) noteShown(held.target, held.row); // the new session is noted as it is shown; this one stays
      return;
    }
    resolveStart();
  }
  if (PageState) {
    PageState.subscribe(() => evaluateStart());
    for (const type of ['keydown', 'pointerdown', 'touchstart', 'mousedown', 'input']) {
      document.addEventListener(type, () => { startInteracted = true; resolveStart(); }, { capture: true, passive: true });
    }
  }

  // T-Attention over the session of the start (the shared setting "Open at start"; `opensAttention` in restart-recover.js). A reload the page does by
  // itself (after an update or a restart, a language from another device) is noted just before it, so that the next load puts back what was shown.
  const RELOAD_VIEW_KEY = 'h5-reload-view';
  const reloadedFrom = LocalKeys.get(RELOAD_VIEW_KEY, 'session');
  LocalKeys.set(RELOAD_VIEW_KEY, null, 'session');
  window.TANoteOwnReload = () => LocalKeys.set(RELOAD_VIEW_KEY, ui.get().attention && ui.get().attention.open ? 'attention' : 'session', 'session');
  // The setting may have been changed on another device: the server's state is awaited, for this long at most (then the cached copy decides).
  const SETTING_WAIT_MS = 3000;
  const settingKnown = () => new Promise(resolve => {
    if (!PageState || PageState.answered() || PageState.supported() === false) { resolve(); return; }
    let stop = null;
    const done = () => { clearTimeout(timer); stop(); resolve(); };
    const timer = setTimeout(done, SETTING_WAIT_MS);
    stop = PageState.subscribe(() => { if (PageState.answered()) done(); });
  });
  // Once per load, after the session is chosen. Not over something the person did or opened meanwhile.
  async function openAttentionAtStart({ link, pageShown }) {
    await settingKnown();
    if (startInteracted || pageShown() || !ui.actions.openAttention || typeof TARestart === 'undefined') return;
    if (TARestart.opensAttention({ setting: PageState ? PageState.get('h5-open-at-start') : null, link, reload: reloadedFrom })) ui.actions.openAttention();
  }

  // ── Start ──
  // How long the page waits for the service of the remembered task before it falls back to this machine (a slow or offline one must not hold the page).
  const REMEMBER_WAIT_MS = 5000;
  let markListsKnown = null;
  const listsKnown = new Promise(resolve => { markListsKnown = resolve; }); // the services and what is hidden are known
  // The desktop window's Open session reaches an open page through its T-Attention stream (attention-feed.mjs, `open-terminal`): the top page shows that
  // terminal in place, as the `?openTerminal=` link does (openTerminalFromLink: the task selected on its service and the terminal shown), without a reload. A terminal that is not there any more says so, like the link.
  ui.actions.openTerminalLink = async ({ sourceKey, taskId, terminalId }) => {
    startInteracted = true; // asked for by the person elsewhere (the desktop window): the page never moves away from it by itself
    resolveStart();
    uncoverTerminal();
    await listsKnown;
    const ok = /^(local|remote:[1-9]\d*)$/.test(String(sourceKey)) && Number.isSafeInteger(taskId) && taskId > 0 && /^[A-Za-z0-9_-]{1,64}$/.test(String(terminalId))
      && await openTerminalFromLink({ sourceKey, taskId, terminalId }).catch(() => false);
    if (!ok) tell('That terminal is not available any more');
    return Boolean(ok);
  };
  (async () => {
    // Or with a link to a terminal (openTerminalFromLink). It is taken out of the address at once, so a reload shows the page as usual and does not open it again.
    // The parameters of the address that ask for a page of the app (lib/own-link.js, the same reader as a tapped link's) are taken out of it at once, so a
    // reload shows the page as usual and does not open them again.
    const query = new URLSearchParams(location.search);
    const asked = OwnLink.readPageLink(query);
    for (const kind of Object.keys(asked)) for (const name of OwnLink.PARAMS[kind]) query.delete(name);
    if (Object.keys(asked).length) {
      const rest = query.toString();
      try { history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`); } catch { /* the address stays; nothing else changes */ }
    }
    // A link to a terminal (?openTerminal=, openTerminalFromLink), to the details of a T-Attention task (?openAttention=<engine>:<id>, the desktop window's
    // click on a task when no page took it: the panel opens with that task's edit view once the lists are known; Attention.jsx waits for a task that is not
    // listed yet, and a value that is not a key leaves the panel shown) and to a topic of a mind map (?map=<instance>|<mapId>&topic=<topicId>) wait for
    // the services; a value that is not such a link opens nothing.
    const terminalAsked = 'terminal' in asked;
    const terminalLink = asked.terminal;
    const attentionAsked = 'attention' in asked;
    const mapAsked = 'map' in asked;
    // A link to a destination page. On a phone the drawer lies over every page, so it does not open by itself over one, asked for here or shown already.
    const pageAsked = attentionAsked || mapAsked || ['proto', 'mail', 'settings', 'learn', 'clipboard', 'news'].some(kind => kind in asked);
    const pageShown = () => { const s = ui.get(); return Boolean(s.settingsOpen || s.app || (s.attention && s.attention.open)); };
    // The link of the T-Attention task of a restart (?restartList=<instance id>): the list of interrupted sessions opens.
    if ('restart' in asked) setTimeout(() => ui.actions.openRestartList(), 0);
    // A link into Learn (?learn=coach, the coach's reminder in T-Attention; ?learn=mistakes, progress … a screen of Learn, LEARN_VIEWS). Once the switch is
    // known: it opens Sessions (the page as it is) while English learning is off.
    if (LEARN_VIEWS.test(asked.learn || '')) void learnEnabledFirst.then(() => ui.actions.openLearn(asked.learn === 'coach' ? 'chat' : asked.learn));
    // A link to a prototype (?proto=pr-xxxxxxxxxx&screen=cart, the link `tcli proto` prints): the Prototypes page opens on it; an id that is not one opens the list.
    if (asked.proto) setTimeout(() => ui.actions.openPrototypes(asked.proto), 0);
    // A link to the inbox (?mail=1) or to a message of it (?mail=<message id>): the Mail page opens; a value that is not an id opens the inbox.
    if (asked.mail) setTimeout(() => ui.actions.openMail(asked.mail), 0);
    // A link to the Shared clipboard page (?clipboard=1, "Open its page" of the history panel on the Mac).
    if (asked.clipboard) setTimeout(() => ui.actions.openClipboard(), 0);
    if (asked.news) setTimeout(() => ui.actions.openNews(), 0);
    // A link to a part of Settings (?settings=android-app): the sheet opens on that group or part (an id it does not know shows the sheet as it is).
    // ?settings=service is the phone apps' "Service settings" when they load the page: the sheet as it is, also inside the app.
    if (asked.settings === 'service') setTimeout(() => ui.actions.openServiceSettings(), 0);
    else if (asked.settings) setTimeout(() => ui.actions.openSettings(asked.settings), 0);
    // The session to open: the first of the cached shared Recent list (the server's list may change it once, `evaluateStart`), else what this window showed
    // last. The remembered service is assumed until the list of services says otherwise: its tasks are asked for at the same time as that list. Its object is put
    // in `sources` so that loadSources keeps it; without a name it is not listed yet.
    const useRecent = Boolean(PageState && typeof TARestart !== 'undefined') && TARestart.startsFromRecent({ deepLink: terminalAsked });
    const cachedStart = useRecent ? TARestart.chooseStart({ recent: PageState.recentForPage(PageState.recent(), PageState.knownSources()) }) : null;
    const picked = cachedStart ? cachedStart.entry : null;
    const remembered = /^remote:(\d+)$/.exec(picked ? picked.sourceKey : store.get('source') || '');
    const assumed = remembered ? remoteSource(Number(remembered[1]), '') : LOCAL;
    if (remembered) sources = [LOCAL, assumed];
    if (useRecent) { startState = 'waiting'; startTimer = setTimeout(resolveStart, TARestart.SWITCH_WINDOW_MS); }
    const savedId = picked ? Number(picked.taskId) : Number(store.get(`task:${assumed.key}`));
    if (savedId > 0 && !terminalAsked) {
      prefetch(`${assumed.tasksBase}/${savedId}/terminals`);
      if (assumed.key !== 'local') prefetch(infoUrl(assumed));
      const savedTerminal = picked ? picked.terminalId : store.get(`terminal:${assumed.key}:${savedId}`);
      if (savedTerminal) openEarlySocket(assumed, savedId, savedTerminal);
    }
    renderTasks(); // "Loading…"
    // A phone with nothing to bring back opens on the task sheet at once; that does not wait for the lists.
    if (!terminalAsked && !pageAsked && !pageShown() && !(savedId > 0) && !isWide()) ui.set({ tasksOpen: true, wide: false });
    const reads = new Map([[LOCAL, loadSource(LOCAL)]]);
    if (assumed !== LOCAL) reads.set(assumed, loadSource(assumed));
    void loadLinks(); // the "⋯" of a task needs it, the list does not wait for it
    await Promise.all([loadSources(), loadHidden(), loadOrder()]);
    listReady = true;
    publishSources(); // what is listed is known now (T-Attention follows it)
    markListsKnown();
    importOldRecent(); // the devices' instance ids are known now
    followExpanded(); // so are the open lists of the shared page state (the first read, from this browser's copy of it)
    syncMindmapSources();
    for (const from of listedSources()) if (!reads.has(from)) reads.set(from, loadSource(from));
    renderTasks();
    syncFeeds();
    if (attentionAsked && ui.actions.openAttention) ui.actions.openAttention(asked.attention === 'updates' ? { view: 'updates' } : { item: asked.attention });
    if (asked.map) void ui.actions.openMindmap(asked.map);
    // A terminal link that cannot be followed says so, and the page goes on as without it (the remembered task below).
    let linked = false;
    if (terminalAsked) {
      linked = Boolean(terminalLink) && await openTerminalFromLink(terminalLink,
        reads.get(sources.find(item => item.key === terminalLink.sourceKey)) || null).catch(() => false);
      if (!linked) tell('That terminal is not available any more');
    }
    // The first usable session of the Recent list (the session last looked at anywhere); else the remembered service and task when it is listed and answers in time;
    // else the remembered task of another listed service; else no task and the list.
    const listed = listedSources();
    const ownFrom = listed.find(from => from.key === (store.get('source') || 'local')) || LOCAL;
    const tried = [assumed, ownFrom, LOCAL, ...listed].filter((from, index, all) => listed.includes(from) && all.indexOf(from) === index);
    if (!linked) await Promise.race([Promise.all(tried.slice(0, 2).map(from => reads.get(from))), new Promise(resolve => setTimeout(resolve, REMEMBER_WAIT_MS))]);
    if (!task && !linked) { // nothing was opened by hand meanwhile
      const own = [ownFrom, LOCAL, ...listed].filter((from, index, all) => listed.includes(from) && all.indexOf(from) === index)
        .map(from => ({ sourceKey: from.key, taskId: Number(store.get(`task:${from.key}`)), terminalId: null }));
      const choice = TARestart.chooseStart({ recent: useRecent ? PageState.recentForPage(PageState.recent(), pageSources()) : [], own, usable: startUsable });
      const from = choice && sources.find(item => item.key === choice.entry.sourceKey);
      const item = choice ? findTask(from, choice.entry.taskId) : null;
      if (!choice || from !== assumed) dropEarlySocket(); // the remembered task is gone, hidden or offline
      if (choice) selectTask(from, item, choice.entry.terminalId ? { terminal: choice.entry.terminalId } : null, { remember: choice.via === 'recent' || from === ownFrom });
    }
    if (!task) showEmpty('Choose a session', { create: true }); // nothing to bring back: "New session" instead of an input row
    startReady = true;
    evaluateStart();
    // A wide screen always has the sidebar. A phone opens the sheet only when no task is shown, and not over a destination's page.
    if (isWide() || (!task && !pageAsked && !pageShown())) openTasks();
    void openAttentionAtStart({ link: Object.keys(asked).length > 0, pageShown });
  })();
})();
