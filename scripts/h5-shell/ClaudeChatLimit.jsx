import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { errorText, t } from './common.jsx';
import { Feedback, Hint, Section, useFeedback } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Claude chat", a part of the Settings page "Engines" (`#h5-sec-claude-chat-limit`), next to "Claude Code": how many Claude chat sessions of the machine
// chosen in "Settings for" may keep a Claude process running at once ("Limits" in docs/design/claude-chat.md). GET and PUT /api/claude-chat-settings.
const BASE = '/api/claude-chat-settings';
const OUTDATED = ['DEVICE_SETTING_NOT_ALLOWED', 'DEVICE_SETTINGS_UNSUPPORTED'];

export function ClaudeChatLimitSection(props) {
  const device = useDeviceTarget();
  return <ClaudeChatLimit key={device.key} {...props} call={device.api} />;
}

function ClaudeChatLimit({ opened, call }) {
  const [saved, setSaved] = useState(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [feedback, say] = useFeedback();
  useEffect(() => {
    if (!opened) return;
    call('GET', BASE).then(answer => { setSaved(answer.max_live); setValue(String(answer.max_live)); say(''); })
      .catch(error => { if (OUTDATED.includes(error && error.message)) setOutdated(true); else say(`${t('Failed')}: ${errorText(error)}`, true); });
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page is opened
  const number = Number(value);
  const valid = Number.isInteger(number) && number >= 1 && number <= 32;
  const save = async event => {
    event.preventDefault();
    setBusy(true);
    try { const answer = await call('PUT', BASE, { max_live: number }); setSaved(answer.max_live); say(t('Saved')); }
    catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  return (
    <Section id="claude-chat-limit" title="Claude chat" aside={<ScopeLabel />}>
      <Hint>{t('How many Claude chat sessions may keep a Claude process running at once (each takes several hundred MB). Idle ones end first.')}</Hint>
      {outdated ? <Hint id="h5-claude-chat-limit-outdated">{t('Update that device to change this here.')}</Hint> : (
        <Box component="form" onSubmit={save} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <TextField id="h5-claude-chat-limit" type="number" size="small" label={t('Processes at once')} value={value} onChange={event => setValue(event.target.value)}
            disabled={saved === null || busy} error={value !== '' && !valid} sx={{ width: 160 }} slotProps={{ htmlInput: { min: 1, max: 32, inputMode: 'numeric' } }} />
          <Button id="h5-claude-chat-limit-save" type="submit" disabled={busy || !valid || number === saved}>{t('Save')}</Button>
        </Box>
      )}
      <Feedback id="h5-claude-chat-limit-feedback" feedback={feedback} />
    </Section>
  );
}
