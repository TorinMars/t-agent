// Swipe between the screens of a prototype (scripts/h5-shell/Prototypes.jsx, PrototypeSwipe.jsx, prototype-swipe.mjs and the bridge of lib/prototype-doc.js), in real
// Chromium. The page is the real built page; /api/prototypes is the real router over a real service in a temp folder. See "Swipe between screens" in docs/design/prototypes.md.
// - 390x844 (touch, normal and reduced motion): a swipe inside the sandboxed screen and on the stage beside the frame; the frame follows the finger 1:1; the next and
//   previous screen, the back step, the rubber band at both ends, a short drag that springs back, a flick, a box that scrolls sideways, a range input and a mostly
//   vertical drag that keep their own touch, comment mode off, a message from another source ignored, a sheet over the viewer.
// - 1440x900: Left and Right (also from inside the screen, not in a field), off in comment mode, in a menu and on the canvas, the live refresh after steps.
// H5_SHOT_DIR=<dir> saves the screenshots (3x on the phone).
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const express = require('express');
const { createPrototypeService } = require('../services/prototype');
const { createPrototypeBackend } = require('../services/prototype-home');
const { createPrototypeRouter } = require('../routes/prototype');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];
const ME = { instanceId: 'engine-a', taskId: 1, terminalId: 'c1' };

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }] };

function listen(app) { return new Promise(resolve => { const server = http.createServer(app); server.listen(0, '127.0.0.1', () => resolve(server)); }); }

async function startApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-browser-'));
  const service = createPrototypeService({ dataDir: dir, log: () => {} });
  const backend = createPrototypeBackend({ service });
  const sent = [];
  const messages = {
    send: async (caller, body) => { sent.push(body); return { run_id: 'sm_0123456789abcdef', state: 'waiting', target: { engine: 'T01', task_id: 1, terminal_id: 'c1', task_title: 'Fix login', title: 'Claude: login fix' } }; },
    status: async () => ({ state: 'sent' }),
    list: async () => ({ engines: [{ name: 'T01', instance_id: 'engine-a', online: true }], sessions: [
      { target: 'engine-a/1:c1', engine: 'T01', instance_id: 'engine-a', task_id: 1, terminal_id: 'c1', task_title: 'Fix login', title: 'Claude: login fix', agent: 'claude', state: 'idle' },
      { target: 'engine-a/1:c2', engine: 'T01', instance_id: 'engine-a', task_id: 1, terminal_id: 'c2', task_title: 'Fix login', title: 'Claude: second', agent: 'claude', state: 'idle' }] }),
  };
  const app = express();
  app.use('/api/prototypes', createPrototypeRouter({ backend, page: { messages: () => messages, owner: () => 'owner' } }));
  const server = await listen(app);
  return { base: `http://127.0.0.1:${server.address().port}`, server, service, sent, dir };
}
const call = async (api, method, url, body) => {
  const res = await fetch(`${api.base}/api/prototypes${url}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

async function openPage(browser, api, { viewport, touch = false, learn = true, reduced = false }) {
  const context = await browser.newContext({ viewport, ...(reduced ? { reducedMotion: 'reduce' } : {}), ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.addInitScript(() => {
    if (window.top !== window) return; // the sandboxed screens get the page's mocks too (init scripts run in every frame): they have no localStorage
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
  });
  await page.addInitScript(() => { // the animations of ours ("h5-motion:<kind>", motion.mjs) that the page starts, for the motion checks
    if (window.top !== window) return;
    const animate = Element.prototype.animate;
    window.motionSeen = [];
    Element.prototype.animate = function record(keyframes, options) { const animation = animate.call(this, keyframes, options); window.motionSeen.push({ animation, target: this.id || '' }); return animation; };
  });
  await page.addInitScript(`if (window.top === window) (${activityStreamMock.toString()})();`); // not in the sandboxed screens: their fetch must be the browser's own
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
    if (p.startsWith('/api/prototypes')) {
      const body = route.request().postData();
      const res = await fetch(`${api.base}${p}${url.search}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body || undefined });
      return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
    }
    if (p === '/api/learn/enabled') return json({ enabled: learn });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({ 1: { c1: 'running' } });
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/attention' && method === 'GET') return json({ items: [], host: 'T01' });
    if (p === '/api/system/version') return json({ instance_id: 'engine-a', version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().ready !== false, null, { timeout: 15000 }).catch(() => {});
  return { context, page, requests };
}

const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(500); fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const noteText = (page, text) => page.waitForFunction(wanted => [...document.querySelectorAll('*')].some(el => el.children.length === 0 && (el.textContent || '').includes(wanted)), text, { timeout: 25000 });

// Real touches through the DevTools protocol: one finger, a drag in steps (`gap` ms apart) and a hold before the lift so the speed at the lift is zero (a slow drag
// is judged by its distance). A flick is not sent this way: see `scriptedSwipe`.
function fingers(page, context) {
  let cdp = null;
  const send = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  };
  return {
    down: (x, y) => send('touchStart', x, y),
    move: (x, y) => send('touchMove', x, y),
    up: () => send('touchEnd'),
    async drag(from, to, { steps = 8, gap = 30, hold = 150, up = true } = {}) {
      await send('touchStart', from.x, from.y);
      for (let i = 1; i <= steps; i += 1) {
        await send('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
        await page.waitForTimeout(gap);
      }
      if (hold) await page.waitForTimeout(hold);
      if (up) await send('touchEnd');
    },
  };
}

// A touch scripted inside the screen's frame with the time of every event set by the script. The speed of a swipe is measured by the screen's bridge from the
// `timeStamp` of its touch events, and a headless DevTools touch move takes 35 to 70 ms (more on a busy machine), so a flick sent through the protocol is
// only as fast as the machine is idle. Here the events are made in one task and each one is given a time `ms` after the one before, so the speed is the same
// on every run. `rest` is the time between the last move and the lift (a rest of more than the bridge's window lets the speed fall to zero).
async function scriptedSwipe(page, { from, dx, steps = 3, ms = 8, rest = 0 }) {
  await swipeReady(page);
  const frame = page.frameLocator('iframe.h5-proto-screen').locator('html');
  await frame.evaluate((root, { x, y, dx, steps, ms, rest }) => {
    const doc = root.ownerDocument;
    const target = doc.elementFromPoint(x, y) || doc.body;
    const base = performance.now();
    const fire = (type, px, at) => {
      const touch = new Touch({ identifier: 41, target, clientX: px, clientY: y, screenX: px, screenY: y });
      const list = type === 'touchend' ? [] : [touch];
      const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: [touch] });
      Object.defineProperty(event, 'timeStamp', { value: base + at });
      target.dispatchEvent(event);
    };
    fire('touchstart', x, 0);
    for (let i = 1; i <= steps; i += 1) fire('touchmove', x + (dx * i) / steps, i * ms);
    fire('touchend', x + dx, steps * ms + rest);
  }, { x: from.x, y: from.y, dx, steps, ms, rest });
}

// Three screens: One (a link to Two), Two (a box that scrolls sideways, a range input, a text field) and Three. Each has its name in an <h1>.
const ONE = '<!doctype html><title>One</title><body style="margin:0"><h1>One</h1><button data-go="two" id="go-two">Two</button><div style="height:300px"></div></body>';
const TWO = '<!doctype html><title>Two</title><body style="margin:0"><h1>Two</h1>'
  + '<div id="strip" style="overflow-x:auto;width:300px;height:80px;background:#eee"><div style="width:1400px;height:60px;background:linear-gradient(90deg,#faa,#aaf)"></div></div>'
  + '<input type="range" id="range" min="0" max="100" value="50" style="width:300px;display:block;margin:20px 0"><input type="text" id="text" value="x"><div style="height:300px"></div></body>';
const THREE = '<!doctype html><title>Three</title><body style="margin:0"><h1>Three</h1><div style="height:300px"></div></body>';
const SCREENS = [{ id: 'one', name: 'One', html: ONE }, { id: 'two', name: 'Two', html: TWO }, { id: 'three', name: 'Three', html: THREE }];

async function makeProto(api, { title = 'Swipe test' } = {}) {
  const made = (await call(api, 'POST', '', { title, description: 'Three screens', device: 'phone', createdBy: ME })).body;
  await api.service.push(made.id, { screens: SCREENS, css: '', start: 'one', message: 'first' }, { by: ME });
  return made.id;
}
const screenName = page => page.locator('iframe.h5-proto-screen').getAttribute('title');
const waitScreen = (page, name, timeout = 10000) => page.waitForFunction(wanted => { const f = document.querySelector('iframe.h5-proto-screen'); return f && f.title === wanted; }, name, { timeout });
const moved = page => page.locator('.h5-proto-swipe').evaluate(el => { const m = new DOMMatrix(getComputedStyle(el).transform); return { x: Math.round(m.m41 * 10) / 10, opacity: Number(getComputedStyle(el).opacity), phase: el.getAttribute('data-swipe') }; });
const settled = async (page, what) => { await page.waitForFunction(() => { const el = document.querySelector('.h5-proto-swipe'); return el && !el.hasAttribute('data-swipe') && getComputedStyle(el).transform === 'none' && el.getAnimations().length === 0; }, null, { timeout: 5000 }).catch(async () => { throw new Error(`${what}: the frame did not settle: ${JSON.stringify(await moved(page))}`); }); };
// The page tells every screen it loads whether a swipe is on (a `tagent-proto-mode` message after its load); the bridge then sets `touch-action` on the screen's
// root. A touch that comes before that message is not seen as a swipe, which a busy machine turns into a flake: wait for it before every touch in the screen.
const swipeReady = async page => {
  const on = await page.frameLocator('iframe.h5-proto-screen').locator('html').evaluate(root => new Promise(resolve => {
    const ready = () => root.style.touchAction === 'pan-y'; // swipe on, and zoom on: the browser's own pinch is off
    if (ready()) return resolve(true);
    const timer = setInterval(() => { if (ready()) { clearInterval(timer); resolve(true); } }, 20);
    setTimeout(() => { clearInterval(timer); resolve(false); }, 8000);
  }));
  assert.equal(on, true, 'the screen got the mode of the page (a swipe is on)');
};
async function openProto(page, id) {
  await page.evaluate(proto => window.H5UI.actions.openPrototypes({ id: proto }), id);
  await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible', timeout: 20000 });
  await waitScreen(page, 'One');
  await page.waitForTimeout(400); // the bridge has got the mode of the page
}
// A swipe inside the screen (`dx`: negative to the left) from a point of the screen (a fraction of its box).
async function swipeIn(page, fingersOf, dx, { at = [0.5, 0.85], ready = true, ...options } = {}) { // `ready: false` where the swipe is off (comment mode)
  if (ready) await swipeReady(page);
  const box = await page.locator('iframe.h5-proto-screen').boundingBox();
  const from = { x: box.x + box.width * at[0], y: box.y + box.height * at[1] };
  await fingersOf.drag(from, { x: from.x + dx, y: from.y }, options);
}

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── 390x844, touch: normal motion and reduced motion ──
    for (const reduced of [false, true]) {
      const id = await makeProto(api, { title: reduced ? 'Swipe reduced' : 'Swipe' });
      const { context, page } = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: true, reduced });
      const finger = fingers(page, context);
      const suffix = reduced ? '-reduced' : '';
      await openProto(page, id);
      assert.equal(await screenName(page), 'One');
      assert.equal(await page.locator('iframe.h5-proto-screen').evaluate(el => el.contentDocument === null), true, 'the screen stays a sandboxed frame (no access from the page)');

      // 0. A look at the frame in the middle of a short drag (it springs back).
      await swipeIn(page, finger, -60, { up: false });
      await page.waitForTimeout(200);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `mid-swipe-390${suffix}.png`) }); }
      await finger.up();
      await settled(page, 'after the first short drag');
      assert.equal(await screenName(page), 'One');

      // 1. A swipe to the left inside the screen: the frame follows the finger, then the next screen comes in.
      await swipeIn(page, finger, -150, { up: false });
      let now = await moved(page);
      assert.equal(now.phase, 'drag', `the frame is being dragged${reduced ? ' (reduced motion)' : ''}`);
      assert.ok(now.x < -100 && now.x > -190, `the frame follows the finger 1:1 (a 150px drag): ${now.x}`);
      assert.equal(now.opacity, 1, 'only a move while the finger is down');
      assert.equal(await page.locator('.h5-proto-swipe').evaluate(el => getComputedStyle(el).transitionDuration), '0s', 'no transition while the finger is down');
      await page.waitForTimeout(150);
      await finger.up();
      await waitScreen(page, 'Two');
      await settled(page, 'after the swipe to Two');
      assert.equal(await page.locator('.h5-proto-chip[aria-current="true"]').getAttribute('data-screen'), 'two', 'the chip follows');
      const seen = await page.evaluate(() => window.motionSeen.filter(item => item.animation.id === 'h5-motion:proto-swipe-in').map(item => item.animation.effect.getKeyframes().map(frame => Object.keys(frame).filter(key => ['transform', 'opacity'].includes(key)))));
      assert.equal(seen.length >= 1, true, 'the new screen comes in with our own motion');
      if (reduced) assert.ok(seen.every(frames => frames.every(keys => !keys.includes('transform'))), 'with reduced motion the arrival is a fade only');
      else assert.ok(seen.some(frames => frames.some(keys => keys.includes('transform'))), 'the arrival slides in (shared axis X)');
      // It counts as navigation: the back step returns to One.
      assert.equal(await page.locator('#h5-proto-flow-back').isEnabled(), true);
      await page.locator('#h5-proto-flow-back').tap();
      await waitScreen(page, 'One');
      await settled(page, 'after the back step');

      // 2. A swipe to the right goes to the previous screen; at the first screen it only gives a little and springs back.
      await swipeIn(page, finger, 150, { up: false });
      now = await moved(page);
      assert.ok(now.x > 0 && now.x <= 41, `at the first screen the frame gives at most 40px (a rubber band): ${now.x}`);
      await finger.up();
      await page.waitForTimeout(500);
      assert.equal(await screenName(page), 'One', 'nothing changed at the first screen');
      await settled(page, 'after the rubber band');
      await shot(page, `first-screen-390${suffix}`);

      // 3. A short drag springs back; a longer one goes (also by a flick).
      await swipeIn(page, finger, -30);
      await page.waitForTimeout(500);
      assert.equal(await screenName(page), 'One', 'a drag of 30px springs back');
      await settled(page, 'after the short drag');
      // The same 60px (less than 25% of the width) slowly (12 steps 40ms apart, then a rest) springs back; fast (3 steps 8ms apart, the lift at once) it goes.
      const flickFrom = async () => { const box = await page.locator('iframe.h5-proto-screen').boundingBox(); return { x: box.width / 2, y: box.height * 0.85 }; };
      await scriptedSwipe(page, { from: await flickFrom(), dx: -60, steps: 12, ms: 40, rest: 200 });
      await page.waitForTimeout(500);
      assert.equal(await screenName(page), 'One', 'a slow drag of 60px springs back');
      await settled(page, 'after the slow drag of 60px');
      await scriptedSwipe(page, { from: await flickFrom(), dx: -60, steps: 3, ms: 8 });
      await waitScreen(page, 'Two');
      await settled(page, 'after a flick');

      // 4. Two has a box that scrolls sideways, a range input and a text field: a drag that starts in them is theirs.
      await swipeReady(page);
      const strip = page.frameLocator('iframe.h5-proto-screen').locator('#strip');
      const stripBox = await strip.boundingBox();
      await finger.drag({ x: stripBox.x + stripBox.width * 0.85, y: stripBox.y + 30 }, { x: stripBox.x + stripBox.width * 0.15, y: stripBox.y + 30 }, { gap: 25, hold: 100 });
      await page.waitForTimeout(400);
      assert.equal(await screenName(page), 'Two', 'a drag inside a box that scrolls sideways does not change the screen');
      assert.ok(await strip.evaluate(el => el.scrollLeft) > 50, 'the box scrolled itself');
      assert.equal((await moved(page)).x, 0, 'the frame did not move');
      const range = page.frameLocator('iframe.h5-proto-screen').locator('#range');
      const rangeBox = await range.boundingBox();
      await finger.drag({ x: rangeBox.x + rangeBox.width / 2, y: rangeBox.y + rangeBox.height / 2 }, { x: rangeBox.x + rangeBox.width / 2 + 100, y: rangeBox.y + rangeBox.height / 2 }, { gap: 25, hold: 100 });
      await page.waitForTimeout(400);
      assert.equal(await screenName(page), 'Two', 'a range input keeps its own drag');
      assert.ok(Number(await range.inputValue()) > 60, 'the range moved');
      // An up and down drag is the screen's own scroll, not a swipe.
      const boxTwo = await page.locator('iframe.h5-proto-screen').boundingBox();
      await finger.drag({ x: boxTwo.x + 200, y: boxTwo.y + 700 }, { x: boxTwo.x + 230, y: boxTwo.y + 500 }, { gap: 25, hold: 100 });
      await page.waitForTimeout(300);
      assert.equal(await screenName(page), 'Two', 'a mostly vertical drag is not a swipe');
      assert.equal((await moved(page)).x, 0);

      // 5. From an empty place of Two to Three (the last): the end gives a little and springs back.
      await swipeIn(page, finger, -150);
      await waitScreen(page, 'Three');
      await settled(page, 'to Three');
      await swipeIn(page, finger, -150, { up: false });
      now = await moved(page);
      assert.ok(now.x < 0 && now.x >= -41, `at the last screen the frame gives at most 40px: ${now.x}`);
      await finger.up();
      await page.waitForTimeout(500);
      assert.equal(await screenName(page), 'Three');
      await settled(page, 'after the last-screen band');

      // 6. A swipe that starts on the stage beside the frame (the room around the device) works too, and a touch on a chip does not.
      const stageBox = await page.locator('#h5-proto-stage').boundingBox();
      const stageY = stageBox.y + stageBox.height / 2;
      await finger.drag({ x: stageBox.x + 3, y: stageY }, { x: stageBox.x + 3 + 180, y: stageY }, { gap: 25, hold: 100 });
      await waitScreen(page, 'Two');
      await settled(page, 'from the stage');
      assert.equal(await page.locator('.h5-proto-chip[aria-current="true"]').getAttribute('data-screen'), 'two');

      // 7. Comment mode: the swipe is off (a tap places a pin).
      await page.locator('#h5-proto-comment').tap();
      await page.waitForTimeout(400);
      await swipeIn(page, finger, -150, { ready: false });
      await page.waitForTimeout(500);
      assert.equal(await screenName(page), 'Two', 'in comment mode a swipe in the screen does nothing');
      assert.equal((await moved(page)).x, 0);
      await finger.drag({ x: stageBox.x + 3, y: stageY }, { x: stageBox.x + 3 + 180, y: stageY }, { gap: 25, hold: 100 });
      await page.waitForTimeout(400);
      assert.equal(await screenName(page), 'Two', 'in comment mode a swipe on the stage does nothing');
      await page.locator('#h5-proto-comment').tap();
      await page.waitForTimeout(400);

      // 8. A message that does not come from the screen's own window is ignored (the page, a script of the page, another frame).
      await page.evaluate(() => {
        for (const data of [{ type: 'tagent-proto-swipe', phase: 'start', dx: 0 }, { type: 'tagent-proto-swipe', phase: 'move', dx: -200 }, { type: 'tagent-proto-swipe', phase: 'end', dx: -200, velocity: -2 }, { type: 'tagent-proto-key', key: 'ArrowRight' }]) window.postMessage(data, '*');
      });
      await page.waitForTimeout(500);
      assert.equal(await screenName(page), 'Two', 'messages from another source are ignored');
      assert.equal((await moved(page)).x, 0);

      // 9. A sheet over the viewer: nothing behind it moves (the backdrop takes the touch), and the swipe still works after it closes.
      await page.locator('#h5-proto-version-button').tap();
      await page.locator('#h5-proto-versions-sheet').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.locator('#h5-proto-versions-sheet').waitFor({ state: 'detached' });
      await page.waitForTimeout(400);
      await swipeIn(page, finger, 150);
      await waitScreen(page, 'One');
      await settled(page, 'after the sheet');
      assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);
      await context.close();
    }

    // ── 1440x900: the keys ──
    {
      const id = await makeProto(api, { title: 'Swipe keys' });
      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      await openProto(page, id);
      await page.keyboard.press('ArrowRight');
      await waitScreen(page, 'Two');
      await page.keyboard.press('ArrowRight');
      await waitScreen(page, 'Three');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      assert.equal(await screenName(page), 'Three', 'nothing after the last screen');
      await page.keyboard.press('ArrowLeft');
      await waitScreen(page, 'Two');
      // A key pressed inside the screen is relayed by the bridge, except in a field.
      await page.frameLocator('iframe.h5-proto-screen').locator('h1').click();
      await page.keyboard.press('ArrowLeft');
      await waitScreen(page, 'One');
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(300);
      assert.equal(await screenName(page), 'One', 'nothing before the first screen');
      await page.keyboard.press('ArrowRight');
      await waitScreen(page, 'Two');
      await page.frameLocator('iframe.h5-proto-screen').locator('#text').click();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      assert.equal(await screenName(page), 'Two', 'a key in a field of the screen is the field\'s');
      // Steps count as navigation: Back returns through them.
      await page.locator('#h5-proto-stage').click({ position: { x: 5, y: 5 } });
      await page.locator('body').press('ArrowRight');
      await waitScreen(page, 'Three');
      await page.locator('#h5-proto-flow-back').click();
      await waitScreen(page, 'Two');
      // Off: comment mode, the overview, a menu.
      await page.locator('#h5-proto-comment').click();
      await page.waitForTimeout(300);
      await page.locator('#h5-proto-stage').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      assert.equal(await screenName(page), 'Two', 'comment mode: the keys are off');
      await page.locator('#h5-proto-comment').click();
      await page.locator('#h5-proto-more').click();
      await page.locator('#h5-proto-more-menu').waitFor({ state: 'visible' });
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      assert.equal(await screenName(page), 'Two', 'a menu over the viewer takes the key');
      await page.keyboard.press('Escape');
      await page.locator('#h5-proto-more-menu').waitFor({ state: 'hidden' });
      await page.locator('#h5-proto-canvas').click();
      await page.locator('#h5-proto-canvas-stage').waitFor({ state: 'visible' });
      await page.locator('body').press('ArrowRight');
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.h5-proto-board-frame[data-active]').getAttribute('data-screen'), 'two', 'the canvas: the keys are off');
      await page.locator('#h5-proto-canvas').click();
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
      assert.equal(await screenName(page), 'Two');
      // Live refresh still works after steps: a new version arrives and the screen that is shown stays.
      await api.service.push(id, { screens: SCREENS.map(screen => (screen.id === 'three' ? { ...screen, html: THREE.replace('<h1>Three', '<h1>Three!') } : screen)), css: '', start: 'one', message: 'second' }, { by: ME });
      await noteText(page, 'Updated to version 2');
      assert.equal(await screenName(page), 'Two', 'the live refresh keeps the screen that is shown');
      await page.keyboard.press('ArrowRight');
      await waitScreen(page, 'Three');
      assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);
      await context.close();
    }
    console.log('prototype swipe browser test passed');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
