// T-Attention (attention hub): one central list of work items that agents, services and the person create and update.
// Tables attention_items, attention_events and attention_tokens (db/schema.sql, schema 9; parent_id, custom_status and result since schema 11).
// Self-contained: it never reads or changes tasks, terminals or chats.
//
// - Tree: parent_id names another item (or null). An unknown parent or one that would make a cycle is refused and nothing is applied; an item
//   with children cannot be deleted (409 HAS_CHILDREN). Statuses of parents and children are independent. A body may give parent_ref (an
//   external_ref) instead of parent_id; it is resolved inside the transaction.
// - Order: inside a status group (GROUPS: waiting_user, review, working, todo, finished = done | failed | cancelled) items are shown by
//   sort_order DESC, then id DESC. move() places an item (and its descendants in the same group) before / after another item of the group or at
//   its top / bottom, optionally changing its status in the same transaction, and renumbers the group where needed.
//
// - Every change writes its event row in the same transaction and is then published on the in-process bus: onChange(fn) -> unsubscribe,
//   fn({ kind: 'created' | 'updated' | 'deleted', item, previous, event }). Notifiers and the SSE stream subscribe to it.
// - A change that changes nothing (a listener sending the same state again) writes no event, keeps updated_at and is not published.
// - completed_at is set when the status becomes done / failed / cancelled and cleared when it leaves them.
// - context (a JSON object, at most 32 KiB) is merged shallowly: a key set to null removes it. Its text values are cut to their limits (they come
//   from prompts and replies), other wrong values are refused. Events record only the names of the context keys that changed.
// - activity ({kind, text}) on a create / update is stored as an 'activity' event in the same transaction, for the timeline.
// - excerpt (the end of a session transcript, at most 8 KiB) is never stored or published: only in-process subscribers of onChangeInternal
//   (the AI summary) get it with the change.
// - Tokens ('tatt_' + 32 random bytes base64url) are stored as sha256 hashes only; the token itself is returned once, at creation.
// - Terminal tokens (the same format) are made for each shell T-Agent starts (routes/terminal.js: TA_ATTENTION_TOKEN) and live in memory only,
//   as sha256 hashes: they are not in attention_tokens, not in the token list, and end when the terminal closes or the server stops (the
//   shells end with it, so a server start never finds one left over).
// - Pairing codes (6 digits, 10 minutes, one at a time, single use) let another machine get a normal token: createPairing on the page,
//   claimPairing from `t-attention pair`. They live in memory only, as sha256 hashes; too many wrong codes end the active one.
// - Schedules (schema 18, "Scheduled and recurring tasks" in docs/design/attention-schedules.md): schedule, then_action, next_at, schedule_state, runs,
//   last_fired_at and last_done_at. Saving a schedule computes next_at (services/attention-schedule.js); fireDue() (the timer of
//   services/attention-scheduler.js, on this engine only) and runNow() fire an item: the firing is written in one transaction before it is published,
//   so a firing is never notified twice, also across a restart. A recurring item that is done goes back to To do for its next time (one row).
const crypto = require('crypto');
const scheduling = require('./attention-schedule');

const STATUSES = Object.freeze(['todo', 'working', 'waiting_user', 'review', 'done', 'failed', 'cancelled']);
const FINISHED = new Set(['done', 'failed', 'cancelled']);
const PRIORITIES = Object.freeze(['high', 'medium', 'low', 'none']);
const ACTIVITY_KINDS = Object.freeze(['prompt', 'permission', 'question', 'resumed', 'turn_end', 'error', 'session_end', 'note', 'instruction', 'ask', 'report', 'answer']);
const PENDING_KINDS = Object.freeze(['permission', 'question', 'error']);
const LIMITS = Object.freeze({ customStatus: 100, result: 500, contextBytes: 32768, excerptBytes: 8192, activityText: 500, instructionText: 4000, contextFiles: 50, summaryText: 600, title: 300, notes: 20000, externalRef: 200, attentionReason: 500, linkUrl: 2000, linkLabel: 200, source: 64, metaBytes: 8192, tokenName: 80, listDefault: 200, listMax: 1000, events: 100 });
// The fields a create / update body may carry. Anything else in a body is ignored (newer callers may send more).
const CHILDREN_MODES = Object.freeze(['lift', 'delete']);
// attention:delete-children: DELETE /api/attention/:id?children=lift|delete (routes/attention.js, /v1 and the proxy). An older engine answers 409 HAS_CHILDREN.
const DELETE_CHILDREN_CAPABILITY = 'attention:delete-children';
const FIELDS = ['title', 'notes', 'status', 'priority', 'due_date', 'source', 'external_ref', 'attention_reason', 'link_url', 'link_label', 'meta', 'sort_order', 'parent_id', 'custom_status', 'result', 'schedule', 'then_action'];
// The JSON columns of an item (returned parsed).
const JSON_FIELDS = new Set(['meta', 'schedule', 'then_action']);
// The schedule columns the server keeps (not settable by a body): the next fire time, waiting | due, and the history of the runs.
const SCHEDULE_COLUMNS = ['next_at', 'schedule_state', 'runs', 'last_fired_at', 'last_done_at', 'snoozed_until', 'paused_at', 'wait_until'];
// The note a prompt firing leaves when it could not send (English; Chinese in public/js/i18n-zh-server.js). {1} is HH:mm on the owner engine.
const PROMPT_NOTES = {
  busy: time => `The session was busy at ${time}; the prompt was not sent`,
  stopped: time => `The session was not running at ${time}; the prompt was not sent`,
  gone: time => `The session was not found at ${time}; the prompt was not sent`,
  // A delivery that waited, or could not continue the conversation ("Delivering a prompt" in docs/design/attention-prompt-schedules.md).
  not_ready: time => `The session was not ready for input at ${time}; the prompt was not sent`,
  busyTimeout: (minutes, time) => `The session stayed busy for ${minutes} min; the prompt was not sent at ${time}`,
  taskGone: time => `The task of this prompt was deleted; the prompt was not sent at ${time}`,
  taskArchived: time => `The task of this prompt was archived; the prompt was not sent at ${time}`,
  notOpened: time => `The conversation could not be continued at ${time}; the prompt was not sent`,
  stoppedWaiting: time => `Waiting was stopped at ${time}; the prompt was not sent`,
  unreachable: time => `The device of the session could not be reached at ${time}; the prompt was not sent`,
};
// The notes a script run leaves when it did not end well ({1}: its exit status or minutes, then HH:mm).
const SCRIPT_NOTES = {
  exit: (exit, time) => `Script failed (exit ${exit}) at ${time}`,
  timeout: (minutes, time) => `Script stopped after ${minutes} min at ${time}`,
  ended: (_, time) => `Script stopped at ${time}`,
  start: (_, time) => `Script could not start at ${time}`,
  // A tcli call of the run was refused (its schedule grant was revoked, lacks the scope or is not known; "Schedule grants" in docs/design/attention-schedule-runs.md).
  refused: (message, time) => `tcli was refused at ${time}: ${message}`,
};
// Why a schedule grant ended (English; Chinese in public/js/i18n-zh-server.js). The relays show it: "The authorization of the scheduled task “X” was revoked: <reason>".
const GRANT_REASONS = {
  deleted: 'The scheduled task was deleted',
  removed: 'The script was removed',
  changed: 'The action changed',
  moved: 'The script moved to another engine',
};
// A note of a firing (cleared again when a later run goes well or the run is done).
const PROMPT_NOTE = /^(The session was (busy|not ready for input|not running|not found) at \d\d:\d\d; the prompt was not sent|The session stayed busy for \d+ min; the prompt was not sent at \d\d:\d\d|The task of this prompt was (deleted|archived); the prompt was not sent at \d\d:\d\d|The conversation could not be continued at \d\d:\d\d; the prompt was not sent|Waiting was stopped at \d\d:\d\d; the prompt was not sent|The device of the session could not be reached at \d\d:\d\d; the prompt was not sent|Script (failed \(exit \d+\)|stopped after \d+ min|stopped|could not start) at \d\d:\d\d|tcli was refused at \d\d:\d\d: [^\n]*)$/;
// The script runs one item keeps an entry for (older ones go when a run starts).
const SCRIPT_RUNS_KEPT = 5;
// The key of a script run entry: its run id (a run in the background) or its terminal id (a run in a terminal, older versions and older engines).
const runKey = run => (run && (run.run_id || run.terminal_id)) || null;
// The one-line summaries of run records ("Run records" in docs/design/attention-schedule-runs.md; Chinese in public/js/i18n-zh-server.js). A missed
// count is a part of its own after " · ".
const RUN_SUMMARIES = {
  remind: () => 'Reminder fired',
  sent: target => `Prompt sent to ${target}`,
  busy: () => 'Prompt not sent: the session is busy',
  not_ready: () => 'Prompt not sent: the session was not ready for input',
  stopped: () => 'Prompt not sent: the session is not running',
  gone: () => 'Prompt not sent: the session was not found',
  skipped: () => 'Skipped: the last run is still running',
  skippedPrompt: () => 'Skipped: the last prompt is still waiting for its session',
  // A prompt that waits for its session to be idle (the owner engine's clock), and the parts of its summary once it was sent or could not be.
  waiting: until => `Waiting for the session to be idle (up to ${until})`,
  reboundDeleted: () => 'rebound from a deleted session',
  notResumed: () => 'the earlier conversation could not be resumed',
  restarted: () => 'the session was started again',
  engineOldPrompt: name => `${name} needs an update to wait for a busy session`,
  busyTimeout: minutes => `Prompt not sent: the session stayed busy for ${minutes} min`,
  taskGone: () => 'Prompt not sent: the task was deleted',
  taskArchived: () => 'Prompt not sent: the task was archived',
  notOpened: () => 'Prompt not sent: the conversation could not be continued',
  stoppedWaiting: () => 'Prompt not sent: you stopped waiting',
  edited: () => 'Prompt not sent: the schedule was changed while it waited',
  unreachable: name => `Prompt not sent: ${name} could not be reached`,
  paused: () => 'Skipped: English learning is off',
  script: () => 'Script running',
  noStart: () => 'Script did not start',
  // A script for a task of another engine (`then_action.instance`): why that engine did not start it.
  noStartOffline: name => `Script did not start: ${name} could not be reached`,
  noStartOld: name => `Script did not start: ${name} needs an update first`,
  noStartTask: name => `Script did not start: its task is not on ${name}`,
  lost: name => `Script stopped: ${name} no longer knows the run`,
  exit: exit => `Script exited ${exit}`,
  timeout: minutes => `Script stopped after ${minutes} min`,
  ended: () => 'Script stopped: its terminal ended',
  // A background run (no terminal) that a signal ended, and the part that explains a time limit.
  signal: name => `Script stopped by ${name}`,
  noTerminal: () => 'it had no terminal; a script that waits for typed input ends at its time limit',
  // A script on another engine that ran in a terminal because that engine is older than the background runs.
  engineOld: name => `${name} needs an update to run scripts without a terminal`,
  restart: () => 'Script stopped: the server stopped',
  missed: count => `missed ${count} times, fired once`,
};
// The groups an item is shown and ordered in (the page's sections; "Needs you" shows waiting_user and review). A move stays inside one group.
const GROUPS = Object.freeze(['waiting_user', 'review', 'working', 'todo', 'finished']);
const groupOf = status => (FINISHED.has(status) ? 'finished' : status);
const statusesOf = group => (group === 'finished' ? [...FINISHED] : [group]);
const OPEN_STATUSES = Object.freeze(STATUSES.filter(status => !FINISHED.has(status)));
const TOKEN_PATTERN = /^tatt_[A-Za-z0-9_-]{43}$/;
// Control characters other than tab, line feed and carriage return.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const CONTROL_OR_BREAK = /[\u0000-\u001f\u007f]/;

class AttentionError extends Error {
  constructor(code, message, statusCode = 400, extra = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

const invalid = message => new AttentionError('VALIDATION_FAILED', message);
const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');

// Each validator gets the raw body value and returns the stored value. Optional text fields take '' or null as "none".
function text(name, max, { required = false, singleLine = false } = {}) {
  return value => {
    if (value === undefined || value === null || (value === '' && !required)) {
      if (required) throw invalid(`${name} cannot be empty`);
      return null;
    }
    if (typeof value !== 'string') throw invalid(`${name} must be text`);
    const trimmed = singleLine ? value.trim() : value;
    if (required && !trimmed.trim()) throw invalid(`${name} cannot be empty`);
    if (!trimmed) return null;
    if (trimmed.length > max) throw invalid(`${name} cannot exceed ${max} characters`);
    if ((singleLine ? CONTROL_OR_BREAK : CONTROL).test(trimmed)) throw invalid(singleLine ? `${name} cannot contain line breaks or control characters` : `${name} contains disallowed control characters`);
    return trimmed;
  };
}

function oneOf(name, values) {
  return value => {
    if (typeof value !== 'string' || !values.includes(value)) throw invalid(`${name} must be one of: ${values.join(', ')}`);
    return value;
  };
}

function dueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid('due_date must be a date in the form YYYY-MM-DD');
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw invalid('due_date must be a date in the form YYYY-MM-DD');
  return value;
}

// http(s) addresses without credentials, or a page path of this app ('/...', not '//host' and no backslash).
function linkUrl(value) {
  const url = text('link_url', LIMITS.linkUrl, { singleLine: true })(value);
  if (url === null) return null;
  if (url.startsWith('/')) {
    if (url.startsWith('//') || url.includes('\\')) throw invalid('link_url must be an http(s) address or a page path starting with /');
    return url;
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw invalid('link_url must be an http(s) address or a page path starting with /'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw invalid('link_url must be an http(s) address or a page path starting with /');
  if (parsed.username || parsed.password) throw invalid('link_url cannot contain a user name or password');
  return url;
}

function meta(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('meta must be a JSON object');
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > LIMITS.metaBytes) throw invalid(`meta cannot exceed ${LIMITS.metaBytes} bytes of JSON`);
  return json;
}

function sortOrder(value) {
  if (!Number.isSafeInteger(value)) throw invalid('sort_order must be an integer');
  return value;
}

// A task id: a positive integer (a JSON number, or digits in a string).
function idValue(value) {
  if (typeof value === 'string' && /^\d{1,15}$/.test(value.trim())) value = Number(value.trim());
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function parentId(value) {
  if (value === undefined || value === null || value === '') return null;
  const id = idValue(value);
  if (id === null) throw invalid('parent_id must be a task id');
  return id;
}

function source(value) {
  const name = text('source', LIMITS.source, { singleLine: true })(value);
  if (name === null) return null;
  if (!/^[A-Za-z0-9._:@-]+$/.test(name)) throw invalid('source may only contain letters, digits and . _ : @ -');
  return name;
}

const VALIDATORS = {
  title: text('title', LIMITS.title, { required: true, singleLine: true }),
  notes: text('notes', LIMITS.notes),
  status: oneOf('status', STATUSES),
  priority: oneOf('priority', PRIORITIES),
  due_date: dueDate,
  source,
  external_ref: text('external_ref', LIMITS.externalRef, { singleLine: true }),
  attention_reason: text('attention_reason', LIMITS.attentionReason),
  link_url: linkUrl,
  link_label: text('link_label', LIMITS.linkLabel, { singleLine: true }),
  meta,
  sort_order: sortOrder,
  parent_id: parentId,
  custom_status: text('custom_status', LIMITS.customStatus, { singleLine: true }),
  result: text('result', LIMITS.result, { singleLine: true }),
  // Checked here, made canonical in the transaction (resolveSchedule: the zone and the first day of an older value are kept when they are not sent).
  schedule: value => ({ raw: value, checked: scheduleCheck(value) }),
  then_action: value => { const action = scheduleCall(() => scheduling.normalizeThenAction(value)); return action ? JSON.stringify(action) : null; },
};
// A schedule error as the service's 400.
function scheduleCall(fn) {
  try { return fn(); } catch (error) {
    if (error instanceof scheduling.ScheduleError) throw error.code === scheduling.TOO_FREQUENT ? new AttentionError(error.code, error.message) : invalid(error.message);
    throw error;
  }
}
function scheduleCheck(value) {
  return scheduleCall(() => scheduling.normalizeSchedule(value, { tz: 'UTC', starts: '2000-01-01', anchor: '2000-01-01T00:00' }));
}

// The fields present in a body, validated. Unknown fields are ignored; a body that is not an object is refused.
function readFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('The request body must be a JSON object');
  const out = {};
  // context, activity and excerpt are read by readBody.
  for (const field of FIELDS) if (Object.prototype.hasOwnProperty.call(body, field)) out[field] = VALIDATORS[field](body[field]);
  // parent_ref: the parent named by its external_ref, resolved to parent_id inside the transaction ('' or null: no parent).
  if (Object.prototype.hasOwnProperty.call(body, 'parent_ref')) {
    if (Object.prototype.hasOwnProperty.call(body, 'parent_id')) throw invalid('Give parent_id or parent_ref, not both');
    const ref = text('parent_ref', LIMITS.externalRef, { singleLine: true })(body.parent_ref);
    out.parent_id = ref === null ? null : { ref };
  }
  return out;
}

// Context values. Text is cut to its limit (it comes from prompts, replies and tool input) after control characters other than tab and line
// breaks are dropped; a wrong type or an unknown enum value is refused.
function clip(name, max) {
  return value => {
    if (typeof value !== 'string') throw invalid(`context.${name} must be text`);
    return value.replace(new RegExp(CONTROL.source, 'g'), '').slice(0, max);
  };
}
function isoTime(name) {
  return value => {
    if (typeof value !== 'string' || value.length > 40 || Number.isNaN(Date.parse(value))) throw invalid(`context.${name} must be an ISO 8601 time`);
    return value;
  };
}
function count(name) {
  return value => {
    if (!Number.isSafeInteger(value) || value < 0) throw invalid(`context.${name} must be a whole number of 0 or more`);
    return value;
  };
}
function plainObject(name, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${name ? `context.${name}` : 'context'} must be a JSON object`);
  return value;
}
// Known keys of an object value: missing optional keys are left out, unknown keys are dropped.
function shape(name, parts, { nullable = true, required = [] } = {}) {
  return value => {
    if (value === null && nullable) return null;
    plainObject(name, value);
    const out = {};
    for (const [key, check] of Object.entries(parts)) {
      if (value[key] === undefined || value[key] === null) {
        if (required.includes(key)) throw invalid(`context.${name}.${key} is required`);
        continue;
      }
      out[key] = check(value[key]);
    }
    return out;
  };
}
// context.command of a task made by a command to an assignee (docs/design/attention-assignees.md). `tag` and `sent_at` may be null and are kept so.
function commandContext(value) {
  if (value === null) return null;
  plainObject('command', value);
  if (value.via !== 'text' && value.via !== 'voice') throw invalid("context.command.via must be 'text' or 'voice'");
  return {
    tag: value.tag ? clip('command.tag', 40)(value.tag) : null,
    via: value.via,
    auto: value.auto === true,
    sent_at: value.sent_at ? isoTime('command.sent_at')(value.sent_at) : null,
    ...(value.text ? { text: clip('command.text', LIMITS.instructionText)(value.text) } : {}),
    ...(value.by === 'steward' ? { by: 'steward' } : {}),
  };
}
const CONTEXT_KEYS = {
  assignee: value => clip('assignee', 32)(value),
  command: commandContext,
  goal: clip('goal', 2000),
  latest_prompt: clip('latest_prompt', 2000),
  last_reply: clip('last_reply', 2000),
  pending: shape('pending', {
    kind: value => { if (!PENDING_KINDS.includes(value)) throw invalid(`context.pending.kind must be one of: ${PENDING_KINDS.join(', ')}`); return value; },
    text: clip('pending.text', 1000), tool: clip('pending.tool', 200), command: clip('pending.command', 1000),
  }, { required: ['kind'] }),
  files: value => {
    if (!Array.isArray(value)) throw invalid('context.files must be a list');
    return value.slice(0, LIMITS.contextFiles).map(entry => shape('files', { path: clip('files.path', 1000), added: count('files.added'), deleted: count('files.deleted') }, { nullable: false, required: ['path'] })(entry));
  },
  cwd: clip('cwd', 1000),
  branch: clip('branch', 200),
  host: clip('host', 200),
  started_at: isoTime('started_at'),
  turn_started_at: isoTime('turn_started_at'),
  turns: count('turns'),
  session: shape('session', { agent: clip('session.agent', 32), id: clip('session.id', 200), resume: clip('session.resume', 2000) }, { nullable: false }),
  tagent: shape('tagent', { task_id: clip('tagent.task_id', 64), terminal_id: clip('tagent.terminal_id', 64), instance: clip('tagent.instance', 64) }),
  summary: shape('summary', { text: clip('summary.text', LIMITS.summaryText), at: isoTime('summary.at'), model: clip('summary.model', 80) }, { required: ['text'] }),
};
// A context patch: { key: value | null }, null removes the key. Unknown keys are dropped.
function contextPatch(value) {
  if (value === undefined) return undefined;
  if (value === null) return null; // clears the whole context
  plainObject('', value);
  const patch = {};
  for (const [key, check] of Object.entries(CONTEXT_KEYS)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    patch[key] = value[key] === null ? null : check(value[key]);
  }
  return patch;
}
function mergeContext(current, patch) {
  if (patch === undefined) return current;
  if (patch === null) return null;
  const next = { ...(current || {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key]; else next[key] = value;
  }
  if (!Object.keys(next).length) return null;
  if (Buffer.byteLength(JSON.stringify(next), 'utf8') > LIMITS.contextBytes) throw invalid(`context cannot exceed ${LIMITS.contextBytes} bytes of JSON`);
  return next;
}
function activity(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('activity must be a JSON object');
  if (!ACTIVITY_KINDS.includes(value.kind)) throw invalid(`activity.kind must be one of: ${ACTIVITY_KINDS.join(', ')}`);
  const textValue = value.text === undefined || value.text === null ? '' : value.text;
  if (typeof textValue !== 'string') throw invalid('activity.text must be text');
  return { kind: value.kind, text: textValue.replace(new RegExp(CONTROL.source, 'g'), '').slice(0, value.kind === 'instruction' ? LIMITS.instructionText : LIMITS.activityText) };
}
// The end of the session transcript: the last 8 KiB are kept (in memory only).
function excerpt(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw invalid('excerpt must be text');
  const clean = value.replace(new RegExp(CONTROL.source, 'g'), '');
  const bytes = Buffer.from(clean, 'utf8');
  if (bytes.length <= LIMITS.excerptBytes) return clean;
  return bytes.subarray(bytes.length - LIMITS.excerptBytes).toString('utf8').replace(/^\uFFFD+/, ''); // a cut character at the start is dropped
}
// ---- The stored ask and report ("The stored ask and report" in docs/design/attention-desk.md) ----
const DESK = Object.freeze({ question: 300, why: 1000, options: 6, optionLabel: 60, optionThen: 200, unanswered: 300, plan: 4000, conclusion: 500, line: 200, lines: 8, step: 300, steps: 12, outputs: 8, outputLabel: 60 });
const object = (name, value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${name} must be a JSON object`);
  return value;
};
const list = (name, value, max) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${name} must be a list`);
  if (value.length > max) throw invalid(`${name} can have at most ${max} entries`);
  return value;
};
// Optional text: absent, null and empty are left out of the stored object.
const optional = (name, value, max, options) => {
  const found = text(name, max, options)(value);
  return found === null ? undefined : found;
};
const dropEmpty = entry => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
const lines = (name, value) => list(name, value, DESK.lines).map(line => text(name, DESK.line, { required: true, singleLine: true })(line));
function readAsk(value) {
  if (value === null) return null;
  object('ask', value);
  const options = list('ask.options', value.options, DESK.options).map(entry => {
    object('ask.options', entry);
    return dropEmpty({
      label: text('ask.options.label', DESK.optionLabel, { required: true, singleLine: true })(entry.label),
      then: optional('ask.options.then', entry.then, DESK.optionThen, { singleLine: true }),
      recommended: entry.recommended === true ? true : undefined,
    });
  });
  if (options.filter(entry => entry.recommended).length > 1) throw invalid('ask.options can have only one recommended option');
  return dropEmpty({
    question: text('ask.question', DESK.question, { required: true, singleLine: true })(value.question),
    why: optional('ask.why', value.why, DESK.why),
    options,
    unanswered: optional('ask.unanswered', value.unanswered, DESK.unanswered),
    plan: optional('ask.plan', value.plan, DESK.plan),
  });
}
function readReport(value) {
  if (value === null) return null;
  object('report', value);
  return {
    conclusion: text('report.conclusion', DESK.conclusion, { required: true })(value.conclusion),
    did: lines('report.did', value.did),
    verified: lines('report.verified', value.verified),
    unverified: lines('report.unverified', value.unverified),
    needs: list('report.needs', value.needs, DESK.steps).map(step => ({ text: text('report.needs', DESK.step, { required: true, singleLine: true })(step), done: false })),
    outputs: list('report.outputs', value.outputs, DESK.outputs).map(entry => {
      object('report.outputs', entry);
      let url;
      try { url = linkUrl(entry.url); } catch (error) { throw invalid(error.message.replace(/^link_url/, 'report.outputs.url')); }
      return dropEmpty({ label: text('report.outputs.label', DESK.outputLabel, { required: true, singleLine: true })(entry.label), url: url === null ? undefined : url });
    }),
  };
}
const deskId = prefix => `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
const reportReason = needs => (needs.length ? `Check ${needs.length} step${needs.length === 1 ? '' : 's'} and confirm.` : 'Finished. Read the report.');
// A body's `ask` / `report` turned into what the writers apply: the fields it implies, the context patch and the timeline entry. Called inside the
// write's transaction (`at` is its time).
function deskParts({ fields, context, ask, report }, at) {
  if (ask === undefined && report === undefined) return { fields, context, entries: [] };
  const out = { ...fields };
  const patch = { ...(context || {}) };
  const entries = [];
  if (ask === null) patch.ask = null;
  if (report === null) patch.report = null;
  if (ask) {
    if (out.status !== undefined && out.status !== 'waiting_user') throw invalid('An ask needs the status waiting_user');
    out.status = 'waiting_user';
    if (out.attention_reason === undefined) out.attention_reason = ask.question;
    patch.ask = { id: deskId('ask'), at, ...ask };
    entries.push({ kind: 'ask', text: ask.question, ask: patch.ask });
  }
  if (report) {
    if (out.status === undefined) out.status = 'review';
    if (out.result === undefined) out.result = report.conclusion.replace(/\s+/g, ' ').trim().slice(0, LIMITS.result);
    if (out.attention_reason === undefined) out.attention_reason = reportReason(report.needs);
    patch.report = { id: deskId('rp'), at, ...report };
    entries.push({ kind: 'report', text: report.conclusion, report: patch.report });
  }
  return { fields: out, context: patch, entries };
}
// The Claude listener's end of a turn (its Stop hook): the turn ended, or it goes on with background work.
const isTurnEnd = entry => Boolean(entry) && (entry.kind === 'turn_end' || (entry.kind === 'note' && /^Waiting for (\d+ sub-agent|background work:)/.test(entry.text)));
// An agent that asked, or reported, ends its turn right after: that end of turn neither takes the question back nor replaces the report's reason.
function keepDesk(fields, before, beforeContext, entry) {
  if (!beforeContext || !isTurnEnd(entry)) return fields;
  const out = { ...fields };
  if (before.status === 'waiting_user' && beforeContext.ask && out.status !== undefined) { delete out.status; delete out.attention_reason; }
  else if (before.status === 'review' && beforeContext.report && out.status === 'review') delete out.attention_reason;
  return out;
}
// The ask is kept only while the task waits.
function withoutAsk(context) {
  if (!context || !context.ask) return context;
  const { ask, ...rest } = context;
  return Object.keys(rest).length ? rest : null;
}
function checkContextSize(context) {
  if (context && Buffer.byteLength(JSON.stringify(context), 'utf8') > LIMITS.contextBytes) throw invalid(`context cannot exceed ${LIMITS.contextBytes} bytes of JSON`);
  return context;
}

// The whole body: the stored fields, the context patch, the activity entry and the excerpt. tagent: the T-Agent terminal of the terminal
// token that sends it (verifyToken), or null; see tieToTerminal.
function readBody(body, tagent = null) {
  const fields = readFields(body);
  const given = name => Object.prototype.hasOwnProperty.call(body, name);
  const ask = given('ask') && body.ask !== undefined ? readAsk(body.ask) : undefined;
  const report = given('report') && body.report !== undefined ? readReport(body.report) : undefined;
  if (ask && report) throw invalid('Give an ask or a report, not both');
  return { fields, context: contextPatch(body.context), activity: activity(body.activity), excerpt: excerpt(body.excerpt), plainTurnEnd: body.plain_turn_end === true, tagent, ask, report };
}
// The Claude listener's task of a session.
const LISTENER_REF = /^claude:/;
// The steward's own writes (docs/design/attention-steward.md; `steward` of create / update / upsertByRef is set by the routes, never by a body). Its
// session's listener task is tied to it and marked `context.steward`, so the desk leaves it out and nothing notifies. A task it makes for the person
// is marked `context.steward_made` and tied to no session: it stays the person's. Its updates tie nothing either.
const stewardListener = (parts, ref) => Boolean(parts.steward) && LISTENER_REF.test(ref || '');
const tagentFor = (parts, ref) => (parts.steward && !stewardListener(parts, ref) ? null : parts.tagent);
// A write with a terminal token ties the item to that terminal: context.tagent is set from the token when the item has none and the patch does
// not name it (also not to remove it) and does not clear the whole context. An existing tagent is never overwritten. Returns the context patch.
function tieToTerminal(patch, current, tagent) {
  if (!tagent || patch === null || (current && current.tagent)) return patch;
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'tagent')) return patch;
  return { ...(patch || {}), tagent: { task_id: tagent.task_id, terminal_id: tagent.terminal_id, ...(tagent.instance ? { instance: tagent.instance } : {}) } };
}
const parseJson = value => { if (!value) return null; try { return JSON.parse(value); } catch { return null; } };
const contextKeysChanged = (before, after) => [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
  .filter(key => JSON.stringify((before || {})[key]) !== JSON.stringify((after || {})[key])).sort();

// An item as every answer, stream and copy carries it: the JSON columns parsed, and schedule_text (the schedule in one English sentence).
function rowToItem(row) {
  if (!row) return null;
  const schedule = parseJson(row.schedule);
  const item = { ...row, meta: parseJson(row.meta), context: parseJson(row.context) };
  if (Object.prototype.hasOwnProperty.call(row, 'schedule')) {
    item.schedule = schedule;
    item.then_action = parseJson(row.then_action);
    item.schedule_text = schedule ? scheduling.describe(schedule) : null;
    // The script runs of the item, oldest first, at most SCRIPT_RUNS_KEPT: { terminal_id | run_id, at, ended_at?, outcome?, exit?, duration_ms? } (a run in
    // the background has a run_id and no terminal; an older run has a terminal_id).
    item.script_runs = Array.isArray(parseJson(row.script_runs)) ? parseJson(row.script_runs) : [];
    // The exit status of the last script run that ended (null: none yet, or it was stopped: the time limit, a terminal that ended first).
    const ended = item.script_runs.filter(run => run && run.ended_at);
    item.last_exit = ended.length && Number.isInteger(ended[ended.length - 1].exit) && ended[ended.length - 1].outcome === 'exit' ? ended[ended.length - 1].exit : null;
  }
  return item;
}

// The statuses a list is asked for ('a,b' or an array), [] for none.
function statusList(status) {
  if (status === undefined || status === null || status === '') return [];
  return (Array.isArray(status) ? status : String(status).split(',')).map(value => String(value).trim()).filter(Boolean);
}

// recentFinished of a list (`recent_finished` of GET /api/attention and /v1/attention): how many of the items finished last the list also returns,
// or null: not asked for, or a list that decides about finished items itself (a status filter, includeDone). The routes put the number into
// their answer, so a caller knows that the list has them; a service older than this parameter ignores it and answers without the number.
function recentFinishedOf({ status, includeDone = false, recentFinished } = {}) {
  if (recentFinished === undefined || recentFinished === null || recentFinished === '') return null;
  const count = Number(recentFinished);
  if (!Number.isInteger(count) || count < 1) throw invalid(`recent_finished must be an integer between 1 and ${LIMITS.listMax}`);
  return includeDone || statusList(status).length ? null : Math.min(count, LIMITS.listMax);
}

function rowToEvent(row) {
  if (!row) return null;
  let data = null;
  if (row.data) { try { data = JSON.parse(row.data); } catch { data = null; } }
  return { ...row, data };
}

const PAIRING = Object.freeze({ ttlMs: 10 * 60 * 1000, maxFailures: 20 });

// The address a paired machine is given: an http(s) origin without user name, password, query or fragment.
function pairingUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || '')); } catch { throw invalid('origin must be the http(s) address of this page'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw invalid('origin must be the http(s) address of this page');
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

// scopes (attention_tokens.scopes, space separated): extra permissions; 'market' = "Can manage plugins" (/api/attention/market). Off by default.
const TOKEN_SCOPES = Object.freeze(['market']);
const scopesOf = row => String((row && row.scopes) || '').split(/\s+/).filter(scope => TOKEN_SCOPES.includes(scope));
const tokenView = row => ({ id: row.id, name: row.name, created_at: row.created_at, last_used_at: row.last_used_at, revoked_at: row.revoked_at, market: scopesOf(row).includes('market') });

// Schema 11: the tree and outcome columns of attention_items (db/index.js runs this at start; the service runs it too, for a database made
// from an older schema.sql). parent_id refers to another item; deleting a parent that still has children is refused (the service answers 409
// before the database would).
function ensureTreeColumns(db) {
  const columns = db.prepare('PRAGMA table_info(attention_items)').all().map(column => column.name);
  if (!columns.includes('parent_id')) db.exec('ALTER TABLE attention_items ADD COLUMN parent_id INTEGER REFERENCES attention_items(id)');
  if (!columns.includes('custom_status')) db.exec('ALTER TABLE attention_items ADD COLUMN custom_status TEXT');
  if (!columns.includes('result')) db.exec('ALTER TABLE attention_items ADD COLUMN result TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_attention_items_parent ON attention_items (parent_id)');
  // The items finished last (list with recentFinished). db/schema.sql makes it at every start; here for a database made from an older schema.sql.
  // An index only: no schema generation, an older version reads and writes the table as before.
  db.exec('CREATE INDEX IF NOT EXISTS idx_attention_items_completed ON attention_items (completed_at)');
}

// Schema 18: the schedule columns of attention_items (db/index.js runs this at start, the service too). Nullable columns and runs with a default, so the
// items of an older database simply have no schedule; any lower schema works. The index on next_at is made here, not in schema.sql (which runs before
// the column exists on an older database): the timer reads the items due from it.
function ensureScheduleColumns(db) {
  const columns = db.prepare('PRAGMA table_info(attention_items)').all().map(column => column.name);
  for (const column of ['schedule', 'then_action', 'next_at', 'schedule_state', 'last_fired_at', 'last_done_at', 'script_runs', 'snoozed_until', 'paused_at', 'wait_until']) {
    if (!columns.includes(column)) db.exec(`ALTER TABLE attention_items ADD COLUMN ${column} TEXT`);
  }
  if (!columns.includes('runs')) db.exec('ALTER TABLE attention_items ADD COLUMN runs INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_attention_items_next ON attention_items (next_at)');
}

// timeZone(): the IANA zone of this engine (a new schedule is kept in it). sessions: the terminals of this engine (routes/terminal.js; set later
// with setSessions): { check(taskId, terminalId) -> 'idle' | 'busy' | 'stopped' | 'gone', send(taskId, terminalId, text) -> boolean (a prompt),
// scriptTask(taskId) -> 'ok' | 'archived' | 'gone', runBackground(taskId, { title, script, timeoutMs, grantId, onEnd }) -> { run_id } (a script run in the
// background; runScript(...) -> { terminal_id } runs it in a terminal and is used when runBackground is missing), liveLog(runId) -> the log so far of an open
// background run, removeTerminal(taskId, terminalId), names?(taskId, terminalId) -> { task, terminal } (the titles a run record names a prompt's session by) }.
// `paused(row)`: true while a scheduled item must not fire (the English coach's reminders while the switch "English learning" is off, services/learn-enabled.js):
// its time moves on to the next one as for a skipped run, with a run record that says why, and nothing is sent or notified.
// `undo`: the service of services/undo-deletes.js, for Delete with Undo (kind `attention-task`); without it removeUndoable answers 409
// DELETE_UNDO_UNSUPPORTED and the page asks before the plain delete.
function createAttentionService({ db, now = () => new Date(), timeZone = scheduling.systemZone, sessions = null, paused = null, undo = null } = {}) {
  if (!db) throw new Error('createAttentionService needs a database');
  ensureScheduleColumns(db);
  let promptSessions = sessions;
  // A prompt of a session on another engine (`then_action.instance`, "Tasks on the main engine" in docs/design/attention-schedules.md): the main engine
  // sends it over the service link. { instance: () => this engine's id, adapter: { check(action), send(action), names(action) } }, set by server.js.
  let remotePrompts = null;
  // Items whose script another engine is asked to start right now (startRemoteScript): their run counts as open until the answer.
  const remoteStarting = new Set();
  const remoteAction = action => Boolean(remotePrompts && action && action.instance && action.instance !== remotePrompts.instance());

  // ---- Schedule grants ("Schedule grants" in docs/design/attention-schedule-runs.md, services/schedule-grants.js) ----
  // The own authorization of a script action for tcli, kept on the engine that runs the script. Saving a script action issues it (or brings its scopes and title
  // up to date), a changed script text replaces it, deleting the item, removing the action, changing its kind or moving it to another engine revokes it. Another
  // engine is asked over the service link (adapter.syncGrant, adapter.revokeGrant); a save never fails for a grant, and an engine that is away issues it at the
  // next firing. { service: the grants of this engine, instance: () => this engine's instance id }, set by server.js.
  let grantHook = null;
  const grantWork = new Set(); // the calls to other engines that are still going (settleGrants, for tests)
  const selfInstance = () => { try { return grantHook ? grantHook.instance() || null : null; } catch { return null; } };
  const scriptActionOf = item => { const action = item && item.then_action; return action && action.kind === 'script' ? action : null; };
  const grantBody = (item, action) => ({
    owner_instance: selfInstance(), item_id: Number(item.id), item_title: String(item.title || ''), task_id: Number(action.task_id),
    script_hash: require('./schedule-grants').hashScript(action.script), scopes: Array.isArray(action.grant_scopes) ? action.grant_scopes : null,
  });
  const ensureLocal = (body, { force = false } = {}) => grantHook.service.ensure({ ownerInstance: body.owner_instance, itemId: body.item_id, itemTitle: body.item_title, taskId: body.task_id, scriptHash: body.script_hash, scopes: body.scopes, force });
  function trackGrant(promise) {
    grantWork.add(promise);
    promise.then(() => grantWork.delete(promise), () => grantWork.delete(promise));
    return promise;
  }
  const quiet = error => { if (!error || !['OFFLINE', 'OLD_ENGINE'].includes(error.code)) console.warn(`T-Attention: a schedule grant could not be updated: ${(error && error.message) || error}`); };
  // One grant call for `action`'s engine: local (a function that runs now) or remote (a promise that is only logged when it fails).
  function grantCall(action, local, remote) {
    try {
      if (remoteAction(action)) { trackGrant(Promise.resolve().then(remote).catch(quiet)); return; }
      local();
    } catch (error) { quiet(error); }
  }
  const revokeRemote = (action, item, reason) => remotePrompts.adapter.revokeGrant(action, { owner_instance: selfInstance(), item_id: Number(item.id), reason });
  // After a change was stored: `before` and `after` are items (parsed, or null); `deleted`: the item is gone.
  function syncGrants(before, after, { deleted = false } = {}) {
    if (!grantHook || !selfInstance()) return;
    const was = scriptActionOf(before);
    const is = deleted ? null : scriptActionOf(after);
    const same = Boolean(was && is) && Boolean(remoteAction(was)) === Boolean(remoteAction(is)) && (!remoteAction(was) || was.instance === is.instance);
    if (was && is && same && before.title === after.title && JSON.stringify(was) === JSON.stringify(is)) return;
    if (was && (!is || !same)) {
      const reason = deleted ? GRANT_REASONS.deleted : !is ? (after && after.then_action ? GRANT_REASONS.changed : GRANT_REASONS.removed) : GRANT_REASONS.moved;
      grantCall(was, () => grantHook.service.revokeItem(selfInstance(), before.id, reason), () => revokeRemote(was, before, reason));
    }
    if (is) {
      const body = grantBody(after, is);
      grantCall(is, () => ensureLocal(body), () => remotePrompts.adapter.syncGrant(is, body));
    }
  }
  const settleGrants = () => Promise.all([...grantWork]).then(() => undefined);
  function setGrants(value) { grantHook = value || null; }
  // attention_tokens.scopes was added after schema 9 shipped (db/index.js adds it at start; a database made from an older schema.sql gets it here).
  if (!db.prepare('PRAGMA table_info(attention_tokens)').all().some(column => column.name === 'scopes')) db.exec('ALTER TABLE attention_tokens ADD COLUMN scopes TEXT');
  ensureTreeColumns(db);
  // The run records of scheduled tasks (services/attention-runs.js), this engine's own items only.
  const runStore = require('./attention-runs').createRunStore({ db, now, error: (code, message, status) => new AttentionError(code, message, status) });
  const listeners = new Set();
  const internalListeners = new Set();
  const stamp = () => now().toISOString();
  // The first-run guide's per-owner flags (services/attention-guide.js), served by GET / PUT /api/attention/settings/guide.
  const guide = require('./attention-guide').createAttentionGuide({ db, now, AttentionError });
  const actorOf = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, LIMITS.source) : 'user');

  const selectItem = db.prepare('SELECT * FROM attention_items WHERE id = ?');
  const selectByRef = db.prepare('SELECT * FROM attention_items WHERE external_ref = ?');
  const insertEvent = db.prepare('INSERT INTO attention_events (item_id, at, actor, type, from_status, to_status, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const selectEvent = db.prepare('SELECT * FROM attention_events WHERE id = ?');

  // Public subscribers get the change; in-process ones of onChangeInternal also get the request's excerpt (never stored or sent to a page).
  // plain_turn_end (body field, see "T-Attention" in docs/design/architecture-features-and-page.md) is copied onto this one published change and never stored, so no later change inherits it.
  function emit(rawChange, extra = null) {
    const { excerpt: transcript = null, plainTurnEnd = false } = extra || {};
    const change = plainTurnEnd ? { ...rawChange, plain_turn_end: true } : rawChange;
    for (const listener of [...listeners]) {
      try { listener(change); } catch (error) { console.warn(`T-Attention: a change listener failed: ${error.message}`); }
    }
    for (const listener of [...internalListeners]) {
      try { listener({ ...change, excerpt: transcript }); } catch (error) { console.warn(`T-Attention: a change listener failed: ${error.message}`); }
    }
  }

  function onChangeInternal(fn) {
    if (typeof fn !== 'function') throw new TypeError('onChangeInternal needs a function');
    internalListeners.add(fn);
    return () => { internalListeners.delete(fn); };
  }

  function onChange(fn) {
    if (typeof fn !== 'function') throw new TypeError('onChange needs a function');
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function writeEvent(itemId, at, actor, type, fromStatus, toStatus, data) {
    const id = insertEvent.run(itemId, at, actor, type, fromStatus || null, toStatus || null, data ? JSON.stringify(data) : null).lastInsertRowid;
    return rowToEvent(selectEvent.get(id));
  }

  // The list, sort_order DESC, then id DESC. Without a status filter and without includeDone it has the open items only; they are asked for by
  // name (status IN the open statuses), so the query walks idx_attention_items_status and its cost follows the open items: NOT IN the finished
  // ones reads the whole table, and the finished items are most of it.
  // recentFinished (that default list only, see recentFinishedOf): after the open items come the items finished last, at most that many, newest
  // first (completed_at DESC, then the list's order), under the same parent and q filters. They are read along idx_attention_items_completed,
  // from its newest end; `+status` keeps the planner off the status index (with statistics it could pick it, and then read and sort every
  // finished item to find the newest).
  function list({ status, q, limit, includeDone = false, parent, recentFinished } = {}) {
    const filters = [];
    const filterParams = [];
    if (parent !== undefined && parent !== null && parent !== '') {
      const id = idValue(parent);
      if (id === null) throw invalid('parent must be a task id');
      filters.push('parent_id = ?');
      filterParams.push(id);
    }
    const statuses = statusList(status);
    for (const value of statuses) if (!STATUSES.includes(value)) throw invalid(`status must be one of: ${STATUSES.join(', ')}`);
    const recent = recentFinishedOf({ status, includeDone, recentFinished });
    if (q !== undefined && q !== null && String(q).trim()) {
      const pattern = `%${String(q).trim().slice(0, 200).replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
      filters.push("(title LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' OR attention_reason LIKE ? ESCAPE '\\')");
      filterParams.push(pattern, pattern, pattern);
    }
    let max = LIMITS.listDefault;
    if (limit !== undefined && limit !== null && limit !== '') {
      max = Number(limit);
      if (!Number.isInteger(max) || max < 1) throw invalid(`limit must be an integer between 1 and ${LIMITS.listMax}`);
      max = Math.min(max, LIMITS.listMax);
    }
    const wanted = statuses.length ? statuses : (includeDone ? null : OPEN_STATUSES);
    const where = [...(wanted ? [`status IN (${wanted.map(() => '?').join(',')})`] : []), ...filters];
    const sql = `SELECT * FROM attention_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY sort_order DESC, id DESC LIMIT ?`;
    const items = db.prepare(sql).all(...(wanted || []), ...filterParams, max).map(rowToItem);
    if (recent === null) return items;
    const finished = [...FINISHED];
    const finishedSql = `SELECT * FROM attention_items WHERE ${[`+status IN (${finished.map(() => '?').join(',')})`, ...filters].join(' AND ')}
      ORDER BY completed_at DESC, sort_order DESC, id DESC LIMIT ?`;
    return [...items, ...db.prepare(finishedSql).all(...finished, ...filterParams, recent).map(rowToItem)];
  }

  function get(id) {
    return rowToItem(selectItem.get(Number(id)));
  }

  // For the plugin overview: the open items written by one source (a listener's name) and the time of its newest item change or event.
  function sourceStats(name) {
    const finished = [...FINISHED];
    const open = db.prepare(`SELECT COUNT(*) AS n FROM attention_items WHERE source = ? AND status NOT IN (${finished.map(() => '?').join(',')})`).get(name, ...finished).n;
    const last = db.prepare(`SELECT MAX(at) AS at FROM (
      SELECT MAX(updated_at) AS at FROM attention_items WHERE source = ?
      UNION ALL SELECT MAX(e.at) AS at FROM attention_events e JOIN attention_items i ON i.id = e.item_id WHERE i.source = ?)`).get(name, name).at;
    return { itemCount: Number(open) || 0, lastEventAt: last || null };
  }

  function getByRef(ref) {
    return rowToItem(selectByRef.get(String(ref)));
  }

  function events(id, limit = LIMITS.events) {
    return db.prepare('SELECT * FROM attention_events WHERE item_id = ? ORDER BY id DESC LIMIT ?').all(Number(id), Math.min(Number(limit) || LIMITS.events, LIMITS.events)).map(rowToEvent);
  }

  function detail(id) {
    const item = get(id);
    if (!item) return null;
    return { item, events: events(id) };
  }

  function detailByRef(ref) {
    const item = typeof ref === 'string' && ref ? getByRef(ref) : null;
    return item ? { item, events: events(item.id) } : null;
  }

  // Inside a transaction: parent_ref ({ ref }) becomes the id of the item with that external_ref.
  function resolveParent(fields) {
    if (!fields.parent_id || typeof fields.parent_id !== 'object') return fields;
    const parent = selectByRef.get(fields.parent_id.ref);
    if (!parent) throw invalid('Unknown parent');
    return { ...fields, parent_id: parent.id };
  }

  // Inside a transaction: the parent must exist and must not be the item itself or one of its descendants.
  function checkParent(itemId, parent) {
    if (parent === null || parent === undefined) return;
    let row = selectItem.get(parent);
    if (!row) throw invalid('Unknown parent');
    const seen = new Set();
    while (row && !seen.has(row.id)) {
      if (row.id === itemId) throw invalid('Parent cycle');
      seen.add(row.id);
      row = row.parent_id === null || row.parent_id === undefined ? null : selectItem.get(row.parent_id);
    }
  }

  // ---- Schedules ----
  const iso = ms => new Date(ms).toISOString();
  const zone = () => { const tz = timeZone(); return scheduling.validZone(tz) ? tz : 'UTC'; };
  // The canonical schedule of a body value (JSON text, or null), against the item's current one: a value that names no zone or no first day keeps
  // those of the current schedule when it is the same schedule then (so the page sending it back changes nothing); else it gets this engine's
  // zone and today as its first day.
  function resolveSchedule(raw, beforeText) {
    const previous = parseJson(beforeText);
    if (previous) {
      let kept = null;
      try { kept = scheduling.normalizeSchedule(raw, { tz: previous.tz, starts: previous.starts, anchor: previous.rule && previous.rule.starts }); } catch { kept = null; } // checked again below
      if (kept && JSON.stringify(kept) === beforeText) return beforeText;
      // Only the length (duration, all day) changed: the zone and first day stay too.
      if (kept && scheduling.sameTiming(kept, previous)) return JSON.stringify(kept);
    }
    const tz = zone();
    const fresh = scheduleCall(() => scheduling.normalizeSchedule(raw, { tz, starts: scheduling.dateText(scheduling.localDateOf(now().getTime(), tz)), anchor: scheduling.anchorNow(now().getTime(), tz) }));
    return fresh ? JSON.stringify(fresh) : null;
  }
  // An action sent back without `instance` (the page's form has no engine field) that names the same session or task as the saved one keeps the saved
  // engine, so editing the text of a prompt or a script never moves it to the engine that holds the item.
  function keepInstance(text, beforeText) {
    const action = parseJson(text);
    const saved = parseJson(beforeText);
    if (!action || !saved || action.kind !== saved.kind || String(action.task_id) !== String(saved.task_id)) return text;
    if (action.kind === 'prompt' && action.terminal_id !== saved.terminal_id) return text;
    // A script sent back without `grant_scopes` (the CLI, an older page) keeps the saved ones: an edit never widens what the script may use.
    const scopes = action.kind === 'script' && !action.grant_scopes && saved.grant_scopes ? { grant_scopes: saved.grant_scopes } : {};
    const instance = !action.instance && saved.instance ? { instance: saved.instance } : {};
    // A prompt sent back without its conversation, busy wait or acknowledgement of the frequency warning keeps the saved ones.
    const extras = {};
    if (action.kind === 'prompt') for (const key of ['agent_session', 'busy_wait_min', 'frequency_ack_at']) if (action[key] === undefined && saved[key] !== undefined) extras[key] = saved[key];
    return Object.keys({ ...scopes, ...instance, ...extras }).length ? JSON.stringify({ ...action, ...scopes, ...instance, ...extras }) : text;
  }
  // An action without `instance` names this engine's session or task: it says so (once the engines are linked, so a task handed over or read on the
  // main engine later still runs here).
  function ownInstance(text) {
    const action = parseJson(text);
    if (!action || action.instance || (action.kind !== 'prompt' && action.kind !== 'script') || !remotePrompts) return text;
    let self = null;
    try { self = remotePrompts.instance(); } catch { self = null; }
    return self ? JSON.stringify({ ...action, instance: self }) : text;
  }
  // A prompt must name a session of this engine, a script a task of it that is in use (when the sessions are known here). A session or task of another
  // engine (`instance`) is checked when it is sent or run.
  function checkPrompt(text) {
    const action = parseJson(text);
    if (action && remoteAction(action)) return;
    if (action && action.kind === 'script' && promptSessions && typeof promptSessions.scriptTask === 'function') {
      const state = promptSessions.scriptTask(Number(action.task_id));
      if (state === 'archived') throw invalid('The script names a task that is archived; restore it first');
      if (state !== 'ok') throw invalid('The script names a task that does not exist on this device');
      return;
    }
    if (!action || action.kind !== 'prompt' || !promptSessions || typeof promptSessions.check !== 'function') return;
    let state = 'gone';
    try { state = promptSessions.check(Number(action.task_id), action.terminal_id); } catch { state = 'gone'; }
    if (state === 'gone') throw invalid('The prompt names a session that does not exist on this device');
  }
  // The columns a new or changed schedule sets: { next_at, schedule_state, runs } and the status To do for a closed item.
  function scheduleStart(scheduleText, status, atMs) {
    const schedule = parseJson(scheduleText);
    if (!schedule) return { next_at: null, schedule_state: null, snoozed_until: null };
    const next = scheduling.nextOccurrence(schedule, atMs, { runs: 0 });
    if (next === null) throw invalid('The schedule ends before its next time');
    return { next_at: iso(next), schedule_state: 'waiting', snoozed_until: null, runs: 0, ...(FINISHED.has(status) ? { status: 'todo' } : {}) };
  }
  // A status change of a scheduled item: done of a recurring item puts it back for its next time (one row); done, failed or cancelled otherwise end
  // what is left to fire; an item opened again picks up its next time. Returns the extra columns, and recurringDone.
  function scheduleStatus(before, status, at, atMs) {
    const schedule = parseJson(before.schedule);
    if (!schedule || status === before.status) return {};
    // A paused schedule stays paused: a recurring item that is done goes back to To do without a next time; an item that ends leaves the pause.
    if (before.paused_at) {
      if (status === 'done' && schedule.kind === 'repeat') {
        return {
          last_done_at: at, next_at: null, schedule_state: 'paused', snoozed_until: null, status: 'todo', recurringDone: true,
          ...(before.attention_reason && PROMPT_NOTE.test(before.attention_reason) ? { attention_reason: null } : {}),
        };
      }
      if (FINISHED.has(status)) return { next_at: null, schedule_state: null, snoozed_until: null, paused_at: null, ...(status === 'done' ? { last_done_at: at } : {}) };
      return {};
    }
    if (status === 'done' && schedule.kind === 'repeat') {
      // Done while it waits (before its time): this time is skipped; done while it is due: the next time after now.
      const from = before.schedule_state === 'waiting' && before.next_at ? Math.max(atMs, Date.parse(before.next_at)) : atMs;
      const next = scheduling.nextOccurrence(schedule, from, { runs: before.runs || 0 });
      if (next === null) return { last_done_at: at, next_at: null, schedule_state: null, snoozed_until: null };
      return {
        last_done_at: at, next_at: iso(next), schedule_state: 'waiting', snoozed_until: null, status: 'todo', recurringDone: true,
        ...(before.attention_reason && PROMPT_NOTE.test(before.attention_reason) ? { attention_reason: null } : {}),
      };
    }
    if (FINISHED.has(status)) return { next_at: null, schedule_state: null, snoozed_until: null, ...(status === 'done' ? { last_done_at: at } : {}) };
    if (FINISHED.has(before.status) && !before.next_at) {
      const next = scheduling.nextOccurrence(schedule, atMs, { runs: before.runs || 0 });
      if (next !== null) return { next_at: iso(next), schedule_state: 'waiting' };
    }
    return {};
  }
  const isScript = text => { const action = parseJson(text); return Boolean(action && action.kind === 'script'); };
  const scriptNeedsPerson = () => new AttentionError('SCRIPT_NEEDS_PERSON', 'Only you can resume a script or change its authorization: use the page or a CLI token made in Settings', 403);
  // An agent in a T-Agent terminal of this engine (its terminal token) may set, change and run a script, with no approval (the owner's decision,
  // 2026-12-30; "Run a script" in docs/design/attention-schedules.md). Not from a script's own terminal (`scheduled`), not from a terminal of another engine
  // that reaches the main engine (`instance`), and not for a script that runs on another engine. `texts`: the then_action values involved.
  function checkAgentScript(tagent, ...texts) {
    if (!tagent) return;
    let self = null;
    try { self = remotePrompts ? remotePrompts.instance() : null; } catch { self = null; }
    const elsewhere = (tagent.instance && tagent.instance !== self) || texts.some(text => { const action = parseJson(text); return Boolean(action && action.kind === 'script' && remoteAction(action)); });
    if (tagent.scheduled || elsewhere) {
      throw new AttentionError('SCRIPT_NEEDS_PERSON', 'An agent can set or run a script only from a terminal of the engine that holds the task and runs the script: use the page or a CLI token made in Settings', 403);
    }
  }
  // The timeline line that says an agent did it (the actor is the terminal, whatever `source` the request names). what: set | changed | removed | run.
  const writeAgentScript = (itemId, at, status, tagent, what) => writeEvent(itemId, at, `terminal ${tagent.task_id}:${tagent.terminal_id}`.slice(0, LIMITS.source), 'script_by_agent', status, status, { what, task_id: tagent.task_id, terminal_id: tagent.terminal_id });
  // The event data of a changed field (the JSON ones parsed).
  const dataOf = (field, value) => (JSON_FIELDS.has(field) ? parseJson(value) : value);

  // Inside a transaction. fields: validated (readFields).
  function insertItem(parts, actor, defaultSource) {
    const { fields: rawFields, context: rawContext, activity: entry, tagent, ask, report } = parts;
    const desk = deskParts({ fields: rawFields, context: rawContext, ask, report }, stamp());
    const context = desk.context;
    const fields = resolveParent(desk.fields);
    if (fields.schedule !== undefined) fields.schedule = resolveSchedule(fields.schedule.raw, null);
    if (typeof fields.then_action === 'string') fields.then_action = ownInstance(fields.then_action);
    if (isScript(fields.then_action)) checkAgentScript(tagent, fields.then_action);
    if (fields.then_action) checkPrompt(fields.then_action);
    if (typeof fields.then_action === 'string') fields.then_action = settleAction(fields.then_action, { scheduleText: fields.schedule, tagent });
    if (!fields.title) throw invalid('title cannot be empty');
    checkParent(null, fields.parent_id);
    if (fields.external_ref && selectByRef.get(fields.external_ref)) {
      const existing = selectByRef.get(fields.external_ref);
      throw new AttentionError('EXTERNAL_REF_EXISTS', 'A task with this external_ref already exists', 409, { id: existing.id });
    }
    const at = stamp();
    const status = fields.status || 'todo';
    const order = fields.sort_order !== undefined ? fields.sort_order : (db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM attention_items').get().next);
    const row = {
      title: fields.title,
      notes: fields.notes ?? null,
      status,
      priority: fields.priority || 'none',
      due_date: fields.due_date ?? null,
      source: fields.source || defaultSource || 'user',
      external_ref: fields.external_ref ?? null,
      attention_reason: fields.attention_reason ?? null,
      link_url: fields.link_url ?? null,
      link_label: fields.link_label ?? null,
      meta: fields.meta ?? null,
      parent_id: fields.parent_id ?? null,
      custom_status: fields.custom_status ?? null,
      result: fields.result ?? null,
      schedule: fields.schedule ?? null,
      then_action: fields.then_action ?? null,
      context: null,
      sort_order: order,
      created_at: at,
      updated_at: at,
      completed_at: FINISHED.has(status) ? at : null,
    };
    if (row.schedule) {
      Object.assign(row, scheduleStart(row.schedule, status, now().getTime()));
      row.completed_at = FINISHED.has(row.status) ? at : null;
    }
    let mergedContext = mergeContext(null, tieToTerminal(context, null, tagentFor(parts, fields.external_ref)));
    if (parts.steward) mergedContext = { ...(mergedContext || {}), [stewardListener(parts, fields.external_ref) ? 'steward' : 'steward_made']: true };
    if (row.status !== 'waiting_user') mergedContext = withoutAsk(mergedContext);
    row.context = mergedContext ? JSON.stringify(mergedContext) : null;
    const columns = Object.keys(row);
    const id = db.prepare(`INSERT INTO attention_items (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map(column => row[column])).lastInsertRowid;
    const item = get(id);
    const data = {};
    for (const field of FIELDS) if (fields[field] !== undefined && fields[field] !== null) data[field] = dataOf(field, fields[field]);
    if (row.next_at) data.next_at = row.next_at;
    if (mergedContext) data.context = Object.keys(mergedContext).sort();
    const event = writeEvent(item.id, at, actorOf(actor), 'created', null, item.status, data);
    if (tagent && isScript(row.then_action)) writeAgentScript(item.id, at, item.status, tagent, 'set');
    const activityEvent = [entry, ...desk.entries].filter(Boolean).map(data => writeEvent(item.id, at, actorOf(actor), 'activity', item.status, item.status, data)).pop() || null;
    return { kind: 'created', item, previous: null, event, activity: activityEvent };
  }

  // Inside a transaction. Returns null when nothing changed. extra: more keys for the event's data (a move's placement and reason).
  function updateRow(before, parts, actor, extra = null) {
    const { fields: rawFields, context: rawContext, activity: entry, tagent, ask, report } = parts;
    const beforeContext = parseJson(before.context);
    const desk = deskParts({ fields: ask || report ? rawFields : keepDesk(rawFields, before, beforeContext, entry), context: rawContext, ask, report }, stamp());
    const context = desk.context;
    const entries = [entry, ...desk.entries].filter(Boolean);
    const writeEntries = (at, status) => entries.map(data => writeEvent(before.id, at, actorOf(actor), 'activity', status, status, data)).pop() || null;
    const fields = resolveParent(desk.fields);
    if (fields.schedule !== undefined) fields.schedule = resolveSchedule(fields.schedule.raw, before.schedule);
    if (typeof fields.then_action === 'string') fields.then_action = ownInstance(keepInstance(fields.then_action, before.then_action));
    const changes = {};
    for (const [field, value] of Object.entries(fields)) {
      if (field === 'title' && value === null) throw invalid('title cannot be empty');
      if (field === 'source' && value === null) continue; // source cannot be emptied
      if (before[field] !== value) changes[field] = value;
    }
    if (changes.parent_id !== undefined) checkParent(before.id, changes.parent_id);
    if (changes.external_ref) {
      const other = selectByRef.get(changes.external_ref);
      if (other && other.id !== before.id) throw new AttentionError('EXTERNAL_REF_EXISTS', 'A task with this external_ref already exists', 409, { id: other.id });
    }
    // A script's action or schedule: a terminal token is checked (checkAgentScript) and leaves its own timeline line.
    const scriptTouched = (isScript(before.then_action) || isScript(changes.then_action)) && (changes.then_action !== undefined || changes.schedule !== undefined);
    if (scriptTouched) checkAgentScript(tagent, before.then_action, changes.then_action);
    if (changes.then_action) checkPrompt(changes.then_action);
    // The conversation id and the frequency acknowledgement of a prompt action (settleAction); a changed rule alone can clear the acknowledgement.
    {
      const scheduleText = fields.schedule !== undefined ? fields.schedule : before.schedule;
      if (typeof fields.then_action === 'string') {
        const settled = settleAction(fields.then_action, { before, scheduleText, tagent });
        if (settled !== fields.then_action) { fields.then_action = settled; if (before.then_action !== settled) changes.then_action = settled; else delete changes.then_action; }
      } else if (fields.schedule !== undefined && fields.then_action === undefined && before.then_action) {
        const settled = settleAction(before.then_action, { before, scheduleText, tagent });
        if (settled !== before.then_action) changes.then_action = settled;
      }
    }
    let afterContext = mergeContext(beforeContext, tieToTerminal(context, beforeContext, tagentFor(parts, before.external_ref)));
    if (stewardListener(parts, before.external_ref) && tagent && afterContext && afterContext.tagent && afterContext.tagent.terminal_id === tagent.terminal_id && String(afterContext.tagent.task_id) === String(tagent.task_id)) afterContext = { ...afterContext, steward: true };
    let changedKeys = contextKeysChanged(beforeContext, afterContext);
    if (changedKeys.length) changes.context = afterContext ? JSON.stringify(afterContext) : null;
    const atMs = now().getTime();
    const at = iso(atMs);
    // Schedules: a new or cleared schedule, or a status change of a scheduled item (scheduleStart, scheduleStatus).
    let recurringDone = false;
    // A change of only the length (duration, all day) is not a new schedule: the times, the runs and the state stay.
    const lengthOnly = changes.schedule !== undefined && scheduling.sameTiming(parseJson(changes.schedule), parseJson(before.schedule));
    if (changes.schedule !== undefined && !lengthOnly) {
      Object.assign(changes, scheduleStart(changes.schedule, changes.status !== undefined ? changes.status : before.status, atMs));
      // A paused schedule stays paused with its new rule (resume works out the time); no schedule at all ends the pause.
      if (before.paused_at) {
        if (changes.schedule === null) changes.paused_at = null;
        else { changes.next_at = null; changes.schedule_state = 'paused'; }
      }
    } else if (changes.status !== undefined) {
      const { recurringDone: done = false, ...more } = scheduleStatus(before, changes.status, at, atMs);
      recurringDone = done;
      Object.assign(changes, more);
    }
    // By any path: a task that does not wait any more has no question.
    if ((changes.status !== undefined ? changes.status : before.status) !== 'waiting_user' && afterContext && afterContext.ask) {
      afterContext = withoutAsk(afterContext);
      changedKeys = contextKeysChanged(beforeContext, afterContext);
      if (changedKeys.length) changes.context = afterContext ? JSON.stringify(afterContext) : null;
      else delete changes.context;
    }
    for (const column of [...SCHEDULE_COLUMNS, 'status', 'attention_reason']) {
      if (changes[column] !== undefined && changes[column] === before[column] && !(column === 'status' && recurringDone)) delete changes[column];
    }
    if (!Object.keys(changes).length) {
      if (!entries.length) return null;
      // Only an activity: the item is unchanged, the timeline gets its row and the change is published.
      const item = rowToItem(before);
      const activityEvent = writeEntries(at, before.status);
      return { kind: 'updated', item, previous: item, event: activityEvent, activity: activityEvent };
    }
    const statusChanged = changes.status !== undefined && changes.status !== before.status;
    if (statusChanged) changes.completed_at = FINISHED.has(changes.status) ? at : null;
    if (recurringDone && changes.status === before.status) delete changes.status;
    changes.updated_at = at;
    const columns = Object.keys(changes);
    db.prepare(`UPDATE attention_items SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ?`).run(...columns.map(column => changes[column]), before.id);
    const item = get(before.id);
    const data = {};
    for (const field of Object.keys(changes)) if (FIELDS.includes(field)) data[field] = dataOf(field, changes[field]);
    for (const column of ['next_at', 'schedule_state', 'snoozed_until']) if (changes[column] !== undefined) data[column] = changes[column];
    if (changedKeys.length) data.context = changedKeys;
    if (extra) Object.assign(data, extra);
    // The done of a recurring item is on the timeline as a status change to done (the run is done), while the item itself is back in To do.
    if (recurringDone) Object.assign(data, { status: 'done', recurring: true });
    const event = writeEvent(before.id, at, actorOf(actor), statusChanged || recurringDone ? 'status' : 'updated', before.status, recurringDone ? 'done' : item.status, data);
    if (tagent && scriptTouched) writeAgentScript(before.id, at, item.status, tagent, !isScript(before.then_action) ? 'set' : changes.then_action !== undefined && !isScript(changes.then_action) ? 'removed' : 'changed');
    const activityEvent = writeEntries(at, item.status);
    return { kind: 'updated', item, previous: rowToItem(before), event, activity: activityEvent };
  }

  // tagent (create, update, upsertByRef): the terminal of a terminal token (routes/attention.js), see tieToTerminal.
  function create(body, { actor, defaultSource, tagent, steward = false } = {}) {
    const parts = { ...readBody(body, tagent), steward };
    const change = db.transaction(() => insertItem(parts, actor, defaultSource))();
    emit(change, parts);
    syncGrants(null, change.item);
    return withWarnings(change.item, parts);
  }

  function update(id, body, { actor, tagent, steward = false } = {}) {
    const parts = { ...readBody(body, tagent), steward };
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      return updateRow(before, parts, actor) || { unchanged: true, item: rowToItem(before) };
    })();
    if (!change.unchanged) { emit(change, parts); syncGrants(change.previous, change.item); settleDelivery(change); }
    return withWarnings(change.item, parts);
  }
  // A prompt that waits for its session ends quietly when its action or schedule was changed or the item finished.
  function settleDelivery(change) {
    if (!change || !change.item || !deliveries.has(Number(change.item.id))) return;
    const was = change.previous || {};
    const now_ = change.item;
    if (JSON.stringify(was.then_action) !== JSON.stringify(now_.then_action) || JSON.stringify(was.schedule) !== JSON.stringify(now_.schedule) || FINISHED.has(now_.status)) abortDelivery(now_.id);
  }

  // The listener path: create the item of this external_ref when it is missing, else update it. Returns { created, item }.
  function upsertByRef(ref, body, { actor, defaultSource, tagent, steward = false } = {}) {
    const externalRef = VALIDATORS.external_ref(ref);
    if (!externalRef) throw invalid('external_ref cannot be empty');
    const parts = { ...readBody(body, tagent), steward };
    delete parts.fields.external_ref; // the address names the item; a different body value cannot move it
    const change = db.transaction(() => {
      const before = selectByRef.get(externalRef);
      if (!before) return insertItem({ ...parts, fields: { ...parts.fields, external_ref: externalRef } }, actor, defaultSource);
      return updateRow(before, parts, actor) || { unchanged: true, item: rowToItem(before) };
    })();
    if (!change.unchanged) { emit(change, parts); syncGrants(change.previous, change.item); settleDelivery(change); }
    return { created: change.kind === 'created', item: withWarnings(change.item, parts) };
  }

  // `children` ('lift' | 'delete'): what happens to the sub-tasks of a task that has some. Without it a task with sub-tasks is refused (409
  // HAS_CHILDREN). 'lift': each direct sub-task goes up to the deleted task's own parent (top level when it has none); 'delete': every
  // sub-task at any depth is deleted too. One transaction; every deleted task goes like a single delete (run records, timeline); subscribers get
  // the lifted tasks as updated, then the deleted ones (sub-tasks before their parent).
  function remove(id, { actor, children: mode } = {}) {
    if (mode !== undefined && mode !== null && mode !== '' && !CHILDREN_MODES.includes(mode)) throw invalid("children must be 'lift' or 'delete'");
    const changes = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      const direct = db.prepare('SELECT id FROM attention_items WHERE parent_id = ? ORDER BY id').all(before.id).map(row => row.id);
      if (direct.length && !mode) throw new AttentionError('HAS_CHILDREN', 'This task has subtasks; delete them or give them another parent first', 409, { children: direct });
      const out = [];
      const doomed = [before];
      if (direct.length && mode === 'lift') {
        for (const childId of direct) {
          const change = updateRow(selectItem.get(childId), { fields: { parent_id: before.parent_id ?? null } }, actor);
          if (change) out.push(change);
        }
      } else if (direct.length) {
        for (let at = 0; at < doomed.length; at += 1) {
          for (const row of db.prepare('SELECT * FROM attention_items WHERE parent_id = ? ORDER BY id').all(doomed[at].id)) doomed.push(row);
        }
      }
      for (const row of doomed.reverse()) {
        // Its run records go with it (also by ON DELETE CASCADE; said here so a connection without foreign keys loses them too).
        runStore.removeItem(row.id);
        db.prepare('DELETE FROM attention_items WHERE id = ?').run(row.id);
        const item = rowToItem(row);
        // The item's events go with it (ON DELETE CASCADE), so the deleted event is only published, not stored.
        const event = { id: null, item_id: row.id, at: stamp(), actor: actorOf(actor), type: 'deleted', from_status: row.status, to_status: null, data: null };
        out.push({ kind: 'deleted', item, previous: item, event });
      }
      return out;
    })();
    for (const change of changes) if (change.kind === 'deleted') abortDelivery(change.item.id);
    for (const change of changes) emit(change);
    for (const change of changes) if (change.kind === 'deleted') syncGrants(change.previous, null, { deleted: true });
    return true;
  }

  // ---- Deleting with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md; kind `attention-task`) ----
  // POST /:id/undoable-delete: the same delete as remove, with the task kept as it was (its row with its place and parent, its timeline, its run
  // records and its old ids) for Undo. Only a task without sub-tasks and without a script: a task with sub-tasks asks a real question (what happens to
  // them), and deleting a script revokes its permissions, which cannot be put back as they were; both answer 409 DELETE_UNDO_UNSUPPORTED with
  // `reason` ('subtasks' | 'script') and nothing is deleted, so the page asks and sends the plain delete. -> { ok, undo }.
  function removeUndoable(id, { actor } = {}) {
    const { undoJson } = require('./undo-deletes');
    if (!undo) throw new AttentionError('DELETE_UNDO_UNSUPPORTED', 'This engine cannot delete with Undo', 409);
    const refuse = reason => new AttentionError('DELETE_UNDO_UNSUPPORTED', 'Ask before this delete', 409, { reason });
    const kept = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      if (db.prepare('SELECT 1 FROM attention_items WHERE parent_id = ? LIMIT 1').get(before.id)) throw refuse('subtasks');
      if (scriptActionOf(rowToItem(before))) throw refuse('script');
      const snapshot = {
        item: before,
        events: db.prepare('SELECT * FROM attention_events WHERE item_id = ? ORDER BY id').all(before.id),
        runs: db.prepare('SELECT * FROM attention_runs WHERE item_id = ? ORDER BY id').all(before.id),
        aliases: tableExists('attention_aliases') ? db.prepare('SELECT * FROM attention_aliases WHERE item_id = ?').all(before.id) : [],
      };
      const mark = undo.keep('attention-task', String(before.id), snapshot, { by: actorOf(actor) });
      remove(before.id, { actor });
      return mark;
    })();
    return { ok: true, undo: undoJson(kept) };
  }
  const tableExists = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  // The task as it was: the same id, fields, place among its siblings, timeline, run records and old ids. A parent that is gone meanwhile makes it a
  // top-level task. Subscribers get it as created (with `previous` the same item, so no notifier takes it for a new status).
  function restoreTask(snapshot, info) {
    const { putRows } = require('./undo-deletes');
    const row = snapshot && snapshot.item;
    if (!row || !Number.isSafeInteger(row.id)) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    const current = selectItem.get(row.id);
    if (current) return { restored: false, item: rowToItem(current) };
    const parentGone = row.parent_id !== null && row.parent_id !== undefined && !selectItem.get(row.parent_id);
    // Its own key (external_ref) taken by a task made meanwhile (a listener that wrote the same session again): that task keeps it.
    const refTaken = row.external_ref && selectByRef.get(row.external_ref);
    putRows(db, 'attention_items', [{ ...row, ...(parentGone ? { parent_id: null } : {}), ...(refTaken ? { external_ref: null } : {}) }]);
    putRows(db, 'attention_events', snapshot.events || [], { conflict: 'ignore' });
    putRows(db, 'attention_runs', snapshot.runs || [], { conflict: 'ignore' });
    if (tableExists('attention_aliases')) putRows(db, 'attention_aliases', snapshot.aliases || [], { conflict: 'ignore' });
    const item = rowToItem(selectItem.get(row.id));
    return { restored: true, item, change: { kind: 'created', item, previous: item, event: { id: null, item_id: item.id, at: stamp(), actor: (info && info.actor) || 'user', type: 'restored', from_status: null, to_status: item.status, data: null } } };
  }
  if (undo) undo.register('attention-task', { restore: restoreTask, after: result => { if (result && result.change) emit(result.change); } });
  // POST /:id/undo-delete -> { restored, item }. 404 DELETE_NOT_UNDOABLE, 410 UNDO_EXPIRED.
  function restoreDeleted(id, { actor } = {}) {
    if (!undo) throw new AttentionError('DELETE_UNDO_UNSUPPORTED', 'This engine cannot delete with Undo', 409);
    let result;
    try { result = undo.restore('attention-task', String(Number(id)), { actor: actorOf(actor) }); } catch (error) {
      if (error.message === 'DELETE_NOT_UNDOABLE') throw new AttentionError('DELETE_NOT_UNDOABLE', 'This delete can no longer be undone', 404);
      if (error.message === 'UNDO_EXPIRED') throw new AttentionError('UNDO_EXPIRED', 'This delete can no longer be undone', 410);
      throw error;
    }
    return { restored: result.restored, item: result.item };
  }

  // ---- Commands to assignees (docs/design/attention-assignees.md, services/attention-commands.js) ----
  const itemMissing = () => new AttentionError('ITEM_NOT_FOUND', 'Task not found', 404);
  const needItem = id => selectItem.get(Number(id)) || (() => { throw itemMissing(); })();
  const contextOf = row => parseJson(row.context) || {};
  const instructionOf = (row, eventId) => {
    const event = rowToEvent(selectEvent.get(Number(eventId)));
    if (!event || event.item_id !== row.id || event.type !== 'activity' || !event.data || event.data.kind !== 'instruction') throw new AttentionError('EVENT_NOT_FOUND', 'The task has no such instruction', 404);
    return event;
  };
  function instructionData({ text: words, tag = null, via = 'text', assignee = null, sent_at: sent = null, by = null } = {}) {
    if (typeof words !== 'string' || !words.trim()) throw invalid('text cannot be empty');
    const command = commandContext({ tag, via, sent_at: sent });
    return { kind: 'instruction', text: words.replace(new RegExp(CONTROL.source, 'g'), '').slice(0, LIMITS.instructionText), tag: command.tag, via, assignee: assignee ? String(assignee).slice(0, 32) : null, sent_at: command.sent_at, ...(by === 'steward' ? { by } : {}) };
  }
  // A line the person said in a task: an instruction, or the answer to its stored ask.
  const saidOf = (row, eventId) => {
    const event = rowToEvent(selectEvent.get(Number(eventId)));
    if (!event || event.item_id !== row.id || event.type !== 'activity' || !event.data || !(['instruction', 'answer'].includes(event.data.kind) || (event.data.kind === 'note' && event.data.to === 'steward'))) throw new AttentionError('EVENT_NOT_FOUND', 'The task has no such instruction', 404);
    return event;
  };
  const changedMeanwhile = () => new AttentionError('STATE_CHANGED', 'The task changed in the meantime', 409);
  // POST /:id/say ("Say and hand out" in docs/design/attention-desk.md): the line on the timeline and the status it sets, in one transaction. `kind` is
  // what the caller read the task as; a task that changed since is refused (409). `undo` is what removeInstruction needs to take it all back.
  function addSaid(id, { kind, text: words, option = null, via = 'text', assignee = null, ask = null } = {}, { actor } = {}) {
    if (!['answer', 'send_back', 'instruction'].includes(kind)) throw invalid('kind must be answer, send_back or instruction');
    const line = instructionData({ text: words, via, assignee });
    const entry = kind === 'answer' ? { kind: 'answer', text: line.text, option: Number.isSafeInteger(option) ? option : null, ask: String(ask), via: line.via, sent_at: null }
      : kind === 'send_back' ? { ...line, send_back: true } : line;
    const change = db.transaction(() => {
      const before = needItem(id);
      const context = contextOf(before);
      if (kind === 'answer' && !(before.status === 'waiting_user' && context.ask && context.ask.id === ask)) throw changedMeanwhile();
      if (kind === 'send_back' && before.status !== 'review') throw changedMeanwhile();
      // A waiting task without a stored ask stays waiting: the line is delivered when its session is free.
      const reopen = kind !== 'instruction' || FINISHED.has(before.status) || before.status === 'todo' || before.status === 'review';
      const kept = {};
      if (reopen) for (const key of ['ask', 'pending']) if (context[key] !== undefined) kept[key] = context[key];
      const result = updateRow(before, {
        fields: reopen ? { status: 'working', attention_reason: null } : {}, context: reopen ? { ask: null, pending: null } : undefined, activity: entry, tagent: null,
      }, actor);
      const columns = reopen ? { status: before.status, completed_at: before.completed_at, next_at: before.next_at, schedule_state: before.schedule_state, attention_reason: before.attention_reason } : null;
      return { ...result, undo: { columns, context: kept, status_event: reopen && result.event && result.event.type !== 'activity' ? result.event.id : null } };
    })();
    emit(change);
    syncGrants(change.previous, change.item);
    settleDelivery(change);
    return { item: change.item, event: change.activity.id, undo: change.undo };
  }
  // A note on a task's timeline. `by: 'steward'` marks the steward's own: how it answers a question about the task ("The commands" in
  // docs/design/attention-steward.md).
  function addNote(id, body, { actor, by = null } = {}) {
    const words = body && typeof body.text === 'string' ? body.text.replace(new RegExp(CONTROL.source, 'g'), '').trim() : '';
    if (!words) throw invalid('text cannot be empty');
    const entry = { kind: 'note', text: words.slice(0, LIMITS.instructionText), ...(by === 'steward' ? { by } : {}) };
    const change = db.transaction(() => updateRow(needItem(id), { fields: {}, context: undefined, activity: entry, tagent: null }, actor))();
    emit(change);
    return { item: change.item, event: change.activity.id };
  }
  // A step of a stored report, ticked or not.
  function setReportCheck(id, body, { actor } = {}) {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const change = db.transaction(() => {
      const before = needItem(id);
      const report = contextOf(before).report;
      if (!report) throw new AttentionError('NO_REPORT', 'This task has no report', 409);
      if (!Number.isSafeInteger(given.index) || given.index < 0 || given.index >= report.needs.length) throw invalid('index is not a step of the report');
      if (typeof given.done !== 'boolean') throw invalid('done must be true or false');
      const needs = report.needs.map((step, index) => (index === given.index ? { ...step, done: given.done } : step));
      return updateRow(before, { fields: {}, context: { report: { ...report, needs } }, activity: null, tagent: null }, actor) || { unchanged: true, item: rowToItem(before) };
    })();
    if (!change.unchanged) emit(change);
    return { item: change.item };
  }
  // POST /:id/handout: a task without a session becomes a command task of `assignee`; its schedule is cleared. `undo` is what undoHandout needs.
  const HANDOUT_COLUMNS = ['status', 'attention_reason', 'completed_at', 'schedule', 'then_action', 'next_at', 'schedule_state', 'snoozed_until', 'paused_at', 'runs'];
  function handout(id, { assignee, tagent, command } = {}, { actor } = {}) {
    const parts = readBody({ status: 'working', attention_reason: null, schedule: null, then_action: null, context: { assignee, tagent, command } });
    const change = db.transaction(() => {
      const before = needItem(id);
      const context = contextOf(before);
      if (context.tagent || context.assignee) throw new AttentionError('HAS_SESSION', 'This task already has a session', 409);
      const result = updateRow(before, parts, actor);
      const columns = Object.fromEntries(HANDOUT_COLUMNS.map(column => [column, before[column]]));
      return { ...result, undo: { columns, status_event: result.event ? result.event.id : null } };
    })();
    emit(change);
    syncGrants(change.previous, change.item);
    settleDelivery(change);
    return { item: change.item, undo: change.undo };
  }
  function undoHandout(id, undoInfo = null) {
    db.transaction(() => {
      const row = needItem(id);
      const { assignee, tagent, command, ...context } = contextOf(row);
      writeFields(row.id, { context: Object.keys(context).length ? JSON.stringify(context) : null });
      const columns = undoInfo && undoInfo.columns;
      // The task goes back only while it is still as the handing out left it.
      if (columns && row.status === 'working') {
        const back = Object.fromEntries(HANDOUT_COLUMNS.filter(column => Object.prototype.hasOwnProperty.call(columns, column)).map(column => [column, columns[column] ?? (column === 'runs' ? 0 : null)]));
        if (STATUSES.includes(back.status)) writeFields(row.id, back);
        if (undoInfo.status_event) db.prepare('DELETE FROM attention_events WHERE id = ? AND item_id = ?').run(Number(undoInfo.status_event), row.id);
      }
    })();
    return { item: touched(id) };
  }
  // An instruction on a task: a timeline event; a finished or To do task goes to Working. `undo` is what removeInstruction needs to take it back.
  function addInstruction(id, data, { actor } = {}) {
    // The person's question to the steward about this task: a line on the timeline only. Nothing is asked of the task's session, so its status stays
    // ("Wake-ups" in docs/design/attention-steward.md). removeInstruction takes it away again.
    if (data && data.to === 'steward') {
      const line = instructionData(data);
      const asked = db.transaction(() => updateRow(needItem(id), { fields: {}, context: undefined, activity: { kind: 'note', text: line.text, to: 'steward', via: line.via }, tagent: null }, actor))();
      emit(asked);
      return { item: asked.item, event: asked.activity.id, undo: null };
    }
    const entry = instructionData(data);
    const change = db.transaction(() => {
      const before = needItem(id);
      const reopen = FINISHED.has(before.status) || before.status === 'todo';
      const result = updateRow(before, { fields: reopen ? { status: 'working' } : {}, context: undefined, activity: entry, tagent: null }, actor);
      const columns = reopen ? { status: before.status, completed_at: before.completed_at, next_at: before.next_at, schedule_state: before.schedule_state } : null;
      return { ...result, undo: { columns, status_event: reopen && result.event ? result.event.id : null } };
    })();
    emit(change);
    syncGrants(change.previous, change.item);
    settleDelivery(change);
    return { item: change.item, event: change.activity.id, undo: change.undo };
  }
  // A change of this module's own that no writer above covers: published as 'updated' with no status change, so no notifier takes it for one.
  function touched(id) {
    db.prepare('UPDATE attention_items SET updated_at = ? WHERE id = ?').run(stamp(), Number(id));
    const item = get(id);
    emit({ kind: 'updated', item, previous: item, event: null });
    return item;
  }
  function setInstructionSent(id, eventId, sent) {
    const row = needItem(id);
    const event = saidOf(row, eventId);
    const data = { ...event.data, sent_at: isoTime('command.sent_at')(sent) };
    db.prepare('UPDATE attention_events SET data = ? WHERE id = ?').run(JSON.stringify(data), event.id);
    return { item: touched(row.id) };
  }
  function removeInstruction(id, eventId, undoInfo = null) {
    db.transaction(() => {
      const row = needItem(id);
      const event = saidOf(row, eventId);
      db.prepare('DELETE FROM attention_events WHERE id = ?').run(event.id);
      const columns = undoInfo && undoInfo.columns;
      // The status is put back only while it is still the one the instruction set.
      if (columns && row.status === 'working' && STATUSES.includes(columns.status)) {
        writeFields(row.id, {
          status: columns.status, completed_at: columns.completed_at ?? null, next_at: columns.next_at ?? null, schedule_state: columns.schedule_state ?? null,
          ...(columns.attention_reason !== undefined ? { attention_reason: columns.attention_reason } : {}),
        });
        // The question of an answer that was taken back is asked again.
        if (undoInfo.context) {
          const context = checkContextSize({ ...undoInfo.context, ...contextOf(selectItem.get(row.id)) });
          const kept = columns.status === 'waiting_user' ? context : withoutAsk(context);
          writeFields(row.id, { context: kept && Object.keys(kept).length ? JSON.stringify(kept) : null });
        }
        if (undoInfo.status_event) db.prepare('DELETE FROM attention_events WHERE id = ? AND item_id = ?').run(Number(undoInfo.status_event), row.id);
      }
    })();
    return { item: touched(id) };
  }
  // Whether a task belongs to the assignee of a command task: its context.assignee, or a session the assignee has (`sessions`: now and at the command).
  function ofAssignee(target, assignee, sessions, instance) {
    const context = contextOf(target);
    if (assignee && context.assignee === assignee) return true;
    const tagent = context.tagent;
    return Boolean(tagent && sessions.some(ref => ref && String(ref.task_id ?? ref.task) === String(tagent.task_id) && String(ref.terminal_id ?? ref.terminal) === String(tagent.terminal_id)
      && (tagent.instance || instance || null) === (ref.instance || instance || null)));
  }
  // A command task becomes an instruction on `into`, and is deleted. Its sub-tasks move under `into`. `session`: the assignee's session now.
  function joinCommand(id, into, { actor, session = null, instance = null } = {}) {
    const source = needItem(id);
    const target = needItem(into);
    const context = contextOf(source);
    const command = context.command;
    if (!command) throw new AttentionError('NOT_A_COMMAND', 'This task was not made by a command', 409);
    if (source.id === target.id) throw invalid('A task cannot be added to itself');
    if (!ofAssignee(target, context.assignee, [session, context.tagent], instance)) throw new AttentionError('OTHER_ASSIGNEE', 'That task belongs to another assignee', 409);
    const added = addInstruction(target.id, { text: command.text || source.notes || source.title, tag: command.tag, via: command.via, assignee: context.assignee, sent_at: command.sent_at }, { actor });
    // A target under the source cannot take the source's sub-tasks: they go up to the source's parent (children: 'lift').
    let under = false;
    for (let row = target, seen = new Set(); row && row.parent_id && !seen.has(row.id); row = selectItem.get(row.parent_id)) { seen.add(row.id); if (row.parent_id === source.id) under = true; }
    if (!under) for (const child of db.prepare('SELECT id FROM attention_items WHERE parent_id = ?').all(source.id)) update(child.id, { parent_id: target.id }, { actor });
    remove(source.id, { actor, children: 'lift' });
    return { item: get(target.id), event: added.event, undo: added.undo };
  }
  // The reverse: an instruction becomes a task of its own and leaves the timeline. `session`: the assignee's session now.
  function splitInstruction(id, eventId, { actor, session = null } = {}) {
    const row = needItem(id);
    const event = instructionOf(row, eventId);
    const { text: words, tag, via, assignee, sent_at: sent } = event.data;
    const tagent = session ? { task_id: String(session.task), terminal_id: session.terminal, instance: session.instance } : contextOf(row).tagent;
    const { title, notes } = require('../lib/assignee-command').commandFields(words);
    const made = create({
      title, ...(notes ? { notes } : {}), status: 'working', source: 'user',
      context: { ...(assignee ? { assignee } : {}), ...(tagent ? { tagent } : {}), command: { tag, via: via || 'text', auto: false, sent_at: sent, text: words } },
    }, { actor, defaultSource: 'user' });
    db.prepare('DELETE FROM attention_events WHERE id = ?').run(event.id);
    touched(row.id);
    return { item: get(made.id) };
  }

  // The body of a move: exactly one of before / after (a task id) or position ('top' | 'bottom'); optional status and reason.
  function readMove(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('The request body must be a JSON object');
    const given = ['before', 'after', 'position'].filter(key => body[key] !== undefined && body[key] !== null && body[key] !== '');
    if (given.length !== 1) throw invalid('Give exactly one of before, after or position');
    const placement = {};
    if (given[0] === 'position') {
      if (body.position !== 'top' && body.position !== 'bottom') throw invalid("position must be 'top' or 'bottom'");
      placement.position = body.position;
    } else {
      const target = idValue(body[given[0]]);
      if (target === null) throw invalid(`${given[0]} must be a task id`);
      placement[given[0]] = target;
    }
    const status = body.status === undefined || body.status === null || body.status === '' ? undefined : VALIDATORS.status(body.status);
    const reason = text('reason', LIMITS.activityText, { singleLine: true })(body.reason);
    return { placement, status, reason };
  }

  // The items of a group in display order.
  function groupRows(group) {
    const statuses = statusesOf(group);
    return db.prepare(`SELECT * FROM attention_items WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY sort_order DESC, id DESC`).all(...statuses);
  }
  // Depth-first: the item, then its descendants inside `rows` (children in display order). A child whose parent is not in `rows` (another
  // group) is not reached: it is a top-level row of its own group.
  function subtree(id, rows) {
    const children = new Map();
    for (const row of rows) {
      if (row.parent_id === null || row.parent_id === undefined) continue;
      if (!children.has(row.parent_id)) children.set(row.parent_id, []);
      children.get(row.parent_id).push(row.id);
    }
    const out = [];
    const seen = new Set();
    const visit = node => {
      if (seen.has(node)) return;
      seen.add(node);
      out.push(node);
      for (const child of children.get(node) || []) visit(child);
    };
    visit(id);
    return out;
  }

  // POST /:id/move. The item and its descendants in the group it ends up in are placed as one block; a status change and the placement are one
  // transaction. The group keeps its own sort_order values, reassigned in the new order (made strictly decreasing first, so ties are
  // renumbered), so only the items between the old and the new place change. The moved item gets an event (its data has sort_order, the status
  // when it changed, move: the placement, and reason) and a new updated_at; the other items whose sort_order changed keep updated_at and get
  // no event row. Every item whose sort_order or status changed is published as an 'updated' change with reorder: true (event null for the
  // others). Returns { item, items: [every item whose sort_order changed] }.
  function move(id, body, { actor } = {}) {
    const request = readMove(body);
    const result = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      const status = request.status || before.status;
      const group = groupOf(status);
      const rows = groupRows(group).filter(row => row.id !== before.id);
      const members = [...rows, { ...before, status }];
      const block = subtree(before.id, members);
      const blockSet = new Set(block);
      const rest = rows.filter(row => !blockSet.has(row.id)).map(row => row.id);
      let at;
      if (request.placement.position) {
        at = request.placement.position === 'top' ? 0 : rest.length;
      } else {
        const targetId = request.placement.before || request.placement.after;
        const target = selectItem.get(targetId);
        if (!target) throw invalid('Unknown target');
        if (target.id === before.id) throw invalid('A task cannot be moved next to itself');
        if (groupOf(target.status) !== group) throw invalid('Target is in another group');
        if (blockSet.has(target.id)) throw invalid('A task cannot be moved next to its own subtask');
        at = rest.indexOf(target.id);
        if (request.placement.after) {
          // After the target and the descendants that follow it.
          const following = new Set(subtree(target.id, rows.filter(row => !blockSet.has(row.id))));
          at += 1;
          while (at < rest.length && following.has(rest[at])) at += 1;
        }
      }
      const order = [...rest.slice(0, at), ...block, ...rest.slice(at)];
      // The group's values, highest first, made strictly decreasing.
      const values = members.map(row => row.sort_order).sort((a, b) => b - a);
      for (let i = 1; i < values.length; i += 1) if (values[i] >= values[i - 1]) values[i] = values[i - 1] - 1;
      const byId = new Map(members.map(row => [row.id, row]));
      const moved = [];
      const ownValue = values[order.indexOf(before.id)];
      const placementData = { move: request.placement, ...(request.reason ? { reason: request.reason } : {}) };
      const fields = { sort_order: ownValue, ...(request.status ? { status: request.status } : {}) };
      const own = updateRow(before, { fields, context: undefined, activity: null }, actor, placementData);
      const others = [];
      order.forEach((itemId, index) => {
        if (itemId === before.id) return;
        const row = byId.get(itemId);
        if (row.sort_order === values[index]) return;
        db.prepare('UPDATE attention_items SET sort_order = ? WHERE id = ?').run(values[index], itemId);
        const item = get(itemId);
        others.push({ kind: 'updated', item, previous: rowToItem(row), event: null, reorder: true });
        moved.push(item);
      });
      if (own && own.previous.sort_order !== own.item.sort_order) moved.unshift(own.item);
      return { own, others, item: get(before.id), moved };
    })();
    if (result.own) emit({ ...result.own, reorder: true });
    for (const change of result.others) emit(change);
    return { item: result.item, items: result.moved };
  }

  // ---- Firing (the timer of services/attention-scheduler.js and POST /:id/run-now) ----
  // The action of a row: { kind: 'prompt' | 'script', ... } or null (remind me).
  const actionOf = row => { const action = parseJson(row.then_action); return action && (action.kind === 'prompt' || action.kind === 'script') ? action : null; };
  function promptState(action) {
    if (remoteAction(action)) { try { return remotePrompts.adapter.check(action) || 'gone'; } catch { return 'gone'; } }
    if (!promptSessions || typeof promptSessions.check !== 'function') return 'gone';
    try { return promptSessions.check(Number(action.task_id), action.terminal_id) || 'gone'; } catch { return 'gone'; }
  }
  const runsOf = row => { const runs = parseJson(row.script_runs); return Array.isArray(runs) ? runs : []; };
  const openRun = row => runsOf(row).find(run => !run.ended_at) || (row && remoteStarting.has(Number(row.id)) ? { starting: true } : null);
  const topOrder = () => db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM attention_items').get().next;
  const zoneOf = row => (parseJson(row.schedule) || {}).tz || zone();
  const writeFields = (id, given) => {
    let fields = given;
    if (given.status && given.status !== 'waiting_user') {
      const row = selectItem.get(Number(id));
      const context = parseJson(given.context !== undefined ? given.context : row && row.context);
      if (context && context.ask) {
        const rest = withoutAsk(context);
        fields = { ...given, context: rest ? JSON.stringify(rest) : null };
      }
    }
    const columns = Object.keys(fields);
    db.prepare(`UPDATE attention_items SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ?`).run(...columns.map(column => fields[column]), id);
  };
  // `instance`: the engine of a script run on another engine, so "Open terminal" opens that engine's session. A run in the background has no terminal, and
  // the item's `context.tagent` is left out when it pointed at the terminal of an earlier run (see scriptStarted).
  const withTerminal = (row, taskId, terminalId, instance = null) => JSON.stringify({ ...(parseJson(row.context) || {}), tagent: { task_id: String(taskId), terminal_id: String(terminalId), ...(instance ? { instance } : {}) } });
  // A run that went well: a recurring item waits for its next time (To do), anything else is done.
  function runDone(before, fields, at) {
    fields.last_done_at = at;
    let status = before.status;
    const schedule = parseJson(before.schedule);
    const nextAt = fields.next_at !== undefined ? fields.next_at : before.next_at;
    if (schedule && schedule.kind === 'repeat' && (nextAt || before.paused_at)) {
      if (FINISHED.has(status) || status === 'waiting_user' || status === 'working') status = 'todo';
      fields.schedule_state = before.paused_at ? 'paused' : 'waiting';
    } else {
      status = 'done';
      fields.schedule_state = null;
      fields.next_at = null;
    }
    if (before.attention_reason && PROMPT_NOTE.test(before.attention_reason)) fields.attention_reason = null;
    if (before.wait_until) fields.wait_until = null;
    return status;
  }

  // Inside a transaction: one firing of `before`. outcome: 'remind', 'sent' (the prompt is typed after the commit), why a prompt was not sent
  // ('busy', 'stopped', 'gone'), 'script' (the script starts after the commit) or 'skipped' (its last script run still runs: only the next time moves
  // on). manual: run now (a recurring item keeps its next time). Returns the change to publish.
  function applyFiring(before, { outcome, manual, actor, atMs, waitUntil = null }) {
    const at = iso(atMs);
    const schedule = parseJson(before.schedule);
    const missed = !manual && schedule && before.next_at ? scheduling.occurrencesBetween(schedule, Date.parse(before.next_at), atMs) : 1;
    const runs = (before.runs || 0) + (outcome === 'skipped' ? 0 : 1);
    let next = null;
    if (schedule && schedule.kind === 'repeat') {
      next = before.paused_at ? null : manual && before.next_at && Date.parse(before.next_at) > atMs ? Date.parse(before.next_at) : scheduling.nextOccurrence(schedule, atMs, { runs });
    }
    const fields = { next_at: next === null ? null : iso(next) };
    if (before.snoozed_until && outcome !== 'skipped') fields.snoozed_until = null; // the rule's own firing (or run now) takes over from a later time
    let status = before.status;
    if (outcome === 'skipped') {
      if (next === null && before.schedule_state === 'waiting') fields.schedule_state = null;
    } else {
      fields.runs = runs;
      fields.last_fired_at = at;
      if (outcome === 'remind') {
        if (FINISHED.has(status)) status = 'todo';
        fields.schedule_state = schedule ? 'due' : null;
      } else if (outcome === 'sent') {
        status = runDone(before, fields, at);
      } else if (outcome === 'waiting') {
        // A prompt that waits for its session to be idle ("Delivering a prompt" in docs/design/attention-prompt-schedules.md): Working until it is sent or fails.
        status = 'working';
        fields.schedule_state = schedule ? 'due' : null;
        fields.wait_until = waitUntil;
        if (before.attention_reason && PROMPT_NOTE.test(before.attention_reason)) fields.attention_reason = null;
      } else if (outcome === 'script') {
        status = 'working';
        fields.schedule_state = schedule ? 'due' : null;
        if (before.attention_reason && PROMPT_NOTE.test(before.attention_reason)) fields.attention_reason = null;
      } else {
        status = 'waiting_user';
        fields.schedule_state = schedule ? 'due' : null;
        fields.attention_reason = PROMPT_NOTES[outcome](scheduling.clockIn(atMs, zoneOf(before)));
      }
    }
    fields.status = status;
    if (status !== before.status) fields.completed_at = FINISHED.has(status) ? at : null;
    // A firing that brings the item to the person puts it at the top of its group.
    if (['remind', 'busy', 'not_ready', 'stopped', 'gone'].includes(outcome) && (groupOf(status) !== groupOf(before.status) || before.schedule_state !== 'due')) fields.sort_order = topOrder();
    fields.updated_at = at;
    writeFields(before.id, fields);
    const item = get(before.id);
    const action = actionOf(before);
    const data = {
      runs, next_at: fields.next_at, action: action ? action.kind : 'remind', ...(outcome === 'remind' ? {} : { outcome: outcome === 'script' ? 'started' : outcome }),
      ...(missed > 1 ? { missed } : {}), ...(manual ? { manual: true } : {}),
    };
    const event = writeEvent(before.id, at, actorOf(actor), 'scheduled', before.status, item.status, data);
    if (outcome === 'sent') writeEvent(before.id, at, actorOf(actor), 'prompt_sent', item.status, item.status, { task_id: action.task_id, terminal_id: action.terminal_id });
    return { kind: 'updated', item, previous: rowToItem(before), event, ...(outcome === 'remind' ? { scheduled_due: true } : {}) };
  }

  // Inside a transaction: a change that ends a firing which did not go as planned (a prompt the session no longer took, a script that could not
  // start): Needs you with the note, due again.
  function failFiring(id, note, { actor, atMs, eventType = 'status', data = {} }) {
    const row = selectItem.get(Number(id));
    if (!row) return null;
    const at = iso(atMs);
    const fields = { status: 'waiting_user', attention_reason: note, updated_at: at, sort_order: topOrder(), ...(row.schedule ? { schedule_state: 'due' } : {}), ...(row.wait_until ? { wait_until: null } : {}) };
    if (row.status !== 'waiting_user') fields.completed_at = null;
    writeFields(row.id, fields);
    const item = get(row.id);
    const event = writeEvent(row.id, at, actorOf(actor), eventType, row.status, item.status, { ...data, status: item.status, attention_reason: note });
    return { kind: 'updated', item, previous: rowToItem(row), event };
  }

  // ---- Run records ("Run records" in docs/design/attention-schedule-runs.md, services/attention-runs.js) ----
  // A record is written in a savepoint of the firing's transaction (or its own): a failure is a warning and never stops, undoes or doubles a firing.
  function record(what, fn) {
    try { return db.transaction(fn)(); } catch (error) { console.warn(`T-Attention: a run record could not be ${what}: ${error.message}`); return null; }
  }
  // "<task title> · <terminal name>" of a prompt's session (sessions.names, when the adapter has it; else the ids).
  function promptTarget(action) {
    let names = null;
    try { names = remoteAction(action) ? remotePrompts.adapter.names(action) : promptSessions && typeof promptSessions.names === 'function' ? promptSessions.names(Number(action.task_id), action.terminal_id) : null; } catch { names = null; }
    const task = (names && names.task) || `task ${action.task_id}`;
    const terminal = (names && names.terminal) || action.terminal_id;
    return `${String(task).slice(0, 80)} \u00b7 ${String(terminal).slice(0, 80)}`;
  }
  // The parts of a summary after its first one (the missed count), kept when a script's record is finished.
  const missedPart = missed => (missed > 1 ? ` \u00b7 ${RUN_SUMMARIES.missed(missed)}` : '');
  // The record of one firing (outcome as in applyFiring), inside its transaction.
  function startRecord(before, action, outcome, { manual, atMs, missed, pausedNow = false, waitUntil = null }) {
    const started = { item_id: before.id, kind: action ? action.kind : 'remind', trigger: manual ? 'manual' : 'schedule', started_at: iso(atMs) };
    let fields;
    if (outcome === 'remind') fields = { outcome: 'ok', summary: RUN_SUMMARIES.remind() };
    else if (outcome === 'sent') fields = { outcome: 'ok', summary: RUN_SUMMARIES.sent(promptTarget(action)) };
    else if (outcome === 'busy' || outcome === 'not_ready') fields = { outcome: 'busy', summary: RUN_SUMMARIES[outcome]() };
    else if (outcome === 'stopped' || outcome === 'gone') fields = { outcome: 'failed', summary: RUN_SUMMARIES[outcome]() };
    else if (outcome === 'skipped') fields = { outcome: 'skipped', summary: pausedNow ? RUN_SUMMARIES.paused() : action && action.kind === 'prompt' ? RUN_SUMMARIES.skippedPrompt() : RUN_SUMMARIES.skipped() };
    else if (outcome === 'waiting') fields = { outcome: 'waiting', summary: RUN_SUMMARIES.waiting(scheduling.clockIn(Date.parse(waitUntil), zoneOf(before))), delivery: { until: waitUntil, task_id: String(action.task_id), terminal_id: action.terminal_id, ...(action.instance ? { instance: action.instance } : {}) } };
    else fields = { outcome: 'running', summary: RUN_SUMMARIES.script() };
    return runStore.insert({ ...started, ...fields, missed, summary: fields.summary + missedPart(missed) });
  }
  // The end of a script's record (finishScript), inside its transaction. reason 'restart': ended by recoverScripts.
  // `key`: the run's terminal id or run id; `background`: it had no terminal (the time limit then says so).
  function finishRecord(itemId, { outcome, exit, duration, key, background = false, signal = null, timeoutMin, log, reason, lostName = null, at, refused = null }) {
    const open = runStore.openScript(itemId, key);
    if (!open) return;
    const current = runStore.get(open.id);
    const rest = String((current && current.summary) || '').split(' \u00b7 ').slice(1).map(part => ` \u00b7 ${part}`).join('');
    let fields;
    if (outcome === 'exit' && Number.isInteger(exit)) fields = { outcome: exit === 0 ? 'ok' : 'failed', exit_code: exit, summary: RUN_SUMMARIES.exit(exit) };
    else if (outcome === 'timeout') fields = { outcome: 'stopped', summary: RUN_SUMMARIES.timeout(timeoutMin || 0) + (background ? ` \u00b7 ${RUN_SUMMARIES.noTerminal()}` : '') };
    else fields = { outcome: 'stopped', summary: reason === 'restart' ? RUN_SUMMARIES.restart() : reason === 'lost' ? RUN_SUMMARIES.lost(lostName || 'the other device') : background && signal ? RUN_SUMMARIES.signal(signal) : RUN_SUMMARIES.ended() };
    // A refused tcli call: the record is failed, and the refusal is a part of its summary (after " \u00b7 ").
    if (refused) fields = { ...fields, outcome: 'failed', summary: `${fields.summary} \u00b7 ${refused}` };
    runStore.update(open.id, {
      ...fields, summary: fields.summary + rest, finished_at: at,
      duration_ms: Number.isFinite(duration) ? duration : Math.max(0, Date.parse(at) - Date.parse(open.started_at)),
      ...(log && typeof log.log === 'string' ? { log } : {}),
    });
  }

  // One firing of an item; null when it is no longer due (another firing or a change came first). The firing is stored first; then the prompt is
  // typed or the script started, and then the change is published: a firing is never sent, run or notified twice.
  const fireItem = (id, options) => { const fired = fireItemRecord(id, options); return fired ? fired.item : null; };
  // The same, -> { item, runId } (runId: its run record, null when it could not be written).
  function fireItemRecord(id, { manual = false, actor = 'schedule', atMs = now().getTime(), expectNextAt } = {}) {
    const first = selectItem.get(Number(id));
    if (!first) return null;
    const action = actionOf(first);
    let outcome = 'remind';
    let waitUntil = null;
    if (action && action.kind === 'prompt') {
      if (deliveries.has(Number(first.id))) outcome = 'skipped'; // the last prompt still waits for its session
      else {
        outcome = promptOutcome(action);
        if (outcome === 'waiting') waitUntil = iso(atMs + deliveryWindowMs(action));
      }
    }
    if (action && action.kind === 'script') outcome = openRun(first) ? 'skipped' : 'script';
    let pausedNow = false;
    try { pausedNow = !manual && typeof paused === 'function' && paused(first) === true; } catch { pausedNow = false; }
    if (pausedNow) outcome = 'skipped'; // only the next time moves on; nothing is sent, run or notified
    let runId = null;
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) return null;
      if (!manual && (!before.next_at || before.next_at > iso(atMs) || before.next_at !== expectNextAt)) return null;
      if (JSON.stringify(actionOf(before)) !== JSON.stringify(action)) return null; // changed in between: the next round decides
      const fired = applyFiring(before, { outcome, manual, actor, atMs, waitUntil });
      runId = record('written', () => startRecord(before, action, outcome, { manual, atMs, missed: fired.event.data.missed || 1, pausedNow, waitUntil }));
      return fired;
    })();
    if (!change) return null;
    const after = [];
    let remember = false;
    if (outcome === 'sent') {
      let typed = false;
      try { typed = (remoteAction(action) ? remotePrompts.adapter.send(action) : promptSessions.send(Number(action.task_id), action.terminal_id, action.text)) === true; } catch { typed = false; }
      if (!typed) {
        after.push(db.transaction(() => failFiring(id, PROMPT_NOTES.stopped(scheduling.clockIn(atMs, zoneOf(first))), { actor, atMs }))());
        if (runId) record('updated', () => runStore.update(runId, { outcome: 'failed', summary: RUN_SUMMARIES.stopped() + missedPart(change.event.data.missed || 1) }));
      } else if (!remoteAction(action)) {
        remember = true; // the conversation id is read again once the change is out (below)
      }
    }
    // A prompt that waits for its session: the delivery starts now, and the item stays Working until it ends.
    const begin = outcome === 'waiting' ? () => beginDelivery(id, action, { runId, atMs, until: waitUntil }) : null;
    if (outcome === 'script') after.push(...startScript(id, action, { actor, atMs, runId }));
    emit(change);
    for (const extra of after) if (extra) emit(extra);
    if (begin) begin();
    if (remember) { const refreshed = refreshAgentSession(id, action); if (refreshed) emit(refreshed); }
    const last = after.filter(Boolean).at(-1);
    return { item: (last || change).item, runId };
  }

  // ---- Delivering a prompt ("Delivering a prompt" in docs/design/attention-prompt-schedules.md, services/prompt-delivery.js) ----
  // A prompt whose session is not idle at its time waits for it (at most `busy_wait_min` minutes, 30 when the action says nothing; 0: do not wait), continues the
  // conversation in a new session when the old session is gone, and starts a stopped one again. The delivery runs on the engine that holds the session
  // (`sessions.deliver` here, `adapter.deliver` for another engine); the item stays Working and the run record `waiting` until it ends. A wait survives a
  // restart: `wait_until` is on the item and the run record keeps what recoverPrompts needs.
  const deliveries = new Map(); // item id -> { handle, runId, quiet }
  const waitMinOf = action => (Number.isInteger(action.busy_wait_min) ? action.busy_wait_min : scheduling.BUSY_WAIT_DEFAULT);
  function deliveryVia(action) {
    if (remoteAction(action)) return remotePrompts.adapter && typeof remotePrompts.adapter.deliver === 'function' ? 'remote' : null;
    return promptSessions && typeof promptSessions.deliver === 'function' ? 'local' : null;
  }
  // What a firing of a prompt does: 'sent' (the session is idle: typed at once), 'waiting' (a delivery starts) or why it was not sent ('busy', 'stopped', 'gone').
  function promptOutcome(action) {
    const state = promptState(action);
    const via = deliveryVia(action);
    if (via === 'remote') return state === 'idle' ? 'waiting' : state;
    if (state === 'idle') return 'sent';
    if (via !== 'local') return state;
    if (state === 'gone' && !action.agent_session) return state; // nothing to continue
    if (state === 'busy' && waitMinOf(action) === 0) return promptSessions.notReady?.(Number(action.task_id), action.terminal_id) ? 'not_ready' : state;
    return 'waiting';
  }
  // How long the first wait is: the busy wait, and for a session that has to be started (not busy) at least the time an agent needs to get ready.
  const deliveryWindowMs = action => Math.max(waitMinOf(action), 3) * 60 * 1000;
  function deliverFor(action) { return remoteAction(action) ? (order, hooks) => remotePrompts.adapter.deliver(action, order, hooks) : (order, hooks) => promptSessions.deliver(order, hooks); }

  // The conversation id of a session read again after a send (a /clear or a fork changes it); no event, nothing to notify.
  function refreshAgentSession(id, action) {
    if (!promptSessions || typeof promptSessions.agentSession !== 'function') return null;
    let found = null;
    try { found = promptSessions.agentSession(Number(action.task_id), action.terminal_id); } catch { found = null; }
    if (!found) return null;
    return db.transaction(() => {
      const row = selectItem.get(Number(id));
      const current = row ? actionOf(row) : null;
      if (!current || current.kind !== 'prompt' || current.terminal_id !== action.terminal_id || (current.agent_session && current.agent_session.id === found.id)) return null;
      writeFields(row.id, { then_action: JSON.stringify({ ...current, agent_session: found }) });
      const item = get(row.id);
      return { kind: 'updated', item, previous: rowToItem(row), event: null, reorder: true };
    })();
  }

  function beginDelivery(id, action, { runId, atMs, until, resume = null }) {
    const entry = { handle: null, runId, quiet: false };
    deliveries.set(Number(id), entry);
    const row = selectItem.get(Number(id));
    const order = {
      task_id: Number(action.task_id), terminal_id: resume && resume.terminal_id ? resume.terminal_id : action.terminal_id, text: action.text, agent_session: action.agent_session || null,
      busy_wait_min: waitMinOf(action), title: row ? String(row.title).slice(0, 40) : null,
      ...(resume ? { wait_until_ms: Date.parse(until) } : {}), // only a wait taken up again after a restart keeps its old deadline; a new one is counted by the delivery
      ...(resume && resume.rebound_from ? { rebound: { from: resume.rebound_from, resumed: resume.resumed === true } } : {}),
      ...(resume && resume.remote_run_id ? { remote_run_id: resume.remote_run_id } : {}),
    };
    const hooks = { onProgress: info => deliveryProgress(id, entry, info), onEnd: result => finishDelivery(id, entry, result, action) };
    try { entry.handle = deliverFor(action)(order, hooks); } catch (error) { finishDelivery(id, entry, { state: 'failed', reason: 'open_failed', message: String((error && error.message) || error) }, action); }
  }

  // The delivery tells where it is: the deadline, a new terminal, the id of the run on another engine. Kept on the item (`wait_until`) and in the run record.
  function deliveryProgress(id, entry, info) {
    const change = db.transaction(() => {
      const row = selectItem.get(Number(id));
      if (!row || deliveries.get(Number(id)) !== entry) return null;
      const saved = (runStore.rawDelivery(entry.runId) || {}).delivery || {};
      const next = { ...saved, ...(info.wait_until ? { until: info.wait_until } : {}), ...(info.terminal_id ? { terminal_id: String(info.terminal_id) } : {}),
        ...(info.rebound_from ? { rebound_from: info.rebound_from, resumed: info.resumed === true } : {}), ...(info.remote_run_id ? { remote_run_id: String(info.remote_run_id) } : {}) };
      const until = next.until || row.wait_until;
      const zone = zoneOf(row);
      record('updated', () => runStore.update(entry.runId, { delivery: next, ...(until && until !== row.wait_until ? { summary: RUN_SUMMARIES.waiting(scheduling.clockIn(Date.parse(until), zone)) + missedPart(((runStore.get(entry.runId) || {}).missed) || 1) } : {}) }));
      if (!until || until === row.wait_until) return null;
      const at = iso(now().getTime());
      writeFields(row.id, { wait_until: until, updated_at: at });
      const item = get(row.id);
      const event = writeEvent(row.id, at, 'schedule', 'updated', row.status, item.status, { wait_until: until });
      return { kind: 'updated', item, previous: rowToItem(row), event };
    })();
    if (change) emit(change);
  }

  // How a delivery that did not send is said: the note of the item, the run record (outcome and summary), and whether it is a failure the person must see.
  function failureOf(result, time, engineName) {
    switch (result.reason) {
      case 'task_gone': return { note: PROMPT_NOTES.taskGone(time), outcome: 'failed', summary: RUN_SUMMARIES.taskGone() };
      case 'task_archived': return { note: PROMPT_NOTES.taskArchived(time), outcome: 'failed', summary: RUN_SUMMARIES.taskArchived() };
      case 'busy_timeout': return { note: PROMPT_NOTES.busyTimeout(result.minutes || 0, time), outcome: 'failed', summary: RUN_SUMMARIES.busyTimeout(result.minutes || 0) };
      case 'busy': return { note: PROMPT_NOTES.busy(time), outcome: 'busy', summary: RUN_SUMMARIES.busy() };
      case 'not_ready': return { note: PROMPT_NOTES.not_ready(time), outcome: 'failed', summary: RUN_SUMMARIES.not_ready() };
      case 'not_running': case 'send_failed': return { note: PROMPT_NOTES.stopped(time), outcome: 'failed', summary: RUN_SUMMARIES.stopped() };
      case 'not_found': return { note: PROMPT_NOTES.gone(time), outcome: 'failed', summary: RUN_SUMMARIES.gone() };
      case 'cancelled': return { note: PROMPT_NOTES.stoppedWaiting(time), outcome: 'stopped', summary: RUN_SUMMARIES.stoppedWaiting() };
      case 'unreachable': return { note: PROMPT_NOTES.unreachable(time), outcome: 'failed', summary: RUN_SUMMARIES.unreachable(engineName || 'the other device') };
      default: return { note: PROMPT_NOTES.notOpened(time), outcome: 'failed', summary: RUN_SUMMARIES.notOpened() + (result.message ? ` · ${String(result.message).slice(0, 120)}` : '') };
    }
  }
  // The end of a delivery (once): sent, failed or stopped. `action` is the action the delivery was started for.
  function finishDelivery(id, entry, result, action) {
    if (deliveries.get(Number(id)) !== entry) return;
    deliveries.delete(Number(id));
    const atMs = now().getTime();
    const at = iso(atMs);
    const changes = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) return [];
      const out = [];
      const current = actionOf(before);
      const recordRow = runStore.get(entry.runId);
      const missedText = missedPart((recordRow && recordRow.missed) || 1);
      const started = recordRow ? Date.parse(recordRow.started_at) : atMs;
      const end = fields => record('ended', () => runStore.update(entry.runId, { ...fields, finished_at: at, duration_ms: Math.max(0, atMs - started), delivery: null }));
      if (entry.quiet || !current || current.kind !== 'prompt') {
        // The schedule was changed or the item finished while it waited: nothing is told, only the record ends.
        end({ outcome: 'stopped', summary: RUN_SUMMARIES.edited() + missedText });
        if (before.wait_until) writeFields(before.id, { wait_until: null });
        return out;
      }
      // The action as it is after the run: a new terminal replaces the old one, and the conversation id is the one the session has now.
      const next = { ...current, ...(result.rebound && result.terminal_id ? { terminal_id: String(result.terminal_id) } : {}), ...(result.agent_session ? { agent_session: result.agent_session } : {}) };
      const nextText = JSON.stringify(next);
      const rebound = Boolean(result.rebound && result.terminal_id && String(result.terminal_id) !== String(current.terminal_id));
      const reboundEvent = () => writeEvent(before.id, at, actorOf('schedule'), 'prompt_rebound', null, null, { from_terminal: current.terminal_id, to_terminal: String(result.terminal_id), resumed: result.resumed === true });
      if (result.state === 'sent') {
        const fields = { updated_at: at };
        const status = runDone(before, fields, at);
        fields.status = status;
        if (status !== before.status) fields.completed_at = FINISHED.has(status) ? at : null;
        if (nextText !== before.then_action) fields.then_action = nextText;
        writeFields(before.id, fields);
        const item = get(before.id);
        const sent = writeEvent(before.id, at, actorOf('schedule'), 'prompt_sent', before.status, item.status, { task_id: next.task_id, terminal_id: next.terminal_id });
        if (rebound) reboundEvent();
        let names = null;
        try { names = promptTarget(next); } catch { names = `task ${next.task_id}`; }
        const parts = [rebound ? (result.resumed ? RUN_SUMMARIES.reboundDeleted() : `${RUN_SUMMARIES.reboundDeleted()} · ${RUN_SUMMARIES.notResumed()}`) : '', result.old_engine ? RUN_SUMMARIES.engineOldPrompt(result.engine_name || 'the other device') : '']
          .filter(Boolean).map(part => ` · ${part}`).join('');
        end({ outcome: 'ok', summary: RUN_SUMMARIES.sent(names) + parts + missedText });
        out.push({ kind: 'updated', item, previous: rowToItem(before), event: sent });
        return out;
      }
      // Not sent. A terminal made on the way stays the session of the schedule, so the next firing does not make another one.
      if (rebound) writeFields(before.id, { then_action: nextText });
      const time = scheduling.clockIn(atMs, zoneOf(before));
      const failure = failureOf(result, time, result.engine_name);
      const failed = failFiring(id, failure.note, { actor: 'schedule', atMs, eventType: 'status', data: { prompt: result.state === 'cancelled' ? 'stopped' : 'failed', ...(result.reason ? { reason: result.reason } : {}) } });
      if (rebound) reboundEvent();
      end({ outcome: failure.outcome, summary: failure.summary + (result.old_engine ? ` · ${RUN_SUMMARIES.engineOldPrompt(result.engine_name || 'the other device')}` : '') + missedText });
      if (failed) out.push(failed);
      return out;
    })();
    for (const change of changes) if (change) emit(change);
  }

  // POST /:id/stop-waiting: the person ends the wait of a prompt: Needs you, "Waiting was stopped at 09:12; the prompt was not sent". -> the item.
  async function stopWaiting(id) {
    const entry = deliveries.get(Number(id));
    if (!entry) throw new AttentionError('NOT_WAITING', 'The prompt is not waiting for its session', 409);
    const handle = entry.handle;
    let result = { state: 'cancelled', reason: 'cancelled' };
    if (handle && handle.done) {
      try { handle.cancel(); } catch { /* ended already */ }
      const settled = await Promise.race([handle.done.then(() => true).catch(() => true), new Promise(resolve => { const timer = setTimeout(() => resolve(false), 5000); timer.unref?.(); })]);
      if (!settled && deliveries.get(Number(id)) === entry) finishDelivery(id, entry, result, null);
    } else finishDelivery(id, entry, result, null);
    return get(Number(id));
  }
  // The item was edited, finished or deleted while its prompt waits: the delivery ends quietly (its record says so).
  function abortDelivery(id) {
    const entry = deliveries.get(Number(id));
    if (!entry) return;
    entry.quiet = true;
    try { if (entry.handle) entry.handle.cancel(); } catch { /* ended already */ }
    finishDelivery(id, entry, { state: 'cancelled', reason: 'cancelled' }, null);
  }

  // At start: the prompts that waited when the server stopped go on waiting for the same time (the run record keeps where they were); on another engine the
  // long poll is taken up again. An action that is gone, or a record without what it needs, ends as stopped. Prompt actions saved before the conversation
  // id was kept get it now (this engine's sessions only).
  function recoverPrompts() {
    const resumed = [];
    for (const open of runStore.openDeliveries()) {
      const row = selectItem.get(Number(open.item_id));
      const action = row ? actionOf(row) : null;
      if (!row || !action || action.kind !== 'prompt' || !open.delivery || !open.delivery.until || deliveries.has(Number(row.id))) {
        record('ended', () => runStore.update(open.id, { outcome: 'stopped', finished_at: stamp(), duration_ms: Math.max(0, now().getTime() - Date.parse(open.started_at)), summary: RUN_SUMMARIES.restart(), delivery: null }));
        if (row && row.wait_until) writeFields(row.id, { wait_until: null });
        continue;
      }
      beginDelivery(row.id, action, { runId: open.id, atMs: now().getTime(), until: open.delivery.until, resume: open.delivery });
      resumed.push(row.id);
    }
    // An item that says it waits but has no record any more.
    for (const row of db.prepare('SELECT id FROM attention_items WHERE wait_until IS NOT NULL').all()) if (!deliveries.has(Number(row.id))) writeFields(row.id, { wait_until: null });
    if (promptSessions && typeof promptSessions.agentSession === 'function') {
      for (const row of db.prepare("SELECT id, then_action FROM attention_items WHERE then_action LIKE '%\"prompt\"%'").all()) {
        const action = actionOf(row);
        if (!action || action.kind !== 'prompt' || action.agent_session || remoteAction(action)) continue;
        try { refreshAgentSession(row.id, action); } catch { /* the next firing does it */ }
      }
    }
    return resumed;
  }

  // A script run: a new terminal of the task (sessions.runScript), recorded on the item (script_runs, context.tagent: "Open terminal" opens it);
  // a new run removes the terminals of the earlier runs (only the newest run keeps one). Returns the changes to publish. A script for a task of
  // another engine (`then_action.instance`) is started there over the service link and its end read back (startRemoteScript): nothing to publish yet.
  function startScript(id, action, { actor, atMs, runId = null }) {
    const row = selectItem.get(Number(id));
    const time = scheduling.clockIn(atMs, zoneOf(row));
    const title = `${row.title.slice(0, 30)} · ${time}`;
    if (remoteAction(action)) { startRemoteScript(id, action, { actor, atMs, runId, title, time }); return []; }
    let started = null;
    let failure = null;
    // The script's own authorization for tcli: made now when the item has none yet (an old schedule, or one saved while this engine was away).
    const issued = [];
    let grantId = null;
    if (grantHook && selfInstance()) {
      try {
        const result = ensureLocal(grantBody(row, action));
        grantId = result.grant.id;
        if (result.change === 'issued' || result.change === 'replaced') issued.push(...grantIssuedChange(id, result.grant, atMs, actor));
      } catch (error) { quiet(error); }
    }
    try {
      const background = promptSessions && typeof promptSessions.runBackground === 'function';
      const launch = background ? promptSessions.runBackground : promptSessions && promptSessions.runScript;
      if (typeof launch !== 'function') throw new Error('Scripts cannot run on this device');
      started = launch(Number(action.task_id), {
        title,
        script: action.script,
        timeoutMs: action.timeout_min * 60 * 1000,
        ...(grantId ? { grantId } : {}),
        onEnd: result => { try { finishScript(id, result, { timeoutMin: action.timeout_min }); } catch (error) { console.warn(`T-Attention: a script run of item ${id} could not be recorded: ${error.message}`); } },
      });
    } catch (error) { failure = error; }
    if (!started || !(started.run_id || started.terminal_id)) return [...issued, scriptNotStarted(id, failure, { actor, atMs, runId, time })];
    const { change, removed } = scriptStarted(id, action, started, { actor, atMs, runId });
    for (const run of removed) { try { promptSessions.removeTerminal(Number(run.task_id || action.task_id), run.terminal_id); } catch { /* gone already */ } }
    return [...issued, change];
  }
  // The event "an authorization was made for the script at its firing" (grant_issued), without the token: -> the changes to publish.
  function grantIssuedChange(id, grant, atMs, actor, when = 'firing') {
    const change = db.transaction(() => {
      const current = selectItem.get(Number(id));
      if (!current) return null;
      const event = writeEvent(current.id, iso(atMs), actorOf(actor), 'grant_issued', current.status, current.status, { grant: grant.id, scopes: grant.scopes, when });
      const item = rowToItem(current);
      return { kind: 'updated', item, previous: item, event };
    })();
    return change ? [change] : [];
  }
  // A run that did not start: its record failed (`summary`), the item Needs you with "Script could not start at HH:mm". -> the change.
  function scriptNotStarted(id, failure, { actor, atMs, runId, time, summary = RUN_SUMMARIES.noStart() }) {
    if (runId) record('updated', () => runStore.update(runId, { outcome: 'failed', finished_at: iso(atMs), duration_ms: 0, summary }));
    const note = SCRIPT_NOTES.start(null, time);
    return db.transaction(() => failFiring(id, note, { actor, atMs, eventType: 'script_failed', data: { error: String((failure && failure.message) || 'not started').slice(0, 200) } }))();
  }
  // A run that started (`started`: { run_id } in the background, or { terminal_id } in a terminal; of `instance`, another engine, or this one): recorded on the item
  // and its record. -> { change, removed (the earlier runs that had a terminal, whose terminals go) }.
  function scriptStarted(id, action, started, { actor, atMs, runId, instance = null }) {
    const removed = [];
    const key = runKey(started);
    const terminalId = started.terminal_id ? String(started.terminal_id) : null;
    if (runId) record('updated', () => { const open = runStore.get(runId); if (open && open.outcome === 'running' && !open.terminal_id && !open.run_id) runStore.update(runId, terminalId ? { terminal_id: terminalId } : { run_id: key }); });
    const change = db.transaction(() => {
      const current = selectItem.get(Number(id));
      if (!current) return null;
      // No run keeps a terminal any more (every run's output is in its run record). The terminals of the earlier runs of an older version go when the first
      // run in the background starts, so a script that runs every few minutes leaves the task's session list as it was; a run that still has a terminal (an
      // older engine) keeps only the newest one. The run entries themselves stay (the last SCRIPT_RUNS_KEPT). Every earlier entry with a terminal is asked
      // for again; one that is gone already is ignored.
      const earlier = runsOf(current);
      for (const run of earlier) if (run.terminal_id) removed.push(run);
      const runs = [...earlier, { ...(terminalId ? { terminal_id: terminalId } : { run_id: key }), task_id: String(action.task_id), at: iso(atMs), ...(instance ? { instance } : {}) }];
      while (runs.length > SCRIPT_RUNS_KEPT) runs.shift();
      let context = current.context;
      let contextChanged = false;
      if (terminalId) { context = withTerminal(current, action.task_id, terminalId, instance); contextChanged = true; }
      else {
        // The item pointed at the terminal of an earlier script run: that terminal goes, so the pointer does too.
        const parsed = parseJson(current.context);
        const gone = parsed && parsed.tagent && removed.some(run => String(run.terminal_id) === String(parsed.tagent.terminal_id));
        if (gone) { const { tagent, ...rest } = parsed; context = Object.keys(rest).length ? JSON.stringify(rest) : null; contextChanged = true; }
      }
      writeFields(current.id, { script_runs: JSON.stringify(runs), context, updated_at: iso(atMs) });
      const item = get(current.id);
      // A run in the background changes the item's context only once (the first run, which clears the pointer to an older terminal): no event for the others.
      const event = contextChanged ? writeEvent(current.id, iso(atMs), actorOf(actor), 'updated', current.status, item.status, { context: ['tagent'], ...(terminalId ? { script_terminal: terminalId } : {}) }) : null;
      return { kind: 'updated', item, previous: rowToItem(current), event };
    })();
    return { change, removed };
  }
  // The script of a task on another engine: that engine starts it (adapter.startScript, with the earlier terminals of the item there to remove), and
  // its end is read back (watchRemote). Runs that never got an answer, or that the other engine refused, end as "did not start" with the reason.
  // Until the answer comes, `remoteStarting` holds the item, so run now and the next firing see the run as open.
  function startRemoteScript(id, action, { actor, atMs, runId, title, time }) {
    const adapter = remotePrompts.adapter;
    const before = selectItem.get(Number(id));
    const earlier = before ? runsOf(before) : [];
    const remove = earlier.filter(run => run.terminal_id && (!run.instance || run.instance === action.instance)).map(run => ({ task_id: Number(run.task_id || action.task_id), terminal_id: run.terminal_id }));
    remoteStarting.add(Number(id));
    let request;
    // The grant of the script goes with the start: that engine makes it when it has none (an old schedule, or one saved while it was away).
    const grant = grantHook && selfInstance() && before ? grantBody(before, action) : null;
    try { request = Promise.resolve(adapter.startScript(action, { title, remove, ...(grant ? { grant } : {}) })); } catch (error) { request = Promise.reject(error); }
    request.then(started => {
      remoteStarting.delete(Number(id));
      if (!started || !(started.run_id || started.terminal_id)) throw Object.assign(new Error('not started'), { code: 'SCRIPT_NOT_STARTED' });
      // An engine with attention:background-script answers { run_id }; an older one runs the script in a terminal and answers { terminal_id }.
      const ran = started.run_id ? { run_id: String(started.run_id) } : { terminal_id: String(started.terminal_id) };
      const { change, removed } = scriptStarted(id, action, ran, { actor, atMs, runId, instance: action.instance });
      if (ran.terminal_id && runId) record('updated', () => { const open = runStore.get(runId); if (open) runStore.update(runId, { summary: `${open.summary} \u00b7 ${RUN_SUMMARIES.engineOld(adapter.engineName(action) || 'the other device')}` }); });
      if (started.grant && (started.grant.change === 'issued' || started.grant.change === 'replaced') && typeof started.grant.id === 'string') {
        for (const extra of grantIssuedChange(id, { id: started.grant.id, scopes: Array.isArray(started.grant.scopes) ? started.grant.scopes : [] }, atMs, actor)) emit(extra);
      }
      // The earlier runs on this engine (an older version ran them here) are removed here; the other engine removed its own.
      for (const run of removed) {
        if (run.instance && run.instance !== remotePrompts.instance()) continue;
        try { if (promptSessions) promptSessions.removeTerminal(Number(run.task_id || action.task_id), run.terminal_id); } catch { /* gone already */ }
      }
      if (change) emit(change);
      watchRemote(id, action, { ...ran, at: iso(atMs) });
    }).catch(failure => {
      remoteStarting.delete(Number(id));
      const name = adapter.engineName(action) || 'the other device';
      const code = failure && failure.code;
      const summary = code === 'OLD_ENGINE' ? RUN_SUMMARIES.noStartOld(name) : code === 'SCRIPT_TASK_NOT_FOUND' || code === 'SCRIPT_TASK_ARCHIVED' ? RUN_SUMMARIES.noStartTask(name)
        : code === 'OFFLINE' ? RUN_SUMMARIES.noStartOffline(name) : RUN_SUMMARIES.noStart();
      try {
        const change = scriptNotStarted(id, failure, { actor, atMs: now().getTime(), runId, time, summary });
        if (change) emit(change);
      } catch (error) { console.warn(`T-Attention: a script run of item ${id} could not be recorded: ${error.message}`); }
    });
  }
  // Reads the end of a script run on another engine (adapter.watchScript: a long poll until it ends, the engine forgets it, or the time limit and a
  // grace period pass) and records it as a local run's end.
  function watchRemote(id, action, run) {
    const deadlineMs = Date.parse(run.at) + (action.timeout_min * 60 + 10 * 60) * 1000;
    Promise.resolve(remotePrompts.adapter.watchScript(action, runKey(run), { deadlineMs })).then(result => {
      const ended = result && typeof result === 'object' ? result : { outcome: 'ended' };
      const lost = ended.state === 'lost';
      finishScript(id, { outcome: lost ? 'ended' : ended.outcome, exit: ended.exit, signal: ended.signal || null, duration_ms: ended.duration_ms, ...(run.terminal_id ? { terminal_id: run.terminal_id } : { run_id: run.run_id }), log: ended.log || null, refusals: Array.isArray(ended.refusals) ? ended.refusals : [] },
        { timeoutMin: action.timeout_min, reason: lost ? 'lost' : null, lostName: lost ? remotePrompts.adapter.engineName(action) : null });
    }).catch(error => console.warn(`T-Attention: the end of a script run of item ${id} could not be read: ${error.message}`));
  }

  // The end of a script run (sessions.runScript's onEnd): exit 0 counts the run as done; another status, the time limit or a terminal that ended
  // first is Needs you with the note, due again, its terminal on the item. Only the open run of that terminal is ended, once.
  // The run's record is ended in the same transaction, with the output log the terminal collected (`log`: { log, truncated, bytes }).
  // `run_id` or `terminal_id` names the run (a run in the background has no terminal); `signal`: the signal that ended a background process.
  function finishScript(id, { outcome, exit = null, signal = null, duration_ms: duration = null, terminal_id: terminalId = null, run_id: runIdOfRun = null, log = null, refusals = [] } = {}, { timeoutMin = null, actor = 'schedule', reason = null, lostName = null } = {}) {
    const key = runIdOfRun || terminalId;
    const atMs = now().getTime();
    const at = iso(atMs);
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) return null;
      const runs = runsOf(before);
      const run = runs.find(entry => runKey(entry) === key);
      if (!run || run.ended_at) return null;
      const background = !run.terminal_id;
      Object.assign(run, { ended_at: at, outcome, exit: Number.isInteger(exit) ? exit : null, duration_ms: Number.isFinite(duration) ? duration : null });
      const limitMin = timeoutMin || (actionOf(before) || {}).timeout_min || 0;
      // A tcli call of the run was refused (its grant was revoked or lacks the scope): the run is failed with that reason, whatever its exit status was, so the
      // item goes to Needs you (R7 of "Schedule grants" in docs/design/attention-schedule-runs.md).
      const first = Array.isArray(refusals) && refusals.length && refusals[0] && typeof refusals[0] === 'object' ? refusals[0] : null;
      const refusedAt = first ? scheduling.clockIn(Number.isFinite(Date.parse(first.at)) ? Date.parse(first.at) : atMs, zoneOf(before)) : null;
      const refusedText = first ? SCRIPT_NOTES.refused(String(first.message || first.code || 'refused').replace(/\s+/g, ' ').trim().slice(0, 200), refusedAt) : null;
      record('ended', () => finishRecord(before.id, { outcome, exit, duration, key, background, signal, timeoutMin: limitMin, log, reason, lostName, at, refused: refusedText }));
      const fields = { script_runs: JSON.stringify(runs), updated_at: at };
      const ok = outcome === 'exit' && exit === 0 && !first;
      let status;
      if (ok) {
        status = runDone(before, fields, at);
      } else {
        const time = scheduling.clockIn(atMs, zoneOf(before));
        status = 'waiting_user';
        fields.attention_reason = first ? refusedText : outcome === 'exit' ? SCRIPT_NOTES.exit(exit, time) : outcome === 'timeout' ? SCRIPT_NOTES.timeout(timeoutMin || (actionOf(before) || {}).timeout_min || 0, time) : SCRIPT_NOTES.ended(null, time);
        if (before.schedule) fields.schedule_state = 'due';
        if (run.terminal_id) fields.context = withTerminal(before, run.task_id || (actionOf(before) || {}).task_id, run.terminal_id, run.instance || null);
        fields.sort_order = topOrder();
      }
      fields.status = status;
      if (status !== before.status) fields.completed_at = FINISHED.has(status) ? at : null;
      writeFields(before.id, fields);
      const item = get(before.id);
      const data = { ...(run.terminal_id ? { terminal_id: run.terminal_id } : { run_id: key }), outcome, exit: run.exit, duration_ms: run.duration_ms, ...(first ? { refused: true } : {}) };
      const event = writeEvent(before.id, at, actorOf(actor), ok ? 'script_done' : 'script_failed', before.status, item.status, data);
      return { kind: 'updated', item, previous: rowToItem(before), event };
    })();
    if (change) emit(change);
    return change ? change.item : null;
  }

  // At start: a script run that was open when the server stopped (its shell ended with it) is ended as stopped; so is every run record still open
  // (one whose script never got a terminal), and the records beyond the kept ones go.
  // A run on another engine (`instance`) went on there: its end is read again (watchRemote), and its record stays open.
  function recoverScripts() {
    const ended = [];
    const watched = [];
    for (const row of db.prepare("SELECT id, script_runs, then_action FROM attention_items WHERE script_runs IS NOT NULL AND (script_runs LIKE '%terminal_id%' OR script_runs LIKE '%run_id%')").all()) {
      const run = openRun(row);
      if (!run) continue;
      const action = actionOf(row);
      if (run.instance && action && action.kind === 'script' && remoteAction({ ...action, instance: run.instance })) {
        watched.push(runKey(run));
        watchRemote(row.id, { ...action, instance: run.instance }, run);
        continue;
      }
      const item = finishScript(row.id, { outcome: 'ended', ...(run.terminal_id ? { terminal_id: run.terminal_id } : { run_id: run.run_id }) }, { reason: 'restart' });
      if (item) ended.push(item);
    }
    record('ended', () => runStore.endOpen(stamp(), RUN_SUMMARIES.restart(), { keepTerminals: watched }));
    record('pruned', () => runStore.pruneAll());
    return ended;
  }

  // Every item whose time has come (next_at <= now), the oldest first. Times missed while the engine was off fire once (the event says how many).
  // Then every snoozed reminder whose later time has come (fireSnoozed).
  function fireDue(atMs = now().getTime()) {
    const due = db.prepare('SELECT id, next_at FROM attention_items WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, id LIMIT 500').all(iso(atMs));
    const fired = [];
    for (const row of due) {
      try {
        const item = fireItem(row.id, { atMs, expectNextAt: row.next_at });
        if (item) fired.push(item);
      } catch (error) { console.warn(`T-Attention: item ${row.id} could not fire: ${error.message}`); }
    }
    const later = db.prepare('SELECT id, snoozed_until FROM attention_items WHERE snoozed_until IS NOT NULL AND snoozed_until <= ? ORDER BY snoozed_until, id LIMIT 500').all(iso(atMs));
    for (const row of later) {
      try {
        const item = fireSnoozed(row.id, { atMs, expectUntil: row.snoozed_until });
        if (item) fired.push(item);
      } catch (error) { console.warn(`T-Attention: item ${row.id} could not fire its later time: ${error.message}`); }
    }
    return fired;
  }
  // The earliest next_at or snoozed_until (ISO) or null: when the timer must look again.
  const nextDueAt = () => {
    const a = db.prepare('SELECT MIN(next_at) AS at FROM attention_items WHERE next_at IS NOT NULL').get().at || null;
    const b = db.prepare('SELECT MIN(snoozed_until) AS at FROM attention_items WHERE snoozed_until IS NOT NULL').get().at || null;
    return a && b ? (a < b ? a : b) : a || b;
  };

  // ---- Pause and resume ("Pause" in docs/design/attention-prompt-schedules.md) ----
  // A paused schedule fires nothing: `paused_at` is set, `next_at` is NULL and `schedule_state` is 'paused' (an item that is due keeps 'due': it was fired and waits for the
  // person). Resume works out the next time from now (missed times are not fired) and puts the state back. Any token may pause; resume of a script is the person's.
  function pause(id, { actor, reason = null } = {}) {
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      if (!before.schedule) throw invalid('This task has no schedule to pause');
      if (before.paused_at) return null;
      if (FINISHED.has(before.status) && !before.next_at) throw invalid('This task has nothing left to fire');
      const at = stamp();
      const note = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : null;
      writeFields(before.id, { paused_at: at, next_at: null, snoozed_until: null, schedule_state: before.schedule_state === 'due' ? 'due' : 'paused', updated_at: at });
      const item = get(before.id);
      const event = writeEvent(before.id, at, actorOf(actor), 'schedule_paused', before.status, item.status, { ...(note ? { reason: note } : {}), ...(before.next_at ? { next_at: before.next_at } : {}) });
      return { kind: 'updated', item, previous: rowToItem(before), event };
    })();
    if (!change) return get(Number(id));
    emit(change);
    return change.item;
  }
  function resume(id, { actor, tagent = null } = {}) {
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      if (!before.paused_at) return null;
      if (tagent && isScript(before.then_action)) throw scriptNeedsPerson();
      const atMs = now().getTime();
      const at = iso(atMs);
      const schedule = parseJson(before.schedule);
      let next = null;
      if (schedule && !FINISHED.has(before.status)) next = scheduling.nextOccurrence(schedule, atMs, { runs: before.runs || 0 });
      writeFields(before.id, { paused_at: null, next_at: next === null ? null : iso(next), schedule_state: before.schedule_state === 'due' ? 'due' : next === null ? null : 'waiting', updated_at: at });
      const item = get(before.id);
      const event = writeEvent(before.id, at, actorOf(actor), 'schedule_resumed', before.status, item.status, { next_at: item.next_at });
      return { kind: 'updated', item, previous: rowToItem(before), event };
    })();
    if (!change) return get(Number(id));
    emit(change);
    return change.item;
  }

  // ---- The prompt schedules bound to sessions ("Deleting a session" in docs/design/attention-prompt-schedules.md) ----
  // Prompt schedules (not done, not cancelled) whose session or task is one of `sessions` (`<instance>|<task>|<terminal>`) or `tasks` (`<instance>|<task>`).
  // An action that names no engine is this engine's own.
  function boundRows({ sessions: sessionKeys = [], tasks: taskKeys = [] } = {}) {
    const self = selectSelf();
    const wantSessions = new Set(sessionKeys.map(String));
    const wantTasks = new Set(taskKeys.map(String));
    const rows = db.prepare("SELECT id, title, status, next_at, schedule, then_action, paused_at FROM attention_items WHERE schedule IS NOT NULL AND then_action LIKE '%\"prompt\"%' AND status NOT IN ('done', 'cancelled')").all();
    return rows.filter(row => {
      const action = actionOf(row);
      if (!action || action.kind !== 'prompt') return false;
      const instance = action.instance || self || '';
      return wantSessions.has(`${instance}|${action.task_id}|${action.terminal_id}`) || wantTasks.has(`${instance}|${action.task_id}`);
    });
  }
  const selectSelf = () => selfInstance() || '';
  const BOUND_MAX = 200;
  function bound(query = {}) {
    const list = value => (Array.isArray(value) ? value : typeof value === 'string' && value ? value.split(',') : []).map(entry => String(entry).trim()).filter(Boolean).slice(0, BOUND_MAX);
    const rows = boundRows({ sessions: list(query.sessions), tasks: list(query.tasks) });
    return { items: rows.map(row => ({ id: row.id, title: row.title, next_at: row.next_at || null, schedule_text: scheduling.describe(parseJson(row.schedule)), paused: Boolean(row.paused_at) })) };
  }
  // A terminal row was really deleted (after the delete-later time, or by tcli or another engine): the bound prompt schedules say so on their timeline. Nothing is
  // rebound now: the next firing does that. `instance`: the engine the session was on (this one when missing).
  function sessionDeleted({ instance = null, task_id: taskId, terminal_id: terminalId } = {}) {
    const key = `${instance || selectSelf()}|${Number(taskId)}|${String(terminalId)}`;
    const changes = db.transaction(() => boundRows({ sessions: [key] }).map(row => {
      const at = stamp();
      const event = writeEvent(row.id, at, 'schedule', 'bound_session_deleted', row.status, row.status, { terminal: String(terminalId) });
      const item = rowToItem(selectItem.get(row.id));
      return { kind: 'updated', item, previous: item, event };
    }))();
    for (const change of changes) emit(change);
    return { count: changes.length };
  }

  // ---- The frequency warning ("The frequency warning" in docs/design/attention-prompt-schedules.md) ----
  // Returned with the item on create and update (never stored): [{ code: 'PROMPT_FREQUENT', runs_per_day, message }] for a prompt that runs more than 24 times a day.
  function warningsOf(item) {
    const warning = item && item.schedule && item.then_action ? scheduling.frequencyWarning(item.then_action, item.schedule) : null;
    return warning ? [warning] : [];
  }
  const withWarnings = (item, parts) => {
    if (!parts || !parts.fields || (parts.fields.schedule === undefined && parts.fields.then_action === undefined)) return item;
    const warnings = warningsOf(item);
    return warnings.length ? { ...item, warnings } : item;
  };
  const ackNeedsPerson = () => new AttentionError('FREQUENCY_ACK_NEEDS_PERSON', 'Only you can acknowledge the frequency warning: use the page or a CLI token made in Settings', 403);
  // A prompt action as it is saved: the conversation id of its session (this engine's sessions only), and the acknowledgement of the frequency warning (only the person
  // sets it; the time is this engine's; it goes when the rule changes to another frequency).
  function settleAction(text, { before = null, scheduleText = null, tagent = null } = {}) {
    const action = parseJson(text);
    if (!action || action.kind !== 'prompt') return text;
    const saved = before ? parseJson(before.then_action) : null;
    const savedPrompt = saved && saved.kind === 'prompt' ? saved : null;
    const out = { ...action };
    const sameTarget = Boolean(savedPrompt) && String(savedPrompt.task_id) === String(out.task_id) && savedPrompt.terminal_id === out.terminal_id;
    if (!remoteAction(out) && promptSessions && typeof promptSessions.agentSession === 'function' && (!out.agent_session || !sameTarget)) {
      let found = null;
      try { found = promptSessions.agentSession(Number(out.task_id), out.terminal_id); } catch { found = null; }
      if (found) out.agent_session = found; else if (!sameTarget) delete out.agent_session;
    }
    const given = out.frequency_ack_at;
    const savedAck = savedPrompt ? savedPrompt.frequency_ack_at : undefined;
    if (given && given !== savedAck) {
      if (tagent) throw ackNeedsPerson();
      out.frequency_ack_at = stamp();
    } else if (given && before && scheduling.runsPerDay(parseJson(before.schedule)) !== scheduling.runsPerDay(parseJson(scheduleText))) {
      delete out.frequency_ack_at;
    }
    return JSON.stringify(out) === text ? text : JSON.stringify(out);
  }

  // ---- Later (snooze) and Undo ("Later and Undo" in docs/design/attention-schedules.md) ----
  // The reminder of a snoozed item: one firing at its later time that changes neither the rule nor the count of runs. Never twice: it is stored in one
  // transaction that checks the item is still snoozed until the same time, before it is published. Returns the item, or null when it is no longer due.
  function fireSnoozed(id, { atMs = now().getTime(), expectUntil } = {}) {
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before || !before.snoozed_until || before.snoozed_until !== expectUntil || before.snoozed_until > iso(atMs)) return null;
      const at = iso(atMs);
      let pausedNow = false;
      try { pausedNow = typeof paused === 'function' && paused(before) === true; } catch { pausedNow = false; }
      if (pausedNow) { // the later time passes without a reminder; the item waits for its rule again
        writeFields(before.id, { snoozed_until: null, schedule_state: before.next_at ? 'waiting' : null, updated_at: at });
        return { kind: 'updated', item: get(before.id), previous: rowToItem(before) };
      }
      const status = FINISHED.has(before.status) ? 'todo' : before.status;
      const fields = { snoozed_until: null, schedule_state: 'due', last_fired_at: at, status, updated_at: at, sort_order: topOrder() };
      if (status !== before.status) fields.completed_at = null;
      writeFields(before.id, fields);
      const item = get(before.id);
      const event = writeEvent(before.id, at, 'schedule', 'scheduled', before.status, item.status, { runs: before.runs || 0, next_at: before.next_at, action: 'remind', snoozed: true });
      record('written', () => runStore.insert({ item_id: before.id, kind: 'remind', trigger: 'schedule', started_at: at, outcome: 'ok', summary: RUN_SUMMARIES.remind(), missed: 1 }));
      return { kind: 'updated', item, previous: rowToItem(before), event, scheduled_due: true };
    })();
    if (!change) return null;
    emit(change);
    return change.item;
  }

  // POST /:id/snooze { until }: a due reminder is reminded again at `until` (an ISO time in the future, at most 366 days ahead); until then it waits
  // (schedule_state 'waiting') and does not count as due. A one-off reminder moves its time; a recurring one is reminded again then and keeps its rule
  // (its own next time still fires). { until: null, from? } takes the snooze back (Undo): the reminder is due again at once, without a new reminder;
  // `from` (the snoozed_until Undo was made for) makes a second Undo, or one after the later time fired, change nothing. Only a reminder (no prompt or
  // script) can be snoozed. -> the item.
  function snooze(id, body, { actor } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('The request body must be a JSON object');
    if (body.until !== null && (typeof body.until !== 'string' || Number.isNaN(Date.parse(body.until)))) throw invalid('until must be an ISO 8601 time, or null');
    const atMs = now().getTime();
    const at = iso(atMs);
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      if (body.until === null) {
        if (!before.snoozed_until || (typeof body.from === 'string' && body.from !== before.snoozed_until)) return null;
        writeFields(before.id, { snoozed_until: null, schedule_state: 'due', updated_at: at });
        const item = get(before.id);
        return { kind: 'updated', item, previous: rowToItem(before), event: writeEvent(before.id, at, actorOf(actor), 'updated', before.status, item.status, { snoozed_until: null, schedule_state: 'due' }) };
      }
      if (!before.schedule) throw invalid('This task has no schedule');
      if (actionOf(before)) throw invalid('Only a reminder can be moved to later');
      if (FINISHED.has(before.status)) throw invalid('A finished task cannot be moved to later');
      if (before.schedule_state !== 'due' && !before.snoozed_until) throw invalid('This reminder is not due');
      const until = Date.parse(body.until);
      if (until <= atMs) throw invalid('The time must be in the future');
      if (until > atMs + 366 * 86400000) throw invalid('The time cannot be more than a year ahead');
      const fields = { snoozed_until: iso(until), schedule_state: 'waiting', updated_at: at };
      writeFields(before.id, fields);
      const item = get(before.id);
      return { kind: 'updated', item, previous: rowToItem(before), event: writeEvent(before.id, at, actorOf(actor), 'updated', before.status, item.status, { snoozed_until: fields.snoozed_until, schedule_state: 'waiting' }) };
    })();
    if (!change) return get(id);
    emit(change);
    return change.item;
  }

  // POST /:id/restore: puts a scheduled task back as the page had it before a done (Undo of "Marked done" and of "Skipped <time>"). The body names
  // what the task is now (`from_status`, `from_next_at`, `from_schedule_state`; anything else is 409 STATE_CHANGED, so a second Undo changes nothing and
  // a time is never skipped or fired twice) and what it was: `status`, `next_at` (a time of its schedule: checked), `schedule_state`, `last_done_at`,
  // `snoozed_until`, and optionally `attention_reason` and `sort_order`. A restored time that has passed fires once, as any time that has come.
  const RESTORE_STATES = new Set(['waiting', 'due']);
  function restore(id, body, { actor } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('The request body must be a JSON object');
    const status = oneOf('status', STATUSES)(body.status);
    const iso1 = (name, value) => { if (value !== null && (typeof value !== 'string' || Number.isNaN(Date.parse(value)))) throw invalid(`${name} must be an ISO 8601 time or null`); return value === null ? null : iso(Date.parse(value)); };
    const nextAt = iso1('next_at', body.next_at === undefined ? null : body.next_at);
    const lastDone = iso1('last_done_at', body.last_done_at === undefined ? null : body.last_done_at);
    const snoozed = iso1('snoozed_until', body.snoozed_until === undefined ? null : body.snoozed_until);
    const state = body.schedule_state === undefined || body.schedule_state === null ? null : body.schedule_state;
    if (state !== null && !RESTORE_STATES.has(state)) throw invalid('schedule_state must be waiting, due or null');
    const reason = body.attention_reason === undefined ? undefined : VALIDATORS.attention_reason(body.attention_reason);
    const order = body.sort_order === undefined ? undefined : VALIDATORS.sort_order(body.sort_order);
    const atMs = now().getTime();
    const at = iso(atMs);
    const change = db.transaction(() => {
      const before = selectItem.get(Number(id));
      if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
      const schedule = parseJson(before.schedule);
      if (!schedule) throw invalid('This task has no schedule');
      const same = (a, b) => (a === undefined || a === null ? null : a) === (b === undefined || b === null ? null : b);
      if (!same(body.from_status, before.status) || !same(body.from_next_at, before.next_at) || !same(body.from_schedule_state, before.schedule_state)) {
        throw new AttentionError('STATE_CHANGED', 'The task changed in the meantime', 409);
      }
      if (nextAt !== null && scheduling.nextOccurrence(schedule, Date.parse(nextAt) - 1, { runs: before.runs || 0 }) !== Date.parse(nextAt)) throw invalid('next_at is not a time of the schedule');
      if (snoozed !== null && actionOf(before)) throw invalid('Only a reminder can be moved to later');
      const fields = { status, next_at: nextAt, schedule_state: FINISHED.has(status) ? null : state, last_done_at: lastDone, snoozed_until: FINISHED.has(status) ? null : snoozed, updated_at: at };
      if (reason !== undefined) fields.attention_reason = reason;
      if (order !== undefined) fields.sort_order = order;
      if (status !== before.status) fields.completed_at = FINISHED.has(status) ? at : null;
      writeFields(before.id, fields);
      const item = get(before.id);
      const data = { restored: true, status: item.status, next_at: item.next_at, schedule_state: item.schedule_state, ...(item.snoozed_until ? { snoozed_until: item.snoozed_until } : {}) };
      const event = writeEvent(before.id, at, actorOf(actor), item.status !== before.status ? 'status' : 'updated', before.status, item.status, data);
      return { kind: 'updated', item, previous: rowToItem(before), event };
    })();
    emit(change);
    return change.item;
  }

  // POST /:id/run-now: a prompt is sent now when its session is idle (else 409 and nothing changes); a script runs again ("Run again"; the person or an
  // agent of this engine, and not while it still runs); a reminder fires now.
  const runNow = (id, options) => runNowRecord(id, options).item;
  // The same, -> { item, run } (run: its record, null when it could not be written).
  function runNowRecord(id, { actor, tagent = null } = {}) {
    const before = selectItem.get(Number(id));
    if (!before) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    const action = actionOf(before);
    if (!action && !before.schedule) throw invalid('This task has no schedule or prompt');
    if (action && action.kind === 'prompt') {
      if (deliveries.has(Number(before.id))) throw new AttentionError('PROMPT_WAITING', 'The prompt is waiting for its session; stop waiting first', 409);
      const state = promptState(action);
      if (state === 'busy') throw new AttentionError('SESSION_BUSY', 'The session is busy; the prompt was not sent', 409);
      if (state === 'stopped') throw new AttentionError('SESSION_NOT_RUNNING', 'The session is not running; the prompt was not sent', 409);
      if (state !== 'idle') throw new AttentionError('SESSION_NOT_FOUND', 'The session was not found; the prompt was not sent', 409);
    }
    if (action && action.kind === 'script') {
      checkAgentScript(tagent, before.then_action);
      if (openRun(before)) throw new AttentionError('SCRIPT_RUNNING', 'The script is still running', 409);
    }
    const fired = fireItemRecord(before.id, { manual: true, actor: actorOf(actor) });
    if (!fired || !fired.item) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    if (tagent && action && action.kind === 'script') grantEvent(before.id, 'script_by_agent', { what: 'run', task_id: tagent.task_id, terminal_id: tagent.terminal_id }, `terminal ${tagent.task_id}:${tagent.terminal_id}`);
    let run = null;
    try { run = fired.runId ? runStore.get(fired.runId) : null; } catch { run = null; }
    return { item: fired.item, run };
  }

  // ---- The page's view of a script's grant (GET /:id/grant, POST /:id/grant/revoke and /reissue; "Schedule grants" in docs/design/attention-schedule-runs.md) ----
  // -> { item_id, action: 'remind' | 'prompt' | 'script', state, engine?, scopes?, grant? }. state: 'none' (no script, or no grant yet), 'active', 'revoked',
  // 'offline' (the engine that runs the script cannot be reached), 'unsupported' (that engine runs an older version, or no grants here). A prompt uses the
  // permissions of its session (`uses_session`). The token is never in it.
  const grantFailure = (error, action) => {
    const name = remotePrompts && remotePrompts.adapter.engineName(action) || 'The other device';
    if (error && error.code === 'OLD_ENGINE') return new AttentionError('GRANT_ENGINE_OLD', `${name} needs an update to give this script its own permissions`, 409);
    if (error && error.code === 'OFFLINE') return new AttentionError('GRANT_ENGINE_OFFLINE', `${name} cannot be reached`, 409);
    return error instanceof AttentionError ? error : new AttentionError('GRANT_FAILED', 'The authorization could not be changed', 502);
  };
  async function grantInfo(id) {
    const row = selectItem.get(Number(id));
    if (!row) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    const action = actionOf(row);
    const base = { item_id: row.id, action: action ? action.kind : 'remind' };
    if (!action || action.kind !== 'script') return { ...base, state: 'none', ...(action ? { uses_session: true } : {}) };
    const scopes = Array.isArray(action.grant_scopes) ? action.grant_scopes : require('./schedule-grants').SCOPES.slice();
    const remote = remoteAction(action);
    const engine = remote ? { instance: action.instance, name: remotePrompts.adapter.engineName(action) || null, local: false } : { instance: selfInstance(), name: null, local: true };
    if (!grantHook || !selfInstance()) return { ...base, state: 'unsupported', engine, scopes };
    try {
      const grant = remote ? ((await remotePrompts.adapter.readGrant(action, { owner_instance: selfInstance(), item_id: row.id })) || {}).grant || null : grantHook.service.forItem(selfInstance(), row.id);
      return { ...base, engine, scopes, grant, state: !grant ? 'none' : grant.revoked_at ? 'revoked' : 'active' };
    } catch (error) {
      return { ...base, engine, scopes, grant: null, state: error && error.code === 'OLD_ENGINE' ? 'unsupported' : 'offline' };
    }
  }
  // A timeline entry for a grant change or an agent's run of a script (no token in it).
  function grantEvent(id, type, data, actor = 'user') {
    const change = db.transaction(() => {
      const current = selectItem.get(Number(id));
      if (!current) return null;
      const event = writeEvent(current.id, stamp(), actor, type, current.status, current.status, data);
      const item = rowToItem(current);
      return { kind: 'updated', item, previous: item, event };
    })();
    if (change) emit(change);
  }
  function scriptRow(id, tagent) {
    if (tagent) throw scriptNeedsPerson();
    const row = selectItem.get(Number(id));
    if (!row) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    const action = actionOf(row);
    if (!action || action.kind !== 'script') throw new AttentionError('NOT_A_SCRIPT', 'Only a script has its own permissions', 409);
    if (!grantHook || !selfInstance()) throw new AttentionError('GRANT_UNSUPPORTED', 'Permissions of scripts are not available here', 409);
    return { row, action };
  }
  async function revokeGrant(id, { tagent = null } = {}) {
    const { row, action } = scriptRow(id, tagent);
    const reason = grantHook.service.REVOKED_BY_PERSON;
    try {
      if (remoteAction(action)) await remotePrompts.adapter.revokeGrant(action, { owner_instance: selfInstance(), item_id: row.id, reason });
      else grantHook.service.revokeItem(selfInstance(), row.id, reason);
    } catch (error) { throw grantFailure(error, action); }
    grantEvent(row.id, 'grant_revoked', { reason });
    return grantInfo(id);
  }
  async function reissueGrant(id, { tagent = null } = {}) {
    const { row, action } = scriptRow(id, tagent);
    const body = grantBody(row, action);
    let result;
    try {
      result = remoteAction(action) ? await remotePrompts.adapter.syncGrant(action, body, { force: true }) : ensureLocal(body, { force: true });
    } catch (error) { throw grantFailure(error, action); }
    const grant = result && result.grant;
    grantEvent(row.id, 'grant_issued', { grant: grant ? grant.id : null, scopes: grant ? grant.scopes : [], when: 'person' });
    return grantInfo(id);
  }

  // GET /:id/runs and /:id/runs/:runId/log: the records of an item of this engine (404 for an item that is not here).
  function runs(id, query = {}) {
    const row = selectItem.get(Number(id));
    if (!row) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    return runStore.list(row.id, query);
  }
  function runLog(id, runId) {
    const row = selectItem.get(Number(id));
    if (!row) throw new AttentionError('NOT_FOUND', 'Task not found', 404);
    return runStore.log(row.id, runId, { live: key => (promptSessions && typeof promptSessions.liveLog === 'function' ? promptSessions.liveLog(key) : null) });
  }

  // Tokens

  function listTokens() {
    return db.prepare('SELECT * FROM attention_tokens ORDER BY id DESC').all().map(tokenView);
  }

  // market: true gives the token the 'market' scope ("Can manage plugins").
  function createToken({ name, market = false } = {}) {
    const clean = text('name', LIMITS.tokenName, { required: true, singleLine: true })(name);
    if (market !== undefined && market !== null && typeof market !== 'boolean') throw invalid('market must be true or false');
    const token = `tatt_${crypto.randomBytes(32).toString('base64url')}`;
    const scopes = market === true ? 'market' : null;
    const id = db.prepare('INSERT INTO attention_tokens (name, token_hash, created_at, scopes) VALUES (?, ?, ?, ?)').run(clean, hashToken(token), stamp(), scopes).lastInsertRowid;
    return { id: Number(id), name: clean, token, market: market === true };
  }

  function revokeToken(id) {
    const row = db.prepare('SELECT * FROM attention_tokens WHERE id = ?').get(Number(id));
    if (!row) throw new AttentionError('NOT_FOUND', 'Token not found', 404);
    if (!row.revoked_at) db.prepare('UPDATE attention_tokens SET revoked_at = ? WHERE id = ?').run(stamp(), row.id);
    return tokenView(db.prepare('SELECT * FROM attention_tokens WHERE id = ?').get(row.id));
  }

  // Terminal tokens: key (task:terminal) -> { id, name, hash }; hash -> the same entry.
  const terminalByKey = new Map();
  const terminalByHash = new Map();
  let terminalSeq = 0;
  const terminalKey = (taskId, terminalId) => `${Number(taskId)}:${String(terminalId)}`;

  // A new token for the shell of this terminal; a previous one of the same terminal ends. Returns { id, name, token }.
  function issueTerminalToken({ taskId, terminalId } = {}) {
    const key = terminalKey(taskId, terminalId);
    revokeTerminalToken({ taskId, terminalId });
    const token = `tatt_${crypto.randomBytes(32).toString('base64url')}`;
    terminalSeq += 1;
    const entry = { id: `terminal:${terminalSeq}`, name: `terminal ${key}`.slice(0, LIMITS.tokenName), hash: hashToken(token), key, tagent: { task_id: String(Number(taskId)), terminal_id: String(terminalId) } };
    terminalByKey.set(key, entry);
    terminalByHash.set(entry.hash, entry);
    return { id: entry.id, name: entry.name, token };
  }

  function revokeTerminalToken({ taskId, terminalId } = {}) {
    const entry = terminalByKey.get(terminalKey(taskId, terminalId));
    if (!entry) return false;
    terminalByKey.delete(entry.key);
    terminalByHash.delete(entry.hash);
    return true;
  }

  // The token of a scheduled script's own terminal (a run in a terminal): it is not an agent's, so it may not set or run scripts (checkAgentScript).
  function markScriptTerminal({ taskId, terminalId } = {}) {
    const entry = terminalByKey.get(terminalKey(taskId, terminalId));
    if (entry) entry.tagent = { ...entry.tagent, scheduled: true };
    return Boolean(entry);
  }

  const terminalTokenCount = () => terminalByKey.size;

  // Returns { id, name } for a valid, unrevoked token (and stores last_used_at), else null.
  function verifyToken(token) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
    const terminal = terminalByHash.get(hashToken(token));
    if (terminal) return { id: terminal.id, name: terminal.name, kind: 'terminal', scopes: [], tagent: { ...terminal.tagent } };
    const row = db.prepare('SELECT * FROM attention_tokens WHERE token_hash = ?').get(hashToken(token));
    if (!row || row.revoked_at) return null;
    db.prepare('UPDATE attention_tokens SET last_used_at = ? WHERE id = ?').run(stamp(), row.id);
    return { id: row.id, name: row.name, scopes: scopesOf(row) };
  }

  function tokenActive(id) {
    if (typeof id === 'string' && id.startsWith('terminal:')) return [...terminalByKey.values()].some(entry => entry.id === id);
    const row = db.prepare('SELECT revoked_at FROM attention_tokens WHERE id = ?').get(Number(id));
    return Boolean(row && !row.revoked_at);
  }

  // Pairing: one active code { hash, expiresAt, url, failures }; the last claim { name, at } for the page.
  let pairing = null;
  let lastClaim = null;
  const nowMs = () => now().getTime();

  // url: the address the page used (sent by the page); it is what the claiming machine gets back. Returns { code, expiresAt }.
  function createPairing({ url } = {}) {
    const address = pairingUrl(url);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const expiresAt = nowMs() + PAIRING.ttlMs;
    pairing = { hash: hashToken(`pair:${code}`), expiresAt, url: address, failures: 0 };
    lastClaim = null;
    return { code, expiresAt: new Date(expiresAt).toISOString(), url: address };
  }

  function activePairing() {
    if (pairing && pairing.expiresAt <= nowMs()) pairing = null;
    return pairing;
  }

  function pairingStatus() {
    const active = activePairing();
    return { active: Boolean(active), expiresAt: active ? new Date(active.expiresAt).toISOString() : null, claimed: lastClaim };
  }

  function cancelPairing() { pairing = null; return pairingStatus(); }

  // Exchanges the active code for a new normal token named "claude listener (<name>)". The code ends on success (single use) and after
  // PAIRING.maxFailures wrong codes. Returns { url, token, name }; throws PAIRING_INVALID (400) for a wrong, used or expired code.
  function claimPairing({ code, name } = {}) {
    // The name is checked first, so a bad name never uses up the code.
    const machine = text('name', 60, { singleLine: true })(typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : 'another machine') || 'another machine';
    const active = activePairing();
    const given = typeof code === 'string' ? code.replace(/[\s-]/g, '') : '';
    const wrong = () => new AttentionError('PAIRING_INVALID', 'The pairing code is wrong, used or expired; create a new one on the page', 400);
    if (!active || !/^\d{6}$/.test(given)) {
      if (active) { active.failures += 1; if (active.failures >= PAIRING.maxFailures) pairing = null; }
      throw wrong();
    }
    const expected = Buffer.from(active.hash, 'hex');
    const actual = Buffer.from(hashToken(`pair:${given}`), 'hex');
    if (!crypto.timingSafeEqual(expected, actual)) {
      active.failures += 1;
      if (active.failures >= PAIRING.maxFailures) pairing = null;
      throw wrong();
    }
    pairing = null; // used: before the token exists, so a second claim cannot get another one
    const created = createToken({ name: `claude listener (${machine})` });
    lastClaim = { name: created.name, at: stamp() };
    return { url: active.url, token: created.token, name: created.name, id: created.id };
  }

  // POST /schedule/preview: the next three times and the sentence of a schedule, in this engine's zone unless it names one.
  const preview = schedule => scheduling.preview(schedule, now().getTime(), { tz: zone() });
  const setSessions = adapter => { promptSessions = adapter || null; };
  const setRemotePrompts = value => { remotePrompts = value || null; };

  return { addSaid, addNote, setReportCheck, handout, undoHandout, addInstruction, setInstructionSent, removeInstruction, joinCommand, splitInstruction, list, get, sourceStats, getByRef, events, detail, detailByRef, create, update, upsertByRef, remove, removeUndoable, restoreDeleted, move, onChange, onChangeInternal, listTokens, createToken, revokeToken, verifyToken, tokenActive,
    fireDue, nextDueAt, snooze, restore, runNow, runNowRecord, runs, runLog, finishScript, recoverScripts, recoverPrompts, pause, resume, stopWaiting, bound, sessionDeleted, warningsOf, preview, setSessions, setRemotePrompts, setGrants, settleGrants, grantInfo, revokeGrant, reissueGrant, timeZone: zone,
    issueTerminalToken, markScriptTerminal, revokeTerminalToken, terminalTokenCount, createPairing, pairingStatus, cancelPairing, claimPairing, getGuide: guide.get, saveGuide: guide.save };
}

// The service of this server's database, made on first use (so requiring this file does not open the database).
let shared = null;
function defaultService() {
  if (!shared) {
    const db = require('../db');
    shared = createAttentionService({ db, paused: row => require('./learn-enabled').pausesSource(db, row.source), undo: require('./undo-deletes').getUndoDeletes() });
  }
  return shared;
}

module.exports = {
  createAttentionService, defaultService, ensureTreeColumns, ensureScheduleColumns, rowToItem, groupOf, GROUPS, AttentionError, PAIRING, TOKEN_SCOPES, ACTIVITY_KINDS, PENDING_KINDS, STATUSES, PRIORITIES, FINISHED, LIMITS, TOKEN_PATTERN, hashToken,
  recentFinishedOf, DELETE_CHILDREN_CAPABILITY, GRANT_REASONS,
  // In-process subscribers (notifiers) of this server's list.
  onChange: fn => defaultService().onChange(fn),
};
