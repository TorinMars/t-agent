// The small state of the input block ("The input block on the left edge" in docs/design/page-terminal-and-bottom-bar.md), shared by the parts of the shell that
// meet over it: the More menu's switch (Header.jsx), the bottom area (Terminal.jsx) and the mouse handle (MouseBall.jsx). One module, so every chunk of the page sees
// the same values. The rules are in input-block.mjs (pure); this file only holds the values and tells who listens.
import { localGet, localSet } from './local-keys.mjs';

const listeners = new Set();
const tell = () => { for (const listener of [...listeners]) listener(); };
export function subscribe(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const OFF_KEY = 'h5-input-block'; // per device (public/js/local-keys.js): 'off' turns the block off, absent is on
// The device switch "Input block on the left edge" (default on; 'off' in browser storage, per device).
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

const FOLLOW_KEY = 'h5-input-block-follow'; // per device (public/js/local-keys.js): 'off' keeps the hand-placed position, absent follows Claude's prompt row
// Does the line follow Claude's prompt row (input-block.mjs `followWanted`)? The menu item "Follow Claude's prompt row"; a drag of the handle turns it off.
let follow = null;
export function blockFollow() {
  if (follow === null) follow = localGet(FOLLOW_KEY) !== 'off';
  return follow;
}
export function setBlockFollow(on) {
  if (blockFollow() === Boolean(on)) return;
  follow = Boolean(on);
  localSet(FOLLOW_KEY, follow ? null : 'off');
  tell();
}

// Is the box open (expanded)? A page state, not kept: a new page starts collapsed.
let open = false;
export const blockOpen = () => open;
export function setBlockOpen(next) {
  if (open === Boolean(next)) return;
  open = Boolean(next);
  tell();
}

// The mouse handle's touch box { left, top, right, bottom } in page coordinates, or null while it is hidden (MouseBall.jsx publishes it where it places the handle).
// The block and the box read it to keep clear of it (input-block.mjs). It is not a React state: a drag of the handle moves it every frame.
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

// The open box's vertical range { bottom, top } as distances in px from the bottom of the terminal area, or null while the box is not open (a collapsed block is 20px
// wide on the left edge and has its own gutter). `useBlockPlace` (Terminal.jsx) publishes it wherever it places the box; the browser request card of the session
// (`SessionRequest`) reads it to stay clear of the box (`requestBottom` in input-block.mjs).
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
