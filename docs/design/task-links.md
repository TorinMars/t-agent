# Task links

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Task links: the web links of a task (rules and default names, the table, the API with its merge of two devices' edits, linked engines, the move, `tcli task link`).

A task holds several web links (a pull request, a design doc, a staging site, a CI run, a T-Agent prototype), and the session page of every session of
the task shows them (the owner's request, 2026-12-24). Task links are part of the core Sessions destination: no app, no pinned place, no Settings
group and nothing to add to the apps registry ("The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md)).

## Rules

- A link is `{ id, url, name, added_by }`. Only `http:` and `https:` with a host, no user name or password, no white space or control characters, at
  most 2048 characters. At most 30 links a task. The name is at most 60 characters (trimmed); the order is the person's.
- A link without a name gets one from its URL: `github.com/<o>/<r>/pull/<n>` is `PR #<n>`, `/issues/<n>` is `Issue #<n>`, `/actions/runs/<n>` is
  `CI run <n>`; otherwise the host without `www.` (with a port that is not the default), plus ` · ` and the last path segment (decoded) when there is
  one, cut at 28 characters with `…`.
- `added_by` is `''` for the person, else the program that added it through `tcli`: `claude`, `codex` or `agent`.
- Links belong to the task on the task's engine: every device and linked engine sees one list. An archived task keeps them, a deleted task loses them,
  a moved task takes them along.

## Module

`public/js/task-link.js` (`window.TaskLink` in the page, `require` on the server): `MAX_LINKS`, `MAX_URL`, `MAX_NAME`, `clean(url)` (the normalised
URL, or `''`), `defaultName(url)`, `host(url)` and `parseLines(text)` for a pasted text (one link a line, the URL first and an optional name after
white space; answers `{ links: [{ url, name }], rejected: [lines] }`, `name` is `''` when there is none).

## Storage

Table `task_links` (`id`, `task_id`, `url`, `name`, `sort_order`, `added_by`, `created_at`; schema 32, `db/schema.sql`), `ON DELETE CASCADE` with its
task. The data functions are `services/task-links.js`.

## API

On `/api/tasks/:id/links`, on an Engine's `/v1/tasks/:id/links` (`GET` needs `tasks:read`, the others `tasks:write`) and, for a linked engine's task,
`/api/remote-servers/:server/tasks/:id/links` (`routes/task-links.js`).

- `GET`: `{ links }` in order.
- `POST { links: [{ url, name?, added_by? }], at? }`: adds, appended or at index `at`; answers `{ links }`. Used for a quick add and for the Undo of a
  removal, which sends the `removed` entry back (its `added_by` is kept).
- `PUT { links: [{ id?, url, name }], seen: [ids] }`: the save of the edit dialog, a merge that loses nothing when two devices edit at once. A row in
  `seen` and not in `links` is removed, a row with an id is updated (`added_by` kept), an entry without an id is added, the order is that of `links`,
  and a row the dialog never saw stays after the others. An entry whose row was removed elsewhere meanwhile stays removed. One transaction; answers
  `{ links }`.
- `PATCH /:linkId { url?, name?, at? }`: changes one link only, in one transaction, so nothing another device changed in other links is lost: its
  address, its name (`''` gives the default name) and / or its index `at` (past the end is last). A field not given is kept, and so are the id and
  `added_by`; the URL rules and codes are those above, without `index`. Answers `{ before: { url, name, added_by, at }, link, at, links }`. Used by
  `tcli`, on its own engine only: the proxy of a linked engine does not forward it, and the page does not use it.
- `DELETE /:linkId`: `{ removed: { url, name, added_by, at }, links }`, `at` being the index it had.

Errors are `{ error: <English sentence>, code, index? }`: `INVALID_URL` and `NAME_TOO_LONG` (400, with `index` of the entry), `TOO_MANY_LINKS` (400),
`INVALID_REQUEST` (400, no list), `NOT_FOUND` (404, task or link), `LINKS_UNSUPPORTED` (501, below). A refused request changes nothing.

Every list of tasks (`services/task-archive.js` `listTasks`: `/api/tasks`, `/v1/tasks`, archived ones too) carries `links` on each task, `[]` when
there are none. There is no push for task lists: another open page sees a change when it reads its list again, as for a task rename. The last known
list of an offline engine ([failover-and-one-login.md](failover-and-one-login.md)) keeps no links.

## Linked engines

An Engine advertises `tasks:links`. The proxy asks `/v1/info` first: an Engine without it gets nothing and the answer is `501 LINKS_UNSUPPORTED`. A
refusal of the Engine keeps its sentence, code and index. Per-task visibility covers the paths.

## Move

The manifest of a task move carries the links in order with `added_by`; the target checks each URL again. A target from before task links ignores the
field, so the move succeeds and the links are not there (the move dialog says so before the move); a source from before sends none ([task-move.md](task-move.md)).

## tcli

`tcli task link list | add <url> [--name N] | edit <id|url|name> [--url U] [--name N] | move <id|url|name> <position> | rm <id|url|name>`, each with
`[--task <id|title>]` and `--json`; without `--task` the task of the calling session. A link is named by its id, else its URL, else its name (any
case); several matches are refused with their ids. `edit` needs `--url` or `--name` and changes only what is given (a name stays when only the URL
changes; `--name ""` gives the default name of the URL). `move` takes the place as `list` shows it, counted from 1; past the end means last. `edit`
and `move` say the old and the new value. `add`, `edit`, `move` and `rm` are of level normal ([agent-settings.md](agent-settings.md)): done at once without a question and recorded, for the own task
and for another one, the level of `tcli task rename` (a link is small and easy to put back). `added_by` is the program of the calling terminal.

## The page

The owner approved the design on 2026-12-24 (prototypes pr-6nb1hg2ubl for a computer, pr-ame0a4je20 for a phone). The numbers are in one theme entry,
`theme.taskLinks` (`theme.mjs`). Nothing of the feature is kept in the browser.

- **State and requests** (`public/js/h5.js`): `state.taskLinks` is the shown task's `{ ref, title, ok, hint, links }`; a link is marked `own` when it
  is a page of this T-Agent. It is read from the task list the page holds and kept up by the answers of the page's own changes. `ui.actions` has
  `openLinksList`, `openTaskLinks` (the dialog), `saveTaskLinks`, `removeTaskLink`, `openTaskLink` and `linkIndex` (the search).
- **The bar** (computer, `TaskLinks.jsx` `TaskLinkBar`, `#h5-tasklink-bar`): under the session header over the terminal or the chat, only for a task with
  links. 26px (44px in touch input mode), the header's surface and bottom rule. An item is a real `<a href>` with a 14px link icon and the name in
  12px secondary text, 24px high, at most 140px; its `title` is the name and the URL; a link to a page of this T-Agent shows a small "T" tile. The
  items that do not fit are behind a "+N" pill (`#h5-tasklink-more`), which opens the Links menu (`fitCount` in `task-links-model.mjs`): the bar never
  wraps or scrolls. A pencil button at its right end (`#h5-tasklink-edit`, as in the prototype) opens the dialog. The terminal takes the change of room
  like any other.
- **Phone**: a task with links has a link button with their number beside it in the header (`#h5-header-links`, left of More), and no bar. It opens
  `LinksSheet` (`TaskLinksDialog.jsx`, the shared `BottomSheet`): one row per link with icon, name and host, then "Add links…" and "Edit links…".
  A tap opens and closes the sheet; a long press opens the link's own menu.
- **The Links menu** (computer, `#h5-tasklinks-menu`, 320px): a row per link with icon, name and host, a divider, "Add links…" and "Edit links…". The
  header's More menu has "Links" (menu on a computer, sheet on a phone) for a task with links and "Add links…" (the dialog) for one without
  (`#h5-header-links-item`). The task menu of the list has "Links…" (the dialog).
- **A link's own menu** (right click on an item or a menu row, long press on a phone's row; `#h5-tasklink-menu`): Open, Copy link ("Link copied"),
  Edit… and Remove. Remove acts at once; the capsule "Link removed" has Undo, which posts the removed entry back at its place.
- **The dialog** (`TaskLinksDialog.jsx` `LinksDialog`, `#h5-tasklinks-dialog`, "Links of <task>"; 560px on a computer, 16px margins on a phone): a row per
  link with a handle, the name, the URL (monospace, secondary) and a remove button; name over URL with 44px targets on a phone; "added by Claude /
  Codex / an agent" under a link a program added. One field takes pasted links, one per line: on a paste or Enter every valid line becomes a row and
  other lines stay with "Not a link: …". The handle is dragged with a mouse or a finger (`list-drag.jsx`) or moved with Arrow up and down. Save is
  off until something changed and sends the merge (`PUT` with `seen`); Cancel and Escape drop the changes, and a press outside does nothing while
  something is unsaved (rows added or edited, or text in the paste field). A refusal of the server is shown in the
  dialog and nothing is lost.
- **Opening**: a link to a page of this T-Agent opens in place ([open-links.md](open-links.md)); any other goes through `OpenLink.open`. A middle
  click and a Cmd or Ctrl click on an outside link stay the browser's.
- **Search** (Ctrl or Cmd+K): the links of all tasks are a group of their own, found by name, host and task title (`command-index.mjs`).
- **Freshness**: there is no push. After its own change the page takes the answer. It reads the shown task's links again when another task comes to
  be shown (the list it holds may be older), when the window gets the focus or becomes visible, when the Links menu or sheet opens, and when the
  shown session stops running (where `tcli task link add` usually ran); the dialog reads them when it opens. There is no polling. A task list or a
  links read that was asked before a change of this page and answers after it does not replace the newer links.
- **Older engines**: for a task of an engine that does not list `tasks:links` (or after `LINKS_UNSUPPORTED`) there is no bar and no button, and the
  menu entries are off with "This engine's version does not support links yet" (an offline engine has its usual words).

## Tests

`test/task-link.test.js` (the module), `test/task-links.test.js` (routes on the three APIs, the merge, the limits, cascade, the capability),
`test/task-move.test.js` (links move), `test/tcli-settings.test.js` (the commands), `test/task-links-page.test.js` (the fit of the bar, the dialog's
rows, the search group), `scripts/test-h5-task-links-browser.cjs` (the page on a computer and a phone, an older engine, the Chinese interface).
