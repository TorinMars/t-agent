// Creating and moving on the T-Attention calendar (scripts/h5-shell/calendar-edit.mjs; "Tap a slot, drag a block" in
// docs/design/page-attention-calendar.md): the slot -> start mapping, which events can be dragged, the place a drop lands on, the moved schedule and
// the body of a "To do".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'calendar-edit.mjs')).href);
const once = { kind: 'once', at: '2026-12-02T14:00', tz: 'Asia/Taipei', duration: 90 };
const eventOf = (extra = {}, item = {}) => ({ key: 'local:1', kind: 'once', date: '2026-12-02', time: '14:00', duration: 90, allDay: false, item: { id: 1, engine: 'local', schedule: once, ...item }, ...extra });

test('a point of a day column is the half hour it is in, kept inside the day', async () => {
  const { slotMinutes } = await load();
  assert.equal(slotMinutes(0, 48), 0);
  assert.equal(slotMinutes(47, 48), 30, 'inside the first hour, its second half');
  assert.equal(slotMinutes(24, 48), 30);
  assert.equal(slotMinutes(23, 48), 0);
  assert.equal(slotMinutes(14 * 48 + 5, 48), 14 * 60);
  assert.equal(slotMinutes(14 * 48 + 30, 48), 14 * 60 + 30);
  assert.equal(slotMinutes(14 * 40 + 20, 40), 14 * 60 + 30, 'the week view on a phone draws 40px hours');
  assert.equal(slotMinutes(-30, 48), 0);
  assert.equal(slotMinutes(24 * 48 + 90, 48), 23 * 60 + 30, 'the last slot');
});

test('a slot opens New event with the date, the start and 1 hour', async () => {
  const { slotDefaults, ghostOf } = await load();
  assert.deepEqual(slotDefaults('2026-12-02', 14 * 60), { onceDate: '2026-12-02', onceTime: '14:00', duration: '60' });
  assert.deepEqual(slotDefaults('2026-12-02', 9 * 60 + 30), { onceDate: '2026-12-02', onceTime: '09:30', duration: '60' });
  assert.deepEqual(slotDefaults('2026-12-02', 23 * 60 + 30), { onceDate: '2026-12-02', onceTime: '23:30', duration: '30' }, 'not past midnight');
  assert.equal(slotDefaults('2026-12-02', null), null, 'the all-day row has no slot');
  assert.deepEqual(ghostOf('2026-12-02', 14 * 60), { date: '2026-12-02', minutes: 840, length: 60 });
  assert.equal(ghostOf('2026-12-02', null), null);
});

test('only a one-off event with a time can be dragged', async () => {
  const { canDragEvent } = await load();
  const sources = [{ key: 'remote:7', capabilities: ['attention:schedule'] }, { key: 'remote:8', capabilities: ['attention:remote'] }, { key: 'remote:9' }];
  assert.equal(canDragEvent(eventOf(), sources), true);
  assert.equal(canDragEvent(eventOf({ kind: 'repeat' }), sources), false, 'a rule would change');
  assert.equal(canDragEvent(eventOf({ kind: 'birthday' }), sources), false);
  assert.equal(canDragEvent(eventOf({ kind: 'anniversary' }), sources), false);
  assert.equal(canDragEvent(eventOf({ kind: 'todo', time: null, allDay: true }), sources), false);
  assert.equal(canDragEvent(eventOf({ allDay: true, time: null }), sources), false);
  assert.equal(canDragEvent(eventOf({}, { copy: true }), sources), false, 'the read copy of an offline engine');
  assert.equal(canDragEvent(eventOf({}, { engine: 'remote:7' }), sources), true);
  assert.equal(canDragEvent(eventOf({}, { engine: 'remote:8' }), sources), false, 'no attention:schedule');
  assert.equal(canDragEvent(eventOf({}, { engine: 'remote:9' }), sources), false, 'capabilities not known yet');
  assert.equal(canDragEvent(null, sources), false);
});

test('a drop lands on the 15-minute step under the top of the block, inside the day', async () => {
  const { dropTarget, isSameMoment } = await load();
  assert.deepEqual(dropTarget({ date: '2026-12-03', offsetPx: 10 * 48, hourPx: 48, length: 60 }), { date: '2026-12-03', minutes: 600 });
  assert.deepEqual(dropTarget({ date: '2026-12-03', offsetPx: 10 * 48 + 5, hourPx: 48, length: 60 }), { date: '2026-12-03', minutes: 600 });
  assert.deepEqual(dropTarget({ date: '2026-12-03', offsetPx: 10 * 48 + 7, hourPx: 48, length: 60 }), { date: '2026-12-03', minutes: 615 });
  assert.equal(dropTarget({ date: 'd', offsetPx: -50, hourPx: 48 }).minutes, 0);
  assert.equal(dropTarget({ date: 'd', offsetPx: 30 * 48, hourPx: 48, length: 90 }).minutes, 22 * 60 + 30, 'a 90 minute event ends by midnight');
  assert.equal(dropTarget({ date: 'd', offsetPx: 30 * 48, hourPx: 48, length: 60 }).minutes, 23 * 60);
  assert.equal(isSameMoment({ date: 'a', minutes: 1 }, { date: 'a', minutes: 1 }), true);
  assert.equal(isSameMoment({ date: 'a', minutes: 1 }, { date: 'b', minutes: 1 }), false);
});

test('a moved schedule keeps the zone and the length and has the new start', async () => {
  const { movedSchedule, atOf, wallDate } = await load();
  assert.equal(atOf('2026-12-03', 10 * 60), '2026-12-03T10:00');
  assert.deepEqual(movedSchedule(once, '2026-12-03T10:00'), { kind: 'once', at: '2026-12-03T10:00', tz: 'Asia/Taipei', duration: 90 });
  assert.deepEqual(movedSchedule({ kind: 'once', at: '2026-12-02T14:00' }, '2026-12-02T15:15'), { kind: 'once', at: '2026-12-02T15:15' });
  const date = wallDate('2026-12-03T10:15');
  assert.deepEqual([date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()], [2026, 11, 3, 10, 15]);
  assert.equal(wallDate('nope'), null);
});

test('a To do is a title and a due date, with no schedule', async () => {
  const { todoBody } = await load();
  assert.deepEqual(todoBody('  Pay the rent ', '2026-12-02'), { body: { title: 'Pay the rent', due_date: '2026-12-02' } });
  assert.deepEqual(todoBody('', '2026-12-02'), { error: 'Write a title' });
  assert.deepEqual(todoBody('x', ''), { error: 'Choose a date' });
  assert.deepEqual(todoBody('x', '12/02/2026'), { error: 'Choose a date' });
});
