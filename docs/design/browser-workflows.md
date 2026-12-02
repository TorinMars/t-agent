# Browser workflows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A browser workflow is a web recording turned into steps a session runs again. Each package of the build writes its own section below.

## The workflow document

## Making one from a recording

## Storage and sync

## Routes

## Finding an element and running

Two pure-ish modules, both Node built-ins only because `tcli` loads them: `lib/browser-workflow-locate.js` (finding) and `lib/browser-workflow-run.js` (running). The runner sends every step through the `cmd` it is given, the same path as any `tcli browser` command, so the bridge, the gate, Stop and the session stamp apply to a run with no new rule.

**Finding (`locate(target, elements, { kind, queried })`).** One snapshot of the interactive elements (`page.snapshot --filter interactive`) is read and the rules run in this order; names are compared after NFKC, collapsing spaces, lower case and a cut to 80 characters, against the element's `name` and its `text`.

1. Stable selector, answer `by: 'selector'`: the recorded selector is `#id` or one `tag[attr="value"]` (`isStableSelector`; an id with `:`, three digits in a row or over 40 characters looks generated and does not count), exactly one element has it (the snapshot's own `selector` string is compared, plus what `page.query` returned) with the recorded tag; a click also needs one of the recorded names when any was recorded.
2. Role (or tag when no role was recorded) and one of the recorded names. One match is `by: 'name'`; several are `by: 'name+position'` when exactly one of them has the recorded selector, else `WORKFLOW_TARGET_AMBIGUOUS`.
3. Position only: exactly one element of the recorded tag has the recorded selector. A field step (`type`, `select`, `check`, and a `manual` field) takes it (`by: 'position'`); a click or any other step answers `WORKFLOW_TARGET_UNSURE`. Several such elements are ambiguous.
4. Otherwise `WORKFLOW_TARGET_NOT_FOUND`, with `need_query: true` when the snapshot has no element at the recorded selector and nothing was queried yet: the runner then asks `page.query { selector, all: true, limit: 3 }` once for that poll and calls `locate` again with `queried`. Coordinates and visible-text-only matches are never used.

**Waiting.** The runner repeats the snapshot every 700 ms until `locate` answers `ok` or the step's timeout (`timeout_ms` of the step, else the run's `stepTimeoutMs`, else 8000, at most 60000) is over. The last answer decides the code. The action then goes to the ref that was found. A `REF_NOT_FOUND` of the acting command finds the element again with the same rules and sends once more; a second one fails the step.

**Running (`runWorkflow`).** Inputs: the given values over the defaults of the workflow; an input with neither fails at once with `WORKFLOW_VAR_MISSING` and nothing is sent or reported. Every command carries `tab_id` and `workflow: { name, step, of, run_id }` (`run_id` only when the `report` call for the start answered one). Without a tab the first step, when it is a `go`, is the `tabs.open` that makes the tab (its answer's `tab.tab_id` is the run's tab); with `--from` and no tab, `tabs.open` goes to `start_url`. `go` is `tabs.navigate { url, wait: 'load' }`, `click` / `type` / `select` / `check` are `input.*` to `{ ref }`, `press` is `input.press`, `wait` is `page.wait` (the text, the selector, or the address up to its first `*`). `expect_url` is a `page.wait { url_includes }` after the action; its timeout is `WORKFLOW_PAGE_CHANGED` with the address of a fresh snapshot. A `TIMEOUT` of a `wait` step is `WORKFLOW_WAIT_TIMEOUT`. A `manual` step finds its field and goes on when it already has a value (a non-empty `value`, `<redacted:N>` with N over 0, or `checked`), else `WORKFLOW_NEEDS_PERSON`; with no target it is always the person's.

**Failures.** The first failing step ends the run: nothing is skipped, retried (except the stale ref) or tried another way. The result `failed` is `{ n, id, code, message, hint, exit }` (the code, message, hint and exit of a failing command pass through; the runner's own codes use `hintFor` and the exit of the table in the design). `page` is the first 40 interactive elements as `{ ref, role, name }` with `url`, `title` and `total`; it comes from the snapshot already read, or one read for the report, and is left out after `STOPPED_BY_USER`, `SITE_NOT_ALLOWED`, `WAITING_FOR_USER`, `TAB_HANDED_TO_OTHER`, `TAB_NOT_FOUND`, `TAB_NOT_ALLOWED`, `BROWSER_NOT_CONNECTED`, `BROWSER_TIMEOUT`, `ACTION_DENIED` and `ACTION_TIMEOUT`. `remaining` lists the failed step and the steps after it. The outcome is `stopped` (`STOPPED_BY_USER`), `denied` (`ACTION_DENIED`, `ACTION_TIMEOUT`), `needs_person` (`WORKFLOW_NEEDS_PERSON`, `SITE_NOT_ALLOWED`, `WAITING_FOR_USER`) or `failed`.

**Reports.** `report({ type: 'start', steps_total, vars, from })` (answers `{ run_id }`), `{ type: 'step', step }` when a step begins and `{ type: 'end', outcome, steps_done, failed }`; `steps_done` is the number of the last finished step (so a run from step 5 that ends at step 6 says 6). A rejecting `report`, `onStep` or `textOf` never changes the run. The `vars` of the start are the names that were given, never values; step texts come from the stored (templated) step, so a typed value is never in `steps[].text` or in a report.

**Dry run.** With a tab: one `page.snapshot` (and `page.query` for a target outside the interactive list), no acting command; each step is `found`, `not_found`, `ambiguous`, `unsure`, `no_target` (`go`, `press`, `wait`) or `not_checked` (no tab: nothing is sent at all).

## The command

## Settings: Browser workflows

## Run from the page

## The side panel line and the recorder
