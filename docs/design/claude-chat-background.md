# Background results in a Claude chat

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Background results in a Claude chat: the line of a turn a background task started, when it opens, the view that does not move, and how results in a row are grouped.

## Background results

A turn that a background result started, not the person, never takes the person away from what they read (the owner's choice, 2026-12-28, prototypes pr-i2j675me30 and pr-iztpqr1ozo; grouping: the owner's approval of prototype pr-e8cxh9vmpc, 2026-12-29). Code: `chat/background-turns.mjs` (pure), `toRows` and `feet` in `chat-state.mjs`, `ChatList.jsx`, `BackgroundRow` and `GroupRow` in `chat-rows.jsx`.

- Each result has one line: "Background task done" (failed, stopped), the task's name, "Has a reply" while it is shut ("Replying…" while it goes on, "Needs your decision"), the time on a window 900px or wider, and a chevron; the whole sentence of Claude Code is its title. A tap opens or shuts the turn under it. An end without a reply has nothing to open. A failed one is in the error colour.
- It opens by itself on a real signal: a recorded question that is still open (`record_decision`), a running `AskUserQuestion` or plan, a request while the turn goes on, or an error that ended the turn. The text of a reply is never read for it.
- The view does not move: from the first row of such a turn the end is not followed (`ChatList.jsx`), and a pill "1 new result" (in the `notice` colour with "Needs your decision") brings the first line that was not seen into view; it goes when the lines, or the group line that holds them, were seen. The person's own next message is followed again.
- The reply before keeps its Copy, reading help, translation, Retry and time: the turn is a turn of its own (`feet` in `chat-state.mjs`), also when it began without a note (a monitor's line; a `turn` item marks it).

## Grouped results

Results with nothing of the person's between them are one run; their message, a divider (context compacted), a `!` command and a turn without a note end it (`groupResults`).

- **The newest result of a run that has a reply** is shown in full: its line above it as a caption (a tap shuts it), the reply as any answer (no rule at its side), with its own row of Copy, reading help and whole translation, which it keeps when newer results arrive. A single result is therefore shown open.
- **The others** fold into one line, "11 earlier results" ("later" for those after the shown one, "results" when the run shows none), with "· 3 new" for those that arrived and were not seen. A tap lists their lines behind a 2px rule (`theme.chat.group`), each opening as usual, with the floating actions of an older answer. A single leftover stays its own line. A result without a reply goes into a group and never takes the shown reply's place.
- **Never grouped:** a result that waits for the person, a failed task, a reply that ended in an error, a turn that still runs.
- **What was seen keeps its shape** for the visit: `ChatList.jsx` reports each line or reply in view (24px inside the edges), which then never folds, stays open if it was open and keeps its buttons. Only unseen ones fold, so nothing above the end of the view changes. The lines of an opened group are not counted: they stay in the group.
- **Opening the session again** groups them again and forgets what was opened or shut in them, except a reply the person left in the middle of (the list was not at its end and its first row in view was inside that reply). An answered question therefore folds the next time.
- Find and "show the question" of a decision open the group that holds what they jump to.
- The group line's key is its newest member's, so a group that grows upwards (older pages of the history) stays the row the view rests on. Which group is open is kept by the members' keys (`g:`).
