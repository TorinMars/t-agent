# Browser permissions

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Which session may use which tab and site of the browser extension (extension 1.1.0): the wire between the bridge and the extension, the sites, and the gate in the worker. Each heading below is written by one package.

## Wire: sessions and requests

Code: `services/browser-bridge.js`, `services/browser-sessions.js`, and `liveAgentSessions()` / `interruptTerminal()` in `routes/terminal.js`. Tests: `test/browser-bridge.test.js`, `test/browser-sessions.test.js`, `test/browser-ext-model.test.js`.

**Welcome.** Besides `type`, `protocol`, `server_name` and `browser_id` it carries `features` (`session.bind` and `ext.req`; only `ext.req` when the engine is not known), `engine` (`{ instance_id, name }`) and `own_origins` (at most 10 origins this T-Agent is served from, taken from the app-info publisher: the local URL, the LAN and the published addresses). An older extension reads only `type` and ignores the rest.

**Session on a command.** When the connection lists `session.bind` and the call has a terminal (the relay's hook-token context), the bridge adds a top-level `session` to the `cmd`: `{ key, task_id, terminal_id, name, task_title, agent, engine }`. The key is `<engine instance id>|<task id>|<terminal id>`. It is built from the verified context only: a `session` in the HTTP body or in `params` is never read. There is none for an extension without the feature, for a call without a terminal (the tab care, `tabs.reveal` of the desktop window), or for a terminal id that would break the key. Labels (`name` at most 60, `task_title` at most 80, `agent` one of `claude`, `codex`, `opencode` or `null`) come from `describeSession` (`services/browser-sessions.js`, read from the live terminals) and are cached per key for 30 s; a terminal without labels is named by its terminal id.

**Requests.** The extension sends `{ type: 'req', id: 'q_<n>', method, params }` and gets `{ type: 'res', id, ok, result | error: { code, message } }`. A handler is registered with `bridge.onRequest(method, async (params, { browserId }) => result)`; a `BridgeError` becomes the error answer, any other error becomes `INTERNAL` without its text. Limits per connection: a frame of at most 64 KB (`REQUEST_TOO_LARGE`), 30 requests per 10 s (`RATE_LIMITED`; a refused one is not counted), an unknown method `UNKNOWN_REQUEST`, params that are not an object `BAD_PARAMS`. A request with an invalid id gets no answer. These codes are answers of `req`, not tcli errors, so they have no hints.

- `sessions.list {}`: every live `claude`, `codex` or `opencode` terminal of this engine (idle ones too), `{ engine, sessions, total }`. Each row: `key, task_id, terminal_id, task_title, name, agent, engine, state ('running' | 'waiting' | 'done' | 'idle'), last_browser_at`. Order: `last_browser_at` descending (null last), then running, waiting, done, idle, then task title and name. At most 50 rows; `total` is the full count.
- `session.interrupt { session_key }`: writes one Esc to that terminal (`interruptTerminal`). `{ interrupted: true }`, or `SESSION_NOT_FOUND` (404) when the key is not of this engine, the browser has never met the session (no command, no `tab.state`, no handover naming it), the terminal is gone, or it has no live shell.

**Last use.** The bridge keeps, per browser, the time of the last command of each session (at most 500, in memory): `last_browser_at`.

**Events.** Every event whose name matches `/^[a-z]+(\.[a-z_]+)+$/` reaches the listeners of `bridge.onEvent(listener)` (`name, data, browserId`). `tab.state { tab_id, session_key, state, by?, cancelled?, refused? }` (state one of `working`, `idle`, `waiting`, `paused`, `stopped`) is kept as the last one per tab, at most 500 tabs, moved by `tab.replaced` and dropped by `tab.closed` (`bridge.tabStates(browserId)`). The recent events of `tab.handed` gain `session_key`, `site` and `mode` (`null` for a handover without a session).

**Other bridge calls.** `bridge.send(browserId, message)` sends one message to a connected browser (false when it is not connected). `status()` gives each browser `side_panel` (its hello lists `session.bind`) and `features`.

**Older peers.** A new server with an older extension sends no `session` and answers no `req`; Settings, Tasks and files, Browser extension shows "Update the browser extension for the side panel and permissions" under a connected browser whose `side_panel` is not true. A new extension with an older server gets a welcome without `features` and keeps the legacy behaviour.

## Sites

## The gate: session, site, stop
