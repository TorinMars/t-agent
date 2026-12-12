import { useEffect, useState } from 'react';
import { api, errorText, t } from './common.jsx';
import { Feedback, Section, SwitchRow, useFeedback } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';

// The switch "Continue interrupted sessions after a restart" (`#h5-sec-restart-continue`), in Settings → New sessions: after the service restarts, a Claude session whose turn was
// cut off continues by itself. A preference of the person, so one choice for every linked engine (settings sync group restart-continue), in the Shared tab. On by default.
// GET / PUT /api/restart-continue. See "Continuing an interrupted turn" in docs/design/terminals.md.
export function RestartContinueSection({ opened }) {
  const [enabled, setEnabled] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('restart-continue');
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/restart-continue').then(data => setEnabled(!(data && data.enabled === false)), error => say(errorText(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only
  const change = async on => {
    setBusy(true);
    say('');
    clearSync();
    try {
      const data = await api('PUT', '/api/restart-continue', { enabled: on });
      setEnabled(!(data && data.enabled === false));
      void track();
    } catch (error) { say(errorText(error), true); } finally { setBusy(false); }
  };
  return (
    <Section id="restart-continue">
      <SwitchRow
        inputId="h5-restart-continue" label={t('Continue interrupted sessions after a restart')} checked={enabled !== false} disabled={enabled === null || busy} onChange={on => void change(on)}
        secondary={t('When the service restarts in the middle of a Claude turn, the session is resumed and told to continue. Sessions that wait for your answer are not continued.')}
        aside={<ScopeLabel id="restart-continue" scope="shared" />}
      />
      <Feedback id="h5-restart-continue-feedback" feedback={feedback} />
      <SyncNote id="h5-restart-continue-sync" note={synced} />
    </Section>
  );
}
