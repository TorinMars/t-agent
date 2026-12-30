// The choice bubbles of a held microphone (scripts/h5-shell/voice-hold.mjs, VoiceBubbles.jsx, voice-bubbles.mjs; "The choice bubbles of the microphone" in
// docs/design/page-terminal-and-bottom-bar.md) in real headless Chromium, the API mocked, the page's real xterm on a fake WebSocket, Chromium's fake microphone
// and a fake speech service.
// - A phone, 390 and 320 wide, real touches (CDP), English and Chinese: holding the microphone of the input row (and, with the row turned off, of the classic
//   bar) brings four separate pills and the listening line, inside
//   the screen and off the microphone; letting go in place sends as spoken, with no translation; each of the four bubbles does its outcome; sliding away sends nothing and
//   keeps the text; a tap records nothing; a cancelled touch and a hidden page stop without sending; without a translator two pills;
//   reduced motion.
// - A computer, a mouse: the input line's mic held (the caption is the listening line, the pills clear the line), Escape, a click for a hands-free recording
//   whose pills are buttons, a click on the microphone, Ctrl+'; the classic bar of a shell session (the input row turned off).
// - A chat's composer on a phone: the same microphone, the outcome goes out as a chat message or stays in the composer.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const fx = require('../test-support/claude-chat-fixtures');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://localhost:4611'; // localhost: the microphone needs a secure page
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const PILLS = ['spoken-box', 'translate-send', 'translate-box']; // from the microphone outward; "Send, as spoken" is the microphone itself
const pageErrors = [];

// The page's WebSocket: terminals are recorded in `window.sockets`, the speech service answers a finished recording with `window.lastWords`.
function fakeSockets(saved) {
  if (window === window.top && !sessionStorage.getItem('seeded')) {
    sessionStorage.setItem('seeded', '1');
    for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  }
  window.sockets = [];
  window.WebSocket = class {
    constructor(url) {
      this.url = url; this.readyState = 0; this.sent = []; this.speech = url.includes('speech.example');
      (this.speech ? (window.speech ||= []) : window.sockets).push(this);
      setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0);
    }
    send(data) {
      this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
      if (!this.speech || typeof data !== 'string') return;
      if (data.includes('run-task')) setTimeout(() => this.emit(JSON.stringify({ header: { event: 'task-started' } })), 20);
      // The speech service takes a moment to finish: the last words arrive after the release.
      if (data.includes('finish-task')) {
        setTimeout(() => {
          if (window.lastWords) this.emit(JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence: { text: window.lastWords, sentence_id: 1, sentence_end: true } } } }));
          this.emit(JSON.stringify({ header: { event: 'task-finished' } }));
        }, 120);
      }
    }
    close() { this.readyState = 3; }
    emit(data) { this.onmessage?.({ data }); }
  };
  window.WebSocket.OPEN = 1;
  window.WebSocket.CONNECTING = 0;
}

// A task with a Claude session and a plain shell. `server.config`: the Translation settings; `server.translations`: the texts asked to be translated.
async function openPage(browser, server, { viewport, touch = false, lang = 'en', reduced = false, terminal = 'Shell 1', classic = false }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? (touch ? 3 : 2) : 1, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(fakeSockets, { 'ta-lang': lang, 'h5-mouse-handle': JSON.stringify({ x: 1, y: 0.2 }), ...(classic ? { 'h5-input-block': 'off' } : {}) });
  await context.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {} });
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'claude', title: 'Claude 1', agent: 'claude' }, { terminal_id: 'shell', title: 'Shell 1' }]);
    if (url.pathname === '/api/translate') { server.translations.push(route.request().postDataJSON().text); return json({ text: 'Translated text', translated: true }); }
    if (url.pathname === '/api/speech/token') return json({ url: 'wss://speech.example/ws', token: 't', model: 'm', language: 'zh' });
    if (url.pathname === '/api/translate/config') return json(server.config);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: terminal });
  if (touch) {
    if (!(await row.count())) await page.locator('.h5-task-item').first().tap();
    await row.tap();
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  } else {
    if (!(await row.count())) await page.locator('.h5-task-item').first().click();
    await row.click();
  }
  await page.waitForFunction(() => window.sockets.length && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  // A Claude session has Claude's prompt between its two rules low on the screen: the input row lies on it.
  const claude = `${'\r\n'.repeat(14)}${'\u2500'.repeat(40)}\r\n\u276f\u00a0\r\n${'\u2500'.repeat(40)}\r\n  auto mode on\x1b[2A\r\x1b[2C`; // the cursor on the prompt row, as Claude Code leaves it
  await page.evaluate(data => window.sockets.at(-1).emit(JSON.stringify({ type: 'history', data, cols: 80, rows: 24 })), terminal === 'Claude 1' ? claude : `${'\r\n'.repeat(22)}ready $ `);
  await page.waitForTimeout(400);
  return { context, page, cdp: touch ? await context.newCDPSession(page) : null };
}

const rect = (page, selector) => page.evaluate(sel => {
  const node = document.querySelector(sel);
  if (!node) return null;
  const r = node.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}, selector);
const centre = r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `voice-bubbles-${name}.png`) }); } };
const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
// What is drawn: the pills (id, text, rectangle, chosen), the listening line and the root's phase.
const drawn = page => page.evaluate(() => {
  const r = node => { const b = node.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
  const rootNode = document.querySelector('.h5-voice-choices');
  const line = document.querySelector('[data-voice-status]');
  return {
    phase: rootNode ? rootNode.dataset.phase : null,
    pills: [...document.querySelectorAll('[data-voice-bubble]')].map(node => ({ id: node.dataset.voiceBubble, text: node.textContent, chosen: node.hasAttribute('data-chosen'), ...r(node) })),
    status: line ? { text: line.textContent, ...r(line) } : null,
    words: (line || document.querySelector('.h5-ib-caption'))?.textContent || '', // the listening line: the bubbles' own, else the row's caption
    screen: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
  };
});
const gone = page => page.locator('.h5-voice-choices').waitFor({ state: 'detached', timeout: 5000 });
const still = page => page.waitForFunction(() => document.getAnimations().every(animation => !String(animation.id).startsWith('h5-motion:voice')), null, { timeout: 3000 });
const boxIs = (page, value) => page.waitForFunction(want => document.getElementById('h5-translate-input').value === want, value, { timeout: 6000 });
const terminalSent = async page => (await page.evaluate(() => window.sockets.flatMap(socket => socket.sent))).filter(item => !item.startsWith('{')).join('|');
const focusInBox = page => page.evaluate(() => document.activeElement === document.getElementById('h5-translate-input'));
const recState = page => page.evaluate(() => document.getElementById('h5-voice').voiceInput.state);
const idle = page => page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'idle' && !window.H5UI.get().translating, null, { timeout: 8000 });
async function reset(page, server) {
  await idle(page);
  await page.evaluate(() => {
    const input = document.getElementById('h5-translate-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
    for (const socket of window.sockets) socket.sent.length = 0;
  });
  server.translations.length = 0;
}

// The pills against the screen and the microphone: all inside, none under the finger, none over another, the text readable (not cut).
async function checkPlace(page, mic, label, count = 3) {
  await still(page);
  const seen = await drawn(page);
  assert.equal(seen.pills.length, count, `${label}: ${count} pills`);
  const micRect = await rect(page, mic);
  seen.pills.forEach((pill, index) => {
    assert.ok(pill.left >= 7.5 && pill.right <= seen.screen.width - 7.5 && pill.top >= 7.5 && pill.bottom <= seen.screen.height - 7.5, `${label}: ${pill.id} is inside the screen ${JSON.stringify(pill)}`);
    assert.ok(!overlap(pill, micRect), `${label}: ${pill.id} is not on the microphone`);
    if (index) assert.ok(!overlap(pill, seen.pills[index - 1]), `${label}: ${pill.id} does not cover the pill before it`);
    assert.ok(pill.width > 40, `${label}: ${pill.id} has its text`);
  });
  const cut = await page.evaluate(() => [...document.querySelectorAll('[data-voice-bubble] .MuiChip-label')].filter(node => node.scrollWidth > node.clientWidth + 0.5).length);
  assert.equal(cut, 0, `${label}: no label is cut`);
  if (seen.status) {
    assert.ok(seen.status.left >= 7.5 && seen.status.right <= seen.screen.width - 7.5 && seen.status.top >= 7.5, `${label}: the listening line is inside the screen ${JSON.stringify(seen.status)}`);
    assert.ok(!seen.pills.some(pill => overlap(pill, seen.status)) && !overlap(seen.status, micRect), `${label}: the listening line covers nothing`);
  }
  return seen;
}

// ── A phone: real touches on the microphone `mic` ──
function phoneKit({ page, cdp }, server, mic = '#h5-voice') {
  const touch = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [] });
  // Holds the microphone with `words` to be recognised, until it records and the pills are there.
  async function hold(words, { pills = true } = {}) {
    await reset(page, server);
    await page.evaluate(value => { window.lastWords = value; }, words);
    const at = centre(await rect(page, mic));
    await touch('touchStart', at);
    await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
    if (pills) await page.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(450); // longer than a tap
    return at;
  }
  async function slide(from, to, steps = 6) {
    for (let step = 1; step <= steps; step += 1) await touch('touchMove', { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps });
  }
  async function onto(from, id) {
    const to = centre(await rect(page, `[data-voice-bubble="${id}"]`));
    await slide(from, to);
    await page.locator(`[data-voice-bubble="${id}"][data-chosen]`).waitFor({ timeout: 3000 });
    return to;
  }
  const up = () => touch('touchEnd');
  return { touch, hold, slide, onto, up };
}
const sentToTerminal = page => page.waitForFunction(() => window.sockets.at(-1).sent.includes('\r'), null, { timeout: 8000 });
async function quiet(page, label) {
  await page.waitForTimeout(500);
  assert.equal(await terminalSent(page), '', `${label}: nothing went to the terminal`);
}

async function phone(browser, { width, height, lang, classic = false }) {
  const mic = classic ? '#h5-voice' : '#h5-line-mic';
  const zh = lang === 'zh';
  const label = `phone ${width} ${lang}${classic ? ' classic bar' : ''}`;
  const name = `${width}-${lang}${classic ? '-classic' : ''}`;
  const server = { translations: [], config: { enabled: true, hasApiKey: true, review_before_send: true } }; // "Review before sending" on: letting go in place still sends, as spoken
  const session = await openPage(browser, server, { viewport: { width, height }, touch: true, lang, classic });
  const { page } = session;
  const kit = phoneKit(session, server, mic);
  assert.equal(await page.evaluate(() => window.H5UI.get().input), 'touch');
  assert.equal(await page.locator(mic).getAttribute('title'), zh ? '\u8bed\u97f3\u8f93\u5165\uff1a\u6309\u4f4f\u8bf4\u8bdd\uff0c\u677e\u624b\u53d1\u9001' : 'Voice input: hold to speak, release to send');

  // Held: four separate pills and the listening line.
  let at = await kit.hold('in place words');
  const seen = await checkPlace(page, mic, label);
  assert.equal(seen.phase, 'hold');
  assert.deepEqual(seen.pills.map(pill => pill.id), PILLS);
  assert.deepEqual(seen.pills.map(pill => pill.text), zh
    ? ['\u539f\u6587 \u00b7 \u5230\u8f93\u5165\u6846', '\u7ffb\u8bd1 \u00b7 \u53d1\u9001', '\u7ffb\u8bd1 \u00b7 \u5230\u8f93\u5165\u6846']
    : ['As spoken \u00b7 To input box', 'Translate \u00b7 Send', 'Translate \u00b7 To input box']);
  assert.ok(seen.pills.every(pill => Math.abs(pill.height - 36) < 0.6), `${label}: 36px pills for a finger`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-voice-bubble]')).borderRadius), '18px');
  assert.equal(Boolean(seen.status), classic, 'the row says it in its own caption');
  if (!classic) {
    const row = await rect(page, '#h5-bottom');
    assert.ok(seen.pills.every(pill => pill.bottom <= row.top - 7.5), `${label}: the pills are above the row`);
  }
  assert.match(seen.words, zh ? /^\u6b63\u5728\u542c \d:\d\d \u00b7 \u677e\u624b\u53d1\u9001$/ : /^Listening \d:\d\d \u00b7 release to send$/);
  assert.ok(seen.pills.every(pill => pill.bottom <= (seen.pills[0].bottom + 0.5)), `${label}: the first pill is the nearest to the microphone`);
  assert.equal(await page.locator('.vi-wave:not([hidden])').count(), 0, 'no floating wave with the bubbles');
  await shot(page, `${name}-held`);
  // Letting go in place: the spoken text goes out unchanged, with no translation request.
  await kit.up();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(page), /in place words/);
  await boxIs(page, '');
  await gone(page);

  // Each bubble: it is marked, the listening line says what a release does, and the release does it.
  at = await kit.hold('send these');
  await kit.onto(at, 'translate-send');
  assert.equal((await drawn(page)).words, zh ? '\u677e\u624b\uff1a\u7ffb\u8bd1\u5e76\u53d1\u9001' : 'Release: translate and send');
  assert.deepEqual((await drawn(page)).pills.filter(pill => pill.chosen).map(pill => pill.id), ['translate-send']);
  await kit.up();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, ['send these']);
  assert.match(await terminalSent(page), /Translated text/);

  at = await kit.hold('box these');
  await kit.onto(at, 'translate-box');
  assert.equal((await drawn(page)).words, zh ? '\u677e\u624b\uff1a\u7ffb\u8bd1\u5230\u8f93\u5165\u6846' : 'Release: translate, into the box');
  await shot(page, `${name}-chosen`);
  await kit.up();
  await boxIs(page, 'Translated text');
  await quiet(page, 'translate, to the input box');
  assert.deepEqual(server.translations, ['box these']);
  assert.equal(await focusInBox(page), true, 'the focus is in the box');

  at = await kit.hold('keep it here');
  // Through the pills one after another: the nearest one wins, one at a time.
  await kit.onto(at, 'translate-send');
  await kit.onto(at, 'spoken-box');
  assert.equal((await drawn(page)).words, zh ? '\u677e\u624b\uff1a\u539f\u6587\u653e\u8fdb\u8f93\u5165\u6846' : 'Release: as spoken, into the box');
  await kit.up();
  await boxIs(page, 'keep it here');
  await quiet(page, 'as spoken, to the input box');
  assert.deepEqual(server.translations, []);
  assert.equal(await focusInBox(page), true, 'the focus is in the box');

  // "Slide away" is beside the first pill when there is room.
  // Away from the microphone and every pill: the listening line says so, the label and the microphone change their look, nothing is sent, the text stays.
  at = await kit.hold('never mind');
  const pills = (await drawn(page)).pills;
  const far = { x: Math.max(12, Math.min(...pills.map(pill => pill.left)) - 70), y: at.y - 20 };
  const away = Math.min(...pills.map(pill => pill.left)) - 70 >= 12 ? far : { x: at.x, y: Math.min(...pills.map(pill => pill.top)) - 120 };
  await kit.slide(at, away);
  await page.locator(`${mic}[data-voice-cancel]`).waitFor({ timeout: 3000 });
  assert.equal((await drawn(page)).words, zh ? '\u677e\u624b\uff1a\u4e0d\u53d1\u9001\uff0c\u6587\u5b57\u4fdd\u7559' : 'Release: nothing is sent, the text stays');
  assert.equal(await page.locator('[data-voice-bubble][data-chosen]').count(), 0);
  const awayLabel = await page.evaluate(() => { const node = document.querySelector('[data-voice-away]'); const r = node.getBoundingClientRect(); return { text: node.textContent, shown: getComputedStyle(node).visibility === 'visible', lit: node.hasAttribute('data-lit'), left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
  assert.equal(awayLabel.text, zh ? '\u6ed1\u5f00\uff1a\u4e0d\u53d1\u9001' : 'Slide away: not sent');
  if (awayLabel.shown) {
    assert.ok(awayLabel.lit, 'the label is lit');
    assert.ok(awayLabel.left >= 7.5 && awayLabel.right <= width - 7.5, `${label}: the label is inside the screen`);
    assert.ok(!pills.some(pill => overlap(pill, awayLabel)), `${label}: the label covers no pill`);
  }
  if (width === 390) assert.ok(awayLabel.shown, 'room for the label at 390');
  await shot(page, `${name}-cancel`);
  // Back onto the microphone: not cancelled any more.
  await kit.slide(away, at);
  await page.locator(`${mic}:not([data-voice-cancel])`).waitFor({ timeout: 3000 });
  await kit.slide(at, away);
  await page.locator(`${mic}[data-voice-cancel]`).waitFor({ timeout: 3000 });
  await kit.up();
  await gone(page);
  await idle(page);
  await boxIs(page, 'never mind');
  await quiet(page, 'cancel');
  assert.deepEqual(server.translations, []);
  assert.equal(await page.locator(`${mic}[data-voice-cancel]`).count(), 0);

  // A tap is not a recording: no pills, nothing sent.
  await reset(page, server);
  at = centre(await rect(page, mic));
  await kit.touch('touchStart', at);
  await page.waitForTimeout(60);
  await kit.up();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.h5-voice-choices').count(), 0, 'a tap shows no pills');
  assert.equal(await recState(page), 'idle');
  await quiet(page, 'a tap');

  // A cancelled touch: the recording stops, its text stays, nothing is sent.
  at = await kit.hold('the call came');
  await kit.touch('touchCancel');
  await gone(page);
  await boxIs(page, 'the call came');
  await quiet(page, 'a cancelled touch');
  assert.deepEqual(server.translations, []);

  // The page is hidden while the microphone is held: the same.
  at = await kit.hold('page went away');
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await gone(page);
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  await kit.up();
  await idle(page);
  await quiet(page, 'a hidden page');
  assert.deepEqual(server.translations, []);

  // A recording started for the person by another part (the Voice tool of the floating window "Keys and tools" and the handle's menu click the
  // button without a pointer): the pills are buttons at the microphone, a tap on one ends with it, a tap on the microphone sends as spoken,
  // and a second click of that tool only stops (the text stays).
  const byTool = async words => {
    await reset(page, server);
    await page.evaluate(value => { window.lastWords = value; document.getElementById('h5-voice').click(); }, words);
    await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
    await page.locator('.h5-voice-choices[data-phase="tap"] [data-voice-bubble]').first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(300);
  };
  const tapAt = async point => { await kit.touch('touchStart', point); await page.waitForTimeout(60); await kit.up(); };
  await byTool('started by a tool');
  const byToolSeen = await checkPlace(page, mic, `${label}, started by a tool`);
  assert.equal(byToolSeen.phase, 'tap');
  await tapAt(centre(await rect(page, '[data-voice-bubble="translate-box"]')));
  await boxIs(page, 'Translated text');
  await gone(page);
  await quiet(page, 'started by a tool: translate, to the input box');
  assert.deepEqual(server.translations, ['started by a tool']);
  await byTool('ended on the microphone');
  await tapAt(centre(await rect(page, mic)));
  await sentToTerminal(page);
  await gone(page);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(page), /ended on the microphone/);
  await byTool('the tool again');
  await page.evaluate(() => document.getElementById('h5-voice').click());
  await gone(page);
  await boxIs(page, 'the tool again');
  await quiet(page, 'started and stopped by a tool');
  assert.deepEqual(server.translations, []);

  // Without a translator: one pill, and letting go in place sends what was said.
  server.config = { enabled: false, hasApiKey: false };
  at = await kit.hold('no translator', { pills: false });
  await page.waitForFunction(() => document.querySelectorAll('[data-voice-bubble]').length === 1, null, { timeout: 5000 });
  const two = await checkPlace(page, mic, `${label}, no translator`, 1);
  assert.deepEqual(two.pills.map(pill => pill.id), ['spoken-box']);
  assert.deepEqual(two.pills.map(pill => pill.text), zh ? ['\u5230\u8f93\u5165\u6846'] : ['To input box']);
  assert.match(two.words, zh ? /\u677e\u624b\u53d1\u9001$/ : /release to send$/);
  await shot(page, `${name}-two`);
  await kit.up();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(page), /no translator/);
  await session.context.close();
}

// Reduced motion: the pills are there at once, nothing of ours moves.
async function reducedMotion(browser) {
  const server = { translations: [], config: { enabled: true, hasApiKey: true } };
  const session = await openPage(browser, server, { viewport: { width: 390, height: 844 }, touch: true, reduced: true });
  const { page } = session;
  const kit = phoneKit(session, server, '#h5-line-mic');
  await page.evaluate(() => {
    window.moved = [];
    const real = Element.prototype.animate;
    Element.prototype.animate = function animate(frames, options) {
      if (this.closest && this.closest('.h5-voice-choices')) window.moved.push(JSON.stringify(frames));
      return real.call(this, frames, options);
    };
  });
  const at = await kit.hold('quiet words');
  await checkPlace(page, '#h5-line-mic', 'reduced motion');
  const moved = await page.evaluate(() => window.moved);
  assert.ok(moved.length > 0 && moved.every(frames => !/transform|scale|translate/.test(frames)), `only a short fade: ${moved.join(' ')}`);
  await kit.onto(at, 'spoken-box');
  await kit.up();
  assert.equal(await page.locator('.h5-voice-choices').count(), 0, 'gone at once');
  await boxIs(page, 'quiet words');
  await session.context.close();
}

// ── A computer: the input line's mic and the classic bar, with a mouse ──
async function computer(browser) {
  const server = { translations: [], config: { enabled: true, hasApiKey: true, review_before_send: false } };
  const session = await openPage(browser, server, { viewport: { width: 1280, height: 720 }, terminal: 'Claude 1' });
  const { page } = session;
  await page.waitForFunction(() => document.getElementById('h5-bottom').hasAttribute('data-block'), null, { timeout: 5000 });
  await page.waitForFunction(() => document.getElementById('h5-bottom').getAttribute('data-block') === 'open');
  await page.waitForTimeout(300);
  const caption = () => page.evaluate(() => document.querySelector('.h5-ib-caption')?.textContent || '');
  const mic = '#h5-line-mic';
  const hold = async words => {
    await reset(page, server);
    await page.evaluate(value => { window.lastWords = value; }, words);
    const at = centre(await rect(page, mic));
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
    await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
    await page.waitForTimeout(450);
    return at;
  };
  const onto = async id => {
    const to = centre(await rect(page, `[data-voice-bubble="${id}"]`));
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.locator(`[data-voice-bubble="${id}"][data-chosen]`).waitFor({ timeout: 3000 });
  };

  // Held with the mouse: the pills above the line, dense, the caption of the line is the listening line (no second one).
  let at = await hold('line words');
  const seen = await checkPlace(page, mic, 'the line');
  assert.equal(seen.status, null, 'the line has its caption');
  assert.match(await caption(), /^Listening \d:\d\d \u00b7 release to send$/);
  assert.ok(seen.pills.every(pill => Math.abs(pill.height - 28) < 0.6), '28px pills with a pointer');
  const line = await rect(page, '#h5-bottom');
  assert.ok(seen.pills.every(pill => pill.bottom <= line.top - 8), 'the pills are above the line');
  assert.deepEqual(seen.pills.map(pill => pill.id), PILLS);
  await shot(page, 'computer-line-held');
  await page.mouse.up();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(page), /line words/);
  await gone(page);

  at = await hold('line to box');
  await onto('translate-box');
  assert.equal(await caption(), 'Release: translate, into the box');
  await shot(page, 'computer-line-chosen');
  await page.mouse.up();
  await boxIs(page, 'Translated text');
  await quiet(page, 'the line: translate, to the input box');
  assert.equal(await focusInBox(page), true);

  at = await hold('line keeps it');
  await onto('spoken-box');
  await page.mouse.up();
  await boxIs(page, 'line keeps it');
  await quiet(page, 'the line: as spoken, to the input box');

  at = await hold('line sends');
  await onto('translate-send');
  await page.mouse.up();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, ['line sends']);

  // Away: the caption says so, in the error colour, and a release throws the recording away.
  at = await hold('line never mind');
  await page.mouse.move(at.x - 400, at.y + 60, { steps: 6 });
  await page.locator(`${mic}[data-voice-cancel]`).waitFor({ timeout: 3000 });
  assert.equal(await caption(), 'Release: nothing is sent, the text stays');
  assert.equal(await page.locator('[data-voice-away][data-lit]').count(), 1);
  await shot(page, 'computer-line-cancel');
  await page.mouse.up();
  await gone(page);
  await idle(page);
  await boxIs(page, 'line never mind');
  await quiet(page, 'the line: cancel');

  // Escape while it is held: the same, and the release after it does nothing.
  at = await hold('line escape');
  await page.keyboard.press('Escape');
  await gone(page);
  await page.mouse.up();
  await boxIs(page, 'line escape');
  await quiet(page, 'the line: Escape');
  assert.equal(await page.evaluate(() => document.getElementById('h5-bottom').getAttribute('data-block')), 'open', 'the line stays open');

  // A lost pointer: the recording stops, the text stays, nothing is sent.
  at = await hold('line lost');
  await page.evaluate(() => { const node = document.getElementById('h5-line-mic'); node.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 })); });
  await gone(page);
  await page.mouse.up();
  await boxIs(page, 'line lost');
  await quiet(page, 'the line: a lost pointer');

  // A click: a hands-free recording. The pills stay and are buttons; a click on one ends with it.
  const click = async words => {
    await reset(page, server);
    await page.evaluate(value => { window.lastWords = value; }, words);
    await page.locator(mic).click();
    await page.locator('.h5-voice-choices[data-phase="tap"] [data-voice-bubble]').first().waitFor({ timeout: 8000 });
    await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  };
  await click('hands free');
  const free = await checkPlace(page, mic, 'hands-free');
  assert.equal(free.phase, 'tap');
  assert.match(await caption(), /Esc to stop$/);
  assert.equal(await page.locator('[data-voice-bubble="spoken-box"]').getAttribute('role'), 'button');
  assert.equal(await page.locator(mic).getAttribute('title'), 'Voice input: click to send');
  await shot(page, 'computer-line-hands-free');
  await page.locator(mic).click();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(page), /hands free/);
  await gone(page);
  assert.equal(await focusInBox(page), true, 'the focus stays in the line');

  await click('hands free box');
  await page.locator('[data-voice-bubble="translate-box"]').click();
  await boxIs(page, 'Translated text');
  await quiet(page, 'hands-free: translate, to the input box');

  // A click on the microphone itself: the chosen release (here "Send, as spoken").
  await click('mic again');
  await page.locator(mic).click();
  await sentToTerminal(page);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(page), /mic again/);
  await gone(page);

  // Ctrl+' starts the same hands-free recording with its pills; Escape stops it and the text stays.
  await reset(page, server);
  await page.evaluate(() => { window.lastWords = 'from the keyboard'; });
  await page.locator('#h5-translate-input').focus();
  await page.keyboard.press("Control+'");
  await page.locator('.h5-voice-choices[data-phase="tap"] [data-voice-bubble]').first().waitFor({ timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  await page.keyboard.press('Escape');
  await gone(page);
  await boxIs(page, 'from the keyboard');
  await quiet(page, "Ctrl+' and Escape");
  await session.context.close();

  // The classic bar of a shell session: the bar's own button, the listening line drawn with the pills.
  const bar = await openPage(browser, server, { viewport: { width: 1280, height: 720 }, terminal: 'Shell 1', classic: true });
  const p = bar.page;
  assert.equal(await p.locator('#h5-voice').getAttribute('title'), 'Voice input: click or hold to speak');
  await reset(p, server);
  await p.evaluate(() => { window.lastWords = 'bar words'; });
  const spot = centre(await rect(p, '#h5-voice'));
  await p.mouse.move(spot.x, spot.y);
  await p.mouse.down();
  await p.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
  await p.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  await p.waitForTimeout(450);
  const held = await checkPlace(p, '#h5-voice', 'the classic bar');
  assert.match(held.status.text, /^Listening \d:\d\d \u00b7 release to send$/);
  await shot(p, 'computer-bar-held');
  await p.mouse.up();
  await sentToTerminal(p);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(p), /bar words/);
  await gone(p);
  // A click: hands-free, the pills are buttons, the listening line says what the microphone does; a click on it sends as spoken.
  await reset(p, server);
  await p.evaluate(() => { window.lastWords = 'bar click'; });
  await p.locator('#h5-voice').click();
  await p.locator('.h5-voice-choices[data-phase="tap"] [data-voice-bubble]').first().waitFor({ timeout: 8000 });
  await p.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  const tapped = await checkPlace(p, '#h5-voice', 'the classic bar, hands-free');
  assert.match(tapped.status.text, /click the microphone to send$/);
  assert.equal(await p.locator('#h5-voice').getAttribute('title'), 'Voice input: click to send');
  await shot(p, 'computer-bar-hands-free');
  await p.locator('#h5-voice').click();
  await sentToTerminal(p);
  assert.deepEqual(server.translations, []);
  assert.match(await terminalSent(p), /bar click/);
  await gone(p);
  await reset(p, server);
  await p.evaluate(() => { window.lastWords = 'bar pick'; });
  await p.locator('#h5-voice').click();
  await p.locator('.h5-voice-choices[data-phase="tap"] [data-voice-bubble="spoken-box"]').click();
  await boxIs(p, 'bar pick');
  await quiet(p, 'the classic bar: as spoken, to the input box');
  await bar.context.close();
}

// ── "When you release the mic": each of its four choices is on the microphone, the other three are the pills, whatever "When you press Send" says ──
async function choices(browser) {
  const releases = { send_translated: 'translate-send', send_spoken: 'spoken-send', box_translated: 'translate-box', box_spoken: 'spoken-box' };
  const words = {
    'translate-send': 'release to translate and send', 'spoken-send': 'release to send', 'translate-box': 'release to translate into the box', 'spoken-box': 'release for the input box',
  };
  const chinese = '\u4f60\u597d';
  for (const typed of ['typed', 'translated', 'box']) {
    const server = { translations: [], config: { enabled: true, hasApiKey: true, typed_send: typed } };
    const session = await openPage(browser, server, { viewport: { width: 390, height: 844 }, touch: true });
    const { page } = session;
    const kit = phoneKit(session, server, '#h5-line-mic');
    for (const [stored, outcome] of Object.entries(releases)) {
      const label = `${stored}, typed send ${typed}`;
      server.config.voice_release = stored;
      await page.evaluate(() => window.H5UI.actions.refreshSendFirst());
      const at = await kit.hold(chinese, { pills: false });
      await page.waitForFunction(id => { const pills = [...document.querySelectorAll('[data-voice-bubble]')]; return pills.length === 3 && !pills.some(node => node.dataset.voiceBubble === id); }, outcome, { timeout: 5000 });
      assert.match((await drawn(page)).words, new RegExp(words[outcome] + '$'), label);
      assert.ok(at);
      await kit.up();
      const translated = outcome.startsWith('translate');
      if (outcome.endsWith('-send')) {
        await sentToTerminal(page);
        assert.match(await terminalSent(page), translated ? /Translated text/ : new RegExp(chinese), label);
      } else {
        await boxIs(page, translated ? 'Translated text' : chinese);
        await quiet(page, label);
      }
      assert.deepEqual(server.translations, translated ? [chinese] : [], label);
    }
    await session.context.close();
  }
}

// ── A chat's composer on a phone: the same microphone; what is sent is a chat message ──
// `classic`: the switch "Input line over the prompt" is off, the chat has the composer with the page's own button; else the chat's input row.
async function chatComposer(browser, classic = false) {
  const mic = classic ? '#h5-voice' : '#h5-line-mic';
  const chat = fx.createChatStub({ history: fx.historyMessages('/home/t/self'), info: { ...fx.INFO, cwd: '/home/t/self' }, pageSize: 500 });
  const terminals = [{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-t1', work_dir: '/home/t/self' }];
  const translations = [];
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: '/home/t/self' }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  app.post('/api/speech/token', (req, res) => res.json({ url: 'wss://speech.example/ws', token: 't', model: 'm', language: 'zh' }));
  app.get('/api/translate/config', (req, res) => res.json({ enabled: true, hasApiKey: true }));
  app.post('/api/translate', express.json(), (req, res) => { translations.push(req.body.text); res.json({ text: 'Translated text', translated: true }); });
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  const listener = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const base = `http://localhost:${listener.address().port}`;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
    const page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.addInitScript(fakeSockets, classic ? { 'h5-input-block': 'off' } : {});
    await page.goto(`${base}/h5`);
    const cdp = await context.newCDPSession(page);
    await page.locator('.h5-header').waitFor({ timeout: 10000 });
    await page.waitForTimeout(400);
    if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main').first();
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    await task.waitFor({ timeout: 10000 });
    if (!(await row.isVisible())) await task.tap();
    await row.tap();
    await page.locator('.h5-chat-answer').first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const server = { translations };
    const kit = phoneKit({ page, cdp }, server, mic);
    const messages = () => chat.calls.filter(call => call.method === 'POST' && call.path.endsWith('/messages')).map(call => call.body.text);

    let at = await kit.hold('chat words');
    const seen = await checkPlace(page, mic, classic ? 'the chat composer' : 'the chat row');
    assert.deepEqual(seen.pills.map(pill => pill.id), PILLS);
    assert.equal(Boolean(seen.status), classic, 'the row says it in its own caption');
    assert.match(seen.words, /release to send$/);
    await shot(page, classic ? 'chat-classic-held' : 'chat-held');
    await kit.up();
    await page.waitForFunction(() => document.getElementById('h5-translate-input').value === '' && !window.H5UI.get().translating, null, { timeout: 8000 });
    await gone(page);
    assert.deepEqual(translations, []);
    assert.deepEqual(messages(), ['chat words'], 'in place: the spoken text went out as a chat message');

    at = await kit.hold('chat keeps it');
    await kit.onto(at, 'spoken-box');
    await kit.up();
    await boxIs(page, 'chat keeps it');
    await page.waitForTimeout(400);
    assert.deepEqual(messages(), ['chat words'], 'to the input box: nothing more is sent');
    assert.equal(await focusInBox(page), true, 'the focus is in the composer');

    at = await kit.hold('chat as spoken');
    await kit.up();
    await page.waitForFunction(() => document.getElementById('h5-translate-input').value === '', null, { timeout: 8000 });
    await page.waitForTimeout(300);
    assert.deepEqual(messages(), ['chat words', 'chat as spoken']);

    at = await kit.hold('chat translated');
    await kit.onto(at, 'translate-send');
    await kit.up();
    await page.waitForFunction(() => document.getElementById('h5-translate-input').value === '' && !window.H5UI.get().translating, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    assert.deepEqual(translations, ['chat translated']);
    assert.deepEqual(messages(), ['chat words', 'chat as spoken', 'Translated text'], 'the bubble "Translate \u00b7 Send" translates');
    await context.close();
  } finally {
    chat.drop();
    await new Promise(resolve => listener.close(resolve));
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await phone(browser, { width: 390, height: 844, lang: 'en' });
    await phone(browser, { width: 320, height: 568, lang: 'zh' });
    await phone(browser, { width: 320, height: 568, lang: 'en' });
    await phone(browser, { width: 390, height: 844, lang: 'en', classic: true });
    await phone(browser, { width: 320, height: 568, lang: 'zh', classic: true });
    await reducedMotion(browser);
    await choices(browser);
    await computer(browser);
    await chatComposer(browser);
    await chatComposer(browser, true);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('voice bubbles browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
