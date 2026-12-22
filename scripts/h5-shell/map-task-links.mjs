// The page's side of mind map topics linked to T-Attention tasks (docs/design/mind-map-task-links.md): the object the mind map view gets as
// `options.tasks` (`ui.mapTasks`, h5.js `openMindmaps`). A reference `{ instance, id }` names a task by the instance id of the engine that owns it; it is
// mapped here to the page's own item (and engine key) and never the other way round. Everything is read from what T-Attention's feed holds
// (attention-feed.mjs); a task outside its lists is read once. No React; the pure parts have their own tests (test/map-task-links.test.js).
import link from '../../lib/map-task-link.js';
import { baseOf } from './attention-feed.mjs';
import { MAIN_CAPABILITY, REMOTE_CAPABILITY, applyChange, contextOf, engineHas, engineOf, isDueReminder, itemKey, keyOf, localInstanceOf, safeLink, sessionOf, tagItem } from './attention-model.mjs';
import { rejectBody } from './attention-undo.mjs';
import { readShared } from './shared-store.mjs';

const { cleanMapRef, withMapRef, withoutMapRef } = link;
const CLOSED = new Set(['done', 'failed', 'cancelled']);
const READS_AT_ONCE = 3;
const PROVISIONAL = 1_000_000_000; // a task queued for the main engine has a provisional id from here on (services/attention-main.js TEMP_BASE)
const ADD_ON_KEY = 'h5-attention-add-on'; // Attention.jsx: the engine the quick add creates on

const validRef = ref => Boolean(ref) && typeof ref.instance === 'string' && ref.instance !== '' && Number.isSafeInteger(ref.id) && ref.id > 0;
const enginesOf = attention => (Array.isArray(attention.engines) ? attention.engines : []);

// The instance id of the engine that owns a listed item: a read copy says it itself, another item has its engine's.
export function ownerOf(item, attention) {
  if (!item) return null;
  if (item.copy && item.owner) return item.owner;
  const engine = enginesOf(attention).find(entry => entry.key === engineOf(item));
  if (engine && engine.owner) return engine.owner;
  return engineOf(item) === 'local' ? attention.owner || null : null;
}

export const listedItem = (ref, attention) => (attention.items || []).find(item => Number(item.id) === ref.id && ownerOf(item, attention) === ref.instance) || null;

// Whether the item is only the copy of an engine that is away.
const isOld = (item, attention) => Boolean(item.copy) && (attention.offline || []).some(entry => entry.key === engineOf(item));

// Where a task that is not listed is read, or the state that says why it cannot be: { engine } | { state }.
export function readTarget(ref, attention, sources) {
  const loaded = attention.status === 'ready' || attention.status === 'error';
  const list = Array.isArray(sources) ? sources : [];
  const source = list.find(entry => entry && entry.instanceId === ref.instance) || null;
  const main = attention.main || null;
  if (main && main.instance && ref.instance === main.instance) return attention.mainOffline ? { state: 'offline' } : loaded ? { engine: 'local' } : { state: 'loading' };
  if (!loaded) return { state: 'loading' };
  // An engine whose tasks moved to the main engine: its old ids mean nothing any more.
  if (main && source && (source.key === 'local' || engineHas(list, source.key, MAIN_CAPABILITY) === true)) return { state: 'missing' };
  if (ref.instance === attention.owner) return { engine: 'local' };
  if (source && source.key !== 'local') {
    if (Array.isArray(source.capabilities) && !source.capabilities.includes(REMOTE_CAPABILITY)) return { state: 'unsupported' };
    return { engine: source.key };
  }
  const copy = enginesOf(attention).find(entry => entry.owner === ref.instance);
  if (copy) return { engine: copy.key };
  return { state: 'offline' }; // a device this page does not know
}

// What an answer of the read of one task means: { state, item }.
export function answerState(data, engine) {
  if (!data || !data.item) return { state: 'offline', item: null };
  const item = data.item.copy && data.item.owner ? tagItem(data.item, data.item.owner_engine || `copy:${data.item.owner}`) : tagItem(data.item, engine);
  return { state: data.copy ? 'offline' : 'ok', item };
}
export function failureState(error) {
  const code = error && error.data && error.data.error;
  if (error && error.status === 404 && code === 'NOT_FOUND') return 'missing';
  if ((error && error.status === 501) || code === 'ATTENTION_REMOTE_UNSUPPORTED') return 'unsupported';
  return 'offline';
}

// The item as the editor gets it: plain data, nothing page-relative.
export function taskView(item, ref, hasSession) {
  const saved = safeLink(item.link_url);
  return {
    ref: { instance: ref.instance, id: ref.id },
    title: String(item.title || ''), status: item.status || 'todo', customStatus: item.custom_status || null, result: item.result || null, reason: item.attention_reason || null,
    scheduleText: item.schedule_text || null, nextAt: item.next_at || null,
    needsYou: item.status === 'waiting_user' || item.status === 'review' || isDueReminder(item),
    hasSession: Boolean(hasSession), link: saved ? saved.url : null,
  };
}

export function createMapTaskLinks(ui, { api, t = text => text } = {}) {
  const answers = new Map(); // '<instance>:<id>' -> { state, item (tagged) }
  const reading = new Set();
  const queue = [];
  const listeners = new Set();
  const wasListed = new Set();
  const keyFor = ref => `${ref.instance}:${ref.id}`;
  const attentionOf = () => ui.get().attention || {};
  const emit = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a listener's own failure */ } } };

  const sessionFor = item => {
    const state = ui.get();
    const attention = state.attention || {};
    const taskList = state.taskList || {};
    const engine = enginesOf(attention).find(entry => entry.key === engineOf(item));
    return sessionOf(contextOf(item), {
      sourceKey: engineOf(item), groups: taskList.groups, tasks: taskList.tasks,
      localHost: engine ? engine.host : engineOf(item) === 'local' ? attention.host : null, localInstance: localInstanceOf(state.sources),
    });
  };
  const view = (item, ref) => (item ? taskView(item, ref, sessionFor(item)) : null);

  function pump() {
    while (queue.length && reading.size < READS_AT_ONCE) {
      const { ref, engine } = queue.shift();
      const key = keyFor(ref);
      reading.add(key);
      Promise.resolve().then(() => api('GET', `${baseOf(engine)}/${ref.id}`))
        .then(data => answerState(data, engine), error => ({ state: failureState(error), item: null }))
        .then(answer => { reading.delete(key); answers.set(key, answer); pump(); emit(); });
    }
  }

  // The page's own item (or the answer of its one read) for a reference: { state, item (as listed, tagged) }.
  function find(ref) {
    const attention = attentionOf();
    const key = keyFor(ref);
    const listed = listedItem(ref, attention);
    if (listed) { wasListed.add(key); answers.delete(key); return { state: isOld(listed, attention) ? 'offline' : 'ok', item: listed }; }
    // It was listed and is not any more (deleted, or out of the capped list): asked again.
    if (wasListed.delete(key)) answers.delete(key);
    const target = readTarget(ref, attention, ui.get().sources);
    if (target.state) return { state: target.state, item: null };
    const known = answers.get(key);
    if (known) return known;
    if (!reading.has(key) && !queue.some(entry => keyFor(entry.ref) === key)) { queue.push({ ref: { instance: ref.instance, id: ref.id }, engine: target.engine }); pump(); }
    return { state: 'loading', item: null };
  }

  function resolve(ref) {
    if (!tasks.available) return { state: 'unsupported', item: null };
    if (!validRef(ref)) return { state: 'missing', item: null };
    const found = find(ref);
    return { state: found.state, item: view(found.item, ref) };
  }

  function list() {
    const attention = attentionOf();
    const seen = new Set();
    return (attention.items || [])
      .filter(item => !CLOSED.has(item.status))
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
      .flatMap(item => {
        const ref = { instance: ownerOf(item, attention), id: Number(item.id) };
        if (!validRef(ref) || ref.id >= PROVISIONAL || seen.has(keyFor(ref))) return [];
        seen.add(keyFor(ref));
        return [view(item, ref)];
      });
  }

  // The item and its page key for an action; throws when the task cannot be had.
  async function acting(ref) {
    if (!validRef(ref)) throw new Error(t('Task not found'));
    let found = find(ref);
    if (!found.item && found.state === 'loading') {
      await new Promise(done => { const stop = subscribe(() => { if (find(ref).state !== 'loading') { stop(); done(); } }); });
      found = find(ref);
    }
    if (!found.item) throw new Error(t(found.state === 'missing' ? 'Task not found' : 'The task cannot be reached'));
    return { item: found.item, key: itemKey(engineOf(found.item), ref.id) };
  }

  // A change of a task outside the list: its kept answer is replaced by the item.
  function keep(ref, item) {
    if (item && item.id != null) answers.set(keyFor(ref), { state: 'ok', item });
    emit();
  }

  async function create({ title, notes = '', map } = {}) {
    const back = cleanMapRef(map);
    if (!back) throw new Error('Not a topic of a map');
    const attention = attentionOf();
    if (attention.mainOffline) throw new Error(t('The task cannot be reached'));
    const open = enginesOf(attention).filter(engine => engine.key === 'local' || engine.ready);
    const on = readShared(ADD_ON_KEY);
    const engine = (open.find(entry => entry.key === on) || open[0] || { key: 'local' }).key;
    const item = await ui.actions.attentionCreate({ title: String(title || '').trim().slice(0, 300) || t('Untitled'), ...(notes ? { notes: String(notes).slice(0, 20000) } : {}), status: 'todo', meta: withMapRef(null, back) }, engine);
    const owner = ownerOf(item, attentionOf());
    // A provisional id (the main engine did not answer) changes when the task arrives: a link to it would break.
    if (!owner || !item || item.pending === true || item.id >= PROVISIONAL) throw new Error(t('The task is waiting for the main engine; link it when it is back'));
    return { instance: owner, id: Number(item.id) };
  }

  // The way back, written over the task's own `meta` as it is now (read first, so no other key is lost).
  async function setBack(ref, map, change) {
    const back = cleanMapRef(map);
    if (!back) throw new Error('Not a topic of a map');
    const { key, item } = await acting(ref);
    const fresh = await ui.actions.attentionDetail(key);
    if (!fresh || !fresh.item || fresh.copy) throw new Error(t('The task cannot be reached'));
    const meta = change(fresh.item.meta, back);
    if (meta === undefined) return;
    keep(ref, await ui.actions.attentionUpdate(key, { meta }) || item);
  }

  const leaveMap = () => { if (!ui.get().wide && ui.actions.closeMindmaps) ui.actions.closeMindmaps(); };

  function open(ref) {
    const found = validRef(ref) ? find(ref) : { item: null };
    let key = null;
    if (found.item) {
      key = keyOf(found.item);
      // A task outside the list is added to it, so its edit view can open.
      if (!listedItem(ref, attentionOf()) && ui.actions.attentionShow) ui.actions.attentionShow(applyChange(attentionOf().items || [], { kind: 'created', item: found.item }));
    }
    leaveMap();
    ui.actions.openAttention({ item: key });
  }

  function openSession(ref) {
    const found = validRef(ref) ? find(ref) : { item: null };
    const session = found.item ? sessionFor(found.item) : null;
    if (!session) return false;
    if (ui.actions.closeMindmaps) ui.actions.closeMindmaps();
    ui.actions.openRow(session.taskId, { kind: 'terminal', id: session.terminalId });
    return true;
  }

  // Confirm and Reject as T-Attention's own buttons do them: the same request, the same notice with Undo.
  async function step(ref, body, announce) {
    const { item, key } = await acting(ref);
    const after = await ui.actions.attentionUpdate(key, body);
    keep(ref, after);
    announce(item, after);
  }

  let seen = [];
  const signature = () => {
    const state = ui.get();
    const a = state.attention || {};
    const list_ = state.taskList || {};
    return [a.items, a.engines, a.offline, a.main, a.owner, a.status, a.mainOffline, state.sources, list_.groups, list_.tasks];
  };
  ui.subscribe(() => {
    if (!listeners.size) return;
    const next = signature();
    if (next.every((value, index) => value === seen[index])) return;
    // An engine came back or went away: what was answered as out of reach is asked again.
    if (next[1] !== seen[1] || next[2] !== seen[2] || next[7] !== seen[7]) for (const [key, answer] of answers) if (answer.state === 'offline') answers.delete(key);
    seen = next;
    emit();
  });
  function subscribe(listener) {
    if (!listeners.size) seen = signature();
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  ui.onAttentionChange = item => {
    const attention = attentionOf();
    const owner = ownerOf(item, attention);
    if (owner && answers.delete(`${owner}:${item.id}`)) emit();
  };

  const tasks = {
    get available() { return Boolean(ui.actions.attentionCreate && ui.actions.attentionUpdate); },
    resolve,
    subscribe,
    list,
    create,
    link: (ref, map) => setBack(ref, map, withMapRef),
    unlink: (ref, map) => setBack(ref, map, withoutMapRef),
    open,
    openSession,
    confirm: ref => step(ref, { status: 'done' }, (before, after) => ui.actions.attentionAnnounceDone(before, after)),
    reject: (ref, reason = '') => step(ref, rejectBody(String(reason || '').trim()), before => ui.actions.attentionAnnounceReject(before)),
  };
  return tasks;
}
