import IconButton from '@mui/material/IconButton';
import { PulseBadge, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { needsTotal } from './attention-browser-requests.mjs';
import { menuMark } from './nav-model.mjs';
import { shallowEqual } from './store.mjs';
import { useStore } from './use-store.mjs';
import { waitingCount } from './waiting.mjs';

// The menu button of a phone, at the top left of the title row of every destination's page ("Phone drawer" in docs/design/page-navigation.md): it opens the
// navigation drawer (the rail and the task list). It is the one place where the drawer's counts show while the drawer is closed: the number of the other sessions
// that wait for the person, and when none waits but T-Attention has items that need the person, a dot in the same error colour; the name says both in words. The
// session page's header draws it as `#h5-open-tasks`; every other page's frame (TopLayer.jsx, AppSheet.jsx and the pages with a header of their own) puts this
// one there, with an id of its own, so no screen draws a menu button of its own.
const MARK = state => ({
  waiting: waitingCount(state.terminalActivity, state.shownTarget),
  needs: needsTotal(state.attention && state.attention.needs, state.browserRequests),
  open: Boolean(state.tasksOpen),
});
const BADGE_SX = { '& .MuiBadge-badge': { typography: 'caption', fontSize: 10, fontWeight: 500, height: 16, minWidth: 16, px: 0.5, pointerEvents: 'none' }, '& .MuiBadge-dot': { height: 8, minWidth: 8, px: 0 } };
const words = (count, one, many) => (count === 1 ? t(one) : t(many.replace('{1}', count)));

export function NavMenuButton({ ui = window.H5UI, id, className = '', size = 22, ...props }) {
  const state = useStore(ui, MARK, shallowEqual);
  const mark = menuMark(state);
  const said = [t('Tasks'),
    state.waiting > 0 ? words(state.waiting, '1 session needs you', '{1} sessions need you') : '',
    state.needs > 0 ? words(state.needs, '1 item needs you', '{1} items need you') : ''].filter(Boolean).join(', ');
  return (
    <IconButton id={id} className={`h5-nav-menu ${className}`.trim()} data-mark={mark.count ? 'count' : mark.dot ? 'dot' : 'none'} {...named(said)}
      aria-expanded={state.open} aria-haspopup="dialog" aria-controls="h5-tasks" onClick={() => ui.actions.openTasks()} {...props}>
      <PulseBadge className="h5-waiting-badge" variant={mark.dot ? 'dot' : 'standard'} badgeContent={mark.count} max={99} color="error" invisible={!mark.count && !mark.dot}
        overlap="circular" slotProps={{ badge: { 'aria-hidden': 'true' } }} sx={BADGE_SX}>
        <Icon name="menu" size={size} />
      </PulseBadge>
    </IconButton>
  );
}
