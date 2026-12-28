// Browser requests on the page (scripts/h5-shell/attention-browser-requests.mjs): the titles and phrases, the bodies by risk and by cause, the
// countdown, the meta line, the buttons, both notice shapes with their action order and tones, the count, the feedback of an answer and the sentences
// of a failed one ("Browser requests" in docs/design/page-attention.md).
process.env.TZ = 'Asia/Taipei';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const model = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-browser-requests.mjs')).href);
const run = () => {};

// A request as the page gets it (section "A request as the page gets it" of the browser permissions design), with what h5.js adds.
const request = (extra = {}) => ({
  id: 'ap_k3f9x2m1q8', engine_id: '9f2c0e', kind: 'action', risk: 'send', task_id: '21', terminal_id: 'term-b',
  session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' },
  action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
  site: 'acme.example', to_site: null, cause: null, created_at: 1764600000000, expires_at: 1764600300000,
  answers: ['deny', 'allow_once', 'allow_always'], engine_name: 'T01', answer_base: '/api/browser-approvals',
  ...extra,
});
const siteRequest = (extra = {}) => request({ id: 'ap_site1', kind: 'site', risk: null, action: null, to_site: 'partner.example', cause: 'page', expires_at: null, answers: ['take_back', 'allow_once'], ...extra });

test('a request has one key, per engine and id', async () => {
  const { requestKey } = await model();
  assert.equal(requestKey(request()), 'browser-request:9f2c0e|ap_k3f9x2m1q8');
  assert.equal(requestKey(siteRequest()), 'browser-request:9f2c0e|ap_site1');
});

test('the agent of the request, else the session name, else "The session"', async () => {
  const { agentName } = await model();
  assert.equal(agentName(request()), 'Claude');
  assert.equal(agentName(request({ session: { name: 'aider-2', agent: 'aider' } })), 'aider-2', 'an agent the page does not know: the session name');
  assert.equal(agentName(request({ session: { name: 'oc-1', agent: 'opencode' } })), 'oc-1', 'an agent that is gone: the session name');
  assert.equal(agentName(request({ session: { name: 'claude-1' } })), 'claude-1');
  assert.equal(agentName(request({ session: {} })), 'The session');
  assert.equal(agentName(request({ session: null })), 'The session');
});

test('the phrase of every verb, with a name and without one', async () => {
  const { phraseOf } = await model();
  const phrase = action => phraseOf(request({ action }));
  assert.equal(phrase({ verb: 'click', name: 'Send invoice' }), 'click “Send invoice”');
  assert.equal(phrase({ verb: 'click' }), 'click on the page');
  assert.equal(phrase({ verb: 'type', name: 'Email' }), 'type into “Email”');
  assert.equal(phrase({ verb: 'type' }), 'type into a field');
  assert.equal(phrase({ verb: 'press', name: 'Search' }), 'press Enter in “Search”');
  assert.equal(phrase({ verb: 'press' }), 'press Enter');
  assert.equal(phrase({ verb: 'check', name: 'Remember me' }), 'change “Remember me”');
  assert.equal(phrase({ verb: 'check' }), 'change a setting');
  assert.equal(phrase({ verb: 'select', name: 'Country' }), 'choose in “Country”');
  assert.equal(phrase({ verb: 'select' }), 'choose an option');
  assert.equal(phrase({ verb: 'drag', name: 'Card' }), 'drag to “Card”');
  assert.equal(phrase({ verb: 'drag' }), 'drag an item');
  assert.equal(phrase({ verb: 'fill', n: 1 }), 'fill 1 field');
  assert.equal(phrase({ verb: 'fill', n: 3 }), 'fill 3 fields');
  assert.equal(phrase({ verb: 'upload', n: 1 }), 'upload 1 file');
  assert.equal(phrase({ verb: 'upload', n: 2 }), 'upload 2 files');
  assert.equal(phrase({ verb: 'request', http_method: 'POST' }), 'send a POST request');
  assert.equal(phrase({ verb: 'request' }), 'send a request');
  assert.equal(phrase({ verb: 'script' }), 'run a script in the page');
  assert.equal(phrase({ verb: 'dialog' }), 'accept a page dialog');
  assert.equal(phrase({ verb: 'download' }), 'download a file');
  assert.equal(phrase({ verb: 'nonsense' }), 'do this');
});

test('the title of every action and of a site question', async () => {
  const { titleOf } = await model();
  const title = action => titleOf(request({ action }));
  assert.equal(title({ verb: 'click', name: 'Send invoice' }), 'Allow Claude to click “Send invoice”?');
  assert.equal(title({ verb: 'type', name: 'Email' }), 'Allow Claude to type into “Email”?');
  assert.equal(title({ verb: 'press', name: 'Search' }), 'Allow Claude to press Enter in “Search”?');
  assert.equal(title({ verb: 'fill', n: 2 }), 'Allow Claude to fill 2 fields?');
  assert.equal(title({ verb: 'check', name: 'Remember me' }), 'Allow Claude to change “Remember me”?');
  assert.equal(title({ verb: 'upload', n: 1 }), 'Allow Claude to upload 1 file?');
  assert.equal(title({ verb: 'upload', n: 2 }), 'Allow Claude to upload 2 files?');
  assert.equal(title({ verb: 'request', http_method: 'POST' }), 'Allow Claude to send a POST request?');
  assert.equal(title({ verb: 'script' }), 'Allow Claude to run a script in the page?');
  assert.equal(title({ verb: 'dialog' }), 'Allow Claude to accept a page dialog?');
  assert.equal(title({ verb: 'download' }), 'Allow Claude to download a file?');
  assert.equal(titleOf(siteRequest(), {}), 'Allow Claude on partner.example?');
  assert.equal(titleOf(request({ session: { name: 'oc-1', agent: 'opencode' } })), 'Allow oc-1 to click “Send invoice”?');
});

test('the body of every risk, of a request method, and of both causes of a site question', async () => {
  const { bodyOf } = await model();
  const body = risk => bodyOf(request({ risk }));
  assert.equal(body('send'), 'It sends something from acme.example.');
  assert.equal(body('delete'), 'It deletes or removes something on acme.example.');
  assert.equal(body('pay'), 'It pays, orders or confirms on acme.example.');
  assert.equal(body('submit'), 'It submits a form on acme.example.');
  assert.equal(body('upload'), 'Files leave your computer for acme.example.');
  assert.equal(body('request'), 'A request that is not GET can change data on acme.example.');
  assert.equal(body('request:POST'), 'A request that is not GET can change data on acme.example.');
  assert.equal(body('secret'), 'It types into a password, card or code field on acme.example.');
  assert.equal(body('download'), 'It saves a file from acme.example.');
  assert.equal(body('script'), 'A script can do anything on acme.example with your sign-in.');
  assert.equal(body('frame'), 'The click lands in an embedded page T-Agent cannot read.');
  assert.equal(body('dialog'), 'It accepts a dialog of the page on acme.example.');
  assert.equal(body('own_page'), 'It is T-Agent’s own page.');
  assert.equal(bodyOf(siteRequest()), 'The page went there by itself. claude-1 is paused.');
  assert.equal(bodyOf(siteRequest({ cause: 'agent' })), 'claude-1 asked to go there. It is paused.');
});

test('the countdown at several times and after the end', async () => {
  const { leftText, countdownOf } = await model();
  const expires = 300000;
  assert.equal(leftText(expires, 0), '5:00');
  assert.equal(leftText(expires, 48000), '4:12');
  assert.equal(leftText(expires, 299500), '0:00', 'seconds are floored');
  assert.equal(leftText(expires, 300000), '0:00');
  assert.equal(leftText(expires, 999999), '0:00', 'never negative');
  assert.equal(leftText(null, 0), '');
  assert.equal(countdownOf(request({ expires_at: expires }), { now: 48000 }), 'Refused in 4:12.');
  assert.equal(countdownOf(siteRequest(), { now: 48000 }), '', 'a site question has no countdown');
});

test('the meta line, with every part and with one missing', async () => {
  const { metaOf } = await model();
  assert.equal(metaOf(request(), { when: 'now' }), 'Browser · claude-1 · Fix login redirect · T01 · now');
  assert.equal(metaOf(request({ session: { name: 'claude-1', agent: 'claude' } }), { when: '1 min ago' }), 'Browser · claude-1 · T01 · 1 min ago', 'no empty part and its dot');
  assert.equal(metaOf(request({ session: null, engine_name: '' }), { when: 'now' }), 'Browser · now');
});

test('the buttons of an action, with and without "Always allow", and of a site question', async () => {
  const { buttonsOf } = await model();
  const full = buttonsOf(request());
  assert.deepEqual(full.map(button => button.answer), ['deny', 'allow_always', 'allow_once']);
  assert.deepEqual(full.map(button => [button.label, button.look, button.side || null]), [['Deny', 'outlined', 'left'], ['Always allow', 'outlined', null], ['Allow', 'filled', null]]);
  const secret = buttonsOf(request({ risk: 'secret', answers: ['deny', 'allow_once'] }));
  assert.deepEqual(secret.map(button => button.answer), ['deny', 'allow_once']);
  assert.deepEqual(secret.map(button => button.look), ['outlined', 'filled']);
  const site = buttonsOf(siteRequest());
  assert.deepEqual(site.map(button => button.answer), ['take_back', 'allow_once']);
  assert.deepEqual(site.map(button => [button.label, button.look, button.side || null]), [['Take back', 'outlined', 'left'], ['Allow once', 'filled', null]]);
});

test('the phone notice of an action: title, message and the pulled-down rows in their order, with the last in the danger tone', async () => {
  const { noticeOf } = await model();
  const notice = noticeOf(request({ expires_at: 48000 + 4 * 60000 + 12000 }), { phone: true, now: 48000 });
  assert.equal(notice.title, 'Needs you · FIX LOGIN REDIRECT');
  assert.equal(notice.message, 'claude-1 wants to click “Send invoice” on acme.example. Allow it?');
  assert.deepEqual(notice.actions.map(action => [action.answer, action.label, action.tone || null, action.raw || false]), [
    ['allow_once', 'Allow once', null, false],
    ['allow_always', 'Always allow on acme.example', null, true],
    ['deny', 'Deny', 'danger', false],
  ]);
  const secret = noticeOf(request({ risk: 'secret', answers: ['deny', 'allow_once'] }), { phone: true });
  assert.deepEqual(secret.actions.map(action => action.label), ['Allow once', 'Deny'], 'no "Always allow" when the request has none');
  const site = noticeOf(siteRequest(), { phone: true });
  assert.equal(site.message, 'The page went to partner.example. Allow claude-1 there?');
  assert.deepEqual(site.actions.map(action => [action.answer, action.label, action.tone || null]), [['allow_once', 'Allow once', null], ['take_back', 'Take back', 'danger']]);
  const agentCause = noticeOf(siteRequest({ cause: 'agent' }), { phone: true });
  assert.equal(agentCause.message, 'claude-1 wants to go to partner.example. Allow it?');
  assert.equal(noticeOf(request(), { phone: true }).title, 'Needs you · FIX LOGIN REDIRECT', 'the task title when there is one');
  assert.equal(noticeOf(request({ session: { name: 'claude-1', task_title: null }, engine_name: 'T01' }), { phone: true }).title, 'Needs you · CLAUDE-1', 'the session name when there is no title');
});

test('the computer notice of an action: the same content, with the countdown and the primary action last', async () => {
  const { noticeOf } = await model();
  const notice = noticeOf(request({ expires_at: 48000 + 4 * 60000 + 12000 }), { phone: false, now: 48000 });
  assert.equal(notice.message, 'claude-1 wants to click “Send invoice” on acme.example. Refused in 4:12.');
  assert.deepEqual(notice.actions.map(action => [action.answer, action.label, action.tone || null, action.raw || false]), [
    ['deny', 'Deny', null, false],
    ['allow_always', 'Always allow', null, false],
    ['allow_once', 'Allow once', 'primary', false],
  ]);
  const site = noticeOf(siteRequest(), { phone: false, now: 48000 });
  assert.deepEqual(site.actions.map(action => [action.answer, action.label, action.tone || null]), [['take_back', 'Take back', null], ['allow_once', 'Allow once', 'primary']]);
  const secret = noticeOf(request({ risk: 'secret', answers: ['deny', 'allow_once'] }), { phone: false });
  assert.deepEqual(secret.actions.map(action => action.answer), ['deny', 'allow_once']);
});

test('the count of every "needs you" reader adds the requests to the tasks', async () => {
  const { needsTotal } = await model();
  assert.equal(needsTotal(3, [request(), siteRequest()]), 5);
  assert.equal(needsTotal(0, []), 0);
  assert.equal(needsTotal(null, null), 0);
  assert.equal(needsTotal('2', undefined), 2);
});

test('the card in a session shows only the requests of that session, of that source, oldest first', async () => {
  const { requestsOfSession } = await model();
  const first = request({ source: 'local' });
  const second = request({ id: 'ap_second1', source: 'local', task_id: 21 });
  const otherTerminal = request({ id: 'ap_other1', source: 'local', terminal_id: 'term-c' });
  const otherTask = request({ id: 'ap_other2', source: 'local', task_id: '22' });
  const otherEngine = request({ id: 'ap_other3', source: 'remote:1' });
  const all = [first, otherTerminal, second, otherTask, otherEngine];
  assert.deepEqual(requestsOfSession(all, { sourceKey: 'local', taskId: 21, terminalId: 'term-b' }).map(r => r.id), ['ap_k3f9x2m1q8', 'ap_second1']);
  assert.deepEqual(requestsOfSession(all, { sourceKey: 'remote:1', taskId: '21', terminalId: 'term-b' }).map(r => r.id), ['ap_other3']);
  assert.deepEqual(requestsOfSession(all, null), []);
  assert.deepEqual(requestsOfSession(null, { sourceKey: 'local', taskId: 21, terminalId: 'term-b' }), []);
});

test('the feedback of an answer, and "Already answered" when another answer won', async () => {
  const { feedbackOf } = await model();
  assert.equal(feedbackOf('allow_once', { won: true }), 'Allowed');
  assert.equal(feedbackOf('allow_always', { won: true }), 'Allowed');
  assert.equal(feedbackOf('deny', { won: true }), 'Denied');
  assert.equal(feedbackOf('take_back', { won: true }), 'Taken back');
  assert.equal(feedbackOf('allow_once', { won: false }), 'Already answered');
  assert.equal(feedbackOf('deny', { won: false }), 'Already answered');
});

test('a failed answer is described by its code, never by the server sentence', async () => {
  const { errorOf } = await model();
  assert.equal(errorOf('APPROVAL_NOT_FOUND'), 'This request is gone');
  assert.equal(errorOf('BROWSER_NOT_CONNECTED'), 'The browser is not connected');
  assert.equal(errorOf('BROWSER_TIMEOUT'), 'The browser did not answer');
  assert.equal(errorOf('BROWSER_APPROVALS_UNSUPPORTED'), 'This device runs an older version without browser requests; update it first');
  assert.equal(errorOf('BAD_ANSWER'), 'The answer could not be sent');
  assert.equal(errorOf(undefined), 'The answer could not be sent');
});

test('answering posts the answer of the request to the base it came with', async () => {
  const { answerRequest } = await model();
  const calls = [];
  const api = (method, url, body) => { calls.push({ method, url, body }); return Promise.resolve({ won: true }); };
  await answerRequest(request({ id: 'ap/1' }), 'allow_once', { api });
  assert.deepEqual(calls, [{ method: 'POST', url: '/api/browser-approvals/ap%2F1/answer', body: { answer: 'allow_once' } }]);
  await answerRequest(siteRequest({ answer_base: '/api/remote-servers/7/browser-approvals' }), 'take_back', { api });
  assert.deepEqual(calls.at(-1), { method: 'POST', url: '/api/remote-servers/7/browser-approvals/ap_site1/answer', body: { answer: 'take_back' } });
});

test('a notice is raised for each new request, kept while it changes, and taken back when it leaves', async () => {
  const { startBrowserRequests, requestKey } = await model();
  const listeners = new Set();
  const notices = new Map();
  const dismissed = [];
  let state = { input: 'touch', browserRequests: [] };
  const ui = {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    notifyEvent(event) { notices.set(event.key, event); return 1; },
    dismissNotices(match) { dismissed.push(match); notices.delete(match); return 1; },
    actions: { openTerminalLink: target => { ui.opened = target; } },
    notify() {},
  };
  const stop = startBrowserRequests(ui, { api: () => Promise.resolve({ won: true }), t: text => text });
  assert.equal(notices.size, 0);
  state = { ...state, browserRequests: [request()] };
  for (const listener of listeners) listener();
  const event = notices.get(requestKey(request()));
  assert.equal(event.title, 'Needs you · FIX LOGIN REDIRECT');
  assert.equal(event.kind, 'attention');
  assert.deepEqual(event.actions.map(action => action.label), ['Allow once', 'Always allow on acme.example', 'Deny']);
  assert.equal(typeof event.actions[0].run, 'function');
  event.open();
  assert.deepEqual(ui.opened, { sourceKey: undefined, taskId: 21, terminalId: 'term-b' });
  // The same request changed (a new countdown): nothing new is raised, nothing is taken back.
  state = { ...state, browserRequests: [request({ expires_at: 1764600300000 + 5000 })] };
  for (const listener of listeners) listener();
  assert.equal(notices.size, 1);
  assert.deepEqual(dismissed, []);
  // It leaves the snapshot: its notice goes.
  state = { ...state, browserRequests: [] };
  for (const listener of listeners) listener();
  assert.deepEqual(dismissed, [requestKey(request())]);
  // A request of the session on screen has its card there and no notice; leaving the session raises it, opening it again takes it back.
  const here = request({ source: 'local' });
  state = { ...state, shownTarget: { sourceKey: 'local', taskId: 21, terminalId: 'term-b' }, browserRequests: [here] };
  for (const listener of listeners) listener();
  assert.equal(notices.has(requestKey(here)), false, 'no notice for the session on screen');
  state = { ...state, shownTarget: { sourceKey: 'local', taskId: 21, terminalId: 'term-c' } };
  for (const listener of listeners) listener();
  assert.equal(notices.has(requestKey(here)), true, 'a notice once the person left that session');
  state = { ...state, shownTarget: { sourceKey: 'local', taskId: 21, terminalId: 'term-b' } };
  for (const listener of listeners) listener();
  assert.equal(notices.has(requestKey(here)), false, 'taken back when the session is opened again');
  stop();
  assert.equal(listeners.size, 0);
});

test('a request about a setting of T-Agent: the sentences, Deny and Allow once, and no buttons for another engine', async () => {
  const model = await import('../scripts/h5-shell/attention-browser-requests.mjs');
  const request = { id: 'sr_1', kind: 'setting', what: 'change', engine_id: 'e', task_id: '1', terminal_id: 't', session: { name: 'Fix', task_title: 'Task', agent: 'claude' }, title: 'Main engine', old_text: 'a', new_text: 'b', answer_base: '/api/agent-changes/requests', answers: ['deny', 'allow_once'], expires_at: Date.now() + 1000 };
  assert.equal(model.titleOf(request), 'Allow Claude to change “Main engine”?');
  assert.equal(model.bodyOf(request), 'From a to b.');
  assert.deepEqual(model.buttonsOf(request).map(button => button.answer), ['deny', 'allow_once']);
  assert.deepEqual(model.noticeOf(request, { phone: true }).actions.map(action => action.answer), ['allow_once', 'deny']);
  assert.deepEqual(model.noticeOf({ ...request, detail: 'long' }).actions, [], 'a long value is read on the card first');
  const linked = { ...request, answer_base: null, engine_name: 'K01' };
  assert.deepEqual(model.buttonsOf(linked), []);
  assert.match(model.bodyOf(linked), /Answer on the own page of K01\./);
  assert.equal(model.titleOf({ ...request, what: 'operation', title: 'Stop a running session' }), 'Allow Claude: Stop a running session?');
  assert.equal(model.feedbackOf('allow_once', { won: true, outcome: 'stale' }), 'The value changed meanwhile: nothing was changed');
});

test('where a request of tcli settings is answered: this engine at its route, a linked one only with the capability and its switch on', async () => {
  const { settingAnswerBase, LINKED_ANSWERS, buttonsOf, errorOf } = await import('../scripts/h5-shell/attention-browser-requests.mjs');
  assert.equal(LINKED_ANSWERS, require('../services/linked-answers').CAPABILITY);
  const linked = { key: 'remote:7', activityBase: '/api/remote-servers/7', capabilities: [LINKED_ANSWERS] };
  const request = { kind: 'setting', linked_answer: true };
  assert.equal(settingAnswerBase({ kind: 'setting' }, { key: 'local' }), '/api/agent-changes/requests');
  assert.equal(settingAnswerBase(request, linked), '/api/remote-servers/7/setting-requests');
  for (const [name, asked, source] of [
    ['the switch is off', { ...request, linked_answer: false }, linked],
    ['an older holding engine says nothing', { kind: 'setting' }, linked],
    ['no capability (a plain connection)', request, { ...linked, capabilities: ['browser:approvals'] }],
    ['not read yet', request, { ...linked, capabilities: undefined }],
  ]) assert.equal(settingAnswerBase(asked, source), null, name);
  assert.deepEqual(buttonsOf({ ...request, answer_base: settingAnswerBase(request, linked) }).map(button => button.answer), ['deny', 'allow_once']);
  assert.deepEqual(buttonsOf({ ...request, answer_base: null }), []);
  assert.equal(errorOf('LINKED_ANSWERS_OFF'), 'That device takes answers on its own page only');
  assert.equal(errorOf('SETTING_REQUESTS_UNSUPPORTED'), 'This device runs an older version: answer on its own page');
});

test('the question in its session: its title, and the lines it leaves behind', async () => {
  const model = await import('../scripts/h5-shell/attention-browser-requests.mjs');
  const request = { id: 'ap_1', kind: 'action', source: 'local', task_id: '1', terminal_id: 't', session: { agent: 'claude' }, action: { verb: 'click', name: 'Send', element: 'button' } };
  assert.equal(model.askTitle(request), 'Claude wants to click “Send” in the browser');
  assert.equal(model.askTitle({ ...request, kind: 'site', to_site: 'b.example' }), 'Claude wants to go to b.example');
  assert.equal(model.elementWord(request), 'Button');
  const target = { sourceKey: 'local', taskId: 1, terminalId: 't' };
  assert.deepEqual(model.asksOfSession([request, { ...request, id: 'sr', kind: 'setting' }], target).map(item => item.id), ['ap_1']);
  const entry = { id: 'ap_2', kind: 'action', verb: 'click', name: 'Send', site: 'a.example', outcome: 'allowed', scope: 'once', by: 'page' };
  assert.deepEqual(model.stepOf(entry), { ok: true, text: 'Allowed \u00b7 click “Send” \u00b7 a.example' });
  assert.equal(model.stepOf({ ...entry, by: 'panel' }).text, 'Allowed (in the browser) \u00b7 click “Send” \u00b7 a.example');
  assert.equal(model.stepOf({ ...entry, scope: 'always' }).text, 'Allowed, and from now on \u00b7 click “Send” \u00b7 a.example');
  assert.deepEqual(model.stepOf({ ...entry, outcome: 'expired', by: 'timer' }), { ok: false, text: 'No answer in time, not done \u00b7 click “Send” \u00b7 a.example' });
  assert.equal(model.stepOf({ ...entry, outcome: 'cancelled', by: 'system' }).ok, false);
  assert.match(model.endOf(entry).text, /on another device/);
  assert.match(model.endOf({ ...entry, by: 'pill', outcome: 'denied' }).text, /Denied in the browser/);
  assert.equal(model.endOf({ ...entry, outcome: 'expired' }).sticky, true);
  assert.equal(model.endOf({ ...entry, outcome: 'cancelled' }).sticky, false);
  // An answer given on this page is no news here.
  await model.sendAnswer({ notify() {}, dismissNotices() {} }, { ...request, id: 'ap_2', answer_base: '/x' }, 'allow_once', { api: async () => ({ won: true }) });
  assert.equal(model.endOf(entry), null);
});
