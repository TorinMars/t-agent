// The pure logic of the browser's chrome UI (item 1.4): no React, no DOM, no Electron. The tab list as a reducer over the events of
// main/ipc-surface.js, the address field's display rules, the lock state, the zoom label and where a dragged tab lands.
// Tested by test/browser-app-ui.test.js and, through the real bundle, by scripts/test-browser-ui-browser.cjs.

export const EMPTY = Object.freeze({ tabs: Object.freeze({}), order: Object.freeze([]), activeId: null });

const patchTab = (state, id, fields) => (state.tabs[id] ? { ...state, tabs: { ...state.tabs, [id]: { ...state.tabs[id], ...fields } } } : state);

// The first answer of list() ({ tabs, activeId }) replaces what the UI knows.
export function fromList(list) {
  const tabs = {};
  const order = [];
  for (const tab of (list && list.tabs) || []) { tabs[tab.id] = tab; order.push(tab.id); }
  return { tabs, order, activeId: list && list.activeId !== undefined ? list.activeId : null };
}

// One event of the tab surface ({ name, payload }) applied to the state; an unknown name or a tab that is not known changes nothing.
export function reduce(state, name, payload) {
  switch (name) {
    case 'list': return fromList(payload);
    case 'created': {
      const { tab, index } = payload;
      const order = state.order.filter(id => id !== tab.id);
      order.splice(Number.isInteger(index) ? Math.min(index, order.length) : order.length, 0, tab.id);
      return { ...state, tabs: { ...state.tabs, [tab.id]: tab }, order };
    }
    case 'closed': {
      if (!state.tabs[payload.id]) return state;
      const tabs = { ...state.tabs };
      delete tabs[payload.id];
      return { ...state, tabs, order: state.order.filter(id => id !== payload.id), activeId: state.activeId === payload.id ? null : state.activeId };
    }
    case 'activated': return { ...state, activeId: payload.id };
    case 'title': return patchTab(state, payload.id, { title: payload.title });
    case 'url': return patchTab(state, payload.id, { url: payload.url, canGoBack: payload.canGoBack, canGoForward: payload.canGoForward });
    case 'loading': return patchTab(state, payload.id, { loading: payload.loading });
    case 'favicon': return patchTab(state, payload.id, { favicon: payload.favicon });
    case 'flags': return patchTab(state, payload.id, { pinned: payload.pinned === true, muted: payload.muted === true, audible: payload.audible === true });
    case 'agent': return patchTab(state, payload.id, { agent: payload.agent === true }); // item 2.2
    case 'security': return patchTab(state, payload.id, { certificateError: payload.certificateError === true }); // "Not secure" (site-host.js)
    case 'moved': {
      if (!state.tabs[payload.id]) return state;
      const order = state.order.filter(id => id !== payload.id);
      order.splice(Math.max(0, Math.min(payload.index, order.length)), 0, payload.id);
      return { ...state, order };
    }
    default: return state;
  }
}

export const activeTab = state => (state.activeId !== null && state.tabs[state.activeId]) || null;

// ---- The address field ----

export const isBlank = url => !url || url === 'about:blank';

// What the field shows for a tab's address when the person is not typing: nothing for a blank page, else the address as it is.
export const addressText = url => (isBlank(url) ? '' : String(url));

// The text of a tab: its title, else its address, else "New Tab".
export function tabTitle(tab) {
  if (tab.title) return tab.title;
  return isBlank(tab.url) ? 'New Tab' : String(tab.url);
}

// The lock slot of the address field. Only the scheme is known here (a certificate error page and the permissions popover are later items):
// secure = https, insecure = http ("Not secure", as Chrome shows it), internal = a page of the browser itself, extension, file, other.
export function lockState(url) {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(String(url || ''));
  const scheme = match ? match[1].toLowerCase() : '';
  if (scheme === 'https') return 'secure';
  if (scheme === 'http') return 'insecure';
  if (scheme === 'about' || scheme === 'tagent-browser') return 'internal';
  if (scheme === 'chrome-extension') return 'extension';
  if (scheme === 'file') return 'file';
  return 'other';
}

export const LOCK_LABELS = Object.freeze({
  secure: 'Connection is secure',
  insecure: 'Not secure',
  internal: 'A page of this browser',
  extension: 'An extension page',
  file: 'A file on this computer',
  other: 'Site information',
});

// ---- Zoom ----

export const zoomLabel = percent => `${Math.round(percent)}%`;
export const zoomIsShown = percent => Number.isFinite(percent) && Math.round(percent) !== 100;

// ---- Dragging a tab ----

// The place a dragged tab lands: `hoverIndex` is the tab under the pointer and `after` says the pointer is in its right half. Returns the index
// the tab has afterwards (what move(id, index) takes), or null when it stays where it is.
export function dropIndex({ from, hoverIndex, after, count }) {
  if (!Number.isInteger(from) || !Number.isInteger(hoverIndex) || count < 2) return null;
  const slot = hoverIndex + (after ? 1 : 0); // 0..count: the gap the tab is dropped into
  const to = slot > from ? slot - 1 : slot;
  const clamped = Math.max(0, Math.min(count - 1, to));
  return clamped === from ? null : clamped;
}

// A tab let go outside the window (the drop was not accepted) is moved out to a new window when the pointer ended away from the strip.
export function shouldDetach({ dropEffect, clientY, stripHeight, windowHeight, clientX, windowWidth, tabCount, margin = 40 }) {
  if (tabCount < 2 || dropEffect !== 'none') return false;
  return clientY < -margin || clientY > stripHeight + margin || clientX < -margin || clientX > windowWidth + margin || clientY > windowHeight;
}

// The first letter shown in place of a missing favicon.
export function initialOf(tab) {
  const host = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(tab.url || '');
  const text = (host && host[1].replace(/^www\./i, '')) || tab.title || '';
  return text ? text.slice(0, 1).toUpperCase() : '';
}

// ---- Sound and the bookmarks bar's width ----

// What the tab shows about sound: 'muted', 'audible' or null. A muted tab shows the crossed speaker whether it plays or not.
export const soundState = tab => (tab.muted ? 'muted' : tab.audible ? 'audible' : null);

// How many items of these widths fit in `available` px with `gap` between them (the first ones; the rest go behind "»").
export function fittingCount(widths, available, gap) {
  let used = 0;
  for (let at = 0; at < widths.length; at++) {
    used += widths[at] + (at ? gap : 0);
    if (used > available + 0.5) return at;
  }
  return Infinity;
}

// ---- Bookmarks and suggestions (item 1.5) ----

// Whether the star works for an address: a web page or one of the browser's own pages (not a blank page).
export const canBookmark = url => /^(https?|tagent-browser):\/\//i.test(String(url || ''));

// The highlighted row of the suggestion list after an arrow key: -1 is "none" (the typed text), and the list wraps through it.
export function moveHighlight(current, count, step) {
  if (!count) return -1;
  const next = current + step;
  if (next < -1) return count - 1;
  if (next >= count) return -1;
  return next;
}

// Inline completion: the first history or bookmark row whose host or address starts with the typed text completes it. Returns
// { text, target } (what the field shows, and where Enter goes) or null. While only a host is typed, the completion is the host and Enter goes to
// its front page; with a path typed, it is the row's address. "www." and the scheme are left out unless the person typed them.
export function inlineCompletion(typed, items) {
  const text = String(typed || '');
  const lower = text.toLowerCase();
  if (!text || /\s/.test(text) || /^(https?:(\/\/)?)?(www\.)?$/.test(lower)) return null;
  const rows = [];
  for (const item of items || []) {
    const match = item.kind !== 'search' && /^(https?:\/\/)(www\.)?(.+)$/i.exec(item.url);
    if (match) rows.push({ url: item.url, origin: `${match[1]}${match[2] || ''}${match[3].split(/[/?#]/, 1)[0]}/`, bare: match[3], www: `${match[2] || ''}${match[3]}` });
  }
  for (const form of ['bare', 'www', 'url']) {
    for (const row of rows) {
      const address = row[form];
      if (!address.toLowerCase().startsWith(lower)) continue;
      const slash = address.indexOf('/', form === 'url' ? address.indexOf('//') + 2 : 0);
      const host = slash < 0 ? address : address.slice(0, slash);
      const hostOnly = lower.length <= host.length;
      const full = hostOnly ? host : address;
      if (full.length <= text.length) continue;
      return { text: text + full.slice(text.length), target: hostOnly ? row.origin : row.url };
    }
  }
  return null;
}

// What a suggestion shows first: its title, else its address.
export const suggestionLabel = item => item.title || item.url;
