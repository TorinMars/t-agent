// Settings, Advanced, "Changes by agent sessions" ("tcli settings" in docs/design/agent-settings.md): what the agent sessions of the engine that serves the
// page changed with tcli, newest first, with Undo for a setting that was applied at once.
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import { api, t, tfill } from './common.jsx';
import { Feedback, Group, Hint, Section, failure, useFeedback, useOnOpen } from './Form.jsx';

const RESULTS = { started: 'Started: how it ended is not recorded', failed: 'Failed', denied: 'Denied', expired: 'No answer in time', cancelled: 'Cancelled', stale: 'The value changed meanwhile: nothing was changed' };

// A long value (shared rules) takes three lines in the list; the question before the change showed it whole.
const CLAMP = { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' };
// The two lines of one change: what it was, and when, by which session, on which engine and how it ended.
function lines(change) {
  const what = change.kind === 'setting'
    ? `${t(change.title)}: ${t(change.old_text)} → ${t(change.new_text)}`
    : `${t(change.title)}${change.subject ? `: ${change.subject}` : ''}`;
  // Where the person answered, when it was on the page of a linked engine ("Answering from a linked engine" in docs/design/agent-settings.md).
  const where = change.answered_on && change.answered_on.name;
  const answered = where ? tfill(change.result === 'denied' ? 'Denied on {1}' : 'Allowed on {1}', where) : '';
  const how = change.undone_at ? t('Undone') : RESULTS[change.result] && !(where && change.result === 'denied') ? t(RESULTS[change.result]) : '';
  return [what, [new Date(change.at).toLocaleString(), change.session, change.engine, answered, how].filter(Boolean).join(' · ')];
}

export function AgentChangesGroup({ request }) {
  const [opened, setOpened] = useState(0);
  const [changes, setChanges] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const load = async () => {
    try { setChanges((await api('GET', '/api/agent-changes?limit=50')).changes); }
    catch (error) { say(failure(error), true); }
  };
  useOnOpen(opened, load);
  const undo = async change => {
    setBusy(true);
    say('');
    try {
      await api('POST', `/api/agent-changes/${change.id}/undo`, {});
      await load();
      say('Undone');
    } catch (error) {
      say(error && error.data && error.data.error === 'CHANGED_SINCE' ? 'It was changed again since: nothing was undone' : failure(error), true);
    }
    setBusy(false);
  };
  return (
    <Group id="agent-changes" title="Changes by agent sessions" onOpen={() => { say(''); setOpened(count => count + 1); }} request={request}>
      <Section id="agent-history" title="">
        <Hint>{t('What agent sessions changed on this device with tcli. Secrets are never recorded.')}</Hint>
        {changes && !changes.length ? <Hint>{t('No changes yet')}</Hint> : null}
        {changes && changes.length ? (
          <List dense disablePadding className="h5-agent-changes">
            {changes.map(change => {
              const [primary, secondary] = lines(change);
              return (
                <ListItem key={change.id} divider disableGutters data-change-id={change.id} sx={{ gap: 1 }}>
                  <ListItemText primary={primary} secondary={secondary} sx={{ minWidth: 0, overflowWrap: 'anywhere' }} slotProps={{ primary: { sx: CLAMP } }} />
                  {change.undoable ? <Box sx={{ flex: '0 0 auto' }}><Button disabled={busy} onClick={() => void undo(change)}>{t('Undo')}</Button></Box> : null}
                </ListItem>
              );
            })}
          </List>
        ) : null}
        <Feedback id="h5-agent-changes-feedback" feedback={feedback} />
      </Section>
    </Group>
  );
}
