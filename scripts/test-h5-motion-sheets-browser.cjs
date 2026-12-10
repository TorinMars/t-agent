// Reduced motion and the bottom sheet that follows the finger, in real Chromium with the API mocked ("Motion" in docs/design/page-shell-and-columns.md,
// "Bottom sheets" in docs/design/page-dialogs.md):
//   - with `prefers-reduced-motion: reduce` a dialog, a menu and a bottom sheet open with a short opacity fade and no transform transition, and the
//     page's own CSS transitions and animations end at once (a spinner and an element marked `data-motion="keep"` excepted); without it they slide and
//     grow as before; turning the setting on or off while the page is open takes effect at the next opening, without a reload;
//   - at 390x844 with touch: a sheet dragged down past the distance closes, a short drag springs back, a drag inside scrolled content scrolls it and
//     leaves the sheet, a touch while the sheet still rises takes it over, Back still closes it; with reduced motion the drag follows the finger and
//     the let-go has no spring.
// H5_SHOT_DIR=<dir> saves a screenshot of the sheet in the middle of a drag.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
async function serve(route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const method = request.method();
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/system/version') return json(route, { app_version: '2.101.0', boot_id: 'boot-a', engine_name: 'MacBook' });
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.101.0', remote_version: '2.101.0', boot_id: 'boot-a', log: [] });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'MacBook', default_name: 'mbp', custom: true });
  if (pathname === '/api/remote-servers') return json(route, []);
  if (pathname === '/api/service-links') return json(route, { supported: true, links: [] });
  if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (pathname === '/auth/me') return json(route, { effective_work_dir: '/home/me/tasks' });
  if (pathname === '/api/tasks' && method === 'GET') return json(route, [{ id: 1, title: 'Alpha', status: 'doing', work_dir: '/home/me/tasks/Alpha' }]);
  if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json(route, {});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json(route, [{ terminal_id: 'default', title: 'Terminal 1' }]);
  if (pathname === '/api/attention' && method === 'GET') return json(route, { items: [], host: 'MacBook' });
  if (pathname === '/api/attention/settings/guide') return json(route, { dismissed: true, pageOnly: false, paired: false, tested: false, updatedAt: null });
  if (pathname === '/api/task-order') return json(route, { order: [], updated_at: 1 });
  return json(route, { error: 'NOT_FOUND' }, 404);
}

async function openPage(browser, { viewport, touch, reduced = false }) {
  const context = await browser.newContext({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; setTimeout(() => { const e = new Event('open'); this.onopen?.(e); this.dispatchEvent(e); }, 20); } close() {} };
    window.Notification = class { close() {} }; window.Notification.permission = 'denied';
    try { localStorage.setItem('h5-columns', JSON.stringify({ on: false })); } catch { /* none */ }
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, serve);
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  if (touch) await page.evaluate(() => window.H5UI.actions.closeTasks && window.H5UI.actions.closeTasks());
  // The sheet is drawn on its first opening (App.jsx `Lazy`), and MUI's Drawer does not slide in when it is mounted open: open and close it once.
  await openSheet(page);
  await page.waitForSelector(SHEET);
  await page.evaluate(() => window.H5UI.actions.menuCancel());
  await waitClosed(page);
  return { context, page, errors };
}

const SHEET = '#h5-term-menu .MuiDrawer-paper';
// The sheet of actions from the bottom (TermMenu.jsx), with `count` rows: enough to scroll inside it.
const openSheet = (page, count = 6) => page.evaluate(n => window.H5UI.set({
  menu: { title: 'Motion test', items: Array.from({ length: n }, (_, i) => ({ label: `Action ${i + 1}`, kind: null })), rename: null, renameValue: '', naming: false, anchor: null },
}), count);
const sheetOpen = page => page.evaluate(() => Boolean(window.H5UI.get().menu));
const waitClosed = page => page.waitForFunction(sel => !window.H5UI.get().menu && !document.querySelector(sel), SHEET, { timeout: 5000 });
const sheetY = page => page.evaluate(sel => { const n = document.querySelector(sel); return n ? n.getBoundingClientRect().top : null; }, SHEET);
// Waits until the sheet has stopped moving (its top the same over two frames) and its transition has been cleared.
const settled = page => page.waitForFunction(sel => {
  const n = document.querySelector(sel);
  if (!n) return false;
  const top = n.getBoundingClientRect().top;
  const was = window.__lastTop;
  window.__lastTop = top;
  return was === top && !/translate\(0px, [1-9]/.test(n.style.transform);
}, SHEET, { polling: 100, timeout: 5000 });

// The motion of what opened: the element that moves or fades, its inline transition and transform, its `data-motion`.
const motionOf = (page, selector) => page.evaluate(sel => {
  const n = document.querySelector(sel);
  return n ? { transition: n.style.transition, transform: n.style.transform, keep: n.getAttribute('data-motion') } : null;
}, selector);

// A probe of the global CSS rule: a plain element with a transition and an animation, a spinner and an element marked "keep".
const probe = page => page.evaluate(() => {
  const make = (className, keep) => {
    const el = document.createElement('div');
    if (className) el.className = className;
    if (keep) el.setAttribute('data-motion', 'keep');
    el.style.transition = 'transform 300ms ease';
    el.style.animation = 'h5-probe 1s linear infinite';
    document.body.append(el);
    const cs = getComputedStyle(el);
    const out = { transition: cs.transitionDuration, animation: cs.animationDuration, count: cs.animationIterationCount };
    el.remove();
    return out;
  };
  return { plain: make(''), spinner: make('MuiCircularProgress-root'), keep: make('', true) };
});

async function touchDrag(page, cdp, from, to, { steps = 12, pause = 120, end = true } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(pause); // a slow drag: no flick
  if (end) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function motionChecks(browser) {
  // ---- No preference: the sheet slides, the menu grows, the dialog fades as MUI draws them; then the setting is turned on while the page is open. ----
  const { context, page, errors } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const normal = await probe(page);
  assert.equal(normal.plain.transition, '0.3s', 'no preference: a CSS transition runs');
  assert.equal(normal.plain.animation, '1s');

  await openSheet(page);
  await page.waitForSelector(SHEET);
  await page.waitForTimeout(30);
  const slid = await motionOf(page, SHEET);
  assert.match(slid.transition, /transform/, `no preference: the sheet slides (${JSON.stringify(slid)})`);
  await page.evaluate(() => window.H5UI.actions.menuCancel());
  await waitClosed(page);

  await page.locator('#h5-header-more').click();
  await page.waitForSelector('#h5-header-more-menu .MuiPopover-paper');
  const grew = await motionOf(page, '#h5-header-more-menu .MuiPopover-paper');
  assert.match(grew.transition, /transform/, `no preference: the menu grows (${JSON.stringify(grew)})`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#h5-header-more-menu', { state: 'detached' });

  void page.evaluate(() => window.H5UI.confirm({ title: 'Motion test?', body: ['A question'] }));
  await page.waitForSelector('.MuiDialog-container');
  const faded = await motionOf(page, '.MuiDialog-container');
  assert.match(faded.transition, /opacity 225ms/, `no preference: the dialog fades as MUI's (${JSON.stringify(faded)})`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.MuiDialog-container', { state: 'detached' });

  // The setting turned on while the page is open: no reload.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => window.TAMotion && window.TAMotion.reduced());
  const reduced = await probe(page);
  assert.deepEqual(reduced.plain, { transition: '0s', animation: '0s', count: '1' }, 'reduced: the page\'s own transitions and animations end at once');
  assert.deepEqual(reduced.spinner, { transition: '0.3s', animation: '1s', count: 'infinite' }, 'reduced: a spinner keeps turning');
  assert.equal(reduced.keep.animation, '1s', 'reduced: an element that handles the setting itself is left alone');

  await openSheet(page);
  await page.waitForSelector(SHEET);
  await page.waitForTimeout(30);
  const sheetReduced = await motionOf(page, SHEET);
  assert.ok(!/transform/.test(sheetReduced.transition) && /opacity 150ms/.test(sheetReduced.transition), `reduced: the sheet fades in place (${JSON.stringify(sheetReduced)})`);
  assert.equal(sheetReduced.keep, 'keep');
  assert.ok(!/translate/.test(sheetReduced.transform || ''), 'reduced: the sheet is not moved');
  await page.evaluate(() => window.H5UI.actions.menuCancel());
  await waitClosed(page);

  await page.locator('#h5-header-more').click();
  await page.waitForSelector('#h5-header-more-menu .MuiPopover-paper');
  const menuReduced = await motionOf(page, '#h5-header-more-menu .MuiPopover-paper');
  assert.ok(!/transform/.test(menuReduced.transition) && /opacity 150ms/.test(menuReduced.transition), `reduced: the menu fades, it does not grow (${JSON.stringify(menuReduced)})`);
  assert.ok(!/scale/.test(menuReduced.transform || ''), 'reduced: no scaling');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#h5-header-more-menu', { state: 'detached' });

  void page.evaluate(() => window.H5UI.confirm({ title: 'Motion test?', body: ['A question'] }));
  await page.waitForSelector('.MuiDialog-container');
  const dialogReduced = await motionOf(page, '.MuiDialog-container');
  assert.match(dialogReduced.transition, /opacity 150ms/, `reduced: the dialog has the short fade (${JSON.stringify(dialogReduced)})`);
  const backdrop = await motionOf(page, '.MuiDialog-root .MuiBackdrop-root');
  assert.ok(!/transform/.test(backdrop.transition), 'reduced: the scrim fades only');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.MuiDialog-container', { state: 'detached' });

  // And off again: the sheet slides once more.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => window.TAMotion && !window.TAMotion.reduced());
  await openSheet(page);
  await page.waitForSelector(SHEET);
  await page.waitForTimeout(30);
  assert.match((await motionOf(page, SHEET)).transition, /transform/, 'turned off again: the sheet slides');
  await page.evaluate(() => window.H5UI.actions.menuCancel());
  await waitClosed(page);
  assert.deepEqual(errors, []);
  await context.close();
}

async function dragChecks(browser) {
  const { context, page, errors } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const cdp = await context.newCDPSession(page);

  // A drag down past the distance closes.
  await openSheet(page);
  await settled(page);
  let top = await sheetY(page);
  const restTop = top; // where the sheet of six rows rests
  await touchDrag(page, cdp, { x: 195, y: top + 20 }, { x: 196, y: top + 260 }, { end: false });
  const mid = await page.evaluate(sel => document.querySelector(sel).style.transform, SHEET);
  assert.match(mid, /^translate\(0px, 2[34]\dpx\)$/, `the sheet follows the finger 1:1 (${mid})`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'sheet-drag.png') });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitClosed(page);

  // A short drag springs back.
  await openSheet(page);
  await settled(page);
  top = await sheetY(page);
  await touchDrag(page, cdp, { x: 195, y: top + 20 }, { x: 195, y: top + 50 });
  assert.equal(await sheetOpen(page), true, 'a short drag does not close');
  const spring = await motionOf(page, SHEET);
  assert.match(spring.transition, /transform 200ms/, `it springs back (${JSON.stringify(spring)})`);
  await settled(page);
  assert.ok(Math.abs((await sheetY(page)) - top) < 1, 'back in its place');

  // A drag inside scrolled content scrolls it, and the sheet stays.
  await page.evaluate(() => window.H5UI.actions.menuCancel());
  await waitClosed(page);
  await openSheet(page, 40);
  await settled(page);
  const list = '#h5-term-menu-actions';
  const scrolled = await page.evaluate(sel => { const n = document.querySelector(sel); n.scrollTop = 300; return { top: n.scrollTop, max: n.scrollHeight - n.clientHeight }; }, list);
  assert.ok(scrolled.max > 300 && scrolled.top === 300, `the list scrolls (${JSON.stringify(scrolled)})`);
  const box = await page.locator(list).boundingBox();
  top = await sheetY(page);
  await touchDrag(page, cdp, { x: 195, y: box.y + 60 }, { x: 195, y: box.y + 220 });
  await page.waitForTimeout(400);
  const after = await page.evaluate(sel => document.querySelector(sel).scrollTop, list);
  assert.ok(after < 300, `the content scrolled back (${after})`);
  assert.equal(await sheetOpen(page), true, 'the sheet stays open');
  assert.ok(Math.abs((await sheetY(page)) - top) < 1, 'and in its place');
  // At the scroll top the same drag moves the sheet.
  await page.evaluate(sel => { document.querySelector(sel).scrollTop = 0; }, list);
  await touchDrag(page, cdp, { x: 195, y: box.y + 60 }, { x: 195, y: box.y + 360 });
  await waitClosed(page);

  // A touch while it still rises takes it over: it stops where it is, follows the finger, and a let-go without a drag lets it go on to its place.
  await openSheet(page);
  await page.waitForSelector(SHEET);
  await page.waitForTimeout(60);
  const caught = await page.evaluate(sel => document.querySelector(sel).getBoundingClientRect().top, SHEET);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: Math.min(830, caught + 30) }] });
  const held = await motionOf(page, SHEET);
  assert.equal(held.transition, 'none', `taken over: no transition (${JSON.stringify(held)})`);
  const heldTop = await sheetY(page);
  assert.ok(heldTop > restTop + 20, `caught on its way up (${heldTop} vs open ${restTop})`);
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await sheetY(page)) - heldTop) < 1, 'it waits under the finger');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await settled(page);
  assert.ok(Math.abs((await sheetY(page)) - restTop) < 1, 'let go: it goes on to its place');
  assert.equal(await sheetOpen(page), true);

  // Back still closes it.
  await page.waitForFunction(() => history.state && history.state.h5Layer >= 1);
  await page.goBack();
  await waitClosed(page);

  // A close the owner refuses: the sheet goes back to its place (the guard of a sheet with unsaved input).
  await openSheet(page);
  await settled(page);
  top = await sheetY(page);
  await page.evaluate(() => { window.__cancel = window.H5UI.actions.menuCancel; window.H5UI.actions.menuCancel = () => {}; });
  await touchDrag(page, cdp, { x: 195, y: top + 20 }, { x: 195, y: top + 300 });
  await settled(page);
  assert.equal(await sheetOpen(page), true, 'a refused close keeps it open');
  assert.ok(Math.abs((await sheetY(page)) - top) < 1, 'and puts it back');
  await page.evaluate(() => { window.H5UI.actions.menuCancel = window.__cancel; window.H5UI.actions.menuCancel(); });
  await waitClosed(page);

  // Reduced motion: the drag follows the finger, the let-go has no spring.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openSheet(page);
  await settled(page);
  top = await sheetY(page);
  await touchDrag(page, cdp, { x: 195, y: top + 20 }, { x: 195, y: top + 60 }, { end: false });
  assert.match(await page.evaluate(sel => document.querySelector(sel).style.transform, SHEET), /^translate\(0px, (3\d|4\d)px\)$/, 'reduced: the drag follows the finger');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const ended = await motionOf(page, SHEET);
  assert.ok(!/transform \d/.test(ended.transition), `reduced: no spring (${JSON.stringify(ended)})`);
  assert.ok(Math.abs((await sheetY(page)) - top) < 1, 'reduced: back at once');
  await touchDrag(page, cdp, { x: 195, y: top + 20 }, { x: 195, y: top + 300 });
  await waitClosed(page);
  // The next opening is not displaced by the last drag (a fade does not move the sheet back).
  await openSheet(page);
  await settled(page);
  assert.ok(Math.abs((await sheetY(page)) - top) < 1, 'reduced: opens in its place after a drag closed it');
  assert.deepEqual(errors, []);
  await context.close();
}

async function mouseChecks(browser) {
  // A computer: the same sheet, no grip, and a mouse drag does nothing new.
  const { context, page, errors } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  await openSheet(page);
  await settled(page);
  const grip = await page.evaluate(() => { const g = document.querySelector('#h5-term-menu .h5-sheet-grip'); return g ? getComputedStyle(g).display : 'missing'; });
  assert.equal(grip, 'none', 'no grip with a mouse');
  const top = await sheetY(page);
  await page.mouse.move(150, top + 20);
  await page.mouse.down();
  await page.mouse.move(150, top + 300, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await sheetOpen(page), true, 'a mouse drag does not close it');
  assert.ok(Math.abs((await sheetY(page)) - top) < 1);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await motionChecks(browser);
    console.log('motion: ok');
    await dragChecks(browser);
    console.log('sheet drag: ok');
    await mouseChecks(browser);
    console.log('mouse: ok');
    console.log('h5 motion and sheets: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
