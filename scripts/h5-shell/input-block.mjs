// The input block on the left edge ("The input block on the left edge" in docs/design/page-terminal-and-bottom-bar.md): on a computer, in a terminal that runs the
// Claude CLI, the draft input bar is not at the bottom. A small handle sits in the terminal's left gutter; a click opens the draft as ONE terminal row from the gutter to
// the right edge, and both move only up and down. Pure: no React, no DOM, no storage (test/input-block.test.js). The state around it (the switch, the open line, the
// mouse handle's box) is in input-block-state.mjs, the drawing in Terminal.jsx and InputLine.jsx.
//
// One number is the place: BOTTOM, the distance in px from the bottom of the terminal area to the bottom edge of the handle's row (and of the open line, which has the
// same bottom edge). Rectangles are { left, top, right, bottom } in page coordinates (`area`: the terminal area, `handle`: the mouse handle's touch box).

export const BLOCK = Object.freeze({
  WIDTH: 20, // the handle in the gutter
  HANDLE_MIN: 16, // the handle is one terminal row high, at least this
  ROW_FALLBACK: 16, // the row height while the terminal's cell is not measured
  GUTTER: 24, // the terminal keeps this much room on its left, so the handle never hides a column of text
  MIN_AREA: 560, // the terminal area must be at least this wide (px)
  DEFAULT_BOTTOM: 96, // the distance from the bottom, used while none is stored
  DRAG_PX: 4, // a press that moves more than this is a drag, less is a click
  HANDLE_INSET: 56, // the open line leaves this on its right where the mouse handle (44px) and 12px are (vertical ranges overlapping)
  HANDLE_GAP: 8, // the handle of the block stays this far from the mouse handle's touch box when that is on the left edge
});

// The open line at an empty or one-line draft is exactly one terminal row (the owner's approved prototype pr-ekotf73056, 2026-12-23). `cell` is the terminal's cell height
// in px, measured at run time (h5.js `publishCell`; 0 or not a number while the terminal is hidden or not measured: then ROW_FALLBACK). A draft of several lines adds
// one row per line upward. Returns { height, handle, measured }: the row's height and the handle's (at least HANDLE_MIN, centred on the row).
export function boxSize(cell) {
  const measured = typeof cell === 'number' && Number.isFinite(cell) && cell > 0;
  const height = measured ? cell : BLOCK.ROW_FALLBACK;
  return { height, handle: Math.max(BLOCK.HANDLE_MIN, height), measured };
}

// The terminal's row grid as distances from the area's bottom: `base` is the area's bottom less the drawn screen's top edge (both in page px), so the rows' edges are at
// base - k x cell. The nearest edge to `bottom`; without a grid (not measured) `bottom` as it is.
export function snapBottom(bottom, grid) {
  if (!grid || !(grid.cell > 0) || !Number.isFinite(grid.base)) return bottom;
  return grid.base - Math.round((grid.base - bottom) / grid.cell) * grid.cell;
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

// The distance shown for a wanted one (the stored value, or the pointer's): clamped to the area, kept off the handle, then on the terminal's row grid (`grid`, see
// `snapBottom`): the nearest row edge that is still inside the area and off the handle. The stored value is not changed by this.
export function shownBottom(wanted, { area, handle = null, height = BLOCK.ROW_FALLBACK, previous = null, grid = null }) {
  const clamped = clampBottom(wanted, height, area);
  const free = clampBottom(avoidHandle(clamped, { area, handle, height, previous }), height, area);
  if (!grid || !(grid.cell > 0)) return free;
  const most = Math.max(0, high(area) - height);
  const zone = forbidden({ area, handle, height });
  const ok = value => value >= -0.01 && value <= most + 0.01 && !(zone && value > zone.lo + 0.01 && value < zone.hi - 0.01);
  const first = snapBottom(free, grid);
  const toward = free >= first ? 1 : -1; // the nearer neighbour first
  for (let step = 0; step <= 6; step += 1) {
    for (const value of step ? [first + toward * step * grid.cell, first - toward * step * grid.cell] : [first]) if (ok(value)) return value;
  }
  return free;
}

// ── Following Claude's prompt row ──
// Claude Code's footer grows and shrinks (it lists the running background agents under the prompt row), so the prompt row moves. The line follows it: h5.js reads the
// drawn rows of the shown terminal after each redraw, `findPromptRow` says where the prompt is, and `followWanted` turns that into the line's bottom edge.
//
// The footer as Claude Code 2.1.357 draws it: a rule row (box-drawing dashes, sometimes with a label near its right end), the prompt row (❯ and a no-break space;
// ! in shell mode), the prompt's own further rows (indented, or empty), a rule row, then the status rows. Earlier messages of the person also start with ❯ but have no
// rules around them, and the rows of a dialog or a list are not directly under a rule.
export const PROMPT_SCAN_ROWS = 80; // only this many rows at the bottom of the screen can hold the footer: the work per redraw is bounded
const RULE_ROW = /^\u2500{4,}/;
const PROMPT_ROW = /^[\u276f!](?:[ \u00a0]|$)/;
const PROMPT_MORE = /^(?:\s|$)/; // a further row of the prompt
// `rows`: the rows of the visible screen as strings, top first. -> the index of the prompt row (the first row of the prompt area), the lowest one that fits, or null.
export function findPromptRow(rows) {
  const first = Math.max(0, rows.length - PROMPT_SCAN_ROWS);
  for (let at = rows.length - 2; at > first; at -= 1) {
    if (!PROMPT_ROW.test(rows[at]) || !RULE_ROW.test(rows[at - 1])) continue;
    for (let below = at + 1; below < rows.length; below += 1) {
      if (RULE_ROW.test(rows[below])) return at;
      if (!PROMPT_MORE.test(rows[below])) break;
    }
  }
  return null;
}

// The distance the followed line is placed at, or null when it does not follow (following is off, or no prompt row was ever known): then the stored place applies.
// `row`: how many rows of the screen are under the prompt row, null while it is not known; `cell`: the row height; `gap`: from the area's bottom up to the drawn
// screen's bottom edge; `last`: what was followed last, kept while the row is not known.
export function followWanted({ follow = true, row = null, cell = 0, gap = 0, last = null } = {}) {
  if (!follow) return null;
  if (Number.isInteger(row) && row >= 0 && cell > 0 && Number.isFinite(gap)) return gap + row * cell;
  return Number.isFinite(last) ? last : null;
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

// Voice input from the keyboard: Ctrl+' (Control only) starts listening and stops it. Why this key: xterm sends no byte for it (only the letters, space, 3 to 8 and
// the brackets have control codes), Claude Code has no key on it, Chrome and the systems do not claim it, and it types no character on a Mac.
export const VOICE_SHORTCUT_LABEL = "Ctrl+'";
export function isVoiceShortcut(event) {
  if (!event || event.repeat || event.isComposing) return false;
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  return event.key === "'" || event.code === 'Quote';
}

// The mic of the line, held down: a release this far (px) from the icon sends nothing; a press shorter than this (ms) with nothing recognised records nothing.
export const MIC = Object.freeze({ CANCEL_PX: 32, SHORT_MS: 300 });
export function micFar(point, rect) {
  const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
  const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
  return Math.hypot(dx, dy) > MIC.CANCEL_PX;
}
export const micShort = (heldMs, heard) => heldMs < MIC.SHORT_MS && !heard;

// The choice bubbles of the held mic: what a release does with the spoken text ("Voice input" in docs/design/page-terminal-and-bottom-bar.md). An outcome is
// '<translate|spoken>-<box|send>': translated or as spoken, left in the input box or sent.

// What the bubbles need of GET /api/translate/config: is a translator there (this engine's, or a linked engine's: `shared_from`), and does Translate only fill
// the box ("Review before sending"). null while the answer is not known (still asked, or the read failed): then there are no bubbles.
export function voiceTranslation(config) {
  if (!config || typeof config !== 'object') return null;
  return { translate: Boolean(config.shared_from) || Boolean(config.enabled && config.hasApiKey), review: config.review_before_send === true };
}

// The bubbles, in reading order. With a translator a 2 x 2 group (the row is the translation, the column the destination), else one row of two. `default` marks
// what a release on the mic itself does.
export function voiceBubbles(translation) {
  if (!translation) return [];
  const bubble = (id, standard) => ({ id, label: id.endsWith('-box') ? 'To input box' : 'Send', default: id === standard });
  if (!translation.translate) return ['spoken-box', 'spoken-send'].map(id => bubble(id, 'spoken-send'));
  return ['translate-box', 'translate-send', 'spoken-box', 'spoken-send'].map(id => bubble(id, translation.review ? 'translate-box' : 'translate-send'));
}

// What a release on the mic does when no bubble was chosen: 'spoken-send' without a translator, else 'default', the Translate action as it is set up (it reads
// "Review before sending" itself, so it follows the setting as it is at that moment).
export const plainRelease = translation => (translation && !translation.translate ? 'spoken-send' : 'default');

const distance = (point, rect) => Math.hypot(Math.max(rect.left - point.x, 0, point.x - rect.right), Math.max(rect.top - point.y, 0, point.y - rect.bottom));

// Where the pointer of the held mic is: a bubble's id (under the pointer, else the nearest within NEAR_PX), 'mic' (on the mic, or near it and near no bubble),
// or 'far'. Off both, the nearer of the two wins. `bubbles`: [{ id, left, top, right, bottom }] as drawn, [] while none is shown.
export const BUBBLE = Object.freeze({ NEAR_PX: 12, GAP: 6, EDGE: 4 });
export function voicePoint(point, mic, bubbles = []) {
  const under = bubbles.find(rect => distance(point, rect) === 0);
  if (under) return under.id;
  if (distance(point, mic) === 0) return 'mic';
  let best = null;
  for (const rect of bubbles) {
    const away = distance(point, rect);
    if (away <= BUBBLE.NEAR_PX && (!best || away < best.away)) best = { id: rect.id, away };
  }
  if (best && best.away < distance(point, mic)) return best.id; // as near as the mic: the mic's plain release
  return micFar(point, mic) ? 'far' : 'mic';
}

// Where the group goes, in page coordinates: its right edge on the mic's, above `top` (the top of the line: the draft is not covered), below the mic when the
// terminal area has no room above, and always inside the area.
export function bubblePlace({ mic, top = mic.top, area, width, height }) {
  const inside = (value, low, high) => Math.max(low, Math.min(high, value));
  const above = Math.min(top, mic.top) - BUBBLE.GAP - height;
  const y = above >= area.top + BUBBLE.EDGE ? above : mic.bottom + BUBBLE.GAP;
  return {
    left: inside(mic.right - width, area.left + BUBBLE.EDGE, area.right - BUBBLE.EDGE - width),
    top: inside(y, area.top + BUBBLE.EDGE, area.bottom - BUBBLE.EDGE - height),
  };
}

// An open line that Claude's question folded comes back when the question is over (Terminal.jsx). `folded`: what was remembered when the question folded it
// ({ session }), null when the line was not open then; `touched`: the person opened (or folded) it meanwhile, their choice wins; `session`: the one shown now;
// `on`: the block mode; `question`: a new question came; `focusInside`: the focus is in the terminal area, the bar or nowhere (else it stays where it is).
// -> { open, focus }.
export const QUESTION_SETTLE_MS = 150; // a second question that follows at once keeps the line folded
export function reopenAfterQuestion({ folded = null, touched = false, session, on, question, focusInside = false } = {}) {
  const open = Boolean(folded && !touched && !question && on && folded.session === session);
  return { open, focus: open && Boolean(focusInside) };
}

// "0:07", the time a recording runs.
export function clockText(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
