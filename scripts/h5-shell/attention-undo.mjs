// The notices of a done, a skipped time, a Later and a reject, and the one request that takes each back ("Later and Undo" in docs/design/page-attention.md).
// Pure logic, no DOM and no requests (test/attention-undo.test.js); attention-feed.mjs draws the notices and sends the requests. A task is put back
// "exactly as it was": its status, its place among its siblings (`sort_order`) and, for a task with a schedule, its schedule state, next time, last done
// time and later time, through the engine's POST /:id/restore (capability attention:restore), which checks that the task is still as the done left it.
import { RESTORE_CAPABILITY, CLOSED_STATUSES, engineHas, engineOf, scheduleOf, whenText } from './attention-model.mjs';

const orNull = value => (value === undefined ? null : value);

// What to say and how to take back a task that was just marked done (`before`: the task as it was, `after`: the engine's answer).
// -> { kind: 'done' | 'skip', title, skipped, next, undo }; `skipped` / `next` are ISO times (kind 'skip': the time that was skipped and the next one, null
// when the schedule is over); `undo`: null when it cannot be taken back (an engine without attention:restore), else { via: 'patch' | 'restore', body }.
// A recurring task that still waits for its time is "skipped" by the circle: its next time passes without a firing.
export function donePlan(before, after, { sources = null } = {}) {
  if (!before || !after || CLOSED_STATUSES.includes(before.status)) return null;
  const schedule = scheduleOf(before);
  const skip = Boolean(schedule && schedule.kind === 'repeat' && before.schedule_state === 'waiting' && before.next_at);
  let undo = null;
  if (!schedule) {
    const body = { status: before.status };
    if (!before.copy && Number.isFinite(before.sort_order)) body.sort_order = before.sort_order;
    undo = { via: 'patch', body };
  } else if (scheduleOf(after) && engineHas(sources, engineOf(before), RESTORE_CAPABILITY) !== false) {
    undo = {
      via: 'restore',
      body: {
        from_status: after.status, from_next_at: orNull(after.next_at), from_schedule_state: orNull(after.schedule_state),
        status: before.status, next_at: orNull(before.next_at), schedule_state: orNull(before.schedule_state), last_done_at: orNull(before.last_done_at),
        snoozed_until: orNull(before.snoozed_until), attention_reason: orNull(before.attention_reason),
        ...(Number.isFinite(before.sort_order) ? { sort_order: before.sort_order } : {}),
      },
    };
  }
  return { kind: skip ? 'skip' : 'done', title: String(before.title || ''), skipped: skip ? before.next_at : null, next: skip ? orNull(after.next_at) : null, undo };
}

// The English text of the notice of a plan ("Marked done: <title>", "Skipped Fri 09:00 · next Mon 09:00"); `translate` turns the words of a day.
export function doneText(plan, now = new Date(), translate = word => word) {
  if (!plan) return '';
  if (plan.kind === 'skip') {
    const skipped = whenText(plan.skipped, now, translate);
    return plan.next ? `Skipped ${skipped} · next ${whenText(plan.next, now, translate)}` : `Skipped ${skipped}`;
  }
  return `Marked done: ${plan.title}`;
}

// What Reject sends at once: back to Working with the note "Rejected" (a reason added afterwards is one more note), the note of that reason, and what
// puts the task back in review (Undo).
export const rejectBody = reason => ({ status: 'working', attention_reason: null, activity: { kind: 'note', text: reason ? `Rejected: ${reason}` : 'Rejected' } });
export const reasonBody = reason => ({ activity: { kind: 'note', text: `Rejected: ${reason}` } });
export function rejectUndo(before) {
  return { status: before.status, attention_reason: orNull(before.attention_reason), activity: { kind: 'note', text: 'Reject undone' } };
}
