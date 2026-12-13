// The voice the Learn page reads with (scripts/h5-shell/learn-speech.mjs; "Speech" in docs/design/learn-english-page.md): always American English,
// a natural voice first, never a novelty or a British voice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-speech-'));

const load = () => import('../scripts/h5-shell/learn-speech.mjs');
const voice = (name, lang, extra = {}) => ({ name, lang, localService: true, default: false, ...extra });

test('a natural American voice wins over the novelty voices macOS lists first', async () => {
  const { pickVoice } = await load();
  const list = [voice('Albert', 'en-US'), voice('Bells', 'en-US'), voice('Daniel', 'en-GB', { default: true }), voice('Samantha', 'en-US'), voice('Zarvox', 'en-US')];
  assert.equal(pickVoice(list).name, 'Samantha');
  assert.equal(pickVoice([voice('Google UK English Female', 'en-GB'), voice('Google US English', 'en-US', { localService: false })]).name, 'Google US English');
  assert.equal(pickVoice([voice('Microsoft Jenny Online (Natural) - English (United States)', 'en-US', { localService: false }), voice('Microsoft David', 'en-US')]).name.startsWith('Microsoft Jenny'), true);
});

test('without a known name: the default en-US voice, then a local one, then any en-US voice; en_US counts too', async () => {
  const { pickVoice } = await load();
  assert.equal(pickVoice([voice('Other', 'en-US'), voice('Main', 'en-US', { default: true })]).name, 'Main');
  assert.equal(pickVoice([voice('Far', 'en-US', { localService: false }), voice('Near', 'en_US')]).name, 'Near');
  assert.equal(pickVoice([voice('Far', 'en-US', { localService: false })]).name, 'Far');
});

test('never a British, Australian or Indian voice, nor a novelty voice: null, and the utterance keeps lang en-US', async () => {
  const { pickVoice } = await load();
  assert.equal(pickVoice([voice('Daniel', 'en-GB'), voice('Karen', 'en-AU'), voice('Rishi', 'en-IN')]), null);
  assert.equal(pickVoice([voice('Zarvox', 'en-US'), voice('Bad News', 'en-US')]), null);
  assert.equal(pickVoice([]), null);
  assert.equal(pickVoice(undefined), null);
});

// ── The phone's own voice: the Android app's bridge `window.tagentSpeech` (createNativeVoice; "The phone's own voice" in docs/design/learn-english-voice.md) ──
// A fake bridge records what the page posts and `say(message)` plays an answer of the app.
function fakeBridge({ failPost = false } = {}) {
  const door = {
    posted: [], onmessage: null,
    postMessage(text) { if (failPost) throw new Error('gone'); door.posted.push(JSON.parse(text)); },
    say(message) { door.onmessage({ data: typeof message === 'string' ? message : JSON.stringify(message) }); },
    last: () => door.posted[door.posted.length - 1],
    of: type => door.posted.filter(item => item.type === type),
  };
  return door;
}
function fakeTimers() {
  const timers = new Map();
  let id = 0;
  return {
    setTimer: (fn, ms) => { id += 1; timers.set(id, { fn, ms }); return id; },
    clearTimer: key => { timers.delete(key); },
    fire(ms) { for (const [key, item] of [...timers]) if (item.ms === ms) { timers.delete(key); item.fn(); } },
    count: () => timers.size,
  };
}
async function nativeVoice(options = {}) {
  const { createNativeVoice } = await load();
  const door = options.door === undefined ? fakeBridge() : options.door;
  const time = fakeTimers();
  const hooks = [];
  const voice = createNativeVoice({ bridge: () => door, enabled: () => options.enabled !== false, setTimer: time.setTimer, clearTimer: time.clearTimer, onVisible: fn => hooks.push(fn) });
  return { voice, door, time, hooks };
}
const AVAILABLE = { type: 'status', available: true, reason: null, voice: 'en-us-x-tpf-local' };

test('native voice: nothing is asked until the first use; the status answer makes the phone able to read', async () => {
  const { voice, door } = await nativeVoice();
  assert.equal(door.posted.length, 0, 'nothing at load');
  assert.equal(voice.canSpeak(), false);
  assert.deepEqual(voice.status(), { native: true, known: false, available: false, reason: null, voice: '', pending: true });
  const known = voice.whenKnown();
  const again = voice.whenKnown();
  assert.deepEqual(door.posted, [{ type: 'status' }], 'asked once, however often it is wanted');
  door.say(AVAILABLE);
  await Promise.all([known, again]);
  assert.equal(voice.canSpeak(), true);
  assert.deepEqual(voice.status(), { native: true, known: true, available: true, reason: null, voice: 'en-us-x-tpf-local', pending: false });
  await voice.whenKnown();
  assert.equal(door.of('status').length, 1, 'known: not asked again');
});

test('native voice: the status question gives up after 2 s and counts as not available; a late answer still counts', async () => {
  const { voice, door, time } = await nativeVoice();
  const known = voice.whenKnown();
  assert.equal(time.count(), 1);
  time.fire(2000);
  await known;
  assert.deepEqual([voice.canSpeak(), voice.status().known, voice.status().reason], [false, true, 'init-failed']);
  door.say(AVAILABLE);
  assert.equal(voice.canSpeak(), true, 'the app was only slow');
});

test('native voice: reasons of a phone that cannot read, and a refresh asks again', async () => {
  const { voice, door } = await nativeVoice();
  const seen = [];
  voice.subscribe(status => seen.push(status.reason));
  const known = voice.whenKnown();
  door.say({ type: 'status', available: false, reason: 'no-english', voice: '' });
  await known;
  assert.deepEqual([voice.canSpeak(), voice.status().reason], [false, 'no-english']);
  door.say({ type: 'status', available: false, reason: 'something-new', voice: '' });
  assert.equal(voice.status().reason, 'init-failed', 'an unknown reason is a failure to start');
  // The person installed a voice: asked again (a refresh), it reads.
  const refreshed = voice.refresh();
  assert.equal(door.of('status').length, 2);
  door.say(AVAILABLE);
  await refreshed;
  assert.equal(voice.canSpeak(), true);
  assert.deepEqual(seen, ['no-english', 'init-failed', null]);
});

test('native voice: coming back to the page asks again after a failure, and only then', async () => {
  const { voice, door, hooks } = await nativeVoice();
  const known = voice.whenKnown();
  door.say({ type: 'status', available: false, reason: 'no-engine', voice: '' });
  await known;
  assert.equal(hooks.length, 1);
  hooks[0]();
  assert.equal(door.of('status').length, 2, 'asked again when the person comes back');
  door.say(AVAILABLE);
  hooks[0]();
  assert.equal(door.of('status').length, 2, 'a phone that can read is not asked again');
});

test('native voice: a reading goes to the app with its id, the rate and the language, and its events reach the callbacks', async () => {
  const { voice, door } = await nativeVoice();
  const known = voice.whenKnown();
  door.say(AVAILABLE);
  await known;
  const calls = [];
  assert.equal(voice.speakOnce('hello', { onStart: () => calls.push('start'), onEnd: () => calls.push('end'), onError: name => calls.push(`error ${name}`) }), true);
  const speak = door.last();
  assert.deepEqual(speak, { type: 'speak', id: speak.id, text: 'hello', lang: 'en-US', rate: 1 });
  assert.equal(voice.speaking(), true, 'speaking from the ask to the end');
  door.say({ type: 'event', id: speak.id, event: 'start', code: '' });
  door.say({ type: 'event', id: speak.id, event: 'end', code: '' });
  door.say({ type: 'event', id: speak.id, event: 'end', code: '' });
  assert.deepEqual(calls, ['start', 'end'], 'the end is told once');
  assert.equal(voice.speaking(), false);
});

test('native voice: Slowly is rate 0.7; a new reading drops the old one without a word; stop sends stop and drops the callbacks', async () => {
  const { voice, door } = await nativeVoice();
  const known = voice.whenKnown();
  door.say(AVAILABLE);
  await known;
  const calls = [];
  const options = name => ({ onStart: () => calls.push(`${name} start`), onEnd: () => calls.push(`${name} end`), onError: error => calls.push(`${name} error ${error}`) });
  voice.speakOnce('one', options('one'));
  const first = door.last();
  voice.speakOnce('two', { slow: true, ...options('two') });
  const second = door.last();
  assert.notEqual(first.id, second.id);
  assert.equal(second.rate, 0.7);
  // The app's events of the replaced reading (an interruption) are old news.
  door.say({ type: 'event', id: first.id, event: 'error', code: 'interrupted' });
  door.say({ type: 'event', id: second.id, event: 'start', code: '' });
  assert.deepEqual(calls, ['two start']);
  voice.stop();
  assert.deepEqual(door.last(), { type: 'stop' });
  assert.equal(voice.speaking(), false);
  door.say({ type: 'event', id: second.id, event: 'error', code: 'interrupted' });
  assert.deepEqual(calls, ['two start'], 'a stopped reading tells nothing more');
  voice.stop();
  assert.equal(door.of('stop').length, 1, 'nothing to stop: nothing sent');
});

test('native voice: an error event reaches onError; an engine that cannot read after all makes the phone unavailable', async () => {
  const { voice, door } = await nativeVoice();
  const known = voice.whenKnown();
  door.say(AVAILABLE);
  await known;
  const calls = [];
  voice.speakOnce('one', { onError: name => calls.push(name) });
  door.say({ type: 'event', id: door.last().id, event: 'error', code: 'error' });
  voice.speakOnce('two', { onError: name => calls.push(name) });
  door.say({ type: 'event', id: door.last().id, event: 'error', code: 'no-english' });
  assert.deepEqual(calls, ['error', 'error']);
  assert.deepEqual([voice.canSpeak(), voice.status().reason], [false, 'no-english']);
});

test('native voice: a reading asked while the phone cannot read is refused and asks the status again; a refusing bridge is a failure', async () => {
  const { voice, door } = await nativeVoice();
  assert.equal(voice.speakOnce('hello'), false, 'not known yet');
  assert.deepEqual(door.posted, [{ type: 'status' }]);
  door.say({ type: 'status', available: false, reason: 'no-english', voice: '' });
  assert.equal(voice.speakOnce('hello'), false);
  assert.equal(door.of('status').length, 2, 'the tap asks again');
  assert.equal(door.of('speak').length, 0);
  const broken = await nativeVoice({ door: fakeBridge({ failPost: true }) });
  await broken.voice.whenKnown();
  assert.deepEqual([broken.voice.canSpeak(), broken.voice.status().reason], [false, 'init-failed']);
});

test('native voice: the settings screen is asked with {type:settings}; garbage from the app is ignored', async () => {
  const { voice, door } = await nativeVoice();
  voice.whenKnown();
  door.say('not json');
  door.say('null');
  door.say({ type: 'event', id: 'zzz', event: 'end' });
  door.say({ type: 'other' });
  assert.equal(voice.status().known, false);
  assert.equal(voice.openSettings(), true);
  assert.deepEqual(door.last(), { type: 'settings' });
});

test('native voice: inert without the bridge, and when the browser has its own speechSynthesis', async () => {
  const none = await nativeVoice({ door: null });
  assert.equal(none.voice.active(), false);
  await none.voice.whenKnown();
  assert.equal(none.voice.canSpeak(), false);
  assert.equal(none.voice.speakOnce('x'), false);
  assert.equal(none.voice.openSettings(), false);
  assert.equal(none.voice.status().pending, false, 'nothing is awaited');
  const browser = await nativeVoice({ enabled: false });
  await browser.voice.whenKnown();
  assert.equal(browser.door.posted.length, 0, 'a browser with speechSynthesis never talks to the bridge');
  assert.equal(browser.voice.canSpeak(), false);
});

test('the page functions: a browser without speechSynthesis and without the bridge reads nothing; with the bridge they follow the app', async () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  try {
    globalThis.window = {};
    globalThis.document = { addEventListener() {} };
    const speech = await import('../scripts/h5-shell/learn-speech.mjs?native-page');
    assert.equal(speech.canSpeak(), false);
    assert.equal(speech.nativeSpeech(), false);
    await speech.whenKnown();
    assert.equal(speech.speakOnce('hello'), false);
    assert.equal(speech.isSpeaking(), false);
    const door = fakeBridge();
    globalThis.window.tagentSpeech = door;
    assert.equal(speech.nativeSpeech(), true);
    assert.equal(speech.speechStatus().pending, true);
    assert.equal(speech.canSpeak(), false, 'not known yet');
    const known = speech.whenKnown();
    assert.deepEqual(door.posted, [{ type: 'status' }]);
    door.say(AVAILABLE);
    await known;
    assert.equal(speech.canSpeak(), true);
    const calls = [];
    assert.equal(speech.speakOnce('hello', { slow: true, onEnd: () => calls.push('end') }), true);
    assert.equal(speech.isSpeaking(), true);
    assert.equal(door.last().rate, 0.7);
    door.say({ type: 'event', id: door.last().id, event: 'end', code: '' });
    assert.deepEqual(calls, ['end']);
    assert.equal(speech.isSpeaking(), false);
    speech.speakOnce('again');
    speech.stopSpeaking();
    assert.deepEqual(door.last(), { type: 'stop' });
    // With speechSynthesis the bridge is not used.
    globalThis.window.speechSynthesis = { speak() {}, cancel() {}, getVoices: () => [], speaking: false, pending: false };
    globalThis.window.SpeechSynthesisUtterance = function Utterance() {};
    assert.equal(speech.nativeSpeech(), false);
  } finally {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
  }
});
