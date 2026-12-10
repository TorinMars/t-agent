// The "Recent" tab of the task list ("Recent tab" in docs/design/page-task-list.md): the sessions this device used, most recent first, as one flat list:
// the same entries and order as the session switcher (h5.js `state.recent`, recent-sessions.mjs). Each row: the session's tile with its state dot, its
// name, when it was last used ("Current" for the shown one), and a line with the device tag, the task and the state word in the state's colour. A tap
// opens the session the way the task list and the switcher do (`ui.actions.openRow`); the "⋯" opens the menu of a session row (`recentMore`) with
// "Remove from Recent" (only the list changes), and Rename puts the rename field of the task list in place of the row. "Clear list" at the right of
// the caption empties the list except the shown session. The search field and the filter chips of the list apply here too (`filterRecent`), and
// the chips count the sessions of this list (`onCounts`). A lazy chunk of its own (screen-recent.jsx, lazy-screens.jsx `RecentScreen`), loaded when
// the tab is first reached, so the first screen does not carry it. The row itself is RecentRow.jsx, shared with the Recent sessions sheet (Switcher.jsx).
import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { columnStatus } from './columns.mjs';
import { filterRecent, recentCounts, recentRows } from './recent-rows.mjs';
import { NextWaiting, RecentRow, useMinute, whenText } from './RecentRow.jsx';
import { nextWaitingRow } from './waiting.mjs';
import { shallowEqual } from './store.mjs';
import { TOUCH } from './theme.mjs';
import { useStore } from './use-store.mjs';
import { useListMotion } from './list-motion.mjs';

const RECENT_MOTION = quiet => ({ rows: '.h5-recent-row[data-key]', key: el => el.dataset.key, quiet, scroller: '#h5-recent-list', strip: ['data-key', 'data-status', 'aria-current'] });
// What the tab reads; it is drawn only while the tab is shown (the By task tab reads none of it).
const RECENT = state => ({ recent: state.recent, shownTarget: state.shownTarget, taskList: state.taskList, activity: state.terminalActivity, attention: state.attention, waitSince: state.waitSince, waitNames: state.waitNames });

// The tab's list: its caption, the rows the search and the filters keep, or why there are none. Every recent session gets its task, device and state;
// the state is the header's and the switcher's rule (columns.mjs `columnStatus`: the activity feeds and the T-Attention items), so it follows the pushed
// activity with no request. `rename`: the menu while a session row is being renamed (its rename field takes the place of that row); `onCounts` gets
// { running, pending } for the chips whenever they change.
export function RecentList({ ui, query, filter, rename, onCounts }) {
  const state = useStore(ui, RECENT, shallowEqual);
  const now = useMinute();
  const items = state.attention && state.attention.items;
  const all = recentRows(state.recent, {
    shown: state.shownTarget, tasks: state.taskList && state.taskList.tasks,
    statusOf: entry => columnStatus({ target: entry }, { activity: state.activity, items }).state,
    kindOf: entry => columnStatus({ target: entry }, { activity: state.activity, items }).kind,
  });
  // "Next session that needs you · <name>" starts the list when a session other than the shown one waits: it opens the one that waited longest.
  const next = nextWaitingRow({ terminalActivity: state.activity, shownTarget: state.shownTarget, waitSince: state.waitSince, recent: state.recent, waitNames: state.waitNames });
  useEffect(() => { if (next && !next.name && ui.actions.nameWaiting) void ui.actions.nameWaiting(next); }, [next && next.key, next && next.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = recentCounts(all);
  useEffect(() => { onCounts(counts); }, [counts.running, counts.pending]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = filterRecent(all, query, filter);
  // A session that comes to the top, is removed or comes back moves the way the task list's rows do ("List motion" in docs/design/page-motion.md);
  // a search or a filter changes the list at once.
  const listRef = useRef(null);
  useListMotion(listRef, RECENT_MOTION(`${query}\n${filter}`));
  const total = all.length;
  const note = state.taskList && state.taskList.note;
  if (note && !total) return <Typography className="h5-list-note" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>{t(note)}</Typography>;
  if (!total) {
    return (
      <Box id="h5-recent-empty" sx={{ px: 3, py: 4, textAlign: 'center' }}>
        <Typography variant="subtitle2" component="p">{t('No recent sessions yet')}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('Sessions you open appear here, most recent first.')}</Typography>
      </Box>
    );
  }
  return (
    <>
      {next ? <NextWaiting next={next} onOpen={() => ui.actions.openRow(next.ref, { kind: 'terminal', id: next.terminalId })} /> : null}
      {/* "Clear list" empties the list except the shown session (h5.js `clearRecent`; a snackbar offers Undo). Only the list changes. */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 34, pl: 1.5, pr: 0, pt: 0.5, pb: 0.25 }}>
        <Typography id="h5-recent-caption" variant="caption" component="p" color="text.secondary" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Sessions you used, most recent first')}</Typography>
        {all.some(row => !row.current) ? (
          <Button id="h5-recent-clear" size="small" onClick={() => ui.actions.clearRecent()} sx={{ flex: '0 0 auto', minWidth: 0, px: 0.75, [TOUCH]: { minHeight: 44, px: 1 } }}>{t('Clear list')}</Button>
        ) : null}
      </Box>
      {rows.length ? (
        <Box component="ul" ref={listRef} aria-labelledby="h5-recent-caption" sx={{ position: 'relative', listStyle: 'none', m: 0, p: 0 }}>
          {rows.map(row => {
            const renaming = rename && rename.rename && rename.rename.task === row.ref && rename.rename.kind === 'terminal' && String(rename.rename.id) === row.terminalId ? rename : null;
            return <RecentRow key={row.key} row={row} when={whenText(row, now)} ui={ui} rename={renaming} />;
          })}
        </Box>
      ) : <Typography className="h5-list-note" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>{t('No matching sessions')}</Typography>}
    </>
  );
}
