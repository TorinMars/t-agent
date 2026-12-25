import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t, keep } from './common.jsx';
import { Feedback, Hint, failure, useFeedback } from './Form.jsx';
import { NoteRow, SettingRow, SettingsPart, SwitchSettingRow } from './SettingRows.jsx';
import { dense } from './theme.mjs';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Claude Code", a part of rows in a device's tab of Settings, Engines (`#h5-sec-claude-code`): T-Agent's own copy of Claude Code on the machine of the tab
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
    try { setStatus(await call('GET', BASE)); say(''); } catch (error) { say(failure(error), true); }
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
    try { setStatus(await call('POST', `${BASE}/install`)); say(''); } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  // Saved by the switch's row, which shows a refusal; the switch keeps what the server said last.
  const choose = async change => { setStatus(await call('PUT', BASE, change)); say(''); };
  const chip = claudeChip(status);
  const button = claudeButton(status);
  return (
    <SettingsPart
      sec="claude-code" title="Claude Code" aside={<ScopeLabel />}
      hint={<Hint>{remote
        ? t(`T-Agent’s own copy starts every session with the version it was checked with. It is installed on ${keep(name)}.`)
        : t('T-Agent’s own copy starts every session with the version it was checked with; nothing is downloaded before you press Install.')}</Hint>}
    >
      <Box id="h5-claude-code" aria-busy={status ? 'false' : 'true'}>
        {status ? (
          <>
            <SettingRow
              title={<Box component="span" id="h5-claude-code-chip" data-state={chip.label} sx={chip.tone === 'warning' ? { color: 'warning.main' } : chip.tone === 'success' ? { color: 'success.main' } : undefined}>{t(chip.label)}</Box>}
              desc={(
                <>
                  <span id="h5-claude-code-versions" translate="no">{`${t('Installed')}: ${status.installed_version || '–'} · ${t('Pinned')}: ${status.pinned}`}</span>
                  {status.system_path ? <>{' · '}<span id="h5-claude-code-system" translate="no">{`${t('On this computer')}: ${status.system_path}`}</span></> : null}
                </>
              )}
              error={status.state === 'failed' && status.error ? t(status.error) : ''} errorId="h5-claude-code-error"
              control={<Button id="h5-claude-code-install" disabled={busy || button.disabled} onClick={() => void install()} sx={{ whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t(button.label)}</Button>}
              extra={status.overridden || status.update === 'pending' ? (
                <>
                  {status.overridden ? <Hint id="h5-claude-code-overridden">{t('CLAUDE_PATH or CLAUDE_CONFIG_DIR is set for the server, so it uses that Claude Code and ignores this part.')}</Hint> : null}
                  {status.update === 'pending' ? <Hint id="h5-claude-code-pending">{t('T-Agent will update its copy to the pinned version by itself.')}</Hint> : null}
                </>
              ) : null}
            />
            <SwitchSettingRow
              key={`source:${opened}`} inputId="h5-claude-code-managed" title={t('Use T-Agent’s copy when it is installed')}
              checked={status.source === 'managed'} disabled={status.overridden} save={on => choose({ source: on ? 'managed' : 'system' })}
            />
            {status.auto_update === undefined ? null : ( // an engine of an earlier version has no such switch
              <SwitchSettingRow
                key={`auto:${opened}`} inputId="h5-claude-code-auto" title={t('Keep Claude Code up to date with T-Agent')}
                checked={status.auto_update} disabled={status.overridden} save={on => choose({ auto_update: on })}
              />
            )}
          </>
        ) : <NoteRow><Hint id="h5-claude-code-loading">{t('Loading…')}</Hint></NoteRow>}
        {feedback.message ? <NoteRow><Feedback id="h5-claude-code-feedback" feedback={feedback} /></NoteRow> : null}
      </Box>
    </SettingsPart>
  );
}
