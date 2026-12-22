'use strict';
// Item 2.3: what the bridge keeps for each tab a session opened: the console lines (CDP Runtime), the requests in flight for `wait --idle`
// (CDP Network) and the open JavaScript dialog. createCdpHost() gives the methods of the tab host that cdp-page.js and cdp-input.js use.
// "Built: CDP methods (item 2.3)" in docs/design/browser-app-engine-connection.md.
const cdp = require('./cdp-session');

const CONSOLE_KEEP = 1000;
const TRAFFIC_KEEP = 500;

function consoleEntry(method, p, at) {
  const thrown = method === 'Runtime.exceptionThrown';
  const details = p.exceptionDetails || {};
  const text = thrown
    ? (details.exception && details.exception.description) || details.text || 'Uncaught exception'
    : (p.args || []).map(a => (a.value === undefined ? a.description : typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value))).join(' ');
  return { at, level: thrown ? 'error' : p.type || 'log', text: String(text) };
}

// createCdpTabs({ showNative }): showNative false keeps the dialog box of Electron away (headless runs).
function createCdpTabs({ showNative = true, now = Date.now } = {}) {
  const states = new WeakMap(); // contents -> { console, traffic, since, dialog, listening }

  const addLine = (state, line) => { state.console.push(line); if (state.console.length > CONSOLE_KEEP) state.console.shift(); };

  function onMessage(state, method, p) {
    if (state.muted) return; // item 2.5: nothing is kept while a site question is open
    if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') { addLine(state, consoleEntry(method, p, now())); return; }
    if (method === 'Network.requestWillBeSent') state.traffic.set(p.requestId, { url: p.request.url, type: p.type, start: now() });
    else if (method === 'Network.webSocketCreated') state.traffic.set(p.requestId, { url: p.url, type: 'WebSocket', start: now() });
    else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') { const entry = state.traffic.get(p.requestId); if (entry) entry.end = now(); return; }
    else return;
    if (state.traffic.size > TRAFFIC_KEEP) state.traffic.delete(state.traffic.keys().next().value);
  }

  // Electron shows alert and confirm with its own box, from the listeners it puts on the tab for its '-run-dialog' event. They are wrapped, not
  // replaced: the person still sees the box, and the agent can answer it too (the box is closed through '-cancel-dialogs').
  function holdDialogs(contents, state) {
    const originals = contents.listeners('-run-dialog');
    if (!originals.length) return;
    contents.removeAllListeners('-run-dialog');
    contents.on('-run-dialog', (info, callback) => {
      // prompt() is not supported by Electron: its own listener answers it at once.
      if (info.dialogType === 'prompt') { for (const each of originals) each.call(contents, info, callback); return; }
      const dialog = { type: info.dialogType, message: String(info.messageText || ''), url: (info.frame && info.frame.url) || contents.getURL() };
      let done = false;
      dialog.finish = (accept, text = '') => {
        if (done) return;
        done = true;
        if (state.dialog === dialog) state.dialog = null;
        addLine(state, { at: now(), level: 'dialog', text: `dialog: ${dialog.type} ${dialog.message.slice(0, 500)} (${accept ? 'accepted' : 'dismissed'})` });
        callback(accept, text);
      };
      state.dialog = dialog;
      if (showNative) for (const each of originals) each.call(contents, info, dialog.finish);
    });
    contents.on('-cancel-dialogs', () => { state.dialog = null; });
  }

  function stateOf(contents) {
    let state = states.get(contents);
    if (!state) {
      state = { console: [], traffic: new Map(), since: now(), dialog: null, listening: false };
      states.set(contents, state);
      holdDialogs(contents, state);
    }
    return state;
  }

  // Attaches, and collects the console from now on (Chrome replays the lines of the current document). Safe to call before every use.
  async function watch(contents) {
    const state = stateOf(contents);
    cdp.attach(contents);
    if (!state.listening) {
      state.listening = true;
      contents.debugger.on('message', (_event, method, params) => onMessage(state, method, params));
      contents.debugger.on('detach', () => { state.console.length = 0; state.traffic.clear(); });
    }
    await cdp.enable(contents, 'Runtime');
  }

  return {
    watch,
    console: contents => stateOf(contents).console.slice(),
    async traffic(contents) {
      const state = stateOf(contents);
      await watch(contents);
      if (!state.traffic.size) state.since = now();
      await cdp.enable(contents, 'Network');
      return { traffic: state.traffic, startedAt: state.since };
    },
    dialog: contents => stateOf(contents).dialog,
    mute: (contents, on) => { stateOf(contents).muted = on; },
    answerDialog(contents, accept, text) {
      const dialog = stateOf(contents).dialog;
      if (!dialog) return null;
      contents.emit('-cancel-dialogs'); // closes the box on screen
      dialog.finish(accept, text);
      return dialog;
    },
    detach: contents => cdp.detach(contents),
  };
}

// The part of the tab host (bridge-host.js) that needs CDP. need(id) is the tab's webContents; show(id) brings the tab to the front, which
// input and pictures still need: a page that is not shown answers neither mouse events nor pictures reliably.
function createCdpHost({ need, show, showNative = true }) {
  const tabs = createCdpTabs({ showNative });
  return {
    show,
    watch: id => tabs.watch(need(id)),
    detach: id => tabs.detach(need(id)),
    mute: (id, on) => { try { tabs.mute(need(id), on); } catch { /* the tab is gone */ } },
    send: (id, method, params, options) => cdp.send(need(id), method, params, options),
    zoomOf: id => need(id).getZoomFactor(),
    consoleOf: async id => { const contents = need(id); await tabs.watch(contents); return tabs.console(contents); },
    trafficOf: id => tabs.traffic(need(id)),
    dialogOf: id => tabs.dialog(need(id)),
    answerDialog: (id, accept, text) => tabs.answerDialog(need(id), accept, text),
  };
}

module.exports = { createCdpTabs, createCdpHost, consoleEntry, CONSOLE_KEEP };
