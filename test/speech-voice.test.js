// Reading for T-Attention ("Reading for T-Attention" in docs/design/learn-english-voice.md; services/learn-speech.js read, routes/speech-voice.js).
// Alibaba Cloud is never called: every test hands in a fake fetch, and the key is a made-up string.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const speechModule = require('../services/learn-speech');
const keysModule = require('../services/learn-voice-keys');
const { createSpeechVoiceRouter } = require('../routes/speech-voice');
const { allowsHomeRequest } = require('../services/learn-main');
const { NO_KEY } = require('../services/tencent-tts');
const { createLearnSpeech, BAILIAN_NO_KEY, MAX_TEXT, READS_PER_MINUTE, CHINESE_NEEDS_BEIJING, NO_CLOUD_KEY } = speechModule;

const KEY = 'sk-bailian-test-SECRET-never-shown-1234567890';
const SECRET = 'speech-voice-test-secret-speech-voice-test-secret';
const AUDIO_URL = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/audio/abc.wav?Expires=1';
const CHINESE = '\u5df2\u7ecf\u5b8c\u6210 3 \u4e2a task\uff0c\u53ef\u4ee5 merge \u4e86\u3002';
function wav(label) {
  const data = Buffer.from(label, 'utf8');
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'latin1');
  return Buffer.concat([head, data]);
}
function fakeFetch({ fail = null } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    if (init.method !== 'POST') return { status: 200, arrayBuffer: async () => new Uint8Array(wav('sound')).buffer };
    calls.push({ url, body: JSON.parse(init.body) });
    if (fail) return { status: fail, json: async () => ({}) };
    return { status: 200, json: async () => ({ output: { audio: { url: AUDIO_URL } } }) };
  };
  fn.calls = calls;
  return fn;
}
function make(t, { saved = true, fail, ...options } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
  const keys = keysModule.createVoiceKeys({ db, sessionSecret: SECRET });
  if (saved) keys.saveBailian('me', { api_key: KEY, workspace: 'llm-abc123' });
  const fetchImpl = fakeFetch({ fail });
  const logs = [];
  const log = { warn: message => logs.push(message), info: message => logs.push(message) };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-speech-voice-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'learn-speech');
  const speech = createLearnSpeech({ keys, dir, fetchImpl, wait: async () => {}, log, ...options });
  return { speech, fetchImpl, logs, dir };
}
const rejectsWith = (promise, statusCode, message) => assert.rejects(promise, error => {
  assert.equal(error.statusCode, statusCode);
  if (message) assert.equal(error.message, message);
  assert.ok(!error.message.includes(KEY));
  return true;
});

test('a Chinese text with English words is read by the Chinese default voice in Beijing; English by the American default', async t => {
  const { speech, fetchImpl } = make(t);
  const { audio, provider, fallback } = await speech.read('me', { text: `  ${CHINESE}\n `, lang: 'zh-CN' });
  assert.deepEqual([provider, fallback], ['bailian', null]);
  assert.equal(audio.subarray(44).toString(), 'sound');
  assert.equal(fetchImpl.calls[0].url, 'https://llm-abc123.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.deepEqual(fetchImpl.calls[0].body.input, { text: CHINESE, voice: 'loongbella_v3.1', format: 'wav', sample_rate: 24000, rate: 1 });
  await speech.read('me', { text: 'All done.', lang: 'en-US', speed: 'slow' });
  assert.deepEqual([fetchImpl.calls[1].body.input.voice, fetchImpl.calls[1].body.input.rate], ['Cindy_v3.1', 0.7]);
});

test('the request is checked: language, a voice of that language, the speed, 1 to 500 characters', async t => {
  const { speech, fetchImpl } = make(t);
  await rejectsWith(speech.read('me', { text: ' ', lang: 'zh-CN' }), 400, 'Nothing to read');
  await rejectsWith(speech.read('me', { text: 'x'.repeat(MAX_TEXT + 1), lang: 'en-US' }), 400, 'The text to read is longer than 500 characters');
  await rejectsWith(speech.read('me', { text: 'Hi.', lang: 'ja-JP' }), 400, 'Unknown language');
  await rejectsWith(speech.read('me', { text: 'Hi.' }), 400, 'Unknown language');
  await rejectsWith(speech.read('me', { text: 'Hi.', lang: 'zh-CN', voice: 'Cindy_v3.1' }), 400, 'Unknown voice');
  await rejectsWith(speech.read('me', { text: 'Hi.', lang: 'en-US', voice: 'longshu_v3.1' }), 400, 'Unknown voice');
  await rejectsWith(speech.read('me', { text: 'Hi.', lang: 'en-US', voice: 'Emily_v3.1' }), 400, 'Unknown voice');
  await rejectsWith(speech.read('me', { text: 'Hi.', lang: 'en-US', speed: 'fast' }), 400, 'Unknown speed');
  assert.equal(fetchImpl.calls.length, 0);
  await speech.read('me', { text: 'x'.repeat(MAX_TEXT), lang: 'zh-CN', voice: 'longjin_v3.1' });
  assert.equal(fetchImpl.calls.length, 1);
  // Learn is as it was: Chinese is refused there.
  await rejectsWith(speech.speak('me', { text: CHINESE }), 400, 'Only English text is read aloud');
});

test('with Bailian alone the status says Bailian reads, names its voices and never the key', async t => {
  const status = make(t).speech.voiceStatus('me');
  assert.deepEqual([status.ready, status.reason, status.has_key, status.provider], [true, null, true, 'bailian']);
  assert.deepEqual([status.providers.bailian.ready, status.providers.bailian.workspace], [true, 'llm-abc123']);
  assert.deepEqual([status.providers.tencent.ready, status.providers.tencent.reason, status.providers.tencent.has_key], [false, 'no_key', false]);
  assert.deepEqual(status.languages, status.providers.bailian.languages);
  assert.deepEqual(Object.keys(status.languages), ['zh-CN', 'en-US']);
  assert.equal(status.languages['zh-CN'].default, 'loongbella_v3.1');
  assert.deepEqual(status.languages['zh-CN'].voices[0], { id: 'loongbella_v3.1', name: 'loongbella_v3.1', gender: 'female' });
  assert.equal(status.languages['zh-CN'].voices.length, 8);
  assert.equal(status.languages['en-US'].default, 'Cindy_v3.1');
  assert.equal(status.languages['en-US'].voices.length, 11);
  assert.ok(!JSON.stringify(status).includes(KEY));
  const none = make(t, { saved: false });
  assert.deepEqual([none.speech.voiceStatus('me').ready, none.speech.voiceStatus('me').reason], [false, 'no_key']);
  assert.equal(none.speech.voiceStatus('me').provider, null);
  await rejectsWith(none.speech.read('me', { text: 'Hi.', lang: 'en-US' }), 409, NO_CLOUD_KEY);
  await rejectsWith(none.speech.read('me', { text: 'Hi.', lang: 'en-US', provider: 'bailian' }), 409, BAILIAN_NO_KEY);
});

test('the region: English follows the Learn setting, Chinese needs Beijing', async t => {
  const { speech, fetchImpl } = make(t, { regionOf: () => 'singapore' });
  await speech.read('me', { text: 'Hi.', lang: 'en-US' });
  assert.match(fetchImpl.calls[0].url, /ap-southeast-1/);
  await rejectsWith(speech.read('me', { text: CHINESE, lang: 'zh-CN' }), 409, CHINESE_NEEDS_BEIJING);
  assert.equal(fetchImpl.calls.length, 1);
});

test('the cache is keyed by language and voice, private, apart from Learn; the same request at once is one call', async t => {
  const { speech, fetchImpl, dir } = make(t);
  const body = { text: 'Same text.', lang: 'en-US' };
  await Promise.all([speech.read('me', body), speech.read('me', body)]);
  await speech.read('me', body);
  assert.equal(fetchImpl.calls.length, 1);
  await speech.read('me', { ...body, lang: 'zh-CN' });
  await speech.read('me', { ...body, voice: 'Ava_v3.1' });
  await speech.speak('me', { text: 'Same text.' });
  assert.equal(fetchImpl.calls.length, 4);
  const files = fs.readdirSync(path.join(dir, 'read'));
  assert.equal(files.length, 3);
  assert.equal(fs.statSync(path.join(dir, 'read', files[0])).mode & 0o777, 0o600);
});

test('audio of the general entry older than 7 days is removed at start; a hit does not make it younger; Learn keeps its own', async t => {
  let clock = Date.now();
  const { speech, dir } = make(t, { now: () => clock });
  await speech.read('me', { text: 'A task.', lang: 'en-US' });
  await speech.speak('me', { text: 'A card.' });
  const folder = path.join(dir, 'read');
  const [file] = fs.readdirSync(folder);
  const before = fs.statSync(path.join(folder, file)).mtimeMs;
  await speech.read('me', { text: 'A task.', lang: 'en-US' });
  assert.equal(fs.statSync(path.join(folder, file)).mtimeMs, before);
  clock += 6 * 24 * 3600 * 1000;
  speech.purgeRead();
  assert.equal(fs.readdirSync(folder).length, 1);
  clock += 2 * 24 * 3600 * 1000;
  speech.startCleanup();
  assert.equal(fs.readdirSync(folder).length, 0);
  assert.equal(speech.cacheStats().files, 1);
});

test('at most 30 new readings a minute per person; a cached one is free', async t => {
  let clock = 1_000_000;
  const { speech, fetchImpl } = make(t, { now: () => clock });
  for (let i = 0; i < READS_PER_MINUTE; i += 1) await speech.read('me', { text: `Line ${i}.`, lang: 'en-US' });
  await rejectsWith(speech.read('me', { text: 'One more.', lang: 'en-US' }), 429, 'Too many readings, try again in a minute');
  await speech.read('me', { text: 'Line 0.', lang: 'en-US' });
  assert.equal(fetchImpl.calls.length, READS_PER_MINUTE);
  clock += 60_000;
  await speech.read('me', { text: 'One more.', lang: 'en-US' });
});

async function serve(t, options) {
  const app = express();
  const requireAuth = (req, res, next) => {
    if (req.get('x-test-signed-out')) return res.status(401).json({ error: 'UNAUTHORIZED' });
    req.session = { user: { login: 'me' } };
    next();
  };
  app.use('/api/speech/voice', createSpeechVoiceRouter({ sync: null, main: null, requireAuth, ...options }));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}, query = '') => fetch(`${base}/api/speech/voice/read${query}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { base, post };
}

test('the routes: sign-in and same origin, audio as audio/wav no-store, errors as { error, message }, no text in the log', async t => {
  const { speech, logs } = make(t);
  const printed = [];
  for (const name of ['log', 'warn', 'error', 'info']) t.mock.method(console, name, (...args) => printed.push(args.join(' ')));
  const { base, post } = await serve(t, { speech: () => speech });
  assert.equal((await fetch(`${base}/api/speech/voice/status`)).status, 200);
  assert.equal((await fetch(`${base}/api/speech/voice/status`, { headers: { 'x-test-signed-out': '1' } })).status, 401);
  assert.equal((await post({ text: 'Hi.', lang: 'en-US' }, { Origin: 'https://elsewhere.example' })).status, 403);
  const ok = await post({ text: 'PRIVATE words.', lang: 'en-US' });
  assert.deepEqual([ok.status, ok.headers.get('content-type'), ok.headers.get('cache-control')], [200, 'audio/wav', 'no-store']);
  assert.equal(Buffer.from(await ok.arrayBuffer()).subarray(44).toString(), 'sound');
  const json = await (await post({ text: 'PRIVATE words.', lang: 'en-US' }, {}, '?as=json')).json();
  assert.equal(json.type, 'audio/wav');
  const bad = await post({ text: 'PRIVATE words.', lang: 'fr-FR' });
  assert.deepEqual([bad.status, await bad.json()], [400, { error: 'Unknown language', message: 'Unknown language' }]);
  assert.equal((await post('{"text": "PRIVATE broken')).status, 400);
  assert.equal((await post({ text: 'PRIVATE'.repeat(4000), lang: 'en-US' })).status, 413);
  const failing = make(t, { fail: 401 });
  const second = await serve(t, { speech: () => failing.speech });
  const refused = await second.post({ text: 'PRIVATE words.', lang: 'zh-CN' });
  assert.deepEqual([refused.status, (await refused.json()).message], [409, BAILIAN_NO_KEY]);
  assert.ok(failing.logs.length);
  assert.ok(![...printed, ...logs, ...failing.logs].join('\n').includes('PRIVATE'));
});

test('through a main engine the request goes to it; an older one and one away are said', async t => {
  const asked = [];
  let answer = { status: 200, body: { type: 'audio/wav', audio: wav('main').toString('base64'), provider: 'tencent', fallback: 'quota' } };
  const service = {
    ready: async () => true, through: () => true,
    forward: async request => { asked.push(request); if (answer instanceof Error) throw answer; return answer; },
  };
  const { base, post } = await serve(t, { speech: () => null, main: () => service });
  const ok = await post({ text: ' Hello ', lang: 'en-US' });
  assert.equal(Buffer.from(await ok.arrayBuffer()).subarray(44).toString(), 'main');
  assert.deepEqual(asked[0], { method: 'POST', path: '/speech/voice/read?as=json', body: { text: 'Hello', lang: 'en-US', speed: 'normal' } });
  assert.deepEqual([ok.headers.get('x-voice-provider'), ok.headers.get('x-voice-fallback')], ['tencent', 'quota']);
  for (const item of asked) assert.ok(allowsHomeRequest(item.method, `/learn${item.path}`));
  assert.ok(allowsHomeRequest('GET', '/learn/speech/voice/status'));
  answer = { status: 404, body: null };
  assert.equal((await post({ text: 'Hello', lang: 'en-US' })).status, 409);
  assert.equal((await (await fetch(`${base}/api/speech/voice/status`)).json()).reason, 'home_older');
  answer = Object.assign(new Error('offline'), { code: 'LEARN_HOME_OFFLINE', statusCode: 503 });
  assert.equal((await post({ text: 'Hello', lang: 'en-US' })).status, 503);
  assert.equal((await (await fetch(`${base}/api/speech/voice/status`)).json()).reason, 'offline');
});

test('every message of the route has a Chinese translation', () => {
  const dictionary = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n-zh-server.js'), 'utf8');
  const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'speech-voice.js'), 'utf8');
  const messages = [...source.matchAll(/const (?:OFFLINE|HOME_OLDER|UNAVAILABLE) = '([^']+)'/g)].map(match => match[1]);
  assert.equal(messages.length, 3);
  const provider = fs.readFileSync(path.join(__dirname, '..', 'services', 'tencent-tts.js'), 'utf8');
  const tencent = [...provider.matchAll(/(?:speechError|account\('[a-z-]+', )\(?'([^']{12,})'/g)].map(match => match[1]);
  assert.ok(new Set(tencent).size >= 10, tencent.join(' | '));
  for (const message of [...messages, ...tencent, NO_KEY, CHINESE_NEEDS_BEIJING, NO_CLOUD_KEY, 'Unknown language', 'Unknown voice provider', 'Too many readings, try again in a minute']) {
    assert.ok(dictionary.includes(JSON.stringify(message)), `missing Chinese text for: ${message}`);
  }
});
