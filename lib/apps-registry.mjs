// The registry of the page's destinations and apps: pure data and small pure helpers (no React, no imports of screens), so a Node test can read it. One entry
// per destination of the navigation (Sessions, Attention, Settings) and per app of the inventory (Mind maps, Prototypes, Learn, Mail, Browser
// extension, Usage time, Memories, Engine proxy and the four Android-only apps). The rail (the wide layout's, and the one inside a phone's drawer) is built from it (`nav-model.mjs`); the lazy screen of an entry
// is found by its `page` key in `apps-screens.jsx`. See "The registry" and "Migration" (step 1) in docs/design/apps-and-navigation.md.
//
// Fields of an entry:
//   id         kebab-case; the page's view name (`railView`, `phoneView`) and the middle of the DOM id (`h5-nav-<id>`) unless `nav` names another.
//   title      English label (the Chinese text is in public/js/i18n-zh-ui.js); summary: one English line for the lists of later steps.
//   kind       'core' (always in the rail, never turned off) or 'app' (can be pinned and turned off).
//   icon       a name of Icons.jsx (`PATHS`, `DRAWN`, or the icons that mail-icons.mjs adds to `DRAWN`).
//   screen     what draws it: 'view' (the page's own layout), 'lazy' (a chunk of lazy-screens.jsx, its `page` key is in apps-screens.jsx), 'script' (the
//              classic script of the mind maps, opened through `ui.actions`), 'native' (an Android screen) or 'none' (no screen: its settings page is all it has, as Browser).
//   page       the key in apps-screens.jsx for a 'lazy' screen, else null.
//   platforms  where it has a screen: 'web' (the page, also inside the phone apps), 'android', 'ios', 'mac'. An entry without 'web' never reaches the page's navigation.
//   default    'on' or 'off' for a person who never chose (not read by anything yet; the enable switch is step 3).
//   pinnable   whether the person may pin it to the rail (step 5); canDisable: whether it may be turned off (step 3). Core is neither.
//   nav        the item it has in the rail, or null: { rail: 'top' | 'bottom', railId, toggle?, short? }. `rail: 'top'` is the list of `RAIL_DESTINATIONS`, 'bottom' the
//              Settings button under it. A CORE entry is always shown (`navigation`). An APP entry with a `nav` is on the rail while it is on (pinned ones first), with this
//              id, so the ids of Mind maps, Learn and Prototypes did not change. The rail is the wide layout's and the one inside a phone's drawer (the same items, the
//              same ids; there is no bottom navigation since 2026-12-24). `short` is the label where the title does not fit under an icon. A pinnable app has a nav and the
//              other way round. The array order of this file is the order of the core items and of the apps that are not pinned.
//   settings   where its settings are ("The Settings home" in docs/design/apps-and-navigation.md): { group (the Settings group or page id: an app's is `app:<id>`, a core entry's
//              a group of settings-groups.mjs, or null), page (the page over the home that holds them: `app:<id>`, `feature:attention`, or null), parts (ids of PARTS drawn in
//              Settings), device (ids of PARTS that are about this device, drawn under "This device") }.
//   tcli       its `tcli` group, or null. surface: its `surface` in the page-time beats (usage-beats.mjs, services/usage-time.js; `SURFACES` below is the list of them) or null while it has none. test: its area in
//              scripts/test-manifest.js, or null.
//   presentation  how its screen is shown: 'page' (the default: a page or dialog of its own) or 'layer' (a top layer pulled down over the session page: Settings, Mind maps, Prototypes and Learn;
//              "The layers" in docs/design/page-navigation.md). It never makes an entry a new kind of destination: the rail still decides by `nav`, pins by `pinnable`.
//   aliases    old names that keep working: { ids (older ids of the entry), settings (ids that `openSettings` knew for it), links (query parameters of `/h5?...`
//              that open it) }.

const KINDS = ['core', 'app'];
const SCREENS = ['view', 'lazy', 'script', 'native', 'none'];
const PLATFORMS = ['web', 'android', 'ios', 'mac'];
const DEFAULTS = ['on', 'off'];
const PRESENTATIONS = ['page', 'layer'];
const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

// The problems of one entry, as sentences (an empty list: it is complete). The test of the registry and `defineApps` use it.
export function validateEntry(entry) {
  const out = [];
  const name = entry && typeof entry.id === 'string' ? entry.id : '(no id)';
  const bad = text => out.push(`${name}: ${text}`);
  if (!entry || typeof entry !== 'object') return ['an entry is not an object'];
  if (typeof entry.id !== 'string' || !ID.test(entry.id)) bad('the id is not kebab-case');
  for (const field of ['title', 'summary', 'icon']) if (typeof entry[field] !== 'string' || !entry[field].trim()) bad(`${field} is empty`);
  if (!KINDS.includes(entry.kind)) bad('kind is not core or app');
  if (!SCREENS.includes(entry.screen)) bad('screen is unknown');
  if ((entry.screen === 'lazy') !== (typeof entry.page === 'string' && entry.page !== '')) bad('page is a key exactly for a lazy screen');
  if (!Array.isArray(entry.platforms) || !entry.platforms.length || entry.platforms.some(item => !PLATFORMS.includes(item))) bad('platforms are empty or unknown');
  if (!DEFAULTS.includes(entry.default)) bad('default is not on or off');
  if (entry.presentation !== undefined && !PRESENTATIONS.includes(entry.presentation)) bad('presentation is page or layer');
  if (entry.presentation === 'layer' && entry.screen !== 'lazy' && entry.screen !== 'script') bad('a layer has a screen of the page (lazy or script)');
  if (typeof entry.pinnable !== 'boolean' || typeof entry.canDisable !== 'boolean') bad('pinnable and canDisable are booleans');
  if (entry.kind === 'core' && (entry.pinnable || entry.canDisable || entry.default !== 'on')) bad('a core entry is on, not pinnable and cannot be turned off');
  if (entry.screen === 'native' && (!Array.isArray(entry.platforms) || entry.platforms.includes('web'))) bad('a native screen is not on the web');
  const nav = entry.nav;
  if (nav !== null) {
    if (!nav || typeof nav !== 'object') bad('nav is null or an object');
    else {
      if (!['top', 'bottom'].includes(nav.rail)) bad('nav.rail is top or bottom (nav is null otherwise)');
      if (!/^h5-nav-[a-z0-9-]+$/.test(nav.railId || '')) bad('nav.railId is a DOM id of the rail');
      if (nav.short !== undefined && (typeof nav.short !== 'string' || !nav.short.trim())) bad('nav.short is the short label of the rail, or absent');
      if (!Array.isArray(entry.platforms) || !entry.platforms.includes('web')) bad('a destination of the page is on the web');
      if (entry.screen === 'none' || entry.screen === 'native') bad('a destination has a screen of the page');
      if (entry.kind === 'app' && !entry.pinnable) bad('an app with an item in the rail is pinnable');
    }
  }
  if (entry.kind === 'app' && entry.pinnable && nav === null) bad('a pinnable app has the item it shows when pinned (nav)');
  const settings = entry.settings;
  if (!settings || (settings.group !== null && typeof settings.group !== 'string') || (settings.page !== null && typeof settings.page !== 'string')
    || !Array.isArray(settings.parts) || !Array.isArray(settings.device)) bad('settings is { group, page, parts, device }');
  for (const field of ['tcli', 'surface', 'test']) if (entry[field] !== null && (typeof entry[field] !== 'string' || !entry[field])) bad(`${field} is a string or null`);
  const aliases = entry.aliases;
  if (!aliases || !['ids', 'settings', 'links'].every(key => Array.isArray(aliases[key]) && aliases[key].every(item => typeof item === 'string' && item))) bad('aliases is { ids, settings, links } of strings');
  return out;
}

const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
// The entries, checked and frozen. A broken entry throws when the module loads (the test of the registry catches it first).
export function defineApps(list) {
  const problems = list.flatMap(validateEntry);
  if (problems.length) throw new Error(`The apps registry is not valid: ${problems.join('; ')}`);
  return freeze(list);
}

const NONE = { group: null, page: null, parts: [], device: [] };
const noAliases = { ids: [], settings: [], links: [] };

// Order: the rail lists its entries in this order (today's: Sessions, Attention, Mind maps, Prototypes, Learn, then Settings).
export const REGISTRY = defineApps([
  // ── Core: the three things that always have a place ──
  {
    id: 'sessions', title: 'Sessions', summary: 'Tasks and terminals', kind: 'core', icon: 'terminalKeyboard', screen: 'view', page: null, platforms: ['web'],
    default: 'on', pinnable: false, canDisable: false, nav: { rail: 'top', railId: 'h5-nav-sessions' },
    settings: { group: 'new-sessions', page: null, parts: [], device: [] }, tcli: 'session', surface: 'sessions', test: 'terminal-and-bottom-bar',
    aliases: { ids: [], settings: [], links: ['openTerminal'] },
  },
  {
    id: 'attention', title: 'Attention', summary: 'Tasks that need you', kind: 'core', icon: 'attention', screen: 'lazy', page: 'attention', platforms: ['web'],
    default: 'on', pinnable: false, canDisable: false, nav: { rail: 'top', railId: 'h5-nav-attention', toggle: true },
    settings: { group: 't-attention', page: 'feature:attention', parts: ['notifier-plugins', 'notify-rules', 'attention-calm', 'attention-summary', 'attention-guide'], device: [] },
    tcli: 'attention', surface: 'attention', test: 'attention', aliases: { ids: [], settings: ['feature:attention', 'plugin:feature:attention'], links: ['openAttention'] },
  },
  // ── Apps that were fixed destinations of the rail and the bar until step 6 and are shown while pinned now ──
  {
    id: 'maps', presentation: 'layer', title: 'Mind maps', summary: 'Outline notes and plans', kind: 'app', icon: 'mindmap', screen: 'script', page: null, platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-maps' },
    settings: NONE, tcli: 'mindmap', surface: 'mindmaps', test: 'mind-maps', aliases: { ids: ['mindmaps'], settings: [], links: [] },
  },
  {
    id: 'protos', presentation: 'layer', title: 'Prototypes', summary: 'Screens an agent drew for you to review', kind: 'app', icon: 'prototypes', screen: 'lazy', page: 'protos', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-protos' },
    settings: NONE, tcli: 'proto', surface: 'protos', test: 'prototypes', aliases: { ids: ['prototypes'], settings: [], links: ['proto'] },
  },
  {
    id: 'learn', presentation: 'layer', title: 'Learn', summary: 'Listen, coach, mistakes and progress for English', kind: 'app', icon: 'learn', screen: 'lazy', page: 'learn', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-learn' },
    settings: { group: 'app:learn', page: 'app:learn', parts: ['learn-enabled', 'learn-settings'], device: [] }, tcli: null, surface: 'learn', test: 'learn-and-listen',
    aliases: { ids: [], settings: ['feature:learn', 'plugin:feature:learn'], links: ['learn'] },
  },
  {
    id: 'settings', presentation: 'layer', title: 'Settings', summary: 'Devices, accounts, keys and plugins', kind: 'core', icon: 'setting', screen: 'lazy', page: 'settings', platforms: ['web'],
    default: 'on', pinnable: false, canDisable: false, nav: { rail: 'bottom', railId: 'h5-nav-settings' },
    settings: NONE, tcli: null, surface: 'settings', test: 'settings', aliases: { ids: [], settings: [], links: ['settings'] },
  },
  // ── Mail and apps reached from Settings or a link: Mail is pinnable (a dialog item), the others have no item in the rail ──
  {
    id: 'mail', title: 'Mail', summary: 'Read your mailboxes; agents read them with tcli mail', kind: 'app', icon: 'mail', screen: 'lazy', page: 'mail', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-mail' },
    settings: { group: 'app:mail', page: 'app:mail', parts: ['mail-accounts'], device: [] }, tcli: 'mail', surface: 'mail', test: 'mail',
    aliases: { ids: [], settings: ['feature:mail', 'plugin:feature:mail'], links: ['mail'] },
  },
  // ── News: the person's RSS and Atom feeds, read only while the page is open ("The gate" in docs/design/news.md) ──
  {
    id: 'news', title: 'News', summary: 'Read your news feeds', kind: 'app', icon: 'news', screen: 'lazy', page: 'news', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-news' },
    settings: { group: 'app:news', page: 'app:news', parts: ['news-feeds'], device: [] }, tcli: null, surface: 'news', test: 'news',
    aliases: { ids: [], settings: [], links: ['news'] },
  },
  {
    id: 'browser', title: 'Browser', summary: 'Chrome for agent sessions, and T-Browser on Android', kind: 'app', icon: 'globe', screen: 'none', page: null, platforms: ['web', 'android'],
    default: 'on', pinnable: false, canDisable: true, nav: null,
    settings: { group: 'app:browser', page: 'app:browser', parts: ['browser-skill', 'browser-workflows', 'browser-sites', 'browser-app', 'browser-app-default', 'browser-app-remote', 'browser-app-profile', 'browser-phone'], device: ['browser-ext'] }, tcli: 'browser', surface: null,
    test: 'browser-workflows', aliases: { ids: [], settings: ['feature:browser', 'plugin:feature:browser'], links: [] },
  },
  {
    id: 'usage-time', title: 'Usage time', summary: 'Where your time goes', kind: 'app', icon: 'clockCircle', screen: 'lazy', page: 'usage-time', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-usage-time', short: 'Usage' },
    settings: { group: 'app:usage-time', page: 'app:usage-time', parts: ['usage-time'], device: [] }, tcli: null, surface: 'usage-time', test: 'usage', aliases: noAliases,
  },
  {
    id: 'memories', title: 'Memories', summary: 'Notes to remember and the weekly digest', kind: 'app', icon: 'designDoc', screen: 'lazy', page: 'memories', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-memories' },
    settings: { group: 'app:memories', page: 'app:memories', parts: ['usage-memories', 'usage-digest'], device: [] }, tcli: null, surface: 'memories', test: 'usage', aliases: noAliases,
  },
  // ── Engine proxy: a web app of the computer an engine runs on, off until the person turns it on ("The gate for new features" and "Engine proxy" in docs/design/apps-and-navigation.md) ──
  {
    id: 'engine-proxy', title: 'Engine proxy', summary: 'Send this engine\u2019s traffic and its terminals through a proxy', kind: 'app', icon: 'desktop', screen: 'lazy', page: 'engine-proxy', platforms: ['web'],
    default: 'off', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-engine-proxy', short: 'Proxy' },
    settings: { group: 'app:engine-proxy', page: 'app:engine-proxy', parts: ['engine-proxy'], device: [] }, tcli: null, surface: null, test: 'engine-proxy', aliases: noAliases,
  },
  // ── Private network: this computer as a member of the mesh whose hub is the owner's VPS; off until turned on ("The gate for new features" and "Private network" in docs/design/private-network.md) ──
  {
    id: 'mesh', title: 'Private network', summary: 'Reach this computer and its home network from your other devices', kind: 'app', icon: 'link', screen: 'lazy', page: 'mesh', platforms: ['web', 'android'],
    default: 'off', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-mesh', short: 'Network' },
    settings: { group: 'app:mesh', page: 'app:mesh', parts: ['mesh'], device: [] }, tcli: 'mesh', surface: null, test: 'mesh', aliases: noAliases,
  },
  // ── Shared clipboard: text and images copied on one device are on the others; off until turned on, it reads the clipboard ("The gate" in docs/design/shared-clipboard.md) ──
  {
    id: 'clipboard', title: 'Shared clipboard', summary: 'What you copy on one device is on the others', kind: 'app', icon: 'copy', screen: 'lazy', page: 'clipboard', platforms: ['web', 'android'],
    default: 'off', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-clipboard', short: 'Clipboard' },
    settings: { group: 'app:clipboard', page: 'app:clipboard', parts: ['clipboard'], device: [] }, tcli: 'clip', surface: null, test: 'clipboard', aliases: noAliases,
  },
  // ── Keyboard (T-Input): the input method. Off until the person turns it on; its page leads to the phone's native screen ("The gate" in docs/design/input.md) ──
  {
    id: 'input', title: 'Keyboard', summary: 'Type Chinese and English with T-Input', kind: 'app', icon: 'keyboard', screen: 'none', page: null, platforms: ['web', 'android', 'mac'],
    default: 'off', pinnable: false, canDisable: true, nav: null,
    settings: { group: 'app:input', page: 'app:input', parts: ['input'], device: [] }, tcli: null, surface: null, test: 'input', aliases: noAliases,
  },
  // ── Editor: the files of the shown session's folder; agents edit files themselves, so it has no tcli group ("The gate" in docs/design/file-editor.md) ──
  {
    id: 'editor', title: 'Editor', summary: "Edit the files of a session's folder", kind: 'app', presentation: 'layer', icon: 'code', screen: 'lazy', page: 'editor', platforms: ['web'],
    default: 'on', pinnable: true, canDisable: true, nav: { rail: 'top', railId: 'h5-nav-editor' },
    settings: { group: 'app:editor', page: 'app:editor', parts: ['editor'], device: [] }, tcli: null, surface: 'editor', test: 'file-editor', aliases: noAliases,
  },
  // ── Android-only apps: native screens of the Android app (Settings there), never in the page's navigation ──
  {
    id: 'music', title: 'T-Music', summary: 'Songs on this phone', kind: 'app', icon: 'musicNote', screen: 'native', page: null, platforms: ['android'],
    default: 'on', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: null, surface: null, test: null, aliases: noAliases,
  },
  {
    id: 'vpn', title: 'VPN', summary: 'A VPN profile on this phone', kind: 'app', icon: 'shield', screen: 'native', page: null, platforms: ['android'],
    default: 'on', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: 'vpn', surface: null, test: null, aliases: noAliases,
  },
  {
    id: 'skip-ads', title: 'Skip ads', summary: 'Skips the opening ads of other apps', kind: 'app', icon: 'closeCircle', screen: 'native', page: null, platforms: ['android'],
    default: 'on', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: null, surface: null, test: null, aliases: noAliases,
  },
  {
    id: 'floating-ball', title: 'Floating ball', summary: 'A ball over other apps for quick actions', kind: 'app', icon: 'floatBall', screen: 'native', page: null, platforms: ['android'],
    default: 'on', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: null, surface: null, test: null, aliases: noAliases,
  },
  // Off until the person turns it on: it forwards the phone's adb connection to the main engine ("The gate for new features" and "Remote ADB" in docs/design/android-remote-adb.md).
  {
    id: 'remote-adb', title: 'Remote ADB', summary: 'Use adb on this phone from a computer over the internet', kind: 'app', icon: 'desktop', screen: 'native', page: null, platforms: ['android'],
    default: 'off', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: 'adb', surface: null, test: null, aliases: noAliases,
  },
  // Off until turned on: it needs the "Nearby devices" permission ("The gate" in docs/design/android-bluetooth-battery.md). No tcli group: it is a notification of this phone only.
  {
    id: 'bluetooth-battery', title: 'Bluetooth battery', summary: 'A reminder when a Bluetooth device runs low', kind: 'app', icon: 'bluetooth', screen: 'native', page: null, platforms: ['android'],
    default: 'off', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: null, surface: null, test: null, aliases: noAliases,
  },
  // ── Mac-only: a part of the Mac app with no page screen; its switch ("Screenshot Tools") and shortcuts are in that app's menu bar menu ("The gate" in docs/design/mac-screenshot.md) ──
  {
    id: 'screenshot', title: 'Screenshot', summary: 'Capture, draw on and pin pictures of the screen in the Mac app', kind: 'app', icon: 'image', screen: 'none', page: null, platforms: ['mac'],
    default: 'on', pinnable: false, canDisable: true, nav: null, settings: NONE, tcli: null, surface: null, test: null, aliases: noAliases,
  },
]);
// The page-time surfaces ("Page time" in docs/design/usage-time-page.md): the `surface` of every entry that has one, once each, in the registry's order, then 'other' (the page
// when none of them is shown). usage-beats.mjs (the page) and services/usage-time.js (the server) take their list from here, so a new app is counted without editing either.
export const OTHER_SURFACE = 'other';
export const SURFACES = Object.freeze([...new Set(REGISTRY.map(entry => entry.surface).filter(Boolean)), OTHER_SURFACE]);
export const CORE = REGISTRY.filter(entry => entry.kind === 'core');
export const APPS = REGISTRY.filter(entry => entry.kind === 'app');
// How an entry is shown: 'layer' for the ones pulled down over the session page, else 'page'. The layers, in the order of the launcher: Settings first, then the apps as listed.
export const presentationOf = entry => (entry && entry.presentation === 'layer' ? 'layer' : 'page');
export const isLayer = id => presentationOf(appById(id)) === 'layer';
export const LAYERS = REGISTRY.filter(entry => entry.presentation === 'layer' && entry.platforms.includes('web'));

// An entry by its id (exact), or null.
export const appById = id => REGISTRY.find(entry => entry.id === id) || null;
// An entry by its id or one of its older ids (`aliases.ids`), or null.
export const findApp = key => (typeof key === 'string' && key ? REGISTRY.find(entry => entry.id === key || entry.aliases.ids.includes(key)) || null : null);
// The entry that an id of `openSettings` names (`aliases.settings`), or null.
export const appForSettings = id => (typeof id === 'string' && id ? REGISTRY.find(entry => entry.aliases.settings.includes(id)) || null : null);
// The entry that a query parameter of the page's address opens (`/h5?learn=...`: 'learn'), or null.
export const appForLink = param => (typeof param === 'string' && param ? REGISTRY.find(entry => entry.aliases.links.includes(param)) || null : null);
// The entries that have a screen on a platform ('web' is the page), in the registry's order.
export const appsFor = platform => REGISTRY.filter(entry => entry.platforms.includes(platform));
// The CORE entries of one place of the navigation, in order: 'rail' (the top list) or 'rail-bottom' (under it). They are always shown (Sessions, Attention, Settings);
// an app is on the rail while it is on. Only entries with a screen on the page appear.
export function navigation(place = 'rail') {
  return appsFor('web').filter(entry => entry.kind === 'core' && entry.nav && entry.nav.rail === (place === 'rail-bottom' ? 'bottom' : 'top'));
}
// The ids of the apps that have a screen of their own on the page and so a rail item, in the registry's order.
export const appIdsFor = () => appsFor('web').filter(entry => entry.kind === 'app' && entry.nav).map(entry => entry.id);
// The rail item of the app with this id while it is pinned, or null when the id is no app that can be pinned and has a screen on the page.
export function pinnedItem(id) {
  const entry = appsFor('web').find(item => item.id === id);
  if (!entry || entry.kind !== 'app' || !entry.pinnable || !entry.nav) return null;
  return { ...navItem(entry), pinned: true };
}
// The item of the rail for an entry, in the shape `nav-model.mjs` has always had: { view, id, icon, label, toggle? }.
export function navItem(entry) {
  const item = { view: entry.id, id: entry.nav.railId, icon: entry.icon, label: entry.nav.short || entry.title };
  if (entry.nav.short) item.name = entry.title; // the whole name, for the accessible name and the tooltip
  if (entry.nav.toggle) item.toggle = true;
  return item;
}
