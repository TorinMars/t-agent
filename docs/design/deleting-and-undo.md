# Deleting and undo

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Deleting with Undo: the rule (Undo for what can be put back, a question only for what cannot), every destructive action of the page and what it does now, the one server mechanism (the table `undo_deletes`: delete at once, the exact record kept for 5 minutes, restore as a newer change, the lazy purge), the routes of each kind, syncs, engines and versions, the page helper `undoable-delete.mjs`.

## The rule

The user's request of 2026-12-10, after a review of Apple's guidance: prefer Undo to a confirmation, and confirm only what cannot be recovered.

- **Undo instead of a question** when the thing can be put back exactly as it was, on every device, within the window. The deletion runs at once, the record leaves every list, and a feedback capsule says what happened ("Chat deleted") with **Undo** for `UNDO_MS` (8 s, the time of every capsule with an action; the pointer, a finger or the keyboard focus on the capsule holds it).
- **The question stays** when the effect leaves this system or cannot be restored: revoking a token, a pairing, a link or a script's permissions; clearing a secret key; removing hooks from another program's settings; deleting files on disk; ending processes; clearing measured data (time, usage); signing out; anything that deletes on every device by a fan-out an offline engine would miss. A question asks before an action whose effect is final, and names it.
- Leaving the page or closing the app never cancels a deletion: it happened on the engine already, only the capsule is lost.

## Every destructive action

| Action | Where | Now | Why |
| --- | --- | --- | --- |
| Delete a Learn chat | `LearnChat.jsx` | Undo (kind `learn-chat`) | The chat and its messages are kept; the restore is newer than the tombstone on every engine. It comes back at the top of the list (its last change is the restore). |
| Delete a T-Attention task without sub-tasks and without a script | the edit view (`AttentionDialogs.jsx`) | Undo (kind `attention-task`) | The same id, fields, place among its siblings, parent, timeline, run records and old ids come back. |
| Delete a T-Attention task with sub-tasks | the edit view | Question | It asks a real question: move the sub-tasks up or delete them too. |
| Delete a T-Attention task with a script | the edit view | Question | The delete revokes the script's permissions (its schedule grant), which cannot be put back as they were. |
| Delete a copy of a task while its owner is offline | the edit view | Question | The delete waits in the copies' queue for the owner; nothing can keep it there. |
| Unpin an app, pin one onto a full place, turn an app off | All apps and the result menu of the search bar (`AllApps.jsx`, `CommandBar.jsx`, `apps-actions.mjs`) | Undo (no engine record: the capsule's Undo reads the pins again and puts the old order back; turning off keeps the app's data and its pin, so Undo only turns it on) | The pins are a list in the shared page state and the on state a shared setting, so nothing is lost: a pin that was replaced or removed comes back in its old place. A capsule that waited past its Undo time cannot be undone; the app is turned on or pinned again from its tile. |
| Remove an assignee | the command box of T-Attention (`AttentionAssignees.jsx`) | Undo (no engine record: the DELETE is sent when the Undo time ends) | The server has no restore route, so nothing is deleted while Undo is offered; "The page" in [attention-assignees.md](attention-assignees.md). Its tasks stay. |
| Remove a connection that is not a service link | Settings › Devices (`Engines.jsx`) | Undo (kind `connection`) | The row (address, name, encrypted token) comes back with its id. |
| Unlink a service link, remove a revoked link | `ServiceLinks.jsx` | Question | Unlinking revokes the link's tokens on both sides. |
| Delete a memory (a note, an event, a digest) | Settings › Usage data › Memories (`UsageMemories.jsx`) | Undo (kind `memory`; before: a delete the page held back for 6 s) | The row comes back with its text, time, task and privacy flag, newer than its tombstone on every engine. |
| Clear memories | the same tab | Undo (kind `memories`) | Every row comes back, newer than the clear mark. Only the rows this engine had: a memory that reached it after the clear (written elsewhere before it) stays cleared. |
| Clear time data, clear usage data | the Time and Buttons tabs | Question | Measured data: large, merged by revision across engines; a restore would not be exact and cheap. |
| Delete a session | the session menu (`h5.js`) | Undo (its own mechanism, `services/terminal-delete-later.js`) | The process cannot be brought back, so the session is only hidden while marked and deleted at the deadline ("Delete with Undo" in [terminals.md](terminals.md)). |
| Restart a session | the session menu | Question | Ends the process and clears its history. |
| Delete a task, delete an archived task | `TaskDialogs.jsx` | Question | Ends every session of the task and may delete its folder on disk. |
| Delete a mind map | the Mind maps list (`scripts/mindmap/app.js`) | Question (follow-up) | The map file moves to `trash/` and a tombstone with its version vector travels; a restore needs a version that dominates the tombstone on every engine (the main engine and the copies). |
| Delete a topic of a mind map | the editor | No question; the editor's own Undo (Mod+Z) | |
| Remove a picture of a mind map topic | the editor | No question; the editor's own Undo (Mod+Z) | Part of the map's edit history. |
| Delete a prototype | the viewer's More menu (`Prototypes.jsx`) | Question (follow-up: Undo) | The folder moves to `trash/` on the engine that keeps prototypes, so it could come back, but nothing restores it yet: there is no restore route, and the delete is forwarded to the main engine, where an Undo needs a kind of its own (a snapshot of large screens and versions, or a move back out of `trash/`). Until then the question stays and says it cannot be undone. |
| Resolve a comment of a prototype | the comments panel | No question | Not a deletion: the comment moves to Resolved, and Reopen puts it back. |
| Delete a browser workflow on every device | `BrowserWorkflows.jsx` | Question (follow-up) | Deleted on every engine through the settings sync; a restore would need a tombstone rule there. |
| Delete a site library entry | `BrowserSites.jsx` | No question (as before; follow-up: Undo) | |
| Remove a browser (its pairing) | `BrowserExtSettings.jsx` | Question | Revokes the browser's token. |
| Revoke a CLI token, a remote access pairing, a script's permissions | `AttentionSettings.jsx`, `RemoteAccess.jsx`, `AttentionGrant.jsx` | Question | Programs that use them stop at once. |
| Remove the T-Attention hooks | `PluginSettings.jsx` | Question | Changes Claude's settings file, another program's. |
| Delete the translation, upload or voice settings; clear a backend key or the Coding Plan key; remove the Bailian key or a plugin's saved secret | the Settings pages | Question (the plugin secret and the Bailian key: a button inside the form, as before) | Secret keys: a key that is gone is not kept anywhere. |
| Remove a plugin (on this device or on every device), unlink a local plugin | `MarketDialogs.jsx`, `PluginPage.jsx` | Question | Deletes files on disk. |
| Remove a passkey | `Passkeys.jsx` | Question | A credential that cannot be made again without the device. |
| Sign out a device, forget a device | Access log (`AccessLog.jsx`) | Question | Signing out ends its sessions; forgetting drops the device's record of the access log (measured data). |
| Log out of Telegram | `NotifierSettings.jsx` | Question | Ends the session at Telegram. |
| Remove a VPN subscription (Android app) | `VpnActivity.kt` | Question | Its address carries a token. |
| Discard changes (Settings cards, shared rules, the T-Attention edit view) | `unsaved-cards.mjs`, `SharedRules.jsx`, the edit view | Question | Not a deletion: the draft is the form's state, and keeping drafts is another feature. "Keep editing" is the safe answer. |
| Stop here? (a Learn practice) | `Learn.jsx` | Question | Not a deletion: it ends the series. |
| Clear the Recent list, remove from Recent, move a calendar event, done / skip / Later / reject of a T-Attention task, a coach note or proposal | | Undo (each its own, older) | See "The older undos" below. |

## The server: one mechanism

`services/undo-deletes.js`; the table `undo_deletes` (`db/schema.sql`; no schema generation, an older version leaves the table alone).

- **Delete at once, keep the record.** A recoverable kind is deleted through its store's own delete, so every list, page push and sync sees an ordinary delete (the tombstone or the missing row the store already makes): it is hidden everywhere without a filter in any query. In the same transaction the exact record as it was (its row, its children, their order and links) is kept as a JSON snapshot in `undo_deletes` (`kind`, `ref`, `snapshot`, `deleted_at`, `expires_at`, `by`), one row per record (deleting it again replaces the row). This differs from a `deleted_at` mark on every record on purpose: no store, query or merge rule changes, and a sync that does not know the mechanism still carries the delete.
- **Restore.** `restore(kind, ref)` reads the snapshot and gives it to the kind's adapter (`register(kind, { restore, after })`), which writes it back as a change that is newer than the delete, in one transaction with the removal of the snapshot; `after` then publishes it (the page push, the sync's change hook). A record that is live again already (restored on another engine, or written there meanwhile) is left as it is (`restored: false`). Rows are written back with plain `INSERT`s; what could be in the way (a unique key taken meanwhile) is checked by the adapter.
- **The window.** `WINDOW_MS` is 5 minutes: much longer than the capsule, so an Undo of a capsule that was held is still in time and a slow link does not lose it. Past it the restore answers 410 `UNDO_EXPIRED`; without a snapshot 404 `DELETE_NOT_UNDOABLE`.
- **The purge.** Lazy: every keep and every restore drops the rows past their time; the start of the server drops them (`resume`, called in `server.js` after the terminals' pending deletes); and one timer, armed only while a snapshot waits, at the earliest end, drops the last ones (no timer while nothing waits). A restart never brings a record back (it was deleted before) and never loses an Undo that is still in time (the snapshot is in the database).
- **Routes.** Each kind has two routes beside its old delete: `POST …/undoable-delete` (→ the store's answer with `undo: { kind, deleted_at, expires_at, window_ms }`) and `POST …/undo-delete` (→ `{ restored, … }`). They ride the forwarding the kind already has (the main engine's link for T-Attention and Learn, the proxy of a linked engine), so a record that lives on another engine is deleted and restored there. A route that cannot keep the record answers 409 `DELETE_UNDO_UNSUPPORTED` (with a `reason` where there is one) and deletes nothing.

| Kind | Delete | Undo | Restores | Refused (409) when |
| --- | --- | --- | --- | --- |
| `memory` | `POST /api/memories/:uid/undoable-delete` | `POST /api/memories/:uid/undo-delete` | the row with its `at`, text, task, session, privacy; `updated_at` newer than the tombstone | a company computer hands its data over |
| `memories` | `POST /api/usage-time/undoable-clear?table=memories` | `POST /api/usage-time/undo-clear?table=memories` | every row that was live, newer than the clear mark (the mark stays; it only takes rows up to its own time) | the same |
| `learn-chat` | `POST /api/learn/chats/:uid/undoable-delete` | `POST /api/learn/chats/:uid/undo-delete` | the chat row and its messages; `updated_at` is the restore's time (a chat is deleted while its tombstone is newer than its last change) | a company computer keeps only a cache; an answer is being written in it |
| `attention-task` | `POST /api/attention/:id/undoable-delete` (`/v1/attention/:id/…`, `/api/remote-servers/:id/attention/:itemId/…`) | `…/undo-delete` | the row (id, place, parent; a parent gone meanwhile makes it top-level; an `external_ref` taken meanwhile is dropped), its events, run records and old ids; published as `created` with `previous` the same item, so no notifier announces it | sub-tasks (`reason: 'subtasks'`), a script (`'script'`), earlier writes waiting in the outbox of a non-main engine (`'waiting'`), a linked owner that is offline or does not list the kind (`'offline'`, `'older'`) |
| `connection` | `POST /api/remote-servers/:id/undoable-delete` | `POST /api/remote-servers/:id/undo-delete` | the row with its id, address, name and encrypted token (nothing when the same address was added again) | a service link (`reason: 'link'`) |

### Linked engines, syncs and versions

- **Syncs and the merge rule.** A restore is an ordinary newer change, so every sync carries it with the rule it already has: memories by `updated_at` (the newer wins, a tombstone wins a tie), Learn chats by the clock of the last change against the clock of the tombstone, T-Attention tasks are on one engine (the main engine; the copies follow its change feed). So a restore after a delete wins within the window on every engine, and an engine that was offline gets the delete and the restore together when it comes back. Two devices deleting and restoring at the same time lose nothing that is newer: a restore never overwrites a record that is live again, and a newer edit made elsewhere wins over both the tombstone and an older restore.
- **Capabilities.** `/v1/info` lists `delete:undo` and `delete:undo:<kind>` for `attention-task`, `learn-chat`, `memory`, `memories` and `connection`. The proxy of a linked engine checks `delete:undo:attention-task` before it forwards and refuses with 409 otherwise.
- **Older engines.** An engine that is too old has no `undoable-delete` route: it answers 404 (its router, or the main engine's `PERSONAL_HOME_NOT_ALLOWED`) and deletes nothing. The page takes 409 `DELETE_UNDO_UNSUPPORTED`, a 404 without a code of the kind, 405 and 501 as "ask": it shows the question it showed before and sends the plain delete. It never shows an Undo that cannot work, and never deletes for good what it offered to undo.
- **Offline.** As before: a delete of a task whose owner is offline asks and queues the plain delete; an Undo while the engine that keeps the record is offline fails with its error ("Could not undo: …").

### The API for the CLI and older pages

`DELETE` stays what it was: final, with no snapshot (`tcli`, `t-attention delete`, older pages). The CLI's rules ("delete for good, needs `--yes`") are unchanged; it does not use the undoable routes.

## The page

`scripts/h5-shell/undoable-delete.mjs` (`createUndoableDeletes`, `UNDO_MS`, `askInstead`; one instance as `ui.undoableDelete` in `entry.jsx`). `run({ text, remove, restore, gone, fallback })`: `remove` is the undoable request; its answer's `undo` shows the capsule `text` with Undo (`ms: UNDO_MS`); `gone` updates the page at once (the lists of other devices change through the events they already listen to: the T-Attention stream, the Learn and usage pushes); Undo calls `restore`, which sends `…/undo-delete` and puts the record back on the page. `fallback` is used when the engine refuses (409 `DELETE_UNDO_UNSUPPORTED`) or does not know the route (`askInstead`: 404 other than "the record is gone", 405, 501): `{ open() }` opens the part's own question dialog, which sends the plain delete (the Learn chat, the T-Attention edit view, Clear memories, a connection), and `{ question, remove, done }` asks through the one confirm dialog, then sends the plain delete and shows the success capsule `done` (a memory). The T-Attention edit view goes straight to its question for a task with sub-tasks, a script or a copy, and for an engine whose capabilities lack `delete:undo:attention-task` (`undoOn`).

- **Several deletions while a capsule shows** are one group: the capsule says "2 deleted" (the newest replaces the older capsule, as feedback does) and Undo puts every one back, newest first. A group ends with its capsule.
- **Holding the capsule.** A capsule with an action stays while the pointer is over it or the keyboard focus is in it, and while a finger rests on it (`Notice.jsx`), as the cards of a computer do. Its action is a real button (`.h5-notice-action-button`), reachable with Tab, and the capsule is a polite `status`, announced once.
- **Failures.** A failed Undo is an error capsule "Could not undo: <reason>" (`The delete can no longer be undone` for 404 / 410).

### The older undos

- **Moved onto the shared constant**: the memory's Undo (`UsageMemories.jsx`, which now uses the server mechanism instead of holding the delete back in the page) uses `UNDO_MS` of `undoable-delete.mjs`.
- **Left as they are** (follow-ups): the session delete (`h5.js`, its own server mark because the process must stay alive while marked; the same 8 s), the Recent list (shared page state with its own clear mark), the calendar move and done / skip / Later / reject of T-Attention (a PATCH or `/restore` of the task's earlier state, not a deletion), the Learn coach's notes and proposals (their own server tokens with a 10 s window).

## What two devices must prove

See "Deleting with Undo instead of a question" in [docs/HANDOFF-archive.md](../HANDOFF-archive.md).

Tests: `test/undo-deletes.test.js` (the store, memories, Clear, T-Attention tasks, the routes, two engines crossing, a restart), `test/learn-chat.test.js` (a chat deleted and restored across two engines), `test/undoable-delete.test.js` (the page helper), `scripts/test-h5-notices-browser.cjs` (the capsule held by a finger, the pointer and the focus), the browser scripts of the flows: `scripts/test-h5-learn-chat-browser.cjs` (the chat, and the question of an engine that refuses), `scripts/test-h5-attention-edit-browser.cjs` (a task, put back in its place), `scripts/test-h5-phase2-browser.cjs` (a connection), `scripts/test-h5-usage-time-browser.cjs` (a memory and Clear) and `scripts/test-h5-usage-time-e2e-browser.cjs` (Clear and Undo on the real server, checked in its database).
