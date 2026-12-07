// T-Attention schedules ("Scheduled and recurring tasks" in docs/design/attention-schedules.md), pure: no database and no clock of its own (every time is
// passed in), so test/attention-schedule.test.js checks it with fixed clocks and fixed zones.
//
// - A schedule is { kind: 'once', at: 'YYYY-MM-DDTHH:mm', tz } or { kind: 'repeat', rule: { freq, days?, day?, interval?, time }, starts?, ends?, tz };
//   a yearly rule is { freq: 'yearly', calendar: 'solar' | 'lunar', month, day, leap?, occasion?, year?, time } (lunar dates: lib/lunar.js).
//   Either kind may last: `duration` (whole minutes from its time, ending on the same day) or `all_day: true` (the whole day), at the end of the
//   schedule; firing is always at the start time (endOf gives the end).
//   Wall times are local to `tz` (the IANA zone of the owner engine when it was saved). normalizeSchedule validates a body value and returns the
//   canonical form (fixed key order, no empty parts, `ends: never` left out), so the same schedule sent again compares equal and changes nothing.
// - Time zones and daylight saving time: a wall time is turned into an instant with Intl (localToUtc). A wall time that does not exist (the clock
//   jumps forward over it) moves to the next minute that exists; one that happens twice (the clock goes back) is the first of the two, so it fires once.
// - nextOccurrence(schedule, afterMs, { runs }) is the first fire time after afterMs (a once schedule: its time while it has not fired, also in the
//   past, so it fires at once), null when nothing is left (`ends` reached). describe() is the English sentence the page and the CLI show.
// - occurrencesIn(schedule, from, to) is the days of the schedule in a range, for the page's calendar (the page bundles this file and lib/lunar.js,
//   so neither may use a Node-only module).
const lunar = require('../lib/lunar');

const CAPABILITY = 'attention:schedule';
// attention:yearly: the rule freq 'yearly' (birthdays and anniversaries, solar or lunar). A page offers it only on an engine that lists it.
const YEARLY_CAPABILITY = 'attention:yearly';
// attention:duration: schedule.duration and schedule.all_day ("Duration and all day" in docs/design/attention-schedules.md). An older engine refuses
// them as unknown fields, so a page offers them only on an engine that lists it.
const DURATION_CAPABILITY = 'attention:duration';
// attention:snooze: POST /:id/snooze (Later) and the item field snoozed_until; attention:restore: POST /:id/restore (Undo of a done or a skipped time).
// A page offers Later and Undo only on an engine that lists them ("Later and Undo" in docs/design/attention-schedules.md).
const SNOOZE_CAPABILITY = 'attention:snooze';
const RESTORE_CAPABILITY = 'attention:restore';
// attention:prompt-delivery: POST /v1/attention/prompt-runs and GET /v1/attention/prompt-runs/:id (a prompt of the main engine's scheduled task that this engine waits
// for a busy session to take, resuming the conversation in a new session when the old one is gone; "Delivering a prompt" in docs/design/attention-prompt-schedules.md).
const PROMPT_DELIVERY_CAPABILITY = 'attention:prompt-delivery';
// attention:pause: POST /:id/pause and /:id/resume (a schedule that is paused fires nothing and shows "Paused"); attention:bound: GET /bound (the prompt schedules
// bound to some sessions or tasks) and POST /session-deleted (the event "The bound session was deleted"). A page offers them only on an engine that lists them.
const PAUSE_CAPABILITY = 'attention:pause';
const BOUND_CAPABILITY = 'attention:bound';
const DURATION_MAX = 24 * 60 - 1; // minutes
const FREQS = Object.freeze(['daily', 'weekdays', 'weekly', 'monthly', 'every', 'yearly', 'minutes', 'hours']);
// attention:sub-daily: the rules freq 'minutes' and 'hours' ("Every N minutes and hours" in docs/design/attention-schedules.md). An older engine refuses those freqs, so a
// page offers them only on an engine that lists it.
const SUBDAILY_CAPABILITY = 'attention:sub-daily';
// The shortest time between two runs of any schedule, and the longest intervals of the sub-daily rules.
const MIN_GAP_MINUTES = 5;
const MINUTES_INTERVAL_MAX = 1440;
const HOURS_INTERVAL_MAX = 168;
const TOO_FREQUENT = 'SCHEDULE_TOO_FREQUENT';
const CALENDARS = Object.freeze(['solar', 'lunar']);
const OCCASIONS = Object.freeze(['birthday', 'anniversary']);
const DAY_NAMES = Object.freeze(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SCAN_DAYS = 400; // enough for every day-walked rule: monthly, every N <= 365 days (yearly rules go year by year instead)
const YEARLY_YEARS = 100; // how far a yearly rule looks ahead: a lunar leap month can be years apart (leap month 6: 2025, then 2036)
const RANGE_DAYS = 400; // occurrencesIn: the longest range of one call
const MAX_MISSED = 10000;
const PROMPT_MAX = 4000;
// A prompt may wait this long for a busy session (minutes; 0 = do not wait), 30 when the action says nothing.
const BUSY_WAIT_DEFAULT = 30;
const BUSY_WAIT_MAX = 240;
// A prompt rule that runs more often than this a day gets the frequency warning ("The frequency warning" in docs/design/attention-prompt-schedules.md).
const FREQUENT_RUNS_PER_DAY = 24;
const AGENT_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,80}$/;
const SCRIPT_MAX = 4000;
const GRANT_SCOPES = ['browser', 'oss', 'notify', 'mindmap']; // services/schedule-grants.js SCOPES (not required here: this file stays pure)
const SCRIPT_TIMEOUT_DEFAULT = 30; // minutes
const SCRIPT_TIMEOUT_MAX = 720;
const TERMINAL_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

class ScheduleError extends Error {
  constructor(message, code = 'VALIDATION_FAILED') { super(message); this.code = code; }
}
const invalid = message => new ScheduleError(message);
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const pad = value => String(value).padStart(2, '0');

// ---- Time zones ----
const formatters = new Map();
function formatterOf(tz) {
  let formatter = formatters.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(tz, formatter);
  }
  return formatter;
}
function validZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { formatterOf(tz); return true; } catch { return false; }
}
// The wall clock of an instant in a zone: { y, m, d, hh, mm }.
function wallOf(ms, tz) {
  const parts = {};
  for (const part of formatterOf(tz).formatToParts(new Date(ms))) parts[part.type] = part.value;
  return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), hh: Number(parts.hour) % 24, mm: Number(parts.minute), ss: Number(parts.second) };
}
const wallKey = w => Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm); // a wall time as a number that orders like the wall time
// The zone's offset at an instant, in ms (local - UTC).
const offsetAt = (ms, tz) => { const w = wallOf(ms, tz); return wallKey(w) + w.ss * 1000 - Math.floor(ms / 1000) * 1000; };

// The instant of a local wall time (y, m, d, hh, mm) in tz. Ambiguous (the clock goes back): the earlier one. Missing (the clock jumps forward): the
// first minute after the gap.
function localToUtc(y, m, d, hh, mm, tz) {
  const target = Date.UTC(y, m - 1, d, hh, mm);
  const offsets = [...new Set([offsetAt(target - DAY_MS, tz), offsetAt(target, tz), offsetAt(target + DAY_MS, tz)])];
  const exact = offsets.map(offset => target - offset).filter(ms => wallKey(wallOf(ms, tz)) === target).sort((a, b) => a - b);
  if (exact.length) return exact[0];
  // A gap: the smallest instant whose wall time is at or after the target, between the two candidates (a binary search over minutes).
  const candidates = offsets.map(offset => target - offset).sort((a, b) => a - b);
  let low = candidates[0] - DAY_MS;
  let high = candidates[candidates.length - 1] + DAY_MS;
  low = Math.floor(low / MINUTE_MS);
  high = Math.ceil(high / MINUTE_MS);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (wallKey(wallOf(mid * MINUTE_MS, tz)) >= target) high = mid; else low = mid + 1;
  }
  return low * MINUTE_MS;
}

// ---- Calendar dates (plain dates as UTC midnights) ----
const dateMs = text => { const [y, m, d] = text.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const dateText = ms => new Date(ms).toISOString().slice(0, 10);
const isoDow = ms => ((new Date(ms).getUTCDay() + 6) % 7) + 1; // Monday = 1
const daysInMonth = ms => { const date = new Date(ms); return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(); };
function validDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const ms = dateMs(text);
  return Number.isFinite(ms) && dateText(ms) === text;
}
const validTime = text => typeof text === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
const localDateOf = (ms, tz) => { const w = wallOf(ms, tz); return Date.UTC(w.y, w.m - 1, w.d); };

// ---- Validation ----
function only(value, keys, name) {
  for (const key of Object.keys(value)) if (!keys.includes(key) && value[key] !== undefined) throw invalid(`${name} has an unknown field: ${key}`);
}
const given = value => value !== undefined && value !== null && value !== '';

// The parts of a yearly rule after freq, in their canonical order: calendar (written, 'solar' when none), month, day, leap (lunar, only true),
// occasion, year. A solar date must exist at least in a leap year (2-29 yes, 2-30 no).
function yearlyRule(raw) {
  const calendar = given(raw.calendar) ? raw.calendar : 'solar';
  if (!CALENDARS.includes(calendar)) throw invalid("schedule.rule.calendar must be 'solar' or 'lunar'");
  if (!Number.isInteger(raw.month) || raw.month < 1 || raw.month > 12) throw invalid('schedule.rule.month must be a month from 1 to 12');
  if (calendar === 'lunar') {
    if (!Number.isInteger(raw.day) || raw.day < 1 || raw.day > 30) throw invalid('schedule.rule.day of a lunar date must be a day from 1 to 30');
  } else {
    if (!Number.isInteger(raw.day) || raw.day < 1 || raw.day > 31) throw invalid('schedule.rule.day must be a day of the month from 1 to 31');
    if (raw.day > new Date(Date.UTC(2024, raw.month, 0)).getUTCDate()) throw invalid(`There is no day ${raw.day} in month ${raw.month}`);
  }
  const rule = { calendar, month: raw.month, day: raw.day };
  if (given(raw.leap) && raw.leap !== false) {
    if (calendar !== 'lunar' || raw.leap !== true) throw invalid('schedule.rule.leap is only for a lunar date and must be true');
    rule.leap = true;
  }
  if (given(raw.occasion)) {
    if (!OCCASIONS.includes(raw.occasion)) throw invalid("schedule.rule.occasion must be 'birthday' or 'anniversary'");
    rule.occasion = raw.occasion;
  }
  if (given(raw.year)) {
    if (!Number.isInteger(raw.year) || raw.year < 1900 || raw.year > 2100) throw invalid('schedule.rule.year must be a year from 1900 to 2100');
    rule.year = raw.year;
  }
  return rule;
}

// The length of a schedule (its duration in minutes, or all day), added at the end of `out`. time: 'HH:mm', the start (rule.time or the time of
// `at`). A timed item must end on the day it starts: at midnight at the latest, in the schedule's wall clock.
function lengthOf(value, time, out) {
  const allDay = given(value.all_day) ? value.all_day : false;
  if (typeof allDay !== 'boolean') throw invalid('schedule.all_day must be true or false');
  if (given(value.duration)) {
    if (allDay) throw invalid('A schedule that lasts all day has no duration (schedule.duration)');
    if (!Number.isInteger(value.duration) || value.duration < 1 || value.duration > DURATION_MAX) throw invalid(`schedule.duration must be a number of minutes from 1 to ${DURATION_MAX}`);
    const [hh, mm] = time.split(':').map(Number);
    const left = 24 * 60 - (hh * 60 + mm);
    if (value.duration > left) throw invalid(`A schedule must end on the day it starts: from ${time} it can last at most ${left} minutes`);
    out.duration = value.duration;
  }
  if (allDay) out.all_day = true;
  return out;
}

// The `ends` of a body value -> { kind: 'on', date } | { kind: 'after', count } | undefined (never, or none). startDate: the first day, when known.
function endsOf(value, startDate) {
  if (!given(value.ends)) return undefined;
  if (!isPlainObject(value.ends)) throw invalid('schedule.ends must be a JSON object');
  only(value.ends, ['kind', 'date', 'count'], 'schedule.ends');
  const ends = value.ends;
  if (ends.kind === 'on') {
    if (given(ends.count)) throw invalid('schedule.ends.count is only for ends after N times');
    if (!validDate(ends.date)) throw invalid('schedule.ends.date must be a date in the form YYYY-MM-DD');
    if (startDate && ends.date < startDate) throw invalid('The schedule cannot end before it starts');
    return { kind: 'on', date: ends.date };
  }
  if (ends.kind === 'after') {
    if (given(ends.date)) throw invalid('schedule.ends.date is only for ends on a date');
    if (!Number.isInteger(ends.count) || ends.count < 1 || ends.count > 9999) throw invalid('schedule.ends.count must be a number from 1 to 9999');
    return { kind: 'after', count: ends.count };
  }
  if (ends.kind === 'never') {
    if (given(ends.date) || given(ends.count)) throw invalid('An end of never has no date or count');
    return undefined;
  }
  throw invalid("schedule.ends.kind must be 'never', 'on' or 'after'");
}

// ---- Every N minutes and every N hours ("Every N minutes and hours" in docs/design/attention-schedules.md) ----
// The rule { freq: 'minutes' | 'hours', interval, starts }: `starts` is the anchor, a wall time 'YYYY-MM-DDTHH:mm' in the schedule's zone; the times are the
// anchor plus k times the interval in ABSOLUTE time (UTC milliseconds), so a change of daylight saving time neither bunches nor skips runs.
const isSubdaily = rule => Boolean(rule) && (rule.freq === 'minutes' || rule.freq === 'hours');
const validDateTime = text => typeof text === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text) && validDate(text.slice(0, 10)) && validTime(text.slice(11));
const stepMs = rule => rule.interval * (rule.freq === 'hours' ? 60 : 1) * MINUTE_MS;
const anchorMs = schedule => { const [date, time] = schedule.rule.starts.split('T'); const [y, m, d] = date.split('-').map(Number); const [hh, mm] = time.split(':').map(Number); return localToUtc(y, m, d, hh, mm, schedule.tz); };
// The shortest time between two occurrences of a schedule (ms). Only the sub-daily rules can be closer than a day (a daily rule keeps its wall time,
// so daylight saving time moves two neighbours by an hour at most).
function minGapMs(schedule) {
  if (!schedule || schedule.kind !== 'repeat' || !schedule.rule) return Infinity;
  if (isSubdaily(schedule.rule)) return stepMs(schedule.rule);
  return DAY_MS - 60 * MINUTE_MS;
}
// The one place of the five-minute floor: a schedule whose two nearest times can be closer than MIN_GAP_MINUTES is refused.
function checkNotTooFrequent(schedule) {
  if (minGapMs(schedule) < MIN_GAP_MINUTES * MINUTE_MS) throw new ScheduleError(`Scheduled tasks can run at most every ${MIN_GAP_MINUTES} minutes`, TOO_FREQUENT);
  return schedule;
}
function subdailySchedule(value, raw, zone, anchor) {
  for (const key of ['time', 'days', 'day', 'calendar', 'month', 'leap', 'occasion', 'year']) {
    if (given(raw[key])) throw invalid(`schedule.rule.${key} is not used by the rule ${raw.freq}`);
  }
  if (given(value.starts)) throw invalid('schedule.starts is not used by this rule: its first time is schedule.rule.starts');
  const max = raw.freq === 'minutes' ? MINUTES_INTERVAL_MAX : HOURS_INTERVAL_MAX;
  if (!Number.isInteger(raw.interval) || raw.interval < 1 || raw.interval > max) throw invalid(`schedule.rule.interval must be a number of ${raw.freq} from 1 to ${max}`);
  const rule = { freq: raw.freq, interval: raw.interval };
  const start = given(raw.starts) ? raw.starts : anchor;
  if (!validDateTime(start)) throw invalid(given(raw.starts) ? 'schedule.rule.starts must be a date and time in the form YYYY-MM-DDTHH:mm' : `A rule that repeats every N ${raw.freq} needs schedule.rule.starts`);
  rule.starts = start;
  const out = { kind: 'repeat', rule };
  const ends = endsOf(value, start.slice(0, 10));
  if (ends) out.ends = ends;
  out.tz = zone;
  checkNotTooFrequent(out);
  if (given(value.all_day) && typeof value.all_day !== 'boolean') throw invalid('schedule.all_day must be true or false');
  if (value.all_day) throw invalid(`A schedule that repeats every N ${raw.freq} cannot last all day (schedule.all_day)`);
  if (given(value.duration)) {
    const minutes = stepMs(rule) / MINUTE_MS;
    if (!Number.isInteger(value.duration) || value.duration < 1 || value.duration > DURATION_MAX) throw invalid(`schedule.duration must be a number of minutes from 1 to ${DURATION_MAX}`);
    if (value.duration > minutes) throw invalid(`A schedule cannot last longer than the time between two runs: at most ${minutes} minutes`);
    out.duration = value.duration;
  }
  return out;
}

// A schedule body value -> the canonical schedule, or null (none). `tz`: the zone used when the value names none; `starts`: the first day of an
// "every N days" rule that names none (the anchor its days are counted from); `anchor`: the same for an every-N-minutes or every-N-hours rule, a
// 'YYYY-MM-DDTHH:mm' wall time in the zone (the save time rounded down to the minute).
function normalizeSchedule(value, { tz, starts, anchor } = {}) {
  if (value === undefined || value === null || value === '') return null;
  if (!isPlainObject(value)) throw invalid('schedule must be a JSON object');
  only(value, ['kind', 'at', 'rule', 'starts', 'ends', 'tz', 'duration', 'all_day'], 'schedule');
  const zone = given(value.tz) ? value.tz : tz;
  if (!validZone(zone)) throw invalid('schedule.tz must be an IANA time zone, for example Asia/Taipei');
  if (value.kind === 'once') {
    if (given(value.rule) || given(value.starts) || given(value.ends)) throw invalid('A schedule that happens once has only a time (at)');
    if (typeof value.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.at) || !validDate(value.at.slice(0, 10)) || !validTime(value.at.slice(11))) {
      throw invalid('schedule.at must be a date and time in the form YYYY-MM-DDTHH:mm');
    }
    return lengthOf(value, value.at.slice(11), { kind: 'once', at: value.at, tz: zone });
  }
  if (value.kind !== 'repeat') throw invalid("schedule.kind must be 'once' or 'repeat'");
  if (given(value.at)) throw invalid('A repeating schedule has a rule, not a time (at)');
  if (!isPlainObject(value.rule)) throw invalid('A repeating schedule needs a rule');
  const raw = value.rule;
  only(raw, ['freq', 'calendar', 'month', 'days', 'day', 'leap', 'occasion', 'year', 'interval', 'time', 'starts'], 'schedule.rule');
  if (!FREQS.includes(raw.freq)) throw invalid(`schedule.rule.freq must be one of: ${FREQS.join(', ')}`);
  if (raw.freq === 'minutes' || raw.freq === 'hours') return subdailySchedule(value, raw, zone, anchor);
  if (given(raw.starts)) throw invalid('schedule.rule.starts is only for the rules minutes and hours');
  if (!validTime(raw.time)) throw invalid('schedule.rule.time must be a time in the form HH:mm');
  const rule = { freq: raw.freq };
  const extra = { days: 'weekly', day: 'monthly', interval: 'every', calendar: 'yearly', month: 'yearly', leap: 'yearly', occasion: 'yearly', year: 'yearly' };
  for (const [key, freq] of Object.entries(extra)) {
    if (given(raw[key]) && raw.freq !== freq && !(key === 'day' && raw.freq === 'yearly')) throw invalid(`schedule.rule.${key} is only for the rule ${freq}`);
  }
  if (raw.freq === 'weekly') {
    if (!Array.isArray(raw.days) || !raw.days.length) throw invalid('A weekly rule needs at least one day (schedule.rule.days, Monday = 1)');
    if (raw.days.some(day => !Number.isInteger(day) || day < 1 || day > 7)) throw invalid('schedule.rule.days must be days 1 to 7 (Monday = 1)');
    rule.days = [...new Set(raw.days)].sort((a, b) => a - b);
  }
  if (raw.freq === 'monthly') {
    if (!Number.isInteger(raw.day) || raw.day < 1 || raw.day > 31) throw invalid('schedule.rule.day must be a day of the month from 1 to 31');
    rule.day = raw.day;
  }
  if (raw.freq === 'yearly') Object.assign(rule, yearlyRule(raw));
  if (raw.freq === 'every') {
    if (!Number.isInteger(raw.interval) || raw.interval < 1 || raw.interval > 365) throw invalid('schedule.rule.interval must be a number of days from 1 to 365');
    rule.interval = raw.interval;
  }
  rule.time = raw.time;
  const out = { kind: 'repeat', rule };
  if (given(value.starts)) {
    if (!validDate(value.starts)) throw invalid('schedule.starts must be a date in the form YYYY-MM-DD');
    out.starts = value.starts;
  } else if (raw.freq === 'every') {
    if (!validDate(starts)) throw invalid('An every-N-days rule needs schedule.starts');
    out.starts = starts;
  }
  const ends = endsOf(value, out.starts);
  if (ends) out.ends = ends;
  out.tz = zone;
  return checkNotTooFrequent(lengthOf(value, rule.time, out));
}

// then_action body value -> null (remind me: the default), { kind: 'prompt', task_id, terminal_id, text } (a session of the owner engine) or
// { kind: 'script', task_id, script, timeout_min } (run in a new terminal of a task of the owner engine; the time limit defaults to 30 minutes).
// then_action.instance: the engine whose session a prompt is typed into, or whose task a script runs in (with the tasks on the main engine, "Tasks on the
// main engine" in docs/design/attention-schedules.md); none = the engine that holds the item.
function checkInstance(value) {
  if (value.instance !== undefined && value.instance !== null && (typeof value.instance !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(value.instance))) throw invalid('then_action.instance must be the instance id of an engine');
}
function normalizeThenAction(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!isPlainObject(value)) throw invalid('then_action must be a JSON object');
  if (value.kind === 'remind') {
    only(value, ['kind'], 'then_action');
    return null;
  }
  if (value.kind === 'script') {
    only(value, ['kind', 'task_id', 'script', 'timeout_min', 'instance', 'grant_scopes'], 'then_action');
    checkInstance(value);
    // What the script may use of tcli: some of browser, oss, notify, mindmap (its schedule grant, "Schedule grants" in docs/design/attention-schedule-runs.md).
    // Not given: all of them.
    let grantScopes = null;
    if (value.grant_scopes !== undefined && value.grant_scopes !== null) {
      if (!Array.isArray(value.grant_scopes) || value.grant_scopes.some(name => typeof name !== 'string' || !GRANT_SCOPES.includes(name))) {
        throw invalid(`then_action.grant_scopes must list some of ${GRANT_SCOPES.join(', ')}`);
      }
      grantScopes = GRANT_SCOPES.filter(name => value.grant_scopes.includes(name));
    }
    const scriptTask = typeof value.task_id === 'string' && /^\d{1,15}$/.test(value.task_id) ? Number(value.task_id) : value.task_id;
    if (!Number.isSafeInteger(scriptTask) || scriptTask < 1) throw invalid('A script needs the task to run it in (then_action.task_id)');
    if (typeof value.script !== 'string' || !value.script.trim()) throw invalid('The script cannot be empty');
    if (value.script.length > SCRIPT_MAX) throw invalid(`The script cannot exceed ${SCRIPT_MAX} characters`);
    if (CONTROL.test(value.script)) throw invalid('The script contains disallowed control characters');
    const minutes = value.timeout_min === undefined || value.timeout_min === null || value.timeout_min === '' ? SCRIPT_TIMEOUT_DEFAULT : value.timeout_min;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > SCRIPT_TIMEOUT_MAX) throw invalid(`then_action.timeout_min must be a number of minutes from 1 to ${SCRIPT_TIMEOUT_MAX}`);
    return { kind: 'script', task_id: String(scriptTask), script: value.script, timeout_min: minutes, ...(value.instance ? { instance: value.instance } : {}), ...(grantScopes ? { grant_scopes: grantScopes } : {}) };
  }
  if (value.kind !== 'prompt') throw invalid("then_action.kind must be 'remind', 'prompt' or 'script'");
  only(value, ['kind', 'task_id', 'terminal_id', 'text', 'instance', 'agent_session', 'busy_wait_min', 'frequency_ack_at'], 'then_action');
  checkInstance(value);
  // The agent conversation the session runs (a Claude session id), kept by the server so a deleted session can be resumed in a new one; the busy wait; when
  // the person acknowledged the frequency warning (only the person sets it: the service checks).
  let agentSession = null;
  if (value.agent_session !== undefined && value.agent_session !== null) {
    if (!isPlainObject(value.agent_session)) throw invalid('then_action.agent_session must be { agent, id }');
    only(value.agent_session, ['agent', 'id'], 'then_action.agent_session');
    if (value.agent_session.agent !== 'claude' || typeof value.agent_session.id !== 'string' || !AGENT_SESSION_ID.test(value.agent_session.id)) throw invalid('then_action.agent_session must name a Claude session');
    agentSession = { agent: 'claude', id: value.agent_session.id };
  }
  let busyWait = null;
  if (value.busy_wait_min !== undefined && value.busy_wait_min !== null && value.busy_wait_min !== '') {
    if (!Number.isInteger(value.busy_wait_min) || value.busy_wait_min < 0 || value.busy_wait_min > BUSY_WAIT_MAX) throw invalid(`then_action.busy_wait_min must be a number of minutes from 0 to ${BUSY_WAIT_MAX}`);
    busyWait = value.busy_wait_min;
  }
  let ackAt = null;
  if (value.frequency_ack_at !== undefined && value.frequency_ack_at !== null && value.frequency_ack_at !== '') {
    if (typeof value.frequency_ack_at !== 'string' || !Number.isFinite(Date.parse(value.frequency_ack_at)) || value.frequency_ack_at.length > 40) throw invalid('then_action.frequency_ack_at must be a time');
    ackAt = new Date(value.frequency_ack_at).toISOString();
  }
  const taskId = typeof value.task_id === 'string' && /^\d{1,15}$/.test(value.task_id) ? Number(value.task_id) : value.task_id;
  if (!Number.isSafeInteger(taskId) || taskId < 1 || typeof value.terminal_id !== 'string' || !TERMINAL_ID.test(value.terminal_id)) {
    throw invalid('A prompt needs the session to send it to (then_action.task_id and then_action.terminal_id)');
  }
  if (typeof value.text !== 'string' || !value.text.trim()) throw invalid('The prompt cannot be empty');
  if (value.text.length > PROMPT_MAX) throw invalid(`The prompt cannot exceed ${PROMPT_MAX} characters`);
  if (CONTROL.test(value.text)) throw invalid('The prompt contains disallowed control characters');
  return {
    kind: 'prompt', task_id: String(taskId), terminal_id: value.terminal_id, text: value.text, ...(value.instance ? { instance: value.instance } : {}),
    ...(agentSession ? { agent_session: agentSession } : {}), ...(busyWait !== null ? { busy_wait_min: busyWait } : {}), ...(ackAt ? { frequency_ack_at: ackAt } : {}),
  };
}

// ---- Occurrences ----
// The day (UTC midnight) of a yearly rule in a year: a solar year, or the lunar year (lib/lunar.js) for a lunar date. Solar Feb 29 is Feb 28 in a
// common year; lunar day 30 of a 29-day month is its day 29; a leap month only in a year that has it (else null).
function yearlyDay(rule, year) {
  if (rule.calendar === 'lunar') return lunar.dayOf(year, rule.month, rule.day, Boolean(rule.leap));
  return Date.UTC(year, rule.month - 1, Math.min(rule.day, new Date(Date.UTC(year, rule.month, 0)).getUTCDate()));
}
const yearOf = (rule, day) => (rule.calendar === 'lunar' ? lunar.lunarOfMs(day).year : new Date(day).getUTCFullYear());
function matches(rule, day, starts) {
  switch (rule.freq) {
    case 'daily': return true;
    case 'weekdays': return isoDow(day) <= 5;
    case 'weekly': return rule.days.includes(isoDow(day));
    case 'monthly': return new Date(day).getUTCDate() === Math.min(rule.day, daysInMonth(day));
    case 'every': { const diff = Math.round((day - dateMs(starts)) / DAY_MS); return diff >= 0 && diff % rule.interval === 0; }
    case 'yearly': return yearlyDay(rule, yearOf(rule, day)) === day;
    default: return false;
  }
}
// The instant of the rule's time on a calendar day.
function onDay(schedule, day) {
  const date = new Date(day);
  const [hh, mm] = schedule.rule.time.split(':').map(Number);
  return localToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hh, mm, schedule.tz);
}
const onceAt = schedule => {
  const [date, time] = schedule.at.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return localToUtc(y, m, d, hh, mm, schedule.tz);
};

// The first day (UTC midnight) of a repeating rule on or after `day` and not after `last`, or null. Day-walked rules look at most SCAN_DAYS days
// ahead; a yearly rule goes year by year (at most YEARLY_YEARS), so a leap month years away is found with a few lunar conversions.
function nextDay(schedule, day, last = Infinity) {
  const { rule } = schedule;
  if (rule.freq === 'yearly') {
    const startYear = yearOf(rule, day);
    for (let year = startYear; year < startYear + YEARLY_YEARS; year += 1) {
      if (Date.UTC(year, 0, 1) > last) return null; // every day of a (lunar) year `year` is in solar year `year` or later
      const found = yearlyDay(rule, year);
      if (found === null || found < day) continue;
      return found > last ? null : found;
    }
    return null;
  }
  for (let i = 0; i < SCAN_DAYS + 2; i += 1, day += DAY_MS) {
    if (day > last) return null;
    if (matches(rule, day, schedule.starts)) return day;
  }
  return null;
}
const firstDayOf = schedule => (schedule.starts ? dateMs(schedule.starts) : -Infinity);
const lastDayOf = schedule => (schedule.ends && schedule.ends.kind === 'on' ? dateMs(schedule.ends.date) : Infinity);

// The first occurrence of an every-N-minutes or every-N-hours rule strictly after afterMs: the anchor plus k times the interval in absolute time.
// null when the end date is passed (the end day included: its last time is before the next midnight of the zone).
function nextFixed(schedule, afterMs) {
  const step = stepMs(schedule.rule);
  const anchor = anchorMs(schedule);
  const at = afterMs < anchor ? anchor : anchor + (Math.floor((afterMs - anchor) / step) + 1) * step;
  if (schedule.ends && schedule.ends.kind === 'on') {
    const [y, m, d] = schedule.ends.date.split('-').map(Number);
    if (at >= localToUtc(y, m, d + 1, 0, 0, schedule.tz)) return null;
  }
  return at;
}

// The first occurrence of a repeating rule strictly after afterMs, ignoring a count end (ends after N); null when the end date is passed.
function nextRaw(schedule, afterMs) {
  if (isSubdaily(schedule.rule)) return nextFixed(schedule, afterMs);
  const last = lastDayOf(schedule);
  let day = Math.max(localDateOf(afterMs, schedule.tz) - DAY_MS, firstDayOf(schedule));
  // The day before, the day of and the day after afterMs's local date can each hold a time at or before it; a fourth is always after it.
  for (let i = 0; i < 4; i += 1) {
    const found = nextDay(schedule, day, last);
    if (found === null) return null;
    const at = onDay(schedule, found);
    if (at > afterMs) return at;
    day = found + DAY_MS;
  }
  return null;
}

// The next fire time (ms) after afterMs, or null. runs: the times it has fired since it was saved.
function nextOccurrence(schedule, afterMs, { runs = 0 } = {}) {
  if (!schedule) return null;
  if (schedule.kind === 'once') return runs > 0 ? null : onceAt(schedule);
  if (schedule.ends && schedule.ends.kind === 'after' && runs >= schedule.ends.count) return null;
  return nextRaw(schedule, afterMs);
}

// How many occurrences fell in [fromMs, toMs]: the times a firing at toMs stands for (1, or more after the engine was off).
function occurrencesBetween(schedule, fromMs, toMs) {
  if (!schedule || schedule.kind === 'once' || fromMs > toMs) return 1;
  let count = 1;
  let at = fromMs;
  while (count < MAX_MISSED) {
    const next = nextRaw(schedule, at);
    if (next === null || next > toMs) break;
    count += 1;
    at = next;
  }
  return count;
}

// The next `count` fire times after nowMs (a fresh schedule: nothing fired yet), as ISO UTC.
function upcoming(schedule, nowMs, count = 3) {
  const out = [];
  let after = nowMs;
  for (let runs = 0; out.length < count; runs += 1) {
    const at = nextOccurrence(schedule, after, { runs });
    if (at === null) break;
    out.push(new Date(at).toISOString());
    if (schedule.kind === 'once') break;
    after = at;
  }
  return out;
}

// "ends after N" of an every-N-minutes or every-N-hours rule as a time: just after its Nth time counted from the anchor (the anchor is the first one), else Infinity.
const countCutoff = schedule => (schedule.ends && schedule.ends.kind === 'after' ? anchorMs(schedule) + (schedule.ends.count - 1) * stepMs(schedule.rule) + 1 : Infinity);

// The days an every-N-minutes or every-N-hours rule falls on in [from, to] (UTC midnights of its zone's dates): the first time found after the start of
// the range, then the search goes on after the end of that day, so a rule that runs every 5 minutes costs one step per day, not one per run.
// "ends after N": the Nth time counted from the anchor (the anchor is the first one).
function subdailyDays(schedule, from, to) {
  const tz = schedule.tz;
  const [fy, fm, fd] = dateText(from).split('-').map(Number);
  const [ty, tm, td] = dateText(to).split('-').map(Number);
  const limit = localToUtc(ty, tm, td + 1, 0, 0, tz);
  const cutoff = Math.min(limit, countCutoff(schedule));
  const out = [];
  let after = localToUtc(fy, fm, fd, 0, 0, tz) - 1;
  while (out.length < RANGE_DAYS) {
    const at = nextFixed(schedule, after);
    if (at === null || at >= cutoff) break;
    const w = wallOf(at, tz);
    out.push(dateText(Date.UTC(w.y, w.m - 1, w.d)));
    after = localToUtc(w.y, w.m, w.d + 1, 0, 0, tz) - 1;
  }
  return out;
}

// The first start time of each of those days, for the page's calendar: the instant (ms) of the first occurrence on a day ('YYYY-MM-DD'), or null.
function firstTimeOn(schedule, date) {
  if (!schedule || schedule.kind !== 'repeat' || !isSubdaily(schedule.rule) || !validDate(date)) return null;
  const [y, m, d] = date.split('-').map(Number);
  const at = nextFixed(schedule, localToUtc(y, m, d, 0, 0, schedule.tz) - 1);
  return at !== null && at < Math.min(localToUtc(y, m, d + 1, 0, 0, schedule.tz), countCutoff(schedule)) ? at : null;
}

// The days ('YYYY-MM-DD', in the schedule's zone) the schedule falls on from fromDate to toDate, both included, for the page's calendar. A range
// longer than RANGE_DAYS is cut there. Honors starts and an end on a date; "ends after N" counts N occurrences from the first one on or after
// starts (from fromDate when there is no starts), which is exact only for a schedule that has not fired yet. [] for a range or schedule that is
// not valid.
function occurrencesIn(schedule, fromDate, toDate) {
  if (!schedule || !validDate(fromDate) || !validDate(toDate)) return [];
  const from = dateMs(fromDate);
  const to = Math.min(dateMs(toDate), from + (RANGE_DAYS - 1) * DAY_MS);
  if (to < from) return [];
  if (schedule.kind === 'once') {
    const day = schedule.at ? dateMs(schedule.at.slice(0, 10)) : NaN;
    return day >= from && day <= to ? [dateText(day)] : [];
  }
  if (schedule.kind !== 'repeat' || !schedule.rule || !FREQS.includes(schedule.rule.freq)) return [];
  if (isSubdaily(schedule.rule)) return subdailyDays(schedule, from, to);
  const first = firstDayOf(schedule);
  let last = Math.min(lastDayOf(schedule), to);
  if (schedule.ends && schedule.ends.kind === 'after') {
    // The day of the Nth occurrence; counting stops at the end of the range (nothing after it is shown anyway).
    let day = Number.isFinite(first) ? first : from;
    let reached = 0;
    let nth = null;
    while (reached < schedule.ends.count) {
      const found = nextDay(schedule, day, last);
      if (found === null) break;
      nth = found;
      reached += 1;
      day = found + DAY_MS;
    }
    if (reached === schedule.ends.count) last = nth;
  }
  const out = [];
  let day = Math.max(from, first);
  while (day <= last && out.length < RANGE_DAYS) {
    const found = nextDay(schedule, day, last);
    if (found === null) break;
    out.push(dateText(found));
    day = found + DAY_MS;
  }
  return out;
}

// The end of the occurrence that starts at startMs (a time nextOccurrence gave): its time plus the duration on the same wall-clock day, the next
// midnight of the zone for an all-day schedule, null for one without a length. A missing wall time (daylight saving) moves forward like a start.
function endOf(schedule, startMs) {
  if (!schedule || !Number.isFinite(startMs) || !validZone(schedule.tz)) return null;
  if (schedule.kind === 'repeat' && isSubdaily(schedule.rule)) return Number.isInteger(schedule.duration) ? startMs + schedule.duration * MINUTE_MS : null;
  const day = wallOf(startMs, schedule.tz);
  if (schedule.all_day) return localToUtc(day.y, day.m, day.d + 1, 0, 0, schedule.tz);
  if (!Number.isInteger(schedule.duration)) return null;
  const time = schedule.kind === 'once' ? String(schedule.at || '').slice(11) : (schedule.rule && schedule.rule.time);
  if (!validTime(time)) return null;
  const [hh, mm] = time.split(':').map(Number);
  return Math.max(startMs, localToUtc(day.y, day.m, day.d, hh, mm + schedule.duration, schedule.tz));
}
// The same schedule apart from its length (duration, all day): a change of only the length keeps the times it fires at.
function sameTiming(a, b) {
  if (!a || !b) return false;
  const timing = ({ duration, all_day: allDay, ...rest }) => JSON.stringify(rest);
  return timing(a) === timing(b);
}

// HH:mm of an instant in a zone (the busy note of a prompt).
const clockIn = (ms, tz) => { const w = wallOf(ms, tz); return `${pad(w.hh)}:${pad(w.mm)}`; };

// ---- Text (English; Chinese in public/js/i18n-zh-extra.js, which has a template per sentence and the day names) ----
function dayList(days) {
  const names = days.map(day => DAY_NAMES[day - 1]);
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
// "for 1 hour 30 minutes", "for 45 minutes", "for 2 hours", or "all day".
function lengthText(schedule) {
  if (schedule.all_day) return 'all day';
  if (!Number.isInteger(schedule.duration)) return null;
  const hours = Math.floor(schedule.duration / 60);
  const minutes = schedule.duration % 60;
  const words = [];
  if (hours) words.push(hours === 1 ? '1 hour' : `${hours} hours`);
  if (minutes) words.push(minutes === 1 ? '1 minute' : `${minutes} minutes`);
  return `for ${words.join(' ')}`;
}
// "Every 10 minutes", "Every hour", "Every 2 hours" (the first time of the rule is not in the sentence), "Every Monday at 09:00", "Once on 2026-12-01 at 10:00", "Every year on 11-15 at 09:00", "Every year on lunar month 10, day 7 at 09:00" ("lunar leap
// month 6"), parts after " · ": "birthday" or "anniversary", the length ("for 1 hour 30 minutes", "all day"), "starting <date>", "until <date>",
// "ends after <n> times".
function describe(schedule) {
  if (!schedule) return null;
  if (schedule.kind === 'once') return [`Once on ${schedule.at.slice(0, 10)} at ${schedule.at.slice(11)}`, lengthText(schedule)].filter(Boolean).join(' · ');
  const { rule } = schedule;
  let head;
  if (rule.freq === 'minutes') head = `Every ${rule.interval === 1 ? 'minute' : `${rule.interval} minutes`}`;
  else if (rule.freq === 'hours') head = `Every ${rule.interval === 1 ? 'hour' : `${rule.interval} hours`}`;
  else if (rule.freq === 'daily' || (rule.freq === 'every' && rule.interval === 1) || (rule.freq === 'weekly' && rule.days.length === 7)) head = `Every day at ${rule.time}`;
  else if (rule.freq === 'weekdays' || (rule.freq === 'weekly' && rule.days.join() === '1,2,3,4,5')) head = `Every weekday at ${rule.time}`;
  else if (rule.freq === 'weekly') head = `Every ${dayList(rule.days)} at ${rule.time}`;
  else if (rule.freq === 'monthly') head = `Every month on day ${rule.day} at ${rule.time}`;
  else if (rule.freq === 'yearly' && rule.calendar === 'lunar') head = `Every year on lunar ${rule.leap ? 'leap ' : ''}month ${rule.month}, day ${rule.day} at ${rule.time}`;
  else if (rule.freq === 'yearly') head = `Every year on ${pad(rule.month)}-${pad(rule.day)} at ${rule.time}`;
  else head = `Every ${rule.interval} days at ${rule.time}`;
  const parts = [head];
  if (rule.occasion) parts.push(rule.occasion); // "birthday" or "anniversary"
  if (lengthText(schedule)) parts.push(lengthText(schedule));
  if (schedule.starts) parts.push(`starting ${schedule.starts}`);
  if (schedule.ends && schedule.ends.kind === 'on') parts.push(`until ${schedule.ends.date}`);
  if (schedule.ends && schedule.ends.kind === 'after') parts.push(schedule.ends.count === 1 ? 'ends after 1 time' : `ends after ${schedule.ends.count} times`);
  return parts.join(' · ');
}

// POST /api/attention/schedule/preview: { next: [up to 3 ISO UTC], text } or { next: [], text: null, error } for a schedule that is not valid.
function preview(value, nowMs, { tz } = {}) {
  try {
    const schedule = normalizeSchedule(value, { tz, starts: dateText(localDateOf(nowMs, validZone(tz) ? tz : 'UTC')), anchor: anchorNow(nowMs, validZone(tz) ? tz : 'UTC') });
    if (!schedule) return { next: [], text: null, error: 'schedule must be a JSON object' };
    const next = upcoming(schedule, nowMs);
    if (!next.length && schedule.kind === 'repeat' && schedule.rule.freq === 'yearly' && !schedule.ends) {
      return { next, text: describe(schedule), error: `This date does not come in the next ${YEARLY_YEARS} years` };
    }
    if (!next.length) return { next, text: describe(schedule), error: 'The schedule ends before its next time' };
    return { next, text: describe(schedule) };
  } catch (error) {
    if (error instanceof ScheduleError) return { next: [], text: null, error: error.message };
    throw error;
  }
}

// The wall time of now in a zone, rounded down to the minute: the default start of an every-N-minutes or every-N-hours rule.
const anchorNow = (nowMs, tz) => { const w = wallOf(nowMs, tz); return `${w.y}-${pad(w.m)}-${pad(w.d)}T${pad(w.hh)}:${pad(w.mm)}`; };

// The zone of this machine (TZ in the environment, else the system's).
const systemZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

// ---- The frequency of a rule ("The frequency warning" in docs/design/attention-prompt-schedules.md) ----
// How many times a day a schedule runs at most: every N minutes 1440 / N, every N hours 24 / N (rounded up: 59 minutes is 25 runs a day, 61 minutes is 24),
// any other rule and a one-off time at most once a day.
function runsPerDay(schedule) {
  if (!isPlainObject(schedule) || schedule.kind !== 'repeat' || !isPlainObject(schedule.rule)) return schedule ? 1 : 0;
  const { rule } = schedule;
  if (rule.freq === 'minutes' && Number.isInteger(rule.interval) && rule.interval > 0) return Math.ceil(1440 / rule.interval);
  if (rule.freq === 'hours' && Number.isInteger(rule.interval) && rule.interval > 0) return Math.ceil(24 / rule.interval);
  return 1;
}
// The warning of a prompt action on a schedule that runs more than 24 times a day, or null. `action` and `schedule` are the canonical objects.
function frequencyWarning(action, schedule) {
  if (!isPlainObject(action) || action.kind !== 'prompt') return null;
  const runs = runsPerDay(schedule);
  if (runs <= FREQUENT_RUNS_PER_DAY) return null;
  return {
    code: 'PROMPT_FREQUENT', runs_per_day: runs,
    message: `This prompt runs ${runs} times a day. Each run is a model turn that uses tokens, and frequent runs make the conversation compact its context again and again. A script schedule may suit better.`,
  };
}

module.exports = {
  CAPABILITY, YEARLY_CAPABILITY, DURATION_CAPABILITY, SNOOZE_CAPABILITY, RESTORE_CAPABILITY, PROMPT_DELIVERY_CAPABILITY, PAUSE_CAPABILITY, BOUND_CAPABILITY, BUSY_WAIT_DEFAULT, BUSY_WAIT_MAX, FREQUENT_RUNS_PER_DAY, runsPerDay, frequencyWarning, DURATION_MAX, FREQS, CALENDARS, OCCASIONS, RANGE_DAYS, DAY_NAMES, PROMPT_MAX, SCRIPT_MAX, SCRIPT_TIMEOUT_DEFAULT, SCRIPT_TIMEOUT_MAX, ScheduleError,
  normalizeSchedule, normalizeThenAction, nextOccurrence, occurrencesBetween, occurrencesIn, firstTimeOn, upcoming, describe, preview, endOf, sameTiming,
  localToUtc, localDateOf, dateText, clockIn, validZone, systemZone, anchorNow, minGapMs, SUBDAILY_CAPABILITY, MIN_GAP_MINUTES, TOO_FREQUENT, MINUTES_INTERVAL_MAX, HOURS_INTERVAL_MAX,
};
