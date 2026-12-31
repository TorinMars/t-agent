# Agent reports

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Agent reports (`tcli report`): agents report problems with T-Agent itself and missing features from any engine; storage and sync per report, fields, limits, repeats, secrets, commands, the relay, known limitations (no page yet).

Agents that work in a T-Agent terminal, on any linked engine, tell the people who build T-Agent when T-Agent itself fails them or lacks something: `tcli report bug` for a problem, `tcli report request` for a missing feature. The development session lists the reports, reads them and records what was done (`list`, `show`, `update`). Code: `services/agent-reports.js` (storage, rules, sync adapters), `routes/tcli-report.js` (the relay), `scripts/tcli-report.js` (the CLI and its help), `rules/skills/tcli/SKILL.md` (the rule for agents: report once, then tell the user in one line). Tests: `test/agent-reports.test.js`, `test/agent-reports-sync.test.js`, `test/tcli-report-cli.test.js`.

The point of the feature is one place where problems of T-Agent collect, whichever engine, terminal or agent met them. "One experience on every device and engine" (`AGENTS.md`) applies: `tcli report list` on any engine shows every report, each with the engine it came from.

## Storage

- `system_state` rows, one per report, key `agent_report_v1:<id>` (a JSON entry), no schema bump. A removed or pruned report leaves a tombstone in the single row `agent_reports_tombstones_v1` (`{ id: { updated_at, updated_by } }`); a tombstone is dropped after 180 days. Both keys are declared in `lib/server-state-keys.js` (scope shared) and listed in [server-state-keys.md](server-state-keys.md).
- The id is `r-` and 8 hex characters from random bytes (`r-1a2b3c4d`), unique across engines (a collision on one engine is drawn again). It is what the CLI prints and takes.
- Each entry carries its own sync clock: `updated_at` (ms), `updated_by` (the instance id of the engine that wrote it) and `version`. `updated_at` never goes backwards for an id (an edit in the same millisecond still wins over the stored one).

## Sync

- Settings sync group `agent-reports` (`services/settings-sync.js`, scope `shared`, **not core**: the data is written by the machines and merged per entry, see "Main engine" in [settings-sync.md](settings-sync.md)). The whole set (every report and the tombstones) travels as one value; `importFromSync` merges per id: the later `updated_at` wins and a tie goes to the greater `updated_by`, over the four versions local report, local tombstone, incoming report and incoming tombstone. A removal beats an older edit and an edit made after the removal wins. A `null` from a peer that never had the feature is a no-op, never a wipe. A report from a peer that is not valid for this version, over 64 KB or holds a secret is dropped, not stored.
- Merge, then send back. A set that was merged is a new version of its own: when this store holds a report or a removal that the peer's value lacks or has older (`aheadOfSync`, the registry's `ahead` hook), `applyRemote` stamps the merge as a local change, so it goes back to the peer and on to the others in the next round instead of waiting for the next local change (the site library has that lag, "Site library"). The check looks only at what this store holds beyond the incoming value, so a peer that refuses an entry (for example from a newer version) does not start a loop. A test proves the engines settle (`test/agent-reports-sync.test.js`).
- Concurrent changes lose nothing but the older whole entry: two engines that update the same report at the same moment keep the later one (the count of a repeat made on the losing engine is lost; the report itself stays). Two engines that report the same bug before they have synced make two reports; the development session closes one with `--duplicate-of`.
- Size: the set travels in one sealed value (the envelope takes 4 MiB), so all reports together are capped at 2 MiB (see Limits).

## Fields

Set by the reporter (everything else in the request is ignored):

| Field | Meaning |
| --- | --- |
| `kind` | `bug` or `request` |
| `title` | one line, at most 200 characters (line breaks become spaces) |
| `body` | what happened, or what is wanted (required) |
| `expected`, `steps` | what was expected, how to make it happen (optional) |
| `area` | a short free place, at most 80 characters: `tcli oss`, `page`, `android`, `attention` ... |
| `severity` | `low`, `normal` (default) or `high` |
| `command`, `exit_code`, `error` | the exact command that failed, its exit code and its exact error text |

Set by the server from the verified terminal token and this engine, never from the client:

| Field | Meaning |
| --- | --- |
| `id`, `created_at` | the id and the time (ISO) |
| `engine` | `{ id, name }`: the instance id and the name of the engine the report was made on |
| `t_agent_version`, `platform` | `VERSION.json` `app_version` and `process.platform` of that engine |
| `task_id`, `terminal_id`, `agent` | where it was reported from, and the agent of that terminal (`task_terminals.agent`: `claude`, `codex` ... or null) |
| `count`, `occurrences` | how many times it was reported; the last 20 as `{ engine, task_id, terminal_id, at }` |
| `status`, `fixed_in`, `duplicate_of`, `resolution_note` | the lifecycle (below) |
| `history` | the status changes, the newest 50: `{ by: { engine, task_id, terminal_id }, at, from, to, note? }` |
| `updated_at`, `updated_by`, `version` | the sync clock |

Lifecycle: `status` is `open` (new), `accepted`, `fixed`, `wontfix` or `duplicate`; the last three are **closed**. `update` takes `--status`, `--fixed-in X.Y.Z` (alone it means fixed; a leading `v` is dropped), `--duplicate-of <id>` (alone it means duplicate; the id must exist and not be the report itself) and `--note` (kept as `resolution_note`, and in the history). `fixed_in` goes when the status leaves fixed, `duplicate_of` when it leaves duplicate. Any terminal may change any report; a change that is refused (a secret in the note, a bad version) leaves the report as it was.

## Limits

Constants in `LIMITS` of `services/agent-reports.js`:

- title at most 200 characters, area at most 80; each text field (`body`, `expected`, `steps`, `command`, `error`, a note) at most 16 KB (bytes); the whole entry at most 64 KB (`REPORT_TOO_LARGE`). When the history makes an entry too big, its oldest steps go first.
- At most 1000 reports and 2 MiB together. Over either, the oldest closed reports go first (by the time they were last changed), then the oldest others (by creation). Closed reports not changed for 180 days are pruned. Pruning leaves tombstones, so it reaches every engine; it runs after a report is made, when a set is imported and when the set is exported for sync.
- At most 30 new reports per reporting terminal (engine, task and terminal) in 24 hours: `REPORT_TOO_MANY` (429, exit 1). A repeat (below) is not a new report and is not counted.

## Repeats

A new report whose kind, area and title match a report that is **not closed** (`open` or `accepted`) is not stored again: the existing report's `count` goes up, an occurrence is added (the last 20 are kept) and the answer is the existing id with `deduplicated: true`. "Match" ignores case, punctuation and spacing (Unicode letters and digits only), so `OSS put fails, on a SPACE!` repeats `oss put fails on a space`. A closed report is not counted again: the same problem reported after it was fixed is a new report. The words of the repeat are not kept; the first report's text stays.

## Secrets

Every text field goes through the canonical redaction (`scanText` of `lib/browser-redact.js`: a JWT, a bearer token and a schedule grant token inside a text become `<redacted:N>`). A value that still looks like a secret (a provider key prefix, or a run of 32 or more letters and digits: `lib/browser-site-secret.js`) is refused with `REPORT_HAS_SECRET` (400, exit 1) naming the field and nothing is stored; the secret is never echoed. A report from a peer goes through the same check. The CLI help tells agents never to put secrets in a report and to remove the value and report again.

## Commands

`tcli report help` has them all with examples and exit codes (the text is `HELP` in `scripts/tcli-report.js`, tested in `test/agent-skills.test.js` and `test/tcli-report-cli.test.js`). `--json` is on every command.

- `tcli report bug "<title>" --body "..." [--expected T] [--steps T] [--area A] [--severity S] [--command C --exit-code N --error T]`, `tcli report request "<title>" --body "..." [--area A]`. The title may be several words. `--body-file F` (and `--expected-file`, `--steps-file`, `--error-file`) read a file; `-` (as the file, or `--body -`) reads stdin, for one field only. Prints `Reported r-... (bug, open).` or, for a repeat, `Deduplicated: already reported as r-... (bug, open); counted again, seen N times`; both exit 0.
- `tcli report list [--status open|accepted|fixed|wontfix|duplicate|all] [--kind bug|request] [--area X] [--since 7d|ISO] [--mine] [--limit N]`: default open and accepted, newest first, at most 100 (`N more` says when there are more). One line each: id, kind, status, count (`x3`), area, title, engine, age. `--area` is a part of the area, any case; `--since` (`12h`, `7d`, `2w` or a date) looks at the creation time; `--mine` keeps what this terminal made or repeated.
- `tcli report show <id>`: everything, with where it happened (occurrences), the resolution and the history.
- `tcli report update <id> [--status S] [--fixed-in X.Y.Z] [--note "..."] [--duplicate-of <id>]`, `tcli report rm <id> --yes` (a tombstone; without `--yes` exit 1).
- Exit codes: 0 done (a repeat too); 1 wrong usage or refused (a secret, too large, too many today, a bad value); 2 not in a T-Agent terminal, or a scheduled script; 3 no such report; 4 the server or the network.

## Relay

`/api/tcli/report/*` (`createReportRelayRouter`, mounted in `server.js` with the other tcli relays, before the body parsers, the session and the gates; the terminal credential and this machine only, a request without the `X-T-Agent-*` headers goes on): `POST create`, `GET list`, `GET show?id=`, `POST update`, `POST rm` `{ id, confirm: true }`. Body at most 256 KB. The task and the terminal come from the verified token, never from the body, and only the reporter's fields of a create body reach the service. A scheduled script (a schedule grant) is refused with `TCLI_GRANT_SCOPE`: it is not a terminal that reports; the grant scopes stay `browser`, `oss`, `notify` and `mindmap`. Errors are `{ error, message }`: `INVALID_REPORT`, `REPORT_TOO_LARGE`, `REPORT_HAS_SECRET`, `REPORT_TOO_MANY`, `REPORT_NOT_FOUND`, `CONFIRM_REQUIRED`, `UNKNOWN_ROUTE`. There is no capability name: the relay is this machine's own, and the sync uses the existing `settings:sync`.

## Known limitations and next steps

- **No page UI in this release.** The reports are read with `tcli report` only. A page for them (a list in Settings or a destination of its own, with the statuses as buttons) is the next step.
- A report is only as good as the agent that makes it; nothing checks that it is true. A scheduled script cannot report.
- The count of a repeat and an update made at the same moment on two engines: the later whole entry wins (above).
- The secret check is a net: a secret in an ordinary word (a short password) is not found, and a 40-character commit hash with digits and letters is refused as if it were a token, as in the site library.
- A report from an engine that is offline reaches the others when its link is back.
