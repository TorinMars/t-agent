// The status line above a Claude chat's classic composer (the input row switched off; with the row the footer rows of ChatFooter.jsx take its place;
// "The status line" in docs/design/claude-chat-page.md): what goes on now, or, when nothing does, the
// working folder and its git branch; then the warning about the usage limit, the context ring (a computer), the model and the permission mode. One
// line, no surface of its own but its hairline; `statusShape` shortens the folder, the branch and the model's name, and when the parts still do not
// fit `fitStatus` gives them up one by one. A control looks 28px high and takes a finger on 44px.
import { useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import { keep, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { usePlanFigure } from '../PlanUsage.jsx';
import { TOUCH } from '../theme.mjs';
import { useStore } from '../use-store.mjs';
import { AGENT_TOOLS, contextPercent, folderLabel, folderName, folderSplit, inBackground, statusShape, taskList, workingWords } from './chat-format.mjs';
import { errorSentence } from './chat-api.mjs';
import { isActive } from './chat-state.mjs';
import { ModeControl, Selector } from './ChatModelMenu.jsx';
import { Since } from './Since.jsx';
import { Spinner } from './chat-rows.jsx';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// The reach of a finger around a 28px control of the line, 44px in all: 16px above (over the end of the conversation) and none below, where the
// composer or a request card paints over the line.
const REACH = { position: 'relative', [TOUCH]: { minWidth: 44, height: 28, '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: -16, bottom: 0 } } };
const CONTROL = { ...REACH, height: 28, gap: 0.75, px: 0.5, borderRadius: 1, justifyContent: 'flex-start', fontSize: 12, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } };
const WAITING = { permission: 'Waiting for your permission', question: 'Waiting for your answer', plan: 'Waiting for you to approve the plan' };
const Waiting = () => <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', width: 10, height: 10, mx: '2px', borderRadius: '50%', bgcolor: 'notice.main' }} />;

// What a line too narrow for its parts gives up, in this order: the model (then in the composer's plus menu), the words of the permission mode (its
// icon stays, the words in its label), the running time. What goes on and the usage warning stay.
export const DROPS = ['model', 'mode', 'seconds'];
const DROPPED = {
  '&[data-drop~="model"] #h5-chat-selector': { position: 'absolute', width: '1px', minWidth: 0, height: '1px', p: 0, overflow: 'hidden', opacity: 0, pointerEvents: 'none' },
  '&[data-drop~="mode"] #h5-chat-mode .h5-chat-mode-words': { display: 'none' },
  '&[data-drop~="mode"] #h5-chat-mode .h5-chat-mode-icon': { display: 'inline-flex' },
  '&[data-drop~="seconds"] .h5-chat-since': { display: 'none' },
};
const IDLE_LEFT = 112; // the least room the working folder keeps before something else is given up
// The width the line's parts need, from what is drawn: a cut text counts whole.
function needs(line) {
  const [left, ...rest] = [...line.children].filter(node => getComputedStyle(node).position !== 'absolute');
  const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
  const style = getComputedStyle(line);
  const parts = [...left.children];
  let start = parts.reduce((sum, node) => sum + node.getBoundingClientRect().width, gap * Math.max(0, parts.length - 1));
  for (const node of left.querySelectorAll('[data-fit]')) start += Math.max(0, node.scrollWidth - node.clientWidth);
  if (!left.querySelector('.h5-chat-status')) start = Math.min(start, IDLE_LEFT);
  return rest.reduce((sum, node) => sum + node.getBoundingClientRect().width + gap, start + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight));
}
export function fitStatus(row) {
  const line = row.firstElementChild;
  const dropped = [];
  row.dataset.drop = '';
  for (const name of DROPS) {
    if (needs(line) <= line.clientWidth + 0.5) return;
    dropped.push(name);
    row.dataset.drop = dropped.join(' ');
  }
}

// What goes on now: the turn and how long it has run, the sub-agents and background tasks at work, what Claude waits for, why it stopped. Null when
// nothing does. A tap opens the panel while such tasks run; on a phone at any time.
// `Busy`: the progress mark of the line that says it. `apart`: the background tasks are said by a part of their own (the footer rows), not here.
export function activity(chat, view, Busy = Spinner, apart = false) {
  if (chat.state === 'error' && chat.error) {
    const signedOut = chat.error.code === 'CHAT_SIGNED_OUT';
    return {
      state: 'error', error: true,
      body: <span>{signedOut ? t('Claude is signed out. Open a Claude terminal session and run /login') : t(chat.error.message || errorSentence(chat.error))}{chat.error.detail ? <span translate="no">{` · ${chat.error.detail}`}</span> : null}</span>,
    };
  }
  const running = taskList(chat.items, chat.tasks).filter(entry => entry.state === 'running' && !(apart && inBackground(entry)));
  const working = workingWords(running).map(([words, count]) => tfill(words, count)).join(' · ');
  const tap = running.length > 0;
  if (!view.loading && !view.connected) return { state: chat.state, tap, body: <span>{t('Reconnecting…')}</span> };
  if (chat.state === 'starting') return { state: chat.state, tap, body: <><Busy /><span>{t('Starting…')}</span></> };
  if (chat.state === 'running') {
    // A sub-agent is said by the count of the ones at work; the call that runs is a row of the conversation.
    const tool = chat.items.some(item => item.kind === 'tool' && item.status === 'running' && !item.parent && !AGENT_TOOLS.has(item.name));
    const since = !tool && working ? running[0].startedAt : chat.turnStartedAt;
    return { state: chat.state, tap, body: <><Busy /><Box component="span" data-fit="" sx={ELLIPSIS}>{working ? <span translate="no">{working}</span> : t('Working…')}</Box><Since at={since} /></> };
  }
  if (chat.state === 'waiting') return { state: chat.state, tap, body: <><Waiting /><Box component="span" data-fit="" sx={ELLIPSIS}>{t(WAITING[chat.pending[0] && chat.pending[0].kind] || 'Waiting for you')}</Box></> };
  if (chat.state === 'stopped') return { state: chat.state, stopped: true, body: <span>{t('Stopped')}</span> };
  return working ? { state: 'background', tap, body: <><Busy /><Box component="span" data-fit="" translate="no" sx={ELLIPSIS}>{working}</Box></> } : null;
}

// The working folder; a tap opens the documents of the folder (and from there its files).
function Folder({ ui, cwd, short }) {
  if (!cwd) return null;
  // The folder's own name is the useful part: it stays whole while there is room for it, and what comes before it is cut.
  const [head, tail] = short ? ['', folderName(cwd)] : folderSplit(cwd);
  return (
    <ButtonBase id="h5-chat-folder" className="h5-chat-folder" aria-label={`${t('Working directory')} ${keep(folderLabel(cwd))}`} title={keep(folderLabel(cwd))} onClick={() => ui.actions.openDesign()}
      sx={{ ...CONTROL, flex: '0 1 auto', minWidth: 44, gap: 0.5 }}>
      <Box component="span" sx={{ display: 'inline-flex', flex: '0 0 auto' }}><Icon name="folder" size={14} /></Box>
      <Box component="span" translate="no" sx={{ display: 'flex', minWidth: 0, maxWidth: 220, overflow: 'hidden', whiteSpace: 'nowrap' }}>
        {head ? <Box component="span" className="h5-chat-folder-head" sx={{ ...ELLIPSIS, flex: '0 1 auto', minWidth: head.length > 2 ? '1.5em' : 'auto' }}>{head}</Box> : null}
        <Box component="span" className="h5-chat-folder-name" sx={{ ...ELLIPSIS, flex: head ? '0 0 auto' : '0 1 auto', maxWidth: head ? 'calc(100% - 1.5em)' : '100%' }}>{tail}</Box>
      </Box>
    </ButtonBase>
  );
}

function Branch({ name, icon }) {
  if (!name) return null;
  const words = `${t('Git branch')} ${keep(name)}`;
  return (
    <Box component="span" className="h5-chat-branch" role="img" aria-label={words} title={words} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: icon ? '0 0 auto' : '0 1 auto', minWidth: icon ? 14 : 24, px: 0.5 }}>
      <Box component="span" sx={{ display: 'inline-flex', flex: '0 0 auto' }}><Icon name="branch" size={14} /></Box>
      {icon ? null : <Box component="span" translate="no" sx={{ ...ELLIPSIS, maxWidth: 200 }}>{name}</Box>}
    </Box>
  );
}

function ContextRing({ info }) {
  const percent = contextPercent(info);
  if (percent === null) return null;
  const words = tfill('{1} of the context used', `${percent}%`);
  return (
    <Box component="span" className="h5-chat-context-ring" role="img" aria-label={words} title={words} data-percent={percent} sx={{ flex: '0 0 auto', display: 'inline-flex' }}>
      <Box component="span" sx={theme => ({ width: '14px', height: '14px', borderRadius: '50%', background: `conic-gradient(${percent >= 80 ? theme.palette.warning.light : theme.palette.primary.main} ${percent}%, ${theme.chat.raised} 0)`, mask: 'radial-gradient(circle, transparent 3.5px, #000 4.5px)', WebkitMask: 'radial-gradient(circle, transparent 3.5px, #000 4.5px)' })} />
    </Box>
  );
}

// "Limit 78%" near the usage limit (from 80% of the plan, or when Claude Code warned); a tap opens the plan usage. A computer's header has the number
// already, so there it shows only when the header has none.
const near = (figure, chat) => Boolean(chat.limit) || Boolean(figure && figure.level !== 'normal');
const usedOf = (figure, chat) => (figure ? figure.used : chat.limit && chat.limit.utilization ? Math.round(chat.limit.utilization * 100) : null);
const nearWords = used => (used === null ? t('Limit') : tfill('Limit {1}%', used));
export function useLimit(ui, chat, wide) {
  const figure = usePlanFigure(ui);
  if (!near(figure, chat) || (wide && figure)) return null;
  return { words: nearWords(usedOf(figure, chat)), color: figure && figure.level === 'error' ? 'error.light' : 'warning.light' };
}
// The plan's usage in the model's line of the footer: "29%" whenever it is known, "Limit 83%" in the warning or the error colour near the limit.
export function useFooterLimit(ui, chat) {
  const figure = usePlanFigure(ui);
  const used = usedOf(figure, chat);
  if (near(figure, chat)) return { near: true, words: nearWords(used), color: figure && figure.level === 'error' ? 'error.light' : 'warning.main' };
  return used === null ? null : { near: false, words: `${used}%`, color: '' };
}
function Limit({ ui, chat, wide }) {
  const limit = useLimit(ui, chat, wide);
  if (!limit) return null;
  return (
    <ButtonBase className="h5-chat-limit" aria-label={t('Plan usage')} title={t('Plan usage')} aria-haspopup="dialog" onClick={() => ui.actions.openPlanUsage && ui.actions.openPlanUsage()}
      sx={{ ...CONTROL, flex: '0 0 auto', justifyContent: 'center', color: limit.color, whiteSpace: 'nowrap' }}>
      {limit.words}
    </ButtonBase>
  );
}

export function ChatStatusRow({ ui, chat, view, phone, onPanel }) {
  const wide = useStore(ui, state => state.wide);
  const row = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return undefined;
    const measure = () => setWidth(node.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => { measure(); fitStatus(node); });
    observer.observe(node);
    // The running time changes its own text, and a part that loads changes its size, without a new drawing of the line.
    const texts = new MutationObserver(() => fitStatus(node));
    texts.observe(node, { subtree: true, childList: true, characterData: true });
    return () => { observer.disconnect(); texts.disconnect(); };
  }, []);
  useLayoutEffect(() => { if (row.current) fitStatus(row.current); });
  const info = chat.info || {};
  const shape = statusShape(width || (wide ? 760 : 360));
  const now = activity(chat, view);
  const sheet = !wide;
  const tap = now && !now.stopped && !now.error && (phone || now.tap);
  const mode = info.permission_mode || 'default';
  const control = { info, running: isActive(chat.state) };
  return (
    <Box ref={row} className="h5-chat-statusrow" data-shape={`${shape.folder} ${shape.branch} ${shape.model} ${shape.mode}`}
      sx={theme => ({
        position: 'relative', zIndex: 4, flex: '0 0 auto', borderTop: 1, borderColor: 'divider', fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap', ...DROPPED,
        '& > div': { display: 'flex', alignItems: 'center', gap: 0.5, width: '100%', maxWidth: theme.chat.column, minHeight: theme.chat.status, mx: 'auto', px: 1.5, boxSizing: 'border-box' },
      })}>
      <div>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: '1 1 0', minWidth: 0 }}>
          {now ? (
            <>
              <Box component={tap ? ButtonBase : 'div'} className="h5-chat-status" role="status" data-state={now.state} {...(tap ? { onClick: onPanel, 'aria-haspopup': 'dialog' } : {})}
                sx={{ ...CONTROL, display: 'flex', alignItems: 'center', flex: '0 1 auto', minWidth: 0, ...(now.error ? { height: 'auto', py: 0.5, color: 'error.main', lineHeight: '18px', [TOUCH]: { height: 'auto' } } : null) }}>
                {now.body}
              </Box>
              {now.stopped ? <Button size="small" className="h5-chat-continue" onClick={() => document.getElementById('h5-translate-input')?.focus()} sx={{ ...REACH, py: 0, px: 0.5, fontSize: 12, [TOUCH]: { ...REACH[TOUCH], minHeight: 28 } }}>{t('Continue')}</Button> : null}
            </>
          ) : (
            <>
              <Folder ui={ui} cwd={info.cwd} short={shape.folder === 'short'} />
              <Branch name={info.branch} icon={shape.branch === 'icon'} />
            </>
          )}
        </Box>
        <Limit ui={ui} chat={chat} wide={wide} />
        {wide ? <ContextRing info={info} /> : null}
        <Selector ui={ui} chat={control} phone={sheet} short={shape.model === 'short'} bare={sheet} sx={{ ...REACH, height: 28, flex: '0 0 auto' }} />
        {/* A phone says the mode only when it is not the default one, which is then in the composer's plus menu. */}
        {wide || mode !== 'default' ? <ModeControl ui={ui} chat={control} phone={sheet} sx={{ ...REACH, height: 28 }} /> : null}
      </div>
    </Box>
  );
}
