// The phone layout changes of the audit ("Phone drawer" in docs/design/page-navigation.md, "Adding on a phone" in docs/design/page-attention.md, "The
// calendar follows the finger" in docs/design/page-attention-calendar.md, "Follow the finger" in docs/design/page-motion.md), in real Chromium with
// every route mocked. Everything at 390x844 with touch, real CDP touches:
//   - the Sessions drawer: New task is one full-width button pinned at the bottom (the wide layout keeps it beside the title); a second tap on Sessions
//     opens the drawer; an edge swipe (a strip inside the system's 24px) pulls it out, the paper follows the finger 1:1, past a quarter it opens and
//     short of it it closes; a drag to the left pushes it away and a short one springs back; a finger that lands during its opening takes it over; the
//     swipe does not start off the Sessions page, under a sheet, on the mouse handle or from the system's strip;
//   - T-Attention: the round + at the bottom right opens the add sheet (the same fields), an add closes it and lists the task, the + goes while the list
//     scrolls down and returns on scroll up; the computer keeps the row at the top;
//   - the calendar: a sideways swipe on the grid follows the finger and settles on the next or previous month, short of the distance it springs back;
//   - the image viewer: a pull down follows the finger and fades the black, past the distance it closes, short of it it springs back, a touch during
//     the spring takes the picture where it is;
//   - reduced motion: the same gestures follow the finger and the result is there at once, nothing is left moving.
// H5_SHOT_DIR=<dir> saves screenshots (3x).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { phoneDrawer, phoneGo, openAttention } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const AT = new Date(Date.now() - 60000).toISOString();

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }], 2: [{ terminal_id: 'd1', title: 'Docs shell' }] };
const pageErrors = [];
// A small PNG (a colour gradient with a grid), made here so the viewer has a picture to show.
function png(width, height) {
  const zlib = require('node:zlib');
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const at = y * (width * 3 + 1) + 1 + x * 3; const line = x % 100 === 0 || y % 100 === 0; rows[at] = line ? 255 : Math.round((x / width) * 200); rows[at + 1] = line ? 255 : Math.round((y / height) * 200); rows[at + 2] = line ? 255 : 120; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const PICTURE = png(1200, 800);
const DESIGN = '# Design\n\nIntro of the design.\n\n![the big picture](img/big.png)\n\nMore text after the picture.\n';
const ATTENTION_ITEMS = Array.from({ length: 26 }, (_, i) => ({ id: i + 1, title: `Task number ${i + 1}`, status: 'open', priority: 'none', source: 'user', updated_at: AT, created_at: AT }));

async function openPage(browser, { viewport = { width: 390, height: 844 }, touch = true, reduced = false, storage = {}, android = false } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  const attention = { items: ATTENTION_ITEMS.map(item => ({ ...item })), created: [] };
  await page.addInitScript(values => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the classic bottom bar, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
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
  }, storage);
  await page.addInitScript(activityStreamMock);
  // The Android app's listener, as its web view has it.
  if (android) await page.addInitScript(() => { window.appMessages = []; window.tagentApp = { postMessage: body => window.appMessages.push(body) }; });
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
    if (p === '/api/system/update-status' || p === '/api/system/check-update') return json({ status: 'current', local_version: '2.0.0', remote_version: '2.0.0', boot_id: 'b1', log: [] });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({ 1: { c1: 'running' } });
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/tasks/1/files/image') return route.fulfill({ contentType: 'image/png', body: PICTURE });
    if (p === '/api/tasks/1/files/content') return json({ path: 'DESIGN.md', content: DESIGN, revision: 'r1', eol: '\n', bom: false });
    if (p === '/api/attention' && method === 'GET') return json({ items: attention.items, host: 'T01' });
    if (p === '/api/attention' && method === 'POST') {
      const body = JSON.parse(route.request().postData() || '{}');
      const item = { id: 100 + attention.created.length, status: 'open', priority: 'none', source: 'user', updated_at: AT, created_at: AT, ...body };
      attention.created.push(body);
      attention.items = [...attention.items, item];
      return json(item, 201);
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, attention };
}

// Real touches through the DevTools protocol: one finger, and a drag in steps with a pause so the speed stays under a flick.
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
    // from -> to in `steps` moves; `gap` ms between them (16 ms is about 60 Hz: a long drag at that pace is slower than a flick)
    async drag(from, to, { steps = 10, gap = 16, hold = 0, up = true } = {}) {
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

// A quick swipe: touch events made in the page in one task, since the DevTools protocol takes tens of milliseconds for each move and can not make a flick.
// The drawer measures the speed of the finger from the `timeStamp` of the events, and events made in one task get the same stamp (or stamps a few
// microseconds apart) on a fast machine, so the speed would depend on the machine. Each event is given a time `ms` after the one before: a flick of 4 moves
// 8 ms apart (about 60 Hz), the same on every run.
const flick = (page, from, to, steps = 4, ms = 8) => page.evaluate(([a, b, n, gap]) => {
  const target = document.elementFromPoint(a.x, a.y);
  const base = performance.now();
  const touch = (x, y) => new Touch({ identifier: 7, target, clientX: x, clientY: y });
  const fire = (type, list, at) => {
    const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: list });
    Object.defineProperty(event, 'timeStamp', { value: base + at });
    target.dispatchEvent(event);
  };
  fire('touchstart', [touch(a.x, a.y)], 0);
  for (let i = 1; i <= n; i += 1) fire('touchmove', [touch(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n)], i * gap);
  fire('touchend', [], n * gap);
}, [from, to, steps, ms]);

const ui = (page, key) => page.evaluate(name => { const value = window.H5UI.get()[name]; return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value; }, key);
const paperBox = page => page.evaluate(() => { const el = document.querySelector('#h5-tasks > .MuiDrawer-paper'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x * 10) / 10, w: Math.round(r.width), right: Math.round(r.right * 10) / 10, y: Math.round(r.y), h: Math.round(r.height), transition: el.style.transition, transform: el.style.transform }; });
const tasksOpen = page => ui(page, 'tasksOpen');
const waitDrawerGone = page => page.waitForFunction(() => !document.getElementById('h5-tasks') && !window.H5UI.get().tasksOpen, null, { timeout: 5000 });
const waitDrawerSettled = page => page.waitForFunction(() => {
  const el = document.querySelector('#h5-tasks > .MuiDrawer-paper');
  if (!el) return false;
  const left = el.getBoundingClientRect().left;
  const was = window.__paperLeft;
  window.__paperLeft = left;
  return was === left && left === 0 && (el.style.transform === 'none' || el.style.transform === '');
}, null, { polling: 100, timeout: 5000 });
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

async function showTerminal(page) {
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await row.tap();
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude: login fix');
  await page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.evaluate(() => window.sockets.filter(s => s.url.includes('/terminal/ws')).at(-1).onmessage?.({ data: JSON.stringify({ type: 'history', data: 'ready $ ', cols: 40, rows: 20 }) }));
  await page.waitForTimeout(300);
}

const WIDTH = 390;
const MID = 420;

async function drawerChecks(browser) {
  // ── D1: New task is in the title row of the drawer's list (the rail takes the left side) ──
  {
    const { context, page } = await openPage(browser);
    await showTerminal(page);
    await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    await waitDrawerSettled(page);
    assert.equal(await page.locator('#h5-add-task').count(), 1, 'one New task entry on a phone');
    assert.equal(await page.locator('.h5-sheet-header #h5-add-task').count(), 1, 'in the title row');
    const box = await page.locator('#h5-add-task').boundingBox();
    assert.ok(box.height >= 43.99 && box.width >= 43.99, `a 44px target: ${JSON.stringify(box)}`);
    assert.ok(box.y < 80 && box.x >= 49 && box.x + box.width <= 320.01, `beside the title, right of the rail: ${JSON.stringify(box)}`);
    await shot(page, 'drawer-after');
    await page.locator('#h5-add-task').tap();
    await page.locator('#h5-new-task-title').waitFor({ state: 'visible' });
    assert.equal(await ui(page, 'newTaskOpen'), true, 'the button opens the New task dialog');
    await context.close();
  }
  // The wide layout keeps it beside the title.
  {
    const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.h5-sheet-header #h5-add-task').count(), 1, 'the wide layout: New task beside the title');
    assert.equal(await page.locator('#h5-add-task').count(), 1);
    await context.close();
  }
  // ── D2a: the drawer's rail, over another destination too: Sessions goes back and closes the drawer ──
  {
    const { context, page } = await openPage(browser);
    await showTerminal(page);
    assert.equal(await tasksOpen(page), false);
    await phoneGo(page, 'sessions');
    assert.equal(await tasksOpen(page), false, 'choosing the shown destination only closes the drawer');
    await phoneGo(page, 'attention');
    await page.waitForFunction(() => window.H5UI.get().attention.open);
    await phoneGo(page, 'sessions');
    await page.waitForFunction(() => !window.H5UI.get().attention.open);
    await page.waitForTimeout(400);
    assert.equal(await tasksOpen(page), false);
    await context.close();
  }
}

// The drawer under the finger: the edge swipe, the drag that closes it and the touch that catches it.
async function drawerGestures(browser, reduced) {
  const near = (value, expected, within, what) => assert.ok(Math.abs(value - expected) <= within, `${what}: ${value} is not within ${within} of ${expected}`);
  const { context, page } = await openPage(browser, { reduced, storage: { 'h5-mouse-handle': JSON.stringify({ x: 0, y: 0.7 }) } });
  const finger = fingers(page, context);
  await showTerminal(page);
  const size = 320; // min(320px, 100vw - 56px)
  const scrimOpacity = () => page.evaluate(() => { const el = document.querySelector('#h5-tasks > .MuiBackdrop-root'); return el ? Number(getComputedStyle(el).opacity) : null; });

  // The edge swipe follows the finger 1:1: the drawer shows as many px as the finger has moved right, and the scrim fades in with it.
  await finger.down(40, 400);
  for (let x = 50; x <= 190; x += 20) { await finger.move(x, 402); await page.waitForTimeout(20); }
  await page.waitForFunction(() => document.querySelector('#h5-tasks > .MuiDrawer-paper'));
  await finger.move(190, 402);
  await page.waitForTimeout(60);
  near((await paperBox(page)).x, 150 - size, 3, 'the drawer is 150px out after a 150px drag');
  near(await scrimOpacity(), 150 / size, 0.08, 'the scrim has faded in as far');
  assert.equal((await paperBox(page)).transition, 'none', 'no transition while the finger moves it');
  await shot(page, `drawer-mid-swipe${reduced ? '-reduced' : ''}`);
  await finger.move(300, 402);
  await page.waitForTimeout(60);
  near((await paperBox(page)).x, 260 - size, 3, 'and 260px out after 260px');
  await finger.up();
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true, 'past a quarter of its width it opens');
  assert.equal((await paperBox(page)).x, 0);
  assert.equal(await page.evaluate(() => document.getElementById('h5-app').inert), true, 'the page under it is inert, as after any opening');

  // A drag to the left follows the finger too, and a short one springs back.
  await finger.drag({ x: 200, y: 300 }, { x: 150, y: 300 }, { steps: 5, hold: 120, up: false });
  near((await paperBox(page)).x, -50, 3, 'the drawer follows the finger to the left');
  await finger.up();
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true, 'a short pull springs back');
  // A drag that starts on a button of the drawer lets that button go: the end event is not stopped, so no ripple stays pressed and no click comes.
  const rowButton = page.locator('#h5-tasks .MuiButtonBase-root').first();
  const rowAt = await rowButton.evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
  await rowButton.evaluate(el => { window.rowClicks = 0; el.addEventListener('click', () => { window.rowClicks += 1; }); });
  await finger.drag(rowAt, { x: rowAt.x - 50, y: rowAt.y }, { steps: 5, hold: 150, up: false });
  assert.ok(await page.locator('#h5-tasks .MuiTouchRipple-child').count() > 0, 'the touch pressed the button');
  await finger.up();
  await waitDrawerSettled(page);
  await page.waitForFunction(() => !document.querySelector('#h5-tasks .MuiTouchRipple-child'), null, { timeout: 2000 });
  assert.equal(await page.evaluate(() => window.rowClicks), 0, 'a drag from a button is no click on it');
  assert.equal(await tasksOpen(page), true);
  // A vertical drag is the list's: the drawer stays.
  await finger.drag({ x: 200, y: 400 }, { x: 205, y: 250 }, { steps: 6, hold: 100 });
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true);
  // A long pull closes it, from where the finger left it.
  await finger.drag({ x: 250, y: 300 }, { x: 120, y: 300 }, { steps: 8, hold: 120 });
  await waitDrawerGone(page);
  assert.equal(await page.evaluate(() => document.getElementById('h5-app').inert), false, 'the page is usable again');

  // A short edge swipe does not open it: the drawer comes out and goes back.
  await finger.drag({ x: 40, y: 400 }, { x: 100, y: 400 }, { steps: 6, hold: 150 });
  await waitDrawerGone(page);
  assert.equal(await tasksOpen(page), false, 'a swipe of 60px closes again');
  // A flick opens it even when it is short, and closes it the same way.
  await flick(page, { x: 40, y: 400 }, { x: 110, y: 400 });
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true, 'a quick flick of 70px opens it');
  await flick(page, { x: 250, y: 300 }, { x: 190, y: 300 });
  await waitDrawerGone(page);

  // Where the swipe does not start: inside the system's strip, slanted right of the strip, vertical, on the mouse handle, inside a page of another destination it does.
  for (const [from, to, why] of [[{ x: 10, y: 400 }, { x: 250, y: 400 }, 'the first 24px are the system\'s'], [{ x: 120, y: 400 }, { x: 220, y: 480 }, 'a slanted move on the content, right of the strip (a level one opens it: test-h5-drawer-swipe-browser.cjs)'], [{ x: 40, y: 400 }, { x: 60, y: 650 }, 'a vertical move']]) {
    await finger.drag(from, to, { steps: 8, hold: 100 });
    await page.waitForTimeout(150);
    assert.equal(await tasksOpen(page), false, `no drawer: ${why}`);
    assert.equal(await page.locator('#h5-tasks').count(), 0);
  }
  const handle = await page.locator('#h5-mouse-handle').boundingBox();
  assert.ok(handle && handle.x < 64, `the mouse handle sits at the left edge: ${JSON.stringify(handle)}`);
  const hx = Math.max(handle.x + 4, 25);
  await finger.drag({ x: hx, y: handle.y + handle.height / 2 }, { x: hx + 230, y: handle.y + handle.height / 2 + 6 }, { steps: 10, hold: 100 });
  await page.waitForTimeout(150);
  assert.equal(await tasksOpen(page), false, 'a touch on the mouse handle is the handle\'s');
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.waitForFunction(() => window.H5UI.get().attention.open);
  await finger.drag({ x: 40, y: 400 }, { x: 300, y: 400 }, { steps: 8, hold: 100 });
  await page.waitForTimeout(150);
  assert.equal(await tasksOpen(page), true, 'over T-Attention too: every page of a phone has the drawer');
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await page.waitForFunction(() => !window.H5UI.get().attention.open && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'));

  if (!reduced) {
    // A finger that lands while the drawer opens takes it over where it is (the animations are frozen half way to make the moment exact).
    const freeze = () => page.evaluate(() => { for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = animation.effect.getComputedTiming().duration / 2; } });
    await page.locator('#h5-open-tasks').tap();
    await page.waitForSelector('#h5-tasks > .MuiDrawer-paper');
    await freeze();
    const before = (await paperBox(page)).x;
    assert.ok(before < -20 && before > -300, `the drawer is half way: ${before}`);
    await finger.down(before + size - 30, 300);
    await page.waitForTimeout(150);
    near((await paperBox(page)).x, before, 4, 'a finger on the opening drawer holds it where it is');
    await finger.move(before + size - 60, 300);
    await finger.move(before + size - 90, 300);
    await page.waitForTimeout(60);
    near((await paperBox(page)).x, before - 60, 6, 'and moves it from there, with no jump');
    await finger.up();
    await waitDrawerGone(page);
    // And while it closes: the touch opens it again and holds it; let go without a drag, it goes on closing.
    await page.locator('#h5-open-tasks').tap();
    await waitDrawerSettled(page);
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    await page.waitForFunction(() => document.getAnimations().length > 0);
    await freeze();
    const closing = (await paperBox(page)).x;
    assert.ok(closing < -20 && closing > -300, `the drawer is half way out: ${closing}`);
    await finger.down(closing + size - 30, 300);
    await page.waitForTimeout(120);
    assert.equal(await tasksOpen(page), true, 'a finger on a closing drawer opens it again to hold it');
    near((await paperBox(page)).x, closing, 4, 'at the place it was caught');
    await finger.up();
    await waitDrawerGone(page);
  }
  await context.close();
}

// The Android app with "Left edge opens the task list" on: the strip starts at the edge, and a Back gesture from the left edge drives the drawer through
// `window.h5EdgeDrawer`, called here the way the app calls it (docs/design/android-edge-drawer.md).
async function appEdgeChecks(browser, reduced) {
  const near = (value, expected, within, what) => assert.ok(Math.abs(value - expected) <= within, `${what}: ${value} is not within ${within} of ${expected}`);
  const { context, page } = await openPage(browser, { reduced, android: true });
  const finger = fingers(page, context);
  await showTerminal(page);
  const size = 320;
  await page.waitForFunction(() => window.appMessages.includes('edge:ready'));
  const call = (...args) => page.evaluate(list => window.h5EdgeDrawer(...list), args);
  const say = (on, keyboard) => page.evaluate(([a, b]) => { window.tagentEdge = { on: a, keyboard: b }; }, [on, keyboard]);

  // Before the app says so, and with the switch off, the strip is the browser's: nothing from the first 24px.
  for (const state of [null, false]) {
    if (state !== null) await say(state, false);
    await finger.drag({ x: 4, y: 400 }, { x: 250, y: 400 }, { steps: 8, hold: 100 });
    await page.waitForTimeout(150);
    assert.equal(await tasksOpen(page), false, `no drawer from the edge: ${state}`);
  }
  await say(true, false);
  await finger.drag({ x: 2, y: 400 }, { x: 260, y: 400 }, { steps: 10, hold: 120 });
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true, 'in the app a swipe from the edge opens it');
  assert.equal(await call('start', 30, 400, 0.1), 'no', 'open already: the edge does nothing');
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);

  // The Back gesture: the drawer follows the finger's place, and the system's commit or cancel settles it.
  assert.equal(await call('start', 0, 400, 0), 'ok');
  await page.waitForSelector('#h5-tasks > .MuiDrawer-paper');
  assert.equal(await call('move', 150, 400, 0.3), 'ok');
  await page.waitForTimeout(60);
  near((await paperBox(page)).x, 150 - size, 3, 'as much of it shows as the finger is from the edge');
  assert.equal((await paperBox(page)).transition, 'none');
  await call('move', 0, 400, 0.5);
  await page.waitForTimeout(60);
  near((await paperBox(page)).x, -size / 2, 3, 'without a place, the progress');
  await call('commit');
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true, 'committed: open');
  assert.equal(await call('move', 10, 400, 0.1), 'no', 'nothing after the end');
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);
  await call('start', 0, 400, 0);
  await call('move', 200, 400, 0.4);
  await call('cancel');
  await waitDrawerGone(page);
  assert.equal(await tasksOpen(page), false, 'cancelled: closed');

  // A Back that came without the gesture's steps.
  assert.equal(await call('open'), 'ok');
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true);
  // The app's Back asks the page first: it closes its top layer itself, and says when there is none (then the app does what it did before).
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.h5PageBack()), true);
  await waitDrawerGone(page);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.h5PageBack()), false);

  // The system took a touch the page had begun to follow: the gesture takes the drawer over, and the end of the touch does not close it.
  await finger.drag({ x: 4, y: 400 }, { x: 40, y: 400 }, { steps: 4, up: false });
  await page.waitForSelector('#h5-tasks > .MuiDrawer-paper');
  assert.equal(await call('start', 40, 400, 0.05), 'ok');
  await finger.up();
  await call('commit');
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true, 'one swipe, one drawer');
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);

  // Where the page's own edge swipe does not start, the gesture does nothing either: the keyboard up, another destination, a dialog.
  await say(true, true);
  assert.equal(await call('start', 0, 400, 0), 'no', 'the keyboard is up');
  await finger.drag({ x: 4, y: 400 }, { x: 260, y: 400 }, { steps: 8, hold: 100 });
  assert.equal(await tasksOpen(page), false);
  await say(true, false);
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.waitForFunction(() => window.H5UI.get().attention.open);
  await page.waitForTimeout(400);
  assert.equal(await call('open'), 'ok', 'over T-Attention too: every page of a phone has the drawer');
  await waitDrawerSettled(page);
  assert.equal(await tasksOpen(page), true);
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await page.waitForFunction(() => !window.H5UI.get().attention.open && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'));
  await context.close();
}

// T-Attention: the round + and the add sheet on a phone, the row at the top on a computer.
async function attentionChecks(browser, reduced) {
  const { context, page, attention } = await openPage(browser, { reduced });
  const finger = fingers(page, context);
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);
  await phoneGo(page, 'attention');
  await page.locator('#h5-attention-sheet').waitFor({ state: 'visible' });
  await page.waitForSelector('#h5-attention-body .h5-attention-row');
  const fab = page.locator('#h5-attention-fab');
  await fab.waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  await shot(page, `attention-fab${reduced ? '-reduced' : ''}`);
  const box = await fab.boundingBox();
  assert.deepEqual([box.width, box.height], [56, 56], 'an MD2 FAB');
  const body = await page.locator('#h5-attention-sheet .h5-layer-body').boundingBox(); // T-Attention is a layer of 88dvh: its bottom edge is over the grip
  assert.ok(Math.abs(box.x + box.width - (WIDTH - 16)) <= 1 && Math.abs(box.y + box.height - (body.y + body.height - 16)) <= 1, `at the bottom right: ${JSON.stringify(box)}`);
  assert.equal(await fab.getAttribute('aria-label'), 'Add a task');
  assert.equal(await fab.getAttribute('title'), 'Add a task');
  assert.equal(await page.locator('#h5-attention-add-box').count(), 0, 'no row at the top of the list on a phone');
  assert.equal(await page.locator('#h5-attention-add-input').count(), 0);
  assert.equal(await fab.evaluate(el => getComputedStyle(el).backgroundColor), await page.evaluate(() => getComputedStyle(document.querySelector('#h5-attention-sheet')).getPropertyValue('--mui-palette-primary-main') || 'rgb(144, 202, 249)'), 'in the theme\'s primary colour');
  assert.equal(await fab.evaluate(el => getComputedStyle(el).transitionProperty.split(', ').filter(name => !['transform', 'opacity', 'visibility'].includes(name)).join()), '', 'it animates only transform and opacity');

  // It goes while the list scrolls down and comes back when it scrolls up.
  const shown = () => fab.getAttribute('data-shown');
  const scrollTo = top => page.evaluate(value => { document.getElementById('h5-attention-body').scrollTop = value; }, top);
  assert.equal(await shown(), 'true');
  await scrollTo(500);
  await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'false');
  await page.waitForTimeout(300);
  assert.equal(await fab.evaluate(el => [getComputedStyle(el).visibility, getComputedStyle(el).opacity, el.tabIndex, el.getAttribute('aria-hidden')].join()), 'hidden,0,-1,true', 'hidden: invisible, out of the tab order and of assistive technology');
  await scrollTo(380);
  await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true');
  await scrollTo(600);
  await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'false');
  await scrollTo(0);
  await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true');
  // The last row can be scrolled clear of it.
  await scrollTo(100000);
  const last = await page.evaluate(() => { const rows = [...document.querySelectorAll('#h5-attention-body .h5-attention-row')]; return rows[rows.length - 1].getBoundingClientRect().bottom; });
  assert.ok(last <= body.y + body.height - 56 - 16 + 1, `the list ends above the round +: ${last}`);
  await scrollTo(0);
  await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true');

  // The sheet: the same fields as the row, and an add closes it.
  await fab.tap();
  const sheet = page.locator('#h5-attention-add-sheet .MuiDrawer-paper');
  await sheet.waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-attention-add-input', 'the field has the focus');
  assert.equal(await page.locator('#h5-attention-add-title').textContent(), 'Add a task');
  assert.equal(await page.locator('#h5-attention-when').textContent(), 'When: None');
  assert.equal(await page.locator('#h5-attention-add').isDisabled(), true, 'nothing to add yet');
  await page.locator('#h5-attention-add-input').fill('Draft in the sheet');
  await shot(page, `attention-add-sheet${reduced ? '-reduced' : ''}`);
  // Closing keeps what was typed (the scrim's tap; a drag on the grip closes it too, as every bottom sheet).
  await page.locator('#h5-attention-add-sheet > .MuiBackdrop-root').tap({ position: { x: 195, y: 100 } });
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });
  await fab.tap();
  await sheet.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-attention-add-input').inputValue(), 'Draft in the sheet', 'the draft is kept');
  await page.locator('#h5-attention-add-input').fill('Pay the rent');
  await page.locator('#h5-attention-when').tap();
  await page.locator('.h5-attention-when-choice[data-choice="tomorrow"]').tap();
  assert.equal(await page.locator('#h5-attention-when').textContent(), 'When: Tomorrow 09:00');
  await page.locator('#h5-attention-add').tap();
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });
  assert.equal(attention.created.length, 1, 'one task was sent');
  assert.equal(attention.created[0].title, 'Pay the rent');
  assert.equal(attention.created[0].schedule.kind, 'once', 'with its time');
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Added: Pay the rent');
  await page.waitForFunction(() => [...document.querySelectorAll('#h5-attention-body .h5-attention-row')].some(row => row.textContent.includes('Pay the rent')));
  await fab.tap();
  await sheet.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-attention-add-input').inputValue(), '', 'the field is empty after an add');
  assert.equal(await page.locator('#h5-attention-when').textContent(), 'When: None', 'and the chip is None again');
  await page.locator('#h5-attention-add-sheet > .MuiBackdrop-root').tap({ position: { x: 195, y: 100 } });
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });

  // The calendar has its own + (New event), not this one.
  await page.locator('#h5-attention-view [data-value="calendar"]').tap();
  await page.locator('#h5-attention-calendar').waitFor();
  assert.equal(await page.locator('#h5-attention-fab').count(), 0, 'no add + on the Calendar');
  assert.equal(await page.locator('#h5-cal-add').count(), 1);
  await context.close();

  // The computer keeps the row at the top, and has no round +.
  if (!reduced) {
    const wide = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
    await wide.page.evaluate(() => window.H5UI.actions.openAttention());
    await wide.page.locator('#h5-attention-add-input').waitFor({ state: 'visible' });
    assert.equal(await wide.page.locator('#h5-attention-fab').count(), 0, 'no round + on a computer');
    assert.equal(await wide.page.locator('#h5-attention-add-box').count(), 1, 'the row is there');
    assert.equal(await wide.page.locator('#h5-attention-add').count(), 1);
    await wide.context.close();
  }
}

// The calendar: a sideways swipe that the grid follows and that settles on the next or previous period.
async function calendarChecks(browser, reduced) {
  const { context, page } = await openPage(browser, { reduced, storage: { 'h5-shared-state': '' } });
  const finger = fingers(page, context);
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await waitDrawerGone(page);
  await phoneGo(page, 'attention');
  await page.locator('#h5-attention-view [data-value="calendar"]').tap();
  await page.locator('#h5-cal-grid').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-cal-prev').count(), 0, 'no previous button on a phone');
  assert.equal(await page.locator('#h5-cal-next').count(), 0, 'no next button on a phone');
  const date = () => page.locator('#h5-attention-calendar').getAttribute('data-date');
  const month = text => Number(text.slice(5, 7)) + 12 * Number(text.slice(0, 4));
  const pagerX = () => page.evaluate(() => { const el = document.getElementById('h5-cal-pager'); const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(el).transform); return { x: m ? parseFloat(m[1].split(',')[4]) : 0, opacity: Number(getComputedStyle(el).opacity), inline: el.style.transform }; });
  const quiet = () => page.waitForFunction(() => { const el = document.getElementById('h5-cal-pager'); return el.style.transform === '' && el.style.transition === '' && el.style.opacity === ''; }, null, { timeout: 5000 });
  const start = await date();
  await shot(page, `calendar-month${reduced ? '-reduced' : ''}`);

  // The grid follows the finger 1:1 (and fades a little), and past a fifth of its width it settles on the next month.
  await finger.down(300, 450);
  for (let x = 280; x >= 160; x -= 20) { await finger.move(x, 452); await page.waitForTimeout(20); }
  await page.waitForTimeout(60);
  const dragged = await pagerX();
  assert.ok(Math.abs(dragged.x - -140) <= 3, `the grid is 140px to the left: ${dragged.x}`);
  assert.ok(dragged.opacity < 1 && dragged.opacity > 0.6, `and a little faded: ${dragged.opacity}`);
  assert.equal(await page.locator('#h5-cal-grid').evaluate(el => Math.round(el.getBoundingClientRect().x)), -140, 'the grid itself moved');
  assert.equal(await date(), start, 'the month has not changed yet');
  await shot(page, `calendar-mid-swipe${reduced ? '-reduced' : ''}`);
  await finger.up();
  await page.waitForFunction(first => document.getElementById('h5-attention-calendar').dataset.date !== first, start);
  assert.equal(month(await date()) - month(start), 1, 'the next month');
  await quiet();
  // To the right: the previous month.
  await finger.drag({ x: 100, y: 450 }, { x: 260, y: 450 }, { steps: 8, hold: 120 });
  await page.waitForFunction(first => document.getElementById('h5-attention-calendar').dataset.date === first, start);
  await quiet();
  // Short of the distance it springs back; up and down is not a swipe.
  await finger.drag({ x: 200, y: 450 }, { x: 170, y: 452 }, { steps: 4, hold: 120 });
  await quiet();
  assert.equal(await date(), start, 'a short swipe springs back');
  await finger.drag({ x: 200, y: 600 }, { x: 205, y: 450 }, { steps: 6, hold: 100 });
  await page.waitForTimeout(200);
  assert.equal(await date(), start, 'a vertical drag is not a swipe');
  assert.equal((await pagerX()).inline, '');
  // A tap on a day still opens it (the day view).
  await page.locator('.h5-cal-cell[data-in-month="true"]').nth(10).tap();
  await page.waitForFunction(() => document.getElementById('h5-attention-calendar').dataset.view === 'day');
  await page.locator('#h5-cal-views [data-value="month"]').tap();
  await page.locator('#h5-cal-grid').waitFor({ state: 'visible' });

  if (!reduced) {
    // A finger that lands while the grid leaves takes it over where it is; let go, it goes on.
    const was = await date();
    await finger.drag({ x: 300, y: 450 }, { x: 120, y: 450 }, { steps: 6, hold: 100 });
    await page.waitForFunction(() => document.getAnimations().length > 0);
    await page.evaluate(() => { for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = animation.effect.getComputedTiming().duration / 2; } });
    const half = (await pagerX()).x;
    assert.ok(half < -20 && half > -390, `the grid is half way out: ${half}`);
    await finger.down(60, 450); // on the part of the grid that is still on the screen
    await page.waitForTimeout(150);
    await page.evaluate(() => { for (const animation of document.getAnimations()) animation.cancel(); }); // the frozen transition the test made would hold the value for good
    assert.ok(Math.abs((await pagerX()).x - half) <= 4, `a finger on it holds it where it is: ${(await pagerX()).x} / ${half}`);
    assert.equal(await date(), was, 'the step waits');
    await finger.up();
    await page.waitForFunction(first => document.getElementById('h5-attention-calendar').dataset.date !== first, was);
    await quiet();
  }
  // Week and day turn by their unit with the same swipe.
  await page.locator('#h5-cal-views [data-value="week"]').tap();
  await page.locator('#h5-cal-time').waitFor({ state: 'visible' });
  const week = await date();
  await finger.drag({ x: 300, y: 450 }, { x: 120, y: 452 }, { steps: 6, hold: 100 });
  await page.waitForFunction(first => document.getElementById('h5-attention-calendar').dataset.date !== first, week);
  assert.equal(await page.evaluate(([a, b]) => Math.round((new Date(b) - new Date(a)) / 86400000), [week, await date()]), 7, 'a week on');
  await context.close();
}

// The image viewer: a pull down follows the finger and closes it past a distance, else the picture springs back; a touch during a spring or a zoom
// takes the picture where it is.
async function viewerChecks(browser, reduced) {
  const { context, page } = await openPage(browser, { reduced });
  const finger = fingers(page, context);
  await showTerminal(page);
  await page.locator('#h5-design').tap();
  const img = page.locator('#h5-design-body img');
  await img.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#h5-design-body img').naturalWidth === 1200);
  await img.tap();
  await page.locator('#h5-viewer').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('h5-viewer-content').complete && document.getElementById('h5-viewer-content').naturalWidth > 0);
  await page.waitForFunction(() => { const c = document.querySelector('#h5-viewer')?.closest('.MuiDialog-container'); return c && getComputedStyle(c).transform === 'none'; }); // it has come down
  await page.waitForTimeout(300);
  const view = () => page.evaluate(() => {
    const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(document.getElementById('h5-viewer-content')).transform);
    const v = m ? m[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0];
    const shade = document.querySelector('.h5-viewer-shade');
    return { s: v[0], x: v[4], y: v[5], shade: Number(getComputedStyle(shade).opacity), close: Number(getComputedStyle(document.getElementById('h5-viewer-close')).opacity), data: document.getElementById('h5-viewer-content').dataset.scale };
  });
  const rest = async () => { await page.waitForFunction(() => { const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(document.getElementById('h5-viewer-content')).transform); const v = m ? m[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0]; return Math.abs(v[5]) < 0.5 && Math.abs(v[4]) < 0.5 && Number(getComputedStyle(document.querySelector('.h5-viewer-shade')).opacity) === 1; }, null, { timeout: 5000 }); };
  const first = await view();
  assert.deepEqual([first.y, first.shade, first.close], [0, 1, 1], 'at rest: in place, the black and the buttons fully there');
  await shot(page, `viewer-fit${reduced ? '-reduced' : ''}`);

  // A pull down: the picture follows the finger, the black and the buttons fade, and a let-go short of the distance springs it back.
  await finger.down(195, 300);
  for (let y = 320; y <= 400; y += 20) { await finger.move(195, y); await page.waitForTimeout(20); }
  await page.waitForTimeout(80);
  const pulled = await view();
  assert.ok(Math.abs(pulled.y - 100) <= 3, `the picture is 100px down with the finger: ${pulled.y}`);
  assert.ok(pulled.shade < 0.85 && pulled.shade > 0.6, `the black has faded: ${pulled.shade}`);
  assert.ok(pulled.close < 0.85, `and so has the close button: ${pulled.close}`);
  await shot(page, `viewer-mid-pull${reduced ? '-reduced' : ''}`);
  await finger.up();
  await rest();
  assert.equal(await page.locator('#h5-viewer').count(), 1, 'a pull of 100px springs back');

  // Past the distance it closes (the picture stays where the finger left it while the viewer fades).
  await finger.drag({ x: 195, y: 250 }, { x: 195, y: 520 }, { steps: 9, hold: 120 });
  await page.locator('#h5-viewer').waitFor({ state: 'detached' });

  if (!reduced) {
    // A touch while the picture springs back takes it where it is.
    await img.tap();
    await page.locator('#h5-viewer').waitFor({ state: 'visible' });
    await page.waitForTimeout(500);
    await finger.drag({ x: 195, y: 250 }, { x: 195, y: 370 }, { steps: 6, hold: 100, up: false });
    await finger.up();
    await page.waitForFunction(() => document.getAnimations().length > 0);
    await page.evaluate(() => { for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = animation.effect.getComputedTiming().duration / 2; } });
    const half = await view();
    assert.ok(half.y > 5 && half.y < 115, `the picture is half way back: ${half.y}`);
    await finger.down(195, 300);
    await page.waitForTimeout(120);
    await page.evaluate(() => { for (const animation of document.getAnimations()) animation.cancel(); });
    const held = await view();
    assert.ok(Math.abs(held.y - half.y) <= 3, `the finger holds it where it is, no jump to the centre: ${held.y} / ${half.y}`);
    await finger.move(195, 330);
    await finger.move(195, 360);
    await page.waitForTimeout(60);
    const moved = await view();
    assert.ok(moved.y > half.y + 40, `and moves it from there: ${moved.y} / ${half.y}`);
    await finger.up();
    await rest();

    // A zoom that is still animating: the finger takes it at its scale.
    await page.locator('#h5-viewer-zoom-in').tap();
    await page.waitForFunction(() => document.getAnimations().length > 0);
    await page.evaluate(() => { for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = animation.effect.getComputedTiming().duration / 2; } });
    const zooming = await view();
    assert.ok(zooming.s > 1.05 && zooming.s < Number(zooming.data) - 0.05, `the zoom is half way: ${zooming.s} of ${zooming.data}`);
    await finger.down(195, 420);
    await page.waitForTimeout(120);
    await page.evaluate(() => { for (const animation of document.getAnimations()) animation.cancel(); });
    const took = await view();
    assert.ok(Math.abs(took.s - zooming.s) <= 0.02, `the picture stays at the scale it had: ${took.s} / ${zooming.s}`);
    await finger.up();
  } else {
    // With reduced motion the pull follows the finger the same, and the spring back is there at once.
    await img.tap();
    await page.locator('#h5-viewer').waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    await finger.drag({ x: 195, y: 300 }, { x: 195, y: 360 }, { steps: 3, hold: 100, up: false });
    assert.ok((await view()).y > 40, 'it follows the finger with reduced motion too');
    await finger.up();
    await page.waitForFunction(() => document.getAnimations().filter(animation => animation.playState === 'running').length === 0, null, { timeout: 1000 });
    assert.equal((await view()).y, 0, 'and is back at once');
  }
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await drawerChecks(browser);
    await drawerGestures(browser, false);
    await drawerGestures(browser, true);
    await appEdgeChecks(browser, false);
    await appEdgeChecks(browser, true);
    await attentionChecks(browser, false);
    await attentionChecks(browser, true);
    await calendarChecks(browser, false);
    await calendarChecks(browser, true);
    await viewerChecks(browser, false);
    await viewerChecks(browser, true);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('phone layout ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
