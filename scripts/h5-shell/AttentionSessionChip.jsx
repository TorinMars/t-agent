import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { DeviceTag } from './TaskDrawer.jsx';
import { Icon } from './Icons.jsx';
import { StateSquare } from './SessionIndicator.jsx';
import { sessionLook } from './session-look.mjs';

// The session chip of a row from a T-Agent session (`sessionOf`): the terminal glyph, the device tag of the task list (when it shows one), the
// session's name and its live state (the task list's border on a small square). Drawn inside the row's button, so the row's own accessible name tells what a tap does.
const STATE_LABEL = { running: 'Running', waiting: 'Needs you', idle: 'Idle' };
const WAIT_LABEL = { select: 'Needs selection', accept: 'Needs acceptance' }; // a session at a question (session-state.mjs WAITING_WORDS)
const AGENT_NAME = { claude: 'Claude', notebook: 'Notebook' };
export const sessionName = session => session.title || AGENT_NAME[session.agent] || t('Session');
export function SessionChip({ session, shown, dense = false }) {
  return (
    <Box
      component="span" className="h5-attention-session" data-terminal={session.terminalId} data-state={session.status || undefined} translate="no"
      sx={theme => ({
        flex: '0 1 auto', minWidth: 0, maxWidth: '100%', overflow: 'hidden', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', gap: 0.75, height: dense ? 20 : 24, pl: 0.75, pr: 1,
        borderRadius: '12px', bgcolor: alpha(theme.palette.primary.main, shown ? 0.24 : 0.12), color: shown ? 'primary.light' : 'primary.main', typography: 'caption', fontWeight: 500,
      })}
    >
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto' }}><Icon name="terminalKeyboard" size={14} /></Box>
      {session.device ? <DeviceTag device={session.device} /> : null}
      <Box component="span" className="h5-attention-session-name" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sessionName(session)}</Box>
      {session.status ? <StateSquare className="h5-attention-session-state" size={10} look={sessionLook(session)} data-state={session.status} data-waiting={session.waiting || undefined} title={t((session.status === 'waiting' && WAIT_LABEL[session.waiting]) || STATE_LABEL[session.status])} /> : null}
    </Box>
  );
}
