// The canvas of a prototype's viewer (scripts/h5-shell/PrototypeCanvas.jsx, prototype-canvas.mjs), in real Chromium, on the built page over a real service in a temp
// folder. See "The canvas" in docs/design/prototype-editing.md.
// - 1440x900: the toggle; every screen as a sandboxed frame, fitted; Ctrl + wheel zooms around the pointer; wheel, Space drag and middle drag pan; the keys
//   and the zoom menu; click and double click on a frame; editing on the canvas (select and change in the active frame, another frame, undo, save); the screen's
//   own Ctrl + wheel, Space and scrolling; a Design-mode drop at 50%.
// - 390x844 (touch): no toggle, the overview stays.
// H5_SHOT_DIR=<dir> saves the screenshots.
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
const SAMPLE = path.join(root, 'test-support', 'prototype-sample');
const pageErrors = [];
const ME = { instanceId: 'engine-a', taskId: 1, terminalId: 'c1' };

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }] };

const sampleScreens = () => JSON.parse(fs.readFileSync(path.join(SAMPLE, 'screens.json'), 'utf8')).screens.map(item => ({ id: item.id, name: item.name, html: fs.readFileSync(path.join(SAMPLE, `${item.id}.html`), 'utf8') }));
const sampleCss = () => fs.readFileSync(path.join(SAMPLE, 'style.css'), 'utf8');

function listen(app) { return new Promise(resolve => { const server = http.createServer(app); server.listen(0, '127.0.0.1', () => resolve(server)); }); }

async function startApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-canvas-'));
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

async function openPage(browser, api, { viewport, touch = false, learn = true, reduced = false, pins = { protos: 1, maps: 2, learn: 3 } }) {
  const context = await browser.newContext({ viewport, ...(reduced ? { reducedMotion: 'reduce' } : {}), ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.addInitScript(pinned => {
    if (window.top !== window) return; // the sandboxed screens get the page's mocks too (init scripts run in every frame): they have no localStorage
    localStorage.setItem('h5-apps-pinned', JSON.stringify(pinned)); // the pinned apps: the rail shows up to three, the phone bar the first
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
  }, pins);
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
const frameOf = page => page.frameLocator('iframe.h5-proto-screen');
const text = (page, selector) => page.locator(selector).first().innerText();
const rect = (page, selector) => page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
// Waits for a state that the page or the screen reports, with an end: a wait that cannot succeed fails instead of hanging the script.
async function until(read, wanted, what) {
  const end = Date.now() + 30000;
  let got = await read();
  while (got !== wanted) {
    assert.ok(Date.now() < end, `${what}: ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
    await new Promise(resolve => setTimeout(resolve, 50));
    got = await read();
  }
}
// The page, the screen and the board each follow a message or a frame later, on a loaded machine much later: a check of a result is repeated until it holds.
async function eventually(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try { await check(); return; } catch (error) { if (Date.now() >= end) throw error; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
async function screenName(page) { return page.locator('iframe.h5-proto-screen').getAttribute('title'); }

const extra = (id, name, body) => ({ id, name, html: `<title>${name}</title><main style="display:block;padding:24px;font:16px system-ui"><h1>${name}</h1>${body}</main>` });
const screensFor = () => [
  ...sampleScreens(),
  extra('orders', 'Orders', '<p id="first">Flat white, today</p><p id="second">Espresso, Monday</p><p id="third">Filter, Sunday</p>'),
  extra('profile', 'Profile', '<p>Signed in as a regular</p><button data-go="home">Home</button>'),
  extra('history', 'A long history of every single order', Array.from({ length: 60 }, (_, i) => `<p>Order number ${i + 1}</p>`).join('')),
];

const stage = '#h5-proto-canvas-stage';
const scaleOf = async page => Number(await page.locator(stage).getAttribute('data-scale'));
const boardMatrix = page => page.locator('.h5-proto-board').evaluate(el => { const m = new DOMMatrixReadOnly(getComputedStyle(el).transform); return { x: m.e, y: m.f, s: m.a }; });
// The view when the easing of a jump is over.
async function settled(page) {
  await page.locator(`${stage}[data-ready]`).waitFor();
  await page.waitForFunction(() => !document.querySelector('.h5-proto-board').getAnimations().length);
  await page.waitForTimeout(60);
  return boardMatrix(page);
}
const stageBox = page => page.locator(stage).boundingBox();
const frameBox = (page, id) => page.locator(`.h5-proto-board-frame[data-screen="${id}"]`).boundingBox();
const activeScreen = page => page.locator('.h5-proto-board-frame[data-active]').getAttribute('data-screen');
const near = (a, b, within, what) => assert.ok(Math.abs(a - b) <= within, `${what}: ${a} is not ${b}`);
const moved = (page, x, y, within, what) => eventually(async () => { const view = await settled(page); near(view.x, x, within, `${what} x`); near(view.y, y, within, `${what} y`); });
const zoomIs = (page, wanted, what) => eventually(async () => { await settled(page); near(await scaleOf(page), wanted, 0.002, what); });
const shows = (page, id, what) => eventually(async () => assert.equal(await activeScreen(page), id, what));
const ctrlWheel = async (page, x, y, delta) => { await page.mouse.move(x, y); await page.keyboard.down('Control'); await page.mouse.wheel(0, delta); await page.keyboard.up('Control'); };

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const made = (await call(api, 'POST', '', { title: 'Corner Coffee', description: 'Order a coffee', device: 'phone', createdBy: ME })).body;
    assert.equal((await call(api, 'PUT', `/${made.id}`, { screens: screensFor(), css: sampleCss(), start: 'home', message: 'first' })).status, 200);
    const latest = async () => (await call(api, 'GET', `/${made.id}`)).body;
    const source = async id => (await latest()).screens.find(screen => screen.id === id).html;

    {
      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
      assert.equal(await page.locator(stage).count(), 0, 'viewing opens on the single screen');
      const toggle = page.locator('#h5-proto-canvas');
      assert.equal(await toggle.getAttribute('aria-label'), 'Canvas');
      assert.equal(await toggle.getAttribute('title'), 'Canvas');
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
      await page.locator('#h5-proto-more').click();
      assert.equal(await page.locator('#h5-proto-overview').count(), 0, 'the canvas takes the place of the overview on a computer');
      await page.keyboard.press('Escape');
      await page.locator('#h5-proto-more-menu').waitFor({ state: 'hidden' });

      await toggle.click();
      await settled(page);
      await eventually(async () => assert.equal(await toggle.getAttribute('aria-pressed'), 'true'));
      await eventually(async () => assert.equal(await page.locator('.h5-proto-board-frame').count(), 6));
      assert.deepEqual(await page.locator('.h5-proto-board-name').allTextContents(), (await latest()).screens.map(screen => screen.name));
      const area = await stageBox(page);
      for (const screen of (await latest()).screens) {
        const box = await frameBox(page, screen.id);
        assert.ok(box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height, `fitted: ${screen.id} ${JSON.stringify(box)}`);
      }
      const frames = await page.locator(`${stage} iframe`).evaluateAll(list => list.map(el => [el.getAttribute('sandbox'), getComputedStyle(el).pointerEvents]));
      assert.equal(frames.length, 6);
      for (const [sandbox, events] of frames) assert.deepEqual([sandbox, events], ['allow-scripts', 'none']);
      assert.equal(await activeScreen(page), 'home');
      await shot(page, 'canvas-view');

      // Ctrl + wheel zooms around the pointer, and the browser's own zoom does not move.
      const at = { x: area.x + area.width * 0.3, y: area.y + area.height * 0.4 };
      const boardUnder = view => ({ x: (at.x - area.x - view.x) / view.s, y: (at.y - area.y - view.y) / view.s });
      const before = await settled(page);
      await ctrlWheel(page, at.x, at.y, -100);
      await page.waitForFunction(([selector, s]) => Number(document.querySelector(selector).dataset.scale) > s + 0.01, [stage, before.s]);
      const after = await settled(page);
      near(boardUnder(after).x, boardUnder(before).x, 4, 'zoom keeps x');
      near(boardUnder(after).y, boardUnder(before).y, 4, 'zoom keeps y');
      assert.equal(await page.evaluate(() => window.visualViewport.scale), 1);

      // A plain wheel pans; Space + drag and a middle-button drag pan.
      await page.mouse.wheel(30, 50);
      await moved(page, after.x - 30, after.y - 50, 2, 'wheel');
      let view = await settled(page);
      await page.keyboard.down(' ');
      await page.locator('.h5-proto-pan-layer').waitFor();
      await page.mouse.down();
      await page.mouse.move(at.x + 40, at.y + 25, { steps: 4 });
      await page.mouse.up();
      await page.keyboard.up(' ');
      await page.locator('.h5-proto-pan-layer').waitFor({ state: 'detached' });
      await moved(page, view.x + 40, view.y + 25, 2, 'space drag');
      let next = await settled(page);
      assert.equal(await activeScreen(page), 'home', 'a drag is not a click');
      view = next;
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(at.x - 20, at.y - 10, { steps: 4 });
      await page.mouse.up({ button: 'middle' });
      await moved(page, view.x - 60, view.y - 35, 2, 'middle drag');

      // The keys and the menu.
      await page.keyboard.press('Shift+0');
      await zoomIs(page, 1, 'Shift+0');
      await eventually(async () => assert.equal(await page.locator('#h5-proto-zoom-level').innerText(), '100%'));
      await page.keyboard.press('=');
      await zoomIs(page, 1.25, 'in');
      await page.keyboard.press('-');
      await zoomIs(page, 1, 'out');
      await page.keyboard.press('Shift+1');
      await eventually(async () => { await settled(page); assert.ok(await scaleOf(page) < 0.6, `fit all: ${await scaleOf(page)}`); });
      const fit = await scaleOf(page);
      await page.keyboard.press('Shift+2');
      await eventually(async () => {
        await settled(page);
        const one = await frameBox(page, 'home');
        near(one.x + one.width / 2, area.x + area.width / 2, 2, 'fit this screen centres the active frame');
        assert.ok(await scaleOf(page) > fit);
      });
      for (const [item, wanted] of [['#h5-proto-zoom-50', 0.5], ['#h5-proto-zoom-200', 2], ['#h5-proto-zoom-fit', fit]]) {
        await page.locator('#h5-proto-zoom-level').click();
        await page.locator(item).click();
        await page.locator('#h5-proto-zoom-menu').waitFor({ state: 'hidden' });
        await zoomIs(page, wanted, item);
      }
      await page.locator('#h5-proto-zoom-in').click();
      await eventually(async () => assert.ok(await scaleOf(page) > fit));
      await page.locator('#h5-proto-zoom-out').click();
      await zoomIs(page, fit, 'out again');
      // 200% on one frame, for the screenshot.
      await page.keyboard.press('Shift+2');
      await settled(page);
      await page.locator('#h5-proto-zoom-level').click();
      await page.locator('#h5-proto-zoom-200').click();
      await page.locator('#h5-proto-zoom-menu').waitFor({ state: 'hidden' });
      await settled(page);
      await shot(page, 'canvas-zoomed');
      await page.keyboard.press('Shift+1');
      await zoomIs(page, fit, 'all again');

      // A click shows a screen, links do nothing, a double click and Enter leave the canvas for it.
      const home = await frameBox(page, 'home');
      await page.mouse.click(home.x + home.width / 2, home.y + home.height / 2);
      await page.waitForTimeout(200);
      assert.equal(await activeScreen(page), 'home', 'data-go does nothing on the canvas');
      await page.locator('.h5-proto-board-frame[data-screen="orders"] .h5-proto-board-hit').click();
      await shows(page, 'orders');
      await eventually(async () => assert.equal(await page.locator('.h5-proto-chip[data-screen="orders"]').getAttribute('aria-current'), 'true'));
      await page.locator('.h5-proto-chip[data-screen="cart"]').click();
      await shows(page, 'cart', 'a chip moves the active frame');
      await page.locator('.h5-proto-board-frame[data-screen="profile"] .h5-proto-board-hit').dblclick();
      await page.locator(stage).waitFor({ state: 'detached' });
      await eventually(async () => assert.equal(await screenName(page), 'Profile'));
      await toggle.click();
      await settled(page);
      await page.locator('.h5-proto-board-frame[data-screen="orders"] .h5-proto-board-hit').focus();
      await page.keyboard.press('Enter');
      await page.locator(stage).waitFor({ state: 'detached' });
      await eventually(async () => assert.equal(await screenName(page), 'Orders'));

      // Comment mode and the version history leave the canvas.
      await toggle.click();
      await settled(page);
      await page.locator('#h5-proto-comment').click();
      await page.locator(stage).waitFor({ state: 'detached' });
      await page.locator('#h5-proto-comment').click();
      await toggle.click();
      await settled(page);
      await page.locator('#h5-proto-version-button').click();
      await page.locator(stage).waitFor({ state: 'detached' });
      await toggle.click();
      await settled(page);
      assert.equal(await page.locator('#h5-proto-versions-panel').count(), 0);
      await toggle.click();

      // ── Editing on the canvas ──
      await page.locator('.h5-proto-chip[data-screen="orders"]').click();
      await page.locator('#h5-proto-edit').click();
      await settled(page);
      const live = page.frameLocator('iframe.h5-proto-screen');
      const label = value => page.waitForFunction(wanted => document.querySelector('#h5-proto-el-label').textContent === wanted, value);
      await eventually(async () => assert.equal(await page.locator('iframe.h5-proto-screen').count(), 1, 'one live frame'));
      assert.equal(await page.locator('iframe.h5-proto-screen').getAttribute('sandbox'), 'allow-scripts');
      await eventually(async () => assert.equal(await page.locator('.h5-proto-board-frame[data-screen="orders"] .h5-proto-board-hit').count(), 0, 'the edited frame takes the pointer'));
      for (const sandbox of await page.locator(`${stage} iframe`).evaluateAll(list => list.map(el => el.getAttribute('sandbox')))) assert.equal(sandbox, 'allow-scripts');
      await live.locator('p#second').click();
      await label('p#second');
      await page.locator('#h5-proto-text').fill('Cortado, Monday');
      await live.locator('p#second', { hasText: 'Cortado' }).waitFor();

      // The screen's own events: Ctrl + wheel zooms the canvas around the pointer, a wheel it cannot use pans, Space drags the board.
      let box = await live.locator('p#third').boundingBox();
      let point = { x: box.x + 20, y: box.y + box.height / 2 };
      const around = view_ => ({ x: (point.x - area2.x - view_.x) / view_.s, y: (point.y - area2.y - view_.y) / view_.s });
      const area2 = await stageBox(page);
      view = await settled(page);
      await ctrlWheel(page, point.x, point.y, -100);
      await page.waitForFunction(([selector, s]) => Number(document.querySelector(selector).dataset.scale) > s + 0.01, [stage, view.s]);
      await eventually(async () => { next = await settled(page); near(around(next).x, around(view).x, 6, 'zoom from the screen keeps x'); near(around(next).y, around(view).y, 6, 'zoom from the screen keeps y'); });
      view = next;
      await page.mouse.wheel(0, 40);
      await page.waitForFunction(([y]) => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.h5-proto-board')).transform).f < y - 5, [view.y]);
      view = await settled(page);
      await live.locator('p#first').click();
      await label('p#first');
      box = await live.locator('p#first').boundingBox();
      await page.mouse.move(box.x + 30, box.y + 5);
      await page.keyboard.down(' ');
      await page.locator('.h5-proto-pan-layer').waitFor();
      await page.mouse.down();
      await page.mouse.move(box.x + 80, box.y + 35, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up(' ');
      await page.locator('.h5-proto-pan-layer').waitFor({ state: 'detached' });
      await moved(page, view.x + 50, view.y + 30, 3, 'space drag over the screen');
      // The zoom keys from inside the screen, and a middle drag over it.
      await live.locator('p#first').click();
      const zoomed = await scaleOf(page);
      await page.keyboard.press('Shift+1'); // the screen has the focus: it hands the key to the canvas
      await page.waitForFunction(([selector, s]) => Number(document.querySelector(selector).dataset.scale) !== s, [stage, zoomed]);
      view = await settled(page);
      box = await live.locator('p#first').boundingBox();
      await page.mouse.move(box.x + 30, box.y + 5);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(box.x + 60, box.y + 25, { steps: 5 });
      await page.mouse.up({ button: 'middle' });
      await moved(page, view.x + 30, view.y + 20, 4, 'middle drag over the screen');

      // Another frame: the draft stays, the picture of the first one follows it.
      await page.keyboard.press('Shift+1');
      await settled(page);
      await page.locator('.h5-proto-board-frame[data-screen="history"] .h5-proto-board-hit').click();
      await shows(page, 'history');
      await page.waitForFunction(() => document.querySelector('.h5-proto-board-frame[data-screen="orders"] iframe').getAttribute('srcdoc').includes('Cortado'));
      // A screen that can scroll scrolls itself, and the board stays.
      await live.locator('h1').click();
      await label('h1');
      view = await settled(page);
      box = await live.locator('h1').boundingBox();
      await page.mouse.move(box.x + 10, box.y + 30);
      await page.mouse.wheel(0, 300);
      await until(() => live.locator('body').evaluate(() => window.scrollY > 100), true, 'the screen scrolls');
      assert.deepEqual(await boardMatrix(page), view);
      await page.locator('#h5-proto-text').fill('Past orders');
      await live.locator('h1', { hasText: 'Past orders' }).waitFor();
      await page.locator('#h5-proto-undo').click();
      await live.locator('h1', { hasText: 'A long history' }).waitFor();
      await page.locator('#h5-proto-redo').click();
      await live.locator('h1', { hasText: 'Past orders' }).waitFor();
      await page.locator('#h5-proto-save').click();
      await page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
      assert.ok((await source('orders')).includes('<p id="second">Cortado, Monday</p>'));
      assert.ok((await source('history')).includes('<h1>Past orders</h1>'));
      assert.ok(!/tagent|contenteditable/.test((await latest()).screens.map(screen => screen.html).join('')));

      // A drop of the Design mode at 50% lands where the pointer is.
      await page.locator('.h5-proto-board-frame[data-screen="orders"] .h5-proto-board-hit').click();
      await page.locator('#h5-proto-tab-components').click();
      await page.keyboard.press('Shift+2');
      await settled(page);
      await page.locator('#h5-proto-zoom-level').click();
      await page.locator('#h5-proto-zoom-50').click();
      await page.locator('#h5-proto-zoom-menu').waitFor({ state: 'hidden' });
      await settled(page);
      await zoomIs(page, 0.5, 'half');
      await live.locator('p#third').waitFor();
      const tile = await page.locator('.h5-proto-component[data-kind="button"], .h5-proto-component').first().boundingBox();
      const target = await live.locator('p#third').boundingBox();
      await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + 2, { steps: 12 });
      await page.mouse.up();
      await live.locator('p#second + * + p#third').waitFor();
      await eventually(async () => assert.equal(await live.locator('p#first + p#second').count(), 1, 'between the second and the third, not higher'));
      // The active frame with the placed element selected, about 75%, for the screenshot.
      await page.keyboard.press('Shift+2');
      await settled(page);
      await shot(page, 'canvas-edit');
      // Off and on again keeps the draft.
      await toggle.click();
      await page.locator(stage).waitFor({ state: 'detached' });
      await live.locator('p#second + * + p#third').waitFor();
      await toggle.click();
      await settled(page);
      await live.locator('p#second + * + p#third').waitFor();
      assert.equal(await page.locator('#h5-proto-edit-state').innerText(), 'Unsaved changes');
      await page.locator('#h5-proto-save').click();
      await page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
      assert.match(await source('orders'), /Cortado, Monday<\/p>[\s\S]*md-[\s\S]*<p id="third">/);
      await page.locator('#h5-proto-edit-leave').click();
      await page.locator(stage).waitFor({ state: 'detached' }); // the view was on the single screen before
      await context.close();
    }

    // ── A phone: as before ──
    {
      const { context, page } = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true });
      await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#h5-proto-canvas').count(), 0);
      await page.locator('#h5-proto-more').tap();
      await page.locator('#h5-proto-overview').tap();
      await page.locator('#h5-proto-overview-grid').waitFor({ state: 'visible' });
      await page.locator('.h5-proto-card[data-screen="home"]').tap();
      await page.locator('#h5-proto-edit').tap();
      await page.locator('#h5-proto-edit-actions').waitFor({ state: 'visible' });
      assert.equal(await page.locator(stage).count(), 0);
      await context.close();
    }
    assert.deepEqual(pageErrors, []);
    console.log('prototype canvas: OK');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
