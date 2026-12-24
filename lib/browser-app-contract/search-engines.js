'use strict';
// The search engine of the address field: the list to choose from, the check of a custom address and the address of a search. Pure (no
// Electron, no Node module), so the main process and the Settings page (ui/Settings.jsx, bundled by scripts/build-browser-ui.js) share it.
// "Search engine" in docs/design/browser-app-data.md.

const ENGINES = Object.freeze([
  Object.freeze({ id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s' }),
  Object.freeze({ id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s' }),
  Object.freeze({ id: 'baidu', name: 'Baidu', url: 'https://www.baidu.com/s?wd=%s' }),
  Object.freeze({ id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' }),
]);
const CUSTOM = 'custom';
const DEFAULT_SEARCH = Object.freeze({ engine: 'google', customUrl: '' });
const MAX_URL_LENGTH = 2000;

// The messages of a refused address; the Chinese is in public/js/i18n-zh-ui.js.
const ERRORS = Object.freeze({
  empty: 'Enter the address of a search page',
  long: 'The address is too long',
  scheme: 'The address must start with http:// or https://',
  invalid: 'This is not a valid address',
  login: 'The address must not contain a user name or password',
  host: '%s cannot be part of the site name',
  placeholder: 'The address must contain %s where the search words go',
});

const fail = error => ({ ok: false, error: ERRORS[error] });

// A custom address: http or https, `%s` in the path, the query or the fragment, no user name or password. Answers { ok, url } (the address as
// typed, without the outer spaces) or { ok: false, error }.
function checkCustomUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fail('empty');
  if (text.length > MAX_URL_LENGTH) return fail('long');
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return fail('invalid');
  const scheme = /^https?:\/\//i.exec(text);
  if (!scheme) return fail('scheme');
  const rest = text.slice(scheme[0].length);
  const authority = rest.split(/[/\\?#]/, 1)[0];
  if (authority.includes('@')) return fail('login');
  if (authority.includes('%s')) return fail('host');
  if (!authority) return fail('invalid');
  let url;
  try { url = new URL(text.replace(/%s/g, () => 'words')); } catch { return fail('invalid'); }
  if (url.username || url.password) return fail('login');
  if (!rest.slice(authority.length).includes('%s')) return fail('placeholder');
  return { ok: true, url: text };
}

const isEngine = id => id === CUSTOM || ENGINES.some(engine => engine.id === id);

// The stored choice made whole: anything missing or invalid gives Google. A valid custom address is kept while another engine is chosen.
function normalizeSearch(value) {
  const custom = checkCustomUrl(value && value.customUrl);
  const customUrl = custom.ok ? custom.url : '';
  const engine = value && isEngine(value.engine) ? value.engine : DEFAULT_SEARCH.engine;
  return { engine: engine === CUSTOM && !customUrl ? DEFAULT_SEARCH.engine : engine, customUrl };
}

// The choice a request of the Settings page asks for: { ok, search } or { ok: false, error }. Unlike normalizeSearch() nothing is corrected:
// a bad request changes nothing. A request without `customUrl` keeps the saved one.
function changeSearch(current, request) {
  const engine = request && request.engine;
  if (!isEngine(engine)) return { ok: false, error: 'Unknown search engine' };
  const saved = normalizeSearch(current);
  if (engine !== CUSTOM) return { ok: true, search: { engine, customUrl: saved.customUrl } };
  const checked = checkCustomUrl(typeof request.customUrl === 'string' ? request.customUrl : saved.customUrl);
  return checked.ok ? { ok: true, search: { engine, customUrl: checked.url } } : checked;
}

// The address with `%s` for the words, of a stored choice.
function searchTemplate(value) {
  const search = normalizeSearch(value);
  return search.engine === CUSTOM ? search.customUrl : ENGINES.find(engine => engine.id === search.engine).url;
}

// The address that searches for `text`. A function replacer, so that nothing in the words is read as a replacement pattern; half a surrogate
// pair (which encodeURIComponent refuses) becomes the replacement character.
function searchAddress(template, text) {
  const words = encodeURIComponent(String(text).replace(/\p{Surrogate}/gu, () => '\ufffd'));
  return template.replace(/%s/g, () => words);
}

module.exports = { ENGINES, CUSTOM, DEFAULT_SEARCH, ERRORS, checkCustomUrl, normalizeSearch, changeSearch, searchTemplate, searchAddress };
