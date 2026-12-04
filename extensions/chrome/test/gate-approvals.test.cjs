// The action questions of the gate, without a browser ("The gate: questions, rules, modes" in docs/design/browser-permissions.md, extension
// 1.2.0): who asks when, the life of a question (the three answers, expiry, Stop, the page gone, a moved tab), WAITING_FOR_USER, rules and
// the local additions, the modes of a handover, the decisions, the download question, and what a reload keeps. The clock and the timers are
// fake, so the 5 minutes pass at once.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const A = { key: 'eng|21|term-a', task_id: '21', terminal_id: 'term-a', name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude', engine: 'T01' };
const B = { key: 'eng|22|term-b', task_id: '22', terminal_id: 'term-b', name: 'build-1', task_title: 'Write the report', agent: 'opencode', engine: 'T01' };
const ACME = 'https://acme.example';
const AT_ACME = 'https://app.acme.example/x';
const APPROVAL = ['session.bind', 'approval'];

async function makeGate({ features = APPROVAL } = {}) {
  const { createGate, LIMITS } = await import('../gate.js');
  const { siteOf } = await import('../site.js');
  const { stepOf, stepText, stepImperative } = await import('../steps.js');
  let clock = 1000000;
  const timers = [],
    emitted = [],
    states = [];
  const gate = createGate({
    now: () => clock,
    siteOf,
    stepOf,
    stepText,
    stepImperative,
    emit: (name, data) => emitted.push({
      name,
      data
    }),
    onState: (id, state) => states.push([id, state]),
    setTimer: (fn, ms) => {
      const t = { fn, at: clock + ms, ms };
      timers.push(t);
      return t;
    },
    clearTimer: h => {
      const i = timers.indexOf(h);
      if (i >= 0) timers.splice(i, 1);
    }
  });
  gate.configure({ features });
  const advance = ms => {
    clock += ms;
    for (const t of [...timers]) if (t.at <= clock) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
  };
  return {
    gate,
    LIMITS,
    clock: () => clock,
    advance,
    emitted,
    states,
    timers,
    events: name => emitted.filter(e => e.name === name).map(e => e.data)
  };
}

const hand = (gate, id, session = A, url = AT_ACME, mode = 'ask') => gate.handOver(id, { session, url, mode });

// The question of a click on "Send invoice": the fields the classifier builds ("The life of an action question" in docs/design/browser-permissions.md).
const Q = (over = {}) => ({
  risk: 'send',
  method: 'input.click',
  action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
  target: {
    tag: 'button', role: 'button', name: 'Send invoice', context: 'In the form “New invoice”', place: 'bottom right',
    href: null, files: null, dir: null, request: null, script: null, dialog: null
  },
  site: { key: ACME, label: 'acme.example' },
  url: 'https://app.acme.example/invoices/new',
  can_always: true,
  ring: { ref: 'e1', rect: { x: 10, y: 20, w: 30, h: 40 } },
  ...over
});

// A command as the brief's fakes build it: its step is named after the click (as background.js does before it asks).
function command(gate, id, session = A, cmdId = 'c_1') {
  const m = gate.armMeta({ session, ...(cmdId ? { cmd_id: cmdId } : {}) });
  m.holds = 0;
  m.unholds = 0;
  m.hold = () => {
    m.holds++;
  };
  m.unhold = () => {
    m.unholds++;
  };
  gate.attach(m, id);
  gate.begin(m, id, 'input.click', { target: { ref: 'e1' } }, false);
  gate.nameStep(m, { clicked: { name: 'Send invoice' } });
  return m;
}

// The download info downloads.js passes ("A download (`askDownload(info)`)" in docs/design/browser-permissions.md).
const D = (over = {}) => ({
  tab_id: 5,
  session_key: A.key,
  filename: 'q3.pdf',
  bytes: 214032,
  url: 'https://acme.example/reports/q3.pdf',
  site_url: AT_ACME,
  ...over
});

test('the policy: who asks when', async () => {
  const h = await makeGate();
  const { gate } = h;
  const ask = (id, session, kind, where = {}) => gate.asks(id, session, { kind, can_always: true }, {
    handed: true,
    siteKey: ACME,
    ...where
  });
  hand(gate, 5);
  // A bound handover in mode ask: every risky kind asks, also a script.
  for (const kind of ['send', 'delete', 'pay', 'submit', 'upload', 'download', 'dialog', 'request:POST', 'script']) assert.equal(ask(5, A, kind), true, kind);
  // Mode free: nothing asks except the NEVER kinds.
  hand(gate, 6, A, AT_ACME, 'free');
  for (const kind of ['send', 'script', 'download', 'request:POST', 'dialog']) assert.equal(ask(6, A, kind), false, kind);
  for (const kind of ['secret', 'own_page', 'frame']) assert.equal(ask(6, A, kind), true, kind);
  // A legacy handover without a session (C.7): every kind asks, also a script; rules are looked up for the command's session.
  gate.restore({
    handovers: [[7, {
      sites: [{ key: ACME, label: 'acme.example' }],
      mode: 'ask',
      since: 1,
      last_allowed_url: AT_ACME
    }]]
  });
  for (const kind of ['send', 'script', 'secret', 'own_page', 'frame']) assert.equal(ask(7, A, kind), true, kind);
  // A tab a session opened (no handover): a script never asks, everything else does.
  assert.equal(ask(8, A, 'script', { handed: false }), false);
  for (const kind of ['send', 'secret', 'own_page', 'frame', 'download']) assert.equal(ask(8, A, kind, { handed: false }), true, kind);
  // A rule covers its exact kind on its exact site for that session.
  gate.noteRules(A, [{ site: ACME, kinds: ['send', 'request:POST'] }]);
  assert.equal(ask(5, A, 'send'), false);
  assert.equal(ask(5, A, 'request:POST'), false);
  assert.equal(ask(5, A, 'request:PUT'), true, 'request:POST does not cover request:PUT');
  assert.equal(ask(5, B, 'send'), true, 'another session is not covered');
  assert.equal(gate.covers(A.key, ACME, 'request:POST'), true);
  assert.equal(gate.covers(A.key, ACME, 'request:PUT'), false);
  assert.equal(gate.covers(A.key, 'https://other.example', 'send'), false, 'another site is not covered');
  assert.equal(gate.covers(A.key, ACME, 'secret'), false, 'a NEVER kind is never covered');
  assert.equal(gate.covers(null, ACME, 'send'), false);
  assert.equal(gate.covers(A.key, null, 'send'), false);
  assert.equal(gate.covers(A.key, ACME, undefined), false);
  // Every rule of a site is not needed twice: the list is replaced, cleaned and cut.
  gate.noteRules(A, [null, { site: 5, kinds: ['send'] }, { site: ACME, kinds: ['send', 7, null] }]);
  assert.equal(gate.covers(A.key, ACME, 'send'), true);
  gate.noteRules(A, Array.from({ length: 60 }, (_, i) => ({ site: ACME, kinds: ['k' + i] })));
  assert.equal(gate.covers(A.key, ACME, 'k49'), true);
  assert.equal(gate.covers(A.key, ACME, 'k50'), false, 'at most 50 items');
  for (let i = 0; i < 200; i++) gate.noteRules({ key: 's' + i }, [{ site: ACME, kinds: ['send'] }]);
  assert.equal(gate.covers(A.key, ACME, 'k49'), false, 'the oldest list is dropped');
  assert.equal(gate.covers('s0', ACME, 'send'), true);
  assert.equal(gate.covers('s199', ACME, 'send'), true);
  // No session, no approval in the welcome: nothing asks.
  assert.equal(gate.asks(5, null, { kind: 'send' }, { handed: true, siteKey: ACME }), false);
  gate.configure({ features: ['session.bind'] });
  for (const kind of ['send', 'script', 'secret', 'own_page', 'frame']) assert.equal(ask(5, A, kind), false, kind);
});

test('a question: the events, the hold, the step, the state and the ring', async () => {
  const h = await makeGate();
  const { gate } = h;
  hand(gate, 5);
  const m = command(gate, 5, A, 'c_1');
  const before = h.emitted.length;
  const { approval, done } = gate.openApproval(5, m, Q());
  const names = h.emitted.slice(before).map(e => e.name);
  assert.deepEqual(names.slice(0, 2), ['approval.requested', 'cmd.held'], 'the question first, then the held command');
  const requested = h.events('approval.requested').at(-1);
  assert.deepEqual(requested, approval, 'the event is exactly the public question');
  assert.match(approval.id, /^ap_[a-z0-9]{10}$/);
  assert.deepEqual({ ...approval, id: '<id>' }, {
    id: '<id>',
    kind: 'action',
    cmd_id: 'c_1',
    tab_id: 5,
    session_key: A.key,
    risk: 'send',
    method: 'input.click',
    action: Q().action,
    target: Q().target,
    site: { key: ACME, label: 'acme.example' },
    url: 'https://app.acme.example/invoices/new',
    created_at: h.clock(),
    expires_at: h.clock() + h.LIMITS.approvalMs,
    can_always: true,
    answers: ['deny', 'allow_once', 'allow_always']
  });
  assert.deepEqual(h.events('cmd.held').at(-1), {
    id: 'c_1',
    approval_id: approval.id,
    expires_at: approval.expires_at,
    brief: { verb: 'click', name: 'Send invoice', n: null, http_method: null, site: 'acme.example' }
  });
  assert.equal(m.holds, 1, 'the command timer is paused');
  assert.equal(m.unholds, 0);
  assert.equal(m.step.state, 'waiting');
  assert.equal(gate.stateOf(5), 'waiting');
  assert.equal(h.events('tab.state').filter(e => e.tab_id === 5 && e.state === 'waiting').length, 1, 'one state event');
  // The ring is for the panel and the page, never an event.
  assert.equal('ring' in requested, false);
  assert.deepEqual(gate.approvalOf(5), { ...approval, ring: Q().ring });
  assert.deepEqual(gate.view(5).approval, { ...approval, ring: Q().ring });
  assert.deepEqual(gate.findApproval(approval.id), { tab_id: 5, kind: 'action' });
  assert.equal(gate.findApproval('ap_nope'), null);
  assert.equal(gate.openCount(), 1);
  // A question without "Always allow" (a NEVER kind) says so in its answers.
  const m2 = command(gate, 6, A, 'c_2');
  const secret = gate.openApproval(6, m2, Q({ risk: 'secret', can_always: true }));
  assert.deepEqual([secret.approval.can_always, secret.approval.answers], [false, ['deny', 'allow_once']]);
  // A download question has no command and no `cmd.held`.
  hand(gate, 7, A, AT_ACME, 'ask');
  const held = h.events('cmd.held').length;
  const download = gate.askDownload(D({ tab_id: 7 }));
  assert.equal(typeof download.then, 'function');
  assert.equal(h.events('cmd.held').length, held);
  assert.equal(gate.approvalOf(7).cmd_id, null);
});

test('each answer: deny, allow once, allow always', async () => {
  const h = await makeGate();
  const { gate } = h;
  hand(gate, 5);
  // Deny: the command is not resumed, the step stays for the caller to end, and the decision is kept.
  const m1 = command(gate, 5, A, 'c_1');
  const q1 = gate.openApproval(5, m1, Q());
  assert.deepEqual(gate.answerApproval(q1.approval.id, 'deny', 'panel'), { won: true, outcome: 'denied', scope: null });
  assert.deepEqual(await q1.done, { outcome: 'denied', scope: null, reason: null });
  assert.deepEqual(h.events('approval.resolved').at(-1), {
    id: q1.approval.id,
    outcome: 'denied',
    scope: null,
    by: 'panel',
    reason: null,
    resolved_at: h.clock()
  });
  assert.equal(h.events('cmd.resumed').length, 0);
  assert.equal(m1.unholds, 0);
  assert.equal(gate.approvalOf(5), null);
  assert.deepEqual(gate.view(5).decisions[0], {
    at: h.clock(),
    text: 'Click “Send invoice”',
    result: 'denied',
    verb: 'click',
    name: 'Send invoice'
  });
  // A second answer finds nothing and sends nothing.
  assert.deepEqual(gate.answerApproval(q1.approval.id, 'allow_once'), { won: false, outcome: null, scope: null });
  assert.equal(h.events('approval.resolved').length, 1);
  // Allow once: the command goes on.
  const m2 = command(gate, 5, A, 'c_2');
  const q2 = gate.openApproval(5, m2, Q());
  assert.deepEqual(gate.answerApproval(q2.approval.id, 'allow_once', 'page'), { won: true, outcome: 'allowed', scope: 'once' });
  assert.deepEqual(await q2.done, { outcome: 'allowed', scope: 'once', reason: null });
  assert.equal(m2.unholds, 1);
  assert.equal(m2.step.state, 'running');
  assert.deepEqual(h.events('cmd.resumed').at(-1), { id: 'c_2' });
  assert.deepEqual(h.events('approval.resolved').at(-1), {
    id: q2.approval.id,
    outcome: 'allowed',
    scope: 'once',
    by: 'page',
    reason: null,
    resolved_at: h.clock()
  });
  assert.equal(gate.view(5).decisions[0].result, 'allowed_once');
  // Allow always: the local addition covers the same kind on that site until it is dropped or a new welcome comes.
  const m3 = command(gate, 5, A, 'c_3');
  const q3 = gate.openApproval(5, m3, Q());
  assert.deepEqual(gate.answerApproval(q3.approval.id, 'allow_always'), { won: true, outcome: 'allowed', scope: 'always' });
  assert.equal(gate.view(5).decisions[0].result, 'allowed_always');
  assert.equal(gate.covers(A.key, ACME, 'send'), true);
  assert.equal(gate.asks(5, A, { kind: 'send', can_always: true }, { handed: true, siteKey: ACME }), false);
  gate.dropLocalRules();
  assert.equal(gate.asks(5, A, { kind: 'send', can_always: true }, { handed: true, siteKey: ACME }), true);
  const m4 = command(gate, 5, A, 'c_4');
  const q4 = gate.openApproval(5, m4, Q());
  gate.answerApproval(q4.approval.id, 'allow_always');
  assert.equal(gate.covers(A.key, ACME, 'send'), true);
  gate.configure({ features: APPROVAL });
  assert.equal(gate.covers(A.key, ACME, 'send'), false, 'a new welcome drops the local additions');
  // The method stays exact: always on a POST leaves a PUT asking.
  const m5 = command(gate, 5, A, 'c_5');
  const q5 = gate.openApproval(5, m5, Q({ risk: 'request:POST' }));
  gate.answerApproval(q5.approval.id, 'allow_always');
  assert.equal(gate.asks(5, A, { kind: 'request:POST', can_always: true }, { handed: true, siteKey: ACME }), false);
  assert.equal(gate.asks(5, A, { kind: 'request:PUT', can_always: true }, { handed: true, siteKey: ACME }), true);
  // A question that does not offer "always" refuses it.
  const m6 = command(gate, 5, A, 'c_6');
  const q6 = gate.openApproval(5, m6, Q({ risk: 'own_page', can_always: true }));
  assert.deepEqual(q6.approval.answers, ['deny', 'allow_once']);
  assert.throws(() => gate.answerApproval(q6.approval.id, 'allow_always'), /BAD_PARAMS: This question cannot be answered with that/);
});

test('an expired question: 300 s, by timer, no answer is a decision, a late answer wins nothing', async () => {
  const h = await makeGate();
  const { gate } = h;
  hand(gate, 5);
  const m = command(gate, 5, A, 'c_1');
  const { approval, done } = gate.openApproval(5, m, Q());
  h.advance(h.LIMITS.approvalMs - 1);
  assert.notEqual(gate.approvalOf(5), null, 'still waiting a millisecond before');
  h.advance(1);
  assert.equal(gate.approvalOf(5), null);
  assert.deepEqual(await done, { outcome: 'expired', scope: null, reason: null });
  assert.deepEqual(h.events('approval.resolved').at(-1), {
    id: approval.id,
    outcome: 'expired',
    scope: null,
    by: 'timer',
    reason: null,
    resolved_at: h.clock()
  });
  assert.equal(gate.view(5).decisions[0].result, 'no_answer');
  assert.equal(gate.view(5).decisions[0].text, 'Click “Send invoice”');
  assert.equal(m.unholds, 0, 'nothing runs when nobody answered');
  assert.deepEqual(gate.answerApproval(approval.id, 'deny'), { won: false, outcome: null, scope: null });
  assert.equal(h.events('approval.resolved').length, 1);
});

test('WAITING_FOR_USER: one per tab, 20 per browser, and nothing else runs in the tab', async () => {
  const h = await makeGate();
  const { gate } = h;
  hand(gate, 5);
  const m = command(gate, 5, A, 'c_1');
  gate.openApproval(5, m, Q());
  assert.throws(() => gate.openApproval(5, null, Q()), /WAITING_FOR_USER: A question to the person is open for this tab; nothing else runs there until they answer/);
  // Reads and acting commands alike; a sessionless command passes.
  const tab = { id: 5, url: AT_ACME };
  assert.throws(() => gate.preflight(gate.armMeta({ session: A }), 'page.snapshot', { tab_id: 5 }, tab), /WAITING_FOR_USER/);
  assert.throws(() => gate.preflight(gate.armMeta({ session: A }), 'input.click', { tab_id: 5, target: { ref: 'e1' } }, tab), /WAITING_FOR_USER/);
  assert.doesNotThrow(() => gate.preflight(gate.armMeta({}), 'tabs.close', { tab_id: 5, auto: true }, tab));
  // 20 open questions in one browser, the 21st is refused.
  const many = await makeGate();
  for (let i = 0; i < many.LIMITS.approvals; i++) many.gate.openApproval(300 + i, command(many.gate, 300 + i, A, 'c_' + i), Q());
  assert.equal(many.gate.openCount(), many.LIMITS.approvals);
  assert.throws(() => many.gate.openApproval(400, null, Q()), /WAITING_FOR_USER: Too many questions to the person are open in this browser/);
  // The commands already waiting in the tab's queue are refused when the question opens.
  const q = await makeGate();
  hand(q.gate, 7);
  const first = command(q.gate, 7, A, 'c_first');
  await q.gate.enter(first, 7);
  const waiting = [];
  for (let i = 0; i < 2; i++) {
    const w = q.gate.armMeta({ session: A });
    q.gate.attach(w, 7);
    q.gate.begin(w, 7, 'input.hover', { target: { ref: 'e1' } }, true);
    waiting.push(q.gate.enter(w, 7));
  }
  assert.equal(q.gate.view(7).queued, 2);
  q.gate.openApproval(7, first, Q());
  for (const p of waiting) await assert.rejects(p, /WAITING_FOR_USER: A question to the person is open for this tab; nothing else runs there until they answer/);
  assert.equal(q.gate.view(7).queued, 0);
  assert.equal(q.gate.runtime(7).waiting.length, 0);
  assert.deepEqual(q.gate.view(7).steps.slice(0, 2).map(s => s.state), ['refused', 'refused']);
});

test('Stop, the tab gone, a moved tab and the socket closed close the question the right way', async () => {
  const h = await makeGate();
  const { gate } = h;
  // Stop: cancelled / stopped, and the held command is aborted as any running one.
  hand(gate, 5);
  const m = command(gate, 5, A, 'c_1');
  const q = gate.openApproval(5, m, Q());
  assert.deepEqual(gate.stop(5, 'panel'), { cancelled: 1, refused: 0 });
  assert.equal(gate.approvalOf(5), null);
  assert.deepEqual(h.events('approval.resolved').at(-1), {
    id: q.approval.id,
    outcome: 'cancelled',
    scope: null,
    by: 'panel',
    reason: 'stopped',
    resolved_at: h.clock()
  });
  assert.deepEqual(await q.done, { outcome: 'cancelled', scope: null, reason: 'stopped' });
  await assert.rejects(m.cancel, /STOPPED_BY_USER/);
  assert.equal(gate.stateOf(5), 'stopped');
  assert.deepEqual(gate.view(5).decisions, [], 'a cancelled question is not a decision');
  gate.resume(5);
  // The tab closed, and Take back.
  hand(gate, 6);
  const closed = gate.openApproval(6, command(gate, 6, A, 'c_2'), Q());
  gate.forget(6, new Error('TAB_NOT_FOUND: Tab no longer exists'));
  assert.deepEqual(await closed.done, { outcome: 'cancelled', scope: null, reason: 'tab_closed' });
  assert.equal(h.events('approval.resolved').at(-1).reason, 'tab_closed');
  hand(gate, 7);
  const back = gate.openApproval(7, command(gate, 7, A, 'c_3'), Q());
  gate.forget(7);
  assert.deepEqual(await back.done, { outcome: 'cancelled', scope: null, reason: 'taken_back' });
  // A replaced tab is a new document: the question ends, and the decisions of the old id follow the tab.
  hand(gate, 8);
  const once = gate.openApproval(8, command(gate, 8, A, 'c_4'), Q());
  gate.answerApproval(once.approval.id, 'allow_once');
  const moved = gate.openApproval(8, command(gate, 8, A, 'c_5'), Q());
  gate.move(8, 88);
  assert.deepEqual(await moved.done, { outcome: 'cancelled', scope: null, reason: 'page_changed' });
  assert.equal(gate.approvalOf(88), null);
  assert.deepEqual(gate.view(88).decisions.map(d => d.result), ['allowed_once']);
  assert.deepEqual(gate.view(8).decisions, []);
  // The main frame committed a new document.
  hand(gate, 9);
  const navigated = gate.openApproval(9, command(gate, 9, A, 'c_6'), Q());
  gate.pageChanged(9);
  assert.deepEqual(await navigated.done, { outcome: 'cancelled', scope: null, reason: 'page_changed' });
  // A download question is not about that document: it stays and moves with the tab.
  hand(gate, 10);
  const download = gate.askDownload(D({ tab_id: 10 }));
  assert.notEqual(gate.approvalOf(10), null);
  gate.pageChanged(10);
  assert.notEqual(gate.approvalOf(10), null, 'a download question survives pageChanged');
  gate.move(10, 110);
  assert.equal(gate.approvalOf(10), null);
  assert.equal(gate.approvalOf(110).tab_id, 110);
  gate.answerApproval(gate.approvalOf(110).id, 'allow_once');
  assert.equal(await download, 'allowed');
  // The socket closed: every open question is cancelled.
  hand(gate, 11);
  const offlineA = gate.openApproval(11, command(gate, 11, A, 'c_7'), Q());
  hand(gate, 12);
  const offlineB = gate.openApproval(12, command(gate, 12, A, 'c_8'), Q());
  gate.cancelAll('offline');
  assert.deepEqual(await offlineA.done, { outcome: 'cancelled', scope: null, reason: 'offline' });
  assert.deepEqual(await offlineB.done, { outcome: 'cancelled', scope: null, reason: 'offline' });
  assert.equal(h.events('approval.resolved').slice(-2).every(e => e.by === 'system' && e.reason === 'offline'), true);
  assert.equal(gate.openCount(), 0);
});

test('the site question: its decisions, announce, a changed target, and the state that wins', async () => {
  const h = await makeGate();
  const { gate } = h;
  hand(gate, 5);
  const cross = (url = 'https://partner.example/pay') => gate.settle(5, url);
  const home = () => gate.settle(5, AT_ACME);
  // take_back and go_back by the person are refusals; allow once and allow for the handover are not.
  cross();
  gate.answerCrossing(5, 'take_back');
  home();
  cross();
  gate.answerCrossing(5, 'go_back');
  home();
  cross();
  gate.answerCrossing(5, 'allow_once');
  gate.committed(5, AT_ACME);
  home();
  cross();
  gate.answerCrossing(5, 'allow_handover');
  assert.deepEqual(gate.view(5).decisions.map(d => d.result), ['allowed_always', 'allowed_once', 'denied', 'denied']);
  for (const d of gate.view(5).decisions) assert.deepEqual([d.text, d.verb, d.name], ['Go to partner.example', 'go', null]);
  // A question closed by itself is not a decision.
  home();
  gate.settle(5, 'https://other.example/');
  gate.settle(5, AT_ACME);
  assert.equal(gate.view(5).decisions.length, 4);
  assert.equal(gate.crossingOf(5), null, 'a hop back closes it');
  // announce sends every open site question again, under its own id.
  hand(gate, 9);
  gate.settle(9, 'https://partner.example/pay');
  const before = h.events('approval.requested').length;
  gate.announce();
  const sent = h.events('approval.requested').slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, gate.crossingOf(9).id);
  assert.equal(sent[0].kind, 'site');
  // A target that changes in place is sent again with the same id: the agent asks for another address while the question is open.
  hand(gate, 6);
  const tab = id => ({ id, url: AT_ACME });
  assert.throws(() => gate.preflight(gate.armMeta({ session: A }), 'tabs.navigate', { url: 'https://one.example/a' }, tab(6)), /SITE_NOT_ALLOWED/);
  const first = h.events('approval.requested').at(-1);
  assert.throws(() => gate.preflight(gate.armMeta({ session: A }), 'tabs.navigate', { url: 'https://two.example/b' }, tab(6)), /SITE_NOT_ALLOWED/);
  const second = h.events('approval.requested').at(-1);
  assert.equal(second.id, first.id, 'the same question');
  assert.deepEqual([first.to.site.label, second.to.site.label], ['one.example', 'two.example']);
  // The same for the page that hops again while the question is open.
  hand(gate, 8);
  gate.settle(8, 'https://one.example/a');
  const settled = gate.crossingOf(8).id;
  gate.settle(8, 'https://two.example/b');
  const moved = h.events('approval.requested').at(-1);
  assert.equal(moved.id, settled);
  assert.equal(moved.to.site.label, 'two.example');
  // A crossing and an action question on one tab: paused wins.
  hand(gate, 10);
  gate.settle(10, 'https://partner.example/pay');
  const mixed = command(gate, 10, A, 'c_1');
  gate.openApproval(10, mixed, Q());
  assert.equal(gate.stateOf(10), 'paused');
  gate.answerCrossing(10, 'allow_once');
  assert.equal(gate.stateOf(10), 'waiting');
});

test('the mode of a handover, and the handovers that act without asking', async () => {
  const h = await makeGate();
  const { gate } = h;
  assert.throws(() => gate.setMode(5, 'free'), /BAD_PARAMS: This tab is not handed to a session/);
  hand(gate, 5);
  assert.throws(() => gate.setMode(5, 'maybe'), /BAD_PARAMS: Unknown mode/);
  const h5 = gate.setMode(5, 'free');
  assert.equal(h5.mode, 'free');
  assert.equal(gate.handoverOf(5).mode, 'free');
  assert.equal(gate.view(5).handover.mode, 'free');
  assert.equal(gate.asks(5, A, { kind: 'send', can_always: true }, { handed: true, siteKey: ACME }), false);
  assert.equal(gate.asks(5, A, { kind: 'secret' }, { handed: true, siteKey: ACME }), true, 'a NEVER kind still asks');
  gate.setMode(5, 'ask');
  assert.equal(gate.asks(5, A, { kind: 'send', can_always: true }, { handed: true, siteKey: ACME }), true);
  // The free handovers, with the short session shape of the options page.
  hand(gate, 6);
  gate.setMode(6, 'free');
  hand(gate, 7);
  gate.restore({
    handovers: [[8, {
      sites: [{ key: ACME, label: 'acme.example' }],
      mode: 'free',
      since: 1,
      last_allowed_url: AT_ACME
    }]]
  });
  assert.deepEqual(gate.freeHandovers(), [{
    tab_id: 6,
    session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' },
    site: 'acme.example',
    since: h.clock()
  }]);
});

test('a download: allowed at once, asked, and every outcome', async () => {
  const h = await makeGate();
  const { gate } = h;
  // Nothing to ask: no approval feature, no session, no site, mode free, a rule, or the 10 s after an allowed download question.
  gate.configure({ features: ['session.bind'] });
  assert.equal(await gate.askDownload(D()), 'allowed');
  gate.configure({ features: APPROVAL });
  assert.equal(await gate.askDownload(D({ session_key: undefined })), 'allowed');
  assert.equal(await gate.askDownload(D({ site_url: undefined, url: 'chrome://downloads' })), 'allowed');
  hand(gate, 6, A, AT_ACME, 'free');
  assert.equal(await gate.askDownload(D({ tab_id: 6 })), 'allowed');
  hand(gate, 5);
  gate.noteRules(A, [{ site: ACME, kinds: ['download'] }]);
  assert.equal(await gate.askDownload(D()), 'allowed');
  gate.noteRules(A, []);
  // Asked: the question of a file, with no held command and no `cmd.held`.
  const p = gate.askDownload(D());
  const q = gate.approvalOf(5);
  assert.deepEqual({ ...q, id: '<id>', created_at: 0, expires_at: 0 }, {
    id: '<id>',
    kind: 'action',
    cmd_id: null,
    tab_id: 5,
    session_key: A.key,
    risk: 'download',
    method: 'download',
    action: { verb: 'download', name: 'q3.pdf', n: null, http_method: null, why: 'download' },
    target: {
      tag: null, role: null, name: 'q3.pdf', context: null, place: null, href: null,
      files: [{ name: 'q3.pdf', bytes: 214032 }], dir: null, request: null, script: null, dialog: null
    },
    site: { key: ACME, label: 'acme.example' },
    url: '',
    created_at: 0,
    expires_at: 0,
    can_always: true,
    answers: ['deny', 'allow_once', 'allow_always'],
    ring: null
  });
  assert.equal(q.expires_at - q.created_at, h.LIMITS.approvalMs);
  assert.equal(h.events('cmd.held').length, 0);
  gate.answerApproval(q.id, 'allow_once');
  assert.equal(await p, 'allowed');
  // The click that started that download was allowed: the next downloads of the tab follow for 10 s.
  assert.equal(gate.approvalOf(5), null);
  assert.equal(await gate.askDownload(D()), 'allowed');
  h.advance(h.LIMITS.downloadOkMs);
  const denied = gate.askDownload(D());
  gate.answerApproval(gate.approvalOf(5).id, 'deny');
  assert.equal(await denied, 'denied');
  const expired = gate.askDownload(D());
  h.advance(h.LIMITS.approvalMs);
  assert.equal(await expired, 'expired');
  const cancelled = gate.askDownload(D());
  gate.cancelAll('offline');
  assert.equal(await cancelled, 'cancelled');
  // While another question is open the download is refused.
  const other = command(gate, 5, A, 'c_1');
  gate.openApproval(5, other, Q());
  assert.equal(await gate.askDownload(D()), 'denied');
  // The decision of a download names the file.
  gate.answerApproval(gate.approvalOf(5).id, 'deny');
  assert.equal(gate.view(5).decisions.find(d => d.verb === 'download' && d.result === 'denied').text, 'Download “q3.pdf”');
  // The tab's address is `site_url` when it is given, else the file's own address.
  hand(gate, 9);
  const byUrl = gate.askDownload(D({ tab_id: 9, site_url: undefined }));
  assert.equal(gate.approvalOf(9).site.key, ACME);
  gate.answerApproval(gate.approvalOf(9).id, 'allow_once');
  assert.equal(await byUrl, 'allowed');
});

test('the decisions survive a reload: snapshot, restore, and the limit of 50', async () => {
  const h = await makeGate();
  const { gate } = h;
  hand(gate, 5);
  const once = gate.openApproval(5, command(gate, 5, A, 'c_1'), Q());
  gate.answerApproval(once.approval.id, 'allow_once');
  const denial = gate.openApproval(5, command(gate, 5, A, 'c_2'), Q());
  gate.answerApproval(denial.approval.id, 'deny');
  const always = gate.openApproval(5, command(gate, 5, A, 'c_3'), Q());
  gate.answerApproval(always.approval.id, 'allow_always');
  const open = gate.openApproval(5, command(gate, 5, A, 'c_4'), Q());
  const snap = gate.snapshot();
  assert.deepEqual(snap.decisions.map(d => d.result), ['allowed_always', 'denied', 'allowed_once']);
  for (const key of ['approval', 'rules', 'localRules']) assert.equal(key in snap, false, key);
  // Restored into a new gate: the decisions, and neither the question nor the local addition.
  const other = await makeGate();
  other.gate.restore(snap);
  assert.deepEqual(other.gate.view(5).decisions.map(d => d.result), ['allowed_always', 'denied', 'allowed_once']);
  assert.equal(other.gate.approvalOf(5), null);
  assert.equal(other.gate.covers(A.key, ACME, 'send'), false);
  assert.equal(other.gate.findApproval(open.approval.id), null);
  // A moved tab takes its decisions; a question does not survive.
  gate.move(5, 55);
  assert.deepEqual(gate.view(55).decisions.map(d => d.result), ['allowed_always', 'denied', 'allowed_once']);
  // At most 50, newest first.
  const many = await makeGate();
  hand(many.gate, 5);
  for (let i = 0; i < 60; i++) {
    many.advance(1);
    const q = many.gate.openApproval(5, command(many.gate, 5, A, 'c_' + i), Q());
    many.gate.answerApproval(q.approval.id, 'allow_once');
  }
  const kept = many.gate.view(5).decisions;
  assert.equal(kept.length, many.LIMITS.decisions);
  assert.equal(kept[0].at, many.clock());
  assert(kept[0].at > kept.at(-1).at);
  assert.deepEqual(many.gate.snapshot().decisions.length, many.LIMITS.decisions);
  // Restore validates and merges both sources, newest first, the same item once; 50 at most.
  const restoredGate = await makeGate();
  const restored = restoredGate.gate;
  restored.restore(
    { decisions: [
      { at: 30, tab_id: 5, text: 'b', result: 'denied' },
      { at: 'x', tab_id: 5, text: 'bad at', result: 'denied' },
      { at: 10, tab_id: 5, text: 'a', result: 'allowed_once' },
      { at: 20, tab_id: 5, text: 'c', result: 'not a result' },
      { at: 30, tab_id: 5, text: 'b', result: 'denied' }
    ] },
    { decisions: [{ at: 25, tab_id: 5, text: 'd', result: 'no_answer' }] }
  );
  assert.deepEqual(restored.view(5).decisions.map(d => d.text), ['b', 'd', 'a']);
  restored.restore({ decisions: Array.from({ length: 60 }, (_, i) => ({ at: i, tab_id: 5, text: 't' + i, result: 'denied' })) });
  assert.equal(restored.view(5).decisions.length, restoredGate.LIMITS.decisions);
  assert.equal(restored.view(5).decisions[0].text, 't59');
});

test('without `approval` in the welcome: no question, no event, no answer to wait for', async () => {
  const h = await makeGate({ features: ['session.bind'] });
  const { gate } = h;
  hand(gate, 5);
  for (const kind of ['send', 'script', 'secret', 'own_page', 'frame', 'download']) assert.equal(gate.asks(5, A, { kind, can_always: true }, { handed: true, siteKey: ACME }), false, kind);
  // A risky command passes its checks; the crossing asks nothing and sends no approval event.
  const m = command(gate, 5, A, 'c_1');
  assert.doesNotThrow(() => gate.preflight(m, 'input.click', { tab_id: 5, target: { ref: 'e1' } }, { id: 5, url: AT_ACME }));
  assert.equal(gate.settle(5, 'https://partner.example/pay').kind, 'site');
  assert.equal(gate.stateOf(5), 'paused');
  assert.equal(h.events('approval.requested').length, 0);
  assert.throws(() => gate.preflight(m, 'page.snapshot', { tab_id: 5 }, { id: 5, url: 'https://partner.example/pay' }), /SITE_NOT_ALLOWED/);
  assert.equal(gate.answerCrossing(5, 'allow_once') && true, true);
  assert.equal(h.events('approval.resolved').length, 0);
  assert.equal(await gate.askDownload(D()), 'allowed');
});
