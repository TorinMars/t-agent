// The list of live in-app notices (Notice.jsx; "In-app notices" in docs/design/toast.md). Pure logic, no DOM and no React, so the rules are tested alone
// (test/notices-model.test.js): what a record looks like, how a new one joins the list, what is shown and what is folded, how long each stays and the
// timers that pause and resume, and the words of the time ("now", "3 min ago", a clock time).
//
// Two shapes. An EVENT is something that happened elsewhere (a T-Attention reminder, a draft or change from another device, a link offered by a session):
// icon tile, title, body, time, and `open` (what a tap opens). FEEDBACK is the answer to what the person just did (saved, copied, Undo, an error).

export const EVENT = 'event';
export const FEEDBACK = 'feedback';
export const TYPES = ['info', 'success', 'warning', 'error'];
export const MAX_EVENTS = 30; // older events beyond this are dropped
export const MAX_BEHIND = 2; // the edges of other banners drawn behind the newest on a phone
export const MAX_CARDS = 3; // cards shown at once on a computer; more fold into the stack
export const KEY_MAX = 200; // the longest key of a notice
export const LONG_TEXT = 36; // an info capsule with a longer text is two lines and opens on a tap

// How long a notice stays (ms); `null` stays until it is closed. The mode is the input mode of the page ('touch' = phone layout, else computer).
export const DURATIONS = {
  eventTouch: 5000, eventTouchAction: 8000, eventPointer: 6000, eventPointerAction: 10000,
  feedback: 3000, feedbackWarning: 5000, feedbackAction: 8000,
};
export function durationFor(notice, mode) {
  if (!notice || notice.sticky) return null;
  if (Number(notice.ms) > 0) return Number(notice.ms);
  const action = Array.isArray(notice.actions) && notice.actions.length > 0;
  if (notice.shape === EVENT) return DURATIONS[`event${mode === 'touch' ? 'Touch' : 'Pointer'}${action ? 'Action' : ''}`];
  if (notice.type === 'error') return null;
  if (action) return DURATIONS.feedbackAction;
  return notice.type === 'warning' ? DURATIONS.feedbackWarning : DURATIONS.feedback;
}

// The record of one notice. `options.key` (a string, optional) names the CONDITION the notice describes ("terminal-offline:<instance>|<task>|<terminal>"):
// a new notice with the key of a live one replaces it, and `removeKeys` takes every notice of a key back when the condition has ended. `options.event` ({ title, kind, time, open }) makes it an event; `kind` names its icon: 'attention' (default), 'session',
// 'link', 'device', 'update'. `time` is a time in ms; `open` a function that opens what the notice is about. An action may carry `tone` ('primary' or
// 'danger': the filled button of a computer card, the error-coloured row of a pulled-down phone banner) and `raw` (its label is already translated: the
// caller put a site or a name into it). `options.sticky` (an event with actions): it stays until one of them is chosen; it has no close button and no
// timer, and a tap, a swipe, Escape and "Clear all" leave it.
export function makeNotice(id, message, type, options = {}, now = Date.now()) {
  const text = String(message === undefined || message === null ? '' : message).trim();
  const given = Array.isArray(options.actions) && options.actions.length ? options.actions : [options.action];
  const actions = given.filter(entry => entry && typeof entry.run === 'function' && entry.label).map(entry => {
    const action = { label: String(entry.label), run: entry.run };
    if (entry.tone === 'primary' || entry.tone === 'danger') action.tone = entry.tone;
    if (entry.raw === true) action.raw = true;
    if (entry.id) action.id = String(entry.id);
    if (entry.detail) action.detail = String(entry.detail);
    return action;
  });
  const event = options.event && typeof options.event === 'object' ? options.event : null;
  const title = event ? String(event.title === undefined || event.title === null ? '' : event.title).trim() : '';
  if (!text && !title) return null;
  const record = {
    id, shape: event ? EVENT : FEEDBACK, type: TYPES.includes(type) ? type : 'info', message: text,
    action: actions[0] || null, actions, ms: Number(options.ms) || 0, at: now,
    lead: String(options.lead || ''), detail: String(options.detail || ''), close: Boolean(options.close),
    key: String(options.key || '').slice(0, KEY_MAX),
  };
  if (options.wrap === true) record.wrap = true; // a capsule whose text may take two lines (it ends in a name of the person's)
  if (event) {
    record.title = title;
    record.kind = String(event.kind || 'attention');
    record.time = Number.isFinite(Number(event.time)) && event.time !== null && event.time !== '' ? Number(event.time) : now;
    record.open = typeof event.open === 'function' ? event.open : null;
    if (options.sticky === true && actions.length) record.sticky = true;
    // A list under the text ([{ key, name, note, state, tone }]) and a status line, already translated: the notice that lists the engines of a restart.
    if (Array.isArray(options.rows)) record.rows = options.rows;
    // What each newer version brings ([{ version, note }]), drawn over the rows: the notice of a downloaded update.
    if (Array.isArray(options.notes) && options.notes.length) record.notes = options.notes;
    if (options.status) record.status = String(options.status);
    if (options.sign) record.sign = String(options.sign);
  }
  return record;
}

// The list after `record` joined it (oldest first, newest last).
// - Feedback: one at a time besides an error. A newer feedback takes the place of an older one (so the same text restarts its timer); an error is
//   replaced only by a newer error, and a feedback that is not an error never takes an error away.
// - Events: the same title and text again replaces the earlier one; at most MAX_EVENTS are kept (the oldest go first).
export function addNotice(list, record) {
  if (!record) return list;
  // A notice that stays and changes what it says keeps its place (and does not come in again).
  const held = record.key && record.sticky ? list.find(entry => entry.key === record.key && entry.sticky) : null;
  if (held) return list.map(entry => (entry === held ? { ...record, id: held.id } : entry));
  let next = record.key ? list.filter(entry => entry.key !== record.key) : list; // the same condition again: one notice, not two
  if (record.shape === FEEDBACK) next = next.filter(entry => entry.shape !== FEEDBACK || (entry.type === 'error') !== (record.type === 'error'));
  else next = next.filter(entry => !(entry.shape === EVENT && entry.title === record.title && entry.message === record.message && entry.kind === record.kind));
  next = [...next, record];
  const events = next.filter(entry => entry.shape === EVENT && !entry.sticky);
  if (events.length > MAX_EVENTS) {
    const drop = new Set(events.slice(0, events.length - MAX_EVENTS).map(entry => entry.id));
    next = next.filter(entry => !drop.has(entry.id));
  }
  return next;
}

export const removeNotice = (list, id) => (list.some(entry => entry.id === id) ? list.filter(entry => entry.id !== id) : list);
// What `match` names: a string is one key exactly; a function is asked about each key (`key => key.startsWith('terminal-offline:')`). A notice without a key
// never matches. The same list comes back (the same object) when nothing matched, so a caller can tell.
export const keyMatcher = match => (typeof match === 'function' ? key => Boolean(key) && Boolean(match(key)) : typeof match === 'string' && match ? key => key === match : () => false);
export const removeKeys = (list, match) => { const test = keyMatcher(match); return list.some(entry => test(entry.key)) ? list.filter(entry => !test(entry.key)) : list; };
export const clearEvents = list => list.filter(entry => entry.shape !== EVENT);
export const newest = list => list.reduce((best, entry) => (!best || entry.id > best.id ? entry : best), null);

// What a screen draws: the events newest first (`events`), the newest one on top (`top`) with up to MAX_BEHIND edges behind it (`behind`) and the count
// of the others (`more`); on a computer `cards` (MAX_CARDS) and `folded` (the events that do not fit); and the feedback capsules (an error last, so it
// lies under the others).
export function layout(list) {
  const events = list.filter(entry => entry.shape === EVENT).sort((a, b) => b.id - a.id);
  const capsules = list.filter(entry => entry.shape === FEEDBACK).sort((a, b) => (a.type === 'error') - (b.type === 'error') || b.id - a.id);
  return {
    events, capsules, top: events[0] || null, behind: events.slice(1, 1 + MAX_BEHIND), more: Math.max(0, events.length - 1),
    cards: events.slice(0, MAX_CARDS), folded: Math.max(0, events.length - MAX_CARDS),
  };
}

// The error text of a capsule: the title line (up to the first ": " or line break) and the rest ("Could not save the task: K01 did not answer" is the
// title "Could not save the task" and the detail "K01 did not answer"). A text without one is all title.
export function splitError(message) {
  const text = String(message || '').trim();
  const line = text.indexOf('\n');
  const colon = text.indexOf(': ');
  const cut = [line, colon].filter(index => index > 0).sort((a, b) => a - b)[0];
  if (cut === undefined) return { title: text, detail: '' };
  return { title: text.slice(0, cut).trim(), detail: text.slice(cut + (text[cut] === ':' ? 2 : 1)).trim() };
}

const pad = value => String(value).padStart(2, '0');
// The time of a notice: "now" (under a minute), "N min ago" (under an hour), else the clock time ("14:40"; with the date, "12-05 14:40", when it is not
// today). `words` gives the translated pieces: `now` and `ago(minutes)`.
export function timeText(time, now = Date.now(), words = {}) {
  const at = Number(time);
  if (!Number.isFinite(at)) return '';
  const say = { now: 'now', ago: minutes => `${minutes} min ago`, ...words };
  const diff = now - at;
  if (diff < 60000) return say.now;
  if (diff < 3600000) return say.ago(Math.floor(diff / 60000));
  const day = new Date(at);
  const today = new Date(now);
  const clock = `${pad(day.getHours())}:${pad(day.getMinutes())}`;
  return day.toDateString() === today.toDateString() ? clock : `${pad(day.getMonth() + 1)}-${pad(day.getDate())} ${clock}`;
}

// The timers of the live notices. A timer runs while nothing holds it: `hold(id, why)` stops one notice (opened on a phone), `holdAll(why)` stops all
// (the pointer over the cards, the list open); `release` / `releaseAll` let the time that was left run on. `sync(list)` starts the timer of each new
// notice (its time from `msOf`) and forgets the ones that left. `onExpire(id)` is called once when a notice's time is up.
export function createTimers({ now = Date.now, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = handle => clearTimeout(handle), onExpire = () => {}, msOf = () => null } = {}) {
  const items = new Map(); // id -> { left, since, handle, holds: Set }
  const global = new Set();
  const running = item => item.holds.size === 0 && global.size === 0;
  function arm(id, item) {
    if (item.left === null || !running(item) || item.handle !== null) return;
    item.since = now();
    item.handle = setTimer(() => { item.handle = null; items.delete(id); onExpire(id); }, Math.max(0, item.left));
  }
  function stop(item) {
    if (item.handle === null) return;
    clearTimer(item.handle);
    item.handle = null;
    item.left = Math.max(0, item.left - (now() - item.since));
  }
  const each = fn => { for (const [id, item] of [...items]) fn(id, item); };
  return {
    track(notice) {
      if (items.has(notice.id)) return;
      const item = { left: msOf(notice), since: 0, handle: null, holds: new Set() };
      items.set(notice.id, item);
      arm(notice.id, item);
    },
    forget(id) { const item = items.get(id); if (item) { stop(item); items.delete(id); } },
    sync(list) {
      const ids = new Set(list.map(entry => entry.id));
      for (const id of [...items.keys()]) if (!ids.has(id)) this.forget(id);
      for (const entry of list) this.track(entry);
    },
    hold(id, why) { const item = items.get(id); if (item) { item.holds.add(why); stop(item); } },
    release(id, why) { const item = items.get(id); if (item) { item.holds.delete(why); arm(id, item); } },
    holdAll(why) { global.add(why); each((id, item) => stop(item)); },
    releaseAll(why) { global.delete(why); each((id, item) => arm(id, item)); },
    // The time left of a notice in ms, null when it has none (it stays) or is not known.
    left(id) { const item = items.get(id); if (!item || item.left === null) return null; return item.handle === null ? item.left : Math.max(0, item.left - (now() - item.since)); },
    running(id) { const item = items.get(id); return Boolean(item) && item.handle !== null; },
    clear() { each((id, item) => stop(item)); items.clear(); },
  };
}
