// The notices of the Android app: the notifications it shows on the phone. See "Notifications" in docs/design/android-app.md and "Android app" in
// docs/design/attention-notifiers.md.
//
// The `android` notifier (plugins/notifiers/android) pushes one notice per message it is given; the app keeps a live connection to its engine
// (a long poll, GET /api/android-notices?after=<seq>&wait=<s>, routes/android-notices.js) and turns each notice into a notification. There is no
// FCM: most phones sold in China have no Google services. Kept only in memory, on this machine, per owner: at most NOTICES_MAX, none older than
// NOTICE_MAX_AGE_MS. A notice is relayed to another linked engine only before it is made (services/attention-relay.js relays the delivery, not the notice).
//
// A notice (the contract the app reads, keep it exact; core/Notices.kt parses it):
//   { seq, at, kind: 'item' | 'direct' | 'test', title, text, from, status, key, target, scheduled, mode }
//   seq        a whole number, one higher for every notice of this owner in this server process (the first is 1)
//   at         when it was pushed, ISO 8601
//   title      one line, at most 200 characters
//   text       at most 500 characters, may have line breaks, trimmed
//   from       who sent it (a direct message's `from`, or the linked device), one line of at most 80 characters, or null
//   status     the item status for kind 'item' (waiting_user, review, done, failed ...), else null
//   key        what the notification is kept under for kind 'item' ('local:12'): the same key updates one notification instead of stacking; else null
//   target     what a tap opens: a page path of the engine ('/...') or an absolute http(s) address without a user name or password, or null
//   scheduled  true for a scheduled reminder that came due (the channel "Needs you"), else false
//   mode       'message' (a notification) or 'call' (an alert that rings like an incoming call: the channel "Calls", a call screen); a notice of an older
//              engine has no mode and counts as a message, and an app of a version before calls ignores the field and shows a normal notification.
//              A direct message is always a message.
//
// The connection: every poll of an app (user agent `T-AgentAndroid/<version>`, the device name in the header `X-T-Agent-Device`) is noted. The notifier
// is ready while a poll is open or one ended less than CONNECTED_GRACE_MS ago (the app asks again at once, so a gap is short).
const { cleanLine, cleanText, cleanLineOrNull, safeTarget } = require('./widget-notices');

const NOTICES_MAX = 200;
const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CONNECTED_GRACE_MS = 2 * 60 * 1000;
// The longest wait of a poll. The app learns its wait per network (55 s up to 300 s, "The adaptive wait" in docs/design/android-app.md); 600 leaves
// room above that. Before v2.234 it was 30, and the app copes with an engine that answers early.
const WAIT_MAX_SECONDS = 600;
const DEVICES_MAX = 20;
const DEVICE_FORGET_MS = 30 * 24 * 60 * 60 * 1000;
const KINDS = ['item', 'direct', 'test'];
const MODES = ['message', 'call'];
const LIMITS = Object.freeze({ title: 200, text: 500, from: 80, status: 40, key: 64, target: 2000, device: 60, version: 20 });
const AGENT = /T-AgentAndroid\/(\S+)/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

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

// options: now() (ms), max, maxAgeMs, graceMs, timers { setTimeout, clearTimeout }.
function createAndroidNotices({ now = () => Date.now(), max = NOTICES_MAX, maxAgeMs = NOTICE_MAX_AGE_MS, graceMs = CONNECTED_GRACE_MS,
  timers = { setTimeout: (fn, ms) => { const handle = setTimeout(fn, ms); if (handle.unref) handle.unref(); return handle; }, clearTimeout } } = {}) {
  const owners = new Map(); // owner -> { seq, notices (oldest first), waiters: Set, devices: Map }
  const stateOf = owner => {
    const key = String(owner ?? '');
    if (!owners.has(key)) owners.set(key, { seq: 0, notices: [], waiters: new Set(), devices: new Map() });
    return owners.get(key);
  };
  const prune = state => {
    const oldest = now() - maxAgeMs;
    state.notices = state.notices.filter(notice => Date.parse(notice.at) > oldest);
    if (state.notices.length > max) state.notices = state.notices.slice(state.notices.length - max);
  };
  const copy = notice => ({ ...notice });
  const after = (state, seq) => state.notices.filter(notice => notice.seq > seq).map(copy);

  // Adds one notice (normalizeNotice) and returns it with its seq; a poll that waits answers at once.
  function push(owner, input) {
    const state = stateOf(owner);
    const notice = normalizeNotice(input, { seq: state.seq + 1, at: new Date(now()).toISOString() });
    state.seq = notice.seq;
    state.notices.push(notice);
    prune(state);
    for (const waiter of [...state.waiters]) waiter.wake();
    return copy(notice);
  }

  // The answer to a poll without waiting: { seq, notices } (oldest first), { reset: true, seq } when `after` is ahead of the latest seq (this server
  // restarted since the app saw it: the app starts again from 0), and, without `after` (a first poll), { seq, notices: [] }: the app joins at the present
  // and gets only what comes next.
  function list(owner, afterSeq) {
    const state = stateOf(owner);
    prune(state);
    if (afterSeq === undefined || afterSeq === null) return { seq: state.seq, notices: [] };
    if (afterSeq > state.seq) return { reset: true, seq: state.seq };
    return { seq: state.seq, notices: after(state, afterSeq) };
  }

  // A poll: answers at once when there is something to say (list), else waits up to `waitMs` for the next push. Returns { promise, cancel }; cancel()
  // (the request was closed) frees the waiter and the promise resolves with null.
  function wait(owner, afterSeq, waitMs) {
    const state = stateOf(owner);
    const first = list(owner, afterSeq);
    if (first.reset || first.notices.length || !(waitMs > 0)) return { promise: Promise.resolve(first), cancel() {} };
    let settle;
    const promise = new Promise(resolve => { settle = resolve; });
    let timer = null;
    let done = false;
    const waiter = {
      wake() { finish(list(owner, afterSeq)); },
    };
    function finish(answer) {
      if (done) return;
      done = true;
      state.waiters.delete(waiter);
      if (timer !== null) timers.clearTimeout(timer);
      settle(answer);
    }
    state.waiters.add(waiter);
    timer = timers.setTimeout(() => finish(list(owner, afterSeq)), Math.min(waitMs, WAIT_MAX_SECONDS * 1000));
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
      device = { name: app.name, version: app.version, open: 0, lastSeen: now() };
      state.devices.set(app.name, device);
    }
    device.version = app.version || device.version;
    device.open += 1;
    device.lastSeen = now();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      device.open = Math.max(0, device.open - 1);
      device.lastSeen = now();
    };
  }
  const isLive = device => device.open > 0 || now() - device.lastSeen < graceMs;
  // owner undefined: any owner (the notifier's ready() has no owner; the server has one person).
  function connected(owner) {
    const list = owner === undefined ? [...owners.values()] : [stateOf(owner)];
    return list.some(state => [...state.devices.values()].some(isLive));
  }
  // [{ name, app_version, connected, last_seen }], connected first, then the latest seen. owner undefined: every owner.
  function devices(owner) {
    const states = owner === undefined ? [...owners.values()] : [stateOf(owner)];
    return states.flatMap(state => [...state.devices.values()])
      .map(device => ({ name: device.name, app_version: device.version || null, connected: isLive(device), last_seen: new Date(device.lastSeen).toISOString() }))
      .sort((a, b) => (a.connected === b.connected ? (a.last_seen < b.last_seen ? 1 : -1) : a.connected ? -1 : 1));
  }

  return {
    push, list, wait, begin, connected, devices,
    latestSeq: owner => stateOf(owner).seq,
    size: owner => { const state = stateOf(owner); prune(state); return state.notices.length; },
    waiters: owner => stateOf(owner).waiters.size,
    clear: owner => { const state = stateOf(owner); state.notices = []; },
  };
}

let shared = null;
const defaultNotices = () => { if (!shared) shared = createAndroidNotices(); return shared; };

module.exports = {
  createAndroidNotices, defaultNotices, normalizeNotice, appFromHeaders, cleanTarget,
  NOTICES_MAX, NOTICE_MAX_AGE_MS, CONNECTED_GRACE_MS, WAIT_MAX_SECONDS, LIMITS, KINDS, MODES,
};
