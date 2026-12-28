// Tencent Cloud Text To Speech as the preferred provider of the reading entry ("Reading for T-Attention" in docs/design/learn-english-voice.md;
// services/tencent-tts.js, services/learn-speech.js read). Tencent Cloud is never called: a stand-in HTTP server answers, and the keys are made-up
// strings.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createLearnSpeech } = require('../services/learn-speech');
const { createSpeechVoiceRouter } = require('../routes/speech-voice');
const { splitText, signedHeaders, VOICES, NO_KEY } = require('../services/tencent-tts');
const { parseWav, wavHeader } = require('../services/learn-listen-audio');

const SECRET_ID = 'AKIDtencentTestIdNeverShown';
const SECRET_KEY = 'tencent-test-SECRET-KEY-never-shown';
const BAILIAN_KEY = 'sk-bailian-test-SECRET';
const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
// 100 samples of 16-bit mono.
const tone = () => Buffer.concat([wavHeader({ channels: 1, sampleRate: 16000, bits: 16, blockAlign: 2 }, 200), Buffer.alloc(200, 1)]);

// A stand-in for tts.tencentcloudapi.com: it checks the signature itself, and answers `refuse` (an error code, or { status }) when set.
async function standIn(t) {
  const state = { calls: [], refuse: null };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const match = /^TC3-HMAC-SHA256 Credential=([^/]+)\/(\d{4}-\d\d-\d\d)\/tts\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=([0-9a-f]{64})$/.exec(req.headers.authorization || '');
      const timestamp = req.headers['x-tc-timestamp'];
      let signed = false;
      if (match) {
        const canonical = `POST\n/\n\ncontent-type:${req.headers['content-type']}\nhost:${req.headers.host}\nx-tc-action:texttovoice\n\ncontent-type;host;x-tc-action\n${sha256(raw)}`;
        const toSign = `TC3-HMAC-SHA256\n${timestamp}\n${match[2]}/tts/tc3_request\n${sha256(canonical)}`;
        const key = hmac(hmac(hmac(`TC3${SECRET_KEY}`, match[2]), 'tts'), 'tc3_request');
        signed = match[1] === SECRET_ID && hmac(key, toSign).toString('hex') === match[3] && match[2] === new Date(timestamp * 1000).toISOString().slice(0, 10);
      }
      state.calls.push({ body: JSON.parse(raw), headers: req.headers, signed });
      if (state.refuse && state.refuse.status) { res.writeHead(state.refuse.status); return res.end('nope'); }
      const code = signed ? state.refuse : 'AuthFailure.SignatureFailure';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Response: code ? { Error: { Code: code, Message: `SECRET-WORDS ${code}` }, RequestId: 'r' } : { Audio: tone().toString('base64'), RequestId: 'r' } }));
    });
  });
  server.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  state.url = `http://127.0.0.1:${server.address().port}`;
  return state;
}
// Bailian as a fake that answers base64 audio; only the Tencent calls go to the stand-in over HTTP.
async function make(t, { tencent = true, bailian = true, bailianFails = false, region = 'beijing' } = {}) {
  const server = await standIn(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tencent-tts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logs = [];
  const bailianCalls = [];
  const fetchImpl = async (url, init) => {
    if (url.startsWith(server.url)) return fetch(url, init);
    bailianCalls.push(JSON.parse(init.body));
    if (bailianFails) return { status: 401, json: async () => ({}) };
    return { status: 200, json: async () => ({ output: { audio: { data: tone().toString('base64') } } }) };
  };
  const speech = createLearnSpeech({
    keys: { bailian: () => (bailian ? { apiKey: BAILIAN_KEY, workspace: 'llm-abc' } : null), view: () => ({ has_key: bailian, workspace: bailian ? 'llm-abc' : '' }) },
    tencentKeys: () => (tencent ? { secretId: SECRET_ID, secretKey: SECRET_KEY, bucket: '' } : null), tencentEndpoint: server.url,
    dir: path.join(root, 'learn-speech'), fetchImpl, wait: async () => {}, regionOf: () => region,
    log: { warn: message => logs.push(message), info: message => logs.push(message) },
  });
  return { speech, server, logs, bailianCalls };
}
const clean = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of [SECRET_ID, SECRET_KEY, BAILIAN_KEY, 'SECRET-WORDS']) assert.ok(!text.includes(secret), secret);
};

test('Tencent reads first: a signed TextToVoice request with the default voice, slow as speed -1', async t => {
  const { speech, server, bailianCalls } = await make(t);
  const out = await speech.read('me', { text: 'Done, merged.', lang: 'zh-CN' });
  assert.deepEqual([out.provider, out.fallback], ['tencent', null]);
  assert.equal(parseWav(out.audio).pcm.length, 200);
  const [call] = server.calls;
  assert.equal(call.signed, true);
  assert.deepEqual([call.headers['x-tc-action'], call.headers['x-tc-version'], call.headers['content-type']], ['TextToVoice', '2019-08-23', 'application/json; charset=utf-8']);
  const { SessionId, ...body } = call.body;
  assert.match(SessionId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(body, { Text: 'Done, merged.', VoiceType: 101027, Codec: 'wav', SampleRate: 16000, Speed: 0, PrimaryLanguage: 1, ModelType: 1 });
  await speech.read('me', { text: 'Done.', lang: 'en-US', speed: 'slow', voice: '501009' });
  const english = server.calls[1].body;
  assert.deepEqual([english.VoiceType, english.SampleRate, english.Speed, english.PrimaryLanguage], [501009, 24000, -1, 2]);
  assert.equal(bailianCalls.length, 0);
  // Cached.
  await speech.read('me', { text: 'Done, merged.', lang: 'zh-CN' });
  assert.equal(server.calls.length, 2);
  // The signature follows the date in UTC.
  assert.match(signedHeaders({ secretId: 'a', secretKey: 'b', host: 'h', payload: '{}', timestamp: 1551113065 }).Authorization, /a\/2019-02-25\/tts\/tc3_request/);
});

test('a long text is cut at sentence ends, read in parts and joined into one WAV', async t => {
  const chinese = `${'\u5b57'.repeat(99)}\u3002${'\u8bcd'.repeat(99)}\uff01${'\u53e5'.repeat(200)}`;
  const parts = splitText(chinese, 150);
  assert.deepEqual(parts.map(part => part.length), [100, 100, 150, 50]);
  assert.equal(parts.join(''), chinese);
  assert.deepEqual(splitText('One. Two is here. v2.5 stays whole.', 20), ['One. Two is here.', 'v2.5 stays whole.']);
  assert.deepEqual(splitText('alpha beta, gamma delta', 14), ['alpha beta,', 'gamma delta']);
  const { speech, server } = await make(t);
  const { audio } = await speech.read('me', { text: chinese, lang: 'zh-CN' });
  assert.equal(server.calls.length, 4);
  assert.deepEqual(server.calls.map(call => call.body.Text).sort(), [...parts].sort());
  assert.ok(server.calls.every(call => call.signed));
  // Four parts of 200 bytes and three pauses of 150 ms (4800 bytes).
  const wav = parseWav(audio);
  assert.equal(wav.pcm.length, 4 * 200 + 3 * 4800);
  assert.equal(audio.length, 44 + wav.pcm.length);
  assert.equal(audio.readUInt32LE(4), audio.length - 8);
  assert.equal(audio.readUInt32LE(40), wav.pcm.length);
});

test('a long text counts once against the rate guard', async t => {
  const { speech } = await make(t);
  for (let i = 0; i < 29; i += 1) await speech.read('me', { text: `Line ${i}.`, lang: 'en-US' });
  await speech.read('me', { text: `${'\u5b57'.repeat(149)}\u3002${'\u8bcd'.repeat(149)}`, lang: 'zh-CN' });
  await assert.rejects(speech.read('me', { text: 'One more.', lang: 'en-US' }), { statusCode: 429 });
});

test('an account refusal falls back to Bailian with its default voice; the answer says why', async t => {
  const cases = [['AuthFailure.SignatureFailure', 'key'], ['UnsupportedOperation.ServerNotOpen', 'not-enabled'], ['UnsupportedOperation.PkgExhausted', 'quota'], ['UnsupportedOperation.AccountArrears', 'arrears']];
  const { speech, server, bailianCalls, logs } = await make(t);
  for (const [code, word] of cases) {
    server.refuse = code;
    const out = await speech.read('me', { text: `Case ${word}.`, lang: 'zh-CN', voice: '101001' });
    assert.deepEqual([out.provider, out.fallback], ['bailian', word]);
  }
  assert.equal(bailianCalls.at(-1).input.voice, 'loongbella_v3.1');
  clean(logs);
});

test('a named provider never falls back, and a text error, a busy answer or an outage does not either', async t => {
  const { speech, server, bailianCalls, logs } = await make(t);
  const refused = async (code, status, body = {}) => {
    server.refuse = code;
    await assert.rejects(speech.read('me', { text: `Words ${status} ${JSON.stringify(body)} ${typeof code === 'string' ? code : code.status}.`, lang: 'zh-CN', ...body }), error => {
      assert.equal(error.statusCode, status);
      clean(error.message);
      return true;
    });
  };
  await refused('UnsupportedOperation.ServerNotOpen', 409, { provider: 'tencent' });
  await refused('UnsupportedOperation.NoFreeAccount', 402, { provider: 'tencent' });
  await refused('UnsupportedOperation.TextTooLong', 422);
  await refused('InvalidParameterValue.VoiceType', 422);
  await refused('LimitExceeded.AccessLimit', 503);
  await refused({ status: 500 }, 503);
  await refused('SomethingElse', 502);
  assert.equal(bailianCalls.length, 0);
  // Busy is tried once more.
  const before = server.calls.length;
  await refused('InternalError.InternalError', 503);
  assert.equal(server.calls.length, before + 2);
  clean(logs);
});

test('no fallback when Bailian is not ready or cannot read it: Tencent\'s own reason is said', async t => {
  const none = await make(t, { bailian: false });
  none.server.refuse = 'UnsupportedOperation.ServerNotOpen';
  await assert.rejects(none.speech.read('me', { text: 'Hi.', lang: 'zh-CN' }), { statusCode: 409, message: /not turned on/ });
  const singapore = await make(t, { region: 'singapore' });
  singapore.server.refuse = 'UnsupportedOperation.PkgExhausted';
  await assert.rejects(singapore.speech.read('me', { text: 'Hi.', lang: 'zh-CN' }), { statusCode: 402 });
  assert.equal(singapore.bailianCalls.length, 0);
  const failing = await make(t, { bailianFails: true });
  failing.server.refuse = 'UnsupportedOperation.PkgExhausted';
  await assert.rejects(failing.speech.read('me', { text: 'Hi.', lang: 'zh-CN' }), { statusCode: 402 });
});

test('a named provider reads with its own voices only; no Tencent key is said where to enter it', async t => {
  const { speech, server, bailianCalls } = await make(t);
  const out = await speech.read('me', { text: 'Hi.', lang: 'zh-CN', provider: 'bailian' });
  assert.equal(out.provider, 'bailian');
  assert.equal(server.calls.length, 0);
  assert.equal(bailianCalls.length, 1);
  await assert.rejects(speech.read('me', { text: 'Hi.', lang: 'zh-CN', voice: 'loongbella_v3.1' }), { statusCode: 400, message: 'Unknown voice' });
  await assert.rejects(speech.read('me', { text: 'Hi.', lang: 'zh-CN', provider: 'bailian', voice: '101027' }), { statusCode: 400 });
  await assert.rejects(speech.read('me', { text: 'Hi.', lang: 'zh-CN', provider: 'other' }), { statusCode: 400, message: 'Unknown voice provider' });
  const without = await make(t, { tencent: false });
  await assert.rejects(without.speech.read('me', { text: 'Hi.', lang: 'zh-CN', provider: 'tencent' }), { statusCode: 409, message: NO_KEY });
  assert.equal((await without.speech.read('me', { text: 'Hi.', lang: 'zh-CN' })).provider, 'bailian');
});

test('the status with both keys: Tencent reads, both providers listed with named voices, no key anywhere', async t => {
  const { speech } = await make(t);
  const status = speech.voiceStatus('me');
  assert.deepEqual([status.ready, status.reason, status.has_key, status.provider], [true, null, true, 'tencent']);
  assert.deepEqual(Object.keys(status.providers), ['tencent', 'bailian']);
  assert.deepEqual(status.languages, status.providers.tencent.languages);
  assert.equal(status.languages['zh-CN'].default, '101027');
  assert.deepEqual(status.languages['zh-CN'].voices[0], { id: '101027', name: 'Zhimei', gender: 'female', kind: 'premium' });
  assert.equal(status.languages['zh-CN'].voices.length, VOICES['zh-CN'].voices.length);
  assert.equal(status.languages['en-US'].default, '101050');
  clean(status);
});

test('the route says who read and why it was not Tencent; its errors and logs hold no key', async t => {
  const { speech, server } = await make(t);
  const app = express();
  app.use('/api/speech/voice', createSpeechVoiceRouter({
    speech: () => speech, sync: null, main: null, requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); },
  }));
  const listening = app.listen(0);
  t.after(() => listening.close());
  await new Promise(resolve => listening.once('listening', resolve));
  const base = `http://127.0.0.1:${listening.address().port}`;
  const post = body => fetch(`${base}/api/speech/voice/read`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
  const ok = await post({ text: 'Hi.', lang: 'zh-CN' });
  assert.deepEqual([ok.status, ok.headers.get('x-voice-provider'), ok.headers.get('x-voice-fallback')], [200, 'tencent', null]);
  server.refuse = 'UnsupportedOperation.ServerNotOpen';
  const fell = await post({ text: 'Again.', lang: 'zh-CN' });
  assert.deepEqual([fell.status, fell.headers.get('x-voice-provider'), fell.headers.get('x-voice-fallback')], [200, 'bailian', 'not-enabled']);
  const refused = await post({ text: 'Third.', lang: 'zh-CN', provider: 'tencent' });
  assert.equal(refused.status, 409);
  clean(await refused.text());
});
