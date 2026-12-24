// The two footer rows under a Claude chat's input row ("The footer rows" in docs/design/claude-chat-page.md): what Claude Code's own footer is in a terminal, in
// the terminal's font and height, dim. The first: the permission mode and what goes on now (the turn, the sub-agents and background tasks at work, what Claude
// waits for, an error). The second: the working folder, its git branch, the context used, the limit near its end, then the model and the effort. Drawn by the
// chat view into the bottom area (`#h5-chat-footer`, Terminal.jsx `BottomArea`), whose font, colours and row height (`--h5-ib-*`) it takes.
import { useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import { keep, t, tfill } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { useStore } from '../use-store.mjs';
import { contextPercent, folderLabel, folderName, folderSplit, statusShape } from './chat-format.mjs';
import { isActive } from './chat-state.mjs';
import { ModeControl, Selector } from './ChatModelMenu.jsx';
import { activity, useLimit } from './ChatStatusRow.jsx';

const ROW = 'var(--h5-ib-row, 16px)';
const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const DOT = <Box component="span" className="h5-chat-dot" aria-hidden="true" sx={{ flex: '0 0 auto', whiteSpace: 'pre' }}>{' \u00b7 '}</Box>;
const Busy = () => <CircularProgress size={10} thickness={6} color="inherit" aria-label={t('Running')} sx={{ flex: '0 0 auto' }} />;

// A control of a footer row looks like its text. A finger gets 44px around it (`::after`): the first row's reaches up over the rule, the second row's down over the
// room under the rows. The words themselves lie above every such area, so where two areas meet, the words that are pressed win.
const control = up => theme => ({
  position: 'static', minWidth: 0, height: ROW, p: 0, m: 0, borderRadius: 0, font: 'inherit', letterSpacing: 0, color: 'inherit', whiteSpace: 'nowrap', justifyContent: 'flex-start',
  '@media (hover: hover)': { '&:hover': { color: 'var(--h5-ib-fg)' } }, '&.Mui-focusVisible': { outline: `1px solid ${theme.palette.primary.main}` },
  [TOUCH]: {
    position: 'relative', minHeight: 0, minWidth: 0, overflow: 'visible', '& > *': { position: 'relative', zIndex: 1 },
    '&::after': { content: '""', position: 'absolute', zIndex: 0, left: 0, right: 0, minWidth: 44, height: 44, ...(up ? { top: `calc(${ROW} * -1)` } : { bottom: `${-theme.inputRow.footTouch}px` }) },
  },
});
const LINE = { display: 'flex', alignItems: 'center', minWidth: 0, height: ROW, whiteSpace: 'nowrap' };

// What the second row gives up when it is too narrow for its parts (the folder's own name counts as whole only uncut), in this order: the branch, the context,
// then the whole name of the model (it is cut).
export const FOOTER_DROPS = ['branch', 'context', 'model'];
export function fitFooter(line) {
  const dropped = [];
  line.dataset.drop = '';
  const folder = line.querySelector('.h5-chat-folder-name');
  const over = node => node.scrollWidth > node.clientWidth + 1;
  for (const name of FOOTER_DROPS) {
    if (!over(line) && !(folder && over(folder))) return;
    dropped.push(name);
    line.dataset.drop = dropped.join(' ');
  }
}

// The folder's own name stays whole while there is room for it; what comes before it is cut. With a pointer a click opens the folder's documents; on a touch
// screen that is "Docs" of the floating window, so the words are only words there and the taps of the row belong to its other parts.
function Folder({ ui, cwd, short, touch }) {
  const [head, tail] = short ? ['', folderName(cwd)] : folderSplit(cwd);
  const words = keep(folderLabel(cwd));
  const text = (
    <Box component="span" translate="no" sx={{ display: 'flex', minWidth: 0 }}>
      {head ? <Box component="span" className="h5-chat-folder-head" sx={{ ...CUT, flex: '0 1 auto' }}>{head}</Box> : null}
      <Box component="span" className="h5-chat-folder-name" sx={{ ...CUT, flex: head ? '0 0 auto' : '0 1 auto', maxWidth: '100%' }}>{tail}</Box>
    </Box>
  );
  const place = { flex: '0 1 auto', minWidth: 'var(--h5-chat-folder-least)', maxWidth: '40ch' };
  return touch ? <Box component="span" id="h5-chat-folder" className="h5-chat-folder" title={words} sx={{ ...CUT, ...place }}>{text}</Box> : (
    <ButtonBase id="h5-chat-folder" className="h5-chat-folder" aria-label={`${t('Working directory')} ${words}`} title={words} onClick={() => ui.actions.openDesign()} sx={[control(false), place]}>{text}</ButtonBase>
  );
}

export function ChatFooter({ ui, chat, view, phone, onPanel }) {
  const wide = useStore(ui, state => state.wide);
  const touch = useStore(ui, state => state.input !== 'pointer');
  const line = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = line.current;
    if (!node) return undefined;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => { setWidth(node.clientWidth); fitFooter(node); });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { if (line.current) fitFooter(line.current); });
  const info = chat.info || {};
  const shape = statusShape(width || (wide ? 760 : 360));
  const limit = useLimit(ui, chat, wide);
  const now = activity(chat, view, Busy);
  const tap = now && !now.stopped && !now.error && (phone || now.tap);
  const chosen = { info, running: isActive(chat.state) };
  const percent = contextPercent(info);
  const context = percent === null ? '' : tfill('{1} of the context used', `${percent}%`);
  const bypass = info.permission_mode === 'bypassPermissions';
  const parts = [
    info.cwd ? ['folder', <Folder ui={ui} cwd={info.cwd} short={shape.folder === 'short'} touch={touch} />] : null,
    info.branch ? ['branch', <Box component="span" className="h5-chat-branch" translate="no" title={`${t('Git branch')} ${keep(info.branch)}`} sx={{ ...CUT, maxWidth: '24ch' }}>{info.branch}</Box>] : null,
    context ? ['context', <Box component="span" className="h5-chat-context" title={context} data-percent={percent} sx={percent >= 80 ? { color: 'warning.light' } : undefined}>{`${t('Context')} ${percent}%`}</Box>] : null,
    limit ? ['limit', (
      <ButtonBase className="h5-chat-limit" aria-label={`${t('Plan usage')}: ${limit.words}`} title={t('Plan usage')} aria-haspopup="dialog" onClick={() => ui.actions.openPlanUsage && ui.actions.openPlanUsage()}
        sx={[control(false), { color: limit.color, '@media (hover: hover)': { '&:hover': { color: limit.color } } }]}><span>{limit.words}</span></ButtonBase>
    )] : null,
    ['model', <Selector ui={ui} chat={chosen} phone={!wide} short={shape.model === 'short'} line sx={[control(false), { color: 'var(--h5-ib-fg)' }]} />],
  ].filter(Boolean);
  return (
    <Box className="h5-chat-footer" sx={{ isolation: 'isolate', color: theme => theme.inputRow.footer }}>
      <Box className="h5-chat-footer-mode" sx={{ ...LINE, ...(now && now.error ? { height: 'auto', alignItems: 'flex-start', whiteSpace: 'normal' } : null) }}>
        <ModeControl ui={ui} chat={chosen} phone={!wide} line sx={[control(true), { flex: '0 0 auto' }, bypass ? { color: 'error.main' } : null]} />
        {now ? (
          <>
            {DOT}
            <Box component={tap ? ButtonBase : 'div'} className="h5-chat-status" role="status" data-state={now.state} {...(tap ? { onClick: onPanel, 'aria-haspopup': 'dialog' } : {})}
              sx={[control(true), { display: 'flex', alignItems: 'center', gap: '1ch', flex: '0 1 auto', '& .h5-chat-since': { font: 'inherit', color: 'inherit' } }, now.error ? { height: 'auto', whiteSpace: 'normal', color: 'error.main', overflowWrap: 'anywhere' } : null]}>
              {now.body}
            </Box>
            {now.stopped ? <>{DOT}<ButtonBase className="h5-chat-continue" onClick={() => document.getElementById('h5-translate-input')?.focus()} sx={[control(true), { color: 'primary.main' }]}><span>{t('Continue')}</span></ButtonBase></> : null}
          </>
        ) : null}
      </Box>
      <Box ref={line} className="h5-chat-footer-info" style={{ '--h5-chat-folder-least': `${Math.min(6, folderName(info.cwd || '').length)}ch` }} data-shape={`${shape.folder} ${shape.model}`}
        sx={{ ...LINE, '& > [data-part]': { display: 'flex', flex: '0 0 auto', minWidth: 0 }, '& > [data-part="folder"]': { flex: '0 1 auto', minWidth: 'var(--h5-chat-folder-least)' }, '&[data-drop~="branch"] > [data-part="branch"], &[data-drop~="context"] > [data-part="context"]': { display: 'none' }, '&[data-drop~="model"] > [data-part="model"]': { flex: '0 1 auto' } }}>
        {parts.map(([name, part], index) => <Box key={name} component="span" data-part={name}>{index ? DOT : null}{part}</Box>)}
      </Box>
    </Box>
  );
}
