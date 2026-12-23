import Box from '@mui/material/Box';
import { useStore } from './use-store.mjs';
import { columnStatus } from './session-state.mjs';
import { openIn, sessionLook } from './session-look.mjs';
import { TileState } from './SessionIndicator.jsx';
import { SessionKindIcon } from './TaskDrawer.jsx';
import { kindName, kindOfSession } from './session-kind.mjs';
import { t } from './common.jsx';
import { ONE_LINE_ROW } from './theme.mjs';

// The state of the session the single view shows (its page header's tile, Header.jsx): the same rule as a column's (`columnStatus`), on the terminal shown
// (`state.shownTarget`, h5.js). A string, so the header part that draws it is drawn again only when the state changes, not on every activity push.
const SHOWN_STATE = state => (state.shownTarget
  ? columnStatus({ target: state.shownTarget }, { activity: state.terminalActivity, items: state.attention && state.attention.items }).state
  : null);
export const useShownState = ui => useStore(ui, SHOWN_STATE);
// The kind of the question the shown session waits at ('select' | 'accept'), else null; a string too.
const SHOWN_KIND = state => (state.shownTarget
  ? columnStatus({ target: state.shownTarget }, { activity: state.terminalActivity, items: state.attention && state.attention.items }).kind
  : null);
export const useShownKind = ui => useStore(ui, SHOWN_KIND);
// Whether the shown session's process runs (the feed's `live`), for the green border of a session that runs nothing.
const SHOWN_OPEN = state => {
  const target = state.shownTarget;
  return Boolean(target && openIn((state.terminalLive || {})[target.sourceKey], target.taskId, target.terminalId));
};
export const useShownOpen = ui => useStore(ui, SHOWN_OPEN);
// The header's kind tile of the shown session, the same 20px tile as its row, with the border of its state. `agent`, `chat`: the session's kind.
export const HeaderTile = ({ state, open = false, agent, chat = false, className }) => {
  const row = { agent: agent || null, ...(chat ? { ui: 'chat' } : {}) };
  return (
    <Box component="span" className={className} data-state={state} sx={{ display: 'inline-flex', flex: '0 0 auto' }}>
      <SessionKindIcon agent={kindOfSession(row)} title={t(kindName(row) || 'Terminal')} size={ONE_LINE_ROW.tile}>
        <TileState look={sessionLook({ status: state, open })} />
      </SessionKindIcon>
    </Box>
  );
};
