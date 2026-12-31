import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Pill, api, t } from './common.jsx';
import { Hint } from './Form.jsx';
import { SettingRow, SettingsPart, SubHead, ThingRow } from './SettingRows.jsx';
import { SETTINGS_LISTS, dense } from './theme.mjs';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { copyText } from './copy-text.mjs';
import { compareVersions, isOwnServer, reopenHandler, reopenState, runningApp } from './mac-app-reopen.mjs';

// "Mac app", a part of Settings → Phone and Mac apps (`#h5-sec-mac-app`; "Server and floating window integration" in
// docs/design/mac-app.md): read only. GET /api/system/app-info, read each time the group opens: whether T-Agent.app is installed on
// this Mac (~/Applications, then /Applications) and its version against the server's, the command that builds and installs it in the
// install folder, and the web addresses of this service (the same list the app's menu bar item shows), each with a Copy button. One status
// line tells what the automatic rebuild after an update did (`autobuild`; "Automatic rebuild after an update" in docs/design/mac-app.md).
// Drawn only when the server runs on macOS (`app` is not null), in this device's tab, and not on an older server (404).
// Rows (SettingRows.jsx; "Settings rows" in docs/design/settings-rows.md): the app is a thing with its state as a chip, then a row for the path, the
// build command and each web address, each with its Copy text button.

// The server's English labels ("Local network (en0)" keeps the interface name).
export function addressLabel(label) {
  const lan = /^Local network \((.{1,40})\)$/.exec(String(label || ''));
  if (lan) return `${t('Local network')} (${lan[1]})`;
  const known = {
    'This computer': t('This computer'),
    'Remote (frp)': t('Remote (frp)'),
    'Remote (SSH tunnel)': t('Remote (SSH tunnel)'),
    'Remote (public page address)': t('Remote (public page address)'),
  };
  return known[label] || String(label || '');
}

export { compareVersions };

// A folder as one shell word: as it is when it has only safe characters, else in single quotes.
const shellWord = value => (/^[A-Za-z0-9_./~+-]+$/.test(value) ? value : `'${String(value).replace(/'/g, "'\\''")}'`);
export const buildCommand = installDir => `${installDir ? `cd ${shellWord(installDir)} && ` : ''}npm run build:mac-app -- --install`;

// One row: a label and a value that can be copied (monospace, selected whole on a press), with a Copy button.
function CopyRow({ id, label, value }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [value]);
  return (
    <SettingRow
      className="h5-mac-app-line" title={label} titleClassName="h5-mac-app-label"
      desc={<Box component="code" id={id} translate="no" sx={{ display: 'block', fontFamily: 'monospace', color: 'text.primary', userSelect: 'all', overflowWrap: 'anywhere' }}>{value}</Box>}
      control={<Button id={`${id}-copy`} onClick={async () => setCopied(await copyText(value))} sx={smallButton}>{copied ? t('Copied') : t('Copy')}</Button>}
    />
  );
}

const smallButton = { whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) };
const CHIP = { flexShrink: 0, height: SETTINGS_LISTS.chip.height, fontSize: SETTINGS_LISTS.chip.fontSize };

// Whether the installed app needs no rebuild: the server's version, or built from the same shell code (`shell_current`: the web page inside it
// is always the server's, so an app whose Swift code did not change since is current).
const appCurrent = (app, serverVersion) => Boolean(app.installed && (app.matches_server || app.shell_current === true || compareVersions(app.version, serverVersion) === 0));

// The state of the installed app as [chip tone, text].
function appState(app, serverVersion) {
  if (!app.installed) return ['default', t('Not installed')];
  const order = compareVersions(app.version, serverVersion);
  if (appCurrent(app, serverVersion)) return ['success', t('Up to date')];
  if (order === -1) return ['warning', t('Older than the server: rebuild it')];
  return ['warning', app.version ? t('Not the server’s version: rebuild it') : t('Version unknown: rebuild it')];
}

// The line of the automatic rebuild as [palette path, text], or null (idle, skipped, nothing known). `needed`: in the Mac app on this Mac, whether
// the running app is not the installed one (the rule of the notice, mac-app-reopen.mjs), so the card never disagrees with it; null elsewhere, where
// the server's `restart_needed` (the app ran when it was rebuilt) is all that is known.
export function autobuildLine(autobuild, needed = null, installedVersion = '') {
  if (needed) return ['success.main', t(`Updated to ${installedVersion}. Quit and reopen the app to use it.`)];
  if (!autobuild || typeof autobuild !== 'object') return null;
  const version = typeof autobuild.version === 'string' && autobuild.version ? autobuild.version : '';
  if (autobuild.state === 'waiting' || autobuild.state === 'building') return ['text.secondary', t('Rebuilding the app for this version…')];
  if (autobuild.state === 'updated') {
    return ['success.main', (needed === null ? autobuild.restart_needed : needed) ? t(`Updated to ${version}. Quit and reopen the app to use it.`) : t(`Updated to ${version}.`)];
  }
  if (autobuild.state === 'failed') return ['error.main', t(`Could not rebuild the app: ${autobuild.reason || t('Unknown')}`)];
  return null;
}

// The input method's line (`input_autobuild`; "Updating" in docs/design/input.md), or null.
export function inputAutobuildLine(state) {
  if (!state || typeof state !== 'object') return null;
  if (state.state === 'waiting' || state.state === 'building') return ['text.secondary', t('The input method is being updated for this version…')];
  if (state.state === 'failed') return ['error.main', t(`Could not update the input method: ${state.reason || t('Unknown')}`)];
  if (state.state !== 'updated') return null;
  if (!state.restart_needed) return ['success.main', t(`Updated to ${state.version || ''}.`)];
  return ['success.main', state.self_restart === false
    ? t('Updated. The new version loads after you switch to another input method.')
    : t('Updated. The new version loads when T-Input is not in use, or choose “Restart to use the new version” in its input menu.')];
}

export function MacAppSection({ opened }) {
  const { remote } = useDeviceTarget();
  const [info, setInfo] = useState(null);
  useEffect(() => {
    if (remote) return undefined;
    let alive = true;
    api('GET', '/api/system/app-info').then(answer => {
      if (!alive) return;
      setInfo(answer && typeof answer === 'object' ? answer : null);
      if (window.H5UI?.actions.macApp) window.H5UI.actions.macApp.apply(answer); // the notice hears what the card reads
    }).catch(() => { if (alive) setInfo(null); });
    return () => { alive = false; };
  }, [opened, remote]);
  if (remote || !info || !info.app) return null;
  const { app } = info;
  const server = info.server || {};
  const [tone, state] = appState(app, server.version);
  const inApp = Boolean(runningApp(navigator.userAgent)) && isOwnServer(window.location.hostname);
  const needed = inApp ? reopenState({ userAgent: navigator.userAgent, hostname: window.location.hostname, info }).needed : null;
  const handler = needed ? reopenHandler(window) : null;
  const rebuildLine = app.installed ? autobuildLine(info.autobuild, needed, app.version || server.version) : null;
  const inputLine = inputAutobuildLine(info.input_autobuild);
  const addresses = Array.isArray(info.addresses) ? info.addresses.filter(entry => entry && typeof entry.url === 'string') : [];
  return (
    <SettingsPart
      sec="mac-app" title="Mac app"
      hint={(
        <>
          <Hint>{t('T-Agent.app shows this page in a window of its own and adds a menu bar item. It uses this same service: browsers and phones keep working as before.')}</Hint>
          {addresses.length ? <Hint>{t('The addresses of this service. The app, browsers and phones all use them.')}</Hint> : null}
        </>
      )}
    >
      <ThingRow
        className="h5-mac-app-status" id="h5-mac-app-status" name="T-Agent.app" nameProps={{ translate: 'no' }}
        chips={<Pill id="h5-mac-app-state" tone={tone} label={state} sx={{ ...CHIP, height: 'auto', minHeight: CHIP.height, whiteSpace: 'normal' }} />}
        desc={app.installed ? `${t('App')} ${app.version ? `v${app.version}` : t('Unknown')} · ${t('Server')} ${server.version ? `v${server.version}` : t('Unknown')}` : null}
        descProps={{ id: 'h5-mac-app-version' }}
        note={rebuildLine ? (
          <Box id="h5-mac-app-autobuild" data-state={info.autobuild?.state || 'idle'} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
            <Typography id="h5-mac-app-autobuild-text" component="span" variant="body2" color={rebuildLine[0]} sx={{ flex: '0 1 auto', minWidth: 0, overflowWrap: 'anywhere', ...dense({ typography: 'caption' }) }}>{rebuildLine[1]}</Typography>
            {handler ? <Button id="h5-mac-app-reopen" onClick={() => handler.postMessage('reopen')} sx={smallButton}>{t('Reopen')}</Button> : null}
          </Box>
        ) : null}
      />
      {inputLine ? (
        <SettingRow
          title={<span translate="no">T-Input</span>} titleClassName="h5-mac-input-name"
          desc={<Box component="span" id="h5-mac-input-autobuild" data-state={info.input_autobuild.state} sx={{ color: inputLine[0] }}>{inputLine[1]}</Box>}
        />
      ) : null}
      {app.installed && app.path ? (
        <SettingRow title={t('Installed at')} desc={<span id="h5-mac-app-path" translate="no">{app.path}</span>} />
      ) : null}
      <CopyRow id="h5-mac-app-command" label={app.installed && !appCurrent(app, server.version) ? t('Rebuild and install it in a terminal on this Mac:') : t('Build and install it in a terminal on this Mac:')} value={buildCommand(server.install_dir)} />
      {addresses.length ? (
        <>
          <SubHead id="h5-mac-app-addresses-title">{t('Web addresses')}</SubHead>
          <Box id="h5-mac-app-addresses" role="group" aria-labelledby="h5-mac-app-addresses-title">
            {addresses.map((entry, index) => (
              <CopyRow key={entry.url} id={`h5-mac-app-address-${index}`} label={addressLabel(entry.label)} value={entry.url} />
            ))}
          </Box>
        </>
      ) : null}
    </SettingsPart>
  );
}
