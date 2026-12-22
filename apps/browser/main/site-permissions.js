'use strict';
// What a website may do (the profile session's permissions): which ones every page has, which ones the person is asked about, how the answers are
// remembered per origin, and the rule that nothing asked is granted while an agent session holds the tab. Pure apart from the store's `fs`; the
// Electron wiring is site-host.js. "Permissions" in docs/design/browser-app-sites.md.
const path = require('node:path');

const FILE_NAME = 'site-permissions.json';
const MAX_SITES = 2000;

// Granted without a question, as Chrome does (the table in the design file). Everything that is neither here nor in KINDS is refused.
const ALWAYS = Object.freeze(new Set([
  'fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'persistent-storage', 'background-sync', 'screen-wake-lock', 'mediaKeySystem', 'sensors', 'midi',
]));
// Kept from a page while an agent session's cover is over the tab: they would take the screen or the pointer away from the Take over control.
const COVERED_OFF = Object.freeze(new Set(['fullscreen', 'pointerLock']));

// Electron's permission name -> the kind the person is asked about.
const ASKED = Object.freeze({
  geolocation: 'geolocation', 'geolocation-approximate': 'geolocation', notifications: 'notifications', 'clipboard-read': 'clipboard-read',
  midiSysex: 'midiSysex', 'local-network': 'local-network', 'local-network-access': 'local-network', 'loopback-network': 'local-network',
});
const MEDIA_KIND = Object.freeze({ video: 'camera', audio: 'microphone' });

// The kinds a person can allow or block, in the order the settings page lists them. open-external is followed by ":<scheme>".
const KINDS = Object.freeze(['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read', 'midiSysex', 'local-network']);
const OPEN_EXTERNAL = 'open-external';
const EXTERNAL_KIND = /^open-external:([a-z][a-z0-9+.-]{0,63})$/;
const isKind = kind => KINDS.includes(kind) || EXTERNAL_KIND.test(String(kind));

// Schemes a page may never hand to another application: what the browser shows itself, what reads this computer, and this product's own.
const NEVER_EXTERNAL = Object.freeze(new Set([
  'http', 'https', 'ws', 'wss', 'file', 'javascript', 'data', 'blob', 'about', 'vbscript', 'filesystem', 'view-source', 'chrome', 'chrome-extension',
  'chrome-untrusted', 'devtools', 'tagent-browser', 'tagent', 't-agent', 'res', 'jar',
]));

// The scheme of an address that another application would open, or null (also for the schemes a page may never open that way).
function externalScheme(value) {
  const match = /^([a-z][a-z0-9+.-]{0,63}):/i.exec(String(value ?? ''));
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  return NEVER_EXTERNAL.has(scheme) ? null : scheme;
}

// The origin of an http(s) address as the browser sees it, or null.
function originOf(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch { return null; }
}

// https, or this computer's own names.
function isSecureOrigin(origin) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

// The kinds a permission stands for. `media` carries the wanted devices; a check that names none stands for either of them.
function kindsOf(permission, { mediaTypes } = {}) {
  if (permission === 'media') {
    const kinds = (mediaTypes || []).map(type => MEDIA_KIND[type]).filter(Boolean);
    return kinds.length ? kinds : ['camera', 'microphone'];
  }
  return ASKED[permission] ? [ASKED[permission]] : [];
}

// The answer to one request or check.
//   { permission, mediaTypes?, scheme?, origin, topOrigin, held, covered, remembered(origin, kind), once(origin, kind), anyOf }
//   held      an agent session holds the tab: nothing asked is granted and nothing is asked
//   covered   its cover is over the page: full screen and pointer lock are refused too
//   anyOf     one of the kinds is enough (a media check that names no device)
// Returns { verdict: 'allow' | 'deny' | 'ask', kinds: [the kinds still to ask], why? }.
function decide({ permission, mediaTypes, scheme, origin, topOrigin, held = false, covered = false, remembered = () => undefined, once = () => false, anyOf = false }) {
  const deny = why => ({ verdict: 'deny', kinds: [], why });
  if (ALWAYS.has(permission)) return covered && COVERED_OFF.has(permission) ? deny('agent') : { verdict: 'allow', kinds: [] };
  // Screen sharing is asked by the picker every time; the request handler only lets it get there.
  const external = permission === 'openExternal';
  const kinds = external ? (scheme ? [`${OPEN_EXTERNAL}:${scheme}`] : []) : permission === 'display-capture' ? [] : kindsOf(permission, { mediaTypes });
  if (!kinds.length && permission !== 'display-capture') return deny('never');
  if (!origin) return deny('origin');
  if (held) return deny('agent');
  if (!external && !(isSecureOrigin(origin) && isSecureOrigin(topOrigin || origin))) return deny('insecure');
  if (permission === 'display-capture') return { verdict: 'allow', kinds: [] };
  const state = kind => remembered(origin, kind) || (once(origin, kind) ? 'allow' : 'ask');
  const states = kinds.map(state);
  if (anyOf) return states.includes('allow') ? { verdict: 'allow', kinds: [] } : states.every(value => value === 'block') ? deny('blocked') : { verdict: 'ask', kinds };
  if (states.includes('block')) return deny('blocked');
  const missing = kinds.filter((kind, index) => states[index] !== 'allow');
  return missing.length ? { verdict: 'ask', kinds: missing } : { verdict: 'allow', kinds: [] };
}

function clean(data) {
  const sites = new Map();
  for (const [origin, entry] of Object.entries((data && data.sites) || {}).slice(0, MAX_SITES)) {
    if (originOf(origin) !== origin || !entry || typeof entry !== 'object') continue;
    const kept = Object.entries(entry).filter(([kind, value]) => isKind(kind) && (value === 'allow' || value === 'block'));
    if (kept.length) sites.set(origin, Object.fromEntries(kept));
  }
  return sites;
}

// The remembered choices, in <userData>/site-permissions.json. A file that cannot be read or is damaged means "nothing remembered".
function createSiteStore({ fs, dir }) {
  const file = path.join(dir, FILE_NAME);
  let sites;
  try { sites = clean(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { sites = new Map(); }
  const save = () => {
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, sites: Object.fromEntries(sites) }, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, file);
  };
  return {
    file,
    get: (origin, kind) => sites.get(origin)?.[kind],
    // value: 'allow', 'block', or 'ask' (forget). False for anything else.
    set(origin, kind, value) {
      if (originOf(origin) !== origin || !isKind(kind) || !['allow', 'block', 'ask'].includes(value)) return false;
      const entry = { ...sites.get(origin) };
      if (value === 'ask') delete entry[kind]; else entry[kind] = value;
      if (Object.keys(entry).length) sites.set(origin, entry); else sites.delete(origin);
      save();
      return true;
    },
    remove(origin) { if (!sites.delete(origin)) return false; save(); return true; },
    reset() { sites.clear(); save(); },
    list: () => [...sites].sort(([a], [b]) => a.localeCompare(b)).map(([origin, entry]) => ({ origin, permissions: { ...entry } })),
  };
}

const SENTENCES = Object.freeze({
  camera: 'use your camera', microphone: 'use your microphone', geolocation: 'know your location', notifications: 'show notifications',
  'clipboard-read': 'read what you copied to the clipboard', midiSysex: 'control and reprogram your MIDI devices', 'local-network': 'connect to devices on your local network',
});

// The sentence of the question, one English sentence per case so the language layer can translate it whole.
function questionText(origin, kinds) {
  if (kinds.includes('camera') && kinds.includes('microphone')) return `${origin} wants to use your camera and microphone`;
  return `${origin} wants to ${SENTENCES[kinds[0]]}`;
}

module.exports = { FILE_NAME, ALWAYS, COVERED_OFF, KINDS, OPEN_EXTERNAL, SENTENCES, isKind, externalScheme, originOf, isSecureOrigin, kindsOf, decide, createSiteStore, questionText };
