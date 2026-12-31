# Claude chat: shell commands, MCP and command screens

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** What a Claude chat does besides messages: `!` shell commands, MCP servers, the screens of /permissions, /hooks, /memory, /status, /config and /login, their routes and capabilities.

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

## MCP servers

`/mcp`, or "N MCP need a look" under the box (only when a server failed or needs a sign-in; it stands in the second row, so the box never has a third).

**The server** (capability `terminal:claude-chat-mcp`). The requests need no message: the session's process is started when there is none.

| Call | Body and answer |
| --- | --- |
| `GET /mcp` | `{ servers: [{ name, status, from, transport, tools: [names], error? }] }`; never a server's configuration |
| `POST /mcp/<name>/reconnect` | the list; 502 `CHAT_MCP_FAILED` with the reason |
| `POST /mcp/<name>/toggle` | `{ enabled }` -> the list; Claude Code keeps it for the folder |
| `POST /mcp/<name>/signin` | `{ url }`, the sign-in page, or `{ done: true, servers }` |
| `POST /mcp/<name>/callback` | `{ url }`, the whole address the sign-in ended on -> the list; 400 `CHAT_MCP_INVALID` |

`status` is the SDK's (`connected`, `failed`, `needs-auth`, `pending`, `disabled`); `from` is `tagent` for a server T-Agent adds, else the SDK's scope.
T-Agent's own decision tools are left out. `mcpAuthenticate` and `mcpSubmitOAuthCallbackUrl` are not in the SDK's type file: a version without them
answers 501 `CHAT_MCP_UNSUPPORTED`. `info.mcp_servers` (name and status) comes from `init`, after each turn and with every list. Adding and removing
servers is not offered (`!claude mcp add` does it).

**Sign-in from another device.** The sign-in page ends on a `localhost` address of the computer that runs Claude, which cannot load elsewhere. The
person copies that address and pastes it into the screen. Checked with a stand-in authorisation server up to the token request; a finished sign-in
with a real server is not verified.

**The page** (`ChatScreen.jsx`, `ChatMcp.jsx`): a panel at the right in the side panel's place on a computer, a bottom sheet on a phone. A row a
server: state dot, name and origin, state, switch; a press opens its reason or tools with Reconnect, or Sign in. The classic composer (the input row
switched off) has `/mcp` but not the count under the box.

## Command screens

A slash command typed alone is answered by the page when `lib/chat-command-places.js` gives it a place (read by the server for the lists and by the
chat chunk); everything else goes to Claude as before.

- `screen`: `/mcp`, `/permissions`, `/hooks`, `/memory`, `/status`, `/config`, `/login`.
- `box`: `/model` and `/plan` open the menu under the box. `app`: `/rewind`, `/fork` and `/export` (docs/design/claude-chat-history.md), `/resume` (New session), `/skills` (Settings,
  Claude), `/tasks` (the side panel).
- `terminal`: `/theme`, `/plugin`, `/logout`, `/add-dir`, `/vim`, `/doctor`, `/color`, `/focus`, `/reload-plugins`: a line in the
  conversation, "needs the terminal screen" with "Open in terminal view" (not stored; a reload of the history drops it).

`GET /commands` gives each such command its `place` and adds those Claude Code does not report; the "/" list shows the place as a tag, and choosing
one of them runs it at once.

**Open in terminal view.** `POST /switch { ui: 'terminal', command }`: `command` must be a `terminal` one typed alone. After the switch T-Agent types
it into Claude's empty input box once that is there, without Enter, and only there (given up after a minute; not when a cut turn is being continued).
An engine older than this ignores `command`.

**The screens** (capability `terminal:claude-chat-screens`; the requests need no message, the process is started when there is none):

| Call | Body and answer |
| --- | --- |
| `GET /screen/permissions` | `{ rules: [{ behavior, source, rule }] }`; "only me" rules are read from `.claude/settings.local.json` itself |
| `GET /screen/hooks` | `{ hooks: [{ event, matcher, source, text }] }`, secrets in a command masked |
| `GET /screen/memory` | `{ files: [{ kind, name, path, exists }], auto: { enabled, toggleable }, index, notes }` |
| `GET /screen/status` | `{ rows: [{ key, value }] }` |
| `GET /screen/config` | `{ settings, output_style, output_styles }` |
| `POST /permissions` | `{ action: 'add' \| 'remove', behavior, rule }` -> the rules; writes only the project's "only me" file |
| `POST /config` | `{ key, value }` -> the config; writes the person's `settings.json` (for every session) |
| `POST /login` | `{ url }`; 409 `CHAT_LOGIN_OTHER` for another provider |
| `POST /login/code` | `{ code: 'code#state' }` -> `{ done: true }`; the idle process is closed, the next one has the new sign-in |

Errors: `CHAT_SCREEN_INVALID` 400, `CHAT_SCREEN_FAILED` 502 (Claude Code refused), `CHAT_SCREEN_UNSUPPORTED` 501. `list_permission_rules`,
`get_hooks_listing`, `get_memory_dialog`, `get_status`, `claudeAuthenticate` and `claudeOAuthCallback` are not in the SDK's type file (checked with
2.1.358): a screen whose request fails shows the reason and nothing else. Settings, codes and sign-in addresses are never logged. A settings file that
cannot be read as JSON is never written. `/logout` stays in the terminal. A sign-in with a real account is not verified.

**The page** (`ChatCommandScreens.jsx` in the frame of `ChatScreen.jsx`): rows as described above; a removed rule has Undo.

Tests: the screen cases of `test/claude-chat-host.test.js` and `claude-chat-routes.test.js`, `claude-chat-commands-places.test.js`,
`claude-chat-view-switch.test.js` (the typed command) and `scripts/test-h5-chat-commands-browser.cjs`.
