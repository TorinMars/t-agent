import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Pill, api, confirmAsk, errorText, keep, t } from './common.jsx';
import { Feedback, useFeedback } from './Form.jsx';
import { copyText } from './copy-text.mjs';
import { BASE } from './attention-feed.mjs';
import PluginConfigForm from './PluginConfigForm.jsx';
import { TelegramSetup } from './NotifierSettings.jsx';
import AndroidPhones from './AndroidPhones.jsx';
import VscodeInstall from './VscodeInstall.jsx';
import { findPlugin, listenerActivity, listenerChips, loginCommand, modesSummary, normalizePlugins, notifierChips, notifierSummary, pageKey, setupSteps } from './plugins-model.mjs';
import { canUninstall, installAction, installSummary, showManualSteps } from './plugins-model.mjs';
import { PairingDialog } from './PairingDialog.jsx';
import { CoreLock } from './DeviceTarget.jsx';

// The parts of the plugin pages of the Plugin market (PluginPage.jsx, "The plugin page" in docs/design/plugin-market.md) that come from T-Attention's
// plugins: a listener's install on the engine that serves the page (with the pairing of another machine), a notifier's settings (Telegram's login, the
// Android phones, the manifest's form), and the VS Code block.
// Data: GET /api/attention/plugins (services/attention-plugins.js), read by the page. "local" in the answer is about the machine that runs this Client,
// not this browser. Plugin names, versions, descriptions and summaries are plugin content: not translated.

function Chips({ chips }) {
  if (!chips.length) return null;
  return (
    <Box component="span" className="h5-plugin-chips" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
      {chips.map(chip => <Pill key={chip.key} className="h5-plugin-chip" data-chip={chip.key} label={t(chip.label)} tone={chip.tone} />)}
    </Box>
  );
}

// One command with its Copy button; the command wraps on a phone and stays selectable by hand.
function Command({ id, text }) {
  const [copied, setCopied] = useState(false);
  const [feedback, say] = useFeedback();
  const copy = async () => {
    if (await copyText(text)) { setCopied(true); say(''); } else say('Could not copy. Select the text and copy it by hand', true);
  };
  return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1, borderRadius: 1, bgcolor: 'action.hover' }}>
        <Box component="code" id={id} translate="no" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body2', fontFamily: 'monospace', overflowWrap: 'anywhere', userSelect: 'all' }}>{text}</Box>
        <Button size="small" className="h5-plugin-copy" onClick={() => void copy()} sx={{ flex: '0 0 auto' }}>{copied ? t('Copied') : t('Copy')}</Button>
      </Box>
      <Feedback feedback={feedback} />
    </>
  );
}

// The name is the page's heading; the version goes under it.
const Version = ({ plugin }) => (plugin.version ? <Typography variant="caption" component="span" color="text.secondary" className="h5-plugin-version" translate="no">{plugin.version}</Typography> : null);

const Secondary = ({ children, className, translate }) => (
  <Typography variant="body2" color="text.secondary" className={className} translate={translate} sx={{ overflowWrap: 'anywhere' }}>{children}</Typography>
);

// The actions of an installable listener (claude): install / update the hooks on this machine, uninstall, and a pairing code for another one.
function ListenerActions({ listener, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [feedback, say] = useFeedback();
  const action = installAction(listener);
  const run = async kind => {
    if (kind === 'uninstall' && !await confirmAsk({ title: t('Remove the T-Attention hooks?'), body: [t('They are removed from the Claude settings file of T-Agent on this machine.'), t('The tokens stay; revoke them under CLI tokens.')], confirmLabel: t('Remove'), destructive: true })) return;
    setBusy(true);
    try {
      const result = await api('POST', `${BASE}/plugins/${encodeURIComponent(listener.name)}/${kind}`);
      say(kind === 'uninstall' ? t('The hooks were removed.') : installSummary(result, { t }));
      onChanged();
    } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  return (
    <Box className="h5-plugin-actions" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, mt: 0.5 }}>
      {listener.local.autoTerminal ? <Secondary className="h5-plugin-auto">{t('Connects automatically in T-Agent terminals')}</Secondary> : null}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {action ? <Button variant="contained" size="small" className="h5-plugin-install" disabled={busy} onClick={() => void run('install')}>{action === 'update' ? t('Update the hooks') : t('Install on this machine')}</Button> : null}
        <Button size="small" className="h5-plugin-pair" disabled={busy} onClick={() => setPairing(true)}>{t('Another machine…')}</Button>
        {canUninstall(listener) ? <Button size="small" className="h5-plugin-uninstall" disabled={busy} onClick={() => void run('uninstall')}>{t('Uninstall')}</Button> : null}
      </Box>
      <Feedback feedback={feedback} />
      <PairingDialog open={pairing} onClose={() => setPairing(false)} onPaired={onChanged} />
    </Box>
  );
}

// The listener on the engine that serves the page (the "This device" section of its page): its state, the install and the manual steps.
function ListenerPage({ listener, onChanged }) {
  const steps = showManualSteps(listener) ? setupSteps(listener) : { login: false, sync: false };
  const origin = typeof location !== 'undefined' ? location.origin : '';
  return (
    <>
      <Chips chips={listenerChips(listener)} />
      {listener.error ? <Typography variant="body2" color="error" className="h5-plugin-error" sx={{ overflowWrap: 'anywhere' }}>{t(listener.error)}</Typography> : null}
      {listener.local ? <Secondary className="h5-plugin-activity">{listenerActivity(listener, { t })}</Secondary> : null}
      {listener.local && listener.local.installable && !listener.error ? <ListenerActions listener={listener} onChanged={onChanged} /> : null}
      {listener.local && (steps.login || steps.sync) ? (
        <Box className="h5-plugin-steps" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, mt: 0.5 }}>
          <Secondary>{t('To use it on the machine that runs this Client:')}</Secondary>
          {steps.login ? (
            <>
              <Secondary>{t('1. Create a token under CLI tokens in Settings → Account and security.')}</Secondary>
              <Secondary>{t('2. Log in with it (put the token in place of <token>):')}</Secondary>
              <Command id={`h5-plugin-login-${listener.name}`} text={loginCommand(origin)} />
            </>
          ) : null}
          {steps.sync ? (
            <>
              <Secondary>{steps.login ? t('3. Run ta once, so the hooks are synced:') : t('Run ta once, so the hooks are synced:')}</Secondary>
              <Command id={`h5-plugin-sync-${listener.name}`} text="ta" />
            </>
          ) : null}
        </Box>
      ) : null}
    </>
  );
}

// A notifier's state and settings (the "Settings" section of its page).
function NotifierPage({ notifier, onChanged, onLogin, onRules }) {
  const modes = modesSummary(notifier.statuses, { t });
  return (
    <>
      <Chips chips={notifierChips(notifier)} />
      {notifier.error ? <Typography variant="body2" color="error" className="h5-plugin-error" sx={{ overflowWrap: 'anywhere' }}>{t(notifier.error)}</Typography> : null}
      {notifier.summary ? <Secondary className="h5-plugin-summary" translate="no">{notifierSummary(notifier.summary, { t, keep })}</Secondary> : null}
      {modes ? <Secondary className="h5-plugin-modes">{modes}</Secondary> : null}
      {/* The section the page draws itself (manifest `customUi`): Telegram's login, the phones of the Android app; the generic form follows it. */}
      {notifier.name === 'telegram' && notifier.loaded !== false ? <TelegramSetup onChanged={onChanged} onLogin={onLogin} /> : null}
      {notifier.name === 'android' && notifier.loaded !== false ? <AndroidPhones /> : null}
      {notifier.loaded !== false ? <PluginConfigForm notifier={notifier} onChanged={onChanged} onRules={onRules} /> : null}
    </>
  );
}

// The VS Code block of a plugin of kind `vscode` on the engine that serves the page: the status line, "Install into VS Code" and its dialog (VscodeInstall.jsx).
export function VscodeBlock({ entry, stamp, onChanged }) {
  return (
    <Box className="h5-vscode-block" sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.25 }}>
      <VscodeInstall entry={entry} stamp={stamp} row onChanged={onChanged} />
    </Box>
  );
}

// What a notifier's page shows in its Settings section: its own form (Telegram's login, the Android phones, the manifest settings).
export function NotifierSettings({ notifier, onChanged, onLogin, onRules }) {
  return <CoreLock part={notifier.name === 'telegram' ? 'telegram' : 'notifier-plugins'} note><NotifierPage notifier={notifier} onChanged={onChanged} onLogin={onLogin} onRules={onRules} /></CoreLock>;
}
export { ListenerPage, NotifierPage, Chips, Version, Secondary, findPlugin, normalizePlugins, pageKey };
