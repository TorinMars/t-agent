import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { Pill, named, t } from './common.jsx';
import { Actions, Hint, SettingsCard, SubHeading } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { AppsManage } from './AppsManage.jsx';
import { RulesContent } from './PluginSettings.jsx';
import { Part } from './PluginParts.jsx';
import { AppPage } from './AppPage.jsx';
import { PageScope } from './page-scope.mjs';
import { isAppPage } from './plugin-pages.mjs';
import { APPS_PAGE_ID, KIND_TEXT, RULES_PAGE_ID, deviceRows, pageSections, pageTitle } from './plugin-catalog.mjs';

// The page of one plugin of the Plugin market ("The plugin page" in docs/design/plugin-market.md), drawn over the Settings page: full screen on a phone,
// a dialog on a computer, as its own modal (Escape and the phone's back button close it through back.mjs; the list keeps its tab and scroll position
// underneath). No animation, so leaving ends what the page runs (the Telegram QR polling) at once. A page opened from a page (a notifier from T-Attention,
// the rules from a notifier) goes on top, and Back returns to the one below. Its sections, top to bottom (plugin-catalog.mjs pageSections):
//   About         what it is, its version and kind, its chips, and Install / Update / Remove; a built-in plugin says it cannot be removed.
//   Settings      its settings, shared by every device unless a part says otherwise (each part keeps its id: a deep link or a search result scrolls to it).
//   Every device  for a plugin each engine has: its state on every engine (installed with the version, installing, failed with the reason and Retry,
//                 offline, an engine too old to install plugins from here), read again every few seconds while the page is open.
//   This device   what is set up on the engine that serves the page, named after it: the browser pairing, the Claude listener's hooks, the desktop
//                 window's switch and preferences, the VS Code install.
// `ctx` (PluginMarketGroup.jsx): { wide, ui, opened, entries, overview, market, engines, localName, loaded, reload, loggingIn, setLoggingIn, actions }.

// About: what the plugin is, and what can be done with it here.
function About({ entry, sections, ctx }) {
  const { actions } = ctx;
  const kind = KIND_TEXT[entry.kind] ? t(KIND_TEXT[entry.kind]) : '';
  const busy = actions.busy === entry.id;
  const switchOnly = entry.id === 'feature:learn'; // English learning is installed and removed with its switch, in Settings below
  return (
    <SettingsCard id="h5-sec-plugin-about" className="h5-plugin-about" data-installed={entry.installed ? 'true' : 'false'}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5 }}>
        {kind ? <Typography variant="body2" color="text.secondary" className="h5-plugin-kind">{kind}</Typography> : null}
        {entry.version ? <Typography variant="body2" color="text.secondary" className="h5-plugin-version" translate="no">{entry.version}</Typography> : null}
      </Box>
      {entry.chips.length ? (
        <Box className="h5-plugin-chips" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
          {entry.chips.map(chip => <Pill key={chip.key} className="h5-plugin-chip" data-chip={chip.key} label={chip.label} tone={chip.tone} />)}
        </Box>
      ) : null}
      {entry.description ? <Typography variant="body1" className="h5-plugin-description" translate={entry.translate ? undefined : 'no'} sx={{ overflowWrap: 'anywhere' }}>{entry.description}</Typography> : null}
      {sections.builtIn ? <Hint id="h5-plugin-builtin-note">{t('Built into T-Agent: every device has it, and it cannot be removed.')}</Hint> : null}
      {entry.local ? <Hint id="h5-plugin-local-note">{t('Linked from a folder on this device: the other devices do not get it.')}</Hint> : null}
      {entry.installed && entry.shared ? <Hint>{t('Installed on every device. A device that is offline installs it when it is back.')}</Hint> : null}
      {switchOnly ? <Hint>{t('Install or remove it with the switch below. Your progress is kept.')}</Hint> : null}
      {!switchOnly && (!entry.installed || entry.update || sections.removable) ? (
        <Actions>
          {sections.removable ? <Button id="h5-plugin-remove-open" color="error" disabled={busy || actions.locked} onClick={() => actions.remove(entry)}>{entry.local ? t('Unlink') : t('Remove')}</Button> : null}
          {entry.update ? <Button id="h5-plugin-update" disabled={busy || actions.locked} onClick={() => actions.update(entry)}>{t('Update')}</Button> : null}
          {!entry.installed ? <Button id="h5-plugin-install" variant="contained" disabled={busy || actions.locked} onClick={() => actions.install(entry)}>{t('Install')}</Button> : null}
        </Actions>
      ) : null}
      {!switchOnly && actions.locked && (!entry.installed || sections.removable) ? <Hint>{t(actions.lockLine)}</Hint> : null}
    </SettingsCard>
  );
}

// Every device: the state of the plugin on each engine, with Retry where it failed.
function EveryDevice({ entry, ctx }) {
  const rows = deviceRows(entry.name, ctx.engines, { t });
  return (
    <SettingsCard id="h5-sec-plugin-devices" className="h5-plugin-devices">
      <SubHeading id="h5-sec-plugin-devices-title">{t('Every device')}</SubHeading>
      <List disablePadding aria-labelledby="h5-sec-plugin-devices-title">
        {rows.map(row => (
          <ListItem
            key={row.key} disableGutters divider className="h5-plugin-device" data-engine={row.key} data-state={row.state}
            sx={{ minHeight: 56, gap: 1, alignItems: 'center', '&:last-of-type': { borderBottom: 0 } }}
          >
            <ListItemText
              primary={<><span translate="no">{row.name}</span>{row.self ? <Typography component="span" variant="body2" color="text.secondary">{` · ${t('This device')}`}</Typography> : null}</>}
              secondary={row.line} slotProps={{ primary: { variant: 'body1' }, secondary: { variant: 'body2', color: row.state === 'failed' ? 'error' : 'text.secondary', sx: { overflowWrap: 'anywhere' } } }}
              sx={{ minWidth: 0 }}
            />
            {row.retry
              ? <Button size="small" className="h5-plugin-retry" disabled={ctx.actions.busy === `retry:${row.key}`} onClick={() => ctx.actions.retry(entry, row.key)} sx={{ flex: '0 0 auto' }}>{t('Retry')}</Button>
              : <Pill label={row.label} tone={row.tone} className="h5-plugin-device-state" sx={{ flex: '0 0 auto' }} />}
          </ListItem>
        ))}
      </List>
    </SettingsCard>
  );
}

const SectionTitle = ({ id, children }) => <Typography id={id} variant="overline" component="h3" color="text.secondary" className="h5-plugin-section" sx={{ display: 'block', lineHeight: 2, mt: 1 }}>{children}</Typography>;

export function PluginPage({ id, ctx, onBack, onOpen }) {
  if (isAppPage(id)) return <AppPage id={id} ctx={ctx} onBack={onBack} onOpen={onOpen} />;
  const rules = id === RULES_PAGE_ID;
  const apps = id === APPS_PAGE_ID; // Manage apps: a page of its own, like the rules
  const entry = rules || apps ? null : ctx.entries.find(item => item.id === id) || null;
  const sections = pageSections(entry);
  const title = pageTitle(id, { t });
  const titleId = `h5-plugin-page-title-${id.replace(/[^a-z0-9-]/g, '-')}`;
  return (
    <Dialog
      open transitionDuration={0} onClose={onBack} className="h5-plugin-page" data-page={id} data-name={id} aria-labelledby={titleId}
      fullScreen={!ctx.wide} fullWidth maxWidth="sm" slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none', ...(ctx.wide ? { height: 'min(760px, calc(100dvh - 64px))' } : {}) } } }}
    >
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton className="h5-plugin-page-back" onClick={onBack} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Typography id={titleId} className="h5-plugin-page-title" variant="h6" component="h2" noWrap translate={title.translate ? undefined : 'no'} sx={{ flex: '1 1 auto', minWidth: 0 }}>{title.text}</Typography>
        </Toolbar>
      </AppBar>
      <PageScope.Provider value="shared">
      <Box className="h5-plugin-page-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, p: 2 }}>
        {rules ? <><ScopeLabel id="notify-rules" scope="shared" sx={{ alignSelf: 'flex-start' }} /><RulesContent onChanged={ctx.reload} /></> : null}
        {apps ? <AppsManage ctx={ctx} /> : null}
        {!rules && !apps && !entry ? <Hint>{ctx.loaded ? t('This plugin was not found on this Client.') : t('Loading…')}</Hint> : null}
        {entry ? (
          <>
            <About entry={entry} sections={sections} ctx={ctx} />
            {sections.settings.length && (entry.installed || entry.feature) ? (
              <>
                <SectionTitle id="h5-plugin-settings-title">{t('Settings')}</SectionTitle>
                {sections.settings.map(part => <Part key={part} part={part} entry={entry} ctx={ctx} onOpen={onOpen} />)}
              </>
            ) : null}
            {sections.devices ? <EveryDevice entry={entry} ctx={ctx} /> : null}
            {sections.device.length && (entry.installed || entry.feature) ? (
              <>
                <SectionTitle id="h5-plugin-device-title">{ctx.localName ? `${t('This device')} · ${ctx.localName}` : t('This device')}</SectionTitle>
                {sections.device.map(part => <Part key={part} part={part} entry={entry} ctx={ctx} onOpen={onOpen} />)}
              </>
            ) : null}
          </>
        ) : null}
      </Box>
      </PageScope.Provider>
    </Dialog>
  );
}
