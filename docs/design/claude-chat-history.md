# Rewind, fork, find and export (Claude chat)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Rewind, fork, find and export of a Claude chat: where they are, what goes back and what is refused, the pending cut, what a fork holds, the search bar, the export dialog.

Going back to an earlier message, copying a chat into a new session, finding words in it and taking it out as a file. The page's parts are
`ChatRewind.jsx`, `ChatFind.jsx`, `ChatExport.jsx` and `history-model.mjs` in `scripts/h5-shell/chat/`; the server's are `services/claude-chat.js`,
`lib/claude-transcript.js` and `routes/claude-chat.js`. The owner approved the prototypes pr-ne5w2q7aey (computer) and pr-n8kuf3emqa (phone).

## Where they are

| | Computer | Phone |
|---|---|---|
| Edit | the first button on the person's message (hover); a button on a waiting message | the message's bottom sheet, first; a button on a waiting message |
| Rewind | a button on the person's message (hover); the More menu; `/rewind`; Escape twice while nothing runs | the message's bottom sheet; the More menu; `/rewind` |
| Fork | the same button row; the More menu; `/fork` | the same sheet; the More menu; `/fork` |
| Find | the More menu; Cmd or Ctrl+F | the More menu |
| Export | the More menu; `/export` | the same |

Rewind and fork need the capabilities
`terminal:claude-chat-rewind` and `terminal:claude-chat-fork`; an engine without them shows neither, and there `/rewind` and `/fork` go to Claude.
A view that stands inside another page (T-Attention's steward) has none of this but its own Copy.

## Edit

"Edit" takes a sent message back to be changed and sent again (the owner's request, 2026-12-30). It is one step, without a dialog, and it cuts the
conversation only: files stay as they are (Rewind handles files).

- **What happens.** The conversation is cut before the message, as a rewind of "Conversation only" does, and its text and pictures go back into the
  input box, before a draft that is there; the box gets the focus. The "Rewound · N messages removed" line with "Undo" stays; when Claude had
  edited files after the message (in the edits this page holds) it also says "Files Claude changed stay as they are". "Undo" takes the text and the
  pictures out of the box again. A picture that cannot be had (an engine without `terminal:claude-chat-pictures`) and an attached file that is no
  picture (sent by a command line, not by this page, whose box puts a file's link into the text) are said in a notice: add them again.
- **While Claude answers.** `POST …/chat/rewind/edit { message_id }` asks everything that would refuse the cut before it stops anything, then stops
  the turn (as Stop does, an open request is refused), waits until it has ended (at most 15 s) and cuts: `{ ok, count, stopped }`. A message sent
  meanwhile is refused (`CHAT_SWITCHING`).
- **When it cannot cut.** Nothing is removed and Claude is not stopped; a notice says why and a copy of the text goes into the box, to be sent as a
  correction. The cases: a background task, a monitor or a `!` command runs; messages wait in the queue (they would be sent once the turn stops);
  a message added while Claude worked; a message before a compaction; Claude did not stop in time.
- **Older engines.** The route needs the capability `terminal:claude-chat-edit`. An engine with rewind but without it edits while nothing runs
  (through `POST …/chat/rewind`); while Claude answers, the notice says to stop Claude first. An engine without rewind shows Edit too: the notice says
  that it needs an update, and the copy goes into the box.
- **A waiting message.** Its chip has "Edit" before "Take back": it is taken back and its text and pictures go into the box. When Claude already has
  it, the page says so and the box stays. A message whose pictures or files cannot be put back stays queued, and the page says why.

## Rewind

- **What goes back.** "Conversation and files" (the default when Claude changed files after the message), "Conversation only", "Files only". The
  dialog asks the server first and lists the files that will change, with the lines the edits of the conversation added and removed, and says that
  they go back as they were, also changes the person made since, and that this cannot be undone. Changes made by commands stay.
- **Files.** A chat runs with the SDK's `enableFileCheckpointing`, so files can go back to the state before any message sent since then
  (`rewindFiles`, also from a process started just for it). A message without that history (sent before, or in the terminal view) says so and
  offers the conversation alone.
- **Conversation.** The server holds a **cut** in the chat's state: `{ at, removed, count, files, sent? }`. History, search, export and the to-do
  list stop at it at once; the next message starts Claude with `resumeSessionAt` (same session id), which writes the cut into the transcript. A cut
  before the very first message starts a new conversation. Until that next send, `DELETE …/chat/rewind` undoes it; files that went back stay.
- **Refused** (with the reason in the dialog or a notice): while a turn or a background task runs (`CHAT_SESSION_BUSY`); a message added while
  Claude worked (`CHAT_REWIND_MID_TURN`); a message before a compaction (`CHAT_REWIND_COMPACTED`). Files can still go back for both.
- **The switch to the terminal** is refused while a cut is pending (`CHAT_SWITCH_REWOUND`), also with `force`.
- **The page.** (Edit does this without the dialog.) The message's text goes into the input box, before a draft that is there. A line under the conversation says "Rewound · N messages
  removed" with "Undo" ("Bring messages back" when files went back), until the next send.

## Fork

A fork is a new chat session in the same folder, titled "… (fork)", with the model, mode and effort of its source. From a message it holds the
conversation up to before that message, whose text goes into its box; from the More menu or `/fork` all of it. Its state is `fork: { from, at,
source, title }`: until its first message the history is read from the source's transcript (cut at `at`); the first start resumes with
`forkSession`, its own session id and `resumeSessionAt`. A fork that has not started has no file history; from its first message on it has
that of the messages it took over too, so a rewind of files in it changes the folder both sessions use (its preview lists them). The switch to the terminal waits
for the first message (`CHAT_SWITCH_FORK_PENDING`). Over the conversation a line says "Forked from" with a link to the source. A notice says that
both use the same folder.

## Find in chat

- The server searches the whole transcript (`GET …/chat/search`, "Search and export" in docs/design/claude-chat.md), with `kind` `you`, `claude` or
  `tools`. The page asks for at most 100 matches, newest first; a longer count shows "100+".
- A computer has a 40px bar under the header (words, "N of M", older, newer, the results list, close) and the results in a 320px panel beside the
  conversation (over it when less than 640px would be left, as the activity panel). Enter goes to the older match, Shift+Enter to the newer one. A
  phone has the bar in the header's place and the list in place of the conversation and the input box; a tap on a result closes the list.
- A result loads the older pages up to its message (`history?around=<uuid>`), opens what folds it away (a run of steps, a sub-agent, a background
  turn, a call and its long output) and brings it into view. The words are marked with the browser's CSS highlights (`theme.chat.find`); a browser
  without them scrolls only.

## Export

A dialog: Markdown or JSON, optionally with thinking; "Copy", and "Download", or on a phone "Share file" where the browser can share a file (over
plain http it cannot, and downloads). The file is fetched when the choice is made, so the share and the copy run inside the tap.

## Tests

`test/claude-chat-host.test.js`, `test/claude-chat-routes.test.js`, `test/claude-chat-phase2.test.js` and
`scripts/test-h5-chat-history-browser.cjs`.

Checked with Claude Code 2.1.358 and SDK 0.3.355 against a stand-in model API (temporary homes and project folder): the preview, the three kinds of
rewind, undo, the next send after a cut (also after a restart of the server, an interrupted turn, a `!` command, `/context` and a failed model call),
a rewind before the first message, a fork and its first message, the files on disk and the transcript each time, the refusals of a message added
during a turn and of one before a compaction, and a session without file history. Claude Code names the files only in the preview (`dryRun`); the
server reads it again just before it rewinds. Not checked: the file history of messages typed in the terminal view.
