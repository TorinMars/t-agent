// The decisions of the pull down that opens the search and command bar on a phone ("Gestures of the phone" in docs/design/apps-and-navigation.md), as pure functions, so the
// numbers are tested without a browser (test/command-index.test.js); CommandGestures.jsx does the touching. The numbers of a sheet's drag are reused (sheet-drag.mjs): the same
// slop, the same flick speed. `dy` is how far the finger moved down from where it landed.
import { SHEET_DRAG, claimGesture } from './sheet-drag.mjs';

export const PULL = {
  trigger: 80, // px the finger moves down before a let-go opens the bar ("Release to search")
  max: 88, // px the hint comes down at most (it follows the finger at 3/4 of its speed up to here)
  follow: 0.75,
};

// What a move is once it is past the slop: 'pull' (the hint follows the finger), 'native' (the page's own touch: a scroll, a sideways swipe, an upward move) or null (too early).
export function claimPull({ dx = 0, dy = 0 }) {
  const claim = claimGesture({ dx, toward: dy, grip: true, atEdge: true, offset: 0 });
  return claim === 'sheet' ? 'pull' : claim;
}

// How far the hint is shown (px, 0..max) for a finger that has moved `dy` down.
export const pullShown = dy => Math.min(PULL.max, Math.max(0, dy) * PULL.follow);
// Whether a let-go now opens the bar: the finger went far enough ("Release to search" shows), or it was a flick that moved a little.
export const pullArmed = dy => dy >= PULL.trigger;
export function releasePull({ dy = 0, velocity = 0 }) {
  if (pullArmed(dy)) return 'open';
  return velocity >= SHEET_DRAG.flick && dy >= SHEET_DRAG.flickMinPx ? 'open' : 'cancel';
}
