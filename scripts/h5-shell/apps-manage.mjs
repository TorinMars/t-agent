// The pure part of "Manage apps" (AppsManage.jsx; "Migration" step 3 in docs/design/apps-and-navigation.md): which rows the list shows from the answer of
// GET /api/apps, and which linked engines ignore the list. No React and no requests.

// The rows of the list: the apps (not the core entries, which are always on and have no switch) in the registry's order, each with where it is pinned
// (`pinLabel`: 'bar' for the one on the phone bar, 'rail' for the others, first on the wide rail, '' when it is not pinned). `data`: the answer of GET /api/apps.
export function appsOfList(data) {
  const apps = data && Array.isArray(data.apps) ? data.apps : [];
  const pins = data && data.pins && typeof data.pins === 'object' ? data.pins : {};
  return apps.filter(app => app && app.kind === 'app').map(app => ({
    id: app.id, title: app.title, summary: app.summary, icon: app.icon, on: app.on !== false, pinned: Boolean(app.pinned),
    pinLabel: app.pinned ? (pins.bar === app.id ? 'bar' : 'rail') : '',
  }));
}

// The names of the engines that ignore the list: `results` is [{ name, old }] (old: a 404 of GET /api/apps through the link, or a version without per-device settings).
export const olderEngines = results => (Array.isArray(results) ? results : []).filter(item => item && item.old && typeof item.name === 'string' && item.name).map(item => item.name).sort();
