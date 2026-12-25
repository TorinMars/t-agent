'use strict';
// `tcli notify ...`: an agent session tells the user something on the notifiers the user set up in T-Attention (Telegram, email ... every plugin
// that takes direct messages), through the relay /api/tcli/notify (routes/tcli-notify.js). The server builds the "From" line from the terminal and
// applies the user's rules (the agent messages switch, quiet hours, a 60 s dedupe, the hourly limit). Wired into scripts/tcli.js with one GROUPS.notify
// line; it gets the shared helpers from there. See "tcli (agent command line)" in docs/design/tcli.md.
const fs = require('node:fs');
const path = require('node:path');

const TEXT_MAX = 3000;
const TITLE_MAX = 200;
const STDIN_MAX = 64 * 1024;
const SEND_TIMEOUT_MS = 90_000; // a message relayed to the Telegram sender may take up to 45 s there

const HELP = `tcli notify: send the user a short message on
the notifiers set up in T-Attention (Telegram,
email, the Mac desktop window, the Android
app ...)

Usage
  tcli notify <text...>    send the text
  tcli notify -            read the text from stdin
  tcli notify status       what can send now

Options
  --file F                 read the text from F
  --title T                a short title (200)
  --via telegram,email     only these notifiers
                           (telegram, email,
                           widget, android;
                           default: all)
  --link URL               an http(s) link to add
                           (default: the T-Agent
                           page, when its address
                           is set in the rules)
  --urgent                 interrupt the user:
                           only when they
                           must act now
  --keep                   the message stays
                           on screen until it
                           is closed (the
                           desktop window's
                           bubble). Only with
                           --urgent, or when
                           the rules show
                           every message
  --json                   print the JSON answer

The text is at most ${TEXT_MAX} characters. The
message says which task and terminal it is from.

Notifiers (--via; without it, or with all, every
notifier that is set up and ready is used)
  telegram  a Telegram message
  email     an email
  widget    a bubble of the T-Agent desktop window on
            every Mac of the user (this one and the
            linked ones that are online)
  android   a notification in the T-Agent Android
            app. When the phone is paired with
            another linked engine, the message is
            relayed there for you. For a phone seen
            in the last 7 days but not connected now,
            it is kept up to 24 hours and shown when
            the app comes back ("kept until the phone
            connects").
  A notifier that is not set up or not ready is
  skipped quietly. Run "tcli notify status" to see
  which can send now.

A message is an update
  It is kept in T-Attention -> Updates for 7
  days and does not interrupt (the user's rules
  may show it anyway). --urgent interrupts: use
  it when the user must act now. A question
  belongs in a T-Attention task
  ("t-attention wait"), which goes away when it
  is answered.

When to send
  A long task finished or failed while the user
  may be away, or you need a decision and
  cannot go on. Not for every step: at most a
  few messages per task. Keep it short: what
  happened and what you need.

Examples
  tcli notify "The release build finished:
    412 tests pass."
  tcli notify --urgent "The deploy stopped
    half way: check the server now."
  tcli notify --via telegram --file ./summary.md
  tcli notify --via widget,android --keep
    --urgent "Release 1.2.3 failed."

Rules
  Never put secrets or private data in a
  message. Quiet hours, the hourly limit and
  the switch "Let agent sessions send messages
  (tcli notify)" are the user's choice
  (Settings → T-Attention →
  Rules). When a message is skipped, do not try
  again, reword it or use another way to get
  around them: tell the user in the
  conversation instead.

Exit codes and what to tell the user
  0  kept as an update, or sent on at least one
     notifier ("kept until the phone connects"
     counts as sent: do not send it again).
  1  skipped by the user's rules (quiet hours,
     the same message within a minute, the
     hourly limit): do not try again, tell the
     user in the conversation. Nothing could be
     kept or sent (NOTIFY_NOT_CONFIGURED): tell
     the user to set up Telegram or email in
     Settings → T-Attention. Or wrong usage:
     fix the command once.
  2  not in a T-Agent terminal, or agent
     messages are off (NOTIFY_AGENT_ACCESS_OFF):
     do not ask the user to turn it on.
  4  the server, the network or every notifier
     failed: retry once at most, then tell the
     user.
`;

const OUTCOME_TEXT = {
  kept: 'kept',
  sent: 'sent',
  held: 'kept until the phone connects',
  quiet_hours: 'skipped: quiet hours',
  duplicate: 'skipped: the same message was sent less than a minute ago',
  rate_limited: 'skipped: hourly limit reached',
};
const FAILED = new Set(['error', 'relay_failed', 'relay_offline']);

// One line of text for one result, and whether it was sent / failed (else it was skipped).
function describe(result) {
  const outcome = String(result.outcome || 'unknown');
  const detail = result.detail ? String(result.detail) : '';
  if (outcome === 'relayed') {
    const inner = OUTCOME_TEXT[detail] || (detail === 'skipped' ? 'skipped there: not set up' : detail === 'error' ? 'failed there' : detail || 'unknown');
    return { text: `relayed through ${result.via || 'the sender device'} (${inner})`, sent: detail === 'sent' || detail === 'held', failed: detail === 'error' };
  }
  if (outcome === 'skipped') return { text: `skipped: ${detail || 'not set up'}`, sent: false, failed: false };
  if (outcome === 'relay_offline') return { text: `failed: the sender device${result.via ? ` ${result.via}` : ''} is offline`, sent: false, failed: true };
  if (outcome === 'relay_failed') return { text: `failed through ${result.via || 'the sender device'}: ${detail || 'the sender could not send it'}`, sent: false, failed: true };
  if (outcome === 'error' && !result.also_on) return { text: `failed: ${detail || 'error'}`, sent: false, failed: true };
  const also = Array.isArray(result.also_on) ? result.also_on.join(', ') : '';
  const text = outcome === 'error' ? `failed here: ${detail || 'error'}` : OUTCOME_TEXT[outcome] || outcome;
  return { text: also ? `${text} (also on ${also})` : text, sent: outcome === 'sent' || outcome === 'kept' || outcome === 'held' || Boolean(also), failed: false };
}

// `quiet`: the answer's flag, the message is in the list and interrupted nothing.
function formatResults(results, { quiet = false } = {}) {
  const width = results.reduce((max, result) => Math.max(max, String(result.notifier).length), 0);
  const note = result => (quiet && result.notifier === 'updates' && result.outcome === 'kept' ? ' (quiet: shown in T-Attention -> Updates)' : '');
  return results.map(result => `${String(result.notifier).padEnd(width)}  ${describe(result).text}${note(result)}`).join('\n');
}

function formatStatus(status) {
  const quiet = status.quietHours || {};
  const quietText = !quiet.enabled ? 'off' : `${quiet.start}-${quiet.end}${quiet.timeZone ? ` ${quiet.timeZone}` : ''}${quiet.active ? ', now (nothing is sent)' : ', not now'}`;
  const rows = [['Agent messages', status.agentMessages ? 'on' : 'off (Settings → T-Attention → Rules)'], ['Quiet hours', quietText]];
  if (status.updates) rows.push(['Updates', status.updates === 'bubble' ? 'bubble (every message is shown)' : 'quiet (only urgent messages interrupt)']);
  const notifiers = Array.isArray(status.notifiers) ? status.notifiers : [];
  for (const notifier of notifiers) {
    const state = !notifier.enabled ? 'turned off' : !notifier.ready ? (notifier.holds ? 'not connected (messages are kept)' : 'not set up') : notifier.via ? `ready (through ${notifier.via})` : 'ready';
    rows.push([notifier.name, state]);
  }
  if (!notifiers.length) rows.push(['Notifiers', 'none can send messages']);
  const width = rows.reduce((max, [name]) => Math.max(max, name.length), 0);
  return rows.map(([name, value]) => `${name.padEnd(width)}  ${value}`).join('\n');
}

function readStdin(stdin, usage) {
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
    stdin.on('error', error => reject(usage(`Cannot read stdin: ${error.message}`)));
  });
}

function parseVia(value, usage) {
  if (value === undefined) return undefined;
  const names = String(value).split(',').map(name => name.trim().toLowerCase()).filter(Boolean);
  if (!names.length || names.some(name => !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name))) throw usage('--via takes notifier names such as telegram,email (or all)');
  return names.includes('all') ? 'all' : names;
}

function createNotifyGroup({ parseArgs, callJson, usage, EXIT }) {
  async function status(ctx, json) {
    const answer = await callJson(ctx.relay(), 'GET', '/notify/status');
    ctx.out(json ? JSON.stringify(answer, null, 2) : formatStatus(answer));
    return EXIT.ok;
  }

  async function send(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['file', 'title', 'via', 'link'], bools: ['keep', 'urgent'] });
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    const fromStdin = positional.length === 1 && positional[0] === '-';
    const sources = [flags.file !== undefined, fromStdin, positional.length > 0 && !fromStdin].filter(Boolean).length;
    if (sources === 0) throw usage('Usage: tcli notify <text...> | - | --file F [--title T] [--via telegram,email,widget,android] [--link URL] [--urgent] [--keep]');
    if (sources > 1) throw usage('Give the text one way: as arguments, - for stdin, or --file F');
    let text;
    if (flags.file === '-' || fromStdin) text = await readStdin(ctx.stdin, usage);
    else if (flags.file !== undefined) {
      const file = path.resolve(ctx.cwd, flags.file);
      try { text = fs.readFileSync(file, 'utf8'); } catch { throw usage(`Cannot read ${file}`); }
    } else text = positional.join(' ');
    if (!text.trim()) throw usage('The message is empty');
    if (text.trim().length > TEXT_MAX) throw usage(`The message is longer than ${TEXT_MAX} characters; shorten it`);
    if (flags.title !== undefined && flags.title.trim().length > TITLE_MAX) throw usage(`The title is longer than ${TITLE_MAX} characters`);
    const via = parseVia(flags.via, usage);
    // The relay is read only now: a usage error is reported first, also outside a T-Agent terminal.
    const relay = ctx.relay();
    const body = { text, ...(flags.title !== undefined ? { title: flags.title } : {}), ...(via !== undefined ? { via } : {}), ...(flags.link !== undefined ? { link: flags.link } : {}), ...(flags.keep ? { keep: true } : {}), ...(flags.urgent ? { urgent: true } : {}) };
    const answer = await callJson(relay, 'POST', '/notify', { body, timeoutMs: SEND_TIMEOUT_MS });
    const results = Array.isArray(answer && answer.results) ? answer.results : [];
    if (flags.json) ctx.out(JSON.stringify(answer, null, 2));
    else ctx.out(formatResults(results, { quiet: answer.quiet === true }) || 'No notifier answered');
    const seen = results.map(describe);
    if (seen.some(result => result.sent)) {
      const interrupted = results.some((result, index) => result.notifier !== 'updates' && seen[index].sent);
      if (flags.urgent && !interrupted && !flags.json) ctx.stderr.write('tcli: kept as an update, but no notifier interrupted the user\n');
      return EXIT.ok;
    }
    if (seen.some(result => result.failed)) {
      if (!flags.json) ctx.stderr.write('tcli: the message was not sent\n');
      return EXIT.server;
    }
    if (!flags.json) ctx.stderr.write('tcli: the message was not sent (skipped by the user\'s rules); do not try again to get around them\n');
    return EXIT.usage;
  }

  // `tcli notify status` (alone or with --json) is the status; anything else is a message (`tcli notify -- status` sends the word).
  async function run(commandName, rest, ctx) {
    const argv = [commandName, ...rest];
    if (commandName === 'status' && rest.every(arg => arg === '--json')) return status(ctx, rest.includes('--json'));
    return send(ctx, argv);
  }

  return { help: HELP, run, values: ['file', 'title', 'via', 'link'] };
}

module.exports = { createNotifyGroup, formatResults, formatStatus, describe, HELP, TEXT_MAX };
