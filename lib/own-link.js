'use strict';
// Links to this T-Agent's own pages ("Links to this T-Agent's own pages open in place" in docs/design/open-links.md): the one reader of the page's
// address parameters (h5.js reads them at start, a tapped link is read with the same function) and the rule for which link is one of an engine's own.
// Pure and shared: the page (window.TAOwnLink, set by scripts/h5-shell/entry.jsx), the link relay (routes/open-link.js) and the tests.
const { validTarget } = require('./app-first-link');

// Each link kind and the parameters it owns (they are taken out of the page's address together).
const PARAMS = {
  terminal: ['openTerminal'], attention: ['openAttention'], map: ['map', 'topic'], learn: ['learn'], proto: ['proto', 'screen'], mail: ['mail'], settings: ['settings'], restart: ['restartList'], clipboard: ['clipboard'], news: ['news'],
};
const ORDER = ['proto', 'map', 'attention', 'terminal', 'learn', 'mail', 'settings', 'restart', 'clipboard', 'news']; // a link with several opens the first

// What the parameters ask for: a key for every kind whose main parameter is there; its value is null when it is not usable.
function readPageLink(query) {
  const asked = {};
  if (query.has('openTerminal')) {
    const found = /^(local|remote:[1-9]\d*):([1-9]\d*):([A-Za-z0-9_-]{1,64})$/.exec(query.get('openTerminal') || '');
    asked.terminal = found ? { sourceKey: found[1], taskId: Number(found[2]), terminalId: found[3] } : null;
  }
  if (query.has('openAttention')) {
    // A task's key, or `updates`: the Updates view (a key is `<engine>:<id>`, so it is never that word).
    const found = /^(?:updates|(?:local|remote:[1-9]\d{0,14}):[1-9]\d{0,14})$/.exec(query.get('openAttention') || '');
    asked.attention = found ? found[0] : null;
  }
  if (query.has('map')) {
    const found = /^([\w.-]{1,64})\|([\w-]{1,64})$/.exec(query.get('map') || '');
    const topic = /^[\w-]{1,64}$/.exec(query.get('topic') || '');
    asked.map = found && topic ? { instance: found[1], map: found[2], topic: topic[0] } : null;
  }
  if (query.has('learn')) asked.learn = query.get('learn') || '';
  if (query.has('proto')) asked.proto = { id: query.get('proto') || '', screen: query.get('screen') || '' }; // an id that is not one opens the list
  if (query.has('mail')) asked.mail = { id: query.get('mail') || '' };
  if (query.has('settings')) {
    const id = query.get('settings') || '';
    asked.settings = /^[a-z][a-z0-9-]{0,39}$/.test(id) ? id : null;
  }
  if (query.has('clipboard')) asked.clipboard = '1'; // the Shared clipboard page (the history panel of the Mac opens it)
  if (query.has('news')) asked.news = '1'; // the News app
  if (query.has('restartList')) asked.restart = query.get('restartList') || ''; // the value only names the engine that restarted
  return asked;
}

// A host that only means the machine it is read on.
function loopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
    || host === '0.0.0.0' || host === '::1' || host === '::' || /^::ffff:(127\.|7f)/.test(host);
}

function parseUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^\s\u0000-\u001f\u007f\\]+$/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url : null;
  } catch { return null; }
}
const portOf = url => url.port || (url.protocol === 'https:' ? '443' : '80');

const PAGE_PATH = /^\/(?:h5\/?)?$/i;
// The target of a page link's path and query, `/open?to=<page path>` unwrapped once (the same rule as the /open route): { kind, value } or null.
function pageTarget(url) {
  let page = url;
  if (/^\/open\/?$/i.test(url.pathname)) {
    const to = url.searchParams.getAll('to');
    if (to.length !== 1 || !validTarget(to[0])) return null;
    page = new URL(to[0], url.origin);
    if (page.origin !== url.origin) return null;
  }
  if (!PAGE_PATH.test(page.pathname)) return null;
  const asked = readPageLink(page.searchParams);
  const kind = ORDER.find(name => asked[name] !== undefined && asked[name] !== null && (name !== 'learn' || /^[a-z-]{1,20}$/.test(asked[name])));
  return kind ? { kind, value: asked[kind] } : null;
}

// Is `value` a link to a page of a known engine? Answers { engine, kind, value } or null.
// context: { session: 'local' | 'remote:<n>' (the engine of the terminal that printed it), pageOrigin, engines: { <key>: { port?, urls: [] } } }.
// A loopback address is the session's own engine (with that engine's port); any other address must be the page's own, or one of an engine's.
function recognise(value, { session = 'local', pageOrigin = '', engines = {} } = {}) {
  const url = parseUrl(value);
  if (!url) return null;
  const known = key => ((engines[key] && engines[key].urls) || []).map(parseUrl).filter(Boolean);
  let engine = null;
  if (loopbackHost(url.hostname)) {
    const ports = new Set(known(session).filter(item => !loopbackHost(item.hostname) || session === 'local').map(portOf));
    const own = engines[session] && engines[session].port;
    if (own) ports.add(String(own));
    const page = session === 'local' ? parseUrl(pageOrigin) : null;
    if (page && loopbackHost(page.hostname)) ports.add(portOf(page));
    if (ports.has(portOf(url))) engine = session;
  } else {
    const page = parseUrl(pageOrigin);
    if (page && page.origin === url.origin) engine = 'local';
    else engine = [session, 'local', ...Object.keys(engines)].find(key => known(key).some(item => item.origin === url.origin)) || null;
  }
  if (!engine) return null;
  const target = pageTarget(url);
  return target ? { engine, ...target } : null;
}

// The addresses written as plain text in one logical line (soft-wrapped rows already joined): [{ index, url }]. An address is printable ASCII, so
// Chinese text and full-width punctuation around it end it; sentence punctuation, Markdown marks and a closing bracket that the address did not open are
// left out. A prototype address whose id is not whole (cut by the screen edge) is left out.
const ADDRESS_RE = /(?<![A-Za-z0-9])https?:\/\/[!#-&(-;=?-[\]_a-{|}~]+/gi;
const BRACKETS = { ')': '(', ']': '[', '}': '{' };
function findAddresses(text) {
  const found = [];
  ADDRESS_RE.lastIndex = 0;
  for (let match; (match = ADDRESS_RE.exec(String(text || '')));) {
    let url = match[0];
    for (;;) {
      const last = url[url.length - 1];
      const open = BRACKETS[last];
      if ('.,:;!?*_~|'.includes(last) || (open && url.split(last).length > url.split(open).length)) url = url.slice(0, -1);
      else break;
    }
    found.push({ index: match.index, url });
  }
  return found;
}
// Whether a plain-text address that `recognise` took is whole enough to be offered.
const wholeTarget = own => own.kind !== 'proto' || /^pr-[a-z0-9]{10}$/.test(own.value.id);

// Whether the link's own address is loopback (the page then never hands it to a browser).
const isLoopbackLink = value => { const url = parseUrl(value); return Boolean(url && loopbackHost(url.hostname)); };

module.exports = { PARAMS, readPageLink, loopbackHost, isLoopbackLink, recognise, findAddresses, wholeTarget };
