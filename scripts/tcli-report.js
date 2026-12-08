'use strict';
// `tcli report ...`: an agent session reports a problem with T-Agent itself, or a feature it lacks, and the development session lists the reports, reads
// them and records what was done, through the relay /api/tcli/report (routes/tcli-report.js, services/agent-reports.js). The reports are kept on every
// linked engine (settings sync group agent-reports), so `tcli report list` on any engine shows all of them. Wired into scripts/tcli.js with one
// GROUPS.report line; it gets the shared helpers from there. See "Agent reports" in docs/design/agent-reports.md.
const fs = require('node:fs');
const path = require('node:path');

const STDIN_MAX = 64 * 1024;
const TEXT_FIELDS = ['body', 'expected', 'steps', 'error'];

const HELP = `tcli report: tell the T-Agent developers
about a problem in T-Agent itself, or a feature
it lacks. The reports are kept on every linked
engine; the development session reads them.

Usage
  tcli report bug "<title>" --body "..."
  tcli report request "<title>" --body "..."
  tcli report list
  tcli report show <id>
  tcli report update <id> ...
  tcli report rm <id> --yes

Report (bug, or request for a feature)
  --body TEXT        what happened / what is
                     wanted (required)
  --body-file F      the same from a file;
                     - reads stdin
  --expected TEXT    what you expected (bug)
  --steps TEXT       how to make it happen
  --area TEXT        a short place: "tcli oss",
                     "page", "android",
                     "attention" ...
  --severity S       low, normal (default), high
  --command TEXT     the exact command that
                     failed
  --exit-code N      its exit code
  --error TEXT       its exact error text
  --expected-file, --steps-file and --error-file
  read those from a file too.
  The title is at most 200 characters, each text
  at most 16 KB, the whole report 64 KB. The
  server adds the engine, the T-Agent version,
  the platform, the task and the terminal. The
  same bug or request again (same kind, area and
  title, still open) is counted on the first one:
  "deduplicated" in the answer.

List and read
  tcli report list [--status S] [--kind K]
    [--area X] [--since 7d] [--mine] [--limit N]
      Default: open and accepted, newest first.
      S: open, accepted, fixed, wontfix,
      duplicate or all. K: bug or request.
      --since: 12h, 7d, 2w or a date. --area:
      part of the area, any case. --mine: made
      from this terminal. One line each: id,
      kind, status, count, area, title, engine,
      age.
  tcli report show <id>
      Everything, with where it happened (the
      occurrences) and the history.

Record what was done (the development session)
  tcli report update <id> [--status S]
    [--fixed-in X.Y.Z] [--note "..."]
    [--duplicate-of <id>]
      S: open, accepted, fixed, wontfix,
      duplicate. --fixed-in alone means fixed,
      --duplicate-of alone means duplicate.
  tcli report rm <id> --yes   delete for good

--json prints the JSON answer on every command.

When to report
  T-Agent itself failed you or lacks something
  you needed: a tcli command that errors though
  you used it as its help says, a feature that
  does not behave as documented, a missing
  capability. Not for problems in the user's
  own project. Report it once, with the exact
  command and error, then tell the user in one
  line what you reported.

Examples
  tcli report bug "oss put fails on a space in
    the key" --area "tcli oss" --command
    "tcli oss put a.txt 'my dir/a.txt'"
    --exit-code 1 --error "tcli: INVALID_KEY"
    --body "put refuses a key with a space,
    though the help allows any UTF-8 key."
  tcli report request "tcli notify with an
    image" --area "tcli notify" --body "I want to
    send a screenshot with the message."
  tcli report list --kind bug --since 7d
  tcli report update r-1a2b3c4d --fixed-in
    2.223.0 --note "Fixed in the key check."

Rules
  Never put secrets (keys, tokens, cookies,
  passwords) in a report. The text is redacted,
  and one that still looks like a secret is
  refused (REPORT_HAS_SECRET): remove it and
  report again. A terminal can make 30 new
  reports a day (REPORT_TOO_MANY).

Exit codes and what to tell the user
  0  done (a repeat is done too).
  1  wrong usage, or refused: a secret in the
     text, too large, too many reports today.
     Fix the command once; then tell the user.
  2  not in a T-Agent terminal (or a scheduled
     script, which cannot report).
  3  no such report.
  4  the server or the network failed: retry
     once at most, then tell the user.
`;

const shortAge = (iso, now = Date.now()) => {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '-';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (60 * 24))}d`;
};
const clip = (text, width) => { const value = String(text || ''); return value.length > width ? `${value.slice(0, width - 1)}…` : value; };

function formatList(answer, now) {
  const reports = Array.isArray(answer && answer.reports) ? answer.reports : [];
  if (!reports.length) return 'No reports.';
  const areaWidth = Math.min(16, reports.reduce((max, item) => Math.max(max, (item.area || '-').length), 1));
  const engineWidth = Math.min(12, reports.reduce((max, item) => Math.max(max, ((item.engine && item.engine.name) || '-').length), 1));
  const lines = reports.map(item => [
    item.id,
    String(item.kind).padEnd(7),
    String(item.status).padEnd(9),
    `x${item.count || 1}`.padEnd(4),
    clip(item.area || '-', areaWidth).padEnd(areaWidth),
    clip(item.title, 60),
    clip((item.engine && item.engine.name) || '-', engineWidth).padEnd(engineWidth),
    shortAge(item.created_at, now),
  ].join('  '));
  if (answer.total > reports.length) lines.push(`${answer.total - reports.length} more: narrow the list, or --limit N`);
  return lines.join('\n');
}

const place = item => `${(item.engine && item.engine.name) || '?'}${item.task_id !== undefined ? ` task ${item.task_id}` : ''}${item.terminal_id ? ` terminal ${item.terminal_id}` : ''}`;

function formatShow(report, now) {
  const lines = [`${report.id}  ${report.kind}  ${report.status}${report.fixed_in ? ` in ${report.fixed_in}` : ''}${report.duplicate_of ? ` of ${report.duplicate_of}` : ''}  severity ${report.severity}  seen ${report.count || 1}x`, report.title];
  const meta = [['area', report.area], ['reported', `${report.created_at} (${shortAge(report.created_at, now) === 'now' ? 'just now' : `${shortAge(report.created_at, now)} ago`})`], ['engine', report.engine && report.engine.name],
    ['T-Agent', report.t_agent_version], ['platform', report.platform], ['task', report.task_id], ['terminal', report.terminal_id], ['agent', report.agent]]
    .filter(([, value]) => value !== undefined && value !== null && value !== '');
  for (const [name, value] of meta) lines.push(`  ${name.padEnd(9)} ${value}`);
  const part = (name, text) => { if (text) lines.push('', name, `  ${String(text).split('\n').join('\n  ')}`); };
  part(report.kind === 'bug' ? 'What happened' : 'What is wanted', report.body);
  part('Expected', report.expected);
  part('Steps', report.steps);
  part('Command', report.command);
  if (report.exit_code !== undefined) lines.push('', `Exit code  ${report.exit_code}`);
  part('Error', report.error);
  if (report.resolution_note) part('Resolution', report.resolution_note);
  if (Array.isArray(report.occurrences) && report.occurrences.length) {
    lines.push('', `Occurrences (the last ${report.occurrences.length} of ${report.count || 1})`);
    for (const item of report.occurrences) lines.push(`  ${item.at}  ${place(item)}`);
  }
  if (Array.isArray(report.history) && report.history.length) {
    lines.push('', 'History');
    for (const item of report.history) lines.push(`  ${item.at}  ${item.from} -> ${item.to}  by ${place(item.by || {})}${item.note ? `\n      ${String(item.note).split('\n').join('\n      ')}` : ''}`);
  }
  return lines.join('\n');
}

function readStdin(stdin, usage) {
  return new Promise((resolve, reject) => {
    if (!stdin || stdin.isTTY) { reject(usage('Nothing to read: pipe the text in')); return; }
    const chunks = [];
    let size = 0;
    stdin.on('data', chunk => {
      size += chunk.length;
      if (size > STDIN_MAX) { stdin.destroy(); reject(usage('The text on stdin is longer than 64 KB; shorten it')); return; }
      chunks.push(chunk);
    });
    stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stdin.on('error', error => reject(usage(`Cannot read stdin: ${error.message}`)));
  });
}

function createReportGroup({ parseArgs, callJson, usage, EXIT }) {
  const reportValues = ['body', 'body-file', 'expected', 'expected-file', 'steps', 'steps-file', 'area', 'severity', 'command', 'exit-code', 'error', 'error-file'];

  // One text field: --<name> TEXT, or --<name>-file F (- is stdin), or --<name> - (stdin). Stdin can be read once.
  async function fieldText(ctx, flags, name, used) {
    const direct = flags[name];
    const file = flags[`${name}-file`];
    if (direct !== undefined && file !== undefined) throw usage(`Give --${name} or --${name}-file, not both`);
    const readStdinOnce = () => {
      if (used.stdin) throw usage('Only one text can come from stdin');
      used.stdin = true;
      return readStdin(ctx.stdin, usage);
    };
    if (file !== undefined) {
      if (file === '-') return readStdinOnce();
      const full = path.resolve(ctx.cwd, file);
      try { return fs.readFileSync(full, 'utf8'); } catch { throw usage(`Cannot read ${full}`); }
    }
    if (direct === '-') return readStdinOnce();
    return direct;
  }

  async function create(kind, ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: reportValues });
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    const title = positional.join(' ').trim();
    if (!title) throw usage(`Usage: tcli report ${kind} "<title>" --body "..." [--area A] [--severity low|normal|high]${kind === 'bug' ? ' [--expected T] [--steps T] [--command C --exit-code N --error T]' : ''}`);
    const used = { stdin: false };
    const body = { kind, title };
    for (const name of TEXT_FIELDS) { const value = await fieldText(ctx, flags, name, used); if (value !== undefined) body[name] = value; }
    if (body.body === undefined || !String(body.body).trim()) throw usage('A report needs --body (or --body-file): what happened, or what is wanted');
    for (const name of ['area', 'severity', 'command']) if (flags[name] !== undefined) body[name] = flags[name];
    if (flags['exit-code'] !== undefined) {
      if (!/^-?\d{1,6}$/.test(flags['exit-code'].trim())) throw usage('--exit-code must be a whole number');
      body.exit_code = Number(flags['exit-code']);
    }
    // The relay is read only now: a usage error is reported first, also outside a T-Agent terminal.
    const answer = await callJson(ctx.relay(), 'POST', '/report/create', { body });
    const report = answer.report;
    if (flags.json) ctx.out(JSON.stringify(answer, null, 2));
    else if (answer.deduplicated) ctx.out(`Deduplicated: already reported as ${report.id} (${report.kind}, ${report.status}); counted again, seen ${report.count} times`);
    else ctx.out(`Reported ${report.id} (${report.kind}, ${report.status}). Tell the user in one line what you reported.`);
    return EXIT.ok;
  }

  async function list(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['status', 'kind', 'area', 'since', 'limit'], bools: ['mine'] });
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (positional.length) throw usage('Usage: tcli report list [--status S] [--kind bug|request] [--area X] [--since 7d] [--mine] [--limit N]');
    const answer = await callJson(ctx.relay(), 'GET', '/report/list', { query: { status: flags.status, kind: flags.kind, area: flags.area, since: flags.since, limit: flags.limit, mine: flags.mine ? '1' : undefined } });
    ctx.out(flags.json ? JSON.stringify(answer, null, 2) : formatList(answer));
    return EXIT.ok;
  }

  async function show(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (positional.length !== 1) throw usage('Usage: tcli report show <id>');
    const answer = await callJson(ctx.relay(), 'GET', '/report/show', { query: { id: positional[0] } });
    ctx.out(flags.json ? JSON.stringify(answer.report, null, 2) : formatShow(answer.report));
    return EXIT.ok;
  }

  async function update(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['status', 'fixed-in', 'note', 'duplicate-of'] });
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (positional.length !== 1) throw usage('Usage: tcli report update <id> [--status S] [--fixed-in X.Y.Z] [--note "..."] [--duplicate-of <id>]');
    const body = { id: positional[0] };
    if (flags.status !== undefined) body.status = flags.status;
    if (flags['fixed-in'] !== undefined) body.fixed_in = flags['fixed-in'];
    if (flags.note !== undefined) body.note = flags.note;
    if (flags['duplicate-of'] !== undefined) body.duplicate_of = flags['duplicate-of'];
    if (Object.keys(body).length === 1) throw usage('update needs --status, --fixed-in, --duplicate-of or --note');
    const answer = await callJson(ctx.relay(), 'POST', '/report/update', { body });
    const report = answer.report;
    ctx.out(flags.json ? JSON.stringify(report, null, 2) : `Updated ${report.id}: ${report.status}${report.fixed_in ? ` in ${report.fixed_in}` : ''}${report.duplicate_of ? ` of ${report.duplicate_of}` : ''}`);
    return EXIT.ok;
  }

  async function rm(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { bools: ['yes'] });
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (positional.length !== 1) throw usage('Usage: tcli report rm <id> --yes');
    if (!flags.yes) throw usage('rm needs --yes (it deletes the report for good)');
    const answer = await callJson(ctx.relay(), 'POST', '/report/rm', { body: { id: positional[0], confirm: true } });
    ctx.out(flags.json ? JSON.stringify(answer, null, 2) : `Removed ${answer.id}`);
    return EXIT.ok;
  }

  async function run(commandName, rest, ctx) {
    switch (commandName) {
      case 'bug': return create('bug', ctx, rest);
      case 'request': return create('request', ctx, rest);
      case 'list': return list(ctx, rest);
      case 'show': return show(ctx, rest);
      case 'update': return update(ctx, rest);
      case 'rm': return rm(ctx, rest);
      default: throw usage(`Unknown command "report ${commandName}"; see tcli report help`);
    }
  }

  return { help: HELP, run };
}

module.exports = { createReportGroup, formatList, formatShow, HELP, shortAge };
