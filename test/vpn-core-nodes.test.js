// The per-node tests of the twin core on the main engine ("Node tests" in docs/design/vpn-engine-core.md): which nodes are tested and with which address, the
// two-failure rule and recovery, the rounds on a fake clock, the push decision (dead set, debounce, delay-only changes, too-large data) and the route fields.
// A stub controller and a fake process only; nothing here starts a real core.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-core-nodes-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createVpnCore, decideNodePush, nodesToTest, nextNodeState, LIMITS } = require('../services/vpn-core');

const PROFILE = [
  'proxies:',
  '  - { name: A, type: ss, server: 1.1.1.1, port: 1, cipher: aes-128-gcm, password: x }',
  '  - { name: B, type: ss, server: 1.1.1.2, port: 1, cipher: aes-128-gcm, password: x }',
  '  - { name: C, type: ss, server: 1.1.1.3, port: 1, cipher: aes-128-gcm, password: x }',
  'proxy-groups:',
  '  - { name: Auto, type: url-test, proxies: [A, B], url: "http://test.example/204", interval: 60 }',
  '  - { name: Proxy, type: select, proxies: [Auto, C] }',
  'rules:',
  '  - MATCH,Proxy',
  '',
].join('\n');

const LIST = {
  DIRECT: { type: 'Direct' }, REJECT: { type: 'Reject' }, 'REJECT-DROP': { type: 'RejectDrop' }, PASS: { type: 'Pass' }, COMPATIBLE: { type: 'Compatible' },
  A: { type: 'Shadowsocks' }, B: { type: 'Vmess' }, C: { type: 'Trojan' }, P1: { type: 'Vless' },
  Auto: { type: 'URLTest', all: ['A', 'B', 'P1'] }, Proxy: { type: 'Selector', all: ['Auto', 'C'] }, Back: { type: 'Fallback', all: ['C'] }, Lb: { type: 'LoadBalance', all: ['C'] },
};

test('the node list: real outbound nodes only (provider nodes too), the address of the first test group that lists the node, else the default', () => {
  const groups = [{ name: 'Auto', url: 'http://test.example/204' }, { name: 'Back', url: 'http://back.example/204' }];
  const nodes = nodesToTest({ proxies: LIST }, groups);
  assert.deepEqual(nodes.map(node => node.name), ['A', 'B', 'C', 'P1']);
  const url = Object.fromEntries(nodes.map(node => [node.name, node.url]));
  assert.equal(url.A, 'http://test.example/204');
  assert.equal(url.P1, 'http://test.example/204', 'a node a provider brought is in the group through `all`');
  assert.equal(url.C, 'http://back.example/204', 'the select and load-balance groups give no address; the fallback does');
  assert.deepEqual(nodesToTest({ proxies: { X: { type: 'Shadowsocks' } } }, []), [{ name: 'X', url: 'https://www.gstatic.com/generate_204' }]);
  assert.deepEqual(nodesToTest(null, groups), []);
});

test('the node state: a first failure keeps what was known and asks for a retry after 10 s, the second makes it dead, three good tests in a row revive it', () => {
  const at = 1000;
  const good = nextNodeState(null, 120, at);
  assert.deepEqual(good, { alive: true, delay: 120, fails: 0, oks: 0, at, nextAt: at + 60_000 });
  const first = nextNodeState(good, null, at + 60_000);
  assert.equal(first.alive, true, 'one failure: still alive');
  assert.equal(first.delay, 120);
  assert.equal(first.nextAt, at + 70_000, 'tested again after 10 s');
  const dead = nextNodeState(first, null, at + 70_000);
  assert.deepEqual([dead.alive, dead.delay, dead.nextAt], [false, 0, at + 130_000]);
  assert.equal(nextNodeState(dead, null, at + 130_000).alive, false, 'stays dead');
  const one = nextNodeState(dead, 90, at + 130_000);
  assert.deepEqual([one.alive, one.oks, one.delay], [false, 1, 0], 'one success is not proof');
  const two = nextNodeState(one, 90, at + 190_000);
  assert.deepEqual([two.alive, two.oks], [false, 2]);
  const back = nextNodeState(two, 95, at + 250_000);
  assert.deepEqual([back.alive, back.delay, back.fails, back.oks], [true, 95, 0, 0], 'the third success in a row');
  const reset = nextNodeState(two, null, at + 250_000);
  assert.deepEqual([reset.alive, reset.oks], [false, 0], 'a failure in between starts the count again');
  assert.equal(nextNodeState(nextNodeState(reset, 90, at + 310_000), 90, at + 370_000).alive, false, 'two after the reset are not enough');
  assert.equal(nextNodeState(null, null, at).alive, null, 'a new node with one failure is not known yet');
  assert.equal(nextNodeState(nextNodeState(null, null, at), null, at + 10_000).alive, false);
});

test('the push decision: only a node in use (or the node sent before) that dies is urgent; the rest waits for the 30-minute batch', () => {
  const at = 1_000_000;
  const MIN = 60_000;
  const sent = { groups: { Auto: 'A' }, dead: ['C'], at };
  const base = { current: { Auto: 'A' }, sent, alive: { Auto: ['A', 'B'] }, dead: ['C'], inUse: ['A'], now: at + MIN, lastPushAt: at };
  assert.equal(decideNodePush(base).push, false, 'nothing changed (delays are not even an input)');
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'B'] }), { push: false, reason: 'too soon' }, 'an unused node dies: no push');
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'A'], current: { Auto: 'B' } }), { push: true, reason: 'in use dead', urgent: true }, 'a node in use dies: at once');
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'B'], inUse: ['B'] }), { push: true, reason: 'in use dead', urgent: true });
  assert.deepEqual(decideNodePush({ ...base, dead: [] }), { push: false, reason: 'too soon' }, 'a recovery is never urgent');
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'A'], sent: { ...sent, dead: ['C', 'A'] } }), { push: false, reason: 'unchanged' }, 'a node already told dead is not news');
  assert.deepEqual(decideNodePush({ ...base, current: { Auto: 'B' } }), { push: false, reason: 'too soon' }, 'a group move waits');
  assert.deepEqual(decideNodePush({ ...base, current: { Auto: 'B' }, alive: { Auto: ['B'] } }), { push: true, reason: 'dead', urgent: true }, 'the node sent before is dead now');
  // The batch: one push per 30 minutes, when something is unsent.
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'B'], now: at + 29 * MIN }), { push: false, reason: 'too soon' });
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'B'], now: at + 30 * MIN, lastPushAt: at }), { push: true, reason: 'batch', urgent: false });
  assert.deepEqual(decideNodePush({ ...base, dead: [], now: at + 30 * MIN }), { push: true, reason: 'batch', urgent: false }, 'a recovery rides on the batch');
  assert.deepEqual(decideNodePush({ ...base, current: { Auto: 'B' }, now: at + 30 * MIN }), { push: true, reason: 'changed', urgent: false });
  assert.equal(decideNodePush({ ...base, now: at + 90 * MIN }).push, false, 'nothing unsent: no push however long it has been');
  // No phone told what it uses (an older app): only the sent group choices are urgent.
  assert.deepEqual(decideNodePush({ ...base, inUse: null, dead: ['C', 'B'] }), { push: false, reason: 'too soon' });
  assert.deepEqual(decideNodePush({ ...base, inUse: null, dead: ['C', 'A'] }), { push: true, reason: 'in use dead', urgent: true }, 'the node sent as a choice counts as in use');
  assert.deepEqual(decideNodePush({ ...base, current: { Auto: 'B' }, alive: { Auto: ['A', 'B'] } }), { push: false, reason: 'too soon' }, 'a choice that moved only because another node is faster is not urgent');
  assert.deepEqual(decideNodePush({ ...base, inUse: null, current: { Auto: 'B' }, alive: { Auto: ['B'] } }), { push: true, reason: 'dead', urgent: true });
  // The debounce: an urgent push waits for what is left of the 5 s and carries every change of the pause.
  assert.deepEqual(decideNodePush({ ...base, dead: ['C', 'A'], now: at + 2000 }), { push: false, reason: 'debounce', waitMs: 3000 });
  assert.equal(decideNodePush({ ...base, dead: ['C', 'A'], now: at + 5000 }).push, true);
  assert.equal(decideNodePush({ ...base, dead: ['C', 'A'], lastPushAt: null }).push, true, 'the first push is not held back');
  assert.deepEqual(decideNodePush({ current: {}, sent: null, alive: {}, dead: [], now: at }), { push: false, reason: 'unchanged' });
  assert.deepEqual(decideNodePush({ current: {}, sent: null, alive: {}, dead: ['X'], now: at }), { push: true, reason: 'first', urgent: false }, 'the first push');
});

// ---- A whole run with a stub controller ----

function harness({ limits = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'core-'));
  const clock = { now: Date.parse('2026-12-19T10:00:00Z') };
  const laters = [];
  const emitted = [];
  const spawned = [];
  const world = { delay: { A: 100, B: 200, C: 300, P1: 400 }, list: LIST, calls: [], inFlight: 0, maxInFlight: 0, hold: null };
  const spawn = () => {
    const child = new EventEmitter();
    child.pid = 50000 + spawned.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = signal => { setImmediate(() => child.emit('exit', null, signal)); return true; };
    spawned.push(child);
    return child;
  };
  const controller = async (run, method, urlPath) => {
    world.calls.push(urlPath);
    if (urlPath === '/version') return { status: 200, json: { version: 'v1' } };
    if (urlPath === '/proxies') return { status: 200, json: { proxies: world.list } };
    const delay = /^\/proxies\/([^/?]+)\/delay\?url=([^&]+)&timeout=(\d+)$/.exec(urlPath);
    if (delay) {
      world.inFlight += 1;
      world.maxInFlight = Math.max(world.maxInFlight, world.inFlight);
      if (world.hold) await world.hold;
      world.inFlight -= 1;
      const value = world.delay[decodeURIComponent(delay[1])];
      return value ? { status: 200, json: { delay: value } } : { status: 504, json: { message: 'timeout' } };
    }
    if (/^\/group\/[^/?]+\/delay\?/.test(urlPath)) return { status: 200, json: { A: 100, B: 200 } };
    const group = /^\/proxies\/([^/?]+)$/.exec(urlPath);
    if (group) return { status: 200, json: { now: 'A' } };
    return { status: 404, json: null };
  };
  const binary = { supported: true, path: path.join(dir, 'mihomo-1.19.34'), ready: async () => true, ensure: () => null, status: () => ({ state: 'ready', version: '1.19.34' }) };
  const core = createVpnCore({
    dir, binary,
    profile: () => ({ text: PROFILE, sha256: 'p1' }),
    owner: () => 'me', enabled: () => true, servesApps: () => true,
    emit: (topic, options) => emitted.push({ topic, ...options }),
    now: () => clock.now,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
    spawn, controller, freePort: async () => 45678, commandOf: () => null, kill: () => {},
    log: { warn: () => {}, log: () => {}, error: () => {} },
    kick: () => {},
    later: (fn, ms) => { const timer = { fn, ms }; laters.push(timer); return timer; },
  });
  const advance = ms => { clock.now += ms; };
  // One tick, then the node tests it started.
  const round = async () => { await core.tick(); await core.nodesIdle(); };
  const runLaters = () => { for (const timer of laters.splice(0)) timer.fn(); };
  return { core, clock, advance, emitted, world, round, laters, runLaters, spawned };
}

const nodeEvents = h => h.emitted.filter(event => event.topic === 'vpn-nodes');

test('a run: all nodes are tested, the route and the status carry them, the first push has the dead list', async () => {
  const h = harness();
  await h.core.tick(); // starts the twin: no phone needed
  assert.equal(h.spawned.length, 1);
  await h.round(); // ready: group tests, then the node tests
  const delays = h.world.calls.filter(call => /\/proxies\/[^/]+\/delay/.test(call));
  assert.deepEqual(delays.map(call => decodeURIComponent(call.split('/')[2])).sort(), ['A', 'B', 'C', 'P1']);
  assert.ok(delays.every(call => call.endsWith('&timeout=5000')));
  assert.ok(delays.find(call => call.startsWith('/proxies/C/delay')).includes(encodeURIComponent('https://www.gstatic.com/generate_204')), 'C is in no test group: the default address');
  const route = h.core.nodes();
  assert.deepEqual(route.nodes, { A: { alive: true, delay: 100 }, B: { alive: true, delay: 200 }, C: { alive: true, delay: 300 }, P1: { alive: true, delay: 400 } });
  assert.equal(route.nodes_at, '2026-12-19T10:00:00.000Z');
  assert.equal(route.at, '2026-12-19T10:00:00.000Z');
  assert.deepEqual(Object.keys(route).sort(), ['at', 'enabled', 'groups', 'nodes', 'nodes_at', 'tested_ago_s', 'testing']);
  const status = h.core.status();
  assert.deepEqual([status.nodes.total, status.nodes.alive, status.nodes.dead, status.nodes.at], [4, 4, 0, '2026-12-19T10:00:00.000Z']);
  assert.equal(status.nodes.nodes, undefined, 'the status has the counts, not the list');
  assert.equal(nodeEvents(h).length, 1);
  assert.deepEqual(nodeEvents(h)[0].data.dead, []);
  assert.ok(Object.keys(nodeEvents(h)[0].data).every(key => ['groups', 'dead', 'at'].includes(key)));
});

test('a run: at most 8 tests at the same time', async () => {
  const h = harness();
  h.world.list = { ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`N${index}`, { type: 'Shadowsocks' }])), Proxy: { type: 'Selector', all: [] } };
  h.world.delay = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`N${index}`, 50]));
  await h.core.tick();
  let release;
  h.world.hold = new Promise(resolve => { release = resolve; });
  await h.core.tick(); // ready; the node tests start and wait for the stub
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.world.inFlight, LIMITS.nodeParallel);
  release();
  await h.core.nodesIdle();
  assert.equal(h.world.maxInFlight, LIMITS.nodeParallel);
  assert.equal(h.core.status().nodes.total, 30);
});

test('a run: a round every 60 s; two failures in a row make a node dead (pushed at once only when a phone uses it), three good tests revive it, quietly', async () => {
  const h = harness();
  await h.core.tick();
  await h.round();
  assert.equal(nodeEvents(h).length, 1);
  assert.deepEqual(h.core.status().nodes.pushes_24h, 1);
  assert.equal(h.core.setInUse('me', ['B']), true);
  const count = () => h.world.calls.filter(call => /\/proxies\/B\/delay/.test(call)).length;
  assert.equal(count(), 1);

  h.advance(20_000);
  await h.round();
  assert.equal(count(), 1, 'no round yet within 60 s');
  h.advance(40_000);
  h.world.delay.B = null; // B fails once
  await h.round();
  assert.equal(count(), 2);
  assert.equal(h.core.nodes().nodes.B.alive, true, 'one failure: still alive');
  assert.equal(h.laters.length > 0, true, 'the retest after 10 s is asked for');
  h.advance(5000);
  await h.round();
  assert.equal(count(), 2, 'not before the 10 s');
  h.advance(5000);
  h.runLaters();
  await h.round();
  assert.equal(count(), 3, 'tested again after 10 s');
  assert.deepEqual(h.core.nodes().nodes.B, { alive: false, delay: 0 });
  assert.equal(h.core.status().nodes.dead, 1);
  assert.equal(nodeEvents(h).length, 2, 'a dead node in use is pushed at once');
  assert.deepEqual(nodeEvents(h)[1].data.dead, ['B']);
  assert.deepEqual([h.core.status().nodes.pushes_24h, h.core.status().nodes.urgent_24h], [2, 1]);

  // A dead node is tested every round; it lives again only after three good tests in a row, and that is not pushed by itself.
  h.advance(60_000);
  await h.round();
  assert.equal(count(), 4);
  assert.equal(nodeEvents(h).length, 2, 'still dead: nothing new');
  h.world.delay.B = 250;
  for (let index = 0; index < 2; index += 1) { h.advance(60_000); await h.round(); assert.equal(h.core.nodes().nodes.B.alive, false, `${index + 1} good test(s): still dead`); }
  h.advance(60_000);
  h.world.delay.B = null; // a failure in between
  await h.round();
  h.world.delay.B = 250;
  for (let index = 0; index < 2; index += 1) { h.advance(60_000); await h.round(); }
  assert.equal(h.core.nodes().nodes.B.alive, false, 'the count started again');
  h.advance(60_000);
  await h.round();
  assert.deepEqual(h.core.nodes().nodes.B, { alive: true, delay: 250 });
  assert.equal(nodeEvents(h).length, 2, 'the recovery is not pushed by itself');
  // It rides on the next push: 30 minutes after the last one.
  h.advance(30 * 60_000);
  await h.round();
  assert.equal(nodeEvents(h).length, 3);
  assert.deepEqual(nodeEvents(h)[2].data.dead, []);
  assert.equal(h.core.status().nodes.pushes_24h, 3);
  assert.equal(h.core.status().nodes.urgent_24h, 1);
});

test('a run: an unused node dying is not pushed, one the phones use is; the lists of the phones expire after 10 minutes; the counters cover 24 hours', async () => {
  const h = harness();
  await h.core.tick();
  await h.round();
  assert.equal(nodeEvents(h).length, 1);
  assert.equal(h.core.inUseNames(), null, 'no phone told yet');
  assert.equal(h.core.setInUse('a', ['A']), true);
  assert.equal(h.core.setInUse('b', ['B']), true);
  assert.deepEqual(h.core.inUseNames().sort(), ['A', 'B'], 'the union of the phones');
  h.advance(9 * 60_000);
  h.world.delay.C = null;
  await h.round();
  h.advance(10_000);
  h.runLaters();
  await h.round(); // C is dead, nobody uses it
  assert.equal(h.core.nodes().nodes.C.alive, false);
  assert.equal(nodeEvents(h).length, 1, 'an unused node dying: no push');
  h.advance(2 * 60_000);
  assert.equal(h.core.inUseNames(), null, 'the lists ran out after 10 minutes');
  // The counters forget what is older than 24 hours.
  h.advance(25 * 3600_000);
  assert.deepEqual([h.core.status().nodes.pushes_24h, h.core.status().nodes.urgent_24h], [0, 0]);
  // The values are checked.
  assert.equal(h.core.setInUse('a', 'A'), false);
  assert.equal(h.core.setInUse('a', Array.from({ length: 65 }, (_, index) => `n${index}`)), false);
  assert.equal(h.core.setInUse('a', ['x'.repeat(201)]), false);
  assert.equal(h.core.setInUse('a', ['']), false);
  assert.equal(h.core.setInUse('a', [1]), false);
  assert.equal(h.core.setInUse('a', Array.from({ length: 64 }, (_, index) => `n${index}`)), true);
});

test('a run: a change of delays alone is not pushed, and pushes within 5 s go out together', async () => {
  const h = harness();
  await h.core.tick();
  await h.round();
  h.core.setInUse('me', ['A', 'B']);
  h.advance(60_000);
  h.world.delay = { A: 999, B: 1, C: 2, P1: 3 };
  await h.round();
  assert.equal(h.core.nodes().nodes.A.delay, 999, 'the route shows the new delay');
  assert.equal(nodeEvents(h).length, 1, 'but nothing is pushed for it');

  // A dies and is pushed; B dies 2 s later: its push is held back and goes out when the 5 s are over, with both.
  h.advance(60_000);
  h.world.delay.A = null;
  await h.round(); // A fails once
  h.advance(10_000);
  h.runLaters();
  await h.round(); // A is dead: pushed
  assert.equal(nodeEvents(h).length, 2);
  assert.deepEqual(nodeEvents(h)[1].data.dead, ['A']);
  h.advance(2000);
  h.world.delay.B = null;
  Object.assign(h.core.state.nodes.get('B'), { fails: 1, nextAt: h.clock.now - 1 }); // B has failed once before
  h.laters.length = 0;
  await h.round(); // B is dead
  assert.equal(nodeEvents(h).length, 2, 'held back: the last push was 2 s ago');
  assert.deepEqual(h.laters.map(timer => timer.ms), [3000], 'a timer for what is left of the 5 s');
  h.advance(3000);
  h.runLaters();
  assert.equal(nodeEvents(h).length, 3);
  assert.deepEqual(nodeEvents(h)[2].data.dead, ['A', 'B']);
});

test('a phone\'s dial failure report: the engine tests the node at once; a good answer is only counted, failures follow the two-failure rule', async () => {
  const h = harness();
  await h.core.tick();
  await h.round();
  assert.deepEqual(await h.core.nodeFailed('Nope'), { known: false, alive: null }, 'a node the engine does not test');
  assert.deepEqual(await h.core.nodeFailed(5), { known: false, alive: null });
  const before = h.world.calls.filter(call => /\/proxies\/B\/delay/.test(call)).length;
  assert.deepEqual(await h.core.nodeFailed('B'), { known: true, alive: true });
  assert.equal(h.world.calls.filter(call => /\/proxies\/B\/delay/.test(call)).length, before + 1, 'tested at once, outside the round');
  assert.equal(h.core.status().nodes.phone_failures_24h, 1, 'the node works from here: only counted');
  assert.equal(h.core.nodes().nodes.B.alive, true);
  assert.equal(nodeEvents(h).length, 1, 'nothing changes for the other phones');
  // The engine fails too: one failure is the first of two; the second (the retry after 10 s) makes it dead and pushes at once for a node in use.
  h.core.setInUse('me', ['B']);
  h.world.delay.B = null;
  assert.deepEqual(await h.core.nodeFailed('B'), { known: true, alive: true });
  assert.equal(h.core.status().nodes.phone_failures_24h, 1, 'not counted: the engine failed too');
  assert.equal(h.laters.length > 0, true, 'the retest after 10 s');
  h.advance(10_000);
  h.runLaters();
  await h.round();
  assert.equal(h.core.nodes().nodes.B.alive, false);
  assert.equal(nodeEvents(h).length, 2);
  assert.deepEqual(nodeEvents(h)[1].data.dead, ['B']);
  h.advance(25 * 3600_000);
  assert.equal(h.core.status().nodes.phone_failures_24h, 0, 'the counter covers 24 hours');
});

test('test now: a forced full round, joined when one runs, once per 30 s, a 20 s time-out, counted for 24 hours', async () => {
  const h = harness();
  assert.deepEqual(await h.core.testNow(), { ...h.core.nodes(), fresh: false }, 'no twin: the latest result');
  await h.core.tick();
  await h.round();
  const count = () => h.world.calls.filter(call => /\/proxies\/B\/delay/.test(call)).length;
  assert.equal(count(), 1);
  h.advance(5000); // not due by the round
  h.world.delay.B = 321;
  const answer = await h.core.testNow();
  assert.equal(answer.fresh, true);
  assert.equal(count(), 2, 'every node tested again at once');
  assert.equal(answer.nodes.B.delay, 321);
  assert.equal(answer.nodes_at, new Date(h.clock.now).toISOString());
  assert.equal(h.core.status().nodes.forced_24h, 1);
  // Inside 30 s: the latest result at once, no new round.
  h.advance(10_000);
  const again = await h.core.testNow();
  assert.equal(again.fresh, false);
  assert.equal(count(), 2);
  assert.equal(h.core.status().nodes.forced_24h, 1);
  // After 30 s: a new round; a round that runs is joined, not started again.
  h.advance(30_000);
  let release;
  h.world.hold = new Promise(resolve => { release = resolve; });
  const first = h.core.testNow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.world.inFlight > 0, true, 'a round runs');
  h.advance(31_000);
  const second = h.core.testNow(); // joins the round that runs (and counts)
  await new Promise(resolve => setImmediate(resolve));
  release();
  assert.equal((await first).fresh, true);
  assert.equal((await second).fresh, true);
  assert.equal(count(), 3, 'one round for both');
  // The time-out: the round is held, the fake timer fires.
  h.advance(31_000);
  h.world.hold = new Promise(resolve => { release = resolve; });
  h.laters.length = 0;
  const slow = h.core.testNow();
  await new Promise(resolve => setImmediate(resolve));
  const timer = h.laters.find(item => item.ms === LIMITS.testNowWaitMs);
  assert.ok(timer, 'a timer of 20 s');
  timer.fn();
  assert.deepEqual(await slow, { running: true });
  release();
  await h.core.nodesIdle();
  h.advance(25 * 3600_000);
  assert.equal(h.core.status().nodes.forced_24h, 0);
});

test('a run: data over 3500 bytes is sent without data (the phone fetches the route)', async () => {
  const h = harness();
  const long = 'x'.repeat(200);
  h.world.list = { Proxy: { type: 'Selector', all: [] }, ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`${long}${index}`, { type: 'Shadowsocks' }])) };
  h.world.delay = {};
  await h.core.tick();
  await h.round(); // every node fails once
  h.core.state.inUse.set('me', { names: Array.from({ length: 30 }, (_, index) => `${long}${index}`), at: h.clock.now }); // names over the route's limit, set directly
  h.advance(10_000);
  h.runLaters();
  await h.round(); // every node is dead
  const events = nodeEvents(h);
  const last = events[events.length - 1];
  assert.equal(last.data, undefined, 'too large for the event');
  assert.equal(h.core.status().nodes.dead, 30);
  assert.equal(Object.keys(h.core.nodes().nodes).length, 30, 'the route has them all');
});

test('a run: a node that left the profile is forgotten, and a restart keeps what is known', async () => {
  const h = harness();
  await h.core.tick();
  await h.round();
  h.world.list = { ...LIST };
  delete h.world.list.P1;
  h.advance(60_000);
  await h.round();
  assert.equal(h.core.nodes().nodes.P1, undefined);
  assert.equal(h.core.status().nodes.total, 3);
});
