// Listen, the recent-words radio of the Learn page ("Listen" in docs/design/learn-english-page.md; LearnListen.jsx, learn-listen.mjs,
// learn-listen-api.mjs), in real Chromium with every route mocked (the server half is docs/design/learn-english-listen.md). The page's audio
// element is a stand-in that plays in fast time (window.audioSpeed seconds of audio per real second; 0 holds it), records each source, play, pause
// and seek, and ends a track at its duration; navigator.mediaSession, MediaMetadata and navigator.audioSession are recording stubs. The engine
// has no coach (its GET answers 404), so the Learn home is there.
// - 390x844 touch: the Listen card of the home; the player full screen; the mix being written ("Writing your listening…"), then the tracks, the
//   summary and the words not used; Play all (the WAV URL of track 1, the Media Session title and handlers, the audio session 'playback'); the
//   next track by itself at the end of one; pause; a tap on a line seeks to its cue; the words of the current line marked; the slider; repeat
//   off / all / track (a repeated track plays again); Slow (the slow WAV and cues, from the same line); the lock screen's next track and seek;
//   the mini bar (back), still playing in another Learn screen, a practice session pausing it, back to full; closing it stops the sound and gives
//   the audio session and the Media Session back.
// - Errors and the ranges: no Bailian key (the card and its button to the Learn voice settings), no model (503), 409 from the make, an engine
//   without Listen (404), no words; today's mix reused (no make); 14 days chosen (asked again, and saved in the shared settings only when the
//   server knows `listen_days`); Make a new mix (fresh).
// - 1440x900: the side panel right of the Learn page (the page narrows), the mini bar under it, Escape, and ?learn=listen.
// - The interaction pass: opening Listen makes nothing by itself (the newest stored mix, also of an earlier day, plays; "Make today's mix" / "Make a mix"
//   with its caption); Replay line, repeat "Line" (the cycle Off, All, Track, Line), a tap on the playing track pauses it; the word sheet (a bottom sheet
//   on a phone, a popover on a computer) with Hear it and Add to review while the sound goes on; the player lives in the shell: leaving Learn keeps the
//   sound and shows the mini bar on Sessions and Attention, Close unloads, the terminal refits once when the bar comes and goes; the position is
//   remembered across a reload (nothing plays by itself, Continue resumes); the keys of a computer; the return from the voice settings.
// H5_SHOT_DIR=<dir> saves listen-*.png.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { backCloses } = require('./h5-back-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { phoneGo, openAttention } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const AT = new Date(Date.now() - 86400000).toISOString();

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }] };
const card = (id, en) => ({ id, kind: 'word', en, zh: 'z', source: 'lookup', context: '', due_at: AT, interval_days: 0, ease: 2.5, reps: 0, lapses: 0, last_result: null, last_at: null, suspended: false, created_at: AT });
const SUMMARY = { due: 2, new_today: 0, done_today: 0, goal: 20, streak: 1, words: 3, sentences: 0, mistakes: 0, chats: 0, collecting: true, starter: 'dev' };
const SETTINGS = { collect: true, daily_goal: 20, starter: 'dev', audio_words: false, audio_sentences: false, audio_sentences_at: 'after', audio_repeat: 1, audio_pause: 1, audio_speed: 'normal', audio_stop_on_typing: true, voice_engine: 'system', voice_id_bailian: 'Cindy_v3.1', voice_region: 'beijing' };
const WORDS = [{ id: 1, word: 'deploy', zh: 'z1', wrong: 0 }, { id: 2, word: 'expire', zh: 'z2', wrong: 1 }, { id: 3, word: 'cache', zh: 'z3', wrong: 0 }];
const SET = {
  id: 's1', created_at: new Date().toISOString(), days: 7, words: WORDS.slice(0, 2),
  tracks: [
    { id: 't1', kind: 'dialogue', title: 'Morning standup', zh_gist: 'gist one', lines: [{ speaker: 'A', text: 'Did you deploy the fix?' }, { speaker: 'B', text: 'Yes, but the token expired.' }, { speaker: 'A', text: 'Then try again.' }], words_used: [1, 2] },
    { id: 't2', kind: 'story', title: 'The long night', zh_gist: 'gist two', lines: [{ text: 'She deployed at midnight.' }, { text: 'Nothing broke.' }, { text: 'She slept well.' }], words_used: [1] },
    { id: 't3', kind: 'story', title: 'Old keys', zh_gist: '', lines: [{ text: 'The key expires today.' }, { text: 'Make a new one.' }, { text: 'Done.' }], words_used: [2] },
  ],
};
// Noon of the calendar day before today (local time): "30 hours ago" is two days ago when the script runs between midnight and 06:00.
const YESTERDAY = (() => { const at = new Date(); at.setDate(at.getDate() - 1); at.setHours(12, 0, 0, 0); return at.toISOString(); })();
const SETS = { s1: SET, s0: { ...SET, id: 's0', created_at: YESTERDAY, tracks: SET.tracks.map(track => ({ ...track, id: `y${track.id}` })) } };
const DURATION = { normal: 4, slow: 6 };
const cuesFor = speed => ({ duration: DURATION[speed], cues: [0, 1, 2].map(i => ({ i, start: (i * DURATION[speed]) / 3, end: ((i + 1) * DURATION[speed]) / 3 - 0.2 })) });
function wav() {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(40, 4); head.write('WAVE', 8, 'latin1'); head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(24000, 24); head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1'); head.writeUInt32LE(4, 40);
  return Buffer.concat([head, Buffer.alloc(4)]);
}
const pageErrors = [];

function learnMock(options = {}) {
  const cardOf = (id, en, extra = {}) => ({ id, kind: 'word', en, zh: `v. ${en}-meaning`, phonetic: `/${en}/`, suspended: false, ...extra });
  const mock = { settings: { ...SETTINGS, ...(options.settings || {}) }, ready: options.ready || { voice: true, model: true }, words: options.words || WORDS, sets: options.sets || [],
    cards: options.cards || [cardOf(1, 'deploy')], keySaved: false,
    makeDelay: options.makeDelay ?? 600, makeError: options.makeError || null, makeBusy: Boolean(options.makeBusy), notListen: Boolean(options.notListen), requests: [] };
  mock.handle = async (p, method, url, body) => {
    mock.requests.push({ method, path: p, search: url.search, body });
    if (p.startsWith('/api/learn/listen/') && mock.notListen) return [404, { error: 'Not found' }];
    if (p === '/api/learn/listen/words') return { words: mock.words, days: url.searchParams.get('days'), ready: mock.ready };
    if (p === '/api/learn/listen/sets') return { sets: mock.sets };
    const one = p.match(/^\/api\/learn\/listen\/sets\/(\w+)$/);
    if (one && SETS[one[1]]) return { set: SETS[one[1]], missing: [3] };
    if (p === '/api/learn/listen/make') {
      await new Promise(resolve => setTimeout(resolve, mock.makeDelay));
      if (mock.makeBusy) return [409, { error: 'A listening set is being made. Wait for it to finish.', code: 'LISTEN_BUSY' }];
      if (mock.makeError) return mock.makeError;
      return { set: { ...SET, days: body.days, id: 's1' }, missing: [3] };
    }
    if (p === '/api/learn/listen/cues') {
      if (mock.cuesGate) await mock.cuesGate.promise;
      return cuesFor(url.searchParams.get('speed') === 'slow' ? 'slow' : 'normal');
    }
    if (p === '/api/learn/summary') return { ...SUMMARY };
    if (p === '/api/learn/settings' && method === 'GET') return mock.settings;
    if (p === '/api/learn/settings' && method === 'PUT') { mock.settings = { ...mock.settings, ...body }; return mock.settings; }
    if (p === '/api/learn/queue') return { cards: [card(1, 'deploy'), card(2, 'expire')] };
    if (p === '/api/learn/mistakes') return { cards: [], total: 0 };
    if (p === '/api/learn/meaning') return { zh: 'z' };
    if (p === '/api/learn/cards' && method === 'GET') { const q = (url.searchParams.get('q') || '').toLowerCase(); return { cards: mock.cards.filter(item => item.en.toLowerCase().includes(q)), total: 1 }; }
    if (p === '/api/learn/cards' && method === 'POST') { const made = cardOf(100 + mock.cards.length, body.en); mock.cards.push(made); return { card: made, created: true }; }
    const patched = p.match(/^\/api\/learn\/cards\/(\d+)$/);
    if (patched && method === 'PATCH') { const found = mock.cards.find(item => String(item.id) === patched[1]); Object.assign(found, body); return { card: found }; }
    if (p === '/api/learn/speech/status') return { bailian: { ready: mock.keySaved, reason: mock.keySaved ? null : 'no_key', has_key: mock.keySaved, workspace: '', voices: [], regions: ['beijing', 'singapore'] } };
    if (p === '/api/learn/speech/bailian-key' && method === 'PUT') { mock.keySaved = true; mock.ready = { voice: true, model: true }; return { bailian: { ready: true, reason: null, has_key: true, workspace: body.workspace, voices: [], regions: ['beijing', 'singapore'] } }; }
    return [404, { error: 'not mocked' }];
  };
  // Holds every answer of the cues route until release() is called (the cues arrive late).
  mock.holdCues = () => { let release; const promise = new Promise(resolve => { release = resolve; }); mock.cuesGate = { promise }; return () => { mock.cuesGate = null; release(); }; };
  mock.asked = suffix => mock.requests.filter(item => item.path === `/api/learn/listen/${suffix}`);
  return mock;
}

async function openPage(browser, { viewport = { width: 390, height: 844 }, touch = true, query = '', ...options } = {}) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const mock = learnMock(options);
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('h5-apps-pinned', JSON.stringify({ learn: 1, maps: 2, protos: 3 })); // Learn is pinned (the phone bar shows the first pin, the rail up to three; "Built in step 6" in docs/design/apps-built-steps-6-11.md)
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event); }, 50); }
      close() { this.readyState = 2; }
    };
    window.spoken = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      speak(u) { window.spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 30); }, cancel() {}, getVoices: () => [{ lang: 'en-US', name: 'Test', localService: true }],
      addEventListener() {}, removeEventListener() {}, speaking: false, pending: false,
    } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    // The audio element: fast time, a log of what it was asked.
    window.audioSpeed = 0;
    window.audioLog = [];
    window.audios = [];
    const durationOf = src => (src.includes('speed=slow') ? 6 : 4);
    window.Audio = class FakeAudio extends EventTarget {
      constructor() { super(); this._src = ''; this.paused = true; this._t = 0; this.duration = NaN; this.readyState = 0; this.preload = ''; this.playbackRate = 1; this.timer = null; window.audios.push(this); }
      get src() { return this._src; }
      set src(value) {
        this._src = new URL(value, location.href).href;
        this.stop(); this.readyState = 0; this.duration = NaN; this._t = 0;
        window.audioLog.push({ type: 'src', src: this._src });
        const asked = this._src;
        setTimeout(() => { if (this._src !== asked) return; this.duration = durationOf(asked); this.readyState = 4; this.fire('loadedmetadata'); this.fire('durationchange'); this.fire('canplay'); }, 20);
      }
      removeAttribute(name) { if (name === 'src') { this._src = ''; this.stop(); window.audioLog.push({ type: 'src', src: '' }); } }
      load() {}
      get currentTime() { return this._t; }
      set currentTime(value) { this._t = value; window.audioLog.push({ type: 'seek', at: value }); this.fire('timeupdate'); this.fire('seeked'); }
      play() {
        if (!this._src) return Promise.reject(Object.assign(new Error('no source'), { name: 'NotSupportedError' }));
        window.audioLog.push({ type: 'play', src: this._src });
        this.paused = false; this.fire('play');
        clearInterval(this.timer);
        this.timer = setInterval(() => this.tick(), 40);
        setTimeout(() => { if (!this.paused) this.fire('playing'); }, 0);
        return Promise.resolve();
      }
      stop() { clearInterval(this.timer); if (!this.paused) { this.paused = true; this.fire('pause'); } }
      pause() { if (!this.paused) window.audioLog.push({ type: 'pause' }); this.stop(); }
      tick() {
        if (this.readyState < 1 || !window.audioSpeed) return;
        this._t += 0.04 * window.audioSpeed;
        if (this._t >= this.duration) { this._t = this.duration; clearInterval(this.timer); this.paused = true; this.fire('timeupdate'); this.fire('pause'); this.fire('ended'); return; }
        this.fire('timeupdate');
      }
      fire(name) { this.dispatchEvent(new Event(name)); }
    };
    // Media Session and Audio Session stand-ins.
    window.ms = { handlers: {}, metadata: [], positions: [], states: [] };
    const session = {
      setActionHandler(name, fn) { window.ms.handlers[name] = fn; },
      setPositionState(state) { window.ms.positions.push(state); },
      set metadata(value) { this._m = value; window.ms.metadata.push(value ? { title: value.title, artist: value.artist, album: value.album } : null); },
      get metadata() { return this._m; },
      set playbackState(value) { window.ms.states.push(value); },
    };
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
    window.MediaMetadata = class { constructor(init) { Object.assign(this, init); } };
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: { type: 'auto' } });
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/learn/listen/audio') { mock.requests.push({ method, path: p, search: url.search }); return route.fulfill({ status: 200, contentType: 'audio/wav', body: wav() }); }
    if (p.startsWith('/api/learn/')) {
      let body = null;
      try { body = route.request().postData() ? JSON.parse(route.request().postData()) : null; } catch { body = null; }
      const out = await mock.handle(p, method, url, body);
      return Array.isArray(out) ? json(out[1], out[0]) : json(out);
    }
    if (p === '/api/system/update-status' || p === '/api/system/check-update') return json({ status: 'idle', local_version: '1.0.0', install_type: 'git', log: [] });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity' || p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/attention' && method === 'GET') return json({ items: [], host: 'T01' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5${query}`);
  return { context, page, mock };
}

const text = (page, selector) => page.locator(selector).first().evaluate(el => el.textContent.replace(/\s+/g, ' ').trim());
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const waitFor = async (check, message, timeout = 5000) => {
  const end = Date.now() + timeout;
  for (;;) { if (await check()) return; if (Date.now() > end) throw new Error(`timed out: ${message}`); await new Promise(resolve => setTimeout(resolve, 40)); }
};
const log = page => page.evaluate(() => window.audioLog);
const lastSrc = async page => { const all = (await log(page)).filter(item => item.type === 'src'); return all.length ? all[all.length - 1].src : null; };
// The target of the last seek: the playing audio goes on ticking after a seek, so its time is not a stable thing to wait for under load.
const lastSeek = async page => { const seeks = (await log(page)).filter(item => item.type === 'seek'); return seeks.length ? seeks[seeks.length - 1].at : null; };
const audioState = page => page.evaluate(() => { const a = window.audios[window.audios.length - 1]; return a ? { paused: a.paused, t: a._t, src: a._src } : null; });
const speed = (page, value) => page.evaluate(v => { window.audioSpeed = v; }, value);
const tapOrClick = async (page, selector, touch) => { const el = page.locator(selector).first(); if (touch) await el.tap(); else await el.click(); };

async function toLearn(page) {
  await page.locator('.h5-header').waitFor({ state: 'visible' });
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await row.tap();
  await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await phoneGo(page, 'learn');
  await page.locator('#h5-learn-due').waitFor();
}
async function openListen(page) {
  await page.locator('#h5-learn-mode-listen').tap();
  await page.locator('#h5-learn-listen').waitFor();
}
// Opens Listen and makes the first mix with its button (nothing is made by opening it).
async function openAndMakeStart(page) {
  await openListen(page);
  await page.locator('#h5-learn-listen-make').tap();
}
async function openAndMake(page) {
  await openListen(page);
  await page.locator('#h5-learn-listen-make').tap();
  await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').nth(2).waitFor();
}
// The rows of the last resize the page sent on the terminal socket, and how many resizes it sent.
const termSent = page => page.evaluate(() => window.sockets.filter(s => s.url.includes('/terminal/ws')).flatMap(s => s.sent).map(item => { try { return JSON.parse(item); } catch { return null; } }).filter(item => item && item.type === 'resize'));
const termReady = async page => {
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.evaluate(() => window.sockets.filter(s => s.url.includes('/terminal/ws')).at(-1).onmessage?.({ data: JSON.stringify({ type: 'history', data: 'ready $ ', cols: 40, rows: 20 }) }));
  await page.waitForTimeout(400);
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── 390x844 touch: the whole way through ──
    {
      const { context, page, mock } = await openPage(browser);
      await toLearn(page);
      await termReady(page);
      assert.match(await text(page, '#h5-learn-mode-listen'), /Listen.*Recent-words radio/);
      await openListen(page);
      assert.equal(await text(page, '#h5-learn-listen-title'), 'Listen · Recent words');
      // Opening Listen makes nothing: no stored mix, so only the chips, the button and its caption.
      await page.locator('#h5-learn-listen-make').waitFor();
      await page.waitForTimeout(300);
      assert.equal(mock.asked('make').length, 0, 'opening Listen posts no make');
      assert.equal(await text(page, '#h5-learn-listen-make'), 'Make a mix');
      assert.equal(await text(page, '#h5-learn-listen-make-note'), '3 recent words · uses the model and the voice · about 1 to 3 minutes, you can leave and come back');
      assert.equal(await page.locator('#h5-learn-listen-play-all').count(), 0, 'nothing to play yet');
      assert.equal(await page.locator('#h5-learn-listen-range-7').getAttribute('aria-pressed'), 'true', '7 days by default');
      await page.locator('#h5-learn-listen-range-14').tap();
      await page.locator('#h5-learn-listen-make').waitFor();
      assert.equal(mock.asked('make').length, 0, 'choosing a range with no stored mix makes nothing either');
      await page.locator('#h5-learn-listen-range-7').tap();
      await page.locator('#h5-learn-listen-make').waitFor();
      await shot(page, 'listen-idle.png');
      await page.locator('#h5-learn-listen-make').tap();
      await page.locator('#h5-learn-listen-making').waitFor();
      assert.match(await text(page, '#h5-learn-listen-making'), /Writing your listening…/);
      await shot(page, 'listen-making.png');
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').nth(2).waitFor();
      assert.equal(mock.asked('words')[0].search, '?days=7&max=15');
      assert.equal(mock.asked('make').length, 1);
      assert.deepEqual(mock.asked('make')[0].body, { days: 7, max: 15, speed: 'normal' });
      assert.equal(await text(page, '#h5-learn-listen-mix'), 'Latest mix');
      assert.match(await text(page, '#h5-learn-listen-summary'), /^From today · 3 tracks · \d+ min$/);
      assert.equal(await text(page, '#h5-learn-listen-make'), 'Make a new mix', 'today\'s mix exists');
      assert.ok((await page.locator('#h5-learn-listen-make').getAttribute('class')).includes('MuiButton-contained'), 'the make button is the main action');
      assert.ok((await page.locator('#h5-learn-listen-play-all').getAttribute('class')).includes('MuiButton-outlined'), 'Play all is outlined');
      assert.match(await text(page, '#h5-learn-listen-missing'), /Not in this mix: cache/);
      assert.match(await text(page, '#h5-learn-listen-tracks .h5-learn-listen-track >> nth=0'), /Morning standup.*Dialogue/);
      assert.match(await text(page, '#h5-learn-listen-tracks .h5-learn-listen-track >> nth=1'), /The long night.*Story/);
      // Touch targets: the controls are at least 44px.
      for (const id of ['#h5-learn-listen-play', '#h5-learn-listen-prev', '#h5-learn-listen-next', '#h5-learn-listen-repeat', '#h5-learn-listen-replay', '#h5-learn-listen-speed-slow', '#h5-learn-listen-range-14', '#h5-learn-listen-back']) {
        const box = await page.locator(id).boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, `${id} is ${box.width}x${box.height}`);
      }
      await shot(page, 'listen-ready.png');

      // Play all: track 1's WAV from a tap, the Media Session title, the audio session for playback.
      await page.locator('#h5-learn-listen-play-all').tap();
      await waitFor(async () => (await audioState(page)).paused === false, 'playing');
      assert.equal(await lastSrc(page), `${ORIGIN}/api/learn/listen/audio?set=s1&track=t1&speed=normal`);
      assert.equal(await page.locator('#h5-learn-listen-play').getAttribute('data-playing'), 'true');
      const meta = await page.evaluate(() => window.ms.metadata.filter(Boolean).pop());
      assert.deepEqual(meta, { title: 'Morning standup', artist: 'T-Agent Learn', album: 'Listen · Recent words' });
      assert.equal(await page.evaluate(() => navigator.audioSession.type), 'playback');
      await waitFor(() => page.evaluate(() => window.ms.states.includes('playing')), 'playbackState playing');
      const handlers = await page.evaluate(() => Object.keys(window.ms.handlers).filter(name => typeof window.ms.handlers[name] === 'function').sort());
      assert.deepEqual(handlers, ['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward', 'seekto']);
      await waitFor(() => mock.asked('cues').some(item => item.search.includes('track=t1')), 'the cues of track 1');
      assert.ok(mock.asked('cues').some(item => item.search.includes('track=t2&speed=normal')), 'the next track asked for early');
      // The current line is line 0 with its recent word marked (deploy).
      assert.equal(await page.locator('#h5-learn-listen-line').getAttribute('data-line'), '0');
      assert.equal(await text(page, '#h5-learn-listen-line .h5-learn-listen-hit'), 'deploy');
      assert.equal(await page.locator('.h5-learn-listen-word[data-on="true"]').count(), 1);
      assert.equal(await text(page, '.h5-learn-listen-word[data-on="true"]'), 'deploy');
      // A word of the current line opens the word sheet, and the sentence is the one being read.
      await page.locator('#h5-learn-listen-line .h5-learn-listen-hit').tap();
      await page.locator('#h5-learn-listen-word-drawer').waitFor();
      assert.equal(await text(page, '#h5-learn-listen-word-source'), 'From track 1Did you deploy the fix?');
      await page.locator('#h5-learn-listen-sheet-close').tap();
      await page.locator('#h5-learn-listen-word-drawer').waitFor({ state: 'detached' });
      assert.equal((await audioState(page)).paused, false, 'playing while the sheet was open');
      // A tap on the track that is playing pauses it, and another tap resumes it (it is not started again).
      const srcs = (await log(page)).filter(item => item.type === 'src').length;
      await page.locator('.h5-learn-listen-track[data-index="0"]').tap();
      await waitFor(async () => (await audioState(page)).paused, 'a tap on the playing track pauses it');
      await page.locator('.h5-learn-listen-track[data-index="0"]').tap();
      await waitFor(async () => !(await audioState(page)).paused, 'and resumes it');
      assert.equal((await log(page)).filter(item => item.type === 'src').length, srcs, 'the track was not started again');
      // A tap on the next line seeks to its cue.
      await page.locator('.h5-learn-listen-line[data-line="1"]').tap();
      await waitFor(async () => (await page.locator('#h5-learn-listen-line').getAttribute('data-line')) === '1', 'line 1 current');
      assert.ok((await log(page)).some(item => item.type === 'seek' && Math.abs(item.at - 4 / 3) < 0.01), 'seeked to the cue of line 1');
      assert.equal(await text(page, '#h5-learn-listen-line .h5-learn-listen-hit'), 'expired', 'an inflection is marked');
      assert.equal(await text(page, '.h5-learn-listen-word[data-on="true"]'), 'expire');
      // Replay line: back to the start of the line being read (line 1 starts at 4/3 s).
      await page.evaluate(() => { window.audios[window.audios.length - 1]._t = 2.0; });
      const seeks = (await log(page)).filter(item => item.type === 'seek').length;
      await page.locator('#h5-learn-listen-replay').tap();
      await waitFor(async () => (await log(page)).filter(item => item.type === 'seek').slice(seeks).some(item => Math.abs(item.at - 4 / 3) < 0.01), 'replayed from the start of the line');
      assert.equal(await page.locator('#h5-learn-listen-replay').getAttribute('aria-label'), 'Replay this line');
      // The lock screen's seek keys go by line: back to the start of this line, then the line before; forward to the next line.
      await page.evaluate(() => { window.audios[window.audios.length - 1]._t = 2.4; });
      await page.evaluate(() => window.ms.handlers.seekbackward({ seekOffset: 10 }));
      await waitFor(async () => Math.abs((await audioState(page)).t - 4 / 3) < 0.01, 'seekbackward: the start of the line');
      await page.evaluate(() => { window.audios[window.audios.length - 1]._t = 1.5; });
      await page.evaluate(() => window.ms.handlers.seekbackward({ seekOffset: 10 }));
      await waitFor(async () => Math.abs((await audioState(page)).t) < 0.01, 'seekbackward again within a second: the line before');
      await page.evaluate(() => window.ms.handlers.seekforward({ seekOffset: 10 }));
      await waitFor(async () => Math.abs((await audioState(page)).t - 4 / 3) < 0.01, 'seekforward: the next line');
      // The gist.
      await page.locator('#h5-learn-listen-gist-toggle').tap();
      assert.equal(await text(page, '#h5-learn-listen-gist'), 'gist one');
      await shot(page, 'listen-playing.png');
      // Pause and play.
      await page.locator('#h5-learn-listen-play').tap();
      await waitFor(async () => (await audioState(page)).paused, 'paused');
      assert.equal(await page.locator('#h5-learn-listen-play').getAttribute('aria-label'), 'Play');
      await waitFor(() => page.evaluate(() => window.ms.states[window.ms.states.length - 1] === 'paused'), 'playbackState paused');
      await page.locator('#h5-learn-listen-play').tap();
      await waitFor(async () => !(await audioState(page)).paused, 'playing again');
      // The slider (keyboard: Home goes to the start).
      await page.locator('#h5-learn-listen-seek input').focus();
      await page.keyboard.press('Home');
      await waitFor(async () => (await audioState(page)).t === 0, 'seeked to 0 with the slider');
      // The lock screen's seek.
      await page.evaluate(() => window.ms.handlers.seekto({ seekTime: 3 }));
      assert.equal((await audioState(page)).t, 3);
      assert.ok((await page.evaluate(() => window.ms.positions)).some(state => state.duration === 4 && state.position === 3), 'position state after a seek');

      // Auto-advance: track 1 ends, track 2 starts by itself.
      await speed(page, 20);
      await waitFor(async () => (await lastSrc(page)).includes('track=t2'), 'track 2 by itself');
      await waitFor(async () => !(await audioState(page)).paused, 'track 2 playing');
      assert.equal(await page.locator('.h5-learn-listen-track[data-index="1"]').getAttribute('aria-current'), 'true');
      await speed(page, 0);
      // Repeat: the playlist loops (all) at first; then track -> off -> all. A repeated track plays again from the start.
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'all');
      await page.locator('#h5-learn-listen-repeat').tap();
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'track');
      const plays = (await log(page)).filter(item => item.type === 'play').length;
      await page.evaluate(() => { window.audios[window.audios.length - 1].currentTime = 3.9; });
      await speed(page, 20);
      await waitFor(async () => (await log(page)).filter(item => item.type === 'play').length > plays, 'played again');
      await speed(page, 0);
      assert.ok((await lastSrc(page)).includes('track=t2'), 'the same track');
      // The fourth state, Line: at the end of the line being read the player goes back to its start.
      await page.locator('#h5-learn-listen-repeat').tap();
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'line');
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('aria-label'), 'Repeat this line');
      assert.match(await text(page, '#h5-learn-listen-repeat'), /Line/);
      await waitFor(async () => !(await audioState(page)).paused, 'playing before the line repeat');
      await page.evaluate(() => { window.audios[window.audios.length - 1]._t = 1.4; });
      const loops = (await log(page)).filter(item => item.type === 'seek').length;
      await speed(page, 1); // real time: the 60 ms check sees the end of the line before the next one starts
      await waitFor(async () => (await log(page)).filter(item => item.type === 'seek').slice(loops).some(item => Math.abs(item.at - 4 / 3) < 0.01), 'the line starts again at its end', 8000);
      await speed(page, 0);
      assert.ok((await lastSrc(page)).includes('track=t2'), 'still the same track');
      await page.locator('#h5-learn-listen-repeat').tap();
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'off');
      // Slow: the slow WAV, from the line being read.
      await page.evaluate(() => { window.audios[window.audios.length - 1].currentTime = 2; }); // line 1 of 0..4
      await page.locator('#h5-learn-listen-speed-slow').tap();
      await waitFor(async () => (await lastSrc(page)).endsWith('track=t2&speed=slow'), 'the slow audio');
      await waitFor(() => mock.asked('cues').some(item => item.search === '?set=s1&track=t2&speed=slow'), 'the slow cues');
      await waitFor(async () => Math.abs((await audioState(page)).t - 2) < 0.01, 'from the start of line 1 at the slow speed (6 s / 3)');
      assert.equal(await page.locator('#h5-learn-listen-speed-slow').getAttribute('aria-pressed'), 'true');
      // The lock screen's next track.
      await page.evaluate(() => window.ms.handlers.nexttrack());
      await waitFor(async () => (await lastSrc(page)).endsWith('track=t3&speed=slow'), 'next track at the slow speed');
      assert.equal(await page.locator('#h5-learn-listen-next').isDisabled(), true, 'no next track after the last one without repeat');
      await page.locator('#h5-learn-listen-prev').tap();
      await waitFor(async () => (await lastSrc(page)).includes('track=t2'), 'previous track');

      // The word sheet (a bottom sheet on a phone) while the sound goes on: Hear it, Add to review.
      await waitFor(async () => !(await audioState(page)).paused, 'playing before the word sheet');
      await page.locator('.h5-learn-listen-word', { hasText: 'deploy' }).tap();
      await page.locator('#h5-learn-listen-word-drawer').waitFor();
      assert.equal(await text(page, '#h5-learn-listen-word-title'), 'deploy');
      assert.equal(await text(page, '#h5-learn-listen-word-phonetic'), '/deploy/');
      assert.equal(await text(page, '#h5-learn-listen-word-meaning'), 'v. deploy-meaning');
      assert.equal(await text(page, '#h5-learn-listen-word-source'), 'From track 2She deployed at midnight.');
      assert.equal(await text(page, '#h5-learn-listen-word-add'), 'In your review', 'the word is a card already');
      assert.equal(await page.locator('#h5-learn-listen-word-add').isDisabled(), true);
      await shot(page, 'listen-word-sheet.png');
      await page.locator('#h5-learn-listen-word-hear').tap();
      await waitFor(() => page.evaluate(() => window.spoken.includes('deploy')), 'Hear it says the word');
      assert.equal((await audioState(page)).paused, false, 'the mix plays on while the sheet is open');
      await page.locator('#h5-learn-listen-sheet-close').tap();
      await page.locator('#h5-learn-listen-word-drawer').waitFor({ state: 'detached' });
      await page.locator('.h5-learn-listen-word', { hasText: 'expire' }).tap();
      await page.locator('#h5-learn-listen-word-drawer').waitFor();
      assert.equal(await text(page, '#h5-learn-listen-word-add'), 'Add to review', 'no card for this word yet');
      assert.equal(await page.locator('#h5-learn-listen-word-phonetic').count(), 0, 'a missing phonetic line is left out');
      await page.locator('#h5-learn-listen-word-add').tap();
      await waitFor(() => mock.requests.some(item => item.method === 'POST' && item.path === '/api/learn/cards'), 'the card is added');
      const added = mock.requests.find(item => item.method === 'POST' && item.path === '/api/learn/cards').body;
      assert.deepEqual([added.kind, added.en, added.source], ['word', 'expire', 'lookup']);
      await waitFor(async () => (await text(page, '#h5-learn-listen-word-add')) === 'In your review', 'In your review after adding');
      assert.equal(await page.locator('#h5-learn-listen-word-add').isDisabled(), true);
      await page.locator('#h5-learn-listen-sheet-close').tap();
      await page.locator('#h5-learn-listen-word-drawer').waitFor({ state: 'detached' });

      // Back keeps it playing: the shell's mini bar sits right above the bottom navigation, and the terminal refits once.
      await waitFor(async () => !(await audioState(page)).paused, 'playing before the mini bar');
      const resizes = (await termSent(page)).length;
      const rowsBefore = (await termSent(page)).at(-1).rows;
      await page.locator('#h5-learn-listen-back').tap();
      await page.locator('#h5-listen-dock').waitFor();
      await page.waitForFunction(() => !document.querySelector('#h5-learn-listen'));
      await page.waitForTimeout(500);
      assert.equal((await audioState(page)).paused, false, 'still playing');
      assert.equal(await text(page, '#h5-listen-dock-title'), 'Track 2 · The long night');
      const mini = await page.locator('#h5-listen-dock').boundingBox();
      assert.ok(Math.abs(mini.y + mini.height - 844) <= 1, `the mini bar is the lowest row (${mini.y + mini.height})`);
      assert.equal(mini.height, 64);
      const home = await page.locator('#h5-learn .h5-learn-page').boundingBox();
      assert.ok(home.y + home.height <= mini.y + 1, 'the Learn page ends above the mini bar');
      const afterBar = await termSent(page);
      assert.equal(afterBar.length, resizes + 1, 'the terminal reports its size once when the bar appears');
      assert.ok(afterBar.at(-1).rows < rowsBefore, `the terminal made room for the bar (${rowsBefore} -> ${afterBar.at(-1).rows} rows)`);
      await shot(page, 'listen-mini.png');
      // Another Learn screen: it keeps playing; a practice session pauses it.
      await page.locator('#h5-learn-mode-mistakes').tap();
      await page.locator('#h5-learn-mode').waitFor();
      assert.equal((await audioState(page)).paused, false, 'plays on in Mistakes');
      await page.locator('#h5-learn-back').tap();
      await page.waitForFunction(() => !document.querySelector('#h5-learn-mode .h5-learn-mode-page'));
      await page.locator('#h5-learn-start').tap();
      await page.locator('#h5-learn-mode').waitFor();
      await waitFor(async () => (await audioState(page)).paused, 'a practice session pauses it');
      await page.locator('#h5-learn-back').tap();
      await page.waitForFunction(() => !document.querySelector('#h5-learn-mode .h5-learn-mode-page'));
      // The bar's play goes on; tapping the bar's text opens Listen again (the bar steps aside while Listen is on screen).
      await page.locator('#h5-listen-dock-play').tap();
      await waitFor(async () => !(await audioState(page)).paused, 'playing from the mini bar');
      await page.locator('#h5-listen-dock-open').tap();
      await page.locator('#h5-learn-listen').waitFor();
      await page.locator('#h5-listen-dock').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.h5-learn-listen-track[data-index="1"]').getAttribute('aria-current'), 'true', 'the same track');
      assert.equal((await audioState(page)).paused, false, 'the sound went on');
      // Make a new mix asks for a fresh one.
      await page.locator('#h5-learn-listen-make').tap();
      await waitFor(() => mock.asked('make').length === 2, 'a second make');
      assert.equal(mock.asked('make')[1].body.fresh, true);
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').nth(2).waitFor();
      await page.locator('#h5-learn-listen-play-all').tap();
      await waitFor(async () => !(await audioState(page)).paused, 'playing');
      // Leaving Learn keeps the sound: the bar is on Sessions and on Attention, the terminal's input is not covered.
      await page.locator('#h5-learn-listen-back').tap();
      await page.locator('#h5-listen-dock').waitFor();
      await phoneGo(page, 'sessions');
      await page.waitForFunction(() => !document.querySelector('#h5-learn'));
      assert.equal(await page.locator('#h5-listen-dock').isVisible(), true, 'the bar is on Sessions');
      assert.equal((await audioState(page)).paused, false, 'the sound went on when Learn closed');
      const bottom = await page.locator('#h5-bottom').boundingBox();
      const bar = await page.locator('#h5-listen-dock').boundingBox();
      assert.ok(bottom.y + bottom.height <= bar.y + 1, `the bottom row ends above the bar (${bottom.y + bottom.height} / ${bar.y})`);
      await shot(page, 'listen-mini-sessions.png');
      await phoneGo(page, 'attention');
      await page.locator('#h5-attention-sheet').waitFor();
      assert.equal(await page.locator('#h5-listen-dock').isVisible(), true, 'the bar is on Attention');
      const sheet = await page.locator('#h5-attention-sheet').boundingBox();
      assert.ok(sheet.y + sheet.height <= (await page.locator('#h5-listen-dock').boundingBox()).y + 1, 'the Attention page ends above the bar');
      assert.equal((await audioState(page)).paused, false);
      await phoneGo(page, 'sessions');
      // The Media Session still answers (the lock screen) with Learn gone.
      assert.equal(await page.evaluate(() => typeof window.ms.handlers.nexttrack), 'function');
      // Close: the sound stops and unloads, the audio session and the Media Session are given back, the terminal gets its room back (one resize).
      const closing = (await termSent(page)).length;
      await page.locator('#h5-listen-dock-close').tap();
      await page.locator('#h5-listen-dock').waitFor({ state: 'detached' });
      await page.waitForTimeout(500);
      const after = await audioState(page);
      assert.equal(after.paused, true);
      assert.equal(after.src, '');
      assert.equal(await page.evaluate(() => navigator.audioSession.type), 'auto', 'the audio session given back');
      assert.equal(await page.evaluate(() => Object.values(window.ms.handlers).every(fn => fn === null)), true, 'the Media Session handlers removed');
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--h5-listen-bar')), '');
      const closed = await termSent(page);
      assert.equal(closed.length, closing + 1, 'the terminal reports its size once when the bar goes');
      assert.equal(closed.at(-1).rows, rowsBefore, 'and has its rows back');
      await context.close();
    }
    // ── Errors ──
    {
      // No Bailian key (the words say so): nothing is made; the button opens Learn settings at the voice.
      const { context, page, mock } = await openPage(browser, { ready: { voice: false, model: true }, settings: { voice_engine: 'bailian' } });
      await toLearn(page);
      await openListen(page);
      await page.locator('#h5-learn-listen-no-voice').waitFor();
      assert.equal(mock.asked('make').length, 0);
      assert.equal(await page.locator('#h5-learn-listen-make').count(), 0, 'no make button without a voice');
      await shot(page, 'listen-no-voice.png');
      await page.locator('#h5-learn-listen-voice-settings').tap();
      await page.locator('#h5-learn-audio-card').waitFor();
      assert.equal(await page.locator('#h5-learn-listen').count(), 0);
      // Saving the voice key there brings the page back to Listen (it is not left closed).
      await page.locator('#h5-learn-voice-workspace').fill('llm-browser');
      await page.locator('#h5-learn-voice-key').fill('test-key-value');
      await page.locator('#h5-learn-voice-key-save').tap();
      await page.locator('#h5-learn-listen').waitFor();
      await page.locator('#h5-learn-listen-make').waitFor();
      await page.waitForFunction(() => !document.querySelector('#h5-learn-audio-card'), null, { timeout: 5000 }); // the voice settings are left
      assert.equal(mock.asked('make').length, 0, 'and still nothing is made by itself');
      await context.close();
    }
    for (const [makeError, id] of [[[503, { error: 'No translation model' }], '#h5-learn-listen-no-model'], [[409, { error: 'Bailian key missing or wrong' }], '#h5-learn-listen-no-voice'], [[500, { error: 'Something broke' }], '#h5-learn-listen-error']]) {
      const { context, page } = await openPage(browser, { makeError, makeDelay: 50 });
      await toLearn(page);
      await openAndMakeStart(page);
      await page.locator(id).waitFor();
      if (id === '#h5-learn-listen-error') assert.match(await text(page, id), /Something broke/);
      if (id === '#h5-learn-listen-no-model') assert.match(await text(page, id), /Set up the translation service in Settings/);
      await context.close();
    }
    // The three 409s of the make are told apart by the server's code: no voice, an older home (the existing cards).
    for (const [code, error, id] of [['LISTEN_NO_VOICE', 'Set up the Bailian voice in Learn settings to listen', '#h5-learn-listen-no-voice'], ['LISTEN_HOME_OLDER', 'The normal computer that keeps your learning data needs an update first', '#h5-learn-listen-error']]) {
      const { context, page } = await openPage(browser, { makeError: [409, { error, code }], makeDelay: 50 });
      await toLearn(page);
      await openAndMakeStart(page);
      await page.locator(id).waitFor();
      if (code === 'LISTEN_HOME_OLDER') assert.match(await text(page, id), /cannot make listening mixes yet/);
      await context.close();
    }
    {
      // A make is already running (Listen was closed during it and opened again): the page stays in the making state, the range chips and "Make a
      // new mix" cannot start another paid make, and the set the server finishes is shown, with no second make asked.
      const { context, page, mock } = await openPage(browser, { makeBusy: true, makeDelay: 20 });
      await toLearn(page);
      await openAndMakeStart(page);
      await page.locator('#h5-learn-listen-making').waitFor();
      assert.match(await text(page, '#h5-learn-listen-making'), /usually takes one to three minutes/);
      assert.doesNotMatch(await text(page, '#h5-learn-listen-making'), /10 to 60/);
      assert.equal(await page.locator('#h5-learn-listen-no-voice').count(), 0, 'busy is not "needs the voice"');
      await waitFor(async () => (await page.locator('#h5-learn-listen-ranges .MuiChip-root.Mui-disabled').count()) === 4, 'the range chips are disabled while a make runs');
      await page.locator('#h5-learn-listen-range-14').tap({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
      assert.equal(mock.asked('make').length, 1, 'no second make from a chip');
      assert.equal(await page.locator('#h5-learn-listen-making').count(), 1);
      mock.sets = [{ id: 's1', days: 7, created_at: new Date().toISOString() }];
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').first().waitFor({ timeout: 9000 });
      assert.equal(mock.asked('make').length, 1, 'the finished set is read, not made again');
      assert.ok(mock.asked('sets').length >= 2, 'GET /sets was polled');
      assert.equal(await page.locator('#h5-learn-listen-ranges .MuiChip-root.Mui-disabled').count(), 0);
      await context.close();
    }
    {
      const { context, page } = await openPage(browser, { notListen: true });
      await toLearn(page);
      await openListen(page);
      await page.locator('#h5-learn-listen-error').waitFor();
      assert.match(await text(page, '#h5-learn-listen-error'), /cannot make listening mixes yet/);
      await context.close();
    }
    {
      // No words in the range; then 14 days chosen (saved in the shared settings: this server knows listen_days).
      const { context, page, mock } = await openPage(browser, { words: [], settings: { listen_days: 3 } });
      await toLearn(page);
      await openListen(page);
      await page.locator('#h5-learn-listen-empty').waitFor();
      assert.match(await text(page, '#h5-learn-listen-empty'), /No words learned in the last 3 days/);
      assert.equal(await page.locator('#h5-learn-listen-range-3').getAttribute('aria-pressed'), 'true', 'the stored range');
      mock.words = WORDS;
      await page.locator('#h5-learn-listen-range-14').tap();
      await page.locator('#h5-learn-listen-make').tap();
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').first().waitFor();
      assert.equal(mock.asked('words').pop().search, '?days=14&max=15');
      assert.equal(mock.asked('make').pop().body.days, 14);
      await waitFor(() => mock.settings.listen_days === 14, 'saved as the shared listen_days');
      await context.close();
    }
    {
      // Today's mix is reused (no make); a server without listen_days is not told about the range.
      const { context, page, mock } = await openPage(browser, { sets: [{ id: 's1', days: 7, created_at: new Date().toISOString() }] });
      await toLearn(page);
      await openListen(page);
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').first().waitFor();
      assert.equal(mock.asked('make').length, 0);
      assert.equal(mock.asked('sets/s1').length, 1);
      await page.locator('#h5-learn-listen-range-due').tap();
      await page.locator('#h5-learn-listen-make').waitFor();
      assert.equal(mock.asked('make').length, 0, 'a range without a stored mix makes nothing by itself');
      await page.locator('#h5-learn-listen-make').tap();
      await waitFor(() => mock.asked('make').some(item => item.body.days === 'due'), 'due words');
      assert.equal(mock.requests.filter(item => item.method === 'PUT' && item.path === '/api/learn/settings' && 'listen_days' in (item.body || {})).length, 0);
      await context.close();
    }
    {
      // A stored mix of an earlier day is shown, playable, with its age; nothing is made; "Make today's mix" makes one (no `fresh`).
      const { context, page, mock } = await openPage(browser, { sets: [{ id: 's0', days: 7, created_at: YESTERDAY }] });
      await toLearn(page);
      await openListen(page);
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').nth(2).waitFor();
      assert.equal(mock.asked('make').length, 0, 'a stored mix of yesterday: no make');
      assert.equal(await text(page, '#h5-learn-listen-mix'), 'Latest mix');
      assert.match(await text(page, '#h5-learn-listen-summary'), /^From yesterday · 3 tracks · \d+ min$/);
      assert.equal(await text(page, '#h5-learn-listen-make'), "Make today's mix");
      assert.equal(await text(page, '#h5-learn-listen-make-note'), '3 recent words · uses the model and the voice · about 1 to 3 minutes, you can leave and come back');
      await shot(page, 'listen-yesterday.png');
      await page.locator('#h5-learn-listen-play-all').tap();
      await waitFor(async () => (await audioState(page)).paused === false, 'the stored mix plays');
      assert.equal(await lastSrc(page), `${ORIGIN}/api/learn/listen/audio?set=s0&track=yt1&speed=normal`);
      await page.locator('#h5-learn-listen-make').tap();
      await waitFor(() => mock.asked('make').length === 1, 'the button makes one');
      assert.deepEqual(mock.asked('make')[0].body, { days: 7, max: 15, speed: 'normal' });
      await context.close();
    }
    {
      // The position is remembered (mix, track, time, speed, repeat): after a reload nothing plays by itself, the Learn entry and Listen say
      // "Continue · Track N, m:ss", and a tap resumes there.
      const { context, page, mock } = await openPage(browser, { sets: [{ id: 's1', days: 7, created_at: new Date().toISOString() }] });
      await toLearn(page);
      await openListen(page);
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').nth(2).waitFor();
      assert.equal(await page.locator('#h5-learn-listen-continue').count(), 0, 'nothing remembered yet');
      await page.locator('.h5-learn-listen-track[data-index="1"]').tap();
      await waitFor(async () => (await audioState(page)).paused === false, 'playing track 2');
      await page.evaluate(() => { window.audios[window.audios.length - 1]._t = 2.5; });
      await page.locator('#h5-learn-listen-repeat').tap(); // all -> track
      await page.locator('#h5-learn-listen-speed-slow').tap();
      await waitFor(async () => (await lastSrc(page)).endsWith('track=t2&speed=slow'), 'slow');
      await page.locator('#h5-learn-listen-play').tap();
      await waitFor(async () => (await audioState(page)).paused, 'paused');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('h5-listen-position')));
      assert.deepEqual([saved.set, saved.track, saved.index, saved.speed, saved.repeat], ['s1', 't2', 1, 'slow', 'track']);
      assert.ok(saved.time > 0, `the time is kept (${saved.time})`);
      await page.reload();
      await toLearn(page);
      assert.equal(await page.evaluate(() => window.audios.length), 0, 'nothing is loaded after a reload');
      const note = await text(page, '#h5-learn-mode-listen');
      assert.match(note, /Continue · Track 2, 0:0\d/, `the Learn entry says Continue (${note})`);
      assert.equal(mock.asked('make').length, 0);
      await page.locator('#h5-learn-mode-listen').tap();
      await page.locator('#h5-learn-listen').waitFor();
      await waitFor(async () => (await lastSrc(page)) === `${ORIGIN}/api/learn/listen/audio?set=s1&track=t2&speed=slow`, 'the remembered track at the remembered speed');
      await waitFor(async () => Math.abs((await audioState(page)).t - saved.time) < 0.2, `from the remembered time ${saved.time}`);
      await waitFor(async () => (await audioState(page)).paused === false, 'the tap on Continue plays');
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'track', 'the repeat mode is remembered');
      assert.equal(await page.locator('#h5-learn-listen-speed-slow').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.h5-learn-listen-track[data-index="1"]').getAttribute('aria-current'), 'true');
      // The same inside Listen: reload, open Listen from the link, no autoplay, the Continue button resumes.
      await page.evaluate(() => { window.audios[window.audios.length - 1].pause(); });
      await page.goto(`${ORIGIN}/h5?learn=listen`);
      await page.locator('#h5-learn-listen-continue').waitFor();
      assert.match(await text(page, '#h5-learn-listen-continue'), /^Continue · Track 2, 0:0\d$/);
      assert.equal(await page.evaluate(() => window.audios.length), 0, 'no autoplay after the reload');
      await page.locator('#h5-learn-listen-continue').tap();
      await waitFor(async () => (await audioState(page)).paused === false, 'Continue resumes');
      assert.ok((await lastSrc(page)).endsWith('track=t2&speed=slow'));
      assert.equal(await page.locator('#h5-learn-listen-continue').count(), 0, 'the button goes once it plays');
      await context.close();
    }
    // ── 1440x900 touch: the title row keeps its touch height, and the side panel starts under it ──
    {
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: true, sets: [{ id: 's1', days: 7, created_at: new Date().toISOString() }] });
      await page.locator('#h5-nav-learn').click();
      await page.locator('#h5-learn-due').waitFor();
      await page.locator('#h5-learn-mode-listen').click();
      await page.locator('#h5-learn-listen[data-layout="side"]').waitFor();
      const side = await page.locator('#h5-learn-listen').boundingBox();
      const bar = await page.locator('#h5-learn [data-layer-bar]').boundingBox();
      assert.equal(side.y, bar.y + bar.height, 'under the title row of the panel, touch input mode');
      await backCloses(page, '#h5-learn-listen', '#h5-learn'); // the system's Back leaves the side panel, not Learn
      await context.close();
    }

    // ── 1440x900: the side panel, the keys, the word popover, the mini bar, Escape, ?learn=listen ──
    {
      const { context, page, mock } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false, sets: [{ id: 's1', days: 7, created_at: new Date().toISOString() }] });
      await page.locator('#h5-nav-learn').click();
      await page.locator('#h5-learn-due').waitFor();
      await page.locator('#h5-learn-mode-listen').click();
      await page.locator('#h5-learn-listen[data-layout="side"]').waitFor();
      await page.locator('#h5-learn-listen-tracks .h5-learn-listen-track').first().waitFor();
      assert.equal(mock.asked('make').length, 0);
      const side = await page.locator('#h5-learn-listen').boundingBox();
      const titleRow = await page.locator('#h5-learn [data-layer-bar]').boundingBox();
      assert.deepEqual([side.x, side.y, side.width, side.height], [1040, titleRow.y + titleRow.height, 400, 900 - titleRow.y - titleRow.height], 'under the title row of the panel');
      const learn = await page.locator('#h5-learn .h5-layer-body > :not(.h5-layer-bar)').first().boundingBox();
      assert.ok(learn.x + learn.width <= 1040, 'what is in the Learn panel moves beside the side panel');
      // The keys: Space play / pause, Left / Right the line, Shift the track, R the repeat mode.
      // The first Right comes before the cues of the track: it is kept, not turned into a seek by estimate, and applied at the real line start.
      const releaseCues = mock.holdCues();
      await page.keyboard.press('Space');
      await waitFor(async () => (await audioState(page)).paused === false, 'Space plays');
      assert.ok((await lastSrc(page)).includes('track=t1'));
      await waitFor(() => mock.asked('cues').some(item => item.search.includes('track=t1')), 'the cues of track 1 are asked for');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.evaluate(() => 1), 1);
      assert.equal(await lastSeek(page), null, 'no seek by an estimated start before the cues arrived');
      releaseCues();
      await waitFor(async () => Math.abs((await lastSeek(page)) - 4 / 3) < 0.01, 'Right before the cues: the next line at its real start');
      await page.keyboard.press('ArrowLeft');
      await waitFor(async () => Math.abs((await lastSeek(page)) - 0) < 0.01, 'Left: back to the first line');
      await page.keyboard.press('ArrowRight');
      await waitFor(async () => Math.abs((await lastSeek(page)) - 4 / 3) < 0.01, 'Right: the next line');
      await page.keyboard.press('ArrowRight');
      await waitFor(async () => Math.abs((await lastSeek(page)) - 8 / 3) < 0.01, 'Right again');
      await page.keyboard.press('ArrowLeft');
      await waitFor(async () => Math.abs((await lastSeek(page)) - 4 / 3) < 0.01, 'Left: the previous line');
      await page.keyboard.press('Shift+ArrowRight');
      await waitFor(async () => (await lastSrc(page)).includes('track=t2'), 'Shift+Right: the next track');
      await page.keyboard.press('Shift+ArrowLeft');
      await waitFor(async () => (await lastSrc(page)).includes('track=t1') || (await audioState(page)).t === 0, 'Shift+Left: the previous track');
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'all');
      await page.keyboard.press('r');
      await page.waitForFunction(() => document.getElementById('h5-learn-listen-repeat').getAttribute('data-repeat') === 'track');
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'track');
      await page.keyboard.press('R');
      await page.waitForFunction(() => document.getElementById('h5-learn-listen-repeat').getAttribute('data-repeat') === 'line');
      assert.equal(await page.locator('#h5-learn-listen-repeat').getAttribute('data-repeat'), 'line');
      await page.keyboard.press('Space');
      await waitFor(async () => (await audioState(page)).paused, 'Space pauses');
      // A field has the focus: the keys are left alone.
      await page.evaluate(() => { const input = document.createElement('input'); input.id = 'probe'; document.body.appendChild(input); input.focus(); });
      await page.keyboard.press('Space');
      await page.waitForTimeout(150);
      assert.equal((await audioState(page)).paused, true, 'Space in a field does not play');
      await page.evaluate(() => document.getElementById('probe').remove());
      // The word popover (a computer): a chip opens it, the sound goes on, Escape closes it before the panel.
      await page.keyboard.press('Space');
      await waitFor(async () => (await audioState(page)).paused === false, 'playing');
      await page.locator('.h5-learn-listen-word', { hasText: 'deploy' }).click();
      await page.locator('#h5-learn-listen-word-popover').waitFor();
      assert.equal(await page.locator('#h5-learn-listen-word-drawer').count(), 0, 'a popover on a computer');
      assert.equal(await text(page, '#h5-learn-listen-word-title'), 'deploy');
      await page.waitForFunction(() => document.getElementById('h5-learn-listen-word-add')?.textContent.trim() === 'In your review'); // the lookup of the word answers after the popover opens
      assert.equal(await text(page, '#h5-learn-listen-word-add'), 'In your review');
      await shot(page, 'listen-word-popover.png');
      await page.keyboard.press('Space');
      await page.waitForTimeout(150);
      assert.equal((await audioState(page)).paused, false, 'the keys of the player wait while the popover is open');
      await page.keyboard.press('Escape');
      await page.locator('#h5-learn-listen-word-popover').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#h5-learn-listen').count(), 1, 'Escape closed the popover, not the panel');
      assert.equal((await audioState(page)).paused, false);
      await shot(page, 'listen-wide.png');
      // Escape leaves the panel: the sound goes on and the shell's bar shows it along the bottom edge.
      await page.keyboard.press('Escape');
      await page.locator('#h5-listen-dock').waitFor();
      assert.equal(await page.locator('#h5-learn-listen').count(), 0);
      assert.equal(await page.locator('#h5-learn').count(), 1, 'Escape left the panel, not Learn');
      const bar = await page.locator('#h5-listen-dock').boundingBox();
      assert.deepEqual([bar.x, bar.y, bar.width, bar.height], [48, 844, 1392, 56]);
      const narrowed = await page.locator('#h5-learn').boundingBox();
      assert.equal(narrowed.y + narrowed.height, 844, 'the Learn page ends above the bar');
      assert.equal((await audioState(page)).paused, false);
      await shot(page, 'listen-wide-mini.png');
      // Closing Learn does not end the sound: the bar stays on the other destinations.
      await page.locator('#h5-learn-close').click();
      await page.waitForFunction(() => !document.querySelector('#h5-learn'));
      assert.equal((await audioState(page)).paused, false, 'Learn closed: the sound goes on');
      assert.equal(await page.locator('#h5-listen-dock').isVisible(), true);
      const app = await page.locator('.h5-app').boundingBox();
      const barNow = await page.locator('#h5-listen-dock').boundingBox();
      const bottom = await page.locator('#h5-bottom').boundingBox(); // no box while no session is open (no input row)
      assert.ok(app.y + app.height <= 900 + 1 && (!bottom || bottom.y + bottom.height <= barNow.y + 1), 'the terminal page ends above the bar');
      // Settings and the T-Attention panel leave room for the bar too (they once ran under its bottom 56px).
      await page.evaluate(() => window.H5UI.actions.openSettings());
      await page.locator('#h5-settings').waitFor({ state: 'visible' });
      const settingsBox = await page.locator('#h5-settings').boundingBox();
      assert.ok(settingsBox.y + settingsBox.height <= barNow.y + 1, `the Settings page ends above the bar (${settingsBox.y + settingsBox.height} / ${barNow.y})`);
      await page.evaluate(() => window.H5UI.actions.closeSettings());
      await page.locator('#h5-settings').waitFor({ state: 'detached' });
      await page.evaluate(() => window.H5UI.actions.openAttention());
      await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
      await page.waitForTimeout(400); // the sheet slides in
      const panelBox = await page.locator('#h5-attention-sheet .h5-attention-panel').boundingBox();
      assert.ok(panelBox.y + panelBox.height <= barNow.y + 1, `the T-Attention panel ends above the bar (${panelBox.y + panelBox.height} / ${barNow.y})`);
      await page.evaluate(() => window.H5UI.actions.closeAttention());
      await page.locator('#h5-listen-dock-play').click();
      await waitFor(async () => (await audioState(page)).paused, 'the bar pauses it');
      await page.locator('#h5-listen-dock-close').click();
      await page.locator('#h5-listen-dock').waitFor({ state: 'detached' });
      assert.equal((await audioState(page)).src, '');
      await context.close();
    }
    {
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false, query: '?learn=listen' });
      await page.locator('#h5-learn-listen[data-layout="side"]').waitFor();
      await context.close();
    }
    assert.deepEqual(pageErrors, []);
    console.log('h5 learn listen browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
