// Tap or Option+click translation in a Claude reply (docs/design/claude-chat-tap-translate.md): the handlers of an answer's box, the tint of what is
// shown, the card, and the dim hint under the last reply. The numbers are `theme.chat.tap`.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Portal from '@mui/material/Portal';
import { useTheme } from '@mui/material/styles';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { arrive } from '../motion.mjs';
import { onShared, readShared, writeShared } from '../shared-store.mjs';
import { useBackSurface } from '../use-back-surface.mjs';
import { copyText } from './chat-markdown.mjs';
import { translations } from './chat-translate.mjs';
import { sentencesOf } from './line-pairs.mjs';
import { collect, rectsOf, spotOf, wordAtPoint } from './reading-help-dom.mjs';
import { AskSentence, readingHelp } from './ReadingHelp.jsx';
import { requests } from './reading-help.mjs';
import { HINT_KEY, USES_HINT, createTapCard, insideLines, isTap, joinTranslated, mergeLines, nextLevel, placeCard, usedCount, withUse, zhFrom } from './tap-translate.mjs';

const api = requests();
// The whole translation's pairs ({ en, zh }) of a turn, when it stands on the page.
function wholeOf(key, text) {
  if (!translations.showing(key)) return null;
  const entry = translations.get(key);
  const lines = sentencesOf(entry.parts).map(({ id, en }) => {
    const [p, b, s] = id.split('.').map(Number);
    return { en, zh: entry.parts[p].blocks[b].sentences[s].zh };
  });
  return zhFrom(lines, text);
}
export const tapCard = createTapCard({
  meaning: (key, hit, mark, onLoading) => readingHelp.meaning(key, hit, mark, onLoading),
  keep: (key, hit, data) => readingHelp.keep(key, hit, data),
  sentence: text => api.sentence(text),
  whole: wholeOf,
});

const OWN_TAP = 'a, button, pre, input, textarea, .h5-chat-code, .h5-chat-files, .h5-chat-ref';
const scrollTimes = new WeakMap(); // scroller -> the time of its last scroll
const watched = new WeakSet();
function watchScroll(node) {
  const scroller = node.closest('.h5-chat-scroll');
  if (!scroller) return 0;
  if (!watched.has(scroller)) {
    watched.add(scroller);
    // Not counted at the end: there the list follows what Claude writes, and such a scroll stops no finger.
    scroller.addEventListener('scroll', () => { if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 2) scrollTimes.set(scroller, Date.now()); }, { passive: true });
  }
  return scrollTimes.get(scroller) || 0;
}
export const spotLines = card => {
  if (card.mode === 'selection') return mergeLines(card.range.getClientRects());
  const span = card.spans[card.level];
  return mergeLines(rectsOf(collect(card.root), span.start, span.end));
};

export const applePlatform = () => /Mac|iP(hone|ad|od)/.test(navigator.platform || '');
export const modClick = () => (applePlatform() ? '\u2325 click' : 'Alt+click');

// ---- The handlers of an answer's box ----
// `text`: the box of the answer's own text; `turn`: the key its marks, translation and saved words are kept under; `touch`: touch input mode.
export function useTapTranslate(text, turn, help, touch) {
  const press = useRef(null);
  const touchPress = () => (press.current ? press.current.type !== 'mouse' : touch);
  const open = (event, via) => {
    const hit = wordAtPoint(text, event.clientX, event.clientY);
    if (!hit) return false;
    readingHelp.close();
    void tapCard.open({ ...spotOf(text, hit.found, hit, help.turn.words), key: turn, turn, via });
    return true;
  };
  return {
    touchPress,
    onPointerDown: event => {
      press.current = { at: Date.now(), x: event.clientX, y: event.clientY, type: event.pointerType, scrolled: watchScroll(event.currentTarget) };
    },
    // Option+click keeps a selection of the person's own.
    onMouseDown: event => { if (event.altKey && !(event.target.closest && event.target.closest('a'))) event.preventDefault(); },
    // -> true when the click was a translation's (and so opens no menu).
    onClick(event) {
      const touched = touchPress();
      const alt = !touched && event.altKey;
      const target = event.target;
      if (!text || !target.closest) return false;
      const card = tapCard.get();
      const mine = Boolean(card && card.root === text);
      if (!touched && !alt) {
        // A plain click stays what it was; it puts an open card away (inside its highlight, only when the word popover will take the click).
        if (card && (help.on || !(mine && card.mode === 'tap' && insideLines(spotLines(card), event.clientX, event.clientY)))) tapCard.close();
        return false;
      }
      if (target.closest(OWN_TAP) || !text.contains(target)) { if (card && !alt) tapCard.close(); return false; }
      const down = press.current;
      if (!isTap(down, { at: Date.now(), x: event.clientX, y: event.clientY })) return Boolean(down && down.scrolled && down.at - down.scrolled < 150);
      if (touched && String(window.getSelection() || '')) return false;
      if (mine && card.mode === 'tap' && insideLines(spotLines(card), event.clientX, event.clientY)) { void tapCard.widen(); return true; }
      if (open(event, touched ? 'touch' : 'mouse')) {
        if (alt && usedCount(readShared(HINT_KEY)) < USES_HINT) writeShared(HINT_KEY, withUse(readShared(HINT_KEY)));
        return true;
      }
      if (card) { tapCard.close(); return true; }
      return false;
    },
  };
}

// ---- The tint of what is shown ----
export function TapLight({ root }) {
  const card = useSyncExternalStore(tapCard.subscribe, () => { const now = tapCard.get(); return now && now.mode === 'tap' && now.root === root ? now : null; });
  const [boxes, setBoxes] = useState([]);
  const theme = useTheme();
  const measure = useCallback(() => {
    if (!card) { setBoxes(was => (was.length ? [] : was)); return; }
    const origin = root.getBoundingClientRect();
    const next = spotLines(card).map(line => ({ x: line.left - origin.left - 2, y: line.top - origin.top - 1, width: line.width + 4, height: line.height + 2 }));
    setBoxes(was => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [card, root]);
  useLayoutEffect(() => {
    measure();
    const size = new ResizeObserver(measure);
    size.observe(root);
    return () => size.disconnect();
  }, [root, measure]);
  // Nothing in the list while nothing is tinted: an empty box over the answer would be taken for the browser's scroll anchor.
  if (!boxes.length) return null;
  return (
    <Box aria-hidden="true" className="h5-chat-tap-lights" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflowAnchor: 'none' }}>
      {boxes.map((box, index) => (
        // eslint-disable-next-line react/no-array-index-key
        <Box key={index} className="h5-chat-tap-light" sx={{ position: 'absolute', left: box.x, top: box.y, width: box.width, height: box.height, bgcolor: theme.chat.tap.select, borderRadius: `${theme.chat.help.tintRadius}px` }} />
      ))}
    </Box>
  );
}

// ---- The card ----
// The card that belongs to a part of this view (`area`), when it is open.
export function TapCardHost({ area, onSetup, ask }) {
  const card = useSyncExternalStore(tapCard.subscribe, () => { const now = tapCard.get(); return now && area && area.contains(now.root) ? now : null; });
  useEffect(() => () => { const now = tapCard.get(); if (now && area && area.contains(now.root)) tapCard.close(); }, [area]);
  return card ? <Portal><Card card={card} onSetup={onSetup} ask={ask} /></Portal> : null;
}

const BUTTON = { minWidth: 0, ml: -1, px: 1, fontSize: 12, fontWeight: 600, [TOUCH]: { minHeight: 44, minWidth: 44 } };
const LEFT_WORDS = { 'code blocks': 'Left out: code blocks', 'your messages': 'Left out: your messages', steps: 'Left out: steps' };

function Dots({ level }) {
  return (
    <Box aria-hidden="true" className="h5-chat-tap-dots" sx={{ display: 'flex', gap: '3px', alignSelf: 'center' }}>
      {[0, 1, 2].map(step => <Box key={step} data-on={step <= level || undefined} sx={{ width: 10, height: 3, borderRadius: '2px', bgcolor: step <= level ? 'primary.main' : 'action.disabled' }} />)}
    </Box>
  );
}
const HINTS = {
  touch: ['Tap the highlight again for the sentence', 'Tap the highlight again for the paragraph', 'Tap the highlight again to close'],
  mouse: ['{1} again for the sentence \u00b7 Esc closes', '{1} again for the paragraph \u00b7 Esc closes', '{1} again to close \u00b7 Esc closes'],
};
const hintOf = card => {
  const next = nextLevel(card.level, card.texts);
  const words = HINTS[card.via === 'mouse' ? 'mouse' : 'touch'][next < 0 ? 2 : next - 1];
  return card.via === 'mouse' ? tfill(words, modClick()) : t(words);
};

function Card({ card, onSetup, ask }) {
  const theme = useTheme();
  const set = theme.chat.tap;
  const paper = useRef(null);
  const close = tapCard.close;
  useBackSurface(true, close);
  const selection = card.mode === 'selection';
  const word = !selection && card.level === 0;

  const place = useCallback(() => {
    const node = paper.current;
    if (!node) return;
    if (!card.root.isConnected) { close(); return; }
    const scroller = card.root.closest('.h5-chat-scroll');
    const area = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const lines = spotLines(card);
    let top = Math.min(...lines.map(line => line.top));
    let bottom = Math.max(...lines.map(line => line.bottom));
    if (!lines.length || bottom < area.top + 4 || top > area.bottom - 4) { close(); return; }
    const box = { top, bottom, left: lines[0].left, right: lines[0].right };
    // With the whole translation on the page the sentence is lit: the card stays clear of it.
    if (!selection && card.level === 0 && translations.showing(card.turn)) {
      const around = mergeLines(rectsOf(collect(card.root), card.spans[1].start, card.spans[1].end));
      if (around.length) { top = Math.min(top, ...around.map(line => line.top)); bottom = Math.max(bottom, ...around.map(line => line.bottom)); Object.assign(box, { top, bottom }); }
    }
    const screen = document.documentElement.clientWidth;
    const wide = screen >= 900;
    const width = word ? Math.min(set.width, screen - set.edge * 2) : wide ? Math.min(set.wide, screen - set.edge * 2) : screen - 24;
    Object.assign(node.style, { width: `${width}px`, maxHeight: selection ? set.selectionMax : '' });
    const view = { left: 0, right: screen, top: area.top, bottom: area.bottom };
    const at = placeCard({ box, size: { width, height: node.offsetHeight }, view, gap: set.gap, edge: set.edge });
    if (at.side === 'dock') {
      const column = card.root.getBoundingClientRect();
      node.style.width = `${wide ? column.width : screen - set.edge * 2}px`;
      node.style.maxHeight = `${Math.round((view.bottom - view.top) * set.maxDock)}px`;
      node.style.left = `${wide ? column.left : set.edge}px`;
      node.style.top = `${at.end === 'top' ? view.top + 6 : view.bottom - 6 - node.offsetHeight}px`;
    } else {
      node.style.left = `${at.left}px`;
      node.style.top = `${at.top}px`;
    }
    node.dataset.side = at.side;
    node.style.visibility = 'visible';
  }, [card, set, close, selection, word]);
  useLayoutEffect(() => { place(); });
  useLayoutEffect(() => { arrive(paper.current); }, [card.id]);
  useEffect(() => {
    const size = new ResizeObserver(place);
    size.observe(paper.current);
    // The answer drawn again: the places are not known any more.
    const changes = new MutationObserver(close);
    changes.observe(card.root, { childList: true, subtree: true, characterData: true });
    const key = event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
    const outside = event => {
      const target = event.target.closest ? event.target : null;
      if (!target || target.closest('.h5-chat-tap-card, .h5-chat-tap-go, .h5-chat-answer')) return;
      // The first tap outside only closes: a message's menu does not open for it.
      if (target.closest('.h5-chat-bubble')) event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', key, true);
    document.addEventListener('click', outside, true);
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      size.disconnect();
      changes.disconnect();
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('click', outside, true);
      document.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [card.root, place, close]);

  const data = card.data;
  const base = word && data && data.base && data.base.toLowerCase() !== card.word.toLowerCase() ? data.base : '';
  const dim = { fontSize: set.meta, color: 'text.disabled' };
  const title = selection ? t('Selection') : word ? card.word : t(card.level === 1 ? 'Sentence' : 'Paragraph');
  const zh = selection ? joinTranslated(card.pieces) : card.zh;
  const done = card.status === 'done';
  return (
    <Paper ref={paper} className={word ? 'h5-chat-tap-card h5-chat-word' : 'h5-chat-tap-card'} role="dialog" aria-label={word ? card.word : title} elevation={0} data-level={selection ? 'selection' : card.level}
      onClick={event => event.stopPropagation()} onMouseDown={event => { if (event.target.closest('button')) event.preventDefault(); }}
      sx={{ position: 'fixed', left: 0, top: 0, visibility: 'hidden', zIndex: theme.zIndex.modal, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', px: 1.5, pt: 0.5, pb: 0.75, bgcolor: theme.chat.raised, backgroundImage: 'none', borderRadius: `${set.radius}px`, boxShadow: set.shadow, color: 'text.primary', overflowWrap: 'anywhere' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 24, flex: '0 0 auto' }}>
        <Box component="b" translate="no" sx={{ fontSize: set.title, fontWeight: 600, minWidth: 0 }}>{title}</Box>
        {word && data && data.phonetic ? <Box component="span" translate="no" sx={{ fontSize: set.meta, color: 'text.secondary' }}>{data.phonetic}</Box> : null}
        {selection ? null : <Dots level={card.level} />}
        <IconButton size="small" className="h5-chat-tap-close" {...named(t('Close'))} onClick={close}
          sx={{ ml: 'auto', mr: -1, width: 28, height: 28, color: 'text.secondary', [TOUCH]: { width: 44, height: 44, my: -1.25, mr: -1.75 } }}><Icon name="close" size={16} /></IconButton>
      </Box>
      <Box className="h5-chat-tap-body" sx={{ minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
        {word && data && (data.pos || base) ? (
          <Box sx={dim}>
            {data.pos ? <span translate="no">{data.pos}</span> : null}{data.pos && base ? ' \u00b7 ' : null}
            {base ? <span className="h5-chat-word-base">{t('Base form:')} <span translate="no">{base}</span></span> : null}
          </Box>
        ) : null}
        {word && done ? <Box className="h5-chat-word-meaning" translate="no" sx={{ fontSize: set.text, lineHeight: '20px' }}>{data.meaning}</Box> : null}
        {!word && zh ? <Box className="h5-chat-tap-zh" lang="zh" translate="no" sx={{ fontSize: set.text, lineHeight: '20px', whiteSpace: 'pre-wrap' }}>{zh}</Box> : null}
        {card.status === 'loading' ? <Box role="status" className={word ? 'h5-chat-word-wait' : 'h5-chat-tap-wait'} sx={{ ...dim, py: 0.5 }}>{t(word ? 'Looking up\u2026' : 'Translating\u2026')}</Box> : null}
        {card.status === 'long' ? <Box role="alert" className="h5-chat-tap-long" sx={{ fontSize: set.meta, color: 'error.light', py: 0.5 }}>{tfill('Too long to translate: at most 20,000 characters ({1} selected).', card.length.toLocaleString('en-US'))}</Box> : null}
        {card.status === 'failed' ? (
          <Box role="alert" className={word ? 'h5-chat-word-failed h5-chat-tap-failed' : 'h5-chat-tap-failed'} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: set.meta, color: 'error.light' }}>
            <Box component="span" sx={{ minWidth: 0 }}>{card.message ? t(card.message) : t('No connection')}</Box>
            <Button size="small" className="h5-chat-tap-retry" onClick={() => { void tapCard.retry(); }} sx={BUTTON}>{t('Retry')}</Button>
          </Box>
        ) : null}
        {card.status === 'setup' ? (
          <Box role="status" className="h5-chat-tap-setup" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, fontSize: set.meta, color: 'text.secondary' }}>
            <Box component="span" sx={{ minWidth: 0 }}>{t('Translation service not configured yet')}</Box>
            <Button size="small" className="h5-chat-tap-settings" onClick={() => { close(); onSetup(); }} sx={BUTTON}>{t('Open settings')}</Button>
          </Box>
        ) : null}
        {word && card.kept ? <Box className="h5-chat-word-kept" sx={{ fontSize: set.meta, color: 'text.disabled' }}>{t('Saved to Learn')}</Box> : null}
        {selection && card.left.length && card.status !== 'long' ? <Box className="h5-chat-tap-left" sx={dim}>{card.left.map(name => t(LEFT_WORDS[name])).join(' \u00b7 ')}</Box> : null}
        {word && done && ask ? <AskSentence pop={card} first onDone={close} /> : null}
      </Box>
      {selection ? (done ? <CopyRow text={zh} /> : null) : (
        <Box className="h5-chat-tap-hint" sx={{ ...dim, pt: 0.25, flex: '0 0 auto' }}>{hintOf(card)}</Box>
      )}
    </Paper>
  );
}
function CopyRow({ text }) {
  const [copied, setCopied] = useState(false);
  const theme = useTheme();
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, pt: 0.5, flex: '0 0 auto' }}>
      <Button size="small" className="h5-chat-tap-copy" onClick={() => { void copyText(text).then(ok => setCopied(ok)); }} sx={BUTTON}>{t(copied ? 'Copied' : 'Copy translation')}</Button>
      <Box component="span" sx={{ ml: 'auto', fontSize: theme.chat.tap.meta, color: 'text.disabled' }}>{t('Esc closes')}</Box>
    </Box>
  );
}

// ---- The hint under the last reply (pointer only) ----
export function TapHint() {
  const theme = useTheme();
  const count = useSyncExternalStore(useMemo(() => listener => onShared(listener), []), () => usedCount(readShared(HINT_KEY)));
  // Gone for good once used; while this row stands, it keeps its room so that nothing moves.
  const [started] = useState(() => usedCount(readShared(HINT_KEY)));
  if (started >= USES_HINT) return null;
  return (
    <Box className="h5-chat-tap-tip" sx={{ height: theme.chat.help.line, lineHeight: `${theme.chat.help.line}px`, fontSize: 12, color: 'text.disabled', visibility: count >= USES_HINT ? 'hidden' : 'visible' }}>
      {t(applePlatform() ? '\u2325 Option+click a word to translate it' : 'Alt+click a word to translate it')}
    </Box>
  );
}
