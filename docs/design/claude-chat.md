# Chat sessions (Claude)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Claude chat sessions, server side: a row with `ui = chat`, the Agent SDK host (start options, flag mapping, states, lifecycle, limit, requests, queue), the API under `…/terminals/:tid/chat`, its events and history, activity, T-Attention and presence, remote engines and `terminal:claude-chat`; switching between terminal and chat, commands, attachments, usage, to-do list and background tasks, search and export, waiting messages over a restart.

A kind of session in a task, "Claude chat", beside the Claude terminal: the same Claude Code, run through the Claude Agent SDK instead of a PTY, so the page
draws the conversation itself. This file describes the server side (`services/claude-chat.js`, `routes/claude-chat.js`, `lib/chat-*.js`,
`lib/claude-transcript.js` and the chat parts of `routes/terminal.js`). It is a part of Sessions, not an app.

One conversation runs one way at a time: two writers of one transcript lose messages. A chat row never gets a PTY.

- A chat does not start while a Claude terminal of this server runs the same conversation (409 `CHAT_START_FAILED`); a shell that started less than 10 s
  ago counts as running Claude.
- A Claude terminal does not continue a conversation whose chat process works (a turn, an open request, background tasks or queued messages): creating a
  session with that `session_id` (the resume list, `tcli`) is 409 `CHAT_SESSION_BUSY`, and a row that already has it gets no shell (reopen, restart,
  restore, a scheduled prompt that starts it). An idle chat process is ended and the terminal starts.
- Not refused: `/resume` typed inside a running Claude terminal (a limit: T-Agent cannot see it). The chat notices a transcript that got a newer message
  than its process last saw, and the next message then ends that process and resumes from the file. Only the end of the file is read for that (from
  64 KiB, up to 8 MiB when a line is larger): the newest `user` or `assistant` entry of the main thread. Title, summary and system lines that Claude Code
  appends after a turn do not count, and the note is taken again 1.5 s after a turn. A newest message beyond 8 MiB from the end is taken as unchanged.

**Reading transcripts.** A transcript can be tens of megabytes and one process serves every terminal, so whatever reads one runs in a worker
thread (`lib/chat-transcript-worker.js`): history, the to-do list of an existing conversation, search and export. One worker per file at a time, equal
requests share it, and each has a time limit (history and to-do 20 s, search 10 s, export 30 s). The to-do list therefore arrives after the first
snapshot, as a `todos` event.

## Data model

A chat session is a `task_terminals` row with `agent = 'claude'` and `ui = 'chat'` (`ui` NULL is a terminal; a column added by migration, no schema
version). `POST …/terminals { agent: 'claude', ui: 'chat', title?, session_id?, backend? }` makes it; `ui` with another agent, with `fork_from` or with a
start command is 400 `INVALID_SESSION_UI`. `agent_session_id` is set at creation: a new UUID (passed to the SDK as `sessionId` at the first start and as
`resume` once a transcript exists), or `session_id` to open an existing conversation (always `resume`; a chat row of the task that already has it is
answered instead, with `existing: true`). The terminal list rows carry `ui: 'chat'`. A moved task keeps the column.

Deleting a chat row, by whatever path (the control, a deleted or moved task through the cascade), runs a trigger of `db/index.js`: its kept state goes,
and while the task stays the row is noted in `claude_chats_gone`. A message to a deleted chat, or to one marked for deletion (delete with Undo), fails
like a message to a session that does not exist (`gone`, a scheduled prompt ends with `not_found`); no terminal is made in its place, and `tcli session`
keeps nothing of it. Undo brings the row back as the chat it was.

Per session, `system_state` `claude_chat_v1:<task>:<terminal>` (scope device) holds `{ model?, permission_mode?, effort?, resume? }`, so a recycled or
restarted process keeps the choices. It is deleted with the row.

Every path that would give the row a PTY refuses it with `CHAT_NOT_TERMINAL`: the terminal WebSocket (close 1008), `getOrCreateSession`, the backend
list and switch. The row controls `close` and `restart-workdir` end the process (the next message continues), `delete` also removes the row. Closing,
archiving, deleting or moving the task ends its processes.

## The host

`services/claude-chat.js` is made without Express; the SDK comes through `loadSdk` (`lib/claude-sdk.js`), the server behind it through an adapter
(`chatAdapter` in `routes/terminal.js`). One entry per session this server has seen: the query in streaming-input mode fed from a queue, the event log,
the open requests, the unread messages, the state and the info. Entries live as long as the server (at most 100).

A process starts with what `terminalLaunch` gives a terminal of the same row (shell environment, Claude home, backend variables, hook variables, tokens),
plus `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`; `settings` is the object of `TA_CLAUDE_SETTINGS`, `mcpServers` those of `TA_MCP_CONFIG`; the system
prompt is the `claude_code` preset, the setting sources the SDK default; partial messages and sub-agent text are on; thinking is adaptive and summarized;
the executable is `TA_CLAUDE_BIN` or the one `lib/claude-sdk.js` names; a session the person named gets `--name`. A service that runs as root starts the
child as the terminal user (`spawnClaudeCodeProcess` with `uid` and `gid`).

**Files shown in the chat.** A paragraph is appended to the preset system prompt (`append`; `CHAT_FILES_PROMPT` in `services/claude-chat.js`): the chat
view shows a picture written as a Markdown image and hands over a file written as a Markdown link, both with absolute paths; a link inside a sentence
stays a link, and a path with spaces is written in angle brackets ("Files in an answer" in `claude-chat-page.md`). Only a chat process gets it: a terminal shows such Markdown as text.

**Decisions that wait for the person.** A chat process also gets three tools for the questions Claude asks and does not wait for, with a second
paragraph in the system prompt; the snapshot, the events and the API gain `decisions` ([claude-chat-decisions.md](claude-chat-decisions.md)).

### Defaults and the flag mapping

The saved defaults of new Claude terminals (Settings, "Claude") apply to a new chat:

| Terminal flag | SDK option |
| --- | --- |
| `--model X` | `model: 'X'` (Official: the saved one; a provider: the session's model of the provider, see below) |
| `--effort X` | `effort: 'X'` (a provider: a level its model has, else the provider's default) |
| `--permission-mode X` | `permissionMode: 'X'` (`bypassPermissions` also sets `allowDangerouslySkipPermissions`) |
| no `--permission-mode` | `permissions.defaultMode` of the project's local, the project's, then the user's settings file, else `default` |

The SDK would otherwise choose a mode of its own, so `permissionMode` is always given. An existing conversation opened as a chat gets no default model;
on Official it gets the model its transcript names, as a terminal resume does. Switching to `bypassPermissions` while it runs is only possible when the
process was allowed to at its start (409 `CHAT_MODE_NOT_ALLOWED`). `info.allow_bypass` (in the snapshot, the `info` events and the answer of
`/settings`) says whether it may be chosen now, by the same rule; the page offers the mode only when it is true.

### State

`none` (no process yet, nothing sent), `starting`, `idle`, `running`, `waiting` (a request is open), `stopped` (ended by a control, a crash or a
shutdown; `error.code` `CHAT_STOPPED` after a crash), `error` (`CHAT_START_FAILED`, `CHAT_SIGNED_OUT`). A turn ends at `session_state_changed: idle`, or
at `result` for a program that sends no state events and whenever background tasks run (`background_tasks_changed`): Claude Code says `idle` only after
the background sub-agents have ended, so without this the turn, "Working…", Stop and the queue would last as long as they do. Until the next turn
starts, a `running` state event starts none, and neither does a permission request of a background sub-agent (the state is `waiting` while it is open).
When a background task ends, Claude Code starts a turn by itself, which shows as `running` again. Error events carry a fixed message and a `detail`: the cleaned first line of the error and the last lines the program wrote to stderr
(at most 6 lines, 800 characters; no paths, addresses, long token-like strings or values of its environment). A service running as root reads the stderr of
the child it spawns itself.

### Lifecycle

The first message starts a process. It is closed after 15 minutes without a turn, an open request, background tasks or queued messages (the row and the
log stay; the next message resumes). At most `claude_chat_max_live_v1` processes run (default 8, 1 to 32, `tcli settings`
`sessions.claude-chat-limit`, or Settings > Account and engines > Engines > Claude chat processes at once, also for a linked device): a further start ends the idle one used longest ago, and answers 429 `CHAT_LIMIT`
when none is idle. A process that ends by itself leaves the state `stopped`, cancels the open requests, and the next message resumes. The server's
shutdown closes all.

### Requests

`canUseTool` makes a request: `permission`, `question` (`AskUserQuestion`) or `plan` (`ExitPlanMode`). The answer route resolves it; the callback's
`signal`, an interrupt, a stop or a close cancels it. `remember: 'session' | 'project'` sends the SDK's suggestions back as `updatedPermissions` with the
destination `session` or `localSettings` (a mode change stays in the session). Answers of a question are joined with ", " when several. `mode_after` on an
approved plan sets the mode for the session.

### Messages and the queue

The host holds the queue itself, so a message can be taken back until Claude reads it. A free session takes it at once. During a turn, `next` messages go
in after the next tool result of the main thread (or at the turn's end), `later` ones one per turn end. The `user` event is sent when the message is
handed to Claude, not when it is accepted; the `queue` event lists what waits. A repeated `id` is answered without a second send. Where only
background tasks run, no turn runs ("State"), so a message goes in at once; one that waited for a request of a background sub-agent goes in with the
answer.

While the main thread waits inside one tool call (a sub-agent in the foreground, a long command), a message waits for that call to end: Claude Code holds
a message it is given during a call until the call ends, whatever its `priority` (`now` instead interrupts the call and ends the sub-agent), so handing
it over earlier would only take away the take-back.

**Send now.** The person can end that wait: `POST …/chat/queue/<id>/now` moves each call the main thread is inside to the background with the SDK's
`backgroundTasks(toolUseId)` (Ctrl+B in the terminal) and then hands over the waiting `next` messages as a tool boundary does: all of them, in order.
`later` messages stay. The host keeps the main thread's calls without a result. A call can be moved when Claude Code has said `task_started` with
`is_backgrounded: false` for its id, so the host has no list of tools: seen with 2.1.358, a sub-agent has that at once, a shell command about 3 s after
the call, an MCP tool never (`backgroundTasks` answers false). `send_now` (in the `queue` event and the snapshot) is true while a turn runs, a `next`
message waits, no request is open, every running main-thread call can be moved and one of them has run for 2 s (`SEND_NOW_AFTER_MS`); a call that
cannot move keeps the message waiting whatever else is moved. Without it, for a `later` message, and when Claude Code refuses or fails, the answer is
409 `CHAT_NOTHING_TO_MOVE` and the message stays queued, with take-back. An engine without the route never says `send_now`, so the page needs no
capability.

### Restart and update

- **Update all** waits for a chat as for a terminal: a turn that runs or starts, an open request or running sub-agents hold it
  (`updateIdleTerminals`). An idle live process does not: the next message resumes it.
- A chat's turn is remembered in `live_turns_v1` like a terminal's. After a restart such a session is `stopped` with `error.code` `CHAT_RESTARTED`
  ("The server restarted.") until it runs again. By the rules of "Continuing an interrupted turn" (`terminals.md`: the switch, cut off less than 30
  minutes ago, a transcript) the continue prompt is given as a queued message (`source` `restart`), so its start uses `resume`; one every 3 s, at most 12.
  It is counted in the restart notice. A session used before its turn comes is left alone.
- **Open requests do not survive a restart**: a question, a plan or a permission request is gone with the process. The session is `stopped` with
  `error.code` `CHAT_REQUEST_LOST` ("The request was lost with the restart. The turn was stopped.") instead of `CHAT_RESTARTED`, its T-Attention task
  goes from waiting to review, the notice counts it as waiting, and the person's next message goes on.
- **Waiting messages survive a restart**: `claude_chat_queue` holds them (deleted with the row), their attachments are files under
  `<data>/chat-queue/`. After a restart they are sent, after the continue prompt when there is one (which goes first), when they are not older than
  30 minutes; older ones stay listed in `queue` and go with the next message. A shutdown keeps them; a switch to the terminal drops them.
- The event log is in memory and is lost. The usage totals are kept in the session's state; the to-do list and the background tasks are not.

## Rename

A rename of a chat row keeps the rules of a terminal's (`cleanTitle`, the name is then the person's). Nothing is typed: the host calls the SDK's
`renameSession` with a `sessionStore` that appends to the transcript of the session's own Claude home (the SDK's own lookup uses the server process's
home), whether a process runs or not. A conversation without a file yet gets the name at its start (`--name`).

`/rename <name>` (alias `/name`) without attachments is answered by T-Agent for every sender (page, `tcli session send`, which adds no origin line to it,
scheduled prompts): the row is renamed as above, during a turn and with no process too, nothing goes to Claude, and the answer is
`{ id, queued: false, renamed }`. The page shows "Session renamed" and no message row; the bare command opens "Name this session" (its Cancel sends nothing). A
linked engine without the capability `terminal:claude-chat-rename` keeps these words for Claude. Tests: `test/claude-chat-host.test.js`,
`test/claude-chat-routes.test.js`, `scripts/test-h5-name-ask-browser.cjs`.

### What is on the command line

The hook token and the server's address travel in the environment, as for terminals. The injected settings and the MCP servers go to Claude Code over stdin
(`settingsDelivery` and `mcpServersDelivery` `initialize`), so neither is on a command line that others on the machine can read. Only a program older than
2.1.327 (settings) or 2.1.326 (MCP servers) gets them as flags (`argv`); they hold no secret, the hook commands name the variables. The version is read
from the program's package or folder, else from `--version` (`programVersion` in `lib/claude-sdk.js`); when it cannot be told, or the SDK starts its own
program, stdin is used. The session's name is a flag (`--name`), as in a terminal.

## HTTP API

On `/api/tasks`, `/v1/tasks` (token scope `terminal:execute`, the token's own tasks) and `/api/remote-servers/<id>/tasks` (forwarded; capability
`terminal:claude-chat`, else 501 `CHAT_UNSUPPORTED`), under `<task>/terminals/<terminal>/chat`:

| Call | Body and answer |
| --- | --- |
| `GET` | `{ ui: 'chat', pictures: true, session_id, live, state, error?, turn_started_at?, info, pending, queue, send_now, usage, todos, tasks, first_seq, last_seq, seen_at }` ("The snapshot"); compressed |
| `GET /events?after=<seq>` | Server-Sent Events, each `data` one `{ seq, at, type, … }`; `: ping` every 20 s |
| `GET /history?before=<uuid>&limit=<n>&fill=1` | `{ messages: [{ uuid, type, message, parent_tool_use_id, timestamp, tool_use_result? }], next }`, limit 100 (at most 500), `fill` optional ("History"); no picture data, the sizes of the person's pictures; compressed |
| `GET /pictures/<message id>/<index>` | The bytes of one picture of the person's message ("Pictures of the person's messages"); 404 `CHAT_PICTURE_NOT_FOUND` |
| `POST /messages` | `{ id, text, images?: [{ media_type, data }], files?: [{ name, media_type, data } \| { path }], priority?: 'next' \| 'later' }` -> 202 `{ id, queued }`; 200,000 characters, "Attachments", 50 queued and 64 MiB of attachments in the queue |
| `POST /rewind/edit` | `{ message_id }` -> `{ ok, count, stopped }`, "Edit" of a sent message ([claude-chat-history.md](claude-chat-history.md)); capability `terminal:claude-chat-edit`; 409 `CHAT_SESSION_BUSY` (with `message`), `CHAT_REWIND_MID_TURN`, `CHAT_REWIND_COMPACTED`, 404 `CHAT_REWIND_NOT_FOUND` |
| `DELETE /queue/<id>` | `{ ok: true }`, 409 `MESSAGE_NOT_QUEUED` |
| `POST /queue/<id>/now` | `{ ok: true }`, "Send now"; 409 `MESSAGE_NOT_QUEUED` or `CHAT_NOTHING_TO_MOVE` (with `message`) |
| `POST /interrupt` | `{ ok: true }`; the queue stays |
| `POST /requests/<id>` | `{ decision: 'allow' \| 'deny', remember?, message?, answers?, mode_after? }` -> `{ ok: true }`; 409 `REQUEST_GONE`, 400 `INVALID_REQUEST_ANSWER` |
| `POST /settings` | `{ model?, permission_mode?, effort? }` -> `{ info }`; 400 `INVALID_CHAT_SETTINGS`, 409 `CHAT_MODE_NOT_ALLOWED`, 502 `CHAT_SETTINGS_FAILED` |
| `POST /presence` | `{ visible, client? }` -> `{ ok: true }`; repeat it every 15 s while the chat is visible (it holds 50 s) |
| `POST /open-link-result` | `{ id, shown }` -> `{ taken }`, a page's answer to the `open-link` event; 400 `INVALID_LINK_RESULT` |

**Models and effort.** `info.models` is `{ id, name, efforts, description?, resolved? }` from the SDK's `supportedModels` (`efforts` empty: the model
has no effort; `description`: its one line, trimmed, at most 120 characters, left out when empty; `resolved`: the full id an alias stands for, the
SDK's `resolvedModel`). A list kept before the last two existed is used as it is. The last
list of Official is kept (`system_state` `claude_chat_models_v1:official`, this engine only) and offered before a process runs; before there is one,
the Official backend offers Fable, Opus, Sonnet and Haiku (Haiku without effort). A provider session never shows these or what Claude Code lists: its list is
the provider's models ("Models and effort of a provider session" in [agent-backends.md](agent-backends.md)). `effort: null` in `POST settings` goes back to the
model's own default (on a provider, the provider's default) (`applyFlagSettings({ effortLevel: null })`). A change made while the process is starting goes into its launch options.

The routes for `!` commands, MCP servers and the command screens are in [claude-chat-commands.md](claude-chat-commands.md).

The routes of phase 2 are in the sections below, each with its capability. Errors are `{ error: 'CODE', message? }`: `CHAT_NOT_CHAT` (409, the row is a terminal), `CHAT_LIMIT`, `CHAT_START_FAILED` (409 when a Claude terminal
runs the conversation), `TASK_ARCHIVED`, `CHAT_MESSAGE_INVALID`, `CHAT_MESSAGE_TOO_LARGE`, `CHAT_QUEUE_FULL`, a missing provider key
(`<ID>_KEY_MISSING`). A failed start or a missing sign-in of an accepted message shows as the state.

### The snapshot

`seen_at` is the time (ms) until which a page last showed this session, or `null`: it was never shown, a page shows it now, or one did within the last
10 s. The person is the same on every device, so the engine keeps it (`lib/chat-seen.js`), from the pages' presence reports (`POST /presence`). A visit
goes from the first `visible: true` of any page to the moment the last one says `visible: false`; when the presence lapses instead (50 s without a
report) its end is the last report. A visit that begins less than 10 s after the last one ended continues it. Opening a session must not move the value
that is read at that moment: for the first 30 s of a visit the snapshot gives the end of the visit before it (a snapshot read before the presence, on
pointer-down, gives that too). It is kept in the session's `claude_chat_v1:<task>:<terminal>` state, so it holds over a restart and goes with the row.

### Compression

`GET` and `GET /history` are compressed (the `compression` middleware, on these two routes of `routes/claude-chat.js` and of the forwarding in
`routes/remote-servers.js`, never on the event stream). The forwarding asks the Engine without `Accept-Encoding`: a service link's tunnel refuses that
header and passes no `Content-Encoding` back, so the answer crosses the link as it is and is compressed towards the browser.

### Events

`sdk` (`message`: the SDK message unchanged, unknown types included), `delta` (`message_id`, `index`, `kind` text, thinking or tool_input, `text`,
`parent_tool_use_id`; merged to one per 50 ms and block, main thread only), `user` (`id`, `text`, `images` count, `files?` `[{ name, kind }]`,
`source` page, session, schedule, widget or restart), `request`, `request_resolved` (`id`, `outcome`), `state` (`state`, `error?`, `turn_started_at?`), `queue` (`items`, `send_now`), `info` (`info`), `reset`
(`reason`, `session_id`: drop everything, read the snapshot and the history again), `usage` (`usage`), `todos` (`todos`), `tasks` (`tasks`),
`switched` (`ui`), `decisions` (`decisions`, [claude-chat-decisions.md](claude-chat-decisions.md)), `browser_answers` (`browser_answers`). Queue items have `files?` too.

### Browser requests

The host keeps, for a `Bash` call that runs `tcli browser`, its `tool_use_id` and the description Claude gave it (`browserCommand`): a browser question raised meanwhile says it (`intent`) and remembers the call (`after`). The snapshot has `browser_answers`, how the session's browser questions ended ("Approvals on the server" in [browser-permissions.md](browser-permissions.md)), sent again as an event when it changes. The card and the rows: "Browser requests" in [claude-chat-page.md](claude-chat-page.md).

When the kept events have been written on connect, the stream writes `{ "type": "caught-up", "last_seq": <n> }`: no `seq`, not part of the log, not
kept; `last_seq` is the newest event of the replay. An older Engine does not send it.

Another event is not part of the log: `open-link` (`id`, `url`, `agent`, no `seq`), a web link a program of the session opened. It goes to the pages
connected at that moment and is never replayed ("Links opened by programs" in [open-links.md](open-links.md)).

The log is in memory, at most 5,000 events or 20 MB (the oldest go); deltas of a finished message are removed. Sequence numbers of a run start at the
time of its start times 1000, so a cursor of an earlier run is told apart: `reset` with `restarted`. A cursor older than the log gets `log_truncated`.
After a reset all kept events follow it. `/clear` (`conversation_reset`) stores the new conversation id, asks the person to name the new session ("Asking for a name after `/clear`" in [terminals.md](terminals.md)), empties the log and sends `reset` with
`conversation_reset`.

History is read from the transcript file of the session's Claude home by `lib/claude-transcript.js`: the chain of parents from the newest message, so
rewound branches, sidechains, meta rows and compaction summaries are left out. The SDK's `getSessionMessages` is not used: it reads the Claude home of
the server process, not the session's.

**A page is read from the end of the file.** `historyPage` reads parts from the end backwards, 256 KiB first and each twice the one before (at most
16 MiB), cut at newlines on bytes so that no character is split, and follows the chain only as far as the page needs: for `before`, until that message
and its page are found. A parent that is not in what was read is looked for further back, up to the whole file, so the result is that of a full read,
and a transcript over 256 MiB still gives its pages. `next` stays a uuid of the main thread. `readConversation` (search, export) and the to-do list read
everything, up to 256 MiB.

**Messages written while a turn ran.** Claude Code writes what was handed to it during a turn as an `attachment` entry of type `queued_command`
and never as a `user` entry, so history, search, export and the newest-message lookup read these too. One is the person's message when its
`commandMode` is `prompt` (not `task-notification`), neither it nor its entry is `isMeta`, the entry is not a sidechain's, and it passes the rule of
a `user` entry: `origin.kind`, when there is one, is `human` (a message of another agent or session has `peer`; the chat's own sends have no origin),
and without an origin the text is not a task notice as a whole. It is returned as a `user` message with `uuid` = `source_uuid` (the id the page sent
it with, so the live row and the history row are one; the entry's own uuid without one), the time it was handed over, and its `origin`. It stands at
its place in the chain, after the result of the step it came in at, as it is drawn live. A message stands once: of two entries that hold it (a `user`
entry, another hand-over) the newest. A queued task notice adds no note, as before.

**Sub-agents.** What a sub-agent did is read from `<transcript without .jsonl>/subagents/agent-<agentId>.jsonl` (the `agentId` of the call's
`toolUseResult`), its last 200 messages, with `parent_tool_use_id` set to the call. A sub-agent whose call has no result yet, or whose file is gone, is
not in the history; live events have `parent_tool_use_id` from the SDK. The rule: **a page holds the messages of the sub-agents whose calls it holds**,
whenever they were written. Each is placed by time after the call (a sub-agent in the background answers its call at once and writes later), and what
was written after the page's newest message stands at its end. The page draws them under their call, so they look the same whichever page they came in,
and no page gives a message twice or holds one whose call it lacks. An answer whose call is nowhere in the conversation goes to the oldest page.
`limit` counts main-thread messages.

**`fill=1`.** The page goes on past `limit` until it shows 12 messages of text (the person's, or an answer with text; `FILL_TEXTS`), or holds 400
main-thread messages (`FILL_MAX_MESSAGES`), or about 1.5 MiB (`FILL_MAX_BYTES`), whichever comes first. One request then fills a screen. An older Engine
ignores it.

**No picture data.** The history answer leaves out the data of `image` and `document` blocks (in what the person sent and in tool results) and the
base64 data in `tool_use_result`; the blocks keep their place and media type, and the page only counts them. Export is unchanged.

A `user` entry carries `origin` in the answer when Claude Code recorded one (`origin.kind`: `human`, `task-notification`, `peer`, ...). Only `human`, or no
origin, is the person's message. When a background task ends, Claude Code writes a `user` entry that holds a `<task-notification>` element; the view
shows a dim note instead of it (also for an entry without an origin whose whole text is that element). A notice that arrives during a turn is not a
`user` entry (it is an attachment of the running turn) and has no note. Any other non-human origin is left out unless it stands for an interruption or a
compaction. Search and the Markdown export leave such text out; the JSON export keeps it with its `origin` (`notThePersons` in
`lib/claude-transcript.js`).

## Copies and links of a chat session

A chat's processes have the clipboard and link shims of a terminal first in PATH and its hook token, but no controlling terminal. Links go to the page as
in a terminal ("Links opened by programs" in docs/design/open-links.md). A copy (`pbcopy`, `xclip`, `xsel`, `wl-copy`) cannot go out as OSC 52, so the
shim (`ta_copy_to_server` in `scripts/clipboard-shims/osc52-lib.sh`) posts the text to `POST /api/tcli/clipboard-copy` (`routes/clipboard-copy.js`: the
terminal's hook token, only from this machine, UTF-8, at most 64 KiB, 10 in 10 s). The host sends `copy` `{ id, text, agent }` to the pages that read the
session's stream; it is not kept in the log, so a page that connects later offers no old copy. The page shows the copy bar (Copy / Dismiss; the Mac app
writes at once while the person uses the session). A linked engine passes the event through its stream. The real command still runs on the engine.

## Switching between terminal and chat

Capability `terminal:claude-chat-switch`. `POST …/chat/switch { ui: 'terminal' | 'chat', force?: boolean, command?: string }` (`command`: "Command screens" in [claude-chat-commands.md](claude-chat-commands.md)) on any Claude session row, whichever way it
runs now -> `{ terminal_id, ui, changed, dropped, returned?, continued? }` (`changed: false` when it runs that way already; `dropped` counts waiting
messages that were not sent, `returned` holds their texts, for the page to put back into the input box; `lost_attachments` counts those whose attachments are not kept). A busy
refusal also carries `state` (`running`, `waiting`, `background` or null), `queued` and `attached` (waiting messages with attachments, which are refused
without `force` even when no process runs). The answer comes after the old way has ended: at most about 10 s. The row keeps its id, title, order, T-Attention task and Recent entry.

- **To the terminal.** 409 `CHAT_SESSION_BUSY` while a turn runs, a request waits or messages wait on a live process, unless `force` (the turn is
  interrupted, the queue dropped). The host ends the SDK process and waits for the program to exit (SIGKILL after 6 s), sends the event
  `{ type: 'switched', ui: 'terminal' }` and closes the event streams. The row's `ui` becomes NULL and the terminal starts with
  `claude --resume <the same id>` (a new conversation with that id when there is no transcript yet), with the chat's model (Official; else the
  backend's usual flag), effort and permission mode, and the name as for every terminal.
- **To the chat.** 409 `CHAT_SESSION_BUSY` while the terminal is busy (below), unless `force`. The terminal's
  WebSocket is closed with **4011 `SWITCHED_TO_CHAT`** (the page shows the chat and does not reconnect), the shell ends the documented way of closing a
  terminal, and the switch waits until it and what ran in it are gone. Then `ui` is `chat`, with the conversation id the terminal last had; the next
  message resumes it. No process starts before that message.
  **The chat goes on with the terminal's model, effort and permission mode** (`lib/terminal-session-settings.js`), read before the terminal is ended
  and written into the chat's saved settings, so the footer shows them at once. Sources:
  - Permission mode: the mode line under Claude Code's input box ("bypass permissions on", "manual mode on", ...), which follows Shift+Tab at once;
    only the rows under the box count. Without it (a question instead of the box, a hint in its place, Claude gone), the transcript: the mode of the
    newest message, or a later `permission-mode` line if that is more careful (one written as a process ends, or by a chat process, does not count:
    it can say `auto` for a session in another mode). `bypassPermissions` is carried from the screen only.
  - Model and effort: the newest answer of the main thread (`message.model`, `effort`), and a later `/model` or `/effort`. An alias or a `[1m]`
    name the chat or the defaults of new sessions use is kept when it stands for that model. A provider backend carries the mode only.
  - A terminal started from the chat remembers when (`terminal_at`): older records do not replace a value the chat already holds.
  - What cannot be told stays as the chat had it, else as before (the settings files). Any error carries nothing.
  - Not covered: a model or effort given only as a start flag of a terminal that has had no message; a change of model by the picker whose output
    names no model (such as "Default"); a `[1m]` choice the transcript does not show.
- **What counts as busy in a terminal.** `waiting` (a waiting request), `running` (the activity state, or Claude's own "esc to interrupt" on the screen,
  also when a silent turn's state went back to done), `background` (the turn is over, but sub-agents, background commands, tasks or monitors of the
  session still run: `runningBackground`, the count the lists show) or `unknown` (no activity tracker, or the terminal cannot be read). At the shell
  prompt Claude is gone, so only the activity state counts. Before a terminal's Claude
  has reported a turn (just started or resumed), what it draws is not work: it is idle for the switch, the session list and `tcli session list`
  (`drawingOnly` of `lib/terminal-activity.js`). Without that, the drawing of a resumed conversation read as a turn for some seconds.
- **Going on after a forced switch.** When `force` cut off a running turn or a waiting request (never output that only looks busy), the new view is told once to go on
  (`SWITCH_CONTINUE_TEXT`, `continued: true`): the chat gets it as a message (source `switch`), the terminal gets it typed by the rules of the continue
  after a restart (only into Claude's input box, never a shell or a question of its start, at most once; "Continuing an interrupted turn" in
  terminals.md). A folder used only from chat was never trusted in a terminal, so Claude may ask about it first: the person answers, and the text
  follows. When the input box does not show within 3 minutes, or the person used the session first, nothing is typed and the terminal shows a bar
  ("Your last turn was cut off and was not continued...", control message `continue_skipped`, also in `history`) until a turn starts. Switching back
  before it was typed cancels it. An idle switch sends nothing. Waiting messages are never typed: they go back into the page's input box.
- **The Recent list** follows: the page that switched updates the session's entry at once, shown or not (`noteSwitched` in h5.js), and a page that shows a session switched elsewhere notes it when its view follows (`noteShown`). Other devices get it through the shared page state ("Data" in shared-page-state.md). A switch no page performs (`tcli`) of a session no page shows reaches the entry when the session is next shown.
- **The page's events.** `switched` on the chat stream, close code 4011 on the terminal socket. Another page also sees `ui` change in the terminal list.
- **One writer.** While a switch runs, a message is 409 `CHAT_SWITCHING`, no terminal starts for the row, and a second switch is `CHAT_SWITCHING`.
- **Refused.** `CHAT_SWITCH_UNSUPPORTED` (not a Claude session with a conversation id, the default terminal), `TASK_ARCHIVED`,
  `CHAT_SWITCH_BACKGROUND` (the conversation runs as `claude --bg`), `CHAT_SWITCH_FORK_PENDING` (a fork that has not started), `INVALID_SESSION_UI`
  (400, a bad body), `CHAT_SWITCH_FAILED` (500; the old program did not end, or the terminal did not start and the row stays a chat). A session of
  another backend can be switched both ways: the chat supports the backends.

**Existing sessions move to the chat** (the owner's decision, 2026-12-28, prototype `pr-zh1zmgyp1o`). The terminal list marks a Claude terminal row
`chat_auto: true` while its view was never switched and it has no start command; opening such a row the page sends `POST …/chat/switch { ui: 'chat',
auto: true }`. An older engine sends no mark, so it is never asked. Nothing is forced and nothing fails: the answer has `changed: false` when the
session is busy (it is tried again at the next opening) or when the switch would lose something: a restart's continue prompt still waits, a question at
Claude's start shows, and, once anything was typed into the shell, Claude is not at its empty input box (text not sent, a shell prompt, another screen)
or its command line carries an option given by hand (`--add-dir`, `--append-system-prompt` and such; `startedWithOwnOptions`). A background session
(`claude --bg`) answers `refusal`. Every switch that happens sets `task_terminals.view_chosen`, after which the session never moves by itself; the
column goes with a moved task. A session switched to the terminal before this has `terminal_at` in its chat state and counts the same.

## Commands and mentions

Capability `terminal:claude-chat-commands`. `GET …/chat/commands` -> `{ commands: [{ name, description, argument_hint, aliases, source,
usable_in_chat, reason? }], known }`. A command is used by sending `/name arguments` as a message.

- The list is the SDK's `supportedCommands()`, else the names of the `init` message. `source`: `builtin`, `plugin` (a `name:` prefix), `skill`, `project`
  or `user` (a file of that name under `.claude/commands` or `.claude/skills` of the working folder or the Claude home), else `other`.
- `usable_in_chat: false` with `reason: 'terminal_only'` for the names the `init` message reports as `terminal_slash_commands`.
- `known`: `session` (this process), else what was last seen, without starting a process: `folder` (the same working folder), `other_folder` (another,
  its project commands left out), `none`. Kept in `claude_chat_commands`, 100 folders.
- `@` files need nothing new: `GET <tasks base>/<task>/files/names?terminal=<terminal>&q=&limit=` answers for a chat row's working folder.

## Attachments

Capability `terminal:claude-chat-files`. `images` as before. `files` are `{ name, media_type, data }` (base64) or `{ path }`, a file inside the
session's working folder (relative or absolute; a link out of it is not followed). The Engine has no upload folder (a terminal's pasted images go to
object storage), so nothing else is read by path. Images 3.75 MiB (5 MiB as base64) and 8000 pixels a side ("Large pictures" below), PDF (`application/pdf`) 10 MiB, text (`text/*`, JSON, XML, or a file by path that
is UTF-8 text) 1 MiB; 10 attachments and 30 MiB per message. They reach Claude as `image` and `document` blocks. 415 `CHAT_ATTACHMENT_UNSUPPORTED`,
413 `CHAT_MESSAGE_TOO_LARGE`, 404 `CHAT_ATTACHMENT_NOT_FOUND`.

**Large pictures.** The person may add a picture of up to 20 MB in the page. The model takes less (10 MB as base64 on the Claude API, 5 MB on
Bedrock and other providers; 8000 pixels a side, and less once a request holds more than 20 pictures; a picture stays in every later request), so
`fitImage` (`scripts/h5-shell/chat/chat-image.mjs`) sends a file as it is only when it is PNG, JPEG, GIF or WebP, at most 2 MiB and 2000 pixels a
side. Otherwise it is drawn again in the browser at most 2000 pixels a side: PNG for a lossless source while that fits 2 MiB, else JPEG (quality
0.92 to 0.75, on white), then smaller. A large GIF becomes a still picture. The original is not kept: the sent picture is what the transcript has
and the page shows. The host has no image library, so it does not scale: it refuses a picture over its limits (a file by `path`, another client),
which keeps the API from refusing it and every request after it.

## Pictures of the person's messages

Capability `terminal:claude-chat-pictures` (a linked engine without it: the proxy answers 501 `CHAT_UNSUPPORTED`, and the page shows "1 image").
An engine that has it says `pictures: true` in the snapshot, `pictures: [{ width, height } | null]` in the live `user` event of a message with
images, and `size: { width, height } | null` on each image block of a `user` message in history (tool results excluded). The sizes are read from the
header bytes of PNG, JPEG (with the EXIF turn), GIF and WebP (`lib/picture-size.js`, which the page uses too).

`GET .../chat/pictures/<message id>/<index>` answers one picture's bytes; `index` counts the message's image blocks from 0. The id is the
transcript's uuid (history) or the page's own id (the `user` event). The host answers from memory while the message waits or was just sent (8
messages, 32 MiB of base64 for all sessions); else a worker reads the transcript from its end and parses only the lines that name the id: the
`user` entry with that uuid, or the `queued_command` attachment with that `source_uuid` (a message handed over while a turn ran). Only PNG, JPEG,
GIF and WebP by their signature, with that `Content-Type`, `X-Content-Type-Options: nosniff` and `Cache-Control: private, max-age=31536000,
immutable`; the access checks of history; else 404 `CHAT_PICTURE_NOT_FOUND`. The `/v1` route and the forwarding (piped, not buffered, through the
service link too) are the same.

## Context, cost, to-do list and background tasks

Capability `terminal:claude-chat-progress`. In the snapshot and as events:

- `usage: { context: { used, total, percent } | null, session: { input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, turns,
  duration_ms }, last_turn: { the same without turns } | null }`. `context` is the one of `info.context`. `cost_usd` is `null` when the SDK reports no
  cost (a subscription login may report none); `info.cost_usd` stays 0 then. The totals count the turns of this chat, not of a terminal.
- `todos: [{ id, content, status, active_form? }]`, from `TodoWrite` or `TaskCreate` / `TaskUpdate` / `TaskList` of the main thread.
- `tasks: [{ id, tool_use_id, type, description, status, background, output_file, summary, started_at, ended_at }]`, the last 50, from the SDK's
  `task_*` messages; each of the following only when known (an older engine sends none, so the page needs no capability):
  - `agent_type`: a sub-agent's own type (`subagent_type` of `task_started` / `task_progress`).
  - `tokens`: `usage.total_tokens` of `task_progress` and `task_notification`.
  - `monitor: true`: the task of a `Monitor` call. The SDK reports it as `task_type: 'local_bash'`, so the call's `tool_use` id says it.
  - `last_event_at` (ms): a monitor's newest event. The SDK's stream carries no message for an event (also not with replayed user messages); the
    transcript does (the queued `<task-notification>` with an `<event>`), so while a monitor runs the host reads what the transcript gained every 5s
    (`lib/chat-monitor-events.js`). A sub-agent's monitor writes into the sub-agent's transcript and has none.
- `GET …/chat/tasks/<id>/output` -> `{ id, output, truncated }`, terminal codes removed and secrets masked. Of a command that runs: Claude Code's own
  `get_task_output` (the SDK's `getTaskOutput`: the last 8 KiB; at most 4s); of an ended one: the last 64 KiB of the reported file. 404
  `CHAT_TASK_NOT_FOUND`.

Capability `terminal:claude-chat-stop-task`. `POST …/chat/tasks/<id>/stop` stops one running sub-agent or background command with the SDK's
`stopTask` -> `{ ok: true }`; its `task_notification` then says `stopped`. 404 `CHAT_TASK_NOT_FOUND`, 409 `CHAT_TASK_NOT_RUNNING` (ended already, or
no process), 409 `CHAT_TASK_NOT_STOPPABLE` (the SDK refuses it). `info.stop_task: true` says that the engine can do it.

### Progress of a long command

A command that runs in the background may say how far it is, and the chat shows it ("The side panel" in [claude-chat-page.md](claude-chat-page.md)). A task then has `progress: { done, total, failed?, eta_seconds?, label?, fails?, running?, at }`, only when something was said (an older engine sends none), kept after the task ended and never stored.

- **Who says it.** `tcli progress <done> <total>` (`scripts/tcli-progress.js`) from any command, and the test runner itself (`scripts/progress-report.js`, which both use). Each report says the whole state. Neither ever fails its caller, and both do nothing outside a session, with an older server, or with `TA_PROGRESS=off` (the runner sets it for its test processes).
- **Which task.** Claude Code writes the output of each background command into `.../tasks/<task id>.output`, and the shell it starts keeps that file as its output also when the command sends its own output elsewhere (`> log 2>&1`, a pipe). The reporter walks up from its own process to the nearest one that has such a file as output or error (`ps` with `lsof`; `/proc` on Linux). dash (the `/bin/sh` of Debian and Ubuntu) redirects in the shell itself while a lone redirected command runs and keeps the original output on a descriptor from 10 up, so of a shell every descriptor counts, of another program only 1 and 2. So several commands that run at once are told apart, and a foreground command, which has no such file, reports nothing. This depends on how Claude Code starts commands: if that changes, the reports stop and nothing else does. `test/task-progress.test.js` starts real processes of this shape with every shell the machine has.
- **To the server.** `POST /api/tcli/progress { id, ... }` (`routes/tcli-progress.js`), the terminal's hook token, this machine only. The words are cut to their limits and secrets masked (`cleanProgress` in `lib/chat-progress.js`). The same numbers again within 30 s change nothing; a report that comes before the SDK names the task waits for it. A terminal session takes no notice. A linked engine's chat is served by that engine, so nothing is forwarded.

**Stop of a turn and background tasks.** The SDK option `perTaskStopAffordance` is declared, so Stop of a turn ends the turn only, as Esc does in the
terminal: background sub-agents and commands go on. With only background tasks left there is no turn and so no Stop button; the interrupt route then
changes nothing. Claude Code's result of a stopped turn does not say that the person stopped it (its `errors` can be only an internal
`[ede_diagnostic]` line), so the host adds `stopped_by_person: true` to the failed `result` it forwards after an interrupt (also in the event log),
and the page shows "Interrupted" for it. The chat keeps saying what runs (the footer's count and the side panel; the classic status line "2 subagents working"), and the panel stops them one
at a time or all ("Stop all tasks"). The SDK allows this only where a `stop_task` can be delivered (it still ends the tasks of a run whose input is
closed); the host's input is a stream that stays open as long as the process. The process is not ended for being idle while a task runs. What ends the
process (closing or restarting the session, switching it to the terminal) still ends its tasks.

## The branch

`info.branch`: the branch of the working folder, read from `.git/HEAD` without running git (`lib/git-branch.js`; a `.git` file of a linked worktree
or submodule is followed into the repository's `.git`; a detached head gives the short commit), when the chat starts and after each turn. No key
where the folder is no repository; `null` when there was one and it is gone.

## Suggested next message

The host asks for it with the SDK option `promptSuggestions`. A `prompt_suggestion` message after a turn's result becomes `info.suggestion` (at most
2,000 characters), so a page that opens later has it; it is not sent on as an `sdk` event. The host reads the stream as long as the process lives, so
one that comes late is still taken. It is dropped when it arrives while the next turn runs or a message waits, and it becomes `null` when a message is
sent or a turn starts, and when the person closes its line: `POST …/chat/suggestion/dismiss` with `{ text }` (the one they saw; a newer one is left),
capability `terminal:claude-chat-suggestion`. The host also shows none in plan mode or after a reply that was stopped. The SDK makes it with one small extra request per
turn, which reuses the turn's prompt cache.

**No suggestion is not a fault** in these cases, all the SDK's own: on the first message of a conversation; after an API error; in plan mode; while the
account is near or at its plan usage limit; after an interrupted reply, when one was already tried for the last finished one; for turns that run with no
action by the person, such as those of finished background tasks (only some of them get one); and when the person switches it off with
`promptSuggestionEnabled: false` in their Claude settings or the env var `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`. The SDK may also just give
none.

## Search and export

Capability `terminal:claude-chat-search`. `GET …/chat/search?q=&limit=&before=&kind=` (`kind`: `you`, `claude` or `tools`; the page's parts are in
docs/design/claude-chat-history.md) -> `{ matches: [{ id, uuid, anchor, tool_use_id?, kind, tool_name?, parent_tool_use_id,
timestamp, snippet, ranges: [[start, end]] }], next }`: the whole transcript (sub-agents included), newest first, plain text, case ignored, CJK too;
`kind` is `user`, `assistant`, `tool_use` (name and input) or `tool_result`; limit 30 (at most 100), `before` is `next` of the last answer. 400
`CHAT_SEARCH_INVALID` (empty, over 200 characters).

Capability `terminal:claude-chat-export`. `GET …/chat/export?format=md|json&thinking=1` is a download named after the session. `md`: the texts, each
tool call as a line with folded details; sub-agents' own messages are left out. `json`: `{ session_id, title, exported_at, messages }`. Thinking only
with `thinking=1`; secrets masked, attachment data left out, paths kept. 400 `CHAT_EXPORT_INVALID`.

Rewind and fork (docs/design/claude-chat-history.md; capabilities `terminal:claude-chat-rewind` and `-fork`): `POST …/chat/rewind/preview`
`{ message_id }`, `POST …/chat/rewind` `{ message_id, mode: both|conversation|files }`, `DELETE …/chat/rewind`, `POST …/chat/fork`
`{ message_id? }` (201, the new session's row). `GET …/chat/history?around=<uuid>` gives one page back to that message.

Both give up with 504 `CHAT_SEARCH_TIMEOUT` ("Reading transcripts"); history with 504 `CHAT_HISTORY_TIMEOUT`.

## Activity, T-Attention and presence

- **Activity.** Each entry has a tracker of its own (`lib/chat-activity.js`, the interface of the terminal tracker) driven by the host: a turn starts and
  stops it, a request makes it wait. The hooks of the process report through the same hook route with the session's token, and `reportHook` gives them to
  this tracker; both say the same, and a report twice changes nothing. The dots, the unread "done", the waiting kind, live lists, "Update all", usage
  time and `promptState` read it like a terminal's.
- **Open and background work.** A chat has no terminal socket, so the activity feed's `live` lists it while its Claude process runs or while it is open
  (`open` of `host.sessions()`). A chat is open from the moment a page subscribes to its event stream or its process starts, until it is closed, fails, is
  handed over or deleted, or the server restarts (the flag is in memory only). The idle recycle of the process and the stream of a page coming and going
  (a hidden tab, a locked phone, a reconnect) do not change it, so the host reports no change for them. The background tasks and sub-agents of a chat are
  counts in memory, so the stream reads them with every message (`liveSubagents`), not with the 5s timer that reads transcripts.
- **T-Attention.** Questions and plans are reported by the `PreToolUse` hooks of the Claude listener, which run under the SDK: the host does not double
  them. Whether the `Notification` hook for a permission prompt fires under the SDK is not certain, so for `permission` requests the host itself sets the
  task `claude:<session id>` to `waiting_user` with the reason "Claude needs your permission to use <Tool>", on the main engine when tasks live there,
  and takes it back (`working`, or `review` when cancelled). It only changes a task that exists, and only takes back a waiting one, so it is harmless
  when the hook reports the same.
- **Where the listener comes from.** A chat process gets what a terminal session gets: the environment (hook token and address, `TA_ATTENTION_URL` /
  `TA_ATTENTION_TOKEN` / `TA_ATTENTION_HOOK`), and, because the SDK is not told which settings to load, the user settings of the session's Claude home,
  which is where "Install on this machine" writes the listener hooks. An install without the listener has no T-Attention task for either kind.
- **Presence.** `POST …/presence` feeds the same presence as the terminal WebSocket (`lib/terminal-presence.js`), so notifiers stay quiet while a page
  shows the chat.

## Other features that reach a session

A scheduled prompt, a message from another session and the desktop window send to a chat as a message (`source` schedule, session, widget). Interrupt
from those places interrupts the turn. A chat turn is timed by the usage time like a terminal's; the plan usage reader has its own query and does not
touch a chat.

## The real check

The tests use a scripted stand-in for the SDK, so before a release the coordinating session runs, once and with the owner's approval:

```sh
node scripts/claude-chat-real-check.js --real --claude-home <the Claude home whose login is used> [--model haiku] [--json <file>]
```

It starts a server of this checkout on a free port with temporary data and agent homes, except the Claude home given (`TA_CLAUDE_HOME_UNTOUCHED=1`: T-Agent
seeds nothing into it), makes a task whose folder is new and holds `note.txt`, and runs one chat session through the HTTP API with real turns. The program
is the managed `claude` when it is installed (`--claude-bin` names another). At the end, also after a failure or Ctrl-C, it stops the server and its
children, removes its temporary folders and, of the Claude home, only the `projects` folder of its own task folder (Claude Code itself may keep other
notes there, such as its prompt history). `--only <step,...>` (names or numbers), `--verbose`, `--keep` keeps the folders, `--fake` runs the steps against
`test-support/fake-claude-person.js` (the test). A fake run can start nothing of Claude Code: from the moment its server
is loaded, loading the real SDK and starting a program named `claude` throw (temporary homes alone do not keep a test from a login in the macOS
Keychain), a stand-in program is named in place of the installed one, `HOME` is a temporary folder, and each step records which SDK served it (`sdk` in
the JSON; `real` fails the step). The first line names the program the server started and the version it reported. Each step prints `PASS`, `FAIL <reason>` (with the session's state, its
error code and detail, and the server's last `[claude-chat]` line) or `NOT SEEN` (it could not be observed, not proof of a fault). When Claude never
started, the other steps print `SKIPPED` and the script ends at once. `--verbose` adds the kinds of the events of each step, without content;
the exit code is 0 without a FAIL.

The listener of step 2: a temporary Claude home (`--fake` without `--claude-home`) gets it installed as "Install on this machine" does. A home that
was given is never written to: one without the listener hooks gets them for that run only, in the settings given at the start, and step 2 says which.

`--page` also drives the page itself (see "The page mode" below).

| Step | What it proves |
| --- | --- |
| 1 session | the start options are accepted; `init` info, streamed deltas, a tool call and its result, a success; the states none, starting, running, idle; whether state events come |
| 2 hooks | the activity hooks reach the server, the state goes running then done, the Claude listener makes `claude:<session id>`, at review after the turn |
| 3 allow | a permission request with suggestions, the task waits, whether `Notification` also fires, allowing runs the tool |
| 4 deny | a refusal with a message reaches Claude and nothing is written |
| 5 question | `AskUserQuestion` arrives as a request and the answer is used |
| 6 plan | the plan arrives with its text; keep planning, then approve with a mode; the mode reported afterwards |
| 7 queue | a message sent during a turn is queued and delivered; interrupt ends the turn and keeps the queue |
| 8 history | the transcript is read in pages, with tool results |
| 9 resume | an ended process is resumed and remembers |
| 10 compact | the order of `compact_boundary`, `conversation_reset` and `init`; the new id is kept |
| 11 rename | the name is in the transcript as the SDK lists it, and stays after a turn |
| 12 commands | the session reports its commands, `compact` usable |
| 13 attach | a text file of the folder is read as a document; usage totals and context |
| 14 search | a match with its range |
| 15 export | both formats |
| 16 switch | to the terminal and back: the conversation is remembered |
| 17 views | a session of its own, started in the terminal: a prompt, to the chat (history shows both), a message there, back to the terminal (`--resume`, the same id), and one forced switch during a turn (the continue text once, the turn goes on) |
| 18 restart | a waiting message is delivered after the server is stopped and started |
| 19 suggestion | in a conversation of its own: after a second or third turn a `prompt_suggestion` reaches the page (read for 45 seconds after each), and is dropped when the next turn starts (`NOT SEEN` when the SDK gives none) |
| 20 stop-task | a background command runs, is stopped by the stop route, its state is `stopped` and its process is gone |
| 21 stop-turn-keeps-tasks | Stop of a turn leaves the background command running; stopping every task ends it |
| 22 branch | `info.branch` of a work folder made a repository, and after a turn that switches the branch |
| 23 close | closing leaves no `claude` process |

Step 17 alone (`--only views`, four turns) opens the terminal as the page does (`scripts/claude-chat-real-check-terminal.js`). With a real Claude it
reads the screen through a terminal emulator (`@xterm/headless`, which also answers the program's queries), answers the question whether the temporary
task folder is trusted by moving the pointer onto "Yes" and reading it there before Enter (any other question fails the step), types only into
Claude's input box (`lib/claude-screen.js`, `test/claude-screen.test.js`), and names the model in the server's defaults for new
sessions. The turns' ends are the hooks that come with every T-Agent terminal, so the Claude home needs none. `--verbose` prints each part with its
time (while it waits for the input box, a line whenever the screen's kind or the box's rest changes; a wait longer than 20 s keeps the screen and the rows that were
changing, also when the step passes); a failure writes the terminal's last lines to `<json>.terminal.txt` (or a file in the temporary folder), and prints the kinds of the
transcript's entries and the server's last messages.

### The page mode

`node scripts/claude-chat-real-check.js --page --shots <dir> (--real --claude-home <path> | --fake)` (`scripts/claude-chat-real-check-page.js`) opens
the real page of the check's server in headless Chromium at 1440x900, creates a chat session through New session, sends a message that reads `note.txt`,
then one that needs a file write and answers the request with "Allow once"; it does the same again in a second session at 390x844 (touch). Its steps are
`page-answer`, `page-request`, `page-phone-answer`, `page-phone-request`, `page-status` (the status row names the session's model, effort and mode),
`page-mode` (Plan from the row's menu, confirmed by a message of the SDK) and `page-running` (the time of a running command goes on), run instead of the
steps above. It saves `page-status.png`, `page-mode.png`, `page-running.png`, `page-answer.png`,
`page-request.png`, `page-done.png` and the same three as `page-phone-*.png` into the folder of `--shots`. The work folder is the temporary one. Without
Playwright or its Chromium it says so and exits 4. Its browser contexts load as with "The last session" (`markSessionView` of `scripts/browser-test-wait.cjs`, the same mark as the browser preload's), so T-Attention does not open over the task list; the server's shared setting "Open at start" is not changed.

## Left out

- Restore of idle processes after a restart.
- `/resume` in a terminal on a conversation that a chat holds is not refused (above).
