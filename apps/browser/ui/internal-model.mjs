// The pure logic of the browser's own pages (item 1.5: downloads, history, bookmarks): sizes, the status line of a download, the day groups of the
// history and the folder list of the bookmark manager. No React, no DOM; tested by test/browser-app-ui.test.js.

import downloadTypes from '../main/download-types.js';

const { mayOpen } = downloadTypes;
const baseName = file => String(file).split('/').pop();

export const INTERNAL_PAGES = Object.freeze(['downloads', 'history', 'bookmarks', 'import', 'settings', 'extensions', 'site-settings', 'newtab']);

// The page a tagent-browser:// address shows: its host name.
export const pageOfLocation = hostname => (INTERNAL_PAGES.includes(String(hostname || '').toLowerCase()) ? String(hostname).toLowerCase() : 'downloads');

// 1536 -> "1.5 KB". Decimal units, as macOS shows them.
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1000) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = -1;
  while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++; }
  return `${size >= 100 || Number.isInteger(size) ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

export const isRunning = entry => entry.state === 'progressing' || entry.state === 'paused';
export const isFinished = entry => !isRunning(entry);

// A download's progress in percent, or null when the size is not known.
export function percentOf(entry) {
  if (!entry.totalBytes) return null;
  return Math.max(0, Math.min(100, Math.round((entry.receivedBytes / entry.totalBytes) * 100)));
}

// The host of an address, for the line under a title.
export function hostOfUrl(url) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return String(url || ''); }
}

// The first letter shown in place of a favicon.
export function letterOf(title, url) {
  const text = hostOfUrl(url) || title || '';
  return text ? text.slice(0, 1).toUpperCase() : '';
}

// What a download row says under its name: { kind, ... }; the page turns it into words.
//   progressing: 12 MB of 45 MB (27%)     paused: Paused, 12 MB of 45 MB     completed: 45 MB     cancelled / interrupted / missing
export function statusOf(entry) {
  if (entry.state === 'completed') return entry.missing ? { kind: 'missing' } : { kind: 'completed', size: formatBytes(entry.totalBytes || entry.receivedBytes) };
  if (entry.state === 'cancelled') return { kind: 'cancelled' };
  if (entry.state === 'interrupted') return { kind: entry.restarted ? 'restarted' : 'interrupted' };
  const percent = percentOf(entry);
  return { kind: entry.state === 'paused' ? 'paused' : 'progressing', received: formatBytes(entry.receivedBytes), total: entry.totalBytes ? formatBytes(entry.totalBytes) : '', percent };
}

// Which buttons a download row has, in order.
export function actionsOf(entry) {
  if (entry.state === 'progressing') return ['pause', 'cancel'];
  if (entry.state === 'paused') return ['resume', 'cancel'];
  if (entry.state === 'completed' && !entry.missing) return mayOpen(baseName(entry.path || entry.filename)) ? ['open', 'show', 'remove'] : ['show', 'remove'];
  return ['retry', 'remove'];
}

// Downloads that match a filter text (file name or address), in the order they come.
export function filterDownloads(entries, text) {
  const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter(entry => words.every(word => entry.filename.toLowerCase().includes(word) || entry.url.toLowerCase().includes(word)));
}

// The history's visits in groups by local day: [{ key: '2026-12-21', day: Date at midnight, entries }], newest first.
export function groupByDay(entries) {
  const groups = [];
  for (const entry of entries) {
    const date = new Date(entry.time);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.entries.push(entry);
    else groups.push({ key, day: new Date(date.getFullYear(), date.getMonth(), date.getDate()), entries: [entry] });
  }
  return groups;
}

// 'today' | 'yesterday' | 'other' for a day group, against `now`.
export function dayKind(day, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((start - day.getTime()) / 86400000);
  return diff === 0 ? 'today' : diff === 1 ? 'yesterday' : 'other';
}

// The ranges of "Clear browsing data": the value goes to history.clear(range).
export const CLEAR_RANGES = Object.freeze([
  { value: 'hour', label: 'Last hour' },
  { value: 'day', label: 'Last 24 hours' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 4 weeks' },
  { value: 'all', label: 'All time' },
]);

// The bookmark manager's folder list: every folder of the tree in order with its depth, `[{ id, title, depth, root }]`. `skip` leaves out a folder and
// everything in it (the folders a folder cannot be moved into).
export function folderList(tree, skip = null) {
  const out = [];
  const visit = (nodes, depth) => {
    for (const node of nodes) {
      if (node.kind !== 'folder' || node.id === skip) continue;
      out.push({ id: node.id, title: node.title, depth, root: Boolean(node.root) });
      visit(node.children || [], depth + 1);
    }
  };
  visit(tree, 0);
  return out;
}

// The node of the tree with this id, or null.
export function findNode(tree, id) {
  for (const node of tree) {
    if (node.id === id) return node;
    const inside = node.children ? findNode(node.children, id) : null;
    if (inside) return inside;
  }
  return null;
}

// The path of folder titles from the top to a node: ['Bookmarks bar', 'Work'].
export function pathTo(tree, id, trail = []) {
  for (const node of tree) {
    const here = [...trail, node.title];
    if (node.id === id) return here;
    const inside = node.children ? pathTo(node.children, id, here) : null;
    if (inside) return inside;
  }
  return null;
}

// ---- Site settings (tagent-browser://site-settings) and clearing data ----

const PERMISSION_LABELS = Object.freeze({
  camera: 'Camera', microphone: 'Microphone', geolocation: 'Location', notifications: 'Notifications', 'clipboard-read': 'Reading the clipboard',
  midiSysex: 'MIDI devices', 'local-network': 'Devices on the local network',
});
export const permissionLabel = kind => PERMISSION_LABELS[kind] || (kind.startsWith('open-external:') ? `Opening ${kind.slice(14)}: links` : kind);

// The rows of a site: the permissions that have a saved choice, or with `all` every permission ('ask' when nothing is saved), in the order of `kinds`.
export function siteRows(site, kinds, all = false) {
  const saved = site.permissions || {};
  const order = [...kinds, ...Object.keys(saved).filter(kind => !kinds.includes(kind)).sort()];
  return order.filter(kind => all || saved[kind]).map(kind => ({ kind, value: saved[kind] || 'ask' }));
}

// The kinds "Clear browsing data" offers, in order; `ranged` says whether a kind follows the time range.
export const CLEAR_KINDS = Object.freeze([
  { key: 'history', label: 'Browsing history', ranged: true, on: true },
  { key: 'downloads', label: 'Download history', ranged: true, on: false },
  { key: 'cookies', label: 'Cookies and other site data', ranged: false, on: false },
  { key: 'cache', label: 'Cached files', ranged: false, on: false },
]);
