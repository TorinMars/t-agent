// The small state of the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md), shared by the parts of the shell that
// meet over it: the More menu's switch (Header.jsx), the bottom area (Terminal.jsx) and the mouse handle (MouseBall.jsx). One module, so every chunk of the page sees
// the same values. The rules are in input-block.mjs (pure); this file only holds the values and tells who listens.
import { foldKind, startsOpen } from './input-block.mjs';
import { localGet, localSet } from './local-keys.mjs';

const listeners = new Set();
const tell = () => { for (const listener of [...listeners]) listener(); };
export function subscribe(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const OFF_KEY = 'h5-input-block'; // per device (public/js/local-keys.js): 'off' turns the row off, absent is on
// The device switch "Input line over the prompt" (default on; 'off' in browser storage, per device).
let enabled = null;
export function blockEnabled() {
  if (enabled === null) enabled = localGet(OFF_KEY) !== 'off';
  return enabled;
}
export function setBlockEnabled(on) {
  enabled = Boolean(on);
  localSet(OFF_KEY, enabled ? null : 'off');
  tell();
}

// Is the row ours (open) or folded away, so that the terminal's own input shows? A page state, not kept, one per kind of terminal (input-block.mjs
// `foldKind`); unset until the person folds or opens, so `startsOpen` follows the input mode of the moment. `fold`: { agent, pointer } of the session shown.
const chosen = { claude: null, other: null };
export const blockOpen = fold => chosen[foldKind(fold.agent)] ?? startsOpen(fold);
export function setBlockOpen(fold, next) {
  if (blockOpen(fold) === Boolean(next)) return;
  chosen[foldKind(fold.agent)] = Boolean(next);
  tell();
}
// The `fold` of the page's state.
export const foldOf = state => ({ agent: state.terminalAgent, pointer: state.input === 'pointer' });

// Where a chat's footer rows are drawn: the element under the row (Terminal.jsx `BottomArea`), or null while the chat has the classic composer. The chat view
// draws into it from its own root (chat/ChatView.jsx), since it holds what the rows say.
let footer = null;
export const footerSlot = () => footer;
export function setFooterSlot(node) {
  if (footer === node) return;
  footer = node;
  tell();
}

// Where a chat's quick phrases are drawn: the element over the input box (Terminal.jsx `BottomArea`), in the classic composer too, or null outside a
// chat. The chat view draws into it from its own root, as with the footer.
let phrases = null;
export const phraseSlot = () => phrases;
export function setPhraseSlot(node) {
  if (phrases === node) return;
  phrases = node;
  tell();
}

// The mouse handle's touch box { left, top, right, bottom } in page coordinates, or null while it is hidden (MouseBall.jsx publishes it where it places the handle).
// The row reads it to keep clear of it (input-block.mjs). It is not a React state: a drag of the handle moves it every frame.
let handle = null;
const handleListeners = new Set();
export const handleBox = () => handle;
export function setHandleBox(box) {
  const same = (!box && !handle) || (box && handle && box.left === handle.left && box.top === handle.top && box.right === handle.right && box.bottom === handle.bottom);
  if (same) return;
  handle = box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null;
  for (const listener of [...handleListeners]) listener();
}
export function subscribeHandle(listener) {
  handleListeners.add(listener);
  return () => { handleListeners.delete(listener); };
}

// The open row's vertical range { bottom, top } as distances in px from the bottom of the terminal area, or null while the row is not open over the terminal (folded,
// only the button on the mark is there). `useRowPlace` (Terminal.jsx) publishes it wherever it places the row; the browser request card of the session
// (`SessionRequest`) reads it to stay clear of it (`requestPlace` in input-block.mjs).
let range = null;
const rangeListeners = new Set();
export const boxRange = () => range;
export function setBoxRange(next) {
  const same = (!next && !range) || (next && range && next.bottom === range.bottom && next.top === range.top);
  if (same) return;
  range = next ? { bottom: next.bottom, top: next.top } : null;
  for (const listener of [...rangeListeners]) listener();
}
export function subscribeRange(listener) {
  rangeListeners.add(listener);
  return () => { rangeListeners.delete(listener); };
}
