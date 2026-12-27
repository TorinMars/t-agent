// The requests and the state of the Desk view of T-Attention ("The desk on the page" in docs/design/attention-desk.md): the history of the task that is
// open (GET <engine>/:id), a line said in a task (POST <engine>/:id/say), handing a task of one's own to an assignee (POST <engine>/:id/handout), the
// ticks of a report (POST <engine>/:id/report/checks), and the following of a delivery with the run routes of the assignees. One store for each page
// store (`deskOf`); the lines on their way and what was typed live here, so another task can be looked at and back.
import { applyChange, engineOf, keyOf, tagItem, contextOf } from './attention-model.mjs';
import { baseOf } from './attention-feed.mjs';
import { followRun } from './attention-assignees-feed.mjs';
import { runReason } from './attention-assignees-model.mjs';
import { UNDO_MS } from './undoable-delete.mjs';
import { api, errorText, keep, t, tfill } from './common.jsx';

const CAPSULE_KEY = 'desk-say';
const SESSION_REFUSALS = Object.freeze({
  SESSION_NOT_FOUND: 'Session not found',
  SESSION_SHELL: 'That session is a plain shell.',
  SESSION_TASK_ARCHIVED: 'The task is archived.',
  ENGINE_OFFLINE: 'The engine cannot be reached.',
});
const stores = new WeakMap();
export function deskOf(ui) {
  if (!stores.has(ui)) stores.set(ui, createDeskStore(ui));
  return stores.get(ui);
}

function createDeskStore(ui) {
  // `details`: key -> { events, loading, failed, stamp }; `pending`: key -> [{ id, text, at, tag, via, sentBack }]; `waiting`: run id -> true.
  let state = { details: {}, pending: {} };
  const listeners = new Set();
  const emit = patch => { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); };
  const drafts = new Map(); // key -> what was typed in its speak box
  const reads = new Map(); // key -> the number of the newest read
  let serial = 0;

  const items = () => (ui.get().attention && ui.get().attention.items) || [];
  const put = item => ui.set(s => {
    const list = ((s.attention || {}).items) || [];
    return { attention: { ...(s.attention || {}), items: applyChange(list, { kind: list.some(entry => keyOf(entry) === keyOf(item)) ? 'updated' : 'created', item }) } };
  });
  const urlOf = item => `${baseOf(engineOf(item))}/${encodeURIComponent(item.id)}`;
  const patchDetail = (key, detail) => emit({ details: { ...state.details, [key]: { ...(state.details[key] || {}), ...detail } } });

  // Reads the history of a task; `stamp` (its `updated_at`) says which state it was read for.
  async function load(item) {
    const key = keyOf(item);
    const read = (reads.get(key) || 0) + 1;
    reads.set(key, read);
    const stamp = item.updated_at || '';
    patchDetail(key, { loading: true, stamp });
    try {
      const data = await ui.actions.attentionDetail(key);
      if (reads.get(key) !== read) return;
      patchDetail(key, { loading: false, failed: false, events: Array.isArray(data && data.events) ? data.events : [] });
      // The lines that were on their way are in the history now.
      if ((state.pending[key] || []).some(line => line.sent)) emit({ pending: { ...state.pending, [key]: state.pending[key].filter(line => !line.sent) } });
    } catch {
      if (reads.get(key) === read) patchDetail(key, { loading: false, failed: true });
    }
  }

  // `say`, `handout` and the report's ticks are this machine's routes (which forward to a main engine by themselves), so are their runs and Undo.
  const route = () => `${baseOf('local')}/assignees`;
  const capsule = (message, type, options = {}) => ui.notify(message, type, { key: CAPSULE_KEY, ...options });
  const notSent = (name, run) => ui.notify(`${tfill('Not sent to {1}', keep(name))}: ${t(runReason(run))}`, 'error');

  // What a delivery became: said, and followed while the session is busy. `undo` takes back a waiting one.
  function follow(item, name, run, undo) {
    if (!run) return;
    if (run.state === 'sent') { capsule(tfill('Sent to {1}', keep(name)), 'success'); return; }
    if (run.state === 'failed' || run.state === 'cancelled') { notSent(name, run); return; }
    let undone = false;
    capsule(tfill('Waiting for {1} to be free', keep(name)), 'info', undo ? { ms: UNDO_MS, actions: [{ label: 'Undo', run: () => { undone = true; void undo(); } }] } : {});
    void followRun(api, route(), run.run_id).then(done => {
      if (undone || done.state === 'unknown') return;
      if (done.state === 'sent') capsule(tfill('Sent to {1}', keep(name)), 'success');
      else notSent(name, done);
    });
  }

  async function undoRun(run) {
    try { await api('POST', `${route()}/commands/undo`, { run_id: run.run_id }); }
    catch (error) { ui.notify(errorText(error), 'error'); return; }
    capsule(t('Not sent: the command was taken back'), 'info');
  }

  // The server refused: its words; a task that changed meanwhile is read again.
  // A refusal about the session is said in the page's words: the message service's own are written for the command line.
  async function refused(item, error, name) {
    const code = error && error.data && error.data.error;
    const why = SESSION_REFUSALS[code];
    ui.notify(why ? `${tfill('Not sent to {1}', keep(name))}: ${t(why)}` : errorText(error), 'error');
    if (!error || !error.data || error.data.error !== 'STATE_CHANGED') return;
    try {
      const data = await ui.actions.attentionDetail(keyOf(item));
      if (data && data.item) put(tagItem(data.item, engineOf(item)));
    } catch { /* the stream brings it */ }
  }

  // A line in a task: `body` { text?, option?, send_back?, via? }; `shown` the words the line shows while it is on its way. -> true when the server took it.
  async function say(item, body, { name, shown }) {
    const key = keyOf(item);
    const line = { id: `p${++serial}`, text: shown, at: new Date().toISOString(), via: body.via || null, sentBack: Boolean(body.send_back), sent: false };
    emit({ pending: { ...state.pending, [key]: [...(state.pending[key] || []), line] } });
    const drop = patch => emit({ pending: { ...state.pending, [key]: (state.pending[key] || []).flatMap(entry => (entry.id === line.id ? patch(entry) : [entry])) } });
    let answer;
    try { answer = await api('POST', `${urlOf(item)}/say`, body); }
    catch (error) { drop(() => []); await refused(item, error, name); return false; }
    drop(entry => [{ ...entry, sent: true }]);
    if (answer && answer.item) put(tagItem(answer.item, engineOf(item)));
    follow(item, name, answer && answer.run, () => undoRun(answer.run));
    const now = items().find(entry => keyOf(entry) === key);
    if (now) void load(now);
    return true;
  }

  // Hands a task of one's own to an assignee.
  async function handout(item, assignee) {
    let answer;
    try { answer = await api('POST', `${urlOf(item)}/handout`, { assignee: assignee.id }); }
    catch (error) { await refused(item, error, assignee.name); return false; }
    if (answer && answer.item) put(tagItem(answer.item, engineOf(item)));
    follow(item, assignee.name, answer && answer.run, () => undoRun(answer.run));
    return true;
  }

  // Ticks or unticks a step of a report, shown at once.
  async function check(item, index, done) {
    const key = keyOf(item);
    const write = value => {
      const found = items().find(entry => keyOf(entry) === key);
      if (!found) return;
      const context = contextOf(found);
      const needs = ((context.report || {}).needs || []).map((step, at) => (at === index ? { ...step, done: value } : step));
      put({ ...found, context: { ...context, report: { ...context.report, needs } } });
    };
    write(done);
    try {
      const answer = await api('POST', `${urlOf(item)}/report/checks`, { index, done });
      if (answer && answer.item) put(tagItem(answer.item, engineOf(item)));
    } catch (error) { write(!done); ui.notify(errorText(error), 'error'); }
  }

  return {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    load, say, handout, check, drafts,
  };
}
