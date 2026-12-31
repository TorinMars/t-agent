CREATE TABLE IF NOT EXISTS tasks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT    NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'todo',
  priority   TEXT    NOT NULL DEFAULT 'normal',
  due_date   TEXT,
  md_path    TEXT,
  technical_path TEXT,
  readme_path TEXT,
  agent_path TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Schema 10: when the task was archived (ISO 8601 UTC); NULL while it is in use. See services/task-archive.js.
  archived_at TEXT
);

-- Task groups. doing/todo/done are system groups that cannot be modified; other groups are managed by users.
-- tasks.status stores the group_key, for compatibility with existing task data.
CREATE TABLE IF NOT EXISTS task_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   TEXT    NOT NULL,
  group_key  TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system  INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, group_key),
  UNIQUE(owner_id, name)
);

CREATE INDEX IF NOT EXISTS idx_task_groups_owner
  ON task_groups(owner_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS bookmarks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT    NOT NULL,
  url        TEXT    NOT NULL,
  icon       TEXT,
  group_name TEXT    NOT NULL DEFAULT 'Default',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS task_todos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL,
  content    TEXT NOT NULL,
  completed  INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_todos_task_id
  ON task_todos(task_id, sort_order, created_at);

-- The web links of a task (schema 32, services/task-links.js, docs/design/task-links.md). added_by: '' the person, else the kind of program that added
-- it through tcli. A link goes with a task that is deleted.
CREATE TABLE IF NOT EXISTS task_links (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL,
  url        TEXT NOT NULL,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  added_by   TEXT NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_links_task_id
  ON task_links(task_id, sort_order);

CREATE TABLE IF NOT EXISTS system_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS remote_access_tokens (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes      TEXT NOT NULL DEFAULT 'tasks:read',
  last_used_at DATETIME,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at  DATETIME
);

CREATE TABLE IF NOT EXISTS remote_servers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id      TEXT NOT NULL,
  name          TEXT NOT NULL,
  base_url      TEXT NOT NULL,
  token_cipher  TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'unknown',
  remote_version TEXT,
  last_checked_at DATETIME,
  last_error    TEXT,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, base_url)
);

CREATE INDEX IF NOT EXISTS idx_remote_servers_owner ON remote_servers(owner_id, created_at);

-- Engine authorization and pairing data. The Engine only stores token hashes; the plaintext is returned once at creation.
CREATE TABLE IF NOT EXISTS engine_access_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_id TEXT    NOT NULL DEFAULT 'engine',
  name         TEXT    NOT NULL,
  token_hash   TEXT    NOT NULL UNIQUE,
  token_prefix TEXT    NOT NULL,
  role         TEXT    NOT NULL DEFAULT 'operator',
  scopes       TEXT    NOT NULL,
  last_used_at DATETIME,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at   DATETIME
);

CREATE TABLE IF NOT EXISTS engine_pairing_codes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_id TEXT    NOT NULL DEFAULT 'engine',
  code_hash    TEXT    NOT NULL UNIQUE,
  code_prefix  TEXT    NOT NULL,
  role         TEXT    NOT NULL DEFAULT 'operator',
  expires_at   DATETIME NOT NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  consumed_at  DATETIME
);

CREATE TABLE IF NOT EXISTS engine_identity (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The default terminal has no task_terminals row, so its (renamed) title is kept here.
CREATE TABLE IF NOT EXISTS task_default_terminal_titles (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL
);

-- A task whose default terminal was deleted, or that was made without one (lib/task-default-terminal.js), has a row here; the default terminal is then not listed or connectable.
CREATE TABLE IF NOT EXISTS task_default_terminal_removed (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE
);

-- The directory the default terminal keeps (schema 8): written the first time its shell starts. Without a row it follows the task's work_dir.
CREATE TABLE IF NOT EXISTS task_default_terminal_dirs (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  work_dir TEXT NOT NULL
);

-- Older tasks can have an implicit default terminal, with no task_terminals row.
CREATE TABLE IF NOT EXISTS task_default_terminal_commands (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  start_command TEXT NOT NULL
);

-- work_dir (added by the column migration in db/index.js, schema 8): the directory the terminal was created in; NULL follows the task.
-- ui (added the same way): NULL, a terminal; 'chat', a Claude chat session (docs/design/claude-chat.md).
CREATE TABLE IF NOT EXISTS task_terminals (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  terminal_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  start_command TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (task_id, terminal_id)
);

-- Chat-style Claude conversations of a task. session_id is the agent's own session (set once the first turn starts, or when an existing one is resumed).
CREATE TABLE IF NOT EXISTS agent_conversations (
  id TEXT PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  session_id TEXT,
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  -- When the chat was opened (ms) on the desktop page / the phone page, NULL when it is not open there. The desktop shows every open chat
  -- as a tab, the phone one at a time; each page restores its own.
  opened_web INTEGER,
  opened_h5 INTEGER,
  -- The state of the chat's translation switch (1 = on): each chat keeps its own.
  translate INTEGER,
  collapse_keyboard INTEGER, -- NULL: the default (on)
  -- The messages the person queued while the agent works, as JSON ([{ id, label, body }]), kept so a refresh does not lose them. NULL / empty: none.
  queue TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_agent_conversations_task ON agent_conversations (task_id, updated_at);

-- App list: manually registered, self-registered by programs (API), and auto-registered PM2 processes.
-- pm2_name links to a PM2 process name; when a row with source=pm2 is deleted by the user it is only hidden (hidden=1), so the next sync does not auto-register it again.
CREATE TABLE IF NOT EXISTS apps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  source TEXT NOT NULL DEFAULT 'manual',
  pm2_name TEXT UNIQUE,
  port INTEGER,
  host TEXT,
  domain TEXT,
  scheme TEXT NOT NULL DEFAULT 'http',
  path TEXT NOT NULL DEFAULT '/',
  url TEXT,
  description TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Records of cleaned local repo directories: the task directory and task are kept; after a repo directory is deleted it can be restored from the repo address, branch and commit.
-- One task directory can hold several repos, so records are keyed by repo path.
CREATE TABLE IF NOT EXISTS repo_cleanups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL,
  path       TEXT NOT NULL UNIQUE,
  remote     TEXT NOT NULL,
  branch     TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  cleaned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- T-Attention (schema 9): one central list of work items that agents, services and the person create and update (services/attention.js,
-- routes/attention.js). Self-contained: it does not refer to tasks, terminals or chats; link_url may point at a page. Times are ISO 8601 UTC text.
CREATE TABLE IF NOT EXISTS attention_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  title            TEXT    NOT NULL,
  notes            TEXT,
  status           TEXT    NOT NULL DEFAULT 'todo',  -- todo | working | waiting_user | review | done | failed | cancelled
  priority         TEXT    NOT NULL DEFAULT 'none',  -- high | medium | low | none
  due_date         TEXT,                             -- YYYY-MM-DD
  source           TEXT    NOT NULL DEFAULT 'user',  -- listener name ('claude'), 'cli' or 'user'
  external_ref     TEXT    UNIQUE,                   -- the caller's own key, e.g. 'claude:<session_id>'
  attention_reason TEXT,                             -- why it needs the person
  link_url         TEXT,                             -- http(s) or a page path starting with '/'
  link_label       TEXT,
  meta             TEXT,                             -- a JSON object of at most 8 KiB
  context          TEXT,                             -- recall card: JSON object of at most 32 KiB (goal, last_reply, pending, files, summary, ...)
  sort_order       INTEGER NOT NULL DEFAULT 0,       -- display order inside a status group, highest first (ties: higher id first)
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL,
  completed_at     TEXT,                             -- set while the status is done / failed / cancelled
  -- Schema 11 (db/index.js adds them to an older database, and makes the index on parent_id there and in services/attention.js, because
  -- this file runs before the columns exist on an older database):
  parent_id        INTEGER REFERENCES attention_items(id),  -- the parent item or NULL, an item with children cannot be deleted
  custom_status    TEXT,                             -- free one-line text beside the status (at most 100), e.g. 'Blocked'
  result           TEXT,                             -- one-line outcome (at most 500)
  -- Schema 18, schedules (services/attention-schedule.js, docs/design/attention-schedules.md). db/index.js and services/attention.js
  -- ensureScheduleColumns add them to an older database and make the index on next_at, which this file cannot: it runs before they exist there):
  schedule         TEXT,                             -- JSON { kind: once | repeat, at | rule, starts, ends, tz } or NULL
  then_action      TEXT,                             -- JSON { kind: prompt | script, ... } or NULL (remind me)
  next_at          TEXT,                             -- the next fire time (ISO UTC), NULL when nothing is left to fire
  schedule_state   TEXT,                             -- waiting | due | NULL
  runs             INTEGER NOT NULL DEFAULT 0,       -- times fired since the schedule was saved
  last_fired_at    TEXT,
  last_done_at     TEXT,
  script_runs      TEXT,                             -- JSON: the last 5 script runs [{ terminal_id, task_id, at, ended_at, outcome, exit, duration_ms }]
  snoozed_until    TEXT,                             -- Later: a due reminder is reminded again at this time (ISO UTC), NULL when not snoozed ("Later and Undo" in docs/design/attention-schedules.md)
  paused_at        TEXT,                             -- Pause: the schedule fires nothing while this is set (ISO UTC), next_at is NULL and schedule_state 'paused' ("Pause" in docs/design/attention-prompt-schedules.md)
  wait_until       TEXT                              -- a scheduled prompt waits for its session to be idle until this time (ISO UTC), NULL when no delivery is open
);
CREATE INDEX IF NOT EXISTS idx_attention_items_status ON attention_items (status, sort_order);
-- The items finished last (the list's recent_finished, which the desktop window reads): read from the newest end, never the whole table. An index
-- only, made here on every start: no schema generation.
CREATE INDEX IF NOT EXISTS idx_attention_items_completed ON attention_items (completed_at);

-- History of an item, written in the same transaction as the change. data: the changed fields as JSON. A deleted item takes its events with it.
CREATE TABLE IF NOT EXISTS attention_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES attention_items(id) ON DELETE CASCADE,
  at          TEXT    NOT NULL,
  actor       TEXT    NOT NULL,  -- 'user', 'cli', a token name or a listener name
  type        TEXT    NOT NULL,  -- created | updated | status | activity (timeline: data {kind, text}) | grant_issued | grant_revoked (a script's tcli authorization) | script_by_agent (an agent set, changed, removed or ran a script); deleted is published only
  from_status TEXT,
  to_status   TEXT,
  data        TEXT
);
CREATE INDEX IF NOT EXISTS idx_attention_events_item ON attention_events (item_id, id);

-- Run records of scheduled tasks (schema 30, services/attention-runs.js, "Run records" in docs/design/attention-schedule-runs.md): one row per firing and
-- run now, on the owner engine only. outcome: running | waiting | ok | failed | stopped | skipped | busy; log: a script's cleaned output (at most 256 KB, the
-- source of the script is never stored). Retention ("Run records" in docs/design/attention-schedule-runs.md): a record stays when it is one of the newest 50 or
-- started within 7 days, never past 30 days, at most 1000 per item; a log stays for the newest 50 and for failed or stopped runs; a deleted item takes
-- its records with it.
-- services/attention-runs.js ensureRunsTable makes the same table for a database made from an older copy of this file.
CREATE TABLE IF NOT EXISTS attention_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id       INTEGER NOT NULL REFERENCES attention_items(id) ON DELETE CASCADE,
  kind          TEXT    NOT NULL,  -- remind | prompt | script
  trigger       TEXT    NOT NULL,  -- schedule | manual (run now)
  started_at    TEXT    NOT NULL,
  finished_at   TEXT,              -- NULL while it runs
  outcome       TEXT    NOT NULL,
  exit_code     INTEGER,
  duration_ms   INTEGER,
  missed        INTEGER,           -- the due times one scheduled firing stood for (missed while the engine was off), NULL for one
  summary       TEXT    NOT NULL DEFAULT '',
  terminal_id   TEXT,              -- the terminal of a script run
  log           TEXT,
  log_truncated INTEGER NOT NULL DEFAULT 0,
  log_bytes     INTEGER,
  run_id        TEXT,              -- a script run in the background: its opaque id (no terminal)
  log_removed   INTEGER NOT NULL DEFAULT 0, -- 1: the log was removed by the retention rules
  delivery      TEXT               -- a prompt that waits for its session (outcome 'waiting'): JSON { until, terminal_id, rebound_from?, resumed?, remote_run_id? } for the recovery at start
);
CREATE INDEX IF NOT EXISTS idx_attention_runs_item ON attention_runs (item_id, id);

-- The own authorization of a scheduled script for tcli ("Schedule grants" in docs/design/attention-schedule-runs.md, services/schedule-grants.js), on the
-- engine that runs the script. No schema generation: an older version leaves this table alone, and services/schedule-grants.js ensureGrantsTable makes
-- it for a database made from an older copy of this file. The token is derived from the id and a secret of this engine, never stored.
-- owner_instance + item_id: the scheduled task (on the main engine or this one; no foreign key, the task may be on another engine).
CREATE TABLE IF NOT EXISTS schedule_grants (
  id              TEXT PRIMARY KEY,  -- 'g_' + 16 hex
  owner_instance  TEXT NOT NULL,     -- the engine that holds the scheduled task
  item_id         INTEGER NOT NULL,
  item_title      TEXT NOT NULL DEFAULT '',
  task_id         INTEGER NOT NULL,  -- the task of this engine the script runs in
  scopes          TEXT NOT NULL,     -- JSON array: browser, oss, notify, mindmap
  script_hash     TEXT NOT NULL,     -- sha256 of the script text (the text itself is not kept here)
  created_at      TEXT NOT NULL,
  last_used_at    TEXT,
  last_used_scope TEXT,
  last_refusal    TEXT,              -- JSON { at, code, scope, message }
  revoked_at      TEXT,
  revoked_reason  TEXT
);
CREATE INDEX IF NOT EXISTS idx_schedule_grants_item ON schedule_grants (owner_instance, item_id);

-- Old task ids of other engines on the main engine (schema 31, services/attention-transfer.js, "Tasks on the main engine" in
-- docs/design/attention-schedules.md): a task moved here from engine <origin> under its id there (<origin>:<old id>) is found by that id too, so a CLI
-- call or a brief that still names it reaches it. services/attention-transfer.js makes the same table for a database made from an older copy of this file.
CREATE TABLE IF NOT EXISTS attention_aliases (
  origin  TEXT    NOT NULL,  -- the instance id of the engine the task came from
  old_id  INTEGER NOT NULL,  -- its id there
  item_id INTEGER NOT NULL REFERENCES attention_items(id) ON DELETE CASCADE,
  at      TEXT    NOT NULL,
  PRIMARY KEY (origin, old_id)
);
CREATE INDEX IF NOT EXISTS idx_attention_aliases_item ON attention_aliases (item_id);

-- T-Attention read copies (services/attention-copy.js, docs/design/attention-copies.md): one row per item and owner engine, this engine's own items
-- included (owner '': the journal its peers copy). item: the whole item as the owner lists it (JSON), NULL for a deleted one (a tombstone); event: the
-- kind of its last change; rev: the owner's version (a hybrid clock, ms), the later one wins; sync_seq: this database's change number. No schema
-- generation: an older version leaves these tables alone.
CREATE TABLE IF NOT EXISTS attention_copies (
  owner     TEXT    NOT NULL,
  item_id   INTEGER NOT NULL,
  rev       INTEGER NOT NULL,
  deleted   INTEGER NOT NULL DEFAULT 0,
  item      TEXT,
  event     TEXT,
  at        TEXT    NOT NULL,
  sync_seq  INTEGER NOT NULL,
  PRIMARY KEY (owner, item_id)
);
CREATE INDEX IF NOT EXISTS idx_attention_copies_seq ON attention_copies (sync_seq);
-- Changes made here to the item of an owner that was offline, applied in order when it is back (pending), or kept for the page a while when the owner
-- had a newer change of the same field (dropped). fields: the item fields to set (JSON); activity: a note; base: the values they started from.
CREATE TABLE IF NOT EXISTS attention_copy_queue (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      TEXT    NOT NULL,
  item_id    INTEGER NOT NULL,
  fields     TEXT    NOT NULL,
  activity   TEXT,
  base       TEXT    NOT NULL,
  created_at TEXT    NOT NULL,
  state      TEXT    NOT NULL DEFAULT 'pending',
  reason     TEXT,
  done_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_attention_copy_queue_item ON attention_copy_queue (owner, item_id, id);

-- Updates of agent sessions (schema 34, services/attention-updates.js, docs/design/attention-updates.md): what `tcli notify` said, kept 7 days and at
-- most the newest 500. uid: made by the engine that took the message, so a write delivered twice is stored once; sender: JSON, engine-neutral
-- { instance_id, engine_name, task_id, terminal_id, name }; level: update | urgent. ensureUpdatesTable makes the same table.
CREATE TABLE IF NOT EXISTS attention_updates (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  uid      TEXT NOT NULL UNIQUE,
  at       TEXT NOT NULL,
  title    TEXT,
  text     TEXT NOT NULL,
  sender   TEXT,
  link     TEXT,
  level    TEXT NOT NULL DEFAULT 'update',
  read_at  TEXT
);

-- Bearer tokens ('tatt_...') for the CLI and listener plugins: only the sha256 hash is stored, the token is shown once. They reach /api/attention* only.
CREATE TABLE IF NOT EXISTS attention_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT,
  scopes       TEXT   -- extra permissions, space separated: 'market' = "Can manage plugins" (/api/attention/market); NULL = none
);

-- Usage data (schema 12, services/ui-events.js, "Usage data" in docs/design/usage-data.md): one row per press of a button of the page, written by
-- POST /api/ui-events while the switch in Settings > Usage data is on. A control is named by its stable identity (data-track, id, data-action, a
-- class name of the page), never by its text; no input, name, path or terminal text is stored. Rows older than 90 days are deleted.
CREATE TABLE IF NOT EXISTS ui_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,            -- milliseconds since 1970, on the server's clock
  page    TEXT    NOT NULL,            -- a random id of one page load (the next-click pairs stay inside one)
  key     TEXT    NOT NULL,            -- the control, e.g. 'h5-cycle', 'action:more', 'key:Escape', 'h5-terminal-main'
  detail  TEXT,                        -- a fixed product string of a list row (a preset command, a menu action), or NULL
  surface TEXT    NOT NULL,            -- where it is: 'header', 'rail', 'bottom-row', 'settings:<group>', 'dialog:<id>', ...
  view    TEXT    NOT NULL,            -- sessions | columns | maps
  layout  TEXT    NOT NULL,            -- wide | narrow
  input   TEXT    NOT NULL,            -- pointer | touch
  pane    INTEGER NOT NULL DEFAULT 0,  -- 1: pressed inside a column of the multi-column view
  device  TEXT    NOT NULL,            -- local | remote: where the shown session runs (never its name)
  state   TEXT,                        -- on | off: the new state of a switch, or NULL
  version TEXT,                        -- the app version that recorded it
  -- Schema 16, the usage data of every linked engine as one set (services/ui-events-sync.js); added to an older database by
  -- services/ui-events.js ensureSchema before this file runs.
  uid      TEXT,                       -- a random id: the identity of the press on every engine
  engine   TEXT    NOT NULL DEFAULT '', -- the instance id of the engine that recorded it; '' is this engine
  client   TEXT,                       -- phone | computer | mac-app (from the User-Agent); NULL before schema 16 (read from the layout)
  sync_seq INTEGER NOT NULL DEFAULT 0  -- its change number on this database
);
CREATE INDEX IF NOT EXISTS idx_ui_events_at ON ui_events (at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ui_events_uid ON ui_events (uid);
CREATE INDEX IF NOT EXISTS idx_ui_events_seq ON ui_events (sync_seq);

-- The controls the pages have shown (so "Not used in 30 days" can be computed), per surface and layout, with the first and last time seen.
CREATE TABLE IF NOT EXISTS ui_controls (
  key        TEXT    NOT NULL,
  surface    TEXT    NOT NULL,
  layout     TEXT    NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  sync_seq   INTEGER NOT NULL DEFAULT 0, -- schema 16: its change number on this database (the list is one set for every linked engine)
  PRIMARY KEY (key, surface, layout)
);
CREATE INDEX IF NOT EXISTS idx_ui_controls_seq ON ui_controls (sync_seq);

-- English learning (schema 13, sync columns schema 14; "Learn English" in docs/design/learn-english.md, services/learn.js). One card per English word or sentence of an owner:
-- the person's own translated sentences, the words they looked up, and the starter list. Times are milliseconds since 1970 on the server's clock.
CREATE TABLE IF NOT EXISTS learn_cards (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner         TEXT    NOT NULL,                -- the login of the page (req.session.user.login), like other per-owner data
  kind          TEXT    NOT NULL,                -- word | sentence
  en            TEXT    NOT NULL,                -- the English text as it is shown
  norm          TEXT    NOT NULL,                -- en trimmed, inner spaces collapsed, lower-cased: the duplicate check
  zh            TEXT    NOT NULL DEFAULT '',     -- the Chinese meaning, '' until a meaning is fetched
  source        TEXT    NOT NULL,                -- translation | lookup | starter | manual
  context       TEXT    NOT NULL DEFAULT '',     -- where it came from (the task title), may be empty
  created_at    INTEGER NOT NULL,
  due_at        INTEGER NOT NULL,
  interval_days REAL    NOT NULL DEFAULT 0,
  ease          REAL    NOT NULL DEFAULT 2.5,
  reps          INTEGER NOT NULL DEFAULT 0,      -- answers given
  lapses        INTEGER NOT NULL DEFAULT 0,      -- answers graded "again"
  last_result   TEXT,                            -- again | hard | good, NULL before the first answer
  last_at       INTEGER,
  last_correct  INTEGER,                         -- 1 / 0: whether the last answer was right, NULL before the first answer
  suspended     INTEGER NOT NULL DEFAULT 0,
  -- Schema 14, the sync between linked devices ("Sync across linked devices" in docs/design/learn-english.md; services/learn-sync-store.js adds
  -- them to an older database): two hybrid clocks with the device that made each change ('' is this device), one for the content (en, zh,
  -- source, context, suspended) and one for the review state (due_at ... last_correct), and the change number the sync pages by.
  content_at    INTEGER NOT NULL DEFAULT 0,
  content_by    TEXT    NOT NULL DEFAULT '',
  state_at      INTEGER NOT NULL DEFAULT 0,
  state_by      TEXT    NOT NULL DEFAULT '',
  sync_seq      INTEGER NOT NULL DEFAULT 0,
  -- Schema 15: the phonetic transcription of a word card (IPA between slashes, '' when none is known), part of the content like zh; filled in from
  -- the bundled dictionary (services/phonetics.js) or the translator, never replaced by '' in the sync. services/learn-sync-store.js adds it.
  phonetic      TEXT    NOT NULL DEFAULT '',
  -- Schema 19, words picked from a translated sentence ("Picking words from translations" in docs/design/learn-english.md; services/learn-pick.js):
  -- on a sentence card the level it was last picked at ('' not yet), how many known words it met then, and the hybrid clock of that pick (the three
  -- travel together in the sync, the later pick wins). services/learn-sync-store.js adds them.
  picked_level   TEXT    NOT NULL DEFAULT '',
  picked_skipped INTEGER NOT NULL DEFAULT 0,
  picked_at      INTEGER NOT NULL DEFAULT 0,
  -- Schema 22, FSRS-6 ("Review rules" in docs/design/learn-review-fsrs.md): the memory state of the card, part of the review state. Derived data:
  -- the replay of the card's answers (services/learn-schedule.js); NULL: not computed (a new card, or a state from an older version).
  -- interval_days is the FSRS interval in whole days; ease is kept unchanged and no longer used. services/learn-sync-store.js adds them.
  fsrs_stability  REAL,
  fsrs_difficulty REAL,
  -- Schema 23, a word that keeps slipping ("Keeps slipping" in docs/design/learn-review-fsrs.md): its parts (syllables joined with a middle dot,
  -- checked to give the word exactly) and a one-line spelling tip, from the chat model once; '' until known. Part of the content like phonetic,
  -- never replaced by '' in the sync. services/learn-sync-store.js adds them.
  parts           TEXT NOT NULL DEFAULT '',
  tip             TEXT NOT NULL DEFAULT '',
  -- Schema 25, a sentence for every word ("A sentence for every word" in docs/design/learn-english.md; services/learn-sentences.js): how the
  -- context of a word card came to be ('' the person's own text, 'generated' an example sentence written by the model for this word, 'none' the
  -- model gave no good one, so the word is asked on its own) and the Chinese of a generated sentence ('' otherwise; a sentence of the person's has
  -- its Chinese on its sentence card). Part of the content like context. services/learn-sync-store.js adds them.
  context_zh      TEXT NOT NULL DEFAULT '',
  context_source  TEXT NOT NULL DEFAULT '',
  UNIQUE (owner, kind, norm)
);
CREATE INDEX IF NOT EXISTS idx_learn_cards_due ON learn_cards (owner, suspended, due_at);
CREATE INDEX IF NOT EXISTS idx_learn_cards_seq ON learn_cards (owner, sync_seq);

-- Every answer, for the streak, "done today" and the mistakes list. A card's answers go with it.
CREATE TABLE IF NOT EXISTS learn_reviews (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER NOT NULL REFERENCES learn_cards(id) ON DELETE CASCADE,
  owner   TEXT    NOT NULL,
  at      INTEGER NOT NULL,
  mode    TEXT    NOT NULL,                      -- review | spell | build | dictation | say | fill | mistakes
  grade   TEXT    NOT NULL,                      -- again | hard | good
  correct INTEGER NOT NULL,                      -- 1 / 0
  answer  TEXT,                                  -- what the person answered, at most 500 characters
  uid     TEXT,                                  -- schema 14: the id of the answer on every linked device (a random UUID), always set
  sync_seq INTEGER NOT NULL DEFAULT 0,           -- schema 14: the change number the sync pages by
  -- Schema 17, the Mistakes list and the analysis ("Mistakes" in docs/design/learn-english.md; services/learn-sync-store.js adds them): for a wrong
  -- answer what was asked for (NULL: the card's text), the first tag of the page's checker ('' for none) and whether help was used.
  expected TEXT,
  tag      TEXT    NOT NULL DEFAULT '',
  hinted   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_learn_reviews_owner_at ON learn_reviews (owner, at);
CREATE INDEX IF NOT EXISTS idx_learn_reviews_card ON learn_reviews (card_id, at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_learn_reviews_uid ON learn_reviews (uid);
CREATE INDEX IF NOT EXISTS idx_learn_reviews_seq ON learn_reviews (owner, sync_seq);

-- Schema 14: where a card went when its English text was changed to another text (PATCH en), so a linked device that still has the card under the
-- old text moves it too instead of sending it back. Cards are never deleted otherwise.
CREATE TABLE IF NOT EXISTS learn_card_moves (
  owner    TEXT    NOT NULL,
  kind     TEXT    NOT NULL,
  norm     TEXT    NOT NULL,                     -- the old normalized text
  moved_to TEXT    NOT NULL,                     -- the normalized text the card has now
  at       INTEGER NOT NULL,                     -- the hybrid clock of the change
  by       TEXT    NOT NULL DEFAULT '',          -- the device that made it ('' is this device)
  sync_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, kind, norm)
);
CREATE INDEX IF NOT EXISTS idx_learn_card_moves_seq ON learn_card_moves (owner, sync_seq);

-- Schema 17: the mistake reports ("Mistake reports" in docs/design/learn-english.md; services/learn-analysis.js makes them, services/learn-sync.js
-- syncs them like answers: made once, never changed; an automatic report has the id auto-<week>, so two engines never keep two for one week).
CREATE TABLE IF NOT EXISTS learn_reports (
  owner        TEXT    NOT NULL,
  uid          TEXT    NOT NULL,                 -- a random UUID, or auto-<ISO week> for an automatic report
  created_at   INTEGER NOT NULL,
  covers_from  INTEGER NOT NULL,                 -- the wrong answers after this time ...
  covers_until INTEGER NOT NULL,                 -- ... up to this one (the next report starts here)
  auto         INTEGER NOT NULL DEFAULT 0,       -- 1: made by the weekly run
  lang         TEXT    NOT NULL DEFAULT 'en',    -- en | zh: the language of the text
  mistakes     INTEGER NOT NULL DEFAULT 0,       -- wrong answers in the stretch
  answers      INTEGER NOT NULL DEFAULT 0,       -- all answers in the stretch
  model        TEXT    NOT NULL DEFAULT '',      -- the model that wrote it
  body         TEXT    NOT NULL,                 -- JSON { summary, kinds: [{ kind, count }], findings: [{ title, cause, action, cards: [{ kind, en }] }] }
  by           TEXT    NOT NULL DEFAULT '',      -- the engine that made it ('' is this one)
  sync_seq     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_reports_seq ON learn_reports (owner, sync_seq);

-- Schema 20: the questions the person asked the model about a card and its answers ("Ask about a question" in docs/design/learn-english.md;
-- services/learn-ask.js). A card's messages go with it; on every engine they are the same card's by its kind and normalized text (the sync joins
-- learn_cards), a union by uid, and only the newest 20 of a card are kept (services/learn-sync-store.js pruneChats). Personal data like the answers:
-- a company computer keeps none (its page asks its home).
CREATE TABLE IF NOT EXISTS learn_chats (
  owner    TEXT    NOT NULL,
  uid      TEXT    NOT NULL,                     -- a random UUID, the same on every engine
  card_id  INTEGER NOT NULL REFERENCES learn_cards(id) ON DELETE CASCADE,
  role     TEXT    NOT NULL,                     -- user (the question, at most 500 characters) | assistant (the answer, at most 2000)
  text     TEXT    NOT NULL,
  at       INTEGER NOT NULL,                     -- the hybrid clock of the learning sync (ms): the order of a card's messages, then uid
  by       TEXT    NOT NULL DEFAULT '',          -- the engine that stored it ('' is this one)
  sync_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_chats_card ON learn_chats (card_id, at);
CREATE INDEX IF NOT EXISTS idx_learn_chats_seq ON learn_chats (owner, sync_seq);

-- Schema 35: the check of a sentence the person wrote to Claude ("English learning mode" in docs/design/learn-english.md; services/learn-writing.js),
-- made once and never changed, synced like the reports. The uid comes from the text (spaces collapsed): the same text is the same check everywhere.
CREATE TABLE IF NOT EXISTS learn_checks (
  owner    TEXT    NOT NULL,
  uid      TEXT    NOT NULL,                     -- chk-<sha256 of the collapsed text, 32 hex>
  text     TEXT    NOT NULL,                     -- what the person wrote, at most 2000 characters
  lang     TEXT    NOT NULL DEFAULT 'zh',        -- zh | en: the language of the reasons
  ok       INTEGER NOT NULL DEFAULT 0,           -- 1: correct and natural
  better   TEXT    NOT NULL DEFAULT '',          -- the better form ('' when ok)
  also     TEXT    NOT NULL DEFAULT '',          -- one more way to say it ('' unless ok)
  changes  TEXT    NOT NULL DEFAULT '[]',        -- JSON [{ from, to, why }]
  at       INTEGER NOT NULL,                     -- the hybrid clock (ms)
  by       TEXT    NOT NULL DEFAULT '',
  sync_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_checks_seq ON learn_checks (owner, sync_seq);

-- Schema 35: the questions about one sentence and their answers (services/learn-ask.js). `thread`: mine:<check uid> for a sentence the person wrote,
-- reply:<hash of the sentence> for a sentence of a reply. No card holds them (a sentence here may be longer than a card and may hold code). A union
-- by uid; the newest 20 of a thread are kept (services/learn-sync-store.js pruneSentenceChats). Personal data like learn_chats.
CREATE TABLE IF NOT EXISTS learn_sentence_chats (
  owner    TEXT    NOT NULL,
  uid      TEXT    NOT NULL,
  thread   TEXT    NOT NULL,
  role     TEXT    NOT NULL,                     -- user (at most 500 characters) | assistant (at most 2000)
  text     TEXT    NOT NULL,
  at       INTEGER NOT NULL,
  by       TEXT    NOT NULL DEFAULT '',
  sync_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_sentence_chats_thread ON learn_sentence_chats (owner, thread, at);
CREATE INDEX IF NOT EXISTS idx_learn_sentence_chats_seq ON learn_sentence_chats (owner, sync_seq);

-- Schema 21: the English chats ("English chat" in docs/design/learn-english-chat.md; services/learn-chat.js): the person's own conversations with the
-- model about English, their journal entries and their learning habits. A chat and its messages are the same on every engine by their uids. Personal
-- data like the answers: a company computer keeps none (its page asks its home). A deleted or pruned chat stays as a tombstone without its messages.
CREATE TABLE IF NOT EXISTS learn_convos (
  owner      TEXT    NOT NULL,
  uid        TEXT    NOT NULL,                   -- a random UUID, the same on every engine
  title      TEXT    NOT NULL DEFAULT '',        -- at most 60 characters; '' until named
  title_at   INTEGER NOT NULL DEFAULT 0,         -- the hybrid clock of the title (the newer wins)
  journal    INTEGER NOT NULL DEFAULT 0,         -- 1: a journal chat (never pruned)
  journal_by TEXT    NOT NULL DEFAULT '',        -- model | person | '': who set the flag (the person's choice always wins)
  journal_at INTEGER NOT NULL DEFAULT 0,         -- the hybrid clock of the flag
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,                   -- the time of the last message (the order of the list)
  deleted    INTEGER NOT NULL DEFAULT 0,         -- 1: a tombstone (no messages)
  deleted_at INTEGER NOT NULL DEFAULT 0,         -- the hybrid clock of the newest delete or prune, kept after a later message brings the chat back
  deleted_by TEXT    NOT NULL DEFAULT '',        -- person | prune | '': what made that tombstone (a prune never removes a journal chat)
  by         TEXT    NOT NULL DEFAULT '',        -- the engine that started it ('' is this one)
  sync_seq   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_convos_seq ON learn_convos (owner, sync_seq);
CREATE INDEX IF NOT EXISTS idx_learn_convos_updated ON learn_convos (owner, deleted, updated_at);
CREATE TABLE IF NOT EXISTS learn_convo_messages (
  owner     TEXT    NOT NULL,
  uid       TEXT    NOT NULL,                    -- a random UUID, the same on every engine
  convo_uid TEXT    NOT NULL,                    -- learn_convos.uid
  role      TEXT    NOT NULL,                    -- user (at most 4000 characters) | assistant (at most 6000)
  text      TEXT    NOT NULL,
  at        INTEGER NOT NULL,                    -- the hybrid clock: the order of a chat's messages, then uid
  meta      TEXT    NOT NULL DEFAULT '',         -- assistant only, JSON { cards: [{ kind, en, zh }], mistakes: [tag], journal? }
  by        TEXT    NOT NULL DEFAULT '',
  sync_seq  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_convo_messages_convo ON learn_convo_messages (owner, convo_uid, at);
CREATE INDEX IF NOT EXISTS idx_learn_convo_messages_seq ON learn_convo_messages (owner, sync_seq);

-- Schema 24: the English coach ("Storage" in docs/design/learn-english-coach.md; services/learn-coach.js). Its conversation is the learn_convos row
-- with uid 'coach' (the same on every engine; never pruned or deleted) and its messages (role user | assistant | practice). The notes it keeps about
-- the person (at most 40 live, one line of at most 200 characters, secrets refused) and the rolling summary of the older conversation (one row per
-- owner). Personal data like the answers: a company computer keeps none (its page asks its home). services/learn-sync-store.js adds them.
CREATE TABLE IF NOT EXISTS learn_coach_notes (
  owner      TEXT    NOT NULL,
  uid        TEXT    NOT NULL,                   -- a random UUID, the same on every engine
  text       TEXT    NOT NULL,                   -- one line, at most 200 characters ('' in a tombstone)
  until      TEXT,                               -- YYYY-MM-DD: the note is no longer used after this day; NULL for no end
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,                   -- the hybrid clock of the last change (the newer wins; a tombstone wins a tie)
  deleted    INTEGER NOT NULL DEFAULT 0,         -- 1: a tombstone
  by         TEXT    NOT NULL DEFAULT '',        -- the engine of the last change ('' is this one)
  sync_seq   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, uid)
);
CREATE INDEX IF NOT EXISTS idx_learn_coach_notes_seq ON learn_coach_notes (owner, sync_seq);
CREATE TABLE IF NOT EXISTS learn_coach_summary (
  owner      TEXT    NOT NULL PRIMARY KEY,
  text       TEXT    NOT NULL DEFAULT '',        -- at most 3000 characters: goals, progress, questions asked, conclusions
  covers_at  INTEGER NOT NULL DEFAULT 0,         -- the `at` of the newest message folded in (0: none)
  updated_at INTEGER NOT NULL DEFAULT 0,         -- the hybrid clock of the fold
  reset_at   INTEGER NOT NULL DEFAULT 0,         -- the hybrid clock of the newest "Reset the summary": a summary folded before it is void
  by         TEXT    NOT NULL DEFAULT '',
  sync_seq   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_learn_coach_summary_seq ON learn_coach_summary (owner, sync_seq);
-- The unfinished practice series of the coach ("A series you can leave" in docs/design/learn-english-coach.md; services/learn-series.js): one row per owner,
-- the series in an engine-neutral form (cards as kind + text), a tombstone (ended = 1) when it ended or was dropped. Synced between the normal machines.
CREATE TABLE IF NOT EXISTS learn_coach_series (
  owner      TEXT    NOT NULL PRIMARY KEY,
  series_id  TEXT    NOT NULL DEFAULT '',        -- made when the series starts: two devices on one series share it
  started_at INTEGER NOT NULL DEFAULT 0,         -- when the series started (a later series wins over an earlier one)
  progress   INTEGER NOT NULL DEFAULT 0,         -- the items passed (the further device wins)
  ended      INTEGER NOT NULL DEFAULT 1,         -- 1: ended or dropped (data is empty)
  data       TEXT    NOT NULL DEFAULT '',        -- the series as JSON (services/learn-series.js cleanSeries)
  updated_at INTEGER NOT NULL DEFAULT 0,         -- the hybrid clock of the last change (a series untouched for 7 days is dropped)
  by         TEXT    NOT NULL DEFAULT '',
  sync_seq   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_learn_coach_series_seq ON learn_coach_series (owner, sync_seq);

-- Schema 26: usage time and memories ("Usage time and memories" in docs/design/usage-time.md; services/usage-time.js, services/usage-memories.js).
-- usage_time: seconds, never text. One row per key (the UTC day and hour, surface, kind, task, session, client) of one origin engine; only the origin
-- adds to it (rev goes up), a peer keeps the copy with the larger rev, so a sum over rows never counts a second twice. Kept 2 years.
CREATE TABLE IF NOT EXISTS usage_time (
  uid        TEXT    PRIMARY KEY,                -- a random id: the identity of the row on every engine
  engine     TEXT    NOT NULL DEFAULT '',        -- the instance id of the origin engine; '' is this one
  client     TEXT    NOT NULL DEFAULT '',        -- phone | computer | mac-app for the page's time; '' for the session clocks
  day        TEXT    NOT NULL,                   -- YYYY-MM-DD, UTC
  hour       INTEGER NOT NULL,                   -- 0..23, UTC
  start      INTEGER NOT NULL,                   -- the start of that hour, milliseconds since 1970
  surface    TEXT    NOT NULL DEFAULT '',        -- sessions | learn | mindmaps | attention | settings | other ('' for the session clocks)
  kind       TEXT    NOT NULL DEFAULT '',        -- claude | terminal | notebook, or '' (older rows may say codex or opencode; they are read as terminal)
  task       TEXT    NOT NULL DEFAULT '',        -- '<instance>|<task id>' or ''
  session    TEXT    NOT NULL DEFAULT '',        -- '<instance>|<task id>|<terminal id>' or ''
  page_s     INTEGER NOT NULL DEFAULT 0,         -- on the page (the page's beats)
  working_s  INTEGER NOT NULL DEFAULT 0,         -- agent_working (the session clock)
  waiting_s  INTEGER NOT NULL DEFAULT 0,         -- waiting_you (the session clock)
  waits      TEXT    NOT NULL DEFAULT '',        -- the finished waits by length (a JSON array of counts, services/usage-time.js WAIT_EDGES), or ''
  rev        INTEGER NOT NULL DEFAULT 1,         -- the origin's revision of the row
  updated_at INTEGER NOT NULL,                   -- the origin's time of the last change
  sync_seq   INTEGER NOT NULL DEFAULT 0          -- its change number on this database
);
CREATE INDEX IF NOT EXISTS idx_usage_time_start ON usage_time (start);
CREATE INDEX IF NOT EXISTS idx_usage_time_seq ON usage_time (sync_seq);
CREATE INDEX IF NOT EXISTS idx_usage_time_key ON usage_time (day, hour, engine, client, surface, kind, task, session);
CREATE INDEX IF NOT EXISTS idx_usage_time_task ON usage_time (task, start);
-- memories: events (one English line the server made), the person's notes and the weekly digests. A union by uid; the newer updated_at wins and a
-- tombstone (deleted 1, text '') wins a tie. Kept until deleted.
CREATE TABLE IF NOT EXISTS memories (
  uid        TEXT    PRIMARY KEY,
  at         INTEGER NOT NULL,                   -- when it happened or was written, milliseconds since 1970
  kind       TEXT    NOT NULL,                   -- event | note | digest
  event      TEXT    NOT NULL DEFAULT '',        -- an event's code (attention-confirm, task-created, engine-down, ...)
  ref        TEXT    NOT NULL DEFAULT '',        -- what an event is about (attention:<id>, a task or session id, engine:<instance id>), for the de-duplication
  text       TEXT    NOT NULL DEFAULT '',        -- the event line, the note (at most 500 characters) or the digest (at most 1,200)
  task       TEXT    NOT NULL DEFAULT '',
  session    TEXT    NOT NULL DEFAULT '',
  source     TEXT    NOT NULL DEFAULT '',        -- auto (an event) | person (a note) | model (a digest)
  week       TEXT    NOT NULL DEFAULT '',        -- a digest's ISO week, YYYY-Www
  sources    TEXT    NOT NULL DEFAULT '',        -- a digest's inputs, JSON { events, notes, items }
  private    INTEGER NOT NULL DEFAULT 0,         -- 1: a note that is never given to the digest
  engine     TEXT    NOT NULL DEFAULT '',        -- the engine that wrote it first ('' is this one)
  deleted    INTEGER NOT NULL DEFAULT 0,         -- 1: a tombstone
  updated_at INTEGER NOT NULL,
  by         TEXT    NOT NULL DEFAULT '',        -- the engine of the last change ('' is this one)
  sync_seq   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_memories_at ON memories (at);
CREATE INDEX IF NOT EXISTS idx_memories_seq ON memories (sync_seq);
CREATE INDEX IF NOT EXISTS idx_memories_event ON memories (event, ref, at);

-- Schema 27: the access log ("Access log" in docs/design/access-log.md; services/access-log.js). This machine only, never synced: which devices use
-- this server and from where. No request bodies, tokens, codes, terminal text or raw User-Agent are stored. Events are kept 90 days.
-- access_devices: one row per device id (the random id a browser sends in X-TA-Device; a label, never a credential).
CREATE TABLE IF NOT EXISTS access_devices (
  device_id   TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL DEFAULT '',          -- derived from the User-Agent at first sight: "iPhone · Safari", "T-Agent Mac App"
  custom_name TEXT,                                 -- the person's own name for it (Rename), or NULL
  first_seen  INTEGER NOT NULL,                     -- milliseconds since 1970
  last_seen   INTEGER NOT NULL,
  last_ip     TEXT    NOT NULL DEFAULT '',
  confirmed   INTEGER NOT NULL DEFAULT 0,           -- 1: the person said "It was me", or it was learned silently (the first device, a login from before)
  revoked_at  INTEGER,                              -- signed out from Settings at; its sessions were ended
  alerted_at  INTEGER,                              -- the last alert about it (one per hour at most)
  attention_id INTEGER                              -- the open T-Attention alert about it, closed by "It was me"
);
CREATE INDEX IF NOT EXISTS idx_access_devices_seen ON access_devices (last_seen);
-- access_device_ips: the addresses a device was seen from (the "new address" rule).
CREATE TABLE IF NOT EXISTS access_device_ips (
  device_id  TEXT    NOT NULL,
  ip         TEXT    NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  PRIMARY KEY (device_id, ip)
);
-- access_events: login_ok | login_failed | new_device | new_ip | revoked | blocked, with a short English detail.
CREATE TABLE IF NOT EXISTS access_events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  device_id TEXT    NOT NULL DEFAULT '',
  ip        TEXT    NOT NULL DEFAULT '',
  kind      TEXT    NOT NULL,
  detail    TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_access_events_at ON access_events (at);
CREATE INDEX IF NOT EXISTS idx_access_events_ip ON access_events (ip, kind, at);
CREATE INDEX IF NOT EXISTS idx_access_events_device ON access_events (device_id);

-- Deleting with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md, services/undo-deletes.js): the exact record of a recoverable kind that
-- was just deleted (its row, its children, their order), kept for the window of Undo and then purged. No schema generation: an older version leaves
-- this table alone, and services/undo-deletes.js ensureTable makes it for a database made from an older copy of this file.
CREATE TABLE IF NOT EXISTS undo_deletes (
  kind       TEXT    NOT NULL,  -- attention-task | learn-chat | memory | memories | connection
  ref        TEXT    NOT NULL,  -- the record within its kind (a task id, owner|uid, a memory uid, 'all', a connection id)
  snapshot   TEXT    NOT NULL,  -- JSON: what the kind's adapter writes back
  deleted_at INTEGER NOT NULL,  -- ms
  expires_at INTEGER NOT NULL,  -- ms; past it the row is purged and the delete is final
  by         TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (kind, ref)
);
CREATE INDEX IF NOT EXISTS idx_undo_deletes_expires ON undo_deletes (expires_at);

-- The shared clipboard's history ("The entry" in docs/design/shared-clipboard.md, services/clipboard-store.js); images are files in <data home>/clipboard.
-- The store makes the table and adds the columns of schema 33 for a database made from an older copy of this file (ensureTable).
CREATE TABLE IF NOT EXISTS clipboard_entries (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,             -- text | image
  text        TEXT NOT NULL DEFAULT '',
  blob        TEXT NOT NULL DEFAULT '',  -- SHA-256 of an image, its file name
  mime        TEXT NOT NULL DEFAULT '',
  size        INTEGER NOT NULL DEFAULT 0,
  hash        TEXT NOT NULL DEFAULT '',
  source_kind TEXT NOT NULL,             -- engine | phone | web
  source_id   TEXT NOT NULL,
  source_name TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT '',
  deleted     INTEGER NOT NULL DEFAULT 0,
  sync_seq    INTEGER NOT NULL,
  -- Schema 33: the pin ("Pins" in docs/design/shared-clipboard.md), its own register apart from delete and restore.
  pin            TEXT    NOT NULL DEFAULT '',  -- the letter of a pinned entry, else empty
  pinned_at      INTEGER NOT NULL DEFAULT 0,   -- ms, the order of the pinned entries
  pin_updated_at INTEGER NOT NULL DEFAULT 0,
  pin_updated_by TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_clipboard_created ON clipboard_entries (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_clipboard_seq ON clipboard_entries (sync_seq);

-- Schema 36: the news reader ("Storage" in docs/design/news.md; services/news.js). On the main engine only; nothing here is synced.
CREATE TABLE IF NOT EXISTS news_feeds (
  id         TEXT    PRIMARY KEY,
  url        TEXT    NOT NULL UNIQUE,
  name       TEXT    NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  position   INTEGER NOT NULL DEFAULT 0,
  added_at   INTEGER NOT NULL,            -- ms
  fetched_at INTEGER NOT NULL DEFAULT 0,  -- ms of the last read, whether it worked or not
  last_error TEXT    NOT NULL DEFAULT '',
  removed_at INTEGER NOT NULL DEFAULT 0   -- ms; a removed feed stays an hour for Undo
);
CREATE TABLE IF NOT EXISTS news_articles (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_id      TEXT    NOT NULL,
  guid         TEXT    NOT NULL,
  url          TEXT    NOT NULL DEFAULT '',
  title        TEXT    NOT NULL,
  author       TEXT    NOT NULL DEFAULT '',
  published_at INTEGER NOT NULL,           -- ms
  summary      TEXT    NOT NULL DEFAULT '', -- HTML, only when the item has no content
  content      TEXT    NOT NULL DEFAULT '', -- HTML
  read_at      INTEGER NOT NULL DEFAULT 0,  -- ms, 0: unread
  added_at     INTEGER NOT NULL,
  UNIQUE (feed_id, guid)
);
CREATE INDEX IF NOT EXISTS idx_news_articles_newest ON news_articles (published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_news_articles_feed ON news_articles (feed_id, published_at DESC);
