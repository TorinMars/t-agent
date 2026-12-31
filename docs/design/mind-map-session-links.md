# Mind map topics bound to sessions

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Mind map topics bound to agent sessions: the reference, who a topic sends to, the message, the page endpoint and delivery, `options.sessions`, the editor's marks, menu and dialogs, sent marks, merge, tcli, limits.

**Why.** A topic of a mind map can be bound to an agent session, and its subtopics can be sent to that session so it acts on them (the owner's request, 2026-12-23). The owner keeps work lists in a map (a topic per piece of work, subtopics per item) and hands an item to the session that does that work with one action, from a phone too. It is part of the Mind maps app: no new app, destination or setting ("The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md)).

## The reference and who a topic sends to

The topic's field `session: { instance, task, terminal }`: the engine's instance id, the task id and the terminal id (never `local` or `remote:<n>`). `cleanTopic` (`scripts/mindmap/doc.mjs`, `sessionRef`) keeps it only when well formed. Nothing else about the session is stored: its name, state and view are read live. A topic may have a task link and a session.

A topic sends to the session of the **nearest bound topic on the way to the root**, itself included (`boundTopic`, `scripts/mindmap/session-send.mjs`). Without one there is no send action, only "Bind a session…". A topic under a bound one can be given its own session, which then wins for its subtree.

## The message

`buildMessage` (`session-send.mjs`): the topic's plain text (Markdown marks removed), then its note after a blank line, and with subtopics an indented outline (`- `, two spaces per level, each note indented under its line).

- "Send this topic…" / "Send to <name>…" / "Send again…": the switch "Include subtopics" (on when there are subtopics); everything is in the outline, sent topics too, as the person sends it on purpose.
- "Send subtopics…" (on the bound topic): the bound topic's text is the heading line, then the outline of the subtopics not sent yet. A sent topic is left out and what is under it and not sent takes its place. Nothing left: the entry is disabled ("All subtopics are sent").

The person edits the text before it goes. At most 20 000 characters. In front of it the server puts one line, with no reply instruction: `[From the mind map "<map title>", topic "<the bound topic's text>"]` (`lib/map-session-link.js`).

## Sending

`routes/mindmap-sessions.js`, mounted at `/api/mindmap-sessions` behind the page's login: `GET /sessions` (the Claude sessions of this engine and the linked ones, without deleted ones, and the engines), `GET /resolve?target=`, `POST /send { target, text, map_title, topic_text }` (202 `{ run_id, state, reason?, target }`), `GET /runs/:id?wait=`, `DELETE /runs/:id`. It has no delivery of its own: it calls the message service of `tcli session` (`services/session-messages.js`, "tcli session" in [tcli.md](tcli.md)) with the options `origin`, `textMax`, `limits` and `live`. So:

- A session in the terminal view gets one bracketed paste and Enter; a session in the chat view gets the message through the chat host's `submit`; a linked engine's session gets it through that engine's prompt host (`POST /v1/attention/prompt-runs`).
- A busy session is waited for, at most 10 minutes; one that is not running is opened first; a session where Claude waits for an answer counts as busy (the dialog then disables Send).
- Never into a plain shell (`SESSION_SHELL`); a deleted session is not continued in a new terminal (`SESSION_NOT_FOUND`), unlike a scheduled prompt.
- A person at the page has higher rate limits (`PERSON_LIMITS`: 30 a minute, 300 an hour) than an agent.

The prompt host takes 21 000 characters (20 000 and the origin line); `tcli session send` stays at 4000. A linked engine of an older version refuses more than 4000: the run fails with `text_too_long` and the page says the engine needs an update.

## The page: `options.sessions`

`public/js/h5.js` mounts the mind map view with `sessions: ui.mapSessions` (`scripts/h5-shell/map-session-links.mjs`, made in `entry.jsx`). The editor never calls the session service itself: `available`, `resolve(ref)` (`ok`, `loading`, `offline`, `missing`, `unsupported`, with title, name, view, activity `idle` / `working` / `needs`, engine), `subscribe`, `list()` (newest use first), `refresh`, `open(ref)`, `send(ref, text)` (rejects when nothing was sent; else `{ state, done }`). The list is read when something asks and when the task list's names change (at most every 5 s), never on a timer; the activity is the one the task list shows. "Needs you" means a question or a permission request is open; a finished turn that was not looked at yet counts as idle.

## The editor

`scripts/mindmap/session-panel.js` (menus and dialogs), `editor.js` (marks).

- **Mark** (`span.mm-session`, where the task mark is, after it): the session glyph of the task drawer on a near-black pill; a word only for "Needs you" (notice blue) and "Working"; a ring while offline or loading; a warning with "Session not found". Accessible name `Session: <name>, <state>`. No motion.
- **Menu**: the mark, the topic's menu and More ("Session…"); a bottom sheet on touch. Bound topic: a disabled line with the session and its state, Open session, Send subtopics…, Send this topic…, Change session…, Unbind session. Under a bound topic: Send to <name>…, Bind a session….
- **Bind a session**: a search field and the sessions; Enter picks the first. One undo step.
- **Send**: the text, the switch, one line about what happens (idle, working, not running, waiting for an answer). Afterwards a capsule "Sent to <name>" with Open, or "Waiting for the session to be free" and later the result; a failure after that is an event notice with the reason ("In-app notices" in [toast.md](toast.md)).
- **What the map remembers**: every topic that was in the message gets `sent: { at }` (kept when well formed), shown as a quiet check with `Sent to the session, <time>`. "Send again…" and "Clear sent mark" are in the menu; editing the text keeps it. One undo step per send. When the delivery fails, the marks of that send are taken back and the notice says why. A page that is reloaded while a message waits does not take marks back.
- **Cannot send**: offline (entries disabled with the reason), missing (Change and Unbind only), an engine too old.

## Saving, two devices, copies

The save guard (`services/mindmap.js` `keepTaskLinks`) puts `session` and `sent` back when the saving client does not say `features: ['session']`. Maps are merged whole, not per topic (`services/mindmap-merge.js`): when two devices send different subtopics at the same time, the second save on one service gets 409 and the page offers to save a copy; across services the newer map wins and the other one, with its marks, becomes a conflict copy. A mark is never lost silently.

Copy and paste, duplicate, import, "Save as a new copy" and `tcli mindmap create --from` carry neither field, like a task link; cut and paste (a move) keeps them; JSON export carries them.

## tcli

`tcli mindmap topic bind <map> <topic> <session>` (the target forms of `tcli session`), `topic unbind <map> <topic>`, `topic send <map> <topic> [--with-subtopics] [--text T] --yes` (without `--yes` it prints what it would send and to whom and exits 1). `show` prints `session:<instance>/<task>:<terminal>` and `sent:<time>`. A schedule grant cannot bind or send. The relay mounts the same router under `/api/tcli/mindmaps/mindmap-sessions` behind the terminal credential.

## Tests

`test/map-session-links.test.js`, `test/tcli-mindmap.test.js`, `scripts/test-h5-mindmap-session-links-browser.cjs` (the real server with the stand-in for Claude).

## Limits

- Claude sessions only (no notebooks, shells or other agents).
- A read-only map does not exist in the editor, so there is nothing to disable for it.
