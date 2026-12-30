// Speaking with the steward, the pure rules ("Voice conversation" in docs/design/attention-steward.md): what of an answer is read, how the answer to
// a spoken message is found in its chat, the loop of a voice conversation (scripts/h5-shell/steward-voice-model.mjs), the voice by language and the
// Android app's bridge with a language (scripts/h5-shell/speech-out.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

const model = () => import('../scripts/h5-shell/steward-voice-model.mjs');
const speech = () => import('../scripts/h5-shell/speech-out.mjs');

test('speech text: marks and code blocks go, links are read by their text, list items are sentences', async () => {
  const { speechText } = await model();
  assert.equal(speechText('## Done\n\n**The login page** works, see [the report](http://x.test/r). Run `npm test`.\n\n```sh\nrm -rf x\n```\n'), 'Done. The login page works, see the report. Run npm test.');
  assert.equal(speechText('Two tasks wait:\n- #12 the port\n- #15 the domain (https://x.test/a)'), 'Two tasks wait: #12 the port. #15 the domain ().');
  assert.equal(speechText('1. \u5148\u6539\u7aef\u53e3\n2. \u518d\u6d4b\u8bd5\u3002'), '\u5148\u6539\u7aef\u53e3\u3002\u518d\u6d4b\u8bd5\u3002');
  assert.equal(speechText('\u7b2c\u4e00\u884c\n\u7b2c\u4e8c\u884c'), '\u7b2c\u4e00\u884c\u7b2c\u4e8c\u884c');
  assert.equal(speechText('| Task | State |\n| --- | --- |\n| #12 | waiting |'), 'Task, State. #12, waiting.');
  assert.equal(speechText('the file_name and _this_ word'), 'the file_name and this word');
  assert.equal(speechText('```\nonly code\n```'), '');
  assert.equal(speechText('~~~\nnever closed'), '');
  assert.equal(speechText(''), '');
});

test('speech text: at most 500 characters, cut at a sentence end, then "the rest"', async () => {
  const { speechText, SPEECH_MAX } = await model();
  const long = `${'One sentence here. '.repeat(40)}`.trim();
  const cut = speechText(long, 'The rest is on the screen.');
  assert.ok(cut.endsWith('here. The rest is on the screen.'), cut.slice(-60));
  assert.ok(cut.length <= SPEECH_MAX + ' The rest is on the screen.'.length);
  const chinese = speechText('\u8fd9\u662f\u4e00\u53e5\u8bdd\u3002'.repeat(100), '\u5176\u4f59\u7684\u5728\u5c4f\u5e55\u4e0a\u3002');
  assert.ok(chinese.endsWith('\u8bdd\u3002\u5176\u4f59\u7684\u5728\u5c4f\u5e55\u4e0a\u3002'));
  assert.equal(speechText('x'.repeat(600), 'rest').length, SPEECH_MAX + ' rest'.length);
  assert.equal(speechText('Short.', 'rest'), 'Short.');
});

const user = (key, text, at = 1000) => ({ kind: 'user', key, text, at, pending: false });
const say = text => ({ kind: 'text', key: `a:${text}`, text, parent: null });
const tool = () => ({ kind: 'tool', key: 't:1', parent: null });
const HEADER = '[T-Attention: the user said this by voice; your answer is read aloud.]';

test('the answer: the text after the last tool call of the turn that follows the spoken message, once that turn is over', async () => {
  const { expectAnswer, answerOf } = await model();
  const before = { state: 'idle', items: [user('u:0', `${HEADER}\nwhat waits`), say('an old answer')] };
  const sent = expectAnswer('what waits', before, 1000);
  assert.deepEqual(answerOf(before, sent), { done: false, text: '' }, 'an earlier message with the same words is not this one');
  const items = [...before.items, user('u:1', `${HEADER}\nwhat waits`)];
  assert.equal(answerOf({ state: 'idle', items }, sent).done, false, 'delivered, the turn not begun');
  assert.equal(answerOf({ state: 'running', items: [...items, say('Let me look.'), tool()] }, sent).done, false);
  assert.equal(answerOf({ state: 'running', items: [...items, say('Let me look.'), tool(), say('Two tasks')] }, sent).done, false);
  assert.deepEqual(answerOf({ state: 'idle', items: [...items, say('Let me look.'), tool(), say('Two tasks wait.'), { ...say('a sub-agent'), parent: 'x' }] }, sent), { done: true, text: 'Two tasks wait.' });
  assert.deepEqual(answerOf({ state: 'idle', items: [...items, tool()] }, sent), { done: true, text: '' }, 'nothing said after the call, the turn was seen running');
  assert.deepEqual(answerOf({ state: 'running', items: [...items, say('First.'), user('u:2', 'typed'), say('Second.')] }, sent), { done: true, text: 'First.' });
  const other = expectAnswer('what waits', { items: [] }, 10_000_000);
  assert.equal(answerOf({ state: 'idle', items: [user('u:0', `${HEADER}\nwhat waits`, 1000), say('old')] }, other).done, false, 'long before it was sent');
  assert.equal(answerOf({ state: 'idle', items: [user('u:3', 'not what waits', 10_000_000), say('x')] }, other).done, false);
});

// The loop with a recorder, a speaker and timers that the test drives.
async function loopOf({ send = async () => true, start = () => true } = {}) {
  const { createVoiceLoop, QUIET_MS, SILENCE_MS } = await model();
  const seen = { states: [], ended: [], sent: [], spoken: [], recording: false, starts: 0, stops: 0, text: '', failure: null, done: null };
  const timers = new Map();
  let id = 0;
  const loop = createVoiceLoop({
    recorder: {
      start: () => { if (!start()) return false; seen.recording = true; seen.starts += 1; return true; },
      finish: async () => { seen.recording = false; return { text: seen.text, failure: seen.failure }; },
      cancel: () => { seen.recording = false; },
    },
    speaker: { speak: (text, done) => { seen.spoken.push(text); seen.done = done; }, stop: () => { seen.stops += 1; } },
    send: text => { seen.sent.push(text); return send(text); },
    timers: { set: (fn, ms) => { id += 1; timers.set(id, { fn, ms }); return id; }, clear: key => timers.delete(key) },
    onState: state => seen.states.push(state),
    onEnd: reason => seen.ended.push(reason),
  });
  const fire = async ms => { for (const [key, timer] of [...timers]) if (timer.ms === ms) { timers.delete(key); timer.fn(); } await new Promise(resolve => setImmediate(resolve)); };
  return { loop, seen, fire, QUIET_MS, SILENCE_MS, waiting: () => [...timers.values()].map(timer => timer.ms) };
}

test('loop: listening, sent after 1.5 s without a change, thinking, speaking, listening again', async () => {
  const { loop, seen, fire, QUIET_MS, SILENCE_MS, waiting } = await loopOf();
  assert.deepEqual([QUIET_MS, SILENCE_MS], [1500, 30000]);
  loop.start();
  assert.equal(loop.phase, 'listening');
  assert.deepEqual(waiting(), [SILENCE_MS]);
  loop.heard('what');
  loop.heard('what waits');
  loop.heard('what waits');
  assert.deepEqual(waiting(), [QUIET_MS], 'one quiet time, and no silence limit once something was heard');
  seen.text = 'what waits';
  await fire(QUIET_MS);
  assert.equal(loop.phase, 'thinking');
  assert.deepEqual(seen.sent, ['what waits']);
  assert.equal(seen.recording, false);
  loop.answer('Two tasks.');
  assert.equal(loop.phase, 'speaking');
  assert.equal(seen.recording, false, 'nothing is recorded while it is read');
  seen.done();
  assert.equal(loop.phase, 'listening');
  assert.equal(seen.recording, true);
  loop.end();
  assert.deepEqual(seen.ended, ['user']);
  assert.equal(loop.phase, 'idle');
});

test('loop: Speak now stops the reading; an empty result and an empty answer keep listening', async () => {
  const { loop, seen, fire, QUIET_MS } = await loopOf();
  loop.start();
  loop.heard('um');
  seen.text = '';
  await fire(QUIET_MS);
  assert.deepEqual([loop.phase, seen.sent.length, seen.starts], ['listening', 0, 2]);
  loop.heard('go'); seen.text = 'go';
  await fire(QUIET_MS);
  loop.answer('');
  assert.equal(loop.phase, 'listening');
  loop.heard('go'); await fire(QUIET_MS);
  loop.answer('Long answer.');
  const done = seen.done;
  const stops = seen.stops;
  loop.speakNow();
  assert.deepEqual([loop.phase, seen.stops], ['listening', stops + 1]);
  const starts = seen.starts;
  done();
  assert.equal(seen.starts, starts, 'the stopped reading is not listened to');
});

test('loop: it ends on silence, a recognition failure, a refused message and from outside; late answers are ignored', async () => {
  const silent = await loopOf();
  silent.loop.start();
  await silent.fire(silent.SILENCE_MS);
  assert.deepEqual(silent.seen.ended, ['silence']);
  assert.equal(silent.seen.recording, false);

  const failed = await loopOf();
  failed.loop.start();
  failed.loop.heard('x'); failed.seen.failure = { message: 'no' };
  await failed.fire(failed.QUIET_MS);
  assert.deepEqual([failed.seen.ended, failed.seen.sent], [['error'], []]);

  const refused = await loopOf({ send: async () => false });
  refused.loop.start();
  refused.loop.heard('x'); refused.seen.text = 'x';
  await refused.fire(refused.QUIET_MS);
  assert.deepEqual(refused.seen.ended, ['failed']);

  const gone = await loopOf();
  gone.loop.start();
  gone.loop.heard('x'); gone.seen.text = 'x';
  await gone.fire(gone.QUIET_MS);
  gone.loop.end('permission');
  gone.loop.end('left');
  gone.loop.answer('late');
  assert.deepEqual([gone.seen.ended, gone.seen.spoken, gone.loop.phase], [['permission'], [], 'idle']);

  const none = await loopOf({ start: () => false });
  none.loop.start();
  assert.deepEqual(none.seen.ended, ['error']);
});

test('loop: a recording that ends by itself is sent when it holds words, else started again; a failure told after it ends the loop', async () => {
  const { loop, seen, fire } = await loopOf();
  loop.start();
  loop.stopped();
  await fire(0);
  assert.deepEqual([loop.phase, seen.starts], ['listening', 2]);
  loop.stopped();
  loop.end('error');
  await fire(0);
  assert.equal(seen.starts, 2);
  const other = await loopOf();
  other.loop.start();
  other.loop.heard('the words'); other.seen.text = 'the words';
  other.loop.stopped();
  await other.fire(0);
  assert.deepEqual(other.seen.sent, ['the words']);
});

test('the language of a reading and its voice', async () => {
  const { langOf, voiceFor } = await speech();
  assert.equal(langOf('Two tasks wait.'), 'en-US');
  assert.equal(langOf('#12 \u5728\u7b49\u4f60'), 'zh-CN');
  const voice = (name, lang, extra = {}) => ({ name, lang, localService: true, default: false, ...extra });
  const all = [voice('Samantha', 'en-US'), voice('Eddy (Chinese)', 'zh-CN'), voice('Sinji', 'zh-HK'), voice('Meijia', 'zh-TW'), voice('Other', 'zh-CN'), voice('Tingting', 'zh_CN')];
  assert.equal(voiceFor(all, 'zh-CN').name, 'Tingting');
  assert.equal(voiceFor(all, 'en-US').name, 'Samantha');
  assert.equal(voiceFor([voice('Microsoft Huihui - Chinese', 'zh-CN'), voice('Microsoft Xiaoxiao Online (Natural)', 'zh-CN', { localService: false })], 'zh-CN').name, 'Microsoft Xiaoxiao Online (Natural)');
  assert.equal(voiceFor([voice('Google \u666e\u901a\u8bdd\uff08\u4e2d\u56fd\u5927\u9646\uff09', 'zh-CN', { localService: false })], 'zh-CN').lang, 'zh-CN');
  assert.equal(voiceFor([voice('Eddy', 'zh-CN'), voice('Plain', 'zh-CN', { localService: false })], 'zh-CN').name, 'Plain');
  assert.equal(voiceFor([voice('Sinji', 'zh-HK')], 'zh-CN'), null);
});

async function bridge() {
  const { createNativeVoice } = await speech();
  const door = { posted: [], onmessage: null, postMessage(text) { door.posted.push(JSON.parse(text)); }, say(message) { door.onmessage({ data: JSON.stringify(message) }); } };
  const timers = new Map();
  let id = 0;
  const voice = createNativeVoice({ bridge: () => door, setTimer: (fn, ms) => { id += 1; timers.set(id, { fn, ms }); return id; }, clearTimer: key => timers.delete(key) });
  return { voice, door, fire: () => { for (const [key, timer] of [...timers]) { timers.delete(key); timer.fn(); } } };
}
const ENGLISH = { type: 'status', available: true, reason: null, voice: 'en' };

test('bridge: a question that names Chinese, its answer with the same lang, and a reading in it', async () => {
  const { voice, door } = await bridge();
  const asked = voice.ready('zh-CN');
  assert.deepEqual(door.posted, [{ type: 'status', lang: 'zh-CN' }]);
  door.say({ type: 'status', lang: 'zh-CN', available: true, reason: null, voice: 'cmn' });
  await asked;
  assert.deepEqual(voice.statusOf('zh-CN'), { known: true, available: true, reason: null, voice: 'cmn' });
  assert.equal(voice.statusOf('en-US').known, false, 'English is its own');
  const events = [];
  assert.equal(voice.speakOnce('\u4f60\u597d', { lang: 'zh-CN', onEnd: () => events.push('end'), onDropped: () => events.push('dropped') }), true);
  assert.deepEqual(door.posted.at(-1), { type: 'speak', id: 'n1', text: '\u4f60\u597d', lang: 'zh-CN', rate: 1 });
  voice.stop();
  assert.deepEqual(events, ['dropped']);
  assert.deepEqual(door.posted.at(-1), { type: 'stop' });
});

test('bridge: an older app answers without lang, so Chinese is not available there and nothing Chinese is read', async () => {
  const { voice, door } = await bridge();
  const asked = voice.ready('zh-CN');
  door.say(ENGLISH);
  await asked;
  assert.equal(voice.statusOf('zh-CN').reason, 'old-app');
  assert.equal(voice.speakOnce('\u4f60\u597d', { lang: 'zh-CN' }), false);
  await voice.ready('zh-CN');
  assert.equal(door.posted.length, 1, 'not asked again');
  // Both asked, in either order: the English answer is English.
  const both = await bridge();
  const one = both.voice.ready('en-US');
  const two = both.voice.ready('zh-CN');
  both.door.say(ENGLISH);
  both.door.say(ENGLISH);
  await Promise.all([one, two]);
  assert.equal(both.voice.statusOf('en-US').available, true);
  assert.equal(both.voice.statusOf('zh-CN').reason, 'old-app');
});

test('bridge: a phone without a Chinese voice, and a silent app', async () => {
  const { voice, door, fire } = await bridge();
  let asked = voice.ready('zh-CN');
  door.say({ type: 'status', lang: 'zh-CN', available: false, reason: 'no-voice', voice: '' });
  await asked;
  assert.equal(voice.statusOf('zh-CN').reason, 'no-voice');
  asked = voice.ready('zh-CN');
  fire();
  await asked;
  assert.equal(voice.statusOf('zh-CN').available, false);
  const quiet = await bridge();
  const waited = quiet.voice.ready('zh-CN');
  quiet.fire();
  await waited;
  assert.equal(quiet.voice.statusOf('zh-CN').reason, 'init-failed');
});

test('bridge: each language keeps its own status, no-voice stays no-voice, and Chinese goes only to an app that said it reads it', async () => {
  const { voice, door, fire } = await bridge();
  // Nothing Chinese is sent before an answer that names zh-CN.
  assert.equal(voice.speakOnce('\u4f60\u597d', { lang: 'zh-CN' }), false);
  const english = voice.ready('en-US');
  door.say(ENGLISH);
  await english;
  assert.equal(voice.speakOnce('\u4f60\u597d', { lang: 'zh-CN' }), false);
  assert.equal(door.posted.filter(item => item.type === 'speak').length, 0);
  const chinese = voice.ready('zh-CN');
  door.say({ type: 'status', lang: 'zh-CN', available: false, reason: 'no-voice', voice: '' });
  await chinese;
  assert.equal(voice.statusOf('zh-CN').reason, 'no-voice');
  assert.deepEqual([voice.status().available, voice.status().voice], [true, 'en'], 'the Chinese answer leaves what Learn shows');
  // The voice is installed; a reading later fails for lack of it.
  const again = voice.ready('zh-CN');
  door.say({ type: 'status', lang: 'zh-CN', available: true, reason: null, voice: 'cmn' });
  await again;
  const failures = [];
  assert.equal(voice.speakOnce('\u4f60\u597d', { lang: 'zh-CN', onError: code => failures.push(code) }), true);
  door.say({ type: 'event', id: door.posted.at(-1).id, event: 'error', code: 'no-voice' });
  assert.deepEqual(failures, ['error']);
  assert.equal(voice.statusOf('zh-CN').reason, 'no-voice');
  assert.equal(voice.status().available, true);
  assert.equal(voice.speakOnce('\u4f60\u597d', { lang: 'zh-CN' }), false);
  fire();
});

// ── The cloud voice (scripts/h5-shell/cloud-voice.mjs) ──
const cloudModule = () => import('../scripts/h5-shell/cloud-voice.mjs');
const STATUS = {
  ready: true, reason: null, provider: 'tencent',
  languages: { 'zh-CN': { default: '101027', voices: [{ id: '101027', name: 'Zhimei', gender: 'female' }, { id: '501000', name: 'Zhibin', gender: 'male', kind: 'large-model' }] }, 'en-US': { default: '101050', voices: [{ id: '101050', name: 'WeJack', gender: 'male' }] } },
};

test('cloud or device, and the voice by provider', async () => {
  const { cloudRequest, chosenVoice } = await cloudModule();
  const ask = extra => cloudRequest({ source: 'cloud', status: STATUS, lang: 'zh-CN', ...extra });
  assert.deepEqual(ask(), { lang: 'zh-CN' }, 'the default voice names no provider, so the server can hand over');
  assert.deepEqual(ask({ stored: 'tencent:501000' }), { lang: 'zh-CN', provider: 'tencent', voice: '501000' });
  assert.deepEqual(ask({ stored: 'bailian:longshu_v3.1' }), { lang: 'zh-CN' }, 'a voice of the other provider is ignored');
  assert.deepEqual(ask({ stored: 'tencent:gone' }), { lang: 'zh-CN' });
  assert.deepEqual(ask({ lang: 'en-US', stored: 'tencent:501000' }), { lang: 'en-US' }, 'English reads with the default');
  assert.equal(ask({ source: 'device' }), null);
  assert.equal(ask({ status: { ready: false, reason: 'no_key', provider: null, languages: STATUS.languages } }), null);
  assert.equal(ask({ lang: 'en-US', status: { ...STATUS, languages: { 'zh-CN': STATUS.languages['zh-CN'] } } }), null, 'no English voices: the device reads');
  assert.equal(chosenVoice(STATUS, ''), '');
});

test('the text stays within 500 characters with the sentence after the cut', async () => {
  const { fitText, MAX_CHARS } = await cloudModule();
  const { speechText } = await model();
  for (const answer of ['One sentence here. '.repeat(60), 'x'.repeat(900), '\ud83d\ude00'.repeat(600)]) {
    const rest = 'The rest is on the screen.';
    const fitted = fitText(speechText(answer, rest), () => speechText(answer, rest, MAX_CHARS - rest.length - 1));
    assert.ok(fitted.length <= MAX_CHARS, `${fitted.length}`);
  }
  assert.equal(fitText('Short.', () => { throw new Error('not asked'); }), 'Short.');
});

// A stand-in for the two routes, the audio element and the clock.
async function cloudRig({ read = () => ({ status: 200 }), status = STATUS } = {}) {
  const { createCloudVoice } = await cloudModule();
  const rig = { time: 1000, asked: [], played: [], started: 0, ended: 0, fell: [], timers: [], revoked: [] };
  const element = {
    src: '',
    play() { if (this.src.startsWith('blob:')) { rig.played.push(this.src); queueMicrotask(() => this.onplaying && this.onplaying()); } return Promise.resolve(); },
    pause() {},
  };
  rig.element = element;
  rig.voice = createCloudVoice({
    fetchImpl: async (url, init) => {
      if (url.endsWith('/status')) return { ok: true, status: 200, json: async () => status };
      rig.asked.push(JSON.parse(init.body));
      const answer = await read(init);
      return { ok: answer.status === 200, status: answer.status, json: async () => ({ message: answer.message }), blob: async () => ({}) };
    },
    makeAudio: () => element, createUrl: () => `blob:${rig.asked.length}`, revokeUrl: url => rig.revoked.push(url), now: () => rig.time,
    setTimer: (fn, ms) => { rig.timers.push({ fn, ms }); return rig.timers.length - 1; }, clearTimer: id => { rig.timers[id] = null; },
  });
  rig.read = (text = 'Hello.', options = {}) => rig.voice.read(text, 'zh-CN', { onStart: () => { rig.started += 1; }, onEnd: () => { rig.ended += 1; }, onFallback: info => rig.fell.push(info), ...options });
  return rig;
}
const turn = () => new Promise(resolve => setTimeout(resolve, 5));

test('a reading is asked, played and ended; stopping drops one that is still on its way', async () => {
  const rig = await cloudRig();
  rig.read('Hello.', { stored: 'tencent:501000' });
  await turn();
  assert.deepEqual(rig.asked, [{ text: 'Hello.', lang: 'zh-CN', provider: 'tencent', voice: '501000' }]);
  assert.deepEqual([rig.played.length, rig.started, rig.ended], [1, 1, 0]);
  rig.element.onended();
  assert.equal(rig.ended, 1);
  assert.deepEqual(rig.revoked, ['blob:1']);

  let signal = null;
  const slow = await cloudRig({ read: init => { ({ signal } = init); return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))); } });
  const reading = slow.read();
  await turn();
  reading.stop();
  await turn();
  assert.equal(signal.aborted, true);
  assert.deepEqual([slow.played.length, slow.ended, slow.fell.length], [0, 0, 0]);
});

test('after 402 or 409 the cloud is not asked for 5 minutes and the person is told once', async () => {
  for (const code of [402, 409]) {
    const rig = await cloudRig({ read: () => ({ status: code, message: 'Refused' }) });
    rig.read();
    await turn();
    assert.deepEqual(rig.fell, [{ status: code, message: 'Refused', notice: true }]);
    assert.equal(rig.voice.skips('zh-CN', 'cloud'), true);
    assert.equal(rig.voice.failure(), 'Refused');
    rig.time += 5 * 60000 - 1;
    rig.read();
    await turn();
    assert.equal(rig.asked.length, 1);
    assert.equal(rig.fell.length, 2);
    rig.time += 2;
    rig.read();
    await turn();
    assert.equal(rig.asked.length, 2);
    assert.equal(rig.fell[2].notice, false, 'once');
  }
});

test('other failures fall back without a pause; no answer in 8 s too', async () => {
  for (const code of [429, 503, 422]) {
    const rig = await cloudRig({ read: () => ({ status: code, message: 'No' }) });
    rig.read();
    await turn();
    assert.equal(rig.fell.length, 1);
    assert.equal(rig.voice.skips('zh-CN', 'cloud'), false);
  }
  const rig = await cloudRig({ read: init => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  rig.read();
  await turn();
  const timer = rig.timers.filter(Boolean).at(-1);
  assert.equal(timer.ms, 8000);
  timer.fn();
  await turn();
  assert.equal(rig.fell.length, 1);
});

test('a reading elsewhere on the page stops the cloud one', async () => {
  const { claimReading } = await import('../scripts/h5-shell/speech-out.mjs');
  const rig = await cloudRig();
  rig.read();
  await turn();
  claimReading('learn');
  assert.equal(rig.ended, 1);
});

test('a voice conversation holds other sound back from its start to its end', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../scripts/h5-shell/steward-voice.mjs'), 'utf8');
  assert.match(source, /const unhush = win\.VoiceInput\.holdSound \? win\.VoiceInput\.holdSound\(\) : \(\) => \{\};/);
  assert.match(source, /onEnd: reason => \{\s+unhush\(\);/);
});

test('in the Android app an answer plays through Web Audio and pauses other sound only while it plays', async () => {
  const { webAudioElement } = await cloudModule();
  const log = [];
  let node = null;
  class Context {
    constructor() { this.destination = {}; }
    resume() { return Promise.resolve(); }
    decodeAudioData(bytes) { return Promise.resolve({ bytes }); }
    createBufferSource() { node = { connect() {}, start: () => log.push('start'), stop: () => log.push('stop') }; return node; }
  }
  const element = webAudioElement({ Context, hold: () => { log.push('hold'); return () => log.push('release'); } });
  element.onplaying = () => log.push('playing');
  element.onended = () => log.push('ended');

  element.src = 'data:audio/wav;base64,AAAA'; // the priming silence
  await element.play();
  assert.deepEqual(log, []);

  element.src = { arrayBuffer: async () => new ArrayBuffer(4) };
  await element.play();
  assert.deepEqual(log.splice(0), ['hold', 'start', 'playing']);
  node.onended();
  assert.deepEqual(log.splice(0), ['stop', 'release', 'ended']);

  await element.play();
  element.pause();
  element.pause();
  assert.deepEqual(log.splice(0), ['hold', 'start', 'playing', 'stop', 'release']);

  const late = element.play(); // stopped before the audio is decoded: nothing sounds
  element.pause();
  await late;
  assert.deepEqual(log, []);
});
