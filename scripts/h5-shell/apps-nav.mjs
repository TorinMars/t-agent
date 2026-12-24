// The apps that are on and the pins of the rail ("Built in step 6" in docs/design/apps-built-steps-6-11.md). `state.appPins` is the list of the pinned apps in the order of
// their pin time (they head the apps of the rail: the wide layout's and the one inside a phone's drawer). Where it comes from, in order of trust:
//   - at once, at start: the shared page state key `h5-apps-pinned` (a flat signed map { <app id>: ±ms }, mirrored in this browser before the server answers);
//   - then `GET /api/apps` (`pins.order`: only the apps that are on, can be pinned and have a screen), read at start, when the page is shown again and every 60 s, and after every
//     change of the page state's key (`onShared`: another device pinned or unpinned);
//   - and at once whenever All apps, the search bar or "Apps and plugins" get an answer of the server (`ui.actions.setAppsData`): a pin or an unpin shows on the rail before any read.
// The one-time notice "New app: <name>" ("Built in step 11"): when the registry has an app that this person has not seen yet (compared with the shared page state key
// `h5-apps-known`), a notice says what is new, with Open (or Turn on for an app that is off). It goes after the Updated capsule, never together with another one. (The notice "The
// bar has changed" of the old phone bar went with the bar; its key `h5-bar-notice` stays declared, so a value an older page wrote is still accepted.)
// Pure parts first (a Node test loads them), then the little that touches the store.
import { REGISTRY, appById, appIdsFor, pinnedItem } from './apps-registry.mjs';
import { localGet, localSet } from './local-keys.mjs';
import { readShared, onShared, writeShared } from './shared-store.mjs';
import { appRows, actionOf } from './command-index.mjs';
import { appsQuery, inAndroidApp } from './android-apps.mjs';
import { openApp } from './app-open.mjs';
import { createAppActions } from './apps-actions.mjs';

export const PINNED_KEY = 'h5-apps-pinned';
export const KNOWN_KEY = 'h5-apps-known';
const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

// The ids of the pinned apps in the order of their pin time, from the flat signed map of the page state (a JSON text or an object): a positive time is a pin, a negative one an
// unpin; only apps that can be pinned and have an item on the page (the registry) count.
export function pinsFromMap(value) {
  let map = value;
  if (typeof map === 'string') { try { map = JSON.parse(map); } catch { map = null; } }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
  return Object.entries(map)
    .filter(([id, at]) => ID.test(id) && Number.isFinite(at) && at > 0 && pinnedItem(id))
    .sort(([a, x], [b, y]) => (x - y) || (a < b ? -1 : 1))
    .map(([id]) => id);
}
// The ids of an answer of GET /api/apps (`pins.order`), kept only when the page has an item for them; null for an answer that has no pins (an older engine).
export function pinsFromAnswer(answer) {
  const order = answer && answer.pins && Array.isArray(answer.pins.order) ? answer.pins.order : null;
  return order ? order.filter(id => typeof id === 'string' && pinnedItem(id)) : null;
}
// The pins that show: Learn goes with its switch ("English learning" off) at once, before the server's answer.
export const visiblePins = (pins, learnOn = true) => (Array.isArray(pins) ? pins.filter(id => learnOn || id !== 'learn') : []);
export const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((id, index) => id === b[index]);

// ── The apps that are on (`state.appsOn`: the rail lists them) ──
// Kept in this browser under `h5-apps-on`, read at start so the rail's first paint is the right one. null: not known.
export const ON_KEY = 'h5-apps-on';
export function cleanOn(value) {
  let list = value;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
  return Array.isArray(list) ? list.filter(id => typeof id === 'string' && ID.test(id)) : null;
}
// The ids of an answer of GET /api/apps that are on and have an item on the page; null for an answer with no list.
export function onFromAnswer(answer) {
  if (!answer || !Array.isArray(answer.apps)) return null;
  const places = appIdsFor();
  return answer.apps.filter(app => app && app.on !== false && places.includes(app.id)).map(app => app.id);
}

// ── The "New app" notice ──
// `h5-apps-known` is a flat map { <app id>: ms first seen } of the shared page state (merged per app by the later time, `FLAT_SIGNED_MAPS` in services/page-state-merge.js, so two
// devices that see different apps keep both). Absent: this person has never been here (or an older engine keeps no page state), and every app of the registry is recorded at
// once without a notice.
export const NEW_APP_TITLE = 'New app: {1}';
export const NEW_APPS_TITLE = 'New apps';
export const NEW_APP_MS = 20000;
export const NEW_APP_ACTIONS = { open: 'Open', on: 'Turn on', all: 'Open All apps' };

// The known ids as a map, or null when the key is absent or unreadable (the first visit).
export function cleanKnown(value) {
  let map = value;
  if (typeof map === 'string') { try { map = JSON.parse(map); } catch { map = null; } }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  return Object.fromEntries(Object.entries(map).filter(([id, at]) => ID.test(id) && id.length <= 40 && Number.isSafeInteger(at) && at > 0));
}
// Every app of the registry (any platform: the Android-only apps count as seen by a first visit on the web too), as a known map from `now`.
export const knownFromRegistry = (now = Date.now()) => Object.fromEntries(REGISTRY.filter(entry => entry.kind === 'app').map(entry => [entry.id, Math.floor(now)]));
// `known` plus these ids at `now` (an id already known keeps its time).
export function knownWith(known, ids, now = Date.now()) {
  const next = { ...(known || {}) };
  for (const id of ids) if (!(next[id] > 0)) next[id] = Math.floor(now);
  return next;
}
// The rows (of `appRows`, the apps this page lists) that are not in `known`. A first visit (`known` null) has none.
export function newApps(rows, known) {
  if (!known) return [];
  return (Array.isArray(rows) ? rows : []).filter(row => row && !(known[row.id] > 0));
}
// What the notice says and does. One app: "New app: <name>", its one-line summary and Open (Turn on while it is off); several: "New apps", the names and Open All apps.
// `list(titles)` joins titles for the language; `translate(text)` translates a sentence and a title.
export function newAppNotice(apps, { list = titles => titles.join(', '), translate = text => text } = {}) {
  if (apps.length === 1) {
    const app = apps[0];
    return { title: translate(NEW_APP_TITLE).replace('{1}', translate(app.title)), message: translate(app.summary), action: app.on ? 'open' : 'on', label: translate(app.on ? NEW_APP_ACTIONS.open : NEW_APP_ACTIONS.on), id: app.id };
  }
  return { title: translate(NEW_APPS_TITLE), message: list(apps.map(app => translate(app.title))), action: 'all', label: translate(NEW_APP_ACTIONS.all), id: null };
}
// Whether the page state is ready to say who has seen what: it was read from the server (or this engine keeps none), so an empty key means a first visit and not "not read yet".
export function stateReady(page = globalThis.TAPageState) {
  if (!page) return true;
  try { return Boolean((page.answered && page.answered()) || (page.supported && page.supported() === false)); } catch { return true; }
}
// Whether the notice is due: apps are new, none was announced in this page yet, and nothing is in the way. `waiting`: another notice comes first (the one above, the Updated capsule).
export function newAppDue({ apps = [], done = false, busy = false, waiting = false } = {}) {
  return apps.length > 0 && !done && !busy && !waiting;
}

// "Mind maps and Learn" in the language of the page (the titles are translated first).
export function listOf(titles, lang = typeof I18n !== 'undefined' ? I18n.get() : 'en') {
  try { return new Intl.ListFormat(lang === 'zh' ? 'zh-CN' : 'en', { style: 'long', type: 'conjunction' }).format(titles); } catch { return titles.join(', '); }
}
const titleOf = id => (appById(id) || { title: id }).title;

// ── The page ──
// `api`: the page's request function; `t`: the translator; `doc`: the document (the open dialogs are looked up in it).
export function startAppsNav(ui, { api, t = text => text, doc = document, win = window, delayMs = 2500 } = {}) {
  const POLL_MS = 60000;
  const GAP_MS = 3000;
  const SETTLE_MS = 400;
  let at = 0;
  let on = new Set(); // the apps that are on, from the last answer (nothing known: every app counts as on)
  let known = false;
  const startedAt = Date.now();
  let rows = []; // the apps this page lists, from the last answer (appRows)
  let newTimer = 0;
  let newDone = false; // the "New app" notice was shown, or this was a first visit (once in this page; the shared key keeps it once per person)
  let newPending = false; // some app of `rows` is not in the known map: a notice is due as soon as nothing is in the way

  const setPins = list => { if (!sameList(ui.get().appPins, list)) ui.set({ appPins: list }); };
  const fromCache = () => pinsFromMap(readShared(PINNED_KEY));
  setPins(fromCache()); // before the first read: what the page state already has (it is mirrored in this browser)
  const setOn = list => { if (list && !sameList(ui.get().appsOn, list)) ui.set({ appsOn: list }); };
  setOn(cleanOn(localGet(ON_KEY)));

  function take(answer) {
    if (!answer || typeof answer !== 'object') return;
    const list = pinsFromAnswer(answer);
    if (list) setPins(list);
    if (Array.isArray(answer.apps)) {
      const listed = onFromAnswer(answer);
      setOn(listed);
      localSet(ON_KEY, JSON.stringify(listed));
      on = new Set(answer.apps.filter(app => app && app.on !== false).map(app => app.id));
      known = true;
      rows = appRows(answer, { android: inAndroidApp() });
      evaluateNew();
    }
  }
  async function load() {
    at = Date.now();
    try { take(await api('GET', '/api/apps')); } catch { /* keeps what was known (an older engine has no list: the page state's pins stay) */ }
  }
  ui.actions.setAppsData = take;
  // Turns an app on from a link that asks for it (the way back of a task to its mind map topic, h5.js `openMindmap`): true once it is on.
  ui.actions.turnOnApp = async id => {
    const row = rows.find(app => app.id === id);
    if (!row) return false;
    const answer = await createAppActions({
      query: appsQuery(), api, notify: ui.notify, translate: t, onData: take, setLearn: value => { if (ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(value); },
    }).turnOn(row);
    return Boolean(answer);
  };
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
    evaluateNew();
    clearTimeout(settle);
    settle = setTimeout(() => void load(), SETTLE_MS);
  });

  // The "New app" notice. A first visit (no known map once the page state has been read) records every app of the registry and says nothing. Otherwise the apps of this page that
  // the map lacks are new: the notice waits for a quiet moment (no dialog, drawer, sheet, search bar, All apps page or other notice) and for the Updated capsule (`state.updatedNotice`, for at most 20 s), so
  // the notices take turns. It records the apps as seen when it is shown, so the other devices stay quiet.
  const modalOpen = () => Boolean(doc.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]'));
  // `tasksOpen` is true all the time on a wide screen (the task list is the sidebar there, not a sheet over the page), so it only counts on a phone.
  const busy = () => {
    const state = ui.get();
    return Boolean(state.commandBar || state.allApps || state.needsOpen || (state.tasksOpen && !state.wide) || state.settingsOpen || (state.attention && state.attention.open)
      || (state.notices && state.notices.length) || modalOpen());
  };
  const waiting = () => ui.get().updatedNotice === 'pending' && Date.now() - startedAt < 20000;
  function evaluateNew() {
    if (newDone || !rows.length || !stateReady()) return;
    const map = cleanKnown(readShared(KNOWN_KEY));
    if (!map) { writeShared(KNOWN_KEY, JSON.stringify(knownFromRegistry())); newDone = true; return; }
    newPending = newApps(rows, map).length > 0;
    if (newPending) soonNew();
  }
  function soonNew() { if (newPending && !newDone && !newTimer) newTimer = setTimeout(showNew, delayMs); }
  function showNew() {
    newTimer = 0;
    if (newDone) return;
    const map = cleanKnown(readShared(KNOWN_KEY));
    const fresh = map ? newApps(rows, map) : [];
    if (!fresh.length) { newPending = false; return; }
    if (!newAppDue({ apps: fresh, busy: busy(), waiting: waiting() })) return; // not now: the next change of the page looks again
    newDone = true;
    newPending = false;
    writeShared(KNOWN_KEY, JSON.stringify(knownWith(map, fresh.map(app => app.id))));
    const notice = newAppNotice(fresh, { list: listOf, translate: t });
    const row = rows.find(app => app.id === notice.id) || null;
    const allApps = () => { if (ui.actions.openAllApps) ui.actions.openAllApps(); };
    const openRow = () => { if (row) openApp(ui, actionOf({ kind: 'app', id: row.id, off: false, opens: row.opens, settingsId: row.settingsId })); };
    const turnOn = async () => {
      const answer = await createAppActions({
        query: appsQuery(), api, notify: ui.notify, translate: t, onData: take, setLearn: value => { if (ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(value); },
      }).turnOn(row);
      if (answer) ui.notify(t('{1} turned on').replace('{1}', t(row.title)), 'success');
    };
    const run = notice.action === 'open' ? openRow : notice.action === 'on' ? () => { void turnOn(); } : allApps;
    ui.notifyEvent({ title: notice.title, message: notice.message, kind: 'update', key: 'new-app', ms: NEW_APP_MS, open: notice.action === 'open' ? openRow : allApps, actions: [{ label: notice.label, run }] });
  }
  // Learn's switch turned back on: the list of the apps that are on is read again, so the rail has Learn without waiting for the next poll.
  let learnOn = ui.get().learnEnabled !== false;
  const stopLearn = ui.subscribe(state => {
    const now = (state || ui.get()).learnEnabled !== false;
    if (now !== learnOn) { learnOn = now; if (now) void load(); }
  });
  // Looks again at every change of the page (cheap checks first), so a notice that had to wait for a dialog comes when it closes.
  const stopSubscribe = ui.subscribe(() => { if (newPending && !newTimer) soonNew(); });
  return { stop() { clearInterval(timer); clearTimeout(settle); clearTimeout(newTimer); doc.removeEventListener('visibilitychange', later); win.removeEventListener('focus', later); stopShared(); stopSubscribe(); stopLearn(); } };
}
