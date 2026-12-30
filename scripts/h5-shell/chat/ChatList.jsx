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
import { tapCard } from './TapTranslate.jsx';

const LIMIT = 400; // rows drawn when the end is shown
const STEP = 200; // rows added when the person reads up to the top of them
const AT_END = 24;
const NEAR_TOP = 600;
const SEEN_EDGE = 24; // a background result counts as seen when this much of it is inside the view
// Chromium and Firefox keep the place themselves (scroll anchoring), also during a fling; WebKit has none, so the list corrects the position itself.
const NATIVE = () => typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto');

// The background results a row stands for: its own, or those of a shut group line.
const resultsOf = row => (row.type === 'bg' ? [row.key] : row.type === 'bg-group' && !row.open ? row.members.split('\n') : []);
// What a row stands for, to tell what is new at the end: a shut group line is its results, an open one only its members' own rows.
const atomsOf = row => (row.type === 'bg-group' ? resultsOf(row) : [row.key]);

// The reading column: at most `theme.chat.column` wide, in the middle, with the chat's side room.
export const column = theme => ({ boxSizing: 'border-box', width: '100%', maxWidth: theme.chat.column, mx: 'auto', px: `${theme.chat.gutter}px`, [TOUCH]: { px: `${theme.chat.gutterTouch}px` } });

// WebKit (Safari, the Mac app) paints a selection that runs past a block (a triple-click ends at the start of the next one) as full-width bars over the
// gaps between blocks, from every block flow on the way. A flex column paints none, so the list and the answer's wrappers are one. Not for a box that
// holds text of its own, or blocks whose margins must collapse (the markdown).
export const NO_GAP_PAINT = { display: 'flex', flexDirection: 'column' };

// The pills that float over the conversation: "Jump to latest", the new messages and the state of a kept conversation.
const pill = theme => ({
  position: 'absolute', left: '50%', transform: 'translateX(-50%)', height: theme.chat.pill.height, px: 2, whiteSpace: 'nowrap', borderRadius: `${theme.chat.radius.chip}px`, bgcolor: theme.chat.raised,
  color: 'text.primary', boxShadow: theme.shadows[4], fontSize: 12, zIndex: 1, '&:hover': { bgcolor: theme.chat.raised }, [TOUCH]: { height: 44, minHeight: 44, borderRadius: '22px' },
});

// `memory.place`: where the person was when the session was left: { follow, key, offset, left }. Left above the end, the list opens with the same row
// at the same place; left at the end, at the end, whatever came since.
// `jump`: { key, seq }, once per `seq`: that row is brought into view and marked for a moment.
// `onFill`: the view is not filled, older pages are wanted. `drawn`: how often a whole conversation was put there at once (then nothing fades in).
// `fresh`: what was new when the visit began ({ count, plus, key }, new-since.mjs); `onNew` brings its divider into view. `updating` / `stale`: a
// kept conversation is being brought up to date, or could not be (`retry`). `foot(covered)`: what stands in the room at the end (the suggestion
// line); `covered` while the person is away from the end or something else is there.
export function ChatList({ rows, renderRow, onReachTop, onFill = onReachTop, sends = 0, memory = {}, jump: target = null, drawn = 0, fresh: news = null, visit = 0, onNew, updating = false, stale = false, retry, onSeen, foot = null }) {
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
  const [above, setAbove] = useState(false); // the divider of what is new is above the view
  const [done, setDone] = useState(false); // it was in view, or the person wrote: the pill has gone for this visit
  // What a background result brings never moves the view: the end is not followed from then on, and its line is offered by a pill until it was seen.
  const known = useRef(null); // the keys of the rows that were there at the last render
  const unseen = useRef(new Set()); // the keys of new results whose line, or group line, was not in view yet
  const [marks, setMarks] = useState(() => new Map()); // row key -> how many new results it stands for, counted when the rows change
  const [results, setResults] = useState({ count: 0, waits: false, first: null });
  const paused = useRef(false); // following was stopped for a result, and the person has not scrolled since

  // While the end is followed the window keeps to the last LIMIT rows; scrolled up, nothing above the person is taken away.
  let start = Math.max(0, rows.length - LIMIT);
  if (!follow.current && window_.current.key !== null) {
    const pinned = window_.current.start === 0 ? 0 : rows.findIndex(row => row.key === window_.current.key);
    if (pinned >= 0) start = Math.min(start, pinned);
  }
  window_.current = { start, key: rows.length ? rows[start].key : null };
  const byKey = new Map(rows.map(row => [row.key, row]));
  const lineOf = new Map(rows.flatMap(row => resultsOf(row).map(key => [key, row]))); // a result -> the row that says it

  // The first row that ends below the top of the view.
  const remember = () => {
    const node = box.current;
    const list = content.current.children;
    let low = 0;
    let high = list.length;
    while (low < high) { const mid = (low + high) >> 1; if (list[mid].offsetTop + list[mid].offsetHeight > node.scrollTop) high = mid; else low = mid + 1; }
    // Never the divider: it goes to another place with a new visit, and the view must not go with it.
    if (low + 1 < list.length && list[low].dataset.key === 'new-since') low += 1;
    anchor.current = low < list.length ? { node: list[low], top: list[low].offsetTop } : null;
    last.current = node.scrollTop;
    height.current = node.scrollHeight;
    if (anchor.current && node.clientHeight) memory.place = { follow: follow.current, key: list[low].dataset.key, offset: list[low].offsetTop - node.scrollTop, left: left.current };
  };
  // A new visit has its own divider: the pill may come again.
  const visited = useRef(visit);
  // Where the divider of what is new is: in view it has done its work, above the view the pill says so.
  const lookForNew = () => {
    const node = box.current;
    if (!news || done || !node || !node.clientHeight || !content.current) return;
    const mark = content.current.querySelector('[data-key="new-since"]');
    if (mark && mark.offsetTop + mark.offsetHeight > node.scrollTop && mark.offsetTop < node.scrollTop + node.clientHeight) { setDone(true); return; }
    setAbove(!mark || mark.offsetTop < node.scrollTop);
  };
  // The empty room at the end (`foot`): the suggestion line floats in it, so a line that is only there does not count as in view.
  const endRoom = () => parseFloat(getComputedStyle(content.current).getPropertyValue('--h5-chat-end')) || 0;
  // The background results in view keep their shape from now on (`onSeen`). Lines in an opened group are not counted: the group stays whole.
  const lookForSeen = () => {
    const node = box.current;
    if (!onSeen || !node || !node.clientHeight || !content.current) return;
    const list = content.current.children;
    const top = node.scrollTop + SEEN_EDGE;
    const bottom = node.scrollTop + node.clientHeight - SEEN_EDGE - endRoom();
    let low = 0;
    let high = list.length;
    while (low < high) { const mid = (low + high) >> 1; if (list[mid].offsetTop + list[mid].offsetHeight > top) high = mid; else low = mid + 1; }
    for (let i = low; i < list.length && list[i].offsetTop < bottom; i += 1) {
      const row = byKey.get(list[i].dataset.key);
      const key = row && !row.grouped ? (row.type === 'bg' ? row.key : row.bg) : null;
      const line = key && byKey.get(key);
      if (line) onSeen(key, { open: line.open, full: Boolean(line.full) });
    }
  };
  // The new results that were not in view: what is in view now is dropped, the rest is what the pill says.
  const lookForResults = () => {
    const node = box.current;
    if (!node || !content.current || !node.clientHeight) return;
    const left_ = [];
    const bottom = node.scrollTop + node.clientHeight - endRoom();
    for (const key of unseen.current) {
      const row = lineOf.get(key);
      const at = row && content.current.querySelector(`[data-key="${CSS.escape(row.key)}"]`);
      // Seen: the line itself (its first 32px) is wholly in view, not only an edge of it at the bottom.
      if (!row || (at && at.offsetTop + Math.min(at.offsetHeight, 32) <= bottom && at.offsetTop >= node.scrollTop - 4)) unseen.current.delete(key);
      else left_.push(row);
    }
    const next = { count: left_.length, waits: left_.some(row => row.waits), first: left_.length ? left_[0].key : null };
    setResults(was => (was.count === next.count && was.waits === next.waits && was.first === next.first ? was : next));
  };
  const cardHolds = () => { const card = tapCard.get(); return Boolean(card && box.current && box.current.contains(card.root)); };
  // After anything changed what is drawn or how tall it is, before it is painted: to the end while following; else the remembered row stays put.
  const keep = () => {
    const node = box.current;
    if (!node || !content.current) return;
    if (restore.current) {
      const row = content.current.querySelector(`[data-key="${CSS.escape(restore.current.key)}"]`);
      if (row && !node.clientHeight) return; // not laid out yet
      if (row) node.scrollTop = row.offsetTop - restore.current.offset;
      restore.current = null;
    } else if (follow.current && !cardHolds()) { // an open translation card holds the view (claude-chat-tap-translate.md)
      if (node.scrollHeight - node.scrollTop - node.clientHeight > 0) node.scrollTop = node.scrollHeight;
    } else if (anchor.current && anchor.current.node.isConnected) {
      const moved = anchor.current.node.offsetTop - anchor.current.top;
      // Scroll anchoring does not act at the very top of the list, where older rows come in.
      if (moved && (!NATIVE() || node.scrollTop < 1)) node.scrollTop += moved;
    }
    remember();
    lookForNew();
    lookForSeen();
    lookForResults();
    if (held.current) { // the line is open or shut now: at the end the end is followed again
      held.current = false;
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < AT_END;
      setAway(!follow.current);
    }
  };
  const keeper = useRef(keep);
  keeper.current = keep;

  useLayoutEffect(() => {
    if (visited.current === visit) return;
    visited.current = visit;
    setDone(false);
    setAbove(false);
  }, [visit]);

  // The person sent a message: it goes to the end, also from further up, so that they see it arrive.
  const sent = useRef(sends);
  useLayoutEffect(() => {
    if (sent.current === sends) return;
    sent.current = sends;
    follow.current = true;
    setAway(false);
    setDone(true);
  }, [sends]);
  // Before the list is brought to its place: what is new at the end. A background turn's rows stop the following; the person's own next message
  // starts it again when they did not scroll since.
  const drawnBefore = useRef(drawn);
  useLayoutEffect(() => {
    const before = known.current;
    const whole = drawnBefore.current !== drawn;
    drawnBefore.current = drawn;
    if (!rows.length) return;
    const atoms = rows.flatMap(row => atomsOf(row).map(atom => ({ atom, row })));
    // The rows of an open group line stay known through their members.
    known.current = new Set(atoms.map(entry => entry.atom));
    if (!before || whole || updating) return;
    let from = atoms.length;
    while (from > 0 && !before.has(atoms[from - 1].atom)) from -= 1;
    const added = atoms.slice(from);
    const results = added.filter(({ atom }) => lineOf.has(atom));
    for (const { atom } of results) unseen.current.add(atom);
    if (follow.current && (results.length || added.some(({ row }) => row.bg || row.quiet))) {
      follow.current = false;
      paused.current = true;
      if (from > 0) left.current = atoms[from - 1].row.key;
      setAway(true);
    } else if (paused.current && added.some(({ row }) => row.type === 'user')) {
      follow.current = true;
      paused.current = false;
      setAway(false);
    }
  }, [rows, drawn, updating]);
  useLayoutEffect(() => keeper.current());
  useEffect(() => tapCard.subscribe(() => keeper.current()), []); // shut: the end is followed again
  // After that look: what a line or a group line stands for that is new and was not seen. It is said until the rows change again.
  useLayoutEffect(() => {
    const next = new Map();
    for (const key of unseen.current) {
      const row = lineOf.get(key);
      if (row) next.set(row.key, (next.get(row.key) || 0) + 1);
    }
    setMarks(was => (was.size === next.size && [...next].every(([key, count]) => was.get(key) === count) ? was : next));
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // A short conversation shows the new line at once: nothing is away.
  useLayoutEffect(() => {
    const node = box.current;
    if (paused.current && node && node.scrollHeight - node.scrollTop - node.clientHeight < AT_END) setAway(false);
  }, [rows]);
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
    if (Math.abs(node.scrollTop - last.current) > 1) paused.current = false;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    // Any step up leaves the end at once, so that following never pulls against a finger; coming down to the end takes it up again. A position that is
    // smaller because the content got shorter (code colours that arrive change a block's height) is the browser's step, not the person's.
    if (node.scrollTop < last.current && distance > 1 && node.scrollHeight >= height.current) follow.current = false;
    else if (distance < AT_END) follow.current = true;
    if (was && !follow.current) left.current = rows.length ? rows[rows.length - 1].key : null;
    remember();
    setAway(!follow.current);
    lookForNew();
    lookForSeen();
    lookForResults();
    if (!follow.current) older(); // at the end nothing older is asked for: the first screen came full
  };
  // Only a view that is really not filled asks for more by itself.
  useEffect(() => { const node = box.current; if (node && rows.length && node.clientHeight && node.scrollHeight <= node.clientHeight) onFill(); }, [rows.length, onFill]);
  const shownDrawn = useRef(drawn);
  useLayoutEffect(() => {
    if (!rows.length) return;
    const whole = shownDrawn.current !== drawn;
    shownDrawn.current = drawn;
    if (!seen.current) { seen.current = new Set(rows.map(row => row.key)); return; }
    let first = rows.length;
    while (first > 0 && !seen.current.has(rows[first - 1].key)) first -= 1;
    // A few new rows fade in; a whole conversation, or many at once, are simply there.
    if (!whole && !updating && rows.length - first <= 3) {
      for (const row of rows.slice(first)) {
        const node = content.current.querySelector(`[data-key="${CSS.escape(row.key)}"]`);
        if (node) arrive(node);
      }
    }
    for (const row of rows) seen.current.add(row.key);
  }, [rows, drawn, updating]);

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
  // The pill's tap: the oldest result line that was not seen is brought near the top.
  const toResult = () => {
    const node = content.current.querySelector(`[data-key="${CSS.escape(results.first)}"]`);
    if (!node) return;
    follow.current = false;
    paused.current = false;
    box.current.scrollTop = Math.max(0, node.offsetTop - 16);
    remember();
    setAway(box.current.scrollHeight - box.current.scrollTop - box.current.clientHeight >= AT_END);
    lookForResults();
  };
  const jump = () => { paused.current = false; follow.current = true; setAway(false); setVersion(value => value + 1); keep(); };
  const from = away ? rows.findIndex(row => row.key === left.current) : -1;
  const fresh = from < 0 ? 0 : rows.slice(from + 1).filter(row => (row.type === 'text' && !row.depth) || row.type === 'user').length;
  return (
    <Box sx={{ position: 'relative', flex: '1 1 0', minHeight: 48, display: 'flex' }}>
      <Box ref={box} className="h5-chat-scroll" onScroll={note} onClickCapture={hold} tabIndex={0} aria-label={t('Conversation')} role="log"
        // Its own stacking context: nothing raised inside the conversation (a message's actions) paints over "Jump to latest" or takes its tap.
        sx={{ isolation: 'isolate', flex: '1 1 auto', minWidth: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', outline: 'none' }}>
        <Box ref={content} sx={theme => ({ position: 'relative', ...NO_GAP_PAINT, ...column(theme), pt: 1, pb: 1.5, [TOUCH]: { ...column(theme)[TOUCH], pb: 2 },
          // The empty room for the suggestion line is always there, so nothing moves when it comes or goes.
          ...(foot ? { '--h5-chat-end': `${theme.chat.suggestion.room}px`, pb: `${12 + theme.chat.suggestion.room}px`, [TOUCH]: { ...column(theme)[TOUCH], '--h5-chat-end': `${theme.chat.suggestion.roomTouch}px`, pb: `${16 + theme.chat.suggestion.roomTouch}px` } } : null) })} data-rows={rows.length}>
          {rows.slice(start).map(row => <Box key={row.key} data-key={row.key} sx={{ display: 'flow-root' }}>{renderRow(marks.has(row.key) && !(row.type === 'bg-group' && row.open) ? { ...row, fresh: marks.get(row.key) } : row)}</Box>)}
        </Box>
      </Box>
      {foot ? foot(away || Boolean(results.count) || updating || stale) : null}
      {news && above && !done ? (
        <Button size="small" variant="contained" color="inherit" className="h5-chat-new" onClick={onNew} startIcon={<Icon name="arrowUp" size={16} />} data-count={news.count}
          sx={theme => ({ ...pill(theme), top: theme.chat.pill.edge, color: theme.chat.pill.text, border: 1, borderColor: theme.chat.line })}>{news.count === 1 && !news.plus ? t('1 new message') : tfill('{1} new messages', `${news.count}${news.plus ? '+' : ''}`)}</Button>
      ) : null}
      {updating || stale ? (
        <Box className={stale ? 'h5-chat-stale' : 'h5-chat-updating'} role="status" sx={theme => ({
          ...pill(theme), position: 'absolute', display: 'flex', alignItems: 'center', gap: 0.5, bottom: away ? theme.chat.pill.above : theme.chat.pill.edge, height: theme.chat.pill.quiet,
          px: 1.5, fontSize: theme.chat.pill.quietText, color: 'text.secondary', border: 1, borderColor: theme.chat.line, pointerEvents: stale ? 'auto' : 'none',
          [TOUCH]: stale ? { height: 44, minHeight: 44, borderRadius: '22px' } : { height: theme.chat.pill.quiet, minHeight: 0 }, ...(stale ? { pr: 0.5 } : null),
        })}>
          {stale ? `${t('Not up to date')} \u00b7` : t('Updating\u2026')}
          {stale ? <Button size="small" className="h5-chat-refresh" onClick={retry} sx={{ fontSize: 'inherit', minWidth: 0, [TOUCH]: { minWidth: 44, minHeight: 44 } }}>{t('Retry')}</Button> : null}
        </Box>
      ) : null}
      {results.count ? (
        <Button size="small" variant="contained" color="inherit" className="h5-chat-results" onClick={toResult} startIcon={<Icon name="arrowDown" size={16} />} data-count={results.count} data-waits={results.waits || undefined}
          sx={theme => ({ ...pill(theme), bottom: theme.chat.pill.edge, [TOUCH]: { ...pill(theme)[TOUCH], bottom: 16 }, ...(results.waits ? { bgcolor: 'notice.main', color: 'notice.contrastText', '&:hover': { bgcolor: 'notice.main' } } : null) })}>
          {`${results.count === 1 ? t('1 new result') : tfill('{1} new results', results.count)}${results.waits ? ` \u00b7 ${t('Needs your decision')}` : ''}`}
        </Button>
      ) : away ? (
        <Button size="small" variant="contained" color="inherit" className="h5-chat-latest" onClick={jump} startIcon={<Icon name="arrowDown" size={16} />} data-count={fresh || undefined}
          sx={theme => ({ ...pill(theme), bottom: theme.chat.pill.edge, [TOUCH]: { ...pill(theme)[TOUCH], bottom: 16 } })}>{fresh ? `${t('Jump to latest')} · ${tfill('{1} new', fresh)}` : t('Jump to latest')}</Button>
      ) : null}
    </Box>
  );
}
