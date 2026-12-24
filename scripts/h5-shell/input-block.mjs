// The input row over the prompt ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md): in a terminal session, on a phone and on a
// computer, the page's own draft input is ONE terminal row. In a Claude terminal it lies exactly on Claude's prompt row and follows it; in any other terminal it is
// docked as one row under the terminal. The prompt mark at its left says whose input the row is and folds it. Pure: no React, no DOM, no storage
// (test/input-block.test.js). The state around it (the switch, the open row, the mouse handle's box) is in input-block-state.mjs, the drawing in Terminal.jsx and
// InputLine.jsx.
//
// Rectangles are { left, top, right, bottom } in page coordinates (`area`: the terminal area, `handle`: the mouse handle's touch box). The row's place is one
// number, the distance in px from the bottom of the terminal area to its bottom edge.

export const BLOCK = Object.freeze({
  ROW_FALLBACK: 16, // the row height while the terminal's cell is not measured
  HANDLE_INSET: 56, // the open row leaves this on its right where the mouse handle (44px) and 12px are (vertical ranges overlapping)
});

// The row at an empty or one-line draft is exactly one terminal row. `cell` is the terminal's cell height in px, measured at run time (h5.js `publishCell`; 0 or
// not a number while the terminal is hidden or not measured: then ROW_FALLBACK). A draft of several lines adds one row per line upward.
export function boxSize(cell) {
  const measured = typeof cell === 'number' && Number.isFinite(cell) && cell > 0;
  return { height: measured ? cell : BLOCK.ROW_FALLBACK, measured };
}

// Which row a session gets: 'prompt' (a Claude terminal: over Claude's prompt row), 'dock' (any other terminal: one row under it), or null (no terminal shown, a
// chat view, or the device switch off: the classic bottom bar). The same on a phone and on a computer, at any width.
export function inputRowKind({ shown = false, agent = null, chat = false, enabled = true } = {}) {
  if (!shown || chat || enabled === false) return null;
  return agent === 'claude' ? 'prompt' : 'dock';
}

// What `#h5-bottom` draws (`data-block`). Over the prompt: 'open' (our row), 'collapsed' (folded: only the prompt mark, over Claude's own), or 'none' while there
// is no prompt row to lie on (Claude asks a question, or no prompt row was ever seen in this session). Docked, the row is always there.
export function rowMode({ kind = null, open = true, placed = false, question = false } = {}) {
  if (!kind) return null;
  if (kind === 'dock') return 'dock';
  if (question || !placed) return 'none';
  return open ? 'open' : 'collapsed';
}

// Whose input the prompt mark shows: 'ours' (green: the page's row), 'terminal' (red: the program's own input), or 'idle' (dim: a docked row without the focus).
export function rowOwner({ mode = null, focused = false } = {}) {
  if (mode === 'open') return 'ours';
  if (mode === 'collapsed') return 'terminal';
  if (mode === 'dock') return focused ? 'ours' : 'idle';
  return null;
}

// A tap on the prompt mark (`touch`: touch input mode; `keyboard`: which keyboard is up there, 'system', 'terminal' or null; `focused`: the field has the focus).
// -> { open, focus, keyboard }: the row's next open state, where the focus goes ('field', 'terminal' or null: it stays) and, on a touch screen, the keyboard
// that is up afterwards. A keyboard that is up is swapped for the other side's; none comes by itself. With a mouse the focus always follows.
export function promptTap({ mode, touch = false, keyboard = null, focused = false } = {}) {
  if (mode === 'dock') {
    if (focused) return { open: true, focus: 'terminal', keyboard: touch ? 'terminal' : null };
    return { open: true, focus: 'field', keyboard: touch ? 'system' : null };
  }
  if (mode === 'open') {
    const up = touch && (keyboard === 'system' || focused);
    return { open: false, focus: touch ? null : 'terminal', keyboard: touch ? (up ? 'terminal' : keyboard) : null };
  }
  if (mode === 'collapsed') {
    const up = touch && keyboard === 'terminal';
    return { open: true, focus: !touch || up ? 'field' : null, keyboard: touch ? (up ? 'system' : keyboard) : null };
  }
  return { open: true, focus: null, keyboard };
}

const high = area => Math.max(0, area.bottom - area.top);
// `bottom` kept so that the bottom edge is not below the area's bottom and the top of what is shown (`height` tall) is not above its top.
export function clampBottom(bottom, height, area) {
  const most = Math.max(0, high(area) - height);
  return Math.max(0, Math.min(most, Number.isFinite(bottom) ? bottom : 0));
}

// Is the mouse handle on the right edge (its touch box reaches into the 56px on the area's right)?
export const handleOnRight = (area, handle) => Boolean(handle) && handle.right > area.right - BLOCK.HANDLE_INSET;

// How many px two vertical ranges share.
export const overlap = (aTop, aBottom, bTop, bBottom) => Math.max(0, Math.min(aBottom, bBottom) - Math.max(aTop, bTop));

// The open row's right inset: 56px while the handle is on the right and its vertical range overlaps the row's by at least 1px, else 0. `bottom` is the shown distance.
export function rightInset({ area, handle, bottom, height }) {
  if (!handleOnRight(area, handle)) return 0;
  const edge = area.bottom - bottom;
  return overlap(edge - height, edge, handle.top, handle.bottom) >= 1 ? BLOCK.HANDLE_INSET : 0;
}

// ── Following Claude's prompt row ──
// Claude Code's footer grows and shrinks (it lists the running background agents under the prompt row), so the prompt row moves. The line follows it: h5.js reads the
// drawn rows of the shown terminal after each redraw, `findPromptRow` says where the prompt is, and `followWanted` turns that into the row's bottom edge.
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

// The distance the row is placed at, or null while there is nowhere to put it (no prompt row was ever known). `row`: how many rows of the screen are under the
// prompt row, null while it is not known; `cell`: the row height; `gap`: from the area's bottom up to the drawn screen's bottom edge; `last`: where it was
// last, kept while the row is not known (scrolled back into the history).
export function followWanted({ row = null, cell = 0, gap = 0, last = null } = {}) {
  if (Number.isInteger(row) && row >= 0 && cell > 0 && Number.isFinite(gap)) return gap + row * cell;
  return Number.isFinite(last) ? last : null;
}

// A tap on the terminal's own input (a folded row on a touch screen): is `y` (page px) on Claude's prompt row? `bottom`: the page y of the drawn screen's
// bottom edge; `row` and `cell` as above. A finger is wider than a terminal row, so one row above and one below count too (`slack` rows; the tap target is then
// three rows, about 48px).
export function onPromptRow(y, { bottom, row = null, cell = 0, slack = 1 } = {}) {
  if (!Number.isInteger(row) || !(cell > 0) || !Number.isFinite(bottom) || !Number.isFinite(y)) return false;
  const low = bottom - row * cell;
  return y >= low - (1 + slack) * cell && y < low + slack * cell;
}

// Where the browser request card of the session shown sits (Terminal.jsx `SessionRequest`): `bottom`, the distance in px from the bottom of the terminal area to the
// card's bottom edge. By default 8px. While the input box is open (`box`: { bottom, top } of its vertical range, from the area's bottom) the card never covers the
// box and the box never covers the card: under the box when the card fits there (a tall footer under the prompt), else above it, else (a window too short for
// both) as high as the area allows, and then the card is the layer on top (`over`), because a request waits for the person. Folded, only the prompt mark is
// drawn, so only the open row needs room.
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

// An open row that Claude's question hid comes back when the question is over (Terminal.jsx). `folded`: what was remembered when the question hid it
// ({ session }), null when the row was not open then; `touched`: the person folded it meanwhile, their choice wins; `session`: the one shown now;
// `on`: the row lies over the prompt; `question`: a new question came; `focusInside`: the focus is in the terminal area, the bar or nowhere (else it stays where it is).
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
