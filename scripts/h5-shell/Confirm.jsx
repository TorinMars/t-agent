// The one confirm dialog of the page ("One confirm dialog" in docs/design/page-dialogs.md). It replaces every browser confirm box: a script asks with
// `await ui.confirm({ title, body, confirmLabel, destructive })` (entry.jsx), the answer is true (confirmed) or false (cancelled, Escape, a press outside).
// The texts are given already translated. `ids` ({ dialog, className, title, text, cancel, accept }) lets a question that had a dialog of its own keep its names.
// Drawn at start (App.jsx), so a plain script such as h5.js can ask before any chunk is loaded.
import { useRef } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import { t } from './common.jsx';

// `state.confirm`: { id, title, body: { text, raw, lead }[], confirmLabel, cancelLabel, extraLabel, extraDestructive, destructive, ids } while a question is open (store.mjs). A body line that
// is user content (a session, task or token name, an address) has `raw` set: it is drawn with translate="no", after its `lead` words.
export function ConfirmDialog({ state, ui }) {
  const ask = state.confirm;
  const last = useRef(null);
  if (ask) last.current = ask; // the text stays while the dialog closes
  const shown = last.current;
  const ids = (shown && shown.ids) || {};
  const lines = shown ? shown.body : [];
  const answer = value => { if (ask) ui.answerConfirm(value, ask.id); }; // a late press while it closes answers nothing
  return (
    <Dialog id={ids.dialog || 'h5-confirm'} className={ids.className} sx={{ zIndex: theme => theme.zIndex.tooltip }} open={Boolean(ask)} onClose={() => answer(false)} fullWidth maxWidth="xs" aria-labelledby={ids.title || 'h5-confirm-title'} aria-describedby={lines.length ? ids.text || 'h5-confirm-body' : undefined}>
      <DialogTitle id={ids.title || 'h5-confirm-title'}>{shown ? shown.title : ''}</DialogTitle>
      {lines.length ? <DialogContent id={ids.text || 'h5-confirm-body'}>
        {lines.map((line, index) => (
          <DialogContentText key={index} variant="body2" sx={index ? { mt: 1 } : undefined} className="h5-confirm-line">
            {line.lead ? `${line.lead} ` : ''}{line.raw ? <span translate="no">{line.text}</span> : line.text}
          </DialogContentText>
        ))}
      </DialogContent> : null}
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        {/* A destructive question starts on Cancel, so a stray Enter does not delete anything. */}
        {/* A second way forward (`extraLabel`, a text button between Cancel and the accept button): "Pause them and delete" of a session with scheduled tasks. */}
        <Button id={ids.cancel || 'h5-confirm-cancel'} autoFocus={Boolean(shown && shown.destructive)} onClick={() => answer(false)}>{shown ? shown.cancelLabel : t('Cancel')}</Button>
        {shown && shown.extraLabel ? <Button id="h5-confirm-extra" data-track={shown.extraTrack || undefined} color={shown.extraDestructive ? 'error' : 'primary'} onClick={() => answer('extra')}>{shown.extraLabel}</Button> : null}
        <Button id={ids.accept || 'h5-confirm-accept'} color={shown && shown.destructive ? 'error' : 'primary'} autoFocus={Boolean(shown && !shown.destructive)} onClick={() => answer(true)}>{shown ? shown.confirmLabel : t('Confirm')}</Button>
      </DialogActions>
    </Dialog>
  );
}
