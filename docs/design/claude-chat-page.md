# Claude chat: the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A session that runs Claude through the SDK on the server and is shown as a conversation instead of a terminal screen. The owner's wish (2026-12-23): the interface is compact, like the terminal. The existing kind is called "Claude terminal", the new one "Claude chat". The server side (the SDK host and the `/chat` routes) has its own topic file.

## The session kind

- A row is `agent: 'claude'` with `ui: 'chat'`. Rows of an older engine never have `ui`.
- **One kind, two views** (the owner's decision, 2026-12-23: "I do not want this way of creating a session. I only need to be able to switch the view"). New session and "Start with" of the New task dialog offer one "Claude session", which starts in the terminal view. The chat is a view the session is switched to ("One kind, two views" below). The creation API still takes `{ agent: 'claude', ui: 'chat' }` (engines, `tcli`, tests), and rows made as chats stay chats.
- Where a row's kind is named it says "Claude · Terminal" or "Claude · Chat" (`kindName` of `session-kind.mjs`). The glyph shows the view: the `message` icon in Claude's colour for a chat (drawn kind `claude-chat`). Recent entries carry `ui: 'chat'` (`page-state.js`, `recent-sessions.mjs`; the server's merge must keep the field).
- What needs a terminal screen is not there in the chat view: the function key row, both keyboard keys, the on-screen keyboard, the mouse handle and ball, the copy view, terminal search, the width button, the input block, and in menus Switch backend, Fork, Restart and browser workflows.

## One kind, two views

A session runs one way at a time (two views at once are not wanted: a terminal cannot be shared by two devices either). Code: `view-switch.mjs` (what to do), `ViewSwitch.jsx` (what is drawn, a chunk of its own), h5.js "the two views of one Claude session"; the server's side is "Switching between terminal and chat" in claude-chat.md.

- **The control.** In the session header of every Claude session (not the default terminal; shells and notebooks have none). On a computer two words, "Terminal | Chat", the current one selected (MUI ToggleButtonGroup, 28px). A narrow header (its own width, not the window's: under 1000px in a chat, with its chips, under 720px in a terminal) shows the two as icons with titles, and a chat's header under 760px folds Model, Effort and Mode into the one chip a phone has; and leaves the device tag to the sidebar; the task's name gives way before the session's. On a phone one button that shows the view it switches to (the `message` icon in a terminal, the keyboard-terminal icon in a chat) as the first key of the tool row, which the chat has too, so one tap switches without opening a menu; the header has no room for it at 360 to 390px (the session name was crushed). The session's row menu and name menu have "Switch to chat" / "Switch to terminal".
- **Off with a reason.** A linked engine without `terminal:claude-chat-switch` ("<engine> needs an update first"), and after a refusal that will not change (`CHAT_SWITCH_UNSUPPORTED`, `CHAT_SWITCH_BACKGROUND`, `CHAT_SWITCH_FORK_PENDING`, `TASK_ARCHIVED`): the control is disabled and its title is the sentence.
- **An idle session** switches at once. While it runs (up to about 10 s) the session area shows "Switching to chat…" or "Switching to terminal…" with a progress indicator. A failure is said once and the session stays as it was.
- **A busy session** asks once ("Switch to chat now?"): what a running turn or a waiting request loses, and how many waiting messages go back into the input box. "Switch" sends `force: true`; the server then tells Claude to go on in the new view.
- **Waiting messages** come back in the answer (`returned`) and are put into the session's draft in order. The input box of a terminal holds no attachment, so their images and files are not carried; when a waiting message has one, the question says so ("without their attachments"), and it is asked even if no process runs.
- **Other devices** showing the session follow without a reload (close code 4011, the `switched` event, the row's `ui` in the list).

## Each device remembers its view

The owner's decision, 2026-12-23: "the web page on the computer remembers Terminal, and the phone remembers Chat". This is the AGENTS.md exception "allowed per browser or per device only": the view a device wants depends on its screen. The session itself still runs in one view (the row's `ui`, shared).

- **What is kept** (`local-keys.js`): `h5-session-views`, the view the person last chose here for each session (by instance, task and terminal; the newest 500, sessions that are gone are dropped); `h5-claude-view-default`, "Claude sessions on this device open in" (Settings, New sessions, scope this device: No preference, Terminal, Chat), for sessions with no record; `h5-claude-view-offered`.
- **When it applies.** Only when the person comes to the session on this device: selecting it, the page starting with it, the page coming to the foreground with it. An idle session is switched at once. A running or waiting one is never forced: it is shown as it is with a slim bar ("This session runs in the terminal view." and "Switch to chat"), and it switches when it becomes idle while still shown with the bar. A refusal is said once and not retried.
- **No ping-pong.** A change made elsewhere is followed by a page that only shows the session, with the bar "Switched to chat on another device." and the way back. It applies its own wish at the next arrival, so two open pages never switch a session back and forth.
- **The person's own switch always wins** and is recorded. `tcli session view` records nothing on any device.
- **The offer.** The first time a session is switched to chat on a phone (or to the terminal on a computer whose default is chat), a capsule asks "Use chat on this phone?" (or "Use the terminal on this computer?") with "Always". It is made once per device.

## The two names

The owner's decision, 2026-12-23: the two kinds of session are **Terminal** and **Chat** (their Chinese words are in the dictionaries). A terminal session is the program in a
terminal; a chat session is the Claude Agent SDK with this page's own view. Where a noun is needed the page says "chat session" or "terminal session"; where the agent matters, a row names it first: "Claude · Terminal", "Claude · Chat". No other names
("SDK session" and such). Code identifiers, routes, capability names and file names keep `claude-chat` and `ui: 'chat'`. The switch actions of
a session are named "Switch to chat" and "Switch to terminal". The Learn app's chats with the coach are another thing and keep
their words.

## The view

- `h5.js` `showChat` puts a `div.h5-chat` into `#h5-terminal`; `chat/chat-mount.jsx` (a chunk of its own, `ui.loadChat`) draws into it. Nothing of it is in the first load; the header chips (`ChatChips.jsx`) are a lazy part too.
- Files in `scripts/h5-shell/chat/`: `chat-state.mjs` (pure reducer and rows), `chat-format.mjs` (tool summaries and words), `chat-api.mjs` (requests, stream, controller), `chat-markdown.mjs`, `chat-rows.jsx`, `ChatList.jsx` (windowing), `ChatRequest.jsx`, `ChatView.jsx`.
- The browser keeps no conversation state. No new storage key.

## Loading and the stream

- Snapshot, then the newest history page (cursors are message uuids), then `events?after=<last_seq>`. The stream is read with `fetch`, so the status is seen.
- A lost stream is opened again after 1 s, doubling to 30 s, with the last applied seq. A `reset` event drops every row and loads again. An event with a seq already applied is ignored.
- Older history is asked for when the view is within 200px of the top; the row at the top keeps its place.
- While the page is hidden there is no stream; shown again it continues after the last event.
- Presence: `POST presence {visible, client}` when the view is shown or hidden and every 15 s while visible; when the page is left, with `keepalive`. `client` is one id per page load.
- 501 `CHAT_UNSUPPORTED` shows "This engine needs an update for chat sessions". 404 or `CHAT_NOT_CHAT` reads the task's sessions again.

## Reducer rules

- `delta` events build a text or thinking block; the final `assistant` block of the same `message.id` replaces it in place (same row). `tool_input` deltas are ignored: the finished call draws its line.
- A tool call and its result are matched by `tool_use_id`. A `user` message with tool results is never a user message. A live `user` SDK message without results is ignored (what the person wrote comes as the `user` event).
- History: system reminders and command output are left out, a slash command shows as `/name args`, a continuation summary as "Context compacted". History goes in front; a block, call or message already there is not added twice.
- Sub-agent items (`parent_tool_use_id`) are indented 16px under their Agent line: shown while it runs, and afterwards when the line is opened.
- Three or more finished calls in a row fold into one line, but not the run that is still going on at the end of a running turn.
- A turn that is no longer running leaves nothing marked as running.
- One line each: a failed `result` (error colour), an interrupted turn, `compact_boundary` (a divider), a rate limit that is not `allowed`, `auth_status` with an error, an API retry (the line is updated, not repeated), a refusal. Unknown types are ignored.

## The compact look

- A dense transcript on the terminal's background: no bubbles, avatars, cards, names or times. Rows use the full width with 12px side padding (8px on a phone).
- A message: `>` in a 16px gutter and a faint tint. An answer: a small dot in the same gutter. 8px before a new turn, 2px between rows of one.
- Type: the theme variants `chat` (13px on 20px) and `chatMono` (12.5px, the terminal's font). Headings at most 15px bold, paragraphs 4px apart, tight lists, tables that wrap; a code block scrolls inside itself and has a Copy button.
- A tool call is one line, 24px high: a dot (grey running, green done, error colour failed), the name, a summary cut with an ellipsis, the duration when both times are known. Under it at most one summary line (`⎿ 42 lines`, `⎿ exit 1: …`); a failed call shows its first three lines. A path in the line opens the file viewer.
- Opened: what the input says, in words, then the output (`toolDetail` in chat-format.mjs); 40 lines, then "Show more". Edit and Write: the removed and
  added lines. Grep, Glob, WebFetch, WebSearch: only the options the line does not show, and WebFetch's prompt. TodoWrite: one line per to-do with its
  status mark. AskUserQuestion: each question with the chosen answer. ExitPlanMode: the plan as Markdown and the first line of the result. Raw JSON
  only for a tool the page does not know (MCP tools among them).
- A prompt is wrapped text clamped to 6 lines with "Show all". An Agent line carries the sub-agent's type ("Agent · Explore"); opened: the prompt,
  the steps, and the result only when the last step does not already say it (an error always).
- Thinking: one dim line, opened on a press.
- Only new rows at the end fade in; streamed text is appended without motion.

## Windowing

The list is plain: rows in normal flow, so every height is exact and scrolling is the browser's own (`ChatList.jsx` holds all of it; the rows' look is
`chat-rows.jsx`). At most 400 rows from the end are drawn while the end is followed; reading up adds 200 at a time, then asks for older history.
A step up leaves the end at once and coming down to it takes it up again; scrolled up, "Jump to latest" shows. The row at the top of the view stays
put when something above it changes: by the browser's scroll anchoring where it has it, else (WebKit) by one correction before the paint. The position
is never written during a finger or a fling otherwise. `scripts/test-h5-claude-chat-scroll-browser.cjs` measures all of this on about 500 rows.

Measured 2026-12-23 in headless Chromium, before (rows placed absolutely, 28px guessed until measured, only the near ones drawn) and after: blank
areas in fast scrolling 779px / 606px (computer / phone) to 0; position writes during six flings 6 to 0; scroll height changing under the person
3236px / 408px to 0; view moved by older history: a whole screen to 0; wheel and streaming were exact before and are. The price is the DOM: about
10,000 elements at 520 rows instead of 320, with the same frame times (95th percentile 23ms while streaming). The package `use-stick-to-bottom`
(1.1.6, MIT) was tried for the following of the end and not taken: it follows a frame late (61px behind while streaming), adds 5.5 KB, and does
nothing for the rows above. Not measured: a real phone and WebKit.

## Requests

The block above the composer has a 2px left border in the `notice` colour and scrolls inside itself (at most 70% of the view), so the composer stays on screen. One request at a time, with "1 of 3".

- Permission: the tool, a two-line summary, the reason, details on demand. Deny (with an optional message), Always allow (for this session or project; only with `suggestions`), Allow once.
- Question: radio or checkbox options that flow side by side and wrap (short ones share a line; a description follows its label on the same line), with "Other" as one of them: its field opens only when it is chosen. One question has no heading (the question, then its options). The whole bar of a question is at most 45% of the screen: the questions scroll, the buttons stay. Submit sends `answers`. "Do not answer" denies.
- Plan: the plan as Markdown in an area of at most half the view; Keep planning (with a message; "Add message" is in the title row, so the three answers share one line on a phone), Approve and accept edits, Approve.

## Sending and queueing

- The composer is the page's input box, so translate and send, voice, saved commands, shared drafts and paste folding work. A send that fails keeps the text.
- While a turn runs, a Stop button stands by the send button (`POST interrupt`). Sending still works. A sent message is a dim row at the end ("Queued", with "Take back", once the server lists it) until the `user` event says Claude was handed it. A take-back that comes too late reads the queue again.
- Images picked, pasted or dropped wait as thumbnails over the box (per session, on this page only): at most 10, 5 MiB each; types other than PNG, JPEG, GIF and WebP are drawn again as JPEG. Other files are uploaded and their links go into the box.
- A saved command is sent as a message; the "Keys" list and "Paste text" are left out.
- A message sent from this page takes the list to its end, also from further up; otherwise a person who scrolled up stays there, with "Jump to latest".

## The header

Model, thinking effort and permission mode are small chips that open a menu (`POST settings`), with the context use as a percentage. They are there
from the start, before the first message and while a turn runs (a chip with nothing chosen is named "Model" or "Effort"); a menu of model or effort opened during a turn says "Applies from the next answer".
The effort menu offers the levels the chosen model supports (`info.models[].efforts`) and "Default" (`effort: null`); a model without effort, and
another provider, turn the control off with the reason as its title. Skip permissions is in the error colour and offered only when `info` allows it
(`allow_bypass`, or it is the current mode). On a phone one chip, named after the model's family, holds the three menus (context use as their first line) and
takes the search icon's place. The "New session" dialog offers no model for a Claude terminal, so it offers none for a chat either.

## The status line

20px above the composer: starting, running with the elapsed time and the current tool, waiting for you, stopped with "Continue" (focuses the box; the next message resumes), reconnecting, or the error. Signed out says to run `/login` in a Claude terminal session.

## Phone

The same content and order. Lines and buttons that are tapped are 44px; the input box is always shown, with the send actions and Stop beside it. In the header a chat keeps its session name: the device tag gives way, and the state is the dot plus "· needs you" (or "· running") only when the whole word fits.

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

## What a newer server sends

The server of phase 2 ("Switching between terminal and chat" and the sections after it in `claude-chat.md`) sends more than this page draws. Until the phase 2 views exist:

- **Unknown events and fields** (`usage`, `todos`, `tasks` and whatever comes later) are ignored by the reducer; only the sequence number is noted.
- **Sub-agent messages of the history** (`parent_tool_use_id` set) are shown like live ones, under their call. While the call is not loaded (an older page holds it) they are not shown at all.
- **A history that times out** (504 `CHAT_HISTORY_TIMEOUT`) is a line with Retry above the transcript. The live stream goes on, and scrolling does not ask again by itself.
- **A switch to the terminal** (`switched` on the stream): the stream is not reconnected, a line says the session is a terminal session now, and the page reads the terminal list every second (15 at most) until the row says so, then shows the terminal.
- **A switch to the chat** of a terminal that is open here (close code 4011): the terminal is not reconnected, and the same reading ends in the chat.

## Phase 1 leaves out

Slash command completion, the effort setting, MCP server states, cost, rewinding and forking a chat, searching the transcript, and copying a whole answer.

## Tests

`test/claude-chat-state.test.js` (reducer, words, controller) and `scripts/test-h5-claude-chat-browser.cjs`, both with `test-support/claude-chat-fixtures.js`.
The two views: `test/h5-view-switch.test.js` (the device's memory and decisions), `test/claude-chat-view-switch.test.js` (the server) and
`scripts/test-h5-view-switch-browser.cjs` (the real server with a stand-in Claude, a computer and a phone).
The fixtures' stand-in engine lives only in the tests; the page has no stand-in of its own.

## Checked against the real server

`scripts/test-h5-claude-chat-e2e-browser.cjs` runs the real server with temporary data and agent homes, the scripted stand-in in the place of the Agent
SDK (the preload of `scripts/claude-chat-real-check.js`, so the host, routes and event stream are the real ones) and the real page at 1440x900 and 390x844
(touch). It asserts on what the server holds (snapshot, history, T-Attention, the record of what the stand-in got) as well as on the page:

- A chat session made through the API is drawn "Claude · Chat", survives a reload, and the shared Recent list keeps its kind.
- A message, the streamed answer, a tool line, a fold of three calls; permission (Allow once; Deny with a message), a question and a plan, with the answers
  the stand-in receives.
- The waiting marks of a chat (row, navigation badge, T-Attention) are those of a terminal; a T-Attention task goes waiting_user and review.
- Queued messages, taking one back, Stop; the page closed and opened again during a turn (nothing twice, nothing missing); 260 messages paged in by scrolling up.
- The model and mode chips; a mode the server refuses; rename and delete; `tcli session send` and a scheduled prompt reach the chat.
- A switch to the terminal and back while the session is shown: the page follows both ways, and the chat stream is not opened again in between.

The reply of the desktop window has its own case in `test/claude-chat-routes.test.js`. Not covered by any test: a real Claude (only
`claude-chat-real-check.js --real`, run by hand), a real phone, images, voice and translation in a chat, and a chat of a linked engine in the page.
