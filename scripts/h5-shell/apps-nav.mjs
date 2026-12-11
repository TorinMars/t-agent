// The pins of the bar and the rail, and the one-time notice "The bar has changed" ("Built in step 6" in docs/design/apps-and-navigation.md). `state.appPins` is the list of the
// pinned apps in the order of their pin time (the first is on the phone bar, the first three on the wide rail). Where it comes from, in order of trust:
//   - at once, at start: the shared page state key `h5-apps-pinned` (a flat signed map { <app id>: ±ms }, mirrored in this browser before the server answers);
//   - then `GET /api/apps` (`pins.order`: only the apps that are on, can be pinned and have a screen), read at start, when the page is shown again and every 60 s, and after every
//     change of the page state's key (`onShared`: another device pinned or unpinned);
//   - and at once whenever All apps, the search bar or Manage apps get an answer of the server (`ui.actions.setAppsData`): a pin or an unpin shows on the bar before any read.
// Pure parts first (a Node test loads them), then the little that touches the store.
import { appById, pinnedItem } from './apps-registry.mjs';
import { readShared, onShared, writeShared } from './shared-store.mjs';

export const PINNED_KEY = 'h5-apps-pinned';
export const BAR_NOTICE_KEY = 'h5-bar-notice';
const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

// The ids of the pinned apps in the order of their pin time, from the flat signed map of the page state (a JSON text or an object): a positive time is a pin, a negative one an
// unpin; only apps that can be pinned and have an item on the page (the registry) count.
export function pinsFromMap(value) {
  let map = value;
  if (typeof map === 'string') { try { map = JSON.parse(map); } catch { map = null; } }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
  return Object.entries(map)
    .filter(([id, at]) => ID.test(id) && Number.isFinite(at) && at > 0 && pinnedItem(id, 'bar'))
    .sort(([a, x], [b, y]) => (x - y) || (a < b ? -1 : 1))
    .map(([id]) => id);
}
// The ids of an answer of GET /api/apps (`pins.order`), kept only when the page has an item for them; null for an answer that has no pins (an older engine).
export function pinsFromAnswer(answer) {
  const order = answer && answer.pins && Array.isArray(answer.pins.order) ? answer.pins.order : null;
  return order ? order.filter(id => typeof id === 'string' && pinnedItem(id, 'bar')) : null;
}
// The pins that show: Learn goes with its switch ("English learning" off) at once, before the server's answer.
export const visiblePins = (pins, learnOn = true) => (Array.isArray(pins) ? pins.filter(id => learnOn || id !== 'learn') : []);
export const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((id, index) => id === b[index]);

// ── The one-time notice ──
// The old bar showed Mind maps and Learn or Prototypes; these three left it.
export const OLD_BAR_APPS = ['maps', 'learn', 'protos'];
export const NOTICE_TITLE = 'The bar has changed';
export const NOTICE_ACTION = 'Open All apps';
export const NOTICE_MS = 20000;
// The sentences, whole, so the Chinese dictionary can translate them (`names` are the titles, already translated and joined: "Mind maps and Learn").
const WORDS = {
  barOne: '{1} is on the bar.', barMany: '{1} are on the bar.', railOne: '{1} is on the rail.', railMany: '{1} are on the rail.',
  gone: '{1} is in search and All apps.', goneMany: '{1} are in search and All apps.', all: 'Everything else is in search and All apps.',
};
// The text of the notice for this layout. `pinned`: the titles of the apps on the bar (phone) or the rail (wide), `gone`: the titles of the old apps that left it and are on.
// `list(titles)` joins titles for the language ("Mind maps and Learn"); `translate(template)` translates a sentence; the titles are translated by the caller.
export function noticeMessage({ wide = false, pinned = [], gone = [], list = titles => titles.join(', '), translate = text => text } = {}) {
  const fill = (template, titles) => translate(template).replace('{1}', list(titles));
  const parts = [];
  if (pinned.length) parts.push(fill(pinned.length === 1 ? (wide ? WORDS.railOne : WORDS.barOne) : (wide ? WORDS.railMany : WORDS.barMany), pinned));
  if (gone.length) parts.push(fill(gone.length === 1 ? WORDS.gone : WORDS.goneMany, gone));
  else if (!pinned.length) parts.push(translate(WORDS.all));
  return parts.join(' ');
}
// The apps of the old bar that are not on this layout's bar or rail now (and are on), in the old order, by the registry's title.
export function goneApps(shownPins, on = () => true) {
  return OLD_BAR_APPS.filter(id => !shownPins.includes(id) && on(id));
}
// Whether the notice is due: the server decided that this person had the old bar (`seeded: 'migrated'`), it was not shown yet (on any device), this is the top page, and
// nothing else is in the way (a dialog, the drawer, a sheet, another notice).
export function noticeDue({ seeded = null, seen = false, pane = false, busy = false } = {}) {
  return seeded === 'migrated' && !seen && !pane && !busy;
}

// "Mind maps and Learn" in the language of the page (the titles are translated first).
export function listOf(titles, lang = typeof I18n !== 'undefined' ? I18n.get() : 'en') {
  try { return new Intl.ListFormat(lang === 'zh' ? 'zh-CN' : 'en', { style: 'long', type: 'conjunction' }).format(titles); } catch { return titles.join(', '); }
}
const titleOf = id => (appById(id) || { title: id }).title;

// ── The page ──
// `api`: the page's request function; `t`: the translator; `pane`: this page is a column (no bar, no notice); `doc`: the document (the open dialogs are looked up in it).
export function startAppsNav(ui, { api, t = text => text, pane = false, doc = document, win = window, delayMs = 2500 } = {}) {
  if (pane) return { stop() {} };
  const POLL_MS = 60000;
  const GAP_MS = 3000;
  const SETTLE_MS = 400;
  let at = 0;
  let seeded = null;
  let on = new Set(); // the apps that are on, from the last answer (nothing known: every app counts as on)
  let known = false;
  let noticeTimer = 0;
  let noticeDone = false;

  const setPins = list => { if (!sameList(ui.get().appPins, list)) ui.set({ appPins: list }); };
  const fromCache = () => pinsFromMap(readShared(PINNED_KEY));
  setPins(fromCache()); // before the first read: what the page state already has (it is mirrored in this browser)

  function take(answer) {
    if (!answer || typeof answer !== 'object') return;
    const list = pinsFromAnswer(answer);
    if (list) setPins(list);
    if (Array.isArray(answer.apps)) { on = new Set(answer.apps.filter(app => app && app.on !== false).map(app => app.id)); known = true; }
    if (answer.seeded === 'migrated' || answer.seeded === 'fresh') seeded = answer.seeded;
    maybeNotice();
  }
  async function load() {
    at = Date.now();
    try { take(await api('GET', '/api/apps')); } catch { /* keeps what was known (an older engine has no list: the page state's pins stay) */ }
  }
  ui.actions.setAppsData = take;
  ui.actions.loadApps = load;
  void load();

  const later = () => { if (doc.visibilityState === 'visible' && Date.now() - at >= GAP_MS) void load(); };
  const timer = setInterval(() => { if (doc.visibilityState === 'visible') void load(); }, POLL_MS);
  doc.addEventListener('visibilitychange', later);
  win.addEventListener('focus', later);
  // Another device pinned or unpinned: the page state key changed. Read the server's list after a moment (a burst is one read); until then the cache is shown.
  let settle = 0;
  const stopShared = onShared(() => {
    const next = fromCache();
    if (!known) setPins(next);
    clearTimeout(settle);
    settle = setTimeout(() => void load(), SETTLE_MS);
  });

  // The notice. It waits for a quiet moment: no dialog, drawer, sheet, search bar, All apps page or other notice (the Needs you tip is a notice: they take turns).
  const modalOpen = () => Boolean(doc.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]'));
  const busy = () => {
    const state = ui.get();
    return Boolean(state.commandBar || state.allApps || state.needsOpen || state.tasksOpen || state.settingsOpen || (state.attention && state.attention.open)
      || (state.notices && state.notices.length) || modalOpen());
  };
  const seen = () => readShared(BAR_NOTICE_KEY) === '1';
  function show() {
    noticeTimer = 0;
    if (noticeDone) return;
    if (!noticeDue({ seeded, seen: seen(), busy: busy() })) { if (seen()) noticeDone = true; return; }
    const state = ui.get();
    const shown = visiblePins(state.appPins, state.learnEnabled !== false);
    const place = state.wide ? shown.slice(0, 3) : shown.slice(0, 1);
    const gone = goneApps(place, id => (known ? on.has(id) : true) && (id !== 'learn' || state.learnEnabled !== false));
    noticeDone = true;
    writeShared(BAR_NOTICE_KEY, '1'); // once per person: the key is shared, so the other devices stay quiet
    ui.notifyEvent({
      title: t(NOTICE_TITLE), kind: 'update', key: 'bar-changed', ms: NOTICE_MS,
      message: noticeMessage({ wide: Boolean(state.wide), pinned: place.map(id => t(titleOf(id))), gone: gone.map(id => t(titleOf(id))), list: listOf, translate: t }),
      open: () => ui.actions.openAllApps && ui.actions.openAllApps(),
      actions: [{ label: NOTICE_ACTION, run: () => ui.actions.openAllApps && ui.actions.openAllApps() }],
    });
  }
  function maybeNotice() {
    if (noticeDone || noticeTimer || !noticeDue({ seeded, seen: false, busy: false })) return;
    if (seen()) { noticeDone = true; return; }
    noticeTimer = setTimeout(show, delayMs); // the page has settled
  }
  // Looks again at every change of the page (cheap checks first), so a notice that had to wait for a dialog comes when it closes.
  const stopSubscribe = ui.subscribe(() => { if (!noticeDone && !noticeTimer && seeded === 'migrated') maybeNotice(); });
  return { stop() { clearInterval(timer); clearTimeout(settle); clearTimeout(noticeTimer); doc.removeEventListener('visibilitychange', later); win.removeEventListener('focus', later); stopShared(); stopSubscribe(); } };
}
