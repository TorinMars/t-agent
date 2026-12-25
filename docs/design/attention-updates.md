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

An item with no agent session behind it (no `context.tagent` and no session) has done "Mark as done" where the table says handled.

Actions: `open_session`, `open_link`, `reply`; `handled` (waiting_user -> working); `confirm` (review -> done); `send_back` (review sent back, the client asks for the reason); `done`; `later` (snooze); `security` (the client opens the sign-in settings); `sessions` (the client opens the list of interrupted sessions). Marking a sign-in item done confirms that device ("It was me" in Settings), also for a task on a main engine.

## The Mac window

`widgets/macos/PartH-Calm.swift`, checks in `PartH-CalmTest.swift`; the rest of the window is in [attention-desktop-window.md](attention-desktop-window.md).

- **Quiet notice**: no bubble and no sound; the next tick comes at once. An `urgent` one and one without the new keys show as before.
- **Ask bubble** (280 pt, the height follows): the status dot, the ask's label and " · " with the sender; the title in bold (two lines); the ask's text (four lines, all of it as tooltip and accessibility value); the detail (a command in the monospaced font on a darker rounded block, two lines; other detail one muted line); the buttons in the ask's order, three at most, the rest under "More". One is primary: accent-filled and pressed by Return (the window fills it itself, since AppKit greys its own default button in a window that is not key); the others are borderless text, `danger` red, `quiet` secondary. It closes after `seconds` as before. The bubble and the rows use the item's `ask` from the list; a notice newer than the list shows its own `ask` without buttons until the list has the item. A due reminder's own notice takes the item's `reminder` ask.
- **Action ids**: `done` is `PATCH /items/:key {status: 'done'}`; `later` offers 10 minutes, 1 hour and tomorrow 09:00 (the bubble stays until a choice) and calls `/later`; `confirm`, `send_back` (Reject; no reason field) and `handled` call their routes; `open_session` and `open_link` are Open session and Open link; `reply` opens the reply field; `security` and `sessions` open the item on the page (`open-item`). An unknown id is left out; an ask without a known one is ignored.
- **Needs you rows with an ask**: the ask's label and text in the label colour (two lines), then text buttons instead of the icons, the primary first; a prompt not sent or a script that failed keeps Send now or Run again, first and primary. The row menu and the accessibility actions keep every action. Other rows keep their icons.
- **Updates** (only when the tick has `updates`; hidden while searching), under the task sections: the unread count, "Mark all read", up to six one-line rows (dot while unread, time or date, sender, title, start of the text; the whole text as tooltip). A click opens a row in place (eight lines, then it scrolls; "Open link") and marks it read (`updates/read {ids}`; the button sends `{all: true}`). `offline`: a note, and nothing is written. None: "No updates yet."
- **Line**: a fourth segment at the bottom, system blue while something is unread; the bar is then 54 pt, centred in the same 16 x 64 pt window, so the pointer logic and the places beside it do not change.
- **An older T-Agent**: the bubble for every notice, icon buttons, no Updates section, three segments.

## The Android app

The app tells the two apart on the phone ("Notifications" in [android-app.md](android-app.md)).

- **A quiet notice** (`quiet: true`) goes to the channel "Agent updates" (low importance: no sound, no pop-up, no vibration), in one group with a summary "Updates" (the count and the newest titles). A tap opens `/?openAttention=updates`.
- **A notice with an ask** says the kind, the ask's text and a command, and has up to three buttons, the primary one first. The words are the app's resources, by kind and action id.
- **The long poll** of an app that knows this carries `quiet=1`. A poll without it (an older app) is never handed a quiet notice and is not woken by one; its `seq` moves past it. The message is in the updates list all the same. The notifier answers `skipped`, `the app is older`, when no connected app takes quiet notices, and the recent list and `tcli notify` show it (also when the message was relayed to the phone's engine).
- **The action route** (the plugin's own, behind the login and same-origin rule of the poll, `routes/android-notices.js`): `POST /api/attention/plugins/android/items/:key/act` `{ action: 'confirm' | 'handled' | 'done' }` -> the item. `key` is `local:<id>` or `remote:<row>:<id>`. The changes are the window's: `confirm` review -> done; `handled` waiting_user -> working, noted "Handled"; `done` waiting_user or a due reminder -> done. Errors `{ error, message }`: 400 another action, 404 an unknown item or device, 409 `WRONG_STATUS`.
- **A notice relayed from a linked engine** keeps the key `<device name>:<id>` for its notification. It also carries `act_key` (`local:<id>` or `remote:<row>:<id>`, the key this engine's window gives the item), and the background buttons act by it; an older app ignores the field. What a tap and the other buttons open is its `target` (the item's absolute link, else `/`). Without `act_key` (the engine cannot name the item) every button opens the app.
