// Measures how much of what is said the voice input loses at the start ("The start of a recording" in docs/design/page-files-and-settings.md), with
// Chromium's fake microphone playing a file this script makes (tone bursts every 100 ms, rising in pitch), the real getUserMedia, AudioContext and
// AudioWorklet, and stand-ins for the token and the recognizer. For every case it prints the milliseconds from the press until the microphone is live
// and the milliseconds of signal, counted from the press, that never reached the recognizer. It fails when a case loses more than its limit, or when
// anything recorded after the microphone was live is dropped.
//
// A fake device starts much faster than a real microphone, so the cold cases are also run with getUserMedia delayed by 400 ms (a plausible real one).
// What real devices do is in Settings > Voice input ("Start delay").
//
// VOICE_SOURCE=<file> measures another version of public/js/voice-input.js and checks nothing (used for the "before" numbers).
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const before = process.env.VOICE_SOURCE;
const source = fs.readFileSync(before || path.join(root, 'public/js/voice-input.js'), 'utf8');
const registry = fs.readFileSync(path.join(root, 'public/js/local-keys.js'), 'utf8');

const RATE = 48000;
function clickTrain(seconds) {
  const samples = RATE * seconds;
  const data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + samples * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(RATE, 24); data.writeUInt32LE(RATE * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    const burst = Math.floor(i / (RATE / 10));
    const value = i % (RATE / 10) < RATE * 0.03 ? 0.4 * Math.sin(2 * Math.PI * (300 + 20 * burst) * i / RATE) : 0;
    data.writeInt16LE(Math.round(value * 32767), 44 + i * 2);
  }
  return data;
}

const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<textarea id="t"></textarea><button id="m" style="width:60px;height:60px;touch-action:none">mic</button>
<script>
const query = new URLSearchParams(location.search);
window.posted = []; window.received = []; window.press = null;
document.addEventListener('pointerdown', () => { if (window.press === null) window.press = performance.now(); }, true);
const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async constraints => { await new Promise(resolve => setTimeout(resolve, Number(query.get('gum') || 0))); return realGetUserMedia(constraints); };
const RealNode = window.AudioWorkletNode;
window.AudioWorkletNode = class extends RealNode { constructor(context, name) { super(context, name); this.port.addEventListener('message', event => window.posted.push({ t: performance.now(), ms: event.data.length / context.sampleRate * 1000 })); this.port.start(); } };
window.WebSocket = class {
  send(data) {
    if (typeof data !== 'string') { window.received.push({ t: performance.now(), ms: data.byteLength / 32 }); return; }
    if (data.includes('run-task')) setTimeout(() => this.onmessage({ data: JSON.stringify({ header: { event: 'task-started' } }) }), 250);
    if (data.includes('finish-task')) setTimeout(() => {
      window.done = true;
      this.onmessage({ data: JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence: { text: 'hello', sentence_id: 1, sentence_end: true } } } }) });
      this.onmessage({ data: JSON.stringify({ header: { event: 'task-finished' } }) });
    }, 20);
  }
  constructor() { setTimeout(() => this.onopen && this.onopen(), 20); }
  close() {}
};
</script><script src="/local-keys.js"></script><script src="/voice-input.js"></script>
<script>window.recording = VoiceInput.attach({ textarea: document.getElementById('t'), button: document.getElementById('m'), hold: query.has('hold'), readySound: query.has('chime') });
// Hold to talk is the page's shell (scripts/h5-shell/voice-hold.mjs): it takes the press that voice-input.js offers, starts the recording inside it and ends
// it at the release. This stands in for it. (An older voice-input.js, VOICE_SOURCE, has hold to talk of its own and never offers the press.)
if (query.has('hold')) document.addEventListener('voice-press', event => {
  event.preventDefault();
  void window.recording.start();
  event.target.addEventListener('pointerup', () => window.recording.stop(), { once: true });
});</script>`;

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
  if (pathname === '/local-keys.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(registry);
  if (pathname === '/voice-input.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source);
  if (pathname === '/api/speech/token') return void setTimeout(() => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ url: 'wss://speech.example/ws', token: 't', model: 'm', language: 'zh' })), 150);
  res.writeHead(404).end();
});

const PRESS_MS = 300; // how long a tap's button stays down
const SPEAK_MS = 1200;

async function main() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-voice-start-'));
  const wav = path.join(folder, 'clicks.wav');
  fs.writeFileSync(wav, clickTrain(20));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch({
    headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  const rows = [];
  const failures = [];

  async function open({ phone, query }) {
    const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
    await context.grantPermissions(['microphone'], { origin });
    const tab = await context.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto(`${origin}/?${query}`);
    const client = phone ? await context.newCDPSession(tab) : null;
    const box = await tab.locator('#m').boundingBox();
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const down = async () => {
      if (client) return client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      await tab.mouse.move(at.x, at.y);
      return tab.mouse.down();
    };
    const up = () => (client ? client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) : tab.mouse.up());
    return { context, tab, down, up, errors, at };
  }
  const idle = tab => tab.waitForFunction(() => window.recording.state === 'idle', null, { timeout: 15000 });
  const reset = tab => tab.evaluate(() => { window.posted = []; window.received = []; window.press = null; window.done = false; });

  // One recording, measured. Hold: press, speak, release. Tap: press for PRESS_MS, speak, click again.
  async function record({ tab, down, up }, hold) {
    await reset(tab);
    await down();
    if (hold) { await tab.waitForTimeout(SPEAK_MS + 600); await up(); } else { await tab.waitForTimeout(PRESS_MS); await up(); await tab.waitForTimeout(SPEAK_MS); await down(); await up(); }
    await idle(tab);
    return tab.evaluate(() => {
      const total = list => list.reduce((sum, item) => sum + item.ms, 0);
      const live = window.posted.length ? window.posted[0].t - window.press : null;
      const dropped = Math.max(0, total(window.posted) - total(window.received));
      return { live, dropped, lost: live === null ? null : Math.max(0, live - window.posted[0].ms) + dropped, recorded: total(window.received) };
    });
  }

  async function measure(name, { phone = false, hold = false, chime = false, gum = 0, prepare, limit }) {
    const query = new URLSearchParams({ gum: String(gum), ...(hold ? { hold: '1' } : {}), ...(chime ? { chime: '1' } : {}) });
    const session = await open({ phone, query });
    try {
      if (prepare) await prepare(session);
      const result = await record(session, hold);
      rows.push({ name, ...result });
      if (!before) {
        if (result.live === null) failures.push(`${name}: nothing was recorded`);
        else if (result.lost > limit) failures.push(`${name}: ${Math.round(result.lost)} ms lost, the limit is ${limit}`);
        // (The few blocks still on their way from the worklet when the button is let go are the end of the recording, a few milliseconds each.)
        if (result.dropped > 60) failures.push(`${name}: ${Math.round(result.dropped)} ms recorded and not sent`);
      }
      assert.deepEqual(session.errors, [], `${name}: no page errors`);
    } finally { await session.context.close(); }
  }

  // What an entry says of a recording's audio and results, and what is said when the microphone gives only zeros (a stream with nothing connected to it).
  async function heard() {
    for (const silent of [false, true]) {
      const session = await open({ phone: false, query: new URLSearchParams() });
      const { tab, down, up } = session;
      try {
        await tab.evaluate(zeros => {
          window.said = [];
          document.getElementById('m').addEventListener('voice-fail', event => { event.preventDefault(); window.said.push(event.detail.message); });
          if (!zeros) return;
          navigator.mediaDevices.getUserMedia = async () => { const audio = new AudioContext(); await audio.resume(); return audio.createMediaStreamDestination().stream; };
        }, silent);
        await down(); await up(); await tab.waitForTimeout(SPEAK_MS + 400); await down(); await up();
        await idle(tab);
        const { entry, said } = await tab.evaluate(() => ({ entry: window.VoiceInput.timings[0], said: window.said }));
        const label = `${silent ? 'silent' : 'normal'} microphone ${JSON.stringify(entry)}`;
        assert.ok(entry.blocks > 0 && entry.ms >= 1000, label);
        assert.deepEqual([entry.results, entry.chars, entry.end], [1, 5, 'done'], label);
        if (silent) {
          assert.deepEqual([entry.peak, entry.zero], [0, entry.blocks], label);
          assert.deepEqual(said, ['No sound from the microphone. Check the input device in the system\'s sound settings.'], label);
        } else {
          assert.ok(entry.peak > 0 && entry.zero < entry.blocks, label);
          assert.deepEqual(said, [], label);
        }
        assert.deepEqual(session.errors, [], `${label}: no page errors`);
        console.log(`  ${label}`);
      } finally { await session.context.close(); }
    }
  }

  try {
    for (const gum of [0, 400]) {
      const at = gum ? `, microphone ${gum} ms` : '';
      // Starting at the click instead of the press would add PRESS_MS to the tap cases: the limits leave less room than that.
      await measure(`computer tap, cold${at}`, { gum, limit: gum + 250 });
      await measure(`computer tap, cold, chime${at}`, { gum, chime: true, limit: gum + 250 });
      await measure(`phone hold, cold${at}`, { phone: true, hold: true, gum, limit: gum + 250 });
      await measure(`phone hold, cold, chime${at}`, { phone: true, hold: true, chime: true, gum, limit: gum + 250 });
    }
    const kept = async ({ tab }) => { await tab.evaluate(() => window.VoiceInput.setKeepWarm(true)); await tab.waitForTimeout(900); };
    await measure('computer tap, kept ready', { gum: 400, prepare: kept, limit: 100 });
    await measure('phone hold, kept ready', { phone: true, hold: true, gum: 400, prepare: kept, limit: 100 });
    await measure('computer tap, kept ready, chime', { gum: 400, chime: true, prepare: kept, limit: 100 });
    const first = hold => async session => { await record(session, hold); await session.tab.waitForTimeout(1000); };
    await measure('computer tap, second recording', { gum: 400, prepare: first(false), limit: 100 });
    await measure('phone hold, second recording', { phone: true, hold: true, gum: 400, prepare: first(true), limit: 100 });
    await measure('computer tap, pointer rested first', { gum: 400, prepare: async ({ tab, at }) => { await tab.mouse.move(at.x, at.y); await tab.waitForTimeout(900); }, limit: 100 });

    console.log(`${before ? 'Before' : 'Now'}: milliseconds from the press until the microphone is live | milliseconds of signal lost (a tap's button is down ${PRESS_MS} ms)`);
    const ms = value => (value === null ? 'none' : String(Math.round(value)));
    for (const row of rows) console.log(`  ${row.name.padEnd(46)} live ${ms(row.live).padStart(5)} | lost ${ms(row.lost).padStart(5)} | dropped after live ${ms(row.dropped).padStart(4)}`);
    await levels(browser, origin);
    if (!before) await heard();
    assert.deepEqual(failures, []);
  } finally {
    await browser.close(); server.closeAllConnections(); server.close(); fs.rmSync(folder, { recursive: true, force: true });
  }
}

// The level of the first second, 100 ms at a time, with the browser's voice processing on (as the page asks) and off. Printed, not checked: a fake
// device with a test signal says little about how a real microphone's processing adapts.
async function levels(browser, origin) {
  const context = await browser.newContext();
  await context.grantPermissions(['microphone'], { origin });
  const tab = await context.newPage();
  await tab.goto(`${origin}/none`);
  for (const on of [true, false]) {
    const list = await tab.evaluate(async processing => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: processing, noiseSuppression: processing, autoGainControl: processing } });
      const audio = new AudioContext();
      await audio.resume();
      const node = audio.createScriptProcessor(1024, 1, 1);
      const samples = [];
      node.onaudioprocess = event => samples.push(...event.inputBuffer.getChannelData(0));
      audio.createMediaStreamSource(stream).connect(node);
      node.connect(audio.destination);
      while (samples.length < audio.sampleRate) await new Promise(resolve => setTimeout(resolve, 50));
      stream.getTracks().forEach(track => track.stop());
      const size = audio.sampleRate / 10;
      await audio.close();
      return Array.from({ length: 10 }, (_, index) => Math.sqrt(samples.slice(index * size, (index + 1) * size).reduce((sum, value) => sum + value * value, 0) / size));
    }, on);
    console.log(`  level of the first second, processing ${on ? 'on ' : 'off'} (rms per 100 ms): ${list.map(value => value.toFixed(3)).join(' ')}`);
  }
  await context.close();
}

main().catch(error => { console.error(error); process.exit(1); });
