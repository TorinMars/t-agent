// The registry of every state key the server keeps in its key / value tables (`system_state` and `engine_identity`), with its scope. The server
// twin of public/js/local-keys.js. Rule: "One experience on every device and engine" in AGENTS.md: state that describes the person and their work is
// kept on the server and shared by all linked engines; what stays on one machine says why. See docs/design/server-state-keys.md.
//
// Scopes:
//   shared    synced to every linked engine, company computers included; `how` names the sync that carries it
//   personal  the person's own data: kept on the normal machines (synced between them), a company computer keeps only a cache and a hand-over
//             queue ("Company computer" in docs/design/linked-device-settings.md); `how` names the sync
//   device    this machine only; `how` says why (its connections, its identity, its hardware, a choice made for this machine, data of its own tasks)
//   runtime   the state of a process, a sync's bookkeeping or a cache that is rebuilt; `how` says of what
//
// A key is a fixed name or a pattern with placeholders (`<owner>`, `<plugin>`, `<host>`, `<task>`), each standing for any non-empty text. The most
// specific declaration wins (`attention-notify:<plugin>:<owner>` over `attention-notify:<owner>`).
//
// Enforcement: guard(db) (db/index.js) makes the database refuse a row with an undeclared key (a temporary trigger on insert and on a changed key
// that calls back into declared(); the error is UNDECLARED_STATE_KEY and names the key), and test/server-state-keys.test.js scans the server's
// sources for every key they read or write and fails when one is not declared here, when a declared key is no longer used, or when the table in
// docs/design/server-state-keys.md lists other keys or scopes. `concern`: the scope this key has today looks wrong for the rule; it is kept as it is
// until the feature that owns it moves it (listed in the doc, "Keys whose scope looks wrong").

const STORES = Object.freeze(['system_state', 'engine_identity']);
const SCOPES = Object.freeze(['shared', 'personal', 'device', 'runtime']);

const S = 'system_state';
const E = 'engine_identity';

// [store, key, scope, how, owner file, concern?]
const KEYS = Object.freeze([
  // Settings sync groups (services/settings-sync.js, "Settings sync across linked devices" in docs/design/settings-sync.md).
  [S, 'translator:<owner>', 'shared', 'settings sync, group translate (encrypted); its DeepSeek and GLM keys are the older copies of the provider keys (see claude-backends and agent-backends)', 'services/translator.js'],
  [S, 'speech:<owner>', 'shared', 'settings sync, group voice (encrypted); its key is the older copy of the Bailian key (see learn-voice)', 'services/speech.js'],
  [S, 'oss-images:<owner>', 'shared', 'settings sync, group oss (encrypted)', 'services/oss-images.js'],
  [S, 'upload_backup_v1', 'runtime', 'the last backup run of the files this computer keeps: times and an error code', 'services/upload-backup.js'],
  [S, 'oss_agent_access_v1', 'shared', 'settings sync, group oss-agent-access', 'services/oss-agent-settings.js'],
  [S, 'agent-config:<owner>', 'shared', 'settings sync, group agent-config: the Claude defaults (a "codex" part an older engine still sends is ignored and dropped on the next write); the per-server overrides and push results in the same row stay here (keyed by "local" and this machine\'s remote_servers row ids)', 'services/agent-config.js'],
  [S, 'attention-summary:<owner>', 'shared', 'settings sync, group attention-summary (encrypted)', 'services/attention-summary.js'],
  [S, 'attention-guide:<owner>', 'shared', 'settings sync, group attention-guide: dismissed and pageOnly; paired and tested in the same row stay here (what was done on this machine)', 'services/attention-guide.js'],
  [S, 'attention-notify:<owner>', 'shared', 'settings sync, group notify-rules (encrypted)', 'services/attention-notify.js'],
  [S, 'attention-plugin:<plugin>:<owner>', 'shared', 'settings sync, group notifier-plugins (encrypted)', 'services/attention-notify.js'],
  [S, 'main_engine_v1', 'shared', 'settings sync, group main-engine: which linked engine holds the core configuration (instance id and name); every engine agrees on it', 'services/main-engine.js'],
  [S, 'task_list_hidden_instances_v1', 'shared', 'settings sync, group task-list-devices (as engine instance ids)', 'routes/task-list-prefs.js'],
  [S, 'browser_site_v1:<host>', 'shared', 'settings sync, group browser-sites (merged per site)', 'services/browser-sites.js'],
  [S, 'browser_sites_tombstones_v1', 'shared', 'settings sync, group browser-sites (the deleted sites)', 'services/browser-sites.js'],
  [S, 'browser_workflow_v1:<workflow>', 'shared', 'settings sync, group browser-workflows (merged per workflow)', 'services/browser-workflows.js'],
  [S, 'browser_workflows_tombstones_v1', 'shared', 'settings sync, group browser-workflows (the deleted workflows)', 'services/browser-workflows.js'],
  [S, 'browser_workflow_runs_v1', 'shared', 'settings sync, group browser-workflows (the run records: the newest 10 of each workflow, none older than 30 days)', 'services/browser-workflows.js'],
  [S, 'browser_bookmarks_v1', 'shared', 'settings sync, group browser-bookmarks (for engines without bookmarks:chunks: the part of the bookmarks of T-Browser that fits 2 MB, merged per record, the newer wins)', 'services/browser-bookmarks.js'],
  [S, 'browser_bookmarks_chunk_v1:<bucket>', 'shared', 'the bookmark sync between engines (services/bookmark-chunk-sync.js): every bookmark of T-Browser with the deletion marks, one row per bucket, merged per record, the newer wins', 'services/browser-bookmarks.js'],
  [S, 'android_skip_rules_v1', 'shared', 'settings sync, group android-skip-rules (the Android app\'s rule sets, their switches and the apps where skipping is off; merged per set, per app and for the built-in switch, a deleted set is a tombstone)', 'services/android-skip-rules.js'],
  [S, 'vpn:<owner>', 'shared', 'settings sync, group vpn (encrypted): the subscription address of the Android app\'s VPN profile, how often each engine fetches it, the apps the VPN carries, and the added subscriptions (id, name, address, interval, the time and engine of each edit) with the tombstones of deleted ones, merged per entry, and the person\'s own routing rules (with their tombstones, merged per rule)', 'services/vpn.js'],
  [S, 'agent_report_v1:<id>', 'shared', 'settings sync, group agent-reports (merged per report)', 'services/agent-reports.js'],
  [S, 'agent_reports_tombstones_v1', 'shared', 'settings sync, group agent-reports (the removed and pruned reports)', 'services/agent-reports.js'],
  [S, 'ui_usage_v1', 'shared', 'settings sync, group usage-record: the "Record button use" switch of the usage data', 'services/ui-events.js'],
  [S, 'usage_time_record_v1', 'shared', 'settings sync, group usage-time-record: the "Record time" switch of the usage time', 'services/usage-time.js'],
  [S, 'usage_memories_digest_v1', 'shared', 'settings sync, group usage-memories-digest: the "Write a weekly digest" switch of the memories', 'services/usage-time.js'],
  [S, 'restart_continue_v1', 'shared', 'settings sync, group restart-continue: the "Continue interrupted sessions after a restart" switch ({ enabled: false } while off, no row while on, the default); a preference of the person, so every engine follows it', 'services/restart-continue.js'],
  [S, 'learn_enabled_v1', 'shared', 'settings sync, group learn-enabled: the "English learning" switch (Learn on or off; no row while on); also the older engines\' twin of the app `learn` in apps_enabled_v1, written together with it', 'services/learn-enabled.js'],
  [S, 'learn-voice:<owner>', 'shared', 'settings sync, group learn-voice (encrypted): the Bailian key (the one key of Alibaba Cloud: the voice input uses it too) and the workspace id of the Learn voice (empty while only the key is known)', 'services/learn-voice-keys.js'],
  [S, 'claude-backends:<owner>', 'shared', 'settings sync, group claude-backends (encrypted): the DeepSeek key (the one key: the translator uses it too) and the models of Claude terminals that run on another backend', 'services/claude-backends.js'],
  [S, 'agent-backends:<owner>', 'shared', 'settings sync, group agent-backends (encrypted): the GLM key (the one key: the translator uses it too), region and models (a "codexModel" field of an older engine is ignored and dropped on the next write); the DeepSeek key stays in claude-backends', 'services/agent-backends.js'],
  [S, 'claude_chat_v1:<task>:<terminal>', 'device', 'data of its own tasks: the model, permission mode and effort of one Claude chat session, that it opened an existing conversation, its token and cost totals, until when a page showed it and when its terminal was started', 'routes/terminal.js'],
  [S, 'claude_chat_models_v1:<backend>', 'device', 'its hardware and login: the models Claude Code last listed on this machine for Official (a provider session lists the configured models of its backend), offered before a chat process runs', 'routes/terminal.js'],
  [S, 'claude_chat_max_live_v1', 'device', 'its hardware: how many Claude chat processes may run at once on this machine', 'services/claude-chat-settings.js'],
  [S, 'linked_answers_v1', 'shared', 'settings sync, group linked-answers: the "Accept answers to requests from linked devices" switch ({ enabled: false } while off, no row while on, the default)', 'services/linked-answers.js'],
  [S, 'access_alerts_v1', 'shared', 'settings sync, group access-alerts: the "Alert me about new devices" switch of the access log', 'services/access-log.js'],
  [S, 'shared_rules_v1', 'shared', 'settings sync, group shared-rules: the Claude rules shared by every engine ({ content }); each engine writes them to its shared rules file and imports it in CLAUDE.md', 'services/shared-rules.js'],
  [S, 'plugins_installed_v1', 'shared', 'settings sync, group plugins-installed: the plugins of the market every engine installs (an entry per plugin with its time, a removal is a tombstone; merged per plugin); each engine installs or removes them itself', 'services/plugins-everywhere.js'],
  [S, 'clipboard_clear_v1', 'shared', 'the shared clipboard sync (services/clipboard-sync.js): the last Clear all of the history, which every engine applies', 'services/clipboard-store.js'],
  [S, 'clipboard_clear_unpinned_v1', 'shared', 'the shared clipboard sync (services/clipboard-sync.js): the last Clear unpinned of the history, which every engine applies', 'services/clipboard-store.js'],
  [S, 'attention_assignees_v1', 'shared', 'settings sync, group attention-assignees: the assignees of T-Attention (name, short label, session, tags, order; merged per assignee, the later change wins, a removal is a tombstone)', 'services/attention-assignees.js'],
  [S, 'attention_steward_v1', 'shared', 'settings sync, group attention-steward: the steward of T-Attention (its session, on or off, rewriting, the daily brief, the model, the permission mode and whether spoken answers are read aloud; one record, the later change wins)', 'services/attention-steward.js'],
  [S, 'apps_enabled_v1', 'shared', 'settings sync, group apps-enabled: which apps of the registry are on (an entry per app with its choice, its time and the engine that chose it; merged per app, the later choice wins; no entry means the registry\'s default); its entry `learn` and `learn_enabled_v1` are one choice, written together. The pins are not here: they are the key h5-apps-pinned of the shared page state', 'services/apps-enabled.js'],
  [S, 'agent_skills_wanted_v1', 'shared', 'settings sync, group agent-skills-wanted: which of T-Agent\'s own skills (t-attention, tcli, browser) every engine installs; each engine applies it to itself', 'services/agent-skills-wanted.js'],
  // Syncs of their own.
  [S, 'page_state_v1:<owner>', 'shared', 'the shared page state sync (services/page-state.js); it holds among others h5-chat-translate-used, how often the person translated a word of a chat reply by Option+click; and the quick phrases of the chat view (`phrases`, docs/design/claude-chat-composer.md)', 'services/page-state.js'],
  [S, 'task_order_v1', 'shared', 'the shared task order sync, last writer wins (services/task-order.js)', 'services/task-order.js'],
  [S, 'telegram_sender', 'shared', 'the Telegram sender choice, sent to every linked device (PUT /v1/attention/notify-relay/sender), newest wins', 'services/attention-relay.js'],
  [S, 'learn_v1:<owner>', 'personal', 'the Learn sync: the learning settings (services/learn-sync.js)', 'services/learn.js'],
  [S, 'learn_v1_sync:<owner>', 'personal', 'the Learn sync: the version clock of the learning settings', 'services/learn.js'],
  [S, 'learn_level_v1:<owner>', 'personal', 'the Learn sync: the estimated English level with its version clock (the newest estimate wins; a company computer keeps a read-only copy)', 'services/learn.js'],
  [S, 'ui_usage_clear_v1', 'personal', 'the usage data sync (services/ui-events-sync.js): the last Clear of the merged usage data, which every engine applies', 'services/ui-events.js'],
  [S, 'usage_time_clear_v1', 'personal', 'the usage time sync (services/usage-time-sync.js): the last Clear of the Time tab, which every engine applies', 'services/usage-time.js'],
  [S, 'usage_memories_clear_v1', 'personal', 'the usage time sync (services/usage-time-sync.js): the last Clear of the Memories tab, which every engine applies', 'services/usage-time.js'],
  // This machine only.
  [S, 'agent_changes_v1', 'device', 'the record of what the agent sessions of this engine changed with tcli (settings and operations), with what is needed to undo a change on this machine', 'services/agent-settings.js'],
  [S, 'attention_widget_settings_v1', 'device', 'the desktop window of this Mac: its switch and window preferences; its `language` field alone is shared (settings sync, group widget-language)', 'services/attention-widget.js'],
  [S, 'task_list_hidden_devices_v1', 'device', 'hidden devices named by page-relative keys (local, remote:<row id>) whose engine instance id is not known: they mean something only here', 'routes/task-list-prefs.js'],
  [S, 'android-notices:<owner>', 'device', 'this machine\'s phone connection: the phones seen here and the notices waiting for them (encrypted)', 'services/android-notices.js'],
  [S, 'attention-notify:<plugin>:<owner>', 'device', 'a notifier plugin\'s own state, such as the Telegram session: one login per device (settings sync group telegram)', 'services/attention-notify.js'],
  [S, 'plugins_installed_seed_v1', 'device', 'whether this engine already added the plugins it had installed to the shared list of plugins (the first-run start, once per machine): it is about what this machine had', 'services/plugins-everywhere.js'],
  [S, 'agent_skills_v1', 'device', 'what the agent skills installer wrote on this machine (a hash and time per agent and skill), so a hand-edited skill file is not replaced by the automatic update: it describes files of this machine', 'services/agent-skills.js'],
  [S, 'service_links_v1', 'device', 'the service links of this machine and their tokens', 'services/service-links.js'],
  [S, 'settings_sync_keypair_v1', 'device', 'this machine\'s key pair for the sync envelopes (the private key encrypted)', 'services/settings-sync.js'],
  [S, 'personal_outbox_v1', 'device', 'writes of the person\'s own data that did not reach the main engine yet (per feature, in order, deleted once it confirms; never a copy of the data): it exists only until this machine can reach the main engine', 'services/personal-home.js'],
  [S, 'tcli_deleted_sessions_v1', 'device', 'the conversations of the agent terminals of this machine\'s tasks that were deleted (task, terminal, title, Claude conversation id, when; the newest 200, none older than 30 days), so `tcli session send` can continue one in a new terminal: data of its own tasks, which other engines reach through the link (GET /v1/tcli/sessions)', 'services/session-directory.js'],
  [S, 'attention_main_v1', 'device', 'T-Attention tasks on the main engine: the provisional ids this engine gave to tasks it created while the main engine was away (and the real ids they became), the ids of its own tasks from before they moved to the main engine, and whether this engine was the main one (so its ids stay on the next one); no task data', 'services/attention-main.js'],
  [S, 'device_tier_v1', 'device', 'the "Company computer" flag of this machine', 'services/device-tier.js'],
  [S, 'sign_in_handover_v1', 'device', 'whether this machine accepts sign-in hand-overs from its linked engines (Settings → Connection): a choice about logins to this machine', 'services/sign-in-handover.js'],
  [S, 'peer_fs_v1', 'device', 'whether linked sessions may read this machine\'s files (settings sync group peer-fs: device)', 'services/peer-fs-settings.js'],
  [S, 'engine_exec_v1', 'device', 'whether the main engine may run commands and copy files on this machine (Settings → Connection): this machine\'s own permission, a choice about what may run here (settings sync group engine-exec: device)', 'services/engine-exec-settings.js'],
  [S, 'mail_accounts_v1', 'device', 'the mail reader\'s accounts (address, IMAP server, authorization code, colour) and its on/off switch, sealed as a whole with the session secret: kept on the main engine only, and read by the other engines through it over the service link (services/mail-home.js: nothing is copied); while no main engine is marked each engine keeps its own, and they are handed to the main engine once one is marked', 'services/mail.js'],
  [S, 'news_seeded_v1', 'device', 'that the default feeds of the News app were added to this engine\'s database (once, so a removed default does not come back): the feeds live in this database, on the main engine (services/news-home.js: nothing is copied)', 'services/news.js'],
  [S, 'rule_sync_v1', 'device', 'the role of the removed rules and skills sync, left by an older version: read once at start (a former source carries its shared rules file over into shared_rules_v1), then deleted', 'services/shared-rules.js'],
  [S, 'phone_bookmarks_v1', 'device', 'the phones that sync their bookmarks with this engine (id of the install, name, token hash, last sync)', 'services/phone-bookmarks.js'],
  [S, 'browser_ext_v1', 'device', 'the browsers paired with this machine (token hashes; each row has a kind, extension or app)', 'services/browser-bridge.js'],
  [S, 'browser_default_v1', 'device', 'which kind of paired browser (the Chrome extension or the T-Browser app) this machine\'s agent sessions use when both are online, or none (the one that connected last): a fact about the browsers paired on this computer', 'services/browser-bridge.js'],
  [S, 'browser_remote_v1', 'device', 'the use of this computer\'s T-Browser by linked computers (the switch and who used it last) and the linked computers last seen to have one: it opens this computer\'s signed-in sites, so only this computer\'s person turns it on', 'services/browser-remote-access.js'],
  [S, 'browser_permissions_v1', 'device', 'the saved browser permissions of this machine\'s sessions and the default mode of a new handover: a rule names a session of this engine and only this engine\'s bridge reads it', 'services/browser-approvals.js'],
  [S, 'browser_answers_v1', 'device', 'how the browser questions of this machine\'s sessions ended (allowed, denied, expired; where from): the chat\'s step rows. A question names a session of this engine, and linked engines\' pages read it from this engine', 'services/browser-approvals.js'],
  [S, 'access_log_v1', 'device', 'when this machine\'s access log started (sessions signed in before it are learned without an alert); the log is this machine\'s own', 'services/access-log.js'],
  [S, 'access_alert_items_v1', 'device', 'the newest new-device alerts of this machine\'s access log (item id, device, title), so "Not me" on one signs that device out here', 'services/access-log.js'],
  [S, 'single_user_id', 'device', 'the login that owns this machine\'s data', 'services/single-user.js'],
  [S, 'updated_notice_v1:<owner>', 'device', 'the update of this machine the person has not acknowledged yet; the dialog of any linked page acknowledges it here through /v1/updated-notice', 'services/updated-notice.js'],
  [S, 'terminal_pending_deletes_v1', 'runtime', 'the sessions of this machine the person deleted with Undo and their deadlines, so a restart finishes the delete instead of bringing the session back', 'services/terminal-delete-later.js'],
  [S, 'updated_running_v1', 'runtime', 'the version this service ran at its last start, to notice an update', 'services/updated-notice.js'],
  [S, 'vpn_engine_proxy_v1', 'device', 'whether this engine runs its mihomo core as a local proxy for its own traffic and its terminals, the port it listens on (127.0.0.1 only), the mode (process, system proxy or TUN, process when missing) and the subscription of the shared list it starts with (the default when missing): it describes this computer\'s network, so each engine has its own', 'services/vpn-core-proxy-setting.js'],
  [S, 'phone_config_v1', 'device', 'the settings the Android apps of this engine (the main engine) reported: id of the install, name, app version, whether agents may change them, and each value; the changes that wait for a phone are memory only', 'services/phone-config.js'],
  [S, 'clipboard_phones_v1', 'device', 'the Android apps of the shared clipboard that talk to this engine (the main engine) and each one\'s switch "Share this phone\'s clipboard": id of the install, name, last seen', 'services/clipboard-phones.js'],
  [S, 'clipboard_device_v1', 'device', 'the switch "Share this device\'s clipboard": it describes this computer, so that one machine can be paused without turning the app off everywhere', 'services/shared-clipboard.js'],
  [S, 'mesh_v1', 'device', 'the private network of this engine (docs/design/private-network.md): the subnet, the hub (address, port, public key), this computer\'s gateway routes and proxy port, and the members this engine registered on the hub (engine-neutral id, name, public key, address, routes); in phase 1 only the engine that holds the hub\'s control key (the main engine) acts on it, and the WireGuard private key is never stored here (a 600 file in the mesh folder)', 'services/mesh.js'],
  [S, 'remote_adb_v1', 'device', 'the two ports Remote ADB listens on at 127.0.0.1 of this engine (connect and pairing; the defaults 15555 and 15556 when missing) and the TCP-mode port of the phone (default 5555): free ports are a fact of this computer, so each engine has its own', 'services/remote-adb.js'],
  [S, 'vpn_token_v1:<owner>', 'device', 'the hash of the token in this engine\'s VPN profile address (the address another Clash app subscribes to): the address names this engine, so each engine has its own token', 'services/vpn.js'],
  [S, 'task_link_visibility_v1', 'device', 'which links may see which task of this machine (its own tasks and links)', 'services/task-visibility.js'],
  [S, 'restart_unsettled_v1', 'device', 'the terminals of this machine that a restart cut off and nobody handled yet (ids, what happened, when, which boot), at most 24 hours, so the next restart still lists them; shells exist on this machine only', 'routes/terminal.js'],
  [S, 'live_turns_v1', 'device', 'what the agent of each live Claude terminal of this machine was doing (in a turn, waiting for an answer) and when, and when a restart typed its continue prompt, so a restart continues a turn that was cut off; a sibling of live_terminals_v1, which older engines keep reading as before; shells exist on this machine only', 'routes/terminal.js'],
  [S, 'live_terminals_v1', 'device', 'the terminals of this machine whose shell was live, with when each was last used, so a service restart brings them back; shells exist on this machine only', 'routes/terminal.js'],
  [S, 'terminal_order_v1:<task>', 'device', 'the order of the terminals of a task of this machine; other engines read it through the link with the task', 'routes/terminal.js'],
  [S, 'update_source_v1', 'device', 'the choice "Get updates from" of this engine (automatic, the main engine, GitHub): which of the two an engine can reach is a fact of its network, so each engine has its own', 'services/update-source.js'],
  [S, 'update_background_v1', 'device', 'the switch "Update in the background" of this engine (on when missing): it describes what this computer\'s service does by itself, so each engine has its own', 'services/update-prepare.js'],
  [S, 'public_address_v1', 'device', 'the web address people reach this engine at behind a reverse proxy (Settings → Info → Public address): every engine sits behind its own name, so it is set per engine and never copied to another', 'services/public-address.js'],
  [S, 'remote_engine_names_v1', 'device', 'which remote_servers rows of this machine take their name from their engine (row ids are machine-relative)', 'services/engine-name.js'],
  // State of a process, a sync's bookkeeping, caches.
  [S, 'restart_all_v1', 'device', 'the request \'Restart all\' this engine keeps while it restarts itself and the engines connected to it (mode, phase, target version, the engine ids it sent the update to): one engine coordinates it, the one whose page asked, and every page of that engine sees it', 'services/restart-all.js'],
  [S, 'update_state', 'runtime', 'the progress and result of the last update of this machine', 'services/update-manager.js'],
  [S, 'update_prepared_v1', 'runtime', 'the update this machine has downloaded ahead (version, commit, time, whether its packages were fetched) and the version its packages were last fetched for', 'services/update-prepare.js'],
  [S, 'settings_sync_v1', 'runtime', 'the settings sync\'s clocks and value hashes per group', 'services/settings-sync.js'],
  [S, 'settings_sync_peers_v1', 'runtime', 'the settings sync\'s state per peer', 'services/settings-sync.js'],
  [S, 'sign_in_handover_used_v1', 'runtime', 'the ids of sign-in hand-overs already used, each until it expires (at most a minute and a half), so a hand-over works once', 'services/sign-in-handover.js'],
  [S, 'linked_web_addresses_v1', 'runtime', 'a cache of the web addresses and the hand-over switch each linked engine told while online, for the page\'s "Continue on" and app.json', 'services/sign-in-handover.js'],
  [S, 'linked_last_tasks_v1', 'runtime', 'a cache of the task names last read from each linked engine, shown dimmed while it is offline', 'services/linked-last-tasks.js'],
  [S, 'page_state_peers_v1', 'runtime', 'the shared page state sync\'s state per peer', 'services/page-state.js'],
  [S, 'learn_sync_peers_v1', 'runtime', 'the Learn sync\'s change numbers per peer', 'services/learn-sync.js'],
  [S, 'learn_sentences_day_v1:<owner>', 'runtime', 'the day and the count of the example sentences this engine asked the model for today (a budget per engine, at most 10 a day)', 'services/learn-sentences.js'],
  [S, 'learn_listen_sets_v1:<owner>', 'runtime', 'a cache of the listening sets (Listen) made by this engine\'s chat model, the newest 20; made again from the recent words when wanted, and a company computer asks its home', 'services/learn-listen.js'],
  [S, 'learn_home_v1', 'runtime', 'on a company computer: the last summary of the normal machine that keeps its learning data', 'services/learn-sync.js'],
  [S, 'ui_usage_sync_peers_v1', 'runtime', 'the usage data sync\'s change numbers and tiers per peer', 'services/ui-events-sync.js'],
  [S, 'ui_usage_home_v1', 'runtime', 'on a company computer: the normal machine its usage data was last handed to', 'services/ui-events-sync.js'],
  [S, 'mindmap_sync_peers_v1', 'runtime', 'the mind map sync\'s change numbers, tiers and hand-over per peer', 'services/mindmap-sync.js'],
  [S, 'mindmap_home_v1', 'runtime', 'on a company computer: the normal machine its mind maps were last handed to', 'services/mindmap-sync.js'],
  [S, 'ui_usage_seq_v1', 'runtime', 'the newest change number of the usage data, kept when rows are deleted so the numbers never go back', 'services/ui-events.js'],
  [S, 'ui_usage_engines_v1', 'runtime', 'the names of the engines whose button presses are in the usage data (a cache from the sync pages)', 'services/ui-events.js'],
  [S, 'clipboard_seq_v1', 'runtime', 'the newest change number of the clipboard history, kept when rows are removed so the numbers never go back', 'services/clipboard-store.js'],
  [S, 'clipboard_sync_peers_v1', 'runtime', 'the clipboard sync\'s change numbers and state per peer', 'services/clipboard-sync.js'],
  [S, 'usage_time_sync_peers_v1', 'runtime', 'the usage time sync\'s change numbers and tiers per peer', 'services/usage-time-sync.js'],
  [S, 'usage_time_home_v1', 'runtime', 'on a company computer: the normal machine its usage time and memories were last handed to', 'services/usage-time-sync.js'],
  [S, 'usage_time_seq_v1', 'runtime', 'the newest change number of the usage time and memories, kept when rows are deleted so the numbers never go back', 'services/usage-time.js'],
  [S, 'usage_time_engines_v1', 'runtime', 'the names of the engines whose rows are in the usage time and memories (a cache from the sync pages)', 'services/usage-time.js'],
  [S, 'usage_memories_digest_try_v1', 'runtime', 'the week and time of the last automatic try of the weekly digest, so a failing provider is asked at most every 6 hours', 'services/usage-digest.js'],
  [S, 'attention_copy_peers_v1', 'runtime', 'the T-Attention copies\' change numbers and capability per peer', 'services/attention-copy.js'],
  [S, 'attention_copy_owners_v1', 'runtime', 'the names, hosts and last-heard times of the engines whose T-Attention items are copied here (a cache from the sync pages)', 'services/attention-copy.js'],
  [S, 'attention_copy_clock_v1', 'runtime', 'the T-Attention copies\' version clock and newest change number, kept so neither goes back when rows are removed', 'services/attention-copy.js'],
  [S, 'remote_engine_instances_v1', 'runtime', 'the instance id each remote_servers row\'s engine reported in /v1/info (a cache)', 'services/engine-name.js'],
  [S, 'vpn_profile_v1:<owner>', 'runtime', 'a cache (encrypted) of the VPN profile this engine fetched from the subscription address (the default subscription): each engine fetches its own copy, so it is never synced', 'services/vpn.js'],
  [S, 'vpn_profile_v1:<owner>:<subscription>', 'runtime', 'a cache (encrypted) of the VPN profile this engine fetched from an added subscription (the one its engine proxy uses, or one the person updated now): each engine fetches its own copy, so it is never synced', 'services/vpn.js'],
  [S, 'attention_widget_page_language_v1', 'runtime', 'the language the person\'s page last used, learned from its cookie (a cache for the desktop window)', 'services/attention-widget.js'],
  // engine_identity: who this machine is.
  [E, 'instance_id', 'device', 'the identity of this engine, made once; every shared state names engines by it', 'services/engine-identity.js'],
  [E, 'terminal_hook_secret_v1', 'device', 'the secret behind the terminal hook tokens (TA_HOOK_TOKEN), so a token survives a restart; never leaves this machine', 'routes/terminal.js'],
  [E, 'schedule_grant_secret_v1', 'device', 'the secret behind the tokens of scheduled scripts (TA_SCHEDULE_TOKEN), so a token survives a restart; never leaves this machine', 'services/schedule-grants.js'],
  [E, 'name', 'device', 'the name of this engine, kept by itself and shown everywhere (settings sync group engine-name: device)', 'services/engine-name.js'],
].map(([store, key, scope, how, owner, concern]) => Object.freeze({ store, key, scope, how, owner, ...(concern ? { concern } : {}) })));

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A declared key as a regular expression: each placeholder stands for any non-empty text.
const toRegex = key => new RegExp(`^${key.split(/<[a-z]+>/).map(escape).join('.+')}$`);
// The literal part of a declared key: the longer, the more specific.
const literalLength = key => key.replace(/<[a-z]+>/g, '').length;
const MATCHERS = KEYS.map(entry => ({ entry, regex: toRegex(entry.key), weight: literalLength(entry.key) }))
  .sort((a, b) => b.weight - a.weight);

// The declaration of a stored key, or null.
function declared(store, key) {
  if (!STORES.includes(store) || typeof key !== 'string' || !key) return null;
  const hit = MATCHERS.find(({ entry, regex }) => entry.store === store && regex.test(key));
  return hit ? hit.entry : null;
}

function undeclaredError(store, key) {
  return Object.assign(new Error(`UNDECLARED_STATE_KEY: ${store} key ${JSON.stringify(String(key))} is not declared in lib/server-state-keys.js `
    + '(see "One experience on every device and engine" in AGENTS.md and docs/design/server-state-keys.md)'), { code: 'UNDECLARED_STATE_KEY' });
}

// Throws UNDECLARED_STATE_KEY for a key the registry does not declare; returns its declaration otherwise.
function assertDeclared(store, key) {
  const entry = declared(store, key);
  if (!entry) throw undeclaredError(store, key);
  return entry;
}

// Makes this database connection refuse a row of system_state or engine_identity whose key is not declared: a temporary trigger (it lives with the
// connection, never in the file, so an older version opening the same database is not affected) on every insert (upserts included) and on every
// change of a key calls ta_state_key_check, which throws. A refused write is logged once per key.
const logged = new Set();
function guard(db, { log = console.warn } = {}) {
  db.function('ta_state_key_check', { deterministic: true }, (store, key) => {
    if (declared(store, key)) return 1;
    const error = undeclaredError(store, key);
    if (!logged.has(`${store}\0${key}`)) { logged.add(`${store}\0${key}`); try { log(error.message); } catch { /* the error is thrown anyway */ } }
    throw error;
  });
  for (const store of STORES) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ta_state_key_insert_${store} BEFORE INSERT ON main.${store}
      BEGIN SELECT ta_state_key_check('${store}', NEW.key); END`);
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ta_state_key_update_${store} BEFORE UPDATE OF key ON main.${store}
      BEGIN SELECT ta_state_key_check('${store}', NEW.key); END`);
  }
  return db;
}

// Keys that a feature used and that were removed with it. Nothing reads them any more and they are no longer declared above, so `removeRetired` deletes
// their rows when the database opens (db/index.js). [store, key, what it was, when it went]
const RETIRED = Object.freeze([
  ['system_state', 'update_auto', 'the switch and history of the automatic update (settings sync group update-auto)', '2026-12-01'],
  ['system_state', 'vscode_web_enabled', 'the switch of VS Code in the browser', '2026-12-23'],
  ['system_state', 'vscode_web_idle_minutes', 'the idle minutes of VS Code in the browser', '2026-12-23'],
  ['system_state', 'vscode_license_accepted', 'the accepted license of the VS Code Server', '2026-12-23'],
].map(([store, key, was, removed]) => Object.freeze({ store, key, was, removed })));

// Deletes the rows of the retired keys. Returns how many were removed; never throws (a database that cannot do it keeps working).
function removeRetired(db, { log = console.warn } = {}) {
  let removed = 0;
  for (const { store, key } of RETIRED) {
    try { removed += db.prepare(`DELETE FROM ${store} WHERE key = ?`).run(key).changes; }
    catch (error) { try { log(`[state-keys] cannot remove the retired key ${key}: ${error.message}`); } catch { /* the database works without it */ } }
  }
  return removed;
}

module.exports = { KEYS, SCOPES, STORES, RETIRED, declared, assertDeclared, guard, removeRetired, toRegex };
