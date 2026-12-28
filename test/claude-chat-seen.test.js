// `seen_at` of the chat snapshot (lib/chat-seen.js): until when a page showed a session, fed by the pages' presence reports.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatSeen } = require('../lib/chat-seen');

function setup(kept = new Map()) {
  const clock = { at: 1_000_000 };
  const make = () => createChatSeen({ now: () => clock.at, read: (task, id) => (kept.has(`${task}:${id}`) ? JSON.parse(kept.get(`${task}:${id}`)) : null), write: (task, id, record) => kept.set(`${task}:${id}`, JSON.stringify(record)) });
  let seen = make();
  return {
    clock, kept, restart: () => { seen = make(); },
    wait: seconds => { clock.at += seconds * 1000; },
    show: (client = 'phone') => seen.report(1, 'a', client, true),
    hide: (client = 'phone') => seen.report(1, 'a', client, false),
    at: () => seen.seenAt(1, 'a'),
    // `seconds` on screen, the presence repeated every 15 s.
    watch(seconds, client = 'phone') {
      for (let left = seconds; left > 0; left -= 15) { this.show(client); clock.at += Math.min(15, left) * 1000; }
      this.show(client);
    },
  };
}

test('never shown is null; shown now or a moment ago is null; after that, the end of the visit', () => {
  const t = setup();
  assert.equal(t.at(), null);
  t.hide();
  assert.equal(t.at(), null);
  t.watch(60);
  assert.equal(t.at(), null);
  t.hide();
  const end = t.clock.at;
  t.wait(5);
  assert.equal(t.at(), null);
  t.wait(5);
  assert.equal(t.at(), end);
});

test('opening a session does not move seen_at for the first 30 s of the visit', () => {
  const t = setup();
  t.watch(60);
  t.hide();
  const end = t.clock.at;
  t.wait(3600);
  assert.equal(t.at(), end, 'read before the presence');
  t.show();
  assert.equal(t.at(), end, 'read with the presence');
  t.wait(15);
  t.show();
  t.wait(14);
  assert.equal(t.at(), end);
  t.wait(1);
  assert.equal(t.at(), null, 'now it is simply shown');
  const first = setup();
  first.show();
  assert.equal(first.at(), null, 'never shown before');
});

test('a visit that begins within 10 s of the last one continues it', () => {
  const t = setup();
  t.watch(60);
  t.hide();
  const before = t.clock.at;
  t.wait(3600);
  t.watch(5);
  t.hide();
  t.wait(9);
  t.show();
  assert.equal(t.at(), before, 'still the start of that visit');
  t.hide();
  const end = t.clock.at;
  t.wait(10);
  t.show();
  assert.equal(t.at(), end, 'a new visit');
});

test('a presence that lapses ends at its last report, and another page keeps a visit going', () => {
  const t = setup();
  t.watch(60);
  const last = t.clock.at;
  t.wait(45);
  assert.equal(t.at(), null, 'still held');
  t.wait(6);
  assert.equal(t.at(), last);
  t.hide();
  assert.equal(t.at(), last, 'a late "hidden" changes nothing');

  t.show('phone');
  t.show('desk');
  t.wait(40);
  t.hide('phone');
  t.show('desk');
  assert.equal(t.at(), null);
  t.wait(5);
  t.hide('desk');
  const end = t.clock.at;
  t.wait(20);
  assert.equal(t.at(), end);
});

test('it is kept over a restart of the server', () => {
  const t = setup();
  t.watch(60);
  t.restart();
  assert.equal(t.at(), null);
  t.watch(30);
  const end = t.clock.at;
  t.wait(120);
  t.restart();
  assert.equal(t.at(), end);
  t.show();
  assert.equal(t.at(), end);
});
