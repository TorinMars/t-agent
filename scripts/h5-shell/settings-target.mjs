// Which group of the Settings page (Settings.jsx) to show, and which part of it to bring into view, for `ui.actions.openSettings(id)` (h5.js).
// The groups of the Shared tab: main-engine, tencent-cloud, alibaba-cloud, deepseek, glm, translation, security, claude, plugins (the plugin market), usage-data;
// the groups of a device tab: info, apps, sound-vibration, connection, account-security ("Settings, Devices and Update" in
// docs/design/page-files-and-settings.md). A part ("section", `#h5-sec-<id>`) has an id that is unique in the whole page, so a section id alone is enough.
// The groups before the page was sorted into Shared and device tabs (tasks-files, voice-translate, keyboard, devices, attention, account) and the older ones before
// that (engines, service-links, claude-backends, attention-skill, and the ids of a part that was a group: rule-sync, remote, workdir, oss, translate, voice, access) are kept as
// aliases of the group and part that took their place. `rule-sync`, the removed rules and skills sync, opens the shared rules that replaced it; `skip-rules` and
// `vpn`, the cards that moved into the Android app, open the Android app part that says so. `service` (?settings=service, the app's "Service settings") is no id:
// the page opens Settings as it is (h5.js openServiceSettings).
// `GROUPS` is the group list of the page, in its order (the Shared tab's groups, then a device tab's): the tab that draws it (`tab`, settings-tabs.mjs), the title, the one
// line under the title of the group's page (`description`) and the second line of its row in the list on a phone (`summary`). English; the page translates them.
import { PARTS } from './settings-tabs.mjs';

export const GROUPS = [
  { id: 'main-engine', tab: 'shared', title: 'Main engine', description: 'The engine that holds the shared settings, and how they are copied to the others.', summary: 'Which engine holds the shared settings' },
  { id: 'tencent-cloud', tab: 'shared', title: 'Tencent Cloud', description: 'The keys of Tencent Cloud and its cloud storage.', summary: 'Cloud storage COS' },
  { id: 'alibaba-cloud', tab: 'shared', title: 'Alibaba Cloud', description: 'The keys of Alibaba Cloud: cloud storage OSS and Bailian (Model Studio).', summary: 'Cloud storage OSS, Bailian' },
  { id: 'deepseek', tab: 'shared', title: 'DeepSeek', description: 'The DeepSeek key and the models Claude sessions use on DeepSeek.', summary: 'API key, Claude models' },
  { id: 'glm', tab: 'shared', title: 'GLM', description: 'The Zhipu GLM keys (API key and Coding Plan key) and the Claude models on GLM.', summary: 'API key, Coding Plan key' },
  { id: 'translation', tab: 'shared', title: 'Translation', description: 'The service that translates what you type, and voice input.', summary: 'Translation service, voice input' },
  { id: 'security', tab: 'shared', title: 'Security', description: 'Alerts shared by every device. How a device signs in is in its tab, under Account and security.', summary: 'Alerts about new devices' },
  { id: 'claude', tab: 'shared', title: 'Claude', description: 'What T-Agent uses when it starts a Claude session on any device.', summary: 'Defaults for new sessions, shared rules, skills' },
  { id: 'plugins', tab: 'shared', title: 'Plugin market', description: 'Plugins are installed on every device. Open one to see its settings and its state on each device.', summary: 'Installed plugins, the market' },
  { id: 'usage-data', tab: 'shared', title: 'Usage data', description: 'Buttons used, where your time goes and what to remember. Kept on your own machines.', summary: 'Buttons, time, memories' },
  { id: 'info', tab: 'device', title: 'Info', description: 'This device: its name, whether it is a company computer, its working directory and its version.', summary: 'Name, company computer, working directory, version' },
  { id: 'apps', tab: 'device', title: 'Apps', description: 'The T-Agent apps: the Mac app, and the iPhone and Android apps with their pairing code.', summary: 'Mac app, iPhone app, Android app' },
  { id: 'sound-vibration', tab: 'device', title: 'Sound and vibration', description: 'How the page’s keys and reminders feel and sound on this device.', summary: 'Key vibration, reminder sound' },
  { id: 'connection', tab: 'device', title: 'Connection', description: 'Linked devices, how they connect, and what they may read.', summary: 'Device list, linking, file access' },
  { id: 'account-security', tab: 'device', title: 'Account and security', description: 'Who can reach this service, how they sign in, which devices did, and the CLI tokens.', summary: 'Access mode, authenticator, passkeys, tokens' },
];
export const SETTINGS_GROUPS = GROUPS.map(group => group.id);
export const groupInfo = id => GROUPS.find(group => group.id === id) || null;
// The groups a tab draws, in order: the Shared tab the shared ones, a device tab the device ones, and with no tabs or no Shared tab (scope null: this device's tab
// draws every part) the device groups followed by the shared ones.
export const groupsOfScope = scope => (scope === 'shared' || scope === 'device' ? GROUPS.filter(group => group.tab === scope) : [...GROUPS.filter(group => group.tab === 'device'), ...GROUPS.filter(group => group.tab === 'shared')]);

// Old ids: a group of the page before it was sorted by tab (the whole group goes to the group that holds most of it), or a part that has an id of its own now.
const ALIASES = {
  'tasks-files': ['info', ''], 'voice-translate': ['translation', ''], keyboard: ['sound-vibration', ''], devices: ['connection', ''], attention: ['plugins', ''], account: ['account-security', ''],
  engines: ['connection', ''], 'service-links': ['connection', 'link'], 'attention-skill': ['claude', 'agent-skills'],
  // The device tab's "Plugin management" before the Plugin market installed every plugin on every device: its parts are in the plugin pages now.
  'plugin-management': ['plugins', ''],
  'claude-backends': ['deepseek', ''], 'agent-backends': ['deepseek', ''], 'rule-sync': ['claude', 'shared-rules'],
  // The cards of the Android app's skip rules and VPN subscription left the page (they are edited in the app: Settings › Skip ads, Settings › VPN). An old link
  // lands on the Android app part, which says where they are now (AndroidApp.jsx MOVED_TO_APP).
  'skip-rules': ['apps', 'android-app'], vpn: ['apps', 'android-app'],
};

// The parts of the Connection group that sit inside its folded "Advanced" part: opening one of them opens "Advanced" too.
export const ADVANCED_SECTIONS = new Set(['advanced', 'connect', 'remote']);

// { group, section, page } for an id, or null for an unknown one (the page then opens as it would without one: the first group on a computer, the group
// list on a phone). `section` is '' for the top of the group; `page` (only when there is one) is the plugin page of the Plugin market to open: the page of a part
// that lives in one (PARTS), or `plugin:<id>` for a plugin's page itself (the device tab's "Plugins on this device" opens them so).
const PLUGIN_PAGE = /^plugin:([a-z0-9][a-z0-9-]{0,40}|feature:[a-z]+)$/;
const withPage = (group, section, page) => (page ? { group, section, page } : { group, section });
export function settingsTarget(id) {
  if (typeof id !== 'string' || !id) return null;
  if (SETTINGS_GROUPS.includes(id)) return { group: id, section: '' };
  if (Object.hasOwn(ALIASES, id)) return withPage(ALIASES[id][0], ALIASES[id][1], Object.hasOwn(PARTS, ALIASES[id][1]) ? PARTS[ALIASES[id][1]][2] : '');
  // A part of the page (settings-tabs.mjs lists them all), as the Settings search opens it.
  if (Object.hasOwn(PARTS, id)) return withPage(PARTS[id][0], id, PARTS[id][2]);
  const plugin = id.match(PLUGIN_PAGE);
  if (plugin) return { group: 'plugins', section: '', page: plugin[1] };
  return null;
}
