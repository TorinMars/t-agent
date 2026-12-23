'use strict';
// `tcli session ...`: an agent session lists the person's sessions (this engine and the linked engines that are online) and sends one of them a message,
// opening it when it is not running, through the relay /api/tcli/sessions (routes/tcli-session.js, services/session-messages.js). Wired into scripts/tcli.js with
// one GROUPS.session line; it gets the shared helpers from there. See "tcli session" in docs/design/tcli.md. Node built-ins only.
const fs = require('node:fs');
const path = require('node:path');

const TEXT_MAX = 4000;
const STDIN_MAX = 64 * 1024;
const WAIT_DEFAULT = 10;
const WAIT_MAX = 240;
const POLL_S = 20;
const FIRST_POLL_S = 2; // a message that is typed at once is answered before any waiting line is printed
// Exit codes of this group (the first five are those of every group).
const CODES = { ok: 0, usage: 1, auth: 2, notFound: 3, server: 4, notNow: 5, refused: 6, limited: 7, cancelled: 130 };

const HELP = `tcli session: send a message to another session
of the user (an agent conversation in a T-Agent
terminal, on this computer or a linked engine),
opening it first when it is not running

Usage
  tcli session list [--task T] [--engine E]
                    [--all] [--json]
  tcli session send <target> <text...>
  tcli session send <target> -   (text on stdin)
  tcli session send <target> --file F
  tcli session new <task> [--title T] [--shell]
  tcli session open <task>:<terminal>
  tcli session rename <task>:<terminal> <name>
  tcli session stop <task>:<terminal>
  tcli session view <task>:<terminal>
                    terminal|chat [--force]
  (new, open, rename, stop, view: this engine
  only; stopping a running session asks the
  user)

View
  A Claude session runs as a terminal or as a
  chat, on every device. view switches it; only
  when the user asked. A session that works or
  waits for an answer is refused (exit 1)
  without --force; --force cuts that turn off,
  and it is told to continue. Messages that
  waited in a chat are printed, not sent. Your
  own session is refused.

Targets
  12:t-abc         task id : terminal id, here
  K01/12:t-abc     on the linked engine K01
  "Build server"   a task title: its agent session
  "Build server / Fix tests"
                   task title / terminal title
  "Fix tests"      a terminal title
  Titles are compared whole, any case. Several
  matches: exit 3 with the candidates and their
  ids; then send to an id. Your own session is
  refused. Ids come from tcli session list.

send options
  --wait MIN       wait for a busy session, 0 to
                   240 minutes (default 10; 0:
                   fail at once when it is busy)
  --no-open        fail when the session is not
                   running, instead of opening it
  --shell          allow a plain shell target:
                   the text runs as a command line
  --plain          leave out the origin line
  --file F         read the text from F (- stdin)
  --json           print the result as JSON

The text is at most ${TEXT_MAX} characters with
the origin line. Several lines are sent as one
message, as if pasted.

Opening
  idle      the text is typed and sent at once.
  busy      it waits until the session is idle
            (--wait). Typed only when idle.
            A Claude that starts or shows a
            question is not idle (NOT_READY).
  stopped   an agent session is started again;
            it resumes its conversation.
  deleted   a new terminal in the same task
            continues the saved conversation;
            when the conversation is gone, a new
            one starts with a note in front.
  A session that was just opened gets up to 3
  minutes to get ready, even with --wait 0.
  An archived or deleted task is never opened
  or made again: exit 6 or 3.

The origin line
  Without --plain the message starts with one
  line: [Message via tcli from "<task> /
  <terminal>" (<engine>/<task>:<terminal>) ...],
  so the agent there knows who wrote and how to
  answer. A shell target gets no origin line.

Rules
  Send only what the user asked for or what the
  work needs; never secrets. A plain shell runs
  the text as a command: use --shell only when
  the user asked for that command there.
  A sender may send 10 messages a minute, 60 an
  hour, and 20 an hour to one session (exit 7).
  Do not answer an answer in a loop: when the
  exchange is done, stop.
  The command waits until the message is typed.
  Ctrl-C (or the end of the command) before
  that cancels it: then nothing is sent. Keep
  --wait within your tool's time limit, or run
  the command in the background.
  The message is noted on the T-Attention task
  of the target conversation when it has one.

Examples
  tcli session list
  tcli session send "Build server" "The API
    changed: rebase on main before you push."
  tcli session send K01/12:t-abc --file note.md
    --wait 30

Exit codes
  0    sent
  1    wrong usage: fix the command once
  2    not in a T-Agent terminal, or refused
  3    no such session, or several match
  4    T-Agent or the engine cannot be reached
  5    not sent: still busy after --wait, or not
       running with --no-open: tell the user or
       try later
  6    refused: your own session, a shell without
       --shell, or an archived task
  7    too many messages: wait as the message
       says; do not loop
  130  cancelled: nothing was sent
`;

const STATE_TEXT = { idle: 'idle', busy: 'busy', stopped: 'stopped' };
const REASONS = {
  busy: ['The session is busy and --wait is 0: the message was not sent', CODES.notNow],
  busy_timeout: ['The session stayed busy: the message was not sent. Try later or with a longer --wait', CODES.notNow],
  not_ready: ['Claude in that session is not ready for input (it is starting or shows a question): the message was not sent', CODES.notNow],
  not_open: ['The session is not running and --no-open was given: the message was not sent', CODES.notNow],
  not_running: ['The session is not running and could not be started: the message was not sent', CODES.notNow],
  not_found: ['The session is gone and its conversation is not known: the message was not sent', CODES.notFound],
  task_gone: ['The task is gone: the message was not sent', CODES.notFound],
  task_archived: ['The task is archived: the message was not sent. Restore the task first', CODES.refused],
  send_failed: ['The text could not be typed into the session', CODES.server],
  open_failed: ['The session could not be opened', CODES.server],
  unreachable: ['The engine of the session cannot be reached: the message was not sent', CODES.server],
  cancelled: ['Cancelled: the message was not sent', CODES.cancelled],
};
const CODE_EXITS = {
  SESSION_SELF: CODES.refused, SESSION_SHELL: CODES.refused, SESSION_TASK_ARCHIVED: CODES.refused, SESSION_RATE_LIMITED: CODES.limited,
  SESSION_NOT_FOUND: CODES.notFound, SESSION_AMBIGUOUS: CODES.notFound, ENGINE_NOT_FOUND: CODES.notFound, ENGINE_AMBIGUOUS: CODES.notFound,
  ENGINE_OFFLINE: CODES.server, ENGINE_NEEDS_UPDATE: CODES.server, ENGINE_UNAUTHORIZED: CODES.server, RUN_NOT_FOUND: CODES.server,
  TEXT_REQUIRED: CODES.usage, TEXT_TOO_LONG: CODES.usage, INVALID_WAIT: CODES.usage, INVALID_TARGET: CODES.usage,
};

const clock = iso => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? '?' : `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; };
function ago(iso, nowMs) {
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  if (ms < 60_000) return 'just now';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} h ago`;
  return `${Math.floor(ms / 86_400_000)} d ago`;
}
const where = view => `${view.target.engine}/${view.target.task_title || `task ${view.target.task_id}`} / ${view.target.title || view.target.terminal_id}`;

function formatList(answer, nowMs = Date.now()) {
  const lines = [];
  for (const entry of answer.sessions || []) {
    const state = entry.state === 'deleted' ? (entry.resumable ? 'deleted, can resume' : 'deleted') : STATE_TEXT[entry.state] || entry.state;
    const marks = [entry.agent, entry.task_archived ? 'archived task' : '', entry.self ? 'this session' : '', entry.last_activity ? ago(entry.last_activity, nowMs) : ''].filter(Boolean);
    lines.push(`${entry.target}  ${state}  ${marks.join(', ')}`);
    lines.push(`  ${entry.task_title || `task ${entry.task_id}`} / ${entry.title || entry.terminal_id}`);
  }
  if (!lines.length) lines.push('No sessions');
  for (const engine of answer.engines || []) if (engine.error) lines.push(`Not listed: ${engine.message || `${engine.name} cannot be reached`} (${engine.error})`);
  return lines.join('\n');
}

function sentLines(view) {
  const lines = [`Sent to ${where(view)} (${view.target.task_id}:${view.terminal_id})`];
  if (view.rebound && view.resumed) lines.push(`Its terminal was deleted: the conversation continues in a new terminal, ${view.terminal_id}.`);
  else if (view.rebound) lines.push(`Its terminal was deleted and its conversation is gone: a new conversation was started in terminal ${view.terminal_id}, with a note in front.`);
  else if (view.started) lines.push('It was not running: it was opened again and resumed its conversation.');
  return lines.join('\n');
}

function createSessionGroup({ parseArgs, callJson, CliError, usage, EXIT }) {
  // An HTTP error with the exit code of this group.
  const remap = error => {
    if (error instanceof CliError && error.body && CODE_EXITS[error.body.error] !== undefined) error.exit = CODE_EXITS[error.body.error];
    return error;
  };

  async function readText({ flags, words, stdin, cwd }) {
    const sources = [words.length && !(words.length === 1 && words[0] === '-') ? 'args' : null, words.length === 1 && words[0] === '-' ? 'stdin' : null, flags.file !== undefined ? 'file' : null].filter(Boolean);
    if (sources.length > 1) throw usage('Give the text once: as arguments, with -, or with --file');
    if (!sources.length) throw usage('Usage: tcli session send <target> <text...> (or - for stdin, or --file F)');
    let text;
    if (sources[0] === 'args') text = words.join(' ');
    else if (sources[0] === 'stdin' || flags.file === '-') text = await readStdin(stdin);
    else {
      const file = path.resolve(cwd, flags.file);
      let stat;
      try { stat = fs.statSync(file); } catch { throw usage(`${file} does not exist`); }
      if (!stat.isFile()) throw usage(`${file} is not a file`);
      if (stat.size > STDIN_MAX) throw usage(`The message is longer than ${TEXT_MAX} characters; shorten it`);
      text = fs.readFileSync(file, 'utf8');
    }
    text = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    if (!text.trim()) throw usage('The message is empty');
    if (text.length > TEXT_MAX) throw usage(`The message is ${text.length} characters; at most ${TEXT_MAX}`);
    return text;
  }
  function readStdin(stdin) {
    return new Promise((resolve, reject) => {
      if (!stdin || stdin.isTTY) { reject(usage('Nothing to read: pipe the text in, or give it as arguments')); return; }
      const chunks = [];
      let size = 0;
      stdin.on('data', chunk => {
        size += chunk.length;
        if (size > STDIN_MAX) { stdin.destroy(); reject(usage(`The message is longer than ${TEXT_MAX} characters; shorten it`)); return; }
        chunks.push(chunk);
      });
      stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      stdin.on('error', reject);
    });
  }

  async function list(args, { relay, out }) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'engine'], bools: ['all'] });
    if (flags.help) { out(HELP.trimEnd()); return EXIT.ok; }
    if (positional.length) throw usage('Usage: tcli session list [--task T] [--engine E] [--all] [--json]');
    let answer;
    try { answer = await callJson(relay(), 'GET', '/sessions', { query: { all: flags.all ? '1' : undefined, engine: flags.engine, task: flags.task } }); } catch (error) { throw remap(error); }
    out(flags.json ? JSON.stringify(answer, null, 2) : formatList(answer));
    return flags.engine && (answer.engines || []).some(engine => engine.error) ? CODES.server : EXIT.ok;
  }

  async function send(args, { relay: relayOf, out, stdin, stderr, cwd, signals = process }) {
    const { flags, positional } = parseArgs(args, { values: ['file', 'wait'], bools: ['no-open', 'shell', 'plain'] });
    if (flags.help) { out(HELP.trimEnd()); return EXIT.ok; }
    const [target, ...words] = positional;
    if (!target) throw usage('Usage: tcli session send <target> <text...> (or - for stdin, or --file F)');
    let wait = WAIT_DEFAULT;
    if (flags.wait !== undefined) {
      if (!/^\d{1,3}$/.test(flags.wait) || Number(flags.wait) > WAIT_MAX) throw usage(`--wait is 0 to ${WAIT_MAX} minutes`);
      wait = Number(flags.wait);
    }
    const text = await readText({ flags, words, stdin, cwd });
    const relay = relayOf();
    let started;
    try {
      started = await callJson(relay, 'POST', '/sessions/send', { body: { target, text, wait_min: wait, ...(flags['no-open'] ? { open: false } : {}), ...(flags.shell ? { shell: true } : {}), ...(flags.plain ? { plain: true } : {}) } });
    } catch (error) {
      const failure = remap(error);
      const candidates = failure.body && Array.isArray(failure.body.candidates) ? failure.body.candidates : [];
      if (candidates.length && !flags.json) {
        failure.message = `${failure.message}\n${candidates.map(item => `  ${item.target}  ${item.state || ''}  ${item.task_title || ''}${item.title ? ` / ${item.title}` : ''}`).join('\n')}`;
      }
      throw failure;
    }
    const runId = started.run_id;
    // Ctrl-C (or the end of the command) cancels a message that is not typed yet; the server confirms before anything is said.
    let cancelling = null;
    let wakeOnCancel = () => {};
    const cancelAsked = new Promise(resolve => { wakeOnCancel = resolve; });
    const onSignal = () => {
      if (cancelling) return;
      stderr.write('Cancelling...\n');
      cancelling = callJson(relay, 'DELETE', `/sessions/runs/${encodeURIComponent(runId)}`, { timeoutMs: 30_000 }).catch(error => ({ error }));
      wakeOnCancel(null);
    };
    const names = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const name of names) signals.on(name, onSignal);
    let view = null;
    let told = '';
    let polls = 0;
    try {
      for (let failures = 0; ;) {
        if (cancelling) {
          const answer = await cancelling;
          if (answer && answer.error) throw remap(answer.error);
          view = answer;
          if (view.state === 'waiting') {
            if (flags.json) stderr.write(`${JSON.stringify({ ...view, exit: CODES.server })}\n`);
            else stderr.write('tcli: The cancel was asked, but the engine of the session did not confirm it: the message may still be sent (CANCEL_UNCONFIRMED)\n');
            return CODES.server;
          }
          break;
        }
        let answer;
        try {
          answer = await Promise.race([
            callJson(relay, 'GET', `/sessions/runs/${encodeURIComponent(runId)}`, { query: { wait: polls === 0 ? FIRST_POLL_S : POLL_S }, timeoutMs: (POLL_S + 25) * 1000 }),
            cancelAsked,
          ]);
        } catch (error) {
          const failure = remap(error);
          if (failure.body && failure.body.error === 'RUN_NOT_FOUND') { failure.message = 'T-Agent lost this message (it restarted?): it may or may not have been sent (RUN_NOT_FOUND)'; throw failure; }
          failures += 1;
          if (failures > 5) throw failure;
          await new Promise(resolve => setTimeout(resolve, 2000));
          continue;
        }
        if (!answer) continue; // a cancel came in
        failures = 0;
        polls += 1;
        view = answer;
        if (view.state !== 'waiting') break;
        const key = `${view.terminal_id}|${view.wait_until}`;
        if (key !== told) {
          told = key;
          if (view.rebound) stderr.write(`The terminal was deleted: opened a new terminal, ${view.terminal_id}${view.resumed ? ', that continues the conversation' : ''}.\n`);
          if (view.wait_until && Date.parse(view.wait_until) > Date.now()) stderr.write(`Waiting for ${where(view)} to be idle (until ${clock(view.wait_until)}). Ctrl-C cancels.\n`);
        }
      }
    } finally {
      for (const name of names) signals.removeListener(name, onSignal);
    }
    if (view.state === 'sent') {
      out(flags.json ? JSON.stringify(view, null, 2) : sentLines(view));
      return EXIT.ok;
    }
    const [message, exit] = REASONS[view.reason] || REASONS[view.state] || ['The message was not sent', CODES.server];
    const detail = view.reason === 'busy_timeout' && view.minutes ? ` (${view.minutes} min)` : view.message ? `: ${view.message}` : '';
    if (flags.json) stderr.write(`${JSON.stringify({ ...view, exit })}\n`);
    else stderr.write(`tcli: ${message}${detail} (${String(view.reason || view.state).toUpperCase()})\n`);
    return exit;
  }

  const manage = require('./tcli-settings').createSessionCommands({ parseArgs, callJson, CliError, usage, EXIT });
  return {
    help: HELP,
    async run(command, args, ctx) {
      if (Object.hasOwn(manage, command)) return manage[command](args, ctx);
      if (command === 'list') return list(args, ctx);
      if (command === 'send') return send(args, ctx);
      throw usage(`Unknown command "session ${command}"; see tcli session help`);
    },
  };
}

module.exports = { createSessionGroup, formatList, sentLines, HELP, CODES, REASONS };
