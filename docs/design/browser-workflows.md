# Browser workflows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A browser workflow is a web recording turned into steps a session runs again. Each package of the build writes its own section below.

## The workflow document

## Making one from a recording

## Storage and sync

## Routes

## Finding an element and running

## The command

`tcli browser workflow <command>` is the sub-group `workflow` of `scripts/tcli-browser.js` (`SUBGROUPS`), written in `scripts/tcli-browser-workflows.js` (`createWorkflowCommands(h, tools, { runWorkflow, schema })`; a test hands in a fake runner and schema). Every command except `schema` asks the relay of `routes/browser-workflows.js` under `/api/tcli/browser/workflows`; `schema` is read from this install's `lib/browser-workflow-schema.js` and needs no T-Agent terminal.

| Command | Does |
| --- | --- |
| `list [--site S]` | one line per workflow: id, site, steps, inputs, name, `(last run: done, 12-02 09:02 on T01)` or `(not run yet)` |
| `show <id>` | name and id, site, start address and version, the numbered steps in words (with the marks `submits the form` and `then the page is ...`), the inputs with their defaults, the last 3 runs; `--json` prints the stored document only, so it can be edited and saved |
| `make <recording id> --name N [--description D] [--source user\|agent\|all] [--dry-run]` | `POST /workflows/make`; text: `Saved wf_... on host: 7 steps, 2 inputs`, the steps, `Inputs:`, `Left out:` (warnings `OTHER_TABS`, `SECRET_FIELD`, `STEPS_CUT`), `Note:` (the other warnings), `Check it: tcli browser workflow run <id> --dry-run`; `--dry-run` says `Would make: ... (nothing saved)` and needs no name |
| `save <file.json>` | `POST /workflows` with the file as the document (an id that exists replaces it) |
| `rm <id> --yes` | deletes it on every linked device; without `--yes` a usage error |
| `runs <id>` | `wr_...  12-02 09:02  T01  claude-1  done  7/7`, or `stopped at step 6: WORKFLOW_TARGET_NOT_FOUND` |
| `schema` | the format (every field, type and limit, from `SCHEMA`) and the example; `--json` gives both |
| `run <id>` | below |

**`run`.** Options: `--var name=value` (repeat; the first `=` splits), `--vars file.json` (an object of name: text or number; `--var` wins), `--dry-run`, `--from N`, `--until N`, `--tab T`, `--keep`, `--timeout MS` (per step), `--json`. A name that is not an input of the workflow is a usage error that lists the inputs; the missing inputs are the runner's `WORKFLOW_VAR_MISSING`. The command reads the workflow (`GET /workflows/:id`, with the `texts` the sessions and the page use), then calls `runWorkflow` of `lib/browser-workflow-run.js` with an adapter around `cmd` of `scripts/tcli-browser.js`: a `CliError` becomes `{ code: error.body.error, message (without its closing code in brackets), exit, hint }`, and `--browser` is added to every command. So a step is an ordinary `tcli browser` command: the bridge, the gate, Stop and the person's questions apply to it.

The run is told to the server through `report`: `start` is `POST /workflows/:id/runs` (`steps_total`, `from`, the names of the inputs given: never their values), each step `PATCH /workflows/runs/:runId { step }`, the end `PATCH { outcome, steps_done, failed }`. A server without the routes (an older T-Agent) answers `UNKNOWN_ROUTE`; the runner ignores a failing report, and without a run id the later reports are skipped, so the run still works.

Output (stdout): `Workflow "name" · site · tab 41` (the tab only when `--tab` was given: otherwise it is made by the first step), one line per step as it ends (` 3/7 done  Press Enter`, ` 6/7 FAILED Click "Export report"`; `{input}` names stand in the sentences, never the typed values), then `Done: 7 steps in 21 s (run wr_...)`. A failure prints, after the step lines, the page as it is (address, title, the first 40 elements with their refs and `... N more`), `Left to do:` with the steps left as sentences, and `Then, for the rest: tcli browser workflow run <id> --from N --tab T`; then it throws a `CliError` with the cause's message (`... (CODE)`), its exit code and `{ error, message, hint }`, so `scripts/tcli.js` prints the `tcli:` and `hint:` lines as for every command. When the cause is the person (`STOPPED_BY_USER`, `ACTION_DENIED`, `ACTION_TIMEOUT`, `SITE_NOT_ALLOWED`, `WAITING_FOR_USER`, `TAB_HANDED_TO_OTHER`) the recipe lines (`Left to do`, `Then`) are not printed: the session must not be handed a way around a No. A command failure that has no step in its message is prefixed `Step N of M: `. `--json` prints one object (`run_id, outcome, tab_id, steps, failed, page, remaining, duration_ms`; for a dry run `dry_run, values, steps`) and then, for a failure, the error as every command does. Exit codes are the cause's own (a table in 1.7 of the plan: not found 3, the others 1, a command's own code keeps its exit).

**`--dry-run`** never acts. With `--tab T` the runner takes one snapshot of that page and the command prints `Dry run: search = "Q3 revenue" · period = "Last week"` (the inputs with their values; the values of a dry run are the person's to see), one row per step that has an element (`found`, `not found  ... (on this page now)`, `ambiguous`, `unsure`), and `Steps 1, 3 and 7 have no element to look for.`; without `--tab` the rows say `not checked` and a note asks for `--tab`. A dry run is exit 0 whatever it found.

**Help and skill.** The topic `workflow` of `scripts/tcli-browser-help.js` (listed after `downloads`) holds the commands, the options, what a stop looks like and what to do (read the page, finish by hand only when sure, tell the person what changed, never look for another way after a No or a Stop, offer to fix the workflow, no secret in a workflow or a `--var`, no scheduled task unless asked). The meanings of the `WORKFLOW_*` codes are in `MEANINGS` of the same file; their hints are in `lib/browser-error-hints.js`. `rules/skills/browser/SKILL.md` has a short section "Workflows: run again what was recorded", a row `workflow` in its topic table and a bullet in "Commands at a glance"; the skill stays under 8 KB, so the shorter wording of its older text made room. `test/tcli-browser-workflows.test.js` runs every command in process with a fake relay, `cmd` and runner (and one spawned test for the topic and the summary); `test/browser-error-hints.test.js` also scans the workflow files for codes.

## Settings: Browser workflows

## Run from the page

## The side panel line and the recorder
