# T-Attention: the steward

Part of [DESIGN.md](../../DESIGN.md).

## What it is

The steward is one ordinary Claude chat session (`ui=chat`) with rules of its own, that T-Agent sets up, wakes and limits. The person talks to it about their tasks; it files what is given to "Auto", rewrites asks and reports into the stored format and writes a daily brief. It is not a new kind of process: it uses the session, the message service (`services/session-messages.js`), the prompt schedules and the T-Attention routes that exist.

Code: `services/attention-steward.js` (state, set-up, wake-ups, commands, refusals), `routes/attention-steward.js`, `lib/steward-rules.js` (the folder's files and the header lines).

## State

`system_state` `attention_steward_v1`: `{ session: {instance,task,terminal}|null, enabled, tidy, brief: {enabled,time}, model, set_up_at, at, by }`. Settings sync group `attention-steward`; one record, the later `at` wins (a tie: the greater engine id). The home of the steward is the engine that holds the tasks (the main engine when one is marked, else this engine).

The view the page reads is `{ set_up, session, enabled, tidy, brief, model, state: 'idle'|'working'|'waiting'|'stopped'|'missing', home }`. `set_up` is true once a session is stored; `state` is `missing` when that session is gone or lives on another engine than the one answering.

## Set-up

`POST /api/attention/steward/setup { model?, brief_time?, brief?: {enabled?,time?}, tidy? }` (browser only). On the home engine it

- writes the folder `<data folder>/steward` (mode 0700): `CLAUDE.md`, `.claude/settings.json` and two wrappers, `./t-attention` and `./tcli`;
- makes the T-Agent task "T-Attention steward" whose work folder is that folder, and one Claude chat session "Steward" in it, with `permission_mode: 'default'` so that the person's default for new sessions does not apply;
- stores the state and makes the daily brief (`brief_time: null` means none).

While the session is there, calling it again changes nothing and answers the state. When the session or the task is gone, it makes what is missing and keeps the earlier switches and model. `CLAUDE.md` is rewritten at server start only when its version line differs; the settings file and the wrappers are written at every start of an engine that has the steward.

The wrappers exist because neither command is on the `PATH`. They run only in a T-Agent session (the token or hook variables must be set), and the `t-attention` one takes no `--token`, `--url`, `login` or `pair`. The settings allow exactly the listed commands and reading the folder; everything else asks the person in the chat view.

## Routes

- `GET /api/attention/steward` (browser) `{ steward }`.
- `PATCH /api/attention/steward { enabled?, tidy?, brief?, model? }` (browser) `{ steward }`; 409 `STEWARD_NOT_SET_UP`. `enabled: false` stops every wake-up and pauses the brief; the chat stays usable. `model: null` takes effect at the next start of the session.
- `POST /api/attention/steward/setup` (browser) `{ steward }`.
- `POST /api/attention/steward/messages { text, via?, about? }` (browser) 202 `{ run: { run_id, state, reason? } }`; the run is followed and undone with the assignee run routes. 409 `STEWARD_NOT_SET_UP` or `STEWARD_OFF`, 404 `ITEM_NOT_FOUND`, 400 `VALIDATION_FAILED`.
- `POST /api/attention/steward/auto { text, tag?, via? }` (browser) 202 `{ run }`, the same errors.
- `GET /api/attention/assignees/overview` (any token or the browser) `{ assignees: [{ id, name, short, tags, state, tasks: [{id,status,title}] }] }`; `state` is `idle`, `working`, `waiting`, `stopped`, `missing` or `unknown` (the engine did not answer).
- `POST /api/attention/steward/send { to, tag?, into?, text }` and `POST /api/attention/steward/handout { id, to }` (the steward's token only, else 403 `STEWARD_ONLY`) 202, the answer of the command or hand-out.
- `POST /api/attention/:id/note { text }` (any token or the browser) `{ item, event }`; a note of the steward carries `data.by: 'steward'`.

The state routes and the note are where the tasks are, so another engine forwards them to the main one (503 `ATTENTION_MAIN_OFFLINE`, never queued). Messages and the commands leave from the engine that was asked. The change feed `event: change` sends `{ kind: 'steward' }` when the state changes.

## The commands

`t-attention assignees`, `send`, `handout` and `note` ([CLI](attention-cli-and-listener.md)). `send` passes the person's own words on: the task records `context.command.by: 'steward'` and the line the session gets says "passed on by the steward".

## What the steward may not do

The routes refuse these to the token of the steward's terminal (403 `STEWARD_MAY_NOT`), whatever its rules file says. Its own tasks (`context.steward` or `context.steward_made`) are free.

- answer an ask: `say`, `say/record`, an instruction into a task that waits (`send --into`);
- tick a report's steps, confirm or send back a report, mark another task's wait handled, take away an ask or a report;
- change a waiting or reviewed task's status, schedule or session context; snooze, restore, run or stop it;
- delete a task, bring back a deleted one, change the copy of another engine's task;
- join a task that waits, or schedule or run a prompt for a session.

The token is the session's own terminal token. The person's browser session is not limited, and neither is another agent session.

## Wake-ups

Every wake-up is a message into the chat through `services/session-messages.js`; none while the steward is off or not set up.

- **The person's words** (`messages`): as they are, or with a header `[T-Attention: the user asks about task #<id> "<title>". Answer with: t-attention note <id> "<your answer>", and say it here too.]`.
- A question about a task is also noted on that task once the message is accepted: activity `{ kind: 'note', text, to: 'steward', via }` by the person. It changes no status and notifies nobody, and it is removed when the run is undone or ends without reaching the session (a run that is still waiting when the server restarts keeps its note).
- **Auto** (`auto`): header `[T-Attention: the user gave this to "Auto". File it: ...]`.
- **Rewriting** (while `tidy` is on, on the home engine): a task that comes to wait without `context.ask` (pending kind `question` or none; never a permission, error, sign-in check, restart item or failed schedule) or to review without `context.report`, and is not the steward's own. 45 s after the first one, one message names them (`#12 (ask), #15 (report)`): at most 20 tasks a message and 12 messages an hour; the rest is dropped and counted in the log. A task is named once per entry into the status.
- **Daily brief**: an ordinary prompt schedule titled "Daily brief" (`external_ref` `steward:brief`), daily at `brief.time`, prompt `[T-Attention: write the daily brief.]`. `PATCH` moves or pauses it.

## Its own tasks

The listener task of the steward's session is marked `context.steward: true` when its terminal reports it: the desk leaves it out and nothing notifies. A task the steward adds for the person is marked `context.steward_made: true` and is tied to no session, so it can be handed out. Updates by the steward do not tie a task to its terminal.

## The page

The steward is one ordinary Claude chat session with rules of its own; the page gives it a place on the desk ([attention-desk.md](attention-desk.md)). Code: `AttentionSteward.jsx` (the tile and the pane), `attention-steward-model.mjs` (pure, `test/attention-steward-model.test.js`), `attention-steward-feed.mjs` (the state and the requests). The change feed's `{ kind: 'steward' }` and a reconnect read the state again.

- **The tile** is first in the assignee column, over a thin divider: a robot glyph, the session's state as the border (what the page knows of the session now, else the state the server answered). It is always there; it has no reordering, removal or name. A right click or long press opens its menu (Open session, Settings). The key 0 selects it where the digits open assignees. A click in another view goes to the desk.
- **The pane** stands where a task stands (`selected` = `steward`); on a phone it is the sub-page of the layer. Its session gone (`state: missing` while set up): that and "Start it again". Not set up: what it does, that it uses the Claude plan, "Daily brief at" with an off switch, "Rewrite asks and reports into the fixed format" and "Start the steward". The server's refusal of a read (the home cannot be reached) is shown with "Try again"; a server without the route says it needs an update.
- **Settings** are settings rows, saved when chosen: the brief, its time (on Enter or leaving the field), rewriting, the model (the models the session's chat reports; "Default" is `null`) and "Stop waking it".
- **"Auto"** is the capture box's first choice while the steward is set up and on, and its default until the person picks another (`pickedTarget`). It sends `POST /api/attention/steward/auto`; the capsule "Given to the steward" follows the run of the assignees' run route.
- **A question about a task** ("Ask the steward instead" under the speak box; the only box of a task without a session) sends `POST /api/attention/steward/messages` with `about`. The line is in the thread at once with "To the steward"; the stored `note` with `to: 'steward'` takes its place. Switched off ("Stop waking it"), the button is disabled and says why. While a delivery waits, its capsule offers Undo. A `note` with `by: 'steward'` is a plain line labelled "Steward". A note leaves the task's `updated_at` alone, so the page stamps the item of a change that carries a line with `thread_rev` and an open thread reads its history again.
- **Its own listener task** (`context.steward`) is on no part of the desk and counts for no assignee; a task it added for the person (`context.steward_made`) is shown as any other. The Planned row of the daily brief (`external_ref: 'steward:brief'`) opens the settings.

## The conversation

The page's own chat view ([claude-chat-page.md](claude-chat-page.md)) of the steward's session, mounted with `createChatView(..., { embedded: true })`: the status line is the view's own (not the input row's footer), a request card stands without the input row, the activity panel is a sheet, and a `ui` of its own sends the model and mode choices to this view. Its folder, files and changes open the session on the session page. The input box of the session page is one per page and is not moved: under the view stands a box in the speak box's look that sends with the view's controller (queued messages, Stop) and has voice input, but no images, slash commands or translation; "Open session" has all of them.

Tests: `scripts/test-h5-attention-steward-browser.cjs` (every steward route mocked, the chat stub of the fixtures; computer, phone, Chinese). `scripts/test-h5-attention-steward-e2e-browser.cjs` is the same page against the real server, with the Claude SDK stand-in under the chat.
