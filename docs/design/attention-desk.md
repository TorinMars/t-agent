# T-Attention: the desk

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The desk (step 2 after [attention-assignees.md](attention-assignees.md); approved prototypes `pr-c5p75quc3u`, computer, and `pr-hg12jcon0h`, phone) is where the person reads what a task asks or reports, answers it, and hands out work. Agents write two stored formats; the person's lines go back into the task's session.

## The stored ask and report

`PATCH /api/attention/:id` (and create, and `PUT by-ref`) takes `ask` and `report` next to `activity` (`services/attention.js`; tokens too). A body with both, or a wrong shape or length, is 400 `VALIDATION_FAILED`; so is a context above 32 KiB.

```
ask:    { question (1..300, one line), why? (1000), options? (0..6 of { label 1..60, then? 200, recommended? }, one recommended at most), unanswered? (300), plan? (4000) }
report: { conclusion (1..500), did?, verified?, unverified? (0..8 lines of 1..200), needs? (0..12 lines of 1..300), outputs? (0..8 of { label 1..60, url? as link_url }) }
```

- `ask` is stored as `context.ask` (`id` `ask_` + 8 hex, `at`; `options` always a list, other empty parts left out). It sets `status: waiting_user` and `attention_reason` = the question unless the body gives a reason (a body with another status is refused), and writes a timeline event of kind `ask` (`{ kind, text: question, ask }`). `ask: null` removes it. A task that leaves `waiting_user` by any path loses `context.ask`.
- The Claude listener's end of a turn (`turn_end`, or its "Waiting for ..." note) does not change the status or reason of a waiting task with a stored ask: an agent asks and then ends its turn. A new prompt or a continued tool does remove the ask.
- `report` is stored as `context.report` (`id` `rp_` + 8 hex, `at`, `needs` as `[{ text, done: false }]`, every list present). It sets `status: review`, `result` = the conclusion on one line, and `attention_reason` = "Check N steps and confirm." ("Check 1 step and confirm.") or "Finished. Read the report.", unless the body gives them; event kind `report` (`{ kind, text: conclusion, report }`). It stays when the task is done or goes back to work; a new report replaces it, `report: null` removes it. A listener's end of a turn keeps the report's reason while the task is in review.
- `POST /api/attention/:id/report/checks { index, done }` -> `{ item }`, for the browser session and tokens: 404 `ITEM_NOT_FOUND`, 409 `NO_REPORT`, 400 for a bad index or `done`. Not on the read copies or the tasks of a linked engine.

## Say and hand out

Both are for the browser session only (`routes/attention-assignees.js`, `services/attention-commands.js`), and deliver as a command to an assignee does ("Delivery" in [attention-assignees.md](attention-assignees.md)): they wait for a busy session, start a stopped one, and are followed with `GET /assignees/runs/:runId` and undone with `POST /assignees/commands/undo` while they wait (the line leaves the timeline; the status, reason, question and schedule are as before). `sent_at` of the event is written when the session has the text.

**`POST /api/attention/:id/say { text?, option?, send_back?, via? }`** (at least one of `text` and `option`). The session is the assignee's while `context.assignee` still exists, else `context.tagent`; neither: 409 `NO_SESSION`. The server decides what the line is:

| The task | Kind | Event | Status |
|---|---|---|---|
| waits with `context.ask` | `answer` | `{ kind: 'answer', text, option, ask, via, sent_at }` | `working`; reason, ask and pending cleared |
| in `review`, with `send_back: true` | `send_back` | `instruction` with `send_back: true` | `working` |
| anything else | `instruction` | `instruction` | `review`, `todo`, `done`, `failed`, `cancelled` -> `working`; a waiting task stays waiting |

The text of an answer is the option's label, then the typed text on a new line. The answer is 202 `{ kind, item, event, run }`. Errors: 400, 404 `ITEM_NOT_FOUND`, 409 `NO_SESSION`, 409 `STATE_CHANGED` (the task changed while the line was being recorded), and the message service's own (`ENGINE_OFFLINE`, `SESSION_NOT_FOUND`, `SESSION_SHELL`, `SESSION_TASK_ARCHIVED`, `SESSION_RATE_LIMITED`); nothing is recorded then. The messages are `[T-Attention: the user's answer for task #<id> "<title>". You asked: "<question>".]`, `[T-Attention: the user sent your report for task #<id> "<title>" back.]`, `[T-Attention: a message from the user for task #<id> "<title>".]` (with an assignee: its instruction frame, without a tag), each followed by the text (`lib/assignee-command.js`).

**`POST /api/attention/:id/handout { assignee }`** makes a task without `context.tagent` and `context.assignee` a command task (else 409 `HAS_SESSION`): `context.assignee`, `context.tagent`, `context.command` (`text` = the title, and the notes after an empty line, cut to 4000 characters; `auto: false`), `status: working`, schedule and action cleared, and the new-task message is sent. 202 `{ item, run }`; 404 `ASSIGNEE_NOT_FOUND`, `ITEM_NOT_FOUND`.

**With a main engine** the message leaves from the engine of the page and the writes go to the main one: `/:id/say/record`, `/:id/handout/record` and `/:id/handout/record/remove` (and `report/checks`) are run there and never queued (503 `ATTENTION_MAIN_OFFLINE`). A main engine of an older version ignores `ask` and `report` and has none of these routes. Say and hand out work on this engine's tasks or the main one's, not on a linked engine's.

Tests: `test/attention-desk.test.js`.
