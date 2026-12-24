// Where the pins of the comments on a prototype are (scripts/h5-shell/PrototypePins.jsx, lib/prototype-anchor.js; "Where a pin is drawn" in
// docs/design/prototypes.md), in real Chromium: a pin stays on what was tapped when the screen, a box in it or a box in that box scrolls, when the view is zoomed, on
// another device and on a newer version; an arrow where it is scrolled out of sight; "uncertain" where it is gone; the jump from the comments list. At 1440x900
// with a mouse and at 390x844 with touch, also with reduced motion. The page is the real built page; /api/prototypes is the real router over a real service in a
// temp folder. H5_SHOT_DIR=<dir> saves screenshots.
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

const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(400); fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

// The screens. `doc` scrolls as a document; `box` in a <main>; `nest` in a list inside a scrolling <main>, beside a drawn phone that is scaled.
const rows = (n, word) => Array.from({ length: n }, (_, i) => `<li class="row" style="height:40px;box-sizing:border-box;border-bottom:1px solid #ccc;padding:10px">${word} ${i + 1}</li>`).join('');
const LIST = 'list-style:none;margin:0;padding:0';
const DOC = `<!doctype html><title>Doc</title><body style="margin:0;font:14px system-ui"><h1 style="margin:0;padding:16px">Doc</h1><ul style="${LIST}">${rows(60, 'Line')}</ul></body>`;
const boxScreen = (before = '', count = 40) => `<!doctype html><title>Box</title><body style="margin:0;font:14px system-ui"><header style="height:44px;background:#dde">Bar</header><main class="stage" style="height:600px;overflow:auto;background:#fff"><h2 style="margin:0;padding:8px">Terminal</h2>${before}<ul style="${LIST}">${rows(count, 'Row')}</ul></main><footer style="height:200px;background:#edd">Foot</footer></body>`;
const NEST = `<!doctype html><title>Nest</title><body style="margin:0;font:14px system-ui"><main id="outer" style="height:844px;overflow:auto"><div style="height:500px;background:#eef">Above</div><div id="phone" style="width:300px;height:400px;overflow:auto;transform:scale(.8);transform-origin:0 0;background:#ffe"><ul style="${LIST}">${rows(40, 'Item')}</ul></div><div style="height:900px;background:#efe">Below</div></main></body>`;
const SCREENS = [{ id: 'doc', name: 'Doc', html: DOC }, { id: 'box', name: 'Box', html: boxScreen() }, { id: 'nest', name: 'Nest', html: NEST }];

const frameOf = async page => (await page.$('iframe.h5-proto-screen')).contentFrame();
const ROW = '.row';
// The middle of the row with this text on the display, whether or not it is in sight.
async function rowAt(page, text, part = { x: 0.25, y: 0.5 }) {
  const element = await page.$('iframe.h5-proto-screen');
  const box = await element.boundingBox();
  const at = await (await element.contentFrame()).evaluate(({ selector, wanted, share }) => {
    const row = [...document.querySelectorAll(selector)].find(el => el.textContent === wanted);
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { x: r.left + r.width * share.x, y: r.top + r.height * share.y, width: innerWidth };
  }, { selector: ROW, wanted: text, share: part });
  return at && { x: box.x + (at.x * box.width) / at.width, y: box.y + (at.y * box.width) / at.width };
}
const pinAt = (page, n) => page.evaluate(id => {
  const el = document.querySelector(`.h5-proto-pin[data-comment="${id}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, state: el.dataset.state, dir: el.dataset.dir || '', title: el.title, text: el.innerText.trim(), border: getComputedStyle(el).borderTopStyle };
}, `c${n}`);
const settle = page => page.waitForTimeout(350);
const scrollTo = async (page, selector, top) => { await (await frameOf(page)).evaluate(([wanted, y]) => { if (wanted) document.querySelector(wanted).scrollTop = y; else window.scrollTo(0, y); }, [selector, top]); await settle(page); };
const scrollOf = async (page, selector) => (await frameOf(page)).evaluate(wanted => (wanted ? document.querySelector(wanted).scrollTop : window.scrollY), selector);
async function onRow(page, n, text, message, by = 2) {
  const pin = await pinAt(page, n);
  const row = await rowAt(page, text);
  assert.ok(pin, `${message}: comment ${n} has a pin`);
  assert.equal(pin.state, 'on', `${message}: it is on its element`);
  assert.ok(row && Math.hypot(pin.x - row.x, pin.y - row.y) <= by, `${message}: the pin (${Math.round(pin.x)},${Math.round(pin.y)}) is on "${text}" (${row && Math.round(row.x)},${row && Math.round(row.y)})`);
  return pin;
}
const show = async (page, screen) => { await page.click(`.h5-proto-chip[data-screen="${screen}"]`); await page.waitForFunction(id => document.querySelector('iframe.h5-proto-screen')?.title.toLowerCase() === id, screen); await page.waitForTimeout(600); };
async function write(page, touch, place, text) {
  if (touch) await page.touchscreen.tap(place.x, place.y); else await page.mouse.click(place.x, place.y);
  await page.waitForSelector('#h5-proto-compose-text');
  await page.fill('#h5-proto-compose-text', text);
  await page.click('#h5-proto-compose-save');
  await page.waitForSelector('#h5-proto-compose', { state: 'detached' });
  await settle(page);
}
const jump = async (page, touch, n) => {
  if (touch) await page.click('#h5-proto-comments-open');
  await page.click(`.h5-proto-comment[data-comment="c${n}"] .h5-proto-comment-text`);
  if (touch) await page.waitForSelector('#h5-proto-sheet', { state: 'detached' });
  await page.waitForTimeout(700);
};
const comments = async (api, id) => (await call(api, 'GET', `/${id}`)).body.comments;
const poll = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // the viewer asks for a new version at once

async function run(browser, api, { touch, reduced = false }) {
  const label = touch ? `phone${reduced ? ', reduced motion' : ''}` : 'computer';
  const made = await call(api, 'POST', '', { title: 'Places', device: 'phone' });
  const id = made.body.id;
  await call(api, 'PUT', `/${id}`, { screens: SCREENS, css: '' });
  await call(api, 'POST', `/${id}/comments`, { screen: 'box', x: 0.5, y: 0.3, text: 'An old one, without an anchor', device: 'phone' }); // comment 1
  const { context, page } = await openPage(browser, api, { viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }, touch, reduced });
  await page.goto(`${ORIGIN}/h5?proto=${id}`);
  await page.waitForSelector('iframe.h5-proto-screen');
  await page.click('#h5-proto-comment');
  await settle(page);

  // A screen that scrolls as a document, tapped while it is scrolled.
  await show(page, 'doc');
  await scrollTo(page, '', 900);
  await write(page, touch, await rowAt(page, 'Line 30'), 'thirty'); // comment 2
  await onRow(page, 2, 'Line 30', `${label}, document`);
  await scrollTo(page, '', 1000);
  await onRow(page, 2, 'Line 30', `${label}, document scrolled on`);
  await scrollTo(page, '', 0);
  let pin = await pinAt(page, 2);
  assert.deepEqual([pin.state, pin.dir], ['out', 'down'], `${label}: an arrow at the lower edge`);
  assert.match(pin.title, /Comment 2: scroll to it/);

  // A box that scrolls inside the screen.
  await show(page, 'box');
  const old = await pinAt(page, 1);
  assert.equal(old.state, 'on');
  await scrollTo(page, 'main', 700);
  assert.deepEqual(await pinAt(page, 1), old, `${label}: a comment without an anchor stays where it always was`);
  await write(page, touch, await rowAt(page, 'Row 25'), 'twenty-five'); // comment 3
  const stored = (await comments(api, id))[2];
  assert.equal(stored.anchor.text, 'Row 25');
  assert.equal(stored.anchor.near, 'Terminal');
  assert.deepEqual([stored.anchor.scrolls[0].top, stored.anchor.scrolls[0].name], [700, 'main.stage']);
  assert.ok(stored.x >= 0 && stored.y > 0, 'the fractions are still there');
  await onRow(page, 3, 'Row 25', `${label}, box`);
  await scrollTo(page, 'main', 800);
  await onRow(page, 3, 'Row 25', `${label}, box scrolled`);
  if (!reduced) await shot(page, `${touch ? 'phone' : 'computer'}-on`);
  await scrollTo(page, 'main', 0);
  pin = await pinAt(page, 3);
  assert.deepEqual([pin.state, pin.dir], ['out', 'down']);
  const edge = await page.evaluate(() => { const r = document.querySelector('iframe.h5-proto-screen').getBoundingClientRect(); return { top: r.top, scale: r.width / 390 }; });
  const bottom = edge.top + 644 * edge.scale;
  assert.ok(pin.y < bottom && pin.y > bottom - 40, `${label}: the arrow rests at the box's lower edge (${pin.y} near ${bottom})`);
  if (!reduced) await shot(page, `${touch ? 'phone' : 'computer'}-arrow`);
  if (touch) await page.touchscreen.tap(pin.x, pin.y); else await page.mouse.click(pin.x, pin.y);
  await settle(page);
  await onRow(page, 3, 'Row 25', `${label}, after the arrow`);
  assert.ok(!(await page.$('#h5-proto-sheet')), 'the arrow scrolls, it does not open the list');
  await scrollTo(page, 'main', 1040);
  assert.equal((await pinAt(page, 3)).dir, 'up');

  // Two more on the same row: each can be tapped.
  await scrollTo(page, 'main', 700);
  for (const text of ['same row', 'and again']) {
    const at = await rowAt(page, 'Row 25', { x: 0.75, y: 0.5 });
    await write(page, touch, at, text); // comments 4 and 5; the second tap would land on the first pin, so its pin is put aside
    if (text === 'same row') await page.addStyleTag({ content: '.h5-proto-pin[data-comment="c4"]{visibility:hidden}' });
  }
  await page.addStyleTag({ content: '.h5-proto-pin[data-comment="c4"]{visibility:visible!important}' });
  await settle(page);
  const spread = await page.evaluate(() => ['c4', 'c5'].map(name => { const el = document.querySelector(`.h5-proto-pin[data-comment="${name}"]`); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }; }));
  assert.ok(Math.hypot(spread[0].x - spread[1].x, spread[0].y - spread[1].y) >= 28, `${label}: two pins on one place lie apart`);
  assert.deepEqual(spread.map(item => item.hit), [true, true]);

  // Show on the screen: the view of the tap, from another screen and from another scroll position; one pulse, none with reduced motion.
  await show(page, 'nest');
  await page.evaluate(() => { window.motionSeen.length = 0; });
  await jump(page, touch, 3);
  assert.equal(await scrollOf(page, 'main'), 700, `${label}: the box is scrolled as it was at the tap`);
  await onRow(page, 3, 'Row 25', `${label}, shown from another screen`);
  const pulses = await page.evaluate(() => window.motionSeen.filter(entry => entry.animation.id === 'h5-motion:pulse').length);
  assert.equal(pulses, reduced ? 0 : 1, `${label}: one pulse`);
  await show(page, 'doc');
  await jump(page, touch, 2);
  assert.equal(await scrollOf(page, ''), 900);
  await onRow(page, 2, 'Line 30', `${label}, document shown`);

  // A box in a box, drawn at 80%.
  await show(page, 'nest');
  await scrollTo(page, '#phone', 600);
  await write(page, touch, await rowAt(page, 'Item 18'), 'eighteen'); // comment 6
  await onRow(page, 6, 'Item 18', `${label}, nested`);
  await scrollTo(page, '#outer', 120);
  await onRow(page, 6, 'Item 18', `${label}, nested, the outer box scrolled`);
  await scrollTo(page, '#phone', 700);
  await scrollTo(page, '#phone', 640);
  await onRow(page, 6, 'Item 18', `${label}, nested, the inner box scrolled`);
  await scrollTo(page, '#phone', 0);
  await scrollTo(page, '#outer', 900);
  assert.deepEqual([(await pinAt(page, 6)).state, (await pinAt(page, 6)).dir], ['out', 'up']);
  await jump(page, touch, 6);
  assert.deepEqual([await scrollOf(page, '#phone'), await scrollOf(page, '#outer')], [600, 0]);
  await onRow(page, 6, 'Item 18', `${label}, nested, shown`);

  if (touch) {
    // Zoomed: on its element at any zoom, its own size, and brought into the stage by the jump.
    await show(page, 'box');
    await scrollTo(page, 'main', 700);
    for (let n = 0; n < 3; n += 1) { await page.click('#h5-proto-more'); await page.click('#h5-proto-zoom-in'); await page.waitForTimeout(400); }
    const zoomed = await onRow(page, 3, 'Row 25', `${label}, zoomed`);
    assert.ok(Math.abs(zoomed.width - 28) < 1, 'its size stays');
    await scrollTo(page, 'main', 740);
    await onRow(page, 3, 'Row 25', `${label}, zoomed and scrolled`);
    await jump(page, touch, 3);
    const shown = await onRow(page, 3, 'Row 25', `${label}, shown while zoomed`);
    const stage = await page.evaluate(() => { const r = document.getElementById('h5-proto-stage').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
    assert.ok(shown.x > stage.left && shown.x < stage.right && shown.y > stage.top && shown.y < stage.bottom, `${label}: the shown pin is in the stage (${shown.x},${shown.y})`);
    assert.ok(await page.$('#h5-proto-zoom-chip'), 'and the zoom stays');
    await page.click('#h5-proto-zoom-chip');
    await page.waitForTimeout(400);
    // The other device: a wider layout.
    await page.click('#h5-proto-device');
    await page.click('#h5-proto-device-desktop');
    await page.waitForTimeout(600);
  } else {
    await show(page, 'box');
    await scrollTo(page, 'main', 700);
    await page.click('#h5-proto-device-desktop');
    await page.waitForTimeout(600);
  }
  await scrollTo(page, 'main', 700);
  await onRow(page, 3, 'Row 25', `${label}, on the desktop frame`);

  // New versions. One that leaves the shown screen as it is: the frame is not loaded again, and the pins of a scrolled screen stay right (also old ones).
  await show(page, 'doc');
  await call(api, 'POST', `/${id}/comments`, { screen: 'doc', x: 0.5, y: 0.5, text: 'old kind', device: 'phone' }); // comment 7
  await poll(page);
  await scrollTo(page, '', 800);
  const seven = await pinAt(page, 7);
  assert.ok(seven, 'the pin by fractions is in sight');
  const later = boxScreen('<p style="height:180px;margin:0">A new part on top</p>');
  await call(api, 'PUT', `/${id}`, { screens: [SCREENS[0], { id: 'box', name: 'Box', html: later }, SCREENS[2]], css: '' });
  await poll(page);
  await page.waitForFunction(() => /Version 2/.test(document.getElementById('h5-proto-subtitle').textContent));
  await settle(page);
  assert.deepEqual(await pinAt(page, 7), seven, `${label}: a version that leaves the screen alone moves no pin`);
  await onRow(page, 2, 'Line 30', `${label}, the same after the push`);
  // One in which the element moved.
  await show(page, 'box');
  await scrollTo(page, 'main', 800);
  await onRow(page, 3, 'Row 25', `${label}, moved in version 2`);
  await scrollTo(page, 'main', 0);
  await jump(page, touch, 3);
  await onRow(page, 3, 'Row 25', `${label}, shown in version 2`);
  // One in which it is gone.
  await call(api, 'PUT', `/${id}`, { screens: [SCREENS[0], { id: 'box', name: 'Box', html: boxScreen('', 20) }, SCREENS[2]], css: '' });
  await poll(page);
  await page.waitForFunction(() => /Version 3/.test(document.getElementById('h5-proto-subtitle').textContent));
  await page.waitForTimeout(600);
  pin = await pinAt(page, 3);
  assert.deepEqual([pin.state, pin.text, pin.border], ['gone', '3?', 'dashed'], `${label}: the look of an uncertain place`);
  assert.match(pin.title, /place uncertain/);
  if (!reduced) await shot(page, `${touch ? 'phone' : 'computer'}-uncertain`);
  if (touch) await page.click('#h5-proto-comments-open');
  assert.match(await page.locator('.h5-proto-comment[data-comment="c3"]').innerText(), /Place uncertain/);
  assert.doesNotMatch(await page.locator('.h5-proto-comment[data-comment="c1"]').innerText(), /Place uncertain/);
  if (touch) { await page.click('#h5-proto-sheet-close'); await page.waitForSelector('#h5-proto-sheet', { state: 'detached' }); }

  // A screen that draws itself again keeps its pins; leaving comment mode stops the listening.
  await show(page, 'nest');
  await (await frameOf(page)).evaluate(() => { const list = document.querySelector('#phone ul'); list.innerHTML = String(list.innerHTML); });
  await scrollTo(page, '#phone', 560);
  await onRow(page, 6, 'Item 18', `${label}, drawn again by its script`);
  await page.click('#h5-proto-comment');
  await settle(page); // the message to the screen takes a moment
  await page.evaluate(() => { window.__places = []; window.addEventListener('message', event => { if (event.data && event.data.type === 'tagent-proto-places') window.__places.push(event.data.places); }); });
  await scrollTo(page, '#phone', 300);
  assert.deepEqual(await page.evaluate(() => window.__places), [], 'no pins, no messages');
  await context.close();
  console.log(`ok: ${label}`);
}

(async () => {
  const api = await startApi();
  const browser = await chromium.launch();
  try {
    await run(browser, api, { touch: false });
    await run(browser, api, { touch: true });
    await run(browser, api, { touch: true, reduced: true });
    assert.deepEqual(pageErrors, []);
    console.log('PASS: the pins of the comments stay on what was tapped');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
