// The words a pane of the page speaks (pane.mjs): the actions its parent window asks for and the keys and wheel gestures it hands to the parent. The multi-column
// view that was the parent is gone, so nothing creates a pane any more; this file goes with pane mode ("Pane mode" in docs/design/page-shell-and-columns.md).
export const MESSAGE_TYPE = 't-agent-pane';
export const PEEK_LINES = 6;

// The device of a pane's task as the column header showed it (the same engine tag as the task list): a name (this machine may have none: an older server), the
// instance id that gives the tag its colour, and whether it is this machine or offline. Anything unusable is null.
export function readDevice(value) {
  if (!value || typeof value !== 'object') return null;
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, 80) : '';
  const local = value.local === true;
  if (!name && !local) return null;
  const instanceId = typeof value.instanceId === 'string' ? value.instanceId.slice(0, 80) : '';
  return { name, instanceId, local, offline: value.offline === true };
}
// What a pane says about its task's device (from the row of the task list that is selected and tagged), or null without one.
export const deviceOfRow = row => (row && row.device ? readDevice({ name: row.device.local ? row.device.name : row.device.label, instanceId: row.device.instanceId, local: row.device.local, offline: row.device.offline }) : null);

// The sideways part of a wheel event in px, or 0 when it is not a sideways scroll: |deltaX| > |deltaY| (a sideways trackpad swipe or tilt wheel), or
// Shift with a vertical wheel (systems that do not turn it into deltaX themselves). A pinch (ctrlKey) or Cmd+wheel is never sideways.
export function sidewaysDelta({ deltaX = 0, deltaY = 0, deltaMode = 0, shiftKey = false, ctrlKey = false, metaKey = false } = {}, pageWidth = 800) {
  if (ctrlKey || metaKey) return 0;
  const x = Number(deltaX) || 0;
  const y = Number(deltaY) || 0;
  const value = Math.abs(x) > Math.abs(y) ? x : (shiftKey ? x || y : 0);
  if (!value) return 0;
  const unit = deltaMode === 1 ? 40 : deltaMode === 2 ? (Number(pageWidth) || 800) : 1;
  return value * unit;
}
// The column step of a key: Ctrl+Alt+Left = -1, Ctrl+Alt+Right = 1 (Ctrl+Option on a Mac), else 0. Cmd or Shift with them is another key.
export function columnStep({ key, ctrlKey = false, altKey = false, metaKey = false, shiftKey = false } = {}) {
  if (!ctrlKey || !altKey || metaKey || shiftKey) return 0;
  return key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
}
// The move of a key: Ctrl+Alt+Shift+Left = -1, Ctrl+Alt+Shift+Right = 1 (Ctrl+Option+Shift on a Mac): the focused column one place left / right.
export function columnMove({ key, ctrlKey = false, altKey = false, metaKey = false, shiftKey = false } = {}) {
  if (!ctrlKey || !altKey || metaKey || !shiftKey) return 0;
  return key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
}
// Cmd+Shift+Enter (Ctrl+Shift+Enter elsewhere; either is taken): maximize the focused column or restore. Never with Alt, and never inside an IME
// composition. A pane posts it as 'maximize' (pane.mjs).
export const maximizeKey = ({ key, ctrlKey = false, metaKey = false, shiftKey = false, altKey = false, isComposing = false, keyCode = 0 } = {}) => (
  key === 'Enter' && shiftKey && !altKey && (ctrlKey || metaKey) && !isComposing && keyCode !== 229
);

// The actions of a column's header that work inside its pane: 'tasks' (show the task sheet, `toggle`: hide it when it is shown), 'width' (the terminal width:
// `mode` 'fit' or 'wide' with `cols`, or nothing: switch Fit <-> Wide), 'rename' and 'restart' (the session shown, as its row's menu does; restart asks first),
// 'reload' (the pane's page loaded again).
export const PARENT_ACTIONS = new Set(['tasks', 'width', 'rename', 'restart', 'reload']);
// What a pane reads from such a message (pane.mjs): { event, toggle?, mode?, cols? }, or null when it is not one.
export function readAction(data) {
  if (!data || typeof data !== 'object' || data.type !== MESSAGE_TYPE || !PARENT_ACTIONS.has(data.event)) return null;
  const action = { event: data.event };
  if (data.event === 'tasks') action.toggle = data.toggle === true;
  if (data.event === 'width' && (data.mode === 'fit' || data.mode === 'wide')) {
    action.mode = data.mode;
    const cols = Number(data.cols);
    if (Number.isInteger(cols) && cols > 0) action.cols = cols;
  }
  return action;
}
