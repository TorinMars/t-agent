'use strict';
// Item 2.5: the gate's side of the app. It owns the shared gate (lib/browser-shared/gate.js: who may use a tab, risky actions that wait for the person,
// site crossings, Stop) and what the person does with it: answer a question, pause, take over, hand back, take a tab back, hand a tab to a session.
// No Electron here: bridge-commands.js runs the checks, bridge-host.js draws the result (the banner, the panel, the overlay).
// "Built: the permission gate's UI (item 2.5)" in docs/design/browser-app-engine-connection.md.

const SHOWN_URL = 300;

const problem = (code, message) => Object.assign(new Error(message), { code });

// The error a held command gets when its question did not end with `allowed` (the texts of `refusalOf` in extensions/chrome/background.js).
const NOUNS = { click: 'the click', type: 'the typing', press: 'the key press', fill: 'the fill', check: 'the change', select: 'the choice', upload: 'the upload', drag: 'the drag', request: 'the request', script: 'the script', dialog: 'the dialog answer' };
function refusalOf(answer, { risk = null, step = null, stepText = null } = {}) {
  const outcome = answer && answer.outcome;
  if (outcome === 'expired') return problem('ACTION_TIMEOUT', `No answer in 5 minutes; ${NOUNS[risk && risk.action && risk.action.verb] || 'the action'} was not done.`);
  if (outcome === 'cancelled') {
    switch (answer.reason) {
      case 'stopped': return problem('STOPPED_BY_USER', 'The person stopped this session in the browser.');
      case 'taken_back': return problem('TAB_NOT_ALLOWED', 'The person took this tab back');
      case 'tab_closed': return problem('TAB_NOT_FOUND', 'Tab no longer exists');
      case 'page_changed': return problem('TARGET_CHANGED', 'The page changed while the person was deciding; nothing was done');
      default: return problem('INTERNAL', 'The connection to T-Agent closed while the person was deciding');
    }
  }
  if (outcome === 'denied' && step && stepText) {
    const text = stepText(step);
    return problem('ACTION_DENIED', `The person did not allow ${text.charAt(0).toLowerCase()}${text.slice(1)}`);
  }
  if (outcome === 'denied') return problem('ACTION_DENIED', 'The person did not allow this action');
  return problem('ACTION_DENIED', `This action asks the person first (${risk ? risk.kind : 'risky'}); this T-Agent cannot ask, so nothing was done`);
}

// What the person's question carries of the action: addresses redacted and cut, a script redacted and cut to 600 characters.
function cleanTarget(target, { redact, cut }) {
  const clean = { ...target };
  const short = (value, n) => String(cut ? cut(String(redact(value)), n).text : redact(value)).slice(0, n);
  if (typeof clean.href === 'string') clean.href = short(clean.href, SHOWN_URL);
  if (clean.request && typeof clean.request.url === 'string') clean.request = { ...clean.request, url: short(clean.request.url, SHOWN_URL) };
  if (clean.script && typeof clean.script.text === 'string') clean.script = { ...clean.script, text: short(clean.script.text, 600) };
  return clean;
}

// createGateControl({ host, shared, emit, onChange, isRecording, timers })
//   emit(name, data)  an `event` of the wire (approval.requested, cmd.held, tab.state, tab.handed, ...)
//   onChange()        something the banner, the panel or the overlay draws changed
//   timers            { now, setTimer, clearTimer } of the gate (tests pass a fake clock)
function createGateControl({ host, shared, emit = () => {}, onChange = () => {}, onMute = () => {}, isRecording = () => false, timers = {} }) {
  const gate = shared.createGate({
    siteOf: shared.siteOf, stepOf: shared.stepOf, stepText: shared.stepText, stepImperative: shared.stepImperative,
    emit, onChange, onMute,
    // The gate's own timers (an unanswered question, a finished step) never keep the process running.
    setTimer: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
    clearTimer: clearTimeout,
    ...timers,
  });
  const owners = new Map(); // tab id -> session key ('' for a command with no session)
  const handed = new Set(); // tabs the person handed to a session
  const takenOver = new Set(); // tabs the person took over: their own input reaches the page, the session is paused
  const released = new Set(); // tabs the person took back
  const notes = new Map(); // tab id -> what the app itself refused there (a permission, another application), shown among the steps
  let noteSeq = 0;

  const redacted = value => (shared.redact ? shared.redact(value) : value);

  function welcome(next) {
    gate.configure({ features: next.features, own_origins: next.ownOrigins, engine: next.engine });
    gate.announce();
  }

  // A session opened this tab.
  function adopt(id, session) {
    owners.set(id, session && typeof session.key === 'string' ? session.key : '');
    released.delete(id);
    if (session) gate.setOwner(id, session);
    gate.refresh(id);
    onChange();
  }

  // A line for the session panel: the app refused something a page asked while the session had the tab.
  function note(id, text) {
    if (!owners.has(id)) return;
    notes.set(id, [{ seq: `note-${++noteSeq}`, at: Date.now(), text, state: 'refused' }, ...(notes.get(id) || [])].slice(0, 5));
    onChange();
  }

  function drop(id) {
    notes.delete(id);
    owners.delete(id);
    handed.delete(id);
    takenOver.delete(id);
  }

  // The tab closed (by anyone): its commands fail, its questions are cancelled.
  function closed(id) {
    released.delete(id);
    if (!owners.has(id)) return;
    drop(id);
    gate.forget(id, new Error('TAB_NOT_FOUND: Tab no longer exists'));
    emit('tab.closed', { tab_id: id });
  }

  // "Take back": the tab is the person's again for good; the session's question ends as taken back, a running command stops.
  function takeBack(id) {
    if (!owners.has(id)) return false;
    if (!gate.closeApproval(id, 'cancelled', 'taken_back', null, 'panel')) gate.stop(id);
    drop(id);
    released.add(id);
    gate.forget(id);
    emit('tab.released', { tab_id: id });
    onChange();
    return true;
  }

  // Pause: the session's commands on the tab are refused until Resume; the overlay stays, so the person still cannot type into the page.
  function pause(id) {
    if (!owners.has(id)) return false;
    gate.stop(id, 'panel');
    onChange();
    return true;
  }
  // Take over: as Pause, and the overlay goes, so the person uses the page.
  function takeOver(id) {
    if (!owners.has(id)) return false;
    takenOver.add(id);
    gate.stop(id, 'panel');
    onChange();
    return true;
  }
  // Resume and Hand back.
  function resume(id) {
    if (!owners.has(id)) return false;
    takenOver.delete(id);
    gate.resume(id);
    onChange();
    return true;
  }

  // The person hands one of their own tabs to a session (the extension's `panel.handover`).
  function handOver(id, session, mode) {
    const tab = host.tab(id);
    if (!tab) throw problem('TAB_NOT_FOUND', 'There is no such tab');
    if (owners.has(id)) throw problem('BAD_PARAMS', 'A session already uses this tab: take it back first');
    if (!/^https?:\/\//i.test(String(tab.url || ''))) throw problem('TAB_NOT_SCRIPTABLE', 'This page cannot be controlled');
    const made = gate.handOver(id, { session, url: tab.url, mode });
    owners.set(id, made.session.key);
    handed.add(id);
    released.delete(id);
    emit('tab.handed', { tab_id: id, url: String(redacted(tab.url)).slice(0, SHOWN_URL), title: String(redacted(tab.title || '')).slice(0, 200), session_key: made.session.key, site: made.sites[0].key, mode: made.mode });
    if (host.watch) Promise.resolve(host.watch(id)).catch(() => {});
    onChange();
    return true;
  }

  // The answer of an action question, from the app's dialog or the T-Agent page. The first one wins.
  function answer(approvalId, value, by = 'panel') {
    const result = gate.answerApproval(approvalId, value, by);
    onChange();
    return result;
  }

  // The answer of a site question: take_back, go_back, allow_once, allow_handover.
  async function answerCrossing(id, value, by = 'panel') {
    const effect = gate.answerCrossing(id, value, by);
    if (effect.take_back) takeBack(id);
    else if (effect.go_back) await host.navigate(id, { url: effect.go_back, action: 'go', wait: 'load' });
    onChange();
    return effect;
  }

  // `approval.answer` from the engine (the person answered on the T-Agent page), as the extension's socket handler does it.
  async function remoteAnswer({ id, answer: value }) {
    const found = gate.findApproval(id);
    if (found && found.kind === 'action') {
      try { answer(id, value, 'page'); } catch { /* an answer the question does not offer changes nothing */ }
      return;
    }
    if (found && found.kind === 'site') {
      if (value === 'take_back' || value === 'allow_once') await answerCrossing(found.tab_id, value, 'page');
      return;
    }
    emit('approval.resolved', { id: String(id).slice(0, 40), outcome: 'cancelled', scope: null, by: 'system', reason: 'offline', resolved_at: Date.now() });
  }

  // The main frame of a controlled tab has a new address: a held question about the old page ends, and a handed tab may have left its sites.
  function navigated(id, url, { document = true } = {}) {
    if (!owners.has(id)) return;
    if (document) { gate.pageChanged(id); gate.committed(id, url); }
    if (handed.has(id)) gate.settle(id, url);
    onChange();
  }

  const disconnected = () => gate.cancelAll('offline');
  const rulesChanged = () => gate.dropLocalRules();
  const handovers = () => [...handed].filter(id => gate.handoverOf(id)?.session).slice(0, 100).map(id => {
    const h = gate.handoverOf(id);
    return { tab_id: id, session_key: h.session.key, site: h.sites[0]?.key, mode: h.mode };
  });

  // Whether the person's own input is kept off the page: a session has the tab, the person did not take it over, and it is not being recorded.
  const covered = id => owners.has(id) && !takenOver.has(id) && !isRecording(id);

  // Everything the banner, the panel and the overlay draw for one tab.
  function view(id) {
    if (id === null || !host.tab(id)) return null;
    if (!owners.has(id)) return { tabId: id, controlled: false, handable: /^https?:\/\//i.test(String(host.tab(id).url || '')) };
    const drawn = gate.view(id);
    const key = owners.get(id);
    const tabs = [...owners].filter(([, owner]) => owner === key).map(([tab]) => host.tab(tab)).filter(Boolean)
      .map(tab => ({ id: tab.id, title: tab.title, url: tab.url }));
    return {
      tabId: id, controlled: true, handed: handed.has(id), covered: covered(id), takenOver: takenOver.has(id), paused: gate.stoppedTab(id), recording: isRecording(id),
      session: drawn.session, state: drawn.state, current: drawn.current, steps: notes.has(id) ? [...notes.get(id), ...drawn.steps].sort((a, b) => b.at - a.at).slice(0, 10) : drawn.steps, handover: drawn.handover, approval: drawn.approval, crossing: drawn.crossing,
      decisions: drawn.decisions, tabs,
    };
  }

  return {
    gate, owners, handed, released, takenOver,
    note, welcome, adopt, closed, takeBack, pause, takeOver, resume, handOver, answer, answerCrossing, remoteAnswer, navigated, disconnected, rulesChanged, handovers, covered, view,
    canAsk: () => gate.conn.approval,
    askDownload: info => gate.askDownload({ ...info, handed: handed.has(info.tab_id) }),
  };
}

module.exports = { createGateControl, refusalOf, cleanTarget };
