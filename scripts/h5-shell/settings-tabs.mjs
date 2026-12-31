// The tabs at the top of the settings sheet ("Settings of a linked device" in docs/design/linked-device-settings.md): Shared, then every device by name (this
// device among them, with "This device" under its name; the one order of devices of device-order.mjs). A tab
// shows only the groups whose changes belong to it: Shared holds the groups of the settings copied to every linked device (and Telegram, one setting with one
// sender), a device tab holds the groups of that device (a linked device's are read and saved through /api/device-settings, DeviceTarget.jsx).
// The Shared tab exists only while the settings sync shares with a linked device (`shared`, DeviceTarget.jsx). Without it (the sync is turned off,
// or no linked device takes part in it) the tabs are this device and each linked device, and this device's tab draws every part: the shared ones
// are then this device's own. Pure functions, no React: which part is in which tab, which group has anything in a tab, the tab a part opened from
// code needs, the tab entries and the remembered choice. `t` translates; `shared` is true unless said otherwise.
import { selectable } from './device-target.mjs';
import { orderDevices } from './device-order.mjs';
import { GROUPS } from './settings-groups.mjs';
import { keep } from './keep.mjs';

const plain = text => text;
export const SHARED_TAB = 'shared';
export const LOCAL_TAB = 'local';
// Kept in this browser, not in the shared page state: the tab is the device whose settings the open form edits, chosen where it is edited, so a save
// here never goes to a machine another device picked (docs/design/shared-page-state.md, "Key audit").
export const TAB_KEY = 't-agent.settings-tab';
const OLD_KEY = 't-agent.settings-device'; // the device chosen in "Settings for" before the tabs (a row id)

// Every part of the sheet: its group (settings-groups.mjs: a group page of the home, or the page of an app, `app:<id>`, or a page that opens from the home) and its scope
// ('shared', 'telegram', 'device', or 'all' for a part drawn the same in every tab) and, for a part drawn in a page that opens from the home (T-Attention, an app, a plugin of the
// Plugin market), the page it is drawn in. The scope says in which tab the part is drawn: the Shared tab draws 'shared', 'telegram' and 'all' parts, a device tab 'device' and
// 'all' parts (a page without the tab row ignores the tab: its parts are all of its kind, settings-groups.mjs `kind`). The ids are the setting ids of GET /api/settings-sync where
// there is one, and the part ids of settings-target.mjs (every one of those is here, so opening a part from code knows its page).
export const PARTS = {
  // ---- General ----
  'agent-config': ['new-sessions', 'shared'], // the model, thinking effort and approval level of a new Claude session (SessionDefaults.jsx)
  'restart-continue': ['new-sessions', 'shared'], // "Continue interrupted sessions after a restart" (RestartContinueSettings.jsx): one choice for every linked engine (settings sync group restart-continue)
  'shared-rules': ['new-sessions', 'shared'], // the Claude rules of every device (SharedRules.jsx)
  'agent-skills-wanted': ['new-sessions', 'shared'], // "Skills on every device": which of T-Agent's skills every engine installs (WantedSkills.jsx)
  'agent-skills': ['new-sessions', 'shared'], // the status of the skills on the engine that serves the page, with its manual Install, next to "Skills on every device"
  translate: ['translation', 'shared'],
  voice: ['translation', 'shared'], // its "Enable voice input" checkbox is this browser's, labelled so, and stays with the part
  // Vibration on key taps (KeyboardSettings.jsx): kept in this browser, so it is drawn as this device's own (its label stays "This device only").
  'key-haptics': ['sound-vibration', 'device'],
  reminders: ['sound-vibration', 'device'],
  // The terminal's mouse handle (MouseHandleSettings.jsx): four choices kept in this browser.
  'mouse-handle': ['sound-vibration', 'device'],
  // T-Attention (a core feature: its settings are in General, in a page that opens from the home, PluginPage.jsx with the id `feature:attention`).
  'attention-start': ['t-attention', 'shared', 'feature:attention'], // "Open at start": the shared page state, one choice on every device
  'attention-guide': ['t-attention', 'shared', 'feature:attention'], // whether the setup guide is shown or closed is one choice for every linked device (settings sync group attention-guide); its steps act on this machine
  'notifier-plugins': ['t-attention', 'shared', 'feature:attention'], // the notifiers of T-Attention, each a row that opens its own page
  'notify-rules': ['t-attention', 'shared', 'feature:attention'], // "When to tell me"
  'attention-calm': ['t-attention', 'shared', 'feature:attention'], // "Staying calm", the same rules
  'attention-summary': ['t-attention', 'shared', 'feature:attention'],
  // ---- Account and engines ----
  // Engines: the shared parts (the main engine and the status of the sync) and the parts of the device of the tab: the device list, linking, file access, sign-in, the device
  // itself and its working directory. The Shared / device tab row is drawn inside this page.
  'main-engine': ['engines', 'shared'], // the engine that holds the core settings (MainEngine.jsx); drawn only while there is a Shared tab, and never locked
  'settings-sync': ['engines', 'shared'], // the status line of the shared settings, with "Sync now"
  'engine-name': ['engines', 'device'], // the device list, where each row renames its own device
  link: ['engines', 'device'],
  'peer-fs': ['engines', 'device'],
  'engine-exec': ['engines', 'device'], // whether the main engine may run commands here, and the recent runs (EngineExec.jsx)
  'sign-in': ['engines', 'device'], // whether this device accepts sign-in hand-overs from its linked devices (SignInHandover.jsx)
  // "Plugins on this device" (DevicePlugins.jsx): the plugins of the market on the device of the tab and their state; a row opens the plugin's page.
  'device-plugins': ['engines', 'device'],
  'device-info': ['engines', 'device'], // the device itself: its name, "Company computer", version, check for updates, Restart (Engines.jsx)
  'task-list-devices': ['engines', 'device'], // "Show in task list" of this device. Its data stays one choice for all linked devices (the label says so), it is drawn in the device's tab
  workdir: ['engines', 'device'],
  'claude-code': ['engines', 'device'], // T-Agent's own copy of Claude Code and the choice of `claude` (ClaudeCodeSettings.jsx)
  'claude-chat-limit': ['engines', 'device'], // how many Claude chat processes this computer keeps (ClaudeChatLimit.jsx)
  // Keys and storage: one page, all shared.
  cos: ['keys-storage', 'shared'], // Tencent Cloud COS: keys, bucket and "Use for image and file upload" (StorageSettings.jsx)
  oss: ['keys-storage', 'shared'], // Alibaba Cloud OSS with the tcli switch (oss-agent-access)
  bailian: ['keys-storage', 'shared'], // the Bailian key and workspace of the Learn voice, and its region (BailianSettings.jsx)
  deepseek: ['keys-storage', 'shared'], // the DeepSeek key and Claude models (AgentBackends.jsx)
  glm: ['keys-storage', 'shared'], // the GLM key, region, Coding Plan key and Claude models (AgentBackends.jsx)
  // Account and security: the alerts are shared, how a device signs in is that device's.
  'access-alerts': ['account-security', 'shared'], // one choice for every linked engine (settings sync group access-alerts)
  'linked-answers': ['account-security', 'shared'], // "Accept answers to requests from linked devices" (LinkedAnswersSettings.jsx): one choice for every linked engine (settings sync group linked-answers)
  access: ['account-security', 'device'],
  authenticator: ['account-security', 'device'],
  passkeys: ['account-security', 'device'], // a passkey belongs to the address (host name) of one server (Passkeys.jsx)
  // Devices and sign-ins (AccessLog.jsx): the access log of this machine's own server, not synced.
  'access-devices': ['account-security', 'device'],
  'cli-tokens': ['account-security', 'device'],
  // Phone and Mac apps (AppsGroup.jsx, "The Apps group" in docs/design/linked-device-settings.md): the Mac app, and the phone apps, which are drawn only while this engine serves
  // them (the main engine, or none is marked); on any other engine the page says which one does.
  'mac-app': ['phone-mac-apps', 'device'], // the T-Agent macOS app on this Mac (MacApp.jsx); drawn on a macOS server only
  'iphone-app': ['phone-mac-apps', 'device'], // pairing the T-Agent iPhone app with this device, or the app's own settings inside the app (IphoneApp.jsx)
  'android-app': ['phone-mac-apps', 'device'], // the T-Agent Android app: its APK from this engine, pairing, or the app's own settings inside the app (AndroidApp.jsx). The
  // rules of skipping ads and the VPN subscription are edited in the app itself now (old links to them: ALIASES of settings-target.mjs)
  // ---- Apps ----
  // The pages of the apps (AppPage.jsx, `app:<registry id>`): each part keeps its id, and a deep link or a search result opens the page and brings the part into view.
  'browser-skill': ['app:browser', 'shared', 'app:browser'], // the browser skill switch: the same choice as its row of "Skills on every device"
  'browser-workflows': ['app:browser', 'shared', 'app:browser'], // the steps an agent session runs again (BrowserWorkflows.jsx)
  'browser-sites': ['app:browser', 'shared', 'app:browser'],
  'browser-app': ['app:browser', 'shared', 'app:browser'], // T-Browser, the app as a second kind of paired browser: pairing state (BrowserAppSettings.jsx); this computer's own
  'browser-app-default': ['app:browser', 'shared', 'app:browser'], // which kind a session uses when both are connected (browser_default_v1, device scope)
  'browser-app-remote': ['app:browser', 'shared', 'app:browser'], // "Other computers": whether linked computers may use this computer's T-Browser (browser_remote_v1); this computer's own
  'browser-app-profile': ['app:browser', 'shared', 'app:browser'], // the app card: its profile folder, which stays on this computer
  // T-Browser of the Android app (BrowserPhoneApp.jsx): the same in every tab; nothing of it is kept on the server.
  'browser-phone': ['app:browser', 'all', 'app:browser'],
  'browser-ext': ['app:browser', 'shared', 'app:browser'], // This device: the browsers paired with the engine that serves the page
  'mail-accounts': ['app:mail', 'shared', 'app:mail'], // the Mail app: the mailboxes, "Open inbox" (MailSettings.jsx); the mailboxes live on the main engine and are shared by every device (they are not a core setting: the mail service forwards them itself)
  'learn-enabled': ['app:learn', 'shared', 'app:learn'], // the switch of English learning (LearnEnabledSettings.jsx), one choice for every linked engine (settings sync group learn-enabled; the same choice as the app's On switch)
  'learn-settings': ['app:learn', 'shared', 'app:learn'], // the line that opens the Learn settings (the learning settings are shared and live in Learn)
  // The Time view and Memories (UsageTime.jsx, UsageMemories.jsx) are the content of the pages of Usage time and Memories until step 9 makes them full apps; one set of data for the
  // linked engines, the same in every tab. Their recording switches are in Advanced (usage-record, usage-time-record).
  'usage-time': ['app:usage-time', 'all', 'app:usage-time'],
  'usage-memories': ['app:memories', 'all', 'app:memories'],
  'usage-digest': ['app:memories', 'all', 'app:memories'], // "Write a weekly digest": one choice for every linked engine
  // The News app (NewsSettings.jsx): the feeds, kept on the main engine and shared by every device.
  'news-feeds': ['app:news', 'all', 'app:news'],
  // The Engine proxy app (EngineProxy.jsx): the switch of the engine the page is open on, drawn the same in every tab; a page of an app has no tab row, so it always addresses this engine.
  'engine-proxy': ['app:engine-proxy', 'all', 'app:engine-proxy'],
  // The Private network app (MeshApp.jsx): the member of the engine the page is open on, drawn the same in every tab (it is device state of this engine).
  mesh: ['app:mesh', 'all', 'app:mesh'],
  // The Shared clipboard app (ClipboardApp.jsx): the switch of every linked engine, set over the service link; one list in every tab.
  clipboard: ['app:clipboard', 'all', 'app:clipboard'],
  // The Editor app (EditorSettings.jsx): auto save and word wrap, one choice for every device and engine.
  editor: ['app:editor', 'shared', 'app:editor'],
  // The Keyboard app (KeyboardApp.jsx): T-Input's page, the same in every tab; nothing of it is kept on the server.
  input: ['app:input', 'all', 'app:input'],
  // Apps and plugins (PluginMarketGroup.jsx, "Apps and plugins" in docs/design/plugin-market.md): one list of the apps and the plugins. The third entry names the page
  // of the plugin a part is drawn in (plugin-catalog.mjs).
  'plugin-market': ['plugins', 'shared'],
  telegram: ['plugins', 'telegram', 'telegram'],
  'widget-language': ['plugins', 'shared', 'widget'],
  'widget-enabled': ['plugins', 'shared', 'widget'], // This device: the desktop window's switch and preferences (on a Mac)
  listeners: ['plugins', 'shared', 'claude'], // This device: the Claude listener's hooks on the engine that serves the page
  // ---- Advanced ----
  // Connection details: the parts of one device (its public address, and its one-way connections); the tab row is drawn inside this page.
  'public-address': ['connection-details', 'device'], // the web address of this device behind a reverse proxy (PublicAddress.jsx)
  advanced: ['connection-details', 'device'],
  connect: ['connection-details', 'device'],
  remote: ['connection-details', 'device'],
  environment: ['environment', 'all'], // a table of every machine (EnvironmentCompare.jsx): the same whichever tab is chosen
  // Usage recording (UsageData.jsx): the switches are one choice for every linked engine (settings sync groups usage-record and usage-time); the data is one set for the linked normal
  // engines, so its cards are the same in every tab. Recording does not stop when an app is off.
  'agent-history': ['agent-changes', 'device'], // what agent sessions changed with tcli on the engine that serves the page (AgentChanges.jsx)
  'usage-record': ['usage-recording', 'shared'],
  'usage-top': ['usage-recording', 'all'],
  'usage-unused': ['usage-recording', 'all'],
  'usage-store': ['usage-recording', 'all'],
  'usage-time-record': ['usage-recording', 'all'], // "Record time", with the clearing and export of the time data (UsageTime.jsx, the part `record`)
  'version-info': ['version-updates', 'device'], // the version of this service and the check for updates (VersionUpdates.jsx)
};

// Whether the page of a group draws the Shared / device tab row (settings-groups.mjs).
export const groupHasTabs = group => GROUPS.some(item => item.id === group && item.tabs);
// The scopes the parts of a group have.
export const groupScopes = group => new Set(Object.values(PARTS).filter(part => part[0] === group).map(part => part[1]));

// Whether the tabs are drawn, and whether one of them is Shared. `loaded`: the device list was read; `linked`: what the settings sync said (true: it
// shares with a linked device, false: it does not, or it is turned off; null: not read yet); `devices`: the linked devices of the device list. The
// tabs wait for both answers, then are drawn while there is a linked device in either; the sync alone decides whether there is a Shared tab.
export function tabsShown({ loaded, linked, devices }) {
  const shared = linked === true;
  const shown = Boolean(loaded) && linked !== null && linked !== undefined && (shared || (Array.isArray(devices) && devices.length > 0));
  return { shown, shared: shown && shared };
}

// The scope of the parts a tab holds: 'shared' for Shared, 'device' for this device and every linked device, null (every part) when there are no
// tabs, and for this device's tab while there is no Shared tab.
export function tabScope(tab, { shared = true } = {}) {
  if (tab === null || tab === undefined || tab === '') return null;
  if (tab === SHARED_TAB) return 'shared';
  return tab === LOCAL_TAB && !shared ? null : 'device';
}
const holds = (scope, partScope) => partScope === 'all' || (scope === 'shared' ? partScope === 'shared' || partScope === 'telegram' : partScope === scope);

// Whether a part is drawn in a tab of that scope. Without tabs (null) every part is drawn, as before the tabs. An unknown part is drawn everywhere.
export function partShown(id, scope, unreachable = false) {
  if (!scope || !Object.hasOwn(PARTS, id)) return true;
  // The tab of a device that cannot be reached: of its parts only the device itself, which this engine knows without asking (the note under the tabs
  // says why the others are not there).
  if (unreachable && PARTS[id][1] === 'device' && id !== 'device-info') return false;
  return holds(scope, PARTS[id][1]);
}
// Whether a tab of that scope draws any part of a group: the Shared tab the shared parts, a device tab the device ones, both the parts of every tab; no tabs (null) every part.
// A group with no part for the tab says so ("These settings belong to each device", Form.jsx) instead of showing an empty page.
export function groupHolds(group, scope) {
  if (!scope) return true;
  return [...groupScopes(group)].some(partScope => holds(scope, partScope));
}

// The tab a target of `ui.actions.openSettings(id)` ({ group, section, page }, settings-target.mjs) needs, from the current tab. Only a group page that has the tab row
// (settings-groups.mjs `tabs`) cares about the tab: a part: the tab that holds it (a per-device part opens on this device's tab, whichever device was shown; a part of every tab
// stays); a whole group: the current tab when it draws something of that group, else Shared when the group has shared parts, else this device. A page that opens from the home
// (a plugin's, an app's, T-Attention's) and a group page without the tab row leave the tab as it is. Without a Shared tab, this device's tab holds what Shared would. No tabs: null.
export function tabForTarget(target, current, { shared = true } = {}) {
  if (current === null || current === undefined) return null;
  if (!target || target.page || !groupHasTabs(target.group)) return current;
  const home = shared ? SHARED_TAB : LOCAL_TAB;
  if (target.section && Object.hasOwn(PARTS, target.section)) {
    const scope = PARTS[target.section][1];
    return scope === 'all' ? current : scope === 'device' ? LOCAL_TAB : home;
  }
  if (groupHolds(target.group, tabScope(current, { shared }))) return current;
  return [...groupScopes(target.group)].some(scope => scope === 'shared' || scope === 'telegram') ? home : LOCAL_TAB;
}

// The tab to show: the remembered one when it still means something, else the first tab (Shared, or this device without a Shared tab). A device that
// is no longer linked is forgotten (`forget`); one that is linked but cannot be chosen now (an older version, or offline and not known) falls back for
// now and is kept, as is a remembered Shared while there is no Shared tab (it comes back with the sync).
export function resolveTab(stored, devices, { shared = true } = {}) {
  const first = shared ? SHARED_TAB : LOCAL_TAB;
  if (stored === LOCAL_TAB) return { tab: LOCAL_TAB, forget: false };
  const id = Number(stored);
  if (stored === null || stored === undefined || stored === SHARED_TAB || !/^\d+$/.test(String(stored)) || !Number.isSafeInteger(id) || id <= 0) return { tab: first, forget: false };
  const device = (devices || []).find(item => item.id === id);
  if (!device) return { tab: first, forget: true };
  return selectable(device) ? { tab: String(id), forget: false } : { tab: first, forget: false };
}

// The device a tab stands for, or null for Shared and this device.
export function deviceOfTab(tab, devices) {
  if (tab === null || tab === SHARED_TAB || tab === LOCAL_TAB) return null;
  const device = (devices || []).find(item => String(item.id) === String(tab));
  return selectable(device) ? device : null;
}

// The words of this device's tab: with a Shared tab it holds what only this device uses; without one it holds every part, all saved on this device.
const localText = shared => (shared ? 'Only this device uses these settings' : 'Changes here are saved on this device');

// The entries of the tab row: { value, label, note, disabled, title, local, company }: Shared, then the devices by name, this one among them (so the
// page of every engine shows the same row). `localName` is this device's engine name ('' on an older server: the tab then says just "This device",
// and is placed by that name). A linked device that cannot be chosen is shown disabled with the reason under its name. A linked
// device marked as a company computer says "Company computer" under its name when nothing else is said there (`company` true: the page draws that
// note in the warning colour, as the pill of the device list). No Shared entry without the sync (`shared` false).
export function tabEntries(devices, { localName = '', t = plain, shared = true } = {}) {
  const entries = [{ value: LOCAL_TAB, label: localName || t('This device'), note: localName ? t('This device') : '', disabled: false, title: t(localText(shared)), local: true }];
  for (const device of devices || []) {
    const offline = device.supported === null || !device.online;
    const company = device.supported !== false && !offline && device.company_computer === true;
    const note = device.supported === false ? t(`Update ${keep(device.name)} first`) : offline ? t('Offline') : company ? t('Company computer') : '';
    const title = device.supported === false ? t(`${keep(device.name)} is too old to be changed from here. Update ${keep(device.name)} first.`)
      : offline ? t(`${keep(device.name)} is offline. Its settings can be read and saved again once it is back online.`)
        : t(`These settings are read and saved on ${keep(device.name)}`);
    entries.push({ value: String(device.id), label: device.name, note, disabled: !selectable(device), title, local: false, company });
  }
  return [
    ...(shared ? [{ value: SHARED_TAB, label: t('Shared'), note: '', disabled: false, title: t('Changes here are copied to every linked device'), local: false }] : []),
    ...orderDevices(entries, entry => ({ name: entry.label, key: entry.value })),
  ];
}

// The words of an entry as an option of the phone's select "Settings of" (SettingsTabs.jsx): the name with its state after it ("Home Mac · this device",
// "K01 · offline", "Old Mac · update Old Mac first").
export const optionText = entry => (entry.note ? `${entry.label} · ${entry.note.charAt(0).toLowerCase()}${entry.note.slice(1)}` : entry.label);

// The line under the tab row: what a change in the chosen tab affects. `main`: the English line of the main engine (main-engine.mjs sharedState), which
// replaces the Shared tab's own line once the page knows how shared settings are changed ('' on a server without a main engine).
export function tabHint(tab, devices, { t = plain, shared = true, main = '' } = {}) {
  if (tab === null) return '';
  if (tab === SHARED_TAB) return shared ? t(main || 'Changes here are copied to every linked device') : '';
  if (tab === LOCAL_TAB) return t(localText(shared));
  const device = deviceOfTab(tab, devices);
  if (!device) return '';
  return device.online ? t(`These settings are read and saved on ${keep(device.name)}`) : t(`${keep(device.name)} is offline. Its settings can be read and saved again once it is back online.`);
}

// Whether a scope label says nothing the tab does not say already: its scope is the tab's, and for a per-device label it names the tab's device (a
// label that stays "This device only" whichever device is shown, `follow` false, still says something in a linked device's tab).
export function labelRedundant({ scope, tabScope: current, follow = true, remote = false }) {
  if (!current || scope !== current) return false;
  return scope !== 'device' || follow || !remote;
}

// The remembered tab of this viewer (localStorage, which may be missing or refuse: every access is guarded). The device chosen in "Settings for"
// before the tabs is read once as that device's tab.
export function readTab(storage) {
  try {
    if (!storage) return null;
    const value = storage.getItem(TAB_KEY);
    if (value !== null) return value;
    const old = storage.getItem(OLD_KEY);
    return old === null ? null : old;
  } catch { return null; }
}
export function writeTab(storage, tab) {
  try {
    if (!storage) return;
    if (tab) storage.setItem(TAB_KEY, String(tab)); else storage.removeItem(TAB_KEY);
    storage.removeItem(OLD_KEY);
  } catch { /* the choice is not remembered */ }
}
