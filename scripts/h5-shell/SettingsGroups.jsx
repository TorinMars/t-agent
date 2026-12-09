import { useState } from 'react';
import { Group } from './Form.jsx';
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
import { SkillsEverywhereSection } from './WantedSkills.jsx';
import { SharedRulesSection } from './SharedRules.jsx';
import { AgentSkillsSection } from './AgentSkillsSettings.jsx';
import { Reminders } from './AttentionSettings.jsx';
import { KeyHapticsSection } from './KeyboardSettings.jsx';

// The groups of the Settings page that are built of parts from other files ("Settings, Devices and Update" in docs/design/page-files-and-settings.md). The groups of the
// Shared tab: Main engine, Tencent Cloud, Alibaba Cloud, DeepSeek, GLM, Translation, Security, Claude (here), Plugin market (PluginMarketGroup.jsx), Usage data (UsageData.jsx).
// The groups of a device tab: Info and Connection (Engines.jsx, from one set of data), Apps (AppsGroup.jsx), Sound and vibration (here), Account and security (Settings.jsx). Each group
// counts its openings (`opened`, 0 before the first): a part reads its data each time its group opens, and a part is drawn in the tabs that hold it (InTab, settings-tabs.mjs).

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

// "Claude": the defaults of a new session, the rules every device shares, the skills every device installs, and how they stand on the engine that serves the
// page (Agent skills, with its manual Install).
export function ClaudeGroup({ state, request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="claude" title="Claude" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="agent-config"><SessionDefaultsSection opened={opened} /></InTab>
      <InTab part="shared-rules"><SharedRulesSection state={state} opened={opened} /></InTab>
      <InTab part="agent-skills-wanted"><SkillsEverywhereSection opened={opened} /></InTab>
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
