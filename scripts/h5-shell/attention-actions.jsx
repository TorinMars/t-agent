import { useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import { api, errorText, t } from './common.jsx';
import { Field } from './Form.jsx';
import { applyChange, engineOf, keyOf, rollbackItems, tagItem, thenOf } from './attention-model.mjs';
import { baseOf } from './attention-feed.mjs';
import { normalizeRun } from './attention-runs.mjs';
import { requestKey, sendAnswer } from './attention-browser-requests.mjs';
import { reasonBody, rejectBody } from './attention-undo.mjs';
import { itemText } from './keep.mjs';

// The row buttons of T-Attention that the T-Attention panel (Attention.jsx) and the Needs you sheet (NeedsSheet.jsx) share, so a button does the same in both
// places ("The Needs you sheet" in docs/design/page-attention-needs.md): Confirm (Review -> Done, with the notice and Undo), Reject (Review -> Working with the note
// "Rejected", the notice offers "Add a reason" and Undo), Handled (Needs you -> Working with a note), Mark as done and Mark as not done; and the answer of a
// browser request. One request at a time per task, the change is drawn at once and put back when it fails.

// The reason of a Reject ("Reject in one tap" in docs/design/page-attention.md): Reject sends at once with no reason, and the notice's "Add a reason" opens
// this form, which adds the reason as one more note of the task ("Rejected: <reason>"). A small form in the one dialog pattern: Enter saves, Escape and
// Cancel leave the task as it is. "Send back…" of an ask opens the same form first (`sendBack`), where the reason may stay empty.
export function RejectDialog({ item, onCancel, onReject, held, sendBack = false }) {
  const [reason, setReason] = useState('');
  return (
    <Dialog {...held} onClose={onCancel} fullWidth maxWidth="xs" aria-labelledby="h5-attention-reject-title" id="h5-attention-reject">
      <Box component="form" onSubmit={event => { event.preventDefault(); if (sendBack || reason.trim()) onReject(reason.trim()); }}>
        <DialogTitle id="h5-attention-reject-title">{t(sendBack ? 'Send back' : 'Add a reason')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <DialogContentText variant="body2" translate="no" sx={{ color: 'text.primary' }}>{itemText(item, item.title, t)}</DialogContentText>
          <Box sx={{ mt: 1 }}><Field id="h5-attention-reject-reason" label={sendBack ? 'What should change? (optional)' : 'Reason'} value={reason} onChange={event => setReason(event.target.value)} autoFocus htmlInput={{ maxLength: 400 }} /></Box>
        </DialogContent>
        <DialogActions>
          <Button id="h5-attention-reject-cancel" onClick={onCancel}>{t('Cancel')}</Button>
          <Button id="h5-attention-reject-confirm" type="submit" disabled={!sendBack && !reason.trim()}>{t(sendBack ? 'Send back' : 'Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

// The actions of an ask that change the task's status, by the name `run` takes.
export const ASK_RUN = Object.freeze({ confirm: 'Confirm', handled: 'Handled', done: 'Mark as done' });

// The state and the requests of the row buttons. `onAddReason(key)`: called before the reason dialog is asked for (the panel opens itself when it was closed
// meanwhile). -> { busy, begin, optimistic, send, run, reasoning, setReasoning, submitReason, answerRequest, answeringOf }
//   busy / begin(key): the keys with a request on its way (a Set, drawn) and the way to start one (null while one is on its way: one at a time per task;
//     otherwise the function that ends it);
//   optimistic(make, run, failure): a change drawn at once; send(key, body, after): one status change of a task;
//   run(entry, name): the buttons above, true when `name` is one of them;
//   reasoning / setReasoning / submitReason(text): the task whose Reject gets a reason (the key), and the request that adds it;
//   answerRequest(request, answer) / answeringOf(request): the answer of a browser request on its way, one at a time per request.
export function useRowActions(ui, { onAddReason = null } = {}) {
  const [busy, setBusy] = useState(() => new Set());
  const busyRef = useRef(new Set());
  const [reasoning, setReason] = useState(null);
  const [sendingBack, setSendingBack] = useState(false); // the dialog sends the task back with its reason, else it adds a reason to one sent back
  const setReasoning = key => { setSendingBack(false); setReason(key); };
  const [answering, setAnswering] = useState(() => new Set());
  const answeringRef = useRef(new Set());
  const now = () => (ui.get().attention && ui.get().attention.items) || [];
  const begin = key => {
    if (busyRef.current.has(key)) return null;
    busyRef.current.add(key);
    setBusy(new Set(busyRef.current));
    return () => { busyRef.current.delete(key); setBusy(new Set(busyRef.current)); };
  };
  // A change drawn at once: `make` turns the list into the one shown until the answer; a failure puts the touched tasks back and says why.
  const optimistic = async (make, request, failure) => {
    const before = now();
    const shown = make(before);
    if (shown) ui.actions.attentionShow(shown);
    try { return await request(); }
    catch (error) {
      if (shown) ui.actions.attentionShow(rollbackItems(now(), before, shown));
      ui.notify(`${t(failure)}: ${errorText(error)}`, 'error');
      return null;
    }
  };
  // The row buttons: Confirm (Review -> Done), Reject (Review -> Working, with a note), Handled (Needs you -> Working, with a note). One request at a time.
  // `key`: the item's key (ids repeat between engines); the request goes to its engine.
  // `after(before, answer)`: what to do once the engine answered (a notice with Undo); `before` is the task as it was before the change was drawn.
  const send = async (key, body, after = null) => {
    const end = begin(key);
    if (!end) return;
    const before = now().find(entry => keyOf(entry) === key) || null;
    try {
      const answer = await optimistic(
        list => list.map(entry => (keyOf(entry) === key ? { ...entry, status: body.status, ...(body.attention_reason === null ? { attention_reason: null } : {}) } : entry)),
        () => ui.actions.attentionUpdate(key, body), 'Could not update the task',
      );
      if (answer && before && after) after(before, answer);
    } finally { end(); }
  };
  const addReason = key => { if (onAddReason) onAddReason(key); setReasoning(key); };
  const run = (entry, name) => {
    const key = keyOf(entry);
    if (name === 'Confirm' || name === 'Mark as done') void send(key, { status: 'done' }, ui.actions.attentionAnnounceDone);
    else if (name === 'Mark as not done') void send(key, { status: 'todo' });
    else if (name === 'Handled') void send(key, { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Handled' } });
    else if (name === 'Reject') void send(key, rejectBody(''), before => ui.actions.attentionAnnounceReject(before, addReason)); // at once; the notice offers a reason and Undo
    else return false;
    return true;
  };
  // "Send now" of a prompt task whose session was busy at its time, "Run again" of a failed script: POST <engine>/:id/run-now on the item's own
  // engine (409 SESSION_BUSY when the session is still busy; the server's message says so). The answer's item, when there is one, replaces the row;
  // the stream brings it too.
  const runNow = async entry => {
    const key = keyOf(entry);
    const end = begin(key);
    if (!end) return;
    const engine = engineOf(entry);
    try {
      const data = await api('POST', `${baseOf(engine)}/${encodeURIComponent(entry.id)}/run-now`, {});
      const raw = data && data.item ? data.item : data && data.id != null ? data : null;
      if (raw) ui.actions.attentionShow(applyChange(now(), { kind: 'updated', item: tagItem(raw, engine) }));
      // The Runs section of an open edit view of this task reads its records again (`run`: the record of this run, when the engine sent one).
      window.dispatchEvent(new CustomEvent('h5-attention-run-now', { detail: { key, run: data && data.run ? normalizeRun(data.run) : null } }));
      const script = thenOf(entry).kind === 'script';
      ui.notify(t(script ? 'The script runs again' : 'Prompt sent'), 'success');
    } catch (error) {
      window.dispatchEvent(new CustomEvent('h5-attention-run-now', { detail: { key, run: null } })); // a refused run may still be recorded (busy)
      ui.notify(`${t(thenOf(entry).kind === 'script' ? 'Could not run the script' : 'Could not send the prompt')}: ${errorText(error)}`, 'error');
    } finally { end(); }
  };
  // "Send back…" of an ask: the reason is asked for first.
  const sendBack = entry => { setSendingBack(true); setReason(keyOf(entry)); };
  const submitReason = async text => {
    const key = reasoning;
    const back = sendingBack;
    setReasoning(null);
    if (key == null) return;
    if (back) { void send(key, rejectBody(text), before => ui.actions.attentionAnnounceReject(before)); return; }
    try { await ui.actions.attentionUpdate(key, reasonBody(text)); ui.notify(t('Reason added'), 'success'); }
    catch (error) { ui.notify(`${t('Could not update the task')}: ${errorText(error)}`, 'error'); }
  };
  const answerRequest = async (request, answer) => {
    const key = requestKey(request);
    if (answeringRef.current.has(key)) return;
    answeringRef.current.add(key);
    setAnswering(new Set(answeringRef.current));
    try { await sendAnswer(ui, request, answer, { api, t }); }
    finally { answeringRef.current.delete(key); setAnswering(new Set(answeringRef.current)); }
  };
  const answeringOf = request => answering.has(requestKey(request));
  return { busy, busyRef, begin, optimistic, send, run, reasoning, setReasoning, sendingBack, sendBack, runNow, submitReason, answerRequest, answeringOf };
}
