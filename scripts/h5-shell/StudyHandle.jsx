// What the study session adds to the mouse handle ("The ball" and "The chip" in docs/design/study-spelling.md): the progress ring and the due badge on the disc, and
// the chip that stands for the bubble while the agent comes first. They only draw what study-session.mjs holds. Part of the mouse ball's chunk (MouseBall.jsx).
// Nothing here animates: the ring and the badge change at once, the chip appears and goes at once (the agent's question is never to wait for a fade).
import { useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import { t, tfill } from './common.jsx';
import { CHIP, placeChip } from './study-layout.mjs';
import { chipWords, ringOf } from './study-auto.mjs';
import { progress } from './study-round-model.mjs';
import { LAYER, PRESS } from './theme.mjs';

const RING_R = 14.25;
const RING_LENGTH = 2 * Math.PI * RING_R;

// The look of the handle as one small string, so a part that draws it is drawn again only when it changes: 'study|<fraction>|<badge>' in Study mode (the fan's Study
// button on while the Learn setting is on), 'scroll|0|<due>' in Scroll mode with the setting on, 'off|0|0' otherwise.
export function markOf(state) {
  const enabled = Boolean(state.settings && state.settings.enabled);
  if (!enabled) return 'off|0|0';
  const ring = ringOf(state.today);
  return state.mode ? `study|${ring.fraction.toFixed(3)}|0` : `scroll|0|${ring.badge}`;
}
export const useStudyMark = session => {
  const [look, fraction, badge] = useSyncExternalStore(session.subscribe, () => markOf(session.getState())).split('|');
  return { look, fraction: Number(fraction), badge: Number(badge) };
};

// On the disc (inside the handle's drawn bar, 32 x 32): in Study mode the ring around the rim, filled by the day's words over the Learn daily goal, starting at the top;
// in Scroll mode a small badge with the number of due words (hidden when none). The disc's own tint is the handle's `data-study`.
export function StudyMark({ session }) {
  const { look, fraction, badge } = useStudyMark(session);
  if (look === 'study') {
    return (
      <Box component="svg" id="h5-study-ring" className="h5-study-ring" width={32} height={32} viewBox="0 0 32 32" aria-hidden="true" focusable="false" data-fraction={fraction}
        sx={theme => ({
          position: 'absolute', left: 0, top: 0, pointerEvents: 'none', transform: 'rotate(-90deg)',
          '& circle': { fill: 'none', strokeWidth: 2.5 },
          '& .h5-study-ring-track': { stroke: theme.mouseHandle.study.track },
          '& .h5-study-ring-fill': { stroke: theme.mouseHandle.study.ring, strokeLinecap: 'round' },
        })}>
        <circle className="h5-study-ring-track" cx="16" cy="16" r={RING_R} />
        {fraction > 0 ? <circle className="h5-study-ring-fill" cx="16" cy="16" r={RING_R} strokeDasharray={`${(RING_LENGTH * fraction).toFixed(2)} ${RING_LENGTH.toFixed(2)}`} /> : null}
      </Box>
    );
  }
  if (look === 'scroll' && badge > 0) {
    return (
      <Box component="span" id="h5-study-badge" className="h5-study-badge" aria-hidden="true"
        sx={theme => ({
          position: 'absolute', left: -12, top: -9, minWidth: 18, height: 18, boxSizing: 'border-box', borderRadius: '9px', px: '5px', textAlign: 'center', pointerEvents: 'none',
          bgcolor: theme.mouseHandle.study.badge, color: theme.mouseHandle.study.badgeText, font: 'inherit', fontSize: 11, fontWeight: 700, lineHeight: '18px',
          '#h5-mouse-handle[data-side="left"] &': { left: 'auto', right: -12 }, // a handle at the left edge: the badge goes to its other side
        })}>{badge}</Box>
    );
  }
  return null;
}

// The chip: while the bubble is collapsed (the agent asked or finished) a small button on the handle's side says so and what is paused ("Agent needs you", "Agent
// finished", "Round paused at 2 / 5"); a tap opens the bubble again at the same word. It sits where the question is not (placeChip), at least 44 px tall.
const DOT = { asks: 'warning.main', finished: 'success.main', working: 'primary.main' };
export function StudyChip({ session }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  if (state.open || !state.paused || !state.anchor) return null;
  const words = chipWords({ paused: state.paused, agent: state.agent, round: state.phase === 'round' && state.round && !state.round.over ? progress(state.round) : null });
  const sub = words.sub ? tfill(t(words.sub.template), ...words.sub.values) : '';
  const place = placeChip({ handle: { x: state.anchor.x, y: state.anchor.y }, area: state.anchor.area });
  const side = place.side === 'right' ? { right: Math.max(CHIP.EDGE, document.documentElement.clientWidth - state.anchor.area.right + CHIP.EDGE) } : { left: state.anchor.area.left + CHIP.EDGE };
  return (
    <Box component="button" type="button" id="h5-study-chip" className="h5-study-chip" data-reason={state.paused} data-agent={state.agent} aria-label={sub ? `${t(words.title)}. ${sub}` : t(words.title)}
      onClick={() => session.open()} style={{ top: place.top, ...side }}
      sx={theme => ({
        position: 'fixed', zIndex: LAYER.handle, height: CHIP.HEIGHT, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: 0,
        pl: '30px', pr: '14px', py: 0, borderRadius: `${theme.notices.radius.capsule}px`, color: 'text.primary', textAlign: 'left', cursor: 'pointer', font: 'inherit',
        bgcolor: theme.notices.surface, backdropFilter: theme.notices.blur, WebkitBackdropFilter: theme.notices.blur, border: `1px solid ${theme.notices.border}`, boxShadow: theme.notices.shadow,
        WebkitTapHighlightColor: 'transparent', touchAction: 'manipulation', maxWidth: 'calc(100vw - 16px)',
        ...PRESS,
        '& b': { display: 'block', ...theme.typography.body2, fontWeight: 500, lineHeight: '16px' },
        '& small': { display: 'block', ...theme.typography.caption, lineHeight: '14px', color: theme.palette.text.secondary },
        '& i': { position: 'absolute', left: 12, top: 17, width: 8, height: 8, borderRadius: 4, bgcolor: DOT[words.dot] ? theme.palette[DOT[words.dot].split('.')[0]].main : 'text.disabled' },
      })}>
      <i />
      <b>{t(words.title)}</b>
      {sub ? <small>{sub}</small> : null}
    </Box>
  );
}
