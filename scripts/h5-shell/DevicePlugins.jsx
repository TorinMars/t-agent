import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { Pill, errorText, t, keep } from './common.jsx';
import { Hint } from './Form.jsx';
import { NoteRow, SettingsPart, ThingRow } from './SettingRows.jsx';
import { SETTINGS_LISTS } from './theme.mjs';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { deviceSummary } from './plugin-catalog.mjs';

// "Plugins on this device" (`#h5-sec-device-plugins`), a part of rows in a device's tab of Settings, Engines ("The device tab" in docs/design/plugin-market.md): the
// plugins of the market on the device of the tab: a row per plugin with its version and state (the counts under the surface), that opens its page in Settings › Shared › Plugin
// market (`ui.actions.openSettings('plugin:<name>')`). Plugins are installed on every device from the Plugin market; this part only reports.
// GET /api/plugin-market/status of the device of the tab (DeviceTarget.jsx; an older engine answers 404 and the part says it needs an update).
export function DevicePluginsSection({ ui, opened }) {
  const device = useDeviceTarget();
  return <DevicePluginsPart key={device.key} ui={ui} opened={opened} call={device.api} name={device.name} />;
}

const CHIP = { flexShrink: 0, height: SETTINGS_LISTS.chip.height, fontSize: SETTINGS_LISTS.chip.fontSize };

function DevicePluginsPart({ ui, opened, call, name }) {
  const [status, setStatus] = useState(undefined); // undefined: not read; null: an older engine
  const [error, setError] = useState('');
  useEffect(() => {
    if (!opened) return;
    call('GET', '/api/plugin-market/status').then(data => { setStatus(data); setError(''); }, failure => {
      if (failure && failure.status === 404) setStatus(null); else setError(`${t('Failed')}: ${errorText(failure)}`);
    });
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group opens
  const summary = status ? deviceSummary(status, { t }) : null;
  const rows = summary ? summary.rows : [];
  const openPage = id => ui.actions.openSettings(`plugin:${id}`);
  return (
    <SettingsPart
      sec="device-plugins" title="Plugins on this device" aside={<ScopeLabel />}
      hint={rows.length ? <Hint id="h5-device-plugins-line">{summary.line}</Hint> : null}
    >
      {error ? <NoteRow><Hint>{error}</Hint></NoteRow> : null}
      {status === undefined && !error ? <NoteRow><Hint>{t('Loading…')}</Hint></NoteRow> : null}
      {status === null ? <NoteRow><Hint id="h5-device-plugins-old">{name ? t(`${keep(name)} needs an update to install plugins from here`) : t('This device needs an update to install plugins from here')}</Hint></NoteRow> : null}
      {summary && !rows.length ? <NoteRow><Hint id="h5-device-plugins-line">{summary.line}</Hint></NoteRow> : null}
      {rows.length ? (
        <Box id="h5-device-plugins">
          {rows.map(row => (
            <ThingRow
              key={row.name} className="h5-device-plugin" data-name={row.name} data-state={row.state} onPress={() => openPage(row.name)}
              name={<span translate="no">{row.name}</span>} desc={row.message || row.version || null}
              descProps={{ color: row.state === 'failed' ? 'error' : 'text.secondary', translate: row.message ? undefined : 'no' }}
              chips={<Pill label={row.label} tone={row.tone} sx={CHIP} />}
            />
          ))}
        </Box>
      ) : null}
    </SettingsPart>
  );
}
