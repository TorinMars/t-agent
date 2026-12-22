// Item 2.5: the permission gate in T-Agent Browser, without Electron. The gate is the extension's (lib/browser-shared/gate.js) and the fixtures are the
// ones of extensions/chrome/test/gate-approvals.test.cjs (sessions A and B, the question of a click on "Send invoice", the download info), with a fake
// clock, so the 5 minutes pass at once. It checks the app's own side: the approve hook of bridge-commands.js (allow, deny, timeout and the error code
// the agent gets), Stop and take over and take back, a handed tab, the downloads question, the wire (approval.answer; the socket's part is in browser-app-bridge.test.js)
// and the sentences of the screens. "Built: the permission gate's UI (item 2.5)" in docs/design/browser-app-engine-connection.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCommands, loadShared } = require('../apps/browser/main/bridge-commands');
const { createGateControl } = require('../apps/browser/main/gate-control');
const { createDownloadsBridge } = require('../apps/browser/main/downloads-bridge');
const { isShortcut, createInputMarks } = require('../apps/browser/main/overlay');

const A = { key: 'eng|21|term-a', task_id: '21', terminal_id: 'term-a', name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude', engine: 'T01' };
const B = { key: 'eng|22|term-b', task_id: '22', terminal_id: 'term-b', name: 'build-1', task_title: 'Write the report', agent: 'claude', engine: 'T01' };
const ACME = 'https://acme.example';
const AT_ACME = 'https://app.acme.example/x';
const APPROVAL = ['session.bind', 'approval'];
const Q = (over = {}) => ({
  risk: 'send', method: 'input.click',
  action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
  target: { tag: 'button', role: 'button', name: 'Send invoice', context: 'In the form “New invoice”', place: 'bottom right', href: null, files: null, dir: null, request: null, script: null, dialog: null },
  site: { key: ACME, label: 'acme.example' }, url: 'https://app.acme.example/invoices/new', can_always: true, ...over,
});
const D = (over = {}) => ({ tab_id: 5, session_key: A.key, filename: 'q3.pdf', bytes: 214032, url: 'https://acme.example/reports/q3.pdf', site_url: AT_ACME, ...over });

function fakeClock() {
  let now = 1000000;
  let seq = 0;
  const timers = new Map();
  const add = (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq; };
  return {
    now: () => now, setTimer: add, clearTimer: id => timers.delete(id),
    advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); } },
  };
}

function fakeHost() {
  const store = new Map([[1, { id: 1, windowId: 1, url: AT_ACME, title: 'Invoices', active: true }]]);
  let next = 10;
  const host = {
    store, log: [], pageAnswers: {},
    tabs: () => [...store.values()], tab: id => store.get(id) || null,
    async open(url) { const tab = { id: next++, windowId: 1, url, title: url, active: false }; store.set(tab.id, tab); return tab; },
    close: id => store.delete(id),
    activate(id) { host.log.push(['activate', id]); },
    async navigate(id, { url }) { store.get(id).url = url; return store.get(id); },
    async page(id, name, args) { host.log.push([name]); const answer = host.pageAnswers[name]; return answer ? answer(args) : {}; },
    async mouse(id, event) { host.log.push(['mouse', event.type]); },
    async keys() {},
  };
  return host;
}

const PAY = () => ({ found: true, tag: 'button', role: 'button', name: 'Pay now', button_like: true });

async function fixture({ features = APPROVAL, approve } = {}) {
  const host = fakeHost();
  host.pageAnswers.inspect = PAY;
  host.pageAnswers.locate = () => ({ x: 5, y: 5, tag: 'button', name: 'Pay now' });
  const clock = fakeClock();
  const events = [];
  const commands = createCommands({ host, shared: await loadShared(), approve, emit: (name, data) => events.push({ name, data }), timers: clock });
  commands.setWelcome({ features, ownOrigins: ['http://127.0.0.1:3000'], engine: { instance_id: 'eng' } });
  const run = (method, params = {}, session = A, more = {}) => commands.dispatch({ method, params, session, ...more });
  const { tab } = await run('tabs.open', { url: AT_ACME });
  const id = tab.tab_id;
  const of = name => events.filter(event => event.name === name).map(event => event.data);
  // Waits until the command is held by a question and gives it back.
  const question = async () => {
    for (let n = 0; n < 200; n += 1) { const view = commands.control.view(id); if (view?.approval) return view.approval; await new Promise(resolve => setImmediate(resolve)); }
    throw new Error('no question came');
  };
  let commandSeq = 0; // a command of the wire always has an id
  const click = (more = {}) => run('input.click', { tab_id: id, target: { ref: 'e1' } }, A, { cmdId: `c_${++commandSeq}`, ...more });
  const clicked = () => host.log.filter(entry => entry[0] === 'mouse').length;
  return { host, commands, control: commands.control, run, id, clock, events, of, question, click, clicked };
}

test('a risky click waits; Allow once runs it, and the command timer is paused meanwhile', async () => {
  const f = await fixture();
  const timer = [];
  const running = f.click({ cmdId: 'c_1', hold: () => timer.push('hold'), unhold: () => timer.push('unhold') });
  const question = await f.question();
  assert.equal(question.site.key, ACME);
  assert.deepEqual(question.answers, ['deny', 'allow_once', 'allow_always']);
  assert.equal(f.of('approval.requested').length, 1);
  assert.equal(f.of('cmd.held')[0].id, 'c_1');
  assert.equal(f.clicked(), 0, 'nothing happens before the answer');
  f.control.answer(question.id, 'allow_once');
  await running;
  assert.ok(f.clicked() > 0);
  assert.deepEqual(timer, ['hold', 'unhold']);
  assert.equal(f.of('approval.resolved')[0].outcome, 'allowed');
});

test('Deny, and no answer in 5 minutes: ACTION_DENIED and ACTION_TIMEOUT, and nothing is done', async () => {
  const f = await fixture();
  const denied = assert.rejects(f.click(), { code: 'ACTION_DENIED', message: /^The person did not allow click/ });
  f.control.answer((await f.question()).id, 'deny');
  await denied;
  const expired = assert.rejects(f.click(), { code: 'ACTION_TIMEOUT', message: 'No answer in 5 minutes; the click was not done.' });
  await f.question();
  f.clock.advance(300001);
  await expired;
  assert.equal(f.clicked(), 0);
});

test('"Always allow" adds a rule, so the next click does not ask', async () => {
  const f = await fixture();
  const first = f.click();
  f.control.answer((await f.question()).id, 'allow_always');
  await first;
  await f.click();
  assert.equal(f.of('approval.requested').length, 1);
  // The person removes the rule in the engine's settings: the next click asks again.
  f.control.rulesChanged();
  const again = assert.rejects(f.click(), { code: 'ACTION_DENIED' });
  f.control.answer((await f.question()).id, 'deny');
  await again;
});

test('an engine without approvals refuses as before', async () => {
  const f = await fixture({ features: ['session.bind'] });
  await assert.rejects(f.click(), { code: 'ACTION_DENIED', message: /cannot ask/ });
  assert.equal(f.clicked(), 0);
});

test('the answer from the T-Agent page (approval.answer)', async () => {
  const f = await fixture();
  const running = f.click();
  const question = await f.question();
  await f.control.remoteAnswer({ id: question.id, answer: 'allow_once' });
  await running;
  assert.equal(f.of('approval.resolved')[0].by, 'page');
  await f.control.remoteAnswer({ id: 'ap_gone00', answer: 'allow_once' });
  assert.deepEqual([f.of('approval.resolved')[1].outcome, f.of('approval.resolved')[1].reason], ['cancelled', 'offline']);
});

test('the page changing while the person decides: TARGET_CHANGED', async () => {
  const f = await fixture();
  const gone = assert.rejects(f.click(), { code: 'TARGET_CHANGED' });
  await f.question();
  f.control.navigated(f.id, AT_ACME);
  await gone;
  const renamed = assert.rejects(f.click(), { code: 'TARGET_CHANGED' });
  const question = await f.question();
  f.host.pageAnswers.inspect = () => ({ ...PAY(), name: 'Delete everything' });
  f.control.answer(question.id, 'allow_once');
  await renamed;
  assert.equal(f.clicked(), 0);
});

test('Stop, take over, hand back and take back', async () => {
  const f = await fixture();
  const stopped = assert.rejects(f.click(), { code: 'STOPPED_BY_USER' });
  await f.question();
  f.control.takeOver(f.id);
  await stopped;
  assert.equal(f.control.covered(f.id), false, 'the person\'s own input reaches the page');
  await assert.rejects(f.run('page.snapshot', { tab_id: f.id }), { code: 'STOPPED_BY_USER' });
  f.control.resume(f.id);
  assert.equal(f.control.covered(f.id), true);
  await f.run('page.snapshot', { tab_id: f.id });
  f.control.pause(f.id);
  assert.equal(f.control.covered(f.id), true, 'Pause keeps the cover');
  f.control.resume(f.id);
  const taken = assert.rejects(f.click(), { code: 'TAB_NOT_ALLOWED', message: 'The person took this tab back' });
  await f.question();
  f.control.takeBack(f.id);
  await taken;
  await assert.rejects(f.run('page.snapshot', { tab_id: f.id }), { code: 'TAB_NOT_ALLOWED' });
  assert.deepEqual(f.of('tab.released'), [{ tab_id: f.id }]);
});

test('a lost connection cancels the question; a closed tab too', async () => {
  const f = await fixture();
  const offline = assert.rejects(f.click(), { code: 'INTERNAL' });
  await f.question();
  f.control.disconnected();
  await offline;
  const closed = assert.rejects(f.click(), { code: 'TAB_NOT_FOUND' });
  await f.question();
  f.commands.forget(f.id);
  await closed;
});

test('the person hands a tab to a session', async () => {
  const f = await fixture();
  await assert.rejects(f.run('page.snapshot', { tab_id: 1 }), { code: 'TAB_NOT_ALLOWED' });
  f.control.handOver(1, B, 'ask');
  assert.deepEqual([f.of('tab.handed')[0].session_key, f.of('tab.handed')[0].mode], [B.key, 'ask']);
  assert.deepEqual(f.control.handovers().map(item => item.tab_id), [1]);
  assert.equal((await f.run('tabs.list', {}, B)).tabs[0].how, 'handed');
  await f.run('page.snapshot', { tab_id: 1 }, B);
  await assert.rejects(f.run('page.snapshot', { tab_id: 1 }, A), { code: 'TAB_HANDED_TO_OTHER' });
  assert.deepEqual(await f.run('tabs.close', { tab_id: 1 }, B), { released: true }, 'closing gives the tab back');
  assert.ok(f.host.store.has(1));
});

test('a custom approve hook still decides', async () => {
  const asked = [];
  const f = await fixture({ features: ['session.bind'], approve: async question => { asked.push(question.risk.kind); return { allowed: asked.length === 1 }; } });
  await f.click();
  await assert.rejects(f.click(), { code: 'ACTION_DENIED' });
  assert.equal(asked.length, 2);
});

test('the fixtures of the extension\'s gate tests: the question and the download question in the app', async () => {
  const shared = await loadShared();
  const clock = fakeClock();
  const events = [];
  const host = fakeHost();
  host.store.set(5, { id: 5, windowId: 1, url: AT_ACME, title: 'Invoices' });
  const control = createGateControl({ host, shared, emit: (name, data) => events.push({ name, data }), timers: clock });
  control.welcome({ features: APPROVAL, ownOrigins: [] });
  control.adopt(5, A);
  const opened = control.gate.openApproval(5, null, Q());
  const { approval } = control.view(5);
  const { approvalModel, bannerText, countdown } = await import('../apps/browser/ui/gate-model.mjs');
  const model = approvalModel(approval, control.view(5).session);
  assert.equal(model.title, 'Allow this click?');
  assert.equal(model.who, 'Claude · Fix login redirect wants to:');
  assert.equal(model.what, 'Click “Send invoice”');
  assert.equal(model.where, 'On acme.example');
  assert.deepEqual(model.answers.map(item => item.label), ['Deny', 'Allow once', 'Always allow this on acme.example']);
  assert.match(bannerText(control.view(5)), /waiting for your answer/);
  assert.equal(countdown(clock.now() + 299000, clock.now()), '4:59');
  control.answer(approval.id, 'deny');
  assert.equal((await opened.done).outcome, 'denied');
  assert.equal(control.view(5).decisions[0].result, 'denied');

  const download = control.askDownload(D());
  const asked = control.view(5).approval;
  assert.equal(approvalModel(asked, control.view(5).session).title, 'Allow this download?');
  control.answer(asked.id, 'allow_once');
  assert.equal(await download, 'allowed');
});

test('a session\'s download is paused until the person answers', async () => {
  for (const [outcome, expected] of [['allowed', 'resume'], ['denied', 'cancel'], ['expired', 'cancel']]) {
    const calls = [];
    const item = Object.assign(new EventEmitter(), {
      getURL: () => 'https://acme.example/q3.pdf', getFilename: () => 'q3.pdf', getMimeType: () => 'application/pdf', getTotalBytes: () => 10, getReceivedBytes: () => 0,
      getSavePath: () => '/tmp/q3.pdf', getState: () => 'progressing', isPaused: () => false,
      pause: () => calls.push('pause'), resume: () => calls.push('resume'), cancel: () => calls.push('cancel'),
    });
    let answer;
    const bridge = createDownloadsBridge({ tabOfContents: () => ({ id: 10, owned: true }), siteOf: (await loadShared()).siteOf, ask: info => { calls.push(info.session_key); return new Promise(resolve => { answer = resolve; }); } });
    bridge.noteCommand(10, 'input.click', A.key, AT_ACME);
    bridge.started(item, {});
    assert.deepEqual(calls, ['pause', A.key]);
    answer(outcome);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.at(-1), expected);
  }
});

test('the input guard: the browser\'s own shortcuts pass, typing does not; the agent\'s own input is marked', async () => {
  assert.equal(isShortcut({ meta: true, key: 't' }), true);
  assert.equal(isShortcut({ meta: true, key: 'v' }), false, 'paste does not reach the page');
  assert.equal(isShortcut({ key: 'a' }), false);
  const marks = createInputMarks({ linger: 1 });
  const contents = {};
  await marks.during(contents, async () => assert.equal(marks.busy(contents), true));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(marks.busy(contents), false);
});
