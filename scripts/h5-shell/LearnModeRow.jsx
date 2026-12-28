// The switch "English learning mode" among the settings of Learn ("English learning mode" in docs/design/claude-chat-page.md): the same choice as the
// row of a chat's More menu. Nothing is drawn while Learn is not there.
import { t } from './common.jsx';
import { SwitchRow } from './Form.jsx';
import { setLearnMode, useLearnMode } from './learn-mode.mjs';

export function LearnModeRow({ ui, inputId }) {
  const { available, on } = useLearnMode(ui);
  if (!available) return null;
  return (
    <SwitchRow
      inputId={inputId} className="h5-english-mode-row" label={t('English learning mode')} checked={on} onChange={setLearnMode}
      secondary={t('In a chat with Claude, the newest reply is marked for reading and the English you send is checked. An English coach answers, not Claude.')}
    />
  );
}
