// The pages of the Settings home ("The Settings home" in docs/design/apps-and-navigation.md): four sections (General, Account and engines, Apps, Advanced), each a list of
// rows. A row is a group page of the Settings page (`type: 'group'`, drawn by a `Group` of Settings.jsx) or a page that opens over it (`type: 'page'`: T-Attention's page,
// Manage apps, an app's page). Pure data, no React and no imports of screens, so settings-tabs.mjs (the parts) and settings-target.mjs (the ids) both read it.
// English; the page translates the words (public/js/i18n-zh-ui.js).
//
// Fields: `id` (the group id: `h5-set-<id>` is the page's DOM id, `h5-settings-group-<id>` its row), `section` (a SECTIONS id), `type`, `page` (the plugin page a `page` row
// opens: plugin-catalog.mjs), `tabs` (whether the Shared / device tab row is drawn inside the page: only for the groups that have per-device parts, "Settings of a linked device"
// in docs/design/linked-device-settings.md), `kind` (for a page without the tab row: 'shared' when it holds the settings every linked device shares, 'device' when it holds the
// ones of this device or this browser), `title`, `description` (the line under the title of the page) and `summary` (the second line of the row).

export const SECTIONS = Object.freeze([
  { id: 'general', title: 'General' },
  { id: 'account', title: 'Account and engines' },
  { id: 'apps', title: 'Apps' },
  { id: 'advanced', title: 'Advanced' },
]);

export const GROUPS = Object.freeze([
  // ---- General ----
  { id: 'new-sessions', section: 'general', type: 'group', tabs: false, kind: 'shared', title: 'New sessions', description: 'What T-Agent uses when it starts a Claude session on any device.', summary: 'Defaults, shared rules, skills' },
  { id: 'translation', section: 'general', type: 'group', tabs: false, kind: 'shared', title: 'Translation and voice input', description: 'The service that translates what you type, and voice input.', summary: 'Translation service, voice input' },
  { id: 'sound-vibration', section: 'general', type: 'group', tabs: false, kind: 'device', title: 'Touch, sound and vibration', description: 'How the page’s keys and reminders feel and sound, and how the mouse handle behaves, on this device.', summary: 'Key vibration, reminder sound, mouse handle' },
  { id: 't-attention', section: 'general', type: 'page', page: 'feature:attention', tabs: false, kind: 'shared', title: 'T-Attention', description: 'The list of tasks that need you: the setup guide, the notifiers that tell you, their rules and the AI summary.', summary: 'Notifiers, message rules, AI summary, setup guide' },
  // ---- Account and engines ----
  { id: 'engines', section: 'account', type: 'group', tabs: true, kind: null, title: 'Engines', description: 'Your devices, how they are linked and what they may read. The main engine holds the shared settings.', summary: 'Devices, linking, main engine, file access' },
  { id: 'keys-storage', section: 'account', type: 'group', tabs: false, kind: 'shared', title: 'Keys and storage', description: 'The keys of cloud storage and of the model providers that Claude sessions can use.', summary: 'Tencent COS, Alibaba OSS and Bailian, DeepSeek, GLM' },
  { id: 'account-security', section: 'account', type: 'group', tabs: true, kind: null, title: 'Account and security', description: 'Who can reach this service, how they sign in, which devices did, the CLI tokens and the alerts about new devices.', summary: 'Access mode, authenticator, passkeys, tokens, alerts' },
  { id: 'phone-mac-apps', section: 'account', type: 'group', tabs: false, kind: 'device', title: 'Phone and Mac apps', description: 'The T-Agent apps: the Mac app, and the iPhone and Android apps with their pairing code.', summary: 'Mac app, iPhone app, Android app' },
  // ---- Apps (the rows of the apps themselves are built from the registry, Settings.jsx) ----
  { id: 'manage-apps', section: 'apps', type: 'page', page: 'apps', tabs: false, kind: 'shared', title: 'Manage apps', description: 'Turn Mind maps, Learn and the other apps on or off, on every device.', summary: 'Turn Mind maps, Learn and the other apps on or off, on every device.' },
  { id: 'plugins', section: 'apps', type: 'group', tabs: true, kind: null, title: 'Plugins and market', description: 'Plugins without a screen: listeners, notifiers and the VS Code extension. They are installed on every device.', summary: 'Listeners, notifiers, the VS Code extension' },
  // ---- Advanced ----
  { id: 'connection-details', section: 'advanced', type: 'group', tabs: true, kind: null, title: 'Connection details', description: 'The public address, remote access and one-way connections of a device.', summary: 'Public address, remote access, tunnels' },
  { id: 'environment', section: 'advanced', type: 'group', tabs: false, kind: 'device', title: 'Environment', description: 'The tools of every machine side by side.', summary: 'Tools and versions of every machine' },
  { id: 'usage-recording', section: 'advanced', type: 'group', tabs: false, kind: 'shared', title: 'Usage recording', description: 'Button use and time. The switches stay here, and recording does not stop when an app is off.', summary: 'Button use, time recording' },
  { id: 'agent-changes', section: 'advanced', type: 'group', tabs: false, kind: 'device', title: 'Changes by agent sessions', description: 'What agent sessions changed with tcli, with Undo.', summary: 'Settings changed with tcli, Undo' },
  { id: 'version-updates', section: 'advanced', type: 'group', tabs: false, kind: 'device', title: 'Version and updates', description: 'The version of this service and a check for a newer one.', summary: 'Version, check for updates' },
]);

export const SETTINGS_GROUPS = GROUPS.map(group => group.id);
// The pages that are groups of the Settings page (drawn by a `Group`), in the order of the home.
export const GROUP_PAGES = GROUPS.filter(group => group.type === 'group');

// The page of an app (the id `app:<registry id>`) is a page row of its own: the registry gives its title and its line. `entry`: a registry entry.
export const appGroupId = id => `app:${id}`;
export const isAppGroup = id => typeof id === 'string' && /^app:[a-z][a-z0-9-]*$/.test(id);
export function appGroupInfo(entry) {
  return { id: appGroupId(entry.id), section: 'apps', type: 'page', page: appGroupId(entry.id), tabs: false, kind: 'shared', title: entry.title, description: entry.summary, summary: entry.summary, app: entry.id };
}
