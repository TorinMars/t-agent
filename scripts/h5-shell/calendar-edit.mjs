// Creating and moving on the T-Attention calendar, pure ("Tap a slot, drag a block" in docs/design/page-attention-calendar.md): no DOM, no requests, no
// clock, so test/attention-calendar-edit.test.js runs it in Node. Only the T-Attention chunk imports it.
//
// - A tap (or double click) on an empty slot of the hour grid: `slotMinutes` (the half hour of the point) and `slotDefaults` (the date, the start and
//   the length the New event form opens with).
// - A drag of a block: `canDragEvent` (which events may move), `dropTarget` (the day and the 15-minute step under the pointer), `movedSchedule` (the
//   schedule with its new start; the PATCH body), `isSameMoment`.
// - The "To do" kind of New event: `todoBody`.
// All times are the wall times of the schedule (as the rest of the calendar draws them), so no time zone is involved here.
import { engineOf, engineHas, SCHEDULE_CAPABILITY } from './attention-model.mjs';
import { DAY_MINUTES, DEFAULT_MINUTES, timeOf } from './calendar-views.mjs';

export const TAP_STEP = 30; // a slot is a half hour
export const DRAG_STEP = 15; // a dragged block follows in 15-minute steps
export const LONG_PRESS_MS = 350; // a finger must rest this long on a block before it is lifted (a scroll stays a scroll)
export const DRAG_SLOP = 5; // pixels a pointer moves before a drag starts
export const TOUCH_SLOP = 8; // pixels a finger may drift while it waits for the long press
export const EDGE_PX = 40; // the grid scrolls when the pointer is this close to its top or bottom edge

// The minutes after midnight of a point `offsetPx` below the top of a day column (`hourPx` pixels an hour), rounded down to a whole `step`, never
// before 00:00 and never past the last step of the day.
export function slotMinutes(offsetPx, hourPx, step = TAP_STEP) {
  const raw = Math.floor(((Number(offsetPx) || 0) / hourPx) * 60 / step) * step;
  return Math.max(0, Math.min(DAY_MINUTES - step, raw));
}
// The fields a New event opened on a slot starts with: the date, the start time and a 1 hour length (shorter when 1 hour would pass midnight, so the
// form is saved as it opens). Without `minutes` (the all-day row, a month cell) there is no slot: null (the caller uses the default time).
export function slotDefaults(date, minutes) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= DAY_MINUTES) return null;
  return { onceDate: date, onceTime: timeOf(minutes), duration: String(Math.min(DEFAULT_MINUTES, DAY_MINUTES - minutes)) };
}
// The dashed block that marks the slot while the dialog is open: { date, minutes, length } or null.
export function ghostOf(date, minutes) {
  const slot = slotDefaults(date, minutes);
  return slot ? { date, minutes, length: Number(slot.duration) } : null;
}

// Whether a block of the time grid can be dragged: a one-off event with a time (not a repeating event, a birthday or an anniversary, whose rule
// would change; not an all-day or a to-do block), that is not the read copy of an offline engine, on an engine that lists `attention:schedule`
// (this machine always; another one once its capabilities are known).
export function canDragEvent(event, sources) {
  if (!event || event.kind !== 'once' || event.allDay || !event.time || !event.item) return false;
  if (event.item.copy) return false;
  return engineHas(sources, engineOf(event.item), SCHEDULE_CAPABILITY) === true;
}

// The place a dragged block would land: `date` of the column under the pointer, `offsetPx` the top of the block below the top of that column, `hourPx`
// pixels an hour and `length` the minutes the event lasts (it is kept inside the day).
export function dropTarget({ date, offsetPx, hourPx, length = DEFAULT_MINUTES }) {
  const steps = Math.round(((Number(offsetPx) || 0) / hourPx) * 60 / DRAG_STEP) * DRAG_STEP;
  const room = Math.max(0, DAY_MINUTES - Math.max(1, Math.min(length, DAY_MINUTES)));
  return { date, minutes: Math.max(0, Math.min(room - (room % DRAG_STEP), steps)) };
}
export const isSameMoment = (a, b) => Boolean(a && b) && a.date === b.date && a.minutes === b.minutes;
// 'YYYY-MM-DDTHH:mm' of a date and minutes.
export const atOf = (date, minutes) => `${date}T${timeOf(minutes)}`;
// The schedule of a one-off event moved to a new start: the kind, the new `at`, and what it keeps (the zone, the duration). The PATCH body is
// `{ schedule }`; an Undo sends the same with the old start.
export function movedSchedule(schedule, at) {
  const out = { kind: 'once', at };
  if (schedule && typeof schedule.tz === 'string' && schedule.tz) out.tz = schedule.tz;
  if (schedule && Number.isInteger(schedule.duration)) out.duration = schedule.duration;
  return out;
}
// The local Date of a wall time 'YYYY-MM-DDTHH:mm' (for "Moved to Thu 10:00").
export function wallDate(at) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(at || ''));
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5])) : null;
}

// The body of a new "To do": a task due on that day without a reminder (a `due_date` and no schedule). -> { body } or { error } (English).
export function todoBody(title, date) {
  const name = String(title || '').trim();
  if (!name) return { error: 'Write a title' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return { error: 'Choose a date' };
  return { body: { title: name, due_date: date } };
}
