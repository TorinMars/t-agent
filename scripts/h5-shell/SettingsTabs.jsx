import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { deviceOfTab, optionText, tabEntries, tabHint } from './settings-tabs.mjs';
import { checkDevice, chooseTabChecked, useDeviceTargets, useMainShared } from './DeviceTarget.jsx';

// The device switch of the Settings page, at the top of its group list (Settings.jsx): Shared, this device (its engine name, "This device" under it), then each linked device
// in the order of the device list ("Settings of a linked device" in docs/design/linked-device-settings.md). Drawn only while a device is linked (DeviceTarget.jsx); Shared only
// while the settings sync shares with a linked device. A linked device that is too old, or offline and not known, is a disabled tab with the reason
// under its name. The row scrolls sideways when the tabs do not fit, with
// a scroll button at each end that shows while there is more to see; the arrow keys move between the tabs (MUI Tabs). The line under the row says
// what a change in the chosen tab affects. Device names are user content: never translated.
// The narrow layout (a phone) has one select "Settings of" instead of the row, with the same entries, names and states; choosing one does what pressing
// its tab does (`chooseTabChecked`). `state.wide` decides which of the two is drawn, here and nowhere else.
const ScrollStart = () => <Box component="span" sx={{ display: 'inline-flex', transform: 'rotate(180deg)' }}><Icon name="treeChevron" size={16} /></Box>;
const ScrollEnd = () => <Box component="span" sx={{ display: 'inline-flex' }}><Icon name="treeChevron" size={16} /></Box>;

function TabLabel({ entry }) {
  return (
    <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.2, maxWidth: '11rem' }}>
      <Box component="span" className="h5-settings-tab-name" translate={entry.value === 'shared' ? undefined : 'no'} sx={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.label}</Box>
      {entry.note ? <Typography component="span" variant="caption" className="h5-settings-tab-note" data-company={entry.company ? 'true' : undefined} sx={{ lineHeight: 1.2, color: entry.company ? 'warning.main' : 'inherit', opacity: entry.company ? 1 : 0.85, whiteSpace: 'nowrap' }}>{entry.note}</Typography> : null}
    </Box>
  );
}

// The select is the page's own TextField, a native one: a phone shows its own list of the devices.
function DeviceSelect({ tab, entries }) {
  return (
    <Box sx={{ px: 2, pt: 1 }}>
      <TextField
        id="h5-settings-device" select fullWidth size="small" label={t('Settings of')} value={tab} onChange={event => chooseTabChecked(event.target.value)}
        slotProps={{ inputLabel: { shrink: true } }}
      >
        {entries.map(entry => (
          <option key={entry.value} value={entry.value} disabled={entry.disabled} data-tab={entry.value} translate={entry.value === 'shared' ? undefined : 'no'}>{optionText(entry)}</option>
        ))}
      </TextField>
    </Box>
  );
}

export function SettingsTabs({ state }) {
  const { tab, devices, shared } = useDeviceTargets();
  const main = useMainShared();
  const [checking, setChecking] = useState(false);
  if (tab === null) return null;
  const local = (state.sources || []).find(source => source.key === 'local');
  const entries = tabEntries(devices, { localName: (local && local.name) || '', t, shared });
  const hint = tabHint(tab, devices, { t, shared, main: main.line });
  // A linked device that cannot be reached: the line says so in the warning colour, with "Try again".
  const chosen = deviceOfTab(tab, devices);
  const down = chosen && !chosen.online ? chosen : null;
  const retry = () => { setChecking(true); void checkDevice(down.id).finally(() => setChecking(false)); };
  const note = hint ? <Typography id="h5-settings-tab-hint" variant="caption" component="p" color={down || (tab === 'shared' && main.locked) ? 'warning.main' : 'text.secondary'} data-main={tab === 'shared' && main.line ? (main.reason || 'ok') : undefined} role={down || (tab === 'shared' && main.locked) ? 'status' : undefined} sx={{ m: 0, px: 2, pb: 1, pt: 0.5, minWidth: 0, overflowWrap: 'anywhere' }}>{hint}</Typography> : null;
  return (
    <Box id="h5-settings-tabs-row" data-tab={tab} sx={{ minWidth: 0, ...(state.wide ? { borderBottom: 1, borderColor: 'divider' } : {}) }}>
      {state.wide ? <Tabs
        id="h5-settings-tabs" value={tab} onChange={(_, value) => chooseTabChecked(value)} aria-label={t('Settings for')}
        variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
        slots={{ startScrollButtonIcon: ScrollStart, endScrollButtonIcon: ScrollEnd }}
        sx={{ minHeight: 48, '& .MuiTabScrollButton-root': { width: 44, flexShrink: 0, color: 'text.secondary' }, '& .MuiTabScrollButton-root.Mui-disabled': { opacity: 0 } }}
      >
        {entries.map(entry => (
          <Tab
            key={entry.value} value={entry.value} id={`h5-settings-tab-${entry.value}`} data-tab={entry.value} className="h5-settings-tab" disabled={entry.disabled}
            title={entry.title} label={<TabLabel entry={entry} />}
            sx={{ minHeight: 48, minWidth: 72, px: 1.5, py: 0.75, textTransform: 'none', '&.Mui-disabled': { color: 'text.disabled' } }}
          />
        ))}
      </Tabs> : <DeviceSelect tab={tab} entries={entries} />}
      {down ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ flex: '1 1 14rem', minWidth: 0 }}>{note}</Box>
          <Button id="h5-settings-tab-retry" disabled={checking} onClick={retry} sx={{ ml: 1, mr: 1 }}>{t('Try again')}</Button>
        </Box>
      ) : note}
    </Box>
  );
}
