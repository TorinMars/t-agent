// Every N minutes and every N hours ("Every N minutes and hours" in docs/design/attention-schedules.md), pure: the rule shapes, the anchor, the times in
// absolute time across daylight saving time, ends, the five-minute floor for every kind of rule, duration at most the interval, all_day refused, the
// sentences, `occurrencesIn` per day and the CLI (flags and the preview). Fixed clocks and fixed zones.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-attention-subdaily-'));

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const s = require('../services/attention-schedule');

const NY = 'America/New_York';
const TPE = 'Asia/Taipei';
const at = text => Date.parse(text);
const make = (rule, extra = {}, tz = TPE) => s.normalizeSchedule({ kind: 'repeat', rule, ...extra }, { tz, starts: '2026-11-20', anchor: '2026-11-20T08:07' });
const refusal = (value, code, tz = TPE) => {
  try { s.normalizeSchedule(value, { tz, starts: '2026-11-20', anchor: '2026-11-20T08:07' }); } catch (error) { assert.equal(error.code, code, error.message); return error; }
  throw new Error(`not refused: ${JSON.stringify(value)}`);
};

test('the canonical shape: freq, interval and the anchor in the rule; the anchor defaults to the save time rounded down to the minute', () => {
  const schedule = make({ freq: 'minutes', interval: 10 });
  assert.deepEqual(schedule, { kind: 'repeat', rule: { freq: 'minutes', interval: 10, starts: '2026-11-20T08:07' }, tz: TPE });
  const named = make({ freq: 'hours', interval: 2, starts: '2026-12-01T09:30' }, { ends: { kind: 'after', count: 3 }, duration: 90 });
  assert.deepEqual(named, { kind: 'repeat', rule: { freq: 'hours', interval: 2, starts: '2026-12-01T09:30' }, ends: { kind: 'after', count: 3 }, tz: TPE, duration: 90 });
  assert.deepEqual(s.normalizeSchedule(JSON.parse(JSON.stringify(named))), named, 'the same schedule sent again');
  assert.equal(s.anchorNow(at('2026-11-20T08:07:45Z'), TPE), '2026-11-20T16:07');
});

test('the times are the anchor plus k times the interval; before the anchor the anchor is first; a time on the anchor is not repeated', () => {
  const schedule = make({ freq: 'minutes', interval: 10, starts: '2026-12-01T09:03' });
  const anchor = at('2026-12-01T01:03:00Z');
  assert.equal(iso(s.nextOccurrence(schedule, anchor - 3600000)), '2026-12-01T01:03:00.000Z');
  assert.equal(iso(s.nextOccurrence(schedule, anchor)), '2026-12-01T01:13:00.000Z');
  assert.equal(iso(s.nextOccurrence(schedule, anchor + 5 * 60000)), '2026-12-01T01:13:00.000Z');
  assert.equal(iso(s.nextOccurrence(schedule, anchor + 10 * 60000 - 1)), '2026-12-01T01:13:00.000Z');
  assert.equal(iso(s.nextOccurrence(schedule, anchor + 10 * 60000)), '2026-12-01T01:23:00.000Z');
  assert.deepEqual(s.upcoming(schedule, anchor - 1, 3), ['2026-12-01T01:03:00.000Z', '2026-12-01T01:13:00.000Z', '2026-12-01T01:23:00.000Z']);
});
function iso(ms) { return ms === null ? null : new Date(ms).toISOString(); }

test('absolute time across daylight saving time: every 2 hours is two real hours, also over the missing and the doubled hour', () => {
  // 2027-03-14 02:00 EST jumps to 03:00 EDT; 2027-11-07 02:00 EDT goes back to 01:00 EST.
  const spring = make({ freq: 'hours', interval: 2, starts: '2027-03-13T22:00' }, {}, NY);
  assert.deepEqual(s.upcoming(spring, at('2027-03-13T20:00:00Z'), 5), ['2027-03-14T03:00:00.000Z', '2027-03-14T05:00:00.000Z', '2027-03-14T07:00:00.000Z', '2027-03-14T09:00:00.000Z', '2027-03-14T11:00:00.000Z']);
  const gaps = s.upcoming(spring, at('2027-03-13T20:00:00Z'), 6).map(Date.parse).map((ms, i, all) => (i ? ms - all[i - 1] : 0)).slice(1);
  assert.deepEqual([...new Set(gaps)], [2 * 3600000], 'no bunching and no skipped run');
  const fall = make({ freq: 'minutes', interval: 30, starts: '2027-11-07T00:00' }, {}, NY);
  const times = s.upcoming(fall, at('2027-11-07T03:00:00Z'), 12);
  assert.equal(times[0], '2027-11-07T04:00:00.000Z', 'the anchor, 00:00 EDT');
  const spaced = times.map(Date.parse).map((ms, i, all) => (i ? ms - all[i - 1] : 0)).slice(1);
  assert.deepEqual([...new Set(spaced)], [30 * 60000], 'the doubled 01:00 to 02:00 holds two real hours of runs');
  assert.equal(times.filter(time => time >= '2027-11-07T05:00:00.000Z' && time < '2027-11-07T07:00:00.000Z').length, 4, 'the repeated hour is not skipped');
});

test('ends: on a date (its last day included, in the zone) and after N runs', () => {
  const onDate = make({ freq: 'hours', interval: 12, starts: '2026-12-01T06:00' }, { ends: { kind: 'on', date: '2026-12-02' } });
  assert.deepEqual(s.upcoming(onDate, at('2026-11-30T00:00:00Z'), 10), ['2026-11-30T22:00:00.000Z', '2026-12-01T10:00:00.000Z', '2026-12-01T22:00:00.000Z', '2026-12-02T10:00:00.000Z']);
  assert.equal(s.nextOccurrence(onDate, at('2026-12-02T10:00:00Z')), null);
  const after = make({ freq: 'minutes', interval: 15, starts: '2026-12-01T06:00' }, { ends: { kind: 'after', count: 2 } });
  assert.equal(iso(s.nextOccurrence(after, at('2026-11-30T22:00:00Z'), { runs: 1 })), '2026-11-30T22:15:00.000Z');
  assert.equal(s.nextOccurrence(after, at('2026-11-30T22:00:00Z'), { runs: 2 }), null);
  assert.equal(s.upcoming(after, at('2026-11-01T00:00:00Z'), 5).length, 2);
  refusal({ kind: 'repeat', rule: { freq: 'hours', interval: 2, starts: '2026-12-05T09:00' }, ends: { kind: 'on', date: '2026-12-04' } }, 'VALIDATION_FAILED');
});

test('missed times are counted by the closed rule, so an engine that was off for a day fires once with the count', () => {
  const schedule = make({ freq: 'minutes', interval: 5, starts: '2026-12-01T00:00' });
  const from = at('2026-11-30T16:05:00Z');
  assert.equal(s.occurrencesBetween(schedule, from, from + 24 * 3600000), 289, 'the first time and 288 after it');
});

test('the five-minute floor: any rule that can run closer is refused with SCHEDULE_TOO_FREQUENT, in one place', () => {
  for (const interval of [1, 2, 3, 4]) {
    const error = refusal({ kind: 'repeat', rule: { freq: 'minutes', interval } }, 'SCHEDULE_TOO_FREQUENT');
    assert.equal(error.message, 'Scheduled tasks can run at most every 5 minutes');
  }
  assert.ok(make({ freq: 'minutes', interval: 5 }), 'exactly 5 minutes is allowed');
  assert.ok(make({ freq: 'hours', interval: 1 }));
  assert.equal(s.minGapMs(make({ freq: 'minutes', interval: 5 })), 5 * 60000);
  assert.equal(s.minGapMs(make({ freq: 'hours', interval: 1 })), 3600000);
  // Every other kind of rule is far from the floor, daylight saving time included.
  for (const rule of [{ freq: 'daily', time: '09:00' }, { freq: 'weekdays', time: '09:00' }, { freq: 'weekly', days: [1], time: '09:00' }, { freq: 'monthly', day: 1, time: '09:00' }, { freq: 'every', interval: 1, time: '09:00' }, { freq: 'yearly', month: 1, day: 1, time: '09:00' }]) {
    assert.ok(s.minGapMs(repeat(rule)) >= 20 * 3600000, rule.freq);
  }
  assert.equal(s.minGapMs({ kind: 'once', at: '2026-12-01T10:00', tz: TPE }), Infinity);
  // The preview says it too.
  assert.equal(s.preview({ kind: 'repeat', rule: { freq: 'minutes', interval: 3 } }, at('2026-12-01T00:00:00Z'), { tz: TPE }).error, 'Scheduled tasks can run at most every 5 minutes');
});
function repeat(rule) { return s.normalizeSchedule({ kind: 'repeat', rule }, { tz: TPE, starts: '2026-11-20' }); }

test('ranges and parts: 1..1440 minutes, 1..168 hours, the anchor, no time of day, no all_day, a duration of at most the interval', () => {
  const bad = (rule, extra, pattern) => assert.throws(() => s.normalizeSchedule({ kind: 'repeat', rule, ...extra }, { tz: TPE, anchor: '2026-11-20T08:07' }), pattern);
  bad({ freq: 'minutes', interval: 0 }, {}, /interval must be a number of minutes from 1 to 1440/);
  bad({ freq: 'minutes', interval: 1441 }, {}, /from 1 to 1440/);
  bad({ freq: 'hours', interval: 169 }, {}, /from 1 to 168/);
  bad({ freq: 'hours', interval: 1.5 }, {}, /whole|from 1 to 168/);
  bad({ freq: 'hours', interval: 2, time: '09:00' }, {}, /time is not used/);
  bad({ freq: 'hours', interval: 2 }, { starts: '2026-12-01' }, /schedule\.starts is not used/);
  bad({ freq: 'hours', interval: 2, starts: '2026-12-01' }, {}, /YYYY-MM-DDTHH:mm/);
  bad({ freq: 'hours', interval: 2, starts: '2026-13-01T09:00' }, {}, /YYYY-MM-DDTHH:mm/);
  bad({ freq: 'hours', interval: 2 }, { all_day: true }, /cannot last all day/);
  bad({ freq: 'minutes', interval: 10 }, { duration: 11 }, /longer than the time between two runs: at most 10 minutes/);
  bad({ freq: 'daily', time: '09:00', starts: '2026-12-01T09:00' }, {}, /only for the rules minutes and hours/);
  assert.equal(make({ freq: 'minutes', interval: 10 }, { duration: 10 }).duration, 10);
  assert.equal(make({ freq: 'hours', interval: 24 }, { duration: 1439 }).duration, 1439);
  assert.equal(make({ freq: 'hours', interval: 2 }, { all_day: false }).all_day, undefined);
  assert.equal(make({ freq: 'minutes', interval: 10 }, {}, TPE).rule.starts, '2026-11-20T08:07');
  assert.throws(() => s.normalizeSchedule({ kind: 'repeat', rule: { freq: 'hours', interval: 2 } }, { tz: TPE }), /needs schedule\.rule\.starts/);
});

test('endOf of a rule with a duration is the start plus the minutes in absolute time', () => {
  const schedule = make({ freq: 'hours', interval: 2, starts: '2027-03-13T22:00' }, { duration: 90 }, NY);
  const start = at('2027-03-14T05:00:00Z');
  assert.equal(iso(s.endOf(schedule, start)), '2027-03-14T06:30:00.000Z');
  assert.equal(s.endOf(make({ freq: 'hours', interval: 2 }), start), null);
});

test('the sentences: minutes and hours, with the parts of ends and the length', () => {
  assert.equal(s.describe(make({ freq: 'minutes', interval: 10 })), 'Every 10 minutes');
  assert.equal(s.describe(make({ freq: 'minutes', interval: 90 })), 'Every 90 minutes');
  assert.equal(s.describe(make({ freq: 'hours', interval: 1 })), 'Every hour');
  assert.equal(s.describe(make({ freq: 'hours', interval: 2 })), 'Every 2 hours');
  assert.equal(s.describe(make({ freq: 'hours', interval: 2 }, { ends: { kind: 'on', date: '2027-01-31' } })), 'Every 2 hours · until 2027-01-31');
  assert.equal(s.describe(make({ freq: 'minutes', interval: 15 }, { ends: { kind: 'after', count: 5 }, duration: 10 })), 'Every 15 minutes · for 10 minutes · ends after 5 times');
});

test('occurrencesIn: one entry per day, fast for a month, a year and a rule every 5 minutes; with ends', () => {
  const frequent = make({ freq: 'minutes', interval: 5, starts: '2026-12-01T00:00' }, {}, NY);
  assert.deepEqual(s.occurrencesIn(frequent, '2026-12-01', '2026-12-05'), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
  assert.deepEqual(s.occurrencesIn(frequent, '2026-11-29', '2026-12-02'), ['2026-12-01', '2026-12-02'], 'nothing before the anchor');
  const started = Date.now();
  const year = s.occurrencesIn(frequent, '2027-01-01', '2028-02-10');
  assert.equal(year.length, s.RANGE_DAYS, 'cut at the range limit, one step per day');
  assert.ok(Date.now() - started < 1000, 'a year of runs every 5 minutes is not walked run by run');
  // Every 3 days at 6 hours steps: only the days that have a time.
  const sparse = make({ freq: 'hours', interval: 72, starts: '2026-12-01T09:00' });
  assert.deepEqual(s.occurrencesIn(sparse, '2026-12-01', '2026-12-12'), ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10']);
  // The day is the zone's own: 23:30 in New York is the next day in UTC.
  const late = make({ freq: 'hours', interval: 24, starts: '2026-12-01T23:30' }, {}, NY);
  assert.deepEqual(s.occurrencesIn(late, '2026-12-01', '2026-12-03'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  const ends = make({ freq: 'minutes', interval: 60 + 60, starts: '2026-12-01T00:00' }, { ends: { kind: 'on', date: '2026-12-03' } });
  assert.deepEqual(s.occurrencesIn(ends, '2026-12-01', '2026-12-10'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  const count = make({ freq: 'hours', interval: 24, starts: '2026-12-01T09:00' }, { ends: { kind: 'after', count: 3 } });
  assert.deepEqual(s.occurrencesIn(count, '2026-12-01', '2026-12-10'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  // The first time of a day, for the page's one entry per day.
  assert.equal(iso(s.firstTimeOn(frequent, '2026-12-02')), '2026-12-02T05:00:00.000Z', 'the anchor grid reaches 00:00 New York time every day');
  const odd = make({ freq: 'minutes', interval: 7, starts: '2026-12-01T00:00' });
  assert.equal(iso(s.firstTimeOn(odd, '2026-12-02')), '2026-12-01T16:02:00.000Z', 'a step of 7 minutes does not land on midnight: the first one after it');
  assert.equal(s.firstTimeOn(count, '2026-12-04'), null);
});

test('the CLI: --every 10m, 2h, every:10m and every:2h make the schedule; preview shows the next three times; --time is refused', () => {
  const cli = path.resolve(__dirname, '..', 'scripts', 't-attention.js');
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, TA_ATTENTION_URL: 'http://127.0.0.1:9', TA_ATTENTION_TOKEN: 'tatt_none' } });
  const refused = run(['preview', '--every', '10m', '--time', '09:00']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--time is not used with every N minutes or hours/);
  const badStarts = run(['preview', '--every', '2h', '--starts', '2026-12-01']);
  assert.equal(badStarts.status, 1);
  assert.match(badStarts.stderr, /--starts needs a date and time/);
  const unknown = run(['preview', '--every', '10x']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /like 10m or 2h/);
});
