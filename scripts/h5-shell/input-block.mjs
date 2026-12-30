// The input row over the prompt ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md): in a terminal session, on a phone and on a
// computer, the page's own draft input is ONE terminal row. It lies exactly on the input line of the program in the terminal (Claude's prompt, a shell's
// prompt) and follows it. The button on the program's mark says whose input the row is and folds it. Pure: no React, no DOM, no storage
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

// Which row a session gets: 'prompt' (a terminal, Claude's or a plain shell: over the program's input line), 'chat' (a Claude chat: a chat's input box at the
// bottom of the page), or null (no session shown, or the device switch off: the classic bottom bar or composer). The same on a phone and on a computer, at any width.
export function inputRowKind({ shown = false, chat = false, enabled = true } = {}) {
  if (!shown || enabled === false) return null;
  return chat ? 'chat' : 'prompt';
}

// What `#h5-bottom` draws (`data-block`). Over the prompt: 'open' (our row), 'collapsed' (folded: only the button on the program's mark), or 'none' while there
// is no prompt row to lie on (Claude asks a question, the live screen shows something else in the prompt's place (`away`: in a shell, a running command or a
// full-screen program too), or no prompt row was ever seen in this session). In a chat the row is always there.
export function rowMode({ kind = null, open = true, placed = false, question = false, away = false } = {}) {
  if (!kind) return null;
  if (kind === 'chat') return kind;
  if (question || away || !placed) return 'none';
  return open ? 'open' : 'collapsed';
}

// Does the row lie inside the terminal area, over the terminal? In a chat it is part of the page under that area.
export const rowOverTerminal = mode => Boolean(mode) && mode !== 'chat';

// Whose input the button on the program's mark hands over: 'ours' (the page's row) or 'terminal' (the program's own input).
export function rowOwner({ mode = null } = {}) {
  if (mode === 'open') return 'ours';
  if (mode === 'collapsed') return 'terminal';
  return null;
}

// Does a touch screen without the row still give the terminal's own keyboard (a tap on the terminal) and the small group of keys? `away`: no input line on the
// screen; `had`: this terminal showed one before. A Claude session that is starting shows neither; any other terminal may never show a prompt we know (or
// start inside a program), and must still be typed in.
export const keysWhenAway = ({ away = false, had = false, agent = null } = {}) => Boolean(away && (had || agent !== 'claude'));
// Open or folded is kept per kind of terminal: Claude's sessions have one state, every other terminal another (`foldKind`). Until the person folds or opens,
// the row starts as `startsOpen` says: Claude's open; the others' open on a touch screen and folded with a pointer, where a shell keeps its completion,
// history and control keys (`pointer`: of the moment).
export const foldKind = agent => (agent === 'claude' ? 'claude' : 'other');
export const startsOpen = ({ agent = null, pointer = false } = {}) => foldKind(agent) === 'claude' || !pointer;
// Does the row's field take the focus when the row comes (`pointer`: a mouse; `how`: how this opening was asked for, { focus }, or null when nothing asked;
// `inBar`: the focus is in the terminal, the row or nowhere)?
export const rowTakesFocus = ({ pointer = false, how = null, inBar = false } = {}) => Boolean(how ? how.focus : pointer && inBar);
// How long a tap on a shell's screen waits before it shows or hides the terminal's keyboard, so that a double tap copies instead.
export const AWAY_TAP_MS = 400; // h5.js MULTI_TAP_MS
// In a terminal that is not Claude's the small group of keys comes only when the input line has been away this long without a break, so that a short command
// does not make it flash.
export const ASK_DELAY_MS = 1000;

// A tap on the button on the program's mark (`touch`: touch input mode; `keyboard`: which keyboard is up there, 'system', 'terminal' or null; `focused`: the field has the focus).
// -> { open, focus, keyboard }: the row's next open state, where the focus goes ('field', 'terminal' or null: it stays) and, on a touch screen, the keyboard
// that is up afterwards. A keyboard that is up is swapped for the other side's; none comes by itself. With a mouse the focus always follows.
export function promptTap({ mode, touch = false, keyboard = null, focused = false } = {}) {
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
// Claude Code's footer grows and shrinks (it lists the running background agents under the prompt row), so the prompt row moves. The line follows it: h5.js asks the
// recogniser of public/js/terminal-input-line.js where the program's input line is after each redraw of the shown terminal ("Finding the program's input line" in
// docs/design/page-terminal-and-bottom-bar.md), and `followWanted` turns that into the row's bottom edge.

// The distance the row is placed at, or null while there is nowhere to put it (no prompt row was ever known). `row`: how many rows of the screen are under the
// prompt row, null while it is not known; `cell`: the row height; `gap`: from the area's bottom up to the drawn screen's bottom edge; `last`: where it was
// last, kept while the row is not known (scrolled back into the history). `drawn`: from the area's bottom up to the bottom edge of the prompt row as the
// terminal drew it, when it could be measured: it is used as it is, the rows times the cell height only stand in for it.
export function followWanted({ row = null, cell = 0, gap = 0, drawn = null, last = null } = {}) {
  if (Number.isInteger(row) && row >= 0 && Number.isFinite(drawn)) return drawn;
  if (Number.isInteger(row) && row >= 0 && cell > 0 && Number.isFinite(gap)) return gap + row * cell;
  return Number.isFinite(last) ? last : null;
}

// The tap area of an input line on a touch screen: nothing is drawn, a tap inside it is a tap on the line. At least `TAP_BAND` high, centred on the line
// (`top`, `bottom`: page px). `limit`: where something else's tap area begins below the line (a chat's footer words): the band ends there and grows upward.
export const TAP_BAND = 44;
export function tapBand({ top, bottom, limit = null } = {}) {
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || !(bottom > top)) return null;
  const height = Math.max(TAP_BAND, bottom - top);
  const low = Math.min((top + bottom + height) / 2, Number.isFinite(limit) ? limit : Infinity);
  return { top: low - height, bottom: low };
}

// A tap on the terminal's own input (a folded row on a touch screen): is `y` (page px) on Claude's prompt? `bottom`: the page y of the drawn screen's bottom
// edge; `row`, `cell` and `lines` (the input's rows) as above. A finger is wider than a terminal row, so one row above and one below count too (`slack` rows),
// and never less than the tap band.
export function onPromptRow(y, { bottom, row = null, cell = 0, lines = 1, slack = 1 } = {}) {
  if (!Number.isInteger(row) || !(cell > 0) || !Number.isFinite(bottom) || !Number.isFinite(y)) return false;
  const middle = bottom - (row + lines / 2) * cell;
  const half = Math.max(TAP_BAND / 2, (lines / 2 + slack) * cell);
  return y >= middle - half && y < middle + half;
}

// Where the browser request card of the session shown sits (Terminal.jsx `SessionRequest`): `bottom`, the distance in px from the bottom of the terminal area to the
// card's bottom edge. By default 8px. While the input row is open (`box`: { bottom, top } of its vertical range, from the area's bottom) the card never covers the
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

// The choice bubbles of a held microphone (voice-bubbles.mjs) follow the Translation settings.
// What the bubbles need of GET /api/translate/config: is a translator there (this engine's, or a linked engine's: `shared_from`), and does Translate only fill
// the box ("Review before sending"). null while the answer is not known (still asked, or the read failed): then there are no bubbles.
export function voiceTranslation(config) {
  if (!config || typeof config !== 'object') return null;
  const translate = Boolean(config.shared_from) || Boolean(config.enabled && config.hasApiKey);
  const release = { send_translated: 'translate-send', box_translated: 'translate-box', box_spoken: 'spoken-box' }[config.voice_release] || 'spoken-send';
  return { translate, review: config.review_before_send === true, release: translate ? release : release.replace('translate-', 'spoken-') };
}

// ── Claude's prompt is gone from the screen ──
// Claude Code puts other screens in the prompt's place (background tasks, a picker such as /model or /resume, the transcript, help): the row is not drawn then.
// It redraws its footer often, so one frame without a prompt row means nothing: the row goes only after the prompt was absent for `PROMPT_SETTLE_MS`, and comes
// back at once. `see(gone)`, what h5.js read on the screen: true, no prompt row on the live screen; false, there is one; null, not read (scrolled back into the
// history, where the terminal still has its prompt, or it cannot be told): no news. `onChange(away)` hears the settled answer.
export const PROMPT_SETTLE_MS = 200;
export function createAwayGate({ onChange, ms = PROMPT_SETTLE_MS, timers = globalThis }) {
  let timer = null;
  let away = false;
  const stop = () => { if (timer !== null) timers.clearTimeout(timer); timer = null; };
  const set = next => { if (away !== next) { away = next; onChange(next); } };
  const reset = () => { stop(); set(false); };
  return {
    reset, // another session is shown, or the row no longer lies over a prompt
    see(gone) {
      if (gone === false) reset();
      else if (gone === true && !away && timer === null) timer = timers.setTimeout(() => { timer = null; set(true); }, ms);
    },
  };
}

// An open row that Claude's question (or a screen in the prompt's place) hid comes back when the question is over (Terminal.jsx). `folded`: what was remembered when the question hid it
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
