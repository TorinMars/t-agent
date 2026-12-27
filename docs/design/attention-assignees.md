# T-Attention: assignees and commands

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Why

The owner (2026-12-27) wants T-Attention to become the centre of T-Agent. There are many matters (tasks) and a few standing, named persons in charge (**assignees**), one per project or area. The person gives them commands often: a click on an assignee writes a text, a long press speaks one, one tag can be picked with one click. An assignee is a named pointer to one agent session; a command is delivered into that session and recorded in T-Attention. This is step 1 (approved prototypes `pr-c5p75quc3u`, computer, and `pr-hg12jcon0h`, phone). It is part of the T-Attention destination: no app, destination or Settings group of its own.

## The data

**Assignees** are shared state (`services/attention-assignees.js`): `system_state` key `attention_assignees_v1` = `{ assignees: { <id>: entry } }`, settings sync group `attention-assignees`. An entry is `{ name, short, session: { instance, task, terminal }, tags, order, at, by }`, a removed one `{ deleted: true, at, by }`. They are merged per assignee: the later `at` wins (a tie: the greater `by`), so a removal is not undone by an older copy. The group is **not** a core group: any engine writes it and the merge goes both ways (`aheadOfSync`), so the page needs no forwarding to a main engine. Ids are `as_` and 8 hex characters; names 1 to 24 characters, unique among live ones in any case; `short` 1 to 4 characters (without one: the first three characters in upper case for a name that starts with a Latin letter or digit, else the first two); up to 8 tags of 1 to 12 characters; at most 12 live assignees (two devices that add at the same time can exceed it after a merge; nothing is dropped).

**A command that is a new task** is an ordinary item: `title` the first line cut to 80 characters, `notes` the whole text when the title does not hold it, `status: working`, `source: user`, and in `context`:

- `assignee`: the assignee's id;
- `tagent`: `{ task_id, terminal_id, instance }` of the assignee's session, so it counts as that session's task;
- `command`: `{ tag, via: 'text' | 'voice', auto, sent_at, text }`. `sent_at` is null until the session has the text. `text` keeps the command as it was written (the agent may change the notes); join, split and sending again use it.

**A command that is an instruction on a task** is a timeline event of that task: type `activity`, data `{ kind: 'instruction', text, tag, via, assignee, sent_at }`. The text of this kind is kept up to 4000 characters (other activity texts: 500). A finished or To do target goes to `working`.

## Delivery

`services/attention-commands.js` sends with the message service of `tcli session` (`services/session-messages.js`), as a mind map topic does: the person's limits, a wait of up to 240 minutes for a busy session, a stopped one is started, a plain shell and a deleted session are refused. The texts are in `lib/assignee-command.js`:

- new task: `[T-Attention: a command from the user to <name>, tag "<tag>". It is T-Attention task #<id>.]`, the text, and `(Track this work on task #<id> instead of adding a task for it. If it continues one of your open T-Attention tasks, run: t-attention join <id> <that task's id>.)` (the second sentence only with `to: auto`);
- instruction: `[T-Attention: a command from the user to <name>, tag "<tag>", for task #<id> "<title, 60>".]` and the text.

The `tag` part is left out without a tag. The id is the plain number of the item, the form `t-attention` takes.

Order: everything that would refuse the delivery is checked first (`check()` of the message service), then the command is recorded (the text needs the task's id), then it is sent; a send that still cannot start takes the record back. When the run ends as `sent`, `sent_at` is written where the command is now (join and split move it). Otherwise it stays null and the page offers "Send now". The runs, and with them undo, are kept in memory: after a restart of T-Agent a waiting command stays "not sent".

**With a main engine** (see "Tasks on the main engine" in [attention-schedules.md](attention-schedules.md)) the message is sent by the engine the page is on, and every task write goes to the main engine: the item routes, and `join`, `split` and the instruction routes below, which the main engine runs for the others. A new task waits in the outbox while the main engine is away (its id is then provisional, which a session on another engine cannot resolve). An instruction, a join and a split are not queued: 503 `ATTENTION_MAIN_OFFLINE`. A main engine of an older version keeps neither `context.assignee` nor `context.command` and refuses instructions, so update it first. Join and split work on the tasks of this engine or of the main one, not on those of a linked engine.

## Routes

All under `/api/attention`, behind the login, errors `{ error, message }` (`routes/attention-assignees.js`). Tokens get 403 `TOKEN_NOT_ALLOWED` except on `join` and `split`.

| Route | Answer and errors |
|---|---|
| `GET /assignees` | `{ assignees: [{ id, name, short, session, tags, order }], limits: { assignees, name, short, tags, tag, text } }` |
| `POST /assignees` `{ name, short?, session, tags? }` | 201 `{ assignee }`; 400 `VALIDATION_FAILED`, 409 `NAME_TAKEN`, 409 `TOO_MANY` |
| `PATCH /assignees/:id` `{ name?, short?, session?, tags?, order? }` | `{ assignee }`; 404 `ASSIGNEE_NOT_FOUND`, the errors above |
| `DELETE /assignees/:id` | `{ ok: true }`; its tasks stay |
| `POST /assignees/order` `{ ids }` | `{ assignees }`; 400, 404 |
| `POST /assignees/:id/commands` `{ text, tag?, to?, via? }` | 202 `{ filed: 'new'/'joined', item, event, auto, run: { run_id, state, reason? } }`. `to`: `auto` (default), `new` or `{ item }`. 400, 404 `ASSIGNEE_NOT_FOUND`, 404 `ITEM_NOT_FOUND`, the message service's errors (`ENGINE_OFFLINE`, `SESSION_NOT_FOUND`, `SESSION_SHELL`, `SESSION_TASK_ARCHIVED`, `SESSION_RATE_LIMITED`); nothing is recorded then |
| `GET /assignees/runs/:runId?wait=` | the run (long poll, at most 25 s); 404 `RUN_NOT_FOUND` |
| `POST /assignees/commands/undo` `{ run_id, filed, item, event }` | `{ ok: true }`: the waiting delivery is cancelled and what it recorded is removed (by the server's own record of the run). 409 `ALREADY_SENT`, 404 `RUN_NOT_FOUND`, 503 `CANCEL_UNCONFIRMED` (another engine did not confirm) |
| `POST /:id/join` `{ into }` | `{ item: <target>, event, undo }`; 404 `ITEM_NOT_FOUND`, 409 `NOT_A_COMMAND`, 409 `OTHER_ASSIGNEE` |
| `POST /:id/split` `{ event }` | `{ item: <new task> }`; 404 `ITEM_NOT_FOUND`, 404 `EVENT_NOT_FOUND` |
| `POST /:id/command/send` | 202 `{ run }`; 409 `ALREADY_SENT`, 409 `NOT_A_COMMAND`, 404 `ASSIGNEE_NOT_FOUND`. While a delivery of the task still waits, that run is answered |

`POST /:id/instructions`, `/:id/instructions/:event` and `/:id/instructions/:event/remove` are the timeline writes an engine sends to its main engine; the page does not use them.

A task belongs to an assignee when its `context.assignee` is the id, or its `context.tagent` names the assignee's session. Join moves the source's sub-tasks under the target and deletes the source (its own timeline goes with it). Join and split send nothing to the session.

Changes of tasks are on the change feed (`GET /api/attention/stream`) as usual; a change of the assignee list, local or from the sync, is `event: change` with `{ kind: 'assignees' }`.

## The command line

`t-attention join <id> <into>` (ids or `ref:<ref>`) is for the session that got a command which continues one of its open tasks.
