// The gate of the worker with mocked Chrome APIs ("The gate: session, site, stop" in docs/design/browser-permissions.md, extension 1.1.0):
// handovers bound to a session and its sites, the checks of a command, the site question and its four answers, Stop with running and queued
// commands, Resume, Take back, steps and states, the panel port and its messages, the pill, and what survives a restart. The server is a fake
// socket whose welcome lists `session.bind` and `ext.req` (and answers `req sessions.list`); an older server is the same socket without them.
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

test('the gate: sessions, sites, Stop, steps, the panel', { timeout: 120000 }, async t => {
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
  Socket.answer = (m, socket) => socket.message({ type: 'res', id: m.id, ok: true, result: m.method === 'sessions.list' ? { engine: { instance_id: 'eng', name: 'T01' }, sessions: LIST, total: LIST.length } : { interrupted: true } });
  const previousSocket = global.WebSocket;
  global.WebSocket = Socket;
  const realInterval = global.setInterval;
  global.setInterval = (fn, ms) => realInterval(fn, ms).unref();
  t.after(() => { global.setInterval = realInterval; global.WebSocket = previousSocket; delete global.chrome; delete global.fetch; });
  const { dispatch } = await import('../background.js');
  const { captures } = await import('../capture.js');
  for (let i = 0; i < 40 && !Socket.latest; i++) await tick();
  const socket = Socket.latest;
  socket.open();
  const settle = async () => { for (let i = 0; i < 30; i++) await tick(); };
  const events = name => socket.messages.filter(m => m.type === 'event' && m.event === name).map(m => m.data);
  const welcome = (extra = {}) => socket.message({ type: 'welcome', protocol: 1, server_name: 'T01', browser_id: 'br_1', ...extra });
  const NEW = { features: ['session.bind', 'ext.req'], engine: { instance_id: 'eng', name: 'T01' }, own_origins: ['http://127.0.0.1:3000'] };
  let sequence = 0;
  // A command as the bridge sends it: its session is on the message, never in its params.
  const cmd = async (method, params = {}, who = null, timeout_ms = 5000) => {
    const id = `c${++sequence}`;
    const before = socket.messages.length;
    await socket.message({ type: 'cmd', id, method, params, timeout_ms, ...(who ? { session: who } : {}) });
    for (let i = 0; i < 200; i++) {
      const r = socket.messages.slice(before).find(m => m.type === 'result' && m.id === id);
      if (r) return r;
      await tick();
    }
    throw new Error(`no result for ${method}`);
  };
  const send = (m, sender = { id: 'fixture-extension', url: `${EXT}sidepanel.html` }) => new Promise(resolve => chrome.runtime.onMessage.listeners[0](m, sender, resolve));
  const code = r => r.error?.code;
  // The state the panel gets now: a new panel connects, says hello, and gets it at once.
  const panel = async () => {
    const port = connectPanel();
    for (let i = 0; i < 100 && !(port.states.length && port.states.at(-1).sessions.status !== 'loading'); i++) await delay(5);
    port.onDisconnect.listeners.forEach(f => f());
    return port.states.at(-1);
  };
  const ports = [];
  const connectPanel = (window_id = 1) => {
    const port = { name: 'tagent-panel', sender: { id: 'fixture-extension', url: `${EXT}sidepanel.html` }, states: [], messages: [], onMessage: signal(), onDisconnect: signal(), postMessage(m) { this.states.push(m.state); }, disconnect() { this.closed = true; } };
    onConnect.fire(port);
    port.onMessage.listeners.forEach(f => f({ type: 'panel.hello', window_id }));
    ports.push(port);
    return port;
  };
  const pageStep = (method) => scripts.filter(s => s.method === method).length;

  await t.test('the hello lists the features; an older server (no features in the welcome) leaves the worker as it was', async () => {
    const hello = socket.messages[0];
    for (const f of ['session.bind', 'ext.req', 'tab.state']) assert(hello.features.includes(f), f);
    await welcome();
    // No session on the command, no gate: a legacy handover is usable by any session, on any site.
    assert.deepEqual(await send({ type: 'handover', tab_id: 11 }), {});
    const ok = await cmd('page.snapshot', { tab_id: 11 });
    assert.equal(ok.ok, true);
    const other = await cmd('page.snapshot', { tab_id: 11 }, B);
    assert.equal(other.ok, true, 'any session passes while the server binds none');
    tabs.get(11).url = 'https://news.example/x';
    assert.equal((await cmd('page.snapshot', { tab_id: 11 })).ok, true, 'no site rule');
    tabs.get(11).url = 'https://app.acme.example/reports';
    assert.match((await send({ type: 'popup.state' })).kind, /unbound/);
    assert.equal((await send({ type: 'popup.state' })).legacy, true);
    assert.equal(events('tab.handed').at(-1).session_key, undefined, 'the legacy event is as it was');
    assert.match((await send({ type: 'panel.handover', tab_id: 11, session_key: A.key })).error, /does not bind sessions/);
    await send({ type: 'takeback', tab_id: 11 });
  });

  await t.test('a handover bound to a session: the same session passes, another is refused, a command without a session is refused', async () => {
    await welcome(NEW);
    await settle();
    const hello = await send({ type: 'panel.sessions', refresh: true });
    assert.equal(hello.ok, true);
    assert(socket.messages.some(m => m.type === 'req' && m.method === 'sessions.list' && /^q_\d+$/.test(m.id)), 'the request client sent sessions.list');
    assert.match((await send({ type: 'handover', tab_id: 11 })).error, /side panel/, 'the older handover is for the older server');
    assert.match((await send({ type: 'panel.handover', tab_id: 11, session_key: 'nobody' })).error, /Unknown session/);
    assert.deepEqual(await send({ type: 'panel.handover', tab_id: 11, session_key: A.key, mode: 'ask' }), { ok: true });
    const handed = events('tab.handed').at(-1);
    assert.deepEqual([handed.tab_id, handed.session_key, handed.site, handed.mode], [11, A.key, 'https://acme.example', 'ask']);
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true);
    const refused = await cmd('page.snapshot', { tab_id: 11 }, B);
    assert.equal(code(refused), 'TAB_HANDED_TO_OTHER');
    assert.match(refused.error.message, /handed to another session \(claude-1\)/);
    assert.equal(code(await cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, B)), 'TAB_HANDED_TO_OTHER');
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11 })), 'TAB_NOT_ALLOWED', 'no session, and the server binds sessions');
    assert.equal((await cmd('tabs.list')).ok, true, 'the tab list needs no session');
    // A session in the params is not a session.
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11, session: A }, B)), 'TAB_HANDED_TO_OTHER');
    const guarded = scripts.filter(s => s.tab === 11).at(-1);
    assert.deepEqual(guarded.guard, { keys: ['https://acme.example'] }, 'the page script carries the site guard');
  });

  await t.test('the implicit tab choice skips the tabs of other sessions', async () => {
    tabs.get(12).active = true;
    tabs.get(11).active = false;
    await send({ type: 'panel.handover', tab_id: 12, session_key: B.key });
    const a = await cmd('page.snapshot', {}, A);
    assert.equal(a.tab.tab_id, 11, 'session A gets its own tab, not the active tab of session B');
    const b = await cmd('page.snapshot', {}, B);
    assert.equal(b.tab.tab_id, 12);
    assert.equal(code(await cmd('page.snapshot', { tab_id: 12 }, A)), 'TAB_HANDED_TO_OTHER');
    tabs.get(11).active = true;
    tabs.get(12).active = false;
    await send({ type: 'panel.takeback', tab_id: 12 });
    assert.equal(events('tab.released').at(-1).tab_id, 12);
  });

  await t.test('another site: a redirect pauses the session, reads are refused, the capture is muted, going back needs no question', async () => {
    assert.equal((await cmd('net.start', { tab_id: 11 }, A)).ok, true);
    tabs.get(11).url = 'https://partner.example/pay?id=8841';
    onUpdated.fire(11, { url: tabs.get(11).url }, tabs.get(11));
    await settle();
    let state = await panel();
    assert.equal(state.tab.state, 'paused');
    assert.equal(state.tab.crossing.cause, 'page');
    assert.deepEqual([state.tab.crossing.from.site.label, state.tab.crossing.to.site.label], ['acme.example', 'partner.example']);
    assert.equal(captures.get(11).muted, true, 'what the page does there is not recorded');
    for (const method of ['page.snapshot', 'page.screenshot', 'page.console', 'net.list', 'page.eval']) {
      const r = await cmd(method, { tab_id: 11, expression: '1' }, A);
      assert.equal(code(r), 'SITE_NOT_ALLOWED', method);
    }
    assert.match((await cmd('page.snapshot', { tab_id: 11 }, A)).error.message, /partner\.example, which this handover does not cover\. Waiting for the person to allow it\./);
    assert.equal(events('tab.state').filter(e => e.state === 'paused').length, 1, 'one event per change of state');
    // Back to an allowed site: no question.
    tabs.get(11).url = 'https://app.acme.example/reports';
    onUpdated.fire(11, { url: tabs.get(11).url }, tabs.get(11));
    await settle();
    state = await panel();
    assert.equal(state.tab.crossing, null);
    assert.equal(captures.get(11).muted, false);
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true);
    await cmd('net.stop', { tab_id: 11 }, A);
  });

  // A navigation of the tab: the document commits, then the tab's address changes.
  const go = async url => {
    tabs.get(11).url = url;
    onCommitted.fire({ tabId: 11, frameId: 0, url });
    onUpdated.fire(11, { url }, tabs.get(11));
    await settle();
  };
  const cross = (url = 'https://partner.example/pay') => go(url);
  const back = () => go('https://app.acme.example/reports');

  await t.test('the four answers: go back, allow once (ends at the next committed document), allow for the handover, take back', async () => {
    await cross();
    updates.length = 0;
    assert.equal((await send({ type: 'panel.crossing', tab_id: 11, answer: 'maybe' })).error.startsWith('BAD_PARAMS'), true);
    assert.deepEqual(await send({ type: 'panel.crossing', tab_id: 11, answer: 'go_back' }), { ok: true });
    assert.deepEqual(updates, [{ id: 11, url: 'https://app.acme.example/reports' }], 'the tab goes back to the last allowed address');
    await back();
    // Allow once: this page only.
    await cross('https://partner.example/pay');
    await send({ type: 'panel.crossing', tab_id: 11, answer: 'allow_once' });
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true, 'allowed once');
    assert.equal((await panel()).tab.state, 'working');
    assert.deepEqual(scripts.at(-1).guard.keys.sort(), ['https://acme.example', 'https://partner.example']);
    onUpdated.fire(11, { url: 'https://partner.example/pay#x' }, tabs.get(11));
    await settle();
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true, 'a fragment change is the same document');
    onCommitted.fire({ tabId: 11, frameId: 1, url: 'https://x.example/frame' });
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true, 'a sub frame does not end it');
    tabs.get(11).url = 'https://partner.example/next';
    onCommitted.fire({ tabId: 11, frameId: 0, url: tabs.get(11).url });
    await settle();
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11 }, A)), 'SITE_NOT_ALLOWED', 'the next document is a new question');
    // Allow for this handover.
    await send({ type: 'panel.crossing', tab_id: 11, answer: 'allow_handover' });
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true);
    assert.deepEqual((await panel()).tab.handover.sites.map(s => s.label), ['acme.example', 'partner.example']);
    await back();
    // Take back.
    await cross('https://other.example/');
    assert.equal((await panel()).tab.crossing.to.site.label, 'other.example');
    await send({ type: 'panel.crossing', tab_id: 11, answer: 'take_back' });
    assert.equal(events('tab.released').at(-1).tab_id, 11);
    assert.equal((await send({ type: 'panel.tab', tab_id: 11 })).error?.startsWith('TAB_NOT_ALLOWED'), true);
    tabs.get(11).url = 'https://app.acme.example/reports';
    await send({ type: 'panel.handover', tab_id: 11, session_key: A.key });
  });

  await t.test('the session asks to go to another site: refused before the tab moves; going to an allowed address passes while paused', async () => {
    updates.length = 0;
    const r = await cmd('tabs.navigate', { tab_id: 11, url: 'https://partner.example/login' }, A);
    assert.equal(code(r), 'SITE_NOT_ALLOWED');
    assert.deepEqual(updates, [], 'no navigation');
    const state = await panel();
    assert.equal(state.tab.crossing.cause, 'agent');
    assert.equal(state.tab.crossing.navigated, false);
    assert.equal(state.tab.url, 'https://app.acme.example/reports', 'the tab did not move');
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true, 'the tab is still on an allowed page');
    // Allow once: the retry goes, and the page it lands on is the allowed one.
    await send({ type: 'panel.crossing', tab_id: 11, answer: 'allow_once' });
    const go = await cmd('tabs.navigate', { tab_id: 11, url: 'https://partner.example/login', wait: 'none' }, A);
    assert.equal(go.ok, true);
    onCommitted.fire({ tabId: 11, frameId: 0, url: 'https://partner.example/login' });
    await settle();
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true, 'the document the person allowed');
    await back();
    // A navigate that ends on another site (the page redirected it) answers SITE_NOT_ALLOWED.
    redirectTo = 'https://evil.example/landing';
    const result = await cmd('tabs.navigate', { tab_id: 11, url: 'https://app.acme.example/redirecting', wait: 'none' }, A);
    redirectTo = null;
    assert.equal(code(result), 'SITE_NOT_ALLOWED');
    assert.equal((await panel()).tab.crossing.after_step, 'Going to acme.example', 'the question names the step that led there');
    // While paused, going back to an allowed address passes and resolves the question.
    const home = await cmd('tabs.navigate', { tab_id: 11, url: 'https://app.acme.example/reports', wait: 'none' }, A);
    assert.equal(home.ok, true);
    await back();
    assert.equal((await panel()).tab.crossing, null);
  });

  await t.test('a click that leaves the site pauses the tab after the command', async () => {
    executed.push(id => { tabs.get(id).url = 'https://partner.example/after-click'; });
    const r = await cmd('input.click', { tab_id: 11, target: { ref: 'e1' }, }, A);

    assert.equal(r.ok, true, 'the click itself is answered');
    assert.equal((await panel()).tab.crossing.after_step, 'Clicking “Export report”');
    assert.equal(code(await cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A)), 'SITE_NOT_ALLOWED');
    await back();
  });

  // Blocks the page script of one method until released, so a command can be caught in the middle.
  const blockOn = method => {
    let release;
    const gate = new Promise(r => { release = r; });
    let entered;
    const seen = new Promise(r => { entered = r; });
    hold = async m => { if (m === method) { entered(); await gate; } };
    return { release: () => { hold = null; release(); }, seen };
  };

  await t.test('Stop: the running command answers at once and starts nothing more, the waiting ones are refused, new ones are refused until Resume', async () => {
    const block = blockOn('input.click');
    const sent = [];
    const send3 = async (id, method) => { sent.push(id); return cmd(method, { tab_id: 11, target: { ref: 'e1' } }, A); };
    const running = send3('c-run', 'input.click');
    await block.seen;
    const queuedA = send3('c-q1', 'input.hover');
    const queuedB = send3('c-q2', 'input.scroll');
    await settle();
    let state = await panel();
    assert.equal(state.tab.state, 'working');
    assert.equal(state.tab.queued, 2);
    assert.equal(state.tab.steps[2].state, 'running');
    assert.equal(state.tab.steps[0].state, 'waiting');
    const callsBefore = scripts.length;
    const stopped = await send({ type: 'panel.stop', tab_id: 11 });
    assert.deepEqual([stopped.cancelled, stopped.refused], [1, 2]);
    const [r1, r2, r3] = await Promise.all([running, queuedA, queuedB]);
    for (const r of [r1, r2, r3]) assert.equal(code(r), 'STOPPED_BY_USER');
    assert.match(r1.error.message, /The person stopped this session in the browser\./);
    block.release();
    await settle();
    assert.equal(scripts.length, callsBefore, 'a stopped command dispatches nothing further, and the waiting ones never start');
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11 }, A)), 'STOPPED_BY_USER', 'new commands are refused');
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11 }, B)), 'TAB_HANDED_TO_OTHER');
    state = await panel();
    assert.equal(state.tab.state, 'stopped');
    assert.deepEqual([state.tab.stop.cancelled, state.tab.stop.refused], [1, 2]);
    assert.deepEqual(state.tab.steps.slice(0, 3).map(s => s.state), ['refused', 'refused', 'cancelled']);
    const ev = events('tab.state').filter(e => e.state === 'stopped').at(-1);
    assert.deepEqual([ev.session_key, ev.by, ev.cancelled, ev.refused], [A.key, 'panel', 1, 2]);
    assert.equal(chrome.action.badges.filter(b => b.tab === 11).at(-1).text, 'STOP');
    assert.equal(paints.filter(p => p.tab === 11).at(-1).mode, 'stopped');
    // Resume (the only way back).
    assert.deepEqual(await send({ type: 'panel.resume', tab_id: 11 }), { ok: true });
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true);
    assert.equal((await panel()).tab.state, 'working');
  });

  await t.test('a command that waits in the queue and times out never runs later', async () => {
    const block = blockOn('input.click');
    const first = cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A, 30000);
    await block.seen;
    const before = pageStep('input.hover');
    const late = await cmd('input.hover', { tab_id: 11, target: { ref: 'e1' } }, A, 50);
    assert.equal(code(late), 'TIMEOUT');
    block.release();
    await first;
    await settle();
    assert.equal(pageStep('input.hover'), before, 'the timed-out command did not start');
  });

  const gateStopped = id => events('tab.state').some(e => e.tab_id === id && e.state === 'stopped');
  await t.test('Stop all, the shortcut, the pill, Take back and the interrupt request', async () => {
    // Pill messages come from the page tab itself, for that tab only.
    const pill = { id: 'fixture-extension', tab: { id: 11, windowId: 1 }, url: 'https://app.acme.example/reports' };
    const block = blockOn('input.click');
    const running = cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A);
    await block.seen;
    assert.equal(chrome.runtime.onMessage.listeners[0]({ type: 'pill.stop' }, { id: 'someone-else', tab: { id: 11 } }, () => {}), undefined, 'not from this extension');
    assert.equal((await panel()).tab.state, 'working');
    await send({ type: 'pill.stop' }, pill);
    assert.equal(code(await running), 'STOPPED_BY_USER');
    block.release();
    assert.equal(events('tab.state').filter(e => e.by === 'pill').length, 1);
    assert.deepEqual(await send({ type: 'pill.resume' }, pill), {});
    assert.equal((await panel()).tab.state, 'working');
    // A pill of a tab that is not controlled does nothing.
    assert.deepEqual(await send({ type: 'pill.stop' }, { id: 'fixture-extension', tab: { id: 13, windowId: 1 } }), {});
    assert.equal(gateStopped(13), false);
    // The shortcut on a tab with a session stops that tab; elsewhere it stops everything that works.
    const block2 = blockOn('input.click');
    const r2 = cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A);
    await block2.seen;
    onCommand.fire('stop-session');
    assert.equal(code(await r2), 'STOPPED_BY_USER');
    block2.release();
    await send({ type: 'panel.resume', tab_id: 11 });
    tabs.get(11).active = false;
    tabs.get(13).active = true;
    const block3 = blockOn('input.click');
    const r3 = cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A);
    await block3.seen;
    onCommand.fire('stop-session');
    assert.equal(code(await r3), 'STOPPED_BY_USER', 'the key stopped the working tab although the person is on another page');
    block3.release();
    tabs.get(13).active = false;
    tabs.get(11).active = true;
    await send({ type: 'panel.resume', tab_id: 11 });
    // Stop all.
    const block4 = blockOn('input.click');
    const r4 = cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A);
    await block4.seen;
    const all = await send({ type: 'panel.stop_all' });
    assert.deepEqual([all.cancelled, all.refused], [1, 0]);
    assert.equal(code(await r4), 'STOPPED_BY_USER');
    block4.release();
    // The interrupt goes to the server, for the stopped session only.
    const sent = socket.messages.length;
    assert.equal((await send({ type: 'panel.interrupt', tab_id: 11 })).interrupted, true);
    const q = socket.messages.slice(sent).find(m => m.type === 'req');
    assert.deepEqual([q.method, q.params], ['session.interrupt', { session_key: A.key }]);
    await send({ type: 'panel.resume', tab_id: 11 });
    assert.match((await send({ type: 'panel.interrupt', tab_id: 11 })).error, /not stopped/);
    // Take back is Stop and release.
    await send({ type: 'panel.takeback', tab_id: 11 });
    assert.equal(code(await cmd('page.snapshot', { tab_id: 11 }, A)), 'TAB_NOT_ALLOWED');
    tabs.get(11).url = 'https://app.acme.example/reports';
    await send({ type: 'panel.handover', tab_id: 11, session_key: A.key });
    assert.equal((await cmd('page.snapshot', { tab_id: 11 }, A)).ok, true, 'a new handover starts fresh');
  });

  await t.test('steps and states reach the panel, with the badge and the overlay', async () => {
    await cmd('page.snapshot', { tab_id: 11 }, A);
    const state = await panel();
    assert.equal(state.v, 1);
    assert.deepEqual(Object.keys(state).sort(), ['connection', 'counts', 'prefs', 'sessions', 'shortcut', 'tab', 'tabs', 'v']);
    assert.deepEqual(state.connection, { status: 'connected', server_name: 'T01', legacy: false, features: ['session.bind', 'ext.req'] });
    assert.equal(state.sessions.status, 'ready');
    assert.equal(state.sessions.list.length, 2);
    assert.equal(state.shortcut, 'Alt+Shift+S');
    assert.equal(state.tab.kind, 'handed');
    assert.equal(state.tab.session.name, 'claude-1');
    assert.deepEqual(state.tab.handover.sites, [{ key: 'https://acme.example', label: 'acme.example' }]);
    assert.equal(state.tab.state, 'working');
    assert.equal(state.tab.current.state, 'done');
    assert(state.tab.step_no >= 1 && state.tab.steps.length <= 10);
    assert.deepEqual(Object.keys(state.tab.steps[0]).sort(), ['at', 'key', 'seq', 'state', 'text']);
    assert.equal(state.tab.steps[0].key, 'page.read');
    assert.equal(state.counts.working >= 1, true);
    assert.equal(chrome.action.badges.filter(b => b.tab === 11).at(-1).text, 'ON');
    const last = paints.filter(p => p.tab === 11).at(-1);
    assert.deepEqual([last.mode, last.session_name, last.shortcut], ['work', 'claude-1', 'Alt+Shift+S']);
    // A screenshot hides the overlay for its moment and paints it again.
    const before = paints.length;
    await cmd('page.screenshot', { tab_id: 11 }, A);
    await settle();
    const modesAfter = paints.slice(before).filter(p => p.tab === 11).map(p => p.mode);
    assert(modesAfter.includes('none'), 'hidden for the picture');
    assert(modesAfter.lastIndexOf('work') > modesAfter.indexOf('none'), 'painted again');
    // The panel's own view of a tab of the list, and of a tab that is not controlled.
    assert.equal((await send({ type: 'panel.tab', tab_id: 11 })).tab.tab_id, 11);
    const yours = await send({ type: 'panel.tab', tab_id: 13 });
    assert.match(yours.error, /TAB_NOT_ALLOWED/);
  });

  await t.test('a session opens a tab: it owns it, other sessions\' implicit choice skips it, the panel can close it', async () => {
    assert.equal(code(await cmd('tabs.open', { url: 'https://news.example/open' })), 'TAB_NOT_ALLOWED', 'a command from no session cannot open a tab');
    const opened = await cmd('tabs.open', { url: 'https://news.example/open' }, B);
    assert.equal(opened.ok, true);
    const id = opened.result.tab.tab_id;
    const view = (await send({ type: 'panel.tab', tab_id: id })).tab;
    assert.deepEqual([view.kind, view.session.name, view.owned.window], ['owned', 'build-1', 'agent']);
    assert.equal(view.steps[0].key, 'tabs.open');
    await delay(350);
    assert.equal(session.owners.find(([tab]) => tab === id)[1].key, B.key);
    tabs.get(id).active = true;
    tabs.get(11).active = false;
    assert.equal((await cmd('page.snapshot', {}, A)).tab.tab_id, 11, 'session A does not get the tab session B opened');
    assert.equal((await cmd('page.snapshot', {}, B)).tab.tab_id, id);
    tabs.get(id).active = false;
    tabs.get(11).active = true;
    assert.equal((await send({ type: 'panel.close_tab', tab_id: id })).ok, true);
    assert.equal(tabs.has(id), false);
    assert.match((await send({ type: 'panel.close_tab', tab_id: 11 })).error, /TAB_NOT_ALLOWED/, 'a handed tab is taken back, not closed');
  });

  await t.test('a target inside the overlay is refused, and the pill moves away from a click', async () => {
    assert.equal((await cmd('net.start', { tab_id: 11 }, A)).ok, true);
    await cmd('page.snapshot', { tab_id: 11 }, A);
    await settle();
    const before = commands.length;
    overlayHit = true;
    const refused = await cmd('input.click', { tab_id: 11, target: { x: 400, y: 580 } }, A);
    overlayHit = false;
    assert.equal(code(refused), 'ELEMENT_NOT_INTERACTABLE');
    assert.match(refused.error.message, /T-Agent's own control/);
    assert.equal(commands.slice(before).filter(c => c.method.startsWith('Input.')).length, 0, 'nothing was dispatched');
    const mark = paints.length;
    const ok = await cmd('input.click', { tab_id: 11, target: { ref: 'e1' } }, A);
    assert.equal(ok.ok, true);
    const moved = paints.slice(mark).filter(p => p.tab === 11);
    assert(moved.some(p => p.avoid && p.avoid.w === 10), 'the pill was asked to move away from the target');
    assert.equal(moved.at(-1).avoid, null, 'and back afterwards');
    assert(commands.slice(before).some(c => c.method === 'Input.dispatchMouseEvent'));
    await cmd('net.stop', { tab_id: 11 }, A);
  });

  await t.test('only the extension\'s own pages reach the panel port and its messages', async () => {
    const stranger = { name: 'tagent-panel', sender: { id: 'fixture-extension', url: 'https://evil.example/' }, onMessage: signal(), onDisconnect: signal(), postMessage() {}, disconnect() { this.closed = true; } };
    onConnect.fire(stranger);
    assert.equal(stranger.closed, true);
    assert.deepEqual(await send({ type: 'panel.stop_all' }, { id: 'fixture-extension', url: 'https://evil.example/' }), {});
    const port = connectPanel();
    const state = await panel();
    assert.equal(state.tab.tab_id, 11);
    port.onDisconnect.listeners.forEach(f => f());
  });

  await t.test('a replaced tab id takes its handover, stop and steps along', async () => {
    await send({ type: 'panel.stop', tab_id: 11 });
    const old = tabs.get(11);
    tabs.delete(11);
    tabs.set(77, { ...old, id: 77 });
    onReplaced.fire(77, 11);
    await settle();
    assert.equal(code(await cmd('page.snapshot', { tab_id: 77 }, A)), 'STOPPED_BY_USER', 'the stop moved');
    assert.equal(code(await cmd('page.snapshot', { tab_id: 77 }, B)), 'TAB_HANDED_TO_OTHER', 'the handover moved');
    await send({ type: 'panel.resume', tab_id: 77 });
    assert.equal((await cmd('page.snapshot', { tab_id: 77 }, A)).ok, true);
    const view = (await send({ type: 'panel.tab', tab_id: 77 })).tab;
    assert(view.steps.length >= 1, 'the steps moved');
    tabs.set(11, { ...tabs.get(77), id: 11 });
    tabs.delete(77);
    onReplaced.fire(11, 77);
    await settle();
  });

  await t.test('the state survives in storage.session, and in reload_state before a self reload', async () => {
    await settle();
    await delay(350);
    assert.equal(session.handovers.length >= 1, true);
    const [id, h] = session.handovers.find(([tab]) => tab === 11);
    assert.equal(id, 11);
    assert.deepEqual([h.session.key, h.sites[0].key, h.mode], [A.key, 'https://acme.example', 'ask']);
    assert(session.activity.find(([tab]) => tab === 11)[1].length <= 10);
    await send({ type: 'panel.stop', tab_id: 11 });
    assert.deepEqual(session.stops.find(([tab]) => tab === 11), [11, [A.key]]);
    await send({ type: 'panel.resume', tab_id: 11 });
  });

  await t.test('a closed tab fails its commands and forgets the handover', async () => {
    tabs.set(15, page(15, 'https://app.acme.example/closing'));
    await send({ type: 'panel.handover', tab_id: 15, session_key: A.key });
    const block = blockOn('input.click');
    const first = cmd('input.click', { tab_id: 15, target: { ref: 'e1' } }, A);
    await block.seen;
    const second = cmd('input.hover', { tab_id: 15, target: { ref: 'e1' } }, A);
    await settle();
    tabs.delete(15);
    onRemoved.fire(15, { windowId: 1 });
    assert.equal(code(await second), 'TAB_NOT_FOUND');
    block.release();
    await first;
    assert.equal((await panel()).tabs.some(r => r.tab_id === 15), false);
  });

  await t.test('an older server again: no session on commands, no gate', async () => {
    tabs.set(14, page(14, 'https://news.example/old', { active: false }));
    await welcome({});
    assert.deepEqual(await send({ type: 'handover', tab_id: 14 }), {});
    assert.equal((await cmd('page.snapshot', { tab_id: 14 })).ok, true);
    assert.equal((await cmd('page.snapshot', { tab_id: 14 }, B)).ok, true);
    assert.equal((await panel()).connection.legacy, true);
    assert.equal((await panel()).sessions.status, 'unsupported');
  });

  await t.test('a self reload keeps the handovers, the stops and the owners (reload_state), and a restart restores them and asks again about a site', async () => {
    await welcome(NEW);
    await settle();
    if (!tabs.has(11)) tabs.set(11, page(11, 'https://app.acme.example/reports', { active: true }));
    tabs.get(11).url = 'https://app.acme.example/reports';
    assert.deepEqual(await send({ type: 'panel.handover', tab_id: 11, session_key: A.key }), { ok: true });
    await cmd('page.snapshot', { tab_id: 11 }, A);
    await send({ type: 'panel.stop', tab_id: 11 });
    const realFetch = global.fetch;
    global.fetch = async () => ({ json: async () => ({ version: '99.0.0' }) });
    await socket.message({ type: 'reload' });
    await settle();
    global.fetch = realFetch;
    const saved = local.reload_state;
    assert(saved, 'the state is saved before the reload');
    assert.equal(saved.handovers.find(([id]) => id === 11)[1].session.key, A.key);
    assert.deepEqual(saved.stops.find(([id]) => id === 11), [11, [A.key]]);
    assert(saved.activity.find(([id]) => id === 11)[1].length >= 1);
    // The worker starts again on the saved state (a new module instance), with the tab on another site meanwhile.
    tabs.get(11).url = 'https://partner.example/pay';
    await import('../background.js?restart');
    await settle();
    const again = chrome.runtime.onMessage.listeners.at(-1);
    const ask = m => new Promise(resolve => again(m, { id: 'fixture-extension', url: `${EXT}sidepanel.html` }, resolve));
    const view = (await ask({ type: 'panel.tab', tab_id: 11 })).tab;
    assert.deepEqual([view.kind, view.session.key, view.state], ['handed', A.key, 'stopped']);
    assert.equal(view.crossing.to.site.label, 'partner.example', 'the site question is raised again');
    assert(view.steps.length >= 1, 'the steps came back');
  });
});

// gate.js alone: Chrome and the clock are injected, so the rules run on a fake clock.
test('gate.js: states, the idle timer, the queue and its limit, the steps, the allow-once landing', async () => {
  const { createGate, cleanSession, NO_SESSION, LIMITS } = await import('../gate.js');
  const { siteOf } = await import('../site.js');
  const { stepOf, stepText } = await import('../steps.js');
  let clock = 1000000;
  const timers = [], emitted = [], states = [];
  const gate = createGate({
    now: () => clock, siteOf, stepOf, stepText,
    emit: (name, data) => emitted.push({ name, data }),
    onState: (id, state) => states.push([id, state]),
    setTimer: (fn, ms) => { const t = { fn, at: clock + ms }; timers.push(t); return t; },
    clearTimer: h => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
  });
  const advance = ms => { clock += ms; for (const t of [...timers]) if (t.at <= clock) { timers.splice(timers.indexOf(t), 1); t.fn(); } };
  const meta = who => gate.armMeta({ session: who });

  assert.equal(cleanSession({ key: '' }), null);
  assert.equal(cleanSession({ key: 'x'.repeat(201) }), null);
  assert.equal(cleanSession({ key: 'k', name: 'n'.repeat(100), agent: 'rm -rf' }).name.length, LIMITS.name);
  assert.equal(cleanSession({ key: 'k', agent: 'rm -rf' }).agent, null);
  assert.equal(cleanSession({ key: 'k', agent: 'codex' }).agent, null, 'an agent this extension does not know (a server that still names it) is a plain terminal');
  assert.equal(cleanSession({ key: 'k', agent: 'opencode' }).agent, null, 'a removed agent is a plain terminal too');
  assert.equal(NO_SESSION, '');

  gate.configure({ features: ['session.bind'] });
  gate.handOver(5, { session: A, url: 'https://app.acme.example/x' });
  assert.equal(gate.stateOf(5), 'idle');
  // A command: working while it runs and for 3 minutes after; the idle event comes by the timer, and once.
  const m = meta(A);
  gate.attach(m, 5);
  gate.begin(m, 5, 'page.snapshot', {}, false);
  assert.equal(gate.stateOf(5), 'working');
  gate.endStep(m, 'done', {});
  gate.leave(m);
  const endedAt = clock;
  assert.equal(gate.stateOf(5), 'working', 'the last command ended a moment ago');
  advance(LIMITS.idleMs - 1000);
  assert.equal(gate.stateOf(5), 'working');
  advance(1100);
  assert.equal(gate.stateOf(5), 'idle');
  const stateEvents = emitted.filter(e => e.name === 'tab.state').map(e => e.data.state);
  assert.deepEqual(stateEvents, ['idle', 'working', 'idle'], 'one event per change: handover, work, idle');
  assert.equal(gate.view(5).idle_since, endedAt + LIMITS.idleMs, 'idle since the end of the work plus the idle time');

  // The queue: one at a time in arrival order; the 21st waiter is refused.
  const first = meta(A);
  gate.attach(first, 5);
  await gate.enter(first, 5);
  const waiters = [];
  for (let i = 0; i < LIMITS.queue; i++) {
    const w = meta(A);
    gate.attach(w, 5);
    waiters.push({ w, p: gate.enter(w, 5) });
  }
  const extra = meta(A);
  gate.attach(extra, 5);
  assert.throws(() => gate.enter(extra, 5), /TIMEOUT: Too many commands are waiting on this tab/);
  gate.leave(extra);
  assert.equal(gate.view(5).queued, LIMITS.queue);
  const order = [];
  waiters.forEach(({ p }, i) => p.then(() => order.push(i), () => {}));
  gate.leave(first);
  await tick();
  assert.deepEqual(order, [0], 'only the next one starts');
  gate.leave(waiters[0].w);
  await tick();
  assert.deepEqual(order, [0, 1]);
  // Stop refuses the rest at once and answers the one that runs.
  const result = gate.stop(5, 'panel');
  assert.deepEqual(result, { cancelled: 1, refused: LIMITS.queue - 2 });
  await assert.rejects(waiters[5].p, /STOPPED_BY_USER/);
  assert.equal(waiters[1].w.cancelled?.message.startsWith('STOPPED_BY_USER'), true);
  assert.equal(gate.stateOf(5), 'stopped');
  assert.throws(() => gate.attach(meta(A), 5), /STOPPED_BY_USER/, 'a command that arrives later is refused');
  assert.doesNotThrow(() => gate.attach(meta(B), 6), 'other tabs and other sessions are untouched');
  gate.resume(5);
  assert.notEqual(gate.stateOf(5), 'stopped');

  // Steps: 30 kept, 10 shown, newest first, no typed text.
  for (let i = 0; i < 40; i++) {
    const s = meta(A);
    gate.attach(s, 7);
    gate.begin(s, 7, 'input.type', { text: `secret-${i}` }, false);
    gate.endStep(s, 'done', {});
    gate.leave(s);
  }
  const view = gate.view(7);
  assert.equal(view.steps.length, LIMITS.stepsPanel);
  assert.equal(view.step_no, 40);
  assert.equal(view.steps[0].seq, 40);
  assert.equal(gate.snapshot().activity.find(([id]) => id === 7)[1].length, LIMITS.stepsPersisted);
  assert(!JSON.stringify(gate.snapshot()).includes('secret-'), 'typed text is never kept');

  // Allow once for a page the session asked to go to: it lands on the next commit of that site, and the one after ends it.
  gate.handOver(8, { session: A, url: 'https://app.acme.example/x' });
  const nav = meta(A);
  assert.throws(() => gate.preflight(nav, 'tabs.navigate', { url: 'https://partner.example/a' }, { id: 8, url: 'https://app.acme.example/x' }), /SITE_NOT_ALLOWED/);
  assert.equal(gate.crossingOf(8).cause, 'agent');
  gate.answerCrossing(8, 'allow_once');
  assert.deepEqual(gate.guardOf(8).keys.sort(), ['https://acme.example', 'https://partner.example']);
  assert.equal(gate.committed(8, 'https://partner.example/a'), false, 'it landed');
  assert.equal(gate.guardOf(8).keys.length, 2);
  assert.equal(gate.committed(8, 'https://partner.example/b'), true, 'the next document ends it');
  assert.deepEqual(gate.guardOf(8).keys, ['https://acme.example']);
  // The sites of a handover are at most ten.
  for (let i = 0; i < LIMITS.sites - 1; i++) {
    gate.settle(8, `https://s${i}.example/`);
    gate.answerCrossing(8, 'allow_handover');
  }
  gate.settle(8, 'https://one-too-many.example/');
  assert.throws(() => gate.answerCrossing(8, 'allow_handover'), /at most 10 sites/);
  // Without `session.bind` nothing reaches the server.
  const quiet = emitted.length;
  gate.configure({});
  gate.handOver(9, { session: A, url: 'https://app.acme.example/x' });
  assert.equal(emitted.length, quiet);
});

// The guard at the start of pageAction (page.js): the page's own location against the handover's sites, and no input on the overlay.
test('pageAction guard: the page must still be on one of the sites, and no input lands on the pill', async () => {
  const { pageAction } = await import('../page.js');
  const at = (url, overlay = null) => {
    const u = new URL(url);
    global.location = { hostname: u.hostname, protocol: u.protocol, port: u.port, href: url };
    global.document = { elementFromPoint: () => overlay, querySelector: () => overlay };
  };
  const tryIt = async (url, keys, method = 'invalidate', extra = {}) => pageAction(method, { __guard: { keys }, ...extra });
  try {
    at('https://app.acme.example/x');
    assert.equal((await tryIt('https://app.acme.example/x', ['https://acme.example'])).ok, true, 'a subdomain of the site');
    at('https://acme.example/');
    assert.equal((await tryIt('https://acme.example/', ['https://acme.example'])).ok, true, 'the site itself');
    for (const [url, keys, why] of [
      ['https://evilacme.example/', ['https://acme.example'], 'a name that only ends the same'],
      ['https://partner.example/', ['https://acme.example'], 'another site'],
      ['http://app.acme.example/', ['https://acme.example'], 'another scheme'],
      ['http://127.0.0.1:3001/', ['http://127.0.0.1:3000'], 'another port of an IP address'],
    ]) {
      at(url);
      const r = await tryIt(url, keys);
      assert.equal(r.ok, false, why);
      assert.match(r.error, /^SITE_NOT_ALLOWED: /, why);
    }
    at('http://127.0.0.1:3000/');
    assert.equal((await tryIt('x', ['http://127.0.0.1:3000'])).ok, true, 'the same port of an IP address');
    // No guard: the old behaviour.
    at('https://partner.example/');
    assert.equal((await pageAction('invalidate', {})).ok, true);
    // The overlay: a target on it (by point, by selector) is refused for every input command, and for no other method.
    const pill = { hasAttribute: name => name === 'data-tagent-overlay', closest: () => null };
    const inside = { hasAttribute: () => false, closest: selector => selector === '[data-tagent-overlay]' ? pill : null };
    for (const target of [{ x: 10, y: 10 }, { selector: '#pill' }]) {
      at('https://app.acme.example/', pill);
      const r = await pageAction('input.click', { target });
      assert.equal(r.ok, false);
      assert.match(r.error, /^ELEMENT_NOT_INTERACTABLE: This is T-Agent's own control/);
      at('https://app.acme.example/', inside);
      assert.match((await pageAction('input.hover', { target })).error, /ELEMENT_NOT_INTERACTABLE/, 'inside the overlay too');
    }
    at('https://app.acme.example/', pill);
    assert.equal((await pageAction('invalidate', { target: { x: 1, y: 1 } })).ok, true, 'only input commands');
  } finally {
    delete global.location;
    delete global.document;
  }
});
