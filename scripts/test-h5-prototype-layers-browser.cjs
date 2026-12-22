// The layers panel of a computer's prototype editor (scripts/h5-shell/PrototypeLayers.jsx, prototype-layers.mjs), in real Chromium, on the built page over a real
// service in a temp folder. See "The layers panel" in docs/design/prototype-editing.md.
// 1440x900: Design | Code; the two tabs; selection both ways; the hover outline; rename, hide (view mode too), lock; group, auto layout, ungroup, duplicate,
// delete, each one undo step with the saved source; dragging rows and the refused drops; the keys; components from the left panel; 2,000 elements.
// 390x844 (touch): Visual, Design and Code as before. H5_SHOT_DIR=<dir> saves the screenshots.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-layers-'));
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

const SCREEN = `<title>Home</title>
<style>p{display:block} .chip{display:inline-flex !important}</style>
<main id="page" style="display:block;padding:24px;font:16px system-ui">
  <header id="top" style="height: 48px; background: #c5cae9"><h1 style="margin:0;font-size:20px">Orders</h1></header>
  <section id="list" style="min-height: 60px; background: #eeeeee">
    <p id="one" style="margin:0;padding:8px">Flat white</p>
    <p id="two" style="margin:0;padding:8px">Espresso</p>
  </section>
  <div id="empty" style="height: 40px; background: #ffe0b2"></div>
  <button id="pay" class="chip" style="margin-top:12px">Pay now</button>
  <img id="pic" alt="" style="width:40px;height:40px" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
</main>`;
const MANY = `<title>Many</title>\n<main>\n${Array.from({ length: 2000 }, (_, i) => `<p>row ${i + 1}</p>`).join('\n')}\n</main>`;

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const made = (await call(api, 'POST', '', { title: 'Layers', device: 'phone', createdBy: ME })).body;
    assert.equal((await call(api, 'PUT', `/${made.id}`, { screens: [{ id: 'home', name: 'Home', html: SCREEN }, { id: 'many', name: 'Many', html: MANY }], css: 'body{margin:0}', start: 'home', message: 'first' })).status, 200);
    const source = async () => (await call(api, 'GET', `/${made.id}`)).body.screens[0].html;

    const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
    await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
    await page.locator('#h5-proto-edit').click();
    await settled(page);
    const live = page.frameLocator('iframe.h5-proto-screen');
    const el = id => live.locator(`#${id}`);

    // ── One design mode on a computer, the panel and its tabs ──
    assert.deepEqual(await page.locator('#h5-proto-edit-mode button').allInnerTexts(), ['Design', 'Code']);
    await page.locator('#h5-proto-edit-panel').waitFor({ state: 'visible' });
    await page.locator('#h5-proto-layers-panel').waitFor({ state: 'visible' });
    assert.equal((await rect(page, '#h5-proto-layers-panel')).w, 280);
    assert.deepEqual(await page.locator('#h5-proto-layer-tabs [role="tab"]').allInnerTexts(), ['Layers', 'Components']);
    const toggle = page.locator('#h5-proto-layers');
    assert.equal(await toggle.getAttribute('aria-label'), 'Layers panel');
    assert.equal(await toggle.getAttribute('title'), 'Layers panel');
    await toggle.click();
    await page.locator('#h5-proto-layers-panel').waitFor({ state: 'detached' });
    await toggle.click();
    await page.locator('#h5-proto-layer-tree').waitFor({ state: 'visible' });
    await settled(page);

    const tree = page.locator('#h5-proto-layer-tree');
    const names = () => page.locator('.h5-proto-layer .h5-proto-layer-name').allInnerTexts().then(list => list.join('|'));
    const shows = wanted => until(names, wanted, 'rows');
    const row = name => page.locator('.h5-proto-layer').filter({ has: page.locator(`.h5-proto-layer-name:text-is("${name}")`) });
    const chosen = () => page.locator('.h5-proto-layer[aria-selected="true"] .h5-proto-layer-name').allInnerTexts().then(list => list.join('|'));
    const marked = wanted => until(chosen, wanted, 'selected rows');
    const label = value => until(() => page.locator('#h5-proto-el-label').innerText(), value, 'label');
    const state = value => until(() => page.locator('#h5-proto-edit-state').innerText(), value, 'state');
    const undo = () => page.locator('#h5-proto-undo').click();
    const menu = async (name, item) => {
      await row(name).click({ button: 'right' });
      await page.locator(`#h5-proto-layer-${item}`).click();
      await page.locator('#h5-proto-layer-menu').waitFor({ state: 'hidden' });
    };
    const ALL = 'Home|main#page|header#top|Orders|section#list|Flat white|Espresso|div#empty|Pay now|img#pic';
    await shows(ALL);
    assert.equal(await tree.getAttribute('role'), 'tree');
    assert.equal(await row('Flat white').getAttribute('aria-level'), '4');
    assert.equal(await row('section#list').getAttribute('aria-expanded'), 'true');
    for (const button of await page.locator('#h5-proto-layer-tree button').all()) assert.equal(await button.getAttribute('aria-label'), await button.getAttribute('title'));
    // What is saved, after an edit: save and read it.
    const saved = async () => {
      await page.locator('#h5-proto-save').click();
      await state('Editing');
      return source();
    };

    // ── Selection both ways ──
    await row('Espresso').click();
    await label('p#two');
    await marked('Espresso');
    await until(() => page.locator('.h5-proto-select-label').innerText(), 'p#two', 'the handles follow');
    await row('section#list').locator('.h5-proto-layer-chevron').click();
    await shows('Home|main#page|header#top|Orders|section#list|div#empty|Pay now|img#pic');
    await el('one').click();
    await label('p#one');
    await shows(ALL);
    await marked('Flat white');
    // Pointing at a row outlines the element on the screen.
    await row('header#top').hover();
    await live.locator('[data-tagent-hover]').waitFor({ state: 'visible' });
    await eventually(async () => {
      const [mine, theirs] = [await live.locator('[data-tagent-hover]').boundingBox(), await el('top').boundingBox()];
      near(mine.y, theirs.y, 2, 'hover y');
      near(mine.height, theirs.height, 2, 'hover height');
    });
    await page.mouse.move(700, 20);
    await live.locator('[data-tagent-hover]').waitFor({ state: 'hidden' });

    // ── Rename, hide, lock ──
    await row('header#top').dblclick();
    await page.locator('#h5-proto-layer-name').fill('Top <bar>');
    await page.keyboard.press('Enter');
    await shows(ALL.replace('header#top', 'Top <bar>'));
    assert.ok((await saved()).includes('<header id="top" style="height: 48px; background: #c5cae9" data-name="Top &lt;bar>">'));
    await undo();
    await shows(ALL);
    await row('Pay now').hover();
    await row('Pay now').locator('.h5-proto-layer-eye').click();
    await el('pay').waitFor({ state: 'hidden' }); // the screen's own !important rule does not bring it back
    await until(() => row('Pay now').getAttribute('data-hidden'), '', 'dimmed');
    assert.equal(await row('Pay now').locator('.h5-proto-layer-eye').getAttribute('aria-label'), 'Show element');
    await row('Pay now').click();
    await until(() => page.locator('.h5-proto-select-box').count(), 0, 'a hidden element has no box');
    assert.ok((await saved()).includes('style="margin-top:12px" hidden>'));
    // Hidden in view mode too.
    await page.locator('#h5-proto-edit-leave').click();
    await page.locator('#h5-proto-edit').waitFor({ state: 'visible' });
    await el('pay').waitFor({ state: 'hidden' });
    await el('one').waitFor({ state: 'visible' });
    await page.locator('#h5-proto-edit').click();
    await settled(page);
    await shows(ALL);
    await row('Pay now').locator('.h5-proto-layer-eye').click();
    await el('pay').waitFor({ state: 'visible' });
    await saved();

    await row('section#list').hover();
    await row('section#list').locator('.h5-proto-layer-lock').click();
    await until(() => row('section#list').getAttribute('data-locked'), '', 'locked');
    await live.locator('#list[data-locked]').waitFor();
    // A click inside it on the screen selects the nearest element that is not locked, and does not type in it.
    await el('two').click();
    await label('main#page');
    await el('two').dblclick();
    await label('main#page');
    assert.equal(await live.locator('[contenteditable]').count(), 0);
    // A drag there moves nothing.
    const from = await el('two').boundingBox();
    await page.mouse.move(from.x + 10, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y - 60, { steps: 8 });
    await page.mouse.up();
    assert.equal(await live.locator('#list > p#one + p#two').count(), 1);
    // The tree still selects and changes it.
    await row('Espresso').click();
    await label('p#two');
    assert.ok((await saved()).includes('<section id="list" style="min-height: 60px; background: #eeeeee" data-locked>'));
    await row('section#list').locator('.h5-proto-layer-lock').click();
    await live.locator('#list:not([data-locked])').waitFor();
    await el('one').click();
    await label('p#one');
    await saved();

    // ── Group, auto layout, ungroup, duplicate, delete: one step each ──
    const clean = await source();
    const step = async (what, check) => {
      await shows(what);
      const html = await saved();
      check(html);
      await undo();
      await shows(ALL);
      assert.equal(await saved(), clean, 'one step');
    };
    await row('div#empty').click();
    await row('Pay now').click({ modifiers: ['Shift'] });
    await marked('div#empty|Pay now');
    await menu('Pay now', 'group');
    await step(ALL.replace('div#empty|Pay now', 'Group|div#empty|Pay now'), html => assert.match(html, /<div data-name="Group">\s*<div id="empty"[\s\S]*<\/button>\s*<\/div>/));
    await row('div#empty').click();
    await row('img#pic').click({ modifiers: ['ControlOrMeta'] });
    await marked('div#empty|img#pic');
    await page.keyboard.press('Shift+A');
    await step('Home|main#page|header#top|Orders|section#list|Flat white|Espresso|Stack|div#empty|img#pic|Pay now', html => assert.ok(html.includes('<div data-name="Stack" style="display: flex; flex-direction: column; gap: 8px">'), html));
    await row('Flat white').click();
    await page.keyboard.press('ControlOrMeta+g');
    await step(ALL.replace('Flat white', 'Group|Flat white'), html => assert.ok(html.includes('<div data-name="Group">'), html));
    await row('section#list').click();
    await page.keyboard.press('ControlOrMeta+Shift+G');
    await step('Home|main#page|header#top|Orders|Flat white|Espresso|div#empty|Pay now|img#pic', html => assert.ok(!html.includes('<section'), html));
    // The same keys with the focus in the screen.
    await el('one').click();
    await label('p#one');
    await page.keyboard.press('ControlOrMeta+g');
    await step(ALL.replace('Flat white', 'Group|Flat white'), html => assert.ok(html.includes('<div data-name="Group">'), html));
    await menu('Flat white', 'duplicate');
    await step(ALL.replace('Flat white', 'Flat white|Flat white'), html => assert.equal(html.match(/id="one"/g).length, 2));
    await row('Flat white').click();
    await page.keyboard.press('Delete');
    await step(ALL.replace('|Flat white', ''), html => assert.ok(!html.includes('Flat white'), html));

    // ── Dragging rows ──
    const dragRow = async (name, onto, at, release = true) => {
      const a = await row(name).boundingBox();
      const b = await row(onto).boundingBox();
      await page.mouse.move(a.x + 80, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + 80, b.y + b.height * at, { steps: 8 });
      if (release) await page.mouse.up();
    };
    const line = position => page.locator(`.h5-proto-layer-drop[data-position="${position}"]`);
    await dragRow('Pay now', 'div#empty', 0.1, false);
    await line('before').waitFor();
    await page.mouse.up();
    await step(ALL.replace('div#empty|Pay now', 'Pay now|div#empty'), html => assert.ok(html.indexOf('id="pay"') < html.indexOf('id="empty"'), html));
    await dragRow('header#top', 'div#empty', 0.9, false);
    await line('after').waitFor();
    await page.mouse.up();
    await step('Home|main#page|section#list|Flat white|Espresso|div#empty|header#top|Orders|Pay now|img#pic', html => assert.ok(html.indexOf('id="empty"') < html.indexOf('id="top"'), html));
    await dragRow('Pay now', 'div#empty', 0.5, false);
    await line('inside').waitFor();
    await page.mouse.up();
    await step(ALL, html => assert.match(html, /<div id="empty"[^>]*>\s*<button id="pay"/));
    // Several rows go together, in source order.
    await row('div#empty').click();
    await row('Pay now').click({ modifiers: ['Shift'] });
    await dragRow('Pay now', 'header#top', 0.1);
    await step('Home|main#page|div#empty|Pay now|header#top|Orders|section#list|Flat white|Espresso|img#pic', html => assert.ok(html.indexOf('id="pay"') < html.indexOf('id="top"'), html));
    // Refused: into itself, into an image, into a text; Escape gives a drag up.
    for (const [name, onto] of [['main#page', 'Flat white'], ['Pay now', 'img#pic'], ['div#empty', 'Flat white']]) {
      await dragRow(name, onto, 0.5, false);
      if (name === 'main#page') assert.equal(await page.locator('.h5-proto-layer-drop').count(), 0, 'not into itself');
      else assert.equal(await line('inside').count(), 0, 'it takes nothing');
      await page.keyboard.press('Escape');
      await page.mouse.up();
    }
    await shows(ALL);
    assert.equal(await page.locator('#h5-proto-save').isDisabled(), true);

    // ── The keys of the tree ──
    await row('Home').click();
    await tree.press('ArrowDown');
    await marked('main#page');
    await tree.press('ArrowRight');
    await marked('header#top');
    await tree.press('ArrowLeft');
    await until(() => row('header#top').getAttribute('aria-expanded'), 'false', 'closed');
    await tree.press('ArrowRight');
    await until(() => row('header#top').getAttribute('aria-expanded'), 'true', 'opened');
    await tree.press('ArrowRight');
    await marked('Orders');
    await tree.press('ArrowLeft');
    await marked('header#top');
    await tree.press('End');
    await marked('img#pic');
    await tree.press('ArrowUp');
    await marked('Pay now');
    await tree.press('Home');
    await marked('Home');
    await tree.press('End');
    await tree.press('F2');
    await page.locator('#h5-proto-layer-name').fill('Photo');
    await page.keyboard.press('Enter');
    await shows(ALL.replace('img#pic', 'Photo'));
    await tree.press('Enter');
    await page.locator('#h5-proto-layer-name').fill('Nothing');
    await page.keyboard.press('Escape');
    await shows(ALL.replace('img#pic', 'Photo'));
    await undo();
    await shows(ALL);
    await row('img#pic').click();
    await tree.press('ControlOrMeta+Shift+H');
    await el('pic').waitFor({ state: 'hidden' });
    await tree.press('ControlOrMeta+Shift+L');
    await live.locator('#pic[data-locked]').waitFor({ state: 'attached' });
    await undo();
    await undo();
    await el('pic').waitFor({ state: 'visible' });
    await tree.press('ControlOrMeta+d');
    await shows(`${ALL}|img#pic`);
    await undo();
    await shows(ALL);

    // ── The Components tab ──
    await page.locator('#h5-proto-tab-components').click();
    await page.locator('#h5-proto-components #h5-proto-library').waitFor({ state: 'visible' });
    await page.locator('#h5-proto-free').waitFor();
    await page.locator('.h5-proto-component[data-kind="chip"]').press('Enter');
    await live.locator('.md-chip').waitFor();
    await undo();
    await page.locator('.h5-proto-component[data-kind="divider"]').click();
    const spot = await el('two').boundingBox();
    await page.mouse.click(spot.x + 20, spot.y + spot.height - 2);
    await live.locator('#two + .md-divider').waitFor({ state: 'attached' });
    await undo();
    await shot(page, 'layers-components');
    await page.locator('#h5-proto-tab-layers').click();
    await shows(ALL);

    // ── Pictures: a nested tree with a hidden and a locked row, and the menu ──
    await row('div#empty').hover();
    await row('div#empty').locator('.h5-proto-layer-eye').click();
    await row('section#list').hover();
    await row('section#list').locator('.h5-proto-layer-lock').click();
    await row('header#top').dblclick();
    await page.locator('#h5-proto-layer-name').fill('Top bar');
    await page.keyboard.press('Enter');
    await row('Pay now').click();
    await page.locator('.h5-proto-select-box').waitFor();
    await shot(page, 'layers-tree');
    await row('Pay now').hover();
    await row('Pay now').locator('.h5-proto-layer-more').click();
    await page.locator('#h5-proto-layer-menu [role="menu"]').waitFor();
    await shot(page, 'layers-menu');
    await page.keyboard.press('Escape');
    await page.locator('#h5-proto-layer-menu').waitFor({ state: 'hidden' });

    // ── Two thousand elements ──
    await page.locator('.h5-proto-chip[data-screen="many"]').click();
    await until(() => page.locator('.h5-proto-layer .h5-proto-layer-name').nth(2).innerText(), 'row 1', 'the other screen');
    assert.ok(await page.locator('.h5-proto-layer').count() < 80, 'only the rows in sight are drawn');
    await row('main').click();
    await tree.press('End');
    await marked('row 2000');
    await label('p');
    await context.close();

    // ── A phone keeps Visual, Design and Code ──
    const small = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true });
    await small.page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
    await small.page.locator('#h5-proto-edit').tap();
    await small.page.locator('#h5-proto-mode-visual').waitFor();
    assert.deepEqual((await small.page.locator('#h5-proto-edit-mode [role="tab"]').allInnerTexts()), ['Visual', 'Design', 'Code']);
    assert.equal(await small.page.locator('#h5-proto-layers, #h5-proto-layers-panel').count(), 0);
    await small.context.close();

    assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);
    console.log('prototype layers browser test passed');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
