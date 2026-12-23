// The Needs you sheet, as pure decisions (test/needs-sheet-model.test.js): which rows it lists, which buttons each row has, when a swipe on the phone's
// bottom bar may start it, the keyboard shortcut of the wide layout and when its one-time tip is shown. NeedsSheet.jsx and BarGestures.jsx draw and
// touch; "The Needs you sheet" in docs/design/page-attention-needs.md and "Gestures of the phone" in docs/design/apps-and-navigation.md.
import { homeGroups, isDueReminder, isWaiting, keyOf } from './attention-model.mjs';

// The two stops of the phone's sheet (BottomSheet.jsx `stops`): half the screen, and the screen less the top (never under the status bar: 40px or the
// safe-area inset and 8px). The footer is one row of 64px with the quick action.
export const NEEDS_STOPS = Object.freeze({
  id: 'h5-needs-sheet',
  half: '56dvh',
  full: 'calc(100dvh - max(40px, calc(env(safe-area-inset-top) + 8px)))',
  footerHeight: 64,
});
// The wide layout's side sheet, in px (MD2 side sheet: 400px, from the right edge).
export const NEEDS_SIDE_WIDTH = 400;

// The words of the buttons of the sheet. The action is the T-Attention one (Attention.jsx `act`); the sheet's word for it is `NEEDS_LABELS` (the prototype's
// "Send back" is Reject, "Done" is Mark as done on a due reminder).
export const NEEDS_LABELS = Object.freeze({ Confirm: 'Confirm', Reject: 'Send back', Handled: 'Handled', 'Mark as done': 'Done' });

const KIND_RANK = { question: 0, review: 1, reminder: 2 };

// The rows of the sheet, in the order of the page's Needs you section: the tasks that wait for the person (`question`: waiting_user), then the ones in
// `review`, then the reminders that are due (the three kinds `needsCount` counts, each task once; a task whose parent is another status is a row on its
// own here, the sheet lists what needs the person, not the tree). `engines`: the order of the engines (the page's `homeGroups`).
// -> [{ key, item, kind: 'question' | 'review' | 'reminder' }]
export function needsRows(items, { engines = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  const section = homeGroups(list, { engines }).sections.find(entry => entry.key === 'needs_you');
  const rows = [];
  const seen = new Set();
  const add = (item, kind) => { const key = keyOf(item); if (!seen.has(key)) { seen.add(key); rows.push({ key, item, kind }); } };
  const walk = nodes => nodes.forEach(node => {
    if (node.item.status === 'waiting_user') add(node.item, 'question');
    else if (node.item.status === 'review') add(node.item, 'review');
    walk(node.children);
  });
  if (section) walk(section.nodes);
  // A task that needs the person and is drawn elsewhere (it waits for its next time) is still one row here: the rows are the ones `needsCount` counts.
  for (const item of list) if (item && item.id != null && (item.status === 'waiting_user' || item.status === 'review')) add(item, item.status === 'review' ? 'review' : 'question');
  for (const item of list) if (isDueReminder(item)) add(item, 'reminder');
  return rows.map((row, index) => ({ row, index })).sort((a, b) => KIND_RANK[a.row.kind] - KIND_RANK[b.row.kind] || a.index - b.index).map(entry => entry.row);
}

// The number of tasks at work ("2 working"): the line of the header that opens the T-Attention page.
export const workingCount = items => (Array.isArray(items) ? items : []).filter(item => item && item.status === 'working' && !isWaiting(item)).length;

// The buttons of a row, in order: the T-Attention action names (Attention.jsx `act`), then 'Open session' when the row's session is still there.
// A question has Handled (the answer is given in the session: Open session), a review Confirm and Reject, a due reminder Mark as done.
export function rowButtons(row, { session = false } = {}) {
  const actions = row.kind === 'review' ? ['Confirm', 'Reject'] : row.kind === 'reminder' ? ['Mark as done'] : ['Handled'];
  return session ? [...actions, 'Open session'] : actions;
}

// May a touch that lands now start the swipe on the bottom bar? `onBar`: the finger is on the bar itself (its item, not the strip of the system's home gesture
// under it); `modalOpen`: a dialog, a sheet, a menu, the drawer or a page that is a modal is open; `barShown`: the bar is drawn (not while a keyboard is up).
// The terminal and every other part of the page never start it, so a swipe up there scrolls the terminal as before.
export function barSwipeMayStart({ wide = false, narrow = true, barShown = true, onBar = false, modalOpen = false, needsOpen = false } = {}) {
  return Boolean(narrow) && !wide && Boolean(barShown) && Boolean(onBar) && !modalOpen && !needsOpen;
}

// Is a touch inside the bar and above the strip of the system's home gesture? `bar`: the bar's rect, `inset`: its bottom padding (the safe-area inset),
// `point`: the touch.
export function onBarArea(bar, inset, point) {
  if (!bar || !point) return false;
  return point.x >= bar.left && point.x <= bar.right && point.y >= bar.top && point.y <= bar.bottom - Math.max(0, inset || 0);
}

// The keyboard shortcut of the wide layout: Cmd+Shift+Y (Apple) or Ctrl+Shift+Y (others) opens and closes the side sheet ("You").
export function isNeedsShortcut(event, apple) {
  if (!event || event.altKey || !event.shiftKey || event.repeat) return false;
  if (apple ? !(event.metaKey && !event.ctrlKey) : !(event.ctrlKey && !event.metaKey)) return false;
  const key = String(event.key || '').toLowerCase();
  return key === 'y' || (event.code === 'KeyY' && !/^[a-z]$/.test(key)); // another layout: the key in the place of Y
}

// The one-time tip "Swipe up on the bar for what needs you": on a phone (touch input, the narrow layout) once something needs the person and
// the tip was never shown to this person (the shared key `h5-needs-tip`).
export function needsTipDue({ seen = false, count = 0, narrow = false, touch = false } = {}) {
  return !seen && count > 0 && Boolean(narrow) && Boolean(touch);
}
