import { useState } from 'react';
import { Group, Hint } from './Form.jsx';
import { t } from './common.jsx';
import { FormRows, SettingsPart } from './SettingRows.jsx';
import { InTab } from './DeviceTarget.jsx';
import { CosSection, OssSection } from './StorageSettings.jsx';
import { BailianSection } from './BailianSettings.jsx';
import { DeepSeekSection, GlmSection } from './AgentBackends.jsx';
import { TranslateSection } from './TranslateSettings.jsx';
import { VoiceSection } from './VoiceSettings.jsx';
import { SessionDefaultsSection } from './SessionDefaults.jsx';
import { SkillsEverywhereHint, SkillsEverywhereSection } from './WantedSkills.jsx';
import { SharedRulesHint, SharedRulesSection } from './SharedRules.jsx';
import { RestartContinueSection } from './RestartContinueSettings.jsx';
import { AgentSkillsSection } from './AgentSkillsSettings.jsx';
import { SessionViewSection } from './SessionViewSettings.jsx';
import { Reminders } from './AttentionSettings.jsx';
import { KeyHapticsSection } from './KeyboardSettings.jsx';
import { MouseHandleSection } from './MouseHandleSettings.jsx';

// The group pages of the Settings home that are built of parts from other files ("The Settings home" in docs/design/apps-and-navigation.md, "Settings, Devices and Update" in
// docs/design/page-files-and-settings.md). General: New sessions, Translation and voice input, Touch, sound and vibration (here). Account and engines: Keys and storage (here), Engines
// (Engines.jsx), Account and security (Settings.jsx), Phone and Mac apps (AppsGroup.jsx). Apps: Plugins and market (PluginMarketGroup.jsx). Advanced: Connection details, Environment
// (Engines.jsx), Usage recording (UsageData.jsx), Version and updates (VersionUpdates.jsx). Each group counts its openings (`opened`, 0 before the first): a part reads its data each
// time its group opens, and a part is drawn in the tabs that hold it (InTab, settings-tabs.mjs).

// "Keys and storage": the keys of Tencent Cloud COS, Alibaba Cloud OSS (with the switch that lets agent sessions use it through tcli) and Bailian (the key of the Learn voice), and
// of the model providers DeepSeek and GLM. All shared. Rows ("Settings rows" in docs/design/settings-rows.md): a service is one row that opens its form.
const FORM_PARTS = ['cos', 'oss', 'deepseek', 'glm', 'bailian'];
export function KeysStorageGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="keys-storage" title="Keys and storage" onOpen={() => setOpened(count => count + 1)} request={request}>
      <FormRows keys={FORM_PARTS} request={request}>
        <SettingsPart name="file-storage" title="File storage">
          <InTab part="cos"><CosSection opened={opened} /></InTab>
          <InTab part="oss"><OssSection opened={opened} /></InTab>
        </SettingsPart>
        <SettingsPart name="model-providers" title="Model providers" hint={<Hint>{t('Choose a provider in New session, or switch a running session from its More menu.')}</Hint>}>
          <InTab part="deepseek"><DeepSeekSection opened={opened} /></InTab>
          <InTab part="glm"><GlmSection opened={opened} /></InTab>
          <InTab part="bailian"><BailianSection opened={opened} /></InTab>
        </SettingsPart>
      </FormRows>
    </Group>
  );
}

// "Translation and voice input": the translation service, then voice input, each a form row in one `FormRows`. Each says when a linked service provides it (SharedFrom).
const TRANSLATION_PARTS = ['translate', 'voice'];
export function TranslationGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="translation" title="Translation and voice input" onOpen={() => setOpened(count => count + 1)} request={request}>
      <FormRows keys={TRANSLATION_PARTS} request={request}>
        <InTab part="translate"><TranslateSection opened={opened} /></InTab>
        <InTab part="voice"><VoiceSection opened={opened} /></InTab>
      </FormRows>
    </Group>
  );
}

// "New sessions" (the old Claude group): the defaults of a new session, whether an interrupted session continues after a restart, the rules every device shares, the skills every device installs, and how they stand on the engine that
// serves the page (Agent skills, with its manual Install).
export function NewSessionsGroup({ state, request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="new-sessions" title="New sessions" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="agent-config"><SessionDefaultsSection opened={opened} /></InTab>
      <SettingsPart name="sessions" title="Sessions">
        <InTab part="restart-continue"><RestartContinueSection opened={opened} /></InTab>
        <InTab part="session-view"><SessionViewSection /></InTab>
      </SettingsPart>
      <SettingsPart
        name="rules-skills" title="Rules and skills on every device"
        hint={<><SharedRulesHint /><SkillsEverywhereHint /></>}
      >
        <InTab part="shared-rules"><SharedRulesSection state={state} opened={opened} /></InTab>
        <InTab part="agent-skills-wanted"><SkillsEverywhereSection opened={opened} /></InTab>
      </SettingsPart>
      <InTab part="agent-skills"><AgentSkillsSection opened={opened} /></InTab>
    </Group>
  );
}

// "Touch, sound and vibration": the vibration of the page's keys, the sound of the reminders of this page and the mouse handle's options. All are kept in this browser.
export function SoundGroup({ ui, request }) {
  const [prefs, setPrefs] = useState(() => (ui.actions.attentionPrefs ? ui.actions.attentionPrefs() : { sound: true }));
  return (
    <Group id="sound-vibration" title="Touch, sound and vibration" onOpen={() => { if (ui.actions.attentionPrefs) setPrefs(ui.actions.attentionPrefs()); }} request={request}>
      <InTab part="key-haptics"><KeyHapticsSection /></InTab>
      <InTab part="reminders"><Reminders ui={ui} prefs={prefs} setPrefs={setPrefs} /></InTab>
      <InTab part="mouse-handle"><MouseHandleSection /></InTab>
    </Group>
  );
}
