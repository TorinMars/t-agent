import { keep } from './keep.mjs';
// Browser requests on the T-Agent page ("Browser requests" in docs/design/page-attention.md; the data is `state.browserRequests`, published by
// public/js/h5.js `publishActivity` from the `browser_requests` field of each source's activity snapshot). Pure logic, no DOM and no React, so the
// sentences, the buttons, the countdown and the count are tested alone (test/attention-browser-requests-model.test.js). Every sentence is built from
// a frame and a phrase, so a dictionary entry stays small; `t` and `tf(template, ...values)` are passed in.
//
// A request is `{ id, engine_id, kind: 'action' | 'site', risk, task_id, terminal_id, session: { name, task_title, agent }, action, site, to_site,
// cause, created_at, expires_at, answers }` as the page gets it from the server (section "A request as the page gets it" of the browser permissions
// design), plus `source`, `engine_name` and `answer_base` from h5.js. Answering goes to `POST <answer_base>/<id>/answer` with `{ answer }`.

const identity = text => text;
const identityTf = (template, ...values) => identity(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));

// The notice key of a request (one notice per request; `ui.dismissNotices` takes it back when the request leaves the snapshot or is answered).
export const requestKey = request => `browser-request:${request.engine_id}|${request.id}`;

// The agent's name as the person knows it: the agent of the session, else the session's own name, else "The session".
export function agentName(request) {
  const session = (request && request.session) || {};
  const agent = String(session.agent || '');
  if (agent === 'claude') return 'Claude';
  return keep(String(session.name || '')).trim() || 'The session';
}

const actionOf = request => (request && request.action) || {};

// The action as an infinitive phrase ("click “Send invoice”"), with the forms for a name that the request does not have.
export function phraseOf(request, { tf = identityTf } = {}) {
  const action = actionOf(request);
  const name = String(action.name || '').trim();
  switch (action.verb) {
    case 'click': return name ? tf('click “{1}”', name) : tf('click on the page');
    case 'type': return name ? tf('type into “{1}”', name) : tf('type into a field');
    case 'press': return name ? tf('press Enter in “{1}”', name) : tf('press Enter');
    case 'check': return name ? tf('change “{1}”', name) : tf('change a setting');
    case 'select': return name ? tf('choose in “{1}”', name) : tf('choose an option');
    case 'drag': return name ? tf('drag to “{1}”', name) : tf('drag an item');
    case 'fill': return Number(action.n) === 1 ? tf('fill 1 field') : tf('fill {1} fields', Number(action.n) || 0);
    case 'upload': return Number(action.n) === 1 ? tf('upload 1 file') : tf('upload {1} files', Number(action.n) || 0);
    case 'request': return action.http_method ? tf('send a {1} request', String(action.http_method)) : tf('send a request');
    case 'script': return tf('run a script in the page');
    case 'dialog': return tf('accept a page dialog');
    case 'download': return tf('download a file');
    default: return tf('do this');
  }
}

// A request about a setting or an operation of T-Agent (`kind: 'setting'`, "tcli settings" in docs/design/agent-settings.md): `what` 'change' has the
// old and new value, 'operation' has what it is about in `new_text`. Without `answer_base` it is another engine's and is answered there.
export const LINKED_ANSWERS = 'setting-requests:answer';
// Where this page answers such a request, or null: `source` is the engine that holds it ({ key, activityBase, capabilities }). This engine's own at its
// route. A linked engine's through this server, when that engine offers it (the capability) and its switch is on (`linked_answer` of the request).
export function settingAnswerBase(request, source) {
  if (source.key === 'local') return '/api/agent-changes/requests';
  const offered = request.linked_answer === true && Array.isArray(source.capabilities) && source.capabilities.includes(LINKED_ANSWERS);
  return offered ? `${source.activityBase}/setting-requests` : null;
}
const answerable = request => request.answer_base !== null;
function settingTitle(request, { t, tf }) {
  return request.what === 'operation'
    ? tf('Allow {1}: {2}?', agentName(request), t(String(request.title || '')))
    : tf('Allow {1} to change “{2}”?', agentName(request), t(String(request.title || '')));
}
function settingBody(request, { t, tf }) {
  // A long value is not put into the sentence: the whole change is under it (`detail`).
  const change = request.what === 'operation' ? String(request.new_text || '')
    : request.detail ? t('Read the whole change before you answer: lines with - are removed, lines with + are added.')
      : tf('From {1} to {2}.', t(String(request.old_text || '')), t(String(request.new_text || '')));
  return [change, request.engine_label ? tf('On {1}.', keep(String(request.engine_label))) : '', answerable(request) ? '' : tf('Answer on the own page of {1}.', keep(String(request.engine_name || '')))].filter(Boolean).join(' ');
}

// The card's title: the action ("Allow Claude to click “Send invoice”?"), or the site of a site question ("Allow Claude on partner.example?").
export function titleOf(request, { t = identity, tf = identityTf } = {}) {
  if (request.kind === 'setting') return settingTitle(request, { t, tf });
  const agent = agentName(request);
  if (request.kind === 'site') return tf('Allow {1} on {2}?', agent, keep(String(request.to_site || '')));
  return tf('Allow {1} to {2}?', agent, phraseOf(request, { tf }));
}

const RISK_BODIES = {
  send: 'It sends something from {1}.',
  delete: 'It deletes or removes something on {1}.',
  pay: 'It pays, orders or confirms on {1}.',
  submit: 'It submits a form on {1}.',
  upload: 'Files leave your computer for {1}.',
  request: 'A request that is not GET can change data on {1}.',
  secret: 'It types into a password, card or code field on {1}.',
  download: 'It saves a file from {1}.',
  script: 'A script can do anything on {1} with your sign-in.',
  frame: 'The click lands in an embedded page T-Agent cannot read.',
  dialog: 'It accepts a dialog of the page on {1}.',
  own_page: 'It is T-Agent’s own page.',
};

// The line under the title: why the request exists, by its risk (the part before the ":" of `request:POST`) or, for a site question, by its cause.
export function bodyOf(request, { t = identity, tf = identityTf } = {}) {
  if (request.kind === 'setting') return settingBody(request, { t, tf });
  const session = (request && request.session) || {};
  if (request.kind === 'site') {
    return request.cause === 'agent'
      ? tf('{1} asked to go there. It is paused.', keep(String(session.name || '')))
      : tf('The page went there by itself. {1} is paused.', keep(String(session.name || '')));
  }
  const kind = String((request && request.risk) || '').split(':')[0];
  const frame = RISK_BODIES[kind];
  return frame ? tf(frame, keep(String(request.site || ''))) : '';
}

const pad = value => String(value).padStart(2, '0');
// The time left of a request as "4:12" (minutes:seconds, never negative); '' when it has no end.
export function leftText(expiresAt, now = Date.now()) {
  const end = Number(expiresAt);
  if (!Number.isFinite(end) || expiresAt === null) return '';
  const left = Math.max(0, end - Number(now));
  return `${Math.floor(left / 60000)}:${pad(Math.floor(left / 1000) % 60)}`;
}

// "Refused in 4:12." for a request that ends, '' otherwise.
export const countdownOf = (request, { tf = identityTf, now = Date.now() } = {}) => {
  const left = leftText(request && request.expires_at, now);
  return left ? tf('Refused in {1}.', left) : '';
};

// The meta line of the card: the source kind, the session, the task, the engine that raised the request and the time. An empty part and its dot are left out.
export function metaOf(request, { tf = identityTf, when = '' } = {}) {
  const session = (request && request.session) || {};
  const text = tf(request.kind === 'setting' ? 'T-Agent · {1} · {2} · {3} · {4}' : 'Browser · {1} · {2} · {3} · {4}', keep(String(session.name || '')), keep(String(session.task_title || '')), keep(String((request && request.engine_name) || '')), String(when || ''));
  return text.split(' · ').filter(part => part.trim()).join(' · ');
}

// The card's buttons: `look` 'outlined' (white border on the notice blue) or 'filled' (the white button with blue text); `side` 'left' puts the
// dismissive one at the left, apart from the others. The action's answers decide whether "Always allow" is offered.
export function buttonsOf(request) {
  const answers = Array.isArray(request && request.answers) ? request.answers : [];
  if (request.kind === 'setting') {
    return answerable(request) ? [{ answer: 'deny', label: 'Deny', look: 'outlined', side: 'left' }, { answer: 'allow_once', label: 'Allow once', look: 'filled' }] : [];
  }
  if (request.kind === 'site') {
    return [{ answer: 'take_back', label: 'Take back', look: 'outlined', side: 'left' }, { answer: 'allow_once', label: 'Allow once', look: 'filled' }];
  }
  const buttons = [{ answer: 'deny', label: 'Deny', look: 'outlined', side: 'left' }];
  if (answers.includes('allow_always')) buttons.push({ answer: 'allow_always', label: 'Always allow', look: 'outlined' });
  buttons.push({ answer: 'allow_once', label: 'Allow', look: 'filled' });
  return buttons;
}

// The event notice of a request: its title ("Needs you · FIX LOGIN REDIRECT"), its message and the actions in the order of the layout. The labels
// are English templates; the caller translates them when drawing, except the "Always allow on {site}" label, which names the site and is translated
// here (`raw: true`). `tone` marks the filled (primary) and the destructive (danger) actions of the notice shapes.
export function noticeOf(request, { phone = false, t = identity, tf = identityTf, now = Date.now() } = {}) {
  const session = (request && request.session) || {};
  const agent = agentName(request);
  const title = tf('Needs you · {1}', keep(String(session.task_title || session.name || '').toUpperCase()));
  const answers = Array.isArray(request && request.answers) ? request.answers : [];
  if (request.kind === 'setting') {
    const message = `${settingTitle(request, { t, tf })} ${settingBody(request, { t, tf })}`;
    // A long new value is read on the card before it is allowed, not from a notice.
    const actions = !answerable(request) || request.detail ? []
      : phone ? [{ answer: 'allow_once', label: 'Allow once' }, { answer: 'deny', label: 'Deny', tone: 'danger' }]
        : [{ answer: 'deny', label: 'Deny' }, { answer: 'allow_once', label: 'Allow once', tone: 'primary' }];
    return { title, message, actions };
  }
  if (request.kind === 'site') {
    const message = request.cause === 'agent'
      ? tf('{2} wants to go to {1}. Allow it?', keep(String(request.to_site || '')), keep(String(session.name || '')))
      : tf('The page went to {1}. Allow {2} there?', keep(String(request.to_site || '')), keep(String(session.name || '')));
    const actions = phone
      ? [{ answer: 'allow_once', label: 'Allow once' }, { answer: 'take_back', label: 'Take back', tone: 'danger' }]
      : [{ answer: 'take_back', label: 'Take back' }, { answer: 'allow_once', label: 'Allow once', tone: 'primary' }];
    return { title, message, actions };
  }
  const phrase = phraseOf(request, { tf });
  const message = phone
    ? tf('{1} wants to {2} on {3}. Allow it?', keep(String(session.name || '')), phrase, keep(String(request.site || '')))
    : tf('{1} wants to {2} on {3}. Refused in {4}.', keep(String(session.name || '')), phrase, keep(String(request.site || '')), leftText(request.expires_at, now));
  let actions;
  if (phone) {
    actions = [{ answer: 'allow_once', label: 'Allow once' }];
    if (answers.includes('allow_always')) actions.push({ answer: 'allow_always', label: tf('Always allow on {1}', keep(String(request.site || ''))), raw: true });
    actions.push({ answer: 'deny', label: 'Deny', tone: 'danger' });
  } else {
    actions = [{ answer: 'deny', label: 'Deny' }];
    if (answers.includes('allow_always')) actions.push({ answer: 'allow_always', label: 'Always allow' });
    actions.push({ answer: 'allow_once', label: 'Allow once', tone: 'primary' });
  }
  return { title, message, actions };
}

// The requests of the session a page shows (`state.shownTarget`: { sourceKey, taskId, terminalId }), in their order (oldest first), for the card above
// its terminal ("Browser requests" in docs/design/page-attention.md): the same source, task and terminal. None without a session shown.
export function requestsOfSession(requests, target) {
  if (!target || !Array.isArray(requests)) return [];
  const task = String(target.taskId);
  const terminal = String(target.terminalId);
  return requests.filter(request => request && request.source === target.sourceKey && String(request.task_id) === task && String(request.terminal_id) === terminal);
}

// ── The question in its session ("In the session" in docs/design/page-attention.md): the chat's request card and, after the answer, its lines ──

// The browser questions of the session shown, without the requests about T-Agent's own settings (those keep the blue card).
export const asksOfSession = (requests, target) => requestsOfSession(requests, target).filter(request => request.kind !== 'setting');

export function askTitle(request, { tf = identityTf } = {}) {
  const agent = agentName(request);
  if (request.kind === 'site') return tf('{1} wants to go to {2}', agent, keep(String(request.to_site || '')));
  return tf('{1} wants to {2} in the browser', agent, phraseOf(request, { tf }));
}

const ELEMENTS = { button: 'Button', link: 'Link', field: 'Field', checkbox: 'Checkbox', radio: 'Radio button', switch: 'Toggle switch', menu_item: 'Menu item', option: 'Option', tab: 'Tab', list: 'Drop-down list' };
export const elementWord = request => ELEMENTS[actionOf(request).element] || '';
export const BROWSER_NAMES = { app: 'T-Agent Browser', extension: 'Chrome' };
export const RULE_NOTE = '“Always allow” covers only this session, this site and this kind of action.';

// The answers this page gave itself: their ends are not news here.
const answeredHere = new Set();
export const answeredOnThisPage = id => answeredHere.has(id);

const phraseOfEnd = (entry, { tf }) => (entry.kind === 'site'
  ? tf('go to {1}', keep(String(entry.site || '')))
  : phraseOf({ action: { verb: entry.verb, name: entry.name, n: entry.n, http_method: entry.http_method } }, { tf }));
const inBrowser = entry => entry.by === 'panel' || entry.by === 'pill';

// The step row a chat keeps of a question that ended: { ok, text }. The same on every device.
export function stepOf(entry, { t = identity, tf = identityTf } = {}) {
  const phrase = phraseOfEnd(entry, { tf });
  const where = entry.kind === 'site' ? [] : [keep(String(entry.site || ''))];
  let head;
  let ok = false;
  if (entry.outcome === 'allowed') { ok = true; head = t(entry.scope === 'always' ? 'Allowed, and from now on' : 'Allowed'); } else if (entry.outcome === 'denied') head = t('Denied');
  else if (entry.outcome === 'expired') head = t('No answer in time, not done');
  else head = t('Question withdrawn, not done');
  if (inBrowser(entry)) head = tf('{1} (in the browser)', head);
  return { ok, text: [head, phrase, ...where].filter(Boolean).join(' \u00b7 ') };
}

// The line that takes the place of a card that was closed by someone or something else: { text, sticky } (sticky: it stays until "Got it"), or null
// for an answer this page gave.
export function endOf(entry, { t = identity } = {}) {
  if (entry.outcome === 'expired') return { text: t('The browser’s question timed out (5 minutes) and counts as refused'), sticky: true };
  if (answeredHere.has(entry.id)) return null;
  if (entry.outcome !== 'allowed' && entry.outcome !== 'denied') return { text: t('The browser withdrew its question'), sticky: false };
  const allowed = entry.outcome === 'allowed';
  const text = inBrowser(entry)
    ? (allowed ? (entry.scope === 'always' ? 'Always allowed in the browser · nothing to answer here' : 'Allowed once in the browser · nothing to answer here') : 'Denied in the browser · nothing to answer here')
    : (allowed ? (entry.scope === 'always' ? 'Always allowed on another device · nothing to answer here' : 'Allowed once on another device · nothing to answer here') : 'Denied on another device · nothing to answer here');
  return { text: t(text), sticky: false };
}

// The count on every "needs you" reader: the T-Attention tasks that need the person plus every browser request.
export const needsTotal = (attentionNeeds, requests) => (Number(attentionNeeds) || 0) + (Array.isArray(requests) ? requests.length : 0);

// The feedback capsule after an answer: "Already answered" when another answer won.
export function feedbackOf(answer, result) {
  if (result && result.won === false) return 'Already answered';
  if (result && result.outcome === 'stale') return 'The value changed meanwhile: nothing was changed';
  if (result && result.outcome === 'failed') return 'It could not be done';
  if (answer === 'allow_once' || answer === 'allow_always') return 'Allowed';
  if (answer === 'deny') return 'Denied';
  if (answer === 'take_back') return 'Taken back';
  return '';
}

// The sentence of a failed answer, by the error code of the answer body (never the server's own sentence).
export function errorOf(code) {
  switch (code) {
    case 'APPROVAL_NOT_FOUND': return 'This request is gone';
    case 'BROWSER_NOT_CONNECTED': return 'The browser is not connected';
    case 'BROWSER_TIMEOUT': return 'The browser did not answer';
    case 'LINKED_ANSWERS_OFF': return 'That device takes answers on its own page only';
    case 'SETTING_REQUESTS_UNSUPPORTED': return 'This device runs an older version: answer on its own page';
    case 'BROWSER_APPROVALS_UNSUPPORTED': return 'This device runs an older version without browser requests; update it first';
    default: return 'The answer could not be sent';
  }
}

// The one answer request, to the engine that raised it (this machine or a linked one through this Client's proxy).
export const answerRequest = (request, answer, { api }) => api('POST', `${request.answer_base}/${encodeURIComponent(request.id)}/answer`, { answer });

// Answers a request and says what happened: the feedback capsule on success (the notice of the request goes at once), an error notice otherwise.
export async function sendAnswer(ui, request, answer, { api, t = identity } = {}) {
  let result = null;
  answeredHere.add(request.id); // before the request: the snapshot with the end may come first
  try { result = await answerRequest(request, answer, { api }); } catch (error) {
    answeredHere.delete(request.id);
    ui.notify(t(errorOf(error && error.data && error.data.error)), 'error');
    return null;
  }
  if (result && result.won === false) answeredHere.delete(request.id);
  ui.notify(t(feedbackOf(answer, result)), 'success');
  ui.dismissNotices(requestKey(request));
  return result;
}

// Raises one event notice per new browser request and takes it back when the request leaves the snapshot (answered, refused, expired, resolved in
// the side panel). A request of the session on screen (the single view's `shownTarget`) has the card above
// its terminal instead (Terminal.jsx `SessionRequest`): it raises no notice, its notice goes when its session is opened, and it gets one when the
// person leaves that session unanswered. Returns a function that stops it.
export function startBrowserRequests(ui, { api, t = identity, tf = identityTf } = {}) {
  const raised = new Map(); // key -> whether its notice has buttons (a linked engine's request gets them once that engine's capabilities are read)
  const sync = () => {
    const state = ui.get();
    const onScreen = new Set(requestsOfSession(state.browserRequests, state.shownTarget).map(requestKey));
    const requests = (Array.isArray(state.browserRequests) ? state.browserRequests : []).filter(request => !onScreen.has(requestKey(request)));
    const live = new Set(requests.map(requestKey));
    for (const key of [...raised.keys()]) {
      if (live.has(key)) continue;
      raised.delete(key);
      ui.dismissNotices(key);
    }
    for (const request of requests) {
      const key = requestKey(request);
      const buttons = answerable(request);
      if (raised.get(key) === buttons) continue; // a request that only changed (its countdown, its site) raises nothing new
      if (raised.has(key)) ui.dismissNotices(key);
      raised.set(key, buttons);
      const notice = noticeOf(request, { phone: state.input === 'touch', t, tf, now: Date.now() });
      ui.notifyEvent({
        kind: 'attention', key, title: notice.title, message: notice.message, time: request.created_at,
        open: () => ui.actions.openTerminalLink({ sourceKey: request.source, taskId: Number(request.task_id), terminalId: String(request.terminal_id) }),
        actions: notice.actions.map(action => ({ ...action, run: () => { void sendAnswer(ui, request, action.answer, { api, t }); } })),
      });
    }
  };
  const off = ui.subscribe(sync);
  sync();
  return () => off();
}
