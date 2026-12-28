// The sessions the browser extension's side panel can pick ("Wire: sessions and requests" in docs/design/browser-permissions.md). A session is one
// agent terminal (a task id and a terminal id) of this engine. This file answers two requests of the extension (services/browser-bridge.js
// `onRequest`) and gives the bridge the labels it puts on a command:
//  - sessions.list: every live Claude terminal of this engine, idle ones too, with `last_browser_at` (the last tcli browser command
//    of that session on the asking browser), newest use first, then running ones, then by task title; at most 50, `total` is the full count;
//  - session.interrupt { session_key }: one Esc to that terminal's shell, for a session this browser knows (the extension sends it from the stopped
//    state); SESSION_NOT_FOUND when the terminal is gone or the key is not of this engine;
//  - describeSession({ task_id, terminal_id }): { name, task_title, agent } of a live terminal, or null.
// The terminal module (routes/terminal.js) is read lazily and can be replaced, so the tests need no real terminals.
const { BridgeError } = require('./browser-bridge');

const LIST_LIMIT = 50;
const STATE_ORDER = { running: 0, waiting: 1, done: 2, idle: 3 };

function createBrowserSessions({ bridge = null, terminal = () => require('../routes/terminal'), remote = () => require('./browser-remote-client').getBrowserRemoteClient() } = {}) {
  const live = () => { try { return terminal().liveAgentSessions() || []; } catch { return []; } };

  function describeSession(context) {
    if (!context) return null;
    const found = live().find(item => item.task_id === String(context.task_id) && item.terminal_id === String(context.terminal_id));
    return found ? { name: found.title, task_title: found.task_title, agent: found.agent } : null;
  }

  function list(browserId) {
    const info = bridge.engineInfo();
    const times = bridge.sessionTimes(browserId);
    const rows = [];
    for (const item of live()) {
      const key = bridge.sessionKey(item);
      if (!key) continue;
      rows.push({
        key, task_id: item.task_id, terminal_id: item.terminal_id, task_title: item.task_title, name: item.title, agent: item.agent, engine: info.name,
        state: STATE_ORDER[item.state] === undefined ? 'idle' : item.state, last_browser_at: times.has(key) ? times.get(key) : null,
      });
    }
    rows.sort((a, b) => {
      if ((a.last_browser_at === null) !== (b.last_browser_at === null)) return a.last_browser_at === null ? 1 : -1;
      if (a.last_browser_at !== b.last_browser_at) return b.last_browser_at - a.last_browser_at;
      if (a.state !== b.state) return STATE_ORDER[a.state] - STATE_ORDER[b.state];
      return a.task_title.localeCompare(b.task_title) || a.name.localeCompare(b.name);
    });
    return { engine: { instance_id: info.instance_id, name: info.name }, sessions: rows.slice(0, LIST_LIMIT), total: rows.length };
  }

  function interrupt(params, browserId) {
    const notFound = () => new BridgeError('SESSION_NOT_FOUND', 'The session is gone; nothing to interrupt', 404);
    const key = params && typeof params.session_key === 'string' ? params.session_key : '';
    const [instance, taskId, terminalId, ...extra] = key.split('|');
    const info = bridge.engineInfo();
    // A session of a linked computer: its own computer presses Escape (routes/browser-remote.js /interrupt).
    if (info && !extra.length && instance !== info.instance_id && typeof bridge.remoteSession === 'function') {
      const other = bridge.remoteSession(key);
      if (other && bridge.knowsSession(browserId, key)) {
        return remote().interrupt(other.instance_id, other.task_id, other.terminal_id).catch(() => { throw notFound(); });
      }
    }
    if (!info || extra.length || instance !== info.instance_id || !taskId || !terminalId) throw notFound();
    if (bridge.sessionKey({ task_id: taskId, terminal_id: terminalId }) !== key || !bridge.knowsSession(browserId, key)) throw notFound();
    if (!live().some(item => item.task_id === taskId && item.terminal_id === terminalId)) throw notFound();
    if (!terminal().interruptTerminal(Number(taskId), terminalId)) throw notFound();
    return { interrupted: true };
  }

  function register(target = bridge) {
    target.onRequest('sessions.list', (params, { browserId }) => list(browserId));
    target.onRequest('session.interrupt', (params, { browserId }) => interrupt(params, browserId));
  }

  return { list, interrupt, describeSession, register };
}

let shared = null;
const sharedSessions = bridge => {
  if (!shared || (bridge && shared.bridge !== bridge)) shared = { bridge, sessions: createBrowserSessions({ bridge }) };
  return shared.sessions;
};

// services/browser-bridge.js getBrowserBridge(): the shared bridge answers the two requests.
function register(bridge) { sharedSessions(bridge).register(bridge); }
function describeSession(context) { return (shared ? shared.sessions : createBrowserSessions()).describeSession(context); }

module.exports = { createBrowserSessions, register, describeSession, LIST_LIMIT };
