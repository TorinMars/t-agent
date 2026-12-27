# The desk of T-Attention

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The owner's request of 2026-12-27, from the approved prototypes pr-c5p75quc3u (computer) and pr-hg12jcon0h (phone). Step 1 of it is [attention-assignees.md](attention-assignees.md).

## The desk on the page

- The view toggle of the panel is Desk | List | Calendar | Updates. The shared page state `h5-attention-view` holds `desk` (also when nothing is stored), `all` (the List), `calendar` or `updates`; a stored `list` (from before the desk) reads as the desk, so everybody sees it once.
- The files: `attention-desk-model.mjs` (pure, `test/attention-desk-model.test.js`), `attention-desk-feed.mjs` (the history, `say`, `handout`, the report's ticks and the following of a delivery), `AttentionDesk.jsx`, `AttentionDeskPane.jsx`, `AttentionDeskThread.jsx`. The numbers are `theme.desk`.
- Only top-level tasks are rows; a tree is one row placed by its most urgent member (the lead), which supplies the ask or the report. Sections in order: Your turn (the lead has an ask, or failed), In progress (working, or a to-do with a session behind it), Mine (a to-do without one), Scheduled, Done today (folded, its last row "Earlier: N").
- A row is one line, 32px with a pointer and 44px in touch input mode (a phone puts the dim words of an In progress or Scheduled row under its title).
- A computer: the capture box over the whole width, the list column (400px) with the keys line under it, the task pane. The first row of Your turn is selected, and the next one when the selected task leaves it. Keys, with no field focused: J and K (rows), E (the block's contained button), R (the speak box), S (Later, where the block has it), N (the capture box); 1 to 9 keep opening the assignees.
- What cannot work is not offered: `say`, `handout` and the report's ticks are this machine's routes, so for a task of another engine, or a read copy, there is no speak box, the options and ticks are disabled, Hand out is left out and a line says where to answer.
- Later is offered only for a due reminder (the only thing the server can move); a report has none.

## The task pane

- Header: the title, the person in charge and the state in words, the command's tag, the engine, and the More menu (Edit details, Open session, Copy resume command, Delete with Undo; what needs a question is deleted in the edit view). A task with sub-tasks has a folded "Parts: N".
- The block asks or reports and has exactly one contained button. A stored ask (`context.ask`): the question, why, the plan (folded), the options with what follows each, and what happens without an answer. Any other ask keeps the buttons of the List's card. A stored report (`context.report`): the conclusion, what was done, verified, not verified, the steps with tick boxes and "Problem", the output; "All pass" once every step is ticked. Nothing a task does not have is drawn.
- The thread (`deskThread`) is the history of `GET <engine>/:id`, oldest first: the person's lines as blocks, the assignee's as text, runs of turns folded, the latest reply. The ask or report that the block shows is left out of it.
- The speak box (only with a session) says a line with `POST <engine>/:id/say`; an open "Send back" or "Problem" makes the next line a `send_back`. The delivery is followed with the runs route, with Undo while it waits. Its microphone is the page's voice input (`window.VoiceInput`).

## The capture box

One field, "Assign to" (Mine, then every assignee; remembered in the shared page state `h5-attention-desk-to`), "When" (only for Mine) and Save or Hand out. Mine is the ordinary create; an assignee gets `POST /api/attention/assignees/:id/commands` with `to: 'new'`.

## The phone

The page of the layer: the title row, the view toggle, four tabs with their counts, the assignee column at the left. Your turn draws cards (the kind, the person, the title, the question or conclusion and the block's button when it needs no words); the other tabs draw rows. A task opens as a sub-page of the layer (`LayerSub`, one Back step) with the speak box at its bottom. The round + opens the capture box as a bottom sheet.

Tests: `scripts/test-h5-attention-desk-browser.cjs` (every route mocked; computer 1440, phone 390 and 320, Chinese).
