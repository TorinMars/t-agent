# Agent homes

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The home and the environment of an agent session: Claude's managed config dir (`CLAUDE_CONFIG_DIR`, login, settings, transcripts), what is removed from the inherited environment, reading and resuming sessions (the import of a session from before the change), the settings page, the skills and the listener install, what stays the person's own.

A T-Agent agent session does not use the default login state or the default environment of the computer (the owner's rule, 2026-12-03).
A Claude session runs on a Claude home that T-Agent manages, with an environment T-Agent builds; the person's own `~/.claude` is neither read nor written by a session.
This file states the home, the environment rules, how sessions are read and resumed, and what stays the person's own. Code: `lib/claude-home.js` (the paths and the
environment filter), `routes/terminal.js` (`terminalLaunch`, `sessionHome`), `lib/agent-sessions.js` (transcripts), `services/agent-config.js`,
`services/agent-skills.js`, `services/agent-usage.js`, `services/shared-rules.js`, `services/task-rename.js`, `lib/listener-install.js`.

## The Claude home of a session

A Claude terminal (Official, DeepSeek or GLM) runs with `CLAUDE_CONFIG_DIR` pointing at the managed home:

| Case | `CLAUDE_CONFIG_DIR` |
| --- | --- |
| The service names an absolute `CLAUDE_CONFIG_DIR` | that path (the operator's own choice of an independent home; T-Agent does not override it) |
| Otherwise | `<home>/.config/t-agent/claude`, where `<home>` is the home of the user the shells run as (the terminal user when a root service drops privileges, else the service user's) |

`lib/claude-home.js` `claudeHome({ env, home })` is the only place that computes it. The directory is created (0700) before the shell starts and given to the
terminal user when the service runs as root (`prepareClaudeHome`). It holds everything Claude Code keeps per user: the login (`.claude.json` and the credentials),
`settings.json`, `projects/` (the transcripts), `skills/`, `todos/`, `plugins/` and the rest.

Because the directory starts empty, the first Claude session asks for a login in its terminal; the person logs in once and every T-Agent session on that machine
uses that login. The login is independent of the person's own account in `~/.claude`: signing in or out in a T-Agent session does not touch it.

## The environment of a Claude terminal

`terminalLaunch` starts a Claude terminal from an environment with every inherited `ANTHROPIC_*` and `CLAUDE_*` variable removed (`withoutClaudeEnv`), then sets
`CLAUDE_CONFIG_DIR` as above. So a key, a base URL, a model or an OAuth token that the service itself was started with cannot reach the session by accident; a
backend then adds its own provider variables (`claudeEnv`, "Environment and arguments" in [agent-backends.md](agent-backends.md)), which is unchanged.
The variables of the session itself (`TA_HOOK_URL`, `TA_CLAUDE_SETTINGS`, the T-Attention variables, the peer file access variables) are set as before.


A plain terminal of the person gets no `CLAUDE_CONFIG_DIR` either, so a `claude` typed there stays the person's own.

## Reading and resuming sessions

The transcripts of a Claude session live in `<CLAUDE_CONFIG_DIR>/projects/<project>/<id>.jsonl`. Everything that reads them follows the managed home:
the session list of a task and of the Recent tab (`listSessions`), the existence check before a resume, the model hint of a resume on Official (`officialModelFlag`),
the session hook's subagent count, task rename, and the plan usage's account file (`<CLAUDE_CONFIG_DIR>/.claude.json`).

- **The legacy home is not listed.** `~/.claude/projects` is not scanned any more, so the picker and the Recent tab show only sessions that ran under the managed
  home (for the person: the sessions since the change). Sessions the person ran in their own Claude are not T-Agent's list.
- **A session from before the change is imported on resume.** When a terminal row or a task names a session that is not in the managed home but exists in the
  legacy home (`~/.claude/projects/<project>/<id>.jsonl`), `lib/agent-sessions.js` copies that one file into the managed home (0600, atomic write) and resumes
  from there. The legacy file is left where it is. So an existing session of a task continues to open; only the list does not know about it beforehand.
- **The project folder is named after the real path.** Claude Code resolves its working directory to the real path before it names the project, so a task
  folder written through a symbolic link (`/Users/me/Data` -> `/Volumes/Data`) has its transcripts under the name of the real path. `claudeProjectNames(dir)`
  in `lib/agent-sessions.js` gives the real path's name first, then the name of the path as given (older records, a folder that is gone); `sessionFile` (so
  `agentSessionExists` and `reopenCommand`), `listSessions` and `runningSubagents` look in each. Without it a terminal would be restarted as `claude --session-id <id>`
  and Claude would answer that the session id is already in use.

A session that runs in the background (`claude --bg`) is opened with `claude attach <id>` instead of `--resume`, found by `claude agents --json` on this same home ("Sessions that run in the background" in [terminals.md](terminals.md)).

## What the managed home starts with

A new managed home would be empty: no status line, no model choice and, on a source of the former rules sync, no shared rules file (the owner's report, 2026-12-04: after the change the status line and the default permission mode were gone). So the first Claude session of a home takes over, once, from the person's own home (`~/.claude` of the terminal user), in `lib/claude-home.js` `seedClaudeHome` (called by `terminalLaunch`):

- `shared/CLAUDE.shared.md`, the shared rules file, when the managed home has none (up to 256 KB). The shared rules are written into the managed home only ("The shared rules" below), so the copy is what the first engine carried over from the former rules and skills sync, and every engine gets the shared text in its own managed home.
- These keys of `settings.json`, each only when the managed settings do not have it yet: `statusLine`, `model`, `modelSettings`, `effortLevel`, `switchModelsOnFlag`, `theme`.
- Never: a login or credentials, `hooks` (T-Agent installs its own), `env`, and everything about permissions (`permissions`, `skipDangerousModePermissionPrompt`). The person sets the permission mode in Settings, Claude settings, for T-Agent's sessions.

The marker file `.t-agent-seeded` makes it happen once: a key the person removes later does not come back. A home the operator named with an absolute `CLAUDE_CONFIG_DIR` is not seeded. The copy is a copy: the person's own files are not changed.
The status line `command` is taken as it is, so a script it names must exist for T-Agent's sessions too (it is read from where it is, for example under `~/.claude`).

**Imports of the shared rules.** Claude Code asks "Allow external CLAUDE.md file imports?" once per project folder and keeps the answer in `<CLAUDE_CONFIG_DIR>/.claude.json`, under `projects.<folder>` (`hasClaudeMdExternalIncludesApproved`, `hasClaudeMdExternalIncludesWarningShown`). The managed home starts with no answers, so every new folder (every new task directory, every worktree) asked again for the person's own shared rules file (the owner's report, 2026-12-04). `terminalLaunch` now answers "yes" for the folder of every Claude session before the shell starts (`lib/claude-home.js` `approveExternalIncludes`, for the folder and its real path), in the managed home only (an operator's own absolute `CLAUDE_CONFIG_DIR` is theirs). It writes only when the answer is missing, with an atomic rename, and keeps every other key. It writes nothing when `.claude.json` does not exist yet (the first session after the login asks once) or is not JSON. The trust dialog of the folder is another question and stays the person's. Limit: a running Claude session rewrites the same file, so in a rare race the answer is lost and Claude asks once more.

Peer file access (`services/peer-fs.js`) refuses `<home>/.config/t-agent/claude/.credentials.json` like `~/.claude/.credentials.json`.

**Instruction files of the person.** Claude Code loads `<folder>/.claude/CLAUDE.md` for the working folder and for every folder above it, and before 2.1.347 did so whatever `CLAUDE_CONFIG_DIR` said (from 2.1.347, a set `CLAUDE_CONFIG_DIR` stops the `~/.claude` instructions, `~/.claude/rules` included, from loading). So under the home folder the person's own `~/.claude/CLAUDE.md` could load into a managed session (and `~/.claude/shared/…` through its import), and still can when a session runs an older `claude` of the system. T-Agent keeps the home apart in both directions: (1) `seedClaudeMd` (`lib/claude-home.js`) copies `~/.claude/CLAUDE.md` once into `<managed home>/CLAUDE.md` (up to 256 KB, never overwriting, marker `.t-agent-seeded-claude-md`), rewriting the import line of the shared rules to the managed copy; (2) `legacyInstructionExcludes` gives the session `claudeMdExcludes: [<legacy>/CLAUDE.md]` in the `--settings` JSON (`claudeSettings` in `routes/terminal.js`, merged with the value of the shared setting), so the file is not loaded twice. The person edits the managed copy in Settings, Claude settings and the rules sync, like the other files of the home. A home that equals the legacy one (an explicit `CLAUDE_CONFIG_DIR=~/.claude`) excludes nothing.

**Tests.** `scripts/run-tests.js` removes `CLAUDE_CONFIG_DIR` from the environment of every test file, and the terminal tests that start a fake `claude` do the same: a test run from a T-Agent session must not write its fake transcripts into the real managed home.

## Claude Code of T-Agent

`lib/claude-managed.js` keeps T-Agent's own copy of Claude Code: the npm package `@anthropic-ai/claude-code`, installed at the pinned `PINNED_VERSION` with `npm install --prefix <home>/.config/t-agent/claude-cli/versions/<folder>`. It is not bundled into T-Agent and a computer gets its first copy only when the person presses Install (Settings, Tasks and files, "Claude Code", per device: `GET /api/claude-code`, `POST /api/claude-code/install` answering 202 while it runs in the background, `PUT /api/claude-code { source, auto_update }`; the three are on the allowlist of `routes/device-settings.js`, so a linked device is managed from this page). One install runs at a time; a failure keeps its English message in the status until the next try.

- **Automatic update** (`lib/claude-managed-update.js`). An update of T-Agent restarts the server; 5 seconds after it listens, in the background, the pinned version is installed when all of this holds: this computer already has a copy, its version differs, the choice is `managed`, no operator override applies, and the switch "Keep Claude Code up to date with T-Agent" is on (the default; per device, the file `<claude-cli>/auto-update`, like `source`, so it has no database state key; `tcli settings` id `engines.claude-code-auto-update`). It is the same single install as the button's, so the page shows "Installing…" and a press joins it. After a failure it tries again after 6 hours and then every 24 hours; the page shows the error. Turning the switch on, or choosing T-Agent's copy, looks again at once. Nothing is scheduled under tests. The log has one line when it starts and one when it ends (versions and an error code).
- **Folders.** An install goes into a new `versions/<version>-<id>/` and the file `active` is then renamed over, so the program in use is never written to: a session that runs (a `claude --bg` one survives a restart of T-Agent) keeps its files, and the next session starts the new version. The folder used before stays until the next install; older ones are removed. A copy from before this layout lies in `<claude-cli>` itself and counts as such a folder. Sessions opened before the automatic install ends (those restored right at the restart) still start the old version.

- **Who uses it.** A Claude session of T-Agent (`ownClaude` in `routes/terminal.js`) starts `"${TA_CLAUDE_BIN:-claude}"`, with `TA_CLAUDE_BIN` set to the installed program and `DISABLE_AUTOUPDATER=1` (the version is T-Agent's to move); the plan usage bars and the English coach (`lib/claude-sdk.js`, `services/learn-coach-claude.js`) and the finders of `services/agent-usage.js` and `services/environment-check.js` prefer it too, and they use the managed Claude home, so the account is the one of the sessions. A plain terminal is not touched: a `claude` typed there is the person's own.
- **Choice.** `<claude-cli>/source` holds `managed` (the default) or `system`. With `system`, or with no install, everything stays as it was: the `claude` of the PATH. An operator who sets `CLAUDE_PATH` or an absolute `CLAUDE_CONFIG_DIR` wins over both (`preferredPath` answers null; the page says so).
- **Why not bundled.** The binary is more than 200 MB per platform and changes often; a pinned install gives the same version on every engine without making T-Agent's own download that large.

### One version for the terminals and the SDK

The same sessions run in terminals (the copy above) and through the Claude Agent SDK `@anthropic-ai/claude-agent-sdk` (`lib/claude-sdk.js`, `services/learn-coach-claude.js`). Each SDK release is built for one Claude Code version (`claudeCodeVersion` in its `package.json`), so T-Agent has **one** version for both: `PINNED_VERSION` and the SDK dependency, written exactly in `package.json` (no caret), move together in one release. Neither updates by itself. `test/claude-versions.test.js` enforces it. To upgrade:

1. Pick a pair on the npm registry: `npm view @anthropic-ai/claude-agent-sdk@<v> claudeCodeVersion` must name an existing `@anthropic-ai/claude-code` version.
2. Set the SDK in `package.json` with `npm install --save-exact @anthropic-ai/claude-agent-sdk@<v>` (in a worktree, first replace the linked `node_modules` with a copy of your own) and check the lock keeps every platform package. Set `PINNED_VERSION`.
3. Read both changelogs for the range and check the SDK calls of the two files above against the new `sdk.d.ts`, and the flags, hooks and settings that the terminals rely on (`routes/terminal.js`).
4. After merging, run `npm install` in the checkout that was merged into. After the release, a computer that has T-Agent's own copy installs the new version by itself (above); with the switch off, the person presses Update in Settings, "Claude Code".

## What stays the person's own

- `~/.claude` and `~/.claude.json` are not modified by T-Agent after this change: not by a session, not by the settings page, not by the skills install, not by the
  shared rules, not by the T-Attention listener install. A person's own Claude keeps whatever it had.
- **Settings → Claude settings** edits `<CLAUDE_CONFIG_DIR>/settings.json`, the settings of T-Agent's sessions, not the person's file. The page and its labels do not
  change; this paragraph is where the difference is written down.
- **Agent skills** (the `tcli`, `browser` and T-Attention skills) are installed into `<CLAUDE_CONFIG_DIR>/skills`, so sessions see them and the person's own Claude
  keeps only what it had. The automatic update follows the same home, and so do the install and the removal of "Skills on every device" ([agent-skills-everywhere.md](agent-skills-everywhere.md)).
- **The shared rules** ([shared-rules.md](shared-rules.md)) are written into the managed home: `shared/CLAUDE.shared.md` and the import line of its `CLAUDE.md`.
- **The T-Attention listener install** of T-Agent (`t-attention login`, the Settings button) writes the listener hooks into
  `<CLAUDE_CONFIG_DIR>/settings.json`, so sessions report to T-Attention. The plugin overview's "tool hooks" check looks at the same file.

## Limits

- The person logs in once per machine in a T-Agent session; until then a Claude session shows Claude Code's login prompt and cannot answer.
- Sessions from before the change are not listed; they resume only when a terminal row or a task names them (the import above).
- The managed home is one per terminal user, shared by every T-Agent session and every owner of this install; T-Agent is a single person's system.
- An explicit `CLAUDE_CONFIG_DIR` in the service environment is used as it is; T-Agent does not check that it is independent of the person's default home.
