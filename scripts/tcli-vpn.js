'use strict';
// `tcli vpn ...`: read the VPN log of the main engine from a T-Agent terminal ("The VPN log" in docs/design/vpn-log.md, "tcli" in docs/design/tcli.md), through
// the relay /api/tcli/vpn/log (routes/vpn-log.js). `log` prints the lines, `summary` a readable report of how the VPN worked. Wired into scripts/tcli.js with one
// GROUPS.vpn line; it gets the shared helpers from there. Node built-ins only. The log holds node and group names, counts and times, nothing else.

const HELP = `tcli vpn: read the log of the phone's VPN, to see whether it
works normally and where it can be better. The phone sends
its own events (starts and stops, profile pickups, network
changes, polls, crashes, and the breaks of the live
connection of its notifications); the main engine writes the
changes of the profile and what its own core (the engine
proxy) does.

Usage: tcli vpn <command> [options]

  log [--since 24h|7d|30m|<ISO date>] [--src engine|phone]
      [--kind <kind>] [--limit N] [--json]
        the lines, oldest first, one JSON object each
        (default: the last 24 hours, at most 5000 lines)
  summary [--since 24h|7d|<ISO date>] [--json]
        a report: the connection's breaks (how many turned
        the floating line orange, their reasons, the
        longest), phone starts and stops, profile pickups,
        network changes, wake-ups, the engine's profile
        changes and its core's starts, stops and exits, the
        app's crashes (count, last exception and its first
        app frame), and how long the phone's events waited
        before they were uploaded

  routes [--since 24h] [--host <text>] [--app <text>] [--failed]
      [--direct|--proxied|--rejected] [--limit N] [--json]
        the phone's recent connections, newest first: app,
        host, port, the rule that matched, the route (direct,
        reject, or group and node) and whether it opened
        (default: 24 hours, 100 lines). --clear removes the
        engine's copy
  rules [--match <host>] [--target <group>] [--type <TYPE>]
      [--limit N] [--json]
        the whole rule set of the phone's profile in order,
        the person's own rules first (source own), with the
        hits of the route log of the last 24 hours; --match
        says which rule a host hits first and which earlier
        rules (GEOIP, RULE-SET, ...) cannot be decided here;
        also the groups with their node names. Read only:
        suggest a change, the person adds it

The route log holds host names, which are browsing history:
kept 3 days on the main engine, never synced. "Record
routes" on the phone switches it off.

Kinds of the engine: twin (the engine's core), profile,
tun (every step of a VPN (TUN) start or stop, and why
one failed), dropped. Older files may also hold round, node, choice, push,
push-held, in-use, node-failed and test-now.
Kinds of the phone: start, stop, profile, net, poll, break,
crash. A break line is dated by when it began:
  tcli vpn log --kind break --since 24h
Older app versions also send apply, select-switch, dial-fail,
bad-expire, hint and mode-switch.

The log is on the main engine: run this there (or through
tcli engine). Files are kept 14 days.

Exit codes: 0 ok, 1 usage, 2 not in a T-Agent terminal,
4 server, network or "not the main engine".
`;

const { ruleKey, ruleKeyOfLog } = require('../services/vpn-rules');

const DAY_MS = 86_400_000;
const avg = list => (list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : 0);
const round1 = value => Math.round(value * 10) / 10;
const count = (list, key) => { const out = {}; for (const item of list) { const name = key(item); if (name !== undefined && name !== null) out[name] = (out[name] || 0) + 1; } return out; };
const sortedEntries = object => Object.entries(object).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
const fmtCounts = object => (Object.keys(object).length ? sortedEntries(object).map(([name, n]) => `${name} ${n}`).join(', ') : 'none');
const dur = seconds => {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
};

// The report data from the lines of the log. `endMs`: the end of the asked period. Pure: the tests use it on a fixture.
function summarize(lines, { sinceMs = null, endMs = Date.now() } = {}) {
  const at = line => Date.parse(line.t);
  const ok = lines.filter(line => line && typeof line.kind === 'string' && Number.isFinite(at(line)));
  ok.sort((a, b) => at(a) - at(b));
  const of = kind => ok.filter(line => line.kind === kind);
  const first = ok.length ? at(ok[0]) : null;
  const startMs = sinceMs !== null ? Math.min(sinceMs, first === null ? sinceMs : first) : first;
  // The hours are the span the lines really cover (first to last line), not the asked window: a log that is shorter than `--since` would look quiet.
  const last = ok.length ? at(ok[ok.length - 1]) : null;
  const hours = Math.max(1 / 60, first === null || last === null ? 0 : (last - first) / 3_600_000);

  const gaps = ok.filter(line => line.src === 'phone' && typeof line.up === 'string' && Number.isFinite(Date.parse(line.up))).map(line => Math.max(0, (Date.parse(line.up) - at(line)) / 1000)).sort((a, b) => a - b);
  const polls = of('poll');
  const starts = of('start');
  const stops = of('stop');
  const crashes = of('crash');
  const breaks = of('break');
  // The last crash with a trace (the handler's record) is the one to show: an exit record of the system, which comes after it, has no trace.
  const lastCrash = [...crashes].reverse().find(line => typeof line.stack === 'string' && line.stack) || crashes[crashes.length - 1] || null;
  // The first frame of the trace that is the app's own code (not the framework's), as `at <frame>`; a frame with or without the "at ".
  const appFrame = trace => {
    if (typeof trace !== 'string') return null;
    const row = trace.split('\n').map(item => item.trim()).find(item => /^(?:at\s+)?local\.tagent\./.test(item));
    return row ? `at ${row.replace(/^at\s+/, '')}` : null;
  };

  return {
    period: { since: startMs === null ? null : new Date(startMs).toISOString(), until: new Date(endMs).toISOString(), hours: round1(hours) },
    lines: { total: ok.length, engine: ok.filter(line => line.src === 'engine').length, phone: ok.filter(line => line.src === 'phone').length, dropped: of('dropped').reduce((sum, line) => sum + (line.count || 0), 0) },
    twin: count(of('twin'), line => (line.reason ? `${line.event}:${line.reason}` : line.event)),
    ...(of('tun').some(line => /-failed$/.test(line.event)) ? { tun_failures: count(of('tun').filter(line => /-failed$/.test(line.event)), line => [line.event, line.step, line.number].filter(value => value !== undefined).join(':')) } : {}),
    profile_changes: (() => { const list = of('profile').filter(line => line.src === 'engine'); return { total: list.length, quiet: list.filter(line => line.quiet === true).length, normal: list.filter(line => line.quiet !== true).length }; })(),
    twin_reloads: (() => { const list = of('twin').filter(line => line.event === 'reload'); return { total: list.length, ok: list.filter(line => line.ok === true).length, fell_back_to_restart: list.filter(line => line.ok === false).length }; })(),
    phone: {
      starts: { total: starts.length, by_mode: count(starts, line => line.mode), by_reason: count(starts, line => line.reason) },
      stops: { total: stops.length, by_reason: count(stops, line => line.reason), avg_run_s: Math.round(avg(stops.map(line => line.run_s).filter(Number.isFinite))) },
      profile_pickups: (() => { const list = of('profile').filter(line => line.src === 'phone'); return { total: list.length, by_why: count(list, line => line.why), changed: list.filter(line => line.changed === true).length, by_applied: count(list, line => line.applied), refused: list.filter(line => line.applied === 'refused').length }; })(),
      net: count(of('net'), line => line.type),
      poll: { reports: polls.length, polls: polls.reduce((sum, line) => sum + (line.polls || 0), 0), events: polls.reduce((sum, line) => sum + (line.events || 0), 0), wait_s: polls.reduce((sum, line) => sum + (line.wait_s || 0), 0), cuts: polls.reduce((sum, line) => sum + (line.cuts || 0), 0) },
      devices: count(ok.filter(line => line.src === 'phone'), line => line.dev || 'unknown'),
    },
    breaks: (() => {
      const longest = breaks.reduce((best, line) => (!best || (line.dur_s || 0) > (best.dur_s || 0) ? line : best), null);
      return {
        total: breaks.length, orange: breaks.filter(line => line.orange === true).length, start: breaks.filter(line => line.start === true).length,
        screen_off: breaks.filter(line => line.screen === false).length, skipped: breaks.reduce((sum, line) => sum + (line.skipped || 0), 0),
        by_reason: count(breaks, line => line.first),
        longest: longest ? { t: longest.t, dur_s: longest.dur_s || 0, first: longest.first || null, last: longest.last || null } : null,
      };
    })(),
    crashes: {
      total: crashes.length, by_source: count(crashes, line => line.source || 'unknown'), by_reason: count(crashes.filter(line => line.reason), line => line.reason),
      last: lastCrash ? { t: lastCrash.t, exc: lastCrash.exc || null, root: lastCrash.root || null, msg: lastCrash.msg || null, reason: lastCrash.reason || null, description: lastCrash.description || null, app: lastCrash.app || null, app_frame: appFrame(lastCrash.stack) } : null,
    },
    upload_gap_s: { events: gaps.length, avg: Math.round(avg(gaps)), p90: gaps.length ? Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.9))]) : 0, max: gaps.length ? Math.round(gaps[gaps.length - 1]) : 0 },
  };
}

// The readable text of a summary.
function formatSummary(report) {
  const out = [];
  const add = (title, ...rows) => { out.push(title); for (const row of rows) out.push(`  ${row}`); out.push(''); };
  const p = report.period;
  add(`VPN log: ${p.since || 'no data'} to ${p.until} (${p.hours} h)`, `lines ${report.lines.total} (engine ${report.lines.engine}, phone ${report.lines.phone})${report.lines.dropped ? `, ${report.lines.dropped} lost to the daily cap` : ''}`);
  const pc = report.profile_changes;
  const reloads = report.twin_reloads;
  add('Engine core (the engine proxy)', fmtCounts(report.twin),
    `profile changes ${pc.total}: ${pc.quiet} quiet (servers only, no event), ${pc.normal} normal (event sent)`,
    `reloads in place ${reloads.total}: ${reloads.ok} ok, ${reloads.fell_back_to_restart} fell back to a restart`,
    ...(report.tun_failures ? [`TUN failures: ${fmtCounts(report.tun_failures)}`] : []));
  const ph = report.phone;
  add('Phone',
    `starts ${ph.starts.total}: by mode ${fmtCounts(ph.starts.by_mode)}; by reason ${fmtCounts(ph.starts.by_reason)}`,
    `stops ${ph.stops.total}: ${fmtCounts(ph.stops.by_reason)}; run time ${dur(ph.stops.avg_run_s)} on average`,
    `profile pickups ${ph.profile_pickups.total}: by reason ${fmtCounts(ph.profile_pickups.by_why)}; changed ${ph.profile_pickups.changed}; applied ${fmtCounts(ph.profile_pickups.by_applied)}; refused (the phone could not read it) ${ph.profile_pickups.refused}`,
    `network changes: ${fmtCounts(ph.net)}`,
    `wake-ups (hourly summaries ${ph.poll.reports}): ${ph.poll.polls} polls, ${ph.poll.events} events, ${dur(ph.poll.wait_s)} waiting, ${ph.poll.cuts} cut connections`,
    `devices: ${fmtCounts(ph.devices)}`);
  const br = report.breaks;
  add('Connection breaks (the notifications)', br.total
    ? `${br.total}: ${br.orange} turned the line orange, ${br.start} from a start of the service, ${br.screen_off} began with the screen off${br.skipped ? `, ${br.skipped} more left out by the phone's limit` : ''}`
    : 'none',
    ...(br.total ? [`first reason: ${fmtCounts(br.by_reason)}`, `longest: ${dur(br.longest.dur_s)} from ${br.longest.t}${br.longest.first ? ` (${br.longest.first}${br.longest.last !== br.longest.first ? `, then ${br.longest.last}` : ''})` : ''}`] : []));
  const cr = report.crashes;
  add('Crashes', cr.total ? `${cr.total} (${fmtCounts(cr.by_source)}${Object.keys(cr.by_reason).length ? `; exits: ${fmtCounts(cr.by_reason)}` : ''})` : 'none',
    ...(cr.last ? [`last: ${cr.last.t}${cr.last.app ? `, app ${cr.last.app}` : ''}`, `${cr.last.exc ? `${cr.last.exc}: ${cr.last.msg || ''}` : `${cr.last.reason || 'exit'}: ${cr.last.description || ''}`}`, `${cr.last.root && cr.last.root !== cr.last.exc ? `root cause: ${cr.last.root}; ` : ''}first app frame: ${cr.last.app_frame || 'none'}`] : []),
    ...(cr.total ? ['grouped, with the source names put back: tcli crash list; one crash: tcli crash show <id>'] : []));
  add('Upload delay of the phone\'s events', `${report.upload_gap_s.events} events: ${dur(report.upload_gap_s.avg)} on average, 90% within ${dur(report.upload_gap_s.p90)}, longest ${dur(report.upload_gap_s.max)}`);
  return out.join('\n').replace(/\n+$/, '');
}

// ---- The route log and the rules ----
const clock = iso => String(iso).slice(5, 19).replace('T', ' ');
const routeText = entry => (entry.route === 'direct' ? 'DIRECT' : entry.route === 'reject' ? 'REJECT' : `${entry.group || '?'}${entry.node ? `[${entry.node}]` : ''}`);
const routeLine = entry => `${clock(entry.last || entry.t)}Z  ${entry.app || 'unknown'}  ${entry.host}:${entry.port}/${entry.net}  ${entry.rule || '-'} -> ${routeText(entry)}  ${entry.ok ? 'ok' : `FAILED (${entry.error})`}${entry.n > 1 ? `  x${entry.n}` : ''}`;

// Top hosts per route and the failures of the route log's entries, with the hits of each rule.
function summarizeRoutes(entries, { top = 5 } = {}) {
  const byRoute = {};
  const failures = {};
  const hits = {};
  let total = 0;
  for (const entry of entries) {
    const n = entry.n || 1;
    total += n;
    const route = entry.route === 'proxy' ? `proxy (${entry.group || '?'})` : entry.route;
    byRoute[route] = byRoute[route] || {};
    byRoute[route][entry.host] = (byRoute[route][entry.host] || 0) + n;
    if (entry.ok === false) { const key = `${entry.host} ${entry.error} via ${routeText(entry)}`; failures[key] = (failures[key] || 0) + n; }
    if (entry.rule) hits[entry.rule] = (hits[entry.rule] || 0) + n;
  }
  const first = object => sortedEntries(object).slice(0, top);
  return { total, top_hosts: Object.fromEntries(Object.entries(byRoute).map(([route, hosts]) => [route, first(hosts)])), failures: sortedEntries(failures).slice(0, top * 2), rule_hits: sortedEntries(hits) };
}
function formatRoutes(summary) {
  if (!summary.total) return 'Connections\n  none recorded';
  const out = ['Connections', `  ${summary.total} recorded`];
  for (const [route, hosts] of Object.entries(summary.top_hosts)) out.push(`  ${route}: ${hosts.map(([host, n]) => `${host} ${n}`).join(', ')}`);
  out.push(summary.failures.length ? '  failures:' : '  failures: none');
  for (const [what, n] of summary.failures) out.push(`    ${n}x ${what}`);
  return out.join('\n');
}

function createVpnGroup({ parseArgs, callJson, usage, EXIT }) {
  const SINCE = /^(\d{1,4}[mhd]|\d{4}-\d{2}-\d{2}.*)$/;
  async function fetchLines(ctx, flags, { defaultSince, limit }) {
    const since = flags.since || defaultSince;
    if (!SINCE.test(since) || (/^\d{4}/.test(since) && Number.isNaN(Date.parse(since)))) throw usage('--since is a time like 24h, 7d or 30m, or an ISO date');
    if (flags.src && !['engine', 'phone'].includes(flags.src)) throw usage('--src is engine or phone');
    if (flags.limit !== undefined && !/^\d{1,5}$/.test(flags.limit)) throw usage('--limit is a whole number');
    const answer = await callJson(ctx.relay(), 'GET', '/vpn/log', { query: { since, src: flags.src, kind: flags.kind, limit: flags.limit || limit } });
    return { answer, since };
  }

  async function logCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['since', 'src', 'kind', 'limit'] });
    if (positional.length) throw usage('Usage: tcli vpn log [--since 24h|7d|<ISO>] [--src engine|phone] [--kind k] [--limit N] [--json]');
    const { answer } = await fetchLines(ctx, flags, { defaultSince: '24h', limit: '5000' });
    for (const line of answer.lines) ctx.out(JSON.stringify(line));
    return EXIT.ok;
  }

  async function summaryCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['since'] });
    if (positional.length) throw usage('Usage: tcli vpn summary [--since 24h|7d|<ISO>] [--json]');
    const { answer } = await fetchLines(ctx, flags, { defaultSince: '24h', limit: '20000' });
    const report = summarize(answer.lines, { sinceMs: answer.since ? Date.parse(answer.since) : null });
    // An engine without the route log still gives the rest.
    let routes = null;
    try { routes = summarizeRoutes((await callJson(ctx.relay(), 'GET', '/vpn/routes', { query: { since: flags.since || '24h', limit: '5000' } })).entries); } catch { routes = null; }
    ctx.out(flags.json ? JSON.stringify({ ...report, ...(routes ? { connections: routes } : {}) }, null, 2) : [formatSummary(report), ...(routes ? [formatRoutes(routes)] : [])].join('\n\n'));
    return EXIT.ok;
  }

  async function routesCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['since', 'host', 'app', 'limit'], bools: ['failed', 'direct', 'proxied', 'rejected', 'clear'] });
    if (positional.length || [flags.direct, flags.proxied, flags.rejected].filter(Boolean).length > 1) throw usage('Usage: tcli vpn routes [--since 24h] [--host <text>] [--app <text>] [--failed] [--direct|--proxied|--rejected] [--limit N] [--json] [--clear]');
    if (flags.clear) {
      const answer = await callJson(ctx.relay(), 'DELETE', '/vpn/routes');
      ctx.out(`Cleared the route log of this engine (${answer.removed} files)`);
      return EXIT.ok;
    }
    const since = flags.since || '24h';
    if (!SINCE.test(since)) throw usage('--since is a time like 24h, 7d or 30m, or an ISO date');
    if (flags.limit !== undefined && !/^\d{1,4}$/.test(flags.limit)) throw usage('--limit is a whole number');
    const route = flags.direct ? 'direct' : flags.proxied ? 'proxy' : flags.rejected ? 'reject' : undefined;
    const answer = await callJson(ctx.relay(), 'GET', '/vpn/routes', { query: { since, host: flags.host, app: flags.app, route, failed: flags.failed ? '1' : undefined, limit: flags.limit || '100' } });
    if (flags.json) ctx.out(JSON.stringify(answer.entries, null, 2));
    else if (!answer.entries.length) ctx.out('No connections recorded (is "Record routes" on, and the VPN?)');
    else for (const entry of answer.entries) ctx.out(routeLine(entry));
    return EXIT.ok;
  }

  async function rulesCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['match', 'target', 'type', 'limit'], });
    if (positional.length) throw usage('Usage: tcli vpn rules [--match <host>] [--target <group>] [--type <TYPE>] [--limit N] [--json]');
    if (flags.limit !== undefined && !/^\d{1,6}$/.test(flags.limit)) throw usage('--limit is a whole number');
    const answer = await callJson(ctx.relay(), 'GET', '/vpn/rules', { query: { match: flags.match, target: flags.target, type: flags.type, limit: flags.limit } });
    let entries = [];
    try { entries = (await callJson(ctx.relay(), 'GET', '/vpn/routes', { query: { since: '24h', limit: '5000' } })).entries; } catch { entries = []; }
    const hits = new Map();
    for (const entry of entries) { const key = ruleKeyOfLog(entry.rule); if (key) hits.set(key, (hits.get(key) || 0) + (entry.n || 1)); }
    const rows = answer.rules.map(rule => ({ ...rule, hits: hits.get(ruleKey(rule.type, rule.value)) || 0 }));
    if (flags.json) { ctx.out(JSON.stringify({ ...answer, rules: rows }, null, 2)); return EXIT.ok; }
    const text = rule => `${rule.index}. ${rule.type}${rule.value ? ` ${rule.value}` : ''} -> ${rule.target}  [${rule.source}]`;
    if (answer.match) {
      const m = answer.match;
      ctx.out(m.rule ? `${m.host}: first sure hit is rule ${text(m.rule)}` : `${m.host}: no rule can be said to hit for sure`);
      if (m.unknown_total) {
        ctx.out(`Earlier rules that cannot be decided offline and may hit first (${m.unknown_total}):`);
        for (const rule of m.unknown) ctx.out(`  ${text(rule)}`);
      }
      return EXIT.ok;
    }
    for (const rule of rows) ctx.out(`${text(rule)}${rule.hits ? `  hits ${rule.hits}` : ''}`);
    if (answer.total > rows.length) ctx.out(`... ${answer.total - rows.length} more (--limit)`);
    if (answer.skipped.length) ctx.out(`Own rules not applied (no such group): ${answer.skipped.map(rule => `${rule.value} -> ${rule.target}`).join(', ')}`);
    ctx.out('');
    ctx.out('Groups:');
    for (const group of answer.groups) ctx.out(`  ${group.name} (${group.type}): ${[...group.members, ...group.providers.map(name => `provider ${name}`)].join(', ') || '-'}`);
    return EXIT.ok;
  }

  const COMMANDS = { log: logCommand, summary: summaryCommand, routes: routesCommand, rules: rulesCommand };
  async function run(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "vpn ${commandName}"; see tcli vpn help`);
    return COMMANDS[commandName](ctx, rest);
  }
  return { help: HELP, run };
}

module.exports = { createVpnGroup, summarize, formatSummary, summarizeRoutes, formatRoutes, routeLine, HELP, DAY_MS };
