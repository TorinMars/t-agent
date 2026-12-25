# T-Attention: updates and the ask

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

T-Attention tells two things apart. An **update** is a message of an agent session (`tcli notify`): it is kept in a list and does not interrupt. What **needs the person** is an item, and it says what it asks. Sending and delivery: "Updates that do not interrupt" in [attention-notifiers.md](attention-notifiers.md).

## The store

`services/attention-updates.js`, table `attention_updates` (`id`, `uid` unique, made by the engine that took the message, `at`, `title`, `text`, `sender` JSON `{ instance_id, engine_name, task_id, terminal_id, name }` with no page-relative key, `link`, `level` `update` | `urgent`, `read_at`). The same sender, title and text within 60 s is stored once. Rows older than 7 days, and all but the newest 500, are deleted when a row is added and at start.

**Main engine.** With a main engine marked the list lives only there (personal home feature `attention-updates`, capability `attention:updates`, routes `GET /attention-updates`, `POST /attention-updates/read`, `POST /attention-updates/add`). A message made while it cannot be reached waits in the outbox; a read or a read mark then answers 503 `ATTENTION_MAIN_OFFLINE`. Rows kept before the main engine was marked are handed over. With a main engine of an older version every engine keeps its own list.

## Routes

Same authentication as the other `/api/attention` routes. There is no delete.

- `GET /api/attention/updates?limit=<1..200, default 100>&before=<id>` -> `{ updates: [{ id, at, title, text, from: { name, instance_id, engine_name, task_id, terminal_id }, link, level, read }], unread, total }`, newest first by `id`. `from.name` is the "From ..." line. Bad `limit` or `before`: 400 `VALIDATION_FAILED`.
- `POST /api/attention/updates/read` `{ ids: [...] }` (at most 500) or `{ all: true }` -> `{ unread }`. Unknown ids are ignored.

The window has `updates` in its tick and `POST /api/attention/widget/updates/read`.

**How a client learns of a change.** `GET /api/attention/stream` sends `event: change` with `{ kind: 'updates', unread }` (no item); the client reads the list again. On an engine that goes through the main engine the change comes from the main engine's feed. The window reads `updates` with each tick.

## The ask

`lib/attention-ask.mjs` (no imports, used by the server and the page): `askOf(item, { session: { open, live } })` -> `null` or `{ kind, label, text, detail, detail_kind, actions: [{ id, label, primary?, tone?: 'danger' | 'quiet' }] }`. `text` is never empty (at most 500 characters), `detail` at most 1000, both null-or-cleaned. Without `session` the session actions are left out. `cleanAsk` checks an ask received from a linked engine.

The first kind that fits:

| kind (label) | when | text | actions (first is primary unless said) |
|---|---|---|---|
| `reminder` (Reminder) | todo, `schedule_state` due | first line of notes, else "It is time." | done "Mark as done", later "Later" |
| `review` (Check and confirm) | review | reason, else "Finished. Check it and confirm."; detail: the result when it differs | confirm, send_back, open_session (quiet), else open_link (quiet) |
| `signin` (Sign-in check) | waiting, source access-log | "Was it you? If not, sign that device out." | done "It was me", security "Not me" (danger) |
| `restart` (Interrupted sessions) | waiting, source restart | reason, else "A restart interrupted sessions." | sessions "Show sessions", done (quiet) |
| `error` (Stopped with an error) | waiting, pending kind error | pending text, else reason | open_session, handled (quiet; primary without a session) |
| `permission` (Permission) | waiting, pending kind permission | pending text, else reason, else "It asks for a permission."; detail: the command (`detail_kind` `command`) | open_session, reply (when live), handled (quiet) |
| `question` (Question) | any other waiting | pending text, else reason, else "Open it to see what it asks." | as permission; without a session: open_link, else handled |

A waiting item whose scheduled prompt was not sent or whose scheduled script failed (`schedule_state` due, `then_action` of kind `prompt` or `script`) is an `error` too, with the reason as its text and the error row's actions.

An item with no agent session behind it (no `context.tagent` and no session) has done "Mark as done" where the table says handled.

Actions: `open_session`, `open_link`, `reply`; `handled` (waiting_user -> working); `confirm` (review -> done); `send_back` (review sent back, the client asks for the reason); `done`; `later` (snooze); `security` (the client opens the sign-in settings); `sessions` (the client opens the list of interrupted sessions). Marking a sign-in item done confirms that device ("It was me" in Settings), also for a task on a main engine.

## The page

**The ask on a row.** A row that waits for the person is drawn by `AskCard.jsx` in the Needs you sheet and in the Needs you group of the T-Attention list: line 1 is the kind as a small outlined label (review: info colour; every other kind: warning colour), the engine tag, the title (one line, the whole title in `title`), then small facts (parent, frequency, priority, due date, the source when there is no session), the session chip and the time; under `theme.ask.narrow` (520px of the card: a phone, the side sheet) the title takes a line of its own. Then the whole `text` (up to 4 lines), the `detail` when there is one (a command in the terminal's font on a darker block, else dim lines; at most 2, the whole in `title`), what else the row says (schedule, waiting, queued or dropped changes) and the buttons. Its numbers are `theme.ask`. A click on the title or the text does what a click on the row did (the list: the session, else the edit view; the sheet: the task in T-Attention). Rows without an ask (Working, To do, Done, a parent drawn in Needs you) are as before; a due reminder that is To do stays in To do with "Due now" and Later.

**Which ask** (`pageAsk`, `attention-ask-model.mjs`): with the session found (`sessionOf`), `askOf(item, { session: { open: true, live: false } })`; else the ask another engine sent (`cleanAsk(item.ask)`) without the session's actions; else `askOf(item)`. A row has no inline reply, so `reply` is never drawn. `later` is drawn only where the page's snooze can run, `open_link` only for a safe link; when the primary action was left out, the first one left is primary. Exactly one button of a row is contained. A scheduled task's retry ("Send now", "Run again") is the contained button and stands first, in the sheet too; the ask's own actions follow as text buttons (`cardButtons`). Its other buttons (Open terminal, View log, Pause, Resume, Stop waiting, Dismiss) are text buttons after them, in the list only.

**Buttons**: `open_session` and `open_link` as the row's chip and link do; `handled`, `confirm`, `done` through `useRowActions`; `send_back` ("Send back…") opens the reason dialog first, where the reason is optional, and sends the task back (the notice has Undo); `later` opens the menu of times; `security` opens Settings at "Devices and sign-ins" (this machine's); `sessions` opens the list of interrupted sessions.

**Updates** is the third view of T-Attention, after List and Calendar, with the unread count beside the word (`AttentionUpdates.jsx`; the pure part `attention-updates-model.mjs`; the requests in `attention-feed.mjs`, `state.attention.updates`). The choice is remembered like the other two (`h5-attention-view`). With a pointer a message is one 32px line (unread dot, time, sender cut at 180px, Urgent, title, first line of the text); in touch input mode two or three lines, at least 44px. A click or Enter opens it in place (the whole text, the sender and the time, "Open link"), marks it read and closes the one that was open. "Mark all read" is at the top right while something is unread; "Show older" loads the next 100. The list is read at the start (for the count and to learn whether there is a route), when the view is shown, on a `change` of kind `updates` while it is shown, and when the page or the stream comes back; the change sets the count at once. 503 `ATTENTION_MAIN_OFFLINE` shows the server's sentence with "Try again". An engine without the route (404, or 400 / 405 / 501) has no Updates entry, and a remembered choice of it shows the list.

**Links**: `?openAttention=updates` and `ui.actions.openAttention({ view: 'updates' })` open T-Attention on Updates. A task's key is `<engine>:<id>`, so it is never that word.

**The rule** is in Settings, Rules for all notifiers: "Updates from agents" (Quiet or Bubble), saved with the form's button; hidden for a server without `rules.updates`.

Tests: `test/attention-ask-page.test.js`, `test/attention-updates-page.test.js`, `scripts/test-h5-attention-updates-browser.cjs`, the ask rows in `test-h5-needs-sheet-browser.cjs`, `test-h5-attention-browser.cjs` and `test-h5-attention-dense-browser.cjs`.
