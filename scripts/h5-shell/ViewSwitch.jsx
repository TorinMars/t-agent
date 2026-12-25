// "Terminal" and "Chat", the two views of one Claude session ("One kind, two views" in docs/design/claude-chat-page.md): the control of the header
// (two words on a computer, one button on a phone), the bar over a session that runs the other way than this device asked, the "Switching to …"
// state and the question before a busy session is switched. What they do is view-switch.mjs.
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { named, t, keep } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { Icon } from './Icons.jsx';
import { overlay } from './overlay.mjs';
import { LAYER } from './theme.mjs';
import { useStore } from './use-store.mjs';

const TOUCH = 'html[data-input="touch"] &';
const SWITCH_TO = { chat: 'Switch to chat', terminal: 'Switch to terminal' };
const SWITCHING = { chat: 'Switching to chat…', terminal: 'Switching to terminal…' };
const other = view => (view === 'chat' ? 'terminal' : 'chat');
const reasonOf = off => (!off ? '' : off.code === 'CAPABILITY' ? t(`${keep(off.engine)} needs an update first`) : t(off.message));

// The control. `phone` (the first key of the tool row, drawn with `sx`): one button that shows the view it switches to; else (the header of the wide
// layout) the two views side by side, the current one selected.
export function ViewControl({ ui, phone = false, icons = false, sx }) {
  const state = useStore(ui, s => s.viewSwitch);
  const busy = useStore(ui, s => Boolean(s.viewBusy));
  if (!state) return null;
  const reason = reasonOf(state.off);
  const disabled = busy || Boolean(state.off);
  if (phone) {
    const to = other(state.view);
    const label = t(SWITCH_TO[to]);
    const full = reason ? `${label}: ${reason}` : label;
    return (
      <IconButton id="h5-view-toggle" data-view={state.view} aria-label={full} title={full} disabled={disabled} onClick={() => ui.actions.viewSwitch(to)} sx={sx}>
        <Icon name={to === 'chat' ? 'chatSession' : 'terminalKeyboard'} size={24} />
      </IconButton>
    );
  }
  return (
    <Box component="span" title={reason || undefined} sx={{ display: 'inline-flex', flex: '0 0 auto' }}>
      <ToggleButtonGroup id="h5-view-toggle" data-view={state.view} size="small" exclusive value={state.view} disabled={disabled} aria-label={t('View of this session')}
        onChange={(event, to) => { if (to) ui.actions.viewSwitch(to); }}
        sx={{ '& .MuiToggleButton-root': { height: 28, px: 1.25, py: 0, typography: 'caption', fontWeight: 500, textTransform: 'none', whiteSpace: 'nowrap' } }}>
        {[['terminal', 'Terminal', 'terminalKeyboard'], ['chat', 'Chat', 'chatSession']].map(([value, label, icon]) => (
          <ToggleButton key={value} value={value} {...(icons ? { 'aria-label': t(label), title: t(label) } : {})}>{icons ? <Icon name={icon} size={18} /> : t(label)}</ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

const BAR_TEXT = {
  wish: { terminal: 'This session runs in the terminal view.', chat: 'This session runs in the chat view.' },
  elsewhere: { terminal: 'Switched to terminal on another device.', chat: 'Switched to chat on another device.' },
  skipped: { terminal: 'Your last turn was cut off and was not continued. Tell Claude to continue when it is ready.' },
};

// Over the top of the terminal area: the slim bar, and while a switch runs, the whole area says so.
export function ViewOverlay({ ui }) {
  const state = useStore(ui, s => s.viewSwitch);
  const busy = useStore(ui, s => s.viewBusy);
  const bar = state && !busy ? state.bar : null;
  return (
    <>
      {bar ? (
        <Box id="h5-view-bar" role="status" data-kind={bar.kind} onMouseDown={event => event.preventDefault()}
          sx={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: LAYER.overHandle + 3, minHeight: 40, [TOUCH]: { minHeight: 66 }, pl: 1.5, pr: 0.5, display: 'flex', alignItems: 'center', gap: 1, bgcolor: 'background.paper', backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider' }}>
          <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body2', color: 'text.primary' }}>{t(BAR_TEXT[bar.kind][bar.view])}</Box>
          {bar.kind === 'skipped' ? null : (
            <Button id="h5-view-bar-switch" size="small" disabled={Boolean(state.off)} onClick={() => ui.actions.viewSwitch(other(bar.view))} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44 } }}>{t(SWITCH_TO[other(bar.view)])}</Button>
          )}
          <IconButton id="h5-view-bar-close" size="small" {...named(t('Dismiss'))} onClick={() => ui.actions.viewDismiss()} sx={{ flex: '0 0 auto', color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}>
            <Icon name="close" size={18} />
          </IconButton>
        </Box>
      ) : null}
      {busy ? (
        <Box id="h5-view-switching" role="status" sx={{ position: 'absolute', inset: 0, zIndex: LAYER.overHandle + 3 /* over "This terminal is in use on another device" (h5.css, +2) */, bgcolor: 'background.default', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <CircularProgress size={32} aria-hidden="true" />
          <Box sx={{ typography: 'body2', color: 'text.secondary' }}>{t(SWITCHING[busy.to])}</Box>
        </Box>
      ) : null}
    </>
  );
}

const CONSEQUENCE = {
  running: {
    chat: 'Claude is working in this session. Switching stops this turn; Claude then continues by itself in the chat.',
    terminal: 'Claude is working in this session. Switching stops this turn; Claude then continues by itself in the terminal.',
  },
  waiting: {
    chat: 'Claude is waiting for your answer. Switching closes that request; Claude asks again in the chat.',
    terminal: 'Claude is waiting for your answer. Switching closes that request; Claude asks again in the terminal.',
  },
  background: {
    chat: 'Claude has work running in the background. Switching stops it.',
    terminal: 'Claude has work running in the background. Switching stops it.',
  },
  unknown: {
    chat: 'T-Agent cannot tell whether Claude is working in this session. Switching stops a turn that is running.',
    terminal: 'T-Agent cannot tell whether Claude is working in this session. Switching stops a turn that is running.',
  },
};

// What happens to the messages that wait: back into the input box, which holds no attachment.
const waitingText = ({ queued, attached }) => {
  if (queued === 1) return attached ? '1 message that waits to be sent is put back into the input box, without its attachments.' : '1 message that waits to be sent is put back into the input box.';
  return attached ? `${queued} messages that wait to be sent are put back into the input box, without their attachments.` : `${queued} messages that wait to be sent are put back into the input box.`;
};

export function ViewDialog({ ui }) {
  const asked = useStore(ui, s => s.viewAsk);
  return <Held value={asked}>{(ask, held) => <ViewAskDialog ask={ask} ui={ui} held={held} />}</Held>;
}

function ViewAskDialog({ ask, ui, held }) {
  const to = ask.to;
  return (
    <Dialog id="h5-view-ask" {...held} onClose={() => ui.actions.viewCancel()} aria-labelledby="h5-view-ask-title" maxWidth="xs" fullWidth>
      <DialogTitle id="h5-view-ask-title">{t(to === 'chat' ? 'Switch to chat now?' : 'Switch to terminal now?')}</DialogTitle>
      <DialogContent>
        {ask.state ? <DialogContentText variant="body2">{t((CONSEQUENCE[ask.state] || CONSEQUENCE.unknown)[to])}</DialogContentText> : null}
        {ask.queued || ask.attached ? (
          <DialogContentText id="h5-view-ask-queued" variant="body2" sx={{ mt: ask.state ? 1 : 0 }}>
            {t(waitingText(ask))}
          </DialogContentText>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button id="h5-view-ask-cancel" disabled={ask.busy} onClick={() => ui.actions.viewCancel()} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Cancel')}</Button>
        <Button id="h5-view-ask-switch" disabled={ask.busy} onClick={() => ui.actions.viewConfirm()} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Switch')}</Button>
      </DialogActions>
    </Dialog>
  );
}
