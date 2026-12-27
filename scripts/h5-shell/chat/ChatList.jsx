// The transcript as a plain list ("Windowing" in docs/design/claude-chat-page.md): rows in normal flow, so every height is exact and the browser does
// the scrolling; at most LIMIT rows from the end are drawn and more come as the person reads upward. The bottom is followed while the person is there,
// and the row they look at stays where it is when something above it changes. Only this file knows how the list scrolls; the rows' look is chat-rows.jsx.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { arrive } from '../motion.mjs';

const LIMIT = 400; // rows drawn when the end is shown
const STEP = 200; // rows added when the person reads up to the top of them
const AT_END = 24;
const NEAR_TOP = 600;
// Chromium and Firefox keep the place themselves (scroll anchoring), also during a fling; WebKit has none, so the list corrects the position itself.
const NATIVE = () => typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto');

// The reading column: at most `theme.chat.column` wide, in the middle, with the chat's side room.
export const column = theme => ({ boxSizing: 'border-box', width: '100%', maxWidth: theme.chat.column, mx: 'auto', px: `${theme.chat.gutter}px`, [TOUCH]: { px: `${theme.chat.gutterTouch}px` } });

// `memory.place`: where the person was when the session was left: { follow, key, offset, left }. Left above the end, the list opens with the same row
// at the same place; left at the end, at the end, whatever came since.
// `jump`: { key, seq }, once per `seq`: that row is brought into view and marked for a moment.
export function ChatList({ rows, renderRow, onReachTop, sends = 0, memory = {}, jump: target = null }) {
  const [back] = useState(() => (memory.place && !memory.place.follow && rows.some(row => row.key === memory.place.key) ? memory.place : null));
  const restore = useRef(back);
  const box = useRef(null);
  const content = useRef(null);
  const follow = useRef(!back);
  const last = useRef(0); // the scroll position at the last scroll event: smaller now means the person went up
  const height = useRef(0); // the content's height at that time
  const anchor = useRef(null); // { node, top }: the row at the top of the view and where it was in the content
  const window_ = useRef({ start: back ? -1 : 0, key: back ? back.key : null }); // the first row drawn
  const seen = useRef(null); // the keys already shown once: a new one at the end fades in
  const [version, setVersion] = useState(0);
  const [away, setAway] = useState(Boolean(back));
  const left = useRef(back ? back.left : null); // the key of the last row when the person left the end: what came after it is counted on the pill
  const held = useRef(false); // the person opens or closes a line: what they see stays, also at the end

  // While the end is followed the window keeps to the last LIMIT rows; scrolled up, nothing above the person is taken away.
  let start = Math.max(0, rows.length - LIMIT);
  if (!follow.current && window_.current.key !== null) {
    const pinned = window_.current.start === 0 ? 0 : rows.findIndex(row => row.key === window_.current.key);
    if (pinned >= 0) start = Math.min(start, pinned);
  }
  window_.current = { start, key: rows.length ? rows[start].key : null };

  // The first row that ends below the top of the view.
  const remember = () => {
    const node = box.current;
    const list = content.current.children;
    let low = 0;
    let high = list.length;
    while (low < high) { const mid = (low + high) >> 1; if (list[mid].offsetTop + list[mid].offsetHeight > node.scrollTop) high = mid; else low = mid + 1; }
    anchor.current = low < list.length ? { node: list[low], top: list[low].offsetTop } : null;
    last.current = node.scrollTop;
    height.current = node.scrollHeight;
    if (anchor.current && node.clientHeight) memory.place = { follow: follow.current, key: list[low].dataset.key, offset: list[low].offsetTop - node.scrollTop, left: left.current };
  };
  // After anything changed what is drawn or how tall it is, before it is painted: to the end while following; else the remembered row stays put.
  const keep = () => {
    const node = box.current;
    if (!node || !content.current) return;
    if (restore.current) {
      const row = content.current.querySelector(`[data-key="${CSS.escape(restore.current.key)}"]`);
      if (row && !node.clientHeight) return; // not laid out yet
      if (row) node.scrollTop = row.offsetTop - restore.current.offset;
      restore.current = null;
    } else if (follow.current) {
      if (node.scrollHeight - node.scrollTop - node.clientHeight > 0) node.scrollTop = node.scrollHeight;
    } else if (anchor.current && anchor.current.node.isConnected) {
      const moved = anchor.current.node.offsetTop - anchor.current.top;
      // Scroll anchoring does not act at the very top of the list, where older rows come in.
      if (moved && (!NATIVE() || node.scrollTop < 1)) node.scrollTop += moved;
    }
    remember();
    if (held.current) { // the line is open or shut now: at the end the end is followed again
      held.current = false;
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < AT_END;
      setAway(!follow.current);
    }
  };
  const keeper = useRef(keep);
  keeper.current = keep;

  // The person sent a message: it goes to the end, also from further up, so that they see it arrive.
  const sent = useRef(sends);
  useLayoutEffect(() => {
    if (sent.current === sends) return;
    sent.current = sends;
    follow.current = true;
    setAway(false);
  }, [sends]);
  useLayoutEffect(() => keeper.current());
  // Heights that change without a new render of the list (code colours that load, a picture, a cut text shown) and a view that changes its own
  // height (the keyboard, a request).
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => keeper.current());
    observer.observe(content.current);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const older = () => {
    const node = box.current;
    if (node.scrollTop >= NEAR_TOP || node.scrollHeight <= node.clientHeight) return;
    if (window_.current.start > 0) {
      const first = Math.max(0, window_.current.start - STEP);
      window_.current = { start: first, key: rows[first].key };
      setVersion(value => value + 1);
    } else onReachTop();
  };
  const note = () => {
    const was = follow.current;
    const node = box.current;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    // Any step up leaves the end at once, so that following never pulls against a finger; coming down to the end takes it up again. A position that is
    // smaller because the content got shorter (code colours that arrive change a block's height) is the browser's step, not the person's.
    if (node.scrollTop < last.current && distance > 1 && node.scrollHeight >= height.current) follow.current = false;
    else if (distance < AT_END) follow.current = true;
    if (was && !follow.current) left.current = rows.length ? rows[rows.length - 1].key : null;
    remember();
    setAway(!follow.current);
    older();
  };
  // A short transcript (the older page did not fill the view) asks for more by itself.
  useEffect(() => { const node = box.current; if (node && rows.length && node.clientHeight && node.scrollHeight <= node.clientHeight + 200) onReachTop(); }, [rows.length, onReachTop]);
  useLayoutEffect(() => {
    if (!rows.length) return;
    if (!seen.current) { seen.current = new Set(rows.map(row => row.key)); return; }
    for (let index = rows.length - 1; index >= 0 && !seen.current.has(rows[index].key); index -= 1) {
      const node = content.current.querySelector(`[data-key="${CSS.escape(rows[index].key)}"]`);
      if (node) arrive(node);
    }
    for (const row of rows) seen.current.add(row.key);
  }, [rows]);

  const jumped = useRef(target ? target.seq : 0);
  useLayoutEffect(() => {
    if (!target || jumped.current === target.seq) return;
    const index = rows.findIndex(row => row.key === target.key);
    if (index < 0) return;
    follow.current = false;
    if (index < window_.current.start) { window_.current = { start: index, key: rows[index].key }; setVersion(value => value + 1); return; }
    const node = content.current.querySelector(`[data-key="${CSS.escape(target.key)}"]`);
    if (!node) return;
    jumped.current = target.seq;
    left.current = rows[rows.length - 1].key;
    box.current.scrollTop = Math.max(0, node.offsetTop - 16);
    remember();
    setAway(box.current.scrollHeight - box.current.scrollTop - box.current.clientHeight >= AT_END);
    const mark = node.querySelector('[data-decision]');
    if (mark) { mark.setAttribute('data-jumped', ''); setTimeout(() => mark.removeAttribute('data-jumped'), 1600); }
  }, [target, rows, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const hold = event => {
    if (!event.target.closest || !event.target.closest('[aria-expanded], .h5-chat-more')) return;
    if (follow.current && rows.length) left.current = rows[rows.length - 1].key;
    follow.current = false;
    remember();
    held.current = true;
  };
  const jump = () => { follow.current = true; setAway(false); setVersion(value => value + 1); keep(); };
  const from = away ? rows.findIndex(row => row.key === left.current) : -1;
  const fresh = from < 0 ? 0 : rows.slice(from + 1).filter(row => (row.type === 'text' && !row.depth) || row.type === 'user').length;
  return (
    <Box sx={{ position: 'relative', flex: '1 1 0', minHeight: 48, display: 'flex' }}>
      <Box ref={box} className="h5-chat-scroll" onScroll={note} onClickCapture={hold} tabIndex={0} aria-label={t('Conversation')} role="log"
        // Its own stacking context: nothing raised inside the conversation (a message's actions) paints over "Jump to latest" or takes its tap.
        sx={{ isolation: 'isolate', flex: '1 1 auto', minWidth: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', outline: 'none' }}>
        <Box ref={content} sx={theme => ({ position: 'relative', display: 'flow-root', ...column(theme), pt: 1, pb: 1.5, [TOUCH]: { ...column(theme)[TOUCH], pb: 2 } })} data-rows={rows.length}>
          {rows.slice(start).map(row => <Box key={row.key} data-key={row.key} sx={{ display: 'flow-root' }}>{renderRow(row)}</Box>)}
        </Box>
      </Box>
      {away ? (
        <Button size="small" variant="contained" color="inherit" className="h5-chat-latest" onClick={jump} startIcon={<Icon name="arrowDown" size={16} />} data-count={fresh || undefined}
          sx={theme => ({
            position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: 12, height: 36, px: 2, whiteSpace: 'nowrap', borderRadius: `${theme.chat.radius.chip}px`, bgcolor: theme.chat.raised,
            color: 'text.primary', boxShadow: theme.shadows[4], fontSize: 12, '&:hover': { bgcolor: theme.chat.raised }, [TOUCH]: { bottom: 16, height: 44, minHeight: 44, borderRadius: '22px' },
          })}>{fresh ? `${t('Jump to latest')} · ${tfill('{1} new', fresh)}` : t('Jump to latest')}</Button>
      ) : null}
    </Box>
  );
}
