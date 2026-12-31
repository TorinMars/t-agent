# The page: session switcher

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The page: the session switcher of the single view (the switch button `#h5-cycle`, on a phone the Recent row): recent sessions (the shared page state), the Recent sessions sheet (a list that rises from the bottom, shared rows; pointer and Cmd/Ctrl+J), keys, closing, Remove from Recent (the x of a row), and the Recent row of a phone (round tiles; tap switches, hold speaks to a session).

The switch button (`#h5-cycle`, the `cycleSessions` icon) of the single view opens the Recent sessions sheet: the recently shown sessions as a list in a
sheet that rises from the bottom (2026-12-01, mockup `RecentSheet.dc.html`; the owner: "After the recent sessions button is clicked, the recent sessions
panel should pop up from the bottom; no need to make it in the form of stacked task cards, a list style is fine"). It replaced the stack of cards of
a phone (`SwitcherPhone.dc.html`) and the row of cards of a wide area (`SwitcherWideB.dc.html`), with their preview lines, sideways swipe, swipe up to
remove and the card that grew into the page.

## Session switcher

**What opens it:** with a pointer the switch button of the tools row (`#h5-cycle`, a terminal) and "Recent sessions" in a chat's right click menu; and **Cmd/Ctrl+J**. In touch input mode (phones and tablets) there is no button for it: a **swipe up on the "Recent row"** (below) opens it (the owner's request, 2026-12-30), and so does Cmd/Ctrl+J of a hardware keyboard. The other openers of touch input mode stay gone (the owner's decision of 2026-12-28: the swipe up from the composer and the other bottom rows, and the header's title).

- **Recent sessions** (`scripts/h5-shell/recent-sessions.mjs`, pure; h5.js "Recent sessions", through `ui.recent` from `entry.jsx`): the terminal sessions
  this page showed, most recently shown first, at most 30 (`RECENT_MAX`; 12 before 2026-12-23, "How many" in [shared-page-state.md](shared-page-state.md)). An entry is `{ sourceKey, taskId, terminalId, title, agent, backend?, lastUsed? }`: the device,
  the task and the terminal, plus the session's name and agent kind as they were when last shown (a task that is not selected has no terminal list in
  the page), and when it was last used (ms, 2026-11-19), and optionally where it was looked at (`client`, `device`; "Where a session was looked at" in [continue-and-drafts.md](continue-and-drafts.md)): `noteRecent(..., { now, leave })` stamps an entry when it is shown, and the entry it replaces at
  the top when this page had shown that one itself (h5.js `recentShownHere`), so a list from an earlier visit keeps its times; older stored lists have no
  time and stay readable. A rename or a delete from a session menu updates the entry (`editRecent`, h5.js `changeRecent`). The task list's Recent tab
  draws the same list as rows ("Recent tab" in [page-task-list.md](page-task-list.md)). `noteShown` notes it whenever the shown terminal changes by any path (it runs in `renderSessionName`, where `state.shownTarget` is set: the
  task list, the header, T-Attention, the switcher, a deep link, the page load). Other engines' sessions (K01) are entries of their own, keyed by
  device, task and terminal. The list is the same on every device and engine: it is kept in the shared page state, by engine instance id, task and
  terminal, and each page maps it to its own source keys ("Recent sessions" in [shared-page-state.md](shared-page-state.md); the old per-browser
  `h5-recent-sessions` is imported once and removed). `state.recent` is the list without the sessions that are gone: the task is not in
  `state.taskList`, or the terminals of its task are known (the selected task, an expanded one) and it is not among them. Only sessions gone for sure
  become tombstones (see there); an offline device keeps its sessions.
- **Opening** (`ui.actions.pressSwitcher`): the first press opens it (`openSwitcher`: the focused input is blurred and the terminal's own keyboard closed
  first; `state.switcher` is `{ seq, press }`, nothing else is handed over); a press while it is open counts in `state.switcher.press` and, so that two quick
  presses go to the previous session and two more come back in every input mode, switches to: with a pointer the selected row; in touch input mode the
  previous session while the keys have not moved the selection (which then sits on the current row), else the selected row (`pressTarget`; the owner's
  decision, 2026-12-25). The button has no count and no badge; it is `aria-haspopup="dialog"`
  with `aria-expanded` (the selected look of the row's tools) while open. **Cmd+J** opens it too (below). In touch input mode
  the other press is Cmd/Ctrl+J of a hardware keyboard.
- **Place**: computer (input mode `pointer`): the button is in the bottom row between Docs and "More tools" (40px), also in the narrow row; the sheet's
  area is the terminal area, between the header and the bottom row. Touch: no button; the area is the whole page down to the bottom edge of `#h5-bottom`, over the key and tools rows of a
  terminal as over a chat's composer. Measured from the page (`#h5-app`,
  `#h5-terminal`, `#h5-bottom`) and kept current (ResizeObserver, resize). A fixed element at z-index 1100, a portal under `<body>`
  (under MUI's modals; above the chat at 108). It is deliberately not a MUI Drawer or Modal: those put a full-screen backdrop and a focus trap over the
  whole page, which would cover the pressed button and stop its second press. It uses MUI's `Paper`, `Slide` and `Fade` instead.
- **The sheet** (`Switcher.jsx`, a lazy chunk `screen-switcher.jsx` preloaded from `#h5-cycle` by `lazy-screens.jsx`; App.jsx draws it from the `switcher`
  key only, and the open sheet reads the rest itself, so a closed one draws nothing on an activity push). `Paper` at elevation 8 with 8px top corners
  (`.h5-switcher-sheet`), anchored to the bottom of the area. Phone (touch, area under 600px): the full width. Computer: 560px wide, centred on the
  area (the whole area when that is narrower). At most 60% of the screen's height and as tall as its rows, then the list scrolls (`.h5-switcher-list`,
  the header stays). Inside, top to bottom: a 32 x 4px drag handle, the title "Recent sessions" (h6) with the text button "Clear list" at the right (the
  Recent tab's action, `ui.actions.clearRecent`, with its Undo; hidden when only the current session is left), the row "Next session that needs you"
  when a session waits, the list, and on a computer (input mode `pointer`) a line at the bottom: "↑ ↓ to move · Enter to open · Delete removes from the
  list · Esc to close". Behind it the scrim (`.h5-switcher-scrim`) is the drawer's 32% black over the area. In touch input mode with a Recent row the
  sheet comes out of that row and goes back into it ("The sheet and the Recent row" below); without a row, and with a pointer, it rises with MUI's standard sheet
  motion (`Slide` up, 225ms); with `prefers-reduced-motion` it only fades in (no transform). Without a row closing is at once.
  **The sheet rises without a jump.** While it rises the sheet is still below its place (the `Slide` transform), and a box with `overflow: hidden` can
  still be scrolled. The selected row used to be brought into view with `scrollIntoView`, which scrolls every box around the row: the box that holds the
  sheet (`#h5-switcher`) was scrolled to reach the row below it, so the sheet rose past its place (on a phone it appeared in the upper half of the screen
  and moved up) and jumped back when the motion ended and the scroll position was taken away (the owner's screen recording, 2026-12-02). Now only the list
  scrolls (`showRow` in `Switcher.jsx`: the row's and the list's boxes compared, so the sheet's own motion does not count), and the holding box is
  `overflow: clip` where the browser has it (no scroll position at all), `hidden` otherwise. The phone part of `scripts/test-h5-switcher-browser.cjs`
  watches the rise frame by frame: the holding box is never scrolled, the sheet starts below its place, only moves up and never passes it.
- **Rows** (`RecentRow.jsx`, shared with the Recent tab: `RecentList.jsx` draws the same `RecentRow`): one line with the kind tile and its state border ("The state of a session" in [page-task-list.md](page-task-list.md)), the task mark
  ("Task mark" in "Recent tab" of [page-task-list.md](page-task-list.md)), the name, the device tag of a linked engine (a row without one is on this page's engine; the owner's decision, 2026-12-23), the backend tag and when (the tab's short text, "now", "1m", with the long one as the tooltip); the state word is read out only. The rows are `recentRows`
  (recent-rows.mjs) of the opened list in the Recent tab's order and rules (`columnStatus`), so the state follows the activity feed with no polling. The
  current session is first and has no remove button. A row ends with the icon button "Remove from Recent" (`.h5-recent-remove`, the Ant Design `close`
  icon, `aria-label` and `title`; 32px with a pointer, 44px on touch; not a Tab stop) in place of the tab's "..." menu. When the sheet opens one row is
  selected: highlighted (`data-selected`) and holding the focus; it moves with the keys (`openingIndex`). With a pointer it is the previous session (the
  one a second press opens; `startIndex`). In touch input mode, however the sheet was opened, it is the current session's row, the first one (the owner's
  decision, 2026-12-25); when the shown session has no row in the list it is what `startIndex` gives (the top row).
  Rows are 32px with a pointer, 44px on touch (`ONE_LINE_ROW`). The first row "Next session that needs you · <name>" (`#h5-switcher-next`, `NextWaiting` of
  RecentRow.jsx, the same as `#h5-recent-next`) opens the session that has waited longest (`waiting.mjs` `nextWaitingRow`); it is not part of the
  keyboard selection.
- **Choosing**: a tap or click on a row or Enter on the selected row opens that session (`ui.actions.openRow`, the
  task list's path; other engines too) and closes the sheet; the current session's row only closes it, so in touch input mode Enter right after opening only
  closes. Another press of an opener is as in "Opening": in touch input mode it still goes to the previous session (the owner's decision, 2026-12-25). The focus leaves the sheet first ("Where the focus goes" below), so on a
  computer the terminal takes it as after any switch.
- **Closing without switching**: a tap or click on the scrim, Escape, the back button (`entry.jsx` names it as a back layer of back.mjs), or on a touch
  screen a swipe down on the handle and title (or anywhere on the sheet when the list does not scroll): more than 80px, or a quick flick; a shorter swipe
  springs back (on the Recent row the swipe ends in the row, "The sheet and the Recent row"). A change of the shown session by another path closes it too. While it is open
  h5.js sends no typed key to the terminal (`modalOpen`).
- **Where the focus goes** when the sheet closes, by any way: with a pointer to the Recent button (else a computer's field). In touch input mode it depends on
  how it was closed (`leaveFocus` in `Switcher.jsx`): by a key of a hardware keyboard (Escape, Enter, Space, another Cmd/Ctrl+J) to the header's title, with
  its outline; by a finger or Back (swipe down, scrim, a row, after removing rows) nowhere: the focus only leaves the sheet, so no outline stays on the title
  and no phone keyboard opens (the owner's report, 2026-12-31).
- **Keys** (a computer; the sheet holds the focus, one Tab stop): Up / Down move the selection and wrap (`moveSelection`), Home / End jump, Enter opens
  the selected row, Delete or Backspace removes it (not the current session; `selectionAfterRemove` hands the selection to the row that took its place),
  Escape closes.
- **Shortcut** (2026-12-01, B3 of the interaction pass, h5.js next to Cmd/Ctrl+K, which opens the search and command bar): **Cmd+J** on Apple systems, **Ctrl+J** elsewhere opens the
  sheet of the single view, with a hardware keyboard or a pointer (`deskKeys`). Pressed again it closes the sheet with a pointer; in touch input mode (a
  tablet or phone with a keyboard) it is another press and goes to the previous session (2026-12-25; Escape closes). Ctrl+J is the terminal's line feed, so the rule of Cmd/Ctrl+K applies:
  on other systems Ctrl+J works only while the focus is outside the terminal (`.xterm`), and **Ctrl+Shift+J** works anywhere (it is also DevTools' key
  in some browsers; the page prevents it when it gets the key). On a Mac Ctrl+J is never taken. It does nothing with a dialog, drawer or the copy view open
  (the sheet itself is not one: the key closes it), or in the mind map view.
- **Remove from Recent** (2026-11-20, mockup `RecentRemove.dc.html`): only the list changes (h5.js `removeRecent`, the snackbar's Undo puts the row back in
  its place; "Remove from Recent and Clear list" in [shared-page-state.md](shared-page-state.md)). The rows are the ones of the opening still in
  `state.recent`, so Undo or a change on another device shows at once. The x of a row, Delete / Backspace on the selected row, and "Clear list" do it.
- **Screen readers**: a modal dialog (`role="dialog"`, `aria-modal`, "Recent sessions"); each row a button named by its content (kind, name, task, device, when, state).
- Tests: `test/recent-sessions.test.js` (order, duplicates, the limit, gone sessions, other engines, the stored form, the rows, the opening row and the press per input mode, the selection with wrap, the removal rule, the "next session that needs you" row), `scripts/test-h5-switcher-browser.cjs` (phone 390x844: place
  on the bottom edge, 8px corners, scrim, handle, rows and their order, no remove on the current row, 44px targets, the current row selected and focused, the waiting row, a
  second press, Enter and Delete on the current row, Cmd/Ctrl+J, a tap on a row, Back, scrim, swipe down and a short swipe, Escape, remove with Undo, Clear list with Undo, a short screen: 60% and scroll;
  reduced motion; computer 1440x900: 560px centred, above the bottom row, the key line, Up / Down with wrap, Home / End, Delete and Backspace, Enter, the x,
  Cmd/Ctrl+J and its guards, 1920x1080, the narrow row).

## Recent row

The owner's decision of 2026-12-28 (the approved prototype `pr-5zs3j4ys2b`; flat rounded-rectangle tiles by the owner's request of 2026-12-31, which replace that prototype's round ones): on a phone and a tablet (touch input mode), terminal and chat alike, the recent sessions are the **last row of the session page**, one small flat tile each. It takes the place of the sheet for switching there: the swipe up from the bottom rows and from the composer, its one-time tip, the "Recent sessions" button of the handle's fan and the opening from the header's title are gone (the title opens the navigation drawer, whose Recent tab has the full list with names and "Remove from Recent"). The sheet with the names is a swipe up on this row away ("Swipe up" below; 2026-12-30, which replaces the 2026-12-28 line that the swipe up is gone, for this row only). With a pointer nothing changed.

- **Place** (`RecentStrip.jsx`, a lazy chunk; App.jsx draws it as the last child of `.h5-app` while `rowShown` in `recent-row.mjs` says so: touch input mode and two recent sessions or more): under a chat's input box and status rows, under a terminal's bottom area, the whole width, a 1px divider above, the bottom safe-area inset and 8px of free room below it (`theme.recentRow.below`; the owner's request, 2026-12-28, prototype `pr-dme1lm7ua2`; none while a keyboard is up or another bar stands under the row; where a phone shows no Recent row, the lowest row of the page keeps the same 8px above the inset). While a keyboard is up it stays, directly above the keyboard: the system's by the page's height, the page's terminal keyboard by `html[data-osk]` and `--h5-osk-h` (Terminal.jsx `useOskBelowRow`). The notebook view covers the page, so it has no row.
- **One size for the program:** while the row's chunk loads, its room, the free room under it included, is kept (`#h5-recent-space`, lazy-screens.jsx), so the terminal that the row comes up with is asked for the smaller size at once, not for the full box first.
- **Sizes** (`theme.recentRow`): 44px row; tiles 28px high with 4px corners (the shape of the task list's kind tile and of T-Attention's assignee tiles), as wide as their text with 6px inside and 34px at least, no fill, a 1px border; 6px between them, a tap area 44px high and the tile and the gap wide (40px at least), side by side; 12px at the ends. It scrolls sideways.
- **Text** (`tileLabels`): the first two characters of the session's name, by grapheme (letters, digits, emoji; spaces, punctuation and symbols skipped), 12px / 500. Sessions of the row with the same name read the first two of their task's name; tiles that still read the same take the first and the last character of the name; then the first character and a number, which a session keeps while the page is open (the order changes no tile's text; page memory only).
- **State** is the tile's border, 1px, in the product's vocabulary (`theme.sessionState`, `TileState`), never a dot: the divider colour without a state, a green line when open (at 40% opacity, `theme.recentRow.openFade`, on every tile but the current one, so that running and waiting stand out; the owner's decision, 2026-12-31, prototype `pr-r6odi24xt6`; only this row, the other places keep the full green), the travelling green arc when running, the breathing orange border when it waits for the person. The **current** session has the faint hover overlay, the primary text colour and a 2px primary bar under its tile, and the row scrolls so that it is in view.
- **Order** (the owner's decision, 2026-12-28): live, always that of the shared Recent list: the shown session first, then the others, most recently used first. It changes at once when the person switches (a tile, the drawer, a link, Back) and when another device changes the list.
- **Never under a finger:** while a finger is on the row, while the row scrolls (its fling included) and while a hold records or its box is shown, the tiles keep the order they had; the new one is applied once, 150ms after the end. A tap takes the tile the finger came down on, by its key, so a change or a slide cannot send it (or the spoken words) to another session.
- **Motion** (`row-motion.mjs`, `useRowMotion`; FLIP on the horizontal axis, `transform` and `opacity` only, on the compositor): the tiles slide to their places in one movement of 280ms (`DURATION.tileMove`, MD2's standard curve); the one that becomes current passes over the others to the left end (above them, on an opaque tile) with its bar; a new one fades in, one that is gone fades out and the rest close up; a change during a slide goes on from where the tiles are seen. A scrolled row goes back to its start as part of the same movement when the person switches; another device's change keeps the scroll. No motion on the first drawing, on a hidden page, or in the 3 seconds after the page opened or came back from the background while the person has not touched it; with reduced motion the tiles are in place at once with a short fade.
- **Tap**: shows that session (`ui.actions.openRow`, other engines too) and gives its input the focus inside the tap, with the keyboard that session has when its input is tapped; on the current tile only the focus and the keyboard.
- **Hold** (400ms; a move of 8px before that is a scroll, never a recording; the drawer's edge swipe leaves the row alone): a box over the row shows the session's name and task, the time and "Release to send · slide away to cancel"; 60px away cancels. On release the words go to that session as they were said (translated first for the two translated choices of "When you release the mic", "Send rules" in `page-terminal-and-bottom-bar.md`) and the page does not switch (`recent-voice.mjs`, `POST /api/session-voice/send`, `routes/session-voice.js` over `services/session-messages.js` with `plain: true`: no origin line, the service's own wait for a busy session up to 240 minutes, linked engines included). A capsule says "Sent to {name}", "{name} is busy: it gets the message when it is free" (followed until it ends), why it was not sent, "Nothing heard", or what an assignee button says when voice input is not set up. A plain shell takes none: "Voice goes to agent sessions only".
- **Swipe up** (the owner's request, 2026-12-30; the pull that follows the finger, 2026-12-31): an upward drag that starts anywhere on the row (a tile, the room between and beside the tiles, the free room under them) **pulls the Recent sessions sheet out of the row** ("The sheet and the Recent row" below). The gesture is decided by its direction once the finger has moved 8px: more sideways than up is the row's scroll, downward is nothing. A pull never switches a session or starts a recording (the move ends the press before the hold; once the 400ms of a hold have passed, moving up is the "slide away" of the recording and opens nothing). The sheet closes by its usual ways, Android Back included. In the Android app the system's home gesture strip under the row stays the system's: a drag has to start on the row, above the inset.
- **The sheet and the Recent row** (the owner's request, 2026-12-31: one surface, not two panels; `RowPull.jsx`, the rules in `recent-row.mjs`): in touch input mode the row is the collapsed state of the sheet. A computer is unchanged, and so is a page without a row.
  - **Start**: the sheet appears exactly where the row is (its top edge at the row's top, over a keyboard too), with a still copy of the row at its top (`aria-hidden`, `inert`, the same tiles, places and sideways scroll), so the first frame looks like the row.
  - **Follow**: it follows the finger 1:1 from where the direction was claimed (what shows is the row's height and the distance dragged, never more than the sheet). The list comes into view from below. Along the way the copy fades out, then the header fades in in its place (half of the way each, `fadeThrough`, so their words never lie over each other), the shadow comes and the scrim goes from 0 to 32%. Dragging back down follows too. Only `transform` and `opacity` change.
  - **Let go** (`releasePull`): it opens after a quick flick up (0.5px/ms, at least 16px) or a drag of at least 96px or a quarter of the way, the smaller (`theme.recentRow.open` / `openShare` / `flick`), with the bottom sheet's short ease (`SPRING_MS`); a flick down or less goes back into the row. Until it has opened nothing else changes (`state.switcher.pull`: no focus move, no keyboard closed, no Back layer); then the input loses the focus and the keyboards close (h5.js `settleSwitcher`).
  - **Closing** is the reverse: a swipe down on the sheet follows the finger and ends in the row; a tap on the scrim, Back, Escape and choosing a session collapse it into the row (200ms), cross-fading to the real row at the end, which has already taken a new order. The rows of the sheet stay as they were meanwhile.
  - **Cmd/Ctrl+J** in touch input mode rises out of the row the same way. **Reduced motion**: the drag still follows the finger; the let-go and the closing have no animation, and a key's opening is a short fade.
  - The sheet's chunk is asked for when a finger comes down on the row; if it is not there when the finger lifts, the opening happens at once and the sheet rises out of the row when it comes.
- **Screen readers**: a group "Recent sessions"; each tile a button named by the session's name, task, device tag, state and, on the current one, "Current".
- **Tests**: `test/recent-row.test.js` (the text's rules and their numbers, the order, when there is a row, the fan, the route), `scripts/test-h5-recent-row-browser.cjs` (390x844 touch in English and Chinese: place, sizes, state borders, tap and focus, the slide and when it waits, reduced motion, hold and send, cancel, shell, scroll, keyboard, the pull up and its flick, the sheet following the finger and going back into the row, no sheet from the composer, the title; 1440x900 with a pointer: unchanged).
