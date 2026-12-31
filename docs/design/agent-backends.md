# Agent backends

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Claude Code sessions on Official, DeepSeek or GLM, and switching a running session: the contract of the registry (`lib/agent-backends.js`), the environment of each pair, the settings and routes, the capabilities, the error codes, the state keys and the page module.

Claude Code sessions can run on Official (the person's own login), DeepSeek or GLM, and a running session can switch between them (2026-12-02). Codex was removed from T-Agent (2026-12-04): there is no Codex terminal, provider launch, model catalog or fork any more, and what this file says about Claude stays.
This file holds the CONTRACT in code: the names, tables and messages below are built in the base branch, and the packages that build the rest code against
them. The older file [claude-backends.md](claude-backends.md) describes Claude on DeepSeek, which still works unchanged: `lib/claude-backends.js` and
`scripts/h5-shell/claude-backend.mjs` re-export the old names over the registry, the store `claude-backends:<owner>` keeps its shape and its sync group.

A backend is where an agent CLI sends its requests: `official` (stored as NULL, as before), `deepseek`, `glm`. The only agent with backends is `claude`;
Plain terminals and notebooks have none (`INVALID_BACKEND`). `task_terminals.backend` keeps its column and gets the new values (`glm`): no schema change.
Claude takes a provider through the environment of the PTY, so nothing of the person (login, settings, hooks, sessions) is rewritten.
An older client that asks for `agent: 'codex'` gets a plain shell (the agent is unknown, so it types no command and binds no session), and `agent-sessions?agent=codex` answers an empty list.

Files of the base branch: `lib/agent-backends.js` (the registry, complete), `lib/claude-backends.js` (re-export), `scripts/h5-shell/agent-backend.mjs` (page rules,
complete), `scripts/h5-shell/claude-backend.mjs` (re-export), `services/agent-backends.js`, `lib/backend-switch.js`,
`officialModelFlag` in `lib/agent-sessions.js`, and `agentBackendSettings` / `terminalBackends` / `switchBackend` in `routes/terminal.js`. Tests:
`test/agent-backends.test.js`, `test/h5-agent-backend.test.js`.

## The registry

```js
AGENTS_WITH_BACKENDS = ['claude']
BACKENDS = { deepseek: {...}, glm: {...} }            // shape in `lib/agent-backends.js`; all provider constants live here
isBackend(value) -> boolean
cleanBackend(agent, value) -> null | 'deepseek' | 'glm'   // undefined / null / '' / 'official' -> null; unknown id, or an agent without backends -> throws INVALID_BACKEND (400)
regionOf(backend, config) -> region object | null         // glm: config.region, else defaultRegion
claudeEnv(backend, config) -> { set, settingsEnv }        // set: every variable, key and markers included; settingsEnv: the non-secret part for TA_CLAUDE_SETTINGS
applyClaudeEnv(env, backend, config) -> { env, settingsEnv }          // CONFLICTING_ENV removed, then set
withoutBackendEnv(env) -> env                             // strips when TA_AGENT_BACKEND or TA_CLAUDE_BACKEND is set
backendOfModel(model) -> 'deepseek' | 'glm' | null        // /^deepseek/i, /^glm/i (the transcript hint)
capabilityOf(agent, backend) -> string                    // 'terminal:claude-backend' for claude+deepseek, else `terminal:backend:${agent}:${backend}`
CAPABILITIES -> [ 'terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend-switch' ]
CONFLICTING_ENV, MARKER ('TA_AGENT_BACKEND'), CLAUDE_MARKER ('TA_CLAUDE_BACKEND'), MODEL_NAME
```

`config` (what `services/agent-backends.js` `resolve` gives): `{ apiKey, keySource, region, claudeModel, claudeSmallModel }` (empty string = the registry default). For GLM `apiKey` is the Coding Plan key when one is saved (`keySource: 'coding-plan'`), else the API key (`'own'`); see "GLM Coding Plan key" below.
`lib/claude-backends.js` stays and re-exports the old names (`BACKENDS` with only `deepseek` for the old store, `backendEnv`, `applyBackendEnv`, `withoutBackendEnv`, `cleanBackend`, `isBackend`, `MARKER`, `MODEL_NAME`, `CONFLICTING_ENV`), so `services/claude-backends.js`, `services/page-state-merge.js` and the existing tests keep passing until their package touches them.

## Environment and arguments

Claude, per backend (`claudeEnv`):

Claude sessions on DeepSeek use a local authenticated relay (`routes/deepseek-compat.js`) for message requests. The terminal's hook token authenticates it, the relay forwards the provider credential only to DeepSeek, and it streams the response back. `lib/deepseek-history.js` translates historical tool additions to references for deferred tools that still exist, removes obsolete tool changes from system messages, and renders references to retired tools as text. It removes system messages made empty by that conversion, so they do not replace the effective system prompt. The original transcript is not modified. A terminal started without a hook endpoint uses the provider directly.

| Variable | DeepSeek (unchanged) | GLM cn | GLM intl |
|---|---|---|---|
| `ANTHROPIC_BASE_URL` | Local compatibility relay, forwarding to `https://api.deepseek.com/anthropic` | `https://open.bigmodel.cn/api/anthropic` | `https://api.z.ai/api/anthropic` |
| `ANTHROPIC_AUTH_TOKEN` | key | key | key |
| `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL` | model (`deepseek-flash[1m]`) | model (`glm-5.4[1m]`) | same |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | `deepseek-v4-pro[1m]` | model | model |
| `ANTHROPIC_DEFAULT_FABLE_MODEL` | not set | model | not set |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL` | small (`deepseek-flash`) | small (`glm-5.3-flash[1m]`) | same |
| `CLAUDE_CODE_SUBAGENT_MODEL` | small | not set | not set |
| `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | `786432` | `512000` | `1000000` |
| `CLAUDE_CODE_MAX_CONTEXT_TOKENS` | not set | not set | `1000000` |
| `CLAUDE_CODE_EFFORT_LEVEL` | `max` | not set | not set |
| `API_TIMEOUT_MS`, `DISABLE_TELEMETRY`, `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT` | not set | `3000000`, `1`, `0` | same |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `1` | `1` | `1` |
| `TA_AGENT_BACKEND`, `TA_CLAUDE_BACKEND` | `deepseek` | `glm` | `glm` |

`CONFLICTING_ENV` adds `ANTHROPIC_DEFAULT_FABLE_MODEL`, `ANTHROPIC_DEFAULT_MODEL`, `CLAUDE_CODE_MAX_CONTEXT_TOKENS`.

### Models and effort of a provider session

A chat session on a provider (the owner's report, 2026-12-29) has the provider's own model list and effort levels (`providerModels`, `providerChoice` in `lib/agent-backends.js`); Claude Code's own list (it names Claude aliases, `fable` among them, on a provider too) is not used or kept.

- **Models:** the person's main model, the opus-tier model of the registry and the small model, one entry per model (`[1m]` or not is the same model), the first being the default: "DeepSeek Flash" and "DeepSeek V4 Pro"; "GLM-5.4" and "GLM-5.3 Flash". Names a person typed in Settings of another form are shown as they are. An entry is `{ id, name, efforts, default_effort, provider: true }`.
- **Choosing** switches the running process (`setModel`) and is kept in the chat's state; the next start passes it as `options.model`, which wins over `ANTHROPIC_MODEL` of the environment and of the settings. A saved name that is not in the list (a Claude name, a model removed in Settings) is the default. On Official a saved provider model is ignored, and a backend switch of a terminal forgets the chat's model and effort.
- **Effort** (checked 2026-12-29): DeepSeek runs `low`, `high` and `max` (`medium` and `xhigh` are `high`; [thinking mode](https://api-docs.deepseek.com/guides/thinking_mode)). GLM-5.4 and 5.3 run `low`, `high`, `max`, GLM-5.2 `high` and `max`, older GLM none ([Z.ai, switching models](https://docs.z.ai/devpack/latest-model), [deep thinking](https://docs.z.ai/guides/capabilities/thinking)); a model without levels keeps the control off. Nothing chosen: DeepSeek `max` (as before), GLM `high` (what Claude Code sends for an unknown model; GLM's own default for an unset request is `max`).
- **The environment:** `CLAUDE_CODE_EFFORT_LEVEL` outranks every choice in a session, so a chat removes it (from the process and from `settings.env`) and passes the level as an option and by `applyFlagSettings`. Terminals keep it. Verified with Claude Code 2.1.358 against a local stand-in: `output_config.effort` of the request follows the option and `applyFlagSettings`, and is `max` whatever is chosen while the variable is set.
- **Older versions:** a page shows the levels only for a list marked `provider`; an older engine's list leaves the effort off as before.

Resume on Official after a provider (`officialModelFlag` in `lib/agent-sessions.js`):

- Claude: the transcript's newest assistant model is not `claude*` → append `--model <M>` right after `--resume <id>`; `<M>` = the newest `claude*` model in the tail, else `default`. (Before `--name`, `--settings`, `--mcp-config`; `--mcp-config` stays last.)
- `<M>` is checked against `MODEL_NAME` before it is typed.

## Settings

```js
createAgentBackends({ db, sessionSecret, translatorKey? }) -> {
  resolve(owner, backend) -> config | null      // null = no usable key. deepseek: services/claude-backends.js resolve()
  view(owner) -> see below
  save(owner, body) -> view
}
exportForSync / importFromSync / SYNC_GROUP = 'agent-backends'      // only the new store
```

**One key per provider** ("One key per provider" in [settings-sync.md](settings-sync.md)): the GLM API key is kept here and the translator reads it from there; a GLM key that only the translator has is copied here at the first read (`view()`, `resolve()`, `save()`), the translator's copy stays for an older engine, and `clear: true` removes it too. The Coding Plan key is a different key and is never used by the translator. The DeepSeek key is kept in the old store (below) and used the same way.

State: `agent-backends:<owner>` = `{ glm?: { apiKey, codingPlanKey, region, claudeModel, claudeSmallModel } }` (strings, '' = none; `codingPlanKey` is optional and an entry without it reads as ''; an older `codexModel` field in the store or in a sync from an older engine is read and dropped; `region` 'cn' | 'intl' | ''). Encrypted through `settings-sync-store`. `claude-backends:<owner>` is not changed in shape or meaning.

`GET /api/agent-backends/settings` →

```json
{ "backends": {
  "deepseek": { "label": "DeepSeek", "keySet": true, "keySource": "own",
    "claude": { "model": "deepseek-flash[1m]", "small_model": "deepseek-flash", "default_model": "deepseek-flash[1m]", "default_small_model": "deepseek-flash" }},
  "glm": { "label": "GLM", "keySet": false, "keySource": null, "codingPlanKeySet": false, "codingPlanKeySource": null, "region": "cn",
    "regions": [ { "id": "cn", "label": "China", "host": "open.bigmodel.cn" }, { "id": "intl", "label": "International", "host": "api.z.ai" } ],
    "claude": { "model": "glm-5.4[1m]", "small_model": "glm-5.3-flash[1m]", "default_model": "glm-5.4[1m]", "default_small_model": "glm-5.3-flash[1m]" }, } } }
```

`PUT /api/agent-backends/settings { backend, api_key?, coding_plan_key?, clear?, clear_coding_plan_key?, region?, claude_model?, claude_small_model? }` → the same answer. Rules as today: an empty or missing key keeps the saved one, `clear: true` removes the saved key, an empty model is the default, 400 with the English message for a bad key, model name or region. For `deepseek` the key and the Claude models are written through `services/claude-backends.js` `save` (the old store). A `codex_model` in the body is ignored. `keySource` and `codingPlanKeySource` for GLM: `'own'` or null. `coding_plan_key` and `clear_coding_plan_key` are GLM only (ignored for DeepSeek); `clear: true` removes only the API key.

### GLM Coding Plan key

GLM has two keys, both optional, both stored encrypted in the one entry and never returned (the view says `keySet` and `codingPlanKeySet`): the **API key** (standard API, billed by use) and the **Coding Plan key** (a subscription meant for coding tools; Zhipu keeps the keys of the personal plan, the team plan and the standard API apart, they are not interchangeable). A Claude session on GLM gets the Coding Plan key when one is saved, else the API key (`resolve` returns it as `apiKey`; that is the only reader, the terminal launch). Either key is enough to start a session: `GLM_KEY_MISSING` ("No GLM API key or Coding Plan key is saved. …") only when neither is saved, and the New session dialog, the switch options (`key_set`) and the restore follow the same `resolve`. Anything else that uses GLM keeps the API key and never sees the Coding Plan key; the translator, the summaries and Learn have their own keys ("Translator" settings) and are not touched. Both keys travel in the same settings sync group `agent-backends` (whole value, newest change wins, as before); an older engine does not know `codingPlanKey`, ignores it and drops it when it next writes the entry, so the key may have to be entered again after such an engine saved the entry.

Endpoint: the Coding Plan key uses the same Anthropic-compatible base URL as the API key in each region (`https://open.bigmodel.cn/api/anthropic`, `https://api.z.ai/api/anthropic`), so the registry keeps one host per region. Checked 2026-12-05: the Coding Plan pages for Claude Code (docs.bigmodel.cn/cn/coding-plan/tool/claude, docs.z.ai/devpack/tool/claude) give exactly these URLs, and the standard-API page of bigmodel.cn (docs.bigmodel.cn/cn/guide/develop/claude/introduction) names the same one for `base_url`. Known limit: the z.ai standard-API Claude page could not be fetched, so the international host is confirmed for the Coding Plan only; a key bought in one region does not work in the other.
`GET/PUT /api/claude-backends/settings` stays as it is.

## Terminal routes

| Route | Body → answer |
|---|---|
| `POST /api/tasks/:id/terminals` (exists) | `{ agent: 'claude', backend?: 'deepseek' \| 'glm', session_id?, title? }` → `{ terminal_id, title, agent, backend?, work_dir, has_start_command }`. With `session_id`: any backend (no `BACKEND_MISMATCH`). |
| `GET /api/tasks/:id/terminals` (exists) | rows carry `backend` for Claude rows that have one. Only `claude` rows are listed as agents; an old `codex` or `opencode` row is a plain terminal. |
| `GET /api/tasks/:id/agent-sessions?agent=claude` (exists; `agent=codex` from an older client answers `[]`) | entries carry `backend` when the session last ran on one (a row decides, else the transcript hint). |
| `GET /api/tasks/:id/terminals/:terminalId/backends` (new) | → `{ agent, current: null \| id, state: 'idle' \| 'running' \| 'waiting' \| 'done', session: 'resume' \| 'fresh', options: [ { id: null, label: 'Official', available: true }, { id: 'deepseek', label: 'DeepSeek', model, key_set, available, reason?, message? }, { id: 'glm', label: 'GLM', model, key_set, region, available, reason?, message? } ] }`. 400 `INVALID_BACKEND` for a terminal that is no Claude session. `Cache-Control: no-store`. |
| `POST /api/tasks/:id/terminals/:terminalId/backend` (new) | `{ backend: null \| 'official' \| 'deepseek' \| 'glm', force?: boolean }` → `{ terminal_id, agent, backend: null \| id, changed, resumed }`. Errors: 1.6. |

Engine: the same two new routes under `/v1/tasks/:id/terminals/:terminalId/…` (`requireEngineAuth('terminal:execute')`).
Proxy: `/api/remote-servers/:id/tasks/:taskId/terminals/:terminalId/backends` and `…/backend`; `terminalOptions` already forwards `backend`.

Exports of `routes/terminal.js` (stubs in the base): `terminalBackends(taskId, terminalId)`, `switchBackend(taskId, terminalId, body)`, and `agentBackendSettings()` (the service; `claudeBackendSettings` stays exported).

## The switch

`lib/backend-switch.js` holds the logic (`createBackendSwitch(deps)` gives async `options(taskId, id)` and `run(taskId, id, body)`; `errorBody(error)` is the JSON of a failed route, `{ error, message?, reason?, state? }`);
`routes/terminal.js` `backendSwitch()` builds the dependencies from the file's internals, and `routes/tasks.js` has the two routes (the Engine routes use the same two functions and `errorBody`).
Both functions are async: `run` waits (at most 3 s) until the old shell has really ended before it starts the new one, so a CLI that keeps its session while it ends never meets its twin.
The order of `run`: the row must be Claude (`INVALID_BACKEND`; an unknown row is 404); a body without `backend` is `INVALID_BACKEND`; the same backend answers `changed: false` and touches nothing; then, before anything is stopped, the key
(`backendConfig` throws `<ID>_KEY_MISSING`), and the task; then the busy check
(a live shell that is `running`, or waits for an answer, is `AGENT_BUSY` with `state` `running` / `waiting`, unless `force: true`); then `resumed` (the row names a session whose file exists); then the row is
written, a first-start command that was never typed is dropped, the old shell is detached and ended, and the new shell is started at once (`getOrCreateSession`, which reads the row's new backend through `terminalLaunch` and `reopenCommand`).
A terminal with no live shell only changes its row; its next connection starts on the new backend. If the new shell cannot start, the row goes back, a shell is started on the old backend and the answer is `BACKEND_SWITCH_FAILED` 500 with
"The session could not start on GLM. It is back on DeepSeek.". The options answer lists Official, DeepSeek and GLM with `model` (the person's model for this agent, else the default), `key_set`, GLM's `region`, and `available` with `reason` / `message`.

## Fork

A fork copies a Claude conversation into a NEW session on another backend; the source session is not touched and keeps running (the owner's request, 2026-12-04: "fork a session to DeepSeek to continue"). The switch above moves one session; a fork makes a second one, so the person can try the same conversation on DeepSeek and keep the Official one.

- Route: the create route. `POST /api/tasks/:id/terminals { agent: 'claude', backend?: 'deepseek' | 'glm', fork_from: <terminal id of this task> }` (the Engine's `/v1/tasks/:id/terminals` and the proxy's `/api/remote-servers/:id/tasks/:taskId/terminals` take the same body). No `backend` forks onto Official. `fork_from` cannot be combined with `session_id` or `command`. The answer is the create answer plus `fork_from`.
- Server (`createFork` in `routes/terminal.js`): the source must be a Claude terminal of the task, else 400 `INVALID_FORK` (an unknown id: 404 `TERMINAL_NOT_FOUND`); the key of the backend is checked first (409 `<ID>_KEY_MISSING`); the session the source runs now (`liveAgentSessionId`, after a `/resume` or an earlier fork it is not always the bound one) must have a transcript, else 409 `NOTHING_TO_FORK` with a message ("No message has been sent in this session yet, so there is nothing to copy. Start a new session instead."). Nothing is made on a refusal.
- The new terminal gets its own session id up front and runs `claude --resume <source> --fork-session --session-id <new>` (`forkClaudeCommand` in `lib/agent-sessions.js`; Claude Code refuses `--session-id` with `--resume` without `--fork-session`). Its directory is the source's, because Claude looks for a session in the folder it runs in. On Official the model flag of the source's transcript is added, as for any resume on Official.
- The row keeps `fork_from` (the source's session id; column added in `db/index.js`). A start that finds no transcript of the row's own (the server restarted before the first connection) copies the source again instead of starting an empty session (`reopenCommand`); once the fork has its transcript, a restart is a plain resume of it. Without the source's transcript it starts new, as any row does.
- Capability `terminal:fork` (`FORK_CAPABILITY`, listed in `CAPABILITIES`). The proxy refuses a fork to an Engine without it, 501 `FORK_UNSUPPORTED`, before anything is sent (an older Engine would ignore `fork_from` and start an empty session); a fork onto a provider also needs the pair's capability, as for any create.
- Page: the dialog of "Switch backend" in fork mode (`state.backendSwitch.mode === 'fork'`; "Fork" in `docs/design/page-dialogs.md`). Entry "Fork to another backend…" (behind "More") in the session row's menu, for a Claude session only. Pure rules: `forkState`, `forkDefault`, `forkRuns` in `scripts/h5-shell/agent-backend.mjs` and the fork branch of `switchView` (`backend-switch.mjs`); the request and the opening of the new session are `forkGo` in `public/js/h5.js`. Tests: `test/terminal-fork.test.js`, `test/h5-backend-switch.test.js`, `test/agent-backends-engine.test.js`, `scripts/test-h5-backend-switch-browser.cjs`.

## Capabilities

`/v1/info` lists every entry of `CAPABILITIES` (1.1). The proxy:

- create with a backend: needs `capabilityOf(agent, backend)`; missing → 501 `CLAUDE_BACKEND_UNSUPPORTED` (Claude + DeepSeek, as today) or 501 `BACKEND_UNSUPPORTED`;
- `…/backends` and `…/backend`: need `terminal:backend-switch`; missing → 501 `BACKEND_SWITCH_UNSUPPORTED`; a switch to a provider also needs the pair's capability.

## Error codes

The codes: `INVALID_BACKEND` 400, `DEEPSEEK_KEY_MISSING` / `GLM_KEY_MISSING` 409 (+ `message`), `BACKEND_UNAVAILABLE` 409 (+ `reason`, `message`; no engine of this version answers it), `AGENT_BUSY` 409 (+ `state`), `BACKEND_SWITCH_FAILED` 500 (+ `message`), `BACKEND_UNSUPPORTED` 501, `BACKEND_SWITCH_UNSUPPORTED` 501, `CLAUDE_BACKEND_UNSUPPORTED` 501 (kept), `BACKEND_MISMATCH` 409 (older engines only). Every route answers `{ error, message?, reason?, state? }`; the page reads `error.data`.
Chinese: `public/js/i18n-zh-server.js`, keyed by the exact English text.

## State keys and page state

- `lib/server-state-keys.js` + `docs/design/server-state-keys.md`: `agent-backends:<owner>`, shared, "settings sync, group agent-backends (encrypted)".
- `services/settings-sync.js`: `SCOPES['agent-backends'] = 'shared'`, `entry('agent-backends', () => require('./agent-backends'), { secret: true })`.
- Shared page state key `new-session-backend`: `'official' | 'deepseek' | 'glm'` (declared where the page-state keys are declared; last writer wins).
- Recent entries: `backend` may be `'deepseek'`, `'glm'` or `'official'`, for agent `claude`.
- No browser storage key is added.

## The page module

```js
BACKENDS = { deepseek: { badge: 'DeepSeek', tag: 'DS', via: { claude: 'Claude Code through the DeepSeek API' } }, glm: { badge: 'GLM', tag: 'GLM', via: {…} } }
CHOICES = ['official', 'deepseek', 'glm']                       // the chips, in order
backendOf(row) / badgeOf(row) / tagOf(row)                      // any agent, any known id; 'official' and unknown -> null / ''
capabilityOf(agent, backend), SWITCH_CAPABILITY
pairRuns(from, agent, backend) / switchRuns(from)               // local: true; linked: the capability is listed
createOptions(agent, choice) -> { agent, backend? }             // official -> no backend field
resumeOptions(agent, row, from) -> { agent, session_id, backend? }   // the row's last backend
keyMissingBackend(error), failureText(error), errorCode(error)
switchState(info, picked, activity) -> { canSwitch, working, label: 'Switch' | 'Stop and switch', body: { backend, force? } }
optionNote(option, engineName) -> text                          // 'deepseek-flash · key saved', 'No key yet', '<engine> needs an update first', the server's message
cardState(saved, draft), emptyDraft(saved), saveBody(backend, draft)
```

Element ids (tests use them): backend segments `#h5-new-backend` (radiogroup) with `[data-backend]`; menu entries "Switch backend…" and "Fork to another backend…" (the latter behind "More") of the session row's menu (no ids); dialog `#h5-backend-switch` with `[data-backend]` radios, `#h5-backend-switch-go`, `#h5-backend-switch-busy`, `#h5-backend-switch-error`, `#h5-backend-switch-working`; settings rows `#h5-sec-deepseek` and `#h5-sec-glm`, forms `#h5-backend-deepseek`, `#h5-backend-glm`, fields `#h5-backend-<id>-key`, `-claude-model`, `-claude-small`, `#h5-backend-glm-region`, buttons `#h5-backend-<id>-save`, `-clear`.

## Details fixed by the base branch

- `lib/agent-backends.js` also exports `CLAUDE_MARKER`, `SWITCH_CAPABILITY` (`'terminal:backend-switch'`) and `AGENTS_WITH_BACKENDS`. `BACKENDS.<id>` is `{ label, claude: { baseUrl, model, smallModel, proModel, subagentModel, env } }`; GLM has `defaultRegion` and `regions.<cn|intl>` instead of the base URLs (`claudeBaseUrl`, `claudeFableModel`, `claudeEnv`).
- `regionOf` returns `{ id, label, host, ... }` (a copy with the id added) for GLM, the default region for an empty or unknown id, and null for a backend without regions. `claudeEnv` / `applyClaudeEnv` throw `INVALID_BACKEND` (400) for an unknown backend (`'official'` included: the caller does not call them for Official).
- `claudeEnv(...).set` carries both markers, `TA_AGENT_BACKEND` and `TA_CLAUDE_BACKEND`; `settingsEnv` has no marker and no key. `withoutBackendEnv` also strips the variables of GLM (`API_TIMEOUT_MS`, `DISABLE_TELEMETRY`, `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT`).
- The old module `lib/claude-backends.js` knows DeepSeek on Claude only: its `isBackend('glm')` is false, its `cleanBackend` throws for GLM, and its `MARKER` is `TA_CLAUDE_BACKEND`. New code uses the registry.
- `scripts/h5-shell/agent-backend.mjs` also exports `CHOICE_LABELS`, `AGENTS`, `errorCode`, `isBackendMismatch`, `MISMATCH_TEXT`, `UNSUPPORTED_TEXT`, `BACKEND_UNSUPPORTED_TEXT`, `SWITCH_UNSUPPORTED_TEXT`, `BUSY_TEXT`. `switchState(info, picked, activity)`: `picked` is an option id, `null` or `'official'` for Official, `undefined` for none; `body.backend` is `null` for Official; `force: true` only while working. A provider whose option has `key_set: false`, or `available: false`, cannot be switched to. `resumeOptions(agent, row, from)` ignores `from`.
- The draft of the settings card is `{ key, planKey, region, claudeModel, claudeSmall }` (`planKey` is GLM only, sent as `coding_plan_key` when typed); the saved entry is one value of `.backends` of `GET /api/agent-backends/settings`; `saveBody(backend, draft)` sends `region` only when the draft has one.

## Settings page

`scripts/h5-shell/AgentBackends.jsx` (replaces `ClaudeBackends.jsx`): two form rows of Settings, Keys and storage, part "Model providers" (`#h5-sec-deepseek` and `#h5-sec-glm`, shared scope; [settings-rows.md](settings-rows.md); the part ids `claude-backends` and `agent-backends` open the DeepSeek row through aliases in `settings-target.mjs`; found by Settings search). Official has nothing to set and no row. A row says which key is saved or "No key"; its dim line is GLM's region and host, or DeepSeek's Claude models when the person set them (`keys-rows.mjs`). The forms are `#h5-backend-deepseek` and `#h5-backend-glm` (`data-source` plan, own, translator or none). One GET of `/api/agent-backends/settings` for both; each block has its own draft (`emptyDraft`, `cardState`, `saveBody` of `agent-backend.mjs`), its own Save and Clear key, `useFeedback`, `useUnsavedGuard` and `useSyncAfterSave` (`claude-backends` for DeepSeek, whose key and Claude models still travel with the older group; `agent-backends` for GLM). The region is two side-by-side buttons (`ToggleButtonGroup` `#h5-backend-glm-region`, the host of the chosen one beside them) inside the GLM form, saved with it. Ids: `#h5-backend-<id>-key-line` (the whole sentence about the key: always on DeepSeek, on GLM only without a key), `-key` (labelled "API key" on GLM), `-claude-model`, `-claude-small`, `-note`, `-save`, `-clear`, `-feedback`. The GLM block also has the field `#h5-backend-glm-plan-key` ("Coding Plan key", masked like the API key, helper "Claude sessions use this key first; other features use the API key.") and the button `#h5-backend-glm-plan-clear` (asks first, sends `clear_coding_plan_key`, and says whether the API key takes over or sessions cannot start). The state `plan` is a saved Coding Plan key (the row says "Coding Plan key saved"); `Clear key` stays the API key's. A model field shows the server default as its placeholder; empty is sent as `''`. The key is sent only when typed and is never filled back. A 404 from the route shows one note in the row's block ("older version", `#h5-backend-<id>-older`) and no form. Test: `scripts/test-h5-agent-backends-settings-browser.cjs`.

## Tags

A session on a provider backend wears the small blue tag (`BackendBadge`, `tagOf`): "DS" for DeepSeek, "GLM" for GLM, the same in the session header, the column header, the task list rows, the Recent rows and the Recent sessions sheet. Official has none. Only the drawn text is short: the tooltip and the screen reader text say the full name (`badgeOf`), `data-backend` stays `deepseek` or `glm`, and every dialog, menu, setting and message names the backend in full. Where the tag is the "Switch backend" button, its title and `aria-label` stay "Switch backend". The read-only tag is `role="img"` with the full name as its label when the text is short.

## New session: the backend

Page: `NewSessionDialog` (with `BackendSegments`) in `scripts/h5-shell/TaskDrawer.jsx`, the New session block of `public/js/h5.js` (`showSessionKinds`, `ui.actions.menuBackend`, `startSession`, `openAgentSessions`), the pure rules in `scripts/h5-shell/new-session-backend.mjs`. Tests: `test/h5-new-session-backend.test.js`, `scripts/test-h5-agent-backend-browser.cjs`.

- **Segments.** `#h5-new-backend` is a `radiogroup` of text segments (Official, DeepSeek, GLM; `role="radio"`, `aria-checked`, one tab stop, the chosen one filled faintly), 24px high on the Claude row of the first list (28px with a 44px touch target in touch input mode; the earlier-sessions list has none). A press chooses the backend, highlights Claude and never creates; the rows redraw.
- **Rows.** The Claude row has no tag and no caption of its own, the segments say the backend; in the earlier list "New Claude session" wears the blue tag (`BackendBadge`). Terminal and Notebook do not change. A row whose pair the engine cannot run (`pairRuns`) is disabled with "<engine> needs an update first" on its line (its "Earlier ›" too); the segments stay usable. The create body is `createOptions(agent, choice)`: no `backend` for Official, never for a terminal.
- **Keyboard (computer).** Left and Right choose the previous and next backend (wrapping) while the name field is empty (with a name typed they move the caret) and on a focused segment; Up, Down and Enter keep their meaning. Right on a focused kind still opens its earlier sessions, so the arrows do not change the backend there. The footer shows "←→ Backend" while Claude is highlighted.
- **Remembered chip.** The shared page state key `new-session-backend` (`official`, `deepseek` or `glm`; declared in `public/js/local-keys.js`, listed in `MOVED` of `public/js/page-state.js`, in the key audit of `shared-page-state.md`). It is read when the dialog opens (nothing stored: Official) and written when a Claude session was created from a chip row; a resume, a refused create, a terminal and merely looking at a chip do not write it. The chip stays while the dialog moves to an earlier-sessions list and back.
- **Earlier sessions.** A row resumes on its own backend (`resumeOptions`, its tag "GLM · 12-02 10:14" in the caption), whatever chip is chosen; a row whose backend the engine cannot run is greyed.
- **Key missing.** 409 `DEEPSEEK_KEY_MISSING` / `GLM_KEY_MISSING` shows one line in the dialog, "<Backend> key missing · Nothing was created." with "Open settings" (no second dialog), cleared by choosing a backend; Open settings goes to Settings, part `agent-backends` (`ui.actions.menuKeySettings`). Nothing is created and the chip is not remembered.

## Defaults for new Claude sessions

The person chooses once, for every linked engine, which model, thinking effort and approval level (permission mode) a NEW Claude Code session starts with (the user's request, 2026-12-05; Settings, "Defaults for new sessions"). Checked against Claude Code 2.1.336 (the version `lib/claude-managed.js` pins, `claude --help` and the error text of an invalid value). Code: `lib/claude-session-defaults.js` (pure: the allowed values and `sessionFlags`), `services/agent-config.js` (the saved values, `newSessionFlags`), `routes/terminal.js` (`newSessionFlags`, the three commands of a new session), `scripts/h5-shell/SessionDefaults.jsx` and `session-defaults.mjs` (the card). Tests: `test/claude-session-defaults.test.js`, `test/agent-config-routes.test.js`, `test/h5-session-defaults.test.js`, `scripts/test-h5-session-defaults-browser.cjs`.

- **Storage: the existing Claude defaults.** The three choices are the `model`, `effort` and `permission` keys of `defaults.claude` of `agent-config:<owner>` (the `agent-config` settings sync group, "Settings sync" in `settings-sync.md`): no new key and no new group, so they already travel to every linked engine and an engine that does not know the new levels only refuses them like any invalid value. The other keys saved there (status line, language, ...) stay as they are when the card saves. "No value" is the missing key or the empty string; the older `default` of the approval level means the same. The page reads `GET /api/agent-config` and saves `PUT /api/agent-config/defaults` `{ tool: 'claude', values }` (the whole `defaults.claude`, so the card sends back the other saved keys it read).
- **Values** (the CLI's own; `cleanValues` refuses anything else with `INVALID_VALUE`). Model: no value, one of the aliases `fable`, `opus`, `sonnet`, `haiku` that the page offers, or a full model name typed under "Other model ID…" (any name that passes `MODEL_NAME` of `lib/agent-backends.js`: up to 80 characters of letters, digits and `. _ : / - [ ]`, so `sonnet[1m]` works too). Thinking effort: no value, `low`, `medium`, `high`, `xhigh`, `max`. Approval level: no value, `acceptEdits` (accept edits automatically), `plan`, `auto`, `dontAsk` (don't ask), `bypassPermissions` (skip all permission checks). `manual` is Claude Code's new name of "ask for each one" and is not offered: that is no value.
- **What a new session gets.** `sessionFlags` makes ` --model <M> --effort <L> --permission-mode <P>` (in that order, only the keys that have a value) and the command of a NEW Claude session carries it right after `claude --session-id <id>`: the terminal created without `session_id` (`createTerminal`), a terminal row that never started or whose transcript is missing (`reopenCommand`, also the restore after a restart). `--name`, `--settings` and the peer flags follow as before. Nothing saved: the command is what it was. The flags are typed into the shell, so a value is checked again at the moment of use (`cleanSessionDefaults`) and a stored value that does not pass is left out; a model with `[` or `]` is single-quoted.
- **What never gets them.** A resume (`createTerminal` with a `session_id`, a terminal whose transcript exists, the Recent list), a fork, a switch of backend (all of them continue an existing session and keep what it had), and every plain terminal. The flags outrank `settings.json` and the shared Claude settings, which stay what Claude Code reads for a session that has no flag.
- **Backends.** Official gets all three. A provider backend (DeepSeek, GLM) has its own models and effort levels, so it gets no `--model` and no `--effort` (a Claude alias would override the provider's model; a chat chooses both in its menu, "Models and effort of a provider session"); the approval level is Claude Code's own and applies on every backend. The page says so under the three choices.
- **Not in `settings.json`.** The old push (`POST /api/agent-config/push`, kept for scripts) writes `permission`, `model` and `effort` into the managed Claude home's `settings.json` as before, which would apply to every session including resumes; the page never pushes, and a push never writes `effort: max` (Claude Code keeps `max` for one session: `fileSkip` of the field).
- **The part.** `#h5-sec-agent-config` "Defaults for new sessions" in Settings, New sessions, shared scope (the part id `agent-config` is the id of the sync group): three rows with a select (Default model, Default thinking effort, Default approval level), each starting on "Claude Code's default" (the empty value) and saved when it is chosen ([settings-rows.md](settings-rows.md)). "Other model ID…" adds a field checked with the server's pattern, saved on Enter or on leaving it. `bypassPermissions` is the last option, in the error colour; chosen, it shows a warning line in the error colour under its row ("New sessions will run commands and change files without asking. ...") and asks first ("Skip all permission checks?", a destructive confirm; Cancel puts the stored value back; saving a model change later does not ask again). It is never the start. An older server without the route (404) says it is older. There is no per-session choice of these on the New session dialog, so nothing there overrides a default.
