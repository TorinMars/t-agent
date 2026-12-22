import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Actions, Hint, Section, SettingsCard } from './Form.jsx';
import { InTab } from './DeviceTarget.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { BrowserSkillSwitch } from './WantedSkills.jsx';
import { BrowserWorkflowsSection } from './BrowserWorkflows.jsx';
import { BrowserSitesSection } from './BrowserSites.jsx';
import { BrowserExtSection } from './BrowserExtSettings.jsx';
import { BrowserAppDefaultSection, BrowserAppProfileSection, BrowserAppSection } from './BrowserAppSettings.jsx';
import { GuideSection, SummarySettings } from './AttentionSettings.jsx';
import { MailSection } from './MailSettings.jsx';
import { EngineProxySection } from './EngineProxy.jsx';
import { MeshSection } from './MeshApp.jsx';
import { ClipboardDevices } from './ClipboardApp.jsx';
import { EditorSettings } from './EditorSettings.jsx';
import { LearnEnabledSection } from './LearnEnabledSettings.jsx';
import { WidgetSettings } from './AttentionWidgetSettings.jsx';
import { NotifierSettings, PluginRow, RulesRow, VscodeBlock, ListenerPage } from './PluginSettings.jsx';
import { RULES_PAGE_ID, pageTitle } from './plugin-catalog.mjs';

// The parts a page that opens over the Settings home draws (PluginPage.jsx for T-Attention and the plugins, AppPage.jsx for the apps): one part by its id (settings-tabs.mjs PARTS;
// `notifier-config` and `vscode-install` are the forms of the plugin itself). `entry` is the catalogue entry of the page (null for an app: its parts need none), `ctx` the
// context of PluginMarketGroup.jsx.
const notifierOf = (ctx, name) => ((ctx.overview && ctx.overview.notifiers) || []).find(item => item.name === name) || null;
const listenerOf = (ctx, name) => ((ctx.overview && ctx.overview.listeners) || []).find(item => item.name === name) || null;
// A card that is hidden while the part in it draws nothing visible (an older server, a part that has nothing to say).
const QuietCard = ({ id, children }) => <SettingsCard id={id} sx={{ '&:not(:has(> :not([hidden])))': { display: 'none' } }}>{children}</SettingsCard>;

// One part of a page by its id (settings-tabs.mjs PARTS; `notifier-config` and `vscode-install` are the forms of the plugin itself).
export function Part({ part, entry, ctx, onOpen }) {
  const { ui, opened } = ctx;
  switch (part) {
    case 'browser-skill': return <InTab part={part}><Section id="browser-skill"><BrowserSkillSwitch opened={opened} /></Section></InTab>;
    case 'browser-workflows': return <InTab part={part}><BrowserWorkflowsSection opened={opened} /></InTab>;
    case 'browser-sites': return <InTab part={part}><BrowserSitesSection opened={opened} /></InTab>;
    case 'browser-app': return <InTab part={part}><BrowserAppSection opened={opened} /></InTab>;
    case 'browser-app-default': return <InTab part={part}><BrowserAppDefaultSection opened={opened} /></InTab>;
    case 'browser-app-profile': return <InTab part={part}><BrowserAppProfileSection opened={opened} /></InTab>;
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
    case 'engine-proxy': return <EngineProxySection ui={ui} active={Boolean(opened)} />;
    case 'clipboard': return <ClipboardDevices ui={ui} active={Boolean(opened)} />;
    case 'editor': return <EditorSettings />;
    case 'mesh': return <MeshSection ui={ui} active={Boolean(opened)} />;
    case 'learn-enabled': return <InTab part={part}><LearnEnabledSection ui={ui} opened={opened} label={ctx.onLabel} /></InTab>;
    // The Time view and the Memories view are the apps Usage time and Memories now ("Built in step 9" in docs/design/apps-built-steps-6-11.md): their pages hold a way into the app and
    // where the settings went (recording is in Advanced › Usage recording; the digest switch, Export and Clear are in the Memories app).
    case 'usage-time':
      return (
        <Section id="usage-time">
          <Hint>{t('The Time view shows where your time goes: each day, each task and each device.')}</Hint>
          <Hint>{t('The recording switches are in Settings › Advanced › Usage recording. Recording goes on when the app is off.')}</Hint>
          <Actions>
            <Button id="h5-usage-recording-open" onClick={() => ui.actions.openSettings('usage-recording')}>{t('Usage recording')}</Button>
            <Button id="h5-usage-time-open" variant="contained" onClick={() => { ui.actions.closeSettings(); ui.actions.openUsageTime(); }}>{t('Open Usage time')}</Button>
          </Actions>
        </Section>
      );
    case 'usage-memories':
      return (
        <Section id="usage-memories">
          <Hint>{t('Search your notes and events, and read the weekly digest.')}</Hint>
          <Actions>
            <Button id="h5-memories-open" variant="contained" onClick={() => { ui.actions.closeSettings(); ui.actions.openMemories(); }}>{t('Open Memories')}</Button>
          </Actions>
        </Section>
      );
    case 'usage-digest': return <Section id="usage-digest"><Hint>{t('The weekly digest switch, Export and Clear are in the Memories app.')}</Hint></Section>;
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
