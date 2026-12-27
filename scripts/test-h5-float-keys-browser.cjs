// The floating window "Keys and tools" and the keys that come while Claude asks (scripts/h5-shell/FloatKeys.jsx, FloatKeysGate.jsx, float-keys-model.mjs,
// float-keys-state.mjs, key-pad.jsx; "The floating window: keys and tools" in docs/design/page-terminal-mouse-ball.md) in real headless Chromium.
// A terminal on a mocked server (as scripts/test-h5-fan-browser.cjs): a phone of 390 x 844 with real CDP touches, a phone of 320 x 640, a computer of
// 1440 x 900 with the mouse, English and Chinese, and reduced motion. A chat on the real server of this checkout (temporary data, the scripted stand-in, no Claude).
// Checked: the fan's button "Keys and tools" shows the window (a short fade and growth; only the fade with reduced motion) and the place is inside the free
// area: under the header, above the rows of the prompt and the footer; every key sends the bytes the key row's encoder gives (`TerminalKeys.encode`), Ctrl, Alt
// and Shift are one-shot latches, ^C, a held arrow repeats and its click is dropped, a press ticks; "More keys" opens the rest of the key row's keys; the tools
// run the page's own actions (the two keyboards, upload, saved commands, voice, docs) and Recent sessions is not among them; Hide hides it and the fan shows it
// again; a drag moves it and never takes it out of the area, the place is kept over a reload; with the on-screen keyboard up it moves up with the visible area
// and stays while the person types; while the terminal waits at a question and the window is hidden, four keys (Up, Down, Enter, Esc) come at the bottom
// right and go with the answer, without changing the stored state; a computer has dense cells and no on-screen keyboard tools and no such group; a chat shows
// the tools only (the other view, upload, voice, docs). H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { startChatServer } = require('../test-support/fake-chat-server');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const ZH = { keys: '\u6309\u952E', tools: '\u5DE5\u5177', name: '\u6309\u952E\u548C\u5DE5\u5177', hide: '\u6536\u8D77', fan: '\u60AC\u6D6E\u7A97', more: '\u66F4\u591A\u6309\u952E' };

// Every animation the page starts is kept, so a test can read the ones of ours after they ended (`h5-motion:<kind>`).
const RECORD = () => {
  window.__animations = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function record(...args) { const animation = animate.apply(this, args); window.__animations.push({ animation, frames: args[0], options: args[1] }); return animation; };
};

async function openPage(browser, { touch = true, viewport = { width: 390, height: 844 }, storage = {}, zh = false, reduced = false, agent = null } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), deviceScaleFactor: SHOTS ? 3 : 1, ...(zh ? { locale: 'zh-CN' } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(RECORD);
  // Only on the first load: a reload keeps what the page stored.
  await page.addInitScript(items => {
    if (!sessionStorage.getItem('float-test-seeded')) {
      sessionStorage.setItem('float-test-seeded', '1');
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    }
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.__vibrations = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: ms => { window.__vibrations.push(ms); return true; } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } });
  }, { 'h5-input-block': 'off', /* this window is measured over the classic bar: with the input row, a shell's lies on its prompt or a small key group stands in */ 'h5-handle-fade': 'off', 'h5-handle-fan-opens': '3', ...(zh ? { 'ta-lang': 'zh' } : {}), ...storage });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Shop backend', status: 'doing', work_dir: '/work/shop' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity' || url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Checkout totals', ...(agent ? { agent } : {}) }]);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/learn/enabled') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page, errors, touch, zh };
}
const handleShown = () => document.getElementById('h5-mouse-handle')?.style.display === 'block';
async function openTerminal(page, { touch = true } = {}) {
  const press = locator => (touch ? locator.tap() : locator.click());
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await press(page.locator('.h5-task-item', { hasText: 'Shop backend' }));
  await press(page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Checkout totals' }));
  if (touch) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  await page.waitForFunction(handleShown, null, { timeout: 5000 });
}
// Made-up output of a coding session: a few steps, a prompt row and two footer rows at the bottom.
const SCREEN = [
  '\x1b[2J\x1b[H', '\x1b[32m\u25CF\x1b[0m Bash(npm test -- totals)\r\n', '  \u2514 \u2713 rounds each line (3 ms)\r\n', '    \u2717 applies the coupon once\r\n', '    expected 87.30, got 86.43\r\n\r\n',
  '\x1b[33m\u25CF\x1b[0m The coupon is applied twice: once per line\r\n', '  and again on the total. I changed it to apply\r\n', '  it to the total only.\r\n\r\n',
  '\x1b[32m\u25CF\x1b[0m Read(src/checkout/totals.js)\r\n', '  \u2514 Read 84 lines\r\n\r\n', '\x1b[32m\u25CF\x1b[0m Bash(npm test -- totals)\r\n', '  \u2514 \u2713 rounds each line (3 ms)\r\n', '    \u2713 applies the coupon once\r\n',
].join('');
const promptAtBottom = rows => `\x1b[${rows - 2};1H\x1b[2K> \x1b[${rows - 1};1H\x1b[2K  \x1b[2maccept edits on (shift+tab to cycle)\x1b[0m\x1b[${rows};1H\x1b[2K  \x1b[2m3 background tasks\x1b[0m\x1b[${rows - 2};3H`;

const rectOf = (page, selector) => page.evaluate(sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }, selector);
// The visible session area and the height of one terminal row, as the window reads them.
const areaOf = page => page.evaluate(() => {
  const box = document.getElementById('h5-terminal').getBoundingClientRect();
  const vv = window.visualViewport;
  const state = window.H5UI.get();
  const bar = document.getElementById('h5-bottom');
  const barTop = bar && bar.getBoundingClientRect().top > box.top ? bar.getBoundingClientRect().top : Infinity; // the bar over the box's lower part (a chat's status row, a grown draft)
  return { left: Math.max(box.left, vv.offsetLeft), top: Math.max(box.top, vv.offsetTop), right: Math.min(box.right, vv.offsetLeft + vv.width), bottom: Math.min(box.bottom, vv.offsetTop + vv.height, barTop), cell: state.terminalCell, promptRow: state.terminalPromptRow };
});
// The window (or the group) `selector` stands wholly inside the free area: 4 px in from the edges and above the kept rows of the terminal (`rows`: how many).
async function assertInside(page, selector, why, rows = 3) {
  const rect = await rectOf(page, selector);
  const area = await areaOf(page);
  assert.ok(rect, `${why}: ${selector} is drawn`);
  const foot = Math.min(rows * (area.cell || 17), (area.bottom - area.top) * 0.4);
  const text = `${why}: ${JSON.stringify(rect)} in ${JSON.stringify(area)}`;
  assert.ok(rect.left >= area.left + 4 - 1 && rect.right <= area.right - 4 + 1, `${text} (sides)`);
  assert.ok(rect.top >= area.top + 4 - 1, `${text} (under the header)`);
  assert.ok(rect.bottom <= area.bottom - foot - 4 + 1, `${text} (above the ${rows} kept rows)`);
  return { rect, area, foot };
}
const typed = page => page.evaluate(() => window.sockets.at(-1).sent.filter(item => !item.startsWith('{')));
const typedSince = async (page, before) => (await typed(page)).slice(before);
const encode = (page, key, mods = {}) => page.evaluate(([name, held]) => TerminalKeys.encode(name, held), [key, mods]); // eslint-disable-line no-undef
const ours = (page, kind) => page.evaluate(name => window.__animations.filter(entry => entry.animation.id === `h5-motion:${name}`).map(entry => ({ frames: entry.frames, duration: entry.options.duration })), kind);
// The short animation it comes with is over (it grows from 96%: a box read before that is smaller).
const arrived = page => page.waitForFunction(() => !document.getAnimations().some(animation => (animation.id === 'h5-motion:float-keys' || animation.id === 'h5-motion:float-ask') && animation.playState === 'running'));
const stored = (page, key) => page.evaluate(name => localStorage.getItem(name), key);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `float-${name}.png`) }); } };

// The fan with a finger: a long press on the handle, a slide to the button, the lift.
function finger(context, page) {
  let cdp = null;
  const touch = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
  };
  const handlePoint = () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
  const choose = async id => {
    const from = await handlePoint();
    await touch('touchStart', from.x, from.y);
    await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
    const at = await page.evaluate(name => { const r = document.querySelector(`#h5-handle-fan .h5-fan-button[data-fan-button="${name}"]`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, id);
    for (let i = 1; i <= 6; i += 1) await touch('touchMove', from.x + (at.x - from.x) * i / 6, from.y + (at.y - from.y) * i / 6);
    await page.waitForFunction(name => document.querySelector(`#h5-handle-fan .h5-fan-button[data-fan-button="${name}"]`)?.hasAttribute('data-hover'), id, { timeout: 5000 });
    const pill = await page.locator('#h5-handle-fan .h5-fan-pill').innerText();
    await touch('touchEnd');
    await page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 4000 });
    return pill;
  };
  // A drag of the window by its top row: from the grip to `to`, in steps.
  const drag = async to => {
    const grip = await rectOf(page, '#h5-float-keys .h5-float-grip');
    const from = { x: grip.left + grip.width / 2, y: grip.top + grip.height / 2 };
    await touch('touchStart', from.x, from.y);
    for (let i = 1; i <= 8; i += 1) await touch('touchMove', from.x + (to.x - from.x) * i / 8, from.y + (to.y - from.y) * i / 8);
    await touch('touchEnd');
  };
  return { touch, choose, drag };
}

async function phone(browser, { width, height, zh = false, name }) {
  const view = await openPage(browser, { viewport: { width, height }, zh });
  const { context, page, errors } = view;
  const { touch, choose, drag } = finger(context, page);
  await openTerminal(page);
  const rows = await page.evaluate(() => document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div').length);
  const emit = async data => { await page.evaluate(text => window.sockets.at(-1).emit(text), data); await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); };
  await emit(SCREEN + promptAtBottom(rows));

  // ── Hidden until it is chosen; the fan's button shows it ──
  assert.equal(await page.locator('#h5-float-keys').count(), 0, 'no window before it is chosen');
  assert.equal(await page.locator('#h5-float-ask').count(), 0);
  const pill = await choose('float');
  assert.ok(pill.includes(zh ? ZH.name : 'Keys and tools'), `the fan names the button: ${pill}`);
  const win = page.locator('#h5-float-keys');
  await win.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await stored(page, 'h5-float-keys-shown'), 'on');
  assert.equal(await win.getAttribute('aria-label'), zh ? ZH.name : 'Keys and tools');
  const arrive = await ours(page, 'float-keys');
  assert.equal(arrive.length, 1, 'one short animation of ours when it comes');
  assert.ok(arrive[0].duration <= 250 && arrive[0].frames.every(frame => Object.keys(frame).every(key => key === 'opacity' || key === 'scale')), `only opacity and scale: ${JSON.stringify(arrive[0])}`);
  await page.waitForFunction(() => !document.getAnimations().some(animation => animation.id === 'h5-motion:float-keys' && animation.playState === 'running'));

  // ── The place and the sizes: inside the free area, 228 px wide, 44 px targets ──
  const home = await assertInside(page, '#h5-float-keys', `${name}: the default place`);
  assert.equal(Math.round(home.rect.width), 230);
  assert.equal(Math.round(home.rect.height), 240, 'the top row, two rows of keys, the line and two rows of tools');
  assert.ok(Math.abs(home.rect.bottom - (home.area.bottom - home.foot - 4)) <= 1.5, 'right above the kept rows of the prompt and the footer');
  const targets = await page.evaluate(() => [...document.querySelectorAll('#h5-float-keys button')].map(el => { const r = el.getBoundingClientRect(); return { id: el.id || el.dataset.key || el.dataset.modifier, w: r.width, h: r.height }; }));
  assert.equal(targets.length, 16, 'Hide, ten keys and five tools that are buttons (Upload is a label of the file input)');
  for (const target of targets) assert.ok(target.w >= 43.5 && target.h >= 43.5, `${name}: a 44 px target: ${JSON.stringify(target)}`);
  assert.equal(await page.locator('#h5-float-keys [role="tab"]').count(), 0, 'one window: keys over tools, no tabs');
  assert.equal((await page.locator('#h5-float-name').innerText()).trim(), zh ? ZH.name : 'Keys and tools');
  assert.equal(await page.evaluate(() => window.H5UI.get().keysTools), true, 'the readable state for the other parts');
  assert.equal((await page.locator('#h5-float-hide').innerText()).trim(), zh ? ZH.hide : 'Hide');
  assert.equal(await page.locator('#h5-float-more').getAttribute('aria-label'), zh ? ZH.more : 'More keys');
  const order = () => page.evaluate(() => [...document.querySelectorAll('#h5-float-keys-block button')].map(el => el.dataset.key || el.dataset.modifier || el.dataset.shortcut || el.id));
  assert.deepEqual(await order(), ['Escape', 'Tab', 'ArrowUp', 'Backspace', 'h5-float-more', 'ctrl', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Enter']);
  const up = await rectOf(page, '#h5-float-keys [data-key="ArrowUp"]');
  const down = await rectOf(page, '#h5-float-keys [data-key="ArrowDown"]');
  assert.ok(Math.abs(up.left - down.left) < 1 && down.top > up.top, 'Down is under Up');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways overflow');
  await shot(page, `${name}-keys`);

  // ── Every key sends what the key row's encoder gives; a press ticks and keeps the focus where it is ──
  const key = id => page.locator(`#h5-float-keys [data-key="${id}"]`);
  for (const id of ['Escape', 'Tab', 'ArrowUp', 'Backspace', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Enter']) {
    const before = (await typed(page)).length;
    await page.evaluate(() => { window.__vibrations.length = 0; });
    await key(id).tap();
    assert.deepEqual(await typedSince(page, before), [await encode(page, id)], `${id} sends its bytes once`);
    assert.ok((await page.evaluate(() => window.__vibrations.length)) >= 1, `${id} ticks`);
  }
  // Ctrl is a one-shot latch: armed, it applies to the next key and lets go.
  const ctrl = page.locator('#h5-float-keys [data-modifier="ctrl"]');
  await ctrl.tap();
  assert.equal(await ctrl.getAttribute('aria-pressed'), 'true');
  let before = (await typed(page)).length;
  await key('ArrowLeft').tap();
  assert.deepEqual(await typedSince(page, before), [await encode(page, 'ArrowLeft', { ctrl: true })], 'Ctrl+Left');
  assert.notEqual(await encode(page, 'ArrowLeft', { ctrl: true }), await encode(page, 'ArrowLeft'));
  assert.equal(await ctrl.getAttribute('aria-pressed'), 'false', 'released by the key');
  await ctrl.tap();
  await ctrl.tap();
  assert.equal(await ctrl.getAttribute('aria-pressed'), 'false', 'a second tap disarms it');
  // A held arrow repeats (after 400 ms, then every 60 ms) and its click is dropped.
  before = (await typed(page)).length;
  const at = await rectOf(page, '#h5-float-keys [data-key="ArrowDown"]');
  await touch('touchStart', at.left + at.width / 2, at.top + at.height / 2);
  await page.waitForFunction(count => window.sockets.at(-1).sent.filter(item => !item.startsWith('{')).length >= count + 3, before, { timeout: 5000 });
  await touch('touchEnd');
  const held = await typedSince(page, before);
  await page.waitForTimeout(150);
  assert.deepEqual(await typedSince(page, before), held, 'nothing more after the lift: the click of a key that repeated is dropped');
  assert.ok(held.length >= 3 && held.every(item => item === held[0]), `the same key again and again: ${held.length}`);

  // ── More keys: the rest of the key row, under the first two rows ──
  await page.locator('#h5-float-more').tap();
  await page.locator('#h5-float-more-keys').waitFor();
  assert.deepEqual((await order()).slice(10), ['alt', 'shift', 'ctrl-c', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete']);
  const open = await assertInside(page, '#h5-float-keys', `${name}: with more keys`);
  assert.equal(Math.round(open.rect.height), 328);
  assert.ok(Math.abs(open.rect.bottom - home.rect.bottom) <= 1.5, 'it grows upward: the bottom edge stays above the prompt');
  for (const id of ['Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete']) {
    before = (await typed(page)).length;
    await key(id).tap();
    assert.deepEqual(await typedSince(page, before), [await encode(page, id)], `${id} sends its bytes`);
  }
  before = (await typed(page)).length;
  await page.locator('#h5-float-keys [data-shortcut="ctrl-c"]').tap();
  assert.deepEqual(await typedSince(page, before), ['\x03'], '^C');
  for (const modifier of ['alt', 'shift']) {
    const latch = page.locator(`#h5-float-keys [data-modifier="${modifier}"]`);
    await latch.tap();
    assert.equal(await latch.getAttribute('aria-pressed'), 'true');
    before = (await typed(page)).length;
    await key('ArrowRight').tap();
    assert.deepEqual(await typedSince(page, before), [await encode(page, 'ArrowRight', { [modifier]: true })], `${modifier}+Right`);
    assert.equal(await latch.getAttribute('aria-pressed'), 'false');
  }
  await shot(page, `${name}-more-keys`);
  // A latch of the closed part is shown on the button.
  await page.locator('#h5-float-keys [data-modifier="alt"]').tap();
  await page.locator('#h5-float-more').tap();
  await page.locator('#h5-float-more-keys').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#h5-float-more').getAttribute('data-latched'), 'true');
  await key('Escape').tap();
  assert.equal(await page.locator('#h5-float-more').getAttribute('data-latched'), null);

  // ── The tools: the buttons of the tools row without Recent sessions, each the page's own action ──
  const tools = () => page.evaluate(() => [...document.querySelectorAll('#h5-float-keys [data-tool]')].map(el => el.dataset.tool));
  assert.deepEqual(await tools(), ['keyboard', 'draft', 'image', 'commands', 'voice', 'docs'], 'a plain terminal: no other view; Recent sessions is the Recent row');
  for (const size of await page.evaluate(() => [...document.querySelectorAll('#h5-float-keys [data-tool]')].map(el => { const r = el.getBoundingClientRect(); return [r.width, r.height]; }))) assert.ok(size[0] >= 43.5 && size[1] >= 43.5, `a 44 px tool: ${size}`);
  await assertInside(page, '#h5-float-keys', `${name}: the tools`);
  await shot(page, `${name}-tools`);
  const tool = id => page.locator(`#h5-float-keys [data-tool="${id}"]`);
  // The real actions first. Terminal keyboard: the page's own keyboard comes, the terminal gets shorter and the window stays inside it.
  await tool('keyboard').tap();
  await page.locator('#h5-osk').waitFor();
  assert.equal(await tool('keyboard').getAttribute('aria-pressed'), 'true');
  await page.waitForFunction(() => { const win = document.getElementById('h5-float-keys').getBoundingClientRect(); return win.bottom <= document.getElementById('h5-terminal').getBoundingClientRect().bottom; });
  await assertInside(page, '#h5-float-keys', `${name}: the page's keyboard shown`);
  await shot(page, `${name}-osk`);
  await tool('keyboard').tap();
  await page.locator('#h5-osk').waitFor({ state: 'detached' });
  // Draft keyboard: the draft box takes the focus; the window stays while the person types.
  await tool('draft').tap();
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-translate-input');
  assert.equal(await tool('draft').getAttribute('aria-pressed'), 'true');
  await page.keyboard.type('total is wrong');
  assert.equal(await page.locator('#h5-translate-input').inputValue(), 'total is wrong');
  assert.equal(await win.isVisible(), true, 'it stays while the person types');
  await assertInside(page, '#h5-float-keys', `${name}: while typing`);
  await tool('draft').tap();
  await page.waitForFunction(() => document.activeElement?.id !== 'h5-translate-input');
  await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
  // Saved commands: the list of the bar opens.
  await tool('commands').tap();
  await page.locator('.h5-add-menu').first().waitFor({ state: 'visible' });
  await page.locator('#h5-terminal').tap({ position: { x: 40, y: 60 } });
  await page.locator('.h5-add-menu').first().waitFor({ state: 'hidden' });
  // The others are recorded: Docs, Voice (no microphone here) and Upload (the page's file input is clicked; no picker here).
  await page.evaluate(() => {
    window.__tools = [];
    window.H5UI.actions.openDesign = () => { window.__tools.push('docs'); };
    document.getElementById('h5-voice').addEventListener('click', event => { window.__tools.push('voice'); event.stopImmediatePropagation(); event.preventDefault(); }, true);
    document.getElementById('h5-image-picker').addEventListener('click', event => { window.__tools.push('image'); event.stopImmediatePropagation(); event.preventDefault(); }, true);
  });
  for (const id of ['docs', 'voice', 'image']) await tool(id).tap();
  assert.deepEqual(await page.evaluate(() => window.__tools), ['docs', 'voice', 'image']);

  // ── Hide, and the fan brings it back ──
  await page.locator('#h5-float-hide').tap();
  await win.waitFor({ state: 'detached' });
  assert.equal(await stored(page, 'h5-float-keys-shown'), null);
  assert.equal(await page.evaluate(() => window.H5UI.get().keysTools), false);
  // The action of the other parts (the input row's plus) shows and hides it too.
  await page.evaluate(() => window.H5UI.actions.toggleKeysTools());
  await win.waitFor({ state: 'visible' });
  assert.equal(await stored(page, 'h5-float-keys-shown'), 'on');
  await page.evaluate(() => window.H5UI.actions.toggleKeysTools());
  await win.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.H5UI.get().keysTools), false);
  await choose('float');
  await win.waitFor({ state: 'visible' });

  // ── A drag moves it, never out of the free area; the place is kept ──
  assert.equal(await stored(page, 'h5-float-keys'), null, 'never moved: nothing is stored');
  await drag({ x: width + 200, y: height + 200 });
  const corner = await assertInside(page, '#h5-float-keys', `${name}: dragged beyond the bottom right`);
  assert.ok(Math.abs(corner.rect.right - (corner.area.right - 4)) <= 1.5 && Math.abs(corner.rect.bottom - (corner.area.bottom - corner.foot - 4)) <= 1.5, 'it stops at the corner of the free area');
  await drag({ x: -200, y: -200 });
  const top = await assertInside(page, '#h5-float-keys', `${name}: dragged beyond the top left`);
  assert.ok(Math.abs(top.rect.left - (top.area.left + 4)) <= 1.5 && Math.abs(top.rect.top - (top.area.top + 4)) <= 1.5, 'it stops under the header');
  const corner0 = JSON.parse(await stored(page, 'h5-float-keys')); // the centre, as fractions of the free area
  assert.ok(corner0.x > 0 && corner0.x < 0.45 && corner0.y > 0 && corner0.y < 0.5, `kept: ${JSON.stringify(corner0)}`);
  const middle = { x: Math.round(width / 2), y: Math.round(top.area.top + (top.area.bottom - top.area.top) / 2) };
  await drag(middle);
  const placed = await assertInside(page, '#h5-float-keys', `${name}: dragged to the middle`);
  const kept = JSON.parse(await stored(page, 'h5-float-keys'));
  assert.ok(kept.x > 0.1 && kept.x < 0.9 && kept.y > 0.1 && kept.y < 0.9, `fractions of the area: ${JSON.stringify(kept)}`);
  // A tap on the top row (no drag) moves nothing; a tap on Hide is still a tap.
  const grip = await rectOf(page, '#h5-float-keys .h5-float-grip');
  await touch('touchStart', grip.left + 8, grip.top + 8);
  await touch('touchEnd');
  assert.deepEqual(JSON.parse(await stored(page, 'h5-float-keys')), kept);
  await shot(page, `${name}-moved`);

  // ── The on-screen keyboard up (the visual viewport is short): it moves up with the visible area ──
  await drag({ x: middle.x, y: height + 200 });
  await page.setViewportSize({ width, height: height - 300 });
  await page.waitForFunction(limit => document.getElementById('h5-float-keys').getBoundingClientRect().bottom < limit, height - 300);
  await assertInside(page, '#h5-float-keys', `${name}: the keyboard up`);
  await shot(page, `${name}-keyboard-up`);
  await page.setViewportSize({ width, height });
  await page.waitForFunction(limit => document.getElementById('h5-float-keys').getBoundingClientRect().bottom > limit, height - 300);
  await drag(middle);
  const back = await rectOf(page, '#h5-float-keys');
  assert.ok(Math.abs(back.left - placed.rect.left) <= 1.5 && Math.abs(back.top - placed.rect.top) <= 1.5, 'dragged back to the same place');

  // ── A reload: shown again, at the kept place ──
  await page.reload();
  await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block' || document.getElementById('h5-tasks')?.checkVisibility?.(), null, { timeout: 10000 });
  if (!(await page.evaluate(handleShown))) await openTerminal(page);
  await win.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('h5-float-keys').hasAttribute('data-placed') && !document.getAnimations().some(animation => animation.id === 'h5-motion:float-keys' && animation.playState === 'running'));
  const again = await rectOf(page, '#h5-float-keys');
  assert.ok(Math.abs(again.left - placed.rect.left) <= 2 && Math.abs(again.top - placed.rect.top) <= 2, `the same place after a reload: ${JSON.stringify(again)} vs ${JSON.stringify(placed.rect)}`);

  // ── While Claude asks: four keys by themselves, only while the window is hidden; the stored state does not change ──
  const activity = kind => page.evaluate(state => {
    const target = window.H5UI.get().shownTarget;
    window.H5UI.set({ terminalActivity: state ? { [target.sourceKey]: { [target.taskId]: { [target.terminalId]: state } } } : {} });
  }, kind);
  await activity('select');
  assert.equal(await page.locator('#h5-float-ask').count(), 0, 'the window is shown: it has the keys already');
  await activity(null);
  await page.locator('#h5-float-hide').tap();
  await win.waitFor({ state: 'detached' });
  assert.equal(await page.locator('#h5-float-ask').count(), 0, 'no question: nothing');
  await page.evaluate(text => window.sockets.at(-1).emit(text), `\x1b[2J\x1b[H\x1b[1mBash command\x1b[0m\r\n  npm run release -- --dry-run\r\nDo you want to proceed?\r\n\x1b[36m> 1. Yes\x1b[0m\r\n  2. Yes, and do not ask again\r\n  3. No, tell Claude what to do (esc)\r\n`);
  await activity('accept');
  const ask = page.locator('#h5-float-ask');
  await ask.waitFor({ state: 'visible' });
  await arrived(page);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-float-ask button')].map(el => el.dataset.shortcut || el.dataset.key)), ['ctrl-c', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape']); // a terminal that is not Claude's: Ctrl+C first
  const group = await assertInside(page, '#h5-float-ask', `${name}: the keys while Claude asks`);
  assert.ok(group.rect.right > width * 0.7, `on the right: ${JSON.stringify(group.rect)}`); // five keys nearly span a 320px phone, so its centre may be left of the middle
  assert.ok(group.rect.top - group.area.top < 0.2 * (group.area.bottom - group.area.top), 'near the top: a terminal that is not Claude\'s');
  assert.equal(Math.round(group.rect.width), 230);
  for (const size of await page.evaluate(() => [...document.querySelectorAll('#h5-float-ask button')].map(el => { const r = el.getBoundingClientRect(); return [r.width, r.height]; }))) assert.ok(size[0] >= 43.5 && size[1] >= 43.5);
  assert.equal((await ours(page, 'float-ask')).length, 1);
  await shot(page, `${name}-ask`);
  before = (await typed(page)).length;
  await page.locator('#h5-float-ask [data-key="ArrowDown"]').tap();
  await page.locator('#h5-float-ask [data-key="Enter"]').tap();
  assert.deepEqual(await typedSince(page, before), [await encode(page, 'ArrowDown'), await encode(page, 'Enter')]);
  assert.equal(await stored(page, 'h5-float-keys-shown'), null, 'the group does not change whether the window is shown');
  await activity(null);
  await ask.waitFor({ state: 'detached' });
  await activity('select');
  await ask.waitFor({ state: 'visible' });
  await activity('running');
  await ask.waitFor({ state: 'detached' });
  assert.equal(await win.count(), 0);

  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
}

// Reduced motion: it comes with the short fade only (nothing grows).
async function reduced(browser) {
  const view = await openPage(browser, { reduced: true, storage: { 'h5-float-keys-shown': 'on' } });
  await openTerminal(view.page);
  await view.page.locator('#h5-float-keys').waitFor({ state: 'visible' });
  const arrive = await ours(view.page, 'float-keys');
  assert.equal(arrive.length, 1);
  assert.ok(arrive[0].duration <= 150 && arrive[0].frames.every(frame => Object.keys(frame).join() === 'opacity'), `a fade only: ${JSON.stringify(arrive[0])}`);
  await view.page.locator('#h5-float-hide').tap();
  await view.page.locator('#h5-float-keys').waitFor({ state: 'detached' });
  assert.deepEqual(view.errors, []);
  await view.context.close();
}

// A computer with a mouse: the fan by press, hold, slide and release; dense cells; no on-screen keyboards among the tools; no group while Claude asks.
async function computer(browser) {
  const view = await openPage(browser, { touch: false, viewport: { width: 1440, height: 900 } });
  const { page, errors } = view;
  await openTerminal(page, { touch: false });
  const rows = await page.evaluate(() => document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div').length);
  await page.evaluate(text => window.sockets.at(-1).emit(text), SCREEN + promptAtBottom(rows));
  const from = await page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
  const at = await page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="float"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move((from.x + at.x) / 2, (from.y + at.y) / 2, { steps: 4 });
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="float"]')?.hasAttribute('data-hover'));
  await page.mouse.up();
  const win = page.locator('#h5-float-keys');
  await win.waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.getAnimations().some(animation => animation.id === 'h5-motion:float-keys' && animation.playState === 'running'));
  const home = await assertInside(page, '#h5-float-keys', 'a computer: the default place');
  assert.deepEqual([Math.round(home.rect.width), Math.round(home.rect.height)], [190, 148], 'dense: 36 x 32 cells under a 32 px top row, one row of tools');
  const cell = await rectOf(page, '#h5-float-keys [data-key="Enter"]');
  assert.deepEqual([Math.round(cell.width), Math.round(cell.height)], [36, 32]);
  // A click sends the key and the terminal keeps the keyboard focus.
  await page.evaluate(() => window.H5UI.actions.focusTerminal && window.H5UI.actions.focusTerminal());
  const focused = await page.evaluate(() => document.activeElement && document.activeElement.className);
  let before = (await typed(page)).length;
  await page.locator('#h5-float-keys [data-key="Escape"]').click();
  assert.deepEqual(await typedSince(page, before), [await encode(page, 'Escape')]);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.className), focused, 'a press keeps the focus where it is');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-float-keys [data-tool]')].map(el => el.dataset.tool)), ['image', 'commands', 'voice', 'docs']);
  // A drag with the mouse.
  const grip = await rectOf(page, '#h5-float-keys .h5-float-grip');
  await page.mouse.move(grip.left + grip.width / 2, grip.top + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(700, 300, { steps: 6 });
  await page.mouse.up();
  const moved = await assertInside(page, '#h5-float-keys', 'a computer: dragged');
  assert.ok(Math.abs(moved.rect.left - home.rect.left) > 100, 'it moved');
  await page.mouse.move(moved.rect.left + 12, moved.rect.top + 12);
  await page.mouse.down();
  await page.mouse.move(3000, 3000, { steps: 6 });
  await page.mouse.up();
  await assertInside(page, '#h5-float-keys', 'a computer: dragged beyond the corner');
  await shot(page, 'computer-keys');
  // No group while Claude asks: a computer has a keyboard.
  await page.locator('#h5-float-hide').click();
  await win.waitFor({ state: 'detached' });
  await page.evaluate(() => { const target = window.H5UI.get().shownTarget; window.H5UI.set({ terminalActivity: { [target.sourceKey]: { [target.taskId]: { [target.terminalId]: 'select' } } } }); });
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#h5-float-ask').count(), 0);
  assert.deepEqual(errors, []);
  await view.context.close();
}

// A chat on the real server: the window has the chat's four keys (Esc, Up, Down, Enter, with the chat's meaning) and its tools, inside the chat's area.
async function chat(browser) {
  const server = await startChatServer('ta-float-keys-');
  try {
    const task = (await server.api('POST', '/api/tasks', { title: 'Shop backend', work_dir: server.work })).id;
    const terminal = (await server.api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
    await context.addInitScript(() => { try { localStorage.setItem('h5-float-keys-shown', 'on'); } catch { /* not the page's origin */ } });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message.split('\n')[0]));
    await page.goto(`${server.base}/h5?openTerminal=local:${task}:${terminal}`);
    await page.waitForFunction(id => window.H5UI && window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId === id && !window.H5UI.get().tasksOpen, terminal);
    await page.locator('.h5-chat-root').waitFor();
    const win = page.locator('#h5-float-keys');
    await win.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.getElementById('h5-float-keys').hasAttribute('data-placed') && window.H5UI.get().viewSwitch);
    await arrived(page);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-float-keys-block button')].map(el => el.dataset.key)), ['Escape', 'ArrowUp', 'ArrowDown', 'Enter'], 'the four keys of a chat');
    assert.equal(await page.locator('#h5-float-more').count(), 0);
    const tools = await page.evaluate(() => [...document.querySelectorAll('#h5-float-keys [data-tool]')].map(el => el.dataset.tool));
    assert.deepEqual(tools.filter(id => id !== 'voice'), ['view', 'image', 'slash', 'commands', 'docs'], `the tools of a chat: ${tools}`);
    assert.equal(await page.locator('#h5-float-keys [data-tool="view"]').getAttribute('aria-label'), 'Switch to terminal');

    const bar = await rectOf(page, '#h5-bottom');
    const rect = await rectOf(page, '#h5-float-keys');
    assert.ok(rect.bottom <= bar.top - 4 + 1, `above the chat's row and its rule: ${rect.bottom} vs ${bar.top}`);
    assert.equal(await page.evaluate(() => { const el = document.getElementById('h5-float-keys'); const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return el.contains(top); }), true, 'drawn over the chat');
    await shot(page, 'chat-tools');
    // The keys with the chat's meaning: Esc stops Claude, Enter sends the composer's text as typed; the arrows scroll the conversation (no card asks).
    await page.evaluate(() => { window.__stops = 0; window.H5UI.actions.chatStop = () => { window.__stops += 1; }; });
    await page.locator('#h5-float-keys [data-key="Escape"]').tap();
    assert.equal(await page.evaluate(() => window.__stops), 1, 'Esc stops Claude');
    await page.locator('#h5-float-keys [data-key="ArrowDown"]').tap();
    await page.locator('#h5-float-keys [data-key="ArrowUp"]').tap();
    await page.locator('#h5-translate-input').fill('run the totals test');
    await page.locator('#h5-float-keys [data-key="Enter"]').tap();
    await page.waitForFunction(() => document.getElementById('h5-translate-input').value === '' && document.querySelector('.h5-chat-scroll').textContent.includes('run the totals test'));
    // Saved commands: the list of the bar opens in a chat too.
    await page.locator('#h5-float-keys [data-tool="commands"]').tap();
    await page.locator('.h5-add-menu').first().waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('.h5-add-menu').first().waitFor({ state: 'hidden' });
    // Docs opens the page's design sheet.
    await page.locator('#h5-float-keys [data-tool="docs"]').tap();
    await page.waitForFunction(() => window.H5UI.get().design && window.H5UI.get().design.open);
    assert.deepEqual(errors, []);
    await context.close();
  } catch (error) {
    console.error(server.output().slice(-2000));
    throw error;
  } finally { await server.stop(); }
}

// The window over the input row: a Claude session whose input box is on the screen, the row on it. The window stands above the row or below it,
// never over it, and its keys reach the terminal.
async function overRow(browser, { width, height, name }) {
  const { context, page, errors } = await openPage(browser, { viewport: { width, height }, agent: 'claude', storage: { 'h5-input-block': 'on' } });
  const { choose } = finger(context, page);
  await openTerminal(page);
  const rows = await page.evaluate(() => document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div').length);
  // Claude Code's box: a rule, the prompt, a rule, the footer; the cursor in the box.
  const rule = '\u2500'.repeat(30);
  await page.evaluate(text => window.sockets.at(-1).emit(text), `${SCREEN}\x1b[${rows - 3};1H${rule}\r\n\u276f\u00a0\r\n${rule}\r\n  ? for shortcuts\x1b[${rows - 2};3H`);
  await page.waitForFunction(() => document.getElementById('h5-bottom').getAttribute('data-block') === 'open', null, { timeout: 5000 });
  await choose('float');
  await page.locator('#h5-float-keys').waitFor({ state: 'visible', timeout: 5000 });
  await arrived(page);
  const bar = await rectOf(page, '#h5-bottom');
  const box = await rectOf(page, '#h5-float-keys');
  const area = await areaOf(page);
  assert.ok(box.bottom <= bar.top + 1 || box.top >= bar.bottom - 1, `${name}: beside the row, not over it: ${JSON.stringify(box)} and ${JSON.stringify(bar)}`);
  assert.ok(box.left >= area.left + 3 && box.right <= area.right - 3 && box.top >= area.top + 3 && box.bottom <= area.bottom + 1, `${name}: inside the free area: ${JSON.stringify(box)} in ${JSON.stringify(area)}`);
  const before = (await typed(page)).length;
  await page.locator('#h5-float-keys [data-key="ArrowUp"]').tap();
  assert.deepEqual(await typedSince(page, before), [await encode(page, 'ArrowUp')], `${name}: a key of the window reaches the terminal`);
  await shot(page, `${name}-over-row`);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await phone(browser, { width: 390, height: 844, name: 'phone-390' });
    console.log('floating keys, a phone of 390 px: ok');
    await phone(browser, { width: 320, height: 640, name: 'phone-320' });
    console.log('floating keys, a phone of 320 px: ok');
    await phone(browser, { width: 390, height: 844, zh: true, name: 'phone-390-zh' });
    console.log('floating keys, Chinese: ok');
    await overRow(browser, { width: 390, height: 844, name: 'phone-390' });
    await overRow(browser, { width: 320, height: 640, name: 'phone-320' });
    console.log('floating keys, over the input row: ok');
    await reduced(browser);
    console.log('floating keys, reduced motion: ok');
    await computer(browser);
    console.log('floating keys, a computer: ok');
    await chat(browser);
    console.log('floating keys, a chat: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
