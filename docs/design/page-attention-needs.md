# The page: the Needs you sheet

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## The Needs you sheet

The list of what waits for the person, from any session on a computer (migration step 7 of [apps-built-steps-6-11.md](apps-built-steps-6-11.md), "Built in step 7"). Code: `NeedsSheet.jsx`, `NeedsList.jsx`, `needs-model.mjs`, `needs-sheet-state.mjs`, `attention-actions.jsx`.

- **Open.** Wide layout: a click on the red count of the rail's Attention item, and Cmd or Ctrl+Shift+Y. A phone has no gesture and no button for the sheet since its bottom bar was removed (2026-12-24; before, a swipe up on the bar): the same rows are the first group, "Needs you", of the T-Attention page, one tap on Attention in the drawer's rail, and the menu button shows a dot (or the waiting sessions' number) while something waits. The shortcut still opens the bottom sheet there with a hardware keyboard.
- **Shape.** Phone: the shared `BottomSheet` with two stops (half and full; "Two stops" in [page-dialogs.md](page-dialogs.md)); Back, Escape and a drag down close it. Wide: a 400px right Drawer. Header: "Needs you" with the badge count (`needsTotal`: items plus browser requests) and "N working" which opens T-Attention. Footer: New task.
- **Rows.** Browser request cards first, then questions (`waiting_user`), reviews, and reminders that are due; a tree is flattened and each task shows once. A row has the title (opens the task in T-Attention), the caption, the detail, and buttons: Handled and Open session for a question; Confirm and Send back (T-Attention's Reject) for a review; Mark as done and Later for a reminder. The buttons are the text buttons of the page's rows; in touch input mode (44px high) they stand at the right end of the caption line, under the detail, and wrap below the caption when the line is too narrow. They are `useRowActions` of `attention-actions.jsx`, the same code as the T-Attention page, so the requests (`PATCH /api/attention/:id`), the optimistic update, the notices, the reason dialog and Undo are identical. Empty state: "Nothing needs you".
- **No tip.** The one-time tip about the bar's swipe went with the bar; its key `h5-needs-tip` stays declared for values older pages wrote.
- **Motion.** Only `transform` and `opacity` through `sheet-drag.mjs` and the sheet's glide ("Motion" in [page-motion.md](page-motion.md)); with reduced motion the sheet is in place at once and a drag still follows the finger.
- **Tests.** `test/needs-sheet-model.test.js`, `scripts/test-h5-needs-sheet-browser.cjs`.
