# tcli settings: agent sessions change settings and operate T-Agent

Part of [DESIGN.md](../../DESIGN.md).

**In this file:** `tcli settings`, `app`, `system`, `task` and the session commands: the settings registry, the levels, the person's confirmation, the record and Undo, the classification table.

An agent session reads and changes T-Agent's settings and operates T-Agent for the person with `tcli settings`, `tcli app`, `tcli system`, `tcli task` and `tcli session new|open|rename|stop|view` (the owner's request, 2026-12-22; `view` 2026-12-23).

The settings of the Android app on the phone are `tcli phone`, with the same levels, confirmation, record and Undo: [phone-settings.md](phone-settings.md).

## One write path

- `lib/settings-registry.js` is the list of settings: id, part of the Settings pages, title, scope, type, values, level, and the page route that reads and writes it.
- `services/agent-settings.js` runs those routes in this process, on an app that holds the page's own routers (`routes/tcli-settings.js` `createAgentApp`, registered in `server.js`). Validation, settings sync, events to open pages and side effects are the page's. A core setting of a marked main engine goes to it as from the page; `--engine` uses the page's `/device-settings` proxy and its allowlist. Requests of that app are signed in by a mark that cannot arrive over the network (`lib/internal-request.js`).
- A new setting is added to the registry, or its part is listed with a reason (`test/settings-registry.test.js`).

## Levels

Enforced on the server.

- read: every setting is readable; a secret only as `set` / `not set`.
- normal: applied at once, recorded, undoable.
- confirm: kept as a request until the person answers it; the command waits (5 minutes) and tells the result.
- page: refused, with the place on the page.

A write that changes another engine or device through a page route (the shared clipboard of another device) needs a session of the main engine, as `--engine` does (`managesOthers` in the registry). Operations: creating, renaming, moving, restoring a task, archiving a task with no running session, starting, opening and renaming a session, adding, editing, moving and removing a task link (`tcli task link`, [task-links.md](task-links.md)) and `check-update` are done at once and recorded. Restart, update, stopping a running session and archiving a task with running sessions are confirm. Nothing is deleted permanently. An operation is recorded as `started`, then `applied` or `failed`; a restart or an update stays `started`, since it happens later and may end the process.

## The confirmation

- The request is kept in memory on the engine of the session. It reaches the pages in the activity snapshot (`setting_requests`), and is drawn by the cards and notices of the browser requests (`attention-browser-requests.mjs`): the session, the setting, the old and new value, Deny and Allow once. A value over 120 characters or of several lines is shown whole under the question as a line diff (`-` removed, `+` added), scrolled inside the card, and its notice has no buttons.
- Only the signed-in person answers. On the engine that holds the request: `POST /api/agent-changes/requests/:id/answer`, behind the login and the same-origin rule. On the page of a linked engine: see "Answering from a linked engine". A terminal token, an attention token and a CLI token reach no route that answers.
- It ends with its answer, after 5 minutes, when its command stops asking or its terminal ends, and as `stale` when the value changed while it waited.
- A session cannot press the button with its browser control unseen: every acting command on T-Agent's own page is the `own_page` question, which is never "Always allow" (`test/own-page-question.test.js`). The own pages are the addresses of this engine (with every loopback name of the computer) and those of the linked engines, whose pages answer too (`services/own-addresses.js`, the welcome's `own_origins`, at most 64).
- Known limits: another alias that leads to this computer (`*.localhost`, another host name of the network) is not known as the own page. In the local-only access mode every program on the computer is the signed-in person to the page API, so the confirmation protects the `tcli` paths only. There is no phone push for a request, as for browser requests.

## Answering from a linked engine

The person may work on engine K01 with a session that runs on engine TM1 (the owner's decision, 2026-12-23). Deny and Allow once are then on K01's page too, under the same conditions as on TM1's (a long value: buttons on the card, none on the notice). It covers settings and operations.

- **The path of an answer.** The press posts to K01's own server, `POST /api/remote-servers/:id/setting-requests/:requestId/answer` (`routes/setting-requests.js`): the person's sign-in and same origin. K01's server calls TM1's `POST /v1/setting-requests/:requestId/answer` with the service link's token (through the tunnel when the link has one). TM1 applies it exactly as a local answer.
- **What K01 refuses.** A terminal, attention, CLI or engine token (none is a sign-in); another origin; a page route run inside the process for an agent session (`PERSON_ONLY`); an engine without the capability (501 `SETTING_REQUESTS_UNSUPPORTED`). K01 has no `/v1` route that forwards, so nothing is relayed twice.
- **What TM1 refuses.** Any token that is not of a live service link (403 `LINKED_ONLY`); a request it does not hold, or of a task hidden from that link (404 `APPROVAL_NOT_FOUND`); the switch off (403 `LINKED_ANSWERS_OFF`). A second answer and an expired request get the answers of the local route (`won: false`).
- **The switch.** "Accept answers to requests from linked devices", Settings, Account and security, Shared (`security.linked-answers`, `/api/linked-answers`): on by default, one choice for every linked engine (settings sync group `linked-answers`), and turning it on from a session asks the person. While it is off, a linked page shows "Answer on the own page of {1}." and the request itself carries `linked_answer: false`.
- **Older engines.** TM1 lists `setting-requests:answer` in `/v1/info` for the token of a live link only, so an older TM1, and the page of a plain remote connection, shows no buttons. An older K01 has no buttons.
- **The record** of TM1 keeps `answered_on: { name, instance_id }`, taken from the link record and never from the request; the page says "Allowed on K01", `tcli settings history` "answered on K01".
- **Known limits.** TM1 now trusts K01's server to pass on the person's answer: whoever controls a linked engine's server could answer. A linked engine already has full admin over the link ([service-links.md](service-links.md)), and the switch is there for who does not want this. The switch travels with the settings sync, so it is a choice of the person, not a barrier against a linked engine. A program with shell access to a linked engine's data could read the link's token there. `own_page` covers the engine of the session and the engines linked to it: a browser driven by a session of an engine that is not linked to K01 does not ask it on K01's page. The addresses of the linked engines reach a paired browser when it connects, so an engine linked afterwards counts from the next connection.

## Record and Undo

`system_state` `agent_changes_v1` (at most 200, this engine): time, session, engine, setting or operation, old and new value in words, result. No secret is ever read, so none is kept. `tcli settings history` and `undo`, and on the page Settings, Advanced, "Changes by agent sessions" (rows, the first 10 and then "Show all"; [settings-rows.md](settings-rows.md)). Only an applied normal setting can be undone, and not when the value changed since. Undo that would widen access asks the person again.

## Not in this version

`tcli open` (showing a thing on the person's open page) has no event to build on. A linked engine cannot be restarted from here. Tasks do not move between engines.

## Classification

| Setting | Level | Scope | What |
| --- | --- | --- | --- |
| `sessions.model` | normal | shared | Default model |
| `sessions.effort` | normal | shared | Default reasoning effort |
| `sessions.permission` | normal or confirm | shared | Default permissions (confirm when the new level asks less than the old one (or hands the choice back to Claude Code)) |
| `sessions.reply-language` | normal | shared | Reply language |
| `sessions.thinking` | normal | shared | Thinking on by default |
| `sessions.co-author` | normal | shared | Add Co-Authored-By to commits |
| `sessions.retention-days` | confirm | shared | Session retention (days) |
| `sessions.restart-continue` | normal | shared | Continue interrupted sessions after a restart |
| `sessions.claude-chat-limit` | normal | device | Claude chat processes at once |
| `sessions.shared-rules` | confirm | shared | Shared rules |
| `skills.t-attention` | normal or confirm | shared | Skill: t-attention (confirm to turn on) |
| `skills.tcli` | normal or confirm | shared | Skill: tcli (confirm to turn on) |
| `skills.browser` | normal or confirm | shared | Skill: browser (confirm to turn on) |
| `sessions.favourite-1` | normal | shared | Favourite combination 1 |
| `sessions.favourite-2` | normal | shared | Favourite combination 2 |
| `sessions.favourite-3` | normal | shared | Favourite combination 3 |
| `sessions.status-line` | page | shared | Status line command (Settings, New sessions, Defaults for new sessions) |
| `translation.enabled` | normal | shared | Translation |
| `translation.provider` | normal | shared | Translation service |
| `translation.model` | normal | shared | Translation model |
| `translation.instructions` | normal | shared | Glossary and preferences |
| `translation.review-before-send` | normal | shared | Review before sending |
| `translation.typed-send` | normal | shared | When you press Send |
| `translation.voice-release` | normal | shared | When you release the mic |
| `translation.api-key` | page | shared | Translation API key (Settings, Translation and voice input) |
| `translation.endpoint` | page | shared | Translation endpoint (Settings, Translation and voice input) |
| `voice.enabled` | normal | shared | Voice input |
| `voice.provider` | normal | shared | Recognition engine |
| `voice.tencent-model` | normal | shared | Tencent Cloud model |
| `voice.language` | normal | shared | Voice input language |
| `voice.model` | normal | shared | Voice input model |
| `voice.hot-words` | normal | shared | Hot words |
| `voice.api-key` | page | shared | Voice input API key (Settings, Translation and voice input) |
| `attention.open-at-start` | normal | shared | Open at start |
| `attention.setup-guide-closed` | normal | shared | Setup guide closed |
| `notifiers.email` | normal | shared | Notifier: email |
| `notifiers.telegram` | normal | shared | Notifier: telegram |
| `notifiers.android` | normal | shared | Notifier: android |
| `notifiers.widget` | normal | shared | Notifier: widget |
| `notifiers.accounts` | page | shared | Notifier addresses and keys (Settings, T-Attention, Notifiers) |
| `notify.statuses` | normal | shared | Statuses that notify |
| `notify.modes` | normal | shared | How each notifier sends |
| `notify.quiet-hours` | normal | shared | Quiet hours |
| `notify.message-delay-minutes` | normal | shared | Delay before a message (minutes) |
| `notify.call-delay-minutes` | normal | shared | Delay before a call (minutes) |
| `notify.rate-limit` | normal | shared | Message and call limits per hour |
| `notify.agent-messages` | normal or confirm | shared | Agent sessions may send messages (confirm to turn on) |
| `notify.updates` | normal | shared | Messages that are not urgent (quiet or bubble) |
| `notify.public-address` | confirm | shared | Page address used in messages |
| `summary.enabled` | normal | shared | AI summary |
| `summary.provider` | normal | shared | AI summary provider |
| `summary.model` | normal | shared | AI summary model |
| `engines.main` | confirm | shared | Main engine |
| `engines.name` | normal | device | Device name |
| `engines.links` | page | device | Linked devices (Settings, Engines (linking needs a pairing code)) |
| `engines.file-access` | confirm | device, `--engine` | Sessions can read files on linked devices |
| `engines.commands` | confirm | device, `--engine` | Let the main engine run commands here |
| `engines.accept-sign-in` | confirm | device, `--engine` | Accept sign-in from linked devices |
| `engines.update-source` | confirm | device, `--engine` | Get updates from |
| `engines.update-background` | confirm | device, `--engine` | Update in the background |
| `engines.company-computer` | confirm | device, `--engine` | Company computer |
| `engines.task-list-hidden` | normal | shared | Devices hidden from the task list |
| `engines.work-dir` | normal | device, `--engine` | Working directory |
| `engines.claude-code-source` | confirm | device, `--engine` | Claude Code |
| `engines.claude-code-auto-update` | confirm | device, `--engine` | Keep Claude Code up to date with T-Agent |
| `storage.upload-provider` | normal | shared | Use for image and file upload |
| `storage.upload-backup` | normal | shared | Back up stored files to the cloud every day |
| `storage.oss-agent-access` | normal or confirm | shared | Agent sessions can use OSS with tcli (confirm to turn on) |
| `storage.cos` | page | shared | Tencent Cloud COS (Settings, Keys and storage) |
| `storage.oss` | page | shared | Alibaba Cloud OSS (Settings, Keys and storage) |
| `keys.bailian` | page | shared | Bailian key (Settings, Keys and storage) |
| `keys.deepseek` | page | shared | DeepSeek key (Settings, Keys and storage) |
| `keys.glm` | page | shared | GLM key (Settings, Keys and storage) |
| `backends.deepseek.model` | normal | shared | DeepSeek model |
| `backends.deepseek.small-model` | normal | shared | DeepSeek small model |
| `backends.glm.model` | normal | shared | GLM model |
| `backends.glm.small-model` | normal | shared | GLM small model |
| `backends.glm.region` | confirm | shared | GLM region |
| `security.access-alerts` | normal or confirm | shared | Alert me about new devices (confirm to turn off) |
| `security.linked-answers` | normal or confirm | shared | Accept answers to requests from linked devices (confirm to turn on) |
| `security.password` | page | device | Sign-in (Settings, Account and security) |
| `security.authenticator` | page | device | Authenticator (Settings, Account and security) |
| `security.passkeys` | page | device | Passkeys (Settings, Account and security) |
| `security.devices` | page | device | Devices and sign-ins (Settings, Account and security) |
| `security.cli-tokens` | page | device | CLI tokens (Settings, Account and security) |
| `apps.mac-app` | page | device | Mac app (Settings, Phone and Mac apps) |
| `apps.iphone-app` | page | device | iPhone app (Settings, Phone and Mac apps (pairing code)) |
| `apps.android-app` | page | device | Android app (Settings, Phone and Mac apps (pairing code)) |
| `app.maps` | normal | shared | Mind maps app |
| `app.maps.pinned` | normal | shared | Mind maps pinned |
| `app.protos` | normal | shared | Prototypes app |
| `app.protos.pinned` | normal | shared | Prototypes pinned |
| `app.input` | normal | shared | Keyboard app |
| `app.learn` | normal | shared | Learn app |
| `app.learn.pinned` | normal | shared | Learn pinned |
| `app.mail` | normal or confirm | shared | Mail app (confirm to turn on) |
| `app.mail.pinned` | normal | shared | Mail pinned |
| `app.news` | normal | shared | News app |
| `app.news.pinned` | normal | shared | News pinned |
| `app.browser` | normal or confirm | shared | Browser extension app (confirm to turn on) |
| `app.usage-time` | normal | shared | Usage time app |
| `app.usage-time.pinned` | normal | shared | Usage time pinned |
| `app.memories` | normal | shared | Memories app |
| `app.memories.pinned` | normal | shared | Memories pinned |
| `app.engine-proxy` | normal | shared | Engine proxy app |
| `app.engine-proxy.pinned` | normal | shared | Engine proxy pinned |
| `app.mesh` | confirm | shared | Private network app (confirm: it starts or stops the private network) |
| `app.mesh.pinned` | normal | shared | Private network pinned |
| `app.clipboard` | normal | shared | Shared clipboard app |
| `app.clipboard.pinned` | normal | shared | Shared clipboard pinned |
| `app.editor` | normal | shared | Editor app |
| `app.editor.pinned` | normal | shared | Editor pinned |
| `app.music` | normal | shared | T-Music app |
| `app.vpn` | normal | shared | VPN app |
| `app.skip-ads` | normal | shared | Skip ads app |
| `app.floating-ball` | normal | shared | Floating ball app |
| `app.remote-adb` | normal | shared | Remote ADB app |
| `app.bluetooth-battery` | normal | shared | Bluetooth battery app |
| `app.screenshot` | page | device | Screenshot app (the Mac app's menu bar menu, Screenshot Tools) |
| `browser.default` | normal | device | Agent sessions use |
| `browser.remote-access` | page | device | Let my other computers use this browser (Settings, Browser, Other computers, on this computer’s own page) |
| `browser.paired` | page | device | Paired browsers (Settings, Browser (pairing code)) |
| `mail.enabled` | normal or confirm | shared | Mail (confirm to turn on) |
| `mail.accounts` | page | shared | Mailboxes (Settings, Mail) |
| `news.feeds` | page | shared | News feeds (Settings, News) |
| `learn.enabled` | normal | shared | English learning |
| `learn.collect` | normal | shared | Collect words from translations |
| `learn.daily-goal` | normal | shared | Daily goal |
| `learn.starter` | normal | shared | Starter list |
| `learn.retention` | normal | shared | Desired retention |
| `learn.english-mode` | normal | shared | English learning mode |
| `usage.record-buttons` | normal | shared | Record button use |
| `usage.record-time` | normal | shared | Record time |
| `usage.weekly-digest` | normal | shared | Write a weekly digest |
| `editor.auto-save` | normal | shared | Editor: save automatically |
| `editor.word-wrap` | normal | shared | Editor: word wrap |
| `engine-proxy.enabled` | confirm | device | Use the proxy for this engine and its terminals |
| `private-network.proxy-port` | confirm | device | Private network proxy port |
| `private-network.routes` | confirm | device | Home networks reachable through this computer |
| `clipboard.share` | normal or confirm | shared | Shared clipboard per device (confirm when a device starts sharing) |
| `plugins.installed` | page | shared | Installed plugins (Settings, Apps and plugins) |
| `plugins.listeners` | page | shared | Claude listener hooks (Settings, Apps and plugins) |
| `widget.language` | normal | shared | Language of the desktop window and notices |
| `widget.enabled` | normal | device, `--engine` | Desktop window |
| `widget.dim-when-idle` | normal | device, `--engine` | Dim the window when idle |
| `widget.show-activity` | normal | device, `--engine` | Show activity in the window |
| `widget.line-pass-through` | normal | device, `--engine` | Clicks pass through the line |
| `widget.clip-bubble` | normal | device, `--engine` | Show copies at the edge line |
| `widget.clip-history` | normal | device, `--engine` | Clipboard history with Shift+Command+V |
| `connection.public-address` | confirm | device, `--engine` | Public address |
| `connection.one-way` | page | device | One-way connections and tokens (Settings, Connection details, Advanced) |
| `connection.connect` | page | device | Connect a remote engine (Settings, Connection details (pairing code)) |
| `connection.remote-access` | page | device | Let other clients connect to this one (Settings, Connection details (pairing codes and tokens)) |

Parts of the Settings pages without an entry:

- `agent-skills`: a status with Install buttons; which skills are installed is skills.*.
- `browser-skill`: the same choice as skills.browser.
- `browser-workflows`: saved browser steps, not a setting (tcli browser workflow).
- `browser-sites`: the site library, not a setting (tcli site).
- `browser-app`: the pairing state of T-Browser; pairing is done on the page.
- `browser-app-profile`: shows the profile folder; nothing to change.
- `key-haptics`: kept in this browser only, so no server can change it.
- `reminders`: kept in this browser only, so no server can change it.
- `settings-sync`: a status line with Sync now; nothing to choose.
- `device-plugins`: the state of plugins on a device; installing and removing is done on the page.
- `usage-time`: the Time view, not a setting.
- `usage-memories`: the Memories view, not a setting.
- `usage-top`: a view of the recorded data.
- `usage-unused`: a view of the recorded data.
- `usage-store`: a view of the recorded data.
- `environment`: a read-only table of tools.
- `version-info`: the version and its check (tcli system).
- `agent-history`: the record of changes by agent sessions itself (tcli settings history).
