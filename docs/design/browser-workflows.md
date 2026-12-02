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

The page side of the feature is the part **Browser workflows** of Settings, group "Tasks and files", directly above "Site library" (`scripts/h5-shell/BrowserWorkflows.jsx`, `browser-workflows-model.mjs`; part id `browser-workflows`, scope `shared`, drawn on the Shared tab). It reads `GET /api/browser-workflows` each time the group opens and, while any workflow's last run is `running` and the part is visible, every 4 s (`REFRESH_MS`); the timer stops when no run is open, when the group is hidden or when the document is hidden. An engine that answers 404 gets one line ("This device runs an older version without browser workflows; update it first") and no buttons.

- **The list.** One row per workflow: name, site (monospace), `N steps · M inputs`, a chip for the last run and, after it, "Today 09:02 · T01" (the time and the engine that ran it). The chip and its words come from `runChip` of the model: Done (green), "Stopped at step N" (amber; also for `failed` and `stopped`), "Not allowed at step N" (`denied`), "Waiting for you at step N" (`needs_person`), "Did not finish" (a run whose `failed.code` is `WORKFLOW_RUN_LOST`), "Not run yet" (no run), and for a running run "Running · step 3 of 7 · claude-1" when the run is on this engine and `last_run.live.step` is known, else "Running on T01". A click on the row opens the workflow; Run reads `GET /:id` and calls `openWorkflowRun(ui, { workflow, texts })` (the Run dialog is "Run from the page"); "New from a recording" is an outlined text button. No icon is added.
- **The workflow dialog** (`GET /:id`) follows "One dialog pattern" in `page-dialogs.md`: a centred dialog on a computer with Delete (error colour, at the start), Copy run prompt, Run, Cancel and Save (contained, last); full screen on a phone with Close at the top left, Save at the top right and Delete, Copy run prompt and Run in the bottom row. It shows the name (echoed), the site and "made from a recording on T01, Dec 2", the inputs with the value a run starts with (an input that must be given is empty), the steps as the engine's sentences (an input `{name}` in the primary colour; the second line "then the page is ..." for `expect_url`) and the last runs (time, engine, session and task, the chip and, for a stopped run, the message). Save is on only when the name or an input's starting value differs from the loaded document (typing the old value back turns it off) and sends only what changed: `PATCH /:id { name?, defaults? }`. A failed save keeps the dialog and shows the server's message in the dialog. Delete asks once through the page's confirm dialog ("Delete this workflow on every device?") and calls `DELETE /:id`. Copy run prompt copies `run_prompt` with the page's copy helper and answers with the capsule "Copied". Run passes the document with the starting values of the form, so a run starts from what the person sees.
- **New from a recording** has two steps. First the recordings of the engine that serves the page (`GET /recordings`, newest first) with the engine named ("Recordings of the browser paired with T01. They are kept 14 days."): site, time, number of actions, "recorded by <session>"; the newest is chosen; the empty list says "No recordings on T01" with the hint to ask a session. Continue calls `POST /preview { recording_id }`, which changes nothing: the dialog shows the suggested name (the engine's `name`, else "<site>, <day>"), "Steps found (N)", "Inputs found (N)" (each with "starts as" its recorded value) and every warning of the converter as its own line in one warning box. Create calls `POST / { recording_id, name }` and opens the new workflow; Back returns to the list with the choice kept; a failed preview or create stays where it is with the message. The button reads "Continue", not "Next" as in the mockup, because the dictionary already translates "Next" for the Learn page.
- **Texts.** Names, sites, input labels and step sentences are user content or engine text: drawn as text (never HTML) and with `translate="no"`; the step sentences are translated whole by templates in `i18n-zh-extra.js` ("Click {1}", "Type {1} into {2}", ...) and then cut at their inputs. Counts translate the noun on its own ("steps", "inputs") because a template such as "{1} steps" would also match "Next steps".
- **Tests.** `test/browser-workflows-model.test.js` (the model) and `scripts/test-h5-browser-workflows-browser.cjs` (the page with the routes of "Routes" mocked, at 390 px with touch and at 1280 px; `SHOT_DIR=<folder>` writes screenshots).

## Run from the page

## The side panel line and the recorder
