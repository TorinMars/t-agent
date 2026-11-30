// The pure parts of "Later and Undo" (scripts/h5-shell/attention-model.mjs: the Later and When choices, the words of a time; attention-undo.mjs: the
// notice and the one request that takes a done, a skipped time or a reject back). Clocks are fixed in the machine's own zone, and a second file section
// runs in a zone with daylight saving time.
process.env.TZ = process.env.TZ || 'Asia/Taipei';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const base = path.join(__dirname, '..', 'scripts', 'h5-shell');
const model = () => import(pathToFileURL(path.join(base, 'attention-model.mjs')).href);
const undo = () => import(pathToFileURL(path.join(base, 'attention-undo.mjs')).href);
const at = (h, m = 0, d = 1) => new Date(2026, 11, d, h, m, 30, 500); // 2026-12-<d> h:m:30.5 in this machine's zone

test('Later choices: in one hour to the minute, this evening at 18:00 while it lies ahead, tomorrow at 09:00', async () => {
  const { laterChoices } = await model();
  const show = now => laterChoices(now).map(choice => [choice.id, choice.label, choice.time]);
  assert.deepEqual(show(at(14, 40)), [['hour', 'In 1 hour', '15:40'], ['evening', 'This evening', '18:00'], ['tomorrow', 'Tomorrow', '09:00']]);
  assert.deepEqual(show(at(17, 59)).map(row => row[0]), ['hour', 'evening', 'tomorrow']);
  assert.deepEqual(show(new Date(2026, 11, 1, 18, 0, 0, 0)).map(row => row[0]), ['hour', 'tomorrow'], 'at 18:00 sharp it is not ahead any more');
  assert.deepEqual(show(at(18, 5)), [['hour', 'In 1 hour', '19:05'], ['tomorrow', 'Tomorrow', '09:00']]);
  assert.deepEqual(show(at(23, 30)), [['hour', 'In 1 hour', '00:30'], ['tomorrow', 'Tomorrow', '09:00']]);
  const choices = laterChoices(at(14, 40));
  assert.equal(choices[0].at.getSeconds(), 0);
  assert.equal(choices[2].at.getDate(), 2);
  assert.ok(choices.every(choice => choice.at.getTime() > at(14, 40).getTime()), 'every time lies ahead');
  assert.equal(laterChoices(new Date(2026, 11, 31, 20, 0)).at(-1).at.getFullYear(), 2027, 'tomorrow crosses the year');
});

test('When choices of quick add: Today 18:00 is left out once it is past; Tomorrow 09:00 stays', async () => {
  const { whenChoices, localStamp } = await model();
  assert.deepEqual(whenChoices(at(10)).map(choice => choice.label), ['Today 18:00', 'Tomorrow 09:00']);
  assert.deepEqual(whenChoices(at(18, 1)).map(choice => choice.label), ['Tomorrow 09:00']);
  assert.deepEqual(whenChoices(at(10)).map(choice => localStamp(choice.at)), ['2026-12-01T18:00', '2026-12-02T09:00']);
  assert.equal(localStamp(new Date(2026, 0, 5, 7, 5)), '2026-01-05T07:05', 'the stamp of a once schedule is zero padded');
});

test('Later and When choices keep the wall clock across a daylight saving change', async () => {
  const child = require('node:child_process').spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { laterChoices, whenChoices } from ${JSON.stringify(pathToFileURL(path.join(base, 'attention-model.mjs')).href)};
    const now = new Date(2027, 2, 13, 20, 0); // the evening before the clocks go forward in New York
    const tomorrow = laterChoices(now).at(-1);
    const hours = (tomorrow.at - now) / 3600000;
    console.log(JSON.stringify([tomorrow.time, tomorrow.at.getDate(), hours, whenChoices(now).map(c => c.label)]));
  `], { env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ['09:00', 14, 12, ['Tomorrow 09:00']], '09:00 stays 09:00 although the night is an hour shorter');
});

test('whenText: today and tomorrow in words, a day of this week by its name, a later one by its date; the words are translated by the caller', async () => {
  const { whenText } = await model();
  const now = at(14, 40);
  const stamp = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString();
  assert.equal(whenText(stamp(1, 18), now), 'today 18:00');
  assert.equal(whenText(stamp(2, 9), now), 'tomorrow 09:00');
  assert.equal(whenText(stamp(4, 9), now), 'Fri 09:00');
  assert.equal(whenText(stamp(8, 9), now), '12-08 09:00', 'a week or more ahead has its date');
  assert.equal(whenText(stamp(1, 18), now, word => `<${word}>`), '<today> 18:00');
  assert.equal(whenText(new Date(2026, 11, 3, 10, 0), now), 'Thu 10:00', 'a Date works too');
  assert.equal(whenText('nope', now), '');
  assert.equal(whenText(null, now), '');
});

test('engineHas: this machine always, another engine by its capabilities, null while they are not known', async () => {
  const { engineHas, SNOOZE_CAPABILITY } = await model();
  const sources = [{ key: 'remote:7', capabilities: ['attention:snooze'] }, { key: 'remote:8', capabilities: ['attention:schedule'] }, { key: 'remote:9' }];
  assert.equal(engineHas(sources, 'local', SNOOZE_CAPABILITY), true);
  assert.equal(engineHas(sources, 'remote:7', SNOOZE_CAPABILITY), true);
  assert.equal(engineHas(sources, 'remote:8', SNOOZE_CAPABILITY), false);
  assert.equal(engineHas(sources, 'remote:9', SNOOZE_CAPABILITY), null);
  assert.equal(engineHas(sources, 'remote:1', SNOOZE_CAPABILITY), null);
  assert.equal(engineHas(null, 'local', SNOOZE_CAPABILITY), true);
});

const plain = { id: 5, key: 'local:5', engine: 'local', title: 'Renew the domain', status: 'todo', sort_order: 7, schedule: null };
const daily = { kind: 'repeat', rule: { freq: 'daily', time: '09:00' }, tz: 'Asia/Taipei' };

test('donePlan: a plain task goes back with one PATCH (its status and its place); the notice says Marked done', async () => {
  const { donePlan, doneText } = await undo();
  const plan = donePlan(plain, { ...plain, status: 'done' });
  assert.deepEqual([plan.kind, plan.undo.via, plan.undo.body], ['done', 'patch', { status: 'todo', sort_order: 7 }]);
  assert.equal(doneText(plan), 'Marked done: Renew the domain');
  assert.deepEqual(donePlan({ ...plain, copy: true }, { ...plain, status: 'done' }).undo.body, { status: 'todo' }, 'the copy of an offline engine keeps no order');
  assert.equal(donePlan({ ...plain, status: 'done' }, plain), null, 'a task that was done is no notice');
  assert.equal(donePlan(null, plain), null);
});

test('donePlan: a recurring task that still waits skips its time; the notice names it and the next one; Undo restores the whole state in one request', async () => {
  const { donePlan, doneText } = await undo();
  const before = { ...plain, schedule: daily, schedule_state: 'waiting', next_at: new Date(2026, 11, 4, 9).toISOString(), last_done_at: null, snoozed_until: null, attention_reason: null };
  const after = { ...before, status: 'todo', next_at: new Date(2026, 11, 7, 9).toISOString(), last_done_at: '2026-12-01T06:40:00.000Z' };
  const plan = donePlan(before, after);
  assert.equal(plan.kind, 'skip');
  assert.equal(doneText(plan, at(14, 40)), 'Skipped Fri 09:00 · next Mon 09:00');
  assert.equal(doneText({ ...plan, next: null }, at(14, 40)), 'Skipped Fri 09:00');
  assert.deepEqual(plan.undo.body, {
    from_status: 'todo', from_next_at: after.next_at, from_schedule_state: 'waiting', status: 'todo', next_at: before.next_at, schedule_state: 'waiting', last_done_at: null,
    snoozed_until: null, attention_reason: null, sort_order: 7,
  });
  assert.equal(plan.undo.via, 'restore');
  // Done while it is due is a done, not a skip.
  const due = { ...before, schedule_state: 'due' };
  const done = donePlan(due, { ...after, schedule_state: 'waiting' });
  assert.equal(done.kind, 'done');
  assert.equal(done.undo.body.schedule_state, 'due');
  assert.equal(done.undo.body.from_schedule_state, 'waiting');
});

test('donePlan: an engine that lacks attention:restore (or answers without schedule fields) gives a notice without Undo', async () => {
  const { donePlan } = await undo();
  const before = { ...plain, key: 'remote:3:5', engine: 'remote:3', schedule: daily, schedule_state: 'waiting', next_at: '2026-12-04T01:00:00.000Z' };
  const after = { ...before, status: 'todo', next_at: '2026-12-05T01:00:00.000Z' };
  assert.equal(donePlan(before, after, { sources: [{ key: 'remote:3', capabilities: ['attention:schedule'] }] }).undo, null);
  assert.equal(donePlan(before, after, { sources: [{ key: 'remote:3', capabilities: ['attention:restore'] }] }).undo.via, 'restore');
  assert.equal(donePlan(before, after, { sources: [{ key: 'remote:3' }] }).undo.via, 'restore', 'not known yet: tried');
  assert.equal(donePlan(before, { id: 5, status: 'done' }).undo, null);
});

test('Reject bodies: at once with the note Rejected, a reason as one more note, Undo back to Review', async () => {
  const { rejectBody, reasonBody, rejectUndo } = await undo();
  assert.deepEqual(rejectBody(''), { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Rejected' } });
  assert.deepEqual(rejectBody('too long'), { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Rejected: too long' } });
  assert.deepEqual(reasonBody('too long'), { activity: { kind: 'note', text: 'Rejected: too long' } });
  assert.deepEqual(rejectUndo({ status: 'review', attention_reason: 'Ready for review' }), { status: 'review', attention_reason: 'Ready for review', activity: { kind: 'note', text: 'Reject undone' } });
  assert.equal(rejectUndo({ status: 'review' }).attention_reason, null);
});

test('the Scheduled sections sort a snoozed reminder by its later time, and its row line says later', async () => {
  const { timedSections, scheduleLine, lineText, nextTimeOf } = await model();
  const base = { status: 'todo', schedule: { kind: 'once', at: '2026-12-01T09:00' }, schedule_state: 'waiting', then_action: null, updated_at: '2026-12-01T00:00:00Z' };
  const early = { ...base, id: 1, title: 'a', next_at: new Date(2026, 11, 3, 9).toISOString() };
  const snoozed = { ...base, id: 2, title: 'b', next_at: null, snoozed_until: new Date(2026, 11, 2, 9).toISOString() };
  assert.deepEqual(timedSections([early, snoozed]).find(section => section.key === 'scheduled').items.map(entry => entry.id), [2, 1]);
  assert.equal(nextTimeOf(snoozed), snoozed.snoozed_until);
  assert.equal(lineText(scheduleLine(snoozed, { now: at(14, 40) })), 'Once · later tomorrow 09:00');
});
