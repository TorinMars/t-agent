// "Fan buttons": the dialog where the person chooses what each of the 13 slots of the handle's long-press fan does ("Customizable buttons" in
// docs/design/page-terminal-mouse-ball.md). Opened by the fan's "Customize buttons" button (`ui.actions.openFanButtons`, registered here while the handle is drawn). A
// bottom sheet (the shared `BottomSheet`) on a phone, a centred dialog on a computer, the one dialog pattern of docs/design/page-dialogs.md. The slots are listed
// as the fan has them, the inner arc then the outer arc, each with a select of every function the fan knows (15 for the 13 slots); the colour dot is the function's own group. A change
// takes effect at once and is kept in the shared page state (fan-layout.mjs `LAYOUT_KEY`), so every device and engine shows the same fan. "Restore defaults" clears it.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { BottomSheet } from './BottomSheet.jsx';
import { t, useShared } from './common.jsx';
import { FUNCTION_ITEMS } from './fan-items.mjs';
import { DEFAULT_LAYOUT, INNER, KEEP, LAYOUT_KEY, SLOTS, chooseFunction, parseLayout, serializeLayout, slotName } from './fan-layout.mjs';
import { writeShared } from './shared-store.mjs';
import { TOUCH } from './theme.mjs';

const TITLE_ID = 'h5-fan-buttons-title';

// A small dot in the colour of the function's group (`theme.handleFan`), the same colour its button has in the fan.
function Dot({ group }) {
  return <Box component="span" aria-hidden="true" sx={theme => ({ width: 10, height: 10, borderRadius: '50%', flex: 'none', bgcolor: theme.handleFan[group] })} />;
}

// One slot: its name and the select of the function it runs. The function of the Customize slot can only be exchanged for one that is in another slot, so the
// person always keeps the way back to this list.
function SlotRow({ slot, layout, touch }) {
  const { arc, index } = slotName(slot);
  const label = `${t(arc === 1 ? 'Inner arc' : 'Outer arc')} ${index}`;
  const current = layout[slot];
  return (
    <TextField select fullWidth size="small" id={`h5-fan-slot-${slot}`} label={label} value={current} data-slot={slot}
      onChange={event => writeShared(LAYOUT_KEY, serializeLayout(chooseFunction(layout, slot, event.target.value)))}
      slotProps={{
        select: { MenuProps: { slotProps: { paper: { sx: { maxHeight: 320 } } } }, SelectDisplayProps: { 'data-fan-slot': slot } },
        htmlInput: { 'aria-label': label },
      }}
      sx={{ '& .MuiInputBase-root': { minHeight: 44 }, '& .MuiSelect-select.MuiSelect-select.MuiInputBase-input': { minHeight: 44, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 1.5 } }}>
      {FUNCTION_ITEMS.map(item => {
        const at = layout.indexOf(item.id);
        const keepBlocked = current === KEEP && at < 0; // would take Customize buttons out of the fan
        return (
          <MenuItem key={item.id} value={item.id} disabled={keepBlocked} data-fan-function={item.id} sx={{ [TOUCH]: { minHeight: 44 }, gap: 1.5 }}>
            <Dot group={item.group} />
            <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
              {t(item.label)}
              {/* Touch input mode has no such button (fan-actions.mjs): the buttons after its slot move up. */}
              {touch && item.id === 'sessions' ? <Typography variant="caption" color="text.secondary" sx={{ display: 'block', whiteSpace: 'normal' }}>{t('Computer only: a phone has the Recent row')}</Typography> : null}
            </Box>
            {at >= 0 && at !== slot ? <Typography variant="caption" color="text.secondary">{`${t(slotName(at).arc === 1 ? 'Inner arc' : 'Outer arc')} ${slotName(at).index}`}</Typography> : null}
          </MenuItem>
        );
      })}
    </TextField>
  );
}

function Content({ layout, onRestore, onClose, phone, touch }) {
  const slots = Array.from({ length: SLOTS }, (_, slot) => slot);
  return (
    <>
      {phone ? (
        <Box data-sheet-grip="" sx={{ flex: '0 0 auto', px: 3, pt: 2.5, pb: 1 }}>
          <Typography id={TITLE_ID} variant="h6" component="h2">{t('Fan buttons')}</Typography>
        </Box>
      ) : <DialogTitle id={TITLE_ID}>{t('Fan buttons')}</DialogTitle>}
      <DialogContent dividers sx={phone ? { flex: '1 1 auto' } : undefined}>
        <DialogContentText variant="body2" sx={{ mb: 2 }}>{t('Choose what each button of the handle’s fan does. A function sits in one place: choosing one that is used elsewhere swaps the two.')}</DialogContentText>
        {/* A layout chosen before the function existed does not hold it: one line says that it is there to choose. */}
        {layout.includes('float') ? null : <DialogContentText id="h5-fan-buttons-new" variant="body2" sx={{ mb: 2 }}>{t('New: “Keys and tools” shows a floating window of keys and tools over the session. It is in no slot of your fan yet; choose it for a slot below.')}</DialogContentText>}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Typography variant="overline" color="text.secondary">{t('Inner arc')}</Typography>
          {slots.slice(0, INNER).map(slot => <SlotRow key={slot} slot={slot} layout={layout} touch={touch} />)}
          <Typography variant="overline" color="text.secondary" sx={{ mt: 1 }}>{t('Outer arc')}</Typography>
          {slots.slice(INNER).map(slot => <SlotRow key={slot} slot={slot} layout={layout} touch={touch} />)}
        </Box>
      </DialogContent>
      <DialogActions sx={phone ? { pb: 'calc(8px + env(safe-area-inset-bottom))' } : undefined}>
        <Button id="h5-fan-buttons-restore" onClick={onRestore} disabled={serializeLayout(layout) === null} sx={{ mr: 'auto', minHeight: 44 }}>{t('Restore defaults')}</Button>
        <Button id="h5-fan-buttons-close" onClick={onClose} sx={{ minHeight: 44 }}>{t('Close')}</Button>
      </DialogActions>
    </>
  );
}

export function FanButtons({ ui }) {
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery(theme => theme.breakpoints.down('sm'));
  const layout = parseLayout(useShared(LAYOUT_KEY)) || DEFAULT_LAYOUT;
  useEffect(() => {
    ui.actions.openFanButtons = () => setOpen(true);
    return () => { delete ui.actions.openFanButtons; };
  }, [ui]);
  const close = () => setOpen(false);
  const content = <Content layout={layout} phone={phone} touch={ui.get().input !== 'pointer'} onClose={close} onRestore={() => writeShared(LAYOUT_KEY, null)} />;
  if (phone) {
    return (
      <BottomSheet open={open} onClose={close} ModalProps={{ disableScrollLock: true }}
        slotProps={{ backdrop: { sx: { bgcolor: 'rgba(0, 0, 0, 0.32)' } }, paper: { id: 'h5-fan-buttons', 'data-layout': 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': TITLE_ID, sx: { maxHeight: '85vh', display: 'flex', flexDirection: 'column' } } }}>
        {content}
      </BottomSheet>
    );
  }
  return (
    <Dialog open={open} onClose={close} maxWidth="xs" fullWidth scroll="paper" slotProps={{ paper: { id: 'h5-fan-buttons', 'aria-labelledby': TITLE_ID } }}>
      {content}
    </Dialog>
  );
}
