# T-Attention: the steward

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## The page

The steward is one ordinary Claude chat session with rules of its own; the page gives it a place on the desk ([attention-desk.md](attention-desk.md)). Code: `AttentionSteward.jsx` (the tile and the pane), `attention-steward-model.mjs` (pure, `test/attention-steward-model.test.js`), `attention-steward-feed.mjs` (the state and the requests). The change feed's `{ kind: 'steward' }` and a reconnect read the state again.

- **The tile** is first in the assignee column, over a thin divider: a robot glyph, the session's state as the border (what the page knows of the session now, else the state the server answered). It is always there; it has no reordering, removal or name. A right click or long press opens its menu (Open session, Settings). The key 0 selects it where the digits open assignees. A click in another view goes to the desk.
- **The pane** stands where a task stands (`selected` = `steward`); on a phone it is the sub-page of the layer. Its session gone (`state: missing` while set up): that and "Start it again". Not set up: what it does, that it uses the Claude plan, "Daily brief at" with an off switch, "Rewrite asks and reports into the fixed format" and "Start the steward". The server's refusal of a read (the home cannot be reached) is shown with "Try again"; a server without the route says it needs an update.
- **Settings** are settings rows, saved when chosen: the brief, its time (on Enter or leaving the field), rewriting, the model (the models the session's chat reports; "Default" is `null`) and "Stop waking it".
- **"Auto"** is the capture box's first choice while the steward is set up and on, and its default until the person picks another (`pickedTarget`). It sends `POST /api/attention/steward/auto`; the capsule "Given to the steward" follows the run of the assignees' run route.
- **A question about a task** ("Ask the steward instead" under the speak box; the only box of a task without a session) sends `POST /api/attention/steward/messages` with `about`. The line is in the thread at once with "To the steward"; the stored `note` with `to: 'steward'` takes its place. Switched off ("Stop waking it"), the button is disabled and says why. While a delivery waits, its capsule offers Undo. A `note` with `by: 'steward'` is a plain line labelled "Steward".
- **Its own listener task** (`context.steward`) is on no part of the desk and counts for no assignee; a task it added for the person (`context.steward_made`) is shown as any other. The Planned row of the daily brief (`external_ref: 'steward:brief'`) opens the settings.

## The conversation

The page's own chat view ([claude-chat-page.md](claude-chat-page.md)) of the steward's session, mounted with `createChatView(..., { embedded: true })`: the status line is the view's own (not the input row's footer), a request card stands without the input row, the activity panel is a sheet, and a `ui` of its own sends the model and mode choices to this view. Its folder, files and changes open the session on the session page. The input box of the session page is one per page and is not moved: under the view stands a box in the speak box's look that sends with the view's controller (queued messages, Stop) and has voice input, but no images, slash commands or translation; "Open session" has all of them.

Tests: `scripts/test-h5-attention-steward-browser.cjs` (every steward route mocked, the chat stub of the fixtures; computer, phone, Chinese).
