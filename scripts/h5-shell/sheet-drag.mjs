// The decisions of a sheet that follows the finger ("Bottom sheets" in docs/design/page-dialogs.md), as pure functions, so the numbers are tested
// without a browser (test/sheet-drag.test.js); BottomSheet.jsx `useSheetDrag` does the touching. Distances are in px "toward closing": down for a
// sheet at the bottom of the screen. `offset` is how far the sheet is from its open place (0: open).

export const SHEET_DRAG = {
  slop: 6, // px the finger moves before the gesture is a drag of the sheet, a scroll or a sideways swipe
  share: 0.25, // a drag past this share of the sheet's height closes it when let go...
  maxPx: 160, // ...or past this many px, for a tall sheet
  minPx: 40, // ...but never less (a short sheet)
  flick: 0.5, // px/ms (500 px/s): a quicker move toward closing closes it, one as quick the other way keeps it open
  flickMinPx: 16, // a flick still has to move the sheet a little
  window: 80, // ms of samples the speed is measured over when the finger lifts
};

// What a move of the finger is, once it has gone past the slop: 'sheet' (the sheet follows it), 'native' (the content scrolls, or a sideways gesture
// of the content), or null (too early to say). `dx`, `toward`: the move from the touch's start (`toward` > 0 toward closing); `grip`: the touch began
// on the handle or the header, which always drag the sheet; `atEdge`: every scrolling box between the touch and the sheet is at its start (scrolled to
// the top for a bottom sheet), so there is nothing to scroll back first; `offset`: where the sheet was when the finger came down (above 0 while it was
// still opening or springing back: the finger takes it over).
export function claimGesture({ dx = 0, toward = 0, grip = false, atEdge = true, offset = 0, slop = SHEET_DRAG.slop }) {
  if (Math.abs(dx) < slop && Math.abs(toward) < slop) return null;
  if (Math.abs(dx) > Math.abs(toward)) return 'native';
  if (toward > 0) return grip || atEdge ? 'sheet' : 'native';
  return offset > 0.5 ? 'sheet' : 'native'; // back toward open: only a sheet that is not fully open yet follows (it stops at open)
}

// Where the sheet is while the finger moves it: 1:1 with the finger, never past its open place.
export const sheetOffset = (startOffset, toward) => Math.max(0, startOffset + toward);

// The distance past which a let-go closes a sheet of `size` px.
export const closeDistance = size => Math.max(SHEET_DRAG.minPx, Math.min(SHEET_DRAG.maxPx, size * SHEET_DRAG.share));

// When the finger lifts: 'close' or 'stay' (spring back to open). `velocity`: px/ms toward closing over the last moments.
export function releaseSheet({ offset, size, velocity = 0 }) {
  if (velocity >= SHEET_DRAG.flick && offset >= SHEET_DRAG.flickMinPx) return 'close';
  if (velocity <= -SHEET_DRAG.flick) return 'stay';
  return offset >= closeDistance(size) ? 'close' : 'stay';
}

// The speed toward closing (px/ms) from samples `[{ t, offset }]`, over the last SHEET_DRAG.window ms; 0 with fewer than two.
export function velocityOf(samples, now = samples.length ? samples[samples.length - 1].t : 0) {
  const recent = samples.filter(sample => now - sample.t <= SHEET_DRAG.window);
  if (recent.length < 2) return 0;
  const first = recent[0];
  const last = recent[recent.length - 1];
  const dt = last.t - first.t;
  return dt > 0 ? (last.offset - first.offset) / dt : 0;
}

// The vertical move of a computed CSS transform ('none', 'matrix(a, b, c, d, tx, ty)', 'matrix3d(... tx, ty, tz, 1)'): where a sheet is during its
// opening slide, so a finger can take it over from there.
export function translateYOf(transform) {
  if (!transform || transform === 'none') return 0;
  const match = /^matrix(3d)?\((.+)\)$/.exec(String(transform).trim());
  if (!match) return 0;
  const values = match[2].split(',').map(value => parseFloat(value));
  const y = match[1] ? values[13] : values[5];
  return Number.isFinite(y) ? y : 0;
}
