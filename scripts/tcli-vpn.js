'use strict';
// `tcli vpn ...`: read the VPN log of the main engine from a T-Agent terminal ("The VPN log" in docs/design/vpn-log.md, "tcli" in docs/design/tcli.md), through
// the relay /api/tcli/vpn/log (routes/vpn-log.js). `log` prints the lines, `summary` a readable report of how the VPN worked. Wired into scripts/tcli.js with one
// GROUPS.vpn line; it gets the shared helpers from there. Node built-ins only. The log holds node and group names, counts and times, nothing else.

const HELP = `tcli vpn: read the log of the phone's VPN, to see whether it
works normally and where it can be better. The main engine
writes its node tests, pushes and choices; the phone sends
its own events (starts, switches, dial failures).

Usage: tcli vpn <command> [options]

  log [--since 24h|7d|30m|<ISO date>] [--src engine|phone]
      [--kind <kind>] [--limit N] [--json]
        the lines, oldest first, one JSON object each
        (default: the last 24 hours, at most 5000 lines)
  summary [--since 24h|7d|<ISO date>] [--json]
        a report: pushes per hour (urgent or batched, why),
        rounds, the nodes that flap, group choices, phone
        starts by mode, switches and dial failures, how often
        the engine agreed with the phone, "test now", the
        "engine not reachable" hint, the app's crashes (count,
        last exception and its first app frame), and how long the phone's
        events waited before they were uploaded

Kinds of the engine: round, node, choice, push, push-held,
in-use, node-failed, test-now, twin, profile, dropped.
Kinds of the phone: start, stop, apply, select-switch,
dial-fail, bad-expire, hint, mode-switch, net, poll, profile, crash.

The log is on the main engine: run this there (or through
tcli engine). Files are kept 14 days.

Exit codes: 0 ok, 1 usage, 2 not in a T-Agent terminal,
4 server, network or "not the main engine".
`;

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

// The report data from the lines of the log. `endMs`: the end of the period (for a node that is still dead). Pure: the tests use it on a fixture.
function summarize(lines, { sinceMs = null, endMs = Date.now() } = {}) {
  const at = line => Date.parse(line.t);
  const ok = lines.filter(line => line && typeof line.kind === 'string' && Number.isFinite(at(line)));
  ok.sort((a, b) => at(a) - at(b));
  const of = kind => ok.filter(line => line.kind === kind);
  const first = ok.length ? at(ok[0]) : null;
  const startMs = sinceMs !== null ? Math.min(sinceMs, first === null ? sinceMs : first) : first;
  // The rates divide by the span the lines really cover (first to last line), not by the asked window: a log that is shorter than `--since` would look quiet.
  const last = ok.length ? at(ok[ok.length - 1]) : null;
  const hours = Math.max(1 / 60, first === null || last === null ? 0 : (last - first) / 3_600_000);

  const pushes = of('push');
  const perHour = count(pushes, line => new Date(at(line)).toISOString().slice(0, 13));
  const busiest = sortedEntries(perHour)[0] || null;
  const rounds = of('round');

  // Nodes: state changes and the time spent dead.
  const nodes = {};
  for (const line of of('node')) {
    const entry = nodes[line.node] || (nodes[line.node] = { changes: 0, deadMs: 0, deadSince: null });
    entry.changes += 1;
    if (line.to === 'dead' && entry.deadSince === null) entry.deadSince = at(line);
    if (line.to === 'alive' && entry.deadSince !== null) { entry.deadMs += at(line) - entry.deadSince; entry.deadSince = null; }
  }
  for (const entry of Object.values(nodes)) if (entry.deadSince !== null) { entry.deadMs += Math.max(0, endMs - entry.deadSince); entry.stillDead = true; }
  const flapping = Object.entries(nodes).map(([node, entry]) => ({ node, changes: entry.changes, dead_s: Math.round(entry.deadMs / 1000), still_dead: Boolean(entry.stillDead) }))
    .sort((a, b) => b.changes - a.changes || b.dead_s - a.dead_s || (a.node < b.node ? -1 : 1)).slice(0, 8);

  const choices = {};
  for (const line of of('choice')) {
    const entry = choices[line.group] || (choices[line.group] = { changes: 0, reasons: {} });
    entry.changes += 1;
    entry.reasons[line.reason] = (entry.reasons[line.reason] || 0) + 1;
  }

  const nodeFailed = of('node-failed');
  const testNow = of('test-now');
  const hints = of('hint');
  let hintSeconds = 0;
  for (const line of hints) if (line.shown === false && Number.isFinite(line.for_s)) hintSeconds += line.for_s;

  const gaps = ok.filter(line => line.src === 'phone' && typeof line.up === 'string' && Number.isFinite(Date.parse(line.up))).map(line => Math.max(0, (Date.parse(line.up) - at(line)) / 1000)).sort((a, b) => a - b);
  const polls = of('poll');
  const starts = of('start');
  const stops = of('stop');
  const dialFails = of('dial-fail');
  const crashes = of('crash');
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
    pushes: {
      total: pushes.length, urgent: pushes.filter(line => line.urgent).length, batched: pushes.filter(line => !line.urgent).length,
      per_hour: round1(pushes.length / hours), busiest_hour: busiest ? { hour: busiest[0], pushes: busiest[1] } : null,
      reasons: count(pushes, line => `${line.urgent ? 'urgent' : 'batch'}:${line.reason}`), with_data: pushes.filter(line => line.with_data).length,
      held: of('push-held').length,
    },
    rounds: { total: rounds.length, avg_ms: Math.round(avg(rounds.map(line => line.ms).filter(Number.isFinite))), avg_alive: round1(avg(rounds.map(line => line.alive).filter(Number.isFinite))), avg_dead: round1(avg(rounds.map(line => line.dead).filter(Number.isFinite))), retests: rounds.reduce((sum, line) => sum + (line.retests || 0), 0) },
    flapping_nodes: flapping,
    choices,
    in_use_changes: of('in-use').length,
    node_failed: { total: nodeFailed.length, engine_agreed: nodeFailed.filter(line => line.retest === 'dead').length, engine_disagreed: nodeFailed.filter(line => line.retest === 'alive').length, error: nodeFailed.filter(line => line.retest === 'error').length },
    test_now: { total: testNow.length, fresh: testNow.filter(line => line.fresh).length, joined: testNow.filter(line => line.joined).length, avg_ms: Math.round(avg(testNow.filter(line => line.fresh).map(line => line.ms).filter(Number.isFinite))) },
    twin: count(of('twin'), line => (line.reason ? `${line.event}:${line.reason}` : line.event)),
    profile_changes: (() => { const list = of('profile').filter(line => line.src === 'engine'); return { total: list.length, quiet: list.filter(line => line.quiet === true).length, normal: list.filter(line => line.quiet !== true).length }; })(),
    twin_reloads: (() => { const list = of('twin').filter(line => line.event === 'reload'); return { total: list.length, ok: list.filter(line => line.ok === true).length, fell_back_to_restart: list.filter(line => line.ok === false).length }; })(),
    phone: {
      starts: { total: starts.length, by_mode: count(starts, line => line.mode), by_reason: count(starts, line => line.reason), test_now: count(starts, line => line.test_now) },
      stops: { total: stops.length, by_reason: count(stops, line => line.reason), avg_run_s: Math.round(avg(stops.map(line => line.run_s).filter(Number.isFinite))) },
      applies: of('apply').length,
      profile_pickups: (() => { const list = of('profile').filter(line => line.src === 'phone'); return { total: list.length, by_why: count(list, line => line.why), changed: list.filter(line => line.changed === true).length, by_applied: count(list, line => line.applied), refused: list.filter(line => line.applied === 'refused').length }; })(),
      select_switches: { total: of('select-switch').length, by_why: count(of('select-switch'), line => line.why), by_node: count(of('select-switch'), line => line.to) },
      dial_failures: { total: dialFails.length, by_node: count(dialFails, line => line.node), local_test: count(dialFails, line => line.local_test), bad_expired: count(of('bad-expire'), line => line.retest) },
      hint: { shown: hints.filter(line => line.shown).length, seconds: Math.round(hintSeconds) },
      mode_switches: count(of('mode-switch'), line => line.to),
      net: count(of('net'), line => line.type),
      poll: { reports: polls.length, polls: polls.reduce((sum, line) => sum + (line.polls || 0), 0), events: polls.reduce((sum, line) => sum + (line.events || 0), 0), wait_s: polls.reduce((sum, line) => sum + (line.wait_s || 0), 0), cuts: polls.reduce((sum, line) => sum + (line.cuts || 0), 0) },
      devices: count(ok.filter(line => line.src === 'phone'), line => line.dev || 'unknown'),
    },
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
  const push = report.pushes;
  add('Pushes of vpn-nodes',
    `${push.total} in all: ${push.urgent} urgent, ${push.batched} batched (${push.per_hour} per hour; ${push.with_data} carried the data)`,
    `why: ${fmtCounts(push.reasons)}`,
    `busiest hour: ${push.busiest_hour ? `${push.busiest_hour.hour}:00 UTC with ${push.busiest_hour.pushes}` : 'none'}; changes held for the batch: ${push.held}`);
  const r = report.rounds;
  add('Node rounds', `${r.total} rounds, ${r.avg_ms} ms each on average; ${r.avg_alive} nodes alive and ${r.avg_dead} dead on average; ${r.retests} retests`);
  add('Nodes that change state most', ...(report.flapping_nodes.length ? report.flapping_nodes.map(n => `${n.node}: ${n.changes} changes, dead for ${dur(n.dead_s)}${n.still_dead ? ' (still dead)' : ''}`) : ['none']));
  add('Group choices', ...(Object.keys(report.choices).length ? Object.entries(report.choices).map(([group, c]) => `${group}: ${c.changes} changes (${fmtCounts(c.reasons)})`) : ['no change']));
  add('Phone reports and the engine', `nodes in use changed ${report.in_use_changes} times`,
    `node-failed reports ${report.node_failed.total}: the engine agreed ${report.node_failed.engine_agreed} times (node dead), disagreed ${report.node_failed.engine_disagreed} (node works from the engine), errors ${report.node_failed.error}`,
    `test now ${report.test_now.total} times: ${report.test_now.fresh} fresh (${report.test_now.avg_ms} ms), ${report.test_now.joined} joined a round`);
  const pc = report.profile_changes;
  const tr = report.twin_reloads;
  add('Engine core (twin)', fmtCounts(report.twin),
    `profile changes ${pc.total}: ${pc.quiet} quiet (servers only, no event), ${pc.normal} normal (event sent)`,
    `twin reloads in place ${tr.total}: ${tr.ok} ok, ${tr.fell_back_to_restart} fell back to a restart`);
  const ph = report.phone;
  add('Phone',
    `starts ${ph.starts.total}: by mode ${fmtCounts(ph.starts.by_mode)}; by reason ${fmtCounts(ph.starts.by_reason)}; test now ${fmtCounts(ph.starts.test_now)}`,
    `stops ${ph.stops.total}: ${fmtCounts(ph.stops.by_reason)}; run time ${dur(ph.stops.avg_run_s)} on average`,
    `engine choices applied ${ph.applies} times`,
    `profile pickups ${ph.profile_pickups.total}: by reason ${fmtCounts(ph.profile_pickups.by_why)}; changed ${ph.profile_pickups.changed}; applied ${fmtCounts(ph.profile_pickups.by_applied)}; refused (the phone could not read it) ${ph.profile_pickups.refused}`,
    `select switches ${ph.select_switches.total}: ${fmtCounts(ph.select_switches.by_why)}; to node: ${fmtCounts(ph.select_switches.by_node)}`,
    `dial failures ${ph.dial_failures.total}: local test ${fmtCounts(ph.dial_failures.local_test)}; by node ${fmtCounts(ph.dial_failures.by_node)}; bad marks expired ${fmtCounts(ph.dial_failures.bad_expired)}`,
    `"engine not reachable" hint shown ${ph.hint.shown} times, ${dur(ph.hint.seconds)} in all`,
    `mode switches by hand: ${fmtCounts(ph.mode_switches)}; network changes: ${fmtCounts(ph.net)}`,
    `wake-ups (hourly summaries ${ph.poll.reports}): ${ph.poll.polls} polls, ${ph.poll.events} events, ${dur(ph.poll.wait_s)} waiting, ${ph.poll.cuts} cut connections`,
    `devices: ${fmtCounts(ph.devices)}`);
  const cr = report.crashes;
  add('Crashes', cr.total ? `${cr.total} (${fmtCounts(cr.by_source)}${Object.keys(cr.by_reason).length ? `; exits: ${fmtCounts(cr.by_reason)}` : ''})` : 'none',
    ...(cr.last ? [`last: ${cr.last.t}${cr.last.app ? `, app ${cr.last.app}` : ''}`, `${cr.last.exc ? `${cr.last.exc}: ${cr.last.msg || ''}` : `${cr.last.reason || 'exit'}: ${cr.last.description || ''}`}`, `${cr.last.root && cr.last.root !== cr.last.exc ? `root cause: ${cr.last.root}; ` : ''}first app frame: ${cr.last.app_frame || 'none'}`] : []),
    ...(cr.total ? ['grouped, with the source names put back: tcli crash list; one crash: tcli crash show <id>'] : []));
  add('Upload delay of the phone\'s events', `${report.upload_gap_s.events} events: ${dur(report.upload_gap_s.avg)} on average, 90% within ${dur(report.upload_gap_s.p90)}, longest ${dur(report.upload_gap_s.max)}`);
  return out.join('\n').replace(/\n+$/, '');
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
    ctx.out(flags.json ? JSON.stringify(report, null, 2) : formatSummary(report));
    return EXIT.ok;
  }

  const COMMANDS = { log: logCommand, summary: summaryCommand };
  async function run(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "vpn ${commandName}"; see tcli vpn help`);
    return COMMANDS[commandName](ctx, rest);
  }
  return { help: HELP, run };
}

module.exports = { createVpnGroup, summarize, formatSummary, HELP, DAY_MS };
