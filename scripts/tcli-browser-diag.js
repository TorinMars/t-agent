'use strict';
// `tcli browser diag ...`: what T-Agent Browser recorded about its own errors and its extensions, kept on the main engine ("Diagnostics" in
// docs/design/browser-app-diagnostics.md), through the relay /api/tcli/browser/diag/* (routes/browser-diag.js). Part of the browser group
// (scripts/tcli-browser.js hands over). Lines are short: the person reads them on a phone. Node built-ins only.

const HELP = `tcli browser diag: the errors and extension events
that T-Agent Browser sends to the main engine, kept
14 days. Any engine can read them.

Usage: tcli browser diag <command> [options]

  list      the events, newest first
  show <id> one event whole (an id of list, or a
            signature of summary)
  summary   the same events grouped, the most
            frequent first

Options (list and summary)
  --since 12h|7d|<ISO date>   (default 7d)
  --engine <name or id>
  --source main|ui|extension|extension:<id>
  --kind main-error|render-gone|console|preload-error|
         ext-console|ext-error|ext-api|ext-life
  --limit N                   (default 50)
  --json

Addresses are cut to scheme and host name; page
contents, passwords, cookies and the clipboard are
never recorded. The switch is on the browser's own
settings page.
`;

const SINCE = /^(\d{1,4}[mhd]|\d{4}-\d{2}-\d{2}.*)$/;
const KEY = /^([0-9a-f]{8}|[0-9a-f]{16})$/;
const WIDTH = 60;
const stamp = iso => (typeof iso === 'string' && iso.length >= 16 ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : String(iso || '?'));
const cut = (text, width) => (String(text).length > width ? `${String(text).slice(0, width - 1)}\u2026` : String(text));
const oneLine = text => String(text || '').replace(/\s+/g, ' ').trim();
const who = event => (event.ext ? `${event.ext.name || `${event.ext.id.slice(0, 8)}\u2026`}${event.ext.version ? ` ${event.ext.version}` : ''}` : event.source);
const times = count => (count > 1 ? ` x${count}` : '');
const what = event => `${event.kind}${event.api ? ` ${event.api}` : ''}`;
const shapeText = shape => Object.entries(shape || {}).map(([key, value]) => `${key}=${value}`).join(', ');

function formatList(answer) {
  const rows = answer.events || [];
  if (!rows.length) return 'No event in this time.';
  const out = [];
  for (const event of rows) {
    out.push(`${event.id}  ${stamp(event.last)} UTC${times(event.count)}`);
    out.push(cut(`  ${[event.engine_name || event.engine, who(event)].filter(Boolean).join(' \u00b7 ')}`, WIDTH));
    out.push(cut(`  ${what(event)}: ${oneLine(event.message)}`, WIDTH));
  }
  out.push('', `${rows.length} of ${answer.total}; tcli browser diag show <id>`);
  return out.join('\n');
}

function formatShow({ event, same }) {
  const versions = event.versions || {};
  const out = [
    `Event ${event.id} (signature ${event.sig})`,
    `${what(event)}${event.level ? ` [${event.level}]` : ''}`,
    `Source: ${event.source}`,
    ...(event.ext ? [`Extension: ${event.ext.name || '?'} ${event.ext.version || ''}`.trimEnd()] : []),
    `Engine: ${event.engine_name || '?'} ${event.engine || ''}`.trimEnd(),
    `Browser: ${versions.app || '?'}, Electron ${versions.electron || '?'}, Chromium ${versions.chrome || '?'}`,
    `Time: ${event.t}${event.count > 1 ? `, last ${event.last}, ${event.count} times` : ''}`,
    ...(same > event.count ? [`${same} times in all under this signature`] : []),
    ...(event.shape ? [`Arguments: ${shapeText(event.shape)}`] : []),
    '',
    event.message || '(no message)',
  ];
  if (event.detail) out.push('', event.detail);
  return out.join('\n');
}

function formatSummary(answer) {
  const groups = answer.groups || [];
  if (!groups.length) return 'No event in this time.';
  const out = [`${answer.events} event${answer.events === 1 ? '' : 's'}, ${answer.total} kind${answer.total === 1 ? '' : 's'}`, ''];
  for (const group of groups) {
    out.push(`${group.count}x  ${group.sig}  last ${stamp(group.last)} UTC`);
    out.push(cut(`  ${[group.engines.join(', '), who(group)].filter(Boolean).join(' \u00b7 ')}`, WIDTH));
    out.push(cut(`  ${what(group)}: ${oneLine(group.message)}`, WIDTH));
  }
  return out.join('\n');
}

function createDiagCommands({ parseArgs, callJson, usage, EXIT }) {
  function filters(flags) {
    const query = {};
    for (const name of ['since', 'engine', 'source', 'kind', 'limit']) if (flags[name] !== undefined) query[name] = flags[name];
    if (query.since !== undefined && (!SINCE.test(query.since) || (/^\d{4}/.test(query.since) && Number.isNaN(Date.parse(query.since))))) throw usage('--since is a time like 12h, 7d or 30m, or an ISO date');
    if (query.limit !== undefined && !/^[1-9]\d{0,3}$/.test(query.limit)) throw usage('--limit is a whole number of 1 or more');
    return query;
  }
  async function print(ctx, flags, route, query, format) {
    const answer = await callJson(ctx.relay(), 'GET', `/browser/diag/${route}`, { query });
    ctx.out(flags.json ? JSON.stringify(answer, null, 2) : format(answer));
    return EXIT.ok;
  }

  // tcli browser diag <command> [...]
  async function run(argv, ctx) {
    const [command, ...rest] = argv;
    if (!command || command === 'help' || argv.includes('--help') || argv.includes('-h')) {
      (command ? ctx.stdout : ctx.stderr).write(HELP);
      return command ? EXIT.ok : EXIT.usage;
    }
    if (!['list', 'show', 'summary'].includes(command)) throw usage(`Unknown command "browser diag ${command}"; see tcli browser diag help`);
    const { flags, positional } = parseArgs(rest, { values: command === 'show' ? [] : ['since', 'engine', 'source', 'kind', 'limit'] });
    if (command === 'show') {
      if (positional.length !== 1 || !KEY.test(positional[0])) throw usage('Usage: tcli browser diag show <id> (an id of list, or a signature of summary)');
      return print(ctx, flags, 'show', { id: positional[0] }, formatShow);
    }
    if (positional.length) throw usage(`Usage: tcli browser diag ${command} [--since 7d] [--engine E] [--source S] [--kind K] [--limit N] [--json]`);
    return print(ctx, flags, command, filters(flags), command === 'list' ? formatList : formatSummary);
  }
  return { run };
}

module.exports = { createDiagCommands, formatList, formatShow, formatSummary, HELP };
