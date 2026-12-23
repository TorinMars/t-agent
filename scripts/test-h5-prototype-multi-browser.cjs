// Several elements on the prototype canvas (scripts/h5-shell/PrototypeSelection.jsx, lib/prototype-edit.js), in real Chromium, on the built page over a real
// service in a temp folder. See "Several elements" in docs/design/prototype-editing.md.
// 1440x900: Shift+click; a marquee from the screen's background, with Cmd/Ctrl anywhere and from beside the frames, and with Shift; what is drawn for 2 and for
// more than 50; delete, duplicate, a style over mixed values, a group move by drag and by arrows, sizes; Cmd/Ctrl+A; copy on one screen and paste on another,
// cut; each one undo step; one element keeps its handles. H5_SHOT_DIR=<dir> saves the screenshots.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-multi-'));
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

const SCREEN = `<title>Cards</title>
<main style="display:block;padding:24px;font:16px system-ui">
<div id="a" style="width: 200px; height: 50px; background: #c5cae9">A</div>
<div id="b" style="margin-top: 16px; width: 160px; height: 50px; background: #b2dfdb">B</div>
<div id="c" style="margin-top: 16px; width: 120px; height: 50px; background: #ffe0b2">C</div>
<div id="d" style="margin-top: 16px; width: 80px; height: 50px; background: #f8bbd0">D</div>
<div id="free" style="position: relative; height: 140px; margin-top: 16px"><div id="f1" style="position: absolute; left: 20px; top: 20px; width: 100px; height: 40px; background: #dcedc8">F1</div><div id="f2" style="position: absolute; left: 180px; top: 80px; width: 80px; height: 40px; background: #e1bee7">F2</div></div>
</main>`;
const OTHER = '<title>Other</title>\n<body style="margin:0;padding:24px;font:16px system-ui">\n<p id="note">note</p>\n</body>';
const MANY = `<title>Many</title>\n<main style="display:flex;flex-wrap:wrap;gap:4px;padding:8px">${Array.from({ length: 60 }, (_, i) => `<i style="width:30px;height:20px;background:#ddd">${i}</i>`).join('')}</main>`;

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const made = (await call(api, 'POST', '', { title: 'Cards', device: 'phone', createdBy: ME })).body;
    assert.equal((await call(api, 'PUT', `/${made.id}`, { screens: [{ id: 'home', name: 'Cards', html: SCREEN }, { id: 'other', name: 'Other', html: OTHER }, { id: 'many', name: 'Many', html: MANY }], css: 'body{margin:0}', start: 'home', message: 'first' })).status, 200);
    const source = async index => (await call(api, 'GET', `/${made.id}`)).body.screens[index].html;

    // 1440 plus the 280px of the layers panel, so the canvas keeps the room these measures are written for.
    const { context, page } = await openPage(browser, api, { viewport: { width: 1720, height: 900 } });
    await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
    await page.locator('#h5-proto-edit').click();
    await settled(page);
    const live = page.frameLocator('iframe.h5-proto-screen');
    const el = id => live.locator(`#${id}`);
    const style = (id, name) => el(id).evaluate((node, wanted) => node.style[wanted], name);
    const order = () => live.locator('main > div').evaluateAll(list => list.map(node => node.id).join(','));
    const label = () => page.locator('#h5-proto-el-label').innerText();
    const labelled = value => until(label, value, `label ${value}`);
    const count = value => page.waitForFunction(wanted => { const layer = document.querySelector('.h5-proto-selection'); return (layer ? Number(layer.dataset.count) : 0) === wanted; }, value);
    const outlined = wanted => until(() => page.locator('.h5-proto-select-item').count(), wanted, 'outlines');
    const handles = wanted => until(() => page.locator('.h5-proto-handle').count(), wanted, 'handles');
    const styles = (pairs, wanted) => eventually(async () => assert.deepEqual(await Promise.all(pairs.map(([id, name]) => style(id, name))), wanted));
    const none = async () => { if (await page.locator('.h5-proto-selection[data-eid]').count()) await page.keyboard.press('Escape'); await count(0); };
    const pick = async (...ids) => {
      await none();
      await el(ids[0]).click();
      await count(1);
      for (let i = 1; i < ids.length; i += 1) { await el(ids[i]).click({ modifiers: ['Shift'] }); await count(i + 1); await outlined(i + 1); }
    };
    const undo = () => page.locator('#h5-proto-undo').click();
    const middle = async id => { const box = await el(id).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
    const drag = async (from, to, during = async () => {}) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await during();
      await page.mouse.up();
    };

    // One element keeps its handles; Shift+click adds and takes out; the order makes the primary one.
    await pick('a');
    await handles(8);
    await el('b').click({ modifiers: ['Shift'] });
    await count(2);
    await labelled('div#b · 2 elements');
    await handles(0);
    await outlined(2);
    await page.locator('.h5-proto-select-all').waitFor();
    await until(() => page.locator('.h5-proto-select-size').innerText(), '2 elements · 200 × 116', 'the chip');
    assert.equal(await page.locator('#h5-proto-text').count(), 0, 'no text field for several');
    await el('b').click({ modifiers: ['Shift'] });
    await count(1);
    await handles(8);
    // A child and what holds it are never both selected.
    await el('f1').click({ modifiers: ['Shift'] });
    await count(2);
    await el('free').click({ modifiers: ['Shift'], position: { x: 180, y: 5 } });
    await count(2);
    await labelled('div#free · 2 elements');
    await page.keyboard.press('Escape');
    await count(0);

    // A marquee from the screen's own background; Shift adds.
    const main = await live.locator('main').boundingBox();
    const a = await el('a').boundingBox();
    const b = await el('b').boundingBox();
    const c = await el('c').boundingBox();
    const d = await el('d').boundingBox();
    // The empty part of <main> is not the body's background: Cmd or Ctrl starts one there.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(mod);
    await drag({ x: a.x + a.width + 40, y: a.y + 4 }, { x: a.x + 20, y: b.y + 10 }, async () => {
      await page.locator('.h5-proto-marquee').waitFor();
      await page.locator('.h5-proto-select-item').nth(1).waitFor();
      await shot(page, 'multi-marquee');
    });
    await page.keyboard.up(mod);
    await count(2);
    await labelled('div#b · 2 elements');
    await page.keyboard.down('Shift');
    await page.keyboard.down(mod);
    await drag({ x: d.x + d.width + 80, y: d.y + 10 }, { x: d.x + 10, y: d.y + 30 });
    await page.keyboard.up(mod);
    await page.keyboard.up('Shift');
    await count(3);
    // ...from the background below the content (the body), without a key...
    await none();
    const screen = await page.locator('iframe.h5-proto-screen').boundingBox();
    await drag({ x: screen.x + 200, y: main.y + main.height + 30 }, { x: screen.x + 30, y: a.y + 10 });
    await count(1);
    await labelled('main');
    // ...and from beside the frames (the gap to the next one).
    const beside = screen.x + screen.width + 40; // more than one step of the drag, so the first move is still beside the frame
    await none();
    await drag({ x: beside, y: b.y + 10 }, { x: screen.x + 60, y: c.y + 10 }, async () => { await page.locator('.h5-proto-marquee').waitFor(); });
    await count(2);
    await labelled('div#c · 2 elements');
    await page.keyboard.down('Shift');
    await drag({ x: beside, y: a.y + 10 }, { x: screen.x + 60, y: a.y + 20 });
    await page.keyboard.up('Shift');
    await count(3);

    assert.equal(await live.locator('body').evaluate(() => String(window.getSelection())), '', 'no text was marked');

    // Mixed values: shown as Mixed, a change is written to all, one step.
    await pick('a', 'b', 'c');
    await page.locator('#h5-proto-style-width[placeholder="Mixed"]').waitFor();
    assert.equal(await page.locator('#h5-proto-style-width').inputValue(), '');
    assert.equal(await page.locator('#h5-proto-style-height').inputValue(), '50px');
    await shot(page, 'multi-selected');
    await page.locator('#h5-proto-style-width').fill('210');
    for (const id of ['a', 'b', 'c']) await until(() => style(id, 'width'), '210px', `${id} width`);
    await undo();
    await styles([['a', 'width'], ['b', 'width'], ['c', 'width']], ['200px', '160px', '120px']);
    await count(3);

    // Delete, duplicate: one step each, with the keys in the screen.
    await pick('a', 'c');
    await page.keyboard.press('Delete');
    await until(order, 'b,d,free', 'deleted');
    await count(0);
    await undo();
    await until(order, 'a,b,c,d,free', 'back');
    await count(2);
    await pick('a', 'c');
    await page.keyboard.press('ControlOrMeta+d');
    await until(order, 'a,a,b,c,c,d,free', 'duplicated');
    await count(2);
    await outlined(2);
    await undo();
    await until(order, 'a,b,c,d,free', 'one step');

    // Arrows move the group among its siblings; the sizes change one by one.
    await pick('b', 'c');
    await page.keyboard.press('ArrowUp');
    await until(order, 'b,c,a,d,free', 'up');
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(200);
    assert.equal(await order(), 'b,c,a,d,free', 'at the start');
    await page.keyboard.press('ArrowDown');
    await until(order, 'a,b,c,d,free', 'down');
    await page.keyboard.press('ControlOrMeta+Shift+ArrowRight');
    await until(() => style('b', 'width'), '168px', 'b wider');
    await until(() => style('c', 'width'), '128px', 'c wider');
    await undo();
    // A size key right after a move, before the screen has said where the moved elements are now, is kept: both keys in one task, so that nothing
    // can come between them.
    await pick('b', 'c');
    await page.evaluate(() => {
      for (const [key, more] of [['ArrowUp', {}], ['ArrowRight', { ctrlKey: true, shiftKey: true }]]) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
    });
    await until(order, 'b,c,a,d,free', 'moved');
    await until(() => style('b', 'width'), '168px', 'b wider after the move');
    await until(() => style('c', 'width'), '128px', 'c wider after the move');
    await undo();
    await until(() => style('b', 'width'), '160px', 'the size undone');
    await undo();
    await until(order, 'a,b,c,d,free', 'the move undone');
    // Shift+Enter: the parents, once each.
    await pick('b', 'c');
    await page.keyboard.press('Shift+Enter');
    await count(1);
    await labelled('main');
    // Placed freely: all move by a px; mixed with the flow: nothing.
    await pick('f1', 'f2');
    await page.keyboard.press('Shift+ArrowRight');
    await until(() => style('f1', 'left'), '28px', 'f1 nudged');
    await until(() => style('f2', 'left'), '188px', 'f2 nudged');
    await undo();
    await styles([['f1', 'left'], ['f2', 'left']], ['20px', '180px']);
    await pick('a', 'f1');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    assert.deepEqual([await order(), await style('f1', 'top')], ['a,b,c,d,free', '20px']);

    // Select all beside the primary one; with nothing selected, the body's children.
    await pick('b');
    await page.keyboard.press('ControlOrMeta+a');
    await count(5);
    await none();
    await page.locator(stage).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await count(1);
    await labelled('main');
    // Not from a field.
    await pick('a');
    await page.locator('#h5-proto-style-width').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.waitForTimeout(200);
    await count(1);

    // Design: dragging one of the selected takes all, in source order.
    await page.locator('#h5-proto-tab-components').click();
    await settled(page);
    await pick('a', 'b');
    const from = await middle('a');
    const last = await el('d').boundingBox();
    await drag(from, { x: last.x + 20, y: last.y + last.height - 4 });
    await until(order, 'c,d,a,b,free', 'both moved');
    await count(2);
    await undo();
    await until(order, 'a,b,c,d,free', 'one step');
    // Freely placed ones go together with the pointer.
    await page.locator('#h5-proto-free').check();
    await settled(page);
    await pick('f1', 'f2');
    const f1 = await middle('f1');
    await page.keyboard.down('Alt');
    const scale = Number(await page.locator(stage).getAttribute('data-scale'));
    await drag(f1, { x: f1.x + 30 * scale, y: f1.y + 10 * scale }); // 30 and 10 of the screen's px
    await page.keyboard.up('Alt');
    await until(() => style('f2', 'left'), '210px', 'f2 went along');
    await styles([['f1', 'left'], ['f1', 'top'], ['f2', 'top']], ['50px', '30px', '90px']);
    await undo();
    await styles([['f1', 'left'], ['f2', 'left']], ['20px', '180px']); // one step
    await page.locator('#h5-proto-free').uncheck();
    await page.locator('#h5-proto-tab-layers').click();
    await settled(page);

    // Copy on one screen, paste on another; cut and paste back.
    await pick('c', 'a');
    await page.keyboard.press('ControlOrMeta+c');
    await none();
    await page.locator('.h5-proto-chip[data-screen="other"]').click();
    await el('note').waitFor();
    await settled(page);
    await el('note').click();
    await count(1);
    await page.keyboard.press('ControlOrMeta+v');
    await until(() => live.locator('#a, #c').evaluateAll(list => list.map(node => node.id).join()), 'a,c', 'pasted after the note, in source order');
    await count(2);
    await undo();
    await until(() => live.locator('#a').count(), 0, 'paste is one step');
    await page.locator(stage).focus();
    await page.keyboard.press('ControlOrMeta+v');
    await until(() => live.locator('body > *:not(script):not(title)').evaluateAll(list => list.filter(node => node.id).map(node => node.id).join()), 'note,a,c', 'at the end of the body');
    await page.keyboard.press('ControlOrMeta+x');
    await until(() => live.locator('#a').count(), 0, 'cut');
    await page.keyboard.press('ControlOrMeta+v');
    await until(() => live.locator('#a').count(), 1, 'and back');
    await undo();
    await undo();
    await until(() => live.locator('#a').count(), 1, 'the cut undone');

    // More than 50: only the box around all.
    await none();
    await page.locator('.h5-proto-chip[data-screen="many"]').click();
    await live.locator('i').first().waitFor();
    await settled(page);
    await live.locator('i').first().click();
    await count(1);
    await page.keyboard.press('ControlOrMeta+a');
    await count(60);
    await page.locator('.h5-proto-select-all').waitFor();
    await outlined(0);
    await eventually(async () => assert.match(await page.locator('.h5-proto-select-size').innerText(), /^60 elements · /));

    await page.locator('#h5-proto-save').click();
    await page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
    const saved = await source(1);
    assert.ok(!/tagent|contenteditable/.test(saved), saved);
    assert.match(saved, /<p id="note">note<\/p>[\s\S]*id="a"[\s\S]*id="c"/);
    await context.close();

    assert.deepEqual(pageErrors, []);
    console.log('prototype multi: OK');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
