// The properties panel of the prototype editor on a computer (scripts/h5-shell/PrototypeProperties.jsx), in real Chromium, on the built page over a real
// service in a temp folder. See "The properties panel" in docs/design/prototype-editing.md.
// 1440x900: what shows by selection; each section writes the inline style and the saved source; arrows and scrub with one undo step, Escape; the fields follow
// a dragged handle; auto layout with the grid in both directions; Fill in a flex row; paddings and corners; shadows; text; Mixed and a write to all; align and
// distribute; the single screen view. A phone's sheet keeps its short list. H5_SHOT_DIR=<dir> saves the screenshots.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-props-'));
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

const SCREEN = `<title>Panel</title>
<main style="display:block;padding:16px;font:16px system-ui;color:#222">
<div id="box" style="width: 220px; padding: 8px; background-color: #c5cae9"><div id="k1" style="width: 40px; height: 30px; background: #7986cb">1</div><div id="k2" style="width: 40px; height: 30px; background: #9fa8da">2</div></div>
<p id="words" style="margin: 16px 0">Words here</p>
<div id="free" style="position: relative; height: 200px"><div id="f1" style="position: absolute; left: 20px; top: 20px; width: 100px; height: 40px; background: #dcedc8">F1</div><div id="f2" style="position: absolute; left: 180px; top: 80px; width: 80px; height: 40px; background: #e1bee7">F2</div><div id="f3" style="position: absolute; left: 60px; top: 150px; width: 60px; height: 30px; background: #ffe0b2">F3</div></div>
</main>`;

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const made = (await call(api, 'POST', '', { title: 'Panel', device: 'phone', createdBy: ME })).body;
    assert.equal((await call(api, 'PUT', `/${made.id}`, { screens: [{ id: 'home', name: 'Panel', html: SCREEN }], css: 'body{margin:0}', start: 'home', message: 'first' })).status, 200);
    const source = async () => (await call(api, 'GET', `/${made.id}`)).body.screens[0].html;

    const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
    await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
    await page.locator('#h5-proto-edit').click();
    await settled(page);
    const live = page.frameLocator('iframe.h5-proto-screen');
    const el = id => live.locator(`#${id}`);
    const style = (id, name) => el(id).evaluate((node, wanted) => node.style.getPropertyValue(wanted), name);
    const styles = (id, wanted) => eventually(async () => assert.deepEqual(Object.fromEntries(await Promise.all(Object.keys(wanted).map(async name => [name, await style(id, name)]))), wanted));
    const field = name => page.locator(`#h5-proto-style-${name}`);
    const value = (name, wanted) => until(() => field(name).inputValue(), wanted, name);
    const placeholder = (name, wanted) => until(() => field(name).getAttribute('placeholder'), wanted, `${name} placeholder`);
    const sections = wanted => until(() => page.locator('.h5-proto-properties > section').evaluateAll(list => list.map(node => node.id.replace('h5-proto-section-', '')).join(' ')), wanted, 'sections');
    const count = wanted => page.waitForFunction(n => { const layer = document.querySelector('.h5-proto-selection'); return (layer ? Number(layer.dataset.count) : 0) === n; }, wanted);
    const none = async () => { if (await page.locator('.h5-proto-selection[data-eid]').count()) await page.keyboard.press('Escape'); await count(0); };
    const pick = async (id, position) => { await none(); await el(id).click(position ? { position } : {}); await count(1); };
    const undo = () => page.locator('#h5-proto-undo').click();
    const fill = async (name, text) => { await field(name).fill(text); await field(name).blur(); };

    // A container: its sections.
    await pick('box', { x: 2, y: 2 });
    await sections('layout auto fill stroke radius effects text');
    await value('width', '220px');
    await value('background-color', '#c5cae9');
    await value('background-color-opacity', '100');

    // Arrows: 1 and 8, one undo step for the visit of the field.
    await field('width').focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    await value('width', '229px');
    await styles('box', { width: '229px' });
    await page.keyboard.press('ArrowDown');
    await styles('box', { width: '228px' });
    await field('width').blur();
    await undo();
    await styles('box', { width: '220px' });

    // Scrub on the field's mark: live, one step at release; Escape gives the old value back.
    const scrubFrom = async () => { const box = await page.locator('#h5-proto-section-layout .h5-proto-scrub', { hasText: 'W' }).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
    let at = await scrubFrom();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 30, at.y, { steps: 5 });
    await styles('box', { width: '250px' });
    await value('width', '250px');
    await page.keyboard.press('Escape');
    await styles('box', { width: '220px' });
    await value('width', '220px');
    await page.mouse.up();
    await count(1);
    at = await scrubFrom();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 20, at.y, { steps: 5 });
    await page.mouse.up();
    await styles('box', { width: '240px' });
    await undo();
    await styles('box', { width: '220px' });

    // Auto layout with the grid, in both directions.
    await page.locator('#h5-proto-auto').check();
    await styles('box', { display: 'flex' });
    const cell = id => page.locator(`#h5-proto-grid [data-cell="${id}"]`).click();
    await cell('21');
    await styles('box', { 'justify-content': 'flex-end', 'align-items': 'center' });
    await page.locator('#h5-proto-direction button[value="column"]').click();
    await styles('box', { 'flex-direction': 'column' });
    await cell('21');
    await styles('box', { 'justify-content': 'center', 'align-items': 'flex-end' });
    await page.locator('#h5-proto-between').check();
    await styles('box', { 'justify-content': 'space-between' });
    await page.locator('#h5-proto-wrap').check();
    await styles('box', { 'flex-wrap': 'wrap' });
    await fill('gap', '12');
    await styles('box', { gap: '12px' });
    await page.locator('#h5-proto-direction button[value="row"]').click();
    await page.locator('#h5-proto-between').uncheck();
    await styles('box', { 'flex-direction': 'row', 'justify-content': 'flex-start' });

    // Padding: one, then each side.
    await fill('padding', '10');
    await styles('box', { 'padding-left': '10px', 'padding-top': '10px' });
    await page.locator('#h5-proto-more-padding').click();
    await fill('padding-left', '20');
    await styles('box', { 'padding-left': '20px', 'padding-top': '10px' });
    await value('padding', '');
    await placeholder('padding', '10px 10px 10px 20px');

    // Fill: colour, opacity, remove.
    await fill('background-color', '#ff0080');
    await fill('background-color-opacity', '40');
    await styles('box', { 'background-color': 'rgba(255, 0, 128, 0.4)' });
    await page.locator('#h5-proto-style-background-color-clear').click();
    await styles('box', { 'background-color': '' });

    // Stroke and corners.
    await fill('border-width', '2');
    await styles('box', { 'border-top-width': '2px', 'border-top-style': 'solid' });
    await field('border-style').selectOption('dashed');
    await styles('box', { 'border-left-style': 'dashed', 'border-left-width': '2px' });
    await fill('border-color', '#112233');
    await styles('box', { 'border-top-color': 'rgb(17, 34, 51)' });
    await fill('border-radius', '6');
    await page.locator('#h5-proto-more-radius').click();
    await fill('border-top-left-radius', '14');
    await styles('box', { 'border-top-left-radius': '14px', 'border-bottom-right-radius': '6px' });

    // Effects.
    await page.locator('#h5-proto-shadow').selectOption('4');
    await eventually(async () => assert.match(await style('box', 'box-shadow'), /rgba\(0, 0, 0, 0\.2\)/));
    await until(() => page.locator('#h5-proto-shadow').inputValue(), '4', 'shadow');
    await page.locator('#h5-proto-shadow').selectOption('custom');
    await fill('box-shadow', '0 0 5px red');
    await eventually(async () => assert.match(await style('box', 'box-shadow'), /5px/));
    await fill('opacity', '50');
    await styles('box', { opacity: '0.5' });
    await page.locator('#h5-proto-clip').check();
    await styles('box', { overflow: 'hidden' });
    await fill('background-color', '#c5cae9');
    const scrolled = to => page.locator('.h5-proto-properties').evaluate((node, end) => { node.parentElement.scrollTop = end ? node.parentElement.scrollHeight : 0; }, to);
    await scrolled(false);
    await shot(page, 'props-container');
    await scrolled(true);
    await shot(page, 'props-container-lower');

    // Fill in a flex row, Fixed again.
    await pick('k1');
    await page.locator('#h5-proto-mode-width').selectOption('fill');
    await styles('k1', { width: '', 'flex-grow': '1', 'flex-basis': '0px' });
    await until(() => page.locator('#h5-proto-mode-width').inputValue(), 'fill', 'mode');
    await page.locator('#h5-proto-mode-width').selectOption('fixed');
    await styles('k1', { 'flex-grow': '' });
    await eventually(async () => assert.match(await style('k1', 'width'), /^\d+px$/));
    await page.locator('#h5-proto-style-align-self').selectOption('center');
    await styles('k1', { 'align-self': 'center' });

    // Text.
    await pick('words');
    await sections('layout fill stroke radius effects text spacing');
    await placeholder('font-size', '16px');
    await field('font-family').selectOption('serif');
    await fill('font-size', '22');
    await page.locator('#h5-proto-style-font-weight').selectOption('700');
    await fill('line-height', '1.6');
    await fill('letter-spacing', '2');
    await fill('color', '#336699');
    await page.locator('#h5-proto-align button[value="justify"]').click();
    await page.locator('#h5-proto-decoration button[value="underline"]').click();
    await styles('words', { 'font-family': 'serif', 'font-size': '22px', 'font-weight': '700', 'line-height': '1.6', 'letter-spacing': '2px', color: 'rgb(51, 102, 153)', 'text-align': 'justify', 'text-decoration-line': 'underline' });
    await page.locator('#h5-proto-text').fill('New words');
    await until(() => el('words').innerText(), 'New words', 'text');
    await page.locator('#h5-proto-section-text').evaluate(node => node.scrollIntoView({ block: 'start' }));
    await shot(page, 'props-text');

    // A free element: X and Y, and the fields follow a dragged handle before it is released.
    await pick('f1');
    await value('left', '20px');
    const handle = page.locator('.h5-proto-handle[data-handle="e"]');
    await eventually(async () => { const h = await handle.boundingBox(); const b = await el('f1').boundingBox(); near(h.x + h.width / 2, b.x + b.width, 3, 'the handle is on the edge'); });
    const h = await handle.boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2 + 40, h.y + h.height / 2, { steps: 8 });
    await eventually(async () => assert.ok(parseFloat(await field('width').inputValue()) > 110, 'the width follows the drag'));
    await page.mouse.up();
    await eventually(async () => assert.equal(await field('width').inputValue(), await style('f1', 'width')));
    await undo();
    await value('width', '100px');

    // Several: Mixed, a write to all, align and distribute.
    await pick('f1');
    for (const [index, id] of ['f2', 'f3'].entries()) { await el(id).click({ modifiers: ['Shift'] }); await count(index + 2); }
    await placeholder('width', 'Mixed');
    assert.equal(await page.locator('#h5-proto-arrange-left').isDisabled(), false);
    await fill('opacity', '80');
    for (const id of ['f1', 'f2', 'f3']) await styles(id, { opacity: '0.8' });
    await field('opacity').blur();
    await scrolled(false);
    await shot(page, 'props-multi');
    await page.locator('#h5-proto-arrange-left').click();
    for (const id of ['f1', 'f2', 'f3']) await styles(id, { left: '20px' });
    await undo();
    await styles('f2', { left: '180px' });
    await page.locator('#h5-proto-arrange-vertical').click();
    await eventually(async () => {
      const boxes = await Promise.all(['f1', 'f2', 'f3'].map(id => el(id).evaluate(node => ({ top: node.offsetTop, height: node.offsetHeight }))));
      near(boxes[1].top - boxes[0].top - boxes[0].height, boxes[2].top - boxes[1].top - boxes[1].height, 1, 'equal gaps');
    });
    // In the flow: off, with the reason.
    await none();
    await el('k1').click();
    await count(1);
    await el('k2').click({ modifiers: ['Shift'] });
    await count(2);
    await until(() => page.locator('#h5-proto-arrange-left').isDisabled(), true, 'align is off');
    await page.locator('#h5-proto-arrange-help').waitFor();

    // It is in the saved source.
    await page.locator('#h5-proto-save').click();
    await eventually(async () => assert.match(await source(), /id="words" style="[^"]*font-size: 22px/));
    assert.match(await source(), /id="box" style="[^"]*opacity: 0\.5/);

    // The single screen view has the same panel.
    await none();
    await page.locator('#h5-proto-canvas').click();
    await page.locator(stage).waitFor({ state: 'detached' });
    await el('words').click();
    await value('font-size', '22px');
    await sections('layout fill stroke radius effects text spacing');
    await context.close();

    // A phone keeps its sheet.
    const phone = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true });
    await phone.page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
    await phone.page.locator('#h5-proto-edit').click();
    await phone.page.frameLocator('iframe.h5-proto-screen').locator('#words').tap();
    await phone.page.locator('#h5-proto-style-open').click();
    await phone.page.locator('#h5-proto-edit-sheet #h5-proto-style-font-size').waitFor();
    assert.equal(await phone.page.locator('.h5-proto-properties').count(), 0);
    assert.equal(await phone.page.locator('#h5-proto-edit-sheet #h5-proto-style-margin').count(), 1);
    await phone.context.close();
    assert.deepEqual(pageErrors, []);
    console.log('prototype properties: ok');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
