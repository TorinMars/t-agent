// Comments on a prototype while a phone's keyboard is up (scripts/h5-shell/PrototypeHold.jsx, prototype-hold.mjs; "A comment being written on a phone" in
// docs/design/prototypes.md), in real Chromium at 390x844 with touch: the stored place, the pin in sight while it is written, the view afterwards.
// The page is the real built page; /api/prototypes is the real router over a real service in a temp folder. H5_SHOT_DIR=<dir> saves the screenshots (3x);
// H5_KEYBOARD_REPORT=1 prints the table of cases without failing.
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
const REPORT = process.env.H5_KEYBOARD_REPORT === '1'; // print the table of cases and do not stop at a failed check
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


// Targets at known places. `short` fits the device; `tall` is a long document with a target far down it, and is also tried scrolled.
const target = (top, left = 40) => `<button id="t" style="position:absolute;left:${left}px;top:${top}px;width:40px;height:40px;background:#e53935;border:0"></button>`;
const SHORT = `<!doctype html><title>Short</title><body style="margin:0"><h1 style="margin:0;padding:16px">Short</h1>${target(620, 250)}</body>`;
const TALL = `<!doctype html><title>Tall</title><body style="margin:0"><h1 style="margin:0;padding:16px">Tall</h1><div style="height:2600px;background:linear-gradient(#fff,#cde)"></div>${target(590, 90)}</body>`;
const SCROLLED = `<!doctype html><title>Scrolled</title><body style="margin:0"><h1 style="margin:0;padding:16px">Scrolled</h1><div style="height:2600px;background:linear-gradient(#fff,#dec)"></div>${target(1700, 180)}</body>`;
const SCREENS = [{ id: 'short', name: 'Short', html: SHORT }, { id: 'tall', name: 'Tall', html: TALL }, { id: 'scrolled', name: 'Scrolled', html: SCROLLED }];
const SCROLL = { short: 0, tall: 0, scrolled: 1200 };

const PHONE = { width: 390, height: 844 };
const KEYBOARD = 344;
// What a keyboard does to the page. `layout`: the window gets shorter (Android Chrome with interactive-widget=resizes-content, the app's adjustResize).
// `visual`: only the visual viewport gets shorter. `pan`: and it is moved down the page too, as iOS Safari does to show the field. The last two are a
// stand-in: `visualViewport` is overridden in the page, nothing is drawn over it.
const KEYBOARDS = {
  layout: { up: page => page.setViewportSize({ width: PHONE.width, height: PHONE.height - KEYBOARD }), down: page => page.setViewportSize(PHONE) },
  visual: { up: page => vv(page, { height: PHONE.height - KEYBOARD, offsetTop: 0 }), down: page => vv(page, null) },
  pan: { up: page => vv(page, { height: PHONE.height - KEYBOARD, offsetTop: KEYBOARD }), down: page => vv(page, null) },
};
const vv = (page, value) => page.evaluate(next => { window.__vv = next; window.visualViewport.dispatchEvent(new Event('resize')); }, value);
const overrideViewport = () => {
  if (window.top !== window) return;
  for (const name of ['height', 'offsetTop']) {
    const real = Object.getOwnPropertyDescriptor(VisualViewport.prototype, name).get;
    Object.defineProperty(window.visualViewport, name, { configurable: true, get() { return window.__vv ? window.__vv[name] : real.call(this); } });
  }
};

const problems = [];
const rows = [];
const check = (ok, text) => { if (!ok) problems.push(text); };
const near = (a, b, by = 2) => Math.hypot(a.x - b.x, a.y - b.y) <= by;

const frameOfPage = async page => (await page.$('iframe.h5-proto-screen')).contentFrame();
// Where the target is on the display (client px), and as the fractions a pin on it has.
async function targetOf(page) {
  const element = await page.$('iframe.h5-proto-screen');
  const box = await element.boundingBox();
  const inside = await (await element.contentFrame()).evaluate(() => {
    const r = document.getElementById('t').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: innerWidth, total: Math.max(document.documentElement.scrollHeight, innerHeight), scroll: scrollY };
  });
  const factor = box.width / inside.width;
  return { x: box.x + inside.x * factor, y: box.y + inside.y * factor, factor, fx: inside.x / inside.width, fy: (inside.scroll + inside.y) / inside.total, total: inside.total };
}
const centerOf = (page, selector) => page.evaluate(wanted => { const el = document.querySelector(wanted); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, selector);
// The part of the display where a pin can be seen while the comment is written: in the stage, in the layer, above the sheet and the keyboard.
const bandOf = page => page.evaluate(() => {
  const viewport = window.visualViewport;
  const stage = document.getElementById('h5-proto-stage').getBoundingClientRect();
  const layer = document.querySelector('#h5-protos .h5-layer').getBoundingClientRect();
  const sheet = document.querySelector('#h5-proto-compose-sheet .MuiDrawer-paper');
  const bottom = Math.min(stage.bottom, layer.bottom, viewport.offsetTop + viewport.height, sheet ? document.documentElement.clientHeight - sheet.offsetHeight : Infinity);
  return { top: Math.max(stage.top, viewport.offsetTop), bottom };
});

async function show(page, screen) {
  await page.click(`.h5-proto-chip[data-screen="${screen}"]`);
  await page.waitForFunction(id => document.querySelector('iframe.h5-proto-screen')?.title.toLowerCase() === id, screen);
  await page.waitForTimeout(500);
  const frame = await frameOfPage(page);
  await frame.evaluate(top => window.scrollTo(0, top), SCROLL[screen]);
  await page.waitForTimeout(300);
}

async function writeCase(page, api, id, keyboard, screen, zoomed) {
  const name = `${keyboard} keyboard, ${screen}${zoomed ? ', zoomed' : ''}`;
  await show(page, screen);
  if (await page.$('#h5-proto-zoom-chip')) { await page.click('#h5-proto-zoom-chip'); await page.waitForTimeout(400); } // the zoom is kept from screen to screen
  if (zoomed) {
    await page.click('#h5-proto-more');
    await page.click('#h5-proto-zoom-in');
    await page.waitForTimeout(500);
  }
  const before = await targetOf(page);
  await page.touchscreen.tap(before.x, before.y);
  await page.waitForSelector('#h5-proto-compose-text');
  await page.waitForTimeout(500);
  await KEYBOARDS[keyboard].up(page);
  await page.waitForTimeout(600);
  const during = await targetOf(page);
  const pin = await centerOf(page, '.h5-proto-pin-pending');
  const band = await bandOf(page);
  const seen = Boolean(pin) && pin.y >= band.top && pin.y <= band.bottom;
  const zoomNow = during.factor / before.factor;
  if (screen === 'short' && !zoomed) await shot(page, `keyboard-${keyboard}-writing`);
  if (zoomed && screen === 'tall') await shot(page, `keyboard-${keyboard}-writing-zoomed`);
  await page.fill('#h5-proto-compose-text', name);
  await page.click('#h5-proto-compose-save', { force: true });
  await page.waitForSelector('#h5-proto-compose', { state: 'detached' });
  await KEYBOARDS[keyboard].down(page);
  await page.waitForTimeout(1300);
  const after = await targetOf(page);
  const stored = (await call(api, 'GET', `/${id}`)).body.comments.find(comment => comment.text === name);
  const off = stored ? { x: Math.abs(stored.x - before.fx) * 390, y: Math.abs(stored.y - before.fy) * before.total } : { x: NaN, y: NaN };
  const drawn = stored ? await centerOf(page, `.h5-proto-pin[data-comment="${stored.id}"]`) : null;
  rows.push({ case: name, storedOffPx: `${off.x.toFixed(1)},${off.y.toFixed(1)}`, scaleWhileTyping: zoomNow.toFixed(2), movedPx: Math.round(Math.hypot(during.x - before.x, during.y - before.y)),
    pinOnElement: Boolean(pin) && near(pin, during), pinInSight: seen, pinAfter: Boolean(drawn) && near(drawn, after), viewBack: near(after, before, 1) });
  check(off.x <= 1.5 && off.y <= 1.5, `${name}: stored off by ${off.x.toFixed(1)},${off.y.toFixed(1)} px of the screen`);
  check(Math.abs(zoomNow - 1) < 0.005, `${name}: the screen was scaled ${zoomNow.toFixed(2)} times while the keyboard was up`);
  check(Boolean(pin) && near(pin, during), `${name}: the pin being written is not on its element`);
  check(seen, `${name}: the pin is out of sight while the comment is written (${pin && Math.round(pin.y)} not in ${Math.round(band.top)}..${Math.round(band.bottom)})`);
  check(Boolean(drawn) && near(drawn, after), `${name}: the saved pin is not on its element after the keyboard`);
  check(near(after, before, 1), `${name}: the view did not return (${Math.round(after.x - before.x)},${Math.round(after.y - before.y)})`);
  return stored;
}

// The reply field of the comments sheet, and the jump from the list to a pin.
async function replyCase(page, api, id, keyboard, comment) {
  const name = `${keyboard} keyboard, reply`;
  await show(page, comment.screen);
  if (await page.$('#h5-proto-zoom-chip')) { await page.click('#h5-proto-zoom-chip'); await page.waitForTimeout(400); }
  const before = await targetOf(page);
  await page.click('#h5-proto-comments-open');
  const row = `#h5-proto-sheet .h5-proto-comment[data-comment="${comment.id}"]`;
  await page.click(`${row} .h5-proto-reply-open`);
  await page.waitForSelector(`#h5-proto-reply-${comment.id}`);
  await page.waitForTimeout(300);
  await KEYBOARDS[keyboard].up(page);
  await page.waitForTimeout(600);
  const during = await targetOf(page);
  // In sight: inside the visual viewport, and nothing lies over its middle (the list that scrolls it, the sheet's footer).
  const fieldSeen = await page.evaluate(id => {
    const field = document.getElementById(id);
    const r = field.getBoundingClientRect();
    const view = window.visualViewport;
    return r.top >= view.offsetTop - 1 && r.bottom <= view.offsetTop + view.height + 1 && field.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }, `h5-proto-reply-${comment.id}`);
  if (keyboard === 'layout') await shot(page, 'keyboard-layout-reply');
  await page.fill(`#h5-proto-reply-${comment.id}`, name);
  await page.click(`#h5-proto-reply-send-${comment.id}`, { force: true });
  await page.waitForSelector(`#h5-proto-reply-${comment.id}`, { state: 'detached' });
  await KEYBOARDS[keyboard].down(page);
  await page.waitForTimeout(600);
  await page.click(`${row} .h5-proto-comment-text`); // the jump: show it on the screen
  await page.waitForSelector('#h5-proto-sheet', { state: 'detached' }).catch(() => {});
  await page.waitForTimeout(1200);
  const after = await targetOf(page);
  const drawn = await centerOf(page, `.h5-proto-pin[data-comment="${comment.id}"]`);
  rows.push({ case: name, scaleWhileTyping: (during.factor / before.factor).toFixed(2), movedPx: Math.round(Math.hypot(during.x - before.x, during.y - before.y)), fieldInSight: fieldSeen, pinAfter: Boolean(drawn) && near(drawn, after), viewBack: near(after, before, 1) });
  check(near(during, before, 1), `${name}: the screen behind the sheet moved (${Math.round(during.x - before.x)},${Math.round(during.y - before.y)})`);
  if (keyboard === 'layout') check(fieldSeen, `${name}: the reply field is under the keyboard`);
  check(Boolean(drawn) && near(drawn, after), `${name}: after the jump the pin is not on its element`);
  check(near(after, before, 1), `${name}: the view did not return`);
}

(async () => {
  const api = await startApi();
  const browser = await chromium.launch();
  try {
    // A prototype of its own for every run of the screens, so that no tap lands on a pin of an earlier case.
    const make = async () => {
      const made = await call(api, 'POST', '', { title: 'Keyboard', device: 'phone' });
      await call(api, 'PUT', `/${made.body.id}`, { screens: SCREENS, css: '' });
      return made.body.id;
    };
    for (const reduced of [false, true]) {
      const { context, page } = await openPage(browser, api, { viewport: PHONE, touch: true, reduced });
      await page.addInitScript(overrideViewport);
      const open = async () => {
        const id = await make();
        await page.goto(`${ORIGIN}/h5?proto=${id}`);
        await page.waitForSelector('iframe.h5-proto-screen');
        await page.click('#h5-proto-comment');
        await page.waitForTimeout(400);
        return id;
      };
      for (const keyboard of reduced ? ['layout'] : Object.keys(KEYBOARDS)) {
        if (!reduced) {
          const id = await open();
          for (const screen of ['short', 'tall']) await writeCase(page, api, id, keyboard, screen, true);
        }
        const id = await open();
        let last = null;
        for (const screen of reduced ? ['short'] : ['short', 'tall', 'scrolled']) last = await writeCase(page, api, id, keyboard, screen, false);
        if (last) await replyCase(page, api, id, keyboard, last);
      }
      await context.close();
    }
    console.table(rows);
    if (problems.length) console.log(problems.join('\n'));
    if (!REPORT) assert.deepEqual(problems, []);
    assert.deepEqual(pageErrors, []);
    console.log('PASS: a comment written while the keyboard is up is stored where it was tapped and stays in sight');
  } finally {
    await browser.close();
    api.server.close();
    fs.rmSync(api.dir, { recursive: true, force: true });
  }
})().catch(error => { console.table(rows); console.error(problems.join('\n')); console.error(error); process.exitCode = 1; });
