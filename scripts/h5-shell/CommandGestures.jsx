import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from './motion.mjs';
import { velocityOf } from './sheet-drag.mjs';
import { PULL, claimPull, pullArmed, pullShown, releasePull } from './command-pull.mjs';
import { phoneView } from './nav-model.mjs';
import { Icon } from './Icons.jsx';
import { t } from './common.jsx';

// The pull down that opens the search and command bar on a phone ("Gestures of the phone" in docs/design/apps-and-navigation.md and "The pull down" in docs/design/page-navigation.md),
// the vertical twin of DrawerGestures.jsx: a finger that lands on the session header and moves down pulls a hint (a pill that reads like the field, "Pull down to search", then
// "Release to search") out from above the top edge, 1:1 up to a limit; a let-go past PULL.trigger, or a quick flick, opens the bar, anything less sends the hint back. It uses
// the numbers and the claim of a sheet's drag (sheet-drag.mjs `claimGesture`: the first 6px decide, a sideways or upward move stays the page's) and moves only `transform` and
// `opacity`, nothing runs while nothing moves.
// Where it starts: ONLY on the session header (`.h5-header` of the Sessions page), never inside the terminal (its scroll is its own) and never on the task list or another page. It is off
// on the wide layout (the header's search icon and Ctrl/Cmd+K are there), in a pane, while the drawer, a dialog, a sheet, the switcher or the bar itself is open, while the keyboard is up,
// when another page (Settings, T-Attention, an app) is shown, while a row of the task list is lifted, and on the mouse handle and ball.
const NO_START = '#h5-mouse-handle, #h5-mouse-ball, [data-no-edge-swipe]';

function allowed(state, target) {
  if (state.wide || state.pane || state.tasksOpen || state.commandBar || state.softKeyboard || state.input === 'pointer') return false;
  if (phoneView({ settingsOpen: state.settingsOpen, attentionOpen: Boolean(state.attention && state.attention.open), app: state.app }) !== 'sessions') return false;
  if (document.querySelector('.MuiModal-root:not(.MuiModal-hidden), #h5-switcher')) return false;
  if (document.body.classList.contains('h5-task-float-lifted')) return false;
  return target instanceof Element && Boolean(target.closest('#h5-app .h5-header')) && !target.closest(NO_START);
}

export function CommandGestures({ ui }) {
  const hint = useRef(null);
  const caption = useRef(null);
  useEffect(() => {
    let g = null; // { id, x0, y0, dy, mode, samples, armed }
    const place = (shown, armed) => {
      const el = hint.current;
      if (!el) return;
      el.style.display = 'block';
      el.style.transition = 'none';
      el.style.transform = `translateY(${shown - PULL.max}px)`;
      el.style.opacity = String(Math.min(1, shown / (PULL.max * 0.6)));
      if (caption.current) caption.current.textContent = t(armed ? 'Release to search' : 'Pull down to search');
    };
    const hide = () => {
      const el = hint.current;
      if (!el) return;
      el.style.display = 'none';
      el.style.transition = '';
      el.style.transform = '';
      el.style.opacity = '';
    };
    // The hint goes back up with a short ease, or at once with reduced motion; the end clears what the gesture set (`transitionend`, no timer).
    const settleBack = () => {
      const el = hint.current;
      if (!el) return;
      if (prefersReducedMotion()) { hide(); return; }
      const ease = `${SPRING_MS}ms ${SPRING_EASING}`;
      el.style.transition = `transform ${ease}, opacity ${ease}`;
      el.style.transform = `translateY(${-PULL.max}px)`;
      el.style.opacity = '0';
      el.addEventListener('transitionend', function done(event) {
        if (event.target !== el) return;
        el.removeEventListener('transitionend', done);
        hide();
      });
    };
    const finish = (event, lifted) => {
      const done = g;
      g = null;
      if (!done || done.mode !== 'pull') return;
      // The end event is not stopped: the control under the finger gets it and lets go of its pressed state (the ripple); `touchmove` stays ours, `preventDefault` stops the click.
      if (event.cancelable) event.preventDefault(); // no click after a pull
      const velocity = velocityOf(done.samples, event.timeStamp || performance.now());
      if (lifted && releasePull({ dy: done.dy, velocity }) === 'open') { hide(); ui.actions.openCommandBar({ how: 'pull' }); } else settleBack();
    };
    const onStart = event => {
      if (g && event.touches.length > 1) { finish(event, false); return; } // a second finger ends the pull where it is
      g = null;
      if (event.touches.length !== 1 || !allowed(ui.get(), event.target)) return;
      const touch = event.touches[0];
      g = { id: touch.identifier, x0: touch.clientX, y0: touch.clientY, dy: 0, mode: null, samples: [], armed: false };
    };
    const onMove = event => {
      if (!g) return;
      const touch = [...event.touches].find(item => item.identifier === g.id);
      if (!touch) return;
      g.dy = touch.clientY - g.y0;
      if (!g.mode) {
        g.mode = claimPull({ dx: touch.clientX - g.x0, dy: g.dy });
        if (!g.mode) return;
        if (g.mode === 'native') { g = null; return; } // the touch stays the page's
      }
      event.stopPropagation(); // the page's own touch handling does not see it
      if (event.cancelable) event.preventDefault();
      g.armed = pullArmed(g.dy);
      g.samples.push({ t: event.timeStamp || performance.now(), offset: g.dy });
      if (g.samples.length > 12) g.samples.shift();
      place(pullShown(g.dy), g.armed);
    };
    const onEnd = event => finish(event, event.type === 'touchend');
    document.addEventListener('touchstart', onStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onMove, { capture: true, passive: false });
    document.addEventListener('touchend', onEnd, { capture: true });
    document.addEventListener('touchcancel', onEnd, { capture: true });
    return () => {
      document.removeEventListener('touchstart', onStart, true);
      document.removeEventListener('touchmove', onMove, true);
      document.removeEventListener('touchend', onEnd, true);
      document.removeEventListener('touchcancel', onEnd, true);
    };
  }, [ui]);
  // The hint: drawn once, hidden; the gesture shows it, places it and hides it. Out of the Tab order and of the reader's (the search icon is the way for those).
  return createPortal(
    <Box ref={hint} id="h5-pull-search" aria-hidden="true" sx={{ display: 'none', position: 'fixed', top: 0, left: 0, right: 0, zIndex: 1100, pointerEvents: 'none', pt: 'max(8px, env(safe-area-inset-top))', px: 2, height: PULL.max, boxSizing: 'border-box' }}>
      <Paper elevation={4} sx={{ display: 'flex', alignItems: 'center', gap: 1.5, height: 44, px: 2, borderRadius: 22, color: 'text.secondary' }}>
        <Icon name="search" size={22} />
        <Typography variant="body1" noWrap>{t('Search apps, sessions, tasks and settings')}</Typography>
      </Paper>
      <Typography ref={caption} variant="body2" color="text.secondary" sx={{ textAlign: 'center', pt: 0.75 }}>{t('Pull down to search')}</Typography>
    </Box>,
    document.body,
  );
}
