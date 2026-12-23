import { useState } from 'react';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { t } from './common.jsx';
import { Hint, Section } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { createViewMemory } from './view-switch.mjs';

// Settings → New sessions, "Claude sessions on this device open in" ("Each device remembers its view" in docs/design/claude-chat-page.md): the view of a
// session this device has no own record for. Kept in this browser; takes effect the next time a session is opened here.
export function SessionViewSection() {
  const [memory] = useState(() => createViewMemory(window.TALocalKeys.storage()));
  const [value, setValue] = useState(() => memory.fallback() || 'none');
  return (
    <Section id="session-view" title="Claude sessions on this device open in" aside={<ScopeLabel scope="device" follow={false} />}>
      <TextField id="h5-session-view" select size="small" fullWidth value={value} slotProps={{ htmlInput: { 'aria-label': t('Claude sessions on this device open in') } }}
        onChange={event => { setValue(event.target.value); memory.setDefault(event.target.value); }}>
        <MenuItem value="none">{t('No preference')}</MenuItem>
        <MenuItem value="terminal">{t('Terminal')}</MenuItem>
        <MenuItem value="chat">{t('Chat')}</MenuItem>
      </TextField>
      <Hint id="h5-session-view-hint">{t('A session you switched here before opens the way you chose for it.')}</Hint>
    </Section>
  );
}
