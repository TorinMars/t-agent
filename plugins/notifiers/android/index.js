// T-Attention notifier: a notification in the T-Agent Android app (apps/android). It sends nothing itself: each message becomes one notice in the in-memory
// queue of services/android-notices.js, which the app reads over its live connection (GET /api/android-notices, a long poll) and shows as a notification.
// Ready only while an Android app is connected to this engine (a poll is open, or one ended less than two minutes ago); otherwise it is skipped like any
// notifier that is not set up. A phone that was seen in the last 7 days but is not connected gets its notices kept (outcome `held`, holds()) and shown
// when it comes back; a call for it becomes a kept message. A phone is paired with ONE engine: a delivery decided on another linked engine is relayed to the engine whose app is
// connected (services/attention-relay.js), and the notice is made there. A call (mode "call", the strong alert) is a notice of the mode `call`: the app
// rings like an incoming call and shows a call screen; there is no carrier call. An app older than CALL_MIN_APP cannot ring, so a call for it falls back to
// a message, as every failed call does. See "Android app" in docs/design/attention-notifiers.md.

const STATUS_LABELS = { waiting_user: 'Needs you', review: 'Review', failed: 'Failed', working: 'Working', todo: 'To do', done: 'Done', cancelled: 'Cancelled' };
const DIRECT_TITLE = 'Message from an agent';
const TEST_TITLE = 'Test message';
const TEST_TEXT = 'This is a test from T-Agent. Messages about tasks that need you show up here as notifications; tap one to open it.';
const NOT_READY = 'No Android app is connected';
const NOT_CONNECTED = 'The phone is not connected';
const KEPT_SUMMARY = 'Not connected; notices are kept';
const OLDER_APP = 'the app is older';
const TEST_CALL_TITLE = 'Test call';
const TEST_CALL_TEXT = 'This is a test call from T-Agent. Strong alerts ring like this; open it to see where a tap leads, or dismiss it.';
const NO_RING = 'The Android app needs an update before it can ring';
// The first app version that rings (the T-Agent version of the release that brought calls): an older app shows a call notice as a normal notification.
const CALL_MIN_APP = '2.228.0';

// -1, 0 or 1 for two versions of the form X.Y.Z; an empty or unreadable version is older than everything.
function compareVersions(a, b) {
  const parts = value => (/^\d+\.\d+\.\d+$/.test(value || '') ? value.split('.').map(Number) : null);
  const left = parts(a);
  const right = parts(b);
  if (!left || !right) return left ? 1 : right ? -1 : 0;
  for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  return 0;
}

class AndroidNoticeError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'NotifyError'; this.statusCode = statusCode; }
}

const textOf = value => (typeof value === 'string' ? value.trim() : '');
function contextOf(item) {
  let context = item && item.context;
  if (typeof context === 'string') { try { context = JSON.parse(context); } catch { context = null; } }
  return context && typeof context === 'object' && !Array.isArray(context) ? context : {};
}
const statusLabel = item => STATUS_LABELS[item && item.status] || textOf(item && item.status) || 'Update';

// The most useful line of an item: what it waits for (the pending question or permission), else why it needs the person, else its result, else the status label.
function itemText(item) {
  const context = contextOf(item);
  const pending = context.pending && typeof context.pending === 'object' ? textOf(context.pending.text) : '';
  return pending || textOf(item.attention_reason) || textOf(item.result) || statusLabel(item);
}
// A scheduled reminder that came due: To do, with its schedule due (services/attention.js fireDue).
const isReminder = item => Boolean(item) && item.status === 'todo' && item.schedule_state === 'due';

// options: notices (services/android-notices.js; default the shared queue).
function createAndroidNotifier(options = {}) {
  const lib = () => require('../../../services/android-notices');
  const notices = () => options.notices || lib().defaultNotices();
  const ownerOf = owner => (typeof owner === 'string' ? owner : '');

  const whyNotReady = () => (notices().connected() ? '' : NOT_READY);
  const ready = () => whyNotReady() === '';
  // No app is connected, but a phone is known and notices are kept for it; lastSeen(): when one was last seen (ms).
  const holds = () => notices().holds();
  const lastSeen = () => notices().seenAt();
  // Some connected phone runs an app that can ring.
  const canRing = () => notices().devices().some(device => device.connected && compareVersions(device.app_version, CALL_MIN_APP) >= 0);

  // What a tap opens. An item of this engine: its own link (a page path or an http(s) address), else the page of the task's details
  // (`/?openAttention=local:<id>`, as the desktop window opens it). An item that came from another engine: only an absolute link of its own; a page path
  // of the other engine would be a wrong page here, so it falls back to the home page. The page's public address is never used: the app opens its own
  // address, whichever way the phone reaches the engine.
  function itemTarget(item, relayed) {
    const own = textOf(item && item.link_url);
    if (own) {
      const target = lib().cleanTarget(own);
      if (target && (!relayed || !target.startsWith('/'))) return target;
    }
    if (!relayed && Number.isSafeInteger(item && item.id)) return `/?openAttention=local:${item.id}`;
    return '/';
  }
  function itemNotice(item, origin, ask) {
    const relayed = Boolean(origin && typeof origin === 'object');
    const from = relayed ? textOf(origin.name) || null : null;
    return {
      kind: 'item',
      title: textOf(item.title) || statusLabel(item),
      text: itemText(item),
      from,
      status: textOf(item.status) || null,
      // `key` keeps one notification; a relayed item's is no item of this engine, so the buttons act by `act_key` (the key in this engine's window).
      ...(relayed && textOf(origin.key) ? { act_key: textOf(origin.key) } : {}),
      key: Number.isSafeInteger(item.id) ? (relayed ? `${from || 'linked'}:${item.id}` : `local:${item.id}`) : null,
      target: itemTarget(item, relayed),
      scheduled: isReminder(item),
      level: 'ask',
      ask: ask || null,
    };
  }
  function directNotice(message, link) {
    const text = textOf(message && message.text);
    if (!text) throw new AndroidNoticeError('The message has no text');
    return {
      kind: 'direct', title: textOf(message.title) || DIRECT_TITLE, text, from: textOf(message.from) || null, status: null, key: null, target: lib().cleanTarget(link) || '/',
      level: message.level || null, quiet: message.quiet === true,
    };
  }

  // ---- The contract interface ----
  async function notify({ item, reason, mode, link, origin, message, owner, ask } = {}) {
    const why = whyNotReady();
    const holding = Boolean(why) && holds();
    if (why && !holding) throw new AndroidNoticeError(why, 409);
    // A direct message is never a call. A call for an app that cannot ring is not made here: the caller sends a message instead.
    if (mode === 'call' && reason !== 'direct') {
      if (holding) return { fallback: 'message', error: NOT_CONNECTED };
      if (!canRing()) return { fallback: 'message', error: NO_RING };
      notices().push(ownerOf(owner), { ...itemNotice(item || {}, origin, ask), mode: 'call' });
      return { outcome: 'call_sent' };
    }
    const notice = reason === 'direct' ? directNotice(message, link) : itemNotice(item || {}, origin, ask);
    notices().push(ownerOf(owner), notice);
    // A quiet notice is handed only to an app whose poll says it knows one; the message is in the updates list all the same.
    if (notice.quiet && !notices().takesQuiet()) return { outcome: 'skipped', detail: OLDER_APP };
    return holding ? { outcome: 'held', detail: NOT_CONNECTED } : { outcome: 'sent' };
  }
  // kind 'call': a test call (the page's "Test call"); else the test message.
  async function test(config, { owner, kind } = {}) {
    const why = whyNotReady();
    if (why) return { ok: false, message: why };
    if (kind === 'call') {
      if (!canRing()) return { ok: false, message: NO_RING };
      notices().push(ownerOf(owner), { kind: 'test', title: TEST_CALL_TITLE, text: TEST_CALL_TEXT, from: null, target: '/', mode: 'call' });
      return { ok: true, outcome: 'call_sent', message: 'Test call sent to the Android app' };
    }
    notices().push(ownerOf(owner), { kind: 'test', title: TEST_TITLE, text: TEST_TEXT, from: null, target: '/' });
    return { ok: true, outcome: 'sent', message: 'Test notification sent to the Android app' };
  }
  // The plugin overview's line: ready, or why not.
  function status() {
    const live = notices().devices().filter(device => device.connected);
    if (!live.length) return holds() ? { configured: true, summary: KEPT_SUMMARY } : { configured: false, summary: NOT_READY };
    return { configured: true, summary: live.length === 1 ? `${live[0].name} is connected` : `${live.length} phones are connected` };
  }

  return {
    name: 'android',
    label: 'Android app',
    configFields: [],
    direct: true,
    quiet: true, // takes a quiet update: the app keeps it without a sound
    ready,
    whyNotReady,
    holds,
    lastSeen,
    notify,
    test,
    status,
  };
}

module.exports = createAndroidNotifier();
module.exports.createAndroidNotifier = createAndroidNotifier;
module.exports.itemText = itemText;
module.exports.NOT_READY = NOT_READY;
module.exports.NOT_CONNECTED = NOT_CONNECTED;
module.exports.KEPT_SUMMARY = KEPT_SUMMARY;
module.exports.OLDER_APP = OLDER_APP;
module.exports.NO_RING = NO_RING;
module.exports.CALL_MIN_APP = CALL_MIN_APP;
module.exports.compareVersions = compareVersions;
module.exports.DIRECT_TITLE = DIRECT_TITLE;
