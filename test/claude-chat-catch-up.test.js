'use strict';
// The controller of a Claude chat while it catches up ("Loading and the stream" in docs/design/claude-chat-page.md), with a stand-in fetcher. No
// browser. The divider itself: test/claude-chat-new-since.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => Promise.all([import('../scripts/h5-shell/chat/chat-api.mjs')]);
const { createChatSeen } = require('../lib/chat-seen');
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, message, timeout = 4000) => {
  const end = Date.now() + timeout;
  while (!check()) { if (Date.now() > end) throw new Error(`Timed out: ${message}`); await tick(5); }
};

const user = (n, seq) => ({ seq, at: 1000 + n, type: 'user', id: `u${n}`, text: `message ${n}`, images: 0 });
const historyEntry = (n, type = 'user') => ({ uuid: `u${n}`, type, parent_tool_use_id: null, timestamp: new Date(1000 + n).toISOString(), message: { role: type, content: `message ${n}` } });

// The engine: `log` of events, a transcript of user messages, streams that the test feeds.
function engine({ messages = 0, firstSeq = 1, snapshot = {} } = {}) {
  const e = { log: [], transcript: Array.from({ length: messages }, (_, i) => historyEntry(i + 1)), streams: [], calls: [], firstSeq, extra: snapshot, fail: false, delay: 0, pageSize: 1000, sessionId: 's1' };
  e.add = count => {
    const from = e.log.length;
    for (let i = 0; i < count; i += 1) {
      const n = e.transcript.length + 1;
      e.transcript.push(historyEntry(n));
      e.log.push(user(n, from + i + 1));
    }
  };
  const json = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });
  e.fetch = async (url, init = {}) => {
    const path = url.slice('/chat'.length);
    e.calls.push(`${init.method || 'GET'} ${path}`);
    if (e.delay && !path.startsWith('/events')) await tick(e.delay);
    if (e.fail) return json(503, { error: 'DOWN' });
    if (path === '') return json(200, { session_id: e.sessionId, state: 'idle', info: {}, pending: [], queue: [], first_seq: e.firstSeq, last_seq: e.log.length, ...e.extra });
    if (path.startsWith('/history')) {
      const query = new URLSearchParams(path.split('?')[1]);
      const before = query.get('before');
      const end = before ? e.transcript.findIndex(entry => entry.uuid === before) : e.transcript.length;
      const start = Math.max(0, end - e.pageSize);
      return json(200, { messages: e.transcript.slice(start, end), next: start > 0 ? e.transcript[start].uuid : null });
    }
    if (path.startsWith('/events')) {
      const queue = [];
      let wake = null;
      const stream = {
        after: Number(path.split('after=')[1]),
        send(...events) { queue.push(new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))); if (wake) wake(); },
        end() { queue.push(null); if (wake) wake(); },
      };
      e.streams.push(stream);
      const reader = {
        read: async () => {
          while (!queue.length) {
            if (init.signal.aborted) throw new Error('aborted');
            await new Promise((resolve, reject) => { wake = resolve; init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); });
          }
          const value = queue.shift();
          return value ? { value, done: false } : { done: true };
        },
      };
      return { ok: true, status: 200, body: { getReader: () => reader } };
    }
    return json(200, {});
  };
  e.stream = () => e.streams[e.streams.length - 1];
  return e;
}

// A controller and the conversations it published: one entry per change of the items.
async function run(e, options = {}) {
  const [api] = await load();
  const controller = api.createChatController({ base: '/chat', fetcher: e.fetch, retryMin: 5, ...options });
  const drawn = [];
  let last = controller.getSnapshot().chat.items;
  controller.subscribe(() => {
    const items = controller.getSnapshot().chat.items;
    if (items !== last) { drawn.push(items.map(item => item.id)); last = items; }
  });
  return { controller, drawn, api, shown: () => controller.getSnapshot().chat.items.map(item => item.id) };
}
// The conversation a visit left behind: `count` messages, up to date.
async function kept(e) {
  const t = await run(e);
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  const state = t.controller.kept();
  t.controller.destroy();
  e.streams.length = 0;
  return state;
}
const ids = count => Array.from({ length: count }, (_, i) => `u${i + 1}`);
// The missed events in pieces, as a slow line brings them.
async function replay(e, from, pieces, size) {
  for (let i = 0; i < pieces; i += 1) { e.stream().send(...e.log.slice(from + i * size, from + (i + 1) * size)); await tick(); }
}

test('2000 missed events in 200 pieces are one change for someone who reads further up', async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.add(2000);
  const t = await run(e, { cached: state, atEnd: () => false });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await replay(e, 0, 200, 10);
  await until(() => t.shown().length === 2005, 'caught up');
  assert.equal(t.drawn.length, 1, 'one change after the kept one');
  assert.deepEqual(t.shown(), ids(2005), 'nothing lost or doubled');
  t.controller.destroy();
});

test('far behind at the end: the fresh conversation replaces it, without a replay', async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.add(2000);
  e.pageSize = 3000;
  const t = await run(e, { cached: state });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  assert.equal(t.drawn.length, 1);
  assert.equal(t.shown().length, 2005);
  assert.equal(e.stream().after, 2000, 'the stream starts after the snapshot');
  t.controller.destroy();
});

test('an older engine without caught-up: the number of the snapshot is enough', async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.add(100);
  const t = await run(e, { cached: state });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await replay(e, 0, 9, 10);
  assert.equal(t.drawn.length, 0, 'nothing is drawn before all are there');
  e.stream().send(...e.log.slice(90));
  await until(() => t.drawn.length === 1, 'drawn');
  assert.deepEqual(t.shown(), ids(105));
  e.stream().send({ type: 'user', seq: 101, id: 'u106', text: 'after', images: 0 });
  await until(() => t.drawn.length === 2, 'later events are drawn as they come');
  t.controller.destroy();
});

test('caught-up draws at once, also as the very first event', async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.add(3);
  const t = await run(e, { cached: state });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  e.stream().send(...e.log, { type: 'caught-up', last_seq: 3 });
  await until(() => t.drawn.length === 1, 'drawn');
  t.controller.pause();
  t.controller.resume();
  await until(() => e.streams.length === 2, 'second stream');
  e.stream().send({ type: 'caught-up', last_seq: 3 });
  await tick(20);
  assert.equal(t.drawn.length, 1, 'nothing missed, nothing drawn');
  t.controller.destroy();
});

test('shown again after a while: one change; after a moment: no request at all', async () => {
  let time = 1000000;
  const e = engine({ messages: 5 });
  const t = await run(e, { now: () => time });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await tick(20);
  t.drawn.length = 0;
  t.controller.pause();
  time += 1000;
  const calls = e.calls.length;
  t.controller.resume();
  await until(() => e.streams.length === 2, 'stream');
  assert.deepEqual(e.calls.slice(calls), ['GET /events?after=0'], 'only the stream, as before');
  t.controller.pause();
  e.add(200);
  time += 60000;
  t.controller.resume();
  await until(() => e.streams.length === 3, 'stream');
  await replay(e, 0, 20, 10);
  await until(() => t.shown().length === 205, 'caught up');
  assert.equal(t.drawn.length, 1);
  t.controller.destroy();
});

test('shown again far behind: replaced in one change', async () => {
  let time = 1000000;
  const e = engine({ messages: 5 });
  const t = await run(e, { now: () => time });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await tick(20);
  t.drawn.length = 0;
  t.controller.pause();
  e.add(1000);
  e.pageSize = 3000;
  time += 60000;
  t.controller.resume();
  await until(() => t.shown().length === 1005, 'replaced');
  assert.equal(t.drawn.length, 1);
  assert.deepEqual(t.shown(), ids(1005));
  t.controller.destroy();
});

test('a lost stream: what was missed comes in one change', async () => {
  const e = engine({ messages: 5 });
  const t = await run(e);
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await tick(20);
  t.drawn.length = 0;
  e.add(50);
  e.stream().end();
  await until(() => e.streams.length === 2, 'reconnected');
  await replay(e, 0, 5, 10);
  await until(() => t.shown().length === 55, 'caught up');
  assert.equal(t.drawn.length, 1);
  t.controller.destroy();
});

test('a reset keeps the old rows until the new conversation is there', async () => {
  const e = engine({ messages: 5 });
  const t = await run(e);
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await tick(20);
  t.drawn.length = 0;
  e.delay = 30;
  e.transcript = [historyEntry(90), historyEntry(91)];
  e.log = [];
  e.stream().send({ type: 'reset', seq: 1, session_id: 's1' });
  await tick(20);
  assert.equal(t.shown().length, 5, 'the old conversation stays');
  await until(() => t.shown().length === 2, 'replaced');
  assert.equal(t.drawn.length, 1);
  t.controller.destroy();
});

test('it is drawn after 5 s also when it has not caught up', { timeout: 15000 }, async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.add(20);
  const t = await run(e, { cached: state });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  e.stream().send(...e.log.slice(0, 10));
  await tick(400);
  assert.equal(t.drawn.length, 0);
  assert.equal(t.controller.getSnapshot().updating, true, 'the capsule after 300ms');
  await until(() => t.drawn.length === 1, 'the guard', 7000);
  assert.equal(t.shown().length, 15);
  assert.equal(t.controller.getSnapshot().updating, false);
  t.controller.destroy();
});

test('a message sent while catching up shows at once and is there once', async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.add(20);
  const t = await run(e, { cached: state });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  e.stream().send(...e.log.slice(0, 10));
  await tick();
  const id = await t.controller.send({ text: 'mine' });
  await tick(20);
  assert.deepEqual(t.controller.getSnapshot().chat.held.map(item => item.text), ['mine']);
  assert.equal(t.shown().length, 5, 'the replay is still not drawn');
  e.stream().send(...e.log.slice(10), { seq: 21, type: 'user', id, text: 'mine', images: 0 });
  await until(() => t.shown().length === 26, 'caught up');
  assert.equal(t.shown().filter(entry => entry === id).length, 1);
  assert.equal(t.controller.getSnapshot().chat.held.length, 0);
  t.controller.destroy();
});

test('a read that fails says it is not up to date and keeps the text', async () => {
  const e = engine({ messages: 5 });
  const state = await kept(e);
  e.fail = true;
  const t = await run(e, { cached: state });
  t.controller.start();
  await until(() => t.controller.getSnapshot().stale, 'stale');
  assert.equal(t.shown().length, 5);
  e.fail = false;
  t.controller.refresh();
  await until(() => !t.controller.getSnapshot().stale && e.streams.length >= 1, 'fresh again');
  t.controller.destroy();
});

// What the page says of a lost connection: `away` (and "Not up to date" with it) only after `awayMs`.
async function connected(e, awayMs) {
  const t = await run(e, { cached: await kept(e), awayMs });
  const aways = [];
  t.controller.subscribe(() => aways.push(t.controller.getSnapshot().away));
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  const lose = () => { e.fail = true; e.stream().end(); };
  return { ...t, lose, aways, view: () => t.controller.getSnapshot() };
}

test('a short break is not said', async () => {
  const e = engine({ messages: 5 });
  const t = await connected(e, 300);
  t.lose();
  await until(() => !t.view().connected, 'lost');
  await tick(100);
  e.fail = false;
  await until(() => t.view().connected, 'back');
  await tick(350);
  assert.ok(!t.aways.includes(true), 'never said');
  t.controller.destroy();
});

test('a long break is said after its time, which failed attempts do not start again; a connection that is back ends it', async () => {
  const e = engine({ messages: 5 });
  const t = await connected(e, 300);
  const began = Date.now();
  t.lose();
  await until(() => t.view().stale, 'two attempts failed');
  assert.equal(t.view().away, false, 'not yet, and "Not up to date" waits with it');
  await until(() => t.view().away, 'away');
  const took = Date.now() - began;
  assert.ok(took >= 290 && took < 600, `from the loss: ${took}`);
  assert.ok(e.calls.filter(call => call.includes('/events')).length >= 4, 'attempts meanwhile');
  e.fail = false;
  await until(() => t.view().connected && !t.view().away && !t.view().stale, 'back');
  t.controller.destroy();
});

test('the time of a break starts when a hidden page is shown again', async () => {
  const e = engine({ messages: 5 });
  const t = await connected(e, 300);
  t.lose();
  await until(() => !t.view().connected, 'lost');
  await tick(100);
  t.controller.pause();
  await tick(350);
  assert.equal(t.view().away, false, 'hidden: it does not count');
  const shown = Date.now();
  t.controller.resume();
  await until(() => t.view().away, 'away');
  assert.ok(Date.now() - shown >= 290, 'from the showing');
  t.controller.pause();
  await tick();
  assert.equal(t.view().away, false);
  t.controller.destroy();
});

test('a short first page reads older pages before the first draw, at most three', async () => {
  const e = engine({ messages: 100 });
  e.pageSize = 4;
  const t = await run(e);
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  assert.equal(t.drawn.length, 1);
  assert.equal(t.shown().length, 16);
  assert.match(e.calls[1], /fill=1/);
  assert.ok(e.calls.slice(2).filter(call => call.includes('/history')).every(call => !call.includes('fill')), 'only the first request asks');
  t.controller.destroy();
});

test('seen_at of the first snapshot is kept for the visit; older engines have none', async () => {
  const e = engine({ messages: 3, snapshot: { seen_at: 1001 } });
  const t = await run(e);
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  assert.equal(t.controller.getSnapshot().seenAt, 1001);
  assert.equal(t.controller.getSnapshot().ready, true);
  t.controller.destroy();
  const old = await run(engine({ messages: 3 }));
  old.controller.start();
  await tick(30);
  assert.equal(old.controller.getSnapshot().seenAt, null);
  old.controller.destroy();
});

// A visit, the page hidden for `seconds`, 20 messages meanwhile, shown again -> the controller and what was published with each change of the items.
async function back(seconds, { snapshot = {}, onSnapshot = () => {} } = {}) {
  let time = 1000000;
  const e = engine({ messages: 5, snapshot });
  const t = await run(e, { now: () => time });
  const changes = [];
  let last = null;
  t.controller.subscribe(() => {
    const view = t.controller.getSnapshot();
    if (view.chat.items !== last) changes.push({ items: view.chat.items.length, visit: view.visit, seenAt: view.seenAt });
    last = view.chat.items;
  });
  t.controller.start();
  await until(() => e.streams.length === 1, 'stream');
  await tick(20);
  changes.length = 0;
  t.controller.pause();
  const hiddenAt = time;
  e.add(20);
  time += seconds * 1000;
  onSnapshot(e, hiddenAt);
  t.controller.resume();
  await until(() => e.streams.length === 2, 'stream');
  return { e, t, changes, hiddenAt };
}

test('back after 60 s or more is a new visit, in the same change as what was missed', async () => {
  const { e, t, changes } = await back(60, { onSnapshot: (engine_, at) => { engine_.extra.seen_at = at - 2000; } });
  await replay(e, 0, 4, 5);
  await until(() => t.shown().length === 25, 'caught up');
  assert.deepEqual(changes, [{ items: 25, visit: 1, seenAt: 998000 }]);
  t.controller.destroy();
});

test('back sooner keeps the visit', async () => {
  const { e, t, changes } = await back(59, { snapshot: { seen_at: 500 } });
  await replay(e, 0, 4, 5);
  await until(() => t.shown().length === 25, 'caught up');
  assert.deepEqual(changes, [{ items: 25, visit: 0, seenAt: 500 }]);
  t.controller.destroy();
});

test('a new visit without seen_at (an older engine, or null) takes the time the page was hidden', async () => {
  for (const snapshot of [{}, { seen_at: null }]) {
    const { e, t, changes, hiddenAt } = await back(3600, { snapshot });
    await replay(e, 0, 4, 5);
    await until(() => t.shown().length === 25, 'caught up');
    assert.deepEqual(changes, [{ items: 25, visit: 1, seenAt: hiddenAt }]);
    t.controller.destroy();
  }
});

test('caught-up before the snapshot waits for its seen_at', async () => {
  const { e, t, changes } = await back(60, { onSnapshot: engine_ => { engine_.delay = 50; engine_.extra.seen_at = 777; } });
  e.stream().send(...e.log, { type: 'caught-up', last_seq: 20 });
  await until(() => t.shown().length === 25, 'caught up');
  assert.deepEqual(changes, [{ items: 25, visit: 1, seenAt: 777 }]);
  t.controller.destroy();
});

test('far behind after a long hiding: replaced, as a new visit', async () => {
  const { e, t, changes } = await back(60, { onSnapshot: engine_ => { engine_.add(1000); engine_.pageSize = 3000; engine_.extra.seen_at = 888; } });
  await until(() => t.shown().length === 1025, 'replaced');
  assert.deepEqual(changes, [{ items: 1025, visit: 1, seenAt: 888 }]);
  e.streams.length = 0;
  t.controller.destroy();
});

// The server's own `seen_at` (lib/chat-seen.js): the page reports hidden and then visible, or its hidden report is lost.
test('the server gives the end of the visit before, also when the presence report comes before the snapshot', () => {
  for (const lost of [false, true]) {
    for (const order of ['snapshot first', 'presence first']) {
      let at = 1000000;
      const kept = new Map();
      const seen = createChatSeen({ now: () => at, read: (task, id) => kept.get(`${task}:${id}`) || null, write: (task, id, record) => kept.set(`${task}:${id}`, record) });
      for (let i = 0; i < 8; i += 1) { seen.report(1, 'a', 'phone', true); at += 15000; }
      seen.report(1, 'a', 'phone', true);
      const end = at;
      if (!lost) seen.report(1, 'a', 'phone', false);
      at += 60000;
      if (order === 'presence first') seen.report(1, 'a', 'phone', true);
      assert.equal(seen.seenAt(1, 'a'), end, `${order}, hidden report ${lost ? 'lost' : 'received'}`);
    }
  }
});
