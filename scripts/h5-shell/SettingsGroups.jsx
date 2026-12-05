import { useState } from 'react';
import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Actions, Group, Hint, MinorHeading, Section, SettingsCard } from './Form.jsx';
import { InTab } from './DeviceTarget.jsx';
import { MainEngineSection } from './MainEngine.jsx';
import { SettingsSyncStatus } from './ScopeLabel.jsx';
import { CosSection, OssSection } from './StorageSettings.jsx';
import { BailianSection } from './BailianSettings.jsx';
import { DeepSeekSection, GlmSection } from './AgentBackends.jsx';
import { TranslateSection } from './TranslateSettings.jsx';
import { VoiceSection } from './VoiceSettings.jsx';
import { AccessAlertsSection } from './AccessLog.jsx';
import { SessionDefaultsSection } from './SessionDefaults.jsx';
import { BrowserSkillSwitch, SkillsEverywhereSection } from './WantedSkills.jsx';
import { BrowserWorkflowsSection } from './BrowserWorkflows.jsx';
import { BrowserSitesSection } from './BrowserSites.jsx';
import { BrowserExtSection } from './BrowserExtSettings.jsx';
import { AgentSkillsSection } from './AgentSkillsSettings.jsx';
import { GuideSection, Reminders, SummarySettings } from './AttentionSettings.jsx';
import { LearnEnabledSection } from './LearnEnabledSettings.jsx';
import { KeyHapticsSection } from './KeyboardSettings.jsx';
import { attentionSettingsSlots } from './attention-slots.mjs';

// The groups of the Settings page that are built of parts from other files ("Settings, Devices and Update" in docs/design/page-files-and-settings.md). The groups of the
// Shared tab: Main engine, Tencent Cloud, Alibaba Cloud, DeepSeek, GLM, Translation, Security, Claude, Plugin market (here), Usage data (UsageData.jsx). The groups of a device
// tab: Info and Connection (Engines.jsx, from one set of data), Plugin management and Sound and vibration (here), Account and security (Settings.jsx). Each group
// counts its openings (`opened`, 0 before the first): a part reads its data each time its group opens, and a part is drawn in the tabs that hold it (InTab, settings-tabs.mjs).

// A part that comes from a component other parts registered (attention-slots.mjs: the plugin list, the desktop window), in a card; a card whose component draws
// nothing visible (an older server) is not shown. `side`: 'shared' or 'device', the half of the component this group draws.
function SlotCard({ id, side, ui, opened }) {
  const slot = attentionSettingsSlots().find(entry => entry.id === id);
  if (!slot) return null;
  const { Component } = slot;
  return <SettingsCard className="h5-attention-slot" data-slot={id} sx={{ '&:not(:has(> :not([hidden])))': { display: 'none' } }}><Component ui={ui} opened={opened} side={side} /></SettingsCard>;
}

// The title of a plugin in the Plugin market group: the plugin's name over its parts.
const PluginHeading = ({ id, children }) => <MinorHeading id={`h5-plugins-for-${id}`} sx={{ pt: 1 }}>{t(children)}</MinorHeading>;

// "Main engine": which engine holds the shared settings, and the status of their copying. Drawn only while there is a Shared tab.
export function MainEngineGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="main-engine" title="Main engine" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="main-engine"><MainEngineSection opened={opened} /></InTab>
      <InTab part="settings-sync"><SettingsSyncStatus opened={opened} /></InTab>
    </Group>
  );
}

// "Tencent Cloud": its cloud storage COS.
export function TencentCloudGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="tencent-cloud" title="Tencent Cloud" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="cos"><CosSection opened={opened} /></InTab>
    </Group>
  );
}

// "Alibaba Cloud": its cloud storage OSS (with the switch that lets agent sessions use it through tcli) and Bailian (the key of the Learn voice).
export function AlibabaCloudGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="alibaba-cloud" title="Alibaba Cloud" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="oss"><OssSection opened={opened} /></InTab>
      <InTab part="bailian"><BailianSection opened={opened} /></InTab>
    </Group>
  );
}

export function DeepSeekGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="deepseek" title="DeepSeek" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="deepseek"><DeepSeekSection opened={opened} /></InTab>
    </Group>
  );
}

export function GlmGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="glm" title="GLM" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="glm"><GlmSection opened={opened} /></InTab>
    </Group>
  );
}

// "Translation": the translation service, then voice input. Each says when a linked service provides it (SharedFrom).
export function TranslationGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="translation" title="Translation" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="translate"><TranslateSection opened={opened} /></InTab>
      <InTab part="voice"><VoiceSection opened={opened} /></InTab>
    </Group>
  );
}

// "Security": the alerts about new devices. How each device signs in is Account and security of its own tab.
export function SecurityGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="security" title="Security" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="access-alerts"><AccessAlertsSection opened={opened} /></InTab>
    </Group>
  );
}

// "Claude": the defaults of a new session, the shared rules (their card is per device: the line points to it), and the skills every device installs.
export function ClaudeGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="claude" title="Claude" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="agent-config"><SessionDefaultsSection opened={opened} /></InTab>
      <Section id="rules-pointer" title="Shared rules and settings">
        <Hint>{t('The shared rules, CLAUDE.md and the shared Claude settings are set up on each device, in its Connection group.')}</Hint>
        <Actions><Button id="h5-rules-open" onClick={() => ui.actions.openSettings('rule-sync')}>{t('Open')}</Button></Actions>
      </Section>
      <InTab part="agent-skills-wanted"><SkillsEverywhereSection opened={opened} /></InTab>
    </Group>
  );
}

// "Plugin market": the settings of plugins, shared by every device, under the plugin they belong to: the browser extension (the browser skill, workflows and site
// library), T-Attention (the setup guide, the notifiers and their rules, the language of the desktop window, the AI summary) and English learning.
export function PluginsGroup({ state, ui, request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="plugins" title="Plugin market" onOpen={() => setOpened(count => count + 1)} request={request}>
      <PluginHeading id="browser">Browser extension</PluginHeading>
      <InTab part="browser-skill"><Section id="browser-skill"><BrowserSkillSwitch opened={opened} /></Section></InTab>
      <InTab part="browser-workflows"><BrowserWorkflowsSection opened={opened} /></InTab>
      <InTab part="browser-sites"><BrowserSitesSection opened={opened} /></InTab>
      <PluginHeading id="attention">T-Attention</PluginHeading>
      <InTab part="attention-guide"><GuideSection ui={ui} opened={opened} /></InTab>
      <InTab part="notifier-plugins"><SlotCard id="plugins" side="shared" ui={ui} opened={opened} /></InTab>
      <InTab part="widget-language"><SlotCard id="widget" side="shared" ui={ui} opened={opened} /></InTab>
      <InTab part="attention-summary"><SummarySettings opened={opened} /></InTab>
      <PluginHeading id="learn">English learning</PluginHeading>
      <InTab part="learn-enabled"><LearnEnabledSection ui={ui} opened={opened} /></InTab>
      <InTab part="learn-settings">
        <Section id="learn-settings" title="Learn settings">
          <Hint>{t('Your level, the review plan, the coach and the voice are set on the Learn page.')}</Hint>
          <Actions>
            <Button id="h5-learn-settings-open" disabled={state.learnEnabled === false} onClick={() => { ui.actions.closeSettings(); ui.actions.openLearn('settings'); }}>{t('Open')}</Button>
          </Actions>
        </Section>
      </InTab>
    </Group>
  );
}

// "Plugin management": what is installed on this device. The plugin list (the marketplace, the Claude listeners and the VS Code extensions), then the browser extension
// pairing, the desktop window of T-Attention and the install status of the shared skills.
export function PluginManagementGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="plugin-management" title="Plugin management" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="plugin-market"><SlotCard id="plugins" side="device" ui={ui} opened={opened} /></InTab>
      <InTab part="browser-ext"><BrowserExtSection opened={opened} /></InTab>
      <InTab part="widget-enabled"><SlotCard id="widget" side="device" ui={ui} opened={opened} /></InTab>
      <InTab part="agent-skills"><AgentSkillsSection opened={opened} /></InTab>
    </Group>
  );
}

// "Sound and vibration": the vibration of the page's keys and the sound of the reminders of this page. Both are kept in this browser.
export function SoundGroup({ ui, request }) {
  const [prefs, setPrefs] = useState(() => (ui.actions.attentionPrefs ? ui.actions.attentionPrefs() : { sound: true }));
  return (
    <Group id="sound-vibration" title="Sound and vibration" onOpen={() => { if (ui.actions.attentionPrefs) setPrefs(ui.actions.attentionPrefs()); }} request={request}>
      <InTab part="key-haptics"><KeyHapticsSection /></InTab>
      <InTab part="reminders"><Reminders ui={ui} prefs={prefs} setPrefs={setPrefs} /></InTab>
    </Group>
  );
}
