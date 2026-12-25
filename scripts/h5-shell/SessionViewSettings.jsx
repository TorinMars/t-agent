import { useState } from 'react';
import { t } from './common.jsx';
import { ChoiceRow, RowAnchor } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { createViewMemory } from './view-switch.mjs';

// Settings → New sessions, "Claude sessions on this device open in" ("Each device remembers its view" in docs/design/claude-chat-page.md): the view of a
// session this device has no own record for. Kept in this browser; takes effect the next time a session is opened here.
const VIEWS = [['none', 'No preference'], ['terminal', 'Terminal'], ['chat', 'Chat']];

export function SessionViewSection() {
  const [memory] = useState(() => createViewMemory(window.TALocalKeys.storage()));
  const [value, setValue] = useState(() => memory.fallback() || 'none');
  return (
    <RowAnchor sec="session-view">
      <ChoiceRow
        id="h5-session-view" sec="session-view" title={t('Claude sessions on this device open in')} side={<ScopeLabel scope="device" follow={false} />}
        desc={t('A session you switched here before opens the way you chose for it.')} descId="h5-session-view-hint"
        value={value} options={VIEWS} save={next => { memory.setDefault(next); setValue(next); }}
      />
    </RowAnchor>
  );
}
