// The risky-action questions of the worker with mocked Chrome APIs ("Holding a command" in docs/design/browser-permissions.md, extension
// 1.2.0): the inspection of the target, the classifier, the held command with its paused timer, the panel and server answers, the guard of
// pageAction, the two extra checks of the debugger path, Stop, Take back and every other way a question ends, the rules of a session and
// the two modes. The server is a fake socket whose welcome lists `session.bind`, `ext.req` and `approval`; without `approval` the worker
// asks nothing. The page is faked: `inspectTarget` answers from the table `SEEN`, `classify` runs for real on it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const tick = () => new Promise(r => setImmediate(r));
const delay = ms => new Promise(r => setTimeout(r, ms));
function signal() {
  const listeners = [];
  return { addListener: f => listeners.push(f), fire: (...args) => listeners.forEach(f => f(...args)), listeners };
}
function wrSignal() {
  const listeners = [];
  return { addListener: f => listeners.push(f), removeListener: f => listeners.includes(f) && listeners.splice(listeners.indexOf(f), 1), fire: (...args) => [...listeners].forEach(f => f(...args)), listeners };
}

const A = { key: 'eng|21|term-a', task_id: '21', terminal_id: 'term-a', name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude', engine: 'T01' };
const B = { key: 'eng|22|term-b', task_id: '22', terminal_id: 'term-b', name: 'build-1', task_title: 'Write the report', agent: 'claude', engine: 'T01' };
const LIST = [A, B].map(s => ({ ...s, state: 'running', last_browser_at: null }));
const EXT = 'chrome-extension://fixture-extension/';
const SITE = 'https://acme.example';

// The descriptions `inspectTarget` gives in the page (risk-page.js); classify() judges them for real.
const CONTROL = { found: true, ref: null, tag: 'button', role: 'button', type: 'button', name: null, text: null, value: null, title: null, href: null, download_attr: false, link_plain: false, is_submit: false, button_like: true, editable: false, secret: false, is_file_input: false, frame: null, form: null, field_search: false, search_text: '', context: '', place: 'middle centre', rect: { x: 10, y: 20, w: 120, h: 32 }, fp: 'button|button|button|go|||' };
const button = (ref, name, extra = {}) => ({ ...CONTROL, ref, type: 'submit', name, text: name, is_submit: true, fp: `button|button|submit|${name.toLowerCase()}||${SITE}/invoices|post`, form: { name: 'New invoice', method: 'post', action: `${SITE}/invoices`, has_password: false, has_file: false, structural_search: false }, search_text: 'new invoice', ...extra });
const field = (ref, name, extra = {}) => ({ ...CONTROL, ref, tag: 'input', role: 'textbox', type: 'text', name, text: null, button_like: false, fp: `input|textbox|text|${name.toLowerCase()}|||`, ...extra });
const SEEN = {
  '#send': button('send', 'Send invoice'),
  '#export': button('export', 'Export report', { type: 'button', is_submit: false, fp: 'button|button|button|export report|||', form: null, search_text: '' }),
  '#password': field('password', 'Password', { type: 'password', secret: true, fp: 'input|textbox|password|password|||' }),
  '#file': field('file', 'Attach files', { type: 'file', is_file_input: true, fp: 'input|textbox|file|attach files|||' }),
  message: { ...CONTROL, ref: 'message', tag: 'textarea', role: 'textbox', button_like: false, name: 'Message', text: '', fp: 'textarea|textbox||||' }
};
const seenFor = (method, p) => {
  if (method === 'input.fill') {
    const fields = Array.isArray(p?.fields) ? p.fields : [];
    return { found: true, fields: fields.length, secret: fields.some(f => f?.target?.ref === 'password' || f?.target?.selector === '#password') };
  }
  // A key press, type --focused and a paste without a target are judged on the element that has the focus.
  if (method === 'input.press' || (method === 'input.type' && p?.focused === true) || (method === 'input.paste' && !p?.target)) return SEEN.message;
  const target = method === 'input.drag' ? p?.to : p?.target;
  const key = target?.ref || target?.selector;
  if (key && SEEN[key]) return SEEN[key];
  // An x,y target has no ref of its own: the element at that point is the safe button, for the guard of the point checks.
  if (target && Number.isFinite(target.x)) return SEEN['#export'];
  return { found: false };
};

test('a risky action holds its command until the person answers', { timeout: 120000 }, async t => {
  const session = {};
  const local = { token: 'tab_fixture', server_url: 'http://127.0.0.1:3000', name: 'Fixture' };
  const page = (id, url, extra = {}) => ({ id, windowId: 1, url, title: `T${id}`, groupId: -1, active: false, status: 'complete', ...extra });
  const tabs = new Map([
    [11, page(11, `${SITE}/reports`, { active: true })],
    [12, page(12, `${SITE}/other`)],
    [13, page(13, 'https://news.example/')]
  ]);
  const windows = new Map([[1, { id: 1, type: 'normal', focused: true }]]);
  let nextTab = 200, nextWindow = 300, diskVersion = null, overlayHit = false, viewportRefusal = false, nextDialog = null, reloads = 0;
  const scripts = [], inspections = [], updates = [], paints = [], commands = [], scrolls = [], log = [];
  const onEvent = signal(), onDetach = signal(), onUpdated = signal(), onRemoved = signal(), onReplaced = signal(), onCommitted = signal(), onDelete = signal(), onCommand = signal(), onConnect = signal();
  global.fetch = async () => ({ json: async () => ({ version: diskVersion }) });
  global.chrome = {
    storage: {
      session: { get: async () => session, set: async v => Object.assign(session, JSON.parse(JSON.stringify(v))) },
      local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in local).map(k => [k, local[k]])), set: async v => Object.assign(local, v), remove: async k => delete local[k] },
      onChanged: signal()
    },
    runtime: { id: 'fixture-extension', getManifest: () => require('../manifest.json'), getURL: p => `${EXT}${p}`, reload: () => { reloads++; }, onMessage: signal(), onConnect },
    management: { getSelf: async () => ({ installType: 'development' }) },
    alarms: { create: () => {}, onAlarm: signal() },
    action: { setBadgeText: async p => { chrome.action.badges.push({ tab: p.tabId, text: p.text }); }, setBadgeBackgroundColor: async () => {}, badges: [] },
    commands: { onCommand, getAll: async () => [{ name: 'stop-session', shortcut: 'Alt+Shift+S' }] },
    sidePanel: { setPanelBehavior: async () => {}, open: async p => { chrome.sidePanel.opened.push(p); }, opened: [] },
    windows: {
      get: async id => windows.get(id), update: async () => {},
      create: async p => { const id = nextWindow++; windows.set(id, { id, type: 'normal', focused: false }); const tab = page(nextTab++, p.url, { windowId: id }); tabs.set(tab.id, tab); return { id, type: 'normal', tabs: [tab] }; }
    },
    webNavigation: { onCreatedNavigationTarget: signal(), onCommitted },
    webRequest: { onBeforeRequest: wrSignal(), onCompleted: wrSignal(), onErrorOccurred: wrSignal() },
    tabs: {
      onCreated: signal(), onRemoved, onUpdated, onActivated: signal(), onDetached: signal(), onReplaced,
      query: async p => [...tabs.values()].filter(x => (!p.active || x.active) && (!p.lastFocusedWindow || windows.get(x.windowId)?.focused) && (p.groupId === undefined || x.groupId === p.groupId) && (p.windowId === undefined || x.windowId === p.windowId)),
      get: async id => { if (!tabs.has(id)) throw Error('missing'); return { ...tabs.get(id) }; },
      create: async p => { const x = page(nextTab++, p.url || 'about:blank', { active: false, windowId: p.windowId ?? 1 }); tabs.set(x.id, x); return x; },
      update: async (id, p) => { updates.push({ id, ...p }); Object.assign(tabs.get(id), p); return tabs.get(id); },
      group: async p => { for (const id of p.tabIds) tabs.get(id).groupId = 900; return 900; }, ungroup: async id => { tabs.get(id).groupId = -1; },
      remove: async id => { const x = tabs.get(id); tabs.delete(id); onRemoved.fire(id, { windowId: x?.windowId }); }
    },
    tabGroups: { get: async id => ({ id, title: 'T-Agent' }), query: async () => [], update: async () => {}, onUpdated: signal() },
    scripting: {
      executeScript: async p => {
        const name = p.func?.name;
        if (name === 'inspectTarget') {
          inspections.push({ tab: p.target.tabId, method: p.args[0], params: p.args[1] });
          return [{ result: seenFor(p.args[0], p.args[1]) }];
        }
        if (name === 'paintOverlay') {
          const state = p.args[0];
          paints.push({ tab: p.target.tabId, ...state });
          log.push({ kind: 'paint', tab: p.target.tabId, state });
          return [{ result: undefined }];
        }
        if (name === 'pageAction') {
          const [method, q] = p.args;
          const entry = { tab: p.target.tabId, method, guard: q?.__guard || null, params: q };
          scripts.push(entry);
          log.push({ kind: 'script', ...entry });
          if (method === 'viewport' && viewportRefusal) return [{ result: { ok: false, error: 'ELEMENT_NOT_INTERACTABLE: Another element covers the target' } }];
          const clicked = { ref: q?.__guard?.ref || 'e1', tag: 'button', name: q?.__guard?.ref === 'send' ? 'Send invoice' : 'Export report' };
          const result = method === 'viewport' ? { width: 800, height: 600, device_scale_factor: 2 }
            : method === 'input.click' ? { clicked }
              : method === 'input.press' || method === 'input.type' ? {}
                : { ref: 'e1', tag: 'button', name: 'Go', rect: { x: 0, y: 0, w: 10, h: 10 }, title: 'T', url: 'x', elements: [] };
          return [{ result: { ok: true, result } }];
        }
        if (p.world === 'MAIN') {
          // page.eval (4 args: expression, wait, guard, test) and page.fetch (3: p, guard, test).
          if (p.args?.length === 4) return [{ result: { ok: true, value: 2, type: 'number' } }];
          return [{ result: { ok: true, value: { status: 200, headers: {}, body: 'ok' } } }];
        }
        if (name === 'func' && p.args?.length === 2) return [{ result: overlayHit }];
        if (name === 'func' && p.args?.length === 1 && /scrollIntoView/.test(String(p.func))) {
          scrolls.push({ tab: p.target.tabId, ref: p.args[0] });
          log.push({ kind: 'scroll', tab: p.target.tabId, ref: p.args[0] });
          return [{ result: undefined }];
        }
        return [{ result: undefined }];
      }
    },
    debugger: {
      onEvent, onDetach,
      attach: async () => {}, detach: async () => {},
      sendCommand: async (source, method, q) => {
        commands.push({ tab: source.tabId, method, q });
        log.push({ kind: 'cdp', tab: source.tabId, method, q });
        if (method === 'Page.enable' && nextDialog) {
          const type = nextDialog;
          setTimeout(() => onEvent.fire({ tabId: source.tabId }, 'Page.javascriptDialogOpening', { type, message: 'Delete this invoice?' }), 20);
        }
        if (method === 'Runtime.evaluate') return { result: { objectId: 'obj1' } };
        return {};
      }
    }
  };
  class Socket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.messages = [];
      Socket.latest = this;
    }
    send(s) {
      const m = JSON.parse(s);
      this.messages.push(m);
      if (m.type === 'req' && Socket.answer) setImmediate(() => Socket.answer(m, this));
    }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen(); }
    async message(m) { await this.onmessage({ data: JSON.stringify(m) }); }
  }
  // The server's answers: the session list the panel hands a tab to, and nothing else in these tests.
  Socket.answer = (m, ws) => void ws.message({ type: 'res', id: m.id, ok: true, result: m.method === 'sessions.list' ? { engine: { instance_id: 'eng', name: 'T01' }, sessions: LIST, total: LIST.length } : {} });
  const previousSocket = global.WebSocket;
  global.WebSocket = Socket;
  const realInterval = global.setInterval;
  global.setInterval = (fn, ms) => realInterval(fn, ms).unref();
  t.after(() => { global.setInterval = realInterval; global.WebSocket = previousSocket; delete global.chrome; delete global.fetch; });
  const background = await import('../background.js');
  const { refusalOf, reloadRequest } = background;
  const { captures } = await import('../capture.js');
  for (let i = 0; i < 40 && !Socket.latest; i++) await tick();
  let socket = Socket.latest;
  socket.open();
  const settle = async () => { for (let i = 0; i < 30; i++) await tick(); };
  const events = name => socket.messages.filter(m => m.type === 'event' && m.event === name).map(m => m.data);
  const welcome = extra => socket.message({ type: 'welcome', protocol: 1, server_name: 'T01', browser_id: 'br_1', ...extra });
  const NEW = { features: ['session.bind', 'ext.req', 'approval'], engine: { instance_id: 'eng', name: 'T01' }, own_origins: ['http://127.0.0.1:3000'] };
  let sequence = 0;
  // A command as the bridge sends it: its session is on the message, never in its params. A held command's message runs until it is answered.
  const start = (method, params = {}, who = null, extra = {}) => {
    const id = `c${++sequence}`;
    const done = socket.message({ type: 'cmd', id, method, params, timeout_ms: extra.timeout_ms ?? 5000, ...(extra.rules !== undefined ? { rules: extra.rules } : {}), ...(who ? { session: who } : {}) });
    done.catch(() => {});
    return { id, done };
  };
  const waitResult = async (id, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const r = socket.messages.find(m => m.type === 'result' && m.id === id);
      if (r) return r;
      await delay(2);
    }
    throw new Error(`no result for ${id}`);
  };
  const cmd = async (method, params = {}, who = null, extra = {}) => waitResult(start(method, params, who, extra).id);
  const waitFor = async (fn, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const v = fn();
      if (v) return v;
      await delay(2);
    }
    throw new Error('not seen in time');
  };
  const send = (m, sender = { id: 'fixture-extension', url: `${EXT}sidepanel.html` }) => new Promise(resolve => chrome.runtime.onMessage.listeners[0](m, sender, resolve));
  const code = r => r.error?.code;
  // refusalOf answers the error the block of run() throws; the test throws it to read the message.
  const throwsRefusal = (answer, step, re) => assert.throws(() => { throw refusalOf(answer, step); }, re);
  // An approval.requested event no earlier answer has seen (the same tab can ask twice).
  const newRequest = async (match) => {
    const seen = new Set(events('approval.requested').map(e => e.id));
    return waitFor(() => events('approval.requested').find(e => !seen.has(e.id) && match(e)));
  };
  const requested = id => events('approval.requested').find(e => e.cmd_id === id);
  const held = id => waitFor(() => events('cmd.held').find(e => e.id === id));
  const ask = async (method, params, who = A, extra = {}) => {
    const c = start(method, params, who, extra);
    await held(c.id);
    return { ...c, approval: requested(c.id) };
  };
  const answer = (approvalId, value) => send({ type: 'panel.answer', approval_id: approvalId, answer: value });
  // The state the panel gets now: a new panel connects, says hello, and gets it at once.
  const connectPanel = (window_id = 1) => {
    const port = { name: 'tagent-panel', sender: { id: 'fixture-extension', url: `${EXT}sidepanel.html` }, states: [], messages: [], onMessage: signal(), onDisconnect: signal(), postMessage(m) { this.states.push(m.state); }, disconnect() { this.closed = true; } };
    onConnect.fire(port);
    port.onMessage.listeners.forEach(f => f({ type: 'panel.hello', window_id }));
    return port;
  };
  const panel = async () => {
    const port = connectPanel();
    for (let i = 0; i < 100 && !(port.states.length && port.states.at(-1).sessions.status !== 'loading'); i++) await delay(5);
    port.onDisconnect.listeners.forEach(f => f());
    return port.states.at(-1);
  };
  const ensureSessions = () => send({ type: 'panel.sessions', refresh: true });
  const handover = async (id, mode) => {
    await ensureSessions();
    const r = await send({ type: 'panel.handover', tab_id: id, session_key: A.key, ...(mode ? { mode } : {}) });
    assert.deepEqual(r, { ok: true });
  };
  const pageStep = method => scripts.filter(s => s.method === method).length;

  await t.test('the hello lists approval; a welcome without it asks nothing', async () => {
    const hello = socket.messages[0];
    for (const f of ['session.bind', 'ext.req', 'approval']) assert(hello.features.includes(f), f);
    await ensureSessions();
    await welcome({ features: ['session.bind', 'ext.req'], engine: NEW.engine });
    await settle();
    const r = await send({ type: 'panel.handover', tab_id: 11, session_key: A.key });
    assert.deepEqual(r, { ok: true });
    const before = inspections.length;
    const click = await cmd('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    assert.equal(click.ok, true);
    assert.equal(inspections.length, before, 'no inspection without approval');
    assert.equal(events('cmd.held').length, 0, 'no held command without approval');
    assert.equal(events('approval.requested').length, 0);
  });

  await t.test('a handed tab in mode ask: a safe click passes with the guard; the target is bound', async () => {
    await welcome(NEW);
    await settle();
    await handover(11);
    const mark = scripts.length;
    const click = await cmd('input.click', { tab_id: 11, target: { selector: '#export' } }, A);
    assert.equal(click.ok, true);
    assert.equal(events('approval.requested').length, 0, 'a safe click is not asked about');
    const call = scripts.slice(mark).filter(s => s.method === 'input.click').at(-1);
    assert.deepEqual(call.guard.keys, [SITE]);
    assert.equal(call.guard.ref, 'export');
    assert.equal(typeof call.guard.fp, 'string');
    assert.equal(call.guard.asked, false);
    assert.deepEqual(call.params.target, { ref: 'export' }, 'a selector target became the inspected ref');
    // An x,y target stays where it was; the guard merely names the element that was inspected.
    const mark2 = scripts.length;
    assert.equal((await cmd('input.click', { tab_id: 11, target: { x: 400, y: 300 } }, A)).ok, true);
    const call2 = scripts.slice(mark2).filter(s => s.method === 'input.click').at(-1);
    assert.deepEqual(call2.params.target, { x: 400, y: 300 });
    assert.equal(call2.guard.ref, 'export');
  });

  await t.test('a Send invoice click is held; after 2 x its timeout it is still open; the panel allows it once', async () => {
    const mark = pageStep('input.click');
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { timeout_ms: 300 });
    assert.equal(q.approval.kind, 'action');
    assert.equal(q.approval.risk, 'send');
    assert.deepEqual(q.approval.action, { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' });
    assert.deepEqual(q.approval.site, { key: SITE, label: 'acme.example' });
    assert.equal(q.approval.url, `${SITE}/reports`);
    assert.deepEqual(q.approval.answers, ['deny', 'allow_once', 'allow_always']);
    // approval.requested comes first, then cmd.held with the brief.
    const askedAt = socket.messages.findIndex(m => m.type === 'event' && m.event === 'approval.requested' && m.data.id === q.approval.id);
    const heldAt = socket.messages.findIndex(m => m.type === 'event' && m.event === 'cmd.held' && m.data.id === q.id);
    assert(askedAt >= 0 && heldAt > askedAt, 'approval.requested before cmd.held');
    const heldEvent = events('cmd.held').find(e => e.id === q.id);
    assert.deepEqual(heldEvent.brief, { verb: 'click', name: 'Send invoice', n: null, http_method: null, site: 'acme.example' });
    assert.equal(heldEvent.approval_id, q.approval.id);
    assert.equal(pageStep('input.click'), mark, 'the click has not reached the page');
    // The panel draws the tab as waiting, with the question and its fields.
    const state = await panel();
    assert.equal(state.tab.tab_id, 11);
    assert.equal(state.tab.state, 'waiting');
    assert.equal(state.tabs.find(x => x.tab_id === 11).state, 'waiting');
    assert.equal(state.tab.approval.id, q.approval.id);
    assert.equal(state.tab.approval.target.name, 'Send invoice');
    assert.equal(state.tab.approval.url, `${SITE}/reports`);
    assert.deepEqual(state.tab.approval.ring, { ref: 'send', rect: { x: 10, y: 20, w: 120, h: 32 } });
    // The command's own timer was paused: twice its 300 ms is not a timeout.
    await delay(700);
    assert.equal(socket.messages.find(m => m.type === 'result' && m.id === q.id), undefined, 'still waiting after 2 x its timeout');
    const answered = await answer(q.approval.id, 'allow_once');
    assert.deepEqual(answered, { ok: true, won: true });
    const result = await waitResult(q.id);
    assert.equal(result.ok, true);
    assert.deepEqual(events('cmd.resumed').at(-1), { id: q.id });
    assert.equal(events('approval.resolved').at(-1).outcome, 'allowed');
    const call = scripts.filter(s => s.method === 'input.click').at(-1);
    assert.equal(call.guard.asked, true, 'the guard knows the person was asked');
    const after = await panel();
    assert.equal(after.tab.state, 'working');
    assert.equal(after.tab.approval, null);
    assert.deepEqual(after.tab.decisions[0] && { text: after.tab.decisions[0].text, result: after.tab.decisions[0].result, verb: after.tab.decisions[0].verb, name: after.tab.decisions[0].name }, { text: 'Click “Send invoice”', result: 'allowed_once', verb: 'click', name: 'Send invoice' });
  });

  await t.test('deny answers ACTION_DENIED; refusalOf has the timeout and every cancelled reason', async () => {
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    assert.deepEqual(await answer(q.approval.id, 'deny'), { ok: true, won: true });
    const denied = await waitResult(q.id);
    assert.equal(code(denied), 'ACTION_DENIED');
    assert.equal(denied.error.message, 'The person did not allow clicking “Send invoice”');
    assert.throws(() => { throw refusalOf({ outcome: 'denied' }, { key: 'input.click', args: { name: 'Send invoice' } }); }, /ACTION_DENIED: The person did not allow clicking “Send invoice”/);
    throwsRefusal({ outcome: 'expired' }, { key: 'input.click', args: { name: 'Send invoice' } }, /ACTION_TIMEOUT: No answer in 5 minutes; the click was not done\./);
    throwsRefusal({ outcome: 'expired' }, { key: 'page.eval', args: {} }, /the script was not done\./);
    throwsRefusal({ outcome: 'cancelled', reason: 'stopped' }, { key: 'input.click' }, /STOPPED_BY_USER/);
    throwsRefusal({ outcome: 'cancelled', reason: 'taken_back' }, { key: 'input.click' }, /TAB_NOT_ALLOWED: The person took this tab back/);
    throwsRefusal({ outcome: 'cancelled', reason: 'tab_closed' }, { key: 'input.click' }, /TAB_NOT_FOUND: Tab no longer exists/);
    throwsRefusal({ outcome: 'cancelled', reason: 'page_changed' }, { key: 'input.click' }, /TARGET_CHANGED: The page changed while the person was deciding; nothing was done/);
    throwsRefusal({ outcome: 'cancelled', reason: 'offline' }, { key: 'input.click' }, /INTERNAL: The connection to T-Agent closed while the person was deciding/);
    throwsRefusal({ outcome: 'expired' }, { key: 'input.fill', args: { n: 2 } }, /the fill was not done/);
    throwsRefusal({ outcome: 'expired' }, { key: 'input.check', args: { name: 'Pay' } }, /the change was not done/);
    throwsRefusal({ outcome: 'expired' }, { key: 'input.press.other' }, /the key press was not done/);
    throwsRefusal({ outcome: 'expired' }, { key: 'command' }, /the action was not done/);
  });

  await t.test('while a question is open, a read and a second click of the session are refused; tabs.list passes', async () => {
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    const read = await cmd('page.snapshot', { tab_id: 11 }, A);
    assert.equal(code(read), 'WAITING_FOR_USER');
    assert.match(read.error.message, /A question to the person is open for this tab/);
    const second = await cmd('input.click', { tab_id: 11, target: { selector: '#export' } }, A);
    assert.equal(code(second), 'WAITING_FOR_USER');
    assert.equal((await cmd('tabs.list')).ok, true, 'the tab list needs no session and passes');
    assert.equal((await answer(q.approval.id, 'deny')).ok, true);
    assert.equal(code(await waitResult(q.id)), 'ACTION_DENIED');
  });

  await t.test('Stop, Take back, a closed tab, a committed document and the socket close end the question', async () => {
    // Stop: STOPPED_BY_USER, approval.resolved cancelled / stopped.
    let q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    const stopped = await send({ type: 'panel.stop', tab_id: 11 });
    assert.equal(stopped.ok, true);
    assert.equal(code(await waitResult(q.id)), 'STOPPED_BY_USER');
    assert.equal(events('approval.resolved').at(-1).outcome, 'cancelled');
    assert.equal(events('approval.resolved').at(-1).reason, 'stopped');
    await send({ type: 'panel.resume', tab_id: 11 });
    // Take back: the tab is released and the held command answers TAB_NOT_ALLOWED.
    q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    assert.deepEqual(await send({ type: 'panel.takeback', tab_id: 11 }), { ok: true });
    assert.equal(code(await waitResult(q.id)), 'TAB_NOT_ALLOWED');
    assert.equal(events('approval.resolved').at(-1).reason, 'taken_back');
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11 }, A)), 'TAB_NOT_ALLOWED', 'the tab is no longer T-Agent\'s');
    await handover(11);
    // The tab removed: TAB_NOT_FOUND, cancelled / tab_closed.
    await handover(12);
    q = await ask('input.click', { tab_id: 12, target: { selector: '#send' } }, A);
    await chrome.tabs.remove(12);
    assert.equal(code(await waitResult(q.id)), 'TAB_NOT_FOUND');
    assert.equal(events('approval.resolved').at(-1).reason, 'tab_closed');
    tabs.set(12, page(12, `${SITE}/other`));
    // A main frame committed: TARGET_CHANGED, cancelled / page_changed.
    q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    onCommitted.fire({ tabId: 11, frameId: 0, url: tabs.get(11).url, documentId: 'd1' });
    assert.equal(code(await waitResult(q.id)), 'TARGET_CHANGED');
    assert.equal(events('approval.resolved').at(-1).reason, 'page_changed');
    // The socket closes: no event can be sent, and the question is gone from the panel state.
    q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    const resolved = events('approval.resolved').length;
    socket.readyState = 3;
    await socket.onclose({ code: 1006 });
    await settle();
    assert.equal(events('approval.resolved').length, resolved, 'nothing is sent on a closed socket');
    const state = await panel();
    assert.equal(state.tab.approval, null);
    // A new connection: the worker asks again on the next command.
    const old = socket;
    chrome.alarms.onAlarm.fire({ name: 'browser-reconnect' });
    for (let i = 0; i < 200 && Socket.latest === old; i++) await tick();
    socket = Socket.latest;
    assert.notEqual(socket, old, 'a new socket was opened');
    socket.open();
    await welcome(NEW);
    await settle();
  });

  await t.test('the server answers: an action question, an unknown id, and a site question', async () => {
    await handover(11);
    let q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A);
    await socket.message({ type: 'approval.answer', id: q.approval.id, answer: 'allow_once', by: 'page' });
    const result = await waitResult(q.id);
    assert.equal(result.ok, true);
    assert.equal(events('approval.resolved').at(-1).by, 'page');
    // An unknown id: the confirmation the server waits for, and no decision.
    const before = (await panel()).tab.decisions.length;
    await socket.message({ type: 'approval.answer', id: 'ap_unknown', answer: 'allow_once', by: 'page' });
    const unknown = events('approval.resolved').at(-1);
    assert.deepEqual([unknown.id, unknown.outcome, unknown.scope, unknown.by, unknown.reason], ['ap_unknown', 'cancelled', null, 'system', 'offline']);
    assert.equal(typeof unknown.resolved_at, 'number');
    assert.equal((await panel()).tab.decisions.length, before);
    // A site question: allow_once from the server.
    tabs.get(13).url = 'https://one.example/';
    await handover(13);
    await cmd('page.snapshot', { tab_id: 13 }, A);
    tabs.get(13).url = 'https://two.example/x';
    const firstCrossing = newRequest(e => e.kind === 'site' && e.tab_id === 13);
    onUpdated.fire(13, { url: 'https://two.example/x' }, tabs.get(13));
    const crossing = await firstCrossing;
    await socket.message({ type: 'approval.answer', id: crossing.id, answer: 'allow_once', by: 'page' });
    const resolved = events('approval.resolved').at(-1);
    assert.deepEqual([resolved.id, resolved.outcome, resolved.scope, resolved.by], [crossing.id, 'allowed', 'once', 'page']);
    await settle();
    // A site question taken back from the page: the tab is released.
    await handover(13);
    const beforeSite = events('approval.requested').length;
    tabs.get(13).url = 'https://four.example/';
    const nextCrossing = newRequest(e => e.kind === 'site' && e.tab_id === 13);
    onUpdated.fire(13, { url: 'https://four.example/' }, tabs.get(13));
    const second = await nextCrossing;
    assert(events('approval.requested').length > beforeSite);
    await socket.message({ type: 'approval.answer', id: second.id, answer: 'take_back', by: 'page' });
    await settle();
    assert.equal(code(await cmd('page.snapshot', { tab_id: 13 }, A)), 'TAB_NOT_ALLOWED');
  });

  await t.test('rules: a command rule covers the click; allow_always adds a local rule until rules.changed', async () => {
    await handover(11);
    const ruled = await cmd('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [{ site: SITE, kinds: ['send'] }] });
    assert.equal(ruled.ok, true, 'a rule of the server covers the send');
    assert.equal(requested(ruled.id), undefined);
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    assert.deepEqual(await answer(q.approval.id, 'allow_always'), { ok: true, won: true });
    assert.equal((await waitResult(q.id)).ok, true);
    const decision = (await panel()).tab.decisions[0];
    assert.equal(decision.result, 'allowed_always');
    const notAsked = start('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    assert.equal((await waitResult(notAsked.id)).ok, true, 'the local addition covers the next click');
    assert.equal(requested(notAsked.id), undefined);
    await socket.message({ type: 'rules.changed' });
    const again = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    assert.equal((await answer(again.approval.id, 'deny')).ok, true);
    assert.equal(code(await waitResult(again.id)), 'ACTION_DENIED');
  });

  await t.test('mode free: clicks and scripts pass, a secret field still asks', async () => {
    await handover(12, 'free');
    assert.equal((await cmd('input.click', { tab_id: 12, target: { selector: '#send' } }, A, { rules: [] })).ok, true);
    const script = await cmd('page.eval', { tab_id: 12, expression: '1 + 1' }, A, { rules: [] });
    assert.equal(script.ok, true);
    assert.equal(script.result.value, 2);
    const q = await ask('input.type', { tab_id: 12, target: { selector: '#password' }, text: 'fixture-password' }, A, { rules: [] });
    assert.equal(q.approval.risk, 'secret');
    assert.deepEqual(q.approval.answers, ['deny', 'allow_once'], 'no Always allow for a secret');
    assert.equal((await answer(q.approval.id, 'deny')).ok, true);
    assert.equal(code(await waitResult(q.id)), 'ACTION_DENIED');
  });

  await t.test('page.eval asks on a handed page, not on a tab the session opened; own pages ask as own_page', async () => {
    await handover(11);
    const held = await ask('page.eval', { tab_id: 11, expression: '1 + 1' }, A, { rules: [] });
    assert.equal(held.approval.risk, 'script');
    assert.deepEqual(held.approval.target.script, { text: '1 + 1', length: 5 });
    assert.deepEqual(await answer(held.approval.id, 'deny'), { ok: true, won: true });
    assert.equal(code(await waitResult(held.id)), 'ACTION_DENIED');
    // A tab the session opened: a script runs at once, a Send invoice click asks.
    const opened = await cmd('tabs.open', { url: `${SITE}/page` }, A);
    const owned = opened.result.tab.tab_id;
    const script = start('page.eval', { tab_id: owned, expression: '1 + 1' }, A);
    const scriptResult = await waitResult(script.id);
    assert.equal(scriptResult.ok, true);
    assert.equal(scriptResult.result.value, 2);
    assert.equal(requested(script.id), undefined, 'no question on the session\'s own tab');
    const click = await ask('input.click', { tab_id: owned, target: { selector: '#send' } }, A, { rules: [] });
    assert.equal((await answer(click.approval.id, 'deny')).ok, true);
    assert.equal(code(await waitResult(click.id)), 'ACTION_DENIED');
    // T-Agent's own page: a script is own_page, without Always allow.
    const own = await cmd('tabs.open', { url: 'http://127.0.0.1:3000/' }, A);
    const ownId = own.result.tab.tab_id;
    const ownPage = await ask('page.eval', { tab_id: ownId, expression: '1 + 1' }, A, { rules: [] });
    assert.equal(ownPage.approval.risk, 'own_page');
    assert.deepEqual(ownPage.approval.answers, ['deny', 'allow_once']);
    assert.equal((await answer(ownPage.approval.id, 'deny')).ok, true);
    assert.equal(code(await waitResult(ownPage.id)), 'ACTION_DENIED');
  });

  await t.test('page.fetch: a POST asks with its cleaned request; a GET passes', async () => {
    await handover(11);
    const q = await ask('page.fetch', { tab_id: 11, url: `${SITE}/api?a=1`, method: 'POST', body: '{"a":1}' }, A, { rules: [] });
    assert.equal(q.approval.risk, 'request:POST');
    assert.equal(q.approval.action.http_method, 'POST');
    assert.deepEqual(q.approval.target.request, { method: 'POST', url: `${SITE}/api?a=1`, body_bytes: 7, content_type: null, with_credentials: true });
    assert.equal((await answer(q.approval.id, 'deny')).ok, true);
    assert.equal(code(await waitResult(q.id)), 'ACTION_DENIED');
    const get = start('page.fetch', { tab_id: 11, url: `${SITE}/api` }, A);
    assert.equal((await waitResult(get.id)).ok, true);
    assert.equal(requested(get.id), undefined);
  });

  await t.test('input.upload asks with the files; page.dialog accept asks for a confirm but not for an alert', async () => {
    await handover(12);
    const upload = await ask('input.upload', {
      tab_id: 12, target: { selector: '#file' }, files: ['/tmp/a.pdf', '/tmp/b.pdf'],
      files_info: { dir: '/tmp', files: [{ name: 'a.pdf', bytes: 1024 }, { name: 'b.pdf', bytes: 2048 }] }
    }, A, { rules: [] });
    assert.equal(upload.approval.risk, 'upload');
    assert.equal(upload.approval.action.n, 2);
    assert.deepEqual(upload.approval.target.files, [{ name: 'a.pdf', bytes: 1024 }, { name: 'b.pdf', bytes: 2048 }]);
    assert.equal(upload.approval.target.dir, '/tmp');
    assert.equal((await answer(upload.approval.id, 'allow_once')).ok, true);
    assert.equal((await waitResult(upload.id)).ok, true);
    // The dialog's type is known only from the debugger: a confirm asks, an alert does not.
    nextDialog = 'confirm';
    const dialog = await ask('page.dialog', { tab_id: 12, action: 'accept' }, A, { rules: [] });
    assert.equal(dialog.approval.risk, 'dialog');
    assert.equal(dialog.approval.target.dialog.type, 'confirm');
    assert.equal((await answer(dialog.approval.id, 'allow_once')).ok, true);
    assert.equal((await waitResult(dialog.id)).ok, true);
    nextDialog = 'alert';
    const alert = start('page.dialog', { tab_id: 12, action: 'accept' }, A);
    assert.equal((await waitResult(alert.id)).ok, true);
    assert.equal(requested(alert.id), undefined, 'accepting an alert is safe');
    nextDialog = null;
  });

  await t.test('the debugger path: the point is checked before the mouse events, the focus before a key; a refusal dispatches nothing', async () => {
    await handover(11);
    assert.equal((await cmd('net.start', { tab_id: 11 }, A)).ok, true);
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    const mark = log.length;
    assert.equal((await answer(q.approval.id, 'allow_once')).ok, true);
    assert.equal((await waitResult(q.id)).ok, true);
    const entries = log.slice(mark);
    const point = entries.findIndex(e => e.kind === 'script' && e.method === 'viewport' && e.guard?.point && e.guard.ref === 'send');
    const press = entries.findIndex(e => e.kind === 'cdp' && e.method === 'Input.dispatchMouseEvent' && e.q?.type === 'mousePressed');
    assert(point >= 0, 'the guarded viewport call with the click point');
    assert(press > point, 'it comes before the mouse events');
    assert.equal(entries[point].guard.asked, true);
    // A refusal of that call dispatches nothing.
    viewportRefusal = true;
    const refused = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    const mark2 = log.length;
    assert.equal((await answer(refused.approval.id, 'allow_once')).ok, true);
    assert.equal(code(await waitResult(refused.id)), 'ELEMENT_NOT_INTERACTABLE');
    assert.equal(log.slice(mark2).filter(e => e.kind === 'cdp' && e.method === 'Input.dispatchMouseEvent').length, 0);
    viewportRefusal = false;
    // A press checks the focus in the page before the key events.
    const before = log.length;
    assert.equal((await cmd('input.press', { tab_id: 11, key: 'a' }, A)).ok, true);
    const keys = log.slice(before);
    const focus = keys.findIndex(e => e.kind === 'script' && e.method === 'viewport' && e.guard?.focus === true);
    const keyDown = keys.findIndex(e => e.kind === 'cdp' && e.method === 'Input.dispatchKeyEvent' && e.q?.type === 'keyDown');
    assert(focus >= 0 && keyDown > focus);
    // type --focused --keys: judged and bound on the focus, the page focuses nothing, the keys are real key events, one per character.
    const beforeKeys = log.length;
    assert.equal((await cmd('input.type', { tab_id: 11, focused: true, keys: true, text: 'Hi' }, A)).ok, true);
    const typed = log.slice(beforeKeys);
    assert(inspections.some(i => i.method === 'input.type' && i.params.focused === true), 'the focused element was inspected');
    assert(typed.some(e => e.kind === 'script' && e.method === 'resolve' && e.params.focused === true && e.params.focus === false && e.guard?.focus === true), 'looked up, not focused, bound to the focus');
    assert.deepEqual(typed.filter(e => e.kind === 'cdp' && e.method === 'Input.dispatchKeyEvent' && e.q.type === 'keyDown').map(e => e.q.text), ['H', 'i']);
    assert.equal(typed.some(e => e.kind === 'cdp' && e.method === 'Input.insertText'), false, 'no text inserted at once');
    // A line break typed key by key is Enter in a message box: it asks, as a press of Enter does.
    const lines = await ask('input.type', { tab_id: 11, focused: true, keys: true, text: 'a\nb' }, A, { rules: [] });
    assert.equal(lines.approval.risk, 'send');
    assert.deepEqual(await answer(lines.approval.id, 'deny'), { ok: true, won: true });
    assert.equal(code(await waitResult(lines.id)), 'ACTION_DENIED');
    // A paste asks only for a secret field; it is bound to the field (or, without a target, to the focus).
    const secretPaste = await ask('input.paste', { tab_id: 11, target: { selector: '#password' }, text: 'x' }, A, { rules: [] });
    assert.equal(secretPaste.approval.risk, 'secret');
    assert.equal(secretPaste.approval.action.verb, 'type');
    assert.equal((await answer(secretPaste.approval.id, 'allow_once')).ok, true);
    assert.equal((await waitResult(secretPaste.id)).ok, true);
    assert(scripts.some(e => e.method === 'input.paste' && e.guard?.ref === 'password'), 'the paste was guarded by the field');
    const beforePaste = scripts.length;
    assert.equal((await cmd('input.paste', { tab_id: 11, text: 'x' }, A)).ok, true);
    assert(scripts.slice(beforePaste).some(e => e.method === 'input.paste' && e.guard?.focus === true && e.guard?.ref === 'message'), 'without a target the paste is bound to the focus');
    assert.equal(code(await cmd('input.paste', { tab_id: 11 }, A)), 'BAD_PARAMS');
    await cmd('net.stop', { tab_id: 11 }, A);
  });

  await t.test('panel.reveal shows the tab, scrolls the ringed node and paints the ring', async () => {
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    tabs.get(11).active = false;
    const before = updates.length;
    const revealed = await send({ type: 'panel.reveal', approval_id: q.approval.id });
    assert.deepEqual(revealed, { ok: true });
    assert(updates.slice(before).some(u => u.id === 11 && u.active === true), 'the tab is activated');
    assert(scrolls.some(s => s.tab === 11 && s.ref === 'send'), 'the node is scrolled into view');
    const paint = paints.filter(p => p.tab === 11 && p.mode === 'wait').at(-1);
    assert.deepEqual(paint.ring, { ref: 'send', rect: { x: 10, y: 20, w: 120, h: 32 }, label: 'Waiting for you' });
    assert.match((await send({ type: 'panel.reveal', approval_id: 'ap_none' })).error, /No question is open/);
    assert.deepEqual(await answer(q.approval.id, 'deny'), { ok: true, won: true });
    assert.equal(code(await waitResult(q.id)), 'ACTION_DENIED');
  });

  await t.test('maybeReload does not reload while a question is open', async () => {
    const q = await ask('input.click', { tab_id: 11, target: { selector: '#send' } }, A, { rules: [] });
    diskVersion = '99.99.99';
    const before = reloads;
    const requestedReload = await reloadRequest();
    assert.equal(requestedReload.reload, true);
    await delay(100);
    assert.equal(reloads, before, 'no reload while the person is deciding');
    assert.deepEqual(await answer(q.approval.id, 'deny'), { ok: true, won: true });
    assert.equal(code(await waitResult(q.id)), 'ACTION_DENIED');
    for (let i = 0; i < 200 && reloads === before; i++) await delay(5);
    assert.equal(reloads, before + 1, 'the reload goes on once the question is answered');
  });
});
