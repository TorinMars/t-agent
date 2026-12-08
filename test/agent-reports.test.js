// The agent reports service (services/agent-reports.js): validation and limits, fields the server sets (a client cannot), the repeat check
// (count and occurrences, not across closed reports), secret refusal, the per-terminal rate limit, pruning, status changes with their history, and the
// merge of the settings-sync adapters (last writer wins per report, tombstones).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAgentReports, AgentReportError, LIMITS } = require('../services/agent-reports');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-01T10:00:00Z');

function store({ engine = { id: 'eng-A', name: 'A01' }, agent = 'claude', seed = 0 } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const state = { clock: T0, n: seed };
  const changes = [];
  const service = createAgentReports({
    db, now: () => state.clock, engine: () => engine, version: () => '2.222.1', platform: () => 'darwin', agentOf: () => agent,
    randomId: () => `r-${(0x10000000 + (state.n += 1)).toString(16)}`,
    settingChanged: group => changes.push(group),
  });
  return { db, service, state, changes, tick: ms => { state.clock += ms; } };
}
const here = { task_id: 12, terminal_id: 'term-a' };
const bug = (extra = {}) => ({ kind: 'bug', title: 'oss put fails on a space', body: 'put refuses the key', ...extra });
const code = expected => error => error instanceof AgentReportError && error.code === expected;

test('a report keeps what the reporter says and gets everything else from the server', () => {
  const { service, changes } = store();
  const { report, deduplicated } = service.create(bug({
    expected: 'it uploads', steps: '1. run it', area: 'tcli oss', severity: 'high', command: "tcli oss put a.txt 'my dir/a.txt'", exit_code: 1, error: 'tcli: INVALID_KEY',
  }), here);
  assert.equal(deduplicated, false);
  assert.match(report.id, /^r-[0-9a-f]{8}$/);
  assert.equal(report.kind, 'bug');
  assert.equal(report.title, 'oss put fails on a space');
  assert.equal(report.severity, 'high');
  assert.equal(report.exit_code, 1);
  assert.deepEqual(report.engine, { id: 'eng-A', name: 'A01' });
  assert.equal(report.t_agent_version, '2.222.1');
  assert.equal(report.platform, 'darwin');
  assert.equal(report.task_id, 12);
  assert.equal(report.terminal_id, 'term-a');
  assert.equal(report.agent, 'claude');
  assert.equal(report.status, 'open');
  assert.equal(report.count, 1);
  assert.equal(report.created_at, new Date(T0).toISOString());
  assert.equal(report.occurrences.length, 1);
  assert.deepEqual(report.history, []);
  assert.equal(report.updated_by, 'eng-A');
  assert.equal(report.version, 1);
  assert.deepEqual(changes, ['agent-reports']);
  assert.equal(service.get(report.id).title, report.title);
});

test('the server-set fields of the input are ignored, whatever the client sends', () => {
  const { service } = store();
  const { report } = service.create(bug({
    id: 'r-deadbeef', engine: { id: 'evil', name: 'Evil' }, t_agent_version: '9.9.9', platform: 'plan9', task_id: 99, terminal_id: 'other', agent: 'codex',
    created_at: '2000-01-01T00:00:00.000Z', count: 50, occurrences: [{ at: 'x' }], status: 'fixed', fixed_in: '9.9.9', history: [{ x: 1 }], updated_at: 1, updated_by: 'evil', version: 77,
  }), here);
  assert.notEqual(report.id, 'r-deadbeef');
  assert.equal(report.engine.id, 'eng-A');
  assert.equal(report.t_agent_version, '2.222.1');
  assert.equal(report.platform, 'darwin');
  assert.equal(report.task_id, 12);
  assert.equal(report.terminal_id, 'term-a');
  assert.equal(report.agent, 'claude');
  assert.equal(report.created_at, new Date(T0).toISOString());
  assert.equal(report.count, 1);
  assert.equal(report.status, 'open');
  assert.equal(report.fixed_in, undefined);
  assert.deepEqual(report.history, []);
  assert.equal(report.updated_by, 'eng-A');
  assert.equal(report.version, 1);
});

test('validation: kind, required title and body, severity, exit code, one-line title and area', () => {
  const { service } = store();
  assert.throws(() => service.create(bug({ kind: 'idea' }), here), code('INVALID_REPORT'));
  assert.throws(() => service.create(bug({ title: '   ' }), here), e => code('INVALID_REPORT')(e) && /title/.test(e.message));
  assert.throws(() => service.create(bug({ body: '' }), here), e => code('INVALID_REPORT')(e) && /body/.test(e.message));
  assert.throws(() => service.create(bug({ severity: 'urgent' }), here), code('INVALID_REPORT'));
  assert.throws(() => service.create(bug({ exit_code: 'x' }), here), code('INVALID_REPORT'));
  assert.throws(() => service.create(bug({ body: 42 }), here), code('INVALID_REPORT'));
  assert.throws(() => service.create('text', here), code('INVALID_REPORT'));
  assert.throws(() => service.create(bug(), {}), code('INVALID_REPORT'), 'a report needs the terminal it comes from');
  const { report } = service.create(bug({ title: 'two\nlines   here', area: ' tcli\toss ', exit_code: '3' }), here);
  assert.equal(report.title, 'two lines here');
  assert.equal(report.area, 'tcli oss');
  assert.equal(report.exit_code, 3);
  assert.equal(report.severity, 'normal', 'normal is the default severity');
  assert.equal(service.create({ kind: 'request', title: 'a feature', body: 'I want it' }, here).report.kind, 'request');
});

test('limits: the title in characters, each text in bytes, the whole report in bytes', () => {
  const { service } = store();
  assert.doesNotThrow(() => service.create(bug({ title: 'x'.repeat(200) }), here));
  assert.throws(() => service.create(bug({ title: 'y'.repeat(201) }), here), code('REPORT_TOO_LARGE'));
  assert.throws(() => service.create(bug({ area: 'a'.repeat(81) }), here), code('REPORT_TOO_LARGE'));
  assert.doesNotThrow(() => service.create(bug({ title: 'ok one', body: 'b'.repeat(16 * 1024) }), here));
  assert.throws(() => service.create(bug({ title: 'ok two', body: 'b'.repeat(16 * 1024 + 1) }), here), code('REPORT_TOO_LARGE'));
  assert.doesNotThrow(() => service.create(bug({ title: 'chinese ok', body: String.fromCharCode(0x4e2d).repeat(5000) }), here), '15000 bytes of CJK text fit');
  assert.throws(() => service.create(bug({ title: 'cjk big', body: String.fromCharCode(0x4e2d).repeat(6000) }), here), code('REPORT_TOO_LARGE'), 'the limit is in bytes');
  const big = 'z'.repeat(16 * 1024);
  assert.throws(() => service.create(bug({ title: 'whole', body: big, expected: big, steps: big, error: big, command: big }), here), e => code('REPORT_TOO_LARGE')(e) && /whole report/.test(e.message));
});

test('the same report again, still open, is counted on the first one (case, spacing and punctuation do not matter)', () => {
  const { service, state, tick } = store();
  const first = service.create(bug({ area: 'tcli oss' }), here);
  tick(1000);
  const again = service.create(bug({ title: '  OSS put fails, on a SPACE! ', area: 'TCLI  oss', body: 'different words' }), { task_id: 30, terminal_id: 'term-z' });
  assert.equal(again.deduplicated, true);
  assert.equal(again.report.id, first.report.id);
  assert.equal(again.report.count, 2);
  assert.equal(again.report.occurrences.length, 2);
  assert.deepEqual(again.report.occurrences[1], { engine: { id: 'eng-A', name: 'A01' }, task_id: 30, terminal_id: 'term-z', at: new Date(state.clock).toISOString() });
  assert.equal(again.report.body, 'put refuses the key', 'the first words stay');
  assert.equal(service.list({ status: 'all' }).total, 1);
  // Another area, another kind, another title: new reports.
  assert.equal(service.create(bug({ area: 'page' }), here).deduplicated, false);
  assert.equal(service.create({ kind: 'request', title: bug().title, body: 'x', area: 'tcli oss' }, here).deduplicated, false);
  assert.equal(service.create(bug({ title: 'something else', area: 'tcli oss' }), here).deduplicated, false);
});

test('an accepted report still counts repeats; a closed one does not, and a new report is made', () => {
  const { service, tick } = store();
  const first = service.create(bug(), here).report;
  tick(10);
  service.update(first.id, { status: 'accepted' }, here);
  assert.equal(service.create(bug(), here).deduplicated, true, 'accepted is not closed');
  for (const status of ['fixed', 'wontfix']) {
    tick(10);
    service.update(first.id, status === 'fixed' ? { status, fixed_in: '2.223.0' } : { status }, here);
    const after = service.create(bug(), here);
    assert.equal(after.deduplicated, false, `${status} is closed`);
    assert.notEqual(after.report.id, first.id);
    service.remove(after.report.id);
  }
  tick(10);
  const other = service.create(bug({ title: 'the other one' }), here).report;
  service.update(first.id, { duplicate_of: other.id }, here);
  assert.equal(service.create(bug(), here).deduplicated, false, 'a duplicate is closed');
});

test('only the last 20 occurrences are kept; the count keeps going', () => {
  const { service, tick } = store();
  const first = service.create(bug(), here).report;
  for (let i = 0; i < 25; i += 1) { tick(5); service.create(bug(), { task_id: 12, terminal_id: `t${i}` }); }
  const report = service.get(first.id);
  assert.equal(report.count, 26);
  assert.equal(report.occurrences.length, LIMITS.occurrences);
  assert.equal(report.occurrences.at(-1).terminal_id, 't24');
});

test('a secret is refused with REPORT_HAS_SECRET, naming the field; a token inside a text is masked first', () => {
  const { service } = store();
  const check = (extra, field) => assert.throws(() => service.create(bug(extra), here), e => code('REPORT_HAS_SECRET')(e) && e.message.startsWith(`${field}:`), field);
  check({ body: 'my key is sk-live-ABCDEFGHIJKLMNOPQRSTUVWX1234' }, 'body');
  check({ error: 'failed with ghp_abcdefghijklmnopqrstuvwxyz0123456789' }, 'error');
  check({ command: 'curl -H "X-Key: AKIA_ABCDEFGHIJKLMNOPQRSTUV12"' }, 'command');
  check({ title: 'token abcdefghijklmnopqrstuvwxyz0123456789ABCD leaks' }, 'title');
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const masked = service.create(bug({ title: 'jwt report', error: `HTTP 401 with Authorization: Bearer abcdef123456 and ${jwt}` }), here).report;
  assert.ok(!masked.error.includes('abcdef123456'), 'the bearer token is masked');
  assert.ok(!masked.error.includes(jwt), 'the jwt is masked');
  assert.match(masked.error, /HTTP 401 with Authorization: Bearer <redacted:\d+> and <redacted:\d+>/);
  assert.equal(service.list({ status: 'all' }).total, 1, 'nothing was stored by the refusals');
});

test('at most 30 new reports per terminal in 24 hours: REPORT_TOO_MANY; repeats do not count; another terminal and the next day are free', () => {
  const { service, tick } = store();
  for (let i = 0; i < LIMITS.perTerminalPerDay; i += 1) { tick(1000); service.create(bug({ title: `problem ${i}` }), here); }
  assert.throws(() => service.create(bug({ title: 'one more' }), here), e => code('REPORT_TOO_MANY')(e) && e.statusCode === 429);
  assert.equal(service.create(bug({ title: 'problem 3' }), here).deduplicated, true, 'a repeat is not a new report');
  assert.doesNotThrow(() => service.create(bug({ title: 'one more' }), { task_id: 12, terminal_id: 'term-b' }), 'another terminal');
  assert.doesNotThrow(() => service.create(bug({ title: 'another task' }), { task_id: 13, terminal_id: 'term-a' }), 'another task');
  tick(DAY);
  assert.doesNotThrow(() => service.create(bug({ title: 'one more' }), here), 'a day later');
});

test('list: default open and accepted, newest first; filters; mine; since; limit', () => {
  const { service, tick } = store();
  const make = (extra, origin = here) => { tick(60_000); return service.create(extra, origin).report; };
  const a = make(bug({ title: 'first bug', area: 'tcli oss' }));
  const b = make({ kind: 'request', title: 'a wish', body: 'x', area: 'page' }, { task_id: 5, terminal_id: 'other' });
  const c = make(bug({ title: 'third bug', area: 'tcli notify' }));
  const d = make(bug({ title: 'old fixed', area: 'android' }));
  service.update(d.id, { fixed_in: '2.223.0' }, here);
  service.update(b.id, { status: 'accepted' }, here);
  const ids = filters => service.list(filters, here).reports.map(item => item.id);
  assert.deepEqual(ids({}), [c.id, b.id, a.id], 'newest first, fixed left out');
  assert.deepEqual(ids({ status: 'all' }), [d.id, c.id, b.id, a.id]);
  assert.deepEqual(ids({ status: 'fixed' }), [d.id]);
  assert.deepEqual(ids({ status: 'accepted' }), [b.id]);
  assert.deepEqual(ids({ kind: 'request' }), [b.id]);
  assert.deepEqual(ids({ area: 'TCLI' }), [c.id, a.id], 'a part of the area, any case');
  assert.deepEqual(ids({ mine: true }), [c.id, a.id], 'made from this terminal');
  assert.deepEqual(ids({ limit: 1 }), [c.id]);
  assert.equal(service.list({ limit: 1 }, here).total, 3);
  assert.deepEqual(ids({ since: '2m' }).length, 2, 'the last two minutes: c and b');
  assert.deepEqual(ids({ since: '2026-12-01T10:01:30Z' }), [c.id, b.id]);
  assert.throws(() => service.list({ since: 'soon' }, here), code('INVALID_REPORT'));
  assert.throws(() => service.list({ status: 'nope' }, here), code('INVALID_REPORT'));
  assert.throws(() => service.list({ kind: 'nope' }, here), code('INVALID_REPORT'));
  assert.throws(() => service.list({ limit: 0 }, here), code('INVALID_REPORT'));
  const item = service.list({}, here).reports[0];
  assert.deepEqual(Object.keys(item).sort(), ['area', 'count', 'created_at', 'engine', 'id', 'kind', 'severity', 'status', 't_agent_version', 'title', 'updated_at'].sort(), 'a summary has no text bodies');
});

test('--mine counts a terminal that repeated a report made by another', () => {
  const { service } = store();
  const first = service.create(bug(), { task_id: 5, terminal_id: 'other' }).report;
  assert.deepEqual(service.list({ mine: true }, here).reports, []);
  service.create(bug(), here);
  assert.deepEqual(service.list({ mine: true }, here).reports.map(item => item.id), [first.id]);
});

test('update: status, fixed_in, note and duplicate_of, with a history of who changed what', () => {
  const { service, tick } = store();
  const a = service.create(bug(), here).report;
  const b = service.create(bug({ title: 'the first one' }), here).report;
  tick(1000);
  const there = { task_id: 40, terminal_id: 'dev' };
  const accepted = service.update(a.id, { status: 'accepted', note: 'will do' }, there);
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.resolution_note, 'will do');
  assert.equal(accepted.version, 2);
  assert.deepEqual(accepted.history, [{ by: { engine: { id: 'eng-A', name: 'A01' }, task_id: 40, terminal_id: 'dev' }, at: new Date(T0 + 1000).toISOString(), from: 'open', to: 'accepted', note: 'will do' }]);
  tick(1000);
  const fixed = service.update(a.id, { fixed_in: 'v2.223.0', note: 'checked the key' }, there);
  assert.equal(fixed.status, 'fixed', 'fixed_in alone means fixed');
  assert.equal(fixed.fixed_in, '2.223.0', 'a leading v is dropped');
  assert.equal(fixed.history.length, 2);
  tick(1000);
  const reopened = service.update(a.id, { status: 'open' }, there);
  assert.equal(reopened.fixed_in, undefined, 'fixed_in goes with the status');
  assert.equal(reopened.resolution_note, 'checked the key', 'the last note stays');
  tick(1000);
  const dup = service.update(a.id, { duplicate_of: b.id }, there);
  assert.equal(dup.status, 'duplicate');
  assert.equal(dup.duplicate_of, b.id);
  const noteOnly = service.update(a.id, { note: 'see the other' }, there);
  assert.equal(noteOnly.status, 'duplicate');
  assert.equal(noteOnly.history.at(-1).from, 'duplicate');
  assert.equal(noteOnly.history.at(-1).to, 'duplicate');
  // Refusals.
  assert.throws(() => service.update(a.id, {}, there), code('INVALID_REPORT'));
  assert.throws(() => service.update(a.id, { status: 'done' }, there), code('INVALID_REPORT'));
  assert.throws(() => service.update(a.id, { status: 'fixed', fixed_in: 'soon' }, there), code('INVALID_REPORT'));
  assert.throws(() => service.update(a.id, { status: 'open', fixed_in: '2.1.0' }, there), code('INVALID_REPORT'), 'fixed_in only for fixed');
  assert.throws(() => service.update(b.id, { status: 'duplicate' }, there), code('INVALID_REPORT'), 'a duplicate names the report it repeats');
  assert.throws(() => service.update(b.id, { duplicate_of: b.id }, there), code('INVALID_REPORT'));
  assert.throws(() => service.update(b.id, { duplicate_of: 'r-00000000' }, there), code('REPORT_NOT_FOUND'));
  assert.throws(() => service.update('r-00000000', { status: 'open' }, there), e => code('REPORT_NOT_FOUND')(e) && e.statusCode === 404);
  assert.throws(() => service.update(b.id, { status: 'accepted', note: 'token sk-live-ABCDEFGHIJKLMNOPQRSTUVWX1234' }, there), code('REPORT_HAS_SECRET'));
  assert.equal(service.get(b.id).status, 'open', 'a refused change leaves the report as it was');
});

test('the history keeps the newest 50 steps', () => {
  const { service, tick } = store();
  const a = service.create(bug(), here).report;
  for (let i = 0; i < 60; i += 1) { tick(1); service.update(a.id, { status: i % 2 ? 'open' : 'accepted', note: `step ${i}` }, here); }
  const history = service.get(a.id).history;
  assert.equal(history.length, LIMITS.history);
  assert.equal(history.at(-1).note, 'step 59');
  assert.equal(history[0].note, 'step 10');
});

test('remove leaves a tombstone; show of a missing report is null', () => {
  const { service, db, changes } = store();
  const a = service.create(bug(), here).report;
  assert.deepEqual(service.remove(a.id), { removed: true, id: a.id });
  assert.equal(service.get(a.id), null);
  assert.throws(() => service.remove(a.id), code('REPORT_NOT_FOUND'));
  assert.throws(() => service.remove('nope'), code('INVALID_REPORT'));
  assert.ok(JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get('agent_reports_tombstones_v1').value)[a.id].updated_at > 0);
  assert.equal(changes.filter(group => group === 'agent-reports').length, 2);
  assert.equal(service.get('../x'), null);
});

test('closed reports older than 180 days are pruned (with a tombstone); open ones are kept', () => {
  const { service, tick } = store();
  const closed = service.create(bug({ title: 'closed old' }), here).report;
  const open = service.create(bug({ title: 'open old' }), here).report;
  const recent = service.create(bug({ title: 'closed recent' }), here).report;
  service.update(closed.id, { status: 'wontfix' }, here);
  tick(100 * DAY);
  service.update(recent.id, { status: 'wontfix' }, here);
  tick(100 * DAY); // `closed` is 200 days since its last change, `recent` 100
  assert.equal(service.prune(), 1);
  assert.equal(service.get(closed.id), null);
  assert.ok(service.get(open.id));
  assert.ok(service.get(recent.id));
  assert.ok(service.exportForSync().tombstones[closed.id], 'the removal travels');
});

test('over 1000 reports: the oldest closed ones go first, then the oldest others', () => {
  const { service, db, state } = store();
  const entry = (n, status, at) => {
    const id = `r-${(0x20000000 + n).toString(16)}`;
    const value = { id, kind: 'bug', title: `t${n}`, body: 'b', severity: 'normal', status, count: 1, created_at: new Date(at).toISOString(), updated_at: at, updated_by: 'x', version: 1, engine: { id: 'eng-B', name: 'B' }, occurrences: [], history: [] };
    db.prepare('INSERT INTO system_state (key, value) VALUES (?, ?)').run(`agent_report_v1:${id}`, JSON.stringify(value));
    return id;
  };
  const closedIds = [];
  for (let i = 0; i < 1000; i += 1) {
    const closed = i % 10 === 0;
    const id = entry(i, closed ? 'fixed' : 'open', T0 - (1000 - i) * 1000);
    if (closed) closedIds.push(id);
  }
  assert.equal(service.prune(), 0, '1000 is the limit');
  const open = service.create(bug({ title: 'the newest' }), here).report;
  assert.equal(service.list({ status: 'all', limit: 1000 }).total, 1000);
  assert.equal(service.get(closedIds[0]), null, 'the oldest closed one went');
  assert.ok(service.get(closedIds[1]));
  assert.ok(service.get(open.id));
  // Only open ones left over the limit: the oldest of them go.
  for (const id of closedIds) db.prepare('DELETE FROM system_state WHERE key = ?').run(`agent_report_v1:${id}`);
  for (let i = 1000; i < 1100; i += 1) entry(i, 'open', T0 + i);
  state.clock += 10;
  service.prune();
  const left = service.list({ status: 'all', limit: 1000 });
  assert.equal(left.total, 1000);
  assert.ok(service.get(open.id), 'the report made now is kept');
});

test('the total size of all reports is capped, so the synced value stays small', () => {
  const { service, tick } = store();
  const big = 'x'.repeat(15 * 1024);
  const ids = [];
  for (let i = 0; i < 150; i += 1) {
    tick(1000);
    ids.push(service.create(bug({ title: `big ${i}`, body: big, expected: big, steps: big }), { task_id: 12 + i, terminal_id: 'term-a' }).report.id);
  }
  const exported = service.exportForSync();
  assert.ok(Buffer.byteLength(JSON.stringify(exported)) <= LIMITS.totalBytes + 64 * 1024);
  assert.ok(Object.keys(exported.reports).length < 150);
  assert.ok(exported.reports[ids.at(-1)], 'the newest is kept');
});

// ---- Sync adapters ----
function pair() {
  const a = store({ engine: { id: 'eng-A', name: 'A01' } });
  const b = store({ engine: { id: 'eng-B', name: 'B01' }, seed: 0x4000 });
  return { a, b };
}

test('export is null without reports; import of null or a peer without the feature does nothing', () => {
  const { service } = store();
  assert.equal(service.exportForSync(), null);
  assert.equal(service.importFromSync(null), false);
  assert.equal(service.importFromSync(undefined), false);
  assert.throws(() => service.importFromSync('text'), code('INVALID_REPORT'));
  assert.equal(service.importFromSync({}), false);
});

test('a report made on A reaches B with the engine it came from; an update on B reaches A (last writer wins)', () => {
  const { a, b } = pair();
  const made = a.service.create(bug({ area: 'tcli oss' }), here).report;
  assert.equal(b.service.importFromSync(a.service.exportForSync()), true);
  const onB = b.service.get(made.id);
  assert.equal(onB.engine.name, 'A01', 'it says where it came from');
  assert.equal(b.service.list({}, { task_id: 1, terminal_id: 'x' }).reports[0].engine.name, 'A01');
  assert.equal(b.service.importFromSync(a.service.exportForSync()), false, 'the same set again changes nothing');

  b.tick(5000);
  b.service.update(made.id, { status: 'accepted', note: 'on it' }, { task_id: 1, terminal_id: 'dev' });
  assert.equal(a.service.importFromSync(b.service.exportForSync()), true);
  const onA = a.service.get(made.id);
  assert.equal(onA.status, 'accepted');
  assert.equal(onA.history[0].by.engine.name, 'B01', 'the history says who changed it');
  // An older copy never beats a newer one.
  assert.equal(b.service.importFromSync({ reports: { [made.id]: made }, tombstones: {} }), false);
  assert.equal(b.service.get(made.id).status, 'accepted');
});

test('a tie in time goes to the greater writer, the same on both sides', () => {
  const { a, b } = pair();
  const made = a.service.create(bug(), here).report;
  b.service.importFromSync(a.service.exportForSync());
  a.tick(10); b.tick(10);
  a.state.clock = b.state.clock; // the same millisecond
  a.service.update(made.id, { status: 'accepted' }, here);
  b.service.update(made.id, { status: 'wontfix' }, here);
  const fromA = a.service.exportForSync();
  const fromB = b.service.exportForSync();
  a.service.importFromSync(fromB);
  b.service.importFromSync(fromA);
  assert.equal(a.service.get(made.id).status, b.service.get(made.id).status);
  assert.equal(a.service.get(made.id).status, 'wontfix', 'eng-B is greater than eng-A');
});

test('a removal travels as a tombstone and beats an older copy; a later change beats the tombstone', () => {
  const { a, b } = pair();
  const made = a.service.create(bug(), here).report;
  b.service.importFromSync(a.service.exportForSync());
  a.tick(1000);
  a.service.remove(made.id);
  assert.equal(b.service.importFromSync(a.service.exportForSync()), true);
  assert.equal(b.service.get(made.id), null, 'removed on B too');
  assert.equal(b.service.importFromSync({ reports: { [made.id]: made }, tombstones: {} }), false, 'the old copy does not come back');
  assert.equal(b.service.get(made.id), null);
  // The same report edited later on a device that did not know about the removal wins.
  const later = { ...made, status: 'accepted', updated_at: a.state.clock + 5000, updated_by: 'eng-B' };
  assert.equal(a.service.importFromSync({ reports: { [made.id]: later }, tombstones: {} }), true);
  assert.equal(a.service.get(made.id).status, 'accepted');
  assert.equal(a.service.exportForSync().tombstones[made.id], undefined, 'a live report shadows its tombstone');
});

test('two engines that each made a different report keep both', () => {
  const { a, b } = pair();
  const ra = a.service.create(bug({ title: 'from a' }), here).report;
  const rb = b.service.create(bug({ title: 'from b' }), here).report;
  a.service.importFromSync(b.service.exportForSync());
  b.service.importFromSync(a.service.exportForSync());
  for (const side of [a, b]) assert.deepEqual(side.service.list({ status: 'all' }).reports.map(item => item.id).sort(), [ra.id, rb.id].sort());
});

test('an incoming report that is not valid, too large or holds a secret is dropped; an entry under another id is not taken', () => {
  const { a, b } = pair();
  const made = a.service.create(bug(), here).report;
  const base = { ...made, updated_at: made.updated_at + 1 };
  const incoming = {
    'r-aaaaaaaa': { ...base, id: 'r-aaaaaaaa', error: 'sk-live-ABCDEFGHIJKLMNOPQRSTUVWX1234' },
    'r-bbbbbbbb': { ...base, id: 'r-bbbbbbbb', kind: 'idea' },
    'r-cccccccc': { ...base, id: 'r-cccccccc', body: 'z'.repeat(70 * 1024) },
    'r-dddddddd': { ...base, id: 'r-eeeeeeee' },
    'not-an-id': { ...base, id: 'not-an-id' },
    'r-ffffffff': { ...base, id: 'r-ffffffff', title: 'fine one' },
  };
  b.service.importFromSync({ reports: incoming, tombstones: { 'bad id': { updated_at: 5 } } });
  assert.deepEqual(b.service.list({ status: 'all' }).reports.map(item => item.id), ['r-ffffffff']);
});

test('importing keeps the limits: an over-full set is pruned and the pruning is reported as a change', () => {
  const { a } = pair();
  const reports = {};
  for (let i = 0; i < 1005; i += 1) {
    const id = `r-${(0x30000000 + i).toString(16)}`;
    reports[id] = { id, kind: 'bug', title: `t${i}`, body: 'b', severity: 'normal', status: 'fixed', count: 1, created_at: new Date(T0 + i).toISOString(), updated_at: T0 + i, updated_by: 'eng-X', version: 1, engine: { id: 'eng-X', name: 'X' }, occurrences: [], history: [] };
  }
  assert.equal(a.service.importFromSync({ reports, tombstones: {} }), true);
  assert.equal(a.service.list({ status: 'all', limit: 1000 }).total, 1000);
  assert.equal(Object.keys(a.service.exportForSync().tombstones).length, 5, 'the dropped ones travel as removals');
});
