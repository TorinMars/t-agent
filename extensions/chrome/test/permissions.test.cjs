// The options page and the mode of a handover in the worker ("Modes, saved permissions and the default" in
// docs/design/browser-permissions.md, extension 1.2.0): `panel.mode` changes the mode of a bound handover and persists it;
// the default mode comes from `prefs.get` once per connection after a panel says hello, and `options.default` saves it;
// `options.rules`, `options.remove` and `options.clear` reach the server's requests and clean its answer; without `approval`
// in the welcome everything answers UNSUPPORTED. The server is a fake socket with a small store in this file.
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
const B = { key: 'eng|22|term-b', task_id: '22', terminal_id: 'term-b', name: 'build-1', task_title: 'Write the report', agent: 'opencode', engine: 'T01' };
const LIST = [A, B].map(s => ({ ...s, state: 'running', last_browser_at: null }));
const EXT = 'chrome-extension://fixture-extension/';

test('the options page and the mode of a handover: the worker side', { timeout: 120000 }, async t => {
  const session = {};
  const local = { token: 'tab_fixture', server_url: 'http://127.0.0.1:3000', name: 'Fixture' };
  const page = (id, url, extra = {}) => ({ id, windowId: 1, url, title: `T${id}`, groupId: -1, active: false, status: 'complete', ...extra });
  const tabs = new Map([
    [11, page(11, 'https://app.acme.example/reports', { active: true })],
    [12, page(12, 'https://app.acme.example/other')],
    [13, page(13, 'https://news.example/')],
  ]);
  const windows = new Map([[1, { id: 1, type: 'normal', focused: true }]]);
  let nextTab = 200, nextWindow = 300, hold = null, redirectTo = null;
  const scripts = [], updates = [], executed = [], paints = [], commands = [];
  let overlayHit = false;
  const onEvent = signal(), onDetach = signal(), onUpdated = signal(), onRemoved = signal(), onReplaced = signal(), onCommitted = signal(), onCommand = signal(), onConnect = signal();
  global.fetch = async () => ({ json: async () => ({ version: null }) });
  global.chrome = {
    storage: {
      session: { get: async () => session, set: async v => Object.assign(session, JSON.parse(JSON.stringify(v))) },
      local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in local).map(k => [k, local[k]])), set: async v => Object.assign(local, v), remove: async k => delete local[k] },
      onChanged: signal(),
    },
    runtime: { id: 'fixture-extension', getManifest: () => require('../manifest.json'), getURL: p => `${EXT}${p}`, reload: () => {}, onMessage: signal(), onConnect },
    management: { getSelf: async () => ({ installType: 'development' }) },
    alarms: { create: () => {}, onAlarm: signal() },
    action: { setBadgeText: async p => { chrome.action.badges.push({ tab: p.tabId, text: p.text }); }, setBadgeBackgroundColor: async () => {}, badges: [] },
    commands: { onCommand, getAll: async () => [{ name: 'stop-session', shortcut: 'Alt+Shift+S' }] },
    sidePanel: { setPanelBehavior: async () => {}, open: async p => { chrome.sidePanel.opened.push(p); }, opened: [] },
    windows: {
      get: async id => windows.get(id), update: async () => {},
      create: async p => { const id = nextWindow++; windows.set(id, { id, type: 'normal', focused: false }); const tab = page(nextTab++, p.url, { windowId: id }); tabs.set(tab.id, tab); return { id, type: 'normal', tabs: [tab] }; },
    },
    webNavigation: { onCreatedNavigationTarget: signal(), onCommitted },
    webRequest: { onBeforeRequest: wrSignal(), onCompleted: wrSignal(), onErrorOccurred: wrSignal() },
    tabs: {
      onCreated: signal(), onRemoved, onUpdated, onActivated: signal(), onDetached: signal(), onReplaced,
      query: async p => [...tabs.values()].filter(x => (!p.active || x.active) && (!p.lastFocusedWindow || windows.get(x.windowId)?.focused) && (p.groupId === undefined || x.groupId === p.groupId) && (p.windowId === undefined || x.windowId === p.windowId)),
      get: async id => { if (!tabs.has(id)) throw Error('missing'); return { ...tabs.get(id) }; },
      create: async p => { const x = page(nextTab++, p.url || 'about:blank', { active: false }); tabs.set(x.id, x); return x; },
      update: async (id, p) => { updates.push({ id, ...p }); Object.assign(tabs.get(id), p, redirectTo && p.url ? { url: redirectTo } : {}); return tabs.get(id); },
      group: async p => { for (const id of p.tabIds) tabs.get(id).groupId = 900; return 900; }, ungroup: async id => { tabs.get(id).groupId = -1; },
      remove: async id => { const x = tabs.get(id); tabs.delete(id); onRemoved.fire(id, { windowId: x?.windowId }); },
    },
    tabGroups: { get: async id => ({ id, title: 'T-Agent' }), query: async () => [], update: async () => {}, onUpdated: signal() },
    scripting: {
      executeScript: async p => {
        const name = p.func.name;
        if (name === 'func' && p.args?.length === 2) return [{ result: overlayHit }];
        if (name === 'paintOverlay') { paints.push({ tab: p.target.tabId, ...p.args[0] }); return [{ result: undefined }]; }
        if (name === 'pageAction') {
          const [method, q] = p.args;
          scripts.push({ tab: p.target.tabId, method, guard: q?.__guard || null });
          if (hold) await hold(method, q, p.target.tabId);
          const x = executed.shift?.();
          if (x) x(p.target.tabId, method, q);
          const result = method === 'viewport' ? { width: 800, height: 600, device_scale_factor: 2 } : method === 'input.click' ? { clicked: { ref: 'e1', tag: 'button', name: 'Export report' } } : { ref: 'e1', tag: 'button', name: 'Go', rect: { x: 0, y: 0, w: 10, h: 10 }, title: 'T', url: 'x', elements: [] };
          return [{ result: { ok: true, result } }];
        }
        return [{ result: undefined }];
      },
    },
    debugger: { onEvent, onDetach, attach: async () => {}, detach: async () => {}, sendCommand: async (source, method, q) => { commands.push({ tab: source.tabId, method, q }); return {}; } },
  };
  // The server's store: the default mode and the rules (the shape of `rules.list`; "Rules and the default mode" in docs/design/browser-permissions.md).
  const store = { default_mode: 'free', rules: [], refuse: null };
  const rule = (extra = {}) => ({
    id: 'r_0123abcd',
    session_key: A.key,
    session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' },
    site: 'https://acme.example',
    kinds: ['send', 'submit'],
    created_at: 1700000000000,
    live: true,
    ...extra
  });
  class Socket {
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 0; this.messages = []; Socket.latest = this; }
    send(s) {
      const m = JSON.parse(s);
      this.messages.push(m);
      if (m.type === 'req' && Socket.answer) setImmediate(() => Socket.answer(m, this));
    }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen(); }
    async message(m) { await this.onmessage({ data: JSON.stringify(m) }); }
  }
  Socket.answer = (m, socket) => {
    const res = (result, ok = true, error = null) => socket.message({ type: 'res', id: m.id, ok, ...(ok ? { result } : { error }) });
    if (m.method === 'sessions.list') return res({ engine: { instance_id: 'eng', name: 'T01' }, sessions: LIST, total: LIST.length });
    if (store.refuse === m.method) return res(null, false, { code: 'RULE_NOT_FOUND', message: 'Unknown rule' });
    if (m.method === 'prefs.get') return res({ default_mode: store.default_mode });
    if (m.method === 'prefs.set') {
      if (!['ask', 'free'].includes(m.params?.default_mode)) return res(null, false, { code: 'BAD_PARAMS', message: 'Unknown mode' });
      store.default_mode = m.params.default_mode;
      return res({ default_mode: store.default_mode });
    }
    if (m.method === 'rules.list') return res({ default_mode: store.default_mode, rules: store.rules });
    if (m.method === 'rules.remove') {
      const i = store.rules.findIndex(x => x?.id === m.params?.id);
      if (i < 0) return res(null, false, { code: 'RULE_NOT_FOUND', message: 'Unknown rule' });
      store.rules.splice(i, 1);
      return res({ removed: true });
    }
    if (m.method === 'rules.clear') {
      const removed = store.rules.length;
      store.rules = [];
      return res({ removed });
    }
    return res({ interrupted: true });
  };
  const previousSocket = global.WebSocket;
  global.WebSocket = Socket;
  const realInterval = global.setInterval;
  global.setInterval = (fn, ms) => realInterval(fn, ms).unref();
  t.after(() => { global.setInterval = realInterval; global.WebSocket = previousSocket; delete global.chrome; delete global.fetch; });
  await import('../background.js');
  for (let i = 0; i < 40 && !Socket.latest; i++) await tick();
  const socket = Socket.latest;
  socket.open();
  const settle = async () => { for (let i = 0; i < 30; i++) await tick(); };
  const welcome = (extra = {}) => socket.message({ type: 'welcome', protocol: 1, server_name: 'T01', browser_id: 'br_1', ...extra });
  // The welcome of a server of Release 2: the permissions and the requests are on.
  const NEW = { features: ['session.bind', 'ext.req', 'approval'], engine: { instance_id: 'eng', name: 'T01' }, own_origins: ['http://127.0.0.1:3000'] };
  const send = (m, sender = { id: 'fixture-extension', url: `${EXT}sidepanel.html` }) => new Promise(resolve => chrome.runtime.onMessage.listeners[0](m, sender, resolve));
  const reqs = method => socket.messages.filter(m => m.type === 'req' && m.method === method);
  const ports = [];
  const connectPanel = (window_id = 1) => {
    const port = { name: 'tagent-panel', sender: { id: 'fixture-extension', url: `${EXT}sidepanel.html` }, states: [], messages: [], onMessage: signal(), onDisconnect: signal(), postMessage(m) { this.states.push(m.state); }, disconnect() { this.closed = true; } };
    onConnect.fire(port);
    port.onMessage.listeners.forEach(f => f({ type: 'panel.hello', window_id }));
    ports.push(port);
    return port;
  };
  // A panel that stays connected until its state satisfies `pred`, then answers it (and disconnects).
  const panelWhen = async (pred, what) => {
    const port = connectPanel();
    try {
      for (let i = 0; i < 200; i++) {
        const s = port.states.at(-1);
        if (s && pred(s)) return s;
        await delay(5);
      }
      throw new Error(`no panel state: ${what}`);
    } finally {
      port.onDisconnect.listeners.forEach(f => f());
    }
  };

  await t.test('panel.mode changes the mode of a bound handover and keeps it in storage', async () => {
    await welcome(NEW);
    await settle();
    assert.deepEqual(await send({ type: 'panel.handover', tab_id: 11, session_key: A.key, mode: 'ask' }), { ok: true });
    assert.equal((await panelWhen(s => s.tab?.handover?.mode === 'ask', 'the ask handover')).tab.handover.mode, 'ask');
    assert.deepEqual(await send({ type: 'panel.mode', tab_id: 11, mode: 'free' }), { ok: true });
    assert.equal((await panelWhen(s => s.tab?.handover?.mode === 'free', 'the free handover')).tab.handover.mode, 'free');
    // The mode is the handover's in chrome.storage.session (persist, before the answer).
    const saved = (session.handovers || []).find(([tab]) => tab === 11);
    assert.equal(saved?.[1]?.mode, 'free');
    // A tab without a bound handover, an unknown mode and a missing tab id answer BAD_PARAMS.
    assert.match((await send({ type: 'panel.mode', tab_id: 13, mode: 'free' })).error, /^BAD_PARAMS/);
    assert.match((await send({ type: 'panel.mode', tab_id: 11, mode: 'always' })).error, /^BAD_PARAMS/);
    assert.match((await send({ type: 'panel.mode', mode: 'free' })).error, /^BAD_PARAMS/);
    // A message from a web page's tab is ignored, like the other panel messages.
    assert.deepEqual(await send({ type: 'panel.mode', tab_id: 11, mode: 'ask' }, { id: 'fixture-extension', url: 'https://news.example/', tab: { id: 13 } }), {});
    assert.equal((await panelWhen(s => s.tab?.handover?.mode === 'free', 'the mode after the ignored message')).tab.handover.mode, 'free');
  });

  await t.test('the default mode: prefs.get once per connection after a hello, options.default saves it', async () => {
    // The first hello of the connection asked once and took the server's answer (the local default is ask).
    assert.equal(reqs('prefs.get').length, 1);
    assert.equal((await panelWhen(s => s.prefs?.default_mode === 'free', 'the default from the answer')).prefs.default_mode, 'free');
    // Another hello on the same connection asks nothing.
    await panelWhen(s => s.prefs?.default_mode === 'free', 'a second hello');
    await settle();
    assert.equal(reqs('prefs.get').length, 1);
    // options.default writes the preference on the server and the next state has its answer.
    store.default_mode = 'ask';
    assert.deepEqual(await send({ type: 'options.default', mode: 'free' }), { ok: true, default_mode: 'free' });
    assert.deepEqual(reqs('prefs.set').at(-1).params, { default_mode: 'free' });
    assert.equal(store.default_mode, 'free');
    assert.equal((await panelWhen(s => s.prefs?.default_mode === 'free', 'the saved default')).prefs.default_mode, 'free');
    // A bad mode changes nothing and is not sent.
    const sets = reqs('prefs.set').length;
    assert.match((await send({ type: 'options.default', mode: 'auto' })).error, /^BAD_PARAMS/);
    assert.equal(reqs('prefs.set').length, sets);
  });

  await t.test('options.rules cleans the answer and lists the free handovers; remove and clear reach the server', async () => {
    store.rules = [
      rule({ id: 'r_aaaaaaaa', site: 'https://acme.example', kinds: ['send', 'submit'] }),
      rule({ id: 'r_bbbbbbbb', session_key: B.key, session: { name: 'build-1', task_title: 'Write the report', agent: 'opencode' }, site: 'http://localhost:3000', kinds: ['download'], created_at: null, live: false }),
      null,
      rule({ id: 5, session: null, kinds: ['send', 7, 'k'.repeat(60), ...Array.from({ length: 20 }, (_, i) => `m${i}`)], created_at: 'soon', live: 'yes' }),
    ];
    const r = await send({ type: 'options.rules' });
    assert.equal(r.ok, true);
    assert.equal(r.default_mode, 'free');
    assert.deepEqual(r.rules[0], { id: 'r_aaaaaaaa', session_key: A.key, session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' }, site: 'https://acme.example', kinds: ['send', 'submit'], created_at: 1700000000000, live: true });
    assert.deepEqual(r.rules[1], { id: 'r_bbbbbbbb', session_key: B.key, session: { name: 'build-1', task_title: 'Write the report', agent: 'opencode' }, site: 'http://localhost:3000', kinds: ['download'], created_at: null, live: false });
    // A row that is not an object is left out; the third one is cleaned: cut strings, the kinds capped at 12.
    assert.equal(r.rules.length, 3);
    assert.deepEqual(r.rules[2], { id: null, session_key: A.key, session: { name: null, task_title: null, agent: null }, site: 'https://acme.example', kinds: ['send', 'k'.repeat(40), ...Array.from({ length: 10 }, (_, i) => `m${i}`)], created_at: null, live: false });
    // The live handovers in mode free, with their session labels and site label.
    assert.deepEqual(r.free.map(f => ({ tab_id: f.tab_id, session: f.session, site: f.site })), [{ tab_id: 11, session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' }, site: 'acme.example' }]);
    assert.equal(Number.isFinite(r.free[0].since), true);
    // At most 300 rules.
    store.rules = Array.from({ length: 305 }, (_, i) => rule({ id: `r_${String(i).padStart(8, '0')}` }));
    assert.equal((await send({ type: 'options.rules' })).rules.length, 300);
    // Remove sends the id; an unknown id is the server's RULE_NOT_FOUND.
    store.rules = [rule({ id: 'r_aaaaaaaa' }), rule({ id: 'r_bbbbbbbb' })];
    assert.deepEqual(await send({ type: 'options.remove', id: 'r_aaaaaaaa' }), { ok: true });
    assert.deepEqual(reqs('rules.remove').at(-1).params, { id: 'r_aaaaaaaa' });
    assert.equal(store.rules.length, 1);
    assert.match((await send({ type: 'options.remove', id: 'r_missing' })).error, /^RULE_NOT_FOUND: /);
    const removes = reqs('rules.remove').length;
    assert.match((await send({ type: 'options.remove' })).error, /^BAD_PARAMS/);
    assert.equal(reqs('rules.remove').length, removes, 'nothing is sent without an id');
    // Clear answers the number the server gives, and a server error is passed on.
    assert.deepEqual(await send({ type: 'options.clear' }), { ok: true, removed: 1 });
    assert.deepEqual(reqs('rules.clear').at(-1).params, {});
    store.refuse = 'rules.clear';
    assert.match((await send({ type: 'options.clear' })).error, /^RULE_NOT_FOUND: /);
    store.refuse = null;
  });

  await t.test('a welcome without approval: no permissions, no prefs.get, the default is ask', async () => {
    await welcome({ features: ['session.bind', 'ext.req'], engine: { instance_id: 'eng', name: 'T01' }, own_origins: [] });
    await settle();
    const gets = reqs('prefs.get').length;
    assert.equal((await panelWhen(s => s.prefs?.default_mode === 'ask', 'the ask default')).prefs.default_mode, 'ask');
    assert.equal(reqs('prefs.get').length, gets, 'an older server is asked for nothing');
    for (const m of [{ type: 'options.rules' }, { type: 'options.remove', id: 'r_x' }, { type: 'options.clear' }, { type: 'options.default', mode: 'ask' }]) {
      assert.match((await send(m)).error, /^UNSUPPORTED: /, m.type);
    }
  });

  await t.test('the socket closed: options.rules answers UNSUPPORTED', async () => {
    await welcome(NEW);
    await settle();
    socket.close();
    assert.match((await send({ type: 'options.rules' })).error, /^UNSUPPORTED: /);
  });
});
