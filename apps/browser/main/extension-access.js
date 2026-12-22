'use strict';
// What an extension asks for, in plain words, and whether a new version asks for more ("Chrome Web Store install and updates" in
// docs/design/browser-app-extensions.md). Pure. The English sentences here are the keys of the Chinese dictionary (public/js/i18n-zh-ui.js).

const WORDS = Object.freeze({
  activeTab: 'Access the page you are on when you use it',
  bookmarks: 'Read and change your bookmarks',
  clipboardRead: 'Read what you copy',
  clipboardWrite: 'Change what you copy',
  contextMenus: 'Add items to the right-click menu',
  cookies: 'Read and change cookies of the sites it can access',
  declarativeNetRequest: 'Block content on web pages',
  declarativeNetRequestWithHostAccess: 'Block content on web pages',
  downloads: 'Manage your downloads',
  geolocation: 'Know your location',
  history: 'Read and change your browsing history',
  identity: 'Sign you in with your accounts',
  management: 'Manage your other extensions',
  nativeMessaging: 'Talk to other programs on this computer',
  notifications: 'Show notifications',
  privacy: 'Change privacy settings',
  proxy: 'Change how the browser connects to the network',
  scripting: 'Run its code on the sites it can access',
  storage: 'Store data on this computer',
  tabs: 'See the addresses and titles of your tabs',
  unlimitedStorage: 'Store data on this computer',
  webNavigation: 'See the pages you visit',
  webRequest: 'See the network requests of the sites it can access',
  webRequestAuthProvider: 'See the network requests of the sites it can access',
  webRequestBlocking: 'See and block the network requests of the sites it can access',
});
// Permissions with nothing a person has to decide about.
const QUIET = Object.freeze(['alarms', 'idle', 'offscreen', 'sidePanel', 'tabGroups', 'fontSettings', 'gcm', 'power']);
// What this browser is known not to have ("Gaps in Electron's chrome.*" in the design file): permission or manifest key.
const UNSUPPORTED = Object.freeze(['sidePanel', 'nativeMessaging', 'declarativeNetRequest', 'declarativeNetRequestWithHostAccess', 'identity', 'webAuthenticationProxy', 'history', 'bookmarks', 'sessions', 'proxy', 'power', 'system.cpu', 'system.memory', 'system.storage', 'system.display', 'tts', 'omnibox']);
const UNSUPPORTED_KEYS = Object.freeze({ side_panel: 'sidePanel', declarative_net_request: 'declarativeNetRequest', omnibox: 'omnibox' });

const strings = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string').map(item => item.slice(0, 300)) : []);
const isPattern = value => value === '<all_urls>' || value.includes('://');
const unique = list => [...new Set(list)].sort();

// The permissions and site patterns of a manifest. Optional ones count too: this browser grants them when asked, without asking the person.
function accessOf(manifest) {
  const all = [...strings(manifest.permissions), ...strings(manifest.optional_permissions)];
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  const hosts = [
    ...all.filter(isPattern), ...strings(manifest.host_permissions), ...strings(manifest.optional_host_permissions),
    ...scripts.flatMap(script => strings(script && script.matches)),
  ];
  return { permissions: unique(all.filter(item => !isPattern(item))), hosts: unique(hosts) };
}

// { scheme, host } of a match pattern; the path does not count, as in Chrome's own warnings.
function parsePattern(pattern) {
  if (pattern === '<all_urls>') return { scheme: '*', host: '*' };
  const match = /^([^:]+):\/\/([^/]*)/.exec(pattern);
  return match ? { scheme: match[1], host: match[2] } : { scheme: '', host: pattern };
}
function covers(old, next) {
  const a = parsePattern(old);
  const b = parsePattern(next);
  const scheme = a.scheme === b.scheme || (a.scheme === '*' && ['http', 'https', '*'].includes(b.scheme)) || old === '<all_urls>';
  if (!scheme) return false;
  if (a.host === '*' || a.host === b.host) return true;
  if (!a.host.startsWith('*.')) return false;
  const domain = a.host.slice(2);
  const other = b.host.replace(/^\*\./, '');
  return other === domain || other.endsWith(`.${domain}`);
}

// What `next` asks for that `approved` did not: { permissions, hosts } (both empty when nothing is new).
function widened(approved, next) {
  return {
    permissions: next.permissions.filter(item => !approved.permissions.includes(item)),
    hosts: next.hosts.filter(host => !approved.hosts.some(old => covers(old, host))),
  };
}
const isWider = change => change.permissions.length > 0 || change.hosts.length > 0;

const everywhere = pattern => { const { scheme, host } = parsePattern(pattern); return host === '*' && ['*', 'http', 'https'].includes(scheme); };

// The sections a confirmation shows for an access: [{ title, items, verbatim }]; `verbatim` items are host names, never translated.
function describeAccess({ permissions, hosts }) {
  const sections = [];
  if (hosts.length) {
    if (hosts.some(everywhere)) sections.push({ title: 'Site access', items: ['Read and change your data on all websites'], verbatim: false });
    else sections.push({ title: 'Read and change your data on these sites', items: unique(hosts.map(host => parsePattern(host).host || host)), verbatim: true });
  }
  const items = [...new Set(permissions.filter(item => !QUIET.includes(item)).map(item => (Object.prototype.hasOwnProperty.call(WORDS, item) ? WORDS[item] : `Use the permission ${item}`)))];
  if (items.length) sections.push({ title: 'It can also', items, verbatim: false });
  return sections;
}

function unsupportedOf(manifest) {
  const { permissions } = accessOf(manifest);
  return unique([...permissions.filter(item => UNSUPPORTED.includes(item)), ...Object.entries(UNSUPPORTED_KEYS).filter(([key]) => manifest[key]).map(([, name]) => name)]);
}

// A "__MSG_key__" name is read from the package's default locale.
function localizedName(manifest, files) {
  const match = /^__MSG_(\w+)__$/.exec(manifest.name || '');
  if (!match) return String(manifest.name || '').slice(0, 200);
  const file = files.find(item => item.name === `_locales/${manifest.default_locale}/messages.json`);
  try {
    const messages = JSON.parse(file.data.toString('utf8').replace(/^\uFEFF/, ''));
    const key = Object.keys(messages).find(name => name.toLowerCase() === match[1].toLowerCase());
    return String(messages[key].message).slice(0, 200);
  } catch { return manifest.name.slice(0, 200); }
}

module.exports = { accessOf, covers, widened, isWider, describeAccess, unsupportedOf, localizedName };
