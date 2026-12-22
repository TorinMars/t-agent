import { useRef } from 'react';
import Box from '@mui/material/Box';
import { SPRING_EASING, SPRING_MS, prefersReducedMotion } from './motion.mjs';
import { velocityOf } from './sheet-drag.mjs';
import { PULL_TAB, claimTabPull, pullTarget, openableLayers, releaseTabPull } from './layers-model.mjs';
import { openLayerById } from './layers-actions.mjs';

// The pull tab ("The layers" in docs/design/page-navigation.md): a small tab (56 x 24px) that hangs under the session header, centred, on a touch screen. A pull down on it opens the
// layer used last (the list of the apps the first time) and a tap opens the list of the apps (AllApps.jsx). It is a strip of its own, outside the terminal and far from the mouse handle, so the terminal's scroll is
// never taken, and it is marked `data-no-edge-swipe` so the header's pull down (the search bar, CommandGestures.jsx) does not start on it. The finger moves the tab 1:1 (only
// `transform`); a let-go past 48px or a quick flick opens, anything less sends it back. It is out of the Tab order and of a reader's (the bar's Apps button is the way for those).
const TAB_W = 56;
const TAB_H = 24;

export function PullTab({ ui }) {
  const tab = useRef(null);
  const drag = useRef(null);
  const place = dy => {
    const el = tab.current;
    if (!el) return;
    el.style.transition = 'none';
    el.style.transform = `translate(-50%, ${Math.max(0, Math.min(dy, PULL_TAB.open * 1.5))}px)`;
  };
  const back = () => {
    const el = tab.current;
    if (!el) return;
    el.style.transition = prefersReducedMotion() ? 'none' : `transform ${SPRING_MS}ms ${SPRING_EASING}`;
    el.style.transform = 'translate(-50%, 0)';
  };
  const open = () => {
    const state = ui.get();
    const target = pullTarget(state.lastLayer, openableLayers({ learnEnabled: state.learnEnabled, appsOn: state.appsOn }));
    if (target) openLayerById(ui, target); else if (ui.actions.openAllApps) ui.actions.openAllApps();
  };
  const onTouchStart = event => {
    if (event.touches.length !== 1) { drag.current = null; return; }
    const touch = event.touches[0];
    drag.current = { x: touch.clientX, y: touch.clientY, mode: null, dy: 0, samples: [] };
  };
  const onTouchMove = event => {
    const d = drag.current;
    if (!d) return;
    const touch = event.touches[0];
    d.dy = touch.clientY - d.y;
    if (!d.mode) {
      d.mode = claimTabPull({ dx: touch.clientX - d.x, dy: d.dy });
      if (!d.mode) return;
      if (d.mode === 'native') { drag.current = null; return; }
    }
    d.samples.push({ t: event.timeStamp || performance.now(), offset: d.dy });
    if (d.samples.length > 12) d.samples.shift();
    place(d.dy);
  };
  const onTouchEnd = event => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.mode !== 'pull') return;
    if (event.cancelable) event.preventDefault(); // no click after a pull
    const velocity = velocityOf(d.samples, event.timeStamp || performance.now());
    if (event.type === 'touchend' && releaseTabPull({ dy: d.dy, velocity }) === 'open') { back(); open(); } else back();
  };
  return (
    <Box ref={tab} id="h5-pull-tab" aria-hidden="true" data-no-edge-swipe="" onClick={() => ui.actions.openAllApps && ui.actions.openAllApps()}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}
      sx={{ position: 'absolute', top: '100%', left: '50%', width: TAB_W, height: TAB_H, transform: 'translate(-50%, 0)', zIndex: 2, bgcolor: 'background.paper', borderRadius: '0 0 12px 12px', boxShadow: 2,
        display: 'flex', alignItems: 'center', justifyContent: 'center', touchAction: 'none' }}>
      <Box sx={{ width: 32, height: 4, borderRadius: 2, bgcolor: 'text.disabled' }} />
    </Box>
  );
}
