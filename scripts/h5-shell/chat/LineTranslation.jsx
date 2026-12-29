// The whole translation as one Chinese line a sentence, paired with the English of the reply ("Reading help" in docs/design/claude-chat-page.md).
// Pointing at (or tapping) either side lights both; the English side is a box of its own behind the text (`SentenceLight`, as the marks of reading
// help): the answer's DOM is React's and is not touched. The numbers are `theme.chat.help`.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Portal from '@mui/material/Portal';
import { useTheme } from '@mui/material/styles';
import { t } from '../common.jsx';
import { arrive } from '../motion.mjs';
import { collect, rectsOf } from './reading-help-dom.mjs';
import { readingHelp } from './ReadingHelp.jsx';
import { tapCard } from './TapTranslate.jsx';
import { litOf, locate, outOfView, pairs, pinAfterTap, sentenceHolding, sentencesOf } from './line-pairs.mjs';

// ---- The English side ----
export function SentenceLight({ turn, root }) {
  useEffect(() => pairs.add(turn, root), [turn, root]);
  const lit = useSyncExternalStore(pairs.subscribe, () => { const now = pairs.lit(); return now && now.root === root ? now : null; });
  const [boxes, setBoxes] = useState([]);
  const layer = useRef(null);
  const theme = useTheme();
  const measure = useCallback(() => {
    if (!lit) { setBoxes(was => (was.length ? [] : was)); return; }
    const origin = root.getBoundingClientRect();
    const next = rectsOf(collect(root), lit.start, lit.end).map(rect => ({ x: rect.left - origin.left, y: rect.top - origin.top - 1, width: rect.width, height: rect.height + 2 }));
    setBoxes(was => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [root, lit]);
  useLayoutEffect(() => {
    measure();
    const size = new ResizeObserver(measure);
    size.observe(root);
    return () => size.disconnect();
  }, [root, measure]);
  useLayoutEffect(() => { if (lit) arrive(layer.current); }, [lit]);
  const set = theme.chat.help;
  return (
    <Box ref={layer} aria-hidden="true" className="h5-chat-pair-lights" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {boxes.map((box, index) => (
        // eslint-disable-next-line react/no-array-index-key
        <Box key={index} className="h5-chat-pair-light" sx={{ position: 'absolute', left: box.x, top: box.y, width: box.width, height: box.height, bgcolor: set.pair, borderRadius: `${set.tintRadius}px` }} />
      ))}
    </Box>
  );
}

// ---- The Chinese side ----
const HEADING = { fontWeight: 600 };
function Line({ id, sentence, lit, Markdown, whole }) {
  const theme = useTheme();
  const set = theme.chat.help;
  const paired = sentence.pair;
  // A block that has several lines of its own (a list or a table inside a fallback) is lit as a box; a sentence only behind its words.
  const inline = !whole || !sentence.zh.includes('\n');
  const tint = { bgcolor: set.pair };
  return (
    <Box className="h5-chat-zl" lang="zh" data-pair={paired ? id : undefined} data-lit={lit || undefined}
      sx={{
        minWidth: 0, ...(paired ? { cursor: 'pointer' } : null),
        ...(inline ? { '& .h5-chat-md > p': { display: 'inline', borderRadius: `${set.tintRadius}px`, py: '1px', boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone' } } : { borderRadius: `${set.tintRadius}px` }),
        ...(lit ? (inline ? { '& .h5-chat-md > p': { display: 'inline', borderRadius: `${set.tintRadius}px`, py: '1px', boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone', ...tint } } : tint) : null),
      }}>
      <Markdown text={sentence.zh} />
    </Box>
  );
}

// The blocks of one piece: list items that follow each other share one list.
function groupsOf(blocks) {
  const groups = [];
  blocks.forEach((block, b) => {
    const last = groups[groups.length - 1];
    if (block.kind === 'item' && last && last.items && last.items[0].block.ordered === block.ordered) last.items.push({ block, b });
    else groups.push(block.kind === 'item' ? { items: [{ block, b }] } : { block, b });
  });
  return groups;
}

function Piece({ p, blocks, lit, Markdown }) {
  const lines = (block, b) => block.sentences.map((sentence, s) => {
    const id = `${p}.${b}.${s}`;
    // eslint-disable-next-line react/no-array-index-key
    return <Line key={s} id={id} sentence={sentence} whole={block.whole} lit={lit === id} Markdown={Markdown} />;
  });
  return groupsOf(blocks).map((group, index) => (group.items ? (
    // eslint-disable-next-line react/no-array-index-key
    <Box key={index} component={group.items[0].block.ordered ? 'ol' : 'ul'} start={group.items[0].block.start} sx={{ m: 0, mb: 1, pl: 2.25, '&:last-child': { mb: 0 } }}>
      {group.items.map(({ block, b }) => <Box component="li" key={b} sx={{ ml: (block.depth || 0) * 2, typography: 'chat' }}>{lines(block, b)}</Box>)}
    </Box>
  ) : (
    // eslint-disable-next-line react/no-array-index-key
    <Box key={index} className="h5-chat-zg" sx={{ mb: 1, '&:last-child': { mb: 0 }, ...(group.block.kind === 'heading' ? HEADING : null), ...(group.block.kind === 'quote' ? { pl: 1.5, borderLeft: 2, borderColor: 'divider' } : null) }}>{lines(group.block, group.b)}</Box>
  )));
}

// ---- The pairing ----
// Listens for the pointer and the taps over both sides of one reply, and says where the partner is when it is out of sight.
function usePairs(turn, parts, box, touch) {
  const sentences = useMemo(() => sentencesOf(parts), [parts]);
  const [hover, setHover] = useState(null);
  const [pin, setPin] = useState(null);
  const pop = useSyncExternalStore(readingHelp.subscribe, () => { const open = readingHelp.pop(); return open && open.turn === turn ? open : null; });
  // A translation card open on a word keeps its sentence lit too.
  const card = useSyncExternalStore(tapCard.subscribe, () => { const open = tapCard.get(); return open && open.mode === 'tap' && open.key === turn ? open : null; });
  const rows = useSyncExternalStore(pairs.subscribe, () => pairs.roots(turn).length);
  const [edge, setEdge] = useState(null);
  const cache = useRef(null);
  // The drawn rows in page order and where each sentence stands in them; read again after the answer is drawn anew.
  const places = useCallback(() => {
    if (!cache.current) {
      const roots = pairs.roots(turn).filter(root => root.isConnected).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      const found = roots.map(collect);
      cache.current = { roots, found, at: locate(found.map(row => row.text), sentences) };
    }
    return cache.current;
  }, [turn, sentences]);
  useEffect(() => {
    cache.current = null;
    const changes = new MutationObserver(() => { cache.current = null; });
    for (const root of pairs.roots(turn)) changes.observe(root, { childList: true, subtree: true, characterData: true });
    return () => changes.disconnect();
  }, [turn, rows, sentences]);

  // The pair under a place on the screen: a Chinese line, or an English sentence of the reply.
  const at = useCallback((target, x, y) => {
    if (!target || !target.closest) return null;
    const line = target.closest('[data-pair]');
    if (line && box.current && box.current.contains(line)) return { id: line.dataset.pair, src: 'zh' };
    if (target.closest('a, button, .h5-chat-code')) return null;
    const { roots, found, at: where } = places();
    const row = roots.findIndex(root => root.contains(target));
    if (row < 0) return null;
    for (const [id, place] of where) {
      if (place.row === row && rectsOf(found[row], place.start, place.end).some(rect => x >= rect.left && x <= rect.right && y >= rect.top - 3 && y <= rect.bottom + 3)) return { id, src: 'en' };
    }
    return null;
  }, [box, places]);

  useEffect(() => {
    if (touch) {
      setHover(null);
      const tap = event => {
        if (String(window.getSelection() || '')) return;
        const open = readingHelp.pop();
        // A tapped word opened its popover, which keeps its sentence lit.
        if (open && open.turn === turn && open.root.contains(event.target)) { setPin(null); return; }
        const tapped = tapCard.get();
        if (tapped && tapped.key === turn && tapped.root.contains(event.target)) { setPin(null); return; }
        setPin(was => pinAfterTap(was, at(event.target, event.clientX, event.clientY)));
      };
      document.addEventListener('click', tap);
      const free = pairs.hitTest(turn, event => Boolean(at(event.target, event.clientX, event.clientY)));
      return () => { document.removeEventListener('click', tap); free(); };
    }
    setPin(null);
    const move = event => {
      if (event.pointerType === 'touch') return;
      // Over the word popover the light stays as it was.
      if (event.target.closest && event.target.closest('.h5-chat-word')) return;
      const hit = at(event.target, event.clientX, event.clientY);
      setHover(was => (was && hit && was.id === hit.id && was.src === hit.src ? was : hit));
    };
    const leave = () => setHover(null);
    document.addEventListener('pointermove', move);
    document.documentElement.addEventListener('pointerleave', leave);
    return () => { document.removeEventListener('pointermove', move); document.documentElement.removeEventListener('pointerleave', leave); };
  }, [turn, touch, at]);

  const [word, setWord] = useState(null);
  useEffect(() => {
    const shown = pop ? { root: pop.root, start: pop.start } : card ? { root: card.root, start: card.spans[0].start } : null;
    if (!shown) { setWord(null); return; }
    const { roots, at: where } = places();
    const id = sentenceHolding(where, roots.indexOf(shown.root), shown.start);
    setWord(id === null ? null : { id, src: 'en' });
  }, [pop, card, places, rows]);
  const lit = litOf({ hover, word, pin });
  const id = lit ? lit.id : null;
  const src = lit ? lit.src : null;

  const look = useCallback(() => {
    const scroller = box.current && box.current.closest('.h5-chat-scroll');
    const { roots, found, at: where } = id === null ? { roots: [], found: [], at: new Map() } : places();
    const place = where.get(id);
    pairs.light(place ? { turn, root: roots[place.row], start: place.start, end: place.end } : null);
    let rect = null;
    if (scroller && id !== null) {
      if (src === 'en') {
        const line = box.current.querySelector(`[data-pair="${id}"]`);
        rect = line ? line.getBoundingClientRect() : null;
      } else if (place) {
        const rects = rectsOf(found[place.row], place.start, place.end);
        if (rects.length) rect = { top: Math.min(...rects.map(item => item.top)), bottom: Math.max(...rects.map(item => item.bottom)) };
      }
    }
    const view = scroller ? scroller.getBoundingClientRect() : null;
    const dir = view ? outOfView(rect, view) : '';
    const next = dir ? { dir, src, left: view.left, width: view.width, top: view.top, bottom: window.innerHeight - view.bottom } : null;
    setEdge(was => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [turn, box, id, src, places]);
  useLayoutEffect(() => { look(); }, [look, rows]);
  useEffect(() => {
    if (id === null) return undefined;
    document.addEventListener('scroll', look, true);
    window.addEventListener('resize', look);
    return () => { document.removeEventListener('scroll', look, true); window.removeEventListener('resize', look); };
  }, [id, look]);
  useEffect(() => () => pairs.light(null), []);
  return { lit: id, edge };
}

const EDGE_WORDS = {
  en: { above: '\u2191 The Chinese is above', below: '\u2193 The Chinese is below' },
  zh: { above: '\u2191 The English is above', below: '\u2193 The English is below' },
};
function Edge({ edge }) {
  const theme = useTheme();
  const set = theme.chat.help.outOfView;
  const node = useRef(null);
  useLayoutEffect(() => { arrive(node.current); }, [edge.dir]);
  return (
    <Box ref={node} role="status" className="h5-chat-pair-edge" data-dir={edge.dir}
      sx={{
        position: 'fixed', left: edge.left, width: edge.width, height: set.height, ...(edge.dir === 'above' ? { top: edge.top, borderBottom: 1 } : { bottom: edge.bottom, borderTop: 1 }), borderColor: 'divider',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: set.text, color: 'text.secondary', bgcolor: set.ground, pointerEvents: 'none', zIndex: theme.zIndex.appBar - 1,
      }}>
      {t(EDGE_WORDS[edge.src][edge.dir])}
    </Box>
  );
}

// The translation's parts: the code blocks as one dim line each, the translated pieces as lines. `Markdown` is the chat's own.
export function LineTranslation({ turn, parts, touch, Markdown }) {
  const box = useRef(null);
  const { lit, edge } = usePairs(turn, parts, box, touch);
  return (
    <Box ref={box} className="h5-chat-lines">
      {parts.map((part, p) => {
        if (part.type === 'code') {
          // eslint-disable-next-line react/no-array-index-key
          return <Box key={p} className="h5-chat-translation-code" sx={{ typography: 'caption', color: 'text.disabled', mb: 1, '&:last-child': { mb: 0 } }}>{t('Code block not translated')}</Box>;
        }
        // eslint-disable-next-line react/no-array-index-key
        return part.blocks ? <Box key={p} sx={{ mb: 1, '&:last-child': { mb: 0 } }}><Piece p={p} blocks={part.blocks} lit={lit} Markdown={Markdown} /></Box> : null;
      })}
      {edge ? <Portal><Edge edge={edge} /></Portal> : null}
    </Box>
  );
}
