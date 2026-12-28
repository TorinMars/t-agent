# Claude chat: shell commands, MCP and command screens

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

What the chat view does that Claude Code's terminal screen does besides messages (the owner's approved prototypes pr-8515qlrpch and pr-rhvaqqflp7).
The chat itself is in [claude-chat.md](claude-chat.md) and [claude-chat-page.md](claude-chat-page.md). The routes here are under
`<task>/terminals/<terminal>/chat`, check access as the other chat routes do, and are forwarded to a linked engine under their own capability (a linked
engine without it: 501 `CHAT_UNSUPPORTED`).

## Shell commands

A draft that starts with `!` is a shell command of the person, not a message.

**The server** (`lib/chat-shell.js`, `runCommand` in `services/claude-chat.js`; capability `terminal:claude-chat-shell`):

| Call | Body and answer |
| --- | --- |
| `POST /shell` | `{ id (UUID), command }` -> 202 `{ id }`; 400 `CHAT_SHELL_INVALID`, 409 `CHAT_SHELL_BUSY` (4 are running) |
| `POST /shell/<id>/stop` | `{ ok: true }`; 409 `CHAT_SHELL_GONE` |

- The command runs with the folder, environment and user of the session's Claude process (the process is started when there is none), at once, also
  while a turn runs. No terminal and no input. A limit of 10 minutes; 30,000 characters of each output stream (the beginning and the end); terminal
  codes are taken out. Stop of a turn does not stop it; closing or switching the session does. Output is never logged and not stored by T-Agent.
- When it ends, two user messages go into the conversation as Claude Code's terminal writes them: `<bash-input>` and `<bash-stdout>` with
  `<bash-stderr>` (its last line says `Exit code N`, `Command was stopped` or `Command timed out`). Both are sent with `shouldQuery: false`, at the
  next boundary of a turn or at once when none runs. Claude reads them with the next request (checked with Claude Code 2.1.358).
- Claude Code's setting `respondToBashCommands` (local over project over user settings; on by default) decides whether Claude answers: on, the output
  message is sent as a query; off, it is not.
- Event `shell`: `{ id, command, status: 'running' | 'done', at, cwd, exit_code, stdout, stderr, stopped, timed_out, truncated, duration_ms }` (the last
  seven when done). The snapshot's `shells` lists those of the running process. History gives the two transcript messages, which the page pairs; a
  pair that falls on two history pages shows the command without its output.

**The page** (`ChatShellRow.jsx`, shell mode in `Terminal.jsx` and `ChatFooter.jsx`): while the draft starts with `!` the box has the shell colour and
the monospace font, and the second row under it reads "! shell · runs in <folder> · Enter runs it" instead of the mode. A command is a row of its
own: a bar with the mark, the command, and Stop with the running time or the result (`exit N`, Stopped, the duration) with "Copy output"; the output
behind a rule, five lines and "Show all N lines". Values: `theme.chat.shell`.

Tests: `test/chat-shell.test.js`, the shell cases of `test/claude-chat-host.test.js`, `claude-chat-state.test.js` and `claude-chat-routes.test.js`,
and `scripts/test-h5-chat-commands-browser.cjs`.
