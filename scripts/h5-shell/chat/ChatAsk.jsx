// The frame of the chat's history dialogs (docs/design/claude-chat-history.md): a dialog on a computer, a bottom sheet
// on a phone, with the title, the content and the actions at the bottom. And their radio rows.
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Radio from '@mui/material/Radio';
import { BottomSheet } from '../BottomSheet.jsx';
import { TOUCH } from '../theme.mjs';

export function ChatAsk({ sheet, title, onClose, actions, children, className }) {
  const id = `${className}-title`;
  const body = (
    <>
      <DialogTitle id={id}>{title}</DialogTitle>
      <DialogContent sx={{ px: 2, pb: 0.5 }}>{children}</DialogContent>
      <DialogActions sx={{ px: 1, pb: sheet ? 'calc(8px + env(safe-area-inset-bottom))' : 1 }}>{actions}</DialogActions>
    </>
  );
  if (sheet) {
    return (
      <BottomSheet open onClose={onClose} slotProps={{ paper: { className, role: 'dialog', 'aria-labelledby': id, sx: { maxHeight: '88dvh' } } }}>{body}</BottomSheet>
    );
  }
  return <Dialog open onClose={onClose} fullWidth maxWidth={false} aria-labelledby={id} slotProps={{ paper: { className, sx: { maxWidth: 480 } } }}>{body}</Dialog>;
}

export function RadioRow({ checked, disabled, label, note, onChange, value }) {
  return (
    <ButtonBase role="radio" aria-checked={checked} disabled={disabled} data-value={value} onClick={onChange}
      sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 1, width: '100%', minHeight: 32, textAlign: 'left', typography: 'body2', borderRadius: 1, '&.Mui-disabled': { opacity: 0.38 }, [TOUCH]: { minHeight: 44 } }}>
      <Radio size="small" checked={checked} tabIndex={-1} slotProps={{ input: { tabIndex: -1, 'aria-hidden': true } }} sx={{ p: 0 }} />
      <Box component="span">{label}</Box>
      {note ? <Box component="span" sx={{ ml: 'auto', pl: 1, fontSize: 12, color: 'text.disabled' }}>{note}</Box> : null}
    </ButtonBase>
  );
}
export const NOTE = { fontSize: 12, lineHeight: 1.5, color: 'text.disabled', my: 0.75 };
