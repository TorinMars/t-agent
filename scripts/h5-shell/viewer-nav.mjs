// The pure parts of stepping through the pictures and diagrams of one document in the full-screen viewer (ImageViewer.jsx, "Previous and next" in
// docs/design/page-files-and-settings.md).

// The items of a document in document order: every picture, and every rendered diagram (a `.mermaid` box that holds an SVG). A picture inside a diagram box is
// not a picture of its own. `root` is the content box (anything with querySelectorAll); `describe(element)` returns the viewer item of one element, or null.
// Returns { items, elements } so the caller finds the index of the element that was opened.
export function collectItems(root, describe) {
  const items = [];
  const elements = [];
  if (!root || !root.querySelectorAll) return { items, elements };
  for (const element of root.querySelectorAll('img, .mermaid')) {
    if (element.matches && element.matches('img') && element.closest && element.closest('.mermaid')) continue;
    const item = describe(element);
    if (!item) continue;
    items.push(item);
    elements.push(element);
  }
  return { items, elements };
}

// The index of `element` among `elements`, or 0 when it is not there (the viewer then shows the first item).
export function indexOfElement(elements, element) {
  const index = elements.indexOf(element);
  return index < 0 ? 0 : index;
}

// The next index after one step (-1 previous, 1 next). It stops at the ends: the same index comes back (no wrap).
export function stepIndex(index, direction, count) {
  if (!(count > 0)) return 0;
  return Math.min(count - 1, Math.max(0, index + (direction < 0 ? -1 : 1)));
}

// The text of the counter in the top bar ("3 / 7"), or '' for a single item (the counter is hidden).
export function counterText(index, count) {
  return count > 1 ? `${index + 1} / ${count}` : '';
}

export const SWIPE_DISTANCE = 56; // px a finger must travel to count as a swipe
export const SWIPE_TIME = 700; // ms: the longest swipe (a slower drag is not one)
const SWIPE_RATIO = 1.5; // the main direction must be this many times longer than the other

// What a one-finger movement of `dx`, `dy` px in `dt` ms does at the fit size: 'next' (a swipe to the left), 'previous' (to the right), 'close' (down), or null.
export function swipeAction(dx, dy, dt) {
  if (dt > SWIPE_TIME) return null;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax >= SWIPE_DISTANCE && ax >= ay * SWIPE_RATIO) return dx < 0 ? 'next' : 'previous';
  if (dy >= SWIPE_DISTANCE * 1.5 && dy >= ax * SWIPE_RATIO) return 'close';
  return null;
}

// A tap on the black area closes the viewer only after `delay` ms without another tap, so a double tap zooms instead. `setTimer` / `clearTimer` are
// injected (a fake clock in the tests). `schedule()` starts the wait, `cancel()` stops it (another tap, a new item, closing by other means).
export function createTapCloser({ delay, onClose, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  const cancel = () => { if (timer !== null) { clearTimer(timer); timer = null; } };
  return {
    schedule() { cancel(); timer = setTimer(() => { timer = null; onClose(); }, delay); },
    cancel,
    pending: () => timer !== null,
  };
}
