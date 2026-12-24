// The index of the search and command bar (CommandBar.jsx; "The search and command bar" and "Built in step 4" in docs/design/apps-built-steps-1-5.md). Pure functions, no
// React and no requests: the bar gives them what the page knows (the apps of GET /api/apps, the task list, the recent sessions) and draws what they return.
//
// What is searched: NAMES AND TITLES ONLY (the plan's open point 2; and the host of a task's link): the links of the tasks, the apps (title, older ids and the registry's one line), the plugins (name and one line), the titles of sessions and tasks, and the
// words of the settings (`settings-search.mjs`). Never terminal output, notes, mind map text, drafts or mail: none of them is handed to this file. The apps that are off
// are listed last, marked "Off"; Enter on one turns it on and opens it (open point 1). Mind map titles are not indexed (see "Built in step 4").
import { appsFor } from './apps-registry.mjs';
import { highlight, queryTokens, searchSettings } from './settings-search.mjs';
import { recentIds } from './apps-recent.mjs';
import { KIND_WORD, pluginIcon } from './plugin-kinds.mjs';

export const LIMITS = { plugins: 6, sessions: 6, tasks: 6, links: 6, settings: 6, recent: 4, jump: 3 };
const plain = text => text;
const fold = text => String(text || '').toLowerCase().normalize('NFKC');

// The doors that open an app with a page (`ui.actions`) and the actions that close it: app-doors.mjs (the bar and the rail use them too, without this file's other imports).
export { APP_DOORS, APP_CLOSERS } from './app-doors.mjs';
import { APP_DOORS } from './app-doors.mjs';
import { keep } from './keep.mjs';

// The Settings id that opens an app's page of the Settings home (`app:<id>`, AppPage.jsx; "The Settings home" in docs/design/apps-and-navigation.md): the page of an app that has
// settings of its own (parts, or parts of this device), else null. An app with no page of its own (Browser extension, Usage time, Memories) opens it as its door.
export function settingsIdOf(entry) {
  return entry.settings.parts.length || entry.settings.device.length ? `app:${entry.id}` : null;
}

// The apps the bar lists, in the registry's order: the apps (not the core entries) that have a screen on the platform, each with whether it is on and pinned.
// `data`: the answer of GET /api/apps, or null while it is not read or was refused (an older engine): then every app counts as it is by default. `android`: the page runs inside
// the Android app, so the Android-only apps (native screens) are listed after the page's own apps ("Built in step 10"); in a browser they are not there at all (hidden, not off).
export function appRows(data, { platform = 'web', android = false } = {}) {
  const listed = new Map((data && Array.isArray(data.apps) ? data.apps : []).filter(app => app && typeof app.id === 'string').map(app => [app.id, app]));
  const entries = android ? [...appsFor(platform), ...appsFor('android').filter(entry => !entry.platforms.includes(platform))] : appsFor(platform);
  return entries.filter(entry => entry.kind === 'app').map(entry => {
    const answer = listed.get(entry.id);
    const opensPage = Object.hasOwn(APP_DOORS, entry.id);
    return {
      id: entry.id, title: entry.title, summary: entry.summary, icon: entry.icon, ids: entry.aliases.ids,
      on: answer ? answer.on !== false : entry.default === 'on', pinned: Boolean(answer && answer.pinned),
      pinnable: answer ? answer.pinnable !== false && entry.pinnable : entry.pinnable, canDisable: answer ? answer.can_disable !== false && entry.canDisable : entry.canDisable,
      // `opens`: 'page' (a screen of the page), 'native' (the Android app's screen: `ui.actions.openNativeApp`) or 'settings' (the app's settings page).
      // `settingsId`: the Settings id of an app that has no page of its own (its tap opens it); `settingsAt`: the one of its settings, also for an app with a page ("App settings" of its menu).
      opens: opensPage ? 'page' : entry.screen === 'native' ? 'native' : 'settings', settingsId: opensPage ? null : settingsIdOf(entry), settingsAt: settingsIdOf(entry),
    };
  });
}

// How well a text fits the tokens: 0 when one token is not in it; else the sum over tokens of 4 (at the start), 3 (at a word start) or 1 (inside).
export function matchText(text, tokens) {
  const hay = fold(text);
  let total = 0;
  for (const token of tokens) {
    const at = hay.indexOf(token);
    if (at < 0) return 0;
    total += at === 0 ? 4 : /[^\p{L}\p{N}]/u.test(hay[at - 1]) ? 3 : 1;
  }
  return total;
}
// The best of several texts (the title counts twice: it is what the person types), 0 when none fits.
const bestOf = (tokens, titles, others = []) => Math.max(0, ...titles.map(text => matchText(text, tokens) * 2), ...others.map(text => matchText(text, tokens)));

// The sessions the bar can name: the recent sessions (every device, by their identity) and the sessions of the open lists of the task list, one row each, with the
// title of their task. Only a session with a title (a name the person or the agent gave it) is a row. `recent`: state.recent; `tasks`: state.taskList.tasks.
export function sessionEntries({ recent = [], tasks = [] } = {}) {
  const byRef = new Map((Array.isArray(tasks) ? tasks : []).map(task => [task.ref, task]));
  const seen = new Set();
  const out = [];
  const add = (ref, kind, id, title, lastUsed, agent) => {
    const name = String(title || '').trim();
    const key = `${ref}|${kind}:${id}`;
    if (!name || seen.has(key)) return;
    seen.add(key);
    const task = byRef.get(ref);
    out.push({ key, ref, kind, id: String(id), title: name, taskTitle: (task && task.title) || '', lastUsed: Number(lastUsed) || 0, agent: agent || null });
  };
  for (const entry of Array.isArray(recent) ? recent : []) add(`${entry.sourceKey}|${entry.taskId}`, 'terminal', entry.terminalId, entry.title, entry.lastUsed, entry.agent);
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const rows = task && task.sessions && Array.isArray(task.sessions.rows) ? task.sessions.rows : [];
    for (const row of rows) add(task.ref, row.kind || 'terminal', row.id, row.title, 0, null);
  }
  return out;
}

const byScore = (a, b) => (b.score - a.score) || (b.used - a.used) || (a.order - b.order);
const row = (kind, key, title, tokens, extra) => ({ kind, key: `${kind}:${key}`, title, pieces: highlight(title, tokens), ...extra });
const take = (list, limit) => list.sort(byScore).slice(0, limit);

// The groups for a typed text, in the order drawn: Apps (on), Plugins, Sessions, Tasks, Settings, then Turned off. { tokens, groups: [{ id, title, rows }], rows } (`rows`: every
// row in drawing order, what the arrow keys walk). Nothing is returned for an empty text (the bar shows its empty state, `emptyState`).
//   apps       appRows(...)           sessions  sessionEntries(...)           tasks  state.taskList.tasks ({ ref, title })
//   recent     the map of apps-recent.mjs (the tie-break: the app opened last comes first)
//   t          the translation of the page (the English words always match too)
export function searchCommands(query, { apps = [], plugins = [], sessions = [], tasks = [], links = [], recent = {}, t = plain, limits = LIMITS } = {}) {
  const tokens = queryTokens(query);
  if (!tokens.length) return { tokens, groups: [], rows: [] };
  const appMatches = apps.map((app, order) => {
    const titles = [app.title, t(app.title), ...app.ids];
    const score = bestOf(tokens, titles, [app.summary, t(app.summary), app.id]);
    return { app, order, score, used: recent[app.id] || 0 };
  }).filter(item => item.score > 0);
  const appRowOf = ({ app }) => row('app', app.id, t(app.title), tokens, {
    id: app.id, icon: app.icon, subtitle: t(app.summary), off: !app.on, pinned: app.pinned, opens: app.opens, settingsId: app.settingsId
  });
  const onRows = appMatches.filter(item => item.app.on).sort(byScore).map(appRowOf);
  const offRows = appMatches.filter(item => !item.app.on).sort(byScore).map(appRowOf);
  const sessionRows = take(sessions.map((entry, order) => ({ entry, order, score: bestOf(tokens, [entry.title]), used: entry.lastUsed })).filter(item => item.score > 0), limits.sessions)
    .map(({ entry }) => row('session', entry.key, entry.title, tokens, { icon: 'terminalKeyboard', subtitle: keep(entry.taskTitle), ref: entry.ref, sessionKind: entry.kind, sessionId: entry.id }));
  const taskRows = take(tasks.filter(task => task && task.ref && String(task.title || '').trim()).map((task, order) => ({ task, order, score: bestOf(tokens, [task.title]), used: 0 })).filter(item => item.score > 0), limits.tasks)
    .map(({ task }) => row('task', task.ref, task.title, tokens, { icon: 'folder', subtitle: t('Task'), ref: task.ref }));
  // The links of the tasks (h5.js `linkIndex`; "Task links" in docs/design/task-links.md): found by name, host and task title.
  const linkRows = take(links.map((entry, order) => ({ entry, order, score: bestOf(tokens, [entry.name], [entry.host, entry.taskTitle]), used: 0 })).filter(item => item.score > 0), limits.links)
    .map(({ entry }) => row('link', `${entry.ref}:${entry.id}`, entry.name, tokens, { icon: 'link', subtitle: keep(entry.taskTitle), ref: entry.ref, url: entry.url }));
  // The plugins (catalogEntries without the features): found by name, each opens its page.
  const pluginRows = take(plugins.map((entry, order) => ({ entry, order, score: bestOf(tokens, [entry.title, entry.name], [entry.description]), used: 0 })).filter(item => item.score > 0), limits.plugins)
    .map(({ entry }) => row('plugin', entry.id, entry.title, tokens, { icon: pluginIcon(entry), id: entry.id, subtitle: [KIND_WORD[entry.kind] ? t(KIND_WORD[entry.kind]) : '', entry.installed ? '' : t('Not installed')].filter(Boolean).join(' \u00b7 ') }));
  const named = new Set(pluginRows.map(item => item.title));
  const settingRows = searchSettings(query, { t }).filter(result => !named.has(result.title)).slice(0, limits.settings)
    .map(result => row('setting', result.id, result.title, tokens, { icon: 'setting', subtitle: result.groupTitle, section: result.section }));
  const groups = [
    { id: 'apps', title: 'Apps', rows: onRows }, { id: 'plugins', title: 'Plugins', rows: pluginRows }, { id: 'sessions', title: 'Sessions', rows: sessionRows }, { id: 'tasks', title: 'Tasks', rows: taskRows }, { id: 'links', title: 'Links', rows: linkRows },
    { id: 'settings', title: 'Settings', rows: settingRows }, { id: 'off', title: 'Turned off', rows: offRows },
  ].filter(group => group.rows.length);
  return { tokens, groups, rows: groups.flatMap(group => group.rows) };
}

// "Jump back to" of the empty state: the sessions that wait for the person (a question, or finished and not seen yet) or run, waiting ones first, at most `limit`, never the
// shown one. `activity`: state.terminalActivity ({ sourceKey: { taskId: { terminalId: 'running' | 'select' | 'accept' | 'done' } } }), `sessions`: sessionEntries(...) (only a
// session with a title is a row: its name is what the person knows it by), `shown`: state.shownTarget. Rows have the shape of a search result's session row.
export function jumpBack({ activity = {}, sessions = [], shown = null, t = plain, limit = LIMITS.jump } = {}) {
  const byKey = new Map(sessions.map(entry => [`${entry.ref}|${entry.id}`, entry]));
  const own = shown ? `${shown.sourceKey}|${shown.taskId}|${shown.terminalId}` : '';
  const waiting = [];
  const running = [];
  for (const sourceKey of Object.keys(activity || {})) {
    for (const taskId of Object.keys(activity[sourceKey] || {})) {
      for (const terminalId of Object.keys(activity[sourceKey][taskId] || {})) {
        const state = activity[sourceKey][taskId][terminalId];
        const key = `${sourceKey}|${taskId}|${terminalId}`;
        const entry = byKey.get(key);
        if (!entry || entry.kind !== 'terminal' || key === own) continue;
        if (state === 'running') running.push({ entry, state });
        else if (state === 'select' || state === 'accept' || state === 'done') waiting.push({ entry, state });
      }
    }
  }
  return [...waiting, ...running].slice(0, limit).map(({ entry, state }) => {
    const status = state === 'running' ? t('Running') : t('Needs you');
    return {
      kind: 'session', key: `jump:${entry.key}`, title: entry.title, pieces: [{ text: entry.title, hit: false }], icon: 'terminalKeyboard',
      subtitle: entry.taskTitle ? `${status} \u00b7 ${keep(entry.taskTitle)}` : status, status: state === 'running' ? 'running' : 'waiting', ref: entry.ref, sessionKind: entry.kind, sessionId: entry.id,
    };
  });
}

// The doors of "Suggestions": New session (the shown task gets a session; with no task shown, a new task is the way in). New mind map is not here: a mind map is made inside
// the Mind maps view, which has no door for it ("Built in step 5" in docs/design/apps-built-steps-1-5.md).
export function suggestions({ shown = null, t = plain } = {}) {
  const make = (id, title, icon) => ({ kind: 'suggestion', key: `suggestion:${id}`, id, title: t(title), pieces: [{ text: t(title), hit: false }], icon });
  return [shown && shown.sourceKey && shown.taskId ? make('new-session', 'New session', 'add') : make('new-task', 'New task', 'add')];
}

// The empty state: `recent` the apps (on) opened last, newest first, at most LIMITS.recent (none opened yet: none, the grid below holds them all); `all` every app that is on, in
// the registry's order (the grid), `allTile` the tile that opens the All apps page (after the grid); `jump` the sessions that wait or run; `suggestions`. `rows` is every row in the
// order drawn, what the arrow keys walk. Rows have the shape of the search's rows.
//   activity, sessions, shown   as `jumpBack`
export function emptyState({ apps = [], recent = {}, activity = {}, sessions = [], shown = null, t = plain, limits = LIMITS } = {}) {
  const on = apps.filter(app => app.on);
  const rowOf = app => ({ kind: 'app', key: `app:${app.id}`, title: t(app.title), pieces: [{ text: t(app.title), hit: false }], id: app.id, icon: app.icon, subtitle: t(app.summary), off: false, pinned: app.pinned, opens: app.opens, settingsId: app.settingsId });
  const byId = new Map(on.map(app => [app.id, app]));
  const latest = recentIds(recent, on.map(app => app.id), limits.recent).map(id => rowOf(byId.get(id)));
  const all = on.map(rowOf);
  const allTile = { kind: 'all-apps', key: 'all-apps', id: 'all-apps', title: t('All apps'), pieces: [{ text: t('All apps'), hit: false }], icon: 'prototypes' };
  const jump = jumpBack({ activity, sessions, shown, t, limit: limits.jump });
  const ideas = suggestions({ shown, t });
  return { recent: latest, all, allTile, jump, suggestions: ideas, rows: [...latest, ...all, allTile, ...jump, ...ideas] };
}

// The row after a key: ArrowDown or ArrowRight forward, ArrowUp or ArrowLeft back, Home and End the ends; wraps. `null` for a key that does not move.
export function moveRow(index, key, count) {
  if (!(count > 0)) return 0;
  const last = count - 1;
  if (key === 'ArrowDown' || key === 'ArrowRight') return index >= last ? 0 : index + 1;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return index <= 0 ? last : index - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  return null;
}

// What Enter (or a tap) on a row does, as a plain description the bar acts on: { type, ... }. An app that is off is turned on first (`turnOn`).
export function actionOf(item) {
  if (!item) return null;
  if (item.kind === 'app') return { type: 'app', id: item.id, turnOn: Boolean(item.off), opens: item.opens, settingsId: item.settingsId };
  if (item.kind === 'all-apps') return { type: 'all-apps' };
  if (item.kind === 'suggestion') return { type: 'suggestion', id: item.id };
  if (item.kind === 'session') return { type: 'session', ref: item.ref, row: { kind: item.sessionKind, id: item.sessionId } };
  if (item.kind === 'task') return { type: 'task', ref: item.ref, row: { kind: 'task' } };
  if (item.kind === 'link') return { type: 'link', ref: item.ref, url: item.url };
  if (item.kind === 'setting') return { type: 'setting', section: item.section };
  if (item.kind === 'plugin') return { type: 'setting', section: `plugin:${item.id}` };
  return null;
}
