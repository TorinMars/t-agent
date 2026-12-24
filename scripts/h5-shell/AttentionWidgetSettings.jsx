import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, t, keep } from './common.jsx';
import { Feedback, Hint, SubHeading, SwitchRow, failure, useFeedback } from './Form.jsx';
import TextField from './TextField.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { CoreLock, useDeviceTarget } from './DeviceTarget.jsx';

// The "Desktop window (macOS)" plugin of the Plugin market (its page, PluginPage.jsx): the switch of the native floating window (services/attention-widget.js), the
// language it shows, the window's preferences (global shortcuts, fading when idle, the working agents section) and a status line. GET / PUT
// /api/attention/widget/settings { enabled, language, hotkeys, dim_when_idle, show_activity, line_pass_through, platform_supported, swiftc, running, building, last_error, line_pass_blocked?, clip_bubble, clip_history, clip_active, clip_paste? }. Read each time the group opens (`opened` goes up), saved at once without Save. An older server answers 404: nothing is drawn.
// See "T-Attention desktop window (macOS)" in docs/design/attention-desktop-window.md.
const SETTINGS_URL = '/api/attention/widget/settings';
const LANGUAGES = [['auto', 'Same as this page'], ['en', 'English'], ['zh', 'Chinese']];
const POLL_MS = 3000; // while a build runs, the status is read again
// The window's preferences (per device, like the switch). A server that does not answer them (an older linked device) shows none.
const PREFS = [
  ['hotkeys', 'Global shortcuts (Ctrl+Option+T panel, Ctrl+Option+N new task)'],
  ['dim_when_idle', 'Fade when idle'],
  ['show_activity', 'Show working agents'],
  ['line_pass_through', 'Clicks pass through the line'],
  ['clip_bubble', 'Show copies at the edge line'],
  ['clip_history', 'Clipboard history with Shift+Command+V'],
];

// What the history panel of the shared clipboard needs ("The history panel on the Mac" in docs/design/shared-clipboard.md).
export function clipHistoryHint(setting) {
  if (!setting.running) return 'Needs the desktop window to be running';
  if (!setting.clip_active) return 'Needs the Shared clipboard app, with this computer sharing its clipboard';
  return 'Opens the history at the pointer';
}

// What the bubble of the shared clipboard at the line needs, or whether a click on it types into the focused field ("The bubble at the Mac's edge line"
// in docs/design/shared-clipboard.md).
export function clipBubbleHint(setting) {
  if (!setting.running) return 'Needs the desktop window to be running';
  if (!setting.clip_active) return 'Needs the Shared clipboard app, with this computer sharing its clipboard';
  if (setting.clip_paste === null) return 'A click on the bubble copies again, or types into the focused field';
  return setting.clip_paste ? 'Types into the focused field: allowed' : 'Types into the focused field: needs the Accessibility permission';
}

// The status line: what is true now, in the order a person needs it.
export function widgetStatus(setting) {
  if (!setting.platform_supported) return { text: 'Not supported on this system', error: false };
  if (!setting.swiftc) return { text: 'Xcode command line tools needed: xcode-select --install', error: true };
  if (!setting.enabled) return { text: 'Off', error: false };
  if (setting.running) return { text: 'Running', error: false };
  if (setting.building) return { text: 'Building the window…', error: false };
  if (setting.last_error) return { text: setting.last_error, error: true };
  return { text: 'Not running. Turn the switch off and on to start it again.', error: false };
}

// The window of the device whose tab is chosen (DeviceTarget.jsx): its switch and status are read and saved there. The language is one setting for all
// linked devices and is always saved here (settings sync copies it); a linked device takes only the switch (routes/device-settings.js). The part is split
// (`side`): the switch, its preferences and the status in the "This device" section of the Desktop window's page in the Plugin market ('device'), the language
// in the Settings section of the same page ('shared') (PluginPage.jsx). `bare`: without its own heading (the page names it).
export function WidgetSettings(props) {
  const device = useDeviceTarget();
  return <WidgetPart key={device.key} {...props} call={device.api} remote={device.remote} name={device.name} />;
}
function WidgetPart({ opened, call, remote, name, side, bare = false }) {
  const [setting, setSetting] = useState(null); // null until read; { missing: true } on an older server
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('widget-language');
  const timer = useRef(null);
  const show = data => setSetting({ enabled: data.enabled !== false, language: data.language || 'auto', platform_supported: Boolean(data.platform_supported), swiftc: Boolean(data.swiftc), running: Boolean(data.running), building: Boolean(data.building), last_error: data.last_error || null, line_pass_blocked: Boolean(data.line_pass_blocked), clip_active: Boolean(data.clip_active), clip_paste: typeof data.clip_paste === 'boolean' ? data.clip_paste : null, ...Object.fromEntries(PREFS.map(([name]) => [name, typeof data[name] === 'boolean' ? data[name] : null])) });
  const load = async () => {
    try { show(await call('GET', SETTINGS_URL)); }
    catch (error) {
      if (error.status === 404) { setSetting({ missing: true }); return; }
      say(failure(error), true);
    }
  };
  useEffect(() => { if (opened) { say(''); void load(); } }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened
  // While the window is being built, the status is read again until the build ends.
  useEffect(() => {
    clearTimeout(timer.current);
    if (setting && setting.building) timer.current = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer.current);
  }, [setting]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const save = async patch => {
    setBusy(true);
    setSetting(current => ({ ...current, ...patch }));
    try {
      if (remote && patch.language !== undefined) {
        // Saved on this device and copied by the sync; the switch and the status shown stay the chosen device's.
        const saved = await api('PUT', SETTINGS_URL, { language: patch.language });
        setSetting(current => ({ ...current, language: (saved && saved.language) || patch.language }));
      } else show(await call('PUT', SETTINGS_URL, patch));
      say('Saved');
      if (patch.language !== undefined) void track();
    }
    catch (error) { say(failure(error), true); await load(); }
    finally { setBusy(false); }
  };
  // The window on this Mac asks for the permission and opens System Settings.
  const openAccessibility = async () => { try { await call('POST', `${SETTINGS_URL}/accessibility`); say(''); } catch (error) { say(failure(error), true); } };
  const suffix = side === 'shared' ? '-shared' : ''; // the part is drawn twice in the page (both tabs are mounted), so the ids of the shared half differ
  if (!setting || setting.missing) return <span id={`h5-attention-widget${suffix}`} hidden />;
  const label = t('Desktop window (macOS)');
  const status = widgetStatus(setting);
  const usable = setting.platform_supported;
  const switchShown = side === 'device';
  const languageShown = side === 'shared';
  return (
    <Box id={`h5-attention-widget${suffix}`} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {bare ? null : <SubHeading id={`h5-attention-widget-title${suffix}`}>{label}</SubHeading>}
      {switchShown ? (
        <>
          {/* The switch is this Mac's own; the language of the window is one setting for all linked devices. */}
          <Box sx={{ display: 'flex', flexDirection: 'column' }}>
            <SwitchRow
              inputId="h5-attention-widget-enabled" label={t('Show the desktop window')} inputLabel={label} checked={setting.enabled} disabled={busy || !usable} onChange={on => void save({ enabled: on })}
              secondary={remote ? t(`A small window that stays above other windows on ${keep(name)} and shows the tasks that need you, from that machine and its connected devices.`) : t('A small window that stays above other windows on this Mac and shows the tasks that need you, from this machine and the connected devices.')}
              aside={<ScopeLabel id="widget-enabled" subject="On or off" />}
            />
            {PREFS.filter(([key]) => setting[key] !== null).map(([key, text]) => (
              <SwitchRow key={key} inputId={`h5-attention-widget-${key.replace(/_/g, '-')}`} label={t(text)} secondary={key === 'clip_bubble' ? t(clipBubbleHint(setting)) : key === 'clip_history' ? t(clipHistoryHint(setting)) : null} checked={setting[key]} disabled={busy || !usable} onChange={on => void save({ [key]: on })} />
            ))}
          </Box>
          {/* Only on this Mac's own page: System Settings opens on the Mac itself. */}
          {!remote && setting.running && setting.clip_bubble && setting.clip_active && setting.clip_paste === false ? (
            <Button id="h5-attention-widget-accessibility" sx={{ alignSelf: 'flex-start' }} onClick={() => void openAccessibility()}>{t('Open System Settings')}</Button>
          ) : null}
          {setting.line_pass_blocked && setting.line_pass_through ? (
            <Typography id="h5-attention-widget-line-blocked" variant="body2" color="error">{t('Clicks cannot pass through on this Mac: the pointer cannot be watched')}</Typography>
          ) : null}
          <Hint id="h5-attention-widget-login">{t('The window opens with T-Agent. To start T-Agent when you log in, run pm2 startup and pm2 save.')}</Hint>
        </>
      ) : null}
      {languageShown ? (
        <CoreLock part="widget-language">
          <TextField
            id="h5-attention-widget-language" select label={t('Window language')} size="small" fullWidth value={setting.language} disabled={busy || !usable}
            onChange={event => void save({ language: event.target.value })} slotProps={{ select: { native: true } }}
          >
            {LANGUAGES.map(([value, text]) => <option key={value} value={value}>{t(text)}</option>)}
          </TextField>
          <ScopeLabel id="widget-language" scope="shared" subject="Window language" sx={{ alignSelf: 'flex-start' }} />
        </CoreLock>
      ) : null}
      {switchShown ? (
        <Typography id="h5-attention-widget-status" variant="body2" color={status.error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
          {`${t('Status')}: ${t(status.text)}`}
        </Typography>
      ) : null}
      <Feedback id={`h5-attention-widget-feedback${suffix}`} feedback={feedback} />
      <SyncNote id={`h5-attention-widget-sync${suffix}`} note={synced} />
    </Box>
  );
}
