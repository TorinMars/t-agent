// The list logic of the in-app notices (scripts/h5-shell/notices-model.mjs): records, adding, the cap and the stack, the error rules, the timers with
// a fake clock, and the time text. Clocks are fixed in one zone.
process.env.TZ = 'Asia/Taipei';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const model = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'notices-model.mjs')).href);
const run = () => {};
const event = (id, title, extra = {}) => ({ id, shape: 'event', type: 'info', message: extra.message || '', title, kind: 'attention', actions: extra.actions || [], ms: extra.ms || 0 });
const feedback = (id, message, type = 'info', extra = {}) => ({ id, shape: 'feedback', type, message, actions: extra.actions || [], ms: extra.ms || 0 });

test('an action keeps its tone and its raw label; an unknown tone is dropped', async () => {
  const { makeNotice } = await model();
  const made = makeNotice(1, 'Settings changed', 'info', {
    actions: [
      { label: 'Deny', run, tone: 'danger' },
      { label: 'Allow once', run, tone: 'primary' },
      { label: 'Always allow on acme.example', run, raw: true },
      { label: 'Other', run, tone: 'success', raw: 'yes' },
    ],
  });
  assert.deepEqual(made.actions.map(action => [action.label, action.tone || null, action.raw === true]), [
    ['Deny', 'danger', false],
    ['Allow once', 'primary', false],
    ['Always allow on acme.example', null, true],
    ['Other', null, false],
  ]);
});

test('a call is feedback by default and an event with options.event', async () => {
  const { makeNotice } = await model();
  const plain = makeNotice(1, ' Saved ', 'success', {}, 1000);
  assert.equal(plain.shape, 'feedback');
  assert.equal(plain.message, 'Saved');
  assert.equal(plain.type, 'success');
  const made = makeNotice(2, 'Claude needs you', 'info', { event: { title: 'Needs you · ONCALL', kind: 'session', open: run }, actions: [{ label: 'Open', run }, { label: '', run }, { label: 'x' }] }, 5000);
  assert.equal(made.shape, 'event');
  assert.equal(made.title, 'Needs you · ONCALL');
  assert.equal(made.kind, 'session');
  assert.equal(made.time, 5000);
  assert.equal(made.open, run);
  assert.deepEqual(made.actions.map(action => action.label), ['Open']);
  assert.equal(makeNotice(3, '   ', 'info'), null);
  assert.equal(makeNotice(4, 'x', 'nonsense').type, 'info');
  assert.equal(makeNotice(5, '', 'info', { event: { title: 'Only a title' } }).shape, 'event');
});

test('durations: events by layout, feedback by type, errors stay, ms wins', async () => {
  const { durationFor } = await model();
  const act = [{ label: 'Open', run }];
  assert.equal(durationFor(event(1, 'a'), 'touch'), 5000);
  assert.equal(durationFor(event(1, 'a', { actions: act }), 'touch'), 8000);
  assert.equal(durationFor(event(1, 'a'), 'pointer'), 6000);
  assert.equal(durationFor(event(1, 'a', { actions: act }), 'pointer'), 10000);
  assert.equal(durationFor(feedback(1, 'Copied', 'success'), 'touch'), 3000);
  assert.equal(durationFor(feedback(1, 'Gone', 'info', { actions: act }), 'pointer'), 8000);
  assert.equal(durationFor(feedback(1, 'Boom', 'error'), 'touch'), null);
  assert.equal(durationFor(feedback(1, 'Slow', 'info', { ms: 25000 }), 'touch'), 25000);
  assert.equal(durationFor(feedback(1, 'Boom', 'error', { ms: 4000 }), 'touch'), 4000);
});

test('a newer feedback replaces an older one, an error only a newer error', async () => {
  const { addNotice } = await model();
  let list = addNotice([], feedback(1, 'Saved', 'success'));
  list = addNotice(list, feedback(2, 'Copied', 'success'));
  assert.deepEqual(list.map(entry => entry.id), [2]);
  list = addNotice(list, feedback(3, 'Could not save', 'error'));
  assert.deepEqual(list.map(entry => entry.id), [2, 3]);
  list = addNotice(list, feedback(4, 'Moved', 'success'));
  assert.deepEqual(list.map(entry => entry.id), [3, 4], 'the error stays, the other feedback is replaced');
  list = addNotice(list, feedback(5, 'Could not copy', 'error'));
  assert.deepEqual(list.map(entry => entry.id), [4, 5], 'a newer error replaces the older');
});

test('events stay beside feedback; the same event again replaces the earlier; the list is capped', async () => {
  const { addNotice, MAX_EVENTS } = await model();
  let list = addNotice([], event(1, 'Due now', { message: 'Call' }));
  list = addNotice(list, feedback(2, 'Saved', 'success'));
  list = addNotice(list, event(3, 'Due now', { message: 'Call' }));
  assert.deepEqual(list.map(entry => entry.id), [2, 3]);
  let many = [];
  for (let id = 1; id <= MAX_EVENTS + 5; id += 1) many = addNotice(many, event(id, `Event ${id}`));
  assert.equal(many.length, MAX_EVENTS);
  assert.equal(many[0].id, 6, 'the oldest went first');
});

test('layout: newest on top, up to two behind, the count of the rest, three cards on a computer', async () => {
  const { layout } = await model();
  const list = [1, 2, 3, 4, 5].map(id => event(id, `E${id}`));
  list.push(feedback(6, 'Boom', 'error'), feedback(7, 'Saved', 'success'));
  const shape = layout(list);
  assert.equal(shape.top.id, 5);
  assert.deepEqual(shape.behind.map(entry => entry.id), [4, 3]);
  assert.equal(shape.more, 4);
  assert.deepEqual(shape.cards.map(entry => entry.id), [5, 4, 3]);
  assert.equal(shape.folded, 2);
  assert.deepEqual(shape.capsules.map(entry => entry.id), [7, 6], 'an error lies last, under the others');
  assert.equal(layout([]).top, null);
});

test('removing, clearing the events and the newest', async () => {
  const { removeNotice, clearEvents, newest } = await model();
  const list = [event(1, 'a'), feedback(2, 'b'), event(3, 'c')];
  assert.deepEqual(removeNotice(list, 2).map(entry => entry.id), [1, 3]);
  assert.equal(removeNotice(list, 9), list);
  assert.deepEqual(clearEvents(list).map(entry => entry.id), [2]);
  assert.equal(newest(list).id, 3);
  assert.equal(newest([]), null);
});

test('splitError cuts the title from the rest', async () => {
  const { splitError } = await model();
  assert.deepEqual(splitError('Could not save the task: K01 did not answer in time.'), { title: 'Could not save the task', detail: 'K01 did not answer in time.' });
  assert.deepEqual(splitError('Could not link the device\nEnter the address.'), { title: 'Could not link the device', detail: 'Enter the address.' });
  assert.deepEqual(splitError('Oops'), { title: 'Oops', detail: '' });
});

test('time text with fixed clocks', async () => {
  const { timeText } = await model();
  const now = new Date('2026-12-01T10:00:00+08:00').getTime();
  assert.equal(timeText(now - 20000, now), 'now');
  assert.equal(timeText(now - 60000, now), '1 min ago');
  assert.equal(timeText(now - 59 * 60000, now), '59 min ago');
  assert.equal(timeText(new Date('2026-12-01T08:40:00+08:00').getTime(), now), '08:40');
  assert.equal(timeText(new Date('2026-11-30T14:40:00+08:00').getTime(), now), '11-30 14:40');
  assert.equal(timeText(now - 120000, now, { ago: minutes => `${minutes} \u5206` }), '2 \u5206');
  assert.equal(timeText('x', now), '');
});

function fakeClock() {
  let time = 0;
  const timers = new Map();
  let next = 1;
  return {
    now: () => time,
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { at: time + ms, fn }); return id; },
    clearTimer: id => timers.delete(id),
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        time = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
      }
      time = end;
    },
  };
}

test('timers expire on their own, forget what left, and a notice without a time stays', async () => {
  const { createTimers } = await model();
  const clock = fakeClock();
  const gone = [];
  const timers = createTimers({ ...clock, onExpire: id => gone.push(id), msOf: entry => entry.ms || null });
  const list = [{ id: 1, ms: 3000 }, { id: 2, ms: 8000 }, { id: 3, ms: 0 }];
  timers.sync(list);
  clock.advance(2999);
  assert.deepEqual(gone, []);
  clock.advance(1);
  assert.deepEqual(gone, [1]);
  clock.advance(100000);
  assert.deepEqual(gone, [1, 2], 'an error-like notice (no time) never expires');
  timers.sync([{ id: 3, ms: 0 }]);
  assert.equal(timers.left(3), null);
  timers.sync([]);
  assert.equal(timers.left(3), null);
});

test('the time that was left runs on after a pause; a hold on one notice leaves the others', async () => {
  const { createTimers } = await model();
  const clock = fakeClock();
  const gone = [];
  const timers = createTimers({ ...clock, onExpire: id => gone.push(id), msOf: entry => entry.ms });
  timers.sync([{ id: 1, ms: 6000 }, { id: 2, ms: 6000 }]);
  clock.advance(4000);
  timers.holdAll('pointer');
  assert.equal(timers.left(1), 2000);
  clock.advance(60000);
  assert.deepEqual(gone, []);
  timers.releaseAll('pointer');
  clock.advance(1999);
  assert.deepEqual(gone, []);
  clock.advance(1);
  assert.deepEqual(gone.sort(), [1, 2]);
  timers.sync([{ id: 5, ms: 5000 }, { id: 6, ms: 5000 }]);
  timers.hold(5, 'expanded');
  clock.advance(5000);
  assert.deepEqual(gone.slice(2), [6], 'the expanded one stays');
  timers.release(5, 'expanded');
  assert.equal(timers.left(5), 5000);
  clock.advance(5000);
  assert.deepEqual(gone.slice(2), [6, 5]);
});

test('two holds need two releases; a notice that expires inside a stack leaves the others', async () => {
  const { createTimers, addNotice, removeNotice, layout } = await model();
  const clock = fakeClock();
  let list = [];
  const timers = createTimers({ ...clock, onExpire: id => { list = removeNotice(list, id); }, msOf: entry => entry.ms });
  for (const [id, ms] of [[1, 5000], [2, 9000], [3, 12000]]) list = addNotice(list, { ...event(id, `E${id}`), ms });
  timers.sync(list);
  assert.equal(layout(list).more, 2);
  timers.hold(2, 'a');
  timers.hold(2, 'b');
  clock.advance(5000);
  assert.deepEqual(list.map(entry => entry.id), [2, 3], 'the oldest, behind the others, left the stack');
  assert.equal(layout(list).top.id, 3);
  timers.release(2, 'a');
  clock.advance(20000);
  assert.deepEqual(list.map(entry => entry.id), [2], 'still held by b');
  timers.release(2, 'b');
  clock.advance(9000);
  assert.deepEqual(list, []);
});

test('a notice of a column pane is read for the top page: text, labels, no functions', async () => {
  const columns = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'columns.mjs')).href);
  const read = notice => columns.readPaneMessage({ type: 't-agent-pane', paneId: 'a1', event: 'notice', notice });
  const ok = read({ id: 4, message: 'Undo me', type: 'success', ms: 8000, labels: ['Undo', '', 7], run: () => {}, event: { title: 'T', kind: 'link' } });
  assert.deepEqual(ok.notice, { id: 4, message: 'Undo me', type: 'success', ms: 8000, lead: '', detail: '', close: false, key: '', labels: ['Undo'], event: { title: 'T', kind: 'link' } });
  assert.equal(read({ message: 'no id' }), null);
  assert.equal(read({ id: 1, message: 5 }), null);
  assert.equal(read({ id: 1, message: 'x', type: 'weird' }).notice.type, 'info');
  assert.equal(columns.readPaneMessage({ type: 't-agent-pane', paneId: 'a1', event: 'notice-gone', noticeId: 3 }).noticeId, 3);
  assert.equal(columns.readPaneMessage({ type: 't-agent-pane', paneId: 'a1', event: 'notice-gone', noticeId: 'x' }), null);
});

test('a notice may carry a key; the same key again replaces the live notice, whatever its type or shape', async () => {
  const { makeNotice, addNotice } = await model();
  assert.equal(makeNotice(1, 'x', 'error').key, '');
  assert.equal(makeNotice(1, 'x', 'error', { key: 'terminal-offline:a|1|2' }).key, 'terminal-offline:a|1|2');
  let list = addNotice([], makeNotice(1, 'Not sent', 'error', { key: 'k' }));
  list = addNotice(list, makeNotice(2, 'Saved', 'success')); // feedback, no key: the error stays beside it
  list = addNotice(list, makeNotice(3, 'Not sent', 'error', { key: 'k' }));
  assert.deepEqual(list.map(entry => entry.id), [2, 3], 'one copy of the condition');
  list = addNotice(list, makeNotice(4, 'Another', 'error', { key: 'other' })); // another key: the error rule (one error at a time) still applies
  assert.deepEqual(list.map(entry => entry.id), [2, 4]);
  const keyed = addNotice([], makeNotice(5, 'Warn', 'warning', { key: 'e', event: { title: 'Device offline' } }));
  assert.deepEqual(addNotice(keyed, makeNotice(6, 'Warn again', 'warning', { key: 'e', event: { title: 'Device offline' } })).map(entry => entry.id), [6]);
});

test('removeKeys takes back the notices of a key, a prefix function, and never one without a key', async () => {
  const { makeNotice, addNotice, removeKeys, keyMatcher } = await model();
  let list = [];
  list = addNotice(list, makeNotice(1, 'a', 'error', { key: 'terminal-offline:i|1|1' }));
  list = addNotice(list, makeNotice(2, 'b', 'info', { event: { title: 'T' }, key: 'terminal-offline:i|2|1' }));
  list = addNotice(list, makeNotice(3, 'c', 'info', { event: { title: 'U' } }));
  assert.equal(removeKeys(list, 'nothing'), list, 'the same list when nothing matched');
  assert.equal(removeKeys(list, ''), list);
  assert.equal(removeKeys(list, undefined), list);
  assert.deepEqual(removeKeys(list, 'terminal-offline:i|1|1').map(entry => entry.id), [2, 3]);
  assert.deepEqual(removeKeys(list, key => key.startsWith('terminal-offline:')).map(entry => entry.id), [3]);
  assert.deepEqual(removeKeys(list, () => true).map(entry => entry.id), [3], 'a notice without a key is never matched');
  assert.equal(keyMatcher('a')('a'), true);
  assert.equal(keyMatcher('a')(''), false);
});

test('the key goes through the pane forwarding message and is cut to a safe length', async () => {
  const { readNotice } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'columns.mjs')).href);
  assert.equal(readNotice({ id: 1, message: 'x', type: 'error', key: 'terminal-offline:i|1|1' }).key, 'terminal-offline:i|1|1');
  assert.equal(readNotice({ id: 1, message: 'x', key: 5 }).key, '');
  assert.equal(readNotice({ id: 1, message: 'x' }).key, '');
  assert.equal(readNotice({ id: 1, message: 'x', key: 'k'.repeat(500) }).key.length, 200);
  const { makeNotice, KEY_MAX } = await model();
  assert.equal(makeNotice(1, 'x', 'error', { key: 'k'.repeat(500) }).key.length, KEY_MAX);
});
