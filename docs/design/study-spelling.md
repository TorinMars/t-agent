# Study spelling: the study bubble of the mouse handle

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The handle and its long-press fan are in
> [page-terminal-mouse-ball.md](page-terminal-mouse-ball.md); the Learn deck, its queue, its answers and its settings are in [learn-english.md](learn-english.md)
> and [learn-english-page.md](learn-english-page.md); the haptics are in [key-haptics.md](key-haptics.md).

The owner's idea (2026-12-13): while the agent works, study English on the terminal page. A bubble at a fixed place of the terminal, opened from the mouse handle, shows the Chinese meaning and the
phonetic of a word from the Learn deck, one blank slot for each letter, and the word's own letters as tiles in a random order. Tapping the tiles spells the
word. Five words make a round. The design is the owner's approved prototype `pr-zsavhmjl0m` ("Study English while waiting", version 7).

**Step 1 (built): the study core, opened by hand.** A round of five Learn words spelled with tiles in a bubble at a fixed place of the terminal (a long press moves it, "The place of the bubble"). **Step 2 (built, "Opening the bubble: by hand only" and "The agent comes first" below):** the fan's Study button is the switch of Study mode. The bubble opens **by hand only** (the fan's button, a tap on the handle, a tap on the chip; never by a timer or by the state of the agent: the owner's rule, 2026-12-13), it collapses at once into a chip when the agent asks or finishes, and the handle shows a progress ring (Study mode) or a due badge (Scroll mode).
**Not built:** what the prototype shows and the code lacks is listed in "Not built" at the end.

## The gate for new features

(The three questions of "The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md).) (1) Core or app? Neither: it is a function of the
**Learn app** and of the **handle**, not a new destination, so `lib/apps-registry.mjs` does not change. (2) A pinned place? No: it has no destination. (3) Where
is its setting? In **Learn settings** (the Learn app's own page), as the switch "Study with the handle" in its own card "Study while you wait", under the level and above Practice (it was the end of the Practice card until 2026-12-13, where nobody found it). Data is on the server with a shared scope (the
Learn deck and the learning settings); text is in both languages; it is on the phone and the computer page.

## The entry

- (Step 2: the button is now a switch, "Opening the bubble: by hand only".) The fan's column of the handle's own buttons holds, top to bottom: Hide the handle, Move the handle,
  **Study mode**, Handle settings, Terminal keyboard (`COLUMN_ITEMS` in `fan-items.mjs`). So the column has **5 buttons** on a touch screen and **4** on a computer (no
  Terminal keyboard). Study mode is teal (the "T-Agent's places" hue, the `learn` book icon). It is the handle's own button like Hide (not a page action: `FAN_RUN` has
  none; `MouseBall.jsx` `fanLift` runs it).
- **The button is always in the fan** (the owner's wish, 2026-12-13: one long press, slide to Study, lift; nobody has to hunt for a switch). It does not depend on the value of the
  setting. It is **left out, not greyed** (`fan-items.mjs`, `needs: 'study'`) only when the Learn app itself is off (`state.learnEnabled === false`) or a server has **answered**
  and its learning settings do not have the field `study_with_handle` (an older server). While the settings are **not known yet** (the first long press after a page load, the
  read of the touch still running or failed) the button is shown, optimistically (`session.available()` is true while `state.settings` is null). `fanEnv(ui, doc, { study, studyOn })`
  takes `study` from `session.available()` and `studyOn` from `session.enabled() && mode` (marked on only while the setting and Study mode are both on). A fan that is
  already open keeps its buttons: a late answer without the field takes the button away at the next long press, and a choice before it ends in the error below.
- **The first choice with the setting off turns it on.** `session.choose()` (called by `MouseBall.jsx` `chooseStudy`): with the Learn setting **Study with the handle** on, the
  button is the on/off switch of Study mode as before (`toggleMode`). With the setting **off**, the lift on the button saves it, `PUT /api/learn/settings
  { study_with_handle: true }` (`saveSetting` of `study-store.mjs`: the same save as the Learn settings, announced with `announceLearnSettings` so the session and the fan follow at
  once), then switches Study mode on (`h5-study-mode`) and opens the bubble now, and one feedback capsule says "Study with the handle is on" with the action "Learn
  settings" (no Undo; "Floating notices" in [toast.md](toast.md)). The action runs `ui.actions.openLearn('settings-study')`: the Learn settings with the card "Study while you wait" brought to
  the top (`focus: 'study'` of the settings view; the link name `settings-study` is also accepted by `/h5?learn=`). **Settings not known yet:** `choose()` first waits for the read (the touch's own: `refreshSettings` shares the read that is running, so there is no request beyond it; a failed earlier read is
  repeated once, forced). Then it goes on as below; the field missing (an older server) or the read failed (offline) ends in the error capsule "Could not turn on Study with the handle." and
  nothing opens. A save that fails (offline, an older server, a company
  computer whose home cannot be reached) shows the page's usual error capsule with the server's words ("Could not turn on Study with the handle." when it has none), opens no bubble,
  switches nothing on and shows no capsule saying it is on; the next lift tries again. A second lift while a save runs does nothing.
- The setting is `study_with_handle` (boolean, default false) of the learning settings (`STUDY_SETTINGS` in `services/learn.js`, part of `CHECKED_SETTINGS` and
  of `KEPT_SETTINGS`): kept with the other Learn settings (`system_state` key `learn_v1:<owner>`, scope `personal` in [server-state-keys.md](server-state-keys.md), synced
  between the person's engines by the Learn sync; an older peer sends none and the value is kept). The Learn settings page shows it in the card "Study while you wait" (`#h5-learn-study-card`,
  its overline title `#h5-learn-study-title`, directly under the Level block and above Practice; `SwitchRow` `h5-learn-study-with-handle` and the row of the reading aloud, only
  when the server knows the field; the row "Start after" was removed on 2026-12-13). The global Settings search finds the Learn settings by the words study, spelling, spell, handle, mouse handle, bubble, wait and waiting (`PART_INFO['learn-settings']` in `settings-search.mjs`, with their Chinese words). After a save the Learn page dispatches the window event `h5-learn-settings` (`study-options.mjs`); the handle's session
  listens, so the fan follows at once. The session reads `GET /api/learn/settings` when a finger touches the handle (at most every 30 s; the long press takes
  500 ms, so the answer is there when the fan opens), so a change made on another device shows and a page that never uses the fan reads nothing.

## The words and the answers (the Learn API, nothing new)

- Words: `GET /api/learn/queue?mode=spell&limit=15` (the same queue as the Learn page: the due cards first, then new words up to the day's allowance, the same
  FSRS scheduling). The client keeps the cards that are words of at most 15 characters with a meaning (`eligible` in `study-round-model.mjs`; a longer word
  stays due for the Learn page's own practice) and takes the first five.
- Answers: `POST /api/learn/cards/:id/answer` **one by one, as soon as a word is finished** (not at the end of the round), with `mode: 'spell'`, a grade of
  `again`, `hard` or `good` (no Easy) and `correct`, `answer`; a word that was not right also sends `expected`, `tag` (the first tag of the Learn page's checker,
  `mistakeTag`, `unknown` after "I don't know") and `hinted`. They are real reviews: the card is rescheduled and the answer is in the history and the
  Mistakes list like the Learn page's. A failed request is tried again up to three times (before the next word and at the end); a refusal that repeats
  (a 4xx) shows the error text once.
- The one addition of the server: `next_due_at` in `GET /api/learn/summary` (the soonest due time of a learnt card that is not due yet, ISO 8601 or null), for
  "Nothing due right now".

## How an answer counts

| What happened | Grade | `correct` |
| --- | --- | --- |
| Every tile right, no hint | good (the dot and "First try" show) | true |
| A hint, no wrong tile | hard | true (right with help) |
| Finished after one or two wrong tiles (a hint too) | hard | false, counted as a mistake like Spell's "Almost" |
| The third wrong tile (the answer is shown), or "I don't know" | again | false |

A hint **after** a wrong tile is hard (not again). Undoing a letter (the dashed backspace tile, or a tap on the last filled slot) is no mistake; a letter the hint
gave stays. A wrong tile is refused at once: it does not fill, it shakes once (`translate` only, kind `study-shake`) and the double buzz plays. The typed text
sent with a mistake is the word with its first wrong letter in the place it was tried (empty after "I don't know").

## The round

- Five words (fewer when fewer are due: the end screen says "Only N words were due"). The header has five dots (the word being played in the primary colour,
  a finished word green, amber or red for good, hard, again; a word that left the round is an outline) and the counter "2 / 5" (the words finished plus one). **While a finished
  word is still on the screen** (a right one in its pause of 0.8 s, or a revealed one waiting for the "Next word" tap) **the counter shows that word's own number** and the dots show its
  result, the next one becomes 'current' (and the counter counts it) only after the word moved on (`progress` in `study-round-model.mjs`: `position` is the words settled, not plus one, while a settled word is shown).
- A finished word shows its slots in green, the speaker button (it is there from the moment the word is shown: "The speaker and the reading aloud" below), "First try" when it applies, its grade and when it is due again. **A word finished right** (first try, with a hint, or after one
  or two wrong tiles: status `done`) moves on by itself: about 0.8 s later (`ADVANCE_MS`) the next word comes. **A word whose answer was shown** (status `revealed`: the
  third wrong tile or "I don't know"; `needsTap` in `study-round-model.mjs`) **waits for the person** (the owner's request, 2026-12-13, so the answer can be read): no timer
  runs. In the place of the tiles the bubble shows a full-width contained button "Next word" (44 px high; the tiles are gone, so the bubble is shorter and keeps its place by the stored fractions; `aria-label` the same; one tick; "See result" on the last word of the round: `NextButton` in `StudyBubble.jsx`, `session.nextWord()`). The answer stays in the slots, the
  grade chip and the speaker button stay. The answer was sent when the word finished, so the wait changes nothing there. (A word done after one or two wrong tiles stays
  automatic; making it wait too is a possible later change in `settle` of `study-session.mjs`.) There is no sleep in the tests: they wait for the state.
- **New or review tag.** Each word shows a small outlined chip on the meaning line, after the part of speech: "New word" (primary hue) when the card was never answered
  (`reps` is 0 or missing: the rule of `is_new` of the Learn practice cards; `isNew` of the word state in `newWord`), "Review word" (quiet grey) otherwise. Never red or green
  (those mean wrong and right here); it is part of the meaning's text for the screen reader. Not on the end screen. (The texts are "New word" / "Review word" because the
  dictionary's "Review" already means a code review.)
- **Skipping** (the wheel spun down): the word goes to the end of the round, nothing is sent, the counter and the dots do not change; a word skipped twice leaves
  the round unanswered (it stays due; the end screen lists it as "Skipped" under "Practise again"). A word that is already answered (a right word in its pause, a
  revealed word that waits for the tap) is never skipped: the wheel down is the same as "Next word" and moves on (`skipCurrent`). **Back** (the wheel spun up): the previous word of this round,
  to look at it or to carry on with one that is not finished; a finished word is shown as it ended and never answered again.
- **The end screen**: "Round done", "N of M right on the first try", the dots by result, "Practise again" (the words that were not good, with the grade and
  "hint", and the skipped ones), "Next card due in ...", **Done** and, while words are still due and the allowance lets it (a new queue read), **Another round**
  (unlimited). **Nothing due** (the empty state): "Nothing due right now", "Next word in ...", and "5 more new words" (the Learn page's own rule: `POST
  /api/learn/new-words`, offered when the server counts the allowance and the deck has words) with Close.
- The round is **in memory only**: a reload starts a fresh one (the answers sent are safe). Closing the bubble keeps the round; opening it again carries on at the
  same word with its letters (a right word whose pause ran out moves on; a revealed word stays, with its answer and the "Next word" button, and never moves by itself, also
  after the pause and resume of step 2); a closed end or empty state is dropped.

## The bubble

`StudyBubble.jsx` (in the mouse ball's chunk): `role="dialog"` named "Study", on the notice material (`theme.notices`: surface, blur, border, shadow, the 16px
card radius), 322px wide with 12px padding (the 390px phone of the prototype), with **no tail** (it points at nothing: since 2026-12-13 the bubble does not follow the
handle). About 260px tall for a short word. It has a **fixed place** in the free area (the visible terminal under the header, above the bottom bar and the on-screen keyboard,
the same area as the handle and the fan, so it follows the keyboard), and a long press moves it: "The place of the bubble" below. Its z-index is one below the handle's: a
bubble moved over the handle never covers it. The place and the move are `study-place.mjs` (pure; `test/study-place.test.js`) and `usePlace` in `StudyBubble.jsx`; the sizes are
`study-layout.mjs` (`test/study-round-model.test.js`).

- Header: the dots and the counter at the left, the hint (lightbulb, `learnHint`) and Close at the right. Then the meaning (large, with its part of speech), the
  phonetic and **I don't know**, the slots, a line for the message (the speaker and the grade, or "Not that letter · 1 of 3 tries"), the tiles.
- **Slots stay on one line up to 14 characters** (`slotLayout`): the gap shrinks first (4, 2, 1px), then the slot: 24px with 19px letters up to 11 characters, 22/18 at
  12, 21/17 at 13, 20/16 at 14. At 15 characters two balanced lines at full size (8 + 7). A hyphen, an apostrophe or a space is a slot that is already filled
  (it has no tile); case is ignored. Longer words (over 15) are left for the Learn page.
- **Tiles** (`tileRows`): real buttons with the letter as their name, at least 44 x 44px, one for each letter (repeated letters are separate tiles), in a random
  order, no decoy letters, a used tile dimmed, rows of at most six with the dashed backspace tile last. Slots are announced in order (`role="list"`, "Letter 3:
  o", "Letter 4: empty"); the last filled slot is a button that takes the letter back.
- Motion: the bubble grows in with a short fade (`play`, kind `study-in`, MD2 durations through `motion.mjs`; with reduced motion only a fade), the wrong tile
  shakes once; nothing loops, the page's global reduced-motion rule applies.

## The place of the bubble

The owner's rule (2026-12-13): "The popup's position is fixed; a long press can move it." The bubble does **not** follow the handle any more (the handle's own place only decides
the chip and the ring: `setAnchor` still carries the handle's centre and the free area).

- **The free box** is the `area` that the handle already uses (`handleGeometry` in `MouseBall.jsx`: `#h5-terminal` inside the visual viewport, cut at the top of the bottom bar, so the
  bubble is under the header, never over the key row and above the on-screen keyboard when it is open) less an 8 px margin on every side (`freeBox` in `study-place.mjs`). At 390 x 844 that
  is x 8 to 382 and y 64 to 686 (the terminal starts at 56 px under the header; the 120 px of the chip is its own rule). The bubble is cut to the box (a 320 px wide screen gives a bubble of 304 px).
- **The default place** is horizontally centred and against the top of the free box (`DEFAULT_PLACE` = `{ x: 0.5, y: 0 }`): at 390 px wide, left 34 px, top 64 px. Everything stays reachable from
  there, the handle at the right edge included (the bubble ends 34 px before the edge).
- **The move with a mouse** (the owner's request, 2026-12-14: "Dragging with the mouse should also be able to move it"). A mouse or a pen (pointer type `mouse` or `pen`) needs **no hold**: a press on a quiet part with the primary button, then a move of `PLACE.DRAG_PX` = 4 px with the button held, lifts the bubble and it follows the pointer exactly as the finger carries it (the offset inside the bubble kept at the press, so there is no jump; the same free box, clamp, fractions and key `h5-study-place`, written when the button is let go; no tick, the same raised look). `isMousePointer`, `startOf`, `dragStarts` and `holdBroken` of `study-place.mjs` decide (pure; `test/study-place.test.js`); a finger keeps the long press exactly as below. The press **takes the pointer capture at once** (a press on a control returns before, so a click on a tile is untouched), so the drag keeps following when the pointer leaves the bubble or the window; a move with no button down (the button was let go where no `pointerup` came) ends it. **Escape** while the bubble is carried puts it back where the drag began and stores nothing (a `keydown` listener on the document that exists only during a drag; the key is the drag's and never collapses the bubble). While it is carried the page's text is not selected (`user-select: none` on the document element, restored at the end). **The click that ends a drag** presses nothing: `onClickCapture` drops one click that follows a mouse drag (a flag that a 100 ms timer clears when no click comes). The cursor is `grab` on the bubble and `grabbing` while it is carried, only for a fine pointer (`@media (pointer: fine)`); buttons, tiles and the speaker keep their own cursor. The grabbable background is the bubble's own: the header strip beside the dots and the buttons, the meaning and phonetic area, the slots, the padding and the gaps between the tiles (nothing had to be added); `CONTROLS` is the same list as for the finger, so a drag that starts on a tile, the backspace tile, the speaker, the lightbulb, Close, I don't know or Next word moves nothing and its button is not pressed by the click that ends the drag. A drag does not take the focus away from the bubble ("The physical keyboard"). A mouse double click on the header resets the place like the two taps (the `pointerup` logic is the same for a mouse).
- **The move with a finger.** A press on a quiet part of the bubble (the header with the dots and the counter, the meaning and phonetic area, the slots, the empty padding) that is held `PLACE.HOLD_MS` = 500 ms
  still within `PLACE.SLOP` = 6 px **lifts** it: one tick (`keyTick`, capped at Medium like the other bubble haptics), a raised look (`data-lifted`: the lifted notice shadow `theme.notices.lifted`,
  and a 1.02 scale through `play` of `motion.mjs`, kind `study-lift`, transform only; with reduced motion no scale and no animation, the shadow still shows), pointer capture, and the bubble follows the
  finger with the touch's offset inside the bubble kept, clamped so the whole bubble stays in the free box (no snapping). The bubble is placed with the CSS `translate`. Letting go (or a cancelled touch)
  **saves the place**. While it is carried the taps are ignored (the capture sends them nowhere, `onClickCapture` stops a click) and the terminal below gets nothing. A finger that moves more than 6 px
  before 500 ms is not a press for a move (nothing happens). **What never starts a move** (`CONTROLS` in `study-place.mjs`: a `button`, a link, a field, a `role="button"`, `data-no-move`): the tiles, the backspace
  tile, the taken-back last slot, the speaker, the lightbulb, the close button, I don't know, Next word, Practise again, Done, Another round; a normal tap there works as before. The move is on the bubble and the
  handle's long press (the fan) is on the handle: two different elements, so they never clash (the handle is drawn above the bubble).
- **Kept as fractions.** The bubble's top-left is kept as `{ x, y }`, each 0 to 1 of the range it can move in (the free box less the bubble's own size): `placeOf` turns it into pixels with the bubble's
  measured size, `clampMove` turns a finger position into the clamped place and the fractions. So a rotation, another height and a taller bubble (a 15-letter word, about 400 px: two lines of slots and
  three rows of tiles) all give a place that fits and is inside the box; a bubble kept at the bottom ends at the bottom whatever its height. Where a range is 0 (a bubble as wide as the box) the fraction that was
  kept stays. A stored place that no longer fits (a smaller screen) is clamped, never lost off screen; damaged text is the default place (`parsePlace`).
- **The key** `h5-study-place` (`public/js/local-keys.js`, area `local`, category `hardware`, listed in [shared-page-state.md](shared-page-state.md)): **per device**, because the best place depends on this screen and
  the hand that holds it, as for `h5-mouse-handle` (a place for the thumb). Absent is the default place. There is **no setting** for it. Only a move writes it.
- **Reset.** Two quick taps on the header (`PLACE.TAP_MS` = 350 ms, `PLACE.TAP_PX` = 24 px, not on a button) put the bubble back to the default place and clear the key (`isDoubleTap`).
- **The keyboard.** With the on-screen keyboard open the free box is shorter: a bubble that no longer fits is clamped into it (it moves up above the keyboard) and returns to its stored place when the keyboard closes,
  because the fractions are not rewritten by the clamping (only a drag writes them). A bubble taller than the free box (a very short screen) keeps its top at the top of the box (its lower part is cut by the box, as before).
  The default place is at the top, so a keyboard changes nothing for it.
- **Accessibility.** The status line of the bubble stays `role="status"` with `aria-live="polite"`. Moving is a pointer gesture (a long press with a finger, a drag with a mouse or a pen) and **has no keyboard way**; nothing needs it, because the default place keeps
  everything reachable (it is the place of every new device) and the move is only a comfort. Reduced motion is respected (no scale, no animation).
- Tests: `test/study-place.test.js` (the default place, the fractions both ways, the clamp for a tall bubble and for a 320 px screen, the keyboard clamp not changing what is stored, a stored place out of range, the reset),
  `scripts/test-h5-study-keys-browser.cjs` (the mouse drag: see "The physical keyboard" below), `scripts/test-h5-study-place-browser.cjs` (the default place without a tail, the handle moved and the bubble staying, the lift with its tick and look, the drag by the finger's travel, the saved fractions, the clamp at the
  corners, a reload, tiles and buttons never moving it while a tap still works, the double tap reset and a slow pair that does not reset, the keyboard open and the place coming back with the stored text unchanged, a 15-letter
  bubble inside the box at both corners with the handle above it, 320 px wide, reduced motion).

## The physical keyboard

The owner's request (2026-12-14): "After the English learning popup appears, keyboard input should work on desktop as well." On a computer the person spells the word on the keyboard. A second request the same day: "After a round in the English learning popup finishes, Enter should move to the next round and Tab should let you select buttons; make the flow keyboard-operable as much as possible." So the whole flow is done without a mouse: open (the shortcut below), spell, hint, give up, skip and back, hear it, finish a round, start the next, close. Code: `study-keys.mjs` (pure: `keyAction`, `targetKind`, `orderStops`, `tabTarget`, `isOpenShortcut`), `pressChar` and `tileForChar` of `study-round-model.mjs`, `type` of `study-session.mjs`, and the focus and the `onKeyDown` of `Bubble` in `StudyBubble.jsx`.

- **Where it applies.** Only when the page's input mode is not touch (`state.input`, the one `entry.jsx` decides from the media queries; `MouseBall.jsx` hands `touch={state.input !== 'pointer'}` to the bubble, `input` is in `BALL_KEYS` of `App.jsx`). On a touch screen nothing changes and **no focus is taken** (it would open the on-screen keyboard); a hardware key there goes on to the page as before.
- **Focus.** When the bubble opens it takes the keyboard focus: its container is focusable with `tabIndex={-1}` and draws no focus ring. It remembers where the focus was (usually the terminal's input). **Keys are handled only while the focus is inside the bubble**: the handler is the `onKeyDown` of the container, nothing listens on `window` or `document`. A click on the terminal moves the focus there and the keys go to the terminal as before (the page's own rule), so a person who types to the agent is never hijacked. After each drawing the bubble takes the focus **back only when it was lost** (the tile that was pressed is dimmed and disabled, the tiles were replaced by "Next word", a new word appeared): a focus that is somewhere else, the terminal, is never taken, also not by a new word. When the bubble closes or collapses into the chip (close button, Escape, the agent asking, Study mode off) the focus goes back to the element it came from when that is still on the page, else `ui.actions.focusTerminal()` (the way the other layers hand the focus back, `UpdatedNotice.jsx`); when the focus is already somewhere else it is left there.
- **Where the focus goes inside the bubble** (a layout effect of `Bubble` keyed by the phase, the word and the state of the end screen; it moves only a focus that is inside the bubble or lost, so the terminal that the person clicked keeps it): a new word or a skip, the bubble itself; a word that waits for its tap (revealed), the **Next word** button, so `Enter` works at once (`Enter` on the container does the same, once); the end screen, **Another round** once it is offered, else **Done**. While the queue is still being read (`end.more` is null) the focus stays on the bubble, so an `Enter` that comes at once presses nothing; the button takes it when the answer is known. The empty state and the error screen take no button: `Tab` reaches them.
- **Tab** (`keyAction` answers `{ type: 'tab', back }`; `Shift+Tab` goes back; with Ctrl, Meta or Alt, or while an input method composes, it is the browser's). While the focus is in the bubble it is kept in a small loop, like a dialog. The stops are the buttons that are on and have a `tabIndex` of 0 or more, in the order of `STOP_ORDER` in `study-keys.mjs` (the DOM has the header's buttons first): the hint, I don't know, the speaker, (empty state: 5 more new words, Close), (end screen: **Done**, **Another round**), the close button, then **Next word** when it is shown. A disabled or hidden button is never a stop; the loop wraps at both ends; from the bubble itself `Tab` goes to the first stop and `Shift+Tab` to the last (`tabTarget`). **The letter tiles, the backspace tile and the filled slot that takes a letter back are not tab stops on a computer** (`tabIndex={-1}`, set only when the input mode is not touch; they stay clickable and keep their names for the screen reader). "Practise again" of the end screen is a list, not buttons: no stop. `Esc` leaves as before and gives the focus back. A held `Tab` keeps moving. `Enter` and `Space` on a focused button press it (the browser's own behaviour: the container's handler lets both through on every button, and it ignores a held `Enter` or `Space` on a button, so a button that the focus has just moved to is not pressed again).
- **The focus ring**: a 2px primary outline with a 2px offset (MD2's keyboard focus) on the bubble's buttons, for `:focus-visible` only (one rule in `BUBBLE_SX`: a click or a touch draws none). Judged in a screenshot against the dark bubble.
- **Keys** (`keyAction(event, { phase, word, target })`, where `target` is `container`, `next` (the Next word button) or `control` (any other button or field)):
  - A letter or a digit is the tap on the **first unused tile with that character**, case ignored, unicode letters and a decomposed accent included (`pressChar`): the same grading, tick or double buzz and message line. The expected one fills the slot; another letter that has a tile is a refused tile (that tile shakes, one try); a character with **no unused tile** (not in the word, or all its tiles used) is also a wrong try, with nothing to shake, so the **slots** shake once (`study-shake` on `#h5-study-slots`). The third wrong try shows the answer. A hyphen, an apostrophe or a space of the word is filled in and has no tile, so typing one does nothing (and a held key never burns the three tries); a sign or Space is **swallowed** (stopped, not counted) so it does not reach the terminal.
  - `Backspace` is the dashed backspace tile (the last letter back, no mistake; nothing filled: nothing).
  - `Enter` is "Next word" when the word waits for the person (status `revealed`, `needsTap`) and moves on at once from a word that was finished right and waits for its 0.8 s timer (`session.nextWord()` stops the timer first, so the next word is not skipped twice). While the word is spelled it does nothing. With the focus on another button, `Enter` presses that button; on the Next word button it is the same action.
  - `ArrowRight` and `ArrowLeft` are the wheel's two steps while a word is shown (`session.skip()` and `session.back()`, exactly what the wheel calls: ArrowRight skips to the next word, and on a word that is already answered it is "Next word"; ArrowLeft goes back to the previous word of the round, shown as it ended; a skip sends nothing and a word skipped twice leaves the round, "The round"). They work on the bubble and on any button (the bubble has no text field), never with a modifier (Shift+Arrow, Ctrl+Arrow and Cmd+Arrow are the browser's) and never while an input method composes. A held arrow is one step (`event.repeat`). On the end screen, in the empty state and while loading the arrows are not taken. There is no single-letter key for the hint or for I don't know (the letters and digits spell the word): they are reached with `Tab` and `Enter` or `Space`. No Alt chord is used (on a Mac they type characters).
  - `Escape` collapses the bubble like Close (`session.close()`), and the focus goes back as above. During a mouse drag of the bubble Escape is the drag's ("The place of the bubble").
  - **Never taken** (the browser and the page keep them, nothing is cancelled): a key with Ctrl, Meta or Alt held, any key while an input method composes (`isComposing`, `key === 'Process'`, `keyCode 229`), the up and down arrows, `Home`, `Delete`, function keys and a lone modifier. Space on a button presses the button. A **held key** (`event.repeat`) is ignored: it is stopped but does nothing again. Taken keys call `preventDefault()` and `stopPropagation()`, so the page's "type to the terminal" handler never sees them.
- **The end screen and the next round.** When the last word is finished the person presses `Enter` as before ("Next word" or "See result", or the 0.8 s step); the end screen then has the focus on **Another round** (else **Done**), and one more `Enter` (or Space) starts the next round (`session.load()`: one read of the queue; the button is disabled at once so a second press does nothing) or closes. The round's answers are saved before the end screen reads the queue for "Another round" (`finish` in `study-session.mjs` waits for `flush()`), and a word whose answer is still on its way is never sent a second time by that flush (`run` checks `record.done`): both were races that a quick `Enter` after the last letter showed (a word answered twice, a just-answered word offered again).
- **The open shortcut: Ctrl+Shift+S** (`isOpenShortcut`, `OPEN_SHORTCUT`; a `keydown` on the `window` in the capture phase, registered by `StudyBubble` whenever the page is not in touch mode). Only while Study mode is on (`mode` and the Learn setting): with the bubble closed it opens it (`session.openByTap()`, the same as a tap on the handle: the bubble loads a round or carries on at the same word), and with the bubble collapsed into its chip it takes it out (`session.open()`, the same as a tap on the chip), with the focus in the bubble; with the bubble already open it only brings the focus back into it (the person clicked the terminal). It works with the focus in the terminal's input and with the focus on the body. The key (and its release, so xterm does not take the focus back on the key up before the bubble is drawn) is stopped, so the terminal never gets it. The bubble never opens by itself: this is a hand action. With Study mode off or on a touch screen nothing is taken.
  - *Why this combination.* A terminal gets no difference between Ctrl+S and Ctrl+Shift+S (xterm sends ^S for both), so taking Ctrl+Shift+S costs the terminal nothing a person types: Claude Code's Ctrl+S (stash the prompt) stays with the plain key, which is not taken (the browser test sends it and the terminal receives it). Checked as not claimed: Chrome on Windows, Linux and Mac (its Ctrl+Shift list: N, T, W, B, O, J, I, C, D, Delete, R, A, M, Q, P, E, Tab, plus Cmd+Shift on the Mac; S is not in it), macOS (the Ctrl+Shift letters are free; Cmd+Shift+S is "Save as" and never taken here because Meta is excluded), Windows and Linux input-method switches (Ctrl+Shift alone and Ctrl+Space), the Chinese input methods' usual chords (they use Ctrl+Shift with digits or Space), Claude Code's own bindings (Ctrl+C, D, L, O, R, B, T, G, J, V, S: all unshifted), tmux and screen (Ctrl+B, Ctrl+A prefixes), readline and vim (Ctrl letters, never with Shift). `key` is compared, not `code`, so a layout that moves the letter still works; Caps Lock is no problem (the compare ignores case). The same is listed in "Not verified" for a real Mac and a real Chrome.
  - *Compared with the draft box.* The input block's draft box opens with Ctrl+; (Control on every platform). The two are different keys, so neither takes the other's: this one is Ctrl+Shift+S, the draft box's is Ctrl+; (with Shift that key would be a colon, which is not taken by either).
  - It is not shown on the page: the handle is a plain image and the chip has no tooltip, so no new visible text was added (nothing to translate).
- **Nothing else changes**: the place of the bubble and its move, the collapse when the agent asks, the speaker and the three readings (a key stops the reading like a tile does; it never starts one), the tap on the handle. There is no hint on the picture; the status line keeps its `aria-live`.
- **Tests.** The second part (Tab, the arrows, the end screen, the shortcut): `test/study-keys.test.js` (`keyAction` for Tab and Shift+Tab in every phase and on every part, with modifiers, composition and repeat; ArrowRight and ArrowLeft in each state; a held Enter or Space on a button; `orderStops` and `tabTarget` with the wrap; `isOpenShortcut`; the session over a slow answer: a word is sent once) and, in `scripts/test-h5-study-keys-browser.cjs`, one flow with real `page.keyboard` over a 10-word mocked deck: the tiles are no tab stops but a click still presses one; Tab and Shift+Tab visit hint, I don't know, speaker, close and wrap, never leave the bubble and never reach the terminal's socket; Enter and Space on the hint, the speaker (one reading, like a click), I don't know and the close button do what a click does, once; the focus goes to Next word for a revealed word and Enter moves on once; ArrowLeft and ArrowRight go back, skip and move on like the wheel, with the focus on a button too, a held arrow is one skip, nothing is sent for a skip; the end screen shows the focus on Another round with a ring, Tab and Shift+Tab visit Done, Another round and close and wrap, Enter starts the next round with exactly one queue read; with nothing more due the focus is on Done and Enter closes and gives the focus to the terminal; the shortcut opens the closed bubble from the terminal and from the body, brings the focus back from the terminal, takes the bubble out of its chip (the agent's question, at the same word and letters), does nothing for Ctrl+S, Ctrl+Shift+D or Meta+Shift+S, and with Study mode off or on a touch screen opens nothing; on a touch screen the tiles keep no `tabindex`. Screenshots of the end screen, of the hint with its ring and of Next word with its ring are looked at (`H5_SHOT_DIR`). The first part: `test/study-keys.test.js` (`pressChar`: both cases, repeated letters, a letter with no tile or whose tiles are all used, hyphen and apostrophe words, unicode, digits; Backspace; `keyAction` for every key class above and `Enter` in each state; `type` and the pause timer of the session) and `scripts/test-h5-study-keys-browser.cjs` (1280 x 800, no touch, real `page.keyboard` and `page.mouse`, the page's own xterm with a fake socket; a 390 x 844 touch context): the bubble takes the focus; a word spelled right on the keyboard (slot filled, tile dimmed, tick); a refused tile and a letter with no tile (shake, double buzz, one try each); a held key is one try; chords, Tab, arrows, F5, composition not taken; the third wrong key shows the answer and Enter goes to the next word; Backspace; Enter at once from a finished word with the timer not skipping the next; a button's own Enter and Space; **a click on the terminal moves the focus there, `hi` typed afterwards is sent to the terminal's socket and the bubble's letters and tries stay unchanged**; Escape collapses and the focus is back in the terminal's input and typing goes to it; Close gives the focus back; on a touch screen nothing takes the focus. The same script covers the mouse drag: the offset kept and the place stored by exactly the pointer's travel, nothing before 4 px, a kept place after a reload, a drag that starts on a tile, the lightbulb, I don't know or Close moves nothing and presses nothing, a click on a tile still presses it, the click that ends a drag is dropped once (the pointer let go over a tile), the clamp at the box corners also with the pointer outside the window, Escape during a drag, a double click on the header resets, the keys still work after a drag, and a finger drag without the hold moves nothing while the long press still moves it. The script names `reducedMotion: 'no-preference'` (the runner's default would skip the shake) and gives the page `maxTouchPoints` 1 only so the haptics are recorded (a computer plays none: `hapticKind`).

## The speaker and the reading aloud

The owner's requests (2026-12-13): "The Android APK has no pronunciation; the bubble must show the speaker too" and "after the word is shown, it reads itself 3 times".

- **The speaker button** (`#h5-study-speak`, `Speaker` in `StudyBubble.jsx`) is in the status row **from the moment a word is shown**, before any letter, and stays on the finished word beside the
  grade. A tap reads the word **3 times** with a pause of about a second (`READ_TIMES`, `READ_PAUSE_MS` of `study-reader.mjs`); a tap **while it reads stops it** (its name is "Playing 1 of 3"
  while it does, "Hear it" otherwise; the play starts inside the tap, as a browser wants). When the browser **refused the automatic reading** (a browser that wants a tap first) the speaker
  becomes the outlined button "Tap to play" (the Learn page's own state `blocked` of `createPlayer`); the tap plays.
- **The automatic reading.** When a word is shown (the first word of a round, the next word, a word returned to by the wheel up, the bubble coming back from the chip or after Close at a word still to be
  played) it is read 3 times; a finished word (right, or its answer shown) is not read by itself, its speaker is for that. The code is the one of the Learn page: `createPlayer` of
  `learn-audio.mjs` (repeat, "Playing 1 of 3", the refusal check, the wait for the audio to load) over `createVoiceEngine` of `learn-voice.mjs`, put together in `study-reader.mjs`; the session
  (`study-session.mjs`) starts it when the shown word changes (`shown`, one place for every way a word can appear) and stops it before anything else happens. **What stops it at once** (no
  overlap with the next word): a tile (also a refused one) or the backspace, the hint, "I don't know", Next word, the wheel (skip and back), Close, the collapse into the chip, the end of the
  round, and the page going to the background (`visibilitychange` hidden and `pagehide` in `study-store.mjs`, `session.stopReading()`). A reading that was still waiting for the server's answer
  when the word changed is dropped (`readRun`).
- **The switch** is a new shared Learn setting **`study_autoread`** (boolean, default **true**), shown in the card "Study while you wait" as the switch "Read the word aloud when it appears"
  (`#h5-learn-study-autoread`, its own row under "Study with the handle"). Why not the Learn page's existing setting: `audio_words` ("Play words automatically") is a switch of the cards of the Learn
  practice (words by kind, with `audio_repeat` of 2 and the Learn page's pause); the bubble is used while waiting for an agent, often in company, with the owner's own repeat of 3, so it has
  its own switch next to the other two study settings. It is kept like them: `STUDY_SETTINGS` in `services/learn.js` (a checked field, kept when an older peer sends none, part of `KEPT_SETTINGS`),
  `learn_v1:<owner>` in [server-state-keys.md](server-state-keys.md), the Learn sync's merge, text in `public/js/i18n-zh-ui.js`. A page that does not know the field yet (settings not read, an older
  server) reads by itself (the default); with the switch off the speaker still works.
- **Which voice reads** is the Learn page's rule, one function: `pickVoiceWay` in `learn-voice.mjs` ("Speech" in [learn-english-page.md](learn-english-page.md), "The server voice for a device that
  cannot read" and "The phone's own voice" in [learn-english-voice.md](learn-english-voice.md)). This device's voice when it can read (`canSpeak()`, which now also covers the Android app's own
  text-to-speech bridge, `window.tagentSpeech`, when the browser has none); else, when the server's Bailian voice is ready, **the server voice for this device only**, with the person's saved voice
  and region (else `Cindy_v3.1`, Beijing) and without changing the shared setting `voice_engine`. The bubble's `deps.pending()` / `deps.whenKnown()` (`study-reader.mjs`, wired from `study-store.mjs`)
  wait once for the Android bridge's status before the first word is judged "cannot read", so a word shown right after the page opens is not misjudged while the phone's engine is still starting.
  The server is asked (`GET /api/learn/speech/status`, `createVoiceStatus`) **once per page load, only by a device that cannot read, and at the first need** (the first word shown, not at the page
  load; with Study mode off nothing is asked), and the audio is the Learn page's cache (`sharedServerVoice`: one audio element for the page, an audio fetched once).
- **When nothing can read** (no voice on this device, and the server has no key, an engine without the voice, or it cannot be reached): the speaker is **shown disabled** with its reason as its
  `aria-label` and `title`, a one-line note under it says it the first time (`#h5-study-voice-note`, for the word where it was found; later words keep the disabled speaker without the line), and
  nothing reads by itself. The words come from `voiceNoticeText`: "This device cannot read aloud. Choose the Bailian voice in Learn settings." (nothing more to say), "...and the Bailian key
  is missing or wrong. Check it in Settings.", "...and this engine has no Bailian voice.", "...and the Bailian voice is not available right now." In the Android app, when the phone's own voice is
  the reason, the words are the phone's own: "This phone has no text-to-speech engine.", "This phone has no English voice. Install one in Android settings, Text-to-speech.", "This phone's
  text-to-speech did not start. Check Android settings, Text-to-speech." While the server's answer is awaited the speaker is disabled with no reason yet.
- **The disabled button.** "I don't know" after a reveal is grey (the theme: `MuiButton` in `theme.mjs` gives every disabled button the disabled colour and drops a ripple a tap left on it).

## The wheel and the ball while the bubble is open

(`MouseBall.jsx`.) A vertical drag on the handle **spins the bubble's wheel instead of scrolling the terminal**: one step for each 36px of travel, down skips the
word (on an answered word, a revealed one included: the next word, the same as the "Next word" button), up goes back; a tap on the handle (a short touch, no slide, before the long press) is the **hint** (it does nothing on a finished word). Closing the bubble gives the scroll back. The long-press
fan, the ball and Escape work as before; Hiding the handle closes the bubble.

## Opening the bubble: by hand only (step 2)

The owner's rule (2026-12-13): "The English study bubble does not pop up by itself; I tap by hand and then it pops up." Before that day the bubble also started by itself after the agent had worked for the Learn setting "Start after" (`study_start_s`) and came back by itself after the agent had worked again; both are removed. Everything below is `study-auto.mjs` (pure, only the agent's side), `study-store.mjs` `watchStudy` (the page's parts), `study-session.mjs` (`mode`, `paused`, `pause`, `clearPause`, `openByTap`, `today`), `StudyHandle.jsx` (the ring, the badge and the chip) and `MouseBall.jsx`.

- **Why no automatic start.** A bubble that pops up in the middle of the person's reading of the terminal is in the way, and the person knows when they want to spell. Nothing ever opens or reopens the bubble but a hand: no timer, no state of the agent (working, asking, finished, at rest), no new turn. When the person closes the bubble it stays closed.
- **The three ways to open it** (all need the Learn setting "Study with the handle" on; Study mode is this device's switch, `h5-study-mode`):
  1. **The fan's Study button.** The first choice with the setting off saves the setting, turns Study mode on and opens the bubble ("The entry"). Later choices toggle Study mode (`session.choose` → `toggleMode`); a choice that turns it ON opens the bubble at once, a choice that turns it OFF closes the bubble and the chip and puts the handle in Scroll mode.
  2. **A tap on the handle.** With Study mode on and the bubble closed, a short touch on the handle (no slide, before the long press) opens the bubble with one tick (`session.openByTap`, called by `handleUp` in `MouseBall.jsx`; the tick is the one of a right tile, capped at Medium). It opens at the same word when a round is kept, or loads a round. While the bubble is open the same tap is still the hint. With Study mode off a tap does nothing.
  3. **A tap on the chip.** The chip (below) resumes the bubble at the same word (`session.open()`).
- **Study mode keeps what it gives.** The handle's blue disc and progress ring (words done today over the daily goal) in Study mode, the due badge in Scroll mode ("The ball"). The help line is in the Learn settings, under the switch "Study with the handle": "With Study mode on, tap the handle to open the bubble; it never opens by itself."
- **What "working" is.** The page's own state, nothing is asked of the server again: `agentOf(state)` reads `columnStatus` (`columns.mjs`) on the shown session
  (`state.shownTarget`, the terminal activity `state.terminalActivity` that the page's activity feed fills, and the T-Attention items), the same state as the session
  header's dot and the Needs you look: `running` is **working**; a question (`select` / `accept`) or a waiting T-Attention task is **asks**; `done` is **finished**; else
  **idle**; `none` when `state.terminalAgent` is empty or `notebook`, there is no terminal or the page is a column of the multi-column view (a column does not hold the
  activity; the top page does, so there the bubble does not collapse when the agent asks; the three hand ways work). `watchStudy(ui)` runs while the handle is on the
  screen and follows the store; Study adds no request of its own at a page load. With Study mode off (the device's choice) nothing is read until a finger touches the handle (the settings, and the summary when Study is on). With Study mode on, the handle reads the settings once at the start, through the page's one shared read (`LearnCollect.settings()` in `public/js/learn-collect.js`, the same `GET /api/learn/settings` that the collect switch and the Learn part use), so the page still asks once; the summary (`GET /api/learn/summary`) follows when the settings say Study is on, and again after each answer. The Learn page's own read feeds the session by its event. So the badge in Scroll mode appears after the first touch of the handle (or after the Learn page was opened), the ring is ready at a reload.
- **The agent comes first.** While the bubble is OPEN and the agent starts to ask or finishes, it **collapses at once (no fade)** into the chip; the round stays at the
  same word with its letters (`session.pause(reason)` keeps `round`, `end` and `empty`), nothing is lost because each answer was sent when its word was finished. A
  finish is "not working" for more than `FINISH_GRACE_MS` (1 s: a flicker between two steps is no finish) or the explicit finished state; a question that goes away
  without work (Esc) turns an "asks" chip into "finished". Only a **change** pauses: a bubble the person opens afterwards (a tap on the chip, the handle or the fan) stays up. A closed bubble with no chip is left alone (the agent asking leaves no chip).
- **When it comes back.** Only by a tap on the chip (or by hand in another of the three ways). There is no timed return: not after the agent has worked again, and not after a finish. The chip stays until then, and its words follow the agent ("Agent needs you", "Agent finished", "Agent working" with a blue dot while the agent works again). The chip goes with a switch to another session, a session without an agent, or Study mode off. The pure step and the grace are `autoStep` (`test/study-auto.test.js`).
- **The kept field.** The Learn setting `study_start_s` is no longer used by the page: its row is gone and no code reads it. The server still accepts and stores it (and the Learn sync carries it) so that an older page or peer loses nothing ("Kept where").

### The chip

`StudyChip` in `StudyHandle.jsx`: a small button on the handle's side, 44 px tall (a touch target), on the notice material, with a dot (orange for a question, green for a
finish, blue while the agent works again), the title **Agent needs you** / **Agent finished** / **Agent working** and the line **Round paused at 2 / 5** (the counter of
the round; none for an end screen or the empty state). It appears and goes at once. It sits 120 px above the disc's centre on the handle's side (`placeChip` in
`study-layout.mjs`, the prototype's `d1` / `d3`: above the question box at the foot of the terminal), below the disc near the top, always inside the free area, so the header,
the key row and the on-screen keyboard are never covered. A tap opens the bubble at the same word (the only way back: no timer). The header, the banner and the terminal keep the normal Needs you look.

### The ball

- **Study mode** (switch on): the disc and the wheel are tinted blue (`theme.mouseHandle.study`) and the light ring is replaced by a ring that fills clockwise from the
  top with **the words done today over the Learn daily goal**: `done_today / goal` of `GET /api/learn/summary` (the same two numbers as "Today" on the Learn page; `goal` is
  the setting "Daily goal", 20 by default), full when nothing is due any more after some words. `ringOf` in `study-auto.mjs`.
- **Scroll mode** (switch off, Learn setting on): the usual light ring and a small badge at the disc's upper left (its upper right for a handle at the left edge) with
  `due` of the summary (the due words; hidden at 0, at most 99). Nothing at all while the Learn setting is off.
- The summary is read when the settings are known to say Study is on, after each answer that was saved, and when a finger touches the handle (at most every 30 s).
  Nothing here animates (the ring and the badge change at once).
- The prototype's empty state ("Nothing due right now", the next word's time, "5 more new words", Close) is the one of step 1; the prototype's "Add words from this
  session" and "Free practice" are not built.

## Haptics

The same device setting as the keys, "Vibrate on keys" (Settings, Sound and vibration: `h5-key-haptics`), nothing new to set. `key-haptics.mjs` `capStrength` caps
the strength at Medium for the bubble even when the device is set to Strong. A right tile, the hint, a taken-back letter, a skip and the "Next word" button: one tick (`tick`: 8/15ms by
strength). A refused tile: the double buzz 20, 40, 20ms with the shake. A finished word: one 40ms pulse. A finished round: 30, 60, 30, 60, 60ms. Patterns go through
`key-feedback.mjs` `buzz(steps)` (Osk.jsx `keyBuzz`): one `navigator.vibrate(pattern)` where the device takes a pattern; where it can only tick (the iPhone app,
an iPhone's switch) every vibration step is one tick. A device that cannot vibrate plays nothing and Settings keeps saying "This device cannot vibrate".

## Structure

- `study-round-model.mjs`: **pure, plain data**: a word (`newWord`, `pressTile`, `hint`, `undo`, `giveUp`, `gradeOf`, `resultOf`) and a round (`newRound`,
  `skipCurrent`, `backCurrent`, `advance`, `progress`, `roundResult`). Every function returns a new state; the whole round can be put aside and brought back.
- `study-keys.mjs`: pure, the physical keyboard ("The physical keyboard"). `study-layout.mjs`: pure sizes of the bubble and the place of the chip. `study-place.mjs`: the fixed place, the fractions and the clamp of the bubble ("The place of the bubble"). `study-session.mjs` (`createStudySession(deps)`): the one object that holds the round in memory,
  reads the queue, sends each answer, plays the haptics, keeps the timer of the pause, and tells its listeners (`subscribe`, `getState`); the network, timer,
  haptics and voice are handed in, so `test/study-session.test.js` drives it without a browser. `study-store.mjs`: the page's one session with the real parts.
  `StudyBubble.jsx` only draws a state.
- Step 2 uses the seams of step 1: `open()` keeps the round, `setAnchor` gives the handle's place (for the chip) and the free area (for the bubble), `getState().round` has the counters. `study-auto.mjs`: `agentOf`,
  `autoStep` (pure: the collapse into the chip, with the grace of a finish), `createStudyAuto` (the controller with its one timer, the grace), `ringOf`, `chipWords`. Nothing in the session knows what opened it, except `openByTap` (it adds the tick).

## Kept where

The round is in memory; the haptic strength is the existing device key. Browser: `h5-study-mode` (local, hardware: the fan's Study switch of this device) and `h5-study-place` (local, hardware: where the bubble sits on this screen, as two fractions; "The place of the bubble"),
both in [shared-page-state.md](shared-page-state.md). Server: `study_with_handle`, `study_start_s` (5, 15, 30 or 60, default 15; **kept for older pages and ignored** since 2026-12-13) and `study_autoread` (boolean, default true) in `learn_v1:<owner>` (scope `personal`, the Learn sync
carries them like the other learning settings: a checked field, kept when an older peer sends none; "Learn" rows of [server-state-keys.md](server-state-keys.md)).

## Tests

`test/study-round-model.test.js` (tiles with hyphen, apostrophe, space, repeated letters and unicode; accepting and refusing tiles; the third wrong tile; the hint and
the grading table; skip and back; backspace; the round's counters and result; the slot sizes and the 15-character split; the tile rows; the height of the bubble), `test/study-place.test.js` and `scripts/test-h5-study-place-browser.cjs` ("The place of the bubble"),
`test/study-session.test.js` (the queue, the answer sent at once with its grade, the kept round, a skip sends nothing, the empty state, the haptic names; the reading: 3 readings at each shown word, everything that stops it, the switch `study_autoread`, "Tap to play", the server voice for a device that cannot read with one status request, the disabled speaker with its reason, the counter of a finished word), `test/study-reader.test.js` (the 3 readings with the pause, stop, the refusal, the fallback, the reasons), `test/h5-learn-voice.test.js` (`pickVoiceWay`, `voiceNoticeText`, `createVoiceStatus`),
`test/fan-model.test.js` (the fifth column button, left out only when `study` is false: the Learn app off or no field in the settings), `test/learn.test.js` (the setting, `next_due_at`) and
`scripts/test-h5-study-browser.cjs` (390 x 844 with real touches and a mocked Learn API: opening from the fan, spelling, the wrong tile and the third wrong, hint,
backspace, "I don't know", the spin and the tap on the handle, a full round of five with the answers one by one and the end screen, fewer than five, nothing due,
the 15 and 14 character words, a hyphen, the keyboard open (the bubble at its default place, centred at the top, clear of the handle), the setting off (the button is there; the first choice saves the setting, switches the mode on, opens the bubble and shows the capsule with its action; a failed save opens nothing and shows the error; with the setting on nothing is saved again; the settings answer arriving late while the fan is open: the button is there and choosing it waits, then saves; a server that answers without the field: a choice before the answer ends in the error capsule and the next fan has no button); the speaker and the reading aloud: with a stubbed `speechSynthesis` (3 readings with the pause, each interaction stops them, the speaker's names, "Tap to play", the setting off), with no `speechSynthesis` and a stubbed `/api/learn/speech*` (the server audio plays 3 times, one status request, none at the page load, the setting untouched) and with no key (the disabled speaker with its reason and its line, shown once), the counter of a revealed word and the grey "I don't know"; screenshots with `H5_SHOT_DIR`). `scripts/test-h5-fan-browser.cjs` covers the 13 + 5 buttons, the button in the fan with the setting off and its absence with the Learn app off or a server without the field. Step 2: `test/study-auto.test.js` (over the real session with a fake clock: nothing opens by time or by any state of the agent, not even with the old `study_start_s` in the settings; the controller never calls `open`; `openByTap` opens with one tick and does nothing with Study mode off or the Learn setting off; a question collapses it at once, the chip stays whatever the agent does and only a tap brings the bubble back, a finish needs a tap, a new turn does not bring it back, the person's own close stays closed, the grace of a finish, a question that went away, the chip words, the ring, `placeChip`), `scripts/test-h5-study-agent-browser.cjs` (390 x 844, the activity feed mocked: the switch, the ring and the badge, an agent working for 8 s with the bubble closed opens nothing, the tap on the handle opens with one tick and is the hint while open, the chip for a question and for a finish, time and a new turn do not bring it back, a tap on the chip does, a bubble the person closed stays closed, the switch off, a shell, a reload) and the card "Study while you wait" without the row "Start after" (its place under the level, the help line, the Practice card without these rows, the deep link `settings-study`) in `scripts/test-h5-learn-browser.cjs`; the search words in `test/settings-search.test.js`; `session.choose` in `test/study-session.test.js`.

## Decisions on the prototype's questions

The notes of the prototype `pr-zsavhmjl0m` end with open questions. The owner's decisions (2026-12-13) and what the code does; where the code differs the line says so.

1. **The handle at the screen edge: are tap and spin enough, with no flick?** Yes. The spin is one step for each 36px of travel and a tap is the hint; there is no fling (`spinMove`
   in `MouseBall.jsx`). The code agrees.
2. **Stay-down buttons: one rule?** No. Scroll and Mouse are chosen by staying on the button 300 ms (`FAN.STAY_MS`, a ring fills, a tick), because the moving finger is their tool;
   the other buttons by lifting on them. **Difference:** **Move the handle** is a stay-down button too (`stay: true` in `COLUMN_ITEMS`, `chooseStay` picks the handle up under the
   same touch), so three buttons use the stay rule, not two.
3. **The column: 5 or 4?** The column is 5 buttons; Study mode is in it whenever the Learn app is on (the first choice switches the setting on; changed 2026-12-13, it was left out while the setting was off); Handle settings stays. The real counts are in "The entry" above (5 on a touch screen, 4 on a computer).
4. **How Hide the handle comes back.** The switch "Show the mouse handle" in the header's More menu, and the Undo capsule "Handle hidden" at once after hiding (the capsule lasts 8 s,
   `DURATIONS.feedbackAction`). The code agrees (`hideHandle` in `MouseBall.jsx`, `Header.jsx`).
5. **First-time labels.** The first three times the fan opens (`h5-handle-fan-opens`, per device) a legend names every button with its colour for a moment (`LEGEND_MS`, 2.6 s); after
   that only the button under the finger has its label (the pill). The code agrees.
6. **The ring when the fan slides.** The ring goes with the fan's centre (`layoutFan` `ring`: the handle's x while docked, the fan's centre height), so it never covers a button. The code agrees.
7. **Esc and Paste on the outer arc.** Yes: Paste is the fifth button of the outer arc and Esc its last; the other keys stay in the key row. The code agrees.
8. **Long words.** Words of more than 15 characters are left out of the round (they stay due for the Learn page's own practice, `eligible`). Up to 14 characters the slots are on one line,
   15 characters use two balanced lines (8 + 7). The code agrees. (The prototype's own text said "over 14 characters use two lines" and "words of any length", before this decision.)
9. **A hint after a wrong tile.** Hard, not again (`gradeOf`). The code agrees.
10. **The bubble's height.** About 260px for a short word, with the phonetic row kept. The code agrees.
11. **"Another round".** No limit: it is offered while words are still due and the new-word allowance lets another queue read return words (it does not stop at the day's goal). The code agrees.
12. **The answer mode.** The existing `spell` (the answers go to `POST /api/learn/cards/:id/answer` with `mode: 'spell'`); no new mode. The Progress views cannot tell tiles from typing.
13. **A word skipped twice.** **Difference:** the prototype's note says it counts as "I don't know". The code (`MAX_SKIPS`, `skipCurrent`) lets the word **leave the round unanswered**: nothing is sent, the word
    stays due, and the end screen lists it as "Skipped" under "Practise again". Nothing was changed (it is gentler on the card's schedule); change it here and in the round model if the owner wants the other rule.
14. **The double buzz at the Strong setting.** The bubble never vibrates stronger than Medium (`capStrength`), so the buzz is not stronger than at Medium. On an iPhone the patterns are single ticks (not tried on a device).
15. **The text of the unavailable row.** **Difference:** the prototype's "Vibrate on keys" row in the Learn settings and its "Not available on this device" are not built. The strength is the device setting "Vibration on key taps"
    (Settings, Sound and vibration), which says "This device cannot vibrate" where the device cannot.

## Not built

What the prototype shows and the page does not have (a later person need not look for it):

- "Add words from this session" in the empty state (words from the person's own terminal sessions).
- "Free practice" in the empty state (practice with nothing due).
- The sound row of the prototype: the bubble has its own switch "Read the word aloud when it appears" and the speaker instead ("The speaker and the reading aloud").
- The "Vibrate on keys" row and the "Not available on this device" text in the Learn settings (the device setting in Sound and vibration is used, see question 15).
- "Skipped twice counts as I don't know" (the word leaves the round unanswered, see question 13).
- A separate small panel at the corner of the terminal for a computer with a mouse ("On a tablet or wide screen" of the prototype): the same bubble is used on every screen, reached through the handle.
- The collapse into the chip in a column of the multi-column view (a column does not hold the agent's state; the hand ways work there).
- The prototype's strip (A) and waiting sheet (C), which were not chosen.

## Not verified

The physical keyboard, the Tab loop, the end screen's focus, the arrows, the open shortcut Ctrl+Shift+S and the mouse drag (2026-12-14) were checked in headless Chromium on Linux-style key events only (the shortcut's non-clash list is from knowledge of the browsers' and operating systems' lists, not from trying it in a real Chrome on a Mac and on Windows; the focus ring was judged on 2x screenshots in headless Chromium, not on a real screen): not in a real Chrome with the real terminal and a real agent, not with a real input method (Chinese pinyin: composition is not taken by the code and checked only with synthetic `isComposing` events), not on a Mac layout (Option keys, other layouts, Caps Lock) and not with a real pen. On a real phone: the feel of the 500 ms long press that lifts the bubble and of the drag (the lift's tick and the raised look were checked in headless Chromium only), the feel of the tiles and the spin, the real vibration (headless Chromium only records `navigator.vibrate`; the iPhone app's and an iPhone's
switch tick for patterns are not tried), the voice of the speaker button and the automatic reading (a real phone's sound; the Android emulator is silent; the real `/api/learn/speech` audio inside the Android app's WebView; whether a real WebView lets the automatic play start without a tap, `mediaPlaybackRequiresUserGesture` was false there), and the look against a real screen (judged on 390 x 844 screenshots against the
prototype). Step 2, on a real phone with a real agent: that the activity state (`running`, a question, `done`) behaves as the headless script's feed does (the script drives the
page's activity feed, not a real Claude session): a flicker of `running` between two steps (covered by the 1 s grace), the moment of a finish (`done`, then seen and `idle`),
a long question screen against the chip's place (the chip sits 120 px above the handle's default place; a taller question box could reach it), the blue disc and the ring against
the real ball, and the feel of the tap on the handle. The same list is in `docs/HANDOFF.md`.
