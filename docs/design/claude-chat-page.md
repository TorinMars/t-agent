# Claude chat: the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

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
- One line each: a failed `result` (error colour), an interrupted turn, `compact_boundary` (a divider), a rate limit that is refused (a warning that the limit is close is no line: the rows under the box say it), `auth_status` with an error, an API retry (the line is updated, not repeated), a refusal. Unknown types are ignored.
- The end of a background task is one dim note in the conversation (never the person's message): Claude Code's `<summary>` as it is (not translated), else "Background task finished", "… failed" (error colour) or "… stopped". It is one line, cut by CSS, the whole text as its title. The live event of a sub-agent can carry its report as `summary`: the note then says `Agent "<description>" finished` (`failed`, `was stopped`), with the description of the call, else of the task record, and the general words without one; never the report. A command's or monitor's end keeps Claude Code's sentence. The report may be read in the panel's opened card and as the sub-agent's result, without the "[harness: subagent output matched …]" note Claude Code can put at its start. History makes it from the notice entry ("History" in claude-chat.md); live it comes from the `system` `task_notification` event while no turn runs, the same moments at which history has such an entry. Ends of what a sub-agent started have none.
- History also reads a `!` command of the terminal (`<bash-input>`) as `! command`, leaves out its output, and takes the `<pasted_content>` tags off the person's pasted text.

## The look

The sizes, surfaces and radii are the theme's: the `chat` and `chatMono` type variants and `theme.chat` (`theme.mjs`).

- A reading column, at most 760px, in the middle of the session area; 16px at the sides (12px in touch input mode). The text is the size of the terminal's, 13px with a pointer and 12px in touch input mode (the owner's request, 2026-12-26; `CHAT_SIZE`, the numbers of `terminalFontSize` in `h5.js`), on 1.5; 8px between paragraphs, list items tight. Code blocks, tool lines and paths are that size too, on a 20px line; inline code is 12px; step rows, notes, tables and other secondary text are 12px.
- The person's message: a small block (8px radius) on the right, at most 85% of the column, its time at its left. No row of actions under it.
- An answer: plain text on the left, no bubble and no avatar. Headings bold, at most 2px over the text (h1 by 2px, the others by 1px); tables with lines between rows only; a code block is a card with the language and Copy in its header. Inline code is tinted, without a grey block. A piece of 36 characters or more (`LONG_CODE` in chat-markdown.mjs) has, on a phone, its own line that scrolls sideways, and the punctuation that follows it is left out there.
- **Actions of a message** (nothing keeps room for an invisible button). With a pointer, Edit and Copy of the person's message stand at the left of its time on hover or focus, and Copy and Translate of an older answer float over its corner. In touch input mode a tap or a long press on the person's block or on an older answer opens a small menu (Edit, Copy; for an answer Copy and Translate); Escape closes it. Edit puts the text back into the composer; history is not changed. A copy says "Copied".
- Under the very last answer of a finished turn: Copy (the turn's text), Reading help (the book icon; with "Whole translation", the translate icon, after Retry while it is on), Retry (sends the person's previous message again) and, when the server gives `usage.last_turn`, "Took 34s · 12.4k tokens · $0.09". All are icon buttons; in touch input mode they are 32px wide and 44px high, the touch target rule for icon buttons side by side (`SIDE_BY_SIDE` in `theme.mjs`); the Copy icon is on the answer's left edge and what the turn took is at the right end of the row. Retry acts at once.
- **Steps.** What Claude did: a thought, a call (icon, verb, subject, lines and time; a path opens the file viewer), each a 32px row in the normal font. Finished steps of a turn are one line, "2 steps · 18s", with the kinds (Thought, Run, Read), opened in place. While the turn goes on, the steps at its end are one live block: the last four, and "N earlier steps" above them. The folded line and the live block are one touch target each; in an opened group the rows are 44px in touch input mode. A sub-agent ("Sub-agent · Explore: … · 3 steps, 21s", with a small button at its end that opens the panel at that task) is a row of its own. A failed call is in the error colour with its first lines; a fold with a failed call is marked.
- Opened call: what the input says, in words, then the output (`toolDetail` in chat-format.mjs), in a boxed area; 40 lines, then "Show more". Edit and Write: the removed and added lines. Raw JSON only for a tool the page does not know.
- The to-do list is a card: "To-dos 2/4", a progress bar, and, closed, the item being worked on.
- A running time ticks (`Since.jsx`): one timer for the view, only while such a time is drawn; it changes the text and nothing else.
- **View changes.** Under the last answer of a finished turn whose edits (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`, sub-agents' included) changed files: a row with the number of files and the lines added and removed by those edits. Opened, one line per file; a tap opens it in the Editor, with its changes against git when git reports any (a file outside the Editor's folder opens in the file viewer). A turn that also ran commands says "Some changes may not be listed".
- Every time span is worded by one function (`duration` in chat-format.mjs): seconds under a minute, then minutes and seconds, then hours and minutes, translated by the dictionaries.
- Only new rows at the end fade in; streamed text is appended without motion.

## Reading help

The owner reads Claude's English replies to learn English. The whole translation alone made them stop reading the English ("this translation does not improve my reading ability", 2026-12-28), so help comes in steps, the smallest first: the words above the person's level are marked, a tap on a word shows its meaning, one more tap shows the Chinese of that sentence, and the whole translation is the last step (approved prototype `pr-a2jyryjp7t`, variant A). Code: `chat/reading-help.mjs` (pure), `chat/reading-help-dom.mjs`, `chat/ReadingHelp.jsx`, `chat/ChatTranslation.jsx`; the numbers are `theme.chat.help`.

- **Where.** Wherever Copy of an answer is offered (a finished turn whose text has a Latin letter outside its code blocks): an icon button "Reading help" in the row under the very last answer (pressed while on), an icon in the floating group of an older answer (a pointer), an item in its tap menu (touch). While it is on, "Whole translation" stands beside it (an icon button after Retry in the row, a second icon, a second menu item).
- **Marks.** Turning it on sends the turn's text (fenced code blocks left out) to `POST /api/learn/reading-help` ("Reading help: the words of a reply" in [learn-english.md](learn-english.md)), in pieces of at most 1,500 characters cut as the translation's (at paragraph ends), up to 3 at a time, each drawn as soon as it is answered. A word is marked once, at its first piece, and a whole reply has at most 40 marks, each piece its share (the first in text order), so no mark goes away when another piece arrives. Each returned word gets a dotted underline inside its `sentence`, in every answer row of the turn. The sentence (Markdown source) is found in the drawn text by its letters and digits alone (`placeItems`). The underlines and tints are boxes of the page's own, drawn behind the text from the rectangles of DOM ranges (`Marks`): the answer's DOM is React's and is never edited, nothing moves, and copying, links and the code blocks' buttons are untouched. They are measured again when the answer changes size or content.
- **The dim line** (12px): under the actions of the last answer, in room that is kept free even while off; under the text of an older answer while on. "Marking words…", "Tap a word you do not know · B1 · 6 marked", "No words above your level (B1) · tap any word", after lookups "2 words saved to Learn" with "Open Learn" (the Learn app, `openApp`). "Marking words…" stays until every piece is answered. A failure shows the service's words with Retry (which asks only for the pieces that failed; the marks of the others stay), and the help stays on (words can still be tapped); with no translator set up, the translation's line with "Open settings".
- **A tap on a word** (a click with a pointer), while on: any English word of the answer's own text outside code, links, file links and buttons. A press over 600ms or moved over 8px is selecting. A marked word shows its meaning at once; another is asked of `POST /api/translate/word` with its sentence ("Looking up…"), with "Base form:" when it differs. The popover (`.h5-chat-word`, at most 300px) is 8px from the screen's edges, above the word's line with an 8px gap, below only without room above; with "Sentence in Chinese" (`POST /api/translate/zh`) shown it stays clear of the whole sentence, which is tinted. It closes by a tap outside, Escape, the system's Back, the word scrolling away or the answer being drawn again; a tap on another word moves it. To touch, a tap on a word of an older answer opens no tap menu; a tap elsewhere on it does. A looked-up word keeps a solid underline.
- **Saving.** When a meaning is shown, the page posts the word card (`POST /api/learn/cards`, `source: 'lookup'`, the sentence as `context`, at most 300 characters), once per word and page load. "Saved to Learn" and the count appear only when the server kept it (200 with a card, or 202 queued); with collecting off or on a failure nothing is said.
- **The whole translation** stands under the reply's text and the original stays: a 2px rule in the primary colour, "Chinese translation · Machine translation; the original counts", then the Markdown drawn as the reply is. While it runs the button is a progress circle and a dim line says "Translating…". A failure is one line with the service's words and Retry. `POST /api/translate/zh` of the page's own engine (it asks a linked engine's translator when it has none); fenced code blocks are each one line, "Code block not translated; see the original above" with the block's language; a text over 20,000 characters is cut at a paragraph end (else a line end, a sentence end, a space).
- **Off** hides the marks, the popover and the translation. What was fetched (marks, meanings, looked-up words, sentences, the translation) is **kept** in memory while the page is open, by the turn's key and text: showing again and leaving the session ask nothing again. Nothing goes into browser storage.
- Checked by `test/claude-chat-reading-help.test.js`, `test/claude-chat-translate.test.js` and `scripts/test-h5-chat-reading-help-browser.cjs`.

## The input box and the rows under it

The owner's requests (2026-12-25, translated): "The input box at the bottom of the chat view's web page does not look good. Make its width agree with the width of the text above; it may be a little wider." "The places of the data stay about as they are; mainly change the style, more like a chat. Check the phone too." And on the first prototype: "The model, the mode and so on are not in the input box: put them under the input box." The approved prototypes are `pr-xmhqm8fhtl` (computer) and `pr-tto47m0a05` (phone). This replaces the decision of 2026-12-24 ("the chat's input box and the model display must have the same style as the terminal; the conversation above may keep its own style"), which drew the bottom as a terminal's: a rule, a `❯` row, a rule and two footer rows over the whole width. What the controls do, the keys, the hint words and the order of the data did not change.

The bottom is still the page's one bottom area: `inputRowKind` answers `chat`, `rowMode` `chat`, and `#h5-bottom[data-block="chat"]` restyles it (`BLOCK_SURFACE`, `CHAT_CARD`, `CHAT_FOOTER` in `Terminal.jsx`; `LineEnd`, `RowStop` in `InputLine.jsx`; the numbers are `theme.chat.box`). Nothing is mounted again when a session changes between Terminal and Chat.

- **The switch** "Input line over the prompt" (this device's, in the session's More menu, there in a chat too) covers the chat: off, the bottom is the classic composer and the status line of the next sections, unchanged.
- **The box** (`.h5-composer`) is a card as wide as the reading column, in the middle of the session area; on a narrower area it keeps 8px at each side. In touch input mode its border is 12px from the screen's edge, on the line of the conversation and the rows under it, at every width (the owner's request, 2026-12-28, prototype `pr-dme1lm7ua2`). Surface `theme.chat.code`, a 1px border (`lineFocus` while something in it has the focus), the chat's shadow, 14px corners (12px in touch input mode). It holds only the draft, the images that wait (56px, 8px over the text) and the controls; a press on an empty part gives the field the focus. The field and the controls paint no surface of their own, so nothing square shows past the rounded corners. There is no `❯` mark.
- **The text** is the chat's typography (the page's font; the terminal's size, 13px on a 20px line with a pointer and 12px on 18px in touch input mode), in the chat's text colour, with a caret of that colour. With a pointer **it stands on the conversation's text at every width**; in touch input mode it starts 12px inside the box's border. With a pointer the box's left padding is the column's gutter less the box's side room and border, growing with the area up to the gutter (`clamp` with a percentage, which is of the area's width). One line is 28px with 7px above and under it, a 44px box (36px and none, a 38px box, in touch input mode); a line more adds 20px (18px in touch input mode), upward, and the conversation gives the room. The room above and under the text is the field's, so a box that scrolls clips at the edge of a line.
- **One row or two** (the owner's decision, 2026-12-28, prototype `pr-dwc0kzx3mv` variant B; `chat-box-rows.mjs`, the rule in `chat-box-rows-model.mjs`). At rest the box is one row, as described here. While the focus is in the box (the field or one of its controls), or the field holds any text, or images wait, it is two (`data-two` on `.h5-composer`): the draft over the whole width, under it the controls (2px below the field with a pointer, 4px to touch; an empty box is 74px, 78px to touch), "+" at the left end with its icon on the draft's left edge, "Translate and send", Stop, the microphone and send at the right end. Send then always has its place: a dim ring that does nothing while there is nothing to send, so nothing moves sideways while typing (what appears comes left of the microphone). A draft keeps all its lines shown without the focus too. The box grows upward and the conversation, when at its end, stays at its end.
  - It goes back to one row when the focus leaves and the box is empty. A menu or dialog that takes the focus, a press on the request card that stands on the box and the openers of the model's and the mode's menus under it, leave the box as it is (nothing moves under the pointer); opening and closing happen a moment after the focus moved (a tap focuses before its click); a press outside closes it only once the pointer is let go (so the click lands on what was pressed); while a microphone is held nothing changes. With a pointer "+" also puts the caret into the box, so the box opens and what is chosen can be sent with Enter; a finger on "+" leaves the focus where it was (no keyboard comes up).
  - **Motion**: the box takes its new height at once (only `transform` and `opacity` are animated): the field slides up or down from where it was, the microphone, Stop and "Translate and send" slide sideways, "+" and send fade in (200ms opening, 150ms closing, fades 120ms; reduced motion: fades only). The prototype also animates the box's own surface and fades "+" and send out.
- **The right end** (the one-row box): "+", Stop while a turn runs (`#h5-chat-stop`, in `LineEnd`'s `before` slot), the microphone, and the send mark once there is something to send (on a touch screen with "Translate and send", a 28px pill, left of it while the text holds Chinese, and the mark held for a new line). "+" and the microphone are round 28px buttons with 18px icons (40px wide, as high as the line, with 20px icons in touch input mode); send is a 28px filled circle with an arrow and Stop a 28px ring with a square. Every one has a tap area of at least 44 x 44px in touch input mode, and a press leaves the focus in the field. A click or tap on send sends as typed; held for half a second on a touch screen it makes a new line, and translating is "Translate and send" or Option/Alt+Enter; holding the microphone, its bubbles and the hold rules are those of every microphone of the page.
- **The hint** is the terminal row's ("Enter sends, Alt+Enter translates"; in touch input mode "Hold Send: new line"); while a turn runs, with a request open and with a suggested next message it says what the composer says then ("The composer").
- **"+" sends files and pictures** (the owner's decision, 2026-12-28: "In chat mode the plus should just send files or pictures; the other things in it seem of no use"). One press on "+" (`#h5-line-tools`, "Upload image or file") opens the file picker at once, with no menu and no window in between, on a phone and on a computer, several files at once. It is a label of the page's file input (`#h5-image-picker`), so iOS WebKit opens the picker natively; Enter or Space on it clicks the input. The draft stays; the focus stays too, except that with a pointer the caret goes into the box. A terminal's "+" is unchanged.
- **Where the old entries are** (same decision; nothing became unreachable):
  - Upload image or file: "+".
  - Voice input: the microphone of the box. Recent sessions: the Recent row (touch, "Recent row" in [session-switcher.md](session-switcher.md)), Cmd/Ctrl+J and the task list's Recent (computer). Attention: the rail.
  - Commands: typing "/" (all of the session's commands, then the saved ones; "The composer"). "Mention a file": typing "@".
  - Saved commands: the same "/" list, under its "Saved commands" heading, and the chips of an empty chat.
  - Model and effort, permission mode: the rows under the box. Classic composer only: the header's More menu has "Model and effort" while the status line has no room for the model, and on a phone "Permission mode" while the mode is the default one.
  - Translate and send: the "EN" button of the box (touch, while the text holds Chinese), Option/Alt+Enter (keyboard); in the classic composer also the More menu.
  - Switch to terminal: the header's "Terminal | Chat" (wide layout); on a phone the More menu.
  - Docs and Context ("38% used · 76k / 200k"): the header's More menu (also: a click on the folder's name in the rows, with a pointer).
  - The More menu's rows are `ChatMoreItems` of `ChatComposer.jsx` (`#h5-more-chat-terminal`, `-docs`, `-model`, `-mode`, `-translate`).
- **The right click** (computer, input row): a right click on the box still opens the dense menu of the tools at the pointer (`#h5-chat-plus-menu`, `ChatComposer.jsx` `Tools`: Upload image or file, Voice input, Commands, Saved commands, Docs, Recent sessions, Attention, Translate and send, the context line), as in a terminal's row. It is a gesture of its own and was kept. The classic composer has no such menu.
- On a touch screen the floating window "Keys and tools" ([page-terminal-mouse-ball.md](page-terminal-mouse-ball.md)) is no longer opened by a chat's "+"; shown from a terminal it still stands over a chat.
- **The two rows** (`chat/ChatFooter.jsx`; drawn by the chat view into `#h5-chat-footer`, an element of the bottom area it gets from `footerSlot` in `input-block-state.mjs`) are **under the box, not in it**: a block as wide as the reading column with its gutter at the sides, so their text begins where the conversation's text begins and the folder ends where a person's message ends. The page's font at 12px, 18px a row (20px in touch input mode), 6px under the box (8px in touch input mode); under them 8px, in touch input mode on top of the safe area when no Recent row is under them (4px while the soft keyboard is up). Their order and look are those of the owner's picture of a real session (2026-12-24: "F5.2 H • 29%" over "▶▶ auto mode on · 3 background tasks"). Colours: `theme.inputRow` (`footer`, `model`, `effort`, `tasks`, `mode`); a hovered control is in the primary text colour.
  - The first, **the model's line**: "Sonnet 5.6 Medium", bold, the name in the warm yellow, the effort lighter; near the plan's limit "• Limit 83%" follows. The whole of it is one button (`#h5-chat-selector`) that opens the menu described under "The status line", at its left edge. The plan's usage (`useFooterLimit` in `ChatStatusRow.jsx`) is drawn only near the limit (the owner's request, 2026-12-26: two percentages beside each other both read as the context): "Limit 83%" in the warning or the error colour, with the bullet before it, once in the footer. Far from the limit no figure and no bullet are drawn; the button's title and description still say the plan's usage when it is known. At the right end of the row, dim: the working folder's own name, the last part of its path (`folderName`; a long one is cut at its end, the title and the label have the whole path; with a pointer a click opens its documents), the git branch, "Context 38%" (in the warning colour from 80%), in normal use the only percentage of the row. The header does not show the folder, so it stays here.
  - The second, **the mode's line**: the permission mode in Claude Code's own words (`modeLine` in `chat-format.mjs`, from its documentation: "manual mode on" for the default mode, "accept edits on", "plan mode on", "auto mode on", "bypass permissions on", "don't ask on"), after "▸▸" when it goes on by itself and "‖" when it asks (signs that no phone draws as an emoji); a press opens the menu of the modes (`#h5-chat-mode`). The auto mode is in the warning colour, bypass permissions in the error colour, the others in the dim colour of the row: Claude Code's documentation names a colour (grey) only for the manual mode. Then, in the `info` colour, the count of the background tasks by kind, as Claude Code writes it in a terminal (the owner's decision, 2026-12-28): "1 shell · 1 monitor · 1 agent", "2 shells · 3 agents" (`#h5-chat-tasks`, what runs beside the conversation, sub-agents in the background included; `inBackground`, `taskCounts`). Shells, monitors, agents, each only when there is one, then another kind under the SDK's own name (a workflow), so the sum is the number of rows; the words are Claude Code's and not translated; the title and the accessible name say the total too ("3 background tasks: 1 shell · 1 monitor · 1 agent"). A press opens the side panel. Then what goes on now, with the taps of the status line (`activity`: the turn ("Working…") and its time, what Claude waits for, stopped with Continue, reconnecting, an error, which may take more lines). It counts nothing (`turnWords`): the row has one count of the background work, and a second one, of what the turn itself waits for (a sub-agent, or a command the SDK does not mark as background), read as another count of the same tasks (the owner's screenshot, 2026-12-28). After the turn it says nothing. Only what the chat knows is there.
- **A narrow row** never wraps. The first gives up the branch, then the context, then the end of the model's name (`fitFooter`); the second the running time, then the end of the mode's words (`fitState`), never the count of the tasks. From 360px on, the longest mode and all three kinds are whole while nothing else goes on. The controls look like words; a finger gets at least 44px of width and one band of height per row, the first row's from the box's bottom edge to the row's bottom, the second's from its top to the bottom of the area (less than 44px high: the one exception); the box's own controls win where they meet these.
- **What stands around the box.** A request card stands directly on the box's top edge (and no room is kept above the box then; in touch input mode the card, the decision strip, the upload row and the draft note are on the box's 12px line). The queued messages are above it, the "/" list above the box, the saved commands list and the upload row above the area (the upload row as wide as the box), the line that says where the draft came from just above the box. In an empty chat the suggestions are under the rows.
- **Never a third row** (the owner's decision, 2026-12-28, prototype `pr-9hq99wrsm5`: the rows of the sub-agents made the input box move). The two rows keep their height whatever goes on: a long error is cut to its one line (the whole of it is the title, and a press says it in a notice; on a narrow row the running time and the mode's words give way to it, as to any cut text). What each background task does is in "The side panel".
- Checked by `test/chat-box-rows.test.js` (the rule) and `scripts/test-h5-chat-row-browser.cjs`: the two rows (opening, closing, places, sizes, typing, reduced motion, the conversation), the geometry (the box against the column, the text of the draft and of the rows against the answer's, the rows outside the box), heights, fonts, tap areas and what the controls do.

## The composer

What is said here about the box, the menu's entries, "/", the placeholder and the suggestion holds for the input box too; the look described here is the classic composer's, shown when the switch "Input line over the prompt" is off. The page's own input box (so translate and send, voice, saved commands, shared drafts and paste folding work), drawn as one field at the bottom of the column, one line high when empty (44px; radius 14px, 8px in touch input mode; the Send and Stop mark is 32px in touch input mode) and growing with the text. In it: plus (the upload) at the left, the text, then the microphone and the round Send (translate, then send, as Enter does). While a turn runs, Stop takes Send's place while the box is empty, and stands beside it once there is text. Nothing else is in the box. **Several lines in touch input mode** (`data-multi` on `.h5-composer`, set by `autosize()` of `h5.js`): the text takes the whole width and plus, the microphone and Send or Stop stand in one row under it; the first line keeps its height on the screen when the layout changes. With a pointer the one row stays. The space above and under the text belongs to the field, not to the textarea, so whole lines are shown and the caret's line stays in view. A phone under 360px has no room for some of these; typing "/" and the header's More menu have the rest.

- Plus: upload only, as described in "The input box and the rows under it" above (the owner's decision, 2026-12-28); it has no menu, and where the old entries are is listed there.
- "/" at the start of the box offers the commands that begin like that, above the composer: all of the session's commands, then the saved commands whose text begins like the letters after "/" (under "Saved commands"); taking one puts it into the box. The list scrolls. The focus stays in the box. Up and Down move, Tab takes the marked one (Enter once it was moved to), Escape puts the list away.
- **The placeholder** says what Send does: "Message Claude" (in the input box "Enter sends, Alt+Enter translates"); while a turn runs "Enter to queue" (in touch input mode "Add to the queue"); with a request open "You can also reply to Claude directly…".
- **The suggested next message** (`info.suggestion`) stands there instead of "Message Claude", cut to one line with an ellipsis. Tab or the Right arrow in the empty box (touch: a tap on its words) puts it into the box; it is never sent by itself, and typing just types.

## The status line

The classic composer's (the switch off); its parts are in the rows under the input box otherwise, and the menus of the selector and the mode are the same in both. One line above the composer, after the queue and before a request card (`chat/ChatStatusRow.jsx`, `.h5-chat-statusrow`; 29px: a hairline and 28px; no surface). At the left what goes on now (`.h5-chat-status`): "Working… 22s" (also "Starting…"), the sub-agents and background tasks at work ("2 subagents working · 1 background task running"), waiting for permission, an answer or a plan, stopped with "Continue", reconnecting, an error (which may take more lines). While such tasks run a tap opens the panel (on a phone a tap always does). When nothing goes on, the working folder (a tap opens its documents) and the git branch of it. At the right: "Limit 78%" near the usage limit (from 80% of the plan, or when Claude Code warned; a tap opens the plan usage; on a computer only when the header has no figure), a ring of the context used (computer), the selector (on a phone the model's name without the effort) and the mode (on a phone only when it is not the default one). The 28px controls take a finger on 44px: the area reaches 16px above them, over the gap under the list, and none below, where the composer is.

What a narrow line shortens first (`statusShape` in chat-format.mjs, by the line's own width): the branch to its icon, the model to its name without the remark in brackets ("Sonnet 5.6 (1M context)" to "Sonnet 5.6"; the version stays). When the parts still do not fit, `fitStatus` measures them and gives them up one by one, never wrapping or overlapping: first the model (then "Model and effort" in the header's More menu), then the words of the mode (its shield icon stays, the words in its label and title), then the running time. What goes on and the usage warning stay. The folder is shown by its own name, the last part of its path (`folderName`; a long one is cut at its end); the title and the label have the whole path, with `~` for the home folder.

**The selector** (`scripts/h5-shell/chat/ChatModelMenu.jsx`): plain words, the model's name and then the effort in the secondary colour. Its menu is a popover on a computer and a bottom sheet on a phone. It has one row per model, two lines each (the name; the description of `info.models`, translated when it is a known one), with a check on the current one; a divider; "Effort" with the current level and a chevron; and, when there are other models, a divider and "More models". The first list is `#h5-chat-model`. During a turn a quiet first line says "Applies from the next answer". The context use is not in this menu.
- **The menu stays open** (the owner's report, 2026-12-28): a choice of a model or an effort, also in Effort's or More models' own list, applies at once and leaves the menu as it is, the check on the new choice and the Effort row with the value that goes with the model, so the effort can be chosen next. It closes with "Done" (`#h5-chat-model-done`, a text button at the bottom that stays in reach while the list scrolls; in Chinese it has its own key, `Done{1}`, because "Done" alone is the state of a finished task), a press elsewhere, or Escape. The permission modes are a menu of their own and still close on a choice.
- **Only the words that were pressed react** (the same report: the whole lower part was tinted). Every control of the two rows is the box of its own ripple (`position: relative`; a static one let the ripple, in the model's yellow, cover the whole bottom area). With a pointer a press on the model or the mode leaves the focus in the draft (`preventDefault` on `mousedown`), and the menu gives it back there; a box that had the focus keeps two rows and its lit border while such a menu is open (`data-lit`, `chat-box-rows.mjs`).

- Which models are rows (`modelMenu` in `chat/chat-format.mjs`): the first listed model of each family (the word after an optional `claude-`), ordered fable, opus, sonnet, haiku, then other families as listed; an entry `default` stays first. Before Claude Code has listed its models on this engine, the rows are the stand-in list Fable, Opus, Sonnet, Haiku ("models" in `docs/design/claude-chat.md`). Every other model is under More models, as listed; the current one of those is also the last row of the first list. With no list the first list has the line "This provider chooses its model itself".
- The name carries its version, on the button and in every row (`modelName`, `modelLabel`): Claude Code often names a model by its family only, so the version goes in after that word ("Opus" to "Opus 5.6"). It comes from `resolved`, else the entry's own full id, else (the current entry only) the full id the process reported in `info.model`, else the description when it names the family with a number. A name that has a version, or does not have the family word, stays; when no version is known there is none (the stand-in list before Claude Code has answered).
- `default` on the button is named by the full id it stands for ("Opus 5.6") when that is known, else by its own name; its row in the menu always keeps its own name.
- The current model is matched by its id, then by `resolved`, then by either without a date, then by family.
- A row's list (`#h5-chat-submenu`) is on a computer a second surface beside the row (to the right when there is room, else to the left), opened by a click, by resting the pointer on the row, or by the Right arrow or Enter; Left arrow or Escape closes it alone and gives the focus back to the row. On a phone it takes the first list's place in the sheet, under a back arrow and its title; Back (and Escape) returns to the first list. There is never a sheet over a sheet.
- Effort (`#h5-chat-effort`): the levels of the current model; a model without levels, or a provider that chooses itself, leaves the row disabled with the reason as its second line.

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
- Checked by `test/chat-task-rows.test.js` (the server's fields and the count), `test/claude-chat-phase2.test.js` (the host) and `scripts/test-h5-chat-row-browser.cjs` (390, 360 and 320px touch, 1440 and 1280px).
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

## Sending and queueing

A question Claude recorded while it went on working has its own block in the conversation, a strip on the input box and a list ("The page" in [claude-chat-decisions.md](claude-chat-decisions.md)).

- While the server says `send_now` (claude-chat.md), the first queued `next` chip has a text button "Send now" before its take-back button (44px high in
  touch input mode): it sends all `next` messages, and what runs goes on as a background task. It is disabled while its request is on the way; a
  refusal is a capsule with the server's words.
- One dim 12px line under the waiting messages says when they go in, while no "Send now" is offered: "Goes in after you answer" while a request waits, "Goes in when this step ends" for `next` messages of a running turn, "Goes in when this turn ends" for a `later` one ("One goes in each time a turn ends" for several); nothing while the process starts. The line keeps its room, so nothing moves when "Send now" comes (`queueHint` in `chat/queue-hint.mjs`).
- With only background sub-agents and commands left, the chat is not running: no "Working…", no Stop, and a message is not queued ("State" in
  claude-chat.md). The calls of a background sub-agent stay shown as running until its task ends.
- A send that fails keeps the text. A sent message is a message at once; when the server queues it, it is a chip above the status line ("Queued", with a button to take it back) until the `user` event says Claude was handed it. A take-back that comes too late reads the queue again.
- Images picked, pasted or dropped wait as thumbnails in the composer (per session, on this page only): at most 10, 5 MiB each; types other than PNG, JPEG, GIF and WebP are drawn again as JPEG. Other files are uploaded and their links go into the box.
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

MCP server states, rewinding and forking a chat, searching the transcript, and the output of a background task while it runs.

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
