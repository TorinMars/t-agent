import { useEffect, useState } from 'react';
import { api, errorText, t } from './common.jsx';
import { Feedback, Section, SwitchRow, useFeedback } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';

// The switch "Accept answers to requests from linked devices" (`#h5-sec-linked-answers`), in Settings → Account and security (Shared): whether the page of a linked
// engine may answer a request of an agent session that waits for the person. One choice for every linked engine (settings sync group linked-answers), on by
// default. GET / PUT /api/linked-answers. See "Answering from a linked engine" in docs/design/agent-settings.md.
export function LinkedAnswersSection({ opened }) {
  const [enabled, setEnabled] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('linked-answers');
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/linked-answers').then(data => setEnabled(!(data && data.enabled === false)), error => say(errorText(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only
  const change = async on => {
    setBusy(true);
    say('');
    clearSync();
    try {
      const data = await api('PUT', '/api/linked-answers', { enabled: on });
      setEnabled(!(data && data.enabled === false));
      void track();
    } catch (error) { say(errorText(error), true); } finally { setBusy(false); }
  };
  return (
    <Section id="linked-answers">
      <SwitchRow
        inputId="h5-linked-answers" label={t('Accept answers to requests from linked devices')} checked={enabled !== false} disabled={enabled === null || busy} onChange={on => void change(on)}
        secondary={t('A request of an agent session that waits for you can also be answered on the page of a linked device.')}
        aside={<ScopeLabel id="linked-answers" scope="shared" />}
      />
      <Feedback id="h5-linked-answers-feedback" feedback={feedback} />
      <SyncNote id="h5-linked-answers-sync" note={synced} />
    </Section>
  );
}
