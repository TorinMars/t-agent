'use strict';
// What a diagnostic event of T-Agent Browser may hold ("Diagnostics" in docs/design/browser-app-diagnostics.md). This file is the one place that
// removes what is never recorded; the browser runs it before an event is stored, and the engine runs it again on what arrives
// (services/browser-diag.js requires this file, so both sides have the same rules). Pure: no Electron, no file, no network.
const crypto = require('node:crypto');

const KINDS = Object.freeze(['main-error', 'render-gone', 'console', 'preload-error', 'ext-console', 'ext-error', 'ext-api', 'ext-life']);
const LEVELS = Object.freeze(['warning', 'error', 'info']);
const LIMITS = Object.freeze({ message: 500, detail: 1500, input: 16 * 1024, name: 60, shapeValue: 40, count: 1_000_000 });
const SOURCE = /^(main|ui|extension:[a-p]{32})$/;
const EVENT_ID = /^[0-9a-f]{16}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/;
const ENGINE_ID = /^[A-Za-z0-9-]{1,64}$/;
const API = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){1,4}$/;
// The only argument facts of an extension's call that are kept: a fixed word each, never a value of the person.
const SHAPE_KEYS = Object.freeze(['type', 'url', 'state', 'focused', 'reasons', 'incognito']);

// Schemes whose path says where in an extension's or the browser's own code something happened.
const OWN_SCHEMES = new Set(['chrome-extension:', 'tagent-browser:']);
// A file address of the app's own code keeps the part inside the app; any other file address is only `file://`.
const APP_PART = /\/(?:app\.asar|apps\/browser)\/(.*)$/;

// A web address cut to scheme and host name. An extension's own page keeps its path, never the query or the fragment.
function scrubUrl(value) {
  let url;
  try { url = new URL(value); } catch { return '<url>'; }
  if (OWN_SCHEMES.has(url.protocol)) return `${url.protocol}//${url.hostname}${url.pathname === '/' ? '' : url.pathname}`;
  if (url.protocol === 'file:') {
    const own = APP_PART.exec(url.pathname);
    return own ? `file://<app>/${own[1]}` : 'file://';
  }
  return `${url.protocol}//${url.hostname}`;
}

const looksSecret = word => {
  if (/^[0-9a-f]{32,}$/i.test(word)) return true;
  const digits = (word.match(/[0-9]/g) || []).length;
  const letters = (word.match(/[A-Za-z]/g) || []).length;
  if (digits < 2 || letters < 2) return false;
  // Words joined by - or _ (a file or option name) are kept; a long run without a break, or a long mix of cases and digits, is not.
  if (word.split(/[-_+=]/).some(part => part.length >= 16 && /[0-9]/.test(part) && /[A-Za-z]/.test(part))) return true;
  return word.length >= 24 && digits >= 3 && /[a-z]/.test(word) && /[A-Z]/.test(word);
};

const KEYWORDS = 'password|passwd|pwd|passphrase|master[_-]?password|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|session[_-]?id|session|user[_-]?name|username|user|login|e-?mail|otp|pin|credential';
const PAIR = new RegExp(`(["']?\\b(?:${KEYWORDS})s?\\b["']?\\s*[:=]\\s*)("(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s,;&}\\]]+)`, 'gi');

// The text of a message or a stack with everything that could say who the person is, or open something, replaced by placeholders.
function scrubText(value, max = LIMITS.message) {
  if (typeof value !== 'string' || !value) return '';
  let text = value.slice(0, LIMITS.input).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, ' ');
  // A whole header line: cookies and authorization have spaces and semicolons inside.
  text = text.replace(/\b(set-cookie|cookie|proxy-authorization|authorization)\b(["']?\s*[:=]\s*)[^\n]*/gi, '$1$2<redacted>');
  text = text.replace(/\bdata:[a-z0-9.+-]*\/?[a-z0-9.+-]*[;,][^\s"'<>)]*/gi, 'data:<data>');
  text = text.replace(/\b[a-z][a-z0-9+.-]{1,30}:\/\/[^\s"'<>`)\]}]*/gi, found => {
    const trail = /[.,;:]+$/.exec(found);
    const address = trail ? found.slice(0, -trail[0].length) : found;
    return `${scrubUrl(address)}${trail ? trail[0] : ''}`;
  });
  // Query strings of addresses without a scheme ("/api/x?a=b").
  text = text.replace(/\?[A-Za-z0-9_.%[\]-]+=[^\s"'<>)\]}]*/g, '?<query>');
  text = text.replace(PAIR, '$1<redacted>');
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g, '$1 <token>');
  text = text.replace(/(?:\/Users|\/home)\/[^/\s"':]+/g, '~');
  text = text.replace(/[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');
  text = text.replace(/eyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*){1,4}/g, '<token>');
  text = text.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '<token>'); // an AWS key id may be letters only
  text = text.replace(/[A-Za-z0-9+_=-]{20,}/g, word => (looksSecret(word) ? '<token>' : word));
  text = text.replace(/\b\d(?:[ -]?\d){11,}\b/g, '<number>');
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

function cleanShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of SHAPE_KEYS) {
    const item = value[key];
    if (typeof item === 'boolean') out[key] = item;
    else if (typeof item === 'string' && /^[A-Za-z0-9_ ,.-]+$/.test(item)) out[key] = item.slice(0, LIMITS.shapeValue);
  }
  return Object.keys(out).length ? out : null;
}

const isoOf = value => (typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);
const versionOf = value => (typeof value === 'string' && VERSION.test(value) ? value : null);

// The words that make two events the same one: numbers do not count (line numbers, sizes).
function signatureOf(event) {
  const message = String(event.message || '').replace(/\d+/g, '#').toLowerCase();
  return crypto.createHash('sha1').update([event.kind, event.source, event.api || '', event.level || '', message].join('\n')).digest('hex').slice(0, 8);
}

// An event made of the listed fields only, every text scrubbed; null when it is not an event. Unknown fields are dropped.
function cleanEvent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (!KINDS.includes(input.kind) || typeof input.source !== 'string' || !SOURCE.test(input.source)) return null;
  const t = isoOf(input.t);
  if (!t || typeof input.id !== 'string' || !EVENT_ID.test(input.id)) return null;
  const versions = input.versions && typeof input.versions === 'object' ? input.versions : {};
  const event = {
    id: input.id,
    t,
    last: isoOf(input.last) || t,
    count: Number.isInteger(input.count) && input.count > 0 ? Math.min(input.count, LIMITS.count) : 1,
    kind: input.kind,
    source: input.source,
    message: scrubText(input.message),
    versions: { app: versionOf(versions.app), electron: versionOf(versions.electron), chrome: versionOf(versions.chrome) },
    engine: typeof input.engine === 'string' && ENGINE_ID.test(input.engine) ? input.engine : null,
  };
  if (LEVELS.includes(input.level)) event.level = input.level;
  const detail = scrubText(input.detail, LIMITS.detail);
  if (detail) event.detail = detail;
  if (typeof input.api === 'string' && input.api.length <= 80 && API.test(input.api)) event.api = input.api;
  const shape = cleanShape(input.shape);
  if (shape) event.shape = shape;
  if (input.source.startsWith('extension:')) {
    const ext = input.ext && typeof input.ext === 'object' ? input.ext : {};
    event.ext = { id: input.source.slice('extension:'.length), name: scrubText(ext.name, LIMITS.name), version: versionOf(ext.version) };
  }
  event.sig = signatureOf(event);
  return event;
}

module.exports = { KINDS, LEVELS, LIMITS, SHAPE_KEYS, scrubUrl, scrubText, cleanShape, cleanEvent, signatureOf };
