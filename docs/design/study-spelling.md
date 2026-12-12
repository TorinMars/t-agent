# Study spelling: the study bubble of the mouse handle

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The handle and its long-press fan are in
> [page-terminal-mouse-ball.md](page-terminal-mouse-ball.md); the Learn deck, its queue, its answers and its settings are in [learn-english.md](learn-english.md)
> and [learn-english-page.md](learn-english-page.md); the haptics are in [key-haptics.md](key-haptics.md).

The owner's idea (2026-12-13): while the agent works, study English on the terminal page. A bubble next to the mouse handle shows the Chinese meaning and the
phonetic of a word from the Learn deck, one blank slot for each letter, and the word's own letters as tiles in a random order. Tapping the tiles spells the
word. Five words make a round. The design is the owner's approved prototype `pr-zsavhmjl0m` ("Study English while waiting", version 7).

**Step 1 (built): the study core, opened by hand.** The fan's Study button opens the bubble; everything in this file is that step. **Step 2 (not
built):** the bubble starts by itself after the agent has worked a while, collapses when the agent needs the person or finishes, and the ball shows a progress
ring. Step 2 only needs the seams named under "Seams for step 2"; none of it is in the code.

## The gate for new features

(The three questions of "The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md).) (1) Core or app? Neither: it is a function of the
**Learn app** and of the **handle**, not a new destination, so `lib/apps-registry.mjs` does not change. (2) A pinned place? No: it has no destination. (3) Where
is its setting? In **Learn settings**, Practice (the Learn app's own page), as the switch "Study with the handle". Data is on the server with a shared scope (the
Learn deck and the learning settings); text is in both languages; it is on the phone and the computer page.

## The entry

- The fan's column of the handle's own buttons has a fifth button, **Study mode** (top to bottom: Hide the handle, Move the handle, **Study mode**, Handle
  settings, Terminal keyboard; the teal "T-Agent's places" hue, the `learn` book icon). It is the handle's own button like Hide (not a page action: `FAN_RUN`
  has none; `MouseBall.jsx` `fanLift` opens the session).
- It is **left out of the fan, not greyed** (`fan-items.mjs`, `needs: 'study'`) while the Learn setting **Study with the handle** is off (the default) or
  the Learn app itself is off (`state.learnEnabled === false`). `fanEnv(ui, doc, { study })` takes the setting from the study session.
- The setting is `study_with_handle` (boolean, default false) of the learning settings (`STUDY_SETTINGS` in `services/learn.js`, part of `CHECKED_SETTINGS` and
  of `KEPT_SETTINGS`): **shared** like the other Learn settings (`system_state` key `learn_v1:<owner>`, synced over the service links with the learning
  settings; an older peer sends none and the value is kept). The Learn settings page shows it in Practice (`SwitchRow` `h5-learn-study-with-handle`, only
  when the server knows the field). After a save the Learn page dispatches the window event `h5-learn-settings` (`study-options.mjs`); the handle's session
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
  a finished word green, amber or red for good, hard, again; a word that left the round is an outline) and the counter "2 / 5" (the words finished plus one).
- A finished word shows its slots in green, the speaker button (the word is read only when it is tapped, with the voice the Learn settings chose, this device's
  or the server's: `createVoiceEngine`), "First try" when it applies, its grade and when it is due again; about 0.8 s later (`ADVANCE_MS`) the next word comes.
  There is no sleep in the tests: they wait for the state.
- **Skipping** (the wheel spun down): the word goes to the end of the round, nothing is sent, the counter and the dots do not change; a word skipped twice leaves
  the round unanswered (it stays due; the end screen lists it as "Skipped" under "Practise again"). **Back** (the wheel spun up): the previous word of this round,
  to look at it or to carry on with one that is not finished; a finished word is shown as it ended and never answered again.
- **The end screen**: "Round done", "N of M right on the first try", the dots by result, "Practise again" (the words that were not good, with the grade and
  "hint", and the skipped ones), "Next card due in ...", **Done** and, while words are still due and the allowance lets it (a new queue read), **Another round**
  (unlimited). **Nothing due** (the empty state): "Nothing due right now", "Next word in ...", and "5 more new words" (the Learn page's own rule: `POST
  /api/learn/new-words`, offered when the server counts the allowance and the deck has words) with Close.
- The round is **in memory only**: a reload starts a fresh one (the answers sent are safe). Closing the bubble keeps the round; opening it again carries on at the
  same word with its letters (a finished one moves on); a closed end or empty state is dropped.

## The bubble

`StudyBubble.jsx` (in the mouse ball's chunk): `role="dialog"` named "Study", on the notice material (`theme.notices`: surface, blur, border, shadow, the 16px
card radius), 322px wide with 12px padding (the 390px phone of the prototype), a small tail pointing at the handle's disc. About 260px tall for a short word.
It sits beside the handle on the side with more room, its lower part level with the disc, inside the free area of the handle (the visible terminal above the
bottom bar and the on-screen keyboard, so it follows the keyboard like the handle and the fan); where the area is too narrow it goes above the handle (below,
with no room above). Placement is `placeBubble` in `study-layout.mjs` (pure; `test/study-round-model.test.js`).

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

## The wheel and the ball while the bubble is open

(`MouseBall.jsx`.) A vertical drag on the handle **spins the bubble's wheel instead of scrolling the terminal**: one step for each 36px of travel, down skips the
word, up goes back; a tap on the handle (a short touch, no slide, before the long press) is the **hint**. Closing the bubble gives the scroll back. The long-press
fan, the ball and Escape work as before; Hiding the handle closes the bubble.

## Haptics

The same device setting as the keys, "Vibrate on keys" (Settings, Sound and vibration: `h5-key-haptics`), nothing new to set. `key-haptics.mjs` `capStrength` caps
the strength at Medium for the bubble even when the device is set to Strong. A right tile, the hint, a taken-back letter and a skip: one tick (`tick`: 8/15ms by
strength). A refused tile: the double buzz 20, 40, 20ms with the shake. A finished word: one 40ms pulse. A finished round: 30, 60, 30, 60, 60ms. Patterns go through
`key-feedback.mjs` `buzz(steps)` (Osk.jsx `keyBuzz`): one `navigator.vibrate(pattern)` where the device takes a pattern; where it can only tick (the iPhone app,
an iPhone's switch) every vibration step is one tick. A device that cannot vibrate plays nothing and Settings keeps saying "This device cannot vibrate".

## Structure and the seams for step 2

- `study-round-model.mjs`: **pure, plain data**: a word (`newWord`, `pressTile`, `hint`, `undo`, `giveUp`, `gradeOf`, `resultOf`) and a round (`newRound`,
  `skipCurrent`, `backCurrent`, `advance`, `progress`, `roundResult`). Every function returns a new state; the whole round can be put aside and brought back.
- `study-layout.mjs`: pure sizes and the place of the bubble. `study-session.mjs` (`createStudySession(deps)`): the one object that holds the round in memory,
  reads the queue, sends each answer, plays the haptics, keeps the timer of the pause, and tells its listeners (`subscribe`, `getState`); the network, timer,
  haptics and voice are handed in, so `test/study-session.test.js` drives it without a browser. `study-store.mjs`: the page's one session with the real parts.
  `StudyBubble.jsx` only draws a state.
- **Seams**: `open()` / `close()` keep the round (step 2 pauses and resumes by closing and opening, with the same word and its letters); `setAnchor` gives the
  handle's place (the ball's progress ring would read the same state); `getState().round` has the counters; nothing in the session knows what opened it, so an
  automatic start only calls `open()`. Nothing of step 2 (the trigger, the collapse on "needs you" or "finished", the ring, the sentence-source words) is built.

## Kept where

Nothing new in the browser (no `local-keys` entry): the round is in memory, the haptic strength is the existing device key, the handle's place and options are the
existing ones. The server: `study_with_handle` in `learn_v1:<owner>` (shared; "Learn" rows of [server-state-keys.md](server-state-keys.md)).

## Tests

`test/study-round-model.test.js` (tiles with hyphen, apostrophe, space, repeated letters and unicode; accepting and refusing tiles; the third wrong tile; the hint and
the grading table; skip and back; backspace; the round's counters and result; the slot sizes and the 15-character split; the tile rows; the place of the bubble),
`test/study-session.test.js` (the queue, the answer sent at once with its grade, the kept round, a skip sends nothing, the empty state, the haptic names),
`test/fan-model.test.js` (the fifth column button, left out when the setting is off), `test/learn.test.js` (the setting, `next_due_at`) and
`scripts/test-h5-study-browser.cjs` (390 x 844 with real touches and a mocked Learn API: opening from the fan, spelling, the wrong tile and the third wrong, hint,
backspace, "I don't know", the spin and the tap on the handle, a full round of five with the answers one by one and the end screen, fewer than five, nothing due,
the 15 and 14 character words, a hyphen, the keyboard open, the setting off; screenshots with `H5_SHOT_DIR`). `scripts/test-h5-fan-browser.cjs` covers the 13 + 5 buttons.

## Not verified

On a real phone: the feel of the tiles and the spin, the real vibration (headless Chromium only records `navigator.vibrate`; the iPhone app's and an iPhone's
switch tick for patterns are not tried), the voice of the speaker button, and the look against a real screen (judged on 390 x 844 screenshots against the
prototype). The prototype's other screens (the empty state's "Add words from this session" and "Free practice", the "Start after 15s" settings) belong to step 2.
