import { keep } from './keep.mjs';
// The page's side of mind map topics bound to agent sessions (docs/design/mind-map-session-links.md): the object the mind map view gets as `options.sessions`
// (`ui.mapSessions`, h5.js `openMindmaps`). A reference `{ instance, task, terminal }` names a session by the instance id of its engine; it is mapped here to
// the page's own source key and never the other way round. Names and whether a session runs come from GET /api/mindmap-sessions/sessions (read when something
// asks and again when the list of tasks changes, never on a timer); what the session does now comes from the activity the task list already shows. No React;
// the parts have their own tests (test/map-session-links.test.js).

const BASE = '/api/mindmap-sessions';
const REREAD_GAP_MS = 5000;
const RUN_WAIT_S = 25;

const validRef = ref => Boolean(ref) && typeof ref.instance === 'string' && ref.instance !== '' && Number.isSafeInteger(ref.task) && ref.task > 0 && typeof ref.terminal === 'string' && ref.terminal !== '';
const sameRef = (a, b) => a.instance === b.instance && a.task === b.task && a.terminal === b.terminal;

// What the task list knows of the session now: 'running' | 'waiting' | 'select' | 'accept' | 'idle', or null when it does not say.
export function liveState(ref, { tasks = [], sources = [] } = {}) {
  const source = sources.find(entry => entry.instanceId === ref.instance);
  if (!source) return null;
  const row = tasks.find(entry => entry.source === source.key && String(entry.id) === String(ref.task));
  if (!row) return null;
  const listed = row.sessions && !row.sessions.note && Array.isArray(row.sessions.rows) ? row.sessions.rows.find(entry => entry.kind === 'terminal' && String(entry.id) === ref.terminal) : null;
  if (listed && listed.status) return listed.waiting || listed.status;
  if (row.sessionStates) return row.sessionStates[ref.terminal] || 'idle';
  return null;
}

// The session as the editor gets it: plain data.
export function sessionView(entry, live) {
  const state = live || (entry.asking ? 'accept' : entry.state === 'busy' ? 'running' : 'idle');
  const asking = state === 'select' || state === 'accept' || (!live && entry.asking === true);
  return {
    ref: { instance: entry.instance, task: entry.task, terminal: entry.terminal }, title: String(entry.task_title || ''), name: String(entry.title || entry.task_title || ''),
    kind: 'claude', view: entry.ui === 'chat' ? 'chat' : 'terminal', engineName: String(entry.engine || ''),
    // 'waiting' is a finished turn not looked at yet: the session is free, so it is not "Needs you".
    activity: asking ? 'needs' : state === 'running' ? 'working' : 'idle', asking,
    running: entry.state !== 'stopped' || state === 'running' || asking,
    // Since when it is in this state: the list's own time, only while the list and the live state agree.
    since: (entry.asking ? 'needs' : entry.state === 'busy' ? 'working' : 'idle') === (asking ? 'needs' : state === 'running' ? 'working' : 'idle') ? entry.last_activity || null : null,
  };
}

// The state of a reference in a read list: { state: 'ok' | 'offline' | 'missing' | 'unsupported' | 'loading', entry }.
export function lookup(ref, data, sources = []) {
  if (!data) return { state: 'loading', entry: null };
  const engine = (data.engines || []).find(item => item.instance_id === ref.instance);
  const source = sources.find(item => item.instanceId === ref.instance);
  if (!engine) return { state: 'offline', entry: null }; // a device this page does not know
  if (engine.error === 'ENGINE_NEEDS_UPDATE') return { state: 'unsupported', entry: null };
  const entry = (data.sessions || []).find(item => sameRef(item, ref)) || null;
  if (engine.error || engine.online === false || (source && source.offline)) return { state: 'offline', entry };
  return entry ? { state: 'ok', entry } : { state: 'missing', entry: null };
}

export function createMapSessionLinks(ui, { api, t = text => text, now = () => Date.now() } = {}) {
  let data = null; // { engines, sessions }
  let reading = null;
  let readAt = 0;
  let failed = false;
  let timer = null;
  const listeners = new Set();
  const emit = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a listener's own failure */ } } };
  const sourcesNow = () => ui.get().sources || [];
  const rowsNow = () => (ui.get().taskList && ui.get().taskList.tasks) || [];

  function refresh() {
    if (!reading) {
      reading = Promise.resolve()
        .then(() => api('GET', `${BASE}/sessions`))
        .then(answer => { data = { engines: answer.engines || [], sessions: answer.sessions || [] }; failed = false; }, () => { failed = true; })
        .then(() => { reading = null; readAt = now(); emit(); });
    }
    return reading;
  }
  const want = () => { if (!data && !reading && (!failed || now() - readAt > REREAD_GAP_MS)) void refresh(); };
  // Something that names sessions changed: read again, at most once in REREAD_GAP_MS.
  function later() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; if (listeners.size) void refresh(); }, Math.max(500, readAt + REREAD_GAP_MS - now()));
  }

  const viewOf = entry => sessionView(entry, liveState(entry, { tasks: rowsNow(), sources: sourcesNow() }));

  function resolve(ref) {
    if (!validRef(ref)) return { state: 'missing', item: null };
    want();
    const found = lookup(ref, data, sourcesNow());
    if (!data && failed) return { state: 'offline', item: null };
    return { state: found.state, item: found.entry ? viewOf(found.entry) : null };
  }

  // The agent sessions the page knows, of the engines that can be reached, newest use first.
  function list() {
    want();
    if (!data) return [];
    const used = new Map((ui.get().recent || []).map(entry => [`${entry.sourceKey}|${entry.taskId}|${entry.terminalId}`, Number(entry.lastUsed) || 0]));
    const at = entry => {
      const source = sourcesNow().find(item => item.instanceId === entry.instance);
      return Math.max((source && used.get(`${source.key}|${entry.task}|${entry.terminal}`)) || 0, Date.parse(entry.last_activity) || 0);
    };
    return data.sessions.filter(entry => validRef(entry) && lookup(entry, data, sourcesNow()).state === 'ok').sort((a, b) => at(b) - at(a)).map(viewOf);
  }

  const sourceOf = ref => sourcesNow().find(item => item.instanceId === ref.instance) || null;
  function open(ref) {
    const source = validRef(ref) ? sourceOf(ref) : null;
    if (!source) return false;
    if (ui.actions.closeMindmaps) ui.actions.closeMindmaps();
    ui.actions.openRow(`${source.key}|${ref.task}`, { kind: 'terminal', id: ref.terminal });
    return true;
  }

  const nameOf = ref => { const found = resolve(ref); return (found.item && found.item.name) || t('Session'); };
  const reasonText = run => {
    if (run.reason === 'busy_timeout' || run.reason === 'busy') return t('The session stayed busy.');
    if (run.reason === 'not_found' || run.reason === 'task_gone') return t('Session not found');
    if (run.reason === 'task_archived') return t('The task is archived.');
    if (run.reason === 'unreachable') return t('The engine cannot be reached.');
    if (run.reason === 'text_too_long') return t('That engine needs an update to take a message this long.');
    if (run.reason === 'cancelled') return t('The send was cancelled.');
    return t('The session did not take the message.');
  };
  const failureText = error => {
    const code = error && error.data && error.data.error;
    if (code === 'SESSION_NOT_FOUND') return t('Session not found');
    if (code === 'SESSION_SHELL') return t('That session is a plain shell.');
    if (code === 'SESSION_TASK_ARCHIVED') return t('The task is archived.');
    if (code === 'ENGINE_OFFLINE') return t('The engine cannot be reached.');
    if (code === 'ENGINE_NEEDS_UPDATE') return t('This engine is too old to show the session');
    if (code === 'SESSION_RATE_LIMITED') return t('Too many messages. Wait a moment and try again.');
    return (error && error.data && error.data.message) || t('The message could not be sent.');
  };
  const sentNotice = ref => ui.notify(nameOf(ref), 'success', { lead: 'Sent to', action: { label: 'Open', run: () => { open(ref); } } });
  const failedNotice = (ref, run) => ui.notify(reasonText(run), 'error', { event: { title: `${t('Not sent')} \u00b7 ${keep(nameOf(ref))}`, kind: 'session', open: () => { open(ref); } } });

  // Follows a run that waits for the session until it ends.
  async function follow(runId) {
    for (let failures = 0; failures < 20;) {
      try {
        const run = await api('GET', `${BASE}/runs/${encodeURIComponent(runId)}?wait=${RUN_WAIT_S}`);
        if (run.state !== 'waiting') return run;
      } catch (error) {
        if (error && error.status === 404) return { state: 'unknown' }; // the service restarted: what became of it is not known
        failures += 1;
        await new Promise(done => setTimeout(done, 2000));
      }
    }
    return { state: 'unknown' };
  }

  // -> { done }: `done` resolves with the run's end. Rejects, with a message in the person's language, when nothing was sent.
  async function send(ref, text, { mapTitle = '', topicText = '' } = {}) {
    let answer;
    try { answer = await api('POST', `${BASE}/send`, { target: ref, text, map_title: mapTitle, topic_text: topicText }); } catch (error) { throw new Error(failureText(error)); }
    if (answer.state === 'failed' || answer.state === 'cancelled') throw new Error(reasonText(answer));
    if (answer.state === 'sent') { sentNotice(ref); return { state: 'sent', done: Promise.resolve(answer) }; }
    ui.notify(t('Waiting for the session to be free'), 'info');
    const done = follow(answer.run_id).then(run => {
      if (run.state === 'sent') sentNotice(ref);
      else if (run.state !== 'unknown') failedNotice(ref, run);
      if (run.state !== 'sent') void refresh(); // it may have been deleted or its engine gone
      return run;
    });
    return { state: 'waiting', done };
  }

  // What names a session in the page: the tasks, their open lists and the engines. Activity alone only redraws.
  const names = () => JSON.stringify([rowsNow().map(row => [row.source, row.id, row.title, row.sessions && Array.isArray(row.sessions.rows) ? row.sessions.rows.map(entry => [entry.id, entry.title]) : null]), sourcesNow().map(item => [item.key, item.offline, item.instanceId]), (ui.get().recent || []).map(entry => [entry.sourceKey, entry.taskId, entry.terminalId]).sort()]);
  let seen = [];
  let named = '';
  ui.subscribe(() => {
    if (!listeners.size) return;
    const next = [ui.get().taskList, ui.get().sources, ui.get().recent];
    if (next.every((value, index) => value === seen[index])) return;
    seen = next;
    const text = names();
    if (text !== named) { named = text; later(); }
    emit();
  });
  function subscribe(listener) {
    if (!listeners.size) { seen = [ui.get().taskList, ui.get().sources, ui.get().recent]; named = names(); if (data && now() - readAt > REREAD_GAP_MS) void refresh(); }
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  return {
    get available() { return Boolean(ui.actions.openRow); },
    resolve, subscribe, list, refresh, open, send,
  };
}
