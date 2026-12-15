// The input block on the left edge ("The input block on the left edge" in docs/design/page-terminal-and-bottom-bar.md): on a computer, in a terminal that runs the
// Claude CLI, the draft input bar is not at the bottom. A small block is docked on the left edge of the terminal area; a click expands the input box to the right edge, and
// both move only up and down. Pure: no React, no DOM, no storage (test/input-block.test.js). The state around it (the switch, the open box, the handle's box) is in
// input-block-state.mjs, the drawing in Terminal.jsx (`InputBlock`).
//
// One number is the place: BOTTOM, the distance in px from the bottom of the terminal area to the bottom edge of the block (and of the open box, which has the same
// bottom edge). Rectangles are { left, top, right, bottom } in page coordinates (`area`: the terminal area, `handle`: the mouse handle's touch box).

export const BLOCK = Object.freeze({
  WIDTH: 20, HEIGHT: 56, // the collapsed block; the open box is as high as its draft (`boxSize`: 3 terminal rows at one line, 56px while the cell height is not known)
  GUTTER: 24, // the terminal keeps this much room on its left, so the block never hides a column of text
  MIN_AREA: 560, // the terminal area must be at least this wide (px)
  DEFAULT_BOTTOM: 96, // the distance from the bottom, used while none is stored
  DRAG_PX: 4, // a press that moves more than this is a drag, less is a click
  HANDLE_INSET: 56, // the open box leaves this on its right where the mouse handle (44px) and 12px are (vertical ranges overlapping)
  HANDLE_GAP: 8, // the block stays this far from the mouse handle's touch box when the handle is on the left edge
  NARROW: 720, // below this area width Saved commands and Docs go into the More menu (the box is the area less the handle's inset)
});

// The open box at an empty or one-line draft is as high as Claude Code's own prompt box in the terminal: three terminal rows (a top rule, the `❯` row, a bottom rule;
// the owner's request, 2026-12-15, "The input block on the left edge" in docs/design/page-terminal-and-bottom-bar.md). `cell` is the terminal's cell height in px, measured
// at run time (h5.js `publishCell`; 0 or not a number while the terminal is hidden or not measured: then today's 56px). The controls inside need room: the field is
// FIELD_MAX (40px) high when the box has room, and shrinks down to FIELD_MIN (32px) as the box gets lower, always with PAD_MIN (4px) above and below; a box lower than
// FIELD_MIN + 2 x PAD_MIN (a small font) is not made lower than that. Returns { height, field, pad, rows }: the box's height at one line, the field's height, the space
// above and below the field (the box's vertical padding), and whether the three rows themselves decide the height (false: the controls' minimum, or the fallback).
// A draft of several lines adds to `height` what its field grows by, so the box's height is always `field + 2 x pad`.
export const BOX = Object.freeze({ ROWS: 3, FIELD_MAX: 40, FIELD_MIN: 32, PAD_MIN: 4, FALLBACK: 56 });
export function boxSize(cell) {
  if (typeof cell !== 'number' || !Number.isFinite(cell) || !(cell > 0)) return { height: BOX.FALLBACK, field: BOX.FIELD_MAX, pad: (BOX.FALLBACK - BOX.FIELD_MAX) / 2, rows: false };
  const least = BOX.FIELD_MIN + 2 * BOX.PAD_MIN;
  const wanted = BOX.ROWS * cell;
  const height = Math.max(wanted, least);
  const field = Math.max(BOX.FIELD_MIN, Math.min(BOX.FIELD_MAX, height - 2 * BOX.PAD_MIN));
  return { height, field, pad: (height - field) / 2, rows: wanted >= least };
}

// Is the block mode on? All of these must hold: a computer (input mode 'pointer'), a Claude session shown, a terminal area of at
// least MIN_AREA px, and the device switch not off. Anything else keeps today's bottom bar.
export function inputBlockOn({ input, agent, width, enabled = true } = {}) {
  return input === 'pointer' && agent === 'claude' && Number.isFinite(width) && width >= BLOCK.MIN_AREA && enabled !== false;
}

// The stored distance: a whole number of px (0 or more), else the default.
export function parseBottom(text) {
  if (typeof text !== 'string' || !/^\d{1,5}$/.test(text.trim())) return BLOCK.DEFAULT_BOTTOM;
  return Number(text.trim());
}
export const bottomText = bottom => String(Math.max(0, Math.round(bottom)));

const high = area => Math.max(0, area.bottom - area.top);
// `bottom` kept so that the bottom edge is not below the area's bottom and the top of what is shown (`height` tall) is not above its top.
export function clampBottom(bottom, height, area) {
  const most = Math.max(0, high(area) - height);
  return Math.max(0, Math.min(most, Number.isFinite(bottom) ? bottom : BLOCK.DEFAULT_BOTTOM));
}

// A drag: the pointer at `y` now, the press at `y0` where the place was `start`; moving the pointer down lowers the block.
export const dragBottom = (start, y0, y) => start - (y - y0);
// A press has moved far enough to be a drag.
export const dragStarts = (dx, dy) => Math.hypot(dx, dy) > BLOCK.DRAG_PX;

// Which side the mouse handle is on, from its touch box: 'right' while it reaches into the 56px on the area's right, 'left' while it is within the block's width and gap
// of the area's left edge, else null (a handle in the middle is not handled: it only lies above the box).
export function handleSide(area, handle) {
  if (!handle) return null;
  if (handle.right > area.right - BLOCK.HANDLE_INSET) return 'right';
  if (handle.left < area.left + BLOCK.WIDTH + BLOCK.HANDLE_GAP) return 'left';
  return null;
}

// How many px two vertical ranges share.
export const overlap = (aTop, aBottom, bTop, bBottom) => Math.max(0, Math.min(aBottom, bBottom) - Math.max(aTop, bTop));

// The open box's right inset: 56px while the handle is on the right and its vertical range overlaps the box's by at least 1px, else 0. `bottom` is the shown distance.
export function rightInset({ area, handle, bottom, height }) {
  if (handleSide(area, handle) !== 'right') return 0;
  const edge = area.bottom - bottom;
  return overlap(edge - height, edge, handle.top, handle.bottom) >= 1 ? BLOCK.HANDLE_INSET : 0;
}

// With the handle on the left edge, the distances the block may not have: the open interval (lo, hi) of `bottom` where it would come within HANDLE_GAP of the handle's box.
export function forbidden({ area, handle, height }) {
  if (handleSide(area, handle) !== 'left') return null;
  return { lo: area.bottom - handle.bottom - BLOCK.HANDLE_GAP - height, hi: area.bottom - handle.top + BLOCK.HANDLE_GAP };
}

// `bottom` (already clamped) moved out of the forbidden interval: to the side the block came from (`previous`), else the nearer end; an end the area has no room for
// is not used. Dragging across the interval jumps over it: the block is never inside.
export function avoidHandle(bottom, { area, handle, height, previous = null }) {
  const zone = forbidden({ area, handle, height });
  if (!zone || bottom <= zone.lo || bottom >= zone.hi) return bottom;
  const most = Math.max(0, high(area) - height);
  const below = zone.lo >= 0 ? zone.lo : null; // the distance just under the handle (the block below it)
  const above = zone.hi <= most ? zone.hi : null;
  if (below === null && above === null) return bottom;
  if (below === null) return above;
  if (above === null) return below;
  if (previous !== null && previous <= zone.lo) return below;
  if (previous !== null && previous >= zone.hi) return above;
  return bottom - zone.lo <= zone.hi - bottom ? below : above;
}

// The distance shown for a wanted one (the stored value, or the pointer's): clamped to the area, then kept off the handle. The stored value is not changed by this.
export function shownBottom(wanted, { area, handle = null, height = BLOCK.HEIGHT, previous = null }) {
  const bottom = clampBottom(wanted, height, area);
  return clampBottom(avoidHandle(bottom, { area, handle, height, previous }), height, area);
}

// Where the browser request card of the session shown sits (Terminal.jsx `SessionRequest`): `bottom`, the distance in px from the bottom of the terminal area to the
// card's bottom edge. By default 8px. While the input box is open (`box`: { bottom, top } of its vertical range, from the area's bottom) the card never covers the
// box and the box never covers the card: under the box when the card fits there (the box was dragged up), else above it, else (a window too short for both) as high as
// the area allows, and then the card is the layer on top (`over`), because a request waits for the person. Collapsed, the block is on the left edge and the card
// keeps 32px from it (CSS), so only the open box needs room.
export const REQUEST_GAP = 8;
export function requestPlace({ areaHeight, cardHeight, box = null }) {
  if (!box || !(cardHeight > 0)) return { bottom: REQUEST_GAP, over: false };
  if (box.bottom >= REQUEST_GAP + cardHeight + REQUEST_GAP) return { bottom: REQUEST_GAP, over: false };
  const above = box.top + REQUEST_GAP;
  if (above + cardHeight + REQUEST_GAP <= areaHeight) return { bottom: above, over: false };
  return { bottom: Math.max(REQUEST_GAP, areaHeight - REQUEST_GAP - cardHeight), over: true };
}

// The shortcut that opens the box (and focuses its field) while the focus is in the terminal: Ctrl+; (Control only, on every system). Why: a terminal program never
// receives it (xterm sends nothing for it), Claude Code has no key on it, Chrome and the systems do not claim it, and unlike Alt+letter on a Mac it types no character.
export const SHORTCUT_LABEL = 'Ctrl+;';
export function isOpenShortcut(event) {
  if (!event || event.repeat || event.isComposing) return false;
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  return event.key === ';' || event.code === 'Semicolon';
}
