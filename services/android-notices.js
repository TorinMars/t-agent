// The notices of the Android app: the notifications it shows on the phone. See "Notifications" in docs/design/android-app.md and "Android app" in
// docs/design/attention-notifiers.md.
//
// The `android` notifier (plugins/notifiers/android) pushes one notice per message it is given; the app keeps a live connection to its engine
// (a long poll, GET /api/android-notices?after=<seq>&wait=<s>, routes/android-notices.js) and turns each notice into a notification. There is no
// FCM: most phones sold in China have no Google services. Per owner, on this machine: at most NOTICES_MAX, none older than NOTICE_MAX_AGE_MS. With a
// store (server.js; createNoticesStore) the notices of mode `message` (never calls and tests) and the phones seen are saved, so they survive a
// restart. A notice pushed while no app is connected is `held` (an internal flag, never in an answer): at most HELD_MAX loud and HELD_MAX quiet ones, a
// newer item notice of the same `key` replaces the older one, and a held notice of a local item is left out once the item no longer has that status.
// A phone seen in the last KNOWN_PHONE_MS is "known"; holds() says notices for it are kept. A notice is relayed to another linked engine only before it is made (services/attention-relay.js relays the delivery, not the notice).
//
// A notice (the contract the app reads, keep it exact; core/Notices.kt parses it):
//   { seq, at, kind: 'item' | 'direct' | 'test', title, text, from, status, key, target, scheduled, mode, level, quiet, ask }
//   seq        a whole number, one higher for every notice of this owner. Without a store the first is 1; with one the numbers of a new server process
//              start at the current time in ms or at the highest saved seq, so an app's saved `after` keeps filtering across restarts
//   at         when it was pushed, ISO 8601
//   title      one line, at most 200 characters
//   text       at most 500 characters, may have line breaks, trimmed
//   from       who sent it (a direct message's `from`, or the linked device), one line of at most 80 characters, or null
//   status     the item status for kind 'item' (waiting_user, review, done, failed ...), else null
//   key        what the notification is kept under for kind 'item' ('local:12'): the same key updates one notification instead of stacking; else null
//   act_key    only for an item relayed from another engine that this one can name: `local:<id>` or `remote:<row>:<id>`, the key the app's buttons
//              act by (routes/android-notices.js); left out otherwise. An older app ignores it.
//   target     what a tap opens: a page path of the engine ('/...') or an absolute http(s) address without a user name or password, or null
//   scheduled  true for a scheduled reminder that came due (the channel "Needs you"), else false
//   mode       'message' (a notification) or 'call' (an alert that rings like an incoming call: the channel "Calls", a call screen); a notice of an older
//              engine has no mode and counts as a message, and an app of a version before calls ignores the field and shows a normal notification.
//              A direct message is always a message.
//   level      'ask' (an item), 'update' or 'urgent' (a direct message), else null
//   quiet      true: no sound and no pop-up; the message is in the updates list (docs/design/attention-updates.md). Only a poll that says it knows
//              quiet notices (`quiet=1`) gets one: an older app would show it with a sound. An older poll's `seq` moves past it, so it never comes later.
//   ask        what an item asks of the person (lib/attention-ask.mjs), else null
//
// The connection: every poll of an app (user agent `T-AgentAndroid/<version>`, the device name in the header `X-T-Agent-Device`) is noted. The notifier
// is ready while a poll is open or one ended less than CONNECTED_GRACE_MS ago (the app asks again at once, so a gap is short).
//
// Events ("Events" in docs/design/android-app.md; the topics are in services/engine-events.js): beside the notices, one event per topic and owner,
// { seq, at, topic, data? }, the latest replacing the earlier one (an event says "this changed", never a history). They take their seq from the same
// counter as the notices, so the app's `after` covers both. Only a poll that says it reads them (`events: true`, the query `events=1`) gets them and
// is woken by them; an older app's poll gets exactly the answer it always got and sleeps through them. A held poll is answered EVENT_GROUP_MS after
// the first event of a burst, so events made close together go out in one answer; a notice still answers at once (with the events made so far).
// An event of the engine (`engineEvent`, a topic that is one per engine) goes to every owner, and an owner seen for the first time later gets the
// latest of them too (a phone that comes back after the engine restarted reads them after its reset).
const { cleanLine, cleanText, cleanLineOrNull, safeTarget } = require('./widget-notices');
const { TOPICS: EVENT_TOPICS } = require('./engine-events');
const { cleanAsk } = require('../lib/attention-ask.mjs');
const { encryptToken, decryptToken } = require('../lib/token-crypto');

const NOTICES_MAX = 200;
const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CONNECTED_GRACE_MS = 2 * 60 * 1000;
// The longest wait of a poll. The app learns its wait per network (55 s up to 300 s, "The adaptive wait" in docs/design/android-app.md); 600 leaves
// room above that. Before v2.234 it was 30, and the app copes with an engine that answers early.
const WAIT_MAX_SECONDS = 600;
const DEVICES_MAX = 20;
const DEVICE_FORGET_MS = 30 * 24 * 60 * 60 * 1000;
// Kept notices (with no app connected) of one kind, loud or quiet: the app shows no more of one answer.
const HELD_MAX = 20;
const KNOWN_PHONE_MS = 7 * 24 * 60 * 60 * 1000;
// A poll comes every minute or so: a phone's saved time is written again only after this long.
const DEVICE_SAVE_MS = 10 * 60 * 1000;
const KINDS = ['item', 'direct', 'test'];
const ACT_KEY = /^(?:local|remote:[1-9]\d{0,14}):[1-9]\d{0,14}$/;
const MODES = ['message', 'call'];
const LEVELS = ['ask', 'update', 'urgent'];
const LIMITS = Object.freeze({ title: 200, text: 500, from: 80, status: 40, key: 64, target: 2000, device: 60, version: 20 });
const AGENT = /T-AgentAndroid\/(\S+)/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
// The most an event's `data` may hold, as JSON (bytes); a held poll with events waits this long after the first event of a burst.
const EVENT_DATA_MAX_BYTES = 4096;
const EVENT_GROUP_MS = 2000;

// The `data` of an event: undefined (none), or a plain object whose JSON is at most EVENT_DATA_MAX_BYTES; throws TypeError otherwise.
function cleanEventData(data) {
  if (data === undefined || data === null) return undefined;
  if (typeof data !== 'object' || Array.isArray(data)) throw new TypeError('The data of an event must be an object');
  let text;
  try { text = JSON.stringify(data); } catch { throw new TypeError('The data of an event must be JSON'); }
  if (Buffer.byteLength(text, 'utf8') > EVENT_DATA_MAX_BYTES) throw new TypeError(`The data of an event is larger than ${EVENT_DATA_MAX_BYTES} bytes`);
  return JSON.parse(text);
}

// A page path of the engine ('/...', not '//host', no backslash, no control character), or an absolute http(s) address (safeTarget), or null.
function cleanTarget(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > LIMITS.target) return null;
  if (text.startsWith('/')) return text.startsWith('//') || text.includes('\\') || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text) ? null : text;
  return safeTarget(text);
}

// A notice as the app gets it; throws TypeError for a kind or a title / text that is missing.
function normalizeNotice(input = {}, { seq, at } = {}) {
  if (!input || typeof input !== 'object') throw new TypeError('A notice must be an object');
  if (!KINDS.includes(input.kind)) throw new TypeError(`A notice kind must be one of ${KINDS.join(', ')}`);
  const title = cleanLine(input.title, LIMITS.title);
  const text = cleanText(input.text, LIMITS.text);
  if (!title && !text) throw new TypeError('A notice needs a title or a text');
  const item = input.kind === 'item';
  return {
    seq,
    at,
    kind: input.kind,
    title: title || cleanLine(text.split('\n')[0], LIMITS.title),
    text,
    from: cleanLineOrNull(input.from, LIMITS.from),
    status: item ? cleanLineOrNull(input.status, LIMITS.status) : null,
    key: item ? cleanLineOrNull(input.key, LIMITS.key) : null,
    target: cleanTarget(input.target),
    scheduled: item && input.scheduled === true,
    mode: input.kind !== 'direct' && input.mode === 'call' ? 'call' : 'message',
    level: LEVELS.includes(input.level) ? input.level : null,
    quiet: input.quiet === true,
    ask: item ? cleanAsk(input.ask) : null,
    ...(item && typeof input.act_key === 'string' && ACT_KEY.test(input.act_key) ? { act_key: input.act_key } : {}),
  };
}

// The device name and the app version of a poll: `agent` is the User-Agent header, `device` the X-T-Agent-Device header. null when the agent is not
// the Android app (a browser or a script may read the notices, but never counts as a connected app).
function appFromHeaders(agent, device) {
  const match = typeof agent === 'string' ? AGENT.exec(agent) : null;
  if (!match) return null;
  const version = VERSION.test(match[1]) ? match[1] : '';
  const name = cleanLine(typeof device === 'string' ? device : '', LIMITS.device) || 'Android phone';
  return { name, version };
}

// The saved state of an owner: { devices: [{ name, version, quiet, lastSeen }], notices: [...] } in system_state, encrypted like the notifier settings.
const stateKey = owner => `android-notices:${owner}`;
function createNoticesStore({ db, sessionSecret }) {
  return {
    owners: () => db.prepare("SELECT key FROM system_state WHERE key LIKE 'android-notices:%'").all().map(row => row.key.slice('android-notices:'.length)),
    load(owner) {
      const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(stateKey(owner));
      return row ? JSON.parse(decryptToken(row.value, sessionSecret)) : null;
    },
    save(owner, value) {
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(stateKey(owner), encryptToken(JSON.stringify(value), sessionSecret));
    },
  };
}

// Calls ring now or not at all, and a test is about the connection of this moment: neither is saved.
const saved = notice => notice.kind !== 'test' && notice.mode === 'message';

// options: now() (ms), max, maxAgeMs, graceMs, timers { setTimeout, clearTimeout }.
// store (createNoticesStore), getItem(id) (the local T-Attention item of a held notice) and mayHold() (false on an engine that does not serve the
// phone app) may also be given later with configure(), before the first use.
function createAndroidNotices({ now = () => Date.now(), max = NOTICES_MAX, maxAgeMs = NOTICE_MAX_AGE_MS, graceMs = CONNECTED_GRACE_MS,
  store: givenStore = null, getItem: givenItem = null, mayHold: givenMayHold = null,
  timers = { setTimeout: (fn, ms) => { const handle = setTimeout(fn, ms); if (handle.unref) handle.unref(); return handle; }, clearTimeout } } = {}) {
  let persist = givenStore;
  let getItem = givenItem;
  let mayHold = givenMayHold;
  const configure = options => { ({ store: persist = persist, getItem = getItem, mayHold = mayHold } = options); };
  const warn = (what, error) => console.warn(`Android notices: ${what}: ${error && error.message}`);
  const owners = new Map(); // owner -> { seq, notices (oldest first), events: Map topic -> event, waiters: Set, devices: Map, groupTimer }
  const engineEvents = new Map(); // topic -> { at, data }: the latest event of each engine topic, for an owner seen later
  const stateOf = owner => {
    const key = String(owner ?? '');
    if (!owners.has(key)) {
      const state = { seq: 0, notices: [], events: new Map(), waiters: new Set(), devices: new Map(), groupTimer: null };
      owners.set(key, state);
      restore(state, key);
      for (const [topic, made] of engineEvents) store(state, topic, made.data, made.at); // the order they were made in
    }
    return owners.get(key);
  };
  // The saved notices and phones of an owner. A restored phone counts as known, not as connected, until it polls again.
  function restore(state, key) {
    if (!persist || !key) return;
    let value = null;
    try { value = persist.load(key); } catch (error) { warn('the saved notices could not be read', error); }
    state.notices = (Array.isArray(value && value.notices) ? value.notices : []).filter(notice => notice && Number.isSafeInteger(notice.seq) && typeof notice.at === 'string');
    for (const device of Array.isArray(value && value.devices) ? value.devices : []) {
      if (!device || typeof device.name !== 'string' || !Number.isFinite(device.lastSeen)) continue;
      state.devices.set(device.name, { name: device.name, version: device.version || '', quiet: device.quiet === true, open: 0, lastSeen: device.lastSeen, savedAt: device.lastSeen, restored: true });
    }
    state.seq = state.notices.reduce((highest, notice) => Math.max(highest, notice.seq), now());
    prune(state);
  }
  // Never breaks a delivery or a poll.
  function save(state, key) {
    if (!persist || !key) return;
    prune(state);
    const devices = [...state.devices.values()].filter(known).map(device => ({ name: device.name, version: device.version, quiet: device.quiet === true, lastSeen: device.lastSeen }));
    try {
      persist.save(key, { devices, notices: state.notices.filter(saved) });
      for (const device of state.devices.values()) device.savedAt = device.lastSeen;
    } catch (error) { warn('the notices could not be saved', error); }
  }
  const prune = state => {
    const oldest = now() - maxAgeMs;
    state.notices = state.notices.filter(notice => Date.parse(notice.at) > oldest);
    const extra = new Set();
    for (const quiet of [false, true]) for (const notice of state.notices.filter(entry => entry.held && entry.quiet === quiet).slice(0, -HELD_MAX)) extra.add(notice);
    if (extra.size) state.notices = state.notices.filter(notice => !extra.has(notice));
    if (state.notices.length > max) state.notices = state.notices.slice(state.notices.length - max);
  };
  const copy = ({ held: _held, ...notice }) => notice;
  // False for a held notice of an item of this engine that is no longer what the notice says (handled, moved on, gone, or the lookup failed).
  // A notice of another engine's item (it has a `from`) is not checked: a poll calls no other engine.
  function wanted(notice) {
    if (!notice.held || notice.kind !== 'item' || notice.from !== null || !getItem) return true;
    const match = /^local:(\d+)$/.exec(notice.key || '');
    if (!match) return true;
    try {
      const item = getItem(Number(match[1]));
      if (!item || item.status !== notice.status) return false;
      return !notice.scheduled || item.schedule_state === 'due';
    } catch (error) {
      warn('an item could not be read', error);
      return false;
    }
  }
  const after = (state, seq, quiet) => state.notices.filter(notice => notice.seq > seq && (quiet || !notice.quiet) && wanted(notice)).map(copy);
  const eventCopy = event => (event.data === undefined ? { seq: event.seq, at: event.at, topic: event.topic } : { seq: event.seq, at: event.at, topic: event.topic, data: JSON.parse(JSON.stringify(event.data)) });
  const eventsAfter = (state, seq) => [...state.events.values()].filter(event => event.seq > seq).sort((a, b) => a.seq - b.seq).map(eventCopy);

  // Adds one notice (normalizeNotice) and returns it with its seq; a poll that waits answers at once.
  function push(owner, input) {
    const state = stateOf(owner);
    const notice = normalizeNotice(input, { seq: state.seq + 1, at: new Date(now()).toISOString() });
    state.seq = notice.seq;
    if (!connected(owner)) notice.held = true;
    // One notification per item: the older notice of the same key is not worth sending any more.
    const replaced = notice.key ? state.notices.filter(entry => entry.key === notice.key) : [];
    if (replaced.length) state.notices = state.notices.filter(entry => entry.key !== notice.key);
    state.notices.push(notice);
    prune(state);
    if (saved(notice) || replaced.some(saved)) save(state, String(owner ?? ''));
    // A poll that is not handed quiet notices sleeps on through one: it moves past it with its next answer.
    for (const waiter of [...state.waiters]) if (waiter.quiet || !notice.quiet) waiter.wake();
    return copy(notice);
  }

  // ---- Events ----
  function store(state, topic, data, at) {
    const event = { seq: state.seq + 1, at, topic };
    if (data !== undefined) event.data = data;
    state.seq = event.seq;
    state.events.set(topic, event);
    return event;
  }
  // The polls that read events are answered EVENT_GROUP_MS after the first event of a burst (one answer for events made close together).
  function wakeForEvents(state) {
    if (state.groupTimer !== null) return;
    state.groupTimer = timers.setTimeout(() => {
      state.groupTimer = null;
      for (const waiter of [...state.waiters]) if (waiter.events) waiter.wake();
    }, EVENT_GROUP_MS);
  }
  const checkTopic = (topic, scope) => {
    if (EVENT_TOPICS[topic] !== scope) throw new TypeError(`An event topic of the ${scope} must be one of ${Object.keys(EVENT_TOPICS).filter(name => EVENT_TOPICS[name] === scope).join(', ')}`);
  };

  // An event of one owner (a topic of the scope `person`): replaces that topic's event; returns it. Throws TypeError for a topic or data that is not valid.
  function event(owner, topic, data) {
    checkTopic(topic, 'person');
    const clean = cleanEventData(data);
    const state = stateOf(owner);
    const made = store(state, topic, clean, new Date(now()).toISOString());
    wakeForEvents(state);
    return eventCopy(made);
  }

  // An event of the engine (a topic of the scope `engine`): made for every owner, and kept for an owner seen later.
  function engineEvent(topic, data) {
    checkTopic(topic, 'engine');
    const clean = cleanEventData(data);
    const at = new Date(now()).toISOString();
    engineEvents.delete(topic); // the latest goes last, so an owner seen later gets them in the order they were made
    engineEvents.set(topic, { at, data: clean });
    for (const state of owners.values()) {
      store(state, topic, clean, at);
      wakeForEvents(state);
    }
    return { at, topic, ...(clean === undefined ? {} : { data: clean }) };
  }

  // The answer to a poll without waiting: { seq, notices } (oldest first), { reset: true, seq } when `after` is ahead of the latest seq (this server
  // restarted since the app saw it: the app starts again from 0), and, without `after` (a first poll), { seq, notices: [] }: the app joins at the present
  // and gets only what comes next. With `events` (a poll that reads them) the answer also has `events` (oldest first; a first poll gets none).
  // Without `quiet` (the poll of an app that does not know quiet notices) the quiet ones are left out; `seq` is the latest all the same.
  function list(owner, afterSeq, { events = false, quiet = true } = {}) {
    const state = stateOf(owner);
    prune(state);
    if (afterSeq === undefined || afterSeq === null) return events ? { seq: state.seq, notices: [], events: [] } : { seq: state.seq, notices: [] };
    if (afterSeq > state.seq) return { reset: true, seq: state.seq };
    const notices = after(state, afterSeq, quiet);
    return events ? { seq: state.seq, notices, events: eventsAfter(state, afterSeq) } : { seq: state.seq, notices };
  }

  // A poll: answers at once when there is something to say (list), else waits up to `waitMs` for the next push (or, with `events`, the next event).
  // Returns { promise, cancel }; cancel() (the request was closed) frees the waiter and the promise resolves with null.
  function wait(owner, afterSeq, waitMs, { events = false, quiet = true } = {}) {
    const state = stateOf(owner);
    const first = list(owner, afterSeq, { events, quiet });
    if (first.reset || first.notices.length || (events && first.events.length) || !(waitMs > 0)) return { promise: Promise.resolve(first), cancel() {} };
    let settle;
    const promise = new Promise(resolve => { settle = resolve; });
    let timer = null;
    let done = false;
    const waiter = {
      events,
      quiet,
      wake() { finish(list(owner, afterSeq, { events, quiet })); },
    };
    function finish(answer) {
      if (done) return;
      done = true;
      state.waiters.delete(waiter);
      if (timer !== null) timers.clearTimeout(timer);
      settle(answer);
    }
    state.waiters.add(waiter);
    timer = timers.setTimeout(() => finish(list(owner, afterSeq, { events, quiet })), Math.min(waitMs, WAIT_MAX_SECONDS * 1000));
    return { promise, cancel() { finish(null); } };
  }

  // ---- The connected apps ----
  // A poll starts: returns end(), to call once when it ends (answered or closed). Without an app (a browser), nothing is noted and end does nothing.
  function begin(owner, app) {
    if (!app) return () => {};
    const state = stateOf(owner);
    for (const [name, device] of state.devices) if (device.open === 0 && now() - device.lastSeen > DEVICE_FORGET_MS) state.devices.delete(name);
    let device = state.devices.get(app.name);
    if (!device) {
      if (state.devices.size >= DEVICES_MAX) return () => {};
      device = { name: app.name, version: app.version, open: 0, lastSeen: now(), savedAt: null };
      state.devices.set(app.name, device);
    }
    const version = app.version || device.version;
    const changed = device.savedAt === null || device.version !== version || device.quiet !== (app.quiet === true);
    device.version = version;
    device.quiet = app.quiet === true;
    device.restored = false;
    device.open += 1;
    device.lastSeen = now();
    const key = String(owner ?? '');
    if (changed || now() - device.savedAt >= DEVICE_SAVE_MS) save(state, key);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      device.open = Math.max(0, device.open - 1);
      device.lastSeen = now();
      if (now() - device.savedAt >= DEVICE_SAVE_MS) save(state, key);
    };
  }
  const isLive = device => device.open > 0 || (!device.restored && now() - device.lastSeen < graceMs);
  const known = device => device.open > 0 || now() - device.lastSeen < KNOWN_PHONE_MS;
  // The states of one owner, or of every owner (also those only saved so far).
  function statesOf(owner) {
    if (owner !== undefined) return [stateOf(owner)];
    if (persist && persist.owners) {
      try { for (const key of persist.owners()) stateOf(key); } catch (error) { warn('the saved notices could not be listed', error); }
    }
    return [...owners.values()];
  }
  const devicesOf = owner => statesOf(owner).flatMap(state => [...state.devices.values()]);
  // owner undefined: any owner (the notifier's ready() has no owner; the server has one person).
  function connected(owner) {
    return devicesOf(owner).some(isLive);
  }
  // True when a connected app's latest poll said it knows quiet notices; with none connected, when a known phone's latest one did.
  function takesQuiet(owner) {
    const all = devicesOf(owner);
    const live = all.filter(isLive);
    return (live.length ? live : all.filter(known)).some(device => device.quiet);
  }
  // True when no app is connected, a phone is known, and this engine may serve the phone app: a notice pushed now is kept for it.
  function holds(owner) {
    if (connected(owner) || !devicesOf(owner).some(known)) return false;
    try { return mayHold ? mayHold() === true : true; } catch (error) { warn('whether this engine serves the phone app is not known', error); return false; }
  }
  // When a known phone was last seen (ms), 0 when none is.
  const seenAt = owner => devicesOf(owner).filter(known).reduce((latest, device) => Math.max(latest, device.lastSeen), 0);
  // [{ name, app_version, connected, last_seen }], connected first, then the latest seen. owner undefined: every owner.
  function devices(owner) {
    return devicesOf(owner)
      .map(device => ({ name: device.name, app_version: device.version || null, connected: isLive(device), last_seen: new Date(device.lastSeen).toISOString() }))
      .sort((a, b) => (a.connected === b.connected ? (a.last_seen < b.last_seen ? 1 : -1) : a.connected ? -1 : 1));
  }

  return {
    push, event, engineEvent, list, wait, begin, connected, takesQuiet, devices, holds, seenAt, configure,
    latestSeq: owner => stateOf(owner).seq,
    size: owner => { const state = stateOf(owner); prune(state); return state.notices.length; },
    waiters: owner => stateOf(owner).waiters.size,
    clear: owner => { const state = stateOf(owner); state.notices = []; save(state, String(owner ?? '')); },
  };
}

let shared = null;
const defaultNotices = () => { if (!shared) shared = createAndroidNotices(); return shared; };

module.exports = {
  createAndroidNotices, createNoticesStore, HELD_MAX, KNOWN_PHONE_MS, DEVICE_SAVE_MS, defaultNotices, normalizeNotice, appFromHeaders, cleanTarget,
  NOTICES_MAX, NOTICE_MAX_AGE_MS, CONNECTED_GRACE_MS, WAIT_MAX_SECONDS, LIMITS, KINDS, MODES, EVENT_DATA_MAX_BYTES, EVENT_GROUP_MS, cleanEventData,
};
