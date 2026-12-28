// services/browser-approvals.js over a fake extension (test/helpers/fake-browser-ext.js), no real browser and no terminal: the open requests of
// both kinds in the page shape, the events that are ignored, an update by id, the answer round trip and its races, a disconnect, the lazy expiry,
// the rules and their limits, the five requests of the options page, and the memory of the resolved requests ("Approvals on the server: requests,
// rules, the page API" in docs/design/browser-permissions.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const { bridgeServer, fakeExtension, waitFor } = require('./helpers/fake-browser-ext');
const { createBrowserApprovals } = require('../services/browser-approvals');

const ENGINE = { instance_id: 'eng', name: 'T01' };
const KEY = (task, terminal) => `${ENGINE.instance_id}|${task}|${terminal}`;
const FEATURES = ['session.bind', 'ext.req', 'approval'];
const LABELS = { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' };
// The clock the tests run at, near the timestamps of the sample requests (no request is expired by the real time of the run).
const CLOCK = 1_764_600_050_000;

const action = (over = {}) => ({
  id: 'ap_k3f9x2m1q8', kind: 'action', cmd_id: 'c_41', tab_id: 123, session_key: KEY(21, 'term-b'),
  risk: 'send', method: 'input.click',
  action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
  target: { tag: 'button', role: 'button', name: 'Send invoice', context: null, place: null, href: null, files: null, request: null, script: null, dialog: null },
  site: { key: 'https://acme.example', label: 'acme.example' }, url: 'https://acme.example/invoices/new',
  created_at: 1764600000000, expires_at: 1764600300000, can_always: true,
  answers: ['deny', 'allow_once', 'allow_always'],
  ...over,
});

const site = (over = {}) => ({
  id: 'ap_p7d2q9w8e1', kind: 'site', cmd_id: null, tab_id: 123, session_key: KEY(21, 'term-b'),
  from: { site: { key: 'https://acme.example', label: 'acme.example' }, url: 'https://acme.example/checkout' },
  to: { site: { key: 'https://partner.example', label: 'partner.example' }, url: 'https://partner.example/pay?id=8841' },
  cause: 'page', after_step: 'Clicking Pay now', navigated: true,
  created_at: 1764600001000, expires_at: null,
  answers: ['take_back', 'go_back', 'allow_once', 'allow_handover'],
  ...over,
});

async function setup({ features = FEATURES, callOf = () => null, describe = () => LABELS, liveSessions, now = () => CLOCK, confirmMs, schedule, scheduleIds } = {}) {
  const env = await bridgeServer({ bridgeOptions: { engine: () => ENGINE } });
  const paired = env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Chrome', version: '1.2.0' });
  let notified = 0;
  const approvals = createBrowserApprovals({
    db: env.db,
    now,
    callOf,
    ...(describe ? { describe } : {}),
    ...(liveSessions ? { liveSessions } : {}),
    ...(schedule ? { schedule } : {}),
    ...(scheduleIds ? { scheduleIds } : {}),
    notify: () => { notified += 1; },
    ...(confirmMs ? { confirmMs } : {}),
  });
  approvals.attach(env.bridge);
  const ext = await fakeExtension(env.wsUrl, paired.token, { features });
  let n = 0;
  const ask = async (method, params = {}) => {
    n += 1;
    const id = `q_${n}`;
    ext.send({ type: 'req', id, method, params });
    return waitFor(() => ext.messages.find(message => message.type === 'res' && message.id === id));
  };
  return { ...env, paired, approvals, ext, notified: () => notified, ask };
}

async function teardown(env, ...extras) {
  for (const ext of [env.ext, ...extras]) { try { ext.close(); } catch { /* already closed */ } }
  await env.close();
}

const resolvedEvent = (id, over = {}) => ({
  id, outcome: 'allowed', scope: 'once', by: 'page', reason: null, resolved_at: 1764600042000, ...over,
});

test('an action and a site request reach the list of their task in the page shape, and notify', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', action());
    env.ext.event('approval.requested', site());
    await waitFor(() => env.approvals.list([21]).length === 2);
    assert.ok(env.notified() >= 2, `notify was called (${env.notified()})`);
    assert.deepEqual(env.approvals.list([21]), [
      {
        id: 'ap_k3f9x2m1q8', engine_id: 'eng', kind: 'action', risk: 'send', task_id: '21', terminal_id: 'term-b',
        session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' },
        action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text', element: 'button' },
        site: 'acme.example', to_site: null, cause: null, browser: 'extension', intent: null, after: null,
        created_at: 1764600000000, expires_at: 1764600300000,
        answers: ['deny', 'allow_once', 'allow_always'],
      },
      {
        id: 'ap_p7d2q9w8e1', engine_id: 'eng', kind: 'site', risk: null, task_id: '21', terminal_id: 'term-b',
        session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' },
        action: null, site: 'acme.example', to_site: 'partner.example', cause: 'page', browser: 'extension', intent: null, after: null,
        created_at: 1764600001000, expires_at: null,
        answers: ['take_back', 'allow_once'],
      },
    ]);
    assert.deepEqual(env.approvals.list([22]), [], 'of another task');
    assert.deepEqual(env.approvals.list(['21']), env.approvals.list([21]), 'task ids are compared as numbers');
  } finally { await teardown(env); }
});

test('events without the approval feature, or with a key, an id, a risk or a target that is not right, are ignored', async () => {
  const withoutFeature = await setup({ features: ['session.bind', 'ext.req'] });
  try {
    withoutFeature.ext.event('approval.requested', action());
    withoutFeature.ext.event('tab.state', { tab_id: 7, session_key: KEY(21, 'term-b'), state: 'idle' });
    await waitFor(() => withoutFeature.bridge.tabStates(withoutFeature.paired.browser_id).length === 1);
    assert.deepEqual(withoutFeature.approvals.list([21]), [], 'an extension 1.1.0 cannot be answered');
    assert.equal(withoutFeature.notified(), 0);
  } finally { await teardown(withoutFeature); }

  const env = await setup();
  try {
    env.ext.event('approval.requested', action({ session_key: 'other-engine|21|term-b' }));
    env.ext.event('approval.requested', action({ id: 'ap_BAD' }));
    env.ext.event('approval.requested', action({ id: 'ap_ab' }));
    env.ext.event('approval.requested', action({ id: 'ap_badrisk1', risk: 'Send invoice' }));
    env.ext.event('approval.requested', action({ id: 'ap_badkey01', session_key: 'eng|21' }));
    env.ext.event('approval.requested', action({ id: 'ap_badkey02', session_key: 'eng|21|term-b|extra' }));
    env.ext.event('approval.requested', action({ id: 'ap_badverb1', action: { verb: 'Click it' } }));
    env.ext.event('approval.requested', site({ id: 'ap_nosite01', to: null }));
    env.ext.event('approval.requested', action({ id: 'ap_marker1' }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    assert.deepEqual(env.approvals.list([21]).map(request => request.id), ['ap_marker1']);
  } finally { await teardown(env); }
});

test('an event with an id that is already open updates the request and keeps created_at', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', site({ id: 'ap_update01', created_at: 5000 }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    env.ext.event('approval.requested', site({
      id: 'ap_update01', created_at: 9000, to: { site: { key: 'https://other.example', label: 'other.example' } },
    }));
    await waitFor(() => env.approvals.list([21])[0].to_site === 'other.example');
    const requests = env.approvals.list([21]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].created_at, 5000, 'the moment the question first opened');
    assert.equal(env.notified(), 2);
  } finally { await teardown(env); }
});

test('answer: approval.answer reaches the extension with by page, the page confirmation wins, a second answer loses', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', action());
    await waitFor(() => env.approvals.list([21]).length === 1);
    const pending = env.approvals.answer('ap_k3f9x2m1q8', 'allow_once');
    const message = await waitFor(() => env.ext.messages.find(item => item.type === 'approval.answer'));
    assert.deepEqual(message, { type: 'approval.answer', id: 'ap_k3f9x2m1q8', answer: 'allow_once', by: 'page' });
    env.ext.event('approval.resolved', resolvedEvent('ap_k3f9x2m1q8'));
    assert.deepEqual(await pending, { id: 'ap_k3f9x2m1q8', outcome: 'allowed', scope: 'once', by: 'page', won: true });
    assert.deepEqual(await env.approvals.answer('ap_k3f9x2m1q8', 'deny'), { id: 'ap_k3f9x2m1q8', outcome: 'allowed', scope: 'once', by: 'page', won: false });
    assert.equal(env.ext.messages.filter(item => item.type === 'approval.answer').length, 1, 'no second message for a resolved request');
  } finally { await teardown(env); }
});

test('answer: the panel answers first while the page answer is on its way; a second answer waits for the same confirmation', async () => {
  const panelFirst = await setup();
  try {
    panelFirst.ext.event('approval.requested', action());
    await waitFor(() => panelFirst.approvals.list([21]).length === 1);
    const pending = panelFirst.approvals.answer('ap_k3f9x2m1q8', 'allow_once');
    await waitFor(() => panelFirst.ext.messages.some(item => item.type === 'approval.answer'));
    panelFirst.ext.event('approval.resolved', resolvedEvent('ap_k3f9x2m1q8', { by: 'panel' }));
    assert.deepEqual(await pending, { id: 'ap_k3f9x2m1q8', outcome: 'allowed', scope: 'once', by: 'panel', won: false });
  } finally { await teardown(panelFirst); }

  const env = await setup();
  try {
    env.ext.event('approval.requested', action());
    await waitFor(() => env.approvals.list([21]).length === 1);
    const first = env.approvals.answer('ap_k3f9x2m1q8', 'allow_once');
    await waitFor(() => env.ext.messages.some(item => item.type === 'approval.answer'));
    const second = env.approvals.answer('ap_k3f9x2m1q8', 'deny');
    env.ext.event('approval.resolved', resolvedEvent('ap_k3f9x2m1q8'));
    const [one, two] = await Promise.all([first, second]);
    assert.equal(one.won, true);
    assert.equal(two.won, false);
    assert.deepEqual([two.outcome, two.scope, two.by], ['allowed', 'once', 'page']);
    assert.equal(env.ext.messages.filter(item => item.type === 'approval.answer').length, 1, 'the second answer did not send another message');
  } finally { await teardown(env); }
});

test('answer: BAD_ANSWER, APPROVAL_NOT_FOUND, BROWSER_TIMEOUT and a browser that is gone', async () => {
  const env = await setup({ confirmMs: 50 });
  try {
    env.ext.event('approval.requested', action({ id: 'ap_noalways1', can_always: false }));
    env.ext.event('approval.requested', site({ id: 'ap_sitebad01' }));
    await waitFor(() => env.approvals.list([21]).length === 2);
    const bad = async (id, answer) => {
      try { await env.approvals.answer(id, answer); return null; } catch (error) { return error; }
    };
    const notAllowed = await bad('ap_noalways1', 'allow_always');
    assert.deepEqual([notAllowed.code, notAllowed.status], ['BAD_ANSWER', 400]);
    assert.equal(notAllowed.message, 'This request cannot be answered with that');
    const siteBad = await bad('ap_sitebad01', 'go_back');
    assert.deepEqual([siteBad.code, siteBad.status], ['BAD_ANSWER', 400]);
    const unknown = await bad('ap_unknown1', 'deny');
    assert.deepEqual([unknown.code, unknown.status], ['APPROVAL_NOT_FOUND', 404]);
    assert.equal(unknown.message, 'There is no such request');
    const timedOut = await bad('ap_noalways1', 'deny');
    assert.deepEqual([timedOut.code, timedOut.status], ['BROWSER_TIMEOUT', 504]);
    assert.equal(timedOut.message, 'The browser did not confirm the answer');

    // The browser goes away before the page answers: the request was already recorded as cancelled.
    await env.ext.close();
    await env.ext.closed;
    await waitFor(() => env.approvals.list([21]).length === 0);
    assert.deepEqual(await env.approvals.answer('ap_sitebad01', 'allow_once'), { id: 'ap_sitebad01', outcome: 'cancelled', scope: null, by: 'system', won: false });
  } finally { await teardown(env); }
});

test('a disconnected browser cancels its open requests, and a replaced connection does the same', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', action({ id: 'ap_disc001' }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    await env.ext.close();
    await env.ext.closed;
    await waitFor(() => env.approvals.list([21]).length === 0);
    const gone = env.approvals.get('ap_disc001');
    assert.equal(gone.state, 'resolved');
    assert.equal(gone.outcome, 'cancelled');
    assert.equal(gone.by, 'system');

    // A newer connection of the same browser replaces the old one: also a disconnect.
    const again = await fakeExtension(env.wsUrl, env.paired.token, { features: FEATURES });
    try {
      again.event('approval.requested', site({ id: 'ap_disc002' }));
      await waitFor(() => env.approvals.list([21]).length === 1);
      const replaced = await fakeExtension(env.wsUrl, env.paired.token, { features: FEATURES });
      try {
        await waitFor(() => env.approvals.list([21]).length === 0);
        const cancelled = env.approvals.get('ap_disc002');
        assert.deepEqual([cancelled.state, cancelled.outcome, cancelled.by], ['resolved', 'cancelled', 'system']);
      } finally { replaced.close(); }
    } finally { again.close(); }
  } finally { await teardown(env); }
});

test('an action request past expires_at plus a minute is dropped by list as expired; site requests have no limit', async () => {
  let clock = 1_000_000;
  const env = await setup({ now: () => clock });
  try {
    env.ext.event('approval.requested', action({ id: 'ap_expiry01', created_at: 1_000_000, expires_at: 1_000_500 }));
    env.ext.event('approval.requested', site({ id: 'ap_expiry02', created_at: 1_000_000 }));
    await waitFor(() => env.approvals.list([21]).length === 2);
    clock = 1_000_500 + 60_000;
    assert.equal(env.approvals.list([21]).length, 2, 'still inside the minute of grace');
    clock += 1;
    assert.deepEqual(env.approvals.list([21]).map(request => request.id), ['ap_expiry02'], 'the site request never expires by itself');
    const gone = env.approvals.get('ap_expiry01');
    assert.deepEqual([gone.state, gone.outcome, gone.by], ['resolved', 'expired', 'system']);
  } finally { await teardown(env); }
});

test('rules: allowed always writes one rule per session and site, a second kind extends it', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', action({ id: 'ap_rule0001' }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    env.ext.event('approval.resolved', resolvedEvent('ap_rule0001', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(KEY(21, 'term-b')).length === 1);
    assert.deepEqual(env.approvals.rulesFor(KEY(21, 'term-b')), [{ site: 'https://acme.example', kinds: ['send'] }]);
    const stored = JSON.parse(env.db.prepare("SELECT value FROM system_state WHERE key = 'browser_permissions_v1'").get().value);
    assert.equal(stored.default_mode, 'ask');
    assert.equal(stored.rules.length, 1);
    const [rule] = stored.rules;
    assert.match(rule.id, /^r_[0-9a-f]{8}$/);
    assert.equal(rule.session_key, KEY(21, 'term-b'));
    assert.deepEqual(rule.session, LABELS);
    assert.equal(rule.site, 'https://acme.example');
    assert.deepEqual(rule.kinds, ['send']);
    assert.equal(typeof rule.created_at, 'number');

    env.ext.event('approval.requested', action({
      id: 'ap_rule0002', risk: 'request:POST',
      action: { verb: 'request', name: null, n: null, http_method: 'POST', why: 'method' },
    }));
    await waitFor(() => env.approvals.list([21]).some(request => request.id === 'ap_rule0002'));
    env.ext.event('approval.resolved', resolvedEvent('ap_rule0002', { scope: 'always', by: 'panel' }));
    await waitFor(() => env.approvals.rulesFor(KEY(21, 'term-b'))[0].kinds.length === 2);
    assert.deepEqual(env.approvals.rulesFor(KEY(21, 'term-b')), [{ site: 'https://acme.example', kinds: ['send', 'request:POST'] }]);
    const extended = JSON.parse(env.db.prepare("SELECT value FROM system_state WHERE key = 'browser_permissions_v1'").get().value);
    assert.equal(extended.rules.length, 1, 'one rule per session and site');
    assert.equal(extended.rules[0].kinds.length, 2);
  } finally { await teardown(env); }
});

test('rules: once, a site handover and secret never write a rule; a rule keeps at most 12 kinds', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', action({ id: 'ap_once001' }));
    env.ext.event('approval.requested', site({ id: 'ap_hand0001' }));
    await waitFor(() => env.approvals.list([21]).length === 2);
    env.ext.event('approval.resolved', resolvedEvent('ap_once001'));
    env.ext.event('approval.resolved', resolvedEvent('ap_hand0001', { scope: 'handover' }));
    await waitFor(() => env.approvals.get('ap_once001').state === 'resolved' && env.approvals.get('ap_hand0001').state === 'resolved');
    assert.deepEqual(env.approvals.rulesFor(KEY(21, 'term-b')), [], 'once and handover save nothing');

    env.ext.event('approval.requested', action({ id: 'ap_secret01', risk: 'secret', can_always: true, site: { key: 'https://secret.example', label: 'secret.example' } }));
    await waitFor(() => env.approvals.list([21]).some(request => request.id === 'ap_secret01'));
    assert.deepEqual(env.approvals.list([21]).find(request => request.id === 'ap_secret01').answers, ['deny', 'allow_once'], 'never offers always');
    env.ext.event('approval.resolved', resolvedEvent('ap_secret01', { scope: 'always' }));
    await waitFor(() => env.approvals.get('ap_secret01').state === 'resolved');
    assert.deepEqual(env.approvals.rulesFor(KEY(21, 'term-b')), [], 'secret never');

    const kinds = ['send', 'submit', 'delete', 'pay', 'upload', 'download', 'script', 'dialog', 'request:GET', 'request:POST', 'request:PUT', 'request:DELETE', 'request:PATCH'];
    for (let i = 0; i < kinds.length; i += 1) {
      const id = `ap_kind${String(i).padStart(4, '0')}`;
      env.ext.event('approval.requested', action({ id, risk: kinds[i], site: { key: 'https://kinds.example', label: 'kinds.example' } }));
      await waitFor(() => env.approvals.list([21]).some(request => request.id === id));
      env.ext.event('approval.resolved', resolvedEvent(id, { scope: 'always' }));
      await waitFor(() => env.approvals.get(id).state === 'resolved');
    }
    assert.deepEqual(env.approvals.rulesFor(KEY(21, 'term-b')), [{ site: 'https://kinds.example', kinds: kinds.slice(0, 12) }], 'the 13th kind is dropped');
  } finally { await teardown(env); }
});

test('rules: at most 300; the oldest rule whose session is not live goes first, else the oldest', async () => {
  let live = [];
  const env = await setup({ liveSessions: () => live });
  try {
    const seeded = Array.from({ length: 300 }, (_, index) => ({
      id: `r_${(index + 1).toString(16).padStart(8, '0')}`,
      session_key: KEY(index + 1, `term-${index + 1}`),
      session: LABELS,
      site: `https://site${index + 1}.example`,
      kinds: ['send'],
      created_at: 1000 + index,
    }));
    const write = rules => env.db.prepare(`INSERT INTO system_state (key, value) VALUES ('browser_permissions_v1', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify({ default_mode: 'ask', rules }));
    write(seeded);
    // Rule 21 (created 1020) stays: the oldest rule whose session is not live (created 1000) goes even though it is not the oldest of all.
    live = [{ task_id: '21', terminal_id: 'term-21' }];
    env.ext.event('approval.requested', action({ id: 'ap_newrule1', site: { key: 'https://new.example', label: 'new.example' } }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    env.ext.event('approval.resolved', resolvedEvent('ap_newrule1', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(KEY(21, 'term-b')).length === 1);
    let stored = JSON.parse(env.db.prepare("SELECT value FROM system_state WHERE key = 'browser_permissions_v1'").get().value);
    assert.equal(stored.rules.length, 300);
    assert.equal(stored.rules.some(rule => rule.session_key === KEY(1, 'term-1')), false, 'the oldest non-live rule went');
    assert.equal(stored.rules.some(rule => rule.session_key === KEY(21, 'term-21')), true);

    // Every remaining session is live now: the oldest rule goes.
    live = stored.rules.map(rule => {
      const [, task, terminal] = rule.session_key.split('|');
      return { task_id: task, terminal_id: terminal };
    });
    env.ext.event('approval.requested', action({ id: 'ap_newrule2', session_key: KEY(22, 'term-c'), site: { key: 'https://new2.example', label: 'new2.example' } }));
    await waitFor(() => env.approvals.list([22]).length === 1);
    env.ext.event('approval.resolved', resolvedEvent('ap_newrule2', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(KEY(22, 'term-c')).length === 1);
    stored = JSON.parse(env.db.prepare("SELECT value FROM system_state WHERE key = 'browser_permissions_v1'").get().value);
    assert.equal(stored.rules.length, 300);
    assert.equal(stored.rules.some(rule => rule.session_key === KEY(2, 'term-2')), false, 'with every session live, the oldest went');
  } finally { await teardown(env); }
});

test('rulesFor answers copies, and the rules survive a new service on the same database', async () => {
  const env = await setup();
  try {
    env.ext.event('approval.requested', action());
    await waitFor(() => env.approvals.list([21]).length === 1);
    env.ext.event('approval.resolved', resolvedEvent('ap_k3f9x2m1q8', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(KEY(21, 'term-b')).length === 1);
    const copy = env.approvals.rulesFor(KEY(21, 'term-b'));
    copy[0].kinds.push('delete');
    copy[0].site = 'changed';
    assert.deepEqual(env.approvals.rulesFor(KEY(21, 'term-b')), [{ site: 'https://acme.example', kinds: ['send'] }]);
    const again = createBrowserApprovals({ db: env.db });
    assert.deepEqual(again.rulesFor(KEY(21, 'term-b')), [{ site: 'https://acme.example', kinds: ['send'] }]);
    assert.deepEqual(again.rulesFor(KEY(99, 'term-z')), []);
  } finally { await teardown(env); }
});

test('the five requests of the options page, live flags, errors, and rules.changed after remove and clear but not after prefs.set', async () => {
  let live = [];
  let clock = 1000;
  const env = await setup({ liveSessions: () => live, now: () => clock });
  try {
    assert.deepEqual((await env.ask('rules.list')).result, { default_mode: 'ask', rules: [] });

    // One live rule and one that is not live.
    env.ext.event('approval.requested', action({ id: 'ap_liverule' }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    env.ext.event('approval.resolved', resolvedEvent('ap_liverule', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(KEY(21, 'term-b')).length === 1);
    clock += 10;
    env.ext.event('approval.requested', action({ id: 'ap_deadrule', session_key: KEY(31, 'term-a'), site: { key: 'https://dead.example', label: 'dead.example' } }));
    await waitFor(() => env.approvals.list([31]).length === 1);
    env.ext.event('approval.resolved', resolvedEvent('ap_deadrule', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(KEY(31, 'term-a')).length === 1);

    live = [{ task_id: '21', terminal_id: 'term-b' }];
    const listed = (await env.ask('rules.list')).result;
    assert.equal(listed.default_mode, 'ask');
    assert.deepEqual(listed.rules.map(rule => [rule.session_key, rule.site, rule.kinds, rule.live]), [
      [KEY(31, 'term-a'), 'https://dead.example', ['send'], false],
      [KEY(21, 'term-b'), 'https://acme.example', ['send'], true],
    ], 'newest first, live from the running terminals');

    const unknown = await env.ask('rules.remove', { id: 'r_00000000' });
    assert.equal(unknown.ok, false);
    assert.deepEqual(unknown.error, { code: 'RULE_NOT_FOUND', message: 'There is no such rule' });

    const before = env.ext.messages.length;
    const removed = await env.ask('rules.remove', { id: listed.rules[0].id });
    assert.deepEqual(removed.result, { removed: true });
    await waitFor(() => env.ext.messages.slice(before).some(message => message.type === 'rules.changed'));
    assert.deepEqual((await env.ask('rules.list')).result.rules.map(rule => rule.session_key), [KEY(21, 'term-b')]);

    const beforeClear = env.ext.messages.length;
    assert.deepEqual((await env.ask('rules.clear')).result, { removed: 1 });
    await waitFor(() => env.ext.messages.slice(beforeClear).some(message => message.type === 'rules.changed'));

    const invalid = await env.ask('prefs.set', { default_mode: 'sometimes' });
    assert.equal(invalid.ok, false);
    assert.deepEqual(invalid.error, { code: 'BAD_PARAMS', message: 'default_mode must be ask or free' });
    const beforePrefs = env.ext.messages.length;
    assert.deepEqual((await env.ask('prefs.set', { default_mode: 'free' })).result, { default_mode: 'free' });
    assert.deepEqual((await env.ask('prefs.get')).result, { default_mode: 'free' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(env.ext.messages.slice(beforePrefs).some(message => message.type === 'rules.changed'), false, 'prefs.set tells no browser');
  } finally { await teardown(env); }
});

test('the resolved requests are kept for 10 minutes, the latest 100', async () => {
  let clock = 100_000;
  const env = await setup({ now: () => clock });
  try {
    const ids = Array.from({ length: 105 }, (_, index) => `ap_keep${String(index).padStart(4, '0')}`);
    for (const id of ids) env.ext.event('approval.requested', action({ id, created_at: clock, expires_at: clock + 300_000 }));
    await waitFor(() => env.approvals.list([21]).length === 105);
    for (const id of ids) env.ext.event('approval.resolved', resolvedEvent(id, { outcome: 'denied', scope: null, by: 'panel', resolved_at: clock }));
    await waitFor(() => env.approvals.get(ids[104]).state === 'resolved');
    assert.equal(env.approvals.get(ids[0]), null, 'the oldest five are forgotten');
    assert.equal(env.approvals.get(ids[4]), null);
    assert.equal(env.approvals.get(ids[5]).state, 'resolved');
    assert.equal(env.approvals.get(ids[104]).outcome, 'denied');
    clock += 10 * 60_000 + 1;
    assert.equal(env.approvals.get(ids[104]), null, 'after ten minutes');
  } finally { await teardown(env); }
});

// "Schedule session" in docs/design/browser-permissions.md: a scheduled script is one fixed session of its schedule, so "Always allow" rules carry over to
// the next run, and they are live as long as the schedule's grant is.
test('a schedule is one session: its rule is kept under the schedule key, named after the schedule, still there for the next run, and live while the grant is', async () => {
  const GRANT = 'g_0123456789abcdef';
  const SCHEDULE_KEY = `${ENGINE.instance_id}|schedule|${GRANT}`;
  let ids = [GRANT];
  const env = await setup({
    liveSessions: () => [], scheduleIds: () => ids,
    schedule: id => (id === GRANT && ids.includes(GRANT) ? { name: 'Nightly report', task_id: '12', task_title: 'Reports' } : null),
  });
  try {
    assert.equal(env.bridge.sessionKey({ grant_id: GRANT }), SCHEDULE_KEY);
    assert.equal(env.bridge.sessionKey({ grant_id: 'not-a-grant' }), null);
    env.ext.event('approval.requested', action({ id: 'ap_sched0001', session_key: SCHEDULE_KEY }));
    await waitFor(() => env.approvals.list([12]).length === 1);
    const [open] = env.approvals.list([12]);
    assert.deepEqual([open.task_id, open.terminal_id, open.session.name, open.session.task_title], ['12', GRANT, 'Nightly report', 'Reports']);
    env.ext.event('approval.resolved', resolvedEvent('ap_sched0001', { scope: 'always' }));
    await waitFor(() => env.approvals.rulesFor(SCHEDULE_KEY).length === 1);
    // The next run is the same session: its rule is found at once, with no question.
    assert.deepEqual(env.approvals.rulesFor(env.bridge.sessionKey({ grant_id: GRANT })), [{ site: 'https://acme.example', kinds: ['send'] }]);
    const listed = (await env.ask('rules.list')).result;
    assert.deepEqual(listed.rules.map(rule => [rule.session_key, rule.session.name, rule.live]), [[SCHEDULE_KEY, 'Nightly report', true]]);
    ids = [];
    assert.equal((await env.ask('rules.list')).result.rules[0].live, false, 'the schedule is gone: its rule is no longer live');
  } finally { await teardown(env); }
});

test('the request says what the session is doing and what kind of control it is about, and keeps no text of the element', async () => {
  const env = await setup({ callOf: (task, terminal) => (task === '21' && terminal === 'term-b' ? { after: 'toolu_1', intent: 'Submit the report' } : null) });
  try {
    env.ext.event('approval.requested', action({ target: { tag: 'input', type: 'submit', name: 'Go', context: 'SECRET TEXT' } }));
    await waitFor(() => env.approvals.list([21]).length === 1);
    const [request] = env.approvals.list([21]);
    assert.equal(request.action.element, 'button');
    assert.equal(request.intent, 'Submit the report');
    assert.equal(request.after, 'toolu_1');
    assert.ok(!JSON.stringify(request).includes('SECRET'));
  } finally { await teardown(env); }
});

test('how a question ends is kept in the database: the recent ones for the pages, all of a session for its chat', async () => {
  let at = CLOCK;
  const env = await setup({ now: () => at, callOf: () => ({ after: 'toolu_9', intent: '' }) });
  try {
    env.ext.event('approval.requested', action());
    env.ext.event('approval.requested', site());
    await waitFor(() => env.approvals.list([21]).length === 2);
    env.ext.event('approval.resolved', resolvedEvent('ap_k3f9x2m1q8', { by: 'panel', resolved_at: CLOCK }));
    env.ext.event('approval.resolved', resolvedEvent('ap_p7d2q9w8e1', { outcome: 'expired', scope: null, by: 'timer', resolved_at: CLOCK + 1 }));
    await waitFor(() => env.approvals.sessionAnswers(21, 'term-b').length === 2);
    assert.deepEqual(env.approvals.sessionAnswers(21, 'term-b').map(item => [item.id, item.outcome, item.by, item.verb, item.name, item.site, item.after]), [
      ['ap_k3f9x2m1q8', 'allowed', 'panel', 'click', 'Send invoice', 'acme.example', 'toolu_9'],
      ['ap_p7d2q9w8e1', 'expired', 'timer', null, null, 'partner.example', 'toolu_9'],
    ]);
    assert.equal(env.approvals.recentAnswers([21]).length, 2);
    assert.deepEqual(env.approvals.recentAnswers([22]), []);
    assert.deepEqual(env.approvals.sessionAnswers(21, 'other'), []);
    at = CLOCK + 11 * 60_000;
    assert.deepEqual(env.approvals.recentAnswers([21]), [], 'not news after ten minutes');
    assert.equal(env.approvals.sessionAnswers(21, 'term-b').length, 2, 'the chat keeps its rows');
    const again = createBrowserApprovals({ db: env.db });
    assert.equal(again.sessionAnswers(21, 'term-b').length, 2, 'after a restart of the server');
  } finally { await teardown(env); }
});
