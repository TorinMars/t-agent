# T-Attention: the steward

Part of [DESIGN.md](../../DESIGN.md).

## What it is

The steward is one ordinary Claude chat session (`ui=chat`) with rules of its own, that T-Agent sets up, wakes and limits. The person talks to it about their tasks; it files what is given to "Auto", rewrites asks and reports into the stored format and writes a daily brief. It is not a new kind of process: it uses the session, the message service (`services/session-messages.js`), the prompt schedules and the T-Attention routes that exist.

Code: `services/attention-steward.js` (state, set-up, wake-ups, commands, refusals), `routes/attention-steward.js`, `lib/steward-rules.js` (the folder's files and the header lines), `services/steward-approvals.js` and `lib/approval-rules.js` ("Approving for the person").

## State

`system_state` `attention_steward_v1`: `{ session: {instance,task,terminal}|null, enabled, tidy, brief: {enabled,time}, model, voice: {read}, permission_mode, approvals: {level}, set_up_at, at, by }`. Settings sync group `attention-steward`; one record, the later `at` wins (a tie: the greater engine id). The home of the steward is the engine that holds the tasks (the main engine when one is marked, else this engine).

The view the page reads is `{ set_up, session, enabled, tidy, brief, model, voice, permission_mode, bypass_blocked, approvals: {level, always_ask}, state: 'idle'|'working'|'waiting'|'stopped'|'missing', home }`. `set_up` is true once a session is stored; `state` is `missing` when that session is gone or lives on another engine than the one answering.

## Set-up

`POST /api/attention/steward/setup { model?, brief_time?, brief?: {enabled?,time?}, tidy? }` (browser only). On the home engine it

- writes the folder `<data folder>/steward` (mode 0700): `CLAUDE.md`, `.claude/settings.json` and two wrappers, `./t-attention` and `./tcli`;
- makes the T-Agent task "T-Attention steward" whose work folder is that folder, and one Claude chat session "Steward" in it, with `permission_mode: 'default'` so that the person's default for new sessions does not apply;
- stores the state and makes the daily brief (`brief_time: null` means none).

While the session is there, calling it again changes nothing and answers the state. When the session or the task is gone, it makes what is missing and keeps the earlier switches and model. `CLAUDE.md` is rewritten at server start only when its version line differs (`RULES_VERSION`; 2 added "Spoken messages", 3 the limits of other work, "Permissions" below, 4 "Permission requests"; and a running session reads the new file at its next start, the header line of a spoken message says enough until then); the settings file and the wrappers are written at every start of an engine that has the steward.

The wrappers exist because neither command is on the `PATH`. They run only in a T-Agent session (the token or hook variables must be set), and the `t-attention` one takes no `--token`, `--url`, `login` or `pair`. The settings allow exactly the listed commands and reading the folder; everything else asks the person in the chat view.

## Routes

- `GET /api/attention/steward` (browser) `{ steward }`.
- `PATCH /api/attention/steward { enabled?, tidy?, brief?, model?, voice?: {read}, permission_mode?, approvals?: {level} }` (browser) `{ steward }`; 409 `STEWARD_NOT_SET_UP`. `enabled: false` stops every wake-up and pauses the brief; the chat stays usable. `model: null` takes effect at the next start of the session.
- `POST /api/attention/steward/setup` (browser) `{ steward }`.
- `POST /api/attention/steward/messages { text, via?, about? }` (browser) 202 `{ run: { run_id, state, reason? } }`; the run is followed and undone with the assignee run routes. 409 `STEWARD_NOT_SET_UP` or `STEWARD_OFF`, 404 `ITEM_NOT_FOUND`, 400 `VALIDATION_FAILED`.
- `POST /api/attention/steward/auto { text, tag?, via? }` (browser) 202 `{ run }`, the same errors.
- `GET /api/attention/assignees/overview` (any token or the browser) `{ assignees: [{ id, name, short, tags, state, tasks: [{id,status,title}] }] }`; `state` is `idle`, `working`, `waiting`, `stopped`, `missing` or `unknown` (the engine did not answer). Also `approvals_today: { allowed, left }`, the decisions since local midnight, which `t-attention assignees` prints as its last line.
- `POST /api/attention/steward/send { to, tag?, into?, text }` and `POST /api/attention/steward/handout { id, to }` (the steward's token only, else 403 `STEWARD_ONLY`) 202, the answer of the command or hand-out.
- `POST /api/attention/steward/approvals/:ref/allow` and `.../leave { reason? }` (the steward's token only, else 403 `STEWARD_ONLY`) 200 `{ ref, decision, item }`; 404 `NOT_FOUND` for an unknown ref, 409 `REQUEST_GONE` when it was settled or timed out, 409 `NOT_ALLOWED` (with the rule's sentence) when the check at answer time says the person. See "Approving for the person".
- `POST /api/attention/:id/note { text }` (any token or the browser) `{ item, event }`; a note of the steward carries `data.by: 'steward'`.

The state routes and the note are where the tasks are, so another engine forwards them to the main one (503 `ATTENTION_MAIN_OFFLINE`, never queued). Messages and the commands leave from the engine that was asked. The change feed `event: change` sends `{ kind: 'steward' }` when the state changes.

## The commands

`t-attention assignees`, `send`, `handout`, `note`, `allow <ref>` and `leave <ref> "<why>"` ([CLI](attention-cli-and-listener.md)). `send` passes the person's own words on: the task records `context.command.by: 'steward'` and the line the session gets says "passed on by the steward".

## What the steward may not do

The routes refuse these to the token of the steward's terminal (403 `STEWARD_MAY_NOT`), whatever its rules file says. Its own tasks (`context.steward` or `context.steward_made`) are free.

- answer an ask: `say`, `say/record`, an instruction into a task that waits (`send --into`);
- tick a report's steps, confirm or send back a report, mark another task's wait handled, take away an ask or a report;
- change a waiting or reviewed task's status, schedule or session context; snooze, restore, run or stop it;
- delete a task, bring back a deleted one, change the copy of another engine's task;
- join a task that waits, or schedule or run a prompt for a session.

A permission request of another session is settled only by the two routes of "Approving for the person"; the chat's answer route takes the page's sign-in, not this token.

The token is the session's own terminal token. The person's browser session is not limited, and neither is another agent session.

## Wake-ups

Every wake-up is a message into the chat through `services/session-messages.js`; none while the steward is off or not set up.

- **The person's words** (`messages`): as they are, or with a header `[T-Attention: the user asks about task #<id> "<title>". Answer with: t-attention note <id> "<your answer>", and say it here too.]`.
- **Spoken words** (`via: 'voice'`): the header `[T-Attention: the user said this by voice; your answer is read aloud.]`; a question about a task says the same inside its own header (`the user asks about task #<id> "<title>" by voice; your answer is read aloud. Answer with: ...`). The rules' part "Spoken messages": the words come from speech recognition and may be wrong (ask in one sentence when a name or number is unclear); at most three short sentences in the person's language, the conclusion first, no lists, tables, code or links; `#12` and a few words of the title; details stay in T-Attention.
- A question about a task is also noted on that task once the message is accepted: activity `{ kind: 'note', text, to: 'steward', via }` by the person. It changes no status and notifies nobody, and it is removed when the run is undone or ends without reaching the session (a run that is still waiting when the server restarts keeps its note).
- **Auto** (`auto`): header `[T-Attention: the user gave this to "Auto". File it: ...]`.
- **Rewriting** (while `tidy` is on, on the home engine): a task that comes to wait without `context.ask` (pending kind `question` or none; never a permission, error, sign-in check, restart item or failed schedule) or to review without `context.report`, and is not the steward's own. 45 s after the first one, one message names them (`#12 (ask), #15 (report)`): at most 20 tasks a message and 12 messages an hour; the rest is dropped and counted in the log. A task is named once per entry into the status.
- **Daily brief**: an ordinary prompt schedule titled "Daily brief" (`external_ref` `steward:brief`), daily at `brief.time`, prompt `[T-Attention: write the daily brief, with the day's count of permission requests.]` (the schedule of an earlier version gets the new wording at server start). `PATCH` moves or pauses it.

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

## Voice conversation

The person speaks to the steward and hears its answer. Code: `steward-voice-model.mjs` (pure: the loop, the speech text, finding the answer; `test/attention-steward-voice.test.js`), `steward-voice.mjs` (joins it to the page), `hold-to-speak.jsx` (the held button, shared with the assignee tiles), `cloud-voice.mjs` (the server's cloud voice), `speech-out.mjs` (this device's voice, shared with Learn; the fallback), `assignee-voice.mjs` (the recorder on the page's voice input).

**Gestures.**

- **Hold the steward's tile**: the gesture, the box and the cancel rule of an assignee tile ("Hold to speak" in [attention-assignees.md](attention-assignees.md)). On release the words are sent with `via: 'voice'` and the pane opens (on a phone its sub-page). A click stays a click; a right click opens the menu (with a finger there is no menu on the tile: the pane's More has it). Its label is "Steward: <state>. Click to open, hold to speak". A steward that is not set up or not woken records nothing: the pane opens and says so.
- **The input box's microphone**: a tap dictates into the draft as before (the dictation starts at the release of the tap, no longer at the press); holding it the same 400ms records on its own and sends on release with `via: 'voice'`, the draft untouched; sliding off cancels.
- **Voice conversation**: a headphones button in the pane's header (in the bar of the phone's sub-page). While it is on a bar stands in the input box's place: the state (Now listening, Now thinking, Now speaking), at most two lines of the words heard, "Speak now" while it reads, and "End conversation".

**The loop.** Listening: recognised text that has not changed for 1.5 s is sent and the recording stops; an empty result sends nothing and keeps listening. Thinking: until the steward's turn is over. Speaking: the answer is read; "Speak now", Space or R stops it and listens at once. Then Listening. It ends on the End button or Escape, on leaving the conversation (another task, the settings, the sub-page, T-Attention closed), on a hidden page, after 30 s of listening with nothing recognised, on a recognition error, on a message the server refused, and when the session asks for a permission (the request card is in the conversation; a notice says why it ended). The microphone does not record while the answer is read. The times are `QUIET_MS` and `SILENCE_MS` in the model; the look is `theme.stewardVoice` (20px icons, 2 lines of heard text) in the speak box's look.

**Other sound.** In the Android app music and other players are paused for the whole conversation, not only while the microphone records ("Other sound while the microphone records" in [input.md](input.md)).

**Which answer, and once.** A spoken message (tile, microphone, conversation) is remembered by the page that sent it, in memory only. The answer is the turn that follows that message in the chat (its header line and the words): the text after the turn's last tool call, when the turn is over. A typed message is never read. Leaving the conversation forgets it; a reload forgets it.

**What is read** (`speechText`): no markdown marks, no code blocks, links by their text, bare addresses left out, list items, headings and table rows as sentences, at most 500 characters cut at a sentence end, then "The rest is on the screen." in the page's language.

**The cloud voice.** The owner's decision, 2026-12-28: the answer is read by the server's cloud voice, Tencent Cloud first ("Reading for T-Attention" in [learn-english-voice.md](learn-english-voice.md)). The page asks `GET /api/speech/voice/status` (kept 60 s; asked again in the gesture, when the settings open) and `POST /api/speech/voice/read` with the speech text, and plays the WAV on one audio element. The text never exceeds the route's 500 characters: when the sentence after the cut would take it over, it is cut earlier at a sentence end. While the audio is fetched the bar says "Now thinking"; "Now speaking" (or "Reading aloud") starts with the sound. A text in English is read by the cloud too, with the server's default voice, when the provider that reads has English voices; else by this device. With the default Chinese voice the request names neither provider nor voice, so the server hands over to Bailian when Tencent refuses because of the account. A chosen voice is sent with its provider, and then there is no hand-over.

**The fallback to this device's voice** (everything under "Languages and voices"):

- the status says the cloud voice is not ready, or cannot be asked;
- the request fails with any status, a network error, or no answer within 8 s (`ANSWER_MS`; the audio of an answer that came has 30 s, `BODY_MS`);
- the audio cannot be played (a refused `play()` or a media error).

400, 413 and 422 fall back too (in doubt this device reads). After 402 or 409, which do not go away by themselves, the cloud is not asked for 5 minutes (`BACKOFF_MS`), and the page says once, as a notice with the server's message, why it reads with this device's voice. "Try the voice" in the settings asks anyway, and a success ends the pause. The pause is this page's, in memory.

**Playing it.** One `Audio` element for the page. In the press or click that leads to a reading (the tile, the microphone, the Voice conversation button, "Try the voice") it plays a short silence, so that iOS Safari lets the same element play seconds later without a gesture. The Android app's WebView needs none: `WebPage.kt` sets `mediaPlaybackRequiresUserGesture = false`. The app plays the answer through Web Audio instead of the element ("Other sound while the microphone records" in [input.md](input.md)).

**Languages and voices of this device.** Chinese characters in the answer: `zh-CN`, else `en-US` (never another Chinese tag). In a browser the voice is picked by name where known (Apple's Tingting, Lili, Yu-shu, Li-mu, Google's Mandarin, Microsoft's Xiaoxiao and others; for English the list of Learn), else the browser's default of the language. One reading at a time: a new one stops the one before, Learn's included (`claimReading` in `speech-out.mjs`, both ways, for the two audio elements).

**Stopping a reading.** The person starts to speak, presses Escape, taps "Stop" on the line over the input box, taps "Speak now", leaves the conversation, or the page is hidden. A request still on its way is cancelled.

**The Android app** (no `speechSynthesis` in its WebView) reads through `window.tagentSpeech`, one native voice object for Learn and the steward (the bridge has one `onmessage`):

- page to app: `{"type":"status","lang":"zh-CN"}` and `{"type":"speak","id","text","lang":"zh-CN","rate"}` (`en-US`, `en-GB`, `zh-CN`);
- app to page: the answer of a question that names a language carries the same `lang`: `{"type":"status","lang":"zh-CN","available","reason":null|"no-engine"|"no-voice"|"init-failed","voice"}`; a reading that fails for lack of the voice sends the event `error` with code `no-voice`. A question without `lang` is answered as before (English, no `lang`, `no-english` kept).
- An older app answers a `lang` question without `lang`: Chinese is then not available there ("Update the app to hear answers in Chinese"). Chinese text is sent only to an app that answered a `zh-CN` status with `lang: "zh-CN"` and `available: true`.

**The settings** are a part "Voice" in the steward's settings.

- "Voice": "Cloud voice" (default) or "This device's voice". With the cloud voice its dim line says which service reads (Tencent Cloud or Alibaba Cloud Bailian), or why it cannot ("No key saved" and the like, or the server's message of a 402 or 409), and that the answer's text is sent to that service and billed to the person's own key. The text goes from the page to this engine (or through it to the main engine or a company computer's home) and from there to the provider.
- "Chinese voice": the `zh-CN` voices of the provider that reads, by name, gender and "Large model" for the costlier kind; shown only with the cloud voice and a ready status. "Try the voice" reads one fixed sentence in the page's language with the chosen voice.
- Both are kept in the shared page state (`steward-voice-source`: `device`, absent for the cloud; `steward-voice-zh`: `<provider>:<voice id>`, absent for the default, ignored when the provider that reads has no such voice; [shared-page-state.md](shared-page-state.md)).

"Read the answer aloud after I speak" (default on) is the person's too: `voice.read` in the steward's state, synced with it. It covers the tile and the microphone; a voice conversation always reads. A device with no way to read (no usable cloud voice, no `speechSynthesis`, no bridge) says "This device cannot read aloud" in the row and on the disabled Voice conversation button. An engine whose state has no `voice` shows the row disabled, asking for an update. Voice input turned off or not set up shows the notices of the assignee tiles.

**Not verified.** A real microphone and recognition service in the loop, real browser voices (also Chrome with long readings by a remote voice), a real iPhone (iOS Safari lets a page speak and record later only after a gesture: the page speaks an empty utterance and opens the audio context inside the press; the later rounds of a conversation have no gesture), the Android app, a real cloud voice call, and playing the fetched audio on real devices (iOS Safari after the silent play, also with the microphone just used and the silent switch on; the Android WebView).

Tests: `test/attention-steward-voice.test.js`, `test/attention-steward.test.js`, `scripts/test-h5-attention-steward-browser.cjs` (stand-ins for the voice input, the speech, the two cloud voice routes and the audio element), one step of `scripts/test-h5-attention-steward-e2e-browser.cjs`.

In the pane, the header line T-Agent put over the person's words (spoken, "asks about task", "gave this to Auto") is not drawn (`personWords`): the words alone, with the "Spoken" glyph for spoken ones. The session page shows the message as it is. While the answer is read the conversation bar shows the text being read; while the steward thinks, the person's words.

## Permissions

The person chooses the permission mode of the steward's session: at set-up, in its settings ("Permissions") and with the chat's own mode control under the conversation (shown on a phone too). The modes: Default, Accept edits, Auto and Skip permissions ("full permission", `bypassPermissions`). No plan mode: a wake-up could never act in it. It is the steward's own setting, `permission_mode` in its state (default `default`), accepted by `setup` and `PATCH`.

- **Applied** through the chat host (`choosePermission`, `services/claude-chat.js`). Full permission needs a process started with its allowance, and leaving it takes the allowance away: the host ends the idle process (its background commands too), the next message starts one, the conversation goes on. While a turn or a request runs, choosing full permission answers `CHAT_BUSY` ("Try again when it has finished") and nothing is stored; other modes apply at once.
- **Followed** from inside the conversation: Claude Code's own change and a request card's "allow and switch mode" reach the stored choice (`modeChanged` of the chat adapter, `sessionMode`); a mode the steward has no choice for (plan) is not stored.
- **Applied again**: at the start of the service the session's saved settings get the stored mode, and before each message or wake-up a difference (a choice made on another engine) is applied.
- **Full permission is asked about once**, in the page's one confirm dialog, its button in the error colour. It is allowed whether or not it is the default of new sessions. Where Claude Code itself refuses it (`bypass_blocked`: the sessions run as root, or `permissions.disableBypassPermissionsMode` is `disable` in the managed or Claude home settings) the choice is shown disabled with that reason.
- **The limits of the steward's token** (`STEWARD_MAY_NOT`) hold in every mode. The rules say: other commands and file changes only when the person asks for them in this conversation, by the session's mode, never in a wake-up.
- **The folder's `.claude/settings.json`** keeps `defaultMode: "default"`: it is only the fallback of a session without a mode of its own; T-Agent always passes the chosen mode when it starts the process, which overrides it.

A permission request of the steward is answered in the pane with the chat's request card; meanwhile the tile has the waiting look and the header says "needs you".

## Approving for the person

The steward may answer permission requests of other Claude chat sessions for the person (the owner's choice of 2026-12-28: the steward judges, the server guarantees the limits). Off by default. Code: `services/steward-approvals.js` (the offers), `lib/approval-rules.js` (the limits), `offerPermission` of the chat adapter (`routes/terminal.js`) and `reportOrOffer` (`services/claude-chat.js`).

**Levels** (`approvals.level`, part of the steward's synced state; the row "Approve for me" in the part "Permissions" of its settings; a level other than Off is confirmed when chosen):

- `off`: nothing is offered.
- `safe` ("Reading and tests"): the reading tools (Read, Glob, Grep, LS, NotebookRead) inside the session's folder, and Bash commands where every part (split on `&&`, `||`, `;`, `|`) is a listed reading, testing or building form: `ls cat head tail wc grep rg find stat file diff pwd which echo date sort uniq cut jq` (none of their forms that write, delete or run a program), `git status|diff|log|show|branch (listing)|rev-parse|ls-files|blame|fetch`, `node --check`, `npm test`, `npm run test*|lint*|check*|build*|typecheck*`, `npx tsc --noEmit`, `pytest`, `go test|vet|build`, `cargo test|check|build`, `make test|check|build`, `./gradlew test|assemble*|lint`. No output to a file, no background, grouping, substitution, here-document, assignment or wrapping program.
- `most` ("All but what always asks me"): everything that is not on the list below. Inline code (`python -c`, `node -e`), commands the module cannot read with confidence, MCP and unknown tools reach the steward at this level and rest on its judgement.

**Always the person**, at every level, checked when the request is offered and again when the steward's answer is applied (the same list is sent to the page as `approvals.always_ask`, "What always asks me"):

- questions and plans;
- anything outside the session's folder: `blocked_path`, a path in a tool's input or a command that leads outside after `..` and links, a `cd` without a folder;
- sessions whose folder is a home folder, a parent of it or the whole disk;
- files that look like keys or credentials, read or written: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `*credentials*`, anything under `.ssh .aws .gnupg .kube .docker .config/gh`;
- removing or overwriting in bulk (`rm rmdir unlink shred truncate dd mkfs`, `find -delete`, `git rm`, `git stash drop`, `rsync --delete`);
- git `push`, `reset --hard`, `clean`, `rebase`, `commit --amend`, anything with `--force` or `-f`, `checkout`/`restore` of a whole tree, deleting branches or tags;
- `sudo su doas chmod chown kill pkill killall`; `pm2 launchctl systemctl docker kubectl`;
- `ssh scp sftp`, `rsync` to a remote, commands and writes on a linked engine;
- `npm publish`, `gh release|repo|pr merge|api` with a write, release scripts;
- a download piped into a shell or an interpreter;
- `crontab`, system settings, global installs;
- the session's `.claude` settings, `.mcp.json` and git hooks or config.

The commands are read in every part of a line, also inside substitutions, `sh -c`, `eval`, `find -exec` and wrapping programs. **This is a list of forms, not a proof**: a test or build script, inline code at level `most`, or a search over a whole folder (which may show lines of a key file inside it) can do or show more than the line says.

**The flow.** Only Claude chat sessions on the engine that holds the steward (and the tasks); terminal sessions and other engines ask the person as before. A request is offered when the level is not Off, the steward is set up, woken and its session exists, the asking session is not the steward's, the rules say so, the session has its T-Attention task (`claude:<session id>`), fewer than 5 offers are open and fewer than 60 were made in the last hour (kept in memory). The request card is in the session's chat as always, so the person may answer at any time; the first answer wins.

- The offer is a message into the steward's chat: `[T-Attention: a session asks for permission. Decide with ./t-attention allow <ref> or ./t-attention leave <ref> "<why>".]`, then the ref (valid once), the task, the assignee, the folder, the tool and the command or input (cut to 2000 characters, the cut marked; every line indented).
- While it is open the report to T-Attention (`waiting_user`, which notifies) is held. It is sent when the steward leaves the request, when 60 s pass, when the message cannot be delivered, when Approving is turned off or the steward is stopped, or when the check at answer time refuses. A request the person or the steward settles first is never reported. The session's own listener may report a permission prompt too (Claude Code's `Notification` hook): while the offer is open, and 30 s after an allow, that report changes no status.
- `allow` answers the request in process: once, no rule or mode change. There is no refusal.

**Records.** An activity `approval` on the asking session's task, written only by T-Agent: `{ kind: 'approval', by: 'steward', decision: 'allow'|'leave'|'timeout', tool, command, reason? }`. It changes no status. The desk's thread draws it as one line with the steward's glyph; an allowed request is also a line of the Updates list, already read. The chat's `request_resolved` event carries `by: 'steward'`. The daily brief says the day's counts.

**Restart.** Open offers live in memory; a restart ends the request with the session's process, as before.

**Not verified.** A real Claude steward deciding and a real session being allowed.

Tests: `test/approval-rules.test.js`, `test/attention-steward-approvals.test.js`, both steward browser scripts.

## Who is working

A part of the steward's pane (prototypes `pr-p2wczqs1i9` and `pr-rxrdyrdo9x`, variant A, the owner's choice of 2026-12-28): `AttentionWho.jsx`, its rows `attention-who-model.mjs`, sizes `theme.whoWorks`.

- **A computer**: between the header and the conversation. "Who is working · 3 at work · 1 waits for you" with a fold arrow, then a 32px row per assignee: tile with the state as its border, name, state word, `#id` and title, step, "N more task(s)", time. Those that wait for the person first (longest first), then those at work (longest first); idle and stopped ones behind "N more idle or stopped", which opens in place.
- **A phone**: a 44px line with the counts and the tiles under the sub-page's bar; a tap opens a bottom sheet of two-line rows.
- **A row** with a task opens it on the desk (a phone: its sub-page, back returns to the steward). Without a task it shows name and state and is not a button.
- **Data**: what the assignee column loads (the assignees, the tasks of every engine, the sessions the page knows), followed by the same feeds; the steward is not listed, sessions and sub-agents are not counted. The task of a waiting assignee is the one that waits for the person (longest first), its question (`cardText`) in the step's place in the warning colour; of another, its task in work. The step is the task's `custom_status`, else empty.
- **The time**: waiting, since the ask's or report's `at` (else the task's last change). At work, the session's own state time (`last_activity` of the session list, only while it agrees with the live state), else the turn's start of the task, else the task's last change. Counted in minutes, hours, days; redrawn once a minute while the page is shown.
- The folds are the person's (`h5-attention-who`, shared page state).
