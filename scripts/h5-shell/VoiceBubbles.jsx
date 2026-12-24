// The choice bubbles of a held microphone and their listening line ("The choice bubbles of the microphone" in docs/design/page-terminal-and-bottom-bar.md):
// separate pills that come out of the microphone, a short fan up and away from it (voice-bubbles.mjs `bubbleLayout`), with no surface behind them. While the
// microphone is held they only show (it keeps the pointer; voice-hold.mjs picks from their places); in a hands-free recording they are buttons. Drawn once
// for the page (App.jsx), at whichever microphone was pressed.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Portal from '@mui/material/Portal';
import { t, tfill } from './common.jsx';
import { clockText } from './input-block.mjs';
import { DURATION, EASING, play, usePresence } from './motion.mjs';
import { TOUCH } from './theme.mjs';
import { AWAY_LABEL, bubbleLayout, statusText } from './voice-bubbles.mjs';
import { chooseBubble, installVoiceHold, setBubbleRects, useVoiceHold } from './voice-hold.mjs';

const screenRect = () => ({ left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight });

// The words of the listening line for the state `hold` of voice-hold.mjs, with the running time while it records.
export function useVoiceStatus(hold) {
  const live = hold.rec === 'listening';
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!live) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [live]);
  const [text, value] = statusText({ phase: hold.phase, live, pick: hold.pick, translation: hold.translation, clock: clockText(Math.max(0, now - (hold.since || now))) });
  return { text: value === undefined ? t(text) : tfill(text, value), ticking: value !== undefined };
}

export function VoiceHold({ ui }) {
  useEffect(() => installVoiceHold(ui), [ui]);
  const hold = useVoiceHold();
  const shown = hold.shown && hold.phase !== 'idle';
  const [present, done] = usePresence(shown);
  // What is drawn stays as it was while it fades out.
  const last = useRef(hold);
  if (shown) last.current = hold;
  const view = shown ? hold : last.current;
  const status = useVoiceStatus(view);
  const [node, setNode] = useState(null); // the root, known once the portal has drawn it
  const placedFor = useRef(null);
  const ids = view.bubbles.map(bubble => bubble.id).join(' ');
  // A microphone with a caption of its own (the input line) shows the listening line there.
  const ownCaption = Boolean(view.mic && view.mic.hasAttribute('data-voice-caption'));

  // Placed when they come and when the set changes, not as words arrive, so nothing moves under the pointer. Each pill comes out of the microphone.
  useLayoutEffect(() => {
    if (!shown || !node || !hold.mic || !hold.mic.isConnected) return;
    const pills = [...node.querySelectorAll('[data-voice-bubble]')];
    const line = node.querySelector('[data-voice-status]');
    const label = node.querySelector('[data-voice-away]');
    const box = hold.mic.getBoundingClientRect();
    const mic = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    // A microphone inside the input line names the line (`data-voice-clear`, an id): the bubbles start beyond its draft.
    const lineBox = hold.mic.dataset.voiceClear ? document.getElementById(hold.mic.dataset.voiceClear) : null;
    const clear = lineBox ? lineBox.getBoundingClientRect() : null;
    const layout = bubbleLayout({ mic, screen: screenRect(), sizes: pills.map(pill => ({ width: pill.offsetWidth, height: pill.offsetHeight })), status: line ? line.offsetHeight : 0, clear, away: label ? { width: label.offsetWidth, height: label.offsetHeight } : null });
    pills.forEach((pill, index) => { pill.style.left = `${layout.rects[index].left}px`; pill.style.top = `${layout.rects[index].top}px`; });
    if (line && layout.status) {
      line.style.top = `${layout.status.top}px`;
      line.style.maxWidth = `${layout.status.room}px`;
      line.style.left = layout.side === 'right' ? 'auto' : `${layout.status.edge}px`;
      line.style.right = layout.side === 'right' ? `${screenRect().right - layout.status.edge}px` : 'auto';
    }
    if (label) {
      label.style.visibility = layout.away ? 'visible' : 'hidden'; // no room beside the first pill: the listening line alone says it
      if (layout.away) { label.style.left = `${layout.away.left}px`; label.style.top = `${layout.away.top}px`; }
    }
    node.dataset.side = layout.side;
    setBubbleRects(layout.rects.map((rect, index) => ({ ...rect, id: pills[index].dataset.voiceBubble })), layout.away);
    const first = placedFor.current !== hold.mic;
    placedFor.current = hold.mic;
    const from = { x: (mic.left + mic.right) / 2, y: (mic.top + mic.bottom) / 2 };
    [...pills, ...(line ? [line] : []), ...(label && layout.away ? [label] : [])].forEach(pill => {
      if (!first && pill.dataset.came) return;
      pill.dataset.came = '1';
      const at = pill.getBoundingClientRect();
      const shift = `translate(${Math.round(from.x - (at.left + at.right) / 2)}px, ${Math.round(from.y - (at.top + at.bottom) / 2)}px) scale(0.6)`;
      play(pill, 'voice-bubble-in', [{ opacity: 0, transform: shift }, { opacity: 1, transform: 'none' }], { duration: DURATION.arrive, easing: EASING.decelerate });
    });
  }, [shown, node, hold.mic, ids, ownCaption]);
  useLayoutEffect(() => { if (!shown) placedFor.current = null; }, [shown]);

  useLayoutEffect(() => {
    if (shown || !present) return undefined;
    const animation = node && play(node, 'voice-bubbles-out', [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.pageOut, easing: EASING.accelerate, exit: true });
    if (!animation) { done(); return undefined; }
    animation.onfinish = done;
    return () => { animation.onfinish = null; animation.cancel(); };
  }, [shown, present, done, node]);

  if (!present) return null;
  const held = view.phase === 'hold';
  const clickable = shown && view.phase === 'tap';
  const cancel = view.pick === 'cancel';
  return (
    <Portal>
      <Box ref={setNode} className="h5-voice-choices" data-phase={shown ? view.phase : 'closing'} data-pick={view.pick} sx={ROOT}>
        {view.bubbles.map((bubble, index) => {
          const chosen = view.pick === bubble.id;
          // What letting go on the microphone does: outlined, and lit while the pointer rests there.
          const plain = index === 0;
          const lit = plain && view.pick === 'mic';
          return (
            <Chip
              key={bubble.id} label={t(bubble.label)} title={t(bubble.label)} color={chosen ? 'primary' : 'default'} className="h5-voice-bubble"
              data-voice-bubble={bubble.id} data-chosen={chosen ? '' : undefined} data-default={plain ? '' : undefined} data-lit={lit ? '' : undefined} aria-hidden={held ? 'true' : undefined}
              {...(clickable ? { onClick: () => chooseBubble(bubble.id), onMouseDown: event => event.preventDefault() } : { component: 'div' })}
              sx={[...PILL, clickable && { pointerEvents: 'auto' }, plain && PLAIN, lit && LIT, chosen && CHOSEN, cancel && { color: 'text.disabled' }]}
            />
          );
        })}
        {held && view.bubbles.length ? (
          <Box component="span" className="h5-voice-away" data-voice-away="" data-lit={cancel ? '' : undefined} aria-hidden="true" sx={[...AWAY, cancel && AWAY_LIT]}>{t(AWAY_LABEL)}</Box>
        ) : null}
        {ownCaption ? null : (
          <Box component="span" className="h5-voice-status" data-voice-status="" role="status" aria-live={status.ticking ? 'off' : 'polite'} sx={[...STATUS, cancel && { color: 'error.main' }]}>{status.text}</Box>
        )}
      </Box>
    </Portal>
  );
}
// Over the whole page and taking no event: only the pills of a hands-free recording are pressed.
const ROOT = { position: 'fixed', inset: 0, zIndex: 'tooltip', pointerEvents: 'none', userSelect: 'none', WebkitUserSelect: 'none' };
// A pill on the page's paper with its own shadow, so it reads over terminal text; 18px round in touch input mode, dense with a pointer. No transition: the
// chosen one follows the pointer at once.
const SURFACE = theme => ({ bgcolor: 'background.paper', backgroundImage: 'linear-gradient(rgba(255, 255, 255, 0.12), rgba(255, 255, 255, 0.12))', boxShadow: theme.shadows[6] });
const PILL = [SURFACE, {
  position: 'absolute', left: 0, top: 0, height: 28, borderRadius: '14px', typography: 'caption', color: 'text.primary', whiteSpace: 'nowrap', transition: 'none', pointerEvents: 'none',
  '& .MuiChip-label': { px: 1.5 },
  // A pill that is a button (a hands-free recording) keeps its place in touch input mode: the theme's 44px hit area would make it `relative` (`HIT_44`).
  [TOUCH]: { height: 36, borderRadius: '18px', typography: 'body2', '&.MuiChip-clickable': { position: 'absolute' } },
}];
// The first pill is what a plain release does: a primary outline, and primary text while the pointer rests on the microphone.
const PLAIN = { boxSizing: 'border-box', border: '1px solid', borderColor: 'primary.main' };
const LIT = { color: 'primary.main' };
const CHOSEN = { bgcolor: 'primary.main', backgroundImage: 'none', color: 'primary.contrastText', transform: 'scale(1.08)' };
const STATUS = [SURFACE, {
  position: 'absolute', top: 0, display: 'block', boxSizing: 'border-box', height: 24, px: 1.25, borderRadius: '12px', typography: 'caption', lineHeight: '24px', color: 'text.secondary',
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
}];
// "Slide away: not sent", beside the first pill: where a release sends nothing. It lights up in the error colour while the pointer is away.
const AWAY = [SURFACE, {
  position: 'absolute', left: 0, top: 0, visibility: 'hidden', display: 'block', boxSizing: 'border-box', height: 28, px: 1.5, borderRadius: '14px', typography: 'caption', lineHeight: '28px',
  color: 'text.secondary', whiteSpace: 'nowrap', [TOUCH]: { height: 36, borderRadius: '18px', typography: 'body2', lineHeight: '36px' },
}];
const AWAY_LIT = { bgcolor: 'error.main', backgroundImage: 'none', color: 'error.contrastText' };
