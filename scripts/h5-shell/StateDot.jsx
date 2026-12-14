import Box from '@mui/material/Box';
import { useStore } from './use-store.mjs';
import { columnStatus } from './session-state.mjs';

// The state dot: the theme's success, warning and disabled colours (green 400, orange 400 and 38% white in the dark theme).
export const STATE_COLORS = { running: 'success.main', waiting: 'warning.main', idle: 'text.disabled' };
// The state of the session the single view shows (its page header's dot, Header.jsx): the same rule as a column's (`columnStatus`), on the terminal shown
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
export const Dot = ({ state, className }) => (
  <Box component="span" aria-hidden="true" className={className} data-state={state} sx={{ width: 8, height: 8, borderRadius: '50%', flex: '0 0 auto', bgcolor: STATE_COLORS[state] }} />
);
