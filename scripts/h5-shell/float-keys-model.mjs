// The floating window "Keys and tools" over the session page ("The floating window: keys and tools" in docs/design/page-terminal-mouse-ball.md): its sizes, the
// area it may stand in, its place, which keys and tools it holds, and the place of the small group that comes by itself while Claude asks. Pure (no React, no
// DOM; test/float-keys-model.test.js). The window is drawn by FloatKeys.jsx; the keys themselves, their look and their press rules are the key row's (key-pad.jsx).
import { clampCentre } from './mouse-ball-model.mjs';

// Sizes in CSS px. A cell is one key or tool: 44 x 44 in touch input mode (the touch target), 36 x 32 with a pointer (the dense page). Five cells to a row, so the
// window is 230px wide on a phone and leaves a strip of a 320px terminal free.
export const FLOAT = Object.freeze({
  COLS: 5,
  PAD: 4, // around the cells
  LINE: 1, // the hairline around the window and under its top row
  MARGIN: 4, // kept free between the window and the edges of its area
  TOUCH: Object.freeze({ cell: 44, row: 44, head: 44 }),
  DENSE: Object.freeze({ cell: 36, row: 32, head: 32 }),
  HANDLE_ROOM: 48, // the default place leaves this much at the right edge for the mouse handle
  FOOT_ROWS: 3, // rows kept free at the bottom of a terminal when the prompt row is not known: the prompt and two footer rows
  FOOT_MAX: 0.4, // the rows kept free never take more than this part of the area
  CELL_PX: 17, // a terminal row's height when it is not measured yet
  ASK_GAP: 8, // the temporary group stands this far from the right edge and above the kept rows
});
export const sizesFor = touch => (touch ? FLOAT.TOUCH : FLOAT.DENSE);

// The keys of the window's first two rows, by their id in the key row's table (key-pad.jsx `keyId`: the key name, the modifier or the shortcut): the arrows
// stand as on a keyboard (Up over Down), `more` is the button that opens the rest.
export const MAIN_KEYS = Object.freeze(['Escape', 'Tab', 'ArrowUp', 'Backspace', 'more', 'ctrl', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Enter']);
// The keys of the window in a chat, one row: stop Claude, move (in the card that asks, else through the conversation), send or choose (FloatKeys.jsx `chatKey`).
export const CHAT_KEYS = Object.freeze(['Escape', 'ArrowUp', 'ArrowDown', 'Enter']);
// The keys of the temporary group while Claude asks: move in the list, accept, refuse.
export const ASK_KEYS = Object.freeze(['ArrowUp', 'ArrowDown', 'Enter', 'Escape']);
// The keys of the small group by the terminal's agent: Claude's answer keys; in a shell Ctrl+C first, to stop what runs.
export const askKeys = agent => (agent === 'claude' ? ASK_KEYS : Object.freeze(['ctrl-c', ...ASK_KEYS]));
// The ids of the key row's keys that are not in the first two rows, in the key row's order: the "more keys" of the window (whatever the key row has).
export const moreKeys = all => all.filter(id => !MAIN_KEYS.includes(id));

// The tools, in the order of the bottom tools row (Recent sessions is not here: a phone has the Recent row). `needs` names what the page must have (`toolsEnv`); a tool the
// page does not have now is left out, never greyed. `action`: what FloatKeys.jsx runs (the same call the row's button makes).
export const TOOL_ITEMS = Object.freeze([
  { id: 'view', icon: null, label: null, needs: 'view' }, // Switch to chat / Switch to terminal: the label and icon follow the view shown
  { id: 'keyboard', icon: 'terminalKeyboard', label: 'Terminal keyboard', needs: 'terminalKeyboard' },
  { id: 'draft', icon: 'draftKeyboard', label: 'Draft keyboard', needs: 'draft' },
  { id: 'image', icon: 'image', label: 'Upload image or file', needs: 'image' },
  { id: 'slash', icon: 'slash', label: 'Commands', needs: 'slash' },
  { id: 'commands', icon: 'commands', label: 'Saved commands', needs: 'commands' },
  { id: 'voice', icon: 'voice', label: 'Voice input', needs: 'voice' },
  { id: 'docs', icon: 'designDoc', label: 'Docs', needs: 'docs' },
]);
// What the page has now. `state`: the store's { input, chat, viewSwitch }; `has(name)`: `ui.actions[name]` is a function; `page`: { picker, voice } (the file
// input is in the page; the voice button is there, enabled and voice input is on).
export function toolsEnv(state, has, page = {}) {
  const touch = state.input !== 'pointer';
  const chat = Boolean(state.chat);
  return {
    view: Boolean(state.viewSwitch) && has('viewSwitch'),
    terminalKeyboard: touch && !chat, // the page's own keyboard types into a terminal
    draft: touch && !chat, // a chat's composer is its draft box, always shown
    image: Boolean(page.picker),
    slash: chat && has('openChatCommands'), // the commands of the chat's session (a chat with the input row)
    commands: has('openCommands'), // in a chat too: the list puts the command into the composer
    voice: Boolean(page.voice),
    docs: has('openDesign'),
  };
}
export const floatTools = env => TOOL_ITEMS.filter(item => Boolean(env[item.needs]));

const rowsOf = count => Math.ceil(count / FLOAT.COLS);
// The window's box: the top row, the keys (over a terminal two rows, and the more keys under them while `more`, `moreCount` of them; in a chat one row), then
// under a hairline the tools (`tools` of them, five to a row; none: no tools block).
export function windowSize({ touch, chat = false, more = false, moreCount = 0, tools = 0 }) {
  const s = sizesFor(touch);
  const keyRows = chat ? rowsOf(CHAT_KEYS.length) : rowsOf(MAIN_KEYS.length) + (more ? rowsOf(moreCount) : 0);
  const toolsBlock = tools > 0 ? FLOAT.LINE + rowsOf(tools) * s.row + 2 * FLOAT.PAD : 0;
  return { width: FLOAT.COLS * s.cell + 2 * (FLOAT.PAD + FLOAT.LINE), height: s.head + FLOAT.LINE + keyRows * s.row + 2 * FLOAT.PAD + toolsBlock + 2 * FLOAT.LINE };
}

// Where the window may stand: `area` is the visible session area (the terminal box within the visual viewport, so under the header and above the bottom bar or
// the on-screen keyboard), less a margin, and over a terminal less the rows of the prompt and the footer at its bottom (`promptRow`: the rows under Claude's
// prompt row when the page knows it, else FOOT_ROWS; `cell`: a row's height). A chat's composer is outside the area already.
export function freeArea(area, { chat = false, cell = 0, promptRow = null } = {}) {
  const height = area.bottom - area.top;
  const rows = chat ? 0 : (Number.isInteger(promptRow) && promptRow >= 0 ? promptRow + 1 : FLOAT.FOOT_ROWS);
  const foot = Math.min(rows * (cell > 0 ? cell : FLOAT.CELL_PX), height * FLOAT.FOOT_MAX);
  return { left: area.left + FLOAT.MARGIN, top: area.top + FLOAT.MARGIN, right: area.right - FLOAT.MARGIN, bottom: area.bottom - foot - FLOAT.MARGIN };
}

// The input row lies over the prompt inside the area (`row`: its { top, bottom }): the part above it, less one terminal row (the rule), when a window of `height`
// fits there, else the taller of the parts above and below (below: less the footer's rows). In a fresh session the prompt stands high in the terminal.
export function areaBesideRow(area, row, { cell = 0, height = 0 } = {}) {
  const line = cell > 0 ? cell : FLOAT.CELL_PX;
  const above = { ...area, bottom: Math.min(area.bottom, row.top - line) };
  const below = { ...area, top: Math.max(area.top, row.bottom + FLOAT.FOOT_ROWS * line) };
  const tall = part => part.bottom - part.top;
  return tall(above) >= height + 2 * FLOAT.MARGIN || tall(above) >= tall(below) ? above : below;
}

// The stored place ({ x, y }, the window's centre as fractions of the free area, or null: never moved) is read and written by float-keys-state.mjs.
// The centre of the window of `size` at `place` in the free area `free`, kept wholly inside (the handle's clamp). Never moved: at the bottom of the free area
// (right above the prompt), its right edge HANDLE_ROOM from the right so the mouse handle at its default place stays free.
export function windowCentre(place, free, size) {
  const at = place
    ? { x: free.left + place.x * (free.right - free.left), y: free.top + place.y * (free.bottom - free.top) }
    : { x: free.right - FLOAT.HANDLE_ROOM - size.width / 2, y: free.bottom - size.height / 2 };
  return clampCentre(at, free, size.width, size.height);
}
// Where a window let go at `centre` stays: the centre kept inside, and the place to keep.
export function floatPlaceFor(centre, free, size) {
  const kept = clampCentre(centre, free, size.width, size.height);
  const width = free.right - free.left;
  const height = free.bottom - free.top;
  const unit = value => Math.min(1, Math.max(0, value));
  return { centre: kept, place: { x: width > 0 ? unit((kept.x - free.left) / width) : 1, y: height > 0 ? unit((kept.y - free.top) / height) : 1 } };
}
// The height the window's body may take: a window taller than the free area scrolls inside.
export const fitHeight = (free, size) => Math.max(0, Math.min(size.height, free.bottom - free.top));

// The temporary group of `askKeys` while Claude asks or a shell's line is away: one row, at the right of the free area (`askCentre`), left of the
// mouse handle's default place when there is room.
export function askSize(touch, count = ASK_KEYS.length) {
  const s = sizesFor(touch);
  return { width: count * s.cell + 2 * (FLOAT.PAD + FLOAT.LINE), height: s.row + 2 * (FLOAT.PAD + FLOAT.LINE) };
}
// Claude's stands at the bottom, by its question; another terminal's at the top, since a shell's newest output and a program's status line are at the bottom.
export function askCentre(free, size, agent = null) {
  const y = agent === 'claude' ? free.bottom - FLOAT.ASK_GAP - size.height / 2 : free.top + FLOAT.ASK_GAP + size.height / 2;
  return clampCentre({ x: free.right - FLOAT.HANDLE_ROOM - size.width / 2, y }, free, size.width, size.height);
}
