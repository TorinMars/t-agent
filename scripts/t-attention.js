#!/usr/bin/env node
// t-attention: the command line of T-Attention (the attention hub). It talks to /api/attention of a T-Agent Client
// with a token (Settings -> Account and security -> CLI tokens) through lib/attention-client.js.
// See "T-Attention: CLI and Claude listener" in docs/design/attention-cli-and-listener.md. Node built-ins only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const client = require('../lib/attention-client');
const pluginsLocal = require('../lib/attention-plugins-local');
const listenerInstall = require('../lib/listener-install');
const importer = require('../lib/attention-import');
const home = require('../lib/attention-home');

const EXIT = { ok: 0, usage: 1, auth: 2, notFound: 3, server: 4 };
const STATUSES = ['todo', 'working', 'waiting_user', 'review', 'done', 'failed', 'cancelled'];
const STATUS_VERBS = { done: 'done', review: 'review', fail: 'failed', cancel: 'cancelled', wait: 'waiting_user', work: 'working' };
const GROUPS = [
  { label: 'Needs you', statuses: ['waiting_user'] },
  { label: 'Review', statuses: ['review'] },
  { label: 'Working', statuses: ['working'] },
  { label: 'To do', statuses: ['todo'] },
  { label: 'Done & failed', statuses: ['done', 'failed', 'cancelled'] },
];
const STATUS_LABELS = { todo: 'To do', working: 'Working', waiting_user: 'Needs you', review: 'Review', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const VALUE_FLAGS = new Set(['target', 'url', 'token', 'title', 'notes', 'priority', 'due', 'status', 'ref', 'reason', 'link', 'label', 'note', 'q', 'limit', 'timeout', 'name', 'kind', 'parent', 'custom-status', 'result', 'before', 'after', 'source',
  'at', 'every', 'time', 'starts', 'ends', 'duration', 'prompt', 'session', 'script', 'script-file', 'task', 'timeout-min', 'allow', 'wait-min',
  'to', 'tag', 'into', 'question', 'why', 'option', 'recommend', 'unanswered', 'plan', 'plan-file', 'conclusion', 'did', 'verified', 'unverified', 'needs', 'output']);
// The flags that may be given several times; their values are kept in order.
const REPEAT_FLAGS = new Set(['option', 'did', 'verified', 'unverified', 'needs', 'output']);
const ASK_FLAGS = ['question', 'why', 'option', 'recommend', 'unanswered', 'plan', 'plan-file'];
const REPORT_FLAGS = ['conclusion', 'did', 'verified', 'unverified', 'needs', 'output'];
const BOOL_FLAGS = new Set(['failed', 'json', 'all', 'help', 'no-check', 'no-hooks', 'yes', 'purge', 'top', 'bottom', 'tree', 'dry-run', 'no-schedule', 'all-day']);
// Schedules ("Scheduled and recurring tasks" in docs/design/attention-schedules.md): add and update take these; update also --no-schedule.
const SCHEDULE_FLAGS = ['at', 'every', 'time', 'starts', 'ends', 'duration', 'all-day', 'prompt', 'session', 'script', 'script-file', 'task', 'timeout-min', 'allow', 'wait-min'];
// The flags of the "Then" part (the action at the time); the others are the "When" part, the only ones `preview` takes.
const ACTION_FLAGS = ['prompt', 'session', 'script', 'script-file', 'task', 'timeout-min', 'allow', 'wait-min'];
const WHEN_FLAGS = SCHEDULE_FLAGS.filter(name => !ACTION_FLAGS.includes(name));
const SCRIPT_MAX = 4000; // the server's limit (services/attention-schedule.js)
const WEEKDAYS = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };
// Status spellings: the names above and SELF-ATTENTION's ("In Progress", "Completed — Awaiting Confirmation", ...), compared in lower case
// without anything but letters.
const STATUS_ALIASES = {
  todo: 'todo', working: 'working', waitinguser: 'waiting_user', review: 'review', done: 'done', failed: 'failed', cancelled: 'cancelled', canceled: 'cancelled',
  notstarted: 'todo', inprogress: 'working', awaitingresponse: 'waiting_user', completedawaitingconfirmation: 'review', completedconfirmed: 'done',
};
const normalizeStatus = value => STATUS_ALIASES[String(value || '').toLowerCase().replace(/[^a-z]/g, '')] || null;
// confirm, reject, handled: status helpers on top of PATCH. from: the statuses they accept.
const HELPERS = {
  confirm: { from: ['review'], body: () => ({ status: 'done' }) },
  reject: { from: ['review'], body: reason => ({ status: 'working', attention_reason: null, activity: { kind: 'note', text: reason ? `Rejected: ${reason}` : 'Rejected' } }) },
  handled: { from: ['waiting_user'], body: () => ({ status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Handled' } }) },
};
const MARKET_TIMEOUT_MS = 120000; // a download may take up to 60 s on the server
// CLI flag -> API field; an empty value clears the field (null).
const FIELD_FLAGS = { title: 'title', notes: 'notes', priority: 'priority', due: 'due_date', status: 'status', reason: 'attention_reason', link: 'link_url', label: 'link_label', 'custom-status': 'custom_status', result: 'result' };
const ITEM_FLAGS = ['title', 'notes', 'priority', 'due', 'status', 'ref', 'reason', 'link', 'label', 'parent', 'custom-status', 'result'];
const LISTENER_HOOK = path.resolve(__dirname, '..', 'plugins', 'listeners', 'claude', 'hook.js');
// The home of the user this command runs as: the terminal user's home in a T-Agent terminal (HOME), else this process's.
// The listener hooks go into that user's managed Claude home, the same one the overview and the sessions use.
const homeDirOf = env => String(env.HOME || '').trim() || os.homedir();
// The data folder of lib/attention-client.js, with `~` expanded from the same home (env may be a caller's environment).
const dataDirOf = env => client.dataHome({ env, homedir: () => homeDirOf(env) });
// The saved config of lib/attention-client.js, resolved from the same home.
const resolveConfigOf = (flags, env) => client.resolveConfig({ flags, env, homedir: () => homeDirOf(env) });
const writeConfigOf = (values, env) => client.writeConfig(values, { env, homedir: () => homeDirOf(env) });

// --at, --every, --time, --starts, --ends, --duration, --all-day, --prompt, --session, --script / --script-file, --task and --timeout-min -> the schedule and then_action of
// the body (the server checks them again and adds its time zone). --no-schedule clears the schedule; --prompt '' or --script '' goes back to a reminder.
// An agent in a T-Agent terminal may set and run a script; the server refuses the cases it lists with 403 SCRIPT_NEEDS_PERSON. --allow: what the script
// may use of tcli (`grant_scopes`; all four when never given, an edit without it keeps the saved ones).
function scheduleFrom(flags, { update = false } = {}) {
  const body = {};
  const has = name => flags[name] !== undefined;
  if (flags['no-schedule'] && WHEN_FLAGS.some(has)) throw new UsageError('--no-schedule cannot be used with --at or --every');
  if (has('at') && has('every')) throw new UsageError('Give --at (once) or --every (repeats), not both');
  for (const name of ['time', 'starts', 'ends']) if (has(name) && !has('every')) throw new UsageError(`--${name} is for a repeating task: add --every`);
  for (const name of ['duration', 'all-day']) if (has(name) && !has('at') && !has('every')) throw new UsageError(`--${name} is part of the schedule: add --at or --every`);
  if (has('duration') && has('all-day')) throw new UsageError('Give --duration or --all-day, not both');
  const length = {};
  if (has('duration')) length.duration = durationMinutes(flags.duration);
  if (has('all-day')) length.all_day = true;
  if (flags['no-schedule']) body.schedule = null;
  if (has('at')) {
    const at = String(flags.at).trim().replace(' ', 'T');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) throw new UsageError(`--at needs a date and time like 2026-12-01T10:00: ${flags.at}`);
    body.schedule = { kind: 'once', at, ...length };
  }
  if (has('every') && fixedInterval(flags.every)) {
    // Every N minutes or hours: no time of day; --starts is the first time (a date and time), the save time rounded down to the minute when it is left out.
    if (has('time')) throw new UsageError('--time is not used with every N minutes or hours: the first time is --starts YYYY-MM-DDTHH:MM');
    const { freq, interval } = fixedInterval(flags.every);
    const rule = { freq, interval };
    if (has('starts')) {
      const starts = String(flags.starts).trim().replace(' ', 'T');
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(starts)) throw new UsageError(`--starts needs a date and time like 2026-12-01T09:00 for every N minutes or hours: ${flags.starts}`);
      rule.starts = starts;
    }
    const schedule = { kind: 'repeat', rule };
    const ends = endsFlag(flags);
    if (ends) schedule.ends = ends;
    body.schedule = Object.assign(schedule, length);
  } else if (has('every')) {
    const spec = String(flags.every).trim().toLowerCase();
    if (!has('time')) throw new UsageError('--every needs --time HH:MM (only every N minutes or hours, like 10m or 2h, goes without)');
    const time = String(flags.time).trim();
    if (!/^\d{1,2}:\d{2}$/.test(time)) throw new UsageError(`--time needs a time like 09:00: ${flags.time}`);
    const rule = { freq: null, time: time.padStart(5, '0') };
    let match;
    if (spec === 'daily' || spec === 'weekdays') rule.freq = spec;
    else if ((match = /^weekly:([a-z,]+)$/.exec(spec))) {
      const days = match[1].split(',').filter(Boolean).map(day => WEEKDAYS[day.slice(0, 3)]);
      if (!days.length || days.some(day => !day)) throw new UsageError(`--every weekly needs days like weekly:mon,thu: ${flags.every}`);
      Object.assign(rule, { freq: 'weekly', days });
    } else if ((match = /^monthly:(\d{1,2})$/.exec(spec))) Object.assign(rule, { freq: 'monthly', day: Number(match[1]) });
    else if ((match = /^every:(\d{1,3})d?$/.exec(spec))) Object.assign(rule, { freq: 'every', interval: Number(match[1]) });
    else throw new UsageError(`--every must be daily, weekdays, weekly:mon,thu, monthly:15, every:3d, 10m or 2h: ${flags.every}`);
    const schedule = { kind: 'repeat', rule };
    if (has('starts')) schedule.starts = String(flags.starts).trim();
    const ends = endsFlag(flags);
    if (ends) schedule.ends = ends;
    body.schedule = Object.assign(schedule, length);
  }
  // --allow alone on update changes only the permissions: run() reads the saved script first.
  const scripted = has('script') || has('script-file') || has('task') || has('timeout-min') || (has('allow') && !update);
  if (scripted && (has('prompt') || has('session'))) throw new UsageError('Give --prompt (send to a session) or --script (run a script), not both');
  if (scripted) body.then_action = scriptAction(flags, { update });
  if (has('allow') && (has('prompt') || has('session'))) throw new UsageError('--allow is for a script, not a prompt');
  if (has('prompt') || has('session')) {
    const text = has('prompt') ? String(flags.prompt) : '';
    if (!text.trim()) {
      if (has('session')) throw new UsageError('--session needs --prompt "<text>"');
      if (!update) throw new UsageError('--prompt cannot be empty');
      body.then_action = { kind: 'remind' };
    } else {
      const session = has('session') ? /^(\d{1,15}):([A-Za-z0-9_-]{1,64})$/.exec(String(flags.session).trim()) : null;
      if (!session) throw new UsageError('--prompt needs --session <task id>:<terminal id> (a session of the server)');
      body.then_action = { kind: 'prompt', task_id: session[1], terminal_id: session[2], text };
      if (has('wait-min')) {
        const wait = Number(flags['wait-min']);
        if (!Number.isInteger(wait) || wait < 0 || wait > 240) throw new UsageError(`--wait-min needs a whole number of minutes from 0 to 240: ${flags['wait-min']}`);
        body.then_action.busy_wait_min = wait;
      }
    }
  } else if (has('wait-min')) throw new UsageError('--wait-min needs --prompt "<text>" --session <task>:<terminal>');
  return body;
}

// --every 10m, 2h, every:10m or every:2h -> { freq: 'minutes' | 'hours', interval }, or null for any other rule (the server checks the range and the 5 minute floor).
function fixedInterval(value) {
  const match = /^(?:every:)?(\d{1,5})([mh])$/.exec(String(value).trim().toLowerCase());
  return match ? { freq: match[2] === 'm' ? 'minutes' : 'hours', interval: Number(match[1]) } : null;
}
// --ends YYYY-MM-DD | after:N | never -> the schedule's `ends` (undefined without the flag or for never).
function endsFlag(flags) {
  if (flags.ends === undefined) return undefined;
  const ends = String(flags.ends).trim().toLowerCase();
  let match;
  if (ends === 'never') return { kind: 'never' };
  if ((match = /^after:(\d{1,4})$/.exec(ends))) return { kind: 'after', count: Number(match[1]) };
  if (/^\d{4}-\d{2}-\d{2}$/.test(ends)) return { kind: 'on', date: ends };
  throw new UsageError(`--ends must be a date (YYYY-MM-DD), after:N or never: ${flags.ends}`);
}

// --duration 90, 90m, 1h30m (or 1h30) or 2h -> minutes (the server checks the range and that it ends on the same day).
function durationMinutes(value) {
  const text = String(value).trim().toLowerCase();
  const match = /^(?:(\d{1,2})h)?(?:(\d{1,4})m?)?$/.exec(text);
  if (!match || (match[1] === undefined && match[2] === undefined)) {
    throw new UsageError(`--duration needs minutes or hours and minutes like 90, 45m, 2h or 1h30m: ${value}`);
  }
  return Number(match[1] || 0) * 60 + Number(match[2] || 0);
}

// --script T or --script-file F, --task <id>, --timeout-min N -> { kind: 'script', ... } (or a reminder again for --script '' on update).
function scriptAction(flags, { update }) {
  const has = name => flags[name] !== undefined;
  if (has('script') && has('script-file')) throw new UsageError('Give --script or --script-file, not both');
  let script = has('script') ? String(flags.script) : '';
  if (has('script-file')) {
    try { script = fs.readFileSync(String(flags['script-file']), 'utf8'); } catch (error) { throw new UsageError(`Cannot read --script-file ${flags['script-file']}: ${error.code || error.message}`); }
  }
  if (!script.trim()) {
    if (has('task') || has('timeout-min') || has('script-file') || has('allow')) throw new UsageError('--task and --timeout-min need --script "<commands>" or --script-file F');
    if (!update) throw new UsageError('--script cannot be empty');
    return { kind: 'remind' };
  }
  if (script.length > SCRIPT_MAX) throw new UsageError(`The script can be at most ${SCRIPT_MAX} characters`);
  const task = has('task') ? String(flags.task).trim().replace(/^#/, '') : '';
  if (!/^\d{1,15}$/.test(task)) throw new UsageError('--script needs --task <task id> (the task of the server whose folder it runs in)');
  const action = { kind: 'script', task_id: task, script };
  if (has('timeout-min')) {
    const minutes = Number(flags['timeout-min']);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 720) throw new UsageError('--timeout-min must be a number of minutes from 1 to 720');
    action.timeout_min = minutes;
  }
  if (has('allow')) action.grant_scopes = allowList(flags.allow);
  return action;
}

// --allow notify,browser | all | none -> the names, in the server's order.
const SCRIPT_SCOPES = ['browser', 'oss', 'notify', 'mindmap'];
function allowList(value) {
  const names = String(value).toLowerCase().split(',').map(name => name.trim()).filter(Boolean);
  if (names.length === 1 && names[0] === 'all') return SCRIPT_SCOPES.slice();
  if (names.length === 1 && names[0] === 'none') return [];
  if (!names.length || names.some(name => !SCRIPT_SCOPES.includes(name))) throw new UsageError(`--allow needs all, none or some of ${SCRIPT_SCOPES.join(', ')}: ${value}`);
  return SCRIPT_SCOPES.filter(name => names.includes(name));
}

// One run record: "#12 11-30 09:00 script ok exit 0 · 1.2s · Script exited 0 · log".
function runLine(run) {
  const seconds = Number.isFinite(run.duration_ms) ? (run.duration_ms < 60000 ? `${(run.duration_ms / 1000).toFixed(1)}s` : `${Math.round(run.duration_ms / 60000)} min`) : '';
  const parts = [`#${run.id} ${shortTime(run.started_at)} ${run.kind}${run.trigger === 'manual' ? ' (run now)' : ''} ${run.outcome}`];
  if (seconds && run.outcome !== 'running') parts.push(seconds);
  if (run.summary) parts.push(oneLine(run.summary));
  if (run.has_log) parts.push(run.log_truncated ? 'log (cut)' : 'log');
  return parts.join(' \u00b7 ');
}

// The warnings of a save (`warnings: [{ code, message }]`, for example a prompt that runs more than 24 times a day) go to stderr; the exit code stays 0.
function printWarnings(item, printError) {
  for (const warning of (item && Array.isArray(item.warnings) ? item.warnings : [])) if (warning && warning.message) printError(`t-attention: warning: ${oneLine(warning.message)}`);
}

// The schedule part of a row: "Every day at 09:00 · next 11-24 09:00 · sends a prompt". short (the list): the rule without its first and last day.
function scheduleLine(item, { short = false } = {}) {
  if (!item.schedule_text) return '';
  const parts = [short ? item.schedule_text.split(' \u00b7 ')[0] : item.schedule_text];
  if (item.next_at) parts.push(`next ${shortTime(item.next_at)}`);
  if (item.schedule_state === 'due') parts.push('due');
  if (item.schedule_state === 'paused') parts.push('paused');
  if (item.wait_until) parts.push(`waiting for the session until ${shortTime(item.wait_until)}`);
  if (item.last_done_at && item.schedule && item.schedule.kind === 'repeat') parts.push(`done ${shortTime(item.last_done_at)}`);
  if (item.then_action && item.then_action.kind === 'prompt') parts.push('sends a prompt');
  if (item.then_action && item.then_action.kind === 'script') parts.push('runs a script');
  return parts.join(' \u00b7 ');
}

const HELP = `t-attention: tasks that need you (T-Attention)

Usage: t-attention <command> [options]

Commands
  add <title>             create a task (prints its id)
  list                    open tasks, grouped
    --status a,b          only these statuses
    --all                 include done, failed, cancelled
    --q <text>            search title, notes, reason
    --tree                the home view (also: tree):
                          subtasks under their parent
  show <id|ref:R>         one task and its history
  update <id|ref:R>       change fields (see below)
  ask <id|ref:R> --question T [--why T]
    [--option "L :: what follows"]...
    [--recommend N] [--unanswered T]
    [--plan T | --plan-file F]
                          ask the user one question;
                          the task waits for them
  report <id|ref:R> --conclusion T
    [--did T]... [--verified T]...
    [--unverified T]... [--needs STEP]...
    [--output "L[ :: url]"]...
                          the finished work; the
                          task goes to review
  done|review|fail|cancel|wait|work <id|ref:R> [--reason T]
                          set the status
  confirm <id|ref:R>      review -> done
  reject <id|ref:R> [--reason T]
                          review -> working, with a note
  handled <id|ref:R>      waiting_user -> working
  move <id|ref:R> --before T | --after T | --top
    | --bottom [--status S] [--reason T]
                          reorder inside its group
  upsert --ref R          create or update by ref
  assignees               every assignee: tags, session
                          state, open tasks
  send --to A [--tag T] [--into <id|ref:R>] "<text>"
                          steward only: a new task for
                          that assignee, or an
                          instruction on a task
  handout <id|ref:R> --to A
                          steward only: give a task
                          without a session to them
  note <id|ref:R> "<text>"
                          a note on the task's
                          timeline
  join <id|ref:R> <into>  a task made by a command of
                          the user becomes an
                          instruction on another task
                          of the same assignee
  pause <id|ref:R>        pause a scheduled task (no
                          next time until resume)
  resume <id|ref:R>       resume it from now; the
                          missed times are not run
  run-now <id|ref:R>      run a scheduled task's action
                          now: remind, send the prompt,
                          or run the script again
  runs <id|ref:R> [--limit N] [--before RUN] [--failed]
                          the run records of a
                          scheduled task, newest first
                          (--failed: failed and stopped)
  log <id|ref:R> <run id> the output of a script run
  preview --at T | --every R [--time HH:MM]
                          the rule in words and the
                          next three times
  rm <id|ref:R>           delete a task (not one that
                          has subtasks)
  import-tasks-md <file> [--dry-run] [--source S]
                          import a SELF-ATTENTION
                          TASKS.md (again: updates)
  login --url U --token T save the server and token,
                          then add the Claude Code hooks
  pair <code> --url U     connect this machine with a
                          pairing code from the page
    --name N              name of this machine
  plugins                 listeners and notifiers of
                          the server, and this machine
  plugins search [text]   the marketplace
    --kind listener|notifier|vscode
  plugins install <name|git-url> [--yes]
                          download, show what it
                          contains, ask, then install
                          (git-url: https://... or
                          git@host:path, #ref:folder)
  plugins install-vscode <name>
                          put a vscode plugin into the
                          VS Code of the server's machine
  plugins update [name] [--yes]
                          install newer commits
  plugins remove <name> [--purge]
                          --purge: forget its settings
  plugins link <path>     use a local folder (dev)
  plugins unlink <name>
                          These need a token with
                          "Can manage plugins".

Fields
  --title T  --notes T  --priority high|medium|low|none
  --due YYYY-MM-DD  --status S  --ref R  --reason T
  --link URL  --label T     (an empty value clears it)
  --parent <id|ref:R>  --custom-status T  --result T
  --note T                  update, upsert: add a note
                            to the task's timeline

Schedule (add, update)
  --at 2026-12-01T10:00     once, at that time on the
                            server's clock
  --every daily|weekdays|weekly:mon,thu|monthly:15
    |every:3d --time 09:00  repeats (done puts it back
                            for the next time)
  --every 10m | 2h          repeats every N minutes (at
                            least 5) or hours, from
                            --starts YYYY-MM-DDTHH:MM
                            (default now); no --time
  --starts YYYY-MM-DD  --ends YYYY-MM-DD|after:N|never
  --duration 1h30m | --all-day
                            how long it lasts (minutes,
                            45m, 2h, 1h30m; it ends the
                            same day) or the whole day
  --prompt T --session <task>:<terminal>
                            then type T into that
                            session (default: remind)
    [--wait-min N]          wait up to N minutes (0-240,
                            default 30) for a busy session
  --script T | --script-file F  --task <task id>
    [--timeout-min N]       then run the script in a
                            background process in
                            that task's folder
                            (1-720 min, default 30);
    [--allow LIST]          what the script may use of
                            tcli: browser,oss,notify,
                            mindmap, all or none
                            (new script: all; update:
                            unchanged; alone on update
                            it changes only this)
  --no-schedule             update: clear the schedule

Statuses: todo working waiting_user review
  done failed cancelled (also In Progress,
  Not Started, Completed - Confirmed, ...)

Options
  --json                  print JSON
  --url U  --token T      server and token for this run
  --timeout <seconds>     default 10
  --no-check              login: save without testing
  --no-hooks              login, pair: leave
                          the Claude settings file alone

Config: flags > env TA_ATTENTION_URL, TA_ATTENTION_TOKEN
  > <data folder>/attention-client.json (~/.tagent;
  TAGENT_HOME moves it).

Exit codes: 0 ok, 1 usage, 2 auth, 3 not found,
  4 server or network
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (arg === '-h') { flags.help = true; continue; }
    if (!arg.startsWith('--') || arg === '-') { positional.push(arg); continue; }
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    if (BOOL_FLAGS.has(name)) {
      if (eq !== -1) throw new UsageError(`--${name} takes no value`);
      flags[name] = true;
    } else if (VALUE_FLAGS.has(name)) {
      let value;
      if (eq !== -1) value = arg.slice(eq + 1);
      else {
        if (i + 1 >= argv.length) throw new UsageError(`--${name} needs a value`);
        value = argv[i += 1];
      }
      flags[name] = REPEAT_FLAGS.has(name) ? [...(flags[name] || []), value] : value;
    } else {
      throw new UsageError(`Unknown option: --${name}`);
    }
  }
  return { flags, positional };
}

function fieldsFrom(flags) {
  const body = {};
  for (const [flag, field] of Object.entries(FIELD_FLAGS)) {
    if (flags[flag] === undefined) continue;
    const value = String(flags[flag]);
    if (field === 'title') {
      if (!value.trim()) throw new UsageError('The title cannot be empty');
      body.title = value.trim();
    } else if (field === 'status') {
      body.status = statusFlag(value);
    } else if (field === 'priority') {
      body.priority = value || 'none';
    } else {
      body[field] = value === '' ? null : value;
    }
  }
  if (flags.parent !== undefined) {
    const value = String(flags.parent).trim();
    if (!value) body.parent_id = null;
    else if (/^ref:./.test(value)) body.parent_ref = value.slice(4);
    else if (/^#?\d+$/.test(value)) body.parent_id = Number(value.replace('#', ''));
    else throw new UsageError(`--parent needs a task id or ref:<ref>: ${value}`);
  }
  return body;
}

function statusFlag(value) {
  const status = normalizeStatus(value);
  if (!status) throw new UsageError(`Unknown status: ${value} (use ${STATUSES.join(', ')})`);
  return status;
}

function only(flags, allowed, command) {
  const common = new Set(['json', 'url', 'token', 'timeout', 'help']);
  for (const name of Object.keys(flags)) {
    if (!common.has(name) && !allowed.includes(name)) throw new UsageError(`${command} does not take --${name}`);
  }
}

// --note "text" -> an activity of kind 'note' (an event in the task's timeline; at most 500 characters).
function addNote(body, flags) {
  if (flags.note === undefined) return;
  const text = oneLine(flags.note);
  if (!text) throw new UsageError('--note cannot be empty');
  if (Array.from(text).length > 500) throw new UsageError('--note can be at most 500 characters');
  body.activity = { kind: 'note', text };
}

// "<label> :: <rest>" -> [label, rest or ''].
function splitPair(value) {
  const found = /\s+::(?:\s+|$)/.exec(value);
  return found ? [value.slice(0, found.index).trim(), value.slice(found.index + found[0].length).trim()] : [value.trim(), ''];
}

// The body's `ask` of `ask <id>` (the limits are the server's).
function askFrom(flags) {
  if (flags.question === undefined || !String(flags.question).trim()) throw new UsageError('ask needs --question "<one sentence>"');
  const options = (flags.option || []).map(value => {
    const [label, then] = splitPair(value);
    if (!label) throw new UsageError('--option needs a label: "<label> :: <what follows>"');
    return { label, ...(then ? { then } : {}) };
  });
  if (flags.recommend !== undefined) {
    const n = Number(flags.recommend);
    if (!Number.isInteger(n) || n < 1 || n > options.length) throw new UsageError('--recommend is the number of an --option, from 1');
    options[n - 1].recommended = true;
  }
  if (flags.plan !== undefined && flags['plan-file'] !== undefined) throw new UsageError('Give --plan or --plan-file, not both');
  let plan = flags.plan;
  if (flags['plan-file'] !== undefined) {
    try { plan = fs.readFileSync(flags['plan-file'], 'utf8'); } catch (error) { throw new UsageError(`Cannot read the plan file: ${error.message}`); }
  }
  return {
    question: String(flags.question).trim(), ...(flags.why ? { why: flags.why } : {}), ...(options.length ? { options } : {}),
    ...(flags.unanswered ? { unanswered: flags.unanswered } : {}), ...(plan ? { plan } : {}),
  };
}

// The body's `report` of `report <id>`.
function reportFrom(flags) {
  if (flags.conclusion === undefined || !String(flags.conclusion).trim()) throw new UsageError('report needs --conclusion "<text>"');
  const report = { conclusion: String(flags.conclusion).trim() };
  for (const name of ['did', 'verified', 'unverified', 'needs']) if (flags[name]) report[name] = flags[name];
  if (flags.output) {
    report.outputs = flags.output.map(value => {
      const [label, url] = splitPair(value);
      if (!label) throw new UsageError('--output needs a label: "<label>[ :: <url>]"');
      return { label, ...(url ? { url } : {}) };
    });
  }
  return report;
}

// The stored ask or report of a task, in its parts (`show`).
function askLines(ask, cols) {
  const out = [...firstLines(ask.question, 4, cols)];
  if (ask.why) out.push('Why it asks:', ...firstLines(ask.why, 10, cols - 2).map(line => `  ${line}`));
  (ask.options || []).forEach((option, index) => out.push(clip(`${index + 1}. ${option.label}${option.recommended ? ' (recommended)' : ''}${option.then ? ` - ${option.then}` : ''}`, cols)));
  if (ask.unanswered) out.push('If you do not answer:', ...firstLines(ask.unanswered, 4, cols - 2).map(line => `  ${line}`));
  if (ask.plan) out.push('Plan:', ...ask.plan.split('\n').map(line => `  ${line}`));
  return out;
}
function reportLines(report, cols) {
  const out = [...firstLines(report.conclusion, 6, cols)];
  for (const [label, list] of [['What was done', report.did], ['Verified', report.verified], ['Not verified', report.unverified]]) {
    if (list && list.length) out.push(`${label}:`, ...list.map(line => clip(`  - ${line}`, cols)));
  }
  if (report.needs && report.needs.length) out.push('Needs you:', ...report.needs.map(step => clip(`  [${step.done ? 'x' : ' '}] ${step.text}`, cols)));
  else out.push('Needs you: nothing');
  if (report.outputs && report.outputs.length) out.push('Output:', ...report.outputs.map(entry => `  ${entry.label}${entry.url ? ` ${entry.url}` : ''}`));
  return out;
}

// <id> or ref:<external_ref>
function target(value, command) {
  if (value === undefined) throw new UsageError(`${command} needs a task id or ref:<ref>`);
  if (/^ref:./.test(value)) return { ref: value.slice(4) };
  if (/^#?\d+$/.test(value)) return { id: Number(value.replace('#', '')) };
  throw new UsageError(`Not a task id or ref:<ref>: ${value}`);
}

async function resolveId(api, spec) {
  if (spec.id) return spec.id;
  const item = await api.findByRef(spec.ref);
  if (!item) throw notFoundRef(spec.ref);
  return item.id;
}

function notFoundRef(ref) {
  return new client.AttentionClientError('not_found', `No task has the ref ${ref}`, { status: 404, code: 'NOT_FOUND' });
}

// ---------- human output (narrow terminals: short lines, no tables) ----------
function width() {
  const columns = Number(process.stdout.columns) || 80;
  return Math.max(30, Math.min(columns, 100));
}

function clip(text, max) {
  const chars = Array.from(String(text));
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 3)).join('')}...` : chars.join('');
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function extras(item) {
  const parts = [];
  if (item.priority && item.priority !== 'none') parts.push(`!${item.priority}`);
  if (item.due_date) parts.push(`due ${item.due_date}`);
  if (item.custom_status) parts.push(`[${oneLine(item.custom_status)}]`);
  if (item.status === 'failed' || item.status === 'cancelled') parts.push(STATUS_LABELS[item.status].toLowerCase());
  return parts.length ? `  ${parts.join(' ')}` : '';
}

function itemLines(item, idWidth) {
  const cols = width();
  const id = `#${item.id}`.padEnd(idWidth + 1);
  const head = `  ${id} `;
  const lines = [head + clip(oneLine(item.title), cols - head.length - extras(item).length) + extras(item)];
  if (item.attention_reason) lines.push(' '.repeat(head.length) + clip(oneLine(item.attention_reason), cols - head.length));
  const schedule = scheduleLine(item, { short: true });
  if (schedule) lines.push(' '.repeat(head.length) + clip(schedule, cols - head.length));
  return lines;
}

function formatList(items) {
  if (!items.length) return 'Nothing here.';
  const idWidth = Math.max(...items.map(item => String(item.id).length));
  const out = [];
  for (const group of GROUPS) {
    const members = items.filter(item => group.statuses.includes(item.status));
    if (!members.length) continue;
    if (out.length) out.push('');
    out.push(`${group.label} (${members.length})`);
    for (const item of members) out.push(...itemLines(item, idWidth));
  }
  return out.join('\n');
}

// MM-DD HH:MM in local time.
function shortTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = value => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The second line of a home-view row: what the person must do for waiting_user, else the result (or the reason of a review).
function treeDetail(item) {
  if (item.status === 'waiting_user') return item.attention_reason || item.result || '';
  if (item.status === 'review') return item.result || item.attention_reason || '';
  return item.result || '';
}

// The home view (list --tree, lib/attention-home.js, the same as the phone list of the page): Needs you (waiting_user, then review), Working, To
// do, each with whole trees (a tree is in the section of its most urgent open task); finished tasks are only counted, a finished parent with an
// open task under it is drawn. items: open and finished tasks. -> { groups: [{ key, label, statuses, rows: [{ item, depth, prefix }] }], done }
function treeGroups(items) {
  const view = home.homeView(items);
  return { groups: view.sections.map(section => ({ key: section.key, label: section.label, statuses: section.statuses, rows: home.homeRows(section.nodes) })), done: view.done };
}

function formatTree(items) {
  const cols = width();
  const out = [];
  const { groups, done: doneCount } = treeGroups(items);
  for (const group of groups) {
    if (!group.rows.length && group.key !== 'needs_you') continue;
    if (out.length) out.push('');
    out.push(`${group.label} (${group.rows.length})`);
    if (!group.rows.length) out.push('  Nothing needs you.');
    for (const { item, prefix } of group.rows) {
      const head = `  ${prefix}#${item.id} `;
      const tail = `  ${STATUS_LABELS[item.status] || item.status}${item.custom_status ? ` \u00b7 ${oneLine(item.custom_status)}` : ''}${item.updated_at ? `  ${shortTime(item.updated_at)}` : ''}`;
      const room = Math.max(12, cols - head.length - tail.length);
      out.push(clip(head + clip(oneLine(item.title), room) + tail, cols));
      const detail = oneLine(treeDetail(item));
      if (detail) out.push(clip(`${' '.repeat(head.length)}${detail}`, cols));
    }
  }
  if (out.length) out.push('');
  out.push(`Done: ${doneCount}`);
  return out.join('\n');
}

function ago(iso, now = Date.now()) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const min = Math.round(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function firstLines(text, count, cols) {
  return String(text || '').split('\n').map(line => line.trim()).filter(Boolean).slice(0, count).map(line => clip(line, cols));
}

const ACTIVITY_LABELS = { prompt: 'Prompt', permission: 'Permission', question: 'Question', resumed: 'Resumed', turn_end: 'Turn ended', error: 'Error', session_end: 'Session ended', note: 'Note', instruction: 'Instruction', ask: 'Asked', report: 'Report', answer: 'Answer', approval: 'Steward' };

function eventLine(event) {
  const when = String(event.at || '').slice(0, 16).replace('T', ' ');
  let what;
  if (event.type === 'activity' && event.data) {
    what = `${ACTIVITY_LABELS[event.data.kind] || event.data.kind}: ${oneLine(event.data.text)}`;
  } else if (event.type === 'created') {
    what = `Created${event.to_status ? ` (${STATUS_LABELS[event.to_status] || event.to_status})` : ''}`;
  } else if (event.type === 'status' || (event.from_status !== event.to_status && event.to_status)) {
    what = `${STATUS_LABELS[event.from_status] || event.from_status || '-'} -> ${STATUS_LABELS[event.to_status] || event.to_status}`;
  } else if (event.type === 'script_by_agent' && event.data) {
    what = `Script ${{ set: 'set', changed: 'changed', removed: 'removed', run: 'run' }[event.data.what] || 'changed'} by an agent (${event.actor})`;
  } else {
    what = event.type;
  }
  return clip(`  ${when} ${what}`, width());
}

// The context card first (goal, progress, what is needed, files, how to resume), then the fields and the history.
function formatItem(item, events) {
  const cols = width();
  const indent = '  ';
  const context = item.context && typeof item.context === 'object' ? item.context : {};
  const out = [`#${item.id} ${oneLine(item.title)}`, `${STATUS_LABELS[item.status] || item.status}${item.updated_at ? ` - ${ago(item.updated_at)}` : ''}`];
  const section = (label, lines) => { if (lines.length) out.push('', label, ...lines.map(line => indent + line)); };

  if (context.summary && context.summary.text) section('Summary', firstLines(context.summary.text, 3, cols - 2));
  if (context.goal) section('Goal', firstLines(context.goal, 3, cols - 2));
  const progress = [];
  if (context.last_reply) progress.push(...firstLines(context.last_reply, 3, cols - 2));
  else if (context.latest_prompt && context.latest_prompt !== context.goal) progress.push(`Asked: ${clip(oneLine(context.latest_prompt), cols - 9)}`);
  const facts = [];
  if (context.turns) facts.push(`${context.turns} turn${context.turns === 1 ? '' : 's'}`);
  if (context.turn_started_at) facts.push(`turn started ${ago(context.turn_started_at)}`);
  if (facts.length) progress.push(facts.join(', '));
  if (Array.isArray(context.files) && context.files.length) {
    progress.push(`${context.files.length} changed file${context.files.length === 1 ? '' : 's'}:`);
    for (const file of context.files.slice(0, 10)) progress.push(`  ${clip(file.path, cols - 16)} +${file.added || 0} -${file.deleted || 0}`);
    if (context.files.length > 10) progress.push(`  ... ${context.files.length - 10} more`);
  }
  section('Progress', progress);
  if (context.ask) section('Asks', askLines(context.ask, cols - 2));
  if (context.report) section('Report', reportLines(context.report, cols - 2));
  const needs = [];
  if (context.ask) { /* shown above */ } else if (context.pending && context.pending.text) {
    needs.push(...firstLines(context.pending.text, 3, cols - 2));
    if (context.pending.tool) needs.push(`Tool: ${context.pending.tool}`);
    if (context.pending.command) needs.push(...firstLines(context.pending.command, 5, cols - 4).map(line => `$ ${line}`));
  } else if (item.attention_reason && (item.status === 'waiting_user' || item.status === 'failed')) {
    needs.push(...firstLines(item.attention_reason, 3, cols - 2));
  }
  section('Needs you', needs);

  const where = [];
  const folder = context.cwd || (item.meta && item.meta.cwd);
  if (folder) where.push(`${folder}${context.branch ? ` (${context.branch})` : ''}`);
  const host = context.host || (item.meta && item.meta.host);
  if (host) where.push(`on ${host}`);
  if (context.tagent && context.tagent.task_id) where.push(`T-Agent task ${context.tagent.task_id}, terminal ${context.tagent.terminal_id}`);
  if (context.session && context.session.resume) where.push('Resume:', `  ${context.session.resume}`);
  section('Where', where);

  const fields = [];
  if (item.custom_status) fields.push(`Custom:   ${item.custom_status}`);
  if (item.result) fields.push(`Result:   ${item.result}`);
  if (item.parent_id) fields.push(`Parent:   #${item.parent_id}`);
  if (item.priority && item.priority !== 'none') fields.push(`Priority: ${item.priority}`);
  if (item.due_date) fields.push(`Due:      ${item.due_date}`);
  if (item.schedule_text) fields.push(`Schedule: ${item.schedule_text}`);
  if (item.next_at) fields.push(`Next:     ${shortTime(item.next_at)}`);
  if (item.then_action && item.then_action.kind === 'prompt') fields.push(`Then:     prompt to session ${item.then_action.task_id}:${item.then_action.terminal_id}`);
  if (item.then_action && item.then_action.kind === 'script') {
    const allowed = item.then_action.grant_scopes;
    fields.push(`Then:     script in task ${item.then_action.task_id} (may use: ${!allowed ? 'all of tcli' : allowed.join(', ') || 'none'})`);
  }
  if (item.attention_reason && !needs.length) fields.push(`Reason:   ${item.attention_reason}`);
  if (item.link_url) fields.push(`Link:     ${item.link_label ? `${item.link_label} ` : ''}${item.link_url}`);
  if (item.external_ref) fields.push(`Ref:      ${item.external_ref}`);
  fields.push(`Source:   ${item.source || 'user'}`);
  if (!folder && item.meta && item.meta.cwd) fields.push(`Folder:   ${item.meta.cwd}`);
  fields.push(`Updated:  ${item.updated_at || ''}`);
  out.push('', ...fields);
  if (item.notes) out.push('', item.notes);
  if (events && events.length) {
    out.push('', 'History');
    // Oldest first, like a timeline; the API gives newest first.
    for (const event of events.slice(0, 20).reverse()) out.push(eventLine(event));
  }
  return out.join('\n');
}

// ---------- commands ----------
function connect(flags, env) {
  const config = resolveConfigOf(flags, env);
  if (!config.url || !config.token) {
    throw new client.AttentionClientError('config', `Not logged in: run t-attention login --url <server> --token <token> (or set TA_ATTENTION_URL and TA_ATTENTION_TOKEN)`);
  }
  if (!client.normalizeUrl(config.url)) throw new UsageError(`The server URL is not a valid http(s) URL: ${config.url}`);
  return client.createClient({
    url: config.url, token: config.token, timeoutMs: timeoutOf(flags),
    onQueued: count => process.stderr.write(`t-attention: the main engine cannot be reached; the change is saved on this device and is sent when it is back (${count} waiting).\n`),
  });
}

function timeoutOf(flags) {
  if (flags.timeout === undefined) return client.DEFAULT_TIMEOUT_MS;
  const seconds = Number(flags.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new UsageError('--timeout needs a number of seconds');
  return Math.round(seconds * 1000);
}

// The help text, under the name the command was called by (`t-attention`, or `tcli attention` from scripts/tcli-attention.js).
const helpText = (name = 't-attention') => (name === 't-attention' ? HELP : HELP.replace(/\bt-attention\b/g, name));

async function run(argv, { env = process.env, print, printError, ask = defaultAsk, name = 't-attention' } = {}) {
  const HELP = helpText(name);
  const { flags, positional } = parseArgs(argv);
  const [command, ...args] = positional;
  const json = Boolean(flags.json);
  const show = (value, human) => print(json ? JSON.stringify(value, null, 2) : human);

  if (!command || command === 'help' || flags.help) {
    if (!command && !flags.help) { printError(HELP); return EXIT.usage; }
    print(HELP.trimEnd());
    return EXIT.ok;
  }

  if (command === 'add') {
    only(flags, [...ITEM_FLAGS.filter(flag => flag !== 'title'), ...SCHEDULE_FLAGS], 'add');
    const title = oneLine(args.join(' '));
    if (!title) throw new UsageError('add needs a title: t-attention add "Buy milk"');
    const body = { ...fieldsFrom(flags), ...scheduleFrom(flags), title, source: 'cli' };
    if (flags.ref !== undefined) body.external_ref = flags.ref;
    const item = await connect(flags, env).create(body);
    printWarnings(item, printError);
    show(item, `Added #${item.id} ${oneLine(item.title)} (${STATUS_LABELS[item.status] || item.status})${scheduleLine(item) ? `\n  ${scheduleLine(item)}` : ''}`);
    return EXIT.ok;
  }

  if (command === 'tree' || ((command === 'list' || command === 'ls') && flags.tree)) {
    only(flags, ['tree'], command);
    if (args.length) throw new UsageError(`${command} takes no arguments`);
    const api = connect(flags, env);
    const open = await api.list({ limit: 1000 });
    const finished = await api.list({ status: 'done,failed,cancelled', limit: 1000 });
    // Finished tasks too: they are counted, and a finished parent keeps an open sub-task under it.
    const all = [...open, ...finished];
    if (json) {
      const view = treeGroups(all);
      const groups = view.groups.map(group => ({ key: group.key, label: group.label, items: group.rows.map(row => ({ ...row.item, depth: row.depth })) }));
      print(JSON.stringify({ groups, done: view.done }, null, 2));
    } else {
      print(formatTree(all));
    }
    return EXIT.ok;
  }

  if (command === 'list' || command === 'ls') {
    only(flags, ['status', 'all', 'q', 'limit'], 'list');
    if (args.length) throw new UsageError('list takes no arguments; use --q <text> to search');
    let status;
    if (flags.status !== undefined) {
      const wanted = String(flags.status).split(',').map(s => s.trim()).filter(Boolean);
      const bad = wanted.filter(s => !normalizeStatus(s));
      if (bad.length || !wanted.length) throw new UsageError(`Unknown status: ${bad.join(', ') || '(empty)'}`);
      status = [...new Set(wanted.map(normalizeStatus))].join(',');
    }
    const items = await connect(flags, env).list({ status, q: flags.q, limit: flags.limit, include_done: flags.all ? 1 : undefined });
    if (json) print(JSON.stringify({ items }, null, 2));
    else print(formatList(items));
    return EXIT.ok;
  }

  if (command === 'show') {
    only(flags, [], 'show');
    const api = connect(flags, env);
    const spec = target(args[0], 'show');
    let detail;
    if (spec.ref) {
      detail = await api.getByRef(spec.ref);
      if (!detail) throw notFoundRef(spec.ref);
      if (!detail.events) detail = await api.get(detail.item.id); // an older server: no events from the list
    } else {
      detail = await api.get(spec.id);
    }
    show(detail, formatItem(detail.item, detail.events));
    return EXIT.ok;
  }

  if (command === 'update') {
    only(flags, [...ITEM_FLAGS, ...SCHEDULE_FLAGS, 'no-schedule', 'note'], 'update');
    const spec = target(args[0], 'update');
    const body = { ...fieldsFrom(flags), ...scheduleFrom(flags, { update: true }) };
    if (flags.ref !== undefined) body.external_ref = flags.ref === '' ? null : flags.ref;
    addNote(body, flags);
    // --allow without a script: the saved script again, with these permissions.
    const onlyAllow = flags.allow !== undefined && !body.then_action;
    const allow = onlyAllow ? allowList(flags.allow) : null;
    if (!Object.keys(body).length && !onlyAllow) throw new UsageError('update needs at least one field, for example --status review');
    const api = connect(flags, env);
    const id = await resolveId(api, spec);
    if (onlyAllow) {
      const found = await api.get(id);
      const action = found && found.item && found.item.then_action;
      if (!action || action.kind !== 'script') throw new UsageError('--allow needs a task that runs a script (or give --script or --script-file too)');
      body.then_action = { ...action, grant_scopes: allow };
    }
    const item = await api.update(id, body);
    printWarnings(item, printError);
    show(item, `Updated #${item.id} ${oneLine(item.title)} (${STATUS_LABELS[item.status] || item.status})`);
    return EXIT.ok;
  }

  if (command === 'ask' || command === 'report') {
    only(flags, command === 'ask' ? ASK_FLAGS : REPORT_FLAGS, command);
    const spec = target(args[0], command);
    const body = command === 'ask' ? { ask: askFrom(flags) } : { report: reportFrom(flags) };
    const api = connect(flags, env);
    const item = await api.update(await resolveId(api, spec), body);
    // An older main engine ignores the field: say so instead of looking as if it was asked.
    if (!item.pending && !(item.context && item.context[command])) printError(`${name}: the server did not store the ${command}; update T-Agent (on the main engine too)`);
    show(item, `Updated #${item.id} ${oneLine(item.title)} (${STATUS_LABELS[item.status] || item.status})`);
    return EXIT.ok;
  }

  if (Object.prototype.hasOwnProperty.call(STATUS_VERBS, command)) {
    only(flags, ['reason'], command);
    const spec = target(args[0], command);
    const body = { status: STATUS_VERBS[command] };
    if (flags.reason !== undefined) body.attention_reason = flags.reason === '' ? null : flags.reason;
    const api = connect(flags, env);
    const item = await api.update(await resolveId(api, spec), body);
    show(item, `#${item.id} ${oneLine(item.title)}: ${STATUS_LABELS[item.status] || item.status}`);
    return EXIT.ok;
  }

  if (Object.prototype.hasOwnProperty.call(HELPERS, command)) {
    only(flags, command === 'reject' ? ['reason'] : [], command);
    const helper = HELPERS[command];
    const api = connect(flags, env);
    const spec = target(args[0], command);
    const current = spec.ref ? await api.findByRef(spec.ref) : (await api.get(spec.id)).item;
    if (!current) throw notFoundRef(spec.ref);
    if (!helper.from.includes(current.status)) {
      const wanted = helper.from.map(status => STATUS_LABELS[status]).join(' or ');
      throw new client.AttentionClientError('invalid', `#${current.id} is ${STATUS_LABELS[current.status] || current.status}, not ${wanted}: ${command} does not apply`, { status: 400, code: 'WRONG_STATUS' });
    }
    let reason = '';
    if (flags.reason !== undefined) {
      reason = oneLine(flags.reason);
      if (Array.from(reason).length > 480) throw new UsageError('--reason can be at most 480 characters');
    }
    const item = await api.update(current.id, helper.body(reason));
    show(item, `#${item.id} ${oneLine(item.title)}: ${STATUS_LABELS[item.status] || item.status}`);
    return EXIT.ok;
  }

  if (command === 'move') {
    only(flags, ['before', 'after', 'top', 'bottom', 'status', 'reason'], 'move');
    const placements = ['before', 'after', 'top', 'bottom'].filter(name => flags[name] !== undefined);
    if (placements.length !== 1) throw new UsageError('move needs exactly one of --before T, --after T, --top or --bottom');
    const spec = target(args[0], 'move');
    const api = connect(flags, env);
    const body = {};
    const where = placements[0];
    if (where === 'top' || where === 'bottom') body.position = where;
    else body[where] = await resolveId(api, target(flags[where], `--${where}`));
    if (flags.status !== undefined) body.status = statusFlag(flags.status);
    if (flags.reason !== undefined && oneLine(flags.reason)) body.reason = oneLine(flags.reason);
    const result = await api.move(await resolveId(api, spec), body);
    const others = result.items.filter(entry => entry.id !== result.item.id).length;
    show(result, `Moved #${result.item.id} ${oneLine(result.item.title)} (${STATUS_LABELS[result.item.status] || result.item.status})${others ? `; ${others} other task${others === 1 ? '' : 's'} renumbered` : ''}`);
    return EXIT.ok;
  }

  if (command === 'import-tasks-md') {
    only(flags, ['dry-run', 'source'], command);
    if (args.length !== 1) throw new UsageError('import-tasks-md needs the path of a TASKS.md file');
    const source = flags.source === undefined ? importer.SOURCE : String(flags.source).trim();
    if (!/^[A-Za-z0-9._:@-]{1,64}$/.test(source)) throw new UsageError('--source may only contain letters, digits and . _ : @ -');
    let text;
    try { text = fs.readFileSync(args[0], 'utf8'); } catch (error) { throw new UsageError(`Cannot read ${args[0]}: ${error.code || error.message}`); }
    const parsed = importer.parseTasksMd(text);
    if (!parsed.hasHistory && !parsed.rows.length) throw new UsageError(`${args[0]} does not look like a SELF-ATTENTION TASKS.md (no task rows, no "## Status history")`);
    const plan = importer.planImport(parsed, { source });
    if (flags['dry-run']) {
      show({ dry_run: true, file: args[0], rows: plan.entries.map(entry => ({ id: entry.id, ref: entry.ref, status: entry.fields.status, parent: entry.parent, history: entry.history.length, title: entry.fields.title })), skipped: plan.skipped, warnings: plan.warnings }, formatImportPlan(args[0], plan));
      return EXIT.ok;
    }
    const summary = await importer.runImport(connect(flags, env), plan);
    show({ file: args[0], ...summary }, formatImportSummary(args[0], summary));
    return EXIT.ok;
  }

  if (command === 'upsert') {
    only(flags, [...ITEM_FLAGS, 'note'], 'upsert');
    if (!flags.ref) throw new UsageError('upsert needs --ref <ref>');
    if (args.length) throw new UsageError('upsert takes no arguments; give the title with --title');
    const body = { ...fieldsFrom(flags), source: 'cli' };
    addNote(body, flags);
    const result = await connect(flags, env).upsertByRef(flags.ref, body);
    show(result.item, `${result.created ? 'Added' : 'Updated'} #${result.item.id} ${oneLine(result.item.title)} (${STATUS_LABELS[result.item.status] || result.item.status})`);
    return EXIT.ok;
  }

  if (command === 'assignees') {
    only(flags, [], command);
    if (args.length) throw new UsageError('assignees takes no arguments');
    const answer = await connect(flags, env).assignees();
    const lines = answer.assignees.flatMap(entry => [
      `${entry.id}  ${oneLine(entry.name)} (${entry.short})${entry.tags.length ? `  tags: ${entry.tags.map(oneLine).join(', ')}` : ''}  session: ${entry.state}`,
      ...entry.tasks.map(task => `    #${task.id} ${STATUS_LABELS[task.status] || task.status}: ${oneLine(task.title)}`),
    ]);
    if (!lines.length) lines.push('No assignees.');
    show(answer, lines.join('\n'));
    return EXIT.ok;
  }

  if (command === 'send') {
    only(flags, ['to', 'tag', 'into'], command);
    if (!flags.to || args.length !== 1) throw new UsageError('send needs an assignee and the text in quotes: t-attention send --to <name> "<text>"');
    const api = connect(flags, env);
    const body = { to: flags.to, text: args[0] };
    if (flags.tag) body.tag = flags.tag;
    if (flags.into !== undefined) body.into = await resolveId(api, target(flags.into, '--into'));
    const answer = await api.stewardSend(body);
    const where = answer.filed === 'joined' ? `Added to #${answer.item.id}` : `Task #${answer.item.id}`;
    show(answer, `${where} for ${oneLine(answer.assignee.name)}: ${answer.run.state === 'sent' ? 'the session has it' : answer.run.state === 'waiting' ? 'it is sent when the session is free' : `not sent (${answer.run.reason || answer.run.state})`}`);
    return EXIT.ok;
  }

  if (command === 'handout') {
    only(flags, ['to'], command);
    if (!flags.to || args.length !== 1) throw new UsageError('handout needs a task and an assignee: t-attention handout <id> --to <name>');
    const api = connect(flags, env);
    const answer = await api.stewardHandout({ id: await resolveId(api, target(args[0], command)), to: flags.to });
    show(answer, `Handed out #${answer.item.id} ${oneLine(answer.item.title)}`);
    return EXIT.ok;
  }

  // A steward session from before approving was removed may still run these: it is told, and nothing is asked of the server.
  if (command === 'allow' || command === 'leave') throw new UsageError(`${command} is gone: the steward no longer approves permission requests. They go to the person; do nothing about this one.`);

  if (command === 'note') {
    only(flags, [], command);
    if (args.length !== 2) throw new UsageError('note needs a task and the text in quotes: t-attention note <id> "<text>"');
    const api = connect(flags, env);
    const answer = await api.note(await resolveId(api, target(args[0], command)), args[1]);
    show(answer, `Noted on #${answer.item.id} ${oneLine(answer.item.title)}`);
    return EXIT.ok;
  }

  if (command === 'join') {
    only(flags, [], command);
    if (args.length !== 2) throw new UsageError('join needs the task made by the command and the task it continues: t-attention join <id> <into>');
    const api = connect(flags, env);
    const id = await resolveId(api, target(args[0], command));
    const into = await resolveId(api, target(args[1], command));
    const answer = await api.join(id, into);
    show(answer, `Added #${id} to #${answer.item.id} ${oneLine(answer.item.title)}`);
    return EXIT.ok;
  }

  if (command === 'pause' || command === 'resume') {
    only(flags, command === 'pause' ? ['reason'] : [], command);
    const api = connect(flags, env);
    const id = await resolveId(api, target(args[0], command));
    const answer = await (command === 'pause' ? api.pause(id, flags.reason === undefined ? {} : { reason: oneLine(flags.reason) }) : api.resume(id));
    const item = (answer && answer.item) || answer;
    show(answer, `${command === 'pause' ? 'Paused' : 'Resumed'} #${item.id} ${oneLine(item.title)}${scheduleLine(item) ? `\n  ${scheduleLine(item)}` : ''}`);
    return EXIT.ok;
  }

  if (command === 'run-now' || command === 'run') {
    only(flags, [], command);
    const api = connect(flags, env);
    const id = await resolveId(api, target(args[0], command));
    const answer = await api.runNow(id);
    const item = (answer && answer.item) || answer;
    show(answer, `Ran #${item.id} ${oneLine(item.title)} now (${STATUS_LABELS[item.status] || item.status})${scheduleLine(item) ? `\n  ${scheduleLine(item)}` : ''}${item.attention_reason && item.status === 'waiting_user' ? `\n  ${oneLine(item.attention_reason)}` : ''}`);
    return EXIT.ok;
  }

  if (command === 'runs') {
    only(flags, ['limit', 'before', 'failed'], command);
    if (args.length !== 1) throw new UsageError('runs needs a task id or ref:<ref>');
    const api = connect(flags, env);
    const id = await resolveId(api, target(args[0], command));
    const query = {};
    if (flags.limit !== undefined) query.limit = String(flags.limit);
    if (flags.before !== undefined) query.before = String(flags.before);
    if (flags.failed) query.outcome = 'failed';
    const answer = await api.runs(id, query);
    const runs = (answer && Array.isArray(answer.runs)) ? answer.runs : [];
    const lines = runs.map(runLine);
    if (answer && answer.has_more && runs.length) lines.push(`More: t-attention runs ${id}${flags.failed ? ' --failed' : ''} --before ${runs[runs.length - 1].id}`);
    show(answer, runs.length ? lines.join('\n') : `No runs of #${id} yet`);
    return EXIT.ok;
  }

  if (command === 'log') {
    only(flags, [], command);
    if (args.length !== 2 || !/^\d+$/.test(args[1])) throw new UsageError('log needs a task id or ref:<ref> and a run id');
    const api = connect(flags, env);
    const id = await resolveId(api, target(args[0], command));
    const answer = await api.runLog(id, Number(args[1]));
    show(answer, `${String(answer.log || '').replace(/\n$/, '')}${answer.truncated ? `\n(${answer.bytes} bytes, the middle left out)` : ''}`);
    return EXIT.ok;
  }

  if (command === 'preview') {
    only(flags, WHEN_FLAGS, 'preview');
    if (args.length) throw new UsageError('preview takes no arguments: give the schedule with --at or --every and --time');
    const { schedule } = scheduleFrom(flags);
    if (!schedule) throw new UsageError('preview needs --at <date and time> or --every <rule> --time HH:MM');
    const answer = await connect(flags, env).previewSchedule(schedule);
    if (answer && answer.error) throw new client.AttentionClientError('invalid', answer.error, { status: 400, code: 'VALIDATION_FAILED', body: answer });
    const next = (answer && Array.isArray(answer.next) ? answer.next : []).map(shortTime).filter(Boolean);
    show(answer, [answer.text || '', next.length ? `Next: ${next.join(', ')}` : 'Nothing left to run'].filter(Boolean).join('\n'));
    return EXIT.ok;
  }

  if (command === 'rm' || command === 'delete') {
    only(flags, [], command);
    const api = connect(flags, env);
    const id = await resolveId(api, target(args[0], command));
    await api.remove(id);
    show({ deleted: id }, `Deleted #${id}`);
    return EXIT.ok;
  }

  if (command === 'login') {
    only(flags, ['no-check', 'no-hooks'], 'login');
    const config = resolveConfigOf(flags, env);
    if (!config.url || !config.token) throw new UsageError('login needs --url <server> and --token <token>');
    const url = client.normalizeUrl(config.url);
    if (!url) throw new UsageError(`The server URL is not a valid http(s) URL: ${config.url}`);
    if (!flags['no-check']) {
      await client.createClient({ url, token: config.token, timeoutMs: timeoutOf(flags) }).list({ limit: 1 });
    }
    const file = writeConfigOf({ url, token: config.token }, env);
    const hooks = syncHooks(flags, env);
    const result = { config: file, url, checked: !flags['no-check'], claude_hook: hooks.pointer, hooks: hooks.result };
    show(result, [
      `Saved ${file} (mode 600)`,
      `Server: ${url}${flags['no-check'] ? ' (not tested)' : ' (token works)'}`,
      ...hooks.lines,
    ].join('\n'));
    return EXIT.ok;
  }

  if (command === 'pair') {
    only(flags, ['name', 'no-hooks'], 'pair');
    if (flags.token !== undefined) throw new UsageError('pair takes no --token: the pairing code gives one');
    const code = String(args[0] || '').replace(/[\s-]/g, '');
    if (!/^\d{6}$/.test(code)) throw new UsageError('pair needs the 6-digit code from the page: t-attention pair 123456 --url <server>');
    const url = client.normalizeUrl(flags.url || '');
    if (!url) throw new UsageError(flags.url ? `The server URL is not a valid http(s) URL: ${flags.url}` : 'pair needs --url <server> (the address of the page that shows the code)');
    const name = flags.name !== undefined ? oneLine(flags.name) : os.hostname();
    const claimed = await claimPairing(url, { code, name }, timeoutOf(flags));
    // The address given here reached the server, so it is the one saved.
    await client.createClient({ url, token: claimed.token, timeoutMs: timeoutOf(flags) }).list({ limit: 1 });
    const file = writeConfigOf({ url, token: claimed.token }, env);
    const hooks = syncHooks(flags, env);
    const result = { config: file, url, token_name: claimed.name || null, claude_hook: hooks.pointer, hooks: hooks.result };
    show(result, [
      `Paired: this machine has the token "${claimed.name || 'claude listener'}" (revoke it under Settings -> Account and security -> CLI tokens)`,
      `Saved ${file} (mode 600)`,
      `Server: ${url} (token works)`,
      ...hooks.lines,
    ].join('\n'));
    return EXIT.ok;
  }

  if (command === 'plugins') {
    if (args.length && MARKET_COMMANDS.has(args[0])) return marketCommand(args[0], args.slice(1), flags, env, { json, print, printError, ask });
    only(flags, [], 'plugins');
    if (args.length) throw new UsageError(`Unknown plugins command: ${args[0]} (search, install, update, remove, link, unlink)`);
    return pluginsCommand(flags, env, { json, print, printError });
  }

  throw new UsageError(`Unknown command: ${command} (t-attention --help)`);
}

// ---------- import ----------
function importLines(skipped, warnings) {
  const out = [];
  if (skipped.length) out.push('', 'Skipped', ...skipped.map(entry => clip(`  ${entry.id}: ${oneLine(entry.reason)}`, width())));
  if (warnings.length) out.push('', 'Warnings', ...warnings.map(text => clip(`  ${oneLine(text)}`, width())));
  return out;
}

function formatImportPlan(file, plan) {
  const cols = width();
  const out = [`Dry run, nothing was sent: ${plan.entries.length} task${plan.entries.length === 1 ? '' : 's'} from ${file}`];
  for (const entry of plan.entries) {
    const facts = [entry.fields.status, entry.parent ? `under ${entry.parent}` : '', entry.history.length ? `${entry.history.length} history` : ''].filter(Boolean).join(', ');
    out.push(clip(`  ${entry.id} -> ${entry.ref} (${facts}) ${oneLine(entry.fields.title)}`, cols));
  }
  out.push(...importLines(plan.skipped, plan.warnings));
  return out.join('\n');
}

function formatImportSummary(file, summary) {
  const cols = width();
  const out = [`Imported ${file}: ${summary.created} created, ${summary.updated} updated, ${summary.skipped.length} skipped, ${summary.notes} history note${summary.notes === 1 ? '' : 's'}`];
  for (const row of summary.rows) {
    out.push(clip(`  ${row.id} -> #${row.item_id} ${STATUS_LABELS[row.status] || row.status}${row.parent_id ? ` (under #${row.parent_id})` : ''} ${oneLine(row.title)}`, cols));
  }
  out.push(...importLines(summary.skipped, summary.warnings));
  return out.join('\n');
}

// ---------- plugins ----------
// This machine (where the CLI runs; it may not be the server's machine): each listener of this install, checked like the server does.
function localPlugins(env, serverUrl) {
  const home = homeDirOf(env);
  const dataDir = dataDirOf(env);
  const listeners = pluginsLocal.readListeners().map(listener => {
    const check = listener.error ? { hookPath: false, loggedIn: false, toolHooks: null } : pluginsLocal.checkListener(listener.name, { dataDir, home });
    const hints = [];
    if (!listener.error && (!check.hookPath || !check.loggedIn)) hints.push(`run: t-attention login --url ${serverUrl || '<server>'} --token <token>`);
    if (!listener.error && check.toolHooks === false) hints.push('run ta once to sync the hooks');
    return { name: listener.name, version: listener.version, error: listener.error, ...check, hints };
  });
  return { dataDir, listeners };
}

const yesNo = (value, yes, no) => (value === true ? yes : value === false ? no : null);

function listenerLine(listener, now) {
  if (listener.error) return `  ${listener.name} ${listener.version || '?'}  broken: ${oneLine(listener.error)}`;
  const state = listener.local || {};
  const parts = [state.hookPath && state.loggedIn ? 'installed here' : 'not installed here', yesNo(state.toolHooks, 'hooks synced', 'hooks not synced')];
  parts.push(`${state.itemCount || 0} open`);
  if (state.lastEventAt) parts.push(`last ${ago(state.lastEventAt, now)}`);
  return `  ${listener.name} ${listener.version || '?'}  ${parts.filter(Boolean).join(' \u00b7 ')}`;
}

function notifierLine(notifier) {
  const head = `  ${notifier.name} ${notifier.version || '?'}  `;
  if (!notifier.loaded) return `${head}failed to load: ${oneLine(notifier.error || 'unknown error')}`;
  const modes = Object.entries(notifier.statuses || {}).map(([status, mode]) => `${status}: ${mode}`).join(', ');
  const parts = [notifier.enabled === false ? 'disabled' : null, yesNo(notifier.configured, 'configured', 'not configured'), modes || 'no statuses notified'];
  if (notifier.error) parts.push(oneLine(notifier.error));
  const lines = [head + parts.filter(Boolean).join(' \u00b7 ')];
  if (notifier.summary) lines.push(`    ${clip(oneLine(notifier.summary), width() - 4)}`);
  return lines.join('\n');
}

function formatPlugins(server, localState, now = Date.now()) {
  const out = [];
  if (server) {
    const listeners = Array.isArray(server.listeners) ? server.listeners : [];
    const notifiers = Array.isArray(server.notifiers) ? server.notifiers : [];
    out.push('Listeners', ...(listeners.length ? listeners.map(item => listenerLine(item, now)) : ['  none']));
    out.push('', 'Notifiers', ...(notifiers.length ? notifiers.map(notifierLine) : ['  none']));
    out.push('');
  }
  out.push('This machine:');
  if (!localState.listeners.length) out.push('  no listeners in this install');
  for (const listener of localState.listeners) {
    if (listener.error) { out.push(`  ${listener.name}  broken: ${oneLine(listener.error)}`); continue; }
    const parts = [listener.hookPath ? 'hook path set' : 'no hook path', listener.loggedIn ? 'logged in' : 'not logged in', yesNo(listener.toolHooks, 'hooks synced', 'hooks not synced')];
    out.push(`  ${listener.name}  ${parts.filter(Boolean).join(' \u00b7 ')}`);
    for (const hint of listener.hints) out.push(`    ${hint}`);
  }
  return out.join('\n');
}

// The server part needs the config and the network; the local part always runs. Without the server: exit 4 (2 for a refused token).
async function pluginsCommand(flags, env, { json, print, printError }) {
  const config = resolveConfigOf(flags, env);
  const serverUrl = client.normalizeUrl(config.url) || '';
  const localState = localPlugins(env, serverUrl);
  let server = null;
  let failure = null;
  try {
    if (!config.url || !config.token) throw new client.AttentionClientError('config', 'Not logged in: run t-attention login --url <server> --token <token>');
    server = (await connect(flags, env).request('GET', '/plugins')).body;
  } catch (error) {
    failure = error;
  }
  const code = !failure ? EXIT.ok : failure.kind === 'auth' ? EXIT.auth : failure instanceof UsageError ? EXIT.usage : EXIT.server;
  if (json) {
    print(JSON.stringify({ server, local: localState, ...(failure ? { error: failure.message } : {}) }, null, 2));
  } else {
    print(formatPlugins(server, localState));
    if (failure) {
      const older = failure.kind === 'not_found' ? ' (the server may be older than this CLI)' : '';
      printError(`t-attention: the server part is not shown: ${failure.message}${older}`);
    }
  }
  return code;
}

// ---------- plugins marketplace (/api/attention/market; a token with "Can manage plugins") ----------
const MARKET_COMMANDS = new Set(['search', 'install', 'install-vscode', 'update', 'remove', 'link', 'unlink']);

function marketClient(flags, env) {
  const config = resolveConfigOf(flags, env);
  if (!config.url || !config.token) throw new client.AttentionClientError('config', 'Not logged in: run t-attention login --url <server> --token <token>');
  if (!client.normalizeUrl(config.url)) throw new UsageError(`The server URL is not a valid http(s) URL: ${config.url}`);
  return client.createClient({ url: config.url, token: config.token, timeoutMs: flags.timeout === undefined ? MARKET_TIMEOUT_MS : timeoutOf(flags) });
}

const isGitUrl = text => /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^git@/.test(text);
const sizeText = bytes => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KiB` : `${bytes} B`);

function marketLine(entry) {
  const state = entry.builtIn ? 'built in' : entry.updateAvailable ? 'update available' : entry.installed ? 'installed' : null;
  const head = `  ${entry.name} ${entry.version || ''}`.trimEnd();
  const lines = [`${head}  ${[entry.kind, state].filter(Boolean).join(' \u00b7 ')}`];
  if (entry.description) lines.push(`    ${clip(oneLine(entry.description), width() - 4)}`);
  return lines.join('\n');
}

function formatPreview(preview) {
  const source = preview.source || {};
  const out = [
    `${preview.name} ${preview.manifest && preview.manifest.version ? preview.manifest.version : ''} (${preview.kind})`.replace('  ', ' '),
    `  ${clip(oneLine((preview.manifest && preview.manifest.description) || ''), width() - 2)}`,
    `Source:  ${source.url}${source.ref ? ` #${source.ref}` : ''}${source.path ? ` :${source.path}` : ''}`,
    `Commit:  ${preview.shortCommit} (pinned)`,
    `Files:   ${preview.files.count}, ${sizeText(preview.files.totalBytes)}`,
  ];
  if (preview.events && preview.events.length) out.push(`Events:  ${preview.events.join(', ')}`);
  if (preview.config && preview.config.length) out.push(`Settings: ${preview.config.map(field => field.label).join(', ')}`);
  if (preview.dependencies && preview.dependencies.length) out.push(`Dependencies (not installed): ${preview.dependencies.join(', ')}`);
  if (preview.update) out.push(`Update:  ${preview.update.from.version || '?'} -> ${preview.update.to.version || '?'}, ${preview.update.filesChanged} file${preview.update.filesChanged === 1 ? '' : 's'} changed`);
  for (const warning of preview.warnings || []) out.push(`Warning: ${warning}`);
  out.push('A plugin runs code on the server; install only plugins you trust.');
  return out.join('\n');
}

// Prepare -> preview -> y/N (or --yes) -> install. Returns the installed plugin, or null when the user said no.
async function prepareAndInstall(api, body, flags, { json, print, printError, ask }) {
  const preview = (await api.request('POST', '/market/prepare', { body })).body;
  if (!json) print(formatPreview(preview));
  if (!flags.yes) {
    const ok = await ask(`Install ${preview.name} at ${preview.shortCommit}? [y/N] `);
    if (!ok) { if (json) print(JSON.stringify({ installed: false, preview }, null, 2)); else printError('Not installed.'); return null; }
  }
  const result = (await api.request('POST', '/market/install', { body: { prepareId: preview.prepareId, confirm: true } })).body;
  if (json) print(JSON.stringify({ installed: true, preview, plugin: result.plugin }, null, 2));
  else print(`${preview.update ? 'Updated' : 'Installed'} ${preview.name} ${preview.manifest.version} (${preview.shortCommit})`);
  return result.plugin;
}

async function marketCommand(sub, args, flags, env, io) {
  const { json, print } = io;
  const show = (value, human) => print(json ? JSON.stringify(value, null, 2) : human);
  if (sub === 'search') {
    only(flags, ['kind'], 'plugins search');
    if (flags.kind !== undefined && !['listener', 'notifier', 'vscode'].includes(flags.kind)) throw new UsageError('--kind must be listener, notifier or vscode');
    const result = (await marketClient(flags, env).request('GET', '/market', { query: { q: args.join(' ').trim(), kind: flags.kind } })).body;
    if (json) { print(JSON.stringify(result, null, 2)); return EXIT.ok; }
    const plugins = Array.isArray(result.plugins) ? result.plugins : [];
    print(plugins.length ? plugins.map(marketLine).join('\n') : 'No plugins found.');
    for (const source of result.sources || []) {
      if (source.error) io.printError(`t-attention: index ${source.url}: ${source.error}${source.stale ? ' (showing the saved copy)' : ''}`);
    }
    return EXIT.ok;
  }
  if (sub === 'install') {
    only(flags, ['yes'], 'plugins install');
    if (args.length !== 1) throw new UsageError('plugins install needs one plugin name or Git URL');
    const target = args[0];
    const body = isGitUrl(target) ? { source: target } : { source: { name: target } };
    await prepareAndInstall(marketClient(flags, env), body, flags, io);
    return EXIT.ok;
  }
  if (sub === 'install-vscode') {
    only(flags, ['target'], 'plugins install-vscode');
    if (args.length !== 1) throw new UsageError('plugins install-vscode needs one plugin name');
    if (flags.target !== undefined && !['desktop', 'both'].includes(flags.target)) throw new UsageError('--target must be desktop (VS Code in the browser was removed)');
    const api = marketClient(flags, env);
    const route = `/market/plugins/${encodeURIComponent(args[0])}/vscode`;
    const result = (await api.request('POST', route, { body: flags.target ? { target: flags.target } : {} })).body;
    const lines = (result.results || []).map(item => `${item.target}: ${item.ok ? `installed${item.version ? ` ${item.version}` : ''}` : `failed (${item.error}${item.detail ? `: ${item.detail}` : ''})`}`);
    show(result, `Installed ${result.extension.id} ${result.extension.version} into VS Code\n${lines.join('\n')}`);
    return EXIT.ok;
  }
  if (sub === 'update') {
    only(flags, ['yes'], 'plugins update');
    if (args.length > 1) throw new UsageError('plugins update takes at most one name');
    const api = marketClient(flags, env);
    const { updates = [] } = (await api.request('GET', '/market/updates')).body || {};
    const wanted = args[0];
    if (wanted && !updates.some(item => item.name === wanted)) throw new client.AttentionClientError('not_found', `${wanted} is not installed from the marketplace or Git`, { status: 404 });
    const due = updates.filter(item => item.updateAvailable && (!wanted || item.name === wanted));
    for (const item of updates.filter(entry => entry.error && (!wanted || entry.name === wanted))) io.printError(`t-attention: ${item.name}: ${item.error}`);
    if (!due.length) { show({ updates, updated: [] }, wanted ? `${wanted} is up to date.` : 'Everything is up to date.'); return EXIT.ok; }
    const updated = [];
    for (const item of due) {
      const plugin = await prepareAndInstall(api, { update: item.name }, flags, { ...io, json: false, print: json ? () => {} : print });
      if (plugin) updated.push(item.name);
    }
    if (json) print(JSON.stringify({ updates, updated }, null, 2));
    return EXIT.ok;
  }
  if (sub === 'remove') {
    only(flags, ['purge'], 'plugins remove');
    if (args.length !== 1) throw new UsageError('plugins remove needs one plugin name');
    const result = (await marketClient(flags, env).request('DELETE', `/market/plugins/${encodeURIComponent(args[0])}`, { query: { purge: flags.purge ? 1 : undefined } })).body;
    show(result, `Removed ${result.name}${result.purged ? ' and its settings' : ''}`);
    return EXIT.ok;
  }
  if (sub === 'link') {
    only(flags, [], 'plugins link');
    if (args.length !== 1) throw new UsageError('plugins link needs the path of a local plugin folder');
    const result = (await marketClient(flags, env).request('POST', '/market/link', { body: { path: path.resolve(args[0]) } })).body;
    show(result, `Linked ${result.plugin.name} (${result.plugin.kind}, dev) from ${result.plugin.folder}`);
    return EXIT.ok;
  }
  // unlink
  only(flags, [], 'plugins unlink');
  if (args.length !== 1) throw new UsageError('plugins unlink needs one plugin name');
  const result = (await marketClient(flags, env).request('DELETE', `/market/link/${encodeURIComponent(args[0])}`)).body;
  show(result, `Unlinked ${result.name}`);
  return EXIT.ok;
}

// y/N from stdin: true only for y or yes. No terminal input (closed stdin) is a no.
function defaultAsk(question) {
  return new Promise(resolve => {
    process.stderr.write(question);
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    let answered = false;
    rl.once('line', line => { answered = true; rl.close(); resolve(/^\s*y(?:es)?\s*$/i.test(line)); });
    rl.once('close', () => { if (!answered) resolve(false); });
  });
}

// After login / pair: the hook path and the Claude Code hooks (lib/listener-install.js), or only the hook path with --no-hooks.
// The hooks go into the terminal user's managed Claude home (the one the sessions use); a settings file that cannot be
// merged is left alone and reported, and the login itself has succeeded.
function syncHooks(flags, env) {
  if (flags['no-hooks']) {
    const pointer = writeHookPointer(env);
    return { pointer, result: null, lines: [pointer ? `Claude listener: ${LISTENER_HOOK}` : 'Claude listener: could not record its path', 'Claude Code hooks: skipped (--no-hooks)'] };
  }
  const home = homeDirOf(env);
  try {
    const result = listenerInstall.installClaudeHooks({ dataDir: dataDirOf(env), home, hookPath: LISTENER_HOOK });
    const what = !result.changed ? 'already in place'
      : [result.added ? `added ${result.added} ${result.added === 1 ? 'entry' : 'entries'}` : '', result.updated ? `updated ${result.updated}` : ''].filter(Boolean).join(', ');
    const lines = [`Claude listener: ${LISTENER_HOOK}`, `Claude Code hooks: ${what} in ${result.settingsFile}`];
    if (result.backup) lines.push(`  a copy of the file before the change: ${result.backup}`);
    return { pointer: result.pathFile, result: { settings: result.settingsFile, changed: result.changed, added: result.added, updated: result.updated, backup: result.backup }, lines };
  } catch (error) {
    const pointer = writeHookPointer(env);
    return { pointer, result: { error: error.message }, lines: [pointer ? `Claude listener: ${LISTENER_HOOK}` : 'Claude listener: could not record its path', `Claude Code hooks: not changed: ${error.message}`] };
  }
}

// POST <url>/api/attention/pairing/claim { code, name } -> { url, token, name }. No token is sent: the code is the credential.
function claimPairing(url, body, timeoutMs) {
  const target = new URL(`${url}${client.API_BASE}/pairing/claim`);
  const payload = Buffer.from(JSON.stringify(body));
  const transport = target.protocol === 'https:' ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = transport.request(target, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': payload.length } }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => { size += chunk.length; if (size > 65536) req.destroy(); else chunks.push(chunk); });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { parsed = null; }
        if (res.statusCode === 201 && parsed && typeof parsed.token === 'string') return resolve(parsed);
        const message = parsed && typeof parsed.message === 'string' ? parsed.message : `The server answered HTTP ${res.statusCode}${res.statusCode === 404 ? ' (it may be older than this CLI, or the URL is wrong)' : ''}`;
        const kind = res.statusCode === 400 ? 'invalid' : res.statusCode === 404 ? 'not_found' : 'server';
        return reject(new client.AttentionClientError(kind, message, { status: res.statusCode, code: parsed && parsed.error }));
      });
      res.on('error', error => reject(new client.AttentionClientError('network', `Network error: ${error.message}`)));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new client.AttentionClientError('timeout', `The server did not answer within ${Math.round(timeoutMs / 100) / 10} s`)));
    req.on('error', error => reject(error instanceof client.AttentionClientError ? error : new client.AttentionClientError('network', `Cannot reach the server: ${error.code || error.message}`)));
    req.end(payload);
  });
}

// The Claude Code hook in rules/claude/settings.json is the same on every machine; it finds this install's hook
// script through <data folder>/listeners/claude-hook.path, written here.
function writeHookPointer(env) {
  try {
    const dir = path.join(dataDirOf(env), 'listeners');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'claude-hook.path');
    fs.writeFileSync(file, `${LISTENER_HOOK}\n`, { mode: 0o600 });
    return file;
  } catch {
    return null;
  }
}

function exitFor(error) {
  if (error instanceof UsageError) return EXIT.usage;
  switch (error && error.kind) {
    case 'config': case 'auth': return EXIT.auth;
    case 'not_found': return EXIT.notFound;
    case 'invalid': case 'conflict': return EXIT.usage;
    case 'server': case 'network': case 'timeout': return EXIT.server;
    default: return EXIT.server;
  }
}

async function main(argv = process.argv.slice(2), options = {}) {
  const print = options.print || (text => process.stdout.write(`${text}\n`));
  const printError = options.printError || (text => process.stderr.write(`${text}\n`));
  // options.name: the name the person typed (`tcli attention`), used in help, hints and error messages instead of t-attention.
  const name = options.name || 't-attention';
  const named = name === 't-attention' ? printError : text => printError(String(text).replace(/\bt-attention\b/g, name));
  const json = argv.includes('--json');
  try {
    return await run(argv, { env: options.env || process.env, print, printError: named, ask: options.ask || defaultAsk, name });
  } catch (error) {
    const code = exitFor(error);
    if (json) {
      printError(JSON.stringify({ error: (error && error.code) || (error instanceof UsageError ? 'USAGE' : String((error && error.kind) || 'ERROR').toUpperCase()), message: error.message, exit: code }));
    } else {
      let message = error.message;
      if (error && error.kind === 'auth' && error.status === 401) {
        // A token from a T-Agent terminal (TA_ATTENTION_TOKEN) lives only as long as its terminal and the server process: a job started there that
        // outlives them keeps a dead token ("Tokens and security" in docs/design/architecture-features-and-page.md).
        const env = options.env || process.env;
        const fromTerminal = env.TA_ATTENTION_TOKEN && !argv.some(arg => arg === '--token' || arg.startsWith('--token='));
        message = fromTerminal
          ? `${message} (this terminal's token ends with its terminal and with a T-Agent restart: open a new terminal, or give a background job a CLI token from Settings -> Account and security with t-attention login)`
          : `${message} (check the token: t-attention login)`;
      } else if (error && error.kind === 'auth' && error.status && error.status !== 403) message = `${message} (check the token: t-attention login)`;
      if (error && error.kind === 'conflict' && error.body && error.body.id) message = `${message} (#${error.body.id})`;
      if (error && error.kind === 'conflict' && error.body && Array.isArray(error.body.children)) message = `${message} (subtasks: ${error.body.children.map(id => `#${id}`).join(', ')})`;
      named(`t-attention: ${message}`);
      if (error instanceof UsageError) named('Run t-attention --help for usage.');
    }
    return code;
  }
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; });
}

module.exports = { main, helpText, parseArgs, formatList, formatItem, formatTree, treeGroups, formatPlugins, normalizeStatus, EXIT };
