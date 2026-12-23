import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { Pill, errorText, t, keep } from './common.jsx';
import { Feedback, Hint, Section, useFeedback } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Claude Code", a part of the Settings group "Info" (`#h5-sec-claude-code`): T-Agent's own copy of Claude Code on the machine chosen in "Settings for"
// ("Claude Code of T-Agent" in docs/design/agent-homes.md). GET /api/claude-code says which version is installed and which `claude` the next session starts;
// Install / Update fetches the pinned version from npm in the background (the part asks again every 2 s until it is done); the switch chooses between that copy and
// the `claude` already on the computer, and a second one lets T-Agent update its copy by itself when the pinned version moves. A first install happens only
// when the person presses the button. Paths and versions are not translated.
const BASE = '/api/claude-code';
const POLL_MS = 2000;
const PRODUCT = 'Claude Code'; // a product name, shown as it is

// What the status chip says: { label, tone }.
export function claudeChip(status) {
  if (!status) return { label: 'Unknown', tone: 'default' };
  if (status.state === 'installing') return { label: 'Installing…', tone: 'default' };
  if (status.state === 'failed') return { label: 'Install failed', tone: 'warning' };
  if (status.overridden) return { label: 'Set by the operator', tone: 'default' };
  if (status.using === 'managed') return { label: 'Using T-Agent’s copy', tone: 'success' };
  if (status.using === 'system') return { label: 'Using the claude of this computer', tone: 'default' };
  return { label: 'Not installed', tone: 'warning' };
}

// What the button says and whether it can be pressed: { label, disabled }.
export function claudeButton(status) {
  if (!status) return { label: 'Install', disabled: true };
  if (status.state === 'installing') return { label: 'Installing…', disabled: true };
  if (!status.installed_version) return { label: 'Install', disabled: false };
  if (status.installed_version !== status.pinned) return { label: 'Update', disabled: false };
  return { label: 'Up to date', disabled: true };
}

export function ClaudeCodeSection(props) {
  const device = useDeviceTarget();
  return <ClaudeCodePart key={device.key} {...props} call={device.api} remote={device.remote} name={device.name} />;
}

function ClaudeCodePart({ opened, call, remote, name }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const load = async () => {
    try { setStatus(await call('GET', BASE)); say(''); } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened
  // An install takes a minute or more: ask again until the server says it is done.
  const installing = Boolean(status && status.state === 'installing');
  useEffect(() => {
    if (!installing) return undefined;
    const timer = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [installing]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const install = async () => {
    setBusy(true);
    try { setStatus(await call('POST', `${BASE}/install`)); say(''); } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  const choose = async change => {
    setBusy(true);
    try { setStatus(await call('PUT', BASE, change)); say(t('Saved')); } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  const chip = claudeChip(status);
  const button = claudeButton(status);
  return (
    <Section id="claude-code" title="Claude Code" aside={<ScopeLabel />}>
      <Hint>{remote
        ? t(`T-Agent can keep its own copy of Claude Code, so every session starts the version it was checked with. It is installed on ${keep(name)}.`)
        : t('T-Agent can keep its own copy of Claude Code, so every session starts the version it was checked with. Nothing is downloaded until you press Install.')}</Hint>
      <Box id="h5-claude-code" aria-busy={status ? 'false' : 'true'} sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, p: 1.5, borderRadius: 1, border: 1, borderColor: 'divider', minWidth: 0 }}>
        {status ? (
          <>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
              <Box component="span" translate="no" sx={{ typography: 'body2', fontWeight: 500 }}>{PRODUCT}</Box>
              <Pill id="h5-claude-code-chip" data-state={chip.label} label={t(chip.label)} tone={chip.tone} sx={{ whiteSpace: 'normal', height: 'auto', minHeight: 24, py: 0.25, textAlign: 'center' }} />
            </Box>
            <Typography id="h5-claude-code-versions" variant="body2" color="text.secondary" translate="no" sx={{ overflowWrap: 'anywhere' }}>
              {`${t('Installed')}: ${status.installed_version || '–'} · ${t('Pinned')}: ${status.pinned}`}
            </Typography>
            {status.system_path ? <Typography id="h5-claude-code-system" variant="caption" color="text.secondary" translate="no" sx={{ overflowWrap: 'anywhere' }}>{`${t('On this computer')}: ${status.system_path}`}</Typography> : null}
            {status.state === 'failed' && status.error ? <Typography id="h5-claude-code-error" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{t(status.error)}</Typography> : null}
            {status.overridden ? <Hint id="h5-claude-code-overridden">{t('CLAUDE_PATH or CLAUDE_CONFIG_DIR is set for the server, so it uses that Claude Code and ignores this part.')}</Hint> : null}
            <FormControlLabel
              sx={{ mx: 0 }}
              control={<Switch id="h5-claude-code-managed" checked={status.source === 'managed'} disabled={busy || status.overridden} onChange={event => void choose({ source: event.target.checked ? 'managed' : 'system' })} />}
              label={t('Use T-Agent’s copy when it is installed')}
            />
            {status.auto_update === undefined ? null : ( // an engine of an earlier version has no such switch
              <FormControlLabel
                sx={{ mx: 0 }}
                control={<Switch id="h5-claude-code-auto" checked={status.auto_update} disabled={busy || status.overridden} onChange={event => void choose({ auto_update: event.target.checked })} />}
                label={t('Keep Claude Code up to date with T-Agent')}
              />
            )}
            {status.update === 'pending' ? <Hint id="h5-claude-code-pending">{t('T-Agent will update its copy to the pinned version by itself.')}</Hint> : null}
            <Box>
              <Button id="h5-claude-code-install" disabled={busy || button.disabled} onClick={() => void install()}>{t(button.label)}</Button>
            </Box>
          </>
        ) : <Hint id="h5-claude-code-loading">{t('Loading…')}</Hint>}
      </Box>
      <Feedback id="h5-claude-code-feedback" feedback={feedback} />
    </Section>
  );
}
