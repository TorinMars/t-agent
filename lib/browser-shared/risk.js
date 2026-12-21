// The risk classifier of a command ("Risky actions: the classifier" in docs/design/browser-permissions.md). Pure: no chrome, no DOM.
// `classify` judges a command from the method and its parameters, the description that risk-page.js's inspectTarget took in the page
// (or null for what cannot be inspected), and the tab's address. Nothing the agent wrote is trusted beyond the command it sent.
import { WORDS, SEARCH_WORDS, DOWNLOAD_EXTENSIONS } from './risk-words.js';

// The kinds, strongest first. A request that is not GET is 'request:<METHOD>' and ranks as 'request'.
export const KINDS = Object.freeze(['own_page', 'frame', 'secret', 'pay', 'delete', 'send', 'upload', 'request', 'script', 'dialog', 'download', 'submit']);
// Kinds no rule and no mode ever covers: they ask every time and have no "Always allow".
export const NEVER_ALWAYS = Object.freeze(['secret', 'own_page', 'frame']);
// Commands whose target is inspected in the page before they run.
export const INSPECTED = Object.freeze(['input.click', 'input.type', 'input.paste', 'input.press', 'input.fill', 'input.check', 'input.select', 'input.upload', 'input.drag']);

// The kinds wordKind can answer, strongest first (the same order as in KINDS).
const WORD_KINDS = Object.freeze(['pay', 'delete', 'send', 'download']);
// The eleven keys every result's target has; null where it does not apply.
const TARGET_KEYS = Object.freeze(['tag', 'role', 'name', 'context', 'place', 'href', 'files', 'dir', 'request', 'script', 'dialog']);
// action.verb of a command.
const VERBS = Object.freeze({
  'input.click': 'click',
  'input.type': 'type',
  // A paste writes text into the page as typing does: the same verb, so the person's question, rules and messages stay the ones of typing.
  'input.paste': 'type',
  'input.press': 'press',
  'input.fill': 'fill',
  'input.check': 'check',
  'input.select': 'select',
  'input.upload': 'upload',
  'input.drag': 'drag',
  'page.fetch': 'request',
  'page.eval': 'script',
  'page.dialog': 'dialog',
});
// Commands that are not acting on the page itself; own_page does not cover them.
const OWN_PAGE_EXEMPT = Object.freeze(['tabs.close', 'tabs.navigate', 'tabs.activate', 'tabs.open', 'input.hover', 'input.scroll']);
const READ_METHODS = Object.freeze(['page.snapshot', 'page.query', 'page.wait', 'page.screenshot', 'page.console', 'debug.detach']);

const escapeWord = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A word as a regular expression: whole words, spaces match any run of whitespace.
const wordPattern = word => word.split(/\s+/).map(escapeWord).join('\\s+');

// The word lists are compiled once: an English word is a whole-word match, a phrase a regular expression between word boundaries,
// a Chinese word a substring (the escapes of risk-words.js are decoded by the JavaScript parser).
const WORD_MATCHERS = Object.freeze(Object.fromEntries(Object.entries(WORDS).map(([kind, list]) => [kind, Object.freeze({
  words: list.words.map(word => new RegExp(`\\b${wordPattern(word)}\\b`)),
  phrases: list.phrases.map(phrase => new RegExp(`\\b(?:${phrase})\\b`)),
  links: list.links.map(word => new RegExp(`^\\s*${wordPattern(word)}\\b`)),
  cjk: list.cjk,
})])));
const SEARCH_MATCHERS = Object.freeze(SEARCH_WORDS.words.map(word => new RegExp(`\\b${wordPattern(word)}\\b`)));

const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase();

// The word kind of a label: 'pay' | 'delete' | 'send' | 'download' | null. `link`: a plain link, where only the "also links" words
// count and only when the label starts with the word (after trimming).
export function wordKind(text, { link = false } = {}) {
  const label = normalize(text).trim();
  if (!label) return null;
  for (const kind of WORD_KINDS) {
    const matcher = WORD_MATCHERS[kind];
    const hit = link
      ? matcher.links.some(pattern => pattern.test(label))
      : matcher.words.some(pattern => pattern.test(label)) || matcher.phrases.some(pattern => pattern.test(label)) || matcher.cjk.some(word => label.includes(word));
    if (hit) return kind;
  }
  return null;
}

// Whether a label is a search word.
export function searchWords(text) {
  const label = normalize(text);
  return SEARCH_MATCHERS.some(pattern => pattern.test(label)) || SEARCH_WORDS.cjk.some(word => label.includes(word));
}

// The label of a described element: every text field it has, joined; the page cuts each of them already.
const labelOf = seen => [seen.name, seen.text, seen.value, seen.title].filter(Boolean).join(' ');

// Search-like: a search field, a form that looks like search, or a search word in the names around it.
const searchLike = seen => !!(seen.field_search || (seen.form && seen.form.structural_search) || searchWords(seen.search_text));

// The details of a command that are part of its question. `page.eval`: its expression, cut to 600 characters, with its full length.
const scriptDetail = p => {
  const text = String(p && p.expression);
  return { text: text.slice(0, 600), length: text.length };
};

// The details of `page.fetch`: the method (anything that is not 1 to 10 letters is OTHER), the address resolved against the tab,
// the UTF-8 size of a string body, the content type and whether the person's sign-in goes with it. The address is cut to 2000.
const requestDetail = (p, ctx) => {
  const raw = String((p && p.method) || 'GET').trim().toUpperCase();
  const method = /^[A-Za-z]{1,10}$/.test(raw) ? raw : 'OTHER';
  let url;
  try {
    url = new URL(p && p.url, ctx && ctx.url).href;
  } catch {
    url = String(p && p.url);
  }
  let contentType = null;
  const headers = p && p.headers;
  const entries = Array.isArray(headers)
    ? headers.map(item => (Array.isArray(item) ? item : [item && item.name, item && item.value]))
    : headers && typeof headers === 'object' ? Object.entries(headers) : [];
  for (const [name, value] of entries) {
    if (String(name).toLowerCase() === 'content-type') {
      contentType = String(value);
      break;
    }
  }
  const body = p && typeof p.body === 'string' ? p.body : null;
  return {
    method,
    request: {
      method,
      url: String(url).slice(0, 2000),
      body_bytes: body === null ? 0 : new TextEncoder().encode(body).length,
      content_type: contentType,
      with_credentials: !p || p.credentials !== 'omit',
    },
  };
};

// The details of `input.upload`: the number of files and the files themselves (name and size when the bridge gave files_info,
// else the base names of the paths with no size known), at most 20 rows, plus the folder when they share one.
const uploadDetail = p => {
  const files = Array.isArray(p && p.files) ? p.files : [];
  const info = p && p.files_info;
  const rows = info && Array.isArray(info.files)
    ? info.files.slice(0, 20).map(file => ({ name: file && file.name != null ? String(file.name) : '', bytes: file && Number.isFinite(file.bytes) ? file.bytes : null }))
    : files.slice(0, 20).map(file => ({ name: String(file).split(/[\\/]/).pop(), bytes: null }));
  return { n: files.length, files: rows, dir: info && info.dir ? String(info.dir) : null };
};

// A command that does not act on the page (4.1 step 5): it is not classified and never asks.
const isRead = (method, p) => {
  if (READ_METHODS.includes(method)) return true;
  if (method === 'page.dialog') return !(p && (p.action === 'accept' || p.action === 'dismiss'));
  return typeof method === 'string' && (method.startsWith('net.') || method.startsWith('record.') || method.startsWith('downloads.'));
};

// The origin of the tab's address, when it is one of T-Agent's own origins.
const ownOriginOf = ctx => {
  const origins = ctx && Array.isArray(ctx.ownOrigins) ? ctx.ownOrigins : [];
  if (!origins.length) return null;
  try {
    const origin = new URL(ctx.url).origin;
    return origins.includes(origin) ? origin : null;
  } catch {
    return null;
  }
};

// Whether an href's last path segment names a file of DOWNLOAD_EXTENSIONS (the query and fragment do not count).
const downloadHref = href => {
  if (!href) return false;
  let path;
  try {
    path = new URL(href, 'https://example.invalid').pathname;
  } catch {
    path = String(href).split(/[?#]/)[0];
  }
  const segment = String(path).split('/').pop().toLowerCase();
  const dot = segment.lastIndexOf('.');
  return dot >= 0 && DOWNLOAD_EXTENSIONS.includes(segment.slice(dot + 1));
};

export function classify(method, p, seen, ctx) {
  p = p || {};
  ctx = ctx || {};
  const action = (why, extra = {}) => ({
    verb: VERBS[method] || null,
    name: seen && seen.name ? String(seen.name).slice(0, 80) : null,
    n: null,
    http_method: null,
    why,
    ...extra,
  });
  const target = extra => {
    const empty = {};
    for (const key of TARGET_KEYS) empty[key] = null;
    if (seen) {
      empty.tag = seen.tag ?? null;
      empty.role = seen.role ?? null;
      empty.name = seen.name ?? null;
      empty.context = seen.context ?? null;
      empty.place = seen.place ?? null;
      empty.href = seen.href ?? null;
    }
    return { ...empty, ...extra };
  };
  const risk = (kind, why, extraAction, extraTarget) => ({
    kind,
    can_always: !NEVER_ALWAYS.includes(kind),
    action: action(why, extraAction),
    target: target(extraTarget),
  });

  // 1. T-Agent's own page: a session must not operate it unseen, whatever the command and whatever the mode. A script, a request
  //    or an upload on it still shows its details. Reads, leaving the page and pointing at it are not operating it.
  if (ownOriginOf(ctx) && !OWN_PAGE_EXEMPT.includes(method) && !isRead(method, p)) {
    const extraAction = {};
    const extraTarget = {};
    if (method === 'page.eval') extraTarget.script = scriptDetail(p);
    if (method === 'page.fetch') {
      const detail = requestDetail(p, ctx);
      extraAction.http_method = detail.method;
      extraTarget.request = detail.request;
    }
    if (method === 'input.upload') {
      const detail = uploadDetail(p);
      extraAction.n = detail.n;
      extraTarget.files = detail.files;
      extraTarget.dir = detail.dir;
    }
    return risk('own_page', 'own_page', extraAction, extraTarget);
  }

  // 2. A script can do anything with the person's sign-in; its text cannot prove what it does.
  if (method === 'page.eval') return risk('script', 'script', {}, { script: scriptDetail(p) });

  // 3. A request that is not GET, HEAD or OPTIONS can change data.
  if (method === 'page.fetch') {
    const detail = requestDetail(p, ctx);
    if (detail.method === 'GET' || detail.method === 'HEAD' || detail.method === 'OPTIONS') return null;
    return risk(`request:${detail.method}`, 'method', { http_method: detail.method }, { request: detail.request });
  }

  // 4. Files leave the computer.
  if (method === 'input.upload') {
    const detail = uploadDetail(p);
    return risk('upload', 'files', { n: detail.n }, { files: detail.files, dir: detail.dir });
  }

  // 5. A page dialog. Its type is known only from the debugger: alert is safe, anything else asks.
  if (method === 'page.dialog') {
    if (p.action !== 'accept') return null;
    const dialog = ctx.dialog;
    if (!dialog || dialog.open !== true) return null;
    const type = dialog.type ? String(dialog.type) : 'unknown';
    if (dialog.known !== false && type === 'alert') return null;
    return risk('dialog', 'dialog', {}, { dialog: { type, message: String(dialog.message || '').slice(0, 500) } });
  }

  // 6. Everything below needs the inspected element; a command whose target is not found fails by itself.
  if (!seen || !seen.found) return null;

  // 7. Filling fields is secret when one of them holds a password, a card number or a code.
  if (method === 'input.fill') {
    if (!seen.secret) return null;
    return risk('secret', 'secret', { n: Number.isFinite(seen.fields) ? seen.fields : 0 });
  }

  // 8. Typing: a secret field asks; `submit: true` is Enter in that field, and so is a line break typed key by key (`keys: true`).
  if (method === 'input.type') {
    if (seen.secret) return risk('secret', 'secret');
    if (p.submit === true || (p.keys === true && /[\r\n]/.test(String(p.text ?? '')))) return enterRule(seen);
    return null;
  }
  // A paste writes text like typing does; into a secret field it asks. It sends nothing by itself.
  if (method === 'input.paste') return seen.secret ? risk('secret', 'secret') : null;

  // 9. A secret select; a checkbox or switch whose label says pay, delete or send; a drop onto Delete.
  if (method === 'input.select') return seen.secret ? risk('secret', 'secret') : null;
  if (method === 'input.check') {
    const kind = wordKind(labelOf(seen));
    return kind === 'pay' || kind === 'delete' || kind === 'send' ? risk(kind, 'text') : null;
  }
  if (method === 'input.drag') return wordKind(labelOf(seen)) === 'delete' ? risk('delete', 'text') : null;

  // 10. Keys. Enter on a button is a click; Enter in a message box sends the message; Enter in another field submits its form,
  //     unless the place is search-like. A typing key in a secret field is secret.
  if (method === 'input.press') {
    const key = p && typeof p.key === 'string' ? p.key : '';
    if (key === 'Enter') return enterRule(seen);
    if ((key === ' ' || key === 'Space' || key === 'Spacebar') && seen.button_like) return clickRule(seen);
    if (seen.secret && (key === 'Backspace' || key === 'Delete' || key.length === 1)) return risk('secret', 'secret');
    return null;
  }

  // 11. A click, and what is judged as one: frames, labels that say pay, delete, send or download; a file by its address;
  //     a submit button of a form that is not search-like. The strongest kind wins.
  if (method === 'input.click') return clickRule(seen);

  return null;

  // Enter in a field (also `input.type` with `submit: true`).
  function enterRule(field) {
    if (field.button_like) return clickRule(field);
    const messageBox = field.tag === 'textarea' || field.editable === true || (field.role === 'textbox' && field.tag !== 'input');
    if (messageBox) return searchLike(field) ? null : risk('send', 'enter');
    return searchLike(field) ? null : risk('submit', 'form');
  }

  function clickRule(element) {
    if (element.frame) return risk('frame', 'frame');
    const candidates = [];
    const kind = wordKind(labelOf(element), { link: element.link_plain });
    if (kind) candidates.push({ kind, why: 'text' });
    if (element.download_attr || downloadHref(element.href)) candidates.push({ kind: 'download', why: 'download' });
    if (element.is_submit && !searchLike(element)) candidates.push({ kind: 'submit', why: 'form' });
    if (!candidates.length) return null;
    candidates.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
    return risk(candidates[0].kind, candidates[0].why);
  }
}
