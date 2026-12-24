// One row of the recent sessions, drawn by the "Recent" tab of the task list (RecentList.jsx) and by the Recent sessions sheet (Switcher.jsx): the
// session's tile with its state dot, its name, the task's name, the device tag (a linked engine only) and backend tag and when it was last used (a short text, "5m"), all on
// one line; the state word is read out only (the dot shows it) ("Rows" in docs/design/session-switcher.md, "Recent tab" in docs/design/page-task-list.md). In the tab the row ends with the
// "..." menu (`recentMore`) and a tap opens the session; in the sheet (`sheet` given) the row ends with the "Remove from Recent" button (not on the current
// session) and `selected` marks the row that holds the keyboard selection.
import React, { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { BackendBadge } from './BackendBadge.jsx';
import { recentWhen } from './recent-rows.mjs';
import { shallowEqual } from './store.mjs';
import { CUT_FIRST, ONE_LINE_ROW, ON_ROW_CAPTION, TOUCH } from './theme.mjs';
import { countRender } from './use-store.mjs';
import {
  DeviceTag, HOVER_SX, REVEAL_SX, RenameRow, SELECTED_SX, STATE_WORDS, SessionKindIcon, VISUALLY_HIDDEN,
} from './TaskDrawer.jsx';
import { kindName, kindOfSession } from './session-kind.mjs';
import { quietWord, sessionLook } from './session-look.mjs';
import { StateSquare, TileState } from './SessionIndicator.jsx';

// A short word of the time column: its dictionary key says what it is short for, and English shows `english`.
const shortWord = (key, english) => { const word = t(key); return word === key ? english : word; };
const SHORT_UNITS = { 'min ago': ['minutes, short', 'm'], 'h ago': ['hours, short', 'h'], 'days ago': ['days, short', 'd'], yesterday: ['days, short', 'd'] };

// When a row was last used, as the two texts it takes: `when`, the short one that is drawn on every device ("now", "2m", "10h", "1d"; the shown session
// and "just now" are both "now", the row's highlight already marks the shown one), and `longWhen`, its tooltip and what a screen reader says ("Current",
// "2 min ago", "yesterday"; translated piece by piece: the number stays as it is). Both empty for an entry with no time.
export function whenTexts(row, now) {
  if (row.current) return { when: shortWord('now, short', 'now'), longWhen: t('Current') };
  const used = recentWhen(row.lastUsed, now);
  if (!used) return { when: '', longWhen: '' };
  const unit = SHORT_UNITS[used.word];
  return {
    when: unit ? `${used.count || 1}${shortWord(...unit)}` : shortWord('now, short', 'now'),
    longWhen: used.count ? `${used.count} ${t(used.word)}` : t(used.word),
  };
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

// The task's name of a computer's row is drawn only when about five characters of it fit (a name of five or fewer: the whole of it), else not at all.
// No measuring: the text sits after an empty first item of a wrapping one-line box and goes to the hidden second line when its minimum does not fit.
function taskFit(title) {
  const chars = Array.from(title);
  if (chars.length <= 5) return { flex: '0 0 auto' };
  const width = chars.slice(0, 5).reduce((sum, char) => sum + (char.codePointAt(0) > 0x2e7f ? 1 : 0.56), 0.8);
  return { flex: '1 1 0', minWidth: `${width.toFixed(2)}em` };
}
const FIT_SLOT = { flex: '1 1 0', minWidth: 0, height: 20, overflow: 'hidden', display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start', '&::before': { content: '""', height: 20 } };
const ROW_KEYS = ['key', 'ref', 'terminalId', 'agent', 'ui', 'backend', 'name', 'named', 'taskTitle', 'status', 'waiting', 'open', 'offline', 'current'];
const sameRow = (a, b) => a.ui === b.ui && a.when === b.when && a.compact === b.compact && a.longWhen === b.longWhen && a.rename === b.rename && a.sheet === b.sheet && a.selected === b.selected
  && ROW_KEYS.every(key => a.row[key] === b.row[key]) && (a.row.device === b.row.device || shallowEqual(a.row.device, b.row.device));

// One row, one line (ONE_LINE_ROW: 32px; 44px on a touch screen). It is drawn again only when what it shows changed, so one pushed activity draws one row.
// `sheet`: { onOpen(), onRemove() } in the sheet, else null (the tab). `selected`: the keyboard selection of the sheet.
export const RecentRow = React.memo(function RecentRow({ row, when, longWhen, ui, rename, sheet = null, selected = false, compact = false }) {
  countRender('RecentRow');
  const target = { kind: 'terminal', id: row.terminalId };
  if (rename) return <RenameRow menu={rename} ui={ui} row={row} />;
  const look = sessionLook(row);
  const state = t(row.offline ? 'Offline' : row.status === 'idle' ? quietWord(look) : STATE_WORDS[row.status] || 'Idle');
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
        component="button" className="h5-recent-main" data-chat={row.ui === 'chat' ? `${row.ref}|${row.terminalId}` : undefined} aria-current={row.current ? 'true' : undefined} selected={sheet ? false : row.current} tabIndex={sheet && !selected ? -1 : undefined}
        onClick={() => (sheet ? sheet.onOpen() : ui.actions.openRow(row.ref, target))}
        sx={{
          flex: '1 1 auto', minWidth: 0, minHeight: ONE_LINE_ROW.height, py: 0, pl: 1, pr: sheet ? 6 : 1, gap: 1, borderRadius: 2, textAlign: 'left',
          '&:hover, &.Mui-selected, &.Mui-selected:hover': { bgcolor: 'transparent' }, [TOUCH]: { minHeight: ONE_LINE_ROW.touchHeight, pr: 6 },
        }}
      >
        <SessionKindIcon agent={kindOfSession(row)} title={t(kindName(row) || 'Terminal')} size={ONE_LINE_ROW.tile}>
          <TileState look={look} />
        </SessionKindIcon>
        <Box component="span" sx={VISUALLY_HIDDEN}>{`${t(kindName(row) || 'Terminal')}, `}</Box>
        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}>
          <Box component="span" className="h5-recent-name" translate="no" sx={{ flex: '0 1 auto', minWidth: 0, typography: 'body2', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.named ? row.name : t(row.name)}</Box>
          {/* The task's name takes what the name leaves, so it is cut first; empty, it still pushes the tags and the time to the right. */}
          <Box component="span" sx={compact ? FIT_SLOT : CUT_FIRST.slot}>
            {row.taskTitle ? <Box component="span" className="h5-recent-task" translate="no" title={row.taskTitle} sx={{ ...ON_ROW_CAPTION, ...(compact ? { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: '20px', ...taskFit(row.taskTitle) } : CUT_FIRST.text), typography: 'caption', ...(compact ? { lineHeight: '20px' } : {}), color: 'text.secondary' }}>{row.taskTitle}</Box> : null}
          </Box>
          {/* Only a linked engine is named: a row without a tag is on this page's engine, and the room goes to the two names (the owner, 2026-12-23). */}
          {row.device && !row.device.local ? <DeviceTag device={row.device} /> : null}
          <BackendBadge backend={row.backend} />
          {/* One 30px column, in the tab also the room of the "⋯" that takes its place; the hidden long text below is the one that is read out. */}
          <Box component="span" className="h5-recent-when" aria-hidden="true" title={longWhen || undefined} sx={{ ...ON_ROW_CAPTION, flex: '0 0 auto', minWidth: 30, fontVariantNumeric: 'tabular-nums', textAlign: 'right', typography: 'caption', color: 'text.secondary', transition: 'opacity 120ms ease-out' }}>{when}</Box>
        </Box>
        {longWhen ? <Box component="span" className="h5-recent-ago" sx={VISUALLY_HIDDEN}>{`${longWhen}, `}</Box> : null}
        <Box component="span" className="h5-recent-state" sx={VISUALLY_HIDDEN}>{state}</Box>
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
          sx={{ position: 'absolute', right: 4, top: 'calc(50% - 14px)', p: 0.5, [TOUCH]: { top: 'calc(50% - 22px)', right: 0 } }}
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
      <StateSquare className="h5-next-state" look="need" aria-hidden="true" />
      <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body2', fontWeight: 500 }}>
        {t('Next session that needs you')}{' \u00b7 '}<Box component="span" translate="no">{name}</Box>
      </Box>
    </ListItemButton>
  );
}
