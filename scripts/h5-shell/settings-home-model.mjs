// The pure part of the Settings home ("The Settings home" in docs/design/apps-and-navigation.md; Settings.jsx): the rows of its four sections, which apps get a row of their
// own (at most five: the pinned ones first, then the most used in the last 30 days), the status line of an app and the use shown on its page. No React, no requests.
import { SECTIONS, GROUPS } from './settings-groups.mjs';
import { appRows } from './command-index.mjs';
import { pinOrder } from './all-apps-model.mjs';
import { appById } from './apps-registry.mjs';

export const MAX_APP_ROWS = 5;
export const appPageId = id => `app:${id}`;

// Seconds of use in the last 30 days of an app: `usage` is `summary.surfaces` of GET /api/usage-time/summary?range=30d (seconds per surface); an app without a surface, or
// without data, has 0.
export const useOf = (entry, usage) => (entry && entry.surface && usage && Number.isFinite(Number(usage[entry.surface])) ? Number(usage[entry.surface]) : 0);

// The apps that are on, in the order of the home: the pinned ones in the order of their pin time, then by use (most first), then in the registry's order. `data`: the answer of
// GET /api/apps, or null (every app counts as it is by default).
export function enabledApps(data, usage = {}) {
  const rows = appRows(data).filter(app => app.on);
  const order = pinOrder(data);
  const rank = app => { const at = order.indexOf(app.id); return at < 0 ? Infinity : at; };
  return rows.map((app, index) => ({ app, index, use: useOf(appById(app.id), usage), rank: rank(app) }))
    .sort((a, b) => a.rank - b.rank || b.use - a.use || a.index - b.index)
    .map(item => item.app);
}

// The line under an app's name in the home and on its page: "On · Pinned to the bar" / "On · Pinned to the rail" / "On" / "Off". The first pin is the one on the phone's bar, the
// others are on the rail (as Manage apps says it, `pinLabel` of apps-manage.mjs).
export function statusOf(app, { order = [] } = {}) {
  if (!app.on) return 'Off';
  if (!app.pinned) return 'On';
  return order.indexOf(app.id) > 0 ? 'On · Pinned to the rail' : 'On · Pinned to the bar';
}

// The rows of the four sections: [{ id, title, rows: [{ key, type, ... }] }]. A row is one of
//   group     { id }                   a group page of the Settings page (settings-groups.mjs)
//   page      { id, page }             T-Attention, Manage apps: a page that opens over the home
//   app       { id, page, icon, title, summary, status }   an app that is on (at most MAX_APP_ROWS)
//   all-apps  { count }                "All apps (n)", only when more apps are on than rows are shown
//   android   {}                       the line "Android-only apps", only on an Android phone's list
// `data`: GET /api/apps (or null); `usage`: the surfaces of the 30 days; `android`: the page runs in the Android app.
export function homeSections({ data = null, usage = {}, android = false } = {}) {
  const on = enabledApps(data, usage);
  const shown = on.slice(0, MAX_APP_ROWS);
  const order = pinOrder(data);
  return SECTIONS.map(section => {
    const rows = [];
    for (const group of GROUPS.filter(item => item.section === section.id)) {
      if (group.id === 'plugins') {
        for (const app of shown) rows.push({ key: `app-${app.id}`, type: 'app', id: app.id, page: appPageId(app.id), icon: app.icon, title: app.title, summary: app.summary, status: statusOf(app, { order }) });
        if (on.length > shown.length) rows.push({ key: 'all-apps', type: 'all-apps', count: on.length });
        if (android) rows.push({ key: 'android', type: 'android' });
      }
      rows.push({ key: group.id, type: group.type, id: group.id, page: group.page || '', title: group.title, summary: group.summary });
    }
    return { id: section.id, title: section.title, rows };
  });
}

// The use shown on an app's page: { week, month } in seconds from two summaries (`surfaces` of range 'week' and '30d'), or null when recording is off, the app has no surface
// or a summary is missing.
export function useLines(entry, week, month) {
  if (!entry || !entry.surface || !week || !month || week.enabled === false || month.enabled === false) return null;
  return { week: useOf(entry, week.surfaces), month: useOf(entry, month.surfaces) };
}
