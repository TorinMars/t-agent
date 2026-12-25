import { useContext, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import { api, t } from './common.jsx';
import { localStorageOf } from './local-keys.mjs';
import { Hint } from './Form.jsx';
import { devicePath, normalizeDevices, ownPageText } from './device-target.mjs';
import { LOCAL_TAB, SHARED_TAB, deviceOfTab, partShown, readTab, resolveTab, tabScope, tabsShown, writeTab } from './settings-tabs.mjs';
import { PageScope } from './page-scope.mjs';
import { SELF_LOCKING, isCorePart, sharedState } from './main-engine.mjs';
import { mainState, subscribe as subscribeMain } from './main-engine-store.mjs';

// The tab chosen at the top of the settings sheet (SettingsTabs.jsx: Shared, this device, each linked device), and the one place that decides where the
// per-device parts read and write ("Settings of a linked device" in docs/design/linked-device-settings.md). A per-device part takes `useDeviceTarget()`:
//   { device, remote, name, key, api }   device: null (this device) or { id, name, online, supported }; `api(method, url, body)` is `api` of
//                                        common.jsx with the URL of the chosen device (device-target.mjs devicePath); `key` changes with the choice.
// A part keyed by `key` is drawn again from scratch when the choice changes, and reads that device's values (its group is open, so `opened` > 0).
// Parts that cannot be changed from another device draw `<LocalOnly>` around their controls: in a linked device's tab they show
// "Open K01's own page to change this" instead. The list of devices is read when the sheet opens (GET /api/device-settings/devices; an older server
// answers 404: no linked device). The tabs are drawn once both the device list and the settings sync (`noteLinked`, from ScopeLabel.jsx) have
// answered, while the device list has a linked device or the settings sync shares with one. The settings sync decides only whether there is a Shared
// tab (`shared`): with the sync turned off, or no linked device in it, the tabs are this device and each linked device, and this device's tab draws
// every part. Without tabs `tab` is null, every part is drawn and the target is this device, so the sheet is as before. The choice is this viewer's
// own (localStorage, guarded); it starts on the first tab (Shared, or this device without it) and goes back there when the remembered device is no
// longer linked or cannot be chosen, or the remembered Shared tab is not there now (it stays remembered).
const DEVICES_URL = '/api/device-settings/devices';
const storage = () => localStorageOf('local'); // the registry of browser storage (local-keys.mjs)

const cachedApis = new Map();
function targetOf(device) {
  if (!device) return { device: null, remote: false, name: '', key: 'local', api };
  const key = `remote:${device.id}`;
  if (!cachedApis.has(key)) cachedApis.set(key, (method, url, body) => api(method, devicePath(device, url), body));
  return { device, remote: true, name: device.name, key, api: cachedApis.get(key) };
}

// `loaded`: the device list was read; `linked`: true / false once the settings sync was read (null before), true while it shares with a linked device;
// `shared`: there is a Shared tab; `tab`: null while there are no tabs; `scope`: the scope of the parts the tab holds (settings-tabs.mjs tabScope).
let snapshot = { loaded: false, linked: null, shared: false, devices: [], tab: null, scope: null, target: targetOf(null), checks: 0 };
let chosen = null; // the tab chosen on this page; null: not chosen yet, the remembered one is used
const listeners = new Set();
const emit = next => { snapshot = next; for (const listener of listeners) listener(); };
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };

// The next state for these devices. Keeps the same target object while the chosen device and its state are the same, so that parts keyed by it are
// not drawn again for nothing.
function settle(devices, linked, loaded) {
  let tab = null;
  const { shown, shared } = tabsShown({ loaded, linked, devices });
  if (shown) {
    const wanted = chosen !== null ? chosen : readTab(storage());
    const resolved = resolveTab(wanted, devices, { shared });
    if (resolved.forget) { writeTab(storage(), null); chosen = null; } // the device went away: back to the first tab
    tab = resolved.tab;
  }
  const device = deviceOfTab(tab, devices);
  const current = snapshot.target.device;
  const same = current && device && current.id === device.id && current.name === device.name && current.online === device.online;
  return { loaded, linked, shared, devices, tab, scope: tabScope(tab, { shared }), target: same || (!current && !device) ? snapshot.target : targetOf(device), checks: snapshot.checks };
}

let reading = null;
export function refreshDeviceTargets() {
  if (reading) return reading;
  reading = (async () => {
    let devices = snapshot.devices;
    try { devices = normalizeDevices(await api('GET', DEVICES_URL)); }
    catch (error) { if (error.status === 404) devices = []; }
    emit(settle(devices, snapshot.linked, true));
  })().finally(() => { reading = null; });
  return reading;
}

// "Try again" on the note of a device that cannot be reached (SettingsTabs.jsx): tests the connection, then reads the device list again. `checks` goes up, so
// the group reads its own list of the engines again too (Engines.jsx).
export async function checkDevice(id) {
  try { await api('POST', `/api/remote-servers/${id}/check`, {}); } catch { /* the row keeps the reason */ }
  await refreshDeviceTargets();
  emit({ ...snapshot, checks: snapshot.checks + 1 });
}

// From the settings sync (ScopeLabel.jsx): whether it shares with a linked device, so there is a Shared tab.
export function noteLinked(linked) {
  if (snapshot.linked === linked) return;
  emit(settle(snapshot.devices, linked, snapshot.loaded));
}

// A tab chosen by the person (or by `ui.actions.openSettings(id)` for the part it opens): 'shared', 'local' or a device's id.
export function chooseTab(tab) {
  if (snapshot.tab === null) return;
  chosen = String(tab);
  writeTab(storage(), chosen);
  emit(settle(snapshot.devices, snapshot.linked, snapshot.loaded));
}

// The same, as the person's own switch of tab: while a card has edits that are not saved, "Discard changes?" is asked first (unsaved-cards.mjs).
export function chooseTabChecked(tab) {
  const leave = window.H5UI && window.H5UI.settingsLeave ? window.H5UI.settingsLeave() : true;
  if (leave === true) chooseTab(tab);
  else void leave.then(ok => { if (ok) chooseTab(tab); });
}

export const useDeviceTargets = () => useSyncExternalStore(subscribe, () => snapshot);
export const deviceTargets = () => snapshot; // outside React (EnvironmentCompare.jsx reads the device list when it reads the tools)
const LOCAL_TARGET = targetOf(null);
// Inside a page without the tab row (page-scope.mjs) the target is this device, whichever tab was chosen elsewhere.
export function useDeviceTarget() {
  const kind = useContext(PageScope);
  const target = useSyncExternalStore(subscribe, () => snapshot.target);
  return kind ? LOCAL_TARGET : target;
}
// The chosen tab ('shared', 'local', a device id, or null without tabs), the scope of the parts it holds ('shared', 'device' or null: every part)
// and whether there is a Shared tab.
const tabOf = () => snapshot.tab;
const scopeOfTab = () => snapshot.scope;
const sharedOf = () => snapshot.shared;
export function useSettingsTab() {
  const kind = useContext(PageScope);
  const tab = useSyncExternalStore(subscribe, tabOf);
  const scope = useSyncExternalStore(subscribe, scopeOfTab);
  const shared = useSyncExternalStore(subscribe, sharedOf);
  // A page without the tab row: its kind decides (with no tabs at all, or no Shared tab, every part is drawn as before).
  if (kind && tab !== null) return { tab: kind === 'shared' && shared ? SHARED_TAB : LOCAL_TAB, scope: shared ? kind : null, shared };
  return { tab, scope, shared };
}

// Where shared settings stand (main-engine.mjs sharedState): { locked, reason, line, main }. Drawn again when the page learns something new about the main
// engine (main-engine-store.mjs). Nothing is locked without a Shared tab or on a server that has no main engine.
export function useMainShared() {
  const { shared } = useSettingsTab();
  const known = useSyncExternalStore(subscribeMain, mainState);
  return sharedState({ shared, view: known.view, block: known.block });
}

// The shared settings that live on the main engine, while they cannot be changed (no main engine marked yet, or the main engine is offline, not linked
// or older): the controls are disabled and the values stay in view. `fieldset disabled` disables every native control inside, `inert` the rest (a MUI
// select, a row that is a button). The wrapper is there whether or not it is locked (a core part), so the part inside keeps its state, its unsaved
// edits and its feedback when the lock comes and goes; it has the same flow as a card's (the gap and the spacing of a hint under a field). `part`: an id
// of PARTS, which locks only when it is core configuration (a part that is not core is drawn as it is; no `part`: always a core one). `note`: also say why,
// above the content (a page that is not under the line below the tabs).
const FLOW = { '& > :is(.MuiFormControl-root, .MuiFormControlLabel-root) + .h5-setting-hint': { mt: -0.75 }, '& > .h5-setting-hint + .h5-setting-hint': { mt: -0.5 }, '& > .MuiButton-root': { alignSelf: 'flex-end' } };
export function CoreLock({ part, note = false, children }) {
  const state = useMainShared();
  if (part && !isCorePart(part)) return children;
  const locked = state.locked;
  return (
    <>
      {note && locked ? <Hint id="h5-main-lock-note" sx={{ mb: 1 }}>{t(state.line)}</Hint> : null}
      <Box
        component="fieldset" disabled={locked} inert={locked} className={locked ? 'h5-main-locked' : 'h5-main-lock'} data-reason={locked ? state.reason : undefined}
        sx={{ border: 0, m: 0, p: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1.5, ...FLOW, ...(locked ? { '& .MuiCard-root, & .h5-switch-row': { opacity: 0.72 }, '& *': { cursor: 'default !important' } } : {}) }}
      >
        {children}
      </Box>
    </>
  );
}

// Whether the chosen tab is a linked device that cannot be reached (offline, or its login has expired): the parts that would ask it are then not drawn.
export function useUnreachable() {
  const { device } = useDeviceTarget();
  return Boolean(device && !device.online);
}

// A part of the sheet (an id of settings-tabs.mjs PARTS), drawn only in the tabs that hold it, and always without tabs. A core part of the Shared tab is
// locked while shared settings cannot be changed (CoreLock).
export function InTab({ part, children }) {
  const { scope } = useSettingsTab();
  const unreachable = useUnreachable();
  if (!partShown(part, scope, unreachable)) return null;
  return scope === 'shared' && !SELF_LOCKING.has(part) ? <CoreLock part={part}>{children}</CoreLock> : children;
}

// The same lock around a piece of a part that locks its own controls (SELF_LOCKING): the form of a row, so the row itself still opens.
export function SharedLock({ part, children }) {
  const { scope } = useSettingsTab();
  return scope === 'shared' ? <CoreLock part={part}>{children}</CoreLock> : children;
}

// The note of a part that cannot be changed from another device.
export function OwnPageNote({ id }) {
  const { name } = useDeviceTarget();
  return <Hint id={id}><Box component="span" className="h5-own-page-note">{t(ownPageText(name))}</Box></Hint>;
}
// The controls of this device, or the note while a linked device's tab is chosen.
export function LocalOnly({ id, children }) {
  const { remote } = useDeviceTarget();
  return remote ? <OwnPageNote id={id} /> : children;
}
