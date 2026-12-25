import { useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Box from '@mui/material/Box';
import { t } from './common.jsx';
import { Held } from './held-dialog.jsx';
import TextField from './TextField.jsx';
import { clockOf, laterChoices, localStamp } from './attention-model.mjs';

// Later ("Later and Undo" in docs/design/page-attention.md): a small menu of times for a reminder that is due, opened from the "Later" button of a row and
// from the Later action of the toast of a due reminder (`ui.actions.attentionLater`, state `attentionLater` { key, x, y, align, nonce }). The menu is
// drawn at a place of the screen, not under a button, because the toast it comes from goes away when the action runs. The choices are real clock times
// of this device worked out from now (`laterChoices`); "Pick a time…" opens the date and time dialog (`PickTimeDialog`, also used by quick add). A choice
// moves the reminder (ui.actions.attentionLaterTo): a one-off reminder moves its time, a recurring one is reminded again then and keeps its rule.

// The date and time dialog: the date and the time as the edit view's fields, in the one dialog pattern (Cancel first, a contained button for the form that
// saves). `initial`: the Date it opens at. `onPick(date)`: a time that lies ahead.
export function PickTimeDialog({ title, confirm, initial, onCancel, onPick, held, id = 'h5-attention-pick' }) {
  const [date, setDate] = useState(() => localStamp(initial).slice(0, 10));
  const [time, setTime] = useState(() => clockOf(initial));
  const picked = /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time) ? new Date(`${date}T${time}`) : null;
  const ahead = Boolean(picked) && Number.isFinite(picked.getTime()) && picked.getTime() > Date.now();
  return (
    <Dialog {...held} onClose={onCancel} fullWidth maxWidth="xs" id={id} aria-labelledby={`${id}-title`}>
      <Box component="form" onSubmit={event => { event.preventDefault(); if (ahead) onPick(picked); }}>
        <DialogTitle id={`${id}-title`}>{t(title)}</DialogTitle>
        <DialogContent sx={{ display: 'flex', gap: 2, pt: 1 }}>
          <TextField id={`${id}-date`} label={t('Date')} size="small" type="date" value={date} onChange={event => setDate(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ flex: '1 1 0' }} />
          <TextField
            id={`${id}-time`} label={t('Time')} size="small" type="time" value={time} onChange={event => setTime(event.target.value)} slotProps={{ inputLabel: { shrink: true } }}
            error={Boolean(picked) && !ahead} helperText={picked && !ahead ? t('Choose a time that has not passed') : undefined} sx={{ flex: '1 1 0' }}
          />
        </DialogContent>
        <DialogActions>
          <Button id={`${id}-cancel`} onClick={onCancel}>{t('Cancel')}</Button>
          <Button id={`${id}-confirm`} type="submit" variant="contained" disabled={!ahead}>{t(confirm)}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

const tomorrowAt = hour => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, 0, 0, 0); };

export function AttentionLater({ state, ui }) {
  const later = state.attentionLater || null;
  const nonce = later ? later.nonce : 0;
  const [picking, setPicking] = useState(false);
  useEffect(() => { setPicking(false); }, [nonce]);
  const choices = useMemo(() => laterChoices(new Date()), [nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => ui.actions.closeAttentionLater();
  const move = (key, at) => { close(); void ui.actions.attentionLaterTo(key, at); };
  return (
    <>
      {later ? <Menu
        id="h5-attention-later" open={!picking} onClose={close} anchorReference="anchorPosition" anchorPosition={{ top: later.y, left: later.x }}
        transformOrigin={{ vertical: 'top', horizontal: later.align === 'center' ? 'center' : 'right' }}
        slotProps={{ list: { 'aria-label': t('Later') } }}
      >
        {choices.map(choice => (
          <MenuItem key={choice.id} className="h5-attention-later-choice" data-choice={choice.id} onClick={() => move(later.key, choice.at)}>{`${t(choice.label)} · ${choice.time}`}</MenuItem>
        ))}
        <Divider />
        <MenuItem className="h5-attention-later-choice" data-choice="pick" onClick={() => setPicking(true)}>{t('Pick a time…')}</MenuItem>
      </Menu> : null}
      <Held value={picking ? later : null}>
        {(shown, held) => <PickTimeDialog title="Pick a time" confirm="Move" initial={tomorrowAt(9)} onCancel={close} onPick={at => move(shown.key, at)} held={held} id="h5-attention-later-pick" />}
      </Held>
    </>
  );
}
