// The sizes of the study bubble and the place of its chip ("The bubble" and "One line for a word" in docs/design/study-spelling.md; the bubble's own place is study-place.mjs). Pure: no React, no DOM
// (test/study-layout.test.js). Numbers come from the owner's prototype (390 px wide phone): the bubble is 322 px wide with 12 px of padding, so its content is 298 px.

export const BUBBLE = Object.freeze({
  WIDTH: 322, PAD: 12, // the bubble's width and its inner padding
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

// The lines the text of a sentence (the characters before and after its gap) takes in the bubble's 298 px at the body size: about 38 characters a line.
export const SENTENCE_LINE = Object.freeze({ CHARS: 38, HEIGHT: 26 });
export const textLines = count => Math.max(0, Math.ceil(Math.max(0, Math.floor(count)) / SENTENCE_LINE.CHARS));

// The height of a bubble that plays a word of `letters` tiles on `lines` lines of slots: the padding, the header, the meaning, the phonetic row, the slots and
// the tiles (with the backspace tile). `text`: the lines of a sentence around the gap (the slots are then a part of the sentence; the lines of text are added). Used to place
// the bubble before it is measured.
export function bubbleHeight({ letters, lines = 1, text = 0 }) {
  const tiles = tileRows(letters + 1);
  return 8 + BUBBLE.HEAD + 32 + 22 + 10 + lines * SLOT_HEIGHT + (lines - 1) * 6 + text * SENTENCE_LINE.HEIGHT + 10 + tiles.rows.length * TILE.HEIGHT + (tiles.rows.length - 1) * TILE.GAP + 12;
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
