// The Prototypes page (scripts/h5-shell/Prototypes.jsx, prototypes-model.mjs), in real Chromium. The page is the real built page; /api/prototypes is the real
// router (routes/prototype.js) over a real service in a temp folder, reached through the route mock; the delivery of "Ask the agent to revise" is mocked.
// See "The page" and "Sandbox" in docs/design/prototypes.md.
// - 1440x900: the empty list; a prototype made through the API in the list (title, screens, edited, open-comment badge, "Made in"); the viewer (device frame
//   at real size, scaled to fit), device switch and rotate; a click on a data-go element goes to the screen, the back step returns; no overview (the canvas); the screen
//   chips; comment mode (a click drops a pin, the text field, the panel with the comment, reply, resolve); "Ask the agent to revise" sends one message to the
//   mocked delivery and shows the capsule; a push from outside shows within the poll; Copy link, Delete.
// - A hostile screen: fetch, XHR, form, top navigation, window.parent.document, an external image and a script of its own all fail, and nothing of it
//   leaks into the page's DOM.
// - 390x844 (touch): the phone layout (a full-screen page with its back button, the device menu, the overview, the comments sheet; every tap target of the list, the viewer and the comments at least 44px). Prototypes
//   is the pinned app of the bar (the item `#h5-bnav-protos`; no drawer row any more); not pinned it is not in the bar, and with Learn pinned first and then off the next pin takes its place
//   ("Built in step 6" in docs/design/apps-built-steps-6-11.md).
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
const { phoneDrawer, phoneGo } = require('./h5-phone-nav.cjs');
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

// A screen that tries everything a hostile screen could: the answers are written into its own body, and into a global the test reads through a go message.
const HOSTILE = `<!doctype html><title>Hostile</title><body><p id="out">running</p><button data-go="safe" id="go">Go</button><img id="ext" src="http://evil.test/pixel.png" alt="">
<form id="f" action="http://evil.test/post" method="post"><input name="a" value="b"><button id="send">Send</button></form>
<script>
const results = {};
const done = [];
const note = (name, value) => { results[name] = value; };
try { fetch('http://evil.test/x').then(() => note('fetch', 'ok'), () => note('fetch', 'blocked')); } catch (error) { note('fetch', 'blocked'); }
try { const x = new XMLHttpRequest(); x.open('GET', 'http://evil.test/x'); x.onerror = () => note('xhr', 'blocked'); x.onload = () => note('xhr', 'ok'); x.send(); } catch (error) { note('xhr', 'blocked'); }
try { note('parent', String(window.parent.document.title)); } catch (error) { note('parent', 'blocked'); }
try { top.location.href = 'http://evil.test/top'; note('top', 'ok'); } catch (error) { note('top', 'blocked'); }
try { note('cookie', document.cookie === '' ? 'empty' : 'read'); } catch (error) { note('cookie', 'blocked'); }
try { note('storage', String(localStorage.length)); } catch (error) { note('storage', 'blocked'); }
try { const w = window.open('http://evil.test/pop'); note('popup', w ? 'ok' : 'blocked'); } catch (error) { note('popup', 'blocked'); }
try { document.getElementById('f').submit(); note('form', 'ok'); } catch (error) { note('form', 'blocked'); }
const ext = document.getElementById('ext');
ext.addEventListener('load', () => note('img', 'loaded'));
ext.addEventListener('error', () => note('img', 'blocked'));
setTimeout(() => { document.getElementById('out').textContent = JSON.stringify(results); document.body.setAttribute('data-results', JSON.stringify(results)); }, 1200);
</script>`;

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
// The drawer is open at the start of a phone page with no session shown; open it when it is not.
async function openDrawer(page) {
  await page.waitForTimeout(500);
  if (!(await page.locator('#h5-tasks .MuiDrawer-paper').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks .MuiDrawer-paper').waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
}
// The ids of the animations of ours the page has started so far ("h5-motion:page-in"), each with the id of its element.
const motionOf = page => page.evaluate(() => window.motionSeen.map(({ animation, target }) => `${animation.id}@${target}`).filter(id => id.startsWith('h5-motion:')));
// The hit box of an element, as a tap would reach it ("Phone touch targets" in docs/design/page-bundles-and-tests.md): from its centre, the browser is asked what each point
// along the horizontal and the vertical line would hit, to the first point that is not the element (or inside it). Cut off by the screen edge or a neighbour counts.
const hitBoxes = (page, selector) => page.locator(selector).evaluateAll(list => list.map(el => {
  const box = el.getBoundingClientRect();
  const cx = box.left + box.width / 2; const cy = box.top + box.height / 2;
  const owns = (x, y) => { if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false; const hit = document.elementFromPoint(x, y); return Boolean(hit) && el.contains(hit); };
  const walk = (dx, dy) => { let n = 0; for (let i = 0.5; i <= 80; i += 0.5) { if (!owns(cx + dx * i, cy + dy * i)) break; n = i; } return n; };
  return { w: walk(-1, 0) + walk(1, 0), h: walk(0, -1) + walk(0, 1) };
}));
const assertTargets = async (page, selector, what) => {
  await page.waitForTimeout(600); // a sheet or a page that is still moving is not under its tap targets yet
  const boxes = await hitBoxes(page, selector);
  assert.ok(boxes.length > 0, `${what}: found`);
  for (const box of boxes) assert.ok(box.w >= 43.5 && box.h >= 43.5, `${what}: a tap target of at least 44 x 44px, got ${JSON.stringify(box)}`);
};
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
async function screenName(page) { return page.locator('iframe.h5-proto-screen').getAttribute('title'); }

(async () => {
  const api = await startApi();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── 1440x900 ──
    {
      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      await page.locator('#h5-nav-protos').click();
      await page.locator('#h5-protos-empty').waitFor({ state: 'visible' });
      assert.match(await text(page, '#h5-protos-empty'), /No prototypes yet\. Ask an agent in a session to design one with tcli proto\./);
      assert.equal(await page.locator('#h5-nav-protos').getAttribute('aria-current'), 'page', 'the rail shows Prototypes as the page');
      await shot(page, 'list-empty-1440');
      assert.equal(await page.locator('#h5-protos').getAttribute('data-layer'), 'prototypes', 'Prototypes is a top layer over the session page');
      await page.locator('#h5-protos-close').click();
      // It goes up with its slide and is taken away after it.
      await page.locator('#h5-protos').waitFor({ state: 'detached' });

      // A prototype made through the API: the list shows it.
      const made = (await call(api, 'POST', '', { title: 'Corner Coffee', description: 'Order a coffee', device: 'phone', createdBy: ME })).body;
      assert.match(made.id, /^pr-[a-z0-9]{10}$/);
      const pushed = await call(api, 'PUT', `/${made.id}`, { screens: sampleScreens(), css: sampleCss(), start: 'home', message: 'first draft' });
      assert.equal(pushed.status, 200);
      await page.locator('#h5-nav-protos').click();
      const row = page.locator(`#h5-proto-row-${made.id}`);
      await row.waitFor({ state: 'visible' });
      const rowText = await row.innerText();
      assert.match(rowText, /Corner Coffee/);
      assert.match(rowText, /3 screens/);
      assert.match(rowText, /Edited just now/);
      assert.equal(await page.locator('.h5-proto-madein').first().innerText(), 'Made in Fix login / Claude: login fix', 'the session it was made in');
      await shot(page, 'list-1440');

      // The viewer: the phone frame at real size (844 high does not fit under the bar, so it is scaled), the start screen.
      await row.click();
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
      assert.equal(await screenName(page), 'Menu', 'the start screen');
      assert.equal(await text(page, '#h5-proto-title'), 'Corner Coffee');
      assert.equal(await page.evaluate(() => window.H5UI.get().protoViewer), true);
      const sandbox = await page.locator('iframe.h5-proto-screen').getAttribute('sandbox');
      assert.equal(sandbox, 'allow-scripts', 'the sandbox allows scripts and nothing else (no same-origin)');
      let box = page.locator('.h5-proto-frame');
      assert.equal(await box.getAttribute('data-device'), 'phone');
      assert.deepEqual([await box.getAttribute('data-width'), await box.getAttribute('data-height')], ['390', '844']);
      const scale = Number(await box.getAttribute('data-scale'));
      assert.ok(scale < 1 && scale > 0.5, `scaled to fit: ${scale}`);
      const iframeRect = await rect(page, 'iframe.h5-proto-screen');
      assert.ok(Math.abs(iframeRect.w - 390 * scale) <= 2 && Math.abs(iframeRect.h - 844 * scale) <= 2, `drawn at 390x844 times ${scale}: ${JSON.stringify(iframeRect)}`);
      await shot(page, 'viewer-phone-1440');

      // The screen reads its own content (it is the real HTML in the sandbox).
      assert.match(await frameOf(page).locator('body').innerText(), /Flat white/);

      // A data-go click goes to the screen; the back step returns.
      await frameOf(page).locator('[data-go="detail"]').first().click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Flat white');
      assert.equal(await page.locator('.h5-proto-chip[data-screen="detail"]').getAttribute('aria-current'), 'true');
      assert.equal(await page.locator('#h5-proto-flow-back').isDisabled(), false);
      await page.locator('#h5-proto-flow-back').click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Menu');
      assert.equal(await page.locator('#h5-proto-flow-back').isDisabled(), true, 'nothing left to go back to');
      await page.locator('.h5-proto-chip[data-screen="cart"]').click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Cart');

      // The page ignores a message that does not come from the shown screen.
      await page.evaluate(() => window.postMessage({ type: 'tagent-proto-go', screen: 'home' }, '*'));
      await page.waitForTimeout(150);
      assert.equal(await screenName(page), 'Cart', 'a message from the page itself (not from the screen) changes nothing');
      await page.locator('.h5-proto-chip[data-screen="home"]').click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Menu');

      // Device switch and rotate.
      await page.locator('#h5-proto-device-tablet').click();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.device === 'tablet');
      assert.deepEqual([await box.getAttribute('data-width'), await box.getAttribute('data-height')], ['820', '1180']);
      await shot(page, 'viewer-tablet-1440');
      await page.locator('#h5-proto-device-desktop').click();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.device === 'desktop');
      assert.deepEqual([await box.getAttribute('data-width'), await box.getAttribute('data-height')], ['1440', '900']);
      assert.equal(await page.locator('#h5-proto-rotate').isDisabled(), true, 'a desktop does not rotate');
      await shot(page, 'viewer-desktop-1440');
      await page.locator('#h5-proto-device-phone').click();
      await page.locator('#h5-proto-rotate').click();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.width === '844');
      assert.equal(await box.getAttribute('data-height'), '390', 'rotated: 844 x 390');
      await shot(page, 'viewer-phone-rotated-1440');
      await page.locator('#h5-proto-rotate').click();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.width === '390');

      // The overview is a phone's: on a computer the canvas takes its place (scripts/test-h5-prototype-canvas-browser.cjs).
      await page.locator('#h5-proto-more').click();
      assert.equal(await page.locator('#h5-proto-overview').count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('#h5-proto-more-menu').waitFor({ state: 'hidden' });

      // Comment mode: a click on the screen drops a pin and opens the text field.
      await page.locator('#h5-proto-comment').click();
      await page.locator('#h5-proto-panel').waitFor({ state: 'visible' });
      assert.match(await text(page, '#h5-proto-comments-empty'), /No open comments/);
      assert.equal(await page.locator('#h5-proto-revise').isDisabled(), true, 'nothing to send yet');
      await page.locator('iframe.h5-proto-screen').click({ position: { x: 100 * scale, y: 300 * scale } });
      await page.locator('#h5-proto-compose-text').waitFor({ state: 'visible' });
      await page.locator('.h5-proto-pin-pending').waitFor({ state: 'visible' });
      await page.locator('#h5-proto-compose-text').fill('Make the price bigger');
      await page.locator('#h5-proto-compose-save').click();
      await page.locator('.h5-proto-comment[data-comment="c1"]').waitFor({ state: 'visible' });
      assert.match(await text(page, '.h5-proto-comment[data-comment="c1"]'), /Make the price bigger/);
      assert.equal(await page.locator('.h5-proto-pin[data-comment="c1"]').innerText(), '1');
      const stored = (await call(api, 'GET', `/${made.id}`)).body;
      assert.equal(stored.comments.length, 1);
      assert.equal(stored.comments[0].screen, 'home');
      assert.ok(stored.comments[0].x > 0.15 && stored.comments[0].x < 0.4, `x as a fraction of the width: ${stored.comments[0].x}`);
      assert.ok(stored.comments[0].y > 0.2 && stored.comments[0].y < 0.5, `y as a fraction of the height: ${stored.comments[0].y}`);
      assert.equal(stored.comments[0].author, 'person');
      await shot(page, 'comments-1440');

      // A comment that is not a click on a data-go element does not leave the screen: the click is a comment, not a navigation.
      await frameOf(page).locator('[data-go="detail"]').first().click();
      await page.locator('#h5-proto-compose-text').waitFor({ state: 'visible' });
      assert.equal(await screenName(page), 'Menu', 'in comment mode a tap comments, it does not navigate');
      // A press beside the card keeps the typed text; with an empty field it closes.
      await page.locator('#h5-proto-compose-text').fill('half a thought');
      // Beside the card in the viewer: right of the rail, which the box does not cover.
      const besides = await page.locator('#h5-proto-stage').boundingBox().catch(() => null) || { x: 60, y: 120 };
      await page.mouse.click(besides.x + 8, besides.y + 8);
      await page.waitForTimeout(500);
      assert.equal(await page.locator('#h5-proto-compose-text').inputValue(), 'half a thought');
      await page.locator('#h5-proto-compose-text').fill('');
      await page.mouse.click(besides.x + 8, besides.y + 8);
      await page.locator('#h5-proto-compose-text').waitFor({ state: 'detached' });

      // Reply and resolve on the panel; an agent's reply (through the API) shows with its author.
      await call(api, 'POST', `/${made.id}/comments/c1/replies`, { text: 'Done, bigger now' }); // as the person here; the agent's author is tested in the service tests
      await page.waitForFunction(() => document.querySelector('.h5-proto-reply'), null, { timeout: 15000 });
      await page.locator('.h5-proto-comment[data-comment="c1"] .h5-proto-reply-open').click();
      await page.locator('#h5-proto-reply-c1').fill('Thanks');
      await page.locator('#h5-proto-reply-send-c1').click();
      await page.waitForFunction(() => document.querySelectorAll('.h5-proto-reply').length === 2);

      // Revise: one message to the session that made it, a capsule says so.
      assert.equal(await page.locator('#h5-proto-revise').isDisabled(), false);
      await page.locator('#h5-proto-revise').click();
      await page.waitForFunction(() => [...document.querySelectorAll('*')].some(el => el.children.length === 0 && /^Sent to Fix login/.test(el.textContent || '')), null, { timeout: 10000 });
      assert.equal(api.sent.length, 1);
      assert.equal(api.sent[0].target, 'engine-a/1:c1', 'into the creating session');
      assert.equal(api.sent[0].plain, true);
      assert.match(api.sent[0].text, new RegExp(`The person left 1 open comment on the prototype "Corner Coffee" \\(${made.id}\\)\\. Read them with: tcli proto comments ${made.id} --open\\.`));
      await shot(page, 'revised-1440');
      await page.locator('.h5-proto-comment[data-comment="c1"] .h5-proto-resolve').click();
      await page.waitForFunction(() => document.querySelector('.h5-proto-comment[data-comment="c1"]') === null, null, { timeout: 5000 });
      await page.locator('#h5-proto-tab-resolved').click();
      await page.locator('.h5-proto-comment[data-comment="c1"][data-status="resolved"]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#h5-proto-revise').isDisabled(), true, 'no open comment left to send');
      await page.locator('#h5-proto-comment').click(); // leave comment mode

      // Live refresh: a push from outside shows within the poll (10 s), on the screen that is shown.
      await page.locator('.h5-proto-chip[data-screen="cart"]').click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Cart');
      const changed = sampleScreens().map(screen => (screen.id === 'cart' ? { ...screen, html: screen.html.replace('</body>', '<p id="fresh">Fresh from the agent</p></body>') } : screen));
      await call(api, 'PUT', `/${made.id}`, { screens: changed, css: sampleCss(), start: 'home', message: 'answers the comment' });
      await frameOf(page).locator('#fresh').waitFor({ state: 'attached', timeout: 20000 });
      assert.equal(await screenName(page), 'Cart', 'the screen that was shown is still shown');
      assert.match(await text(page, '#h5-proto-subtitle'), /Version 2/);
      // A new version of the same length adds no entry to the tab's history: a `srcdoc` replaced in place would, and back.mjs's history.go would then travel
      // through the screen's entries instead of the page's own ("Sandbox" in docs/design/prototypes.md).
      const entries = await page.evaluate(() => history.length);
      for (const words of ['Fresh FROM the agent', 'Fresh from THE agent', 'Fresh from the AGENT']) {
        const sameLength = changed.map(screen => ({ ...screen, html: screen.html.replace('Fresh from the agent', words) }));
        await call(api, 'PUT', `/${made.id}`, { screens: sameLength, css: sampleCss(), start: 'home', message: 'same length' });
        await frameOf(page).locator('#fresh', { hasText: new RegExp(words) }).waitFor({ state: 'attached', timeout: 20000 });
        assert.equal(await page.evaluate(() => history.length), entries, `no history entry for a new version of a screen (${words})`);
      }

      // More: Copy link, then Delete with a confirmation.
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
      await page.locator('#h5-proto-more').click();
      await page.locator('#h5-proto-copy').click();
      await page.waitForFunction(() => [...document.querySelectorAll('*')].some(el => el.children.length === 0 && /^Link copied$/.test(el.textContent || '')), null, { timeout: 5000 });
      await page.locator('#h5-proto-more').click();
      await page.locator('#h5-proto-delete').click();
      await page.locator('#h5-confirm-accept').click();
      await page.locator(`#h5-proto-row-${made.id}`).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      assert.equal((await call(api, 'GET', `/${made.id}`)).status, 404, 'deleted on the server');
      await page.locator('#h5-protos-empty').waitFor({ state: 'visible', timeout: 20000 });

      // List motion: a prototype that appears while the list is shown comes with a short fade (the first drawing and a list that was empty do not move).
      {
        const first = (await call(api, 'POST', '', { title: 'Alpha', device: 'phone' })).body;
        await page.locator('#h5-protos-close').click().catch(() => {});
        await page.locator('#h5-nav-protos').click();
        await page.locator(`#h5-proto-row-${first.id}`).waitFor({ state: 'visible', timeout: 20000 });
        const second = (await call(api, 'POST', '', { title: 'Beta', device: 'tablet' })).body;
        await page.locator(`#h5-proto-row-${second.id}`).waitFor({ state: 'visible', timeout: 20000 });
        assert.ok((await motionOf(page)).includes('h5-motion:row-enter@'), 'a prototype that appears comes with a fade');
        // A viewer on a computer slides in inside the layer.
        await page.locator(`#h5-proto-row-${second.id}`).click();
        await page.locator('#h5-proto-viewer').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#h5-proto-viewer').getAttribute('data-sub'), '', 'the viewer is a sub-page of the layer');
        await call(api, 'DELETE', `/${first.id}`);
        await call(api, 'DELETE', `/${second.id}`);
        await page.goto(`${ORIGIN}/h5`);
      }

      // A prototype no open session made asks which session revises it: Cancel first, Send last, both text buttons (nothing is created or saved).
      {
        const orphan = (await call(api, 'POST', '', { title: 'Orphan', device: 'phone' })).body;
        await call(api, 'PUT', `/${orphan.id}`, { screens: sampleScreens(), css: sampleCss(), start: 'home', message: 'first draft' });
        await call(api, 'POST', `/${orphan.id}/comments`, { screen: 'home', x: 0.4, y: 0.2, text: 'Larger title please' });
        await page.goto(`${ORIGIN}/h5?proto=${orphan.id}`);
        await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible', timeout: 20000 });
        await page.locator('#h5-proto-comment').click();
        await page.locator('#h5-proto-revise').click();
        await page.locator('#h5-proto-picker').waitFor({ state: 'visible' });
        assert.deepEqual(await page.locator('#h5-proto-picker .MuiDialogActions-root button').evaluateAll(list => list.map(b => [b.textContent, b.classList.contains('MuiButton-contained')])),
          [['Cancel', false], ['Send', false]], 'the picker\'s buttons');
        await page.locator('#h5-proto-picker-cancel').click();
        await page.locator('#h5-proto-picker').waitFor({ state: 'detached' });
        await call(api, 'DELETE', `/${orphan.id}`);
      }

      // ── The hostile screen ──
      const hostile = (await call(api, 'POST', '', { title: 'Hostile', device: 'phone' })).body;
      await call(api, 'PUT', `/${hostile.id}`, { screens: [{ id: 'bad', html: HOSTILE }, { id: 'safe', html: '<!doctype html><title>Safe</title><p>safe</p>' }], css: 'body{color:red}', start: 'bad' });
      await page.goto(`${ORIGIN}/h5?proto=${hostile.id}`);
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible', timeout: 20000 });
      const before = await page.evaluate(() => ({ title: document.title, url: location.href.replace(/\?.*$/, ''), forms: document.forms.length, nodes: document.body.querySelectorAll('*').length }));
      await frameOf(page).locator('body[data-results]').waitFor({ state: 'attached', timeout: 10000 });
      const results = JSON.parse(await frameOf(page).locator('body').getAttribute('data-results'));
      assert.equal(results.fetch, 'blocked', 'no fetch');
      assert.notEqual(results.xhr, 'ok', 'no XHR');
      assert.equal(results.parent, 'blocked', 'window.parent.document is not reachable (a different origin)');
      assert.equal(results.top, 'blocked', 'top.location cannot be changed');
      assert.notEqual(results.popup, 'ok', 'no popup');
      assert.equal(results.img, 'blocked', 'no external image');
      assert.notEqual(results.cookie, 'read', 'no cookie of the page');
      await frameOf(page).locator('#send').click({ force: true }).catch(() => {});
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => location.href.replace(/\?.*$/, '')), before.url, 'the page did not navigate (form, top, popup)');
      assert.equal(await page.evaluate(() => document.forms.length), before.forms, 'no form leaked into the page');
      assert.equal(await page.evaluate(() => document.querySelectorAll('[data-results], #out, #ext, #send, #go').length), 0, 'nothing of the screen is in the page DOM');
      assert.ok(await page.evaluate(() => document.title) === before.title);
      assert.equal(await page.evaluate(() => document.querySelectorAll('iframe:not([sandbox])').length), 0, 'every frame of the page is sandboxed');
      // Its own go works, and a screen that names itself or a missing screen does nothing.
      await frameOf(page).locator('#go').click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'safe');
      await shot(page, 'hostile-1440');
      await call(api, 'DELETE', `/${hostile.id}`);
      await context.close();
    }
    assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);

    // ── 390x844, touch ──
    {
      const made = (await call(api, 'POST', '', { title: 'Corner Coffee', device: 'phone', createdBy: ME })).body;
      await call(api, 'PUT', `/${made.id}`, { screens: sampleScreens(), css: sampleCss(), start: 'home', message: 'first draft' });
      await call(api, 'POST', `/${made.id}/comments`, { screen: 'home', x: 0.4, y: 0.2, text: 'Larger title please' });
      const { context, page, requests } = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: true });
      await openDrawer(page);
      await page.waitForFunction(() => document.querySelector('#h5-drawer-rail #h5-nav-protos'));
      const rail = () => [...document.querySelectorAll('#h5-drawer-rail .h5-nav-item[data-view]')].map(el => el.id);
      assert.deepEqual((await page.evaluate(rail)).slice(0, 3), ['h5-nav-sessions', 'h5-nav-attention', 'h5-nav-protos'], 'Prototypes, pinned, is the first app of the rail');
      assert.equal(await page.locator('#h5-tasks-protos, #h5-tasks-nav').count(), 0, 'no Prototypes row in the drawer any more');
      await shot(page, 'drawer-390');
      await page.evaluate(() => window.H5UI.actions.closeTasks());
      await page.locator('#h5-tasks .MuiDrawer-paper').waitFor({ state: 'hidden' });
      await phoneGo(page, 'protos');
      await page.locator(`#h5-proto-row-${made.id}`).waitFor({ state: 'visible' });
      assert.equal(await page.locator('#h5-protos').getAttribute('data-layer'), 'prototypes', 'Prototypes is a top layer on a phone');
      assert.equal(await page.evaluate(() => window.H5UI.get().tasksOpen), false, 'the drawer closed');
      assert.match(await text(page, `#h5-proto-row-${made.id}`), /1 open comment|Corner Coffee/);
      assert.equal(await page.locator('.h5-proto-count').count(), 1, 'the open-comment badge');
      assert.ok((await rect(page, `#h5-proto-row-${made.id}`)).h >= 56);
      await shot(page, 'list-390');
      await assertTargets(page, '.h5-proto-madein', 'the Made in chip of the list');
      await assertTargets(page, '.h5-proto-row > [role="button"], .h5-proto-row > a', 'the rows of the list');
      await page.locator(`#h5-proto-row-${made.id}`).tap();
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').getBoundingClientRect().left < 100); // after the slide in
      const frameRect = await rect(page, 'iframe.h5-proto-screen');
      assert.ok(frameRect.w <= 390 && frameRect.w >= 250, `the phone frame fits the layer on a phone (88% of the height): ${JSON.stringify(frameRect)}`);
      await shot(page, 'viewer-390');
      await assertTargets(page, '#h5-proto-back', 'Back of the viewer');
      // The device menu replaces the toggle group.
      assert.equal(await page.locator('#h5-proto-devices').count(), 0, 'no toggle group on a phone');
      await page.locator('#h5-proto-device').tap();
      await page.locator('#h5-proto-device-menu').waitFor({ state: 'visible' });
      await page.locator('#h5-proto-device-menu #h5-proto-device-tablet').tap();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.device === 'tablet');
      await shot(page, 'viewer-tablet-390');
      await page.locator('#h5-proto-device').tap();
      await page.locator('#h5-proto-device-menu #h5-proto-device-desktop').tap();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.device === 'desktop');
      await shot(page, 'viewer-desktop-390');
      await page.locator('#h5-proto-device').tap();
      await page.locator('#h5-proto-device-menu #h5-proto-device-phone').tap();
      await page.waitForFunction(() => document.querySelector('.h5-proto-frame').dataset.device === 'phone');
      // The overview on a phone: the same grid, a tap on a card shows that screen.
      await page.locator('#h5-proto-more').tap();
      await page.locator('#h5-proto-overview').tap();
      await page.locator('#h5-proto-overview-grid').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.h5-proto-card').count(), 3);
      await shot(page, 'overview-390');
      await page.locator('.h5-proto-card[data-screen="home"]').tap();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen') && document.querySelector('iframe.h5-proto-screen').title === 'Menu');
      // Comment mode: the comments button opens a bottom sheet; a tap on the screen comments in a sheet.
      await page.locator('#h5-proto-comment').tap();
      await page.locator('#h5-proto-comments-open').tap();
      await page.locator('#h5-proto-sheet .h5-proto-comment').waitFor({ state: 'visible' });
      await shot(page, 'comments-390');
      // A drag down on the sheet's header closes it (the shared BottomSheet: "Bottom sheets" in docs/design/page-dialogs.md); a short drag springs back.
      const cdp = await context.newCDPSession(page);
      const sheetTop = async () => (await page.locator('#h5-proto-sheet .MuiDrawer-paper').boundingBox()).y;
      const drag = async (from, to, name = '') => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: from }] });
        for (let i = 1; i <= 12; i += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: from + ((to - from) * i) / 12 }] }); await page.waitForTimeout(16); }
        if (name) await shot(page, name); // the sheet in the middle of the drag
        await page.waitForTimeout(120);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      await page.waitForTimeout(500); // the sheet has risen
      const restTop = await sheetTop();
      await drag(restTop + 30, restTop + 60);
      await page.waitForFunction(([y]) => Math.abs(document.querySelector('#h5-proto-sheet .MuiDrawer-paper').getBoundingClientRect().top - y) < 1, [restTop]);
      await drag(restTop + 30, restTop + 330, 'comments-dragged-390');
      await page.locator('#h5-proto-sheet').waitFor({ state: 'detached' });
      await page.locator('#h5-proto-comments-open').tap();
      await page.locator('#h5-proto-sheet .h5-proto-comment').waitFor({ state: 'visible' });
      await assertTargets(page, '#h5-proto-sheet .h5-proto-comment > button, #h5-proto-sheet .h5-proto-reply-open, #h5-proto-sheet .h5-proto-resolve', 'the comment rows and their buttons');
      await page.locator('#h5-proto-sheet-close').tap();
      await page.locator('iframe.h5-proto-screen').tap({ position: { x: 120, y: 200 } });
      await page.locator('#h5-proto-compose-sheet').waitFor({ state: 'visible' });
      await shot(page, 'compose-390');
      await page.locator('#h5-proto-compose-text').fill('Another one');
      await page.waitForTimeout(500); // the sheet has risen
      await page.touchscreen.tap(195, 40); // the dimmed page above the sheet
      await page.waitForTimeout(500);
      assert.equal(await page.locator('#h5-proto-compose-text').inputValue(), 'Another one', 'a tap beside the sheet keeps the text');
      // The system's Back asks before it discards the text.
      await page.evaluate(() => history.back());
      await page.locator('#h5-confirm-accept').waitFor({ state: 'visible' });
      assert.match(await text(page, '#h5-confirm'), /Discard your comment\?[\s\S]*What you typed is not sent yet\./);
      await page.locator('#h5-confirm-cancel').tap();
      await page.locator('#h5-confirm-accept').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#h5-proto-compose-text').inputValue(), 'Another one');
      await page.locator('#h5-proto-compose-save').tap();
      await page.waitForFunction(() => document.querySelectorAll('.h5-proto-pin[data-comment]').length === 2);
      await shot(page, 'pins-390');
      // Back: the viewer closes first, then the page.
      await page.evaluate(() => window.H5UI.actions.closePrototypeViewer());
      await page.locator('#h5-proto-viewer').waitFor({ state: 'detached' });
      await page.locator('#h5-protos-close').tap();
      await page.locator('#h5-protos').waitFor({ state: 'detached' });
      assert.ok(!requests.some(url => /evil\.test/.test(url)));
      await context.close();

      // Reduce motion: the screen switch of the viewer slides no more (no animation on the screen), the comments sheet still opens and closes.
      {
        const calm = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: true, reduced: true });
        await calm.page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
        await calm.page.locator('iframe.h5-proto-screen').waitFor({ state: 'attached' });
        await calm.page.locator('#h5-proto-overview, #h5-proto-more').first().waitFor({ state: 'visible' });
        await calm.page.locator('#h5-proto-more').tap();
        await calm.page.locator('#h5-proto-overview').tap();
        await calm.page.locator('.h5-proto-card[data-screen="home"]').tap();
        await calm.page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen') && document.querySelector('iframe.h5-proto-screen').title === 'Menu');
        assert.equal(await calm.page.evaluate(() => getComputedStyle(document.querySelector('iframe.h5-proto-screen')).animationName), 'none', 'reduce motion: the screen does not slide in');
        const moving = await calm.page.evaluate(() => window.motionSeen.filter(({ animation }) => animation.id.startsWith('h5-motion:') && animation.effect.getKeyframes().some(frame => frame.transform && frame.transform !== 'none')).map(({ animation }) => animation.id));
        assert.deepEqual(moving, [], 'reduce motion: nothing of ours moves or scales');
        await calm.page.evaluate(() => window.H5UI.actions.closePrototypeViewer());
        await calm.page.evaluate(() => window.H5UI.actions.closePrototypes());
        assert.equal(await calm.page.evaluate(() => Boolean(document.getElementById('h5-protos'))), false, 'reduce motion: the page is gone with the state, no fade is kept');
        await calm.context.close();
      }

      // Two pins: they are first on the rail, in their order.
      const first = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: true, pins: { learn: 1, protos: 2 } });
      await openDrawer(first.page);
      await first.page.waitForFunction(() => document.querySelector('#h5-drawer-rail #h5-nav-learn'));
      assert.deepEqual((await first.page.evaluate(rail)).slice(2, 4), ['h5-nav-learn', 'h5-nav-protos']);
      await first.context.close();
      // Learn off: its pin leaves the rail at once, and the next pin, Prototypes, is first.
      const off = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true, learn: false, pins: { learn: 1, protos: 2 } });
      await openDrawer(off.page);
      await off.page.waitForFunction(() => !document.getElementById('h5-nav-learn') && document.querySelector('#h5-drawer-rail #h5-nav-protos'));
      assert.equal((await off.page.evaluate(rail))[2], 'h5-nav-protos');
      assert.equal(await off.page.locator('#h5-tasks-protos').count(), 0, 'no drawer row');
      await phoneGo(off.page, 'protos');
      await off.page.locator('#h5-protos').waitFor({ state: 'visible' });
      await phoneDrawer(off.page);
      assert.equal(await off.page.locator('#h5-drawer-rail #h5-nav-protos').getAttribute('aria-current'), 'page');
      await off.context.close();
    }
    // ── Editing in the page (docs/design/prototype-editing.md) ──
    {
      const screens = [
        { id: 'home', name: 'Home', html: '<!doctype html><title>Home</title><body><h1>Title here</h1>\n<!-- keep -->\n<button class="btn" data-go="other">Order now</button>\n<p id="note">Second</p><script>document.title = "changed by the screen";</script></body>' },
        { id: 'other', name: 'Other', html: '<p>Other screen</p>' },
      ];
      const made = (await call(api, 'POST', '', { title: 'Editable', device: 'phone' })).body;
      await call(api, 'PUT', `/${made.id}`, { screens, css: '.btn{background:#eee;padding:12px 20px;font-size:18px;border:0}', message: 'first' });
      const latest = async () => (await call(api, 'GET', `/${made.id}`)).body;
      const home = async () => (await latest()).screens[0].html;

      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      const label = value => page.waitForFunction(wanted => document.querySelector('#h5-proto-el-label').textContent === wanted, value);
      const state = value => page.waitForFunction(wanted => document.querySelector('#h5-proto-edit-state').textContent === wanted, value);
      await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
      await page.locator('#h5-proto-edit').click();
      await page.locator('#h5-proto-edit-panel').waitFor({ state: 'visible' });
      assert.match(await text(page, '#h5-proto-el-none'), /Tap an element/);
      assert.equal(await page.locator('#h5-proto-save').isDisabled(), true);
      const inner = frameOf(page);
      const tags = () => inner.locator('body > h1, body > button, body > p').evaluateAll(list => list.map(el => el.tagName).join(' '));
      // A click selects, shows the tag and class, and does not follow data-go.
      await inner.locator('button.btn').click();
      await label('button.btn');
      assert.equal(await screenName(page), 'Home', 'data-go is not followed while editing');
      await page.locator('.h5-proto-select-box').waitFor({ state: 'visible' }); // on the canvas the page draws the selection
      await page.locator('#h5-proto-style-color').fill('rgb(255, 0, 0)');
      await page.locator('#h5-proto-style-font-size').fill('24');
      await state('Unsaved changes');
      await inner.locator('button.btn[style*="font-size: 24px"]').waitFor();
      await page.locator('#h5-proto-text').fill('Pay now');
      await inner.locator('button.btn', { hasText: 'Pay now' }).waitFor();
      // Undo and redo.
      await page.locator('#h5-proto-undo').click();
      await inner.locator('button.btn', { hasText: 'Order now' }).waitFor();
      await page.locator('#h5-proto-redo').click();
      await inner.locator('button.btn', { hasText: 'Pay now' }).waitFor();
      // Typing on the screen: a second tap on the selected element.
      await inner.locator('button.btn').click();
      await inner.locator('button.btn[contenteditable]').waitFor();
      await page.keyboard.type('Buy it');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#h5-proto-text').value === 'Buy it');
      // Move, duplicate, delete, the parent.
      await inner.locator('p#note').click();
      await label('p#note');
      await page.locator('#h5-proto-el-up').click();
      await inner.locator('p#note + button').waitFor();
      assert.equal(await tags(), 'H1 P BUTTON');
      await page.locator('#h5-proto-el-duplicate').click();
      await inner.locator('p#note + p#note').waitFor();
      await page.locator('#h5-proto-el-delete').click();
      await inner.locator('p#note + p#note').waitFor({ state: 'detached' });
      await inner.locator('h1').click();
      await label('h1');
      await page.locator('#h5-proto-el-parent').click();
      await label('body');
      await shot(page, 'edit-1440');
      // Leaving with unsaved edits asks first; so does closing the page.
      await page.locator('#h5-proto-edit-leave').click();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.waitForTimeout(500);
      await page.evaluate(() => window.H5UI.actions.closePrototypes());
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.waitForTimeout(500);
      assert.equal(await page.locator('#h5-proto-edit-bar').count(), 1, 'still editing');
      // Save: a new version from the source, without marks or the bridge; what was not edited is as it was.
      await page.locator('#h5-proto-save').click();
      await state('Editing');
      const saved = await home();
      assert.ok(saved.includes('>Buy it</button>') && saved.includes('style="color: rgb(255, 0, 0); font-size: 24px"'), saved);
      assert.ok(saved.includes('<!-- keep -->') && saved.includes('<script>document.title'), saved);
      assert.ok(!/tagent|contenteditable/.test(saved), saved);
      assert.ok(saved.indexOf('<p id="note">') < saved.indexOf('<button'), saved);
      let record = await latest();
      assert.equal(record.version, 2);
      assert.equal(record.versions[1].message, 'Edited in the page');
      // A push by an agent on another screen: the edit is saved on top of it.
      await call(api, 'PUT', `/${made.id}`, { screens: [record.screens[0], { id: 'other', name: 'Other', html: '<p>Agent was here</p>' }], css: record.css, baseVersion: 2 });
      await inner.locator('h1').click();
      await label('h1');
      await page.locator('#h5-proto-text').fill('Mine');
      await page.locator('#h5-proto-save').click();
      await page.locator('#h5-proto-conflict-apply').click();
      await state('Editing');
      record = await latest();
      assert.equal(record.version, 4);
      assert.ok(record.screens[0].html.includes('<h1>Mine</h1>') && record.screens[1].html.includes('Agent was here'));
      // A push that changed the edited screen: nothing is written; discarding shows the new version.
      await call(api, 'PUT', `/${made.id}`, { screens: [{ id: 'home', name: 'Home', html: '<h1>Agent title</h1>' }, record.screens[1]], css: record.css });
      await page.waitForTimeout(800); // the frame is drawn again after the merge
      await inner.locator('h1').click();
      await label('h1');
      await page.locator('#h5-proto-text').fill('Lost');
      await page.locator('#h5-proto-save').click();
      await page.locator('#h5-proto-conflict-discard').click();
      await page.locator('#h5-proto-edit-bar').waitFor({ state: 'detached' });
      await frameOf(page).locator('h1', { hasText: 'Agent title' }).waitFor();
      assert.equal((await latest()).version, 5);
      await context.close();

      // ── The code editor ("Built: the code editor (P2)") ──
      {
        await call(api, 'PUT', `/${made.id}`, { screens, css: '.btn{padding:12px}', message: 'for the code' });
        const before = (await latest()).version;
        const wide = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
        await wide.page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
        await wide.page.locator('#h5-proto-edit').click();
        const view = frameOf(wide.page);
        const field = wide.page.locator('#h5-proto-code-text');
        const value = () => field.inputValue();
        await view.locator('button.btn').click();
        await wide.page.waitForFunction(() => document.querySelector('#h5-proto-el-label').textContent === 'button.btn');
        // The selection is shown in the source.
        await wide.page.locator('#h5-proto-mode-code').click();
        await wide.page.waitForFunction(() => { const mark = document.querySelector('.h5-proto-code-mark'); return mark && mark.textContent.startsWith('<button class="btn"'); });
        assert.equal(await wide.page.locator('#h5-proto-edit-panel').count(), 0);
        // The cursor in the source selects the element of the preview.
        await field.evaluate(node => { node.focus(); const at = node.value.indexOf('Second'); node.setSelectionRange(at, at); });
        await view.locator('[data-tagent-outline]', { hasText: /^p$/ }).waitFor({ state: 'attached' });
        await wide.page.waitForFunction(() => document.querySelector('.h5-proto-code-mark').textContent.startsWith('<p id="note">'));
        // Typing changes the preview after a pause, without running the scripts again.
        await view.locator('body').evaluate(body => { body.ownerDocument.title = 'marker'; });
        await field.fill((await value()).replace('Title here', 'Coded title') + '<img src="x" onerror="document.title=1">');
        await view.locator('h1', { hasText: 'Coded title' }).waitFor();
        assert.equal(await view.locator('body').evaluate(body => body.ownerDocument.title === 'changed by the screen'), false);
        assert.equal(await wide.page.locator('#h5-proto-code img').count(), 0, 'the source is text in the page');
        // Unfinished markup: the page and the preview go on.
        const good = await value();
        await field.fill(`${good}<!-- not finished <div`);
        await wide.page.locator('#h5-proto-code-reload').click();
        await view.locator('h1', { hasText: 'Coded title' }).waitFor();
        await field.fill(good);
        // The shared css.
        await wide.page.locator('#h5-proto-code-css').click();
        assert.equal(await value(), '.btn{padding:12px}');
        await field.fill('.btn{padding:12px;background:rgb(0, 128, 0)}');
        await until(() => view.locator('button.btn').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 128, 0)', 'the css reaches the preview');
        assert.match(await text(wide.page, '#h5-proto-code-size'), /B of 200 KB$/);
        // One history: the css step goes back from the editor's keys.
        await field.press('ControlOrMeta+z');
        await wide.page.waitForFunction(() => document.querySelector('#h5-proto-code-text').value === '.btn{padding:12px}');
        await wide.page.locator('#h5-proto-redo').click();
        await wide.page.waitForFunction(() => document.querySelector('#h5-proto-code-text').value.includes('green') || document.querySelector('#h5-proto-code-text').value.includes('128'));
        // Back to Visual keeps the draft; a tap there, then Code, shows that element.
        assert.equal(await wide.page.locator('#h5-proto-mode-visual').count(), 0, 'a computer has Design and Code');
        await wide.page.locator('#h5-proto-mode-design').click();
        await view.locator('h1').click();
        await wide.page.waitForFunction(() => document.querySelector('#h5-proto-el-label').textContent === 'h1');
        await wide.page.locator('#h5-proto-mode-code').click();
        await wide.page.waitForFunction(() => document.querySelector('.h5-proto-code-mark').textContent === '<h1>Coded title</h1>');
        // A tap in the preview reveals its source.
        await view.locator('p#note').click();
        await wide.page.waitForFunction(() => document.querySelector('.h5-proto-code-mark').textContent.startsWith('<p id="note">'));
        // The split.
        const width = () => wide.page.locator('#h5-proto-code').evaluate(el => el.getBoundingClientRect().width);
        const narrow = await width();
        await wide.page.locator('#h5-proto-code-split').press('ArrowRight');
        assert.ok(await width() > narrow);
        await shot(wide.page, 'code-1440');
        // Too large: shown, and not saved.
        await wide.page.locator('#h5-proto-code-css').click();
        const css = await value();
        await field.fill('x'.repeat(200 * 1024 + 1));
        assert.equal(await wide.page.locator('#h5-proto-save').isDisabled(), true);
        assert.match(await text(wide.page, '#h5-proto-edit-state'), /Too large to save/);
        await field.fill(css);
        await field.press('ControlOrMeta+s');
        await wide.page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
        const record = await latest();
        assert.equal(record.version, before + 1);
        assert.equal(record.versions[record.versions.length - 1].message, 'Edited the code in the page');
        assert.ok(record.screens[0].html.includes('<h1>Coded title</h1>') && !/tagent/.test(record.screens[0].html), record.screens[0].html);
        assert.equal(record.css, '.btn{padding:12px;background:rgb(0, 128, 0)}');
        await wide.context.close();
      }

      // A phone: tap to select, the style sheet, Save.
      await call(api, 'PUT', `/${made.id}`, { screens, css: record.css });
      const small = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true });
      await small.page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
      await small.page.locator('#h5-proto-edit').tap();
      await small.page.locator('#h5-proto-edit-actions').waitFor({ state: 'visible' });
      await frameOf(small.page).locator('button.btn').tap();
      await small.page.waitForFunction(() => !document.querySelector('#h5-proto-style-open').disabled);
      await assertTargets(small.page, '#h5-proto-edit-actions button:not([disabled]), #h5-proto-edit-leave', 'the edit buttons');
      await shot(small.page, 'edit-selected-390');
      await small.page.locator('#h5-proto-style-open').tap();
      await small.page.locator('#h5-proto-edit-sheet #h5-proto-style-background-color').fill('#00ff00');
      await small.page.waitForTimeout(600);
      await shot(small.page, 'edit-sheet-390');
      await small.page.locator('#h5-proto-edit-sheet-close').tap();
      await small.page.locator('#h5-proto-edit-sheet').waitFor({ state: 'detached' });
      await small.page.locator('#h5-proto-save').tap();
      await small.page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
      assert.ok((await home()).includes('style="background-color: #00ff00"'));
      // The code editor on a phone: the editor in place of the screen, a button to the preview and back.
      await frameOf(small.page).locator('h1').tap();
      await small.page.waitForFunction(() => !document.querySelector('#h5-proto-style-open').disabled);
      await small.page.locator('#h5-proto-mode-code').tap();
      await small.page.locator('.h5-proto-code-mark').waitFor({ state: 'attached' });
      assert.equal(await small.page.locator('#h5-proto-stage').isVisible(), false);
      assert.equal(await small.page.evaluate(() => document.activeElement && document.activeElement.id === 'h5-proto-code-text'), false, 'no keyboard comes up on its own');
      await small.page.locator('.h5-notice-message').waitFor({ state: 'detached', timeout: 15000 }); // the "Saved" capsule lies over the middle tab for a moment
      await assertTargets(small.page, '#h5-proto-code button, #h5-proto-edit-mode button', 'the code buttons');
      await small.page.locator('#h5-proto-code-text').fill('<h1>From the phone</h1>');
      await shot(small.page, 'code-390');
      await small.page.locator('#h5-proto-code-preview').tap();
      await frameOf(small.page).locator('h1', { hasText: 'From the phone' }).waitFor();
      await shot(small.page, 'code-preview-390');
      await small.page.locator('#h5-proto-code-back').tap();
      await small.page.locator('#h5-proto-undo').tap();
      await small.page.waitForFunction(() => document.querySelector('#h5-proto-code-text').value.includes('Order now'));
      await small.page.locator('#h5-proto-edit-leave').tap();
      await small.page.getByRole('button', { name: 'Discard', exact: true }).click({ timeout: 2000 }).catch(() => {});
      await small.page.locator('#h5-proto-edit').waitFor({ state: 'visible' });
      await small.context.close();
    }
    // ── The design canvas (docs/design/prototype-editing.md) ──
    {
      const screens = [{ id: 'home', name: 'Home', html: '<!doctype html><title>Home</title>\n<body>\n  <h1>Title here</h1>\n  <p id="note">Second</p>\n</body>\n' }];
      const made = (await call(api, 'POST', '', { title: 'Canvas', device: 'phone' })).body;
      await call(api, 'PUT', `/${made.id}`, { screens, css: 'h1{margin:16px}', message: 'first' });
      const latest = async () => (await call(api, 'GET', `/${made.id}`)).body;

      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
      await page.locator('#h5-proto-edit').click();
      await page.locator('#h5-proto-tab-components').click();
      await page.locator('#h5-proto-components').waitFor({ state: 'visible' });
      const inner = frameOf(page);
      await inner.locator('style[data-tagent-design]').waitFor({ state: 'attached' }); // the screen is in the design mode
      const order = () => inner.locator('body > *:not(script):not(title)').evaluateAll(list => list.filter(el => !el.hasAttribute('data-tagent-outline')).map(el => el.tagName).join(' '));
      const centre = async locator => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }; };
      const drag = async (from, to, before) => {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 8 });
        if (before) await before();
        await page.mouse.up();
      };
      // Drag a button from the library onto the lower half of the paragraph: the line shows after it, and the drop puts it there.
      const note = await centre(inner.locator('p#note'));
      await drag(await centre(page.locator('.h5-proto-component[data-kind="button"]')), { x: note.x, y: note.box.y + note.box.height - 2 }, async () => {
        await inner.locator('[data-tagent-drop="after"]').waitFor({ state: 'visible' });
        await page.locator('.h5-proto-ghost').waitFor({ state: 'visible' });
        await shot(page, 'design-drag-1440');
      });
      await inner.locator('button.md-button').waitFor();
      assert.equal(await order(), 'H1 P BUTTON');
      assert.equal(await inner.locator('button.md-button').evaluate(el => getComputedStyle(el).textTransform), 'uppercase', 'the css kit is in the preview');
      await page.waitForFunction(() => document.querySelector('#h5-proto-el-label').textContent === 'button.md-button.md-contained');
      // A click on a tile, then at once on the screen (the click may overtake the message that says something waits): before the heading.
      await page.locator('.h5-proto-component[data-kind="appbar"]').click();
      const heading = await inner.locator('h1').boundingBox();
      await page.mouse.click(heading.x + 30, heading.y + 3);
      await inner.locator('header.md-appbar').waitFor();
      await page.locator('.h5-proto-select-label', { hasText: 'header.md-appbar' }).waitFor();
      assert.equal(await order(), 'HEADER H1 P BUTTON');
      // Drag an element of the screen to another place.
      const button = await centre(inner.locator('button.md-button'));
      const title = await inner.locator('h1').boundingBox();
      await drag(button, { x: button.x, y: title.y + 2 });
      await until(order, 'HEADER BUTTON H1 P', 'the dragged element moves');
      await page.locator('#h5-proto-undo').click();
      await until(order, 'HEADER H1 P BUTTON', 'undo');
      // Free position: the element stays where it is dropped.
      await page.locator('#h5-proto-free').check();
      const area = await page.locator('iframe.h5-proto-screen').boundingBox();
      await drag(await centre(page.locator('.h5-proto-component[data-kind="chip"]')), { x: area.x + area.width / 2, y: area.y + area.height * 0.7 });
      await inner.locator('span.md-chip').waitFor();
      assert.equal(await inner.locator('span.md-chip').evaluate(el => getComputedStyle(el).position), 'absolute');
      await page.locator('#h5-proto-free').uncheck();
      await shot(page, 'design-1440');

      // A new blank screen, rename, reorder, duplicate, delete with Undo.
      const chips = () => page.locator('.h5-proto-chip').allInnerTexts();
      await page.locator('#h5-proto-screen-add').click();
      await page.locator('#h5-proto-screen-blank').click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Screen 2');
      await page.locator('#h5-proto-screen-more').click();
      await page.locator('#h5-proto-screen-rename').click();
      await page.locator('#h5-proto-rename-name').fill('Checkout');
      await page.locator('#h5-proto-rename-save').click();
      await page.locator('#h5-proto-rename').waitFor({ state: 'detached' });
      await page.locator('#h5-proto-screen-more').click();
      await page.locator('#h5-proto-screen-left').click();
      assert.deepEqual(await chips(), ['Checkout', 'Home']);
      await page.locator('#h5-proto-screen-add').click();
      await page.locator('#h5-proto-screen-copy').click();
      assert.deepEqual(await chips(), ['Checkout', 'Checkout copy', 'Home']);
      await page.locator('#h5-proto-screen-more').click();
      await page.locator('#h5-proto-screen-delete').click();
      assert.deepEqual(await chips(), ['Checkout', 'Home']);
      await page.locator('#h5-proto-undo').click();
      assert.deepEqual(await chips(), ['Checkout', 'Checkout copy', 'Home']);
      await page.locator('#h5-proto-redo').click();
      assert.deepEqual(await chips(), ['Checkout', 'Home']);
      // A component on the new screen (keyboard: the tile's Enter puts it at the end).
      await page.locator('.h5-proto-chip', { hasText: 'Checkout' }).click();
      await page.waitForFunction(() => document.querySelector('iframe.h5-proto-screen').title === 'Checkout');
      await page.locator('.h5-proto-component[data-kind="card"]').press('Enter');
      await inner.locator('.md-card').waitFor();

      await page.locator('#h5-proto-save').click();
      await page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
      const record = await latest();
      assert.equal(record.version, 2);
      assert.deepEqual(record.screens.map(item => [item.id, item.name]), [['screen-2', 'Checkout'], ['home', 'Home']]);
      assert.equal(record.start, 'home');
      const home = record.screens[1].html;
      assert.ok(home.indexOf('<header class="md-appbar">') < home.indexOf('<h1>') && home.indexOf('<p id="note">') < home.indexOf('<button class="md-button md-contained">'), home);
      assert.ok(/<span class="md-chip" style="position: absolute; left: -?\d+px; top: \d+px">/.test(home) && !/tagent/.test(home), home);
      assert.ok(record.screens[0].html.includes('<title>Checkout</title>') && record.screens[0].html.includes('class="md-card"'), record.screens[0].html);
      assert.equal(record.css.split('/* t-agent md kit v1 */').length, 2, 'the kit is there once');
      assert.ok(record.css.startsWith('h1{margin:16px}'));
      // Discarding a new screen shows one that is there.
      await page.locator('#h5-proto-screen-add').click();
      await page.locator('#h5-proto-screen-blank').click();
      await page.locator('#h5-proto-edit-leave').click();
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.locator('#h5-proto-edit').waitFor({ state: 'visible' });
      await page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
      await context.close();

      // A phone: the library is a bottom sheet; a tap picks a component, a tap on the screen places it.
      const small = await openPage(browser, api, { viewport: { width: 390, height: 844 }, touch: true });
      await small.page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id);
      await small.page.locator('#h5-proto-edit').tap();
      await small.page.locator('#h5-proto-mode-design').tap();
      await small.page.locator('#h5-proto-design-actions').waitFor({ state: 'visible' });
      await frameOf(small.page).locator('style[data-tagent-design]').waitFor({ state: 'attached' });
      await assertTargets(small.page, '#h5-proto-library-open, #h5-proto-screen-add, #h5-proto-screen-more', 'the design buttons');
      await small.page.locator('#h5-proto-library-open').tap();
      await small.page.locator('#h5-proto-library').waitFor({ state: 'visible' });
      await assertTargets(small.page, '#h5-proto-library-sheet .h5-proto-component >> nth=0', 'a component');
      await shot(small.page, 'design-library-390');
      await small.page.locator('.h5-proto-component[data-kind="switch"]').tap();
      await small.page.locator('#h5-proto-library-sheet').waitFor({ state: 'detached' });
      await assertTargets(small.page, '#h5-proto-place-cancel', 'Cancel');
      await shot(small.page, 'design-placing-390');
      const spot = await frameOf(small.page).locator('p#note').boundingBox();
      await small.page.touchscreen.tap(spot.x + 20, spot.y + spot.height - 2);
      await frameOf(small.page).locator('label.md-switch-row').waitFor();
      await small.page.waitForFunction(() => !document.querySelector('#h5-proto-save').disabled);
      await shot(small.page, 'design-390');
      await small.page.locator('#h5-proto-save').tap();
      await small.page.waitForFunction(() => document.querySelector('#h5-proto-edit-state').textContent === 'Editing');
      const after = (await latest()).screens[1].html;
      assert.ok(after.indexOf('md-switch-row') > after.indexOf('<p id="note">') && after.indexOf('md-switch-row') < after.indexOf('<button class="md-button'), after);
      await small.context.close();

      // A computer: the layer is the whole window right of the rail, the same in the list, the viewer and every editing mode.
      for (const title of ['Trip planner', 'Settings screen', 'Sign in', 'Music player', 'Calendar']) {
        const extra = (await call(api, 'POST', '', { title, device: 'phone', createdBy: ME })).body;
        await call(api, 'PUT', `/${extra.id}`, { screens: sampleScreens(), css: sampleCss(), start: 'home', message: 'first draft' });
      }
      for (const [width, height] of [[1440, 900], [1024, 768], [1920, 1080]]) {
        const big = await openPage(browser, api, { viewport: { width, height } });
        const at = `${width}x${height}`;
        const shots = width === 1440;
        const full = async what => assert.deepEqual(await rect(big.page, '#h5-protos .h5-layer'), { x: 48, y: 0, w: width - 48, h: height }, `${at} ${what}: the whole window right of the rail`);
        const fits = async (what, least) => {
          await big.page.waitForTimeout(400);
          const canvas = await big.page.locator('#h5-proto-canvas-stage').count(); // editing on a computer opens on the canvas
          const stage = await rect(big.page, canvas ? '#h5-proto-canvas-stage' : '#h5-proto-stage');
          const frame = await rect(big.page, canvas ? '#h5-proto-canvas-stage .h5-proto-board' : '#h5-proto-stage .h5-proto-swipe');
          assert.ok(frame.x >= stage.x && frame.y >= stage.y && frame.x + frame.w <= stage.x + stage.w && frame.y + frame.h <= stage.y + stage.h, `${at} ${what}: the screen is inside the stage (${JSON.stringify({ frame, stage })})`);
          assert.ok(stage.w >= least, `${at} ${what}: the stage takes the room (${stage.w})`);
        };
        await big.page.locator('#h5-nav-protos').click();
        await big.page.locator(`#h5-proto-row-${made.id}`).waitFor({ state: 'visible' });
        await big.page.waitForTimeout(500);
        await full('list');
        // With a pointer the list is one column of one-line rows over the whole width ("Dense rows" in docs/design/prototypes.md).
        const rows = await big.page.locator('#h5-protos-list .h5-proto-row').evaluateAll(list => list.map(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) }; }));
        assert.ok(rows.every(row => row.x === 48 && row.w === width - 48 && row.h === 32), `${at}: one-line rows (${JSON.stringify(rows)})`);
        if (shots) await shot(big.page, 'proto-list');
        await big.page.locator(`#h5-proto-row-${made.id}`).click();
        await big.page.locator('iframe.h5-proto-screen').waitFor({ state: 'visible' });
        await full('viewer');
        await fits('viewer', width - 48);
        if (shots) await shot(big.page, 'proto-view');
        // A notice and a dialog that open over the layer are above it.
        const onTop = selector => big.page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
        await big.page.locator('#h5-proto-more').click();
        await big.page.locator('#h5-proto-delete').click();
        await big.page.getByRole('button', { name: 'Cancel', exact: true }).waitFor({ state: 'visible' });
        await big.page.waitForTimeout(400);
        assert.equal(await onTop('[role="dialog"]:has-text("Delete this prototype?")'), true, `${at}: the dialog is above the layer`);
        await big.page.keyboard.press('Escape');
        await big.page.getByRole('button', { name: 'Cancel', exact: true }).waitFor({ state: 'hidden' });
        await big.page.locator('#h5-proto-edit').click();
        await big.page.locator('#h5-proto-edit-panel').waitFor({ state: 'visible' });
        await full('click editing');
        assert.equal((await rect(big.page, '#h5-proto-edit-panel')).w, 360, `${at}: the style panel`);
        await fits('click editing', width - 48 - 280 - 360);
        assert.equal((await rect(big.page, '#h5-proto-layers-panel')).w, 280, `${at}: the layers panel`);
        await frameOf(big.page).locator('h1').first().click();
        if (shots) await shot(big.page, 'proto-edit');
        await big.page.locator('#h5-proto-mode-code').click();
        await big.page.locator('#h5-proto-code').waitFor({ state: 'visible' });
        await full('code');
        const code = await rect(big.page, '#h5-proto-code');
        assert.ok(code.w >= (width - 48) * 0.5, `${at}: the code editor has its share (${code.w})`);
        await fits('code', (width - 48) * 0.4);
        if (shots) await shot(big.page, 'proto-code');
        await big.page.locator('#h5-proto-mode-design').click();
        await big.page.locator('#h5-proto-layers-panel').waitFor({ state: 'visible' });
        await full('design');
        await fits('design', width - 48 - 280 - 360);
        if (shots) await shot(big.page, 'proto-design');
        // Escape goes one step at a time: the selection or the edit mode, the viewer, the layer.
        for (let i = 0; i < 3 && await big.page.locator('#h5-proto-edit-bar').isVisible(); i += 1) { await big.page.keyboard.press('Escape'); await big.page.waitForTimeout(400); }
        assert.equal(await big.page.locator('#h5-proto-edit').isVisible(), true, `${at}: Escape left the edit mode, the viewer stays`);
        await big.page.keyboard.press('Escape');
        await big.page.locator('#h5-proto-viewer').waitFor({ state: 'detached' });
        await full('back in the list');
        await big.page.keyboard.press('Escape');
        await big.page.locator('#h5-protos').waitFor({ state: 'detached' });
        await big.context.close();
      }
    }

    // ── Leaving with something unsent or unsaved ("Leaving" in docs/design/prototypes.md, docs/design/prototype-editing.md) ──
    {
      const made = (await call(api, 'POST', '', { title: 'Leaving', device: 'phone' })).body;
      await call(api, 'PUT', `/${made.id}`, { screens: [{ id: 'home', name: 'Home', html: '<!doctype html><body><button class="btn">Order now</button></body>' }], css: '.btn{margin:200px 40px;padding:20px 40px}', message: 'first' });
      const { context, page } = await openPage(browser, api, { viewport: { width: 1440, height: 900 } });
      let save = null; // what the next saves of the edit meet: null, 'slow' or 'fail'
      await page.route(`${ORIGIN}/api/prototypes/${made.id}`, async route => {
        if (route.request().method() !== 'PUT' || !save) return route.fallback();
        if (save === 'fail') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no room"}' });
        await new Promise(resolve => setTimeout(resolve, 3000));
        return route.fallback();
      });
      // One press, as the person does it: a mouse press at the middle of the rail item, whatever lies over it.
      const rail = async () => { const at = await page.locator('#h5-nav-sessions').boundingBox(); await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2); };
      const gone = () => page.locator('#h5-protos').waitFor({ state: 'detached', timeout: 10000 });
      const open = async () => { await page.evaluate(id => window.H5UI.actions.openPrototypes({ id }), made.id); await page.locator('iframe.h5-proto-screen').waitFor(); await page.waitForTimeout(500); };
      const box = page.locator('#h5-proto-compose-text');
      const question = page.locator('#h5-confirm[role="presentation"], #h5-confirm').first();
      const writeAt = async () => {
        await page.locator('#h5-proto-comment').click();
        await page.locator('#h5-proto-panel').waitFor({ state: 'visible' });
        await page.locator('iframe.h5-proto-screen').click({ position: { x: 100, y: 100 } });
        await box.waitFor({ state: 'visible' });
      };
      const focused = () => page.evaluate(() => (document.activeElement ? document.activeElement.id : ''));

      // No box: a press on the rail leaves at once.
      await open();
      await rail();
      await gone();
      // An empty box: one press leaves, without a question.
      await open();
      await writeAt();
      await rail();
      await gone();
      assert.equal(await page.locator('#h5-proto-compose-popover').count(), 0);
      assert.equal(await page.locator('#h5-confirm-accept').isVisible(), false);
      // Text in the box: one press asks. Tab stays in the box; "Keep editing" has the focus and gives it back to the field with its text.
      await open();
      await writeAt();
      await box.fill('not sent yet');
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('#h5-proto-compose-popover'))), true, 'Tab stays in the box');
      }
      assert.equal(await page.locator('#h5-proto-compose-popover [role="dialog"]').count(), 1);
      await rail();
      await question.waitFor({ state: 'visible' });
      assert.match(await text(page, '#h5-confirm'), /Discard your comment\?[\s\S]*What you typed is not sent yet\./);
      await until(focused, 'h5-confirm-cancel', 'Keep editing has the focus');
      assert.equal(await text(page, '#h5-confirm-cancel'), 'Keep editing');
      await page.locator('#h5-confirm-cancel').click();
      await until(focused, 'h5-proto-compose-text', 'the focus is back in the field');
      assert.equal(await box.inputValue(), 'not sent yet');
      // The system's and the browser's Back asks too, and the box stays.
      await page.evaluate(() => history.back());
      await question.waitFor({ state: 'visible' });
      await page.locator('#h5-confirm-cancel').click();
      await page.locator('#h5-confirm-accept').waitFor({ state: 'hidden' });
      assert.equal(await box.inputValue(), 'not sent yet');
      // Settings asks before it opens; "Keep editing" leaves the page as it was.
      await page.locator('#h5-nav-settings').click();
      await question.waitFor({ state: 'visible' });
      await page.locator('#h5-confirm-cancel').click();
      await page.locator('#h5-confirm-accept').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('[data-layer="settings"]').count(), 0);
      // "Discard" leaves.
      await rail();
      await page.locator('#h5-confirm-accept').click();
      await gone();

      // A save on its way is waited for without a question.
      const edit = async words => {
        await open();
        await page.locator('#h5-proto-edit').click();
        await page.locator('#h5-proto-edit-panel').waitFor({ state: 'visible' });
        await frameOf(page).locator('button.btn').click();
        await page.locator('#h5-proto-text').fill(words);
        await page.waitForFunction(() => !document.querySelector('#h5-proto-save').disabled);
      };
      const stored = async () => (await call(api, 'GET', `/${made.id}`)).body.screens[0].html;
      await edit('Saved while leaving');
      save = 'slow';
      await page.locator('#h5-proto-save').click();
      await rail();
      await page.waitForTimeout(500);
      assert.equal(await page.locator('#h5-confirm-accept').isVisible(), false, 'no question while the save is on its way');
      assert.equal(await page.locator('#h5-protos').count(), 1, 'still there while it saves');
      await gone();
      assert.match(await stored(), /Saved while leaving/);
      // A save that fails asks.
      save = null;
      await edit('Never saved');
      save = 'fail';
      await page.locator('#h5-proto-save').click();
      await rail();
      await question.waitFor({ state: 'visible' });
      assert.match(await text(page, '#h5-confirm'), /Discard your changes\?/);
      await page.locator('#h5-confirm-accept').click();
      await gone();
      assert.doesNotMatch(await stored(), /Never saved/);
      await context.close();
    }
    assert.ok(!pageErrors.length, `page errors: ${pageErrors.join('; ')}`);
    console.log('prototypes browser test passed');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
