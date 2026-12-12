import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { Pill, api, errorText, t } from './common.jsx';
import { Feedback, Hint, INPUT_INSIDE, SettingsCard, useFeedback } from './Form.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { CoreLock, deviceTargets, useDeviceTargets } from './DeviceTarget.jsx';
import { devicePath } from './device-target.mjs';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { appsOfList, olderEngines } from './apps-manage.mjs';
import { appsUrl } from './android-apps.mjs';

// "Manage apps" (`#h5-sec-apps-manage`, the page APPS_PAGE_ID of the Plugin market group; "Migration" step 3 in docs/design/apps-and-navigation.md): one row per app of
// the registry that has a screen on the page, with its icon, name, one line, a switch (on or off) and, read only, whether it is pinned to the phone bar or the wide
// rail. The choice is one choice for every linked engine and device (GET / PUT /api/apps, a core settings group kept on the main engine: it locks like the other
// shared parts while the main engine cannot be reached; settings sync group apps-enabled). An app that is off keeps its data and its tcli commands. Pinning is
// done in All apps (AllApps.jsx, "Built in step 5" in docs/design/apps-built-steps-1-5.md), which the row "All apps" opens; the list only shows it. The page follows Learn's switch at once (`ui.actions.setLearnEnabled`: Learn is the same switch as
// "English learning"); the bar and the rail do not follow the other apps yet (step 6). A linked engine that does not know the list yet is named under it.
export function AppsManage({ ctx }) {
  const { ui, opened } = ctx;
  const [data, setData] = useState(null); // GET /api/apps; null until read
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [engines, setEngines] = useState([]); // names of the linked engines that ignore the list
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('apps-enabled');
  const targets = useDeviceTargets();
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = async () => {
    try { const answer = await api('GET', appsUrl()); if (alive.current) { setData(answer); setFailed(false); } }
    catch (error) { if (alive.current) { setFailed(true); say(`${t('Failed')}: ${errorText(error)}`, true); } }
  };
  useEffect(() => { void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page opens
  // The engines that are online and have no apps list (a 404 of the route, or a version without per-device settings at all).
  useEffect(() => {
    let live = true;
    const devices = (deviceTargets().devices || []).filter(device => device.online);
    void Promise.all(devices.map(async device => {
      if (device.supported === false) return { name: device.name, old: true };
      try { await api('GET', devicePath(device, '/api/apps')); return { name: device.name, old: false }; }
      catch (error) { return { name: device.name, old: Boolean(error && error.status === 404) }; }
    })).then(results => { if (live) setEngines(olderEngines(results)); });
    return () => { live = false; };
  }, [targets.devices]);

  const change = async (app, on) => {
    setBusy(app.id);
    say('');
    clearSync();
    try {
      const answer = await api('PUT', appsUrl(`/api/apps/${encodeURIComponent(app.id)}`), { on });
      setData(answer);
      if (ui && ui.actions && ui.actions.setAppsData) ui.actions.setAppsData(answer); // the bar and the rail follow at once (apps-nav.mjs)
      if (app.id === 'learn' && ui && ui.actions && ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(on);
      void track();
    } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); void load(); } finally { setBusy(''); }
  };

  const rows = appsOfList(data);
  return (
    <SettingsCard id="h5-sec-apps-manage" className="h5-apps-manage" sx={{ scrollMarginTop: 24 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5 }}>
        <ScopeLabel id="apps-enabled" scope="shared" />
      </Box>
      <Hint id="h5-apps-manage-hint">{t('Apps you turn off keep their data, and agent sessions can still use them with tcli. The same choice applies on every linked device.')}</Hint>
      <Hint id="h5-apps-manage-later">{t('For now only Learn leaves the bar and the rail when it is off; the other apps follow in a later version.')}</Hint>
      <Button
        id="h5-apps-manage-all" variant="outlined" fullWidth onClick={() => ui && ui.actions.openAllApps && ui.actions.openAllApps()}
        startIcon={<Icon name="prototypes" size={20} />} endIcon={<Icon name="treeChevron" size={18} />}
        sx={{ justifyContent: 'flex-start', minHeight: 48, mb: 1, '& .MuiButton-endIcon': { ml: 'auto' } }}
      >
        {t('All apps')}
      </Button>
      <CoreLock note>
        {data === null ? <Hint id="h5-apps-manage-loading">{failed ? t('The apps could not be read.') : t('Loading…')}</Hint> : (
          <List disablePadding id="h5-apps-list" aria-label={t('Apps')} sx={{ '& > li:last-of-type': { borderBottom: 0 } }}>
            {rows.map(app => {
              const inputId = `h5-app-switch-${app.id}`;
              return (
                <ListItem key={app.id} disablePadding divider className="h5-app-row" data-id={app.id} data-on={app.on ? 'true' : 'false'} data-pinned={app.pinned ? 'true' : 'false'}>
                  <Box component="label" htmlFor={inputId} sx={{ display: 'flex', alignItems: 'center', gap: 2, width: '100%', minHeight: 72, py: 1, minWidth: 0, cursor: busy === app.id ? 'default' : 'pointer' }}>
                    <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: app.on ? 'text.primary' : 'text.disabled' }}><Icon name={app.icon} size={24} /></Box>
                    <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.25 }}>
                      <Typography component="span" variant="body1" className="h5-app-title" color={app.on ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>{t(app.title)}</Typography>
                      <Typography component="span" variant="body2" className="h5-setting-hint h5-app-summary" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{t(app.summary)}</Typography>
                      {app.pinned ? <Pill className="h5-app-pinned" label={app.pinLabel === 'bar' ? t('Pinned to the bar') : t('Pinned to the rail')} tone="primary" sx={{ mt: 0.5 }} /> : null}
                    </Box>
                    <Switch
                      checked={app.on} disabled={busy === app.id} onChange={event => void change(app, event.target.checked)} sx={{ flexShrink: 0 }}
                      slotProps={{ input: { id: inputId, className: 'h5-app-switch', 'aria-label': t(app.title), style: INPUT_INSIDE } }}
                    />
                  </Box>
                </ListItem>
              );
            })}
            {!rows.length ? <ListItem><Hint id="h5-apps-manage-empty">{t('No apps')}</Hint></ListItem> : null}
          </List>
        )}
      </CoreLock>
      <Feedback id="h5-apps-manage-feedback" feedback={feedback} />
      <SyncNote id="h5-apps-manage-sync" note={synced} />
      {engines.length ? (
        <Hint id="h5-apps-manage-old">{`${engines.join(', ')}: ${t('runs an older version that does not know this list yet, so it ignores this choice.')}`}</Hint>
      ) : null}
    </SettingsCard>
  );
}
