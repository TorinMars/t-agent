import { useEffect, useState } from 'react';
import { api, errorText, t } from './common.jsx';
import { Feedback, Section, SwitchRow, useFeedback } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';

// The switch "English learning" (`#h5-sec-learn-enabled`), on the page of the Learn app, where it is the app's On switch (`label`, "The Settings home" in docs/design/apps-and-navigation.md): Learn and its
// reminders on or off for the person, on every linked engine and every device. One choice for every linked engine (settings sync group learn-enabled), so it is
// in the Shared tab. GET / PUT /api/learn/enabled; the page follows it at once through `ui.actions.setLearnEnabled` (the Learn destination goes from the rail and
// the bottom navigation, an open Learn page closes), other devices on their next read. See "English learning switch" in docs/design/learn-english-page.md.
export function LearnEnabledSection({ ui, opened, label = null }) {
  const [enabled, setEnabled] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('learn-enabled');
  useEffect(() => {
    if (!opened) return;
    api('GET', '/api/learn/enabled').then(data => setEnabled(!(data && data.enabled === false)), error => say(errorText(error), true));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only
  const change = async on => {
    setBusy(true);
    say('');
    clearSync();
    try {
      const data = await api('PUT', '/api/learn/enabled', { enabled: on });
      const now = !(data && data.enabled === false);
      setEnabled(now);
      if (ui && ui.actions && ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(now);
      void track();
    } catch (error) { say(errorText(error), true); } finally { setBusy(false); }
  };
  return (
    <Section id="learn-enabled">
      <SwitchRow
        inputId="h5-learn-enabled" label={label || t('English learning')} checked={enabled !== false} disabled={enabled === null || busy} onChange={on => void change(on)}
        secondary={t('Show Learn and its reminders on every device. Your progress is kept when it is off.')}
        aside={<ScopeLabel id="learn-enabled" scope="shared" />}
      />
      <Feedback id="h5-learn-enabled-feedback" feedback={feedback} />
      <SyncNote id="h5-learn-enabled-sync" note={synced} />
    </Section>
  );
}
