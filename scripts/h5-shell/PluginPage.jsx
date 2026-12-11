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
import { Actions, Hint, Section, SettingsCard, SubHeading } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { InTab } from './DeviceTarget.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { BrowserSkillSwitch } from './WantedSkills.jsx';
import { BrowserWorkflowsSection } from './BrowserWorkflows.jsx';
import { BrowserSitesSection } from './BrowserSites.jsx';
import { BrowserExtSection } from './BrowserExtSettings.jsx';
import { GuideSection, SummarySettings } from './AttentionSettings.jsx';
import { MailSection } from './MailSettings.jsx';
import { LearnEnabledSection } from './LearnEnabledSettings.jsx';
import { AppsManage } from './AppsManage.jsx';
import { WidgetSettings } from './AttentionWidgetSettings.jsx';
import { ListenerPage, NotifierSettings, PluginRow, RulesContent, RulesRow, VscodeBlock } from './PluginSettings.jsx';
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

const notifierOf = (ctx, name) => ((ctx.overview && ctx.overview.notifiers) || []).find(item => item.name === name) || null;
const listenerOf = (ctx, name) => ((ctx.overview && ctx.overview.listeners) || []).find(item => item.name === name) || null;
// A card that is hidden while the part in it draws nothing visible (an older server, a part that has nothing to say).
const QuietCard = ({ id, children }) => <SettingsCard id={id} sx={{ '&:not(:has(> :not([hidden])))': { display: 'none' } }}>{children}</SettingsCard>;

// One part of a page by its id (settings-tabs.mjs PARTS; `notifier-config` and `vscode-install` are the forms of the plugin itself).
function Part({ part, entry, ctx, onOpen }) {
  const { ui, opened } = ctx;
  switch (part) {
    case 'browser-skill': return <InTab part={part}><Section id="browser-skill"><BrowserSkillSwitch opened={opened} /></Section></InTab>;
    case 'browser-workflows': return <InTab part={part}><BrowserWorkflowsSection opened={opened} /></InTab>;
    case 'browser-sites': return <InTab part={part}><BrowserSitesSection opened={opened} /></InTab>;
    case 'browser-ext': return <InTab part={part}><BrowserExtSection opened={opened} /></InTab>;
    case 'attention-guide': return <InTab part={part}><GuideSection ui={ui} opened={opened} /></InTab>;
    case 'notifier-plugins': {
      const notifiers = (ctx.overview && ctx.overview.notifiers) || [];
      return (
        <InTab part={part}>
          <Section id="notifier-plugins" title="Notifiers" aside={<ScopeLabel id="notifier-plugins" scope="shared" />}>
            <Hint>{t('Each one sends the reminders its own way. Open one to set it up.')}</Hint>
            <Box id="h5-plugins-notifiers" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {notifiers.map(notifier => (
                <PluginRow key={notifier.name} kind="notifier" plugin={notifier} title={pageTitle(notifier.name, { t }).translate ? pageTitle(notifier.name, { t }).text : null} loggingIn={notifier.name === 'telegram' && ctx.loggingIn} onOpen={() => onOpen(notifier.name)} />
              ))}
              {!notifiers.length ? <Hint>{ctx.loaded ? t('No notifier plugins found') : t('Loading…')}</Hint> : null}
            </Box>
          </Section>
        </InTab>
      );
    }
    case 'notify-rules': return <InTab part={part}><Section id="notify-rules" title="Rules for all notifiers" aside={<ScopeLabel id="notify-rules" scope="shared" />}><RulesRow onOpen={() => onOpen(RULES_PAGE_ID)} /></Section></InTab>;
    case 'attention-summary': return <InTab part={part}><SummarySettings opened={opened} /></InTab>;
    case 'mail-accounts': return <InTab part={part}><MailSection ui={ui} opened={opened} /></InTab>;
    case 'learn-enabled': return <InTab part={part}><LearnEnabledSection ui={ui} opened={opened} /></InTab>;
    case 'learn-settings':
      return (
        <InTab part={part}>
          <Section id="learn-settings" title="Learn settings">
            <Hint>{t('Your level, the review plan, the coach and the voice are set on the Learn page.')}</Hint>
            <Actions>
              <Button id="h5-learn-settings-open" disabled={ui.get().learnEnabled === false} onClick={() => { ui.actions.closeSettings(); ui.actions.openLearn('settings'); }}>{t('Open')}</Button>
            </Actions>
          </Section>
        </InTab>
      );
    case 'telegram':
    case 'notifier-config': {
      const notifier = notifierOf(ctx, entry.name);
      const body = notifier
        ? <NotifierSettings notifier={notifier} onChanged={ctx.reload} onLogin={ctx.setLoggingIn} onRules={() => onOpen(RULES_PAGE_ID)} />
        : <Hint>{!ctx.loaded ? t('Loading…') : entry.installed ? t('Not installed on this device yet.') : t('This plugin was not found on this Client.')}</Hint>;
      if (part === 'telegram') return <InTab part={part}><Section id="telegram" title="Telegram" aside={<ScopeLabel id="telegram" scope="telegram" />}>{body}</Section></InTab>;
      return <Section id={`plugin-config-${entry.name}`} title="Notifications" aside={<ScopeLabel id="notifier-plugins" scope="shared" />}>{body}</Section>;
    }
    case 'widget-language': return <InTab part={part}><QuietCard id="h5-sec-widget-language"><WidgetSettings opened={opened} side="shared" bare /></QuietCard></InTab>;
    case 'widget-enabled': return <InTab part={part}><QuietCard id="h5-sec-widget-enabled"><WidgetSettings opened={opened} side="device" bare /></QuietCard></InTab>;
    case 'listeners': {
      const listener = listenerOf(ctx, entry.name);
      return (
        <InTab part={part}>
          <Section id="listeners" title={entry.name === 'claude' ? 'Claude hooks' : 'Login and hooks'} aside={<ScopeLabel />}>
            {listener ? <ListenerPage listener={listener} onChanged={ctx.reload} /> : <Hint>{!ctx.loaded ? t('Loading…') : entry.installed ? t('Not installed on this device yet.') : t('This plugin was not found on this Client.')}</Hint>}
          </Section>
        </InTab>
      );
    }
    case 'vscode-install': {
      const extension = ((ctx.market && ctx.market.plugins) || []).find(item => item.name === entry.name && item.installed);
      return (
        <Section id={`plugin-vscode-${entry.name}`} title="VS Code" aside={<ScopeLabel />}>
          {extension ? <VscodeBlock entry={extension} stamp={ctx.market} onChanged={ctx.reload} /> : <Hint>{ctx.loaded ? t('Not installed on this device yet.') : t('Loading…')}</Hint>}
        </Section>
      );
    }
    default: return null;
  }
}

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
    </Dialog>
  );
}
