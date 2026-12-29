// Settings, Advanced, "Changes by agent sessions" ("tcli settings" in docs/design/agent-settings.md): what the agent sessions of the engine that serves the
// page changed with tcli, newest first, one row each ("Lists of things" in docs/design/settings-rows.md), with Undo for a setting that was applied at
// once. The first rows show; "Show all" opens the rest in place.
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { api, t, tfill } from './common.jsx';
import { Feedback, Group, Hint, failure, useFeedback, useOnOpen } from './Form.jsx';
import { NoteRow, RowNotes, SettingsPart, ThingRow } from './SettingRows.jsx';
import { sinceWords, timeOf } from './ago.mjs';
import { dense } from './theme.mjs';

const RESULTS = { started: 'Started: how it ended is not recorded', 'waiting for the phone': 'Waiting for the phone', failed: 'Failed', denied: 'Denied', expired: 'No answer in time', cancelled: 'Cancelled', stale: 'The value changed meanwhile: nothing was changed' };

// A long value (shared rules) takes three lines in the list; the question before the change showed it whole.
const CLAMP = { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' };
// The rows shown before "Show all".
const FIRST = 10;
// The two lines of one change: what it was, and when (ago.mjs; the exact time as its title), by which session, on which engine and how it ended.
function lines(change) {
  const what = change.kind === 'setting' || change.kind === 'phone'
    ? `${change.kind === 'phone' ? `${change.phone}: ` : ''}${t(change.title)}: ${t(change.old_text)} → ${t(change.new_text)}`
    : `${t(change.title)}${change.subject ? `: ${change.subject}` : ''}`;
  // Where the person answered, when it was on the page of a linked engine ("Answering from a linked engine" in docs/design/agent-settings.md).
  const where = change.answered_on && change.answered_on.name;
  const answered = where ? tfill(change.result === 'denied' ? 'Denied on {1}' : 'Allowed on {1}', where) : '';
  const how = change.undone_at ? t('Undone') : RESULTS[change.result] && !(where && change.result === 'denied') ? t(RESULTS[change.result]) : '';
  const at = timeOf(change.at);
  const rest = [change.session, change.engine, answered, how].filter(Boolean).join(' · ');
  return [what, <span key="when" title={new Date(at).toLocaleString()}>{sinceWords(at, t)}</span>, rest];
}

export function AgentChangesGroup({ request }) {
  const [opened, setOpened] = useState(0);
  const [changes, setChanges] = useState(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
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
  const shown = changes ? (all ? changes : changes.slice(0, FIRST)) : [];
  // A list that could not be read says why in a row of its own; after that the answers (Undone, why not) go under the rows.
  const unread = changes === null && feedback.message;
  return (
    <Group id="agent-changes" title="Changes by agent sessions" onOpen={() => { say(''); setAll(false); setOpened(count => count + 1); }} request={request}>
      <SettingsPart sec="agent-history" title="Changes" hint={<Hint>{t('What agent sessions changed on this device with tcli. Secrets are never recorded.')}</Hint>}>
        {changes === null ? <NoteRow>{unread ? <Feedback id="h5-agent-changes-feedback" feedback={feedback} /> : <Hint>{t('Loading…')}</Hint>}</NoteRow> : null}
        {changes && !changes.length ? <NoteRow><Hint>{t('No changes yet')}</Hint></NoteRow> : null}
        {shown.length ? (
          <Box className="h5-agent-changes" sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            {shown.map(change => {
              const [what, when, rest] = lines(change);
              return (
                <ThingRow
                  key={change.id} data-change-id={change.id} nameProps={{ translate: undefined }}
                  name={<Box component="span" sx={CLAMP}>{what}</Box>}
                  desc={<>{when}{rest ? ` · ${rest}` : ''}</>}
                  actions={change.undoable ? <Button disabled={busy} onClick={() => void undo(change)} sx={{ whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t('Undo')}</Button> : null}
                />
              );
            })}
          </Box>
        ) : null}
        {changes && changes.length > FIRST && !all ? (
          <NoteRow tight><Button id="h5-agent-changes-all" aria-expanded="false" onClick={() => setAll(true)} sx={{ alignSelf: 'flex-start', ml: -1 }}>{t('Show all {1} changes').replace('{1}', String(changes.length))}</Button></NoteRow>
        ) : null}
        {unread ? null : <RowNotes><Feedback id="h5-agent-changes-feedback" feedback={feedback} /></RowNotes>}
      </SettingsPart>
    </Group>
  );
}
