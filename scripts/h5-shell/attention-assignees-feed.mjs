// The requests and the state of the assignees of T-Attention ("The page" in docs/design/attention-assignees.md): the list (GET /api/attention/assignees),
// adding, changing, ordering and removing, sending a command and following its delivery, filing it elsewhere and back, and what the column and the rows
// read (the capsules' actions, the "+1" mark of a task something was added to, the menu "File under"). The pure rules are attention-assignees-model.mjs,
// the drawing is AttentionAssignees.jsx. One store for each page store (`assigneesOf`). The routes are this server's own; a task's own routes (join,
// split, send) go to the engine that holds it.
import { applyChange, engineOf, itemKey, keyOf, tagItem } from './attention-model.mjs';
import { BASE, baseOf } from './attention-feed.mjs';
import { DEFAULT_LIMITS, capsuleActions, capsuleWords, firstLine, runReason } from './attention-assignees-model.mjs';
import { UNDO_MS } from './undoable-delete.mjs';

export const ROUTE = `${BASE}/assignees`;
export const JOINED_MARK_MS = 4000;
const RUN_WAIT_S = 25;
const CAPSULE_KEY = 'assignee-command';
const ACTION_LABELS = { file: 'File under\u2026', split: 'Make it a new task', undo: 'Undo' };
const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id).localeCompare(String(b.id));

// `say`: { t, tfill, keep, errorText } of common.jsx (given, so the store is testable without the page).
// Follows a delivery to its end with the long poll of the run route of `route` (step 1's, the desk's `say` and `handout` use it too). -> the run;
// `{ state: 'unknown' }` when the service no longer knows it (it restarted) or cannot be asked.
export async function followRun(api, route, runId, wait = ms => new Promise(done => setTimeout(done, ms))) {
  for (let failures = 0; failures < 20;) {
    try {
      const run = await api('GET', `${route}/runs/${encodeURIComponent(runId)}?wait=${RUN_WAIT_S}`);
      if (run.state !== 'waiting') return run;
    } catch (error) {
      if (error && error.status === 404) return { state: 'unknown' };
      failures += 1;
      await wait(2000);
    }
  }
  return { state: 'unknown' };
}

export function createAssigneeStore(ui, { api, say, keepalive = null, wait = ms => new Promise(done => setTimeout(done, ms)), later = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id) }) {
  const { t, tfill, keep, errorText } = say;
  // `list`: null until the first answer. `supported`: false after an answer that is not the list (the column is then not drawn).
  let state = { list: null, limits: DEFAULT_LIMITS, supported: true, joined: {}, waiting: {}, picker: null };
  const listeners = new Set();
  const emit = patch => { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); };
  const hidden = new Map(); // id -> { timer }: removed here, the DELETE not sent yet
  const records = new Map(); // run id -> the latest form of its command (what the capsule says)
  const undone = new Set();
  const joinedTimers = new Map();
  let reading = 0;

  const listed = list => list.filter(entry => !hidden.has(entry.id)).sort(byOrder);

  async function load() {
    const seq = ++reading;
    try {
      const answer = await api('GET', ROUTE);
      if (seq !== reading) return;
      if (!answer || !Array.isArray(answer.assignees)) { emit({ supported: false, list: null }); return; }
      emit({ supported: true, list: listed(answer.assignees), limits: { ...DEFAULT_LIMITS, ...(answer.limits || {}) } });
    } catch (error) {
      if (seq === reading && error && error.status === 404) emit({ supported: false, list: null });
      // Any other failure keeps what is shown; the next change or opening reads again.
    }
  }

  // ---- The list ----
  async function save(id, fields) {
    const answer = await api(id ? 'PATCH' : 'POST', id ? `${ROUTE}/${id}` : ROUTE, fields);
    const saved = answer && answer.assignee;
    if (saved) emit({ list: listed([...(state.list || []).filter(entry => entry.id !== saved.id), saved]) });
    return saved;
  }
  async function move(id, step) {
    const list = [...(state.list || [])];
    const at = list.findIndex(entry => entry.id === id);
    const to = at + step;
    if (at < 0 || to < 0 || to >= list.length) return;
    [list[at], list[to]] = [list[to], list[at]];
    const before = state.list;
    emit({ list: list.map((entry, order) => ({ ...entry, order })) });
    try {
      const answer = await api('POST', `${ROUTE}/order`, { ids: list.map(entry => entry.id) });
      if (answer && Array.isArray(answer.assignees)) emit({ list: listed(answer.assignees) });
    } catch (error) { emit({ list: before }); ui.notify(errorText(error), 'error'); }
  }
  // Removed here at once, sent when the capsule's Undo time is over (or the page goes), so Undo gives back the same assignee with the same id.
  function remove(assignee) {
    const send = (how = api) => {
      const held = hidden.get(assignee.id);
      if (!held) return;
      cancel(held.timer);
      Promise.resolve(how('DELETE', `${ROUTE}/${assignee.id}`)).then(
        () => { hidden.delete(assignee.id); },
        error => { hidden.delete(assignee.id); ui.notify(errorText(error), 'error'); void load(); },
      );
    };
    const back = () => {
      const held = hidden.get(assignee.id);
      if (!held) return;
      cancel(held.timer);
      hidden.delete(assignee.id);
      emit({ list: listed([...(state.list || []), assignee]) });
    };
    hidden.set(assignee.id, { send, timer: later(() => send(), UNDO_MS) });
    emit({ list: listed(state.list || []) });
    ui.notify(tfill('Assignee removed: {1}', keep(assignee.name)), 'info', { ms: UNDO_MS, action: { label: 'Undo', run: back } });
  }
  // The page is going away: the removals that still wait are sent now.
  function flush() { for (const held of [...hidden.values()]) held.send(keepalive || api); }

  // ---- What the page shows of a task ----
  const items = () => (ui.get().attention && ui.get().attention.items) || [];
  const patchItems = next => ui.set(s => ({ attention: { ...(s.attention || {}), items: next(((s.attention || {}).items) || []) } }));
  const putItem = item => { if (item && item.id != null) patchItems(list => applyChange(list, { kind: list.some(entry => keyOf(entry) === keyOf(item)) ? 'updated' : 'created', item })); };
  const dropItem = key => patchItems(list => list.filter(entry => keyOf(entry) !== key));
  const urlOf = (engine, id) => `${baseOf(engine)}/${id}`;

  function markJoined(key) {
    cancel(joinedTimers.get(key));
    joinedTimers.set(key, later(() => { const joined = { ...state.joined }; delete joined[key]; emit({ joined }); }, JOINED_MARK_MS));
    emit({ joined: { ...state.joined, [key]: true } });
  }
  function setWaiting(key, on) {
    const waiting = { ...state.waiting };
    if (on) waiting[key] = true; else delete waiting[key];
    emit({ waiting });
  }

  // ---- The capsule ----
  function show(record) {
    const file = () => { if (!(ui.get().attention && ui.get().attention.open) && ui.actions.openAttention) ui.actions.openAttention(); emit({ picker: record }); };
    const run = { file, split: () => { void split(record); }, undo: () => { void undo(record); } };
    const actions = capsuleActions(record).map(name => ({ label: ACTION_LABELS[name], run: run[name] }));
    ui.notify(tfill(capsuleWords(record), keep(record.name), keep(record.title || '')), record.waiting ? 'info' : 'success', {
      key: CAPSULE_KEY, ...(record.filed === 'joined' ? { wrap: true } : {}), ...(actions.length ? { actions, ms: UNDO_MS } : {}), ...(record.detail ? { detail: keep(record.detail) } : {}),
    });
  }

  // ---- The delivery ----
  const follow = runId => followRun(api, ROUTE, runId, wait);
  function watch(runId) {
    void follow(runId).then(run => {
      const record = records.get(runId);
      records.delete(runId);
      if (!record) return;
      setWaiting(record.key, false);
      if (undone.has(runId) || run.state === 'unknown') return;
      if (run.state === 'sent') show({ ...record, waiting: false });
      else ui.notify(`${tfill('Not sent to {1}', keep(record.name))}: ${t(runReason(run))}`, 'error');
    });
  }
  // Shows what a command became and follows it while the session is busy.
  function started(record, run) {
    const reason = run && run.state;
    if (reason === 'failed' || reason === 'cancelled') { ui.notify(`${tfill('Not sent to {1}', keep(record.name))}: ${t(runReason(run))}`, 'error'); return { ...record, waiting: false }; }
    const next = { ...record, waiting: reason !== 'sent', runId: (run && run.run_id) || null };
    if (next.waiting && next.runId) {
      records.set(next.runId, next);
      setWaiting(next.key, true);
      watch(next.runId);
    }
    show(next);
    return next;
  }
  // The latest form of a command that still waits, so a later "Sent" says where it is now.
  function moved(record) {
    if (record.runId && records.has(record.runId)) records.set(record.runId, record);
  }

  // Sends a command to an assignee: `body` { text, tag?, to, via }. -> true when the server took it; the capsule or the error says the rest.
  async function send(assignee, body, { voice = false } = {}) {
    let answer;
    try { answer = await api('POST', `${ROUTE}/${assignee.id}/commands`, body); }
    catch (error) { ui.notify(errorText(error), 'error'); return false; }
    const item = tagItem(answer.item, 'local');
    putItem(item);
    if (answer.filed === 'joined') markJoined(keyOf(item));
    started({
      name: assignee.name, assigneeId: assignee.id, filed: answer.filed, title: item.title, engine: 'local', itemId: item.id, key: keyOf(item),
      event: answer.event === undefined ? null : answer.event, ...(voice ? { detail: firstLine(body.text) } : {}),
    }, answer.run);
    return true;
  }
  async function sendNow(item, name) {
    let answer;
    try { answer = await api('POST', `${urlOf(engineOf(item), item.id)}/command/send`, {}); }
    catch (error) { ui.notify(errorText(error), 'error'); return; }
    const run = answer && answer.run;
    if (run && run.state !== 'failed' && run.state !== 'cancelled' && run.state !== 'sent') {
      ui.notify(tfill('Waiting for {1} to be free', keep(name)), 'info');
      setWaiting(keyOf(item), true);
      void follow(run.run_id).then(done => {
        setWaiting(keyOf(item), false);
        if (done.state === 'sent') ui.notify(tfill('Sent to {1}', keep(name)), 'success');
        else if (done.state !== 'unknown') ui.notify(`${tfill('Not sent to {1}', keep(name))}: ${t(runReason(done))}`, 'error');
      });
    } else if (run && run.state === 'sent') ui.notify(tfill('Sent to {1}', keep(name)), 'success');
    else if (run) ui.notify(`${tfill('Not sent to {1}', keep(name))}: ${t(runReason(run))}`, 'error');
  }

  // "File under…": the new task of `record` becomes an instruction on `target`.
  async function join(record, target) {
    emit({ picker: null });
    let answer;
    try { answer = await api('POST', `${urlOf(record.engine, record.itemId)}/join`, { into: target.id }); }
    catch (error) { ui.notify(errorText(error), 'error'); return; }
    const into = tagItem(answer.item, record.engine);
    dropItem(itemKey(record.engine, record.itemId));
    putItem(into);
    markJoined(keyOf(into));
    const next = { ...record, filed: 'joined', title: into.title, itemId: into.id, key: keyOf(into), event: answer.event };
    moved(next);
    show(next);
  }
  // "Make it a new task": the instruction of `record` becomes a task of its own.
  async function split(record) {
    let answer;
    try { answer = await api('POST', `${urlOf(record.engine, record.itemId)}/split`, { event: record.event }); }
    catch (error) { ui.notify(errorText(error), 'error'); return; }
    const item = tagItem(answer.item, record.engine);
    putItem(item);
    const next = { ...record, filed: 'new', title: item.title, itemId: item.id, key: keyOf(item), event: null };
    moved(next);
    show(next);
  }
  async function undo(record) {
    try { await api('POST', `${ROUTE}/commands/undo`, { run_id: record.runId, filed: record.filed, item: record.itemId, event: record.event }); }
    catch (error) { ui.notify(errorText(error), 'error'); return; }
    undone.add(record.runId);
    records.delete(record.runId);
    setWaiting(record.key, false);
    if (record.filed === 'new') dropItem(record.key);
    ui.notify(t('Not sent: the command was taken back'), 'info');
  }

  return {
    get: () => state, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    load, save, move, remove, flush, send, sendNow, join, split, undo, items,
    closePicker: () => emit({ picker: null }),
    drafts: new Map(), // what was typed to each assignee, until the page reloads: { text, tag, to }
  };
}
