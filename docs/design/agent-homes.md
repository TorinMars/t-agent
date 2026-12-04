# Agent homes

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A T-Agent agent session does not use the default login state or the default environment of the computer (the owner's rule, 2026-12-03).
A Claude session runs on a Claude home that T-Agent manages, with an environment T-Agent builds; the person's own `~/.claude` is neither read nor written by a session.
This file states the home, the environment rules, how sessions are read and resumed, and what stays the person's own. Code: `lib/claude-home.js` (the paths and the
environment filter), `routes/terminal.js` (`terminalLaunch`, `sessionHome`), `lib/agent-sessions.js` (transcripts), `services/agent-config.js`,
`services/agent-skills.js`, `services/agent-usage.js`, `services/rule-sync.js`, `services/task-rename.js`, `lib/listener-install.js`.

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
A variable a person deliberately shares through the rules sync's shared Claude settings still applies: that is a saved setting, not the inherited environment.

OpenCode terminals are unchanged (their own homes and environments, as described in [terminals.md](terminals.md) and
[opencode-terminals.md](opencode-terminals.md)); a plain terminal of the person gets no `CLAUDE_CONFIG_DIR` either, so a `claude` typed there stays the person's own.

## Reading and resuming sessions

The transcripts of a Claude session live in `<CLAUDE_CONFIG_DIR>/projects/<project>/<id>.jsonl`. Everything that reads them follows the managed home:
the session list of a task and of the Recent tab (`listSessions`), the existence check before a resume, the model hint of a resume on Official (`officialModelFlag`),
the session hook's subagent count, task rename, and the plan usage's account file (`<CLAUDE_CONFIG_DIR>/.claude.json`).

- **The legacy home is not listed.** `~/.claude/projects` is not scanned any more, so the picker and the Recent tab show only sessions that ran under the managed
  home (for the person: the sessions since the change). Sessions the person ran in their own Claude are not T-Agent's list.
- **A session from before the change is imported on resume.** When a terminal row or a task names a session that is not in the managed home but exists in the
  legacy home (`~/.claude/projects/<project>/<id>.jsonl`), `lib/agent-sessions.js` copies that one file into the managed home (0600, atomic write) and resumes
  from there. The legacy file is left where it is. So an existing session of a task continues to open; only the list does not know about it beforehand.

## What the managed home starts with

A new managed home would be empty: no status line, no model choice and, on a source of the rules sync, no shared rules file (the owner's report, 2026-12-04: after the change the status line and the default permission mode were gone). So the first Claude session of a home takes over, once, from the person's own home (`~/.claude` of the terminal user), in `lib/claude-home.js` `seedClaudeHome` (called by `terminalLaunch`):

- `shared/CLAUDE.shared.md`, the shared rules file, when the managed home has none (up to 256 KB). The rules sync reads and writes the managed home only ("The rules and skills sync" below), so the source of the sync is this copy, and a receiver gets its rules into its own managed home.
- These keys of `settings.json`, each only when the managed settings do not have it yet: `statusLine`, `model`, `modelSettings`, `effortLevel`, `switchModelsOnFlag`, `theme`.
- Never: a login or credentials, `hooks` (T-Agent installs its own), `env`, and everything about permissions (`permissions`, `skipDangerousModePermissionPrompt`). The person sets the permission mode in Settings, Claude settings, for T-Agent's sessions.

The marker file `.t-agent-seeded` makes it happen once: a key the person removes later does not come back. A home the operator named with an absolute `CLAUDE_CONFIG_DIR` is not seeded. The copy is a copy: the person's own files are not changed.
The status line `command` is taken as it is, so a script it names must exist for T-Agent's sessions too (it is read from where it is, for example under `~/.claude`).

**Imports of the shared rules.** Claude Code asks "Allow external CLAUDE.md file imports?" once per project folder and keeps the answer in `<CLAUDE_CONFIG_DIR>/.claude.json`, under `projects.<folder>` (`hasClaudeMdExternalIncludesApproved`, `hasClaudeMdExternalIncludesWarningShown`). The managed home starts with no answers, so every new folder (every new task directory, every worktree) asked again for the person's own shared rules file (the owner's report, 2026-12-04). `terminalLaunch` now answers "yes" for the folder of every Claude session before the shell starts (`lib/claude-home.js` `approveExternalIncludes`, for the folder and its real path), in the managed home only (an operator's own absolute `CLAUDE_CONFIG_DIR` is theirs). It writes only when the answer is missing, with an atomic rename, and keeps every other key. It writes nothing when `.claude.json` does not exist yet (the first session after the login asks once) or is not JSON. The trust dialog of the folder is another question and stays the person's. Limit: a running Claude session rewrites the same file, so in a rare race the answer is lost and Claude asks once more.

Peer file access (`services/peer-fs.js`) refuses `<home>/.config/t-agent/claude/.credentials.json` like `~/.claude/.credentials.json`.

## What stays the person's own

- `~/.claude` and `~/.claude.json` are not modified by T-Agent after this change: not by a session, not by the settings page, not by the skills install, not by the
  rules sync, not by the T-Attention listener install. A person's own Claude keeps whatever it had.
- **Settings → Claude settings** edits `<CLAUDE_CONFIG_DIR>/settings.json`, the settings of T-Agent's sessions, not the person's file. The page and its labels do not
  change; this paragraph is where the difference is written down.
- **Agent skills** (the `tcli`, `browser` and T-Attention skills) are installed into `<CLAUDE_CONFIG_DIR>/skills`, so sessions see them and the person's own Claude
  keeps only what it had. The automatic update follows the same home.
- **The rules and skills sync** writes the shared rules, shared Claude settings and shared skills into the managed home.
- **The T-Attention listener install** of T-Agent (`t-attention login`, the Settings button) writes the listener hooks into
  `<CLAUDE_CONFIG_DIR>/settings.json`, so sessions report to T-Attention. The plugin overview's "tool hooks" check looks at the same file.

## Limits

- The person logs in once per machine in a T-Agent session; until then a Claude session shows Claude Code's login prompt and cannot answer.
- Sessions from before the change are not listed; they resume only when a terminal row or a task names them (the import above).
- The managed home is one per terminal user, shared by every T-Agent session and every owner of this install; T-Agent is a single person's system.
- An explicit `CLAUDE_CONFIG_DIR` in the service environment is used as it is; T-Agent does not check that it is independent of the person's default home.
