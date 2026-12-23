// Which group page of the Settings page (Settings.jsx) to show, and which part of it to bring into view, for `ui.actions.openSettings(id)` (h5.js).
// The pages of the Settings home ("The Settings home" in docs/design/apps-and-navigation.md, settings-groups.mjs): General (new-sessions, translation, sound-vibration,
// t-attention), Account and engines (engines, keys-storage, account-security, phone-mac-apps), Apps (plugins: "Apps and plugins"; the pages of the apps `app:<id>`) and Advanced
// (connection-details, environment, usage-recording, version-updates). A part ("section", `#h5-sec-<id>`) has an id that is unique in the whole page, so a section id alone is enough.
// Every id of an older Settings (the groups before the home had four sections: main-engine, tencent-cloud, alibaba-cloud, security, claude, usage-data, info, apps, connection; the
// groups before the page was sorted into Shared and device tabs: tasks-files, voice-translate, keyboard, devices, attention, account; the older ones before that: engines, service-links,
// claude-backends, attention-skill, and the ids of a part that was a group: rule-sync, remote, workdir, oss, translate, voice, access) is kept as an alias of the page and part that took its
// place. `rule-sync`, the removed rules and skills sync, opens the shared rules that replaced it; `skip-rules` and `vpn`, the cards that moved into the Android app, open the Android app
// part that says so. `service` (?settings=service, the app's "Service settings") is no id: the page opens Settings as it is (h5.js openServiceSettings).
// The pages that open over the home are named by `page`: an app's (`app:<registry id>`, AppPage.jsx), T-Attention's (`feature:attention`) and a plugin's of the
// Plugin market (`plugin:<name>` opens it). `plugin:feature:learn` and the other older ids of an app (its registry `aliases.settings`) open the page of the app.
// `GROUPS` (settings-groups.mjs) is the list of the home, in its order; the second line of its row on a phone is `summary`. English; the page translates them.
import { PARTS } from './settings-tabs.mjs';
import { GROUPS, GROUP_PAGES, SETTINGS_GROUPS, SECTIONS, appGroupId, appGroupInfo, isAppGroup } from './settings-groups.mjs';
import { appById, appForSettings } from './apps-registry.mjs';

export { GROUPS, GROUP_PAGES, SETTINGS_GROUPS, SECTIONS };
// The group (a row of the home, or the page of an app) by its id, or null.
export function groupInfo(id) {
  const group = GROUPS.find(item => item.id === id);
  if (group) return group;
  if (isAppGroup(id)) { const entry = appById(id.slice(4)); return entry && entry.kind === 'app' ? appGroupInfo(entry) : null; }
  return null;
}

// Old ids: a group of an older page (the whole group goes to the page that holds most of it), or a part that has an id of its own now.
const ALIASES = {
  'tasks-files': ['engines', 'device-info'], 'voice-translate': ['translation', ''], keyboard: ['sound-vibration', ''], devices: ['engines', ''], attention: ['t-attention', ''], account: ['account-security', ''],
  engines: ['engines', ''], 'service-links': ['engines', 'link'], 'attention-skill': ['new-sessions', 'agent-skills'],
  // The device tab's "Plugin management" before the Plugin market installed every plugin on every device: its parts are in the plugin pages now.
  'plugin-management': ['plugins', ''],
  'claude-backends': ['keys-storage', 'deepseek'], 'agent-backends': ['keys-storage', 'deepseek'], 'rule-sync': ['new-sessions', 'shared-rules'],
  // The groups of the Settings before the home with four sections.
  'tencent-cloud': ['keys-storage', 'cos'], 'alibaba-cloud': ['keys-storage', 'oss'], security: ['account-security', 'access-alerts'], claude: ['new-sessions', ''],
  'usage-data': ['usage-recording', ''], info: ['engines', 'device-info'], connection: ['engines', ''], apps: ['phone-mac-apps', ''],
  // The cards of the Android app's skip rules and VPN subscription left the page (they are edited in the app: Settings › Skip ads, Settings › VPN). An old link
  // lands on the Android app part, which says where they are now (AndroidApp.jsx MOVED_TO_APP).
  'skip-rules': ['phone-mac-apps', 'android-app'], vpn: ['phone-mac-apps', 'android-app'],
};
export const OLD_IDS = Object.freeze(Object.keys(ALIASES));

// The views of "Apps and plugins" (PluginMarketGroup.jsx), by every id that opens one: the old "Manage apps" (its group, its part and its page `plugin:apps`) shows the
// apps; "Add or manage" of All apps shows what can be added.
const CATALOGUE_VIEWS = { 'apps-manage': 'apps-manage', 'manage-apps': 'apps-manage', 'plugin:apps': 'apps-manage', 'apps-available': 'apps-available' };

// The parts of the Connection details page that sit inside its folded "Advanced" part: opening one of them opens "Advanced" too.
export const ADVANCED_SECTIONS = new Set(['advanced', 'connect', 'remote']);

// { group, section, page } for an id, or null for an unknown one (the page then opens as it would without one: the first group on a computer, the group
// list on a phone). `section` is '' for the top of the group; `page` (only when there is one) is the page that opens over the home: the page of an app, T-Attention's, Manage
// a plugin's of the Plugin market (`plugin:<id>` opens the plugin's page itself; a part that lives in one has it in PARTS). For a page row (`type: 'page'`) the group is
// the row's id.
const PLUGIN_PAGE = /^plugin:([a-z0-9][a-z0-9-]{0,40})$/;
const withPage = (group, section, page) => (page ? { group, section, page } : { group, section });
const pageOf = group => { const info = groupInfo(group); return info && info.type === 'page' ? info.page : ''; };
export function settingsTarget(id) {
  if (typeof id !== 'string' || !id) return null;
  if (Object.hasOwn(CATALOGUE_VIEWS, id)) return { group: 'plugins', section: CATALOGUE_VIEWS[id] };
  if (SETTINGS_GROUPS.includes(id) || isAppGroup(id)) return groupInfo(id) ? withPage(id, '', pageOf(id)) : null;
  if (Object.hasOwn(ALIASES, id)) return withPage(ALIASES[id][0], ALIASES[id][1], Object.hasOwn(PARTS, ALIASES[id][1]) ? PARTS[ALIASES[id][1]][2] : pageOf(ALIASES[id][0]));
  // A part of the page (settings-tabs.mjs lists them all), as the Settings search opens it.
  if (Object.hasOwn(PARTS, id)) return withPage(PARTS[id][0], id, PARTS[id][2]);
  // The older ids of an app (`feature:learn`, `plugin:feature:learn`) open its page; those of T-Attention open its page in General.
  const plain = id.replace(/^plugin:/, '');
  const entry = appForSettings(id) || appForSettings(plain);
  if (entry) return entry.kind === 'app' ? withPage(appGroupId(entry.id), '', appGroupId(entry.id)) : withPage('t-attention', '', 'feature:attention');
  const plugin = id.match(PLUGIN_PAGE);
  if (plugin) return { group: 'plugins', section: '', page: plugin[1] };
  return null;
}
