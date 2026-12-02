# Browser workflows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A browser workflow is a web recording turned into steps a session runs again. Each package of the build writes its own section below.

## The workflow document

A workflow is a small JSON document (at most 32 KiB), data and never code: a name, a site, the address a run starts at, its inputs (`vars`) and its steps. `lib/browser-workflow-schema.js` holds the one description of it: `SCHEMA` (the node tree that `validateWorkflow` walks and `tcli browser workflow schema` prints) and `EXAMPLE` (the design's example; `validateWorkflow(EXAMPLE)` returns it unchanged, a test pins that).

- **Names and limits** (`LIMITS`, `WORKFLOW_ID`, `RUN_ID`, `VAR_NAME`): ids `wf_` + 10 characters of `[a-z0-9]`, run ids `wr_` + 10, step ids `s1`, `s2`, ...; 50 workflows, 60 steps, 20 inputs, a name of 80 characters, a description of 500, a default of 500, a step's text of 2000.
- **Steps** by `do`: `go`, `click`, `type`, `select`, `check`, `press`, `wait`, `manual`, each with the fields of the contract; every step may also have `expect_url`, `timeout_ms` (1000 to 60000), `note` and `submits`. A `target` is `{ role, tag, name, names (up to 4), selector, input_type? }`.
- **`validateWorkflow(input)`** returns `{ workflow, problems }`. `workflow` is the clean document: unknown keys dropped, strings trimmed, defaults filled (`description` is `''`, `type.clear` is `true`, a missing `kind` is `text`, a missing input default is `null`, a missing `site` is the host of `start_url`, a missing step id is the next free `sN`), keys in the order of `SCHEMA`. `problems` is every problem at once, `{ field, problem }`, with the index of the input list (a step that failed keeps its place until the answer is built); a size problem (too many steps or inputs, a document over 32 KiB) also has `code: 'WORKFLOW_TOO_LARGE'`. The cross checks: unique step ids and input names, every `{{name}}` used in `url`, `text`, `values[]` or `for.text` is declared, every declared input is used by at least one step, `go` urls and `start_url` are http or https (a `go` url may start with `{{name}}`), `site` is the host of `start_url`, a `wait` has exactly one of `text`, `selector`, `url`, a `press` key is a named key or one character with Control or Meta.
- **`problemsError(problems)`** makes the `WorkflowError`: `WORKFLOW_TOO_LARGE` when every problem is a size, else `INVALID_WORKFLOW` with the message "The workflow has N problems (the format: tcli browser workflow schema):" and one "field: problem" line each (one problem: the line alone), and `error.problems` (at most 50).
- **Secrets**: a saved workflow goes through `redactDeep` (`lib/browser-redact.js`) and the token test of `lib/browser-site-secret.js`. A workflow is not saved with a silently blanked value: when the redaction would change a field, or a value still looks like a token, the save is refused with `WORKFLOW_HAS_SECRET` naming the field (for example `vars[0].default`, `steps[3].url`).

## Making one from a recording

## Storage and sync

`services/browser-workflows.js` (`createBrowserWorkflows({ db, now, deviceName, engineInfo, settingChanged })`, `workflowsFor(db)` cached per db, `getBrowserWorkflows()`), built in the pattern of the site library (`services/browser-sites.js`).

- **Rows** in `system_state` (no schema change): `browser_workflow_v1:<workflow>` (one workflow, with its clock `created_at`, `updated_at`, `updated_by`, `version`), `browser_workflows_tombstones_v1` (`{ id: { updated_at, updated_by } }`, pruned after 180 days) and `browser_workflow_runs_v1` (`{ id: [run] }`). All are scope `shared`, in `lib/server-state-keys.js` and `docs/design/server-state-keys.md`. The clock of an id never goes back: a save in the same millisecond as the stored one still wins.
- **Methods**: `list({ site })` (summaries, newest `updated_at` first), `get(id)`, `save(input, { by })` -> `{ workflow, created }` (a new id when `input.id` is missing, unknown or of the wrong form; `created_at` kept and `version` + 1 on a replace; `WORKFLOW_LIMIT` at 50), `patch(id, { name, description, defaults }, { by })` (a default set to `null` is cleared; an unknown input name is a problem), `remove(id, { by })` (the row and the runs go, a tombstone stays), `runs(id)`, `startRun(id, { session, engine, steps_total, from, vars, owner })`, `updateRun(runId, change, { owner })`, `summaryOf(workflow)`, `runPrompt(workflow, values)` and the two sync functions. `save`, `patch`, `remove`, `startRun` and the end of a run call `settingChanged('browser-workflows')`; a step report and the sync's own import do not.
- **Runs**: the record of the contract, never the values of the inputs (only their names). Kept: the newest 10 per workflow, none older than 30 days (by `started_at`). A `running` record with no report for 15 minutes (`LIMITS.lostRunMs`; the last report is the start or the latest step report, which is kept in memory) is answered as `stopped` with `failed: { step: steps_done + 1, code: 'WORKFLOW_RUN_LOST', message: 'The run did not report its end' }`; the stored record is not changed, and a later report from the run makes it `running` again. `live: { step }` is in memory on the engine that runs it and is added to the answers there only. `updateRun` takes `{ step }` (memory only) or `{ outcome, steps_done, failed? }` (stored; `outcome` is any of `ok`, `failed`, `stopped`, `denied`, `needs_person`); a finished run does not change again. The owner is `<task id>|<terminal id>`: kept in memory, and after a restart read from the end of `session.key` (`<engine instance id>|<task id>|<terminal id>`); anyone else gets `WORKFLOW_RUN_NOT_FOUND`.
- **`runPrompt(workflow, values)`**: the one line a session is asked to run (the contract's text). Only inputs whose value differs from the default are written, in the order of `vars`, with values in POSIX single quotes (`'` as `'\''`); the name loses its double quotes; a name that is not an input is ignored.
- **Settings sync** (group `browser-workflows`, scope `shared`, not secret; `exportForSync` / `importFromSync` at the end of the module, listed in the table of `settings-sync.md`): the value is `{ workflows: { id: workflow }, tombstones, runs: { id: [run] } }`, or `null` when there is nothing. On import, per workflow id the newest of (local workflow, local tombstone, incoming workflow, incoming tombstone) wins by `updated_at`, a tie by the greater `updated_by`; an incoming workflow is validated and checked for secrets again and dropped when it fails (as is one whose key is not a workflow id). Runs are the union per run id (a finished record replaces a running one, a later `finished_at` replaces an earlier one), then the newest 10 per workflow, none older than 30 days, none of a workflow that is not in the store. A `null` or a value of another shape changes nothing. The import returns whether anything changed and never calls `settingChanged`. Tests: `test/browser-workflows.test.js`, `test/browser-workflows-sync.test.js`, and the registry round trip in `test/settings-sync.test.js`.

## Routes

## Finding an element and running

## The command

## Settings: Browser workflows

## Run from the page

## The side panel line and the recorder
