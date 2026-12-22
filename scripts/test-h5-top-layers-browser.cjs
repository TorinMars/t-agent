// The top layers (TopLayer.jsx, LayerLauncher.jsx, LayerPullTab.jsx, MindmapLayer.jsx), in real Chromium with every route mocked. See "The layers" in docs/design/page-navigation.md.
// Settings, Prototypes, Mind maps and Learn are layers pulled down from the top over the session page; Sessions and Attention stay pages.
// - 390x844 (touch): the header's Layers button and the pull tab; the launcher with the four layers; each layer open from it as an 88dvh sheet from the top with a title row, a close button and
//   a grip, over a scrim, ending above the bottom navigation (which stays usable); the terminal keeps its size and the draft its text; a sub-page (a Settings group) slides in inside the layer and
//   Escape and the history's back close it first, then the layer; the close button, a tap beside it, Escape and a swipe up on the grip close it; the bar's Settings and a pinned app open the layer
//   and a second tap closes it; one layer at a time; the pull tab opens the layer used last.
// - 1440x900: Settings and Learn as a sheet at most 840px wide, centred right of the rail, with no grip; the rail stays usable and opens or replaces a layer; Settings keeps its two panes.
//   Prototypes and Mind maps (its own frame, MindmapLayer.jsx) are the exception: the whole height and width right of the rail, the same rectangle, also at 1024x768 and after a resize.
// H5_SHOT_DIR=<dir> saves screenshots of both sizes.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }] };
const PROTOS = [{ id: 'pr-aaaaaaaaaa', title: 'Checkout', device: 'phone', version: 1, updatedAt: new Date().toISOString(), screens: 2, comments: { open: 0 }, createdBy: null }];

async function openPage(browser, { viewport, touch = false }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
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
    if (p === '/api/attention' && method === 'GET') return json({ items: [], host: 'T01' });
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
  const send = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  };
  return {
    async drag(from, to, { steps = 10, gap = 16 } = {}) {
      await send('touchStart', from.x, from.y);
      for (let i = 1; i <= steps; i += 1) { await send('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); await page.waitForTimeout(gap); }
      await send('touchEnd');
    },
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
  await page.locator('#h5-layers').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-pull-tab').isVisible(), true, 'the pull tab hangs under the header');
  const tab = await rect(page, '#h5-pull-tab');
  const head = await rect(page, '.h5-header');
  assert.ok(Math.abs(tab.y - head.bottom) <= 1 && tab.w === 56 && tab.h === 24, `a 56x24 tab under the header (${JSON.stringify(tab)} / ${head.bottom})`);
  assert.equal(await page.locator('#h5-layers').evaluate(el => el.getAttribute('aria-label')), 'Layers');
  const before = await terminalBox(page);
  await shot(page, 'phone-closed');

  // The launcher: the four layers in order.
  await page.locator('#h5-layers').tap();
  await page.locator('#h5-layers-launcher .h5-layer-tile').first().waitFor({ state: 'visible' });
  await settle(page);
  assert.deepEqual(await page.locator('#h5-layers-launcher .h5-layer-tile').evaluateAll(list => list.map(el => el.dataset.layer)), ['settings', 'protos', 'maps', 'learn']);
  await shot(page, 'phone-launcher');
  await page.locator('#h5-layers-close').tap();
  await layerGone(page, 'h5-layers-launcher');

  // Each layer from the launcher: an 88dvh sheet from the top, over a scrim, ending above the bar; the terminal keeps its size.
  const draft = page.locator('#h5-draft, textarea').first();
  for (const [id, frame] of [['settings', 'h5-settings'], ['protos', 'h5-protos'], ['learn', 'h5-learn']]) {
    if (process.env.TL_TRACE) console.log('step', id);
    await page.locator('#h5-layers').tap();
    await page.locator(`#h5-layer-${id}`).tap();
    await page.locator(`#${frame} .h5-layer`).waitFor({ state: 'visible' });
    await settle(page);
    const paper = await layerPaper(page, frame);
    const bar = await rect(page, '#h5-bnav');
    assert.ok(paper.y === 0 && paper.w === 390 && Math.abs(paper.h - Math.round(844 * 0.88)) <= 2, `${id}: 88dvh from the top (${JSON.stringify(paper)})`);
    assert.ok(paper.bottom < bar.y, `${id}: ends above the bar`);
    assert.equal(await openId(page), id);
    assert.equal(await page.locator(`#${frame} .h5-layer-bar #${frame}-title, #${frame}-title`).first().isVisible(), true, `${id}: a title`);
    assert.equal(await terminalBox(page), before, `${id}: the terminal keeps its size`);
    await shot(page, `phone-${id}`);
    await page.locator(`#${id === 'settings' ? 'h5-close-settings' : `${frame}-close`}`).tap();
    await layerGone(page, frame);
    assert.equal(await openId(page), null);
  }
  // Mind maps (the plain element with the scrim and the grip of MindmapLayer.jsx).
  await page.locator('#h5-layers').tap();
  await page.locator('#h5-layer-maps').tap();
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
  await page.locator('#h5-bnav-settings').tap();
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
  await page.locator('#h5-bnav-settings').tap();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  const strip = Math.round((await layerPaper(page, 'h5-settings')).bottom + 8);
  await page.touchscreen.tap(195, strip);
  await layerGone(page, 'h5-settings');
  await page.locator('#h5-bnav-settings').tap();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await page.keyboard.press('Escape');
  await layerGone(page, 'h5-settings');

  // A swipe up on the header of the layer closes it.
  await page.locator('#h5-bnav-settings').tap();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await finger.drag({ x: 150, y: 400 }, { x: 150, y: 60 }); // inside the list: the content scrolls, the layer stays
  assert.equal(await openId(page), 'settings');
  const paper2 = await layerPaper(page, 'h5-settings');
  await finger.drag({ x: 150, y: paper2.bottom - 10 }, { x: 150, y: 40 }); // the grip
  await layerGone(page, 'h5-settings');

  // The bar: Settings and the pinned Learn open their layers, a second tap closes; one layer at a time.
  await page.locator('#h5-bnav-learn').tap();
  await page.locator('#h5-learn .h5-layer').waitFor({ state: 'visible' });
  assert.equal(await openId(page), 'learn');
  await page.locator('#h5-bnav-settings').tap();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  assert.equal(await openId(page), 'settings');
  await page.waitForFunction(() => !document.querySelector('#h5-learn .h5-layer'), null, { timeout: 4000 });
  await page.locator('#h5-bnav-settings').tap();
  await layerGone(page, 'h5-settings');
  assert.equal(await openId(page), null, 'a second tap on the open layer closed it');
  // Sessions closes a layer.
  await page.locator('#h5-bnav-learn').tap();
  await page.locator('#h5-learn .h5-layer').waitFor({ state: 'visible' });
  await page.locator('#h5-bnav-sessions').tap();
  await layerGone(page, 'h5-learn');

  // The pull tab: a tap opens the launcher (nothing used before it... Learn was used last, so a pull opens Learn).
  await finger.drag({ x: 195, y: tab.y + 12 }, { x: 195, y: tab.y + 110 });
  await page.locator('#h5-learn .h5-layer').waitFor({ state: 'visible' });
  assert.equal(await openId(page), 'learn', 'the pull tab opens the layer used last');
  await page.keyboard.press('Escape');
  await layerGone(page, 'h5-learn');
  assert.equal(await terminalBox(page), before, 'the terminal never changed size');
  await context.close();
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
      assert.deepEqual(protos.box, { x: 72, y: 0, w: width - 72, h: height, right: width, bottom: height }, `${label}: Prototypes`);
      assert.deepEqual(maps.box, protos.box, `${label}: Mind maps has the same rectangle`);
      assert.equal(maps.bar, protos.bar, `${label}: the same title row height`);
      assert.deepEqual(maps.close, protos.close, `${label}: the close button in the same place`);
      assert.equal(await page.locator('#h5-columns-nav').evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.width / 2, r.height / 2)); }), true, `${label}: the rail is not covered`);
    };
    await check(`${viewport.width}x${viewport.height}`, viewport.width, viewport.height);
    await page.setViewportSize({ width: 1200, height: 700 });
    await page.waitForTimeout(200);
    assert.deepEqual(await rect(page, '#h5-mindmap'), { x: 72, y: 0, w: 1128, h: 700, right: 1200, bottom: 700 }, 'the open mind map follows the resize');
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
  await page.locator('#h5-layers').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-pull-tab').count(), 0, 'no pull tab with a mouse');
  const before = await terminalBox(page);
  await shot(page, 'desk-closed');
  await page.locator('#h5-layers').click();
  await page.locator('#h5-layers-launcher .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await shot(page, 'desk-launcher');
  await page.locator('#h5-layer-protos').click();
  await page.locator('#h5-protos .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  let paper = await layerPaper(page, 'h5-protos');
  assert.deepEqual([paper.x, paper.y, paper.w, paper.h], [72, 0, 1368, 900], `Prototypes: the whole window right of the rail (${JSON.stringify(paper)})`);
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
  assert.ok(paper.w <= 840 && paper.w >= 800 && paper.x >= 72 && Math.abs((paper.x + paper.right) / 2 - (72 + 1440) / 2) <= 2 && paper.h === Math.round(900 * 0.88), `Settings: unchanged, centred right of the rail (${JSON.stringify(paper)})`);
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
    if (frame === 'h5-learn') assert.equal((await layerPaper(page, frame)).w, 840, 'Learn keeps its width');
    await shot(page, `desk-${frame}`);
    await page.locator(button).click();
    await layerGone(page, frame);
  }
  await page.locator('#h5-nav-maps').click();
  await page.locator('#h5-mindmap').waitFor({ state: 'visible' });
  await settle(page);
  const map = await rect(page, '#h5-mindmap');
  assert.deepEqual([map.x, map.y, map.w, map.h], [72, 0, 1368, 900], `the mind map layer is the whole window right of the rail (${JSON.stringify(map)})`);
  await shot(page, 'desk-maps');
  await page.locator('#mm-close').click();
  await page.waitForFunction(() => document.getElementById('h5-mindmap').hidden, null, { timeout: 4000 });
  // The close button and a click beside the sheet.
  await page.locator('#h5-nav-settings').click();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await page.locator('#h5-close-settings').click();
  await layerGone(page, 'h5-settings');
  await page.locator('#h5-nav-settings').click();
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  await page.mouse.click(1420, 450);
  await layerGone(page, 'h5-settings');
  assert.equal(await terminalBox(page), before);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    await phone(browser);
    await computer(browser);
    await sameFrame(browser);
    assert.deepEqual(pageErrors, [], `no page errors: ${pageErrors.join('; ')}`);
    console.log('ok test-h5-top-layers-browser');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
