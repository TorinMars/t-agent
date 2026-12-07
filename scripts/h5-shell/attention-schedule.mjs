// The form of "When" and "Then" in the T-Attention edit view, the sessions a prompt can go to and "Send now" ("Scheduled and recurring tasks" in
// docs/design/page-attention.md). Pure logic, no DOM and no requests (test/attention-schedule-model.test.js). Only the T-Attention chunk
// (Attention.jsx) imports it, so none of it is part of the first screen; the sections and the row line, which the list needs, are in
// attention-model.mjs.
import { CLOSED_STATUSES, contextOf, isPaused, scheduleLine, scheduleOf, thenOf } from './attention-model.mjs';
import scheduleRules from '../../services/attention-schedule.js';

// The choices of the "Repeats" select, in its order. "Every week" rather than "Weekly", whose Chinese is already taken by the Learn page's reports.
export const FREQUENCIES = [
  { value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' }, { value: 'every', label: 'Every N days' }, { value: 'yearly', label: 'Every year' },
  { value: 'hours', label: 'Every N hours' }, { value: 'minutes', label: 'Every N minutes' },
];
// "Every N minutes" and "Every N hours" only on an engine that lists this capability ("Every N minutes and hours" in docs/design/attention-schedules.md); an
// item that already has such a rule keeps the choice wherever it is edited. The rule has no clock time: its first time is `rule.starts` (the save time unless
// the item had one), then every interval in absolute time; the shortest interval of any rule is 5 minutes.
export const SUBDAILY_CAPABILITY = 'attention:sub-daily';
export const SUBDAILY_FREQS = new Set(['minutes', 'hours']);
export const MIN_MINUTES = 5;
export const MAX_MINUTES = 1440;
export const MAX_HOURS = 168;
const SUBDAILY_DEFAULT = { minutes: '10', hours: '1' };
// "Every year" (birthdays, anniversaries, solar or lunar dates) only on an engine that lists this capability ("Yearly dates" in
// docs/design/attention-schedules.md); an item that already has a yearly rule keeps the choice wherever it is edited.
export const YEARLY_CAPABILITY = 'attention:yearly';
// Whether an engine takes yearly rules: this machine always (the page and its engine are one version); another engine when its `/info` lists the
// capability (`sources` of h5.js, `capabilities` read for every linked engine); null while that is not known yet.
export function yearlyOn(sources, engine) {
  if (engine === 'local') return true;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === engine);
  if (!source || !Array.isArray(source.capabilities)) return null;
  return source.capabilities.includes(YEARLY_CAPABILITY);
}
// A length (`schedule.duration`, whole minutes 1 to 1439) and "All day" (`schedule.all_day`) only on an engine that lists this capability ("Duration
// and all day" in docs/design/attention-schedules.md); without it the form has neither and the items show as before.
export const DURATION_CAPABILITY = 'attention:duration';
const capabilityOn = (sources, engine, name) => {
  if (engine === 'local') return true;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === engine);
  if (!source || !Array.isArray(source.capabilities)) return null;
  return source.capabilities.includes(name);
};
export const durationOn = (sources, engine) => capabilityOn(sources, engine, DURATION_CAPABILITY);
export const subdailyOn = (sources, engine) => capabilityOn(sources, engine, SUBDAILY_CAPABILITY);
// The interval a form starts with when the person chooses Every N minutes or Every N hours.
export const subdailyDefault = freq => SUBDAILY_DEFAULT[freq] || '1';
// The choices of the Duration select, in minutes ('' keeps none: the calendar draws it 1 hour long; 'custom' shows a minutes field).
export const DURATIONS = [
  { value: '', label: 'Not set' }, { value: '15', label: '15 min' }, { value: '30', label: '30 min' }, { value: '45', label: '45 min' },
  { value: '60', label: '1 hour' }, { value: '90', label: '1.5 hours' }, { value: '120', label: '2 hours' }, { value: '180', label: '3 hours' },
  { value: 'custom', label: 'Custom…' },
];
const PRESET_MINUTES = new Set(DURATIONS.map(entry => entry.value).filter(value => value && value !== 'custom'));
// The Duration select's value for the form: the preset, 'custom' (a length of its own, or chosen), or '' (none).
export const durationChoice = form => (form.durationCustom ? 'custom' : !form.duration ? '' : PRESET_MINUTES.has(String(form.duration)) ? String(form.duration) : 'custom');
export const MIDNIGHT_ERROR = 'It would end after midnight: choose an earlier end or a shorter duration';
const minutesOfTime = time => { const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || '')); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };
// The start of the form's event ('HH:mm' of Once or of the rule).
export const formStart = form => (form.when === 'once' ? form.onceTime : form.time);
// "Ends at" from the start and the duration: 'HH:mm' ('00:00' for midnight itself, the latest end the engine takes), '' (no duration or no start),
// or null (it would end after midnight: refused).
export function formEnd(form) {
  const start = minutesOfTime(formStart(form));
  const length = Number(form.duration);
  if (start === null || !form.duration || !Number.isInteger(length) || length < 1) return '';
  const end = start + length;
  return end > 24 * 60 ? null : `${pad2(Math.floor(end / 60) % 24)}:${pad2(end % 60)}`;
}
// "Ends at" changed: the duration it gives ({ duration: '90' }), or { error } when the end is not after the start (it would be after midnight);
// 00:00 is midnight at the end of the day.
export function durationFromEnd(form, end) {
  const start = minutesOfTime(formStart(form));
  const typed = minutesOfTime(end);
  const at = typed === 0 ? 24 * 60 : typed;
  if (start === null || at === null) return { error: 'Choose a time' };
  if (at <= start) return { error: MIDNIGHT_ERROR };
  return { duration: String(at - start) };
}
// Whether the Duration row applies to the form: Once, or a repeat that is not a birthday or an anniversary (those are all day by nature).
export const durationApplies = form => form.when === 'once' || (form.when === 'repeat' && !SUBDAILY_FREQS.has(form.freq) && !(form.freq === 'yearly' && (form.occasion === 'birthday' || form.occasion === 'anniversary')));
// The occasions of a yearly rule ("What it is" in the edit view), the first is none.
export const OCCASIONS = [{ value: '', label: 'A yearly reminder' }, { value: 'birthday', label: 'Birthday' }, { value: 'anniversary', label: 'Anniversary' }];
const FREQ_VALUES = new Set(FREQUENCIES.map(entry => entry.value));
// The engines whose items carry a schedule: their edit view has "When" and "Then".
export const hasSchedule = items => (items || []).some(item => item && Object.prototype.hasOwnProperty.call(item, 'schedule'));

// The row buttons of a scheduled task that waits for the person (Needs you, its time came): a prompt whose session was busy (or gone) has "Send now";
// a script that failed (another exit code, or stopped at its time limit) has "View log" (a background run has no terminal: the log of the last run) or,
// for a run of an older version that has the terminal of that run (`context.tagent`), "Open terminal", and "Run again". "Run again" runs
// `POST <engine>/:id/run-now`. -> a list of English labels.
export function retryActions(item) {
  if (!item || item.status !== 'waiting_user' || item.schedule_state !== 'due') return [];
  const kind = thenOf(item).kind;
  if (kind === 'prompt') return ['Send now'];
  if (kind !== 'script') return [];
  const tagent = contextOf(item).tagent;
  const terminal = tagent && tagent.terminal_id;
  return [terminal ? 'Open terminal' : 'View log', 'Run again'];
}
// The terminal a failed script ran in (`context.tagent` of the item, which the owner points at it), as `ui.actions.openRow` takes it: its task's row
// of the one task list on the item's own engine (`ref`, else its id) and the terminal id; null when that task is not listed. The terminal is new, so the
// task list may not list it yet: it is opened whether or not the task's sessions show it.
export function scriptTerminal(context, engine, tasks) {
  const tagent = context && context.tagent;
  if (!tagent || tagent.task_id == null || !tagent.terminal_id) return null;
  // A run on another engine (`tagent.instance`) opens that engine's terminal.
  const where = actionEngine(tagent.instance, tasks, engine);
  const row = (tasks || []).find(entry => entry && entry.source === where && String(entry.id) === String(tagent.task_id));
  return row ? { taskId: row.ref != null ? row.ref : row.id, terminalId: String(tagent.terminal_id) } : null;
}

// ── The sessions a prompt can go to: the sessions of the item's OWNER engine, from the one task list (state.taskList.tasks, each row with its
// `source`, the engine key) ──
// The terminal rows of a task row when the task list knows them (an open task), else null.
const listedTerminals = row => {
  const list = row && row.sessions;
  const known = list && !list.note && Array.isArray(list.rows) ? list.rows.filter(entry => entry && entry.kind === 'terminal') : null;
  return known ? known.map(entry => ({ id: String(entry.id), title: entry.title || '', agent: entry.agent || null })) : null;
};
// The tasks of `engine` in the task list, each with its sessions: the ones the task list lists, else the ones read for the edit view (`read`, a map
// '<task id>' -> [{ id, title, agent }]), else null (not known yet). -> [{ taskId, title, sessions }]
export function sessionTasks(tasks, engine, read = new Map()) {
  return (tasks || []).filter(row => row && row.source === engine && row.id != null && !row.stale).map(row => ({
    taskId: row.id, title: String(row.title || ''), sessions: listedTerminals(row) || read.get(String(row.id)) || null,
  }));
}
// The task list source whose session or task an action names: the device whose instance id is `instance` (with the tasks on the main engine, a prompt
// or script names its engine: "A script on another engine" in docs/design/attention-schedule-runs.md), else `engine`, the item's own. An engine that is
// not in the task list is `instance:<id>`, a source with no tasks (the edit view then shows "The saved task").
export function actionEngine(instance, tasks, engine) {
  if (!instance) return engine;
  const row = (tasks || []).find(entry => entry && entry.device && entry.device.instanceId === instance);
  return row ? row.source : `instance:${instance}`;
}
// What a row line names (`scheduleLine`'s `targetName`): a prompt's session (its name in the task list, or as read, else its task's title), a
// script's task (its title); '' when not known. `read` belongs to `engine`.
export function targetName(then, tasks, engine, read = new Map()) {
  if (!then || (then.kind !== 'prompt' && then.kind !== 'script')) return '';
  const where = actionEngine(then.instance, tasks, engine);
  const task = sessionTasks(tasks, where, where === engine ? read : new Map()).find(entry => String(entry.taskId) === String(then.task_id));
  if (!task) return '';
  if (then.kind === 'script') return task.title;
  const session = (task.sessions || []).find(entry => entry.id === String(then.terminal_id));
  return (session && session.title) || task.title;
}
export const sessionValue = (taskId, terminalId) => (taskId == null || !terminalId ? '' : `${taskId}|${terminalId}`);

// ── The form of "When" and "Then" ──
const pad2 = n => String(n).padStart(2, '0');
const isoDay = date => (date.getDay() + 6) % 7 + 1; // Monday = 1
const dayKey = date => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
// The date and time a new one-off event on `day` (YYYY-MM-DD) starts with: 09:00, but when `day` is today and 09:00 has passed, the next full hour
// (tomorrow 09:00 when that would cross midnight), so the server does not fire the reminder at once. Local time, as the rest of the form.
export function onceDefault(day, now = new Date()) {
  if (day !== dayKey(now) || now.getHours() < 9) return { onceDate: day, onceTime: '09:00' };
  const hour = now.getHours() + 1;
  if (hour >= 24) return { onceDate: dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)), onceTime: '09:00' };
  return { onceDate: day, onceTime: `${pad2(hour)}:00` };
}
// The fields of the form from the item (or the defaults for a task without a schedule, from `now`): strings and lists, as the inputs hold them.
// The scopes a script may be given for tcli (its schedule grant): the order and the names of the server (services/attention-schedule.js GRANT_SCOPES).
export const GRANT_SCOPES = ['browser', 'oss', 'notify', 'mindmap'];
export const PROMPT_WAIT_DEFAULT = 30;
export const PROMPT_WAIT_MAX = 240;
export const PROMPT_WAIT_CAPABILITY = 'attention:prompt-delivery';
export const PAUSE_CAPABILITY = 'attention:pause';
export const BOUND_CAPABILITY = 'attention:bound';
export const promptWaitOn = (sources, engine) => capabilityOn(sources, engine, PROMPT_WAIT_CAPABILITY);
export const pauseOn = (sources, engine) => capabilityOn(sources, engine, PAUSE_CAPABILITY);
export function scheduleForm(item, now = new Date()) {
  const schedule = scheduleOf(item);
  const rule = (schedule && schedule.rule) || {};
  const ends = (schedule && schedule.ends) || {};
  const then = schedule ? thenOf(item) : { kind: 'remind' };
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const at = schedule && schedule.kind === 'once' && typeof schedule.at === 'string' ? schedule.at : '';
  return {
    when: schedule ? schedule.kind : 'none',
    onceDate: at.slice(0, 10) || dayKey(tomorrow), onceTime: at.slice(11, 16) || '09:00',
    freq: FREQ_VALUES.has(rule.freq) ? rule.freq : 'weekly', time: rule.time || '09:00',
    days: Array.isArray(rule.days) && rule.days.length ? [...rule.days].map(Number) : [isoDay(now)],
    day: String(rule.day || now.getDate()), interval: String(rule.freq === 'every' && rule.interval ? rule.interval : 2),
    // Every N minutes or hours: the interval, and the first time of a saved rule (`rule.starts`), which a save sends back unchanged; a new rule has none and starts at the save.
    subInterval: String(SUBDAILY_FREQS.has(rule.freq) && rule.interval ? rule.interval : subdailyDefault(SUBDAILY_FREQS.has(rule.freq) ? rule.freq : 'minutes')),
    anchor: SUBDAILY_FREQS.has(rule.freq) && typeof rule.starts === 'string' ? rule.starts : '',
    // Every year: the calendar, the month and day (lunar ones in the lunar calendar), a leap month, what it is and the year it began.
    calendar: rule.calendar === 'lunar' ? 'lunar' : 'solar', month: String(rule.freq === 'yearly' && rule.month ? rule.month : now.getMonth() + 1),
    yearDay: String(rule.freq === 'yearly' && rule.day ? rule.day : now.getDate()), leap: Boolean(rule.leap), occasion: rule.occasion || '',
    year: Number.isInteger(rule.year) ? String(rule.year) : '',
    starts: (schedule && schedule.starts) || (schedule && schedule.kind === 'repeat' ? '' : dayKey(now)), // a saved repeat without a start keeps none
    endsKind: ends.kind === 'on' || ends.kind === 'after' ? ends.kind : 'never', endsDate: ends.date || '', endsCount: String(ends.count || 10),
    // A prompt waits up to this many minutes for a busy session (`then_action.busy_wait_min`, default 30); `waitSet`: the saved action has one, so a save sends it back.
    waitMin: String(then.kind === 'prompt' && Number.isInteger(then.busy_wait_min) ? then.busy_wait_min : PROMPT_WAIT_DEFAULT), waitSet: then.kind === 'prompt' && Number.isInteger(then.busy_wait_min),
    // The acknowledgement of the frequency warning made in this edit (an ISO time; the server sets its own time). A saved one is not copied here: a new rule clears it there.
    ack: '',
    then: then.kind, session: then.kind === 'prompt' ? sessionValue(then.task_id, then.terminal_id) : '', prompt: then.kind === 'prompt' ? String(then.text || '') : '',
    scriptTask: then.kind === 'script' && then.task_id != null ? String(then.task_id) : '', script: then.kind === 'script' ? String(then.script || '') : '',
    timeoutMin: String((then.kind === 'script' && then.timeout_min) || 30),
    // What the script may use of tcli (`then_action.grant_scopes`): all four until the person unchecks one.
    grantScopes: then.kind === 'script' && Array.isArray(then.grant_scopes) ? GRANT_SCOPES.filter(scope => then.grant_scopes.includes(scope)) : [...GRANT_SCOPES],
    // The engine of the saved prompt's session or script's task (`then_action.instance`): the edit view lists that engine's tasks, and a save names it.
    actionInstance: (then.kind === 'prompt' || then.kind === 'script') && typeof then.instance === 'string' ? then.instance : '',
    // Duration and All day ('' and false for a schedule without them, which the calendar draws 1 hour long).
    duration: schedule && Number.isInteger(schedule.duration) ? String(schedule.duration) : '', durationCustom: false,
    allDay: Boolean(schedule && schedule.all_day === true),
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const inRange = (text, min, max) => { const value = Number(text); return String(text ?? '').trim() !== '' && Number.isInteger(value) && value >= min && value <= max ? value : null; };
// A yearly rule from its fields ({ calendar, month, day, leap, occasion, year, time }, strings as the inputs hold them): `{ rule }` in the server's
// canonical key order, or `{ error }` (an English sentence). A solar date must exist at least in a leap year (2-29 yes, 2-30 no); a lunar day is 1 to
// 30; the year it began is optional (1900 to 2100).
export function yearlyRule(fields) {
  const calendar = fields && fields.calendar === 'lunar' ? 'lunar' : 'solar';
  const month = inRange(fields && fields.month, 1, 12);
  if (month === null) return { error: 'Choose the month' };
  const day = inRange(fields.day, 1, calendar === 'lunar' ? 30 : 31);
  if (day === null) return { error: calendar === 'lunar' ? 'The lunar day is 1 to 30' : 'The day of the month is 1 to 31' };
  if (calendar === 'solar' && day > new Date(Date.UTC(2024, month, 0)).getUTCDate()) return { error: 'This month has no such day' };
  if (!TIME_RE.test(fields.time || '')) return { error: 'Choose a time' };
  const rule = { freq: 'yearly', calendar, month, day };
  if (calendar === 'lunar' && fields.leap) rule.leap = true;
  if (fields.occasion === 'birthday' || fields.occasion === 'anniversary') rule.occasion = fields.occasion;
  if (String(fields.year ?? '').trim() !== '') {
    const year = inRange(fields.year, 1900, 2100);
    if (year === null) return { error: 'The year is 1900 to 2100' };
    rule.year = year;
  }
  rule.time = fields.time;
  return { rule };
}
// The form as the body of a save: `{ schedule, then_action }`, or `{ error }` (an English sentence) when it cannot be saved. No date clears both. The
// time zone is left to the owner engine, which takes its own when it saves (the page does not know the owner's zone).
export function scheduleFromForm(form) {
  if (!form || form.when === 'none' || form.when === undefined) return { schedule: null, then_action: null };
  let schedule;
  if (form.when === 'once') {
    if (!DATE_RE.test(form.onceDate || '') || !TIME_RE.test(form.onceTime || '')) return { error: 'Choose a date and a time' };
    schedule = { kind: 'once', at: `${form.onceDate}T${form.onceTime}` };
  } else {
    if (!FREQ_VALUES.has(form.freq)) return { error: 'Choose how often it repeats' };
    const subdaily = SUBDAILY_FREQS.has(form.freq);
    if (!subdaily && !TIME_RE.test(form.time || '')) return { error: 'Choose a time' };
    let rule = subdaily ? { freq: form.freq } : { freq: form.freq, time: form.time };
    if (subdaily) {
      const minutes = form.freq === 'minutes';
      const interval = inRange(form.subInterval, minutes ? MIN_MINUTES : 1, minutes ? MAX_MINUTES : MAX_HOURS);
      if (interval === null) return { error: minutes ? 'Repeat every 5 to 1440 minutes' : 'Repeat every 1 to 168 hours' };
      rule.interval = interval;
      if (form.anchor) rule.starts = form.anchor;
    }
    if (form.freq === 'yearly') {
      const made = yearlyRule({ calendar: form.calendar, month: form.month, day: form.yearDay, leap: form.leap, occasion: form.occasion, year: form.year, time: form.time });
      if (made.error) return { error: made.error };
      rule = made.rule;
    }
    if (form.freq === 'weekly') {
      const days = [...new Set((form.days || []).map(Number).filter(day => day >= 1 && day <= 7))].sort((a, b) => a - b);
      if (!days.length) return { error: 'Choose at least one day' };
      rule.days = days;
    }
    if (form.freq === 'monthly') { const day = inRange(form.day, 1, 31); if (day === null) return { error: 'The day of the month is 1 to 31' }; rule.day = day; }
    if (form.freq === 'every') { const interval = inRange(form.interval, 1, 365); if (interval === null) return { error: 'Repeat every 1 to 365 days' }; rule.interval = interval; }
    schedule = { kind: 'repeat', rule };
    if (form.starts && !subdaily) { if (!DATE_RE.test(form.starts)) return { error: 'Choose the start date' }; schedule.starts = form.starts; }
    if (form.endsKind === 'on') {
      if (!DATE_RE.test(form.endsDate || '')) return { error: 'Choose the end date' };
      if (form.starts && !subdaily && form.endsDate < form.starts) return { error: 'The end date is before the start' };
      schedule.ends = { kind: 'on', date: form.endsDate };
    } else if (form.endsKind === 'after') {
      const count = inRange(form.endsCount, 1, 9999);
      if (count === null) return { error: 'End after 1 to 9999 times' };
      schedule.ends = { kind: 'after', count };
    }
  }
  if (durationApplies(form)) {
    if (form.allDay) schedule.all_day = true;
    else if (form.endError) return { error: form.endError };
    else if (String(form.duration ?? '').trim() !== '') {
      const length = inRange(form.duration, 1, 1439);
      if (length === null) return { error: 'The duration is 1 to 1439 minutes' };
      if (formEnd({ ...form, duration: String(length) }) === null) return { error: MIDNIGHT_ERROR };
      schedule.duration = length;
    }
  }
  if (form.then === 'script') {
    if (!form.scriptTask) return { error: 'Choose the task the script runs in' };
    const script = String(form.script || '').trim();
    if (!script) return { error: 'Write the script to run' };
    if (script.length > 4000) return { error: 'The script is longer than 4000 characters' };
    const timeout = inRange(form.timeoutMin, 1, 720);
    if (timeout === null) return { error: 'The time limit is 1 to 720 minutes' };
    const task = String(form.scriptTask);
    // All four is the default and is not sent (an older engine does not know the field); a list is sent only when the person unchecked one.
    const scopes = Array.isArray(form.grantScopes) ? GRANT_SCOPES.filter(scope => form.grantScopes.includes(scope)) : [...GRANT_SCOPES];
    return { schedule, then_action: { kind: 'script', task_id: Number.isFinite(Number(task)) ? Number(task) : task, script, timeout_min: timeout, ...(scopes.length === GRANT_SCOPES.length ? {} : { grant_scopes: scopes }), ...(form.actionInstance ? { instance: form.actionInstance } : {}) } };
  }
  if (form.then !== 'prompt') return { schedule, then_action: { kind: 'remind' } };
  const [task, ...terminal] = String(form.session || '').split('|');
  if (!task || !terminal.length || !terminal.join('|')) return { error: 'Choose a session for the prompt' };
  const text = String(form.prompt || '').trim();
  if (!text) return { error: 'Write the prompt to send' };
  if (text.length > 4000) return { error: 'The prompt is longer than 4000 characters' };
  // The wait is sent when it is not the default or the saved action had one (an older engine does not know the field); a bad number is an error the person sees.
  const wait = inRange(form.waitMin, 0, PROMPT_WAIT_MAX);
  if (wait === null) return { error: 'The wait is 0 to 240 minutes' };
  const sendWait = wait !== PROMPT_WAIT_DEFAULT || form.waitSet === true;
  return {
    schedule,
    then_action: {
      kind: 'prompt', task_id: Number.isFinite(Number(task)) ? Number(task) : task, terminal_id: terminal.join('|'), text, ...(form.actionInstance ? { instance: form.actionInstance } : {}),
      ...(sendWait ? { busy_wait_min: wait } : {}), ...(form.ack ? { frequency_ack_at: form.ack } : {}),
    },
  };
}
// The frequency warning of a form (live, under the rule) or of a saved item: { runs_per_day, message } for a prompt that runs more than 24 times a day, else null.
// The same pure rule as the server's (services/attention-schedule.js), so the page and the engine never disagree.
export function formFrequency(form) {
  if (!form || form.when === 'none' || form.when === undefined || form.then !== 'prompt') return null;
  const made = scheduleFromForm({ ...form, session: form.session || '0|x', prompt: form.prompt || 'x' });
  return made.error ? null : scheduleRules.frequencyWarning(made.then_action, made.schedule);
}
export function itemFrequency(item) {
  const schedule = scheduleOf(item);
  return schedule ? scheduleRules.frequencyWarning(thenOf(item), schedule) : null;
}
// A frequent prompt the person has not acknowledged yet: the edit view shows a notice with "I understand".
export const needsAck = item => Boolean(itemFrequency(item)) && !thenOf(item).frequency_ack_at && !CLOSED_STATUSES.includes(item.status);
// The PATCH body of "I understand": the saved action sent back with the acknowledgement (the server sets the time).
export const ackBody = item => ({ then_action: { ...thenOf(item), frequency_ack_at: new Date().toISOString() } });
// The row buttons of a scheduled task that are not about its state: Stop waiting while a prompt waits for its session; Pause or Resume of a schedule that
// has a next time (or is paused) on an engine that has pause. -> a list of English labels.
export function scheduleActions(item, { canPause = true } = {}) {
  if (!item || !scheduleOf(item) || item.copy) return [];
  const out = [];
  if (item.wait_until && thenOf(item).kind === 'prompt') out.push('Stop waiting');
  if (canPause && !CLOSED_STATUSES.includes(item.status)) out.push(isPaused(item) ? 'Resume' : 'Pause');
  return out;
}
// Two schedules (or actions) compared by what they mean: the zone, an end of "never" and the fields the server adds are left out, the days sorted.
function sameSchedule(schedule) {
  if (!schedule) return null;
  if (schedule.kind === 'once') return { kind: 'once', at: String(schedule.at || '').slice(0, 16), ...(schedule.all_day === true ? { all_day: true } : Number.isInteger(schedule.duration) ? { duration: schedule.duration } : {}) };
  const rule = schedule.rule || {};
  const out = { kind: 'repeat', freq: rule.freq, time: rule.time };
  if (SUBDAILY_FREQS.has(rule.freq)) { out.interval = Number(rule.interval); delete out.time; if (rule.starts) out.anchor = rule.starts; }
  if (rule.freq === 'weekly') out.days = [...new Set((rule.days || []).map(Number))].sort((a, b) => a - b);
  if (rule.freq === 'monthly') out.day = Number(rule.day);
  if (rule.freq === 'every') out.interval = Number(rule.interval);
  if (rule.freq === 'yearly') {
    Object.assign(out, { calendar: rule.calendar === 'lunar' ? 'lunar' : 'solar', month: Number(rule.month), day: Number(rule.day), leap: Boolean(rule.leap), occasion: rule.occasion || '' });
    out.year = Number.isInteger(rule.year) ? rule.year : null;
  }
  if (schedule.starts) out.starts = schedule.starts;
  if (schedule.all_day === true) out.all_day = true;
  else if (Number.isInteger(schedule.duration)) out.duration = schedule.duration;
  const ends = schedule.ends || {};
  if (ends.kind === 'on') out.ends = `on ${ends.date}`;
  if (ends.kind === 'after') out.ends = `after ${Number(ends.count)}`;
  return out;
}
function sameThen(then, { saved = false } = {}) {
  // `wait`: the saved wait (30 when none); `ack`: only the new acknowledgement of this edit counts (the saved one is kept by the engine).
  if (then && then.kind === 'prompt') return { kind: 'prompt', task: String(then.task_id), terminal: String(then.terminal_id), text: String(then.text || ''), wait: Number.isInteger(then.busy_wait_min) ? then.busy_wait_min : PROMPT_WAIT_DEFAULT, ack: !saved && Boolean(then.frequency_ack_at) };
  if (then && then.kind === 'script') {
    // A script saved before the permissions existed has none: it counts as all four, which is what the form shows for it.
    const scopes = Array.isArray(then.grant_scopes) ? GRANT_SCOPES.filter(scope => then.grant_scopes.includes(scope)) : [...GRANT_SCOPES];
    return { kind: 'script', task: String(then.task_id), script: String(then.script || ''), timeout: Number(then.timeout_min) || 30, scopes };
  }
  return { kind: 'remind' };
}

// The schedule part of the PATCH body of the edit view: `schedule` and `then_action` only when they changed (compared by meaning), {} when neither did.
// `item` is the item as the edit view opened (not the live one), so a schedule the person did not touch is never sent back.
// A form that cannot be saved gives {} too: the edit view shows `scheduleFromForm`'s error first.
export function schedulePatch(item, form) {
  if (!form || form.when === undefined) return {};
  const made = scheduleFromForm(form);
  if (made.error) return {};
  const out = {};
  const schedule = scheduleOf(item);
  if (JSON.stringify(sameSchedule(made.schedule)) !== JSON.stringify(sameSchedule(schedule))) out.schedule = made.schedule;
  if (JSON.stringify(sameThen(made.then_action)) !== JSON.stringify(sameThen(schedule ? thenOf(item) : null, { saved: true }))) out.then_action = made.then_action;
  return out;
}

// ── The row line of a yearly rule (`rowLine`): here, in the T-Attention chunk, so the first screen (attention-model.mjs) does not grow ──
// A yearly rule's date: MM-DD as the other row lines write dates (solar, `{ raw: '11-15' }`) or `{ lunar: { month, day, leap }, raw }` (drawn as
// "lunar 10/7", in Chinese the month and day words; `raw` is the English for `tokensText`).
const yearlyDate = rule => (rule.calendar === 'lunar'
  ? { lunar: { month: Number(rule.month), day: Number(rule.day), leap: Boolean(rule.leap) }, raw: `lunar ${rule.leap ? 'leap ' : ''}${Number(rule.month)}/${Number(rule.day)}` }
  : { raw: `${pad2(Number(rule.month) || 1)}-${pad2(Number(rule.day) || 1)}` });
// The year number of a birthday or an anniversary on its next day (`occasionYears`): the solar year of that day minus the year it began; "turns 62",
// "8th anniversary" (the tokens of `occasionTokens`, templates of i18n-zh-ui.js).
const ordinalOf = n => { const tens = n % 100; return `${n}${tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`; };
export function occasionTokens(occasion, years) {
  if (!Number.isInteger(years) || years < 0) return [];
  if (occasion === 'birthday') return [`turns ${years}`];
  if (occasion === 'anniversary' && years > 0) return [`${ordinalOf(years)} anniversary`];
  return [];
}
// A yearly item's line: Every year · <the day it comes next, this device's date> · <the lunar date of a lunar rule> · turns 62 (· due now), then
// done and the action as for every rule. The day comes from `next_at` (`last_fired_at` while it is due: that is the day it came).
function yearlyParts(item, schedule, now) {
  const rule = schedule.rule;
  const at = Date.parse((item.schedule_state === 'due' ? item.last_fired_at : item.next_at) || '');
  const day = Number.isFinite(at) ? new Date(at) : null;
  const parts = [['Every year']];
  if (day) parts.push([{ raw: `${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}` }]);
  else if (rule.calendar !== 'lunar') parts.push([yearlyDate(rule)]);
  if (rule.calendar === 'lunar') parts.push([yearlyDate(rule)]);
  const years = Number.isInteger(rule.year) ? (day || now).getFullYear() - rule.year : null;
  const occasion = occasionTokens(rule.occasion, years);
  if (occasion.length) parts.push(occasion);
  if (item.schedule_state === 'due') parts.push(['due now']);
  else if (!day && !CLOSED_STATUSES.includes(item.status)) parts.push(['no next time']);
  return parts;
}
// The row line of an item (`scheduleLine` of attention-model.mjs, with the same options): a yearly rule's first parts are `yearlyParts` instead of
// its rule and next time; the done time and the action stay.
const TIME_PARTS = new Set(['next', 'due now', 'no next time']);
export function rowLine(item, options = {}) {
  const line = scheduleLine(item, options);
  const schedule = line && scheduleOf(item);
  if (!schedule) return line;
  if (schedule.kind !== 'repeat' || !schedule.rule || schedule.rule.freq !== 'yearly') return withRange(line, schedule);
  const rest = line.parts.slice(1).filter(part => !TIME_PARTS.has(part[0]));
  return { ...line, parts: [...yearlyParts(item, schedule, options.now || new Date()), ...rest] };
}
// A schedule with a duration or all day: the time of the rule (a repeat) or of the next time (once) is a range ("Weekdays 10:30–11:30",
// "Once · Mon 12-01 10:00–11:30") or "all day" ("Every day all day", "Once · Mon 12-01 all day").
const CLOCK_RE = /(^|\s)(\d{2}):(\d{2})$/;
function rangeTokens(tokens, schedule) {
  const index = tokens.findIndex(token => token && typeof token === 'object' && token.raw != null && CLOCK_RE.test(token.raw));
  if (index < 0) return tokens;
  const raw = tokens[index].raw;
  const out = [...tokens];
  if (schedule.all_day === true) {
    const rest = raw.replace(CLOCK_RE, '').trim();
    out.splice(index, 1, ...(rest ? [{ raw: rest }] : []), 'all day');
    return out;
  }
  const match = CLOCK_RE.exec(raw);
  const end = Number(match[2]) * 60 + Number(match[3]) + schedule.duration;
  out[index] = { raw: `${raw}\u2013${end >= 24 * 60 ? '24:00' : `${pad2(Math.floor(end / 60))}:${pad2(end % 60)}`}` };
  return out;
}
function withRange(line, schedule) {
  if (schedule.all_day !== true && !Number.isInteger(schedule.duration)) return line;
  const at = schedule.kind === 'once' ? 1 : 0; // once: the next time; a repeat: its rule
  return { ...line, parts: line.parts.map((part, index) => (index === at ? rangeTokens(part, schedule) : part)) };
}
// The rule in a few words for the calendar's agenda: `ruleTokens`, but "Every year" and its time for a yearly rule.
export const yearlyWords = schedule => ['Every year', { raw: String((schedule.rule || {}).time || '') }];
