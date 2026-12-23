// Zoom and move in the viewer of a prototype (scripts/h5-shell/PrototypeZoom.jsx, prototype-zoom.mjs and the bridge of lib/prototype-doc.js), in real Chromium at
// 390x844 with touch. The page is the real built page; /api/prototypes is the real router over a real service in a temp folder. The fingers are real touches
// sent through the DevTools protocol, each with its own time, so a tap is a tap on a busy machine too. See "Zoom and move" in docs/design/prototypes.md.
// H5_SHOT_DIR=<dir> saves the screenshots (3x).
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

// Real fingers through the DevTools protocol. `points`: [[x, y], ...]; every event gets a time `gap` ms after the last one.
function touches(page, context) {
  let cdp = null;
  let clock = Date.now() / 1000;
  const send = async (type, points = [], gap = 16) => {
    cdp = cdp || await context.newCDPSession(page);
    clock += gap / 1000;
    await cdp.send('Input.dispatchTouchEvent', { type, timestamp: clock, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  };
  const between = (from, to, at) => from.map(([x, y], i) => [x + (to[i][0] - x) * at, y + (to[i][1] - y) * at]);
  return {
    // Fingers go from `from` to `to` (one or two), the second landing after the first.
    async move(from, to, { steps = 8, up = true } = {}) {
      await send('touchStart', from.slice(0, 1), 400);
      if (from.length > 1) await send('touchStart', from);
      for (let i = 1; i <= steps; i += 1) { await send('touchMove', between(from, to, i / steps)); await page.waitForTimeout(20); }
      if (up) await send('touchEnd');
      await page.waitForTimeout(150);
    },
    lift: () => send('touchEnd'),
    async tap(x, y, gap = 400) { await send('touchStart', [[x, y]], gap); await send('touchEnd', [], 40); },
    async doubleTap(x, y) { await this.tap(x, y); await this.tap(x, y, 80); await page.waitForTimeout(500); },
  };
}

// One: a link to Two, a plain button, a field, then a long page. Two and Three: short.
const ONE = '<!doctype html><title>One</title><body style="margin:0;font:16px system-ui"><h1 style="margin:0;padding:16px">One</h1>'
  + '<button data-go="two" id="go-two" style="position:absolute;left:130px;top:380px;width:130px;height:60px">Two</button>'
  + '<button id="noop" style="position:absolute;left:130px;top:470px;width:130px;height:60px">Noop</button>'
  + '<div style="height:2200px;background:linear-gradient(#fff,#cde)"></div><p id="end">the end</p></body>';
const TWO = '<!doctype html><title>Two</title><body style="margin:0"><h1>Two</h1><button data-back style="margin:16px;height:44px">Back</button></body>';
const THREE = '<!doctype html><title>Three</title><body style="margin:0"><h1>Three</h1></body>';
const SCREENS = [{ id: 'one', name: 'One', html: ONE }, { id: 'two', name: 'Two', html: TWO }, { id: 'three', name: 'Three', html: THREE }];

// A made-up wide sheet for a computer: three phone frames side by side.
const SHEET = `<!doctype html><title>Sheet</title><body style="margin:0;font:18px system-ui;background:#eef1f5"><h1 style="margin:32px 48px">Checkout, three variants</h1><div style="display:flex;gap:48px;padding:0 48px">${[1, 2, 3].map(n => `<div style="width:390px;height:720px;border:10px solid #222;border-radius:36px;background:#fff;padding:24px;box-sizing:border-box"><h2>Variant ${n}</h2><p>Order total 42.00</p><p style="font-size:12px">Delivery arrives in two days. Return within thirty days for a refund.</p><button style="width:100%;height:48px">Pay now</button></div>`).join('')}</div></body>`;

async function makeProto(api, { title = 'Zoom test', device = 'phone', screens = SCREENS } = {}) {
  const made = (await call(api, 'POST', '', { title, description: 'Zoom', device, createdBy: ME })).body;
  await api.service.push(made.id, { screens, css: '', start: screens[0].id, message: 'first' }, { by: ME });
  return made.id;
}
const waitScreen = (page, name) => page.waitForFunction(wanted => { const f = document.querySelector('iframe.h5-proto-screen'); return f && f.title === wanted; }, name, { timeout: 10000 });
const zoomOf = page => page.locator('.h5-proto-zoom').evaluate(el => Number(el.dataset.zoom || 1));
const rectOf = (page, selector) => page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
const SCREEN = 'iframe.h5-proto-screen';
const frameRoot = page => page.frameLocator(SCREEN).locator('html');
const scrollOf = page => frameRoot(page).evaluate(root => root.ownerDocument.defaultView.scrollY);
// The screen has been told what zoom is like (a message): a touch before that is the browser's.
const told = (page, value) => frameRoot(page).evaluate((root, wanted) => new Promise(resolve => {
  const end = Date.now() + 8000;
  const look = () => (root.style.touchAction === wanted ? resolve(true) : Date.now() > end ? resolve(root.style.touchAction) : setTimeout(look, 20));
  look();
}), value).then(got => assert.equal(got, true, `the screen's touch-action is ${value}`));
const settledZoom = page => page.waitForFunction(() => document.querySelector('.h5-proto-zoom').getAnimations().length === 0);
// The point of the screen (fractions of its box) under a point of the page.
const under = async (page, x, y) => { const r = await rectOf(page, SCREEN); return { x: (x - r.x) / r.width, y: (y - r.y) / r.height }; };
const near = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a} is not within ${tolerance} of ${b}`);
const still = async page => {
  const now = await page.evaluate(() => ({ scale: window.visualViewport.scale, y: window.scrollY, x: window.scrollX, stage: document.querySelector('#h5-proto-stage').scrollTop + document.querySelector('#h5-proto-stage').scrollLeft }));
  assert.deepEqual(now, { scale: 1, y: 0, x: 0, stage: 0 }, 'the page itself did not zoom or scroll');
};
async function open(page, id, name = 'One') {
  await page.evaluate(proto => window.H5UI.actions.openPrototypes({ id: proto }), id);
  await page.locator(SCREEN).waitFor({ state: 'visible', timeout: 20000 });
  await waitScreen(page, name);
  await page.waitForTimeout(400);
}
const spread = (x, y, from, to) => [[[x - from, y], [x + from, y]], [[x - to, y], [x + to, y]]];
const fit = async (page, action = 'pan-y') => { await page.locator('#h5-proto-zoom-chip').tap(); await settledZoom(page); assert.equal(await zoomOf(page), 1); await page.locator('#h5-proto-zoom-chip').waitFor({ state: 'detached' }); await told(page, action); };

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const reduced of [false, true]) {
      const id = await makeProto(api, { title: reduced ? 'Zoom reduced' : 'Zoom' });
      const { context, page } = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: true, reduced });
      const finger = touches(page, context);
      await open(page, id);
      await told(page, 'pan-y');
      const rest = await rectOf(page, SCREEN);
      const fitScale = rest.width / 390;
      const stage = await rectOf(page, '#h5-proto-stage');
      const centre = { x: rest.x + rest.width / 2, y: rest.y + rest.height / 2 };

      // 1. A pinch inside the screen: around the point between the fingers, 1:1, with no transition.
      const at = { x: centre.x + 20, y: centre.y - 30 };
      const before = await under(page, at.x, at.y);
      await finger.move(...spread(at.x, at.y, 30, 75), { up: false });
      near(await zoomOf(page), 2.5, 0.15, 'the pinch zooms by the distance of the fingers');
      const after = await under(page, at.x, at.y);
      near(after.x, before.x, 0.01, 'the point between the fingers stays (x)');
      near(after.y, before.y, 0.01, 'the point between the fingers stays (y)');
      assert.equal(await page.locator('.h5-proto-zoom').evaluate(el => getComputedStyle(el).transitionDuration), '0s', 'no transition while the fingers are down');
      await finger.lift();
      await page.waitForTimeout(150);
      await told(page, 'none');
      assert.equal(await page.locator('#h5-proto-zoom-chip').textContent(), `${Math.round((await zoomOf(page)) * fitScale * 100)}% · Fit`);
      assert.equal(await page.locator('#h5-proto-zoom-chip').getAttribute('aria-label'), 'Zoom to fit');
      assert.ok((await rectOf(page, '#h5-proto-zoom-chip')).height >= 44, 'a finger fits the chip');
      const chip = await rectOf(page, '#h5-proto-zoom-chip');
      near(chip.y, stage.y + 8, 1, 'the chip is in the top corner of the stage');
      near(chip.x + chip.width, stage.x + stage.width - 8, 1, 'at the right');
      assert.equal(await page.locator('#h5-proto-zoom-chip .MuiChip-label').evaluate(el => el.scrollWidth <= el.clientWidth), true, 'its words are whole');
      await still(page);
      if (SHOTS && !reduced) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'zoomed-390.png') }); }

      // 2. One finger moves the view 1:1 and stops at the edges; nothing changes the screen.
      let now = await rectOf(page, SCREEN);
      await finger.move([[150, centre.y]], [[190, centre.y + 30]]);
      let then = await rectOf(page, SCREEN);
      near(then.x - now.x, 40, 2, 'the view follows the finger (x)');
      near(then.y - now.y, 30, 2, 'the view follows the finger (y)');
      for (let i = 0; i < 4; i += 1) await finger.move([[40, centre.y]], [[380, centre.y]]);
      const left = await rectOf(page, '.h5-proto-zoom');
      near(left.x, stage.x + 8, 2, 'the view stops with the frame at the left edge of the stage');
      assert.equal(await page.locator(SCREEN).getAttribute('title'), 'One', 'a drag that reaches an edge changes no screen');
      assert.equal(await page.locator('.h5-proto-swipe').evaluate(el => el.getAttribute('data-swipe') || el.style.transform), '', 'and nothing swipes');
      assert.equal(await scrollOf(page), 0);

      // 3. At the bottom edge the rest of a drag scrolls the screen's content, both ways.
      for (let i = 0; i < 4; i += 1) await finger.move([[200, centre.y + 180]], [[200, centre.y - 180]]);
      const frameAt = await rectOf(page, '.h5-proto-zoom');
      near(frameAt.y + frameAt.height, stage.y + stage.height - 8, 2, 'the view is at its bottom edge');
      const scrolled = await scrollOf(page);
      assert.ok(scrolled > 200, `the rest of the drag scrolled the screen: ${scrolled}`);
      await finger.move([[200, centre.y - 100]], [[200, centre.y]]);
      assert.equal(await scrollOf(page), scrolled, 'the way back moves the view first');
      for (let i = 0; i < 12 && await scrollOf(page) > 0; i += 1) await finger.move([[200, centre.y - 200]], [[200, centre.y + 200]]);
      assert.equal(await scrollOf(page), 0, 'and then the content, back to its start');
      await fit(page);
      near((await rectOf(page, SCREEN)).x, rest.x, 0.5, 'fit is where it was');

      // 4. At fit one finger scrolls the screen itself and a sideways swipe changes the screen.
      await finger.move([[200, centre.y + 150]], [[200, centre.y - 100]]);
      await page.waitForTimeout(500);
      assert.ok(await scrollOf(page) > 100, 'at fit the screen scrolls as before');
      await frameRoot(page).evaluate(root => root.ownerDocument.defaultView.scrollTo(0, 0));
      await page.waitForTimeout(600);
      await finger.move([[300, centre.y]], [[100, centre.y]]);
      await waitScreen(page, 'Two');
      await page.waitForTimeout(500);
      await finger.move([[100, centre.y]], [[300, centre.y]]);
      await waitScreen(page, 'One');
      await page.waitForTimeout(500);
      await told(page, 'pan-y');

      // 5. A pinch on the stage beside the screen, and one finger on the stage with one in the screen.
      const edge = stage.x + 6;
      const anchorY = centre.y - 40;
      const stageBefore = await under(page, edge, anchorY);
      await finger.move([[edge, anchorY - 40], [edge, anchorY + 40]], [[edge, anchorY - 100], [edge, anchorY + 100]]);
      near(await zoomOf(page), 2.5, 0.15, 'a pinch on the stage zooms');
      near((await under(page, edge, anchorY)).y, stageBefore.y, 0.01, 'around the fingers');
      await still(page);
      await fit(page);
      await finger.move([[edge, centre.y], [centre.x, centre.y]], [[edge - 2, centre.y], [centre.x + 100, centre.y]]);
      assert.ok(await zoomOf(page) > 1.4, 'two fingers in two places are one pinch');
      assert.equal(await page.locator(SCREEN).getAttribute('title'), 'One');
      await fit(page);

      // 6. A tap reaches the screen at any zoom, at the right place; the zoom is kept across screens.
      const button = await (async () => { const r = await rectOf(page, SCREEN); return { x: r.x + r.width * (195 / 390), y: r.y + r.height * (410 / 844) }; })();
      await finger.move(...spread(button.x, button.y, 30, 75));
      await told(page, 'none');
      const kept = await zoomOf(page);
      const target = await page.frameLocator(SCREEN).locator('#go-two').boundingBox();
      await finger.tap(target.x + target.width * 0.8, target.y + target.height * 0.7);
      await waitScreen(page, 'Two');
      await told(page, 'none');
      near(await zoomOf(page), kept, 0.001, 'the zoom is kept');
      await page.locator('.h5-proto-chip[data-screen="one"]').tap();
      await waitScreen(page, 'One');
      await told(page, 'none');
      // A drag that starts on the link is no tap.
      const again = await page.frameLocator(SCREEN).locator('#go-two').boundingBox();
      await finger.move([[again.x + 20, again.y + 20]], [[again.x + 90, again.y + 50]]);
      await page.waitForTimeout(300);
      assert.equal(await page.locator(SCREEN).getAttribute('title'), 'One', 'a drag that starts on a link does not follow it');
      await fit(page);

      // 7. Double tap: closer around the point, and back; on a button it is the screen's.
      const plain = { x: rest.x + rest.width * 0.5, y: rest.y + rest.height * 0.25 };
      const spot = await under(page, plain.x, plain.y);
      await page.locator('.h5-proto-zoom').evaluate(el => { window.zoomMoves = []; el.addEventListener('transitionrun', () => window.zoomMoves.push(1)); });
      await finger.doubleTap(plain.x, plain.y);
      await settledZoom(page);
      near(await zoomOf(page), Math.max(2.5, 1 / fitScale), 0.01, 'a double tap goes closer');
      near((await under(page, plain.x, plain.y)).y, spot.y, 0.01, 'around the tapped point');
      assert.equal((await page.evaluate(() => window.zoomMoves.length)) > 0, !reduced, 'it settles with a short transition, none with reduced motion');
      await told(page, 'none');
      await finger.doubleTap(plain.x, plain.y);
      await settledZoom(page);
      assert.equal(await zoomOf(page), 1, 'and back to fit');
      await told(page, 'pan-y');
      const noop = await page.frameLocator(SCREEN).locator('#noop').boundingBox();
      await finger.doubleTap(noop.x + noop.width / 2, noop.y + noop.height / 2);
      assert.equal(await zoomOf(page), 1, 'a double tap on a button is the button\'s');
      await finger.doubleTap(stage.x + 6, centre.y);
      await settledZoom(page);
      assert.ok(await zoomOf(page) > 2, 'a double tap on the stage zooms too');
      await fit(page);

      // 8. The More menu.
      const menu = async item => { await page.locator('#h5-proto-more').tap(); await page.locator(`#h5-proto-zoom-${item}`).tap(); await page.locator('#h5-proto-more-menu').waitFor({ state: 'hidden' }); await settledZoom(page); };
      await menu('in');
      near(await zoomOf(page), 1.5, 0.01, 'Zoom in');
      await menu('in');
      near(await zoomOf(page), 2.25, 0.01, 'Zoom in again');
      await menu('out');
      near(await zoomOf(page), 1.5, 0.01, 'Zoom out');
      await menu('fit');
      assert.equal(await zoomOf(page), 1, 'Fit to screen');

      // 9. The largest view.
      for (let i = 0; i < 3; i += 1) await finger.move(...spread(centre.x, centre.y, 20, 180));
      near(await zoomOf(page), Math.max(8, 3 / fitScale), 0.01, 'eight times fit, or three times the real size');
      await fit(page);

      // 10. A comment pin dropped while zoomed lands on the tapped spot and keeps its size.
      await page.locator('#h5-proto-comment').tap();
      await page.waitForTimeout(300);
      await finger.move(...spread(centre.x - 30, centre.y - 60, 30, 75));
      await told(page, 'none');
      const tapAt = { x: 170, y: centre.y + 40 };
      const expected = await under(page, tapAt.x, tapAt.y);
      const height = await frameRoot(page).evaluate(root => root.scrollHeight);
      await finger.tap(tapAt.x, tapAt.y);
      await page.locator('#h5-proto-compose-text').fill('here');
      await page.locator('#h5-proto-compose-save').tap();
      await page.locator('.h5-proto-pin[data-comment]').waitFor();
      const stored = (await call(api, 'GET', `/${id}`)).body.comments[0];
      near(stored.x, expected.x, 0.006, 'the pin is where the finger was (x)');
      near(stored.y, expected.y * 844 / height, 0.004, 'and (y)');
      await page.waitForTimeout(500);
      const pin = await rectOf(page, '.h5-proto-pin[data-comment]');
      near(pin.width, 28, 1, 'the pin keeps its own size');
      near(pin.x + pin.width / 2, tapAt.x, 3, 'and stands on the tapped spot (x)');
      near(pin.y + pin.height / 2, tapAt.y, 3, 'and (y)');
      // Fit again (comment mode has no swipe: both directions are the screen's).
      await fit(page, 'pan-x pan-y');
      near((await rectOf(page, '.h5-proto-pin[data-comment]')).width, 28, 1, 'the same size at fit');
      await page.locator('#h5-proto-comment').tap();
      await page.waitForTimeout(300);

      // 11. Another device, Rotate, another version and a closed viewer start at fit.
      const zoomUp = async () => { await menu('in'); assert.ok(await zoomOf(page) > 1); };
      await zoomUp();
      await page.locator('#h5-proto-device').tap();
      await page.locator('#h5-proto-device-tablet').tap();
      await page.waitForTimeout(400);
      assert.equal(await zoomOf(page), 1, 'another device');
      await zoomUp();
      await page.locator('#h5-proto-device').tap();
      await page.locator('#h5-proto-rotate').tap();
      await page.waitForTimeout(400);
      assert.equal(await zoomOf(page), 1, 'Rotate');
      await api.service.push(id, { screens: SCREENS.map(screen => (screen.id === 'two' ? { ...screen, html: TWO.replace('Two</h1>', 'Two!</h1>') } : screen)), css: '', start: 'one', message: 'second' }, { by: ME });
      await noteText(page, 'Updated to version 2');
      await zoomUp();
      await page.locator('#h5-proto-version-button').tap();
      await page.locator('#h5-proto-versions-sheet .h5-proto-version[data-version="1"] [role="button"]').first().tap();
      await page.locator('#h5-proto-versions-sheet').waitFor({ state: 'detached' });
      await page.waitForTimeout(400);
      assert.equal(await zoomOf(page), 1, 'an older version');
      await zoomUp();
      await page.locator('#h5-proto-back').tap();
      await page.locator('#h5-proto-viewer').waitFor({ state: 'detached' });
      await page.evaluate(proto => window.H5UI.actions.openPrototypes({ id: proto }), id);
      await page.locator(SCREEN).waitFor({ state: 'visible' });
      assert.equal(await zoomOf(page), 1, 'a viewer that was closed');

      // 12. The compare view: both screens together, and the divider stays a divider.
      await waitScreen(page, 'One');
      await page.locator('#h5-proto-version-button').tap();
      await page.locator('#h5-proto-compare-open').tap();
      await page.locator('#h5-proto-compare-go').tap();
      await page.locator('.h5-proto-compare-screen[data-side="b"]').waitFor();
      await page.locator('.h5-proto-compare-chip[data-screen="one"]').tap();
      await page.waitForTimeout(800);
      const sideA = '.h5-proto-compare-screen[data-side="a"]';
      const sideB = '.h5-proto-compare-screen[data-side="b"]';
      const both = await rectOf(page, sideA);
      const mid = { x: both.x + both.width / 2, y: both.y + both.height / 2 };
      await finger.move([[mid.x - 50, mid.y], [mid.x + 50, mid.y]], [[mid.x - 110, mid.y], [mid.x + 110, mid.y]]);
      near(await zoomOf(page), 2.2, 0.15, 'the compare view pinches, over both screens');
      const bigA = await rectOf(page, sideA);
      const bigB = await rectOf(page, sideB);
      near(bigA.width, both.width * (await zoomOf(page)), 2, 'A is zoomed');
      near(bigB.x, bigA.x, 0.5, 'B lies on A');
      near(bigB.width, bigA.width, 0.5, 'at the same size');
      await finger.move([[mid.x - 80, mid.y]], [[mid.x - 40, mid.y]]);
      near((await rectOf(page, sideA)).x - bigA.x, 40, 2, 'one finger moves both');
      const handle = page.locator('#h5-proto-slider-handle');
      near((await rectOf(page, '#h5-proto-slider-handle')).width, 44, 1, 'the divider keeps its size');
      const wasAt = Number(await handle.getAttribute('aria-valuenow'));
      const grip = await rectOf(page, '#h5-proto-slider-handle');
      const gripX = grip.x + grip.width / 2;
      const shownA = await rectOf(page, sideA);
      await finger.move([[gripX, mid.y]], [[gripX + 40, mid.y]]);
      near(Number(await handle.getAttribute('aria-valuenow')), wasAt + (40 / shownA.width) * 100, 1.5, 'the divider follows the finger while zoomed');
      near((await rectOf(page, sideA)).x, shownA.x, 0.5, 'and the view stays');
      await page.locator('#h5-proto-zoom-chip').tap();
      await page.locator('#h5-proto-zoom-chip').waitFor({ state: 'detached' });
      assert.deepEqual(await page.evaluate(() => [window.visualViewport.scale, window.scrollY]), [1, 0]);
      assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);
      await context.close();
    }

    // A wide sheet for a computer on a phone.
    {
      const id = await makeProto(api, { title: 'Checkout variants', device: 'desktop', screens: [{ id: 'sheet', name: 'Sheet', html: SHEET }] });
      const { context, page } = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: true });
      const finger = touches(page, context);
      await open(page, id, 'Sheet');
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'desktop-fit-390.png') }); }
      const rest = await rectOf(page, SCREEN);
      // Fingers outside the small frame and on it.
      const point = { x: rest.x + rest.width * 0.2, y: rest.y + rest.height * 0.5 };
      await finger.doubleTap(point.x, point.y);
      await settledZoom(page);
      near((await rectOf(page, SCREEN)).width, 1440, 3, 'a double tap on a computer screen goes to its real size');
      assert.equal(await page.locator('#h5-proto-zoom-chip').textContent(), '100% · Fit');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-zoomed-390.png') });
      await still(page);
      await context.close();
    }

    // A computer with a pointer is as it was.
    {
      const id = await makeProto(api, { title: 'Pointer' });
      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      await open(page, id);
      await page.locator('#h5-proto-more').click();
      await page.locator('#h5-proto-more-menu').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#h5-proto-zoom-in').count(), 0);
      assert.equal(await page.locator('#h5-proto-stage').evaluate(el => el.style.touchAction || getComputedStyle(el).touchAction), 'auto');
      await context.close();
    }
    assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);
    console.log('prototype zoom browser test passed');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
