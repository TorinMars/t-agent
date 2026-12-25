import { useMemo } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { Icon } from './Icons.jsx';
import { BottomSheet } from './BottomSheet.jsx';
import { ASK_RUN, RejectDialog, useRowActions } from './attention-actions.jsx';
import { needsTotal } from './attention-browser-requests.mjs';
import { keyOf } from './attention-model.mjs';
import { NEEDS_SIDE_WIDTH, NEEDS_STOPS, needsRows, workingCount } from './needs-model.mjs';
import { NeedsList, sessionFinder } from './NeedsList.jsx';
import { TOUCH } from './theme.mjs';

// The Needs you sheet ("The Needs you sheet" in docs/design/page-attention-needs.md): what needs the person, from T-Attention's data, without leaving the
// session. On a phone a bottom sheet with two stops (BottomSheet.jsx `stops`: half height, then full), opened by the shortcut with a hardware keyboard (a
// finger reaches the same rows on the T-Attention page, from the drawer's rail); on the wide layout a 400px side sheet from the right, opened by the shortcut (Cmd or
// Ctrl+Shift+Y) and by a click on the rail's Attention badge. Both draw the same header, list (NeedsList.jsx) and footer. Header: "Needs you" and the
// count (the number on the Attention badge), and "N working" which opens the T-Attention page. A row's buttons are T-Attention's own; the title opens the task
// there. Footer: New task. The state is the store's `needsOpen` (needs-sheet-state.mjs).
export function NeedsSheet({ state, ui }) {
  const open = Boolean(state.needsOpen);
  const attention = state.attention || {};
  const items = attention.items || [];
  const requests = Array.isArray(state.browserRequests) ? state.browserRequests : [];
  const wide = Boolean(state.wide);
  const engines = useMemo(() => (Array.isArray(attention.engines) && attention.engines.length ? attention.engines : [{ key: 'local', local: true, label: 'This machine', name: '' }]), [attention.engines]);
  const order = useMemo(() => engines.map(engine => engine.key), [engines]);
  const tags = useMemo(() => new Map(engines.map(engine => [engine.key, engine])), [engines]);
  const tagOf = engine => (engines.length > 1 ? tags.get(engine) || { key: engine, label: engine, name: '' } : null);
  const rows = useMemo(() => needsRows(items, { engines: order }), [items, order]);
  const count = needsTotal(attention.needs, requests); // the number of the Attention badge
  const working = useMemo(() => workingCount(items), [items]);
  const actions = useRowActions(ui);
  const sessionFor = sessionFinder(state);
  const close = () => ui.actions.closeNeeds();
  const reasonItem = actions.reasoning == null ? null : items.find(entry => keyOf(entry) === actions.reasoning);

  // The buttons of an ask (AskCard.jsx). Whatever leaves the sheet closes it first.
  const onAction = (row, id, event) => {
    if (id === 'open_session') {
      const session = sessionFor(row.item);
      if (!session) return;
      close();
      ui.actions.openRow(session.taskId, { kind: 'terminal', id: session.terminalId });
    } else if (id === 'later') {
      const box = event.currentTarget.getBoundingClientRect();
      ui.actions.attentionLater(row.key, { x: Math.round(box.right), y: Math.round(box.bottom), align: 'right' });
    } else if (id === 'retry') void actions.runNow(row.item);
    else if (id === 'send_back') actions.sendBack(row.item);
    else if (id === 'security') { close(); ui.actions.openSettings('access-devices'); }
    else if (id === 'sessions') {
      close();
      if (ui.actions.openRestartList) ui.actions.openRestartList(); else ui.actions.openAttention({ item: row.key });
    } else actions.run(row.item, ASK_RUN[id]);
  };
  const toAttention = item => { close(); ui.actions.openAttention(item ? { item } : {}); };
  const newTask = () => { close(); if (ui.actions.openNewTask) ui.actions.openNewTask(); };
  const header = (
    <Box component="header" data-sheet-grip="" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, minHeight: 56, pl: 2, pr: 0.5, borderBottom: 1, borderColor: 'divider' }}>
      <Typography id="h5-needs-title" variant="h6" component="h2" sx={{ flex: '0 1 auto', minWidth: 0 }} noWrap>{t('Needs you')}</Typography>
      <Box component="span" id="h5-needs-count" aria-label={t(count === 1 ? '1 item needs you' : `${count} items need you`)}
        sx={theme => ({ flex: '0 0 auto', minWidth: 24, height: 24, px: 0.75, boxSizing: 'border-box', borderRadius: '12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          bgcolor: alpha(theme.palette.warning.main, 0.24), color: 'warning.light', typography: 'caption', fontWeight: 600, fontVariantNumeric: 'tabular-nums' })}>{count}</Box>
      <Box sx={{ flex: '1 1 auto' }} />
      <Button id="h5-needs-working" onClick={() => toAttention(null)} endIcon={<Icon name="treeChevron" size={14} />} sx={{ flex: '0 0 auto', minHeight: 44, px: 1.5, whiteSpace: 'nowrap' }}>
        {working ? t(`${working} working`) : t('T-Attention')}
      </Button>
    </Box>
  );
  const body = (
    <Box id="h5-needs-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' }}>
      <NeedsList rows={rows} requests={requests} tagOf={tagOf} sessionFor={sessionFor} actions={actions} sources={state.sources} onAction={onAction} onDetails={toAttention} />
    </Box>
  );
  const footer = (
    <Box sx={{ display: 'flex', gap: 1, px: 2, py: 1.25, boxSizing: 'border-box' }}>
      <Button id="h5-needs-new-task" variant="outlined" color="primary" fullWidth startIcon={<Icon name="add" size={18} />} onClick={newTask} sx={{ minHeight: 40, [TOUCH]: { minHeight: 44 } }}>{t('New task')}</Button>
    </Box>
  );
  const dialog = <Held value={reasonItem}>{(item, held) => <RejectDialog key={keyOf(item)} item={item} sendBack={actions.sendingBack} onCancel={() => actions.setReasoning(null)} onReject={actions.submitReason} held={held} />}</Held>;

  if (wide) {
    return (
      <>
        <Drawer
          id="h5-needs-sheet" anchor="right" open={open} onClose={close} ModalProps={{ disableScrollLock: true }}
          slotProps={{ paper: { className: 'h5-needs-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'h5-needs-title', sx: { width: NEEDS_SIDE_WIDTH, maxWidth: '100vw', display: 'flex', flexDirection: 'column', overflow: 'hidden' } } }}
        >
          {header}
          {body}
          <Box sx={{ flex: '0 0 auto', borderTop: 1, borderColor: 'divider' }}>{footer}</Box>
        </Drawer>
        {dialog}
      </>
    );
  }
  return (
    <>
      <BottomSheet
        id="h5-needs-sheet" open={open} onClose={close} ModalProps={{ disableScrollLock: true }}
        stops={{ ...NEEDS_STOPS, footer }}
        slotProps={{ paper: { className: 'h5-needs-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'h5-needs-title' } }}
      >
        {header}
        {body}
      </BottomSheet>
      {dialog}
    </>
  );
}
