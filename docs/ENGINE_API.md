# Engine API v1

Except for the health check and the pairing endpoint, requests use:

```http
Authorization: Bearer tae_xxx
```

## System and pairing

- `GET /v1/health`: `{ ok: true, capabilities: ['service-links'] }`, without a token. A service that links reads it first; an older one answers only `{ ok: true }`.
- `POST /v1/pair`
- `GET /v1/info`: the identity (`engine_id`, `name`), versions, role and capabilities. `engine_id` is the stable `instance_id` of `engine_identity`; it names this Engine's tasks in the shared task order.
- `GET /v1/capabilities`: the same answer.
- `PUT /v1/engine-name`: `engine:admin`. Body `{ name }`: trimmed, 1 to 60 characters, no control characters or line breaks; `''` or `null` resets to the default (`ENGINE_NAME` or the host name). Answer `{ name, default_name, custom }`. Error 400 `INVALID_ENGINE_NAME`. Capability `engine-name`. A Client that reads `/v1/info` of an Engine with this capability shows the `name` it reports.

## Service links

Two services that see and operate each other as remote Engines; see "Service links" in `docs/design/service-links.md`. The capability is `service-links` (in `/v1/info` and `/v1/health`).

- `POST /v1/service-links/join`: no token; the rate limit of `/v1/pair`. Body `{ code, name, instance_id, access_token }`: the 6-digit code made by the browser call `POST /api/service-links/code` on this service, and a fresh Engine token the joiner created for this service. Answer 201 `{ link_id, access_token, tunnel_token, name, instance_id, version }`. Errors: `INVALID_CODE` (wrong, used, expired or malformed), `INVALID_REQUEST`, `SELF_LINK`, `ALREADY_LINKED`, `PAIRING_RATE_LIMITED`. An Engine pairing code (`TA-…`) is refused here, and a 6-digit code is refused on `/v1/pair`.
- `GET /v1/service-links/tunnel`: WebSocket, `Authorization: Bearer tsl_...`. 401 for a wrong or revoked token. The `tsl_` token works only here.
- `POST /v1/service-links/:id/unlink` and `POST /v1/service-link-notice/:id/unlink`: 204. The peer says it unlinked. Bearer: the Engine token issued to that peer for that link; any other token gets 404 `LINK_NOT_FOUND`. The second path is the one the initiator calls through the tunnel.

### Per-task visibility

The service that owns a task can hide it from a linked service; see "Per-task visibility" in `docs/design/service-links.md`. It applies only to a token issued for a service link. Other tokens are not affected.

- Every route under `/v1/tasks/:id` and `/v1/terminal-sessions/:id`, `POST /v1/terminal-sessions` and the ids in `PUT /v1/tasks/reorder` treat a hidden task exactly like a task that does not exist: the same status and body as the route gives for a missing id.
- `GET /v1/tasks` (also `?archived=1`), `/v1/terminal-activity`, `/v1/terminal-activity/stream`, `/v1/terminal-subagents`, the workspace cleanup routes and `task_count` in `/v1/task-groups` leave it out.
- When a link loses a task, its terminal WebSocket for that task closes with 1008 `task not found`, an event stream under the task ends, and its `/v1/terminal-activity/stream` ends; reconnecting gives a stream without the task.
- A linked peer has full admin on this service. Per-task visibility is not a security boundary against it: `/v1/fs/*` reads any path, a shell in another visible task can read the same files, and `/v1/tokens` can mint a token with no link id, which this check does not cover.

### Linked services

Translation, voice input and OSS upload used by a linked service, with this service's own configuration. The capability is `linked-services` (in `/v1/info`). Only a token issued for a live service link is accepted: any other Engine token, admin or not, gets 403 `LINKED_ONLY`; a missing or revoked token gets 401. A service without the feature configured answers as not configured and never asks another service.

- `GET /v1/linked-services/availability`: `{ translate, speech, oss }`, booleans, from local configuration only.
- `POST /v1/linked-services/translate`: as `POST /api/translate`, 1 MB.
- `POST /v1/linked-services/translate/word`: as `POST /api/translate/word`, 1 MB.
- `POST /v1/linked-services/speech/token`: as `POST /api/speech/token`, 16 KB.
- `POST /v1/linked-services/oss/upload-policy`: as `POST /api/oss/upload-policy`, 4 KB.

The bodies, answers, error messages and status codes are those of the `/api` routes.

### Shared task order

The order of the task list, shared by linked services; see "Shared task order" in `docs/design/page-task-list.md`. The capability is `task-order` (in `/v1/info`). Only a token issued for a live service link is accepted, as for `/v1/linked-services`: any other Engine token gets 403 `LINKED_ONLY`; a missing or revoked token gets 401.

- `GET /v1/task-order`: `{ order: [key, ...], updated_at }`. A key is `<instance id>:<task id>` (`^[A-Za-z0-9-]{1,64}:\d{1,12}$`), the instance id being the `engine_id` of the Engine that owns the task; `updated_at` is in milliseconds, 0 when the order was never set.
- `PUT /v1/task-order`: body `{ order, updated_at }`, at most 5000 distinct keys (duplicates are dropped, the first kept), `updated_at` a non-negative integer. Stored only when `updated_at` is newer than the stored one (last writer wins); keys of the stored list that the new one lacks are kept after the key that came before them. The answer is the stored value either way. Error 400 `INVALID_TASK_ORDER`. It is never sent on to another service.

The list is a list of keys only: it names task ids, never a title, so per-task visibility does not filter it (a key of a hidden task stays in place, so the owner's order is not lost).

## Mind maps

The mind maps stored on this service, for the other services connected to it (plain remote Engines and service links alike); see "Mind maps" in `docs/design/mind-maps.md`. Capability `mindmaps` (in `/v1/info`; additive, `api_version` stays 1). Any Engine token; it is checked before the body is read. Maps belong to no task, so per-task visibility does not apply.

- `GET /v1/mindmaps`: `{ maps: [{ id, title, revision, created_at, updated_at, size }] }`, newest first.
- `POST /v1/mindmaps` `{ title?, data? }`: 201 with the full map.
- `GET /v1/mindmaps/:id`: the full map `{ id, title, data, revision, created_at, updated_at }`.
- `PUT /v1/mindmaps/:id` `{ revision, title?, data? }`: `{ id, title, revision, updated_at }`; a stale `revision` is 409 `MINDMAP_CONFLICT` with `current_revision`.
- `DELETE /v1/mindmaps/:id`: 204; the map goes to the trash.

The bodies, answers, error messages (`{ error, message }`), status codes and limits are exactly those of `/api/mindmaps`: `data` at most 8 MiB serialised (413 `MINDMAP_TOO_LARGE`), at most 2000 maps (409 `MINDMAP_LIMIT`), 400 `INVALID_MINDMAP`, 404 `MINDMAP_NOT_FOUND`, 500 `MINDMAP_STORAGE_FAILED`. Both paths share one store, so writes of one map run one at a time whichever path they come in by.

The Client's proxy is `/api/remote-servers/:id/mindmaps` and `/api/remote-servers/:id/mindmaps/:mapId`, with the same answers. It reads `/v1/info` first: an Engine without the capability gets 501 `MINDMAPS_UNSUPPORTED`, an offline one 502 (`REMOTE_OFFLINE` through a tunnel, `REMOTE_CONNECTION_FAILED` or `REMOTE_TIMEOUT` otherwise). It refuses a bad map id (404 `MINDMAP_NOT_FOUND`) and a body over the limit (413 / 400) before anything is forwarded, and passes the Engine's errors on with their status, code, `message` and `current_revision`.

## Tasks and documents

- `GET /v1/task-groups`
- `POST /v1/task-groups`
- `PUT /v1/task-groups/:id`
- `DELETE /v1/task-groups/:id`
- `GET /v1/tasks`
- `POST /v1/tasks`
- `PATCH /v1/tasks/:id`
- `DELETE /v1/tasks/:id`
- `POST /v1/tasks/:id/archive`, `POST /v1/tasks/:id/restore` (scope `tasks:write`, capability `tasks:archive`, see below)
- `POST /v1/tasks/:id/rename-folder` (scope `tasks:write`, capability `tasks:rename-folder`, see below)
- `GET /v1/tasks/:id/documents/:kind`
- `PUT /v1/tasks/:id/documents/:kind`
- `GET /v1/tasks/:id/todos`
- `POST /v1/tasks/:id/todos`
- `PATCH /v1/tasks/:id/todos/:todoId`
- `DELETE /v1/tasks/:id/todos/:todoId`

`kind` supports `technical`, `readme` and `agent`.

A task's `status` stores the `key` returned by the groups. `doing`, `todo` and `done` are system groups that cannot be renamed or deleted; other groups can be renamed and can only be deleted when they have no tasks.

### Archived tasks

Capability `tasks:archive` (additive, `api_version` stays 1). `tasks.archived_at` is an ISO 8601 UTC time, `null` while the task is in use.

- `GET /v1/tasks` leaves archived tasks out. `GET /v1/tasks?archived=1` returns only them, newest `archived_at` first, in the same shape (`status` still filters).
- `POST /v1/tasks/:id/archive` (no body): `200` with the task. Already archived: `200`, `archived_at` unchanged. It closes the task's live terminals and stops its running chat turns; the work folder, documents, to-dos, terminal rows, chats, share link and group stay.
- `POST /v1/tasks/:id/restore` (no body): `200` with the task, `archived_at: null`, `sort_order` 0 as a new task. A task that is not archived is returned unchanged. Nothing is started.
- Until it is restored, these answer `409 { "error": "TASK_ARCHIVED" }`: `POST /v1/tasks/:id/terminals`, `POST /v1/terminal-sessions`, and chat requests that give an agent work (`POST .../agent/conversations`, `.../messages`, `.../fork`, `.../queue/add`, `.../queue/:eid/send`). A terminal WebSocket whose ticket was issued earlier is closed with `1008` and the reason `TASK_ARCHIVED`. Documents, to-dos and reading a chat stay allowed, and `DELETE /v1/tasks/:id` works.
- Archived tasks are also left out of `/v1/terminal-activity`, `/v1/terminal-activity/stream`, `/v1/terminal-subagents`, `PUT /v1/tasks/reorder` and the repositories of `/v1/workspace/cleanup` (a request for one gets `TASK_ARCHIVED`). Their folders stay managed: `/v1/workspace/unmanaged` does not list them.
- The Client's proxy uses the same paths under `/api/remote-servers/:id/tasks`. It reads `/v1/info` first, and an Engine without the capability gets `501 ARCHIVE_UNSUPPORTED` (such an Engine would ignore `archived=1` and answer its whole list). For an archived remote task the proxy accepts the browser's terminal WebSocket and closes it with `1008 TASK_ARCHIVED`, so the page does not keep reconnecting.

### Renaming a task folder

Capability `tasks:rename-folder` (additive, `api_version` stays 1). `POST /v1/tasks/:id/rename-folder` with `{ "name": "<new folder name>", "title": "<optional new title>" }` renames the task's working folder inside the same parent folder, moves the Claude Code sessions of that folder with it (so `claude --resume` works from the new folder), and updates the task's paths, its terminals' folders and the title. All or nothing.

- `200 { task, old_dir, new_dir, moved: { claude_folders, claude_files, codex_rollouts, codex_threads } }` (the two `codex_*` counts are always 0: Codex was removed, and they stay for one release).
- `400 INVALID_FOLDER_NAME` (not one plain path segment), `400 TITLE_REQUIRED`, `400 FOLDER_NAME_UNCHANGED`, `404 TASK_NOT_FOUND`.
- `409 FOLDER_NOT_RENAMABLE` with `reason` (protected or shared folder, holds another task's folder, Git worktree or submodule, repository with linked worktrees, symbolic link), `409 FOLDER_MISSING`, `409 FOLDER_EXISTS` with `path`.
- `409 TASK_BUSY` with `terminals` (ids of the task's live terminals) and `chat` (true while a chat turn runs). Close the terminals (`POST /v1/terminal-sessions/:taskId/control` with `close`) and try again.
- `500 RENAME_FAILED` (everything was put back) or `500 RENAME_ROLLBACK_FAILED` with `reason`.
- The Client's proxy uses `POST /api/remote-servers/:id/tasks/:taskId/rename-folder`. It reads `/v1/info` first: an Engine without the capability gets `501 RENAME_FOLDER_UNSUPPORTED`. A refusal keeps its status, code, `reason`, `terminals`, `chat` and `path`.
- A title-only rename is the existing `PUT` / `PATCH /v1/tasks/:id` with `{ "title": "..." }`.

## Terminals

- `GET /v1/tasks/:id/terminals`: list terminals (including `default`, kept for compatibility with old versions).
- `POST /v1/tasks/:id/terminals`: create a terminal record and return `{terminal_id, title}`; the shell starts on the first WebSocket connection.
- `POST /v1/terminal-sessions`
- `WS /v1/terminal-sessions/:sessionId/stream?ticket=...`
- `POST /v1/terminal-sessions/:taskId/control`

Listing and creating need the `terminal:execute` scope. `/v1/info` returns the `terminal:multiple` capability flag.

`POST /v1/tasks/:id/terminals` takes `{ agent, session_id, title }`; `agent` is `claude` or, on an Engine with the capability `terminal:opencode`, `opencode` (an Engine makes a plain shell for an agent it does not know; Codex was removed on 2026-12-04, so `codex` from an older client is a plain shell too). `GET /v1/tasks/:id/agent-sessions?agent=claude|opencode` lists the sessions of that agent in the task's folder (`[{ id, title, updated_at, started_at }]`, OpenCode adds `untitled: true` for a session that still has opencode's default title); an unknown agent is 400 `INVALID_AGENT`, except `codex`, which answers `[]` so an older page keeps working. The Client's proxy refuses an OpenCode terminal on an Engine without the capability with 501 `OPENCODE_UNSUPPORTED` before anything is created. See `docs/design/opencode-terminals.md`.

The body of a ticket request is `{ "task_id": 1, "terminal_id": "terminal ID" }`. The ticket is bound to both the task and the terminal, so the WebSocket URL cannot change the target. Omitting `terminal_id` uses `default`, which stays compatible with the original endpoint and history.

The terminal control body also accepts an optional `terminal_id` and only controls that shell. Each terminal's history is persisted separately; switching or disconnecting does not terminate the shell.

The terminal control body supports:

```json
{ "action": "close" }
```

or:

```json
{ "action": "restart-workdir" }
```

`close` terminates the current PTY and keeps the history; `restart-workdir` terminates the PTY and clears the history, and the next connection creates a new shell from the task's `work_dir`. Both operations need the `terminal:execute` scope.

## Token management

Every Token has admin rights; listing, creating and revoking Tokens needs the `engine:admin` scope:


- `GET /v1/tokens`
- `POST /v1/tokens`
- `DELETE /v1/tokens/:id`

`GET /v1/tokens` gives each token a `service_link_id` (null for a normal token). A link token is named `Service link: <peer>`, and revoking it ends the whole link, as an unlink does.

## Engine updates

Checking and applying updates needs the `engine:admin` scope:

- `GET /v1/update/status`
- `POST /v1/update/check`
- `POST /v1/update/apply`, the body must be `{ "confirm": true }`

The apply endpoint returns `202` once it accepts the request. The Client should poll the status endpoint; after the Engine enters the `restarting` stage it exits and relies on systemd, launchd or another process manager to restart it automatically.

## PM2 management

Manages PM2 processes on the machine this Engine runs on; capability name `pm2:manage`, requires the `engine:admin` scope. Errors only return an error code (for example `PM2_NOT_INSTALLED`, `PM2_NOT_RUNNING`, `PM2_BAD_ACTION`, `PM2_COMMAND_FAILED`):

- `GET /v1/pm2/status`: returns `installed`, `running` and the allowlisted process fields, without environment variables or command-line arguments.
- `GET /v1/pm2/:id/logs?stream=out|err&lines=N`: read the tail of a log, at most 256 KiB / 1000 lines.
- `POST /v1/pm2/:id/:action`: `start`, `stop`, `restart`, `reload`.

The Client's proxy is `/api/remote-servers/:id/pm2/...`; when an old Engine has no such routes the proxy returns `501 PM2_UNSUPPORTED`.

## App list (service registry)

Registers the services on the machine this Engine runs on: name, port, IP, domain, access path, description, and the linked PM2 process. Capability name `apps:manage`, requires the `engine:admin` scope (every Token has it). Errors are always returned as `{ "error": "<error code>", "message": "<English description>" }`, with codes such as `APP_NAME_TAKEN` (409), `APP_NOT_FOUND` (404), `APP_URL_INVALID`, `APP_PORT_INVALID`, `APP_DOMAIN_INVALID` and `APP_FIELD_REQUIRED` (400).

- `GET /v1/apps`: returns `{ pm2: { installed, running, error }, host_ips, hidden_count, apps }`. **Every call automatically registers the PM2 processes that are not registered yet** (ones the user hid are not registered again). Each app contains its saved fields plus the run-time merged `pm2` (run status; `null` when not linked or the process does not exist), `pm2_state` (`unlinked`/`online`/`stopped`/`errored`/`missing`/`unavailable` and so on), `ports` (listening ports detected for the PM2 process and its children; `local_only` means it only listens on the loopback address), `effective_port` and `links` (`ip`, `domain`, `custom`, `primary`; `primary` is used when clicking through).
- `POST /v1/apps`: add manually, returns `201 { app }`.
- `PUT /v1/apps/:id`: partial update; fields that are not sent keep their value, and an empty string clears one.
- `DELETE /v1/apps/:id`: delete. An auto-registered service that is still in PM2 is only hidden and returns `{ deleted: false, hidden: true }`; everything else is really deleted and returns `{ deleted: true, hidden: false }`.
- `POST /v1/apps/restore-hidden`: restore all hidden apps, returns `{ restored }`.
- `POST /v1/apps/register`: **self-registration when a program starts**. Idempotent update by `pm2_name` (preferred when present) or `name` (case-insensitive): creating returns `201 { app, created: true }`, an existing one returns `200 { app, created: false }`; optional fields that are not sent keep their value, so a hand-entered domain is not cleared.

Accepted fields: `name` (required, ≤64), `port` (1-65535), `host` (IP), `domain` (a bare domain or an http(s) address), `scheme` (`http`/`https`), `path` (starts with `/`), `url` (a full http(s) address, preferred when clicking through), `description` (≤500), `pm2_name`. `url`/`domain` only accept http(s) without credentials, because they become clickable links in the UI.

```bash
curl -X POST http://127.0.0.1:3000/v1/apps/register \
  -H "Authorization: Bearer tae_xxx" -H "Content-Type: application/json" \
  -d '{"name":"my-service","port":8080,"domain":"my.example.com","description":"service description"}'
```

The Client's proxy is `/api/remote-servers/:id/apps/...` (it only proxies the list, add, update, delete and restore used by the UI); when an old Engine has no such routes the proxy returns `501 APPS_UNSUPPORTED`. The local UI uses `/api/apps/...` (login session + origin check; the routes match the ones above).

## File sync

Capability `file-sync:manage`; every `/v1/file-sync/*` endpoint needs an Engine owner Token. The browser's local endpoints are `/api/file-sync/*`, and for a remote engine the Client proxies to `/api/remote-servers/:id/file-sync/*`. File content is Base64-encoded, at most 1 MiB per file.

- `GET /v1/file-sync`: the node role, the master connection ID, each file's path / actual local path / default path / local path override / version / backup path, and the last check time and error; a file's `path_required` means a local path must be specified first.
- On a master, `GET /v1/file-sync` also returns `children` (`id`, `name`, `online`, `last_seen_at`, `last_sync_at`, `error`); a node is marked offline after 15 seconds without a heartbeat.
- `GET /v1/file-sync/servers`: the remote connections this node already has (only ID, name and address).
- `PUT /v1/file-sync/files`: the master sets the full list of file paths, with the parameters `{ "files": ["~/.claude/settings.json"] }`.
- `PUT /v1/file-sync/path`: a slave sets its local path mapping, with the parameters `{ "path": "/Users/name/.codex/config.toml", "local_path": "~/.codex/config.toml" }`; clearing `local_path` restores the default.
- `POST /v1/file-sync/pairing`: the master generates a one-time pairing code (`TA-XXXX-XXXX-XXXX`, valid for 10 minutes) and returns `{ code, expires_in_seconds }`.
- `POST /v1/file-sync/join`: join the master in one step with its address and pairing code, with the parameters `{ "url": "192.168.1.5:3000", "code": "TA-..." }`; it calls the master's `/v1/pair` to exchange for a token, saves the remote connection (reused for the same address) and then calls `connect` right away. Errors: `SYNC_PAIRING_CODE_INVALID`, `SYNC_MASTER_URL_INVALID`, `PAIRING_CODE_INVALID_OR_EXPIRED`, `SYNC_SELF_CONNECTION`.
- `POST /v1/file-sync/connect`: connect to an existing remote node and become a slave, with the parameters `{ "server_id": 1 }`; the first download overwrites according to the master's file list and saves a local backup before overwriting. When an absolute path of the master does not exist locally, it waits for a local path mapping.
- `POST /v1/file-sync/disconnect`: return to the default master role, clear the sync list and keep local files and backups.
- `POST /v1/file-sync/run`: run one round of scanning or syncing right away.
- `POST /v1/file-sync/resolve`: the slave explicitly picks the master's version, with the parameters `{ "path": "~/.claude/settings.json" }`; the local file is backed up first.
- `GET /v1/file-sync/manifest`: master only; returns the instance ID and a list of `{ path, revision, hash, content, size }`; a file that does not exist on the master has no content. The answer also carries `etag`. Optional `?if_none_match=<etag>`: while the manifest is still that one, the answer is `{ instance_id, generation, etag, unchanged: true }` without `files`; a master older than this parameter ignores it and answers the full manifest.
- `PUT /v1/file-sync/file`: master only; parameters `{ path, base_revision, generation, content }`; a generation or version mismatch returns `409 SYNC_CONFLICT`, and a path that is not configured returns `404 SYNC_PATH_NOT_CONFIGURED`.
- `POST /v1/file-sync/heartbeat`: a slave registers or refreshes its heartbeat, with the parameters `{ instance_id, name, generation, last_sync_at, error }`; the master updates the record by the stable instance ID.
- `DELETE /v1/file-sync/heartbeat`: a slave deregisters when it disconnects normally, with the parameters `{ instance_id, generation }`. When it disconnects while offline, the master keeps the history record and shows it as offline.
