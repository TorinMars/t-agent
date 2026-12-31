# Mind map topics linked to tasks

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Mind map topics linked to T-Attention tasks: the two references, `options.tasks` and opening a map at a topic, resolving, T-Attention's side, the editor's marks and menu, the save guard, tcli, copies and exports, limits.

**Why.** A topic of a mind map can be linked to a T-Attention task (the owner's decision, 2026-12-23). The map keeps the structure and the text, T-Attention keeps the status: the linked topic shows the task's live status, the topic's menu creates, links, opens, confirms and unlinks, and the task has a way back to its topic. It works in every map; a map without links is unchanged. Nothing is moved or renamed by itself: deleting a topic leaves the task, a finished task leaves the topic where it is, and the two titles are independent after creation.

## The two references

| Reference | Where it is stored | Shape | Truth for |
|---|---|---|---|
| Topic to task | the topic's field `task` in the map's data | `{ instance, id }`: the instance id of the engine that owns the task (with a main engine, the main's) and its id there | which task a topic is linked to |
| Task to topic (the way back) | the task's `meta.mindmap` | `{ instance, map, topic, title }`: `instance` and `map` name a map as `h5-mindmap-last` does, `title` is the map's title at the time (at most 200 characters) | where "View in mind map" goes |

Status, title, result and schedule of a task are only in T-Attention. A topic holds nothing of them. Neither reference is page-relative (`local`, `remote:<n>`). The way back is not `link_url`, which stays the agent's or the person's own link. It is written by reading the task's `meta` and writing all of it back with the key set, so other keys stay; removing it leaves a `meta` that points at another topic alone.

`cleanTopic` (`scripts/mindmap/doc.mjs`, `taskLink`) keeps `task` only when it is well formed and drops anything else inside it. The rules of the way back are in `lib/map-task-link.js`.

## The page: `options.tasks`

`public/js/h5.js` mounts the mind map view with `tasks: ui.mapTasks` (`scripts/h5-shell/map-task-links.mjs`, made in `entry.jsx`).

- `available`: false when the page has no T-Attention actions; the view then hides its task actions.
- `resolve(ref)` → `{ state, item }`, at once, from what the page holds. `item`: `{ ref, title, status, customStatus, result, reason, scheduleText, nextAt, needsYou, hasSession, link }` (`link`: the task's own link when it is safe to open, else null).
- `subscribe(listener)` → a function that ends it. Called when an answer of `resolve` may have changed.
- `list()`: the open tasks the page holds (not done, failed or cancelled), newest change first.
- `create({ title, notes, map })` → `ref`: a task with status `todo` and the way back, on the engine the quick add of T-Attention creates on. Refused while the main engine is away: a task that waits to be sent has a provisional id, and a link to it would break.
- `link(ref, map)`, `unlink(ref, map)`: set and clear the way back. They reject when the task cannot be changed (also the read copy of an offline engine); the view keeps its topic link and says so.
- `open(ref)` (the task's edit view in T-Attention), `openSession(ref)` (false without a session), `confirm(ref)`, `reject(ref, reason)`: the same requests and notices with Undo as T-Attention's buttons.

**Resolving.** The states are `ok`, `loading` (a read is under way), `offline` (the owner cannot be reached or only a read copy of an away owner is known; `item` is then the copy), `missing` (the owner has no such task) and `unsupported` (the owner has no T-Attention for other engines). A task in the page's lists is matched by the owner's instance id and the id: the feed puts `owner` on each engine of `state.attention.engines`, `attention.owner` for this machine's list and `attention.main` with a main engine; a read copy names its owner itself. A task that is not listed (the lists are capped at 200, old finished tasks fall out) is read once (`GET <engine>/<id>`), at most 3 reads at a time, and the answer is kept: it is asked again when the feed reports a change of that task, when the task leaves the list, or, for `offline`, when the engines change. There is no polling.

## Opening a map at a topic

The view returned by `MindMap.mount` has `open({ instance, map, topic })`, which answers false when the map or the topic is not there. `ui.actions.openMindmap(target)` opens Mind maps through the usual layer action (closing Settings and T-Attention; with the app switched off a notice offers Turn on) and calls it; false gives the notice "This topic is no longer in the mind map". The link `?map=<instance>|<mapId>&topic=<topicId>` does the same once the services are known and is taken out of the address at once.

## T-Attention's side

A task with `meta.mindmap` has "View in mind map" in its edit view (above More; with unsaved edits it asks first) and an icon button in its row, for a task of any engine and for a read copy. A row that already has both the link button and Details has no room for a third one; its edit view has the way. Changes of `meta` are not listed in the task's history.

## The editor

The editor (`scripts/mindmap/editor.js`, `app.js`, `task-badge.mjs`) never reads the task service itself: everything goes through `options.tasks`. It never builds `task`: it stores the `ref` that `tasks.create` or the picked item gives.

- **The mark** at the end of the topic's text line (`span.mm-task`, put back after every redraw of the library on its `linkDiv` event, the lines drawn again when a topic changed size). 18px high on its own near-black pill, so it reads on every topic colour; only the states that need the eye have a word. No motion.

| Status or state | Mark | Word | Colour (`TASK_COLORS` in `editor.js`) |
| --- | --- | --- | --- |
| To do | dot | | grey (white 70%) |
| Working | dot | Working | primary blue `#90caf9` |
| Needs you (`waiting_user`) | dot, filled pill | Needs you | notice blue 800 `#1565c0`, white text |
| Review | dot, filled pill | Review | notice blue 800, white text |
| Done | check | | green `#81c784` |
| Failed | dot | Failed | error red `#f44336` |
| Cancelled | dash | | grey |
| loading, offline, unsupported, not available | ring | | grey |
| missing | warning | Task not found | amber `#ffb74d` |

- **Read by ear and pointer.** The mark's accessible name is "Task: <status>". The linked topic's tooltip says the task's title, status, custom status, result and schedule, and for an offline owner what the old copy said and "As of an older copy"; a note's first lines follow after a blank line.
- **The menu.** A click or tap on the mark opens the task entries alone (a menu under the mark; a bottom sheet on touch); a press on it neither selects, drags nor edits (a finger's drag or long press there works as on the topic). The topic menu (right click, long press) starts with the same entries, and More has "Task…" for the selected topic (the keyboard's way; no new shortcut). A topic without a link: "Create task" (the title is the topic's plain text, at most 300 characters, the notes are its note; then the `ref` is stored as one undo step and "Task created" offers Open) and "Link to a task…". A linked topic: a first disabled line with the task's title and status, "Open task", "Open session" when it has one, "Confirm done" and "Send back…" (a small dialog asks for a short reason) for a task in review whose owner is reachable, and "Unlink task" (the task itself stays). A missing task: only "Link to a task…" and "Unlink task".
- **The link dialog** (the one dialog pattern): a search field and the open tasks (`tasks.list()`) with title and status, filtered by every typed word as the person types; Enter picks the first, Up and Down walk the list, Cancel closes. "No open tasks" when there are none, "No matching tasks" when the search hides all.
- **Failures.** When a call of the page rejects, its message is shown as it is (already in the person's language; "The task could not be updated" when it has none). After a rejected link or unlink the topic keeps what the person did. A task made for a topic that is gone when it answers is unlinked from it again.
- **Saving.** Every save of a map sends `features` beside `revision`, `title` and `data`, `task` among them: the service then knows this editor keeps the field (the others are `session` and `done`, "The Done group" in [mind-maps.md](mind-maps.md)). Drafts keep it.
- **Copies carry no link**: paste, Paste topic, import and "Save as a new copy" (the task's way back points at the first map) make topics without `task`; exports leave it out. A move keeps it: a drag, and a cut pasted once in the same open map while its tasks are not linked there.
- **Undo and redo** restore the field with the topic like any other field. They do not undo a task that was created, and they do not tell the task side: after an undone unlink the topic shows the link again while the task's way back is gone.
- **Without the page's help.** Without `options.tasks` (an older page) nothing of this shows and the field is kept and saved. With `tasks.available` false the marks are the neutral ring (not buttons) and there are no entries. Only linked topics are resolved; a change from `tasks.subscribe` looks at the drawn linked topics once, in the next frame.
- **`open`.** `MindMap.mount(...).open({ instance, map, topic })` (also `options.open` at mount) opens the map as the list would (the named engine first; a map has one id on every engine), saving the open one first as when switching in the list, opens the collapsed topics above, selects the topic and brings it to the middle (at 100% when the map was shown smaller than 70%). It resolves `false` when the map or the topic is not there; the map stays open when only the topic is missing. A later `open` wins over an earlier one that is still loading, and over the restore of the last map.

## The save guard

A save replaces the whole map, so a page or tcli of an older version, whose whitelist drops `task`, would remove every link. A client that knows the field sends `features: ['task']` in the body of a save. When a save comes without it, `services/mindmap.js` (`keepTaskLinks`) puts the stored `task` back on every topic the incoming data still has (same topic id) without one. With the feature the client is taken at its word. A map without links costs one walk of the stored data and is written exactly as sent. The guard runs where the save lands (the main engine when there is one); it is not part of the merge of map copies between engines, and an older engine that stores the map itself does not have it.

## tcli

`tcli mindmap topic add ... --task <id | instance:id>` and `topic edit ... --task <...>` (`--task ''` removes the link). A bare id is a task of the engine that owns this machine's tasks. The relay names it (`GET /api/tcli/mindmap-task?ref=`), so the command never guesses an instance id; a task that engine does not have is exit 3 before anything is written. `show` marks a linked topic `task:<id>`; `show --json` and `export --format json` carry the field. After the topic is written the command sets or clears the way back with `POST /api/tcli/mindmap-task` `{ op: 'link' | 'unlink', task, map }` (`routes/tcli-mindmap.js`, the same terminal credential as the map relay; it writes only `meta.mindmap`). This is best effort: a failure, also a task of another device, is a warning line and the exit code stays 0. Removing a topic leaves the task and its way back.

## Copies, imports and exports

A copy of a topic carries no link: `withoutTaskLinks(node)` (`doc.mjs`) is for paste and duplicate, and `tcli mindmap create --from <json>` uses it. XMind, Markdown, OPML, FreeMind and outline exports and imports do not carry the link, as for other fields they do not know.

## Limits

- **A main engine marked later** moves the tasks to it with new ids. A link that was made before no longer resolves: it shows as missing and the person links the task again. The links are not rewritten.
- **Offline and older engines.** A task of an engine that is away shows its read copy (`offline`) when this device keeps one; without a copy only the link is known. An engine without T-Attention for other engines is `unsupported`. Changes to a task's `meta` need its engine online.

Tests: `test/map-task-links.test.js` (the field, the way back, the guard, the resolver), `test/tcli-mindmap.test.js` (`--task`), `test/mindmap-task-links.test.js` (the mark, the tooltip, the filter, the save body, copies), `scripts/test-h5-map-task-links-browser.cjs` (T-Attention's side, the link and the notice, with a stand-in view), `scripts/test-h5-mindmap-task-links-browser.cjs` (the editor with a stand-in `options.tasks`; `MINDMAP_SHOTS=<dir>`) and `scripts/test-h5-mindmap-task-e2e-browser.cjs` (the real server and page; `SCREENSHOTS=<dir>`).
