// The top layers (TopLayer.jsx, AllApps.jsx, MindmapLayer.jsx), in real Chromium with every route mocked. See "The layers" in docs/design/page-navigation.md.
// On a phone every destination's and app's page is a layer pulled down from the top over the session page.
// - 390x844 (touch): no tab under the header; the header's pull down opens the search bar and the bar's Apps item the list of apps; each layer (from the bar or the sheet of the apps) as an 88dvh sheet from the top with a title row, a close button and
//   a grip, over a scrim, ending above the bottom navigation (which stays usable); the terminal keeps its size and the draft its text; a sub-page (a Settings group) slides in inside the layer and
//   Escape and the history's back close it first, then the layer; the close button, a tap beside it, Escape and a swipe up on the grip close it; the bar's Settings and a pinned app open the layer
//   and a second tap closes it; one layer at a time.
// - 390x844: the grip takes its touch with a list row ending at its top edge and with the scrim beside it, for a thin and a wide finger.
// - 390x844 again: an app page (Shared clipboard) and T-Attention come down from the top, 88dvh with the grip, and go back up (Escape, Back, the close button, a tap beside, another
//   destination), the focus going back to the opener; T-Attention's search and the copy view slide both ways; with reduce motion nothing travels.
// - 1440x900: every layer is the one panel of the computer (the whole height and width right of the rail, no grip; "The panel" in docs/design/page-navigation.md,
//   measured across all apps by test-h5-panel-browser.cjs); the rail stays usable and opens or replaces a layer; Settings keeps its two panes.
// H5_SHOT_DIR=<dir> saves screenshots of both sizes.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { phoneGo } = require('./h5-phone-nav.cjs');
const { travel, opensFromTop, closesToTop } = require('./h5-layer-motion.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }] };
const PROTOS = [{ id: 'pr-aaaaaaaaaa', title: 'Checkout', device: 'phone', version: 1, updatedAt: new Date().toISOString(), screens: 2, comments: { open: 0 }, createdBy: null }];

async function openPage(browser, { viewport, touch = false, reduced = false, items = [] }) {
  const context = await browser.newContext({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  if (process.env.TL_TRACE) page.on('framenavigated', frame => console.log('navigated', frame.url()));
  await page.addInitScript(() => {
    localStorage.setItem('h5-apps-pinned', JSON.stringify({ learn: 1, protos: 2, maps: 3 }));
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
  await page.addInitScript(activityStreamMock);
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
    if (p === '/api/system/update-status' || p === '/api/system/check-update') return json({ status: 'idle', local_version: '1.0.0', log: [] });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({ 1: { c1: 'running' } });
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/attention' && method === 'GET') return json({ items, host: 'T01' });
    if (p === '/api/prototypes') return json({ prototypes: PROTOS, where: { local: false } });
    if (p === '/api/prototypes/sessions') return json({ sessions: [] });
    if (p === '/api/mindmaps') return json({ maps: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await page.locator('.h5-header').waitFor({ state: 'visible' });
  if (touch && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const how = touch ? 'tap' : 'click';
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await row[how]();
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude: login fix');
  await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open') || window.innerWidth >= 900);
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.evaluate(() => window.sockets.filter(s => s.url.includes('/terminal/ws')).at(-1).onmessage?.({ data: JSON.stringify({ type: 'history', data: 'ready $ ', cols: 40, rows: 20 }) }));
  await page.waitForTimeout(400);
  return { context, page };
}

// Real touches through the DevTools protocol (one finger), as the phone layout test does.
function fingers(page, context) {
  let cdp = null;
  // `radius`: a wide finger (Chrome aims a touch at what answers it in an area around it, a wider one for a wider finger).
  const send = async (type, x, y, radius) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, ...(radius ? { radiusX: radius, radiusY: radius } : {}) }] });
  };
  return {
    async drag(from, to, { steps = 10, gap = 16, radius = 0 } = {}) {
      await send('touchStart', from.x, from.y, radius);
      for (let i = 1; i <= steps; i += 1) { await send('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, radius); await page.waitForTimeout(gap); }
      await send('touchEnd');
    },
    down: (at, radius = 0) => send('touchStart', at.x, at.y, radius),
    up: () => send('touchEnd'),
  };
}

const rect = (page, selector) => page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; });
const layerPaper = (page, id) => rect(page, `#${id} .h5-layer`);
const openId = page => page.evaluate(() => { const s = window.H5UI.get(); return s.settingsOpen ? 'settings' : (s.app && s.app.id) || null; });
const settle = page => page.waitForTimeout(450);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `layers-${name}.png`) }); };
const terminalBox = page => page.evaluate(() => { const el = document.querySelector('#h5-terminal, .h5-xterm, #h5-term') || document.querySelector('.xterm'); const r = el ? el.getBoundingClientRect() : { width: 0, height: 0 }; return `${Math.round(r.width)}x${Math.round(r.height)}`; });
async function closed(page, id) { await page.waitForFunction(sel => !document.querySelector(sel), `#${id}`, { timeout: 4000 }); }
async function layerGone(page, id) { await page.waitForFunction(sel => { const el = document.querySelector(sel); return !el || el.classList.contains('MuiModal-hidden'); }, `#${id}`, { timeout: 4000 }); }

async function phone(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const finger = fingers(page, context);
  await page.locator('#h5-open-tasks, #h5-tasks').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-layers').count(), 0, 'no Layers button in the header');
  assert.equal(await page.locator('#h5-pull-tab').count(), 0, 'no tab under the header');
  const head = await rect(page, '.h5-header');
  const before = await terminalBox(page);
  await shot(page, 'phone-closed');

  // The header's pull down still opens the search bar.
  await finger.drag({ x: 150, y: head.y + 20 }, { x: 150, y: head.y + 160 });
  await page.locator('#h5-command-input').waitFor({ state: 'visible' });
  await page.evaluate(() => window.H5UI.actions.closeCommandBar());
  await page.waitForFunction(() => !window.H5UI.get().commandBar && !document.getElementById('h5-command-input'));
  await settle(page);
  // The rail's Apps button opens the list of apps.
  await phoneGo(page, 'apps');
  await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
  await settle(page);
  await shot(page, 'phone-apps');
  await page.locator('#h5-all-apps-close').tap();
  await page.waitForFunction(() => !window.H5UI.get().allApps);
  await settle(page);
  const openFromApps = async id => {
    await phoneGo(page, 'apps');
    await page.locator(`.h5-all-apps-tile[data-id="${id}"] .h5-all-apps-open`).tap();
  };
  const openers = { settings: () => phoneGo(page, 'settings'), protos: () => openFromApps('protos'), learn: () => openFromApps('learn') };

  // Each layer: an 88dvh sheet from the top, over a scrim, ending above the bar; the terminal keeps its size.
  const draft = page.locator('#h5-draft, textarea').first();
  for (const [id, frame] of [['settings', 'h5-settings'], ['protos', 'h5-protos'], ['learn', 'h5-learn']]) {
    if (process.env.TL_TRACE) console.log('step', id);
    await openers[id]();
    await page.locator(`#${frame} .h5-layer`).waitFor({ state: 'visible' });
    await settle(page);
    const paper = await layerPaper(page, frame);
    assert.ok(paper.y === 0 && paper.w === 390 && Math.abs(paper.h - Math.round(844 * 0.88)) <= 2, `${id}: 88dvh from the top (${JSON.stringify(paper)})`);
    assert.equal(await page.locator(`#${frame}-menu, #${frame === 'h5-learn' ? 'h5-learn-nav-menu' : frame + '-menu'}`).count() >= 1, true, `${id}: the menu button in its title row`);
    assert.equal(await openId(page), id);
    assert.equal(await page.locator(`#${frame} .h5-layer-bar #${frame}-title, #${frame}-title`).first().isVisible(), true, `${id}: a title`);
    assert.equal(await terminalBox(page), before, `${id}: the terminal keeps its size`);
    await shot(page, `phone-${id}`);
    await page.locator(`#${id === 'settings' ? 'h5-close-settings' : `${frame}-close`}`).tap();
    await layerGone(page, frame);
    assert.equal(await openId(page), null);
  }
  // Mind maps (the plain element with the scrim and the grip of MindmapLayer.jsx).
  await openFromApps('maps');
  await page.locator('#h5-mindmap').waitFor({ state: 'visible' });
  await settle(page);
  const map = await rect(page, '#h5-mindmap');
  assert.ok(map.y === 0 && map.w === 390 && map.h + 24 <= Math.round(844 * 0.88) + 2 && map.h > 600, `the mind map is a layer (${JSON.stringify(map)})`);
  assert.equal(await page.locator('#h5-mindmap-grip').isVisible(), true);
  await shot(page, 'phone-maps');
  // The grip: a swipe up closes it.
  await finger.drag({ x: 195, y: map.h + 12 }, { x: 195, y: 100 });
  await page.waitForFunction(() => document.getElementById('h5-mindmap').hidden, null, { timeout: 4000 });
  assert.equal(await openId(page), null);

  // Settings: a group is a sub-page inside the layer; Escape goes one step at a time.
  await phoneGo(page, 'settings');
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await page.locator('#h5-settings .h5-settings-row').first().tap();
  await page.waitForSelector('#h5-settings-page[data-open]');
  await settle(page);
  const sub = await rect(page, '#h5-settings-page');
  const paper = await layerPaper(page, 'h5-settings');
  assert.ok(sub.y >= paper.y && sub.bottom <= paper.bottom && sub.w === paper.w, `the group page lies inside the layer (${JSON.stringify(sub)} in ${JSON.stringify(paper)})`);
  await shot(page, 'phone-sub');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#h5-settings-page[data-open]'));
  assert.equal(await openId(page), 'settings', 'Escape closed the sub-page first');
  await page.locator('#h5-settings .h5-settings-row').first().tap();
  await page.waitForSelector('#h5-settings-page[data-open]');
  await settle(page);
  await page.evaluate(() => history.back()); // the system's Back: the sub-page first
  await page.waitForFunction(() => !document.querySelector('#h5-settings-page[data-open]'));
  assert.equal(await openId(page), 'settings', 'Back closed the sub-page first');
  await page.evaluate(() => history.back());
  await layerGone(page, 'h5-settings');
  assert.equal(await openId(page), null, 'the second Back closed the layer');

  // A tap beside the sheet (the dimmed strip above the bar) closes it; Escape closes it.
  await phoneGo(page, 'settings');
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  const strip = Math.round((await layerPaper(page, 'h5-settings')).bottom + 8);
  await page.touchscreen.tap(195, strip);
  await layerGone(page, 'h5-settings');
  await phoneGo(page, 'settings');
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await page.keyboard.press('Escape');
  await layerGone(page, 'h5-settings');

  // A swipe up on the header of the layer closes it.
  await phoneGo(page, 'settings');
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await finger.drag({ x: 150, y: 400 }, { x: 150, y: 60 }); // inside the list: the content scrolls, the layer stays
  assert.equal(await openId(page), 'settings');
  // A touch that follows the list's drag at once is still the list's (Chrome sends it to what was scrolled), and no finger crosses the screen that fast.
  await settle(page);
  const paper2 = await layerPaper(page, 'h5-settings');
  await finger.drag({ x: 150, y: paper2.bottom - 10 }, { x: 150, y: 40 }); // the grip
  await layerGone(page, 'h5-settings');

  // The drawer's rail: Settings and the pinned Learn open their layers, one layer at a time.
  await phoneGo(page, 'learn');
  await page.locator('#h5-learn .h5-layer').waitFor({ state: 'visible' });
  assert.equal(await openId(page), 'learn');
  await phoneGo(page, 'settings');
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  assert.equal(await openId(page), 'settings');
  await page.waitForFunction(() => !document.querySelector('#h5-learn .h5-layer'), null, { timeout: 4000 });
  await phoneGo(page, 'settings');
  assert.equal(await openId(page), 'settings', 'choosing the shown destination on the drawer\'s rail only closes the drawer');
  await phoneGo(page, 'sessions');
  await layerGone(page, 'h5-settings');
  assert.equal(await openId(page), null);
  // Sessions closes a layer.
  await phoneGo(page, 'learn');
  await page.locator('#h5-learn .h5-layer').waitFor({ state: 'visible' });
  await phoneGo(page, 'sessions');
  await layerGone(page, 'h5-learn');

  assert.equal(await terminalBox(page), before, 'the terminal never changed size');
  await context.close();
}

const WIDE_FINGER = 12;

// The grip takes a touch whose point is on it, whatever lies beside it: a list row that ends at its top edge (the rows the list clipped away under it
// included) and the scrim below the sheet. "The layers" in docs/design/page-navigation.md.
async function gripTouch(browser) {
  const items = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, title: `Task ${i + 1}`, status: 'todo', parent_id: null, sort_order: 100 - i, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: '2026-11-05T10:00:00Z', created_at: '2026-11-05T10:00:00Z' }));
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true, items });
  const finger = fingers(page, context);
  const openSettings = async () => {
    await phoneGo(page, 'settings');
    await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
    await settle(page);
    return rect(page, '#h5-settings .h5-design-handle');
  };
  // Scrolls the list of Settings to its top, or so that the "All apps" row ends at the grip's top edge.
  const scrollList = async (state, gripTop) => {
    await page.evaluate(({ state: wanted, gripTop: top }) => {
      const row = document.getElementById('h5-settings-all-apps');
      let list = row.parentElement;
      while (!/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
      list.scrollTop = 0;
      if (wanted === 'row') list.scrollTop = row.getBoundingClientRect().bottom - top;
    }, { state, gripTop });
    await settle(page);
    if (state !== 'row') return;
    const bottom = await page.locator('#h5-settings-all-apps').evaluate(el => el.getBoundingClientRect().bottom);
    assert.ok(bottom <= gripTop + 0.5 && bottom >= gripTop - 1.5, `a row ends at the grip's top edge (${bottom} against ${gripTop})`);
  };

  for (const state of ['row', 'top']) {
    for (const radius of [0, WIDE_FINGER]) {
      for (const [where, offset] of [['under its top', 2], ['in its middle', 8], ['over its bottom', 14]]) {
        const grip = await openSettings();
        assert.equal(grip.h, 16, 'the grip is 16px high');
        await scrollList(state, grip.y);
        await finger.drag({ x: 150, y: grip.y + offset }, { x: 150, y: 40 }, { radius });
        await layerGone(page, 'h5-settings').catch(() => assert.fail(`a drag from the grip, ${where}, list ${state}, finger ${radius || 'thin'}, closes Settings`));
      }
    }
  }

  // The pressed state: brighter while the finger is on the grip, gone when it lifts.
  let grip = await openSettings();
  const barColor = () => page.locator('#h5-settings .h5-design-handle > *').evaluate(el => getComputedStyle(el).backgroundColor);
  const idle = await barColor();
  // A held finger as a gesture (bare touch events never press anything in headless Chrome).
  const cdp = await context.newCDPSession(page);
  const held = cdp.send('Input.synthesizeTapGesture', { x: 195, y: grip.y + 8, duration: 800, gestureSourceType: 'touch' });
  await page.waitForFunction(was => getComputedStyle(document.querySelector('#h5-settings .h5-design-handle > *')).backgroundColor !== was, idle, { timeout: 5000 });
  await held;
  await page.waitForFunction(was => getComputedStyle(document.querySelector('#h5-settings .h5-design-handle > *')).backgroundColor === was, idle, { timeout: 5000 });
  assert.equal(await openId(page), 'settings', 'a tap on the grip leaves the layer');

  // The row next to the grip still takes its own tap, and so does the scrim.
  for (const radius of [0, WIDE_FINGER]) {
    await scrollList('row', grip.y);
    await finger.down({ x: 150, y: grip.y - 4 }, radius);
    await finger.up();
    await page.waitForFunction(() => Boolean(window.H5UI.get().allApps), null, { timeout: 4000 });
    await settle(page);
    await page.evaluate(() => window.H5UI.actions.closeAllApps());
    await page.waitForFunction(() => !window.H5UI.get().allApps);
    await settle(page);
  }
  await page.touchscreen.tap(195, grip.bottom + 20);
  await layerGone(page, 'h5-settings');

  // T-Attention, a task row right above the grip.
  for (const radius of [0, WIDE_FINGER]) {
    await page.evaluate(() => window.H5UI.actions.openAttention());
    await page.locator('#h5-attention-sheet .h5-layer').waitFor({ state: 'visible' });
    await settle(page);
    grip = await rect(page, '#h5-attention-sheet .h5-design-handle');
    await finger.drag({ x: 150, y: grip.y + 8 }, { x: 150, y: 40 }, { radius });
    await layerGone(page, 'h5-attention-sheet');
  }
  await context.close();
}

// The pages that became layers on a phone (an app page, T-Attention) and the dialogs that fill the screen: they come down from the top and go back up.
async function phoneEvery(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const focused = () => page.evaluate(() => document.activeElement && document.activeElement.id);
  const finger = fingers(page, context);
  const act = expression => () => page.evaluate(expression);
  for (const [label, root, open, close] of [
    ['Shared clipboard', '#h5-clipboard-page', () => window.H5UI.actions.openClipboard(), '#h5-clipboard-page .h5-app-sheet-close'],
    ['T-Attention', '#h5-attention-sheet', () => window.H5UI.actions.openAttention(), null], // its own title row has no close button on a phone
  ]) {
    const paper = `${root} .h5-layer`;
    await page.locator('#h5-open-tasks').focus();
    await opensFromTop(page, paper, act(open), label);
    const box = await rect(page, paper);
    assert.ok(box.y === 0 && box.w === 390 && Math.abs(box.h - Math.round(844 * 0.88)) <= 2, `${label}: 88dvh (${JSON.stringify(box)})`);
    assert.equal(await page.locator(`${paper} .h5-design-handle`).isVisible(), true, `${label}: the grip`);
    assert.equal(await page.locator(`${root} .h5-nav-menu`).isVisible(), true, `${label}: the menu button`);
    assert.equal(await page.evaluate(query => { const el = document.elementFromPoint(195, 830); return Boolean(el.closest(`${query}.MuiModal-root`)) && el.classList.contains('MuiBackdrop-root') && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0.32)'; }, root), true, `${label}: the page shows under the scrim`);
    await shot(page, `phone-layer-${label.replace(/\s/g, '-')}`);
    await closesToTop(page, paper, () => page.keyboard.press('Escape'), `${label}, Escape`);
    await layerGone(page, root.slice(1));
    assert.equal(await focused(), 'h5-open-tasks', `${label}: the focus is back on its opener`);
    await page.evaluate(open);
    await settle(page);
    await closesToTop(page, paper, act(() => history.back()), `${label}, Back`);
    await layerGone(page, root.slice(1));
    if (close) {
      await page.evaluate(open);
      await settle(page);
      await closesToTop(page, paper, () => page.locator(close).tap(), `${label}, the close button`);
      await layerGone(page, root.slice(1));
    }
    await page.evaluate(open);
    await settle(page);
    await closesToTop(page, paper, () => page.touchscreen.tap(195, 830), `${label}, a tap beside it`);
    await layerGone(page, root.slice(1));
    await page.evaluate(open);
    await settle(page);
    const grip = await rect(page, `${paper} .h5-design-handle`);
    await finger.drag({ x: 150, y: grip.y + 5 }, { x: 150, y: 40 });
    await layerGone(page, root.slice(1));
  }
  // Another destination takes its place: the old one still goes up.
  await page.evaluate(() => window.H5UI.actions.openClipboard());
  await settle(page);
  await closesToTop(page, '#h5-clipboard-page .h5-layer', () => phoneGo(page, 'attention'), 'replaced by T-Attention', 3000);
  await settle(page);
  // T-Attention's search fills the screen: down and up, over the layer; Escape goes one step.
  const search = '#h5-attention-search-view .MuiDialog-container';
  await opensFromTop(page, search, () => page.locator('#h5-attention-search').tap(), 'search');
  await shot(page, 'phone-search');
  await closesToTop(page, search, () => page.keyboard.press('Escape'), 'search, Escape');
  await page.waitForFunction(() => !document.getElementById('h5-attention-search-view'));
  assert.equal(await openId(page), null);
  assert.equal(await page.evaluate(() => window.H5UI.get().attention.open), true, 'the layer under the search is still open');
  await page.keyboard.press('Escape');
  await layerGone(page, 'h5-attention-sheet');
  // The copy view keeps its text while it goes up.
  const copy = '#h5-copy .MuiDialog-container';
  await opensFromTop(page, copy, act(() => window.H5UI.set({ copyText: 'some text of the terminal' })), 'copy view');
  await shot(page, 'phone-copy');
  await closesToTop(page, copy, () => page.locator('#h5-copy-close').tap(), 'copy view');
  await page.waitForFunction(() => !document.getElementById('h5-copy'));
  await context.close();

  // With reduce motion both kinds are there at once and gone at once.
  const still = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true, reduced: true });
  for (const [label, moving, open] of [
    ['an app page', '#h5-clipboard-page .h5-layer', () => window.H5UI.actions.openClipboard()],
    ['the copy view', copy, () => window.H5UI.set({ copyText: 'text' })],
  ]) {
    for (const step of [() => still.page.evaluate(open), () => still.page.keyboard.press('Escape')]) {
      const frames = await travel(still.page, moving, step);
      // In its place or already gone (a full-screen dialog is put off the screen before it is removed): never on the way.
      assert.ok(frames.every(frame => frame.top === 0 || frame.top <= -743), `${label} with reduce motion never travels (${frames.map(frame => frame.top).join(' ')})`);
    }
  }
  await still.context.close();
}

// Prototypes and Mind maps have one frame on a computer: the same rectangle, title row and close button, at two sizes and across a resize, switching from the rail.
async function sameFrame(browser) {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    const { context, page } = await openPage(browser, { viewport });
    const before = await terminalBox(page);
    const frames = async () => {
      await page.locator('#h5-nav-protos').click();
      await page.locator('#h5-protos .h5-layer').waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.getElementById('h5-mindmap').hidden);
      await settle(page);
      const protos = { box: await layerPaper(page, 'h5-protos'), bar: (await rect(page, '#h5-protos .h5-layer-bar')).h, close: await rect(page, '#h5-protos-close') };
      await page.locator('#h5-nav-maps').click();
      await page.locator('#mm-close').waitFor({ state: 'visible' });
      await layerGone(page, 'h5-protos');
      await settle(page);
      const maps = { box: await rect(page, '#h5-mindmap'), bar: (await rect(page, '#h5-mindmap .mm-list .mm-top')).h, close: await rect(page, '#mm-close') };
      return { protos, maps };
    };
    const check = async (label, width, height) => {
      const { protos, maps } = await frames();
      assert.deepEqual(protos.box, { x: 48, y: 0, w: width - 48, h: height, right: width, bottom: height }, `${label}: Prototypes`);
      assert.deepEqual(maps.box, protos.box, `${label}: Mind maps has the same rectangle`);
      assert.equal(maps.bar, protos.bar, `${label}: the same title row height`);
      assert.deepEqual(maps.close, protos.close, `${label}: the close button in the same place`);
      assert.equal(await page.locator('#h5-columns-nav').evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.width / 2, r.height / 2)); }), true, `${label}: the rail is not covered`);
    };
    await check(`${viewport.width}x${viewport.height}`, viewport.width, viewport.height);
    await page.setViewportSize({ width: 1200, height: 700 });
    await page.waitForTimeout(200);
    assert.deepEqual(await rect(page, '#h5-mindmap'), { x: 48, y: 0, w: 1152, h: 700, right: 1200, bottom: 700 }, 'the open mind map follows the resize');
    await check('after a resize', 1200, 700);
    // The Listen mini bar (ListenDock.jsx sets this variable): both end above it.
    await page.evaluate(() => document.documentElement.style.setProperty('--h5-listen-bar', '64px'));
    assert.equal((await rect(page, '#h5-mindmap')).h, 636, 'the mind map ends above the Listen bar');
    await page.locator('#h5-nav-protos').click();
    await page.locator('#h5-protos .h5-layer').waitFor({ state: 'visible' });
    await settle(page);
    assert.equal((await layerPaper(page, 'h5-protos')).h, 636, 'and so does Prototypes');
    await page.evaluate(() => document.documentElement.style.removeProperty('--h5-listen-bar'));
    await page.keyboard.press('Escape');
    await layerGone(page, 'h5-protos');
    await page.setViewportSize(viewport);
    await page.waitForTimeout(400);
    assert.equal(await terminalBox(page), before, 'the terminal has its size again');
    await context.close();
  }
}

async function computer(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await page.locator('#h5-nav-protos').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-layers').count(), 0, 'no Layers button in the header');
  const before = await terminalBox(page);
  await shot(page, 'desk-closed');
  await page.locator('#h5-nav-protos').click();
  await page.locator('#h5-protos .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  let paper = await layerPaper(page, 'h5-protos');
  assert.deepEqual([paper.x, paper.y, paper.w, paper.h], [48, 0, 1392, 900], `Prototypes: the whole window right of the rail (${JSON.stringify(paper)})`);
  assert.equal(await page.locator('#h5-protos .h5-layer').evaluate(el => getComputedStyle(el).borderRadius), '0px', 'square corners');
  assert.equal(await page.locator('#h5-protos .h5-layer .h5-design-handle').count(), 0, 'no grip on a computer');
  assert.equal(await terminalBox(page), before, 'the terminal keeps its size');
  await shot(page, 'desk-protos');
  // The rail stays usable: Settings replaces the layer (one at a time).
  await page.locator('#h5-nav-settings').click();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#h5-protos .h5-layer'), null, { timeout: 4000 });
  assert.equal(await openId(page), 'settings');
  await settle(page);
  paper = await layerPaper(page, 'h5-settings');
  assert.deepEqual([paper.x, paper.y, paper.w, paper.h], [48, 0, 1392, 900], `Settings: the same panel (${JSON.stringify(paper)})`);
  assert.equal(await page.locator('#h5-settings .h5-settings-list').isVisible(), true);
  assert.equal(await page.locator('#h5-settings .h5-settings-body').isVisible(), true, 'two panes');
  await shot(page, 'desk-settings');
  await page.keyboard.press('Escape');
  await layerGone(page, 'h5-settings');
  // The pinned apps open from the rail and close with their button; Mind maps and Learn too.
  for (const [button, frame] of [['#h5-nav-learn', 'h5-learn'], ['#h5-nav-protos', 'h5-protos']]) {
    await page.locator(button).click();
    await page.locator(`#${frame} .h5-layer`).waitFor({ state: 'visible' });
    await settle(page);
    assert.equal((await layerPaper(page, frame)).w, 1392, `${frame}: the same panel`);
    await shot(page, `desk-${frame}`);
    await page.locator(button).click();
    await layerGone(page, frame);
  }
  await page.locator('#h5-nav-maps').click();
  await page.locator('#h5-mindmap').waitFor({ state: 'visible' });
  await settle(page);
  const map = await rect(page, '#h5-mindmap');
  assert.deepEqual([map.x, map.y, map.w, map.h], [48, 0, 1392, 900], `the mind map layer is the whole window right of the rail (${JSON.stringify(map)})`);
  await shot(page, 'desk-maps');
  await page.locator('#mm-close').click();
  await page.waitForFunction(() => document.getElementById('h5-mindmap').hidden, null, { timeout: 4000 });
  // The close button.
  await page.locator('#h5-nav-settings').click();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await page.locator('#h5-close-settings').click();
  await layerGone(page, 'h5-settings');
  assert.equal(await terminalBox(page), before);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    await phone(browser);
    await gripTouch(browser);
    await phoneEvery(browser);
    await computer(browser);
    await sameFrame(browser);
    assert.deepEqual(pageErrors, [], `no page errors: ${pageErrors.join('; ')}`);
    console.log('ok test-h5-top-layers-browser');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
