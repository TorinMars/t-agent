// Tab ownership with mocked Chrome APIs ("Tab ownership" in docs/design/browser-extension.md, extension 1.0.9): chrome.tabs.onReplaced moves
// everything a tab id carries to the new id (in either order with onRemoved, with a recording running), a group change releases a tab only
// when it really left the "T-Agent" group, a command without a tab is ambiguous instead of a guess, a close is checked (blocked, accepted
// beforeunload), and unmanaged tabs of a "T-Agent" group are adopted in T-Agent's own window and only listed elsewhere.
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

test('tab ownership: replaced ids, group changes, ambiguity, verified close, unmanaged tabs', { timeout: 60000 }, async t => {
  const session = {};
  const local = { token: 'tab_fixture', server_url: 'http://127.0.0.1:3000', name: 'Fixture' };
  // The person's window 1 with their tab 11 (active, focused); T-Agent's window 100 already holds an unmanaged tab 31 in a "T-Agent" group;
  // the person's window 2 holds one more tab (41) in a "T-Agent" group.
  const page = (id, windowId, extra = {}) => ({ id, windowId, url: `http://localhost/${id}`, title: `T${id}`, groupId: -1, active: false, status: 'complete', ...extra });
  const tabs = new Map([[11, page(11, 1, { active: true, url: 'http://localhost/person' })], [31, page(31, 100, { groupId: 600 })], [41, page(41, 2, { groupId: 700 })]]);
  const windows = new Map([[1, { id: 1, type: 'normal', focused: true }], [2, { id: 2, type: 'normal', focused: false }], [100, { id: 100, type: 'normal', focused: false }]]);
  const groups = new Map([[600, { id: 600, windowId: 100, title: 'T-Agent' }], [700, { id: 700, windowId: 2, title: 'T-Agent' }]]);
  session.agent_window = 100;
  let nextTab = 200, nextWindow = 300, groupGetFails = false, debuggerBusy = false;
  const allDetaches = [], injected = [];
  const attached = new Set(), commands = [], ungrouped = [], blocked = new Set(), dialogTabs = new Set(), pendingClose = new Set();
  const onEvent = signal(), onDetach = signal();
  global.fetch = async () => ({ json: async () => ({ version: null }) });
  const dropTab = id => { const x = tabs.get(id); tabs.delete(id); chrome.tabs.onRemoved.fire(id, { windowId: x?.windowId }); };
  global.chrome = {
    storage: {
      session: { get: async () => session, set: async v => Object.assign(session, v) },
      local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in local).map(k => [k, local[k]])), set: async v => Object.assign(local, v), remove: async k => delete local[k] },
      onChanged: signal(),
    },
    runtime: { id: 'fixture-extension', getManifest: () => require('../manifest.json'), getURL: p => `chrome-extension://fixture-extension/${p}`, reload: () => {}, onMessage: signal() },
    management: { getSelf: async () => ({ installType: 'development' }) },
    alarms: { create: () => {}, onAlarm: signal() },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    windows: {
      create: async p => {
        const id = nextWindow++;
        windows.set(id, { id, type: 'normal', focused: p.focused !== false });
        const tab = await chrome.tabs.create({ url: p.url, windowId: id, active: true }, true);
        return { id, type: 'normal', focused: p.focused !== false, tabs: [tab] };
      },
      get: async (id, p) => { const w = windows.get(id); if (!w) throw Error('No window'); return { ...w, ...(p?.populate ? { tabs: [...tabs.values()].filter(x => x.windowId === id) } : {}) }; },
      update: async (id, p) => { if (p.focused) for (const w of windows.values()) w.focused = w.id === id; },
    },
    webNavigation: { onCreatedNavigationTarget: signal(), onCommitted: signal() },
    webRequest: { onBeforeRequest: wrSignal(), onCompleted: wrSignal(), onErrorOccurred: wrSignal() },
    tabs: {
      onCreated: signal(), onRemoved: signal(), onUpdated: signal(), onActivated: signal(), onDetached: signal(), onReplaced: signal(),
      query: async p => [...tabs.values()].filter(x => (!p.active || x.active) && (!p.lastFocusedWindow || windows.get(x.windowId)?.focused) && (p.groupId === undefined || x.groupId === p.groupId) && (p.windowId === undefined || x.windowId === p.windowId)),
      get: async id => { if (!tabs.has(id)) throw Error('missing'); return tabs.get(id); },
      create: async (p, internal) => {
        const x = { id: nextTab++, windowId: 1, title: 'New', groupId: -1, status: 'complete', active: false, ...p };
        if (!x.url) x.url = 'about:blank';
        tabs.set(x.id, x);
        return x;
      },
      group: async p => {
        const windowId = p.groupId === undefined ? p.createProperties?.windowId ?? 1 : groups.get(p.groupId).windowId;
        for (const id of p.tabIds) tabs.get(id).windowId = windowId;
        const gid = p.groupId ?? 800 + windowId;
        groups.set(gid, { id: gid, windowId, title: groups.get(gid)?.title || '' });
        for (const id of p.tabIds) tabs.get(id).groupId = gid;
        return gid;
      },
      ungroup: async id => { ungrouped.push(id); tabs.get(id).groupId = -1; },
      update: async (id, p) => Object.assign(tabs.get(id), p),
      // A blocked tab stays (a page that asks to confirm leaving); with dialogTabs the dialog can be accepted through the debugger.
      remove: async id => {
        if (blocked.has(id)) { if (dialogTabs.has(id)) pendingClose.add(id); return; }
        dropTab(id);
      },
    },
    tabGroups: {
      get: async id => { if (groupGetFails) throw Error('Group lookup failed'); if (!groups.has(id)) throw Error('No group'); return groups.get(id); },
      query: async p => [...groups.values()].filter(g => (p.title === undefined || g.title === p.title) && (p.windowId === undefined || g.windowId === p.windowId)),
      update: async (id, p) => Object.assign(groups.get(id), p),
      onUpdated: signal(),
    },
    scripting: {
      executeScript: async p => {
        injected.push(p);
        if (p.func.name === 'pageAction') {
          const [method] = p.args;
          const result = method === 'viewport' ? { width: 800, height: 600, device_scale_factor: 2 } : { ref: 'e1', tag: 'button', name: 'Go', rect: { x: 0, y: 0, w: 10, h: 10 }, title: 'T', url: 'http://localhost/x', elements: [] };
          return [{ result: { ok: true, result } }];
        }
        return [{ result: undefined }];
      },
    },
    debugger: {
      onEvent, onDetach,
      attach: async source => { if (debuggerBusy) throw Error('already attached'); attached.add(source.tabId); },
      detach: async source => { attached.delete(source.tabId); allDetaches.push(source.tabId); },
      // A restarted worker finds tabs the debugger is still attached to (the stale ones: 77), and tabs another debugger holds.
      getTargets: async () => [{ tabId: 77, attached: true }, { tabId: 78, attached: false }, { type: 'browser', attached: true }],
      sendCommand: async (source, method, p) => {
        commands.push({ tab: source.tabId, method, p });
        if (method === 'Page.enable' && pendingClose.has(source.tabId)) setImmediate(() => onEvent.fire({ tabId: source.tabId }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave?', url: 'http://localhost/x' }));
        if (method === 'Page.handleJavaScriptDialog') {
          if (!pendingClose.has(source.tabId)) throw Error('No dialog is showing');
          pendingClose.delete(source.tabId);
          blocked.delete(source.tabId);
          dropTab(source.tabId);
        }
        return {};
      },
    },
  };
  class Socket {
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 0; this.messages = []; Socket.latest = this; }
    send(s) { this.messages.push(JSON.parse(s)); }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen(); }
    async message(m) { await this.onmessage({ data: JSON.stringify(m) }); }
  }
  const previousSocket = global.WebSocket;
  global.WebSocket = Socket;
  const realInterval = global.setInterval;
  global.setInterval = (fn, ms) => realInterval(fn, ms).unref();
  t.after(() => { global.setInterval = realInterval; global.WebSocket = previousSocket; delete global.chrome; delete global.fetch; });
  const { dispatch, userUsed, takeControl } = await import('../background.js');
  for (let i = 0; i < 40 && !Socket.latest; i++) await tick();
  const socket = Socket.latest;
  socket.open();
  const settle = async () => { for (let i = 0; i < 30; i++) await tick(); };
  const events = name => socket.messages.filter(m => m.type === 'event' && m.event === name).map(m => m.data);
  const open = async (url, extra = {}) => (await dispatch('tabs.open', { url, ...extra })).tab;
  // What Chrome does for a replaced tab: a new id with the same window, group and address; the old id is gone.
  const replace = (oldId, patch = {}) => {
    const old = tabs.get(oldId);
    const next = { ...old, id: nextTab++, ...patch };
    tabs.delete(oldId);
    tabs.set(next.id, next);
    return next.id;
  };
  const tabsOf = async () => (await dispatch('tabs.list')).tabs.map(x => x.tab_id);

  await t.test('the hello lists the new features and the tab T-Agent lost in its own window (adopted at start)', async () => {
    const hello = socket.messages[0];
    for (const f of ['tab.replaced', 'tab.adopted', 'tab.unmanaged', 'close.verified', 'tab.released']) assert(hello.features.includes(f), f);
    assert.equal(require('../manifest.json').version, '1.6.0');
    assert(hello.features.includes('tab.cover'), 'the cover is a feature of 1.6.0');
    assert.deepEqual(allDetaches, [77], 'at start the worker lets go of a debugger it has no record of (an old worker\'s kept attach), and of nothing else');
    assert.deepEqual(hello.owned_tabs, [{ tab_id: 31 }], 'the unmanaged tab of T-Agent\'s own window is owned before the hello');
    assert.deepEqual(session.owned, [31]);
  });

  await t.test('tabs.list adopts in T-Agent\'s own window and only reports a person\'s window', async () => {
    const late = tabs.set(32, page(32, 100, { groupId: 600 })).get(32);
    const listed = await dispatch('tabs.list');
    assert(listed.tabs.some(x => x.tab_id === 32 && x.how === 'group'), 'adopted and listed');
    assert.deepEqual(events('tab.adopted').map(e => e.tab_id), [32]);
    assert(session.owned.includes(32) && !(session.kept || []).includes(32), 'owned, not kept');
    assert.deepEqual(listed.unmanaged, [{ tab_id: 41, url: 'http://localhost/41', title: 'T41', window_id: 2 }], 'the person\'s window: reported only');
    assert(!session.owned.includes(41), 'never owned, so never closed');
    await assert.rejects(dispatch('tabs.close', { tab_id: 41, auto: true }), /TAB_NOT_ALLOWED/);
    // At most 50 are listed.
    for (let i = 0; i < 60; i++) tabs.set(1000 + i, page(1000 + i, 2, { groupId: 700 }));
    assert.equal((await dispatch('tabs.list')).unmanaged.length, 50);
    for (let i = 0; i < 60; i++) tabs.delete(1000 + i);
    assert.equal(late.id, 32);
    // A tab of that group the person is looking at right now (active in a focused window) is not adopted either.
    windows.get(100).focused = true;
    tabs.set(33, page(33, 100, { groupId: 600, active: true }));
    const again = await dispatch('tabs.list');
    assert(!session.owned.includes(33) && again.unmanaged.some(x => x.tab_id === 33));
    windows.get(100).focused = false;
    tabs.delete(33);
    tabs.delete(32);
    dropTab(32);
  });

  let a, b;
  await t.test('onReplaced moves ownership, keep, lastTab and the group, tells the bridge, and a late onRemoved of the old id changes nothing', async () => {
    a = await open('http://localhost/a', { keep: true });
    const old = a.tab_id;
    assert(session.kept.includes(old));
    const next = replace(old);
    chrome.tabs.onReplaced.fire(next, old);
    await settle();
    assert.deepEqual(events('tab.replaced'), [{ from: old, to: next }]);
    assert(session.owned.includes(next) && !session.owned.includes(old));
    assert(session.kept.includes(next) && !session.kept.includes(old));
    // lastTab followed: a command without a tab goes to the new id and the answer names it.
    await socket.message({ type: 'cmd', id: 'c_1', method: 'page.snapshot', params: {} });
    assert.equal(socket.messages.at(-1).tab.tab_id, next);
    assert.equal(socket.messages.at(-1).tab.how, 'group');
    assert(await tabsOf().then(ids => ids.includes(next) && !ids.includes(old)));
    const closedBefore = events('tab.closed').length;
    chrome.tabs.onRemoved.fire(old, { windowId: 100 });
    await settle();
    assert.equal(events('tab.closed').length, closedBefore, 'no tab.closed for a replaced id');
    assert(session.owned.includes(next), 'still owned');
    a = { ...a, tab_id: next };
  });

  await t.test('onRemoved of the old id first, then onReplaced: the ownership comes back', async () => {
    b = await open('http://localhost/b');
    const old = b.tab_id;
    const next = replace(old);
    chrome.tabs.onRemoved.fire(old, { windowId: 100 });
    await settle();
    assert(events('tab.closed').some(e => e.tab_id === old));
    assert(!session.owned.includes(old));
    chrome.tabs.onReplaced.fire(next, old);
    await settle();
    assert(session.owned.includes(next), 'owned again under the new id');
    assert(events('tab.replaced').some(e => e.from === old && e.to === next));
    b = { ...b, tab_id: next };
    assert(await tabsOf().then(ids => ids.includes(next)));
  });

  await t.test('the owner (the tab\'s own) moves with joined tabs: key and opener, a recording, its debugger and the capture', async () => {
    const r = await dispatch('tabs.open', { url: 'http://localhost/rec', record: {}, window: 'back' });
    const main = r.tab.tab_id;
    // A popup of the recorded page joins the recording.
    const pop = nextTab++;
    tabs.set(pop, page(pop, 400, { groupId: -1, url: '', pendingUrl: 'http://localhost/pop', status: 'loading' }));
    chrome.tabs.onCreated.fire({ ...tabs.get(pop), openerTabId: main });
    await settle();
    assert(session.joined.some(([id, opener]) => id === pop && opener === main));
    await dispatch('net.start', { tab_id: main });
    // The main tab is replaced: the debugger session of the old id is gone.
    attached.delete(main);
    commands.length = 0;
    const next = replace(main);
    chrome.tabs.onReplaced.fire(next, main);
    await settle();
    assert(session.owned.includes(next) && !session.owned.includes(main));
    assert(session.joined.some(([id, opener]) => id === pop && opener === next), 'the opener value moved');
    assert(attached.has(next) && !attached.has(main), 'the debugger is attached to the new id');
    assert(commands.some(c => c.tab === next && c.method === 'Network.enable'));
    assert.equal((await dispatch('tabs.list')).tabs.find(x => x.tab_id === next).recording_id, r.recording_id);
    assert.equal((await dispatch('tabs.list')).tabs.find(x => x.tab_id === next).capturing, true);
    // The recording follows: its items name the new tab, and stopping by the new id works.
    const items = () => socket.messages.filter(m => m.type === 'event' && m.event === 'record.items').flatMap(m => m.data.items);
    // The popup is replaced too: the key moves.
    const pop2 = replace(pop, { url: 'http://localhost/pop' });
    chrome.tabs.onReplaced.fire(pop2, pop);
    await settle();
    assert(session.joined.some(([id, opener]) => id === pop2 && opener === next) && !session.joined.some(([id]) => id === pop));
    assert(session.owned.includes(pop2));
    const stopped = await dispatch('record.stop', { tab_id: next });
    assert.equal(stopped.recording_id, r.recording_id);
    assert(items().some(i => i.kind === 'tab' && i.action === 'replaced' && i.tab === next && i.from === main));
    await dispatch('net.stop', { tab_id: next }).catch(() => {});
    assert(!attached.has(next) && !attached.has(pop2), 'stopping detaches every tab');
    await dispatch('tabs.close', { tab_id: next });
  });

  await t.test('a recording whose new tab cannot get the debugger ends with a clear reason', async () => {
    const r = await dispatch('tabs.open', { url: 'http://localhost/rec2', record: {}, window: 'back' });
    const main = r.tab.tab_id;
    debuggerBusy = true;
    const next = replace(main);
    chrome.tabs.onReplaced.fire(next, main);
    await settle();
    debuggerBusy = false;
    const stopped = events('record.stopped').find(e => e.recording_id === r.recording_id);
    assert.match(stopped.reason, /tab replaced and the debugger could not attach/);
    assert(session.owned.includes(next), 'the tab itself stays owned');
    assert(!attached.has(main), 'no capture under the dead id');
    await dispatch('tabs.close', { tab_id: next });
  });

  await t.test('an onReplaced for a tab T-Agent did not know adopts the new tab when it sits in the group of T-Agent\'s window', async () => {
    const id = nextTab++;
    tabs.set(id, page(id, 100, { groupId: 600 }));
    chrome.tabs.onReplaced.fire(id, 9999);
    await settle();
    assert(session.owned.includes(id));
    assert(events('tab.adopted').some(e => e.tab_id === id));
    assert(!events('tab.replaced').some(e => e.from === 9999), 'nothing was replaced for the bridge');
    await dispatch('tabs.close', { tab_id: id });
  });

  await t.test('a group change while the page navigates keeps ownership; a real ungroup or another group releases it', async () => {
    const x = await open('http://localhost/g1');
    const id = x.tab_id;
    const gid = tabs.get(id).groupId;
    const used = () => events('tab.used').filter(e => e.how === 'ungrouped').map(e => e.tab_id);
    // Empty url, a chrome:// url (not scriptable for the moment): the group facts say it is still in T-Agent's group.
    for (const url of ['', 'chrome://newtab/', 'about:blank']) {
      Object.assign(tabs.get(id), { url, pendingUrl: url });
      chrome.tabs.onUpdated.fire(id, { groupId: gid }, { ...tabs.get(id), url: '', groupId: gid });
      await settle();
      assert(session.owned.includes(id), `owned while the url is "${url}"`);
    }
    Object.assign(tabs.get(id), { url: 'http://localhost/g1', pendingUrl: undefined });
    // The group lookup fails: re-read once after a moment; still failing, so it stays.
    groupGetFails = true;
    chrome.tabs.onUpdated.fire(id, { groupId: gid }, tabs.get(id));
    await delay(700);
    groupGetFails = false;
    assert(session.owned.includes(id), 'a failing lookup keeps the tab');
    assert(!used().includes(id));
    // The tab itself is gone: left to onRemoved.
    // Taken out of the group: released.
    tabs.get(id).groupId = -1;
    chrome.tabs.onUpdated.fire(id, { groupId: -1 }, { ...tabs.get(id), url: '' });
    await settle();
    assert(!session.owned.includes(id));
    assert(used().includes(id));
    // Moved into a group with another title: released as well.
    const y = await open('http://localhost/g2');
    groups.set(900, { id: 900, windowId: 100, title: 'Mine' });
    tabs.get(y.tab_id).groupId = 900;
    chrome.tabs.onUpdated.fire(y.tab_id, { groupId: 900 }, tabs.get(y.tab_id));
    await settle();
    assert(!session.owned.includes(y.tab_id));
    assert(used().includes(y.tab_id));
    // A handed tab is never released by a group change.
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'handover', tab_id: 11 }, { id: chrome.runtime.id }, resolve));
    chrome.tabs.onUpdated.fire(11, { groupId: -1 }, tabs.get(11));
    await settle();
    assert(session.handed.includes(11));
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'takeback', tab_id: 11 }, { id: chrome.runtime.id }, resolve));
    // A tab whose group lookup fails in tabGroups.onUpdated is not released; a renamed group releases its owned tabs, not a joined one.
    const z = await open('http://localhost/g3');
    const zg = tabs.get(z.tab_id).groupId;
    groups.get(zg).title = 'Renamed';
    groupGetFails = true;
    chrome.tabGroups.onUpdated.fire({ id: zg, title: 'Renamed' });
    await settle();
    groupGetFails = false;
    assert(session.owned.includes(z.tab_id), 'unreadable group: nothing released');
    chrome.tabGroups.onUpdated.fire({ id: zg, title: 'Renamed' });
    await settle();
    assert(!session.owned.includes(z.tab_id), 'the group is no longer T-Agent\'s');
    groups.get(zg).title = 'T-Agent';
  });

  await t.test('a command without a tab: the person\'s active tab if allowed, the one tab, or TAB_AMBIGUOUS', async () => {
    // Close every tab of T-Agent but two, and make lastTab undefined by closing the tab a command just used.
    for (const id of [...session.owned]) await dispatch('tabs.close', { tab_id: id }).catch(() => {});
    const one = await open('http://localhost/one');
    const two = await open('http://localhost/two');
    const three = await open('http://localhost/three');
    await dispatch('tabs.close', { tab_id: three.tab_id });
    await settle();
    await socket.message({ type: 'cmd', id: 'c_amb', method: 'page.snapshot', params: {} }).catch(() => {});
    // lastTab was cleared by the close of the tab it pointed at.
    let answer = socket.messages.at(-1);
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'TAB_AMBIGUOUS');
    assert.match(answer.error.message, /Several T-Agent tabs are open\. Pass --tab/);
    await dispatch('tabs.close', { tab_id: two.tab_id });
    await settle();
    await socket.message({ type: 'cmd', id: 'c_one', method: 'page.snapshot', params: {} });
    answer = socket.messages.at(-1);
    assert.equal(answer.ok, true, 'exactly one candidate is used');
    assert.equal(answer.tab.tab_id, one.tab_id);
    // The person's active tab, when it was handed over, wins over any number of other tabs; lastTab cleared again by a close.
    const four = await open('http://localhost/four');
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'handover', tab_id: 11 }, { id: chrome.runtime.id }, resolve));
    const five = await open('http://localhost/five');
    await dispatch('tabs.close', { tab_id: five.tab_id });
    await settle();
    await socket.message({ type: 'cmd', id: 'c_handed', method: 'page.snapshot', params: {} });
    answer = socket.messages.at(-1);
    assert.equal(answer.ok, true);
    assert.equal(answer.tab.tab_id, 11);
    assert.equal(answer.tab.how, 'handed');
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'takeback', tab_id: 11 }, { id: chrome.runtime.id }, resolve));
    await dispatch('tabs.close', { tab_id: four.tab_id });
    await dispatch('tabs.close', { tab_id: one.tab_id });
  });

  await t.test('close: a closed tab is verified; a tab that stays is put back in the group and the answer is TAB_NOT_CLOSED', async () => {
    const ok = await open('http://localhost/c1');
    assert.deepEqual(await dispatch('tabs.close', { tab_id: ok.tab_id }), { closed: true });
    assert(!tabs.has(ok.tab_id));
    // A page that stays (no dialog to answer: the debugger is held by DevTools).
    const stay = await open('http://localhost/c2');
    const gid = tabs.get(stay.tab_id).groupId;
    blocked.add(stay.tab_id);
    debuggerBusy = true;
    ungrouped.length = 0;
    const usedBefore = events('tab.used').length;
    const started = Date.now();
    await assert.rejects(dispatch('tabs.close', { tab_id: stay.tab_id }), /TAB_NOT_CLOSED: The page did not close \(it may be asking to confirm leaving\)\. Close it in Chrome, or answer the dialog with tcli browser dialog accept/);
    assert(Date.now() - started >= 1400, 'polled for about 1.5 s');
    debuggerBusy = false;
    assert(ungrouped.includes(stay.tab_id), 'it was ungrouped for the close');
    assert.equal(tabs.get(stay.tab_id).groupId, gid, 'and is back in the T-Agent group');
    assert(session.owned.includes(stay.tab_id), 'still owned');
    assert.equal(events('tab.used').length, usedBefore, 'the group changes of the close released nothing');
    assert(!events('tab.closed').some(e => e.tab_id === stay.tab_id));
    // The same through the socket, with `auto`: the bridge gets the code.
    await socket.message({ type: 'cmd', id: 'c_auto', method: 'tabs.close', params: { tab_id: stay.tab_id, auto: true } });
    const answer = socket.messages.at(-1);
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'TAB_NOT_CLOSED');
    assert.equal(answer.tab.tab_id, stay.tab_id);
    // Left alone, the tab can be closed later.
    blocked.delete(stay.tab_id);
    assert.deepEqual(await dispatch('tabs.close', { tab_id: stay.tab_id }), { closed: true });
  });

  await t.test('close: a beforeunload prompt is accepted through the debugger and the tab then goes', async () => {
    const x = await open('http://localhost/c3');
    blocked.add(x.tab_id);
    dialogTabs.add(x.tab_id);
    commands.length = 0;
    assert.deepEqual(await dispatch('tabs.close', { tab_id: x.tab_id }), { closed: true });
    assert(commands.some(c => c.tab === x.tab_id && c.method === 'Page.handleJavaScriptDialog' && c.p.accept === true));
    assert(!tabs.has(x.tab_id));
    assert(!attached.has(x.tab_id), 'the debugger left again');
    assert(events('tab.closed').some(e => e.tab_id === x.tab_id));
  });
  // ---- Released tabs (extension 1.2.1, feature tab.released): "Tab ownership" in docs/design/browser-extension.md ----
  await t.test('a tab the person took control of: tab.used says how, where and when; commands answer TAB_RELEASED; tabs.list lists it for 10 minutes; a closed tab is TAB_NOT_FOUND', async () => {
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow() + skew;
    t.after(() => { Date.now = realNow; });
    const hello = () => socket.messages[0];
    assert(hello().features.includes('tab.released'));
    const answerOf = async (params, method = 'page.snapshot') => {
      const id = `c_rel_${Math.random().toString(36).slice(2)}`;
      await socket.message({ type: 'cmd', id, method, params });
      return socket.messages.find(m => m.type === 'result' && m.id === id);
    };
    // A tab that never had a command (tab 31 was adopted at start and released by an earlier test): since_command_ms is null.
    assert.equal(events('tab.used').find(e => e.tab_id === 31)?.since_command_ms, null);
    // What the earlier tests released is older than 10 minutes from here on.
    skew += 11 * 60000;
    assert.deepEqual((await dispatch('tabs.list')).released, []);
    for (const id of [...session.owned]) await dispatch('tabs.close', { tab_id: id }).catch(() => {});
    // T1: activated, 2.3 s after the last command.
    const x = await open('http://localhost:3000/secret/path?q=1');
    await dispatch('page.snapshot', { tab_id: x.tab_id });
    skew += 2300;
    assert.equal(await userUsed(x.tab_id, 'activated'), false, 'using a tab releases nothing any more');
    assert(session.owned.includes(x.tab_id));
    assert.equal(await takeControl(x.tab_id), true);
    const used = events('tab.used').at(-1);
    assert.equal(used.tab_id, x.tab_id);
    assert.equal(used.how, 'take-control');
    assert.equal(used.host, 'localhost', 'the host name only: no port, path or query');
    assert(used.since_command_ms >= 2300 && used.since_command_ms < 2600, `since_command_ms ${used.since_command_ms}`);
    assert(!JSON.stringify(used).includes('secret'));
    // T4: --tab names it: TAB_RELEASED with how and the seconds, HTTP-style code in the envelope.
    skew += 30000;
    let answer = await answerOf({ tab_id: x.tab_id });
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'TAB_RELEASED');
    assert.equal(answer.error.message, 'The person took control of this tab, so T-Agent let go of it');
    // T3: tabs.list has it, newest first.
    let list = (await dispatch('tabs.list')).released;
    assert.deepEqual(list.map(e => [e.tab_id, e.url_host, e.how]), [[x.tab_id, 'localhost', 'take-control']]);
    assert(list[0].ago_s >= 30 && list[0].ago_s <= 33);
    assert(session.released.some(([id]) => id === x.tab_id), 'kept in storage.session');
    // T5 (extension side): a command that names no tab and finds none: the released tab is the reason.
    for (const id of [...session.owned]) await dispatch('tabs.close', { tab_id: id }).catch(() => {});
    answer = await answerOf({});
    assert.equal(answer.error.code, 'TAB_RELEASED');
    // T2: input and a taken-out-of-the-group release.
    const y = await open('http://localhost/y');
    skew += 1500;
    assert.equal(await takeControl(y.tab_id), true);
    assert.equal(events('tab.used').at(-1).how, 'take-control');
    const z = await open('http://localhost/z');
    tabs.get(z.tab_id).groupId = -1;
    chrome.tabs.onUpdated.fire(z.tab_id, { groupId: -1 }, { ...tabs.get(z.tab_id), url: '' });
    await settle();
    const ungroupedEvent = events('tab.used').at(-1);
    assert.deepEqual([ungroupedEvent.tab_id, ungroupedEvent.how, ungroupedEvent.host], [z.tab_id, 'ungrouped', 'localhost']);
    assert(ungroupedEvent.since_command_ms >= 0, 'z was opened by a command a moment ago');
    list = (await dispatch('tabs.list')).released;
    assert.deepEqual(list.map(e => e.tab_id), [z.tab_id, y.tab_id, x.tab_id], 'newest first');
    // A moved id keeps the memory (onReplaced), also when onRemoved of the old id came first.
    const w = await open('http://localhost/w');
    skew += 1500;
    await takeControl(w.tab_id);
    const w2 = replace(w.tab_id);
    chrome.tabs.onReplaced.fire(w2, w.tab_id);
    await settle();
    assert.equal((await answerOf({ tab_id: w2 })).error.code, 'TAB_RELEASED');
    assert.equal((await answerOf({ tab_id: w.tab_id })).error.code, 'TAB_NOT_FOUND', 'the old id is gone');
    const v = await open('http://localhost/v');
    skew += 1500;
    await takeControl(v.tab_id);
    const v2 = replace(v.tab_id);
    chrome.tabs.onRemoved.fire(v.tab_id, { windowId: 100 });
    await settle();
    chrome.tabs.onReplaced.fire(v2, v.tab_id);
    await settle();
    assert.equal((await answerOf({ tab_id: v2 })).error.code, 'TAB_RELEASED');
    // A tab that really closed (or never was) stays TAB_NOT_FOUND, and leaves the list.
    dropTab(v2);
    await settle();
    assert.equal((await answerOf({ tab_id: v2 })).error.code, 'TAB_NOT_FOUND');
    assert.equal((await answerOf({ tab_id: 987654 })).error.code, 'TAB_NOT_FOUND');
    assert(!(await dispatch('tabs.list')).released.some(e => e.tab_id === v2));
    // Handed over again, the tab is usable; taken back, it is not released but simply not T-Agent's.
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'handover', tab_id: y.tab_id }, { id: chrome.runtime.id }, resolve));
    assert.equal((await answerOf({ tab_id: y.tab_id })).ok, true, 'a handed tab is used again');
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'takeback', tab_id: y.tab_id }, { id: chrome.runtime.id }, resolve));
    assert.equal((await answerOf({ tab_id: y.tab_id })).error.code, 'TAB_NOT_ALLOWED');
    // T3: after 10 minutes the memory is gone: the list is empty and the tab is just not T-Agent's.
    skew += 10 * 60000 + 1000;
    assert.deepEqual((await dispatch('tabs.list')).released, []);
    assert.equal((await answerOf({ tab_id: x.tab_id })).error.code, 'TAB_NOT_ALLOWED');
    assert.notEqual((await answerOf({})).error.code, 'TAB_RELEASED', 'no tab named, nothing released any more');
    // At most 50 are kept, and the list shows at most 20.
    for (let n = 0; n < 24; n++) {
      const tab = await open(`http://localhost/m${n}`);
      skew += 1100;
      await takeControl(tab.tab_id);
    }
    assert.equal((await dispatch('tabs.list')).released.length, 20);
    assert(session.released.length <= 50);
    assert.deepEqual(session.released.filter(([id]) => id === x.tab_id), [], 'expired entries are dropped from storage.session too');
  });

  // ---- The cover ("Cover and Take control" in docs/design/browser-extension.md) ----
  await t.test('the cover follows ownership: owned and handed tabs, new documents and frames, replaced ids, Take control and Take back, no cover where it cannot be', async () => {
    const covers = id => injected.filter(i => i.func.name === 'paintCover' && i.target.tabId === id).map(i => ({ state: i.args[0], target: i.target, immediate: i.injectImmediately === true }));
    const message = (m, tab, extra = {}) => new Promise(resolve => chrome.runtime.onMessage.listeners[0](m, { id: chrome.runtime.id, ...(tab ? { tab } : {}), ...extra }, resolve));
    // An owned tab: every frame gets the cover (the pill is drawn in the top one by the script itself).
    const c = (await open('http://localhost/cover')).tab_id;
    await settle();
    assert.deepEqual(covers(c).filter(x => x.state.on === true).map(x => x.target), [{ tabId: c, allFrames: true }], 'one cover call for the owned tab, in every frame');
    assert(session.covered.includes(c));
    assert(injected.filter(i => i.func.name === 'paintCover').every(i => i.injectImmediately === true), 'always at once: without it Chrome waits for a slow page to load');
    // A new document of the tab: injected at the commit, before the page's scripts (injectImmediately); an iframe's document gets its own call; a page
    // that cannot be scripted and a tab T-Agent does not control get nothing.
    const before = covers(c).length;
    chrome.webNavigation.onCommitted.fire({ tabId: c, frameId: 0, url: 'http://localhost/cover2' });
    chrome.webNavigation.onCommitted.fire({ tabId: c, frameId: 7, url: 'http://localhost/frame' });
    chrome.webNavigation.onCommitted.fire({ tabId: c, frameId: 0, url: 'chrome://settings' });
    chrome.webNavigation.onCommitted.fire({ tabId: 41, frameId: 0, url: 'http://localhost/41' });
    await settle();
    assert.deepEqual(covers(c).slice(before).map(x => [x.target.frameIds, x.immediate, x.state.on]), [[[0], true, true], [[7], true, true]]);
    assert.deepEqual(covers(41), [], 'a tab T-Agent does not control never has a cover');
    // The person's own tab, handed over: covered too ("including the tabs the person handed over"); Take back removes the cover.
    tabs.set(12, page(12, 1, { url: 'http://localhost/person2' }));
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'handover', tab_id: 12 }, { id: chrome.runtime.id }, resolve));
    await settle();
    assert(covers(12).some(x => x.state.on === true && x.target.allFrames), 'a handed tab is covered');
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'takeback', tab_id: 12 }, { id: chrome.runtime.id }, resolve));
    await settle();
    assert.equal(covers(12).at(-1).state.on, false, 'Take back removes the cover');
    assert(!session.covered.includes(11));
    // Handed over again: the cover is back; Take control of a handed tab lets it go like Take back does, with tab.released and tab.used.
    await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'handover', tab_id: 12 }, { id: chrome.runtime.id }, resolve));
    await settle();
    assert.equal(covers(12).at(-1).state.on, true, 'handed again: covered again');
    await message({ type: 'cover.take' }, tabs.get(12));
    await settle();
    assert.equal(covers(12).at(-1).state.on, false);
    assert.deepEqual(events('tab.released').at(-1), { tab_id: 12 });
    assert.equal(events('tab.used').at(-1).how, 'take-control');
    assert.equal((await dispatch('page.snapshot', { tab_id: 12 }).catch(e => e.message)).slice(0, 13), 'TAB_RELEASED:', 'the next command on it is told why');
    // Only the top frame of the sender's own tab counts, and only a controlled tab.
    await message({ type: 'cover.take' }, tabs.get(c), { frameId: 7 });
    assert(session.owned.includes(c), 'a message from an iframe is ignored');
    await message({ type: 'cover.take' }, tabs.get(41));
    assert(!session.owned.includes(41));
    // A replaced tab id: the cover goes onto the new id.
    const next = replace(c);
    chrome.tabs.onReplaced.fire(next, c);
    await settle();
    assert(covers(next).some(x => x.state.on === true), 'the new id is covered');
    assert(session.covered.includes(next) && !session.covered.includes(c));
    // An owned tab at a page that cannot be scripted has no cover (the web store, chrome://).
    const store = await open('http://localhost/store');
    await settle();
    tabs.get(store.tab_id).url = 'https://chromewebstore.google.com/detail/x';
    const n = covers(store.tab_id).length;
    chrome.webNavigation.onCommitted.fire({ tabId: store.tab_id, frameId: 0, url: 'https://chromewebstore.google.com/detail/x' });
    await settle();
    assert.equal(covers(store.tab_id).length, n, 'nothing is injected in a page that cannot be scripted');
    // The click point: the pill moves away from it (top frame only), and the screenshot hides the pill and shows it again.
    injected.length = 0;
    await dispatch('input.click', { tab_id: next, target: { x: 700, y: 560 } });
    assert(covers(next).some(x => x.state.avoid && x.state.avoid.x === 700 && x.state.avoid.y === 560 && x.target.frameIds?.[0] === 0), 'the pill is told the click point');
    injected.length = 0;
    await dispatch('page.screenshot', { tab_id: next });
    assert.deepEqual(covers(next).filter(x => typeof x.state.hidden === 'boolean').map(x => x.state.hidden), [true, false]);
    // Closing the tab forgets it.
    await dispatch('tabs.close', { tab_id: next });
    await settle();
    assert(!session.covered.includes(next));
    dropTab(store.tab_id);
    await settle();
  });

  // ---- The debugger of a short command is kept while the agent works on the tab ("The yellow bar" in docs/design/browser-extension.md) ----
  await t.test('a short debugger attach is kept for the agent\'s next commands and let go of after a quiet time', async () => {
    const realSet = global.setTimeout, realClear = global.clearTimeout;
    const quiet = [];
    // The quiet timer (KEEP_QUIET_MS, 30 s) is driven by hand; every other timer is the real one.
    global.setTimeout = (fn, ms, ...rest) => {
      if (ms !== 30000) return realSet(fn, ms, ...rest);
      const entry = { fn, cleared: false, fired: false };
      quiet.push(entry);
      return entry;
    };
    global.clearTimeout = handle => { if (quiet.includes(handle)) handle.cleared = true; else realClear(handle); };
    const live = () => quiet.filter(e => !e.cleared && !e.fired);
    const fire = async () => { const [entry] = live(); entry.fired = true; entry.fn(); await settle(); };
    const attaches = [], detaches = [];
    const realAttach = chrome.debugger.attach, realDetach = chrome.debugger.detach;
    chrome.debugger.attach = async source => { attaches.push(source.tabId); return realAttach(source); };
    chrome.debugger.detach = async source => { detaches.push(source.tabId); return realDetach(source); };
    const shot = id => dispatch('page.screenshot', { tab_id: id });
    try {
      const k = await open('http://localhost/keep');
      const id = k.tab_id;
      // Two commands in a row: one attach, no detach, one timer waiting (the second command pushed the first back).
      await shot(id);
      const first = live()[0];
      assert(first, 'the quiet timer runs after the command');
      await shot(id);
      assert.deepEqual(attaches, [id], 'attached once');
      assert.deepEqual(detaches, [], 'not detached after the command');
      assert(attached.has(id));
      assert(first.cleared && live().length === 1 && live()[0] !== first, 'a later command pushes the timer back');
      // A kept attach is no capture and answers no dialog by itself: page.dialog still sees it, without a second attach.
      await assert.rejects(dispatch('net.list', { tab_id: id }), /NOT_CAPTURING/);
      commands.length = 0;
      onEvent.fire({ tabId: id }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?', url: 'http://localhost/keep' });
      await settle();
      assert(!commands.some(c => c.method === 'Page.handleJavaScriptDialog'), 'not answered automatically');
      const status = await dispatch('page.dialog', { tab_id: id });
      assert.deepEqual([status.open, status.known, status.type, status.message], [true, true, 'confirm', 'Sure?']);
      assert.equal(status.automatic, undefined);
      assert.deepEqual(attaches, [id], 'the dialog check reused the attach');
      assert(attached.has(id) && !detaches.length, 'and left it attached');
      assert.equal(live().length, 1, 'one timer again');
      onEvent.fire({ tabId: id }, 'Page.javascriptDialogClosed', {});
      await settle();
      assert.equal((await dispatch('page.dialog', { tab_id: id })).open, false);
      // After the quiet time nothing else holds the debugger: it goes.
      await fire();
      assert.deepEqual(detaches, [id]);
      assert(!attached.has(id));
      // A manual capture takes over a kept attach: no timer detaches it.
      await shot(id);
      assert.deepEqual(attaches, [id, id], 'attached again for the next command');
      await dispatch('net.start', { tab_id: id });
      assert.equal(live().length, 0, 'the timer is gone');
      assert.deepEqual((await dispatch('net.list', { tab_id: id })).requests, []);
      await dispatch('net.stop', { tab_id: id });
      assert(!attached.has(id), 'net stop detaches');
      // Chrome says the debugger left (Cancel on the bar, DevTools): the state and the timer go, and the next command attaches again.
      await shot(id);
      assert(attached.has(id) && live().length === 1);
      attached.delete(id);
      onDetach.fire({ tabId: id }, 'canceled_by_user');
      await settle();
      assert.equal(live().length, 0, 'the timer is cancelled');
      const before = attaches.length;
      await shot(id);
      assert.equal(attaches.length, before + 1, 'the next command attaches again');
      // The tab closes: the debugger goes at once, with its timer.
      assert.equal(live().length, 1);
      await dispatch('tabs.close', { tab_id: id });
      await settle();
      assert(!attached.has(id), 'detached with the tab');
      assert.equal(live().length, 0);
      assert(detaches.includes(id));
    } finally {
      global.setTimeout = realSet;
      global.clearTimeout = realClear;
      chrome.debugger.attach = realAttach;
      chrome.debugger.detach = realDetach;
    }
  });
});
