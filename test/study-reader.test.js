// The voice of the study bubble (scripts/h5-shell/study-reader.mjs; "The speaker and the reading aloud" in docs/design/study-spelling.md): a word is read 3 times with a
// pause of about a second through the Learn page's player, with this device's voice, or else the server's Bailian voice for this device (the Android app's WebView has no
// speechSynthesis), or else not at all, and then it says why. Fake parts: no browser, no network, no real timers.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = name => import(`../scripts/h5-shell/${name}`);

// A fake clock: `setTimer` records, `run(ms)` fires the timers that wait exactly `ms`.
function clock() {
  const timers = new Map();
  let id = 0;
  return {
    setTimer: (fn, ms) => { id += 1; timers.set(id, { fn, ms }); return id; },
    clearTimer: key => { timers.delete(key); },
    run(ms) { for (const [key, item] of [...timers]) if (item.ms === ms) { timers.delete(key); item.fn(); } },
    pending: ms => [...timers.values()].filter(item => item.ms === ms).length,
  };
}
// This device's voice: every reading starts at once; `end()` ends the current one.
function fakeSystem({ refuse = false } = {}) {
  const system = {
    said: [], cancels: 0, current: null,
    speakOnce(text, options) { system.said.push(text); system.current = options; if (refuse) options.onError('not-allowed'); else options.onStart(); return true; },
    cancel() { system.cancels += 1; }, speaking: () => false,
    end() { const options = system.current; system.current = null; options.onEnd(); },
  };
  return system;
}
// The server voice: records the choice of each reading.
function fakeServer() {
  const server = {
    said: [], stops: 0, current: null,
    speakOnce(text, options) { server.said.push({ text, choice: options.choice }); server.current = options; options.onStart(); return true; },
    stop() { server.stops += 1; }, speaking: () => false, preload() {},
    end() { const options = server.current; server.current = null; options.onEnd(); },
  };
  return server;
}
// What the page knows of the server's voice: nothing until it is asked (once); `answer` is what the server says.
function fakeStatus(answer) {
  let known = { ready: null, reason: null, hasKey: false, workspace: '' };
  const status = { asked: 0, known: () => known, async ask() { status.asked += 1; known = answer; return known; } };
  return status;
}
const READY = { ready: true, reason: null, hasKey: true, workspace: '' };
const NO_KEY = { ready: false, reason: 'no_key', hasKey: false, workspace: '' };

async function make({ device = true, server = fakeServer(), answer = READY, refuse = false } = {}) {
  const { createStudyReader } = await load('study-reader.mjs');
  const time = clock();
  const system = fakeSystem({ refuse });
  const status = fakeStatus(answer);
  const reader = createStudyReader({ device: () => device, system, server, status, setTimer: time.setTimer, clearTimer: time.clearTimer });
  const states = [];
  reader.subscribe(next => states.push(`${next.playing ? 'playing' : next.blocked ? 'blocked' : 'idle'} ${next.index}/${next.total}`));
  return { reader, system, server, status, time, states };
}

test('a word is read 3 times with a pause of about a second between the readings, then it is idle', async () => {
  const { reader, system, time, states } = await make();
  assert.equal(reader.peek(null).can, true);
  reader.play('cache', { auto: true });
  assert.deepEqual(system.said, ['cache'], 'the first reading starts at once');
  system.end();
  assert.equal(time.pending(1000), 1, 'then the pause of one second');
  assert.deepEqual(system.said, ['cache']);
  time.run(1000);
  system.end();
  time.run(1000);
  system.end();
  assert.deepEqual(system.said, ['cache', 'cache', 'cache'], '3 readings');
  assert.equal(time.pending(1000), 0, 'no fourth');
  assert.deepEqual(states, ['playing 1/3', 'playing 2/3', 'playing 3/3', 'idle 0/0']);
  assert.equal(reader.state().playing, false);
});

test('stop ends the reading and the readings still to come; a new play starts over', async () => {
  const { reader, system, time } = await make();
  reader.play('cache', { auto: true });
  system.end();
  reader.stop();
  time.run(1000);
  assert.deepEqual(system.said, ['cache'], 'the reading after the pause never starts');
  assert.equal(reader.state().playing, false);
  reader.play('token');
  reader.play('retry');
  assert.deepEqual(system.said, ['cache', 'token', 'retry'], 'the next word replaces the old one at once');
  system.end();
  time.run(1000);
  assert.deepEqual(system.said.slice(-2), ['retry', 'retry'], 'only the newest word goes on');
});

test('a browser that refuses the automatic reading shows "blocked" (Tap to play); a tap plays', async () => {
  const { reader, system } = await make({ refuse: true });
  reader.play('cache', { auto: true });
  assert.deepEqual([reader.state().blocked, reader.state().playing, reader.state().text], [true, false, 'cache']);
  system.speakOnce = (text, options) => { system.said.push(text); options.onStart(); return true; };
  reader.play('cache');
  assert.deepEqual([reader.state().blocked, reader.state().playing], [false, true], 'a play from a tap is never refused');
});

test('this device cannot read: the server voice reads for this device, the settings are not changed, and the server is asked once', async () => {
  const server = fakeServer();
  const { reader, system, status } = await make({ device: false, server });
  const settings = { voice_engine: 'system', voice_id_bailian: 'Ava_v3.1', voice_region: 'singapore' };
  const copy = JSON.parse(JSON.stringify(settings));
  const first = reader.peek(settings);
  assert.deepEqual([first.can, first.pending, first.ask], [null, true, true], 'the answer of the server is awaited');
  const asked = await reader.ask(settings);
  const again = await reader.ask(settings);
  assert.deepEqual([asked.can, again.can, status.asked], [true, true, 1], 'one request');
  reader.play('cache', { auto: true });
  assert.equal(system.said.length, 0, 'this device is not used');
  assert.deepEqual(server.said, [{ text: 'cache', choice: { engine: 'bailian', bailianVoice: 'Ava_v3.1', region: 'singapore', slow: false } }], 'the person\'s saved voice and region');
  assert.deepEqual(settings, copy, 'the shared setting is untouched');
  // With no saved voice the default one.
  server.end();
  reader.stop();
  reader.peek(null);
  reader.play('token');
  assert.equal(server.said.at(-1).choice.bailianVoice, 'Cindy_v3.1');
});

test('nothing can read: no play, a reason in plain words, and a device with a voice never asks the server', async () => {
  const { reader, system, status } = await make({ device: false, answer: NO_KEY });
  const answer = await reader.ask(null);
  assert.deepEqual([answer.can, status.asked], [false, 1]);
  assert.match(answer.text, /^This device cannot read aloud, and the Bailian key is missing or wrong/);
  assert.equal(system.said.length, 0);
  // An engine that is too old for the voice: another reason.
  const old = await make({ device: false, answer: { ready: false, reason: 'unsupported', hasKey: false, workspace: '' } });
  assert.match((await old.reader.ask(null)).text, /this engine has no Bailian voice/);
  // This device can read: the server is never asked.
  const sound = await make({ device: true });
  const peeked = sound.reader.peek({ voice_engine: 'system' });
  assert.deepEqual([peeked.can, peeked.ask, (await sound.reader.ask(null)).can, sound.status.asked], [true, false, true, 0]);
  // No audio element on this page: the server voice is not possible.
  const { createStudyReader } = await load('study-reader.mjs');
  const bare = createStudyReader({ device: () => false, system: fakeSystem(), server: null, status: fakeStatus(READY) });
  assert.equal(bare.peek(null).can, false);
});

// The Android app's own text-to-speech: its status is asked at the first word and awaited once before the voice is decided (learn-speech.mjs createNativeVoice).
test('the phone\'s own voice: the first word waits for its status instead of finding "cannot read"; then the word is read with it', async () => {
  const { createStudyReader } = await load('study-reader.mjs');
  let known = false;
  let reason = null;
  let waits = 0;
  const system = fakeSystem();
  const status = fakeStatus(READY);
  const reader = createStudyReader({
    device: () => known && !reason, system, server: null, status, pending: () => !known, deviceReason: () => reason,
    whenKnown: async () => { waits += 1; known = true; }, setTimer: clock().setTimer, clearTimer: clock().clearTimer,
  });
  assert.deepEqual(reader.peek(null), { can: null, pending: true, ask: true, reason: null, text: '' });
  const answer = await reader.ask(null);
  assert.equal(answer.can, true);
  assert.equal(waits, 1);
  assert.equal(status.asked, 0, 'the server is not asked when the phone reads');
  reader.play('apple');
  assert.deepEqual(system.said, ['apple']);
});

test('the phone\'s own voice: without an English voice the server voice reads when it is ready, else the reason of the phone is said', async () => {
  const { createStudyReader } = await load('study-reader.mjs');
  const make = async answer => {
    const status = fakeStatus(answer);
    let known = false;
    const reader = createStudyReader({
      device: () => false, system: fakeSystem(), server: fakeServer(), status, pending: () => !known, deviceReason: () => 'no-english',
      whenKnown: async () => { known = true; }, setTimer: clock().setTimer, clearTimer: clock().clearTimer,
    });
    return { reader, status };
  };
  const ready = await make(READY);
  const viaServer = await ready.reader.ask(null);
  assert.equal(viaServer.can, true);
  assert.equal(ready.status.asked, 1, 'the server is asked once the phone has said it cannot read');
  const none = await make(NO_KEY);
  const told = await none.reader.ask(null);
  assert.equal(told.can, false);
  assert.equal(told.text, 'This phone has no English voice. Install one in Android settings, Text-to-speech.');
});
