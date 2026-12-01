# Claude backends

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A Claude terminal (agent `claude`) can run on another backend: it still starts the Claude Code CLI, but the CLI is pointed at DeepSeek's Anthropic-compatible API
through environment variables of that terminal's PTY. This file is the SERVER side (2026-12-01). The page needs three controls that wait for a confirmed mockup:
the create-session choice, the badge, and the settings card (see "What the page needs").

## What DeepSeek documents (read 2026-12-01)

- Base URL `https://api.deepseek.com/anthropic` and the model name rules: https://api-docs.deepseek.com/guides/anthropic_api.
- The variables for Claude Code and the model ids: https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/ : `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_AUTH_TOKEN` (the key), `ANTHROPIC_MODEL=deepseek-flash[1m]`, `ANTHROPIC_DEFAULT_OPUS_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL=deepseek-flash[1m]`,
  `ANTHROPIC_DEFAULT_HAIKU_MODEL=deepseek-flash`, `CLAUDE_CODE_SUBAGENT_MODEL=deepseek-flash`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432` (and an effort level, which
  T-Agent leaves to the person). Ids today: `deepseek-flash` and `deepseek-v4-pro`; a name that starts with `claude-opus` is mapped to `deepseek-v4-pro`, other
  `claude*` names to `deepseek-flash`, a name that does not start with `claude` is a 400.
- Not on those pages: `ANTHROPIC_SMALL_FAST_MODEL` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. T-Agent sets both anyway (the first is the older name of the small-model variable
  and is harmless; the second keeps the CLI from sending telemetry and update checks, which a third-party endpoint cannot use).
- Limits of the compatibility layer: images are supported with `deepseek-flash` (user messages and tool results) but replaced by the text "[Unsupported Image]" with
  `deepseek-v4-pro`; client tools work, MCP tool blocks (`mcp_tool_use`, `mcp_tool_result`), `search_result`, `redacted_thinking`, `container_upload` and code-execution results are not supported;
  `top_k`, `cache_control` and `citations` are ignored; `thinking` `budget_tokens` is ignored; web search goes through the DeepSeek API. A person who picks `deepseek-v4-pro` as the main model gives up images.

All of these are constants in `lib/claude-backends.js` (`BACKENDS.deepseek`: base URL, main model `deepseek-flash[1m]`, small model `deepseek-flash`, the compact window). A change of a model id or URL is one line there.
The person can override the two models in the settings (stored, validated by `MODEL_NAME`).

## The terminal

- `task_terminals.backend` (TEXT, NULL = Anthropic as before). An additive column of the same loop as `agent` and `agent_session_id` in `db/index.js`; no schema version. Only a row with `agent = 'claude'` can have one.
- `POST …/terminals { agent: 'claude', backend: 'deepseek', … }` (`createTerminal` in `routes/terminal.js`, `lib/claude-backends.js` `cleanBackend`). `backend` absent, null or "" is the default. An unknown value, or any value for another agent, is 400 `INVALID_BACKEND`.
  Without a usable key it is 409 `DEEPSEEK_KEY_MISSING` (plus `message`: where to set it) and no row is made. The answer carries `backend` when set; `GET …/terminals` lists it as `backend` (the page's badge).
- The row keeps the backend, so everything that starts the shell again reads it from the row: a closed terminal that is opened again, the restart restore (`lib/terminal-restore.js` and `restoreCheck` are unchanged: the key is not in the live list, `getOrCreateSession` reads the saved settings again at every start), `reopenCommand`, scheduled prompts (they type into the live terminal) and the Recent list.
  If the key is gone at that time the start fails with the same 409 text on the WebSocket ("Terminal failed to start") and, for the restore, one log line "restore of … skipped: the shell could not start: No DeepSeek API key is saved. …".
- A session continues on the backend it started on. `createTerminal` with a `session_id` that some terminal of this server ran on another backend (or on none) is 409 `BACKEND_MISMATCH`; a session no terminal knows (run by hand) can start on either. `GET …/agent-sessions?agent=claude` adds `backend` to a session that ran on one, so the page can send the same `backend` with the resume.
- The command typed is unchanged (`claude --session-id <id>` / `claude --resume <id>`, `--name`, `--settings "$TA_CLAUDE_SETTINGS"`, peer flags). The provider is in the PTY environment of that terminal's shell (`terminalLaunch(…, { backend })`):
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the key), `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `…_SONNET_MODEL`, `…_HAIKU_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW`,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and the marker `TA_CLAUDE_BACKEND`. The host's conflicting variables are removed from that environment only (`CONFLICTING_ENV`: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_USE_BEDROCK` / `VERTEX` / `FOUNDRY`, custom headers, base URLs, …).
  The same variables that are no secret are repeated in the `env` of `TA_CLAUDE_SETTINGS` (never the key), because Claude applies the `env` of the person's own settings files after the process environment and `--settings` outranks them. A person's own `ANTHROPIC_AUTH_TOKEN` in a Claude settings file is the one thing this cannot override.
  The hooks of `TA_CLAUDE_SETTINGS` (session hook, activity hooks), the peer MCP flags and the T-Attention listener are untouched.
- Other terminals never see it: the environment is built per shell. A server that was itself started inside a backend terminal sees the marker and drops everything the backend set (`withoutBackendEnv`, called from `withoutInheritedHookEnv`), so a provider or key is not inherited by other terminals or by a notebook kernel.

## The key and the settings

- Which key: the one saved for the backend in the settings (`own`) when there is one, otherwise the DeepSeek key saved for the Chinese-to-English input (`translator`, `services/translator.js` `providerConfig(owner, 'deepseek')`; read, never copied). (Difference from the brief, which asked for the translator key first: a key the person typed into this card is not ignored because the translator has one. Swap the two lines in `source()` of `services/claude-backends.js` to change it.)
- `system_state` `claude-backends:<owner>`, encrypted with the session secret (`lib/token-crypto.js`, like `translator:<owner>`): `{ deepseek: { apiKey, model, smallModel } }`. Shared setting: the group `claude-backends` of the settings sync (`services/settings-sync.js`, `secret: true`, the value travels encrypted), so every linked engine has the same key and models; `importFromSync` refuses a malformed value. This is why there is no `/v1` settings route and nothing for it in the device-settings allowlist (which holds no secret routes).
- `GET /api/claude-backends/settings` → `{ deepseek: { keySet, keySource: 'own' | 'translator' | null, model, small_model, default_model, default_small_model } }` (`model` and `small_model` are what a terminal will use). `PUT` takes `{ backend?: 'deepseek', api_key?, model?, small_model?, clear? }`: an empty or missing key keeps the saved one, `clear: true` removes the saved key (the models stay), an empty model is the default again; 400 with the English message on a key with spaces or line breaks, longer than 512 characters, or a bad model name. The key is never in an answer, a log line (the code never logs it), a task row, a terminal row, the live list, a command line, `ps`, a hook payload or a T-Attention field. It exists in memory while the shell starts and in that one PTY's environment (like the terminal's own hook token), and in the encrypted row.
- Capability `terminal:claude-backend` in `/v1/info` (`routes/engine-v1.js`): the Engine takes `backend` on the create, lists it and names it in `agent-sessions`. The Client's remote proxy (`routes/remote-servers.js`) refuses a create with a `backend` for an Engine without it with 501 `CLAUDE_BACKEND_UNSUPPORTED` before anything is sent, so an older engine never quietly starts Anthropic's Claude. The proxy forwards `backend` to an Engine that has it.
- Errors (codes, with Chinese in `public/js/i18n-zh-server.js`): `INVALID_BACKEND` 400, `DEEPSEEK_KEY_MISSING` 409 (with `message`), `BACKEND_MISMATCH` 409, `CLAUDE_BACKEND_UNSUPPORTED` 501.

## What the page needs (not built; needs a mockup first)

1. Create a session: in the new-Claude-session choice, a way to pick the backend (Anthropic or DeepSeek), shown only when the engine has `terminal:claude-backend`, disabled with the reason when `keySet` is false (link to the settings card). Send `backend: 'deepseek'`; show the 409 `DEEPSEEK_KEY_MISSING` text; resume from the Recent list or the session menu sends the `backend` of the listed session (`agent-sessions` entry) and shows `BACKEND_MISMATCH` if refused.
2. A badge on a terminal whose listing row has `backend` (for example "DeepSeek"), in the terminal list, the columns header and the Recent list.
3. A settings card (Settings, shared part, "Claude backends"): the DeepSeek key (password field, "saved" status, "using the Chinese-to-English key" when `keySource` is `translator`, a clear action), the two model fields with their defaults as placeholders, and a note on the model limits above (images do not work with `deepseek-v4-pro`).

## Tests

`test/claude-backends.test.js` (environment building, the marker, validation, the key store and the translator fallback, the settings routes, the sync value), `test/terminal-claude-backend.test.js` (real shells and a fake `claude`: validation and 409, the environment of the backend terminal and only of it, the key absent from commands, `ps`, rows, listings, state and logs, the settings JSON, resume mismatch, restore), `test/claude-backends-engine.test.js` (the capability, the codes, the listings, the proxy refusal), and the registry cases of `test/settings-sync.test.js`. The fake `claude` prints the variable names and values that are no secret and only whether the token equals the test key. Not verifiable without a real key: that DeepSeek accepts the token as `ANTHROPIC_AUTH_TOKEN` (documented), that the real Claude Code CLI honours the `env` of `--settings` and ignores an empty `ANTHROPIC_API_KEY` of the host (we remove it), and the behaviour of tools and images on the real model.
