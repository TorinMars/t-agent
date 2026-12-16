// The care of T-Agent's browser tabs ("Closing T-Agent's tabs" in docs/design/browser-extension.md): services/browser-tab-care.js with a fake
// clock, then through the bridge (services/browser-bridge.js) with a fake extension: tabs per terminal, the close 2 minutes after a turn ended,
// a new command cancelling it, a closed terminal, 30 minutes idle, keep and the person's tabs never closed, closes due while offline sent on
// reconnect, tabs adopted from the hello, an old extension left alone, and the reload request for an older unpacked extension only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTabCare, TURN_END_IDLE_MS, IDLE_MS, CLOSE_RETRY_MS, MAX_CLOSE_TRIES } = require('../services/browser-tab-care');
const { bridgeServer, fakeExtension, openSocket, waitFor, FEATURES } = require('./helpers/fake-browser-ext');
const { newerVersion, folderVersion } = require('../services/browser-bridge');

const MIN = 60_000;
function fakeClock(start = 1_000_000) {
  let time = start;
  const timers = new Set();
  return {
    now: () => time,
    setTimer(fn, ms) { const timer = { at: time + ms, fn }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...timers].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        time = next.at;
        timers.delete(next);
        next.fn();
      }
      time = end;
    },
    count: () => timers.size,
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const A = { task_id: 7, terminal_id: 'default' };
const B = { task_id: 7, terminal_id: 't2' };

function careWith({ fail = null } = {}) {
  const clock = fakeClock();
  const closed = [];
  const care = createTabCare({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    close: async (browserId, tabId) => {
      if (fail && fail(browserId, tabId)) throw Object.assign(new Error('offline'), { code: 'BROWSER_NOT_CONNECTED' });
      closed.push(`${browserId}:${tabId}`);
    },
  });
  return { clock, closed, care };
}

test('a turn end closes the terminal\'s tabs once they had no command for 2 minutes; a new command cancels it', async () => {
  const { clock, closed, care } = careWith();
  care.noteTab('br', 1, { context: A });
  care.noteTab('br', 2, { context: B });
  clock.advance(30_000);
  care.turnEnded(A);
  clock.advance(TURN_END_IDLE_MS - 30_000 - 1);
  await flush();
  assert.deepEqual(closed, [], 'not before 2 minutes after the last command');
  clock.advance(1);
  await flush();
  assert.deepEqual(closed, ['br:1'], 'only the tabs of that terminal');

  // A tab idle for longer than 2 minutes closes at the turn end itself.
  care.noteTab('br', 3, { context: A });
  clock.advance(3 * MIN);
  care.turnEnded(A);
  await flush();
  assert.deepEqual(closed, ['br:1', 'br:3']);

  // A new command on the tab after the turn end cancels the close until the next turn end.
  care.noteTab('br', 4, { context: A });
  care.turnEnded(A);
  clock.advance(MIN);
  care.noteTab('br', 4, { context: A });
  clock.advance(5 * MIN);
  await flush();
  assert.ok(!closed.includes('br:4'), 'cancelled');
  care.turnEnded(A);
  clock.advance(TURN_END_IDLE_MS);
  await flush();
  assert.ok(closed.includes('br:4'));
  // The tab used by another terminal last belongs to that one.
  care.noteTab('br', 5, { context: A });
  care.noteTab('br', 5, { context: B });
  care.turnEnded(A);
  clock.advance(TURN_END_IDLE_MS);
  await flush();
  assert.ok(!closed.includes('br:5'));
});

test('a closed terminal closes its tabs at once; any tab closes after 30 minutes without a command', async () => {
  const { clock, closed, care } = careWith();
  care.noteTab('br', 1, { context: A });
  care.noteTab('br', 2, { context: A });
  care.noteTab('br', 3, { context: B });
  care.terminalEnded(A);
  await flush();
  assert.deepEqual(closed.sort(), ['br:1', 'br:2']);
  clock.advance(IDLE_MS - 1);
  await flush();
  assert.ok(!closed.includes('br:3'));
  clock.advance(1);
  await flush();
  assert.ok(closed.includes('br:3'), '30 minutes idle');
  care.noteTab('br', 4); // no terminal (a command without one, or adopted)
  clock.advance(IDLE_MS);
  await flush();
  assert.ok(closed.includes('br:4'));
  assert.equal(clock.count(), 0, 'no timer left');
});

test('keep, handed tabs and tabs the person used are never closed', async () => {
  const { clock, closed, care } = careWith();
  care.noteTab('br', 1, { context: A, keep: true });
  care.noteTab('br', 2, { context: A, how: 'handed' });
  care.noteTab('br', 3, { context: A });
  care.forget('br', 3); // tab.used: the person's now
  care.noteTab('br', 4, { context: A });
  care.keep('br', 4); // tab.used with kept (a recorded tab the person used)
  care.turnEnded(A);
  care.terminalEnded(A);
  clock.advance(2 * IDLE_MS);
  await flush();
  assert.deepEqual(closed, []);
  assert.equal(care.snapshot().tabs.filter(tab => tab.keep).length, 2);
  assert.ok(!care.snapshot().tabs.some(tab => tab.tab_id === 2 || tab.tab_id === 3));
});

test('a tab a recorded tab opened gets the opener\'s terminal and closes on its turn end; without an opener entry only idle applies', async () => {
  const { clock, closed, care } = careWith();
  care.noteTab('br', 1, { context: A });
  care.noteTab('br', 5, { context: A, keep: true });
  care.noteTab('br', 6, { context: A, how: 'handed' }); // a handed opener has no entry
  clock.advance(MIN);
  care.opened('br', 2, 1);
  care.opened('br', 3, 5);
  care.opened('br', 4, 6);
  care.opened('br', 7, null);
  const entries = Object.fromEntries(care.snapshot().tabs.map(tab => [tab.tab_id, [tab.terminal, tab.keep]]));
  assert.deepEqual([entries[2], entries[3], entries[4], entries[7]], [['7:default', false], ['7:default', false], [null, false], [null, false]], 'the opener\'s terminal, never its keep');
  care.turnEnded(A);
  clock.advance(TURN_END_IDLE_MS);
  await flush();
  assert.deepEqual(closed.sort(), ['br:1', 'br:2', 'br:3'], 'the opened tabs close with their opener\'s turn end; the kept opener stays');
  clock.advance(IDLE_MS);
  await flush();
  assert.deepEqual(closed.sort(), ['br:1', 'br:2', 'br:3', 'br:4', 'br:7'], 'no opener entry: after 30 minutes idle');
  // An opener whose turn already ended: the opened tab closes 2 minutes after it opened.
  care.noteTab('br', 10, { context: B });
  care.turnEnded(B);
  clock.advance(MIN);
  care.opened('br', 11, 10);
  care.forget('br', 10); // the person used the opener
  clock.advance(TURN_END_IDLE_MS);
  await flush();
  assert.ok(closed.includes('br:11') && !closed.includes('br:10'));
});

test('a close due while the browser is offline waits and is sent when it connects; owned tabs of the hello are adopted', async () => {
  let offline = true;
  const { clock, closed, care } = careWith({ fail: () => offline });
  care.noteTab('br', 1, { context: A });
  care.noteTab('br', 2, { context: A });
  care.noteTab('br', 9, { context: A });
  care.terminalEnded(A);
  await flush();
  assert.deepEqual(closed, []);
  assert.deepEqual(care.snapshot().pending.br.sort(), [1, 2, 9]);
  offline = false;
  // The extension still owns 1 and 2 (9 is gone), and 5 that this server did not know (it restarted), kept 6.
  care.connected('br', [{ tab_id: 1 }, { tab_id: 2 }, { tab_id: 5 }, { tab_id: 6, keep: true }]);
  await flush();
  assert.deepEqual(closed.sort(), ['br:1', 'br:2']);
  assert.deepEqual(care.snapshot().tabs.map(tab => [tab.tab_id, tab.keep]).sort(), [[5, false], [6, true]]);
  clock.advance(IDLE_MS);
  await flush();
  assert.ok(closed.includes('br:5') && !closed.includes('br:6'), 'an adopted tab closes after 30 minutes idle');
  // An old extension's hello has no owned_tabs: the pending closes are still sent.
  offline = true;
  care.noteTab('br2', 3, { context: B });
  care.terminalEnded(B);
  await flush();
  offline = false;
  care.connected('br2', null);
  await flush();
  assert.ok(closed.includes('br2:3'));
});

test('through the bridge: tabs per terminal, turn end and terminal end close them with auto, keep and the person\'s tabs stay, pending closes on reconnect', async () => {
  const clock = fakeClock();
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { tabCareOptions: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer } } });
  try {
    const { token, browser_id: browserId } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    let next = 40;
    const handler = (method, params) => {
      if (method === 'tabs.open') return { tab: { tab_id: next++, url: params.url, how: 'group', ...(params.keep ? { keep: true } : {}) } };
      if (method === 'tabs.close') return {};
      return { ok: true };
    };
    let ext = await fakeExtension(wsUrl, token, { handler, features: [...FEATURES, 'close.auto'], version: '1.0.5' });
    const a = await bridge.command('tabs.open', { url: 'https://a.test/' }, { context: A });
    const b = await bridge.command('tabs.open', { url: 'https://b.test/', keep: true }, { context: A });
    const c = await bridge.command('tabs.open', { url: 'https://c.test/' }, { context: B });
    const d = await bridge.command('tabs.open', { url: 'https://d.test/' }, { context: A });
    assert.deepEqual(bridge.tabCare().tabs.map(tab => [tab.tab_id, tab.terminal, tab.keep]), [[a.tab.tab_id, '7:default', false], [b.tab.tab_id, '7:default', true], [c.tab.tab_id, '7:t2', false], [d.tab.tab_id, '7:default', false]]);
    ext.event('tab.used', { tab_id: d.tab.tab_id, how: 'activated' });
    await waitFor(() => bridge.tabCare().tabs.length === 3);

    bridge.turnEnded(A);
    clock.advance(TURN_END_IDLE_MS);
    await waitFor(() => ext.commands.some(cmd => cmd.method === 'tabs.close'));
    const closes = () => ext.commands.filter(cmd => cmd.method === 'tabs.close').map(cmd => cmd.params);
    assert.deepEqual(closes(), [{ tab_id: a.tab.tab_id, auto: true }], 'only the idle tab of that terminal; never the kept one or the person\'s');
    await waitFor(() => !bridge.tabCare().tabs.some(tab => tab.tab_id === a.tab.tab_id));

    // Offline when terminal t2 closes: the close waits for the reconnect.
    ext.close();
    await waitFor(() => !bridge.connected());
    bridge.terminalEnded(B);
    await waitFor(() => (bridge.tabCare().pending[browserId] || []).length === 1);
    ext = await fakeExtension(wsUrl, token, { handler, features: [...FEATURES, 'close.auto'], version: '1.0.5' });
    await waitFor(() => ext.commands.some(cmd => cmd.method === 'tabs.close'));
    assert.deepEqual(ext.commands.filter(cmd => cmd.method === 'tabs.close').map(cmd => cmd.params), [{ tab_id: c.tab.tab_id, auto: true }]);
    assert.deepEqual(bridge.tabCare().pending, {});
    ext.close();
    await waitFor(() => !bridge.connected());

    // An extension before 1.0.5 (no close.auto): nothing is tracked or closed.
    const old = await fakeExtension(wsUrl, token, { handler, features: FEATURES, version: '1.0.4' });
    const before = bridge.tabCare().tabs.length;
    await bridge.command('tabs.open', { url: 'https://e.test/' }, { context: A });
    assert.equal(bridge.tabCare().tabs.length, before);
    old.close();
  } finally { await close(); }
});

test('the result envelope\'s tab ties every command to its terminal; tabs.close and TAB_NOT_FOUND forget the tab', async () => {
  const clock = fakeClock();
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { tabCareOptions: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer } } });
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    const ext = await fakeExtension(wsUrl, token, { features: [...FEATURES, 'close.auto'], version: '1.0.5' });
    // A hand-written answer with the envelope, as background.js sends it.
    ext.ws.removeAllListeners('message');
    ext.ws.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type !== 'cmd') return;
      ext.commands.push(message);
      const tab = { tab_id: message.params.tab_id ?? 70, how: message.params.tab_id === 71 ? 'handed' : 'group' };
      if (message.params.tab_id === 72) return ext.send({ type: 'result', id: message.id, ok: false, error: { code: 'TAB_NOT_FOUND', message: 'gone' }, tab });
      return ext.send({ type: 'result', id: message.id, ok: true, result: {}, tab });
    });
    await bridge.command('page.snapshot', {}, { context: A });
    await bridge.command('page.snapshot', { tab_id: 71 }, { context: A });
    await bridge.command('input.click', { tab_id: 72 }, { context: B }).catch(() => {});
    assert.deepEqual(bridge.tabCare().tabs.map(tab => [tab.tab_id, tab.terminal]), [[70, '7:default']], 'the handed tab and the gone tab are not cared for');
    await bridge.command('tabs.close', { tab_id: 70 }, { context: A });
    assert.deepEqual(bridge.tabCare().tabs, []);
    ext.close();
  } finally { await close(); }
});

test('reload request: only for an unpacked extension older than the folder, at most once per version in 10 minutes, at most 3 times', async () => {
  let clock = 5_000_000;
  let latest = '1.0.5';
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { now: () => clock, extensionVersion: () => latest } });
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    const hello = async (version, installType) => {
      const socket = await openSocket(wsUrl);
      socket.ws.send(JSON.stringify({ type: 'hello', token, version, protocol: 1, browser: { name: 'Chrome' }, methods: [], features: FEATURES, ...(installType ? { install_type: installType } : {}) }));
      await waitFor(() => socket.messages.length >= 1);
      await new Promise(resolve => setTimeout(resolve, 30));
      socket.ws.close();
      await socket.closed;
      return socket.messages.filter(message => message.type === 'reload');
    };
    assert.deepEqual(await hello('1.0.2', 'development'), [{ type: 'reload', version: '1.0.5' }]);
    assert.deepEqual(await hello('1.0.2', 'development'), [], 'not again within 10 minutes');
    clock += 10 * MIN;
    assert.equal((await hello('1.0.2', 'development')).length, 1, 'again after 10 minutes');
    clock += 10 * MIN;
    assert.equal((await hello('1.0.2', 'development')).length, 1);
    clock += 10 * MIN;
    assert.deepEqual(await hello('1.0.2', 'development'), [], 'after 3 tries for the same version the folder is not this one: no more');
    assert.deepEqual(await hello('1.0.5', 'development'), [], 'up to date');
    assert.deepEqual(await hello('1.0.6', 'development'), [], 'newer than the folder');
    assert.deepEqual(await hello('1.0.3', 'normal'), [], 'installed from a store: never');
    assert.deepEqual(await hello('1.0.3'), [], 'an extension that does not say how it was installed (before 1.0.5)');
    latest = '1.0.7';
    assert.equal((await hello('1.0.2', 'development')).length, 1, 'a newer folder version is asked again');
    assert.equal(bridge.status().extension_version, '1.0.7');
  } finally { await close(); }
  assert.equal(newerVersion('1.0.10', '1.0.9'), true);
  assert.equal(newerVersion('1.0.5', '1.0.5'), false);
  assert.equal(newerVersion('x', '1.0.0'), false);
  assert.equal(folderVersion(), require('../extensions/chrome/manifest.json').version);
});

// ── Tab ownership (extension 1.0.9, "Tab ownership" in docs/design/browser-extension.md) ──

test('tab.replaced moves the entry to the new id with its terminal, keep, turn state, pending close and last tab; a tab that closed a moment ago too', async () => {
  const { clock, closed, care } = careWith();
  care.noteTab('br', 1, { context: A });
  care.noteTab('br', 3, { context: A, keep: true });
  clock.advance(30_000);
  care.turnEnded(A);
  care.replaced('br', 1, 2);
  care.replaced('br', 3, 4);
  assert.deepEqual(care.snapshot().tabs.map(tab => [tab.tab_id, tab.terminal, tab.keep, tab.turn_ended]).sort(), [[2, '7:default', false, true], [4, '7:default', true, false]]);
  assert.equal(care.lastTabOf('br', A), 4, 'the terminal\'s last tab follows');
  clock.advance(TURN_END_IDLE_MS - 30_000);
  await flush();
  assert.deepEqual(closed, ['br:2'], 'the timer of the old entry moved: the new id closes on the turn end, the kept one never');
  care.replaced('br', 99, 100); // unknown: nothing happens
  assert.equal(care.snapshot().tabs.length, 1);

  // A close waiting for the browser moves with the id.
  let offline = true;
  const second = careWith({ fail: () => offline });
  second.care.noteTab('br', 1, { context: A });
  second.care.terminalEnded(A);
  await flush();
  assert.deepEqual(second.care.snapshot().pending.br, [1]);
  second.care.replaced('br', 1, 2);
  assert.deepEqual(second.care.snapshot().pending.br, [2]);
  offline = false;
  second.care.connected('br', null);
  await flush();
  assert.deepEqual(second.closed, ['br:2']);

  // onRemoved first: tab.closed forgot the entry, tab.replaced a moment later brings it back; a plain forget (the person used it) does not.
  const third = careWith();
  third.care.noteTab('br', 5, { context: B });
  third.care.forget('br', 5, { closed: true });
  assert.equal(third.care.snapshot().tabs.length, 0);
  third.care.replaced('br', 5, 6);
  assert.deepEqual(third.care.snapshot().tabs.map(tab => [tab.tab_id, tab.terminal]), [[6, '7:t2']]);
  third.care.noteTab('br', 7, { context: B });
  third.care.forget('br', 7);
  third.care.replaced('br', 7, 8);
  assert.ok(!third.care.snapshot().tabs.some(tab => tab.tab_id === 8), 'a tab the person used stays theirs');
  third.care.noteTab('br', 9, { context: B });
  third.care.forget('br', 9, { closed: true });
  third.clock.advance(11_000);
  third.care.replaced('br', 9, 10);
  assert.ok(!third.care.snapshot().tabs.some(tab => tab.tab_id === 10), 'too late: the tomb is gone');
});

test('lastTabOf: per terminal and browser, only a tab the care still has (a handed one counts), gone with forget and the terminal', () => {
  const { care } = careWith();
  care.noteTab('br', 1, { context: A });
  care.noteTab('br', 2, { context: B });
  care.noteTab('other', 3, { context: A });
  assert.equal(care.lastTabOf('br', A), 1);
  assert.equal(care.lastTabOf('br', B), 2, 'no cross-talk between terminals');
  assert.equal(care.lastTabOf('other', A), 3, 'per browser');
  assert.equal(care.lastTabOf('br', { task_id: 7, terminal_id: 't3' }), null, 'a terminal without a tab has none');
  assert.equal(care.lastTabOf('br', {}), null);
  assert.equal(care.lastTabOf('br', null), null);
  care.noteTab('br', 4, { context: A, how: 'handed' });
  assert.equal(care.lastTabOf('br', A), 4);
  care.noteTab('br', 5, { context: A });
  assert.equal(care.lastTabOf('br', A), 5, 'the latest');
  care.forget('br', 5);
  assert.equal(care.lastTabOf('br', A), null, 'a tab the care no longer has is not offered');
  care.noteTab('br', 6, { context: A });
  care.terminalEnded(A);
  assert.equal(care.lastTabOf('br', A), null);
  assert.equal(care.lastTabOf('br', B), 2);
});

test('a close the page refused (TAB_NOT_CLOSED) keeps the entry and is tried again a bounded number of times; a command resets it; adopted tabs have no terminal', async () => {
  const clock = fakeClock();
  const attempts = [];
  let refuse = 2;
  const care = createTabCare({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    close: async (browserId, tabId) => {
      attempts.push(`${browserId}:${tabId}`);
      if (refuse-- > 0) throw Object.assign(new Error('The page did not close'), { code: 'TAB_NOT_CLOSED' });
    },
  });
  care.noteTab('br', 1, { context: A });
  care.terminalEnded(A);
  await flush();
  assert.deepEqual(attempts, ['br:1']);
  const kept = care.snapshot().tabs.find(tab => tab.tab_id === 1);
  assert.ok(kept && kept.close_tries === 1 && kept.retry_at, 'the entry is kept with its retry');
  assert.equal(kept.terminal, '7:default');
  clock.advance(CLOSE_RETRY_MS - 1);
  await flush();
  assert.equal(attempts.length, 1, 'not before the retry time');
  clock.advance(1);
  await flush();
  assert.equal(attempts.length, 2);
  clock.advance(CLOSE_RETRY_MS);
  await flush();
  assert.equal(attempts.length, 3);
  assert.ok(!care.snapshot().tabs.some(tab => tab.tab_id === 1), 'closed on the third try');

  // Never ending refusals: at most MAX_CLOSE_TRIES tries, then the tab is left alone.
  refuse = Infinity;
  attempts.length = 0;
  care.noteTab('br', 2, { context: A });
  care.terminalEnded(A);
  for (let i = 0; i < MAX_CLOSE_TRIES + 3; i += 1) { await flush(); clock.advance(CLOSE_RETRY_MS); }
  await flush();
  assert.equal(attempts.length, MAX_CLOSE_TRIES);
  assert.ok(!care.snapshot().tabs.some(tab => tab.tab_id === 2));

  // A new command on the tab while it waits for the retry: the usual rules apply again.
  attempts.length = 0;
  care.noteTab('br', 3, { context: A });
  care.terminalEnded(A);
  await flush();
  assert.ok(care.snapshot().tabs.find(tab => tab.tab_id === 3).retry_at);
  care.noteTab('br', 3, { context: A });
  const entry = care.snapshot().tabs.find(tab => tab.tab_id === 3);
  assert.ok(entry && !entry.retry_at && !entry.close_tries);
  clock.advance(CLOSE_RETRY_MS);
  await flush();
  assert.equal(attempts.length, 1, 'no retry after a command');

  // tab.adopted: cared for without a terminal, closed after the idle time; a tab the care already has is left as it is.
  care.noteTab('br', 20, { context: B });
  care.adopted('br', 20);
  care.adopted('br', 21);
  const rows = Object.fromEntries(care.snapshot().tabs.map(tab => [tab.tab_id, tab.terminal]));
  assert.equal(rows[20], '7:t2');
  assert.equal(rows[21], null);
  attempts.length = 0;
  refuse = 0;
  clock.advance(IDLE_MS);
  await flush();
  assert.ok(attempts.includes('br:21'));
});

// A hand-written extension that answers with the result envelope's `tab`, as background.js does. `guess` is the tab it picks itself when the
// command names none (the person's active tab, or the only one).
function envelopeExtension(ext, { guess = 99, refuseClose = () => false } = {}) {
  ext.ws.removeAllListeners('message');
  ext.ws.on('message', data => {
    const message = JSON.parse(data.toString());
    if (message.type !== 'cmd') return;
    ext.commands.push(message);
    const tab = { tab_id: message.params.tab_id ?? guess, how: 'group', url: `https://t${message.params.tab_id ?? guess}.test/` };
    if (message.method === 'tabs.close' && refuseClose(message.params)) return ext.send({ type: 'result', id: message.id, ok: false, error: { code: 'TAB_NOT_CLOSED', message: 'The page did not close' }, tab });
    if (message.method === 'tabs.list') return ext.send({ type: 'result', id: message.id, ok: true, result: { tabs: [] } });
    if (message.method === 'tabs.open') {
      const opened = { ...tab, tab_id: 60 + ext.commands.length };
      return ext.send({ type: 'result', id: message.id, ok: true, result: { tab: opened }, tab: opened });
    }
    return ext.send({ type: 'result', id: message.id, ok: true, result: {}, tab });
  });
}

test('through the bridge: tab.replaced moves the care entry, tab.adopted adds one, a refused close is retried', async () => {
  const clock = fakeClock();
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { tabCareOptions: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer } } });
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    let refusals = 2;
    const ext = await fakeExtension(wsUrl, token, { features: [...FEATURES, 'close.auto', 'tab.replaced', 'tab.adopted'], version: '1.0.9' });
    envelopeExtension(ext, { refuseClose: () => refusals-- > 0 });
    await bridge.command('input.click', { tab_id: 70 }, { context: A });
    ext.event('tab.replaced', { from: 70, to: 80 });
    await waitFor(() => bridge.tabCare().tabs.some(tab => tab.tab_id === 80));
    assert.deepEqual(bridge.tabCare().tabs.map(tab => [tab.tab_id, tab.terminal]), [[80, '7:default']]);
    assert.ok(bridge.status().browsers[0].recent_events.some(event => event.event === 'tab.replaced' && event.tab_id === 80 && event.from === 70));
    // The next command without a tab goes to the new id.
    await bridge.command('page.snapshot', {}, { context: A });
    assert.equal(ext.commands.at(-1).params.tab_id, 80);

    // The turn ends: the close names the new id; the page refuses it twice (a beforeunload prompt) and the entry stays until it works.
    bridge.turnEnded(A);
    clock.advance(TURN_END_IDLE_MS);
    await waitFor(() => ext.commands.filter(cmd => cmd.method === 'tabs.close').length === 1);
    assert.deepEqual(ext.commands.filter(cmd => cmd.method === 'tabs.close')[0].params, { tab_id: 80, auto: true });
    await waitFor(() => bridge.tabCare().tabs.some(tab => tab.tab_id === 80 && tab.close_tries === 1));
    clock.advance(CLOSE_RETRY_MS);
    await waitFor(() => ext.commands.filter(cmd => cmd.method === 'tabs.close').length === 2);
    await waitFor(() => bridge.tabCare().tabs.some(tab => tab.tab_id === 80 && tab.close_tries === 2));
    clock.advance(CLOSE_RETRY_MS);
    await waitFor(() => ext.commands.filter(cmd => cmd.method === 'tabs.close').length === 3);
    await waitFor(() => !bridge.tabCare().tabs.some(tab => tab.tab_id === 80));

    // An adopted tab closes after 30 minutes without a command.
    ext.event('tab.adopted', { tab_id: 90 });
    await waitFor(() => bridge.tabCare().tabs.some(tab => tab.tab_id === 90 && tab.terminal === null));
    clock.advance(IDLE_MS);
    await waitFor(() => ext.commands.some(cmd => cmd.method === 'tabs.close' && cmd.params.tab_id === 90));
    ext.close();
  } finally { await close(); }
});

test('through the bridge: a command without a tab goes to the terminal\'s last tab; used_tab says when it was not the one before; tabs.list and tabs.open get none', async () => {
  const { bridge, wsUrl, close } = await bridgeServer();
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    const ext = await fakeExtension(wsUrl, token, { features: [...FEATURES, 'close.auto'], version: '1.0.9' });
    envelopeExtension(ext, { guess: 99 });
    const C = { task_id: 7, terminal_id: 't3' };
    await bridge.command('input.click', { tab_id: 70 }, { context: A });
    await bridge.command('input.click', { tab_id: 71 }, { context: B });
    const lastParams = () => ext.commands.at(-1).params;
    const sameA = await bridge.command('page.snapshot', {}, { context: A });
    assert.equal(lastParams().tab_id, 70, 'terminal A goes to its own tab');
    assert.deepEqual(sameA.used_tab, { tab_id: 70, implicit: true, switched: false, url: 'https://t70.test/' });
    const sameB = await bridge.command('page.snapshot', {}, { context: B });
    assert.equal(lastParams().tab_id, 71, 'terminal B goes to its own: no cross-talk');
    assert.equal(sameB.used_tab.switched, false);
    // A terminal without a tab sends none: the extension picks, and the answer says it was a switch.
    const fresh = await bridge.command('page.snapshot', {}, { context: C });
    assert.equal(lastParams().tab_id, undefined);
    assert.deepEqual(fresh.used_tab, { tab_id: 99, implicit: true, switched: true, url: 'https://t99.test/' });
    // That tab is now this terminal's: the next command without one names it.
    await bridge.command('page.snapshot', {}, { context: C });
    assert.equal(lastParams().tab_id, 99);
    // An explicit tab is used as given and carries no used_tab.
    const named = await bridge.command('page.snapshot', { tab_id: 71 }, { context: A });
    assert.equal(lastParams().tab_id, 71);
    assert.equal(named.used_tab, undefined);
    // Methods without a tab never get one; neither does record.stop by recording id.
    await bridge.command('tabs.list', {}, { context: A });
    assert.equal(lastParams().tab_id, undefined);
    await bridge.command('record.stop', { recording_id: 'rec_x' }, { context: A }).catch(() => {});
    assert.equal(lastParams().tab_id, undefined);
    const opened = await bridge.command('tabs.open', { url: 'https://x.test/' }, { context: A });
    assert.equal(lastParams().tab_id, undefined);
    assert.equal(opened.used_tab, undefined);
    // The tab the terminal opened is its last one now.
    await bridge.command('page.snapshot', {}, { context: A });
    assert.equal(lastParams().tab_id, opened.tab.tab_id);
    // A tab that closed is not offered any more.
    ext.event('tab.closed', { tab_id: opened.tab.tab_id });
    await waitFor(() => !bridge.tabCare().tabs.some(tab => tab.tab_id === opened.tab.tab_id));
    const after = await bridge.command('page.snapshot', {}, { context: A });
    assert.equal(lastParams().tab_id, undefined);
    assert.equal(after.used_tab.switched, true);
    // No terminal (a caller of the bridge itself): nothing filled, nothing added.
    const bare = await bridge.command('page.snapshot', {}, {});
    assert.equal(lastParams().tab_id, undefined);
    assert.equal(bare.used_tab, undefined);
    // An extension before 1.0.5 is not cared for: no tab is filled in.
    ext.close();
    await waitFor(() => !bridge.connected());
    const old = await fakeExtension(wsUrl, token, { features: FEATURES, version: '1.0.4' });
    envelopeExtension(old, { guess: 5 });
    const answer = await bridge.command('page.snapshot', {}, { context: A });
    assert.equal(old.commands.at(-1).params.tab_id, undefined);
    assert.equal(answer.used_tab, undefined);
    old.close();
  } finally { await close(); }
});

// ── Released tabs (extension 1.2.1, feature tab.released): "Tab ownership" in docs/design/browser-extension.md ──

test('tab.used keeps how, host and since_command_ms (bad values dropped); the care remembers the terminal\'s released tab for 10 minutes', async () => {
  const clock = fakeClock();
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { tabCareOptions: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer } } });
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    const ext = await fakeExtension(wsUrl, token, { features: [...FEATURES, 'close.auto', 'tab.released'], version: '1.2.1' });
    const recent = () => bridge.status().browsers[0].recent_events;
    ext.event('tab.used', { tab_id: 5, how: 'activated', host: 'passwords.google.com', since_command_ms: 2300 });
    ext.event('tab.used', { tab_id: 6, how: 'input', host: 'a.test', since_command_ms: null });
    ext.event('tab.used', { tab_id: 7, how: 'ungrouped', host: 'a.test/path?q=1', since_command_ms: -5 });
    ext.event('tab.used', { tab_id: 8, how: 'bogus', host: 42, since_command_ms: 'soon', surprise: { nested: true } });
    ext.event('tab.used', { tab_id: 9, how: 'input', host: 'rec.test', since_command_ms: 10, kept: true });
    // Extension 1.6.0: the person pressed Take control on the cover.
    ext.event('tab.used', { tab_id: 10, how: 'take-control', host: 'shop.test', since_command_ms: 1200 });
    await waitFor(() => recent().length === 6);
    const byTab = Object.fromEntries(recent().map(event => [event.tab_id, event]));
    assert.deepEqual([byTab[5].how, byTab[5].host, byTab[5].since_command_ms], ['activated', 'passwords.google.com', 2300]);
    assert.deepEqual([byTab[6].how, byTab[6].host, byTab[6].since_command_ms], ['input', 'a.test', null]);
    assert.deepEqual([byTab[7].how, byTab[7].host, byTab[7].since_command_ms], ['ungrouped', undefined, undefined], 'a path or query is not a host; a negative time is dropped');
    assert.deepEqual([byTab[8].how, byTab[8].host, byTab[8].since_command_ms, byTab[8].surprise], [undefined, undefined, undefined, undefined], 'unknown values and fields are dropped');
    assert.equal(byTab[9].kept, true);
    assert.deepEqual([byTab[10].how, byTab[10].host, byTab[10].since_command_ms], ['take-control', 'shop.test', 1200]);
    ext.close();
  } finally { await close(); }
});

test('a command on a tab the person used: the terminal\'s last tab is named to the extension (TAB_RELEASED, 409); a closed tab, an old extension and 10 minutes later are not', async () => {
  const clock = fakeClock();
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { tabCareOptions: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer } } });
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    const released = new Map();
    let next = 40;
    // The extension's answers: a released tab (named, or the one it would find) is TAB_RELEASED, a tab it does not know is TAB_NOT_FOUND.
    const handler = (method, params) => {
      if (method === 'tabs.open') return { tab: { tab_id: next++, url: params.url, how: 'group' } };
      if (params.tab_id !== undefined && released.has(params.tab_id)) throw Object.assign(new Error(released.get(params.tab_id) || 'The person used this tab (activated, 4s ago), so T-Agent let go of it'), { code: 'TAB_RELEASED' });
      if (params.tab_id === undefined) throw Object.assign(new Error('No controllable tab'), { code: 'TAB_NOT_FOUND' });
      return { ok: true, tab: { tab_id: params.tab_id, how: 'group' } };
    };
    const ext = await fakeExtension(wsUrl, token, { handler, features: [...FEATURES, 'close.auto', 'tab.released'], version: '1.2.1' });
    const used = (await bridge.command('tabs.open', { url: 'https://a.test/' }, { context: A })).tab.tab_id;
    const closedTab = (await bridge.command('tabs.open', { url: 'https://b.test/' }, { context: B })).tab.tab_id;
    released.set(used, null);
    ext.event('tab.used', { tab_id: used, how: 'activated', host: 'a.test', since_command_ms: 900 });
    ext.event('tab.closed', { tab_id: closedTab });
    await waitFor(() => bridge.tabCare().tabs.length === 0);
    // T5: no --tab: the terminal's last tab was let go of, so the extension is asked about that tab and says why.
    const err = await bridge.command('page.snapshot', {}, { context: A }).then(() => null, error => error);
    assert.equal(ext.commands.at(-1).params.tab_id, used);
    assert.deepEqual([err.code, err.status], ['TAB_RELEASED', 409]);
    assert.match(err.message, /^The person used this tab \(activated, \d+s ago\), so T-Agent let go of it$/);
    // T4: --tab names it.
    const named = await bridge.command('page.snapshot', { tab_id: used }, { context: B }).then(() => null, error => error);
    assert.equal(named.code, 'TAB_RELEASED');
    // A tab that really closed stays TAB_NOT_FOUND, and no tab is guessed for it.
    const gone = await bridge.command('page.snapshot', {}, { context: B }).then(() => null, error => error);
    assert.equal(ext.commands.at(-1).params.tab_id, undefined);
    assert.equal(gone.code, 'TAB_NOT_FOUND');
    assert.deepEqual([gone.status], [404]);
    // The tab was handed over again and a command used it: it is the terminal's last tab, no longer "released".
    released.delete(used);
    await bridge.command('page.snapshot', { tab_id: used }, { context: A });
    assert.equal(bridge.tabCare().tabs.some(tab => tab.tab_id === used), true);
    // 10 minutes later the bridge no longer names a released tab (the extension forgot it as well).
    released.set(used, 'The person took control of this tab, so T-Agent let go of it');
    ext.event('tab.used', { tab_id: used, how: 'take-control', host: 'a.test', since_command_ms: 5 });
    await waitFor(() => !bridge.tabCare().tabs.some(tab => tab.tab_id === used));
    // Take control: the terminal's next command without --tab is named to the extension, which answers with the take-control text.
    const took = await bridge.command('page.snapshot', {}, { context: A }).then(() => null, error => error);
    assert.equal(ext.commands.at(-1).params.tab_id, used);
    assert.deepEqual([took.code, took.status, took.message], ['TAB_RELEASED', 409, 'The person took control of this tab, so T-Agent let go of it']);
    clock.advance(10 * MIN + 1000);
    await bridge.command('page.snapshot', {}, { context: A }).catch(() => {});
    assert.equal(ext.commands.at(-1).params.tab_id, undefined);
    ext.close();
    await waitFor(() => !bridge.connected());

    // T10: an extension without the feature: nothing is added, and the same events are stored and understood as before.
    const old = await fakeExtension(wsUrl, token, { handler, features: [...FEATURES, 'close.auto'], version: '1.2.0' });
    const kept = (await bridge.command('tabs.open', { url: 'https://c.test/' }, { context: A })).tab.tab_id;
    old.event('tab.used', { tab_id: kept, how: 'activated' });
    await waitFor(() => bridge.tabCare().tabs.length === 0);
    await bridge.command('page.snapshot', {}, { context: A }).catch(() => {});
    assert.equal(old.commands.at(-1).params.tab_id, undefined, 'an older extension is not given the released tab');
    const event = bridge.status().browsers[0].recent_events.at(-1);
    assert.deepEqual([event.event, event.tab_id, event.how, event.host, event.since_command_ms], ['tab.used', kept, 'activated', undefined, undefined]);
    old.close();
  } finally { await close(); }
});

test('care.released / releasedLastOf: a replaced id moves with it; a newer last tab or a cared-for tab takes its place', () => {
  const { clock, care } = careWith();
  care.noteTab('br', 1, { context: A });
  care.forget('br', 1);
  care.released('br', 1);
  assert.equal(care.releasedLastOf('br', A), 1);
  assert.equal(care.releasedLastOf('br', B), null, 'another terminal did not use it');
  care.replaced('br', 1, 2);
  assert.equal(care.releasedLastOf('br', A), 2, 'follows tab.replaced');
  care.noteTab('br', 3, { context: A });
  assert.equal(care.releasedLastOf('br', A), null, 'the terminal used another tab since');
  care.forget('br', 3);
  assert.equal(care.releasedLastOf('br', A), null, 'a forgotten tab that was not marked released is not offered');
  care.noteTab('br', 4, { context: A });
  care.forget('br', 4);
  care.released('br', 4);
  clock.advance(10 * MIN + 1);
  assert.equal(care.releasedLastOf('br', A), null, 'after 10 minutes');
  care.noteTab('br', 5, { context: A, how: 'handed' });
  care.released('br', 5);
  assert.equal(care.releasedLastOf('br', A), null, 'a handed tab is never released this way');
});

test('tab.touched (the person looked at a tab the agent is using) is stored with its how and changes nothing for the care', async () => {
  const clock = fakeClock();
  const { bridge, wsUrl, close } = await bridgeServer({ bridgeOptions: { tabCareOptions: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer } } });
  try {
    const { token } = bridge.pair({ code: bridge.createPairCode().code, name: 'Chrome' });
    const ext = await fakeExtension(wsUrl, token, { handler: (method, params) => (method === 'tabs.open' ? { tab: { tab_id: 61, url: params.url, how: 'group' } } : { ok: true, tab: { tab_id: 61, how: 'group' } }), features: [...FEATURES, 'close.auto', 'tab.released'], version: '1.2.1' });
    await bridge.command('tabs.open', { url: 'https://a.test/' }, { context: A });
    ext.event('tab.touched', { tab_id: 61, how: 'activated' });
    await waitFor(() => bridge.status().browsers[0].recent_events.some(event => event.event === 'tab.touched'));
    const event = bridge.status().browsers[0].recent_events.find(item => item.event === 'tab.touched');
    assert.deepEqual([event.tab_id, event.how], [61, 'activated']);
    assert.deepEqual(bridge.tabCare().tabs.map(tab => tab.tab_id), [61], 'still cared for');
    // Its own command still goes to it: nothing was released.
    await bridge.command('page.snapshot', {}, { context: A });
    assert.equal(ext.commands.at(-1).params.tab_id, 61);
    // The idle close still applies to it.
    bridge.turnEnded(A);
    clock.advance(TURN_END_IDLE_MS);
    await waitFor(() => ext.commands.some(cmd => cmd.method === 'tabs.close'));
    ext.close();
  } finally { await close(); }
});
