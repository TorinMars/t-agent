'use strict';
// `tcli crash ...`: the crashes of the Android app, grouped by signature on the main engine ("The crash store" in docs/design/android-crash-reports.md,
// "tcli" in docs/design/tcli.md), through the relay /api/tcli/crash/* (routes/android-crashes.js). Wired into scripts/tcli.js with one GROUPS.crash line; it
// gets the shared helpers from there. Node built-ins only. A record holds class names, source names, the app version and the phone's model, never a secret.

const HELP = `tcli crash: the crashes of the T-Agent Android app, found
without the phone. The phone sends every crash to the main
engine, which groups them (the root cause plus the first
frame of the app's code), puts the obfuscated names and
line numbers back from the mapping of the app's version,
and adds one task to T-Attention the first time a crash is
seen.

Usage: tcli crash <command> [options]

  list [--since 7d|24h|<ISO date>] [--json]
        the crashes seen since then, newest first: id, count,
        last time, version, the root cause and where
        (default: the last 7 days)
  show <id> [--raw] [--json]
        one crash: the cause chain and the stack of its newest
        record with the names of the source (--raw: the stack as
        the phone sent it)
  fixed <id> [--version X.Y.Z]
        say the crash is fixed in a version (default: the newest
        it was seen in); seen again in a newer one, it is
        reported again
  alerts [on|off]
        show or set the T-Attention task for a new crash
        (on by default)

The store is on the main engine: run this there (or through
tcli engine). Entries are kept 30 days, at most 200.

Exit codes: 0 ok, 1 usage or "not the main engine", 2 not in
a T-Agent terminal, 3 not found, 4 server or network.
`;

const SINCE = /^(\d{1,4}[mhd]|\d{4}-\d{2}-\d{2}.*)$/;
const ID = /^[0-9a-f]{8}$/;
const stamp = iso => (typeof iso === 'string' && iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : String(iso || ''));
const pad = (text, width) => (String(text).length >= width ? String(text) : String(text) + ' '.repeat(width - String(text).length));
const topVersion = versions => Object.entries(versions || {}).sort((a, b) => b[1] - a[1])[0];

function formatList(answer) {
  const rows = answer.crashes || [];
  if (!rows.length) return `No crash since ${answer.since || 'ever'}.${answer.alerts === false ? ' (The T-Attention alert is off: tcli crash alerts on.)' : ''}`;
  const out = [`${pad('ID', 9)}${pad('COUNT', 6)}${pad('LAST (UTC)', 17)}${pad('VERSION', 9)}ROOT CAUSE`];
  for (const row of rows) {
    out.push(`${pad(row.id, 9)}${pad(row.count, 6)}${pad(stamp(row.last), 17)}${pad(row.latest_version || (topVersion(row.versions) || ['?'])[0], 9)}${row.title}${row.fixed_in ? ` [fixed in ${row.fixed_in}]` : ''}`);
  }
  out.push('', `${rows.length} crash${rows.length === 1 ? '' : 'es'}; tcli crash show <id> for the stack.${answer.alerts === false ? ' The T-Attention alert is off.' : ''}`);
  return out.join('\n');
}

function formatShow(entry, { raw = false } = {}) {
  const latest = entry.latest || {};
  const out = [
    `Crash ${entry.id}: ${entry.title}`,
    `Seen ${entry.count} time${entry.count === 1 ? '' : 's'}, first ${stamp(entry.first)} UTC, last ${stamp(entry.last)} UTC${entry.fixed_in ? `, marked fixed in ${entry.fixed_in}` : ''}${entry.regressions ? `, came back ${entry.regressions} time${entry.regressions === 1 ? '' : 's'}` : ''}`,
    `Versions: ${Object.entries(entry.versions || {}).map(([v, n]) => `${v} x${n}`).join(', ')}; devices: ${Object.entries(entry.devices || {}).map(([d, n]) => `${d} x${n}`).join(', ')}`,
    `T-Attention task: ${entry.task || 'none'}`,
    '',
    `Newest record: ${latest.t || '?'} (${latest.source || '?'}), app ${latest.app || '?'}${latest.code ? ` code ${latest.code}` : ''}, ${latest.dev || '?'}${latest.os ? `, Android ${latest.os}` : ''}${latest.thread ? `, thread ${latest.thread}` : ''}`,
    `Root cause: ${entry.root}${latest.msg ? `: ${latest.msg}` : ''}`,
  ];
  if (latest.reason) out.push(`Exit: ${latest.reason}${latest.description ? `, ${latest.description}` : ''}${latest.bare === true ? ' (the crash handler left no record: the crash happened before it was installed, in a process it does not cover, or the record was lost)' : ''}`);
  const stack = raw ? latest.stack_raw : latest.stack;
  if (stack) {
    out.push('', raw ? 'Stack (as the phone sent it):' : 'Stack (names and lines of the source):', stack.replace(/\n+$/, ''));
    if (!raw && entry.retrace && entry.retrace.state === 'no-mapping') out.push('', `The stack is not retraced: no mapping of version ${latest.app} was found (apps/android/dist/mapping/ or the GitHub Release's t-agent-${latest.app}-mapping.txt.gz).`);
  } else {
    out.push('', 'No stack in this record.');
  }
  return out.join('\n');
}

function createCrashGroup({ parseArgs, callJson, usage, EXIT }) {
  async function listCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['since'] });
    if (positional.length) throw usage('Usage: tcli crash list [--since 7d|24h|<ISO>] [--json]');
    const since = flags.since || '7d';
    if (!SINCE.test(since) || (/^\d{4}/.test(since) && Number.isNaN(Date.parse(since)))) throw usage('--since is a time like 24h, 7d or 30m, or an ISO date');
    const answer = await callJson(ctx.relay(), 'GET', '/crash/list', { query: { since } });
    ctx.out(flags.json ? JSON.stringify(answer, null, 2) : formatList(answer));
    return EXIT.ok;
  }
  async function showCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { bools: ['raw'] });
    if (positional.length !== 1 || !ID.test(positional[0])) throw usage('Usage: tcli crash show <id> [--raw] [--json] (the id is in tcli crash list)');
    const entry = await callJson(ctx.relay(), 'GET', '/crash/show', { query: { id: positional[0] } });
    ctx.out(flags.json ? JSON.stringify(entry, null, 2) : formatShow(entry, { raw: Boolean(flags.raw) }));
    return EXIT.ok;
  }
  async function fixedCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['version'] });
    if (positional.length !== 1 || !ID.test(positional[0])) throw usage('Usage: tcli crash fixed <id> [--version X.Y.Z]');
    if (flags.version !== undefined && !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(flags.version)) throw usage('--version is like 2.276.0');
    const entry = await callJson(ctx.relay(), 'POST', '/crash/fixed', { body: { id: positional[0], ...(flags.version ? { version: flags.version } : {}) } });
    ctx.out(flags.json ? JSON.stringify(entry, null, 2) : `Crash ${entry.id} is marked fixed in ${entry.fixed_in}: seen again in a newer version it is reported again.`);
    return EXIT.ok;
  }
  async function alertsCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length > 1 || (positional.length === 1 && !['on', 'off'].includes(positional[0]))) throw usage('Usage: tcli crash alerts [on|off]');
    const answer = positional.length ? await callJson(ctx.relay(), 'POST', '/crash/alerts', { body: { enabled: positional[0] === 'on' } }) : await callJson(ctx.relay(), 'GET', '/crash/alerts');
    ctx.out(flags.json ? JSON.stringify(answer) : `The T-Attention task for a new crash is ${answer.enabled ? 'on' : 'off'}.`);
    return EXIT.ok;
  }

  const COMMANDS = { list: listCommand, show: showCommand, fixed: fixedCommand, alerts: alertsCommand };
  async function run(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "crash ${commandName}"; see tcli crash help`);
    return COMMANDS[commandName](ctx, rest);
  }
  return { help: HELP, run };
}

module.exports = { createCrashGroup, formatList, formatShow, HELP };
