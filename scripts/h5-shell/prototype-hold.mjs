// The view while a comment is written over a prototype on a touch device ("A comment being written on a phone" in docs/design/prototypes.md), as pure rules
// (test/prototype-hold.test.js); PrototypeHold.jsx does the measuring.

export const HOLD = Object.freeze({
  margin: 24, // the room a pin needs to each edge of what can be seen: its radius and its ring, px
  releaseMs: 1000, // a sheet that closed lets go of the view after this at the latest, keyboard or not
});

// How far the screen moves (px of the display, negative: up) so that a pin whose centre rests at `pin` is between `top` and `bottom`: no further than needed,
// and not at all when it is in sight. Where there is no room for the margins the pin goes to the middle of what there is.
export function liftFor({ pin, top, bottom, margin = HOLD.margin }) {
  if (![pin, top, bottom].every(Number.isFinite)) return 0;
  if (bottom - top < margin * 2) return (top + bottom) / 2 - pin;
  if (pin < top + margin) return top + margin - pin;
  if (pin > bottom - margin) return bottom - margin - pin;
  return 0;
}

// Does a held view let go now? `held`: { width, seen } when it was taken (the window's width and the visible height); `now`: the same, now. A rotated
// window lets go at once; else only when nothing is being written any more and the keyboard is gone (the visible height is back).
export function letsGo({ active, held, now }) {
  if (now.width !== held.width) return true;
  return !active && now.seen >= held.seen - 1;
}
