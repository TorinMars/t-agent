// The two rows under a Claude chat's input box ("The input box and the rows under it" in docs/design/claude-chat-composer.md): what Claude Code's own footer
// says in a terminal, in the page's font at 12px. The first: the model and the effort (and the plan's usage near its limit), bold, one button for the menu
// of the model; at its right end, dim, the working folder's own name, its git branch and the context used. The second: the permission mode in Claude Code's words, the background
// tasks at work, and what goes on now (the turn, what Claude waits for, an error); never more than these two rows and never more than one line each. Drawn by the chat view into the bottom area (`#h5-chat-footer`,
// Terminal.jsx `BottomArea`), which gives them their column, their font and their height (`--h5-ib-row`).
import { useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import { keep, t, tfill } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { useStore } from '../use-store.mjs';
import { contextPercent, folderLabel, folderName, footerProgress, inBackground, statusShape, taskCounts, taskList } from './chat-format.mjs';
import { isActive } from './chat-state.mjs';
import { ModeControl, Selector } from './ChatModelMenu.jsx';
import { activity, useFooterLimit } from './ChatStatusRow.jsx';

const ROW = 'var(--h5-ib-row, 16px)';
const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const DOT = <Box component="span" className="h5-chat-dot" aria-hidden="true" sx={{ flex: '0 0 auto', whiteSpace: 'pre' }}>{' \u00b7 '}</Box>;
const Busy = () => <CircularProgress size={10} thickness={6} color="inherit" aria-label={t('Running')} sx={{ flex: '0 0 auto' }} />;

// A control of a row looks like its text, and is the box of its own press effect (`position: 'relative'`; without it the ripple, in the control's colour,
// covers the whole bottom area). A finger gets at least 44px of width and the height there is (`::after`): the two rows stand close over each
// other, so each has its own band, the first from the input box's bottom edge (`--h5-chat-gap`) to its own bottom, the second from its top to the bottom
// of the page's area (`--h5-chat-foot`).
const control = up => theme => ({
  position: 'relative', minWidth: 0, height: ROW, p: 0, m: 0, borderRadius: 0, font: 'inherit', letterSpacing: 0, color: 'inherit', whiteSpace: 'nowrap', justifyContent: 'flex-start',
  '@media (hover: hover)': { '&:hover': { color: theme.palette.text.primary } }, '&.Mui-focusVisible': { outline: `1px solid ${theme.palette.primary.main}` },
  [TOUCH]: {
    minHeight: 0, minWidth: 0, overflow: 'visible', '& > *': { position: 'relative', zIndex: 1 },
    '&::after': { content: '""', position: 'absolute', zIndex: 0, left: 0, right: 0, minWidth: 44, ...(up ? { top: 'calc(var(--h5-chat-gap, 4px) * -1)', bottom: 0 } : { top: 0, bottom: 'calc(var(--h5-chat-foot, 8px) * -1)' }) },
  },
});
const LINE = { display: 'flex', alignItems: 'center', minWidth: 0, height: ROW, whiteSpace: 'nowrap' };

// What the second row gives up when it is too narrow, in this order: the running time, then the end of the mode's words (its colour, label and title say it).
const STATE_DROPS = { '&[data-drop~="seconds"] .h5-chat-since': { display: 'none' }, '&[data-drop~="mode"] > #h5-chat-mode': { flex: '0 20 auto', minWidth: '4ch' } };
export function fitState(line) {
  line.dataset.drop = '';
  const cut = () => line.scrollWidth > line.clientWidth + 1 || [...line.querySelectorAll('[data-fit], [data-state="error"] > span')].some(node => node.scrollWidth > node.clientWidth + 1);
  if (!cut()) return;
  line.dataset.drop = 'seconds';
  if (cut()) line.dataset.drop = 'seconds mode';
}

// What the first row gives up when it is too narrow for its parts (the folder's own name counts as whole only uncut), in this order: the branch, the context,
// then the end of the model's name (it is cut).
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

// The folder's own name, whole while there is room for it (else cut at its end); the title has the whole path. With a pointer a click opens the folder's
// documents; on a touch screen that is "Docs" of the header's More menu, so the words are only words there and the taps of the row belong to its other parts.
function Folder({ ui, cwd, touch }) {
  const words = keep(folderLabel(cwd));
  const text = <Box component="span" className="h5-chat-folder-name" translate="no" sx={{ ...CUT, display: 'block' }}>{folderName(cwd)}</Box>;
  const place = { flex: '0 1 auto', minWidth: 'var(--h5-chat-folder-least)', maxWidth: '40ch' };
  return touch ? <Box component="span" id="h5-chat-folder" className="h5-chat-folder" title={words} sx={{ ...CUT, ...place }}>{text}</Box> : (
    <ButtonBase id="h5-chat-folder" className="h5-chat-folder" aria-label={`${t('Working directory')} ${words}`} title={words} onClick={() => ui.actions.openDesign()} sx={[control(true), place]}>{text}</ButtonBase>
  );
}

export function ChatFooter({ ui, chat, view, phone, onPanel, onScreen }) {
  const wide = useStore(ui, state => state.wide);
  const touch = useStore(ui, state => state.input !== 'pointer');
  const line = useRef(null);
  const state = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = line.current;
    if (!node) return undefined;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => { setWidth(node.clientWidth); fitFooter(node); if (state.current) fitState(state.current); });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { if (line.current) fitFooter(line.current); });
  // An error is cut to its one line: the title has all of it, and a tap says it in a notice.
  useLayoutEffect(() => {
    const node = state.current && state.current.querySelector('.h5-chat-status');
    if (node) node.title = node.dataset.state === 'error' ? node.textContent : '';
    if (state.current) fitState(state.current);
  });
  const info = chat.info || {};
  const shape = statusShape(width || (wide ? 760 : 360));
  const limit = useFooterLimit(ui, chat);
  const now = activity(chat, view, Busy, true);
  const tap = now && !now.stopped && !now.error && (phone || now.tap);
  const shellMode = useStore(ui, s => s.chatShell);
  const sayError = event => ui.notify(event.currentTarget.textContent, 'error', { wrap: true });
  const tasks = taskList(chat.items, chat.tasks);
  const beside = tasks.filter(inBackground);
  const told = footerProgress(tasks);
  const toldWords = told ? `${told.label ? `${t(told.label)} ` : ''}${told.percent}%` : '';
  const total = [tfill(beside.length === 1 ? '{1} background task: {2}' : '{1} background tasks: {2}', beside.length, taskCounts(beside).join(' \u00b7 ')), toldWords].filter(Boolean).join(' \u00b7 ');
  const chosen = { info, running: isActive(chat.state) };
  const mode = info.permission_mode || 'default';
  const look = (info.mcp_servers || []).filter(server => server.status === 'failed' || server.status === 'needs-auth').length;
  const percent = contextPercent(info);
  const context = percent === null ? '' : tfill('{1} of the context used', `${percent}%`);
  const parts = [
    info.cwd ? ['folder', <Folder ui={ui} cwd={info.cwd} touch={touch} />] : null,
    info.branch ? ['branch', <Box component="span" className="h5-chat-branch" translate="no" title={`${t('Git branch')} ${keep(info.branch)}`} sx={{ ...CUT, maxWidth: '24ch' }}>{info.branch}</Box>] : null,
    context ? ['context', <Box component="span" className="h5-chat-context" title={context} data-percent={percent} sx={percent >= 80 ? { color: 'warning.light' } : undefined}>{`${t('Context')} ${percent}%`}</Box>] : null,
  ].filter(Boolean);
  return (
    <Box className="h5-chat-footer" sx={{ isolation: 'isolate', color: theme => theme.inputRow.footer }}>
      <Box ref={line} className="h5-chat-footer-info" style={{ '--h5-chat-folder-least': `${Math.min(6, folderName(info.cwd || '').length)}ch` }} data-shape={shape.model}
        sx={{ ...LINE, '& > [data-part]': { display: 'flex', flex: '0 0 auto', minWidth: 0 }, '& > [data-part="folder"]': { flex: '0 1 auto', minWidth: 'calc(var(--h5-chat-folder-least) + 2ch)' }, '&[data-drop~="branch"] > [data-part="branch"], &[data-drop~="context"] > [data-part="context"]': { display: 'none' }, '&[data-drop~="model"] > [data-part="model"]': { flex: '0 1 auto' } }}>
        <Box component="span" data-part="model">
          <Selector ui={ui} chat={chosen} phone={!wide} short={shape.model === 'short'} line limit={limit} sx={[control(true), theme => ({ color: theme.inputRow.model, fontWeight: 700, '@media (hover: hover)': { '&:hover': { color: theme.inputRow.model, textDecoration: 'underline', textUnderlineOffset: '2px' } } })]} />
        </Box>
        {parts.map(([name, part], index) => <Box key={name} component="span" data-part={name} sx={index ? undefined : { ml: 'auto', pl: '2ch' }}>{index ? DOT : null}{part}</Box>)}
      </Box>
      <Box ref={state} className="h5-chat-footer-mode" sx={{ ...LINE, ...STATE_DROPS }}>
        {shellMode ? (
          <Box component="span" className="h5-chat-shell-hint" sx={[CUT, theme => ({ color: theme.chat.shell.mark })]}>{tfill(touch ? '! shell \u00b7 runs in {1} \u00b7 Send runs it' : '! shell \u00b7 runs in {1} \u00b7 Enter runs it', keep(folderName(info.cwd || '') || '~'))}</Box>
        ) : (<>
        <ModeControl ui={ui} chat={chosen} phone={!wide} line sx={[control(false), { flex: '0 0 auto', '& > .h5-chat-mode-words': CUT }, theme => (theme.inputRow.mode[mode] ? { color: theme.inputRow.mode[mode], '@media (hover: hover)': { '&:hover': { color: theme.inputRow.mode[mode], textDecoration: 'underline', textUnderlineOffset: '2px' } } } : null)]} />
        {beside.length ? (
          <>
            {DOT}
            <ButtonBase id="h5-chat-tasks" className="h5-chat-tasks" aria-haspopup="dialog" aria-label={total} title={total} data-count={beside.length} onClick={onPanel}
              sx={[control(false), theme => ({ flex: '0 0 auto', color: theme.inputRow.tasks, '@media (hover: hover)': { '&:hover': { color: theme.inputRow.tasks, textDecoration: 'underline', textUnderlineOffset: '2px' } } })]}>
              <span translate="no">{taskCounts(beside).map((words, index) => <span key={words}>{index ? DOT : null}{words}</span>)}</span>
              {toldWords ? <span className="h5-chat-tasks-progress" translate="no">{DOT}{toldWords}</span> : null}
            </ButtonBase>
          </>
        ) : null}
        {look && onScreen ? (
          <>
            {DOT}
            <ButtonBase id="h5-chat-mcp-look" className="h5-chat-mcp-look" aria-haspopup="dialog" data-count={look} onClick={() => onScreen('mcp')}
              sx={[control(false), { flex: '0 1 auto', minWidth: 0, color: 'warning.main', '@media (hover: hover)': { '&:hover': { textDecoration: 'underline', textUnderlineOffset: '2px' } } }]}>
              <Box component="span" sx={CUT}>{tfill(look === 1 ? '{1} MCP needs a look' : '{1} MCP need a look', look)}</Box>
            </ButtonBase>
          </>
        ) : null}
        {now ? (
          <>
            {DOT}
            <Box component={tap || now.error ? ButtonBase : 'div'} className="h5-chat-status" role="status" data-state={now.state} {...(tap ? { onClick: onPanel, 'aria-haspopup': 'dialog' } : now.error ? { onClick: sayError } : {})}
              sx={[control(false), { display: 'flex', alignItems: 'center', gap: '1ch', flex: '0 1 auto', '&::after': { minWidth: 0 }, '& .h5-chat-since': { font: 'inherit', color: 'inherit' } }, now.error ? { color: 'error.main', '& > span': CUT } : null]}>
              {now.body}
            </Box>
            {now.stopped ? <>{DOT}<ButtonBase className="h5-chat-continue" onClick={() => document.getElementById('h5-translate-input')?.focus()} sx={[control(false), { color: 'primary.main' }]}><span>{t('Continue')}</span></ButtonBase></> : null}
          </>
        ) : null}
        </>)}
      </Box>
    </Box>
  );
}
