# Agent backends

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Claude Code and Codex sessions can run on Official (the person's own login), DeepSeek or GLM, and a running session can switch between them (2026-12-02).
This file holds the CONTRACT in code: the names, tables and messages below are built in the base branch, and the packages that build the rest code against
them. The older file [claude-backends.md](claude-backends.md) describes Claude on DeepSeek, which still works unchanged: `lib/claude-backends.js` and
`scripts/h5-shell/claude-backend.mjs` re-export the old names over the registry, the store `claude-backends:<owner>` keeps its shape and its sync group.

A backend is where an agent CLI sends its requests: `official` (stored as NULL, as before), `deepseek`, `glm`. An agent with backends is `claude` or `codex`;
OpenCode, plain terminals and notebooks have none (`INVALID_BACKEND`). `task_terminals.backend` keeps its column and gets the new values (`glm`, and any value on a
`codex` row): no schema change. Claude takes a provider through the environment of the PTY. Codex takes it through `-c` overrides on the typed command plus variables of the
PTY (`env_key` for the key), so nothing of the person (login, `config.toml`, hooks, sessions) is rewritten.

Files of the base branch: `lib/agent-backends.js` (the registry, complete), `lib/claude-backends.js` (re-export), `scripts/h5-shell/agent-backend.mjs` (page rules,
complete), `scripts/h5-shell/claude-backend.mjs` (re-export); stubs: `services/agent-backends.js`, `lib/codex-catalog.js`, `lib/backend-switch.js`,
`officialModelFlag` in `lib/agent-sessions.js`, and `agentBackendSettings` / `terminalBackends` / `switchBackend` in `routes/terminal.js`. Tests:
`test/agent-backends.test.js`, `test/h5-agent-backend.test.js`.

## The registry

```js
AGENTS_WITH_BACKENDS = ['claude', 'codex']
BACKENDS = { deepseek: {...}, glm: {...} }            // shape in `lib/agent-backends.js`; all provider constants live here
isBackend(value) -> boolean
cleanBackend(agent, value) -> null | 'deepseek' | 'glm'   // undefined / null / '' / 'official' -> null; unknown id, or an agent without backends -> throws INVALID_BACKEND (400)
regionOf(backend, config) -> region object | null         // glm: config.region, else defaultRegion
claudeEnv(backend, config) -> { set, settingsEnv }        // set: every variable, key and markers included; settingsEnv: the non-secret part for TA_CLAUDE_SETTINGS
applyClaudeEnv(env, backend, config) -> { env, settingsEnv }          // CONFLICTING_ENV removed, then set
codexLaunch(backend, config, { catalog = null }) -> { env, flags }    // env: TA_CODEX_API_KEY, TA_CODEX_BASE_URL, TA_CODEX_MODEL, [TA_CODEX_CATALOG], TA_AGENT_BACKEND; flags: the string typed after the command
withoutBackendEnv(env) -> env                             // strips when TA_AGENT_BACKEND or TA_CLAUDE_BACKEND is set
backendOfModel(model) -> 'deepseek' | 'glm' | null        // /^deepseek/i, /^glm/i (the transcript hint)
capabilityOf(agent, backend) -> string                    // 'terminal:claude-backend' for claude+deepseek, else `terminal:backend:${agent}:${backend}`
CAPABILITIES -> [ 'terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend:codex:deepseek', 'terminal:backend:codex:glm', 'terminal:backend-switch' ]
CONFLICTING_ENV, MARKER ('TA_AGENT_BACKEND'), CLAUDE_MARKER ('TA_CLAUDE_BACKEND'), MODEL_NAME, CODEX_KEY_ENV ('TA_CODEX_API_KEY')
```

`config` (what `services/agent-backends.js` `resolve` gives): `{ apiKey, keySource, region, claudeModel, claudeSmallModel, codexModel }` (empty string = the registry default).
`lib/claude-backends.js` stays and re-exports the old names (`BACKENDS` with only `deepseek` for the old store, `backendEnv`, `applyBackendEnv`, `withoutBackendEnv`, `cleanBackend`, `isBackend`, `MARKER`, `MODEL_NAME`, `CONFLICTING_ENV`), so `services/claude-backends.js`, `services/page-state-merge.js` and the existing tests keep passing until their package touches them.

## Environment and arguments

Claude, per backend (`claudeEnv`):

| Variable | DeepSeek (unchanged) | GLM cn | GLM intl |
|---|---|---|---|
| `ANTHROPIC_BASE_URL` | `https://api.deepseek.com/anthropic` | `https://open.bigmodel.cn/api/anthropic` | `https://api.z.ai/api/anthropic` |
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

Codex, per backend (`codexLaunch`). The flags, in this order, typed after `codex` or `codex resume <id>` and before the peer flags:

```
-c model_provider=<P> -c model_providers.<P>.name=<Label> -c "model_providers.<P>.base_url=$TA_CODEX_BASE_URL"
-c model_providers.<P>.env_key=TA_CODEX_API_KEY -c model_providers.<P>.wire_api=responses
[-c "model_catalog_json=$TA_CODEX_CATALOG"] -c model_reasoning_effort=<E> -c model_context_window=<N> -c web_search=disabled -m "$TA_CODEX_MODEL"
```

| | DeepSeek | GLM cn | GLM intl |
|---|---|---|---|
| `<P>` / `<Label>` | `ta-deepseek` / `DeepSeek` | `ta-glm` / `GLM` | `ta-glm` / `GLM` |
| `TA_CODEX_BASE_URL` (a TOML string, quotes included, like `TA_PEER_MCP_COMMAND`) | `"https://api.deepseek.com/"` | `"https://open.bigmodel.cn/api/v1"` | `"https://api.z.ai/api/v1"` |
| `TA_CODEX_MODEL` | `deepseek-flash` | `glm-5.4` | `glm-5.4` |
| `<E>` | `high` | `max` | `max` |
| `<N>` | `1048576` | `512000` | flag left out |
| `TA_CODEX_CATALOG` | TOML string of the catalog path; flag left out when there is no catalog | same | same |

Never passed: `forced_login_method`, `preferred_auth_method`, `experimental_bearer_token`, a profile, another `CODEX_HOME`.

Resume on Official after a provider (`officialModelFlag` in `lib/agent-sessions.js`):

- Claude: the transcript's newest assistant model is not `claude*` → append `--model <M>` right after `--resume <id>`; `<M>` = the newest `claude*` model in the tail, else `default`. (Before `--name`, `--settings`, `--mcp-config`; `--mcp-config` stays last.)
- Codex: the newest `turn_context.model` is `deepseek*` or `glm*` → append `-m <M>` with the newest other model in the file; none → no flag.
- `<M>` is checked against `MODEL_NAME` before it is typed.

## Settings

```js
createAgentBackends({ db, sessionSecret, translatorKey? }) -> {
  resolve(owner, backend) -> config | null      // null = no usable key. deepseek: services/claude-backends.js resolve() + codexModel of the new store
  view(owner) -> see below
  save(owner, body) -> view
}
exportForSync / importFromSync / SYNC_GROUP = 'agent-backends'      // only the new store
```

State: `agent-backends:<owner>` = `{ glm?: { apiKey, region, claudeModel, claudeSmallModel, codexModel }, deepseek?: { codexModel } }` (strings, '' = none; `region` 'cn' | 'intl' | ''). Encrypted through `settings-sync-store`. `claude-backends:<owner>` is not changed in shape or meaning.

`GET /api/agent-backends/settings` →

```json
{ "backends": {
  "deepseek": { "label": "DeepSeek", "keySet": true, "keySource": "own",
    "claude": { "model": "deepseek-flash[1m]", "small_model": "deepseek-flash", "default_model": "deepseek-flash[1m]", "default_small_model": "deepseek-flash" },
    "codex": { "model": "deepseek-flash", "default_model": "deepseek-flash" } },
  "glm": { "label": "GLM", "keySet": false, "keySource": null, "region": "cn",
    "regions": [ { "id": "cn", "label": "China", "host": "open.bigmodel.cn" }, { "id": "intl", "label": "International", "host": "api.z.ai" } ],
    "claude": { "model": "glm-5.4[1m]", "small_model": "glm-5.3-flash[1m]", "default_model": "glm-5.4[1m]", "default_small_model": "glm-5.3-flash[1m]" },
    "codex": { "model": "glm-5.4", "default_model": "glm-5.4" } } } }
```

`PUT /api/agent-backends/settings { backend, api_key?, clear?, region?, claude_model?, claude_small_model?, codex_model? }` → the same answer. Rules as today: an empty or missing key keeps the saved one, `clear: true` removes the saved key, an empty model is the default, 400 with the English message for a bad key, model name or region. For `deepseek` the key and the Claude models are written through `services/claude-backends.js` `save` (the old store), `codex_model` to the new store. `keySource` for GLM: `'own'` or null.
`GET/PUT /api/claude-backends/settings` stays as it is.

## Terminal routes

| Route | Body → answer |
|---|---|
| `POST /api/tasks/:id/terminals` (exists) | `{ agent: 'claude' \| 'codex', backend?: 'deepseek' \| 'glm', session_id?, title? }` → `{ terminal_id, title, agent, backend?, work_dir, has_start_command }`. With `session_id`: any backend (no `BACKEND_MISMATCH`). |
| `GET /api/tasks/:id/terminals` (exists) | rows carry `backend` for Claude and Codex rows that have one. |
| `GET /api/tasks/:id/agent-sessions?agent=claude\|codex` (exists) | entries carry `backend` when the session last ran on one (a row decides, else the transcript hint). |
| `GET /api/tasks/:id/terminals/:terminalId/backends` (new) | → `{ agent, current: null \| id, state: 'idle' \| 'running' \| 'waiting' \| 'done', session: 'resume' \| 'fresh', options: [ { id: null, label: 'Official', available: true }, { id: 'deepseek', label: 'DeepSeek', model, key_set, available, reason?, message? }, { id: 'glm', label: 'GLM', model, key_set, region, available, reason?, message? } ] }`. 400 `INVALID_BACKEND` for a terminal that is no Claude or Codex session. `Cache-Control: no-store`. |
| `POST /api/tasks/:id/terminals/:terminalId/backend` (new) | `{ backend: null \| 'official' \| 'deepseek' \| 'glm', force?: boolean }` → `{ terminal_id, agent, backend: null \| id, changed, resumed }`. Errors: 1.6. |

Engine: the same two new routes under `/v1/tasks/:id/terminals/:terminalId/…` (`requireEngineAuth('terminal:execute')`).
Proxy: `/api/remote-servers/:id/tasks/:taskId/terminals/:terminalId/backends` and `…/backend`; `terminalOptions` already forwards `backend`.

Exports of `routes/terminal.js` (stubs in the base): `terminalBackends(taskId, terminalId)`, `switchBackend(taskId, terminalId, body)`, and `agentBackendSettings()` (the service; `claudeBackendSettings` stays exported).

## Capabilities

`/v1/info` lists every entry of `CAPABILITIES` (1.1). The proxy:

- create with a backend: needs `capabilityOf(agent, backend)`; missing → 501 `CLAUDE_BACKEND_UNSUPPORTED` (Claude + DeepSeek, as today) or 501 `BACKEND_UNSUPPORTED`;
- `…/backends` and `…/backend`: need `terminal:backend-switch`; missing → 501 `BACKEND_SWITCH_UNSUPPORTED`; a switch to a provider also needs the pair's capability.

## Error codes

The codes: `INVALID_BACKEND` 400, `DEEPSEEK_KEY_MISSING` / `GLM_KEY_MISSING` 409 (+ `message`), `BACKEND_UNAVAILABLE` 409 (+ `reason`, `message`), `AGENT_BUSY` 409 (+ `state`), `BACKEND_SWITCH_FAILED` 500 (+ `message`), `BACKEND_UNSUPPORTED` 501, `BACKEND_SWITCH_UNSUPPORTED` 501, `CLAUDE_BACKEND_UNSUPPORTED` 501 (kept), `BACKEND_MISMATCH` 409 (older engines only). Every route answers `{ error, message?, reason?, state? }`; the page reads `error.data`.
Chinese: `public/js/i18n-zh-server.js`, keyed by the exact English text.

## State keys and page state

- `lib/server-state-keys.js` + `docs/design/server-state-keys.md`: `agent-backends:<owner>`, shared, "settings sync, group agent-backends (encrypted)".
- `services/settings-sync.js`: `SCOPES['agent-backends'] = 'shared'`, `entry('agent-backends', () => require('./agent-backends'), { secret: true })`.
- Shared page state key `new-session-backend`: `'official' | 'deepseek' | 'glm'` (declared where the page-state keys are declared; last writer wins).
- Recent entries: `backend` may be `'deepseek'`, `'glm'` or `'official'`, for agent `claude` and `codex`.
- No browser storage key is added.

## The page module

```js
BACKENDS = { deepseek: { badge: 'DeepSeek', via: { claude: 'Claude Code through the DeepSeek API', codex: 'Codex through the DeepSeek API' } }, glm: { badge: 'GLM', via: {…} } }
CHOICES = ['official', 'deepseek', 'glm']                       // the chips, in order
backendOf(row) / badgeOf(row)                                   // any agent, any known id; 'official' and unknown -> null / ''
capabilityOf(agent, backend), SWITCH_CAPABILITY
pairRuns(from, agent, backend) / switchRuns(from)               // local: true; linked: the capability is listed
createOptions(agent, choice) -> { agent, backend? }             // official -> no backend field
resumeOptions(agent, row, from) -> { agent, session_id, backend? }   // the row's last backend
keyMissingBackend(error), failureText(error), errorCode(error)
switchState(info, picked, activity) -> { canSwitch, working, label: 'Switch' | 'Stop and switch', body: { backend, force? } }
optionNote(option, engineName) -> text                          // 'deepseek-flash · key saved', 'No key yet', '<engine> needs an update first', the server's message
cardState(saved, draft), emptyDraft(saved), saveBody(backend, draft)
```

Element ids (tests use them): chips `#h5-new-backend` (radiogroup) with `[data-backend]`; menu row `#h5-session-backend`; dialog `#h5-backend-switch` with `[data-backend]` radios, `#h5-backend-switch-go`, `#h5-backend-switch-busy`, `#h5-backend-switch-error`, `#h5-backend-switch-working`; settings section `#h5-sec-agent-backends`, cards `#h5-backend-deepseek`, `#h5-backend-glm`, fields `#h5-backend-<id>-key`, `-claude-model`, `-claude-small`, `-codex-model`, `#h5-backend-glm-region`, buttons `#h5-backend-<id>-save`, `-clear`.

## Details fixed by the base branch

- `lib/agent-backends.js` also exports `CLAUDE_MARKER`, `SWITCH_CAPABILITY` (`'terminal:backend-switch'`) and `AGENTS_WITH_BACKENDS`. `BACKENDS.<id>` is `{ label, claude: { baseUrl, model, smallModel, proModel, subagentModel, env }, codex: { provider, baseUrl, model, effort, contextWindow, minVersion, models } }`; GLM has `defaultRegion` and `regions.<cn|intl>` instead of the base URLs (`claudeBaseUrl`, `codexBaseUrl`, `claudeFableModel`, `claudeEnv`, `codexContextWindow`). `models` holds the catalog fields T-Agent overrides (`slug`, `display_name`, `description`, `context_window`, `max_context_window`, `input_modalities`, `supported_reasoning_levels` as `{ effort, description }`, `default_reasoning_level`, `supports_search_tool`, `apply_patch_tool_type`, `shell_type`, `support_verbosity`, `prefer_websockets`, `visibility`, `priority`, `upgrade`, `availability_nux`).
- `regionOf` returns `{ id, label, host, ... }` (a copy with the id added) for GLM, the default region for an empty or unknown id, and null for a backend without regions. `claudeEnv` / `codexLaunch` / `applyClaudeEnv` throw `INVALID_BACKEND` (400) for an unknown backend (`'official'` included: the caller does not call them for Official).
- `claudeEnv(...).set` carries both markers, `TA_AGENT_BACKEND` and `TA_CLAUDE_BACKEND`; `settingsEnv` has no marker and no key. `codexLaunch(...).env` carries `TA_AGENT_BACKEND` only. `TA_CODEX_BASE_URL` and `TA_CODEX_CATALOG` are TOML basic strings (JSON-quoted). `withoutBackendEnv` also strips the variables of GLM (`API_TIMEOUT_MS`, `DISABLE_TELEMETRY`, `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT`) and of Codex.
- The old module `lib/claude-backends.js` knows DeepSeek on Claude only: its `isBackend('glm')` is false, its `cleanBackend` throws for Codex and for GLM, and its `MARKER` is `TA_CLAUDE_BACKEND`. New code uses the registry.
- `scripts/h5-shell/agent-backend.mjs` also exports `CHOICE_LABELS`, `AGENTS`, `errorCode`, `isBackendMismatch`, `MISMATCH_TEXT`, `UNSUPPORTED_TEXT`, `BACKEND_UNSUPPORTED_TEXT`, `SWITCH_UNSUPPORTED_TEXT`, `BUSY_TEXT`. `switchState(info, picked, activity)`: `picked` is an option id, `null` or `'official'` for Official, `undefined` for none; `body.backend` is `null` for Official; `force: true` only while working. A provider whose option has `key_set: false`, or `available: false`, cannot be switched to. `resumeOptions(agent, row, from)` ignores `from`.
- The draft of the settings card is `{ key, region, claudeModel, claudeSmall, codexModel }`; the saved entry is one value of `.backends` of `GET /api/agent-backends/settings`; `saveBody(backend, draft)` sends `region` only when the draft has one.
- Stubs (they throw `NOT_IMPLEMENTED` with `code: 'NOT_IMPLEMENTED'`, except where a neutral value is natural): `services/agent-backends.js` (`createAgentBackends`, `exportForSync`, `importFromSync`; `SYNC_GROUP` is real), `lib/codex-catalog.js` `catalogPath` (null), `lib/backend-switch.js` `createBackendSwitch` (`options`, `run` throw), `lib/agent-sessions.js` `officialModelFlag` (`''`), and in `routes/terminal.js` `agentBackendSettings()`, `terminalBackends(taskId, terminalId)`, `switchBackend(taskId, terminalId, body)`, exported.

## New session: backend chips

Page: `NewSessionDialog` and `KeyMissingDialog` in `scripts/h5-shell/TaskDrawer.jsx`, the New session block of `public/js/h5.js` (`showSessionKinds`, `ui.actions.menuBackend`, `startSession`, `openAgentSessions`), the pure rules in `scripts/h5-shell/new-session-backend.mjs`. Tests: `test/h5-new-session-backend.test.js`, `scripts/test-h5-agent-backend-browser.cjs`.

- **Chips.** `#h5-new-backend` is a `radiogroup` of MUI `Chip`s (Official, DeepSeek, GLM; `role="radio"`, `aria-checked`, one tab stop, a check icon on the chosen one), 32px tall inside a 36px row (44px in touch input mode), under the caption "Backend for Claude and Codex", above the list of the first list only (the earlier-sessions list has none). The chips redraw the first list; the highlighted row stays.
- **Rows.** The Claude and Codex rows wear the blue tag (`BackendBadge`) and the caption "Claude Code through the GLM API" / "Codex through the GLM API" under a provider chip. OpenCode says "Uses its own provider settings" under a provider chip; New Terminal and Shell notebook do not change. A row whose pair the engine cannot run (`pairRuns`) is greyed with "<engine> needs an update first" (the chevron of it too). The create body is `createOptions(agent, chip)`: no `backend` for Official, never for OpenCode or a terminal.
- **Keyboard (computer).** Left and Right choose the previous and next chip (wrapping) while the name field is empty (with a name typed they move the caret) and on a focused chip; Up, Down and Enter keep their meaning. Right on a focused list row still opens its earlier sessions, so the arrows do not change the chip there. The hint reads "Enter to create · ↑↓ to choose · ←→ backend". The chips are a tab stop between "Run a command when it starts" and the list.
- **Remembered chip.** The shared page state key `new-session-backend` (`official`, `deepseek` or `glm`; declared in `public/js/local-keys.js`, listed in `MOVED` of `public/js/page-state.js`, in the key audit of `shared-page-state.md`). It is read when the dialog opens (nothing stored: Official) and written when a Claude or Codex session was created from a chip row; a resume, a refused create, OpenCode, a terminal and merely looking at a chip do not write it. The chip stays while the dialog moves to an earlier-sessions list and back.
- **Earlier sessions.** A row resumes on its own backend (`resumeOptions`, its tag "GLM · 12-02 10:14" in the caption), whatever chip is chosen; a row whose backend the engine cannot run is greyed. "New Codex session" at the top uses the chip and wears its tag.
- **Key missing.** 409 `DEEPSEEK_KEY_MISSING` / `GLM_KEY_MISSING` opens "<Backend> key missing" (Cancel, Open settings) over the dialog; Open settings goes to Settings, part `agent-backends` (`ui.actions.menuKeySettings`). Nothing is created and the chip is not remembered.
