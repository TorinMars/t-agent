// The live side of T-Attention on the page (started once by entry.jsx, before the panel is ever opened, so the "Needs you" badge and the reminders
// work from the start): reads the list (GET /api/attention), follows GET /api/attention/stream (server-sent events, event 'change'), keeps
// `state.attention` in the store and registers the actions the panel (Attention.jsx) and the Settings group (AttentionSettings.jsx) call.
// One list of every engine: this machine and each connected service of the task list (h5.js `state.sources`: listed, online, with 'attention:remote';
// `attentionEngines`) is one entry with its own list read, stream, reconnects and failure, through this Client's proxy (`/api/remote-servers/:id/attention`).
// The items of all of them are one list, each tagged with its `engine` and `key` (attention-model.mjs `tagItem`); every action goes to the item's own engine.
// An engine whose read fails says so in the panel (`failed`) while the others go on; one that answers 501 (no T-Attention there) is left out quietly.
// A reminder that comes due (`scheduled_due`) is a toast with the actions Open, Later and Done (`dueActions`); Done, a skipped time, Later, a quick add and Reject
// each say what they did in a notice with Undo (or Edit, or Add a reason) (attention-undo.mjs, "Later and Undo" in docs/design/page-attention.md).
// Reminders: a change that moves a task INTO waiting_user, failed or review gives a toast (not for a plain Claude turn end, showsNotice) and a short
// sound made with WebAudio (no audio file; on by default, off in Settings). A change this page made itself (the user's own tap here) gives none.
// There are no system (browser / OS) notifications: reminders away from the page come from the server's notifiers (Telegram, services/attention-notify.js).
// The top page opens this machine's stream with `?tab=1`: the server then counts it as an open page of this machine (services/page-channel.js) that
// the desktop window's Open session can switch in place. Its first event is `hello` { stream }; the page reports when it is seen (shown or focused) with
// POST /api/attention/stream/seen { stream }, and `open-terminal` { engine, task_id, terminal_id } shows that terminal as the `?openTerminal=` link does
// (h5.js ui.actions.openTerminalLink); `open-item` { key } (a click on a task of the desktop window) shows that task's details here, as the
// `?openAttention=<key>` link of h5.js does: `openAttention({ item: key })`, and Attention.jsx waits for a task that is not listed yet (`focus`). The
// stream stays open while the page is hidden, so a background tab is switched too.
// Read copies (docs/design/attention-copies.md): this machine's list and stream (`copies=1`) also carry the read copies it keeps of every linked engine
// that has them (`copies: { items, owners }`), so those engines need no list read or stream of their own, and their items stay listed while they are
// offline ("<engine> is offline · as of <time>", `attention.offline`). A copy is tagged with its owner's engine key (the task list's `remote:<id>`, or
// `copy:<instance id>` for a device known only through another one); its actions go to the proxy as before, which answers from the copy while the owner
// is offline (a queued change, shown at once with `pending`, or a refusal). An engine without copies (an older one, a plain remote) is read live.
import { localGet, localSet } from './local-keys.mjs';
import { MAIN_CAPABILITY, SNOOZE_CAPABILITY, applyChange, attentionEngines, descendantsOf, engineHas, engineOf, itemKey, keyOf, needsCount, parseKey, reminderFor, showsNotice, tagItem, whenText, NEEDS_NOTICE, isShownChatRequest, needsNoticeOver, readOnlyOf } from './attention-model.mjs';
import { donePlan, doneText, rejectUndo } from './attention-undo.mjs';
import { itemWords, keep } from './keep.mjs';
import { UPDATES_PAGE, emptyUpdates, markRead, takeFailure, takeNewest, takeOlder } from './attention-updates-model.mjs';
import { writeShared } from './shared-store.mjs';

export const BASE = '/api/attention';
// The chosen view of the panel: 'list', 'calendar' or 'updates' (the shared page state).
export const VIEW_KEY = 'h5-attention-view';
// The API of an engine's T-Attention: this machine's own, or a connected service's through this Client's proxy (h5.js names it 'remote:<id>').
// A device known only through another one (`copy:<instance id>`): its copies on this machine, read only.
export const baseOf = engine => (!engine || engine === 'local' ? BASE : String(engine).startsWith('copy:') ? `${BASE}/copies/${encodeURIComponent(String(engine).slice(5))}` : `/api/remote-servers/${String(engine).replace(/^remote:/, '')}/attention`);
const LIST_QUERY = '?include_done=1&limit=200';
// The engine key of a read copy: its owner's row in the task list, else the owner's instance id.
export const copyKeyOf = item => (item && item.owner_engine) || `copy:${item && item.owner}`;
const tagCopy = item => tagItem(item, copyKeyOf(item));
const DUE_NOTICE_MS = 12000; // the toast of a due reminder stays a little longer: it has three actions to reach
const OWN_MS = 8000; // a change event for a task this page changed within this time, made by 'user', is this page's own
const RETRY_MS = [1000, 2000, 5000, 10000, 30000, 60000];
// '0' = off (default on). An old 'h5-attention-notify' value (system notifications, removed) is ignored. Kept in this browser, not in the shared page
// state: Settings offers it as "Reminders on this device" (scope device), since a phone in a meeting and a computer at home want different sounds.
const SOUND_KEY = 'h5-attention-sound';

const read = key => localGet(key);
const write = (key, value) => { localSet(key, value); }; // null removes; blocked storage: not remembered

export function prefs() {
  return { sound: read(SOUND_KEY) !== '0' };
}

// Two short soft tones (about 0.3 s). The AudioContext is made on the first use and resumed on the user's first tap of the page, since browsers
// start it suspended until a gesture.
let audio = null;
function context() {
  const Ctx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!Ctx) return null;
  if (!audio) { try { audio = new Ctx(); } catch { audio = null; } }
  return audio;
}
export function playSound() {
  const ctx = context();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
    const start = ctx.currentTime + 0.01;
    [[880, 0], [660, 0.16]].forEach(([freq, offset]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, start + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start + offset);
      osc.stop(start + offset + 0.15);
    });
    return true;
  } catch { return false; }
}

// In the Android app a page hidden this long closes its streams ("The page in the background" in docs/design/android-app.md).
const HIDDEN_CLOSE_MS = 60000;
const inAndroidApp = () => typeof navigator !== 'undefined' && /T-AgentAndroid\//.test(String(navigator.userAgent || ''));

export function startAttentionFeed(ui, { t = text => text, api, EventSourceImpl, hiddenCloseMs = HIDDEN_CLOSE_MS, androidApp = inAndroidApp() } = {}) {
  const ES = EventSourceImpl || (typeof EventSource === 'undefined' ? null : EventSource);
  const own = new Map(); // item key -> time until which a 'user' change of it is this page's own
  let entries = new Map(); // engine key -> its entry, in the order of the list (the one order of devices, by name)
  const unsupported = new Map(); // engine key -> its capabilities when it answered 501: left out until they change
  let sourcesSeen; // the `state.sources` the entries were made from
  let stopped = false;
  // The read copies of this machine's list: whether its first answer came (until then no other engine is read: it may cover them), and the owners it
  // keeps copies of ([{ instance_id, name, host, engine, linked, online, as_of }]; empty from an older server, which then reads every engine live).
  let copiesKnown = false;
  let owners = [];
  let copyEngines = new Map(); // engine key -> its entry of `attention.engines`
  // Copies of this machine's last list whose engine was not shown when it came (the task list's devices not known yet): shown from here once they are.
  let parked = [];
  let localHidden = false; // this machine is hidden in the task list: its list is read for the copies, its own items are not shown
  // Tasks on the main engine: 'main' (this engine is it) or 'through' (another is) once this machine's list said so. The engines that take part (they list
  // `attention:main`) are not read: their tasks are the main engine's, which this machine's list carries.
  let mainMode = null;
  let mainInstance = null; // the main engine's instance id, as this machine's list (or its offline answer) said it

  const current = () => ui.get().attention || {};
  const alive = entry => !stopped && entries.get(entry.key) === entry;
  const nameOf = entry => (entry.local ? entry.name || t('This machine') : entry.label || entry.name || entry.key);
  const engineName = key => { const entry = entries.get(key) || copyEngines.get(key); return entry ? nameOf(entry) : key; };
  // The copy engines shown: an owner of the copies whose device the task list lists (or one it does not know: a device known through another), in
  // the one order of devices of the task list, then the others by name.
  function copyEnginesOf(sources) {
    const list = Array.isArray(sources) ? sources : [];
    const known = list.some(source => source && source.listed === true);
    const out = new Map();
    for (const owner of owners) {
      const key = owner.engine || `copy:${owner.instance_id}`;
      const source = list.find(entry => entry && (entry.key === key || (owner.instance_id && entry.instanceId === owner.instance_id)));
      if (source ? source.listed !== true : !known) continue;
      out.set(key, {
        key, local: false, label: source ? source.label : owner.name, name: source ? source.name || owner.name : owner.name, instanceId: owner.instance_id, host: owner.host || null,
        ready: Boolean(owner.online && owner.linked), copy: true, offline: !owner.online, linked: Boolean(owner.linked), asOf: owner.as_of || null,
      });
    }
    const order = new Map(list.map((source, index) => [source && source.key, index]));
    return new Map([...out.entries()].sort(([a, x], [b, y]) => (order.has(a) ? order.get(a) : 1e6) - (order.has(b) ? order.get(b) : 1e6) || String(x.name).localeCompare(String(y.name), 'en')));
  }
  const coveredBy = () => {
    const keys = new Set();
    for (const owner of owners) { if (owner.engine) keys.add(owner.engine); if (owner.instance_id) keys.add(`id:${owner.instance_id}`); }
    return keys;
  };
  // The state of the panel from the entries: the overall status (ready once any engine answered), live (every engine that answered is connected), the
  // engines shown (`engines`, for the tags, the order and "on <engine>"; the colour of a tag comes from the instance id h5.js knows, else the one the
  // engine's list answered with) and the ones that failed (`failed`, only when there is more than one).
  const patch = (next = {}) => ui.set(state => {
    const attention = { ...(state.attention || {}), ...next };
    const list = [...entries.values()];
    const ready = list.filter(entry => entry.status === 'ready');
    // The engines in the one order of devices: the ones read live and the ones read from the copies, as the task list orders them.
    const order = new Map(((ui.get().sources) || []).map((source, index) => [source && source.key, index]));
    const shown = [...list.filter(entry => !(entry.local && localHidden)), ...copyEngines.values()].map((entry, index) => ({ entry, index }))
      .sort((a, b) => (order.has(a.entry.key) ? order.get(a.entry.key) : 1e6 + a.index) - (order.has(b.entry.key) ? order.get(b.entry.key) : 1e6 + b.index))
      .map(({ entry }) => entry);
    attention.status = ready.length ? 'ready' : list.some(entry => entry.status === 'loading') ? 'loading' : list.some(entry => entry.status === 'error') ? 'error' : (attention.status || 'idle');
    attention.live = ready.length > 0 && ready.every(entry => entry.live);
    // Who owns the tasks of a list, for a reference that names a task on every device (map-task-links.mjs): `owner` of an engine is its instance id; this
    // machine's list is the main engine's while it goes through it (`main`).
    const local = entries.get('local');
    const ownerOf = entry => (entry.local && mainMode === 'through' ? mainInstance : entry.instance || entry.instanceId || null);
    attention.owner = local ? ownerOf(local) : null;
    attention.main = mainMode ? { mode: mainMode, instance: mainMode === 'main' ? attention.owner : mainInstance } : null;
    attention.engines = shown.map(entry => (entry.copy ? { ...entry, owner: entry.instanceId || null } : { key: entry.key, local: entry.local, label: entry.label, name: entry.name, instanceId: entry.instanceId || entry.instance || null, owner: ownerOf(entry), host: entry.host, ready: entry.status === 'ready' }));
    attention.failed = shown.length > 1 ? list.filter(entry => entry.status === 'error').map(entry => ({ key: entry.key, name: nameOf(entry) })) : [];
    // The engines whose items are their copies as of a time: offline linked ones, and devices known only through another one.
    attention.offline = [...copyEngines.values()].filter(entry => entry.offline).map(entry => ({ key: entry.key, name: nameOf(entry), asOf: entry.asOf, linked: entry.linked }));
    attention.host = local ? local.host : null;
    attention.error = local ? local.error : null;
    attention.mainOffline = local ? local.mainOffline || null : null;
    if (Array.isArray(attention.items)) attention.items = attention.items.filter(item => (entries.has(engineOf(item)) && !(localHidden && engineOf(item) === 'local')) || copyEngines.has(engineOf(item)));
    attention.needs = needsCount(attention.items);
    return { attention };
  });
  const markOwn = key => { if (key != null) own.set(key, Date.now() + OWN_MS); };
  const isOwn = change => {
    const key = keyOf(change.item);
    const until = own.get(key);
    if (!until) return false;
    if (until < Date.now()) { own.delete(key); return false; }
    const actor = change.event && change.event.actor;
    return !actor || actor === 'user';
  };

  // The page stream (`?tab=1`, this machine's entry of the top page): its id from `hello`, and when the page is seen it says so (only the page seen last
  // gets the desktop window's Open session).
  let pageStream = null;
  const isTopPage = () => { try { return typeof window !== 'undefined' && window.top === window; } catch { return false; } };
  const reportSeen = () => {
    if (!pageStream) return;
    Promise.resolve().then(() => api('POST', `${BASE}/stream/seen`, { stream: pageStream })).catch(() => { /* an older server, or offline */ });
  };
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('focus', reportSeen);

  const make = info => ({ ...info, base: baseOf(info.key), query: info.key === 'local' ? `${LIST_QUERY}&copies=1` : LIST_QUERY, status: 'idle', loaded: false, error: null, host: null, live: false, es: null, retry: 0, timer: 0, loadTimer: 0, loadRetry: 0, readSeq: 0, loadedAt: 0 });
  // An engine without T-Attention (501 ATTENTION_REMOTE_UNSUPPORTED from the proxy) is not an error: it is left out without a word.
  const isUnsupported = error => Boolean(error && (error.status === 501 || (error.data && error.data.error === 'ATTENTION_REMOTE_UNSUPPORTED')));
  const capabilitiesOf = key => { const found = (ui.get().sources || []).find(source => source && source.key === key); return JSON.stringify((found && found.capabilities) || null); };

  async function load(entry) {
    const seq = ++entry.readSeq;
    entry.loadedAt = Date.now();
    clearTimeout(entry.loadTimer);
    entry.loadTimer = 0;
    if (!entry.loaded) { entry.status = 'loading'; patch(); }
    try {
      const data = await api('GET', `${entry.base}${entry.query}`);
      if (seq !== entry.readSeq || !alive(entry)) return;
      const items = (Array.isArray(data && data.items) ? data.items : []).filter(item => item && item.id != null).map(item => tagItem(item, entry.key));
      if (entry.local) {
        const mode = data && data.main && (data.main.mode === 'main' || data.main.mode === 'through') ? data.main.mode : null;
        if (mode !== mainMode) { mainMode = mode; Promise.resolve().then(() => sync(true)); }
        mainInstance = (mode && data.main.instance_id) || null;
        entry.mainOffline = null;
      }
      Object.assign(entry, { loaded: true, status: 'ready', error: null, loadRetry: 0, host: data && typeof data.host === 'string' ? data.host : null, instance: data && typeof data.instance_id === 'string' ? data.instance_id : null });
      if (entry.local) {
        // The read copies of this machine (an older server has none): their items replace the copies the page had, and the engines they cover are not
        // read live (sync below drops their entries).
        const copies = data && data.copies && typeof data.copies === 'object' ? data.copies : null;
        const before = new Set(copyEngines.keys());
        owners = copies && Array.isArray(copies.owners) ? copies.owners.filter(owner => owner && owner.instance_id) : [];
        copiesKnown = true;
        copyEngines = copyEnginesOf(ui.get().sources);
        const copied = copies && Array.isArray(copies.items) ? copies.items.filter(item => item && item.id != null && item.owner).map(tagCopy) : [];
        const known = new Set(owners.map(owner => owner.engine || `copy:${owner.instance_id}`));
        parked = copied.filter(item => !copyEngines.has(engineOf(item)) && known.has(engineOf(item)));
        patch({ items: [...(current().items || []).filter(item => engineOf(item) !== entry.key && !before.has(engineOf(item)) && !copyEngines.has(engineOf(item))), ...items, ...copied] });
        sync(true);
        return;
      }
      patch({ items: [...(current().items || []).filter(item => engineOf(item) !== entry.key), ...items] });
    } catch (error) {
      if (seq !== entry.readSeq || !alive(entry)) return;
      if (entry.local && !copiesKnown) { copiesKnown = true; sync(true); } // no copies to wait for: the other engines are read live
      if (!entry.local && isUnsupported(error)) { unsupported.set(entry.key, capabilitiesOf(entry.key)); drop(entry); patch(); return; }
      entry.error = error.message;
      if (entry.local && error.data && error.data.error === 'ATTENTION_MAIN_OFFLINE') {
        // The tasks are on the main engine and it cannot be reached: no list, the line says so, and the changes that wait are shown.
        entry.mainOffline = { message: String(error.data.message || ''), name: (error.data.main && error.data.main.name) || '', pending: Array.isArray(error.data.pending) ? error.data.pending : [] };
        entry.status = 'error';
        entry.loaded = false;
        mainInstance = (error.data.main && error.data.main.instance_id) || mainInstance;
        if (mainMode !== 'through') { mainMode = 'through'; Promise.resolve().then(() => sync(true)); }
        parked = [];
        patch({ items: (current().items || []).filter(item => engineOf(item) !== entry.key && !copyEngines.has(engineOf(item))) }); // no list of this machine, no copies in it either
        return;
      }
      if (entry.local) entry.mainOffline = null;
      if (!entry.loaded) entry.status = 'error';
      patch();
      // Another engine's list is read again later, each time later (as its stream reconnects); this machine's waits for its stream or Try again, as before.
      if (!entry.local) scheduleLoad(entry);
    }
  }
  function scheduleLoad(entry) {
    if (entry.loadTimer || !alive(entry)) return;
    const wait = RETRY_MS[Math.min(entry.loadRetry, RETRY_MS.length - 1)];
    entry.loadRetry += 1;
    entry.loadTimer = setTimeout(() => { entry.loadTimer = 0; if (alive(entry)) void load(entry); }, wait);
  }

  // The actions of the toast of a reminder that came due: Open (the panel on that task), Later (the menu of times, under the toast) and Done.
  function dueActions(item, copy) {
    const key = keyOf(item);
    const actions = [{ label: 'Open', run: () => ui.actions.openAttention({ item: key }) }];
    if (!copy && engineHas(ui.get().sources, engineOf(item), SNOOZE_CAPABILITY) !== false) {
      actions.push({ label: 'Later', run: () => ui.actions.attentionLater(key, { x: Math.round(window.innerWidth / 2), y: 72, align: 'center' }) });
    }
    if (!readOnlyOf(item)) actions.push({ label: 'Done', run: () => { void ui.actions.attentionMarkDone(key); } });
    return actions;
  }

  // The event notice of the shell; where the shell is not there (a test, an older page) a plain notice carries the same words.
  function notifyEvent(event) {
    if (typeof ui.notifyEvent === 'function') return ui.notifyEvent(event);
    return ui.notify(event.message ? `${event.title} \u2014 ${event.message}` : event.title, event.type || 'info', event.actions ? { actions: event.actions, ms: event.ms } : {});
  }

  function remind(change, entry) {
    const note = reminderFor(change);
    // A copy change that is history when it arrives (made more than a minute before: a device back online) is shown without a reminder.
    if (!note || isOwn(change) || change.quiet === true) return;
    // With more than one engine every item names its engine, this machine's too, so a reminder reads the same on every engine's page: "<Status>:
    // <title> (K01) — <reason>".
    const engines = entries.size + copyEngines.size;
    // It is an EVENT notice (a banner on a phone, a card on a computer; "In-app notices" in docs/design/toast.md): "<Status> · <title>" with the reason as its
    // text, and a tap opens the task in the T-Attention panel.
    const head = `${t(note.label)} · ${itemWords(change.item, note.title, t)}${engines > 1 ? ` (${keep(engineName(engineOf(change.item)) || nameOf(entry))})` : ''}`;
    if (showsNotice(change) && !isShownChatRequest(change.item, ui.get(), pageVisible())) {
      const actions = note.due ? dueActions(change.item, change.copy === true) : [];
      const key = keyOf(change.item);
      notifyEvent({
        title: head, message: keep(note.reason), type: note.status === 'failed' ? 'error' : 'info', kind: 'attention', time: Date.now(),
        open: () => ui.actions.openAttention({ item: key }), ...(actions.length ? { actions, ms: DUE_NOTICE_MS } : null),
        ...(note.status === 'waiting_user' ? { key: NEEDS_NOTICE + key } : null),
      });
    }
    if (prefs().sound) playSound();
  }

  const pageVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
  // A "needs you" notice lasts only as long as what it says: looked at again whenever the list, the shown session or the page's visibility changes.
  function sweepNotices() {
    const state = ui.get();
    if (typeof ui.dismissNotices !== 'function' || !(state.notices || []).some(notice => notice.key && notice.key.startsWith(NEEDS_NOTICE))) return;
    ui.dismissNotices(key => needsNoticeOver(key, state, pageVisible()));
  }
  const stopSweep = typeof ui.subscribe === 'function' ? ui.subscribe(sweepNotices) : null;

  // ── Updates: the messages of agent sessions ("The page" in docs/design/attention-updates.md) ──
  // This machine's route answers for the main engine too. Read once at the start (the count of the toggle, and whether there is a route at all), then
  // while the view is shown; a change tells the unread count at once.
  let updatesShown = false;
  let updatesSeq = 0;
  const updatesOf = () => current().updates || emptyUpdates();
  const setUpdates = change => patch({ updates: change(updatesOf()) });
  async function loadUpdates() {
    const seq = ++updatesSeq;
    if (updatesOf().status === 'idle') setUpdates(state => ({ ...state, status: 'loading' }));
    try {
      const answer = await api('GET', `${BASE}/updates?limit=${UPDATES_PAGE}`);
      if (seq !== updatesSeq || stopped) return;
      // An answer that is not a list is no such route.
      setUpdates(state => (answer && Array.isArray(answer.updates) ? takeNewest(state, answer) : takeFailure(state, { status: 404 })));
    } catch (error) {
      if (seq === updatesSeq && !stopped) setUpdates(state => takeFailure(state, error));
    }
  }
  ui.actions.attentionUpdatesLoad = loadUpdates;
  ui.actions.attentionUpdatesWatch = shown => { updatesShown = Boolean(shown); if (updatesShown) void loadUpdates(); };
  ui.actions.attentionUpdatesOlder = async () => {
    const last = updatesOf().items.at(-1);
    if (!last) return;
    try {
      const answer = await api('GET', `${BASE}/updates?limit=${UPDATES_PAGE}&before=${last.id}`);
      setUpdates(state => takeOlder(state, answer));
    } catch (error) { setUpdates(state => takeFailure(state, error)); }
  };
  // `what`: a list of ids, or 'all'.
  ui.actions.attentionUpdatesRead = async what => {
    updatesSeq += 1; // a read on its way does not bring the old marks back
    setUpdates(state => markRead(state, what));
    try {
      const answer = await api('POST', `${BASE}/updates/read`, what === 'all' ? { all: true } : { ids: what });
      if (answer && Number.isFinite(answer.unread)) setUpdates(state => ({ ...state, unread: answer.unread }));
    } catch (error) {
      ui.notify(`${t('Could not mark the updates as read')}: ${(error && error.data && typeof error.data.message === 'string' && t(error.data.message)) || (error && error.message) || ''}`, 'error');
      void loadUpdates();
    }
  };

  function onChange(entry, message) {
    if (!alive(entry)) return;
    let change;
    try { change = JSON.parse(message.data); } catch { return; }
    // An owner went offline or came back (this machine's stream with copies): the list says so, read again.
    if (change && change.kind === 'owners') { if (entry.local) void load(entry); return; }
    // The list of assignees changed (this machine's own stream): the column reads it again (attention-assignees-feed.mjs).
    if (change && change.kind === 'assignees') { if (entry.local) patch({ assigneesRev: (current().assigneesRev || 0) + 1 }); return; }
    // The steward changed (its settings or its session): the tile and the pane read it again (attention-steward-feed.mjs).
    if (change && change.kind === 'steward') { if (entry.local) patch({ stewardRev: (current().stewardRev || 0) + 1 }); return; }
    if (change && change.kind === 'updates') {
      if (!entry.local) return;
      if (Number.isFinite(change.unread)) setUpdates(state => ({ ...state, supported: true, unread: change.unread }));
      if (updatesShown && current().open) void loadUpdates();
      return;
    }
    if (!change || !change.item || change.item.id == null) return;
    const tag = item => (change.copy && item.owner ? tagCopy(item) : tagItem(item, entry.key));
    change = { ...change, item: tag(change.item), ...(change.previous ? { previous: tag(change.previous) } : {}) };
    if (change.copy && parked.some(item => engineOf(item) === engineOf(change.item))) { parked = applyChange(parked, change); return; }
    if (change.copy && !entries.has(engineOf(change.item)) && !copyEngines.has(engineOf(change.item))) {
      // An owner this page does not know yet (just linked): read the list, which names it.
      if (!owners.some(owner => owner.instance_id === change.item.owner)) void load(entry);
      return;
    }
    // A change queued here while its owner was offline that the owner had changed meanwhile: the owner's change stays, the page says so.
    if (Array.isArray(change.dropped_now) && change.dropped_now.length) notifyEvent({ title: t(`Not sent to ${keep(engineName(engineOf(change.item)))}`), message: `${keep(change.item.title)} — ${t('it was changed there in the meantime')}`, type: 'warning', kind: 'device', open: () => ui.actions.openAttention({ item: keyOf(change.item) }) });
    // An update sent without `previous` is compared with the copy the page had (so a change of the order alone is never a reminder).
    const known = change.kind === 'updated' && !change.previous ? (current().items || []).find(item => keyOf(item) === keyOf(change.item)) : null;
    // A line added to a task's history (a note) leaves its `updated_at` alone: `thread_rev` tells an open thread to read the history again.
    if (change.activity != null) change = { ...change, item: { ...change.item, thread_rev: change.activity } };
    patch({ items: applyChange(current().items || [], change) });
    if (ui.onAttentionChange) ui.onAttentionChange(change.item); // an answer kept for a task outside the list is stale now
    remind(known ? { ...change, previous: known } : change, entry);
  }

  function connect(entry) {
    clearTimeout(entry.timer);
    entry.timer = 0;
    if (!ES || entry.es || !alive(entry)) return;
    let es;
    const tab = entry.base === BASE && isTopPage();
    const query = [...(tab ? ['tab=1'] : []), ...(entry.local ? ['copies=1'] : [])].join('&');
    try { es = new ES(`${entry.base}/stream${query ? `?${query}` : ''}`); } catch { schedule(entry); return; }
    entry.es = es;
    es.addEventListener('change', message => onChange(entry, message));
    if (tab) {
      es.addEventListener('hello', message => {
        if (entry.es !== es) return;
        let data = null;
        try { data = JSON.parse(message.data); } catch { /* a broken message: no id */ }
        pageStream = data && typeof data.stream === 'string' ? data.stream : null;
        if (document.visibilityState === 'visible') reportSeen();
      });
      // The desktop window: a terminal (Open session) or a task's details (a click on a task).
      const on = (name, run) => es.addEventListener(name, message => {
        let data = null;
        try { data = JSON.parse(message.data); } catch { return; }
        if (entry.es === es && data) void Promise.resolve().then(() => run(data)).catch(() => {});
      });
      on('open-terminal', data => ui.actions.openTerminalLink({ sourceKey: String(data.engine || ''), taskId: Number(data.task_id), terminalId: String(data.terminal_id || '') }));
      on('open-item', data => ui.actions.openAttention({ item: String(data.key) }));
    }
    // Every (re)connection reads the list again: changes made while it was away are not replayed.
    es.addEventListener('open', () => {
      if (entry.es !== es) return;
      entry.retry = 0;
      entry.live = true;
      patch();
      if (Date.now() - entry.loadedAt > 1500) { void load(entry); if (entry.local) { void loadUpdates(); patch({ assigneesRev: (current().assigneesRev || 0) + 1, stewardRev: (current().stewardRev || 0) + 1 }); } }
    });
    es.addEventListener('error', () => {
      if (entry.es !== es) return;
      entry.live = false;
      patch();
      // A connection the browser gave up on (an HTTP error, a closed stream) is opened again here, later each time; else the browser retries itself.
      if (es.readyState === 2) { es.close(); entry.es = null; schedule(entry); }
    });
  }
  function schedule(entry) {
    if (!alive(entry) || entry.timer) return;
    const wait = RETRY_MS[Math.min(entry.retry, RETRY_MS.length - 1)];
    entry.retry += 1;
    entry.timer = setTimeout(() => { entry.timer = 0; connect(entry); }, wait);
  }
  // An engine that left the list (unlinked, hidden, offline, or without T-Attention): its stream and timers end and its items go.
  function drop(entry) {
    clearTimeout(entry.timer);
    clearTimeout(entry.loadTimer);
    entry.timer = entry.loadTimer = 0;
    if (entry.es) { entry.es.close(); entry.es = null; }
    entry.readSeq += 1;
    if (entries.get(entry.key) === entry) { const next = new Map(entries); next.delete(entry.key); entries = next; }
  }
  const start = entry => {
    void load(entry);
    connect(entry);
  };

  // The engines follow h5.js: a service linked or removed, hidden or shown in the task list, offline or back, or one whose capabilities were read.
  // `force`: the copies changed (which engines they cover).
  function sync(force = false) {
    if (stopped) return;
    const sources = ui.get().sources;
    if (!force && sources === sourcesSeen && entries.size) return;
    const sourcesChanged = sources !== sourcesSeen;
    sourcesSeen = sources;
    for (const [key, capabilities] of [...unsupported]) if (capabilitiesOf(key) !== capabilities) unsupported.delete(key); // upgraded: tried again
    // The engines this machine keeps copies of are not read live; until its first list answered, no other engine is (it may cover them).
    const covered = coveredBy();
    const nextCopies = copyEnginesOf(sources);
    const copiesChanged = JSON.stringify([...nextCopies.values()]) !== JSON.stringify([...copyEngines.values()]);
    // A copy engine shown again (its device shown in the task list again): its items come with this machine's next list.
    const before = new Set(copyEngines.keys());
    const gained = copiesKnown && [...nextCopies.keys()].some(key => !before.has(key));
    copyEngines = nextCopies;
    const listed = attentionEngines(sources);
    let wanted = listed.filter(info => !unsupported.has(info.key) && (info.key === 'local' || !(mainMode && engineHas(sources, info.key, MAIN_CAPABILITY) === true)) && (info.key === 'local' || (copiesKnown && !covered.has(info.key) && !(info.instanceId && covered.has(`id:${info.instanceId}`)))));
    // This machine's list is read also while it is hidden in the task list, for the copies it carries; its own items are then not shown (hidden).
    localHidden = !listed.some(info => info.key === 'local');
    if (localHidden) wanted = [{ key: 'local', local: true, label: 'This machine', name: ((sources || []).find(source => source && source.key === 'local') || {}).name || '' }, ...wanted];
    const keys = new Set(wanted.map(info => info.key));
    let changed = false;
    for (const entry of [...entries.values()]) if (!keys.has(entry.key)) { drop(entry); changed = true; }
    const next = new Map();
    const added = [];
    for (const info of wanted) {
      const kept = entries.get(info.key);
      if (kept) {
        if (kept.label !== info.label || kept.name !== info.name || kept.instanceId !== info.instanceId) changed = true;
        next.set(info.key, Object.assign(kept, info));
      } else { const entry = make(info); next.set(info.key, entry); added.push(entry); }
    }
    if ([...next.keys()].join('\n') !== [...entries.keys()].join('\n')) changed = true;
    entries = next;
    if (changed || added.length || copiesChanged || (force && !sourcesChanged)) patch();
    for (const entry of added) start(entry);
    if (gained) {
      // Copies parked by the last list: shown now; an engine shown again after it was hidden: read again (its copies may have changed meanwhile).
      const back = parked.filter(item => copyEngines.has(engineOf(item)));
      const fromList = new Set(back.map(item => engineOf(item)));
      parked = parked.filter(item => !copyEngines.has(engineOf(item)));
      if (back.length) patch({ items: [...(current().items || []).filter(item => !fromList.has(engineOf(item))), ...back] });
      if ([...nextCopies.keys()].some(key => !before.has(key) && !fromList.has(key)) && entries.get('local')) void load(entries.get('local'));
    }
  }

  // In the Android app a page hidden for a minute closes its streams: each one is a radio wake-up at every heartbeat (25 s) all day, and the app's own
  // connection brings notices and calls while it is in the background ("The page in the background" in docs/design/android-app.md). A browser keeps
  // them: a hidden tab still plays the sound of a reminder. Shown again, the handler below reads the lists and connects at once.
  let hiddenTimer = 0;
  function sleepStreams() {
    hiddenTimer = 0;
    if (stopped || document.visibilityState === 'visible') return;
    for (const entry of entries.values()) {
      clearTimeout(entry.timer);
      entry.timer = 0;
      if (entry.es) { entry.es.close(); entry.es = null; }
      entry.live = false;
    }
    patch();
  }
  // The page shown again: read the lists (the phone may have slept) and connect at once where the stream is gone.
  document.addEventListener('visibilitychange', () => {
    clearTimeout(hiddenTimer);
    hiddenTimer = 0;
    sweepNotices();
    if (document.visibilityState !== 'visible') {
      if (androidApp) hiddenTimer = setTimeout(sleepStreams, hiddenCloseMs);
      return;
    }
    reportSeen();
    void loadUpdates();
    for (const entry of entries.values()) {
      void load(entry);
      if (!entry.es) { entry.retry = 0; connect(entry); }
    }
  });
  // Browsers start audio suspended until a gesture: the first tap of the page wakes the context (only when sound is on).
  const wake = () => { if (prefs().sound) { const ctx = context(); if (ctx && ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {}); } };
  document.addEventListener('pointerdown', wake, { once: true, capture: true });

  // ── Actions of the panel ──
  // Every action names its item by its key ('local:5', 'remote:7:5'; a bare id is an item of this machine) and goes to that item's own engine.
  const target = ref => {
    const parsed = parseKey(ref);
    if (!parsed) throw new Error('Unknown task');
    return { ...parsed, key: itemKey(parsed.engine, parsed.id), url: `${baseOf(parsed.engine)}/${encodeURIComponent(parsed.id)}` };
  };
  const blur = () => { const el = document.activeElement; if (el && el !== document.body && typeof el.blur === 'function') el.blur(); };
  const loadAll = ({ notReady = false } = {}) => Promise.all([...entries.values()].filter(entry => !notReady || entry.status !== 'ready').map(entry => load(entry)));
  // Where the focus goes when the panel of a wide screen closes is panels.mjs's one rule for every panel.
  // `view`: the view to open on ('updates': ?openAttention=updates). `item`: the task to show, on the desk in its row and in the other views in its edit
  // view; with `edit` in its edit view on the desk too.
  ui.actions.openAttention = ({ item = null, view = null, edit = false } = {}) => {
    const state = ui.get();
    if (view) writeShared(VIEW_KEY, view);
    blur();
    // A wide screen shows one of them at a time: the file viewer and the file tree make way.
    if (state.wide) {
      if (state.design && state.design.open && ui.actions.closeDesign) ui.actions.closeDesign();
      if (state.files && state.files.open && ui.actions.closeFiles) ui.actions.closeFiles();
    }
    patch({ open: true, focus: item, focusEdit: edit });
    void loadAll({ notReady: true });
  };
  ui.actions.closeAttention = () => patch({ open: false, focus: null });
  ui.actions.toggleAttention = () => {
    const state = ui.get();
    if (state.wide && state.attention && state.attention.open) ui.actions.closeAttention();
    else ui.actions.openAttention();
  };
  ui.actions.attentionReload = () => loadAll();
  const replace = item => patch({ items: applyChange(current().items || [], { kind: 'updated', item }) });
  // A new task on `engine` (this machine unless another engine of the list is named).
  ui.actions.attentionCreate = async (body, engine = 'local') => {
    const raw = await api('POST', baseOf(engine), body);
    const item = tagItem(raw, engine);
    markOwn(keyOf(item));
    if (item && item.id != null) patch({ items: applyChange(current().items || [], { kind: 'created', item }) });
    return item;
  };
  // The answer for the item of a copy: the copy itself while its owner is offline (with `pending`), else the owner's item, which keeps the copy's
  // marks until the copy arrives.
  const asShown = (raw, engine, key) => {
    const before = (current().items || []).find(item => keyOf(item) === key);
    const item = raw && raw.copy && raw.owner ? tagCopy(raw) : tagItem(raw, engine);
    return before && before.copy && item && !item.copy ? { ...item, copy: true, owner: before.owner, owner_name: before.owner_name, owner_engine: before.owner_engine, pending: [], dropped: before.dropped || [] } : item;
  };
  ui.actions.attentionUpdate = async (ref, body) => {
    const { engine, key, url } = target(ref);
    markOwn(key);
    const item = asShown(await api('PATCH', url, body), engine, key);
    markOwn(key);
    if (item && item.id != null) replace(item);
    return item;
  };
  // The note of a change that was not sent (it was dropped): read, so it goes.
  ui.actions.attentionDismiss = id => api('DELETE', `${BASE}/copies/queue/${encodeURIComponent(id)}`);
  // Move a task (POST <engine>/:id/move, body { before | after | position, status?, reason? }, ids of the same engine): the answer's `item` and `items`
  // (every task whose order changed) replace the page's copies. An engine without /move (404 / 405) is put in `noMove`, and the panel stops offering
  // the drag for its rows.
  ui.actions.attentionMove = async (ref, body) => {
    const { engine, key, url } = target(ref);
    markOwn(key);
    let data;
    try { data = await api('POST', `${url}/move`, body); }
    catch (error) {
      if ((error.status === 404 && !(error.data && error.data.error === 'NOT_FOUND')) || error.status === 405) {
        const noMove = Array.isArray(current().noMove) ? current().noMove : [];
        if (!noMove.includes(engine)) patch({ noMove: [...noMove, engine] });
      }
      throw error;
    }
    let items = current().items || [];
    for (const raw of [...(Array.isArray(data && data.items) ? data.items : []), ...(data && data.item ? [data.item] : [])]) {
      const item = tagItem(raw, engine);
      if (item && item.id != null) { markOwn(keyOf(item)); items = applyChange(items, { kind: 'updated', item }); }
    }
    patch({ items });
    return data;
  };
  // The panel's own copy of the list while a request is on its way (a move or a row button shown at once), and putting it back when it failed.
  ui.actions.attentionShow = items => patch({ items });

  // ---- Done with Undo, Later, Reject ("Later and Undo" in docs/design/page-attention.md) ----
  const itemOf = key => (current().items || []).find(item => keyOf(item) === key) || null;
  const failure = (what, error) => ui.notify(`${t(what)}: ${(error && error.data && typeof error.data.message === 'string' && t(error.data.message)) || (error && error.message) || ''}`, 'error');
  // One request that puts an item back (`call` sends it and returns the engine's answer); the answer replaces the item, and a refusal says why.
  async function putBack(key, call, what) {
    const { engine } = target(key);
    markOwn(key);
    try {
      const item = asShown(await call(target(key).url), engine, key);
      markOwn(key);
      if (item && item.id != null) replace(item);
    } catch (error) { failure(what, error); }
  }
  // A task was just marked done (`before`: the item as it was, `after`: the engine's answer): the notice "Marked done: <title>" (or, for a recurring
  // task that still waited for its time, "Skipped <time> · next <time>") with Undo, which puts it back as it was with one request.
  ui.actions.attentionAnnounceDone = (before, after) => {
    const plan = donePlan(before, after, { sources: ui.get().sources });
    if (!plan) return;
    const key = keyOf(before);
    const undo = plan.undo ? { label: 'Undo', run: () => { void putBack(key, url => api(plan.undo.via === 'restore' ? 'POST' : 'PATCH', plan.undo.via === 'restore' ? `${url}/restore` : url, plan.undo.body), 'Could not undo'); } } : null;
    ui.notify(t(doneText(plan, new Date(), t)), 'info', undo ? { action: undo } : undefined);
  };
  // Done from outside the panel (the toast of a due reminder): the request, then the same notice.
  ui.actions.attentionMarkDone = async ref => {
    const before = itemOf(ref);
    if (!before) return;
    try { ui.actions.attentionAnnounceDone(before, await ui.actions.attentionUpdate(keyOf(before), { status: 'done' })); }
    catch (error) { failure('Could not update the task', error); }
  };
  // Later: the menu of times (AttentionLater.jsx) at a place of the screen: { x, y, align }.
  let laterNonce = 0;
  ui.actions.attentionLater = (ref, anchor = {}) => ui.set({ attentionLater: { key: ref, x: Number(anchor.x) || 0, y: Number(anchor.y) || 0, align: anchor.align === 'center' ? 'center' : 'right', nonce: ++laterNonce } });
  ui.actions.closeAttentionLater = () => ui.set({ attentionLater: null });
  // A due reminder is reminded again at `at` (a Date): POST <engine>/:id/snooze { until }, then "Moved to <time>" with Undo (until: null, `from` the
  // time this one set, so an Undo after the time came, or a second Undo, changes nothing).
  ui.actions.attentionLaterTo = async (ref, at) => {
    const { engine, key, url } = target(ref);
    markOwn(key);
    try {
      const item = asShown(await api('POST', `${url}/snooze`, { until: at.toISOString() }), engine, key);
      markOwn(key);
      if (item && item.id != null) replace(item);
      const from = item && item.snoozed_until ? item.snoozed_until : at.toISOString();
      ui.notify(t(`Moved to ${whenText(at, new Date(), t)}`), 'info', {
        action: { label: 'Undo', run: () => { void putBack(ref, base => api('POST', `${base}/snooze`, { until: null, from }), 'Could not undo'); } },
      });
    } catch (error) { failure('Could not move the reminder', error); }
  };
  // Reject in one tap: back to Working with the note "Rejected" at once; the notice offers "Add a reason" (`addReason`, the page's reason dialog) and
  // Undo (back in Review). `before`: the item as it was.
  ui.actions.attentionAnnounceReject = (before, addReason) => {
    const key = keyOf(before);
    ui.notify(t(`Rejected: ${keep(before.title)}`), 'info', {
      actions: [
        ...(typeof addReason === 'function' ? [{ label: 'Add a reason', run: () => addReason(key) }] : []),
        { label: 'Undo', run: () => { void putBack(key, url => api('PATCH', url, rejectUndo(before)), 'Could not undo'); } },
      ],
    });
  };
  // `children` ('lift' | 'delete', capability attention:delete-children): what happens to the sub-tasks of a task that has some; shown at once.
  ui.actions.attentionDelete = async (ref, { children = null } = {}) => {
    const { engine, id, key, url } = target(ref);
    markOwn(key);
    await api('DELETE', children ? `${url}?children=${children}` : url);
    const list = current().items || [];
    const gone = new Set([key]);
    if (children === 'delete') for (const sub of descendantsOf(list, key)) gone.add(sub);
    const was = list.find(item => keyOf(item) === key);
    const lifted = item => (children === 'lift' && engineOf(item) === engine && item.parent_id != null && String(item.parent_id) === String(id) ? { ...item, parent_id: was && was.parent_id != null ? was.parent_id : null } : item);
    patch({ items: list.filter(item => !gone.has(keyOf(item))).map(lifted) });
  };
  // Delete with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md): POST <engine>/:id/undoable-delete removes the task at once and the
  // engine keeps it for Undo; POST <engine>/:id/undo-delete puts it back as it was (the answer's item takes its place in the list). A refusal
  // (409 DELETE_UNDO_UNSUPPORTED: sub-tasks, a script, an owner that is offline, an older engine) is thrown with nothing deleted.
  ui.actions.attentionDeleteUndoable = async ref => {
    const { key, url } = target(ref);
    markOwn(key);
    const answer = await api('POST', `${url}/undoable-delete`);
    patch({ items: (current().items || []).filter(item => keyOf(item) !== key) });
    return answer;
  };
  ui.actions.attentionUndoDelete = async ref => {
    const { engine, key, url } = target(ref);
    markOwn(key);
    const answer = await api('POST', `${url}/undo-delete`);
    const item = answer && answer.item ? asShown(answer.item, engine, key) : null;
    markOwn(key);
    if (item && item.id != null) patch({ items: applyChange(current().items || [], { kind: 'created', item }) });
    return item;
  };
  ui.actions.attentionDetail = ref => api('GET', target(ref).url);
  // The engine entry of an item's engine (its tag, and whether its items are copies as of a time).
  ui.actions.attentionEngine = key => copyEngines.get(key) || null;
  // A new AI summary (the engine writes it into context.summary later and sends a change event; session only).
  ui.actions.attentionSummarize = ref => api('POST', `${target(ref).url}/summarize`, {});
  // Settings (AttentionSettings.jsx): the sound.
  ui.actions.attentionPrefs = () => prefs();
  ui.actions.attentionSetSound = on => { write(SOUND_KEY, on ? null : '0'); if (on) playSound(); };

  // A wide screen shows one of them at a time: a file viewer or file tree that opens while this panel is open takes its place.
  const others = s => Boolean((s.design && s.design.open) || (s.files && s.files.open));
  let otherOpen = others(ui.get());
  ui.subscribe(() => {
    const s = ui.get();
    const now = others(s);
    if (now && !otherOpen && s.wide && s.attention && s.attention.open) ui.actions.closeAttention();
    otherOpen = now;
    if (s.sources !== sourcesSeen) sync();
  });

  sync();
  void loadUpdates();
  return {
    stop() { stopped = true; if (stopSweep) stopSweep(); clearTimeout(hiddenTimer); for (const entry of entries.values()) { clearTimeout(entry.timer); clearTimeout(entry.loadTimer); if (entry.es) entry.es.close(); entry.es = null; } },
    load: () => loadAll(),
  };
}
