import { useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { api, named, t } from './common.jsx';
import { Hint, SettingsCard, SubHeading, SwitchRow } from './Form.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import { ScopeLabel } from './ScopeLabel.jsx';
import { PageScope } from './page-scope.mjs';
import { Part } from './PluginParts.jsx';
import { useAppActions } from './AppMenu.jsx';
import { PINNED_HINT, pinOrder, placeOf } from './all-apps-model.mjs';
import { appRows } from './command-index.mjs';
import { appById } from './apps-registry.mjs';
import { statusOf, useLines } from './settings-home-model.mjs';
import { duration } from './usage-time-model.mjs';
import { STALE_HINT, STALE_MARK, isStale } from './apps-usage-model.mjs';

// The page of an app ("The Settings home" and "An app's page" in docs/design/apps-and-navigation.md; `app:<registry id>`), drawn over the Settings home like the page of a plugin
// (PluginPage.jsx, the same stack: Escape and the phone's back button close it through back.mjs): full screen on a phone, a dialog on a computer. Top to bottom:
//   header         the icon, the name, a status line (On, Pinned to the bar or the rail, Off) and the one line of the registry
//   On             the shared switch (PUT /api/apps/<id> { on }; one choice for every linked engine); not for an app that cannot be turned off. Learn's switch is its
//                  "English learning" part (the same choice, `learn-enabled`), so it keeps its id
//   Pin            a switch with the actions of All apps (apps-actions.mjs: the Undo capsule), for an app that is on and can be pinned
//   Settings       the app's parts (settings.parts of the registry), each keeping its `#h5-sec-<part>`; Usage time and Memories have a way into their app and a note on where
//                  the settings are (the Time and Memories views are the apps themselves; the recording switches are in Advanced › Usage recording)
//   Agent sessions its tcli group, for an app that has one (it keeps working while the app is off)
//   This device    the parts of this device only (Browser extension: the pairing)
//   Not opened     "Not opened in 30 days" with a hint and a text button Turn off (apps-usage-model.mjs: the app is on, recording has covered 30 days and none was spent in it)
//   Your use       this week and the last 30 days from `usage_time`, for an app that has a surface there and while recording is on
//   Turn off       a text button with the Undo capsule, as All apps has it
// `ctx` (PluginMarketGroup.jsx): { wide, ui, opened, localName, ... }.

const TCLI_NOTE = 'Agent sessions use this app with its tcli command group. It keeps working while the app is off.';

export function AppPage({ id, ctx, onBack, onOpen }) {
  const entry = appById(id.slice(4));
  const { ui, wide, opened } = ctx;
  const [data, setData] = useState(null); // GET /api/apps; null until read
  const [failed, setFailed] = useState(false);
  const [use, setUse] = useState(null); // { week, month } seconds, or null (no data, or recording is off)
  const [summary, setSummary] = useState(null); // the summary of the last 30 days, for the "Not opened in 30 days" mark
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const actions = useAppActions(ui, answer => { if (answer && alive.current) { setData(answer); setFailed(false); } });
  const load = async () => {
    try { const answer = await api('GET', '/api/apps'); if (alive.current) { setData(answer); setFailed(false); } } catch { if (alive.current) setFailed(true); }
    if (!entry || !entry.surface) return;
    try {
      const [week, month] = await Promise.all([api('GET', '/api/usage-time/summary?range=week'), api('GET', '/api/usage-time/summary?range=30d')]);
      if (alive.current) { setUse(useLines(entry, week, month)); setSummary(month); }
    } catch { if (alive.current) { setUse(null); setSummary(null); } }
  };
  // Read each time the page opens, and again when Learn's switch (its own part) changes it.
  useEffect(() => { void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  useEffect(() => {
    if (!entry || entry.id !== 'learn') return undefined;
    let last = ui.get().learnEnabled;
    return ui.subscribe(() => { const now = ui.get().learnEnabled; if (now !== last) { last = now; void load(); } });
  }, [ui]); // eslint-disable-line react-hooks/exhaustive-deps -- only a change of Learn's switch
  const rows = useMemo(() => appRows(data), [data]);
  const row = entry ? rows.find(app => app.id === entry.id) || null : null;
  const titleId = `h5-plugin-page-title-${id.replace(/[^a-z0-9-]/g, '-')}`;
  const place = placeOf(wide);
  const order = pinOrder(data);
  const status = row ? statusOf(row, { order }) : '';
  const parts = entry ? entry.settings.parts : [];
  const devices = entry ? entry.settings.device : [];
  const partCtx = useMemo(() => ({ ...ctx, onLabel: t('On') }), [ctx]);
  const switchOn = async on => {
    setBusy(true);
    try { await (on ? actions.turnOn(row) : actions.turnOff(row)); } finally { if (alive.current) setBusy(false); }
  };
  const pin = async on => {
    setBusy(true);
    try { await (on ? actions.pin(row, data) : actions.unpin(row, data)); } finally { if (alive.current) setBusy(false); }
  };
  return (
    <Dialog
      open transitionDuration={0} onClose={onBack} className="h5-plugin-page h5-app-page" data-page={id} data-name={id} aria-labelledby={titleId}
      fullScreen={!wide} fullWidth maxWidth="sm" slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none', ...(wide ? { height: 'min(760px, calc(100dvh - 64px))' } : {}) } } }}
    >
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton className="h5-plugin-page-back" onClick={onBack} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Typography id={titleId} className="h5-plugin-page-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{entry ? t(entry.title) : ''}</Typography>
        </Toolbar>
      </AppBar>
      <PageScope.Provider value="shared">
        <Box className="h5-plugin-page-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, p: 2 }}>
          {!entry ? <Hint>{t('This app was not found.')}</Hint> : (
            <>
              <SettingsCard id="h5-sec-app-about" className="h5-app-about" data-app={entry.id} data-on={row && row.on ? 'true' : 'false'}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                  <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: row && row.on ? 'text.primary' : 'text.disabled' }}><Icon name={entry.icon} size={32} /></Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="subtitle1" component="p" className="h5-app-about-title" sx={{ m: 0, fontWeight: 500, overflowWrap: 'anywhere' }}>{t(entry.title)}</Typography>
                    <Typography variant="body2" component="p" className="h5-app-status" color="text.secondary" sx={{ m: 0 }}>{status ? t(status) : (failed ? t('The apps could not be read.') : t('Loading…'))}</Typography>
                  </Box>
                </Box>
                <Typography variant="body2" className="h5-app-about-line" color="text.secondary">{t(entry.summary)}</Typography>
              </SettingsCard>
              {row && isStale(row, summary) ? (
                <SettingsCard id="h5-sec-app-stale" className="h5-app-stale" data-app={entry.id}>
                  <SubHeading id="h5-sec-app-stale-title">{t(STALE_MARK)}</SubHeading>
                  <Hint>{t(STALE_HINT)}</Hint>
                  <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
                    <Button id="h5-app-stale-off" disabled={busy || data === null} onClick={() => void switchOn(false)} aria-label={t(`Turn off ${entry.title}`)} sx={{ minHeight: 44 }}>{t('Turn off')}</Button>
                  </Box>
                </SettingsCard>
              ) : null}
              {row && row.canDisable ? (
                entry.id === 'learn' ? <Part part="learn-enabled" entry={{}} ctx={partCtx} onOpen={onOpen} /> : (
                  <SettingsCard id="h5-sec-app-on" className="h5-app-on">
                    <SwitchRow
                      inputId="h5-app-on" label={t('On')} checked={row.on} disabled={busy || data === null} onChange={on => void switchOn(on)}
                      secondary={t('Shows the app on every linked device. Its data stays when it is off.')}
                      aside={<ScopeLabel id="apps-enabled" scope="shared" />}
                    />
                  </SettingsCard>
                )
              ) : null}
              {row && row.on && row.pinnable ? (
                <SettingsCard id="h5-sec-app-pin" className="h5-app-pin">
                  <SwitchRow
                    inputId="h5-app-pin" label={t(place.name === 'rail' ? 'Pin to rail' : 'Pin to bar')} checked={row.pinned} disabled={busy || data === null} onChange={on => void pin(on)}
                    secondary={t(PINNED_HINT)}
                  />
                </SettingsCard>
              ) : null}
              {parts.length ? (
                <>
                  <SectionTitle id="h5-plugin-settings-title">{t('Settings')}</SectionTitle>
                  {parts.filter(part => !(entry.id === 'learn' && part === 'learn-enabled')).map(part => <Part key={part} part={part} entry={{}} ctx={partCtx} onOpen={onOpen} />)}
                </>
              ) : null}
              {entry.tcli ? (
                <SettingsCard id="h5-sec-app-agent" className="h5-app-agent">
                  <SubHeading id="h5-sec-app-agent-title">{t('Agent sessions')}</SubHeading>
                  <Hint>{t(TCLI_NOTE)}</Hint>
                  <Typography component="code" className="h5-app-tcli" translate="no" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{`tcli ${entry.tcli} help`}</Typography>
                </SettingsCard>
              ) : null}
              {devices.length ? (
                <>
                  <SectionTitle id="h5-plugin-device-title">{ctx.localName ? `${t('This device')} · ${ctx.localName}` : t('This device')}</SectionTitle>
                  {devices.map(part => <Part key={part} part={part} entry={{}} ctx={partCtx} onOpen={onOpen} />)}
                </>
              ) : null}
              {use ? (
                <SettingsCard id="h5-sec-app-use" className="h5-app-use">
                  <SubHeading id="h5-sec-app-use-title">{t('Your use')}</SubHeading>
                  <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 2, rowGap: 0.5 }}>
                    <Typography component="dt" variant="body2" color="text.secondary">{t('This week')}</Typography>
                    <Typography component="dd" variant="body2" className="h5-app-use-week" sx={{ m: 0 }}>{duration(use.week, t)}</Typography>
                    <Typography component="dt" variant="body2" color="text.secondary">{t('Last 30 days')}</Typography>
                    <Typography component="dd" variant="body2" className="h5-app-use-month" sx={{ m: 0 }}>{duration(use.month, t)}</Typography>
                  </Box>
                </SettingsCard>
              ) : null}
              {row && row.on && row.canDisable ? (
                <Box sx={{ display: 'flex', justifyContent: 'flex-start', pt: 1 }}>
                  <Button id="h5-app-turn-off" color="error" disabled={busy || data === null} onClick={() => void switchOn(false)} sx={{ minHeight: 44 }}>{t(`Turn off ${entry.title}`)}</Button>
                </Box>
              ) : null}
            </>
          )}
        </Box>
      </PageScope.Provider>
    </Dialog>
  );
}

const SectionTitle = ({ id, children }) => <Typography id={id} variant="overline" component="h3" color="text.secondary" className="h5-plugin-section" sx={{ display: 'block', lineHeight: 2, mt: 1 }}>{children}</Typography>;
