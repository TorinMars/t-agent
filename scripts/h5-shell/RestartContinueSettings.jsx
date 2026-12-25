import { useEffect, useState } from 'react';
import { api, t } from './common.jsx';
import { Feedback, failure, useFeedback } from './Form.jsx';
import { RowAnchor, RowNotes, SwitchSettingRow } from './SettingRows.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';

// The switch "Continue interrupted sessions after a restart" (`#h5-sec-restart-continue`), in Settings → New sessions: after the service restarts, a Claude session whose turn was
// cut off continues by itself. A preference of the person, so one choice for every linked engine (settings sync group restart-continue), in the Shared tab. On by default.
// GET / PUT /api/restart-continue. See "Continuing an interrupted turn" in docs/design/terminals.md.
export function RestartContinueSection({ opened }) {
  const [enabled, setEnabled] = useState(null);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('restart-continue');
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/restart-continue').then(data => { setEnabled(!(data && data.enabled === false)); say(''); }, error => say(failure(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only
  const save = async on => {
    clearSync();
    const data = await api('PUT', '/api/restart-continue', { enabled: on });
    setEnabled(!(data && data.enabled === false));
    void track();
  };
  return (
    <RowAnchor sec="restart-continue">
      <SwitchSettingRow
        inputId="h5-restart-continue" title={t('Continue interrupted sessions after a restart')} titleId="h5-sec-restart-continue-title" checked={enabled !== false} disabled={enabled === null} save={save}
        desc={t('A turn cut off by a restart is continued. Sessions waiting for your answer are not.')}
        side={<ScopeLabel id="restart-continue" scope="shared" />} errorId="h5-restart-continue-error"
      />
      <RowNotes><Feedback id="h5-restart-continue-feedback" feedback={feedback} /><SyncNote id="h5-restart-continue-sync" note={synced} /></RowNotes>
    </RowAnchor>
  );
}
