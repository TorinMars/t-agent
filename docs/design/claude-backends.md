# Claude backends

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Claude terminals on another backend (DeepSeek's Anthropic-compatible API): the `backend` of a terminal row, the PTY environment and what is removed from it, the saved key (own or the translator's, encrypted, never returned) and models, the settings route, the capability `terminal:claude-backend`, resume and restore, DeepSeek's documented limits, the page (New session row, missing-key dialog, tag, settings card).

> Claude sessions on DeepSeek and GLM, and the switch of a running session, are in [agent-backends.md](agent-backends.md); this file keeps the Claude on DeepSeek part, which is unchanged.

A Claude terminal (agent `claude`) can run on another backend: it still starts the Claude Code CLI, but the CLI is pointed at DeepSeek's Anthropic-compatible API
through environment variables of that terminal's PTY. This file covers the SERVER side and "The page" (2026-12-01): the create-session row, the badge and the settings card.

## What DeepSeek documents (read 2026-12-01; Pro added 2026-12-02)

- Base URL `https://api.deepseek.com/anthropic` and the model name rules: https://api-docs.deepseek.com/guides/anthropic_api.
- The variables for Claude Code and the model ids: https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/ : `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_AUTH_TOKEN` (the key), `ANTHROPIC_MODEL=deepseek-flash[1m]`, `ANTHROPIC_DEFAULT_OPUS_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL=deepseek-flash[1m]`,
  `ANTHROPIC_DEFAULT_HAIKU_MODEL=deepseek-flash`, `CLAUDE_CODE_SUBAGENT_MODEL=deepseek-flash`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432` and `CLAUDE_CODE_EFFORT_LEVEL=max` (added 2026-12-02; first missed). Ids today: `deepseek-flash` and `deepseek-v4-pro`; a name that starts with `claude-opus` is mapped to `deepseek-v4-pro`, other
  `claude*` names to `deepseek-flash`, a name that does not start with `claude` is a 400.
- Not on those pages: `ANTHROPIC_SMALL_FAST_MODEL` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. T-Agent sets both anyway (the first is the older name of the small-model variable
  and is harmless; the second keeps the CLI from sending telemetry and update checks, which a third-party endpoint cannot use).
- Limits of the compatibility layer: images are supported with `deepseek-flash` (user messages and tool results) but replaced by the text "[Unsupported Image]" with
  `deepseek-v4-pro`; client tools work, MCP tool blocks (`mcp_tool_use`, `mcp_tool_result`), `search_result`, `redacted_thinking`, `container_upload` and code-execution results are not supported;
  `top_k`, `cache_control` and `citations` are ignored; `thinking` `budget_tokens` is ignored; web search goes through the DeepSeek API. A person who picks `deepseek-v4-pro` as the main model gives up images.

- Pro (read 2026-12-02): https://api-docs.deepseek.com/quick_start/pricing/ lists two models, `deepseek-flash` (DeepSeek-V4.1-Flash) and `deepseek-v4-pro` (DeepSeek-V4-Pro), both with 1M context and thinking mode; Pro has no vision.
  The anthropic_api page says "claude-opus" is mapped to `deepseek-v4-pro` (billed at the V4 Pro price) and "claude-haiku" / "claude-sonnet" to `deepseek-flash`; with Pro, images become "[Unsupported Image]" and `defer_loading` of tools is ignored. The Claude Code page has no block for Pro.
- The three tiers (2026-12-02): `ANTHROPIC_MODEL` and the sonnet tier are the main model (the person's Model, default `deepseek-flash[1m]`); the opus tier is `proModel` = `deepseek-v4-pro[1m]` always;
  haiku, `ANTHROPIC_SMALL_FAST_MODEL` and the sub-agents are the small model. A session starts on Flash as the official block does, `/model opus` switches to Pro, `/model sonnet` back. This differs on purpose from the block's opus line
  (`deepseek-flash[1m]`), which leaves no way to reach Pro; the mapping section of the same page says opus is Pro. To start on Pro, set Model to `deepseek-v4-pro[1m]`. The `[1m]` suffix on Pro follows the Flash pattern and is not documented for Pro.

All of these are constants in `lib/claude-backends.js` (`BACKENDS.deepseek`: base URL, main model `deepseek-flash[1m]`, small model `deepseek-flash`, Pro model `deepseek-v4-pro[1m]`, the compact window, effort level `max`). A change of a model id or URL is one line there.
The person can override the two models in the settings (stored, validated by `MODEL_NAME`).

## The terminal

- `task_terminals.backend` (TEXT, NULL = Anthropic as before). An additive column of the same loop as `agent` and `agent_session_id` in `db/index.js`; no schema version. Only a row with `agent = 'claude'` can have one.
- `POST …/terminals { agent: 'claude', backend: 'deepseek', … }` (`createTerminal` in `routes/terminal.js`, `lib/claude-backends.js` `cleanBackend`). `backend` absent, null or "" is the default. An unknown value, or any value for another agent, is 400 `INVALID_BACKEND`.
  Without a usable key it is 409 `DEEPSEEK_KEY_MISSING` (plus `message`: where to set it) and no row is made. The answer carries `backend` when set; `GET …/terminals` lists it as `backend` (the page's badge).
- The row keeps the backend, so everything that starts the shell again reads it from the row: a closed terminal that is opened again, the restart restore (`lib/terminal-restore.js` and `restoreCheck` are unchanged: the key is not in the live list, `getOrCreateSession` reads the saved settings again at every start), `reopenCommand`, scheduled prompts (they type into the live terminal) and the Recent list.
  If the key is gone at that time the start fails with the same 409 text on the WebSocket ("Terminal failed to start") and, for the restore, one log line "restore of … skipped: the shell could not start: No DeepSeek API key is saved. …".
- A session continues on the backend it started on. `createTerminal` with a `session_id` that some terminal of this server ran on another backend (or on none) is 409 `BACKEND_MISMATCH`; a session no terminal knows (run by hand) can start on either. `GET …/agent-sessions?agent=claude` adds `backend` to a session that ran on one, so the page can send the same `backend` with the resume. The row decides (a row that ran the session on Anthropic says none); a session no row knows (the terminal was deleted) says `deepseek` when the newest model named in its transcript starts with `deepseek` (`claudeInfo` in `lib/agent-sessions.js`; Claude Code writes the model of every answer into the transcript, a hint that is checked only against the unit and fake-CLI tests, not a real DeepSeek transcript).
- The command typed is unchanged (`claude --session-id <id>` / `claude --resume <id>`; for a session that runs in the background, `claude attach <id>` with no flags: "Sessions that run in the background" in terminals.md; `--name`, `--settings "$TA_CLAUDE_SETTINGS"`, peer flags). The provider is in the PTY environment of that terminal's shell (`terminalLaunch(…, { backend })`):
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the key), `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `…_SONNET_MODEL`, `…_HAIKU_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `CLAUDE_CODE_EFFORT_LEVEL=max`,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and the marker `TA_CLAUDE_BACKEND`. The host's conflicting variables are removed from that environment only (`CONFLICTING_ENV`: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_USE_BEDROCK` / `VERTEX` / `FOUNDRY`, custom headers, base URLs, …).
  The same variables that are no secret are repeated in the `env` of `TA_CLAUDE_SETTINGS` (never the key), because Claude applies the `env` of the person's own settings files after the process environment and `--settings` outranks them. A person's own `ANTHROPIC_AUTH_TOKEN` in a Claude settings file is the one thing this cannot override.
  The hooks of `TA_CLAUDE_SETTINGS` (session hook, activity hooks), the peer MCP flags and the T-Attention listener are untouched.
- Other terminals never see it: the environment is built per shell. A server that was itself started inside a backend terminal sees the marker and drops everything the backend set (`withoutBackendEnv`, called from `withoutInheritedHookEnv`), so a provider or key is not inherited by other terminals or by a notebook kernel.

## The key and the settings

- Which key: this store keeps the one DeepSeek key ("One key per provider" in [settings-sync.md](settings-sync.md)): the translator reads it from here. A DeepSeek key that only the translator has (typed there, or saved by an older version) is copied here at the first read (`services/provider-keys.js` `ensure()`), so it shows as `own`; the translator's copy stays for an older engine, and `clear: true` removes it too. `keySource: 'translator'` remains only for a translator key that could not be copied. (Earlier, until v2.208.0: the translator's key was only read, never copied.)
- `system_state` `claude-backends:<owner>`, encrypted with the session secret (`lib/token-crypto.js`, like `translator:<owner>`): `{ deepseek: { apiKey, model, smallModel } }`. Shared setting: the group `claude-backends` of the settings sync (`services/settings-sync.js`, `secret: true`, the value travels encrypted), so every linked engine has the same key and models; `importFromSync` refuses a malformed value. This is why there is no `/v1` settings route and nothing for it in the device-settings allowlist (which holds no secret routes).
- `GET /api/claude-backends/settings` → `{ deepseek: { keySet, keySource: 'own' | 'translator' | null, model, small_model, default_model, default_small_model } }` (`model` and `small_model` are what a terminal will use). `PUT` takes `{ backend?: 'deepseek', api_key?, model?, small_model?, clear? }`: an empty or missing key keeps the saved one, `clear: true` removes the saved key (the models stay), an empty model is the default again; 400 with the English message on a key with spaces or line breaks, longer than 512 characters, or a bad model name. The key is never in an answer, a log line (the code never logs it), a task row, a terminal row, the live list, a command line, `ps`, a hook payload or a T-Attention field. It exists in memory while the shell starts and in that one PTY's environment (like the terminal's own hook token), and in the encrypted row.
- Capability `terminal:claude-backend` in `/v1/info` (`routes/engine-v1.js`): the Engine takes `backend` on the create, lists it and names it in `agent-sessions`. The Client's remote proxy (`routes/remote-servers.js`) refuses a create with a `backend` for an Engine without it with 501 `CLAUDE_BACKEND_UNSUPPORTED` before anything is sent, so an older engine never quietly starts Anthropic's Claude. The proxy forwards `backend` to an Engine that has it.
- Errors (codes, with Chinese in `public/js/i18n-zh-server.js`): `INVALID_BACKEND` 400, `DEEPSEEK_KEY_MISSING` 409 (with `message`), `BACKEND_MISMATCH` 409, `CLAUDE_BACKEND_UNSUPPORTED` 501.

## The page (2026-12-01, board DeepSeekClaude confirmed by the owner)

Code: `scripts/h5-shell/claude-backend.mjs` (pure rules: the backend of a row, the create and resume bodies, the refusals, the capability, the card state; `test/h5-claude-backend.test.js`),
`BackendBadge.jsx`, `AgentBackends.jsx` (was `ClaudeBackends.jsx`), `h5.js` (`showSessionKinds`, `startSession`, `openAgentSessions`), `TaskDrawer.jsx` (`NewSessionDialog`).
Browser script: `scripts/test-h5-claude-backend-browser.cjs` (fake routes, a made-up key; never a real DeepSeek).
End to end: `scripts/test-h5-deepseek-recent-e2e-browser.cjs` (the real server and page, a fake `claude` that runs the SessionStart hook and writes a transcript; a plain and a DeepSeek session made in the New session dialog are checked in the Recent sheet and tab, on a second browser, after a reload, with the shell closed, in Earlier sessions and with the terminal rows deleted).

- **New session row.** Replaced by the backend segments on the Claude row (Official, DeepSeek, GLM; "New session: the backend" in docs/design/agent-backends.md). The row "Claude · DeepSeek" no longer exists.
  and no "Earlier sessions" chevron. One tap starts it, and Down + Enter on a computer (the typed name is used): `POST …/terminals { agent: 'claude', backend: 'deepseek' }`. There is no
  pre-warning on the row about a missing key. The row is greyed with "<engine> needs an update first" (the `backendRuns` pattern) while the engine's `/info` lacks
  `terminal:claude-backend`; it is not a keyboard choice then. A linked engine goes through the existing proxy route (`/api/remote-servers/<id>/tasks/<task>/terminals`), which carries `backend`.
- **No key.** 409 `DEEPSEEK_KEY_MISSING` (read from `error.data.error`, `keyMissingBackend`) shows one line in the New session dialog, "DeepSeek key missing · Nothing was created." with "Open settings", not the generic "Could not create the terminal". Choosing a backend clears it; Open settings closes the dialog and opens Settings at `claude-backends` (the DeepSeek group, Shared tab).
  `BACKEND_MISMATCH` and `CLAUDE_BACKEND_UNSUPPORTED` have their own failure lines under the choices.
- **Resume.** The earlier Claude sessions (`agent-sessions`) include DeepSeek ones; their rows say "DeepSeek · <time>" and a tap sends `session_id` with the listed `backend`
  (`resumeOptions`); an Anthropic session sends none. A terminal that is opened again from the task list, the Recent list or the switcher is the same terminal row, so the server keeps its backend.
- **The blue tag.** `BackendBadge` (drawn "DS"; "Tags" in [agent-backends.md](agent-backends.md), the theme's `info` colours) after the engine tag in the session header (phone and computer), the session rows of the task list, the Recent tab rows and the Recent sessions sheet. It is read from the terminal's `backend` (`sessionRow`, state key
  `terminalBackend`). The Recent entries carry it too (`backend`, only for agent `claude` and a known backend): `recent-sessions.mjs`, `public/js/page-state.js`, and on the server
  `services/page-state-merge.js` (`backendOn`; an older engine drops the unknown field, so the tag is simply missing there). Anthropic sessions have no tag.
- **Settings.** (Replaced by the card "Agent backends", `#h5-sec-agent-backends`; see "Settings page" in agent-backends.md. What follows is the older card.) "Claude backends" card (`#h5-sec-claude-backends`, part `claude-backends` in the DeepSeek group, scope shared; found by Settings search): an Anthropic row ("Today's login,
  unchanged") and a DeepSeek block with the key line (own key saved / using the key from Chinese-to-English input / no key yet), the own key field (password; never filled back: the dots of a saved
  key are a placeholder), Model and Fast model with the server defaults as placeholders, one note (`#h5-backend-images`) on the tiers and on Pro: a session starts on Flash, `/model opus` switches to Pro (billed at the Pro price), `/model sonnet` goes back, Pro drops images, set Model to `deepseek-v4-pro[1m]` to start on Pro, Clear key (after a question; the error colour when on, off
  without an own key) and Save (off until something changes; the key is only sent when typed). `GET/PUT /api/claude-backends/settings`; the value reaches linked engines through the settings sync.
  An older server (404) says it cannot keep the setting. The key is never in the DOM after saving, in browser storage or in a test snapshot.
- Not done: the New task "Start with" choices (`start-with.mjs`) offer no DeepSeek kind; a new task starts Claude on Anthropic.

## Tests

`test/claude-backends.test.js` (environment building, the marker, validation, the key store and the translator fallback, the settings routes, the sync value), `test/terminal-claude-backend.test.js` (real shells and a fake `claude`: validation and 409, the environment of the backend terminal and only of it, the key absent from commands, `ps`, rows, listings, state and logs, the settings JSON, resume mismatch, restore), `test/claude-backends-engine.test.js` (the capability, the codes, the listings, the proxy refusal), and the registry cases of `test/settings-sync.test.js`. The fake `claude` prints the variable names and values that are no secret and only whether the token equals the test key. Not verifiable without a real key: that DeepSeek accepts the token as `ANTHROPIC_AUTH_TOKEN` (documented), that the real Claude Code CLI honours the `env` of `--settings` and ignores an empty `ANTHROPIC_API_KEY` of the host (we remove it), and the behaviour of tools and images on the real model.

## Terminals on any backend (agent backends, `routes/terminal.js`)

Part of "Agent backends" in `agent-backends.md`. What the terminal routes do now (Codex was removed on 2026-12-04):

- `createTerminal` takes `backend` `deepseek` or `glm` for Claude (`INVALID_BACKEND` for a notebook, a plain terminal or an old `codex` or `opencode` request). The key is read through `agentBackendSettings().resolve(owner, backend)` before any row is made. A resume (`session_id`) may start on any backend: there is no `BACKEND_MISMATCH` any more; the row records the backend asked for.
- `terminalLaunch` puts a Claude terminal's provider into its environment (`applyClaudeEnv`); nothing about the provider is typed, so the typed command is the same at the first start and at every reopen (`reopenCommand`, restart, restore).
- A resume on Official after a provider adds the model of the transcript (`officialModelFlag` in `lib/agent-sessions.js`: `--model <M>`), so the provider's model name is never sent to Anthropic.
- There is no version condition on a pair any more (the Codex one, `pairAvailable`, went with Codex); no engine of this version answers 409 `BACKEND_UNAVAILABLE`.
- The listings (`withAgentSessions`, `listAgentSessions`) name `backend` for Claude sessions: a terminal row decides, else the transcript (the newest model of a Claude answer).
- `withoutInheritedHookEnv` strips both markers (`TA_AGENT_BACKEND`, `TA_CLAUDE_BACKEND`) and every variable a backend terminal sets.
