// Reading help of an answer ("Reading help" in docs/design/claude-chat-page.md): the buttons, the marks over the text, the dim line under the reply and
// the popover of a tapped word. The numbers are `theme.chat.help`.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Portal from '@mui/material/Portal';
import { alpha, useTheme } from '@mui/material/styles';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { arrive } from '../motion.mjs';
import { useBackSurface } from '../use-back-surface.mjs';
import { translatable, translations } from './chat-translate.mjs';
import { createReadingHelp, placeItems, placePopover, sentenceAt, requests } from './reading-help.mjs';
import { collect, rectsOf, skippedAt, wordAtPoint } from './reading-help-dom.mjs';
import { SENTENCE_MAX, WORD_MAX, aroundText, questionCount } from './learn-mode-model.mjs';
import { discussion, threadKey, threads } from './learn-mode-store.mjs';

export const readingHelp = createReadingHelp(requests(), { onOff: key => translations.hide(key) });
const PRESS_MS = 600; // a longer or a moved press is the person selecting text
const PRESS_MOVE = 8;

// The help of one turn as a row needs it. `key` is null for an answer of a turn that goes on.
export function useReadingHelp(key, source) {
  const turn = useSyncExternalStore(readingHelp.subscribe, () => readingHelp.turn(key || ''));
  const can = useMemo(() => Boolean(key) && (source === undefined || translatable(source)), [key, source]);
  const on = Boolean(key) && turn.on;
  return {
    key, turn, can, on, busy: on && turn.status === 'busy',
    toggle: () => { void readingHelp.toggle(key, source); },
    retry: () => { void readingHelp.retry(key, source); },
  };
}

// ---- Buttons ----
// Pressed while it is on the screen: the primary colour on a tint inside the button's box.
export const PRESSED = theme => ({
  position: 'relative', color: 'primary.main',
  '&::after': { content: '""', position: 'absolute', inset: 2, borderRadius: '6px', backgroundColor: alpha(theme.palette.primary.main, 0.16), pointerEvents: 'none' },
  [TOUCH]: { '&::after': { inset: '10px 4px' } },
});
const TEXT = { minWidth: 0, px: 1, fontSize: 12, fontWeight: 600, lineHeight: '20px', whiteSpace: 'nowrap', flex: '0 0 auto', [TOUCH]: { height: 44, minWidth: 44, my: -0.5 } };
// A text button of the last answer's row; while it works the words make room for a progress circle and keep their width.
export function RowButton({ className, label, pressed, busy, onClick, color = 'text.secondary' }) {
  return (
    <Button size="small" className={className} aria-pressed={pressed} aria-busy={busy || undefined} onClick={onClick} sx={[TEXT, { color }, pressed ? PRESSED : null]}>
      <Box component="span" sx={{ visibility: busy ? 'hidden' : 'visible' }}>{t(label)}</Box>
      {busy ? <CircularProgress size={14} thickness={5} aria-label={t('Running')} sx={{ position: 'absolute' }} /> : null}
    </Button>
  );
}
export function HelpIcon({ help, size = 16, sx }) {
  return (
    <IconButton size="small" className="h5-chat-help" aria-pressed={help.on} aria-busy={help.busy || undefined} {...named(t('Reading help'))} onClick={help.toggle}
      sx={[{ color: 'text.secondary' }, sx || null, help.on ? PRESSED : null]}>
      {help.busy ? <CircularProgress size={size} thickness={5} /> : <Icon name="learn" size={size} />}
    </IconButton>
  );
}

// ---- Marks ----
// The underlines and tints of one answer, drawn behind its text as boxes of its own: the answer's DOM is React's and is not touched, and nothing moves.
export function Marks({ root, help }) {
  const pop = useSyncExternalStore(readingHelp.subscribe, () => { const open = readingHelp.pop(); return open && open.root === root ? open : null; });
  const asked = useSyncExternalStore(discussion.subscribe, () => { const open = discussion.get(); return open && open.target.about === 'reply' && open.target.turn === help.key ? open.target : null; });
  const [boxes, setBoxes] = useState([]);
  const theme = useTheme();
  const { words, looked } = help.turn;
  const measure = useCallback(() => {
    const found = collect(root);
    const origin = root.getBoundingClientRect();
    const skipped = skippedAt(found);
    // What was looked up first: a solid line wins over the dotted one of the same word.
    const solid = placeItems(found.text, looked, skipped);
    const starts = new Set(solid.map(place => place.start));
    const dotted = placeItems(found.text, words, skipped).filter(place => !starts.has(place.start));
    const next = [];
    const add = (start, end, kind) => rectsOf(found, start, end).forEach(rect => next.push({ kind, x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height }));
    if (pop) {
      const [place] = placeItems(found.text, [{ word: pop.word, sentence: pop.sentence, nth: pop.nth }]);
      if (pop.zhShown && place) add(place.from, place.to, 'sentence');
      add(pop.start, pop.end, 'current');
    }
    // The sentence that is being discussed.
    if (asked) {
      const [place] = placeItems(found.text, [{ word: asked.word, sentence: asked.sentence, nth: asked.nth }]);
      if (place) add(place.from, place.to, 'sentence');
    }
    for (const place of dotted) add(place.start, place.end, 'dotted');
    for (const place of solid) add(place.start, place.end, 'solid');
    setBoxes(was => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [root, words, looked, pop, asked]);
  useLayoutEffect(() => {
    measure();
    const size = new ResizeObserver(measure);
    size.observe(root);
    const changes = new MutationObserver(measure);
    changes.observe(root, { childList: true, subtree: true, characterData: true });
    root.addEventListener('scroll', measure, true); // a wide table scrolls inside itself
    if (document.fonts) void document.fonts.ready.then(measure);
    return () => { size.disconnect(); changes.disconnect(); root.removeEventListener('scroll', measure, true); };
  }, [root, measure]);
  const set = theme.chat.help;
  return (
    <Box aria-hidden="true" className="h5-chat-marks" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {boxes.map((box, index) => (
        // eslint-disable-next-line react/no-array-index-key
        <Box key={index} className={`h5-chat-mark-${box.kind}`} sx={{
          position: 'absolute', left: box.x, top: box.y, width: box.width, height: box.kind === 'dotted' || box.kind === 'solid' ? box.height + set.under : box.height,
          ...(box.kind === 'dotted' ? { borderBottom: `${set.markWidth}px dotted ${set.mark}` } : box.kind === 'solid' ? { borderBottom: `${set.seenWidth}px solid ${set.mark}` } : { bgcolor: set[box.kind], borderRadius: `${set.tintRadius}px` }),
        }} />
      ))}
    </Box>
  );
}

// ---- A tap on a word ----
// The handlers of an answer's box while its help is on. `onTap(event)`: true when a word was tapped, and the popover opened for it.
export function useWordTap(help, root) {
  const press = useRef(null);
  return {
    onPointerDown: event => { press.current = { at: Date.now(), x: event.clientX, y: event.clientY }; },
    onTap: event => {
      const was = press.current;
      press.current = null;
      if (!help.on || !root || !event.target.closest || event.target.closest('a, button, code, pre, .h5-chat-code') || !root.contains(event.target)) return false;
      if (was && (Date.now() - was.at > PRESS_MS || Math.hypot(event.clientX - was.x, event.clientY - was.y) > PRESS_MOVE)) return false;
      if (String(window.getSelection() || '')) return false;
      const hit = wordAtPoint(root, event.clientX, event.clientY);
      if (!hit) return false;
      const marked = placeItems(hit.found.text, help.turn.words, skippedAt(hit.found)).find(place => place.start === hit.start);
      const around = sentenceAt(hit.block.text, hit.block.offset, hit.word);
      // `drawn` / `around`: the sentence and its paragraph as they are on the screen, for a discussion about it.
      const spot = { root, start: hit.start, end: hit.end, word: hit.word, sentence: marked ? marked.item.sentence : around.sentence, nth: marked ? undefined : around.nth, drawn: around.sentence, drawnNth: around.nth, around: aroundText(hit.block.text, around.sentence) };
      void readingHelp.open(help.key, spot, marked ? marked.item : null);
      return true;
    },
  };
}

// ---- The line under the reply ----
const LINE = theme => ({ display: 'flex', alignItems: 'center', gap: 1, minHeight: theme.chat.help.line, fontSize: 12, lineHeight: '20px', color: 'text.disabled', minWidth: 0 });
const LINK = { flex: '0 0 auto', minWidth: 0, px: 0.75, fontSize: 12, fontWeight: 600, [TOUCH]: { minWidth: 44, height: 44, my: -1 } };
const FILL = { flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' };
export function HelpLine({ help, onSetup, onLearn }) {
  const { turn, on } = help;
  if (!on) return <Box className="h5-chat-help-room" sx={theme => ({ height: theme.chat.help.line })} />;
  if (turn.status === 'busy') return <Box className="h5-chat-help-line" role="status" sx={LINE}>{t('Marking words\u2026')}</Box>;
  if (turn.status === 'failed') {
    return (
      <Box className="h5-chat-help-line h5-chat-help-failed" role="alert" sx={[LINE, { color: 'error.light' }]}>
        <Box component="span" sx={FILL}>{turn.message ? t(turn.message) : t('Could not mark the words')}</Box>
        <Button size="small" className="h5-chat-help-retry" onClick={help.retry} sx={LINK}>{t('Retry')}</Button>
      </Box>
    );
  }
  if (turn.status === 'setup' && !turn.dismissed) {
    return (
      <Box className="h5-chat-help-line h5-chat-help-setup" role="status" sx={[LINE, { color: 'text.secondary' }]}>
        <Box component="span" sx={FILL}>{t('Translation service not configured yet')}</Box>
        <Button size="small" className="h5-chat-help-settings" onClick={onSetup} sx={LINK}>{t('Open settings')}</Button>
        <IconButton size="small" className="h5-chat-help-dismiss" {...named(t('Dismiss'))} onClick={() => readingHelp.dismiss(help.key)} sx={{ color: 'text.secondary', [TOUCH]: { width: 44, height: 44, my: -1 } }}><Icon name="close" size={16} /></IconButton>
      </Box>
    );
  }
  if (turn.saved) {
    return (
      <Box className="h5-chat-help-line h5-chat-help-saved" role="status" sx={LINE}>
        <Box component="span" sx={{ minWidth: 0 }}>{turn.saved === 1 ? t('1 word saved to Learn') : tfill('{1} words saved to Learn', turn.saved)}</Box>
        {onLearn ? <Button size="small" className="h5-chat-help-learn" onClick={onLearn} sx={LINK}>{t('Open Learn')}</Button> : null}
      </Box>
    );
  }
  if (turn.status !== 'done') return <Box className="h5-chat-help-room" sx={theme => ({ height: theme.chat.help.line })} />;
  const count = turn.words.length;
  return (
    <Box className="h5-chat-help-line" role="status" sx={LINE}>
      {count ? tfill('Tap a word you do not know \u00b7 {1} \u00b7 {2} marked', turn.level, count) : tfill('No words above your level ({1}) \u00b7 tap any word', turn.level)}
    </Box>
  );
}

// ---- The popover ----
// The popover of this answer, when it is the one that is open.
export function WordPopover({ root, ask = false }) {
  const pop = useSyncExternalStore(readingHelp.subscribe, () => { const open = readingHelp.pop(); return open && open.root === root ? open : null; });
  useEffect(() => () => { const open = readingHelp.pop(); if (open && open.root === root) readingHelp.close(); }, [root]);
  return pop ? <Portal><Popover pop={pop} ask={ask} /></Portal> : null;
}
const BUTTON = { alignSelf: 'flex-start', minWidth: 0, ml: -1, px: 1, fontSize: 12, fontWeight: 600, [TOUCH]: { minHeight: 44 } };
// "Ask" beside "Sentence in Chinese" (English learning mode): the discussion about the sentence, with the count of what was asked about it.
function AskSentence({ pop }) {
  const target = useMemo(() => ({ about: 'reply', sentence: pop.drawn.slice(0, SENTENCE_MAX).trim(), word: pop.word.slice(0, WORD_MAX), nth: pop.drawnNth, around: pop.around, turn: pop.turn }), [pop.drawn, pop.word, pop.drawnNth, pop.around, pop.turn]);
  const key = threadKey(target);
  const thread = useSyncExternalStore(threads.subscribe, () => threads.get(key));
  useEffect(() => { void threads.load(target); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- once per popover
  const count = questionCount(thread.messages);
  return (
    <Button size="small" className="h5-chat-word-ask" onClick={() => { readingHelp.close(); discussion.open(target); }} sx={{ ...BUTTON, ml: 0 }}>{count ? tfill('Ask about it ({1})', count) : t('Ask about it')}</Button>
  );
}
function Popover({ pop, ask }) {
  const theme = useTheme();
  const set = theme.chat.help;
  const paper = useRef(null);
  const close = readingHelp.close;
  useBackSurface(true, close);
  const place = useCallback(() => {
    const node = paper.current;
    if (!node) return;
    const found = collect(pop.root);
    const [word] = rectsOf(found, pop.start, pop.end);
    const scroller = pop.root.closest('.h5-chat-scroll');
    const area = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    if (!word || word.bottom < area.top || word.top > area.bottom) { close(); return; }
    let clear = word;
    if (pop.zhShown) {
      const [sentence] = placeItems(found.text, [{ word: pop.word, sentence: pop.sentence, nth: pop.nth }]);
      const lines = sentence ? rectsOf(found, sentence.from, sentence.to) : [];
      if (lines.length) clear = { top: Math.min(word.top, ...lines.map(line => line.top)), bottom: Math.max(word.bottom, ...lines.map(line => line.bottom)) };
    }
    const at = placePopover({
      word, clear, size: { width: node.offsetWidth, height: node.offsetHeight }, gap: set.gap, edge: set.edge,
      view: { left: 0, right: document.documentElement.clientWidth, top: area.top, bottom: area.bottom },
    });
    node.style.left = `${at.left}px`;
    node.style.top = `${at.top}px`;
    node.dataset.side = at.side;
    node.style.visibility = 'visible';
  }, [pop, set, close]);
  useLayoutEffect(() => { place(); });
  useLayoutEffect(() => { arrive(paper.current); }, [pop.id]);
  useEffect(() => {
    const size = new ResizeObserver(place);
    size.observe(paper.current);
    // The answer drawn again: the place of the word is not known any more.
    const changes = new MutationObserver(close);
    changes.observe(pop.root, { childList: true, subtree: true, characterData: true });
    let down = null;
    const press = event => { down = paper.current && paper.current.contains(event.target) ? null : { at: Date.now(), x: event.clientX, y: event.clientY }; };
    const release = event => {
      if (down && Date.now() - down.at <= PRESS_MS && Math.hypot(event.clientX - down.x, event.clientY - down.y) <= PRESS_MOVE) close();
      down = null;
    };
    const key = event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      size.disconnect();
      changes.disconnect();
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [pop.root, place, close]);
  const meaning = pop.meaning;
  const data = meaning.status === 'done' ? meaning.data : null;
  const zh = pop.zhShown ? pop.zh : null;
  const base = data && data.base && data.base.toLowerCase() !== pop.word.toLowerCase() ? data.base : '';
  const dim = { fontSize: set.meta, color: 'text.disabled' };
  return (
    <Paper ref={paper} className="h5-chat-word" role="dialog" aria-label={pop.word} elevation={0} onClick={event => event.stopPropagation()}
      sx={{ position: 'fixed', left: 0, top: 0, visibility: 'hidden', zIndex: theme.zIndex.modal, width: `min(${set.width}px, calc(100vw - ${set.edge * 2}px))`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', px: 1.5, pt: 1, pb: 0.75, bgcolor: theme.chat.raised, backgroundImage: 'none', borderRadius: `${set.radius}px`, boxShadow: set.shadow, color: 'text.primary', overflowWrap: 'anywhere' }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1, lineHeight: '20px' }}>
        <Box component="b" translate="no" sx={{ fontSize: set.title, fontWeight: 600 }}>{pop.word}</Box>
        {data && data.phonetic ? <Box component="span" translate="no" sx={{ fontSize: set.meta, color: 'text.secondary' }}>{data.phonetic}</Box> : null}
        {data && data.pos ? <Box component="span" translate="no" sx={{ fontSize: set.small, color: 'text.disabled' }}>{data.pos}</Box> : null}
      </Box>
      {meaning.status === 'loading' ? <Box role="status" className="h5-chat-word-wait" sx={{ ...dim, py: 0.5 }}>{t('Looking up\u2026')}</Box> : null}
      {meaning.status === 'failed' ? <Box role="alert" className="h5-chat-word-failed" sx={{ fontSize: set.meta, color: 'error.light', py: 0.5 }}>{meaning.message ? t(meaning.message) : t('Could not look it up')}</Box> : null}
      {data ? (
        <>
          <Box className="h5-chat-word-meaning" translate="no" sx={{ fontSize: set.text, lineHeight: '20px', mt: 0.25 }}>{data.meaning}</Box>
          {base ? <Box className="h5-chat-word-base" sx={dim}>{t('Base form:')} <Box component="span" translate="no">{base}</Box></Box> : null}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1 }}>
            <Button size="small" className="h5-chat-word-sentence" aria-pressed={pop.zhShown} onClick={() => { void readingHelp.chinese(); }} sx={BUTTON}>{t('Sentence in Chinese')}</Button>
            {ask ? <AskSentence pop={pop} /> : null}
          </Box>
          {zh ? (
            <Box className="h5-chat-word-zh" sx={{ borderTop: 1, borderColor: 'divider', pt: 0.75, pb: 1 }}>
              {zh.status === 'loading' ? <Box role="status" sx={dim}>{t('Translating\u2026')}</Box> : null}
              {zh.status === 'failed' ? <Box role="alert" sx={{ fontSize: set.meta, color: 'error.light' }}>{zh.message ? t(zh.message) : t('Translation failed')}</Box> : null}
              {zh.status === 'done' ? <Box translate="no" sx={{ fontSize: set.text, lineHeight: '20px', color: 'text.secondary' }}>{zh.text}</Box> : null}
            </Box>
          ) : null}
          {pop.kept ? <Box className="h5-chat-word-kept" sx={{ fontSize: set.small, lineHeight: '16px', color: 'text.disabled' }}>{t('Saved to Learn')}</Box> : null}
        </>
      ) : null}
    </Paper>
  );
}
