'use strict';
// The pure logic of T-Agent Browser's tabs: the tab list (order, the active tab, what happens when a tab closes), the address field's
// input rules and the decision about window.open. No Electron import here, so test/browser-app-tab-model.test.js runs it everywhere.
// "Phase 1 in detail" in docs/design/browser-app.md and "Process model" in docs/design/browser-app-shell.md.

const { DEFAULT_SEARCH, searchTemplate, searchAddress } = require('./search-engines');

// The search address when the caller gives none (Google); the window manager passes the person's choice (search-engines.js).
const DEFAULT_SEARCH_URL = searchTemplate(DEFAULT_SEARCH);
const MAX_INPUT_LENGTH = 8192;
const ABOUT_BLANK = 'about:blank';

// What a tab may load: http and https, and about:blank. Everything else (javascript:, data:, file:, our own internal scheme) is refused here
// and handled, if ever, by its own code path in a later item.
function isAllowedUrl(value) {
  const text = String(value ?? '');
  if (text === ABOUT_BLANK) return true;
  let url;
  try { url = new URL(text); } catch { return false; }
  return url.protocol === 'http:' || url.protocol === 'https:';
}

// The address of an extension's own page (item E.1). Only the extension host opens one as a tab; a page or the address field never does.
const EXTENSION_PAGE = /^chrome-extension:\/\/[a-p]{32}\/[^\s]*$/;

// The one rule for what a tab's main frame may navigate to, whoever asks (the address field, a page, a redirect, the extension library's
// chrome.tabs.update): isAllowedUrl, plus the pages of an extension. file: stays refused.
function tabMayLoad(value) {
  return isAllowedUrl(value) || EXTENSION_PAGE.test(String(value ?? '')) || isInternalPage(value);
}

// The browser's own pages (item 1.5): tagent-browser://downloads, history, bookmarks, import, settings, extensions and site-settings, drawn by apps/browser/ui/ and served by internal-pages.js.
// The address field, a menu item and session restore may open one; a web page may not navigate to one (tabs.js refuses that), and no other
// tagent-browser:// address is a page.
const INTERNAL_NAMES = Object.freeze(['downloads', 'history', 'bookmarks', 'import', 'settings', 'extensions', 'site-settings', 'newtab']);
// The New Tab page: a new tab loads it, and the tab model says about:blank for it, so everything treats it as an empty tab ("New Tab page" in
// docs/design/browser-app-data.md).
const NEW_TAB_URL = 'tagent-browser://newtab/';
const INTERNAL_PAGE = new RegExp(`^tagent-browser://(${INTERNAL_NAMES.join('|')})/?(?:[?#][^\\s]*)?$`, 'i');

// "View page source": the one view-source: address a tab may hold, of an http(s) page. Only the menu items make such a tab (tabs.js,
// create({ viewSource: true })); tabMayLoad() and the address field refuse it, so a page, a script or the bridge never reaches it.
function viewSourceUrl(value) {
  const text = String(value ?? '').replace(/^view-source:/i, '');
  return text !== ABOUT_BLANK && isAllowedUrl(text) ? `view-source:${text}` : null;
}
const isViewSourceUrl = value => /^view-source:/i.test(String(value ?? '')) && viewSourceUrl(value) !== null;

// The name of the internal page an address opens (one of INTERNAL_NAMES), or null.
function internalPageName(value) {
  const match = INTERNAL_PAGE.exec(String(value ?? ''));
  return match ? match[1].toLowerCase() : null;
}
const isInternalPage = value => internalPageName(value) !== null;
const internalPageUrl = name => `tagent-browser://${name}/`;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HAS_SPACE = /\s/;
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const HOST_PORT = /^[^\s:/?#@]+:\d{1,5}(?:[/?#]|$)/;
const IPV4 = /^(\d{1,3})(?:\.(\d{1,3})){3}$/;
const DOMAIN = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+\p{L}{2,}$/u;

function isIpv4(host) {
  return IPV4.test(host) && host.split('.').every(part => Number(part) <= 255);
}

// The part before the first "/", "?" or "#" of a typed address without a scheme, split into the host and an optional port.
function splitAuthority(text) {
  const authority = text.split(/[/?#]/, 1)[0];
  if (authority.includes('@')) return null;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end < 0) return null;
    const rest = authority.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return { host: authority.slice(0, end + 1), ipv6: true };
  }
  const match = /^(.*?)(?::(\d{1,5}))?$/.exec(authority);
  return match ? { host: match[1], ipv6: false } : null;
}

// Which scheme a typed host gets: a name that is not on the public internet (localhost) and every IP address is typed for a local or
// plain-http service, so they get http; every other name gets https (the design: "a host becomes https").
function hostScheme(host, ipv6) {
  const name = host.toLowerCase();
  if (ipv6 || isIpv4(name) || name === 'localhost' || name.endsWith('.localhost')) return 'http';
  return 'https';
}

function looksLikeHost(host, ipv6) {
  if (ipv6) return true;
  const name = host.toLowerCase();
  return name === 'localhost' || isIpv4(name) || DOMAIN.test(name);
}

// The address field. Returns null for nothing to do (empty, control characters, too long), { kind: 'blocked' } for a scheme a tab must not
// load, and { kind: 'url' | 'search', url } otherwise. A typed word or phrase becomes a search, a host becomes https.
function normalizeInput(raw, { searchUrl = DEFAULT_SEARCH_URL } = {}) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > MAX_INPUT_LENGTH || CONTROL_CHARS.test(text)) return null;
  if (HAS_SPACE.test(text)) return { kind: 'search', url: searchAddress(searchUrl, text) };

  const scheme = SCHEME.exec(text);
  if (scheme && !HOST_PORT.test(text)) {
    if (text.toLowerCase() === ABOUT_BLANK) return { kind: 'url', url: ABOUT_BLANK };
    const internal = internalPageName(text);
    // The site settings page is opened at one site, named in its query; every other page of the browser is its plain address.
    const site = internal === 'site-settings' ? (/\?origin=[^\s&#]*/.exec(text) || [''])[0] : '';
    if (internal) return { kind: 'url', url: internalPageUrl(internal) + site };
    const name = scheme[1].toLowerCase();
    if ((name === 'http' || name === 'https') && /^[a-z]+:\/\//i.test(text) && isAllowedUrl(text)) return { kind: 'url', url: new URL(text).href };
    return { kind: 'blocked', url: null };
  }

  const authority = splitAuthority(text);
  if (authority && looksLikeHost(authority.host, authority.ipv6)) {
    const candidate = `${hostScheme(authority.host, authority.ipv6)}://${text}`;
    if (isAllowedUrl(candidate)) return { kind: 'url', url: new URL(candidate).href };
  }
  return { kind: 'search', url: searchAddress(searchUrl, text) };
}

// What to do with a window.open or a link that asks for a new window. A call that opens a real popup always passes a features string, so an
// empty one means "this was a link" (the policy of "Downloads, window.open, ..." in docs/design/browser-app-shell.md): it becomes a tab.
//   'deny'  a scheme a tab must not load, or a download request
//   'tab'   open the URL as a new tab of the window the opener is in
//   'popup' let Electron create a small window (a sign-in popup, a payment window)
//   'window' a full browser window with the URL (Shift+click on a link)
function windowOpenDecision({ url, features, disposition } = {}) {
  const target = String(url ?? '');
  if (disposition === 'save-to-disk') return 'deny';
  if (target !== '' && !isAllowedUrl(target)) return 'deny';
  const hasFeatures = String(features ?? '').trim() !== '';
  if (target !== '' && target !== ABOUT_BLANK && !hasFeatures) return disposition === 'new-window' ? 'window' : 'tab';
  return 'popup';
}

const TAB_FIELDS = ['url', 'title', 'loading', 'favicon', 'canGoBack', 'canGoForward', 'pinned', 'muted', 'audible', 'certificateError'];

function newTab(id, props) {
  const tab = { id, url: ABOUT_BLANK, title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false, pinned: false, muted: false, audible: false };
  for (const field of TAB_FIELDS) if (props && field in props) tab[field] = props[field];
  return tab;
}

// The ordered tabs of one window and which one is active. Ids are small numbers that are never reused in a window.
// `allocateId` lets several windows share one counter, so a tab keeps its id when it moves to another window (the window manager passes it).
class TabList {
  constructor({ allocateId } = {}) {
    this.tabs = [];
    this.activeId = null;
    this.nextId = 1;
    this.allocateId = allocateId || (() => this.nextId++);
  }

  indexOf(id) { return this.tabs.findIndex(tab => tab.id === id); }

  has(id) { return this.indexOf(id) >= 0; }

  // Pinned tabs are always the first ones of the list: every place a tab is put at is kept inside its own part.
  pinnedCount() { return this.tabs.filter(tab => tab.pinned).length; }

  clampPlace(tab, place) {
    const pinned = this.pinnedCount(); // `tab` is not in the list at this moment
    return tab.pinned ? Math.max(0, Math.min(pinned, place)) : Math.max(pinned, Math.min(this.tabs.length, place));
  }

  // Pins (to the end of the pinned tabs) or unpins (to the start of the others). Returns the new place, or -1 for an unknown id.
  setPinned(id, pinned) {
    const from = this.indexOf(id);
    if (from < 0) return -1;
    const [tab] = this.tabs.splice(from, 1);
    tab.pinned = pinned === true;
    const place = this.pinnedCount();
    this.tabs.splice(place, 0, tab);
    return place;
  }

  get(id) {
    const tab = this.tabs[this.indexOf(id)];
    return tab ? { ...tab } : null;
  }

  // A new tab goes to the end, or right after `afterId` (a link opened from a tab sits next to it, like every browser does). The first tab is
  // always active; for the others `activate` decides (a background tab does not take over).
  // `index` (a place in the list, clamped) wins over `afterId`.
  add(props = {}, { afterId = null, index = null, activate = true } = {}) {
    const tab = newTab(this.allocateId(), props);
    const after = afterId == null ? -1 : this.indexOf(afterId);
    let place = after >= 0 ? after + 1 : this.tabs.length;
    if (Number.isInteger(index)) place = Math.max(0, Math.min(this.tabs.length, index));
    place = this.clampPlace(tab, place);
    this.tabs.splice(place, 0, tab);
    if (activate || this.activeId === null) this.activeId = tab.id;
    return { ...tab };
  }

  // Puts a tab that came from another window (it keeps its id) at a place of this list. Returns the place, or -1 when the id is already here.
  insert(record, index = null, { activate = true } = {}) {
    if (!record || !Number.isInteger(record.id) || this.has(record.id)) return -1;
    const tab = newTab(record.id, record);
    const place = this.clampPlace(tab, Number.isInteger(index) ? index : this.tabs.length);
    this.tabs.splice(place, 0, tab);
    if (activate || this.activeId === null) this.activeId = tab.id;
    return place;
  }

  // Returns null for an unknown id. Closing the active tab activates its right neighbour, or the left one when it was the last.
  close(id) {
    const index = this.indexOf(id);
    if (index < 0) return null;
    const [closed] = this.tabs.splice(index, 1);
    let activeChanged = false;
    if (this.activeId === id) {
      const next = this.tabs[index] || this.tabs[index - 1] || null;
      this.activeId = next ? next.id : null;
      activeChanged = true;
    }
    return { closed: { ...closed }, index, activeId: this.activeId, activeChanged };
  }

  activate(id) {
    if (!this.has(id)) return false;
    this.activeId = id;
    return true;
  }

  // Moves a tab to a place of the list (the place is clamped). Returns the new index, or -1 for an unknown id.
  move(id, toIndex) {
    const from = this.indexOf(id);
    if (from < 0) return -1;
    const [tab] = this.tabs.splice(from, 1);
    const to = this.clampPlace(tab, Math.max(0, Math.trunc(Number(toIndex)) || 0));
    this.tabs.splice(to, 0, tab);
    return to;
  }

  // Only the known fields change. Returns the names of the fields whose value changed, or null for an unknown id.
  update(id, patch = {}) {
    const tab = this.tabs[this.indexOf(id)];
    if (!tab) return null;
    const changed = [];
    for (const field of TAB_FIELDS) {
      if (field in patch && tab[field] !== patch[field]) { tab[field] = patch[field]; changed.push(field); }
    }
    return changed;
  }

  snapshot() {
    return { tabs: this.tabs.map(tab => ({ ...tab })), activeId: this.activeId };
  }
}

// Cmd+Left / Cmd+Right (no other modifier, not a repeat) mean Back / Forward, but only outside editable fields (tabs.js decides that).
function historyDirection(input) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat || !input.meta || input.alt || input.shift || input.control) return null;
  if (input.key === 'ArrowLeft') return 'back';
  if (input.key === 'ArrowRight') return 'forward';
  return null;
}

module.exports = { viewSourceUrl, isViewSourceUrl, NEW_TAB_URL, INTERNAL_NAMES, internalPageName, isInternalPage, internalPageUrl, EXTENSION_PAGE, tabMayLoad, historyDirection, DEFAULT_SEARCH_URL, ABOUT_BLANK, isAllowedUrl, normalizeInput, windowOpenDecision, TabList };
