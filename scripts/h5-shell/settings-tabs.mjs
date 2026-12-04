// The tabs at the top of the settings sheet ("Settings of a linked device" in docs/design/linked-device-settings.md): Shared, then every device by name (this
// device among them, with "This device" under its name; the one order of devices of device-order.mjs). A tab
// shows only the parts whose changes belong to it: Shared holds the parts copied to every linked device (and Telegram, one setting with one sender),
// a device tab holds the "This device only" parts of that device (a linked device's are read and saved through /api/device-settings, DeviceTarget.jsx).
// The Shared tab exists only while the settings sync shares with a linked device (`shared`, DeviceTarget.jsx). Without it (the sync is turned off,
// or no linked device takes part in it) the tabs are this device and each linked device, and this device's tab draws every part: the shared ones
// are then this device's own. Pure functions, no React: which part is in which tab, which group has anything in a tab, the tab a part opened from
// code needs, the tab entries and the remembered choice. `t` translates; `shared` is true unless said otherwise.
import { selectable } from './device-target.mjs';
import { orderDevices } from './device-order.mjs';

const plain = text => text;
export const SHARED_TAB = 'shared';
export const LOCAL_TAB = 'local';
// Kept in this browser, not in the shared page state: the tab is the device whose settings the open form edits, chosen where it is edited, so a save
// here never goes to a machine another device picked (docs/design/shared-page-state.md, "Key audit").
export const TAB_KEY = 't-agent.settings-tab';
const OLD_KEY = 't-agent.settings-device'; // the device chosen in "Settings for" before the tabs (a row id)

// Every part of the sheet: its group and its scope ('shared', 'telegram', 'device', or 'all' for a part drawn the same in every tab). The ids are the setting ids of GET /api/settings-sync where
// there is one, and the part ids of settings-target.mjs (every one of those is here, so opening a part from code knows its tab).
export const PARTS = {
  workdir: ['tasks-files', 'device'],
  oss: ['tasks-files', 'shared'], // with the tcli switch (oss-agent-access)
  'agent-skills-wanted': ['tasks-files', 'shared'], // "Skills on every device": which of T-Agent's skills every engine installs (WantedSkills.jsx)
  'agent-skills': ['tasks-files', 'device'], // each device's status of those skills, with its manual Install
  'claude-code': ['tasks-files', 'device'], // T-Agent's own copy of Claude Code and the choice of `claude` (ClaudeCodeSettings.jsx)
  'browser-ext': ['tasks-files', 'device'],
  'browser-workflows': ['tasks-files', 'shared'], // the steps an agent session runs again (BrowserWorkflows.jsx)
  'browser-sites': ['tasks-files', 'shared'],
  'agent-backends': ['tasks-files', 'shared'], // where Claude sessions send their requests: the DeepSeek and GLM keys and models (AgentBackends.jsx)
  'agent-config': ['tasks-files', 'shared'], // the model, thinking effort and approval level of a new Claude session (SessionDefaults.jsx)
  voice: ['voice-translate', 'shared'], // its "Enable voice input" checkbox is this browser's, labelled so, and stays with the part
  translate: ['voice-translate', 'shared'],
  // Vibration on key taps (KeyboardSettings.jsx): kept in this browser, so it is drawn in every device tab as this device's own (its label stays
  // "This device only"), never in Shared.
  'key-haptics': ['keyboard', 'device'],
  'main-engine': ['devices', 'shared'], // the engine that holds the core settings (MainEngine.jsx); drawn only while there is a Shared tab, and never locked
  'settings-sync': ['devices', 'shared'], // the status line of the shared settings, with "Sync now"
  'task-list-devices': ['devices', 'shared'], // "Show in task list"
  'engine-name': ['devices', 'device'], // the device list, where each row renames its own device
  link: ['devices', 'device'],
  'peer-fs': ['devices', 'device'],
  'sign-in': ['devices', 'device'], // whether this device accepts sign-in hand-overs from its linked devices (SignInHandover.jsx)
  'public-address': ['devices', 'device'], // the web address of this device behind a reverse proxy (PublicAddress.jsx)
  'rule-sync': ['devices', 'device'],
  advanced: ['devices', 'device'],
  environment: ['devices', 'all'], // a table of every machine (EnvironmentCompare.jsx): the same whichever tab is chosen
  connect: ['devices', 'device'],
  remote: ['devices', 'device'],
  'attention-guide': ['attention', 'device'],
  reminders: ['attention', 'device'],
  listeners: ['attention', 'device'],
  'plugin-market': ['attention', 'device'], // plugins are installed on this machine
  'learn-enabled': ['attention', 'shared'], // the "English learning" switch (LearnEnabledSettings.jsx), one choice for every linked engine (settings sync group learn-enabled); English learning is listed as a plugin of the market
  'notifier-plugins': ['attention', 'shared'],
  telegram: ['attention', 'telegram'],
  'notify-rules': ['attention', 'shared'],
  'widget-enabled': ['attention', 'device'],
  'widget-language': ['attention', 'shared'],
  'attention-summary': ['attention', 'shared'],
  'attention-skill': ['attention', 'device'], // the line that points to Agent skills
  'cli-tokens': ['attention', 'device'],
  access: ['account', 'device'],
  authenticator: ['account', 'device'],
  passkeys: ['account', 'device'], // a passkey belongs to the address (host name) of one server (Passkeys.jsx)
  // Devices and sign-ins (AccessLog.jsx): the access log of this machine's own server, not synced; the alert switch is one choice for every linked
  // engine (settings sync group access-alerts).
  'access-devices': ['account', 'device'],
  'access-alerts': ['account', 'shared'],
  // Usage data (UsageData.jsx): the switch is one choice for every linked engine (settings sync group usage-record); the data is one set for the
  // linked normal engines, so its cards are the same in every tab.
  'usage-record': ['usage-data', 'shared'],
  'usage-top': ['usage-data', 'all'],
  'usage-unused': ['usage-data', 'all'],
  'usage-store': ['usage-data', 'all'],
  // The Time and Memories tabs (UsageTime.jsx, UsageMemories.jsx): one set of data for the linked engines, the same in every tab; their switches
  // ("Record time", "Write a weekly digest") are one choice for every linked engine, drawn in the same place in every tab with the Shared label.
  'usage-time': ['usage-data', 'all'],
  'usage-time-record': ['usage-data', 'all'],
  'usage-memories': ['usage-data', 'all'],
  'usage-digest': ['usage-data', 'all'],
};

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
export function partShown(id, scope) {
  if (!scope || !Object.hasOwn(PARTS, id)) return true;
  return holds(scope, PARTS[id][1]);
}
// Whether a group has any part in a tab of that scope (a group with nothing there is hidden).
export function groupShown(group, scope) {
  if (!scope) return true;
  return Object.values(PARTS).some(([of, partScope]) => of === group && holds(scope, partScope));
}

// The tab a target of `ui.actions.openSettings(id)` ({ group, section }, settings-target.mjs) needs, from the current tab. A part: the tab that holds
// it (a per-device part opens on this device's tab, whichever device was shown). A whole group: the current tab when it has parts of that group, else
// Shared when the group has shared parts, else this device. Without a Shared tab, this device's tab holds what Shared would. No tabs: null.
export function tabForTarget(target, current, { shared = true } = {}) {
  if (current === null || current === undefined) return null;
  if (!target) return current;
  const home = shared ? SHARED_TAB : LOCAL_TAB;
  if (target.section && Object.hasOwn(PARTS, target.section)) return holds('shared', PARTS[target.section][1]) ? home : LOCAL_TAB;
  if (groupShown(target.group, tabScope(current, { shared }))) return current;
  return groupShown(target.group, 'shared') ? home : LOCAL_TAB;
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
    const note = device.supported === false ? t(`Update ${device.name} first`) : offline ? t('Offline') : company ? t('Company computer') : '';
    const title = device.supported === false ? t(`${device.name} is too old to be changed from here. Update ${device.name} first.`)
      : offline ? t(`${device.name} is offline. Its settings can be read and saved again once it is back online.`)
        : t(`These settings are read and saved on ${device.name}`);
    entries.push({ value: String(device.id), label: device.name, note, disabled: !selectable(device), title, local: false, company });
  }
  return [
    ...(shared ? [{ value: SHARED_TAB, label: t('Shared'), note: '', disabled: false, title: t('Changes here are copied to every linked device'), local: false }] : []),
    ...orderDevices(entries, entry => ({ name: entry.label, key: entry.value })),
  ];
}

// The line under the tab row: what a change in the chosen tab affects. `main`: the English line of the main engine (main-engine.mjs sharedState), which
// replaces the Shared tab's own line once the page knows how shared settings are changed ('' on a server without a main engine).
export function tabHint(tab, devices, { t = plain, shared = true, main = '' } = {}) {
  if (tab === null) return '';
  if (tab === SHARED_TAB) return shared ? t(main || 'Changes here are copied to every linked device') : '';
  if (tab === LOCAL_TAB) return t(localText(shared));
  const device = deviceOfTab(tab, devices);
  if (!device) return '';
  return device.online ? t(`These settings are read and saved on ${device.name}`) : t(`${device.name} is offline. Its settings can be read and saved again once it is back online.`);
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
