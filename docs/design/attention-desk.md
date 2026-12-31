# T-Attention: the desk

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The T-Attention desk: the stored ask and report agents write, the report's ticks, saying a line in a task and handing a task out; the Desk view on a computer and a phone (sections, task pane, capture box).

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

## The desk on the page

- The view toggle of the panel is Desk | List | Calendar | Updates. The shared page state `h5-attention-view` holds `desk` (also when nothing is stored), `all` (the List), `calendar` or `updates`; a stored `list` (from before the desk) reads as the desk, so everybody sees it once.
- The files: `attention-desk-model.mjs` (pure, `test/attention-desk-model.test.js`), `attention-desk-feed.mjs` (the history, `say`, `handout`, the report's ticks and the following of a delivery), `AttentionDesk.jsx`, `AttentionDeskPane.jsx`, `AttentionDeskThread.jsx`. The numbers are `theme.desk`.
- Only top-level tasks are rows; a tree is one row placed by its most urgent member (the lead), which supplies the ask or the report. Sections in order: Your turn (the lead has an ask, or failed), In progress (working, or a to-do with a session behind it), Mine (a to-do without one), Planned (the scheduled tasks), Done today (folded, its last row "Earlier: N").
- A row is one line, 32px with a pointer and 44px in touch input mode (a phone puts the dim words of an In progress or Planned row under its title).
- A computer: the capture box over the whole width, the list column (400px) with the keys line under it, the task pane. The first row of Your turn is selected, and the next one when the selected task leaves it. A task asked for from outside (a notice, a link, the desktop window) is selected in its row and opens no dialog ("Task details from the desktop window" in [page-attention.md](page-attention.md)). Keys, with no field focused: J and K (rows), E (the block's contained button), R (the speak box), S (Later, where the block has it), N (the capture box); 1 to 9 keep opening the assignees.
- What cannot work is not offered: `say`, `handout` and the report's ticks are this machine's routes, so for a task of another engine, or a read copy, there is no speak box, the options and ticks are disabled, Hand out is left out and a line says where to answer.
- Later is offered only for a due reminder (the only thing the server can move); a report has none.

## The task pane

- Header: the title, the person in charge and the state in words, the command's tag, the engine, and the More menu (Edit details, Open session, Copy resume command, Delete with Undo; what needs a question is deleted in the edit view). A task with sub-tasks has a folded "Parts: N".
- The tile before the person (and before an In progress row) shows a person, its border the session's state; a task with no session has none in the header.
- The block asks or reports and has exactly one contained button. A stored ask (`context.ask`): the question, why, the plan (folded), the options with what follows each, and what happens without an answer. Any other ask keeps the buttons of the List's card. A stored report (`context.report`): the conclusion, what was done, verified, not verified, the steps with tick boxes and "Problem", the output; "All pass" once every step is ticked. Nothing a task does not have is drawn.
- The thread (`deskThread`) is the history of `GET <engine>/:id`, oldest first: the person's lines as blocks, the assignee's as text, runs of turns folded, the latest reply. The ask or report that the block shows is left out of it.
- The speak box (only with a session) says a line with `POST <engine>/:id/say`; an open "Send back" or "Problem" makes the next line a `send_back`. The delivery is followed with the runs route, with Undo while it waits. Its microphone is the page's voice input (`window.VoiceInput`).

## The capture box

One field, "Assign to" (Mine, then every assignee; remembered in the shared page state `h5-attention-desk-to`), "When" (only for Mine) and Note it or Hand out. Mine is the ordinary create; an assignee gets `POST /api/attention/assignees/:id/commands` with `to: 'new'`.

## The phone

The page of the layer: the title row, the view toggle, four tabs with their counts, the assignee column at the left. Your turn draws cards (the kind, the person, the title, the question or conclusion and the block's button when it needs no words); the other tabs draw rows. A task opens as a sub-page of the layer (`LayerSub`, one Back step) with the speak box at its bottom. The round + opens the capture box as a bottom sheet.

Tests: `scripts/test-h5-attention-desk-browser.cjs` (every route mocked; computer 1440, phone 390 and 320, Chinese) and `scripts/test-h5-attention-desk-e2e-browser.cjs` (the real server and routes; only the Claude SDK under the chat session is a stand-in). A refusal about the session (not found, a plain shell, archived, offline) is shown in the page's own words.
