// The pure part of All apps and the app menus ("Built in step 5" in docs/design/apps-built-steps-1-5.md; AllApps.jsx, AppMenu.jsx, CommandBar.jsx): which tiles the page
// draws, the hint under the grid, the items of an app's menu, and how a pin or an unpin is carried out and put back. No React and no requests (apps-actions.mjs sends them).
//
// The pins are ONE list in the order of their pin time (services/apps-enabled.js). The wide rail lists every pinned app first, so pinning there only adds one. The phone
// bar has one place and shows the first pin, so pinning on a phone puts the app first and the app that was on the bar gives up its pin.

// The mark of a pinned tile or row. Not just "Pinned": the dictionary is keyed by the English text, and "Pinned" already means a pinned plugin version there.
export const PINNED_MARK = 'Pinned app';
export const PINNED_HINT = 'Pinned apps are first on the rail; the phone bar shows the first one';

// The place of this layout: the phone's bar or the wide rail (the words of the menu and the capsule).
export const placeOf = wide => ({ name: wide ? 'rail' : 'bar' });

// The tiles of the page from the rows of `appRows` (command-index.mjs): the apps that are on (the grid, in the registry's order) and the ones that are off (Add apps).
export function tilesOf(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return { on: list.filter(app => app.on), off: list.filter(app => !app.on) };
}

// The pinned apps in the order of their pin time, from the answer of GET /api/apps (`pins.order`); the ids that the apps list does not know are dropped.
export function pinOrder(data) {
  const order = data && data.pins && Array.isArray(data.pins.order) ? data.pins.order.filter(id => typeof id === 'string') : [];
  const known = new Set((data && Array.isArray(data.apps) ? data.apps : []).map(app => app && app.id));
  return known.size ? order.filter(id => known.has(id)) : order;
}

// The items of an app's menu, in order: { id, label, danger? }. `app` is a row of `appRows`; `wide` the layout. An app that is on: Open, Pin or Unpin (when it can be
// pinned), its settings (when it has a page of its own and settings: an app that opens its settings already has them in Open) and Turn off (when it can be turned off).
// An app that is off: Turn on, and its settings.
export function menuItems(app, { wide = false } = {}) {
  const items = [];
  const settings = app.opens === 'page' && app.settingsAt ? [{ id: 'settings', label: 'App settings' }] : [];
  if (!app.on) return [{ id: 'on', label: 'Turn on' }, ...settings];
  items.push({ id: 'open', label: 'Open' });
  if (app.pinnable) items.push(app.pinned ? { id: 'unpin', label: 'Unpin' } : { id: 'pin', label: wide ? 'Pin to rail' : 'Pin to bar' });
  items.push(...settings);
  if (app.canDisable) items.push({ id: 'off', label: 'Turn off', danger: true });
  return items;
}

// The steps that turn the pin list `current` into `target`: the apps after their common start are unpinned (in order), then the target's are pinned (in order, so
// their pin times are in that order). Each step is a body of PUT /api/apps/<id>: { id, pinned }.
export function reorderSteps(current, target) {
  const now = Array.isArray(current) ? current : [];
  const want = Array.isArray(target) ? target : [];
  let same = 0;
  while (same < now.length && same < want.length && now[same] === want[same]) same += 1;
  return [...now.slice(same).map(id => ({ id, pinned: false })), ...want.slice(same).map(id => ({ id, pinned: true }))];
}

// Pinning `id` for this layout: { steps, target, dropped, already }. `order`: the pins now. `dropped`: the app that gives up its place (null when there is room).
//   computer: the app is added after the pins there are; nothing is ever replaced.
//   phone: the app comes first, the bar has one place. No pins: one step. The bar's app is dropped (and the rest keep their places after the new one). An app that is
//   pinned already but not first moves to the front, and nothing is dropped.
export function planPin(order, id, wide) {
  const pins = Array.isArray(order) ? order : [];
  const has = pins.includes(id);
  if (wide) {
    if (has) return { steps: [], target: pins, dropped: null, already: true };
    return { steps: [{ id, pinned: true }], target: [...pins, id], dropped: null, already: false };
  }
  if (pins[0] === id) return { steps: [], target: pins, dropped: null, already: true };
  const rest = pins.filter(other => other !== id);
  const dropped = has || !rest.length ? null : rest[0];
  const target = [id, ...(dropped ? rest.slice(1) : rest)];
  return { steps: reorderSteps(pins, target), target, dropped, already: false };
}

// Unpinning: one step (null steps when the app is not pinned).
export function planUnpin(order, id) {
  const pins = Array.isArray(order) ? order : [];
  if (!pins.includes(id)) return { steps: [], target: pins };
  return { steps: [{ id, pinned: false }], target: pins.filter(other => other !== id) };
}

// The steps that put the list back as it was (`before`) from the list as it is now (`now`): the Undo of a pin or an unpin.
export const undoSteps = (now, before) => reorderSteps(now, before);

// The path and body of a step: `PUT /api/apps/<id>` with { pinned }. `query`: the platform query of android-apps.mjs (the answer then lists the Android-only apps too).
export function stepRequest(step, query = '') {
  return { path: `/api/apps/${encodeURIComponent(step.id)}${query}`, body: { pinned: step.pinned } };
}

// The capsule's words (English; the page's dictionary turns the pieces into Chinese: the titles are captured and translated by themselves).
export function pinText(title, place, dropped) {
  return dropped ? `Pinned ${title} to the ${place.name}, replacing ${dropped}` : `Pinned ${title} to the ${place.name}`;
}
export const unpinText = title => `Unpinned ${title}`;
export const offText = title => `${title} turned off`;

// The arrow keys over a grid of buttons (the Apps panel and sheet). `rects`: the buttons' boxes ({ left, top, width, height }) in DOM order, `index` the focused one.
// Left and Right step through them, Home and End go to the ends, Up and Down go to the nearest button of the row above or below. Returns the index to focus, or -1.
export function gridMove(key, index, rects) {
  const count = Array.isArray(rects) ? rects.length : 0;
  if (!count || index < 0 || index >= count) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight') return Math.min(count - 1, index + 1);
  if (key === 'ArrowLeft') return Math.max(0, index - 1);
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return -1;
  const down = key === 'ArrowDown';
  const from = rects[index];
  const middle = rect => rect.left + rect.width / 2;
  const rows = rects.map((rect, i) => ({ rect, i })).filter(({ rect }) => (down ? rect.top >= from.top + from.height - 1 : rect.top + rect.height <= from.top + 1));
  if (!rows.length) return index;
  const near = down ? Math.min(...rows.map(({ rect }) => rect.top)) : Math.max(...rows.map(({ rect }) => rect.top));
  const row = rows.filter(({ rect }) => Math.abs(rect.top - near) < from.height / 2);
  return row.reduce((best, item) => (Math.abs(middle(item.rect) - middle(from)) < Math.abs(middle(best.rect) - middle(from)) ? item : best)).i;
}
