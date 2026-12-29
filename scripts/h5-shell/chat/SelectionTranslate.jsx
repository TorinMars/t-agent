// The "Translate" button of a selection in a Claude reply, with a pointer, and Option+T (docs/design/claude-chat-tap-translate.md). Nothing is sent
// before the button or the keys.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Portal from '@mui/material/Portal';
import { useTheme } from '@mui/material/styles';
import { t } from '../common.jsx';
import { selectionParts, spotOf } from './reading-help-dom.mjs';
import { readingHelp } from './ReadingHelp.jsx';
import { oneWord } from './tap-translate.mjs';
import { tapCard } from './TapTranslate.jsx';

// The selection of the page when it holds text of a reply of this view: { range, paragraphs, left, spot }, else null.
function picked(area) {
  const selection = window.getSelection();
  if (!area || !selection || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!area.contains(range.commonAncestorContainer)) return null;
  const parts = selectionParts(area, range);
  return parts.paragraphs.length ? { range, ...parts } : null;
}

function translate(area, help) {
  const found = picked(area);
  if (!found) return;
  const { spot } = found;
  if (found.paragraphs.length === 1 && oneWord(found.paragraphs[0]) && spot) {
    const turn = spot.box.closest('[data-turn]')?.dataset.turn || '';
    readingHelp.close();
    void tapCard.open({ ...spotOf(spot.box, spot.found, spot, help(turn)), key: turn, turn, via: 'mouse' });
    return;
  }
  void tapCard.openSelection({ root: spot.box, range: found.range, paragraphs: found.paragraphs, left: found.left });
}

export function SelectionTranslate({ area }) {
  const [at, setAt] = useState(null); // where the button stands
  const theme = useTheme();
  const node = useRef(null);
  const marks = useCallback(turn => readingHelp.turn(turn).words, []);
  const offer = useCallback(() => {
    const found = picked(area);
    const rects = found ? [...found.range.getClientRects()].filter(rect => rect.width) : [];
    const last = rects[rects.length - 1];
    const scroller = area && area.querySelector('.h5-chat-scroll');
    const view = scroller && scroller.getBoundingClientRect();
    if (!last || !view || last.bottom < view.top || last.top > view.bottom) { setAt(null); return; }
    setAt({ right: last.right, bottom: last.bottom, limit: view.bottom });
  }, [area]);
  useEffect(() => {
    if (!area) return undefined;
    let down = null;
    const press = event => { down = event.pointerType === 'mouse' && !(event.target.closest && event.target.closest('.h5-chat-tap-card, .h5-chat-tap-go')) ? { x: event.clientX, y: event.clientY } : null; };
    const release = event => {
      const was = down;
      down = null;
      // Only a drag offers the button: a click, a double click and a triple click stay the browser's.
      if (was && Math.hypot(event.clientX - was.x, event.clientY - was.y) > 4) setTimeout(offer, 0);
    };
    const change = () => { if (window.getSelection().isCollapsed) setAt(null); };
    const key = event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== 'KeyT' || !picked(area)) return;
      event.preventDefault();
      setAt(null);
      translate(area, marks);
    };
    const scroll = () => setAt(was => { if (was) setTimeout(offer, 0); return was; });
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('selectionchange', change);
    document.addEventListener('keydown', key);
    document.addEventListener('scroll', scroll, true);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('selectionchange', change);
      document.removeEventListener('keydown', key);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [area, offer, marks]);
  useLayoutEffect(() => {
    const button = node.current;
    if (!button || !at) return;
    button.style.left = `${Math.max(8, Math.min(at.right - 20, document.documentElement.clientWidth - button.offsetWidth - 8))}px`;
    button.style.top = `${Math.min(at.bottom + 4, at.limit - button.offsetHeight - 4)}px`;
  }, [at]);
  if (!at) return null;
  return (
    <Portal>
      <Button ref={node} size="small" variant="contained" color="inherit" className="h5-chat-tap-go" title={t('Translate the selection (Option+T)')}
        onMouseDown={event => event.preventDefault()} onClick={() => { setAt(null); translate(area, marks); }}
        sx={{ position: 'fixed', left: 0, top: 0, zIndex: theme.zIndex.modal, height: 28, minWidth: 0, px: 1.25, fontSize: 12, fontWeight: 600, color: 'primary.main', bgcolor: theme.chat.raised, '&:hover': { bgcolor: theme.chat.raised } }}>
        {t('Translate')}
      </Button>
    </Portal>
  );
}
