// Listen of Learn, the audio ("Audio of a track" and "Company computer" in docs/design/learn-english-listen.md; services/learn-listen-audio.js,
// services/learn-listen.js, routes/learn-listen.js): the WAV read by its chunks and joined with silence (header sizes, duration, cues), the
// bounded cache and its eviction, the track made through the voice (two voices, the cache, one build at a time), the parts for a company
// computer, the routes with Range requests (206 / 416), the company computer's forwarding and its own cache, and the home routes of the sync.
// The voice is a stub that returns made-up WAV files; nothing is called over the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-listen-audio-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');
const audio = require('../services/learn-listen-audio');
const listenModule = require('../services/learn-listen');
const { createLearnRouter } = require('../routes/learn');
const { createLearnSync } = require('../services/learn-sync');

const { parseWav, joinWav, createListenCache, parseRange } = audio;
const { createLearnListen, NO_VOICE, PART_BYTES } = listenModule;
const NOW = Date.UTC(2026, 10, 29, 4, 0, 0);

const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-learn-listen-audio-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

// A PCM WAV of `frames` sample frames filled with `fill`; `extra` chunks go between `fmt ` and `data`; `dataSize` overrides the size written.
function wav({ frames = 100, sampleRate = 24000, bits = 16, channels = 1, fill = 7, extra = [], dataSize = null, format = 1 } = {}) {
  const blockAlign = channels * (bits / 8);
  const data = Buffer.alloc(frames * blockAlign, fill);
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'latin1'); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(format, 8); fmt.writeUInt16LE(channels, 10); fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE(sampleRate * blockAlign, 16); fmt.writeUInt16LE(blockAlign, 20); fmt.writeUInt16LE(bits, 22);
  const chunks = extra.map(([id, body]) => {
    const head = Buffer.alloc(8);
    head.write(id, 0, 'latin1'); head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  });
  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'latin1'); dataHead.writeUInt32LE(dataSize === null ? data.length : dataSize, 4);
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), fmt, ...chunks, dataHead, data]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'latin1'); riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('a WAV is read by its chunks: a LIST chunk before the data, an odd chunk, a streamed data size; only PCM', () => {
  const plain = parseWav(wav({ frames: 10 }));
  assert.deepEqual(plain.format, { audioFormat: 1, channels: 1, sampleRate: 24000, bits: 16, blockAlign: 2, byteRate: 48000 });
  assert.equal(plain.pcm.length, 20);
  const listed = wav({ frames: 10, fill: 9, extra: [['LIST', Buffer.from('INFOISFT\u0005\u0000\u0000\u0000Lavf5', 'latin1')], ['odd ', Buffer.from('abc')]] });
  assert.ok(listed.indexOf('data') > 44, 'the header is longer than 44 bytes');
  const read = parseWav(listed);
  assert.equal(read.pcm.length, 20);
  assert.ok(read.pcm.every(byte => byte === 9));
  assert.equal(parseWav(wav({ frames: 10, dataSize: 0xffffffff })).pcm.length, 20, 'a streamed size reads to the end');
  assert.throws(() => parseWav(wav({ format: 3, bits: 32 })), /WAV_NOT_PCM/);
  assert.throws(() => parseWav(Buffer.from('RIFF....WAVEdata')), /WAV_/);
  assert.throws(() => parseWav(Buffer.from('not a wav at all')), /WAV_NOT_RIFF/);
});

test('joining: silence of 350 ms for the same speaker and 600 ms for a change, a canonical header, the duration and the cues', () => {
  const parts = [
    { wav: wav({ frames: 2400 }), speaker: 'A' }, // 0.1 s
    { wav: wav({ frames: 4800, extra: [['LIST', Buffer.alloc(30)]] }), speaker: 'A' }, // 0.2 s
    { wav: wav({ frames: 1200 }), speaker: 'B' }, // 0.05 s
  ];
  const joined = joinWav(parts);
  const dataLength = (2400 + 4800 + 1200 + 8400 + 14400) * 2;
  assert.equal(joined.wav.length, 44 + dataLength);
  assert.equal(joined.wav.toString('latin1', 0, 4), 'RIFF');
  assert.equal(joined.wav.readUInt32LE(4), 36 + dataLength);
  assert.equal(joined.wav.toString('latin1', 8, 16), 'WAVEfmt ');
  assert.equal(joined.wav.readUInt32LE(24), 24000);
  assert.equal(joined.wav.readUInt16LE(22), 1);
  assert.equal(joined.wav.toString('latin1', 36, 40), 'data');
  assert.equal(joined.wav.readUInt32LE(40), dataLength);
  assert.equal(joined.duration, 1.3, '0.1 + 0.35 + 0.2 + 0.6 + 0.05');
  assert.deepEqual(joined.cues, [{ i: 0, start: 0, end: 0.1 }, { i: 1, start: 0.45, end: 0.65 }, { i: 2, start: 1.25, end: 1.3 }]);
  // The gap after the first line is silence; the lines keep their samples.
  const pcm = joined.wav.subarray(44);
  assert.ok(pcm.subarray(4800, 4800 + 16800).every(byte => byte === 0));
  assert.ok(pcm.subarray(0, 4800).every(byte => byte === 7));
  assert.deepEqual(parseWav(joined.wav).pcm.length, dataLength);
  assert.throws(() => joinWav([{ wav: wav(), speaker: 'A' }, { wav: wav({ sampleRate: 16000 }), speaker: 'B' }]), /WAV_MIXED_FORMATS/);
  assert.throws(() => joinWav([]), /WAV_NO_PARTS/);
  const eightBit = joinWav([{ wav: wav({ bits: 8, frames: 10 }), speaker: 'A' }, { wav: wav({ bits: 8, frames: 10 }), speaker: 'A' }], { sameGapMs: 1 });
  assert.ok(eightBit.wav.subarray(44 + 10, 44 + 10 + 24).every(byte => byte === 0x80), '8-bit silence is 128');
});

test('Range headers: one range, a suffix, an open end; unsatisfiable; several or none are the whole file', () => {
  assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=900-', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=-10', 1000), { start: 990, end: 999 });
  assert.deepEqual(parseRange('bytes=-5000', 1000), { start: 0, end: 999 });
  assert.deepEqual(parseRange('bytes=10-5000', 1000), { start: 10, end: 999 });
  assert.equal(parseRange('bytes=1000-', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=5-2', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=-0', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=0-1,5-6', 1000), null);
  assert.equal(parseRange('items=0-1', 1000), null);
  assert.equal(parseRange(undefined, 1000), null);
});

test('the cache: 0700 folder and 0600 files, a hit touches it, the least recently played pair is removed first', t => {
  const dir = path.join(tmp(t), 'learn-listen');
  const cache = createListenCache({ dir, maxBytes: 3 * (44 + 2000) + 300, log: { warn() {} } });
  const name = index => String(index).repeat(64);
  const old = Date.now() / 1000 - 1000;
  for (const index of [1, 2, 3]) {
    cache.put(name(index), wav({ frames: 1000 }), { cues: [], duration: index });
    for (const ext of ['wav', 'json']) fs.utimesSync(path.join(dir, `${name(index)}.${ext}`), old + index, old + index);
  }
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, `${name(1)}.wav`)).mode & 0o777, 0o600);
  assert.equal(cache.get(name(1)).meta.duration, 1, 'played now: the newest');
  cache.put(name(4), wav({ frames: 1000 }), { cues: [], duration: 4 });
  assert.equal(cache.get(name(2)), null, 'the least recently played went');
  assert.ok(!fs.existsSync(path.join(dir, `${name(2)}.json`)), 'with its cues');
  for (const index of [1, 3, 4]) assert.ok(cache.get(name(index)));
  assert.equal(cache.get('../etc'), null);
});

// ---- The track made through the voice ----
function database(t) {
  const db = new Database(path.join(tmp(t), 'db.sqlite'));
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  t.after(() => db.close());
  return db;
}
const line = (speaker, words = 25) => ({ speaker, text: Array.from({ length: words }, (_, index) => ['we', 'ship', 'the', 'fix', 'today'][index % 5]).join(' ') });
const SET_ID = 'abcdef0123456789';
const SET = {
  id: SET_ID, created_at: new Date(NOW).toISOString(), days: 7, level: null, speed: 'normal', sig: 'x', words: [], missing: [],
  tracks: [
    { id: 't1', kind: 'story', title: 'Ship it', zh_gist: 'gist', lines: [line(null), line(null, 30)], words_used: [] },
    { id: 't2', kind: 'dialogue', title: 'Talk', zh_gist: 'gist', lines: [line('A'), line('B', 30), line('A', 35)], words_used: [] },
  ],
};
function voiceStub({ ready = true, frames = text => text.length * 10, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    status: () => ({ bailian: { ready } }),
    speak: async (owner, body) => {
      calls.push(body);
      if (fail) throw fail;
      return wav({ frames: frames(body.text) });
    },
  };
}
function setupTrack(t, { speech = voiceStub(), voice = 'Cindy_v3.1' } = {}) {
  const db = database(t);
  db.prepare("INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, 'now')").run(listenModule.setsKey('me'), JSON.stringify({ sets: [SET] }));
  const cache = createListenCache({ dir: path.join(tmp(t), 'learn-listen'), log: { warn() {} } });
  const learn = { storedLevel: () => null, settings: () => ({ voice_id_bailian: voice, voice_region: 'singapore' }) };
  const listen = createLearnListen({ db, learn, converse: async () => '', speech, cache, now: () => NOW, log: { warn() {} } });
  return { listen, speech, cache, db };
}

test('a track: every line read once by the voice (A and a story with the person\'s voice, B with the other), joined, cached', async t => {
  const { listen, speech } = setupTrack(t);
  const story = await listen.track('me', { set: SET_ID, track: 't1' });
  assert.deepEqual(speech.calls.map(call => [call.voice, call.region, call.speed, call.engine]), [
    ['Cindy_v3.1', 'singapore', 'normal', 'bailian'], ['Cindy_v3.1', 'singapore', 'normal', 'bailian'],
  ]);
  assert.equal(story.cues.length, 2);
  assert.equal(story.cues[1].start, Math.round((story.cues[0].end + 0.35) * 1000) / 1000);
  const dialogue = await listen.track('me', { set: SET_ID, track: 't2', speed: 'slow' });
  assert.deepEqual(speech.calls.slice(2).map(call => [call.voice, call.speed]), [['Cindy_v3.1', 'slow'], ['Brian_v3.1', 'slow'], ['Cindy_v3.1', 'slow']]);
  assert.equal(dialogue.cues[1].start, Math.round((dialogue.cues[0].end + 0.6) * 1000) / 1000, 'a change of speaker: 600 ms');
  assert.deepEqual(speech.calls.slice(2).map(call => call.text), SET.tracks[1].lines.map(item => item.text));
  // Cached: no new reading; the cues the same.
  const again = await listen.cues('me', { set: SET_ID, track: 't2', speed: 'slow' });
  assert.equal(speech.calls.length, 5);
  assert.deepEqual(again, { duration: dialogue.duration, cues: dialogue.cues });
  assert.equal(again.duration, dialogue.cues.at(-1).end);
  // Two asks at once are one build.
  const [x, y] = await Promise.all([listen.track('me', { set: SET_ID, track: 't1', speed: 'slow' }), listen.track('me', { set: SET_ID, track: 't1', speed: 'slow' })]);
  assert.equal(speech.calls.length, 7);
  assert.equal(x.etag, y.etag);
  await assert.rejects(listen.track('me', { set: SET_ID, track: 't9' }), { statusCode: 404, message: 'Track not found' });
  await assert.rejects(listen.track('me', { set: '0000000000000000', track: 't1' }), { statusCode: 404, message: 'Listening set not found' });
  await assert.rejects(listen.track('me', { set: SET_ID, track: 't1', speed: 'fast' }), { statusCode: 400 });
});

test('a track without the voice is 409; a failure of the voice keeps its status and caches nothing', async t => {
  const none = setupTrack(t, { speech: voiceStub({ ready: false }) });
  await assert.rejects(none.listen.track('me', { set: SET_ID, track: 't1' }), { statusCode: 409, message: NO_VOICE });
  const busy = Object.assign(new Error('Bailian is busy, try again in a moment'), { statusCode: 503 });
  const failing = setupTrack(t, { speech: voiceStub({ fail: busy }) });
  await assert.rejects(failing.listen.track('me', { set: SET_ID, track: 't1' }), { statusCode: 503 });
  assert.equal(failing.cache.stats().files, 0);
});

test('the audio for a company computer comes in parts of 3 MB that put together are the track', async t => {
  const { listen } = setupTrack(t, { speech: voiceStub({ frames: () => 1_000_000 }) }); // 2 MB a line
  const whole = await listen.track('me', { set: SET_ID, track: 't1' });
  assert.ok(whole.wav.length > PART_BYTES);
  const first = await listen.audioPart('me', { set: SET_ID, track: 't1', part: '0' });
  assert.deepEqual([first.type, first.part, first.parts, first.size, first.etag], ['audio/wav', 0, 2, whole.wav.length, whole.etag]);
  const second = await listen.audioPart('me', { set: SET_ID, track: 't1', part: '1' });
  assert.ok(Buffer.concat([Buffer.from(first.audio, 'base64'), Buffer.from(second.audio, 'base64')]).equals(whole.wav));
  assert.ok(first.audio.length < 6 * 1024 * 1024, 'within the links\' answer limit');
  await assert.rejects(listen.audioPart('me', { set: SET_ID, track: 't1', part: '2' }), { statusCode: 400 });
});

// ---- The routes ----
async function serve(t, options) {
  const app = express();
  app.use(express.json());
  const requireAuth = (req, res, next) => { req.session = { user: { login: 'me' } }; next(); };
  app.use('/api/learn', createLearnRouter({ requireAuth, clientOrigin: (req, res, next) => next(), ...options }));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  return `http://127.0.0.1:${server.address().port}/api/learn/listen`;
}

test('the audio route: the whole WAV, a range as 206, an unsatisfiable range 416, If-Range; the cues', async t => {
  const { listen } = setupTrack(t);
  const base = await serve(t, { service: {}, listen, sync: null });
  const url = `${base}/audio?set=${SET_ID}&track=t2`;
  const full = await fetch(url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'audio/wav');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  const body = Buffer.from(await full.arrayBuffer());
  assert.equal(Number(full.headers.get('content-length')), body.length);
  const etag = full.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{64}"$/);
  const part = await fetch(url, { headers: { Range: 'bytes=0-99' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-99/${body.length}`);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(body.subarray(0, 100)));
  const tail = await fetch(url, { headers: { Range: 'bytes=-10' } });
  assert.equal(tail.status, 206);
  assert.ok(Buffer.from(await tail.arrayBuffer()).equals(body.subarray(body.length - 10)));
  const beyond = await fetch(url, { headers: { Range: `bytes=${body.length}-` } });
  assert.equal(beyond.status, 416);
  assert.equal(beyond.headers.get('content-range'), `bytes */${body.length}`);
  const stale = await fetch(url, { headers: { Range: 'bytes=0-9', 'If-Range': '"other"' } });
  assert.equal(stale.status, 200);
  const fresh = await fetch(url, { headers: { Range: 'bytes=0-9', 'If-Range': etag } });
  assert.equal(fresh.status, 206);
  const cues = await (await fetch(`${base}/cues?set=${SET_ID}&track=t2`)).json();
  assert.equal(cues.cues.length, 3);
  assert.ok(Math.abs(cues.duration * 48000 + 44 - body.length) <= 48, "24 kHz 16-bit mono: 48000 bytes a second, to the millisecond");
  const missing = await fetch(`${base}/audio?set=${SET_ID}&track=t7`);
  assert.deepEqual([missing.status, (await missing.json()).error], [404, 'Track not found']);
  const sets = await (await fetch(`${base}/sets`)).json();
  assert.deepEqual(sets.sets, [{ id: SET_ID, created_at: SET.created_at, days: 7, word_count: 0, titles: ['Ship it', 'Talk'] }]);
  const one = await (await fetch(`${base}/sets/${SET_ID}`)).json();
  assert.equal(one.set.tracks.length, 2);
  assert.equal(Object.hasOwn(one.set, 'sig'), false);
  assert.equal((await fetch(`${base}/sets/zzz`)).status, 404);
  const words = await (await fetch(`${base}/words?days=3`)).json();
  assert.deepEqual(words, { words: [], days: 3, ready: { voice: true, model: true } });
  const make = await fetch(`${base}/make`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
  assert.deepEqual([make.status, (await make.json()).error], [400, listenModule.NO_WORDS]);
});

test('a router without the service answers 503', async t => {
  const base = await serve(t, { service: {}, sync: null });
  assert.equal((await fetch(`${base}/sets`)).status, 503);
});

test('a company computer: every route asks the home; the audio comes in parts, is kept here and served with ranges', async t => {
  const asked = [];
  const track = wav({ frames: 5000 });
  const cut = 3000;
  let refuse = null;
  const answers = {
    'listen-words': { words: [{ id: 9, word: 'deploy', zh: '', wrong: true }], days: 7, ready: { voice: true, model: true } },
    'listen-make': { set: { id: SET_ID }, reused: false },
    'listen-sets': { sets: [] },
    'listen-set': { set: { id: SET_ID } },
    'listen-cues': { duration: 1, cues: [] },
  };
  const sync = {
    cacheOnly: () => true, refresh: async () => {}, status: () => ({}),
    askHome: async (route, options) => {
      asked.push({ route, options });
      if (refuse) throw refuse;
      const [action, query] = route.split('?');
      if (action === 'listen-audio') {
        const part = Number(new URLSearchParams(query).get('part'));
        const slice = part === 0 ? track.subarray(0, cut) : track.subarray(cut);
        return { type: 'audio/wav', etag: 'e1', size: track.length, part, parts: 2, audio: slice.toString('base64') };
      }
      return answers[action];
    },
  };
  const service = { settings: () => ({ voice_id_bailian: 'Cindy_v3.1', voice_region: 'beijing' }) };
  const listenCache = createListenCache({ dir: path.join(tmp(t), 'learn-listen'), log: { warn() {} } });
  const base = await serve(t, { service, sync, listenCache, listen: null });
  const words = await (await fetch(`${base}/words?days=7&max=5&extra=1`)).json();
  assert.equal(words.words[0].word, 'deploy');
  assert.equal(asked[0].route, 'listen-words?days=7&max=5');
  const made = await fetch(`${base}/make`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days: 'due', max: 5, speed: 'slow', fresh: true, other: 'x' }) });
  assert.equal(made.status, 200);
  assert.deepEqual(asked[1], { route: 'listen-make', options: { offline: 'Listening is made on a normal computer, which cannot be reached right now', method: 'POST', body: { days: 'due', max: 5, speed: 'slow', fresh: true }, timeout: 200_000 } });
  await fetch(`${base}/sets`);
  await fetch(`${base}/sets/${SET_ID}`);
  await fetch(`${base}/cues?set=${SET_ID}&track=t1&speed=slow`);
  assert.deepEqual(asked.slice(2).map(item => item.route), ['listen-sets', `listen-set?id=${SET_ID}`, `listen-cues?set=${SET_ID}&track=t1&speed=slow`]);
  asked.length = 0;
  const range = await fetch(`${base}/audio?set=${SET_ID}&track=t1&speed=slow`, { headers: { Range: 'bytes=2990-3009' } });
  assert.equal(range.status, 206);
  assert.ok(Buffer.from(await range.arrayBuffer()).equals(track.subarray(2990, 3010)), 'across the two parts');
  assert.deepEqual(asked.map(item => item.route), [`listen-audio?set=${SET_ID}&track=t1&speed=slow&part=0`, `listen-audio?set=${SET_ID}&track=t1&speed=slow&part=1`]);
  // Kept here: another range is served without the home.
  const whole = await fetch(`${base}/audio?set=${SET_ID}&track=t1&speed=slow`);
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(track));
  assert.equal(asked.length, 2);
  // A home without Listen: the words say so, the rest is 409 "needs an update first"; a set it does not have stays 404.
  refuse = Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
  const older = await (await fetch(`${base}/words`)).json();
  assert.deepEqual(older, { words: [], days: 7, ready: { voice: false, model: false }, home_older: true });
  for (const route of ['/sets', `/sets/${SET_ID}`, `/audio?set=${SET_ID}&track=t2`]) {
    const response = await fetch(`${base}${route}`);
    assert.deepEqual([response.status, (await response.json()).error], [409, 'The normal computer that keeps your learning data needs an update first'], route);
  }
  // The 409 carries a stable code, so the page does not tell it from "no voice" or "busy" by its text.
  const olderMake = await fetch(`${base}/make`, { method: 'POST' });
  assert.deepEqual([olderMake.status, (await olderMake.json()).code], [409, 'LISTEN_HOME_OLDER']);
  // The home's own 409 (its code travels through the company computer; a home without codes sends none).
  const { LearnError } = require('../services/learn');
  refuse = Object.assign(new LearnError('A listening set is being made. Wait for it to finish.', 409), { code: 'LISTEN_BUSY' });
  const busy = await fetch(`${base}/make`, { method: 'POST' });
  assert.deepEqual(await busy.json(), { error: 'A listening set is being made. Wait for it to finish.', code: 'LISTEN_BUSY' });
  refuse = new LearnError('A listening set is being made. Wait for it to finish.', 409);
  assert.deepEqual(await (await fetch(`${base}/make`, { method: 'POST' })).json(), { error: 'A listening set is being made. Wait for it to finish.' });
  refuse = Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
  refuse = Object.assign(new Error('Listening set not found'), { statusCode: 404 });
  assert.equal((await fetch(`${base}/sets/${SET_ID}`)).status, 404);
  // Away.
  refuse = Object.assign(new Error('Listening is made on a normal computer, which cannot be reached right now'), { statusCode: 503 });
  assert.equal((await (await fetch(`${base}/words?days=due`)).json()).offline, true);
  assert.equal((await fetch(`${base}/make`, { method: 'POST' })).status, 503);
  assert.equal((await fetch(`${base}/audio?set=${SET_ID}&track=t2`)).status, 503);
});

test('the home answers a company computer\'s Listen routes through the sync, and a home without Listen answers 404', () => {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  const seen = [];
  const listen = {
    words: (owner, body) => { seen.push(['words', owner, body]); return { words: [] }; },
    make: (owner, body) => { seen.push(['make', owner, body]); return { set: {} }; },
    sets: owner => { seen.push(['sets', owner]); return { sets: [] }; },
    set: (owner, id) => { seen.push(['set', owner, id]); return { set: {} }; },
    cues: (owner, body) => { seen.push(['cues', owner, body]); return { cues: [] }; },
    audioPart: (owner, body) => { seen.push(['audio', owner, body]); return { audio: '' }; },
  };
  const options = {
    db, serviceLinks: { peers: () => [{ id: 'L1', online: true }], onChange: () => () => {} }, identity: () => ({ instance_id: 'home', name: 'Home' }),
    linkKeys: {}, owner: () => 'me',
  };
  const home = createLearnSync({ ...options, loadListen: () => listen });
  home.engineHome({ id: 'L1' }, 'listen-words', { days: '7', max: '5' });
  home.engineHome({ id: 'L1' }, 'listen-make', { days: 7 });
  home.engineHome({ id: 'L1' }, 'listen-sets');
  home.engineHome({ id: 'L1' }, 'listen-set', { id: SET_ID });
  home.engineHome({ id: 'L1' }, 'listen-cues', { set: SET_ID, track: 't1' });
  home.engineHome({ id: 'L1' }, 'listen-audio', { set: SET_ID, track: 't1', part: '1' });
  assert.deepEqual(seen, [
    ['words', 'me', { days: '7', max: '5' }], ['make', 'me', { days: 7 }], ['sets', 'me'], ['set', 'me', SET_ID],
    ['cues', 'me', { set: SET_ID, track: 't1' }], ['audio', 'me', { set: SET_ID, track: 't1', part: '1' }],
  ]);
  const without = createLearnSync(options);
  assert.throws(() => without.engineHome({ id: 'L1' }, 'listen-sets'), { message: 'NOT_FOUND', statusCode: 404 });
  db.close();
});

test('/v1/info lists learn:listen', () => {
  assert.equal(listenModule.CAPABILITY, 'learn:listen');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'routes', 'engine-v1.js'), 'utf8'), /require\('\.\.\/services\/learn-listen'\)\.CAPABILITY/);
});
