'use strict';
// Item 2.5: the gate's screens in the app. For every window it
//   - keeps the person's own input off the page of a tab a session has (the extension's cover, "Cover and Take control" in docs/design/browser-extension.md):
//     a transparent WebContentsView above the tab's view, drawing "Take over" and the questions (ui/OverlayPage.jsx), and a guard on the tab's own
//     input events for what does not go through the views;
//   - tells the UI page what to draw (the session banner, the session panel) and reserves the room for them;
//   - answers the UI's and the overlay's requests (gate:state, gate:action).
// "Built: the permission gate's UI (item 2.5)" in docs/design/browser-app-engine-connection.md.
const path = require('node:path');
const { GATE_CHANNELS, GATE_EVENT_CHANNEL } = require('./ipc-surface');

const BANNER_HEIGHT = 48;
const PANEL_WIDTH = 360;
const LINGER_MS = 80; // a command's input events may arrive a moment after the call returned
const OVERLAY_PAGE = path.join(__dirname, '..', 'ui', 'dist', 'overlay.html');
// The browser's own shortcuts still work on a covered tab (the extension's list); paste, cut and typing do not reach the page.
const SHORTCUTS = new Set(['l', 'r', 't', 'w', 'n', 'f', 'd', 'p', 'j', 'h', 'y', 'q', 'm', '[', ']', '0', '=', '+', '-', ',', 'tab', 'pageup', 'pagedown', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

function isShortcut(input) {
  const key = String(input.key || '').toLowerCase();
  if (/^f(5|6|11|12)$/.test(key)) return true;
  return Boolean(input.meta || input.control) && SHORTCUTS.has(key);
}

// Which tab's input events are the agent's own right now.
function createInputMarks({ linger = LINGER_MS } = {}) {
  const busy = new WeakMap(); // contents -> the number of agent input calls under way
  const change = (contents, by) => busy.set(contents, (busy.get(contents) || 0) + by);
  return {
    busy: contents => (busy.get(contents) || 0) > 0,
    async during(contents, run) {
      change(contents, 1);
      try { return await run(); } finally {
        const timer = setTimeout(() => change(contents, -1), linger);
        if (timer.unref) timer.unref();
      }
    },
  };
}

// createGateScreens({ electron, browser, marks, control, request, headless })
//   control()                  the gate control (gate-control.js), or null while the bridge is not ready
//   request(method, params)    a `req` to the engine (sessions.list, session.interrupt)
function createGateScreens({ electron, browser, marks, control, request }) {
  const { WebContentsView, ipcMain } = electron;
  const overlays = new Map(); // shell id -> { view, ready, state }
  const guarded = new WeakSet(); // tab contents with the input guard
  const panels = new Set(); // shell ids whose session panel is open
  const brought = new Set(); // question ids whose tab was brought to the front
  let sessions = [];
  let timer = null;

  function guard(contents, id) {
    if (guarded.has(contents)) return;
    guarded.add(contents);
    const blocked = () => { const gate = control(); return Boolean(gate) && gate.covered(id) && !marks.busy(contents); };
    contents.on('before-input-event', (event, input) => { if (!isShortcut(input) && blocked()) event.preventDefault(); });
    contents.on('before-mouse-event', event => { if (blocked()) event.preventDefault(); });
    contents.on('did-navigate', (_event, url) => { control()?.navigated(id, url); });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => { if (isMainFrame) control()?.navigated(id, url, { document: false }); });
  }

  function overlayOf(shell) {
    let entry = overlays.get(shell.id);
    if (entry) return entry;
    const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'gate-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, transparent: true } });
    view.setBackgroundColor('#00000000');
    view.webContents.on('will-navigate', event => event.preventDefault());
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    entry = { view, state: null };
    view.webContents.on('did-finish-load', () => { if (entry.state) view.webContents.send(GATE_EVENT_CHANNEL, entry.state); });
    view.webContents.loadFile(OVERLAY_PAGE);
    overlays.set(shell.id, entry);
    shell.win.once('closed', () => { overlays.delete(shell.id); panels.delete(shell.id); if (!view.webContents.isDestroyed()) view.webContents.close(); });
    return entry;
  }

  const stateFor = shell => {
    const gate = control();
    const { activeId } = shell.tabs.list();
    return { view: gate && activeId !== null ? gate.view(activeId) : null, panelOpen: panels.has(shell.id), canAsk: Boolean(gate && gate.canAsk()) };
  };

  function sync() {
    timer = null;
    const gate = control();
    for (const shell of browser.allShells()) {
      if (shell.win.isDestroyed()) continue;
      // A question for a tab behind the others brings that tab to the front (its click would do so too); the window is not raised.
      for (const tab of shell.tabs.list().tabs) {
        const asked = gate && gate.owners.has(tab.id) ? gate.view(tab.id)?.approval?.id : null;
        if (asked && !brought.has(asked)) { brought.add(asked); shell.tabs.activate(tab.id); }
      }
      const state = stateFor(shell);
      const view = state.view;
      for (const tab of shell.tabs.list().tabs) if (gate && gate.owners.has(tab.id)) { const contents = shell.tabs.contentsFor(tab.id); if (contents) guard(contents, tab.id); }
      shell.tabs.setBannerHeight(view && view.controlled ? BANNER_HEIGHT : 0);
      shell.tabs.setRightInset(state.panelOpen ? PANEL_WIDTH : 0);
      const needed = Boolean(view && view.controlled && (view.covered || view.approval || view.crossing));
      if (needed) {
        const entry = overlayOf(shell);
        entry.state = state;
        if (!entry.view.webContents.isDestroyed()) entry.view.webContents.send(GATE_EVENT_CHANNEL, state);
        shell.tabs.setOverlayView(entry.view);
      } else {
        shell.tabs.setOverlayView(null);
      }
      if (!shell.win.webContents.isDestroyed()) shell.win.webContents.send(GATE_EVENT_CHANNEL, state);
    }
  }
  // Many changes come together (a step, a state, a tab event): one pass after them.
  function refresh() {
    if (!timer) timer = setTimeout(sync, 20);
  }

  // The window a request comes from: its UI page, or its overlay.
  function shellOf(event) {
    if (event.senderFrame !== event.sender.mainFrame) return null;
    const own = browser.shellOf(event);
    if (own) return own;
    return browser.allShells().find(shell => overlays.get(shell.id)?.view.webContents === event.sender) || null;
  }

  async function loadSessions() {
    const answer = await request('sessions.list', {});
    sessions = (Array.isArray(answer.sessions) ? answer.sessions : []).slice(0, 50).filter(item => item && typeof item.key === 'string');
    return sessions.map(item => ({ key: item.key, name: String(item.name || ''), task_title: String(item.task_title || ''), agent: item.agent || null, state: String(item.state || 'idle') }));
  }

  async function action(shell, name, args = {}) {
    const gate = control();
    if (name === 'panel') { if (args.open) panels.add(shell.id); else panels.delete(shell.id); refresh(); return { ok: true }; }
    if (!gate) return { ok: false, message: 'Not connected to T-Agent' };
    if (name === 'sessions') return { ok: true, sessions: await loadSessions() };
    const id = Number.isInteger(args.tabId) && shell.tabs.has(args.tabId) ? args.tabId : null;
    if (name === 'answer') { gate.answer(String(args.id || ''), String(args.answer || ''), 'panel'); return { ok: true }; }
    if (name === 'show') { if (Number.isInteger(args.tabId)) { const found = browser.allShells().find(each => each.tabs.has(args.tabId)); if (found && gate.owners.has(args.tabId)) { found.tabs.activate(args.tabId); found.win.show(); } } return { ok: true }; }
    if (id === null) return { ok: false, message: 'There is no such tab' };
    if (name === 'pause') gate.pause(id);
    else if (name === 'takeOver') gate.takeOver(id);
    else if (name === 'resume') gate.resume(id);
    else if (name === 'takeBack') gate.takeBack(id);
    else if (name === 'crossing') await gate.answerCrossing(id, String(args.answer || ''), 'panel');
    else if (name === 'mode') gate.gate.setMode(id, args.mode);
    else if (name === 'interrupt') await request('session.interrupt', { session_key: gate.owners.get(id) });
    else if (name === 'handOver') {
      let session = sessions.find(item => item.key === args.key);
      if (!session) { await loadSessions(); session = sessions.find(item => item.key === args.key); }
      if (!session) return { ok: false, message: 'Unknown session' };
      gate.handOver(id, session, args.mode === 'free' ? 'free' : 'ask');
    } else return { ok: false, message: 'Unknown action' };
    refresh();
    return { ok: true };
  }

  ipcMain.handle(GATE_CHANNELS.state, event => {
    const shell = shellOf(event);
    if (!shell) throw new Error('Not allowed');
    return stateFor(shell);
  });
  ipcMain.handle(GATE_CHANNELS.action, async (event, name, args) => {
    const shell = shellOf(event);
    if (!shell) throw new Error('Not allowed');
    try { return await action(shell, String(name), args && typeof args === 'object' ? args : {}); } catch (error) {
      return { ok: false, message: String(error?.message || 'This did not work').replace(/^[A-Z_]+: /, '').slice(0, 200) };
    }
  });

  return { refresh };
}

module.exports = { createGateScreens, createInputMarks, isShortcut, BANNER_HEIGHT, PANEL_WIDTH };
