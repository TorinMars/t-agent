# Browser workflows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A browser workflow is a web recording turned into steps a session runs again. Each package of the build writes its own section below.

## The workflow document

## Making one from a recording

## Storage and sync

## Routes

## Finding an element and running

## The command

## Settings: Browser workflows

## Run from the page

The person runs a workflow from the page in two places, with one dialog (`WorkflowRun.jsx`, its own chunk `screen-workflow-run.jsx`, pure logic in `workflow-run-model.mjs`). `openWorkflowRun(ui, options)` of `lazy-screens.jsx` opens it and takes `{ workflow }` (a workflow object with at least `id`, or the id string; the session is chosen: Settings, frames 5 and 11) or `{ session }` (`ui.get().shownTarget`; the workflow is chosen: the More menu of the session header, frame 8). One dialog at a time.

- **The menu row.** "Run browser workflow..." (`#h5-header-workflow`, the `play` icon) comes right after "Open in VS Code", only while the shown session is a `claude`, `codex` or `opencode` terminal. It is its own small component (`WorkflowRunRow` in `Header.jsx`) that reads the kind of the session itself.
- **Sessions.** Workflow mode reads `GET /api/browser-workflows/targets` of this engine and, for every linked engine of the page's device list that is not hidden, `GET /api/remote-servers/:id/browser-workflows/targets`. An engine that is offline, or whose `/info` was read and lacks `browser:workflows`, is not asked and is named ("K02 runs an older version without workflows." / "could not be reached"); a 501 names it as older too. Only engines whose browser is connected list sessions. Order: sessions that can take the run first, then the newest `last_browser_at`, then the page's engine order, then the engine's order; the first that can take it is chosen. A session that cannot is shown and disabled. Session mode reads only the targets of the session's engine and says why when it cannot run (older, not reachable, no browser, not found, busy).
- **Inputs.** The workflow is read in full (`GET /api/browser-workflows/:id`); inputs start from their defaults; one whose default is `null` is required (Run stays off while it is empty). A `choice` input is a text field (the document has no list of choices). Session mode lists the workflows of `GET /api/browser-workflows` (the engine that serves the page; the sync keeps them alike) and loads the inputs of the chosen one.
- **Run.** `POST <engine route>/:id/run` with `{ task_id, terminal_id, vars: { name: value }, updated_at }` (every input; `updated_at` of the workflow the page showed). Success: the dialog closes and the capsule "Sent to {name}" (`ui.notify`, feedback). A refusal stays in the dialog in the error colour with the server's message (`SESSION_BUSY` has its own text naming the session) and the sessions are read again; the choice moves to another session that can take the run. Enter runs, Escape cancels, "Check again" (only when no browser is connected) reads again. Nothing is queued, nothing is remembered in the browser.
- **Test.** `scripts/test-h5-workflow-run-browser.cjs` (a stubbed API as in section 1.6 of the plan) and `test/workflow-run-model.test.js`.

## The side panel line and the recorder
