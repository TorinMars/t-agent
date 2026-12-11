// The index of the search and command bar (CommandBar.jsx; "The search and command bar" and "Built in step 4" in docs/design/apps-and-navigation.md). Pure functions, no
// React and no requests: the bar gives them what the page knows (the apps of GET /api/apps, the task list, the recent sessions) and draws what they return.
//
// What is searched: NAMES AND TITLES ONLY (the plan's open point 2): the apps (title, older ids and the registry's one line), the titles of sessions and tasks, and the
// words of the settings (`settings-search.mjs`). Never terminal output, notes, mind map text, drafts or mail: none of them is handed to this file. The apps that are off
// are listed last, marked "Off"; Enter on one turns it on and opens it (open point 1). Mind map titles are not indexed (see "Built in step 4").
import { appsFor } from './apps-registry.mjs';
import { highlight, queryTokens, searchSettings } from './settings-search.mjs';
import { recentIds } from './apps-recent.mjs';

export const LIMITS = { sessions: 6, tasks: 6, settings: 6, recent: 4 };
const plain = text => text;
const fold = text => String(text || '').toLowerCase().normalize('NFKC');

// The doors that open an app with a page (`ui.actions`): the registry's `screen` says whether it has one; this says which action.
export const APP_DOORS = { maps: 'openMindmaps', learn: 'openLearn', protos: 'openPrototypes', mail: 'openMail' };
// The actions that close the open app, for a result that must come out from under it (a session, a task).
export const APP_CLOSERS = { maps: 'closeMindmaps', learn: 'closeLearn', protos: 'closePrototypes', mail: 'closeMail' };

// The Settings id that opens an app that has no page of its own (Browser extension, Usage time, Memories): the plugin page of its older id, else its first part.
export function settingsIdOf(entry) {
  return entry.aliases.settings.find(id => id.startsWith('plugin:')) || entry.settings.parts[0] || null;
}

// The apps the bar lists, in the registry's order: the apps (not the core entries) that have a screen on the platform, each with whether it is on and pinned.
// `data`: the answer of GET /api/apps, or null while it is not read or was refused (an older engine): then every app counts as it is by default.
export function appRows(data, { platform = 'web' } = {}) {
  const listed = new Map((data && Array.isArray(data.apps) ? data.apps : []).filter(app => app && typeof app.id === 'string').map(app => [app.id, app]));
  return appsFor(platform).filter(entry => entry.kind === 'app').map(entry => {
    const answer = listed.get(entry.id);
    const opensPage = Object.hasOwn(APP_DOORS, entry.id);
    return {
      id: entry.id, title: entry.title, summary: entry.summary, icon: entry.icon, ids: entry.aliases.ids,
      on: answer ? answer.on !== false : entry.default === 'on', pinned: Boolean(answer && answer.pinned),
      opens: opensPage ? 'page' : 'settings', settingsId: opensPage ? null : settingsIdOf(entry),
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

// The groups for a typed text, in the order drawn: Apps (on), Sessions, Tasks, Settings, then Turned off. { tokens, groups: [{ id, title, rows }], rows } (`rows`: every
// row in drawing order, what the arrow keys walk). Nothing is returned for an empty text (the bar shows its empty state, `emptyState`).
//   apps       appRows(...)           sessions  sessionEntries(...)           tasks  state.taskList.tasks ({ ref, title })
//   recent     the map of apps-recent.mjs (the tie-break: the app opened last comes first)
//   t          the translation of the page (the English words always match too)
export function searchCommands(query, { apps = [], sessions = [], tasks = [], recent = {}, t = plain, limits = LIMITS } = {}) {
  const tokens = queryTokens(query);
  if (!tokens.length) return { tokens, groups: [], rows: [] };
  const appMatches = apps.map((app, order) => {
    const titles = [app.title, t(app.title), ...app.ids];
    const score = bestOf(tokens, titles, [app.summary, t(app.summary), app.id]);
    return { app, order, score, used: recent[app.id] || 0 };
  }).filter(item => item.score > 0);
  const appRowOf = ({ app }) => row('app', app.id, t(app.title), tokens, {
    id: app.id, icon: app.icon, subtitle: t(app.summary), off: !app.on, pinned: app.pinned, opens: app.opens, settingsId: app.settingsId,
  });
  const onRows = appMatches.filter(item => item.app.on).sort(byScore).map(appRowOf);
  const offRows = appMatches.filter(item => !item.app.on).sort(byScore).map(appRowOf);
  const sessionRows = take(sessions.map((entry, order) => ({ entry, order, score: bestOf(tokens, [entry.title]), used: entry.lastUsed })).filter(item => item.score > 0), limits.sessions)
    .map(({ entry }) => row('session', entry.key, entry.title, tokens, { icon: 'terminalKeyboard', subtitle: entry.taskTitle, ref: entry.ref, sessionKind: entry.kind, sessionId: entry.id }));
  const taskRows = take(tasks.filter(task => task && task.ref && String(task.title || '').trim()).map((task, order) => ({ task, order, score: bestOf(tokens, [task.title]), used: 0 })).filter(item => item.score > 0), limits.tasks)
    .map(({ task }) => row('task', task.ref, task.title, tokens, { icon: 'folder', subtitle: t('Task'), ref: task.ref }));
  const settingRows = searchSettings(query, { t }).slice(0, limits.settings)
    .map(result => row('setting', result.id, result.title, tokens, { icon: 'setting', subtitle: result.groupTitle, section: result.section }));
  const groups = [
    { id: 'apps', title: 'Apps', rows: onRows }, { id: 'sessions', title: 'Sessions', rows: sessionRows }, { id: 'tasks', title: 'Tasks', rows: taskRows },
    { id: 'settings', title: 'Settings', rows: settingRows }, { id: 'off', title: 'Turned off', rows: offRows },
  ].filter(group => group.rows.length);
  return { tokens, groups, rows: groups.flatMap(group => group.rows) };
}

// The empty state: `recent` the apps (on) opened last, newest first, at most LIMITS.recent (none opened yet: none, the grid below holds them all); `all` every app that is on, in
// the registry's order (the grid; the full All apps page with pin and unpin is step 5). Rows have the shape of the search's app rows.
export function emptyState({ apps = [], recent = {}, t = plain, limits = LIMITS } = {}) {
  const on = apps.filter(app => app.on);
  const rowOf = app => ({ kind: 'app', key: `app:${app.id}`, title: t(app.title), pieces: [{ text: t(app.title), hit: false }], id: app.id, icon: app.icon, subtitle: t(app.summary), off: false, pinned: app.pinned, opens: app.opens, settingsId: app.settingsId });
  const byId = new Map(on.map(app => [app.id, app]));
  const latest = recentIds(recent, on.map(app => app.id), limits.recent).map(id => rowOf(byId.get(id)));
  const all = on.map(rowOf);
  return { recent: latest, all, rows: [...latest, ...all] };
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
  if (item.kind === 'session') return { type: 'session', ref: item.ref, row: { kind: item.sessionKind, id: item.sessionId } };
  if (item.kind === 'task') return { type: 'task', ref: item.ref, row: { kind: 'task' } };
  if (item.kind === 'setting') return { type: 'setting', section: item.section };
  return null;
}
