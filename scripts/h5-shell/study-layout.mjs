// The sizes and the place of the study bubble ("The bubble" and "One line for a word" in docs/design/study-spelling.md). Pure: no React, no DOM
// (test/study-layout.test.js). Numbers come from the owner's prototype (390 px wide phone): the bubble is 322 px wide with 12 px of padding, so its content is 298 px.

export const BUBBLE = Object.freeze({
  WIDTH: 322, PAD: 12, EDGE: 8, // the bubble's width, its inner padding and its least gap to the edge of the free area
  TAIL: 11, TAIL_GAP: 6, // the tail's size and how far the bubble's side is from the handle's disc
  HEAD: 32, // the header row (the dots, the counter, the lightbulb and the close button)
});
const INNER = BUBBLE.WIDTH - 2 * BUBBLE.PAD;
export const TILE = Object.freeze({ HEIGHT: 44, GAP: 6, MAX_ROW: 6, MAX_WIDTH: 56 });
export const SLOT_HEIGHT = 36;
export const ONE_LINE = 14; // the slots of a word of at most this many characters stay on one line

// The size of the slots of a word of `count` characters (hyphen, apostrophe and space count) on one line in `width` px: the gap shrinks first (4, 2, 1 px), then
// the slot and its letter: 24 px with 19 px letters up to 11 characters, 22 / 18 at 12, 21 / 17 at 13, 20 / 16 at 14. A margin of 4 px is kept.
const BY_COUNT = [[11, 24, 19], [12, 22, 18], [13, 21, 17], [14, 20, 16]];
export function slotLayout(count, width = INNER) {
  const n = Math.max(1, Math.floor(count));
  if (n > ONE_LINE) {
    // The last resort: two balanced lines at full size.
    const first = Math.ceil(n / 2);
    return { slot: 24, font: 19, gap: 4, height: SLOT_HEIGHT, rows: [first, n - first] };
  }
  const [, slot, font] = BY_COUNT.find(([max]) => n <= max) || BY_COUNT[BY_COUNT.length - 1];
  const gap = [4, 2, 1].find(candidate => n * slot + (n - 1) * candidate <= width - 4) || 1;
  return { slot, font, gap, height: SLOT_HEIGHT, rows: [n] };
}

// The tiles in rows of at most TILE.MAX_ROW, balanced (the last row is not left with one tile): `count` tiles with the backspace tile. Returns the rows as
// counts and the tile width that fills a row (at least 44 px, at most TILE.MAX_WIDTH).
export function tileRows(count, width = INNER) {
  const total = Math.max(1, Math.floor(count));
  const rows = Math.ceil(total / TILE.MAX_ROW);
  const perRow = Math.ceil(total / rows);
  const sizes = Array.from({ length: rows }, (_, index) => Math.min(perRow, total - index * perRow));
  const widest = Math.max(...sizes);
  const tile = Math.max(TILE.HEIGHT, Math.min(TILE.MAX_WIDTH, Math.floor((width - TILE.GAP * (widest - 1)) / widest)));
  return { rows: sizes, tile };
}

// The height of a bubble that plays a word of `letters` tiles on `lines` lines of slots: the padding, the header, the meaning, the phonetic row, the slots and
// the tiles (with the backspace tile). Used to place the bubble before it is measured.
export function bubbleHeight({ letters, lines = 1 }) {
  const tiles = tileRows(letters + 1);
  return 8 + BUBBLE.HEAD + 32 + 22 + 10 + lines * SLOT_HEIGHT + (lines - 1) * 6 + 10 + tiles.rows.length * TILE.HEIGHT + (tiles.rows.length - 1) * TILE.GAP + 12;
}

// Where the bubble goes: beside the handle's disc, on the side with more room, inside the free `area` (the visible terminal above the bottom bar and the
// on-screen keyboard). `handle` { x, y } the disc's centre, `size` { width, height } the bubble. Returns { left, top, width, tail } where `tail` says where its
// pointer is: { side: 'left' | 'right' | 'top' | 'bottom', at } (`at` the offset along the bubble's side) or null when the handle is covered by nothing and no
// pointer is wanted.
//   - Beside: the bubble's near side is TAIL_GAP + the disc's radius + the tail from the disc. Its bottom is a little below the disc's height (the disc is
//     near the bubble's lower corner, as in the prototype), kept inside the area.
//   - When the area is too narrow to keep the bubble clear of the disc on either side (a handle moved to the middle of a phone), the bubble goes above the disc,
//     or below it where there is no room above, and the pointer is on its bottom (top) side.
export function placeBubble({ handle, area, size, radius = 20 }) {
  const edge = BUBBLE.EDGE;
  const room = area.right - area.left - 2 * edge;
  const width = Math.min(size.width, Math.max(0, room));
  const height = Math.min(size.height, Math.max(0, area.bottom - area.top - 2 * edge));
  const clampY = y => Math.max(area.top + edge, Math.min(area.bottom - edge - height, y));
  const near = radius + BUBBLE.TAIL_GAP + BUBBLE.TAIL / 2;
  const onRight = handle.x > (area.left + area.right) / 2;
  // Room beside the disc on its inner side.
  const innerRoom = onRight ? handle.x - near - (area.left + edge) : (area.right - edge) - (handle.x + near);
  if (innerRoom >= width) {
    const left = onRight ? handle.x - near - width : handle.x + near;
    const top = clampY(handle.y + 27 - height);
    return { left, top, width, height, tail: { side: onRight ? 'right' : 'left', at: Math.max(16, Math.min(height - 16, handle.y - top)) } };
  }
  // Above or below the disc, as far from the area's edges as the width allows, centred toward the disc.
  const left = Math.max(area.left + edge, Math.min(area.right - edge - width, handle.x - width / 2));
  const above = handle.y - radius - near - height;
  if (above >= area.top + edge) return { left, top: above, width, height, tail: { side: 'bottom', at: Math.max(16, Math.min(width - 16, handle.x - left)) } };
  const top = Math.min(area.bottom - edge - height, handle.y + radius + near);
  return { left, top, width, height, tail: { side: 'top', at: Math.max(16, Math.min(width - 16, handle.x - left)) } };
}

// The chip that stands for a collapsed bubble ("The chip" in docs/design/study-spelling.md): 44 px tall (a touch target), on the handle's side of the free area, with its
// bottom CHIP.ABOVE px above the disc's centre (the prototype: the chip sits above the question box that the handle's place shows at the foot of the terminal,
// never over it). Near the top of the area, where there is no room above, it goes below the disc. `handle` { x, y } the disc's centre, `area` the free area.
// Returns { side: 'left' | 'right', top }: the chip is `edge` px from that side of the area.
export const CHIP = Object.freeze({ HEIGHT: 44, ABOVE: 120, EDGE: 8 });
export function placeChip({ handle, area }) {
  const side = handle.x > (area.left + area.right) / 2 ? 'right' : 'left';
  const least = area.top + CHIP.EDGE;
  const most = Math.max(least, area.bottom - CHIP.EDGE - CHIP.HEIGHT);
  const above = handle.y - CHIP.ABOVE - CHIP.HEIGHT;
  const top = above >= least ? above : handle.y + 36;
  return { side, top: Math.max(least, Math.min(most, top)) };
}
