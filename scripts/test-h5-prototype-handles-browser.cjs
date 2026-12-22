// Working on the screen on the prototype canvas (scripts/h5-shell/PrototypeSelection.jsx, prototype-handles.mjs), in real Chromium, on the built page over a real
// service in a temp folder. See "Working on the screen" in docs/design/prototype-editing.md.
// 1440x900: the page's selection box matches the element at 50%, 100% and 200% (the screen draws none; the single screen view still does); resize by a corner
// and a side with the saved source, Shift, Escape, double click, one undo step; a snap with its guide; Alt distances; every key, in the flow and placed
// freely, with the focus on the canvas and in the screen; a freely placed element dragged with a snap; a drop into a one-column grid.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-handles-'));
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
const ctrlWheel = async (page, x, y, delta) => { await page.mouse.move(x, y); await page.keyboard.down('Control'); await page.mouse.wheel(0, delta); await page.keyboard.up('Control'); };

const SCREEN = `<title>Layout</title>
<main style="display:block;padding:24px;font:16px system-ui">
<div id="a" style="width: 200px; height: 80px; background: #c5cae9">A</div>
<div id="b" style="margin-top: 40px; margin-left: 30px; width: 120px; height: 60px; background: #b2dfdb">B</div>
<div id="c" style="margin-top: 20px; padding: 10px; height: 40px; background: #ffe0b2">C padded</div>
<p><span id="s" style="background: #eeeeee">inline text</span></p>
<div id="free" style="position: relative; height: 200px"><div id="f1" style="position: absolute; left: 20px; top: 20px; width: 100px; height: 40px; background: #f8bbd0">F1</div><div id="f2" style="position: absolute; left: 200px; top: 120px; width: 80px; height: 60px; background: #dcedc8">F2</div></div>
<div id="g" style="display: grid; gap: 8px"><p id="g1" style="margin: 0; padding: 12px; background: #e1bee7">one</p><p id="g2" style="margin: 0; padding: 12px; background: #d1c4e9">two</p></div>
</main>`;

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const made = (await call(api, 'POST', '', { title: 'Layout', device: 'phone', createdBy: ME })).body;
    assert.equal((await call(api, 'PUT', `/${made.id}`, { screens: [{ id: 'home', name: 'Layout', html: SCREEN }, { id: 'two', name: 'Two', html: '<title>Two</title><h1>Two</h1>' }], css: 'body{margin:0}', start: 'home', message: 'first' })).status, 200);
    const source = async () => (await call(api, 'GET', `/${made.id}`)).body.screens[0].html;

    const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
    await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
    await page.locator('#h5-proto-edit').click();
    await settled(page);
    const live = page.frameLocator('iframe.h5-proto-screen');
    const el = id => live.locator(`#${id}`);
    const style = id => el(id).evaluate(node => Object.fromEntries(['width', 'height', 'left', 'top', 'display'].map(name => [name, node.style[name]])));
    const size = id => el(id).evaluate(node => [node.offsetWidth, node.offsetHeight]);
    const selected = value => page.waitForFunction(wanted => document.querySelector('#h5-proto-el-label').textContent === wanted, value);
    const boxOn = value => page.waitForFunction(wanted => document.querySelector('.h5-proto-select-label') && document.querySelector('.h5-proto-select-label').textContent === wanted, value);
    const chip = value => page.waitForFunction(wanted => document.querySelector('.h5-proto-select-size') && document.querySelector('.h5-proto-select-size').textContent === wanted, value);
    // A tap on the element, after taking back a selection (a second tap on a selected element would type in it).
    const pick = async (id, label = `div#${id}`) => {
      if (await page.locator('.h5-proto-selection').count()) { await page.keyboard.press('Escape'); await page.locator('.h5-proto-selection').waitFor({ state: 'detached' }); }
      await el(id).click();
      await selected(label);
      await boxOn(label);
    };
    const zoom = async percent => {
      await page.locator('#h5-proto-zoom-level').click();
      await page.locator(`#h5-proto-zoom-${percent}`).click();
      await page.locator('#h5-proto-zoom-menu').waitFor({ state: 'hidden' });
      await settled(page);
    };
    // Pans so that the element is in the middle of the stage.
    const bring = async id => {
      const area = await stageBox(page);
      const box = await el(id).boundingBox();
      await page.mouse.move(area.x + 6, area.y + 6);
      const [dx, dy] = [box.x + box.width / 2 - (area.x + area.width / 2), box.y + box.height / 2 - (area.y + area.height / 2)];
      const before = await boardMatrix(page);
      await page.mouse.wheel(dx, dy);
      // Until the board has moved; at an edge it cannot.
      await eventually(async () => assert.notDeepEqual(await boardMatrix(page), before), Math.abs(dx) + Math.abs(dy) > 2 ? 2000 : 0).catch(() => {});
      await settled(page);
    };
    const boxMatches = (id, what, within = 1.5) => eventually(async () => {
      const [mine, theirs] = [await page.locator('.h5-proto-select-box').boundingBox(), await el(id).boundingBox()];
      for (const side of ['x', 'y', 'width', 'height']) near(mine[side], theirs[side], within, `${what} ${side}`);
    });
    // The screen says where the element is a frame or more after it moved: a handle is taken hold of only where the page has it now.
    const followed = async () => {
      const id = (await page.locator('#h5-proto-el-label').innerText()).split('#')[1].split('.')[0];
      await boxMatches(id, `the box follows ${id}`, 0.75);
    };
    const handle = name => page.locator(`.h5-proto-handle[data-handle="${name}"]`);
    const grab = async name => { await followed(); const box = await handle(name).boundingBox(); await page.mouse.move(box.x + 4, box.y + 4); await page.mouse.down(); return { x: box.x + 4, y: box.y + 4 }; };
    // A drag of a handle by monitor px; Alt keeps it from snapping.
    const drag = async (name, dx, dy, keys = ['Alt']) => {
      for (const key of keys) await page.keyboard.down(key);
      const from = await grab(name);
      await page.waitForTimeout(100);
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
      await page.mouse.up();
      for (const key of keys) await page.keyboard.up(key);
    };
    const undo = () => page.locator('#h5-proto-undo').click();
    const styled = (id, wanted) => eventually(async () => assert.deepEqual(await style(id).then(all => Object.fromEntries(Object.keys(wanted).map(name => [name, all[name]]))), wanted));
    const sized = (id, wanted, what) => eventually(async () => assert.deepEqual(await size(id), wanted, what));

    // The box at three zooms; the handles keep their size; the screen draws no outline of its own.
    await pick('a');
    for (const percent of [50, 100, 200]) {
      await zoom(percent);
      await bring('a');
      await boxMatches('a', `${percent}%`);
      await eventually(async () => assert.equal(await page.locator('.h5-proto-handle').count(), 8));
      await eventually(async () => { const one = await handle('se').boundingBox(); assert.deepEqual([one.width, one.height], [8, 8], `${percent}%: a handle is 8px on the monitor`); });
      await chip('200 × 80');
    }
    assert.equal(await live.locator('[data-tagent-outline]').isVisible(), false);
    await zoom(100);
    await bring('b');
    await shot(page, 'handles-selected');

    // A corner changes both, a side one; each is one step.
    await drag('se', 40, 20);
    await sized('a', [240, 100]);
    await chip('240 × 100');
    await boxMatches('a', 'after a resize');
    await page.waitForFunction(() => document.querySelector('#h5-proto-style-width') && document.querySelector('#h5-proto-style-width').value === '240px');
    await eventually(async () => assert.equal(await page.locator('#h5-proto-style-height').inputValue(), '100px', 'the style panel follows'));
    await settled(page);
    await undo();
    await sized('a', [200, 80], 'one undo step');
    await pick('a');
    await bring('b');
    await drag('e', 30, 50);
    await sized('a', [230, 80]);
    await undo();
    await sized('a', [200, 80]);
    await pick('a');
    await drag('se', 100, 0, ['Alt', 'Shift']);
    await sized('a', [300, 120], 'Shift keeps the ratio');
    await undo();
    await sized('a', [200, 80]);
    // Escape gives the drag up.
    await pick('a');
    let from = await grab('se');
    await page.mouse.move(from.x + 60, from.y + 30, { steps: 5 });
    await until(() => el('a').evaluate(node => node.offsetWidth > 250), true, 'the screen shows the drag');
    await page.keyboard.press('Escape');
    await until(() => el('a').evaluate(node => node.offsetWidth), 200, 'put back');
    await page.mouse.up();
    assert.equal(await page.locator('#h5-proto-edit-state').innerText(), 'Editing', 'no step was written');
    await selected('div#a');
    // A double click on a side removes that dimension, on a corner both.
    await followed();
    await handle('e').dblclick();
    await until(async () => (await style('a')).width, '', 'no width');
    await styled('a', { height: '80px' });
    await undo();
    await styled('a', { width: '200px' });
    await pick('a');
    await followed();
    await handle('se').dblclick();
    await until(async () => (await style('a')).height, '', 'no height');
    await styled('a', { width: '' });
    await undo();
    await styled('a', { width: '200px', height: '80px' });
    // Padding counts in what is seen, not in what is written; an inline element becomes inline-block with its first size.
    await pick('c');
    await bring('c');
    await chip('342 × 60');
    await drag('s', 0, 10);
    await styled('c', { height: '50px' });
    await chip('342 × 70');
    await pick('s', 'span#s');
    await eventually(async () => assert.equal(await page.locator('.h5-proto-handle').count(), 6, 'a low box has no side handles'));
    await drag('se', 40, 0);
    await styled('s', { display: 'inline-block' });
    await eventually(async () => assert.ok(parseFloat((await style('s')).width) > 100));
    await undo();
    await styled('s', { display: '', width: '' }); // both in one step

    // Snapping: the right edge of B meets the right edge of A, with a guide; Alt goes past.
    await pick('b');
    await bring('b');
    from = await grab('e');
    await page.mouse.move(from.x + 48, from.y, { steps: 6 });
    let wiggle = 0;
    await eventually(async () => {
      wiggle = 1 - wiggle;
      await page.mouse.move(from.x + 48, from.y + wiggle);
      assert.equal(await page.locator('.h5-proto-guide[data-axis="x"]').count() > 0, true, 'a guide');
    });
    await until(() => el('b').evaluate(node => node.offsetWidth), 170, 'snapped to 224');
    await eventually(async () => assert.equal((await page.locator('.h5-proto-guide[data-axis="x"]').first().boundingBox()).width, 1, 'a thin line'));
    await shot(page, 'handles-resize');
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x + 48, from.y + 1);
    await until(() => el('b').evaluate(node => node.offsetWidth), 168, 'Alt: no snap');
    await eventually(async () => assert.equal(await page.locator('.h5-proto-guide').count(), 0));
    await page.keyboard.up('Alt');
    await page.mouse.move(from.x + 48, from.y);
    await page.mouse.up();
    await until(async () => (await style('b')).width, '170px', 'written');

    // Distances while Alt is held: to the element under the pointer, else to the box around. Nothing changes.
    await pick('a');
    const values = () => page.locator('.h5-proto-gap-value').allTextContents();
    const b = await el('b').boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.move(b.x + 20, b.y + 20, { steps: 3 });
    await until(async () => (await values()).join(), '40', 'the gap to B');
    await eventually(async () => assert.equal((await page.locator('.h5-proto-gap').boundingBox()).width, 1, 'a thin line'));
    await shot(page, 'handles-distance');
    const main = await el('a').boundingBox();
    await page.mouse.move(main.x + main.width + 60, main.y + 10, { steps: 3 });
    await until(async () => (await values()).includes('142'), true, 'to the parent');
    await page.keyboard.up('Alt');
    await until(async () => (await values()).length, 0, 'gone with Alt');

    // ── Keys, with the focus in the screen (a tap put it there) ──
    const order = () => live.locator('main > div').evaluateAll(list => list.map(node => node.id).join(''));
    await pick('b');
    await page.keyboard.press('ArrowUp');
    await until(order, 'bacfreeg', 'up');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await until(order, 'acbfreeg', 'down twice');
    await undo();
    await until(order, 'abcfreeg', 'presses within a second are one step');
    await pick('b');
    await page.keyboard.press('ArrowLeft');
    await until(order, 'bacfreeg', 'left');
    await undo();
    await until(order, 'abcfreeg', 'left undone');
    await pick('b');
    await page.keyboard.press('ControlOrMeta+ArrowRight');
    await until(async () => (await style('b')).width, '171px', 'wider');
    await page.keyboard.press('ControlOrMeta+Shift+ArrowRight');
    await page.keyboard.press('ControlOrMeta+Shift+ArrowDown');
    await page.keyboard.press('ControlOrMeta+ArrowUp');
    await until(async () => `${(await style('b')).width} ${(await style('b')).height}`, '179px 67px', 'sizes');
    await page.keyboard.press('ControlOrMeta+ArrowLeft');
    await until(async () => (await style('b')).width, '178px', 'narrower');
    await el('b').click(); // the Undo button had the focus: a tap (the second on a selected element types, Escape ends that) puts it in the screen
    await live.locator('#b[contenteditable]').waitFor();
    await page.keyboard.press('Escape');
    await live.locator('#b[contenteditable]').waitFor({ state: 'detached' });
    await page.keyboard.press('Shift+Enter');
    await selected('main');
    await page.keyboard.press('Enter');
    await selected('div#a');
    await page.keyboard.press('Tab');
    await selected('div#b');
    await page.keyboard.press('Shift+Tab');
    await selected('div#a');
    await page.keyboard.press('Shift+Tab');
    await selected('div#g');
    await pick('b');
    await page.keyboard.press('ControlOrMeta+d');
    await until(() => live.locator('#b').count(), 2, 'duplicated');
    await page.keyboard.press('Delete');
    await until(() => live.locator('#b').count(), 1, 'deleted');
    // ...and with the focus on the canvas.
    await el('b').click();
    await selected('div#b');
    await page.locator(stage).focus();
    await page.keyboard.press('ArrowUp');
    await until(order, 'bacfreeg', 'from the page');
    await page.keyboard.press('Shift+Enter');
    await selected('main');
    await page.keyboard.press('Enter');
    await selected('div#b');
    await page.keyboard.press('ArrowDown');
    await until(order, 'abcfreeg', 'back');
    // A field keeps its keys: there the arrows step its number.
    await page.locator('#h5-proto-style-width').click();
    await page.keyboard.press('ArrowUp');
    await until(async () => (await style('b')).width, '179px', 'the field steps');
    await page.keyboard.press('ArrowDown');
    await until(async () => (await style('b')).width, '178px', 'and back');
    assert.equal(await order(), 'abcfreeg');
    // Typing in the element keeps them too.
    await pick('a');
    await el('a').click();
    await live.locator('#a[contenteditable]').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    assert.equal(await order(), 'abcfreeg');
    await page.keyboard.press('Escape');

    // Placed freely: the arrows move it by 1px, with Shift by 8px.
    await pick('f1');
    await bring('f1');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await until(async () => `${(await style('f1')).left} ${(await style('f1')).top}`, '21px 28px', 'nudged');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Shift+ArrowUp');
    await until(async () => `${(await style('f1')).left} ${(await style('f1')).top}`, '20px 20px', 'back');
    await page.locator(stage).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await until(async () => (await style('f1')).left, '28px', 'from the page');
    await page.keyboard.press('Shift+ArrowLeft');
    await until(async () => (await style('f1')).left, '20px', 'back from the page');
    // A west handle of a freely placed element keeps the far edge.
    await drag('w', -10, 0);
    await styled('f1', { left: '10px', width: '110px' });
    await undo();
    await styled('f1', { left: '20px', width: '100px' });

    // Dragged with the Free position switch on, it lines up with its sibling; let go, it stays there.
    await page.locator('#h5-proto-tab-components').click();
    await page.locator('#h5-proto-free').check();
    await settled(page);
    await pick('f1');
    await bring('f1');
    let box = await el('f1').boundingBox();
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 188, box.y + 40, { steps: 10 });
    await page.locator('.h5-proto-guide[data-axis="x"]').first().waitFor();
    await until(async () => (await style('f1')).left, '200px', 'snapped to F2');
    await page.mouse.up();
    await page.locator('.h5-proto-guide').first().waitFor({ state: 'detached' });
    await styled('f1', { left: '200px' });
    await chip('100 × 40');
    await boxMatches('f1', 'after a move');
    await undo();
    await styled('f1', { left: '20px' }); // one step
    // Escape gives a move up.
    await pick('f1');
    box = await el('f1').boundingBox();
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + 10, { steps: 6 });
    await until(async () => (await style('f1')).left, '80px', 'moving');
    await page.keyboard.press('Escape');
    await until(async () => (await style('f1')).left, '20px', 'put back');
    await page.mouse.up();
    await selected('div#f1');
    await page.locator('#h5-proto-free').uncheck();

    // A one-column grid is not a row: the upper half of an element is before it, wherever across.
    await bring('g1');
    const tile = await page.locator('.h5-proto-component[data-kind="chip"]').boundingBox();
    const two = await el('g2').boundingBox();
    await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
    await page.mouse.down();
    await page.mouse.move(two.x + two.width * 0.8, two.y + 4, { steps: 12 });
    await page.mouse.up();
    await live.locator('#g1 + * + #g2').waitFor();

    await page.locator('#h5-proto-save').click();
    await page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
    const saved = await source();
    assert.ok(!/tagent|contenteditable/.test(saved), saved);
    assert.match(saved, /id="b" style="[^"]*width: 178px; height: 67px/);
    assert.match(saved, /id="c" style="[^"]*height: 50px/);

    // The single screen view keeps its own outline, and the page draws nothing.
    await bring('a');
    await pick('a');
    await page.locator('#h5-proto-canvas').click();
    await page.locator(stage).waitFor({ state: 'detached' });
    await live.locator('[data-tagent-outline]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.h5-proto-selection').count(), 0);
    await context.close();

    assert.deepEqual(pageErrors, []);
    console.log('prototype handles: OK');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
