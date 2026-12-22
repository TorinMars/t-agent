# Claude chat sessions

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A kind of session in a task, "Claude chat", beside the Claude terminal: the same Claude Code, run through the Claude Agent SDK instead of a PTY, so the page
draws the conversation itself. This file describes the server side (`services/claude-chat.js`, `routes/claude-chat.js`, `lib/chat-*.js`,
`lib/claude-transcript.js` and the chat parts of `routes/terminal.js`). It is a part of Sessions, not an app.

One conversation runs one way at a time: two writers of one transcript lose messages. A chat row never gets a PTY; a chat does not start while a Claude
terminal of this server runs the same conversation, and an idle chat process is ended when a terminal starts it.

## Data model

A chat session is a `task_terminals` row with `agent = 'claude'` and `ui = 'chat'` (`ui` NULL is a terminal; a column added by migration, no schema
version). `POST …/terminals { agent: 'claude', ui: 'chat', title?, session_id?, backend? }` makes it; `ui` with another agent, with `fork_from` or with a
start command is 400 `INVALID_SESSION_UI`. `agent_session_id` is set at creation: a new UUID (passed to the SDK as `sessionId` at the first start and as
`resume` once a transcript exists), or `session_id` to open an existing conversation (always `resume`; a chat row of the task that already has it is
answered instead, with `existing: true`). The terminal list rows carry `ui: 'chat'`. A moved task keeps the column.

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

### Defaults and the flag mapping

The saved defaults of new Claude terminals (Settings, "Claude") apply to a new chat:

| Terminal flag | SDK option |
| --- | --- |
| `--model X` | `model: 'X'` (Official only) |
| `--effort X` | `effort: 'X'` (Official only) |
| `--permission-mode X` | `permissionMode: 'X'` (`bypassPermissions` also sets `allowDangerouslySkipPermissions`) |
| no `--permission-mode` | `permissions.defaultMode` of the project's local, the project's, then the user's settings file, else `default` |

The SDK would otherwise choose a mode of its own, so `permissionMode` is always given. An existing conversation opened as a chat gets no default model;
on Official it gets the model its transcript names, as a terminal resume does. Switching to `bypassPermissions` while it runs is only possible when the
process was allowed to at its start (409 `CHAT_MODE_NOT_ALLOWED`).

### State

`none` (no process yet, nothing sent), `starting`, `idle`, `running`, `waiting` (a request is open), `stopped` (ended by a control, a crash or a
shutdown; `error.code` `CHAT_STOPPED` after a crash), `error` (`CHAT_START_FAILED`, `CHAT_SIGNED_OUT`). A turn ends at `session_state_changed: idle`, or
at `result` for a program that sends no state events. Error events carry a fixed message and at most a cleaned first line (no paths, addresses or long
token-like strings).

### Lifecycle

The first message starts a process. It is closed after 15 minutes without a turn, an open request, background tasks or queued messages (the row and the
log stay; the next message resumes). At most `claude_chat_max_live_v1` processes run (default 8, 1 to 32, `tcli settings`
`sessions.claude-chat-limit`; there is no control on the page yet): a further start ends the idle one used longest ago, and answers 429 `CHAT_LIMIT`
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
handed to Claude, not when it is accepted; the `queue` event lists what waits. A repeated `id` is answered without a second send.

## HTTP API

On `/api/tasks`, `/v1/tasks` (token scope `terminal:execute`, the token's own tasks) and `/api/remote-servers/<id>/tasks` (forwarded; capability
`terminal:claude-chat`, else 501 `CHAT_UNSUPPORTED`), under `<task>/terminals/<terminal>/chat`:

| Call | Body and answer |
| --- | --- |
| `GET` | `{ ui: 'chat', session_id, live, state, error?, turn_started_at?, info, pending, queue, first_seq, last_seq }` |
| `GET /events?after=<seq>` | Server-Sent Events, each `data` one `{ seq, at, type, … }`; `: ping` every 20 s |
| `GET /history?before=<uuid>&limit=<n>` | `{ messages: [{ uuid, type, message, parent_tool_use_id, timestamp, tool_use_result? }], next }`, limit 100 (at most 500) |
| `POST /messages` | `{ id, text, images?: [{ media_type, data }], priority?: 'next' \| 'later' }` -> 202 `{ id, queued }`; 200,000 characters, 10 images of 5 MiB (png, jpeg, gif, webp), 50 queued |
| `DELETE /queue/<id>` | `{ ok: true }`, 409 `MESSAGE_NOT_QUEUED` |
| `POST /interrupt` | `{ ok: true }`; the queue stays |
| `POST /requests/<id>` | `{ decision: 'allow' \| 'deny', remember?, message?, answers?, mode_after? }` -> `{ ok: true }`; 409 `REQUEST_GONE`, 400 `INVALID_REQUEST_ANSWER` |
| `POST /settings` | `{ model?, permission_mode?, effort? }` -> `{ info }`; 400 `INVALID_CHAT_SETTINGS`, 409 `CHAT_MODE_NOT_ALLOWED`, 502 `CHAT_SETTINGS_FAILED` |
| `POST /presence` | `{ visible, client? }` -> `{ ok: true }`; repeat it every 15 s while the chat is visible (it holds 50 s) |

Errors are `{ error: 'CODE', message? }`: `CHAT_NOT_CHAT` (409, the row is a terminal), `CHAT_LIMIT`, `CHAT_START_FAILED` (409 when a Claude terminal
runs the conversation), `TASK_ARCHIVED`, `CHAT_MESSAGE_INVALID`, `CHAT_MESSAGE_TOO_LARGE`, `CHAT_QUEUE_FULL`, a missing provider key
(`<ID>_KEY_MISSING`). A failed start or a missing sign-in of an accepted message shows as the state.

### Events

`sdk` (`message`: the SDK message unchanged, unknown types included), `delta` (`message_id`, `index`, `kind` text, thinking or tool_input, `text`,
`parent_tool_use_id`; merged to one per 50 ms and block, main thread only), `user` (`id`, `text`, `images` count, `source` page, session, schedule or
widget), `request`, `request_resolved` (`id`, `outcome`), `state` (`state`, `error?`, `turn_started_at?`), `queue` (`items`), `info` (`info`), `reset`
(`reason`, `session_id`: drop everything, read the snapshot and the history again).

The log is in memory, at most 5,000 events or 20 MB (the oldest go); deltas of a finished message are removed. Sequence numbers of a run start at the
time of its start times 1000, so a cursor of an earlier run is told apart: `reset` with `restarted`. A cursor older than the log gets `log_truncated`.
After a reset all kept events follow it. `/clear` (`conversation_reset`) stores the new conversation id, empties the log and sends `reset` with
`conversation_reset`.

History is read from the transcript file of the session's Claude home by `lib/claude-transcript.js`: the chain of parents from the newest message, so
rewound branches, sidechains, meta rows and compaction summaries are left out. The SDK's `getSessionMessages` is not used: it reads the Claude home of
the server process, not the session's.

## Activity, T-Attention and presence

- **Activity.** Each entry has a tracker of its own (`lib/chat-activity.js`, the interface of the terminal tracker) driven by the host: a turn starts and
  stops it, a request makes it wait. The hooks of the process report through the same hook route with the session's token, and `reportHook` gives them to
  this tracker; both say the same, and a report twice changes nothing. The dots, the unread "done", the waiting kind, live lists, "Update all", usage
  time and `promptState` read it like a terminal's.
- **T-Attention.** Questions and plans are reported by the `PreToolUse` hooks of the Claude listener, which run under the SDK: the host does not double
  them. Whether the `Notification` hook for a permission prompt fires under the SDK is not certain, so for `permission` requests the host itself sets the
  task `claude:<session id>` to `waiting_user` with the reason "Claude needs your permission to use <Tool>", on the main engine when tasks live there,
  and takes it back (`working`, or `review` when cancelled). It only changes a task that exists, and only takes back a waiting one, so it is harmless
  when the hook reports the same.
- **Presence.** `POST …/presence` feeds the same presence as the terminal WebSocket (`lib/terminal-presence.js`), so notifiers stay quiet while a page
  shows the chat.

## Other features that reach a session

A scheduled prompt, a message from another session and the desktop window send to a chat as a message (`source` schedule, session, widget). Interrupt
from those places interrupts the turn. After a restart of the service nothing is restored or continued: the next message resumes.

## Left out in phase 1

- Switching a session between terminal and chat.
- A Claude terminal that resumes a conversation whose chat process is in the middle of a turn is not refused.
- Restart continuation and restore of processes.
- A page control for the process limit.
- Links that Claude opens and clipboard writes reach this computer, not the page.
- A chat that was deleted and is then written to by a scheduled prompt becomes a Claude terminal.
