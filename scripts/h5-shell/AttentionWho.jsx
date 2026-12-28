// "Who is working" in the steward's pane ("Who is working" in docs/design/attention-steward.md): a computer's part between the header and the
// conversation, a phone's 44px line that opens a sheet. The rows are attention-who-model.mjs, made from what the column of assignees loads; a row
// opens its task on the desk. It asks nothing of its own: it follows the same stores as the column, and counts minutes only while it is shown.
import { useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { useTheme } from '@mui/material/styles';
import { named, t, tfill, useShared } from './common.jsx';
import { Icon } from './Icons.jsx';
import { BottomSheet } from './BottomSheet.jsx';
import { TileState } from './SessionIndicator.jsx';
import { writeShared } from './shared-store.mjs';
import { itemText } from './keep.mjs';
import { instanceLookup } from './attention-assignees-model.mjs';
import { foldOf, foldText, whoRows } from './attention-who-model.mjs';
import { useAssignees } from './AttentionAssignees.jsx';
import { waitedText } from './AttentionDeskPane.jsx';

const FOLD_KEY = 'h5-attention-who';
const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const WORD_COLOR = { need: 'warning.light', run: 'success.light', rest: 'text.disabled' };

// The time, once a minute while the page is shown.
function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer = null;
    const stop = () => { clearTimeout(timer); timer = null; };
    const next = () => { stop(); if (!document.hidden) timer = setTimeout(() => { setNow(Date.now()); next(); }, 60000); };
    const shown = () => { if (!document.hidden) setNow(Date.now()); next(); };
    next();
    document.addEventListener('visibilitychange', shown);
    return () => { stop(); document.removeEventListener('visibilitychange', shown); };
  }, []);
  return now;
}

function useRows(ui, page, items, steward) {
  const [state] = useAssignees(ui);
  const links = ui.mapSessions;
  const [, redraw] = useState(0);
  useEffect(() => (links ? links.subscribe(() => redraw(count => count + 1)) : undefined), [links]);
  const instanceOf = useMemo(() => instanceLookup(page.sources, page.attention && page.attention.owner), [page.sources, page.attention && page.attention.owner]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!state.supported || !state.list || !state.list.length) return null;
  return whoRows(state.list, items, instanceOf, session => (links ? links.resolve(session) : null), steward);
}

const counts = rows => [
  tfill('{1} at work', rows.working.length),
  rows.waiting.length ? tfill(rows.waiting.length === 1 ? '{1} waits for you' : '{1} wait for you', rows.waiting.length) : '',
].filter(Boolean).join(' \u00b7 ');

const timeText = (row, now) => {
  const text = waitedText(row.since, now);
  return text && row.group === 'need' ? tfill('waited {1}', text) : text;
};
const moreText = row => (row.more > 0 ? tfill('{1} more task(s)', row.more) : '');
const askText = row => (row.ask ? (row.ask.translate ? t(row.ask.text) : row.ask.text) : '');
const taskTitle = task => itemText(task, task.title, t);

function Tile({ row, size }) {
  const radius = useTheme().assignees.radius;
  return (
    <Box component="span" className="h5-who-tile" data-look={row.look || undefined} sx={{ position: 'relative', flex: '0 0 auto', width: size, height: size, borderRadius: radius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'action.hover', opacity: row.dim ? 0.4 : 1, fontSize: size > 22 ? 10 : 9, fontWeight: 700, textTransform: 'uppercase', color: 'text.secondary', whiteSpace: 'nowrap' }}>
      <span translate="no">{row.short}</span>
      <TileState look={row.look === 'off' ? null : row.look} />
    </Box>
  );
}

// A row is a button only when there is a task to open.
function Row({ row, onOpen, sx, children }) {
  return (
    <Box
      component={row.task ? ButtonBase : 'div'} className="h5-who-row" data-assignee={row.id} data-group={row.group} {...(row.task ? { onClick: () => onOpen(row.task.key) } : {})}
      sx={[{ width: '100%', textAlign: 'left', justifyContent: 'stretch', borderRadius: 1, px: 1, boxSizing: 'border-box' }, row.task ? { '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, '&:focus-visible': { bgcolor: 'action.focus' } } : null, sx]}
    >
      {children}
    </Box>
  );
}

function WideRow({ row, now, onOpen }) {
  const sizes = useTheme().whoWorks;
  return (
    <Row row={row} onOpen={onOpen} sx={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'subgrid', alignItems: 'center', height: sizes.row, fontSize: 13 }}>
      <Tile row={row} size={sizes.tile} />
      <Box component="span" className="h5-who-name" translate="no" title={row.name} sx={CUT}>{row.name}</Box>
      <Box component="span" className="h5-who-word" sx={{ fontSize: 12, whiteSpace: 'nowrap', color: WORD_COLOR[row.group] }}>{t(row.word)}</Box>
      <Box component="span" className="h5-who-task" sx={CUT}>
        {row.task ? <><Box component="span" sx={{ color: 'text.disabled' }}>{`#${row.task.id} `}</Box><span translate="no" title={row.task.title}>{taskTitle(row.task)}</span></> : null}
      </Box>
      <Box component="span" className="h5-who-step" title={askText(row) || row.step} translate={row.ask && !row.ask.translate ? 'no' : undefined} sx={{ ...CUT, fontSize: 12, color: row.ask ? 'warning.light' : 'text.secondary' }}>{askText(row) || <span translate="no">{row.step}</span>}</Box>
      <Box component="span" className="h5-who-more" sx={{ fontSize: 12, whiteSpace: 'nowrap', color: 'text.disabled' }}>{moreText(row)}</Box>
      <Box component="span" className="h5-who-time" sx={{ fontSize: 12, whiteSpace: 'nowrap', textAlign: 'right', color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{timeText(row, now)}</Box>
    </Row>
  );
}

function SheetRow({ row, now, onOpen }) {
  const sizes = useTheme().whoWorks;
  const line = { display: 'flex', alignItems: 'baseline', gap: 0.75, minWidth: 0, lineHeight: '18px' };
  return (
    <Row row={row} onOpen={onOpen} sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minHeight: sizes.sheetRow, py: 0.25 }}>
      <Tile row={row} size={sizes.sheetTile} />
      <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Box component="span" sx={line}>
          <Box component="span" className="h5-who-name" translate="no" sx={{ ...CUT, flex: '0 1 auto', fontSize: 14 }}>{row.name}</Box>
          <Box component="span" className="h5-who-word" sx={{ flex: '0 0 auto', fontSize: 12, color: WORD_COLOR[row.group] }}>{t(row.word)}</Box>
          <Box component="span" className="h5-who-more" sx={{ flex: '0 0 auto', fontSize: 12, color: 'text.disabled' }}>{moreText(row)}</Box>
          <Box component="span" className="h5-who-time" sx={{ flex: '0 0 auto', ml: 'auto', fontSize: 12, color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{timeText(row, now)}</Box>
        </Box>
        {row.task ? (
          <Box component="span" sx={line}>
            <Box component="span" className="h5-who-task" sx={{ ...CUT, flex: '1 1 0', fontSize: 12, color: 'text.secondary' }}>{`#${row.task.id} `}<span translate="no">{taskTitle(row.task)}</span></Box>
            <Box component="span" className="h5-who-step" translate={row.ask && !row.ask.translate ? 'no' : undefined} sx={{ ...CUT, flex: '0 1 auto', maxWidth: '45%', fontSize: 12, color: row.ask ? 'warning.light' : 'text.disabled' }}>{askText(row) || <span translate="no">{row.step}</span>}</Box>
          </Box>
        ) : null}
      </Box>
    </Row>
  );
}

// The line that folds the idle and stopped ones.
function RestToggle({ count, open, onClick, height }) {
  return (
    <ButtonBase className="h5-who-rest" aria-expanded={open} onClick={onClick} sx={{ gridColumn: '1 / -1', width: '100%', justifyContent: 'flex-start', gap: 0.75, px: 1, minHeight: height, borderRadius: 1, fontSize: 12, color: 'text.disabled' }}>
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={12} /></Box>
      {tfill('{1} more idle or stopped', count)}
    </ButtonBase>
  );
}

// `phone`: the line and its sheet. `steward`: its session, which is not listed. `onOpen(key)`: that task on the desk.
export function WhoIsWorking({ ui, page, items, steward, phone, onOpen }) {
  const theme = useTheme();
  const sizes = theme.whoWorks;
  const rows = useRows(ui, page, items, steward);
  const fold = foldOf(useShared(FOLD_KEY));
  const change = patch => writeShared(FOLD_KEY, foldText({ ...fold, ...patch }));
  const [sheet, setSheet] = useState(false);
  const now = useMinute();
  if (!rows) return null;
  const busy = [...rows.waiting, ...rows.working];
  const heading = `${t('Who is working')} \u00b7 ${counts(rows)}`;
  const list = RowKind => (
    <>
      {busy.map(row => <RowKind key={row.id} row={row} now={now} onOpen={key => { setSheet(false); onOpen(key); }} />)}
      {rows.rest.length ? <RestToggle count={rows.rest.length} open={fold.rest} onClick={() => change({ rest: !fold.rest })} height={phone ? sizes.line : sizes.rest} /> : null}
      {fold.rest ? rows.rest.map(row => <RowKind key={row.id} row={row} now={now} onOpen={key => { setSheet(false); onOpen(key); }} />) : null}
    </>
  );
  if (phone) {
    return (
      <>
        <ButtonBase id="h5-who-line" aria-haspopup="dialog" aria-expanded={sheet} {...named(heading)} onClick={() => setSheet(true)} sx={{ flex: '0 0 auto', width: '100%', minHeight: sizes.line, boxSizing: 'border-box', display: 'flex', gap: 1, px: 1.5, borderBottom: 1, borderColor: 'divider', justifyContent: 'flex-start', fontSize: 12, color: 'text.secondary' }}>
          <Box component="span" className="h5-who-counts" sx={{ ...CUT, flex: '1 1 auto', textAlign: 'left' }}>{counts(rows)}</Box>
          {busy.map(row => <Tile key={row.id} row={row} size={sizes.tile} />)}
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: 'rotate(180deg)' }}><Icon name="chevronDown" size={14} /></Box>
        </ButtonBase>
        <BottomSheet open={sheet} onClose={() => setSheet(false)} slotProps={{ paper: { id: 'h5-who-sheet', 'aria-label': t('Who is working'), sx: { maxHeight: '85dvh', overflowY: 'auto', backgroundImage: 'none' } } }}>
          <Box data-sheet-grip="" component="h2" sx={{ m: 0, px: 2, py: 1, typography: 'subtitle2' }}>{heading}</Box>
          <Box sx={{ px: 0.5, pb: 'calc(8px + env(safe-area-inset-bottom))', display: 'flex', flexDirection: 'column', gap: 0.5 }}>{list(SheetRow)}</Box>
        </BottomSheet>
      </>
    );
  }
  return (
    <Box id="h5-who" component="section" aria-label={t('Who is working')} sx={{ flex: '0 0 auto', maxHeight: sizes.maxHeight, overflowY: 'auto', borderBottom: 1, borderColor: 'divider', pt: 0.25, pb: 0.5 }}>
      <Box sx={{ maxWidth: theme.chat.column, mx: 'auto', px: 1, display: 'grid', gridTemplateColumns: sizes.columns, columnGap: 1 }}>
        <ButtonBase className="h5-who-head" aria-expanded={!fold.folded} onClick={() => change({ folded: !fold.folded })} sx={{ gridColumn: '1 / -1', justifyContent: 'flex-start', gap: 0.75, px: 1, height: sizes.head, borderRadius: 1, fontSize: 12, color: 'text.secondary', '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } }}>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: fold.folded ? 'none' : 'rotate(90deg)' }}><Icon name="treeChevron" size={12} /></Box>
          {heading}
        </ButtonBase>
        {fold.folded ? null : list(WideRow)}
      </Box>
    </Box>
  );
}
