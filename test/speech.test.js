// Voice input: the server only stores the configuration and mints a short-lived token (no audio passes through it); the browser module resamples the microphone and talks the Alibaba real-time protocol itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { createSpeech } = require('../services/speech');
const { createSpeechRouter } = require('../routes/speech');
const VoiceInput = require('../public/js/voice-input');

const SECRET = 'speech-test-secret-speech-test-secret';
const makeDb = () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
};
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function setup(responder = () => reply(200, { token: 'st-temp', expires_at: 1 }), env = {}) {
  const calls = [];
  const db = makeDb();
  const service = createSpeech({ db, sessionSecret: SECRET, env, fetchImpl: async (url, options) => { calls.push({ url, options }); return responder(calls.length); } });
  return { db, service, calls };
}

test('The API key is encrypted when saving, and reading the configuration does not return it', () => {
  const { db, service } = setup();
  const saved = service.saveConfig('owner', { apiKey: 'sk-secret-123' });
  assert.equal(saved.hasApiKey, true);
  assert.equal(saved.keySource, 'saved');
  assert.equal(JSON.stringify(saved).includes('sk-secret-123'), false);
  assert.equal(JSON.stringify(service.getConfig('owner')).includes('sk-secret-123'), false);
  assert.equal(db.prepare('SELECT value FROM system_state').get().value.includes('sk-secret-123'), false, 'stored encrypted');
  assert.equal(service.saveConfig('owner', { region: 'singapore' }).hasApiKey, true, 'an empty key keeps the saved key');
  assert.equal(service.getConfig('other').hasApiKey, false, 'config is per user');
  // Removing the voice settings does not remove the Bailian key (it is kept once, for Learn too): voice input is off again, the key is still there.
  const cleared = service.clearConfig('owner');
  assert.deepEqual([cleared.enabled, cleared.has_key, cleared.key_from], [false, true, 'bailian']);
  assert.equal(service.isConfigured('owner'), false);
});

test('The configuration echoes the address that is really in effect, and a blank endpoint keeps the region default', () => {
  const { service } = setup();
  const beijing = service.saveConfig('o', { apiKey: 'k' });
  assert.equal(beijing.region, 'beijing');
  assert.equal(beijing.endpoint, '');
  assert.equal(beijing.effectiveEndpoint, 'wss://dashscope.aliyuncs.com/api-ws/v1/inference');
  const singapore = service.saveConfig('o', { region: 'singapore' });
  assert.equal(singapore.effectiveEndpoint, 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference');
  const custom = service.saveConfig('o', { endpoint: 'wss://ws-1.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference/' });
  assert.equal(custom.endpoint, 'wss://ws-1.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');
  assert.equal(service.saveConfig('o', { endpoint: '' }).effectiveEndpoint, singapore.effectiveEndpoint, 'clearing the endpoint restores the default');
});

test('Unsafe endpoints, unknown regions and a missing key are rejected', () => {
  const { service } = setup();
  assert.throws(() => service.saveConfig('o', { apiKey: 'k', endpoint: 'ws://x.com/a' }), /wss/);
  assert.throws(() => service.saveConfig('o', { apiKey: 'k', endpoint: 'wss://u:p@x.com/a' }), /wss/);
  assert.throws(() => service.saveConfig('o', { apiKey: 'k', endpoint: 'wss://x.com/a?k=1' }), /wss/);
  assert.throws(() => service.saveConfig('o', { apiKey: 'k', region: 'mars' }), /region/);
  assert.throws(() => service.saveConfig('o', { apiKey: 'k', language: 'xx' }), /language/);
  assert.throws(() => service.saveConfig('o', { apiKey: 'k', model: 'bad model!' }), /model/);
  assert.throws(() => service.saveConfig('o', {}), /API key/);
});

test('The token comes from the region endpoint with the real key, and only the token is returned to the browser', async () => {
  const { service, calls } = setup();
  service.saveConfig('o', { apiKey: 'sk-real', region: 'singapore', language: 'en' });
  const grant = await service.createToken('o');
  assert.deepEqual(grant, { url: 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference', token: 'st-temp', model: 'fun-asr-realtime', language: 'en' });
  assert.equal(JSON.stringify(grant).includes('sk-real'), false);
  assert.equal(calls[0].url, 'https://dashscope-intl.aliyuncs.com/api/v1/tokens?expire_in_seconds=60');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-real');
});

test('DASHSCOPE_API_KEY from the environment is used until a key is saved, and a saved key overrides it', async () => {
  const { service, calls } = setup(undefined, { DASHSCOPE_API_KEY: 'sk-env' });
  assert.equal(service.getConfig('o').keySource, 'environment');
  assert.equal(service.getConfig('o').hasApiKey, false);
  await service.createToken('o');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-env');
  service.saveConfig('o', { apiKey: 'sk-saved' });
  await service.createToken('o');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer sk-saved');
});

test('Without any key the token request says it is not configured and Alibaba is not called', async () => {
  const { service, calls } = setup();
  await assert.rejects(service.createToken('o'), error => error.statusCode === 409 && /not configured/.test(error.message));
  assert.equal(calls.length, 0);
});

test('Token errors become readable messages', async () => {
  for (const [status, pattern] of [[401, /invalid or lacks permission/], [403, /invalid or lacks permission/], [429, /rate limit/], [500, /HTTP 500/]]) {
    const { service } = setup(() => reply(status, {}));
    service.saveConfig('o', { apiKey: 'k' });
    await assert.rejects(service.createToken('o'), pattern);
  }
  const empty = setup(() => reply(200, {}));
  empty.service.saveConfig('o', { apiKey: 'k' });
  await assert.rejects(empty.service.createToken('o'), /no token/);
  const down = setup(() => { throw new Error('ECONNREFUSED'); });
  down.service.saveConfig('o', { apiKey: 'k' });
  await assert.rejects(down.service.createToken('o'), /Cannot reach/);
});

test('HTTP routes: config and token, with no real key in any response', async () => {
  const { service } = setup();
  const app = express();
  app.use('/api/speech', createSpeechRouter({ service, requireAuth: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/speech`;
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
  try {
    const put = await fetch(`${base}/config`, { method: 'PUT', headers, body: JSON.stringify({ apiKey: 'sk-http' }) });
    assert.equal(put.status, 200);
    assert.equal((await put.text()).includes('sk-http'), false);
    const token = await fetch(`${base}/token`, { method: 'POST', headers, body: '{}' });
    assert.equal(token.status, 200);
    assert.equal(token.headers.get('cache-control'), 'no-store');
    const body = await token.json();
    assert.equal(body.token, 'st-temp');
    assert.equal(JSON.stringify(body).includes('sk-http'), false);
    assert.equal((await fetch(`${base}/config`, { method: 'PUT', headers, body: JSON.stringify({ apiKey: 'k', endpoint: 'http://x.com' }) })).status, 400);
    assert.equal((await fetch(`${base}/token`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).status, 403, 'needs same-origin proof');
    await fetch(`${base}/config`, { method: 'DELETE', headers });
    assert.equal((await fetch(`${base}/token`, { method: 'POST', headers, body: '{}' })).status, 409, 'not configured after deleting');
  } finally { server.close(); }
});

// ── Browser module ──

test('The resampler turns 48 kHz float audio into 16 kHz 16-bit samples, also when the audio arrives in small blocks', () => {
  const tone = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 20));
  const whole = VoiceInput.createResampler(48000).push(tone);
  assert.ok(Math.abs(whole.length - 1600) <= 1, `got ${whole.length} samples`);
  const resampler = VoiceInput.createResampler(48000);
  const parts = [];
  for (let i = 0; i < tone.length; i += 128) parts.push(...resampler.push(tone.subarray(i, i + 128)));
  assert.ok(Math.abs(parts.length - whole.length) <= 1, 'blocks give the same amount of audio');
  assert.deepEqual(parts.slice(0, 100), [...whole.slice(0, 100)], 'and the same samples');
  const loud = VoiceInput.createResampler(16000).push(Float32Array.from([2, -2, 2, -2]));
  assert.deepEqual([...loud], [32767, -32768, 32767], 'values are clipped to 16 bits');
});

test('compose keeps the text that was in the box before recording', () => {
  assert.equal(VoiceInput.compose('Fix ', 'the test. ', 'then run'), 'Fix the test. then run');
});

test('follow keeps the recognized segment in place while the person types around it', () => {
  const { follow } = VoiceInput;
  // "Fix |" + segment "the test" + " now": typing before the segment moves it, after it changes nothing.
  assert.deepEqual(follow('Fix the test now', 'Please fix the test now', 4, 8), { start: 11, length: 8, inside: false }, 'an edit before it moves it');
  assert.deepEqual(follow('Fix the test now', 'Fix the test now!', 4, 8), { start: 4, length: 8, inside: false }, 'an edit after it changes nothing');
  assert.deepEqual(follow('Fix the test', 'Fix the test.', 4, 8), { start: 4, length: 8, inside: false }, 'typing right after it');
  assert.deepEqual(follow('ab', 'axb', 1, 0), { start: 2, length: 0, inside: false }, 'typing at the caret of an empty segment goes before the speech');
  assert.deepEqual(follow('Fix the test now', 'Fix the best now', 4, 8), { start: 12, length: 0, inside: true }, 'an edit inside it makes it the person\'s text');
  assert.deepEqual(follow('same', 'same', 1, 2), { start: 1, length: 2, inside: false });
});

test('Text typed while the microphone records is kept; the speech goes in at the caret', async () => {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const handlers = {};
  const button = { addEventListener: (type, fn) => { handlers[type] = fn; }, classList: { toggle() {} }, setAttribute() {} };
  const textarea = { value: '', selectionStart: 0, selectionEnd: 0, dispatchEvent() {}, focus() {},
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
  class FakeContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const sandbox = {
    document: { getElementById: () => null, activeElement: textarea },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) }),
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; } connect() {} disconnect() {} },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
    crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout,
    notify() {},
  };
  sandbox.window = sandbox;
  sandbox.AudioContext = FakeContext;
  vm.runInNewContext(source, sandbox);
  const controller = sandbox.VoiceInput.attach({ textarea, button });
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const type = (text, at = textarea.selectionEnd) => { // what a keyboard does: insert at the caret, caret after it
    textarea.value = textarea.value.slice(0, at) + text + textarea.value.slice(at);
    textarea.selectionStart = textarea.selectionEnd = at + text.length;
  };
  const say = (socket, text, id, final) => socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text, sentence_id: id, sentence_end: final } } } });

  // The box holds "Fix  please" with the caret after "Fix ": the speech goes there, not at the end.
  textarea.value = 'Fix  please';
  textarea.selectionStart = textarea.selectionEnd = 4;
  void controller.start();
  await ticks();
  const socket = FakeSocket.last;
  socket.onopen();
  socket.receive(header('task-started'));
  say(socket, 'the', 1, false);
  assert.equal(textarea.value, 'Fix the please');
  // The person types at the end while still speaking: the next update keeps it.
  type('!', textarea.value.length);
  say(socket, 'the test', 1, true);
  assert.equal(textarea.value, 'Fix the test please!', 'typed text survives the update');
  assert.equal(textarea.selectionEnd, textarea.value.length, 'the caret stays after what was typed');
  // Typing before the segment moves it.
  type('Now: ', 0);
  say(socket, ' and run', 2, false);
  assert.equal(textarea.value, 'Now: Fix the test and run please!');
  assert.equal(textarea.selectionEnd, 5, 'the caret stays where the person types');
  // An edit inside the segment: the text so far is the person's; the rest of that sentence is not written twice.
  textarea.value = textarea.value.replace('test', 'TEST');
  textarea.selectionStart = textarea.selectionEnd = textarea.value.indexOf('TEST') + 4;
  say(socket, ' and run it', 2, true);
  assert.equal(textarea.value, 'Now: Fix the TEST and run it please!');
  controller.stop();
  socket.receive(header('task-finished'));
  await ticks();
  assert.equal(textarea.value, 'Now: Fix the TEST and run it please!');

  // Cancel throws away only the speech of that recording.
  textarea.value = 'keep';
  textarea.selectionStart = textarea.selectionEnd = 4;
  void controller.start();
  await ticks();
  const second = FakeSocket.last;
  second.onopen();
  second.receive(header('task-started'));
  say(second, ' spoken', 1, false);
  type(' typed', textarea.value.length);
  controller.cancel();
  assert.equal(textarea.value, 'keep typed', 'cancel removes the speech and keeps the typing');
});

class FakeSocket {
  constructor(url) { this.url = url; this.sent = []; FakeSocket.last = this; }
  send(data) { this.sent.push(data); }
  close() { this.closed = true; }
  receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
}
const header = (event, extra = {}) => ({ header: { event, task_id: 't', ...extra }, payload: {} });

function recognizer(overrides = {}) {
  const log = { ready: 0, results: [], done: 0, errors: [] };
  const instance = VoiceInput.createRecognizer({
    url: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference', token: 'st-a b', model: 'fun-asr-realtime', language: 'zh', WebSocketImpl: FakeSocket, ...overrides,
    callbacks: { onReady: () => { log.ready += 1; }, onResult: r => log.results.push(r), onDone: () => { log.done += 1; }, onError: m => log.errors.push(m) },
  });
  return { instance, log, socket: FakeSocket.last };
}

test('The browser connects with the token in the URL, starts the task, buffers audio until task-started, then finishes cleanly', () => {
  const { instance, log, socket } = recognizer();
  assert.equal(socket.url, 'wss://dashscope.aliyuncs.com/api-ws/v1/inference?api_key=st-a%20b');
  instance.sendAudio(new ArrayBuffer(3200)); // before the connection is open
  socket.onopen();
  const run = JSON.parse(socket.sent[0]);
  assert.equal(run.header.action, 'run-task');
  assert.equal(run.header.streaming, 'duplex');
  assert.equal(run.payload.model, 'fun-asr-realtime');
  assert.deepEqual(run.payload.parameters, { format: 'pcm', sample_rate: 16000, language_hints: ['zh'] });
  assert.equal(socket.sent.length, 1, 'no audio before task-started');
  socket.receive(header('task-started'));
  assert.equal(log.ready, 1);
  assert.equal(socket.sent.length, 2, 'buffered audio is flushed');
  instance.sendAudio(new ArrayBuffer(3200));
  assert.equal(socket.sent.length, 3);
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'Hello', sentence_id: 1, sentence_end: false } } } });
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: '', sentence_id: 0, heartbeat: true, sentence_end: false } } } });
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'Hello.', sentence_id: 1, sentence_end: true } } } });
  assert.deepEqual(log.results, [{ text: 'Hello', sentenceId: 1, final: false }, { text: 'Hello.', sentenceId: 1, final: true }], 'heartbeats are ignored');
  instance.finish();
  const finish = JSON.parse(socket.sent.at(-1));
  assert.equal(finish.header.action, 'finish-task');
  assert.equal(finish.header.task_id, run.header.task_id, 'the same task id');
  socket.receive(header('task-finished'));
  assert.equal(log.done, 1);
  assert.equal(socket.closed, true);
  assert.deepEqual(log.errors, []);
});

test('Finishing before task-started waits for it, then sends finish-task after the buffered audio', () => {
  const { instance, socket } = recognizer({ language: '' });
  socket.onopen();
  assert.equal(JSON.parse(socket.sent[0]).payload.parameters.language_hints, undefined, 'auto detect sends no language hint');
  instance.sendAudio(new ArrayBuffer(100));
  instance.finish();
  assert.equal(socket.sent.length, 1);
  socket.receive(header('task-started'));
  assert.equal(socket.sent[1].byteLength, 100);
  assert.equal(JSON.parse(socket.sent[2]).header.action, 'finish-task');
});

test('A failed task and a dropped connection are reported once', () => {
  const failed = recognizer();
  failed.socket.onopen();
  failed.socket.receive(header('task-failed', { error_code: 'CLIENT_ERROR', error_message: 'request timeout after 23 seconds.' }));
  failed.socket.onclose();
  assert.deepEqual(failed.log.errors, ['Speech recognition failed: request timeout after 23 seconds.']);
  const refused = recognizer();
  refused.socket.onerror();
  refused.socket.onclose();
  assert.equal(refused.log.errors.length, 1);
  assert.match(refused.log.errors[0], /Cannot reach/);
  const closed = recognizer();
  closed.instance.close();
  closed.socket.onclose();
  assert.deepEqual(closed.log.errors, [], 'closing it yourself is not an error');
});

test('Recording starts on a page that has no API helper or Modal (the page has no shared API helper)', async () => {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const notices = [];
  const fetches = [];
  const handlers = {};
  const classes = new Set();
  const button = { addEventListener: (type, fn) => { handlers[type] = fn; }, classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }, setAttribute() {} };
  const textarea = { value: '', dispatchEvent() {}, focus() {} };
  const elements = { 'h5-translate-input': textarea, 'h5-voice': button };
  const links = [];
  const filters = [];
  const constraints = [];
  class FakeContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect: target => links.push(['source', target.kind || 'node']) }; }
    createBiquadFilter() { const filter = { kind: 'filter', type: '', frequency: {}, connect: target => links.push(['filter', target === workletNode ? 'node' : 'other']) }; filters.push(filter); return filter; }
  }
  let workletNode = null;
  const sandbox = {
    document: { getElementById: id => elements[id] || null },
    navigator: { mediaDevices: { getUserMedia: async options => { constraints.push(options); return { getTracks: () => [] }; } } },
    fetch: async (url, options) => { fetches.push({ url, options }); return { ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/api-ws/v1/inference', token: 'st-1', model: 'fun-asr-realtime', language: 'zh' }) }; },
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; workletNode = this; } connect() {} disconnect() {} },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
    crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout,
    notify: (message, type) => notices.push([message, type]),
  };
  sandbox.window = sandbox;
  sandbox.AudioContext = FakeContext;
  vm.runInNewContext(source, sandbox);
  assert.equal(typeof handlers.pointerdown, 'function', 'the microphone button starts at the press');
  handlers.pointerdown({ button: 0, pointerId: 1 });
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, [], 'no error notice');
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].url, '/api/speech/token');
  assert.equal(fetches[0].options.method, 'POST');
  assert.equal(fetches[0].options.headers['X-Requested-With'], 'XMLHttpRequest', 'same-origin proof for the server');
  const socket = FakeSocket.last;
  assert.equal(socket.url, 'wss://speech.example/api-ws/v1/inference?api_key=st-1');
  assert.deepEqual([constraints[0].audio.echoCancellation, constraints[0].audio.noiseSuppression, constraints[0].audio.autoGainControl], [true, true, true], 'the browser cleans the microphone first');
  assert.deepEqual([filters.length, filters[0].type, filters[0].frequency.value], [1, 'highpass', 100], 'a high-pass filter takes out rumble');
  assert.deepEqual(links, [['source', 'filter'], ['filter', 'node']], 'microphone -> high-pass filter -> capture');
  socket.onopen();
  socket.receive(header('task-started'));
  assert.deepEqual([classes.has('starting'), classes.has('listening')], [true, false], 'the service is ready but the microphone is not live yet: not the recording look');
  workletNode.port.onmessage({ data: new Float32Array(128) });
  assert.deepEqual([classes.has('starting'), classes.has('listening')], [false, true], 'the first block of the microphone is the cue to speak');
  handlers.click({ detail: 1 }); // the click of the press that started it says nothing new
  assert.equal(classes.has('listening'), true);
  handlers.click({ detail: 1 }); // the next click stops the recognition
  assert.equal(JSON.parse(socket.sent.at(-1)).header.action, 'finish-task');
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'done.', sentence_id: 1, sentence_end: true } } } });
  socket.receive(header('task-finished'));
  assert.equal(textarea.value, 'done.');
  assert.equal(classes.has('listening'), false);
});

// The page's shell takes the presses of the session's microphone (scripts/h5-shell/voice-hold.mjs: hold to talk with the choice bubbles). voice-input.js
// offers each press as the event `voice-press` and leaves a taken one alone; the controller does the rest.
function pressHarness(extra = {}) {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const handlers = {};
  const classes = new Set();
  const listeners = {};
  const state = { take: false, offered: [] };
  const button = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); handlers[type] = event => listeners[type].forEach(listener => listener(event)); },
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }, setAttribute() {},
    // Like the DOM: false when a listener called preventDefault.
    dispatchEvent(event) {
      if (event.type !== 'voice-press') return true;
      state.offered.push(event.detail.event);
      return !state.take;
    },
  };
  const textarea = { value: '', dispatchEvent() {}, focus() {} };
  class FakeContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const sandbox = {
    document: { getElementById: () => null },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) }),
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; } connect() {} disconnect() {} },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout,
    notify() {},
    ...extra,
  };
  sandbox.window = sandbox;
  sandbox.AudioContext = FakeContext;
  vm.runInNewContext(source, sandbox);
  const control = sandbox.VoiceInput.attach({ textarea, button, refocus: false });
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  return { handlers, classes, state, button, textarea, control, ticks, sandbox };
}

test('Other sound is held back while the microphone records, in the Android app only', async () => {
  const told = [];
  const listeners = {};
  const doc = { hidden: false, getElementById: () => null, addEventListener: (type, fn) => { listeners[type] = fn; } };
  const h = pressHarness({ document: doc, tagentMic: { postMessage: text => told.push(text) }, addEventListener() {} });
  const show = hidden => { doc.hidden = hidden; listeners.visibilitychange(); };

  // From the press on, and given back once however the recording ends.
  for (const end of [() => h.control.stop(), () => h.control.cancel()]) {
    told.length = 0;
    void h.control.start();
    assert.deepEqual(told, ['hold'], 'asked at the press, before the microphone is live');
    await h.ticks();
    end();
    assert.deepEqual(told, ['hold', 'release']);
    h.control.cancel();
    await h.ticks();
    assert.deepEqual(told, ['hold', 'release']);
  }

  // A conversation holds over several recordings; a hidden page holds nothing.
  told.length = 0;
  const release = h.sandbox.VoiceInput.holdSound();
  for (let turn = 0; turn < 2; turn += 1) {
    void h.control.start();
    await h.ticks();
    h.control.cancel();
  }
  assert.deepEqual(told, ['hold'], 'not given back between turns');
  show(true);
  assert.deepEqual(told, ['hold', 'release']);
  show(false);
  assert.deepEqual(told, ['hold', 'release', 'hold']);
  release();
  release();
  assert.deepEqual(told, ['hold', 'release', 'hold', 'release']);

  // A browser has no listener: nothing happens, and recording still works.
  const plain = pressHarness();
  void plain.control.start();
  await plain.ticks();
  plain.control.cancel();
  plain.sandbox.VoiceInput.holdSound()();
});

test('A press is offered first: taken, the button does nothing for it and its click; not taken, it starts and its click says nothing new', async () => {
  const h = pressHarness();
  assert.equal(h.button.voiceInput, h.control, 'the controller is on the button');
  // Taken over: nothing starts by itself, the pointer's click is ignored, the keyboard still toggles.
  h.state.take = true;
  const press = { button: 0, pointerId: 1 };
  h.handlers.pointerdown(press);
  assert.deepEqual(h.state.offered, [press], 'the pointerdown itself is handed over');
  assert.equal(h.control.state, 'idle');
  h.handlers.click({ detail: 1 });
  assert.equal(h.control.state, 'idle', 'the click of a taken press starts nothing');
  h.handlers.click({ detail: 0 }); // keyboard
  assert.equal(h.classes.has('starting'), true);
  h.handlers.click({ detail: 0 });
  assert.equal(h.classes.has('starting'), false);
  // A press with another button is not offered.
  h.handlers.pointerdown({ button: 2, pointerId: 1 });
  assert.equal(h.state.offered.length, 1);
  // Not taken: click to start, click to stop, from the press on.
  h.state.take = false;
  h.handlers.pointerdown({ button: 0, pointerId: 2 });
  assert.equal(h.classes.has('starting'), true, 'pressing starts at once');
  h.handlers.click({ detail: 1 });
  assert.equal(h.classes.has('starting'), true, 'the click of that press changes nothing');
  h.handlers.click({ detail: 1 });
  assert.equal(h.classes.has('starting'), false, 'the next click stops');
  await h.ticks();
});

test('The controller of a taken press: finish keeps the text and says so, cancel drops it, stop keeps it', async () => {
  const h = pressHarness();
  h.state.take = true;
  const speak = async () => {
    h.textarea.value = '';
    h.handlers.pointerdown({ button: 0, pointerId: 1 });
    void h.control.start(); // what the shell does inside the press
    await h.ticks();
    const socket = FakeSocket.last;
    socket.onopen();
    socket.receive(header('task-started'));
    socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'hello', sentence_id: 1, sentence_end: true } } } });
    return socket;
  };
  let socket = await speak();
  assert.equal(h.control.heard, true);
  const done = h.control.finish();
  socket.receive(header('task-finished'));
  assert.equal(await done, true, 'it ended normally');
  assert.equal(h.textarea.value, 'hello');
  assert.equal(h.control.state, 'idle');

  socket = await speak();
  h.control.cancel();
  assert.equal(h.textarea.value, '', 'cancel drops what was recognized');
  assert.equal(h.control.state, 'idle');

  socket = await speak();
  h.control.stop();
  socket.receive(header('task-finished'));
  assert.equal(h.textarea.value, 'hello', 'stop keeps it');
  assert.equal(await h.control.finish(), true, 'nothing to wait for when idle');
});

test('The noise threshold, hot words and hot word list ID are checked, normalized, kept when another field is saved, and reach the browser only when set', async () => {
  const { service } = setup();
  const plain = service.saveConfig('o', { apiKey: 'k' });
  assert.deepEqual([plain.noiseThreshold, plain.vocabularyId, plain.hotwords], [null, '', ''], 'the service defaults');
  assert.deepEqual(Object.keys(await service.createToken('o')).sort(), ['language', 'model', 'token', 'url'], 'nothing extra is sent when nothing is set');

  const saved = service.saveConfig('o', { noiseThreshold: '0.34', hotwords: ' Claude Code\nT-Agent, worktree，Claude Code ;', vocabularyId: 'vocab-1.a_b' });
  assert.deepEqual([saved.noiseThreshold, saved.hotwords, saved.vocabularyId], [0.3, 'Claude Code, T-Agent, worktree', 'vocab-1.a_b'], 'one decimal, one clean list without duplicates');
  assert.deepEqual(await service.createToken('o'), { url: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference', token: 'st-temp', model: 'fun-asr-realtime', language: 'zh', noiseThreshold: 0.3, vocabularyId: 'vocab-1.a_b', hotwords: 'Claude Code, T-Agent, worktree' });

  const other = service.saveConfig('o', { language: 'en' });
  assert.deepEqual([other.noiseThreshold, other.hotwords, other.vocabularyId], [0.3, 'Claude Code, T-Agent, worktree', 'vocab-1.a_b'], 'saving another field keeps them');
  assert.equal(service.saveConfig('o', { noiseThreshold: 0 }).noiseThreshold, 0, 'zero is a value, not "unset"');
  const cleared = service.saveConfig('o', { noiseThreshold: '', hotwords: '', vocabularyId: '' });
  assert.deepEqual([cleared.noiseThreshold, cleared.hotwords, cleared.vocabularyId], [null, '', ''], 'empty values go back to the default');

  assert.throws(() => service.saveConfig('o', { noiseThreshold: '1.5' }), /noise threshold/);
  assert.throws(() => service.saveConfig('o', { noiseThreshold: 'loud' }), /noise threshold/);
  assert.throws(() => service.saveConfig('o', { vocabularyId: 'bad id!' }), /hot word list/);
  assert.throws(() => service.saveConfig('o', { hotwords: 'a'.repeat(401) }), /400 characters/);
});

test('The recognizer sends the noise threshold, the hot word list ID and the hot words only when they are set', () => {
  const plain = recognizer();
  plain.socket.onopen();
  const first = JSON.parse(plain.socket.sent[0]).payload;
  assert.deepEqual(first.parameters, { format: 'pcm', sample_rate: 16000, language_hints: ['zh'] });
  assert.deepEqual(first.input, {});

  const tuned = recognizer({ noiseThreshold: 0.4, vocabularyId: 'vocab-1', hotwords: 'Claude Code, T-Agent' });
  tuned.socket.onopen();
  const run = JSON.parse(tuned.socket.sent[0]).payload;
  assert.deepEqual(run.parameters, { format: 'pcm', sample_rate: 16000, language_hints: ['zh'], speech_noise_threshold: 0.4, vocabulary_id: 'vocab-1' });
  assert.deepEqual(run.input, { context: [{ role: 'user', content: [{ type: 'input_text', text: 'Claude Code, T-Agent' }] }] });

  const zero = recognizer({ noiseThreshold: 0 });
  zero.socket.onopen();
  assert.equal(JSON.parse(zero.socket.sent[0]).payload.parameters.speech_noise_threshold, 0, 'a threshold of 0 is sent');
});

test('Click microphone: a chime plays once when the microphone is live, and finish() ends the recording and waits for the text', async () => {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const handlers = {};
  const classes = new Set();
  const button = { addEventListener: (type, fn) => { handlers[type] = fn; }, classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }, setAttribute() {} };
  const textarea = { value: '', dispatchEvent() {}, focus() {} };
  const chimes = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  class FakeContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
    createOscillator() { const tone = { frequency: param(), connect() {}, start: () => chimes.push('start'), stop() {} }; return tone; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const nodes = [];
  const build = () => {
    const sandbox = {
      document: { getElementById: () => null },
      navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
      fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) }),
      WebSocket: FakeSocket,
      AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; nodes.push(this); } connect() {} disconnect() {} },
      Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
      crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout,
      notify() {},
    };
    sandbox.window = sandbox;
    sandbox.AudioContext = FakeContext;
    vm.runInNewContext(source, sandbox);
    return sandbox;
  };
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };

  // With the sound on: one chime when the microphone is live, none again, and what is said while it plays is kept.
  const sandbox = build();
  const controller = sandbox.VoiceInput.attach({ textarea, button, readySound: true });
  assert.equal(typeof controller.finish, 'function');
  handlers.click({ detail: 1 });
  await ticks();
  assert.equal(chimes.length, 0, 'not yet: the microphone is not live');
  const socket = FakeSocket.last;
  socket.onopen();
  socket.receive(header('task-started'));
  assert.equal(chimes.length, 0, 'the service being ready is not the cue');
  nodes[0].port.onmessage({ data: new Float32Array(4800).fill(0.1) }); // 100 ms at 48 kHz
  assert.equal(chimes.length, 1, 'one chime when the microphone is live');
  assert.equal(socket.sent.filter(item => typeof item !== 'string').length, 1, 'and the audio of that moment is sent, not thrown away for the chime');
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'hello', sentence_id: 1, sentence_end: true } } } });
  assert.equal(chimes.length, 1, 'only once');

  // finish() ends the recording like a second click and resolves when the final text is in the box.
  let done = false;
  const finishing = controller.finish().then(() => { done = true; });
  assert.equal(JSON.parse(socket.sent.at(-1)).header.action, 'finish-task', 'the recognition is told to finish');
  await ticks();
  assert.equal(done, false, 'it waits for the service to deliver the rest');
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: ' there.', sentence_id: 2, sentence_end: true } } } });
  socket.receive(header('task-finished'));
  await finishing;
  assert.equal(textarea.value, 'hello there.', 'the text that arrived while finishing is in the box');
  assert.equal(controller.state, 'idle');
  assert.equal(classes.has('listening'), false);
  await controller.finish(); // nothing to wait for when idle

  // Without the option (the phone terminal) there is no sound.
  chimes.length = 0;
  textarea.value = '';
  const quiet = build().VoiceInput.attach({ textarea, button });
  handlers.click({ detail: 1 });
  await ticks();
  const second = FakeSocket.last;
  second.onopen();
  second.receive(header('task-started'));
  assert.equal(chimes.length, 0, 'no chime unless asked for');
  quiet.cancel();
});

test('Click microphone: a sound wave follows the voice level while recording and hides when it stops', async () => {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const makeEl = () => ({ children: [], style: {}, hidden: false, offsetWidth: 80, setAttribute() {}, append(...nodes) { this.children.push(...nodes); } });
  const created = [];
  const document = {
    getElementById: () => null,
    createElement: () => { const el = makeEl(); created.push(el); return el; },
    head: makeEl(), body: makeEl(),
  };
  const worklets = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  class FakeContext {
    constructor() { this.sampleRate = 16000; this.state = 'running'; this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const sandbox = {
    document, window: null,
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) }),
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; worklets.push(this); } connect() {} disconnect() {} },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
    crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout, notify() {},
  };
  sandbox.window = sandbox; sandbox.innerWidth = 800; sandbox.AudioContext = FakeContext;
  vm.runInNewContext(source, sandbox);
  const handlers = {};
  const button = { addEventListener: (type, fn) => { handlers[type] = fn; }, classList: { toggle() {} }, setAttribute() {}, getBoundingClientRect: () => ({ left: 100, top: 100, width: 30 }) };
  sandbox.VoiceInput.attach({ textarea: { value: '', dispatchEvent() {}, focus() {} }, button });
  handlers.click();
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(created.find(el => el.className === 'vi-wave'), undefined, 'no wave before the microphone is live');
  worklets[0].port.onmessage({ data: new Float32Array(128) });
  const wave = created.find(el => el.className === 'vi-wave');
  assert.ok(wave, 'the wave is drawn');
  assert.equal(wave.hidden, false);
  const loud = new Float32Array(128).fill(0.5);
  worklets[0].port.onmessage({ data: loud });
  assert.ok(parseInt(wave.children.at(-1).style.height, 10) > 3, 'the newest bar grows with the voice');
  handlers.click(); // stop
  assert.equal(wave.hidden, true, 'the wave hides when the microphone stops');
});

test('Click microphone: recording starts before the token arrives, and the early audio is sent once the recognizer exists', async () => {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const worklets = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  class FakeContext {
    constructor() { this.sampleRate = 16000; this.state = 'running'; this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  let grantToken;
  const sandbox = {
    document: { getElementById: () => null, createElement: () => ({ style: {}, append() {}, setAttribute() {} }), head: { append() {} }, body: { append() {} } },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    fetch: () => new Promise(resolve => { grantToken = () => resolve({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) }); }),
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; worklets.push(this); } connect() {} disconnect() {} },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
    crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout, notify() {},
  };
  sandbox.window = sandbox; sandbox.innerWidth = 800; sandbox.AudioContext = FakeContext;
  vm.runInNewContext(source, sandbox);
  const handlers = {};
  const button = { addEventListener: (type, fn) => { handlers[type] = fn; }, classList: { toggle() {} }, setAttribute() {}, getBoundingClientRect: () => ({ left: 0, top: 50, width: 30 }) };
  FakeSocket.last = null;
  const recording = sandbox.VoiceInput.attach({ textarea: { value: '', dispatchEvent() {}, focus() {} }, button });
  handlers.click();
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  await ticks();
  assert.equal(worklets.length, 1, 'the microphone is already recording while the token is still being fetched');
  assert.equal(FakeSocket.last, null, 'no connection yet');
  worklets[0].port.onmessage({ data: new Float32Array(3200).fill(0.1) }); // 200 ms
  grantToken();
  await ticks();
  const socket = FakeSocket.last;
  assert.ok(socket, 'the recognizer connects once the token arrives');
  socket.onopen();
  socket.receive(header('task-started'));
  assert.ok(socket.sent.some(item => typeof item !== 'string'), 'audio recorded before the token arrived is sent');
  recording.cancel(); // clears the session timers so the test process can end
});

// ── Keeping the microphone ready ──
function keepMicHarness({ stored = null, stay = '0', denyAfter = Infinity, voiceEnabled = null, permission = 'granted', tokenWaits = false } = {}) {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const nodes = [];
  const streams = [];
  const contexts = [];
  const store = new Map(stored === null ? [] : [['voice-keep-mic', stored]]);
  if (voiceEnabled !== null) store.set('voice-enabled', voiceEnabled);
  if (stay !== null) store.set('voice-stay-ready', stay);
  let now = 1000000; // the clock of the page under test; `timers` run when `advance` reaches them
  const timers = [];
  const clock = {
    setTimeout: (fn, ms = 0) => { const timer = { fn, at: now + ms, done: false }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.done = true; },
    advance: async ms => {
      const end = now + ms;
      for (;;) {
        const next = timers.filter(timer => !timer.done && timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at; next.done = true; next.fn();
        for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
      }
      now = end;
    },
  };
  const tokens = [];
  const pageMarks = new Set();
  const documentHandlers = {};
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  class FakeContext {
    constructor() { this.sampleRate = 16000; this.state = 'running'; this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; contexts.push(this); }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const notices = [];
  const document = { hidden: false, getElementById: () => null, createElement: () => ({ style: {}, append() {}, setAttribute() {} }), head: { append() {} }, body: { append() {} },
    documentElement: { toggleAttribute: (name, on) => { if (on) pageMarks.add(name); else pageMarks.delete(name); } },
    addEventListener: (type, fn) => { documentHandlers[type] = fn; } };
  const sandbox = {
    document,
    // The registry of browser storage (public/js/local-keys.js) over a storage of this test.
    TALocalKeys: require('../public/js/local-keys.js').build({ localStorage: { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => { store.set(key, String(value)); }, removeItem: key => { store.delete(key); } } }),
    navigator: { mediaDevices: { getUserMedia: async () => {
      if (streams.length >= denyAfter) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      const tracks = [{ readyState: 'live', onended: null, stop() { this.readyState = 'ended'; } }];
      const stream = { tracks, getTracks: () => tracks };
      streams.push(stream);
      return stream;
    } } },
    fetch: async () => {
      if (tokenWaits) await new Promise(resolve => tokens.push(resolve));
      return { ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) };
    },
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { messages: [], postMessage(message) { this.messages.push(message); } }; nodes.push(this); } connect() {} disconnect() {} },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {}, Date: { now: () => now }, performance: { now: () => now },
    crypto: require('crypto').webcrypto, console, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, notify: message => notices.push(message), tell: message => notices.push(message),
  };
  sandbox.navigator.permissions = { query: async () => ({ state: permission }) };
  sandbox.window = sandbox; sandbox.innerWidth = 800; sandbox.AudioContext = FakeContext;
  sandbox.window.addEventListener = (type, fn) => { documentHandlers[`window:${type}`] = fn; };
  sandbox.window.removeEventListener = type => { delete documentHandlers[`window:${type}`]; };
  vm.runInNewContext(source, sandbox);
  const handlers = {};
  const button = { addEventListener: (type, fn) => { handlers[type] = fn; }, classList: { toggle() {} }, setAttribute() {}, getBoundingClientRect: () => ({ left: 0, top: 50, width: 30 }) };
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const live = () => streams.filter(stream => stream.tracks.every(track => track.readyState === 'live')).length;
  const say = (ms = 100) => nodes.at(-1).port.onmessage({ data: new Float32Array(16 * ms).fill(0.1) }); // the context runs at 16 kHz
  // The service says the recognition is over, so a stopped recording settles.
  const finished = () => FakeSocket.last.receive(header('task-finished'));
  return { finished, sandbox, nodes, streams, contexts, store, documentHandlers, document, button, handlers, ticks, live, notices, pageMarks, clock, tokens, say,
    attach: (options = {}) => sandbox.VoiceInput.attach({ textarea: { value: '', dispatchEvent() {}, focus() {} }, button, ...options }) };
}

test('Keep the microphone ready: off by default; each recording asks for the microphone and lets it go', async () => {
  const h = keepMicHarness();
  const recording = h.attach();
  assert.equal(h.sandbox.VoiceInput.keepWarm, false);
  assert.equal(h.streams.length, 0, 'nothing is asked for before the person records');
  h.handlers.click();
  await h.ticks();
  assert.equal(h.streams.length, 1);
  recording.cancel();
  assert.equal(h.live(), 0, 'the microphone is let go');
  h.handlers.click();
  await h.ticks();
  assert.equal(h.streams.length, 2, 'and asked for again');
  recording.cancel();
});

test('Keep the microphone ready: the microphone is taken once, a recording switches it on and off, and it is kept after the recording', async () => {
  const h = keepMicHarness();
  const heard = [];
  h.sandbox.VoiceInput.onKeepWarm(on => heard.push(on));
  const recording = h.attach();
  h.sandbox.VoiceInput.setKeepWarm(true);
  await h.ticks();
  assert.equal(h.sandbox.VoiceInput.keepWarm, true);
  assert.equal(h.store.get('voice-keep-mic'), '1', 'remembered on this device');
  assert.deepEqual(heard, [true], 'the switches that show it are told');
  assert.equal(h.streams.length, 1, 'the microphone is taken when the option is turned on');
  assert.deepEqual(h.nodes[0].port.messages, [false], 'and the worklet is kept off: it posts no audio while nobody records');

  h.handlers.click();
  await h.ticks();
  assert.equal(h.streams.length, 1, 'a recording does not ask for the microphone again');
  assert.equal(h.nodes.length, 1, 'nor build the audio graph again');
  assert.deepEqual(h.nodes[0].port.messages, [false, true], 'it switches the worklet on');
  assert.equal(typeof h.nodes[0].port.onmessage, 'function', 'and listens to it');
  assert.equal(recording.state, 'connecting');
  h.nodes[0].port.onmessage({ data: new Float32Array(3200).fill(0.1) }); // audio flows
  recording.cancel();
  assert.deepEqual(h.nodes[0].port.messages, [false, true, false], 'the worklet is switched off again');
  assert.equal(h.nodes[0].port.onmessage, null);
  assert.equal(h.live(), 1, 'the microphone is kept');
  assert.equal(h.contexts[0].state, 'running');

  h.handlers.click();
  await h.ticks();
  assert.equal(h.streams.length, 1, 'the next recording reuses it too');
  assert.equal(h.nodes.length, 1);
  recording.cancel();

  h.sandbox.VoiceInput.setKeepWarm(false);
  assert.equal(h.live(), 0, 'turning it off lets the microphone go');
  assert.equal(h.store.get('voice-keep-mic'), '0');
  assert.deepEqual(heard, [true, false]);
  h.handlers.click();
  await h.ticks();
  assert.equal(h.streams.length, 2, 'and a recording asks for it again, as before');
  recording.cancel();
  assert.equal(h.live(), 0);
});

test('Keep the microphone ready: turning it off in the middle of a recording lets the microphone go when the recording ends', async () => {
  const h = keepMicHarness();
  const recording = h.attach();
  h.sandbox.VoiceInput.setKeepWarm(true);
  await h.ticks();
  h.handlers.click();
  await h.ticks();
  h.sandbox.VoiceInput.setKeepWarm(false);
  assert.equal(h.live(), 1, 'the recording that is running keeps its microphone');
  recording.cancel();
  assert.equal(h.live(), 0, 'and lets it go at the end');
});

test('Keep the microphone ready: a refusal is said and turns the option off; a microphone the system took away is asked for again', async () => {
  const refused = keepMicHarness({ denyAfter: 0 });
  refused.attach();
  refused.sandbox.VoiceInput.setKeepWarm(true);
  await refused.ticks();
  assert.equal(refused.sandbox.VoiceInput.keepWarm, false, 'the option turns itself off');
  assert.equal(refused.store.get('voice-keep-mic'), '0');
  assert.deepEqual(refused.notices, ['Microphone access was denied; allow it in the browser settings']);

  const h = keepMicHarness();
  const recording = h.attach();
  h.sandbox.VoiceInput.setKeepWarm(true);
  await h.ticks();
  h.streams[0].tracks[0].readyState = 'ended'; // the system ended the capture (a call came in)
  h.streams[0].tracks[0].onended();
  h.handlers.click();
  await h.ticks();
  assert.equal(h.streams.length, 2, 'the recording gets a new microphone instead of a dead one');
  recording.cancel();
  assert.equal(h.live(), 1, 'and the option still keeps one ready afterwards');
});

test('Keep the microphone ready: it is let go while the page is hidden and taken again when the page is shown, and it is ready at once when it was kept before', async () => {
  const h = keepMicHarness({ stored: '1' });
  h.attach();
  await h.ticks();
  assert.equal(h.streams.length, 1, 'kept on this device: ready as soon as there is a microphone button');
  h.document.hidden = true;
  h.documentHandlers.visibilitychange();
  assert.equal(h.live(), 0, 'a hidden page does not hold the microphone');
  h.document.hidden = false;
  h.documentHandlers.visibilitychange();
  await h.ticks();
  assert.equal(h.streams.length, 2);
  assert.equal(h.live(), 1, 'taken again when the page is shown');
  h.documentHandlers['window:pagehide']();
  assert.equal(h.live(), 0, 'and let go when the page goes away');
});

test('Voice input setting: on by default, saved on this device, marks the page and tells its listeners', () => {
  const h = keepMicHarness();
  assert.equal(h.sandbox.VoiceInput.enabled, true);
  assert.equal(h.pageMarks.has('data-voice-off'), false, 'nothing changes for existing users');
  const heard = [];
  h.sandbox.VoiceInput.onEnabled(on => heard.push(on));
  h.sandbox.VoiceInput.setEnabled(false);
  assert.equal(h.sandbox.VoiceInput.enabled, false);
  assert.equal(h.store.get('voice-enabled'), '0');
  assert.equal(h.pageMarks.has('data-voice-off'), true);
  h.sandbox.VoiceInput.setEnabled(true);
  assert.equal(h.store.get('voice-enabled'), '1');
  assert.equal(h.pageMarks.has('data-voice-off'), false);
  assert.deepEqual(heard, [false, true]);
  const reloaded = keepMicHarness({ voiceEnabled: '0' });
  assert.equal(reloaded.sandbox.VoiceInput.enabled, false, 'it survives a reload');
  assert.equal(reloaded.pageMarks.has('data-voice-off'), true);
});

test('Voice input setting: while it is off nothing starts a recording and the microphone is not requested', async () => {
  const h = keepMicHarness({ stored: '1', voiceEnabled: '0' });
  const recording = h.attach();
  await h.ticks();
  assert.equal(h.streams.length, 0, 'a kept microphone is not requested');
  h.handlers.click();
  await recording.start();
  await h.ticks();
  assert.equal(recording.state, 'idle');
  let offered = 0;
  const dispatch = h.button.dispatchEvent;
  h.button.dispatchEvent = event => { if (event.type === 'voice-press') offered += 1; return dispatch ? dispatch.call(h.button, event) : true; };
  h.handlers.pointerdown({ button: 0, pointerId: 1 });
  await h.ticks();
  assert.equal(offered, 0, 'a press is not offered to the shell: no hold to talk');
  h.documentHandlers.visibilitychange();
  await h.ticks();
  assert.equal(h.streams.length, 0, 'showing the page again does not request it either');
});

test('Voice input setting: turning it off releases a kept microphone at once, and turning it on takes it again', async () => {
  const h = keepMicHarness();
  h.attach();
  h.sandbox.VoiceInput.setKeepWarm(true);
  await h.ticks();
  assert.equal(h.live(), 1);
  h.sandbox.VoiceInput.setEnabled(false);
  assert.equal(h.live(), 0, 'released in the same step');
  assert.equal(h.contexts[0].state, 'closed');
  assert.equal(h.sandbox.VoiceInput.keepWarm, true, 'the keep-ready choice itself is kept');
  h.sandbox.VoiceInput.setEnabled(true);
  await h.ticks();
  assert.equal(h.live(), 1);
  h.sandbox.VoiceInput.setKeepWarm(false);
});

test('Voice input setting: a microphone that arrives after it was turned off is let go', async () => {
  const h = keepMicHarness();
  h.attach();
  h.sandbox.VoiceInput.setKeepWarm(true); // the request is still pending
  h.sandbox.VoiceInput.setEnabled(false);
  await h.ticks();
  assert.equal(h.streams.length, 1);
  assert.equal(h.live(), 0);
});

test('Voice input setting: turning it off ends a running recording and releases its microphone, kept or not', async () => {
  for (const kept of [false, true]) {
    const h = keepMicHarness();
    const recording = h.attach();
    if (kept) { h.sandbox.VoiceInput.setKeepWarm(true); await h.ticks(); }
    h.handlers.click();
    await h.ticks();
    assert.equal(h.live(), 1);
    assert.notEqual(recording.state, 'idle');
    h.sandbox.VoiceInput.setEnabled(false);
    assert.equal(h.live(), 0, `the microphone is released (kept: ${kept})`);
    assert.notEqual(recording.state, 'listening');
    recording.cancel(); // clears the timer that waits for the service
  }
});

test('Voice input setting: turning it off in another tab applies here too', async () => {
  const h = keepMicHarness();
  h.attach();
  h.sandbox.VoiceInput.setKeepWarm(true);
  await h.ticks();
  h.documentHandlers['window:storage']({ key: 'other', newValue: '0' });
  assert.equal(h.sandbox.VoiceInput.enabled, true);
  h.documentHandlers['window:storage']({ key: 'voice-enabled', newValue: '0' });
  assert.equal(h.sandbox.VoiceInput.enabled, false);
  assert.equal(h.live(), 0);
  h.documentHandlers['window:storage']({ key: 'voice-enabled', newValue: '1' });
  assert.equal(h.sandbox.VoiceInput.enabled, true);
  await h.ticks();
  assert.equal(h.live(), 1);
  h.sandbox.VoiceInput.setKeepWarm(false);
});

// ---- One key per provider ("One key per provider" in docs/design/settings-sync.md): the key is the Bailian key of the learn-voice store ----
const { createVoiceKeys } = require('../services/learn-voice-keys');
const speechModule = require('../services/speech');
const keysOf = db => createVoiceKeys({ db, sessionSecret: SECRET });
const speechRow = (db, owner) => db.prepare('SELECT value FROM system_state WHERE key = ?').get(`speech:${owner}`);
const voiceRow = (db, owner) => db.prepare('SELECT value FROM system_state WHERE key = ?').get(`learn-voice:${owner}`);
// A speech row as an older engine (or the sync) leaves it: written without touching the learn-voice store.
const oldSpeech = (db, owner, value) => speechModule.importFromSync({ db, sessionSecret: SECRET }, owner, value);

test('One key: the Bailian key of Learn serves voice input; the settings are saved without typing a key', async () => {
  const { db, service, calls } = setup();
  keysOf(db).saveBailian('owner', { api_key: 'sk-bailian-once', workspace: 'llm-abc' });
  const before = service.getConfig('owner');
  assert.deepEqual([before.has_key, before.key_from, before.keySource, before.enabled], [true, 'bailian', 'saved', false]);
  assert.equal(service.isConfigured('owner'), false, 'voice input is something the person turns on');
  const saved = service.saveConfig('owner', { region: 'singapore', model: 'fun-asr-realtime' });
  assert.deepEqual([saved.has_key, saved.key_from, saved.enabled], [true, 'bailian', true]);
  assert.equal(JSON.stringify(saved).includes('sk-bailian-once'), false);
  await service.createToken('owner');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-bailian-once');
  assert.match(calls[0].url, /dashscope-intl/);
  // The key is changed in the Bailian place: voice input follows.
  keysOf(db).saveBailian('owner', { api_key: 'sk-bailian-two' });
  await service.createToken('owner');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer sk-bailian-two');
  // Switched off in its own settings: off, whatever keys there are.
  service.saveConfig('owner', { enabled: false });
  assert.equal(service.isConfigured('owner'), false);
});

test('One key, migration: a key only the voice settings have is copied to the Bailian place once, without a workspace, and the old copy stays', () => {
  const { db, service } = setup();
  oldSpeech(db, 'owner', { enabled: true, apiKey: 'sk-voice-old', region: 'beijing', model: 'fun-asr-realtime', language: 'zh' });
  assert.equal(voiceRow(db, 'owner'), undefined);
  const config = service.getConfig('owner');
  assert.deepEqual([config.has_key, config.key_from, service.isConfigured('owner')], [true, 'bailian', true]);
  const view = keysOf(db).view('owner');
  assert.deepEqual([view.has_key, view.workspace], [true, ''], 'the Learn voice has the key and asks for the workspace');
  assert.equal(keysOf(db).bailian('owner').apiKey, 'sk-voice-old');
  // Idempotent, and the voice row keeps its key (an older engine reads it there).
  const copy = voiceRow(db, 'owner').value;
  service.getConfig('owner'); service.isConfigured('owner'); keysOf(db).view('owner');
  assert.equal(voiceRow(db, 'owner').value, copy);
  assert.equal(speechModule.exportForSync({ db, sessionSecret: SECRET }, 'owner').apiKey, 'sk-voice-old');
  // Entering the workspace afterwards keeps the key.
  assert.deepEqual([keysOf(db).saveBailian('owner', { workspace: 'llm-xyz' }).has_key, keysOf(db).bailian('owner')], [true, { apiKey: 'sk-voice-old', workspace: 'llm-xyz' }]);
});

test('One key, both present and different: the Bailian key wins for voice input and the voice row\'s key is left alone', async () => {
  const { db, service, calls } = setup();
  keysOf(db).saveBailian('owner', { api_key: 'sk-bailian', workspace: 'llm-abc' });
  oldSpeech(db, 'owner', { enabled: true, apiKey: 'sk-voice-old', region: 'beijing', model: 'fun-asr-realtime', language: 'zh' });
  await service.createToken('owner');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-bailian');
  service.saveConfig('owner', { language: 'en' });
  assert.equal(speechModule.exportForSync({ db, sessionSecret: SECRET }, 'owner').apiKey, 'sk-voice-old', 'not overwritten');
  // A key typed in the voice form is a new Bailian key: one key.
  service.saveConfig('owner', { apiKey: 'sk-typed' });
  assert.equal(keysOf(db).bailian('owner').apiKey, 'sk-typed');
  assert.equal(keysOf(db).bailian('owner').workspace, 'llm-abc', 'the workspace stays');
  await service.createToken('owner');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer sk-typed');
});

test('One key, older peer and removal: an old row still works alone; removing the Bailian key removes the old copy; the environment key is unchanged', async () => {
  const { db, service, calls } = setup(undefined, { DASHSCOPE_API_KEY: 'sk-env' });
  assert.deepEqual([service.getConfig('owner').keySource, service.getConfig('owner').key_from, service.isConfigured('owner')], ['environment', null, true]);
  keysOf(db).saveBailian('owner', { api_key: 'sk-bailian', workspace: 'llm-abc' });
  service.saveConfig('owner', { language: 'zh' });
  assert.equal(speechModule.exportForSync({ db, sessionSecret: SECRET }, 'owner').apiKey, 'sk-bailian', 'mirrored into the row for an older engine');
  keysOf(db).removeBailian('owner');
  assert.equal(speechModule.exportForSync({ db, sessionSecret: SECRET }, 'owner').apiKey, '', 'the old copy is emptied, or it would come back');
  assert.equal(service.getConfig('owner').has_key, true);
  assert.equal(service.getConfig('owner').key_from, null);
  await service.createToken('owner');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-env');
  assert.equal(voiceRow(db, 'owner'), undefined);
  assert.ok(speechRow(db, 'owner'));
});

// The input line of the page (InputLine.jsx) follows a recording through the button: events for its state and its failures, and the controller on the element.
function eventMic({ getUserMedia } = {}) {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/voice-input.js'), 'utf8');
  const handlers = {};
  const events = [];
  const notices = [];
  let keepFail = false;
  const button = {
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); }, classList: { toggle() {} }, setAttribute() {},
    dispatchEvent: event => { events.push([event.type, event.detail]); return !(event.type === 'voice-fail' && keepFail); },
  };
  const textarea = { value: 'typed ', dispatchEvent() {}, focus() {} };
  class FakeContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const sandbox = {
    document: { getElementById: () => null },
    navigator: { mediaDevices: { getUserMedia: getUserMedia || (async () => ({ getTracks: () => [] })) } },
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'wss://speech.example/x', token: 't', model: 'm', language: 'zh' }) }),
    WebSocket: FakeSocket,
    AudioWorkletNode: class { constructor() { this.port = { postMessage() {} }; sandbox.node = this; } connect() {} disconnect() {} },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    Blob: class {}, URL: { createObjectURL: () => 'blob:x' }, Event: class {},
    crypto: require('crypto').webcrypto, console, setTimeout, clearTimeout,
    notify: (message, type) => notices.push([message, type]),
  };
  sandbox.window = sandbox;
  sandbox.AudioContext = FakeContext;
  vm.runInNewContext(source, sandbox);
  const control = sandbox.VoiceInput.attach({ textarea, button });
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  return { control, button, textarea, events, notices, ticks, sandbox, keepFail: value => { keepFail = value; } };
}

test('The input line: the controller is on the button, its states are events, finish() says whether the text arrived', async () => {
  const mic = eventMic();
  assert.equal(mic.button.voiceInput, mic.control);
  void mic.control.start();
  await mic.ticks();
  assert.equal(mic.control.state, 'connecting');
  mic.sandbox.node.port.onmessage({ data: new Float32Array(4800) });
  const socket = FakeSocket.last;
  socket.onopen();
  socket.receive(header('task-started'));
  assert.equal(mic.control.state, 'listening');
  assert.equal(mic.control.heard, false);
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'and said', sentence_id: 1, sentence_end: false } } } });
  assert.equal(mic.control.heard, true);
  const done = mic.control.finish();
  assert.equal(mic.control.state, 'stopping', 'the words still being recognised are waited for');
  socket.receive({ ...header('result-generated'), payload: { output: { sentence: { text: 'and said.', sentence_id: 1, sentence_end: true } } } });
  socket.receive(header('task-finished'));
  assert.equal(await done, true);
  assert.equal(mic.textarea.value, 'typed and said.', 'what was typed goes with what was said');
  assert.deepEqual(mic.events.filter(([type]) => type === 'voice-state').map(([, detail]) => detail.state).filter((state, i, all) => state !== all[i - 1]), ['idle', 'connecting', 'listening', 'stopping', 'idle']);
});

test('The input line: nothing recorded and a cancelled recording finish as not kept', async () => {
  const early = eventMic();
  void early.control.start();
  assert.equal(await early.control.finish(), false, 'released while still connecting with nothing recorded: nothing is sent');
  const dropped = eventMic();
  void dropped.control.start();
  await dropped.ticks();
  dropped.control.cancel();
  assert.equal(dropped.control.state, 'idle');
  assert.equal(await dropped.control.finish(), true, 'idle: nothing to wait for');
  assert.equal(dropped.textarea.value, 'typed ');
});

test('The input line: a refused microphone is told as an event, and the notice stays away when the line shows it', async () => {
  const refused = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); };
  const shown = eventMic({ getUserMedia: refused });
  shown.keepFail(true);
  await shown.control.start();
  await shown.ticks();
  const fail = shown.events.find(([type]) => type === 'voice-fail');
  assert.equal(fail[1].denied, true);
  assert.equal(fail[1].notConfigured, false);
  assert.deepEqual(shown.notices, []);
  const toast = eventMic({ getUserMedia: refused });
  await toast.control.start();
  await toast.ticks();
  assert.equal(toast.notices.length, 1, 'without a taker the page says it');
});

// ── Tencent Cloud, the second recognition engine (services/speech-tencent.js) ──

const crypto = require('node:crypto');
const { WebSocketServer, WebSocket: NodeSocket } = require('ws');
const tencent = require('../services/speech-tencent');
const speech = require('../services/speech');
const { encryptToken } = require('../lib/token-crypto');

const SECRET_KEY = 'fake-tencent-secret-key';
// The COS settings as services/oss-images.js keeps them, with a made-up key.
function putCos(db, cos = {}, owner = 'o') {
  const value = { providers: { cos: { region: 'ap-guangzhou', bucket: 'images-1250000000', accessKeyId: 'AKIDfake', accessKeySecret: SECRET_KEY, prefix: '', publicBaseUrl: '', ...cos } } };
  db.prepare('INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)').run(`oss-images:${owner}`, encryptToken(JSON.stringify(value), SECRET));
}
function setupTencent(cos, options = {}) {
  const db = makeDb();
  if (cos !== null) putCos(db, cos);
  const service = createSpeech({ db, sessionSecret: SECRET, env: {}, ...options });
  service.saveConfig('o', { provider: 'tencent' });
  return { db, service };
}

test('A configuration without an engine is Bailian, and switching keeps the fields of both', () => {
  const { service } = setup();
  assert.equal(service.getConfig('o').provider, 'bailian');
  service.saveConfig('o', { apiKey: 'k', region: 'singapore', model: 'my-model', endpoint: 'wss://x.example/a' });
  const tencentConfig = service.saveConfig('o', { provider: 'tencent', tencentModel: '16k_en', tencentAppId: '1259220000' });
  assert.deepEqual([tencentConfig.provider, tencentConfig.tencentModel, tencentConfig.effectiveTencentModel, tencentConfig.effectiveTencentAppId], ['tencent', '16k_en', '16k_en', '1259220000']);
  const back = service.saveConfig('o', { provider: 'bailian' });
  assert.deepEqual([back.provider, back.region, back.model, back.endpoint, back.tencentModel, back.tencentAppId], ['bailian', 'singapore', 'my-model', 'wss://x.example/a', '16k_en', '1259220000']);
  assert.throws(() => service.saveConfig('o', { provider: 'other' }), /engine/);
  assert.throws(() => service.saveConfig('o', { tencentAppId: 'abc' }), /App ID/);
  assert.throws(() => service.saveConfig('o', { tencentModel: 'a b' }), /model/);
});

test('The Tencent Cloud key comes from the COS settings and is in no answer; the App ID from the bucket or the field', () => {
  const { service } = setupTencent({});
  const config = service.getConfig('o');
  assert.deepEqual([config.has_key, config.key_from, config.tencentAppId, config.effectiveTencentAppId], [true, 'cos', '', '1250000000']);
  assert.equal(JSON.stringify(config).includes(SECRET_KEY), false);
  assert.equal(JSON.stringify(config).includes('AKIDfake'), false);
  assert.equal(service.saveConfig('o', { tencentAppId: '1259220000' }).effectiveTencentAppId, '1259220000');
  assert.equal(service.saveConfig('o', { tencentAppId: '' }).effectiveTencentAppId, '1250000000', 'clearing restores the default');
  const none = setupTencent(null).service.getConfig('o');
  assert.deepEqual([none.has_key, none.key_from, none.effectiveTencentAppId], [false, null, '']);
});

test('The language picks the engine type unless one is typed', () => {
  for (const [language, model] of [['', '16k_zh_en'], ['zh', '16k_zh_en'], ['en', '16k_en'], ['ja', '16k_ja'], ['ko', '16k_ko']]) {
    assert.equal(tencent.modelFor(language, ''), model, language);
    assert.equal(tencent.modelFor(language, '16k_zh'), '16k_zh');
  }
});

test('Hot words take the service form; entries it cannot take are left out', () => {
  assert.equal(tencent.hotwordList('T-Agent, Claude Code, a|b, \u4e2d\u6587, ' + 'x'.repeat(31) + ', ' + '\u5b57'.repeat(11)), 'T-Agent|10,\u4e2d\u6587|10');
  assert.equal(tencent.hotwordList(Array.from({ length: 200 }, (_, i) => `w${i}`).join(', ')).split(',').length, 128);
});

test('The signed address: parameters sorted by name, HMAC-SHA1 over their raw values, everything URL encoded', () => {
  const url = tencent.signedUrl({ appId: '1250000000', secretId: 'AKIDfake', secretKey: SECRET_KEY, model: '16k_zh_en', hotwords: 'T-Agent', vocabularyId: 'abc123', noiseThreshold: 0.3, now: 1673408372000, nonce: 1673408372, voiceId: 'c64385ee-3e5c-4fc5-bbfd-7c71addb35b0' });
  const plain = 'asr.cloud.tencent.com/asr/v2/1250000000?engine_model_type=16k_zh_en&expired=1673408432&hotword_id=abc123&hotword_list=T-Agent|10&needvad=1&noise_threshold=0.3&nonce=1673408372&secretid=AKIDfake&timestamp=1673408372&voice_format=1&voice_id=c64385ee-3e5c-4fc5-bbfd-7c71addb35b0';
  const signature = crypto.createHmac('sha1', SECRET_KEY).update(plain).digest('base64');
  assert.equal(url, `wss://${plain.replace('T-Agent|10', 'T-Agent%7C10')}&signature=${encodeURIComponent(signature)}`);
  assert.equal(url.includes(SECRET_KEY), false);
  assert.equal(tencent.signedUrl({ appId: '1', secretId: 'a', secretKey: 'b', model: 'm', vocabularyId: 'vocab-abc' }).includes('hotword_id'), false, 'a Bailian list ID is not sent');
});

test('The Tencent token is a signed address made here; without a key or App ID it says what is missing', async () => {
  const { service } = setupTencent({}, { now: () => 1673408372000, fetchImpl: () => { throw new Error('no request to make'); } });
  const grant = await service.createToken('o');
  assert.deepEqual(Object.keys(grant).sort(), ['model', 'provider', 'url']);
  assert.match(grant.url, /^wss:\/\/asr\.cloud\.tencent\.com\/asr\/v2\/1250000000\?/);
  assert.match(grant.url, /expired=1673408432&/);
  assert.equal(JSON.stringify(grant).includes(SECRET_KEY), false);
  for (const [cos, pattern] of [[null, /Tencent Cloud key/], [{ bucket: 'nodigits' }, /App ID/]]) {
    const { service: bare } = setupTencent(cos);
    assert.equal(bare.isConfigured('o'), false);
    await assert.rejects(bare.createToken('o'), error => error.statusCode === 409 && /not configured/.test(error.message) && pattern.test(error.message) && !error.message.includes(SECRET_KEY));
    await assert.rejects(bare.test('o'), pattern);
  }
  const off = setupTencent({}).service;
  off.saveConfig('o', { enabled: false });
  await assert.rejects(off.createToken('o'), /^SpeechError: Voice input not configured yet$/);
});

test('An engine that knows only the Alibaba protocol gets a Bailian token, or "not configured"', async () => {
  const { db, service, calls } = setup();
  putCos(db);
  service.saveConfig('o', { provider: 'tencent' });
  await assert.rejects(service.createToken('o', { acceptsTencent: false }), /not configured/);
  service.saveConfig('o', { apiKey: 'sk-real' });
  assert.equal((await service.createToken('o', { acceptsTencent: false })).token, 'st-temp');
  assert.equal(calls.length, 1);
});

test('A value saved by an engine of an earlier version keeps the engine choice kept here', async () => {
  const { db, service } = setupTencent({});
  service.saveConfig('o', { tencentModel: '16k_zh', tencentAppId: '1259220000' });
  speech.importFromSync({ db, sessionSecret: SECRET }, 'o', { enabled: true, apiKey: '', region: 'singapore', model: 'fun-asr-realtime', language: 'en' });
  const kept = service.getConfig('o');
  assert.deepEqual([kept.provider, kept.tencentModel, kept.tencentAppId, kept.region, kept.language], ['tencent', '16k_zh', '1259220000', 'singapore', 'en']);
  speech.importFromSync({ db, sessionSecret: SECRET }, 'o', { provider: 'bailian', tencentModel: '', tencentAppId: '', enabled: true, region: 'beijing', language: 'zh' });
  assert.equal(service.getConfig('o').provider, 'bailian', 'a value of this version wins as it is');
  speech.importFromSync({ db, sessionSecret: SECRET }, 'o', null);
  assert.equal(service.getConfig('o').saved, undefined);
});

// A local stand-in for the service: `answer` is what it says first. The client is pointed at it instead of asr.cloud.tencent.com.
async function fakeTencent(answer) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const seen = [];
  server.on('connection', (socket, request) => { seen.push(request.url); if (answer) socket.send(JSON.stringify(answer)); });
  await new Promise(resolve => server.on('listening', resolve));
  class Local extends NodeSocket { constructor(url) { super(url.replace('wss://asr.cloud.tencent.com', `ws://127.0.0.1:${server.address().port}`)); } }
  return { seen, Local, close: () => new Promise(resolve => { for (const socket of server.clients) socket.terminate(); server.close(resolve); }) };
}

test('The check opens the signed address, reads the first answer and names what is wrong', async () => {
  const cases = [
    [0, 'success', null], [4002, 'auth failed', /refused the key/], [4002, 'no permission (CAM)', /no permission/], [4003, 'x', /not enabled/],
    [4004, 'x', /quota/], [4005, 'x', /overdue/], [4006, 'x', /Too many/], [4001, 'bad engine_model_type', /^Speech recognition failed: bad engine_model_type$/],
  ];
  for (const [code, message, pattern] of cases) {
    const fake = await fakeTencent({ code, message });
    const { service } = setupTencent({}, { WebSocketImpl: fake.Local });
    try {
      if (!pattern) assert.deepEqual(await service.test('o'), { ok: true });
      else await assert.rejects(service.test('o'), error => error.statusCode === 502 && pattern.test(error.message));
      assert.match(fake.seen[0], /^\/asr\/v2\/1250000000\?.*signature=/);
      assert.equal(VoiceInput.tencentError(code, message), tencent.errorMessage(code, message), 'the page and the server say the same');
    } finally { await fake.close(); }
  }
  const unreachable = setupTencent({}, { WebSocketImpl: class extends NodeSocket { constructor() { super('ws://127.0.0.1:1'); } } });
  await assert.rejects(unreachable.service.test('o'), /Cannot reach/);
});

test('The check of Bailian asks for a token, and the route serves it', async () => {
  const good = setup();
  good.service.saveConfig('o', { apiKey: 'k' });
  assert.deepEqual(await good.service.test('o'), { ok: true });
  const bad = setup(() => reply(401, {}));
  bad.service.saveConfig('owner', { apiKey: 'k' });
  const app = express();
  app.use('/api/speech', createSpeechRouter({ service: bad.service, requireAuth: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/speech/test`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: '{}' });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /invalid or lacks permission/);
  } finally { server.close(); }
});

function tencentRecognizer() {
  const made = recognizer({ provider: 'tencent', url: 'wss://asr.cloud.tencent.com/asr/v2/1?signature=s' });
  return { ...made, answer: (result, extra = {}) => made.socket.receive({ code: 0, message: 'success', ...(result ? { result } : {}), ...extra }) };
}
const sentence = (text, slice, index = 0) => ({ voice_text_str: text, slice_type: slice, index });

test('Tencent in the browser: the signed address as it is, audio after the first answer, then end and the last result', async () => {
  const { instance, log, socket, answer } = tencentRecognizer();
  assert.equal(socket.url, 'wss://asr.cloud.tencent.com/asr/v2/1?signature=s');
  instance.sendAudio(new ArrayBuffer(3200));
  instance.sendAudio(new ArrayBuffer(3200));
  socket.onopen();
  assert.equal(socket.sent.length, 0, 'nothing before the service accepts');
  answer(null);
  assert.equal(log.ready, 1);
  assert.equal(socket.sent.length, 1, 'what waited goes out at a limited pace');
  instance.sendAudio(new ArrayBuffer(3200));
  answer(sentence('Hello', 0));
  answer(sentence('Hello.', 2));
  answer(sentence('Next', 1, 1));
  instance.finish();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(socket.sent.length, 4, 'three blocks, then the end');
  assert.deepEqual(JSON.parse(socket.sent[3]), { type: 'end' });
  assert.equal(log.done, 0, 'not finished until the service says so');
  answer(sentence('Next one.', 2, 1), { final: 1 });
  assert.deepEqual(log.results.map(r => [r.text, r.final]), [['Hello', false], ['Hello.', true], [' Next', false], [' Next one.', true]]);
  assert.equal(log.done, 1);
  assert.equal(socket.closed, true);
  assert.deepEqual(log.errors, []);
});

test('Tencent in the browser: a finish before the first answer waits for it; errors are said once', async () => {
  const waiting = tencentRecognizer();
  waiting.socket.onopen();
  waiting.instance.sendAudio(new ArrayBuffer(100));
  waiting.instance.finish();
  waiting.answer(null);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(waiting.socket.sent[0].byteLength, 100);
  assert.deepEqual(JSON.parse(waiting.socket.sent[1]), { type: 'end' });
  waiting.instance.close();
  const refused = tencentRecognizer();
  refused.socket.onopen();
  refused.socket.receive({ code: 4003, message: 'AppID not enabled' });
  refused.socket.onclose();
  assert.equal(refused.log.errors.length, 1);
  assert.match(refused.log.errors[0], /not enabled/);
  const dropped = tencentRecognizer();
  dropped.socket.onclose();
  assert.deepEqual(dropped.log.errors, ['The speech recognition connection closed unexpectedly']);
});

// ── The start of a recording ──
test('Stay ready after speaking: on by default; the microphone is kept, off, for 20 seconds after a recording, and every recording restarts them', async () => {
  const h = keepMicHarness({ stay: null });
  const recording = h.attach();
  assert.equal(h.sandbox.VoiceInput.stayReady, true);
  h.handlers.click({ detail: 0 });
  await h.ticks();
  h.say();
  assert.equal(recording.state, 'listening');
  recording.stop();
  h.finished();
  assert.equal(h.live(), 1, 'kept ready after the recording');
  assert.equal(h.nodes[0].port.messages.at(-1), false, 'and switched off');
  await h.clock.advance(15000);
  h.handlers.click({ detail: 0 });
  await h.ticks();
  assert.equal(h.streams.length, 1, 'the next recording uses it');
  h.say();
  await h.clock.advance(400);
  recording.cancel();
  await h.clock.advance(19000);
  assert.equal(h.live(), 1, 'the 20 seconds start again at each recording');
  await h.clock.advance(2000);
  assert.equal(h.live(), 0, 'let go after them');
});

test('Stay ready after speaking: turned off, it lets the microphone go; a hidden page lets it go at once; a press that came to nothing keeps nothing', async () => {
  const h = keepMicHarness({ stay: null });
  const recording = h.attach();
  const record = async () => { h.handlers.click({ detail: 0 }); await h.ticks(); h.say(); recording.stop(); h.finished(); };
  await record();
  h.sandbox.VoiceInput.setStayReady(false);
  assert.equal(h.live(), 0);
  assert.equal(h.store.get('voice-stay-ready'), '0');
  await record();
  assert.equal(h.live(), 0, 'off: let go after the recording');
  h.sandbox.VoiceInput.setStayReady(true);
  await record();
  assert.equal(h.live(), 1);
  h.document.hidden = true;
  h.documentHandlers.visibilitychange();
  assert.equal(h.live(), 0, 'a hidden page holds nothing');
  h.document.hidden = false;
  h.documentHandlers.visibilitychange();
  await h.ticks();
  assert.equal(h.live(), 0, 'and does not take it again');
  h.handlers.click({ detail: 0 });
  await h.ticks();
  h.say();
  recording.cancel(); // at once: shorter than a long press
  assert.equal(h.live(), 0);
});

test('Tap mode starts at the press: the click that follows keeps the recording, a press without a click lets the microphone go', async () => {
  const h = keepMicHarness({ stay: null });
  const recording = h.attach();
  h.handlers.pointerdown({ button: 0, pointerId: 1 });
  await h.ticks();
  assert.equal(h.streams.length, 1, 'the microphone is asked for at the press');
  h.say();
  assert.equal(recording.state, 'listening', 'and records while the button is still down');
  h.documentHandlers['window:pointerup']();
  h.handlers.click({ detail: 1 });
  assert.equal(recording.state, 'listening', 'the click of that press does not stop it');
  await h.clock.advance(1000);
  assert.equal(recording.state, 'listening');
  h.handlers.pointerdown({ button: 0, pointerId: 1 });
  h.handlers.click({ detail: 1 });
  assert.notEqual(recording.state, 'listening', 'the next click stops it');
  recording.cancel();
  await h.clock.advance(30000);

  h.handlers.pointerdown({ button: 0, pointerId: 2 });
  await h.ticks();
  h.documentHandlers['window:pointerup'](); // released somewhere else: no click comes
  await h.clock.advance(500);
  assert.equal(recording.state, 'idle');
  assert.equal(h.live(), 0, 'let go at once');
  h.handlers.pointerdown({ button: 0, pointerId: 3 });
  await h.ticks();
  h.documentHandlers['window:pointercancel']();
  assert.equal(recording.state, 'idle');
  assert.equal(h.live(), 0);
  h.handlers.keydown({ key: ' ', repeat: false });
  await h.ticks();
  assert.equal(recording.state, 'connecting', 'a key press starts it too');
  h.handlers.click({ detail: 0 });
  assert.equal(recording.state, 'connecting', 'and its click does not stop it');
  recording.cancel();
});

test('A pointer resting on the button or the keyboard focus gets an allowed microphone ready, and it is let go 3 seconds after they leave', async () => {
  const h = keepMicHarness();
  const recording = h.attach();
  h.handlers.pointerenter({ pointerType: 'mouse' });
  await h.clock.advance(100);
  h.handlers.pointerleave({ pointerType: 'mouse' });
  await h.clock.advance(1000);
  assert.equal(h.streams.length, 0, 'passing over it asks for nothing');
  h.handlers.pointerenter({ pointerType: 'mouse' });
  await h.clock.advance(200);
  assert.equal(h.streams.length, 1);
  assert.deepEqual(h.nodes[0].port.messages, [false], 'ready but off: nothing is recorded');
  h.handlers.click({ detail: 0 });
  await h.ticks();
  assert.equal(h.streams.length, 1, 'the recording uses it');
  recording.cancel();
  assert.equal(h.live(), 0, 'the press used up the intent: after the recording only the ready options hold the microphone');
  h.handlers.pointerenter({ pointerType: 'mouse' });
  await h.clock.advance(200);
  assert.equal(h.live(), 1);
  h.handlers.pointerleave({ pointerType: 'mouse' });
  await h.clock.advance(2900);
  assert.equal(h.live(), 1);
  await h.clock.advance(200);
  assert.equal(h.live(), 0, 'let go 3 seconds after the pointer left');
  h.handlers.pointerenter({ pointerType: 'touch' });
  await h.clock.advance(500);
  assert.equal(h.live(), 0, 'a finger has no such signal');

  const asks = keepMicHarness({ permission: 'prompt' });
  asks.attach();
  asks.handlers.pointerenter({ pointerType: 'mouse' });
  await asks.clock.advance(1000);
  assert.equal(asks.streams.length, 0, 'resting never brings up the permission question');
});

test('The start delays: how the microphone was found and the milliseconds of each step, the last 20, on this device', async () => {
  const h = keepMicHarness({ stay: null, tokenWaits: true });
  const recording = h.attach();
  const heard = [];
  h.sandbox.VoiceInput.onTimings(list => heard.push(list.length));
  FakeSocket.last = null;
  h.handlers.click({ detail: 0 });
  await h.ticks();
  await h.clock.advance(400);
  h.say();
  await h.clock.advance(100);
  h.tokens.shift()();
  await h.ticks();
  FakeSocket.last.onopen();
  await h.clock.advance(200);
  FakeSocket.last.receive(header('task-started'));
  recording.stop();
  FakeSocket.last.receive(header('task-finished'));
  h.handlers.click({ detail: 0 });
  await h.ticks();
  h.say();
  await h.clock.advance(400);
  recording.cancel();
  const [second, first] = h.sandbox.VoiceInput.timings;
  assert.deepEqual([first.kind, first.mic, first.ready, first.sent], ['cold', 400, 700, 700]);
  assert.deepEqual([second.kind, second.mic, second.sent], ['after', 0, null]);
  assert.deepEqual(heard, [1, 2]);
  assert.equal(JSON.parse(h.store.get('voice-start-times')).length, 2);
  assert.deepEqual(Object.keys(first).sort(), ['at', 'blocks', 'chars', 'end', 'kind', 'mic', 'ms', 'peak', 'rate', 'ready', 'results', 'sent', 'zero'], 'numbers and fixed words only');
  assert.deepEqual([first.peak, first.blocks, first.zero, first.results, first.chars, first.rate, first.end], [0.1, 1, 0, 0, 0, 16000, 'done']);
  assert.equal(second.end, 'cancel');
});

test('A recording of at least a second with only zeros says that the microphone gave no sound and lets its graph go', async () => {
  const said = 'No sound from the microphone. Check the input device in the system\'s sound settings.';
  const h = keepMicHarness({ stay: null });
  const recording = h.attach();
  const run = async (level, ms, end = () => recording.stop()) => {
    FakeSocket.last = null;
    h.notices.length = 0;
    h.handlers.click({ detail: 0 });
    await h.ticks();
    FakeSocket.last.onopen();
    FakeSocket.last.receive(header('task-started'));
    const block = () => h.nodes.at(-1).port.onmessage({ data: new Float32Array(1600).fill(level) });
    block();
    await h.clock.advance(ms);
    block();
    end();
    if (recording.state !== 'idle') h.finished();
    return h.sandbox.VoiceInput.timings[0];
  };
  const low = await run(0.0001, 1500);
  assert.deepEqual([low.zero, low.blocks, h.notices.length], [0, 2, 0], 'quiet is not silent');
  assert.equal(h.live(), 1, 'it stays ready');
  const short = await run(0, 900);
  assert.deepEqual([short.peak, short.zero, short.ms, h.notices.length], [0, 2, 900, 0], 'under a second: nothing is said');
  await run(0, 1500, () => recording.cancel());
  assert.deepEqual(h.notices, [], 'a cancelled recording says nothing');
  const silent = await run(0, 1500);
  assert.deepEqual([silent.peak, silent.blocks, silent.zero, silent.ms, silent.end], [0, 2, 2, 1500, 'done']);
  assert.deepEqual(h.notices, [said]);
  assert.equal(h.live(), 0, 'a silent graph is not kept ready');
  const before = h.streams.length;
  await run(0.1, 100);
  assert.equal(h.streams.length, before + 1, 'the next recording makes a new one');
});

test('The start delays model keeps 20 valid entries, newest first', () => {
  const entry = at => ({ at, kind: 'cold', mic: 100.4, sent: null, ready: null });
  let list = [];
  for (let at = 1; at <= 25; at += 1) list = VoiceInput.addTiming(list, entry(at));
  assert.deepEqual([list.length, list[0].at, list.at(-1).at, list[0].mic], [20, 25, 6, 100]);
  assert.equal(VoiceInput.addTiming(list, { at: 1, kind: 'cold', mic: null }), list, 'nothing without a live microphone');
  assert.deepEqual(VoiceInput.parseTimings('not json'), []);
  assert.deepEqual(VoiceInput.parseTimings(JSON.stringify([entry(1), { kind: 'x' }, null])).length, 1);
});

test('The start delays keep what a recording heard and got, and leave out what has another type or is out of range', () => {
  const old = { at: 1, kind: 'cold', mic: 100, sent: null, ready: null };
  assert.deepEqual(VoiceInput.parseTimings(JSON.stringify([old])), [old], 'an entry without the fields');
  const full = { ...old, ms: 2100, peak: 0.313, blocks: 700, zero: 0, results: 3, chars: 12, rate: 48000, trackRate: 44100, muted: true, ctx: 'suspended', end: 'timeout', provider: 'tencent' };
  assert.deepEqual(VoiceInput.parseTimings(JSON.stringify([full])), [full]);
  assert.equal(VoiceInput.addTiming([], { ...old, peak: 0.31254, ms: 99.6 })[0].peak, 0.313);
  const wrong = { ms: -1, peak: 1.5, blocks: 2.5, zero: '0', results: null, chars: 'hello', rate: 10, trackRate: 1e9, muted: 'yes', ctx: 'running', end: 'other', provider: 'x', text: 'words' };
  assert.deepEqual(VoiceInput.parseTimings(JSON.stringify([{ ...old, ...wrong }])), [old]);
});

test('A slow token loses no first words: the early audio is kept whole, and when it is full the recording stops with what it holds', async () => {
  const h = keepMicHarness({ tokenWaits: true });
  const recording = h.attach();
  FakeSocket.last = null;
  h.handlers.click({ detail: 0 });
  await h.ticks();
  for (let i = 0; i < 300; i += 1) h.say(100); // 30 seconds before the token
  assert.equal(recording.state, 'listening');
  h.tokens.shift()();
  await h.ticks();
  FakeSocket.last.onopen();
  FakeSocket.last.receive(header('task-started'));
  assert.equal(FakeSocket.last.sent.filter(item => typeof item !== 'string').length, 299, 'all of it is sent, from the first word (the last tenth of a second is still being filled)');
  await h.clock.advance(400);
  recording.cancel();

  FakeSocket.last = null;
  h.handlers.click({ detail: 0 });
  await h.ticks();
  for (let i = 0; i < 602; i += 1) if (recording.state !== 'stopping') h.say(100);
  assert.equal(recording.state, 'stopping', 'full after 60 seconds: it stops instead of dropping');
  assert.equal(h.notices.length, 1);
  h.tokens.shift()();
  await h.ticks();
  FakeSocket.last.onopen();
  FakeSocket.last.receive(header('task-started'));
  assert.equal(FakeSocket.last.sent.filter(item => typeof item !== 'string').length, 600);
  await h.clock.advance(400);
  recording.cancel();
});
