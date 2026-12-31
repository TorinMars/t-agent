# Plan usage bars (server)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Plan usage bars, server side: Claude plan windows (5 hours, 7 days) read through the Claude Agent SDK helper `lib/claude-sdk.js`, states, account hashes, the schedule and turn-end reads, `GET/POST …/agent-usage` on `/api`, `/v1` and the forward, `agent-usage:read`.

The page header shows the Claude plan windows (5 hours, 7 days) of the engine of the shown session. This file is the server side: the readings, the API, the forward to linked engines. The page side is in [plan-usage-page.md](plan-usage-page.md).

Plan usage is read by each engine from the Claude login on that machine (the user its terminals run as): every minute while a session of that agent runs, otherwise every 10 minutes at most, after each Claude turn (at most once a minute), and when asked. Every client shows that engine's last reading. Two engines show different numbers only when their agents are logged in to different accounts.

## Readings

- **One reading per agent.** `services/agent-usage.js` makes the readings with its limits reader (`createLimitsReader`, `getLimitsReader`): `refreshLimits(agent, { force, maxAgeMs })` and the adapters' `loadLimits()` (`lib/claude-sdk.js`: the SDK usage call). `refreshLimits` never runs two readings of one agent at once (a second caller gets the promise of the first), so the bars and the turn-end read all fill the same entry, `agentLimits` (agent -> `{ limits, at, state }`). The bars read it with `limitsReading(agent)` (`{ supported, reading, last }`).
- **States.** `state` of an entry is `'ok'` after a reading that worked and `'signed_out'` / `'error'` after one that failed (the bars show no windows then). A failure is `signed_out` when the agent's message says it is not logged in (`signedOutError` in `services/agent-usage.js`: "not logged in", "run /login", "authentication required", "unauthorized", "invalid API key", 401), and also when the login file has no account (below). An agent with no reading yet is `not_read`. A reading that worked but has no 5-hour or 7-day window is answered as `no_plan` (an API key, or Claude signed out: its usage call then answers without limits); the page leaves it out of the bars and says so in the details.
- **States and reasons.** A failed reading also says why, in `reason` of the entry (an optional field: an older page ignores it, an older engine does not send it): `network` (the engine could not reach Anthropic: a connection error, a time-out, DNS, an HTTP 403 from a blocked route, a 5xx, an answer that is not the expected JSON, or a plan account whose usage answer has no plan limits), `signed_out`, or `failed` (anything else). `loadLimits` (`lib/claude-sdk.js`) throws an Error with `code` `USAGE_NETWORK`, `USAGE_SIGNED_OUT` or `USAGE_FAILED` (`classifyUsageError`: the SDK's usage call throws a plain Error whose message is the text of the `claude` program; its `code` is used when it is a network error code); the reader maps it (`failureReason` in `services/agent-usage.js`; an error without a code is `signed_out` when its message says so, else `failed`). The message may keep a short cleaned piece of the cause for the log (no URL, no long token-like string) and is never answered. `network` and `failed` are state `error` and use the failure waits of "When a reading is made"; `signed_out` is state `signed_out`. When a reading fails but an earlier one worked, the entry keeps its windows (state `error` only; a signed-out agent has none) and `read_at` is the time of that last good reading, so the page draws the old bars and says the last reading failed; the reader keeps the failed attempt's own time (`at`) for the schedule. A manual refresh forces a new attempt at once (at most once per 10 s per agent).
- **Why "no plan limits" is only for API-key accounts.** The SDK's usage call answers `rate_limits_available: false` for an API key, a third-party provider (Bedrock, Vertex) and a signed-out login: no plan windows exist there. A plan account (Pro, Max, Team) that answers without limits while its stored login says it has a plan (`subscription_type`) could not fetch them, which is a network failure, not an account without limits. So `no_plan` ("reports no plan limits") is the answer only for an account that really has none; every failure is `error` or `signed_out` with its reason.
- **Not installed.** An agent whose CLI is not found is left out of the answer and never read. Claude: `CLAUDE_PATH`, `PATH`, `~/.claude/local` and the other folders of `lib/find-program.js`, then the login shell. The answer is kept for 10 minutes (an old one is answered while a new one is looked for).
- **Account hash.** `account` is the first 12 hex characters of the SHA-256 of the account id, so two engines can tell "same account" without seeing it: Claude's `oauthAccount.accountUuid` (else `organizationUuid`) in `.claude.json`. The file is that of the user the terminals run as: a service running as root that drops its shells to `TERMINAL_USER` reads that user's home. Claude's file is `<CLAUDE_CONFIG_DIR>/.claude.json` in the managed Claude home of the sessions (an absolute `CLAUDE_CONFIG_DIR`, else `<home>/.config/t-agent/claude`; "The Claude home of a session" in [agent-homes.md](agent-homes.md)), never the person's own `~/.claude.json`. Only the id is taken; the hash is kept while the file's size and time stay the same. No email, raw id or token is kept, logged or answered; an unreadable file gives `null`.
- Readings live in memory only; no `system_state` key is used.

## When a reading is made

- **GET** answers the last reading at once. An installed agent whose reading is older than 5 minutes (or missing) is read in the background; the page sees it on its next GET.
- **POST refresh** forces a reading of each installed agent, at most once per 10 s per agent (a second refresh within that waits for a reading still under way, else answers the last one), and answers after the readings or after 20 s with what is known then.
- **Scheduled readings** (`start()` in `server.js`): a tick at start and every minute. For each installed agent whose reading is not under way:
  - a working reading is read again before it is 10 minutes old (a hard maximum age), or every minute (when it is at least 50 s old) while a session of that agent runs: a terminal whose activity is `running` (`runningAgents()` in `routes/terminal.js`);
  - after a failed reading: again after 1 minute, then 5 minutes, then every 10 minutes (failures in a row, counted from the readings the tick sees, whoever made them);
  - a signed-out agent every 60 minutes.
  These waits win over the one-minute pace. A reading from any source counts, so a tick right after a GET reading skips the agent.
- **Readings after a turn**: when a Claude terminal goes from `running` to `done` or `idle` (`lib/agent-turn-end.js`, wired in the activity tracker's callback of `routes/terminal.js`; the agent is the terminal row's, else `claude` in the foreground), `turnEnded(agent)` reads that agent, at most once a minute per agent and not when its reading is younger than a minute. The chat's own turn-end read (`POLL_LIMITS`) stays as it is.
- **Switch**: the schedule and the turn-end reads are off with `AGENT_USAGE_SCHEDULE=off` (or `0`, `false`, `no`), with `NODE_ENV=test` and in CI (`scheduleEnabled`), so no other test starts an agent; GET and refresh still read. The timer is unreferenced and stopped by the exit handler (`stopShared`).

## API

`GET {base}/agent-usage` and `POST {base}/agent-usage/refresh` (`routes/agent-usage.js`, `Cache-Control: no-store`), where base is:

- `/api`: this machine, with the page's login.
- `/v1`: an engine, with any token that can read tasks (`tasks:read`). `/v1/info` lists the capability `agent-usage:read`.
- `/api/remote-servers/:id`: forwarded by `routes/remote-servers.js` to that engine's `/v1/agent-usage` (and `/refresh`), only when its `/v1/info` lists `agent-usage:read`; an older engine answers 501 `AGENT_USAGE_UNSUPPORTED` and is sent nothing. The answer passes through `cleanAnswer`, which keeps only the fields below.

```
{ engine: { instance_id, name }, agents: [Usage] }   // an agent that is not installed is left out; an `agents` entry of an older engine that names another agent is dropped
Usage = { agent: 'claude', state: 'ok' | 'not_read' | 'signed_out' | 'no_plan' | 'error',
  account: '<12 hex chars>' | null, read_at: <ms of the reading> | null,
  windows: [{ id: '5h' | '7d', label: '5h' | '7d', usedPercent: 0..100, resetsAt: <ms> | null }] }   // [] unless state is ok
```

A failure of the service itself answers 500 `AGENT_USAGE_FAILED`.

## Limits

- The readings run as the service user (the chat adapters do), while the account hash comes from the terminal user's files. On a root service that drops its shells, the two can name different logins; the hash is then the terminal user's.
- Claude's usage call is marked experimental in the SDK; an account without plan limits (an API key) reads as `ok` with no windows.
- Only the 5-hour and 7-day windows are answered; another window an agent reports is left out.

Tests: `test/agent-usage.test.js` (fake adapters, a temporary home for the login files, fake timers for the schedule).
