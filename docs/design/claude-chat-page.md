# Claude chat: the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The page side of Claude chat sessions: the session kind, the view (`scripts/h5-shell/chat/`), the reducer, the look, the side panel, requests, sending and queueing, images, phone differences, what is checked against the real server.

A session that runs Claude through the SDK on the server and is shown as a conversation instead of a terminal screen. The look is the owner's approved design "B, Quiet" of 2026-12-24 (a reading column, dense text, work folded into one line); its bottom is a chat's input box with two rows of facts under it since the owner's decision of 2026-12-25 (prototypes `pr-xmhqm8fhtl`, `pr-tto47m0a05`); it replaced the looser look of 2026-12-23, and there is no setting for the old one. The existing kind is called "Claude terminal", the new one "Claude chat". The server side (the SDK host and the `/chat` routes) has its own topic file.

## The session kind

- A row is `agent: 'claude'` with `ui: 'chat'`. Rows of an older engine never have `ui`.
- **One kind, two views** (the owner's decision, 2026-12-23: one "Claude session" and a switch between its views, no second kind of session to choose).
- **A new Claude session starts in the chat view** (the owner's decision, 2026-12-28: "default claude to the chat view", prototype `pr-zh1zmgyp1o`): New session (its Claude row says "Opens in chat") and "Start with" of the New task dialog ("Claude session (chat)"), on this engine and on a linked one with `terminal:claude-chat`; else it starts in the terminal, without an error. An earlier session continued and a fork are made as terminals (an earlier one then moves as below). Sessions made by programs (`tcli`, agents, schedules) are made as before.
- **An existing Claude session in the terminal moves to the chat when the person opens it**, once ("Existing sessions move to the chat" in claude-chat.md). The bar "Switched to the chat view automatically." offers "Switch to terminal" and a close button; it goes when another session is shown. A session that cannot move stays, with nothing said; one that runs in the background (`claude --bg`) also gets its control turned off with the reason. A switch back to the terminal stays on every device.
- Where a row's kind is named it says "Claude · Terminal" or "Claude · Chat" (`kindName` of `session-kind.mjs`). The glyph shows the view: the `message` icon in Claude's colour for a chat (drawn kind `claude-chat`). Recent entries carry `ui: 'chat'` (`page-state.js`, `recent-sessions.mjs`; the server's merge must keep the field) and follow a switch: one that went back to the terminal says `ui: 'terminal'`, stored and never drawn ("Switching between terminal and chat" in claude-chat.md).
- What needs a terminal screen is not there in the chat view: the function key row, both keyboard keys, the on-screen keyboard, the mouse handle and ball, the copy view, terminal search, the width button, and in menus Switch backend, Fork, Restart and browser workflows.

## One kind, two views

A session runs one way at a time (two views at once are not wanted: a terminal cannot be shared by two devices either). Code: `view-switch.mjs` (what to do), `ViewSwitch.jsx` (what is drawn, a chunk of its own), h5.js "the two views of one Claude session"; the server's side is "Switching between terminal and chat" in claude-chat.md.

- **The control.** In the session header of every Claude session (not the default terminal; shells and notebooks have none). On a computer two words, "Terminal | Chat", the current one selected (MUI ToggleButtonGroup, 28px), before the panel button and New session. It goes by the room that is really left: when the task's or the session's name would be cut, the two show as icons with titles, and the words come back once they fit. The two names share the room, both cut with an ellipsis and both with their whole text as title; the task's name keeps at least about 8 characters and the session's about 4 (a name of up to 8 characters stays whole). A Claude session's header under 700px leaves the device tag to the sidebar and the search icon to Ctrl or Cmd+K, shows Plan usage without its numbers and halves its gaps. On a phone it is one button that shows the view it switches to: in the terminal view the first key of the tool row, in the chat (which has no tool row) "Switch to terminal" in the header's More menu: one more button in the header left the session's name 105px at 390 and 81px at 360. The session's row menu and name menu have "Switch to chat" / "Switch to terminal".
- **Off with a reason.** A linked engine without `terminal:claude-chat-switch` ("<engine> needs an update first"), and after a refusal that will not change (`CHAT_SWITCH_UNSUPPORTED`, `CHAT_SWITCH_BACKGROUND`, `CHAT_SWITCH_FORK_PENDING`, `TASK_ARCHIVED`): the control is disabled and its title is the sentence.
- **An idle session** switches at once. While it runs (up to about 10 s) the session area shows "Switching to chat…" or "Switching to terminal…" with a progress indicator. A failure is said once and the session stays as it was.
- **A busy session** asks once ("Switch to chat now?"): what a running turn or a waiting request loses, and how many waiting messages go back into the input box. "Switch" sends `force: true`; the server then tells Claude to go on in the new view.
- **The server decides what is busy.** Every entry point sends the switch without `force`; the engine that holds the session refuses a busy one with 409 `CHAT_SESSION_BUSY` and `state`: `waiting`, `running`, `background` (the turn is over, its sub-agents, commands or monitors still run; with `subagents`, `shells`, `background`), `unknown` (the session's state cannot be read, which counts as busy) or null (only messages wait), and `queued` / `attached`. The page opens the question instead of an error; a linking engine passes these fields on. The page's activity data is not asked, so a page whose data is stale or missing still asks.
- **An older linked engine** (no `terminal:claude-chat-switch-gate`) may switch a session that only has background work, so the page asks by its own data unless it positively says idle (the engine's activity is loaded and lists the session as neither running nor waiting); with no data the question says that it cannot be told.
- **Waiting messages** come back in the answer (`returned`) and are put into the session's draft in order. The input box of a terminal holds no attachment, so their images and files are not carried; when a waiting message has one, the question says so ("without their attachments"), and it is asked even if no process runs.
- **Other devices** showing the session follow without a reload (close code 4011, the `switched` event, the row's `ui` in the list).

## One view on every device

The owner's decision, 2026-12-26, replacing the per-device memory of 2026-12-23 ("the computer remembers Terminal, the phone remembers Chat"): a computer and a phone show a session by the same rule. A terminal is a terminal on both and a chat is a chat on both.

- **What is shown.** The session as it runs (the row's `ui`, shared). Coming to it (selecting it, the page starting with it, the page coming to the foreground with it) reads the row again, so the page shows the view the session has now. Coming to the foreground switches nothing; opening it switches only a terminal session the server marks `chat_auto`.
- **What changes it.** A person's switch (the control in the header, the menus, the phone's buttons, `tcli session view`), or the one move to the chat at opening (above); either changes it for every device.
- **A change made elsewhere** is followed without a reload, with the bar "Switched to chat on another device." (or "terminal") and the way back, which is again the person's own switch.
- **Removed:** the view each browser remembered per session and its Settings choice "Claude sessions on this device open in" (with their three browser keys), the automatic switch, the bar "This session runs in the terminal view.", and the offer "Use chat on this phone?". A browser that still holds those keys keeps them unread.

## The two names

The owner's decision, 2026-12-23: the two kinds of session are **Terminal** and **Chat** (their Chinese words are in the dictionaries). A terminal session is the program in a
terminal; a chat session is the Claude Agent SDK with this page's own view. Where a noun is needed the page says "chat session" or "terminal session"; where the agent matters, a row names it first: "Claude · Terminal", "Claude · Chat". No other names
("SDK session" and such). Code identifiers, routes, capability names and file names keep `claude-chat` and `ui: 'chat'`. The switch actions of
a session are named "Switch to chat" and "Switch to terminal". The Learn app's chats with the coach are another thing and keep
their words.

## The view

- `h5.js` `showChat` puts a `div.h5-chat` into `#h5-terminal`; `chat/chat-mount.jsx` (a chunk of its own, `ui.loadChat`) draws into it. Nothing of it is in the first load; the composer's extra parts (`ChatComposer.jsx`) are a lazy part too.
- Files in `scripts/h5-shell/chat/`: `chat-state.mjs` (pure reducer and rows), `chat-format.mjs` (tool summaries and words), `chat-api.mjs` (requests, stream, controller), `chat-markdown.mjs`, `chat-rows.jsx`, `ChatList.jsx` (windowing), `ChatRequest.jsx`, `ChatPanel.jsx`, `ChatView.jsx`, `ChatStatusRow.jsx`, `Since.jsx`.
- The browser keeps no conversation state. No new storage key.

## Loading and the stream

- Snapshot, then the newest history page (cursors are message uuids), then `events?after=<last_seq>`. The stream is read with `fetch`, so the status is seen.
- A lost stream is opened again after 1 s, doubling to 30 s, with the last applied seq. An event with a seq already applied is ignored.
- **A short break is not said** (the owner's decision, 2026-12-28). "Reconnecting…", and the capsule "Not up to date" with Retry, show only when the connection has been away for more than 3 s (`AWAY_MS`, the view's `away` in `chat-api.mjs`); until then the page says what it said before. The time counts from the loss and goes on through failed attempts; a connection that is back ends it; while the page is hidden it does not count, and it starts when the page is shown again. A send that fails says so at once.
- **A full first screen.** The first history request has `fill=1` (the server then returns enough for a screen; an older engine ignores it). While the rows are fewer than 30 and the text is under 3000 characters, up to 3 older pages are read before the first draw, no longer than 2.5 s from the first history request. The first draw also waits (at most 2.5 s) for the code that draws Markdown, so that an answer never shows as its source first. Pressing a row asks for that code too.
- **Catching up is one change** (the owner's complaint, 2026-12-28: a session that was not looked at for long showed text that raced by). For a kept conversation, a page shown again after 3 s or more, a reconnect and a `reset`, the events are applied to the state and not drawn until the page has them all, then drawn once: at the newest message when the person was there, else with the row they looked at in place. It has them all when the last applied seq reaches the `last_seq` of a snapshot read at that moment, or at the stream's `{ "type": "caught-up", "last_seq": n }` (no `seq`; older engines never send it). After 5 s what is there is drawn and the rest follows as it comes. What the person does meanwhile (a message, an answer to a request) shows at once. A hiding shorter than 3 s asks for nothing and continues as before.
- **Far behind.** More than 300 events missed while the person was at the end are not replayed: the fresh snapshot and history page replace the conversation in one change and the stream starts after it. Further up, the replay runs silently, so that the place stays.
- A `reset` event keeps the old rows on the screen until the new conversation is read, which then replaces them in one change.
- Older history is asked for when the person reads up and the view is within 600px of the top; the row at the top keeps its place. By itself the list asks only when the view is not filled, and collects the pages into one change.
- Rows fade in only when at most 3 are new at once and the page is not catching up.
- While the page is hidden there is no stream; shown again it continues after the last event.
- Presence: `POST presence {visible, client}` when the view is shown or hidden and every 15 s while visible; when the page is left, with `keepalive`. `client` is one id per page load.
- 501 `CHAT_UNSUPPORTED` shows "This engine needs an update for chat sessions". 404 or `CHAT_NOT_CHAT` reads the task's sessions again.

## Coming back to a session

- A chat that was shown is kept in the page's memory (`chat/chat-cache.mjs`: the last 6, at most about 4 million characters, the least recently shown goes first; one larger than that is not kept). It is only a copy of server data: nothing is stored on the device and a reload starts empty.
- It is drawn in the frame of the click, at the place it was left (at the newest message if it was left there). Then the snapshot and the newest history page are read: events that continue the kept conversation are applied in place; a log that starts elsewhere (the engine restarted), another agent session or a record changed by a terminal replaces it.
- If catching up takes more than 300 ms while a kept conversation is shown, a small capsule "Updating…" stands at the bottom centre over the composer (role status, no spinner, no button). When it cannot be brought up to date (the read failed, or a second connection in a row), the kept text stays, the reconnecting goes on, and the capsule says "Not up to date" with Retry.
- **New since you were here** (the owner's request, 2026-12-28, prototype `pr-z3x113njaj`, which also shows the two capsules). The snapshot's `seen_at` (ms or null; older engines have none) is the time until which any page last showed the session. At the first complete draw of a visit a divider "New messages · N" stands before the first message, answer or step of the main conversation after it, N counted as the pill "Jump to latest" counts (messages and answers). It is fixed for the visit: what arrives later changes nothing, and leaving the session drops it. **Coming back after 60 s or more hidden** (a phone's app in the background) is a new visit, as returning to the session is: in the same single change as the missed messages the old divider and pill go and new ones come, from the `seen_at` of the snapshot read then, else (an older engine, or another device shows it now) from the time the page was hidden. A shorter hiding leaves them as they are. No divider when nothing is new, or when nothing older is there at all. While the divider is above the view, or in an older page that is not read (the count then has a "+"), a pill "N new messages" with an up arrow stands at the top; a tap reads the older pages if needed (at most 10), in one change, and brings the divider to the top. It goes once the divider was in view or a message was sent. A kept conversation of an engine without `seen_at` uses the time the view was left, in memory. Code: `new-since.mjs`.
- A conversation that is loading, unsupported, failed or switched is not kept, and a message whose send has no answer yet is not kept with it.
- The view's code is read in an idle moment once the task list shows a chat session. Pressing a chat's row, or resting the pointer on it for 150ms, asks for its snapshot and history; the answer is used once, only for that session, and not after 10s.
- A first visit shows the header and the bottom with the composer (with its draft) at once; only after 300ms three quiet bars stand where the conversation will be (no words; "Loading…" is their accessible name).

## Reducer rules

- `delta` events build a text or thinking block; the final `assistant` block of the same `message.id` replaces it in place (same row). `tool_input` deltas are ignored: the finished call draws its line.
- A tool call and its result are matched by `tool_use_id`. A `user` message with tool results is never a user message. A live `user` SDK message without results is ignored (what the person wrote comes as the `user` event).
- History: system reminders and command output are left out, a slash command shows as `/name args`, a continuation summary as "Context compacted". History goes in front; a block, call or message already there is not added twice.
- Sub-agent items (`parent_tool_use_id`) stand behind a line under their Agent call: shown while it runs, and afterwards when the line is opened.
- Two or more steps in a row (thoughts and calls) between two texts fold into one line; while the turn goes on and they are at its end they are one live block. Not folded: a sub-agent and its steps, the to-do list, a question, a plan.
- The calls of the to-do list (`TodoWrite`, `TaskCreate`, `TaskUpdate`, `TaskList`) of one turn are one card at the place of the first of them; the newest card shows the session's list (`todos`), an earlier one the last `TodoWrite` of its turn.
- The session's `todos`, `tasks` and `usage` come with the snapshot and as events of those names.
- A turn that is no longer running leaves nothing marked as running.
- One line each: a failed `result` (error colour; Claude Code's `[ede_diagnostic]` lines are never shown), an interrupted turn (a `result` marked `stopped_by_person`, or the transcript's "[Request interrupted" entry, as one dim "Interrupted"), `compact_boundary` (a divider), a rate limit that is refused (a warning that the limit is close is no line: the rows under the box say it), `auth_status` with an error, an API retry (the line is updated, not repeated), a refusal. Unknown types are ignored.
- The end of a background task is one line in the conversation (never the person's message, see "Background results" in claude-chat-background.md): Claude Code's `<summary>`, else "Background task finished", "… failed" (error colour) or "… stopped", is the text of its note. The live event of a sub-agent can carry its report as `summary`: the note then says `Agent "<description>" finished` (`failed`, `was stopped`), with the description of the call, else of the task record, and the general words without one; never the report. A command's or monitor's end keeps Claude Code's sentence. The report may be read in the panel's opened card and as the sub-agent's result, without the "[harness: subagent output matched …]" note Claude Code can put at its start. History makes it from the notice entry ("History" in claude-chat.md); live it comes from the `system` `task_notification` event while no turn runs, the same moments at which history has such an entry. Ends of what a sub-agent started have none, and neither has a command that was not sent to the background: its `summary` is the command itself, not a sentence (`foregroundCommand` in `chat-state.mjs`).
- History also reads a `!` command of the terminal (`<bash-input>`) as `! command`, leaves out its output, and takes the `<pasted_content>` tags off the person's pasted text.

## Background results

In [claude-chat-background.md](claude-chat-background.md): a turn that a background result started, and how results in a row are grouped.

## The look

The sizes, surfaces and radii are the theme's: the `chat` and `chatMono` type variants and `theme.chat` (`theme.mjs`).

- A reading column, at most 760px, in the middle of the session area; 16px at the sides (12px in touch input mode). The text is the size of the terminal's, 13px with a pointer and 12px in touch input mode (the owner's request, 2026-12-26; `CHAT_SIZE`, the numbers of `terminalFontSize` in `h5.js`), on 1.5; 8px between paragraphs, list items tight. Code blocks, tool lines and paths are that size too, on a 20px line; inline code is 12px; step rows, notes, tables and other secondary text are 12px.
- The person's message: a small block (8px radius) on the right, at most 85% of the column, its time at its left. No row of actions under it.
- An answer: plain text on the left, no bubble and no avatar. Headings bold, at most 2px over the text (h1 by 2px, the others by 1px); tables with lines between rows only; a code block is a card with the language and Copy in its header. Inline code is tinted, without a grey block. A piece of 36 characters or more (`LONG_CODE` in chat-markdown.mjs) has, on a phone, its own line that scrolls sideways, and the punctuation that follows it is left out there.
- **Actions of a message** (nothing keeps room for an invisible button). With a pointer, Rewind, Fork and Copy of the person's message (docs/design/claude-chat-history.md) stand at the left of its time on hover or focus, and Copy and Translate of an older answer float over its corner. In touch input mode a tap or a long press on the person's block or on an older answer opens its actions (a bottom sheet for the person's message: Rewind, Fork, Copy; a small menu for an answer: Copy and Translate); Escape closes it. A copy says "Copied".
- Under the very last answer of a finished turn: Copy (the turn's text), Reading help (the book icon), Retry (sends the person's previous message again), Whole translation (the translate icon, with reading help on or off) and, when the server gives `usage.last_turn`, "Took 34s · 12.4k tokens · $0.09". All are icon buttons; in touch input mode they are 32px wide and 44px high, the touch target rule for icon buttons side by side (`SIDE_BY_SIDE` in `theme.mjs`); the Copy icon is on the answer's left edge and what the turn took is at the right end of the row. Retry acts at once.
- **Steps.** What Claude did: a thought, a call (icon, verb, subject, lines and time; a path opens the file viewer), each a 32px row in the normal font. Finished steps of a turn are one line, "2 steps · 18s", with the kinds (Thought, Run, Read), opened in place. While the turn goes on, the steps at its end are one live block: the last four, and "N earlier steps" above them. The folded line and the live block are one touch target each; in an opened group the rows are 44px in touch input mode. A sub-agent ("Sub-agent · Explore: … · 3 steps, 21s", with a small button at its end that opens the panel at that task) is a row of its own. A failed call is in the error colour with its first lines; a fold with a failed call is marked.
- Opened call: what the input says, in words, then the output (`toolDetail` in chat-format.mjs), in a boxed area; 40 lines, then "Show more". Edit and Write: the removed and added lines. Raw JSON only for a tool the page does not know.
- The to-do list is a card: "To-dos 2/4", a progress bar, and, closed, the item being worked on.
- A running time ticks (`Since.jsx`): one timer for the view, only while such a time is drawn; it changes the text and nothing else.
- **View changes.** Under the last answer of a finished turn whose edits (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`, sub-agents' included) changed files: a row with the number of files and the lines added and removed by those edits. Opened, one line per file; a tap opens it in the Editor, with its changes against git when git reports any (a file outside the Editor's folder opens in the file viewer). A turn that also ran commands says "Some changes may not be listed".
- Every time span is worded by one function (`duration` in chat-format.mjs): seconds under a minute, then minutes and seconds, then hours and minutes, translated by the dictionaries.
- Only new rows at the end fade in; streamed text is appended without motion.

## Reading help

The owner reads Claude's English replies to learn English. The whole translation alone made them stop reading the English ("this translation does not improve my reading ability", 2026-12-28), so help comes in steps, the smallest first: the words above the person's level are marked, a tap on a word shows its meaning, one more tap shows the Chinese of that sentence, and the whole translation is the last step (offered without the others too: the owner's request, 2026-12-29) (approved prototype `pr-a2jyryjp7t`, variant A). Code: `chat/reading-help.mjs` (pure), `chat/reading-help-dom.mjs`, `chat/ReadingHelp.jsx`, `chat/ChatTranslation.jsx`; the numbers are `theme.chat.help`.

- **Where.** Wherever Copy of an answer is offered (a finished turn whose text has a Latin letter outside its code blocks): an icon button "Reading help" in the row under the very last answer (pressed while on), an icon in the floating group of an older answer (a pointer), an item in its tap menu (touch). "Whole translation" stands in the same places, with reading help on or off (an icon button after Retry in the row, a second icon, a second menu item); turning reading help on or off does not change it.
- **Marks.** Turning it on sends the turn's text (fenced code blocks left out) to `POST /api/learn/reading-help` ("Reading help: the words of a reply" in [learn-english.md](learn-english.md)), in pieces of at most 1,500 characters cut as the translation's (at paragraph ends), up to 3 at a time, each drawn as soon as it is answered. A word is marked once, at its first piece, and a whole reply has at most 40 marks, each piece its share (the first in text order), so no mark goes away when another piece arrives. Each returned word gets a dotted underline inside its `sentence`, in every answer row of the turn. The sentence (Markdown source) is found in the drawn text by its letters and digits alone (`placeItems`). The underlines and tints are boxes of the page's own, drawn behind the text from the rectangles of DOM ranges (`Marks`): the answer's DOM is React's and is never edited, nothing moves, and copying, links and the code blocks' buttons are untouched. They are measured again when the answer changes size or content.
- **The dim line** (12px): under the actions of the last answer, in room that is kept free even while off; under the text of an older answer while on. "Marking words…", "Tap a word you do not know · B1 · 6 marked", "No words above your level (B1) · tap any word", after lookups "2 words saved to Learn" with "Open Learn" (the Learn app, `openApp`). "Marking words…" stays until every piece is answered. A failure shows the service's words with Retry (which asks only for the pieces that failed; the marks of the others stay), and the help stays on (words can still be tapped); with no translator set up, the translation's line with "Open settings".
- **A click on a word** with a pointer, while on (a tap follows [claude-chat-tap-translate.md](claude-chat-tap-translate.md)): any English word of the answer's own text outside code, links, file links and buttons. A press over 600ms or moved over 8px is selecting. A marked word shows its meaning at once; another is asked of `POST /api/translate/word` with its sentence ("Looking up…"), with "Base form:" when it differs. The popover (`.h5-chat-word`, at most 300px) is 8px from the screen's edges, above the word's line with an 8px gap, below only without room above; with "Sentence in Chinese" (`POST /api/translate/zh`) shown it stays clear of the whole sentence, which is tinted. It closes by a tap outside, Escape, the system's Back, the word scrolling away or the answer being drawn again; a tap on another word moves it. To touch, a tap on a word of an older answer opens no tap menu; a tap elsewhere on it does. A looked-up word keeps a solid underline.
- **Saving.** When a meaning is shown, the page posts the word card (`POST /api/learn/cards`, `source: 'lookup'`, the sentence as `context`, at most 300 characters), once per word and page load. "Saved to Learn" and the count appear only when the server kept it (200 with a card, or 202 queued); with collecting off or on a failure nothing is said.
- **The whole translation** stands under the reply's text and the original stays: a 2px rule in the primary colour, "Chinese translation · Machine translation; the original counts", then **one Chinese line a sentence**, in the order of the English (the owner's request, 2026-12-28, prototypes `pr-srtwa9ch2o` and `pr-2jz7b3dsfl`, variant A): paragraphs 8px apart, list items with their bullet or number, headings bold, a table as it is drawn, each code block one dim line, "Code block not translated". Code: `chat/LineTranslation.jsx`, `chat/line-pairs.mjs` (pure), `services/translate-lines.js`.
  - **Where the pairs come from** (the server, never guessed on the page): the page cuts the reply's text (code blocks left out) at block ends into pieces of about 1,500 characters (`partsOf`) and posts each to `POST /api/translate/zh-lines`, at most 3 at a time; each is drawn when it is answered, and a failed one does not hide the others (Retry asks only for what is missing). The server cuts a piece into blocks and sentences (`sentenceSpans`, the split the words of reading help use), numbers the sentences with a Latin letter and asks the model for `{ n, zh }` (JSON, no reasoning where it can be turned off, at most 8,000 tokens). A block whose numbers do not come back exactly once is translated as one whole and paired with its whole English; a number that was not asked, or an answer that stops short with no gap (sentences joined and renumbered), makes every block of the piece whole. A table is always asked whole and is not paired. The answer is `{ blocks: [{ kind, sentences: [{ en, zh, pair }] }] }`. A linked engine of an earlier version has no such route: each block is then asked of its `/translate/zh` (one line a block). Without a translator the answer is the 409 of `/translate/zh`.
  - **Pointing** (a pointer): a Chinese line and its English sentence are tinted together (`theme.chat.help.pair`), from either side; a click does not pin. **Touch input mode**: a tap sets the pair, a second tap or a tap elsewhere clears it (on an older answer a tap on a sentence opens no tap menu). The open word popover keeps its sentence lit, stays clear of it and has no "Sentence in Chinese" (also while the translation is shown). The English is a box behind the text from DOM ranges (`SentenceLight`), as the marks are: the answer's DOM is not edited and nothing moves; a sentence that is not found in the drawn text has no tint. When the partner is outside the visible conversation, a 22px dim line at that edge says where it is ("↑ The English is above"); nothing scrolls by itself. While reading help is on, the dim line under the reply says "Point at a sentence to light its pair" / "Tap a sentence to light its pair".
  - While it runs the button is a progress circle and a dim line says "Translating…". A failure is one line with the service's words and Retry. Translations are kept in memory only, so there is no older stored form.
- **Off** hides the marks and the popover; the translation is shown and hidden by its own button only. What was fetched (marks, meanings, looked-up words, sentences, the translation) is **kept** in memory while the page is open, by the turn's key and text: showing again and leaving the session ask nothing again. Nothing goes into browser storage.
- Checked by `test/claude-chat-reading-help.test.js`, `test/claude-chat-translate.test.js`, `test/claude-chat-line-translation.test.js`, `scripts/test-h5-chat-reading-help-browser.cjs` and `scripts/test-h5-chat-lines-browser.cjs`.

## English learning mode

The owner's request of 2026-12-28: "With this English learning mode on, the sentences I send should also be checked: show me whether my expression is right and give me a correct, idiomatic American expression. I can then go on asking about that sentence: its content, grammar, words. For the agent's replies, find a way to discuss a sentence's grammar and words too." Built from the approved prototypes pr-yx3trsiwtv (phone) and pr-xwd6zoryj4 (computer). **An English coach answers** (the translation / Learn model), never the Claude session: nothing of it is sent to Claude, so the session's work and context are not touched. The server side is in [learn-english.md](learn-english.md).

- **The switch** "English learning mode", off by default, one for the person on every device (`h5-learn-mode` in the shared page state; a change elsewhere shows without a reload). It is a row of the More menu of a session shown in the chat view (the menu stays open) and of the Learn settings (`LearnModeRow.jsx`), and `learn.english-mode` of `tcli settings`. Where Learn is not available (the app off, or English learning off) the row is not shown and the mode counts as off. It belongs to the Learn app: no pinned place, and off by default because each message and each reply costs a model call.
- **Replies.** The newest finished turn of the shown session gets reading help turned on without a press, once, when it is shown and the page is visible; the button shows pressed and still turns it off, and a reply turned off stays off while the page is open. Older turns keep their button.
- **My message** (`chat/learn-mode-model.mjs`, `checkText`). After a send, never delaying or changing it, what the person typed goes to `POST /api/learn/writing-check` when it has an English sentence (three or more English words outside fenced code) or is written in Chinese, is not a slash or `!` command and is at most 2000 characters without its fenced blocks; quote lines at the start are left out. A message whose English came from "Translate and send" is not checked. A conversation that is opened asks `writing-check/find` once for its newest 50 messages of the person. A message without a check has "Check my English" among its actions (the menu for touch, the actions for a pointer), a Chinese one "Say it in English" in the same place.
- **A message written in Chinese** (the owner's request, 2026-12-31: "In English learning mode, a message I send that is all Chinese should be translated too"). The line is `needsTranslation` in `lib/learn-sentence.js`, shared with the server: Chinese characters outside code and links, and no three English words in one stretch. English names among Chinese words ("commit", "push", "main") are no sentence, so such a message is said in English; a message with an English sentence keeps the check, also with Chinese in it.
- **The check** (`chat/CheckBlock.jsx`) stands under the message: no bubble or card, 12px text, a 2px rule at the left, at most 92% of the column. "A more natural way to say it" with the better sentence (changed parts in the primary tint), "Changes: 3", "Explain" (the changes in place, one line each: written, better, reason) and "Ask about it"; or "Correct English" with "Ask about it" and "You could also say: ..." when there is another way. A Chinese message has the same block with "In English", one natural American English version of the whole message and "Ask about it" (no "Changes", no "Explain"). While it runs, and on a refusal or a failure, nothing is shown (a failure of "Check my English" or "Say it in English" shows a notice, because the person asked). Checks are kept in memory by the message's text; nothing is stored in the browser.
- **The discussion** (`chat/ChatDiscuss.jsx`) is about one sentence, mine or a reply's: the line "Answered by the English coach, not sent to Claude", the sentence, the thread (the question in a small block, the answer as plain text with bold and line breaks, streamed), quick questions (not "Why this change" for a translation: nothing was changed) and the input box; one question at a time, Enter sends. On a phone, a narrow page and in touch input mode it is the shared `BottomSheet` at 70% of the height; on a computer it is the side panel of the chat (320px, closed by its button or Escape), in the place of the background tasks' panel, which comes back when it closes, and the sentence of a reply is highlighted meanwhile. A failure is one line with Retry; without a model it is the translation line with "Open settings". The threads are kept on the server (`GET /api/learn/sentence-ask`), and the button that opens one shows the count, "Ask about it (2)".
- **A word of a reply.** With the mode on, the popover of reading help has "Ask about it" beside "Sentence in Chinese": the same discussion, with the word and its paragraph.
- **Look**: `theme.chat.learn`.
- Checked by `test/claude-chat-learn-mode.test.js` and `scripts/test-h5-chat-learn-mode-browser.cjs`.

"The input box and the rows under it" and "The composer" are in [claude-chat-composer.md](claude-chat-composer.md).

## The status line

The classic composer's (the switch off); its parts are in the rows under the input box otherwise, and the menus of the selector and the mode are the same in both. One line above the composer, after the queue and before a request card (`chat/ChatStatusRow.jsx`, `.h5-chat-statusrow`; 29px: a hairline and 28px; no surface). At the left what goes on now (`.h5-chat-status`): "Working… 22s" (also "Starting…"), the sub-agents and background tasks at work ("2 subagents working · 1 background task running"), waiting for permission, an answer or a plan, stopped with "Continue", reconnecting, an error (which may take more lines). While such tasks run a tap opens the panel (on a phone a tap always does). When nothing goes on, the working folder (a tap opens its documents) and the git branch of it. At the right: "Limit 78%" near the usage limit (from 80% of the plan, or when Claude Code warned; a tap opens the plan usage; on a computer only when the header has no figure), a ring of the context used (computer), the selector (on a phone the model's name without the effort) and the mode (on a phone only when it is not the default one). The 28px controls take a finger on 44px: the area reaches 16px above them, over the gap under the list, and none below, where the composer is.

What a narrow line shortens first (`statusShape` in chat-format.mjs, by the line's own width): the branch to its icon, the model to its name without the remark in brackets ("Sonnet 5.6 (1M context)" to "Sonnet 5.6"; the version stays). When the parts still do not fit, `fitStatus` measures them and gives them up one by one, never wrapping or overlapping: first the model (then "Model and effort" in the header's More menu), then the words of the mode (its shield icon stays, the words in its label and title), then the running time. What goes on and the usage warning stay. The folder is shown by its own name, the last part of its path (`folderName`; a long one is cut at its end); the title and the label have the whole path, with `~` for the home folder.

**The selector** (`scripts/h5-shell/chat/ChatModelMenu.jsx`): plain words, the model's name and then the effort in the secondary colour. Its menu is a popover on a computer and a bottom sheet on a phone. It has one row per model, two lines each (the name; the description of `info.models`, translated when it is a known one), with a check on the current one; a divider; "Effort" with the current level and a chevron; and, when there are other models, a divider and "More models". The first list is `#h5-chat-model`. During a turn a quiet first line says "Applies from the next answer". The context use is not in this menu.
- **The menu stays open** (the owner's report, 2026-12-28): a choice of a model or an effort, also in Effort's or More models' own list, applies at once and leaves the menu as it is, the check on the new choice and the Effort row with the value that goes with the model, so the effort can be chosen next. It closes with "Done" (`#h5-chat-model-done`, a text button at the bottom that stays in reach while the list scrolls; in Chinese it has its own key, `Done{1}`, because "Done" alone is the state of a finished task), a press elsewhere, or Escape. The permission modes are a menu of their own and still close on a choice.
- **Favourite combinations** (the owner's request, 2026-12-31): over the model rows, on a computer and a phone (not over Effort's or More models' own list), one row of three equal outlined buttons (`h5-chat-favourites`; 32px, 44px to touch, `theme.chat.favourites`), each a model and an effort, such as "Fable · Max": the model's name without version or bracket remark, then the effort; the whole text in the title and the label. The one that is the session's model and effort has the primary colour and `aria-pressed`. A tap applies both in one `chatSettings` call and, unlike a single choice, closes the menu. An empty slot shows the plus icon and opens the editor. The stored model is found in the session's list by id, else (not in a provider's session) by family; a model not listed leaves the button off, with the reason in its title. The effort is sent only when that model has the level. "Edit favourites" at the left of the menu's foot closes the menu and opens the dialog "Favourite combinations": a model select ("Empty" first, then the session's models) and an effort select for each slot, Cancel and Save. Save writes only the rows that changed, so a stored model this session does not list is kept. The three slots are the shared page state keys `h5-chat-combo-1` to `-3` (a JSON text `{ model, effort }`, an empty model for an emptied slot); a slot never set holds Fable with Max, Sonnet with High, and nothing, without writing it. `tcli settings` has them as `sessions.favourite-1` to `-3`. Rules: `chat/chat-favourites.mjs` (`test/chat-favourites.test.js`); view: `chat/ChatFavourites.jsx`.
- **Only the words that were pressed react** (the same report: the whole lower part was tinted). Every control of the two rows is the box of its own ripple (`position: relative`; a static one let the ripple, in the model's yellow, cover the whole bottom area). With a pointer a press on the model or the mode leaves the focus in the draft (`preventDefault` on `mousedown`), and the menu gives it back there; a box that had the focus keeps two rows and its lit border while such a menu is open (`data-lit`, `chat-box-rows.mjs`).

- Which models are rows (`modelMenu` in `chat/chat-format.mjs`): the first listed model of each family (the word after an optional `claude-`), ordered fable, opus, sonnet, haiku, then other families as listed; an entry `default` stays first. Before Claude Code has listed its models on this engine, the rows are the stand-in list Fable, Opus, Sonnet, Haiku ("models" in `docs/design/claude-chat.md`). Every other model is under More models, as listed; the current one of those is also the last row of the first list. With no list the first list has the line "This provider chooses its model itself".
- The name carries its version, on the button and in every row (`modelName`, `modelLabel`): Claude Code often names a model by its family only, so the version goes in after that word ("Opus" to "Opus 5.6"). It comes from `resolved`, else the entry's own full id, else (the current entry only) the full id the process reported in `info.model`, else the description when it names the family with a number. A name that has a version, or does not have the family word, stays; when no version is known there is none (the stand-in list before Claude Code has answered).
- `default` on the button is named by the full id it stands for ("Opus 5.6") when that is known, else by its own name; its row in the menu always keeps its own name.
- The current model is matched by its id, then by `resolved`, then by either without a date, then by family.
- A row's list (`#h5-chat-submenu`) is on a computer a second surface beside the row (to the right when there is room, else to the left), opened by a click, by resting the pointer on the row, or by the Right arrow or Enter; Left arrow or Escape closes it alone and gives the focus back to the row. On a phone it takes the first list's place in the sheet, under a back arrow and its title; Back (and Escape) returns to the first list. There is never a sheet over a sheet.
- A provider session (a list marked `provider`): every model of the provider is a row of the first list, none under More models, and the effort levels are the current model's ("Models and effort of a provider session" in [agent-backends.md](agent-backends.md)).
- Effort (`#h5-chat-effort`): the levels of the current model; a model without levels, or the provider list of an older engine, leaves the row disabled with the reason as its second line.

**The mode** (`#h5-chat-mode`): the current mode's short name; a tap opens a small menu (a sheet on a phone) with every mode and a line saying what it means; Skip permissions in the error colour, and listed only when allowed.

An empty chat shows a greeting by the time of day, the bottom (the input box with the rows under it, or the composer) in the middle of the area and, under it, up to four of the saved commands used last (none used: no chips).

## The side panel

The owner's decision, 2026-12-28 (prototype `pr-9hq99wrsm5`): the background tasks are listed here, on a computer and a phone, and nowhere under the input box.

- **On a computer** the header's panel button, the count under the box, the status line or the arrow of a sub-agent's line in an answer opens it: 320px at the right, and the session area gets narrower (`html[data-chat-panel]`). When less than 640px (`theme.chat.sideRoom`) would be left for the conversation it lies over it instead, from under the session header, with a shadow, and nothing of the conversation moves. It opens only by a click, stays open (across sessions and reloads), and this device remembers it (`h5-activity-panel`). The focus goes to its first control when the person opens it and back to the button that opened it when it closes; Escape closes it when the focus is in it, or when nothing else takes the key (no dialog, menu or small surface open, no field or terminal focused).
- **On a phone** (under 900px) it is a panel from the right over a 32% scrim, 320px wide and at most the screen less 56px; it starts closed. The count opens it, and so does a swipe to the left that starts 24 to 64px inside the right edge (`chat/panel-swipe.mjs`), with the finger moving it as it moves the task drawer. The swipe does not start on the Recent row, the mouse handle, the floating window, something that scrolls sideways (a code block), a focused field, selected text, or under a dialog, sheet or menu. It closes by its button, the scrim, a swipe to the right and Back. A chat shown inside another page has this panel too, without the swipe.

Two tabs: To-dos, and Background tasks, which holds the sub-agents and the background commands (`taskList` in chat-format.mjs, which the status line counts too):

- "Running N" and the tab's number count the background tasks only (`inBackground`), the same number as under the input box: there is one count of them everywhere (the owner's complaint about two different counts, 2026-12-28). The other running ones, what the turn itself waits for (a sub-agent, or a command the SDK does not mark as background), stand directly below under "In this turn", without a count (`panelGroups`). A heading with nothing under it is not drawn.
- "Stop all tasks", in the first of those headings, when something can be stopped: it stops the running ones of both groups and asks first (Cancel first), naming their number, since it cannot be undone.
- A running one takes two lines, between 1px rules: its type (`shell`, `monitor`, a sub-agent's own type, `workflow`), the time it has run and Stop; then what it does (a sub-agent's description, or the command's) and, for a sub-agent or workflow, its tokens ("\u2193 315.2k"; shells and monitors have none). A tap opens it in place: a sub-agent's type, tokens and steps; a command's line, its summary and its last output lines, read again every 3s while it runs (only while it is opened and the page is visible; an engine that has none before the end is asked three times).
- **A command that says its progress** ("Progress of a long command" in [claude-chat.md](claude-chat.md); the owner's decision, 2026-12-28, prototypes `pr-3ihtw05phx` and `pr-ou5czwsm94`): a running one has under its two lines a 4px linear progress bar (`theme.chat.progress`) and "363 / 875 · 1 of them failed · About 6 min left"; after 3 minutes without a report the bar stays and the line says "No update for N min". Opened, it lists the failed items and what has run for over a minute, at once while it runs; where the command sends its output to a file it says so instead of "No output yet". A finished one keeps a second line with the count and the failures, or "All passed". Under the input box, after the counts, the first reporting background task is said as "Tests 41%" (the label of the report, the percentage), inside the same button: still two rows.
- Checked by `test/task-progress.test.js`, `test/chat-task-rows.test.js` (the server's fields and the count), `test/claude-chat-phase2.test.js` (the host) and `scripts/test-h5-chat-row-browser.cjs` (390, 360 and 320px touch, 1440 and 1280px).
- "Finished": the others, newest first, one line each with their state and time.
- Stop is there only when the engine says it can stop tasks (`info.stop_task`) and the task is one the server knows.

## Windowing

The list is plain: rows in normal flow, so every height is exact and scrolling is the browser's own (`ChatList.jsx` holds all of it; the rows' look is
`chat-rows.jsx`). At most 400 rows from the end are drawn while the end is followed; reading up adds 200 at a time, then asks for older history.
A step up leaves the end at once and coming down to it takes it up again; opening or closing a line keeps what is on the screen where it is, also at the end; scrolled up, a "Jump to latest" pill stands in the middle above the composer, with the number of messages that came since. The pill is over everything in the conversation and always takes its tap (the list is a stacking context of its own: a message's actions, with the date before the time on another day, pass under it). The row at the top of the view stays
put when something above it changes: by the browser's scroll anchoring where it has it, else (WebKit) by one correction before the paint. The position
is never written during a finger or a fling otherwise. `scripts/test-h5-claude-chat-scroll-browser.cjs` measures all of this on about 500 rows.

`scripts/test-h5-claude-chat-open-browser.cjs` counts, on a phone and a computer size, how often the visible text changes after the first paint while a conversation is caught up (1500 missed events in slow pieces): at most once. Before 2026-12-28 it changed 26 to 33 times.

Measured 2026-12-23 in headless Chromium, before (rows placed absolutely, 28px guessed until measured, only the near ones drawn) and after: blank
areas in fast scrolling 779px / 606px (computer / phone) to 0; position writes during six flings 6 to 0; scroll height changing under the person
3236px / 408px to 0; view moved by older history: a whole screen to 0; wheel and streaming were exact before and are. The price is the DOM: about
10,000 elements at 520 rows instead of 320, with the same frame times (95th percentile 23ms while streaming). The package `use-stick-to-bottom`
(1.1.6, MIT) was tried for the following of the end and not taken: it follows a frame late (61px behind while streaming), adds 5.5 KB, and does
nothing for the rows above. Not measured: a real phone and WebKit.

## Selecting text

Only the selected text is painted. A triple-click ends its range at the start of the next block, and WebKit (Safari, the Mac app) paints the gaps on the way as full-width bars; Chromium does not. WebKit paints none in a flex container, so the list's rows box, the answer box and its two wrappers are flex columns (`NO_GAP_PAINT` in `ChatList.jsx`). The markdown block stays a block, for its margins. `scripts/test-h5-chat-select-browser.cjs` checks it (the pixels of the gaps need WebKit installed).

## Pictures of the person's messages

The owner's request (2026-12-28): the message shows its pictures small, and a tap opens one. They stand in the block above the text
(`chat/SentPictures.jsx`), side by side and wrapping, 8px apart: 80px high, as wide as the ratio gives between 44px and 160px (cut beyond,
`object-fit: cover`; 80px when the size is not known), 8px corners, the frame of the other thumbnails; the numbers are `theme.chat.sent`. The room
is there before the picture has loaded, from the size the engine sends. A message with only pictures has no text line. A tap or click opens
`ImageViewer.jsx` on that message's pictures, with next and previous; closing it leaves the list where it was. In touch input mode a long press on a
picture opens the message's menu as on its text. Each is named "Picture 1 of 2". A message sent from this page shows object URLs of its own data at
once (`sent-pictures.mjs`, the last 8 messages; a URL that is let go is revoked and the server is asked). Else the address is
`.../chat/pictures/<id>/<index>` ("Pictures of the person's messages" in claude-chat.md). An engine that sends no sizes keeps the words "1 image" /
"N images", which the queue chips use too. Not shown: pictures in tool results.

## Files in an answer

The owner's request (2026-12-27): what Claude sends as a picture, a video or another file is shown in the conversation. Claude sends it as Markdown,
with no tool of its own: an image or a link whose target is a file (an absolute path, a path relative to the session's working folder, `file://`, or an
`http(s)://` address). The kind is the target's extension, by the file viewer's table (`file-kinds.mjs`): image, video, audio, pdf, other. A line
number at the end (`src/a.js:42`) is not part of the name. A relative target without a folder or an extension is not a file, and a bare path in the
text is not guessed. How a chat process is told this: "Files shown in the chat" in `claude-chat.md`.

The renderer (`chat-markdown.mjs`) writes an empty, escaped placeholder; `ChatFiles.jsx` draws into it. The element it draws into is moved to the new
placeholder when a streaming answer grows, so a picture is not asked for again; an unfinished `![...](...` is only text.

- **A picture of the session's machine**: a thumbnail 120px high whose height is set before the picture arrives (only the width follows the ratio, at
  least 80px), loaded lazily, with its caption on one dim line under it. A tap (or Enter) opens the full-screen picture viewer (`ImageViewer.jsx`) on
  all pictures of that answer. The numbers are `theme.chat.file`. A frame is never wider than the reading column and always shows the whole picture,
  never drawn larger than its own size (`object-fit: scale-down`); the owner's report of 2026-12-28, where a 780 x 96 strip ran off a phone's screen
  and a caption was cut at its thumbnail's 80px.
  - A picture too wide for the column at 120px high gets, once it has loaded, a frame as wide as the column (or as the picture, when that is
    narrower) and as high as its ratio gives, at least 24px. It is the one case where a frame changes its height; the list keeps the end in view, or
    the place of a reader further up ("Windowing"; on WebKit, which has no scroll anchoring, a row's own lines under such a picture can still move up).
  - A picture that stands alone in its paragraph or list item gives its caption the column's width. Pictures of one paragraph stand side by side and
    wrap, 8px apart, each caption as wide as its thumbnail or 120px, whichever is more. The whole caption is the thumbnail's title (the file's name
    when there is none).
- **A link to a file inside a sentence** stays a link in the answer's link style: no icon, no size and no request until it is tapped, which opens the
  file viewer, at the line when the target names one (`a.js:42`, `a.js#L42`). It keeps the line's height; to touch, padding makes its tap area a
  little taller (not 44px; web links in an answer have no extra area). A link is drawn as a file only when its block (a paragraph or a list item's
  text) holds nothing but file links and pictures. A Markdown image is a thumbnail wherever it is.
- **A video, audio file, PDF or other file that stands by itself**: a chip (32px, 44px to touch) with an icon, the name and, for video, audio and
  PDF, the size. A tap opens the file viewer. There is no player in the answer.
- **The address**: that of the file viewer, by the rule of a path in a tool line (`h5.js` `chatFileSource`): `{fs}/image|raw?path=` (local
  `/api/fs`, a linked engine `/api/remote-servers/:id/fs`); an engine without `fs:read-any` is read through the task file API, inside the working
  directory only.
- **A file that is not there, cannot be read, or whose engine cannot serve it**: the same frame or chip, disabled, with "File not found" or the API's
  reason. A picture learns it from its own load. A video, audio or PDF chip asks with `HEAD` on the raw read when it comes near the view, so no body
  is read. A chip of any other kind is not checked (there is no read of it without its body): the viewer says so when it is opened.
- **A web address** is never loaded by itself: loading it tells that website that it was opened, and the address itself can carry text, so the page
  asks first. A picture is a chip "Show picture from <host>"; a tap loads it into the same frame. Other web files stay links. One exception, loaded
  like a local picture: an `https` address on the host the owner uploads to (the public address of the upload service, else its bucket's own, from
  `GET /api/oss/config`, asked only when an answer holds a web picture).

## Requests

A request is a card that sits on the top edge of the composer, with a dot in the `notice` colour, and scrolls inside itself, so the composer stays on screen. One at a time, with "1 of 3". The composer stays usable; what is sent waits.

- Permission: what Claude wants, the command or path, details (with the reason) on demand. Deny (with an optional message), Always allow (for this session or project; only with `suggestions`), Allow once. The answers stay in one row on a phone (narrower padding under 420px, 13px under 380px); at 320px in English they take two.
- Question: the question, then one row per option (radio or checkbox, label and description) and "Other", whose field opens when it is chosen. Submit sends `answers`; "Do not answer" denies. With several questions each says which it is ("1 of 2"), and the line under the buttons says what is missing ("Answer question 2") while Submit is disabled. The list fades at its lower edge while there is more below. With a pointer the option rows have the dense row height and the card may take up to 60% of the view's height (touch: 45%), never over the header.
- Plan: the plan as Markdown in an area of at most half the view; Keep planning (with a message), Approve and accept edits, Approve.

## Browser requests

A browser question of the session is the request card on the input box (`BrowserAsk.jsx`; "In the session" in [page-attention.md](page-attention.md)), and the running command's step says "waiting for you". Each question that ended is a step row after the call that asked (else at its time; one older than the loaded conversation waits for that page): what was asked and how it ended, from `browser_answers` (`browserRows` in `chat-state.mjs`, `stepOf`). Test: `scripts/test-h5-chat-browser-approval-browser.cjs`.

## Sending and queueing

A question Claude recorded while it went on working has its own block in the conversation, a strip on the input box and a list ("The page" in [claude-chat-decisions.md](claude-chat-decisions.md)).

- While the server says `send_now` (claude-chat.md), the first queued `next` chip has a text button "Send now" before its take-back button (44px high in
  touch input mode): it sends all `next` messages, and what runs goes on as a background task. It is disabled while its request is on the way; a
  refusal is a capsule with the server's words.
- One dim 12px line under the waiting messages says when they go in, while no "Send now" is offered: "Goes in after you answer" while a request waits, "Goes in when this step ends" for `next` messages of a running turn, "Goes in when this turn ends" for a `later` one ("One goes in each time a turn ends" for several); nothing while the process starts. The line keeps its room, so nothing moves when "Send now" comes (`queueHint` in `chat/queue-hint.mjs`).
- With only background sub-agents and commands left, the chat is not running: no "Working…", no Stop, and a message is not queued ("State" in
  claude-chat.md). The calls of a background sub-agent stay shown as running until its task ends.
- A send that fails keeps the text. A sent message is a message at once; when the server queues it, it is a chip above the status line ("Queued", with "Edit" and a button to take it back; "Edit" in [claude-chat-history.md](claude-chat-history.md)) until the `user` event says Claude was handed it. A take-back that comes too late reads the queue again.
- Images picked, pasted or dropped wait as thumbnails in the composer (per session, on this page only): at most 10, 20 MB each; a large one is drawn smaller and types other than PNG, JPEG, GIF and WebP are drawn again ("Large pictures" in `claude-chat.md`). Other files are uploaded and their links go into the box.
- A saved command is sent as a message; the "Keys" list and "Paste text" are left out.
- A message sent from this page takes the list to its end, also from further up; otherwise a person who scrolled up stays there.

## The header

A chat session's header is a terminal session's header on every device and width (the owner's decision, 2026-12-24; it replaces the earlier one-line 49px phone header): the same component path, height, rows, controls, order and sizes, the same collapse while the keyboard is up and the same items behind More on a narrow phone. Switching between Terminal and Chat changes the selected side of the control and nothing else. The status line under the task's name shows the state tile, the device tag and the session's name, and the header carries "Plan usage". The bottom keeps its own limit (once, in the footer rows), so near the limit a phone shows the plan's percentage twice.

What differs, each because a chat has no terminal:

- No "Wide terminal", in the bar or in More.
- The blue backend tag does not open "Switch backend".
- A computer has the side panel button ("Activity panel") in the place of the width switch.

Regression: `scripts/test-h5-chat-state-browser.cjs` (terminal and chat headers compared part by part at 390, 360, 320px and on a computer, in both languages, with the keyboard up).

## Phone

The same content and order in the full width, the input box and the rows under it (or the classic composer) at the bottom of the page and above the keyboard. What is tapped is 44px; a finished group of steps is one 32px line with a 44px target.

## Seen results

The result of the shown chat is marked as seen at once, and it stays seen. Two things could leave it "Needs you" (both fixed 2026-12-23): the
activity stream merges changes within 100 ms, so a turn that started and ended right after the seen mark looked like no change (the server now sends
the snapshot at once on a seen mark, for terminal sessions too); and a turn is stopped twice, by the host and by Claude Code's Stop hook (a second
stop no longer makes a seen result unseen, lib/chat-activity.js).

## No notice for the chat that is shown

A request of a chat (permission, question, plan) makes its T-Attention task wait for the person, which raises the "Needs you" banner or card of
`toast.md`. Not when that chat is the shown session of this page and the page is visible: the request bar is on the screen (`isShownChatRequest` in
`attention-model.mjs`), and the one-time "Swipe up on the bar" tip does not count it either. Other pages, other sessions and a hidden page get it as
before. Terminal sessions are unchanged in this.

A "Needs you" notice is keyed by its task (`attention-needs:<item>`) and is taken back (`ui.dismissNotices`) as soon as the task no longer waits
(answered here or on another device, or the turn ended) or its chat is opened. This holds for every task, terminal sessions' too.

The one-time tip "Swipe up on the bar for what needs you" is neither raised nor kept while the shown chat waits on a request.

## What the server sends besides the conversation

- **Unknown events and fields** are ignored by the reducer; only the sequence number is noted.
- **Sub-agent messages of the history** (`parent_tool_use_id` set) are shown like live ones, under their call. While the call is not loaded (an older page holds it) they are not shown at all.
- **A history that times out** (504 `CHAT_HISTORY_TIMEOUT`) is a line with Retry above the transcript. The live stream goes on, and scrolling does not ask again by itself.
- **A switch to the terminal** (`switched` on the stream): the stream is not reconnected, a line says the session is a terminal session now, and the page reads the terminal list every second (15 at most) until the row says so, then shows the terminal.
- **A switch to the chat** of a terminal that is open here (close code 4011): the terminal is not reconnected, and the same reading ends in the chat.

## Left out

MCP server states and the output of a background task while it runs.

## Tests

`scripts/test-h5-chat-row-browser.cjs`: the bottom of a chat at 390 and 320px and on a computer, English and Chinese, beside a terminal's row; the pictures of `SCREENSHOTS` have the two side by side.
`test/claude-chat-state.test.js` (reducer, words, controller) and `scripts/test-h5-claude-chat-browser.cjs`, both with `test-support/claude-chat-fixtures.js`. `scripts/test-h5-chat-images-browser.cjs` adds, removes and sends images from the composer against the real server (phone and computer, English and Chinese) and fails on any page error.
The two views: `test/h5-view-switch.test.js` (the device's memory and decisions), `test/claude-chat-view-switch.test.js` (the server) and
`scripts/test-h5-view-switch-browser.cjs` (the real server with a stand-in Claude, a computer and a phone).
The fixtures' stand-in engine lives only in the tests; the page has no stand-in of its own.
"Files in an answer": `test/claude-chat-files.test.js` (targets and what the renderer writes) and `scripts/test-h5-chat-files-browser.cjs` (frames,
row height, no web request before the tap, the viewer, the chips, at 390px touch and 1440px).

## Checked against the real server

`scripts/test-h5-chat-state-browser.cjs` uses the real server and a second one linked to it: the state looks of a chat tile, coming back to a chat, and the two headers part by part.

`scripts/test-h5-claude-chat-e2e-browser.cjs` runs the real server with temporary data and agent homes, the scripted stand-in in the place of the Agent
SDK (the preload of `scripts/claude-chat-real-check.js`, so the host, routes and event stream are the real ones) and the real page at 1440x900 and 390x844
(touch). It asserts on what the server holds (snapshot, history, T-Attention, the record of what the stand-in got) as well as on the page:

- A chat session made through the API is drawn "Claude · Chat", survives a reload, and the shared Recent list keeps its kind.
- A message, the streamed answer, a tool line, a fold of three calls; permission (Allow once; Deny with a message), a question and a plan, with the answers
  the stand-in receives.
- The waiting marks of a chat (row, navigation badge, T-Attention) are those of a terminal; a T-Attention task goes waiting_user and review.
- Queued messages, taking one back, Stop; the page closed and opened again during a turn (nothing twice, nothing missing); 260 messages paged in by scrolling up.
- The model and mode menu; a mode the server refuses; rename and delete; `tcli session send` and a scheduled prompt reach the chat.
- A switch to the terminal and back while the session is shown: the page follows both ways, and the chat stream is not opened again in between.

The reply of the desktop window has its own case in `test/claude-chat-routes.test.js`. Not covered by any test: a real Claude (only
`claude-chat-real-check.js --real`, run by hand), a real phone, images, voice and translation in a chat, and a chat of a linked engine in the page.
