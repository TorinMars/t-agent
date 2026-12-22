// One row of the recent sessions, drawn by the "Recent" tab of the task list (RecentList.jsx) and by the Recent sessions sheet (Switcher.jsx): the
// session's tile with its state dot, its name, when it was last used ("Current" for the shown one), and a line with the device tag, the task and the state
// word in the state's colour ("Rows" in docs/design/session-switcher.md, "Recent tab" in docs/design/page-task-list.md). In the tab the row ends with the
// "..." menu (`recentMore`) and a tap opens the session; in the sheet (`sheet` given) the row ends with the "Remove from Recent" button (not on the current
// session) and `selected` marks the row that holds the keyboard selection.
import React, { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { stateWord } from './session-state.mjs';
import { Icon } from './Icons.jsx';
import { BackendBadge } from './BackendBadge.jsx';
import { recentWhen } from './recent-rows.mjs';
import { shallowEqual } from './store.mjs';
import { TOUCH } from './theme.mjs';
import { countRender } from './use-store.mjs';
import {
  DOT_SX, DeviceTag, HOVER_SX, REVEAL_SX, RenameRow, SELECTED_SX, STATE_DOT, STATE_TEXT, STATE_WORDS, SessionKindIcon, VISUALLY_HIDDEN,
} from './TaskDrawer.jsx';
import { kindOfSession } from './session-kind.mjs';

const KIND_NAMES = { claude: 'Claude terminal', 'claude-chat': 'Claude chat', notebook: 'Shell notebook' };
// "Current", "2 min ago", "yesterday", ... (translated piece by piece: the number stays as it is).
export function whenText(row, now) {
  if (row.current) return t('Current');
  const when = recentWhen(row.lastUsed, now);
  if (!when) return '';
  return when.count ? `${when.count} ${t(when.word)}` : t(when.word);
}

// The time words are drawn again once a minute while the tab is shown (a row whose words did not change is not drawn again).
export function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const ROW_KEYS = ['key', 'ref', 'terminalId', 'agent', 'ui', 'backend', 'name', 'named', 'taskTitle', 'status', 'waiting', 'current'];
const sameRow = (a, b) => a.ui === b.ui && a.when === b.when && a.rename === b.rename && a.sheet === b.sheet && a.selected === b.selected
  && ROW_KEYS.every(key => a.row[key] === b.row[key]) && (a.row.device === b.row.device || shallowEqual(a.row.device, b.row.device));

// One row (about 56px; 64px on a touch screen). It is drawn again only when what it shows changed, so one pushed activity draws one row.
// `sheet`: { onOpen(), onRemove() } in the sheet, else null (the tab). `selected`: the keyboard selection of the sheet.
export const RecentRow = React.memo(function RecentRow({ row, when, ui, rename, sheet = null, selected = false }) {
  countRender('RecentRow');
  const target = { kind: 'terminal', id: row.terminalId };
  if (rename) return <RenameRow menu={rename} ui={ui} row={row} />;
  const state = t(stateWord(STATE_WORDS, row.status, row.waiting) || 'Idle');
  return (
    <Box
      component="li" className="h5-recent-row" data-key={row.key} data-status={row.status} data-waiting={row.waiting || undefined} data-current={row.current ? 'true' : undefined} data-selected={selected ? 'true' : undefined}
      sx={theme => ({
        position: 'relative', display: 'flex', alignItems: 'center', borderRadius: 2, ...((sheet ? selected : row.current) ? SELECTED_SX(theme) : {}), ...REVEAL_SX,
        // On a computer the "⋯" takes the place of the time while the pointer is over the row or the focus is in it.
        '@media (hover: hover)': { ...(row.current ? {} : HOVER_SX['@media (hover: hover)']), ...(sheet ? {} : { '&:hover .h5-recent-when': { opacity: 0 } }) },
        ...(sheet ? {} : { '&:has(:focus-visible) .h5-recent-when': { opacity: 0 } }),
        [TOUCH]: { '& .h5-recent-when': { opacity: 1 } },
      })}
    >
      <ListItemButton
        component="button" className="h5-recent-main" aria-current={row.current ? 'true' : undefined} selected={sheet ? false : row.current} tabIndex={sheet && !selected ? -1 : undefined}
        onClick={() => (sheet ? sheet.onOpen() : ui.actions.openRow(row.ref, target))}
        sx={{
          flex: '1 1 auto', minWidth: 0, minHeight: 56, py: 0.75, pl: 1.25, pr: 1, gap: 1.5, borderRadius: 2, textAlign: 'left',
          '&:hover, &.Mui-selected, &.Mui-selected:hover': { bgcolor: 'transparent' }, [TOUCH]: { minHeight: 64, pr: 6 }, ...(sheet ? { '&:hover': { bgcolor: 'transparent' }, pr: 6, [TOUCH]: { minHeight: 64, pr: 6 } } : {}),
        }}
      >
        <SessionKindIcon agent={kindOfSession(row)} title={t(KIND_NAMES[kindOfSession(row)] || 'Terminal')} size={32}>
          <Box component="span" className="h5-terminal-dot" sx={{ ...DOT_SX, position: 'absolute', right: -2, bottom: -2, width: 10, height: 10, bgcolor: STATE_DOT[row.status], boxShadow: theme => `0 0 0 2px ${theme.palette.background.paper}` }} />
        </SessionKindIcon>
        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          <Box component="span" sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}>
            <Box component="span" className="h5-recent-name" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body2', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.named ? row.name : t(row.name)}</Box>
            {when ? <Box component="span" className="h5-recent-when" sx={{ flex: '0 0 auto', typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap', transition: 'opacity 120ms ease-out' }}>{when}</Box> : null}
          </Box>
          <Box component="span" className="h5-recent-sub" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>
            <Box component="span" sx={VISUALLY_HIDDEN}>{`${t(KIND_NAMES[kindOfSession(row)] || 'Terminal')}, `}</Box>
            {row.device ? <DeviceTag device={row.device} /> : null}
            <BackendBadge backend={row.backend} />
            {row.taskTitle ? <Box component="span" className="h5-recent-task" translate="no" title={row.taskTitle} sx={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.taskTitle}</Box> : null}
            <Box component="span" className="h5-recent-state" sx={{ flex: '0 0 auto', color: STATE_TEXT[row.status] }}>{`· ${state}`}</Box>
          </Box>
        </Box>
      </ListItemButton>
      {sheet ? (
        row.current ? null : (
          <IconButton
            className="h5-recent-remove" size="small" tabIndex={-1} aria-label={t('Remove from Recent')} title={t('Remove from Recent')}
            onClick={event => { event.stopPropagation(); sheet.onRemove(); }}
            sx={{ position: 'absolute', right: 8, top: 'calc(50% - 16px)', width: 32, height: 32, p: 0.5, color: 'text.secondary', [TOUCH]: { top: 'calc(50% - 22px)', right: 4, width: 44, height: 44 } }}
          ><Icon name="close" size={18} /></IconButton>
        )
      ) : (
        <IconButton
          className="h5-recent-more h5-row-act" size="small" aria-label={t('Terminal actions')} title={t('Terminal actions')} aria-haspopup="menu"
          onClick={event => ui.actions.recentMore(row.ref, target, event.currentTarget)}
          sx={{ position: 'absolute', right: 4, top: 6, p: 0.5, [TOUCH]: { top: 'calc(50% - 22px)', right: 0 } }}
        ><Icon name="taskMore" size={20} /></IconButton>
      )}
    </Box>
  );
}, sameRow);

// The first row of the Recent list and of the Recent sessions sheet: the session that needs the person (the orange dot of the list). A tap opens it
// (`onOpen`). `id` / `className` let each place name it for its tests.
export function NextWaiting({ next, onOpen, id = 'h5-recent-next', className = 'h5-recent-next' }) {
  const name = next.name || t('Session');
  return (
    <ListItemButton
      component="button" id={id} className={className} onClick={onOpen}
      sx={{ width: '100%', minHeight: 48, gap: 1.5, px: 1.5, borderRadius: 2, textAlign: 'left', color: 'text.primary', bgcolor: theme => alpha(theme.palette.warning.main, 0.12), [TOUCH]: { minHeight: 56 } }}
    >
      <Box component="span" className="h5-terminal-dot" sx={{ ...DOT_SX, flex: '0 0 auto', width: 10, height: 10, bgcolor: STATE_DOT.waiting }} />
      <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body2', fontWeight: 500 }}>
        {t('Next session that needs you')}{' \u00b7 '}<Box component="span" translate="no">{name}</Box>
      </Box>
    </ListItemButton>
  );
}
