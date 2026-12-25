import { useEffect, useState } from 'react';
import { api, t } from './common.jsx';
import { Feedback, failure, useFeedback } from './Form.jsx';
import { RowAnchor, RowNotes, SwitchSettingRow } from './SettingRows.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';

// The switch "Accept answers to requests from linked devices" (`#h5-sec-linked-answers`), in Settings → Account and security (Shared): whether the page of a linked
// engine may answer a request of an agent session that waits for the person. One choice for every linked engine (settings sync group linked-answers), on by
// default. GET / PUT /api/linked-answers. See "Answering from a linked engine" in docs/design/agent-settings.md.
export function LinkedAnswersSection({ opened }) {
  const [enabled, setEnabled] = useState(null);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('linked-answers');
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/linked-answers').then(data => setEnabled(!(data && data.enabled === false)), error => say(failure(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only
  const save = async on => {
    say('');
    clearSync();
    const data = await api('PUT', '/api/linked-answers', { enabled: on });
    setEnabled(!(data && data.enabled === false));
    void track();
  };
  return (
    <RowAnchor sec="linked-answers">
      <SwitchSettingRow
        inputId="h5-linked-answers" title={t('Accept answers to requests from linked devices')} titleId="h5-sec-linked-answers-title" checked={enabled !== false} disabled={enabled === null} save={save}
        desc={t('A request of an agent session that waits for you can also be answered on the page of a linked device.')}
        side={<ScopeLabel id="linked-answers" scope="shared" />}
      />
      <RowNotes>
        <Feedback id="h5-linked-answers-feedback" feedback={feedback} />
        <SyncNote id="h5-linked-answers-sync" note={synced} />
      </RowNotes>
    </RowAnchor>
  );
}
