# Browser workflows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A browser workflow is a web recording turned into steps a session runs again. Each package of the build writes its own section below.

## The workflow document

## Making one from a recording

## Storage and sync

## Routes

`routes/browser-workflows.js` has one set of handlers behind three routers; `routes/remote-servers.js` has the two proxies. The store, the converter, the sentences, the terminal module and the sessions are reached through dependencies (`workflows`, `convert`, `text`, `terminal`, `sessions`), so the tests use fakes. Errors are `{ error, message }` (plus `problems` for `INVALID_WORKFLOW`); an unknown error is a 500 `INTERNAL_ERROR` without detail. Answers are `no-store`.

- **Relay** (`/api/tcli/browser/workflows...`, the terminal hook token, this machine; mounted by `mountWorkflowRelay` into the relay router of `routes/browser-ext.js`): `GET /workflows[?site=]`, `GET /workflows/:id` (workflow, `texts`, `run_prompt`), `POST /workflows` (`{ workflow }`, 64 KiB body), `POST /workflows/make` (`dry_run` saves nothing and answers `workflow.id: null`), `DELETE /workflows/:id`, `GET /workflows/:id/runs`, `POST /workflows/:id/runs` (the session comes from the terminal context: `bridge().sessionKey` and `describeSession`), `PATCH /workflows/runs/:runId` (`{ step }` or `{ outcome, steps_done, failed? }`; the owner is `<task id>|<terminal id>`, so another terminal gets 404 `WORKFLOW_RUN_NOT_FOUND`).
- **Making one**: `make` and the page's `preview` / create read the recording summary (`tab_id`, `origins`, `started_at`) and the items of the kinds `click,input,change,submit,key,nav`, call `convertRecording(lines, { source, mainTab, name })` (`source` defaults to `all`), fill `name`, `description` and `source: { recording_id, engine, at }` when the draft has none, and save. The suggested name is `<host of the first origin>, <Mon D>`.
- **Page** (`/api/browser-workflows`, login): list, `/recordings` (newest first, at most 50, `by` from `terminalNames`), `/targets`, `/preview`, create, show, `PATCH` (name, description, defaults), delete, `POST /:id/run`. `/targets` asks `services/browser-sessions.js` for the sessions of the connected browser (none connected: the same list with no `last_browser_at`); `can_take` is `promptState(...) === 'idle'`.
- **Run in a session** (page and linked engines), checks in this order: the id (400 `BAD_WORKFLOW_ID`) and the workflow (404 `WORKFLOW_NOT_FOUND`); `updated_at` newer than the stored one (409 `WORKFLOW_NOT_SYNCED`); the values (400 `VALIDATION_FAILED` for an unknown name, a non-text value, over 500 characters, or a line break or control character; 400 `WORKFLOW_VAR_MISSING` for an input with neither a value nor a default); the session (a task or terminal id that does not exist, or a task the link may not see, is 404 `SESSION_NOT_FOUND`); a connected browser (503 `BROWSER_NOT_CONNECTED`); `promptState` (409 `SESSION_BUSY`, 409 `SESSION_NOT_RUNNING`, 404 `SESSION_NOT_FOUND`); an agent terminal (400 `VALIDATION_FAILED`); then `sendPrompt(task, terminal, runPrompt(workflow, values))` (false: 409 `SESSION_NOT_RUNNING`). The answer is `{ sent, session: { name, task_title }, prompt }`; values are never written to a log or an error.
- **Linked engines** (`/v1/browser/workflows/targets` and `/:id/run`, `requireEngineAuth('terminal:execute')`): the same handlers. The targets leave out the tasks the link may not see (`hiddenFrom` of the task visibility), and a run into such a task is 404 `SESSION_NOT_FOUND` with nothing typed. A token that is not a link's sees every task. The mount is in `REVIEWED_MOUNTS` of `test/task-visibility.test.js`. When the page's engine names an `updated_at` and this engine has no such workflow at all, the answer is 409 `WORKFLOW_NOT_SYNCED` (the workflow arrives with the next settings sync), not 404.
- **Proxies** (`/api/remote-servers/:id/browser-workflows/targets` and `/:id/browser-workflows/:workflowId/run`): an engine without `browser:workflows` in `/v1/info` is answered 501 `BROWSER_WORKFLOWS_UNSUPPORTED` before anything is sent; the run forwards only `task_id`, `terminal_id`, `vars` and this engine's `updated_at` of the workflow, and a refusal of the engine keeps its status, code and message. The capability is listed in `/v1/info` by `routes/engine-v1.js`. The reverse tunnel filters headers, not paths, so nothing is added for it.
- **Language**: the page-only messages and the step sentence templates (`Click “{1}”`, `Type {1} into “{2}”`, ...) are translated in `public/js/i18n-zh-server.js`, under the marker "Browser workflows".
- Tests: `test/browser-workflows-routes.test.js`.

## Finding an element and running

## The command

## Settings: Browser workflows

## Run from the page

## The side panel line and the recorder
