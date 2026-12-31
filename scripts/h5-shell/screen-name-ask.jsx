// "Name this session": the dialog that asks for a name after Claude's `/clear` ("Asking for a name after /clear" in docs/design/terminals.md). The server puts a
// naming request on the terminal (`naming_requests` of the activity feed); h5.js opens this dialog when the page shows that terminal (a banner with "Name" when it
// shows another) and keeps `state.nameAsk` = { key, sourceKey, taskId, terminalId, taskTitle, engine, manual? }. `manual`: the person asked (a bare `/rename` in a chat), so the
// feed does not close it and "Cancel" sends nothing. "Name" is the terminal's ordinary rename
// (`ui.actions.nameAskSave`: PATCH …/terminals/:id, which also types /rename into Claude); Skip and Escape end the request without a name
// (`ui.actions.nameAskSkip`), and so does a press outside while the field is empty; typed text is kept from a press outside. (The tap that opens the dialog
// cannot count as one: MUI takes a backdrop click only when the press began on the backdrop.) The dialog follows "One dialog pattern" in docs/design/page-dialogs.md: a centred `xs` form, Skip first, Name contained.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';
import React, { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from './TextField.jsx';
import { DialogError, t } from './common.jsx';
import { Held } from './held-dialog.jsx';

// The same limit as the server's terminal titles (MAX_TERMINAL_TITLE in routes/terminal.js); the browser counts UTF-16 units like the server does.
export const NAME_MAX = 40;

export function NameAskDialog({ state, ui }) {
  return <Held value={state.nameAsk}>{(ask, held) => <Ask key={ask.key} ask={ask} ui={ui} held={held} />}</Held>;
}

function Ask({ ask, ui, held }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  useEffect(() => { const timer = setTimeout(() => field.current && field.current.focus(), 0); return () => clearTimeout(timer); }, []);
  const skip = () => { if (!busy) ui.actions.nameAskSkip(); };
  const save = async () => {
    if (busy) return;
    const name = value.trim();
    if (!name) { ui.actions.nameAskSkip(); return; } // an empty name is a skip
    setBusy(true);
    setError('');
    const answer = await ui.actions.nameAskSave(name); // closes the dialog when it worked
    if (answer && answer.error) { setError(answer.error); setBusy(false); }
  };
  return (
    <Dialog id="h5-name-ask" {...held} onClose={(event, reason) => { if (reason !== 'backdropClick' || !value.trim()) skip(); }} fullWidth maxWidth="xs" aria-labelledby="h5-name-ask-title" aria-busy={busy || undefined}
      sx={{ bottom: 'auto', height: 'var(--h5-height, 100%)' }}
      slotProps={{ ...held.slotProps, paper: { component: 'form', onSubmit: event => { event.preventDefault(); void save(); } } }}>
      <DialogTitle id="h5-name-ask-title">{t('Name this session')}</DialogTitle>
      <DialogContent>
        <DialogContentText id="h5-name-ask-text" variant="body2" sx={{ mb: ask.taskTitle ? 0.25 : 2 }}>
          {t(ask.manual ? 'Give this session a new name.' : 'The conversation was cleared. Give the new session a name.')}
        </DialogContentText>
        {ask.taskTitle ? (
          <DialogContentText id="h5-name-ask-task" variant="body2" color="text.secondary" translate="no" sx={{ mb: 2 }}>
            {ask.taskTitle}{ask.engine ? ` · ${ask.engine}` : ''}
          </DialogContentText>
        ) : null}
        <TextField id="h5-name-ask-input" name="session-name" size="small" fullWidth inputRef={field} value={value} disabled={busy}
          placeholder={t('Session name')} onChange={event => setValue(event.target.value)}
          slotProps={{ htmlInput: { maxLength: NAME_MAX, autoComplete: 'off', 'aria-label': t('Session name') } }} />
        {error ? <DialogError id="h5-name-ask-error">{error}</DialogError> : null}
      </DialogContent>
      <DialogActions>
        <Button id="h5-name-ask-skip" type="button" disabled={busy} onClick={skip} sx={{ minHeight: 44 }}>{t(ask.manual ? 'Cancel' : 'Skip')}</Button>
        <Button id="h5-name-ask-save" type="submit" variant="contained" disabled={busy} sx={{ minHeight: 44 }}>{t('Name')}</Button>
      </DialogActions>
    </Dialog>
  );
}
