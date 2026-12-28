// Find in a chat (docs/design/claude-chat-history.md): the search bar, the results with their filters, and the marks on
// the words in the conversation. A computer has the bar over the conversation and the results in a side panel; a phone has the bar at the top and the
// results in place of the conversation until one is tapped.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import GlobalStyles from '@mui/material/GlobalStyles';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Portal from '@mui/material/Portal';
import { useTheme } from '@mui/material/styles';
import { named, t, tfill, keep } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { clockTime, toolKind, toolLabel } from './chat-format.mjs';
import { useOver } from './ChatPanel.jsx';
import { useBackSurface } from '../use-back-surface.mjs';

const KINDS = [['', 'All'], ['you', 'You'], ['claude', 'Claude'], ['tools', 'Tools']];
const DEBOUNCE_MS = 200;
const LEAD = 18;
const MENU_MS = 350;
const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

const fold = text => text.toLowerCase();
// Every place `query` stands in the text of `root`, as ranges. The page's DOM is left as it is.
function rangesOf(root, query) {
  const needle = fold(query);
  const ranges = [];
  if (!needle || !root) return ranges;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = fold(node.nodeValue);
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      ranges.push(range);
    }
  }
  return ranges;
}

// Marks the matches of the conversation with the browser's highlights (none where it has none), and once per `current.seq` brings the current one to the
// middle of the view.
function useMarks(root, query, current) {
  const shown = useRef(0);
  useEffect(() => {
    const scroller = root.current && root.current.querySelector('.h5-chat-scroll');
    if (!scroller || !query || typeof Highlight === 'undefined' || !CSS.highlights) return undefined;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const all = rangesOf(scroller, query);
      let mine = [];
      const row = current && scroller.querySelector(`[data-key="${CSS.escape(current.key)}"]`);
      if (row) mine = rangesOf(row, query).slice(0, 1);
      CSS.highlights.set('h5-chat-find', new Highlight(...all));
      CSS.highlights.set('h5-chat-find-current', new Highlight(...mine));
      if (mine.length && shown.current !== current.seq) {
        const box = mine[0].getBoundingClientRect();
        if (box.height) {
          shown.current = current.seq;
          scroller.scrollTop += box.top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
        }
      }
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(draw); };
    later();
    // The row may be drawn a moment after the list was asked for it.
    const again = setTimeout(later, 80);
    const observer = new MutationObserver(later);
    observer.observe(scroller, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); clearTimeout(again); cancelAnimationFrame(frame); CSS.highlights.delete('h5-chat-find'); CSS.highlights.delete('h5-chat-find-current'); };
  }, [root, query, current]);
}

// A result's snippet with its matches marked.
function Snippet({ match }) {
  const parts = [];
  // The line is cut at its end: it starts close before the first match, so that the match is in it.
  const first = match.ranges.length ? match.ranges[0][0] : 0;
  let at = first > LEAD ? first - LEAD : 0;
  if (at) parts.push('\u2026');
  for (const [start, end] of match.ranges) {
    parts.push(match.snippet.slice(at, start), <Box key={start} component="mark" sx={theme => ({ bgcolor: theme.chat.find.mark, color: 'inherit', borderRadius: '3px' })}>{match.snippet.slice(start, end)}</Box>);
    at = end;
  }
  parts.push(match.snippet.slice(at));
  return <>{parts}</>;
}

const labelOf = match => (match.kind === 'user' ? t('You') : match.kind === 'assistant' ? t('Claude')
  : match.tool_name ? (toolKind(match.tool_name).verb ? t(toolKind(match.tool_name).verb) : keep(toolLabel(match.tool_name))) : t('Tools'));

// `search(q, kind)`: the server's matches; `jump(match)` brings one into view and resolves to the key of its row, or null. `root`: the chat's element.
export function ChatFind({ root, phone, search, jump, onClose }) {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [found, setFound] = useState({ q: '', matches: [], more: false });
  const [index, setIndex] = useState(0);
  const [list, setList] = useState(true);
  const [current, setCurrent] = useState(null);
  const input = useRef(null);
  const seq = useRef(0);
  const request = useRef(0);
  useBackSurface(true, onClose);
  // Again after a moment: a menu it was opened from gives the focus back to its button as it closes.
  useEffect(() => {
    const focus = () => input.current?.focus({ preventScroll: true });
    focus();
    const later = setTimeout(focus, MENU_MS);
    return () => clearTimeout(later);
  }, []);
  const over = useOver(list && !phone, theme.chat.side, theme.chat.sideRoom);
  const beside = !phone && list && !over;
  // Layout effects: the activity panel, which comes back as find closes, sets the same attribute after this one is taken off.
  useLayoutEffect(() => {
    if (!beside) return undefined;
    document.documentElement.setAttribute('data-chat-panel', '');
    return () => document.documentElement.removeAttribute('data-chat-panel');
  }, [beside]);
  // A phone's find takes the header's place and hides the input box.
  useEffect(() => {
    if (!phone) return undefined;
    document.documentElement.setAttribute('data-chat-find', '');
    return () => document.documentElement.removeAttribute('data-chat-find');
  }, [phone]);
  useEffect(() => {
    const q = query.trim();
    const mine = ++request.current;
    if (!q) { setFound({ q: '', matches: [], more: false }); setCurrent(null); return undefined; }
    const timer = setTimeout(() => {
      search(q, kind).then(answer => {
        if (request.current !== mine) return;
        setFound({ q, matches: answer.matches || [], more: Boolean(answer.next) });
        setIndex(0);
      }, () => { if (request.current === mine) setFound({ q, matches: [], more: false, failed: true }); });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = async at => {
    const match = found.matches[at];
    if (!match) return;
    setIndex(at);
    const key = await jump(match);
    seq.current += 1;
    setCurrent(key ? { key, seq: seq.current } : null);
  };
  // A computer's conversation follows the newest match as it is found; a phone's waits for a tap.
  useEffect(() => { if (!phone && found.matches.length) void show(0); }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
  useMarks(root, found.q, current);
  const count = found.matches.length;
  // Newest first: older is further down the list.
  const step = way => { if (!count) return; if (phone) setList(false); void show((index + way + count) % count); };
  const button = (name, icon, label, onClick, more = null) => (
    <IconButton className={name} {...named(t(label))} onClick={onClick} sx={{ color: 'text.secondary', [TOUCH]: { width: 40, height: 44 } }} {...more}><Icon name={icon} size={20} /></IconButton>
  );
  const bar = (
    <Box className="h5-chat-find-bar" role="search" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, height: 40, pl: 1.5, pr: 1, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider', [TOUCH]: { height: 56, px: 0.5 } }}>
      {phone ? button('h5-chat-find-close', 'chevronLeft', 'Close search', onClose) : <Box component="span" sx={{ display: 'inline-flex', color: 'text.secondary', mr: 0.5 }}><Icon name="search" size={18} /></Box>}
      <InputBase inputRef={input} className="h5-chat-find-input" value={query} placeholder={t('Find in chat')} inputProps={{ 'aria-label': t('Find in chat'), autoComplete: 'off', enterKeyHint: 'search' }}
        onChange={event => { setQuery(event.target.value); setList(true); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
        }}
        sx={{ flex: '1 1 auto', minWidth: 0, fontSize: 14 }} />
      <Box component="span" className="h5-chat-find-count" role="status" sx={{ fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
        {query.trim() && found.q ? (count ? tfill('{1} of {2}', index + 1, found.more ? `${count}+` : count) : tfill('{1} of {2}', 0, 0)) : ''}
      </Box>
      {button('h5-chat-find-older', 'chevronUp', 'Older match', () => step(1), { disabled: !count })}
      {button('h5-chat-find-newer', 'chevronDown', 'Newer match', () => step(-1), { disabled: !count })}
      {button('h5-chat-find-list', 'chatList', 'Results list', () => setList(on => !on), { 'aria-pressed': list })}
      {phone ? null : button('h5-chat-find-close', 'close', 'Close search', onClose)}
    </Box>
  );
  const chips = (
    <Box className="h5-chat-find-kinds" sx={{ flex: '0 0 auto', display: 'flex', gap: 0.75, px: 1.5, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
      {KINDS.map(([value, label]) => (
        <Chip key={label} label={t(label)} size="small" variant="outlined" color={kind === value ? 'primary' : 'default'} aria-pressed={kind === value} data-kind={value || 'all'} onClick={() => setKind(value)}
          sx={{ [TOUCH]: { height: 32, minWidth: 56, borderRadius: '16px' } }} />
      ))}
    </Box>
  );
  const results = (
    <Box className="h5-chat-find-results" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
      {found.matches.map((match, at) => (
        <ButtonBase key={match.id} className="h5-chat-find-hit" data-kind={match.kind} aria-current={at === index} onClick={() => { if (phone) setList(false); void show(at); }}
          sx={theme => ({ display: 'block', width: '100%', textAlign: 'left', px: 1.5, py: 0.75, borderBottom: 1, borderColor: 'divider', bgcolor: at === index ? theme.chat.find.row : 'transparent', [TOUCH]: { minHeight: 48, py: 1 } })}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, fontSize: 11, color: 'text.disabled' }}>
            <span>{labelOf(match)}</span>
            <span translate="no">{clockTime(Date.parse(match.timestamp) || null, window.I18n && window.I18n.get() === 'zh' ? 'zh' : 'en')}</span>
          </Box>
          <Box translate="no" sx={{ fontSize: 12, color: 'text.secondary', ...ELLIPSIS, ...(match.kind.startsWith('tool') ? { typography: 'chatMono', fontSize: 12 } : null) }}><Snippet match={match} /></Box>
        </ButtonBase>
      ))}
      {!count ? (
        <Box sx={{ px: 1.5, py: 1, fontSize: 12, color: 'text.disabled' }}>
          {t(found.failed ? 'The search failed' : found.q && query.trim() ? 'No match in this chat' : 'Searches the whole chat, also tool calls and their output')}
        </Box>
      ) : null}
    </Box>
  );
  const marks = <GlobalStyles styles={{ '::highlight(h5-chat-find)': { backgroundColor: theme.chat.find.mark }, '::highlight(h5-chat-find-current)': { backgroundColor: theme.chat.find.current, color: theme.palette.common.black } }} />;
  if (phone) {
    return (
      <Portal>
        {marks}
        <Box id="h5-chat-find" sx={theme => ({ position: 'fixed', top: 0, left: 0, right: 0, bottom: list ? 0 : 'auto', zIndex: theme.zIndex.appBar + 2, display: 'flex', flexDirection: 'column', bgcolor: 'background.default', color: 'text.primary', pt: 'env(safe-area-inset-top)' })}>
          {bar}
          {list ? chips : null}
          {list ? results : null}
        </Box>
      </Portal>
    );
  }
  return (
    <>
      {marks}
      {bar}
      {list ? (
        <Portal>
          <Box component="aside" id="h5-chat-find" aria-label={t('Results list')}
            sx={theme => ({ position: 'fixed', top: over ? over.top : 0, right: 0, bottom: 0, width: theme.chat.side, zIndex: theme.zIndex.appBar - 1, display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, borderLeft: 1, borderColor: 'divider', color: 'text.primary', ...(over ? { boxShadow: theme.shadows[8] } : null) })}>
            {chips}
            {results}
          </Box>
        </Portal>
      ) : null}
    </>
  );
}
