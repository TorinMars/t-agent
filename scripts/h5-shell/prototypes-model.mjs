// The pure parts of the Prototypes page (Prototypes.jsx; "The page" in docs/design/prototypes.md): the device frames and the scale that fits them, where a pin
// is drawn, the comments grouped by screen, the flow between screens and the person's sessions. No React, no DOM.
import doc from '../../lib/prototype-doc.js';
import diff from '../../lib/prototype-diff.js';

export const { DEVICES, DEVICE_NAMES, LIMITS, goTargets, srcdocOf, SCREEN_ID } = doc;
export const { compareSnapshots } = diff;
export const BEZEL = 10; // the dark edge of a phone or tablet frame, CSS px
export const WINDOW_BAR = 32; // the title bar of the desktop window frame
export const POLL_MS = 10000; // how often an open viewer asks whether a new version was pushed

// The frame of a device: `screen` is the size the prototype is drawn at (CSS px; a rotated phone or tablet swaps them, a desktop never rotates), `outer` the frame around it.
export function frameOf(device, rotated = false) {
  const base = DEVICES[device] || DEVICES.phone;
  const swap = rotated && device !== 'desktop';
  const width = swap ? base.height : base.width;
  const height = swap ? base.width : base.height;
  const desktop = device === 'desktop';
  const edge = desktop ? 1 : BEZEL;
  const bar = desktop ? WINDOW_BAR : 0;
  return { device: DEVICES[device] ? device : 'phone', width, height, edge, bar, outerWidth: width + edge * 2, outerHeight: height + edge * 2 + bar, rounded: device === 'phone' ? 36 : device === 'tablet' ? 24 : 10 };
}
// The scale that makes `outer` fit `avail` ({ width, height }), at most `max` (1: never drawn larger than real).
export function fitScale(avail, outer, max = 1) {
  if (!avail || !(avail.width > 0) || !(avail.height > 0)) return max;
  return Math.max(0.05, Math.min(avail.width / outer.outerWidth, avail.height / outer.outerHeight, max));
}

// Where a pin of a comment is drawn, in the CSS pixels of the screen's viewport: x is a fraction of the width, y of the whole document (`meta`: what the screen
// reported: its scroll position, whole height and viewport height). `visible`: inside the viewport now.
export function pinPlace(comment, meta, frame) {
  const width = frame.width;
  const total = meta && meta.height > 0 ? meta.height : frame.height;
  const scrolled = meta ? meta.scrollY || 0 : 0;
  const top = comment.y * total - scrolled;
  const view = meta && meta.viewHeight > 0 ? meta.viewHeight : frame.height;
  return { left: comment.x * width, top, visible: top >= -12 && top <= view + 12 };
}
// The fractions of a click the screen reported, kept to four places (the server keeps four).
export const roundFraction = value => Math.round(Math.min(1, Math.max(0, Number(value) || 0)) * 10000) / 10000;

// The screens a screen links to that exist, with their names: [{ id, name }].
export function flowOf(screen, screens) {
  const byId = new Map(screens.map(item => [item.id, item]));
  return goTargets(screen.html).filter(id => id !== screen.id && byId.has(id)).map(id => ({ id, name: byId.get(id).name }));
}

// The flow: `history` is the screens left behind (a back step returns to the last), `current` the shown one.
export function stepTo(flow, next) {
  if (!next || next === flow.current) return flow;
  return { history: [...flow.history, flow.current], current: next };
}
export function stepBack(flow) {
  if (!flow.history.length) return flow;
  return { history: flow.history.slice(0, -1), current: flow.history[flow.history.length - 1] };
}
// A new version arrived: the shown screen stays when it still exists, else the start screen; screens of the history that are gone are dropped.
export function keepFlow(flow, screens, start) {
  const ids = new Set(screens.map(screen => screen.id));
  const fallback = ids.has(start) ? start : screens.length ? screens[0].id : '';
  return { history: flow.history.filter(id => ids.has(id)), current: ids.has(flow.current) ? flow.current : fallback };
}

// The comments of a filter ('open' | 'resolved' | 'all') grouped by screen in the order of the screens; a comment of a screen that was removed goes last.
export function groupComments(comments, screens, filter = 'all') {
  const shown = comments.filter(comment => filter === 'all' || comment.status === filter);
  const groups = screens.map(screen => ({ screen: screen.id, name: screen.name, removed: false, comments: shown.filter(comment => comment.screen === screen.id) }));
  const known = new Set(screens.map(screen => screen.id));
  const lost = shown.filter(comment => !known.has(comment.screen));
  if (lost.length) groups.push({ screen: '', name: '', removed: true, comments: lost });
  return groups.filter(group => group.comments.length);
}
export const countOpen = comments => comments.filter(comment => comment.status === 'open').length;

// The session a prototype was made in (its engine-neutral `createdBy`) among the person's sessions (GET /api/prototypes/sessions), or null.
export function sessionFor(createdBy, sessions) {
  if (!createdBy || !Array.isArray(sessions)) return null;
  return sessions.find(session => session.instance_id === createdBy.instanceId && Number(session.task_id) === Number(createdBy.taskId) && session.terminal_id === createdBy.terminalId) || null;
}
// How a session is named for the person: "<task> / <session>", or just the task.
export const sessionName = session => (session ? [session.task_title, session.title].filter(Boolean).join(' / ') || session.target || '' : '');
// The page's source key (`local`, `remote:3`) of the engine with this instance id, from state.sources, or ''.
export function sourceKeyOf(instanceId, sources) {
  const found = Array.isArray(sources) ? sources.find(source => source && source.instanceId === instanceId) : null;
  return found ? found.key : '';
}

// A time as a word and a number, for the page to say in its language: ['now'] | ['min', n] | ['hour', n] | ['day', n] | ['date', 'Dec 10'].
export function agoParts(iso, now = Date.now()) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return ['date', ''];
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return ['now'];
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return ['min', Math.max(1, minutes)];
  const hours = Math.round(minutes / 60);
  if (hours < 24) return ['hour', hours];
  const days = Math.round(hours / 24);
  if (days < 7) return ['day', days];
  return ['date', new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })];
}

// ---- Versions and comparison ("Versions and comparison" in docs/design/prototypes.md) ----

// The rows of the history, newest first, from the version index of a prototype (`versions`, oldest first) and the person's sessions: who pushed it is the
// agent's session (its name, when `by` resolves), else "agent" (a push from a session that is not known here), else "you" (a restore or a push of the page).
// `latest` is the current version number; a row has `latest: true` for it.
export function versionRows(versions, latest, sessions) {
  if (!Array.isArray(versions)) return [];
  return versions.slice().sort((a, b) => b.n - a.n).map(entry => {
    const session = entry.by ? sessionFor(entry.by, sessions) : null;
    return {
      n: entry.n, at: entry.at, message: typeof entry.message === 'string' ? entry.message : '', screens: Number.isSafeInteger(entry.screens) ? entry.screens : null,
      latest: entry.n === latest, by: entry.by ? (session ? 'session' : 'agent') : 'you', session,
    };
  });
}
// The two versions "Compare…" starts with: the one before the latest and the latest ({ a, b } of version numbers), or null with fewer than two kept.
export function compareDefaults(versions) {
  const numbers = Array.isArray(versions) ? versions.map(entry => entry.n).sort((x, y) => x - y) : [];
  if (numbers.length < 2) return null;
  return { a: numbers[numbers.length - 2], b: numbers[numbers.length - 1] };
}

// How a screen of a comparison is marked: the word, the icon and the theme colour of its chip. Colour is never the only sign: the word and the icon stay.
export const MARKS = {
  added: { word: 'Added', icon: 'add', color: 'success' },
  removed: { word: 'Removed', icon: 'minusSquare', color: 'error' },
  changed: { word: 'Changed', icon: 'edit', color: 'warning' },
  unchanged: { word: 'Unchanged', icon: '', color: 'default' },
};
// The words for why a screen counts as changed (`reasons` of compareSnapshots).
export const REASON_WORDS = { html: 'Screen changed', name: 'Name changed', css: 'Styles changed' };
export const reasonWords = reasons => (Array.isArray(reasons) ? reasons.map(reason => REASON_WORDS[reason]).filter(Boolean) : []);

// The screen a comparison opens on: the first one that differs, else the start screen of the newer version, else the first.
export function firstCompareScreen(result, startOfNewer) {
  const first = result.screens.find(screen => screen.status !== 'unchanged');
  if (first) return first.id;
  if (startOfNewer && result.screens.some(screen => screen.id === startOfNewer)) return startOfNewer;
  return result.screens.length ? result.screens[0].id : '';
}
// The screen of each side for a screen id: { a, b } (null where that version has no such screen).
export function sidesOf(id, snapshotA, snapshotB) {
  const pick = snapshot => (snapshot && Array.isArray(snapshot.screens) ? snapshot.screens.find(screen => screen.id === id) || null : null);
  return { a: pick(snapshotA), b: pick(snapshotB) };
}

// Scrolling two screens together: the position as a fraction of what can scroll (0 when nothing scrolls), and whether the other side has to move.
export function scrollFraction(meta) {
  if (!meta) return 0;
  const range = (meta.height || 0) - (meta.viewHeight || 0);
  return range > 0 ? Math.min(1, Math.max(0, (meta.scrollY || 0) / range)) : 0;
}
export const SCROLL_EPSILON = 0.004;
export const needsSync = (fraction, otherFraction) => Math.abs(fraction - otherFraction) > SCROLL_EPSILON;

// The slider of the compare view: the divider is a percentage of the screen's width (0..100).
export const SLIDER_STEP = 5;
export const clampPercent = value => Math.round(Math.min(100, Math.max(0, Number.isFinite(value) ? value : 50)) * 100) / 100;
export function percentAt(clientX, left, width) {
  return width > 0 ? clampPercent(((clientX - left) / width) * 100) : 50;
}
// A key on the focused handle: the new percentage, or null when the key is not for it.
export function sliderKey(key, value) {
  if (key === 'ArrowLeft' || key === 'ArrowDown') return clampPercent(value - SLIDER_STEP);
  if (key === 'ArrowRight' || key === 'ArrowUp') return clampPercent(value + SLIDER_STEP);
  if (key === 'Home') return 0;
  if (key === 'End') return 100;
  return null;
}

// The comment panel's tabs.
export const FILTERS = ['open', 'resolved'];

// The text of the link a person copies: the address of this page and the prototype (and screen).
export const linkOf = (origin, id, screen = '') => `${origin}/h5?proto=${id}${screen ? `&screen=${encodeURIComponent(screen)}` : ''}`;

// What the server's answer to "Ask the agent to revise" means for the person: { template, who, type } of the notice (`template` has {1} for the session's name).
const REVISE_FAILED = {
  busy_timeout: '{1} is busy; the message was not sent', not_found: '{1} was not found', not_running: '{1} is not running', task_gone: '{1} is gone',
  task_archived: '{1} is archived', send_failed: '{1} could not take the message', open_failed: '{1} could not be opened', cancelled: 'The message to {1} was cancelled',
};
export function reviseNotice(answer, name) {
  const who = name || (answer && answer.target && answer.target.task_title) || '';
  if (answer && answer.state === 'sent') return { template: 'Sent to {1}', who, type: 'success' };
  if (answer && answer.state === 'failed') return { template: REVISE_FAILED[answer.reason] || '{1} did not get the message', who, type: 'error' };
  return { template: '{1} is busy; the message is sent when it is free', who, type: 'info' };
}
