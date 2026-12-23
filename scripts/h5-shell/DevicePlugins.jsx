import { useEffect, useState } from 'react';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import { Pill, errorText, t, keep } from './common.jsx';
import { Hint, Section } from './Form.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { deviceSummary } from './plugin-catalog.mjs';

// "Plugins on this device" (`#h5-sec-device-plugins`), a part of the Info group of a device tab ("The device tab" in docs/design/plugin-market.md): the
// plugins of the market on the device of the tab and their state, in one line, and a row per plugin that opens its page in Settings › Shared › Plugin
// market (`ui.actions.openSettings('plugin:<name>')`). Plugins are installed on every device from the Plugin market; this part only reports.
// GET /api/plugin-market/status of the device of the tab (DeviceTarget.jsx; an older engine answers 404 and the part says it needs an update).
export function DevicePluginsSection({ ui, opened }) {
  const device = useDeviceTarget();
  return <DevicePluginsPart key={device.key} ui={ui} opened={opened} call={device.api} name={device.name} />;
}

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
  const openPage = id => ui.actions.openSettings(`plugin:${id}`);
  return (
    <Section id="device-plugins" title="Plugins on this device" aside={<ScopeLabel />}>
      {error ? <Hint>{error}</Hint> : null}
      {status === undefined && !error ? <Hint>{t('Loading…')}</Hint> : null}
      {status === null ? <Hint id="h5-device-plugins-old">{name ? t(`${keep(name)} needs an update to install plugins from here`) : t('This device needs an update to install plugins from here')}</Hint> : null}
      {summary ? <Hint id="h5-device-plugins-line">{summary.line}</Hint> : null}
      {summary && summary.rows.length ? (
        <List disablePadding id="h5-device-plugins" sx={{ mx: -2 }}>
          {summary.rows.map(row => (
            <ListItemButton key={row.name} className="h5-device-plugin" data-name={row.name} data-state={row.state} onClick={() => openPage(row.name)} sx={{ minHeight: 56, px: 2, gap: 1 }}>
              <ListItemText
                primary={<span translate="no">{row.name}</span>} secondary={row.message || row.version || null}
                slotProps={{ primary: { variant: 'body1' }, secondary: { variant: 'body2', color: row.state === 'failed' ? 'error' : 'text.secondary', translate: row.message ? undefined : 'no', sx: { overflowWrap: 'anywhere' } } }}
              />
              <Pill label={row.label} tone={row.tone} />
            </ListItemButton>
          ))}
        </List>
      ) : null}
    </Section>
  );
}
