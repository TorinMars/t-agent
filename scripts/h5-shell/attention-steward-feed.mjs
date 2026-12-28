// The requests and the state of the steward of T-Attention ("The page" in docs/design/attention-steward.md): its state (GET /api/attention/steward), set up,
// settings, "Auto" and a question about a task, with the run routes of the assignees to follow a delivery. The questions of this page stay here, so they are
// in the thread at once and while the history holds no line for them. One store for each page store (`stewardOf`).
import { BASE } from './attention-feed.mjs';
import { followRun } from './attention-assignees-feed.mjs';
import { runReason } from './attention-assignees-model.mjs';
import { UNDO_MS } from './undoable-delete.mjs';
import { api, errorText, keep, t, tfill } from './common.jsx';

export const ROUTE = `${BASE}/steward`;
const RUNS = `${BASE}/assignees`;
const CAPSULE_KEY = 'steward-send';
const stores = new WeakMap();
export function stewardOf(ui) {
  if (!stores.has(ui)) stores.set(ui, createStewardStore(ui));
  return stores.get(ui);
}

export function createStewardStore(ui) {
  // `steward`: null until the first answer. `supported`: false after a server without the route. `error`: why the last read failed. `view`: what its pane
  // shows ('chat' or 'settings'). `asked`: task key -> [{ id, at, text, via }]. `info`: what its chat last said of the session (the models).
  let state = { steward: null, supported: true, error: '', loading: false, view: 'chat', asked: {}, info: null };
  const listeners = new Set();
  const emit = patch => { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); };
  let reads = 0;
  let serial = 0;

  async function load() {
    const read = ++reads;
    emit({ loading: true });
    try {
      const answer = await api('GET', ROUTE);
      if (read !== reads) return;
      if (!answer || !answer.steward) { emit({ supported: false, loading: false }); return; }
      emit({ supported: true, loading: false, error: '', steward: answer.steward });
    } catch (error) {
      if (read !== reads) return;
      if (error && error.status === 404) emit({ supported: false, loading: false });
      else emit({ loading: false, error: errorText(error) }); // what was read before stays
    }
  }
  const take = answer => { if (answer && answer.steward) { reads += 1; emit({ steward: answer.steward, loading: false, error: '' }); } else return load(); return undefined; };

  // Start it. `brief` { enabled, time } and `tidy` as chosen on the page. Throws the server's refusal.
  async function setup({ time, briefOn, tidy, mode = null }) {
    await take(await api('POST', `${ROUTE}/setup`, { brief: { enabled: briefOn, time }, tidy, ...(mode ? { permission_mode: mode } : {}) }));
    emit({ view: 'chat' });
  }
  // A choice of the settings. Throws, and reads the state again, when the server refuses.
  async function patch(fields) {
    try { await take(await api('PATCH', ROUTE, fields)); }
    catch (error) { await load(); throw error; }
  }

  const name = () => t('Steward');
  const capsule = (message, type, options = {}) => ui.notify(message, type, { key: CAPSULE_KEY, ...options });
  // Says "Given to the steward" and follows the run to its end; while it waits the capsule offers Undo (`taken`: what the page takes back with it).
  function follow(run, taken = () => {}) {
    const failed = done => ui.notify(`${tfill('Not sent to {1}', keep(name()))}: ${t(runReason(done))}`, 'error');
    if (run && (run.state === 'failed' || run.state === 'cancelled')) { failed(run); return false; }
    const waits = Boolean(run && run.state !== 'sent' && run.run_id);
    let undone = false;
    const undo = async () => {
      try { await api('POST', `${RUNS}/commands/undo`, { run_id: run.run_id }); }
      catch (error) { ui.notify(errorText(error), 'error'); return; }
      undone = true;
      taken();
      capsule(t('Not sent: the command was taken back'), 'info');
    };
    capsule(t('Given to the steward'), waits ? 'info' : 'success', waits ? { ms: UNDO_MS, actions: [{ label: 'Undo', run: () => { void undo(); } }] } : {});
    if (waits) {
      void followRun(api, RUNS, run.run_id).then(done => {
        if (undone) return;
        if (done.state === 'sent') capsule(t('Given to the steward'), 'success');
        else if (done.state !== 'unknown') failed(done);
      });
    }
    return true;
  }

  // "Auto" of the capture box. -> true when the server took it.
  async function auto(text, via = 'text') {
    let answer;
    try { answer = await api('POST', `${ROUTE}/auto`, { text, via }); }
    catch (error) { ui.notify(errorText(error), 'error'); return false; }
    return follow(answer && answer.run);
  }
  // A question about a task: in its thread at once, taken out again when it is refused.
  async function ask(item, key, text, via = 'text') {
    const line = { id: `s${++serial}`, at: new Date().toISOString(), text, via };
    const put = lines => emit({ asked: { ...state.asked, [key]: lines } });
    put([...(state.asked[key] || []), line]);
    let answer;
    try { answer = await api('POST', `${ROUTE}/messages`, { text, via, about: item.id }); }
    catch (error) { put((state.asked[key] || []).filter(entry => entry.id !== line.id)); ui.notify(errorText(error), 'error'); return false; }
    const drop = () => put((state.asked[key] || []).filter(entry => entry.id !== line.id));
    const ok = follow(answer && answer.run, drop);
    if (!ok) drop();
    return ok;
  }

  // Spoken words for the steward itself (steward-voice.mjs). `quiet`: a voice conversation, where only a failure is said. `taken`: the person took the
  // delivery back. -> true when the server took it.
  async function say(text, { quiet = false, taken = () => {} } = {}) {
    let answer;
    try { answer = await api('POST', `${ROUTE}/messages`, { text, via: 'voice' }); }
    catch (error) { ui.notify(errorText(error), 'error'); return false; }
    const run = answer && answer.run;
    if (quiet && !(run && (run.state === 'failed' || run.state === 'cancelled'))) return true;
    return follow(run, taken);
  }

  return {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    load, setup, patch, auto, ask, say,
    show(view) { if (state.view !== view) emit({ view }); },
    noteInfo(info) { if (info && info !== state.info) emit({ info }); },
    noteAsking(asking) { if (Boolean(state.asking) !== asking) emit({ asking }); },
    drafts: new Map(),
  };
}
