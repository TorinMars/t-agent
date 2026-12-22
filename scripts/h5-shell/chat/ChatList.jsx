// The transcript as a windowed list ("Windowing" in docs/design/claude-chat-page.md): only the rows near the view are in the DOM, their heights are
// measured, the bottom is followed while the person is there, and a row keeps its place while older rows come in above it.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { arrive } from '../motion.mjs';

const ESTIMATE = 28;
const OVER = 600; // px drawn above and below the view
const AT_END = 24;
const NEAR_TOP = 200;

export function ChatList({ rows, renderRow, onReachTop, footer, sends = 0 }) {
  const box = useRef(null);
  const heights = useRef(new Map());
  const follow = useRef(true);
  const anchor = useRef(null); // { key, delta }: the row at the top of the view and how far it is scrolled past
  const seen = useRef(null); // the keys already shown once: a new one at the end fades in
  const [, setVersion] = useState(0);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [away, setAway] = useState(false);
  const offsets = [0];
  for (const row of rows) offsets.push(offsets[offsets.length - 1] + (heights.current.get(row.key) || ESTIMATE));
  const total = offsets[rows.length];
  const first = useMemo(() => new Map(rows.map((row, index) => [row.key, index])), [rows]);
  const layout = useRef({ rows, offsets, first });
  layout.current = { rows, offsets, first };

  const find = value => { // the first row that ends below `value`
    let low = 0;
    let high = rows.length;
    while (low < high) { const mid = (low + high) >> 1; if (offsets[mid + 1] > value) high = mid; else low = mid + 1; }
    return low;
  };
  const top = follow.current ? Math.max(0, total - view.height) : view.top;
  const start = Math.max(0, find(top - OVER));
  const end = Math.min(rows.length, find(top + view.height + OVER) + 1);

  const observer = useRef(null);
  if (!observer.current && typeof ResizeObserver !== 'undefined') {
    observer.current = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const key = entry.target.dataset.key;
        const height = entry.borderBoxSize && entry.borderBoxSize[0] ? entry.borderBoxSize[0].blockSize : entry.target.getBoundingClientRect().height;
        if (key && height > 0 && heights.current.get(key) !== height) { heights.current.set(key, height); changed = true; }
      }
      if (changed) setVersion(value => value + 1);
    });
  }
  useEffect(() => () => observer.current && observer.current.disconnect(), []);
  const measure = useCallback(node => {
    if (!node || !observer.current) return undefined;
    observer.current.observe(node);
    return () => observer.current.unobserve(node);
  }, []);

  const place = () => {
    const node = box.current;
    if (!node) return;
    if (follow.current) node.scrollTop = node.scrollHeight;
    else if (anchor.current) {
      const index = layout.current.first.get(anchor.current.key);
      if (index !== undefined) {
        const wanted = layout.current.offsets[index] + anchor.current.delta;
        if (Math.abs(node.scrollTop - wanted) > 1) node.scrollTop = wanted;
      }
    }
  };
  // The person sent a message: it goes to the end, also from further up, so that they see it arrive.
  const sent = useRef(sends);
  useLayoutEffect(() => {
    if (sent.current === sends) return;
    sent.current = sends;
    follow.current = true;
    setAway(false);
  }, [sends]);
  useLayoutEffect(place);

  const note = () => {
    const node = box.current;
    const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < AT_END;
    follow.current = atEnd;
    const { rows: list, offsets: at } = layout.current;
    let index = 0;
    while (index < list.length - 1 && at[index + 1] <= node.scrollTop) index += 1;
    anchor.current = list.length ? { key: list[index].key, delta: node.scrollTop - at[index] } : null;
    setAway(!atEnd);
    setView(value => (value.top === node.scrollTop && value.height === node.clientHeight ? value : { top: node.scrollTop, height: node.clientHeight }));
    if (node.scrollTop < NEAR_TOP && node.scrollHeight > node.clientHeight) onReachTop();
  };
  // The view changes its height (the keyboard, a request): the end stays in sight.
  useEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const size = new ResizeObserver(() => {
      setView({ top: node.scrollTop, height: node.clientHeight });
      if (follow.current) node.scrollTop = node.scrollHeight;
    });
    size.observe(node);
    setView({ top: node.scrollTop, height: node.clientHeight });
    return () => size.disconnect();
  }, []);
  // A short transcript (the older page did not fill the view) asks for more by itself.
  useEffect(() => { const node = box.current; if (node && view.height && node.scrollHeight <= node.clientHeight + NEAR_TOP && rows.length) onReachTop(); }, [rows.length, view.height, onReachTop]);
  useLayoutEffect(() => {
    if (!rows.length) return;
    if (!seen.current) { seen.current = new Set(rows.map(row => row.key)); return; }
    for (let index = rows.length - 1; index >= 0 && !seen.current.has(rows[index].key); index -= 1) {
      const node = box.current && box.current.querySelector(`[data-key="${CSS.escape(rows[index].key)}"]`);
      if (node) arrive(node);
    }
    for (const row of rows) seen.current.add(row.key);
  }, [rows]);

  const jump = () => { follow.current = true; setAway(false); place(); note(); };
  return (
    <Box sx={{ position: 'relative', flex: '1 1 0', minHeight: 48, display: 'flex' }}>
      <Box ref={box} className="h5-chat-scroll" onScroll={note} tabIndex={0} aria-label={t('Conversation')} role="log"
        sx={{ flex: '1 1 auto', minWidth: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', overflowAnchor: 'none', WebkitOverflowScrolling: 'touch', outline: 'none' }}>
        <Box sx={{ position: 'relative', height: total, mt: 0 }} data-rows={rows.length}>
          {rows.slice(start, end).map((row, n) => (
            <Box key={row.key} data-key={row.key} ref={measure} sx={{ position: 'absolute', left: 0, right: 0, display: 'flow-root' }} style={{ top: offsets[start + n] }}>
              {renderRow(row)}
            </Box>
          ))}
        </Box>
        {footer}
      </Box>
      {away ? (
        <Button size="small" variant="contained" className="h5-chat-latest" onClick={jump}
          sx={{ position: 'absolute', right: 12, bottom: 8, minHeight: 28, py: 0, typography: 'caption', fontWeight: 500, [TOUCH]: { minHeight: 44 } }}>{t('Jump to latest')}</Button>
      ) : null}
    </Box>
  );
}
