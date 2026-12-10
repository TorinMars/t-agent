import { useEffect, useRef, useState } from 'react';
import Fab from '@mui/material/Fab';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { fabScroll } from './fab-scroll.mjs';

// The round "+" of the T-Attention list on a phone ("Adding on a phone" in docs/design/page-attention.md): an MD2 floating action button in the
// theme's primary colours at the bottom right of the page, above the bottom navigation (the panel ends above it), which opens the add sheet. It leaves
// while the list scrolls down and comes back when it scrolls up or reaches the top, so it does not cover the rows' buttons on the right: it
// listens to the scroll of whatever scrolls inside the panel (scroll events do not bubble, so the capture phase of its parent), moves only
// `transform` and `opacity`, and keeps no timer. Hidden, it is out of the tab order and invisible to assistive technology.
export function AttentionFab({ onClick }) {
  const ref = useRef(null);
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const parent = ref.current && ref.current.parentElement;
    if (!parent) return undefined;
    let place = { visible: true, anchor: 0 };
    const onScroll = event => {
      const box = event.target;
      if (!(box instanceof Element) || box.id !== 'h5-attention-body') return; // the list, not a menu or a field
      place = fabScroll({ top: box.scrollTop, anchor: place.anchor, visible: place.visible });
      setShown(place.visible); // the same value draws nothing
    };
    parent.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => parent.removeEventListener('scroll', onScroll, true);
  }, []);
  return (
    <Fab
      ref={ref} id="h5-attention-fab" color="primary" {...named(t('Add a task'))} aria-haspopup="dialog" onClick={onClick} data-shown={shown ? 'true' : 'false'} tabIndex={shown ? undefined : -1}
      aria-hidden={shown ? undefined : 'true'}
      sx={{
        position: 'absolute', right: 16, bottom: 'calc(16px + env(safe-area-inset-bottom))', zIndex: 2, 'html[data-bnav] &': { bottom: 16 },
        transform: shown ? 'none' : 'translateY(24px) scale(0.8)', opacity: shown ? 1 : 0, visibility: shown ? 'visible' : 'hidden', pointerEvents: shown ? 'auto' : 'none',
        transition: 'transform 200ms cubic-bezier(0.2, 0, 0, 1), opacity 200ms, visibility 0s linear ' + (shown ? '0s' : '200ms'),
      }}
    >
      <Icon name="add" size={24} />
    </Fab>
  );
}
