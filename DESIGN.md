# T-Agent Design Document

> This document describes the system as it is now. The history of how it got here is in `git log` (and in the release notes of each version). It used to be one large file; it is now this index plus one topic file per area in `docs/design/`. The text of the topic files is the same as before, only moved.

## How to use it

- Do not read every file. Find the area of your task in the table below and open only the topic files you need: a row is one short line, and the file's own "In this file" paragraph says what is in it. A file should stay small enough to read whole (about 60 KB; some are larger now). For a term you cannot place, `grep -rn "<term>" docs/design` finds the file.
- The architecture files are the map: what runs where, the server modules, the data and the core concepts. Read the part you need before changing an area you do not know.
- When you change a feature, update its topic file. Keep a new topic in the file of its area; add a new file (lower-case-kebab name, with a `# ` title and the "Part of" line under it) only for a new area, and add a row of at most 140 characters to the table below; details belong in the file's "In this file" paragraph (`test/doc-sizes.test.js`).
- A code comment that says `"<name>" in docs/design/<file>.md` points at a heading or a bold paragraph title with that name in that file.
- "Recent versions" stays at the end of this file: `scripts/release.js` appends one line there for every release and keeps the newest 20.

## Topic files

### Architecture (the map; start here)

| File | What is in it | Size |
| --- | --- | --- |
| [architecture-overview.md](docs/design/architecture-overview.md) | The map of the system: overview diagrams, purpose and users, deployment topology, every server module (part A to C). | 32 KB |
| [architecture-data.md](docs/design/architecture-data.md) | Data storage, the data directory (`~/.tagent`), the data model and core concepts, terminal start directory, task rename (part D and E). | 39 KB |
| [architecture-features-and-page.md](docs/design/architecture-features-and-page.md) | T-Attention data, API and tokens; mind maps; the client UI; routes, layout and input mode of the page (part F and G). | 38 KB |
| [file-editor-api.md](docs/design/file-editor-api.md) | The file editor's server API: stat, search, Java definition, git, trash, limits, capabilities. | 10 KB |

### Terminals and agent sessions

| File | What is in it | Size |
| --- | --- | --- |
| [terminals.md](docs/design/terminals.md) | PTY lifecycle and protocol, restart restore, order, agent terminals, peer file access, activity, links, clipboard. | 104 KB |
| [shared-clipboard.md](docs/design/shared-clipboard.md) | Text and images copied on one device are on the others: history, Mac watcher, merge, sync, Android, `tcli clip`. | 43 KB |
| [browser-app-android.md](docs/design/browser-app-android.md) | T-Browser for Android, the browser inside the Android app: features, engine, agent control, phases. | 31 KB |
| [app-merge.md](docs/design/app-merge.md) | Merging T-Input and T-Browser into this repository and the one Android app: design, phases, decisions. | 30 KB |
| [input.md](docs/design/input.md) | T-Input, the input method: build and tests, Android and Mac parts, voice, learned words, clipboard auto-send. | 27 KB |
| [input-architecture.md](docs/design/input-architecture.md) | T-Input: the parts and how they talk. | 3 KB |
| [input-engine.md](docs/design/input-engine.md) | T-Input: librime on macOS and Android, learning, sensitive fields. | 8 KB |
| [input-dictionaries-and-licences.md](docs/design/input-dictionaries-and-licences.md) | T-Input: dictionaries, every licence and the version pins. | 5 KB |
| [input-privacy.md](docs/design/input-privacy.md) | T-Input: what stays on the device and what may leave it. | 4 KB |
| [input-t-agent.md](docs/design/input-t-agent.md) | T-Input and T-Agent: the store of synced words, and the earlier design of voice input and pairing. | 6 KB |
| [input-phases.md](docs/design/input-phases.md) | T-Input: spikes and open questions. | 2 KB |
| [terminal-initial-command.md](docs/design/terminal-initial-command.md) | The initial command of a new plain terminal: API, when it is typed, the capability, the dialog field. | 7 KB |
| [agent-backends.md](docs/design/agent-backends.md) | Claude Code sessions on Official, DeepSeek or GLM and switching a running one: registry, settings, routes. | 36 KB |
| [agent-skills-everywhere.md](docs/design/agent-skills-everywhere.md) | Choosing T-Agent's own skills once and installing them on every linked engine. | 7 KB |
| [agent-homes.md](docs/design/agent-homes.md) | The home and environment of an agent session: Claude's config dir, login, transcripts, skills, what is removed. | 16 KB |
| [claude-backends.md](docs/design/claude-backends.md) | Claude terminals on DeepSeek's API: environment, saved key, models, settings, resume, limits, the page. | 18 KB |
| [claude-chat.md](docs/design/claude-chat.md) | Claude chat sessions, server side: the Agent SDK host, states, the API, events, history, remote engines. | 58 KB |
| [claude-chat-decisions.md](docs/design/claude-chat-decisions.md) | Decisions that wait for the person in a Claude chat: tools, shape, routes, storage, capability. | 10 KB |
| [claude-chat-tap-translate.md](docs/design/claude-chat-tap-translate.md) | Tap or Option+click translation of a word, sentence, paragraph or selection in a Claude reply. | 5 KB |
| [claude-chat-history.md](docs/design/claude-chat-history.md) | Rewind, fork, find and export of a Claude chat. | 9 KB |
| [claude-chat-background.md](docs/design/claude-chat-background.md) | Background results in a Claude chat: the turn line, the view that does not move, grouping. | 4 KB |
| [claude-chat-commands.md](docs/design/claude-chat-commands.md) | What a Claude chat does besides messages: `!` shell commands, MCP servers, command screens, routes. | 9 KB |
| [shell-notebook.md](docs/design/shell-notebook.md) | The Shell notebook, server side: the .ipynb file, the kernel, the API, events, remote engines, limits. | 22 KB |
| [open-links.md](docs/design/open-links.md) | Web links that terminal programs open, opened on the person's device; app-first links. | 24 KB |
| [plan-usage.md](docs/design/plan-usage.md) | Plan usage bars, server side: Claude plan windows, states, read schedule, the `agent-usage` API. | 9 KB |
| [tcli.md](docs/design/tcli.md) | The `tcli` command of agent sessions: environment, relay, its command groups, exit codes. | 70 KB |
| [agent-settings.md](docs/design/agent-settings.md) | `tcli settings`, `app`, `system`, `task` and session commands: registry, levels, confirmation, Undo. | 20 KB |
| [phone-settings.md](docs/design/phone-settings.md) | `tcli phone`: agent sessions read and change the Android app's settings. | 7 KB |
| [agent-reports.md](docs/design/agent-reports.md) | `tcli report`: agents report T-Agent problems and missing features from any engine. | 11 KB |
| [agent-rule-files.md](docs/design/agent-rule-files.md) | `AGENTS.md` and `CLAUDE.md` of new and existing tasks. | 1 KB |
| [shared-rules.md](docs/design/shared-rules.md) | The Claude rules shared by every linked engine, edited in Settings and written to each engine's file. | 9 KB |

### Linked devices

| File | What is in it | Size |
| --- | --- | --- |
| [service-links.md](docs/design/service-links.md) | Two services that operate each other as remote Engines: joining, tokens, linked capabilities, per-task visibility, shared task order. | 20 KB |
| [service-links-tunnel.md](docs/design/service-links-tunnel.md) | The reverse WebSocket tunnel that lets a service behind NAT be reached by its linked service. | 7 KB |
| [settings-sync.md](docs/design/settings-sync.md) | One set of settings for all linked devices: sync rounds, conflicts, the main engine, provider keys. | 54 KB |
| [shared-page-state.md](docs/design/shared-page-state.md) | The page's remembered state on the server, the same everywhere: recent sessions, merge, push, storage audit. | 54 KB |
| [server-state-keys.md](docs/design/server-state-keys.md) | The registry of every `system_state` and `engine_identity` key with its scope and sync. | 39 KB |
| [environment-compare.md](docs/design/environment-compare.md) | Settings → Connection → Environment: the tools agent sessions rely on, compared across this machine and every linked device. | 6 KB |
| [linked-device-settings.md](docs/design/linked-device-settings.md) | Reading and changing the per-device settings of a linked device from this page; the settings tabs; the "Company computer" device tier. | 25 KB |
| [peer-file-access.md](docs/design/peer-file-access.md) | Read-only file access of agent sessions to linked Engines (MCP tools, scope, the switch). | 8 KB |
| [engine-exec.md](docs/design/engine-exec.md) | The main engine runs commands and copies files on linked engines: switch, API, record, `tcli engine`, MCP. | 10 KB |
| [engine-names.md](docs/design/engine-names.md) | One name per Engine, kept by that Engine and shown everywhere. | 3 KB |
| [entry-symmetry.md](docs/design/entry-symmetry.md) | The same page from any engine: device order, default choices, labels, what still treats this machine specially. | 8 KB |
| [failover-and-one-login.md](docs/design/failover-and-one-login.md) | One login for linked engines, the offline view, offline engines' tasks, the Mac app moving engines. | 11 KB |
| [access-log.md](docs/design/access-log.md) | The access log of this machine: devices, client address, detection and alerts, signing out, API. | 12 KB |
| [passkey-login.md](docs/design/passkey-login.md) | "Sign in with a passkey": WebAuthn checks, the table, limits, the API. | 15 KB |

### The page (`/` and `/h5`)

| File | What is in it | Size |
| --- | --- | --- |
| [page-shell.md](docs/design/page-shell.md) | The page: the shell, store and loading; routes, login and manifests; wide layout and keyboard; the removed multi-column view (a note). | 21 KB |
| [page-navigation.md](docs/design/page-navigation.md) | The navigation rail, the layers and panels, the session header and the phone drawer. | 40 KB |
| [apps-and-navigation.md](docs/design/apps-and-navigation.md) | Core and app registry, navigation, layout C's migration steps and the gate for new features. | 51 KB |
| [apps-built-steps-1-5.md](docs/design/apps-built-steps-1-5.md) | What migration steps 1 to 5 built: registry, one open app, enable and pin, search bar, All apps. | 27 KB |
| [apps-built-steps-6-11.md](docs/design/apps-built-steps-6-11.md) | What migration steps 6 to 11 built: rail pins, Needs you sheet, Settings home, more apps, the gate. | 39 KB |
| [page-task-list.md](docs/design/page-task-list.md) | The task list and its sessions: rows, tabs, create dialogs, order, task menu, archive. | 76 KB |
| [task-move.md](docs/design/task-move.md) | Moving a task to another machine: what moves, refusals, pull protocol, recovery, dialogs. | 11 KB |
| [task-links.md](docs/design/task-links.md) | The web links of a task: rules, table, API, linked engines, move, `tcli task link`. | 11 KB |
| [page-terminal-and-bottom-bar.md](docs/design/page-terminal-and-bottom-bar.md) | The terminal on the page, the bottom bar and its keys, running and pending sessions. | 143 KB |
| [page-terminal-mouse-ball.md](docs/design/page-terminal-mouse-ball.md) | The terminal's mouse handle and mouse ball: scrolling, press and select, mouse reporting. | 75 KB |
| [study-spelling.md](docs/design/study-spelling.md) | Study spelling: the handle's study bubble, the letter-tile rounds, grading, automatic mode. | 76 KB |
| [continue-and-drafts.md](docs/design/continue-and-drafts.md) | The "Continue <session>" hint and draft text that follows its session across devices. | 11 KB |
| [session-switcher.md](docs/design/session-switcher.md) | The session switcher and a phone's Recent row: recent sessions, the sheet, keys, removing. | 21 KB |
| [page-files-and-settings.md](docs/design/page-files-and-settings.md) | The design sheet and file viewer, the file tree, Settings / Devices / Update, voice input, back button and rename. | 96 KB |
| [settings-rows.md](docs/design/settings-rows.md) | Settings as rows: the part and row components, saving a choice when it is made, error sentences. | 18 KB |
| [file-editor.md](docs/design/file-editor.md) | The Editor app: files in CodeMirror 6, tabs, saving, conflicts, Files panel, quick open. | 12 KB |
| [key-haptics.md](docs/design/key-haptics.md) | Vibration on key taps: the setting, where it plays, per-device value, tests. | 5 KB |
| [shell-notebook-page.md](docs/design/shell-notebook-page.md) | The page side of shell notebooks: list, view, cells, keys, editor, outputs. | 20 KB |
| [claude-chat-page.md](docs/design/claude-chat-page.md) | The page side of Claude chat sessions: view, reducer, look, side panel, requests, images, phone. | 65 KB |
| [claude-chat-composer.md](docs/design/claude-chat-composer.md) | A Claude chat's input box and the two rows under it, the composer, "/", the placeholder and the line of the suggested next message. | 22 KB |
| [deleting-and-undo.md](docs/design/deleting-and-undo.md) | Deleting with Undo: the rule, every destructive action, the server mechanism and routes. | 18 KB |
| [page-dialogs.md](docs/design/page-dialogs.md) | The one dialog pattern of the page, sheet headers and bottom sheets. | 21 KB |
| [page-motion.md](docs/design/page-motion.md) | Motion: reduce motion, what each transition does, the page's own motion rules. | 24 KB |
| [plan-usage-page.md](docs/design/plan-usage-page.md) | Plan usage in the session header: bars, states, details, pace line, other engines. | 12 KB |
| [page-attention.md](docs/design/page-attention.md) | T-Attention on the page: panel, rows, edit view, all engines in one list, Later and Undo. | 61 KB |
| [page-attention-calendar.md](docs/design/page-attention-calendar.md) | T-Attention calendar view: month, year, week and day views, events, lunar dates, search. | 28 KB |
| [page-attention-runs.md](docs/design/page-attention-runs.md) | The Runs section of a T-Attention task: outcomes, logs, live refresh, older engines. | 5 KB |
| [page-attention-needs.md](docs/design/page-attention-needs.md) | The Needs you sheet: how it opens, its shape and rows, the one count of what needs the person. | 2 KB |
| [page-attention-schedules.md](docs/design/page-attention-schedules.md) | Scheduled tasks and prompt schedules on the page: rows, edit view, runs, permissions. | 9 KB |
| [page-attention-settings.md](docs/design/page-attention-settings.md) | T-Attention's settings, plugins and the marketplace on the page, and the first-run guide. | 16 KB |
| [page-ui-icons.md](docs/design/page-ui-icons.md) | The icon library, self-drawn icons, the mapping table of every icon (update it when you add an icon) and the app icons. | 37 KB |
| [theme-choices.md](docs/design/theme-choices.md) | The project's Material Theming choices, one section per area of the screen. | 20 KB |
| [page-bundles-and-tests.md](docs/design/page-bundles-and-tests.md) | How the page bundles and lazy chunks are built, bundle size and touch targets, the page tests. | 61 KB |
| [toast.md](docs/design/toast.md) | In-app notices: banners and capsules on a phone, cards on a computer, events and feedback, the store, timings, gestures, keys. | 19 KB |
| [interface-language.md](docs/design/interface-language.md) | The English source text and the Chinese translation layer, on the page and in the Android app. | 12 KB |
| [static-asset-caching.md](docs/design/static-asset-caching.md) | Content-hash URLs, long cache, pre-compressed and combined files. | 8 KB |
| [usage-data.md](docs/design/usage-data.md) | Private tracking of button presses: what is recorded, storage, merge, the API, settings. | 21 KB |
| [usage-time.md](docs/design/usage-time.md) | Usage time and memories, server half: beats, tables, digest, sync, APIs, limits. | 21 KB |
| [usage-time-page.md](docs/design/usage-time-page.md) | Usage time and memories, the page: tabs, the beat sender, Time and Memories views. | 12 KB |
| [mind-maps.md](docs/design/mind-maps.md) | The mind map editor: one list, the main engine and copies, page, editing, import and export. | 80 KB |
| [mind-map-task-links.md](docs/design/mind-map-task-links.md) | Mind map topics linked to T-Attention tasks. | 13 KB |
| [mind-map-session-links.md](docs/design/mind-map-session-links.md) | Mind map topics bound to agent sessions: reference, message, delivery, editor marks. | 8 KB |
| [prototypes.md](docs/design/prototypes.md) | The Prototypes page and `tcli proto`: sandboxed UI designs with comments and version history. | 45 KB |
| [prototype-editing.md](docs/design/prototype-editing.md) | Editing prototypes in the page: edit model, click-to-edit, code editor, canvas, layers. | 36 KB |
| [mail.md](docs/design/mail.md) | The Mail plugin: reading IMAP mailboxes from an inbox page and `tcli mail`. | 19 KB |
| [news.md](docs/design/news.md) | The News app: RSS and Atom feeds, the main engine, fetching, parsing, the screen and the API. | 4 KB |
| [learn-english.md](docs/design/learn-english.md) | Learn English: cards, spaced review, API, meanings, mistakes, level, sync. | 91 KB |
| [learn-review-fsrs.md](docs/design/learn-review-fsrs.md) | Learn review with FSRS-6: formulas, replay and sync, new-word pace, leeches. | 19 KB |
| [learn-english-chat.md](docs/design/learn-english-chat.md) | Learn English chat: the person's conversations about English, journal, habits, API, sync. | 23 KB |
| [learn-english-coach.md](docs/design/learn-english-coach.md) | Learn English coach, server: tools, read-only SQL, plans, proposals, memory, API, sync. | 36 KB |
| [learn-english-coach-page.md](docs/design/learn-english-coach-page.md) | Learn English coach, the page: conversation, proposal cards, practice series, settings. | 24 KB |
| [learn-english-stats.md](docs/design/learn-english-stats.md) | Learn progress statistics: the `GET /api/learn/stats` view. | 4 KB |
| [learn-english-page.md](docs/design/learn-english-page.md) | The Learn page: home, practice modes, mistakes, settings, progress charts, grading. | 84 KB |
| [learn-english-voice.md](docs/design/learn-english-voice.md) | The Bailian voice of Learn: setting, key, server request and cache, page and Android audio. | 30 KB |
| [learn-english-listen.md](docs/design/learn-english-listen.md) | Listen, Learn's listening radio (server): word choice, stories, audio tracks, API. | 20 KB |
| [learn-english-approach.md](docs/design/learn-english-approach.md) | Learn practice approach: word sources and methods, preset plans, where to add a method. | 6 KB |
| [learn-spell-practice.md](docs/design/learn-spell-practice.md) | Spell: "Type it yourself" practice and English input while spelling. | 13 KB |

### T-Attention

| File | What is in it | Size |
| --- | --- | --- |
| [attention-cli-and-listener.md](docs/design/attention-cli-and-listener.md) | The `t-attention` command, the Claude listener plugin, plugin settings and agent skills. | 74 KB |
| [plugin-market.md](docs/design/plugin-market.md) | Apps and plugins: the one catalogue, plugin pages, installing on every engine. | 13 KB |
| [attention-schedules.md](docs/design/attention-schedules.md) | T-Attention scheduled and recurring tasks: data, timer, actions, runs, main-engine store. | 40 KB |
| [attention-schedule-runs.md](docs/design/attention-schedule-runs.md) | Run records of scheduled tasks, scripts on another engine and schedule grants. | 22 KB |
| [attention-prompt-schedules.md](docs/design/attention-prompt-schedules.md) | Prompt schedules: delivering a prompt, frequency warning, pause, delete warning. | 15 KB |
| [attention-copies.md](docs/design/attention-copies.md) | T-Attention read copies on every linked engine: the copy sync, an offline owner "as of", queued and refused actions, no double notification. | 13 KB |
| [attention-notifiers.md](docs/design/attention-notifiers.md) | Telling the user on another channel: rules, Telegram, email, desktop bubble, Android app. | 59 KB |
| [attention-updates.md](docs/design/attention-updates.md) | Updates of agent sessions (the list that does not interrupt) and the ask of an item that waits for the person. | 14 KB |
| [attention-desk.md](docs/design/attention-desk.md) | The T-Attention desk: stored ask and report, ticks, handing out a task, the Desk view. | 10 KB |
| [attention-steward.md](docs/design/attention-steward.md) | The steward of T-Attention: a Claude session T-Agent sets up, wakes and limits. | 28 KB |
| [attention-assignees.md](docs/design/attention-assignees.md) | T-Attention assignees and commands: shared list, delivery into a session, join and split. | 12 KB |
| [attention-desktop-window.md](docs/design/attention-desktop-window.md) | The native macOS window: launch, auth, API and merge rules, notices, panel look, live activity, settings, page link to a terminal. | 59 KB |

### Browser, files and tools

| File | What is in it | Size |
| --- | --- | --- |
| [browser-app-updates.md](docs/design/browser-app-updates.md) | T-Browser is installed and updated from its own repository (t-browser); an engine does not build or update it. | 1 KB |
| [browser-app-engine-connection.md](docs/design/browser-app-engine-connection.md) | T-Browser, the server's side: pairing with the engine, the wire, the permission gate, downloads, the Settings rows. | 37 KB |
| [browser-app-remote.md](docs/design/browser-app-remote.md) | A session on one linked computer using T-Browser on another. | 6 KB |
| [browser-app-data.md](docs/design/browser-app-data.md) | T-Browser bookmarks: the record, the merge rule and the sync between app and engines. | 9 KB |
| [browser-app-diagnostics.md](docs/design/browser-app-diagnostics.md) | T-Browser diagnostics: what is recorded, the 14-day store, `tcli browser diag`. | 6 KB |
| [browser-extension.md](docs/design/browser-extension.md) | The Chrome extension driven by `tcli browser`: parts, recordings, tabs, actions. | 92 KB |
| [browser-recording.md](docs/design/browser-recording.md) | Early actions in a recording: how the page recorder starts and reports coverage. | 9 KB |
| [browser-side-panel.md](docs/design/browser-side-panel.md) | The extension's side panel, popup, options page and in-page pill. | 21 KB |
| [browser-permissions.md](docs/design/browser-permissions.md) | Which session may use which tab and site: the gate, risky actions, approvals. | 59 KB |
| [browser-sites.md](docs/design/browser-sites.md) | The site of an address in the extension and the step texts of a command. | 4 KB |
| [browser-downloads.md](docs/design/browser-downloads.md) | Files a session downloads in the browser: tracking in the extension, the file route, `tcli browser download`. | 14 KB |
| [browser-workflows.md](docs/design/browser-workflows.md) | Browser workflows: a recording made into steps that a session runs again. | 40 KB |
| [site-library.md](docs/design/site-library.md) | What agents learn about each website (`tcli site`): entry shape, storage, sync. | 6 KB |
| [upload-oss.md](docs/design/upload-oss.md) | Image and file upload to OSS or Tencent Cloud COS: configuration, policies, limits. | 27 KB |
| [public-address.md](docs/design/public-address.md) | The "Public address" of an engine behind a reverse proxy: the card, validation, routes, the capability and which links use it | 2 KB |
| [vscode-extension-plugin.md](docs/design/vscode-extension-plugin.md) | VS Code extension plugins: format, checks, the built-in extension, packing, install. | 13 KB |
| [vscode-git.md](docs/design/vscode-git.md) | The Git view of the built-in VS Code extension: files, what it reads and writes, safety rules, how it is tested. | 4 KB |
| [machine-tools.md](docs/design/machine-tools.md) | Tools whose pages were removed in 2.88.0 and whose routes stay. | 1 KB |
| [update-check-and-versions.md](docs/design/update-check-and-versions.md) | Version source, update check and apply, background updates, engines on different versions. | 63 KB |
| [mac-app.md](docs/design/mac-app.md) | The macOS shell app T-Agent.app: window, menus, links, service control, build, updates. | 53 KB |
| [mac-screenshot.md](docs/design/mac-screenshot.md) | The Mac app's screenshot tools: hot keys, capture, drawing, pinning, text recognition. | 8 KB |
| [ios-app.md](docs/design/ios-app.md) | The iPhone app: UIKit shell, building, screens, pairing, page messages, limits. | 13 KB |
| [android-app.md](docs/design/android-app.md) | The Android app: build, updates, notifications, settings, pairing, page bridges, limits. | 91 KB |
| [android-app-delta.md](docs/design/android-app-delta.md) | The Android app's size and its delta updates: release build, keep rules, Range requests. | 15 KB |
| [android-app-settings.md](docs/design/android-app-settings.md) | The Android app's settings tree and screens, and its VPN and skip-rule routes. | 16 KB |
| [android-crash-reports.md](docs/design/android-crash-reports.md) | Android crash reports: recorder, crash store, retrace, T-Attention task, `tcli crash`. | 10 KB |
| [android-remote-adb.md](docs/design/android-remote-adb.md) | Remote ADB to the Android phone over the internet: tunnel, ports, routes, `tcli adb`, safety. | 17 KB |
| [android-bluetooth-battery.md](docs/design/android-bluetooth-battery.md) | The Android app's Bluetooth low battery reminder. | 12 KB |
| [android-edge-drawer.md](docs/design/android-edge-drawer.md) | The Android app's left edge opens the task list instead of going Back. | 6 KB |
| [android-skip-ads.md](docs/design/android-skip-ads.md) | Skipping splash ads and pop-ups in the Android app: service, rule files, sync, editing. | 22 KB |
| [android-calls.md](docs/design/android-calls.md) | The Android app's calls: alerts that ring like an incoming call. | 11 KB |
| [android-floating-ball.md](docs/design/android-floating-ball.md) | The Android floating ball, a line at a screen edge: gestures, fan, select tool, status. | 100 KB |
| [android-line-tap-through.md](docs/design/android-line-tap-through.md) | A tap on the Android app's floating line is performed on the app below (the Tap slot's default): timing, the one gesture, refusal, updates | 3 KB |
| [android-music.md](docs/design/android-music.md) | T-Music, the Android music player: library, screens, playback, playlists, lyrics. | 27 KB |
| [android-vpn.md](docs/design/android-vpn.md) | The Android app's VPN: subscription, mihomo core, VpnService, per-app rules, capture. | 90 KB |
| [android-vpn-coming-back.md](docs/design/android-vpn-coming-back.md) | The Android VPN coming back by itself after boot, update or restart. | 12 KB |
| [vpn-engine-core.md](docs/design/vpn-engine-core.md) | The mihomo core an engine runs for the engine proxy: download, config, lifecycle. | 13 KB |
| [vpn-engine-proxy.md](docs/design/vpn-engine-proxy.md) | The engine proxy: traffic of the engine and its terminals, modes, states, safety. | 28 KB |
| [private-network.md](docs/design/private-network.md) | The WireGuard private network: VPS hub, gateway, helper, control plane, `tcli mesh`. | 44 KB |
| [vpn-log.md](docs/design/vpn-log.md) | The VPN log: events of engine and phone, privacy rule, upload, `tcli vpn log`. | 15 KB |

## H. Cross-cutting rules

- **UI design**: Material Design 2 is the design specification for every screen and mockup; the page is built with MUI 9 components styled through the shared theme (`scripts/h5-shell/theme.mjs`); native macOS windows follow MD2 with AppKit controls. See `AGENTS.md` "UI design: Material Design 2, built with MUI 9"; the look of each screen is in [theme-choices.md](docs/design/theme-choices.md).

- **Language and i18n**: code, docs and UI text are English; Chinese lives only in `public/js/i18n-zh-ui.js`, `i18n-zh-server.js`, `i18n-zh-extra.js` (keyed by the exact English text), in the Android app's `res/values-zh/` and in fixtures; `test/i18n.test.js` enforces it. See "Interface language" ([interface-language.md](docs/design/interface-language.md)).
- **UI icons**: one library (Ant Design Official Icon Library, iconfont.cn collection 9402), inline SVG in `scripts/h5-shell/Icons.jsx`; self-drawn icons (`DRAWN`) or text labels where no library icon is clear; every icon-only button has an English `aria-label` and `title`. See `AGENTS.md` "UI icons" and "UI icons" in [page-ui-icons.md](docs/design/page-ui-icons.md).
- **Security**: the browser never gets an Engine token; tokens and secrets are stored hashed or encrypted and never written to logs; same-origin checks on browser mutations and WebSocket upgrades; the files API rules in C ([architecture-overview.md](docs/design/architecture-overview.md)); the preview of any path ("Preview of any path" in C) is read only and reads as the terminal user (a child process with its uid / gid when the service drops root), regular files only; untrusted Markdown (the design document sheet) shows raw HTML as text and keeps only `http(s)` / `mailto` links and `http(s)` / `data:image` images; shared Markdown stays inside the folder of `md_path`; remote file responses carry `Content-Security-Policy: sandbox`; OSC 52 never writes the clipboard silently: only right after the user's own (trusted) gesture on that terminal, otherwise after a one-line preview in the copy bar and a tap on Copy; the previewed text cannot be replaced by later output, and decode limits, replay, hidden terminals and read queries are refused (see "Copy" under "Terminal on the page"); terminal output is not stored; the clipboard shims in terminal PATH (see "Clipboard (OSC 52)" under "Terminals") only send copies to the browser through OSC 52 and never read the browser clipboard, and a dropped terminal user gets them only when it can read and run them.
- **Releases**: batch requirements until the user says all are submitted, then the targeted tests of the release, `node scripts/release.js`, commit, normal push to `origin/main`. See `AGENTS.md` "Requirement batches" and "Releases and pushing".
- **Testing**: unit tests in `test/` (`npm run test:quick` while developing), real-Chromium scripts `scripts/test-*-browser.cjs` for UI, before a release only the targeted tests of what it changes (the full set runs in CI, which runs no browser scripts: "Testing before a release" in `AGENTS.md`); bundles (`build:h5-shell`, `build:markdown`) are rebuilt when their sources change.
- **HTTP login sessions**: remote access needs HTTPS for the login cookie by default; only `CLIENT_ALLOW_HTTP=true` lets a plain-HTTP (intranet) request keep a session, and HTTPS requests always get a Secure cookie. It changes nothing else (authenticator, same-origin check, task permissions, WebSocket authentication) and never trusts a request by its IP.

## Development notes

- Tests: unit tests in `test/` (`npm run test:quick` while developing), real-Chromium scripts `scripts/test-*-browser.cjs` for the UI (Playwright is a dev dependency; Chromium is installed after `npm ci --include=dev`; the scripts support `CHROME_PATH`), and before a release only the targeted tests of what it changes ("Testing before a release" in `AGENTS.md`).
- `npm audit --omit=dev` is kept as low as non-breaking updates allow. It lists 3 findings (high, 2026-12-31), one chain: `telegram` uses its own `htmlparser2` and `domutils`, and the only fix npm offers is a breaking downgrade of `telegram` (to 1.6.5), so they stay until `telegram` is replaced (the package is archived). Update within the declared ranges with `npm audit fix --omit=dev --package-lock-only` (without `--omit=dev` it also moves dev tools), never with `--force`; a pinned package such as `mailparser` gets its pin raised by hand. `mailparser` ships its HTML packages inside its own `dist/vendor`, where npm audit does not look: read its changelog for their fixes. The full `npm audit` also lists dev tools: `nodemon` with `minimatch`, and `linkedom` with `css-select`, `css-what`, `htmlparser2` and `domutils`.
- `npm test`, `npm run test:quick` and `npm run test:changed` all run `scripts/run-tests.js` (per-file processes with time limits, timings, an input-hash skip for the expensive tests, separate worker counts for unit tests and browser scripts: "Test runner" in [page-bundles-and-tests.md](docs/design/page-bundles-and-tests.md)). The browser regressions start real Chromium windows and shells, so run the full suite alone; with other heavy work on the machine the slower ones time out (the terminal check of `scripts/test-terminal-file-links-browser.cjs` waits up to 90 s for the shell).
- CI (`.github/workflows/test.yml`, ubuntu, Node 24) runs the unit tests through the runner in four shards and the Go test of the VPN core in a job of its own ("Test runner" in [page-bundles-and-tests.md](docs/design/page-bundles-and-tests.md)). The browser scripts run only locally.
- Browser scripts wait for what the page does, never for a fixed time when something must happen: `scripts/browser-test-wait.cjs` `settled(page)` waits until no finite animation runs (a sheet slid in, a dialog faded in; MUI ripples are ignored), and a slow timer of the page (the 30 s check of an offline service, the 15 s id retry, the 10 s peek wait, the notice duration, five idle minutes) is jumped over with Playwright's clock (`page.clock.install()` before `goto`, then `page.clock.fastForward(ms)`; time still flows normally), not waited out. Product timing is never changed for a test. A fixed `waitForTimeout` is left only before a check that something does NOT happen.
- Installing through a flaky proxy: a request that stalls leaves `npm` waiting without using the CPU, and an interrupted install leaves temporary directories (`node_modules/.axios-XXXXXXXX`) that make the next install fail with `ENOTEMPTY`. Use `--fetch-timeout=20000 --fetch-retries=2` so a stalled request fails fast, and remove such directories before retrying.

## Recent versions

One line per release, added by `scripts/release.js`. The newest 20 are here; older ones are in [docs/versions-archive.md](docs/versions-archive.md), where the script moves them.

> v2.412.0 Quick phrases above the chat input box: your own short texts, per task or for all sessions, synced everywhere; agents set them with tcli phrases
> v2.412.1 A tap no longer flashes the browser's highlight over a whole block: with reading help on, a tap on a word tinted the whole reply before its card showed. The highlight is off for the whole page.
> v2.413.0 T-Input on Android: a bubble shows the pressed key, a tap on the pinyin line fixes one mistyped letter, and a sideways swipe moves the cursor.
> v2.414.0 Phone: swipe right on the session page's content to pull out the task list; the screen's far left is the system's Back again (the Android switch "Left edge opens the task list" is now off by default)
> v2.415.0 A Git view in the VS Code extension (0.3.0): branch tree, commit graph with filters, changed files, checkout, Update, pull into the current branch, compare with current
> v2.415.1 Hand-made buttons, rows and links tint while you hold them: the browser's tap flash is off, so they had no press feedback left.
> v2.415.2 Mac: Shift switches Chinese and English in apps that deliver each modifier change twice (likely VS Code and other Chromium apps); an off-by-default Shift trace
> v2.415.3 Maintenance: the WebSocket and mail libraries are updated (npm audit: 9 findings down to 3), old copies of the private network helper are removed by themselves, the nightly run removes merged worktrees, and AGENTS.md and DESIGN.md are a third smaller
> v2.415.4 A release builds and uploads the Android app and the private network helper only when their sources changed: each has its own version (android_version and mesh_version in VERSION.json), and an unchanged one is a link to the release that holds it.
> v2.415.5 The page's bundle files keep their names from one build to the next and are asked for by content hash through an import map: a release changes far fewer bytes, branches no longer conflict on built files, and only releases commit them.
> v2.416.0 Claude chat: three editable favourite model and effort combinations at the top of the model menu, synced on every device
> v2.416.1 The Recent sessions sheet is pulled out of the Recent row in touch input mode: it follows the finger and collapses back into the row
> v2.416.2 Mac input method: the Chinese or English label stays under the text cursor while a field is active (near the mouse pointer in apps that give no cursor position)
> v2.416.3 Mac input method: back to English on every switch of app or text field
> v2.416.4 Mac input method: no label in apps that report no text cursor (no more label by the mouse pointer or on plain clicks)
> v2.417.0 A notification click selects the task on the T-Attention desk instead of opening the edit dialog; the Translate button shows after any mouse selection in a chat reply; Recent rows show a round task icon in place of the task name; the DeepSeek tag reads DS
> v2.418.0 Chat sessions ask for a name after /clear, and /rename changes the session name in chat and terminals
> v2.418.1 Fixed a T-Input crash when keys or field switches arrived while the label asked an app for the cursor; screenshot shortcuts work while a T-Agent menu is open in the Mac app
> v2.418.2 A click on the Mac menu bar mode icon switches Chinese and English; right, Control or Option click opens the menu
> v2.419.0 A version that needs no restart now installs by itself, and an open page offers Refresh; an installed Mac T-Input is rebuilt and replaced by itself and loads the next time it is used
