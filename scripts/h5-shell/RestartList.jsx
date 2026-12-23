// "Interrupted by the restart" ("The list and the reminder" in docs/design/terminals.md): one dense row per session the last restart cut off and that is
// not settled yet, with what happened to it, Open, and Continue where the server can type the prompt. A dialog on a computer, a bottom sheet on a phone.
// The rows, the reading and the actions are h5.js's (`state.restartList`); the words of a row are restart-recover.js's (`TARestart.rowParts`).
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Typography from '@mui/material/Typography';
import { BottomSheet } from './BottomSheet.jsx';
import { t } from './common.jsx';
import { TOUCH } from './theme.mjs';

const TITLE = 'Interrupted by the restart';
const BUTTON = { minWidth: 0, [TOUCH]: { minHeight: 44, minWidth: 44 } };

function Row({ row, ui }) {
  const words = TARestart; // eslint-disable-line no-undef -- the classic script restart-recover.js
  return (
    <ListItem className="h5-restart-row" data-key={row.key} data-outcome={row.outcome} disableGutters divider sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, py: 0.5, px: 2 }}>
      <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          {row.engine ? <Chip className="h5-restart-engine" size="small" label={row.engine} translate="no" sx={{ height: 20, typography: 'caption' }} /> : null}
          <Typography className="h5-restart-name" variant="body2" noWrap translate="no" sx={{ minWidth: 0 }}>{words.rowName(row)}</Typography>
        </Box>
        <Typography className="h5-restart-what" variant="caption" component="p" color="text.secondary">
          {words.rowParts(row).map((part, index) => <span key={part}>{index ? ' \u00B7 ' : ''}<span>{t(part)}</span></span>)}
        </Typography>
        {row.error ? <Typography className="h5-restart-error" variant="caption" component="p" color="error.main" role="alert">{t(row.error)}</Typography> : null}
      </Box>
      <Box sx={{ display: 'flex', flex: '0 0 auto', ml: 'auto' }}>
        <Button className="h5-restart-open" size="small" onClick={() => ui.actions.restartOpen(row.key)} sx={BUTTON}>{t('Open')}</Button>
        {words.canContinue(row) ? <Button className="h5-restart-continue" size="small" disabled={Boolean(row.busy)} onClick={() => ui.actions.restartContinue(row.key)} sx={BUTTON}>{t('Continue')}</Button> : null}
      </Box>
    </ListItem>
  );
}

export function RestartList({ state, ui }) {
  const list = state.restartList || {};
  const open = Boolean(list.open);
  const rows = list.rows || [];
  const close = () => ui.actions.closeRestartList();
  const canAll = rows.some(row => TARestart.canContinue(row) && !row.busy);
  const body = (
    <>
      {list.loading ? <LinearProgress aria-label={t('Loading')} /> : null}
      <List id="h5-restart-rows" dense disablePadding>
        {rows.map(row => <Row key={row.key} row={row} ui={ui} />)}
      </List>
      {(list.problems || []).map(problem => <Typography key={problem} className="h5-restart-problem" variant="caption" component="p" color="text.secondary" sx={{ px: 2, py: 0.5 }}>{t(problem)}</Typography>)}
      {!list.loading && !rows.length && !(list.problems || []).length ? <Typography id="h5-restart-empty" variant="body2" color="text.secondary" sx={{ px: 2, py: 2 }}>{t('Every interrupted session was opened or continued.')}</Typography> : null}
    </>
  );
  const actions = (
    <>
      <Button id="h5-restart-close" onClick={close} sx={BUTTON}>{t('Close')}</Button>
      {canAll ? <Button id="h5-restart-continue-all" onClick={() => ui.actions.restartContinueAll()} sx={BUTTON}>{t('Continue all')}</Button> : null}
    </>
  );
  if (state.wide) {
    return (
      <Dialog id="h5-restart-list" open={open} onClose={close} fullWidth maxWidth="sm" aria-labelledby="h5-restart-title">
        <DialogTitle id="h5-restart-title" variant="h6">{t(TITLE)}</DialogTitle>
        <DialogContent sx={{ px: 0, pb: 0 }}>{body}</DialogContent>
        <DialogActions>{actions}</DialogActions>
      </Dialog>
    );
  }
  return (
    <BottomSheet id="h5-restart-list" open={open} onClose={close} ModalProps={{ disableScrollLock: true }} slotProps={{ paper: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'h5-restart-title', sx: { maxHeight: '80dvh', display: 'flex', flexDirection: 'column' } } }}>
      <Typography id="h5-restart-title" variant="h6" component="h2" data-sheet-grip="" sx={{ px: 2, pt: 1, pb: 1 }}>{t(TITLE)}</Typography>
      <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>{body}</Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, px: 1, py: 0.5, pb: 'calc(4px + env(safe-area-inset-bottom))' }}>{actions}</Box>
    </BottomSheet>
  );
}
