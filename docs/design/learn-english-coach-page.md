# Learn English: the coach, the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The server side of the coach (the tools, the views,

**In this file:** Learn English coach, the page: the one continuous coach conversation behind the home entry (pages with `before`, the streamed answer with its status line, the usage caption, suggestions), the proposal cards (plan with Start; settings, cards, reminder, memory with Cancel, the action, Undo), "Remembered · Undo", the practice series (`learn-series.mjs`: exercises per step, misses back at the end, the header, the result), the menu and read-only Earlier chats, Learn settings > Coach (the Model choice translation service | Claude with its status line, memory and notes, the read switches, Save tokens, Reset the summary), the fallback to the old chat, tests.
> the storage, the HTTP API) is in [learn-english-coach.md](learn-english-coach.md); the rest of the Learn page in
> [learn-english-page.md](learn-english-page.md).

The English chat becomes ONE continuous conversation with a coach. The approved design is the board "English coach in chat" (frames 1, 2, 3, 3b,
3c, 3d, 4 and its explanation column). Code: `scripts/h5-shell/LearnCoach.jsx` (the view, the cards, the Coach settings group), the series runner
`SeriesSession` in `Learn.jsx`, the pure parts in `learn-coach.mjs` (stream lines, cards, divider, suggestions, usage, notes) and `learn-series.mjs`
(the practice series). Same content on a phone and a computer.

## Which chat opens

- `useCoachSupport` asks `GET /api/learn/coach?limit=1` once per page load: a 404 (an engine without the coach, also an HTML 404) keeps the Learn
  home and its old English chat (`#h5-learn-mode-chat` opens `ChatView`, "English chat on the page" in [learn-english-chat.md](learn-english-chat.md))
  unchanged; any other answer (also a network failure, which then shows the coach's own error with Try again) makes Learn the coach ("Learn is the
  coach" below). The local engine's `/info` has no capabilities on the page, so the route itself is the test. Until it answers, Learn shows only
  "Loading…" (`#h5-learn-loading`), never a home that turns into the coach.
- **Links into Learn** `/h5?learn=<name>`: `coach` (the coach's reminder in T-Attention) or a screen name of `screenView` (learn-coach.mjs: `mistakes`,
  `reports`, `progress`, `material`, `settings`, `how`, `review`, `practice`, `spell`, `dictation`, `fill`, `say`). `public/js/h5.js` takes it out of
  the address at start (like `openTerminal`) and calls `ui.actions.openLearn(name)` (`LEARN_VIEWS`), which sets the target of `state.app` (`{ id: 'learn', target: { view, seq } }`); Learn opens
  that view once and clears it. Its back returns to the coach (or the home without one). A practice mode the browser cannot run opens just Learn.
- **A company computer whose home is away** (`GET /coach` with `offline` or `home_older`): an info Alert "Your English coach is on a normal computer,
  which cannot be reached right now" (or "…needs an update first"), no starters, nothing can be sent. `translator: false` on the GET shows the
  translator notice at once.
- On an engine without the coach nothing changes: the home, its cards and its chat card with the count of chats.

## The conversation

- **Phone**: a Learn mode page with its app bar (back arrow, "English chat", the menu `#h5-learn-coach-more`), the conversation
  (`#h5-learn-coach[data-layout="phone"]`) and the input at the bottom. On a phone the input sits at the bottom of the window with the
  safe-area inset and the message list keeps at least 55% of a 390x844 window; the header's back arrow closes Learn (the bar is back).
  Only the coach does this: the old chat, the series and the other Learn pages keep the bar. **Computer**: the whole page right of the rail without
  padding and one title row: the panel's own "Learn English", with the coach's menu at its right end before the panel's close button (no second row for the chat), the messages in a 760px column. Listen is a button under the title row and is not in the menu too. (Where the chat is a pane beside the old home it keeps its own h6 title with the menu and `#h5-learn-back`.) No chats list, no New chat.
- **Pages**: `GET /api/learn/coach?limit=50`, newest page; scrolled to within 80px of the top with `has_more` it reads
  `?before=<at of the oldest>&limit=50` ("Loading earlier messages…") and keeps what was in view where it was. `tools_ok: false` shows the line below.
- **Messages**: the person's and her bubbles are the old chat's (`Bubble`: markdown-lite, `lang`, the `<<meta>>` guard); `meta.cards` give the
  "Add to my cards" chips as before. A `practice` message is a centred caption divider (`practiceLine`): "Spelling finished · 25 words · 8 min"
  (plan kinds `today_spelling`, `more_new_words`), "Practice finished · N words · M min" otherwise, "Stopped after 9 of 25" for `stopped`; the numbers
  are the result's `total` (the different cards the plan gave), `done` (of those, the cards answered) and `seconds` (at least 1 min).
- **Usage**: under an answer whose `meta.usage` (or the `done` line's `usage`) has `tool_rounds` > 0 or tokens, a caption "Looked at your data 3
  times", plus "3 calls · 18,400 tokens" when tokens are counted (`usageParts`). With more than one part it is one line of small grey text with
  only the first part and a small down arrow (`.h5-learn-coach-usage`, a button with `aria-expanded`); a tap shows the whole caption and a second
  tap folds it again. The tap area is 44px high without taking room (`::after`). A caption of one part is plain text.
- **Suggestions**: `meta.suggestions` of the newest answer (texts or `{ text }`, at most 4) as a strip of outlined chips right above the input
  (`#h5-learn-coach-next`, a group named "What next?", outside the message list; the first chip in the primary colour); a tap sends the text. On a
  phone one line that scrolls sideways (no wrap, scroll snap, no visible scrollbar); on a computer the chips wrap. 44px high for touch input,
  32px with a mouse. Only for the newest answer and not while one streams.
- **Empty**: "Your English coach", a line, and four starters that send at once ("Give me today's spelling practice", …).
- **Input**: "Reply or write more", multiline, at most 4,000 characters; Enter sends with a hardware keyboard or mouse (`enterSends`), the button
  on touch.

## Sending and the stream

`POST /api/learn/coach/send { text }` and `POST /api/learn/coach/practice-result` are read the same way (`streamCoach`, `coachLine`): `{ delta }`
grows her bubble (`data-streaming`); `{ type: 'status' }` shows "Looking at your answers…" (`#h5-learn-coach-status`) until the first delta;
`{ type: 'proposals' }` shows the cards (disabled until `done`); `{ type: 'remembered', note }` adds the Remembered line with Undo; `{ type: 'notice', text }`
(Claude chosen but the translation service answered) shows the sentence as a caption above her answer (`.h5-learn-coach-notice`, also from the stored
`meta.notice`); an answer by Claude ends its usage caption with "Answered by Claude" (`usage.engine`); `{ type: 'done' }`
(or `done: true`) carries `messages`, or `message` with `user` / `practice`, `tools` and `usage`. A question or result that `done` does not send
back stays as the page's own copy just before the answer; proposals, remembered notes and usage that came on the way are kept on the answer when
its meta lacks them. `tools: false` shows "This service cannot look up your data; she answers from a short summary." above the input. An error
line or a JSON error keeps the question (or the result divider) with an error Alert and Try again; 503 "Translation service not configured yet"
shows the translator notice (on load only when `can_answer` is false: with Claude chosen and usable no translator is needed). A plain JSON body (a company computer) is taken as `done`.

## The cards

- **Plan** (`proposalType` 'plan': kind `practice` or a plan kind, or `plan` / `steps`): one compact row (`.h5-learn-coach-plan-row`) of the icon
  of the plan kind, the title over one line "25 words · about 8 minutes" (the server's numbers, `planCaption`; both cut with an ellipsis) and the
  contained Start button (44px) at the right; under the row only what a plan has beyond that: for more than one step the numbered steps ("Spell each word", "Fill the gap inside a sentence",
  "Dictation", "A final retest of the words you missed again"), the notes. Start posts
  `plans/start { message_uid, proposal_id }`; `{ empty: true }`, no plan, or a plan this browser cannot run (only Dictation without speech) shows
  "Nothing left of this practice" on the card; else the series opens. The button stays usable (an old button reads the queue again).
- **Settings** ("SETTING": "New words a day: 10 → 15"; the from value is the card's `before`, else the learning settings now), **cards** ("ADD 6
  WORDS" with up to three chips and "+3"; "CHANGE N MEANINGS"; "REMOVE N CARDS" with the action in the error colour), **reminder** ("REMINDER IN
  T-ATTENTION": `Every day at 20:00 (Taipei time): "…". Tapping it opens this chat.`, weekdays named by the browser, the zone from the card's
  `time_zone` or the browser's) and **memory** ("NOTE TO REMEMBER"). Each has Cancel (text) and its action (contained: Change, Add all, Remove,
  Apply, Set it, Remember this). `proposals/:id/run { message_uid }` → the state "Changed" / "Added" / "Removed" / "Reminder set" / "Remembered",
  with Undo while the answer's `undo.token` lasts (at most 10 s, `undo.expires_at`); Undo posts `coach/undo { token }` → "Undone". Cancel posts
  `proposals/:id/cancel` → "Cancelled". After a settings or cards change the learning settings and the summary are read again.
- **Remembered**: "Remembered: job interview in March (until 31 Mar)" (`meta.remembered` of stored answers without Undo); for a note of this view
  Undo for 10 s: `coach/undo { token }` when the note carries `undo.token`, else `DELETE /coach/notes/:uid`; then "Removed from memory".

## The practice series

`SeriesSession` (Learn.jsx) runs the plan of `plans/start` (`{ id, steps: [{ mode, cards }] }`) in Learn's mode page (phone) or the right pane
(computer), with the existing exercises and `POST /cards/:id/answer` (grading, FSRS and counters unchanged). `learn-series.mjs`:

- **Exercise per card** (`seriesExercise`): `spell`, `review` (the step of a Review plan; title "Daily review") and `retest` spell a word, a sentence gets Fill the gap; `fill` takes a sentence, or a word
  inside its own `context` (the word is the gap, `exerciseCard` gives the exercise the sentence with `card.gap`; the answer stays the word card's),
  else the word is spelled; `dictation` only where the page can speak, else the step is left out. Build the sentence stays hidden.
- **Word practice**: the proposal labels direct spelling, sentence gaps or study followed by spelling. In a gap for a word card, the sentence is masked and the answer is graded against the word card. A card without usable context is spelled directly. The `study` step shows each word, meaning and available pronunciation before the spelling step. It advances with Next word or Start spelling and does not post an answer or count toward the graded result. The `direct_spell` step uses the letter-by-letter exercise without a sentence.
- **Misses come back** (`seriesAnswer`): a card missed outside the retest goes into the retest step when the plan has one (each card once; the
  server's retest card list is not used: the page decides from the answers); without a retest it is added once after the last step's items. A
  retest with nothing missed is skipped.
- **Header**: the exercise's title ("Spell the word", "Fill the gap", "Dictation", "Final retest"); on a phone one line with "Step 2 of 4 ·
  from your chat" in caption size and the counter "7 / 9" at the end ("from your chat" alone for a one-step plan), the back arrow named "Back to
  chat" (no separate "Back to chat when done" chip; "Compact practice on a phone" in [learn-spell-practice.md](learn-spell-practice.md)); on a
  computer "Step 2 of 4 · 7 / 9 · from your chat"; the progress bar counts completed preview items and answered exercises.
- **Leaving** (back arrow, the back button, Escape: `leaveView` in Learn calls `leave` of the series) during a question asks first, in the one dialog
  pattern: title "Stop here?", body "You are at 9 of 25. You can continue later from the coach.", the text buttons "Keep practising" then "Stop here"
  (both in the primary colour: nothing is destroyed; `#h5-learn-series-stop`). Keep practising stays; Stop here goes back to the coach with the series
  kept and sends nothing (no result, no model call). With nothing answered (the first item, no step passed) it leaves at once, with nothing to keep.
  A reload or a crash needs no question: the series is simply still there. When the server cannot keep it (a company computer whose home is away
  or older: the save fails) leaving ends the series as it did before (no question, the result posted with `stopped: true`).
- **The end** (the last question answered, or End it) returns to the coach with `{ kind: 'chat', result, planKind }`; the coach posts `practice-result` once
  (`seriesResult`: `plan_id`, `message_uid`, `proposal_id` and `kind` of the plan card, `series_id` of the kept series (the server removes it with the
  result), `steps: [{ mode, total, done, right }]` in items, `total` / `done` / `right` in different
  cards of the items the plan gave (a word asked in Spell and again in Fill the gap is one word; right: answered there and never wrong there),
  `missed: [{ en, typed }]` with the first wrong typing, `seconds`, `stopped: true` for End it) and shows its divider while her reply streams in. Her comment is
  asked only then: stepping out costs no model call.

## A series you can leave

The running series is kept on the server with the learning data ("A series you can leave" in [learn-english-coach.md](learn-english-coach.md)): `SeriesSession`
saves it with `PUT /api/learn/coach/series` after every answer and every passed study step (`seriesToStored` in learn-series.mjs: the plan's steps and
items, the answers so far, the position, the start; the cards as `{ kind, en }`, never an id), one save after the other (`saving`), and removes it by ending
(the result carries `series_id`). The coach reads `GET /api/learn/coach/series` when it opens (not when it opens with the result of a series: that result
ends it) and shows, between the Review / Listen row and the conversation (`#h5-learn-coach-series`), a card: "Spelling · 9 of 25" (`seriesTitle`
of the plan kind and the header's `at` / `of`), a progress line, "You stepped out. Your answers so far are kept.", "End it" (text) and "Continue"
(contained). Continue opens `{ kind: 'series', resume: run, seriesId, … }` at the next unanswered word; End it posts the result stopped (nothing answered:
`DELETE /coach/series?id=`). At most ONE unfinished series: Start on a plan card ends the kept one first (its result is sent without waiting for her answer,
`endDetached`), so the new series replaces it. The typed draft stays in the composer (shared draft). The time of a resumed series counts up to the last answer.

## Review and Listen, and Stop

- **Quick row** (`#h5-learn-coach-quick`, `QuickRow`): right under the app bar, before the conversation and the kept-series card, two outlined buttons:
  "Review · 18 due" (the due count of `data.summary`, the summary Learn already reads; "Daily review" while there is none) opens the Daily review screen
  (`screenView('review')`, its back returns to the coach) and "Listen" opens Listen (`open({ kind: 'listen' })`). Neither calls the model. The row does not
  scroll with the conversation; 44px high for touch. The More menu has no "Listen" entry: the button is its one place. The Chinese of "Review" cannot be the key of the Learn
  button ("Review" already means "to be reviewed" elsewhere), so the count-less button reads "Daily review".
- **Stop** (`#h5-learn-coach-stop`): while an answer streams (or her comment on a result) the composer's Send is replaced by an outlined round button with a square
  icon, `aria-label` and `title` "Stop". It aborts the request (`abort.current`); what she had written stays as her message with a "Stopped" caption
  (`meta.stopped`) and the person can write at once. With nothing streamed yet the question goes back into the composer (a moment later, so the tap that
  stopped does not send it again) and nothing is left in the conversation. The server keeps the same (see "Stop an answer" in learn-english-coach.md).

## Menu and Earlier chats

The menu (`#h5-learn-coach-menu`): "Reset the summary" (`POST /coach/summary/reset`, a notice), "Earlier chats", "Learn settings"
(`#h5-learn-coach-settings-open`: the whole Learn settings with the Coach group; back returns to the coach). Learn settings is the one manual way
in to a screen: it works while she cannot answer (no model set up, a company computer whose home is away). Nothing else is added to the menu. Earlier chats reuse the old chat view read-only: on a phone the list
(`{ kind: 'chats', readOnly }`, no New chat) and a chat (`{ kind: 'oldchat', uid }`: messages only, no input, no menu, back to the list); on a
computer the 260px list and the conversation in the pane ("Pick a chat to read it…", Close back to the coach).

## Coach settings

A group "Coach" in Learn settings, shown when the learning settings have `coach_memory` (a server with the coach): first "Model" (`#h5-learn-coach-engine`,
radio buttons saved at once, `coach_engine`): "Translation service (DeepSeek / GLM)" ("Fast. Uses the translation service set up in Settings.") and "Claude
(your Claude account)" ("Slower, and uses your Claude plan's quota. Works only on a computer where Claude Code is signed in; no API key needed. When Claude
cannot answer, the translation service answers if it is set up."), with a caption line under them (`#h5-learn-coach-claude-state`, `data-state`) from
`GET /coach?limit=1&claude=1` (`claudeState` in `learn-coach.mjs`): "Claude is ready on the computer that keeps your coach", "Checking Claude …", "Claude is
not signed in on this computer", "Claude Code is not installed on this computer", "Your Claude plan has reached its usage limit for now", or the home is
away; read again when the choice changes. Then "Remember things about me"
(`coach_memory`) and the notes (`GET /coach/notes`): tap a line to edit in place (Enter or leaving saves `PATCH { text }`, one line, at most 200
characters; Escape cancels), × deletes with Undo ("Note deleted · Undo" in its place; the `DELETE` goes after 10 s or when the settings close), "N of
40 notes. …"; "Let the coach read my learning answers" (`coach_read_answers`), "Let the coach read my journal and chats" (`coach_read_text`), "Save
tokens" (`coach_economy`, off by default: "A shorter memory of the conversation and at most 3 lookups per answer"), "Reset the summary"; under the
card "What she reads is sent to your translation service to write the answer." (with Claude: "What she reads is sent to Claude (Anthropic) with your Claude account to write the answer."). The switches save through `PUT /api/learn/settings` like the other
learning settings (shared, synced); the first three are on unless false.

## Tests

`test/learn-series.test.js` (the kept series on the server: the check, the merge rule, save / resume / end / replace / the age limit, the cards mapped to the engine's own, the result that ends it, two engines, a stopped answer kept) and the kept series of a company computer in `test/learn-sync.test.js`; `test/h5-learn-coach.test.js` (the series: exercises, steps, the retest, misses at the end, the stored form, the result; the stream lines, merging, the
cards, the divider, suggestions, Remembered, notes, usage) and `scripts/test-h5-learn-coach-browser.cjs` (390x844 touch; the Model choice, its 44px target, the Claude caption read with `claude=1` and again after choosing Claude, the privacy line, the notice line and "Answered by Claude"; with the checks of the compact layout: the message list at
least 55% of the window, the plan card in one row, the usage line opened by a tap, the chips in one line above the input; and 1440x900 against a
stub of the contract; Learn as only the coach (no home on either size, her back closes Learn, the coach filling the page at 1440x900); the
buttons of `open_screen` and the screens they open, whose back returns to her; the link `/h5?learn=progress`; the menu's Learn settings also while
her home is away; a company computer whose home is away; an engine without the coach keeps the home and the old chat), and end to end with the real server
`scripts/test-h5-learn-coach-e2e-browser.cjs` (see "Tests" in [learn-english-coach.md](learn-english-coach.md)). The old chat's own test (`scripts/test-h5-learn-chat-browser.cjs`) runs
against a stub without the coach route.

## Learn is the coach

When the engine has the coach (`coachOnly` in `Learn` of `scripts/h5-shell/Learn.jsx`), the Learn page is ONLY the coach, on a phone and a computer:
no home (no today card, practice modes, Mistakes, Ask card, Your material, Learn settings or How learning works buttons). Every way into Learn (the
rail (a phone's is in the drawer), a link) opens her. The view with nothing else open is `COACH_HOME` (`{ kind: 'chat' }`).

- **Phone**: she is the full-screen page (`#h5-learn[data-coach="only"]`, `CoachLearnPhone`; where the home is without her), and a screen she
  opens slides in over her as a second modal (`#h5-learn-mode`), so one back press (back.mjs) closes one layer: a screen returns to her
  (`leaveView`), then she closes Learn. Her header has ids of its own (`#h5-learn-coach-back`, `#h5-learn-coach-title`) because she stays drawn
  under a screen (which has `#h5-learn-back` and `#h5-learn-view-title`); `covered` says a screen lies over her.
- **Computer**: `#h5-learn[data-coach="only"]` right of the rail; she fills it (no 420px home column). A screen she opens takes her place in a
  scrolling pane (at most 880px wide, centred); its × (`#h5-learn-back`) and Escape return to her. Her own × and Escape close Learn.
- **The other screens** stay, without a manual entry: practice sessions (Daily review, Practice, Spell the word, Dictation, Fill the gap, Say it),
  Mistakes (with its reports), Progress, Your material, Learn settings and How learning works. They open only from her: a plan card's Start (the
  series), a button of `open_screen` under her answer, a link (the target of `state.app`), or the menu's Learn settings. Their back returns to her, never to a
  home.
- **A new weekly mistake report** (the summary's `new_report`, the home's line on an engine without the coach) is the same info Alert
  (`#h5-learn-new-report`, `NewReportLine`) under her newest message; View opens the report (`parent: { kind: 'chat' }`), and the notice goes once
  it is seen.
- An engine without the coach keeps the home exactly as before ("The Learn page" in [learn-english-page.md](learn-english-page.md)).

## Screens the coach opens

The server tool `open_screen({ screen })` ("Screens the coach opens" in [learn-english-coach.md](learn-english-coach.md)) puts the screen's name in
the answer's `meta.screens`. Under the answer (after the proposal cards) the page draws one outlined button per screen (`.h5-learn-coach-screens`,
`.h5-learn-coach-screen[data-screen]`): the screen's icon and name ("Mistakes", "Progress", "Your material", "Learn settings", "How learning works",
"Mistake reports", "Daily review", "Practice", or the mode's name), 44px high for touch input, 36px with a mouse. `screensOf` (learn-coach.mjs)
keeps each name once, at most 3, and leaves out a practice mode this browser cannot run (Dictation without speech output, Say it without a way to
hear the person). A tap opens the view of `screenView(name)` with `parent: { kind: 'chat' }`; the buttons stay on older answers. The "What next?"
chips are her suggestions: the prompt asks her to offer "Show my progress" / "Show my mistakes" now and then, which she answers with the button.

The coach input drops its bottom safe-area padding while it has the focus (`typing` in `LearnCoach.jsx`): the home indicator is under the system keyboard then, and the padding showed as an empty band between the input and the keyboard's accessory bar.
