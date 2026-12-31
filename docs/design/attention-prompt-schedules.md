# T-Attention: prompt schedules

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** T-Attention prompt schedules: delivering a prompt (waiting for a busy session, a deleted session replaced and its conversation resumed, a stopped one started, the engine API), the frequency warning and its acknowledgement, Pause and Resume, and the warning before a bound session or task is deleted.

The part of the scheduled-task design about a **prompt** (a task whose Then is "send a prompt to a session"): how the prompt is delivered when the session is busy, gone or stopped, the warning for a prompt that runs often, Pause and Resume, and the warning before a session that a schedule sends to is deleted. The data, the timer and the other actions are in [attention-schedules.md](attention-schedules.md); the run records in [attention-schedule-runs.md](attention-schedule-runs.md). The user's decisions (2026-12-08): a prompt waits for a busy session, a deleted session is replaced and its conversation continues, a prompt that runs more than 24 times a day is warned about, a schedule can be paused, and a bound session is not deleted without a warning. Prompt schedules get no grants (a prompt is typed into a session that has its own permissions).

## Delivering a prompt

The module is `services/prompt-delivery.js` (`createPromptDelivery`; no database, no terminals of its own). It works on the engine that holds the session, over the sessions adapter of `routes/terminal.js` (`deliverySessions`) or a fake in the tests. The firing (`fireDue`, "Firing" in attention-schedules.md) and Send now call `beginDelivery` in `services/attention.js`, which starts one delivery for the item. The steps, in order:

1. **The task.** A task that is deleted fails the run (`task_gone`), an archived one too (`task_archived`). The item becomes Needs you with that reason. Nothing is rebound to another task.
2. **The terminal.** `inspect(task, terminal)` says `gone`, `stopped`, `busy` or `idle`.
   - *Gone* (the terminal was deleted): the order carries the conversation id the item last saw (`agent_session`, kept from the last delivery). When that Claude conversation still exists, a NEW terminal of the same task is made and starts `claude --resume <id>` (`startupCommand('claude', id)`). When it is gone, a new Claude session is started and the prompt is typed with this line in front: `(The earlier conversation could not be resumed; this is a new conversation.)` and a blank line. A shell terminal that is gone fails with `not_found`.
   - *Rebind*: `then_action.terminal_id` is updated to the new terminal, the event `prompt_rebound { from_terminal, to_terminal, resumed }` is written, and the rules of "Browser rules move" below follow. The title of the new session is the old one.
   - *Stopped* (an agent terminal that is not running): it is started again (its reopen command resumes the conversation, so its id stays). A stopped shell fails with `not_running`.
3. **The wait.** A busy session is checked every 30 seconds, and at once when the sessions adapter reports activity, until it is idle, at most `then_action.busy_wait_min` minutes (0 to 240, default 30; 0 means do not wait: the run fails with `busy` at once, as before). A session that was just started or resumed gets at least 3 minutes, even when the wait is shorter, so the agent can get ready. A wait ends as `busy_timeout` (Needs you: "The session stayed busy for N min; the prompt was not sent at HH:mm").
   - **Claude's input box.** A Claude terminal counts as idle only while its empty input box is at rest on the server's screen (the same for 1.5 s, whatever else draws; `promptState` of `routes/terminal.js` with `lib/claude-screen.js`; "Continuing an interrupted turn" in terminals.md): at a question of its start ("Trust this folder?") or in a menu the text's Enter would answer it. Such a session is looked at every second; past the limit, or with a wait of 0, the run fails as `not_ready` ("The session was not ready for input at HH:mm; the prompt was not sent"). A wait for the box longer than 20 s is logged at debug level (the kind of screen and the time, never its content). The same state answers Send now, a browser workflow's run and a linked engine's request; a rename waits for the box too, and a reply from the desktop window is refused (`TERMINAL_NOT_READY`). A shell terminal is as before. Keys the person types on a page are not checked. Folders are never trusted for the person.
4. **Typing.** The prompt is typed and sent; the conversation id is read again (a `/clear` or a fork can change it) and kept for the next time.

The outcome is a normal run record ("Run records"): `sent`, or a failure with its reason. While the wait lasts, the record has the outcome `waiting` and the item has `wait_until` (the deadline, ISO UTC) and, in the run's `delivery` column, `{ until, terminal_id, rebound_from?, resumed?, remote_run_id? }`. The item is Working with the line "Waiting for the session to be idle (up to HH:mm)".

- **A wait survives a restart.** At start, `recoverPrompts` reads every run that is still `waiting`, and starts its delivery again with the saved deadline (`wait_until_ms`) and the rebind it had made. A remote wait looks the run of the other engine up by `remote_run_id`.
- **One wait per item.** A new firing while a wait is open is skipped (the run record says "Skipped: the last prompt is still waiting for its session"; no second prompt). Run now answers 409 `PROMPT_WAITING`. `POST /api/attention/:id/stop-waiting` ends the wait (409 `NOT_WAITING` when none): the run fails with `cancelled` ("Waiting was stopped at HH:mm; the prompt was not sent") and the item is Needs you. The page offers Stop waiting on the row and in the edit view.
- **Other callers.** `tcli session send` ("tcli session" in [tcli.md](tcli.md)) delivers its messages with the same module and the same prompt host. For it the order may carry `open: false` (`--no-open`): a terminal that is gone or stopped is not opened and the delivery fails with `not_open` (`cleanStart` of the prompt host and `remotePrompts().deliver` pass it on). Every result carries `started: true` when a stopped terminal was started again (the prompt host's view and the main engine's end pass it on). Scheduled prompts send neither and behave as before.
- **The old path stays.** An adapter without `deliver` (and an idle local session) keeps the one-step behaviour of "Firing", so nothing that worked before changes.

## Another engine

With the tasks on the main engine a prompt for a session of another engine is delivered by that engine, so it can wait and rebind where the terminals are. The engine API (scope `engine:admin`, capability `attention:prompt-delivery` in `/v1/info`):

- `POST /v1/attention/prompt-runs { task_id, terminal_id, text, agent_session?, busy_wait_min?, title?, wait_until_ms?, rebound? }` starts a delivery → `{ id }` (a run kept in memory for 6 hours by `services/attention-prompt-host.js`).
- `GET /v1/attention/prompt-runs/:id?wait=20` long-polls (at most 25 seconds) and answers `{ id, state: 'waiting' | 'sent' | 'failed' | 'cancelled', reason?, terminal_id, rebound, rebound_from, resumed, agent_session, wait_until }`; `404` for an unknown id.
- `DELETE /v1/attention/prompt-runs/:id` cancels it.

The main engine follows the run with the long poll, writes the progress (`wait_until`, a new terminal) into the item and its run record, and finishes it like a local delivery. When the other engine is offline at the firing, the run fails "<engine> is offline" as before. **An engine without the capability** keeps the old immediate send (`POST /v1/attention/sessions/:task/:terminal/prompt`): a busy session fails at once, and the record says "<engine> needs an update to wait for a busy session".

## Browser rules move

A prompt schedule has no grants, but a session can have browser rules (`services/browser-approvals.js`, keyed `<instance>|<task>|<terminal>`). A rebind moves them with `moveSession(oldKey, newKey)`, so the new session is allowed what the deleted one was. The rules of other sessions are not touched.

## The frequency warning

A prompt that runs more than 24 times a day costs tokens and makes the conversation compact its context again and again. `runsPerDay(schedule)` (pure, in `services/attention-schedule.js`, which the page bundles so both agree) counts the runs of an ordinary day: every N minutes is `1440 / N`, every N hours is `24 / N`, a daily rule with a time is 1; weekly and longer rules are fewer. **Every 60 minutes is 24 a day and does not warn**; 59 minutes is 25 and does.

- Saving (add, update, Send now of a changed item) answers the item as always, plus `warnings: [{ code: 'PROMPT_FREQUENT', runs_per_day, message }]`. The warning is never stored. The message: "This prompt runs N times a day. Each run is a model turn that uses tokens, and frequent runs make the conversation compact its context again and again. A script schedule may suit better."
- **The CLI** prints each warning on stderr as `t-attention: warning: <message>`; the exit code stays 0.
- **The acknowledgement** is `then_action.frequency_ack_at` (ISO time). Only a person sets it: the page, or a CLI token made in Settings. An agent's terminal token that sends it gets 403 `FREQUENCY_ACK_NEEDS_PERSON`. It is cleared when the number of runs a day changes (a new rule needs a new acknowledgement), and kept when only the text changes.
- **The page**: under the rule a live line (the same message) appears as soon as the form describes a frequent prompt. Save then asks "This prompt runs often" with the message and **Cancel** / **Save anyway**; Save anyway saves with the acknowledgement. Rows of a frequent prompt have a warning mark (the Ant Design `warning` icon, with `aria-label`, `title` and a tooltip carrying the message). A frequent prompt that nobody acknowledged (saved from the CLI) shows a notice in the edit view with **I understand**, which sends only the acknowledgement. A saved acknowledgement of the same runs a day skips the question.
- **The wait** is a field of the form (`#h5-attention-then-wait`, "Wait for a busy session (minutes)", default 30, 0 to 240); it is sent only when it is not the default or was set, and only for an engine that lists `attention:prompt-delivery`. The CLI flag is `--wait-min <0..240>` (with `--prompt`).

## Pause

A schedule can be paused without losing its rule. Columns: `paused_at` (ISO UTC) on `attention_items`; while it is set, `next_at` is NULL and `schedule_state` is `paused` (a due item keeps `due`). Nothing fires, and the timer ignores it.

- `POST /api/attention/:id/pause { reason? }` (also `/v1`, the copies `POST /copies/:owner/:id/pause`, and the proxy `POST /api/remote-servers/:id/attention/:itemId/pause`; capability `attention:pause`, 501 `ATTENTION_PAUSE_UNSUPPORTED` from the proxy for an older engine). Pausing a paused item changes nothing. Event `schedule_paused { reason?, next_at? }`.
- `POST …/:id/resume`: the next time is computed **from now**, so the times missed while paused are not fired. Event `schedule_resumed { next_at }`. **Any token may pause; resuming a schedule that runs a script is person-only** (403 `SCRIPT_NEEDS_PERSON` for a terminal token, also one that may set and run scripts: a pause may be the person stopping an agent's script).
- The CLI: `t-attention pause <id> [--reason T]` and `t-attention resume <id>`.
- The page: Pause or Resume in the actions of a Scheduled or Recurring row and in the edit view (the page has no per-item menu; the row actions are where Stop waiting is too), and the row line says `Paused`. A paused item is listed in Scheduled or Recurring after the ones with a next time.
- The macOS widget shows a paused item without a schedule state (a known limit); a paused item is not counted as waiting.

## Deleting a session

A prompt schedule would otherwise lose its session without a word, so the page asks before it deletes one. `GET /api/attention/bound?sessions=<instance>|<task>|<terminal>,…&tasks=<instance>|<task>,…` answers `{ items: [{ id, title, next_at, schedule_text, paused }] }` for the prompt schedules bound to those sessions or to any session of those tasks (up to 200 keys). Capability `attention:bound`; every token may read it. It goes to the main engine when there is one, and `GET /api/remote-servers/:id/attention/bound` asks another engine (501 `ATTENTION_BOUND_UNSUPPORTED` from an older one, taken as none).

The page (`public/js/h5.js` `boundGate`, the pure rules in `scripts/h5-shell/bound-schedules.mjs`) asks before a **session delete** and before a **task delete or archive**, in the same dialog as every confirmation (`ui.confirm`, with the extra button `extraLabel`). It waits at most 3 seconds.

| Answer | What the person sees |
| --- | --- |
| Items | Title "Delete this session?" (or "Delete this task?", "Archive this task?"), the session or task, the text "These scheduled tasks send prompts to this session. After it is deleted they continue the same conversation in a new session." (for a task: "...they cannot be sent and each needs you at its next time."), one line per item (`<title> · <next time>` or `· Paused`), and the buttons **Cancel**, **Pause them and delete** (or archive) and **Delete** in the error colour. |
| None | No question: the delete or archive goes on as before. |
| Failed or late | "Could not check the scheduled tasks bound to this session." (or "…this task.") with **Cancel** and **Delete**. A check that failed is never taken as none, and the pause is not offered. |

"Pause them and delete" pauses each item that is not paused (`POST …/:id/pause { reason: 'Its session was deleted' }`, through the attention base of the item's engine), then deletes. **Undo does not resume them**: the notice says "Session deleted. Its scheduled tasks stay paused; Undo does not resume them." A pause that fails is told and the delete goes on.

**A delete outside the page** (the delete after the Undo time, tcli, another engine, a task removed elsewhere): the engine that holds the session tells the main engine (`POST /session-deleted { instance, task_id, terminal_id }`, capability `attention:bound`), which writes the event `bound_session_deleted { terminal }` on each bound schedule. Nothing is rebound then; the next firing rebinds ("Delivering a prompt").

## Tests

`test/prompt-delivery.test.js` (the delivery with fake sessions), `test/attention-prompt-schedules.test.js` (real terminals and a fake agent: idle, busy, timeout, restart, a deleted terminal resumed with `--resume <id>`, a conversation that is gone, a stopped terminal, a task deleted or archived, the browser rules, the frequency rule, pause, bound), `test/attention-main.test.js` (another engine over HTTP and an old engine), `test/attention-schedule-http.test.js`, `test/attention-cli.test.js`, `test/bound-schedules.test.js`, the page model tests, and the browser scripts `scripts/test-h5-attention-prompt-browser.cjs` and `scripts/test-h5-attention-bound-delete-browser.cjs`. Not covered by a test: a real Claude session (the agent is a fake).
