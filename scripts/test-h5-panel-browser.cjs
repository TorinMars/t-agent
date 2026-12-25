// The one panel of the wide layout (TopLayer.jsx, AppSheet.jsx, PanelPage.jsx, PanelPlate.jsx, panels.mjs), in real Chromium with every route mocked. See "The panel" in
// docs/design/page-navigation.md.
// - 1440x900 and 1280x640: every app (Settings, Learn, Mail, Usage time, Memories, Engine proxy, Private network, Shared clipboard, Prototypes, Mind maps, T-Attention, an
//   app's page) has the same rectangle, the title at the same place and the close button at the same place; the terminal keeps its size.
// - Changing from one app to another never shows the terminal; Escape, the close button and a second press on the rail's item close the panel and the focus goes back to
//   the terminal.
// - T-Attention: the rail opens the full panel; the badge and Ctrl+Shift+Y still open the Needs you sheet, and the two take turns.
// - 390x844: the phone keeps its own frames (a Settings sheet, a full-screen app dialog).
// H5_SHOT_DIR=<dir> saves a screenshot of every app at 1440x900 (panel-<app>.png).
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
    localStorage.setItem('h5-learn-voice', '0');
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
    if (p === '/api/mail/status') return json({ enabled: true, accounts: [{ id: 'a', label: 'Work' }] });
    if (p === '/api/mail/messages') return json({ messages: [], nextCursor: null, errors: [] });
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


// Every app: how it is opened and the title and close button of its frame. `rail`: the id of its item when the rail has one.
const APPS = [
  { key: 'settings', open: ['openSettings'], root: '#h5-settings', title: '#h5-settings-title', close: '#h5-close-settings' },
  { key: 'learn', open: ['openLearn'], root: '#h5-learn', title: '#h5-learn-title', close: '#h5-learn-close' },
  { key: 'mail', open: ['openMail'], root: '#h5-mail-page', title: '#h5-mail-title', close: '.h5-mail-close' },
  { key: 'usage-time', open: ['openUsageTime'], root: '#h5-usage-time-page', title: '.h5-app-sheet-title', close: '.h5-app-sheet-close' },
  { key: 'memories', open: ['openMemories'], root: '#h5-memories-page', title: '.h5-app-sheet-title', close: '.h5-app-sheet-close' },
  { key: 'engine-proxy', open: ['openEngineProxy'], root: '#h5-engine-proxy-page', title: '.h5-app-sheet-title', close: '.h5-app-sheet-close' },
  { key: 'mesh', open: ['openMesh'], root: '#h5-mesh-page', title: '.h5-app-sheet-title', close: '.h5-app-sheet-close' },
  { key: 'clipboard', open: ['openClipboard'], root: '#h5-clipboard-page', title: '.h5-app-sheet-title', close: '.h5-app-sheet-close' },
  { key: 'protos', open: ['openPrototypes'], root: '#h5-protos', title: '#h5-protos-title', close: '#h5-protos-close' },
  { key: 'maps', open: ['openMindmaps'], root: '#h5-mindmap', title: '.mm-list .mm-heading', close: '#mm-close' },
  { key: 'attention', open: ['openAttention'], root: '#h5-attention-sheet', title: '#h5-attention-title', close: '#h5-attention-close' },
  { key: 'browser', open: ['openSettings', 'app:browser'], root: '#h5-page-app-browser', title: '.h5-plugin-page-title', close: '#h5-page-app-browser .h5-plugin-page-close', back: '#h5-page-app-browser .h5-plugin-page-back' },
];
const byKey = key => APPS.find(app => app.key === key);
const openApp = (page, app) => page.evaluate(([name, arg]) => window.H5UI.actions[name](arg), app.open);
const panelNow = page => page.evaluate(() => { const s = window.H5UI.get(); return s.settingsOpen ? 'settings' : s.app ? s.app.id : s.attention && s.attention.open ? 'attention' : null; });
const settle = page => page.waitForTimeout(500);
const rect = (page, selector) => page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; });
const terminalSize = page => page.evaluate(() => { const r = document.querySelector('.xterm').getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; });
const inTerminal = page => page.evaluate(() => Boolean(document.activeElement && document.activeElement.classList.contains('xterm-helper-textarea')));
const paperOf = app => (app.key === 'maps' ? app.root : `${app.root} .h5-layer`);

async function measure(page, app) {
  await page.locator(app.title).first().waitFor({ state: 'visible' });
  await settle(page);
  const title = await rect(page, app.title);
  const close = await rect(page, app.close);
  return { paper: await rect(page, paperOf(app)), titleX: title.x, titleY: title.y + Math.round(title.h / 2), closeX: close.x + Math.round(close.w / 2), closeY: close.y + Math.round(close.h / 2) };
}

async function closeAll(page) {
  for (let i = 0; i < 4 && await panelNow(page); i += 1) { await page.keyboard.press('Escape'); await page.waitForTimeout(350); }
  assert.equal(await panelNow(page), null, 'Escape closes the panel');
  await settle(page);
}

// Samples each frame whether something of the panel covers the places of the terminal.
const startWatch = page => page.evaluate(() => {
  window.__gaps = [];
  window.__watching = true;
  const points = () => [[80, 80], [window.innerWidth / 2, window.innerHeight / 2], [window.innerWidth - 40, window.innerHeight - 40]];
  const tick = () => {
    if (!window.__watching) return;
    for (const [x, y] of points()) {
      const covered = document.elementsFromPoint(x, y).some(el => el.matches('.h5-layer, #h5-mindmap, #h5-panel-plate') && getComputedStyle(el).opacity !== '0');
      if (!covered && !document.querySelector('#h5-all-apps')) window.__gaps.push(`${Math.round(x)},${Math.round(y)} at ${Math.round(performance.now())} ${JSON.stringify(window.H5UI.get().app)}`);
    }
    requestAnimationFrame(tick);
  };
  tick();
});
const stopWatch = page => page.evaluate(() => { window.__watching = false; return window.__gaps; });

// Holds the page's zero-delay timers (the late half of the focus return, panels.mjs) until `releaseTimers`, so that it runs as late as a busy machine would run it.
const holdTimers = page => page.evaluate(() => {
  const real = window.setTimeout;
  const held = [];
  window.setTimeout = (run, ms, ...rest) => { if (ms) return real(run, ms, ...rest); held.push(run); return 0; };
  window.__release = () => { window.setTimeout = real; for (const run of held.splice(0)) real(run, 0); return new Promise(done => real(done, 20)); };
});
const releaseTimers = page => page.evaluate(() => window.__release());
const focused = page => page.evaluate(() => document.activeElement && document.activeElement.id);

// Every way to close, with a focus return that runs late: a rail button that gets the focus after the close keeps it, else the focus goes back to the page.
async function lateReturn(page, size) {
  const closers = {
    sessions: () => page.locator('#h5-nav-sessions').click(),
    again: id => page.locator(id).click(),
    close: (id, app) => page.locator(app.close).click(),
    escape: () => page.keyboard.press('Escape'),
  };
  for (const app of [{ key: 'settings', nav: '#h5-nav-settings', close: '#h5-close-settings' }, { key: 'attention', nav: '#h5-nav-attention', close: '#h5-attention-close' }, { key: 'maps', nav: '#h5-nav-maps', close: '#mm-close' }]) {
    for (const [how, close] of Object.entries(closers)) {
      for (const moves of [false, true]) {
        const label = `${size}: ${app.key} closed by ${how}${moves ? ', then the focus goes to the rail' : ''}`;
        await page.locator('.xterm').first().click();
        await page.locator(app.nav).click();
        await settle(page);
        await holdTimers(page);
        await close(app.nav, app);
        await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !window.H5UI.get().app && !window.H5UI.get().attention.open);
        if (moves) await page.locator('#h5-nav-sessions').focus();
        await releaseTimers(page);
        await settle(page);
        if (moves) {
          assert.equal(await focused(page), 'h5-nav-sessions', `${label}: it stays`);
          await page.keyboard.press('ArrowDown');
          assert.equal(await focused(page), 'h5-nav-attention', `${label}: the arrow key acts on the rail`);
        } else assert.ok(await inTerminal(page), `${label}: the focus is back in the terminal, not on ${await page.evaluate(() => (document.activeElement.outerHTML || "").slice(0, 200))}`);
      }
    }
  }
}

async function computer(browser, viewport, shots) {
  const { context, page } = await openPage(browser, { viewport });
  const size = `${viewport.width}x${viewport.height}`;
  await page.locator('.xterm').first().click();
  assert.ok(await inTerminal(page), 'the terminal has the focus');
  const terminal = await terminalSize(page);
  let first = null;
  for (const app of APPS) {
    await openApp(page, app);
    const got = await measure(page, app);
    if (shots && SHOTS) await page.screenshot({ path: path.join(SHOTS, `panel-${app.key}.png`) });
    assert.deepEqual(got.paper, { x: 48, y: 0, w: viewport.width - 48, h: viewport.height, right: viewport.width, bottom: viewport.height }, `${size} ${app.key}: the whole height and width right of the rail`);
    first = first || got;
    // A page over Settings has its way back before the title, so its title starts further right.
    if (app.back) assert.ok((await rect(page, app.back)).x < got.titleX, `${size} ${app.key}: the back arrow is before the title`);
    for (const key of app.back ? ['titleY', 'closeX', 'closeY'] : ['titleX', 'titleY', 'closeX', 'closeY']) assert.ok(Math.abs(got[key] - first[key]) <= 2, `${size} ${app.key}: ${key} is ${got[key]}, as ${first[key]} of Settings`);
    assert.equal(await terminalSize(page), terminal, `${size} ${app.key}: the terminal keeps its size`);
    await closeAll(page);
    assert.ok(await inTerminal(page), `${size} ${app.key}: the focus is back in the terminal`);
  }

  // One app after another, the panel staying: nothing of the terminal shows.
  await openApp(page, byKey('settings'));
  await settle(page);
  await startWatch(page);
  for (const key of ['learn', 'mail', 'usage-time', 'maps', 'protos', 'attention', 'memories', 'mesh', 'maps', 'clipboard', 'settings', 'attention', 'learn']) {
    await openApp(page, byKey(key));
    await page.waitForTimeout(350);
    assert.equal(await panelNow(page), key, `${size}: ${key} takes the place`);
  }
  // By the rail.
  for (const id of ['#h5-nav-maps', '#h5-nav-protos', '#h5-nav-attention', '#h5-nav-settings', '#h5-nav-learn']) {
    await page.locator(id).click();
    await page.waitForTimeout(350);
    assert.equal(await page.locator(id).getAttribute('aria-current'), 'page', `${size}: ${id} is current`);
  }
  assert.deepEqual(await stopWatch(page), [], `${size}: the terminal never shows between two apps`);
  assert.equal(await terminalSize(page), terminal, `${size}: the terminal keeps its size over the changes`);
  await closeAll(page);
  assert.ok(await inTerminal(page), `${size}: after many changes the focus is back in the terminal`);

  // A second press on the current app's item closes it, for every item of the rail.
  for (const id of await page.locator('#h5-columns-nav [data-view]').evaluateAll(nodes => nodes.map(node => node.id).filter(id => !['h5-nav-sessions', 'h5-nav-apps'].includes(id)))) {
    await page.locator(`#${id}`).click();
    await settle(page);
    assert.notEqual(await panelNow(page), null, `${size}: ${id} opens`);
    await page.locator(`#${id}`).click();
    await settle(page);
    assert.equal(await panelNow(page), null, `${size}: ${id} pressed again closes`);
    assert.ok(await inTerminal(page), `${size}: ${id}: the focus is back in the terminal`);
  }
  // The close button, and Sessions.
  await page.locator('#h5-nav-attention').click();
  await page.locator('#h5-attention-close').click();
  await settle(page);
  assert.equal(await panelNow(page), null);
  await page.locator('#h5-nav-attention').click();
  await settle(page);
  await page.locator('#h5-nav-sessions').click();
  await settle(page);
  assert.equal(await panelNow(page), null, `${size}: Sessions closes T-Attention`);

  if (shots) await lateReturn(page, size); // the focus rule does not depend on the size: once

  // The Needs you sheet keeps its shortcut and takes turns with the panel.
  await page.locator('#h5-nav-attention').click();
  await settle(page);
  await page.keyboard.press(await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta+Shift+Y' : 'Control+Shift+Y');
  await page.locator('#h5-needs-sheet .h5-needs-panel').waitFor({ state: 'visible' });
  await settle(page);
  assert.equal(await panelNow(page), null, `${size}: the sheet closed T-Attention`);
  assert.equal((await rect(page, '#h5-needs-sheet .h5-needs-panel')).right, viewport.width, 'the small sheet is at the right');
  if (shots && SHOTS) await page.screenshot({ path: path.join(SHOTS, 'panel-attention-small.png') });
  await page.keyboard.press('Escape');
  await settle(page);
  assert.equal(await page.evaluate(() => window.H5UI.get().needsOpen), false);
  await context.close();
}

// The panel's motion on a computer: it comes down from the top and goes back up, only its transform changing ("The panel" in
// docs/design/page-navigation.md). With reduced motion both are immediate.
// Records each frame: where the plate, the Drawers' papers and the mind map are drawn, and how opaque.
const watchMotion = page => page.evaluate(() => {
  window.__frames = [];
  window.__animated = new Set();
  window.__watching = true;
  const tick = () => {
    if (!window.__watching) return;
    const frame = {};
    const parts = [['plate', document.querySelector('#h5-panel-plate')], ['map', document.querySelector('#h5-mindmap:not([hidden])')],
      ...[...document.querySelectorAll('.h5-layer')].map(el => [el.closest('.MuiModal-root').id, el])];
    for (const [name, el] of parts) {
      if (!el || getComputedStyle(el).visibility === 'hidden') continue;
      let opacity = 1;
      for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      const r = el.getBoundingClientRect();
      frame[name] = { opacity, x: Math.round(r.x), y: Math.round(r.y), h: Math.round(r.height) };
      for (const animation of el.getAnimations()) for (const key of animation.effect.getKeyframes()) for (const property of Object.keys(key)) {
        if (!['offset', 'computedOffset', 'easing', 'composite'].includes(property)) window.__animated.add(property);
      }
    }
    window.__frames.push(frame);
    requestAnimationFrame(tick);
  };
  tick();
});
const seenFrames = page => page.evaluate(() => { window.__watching = false; return { frames: window.__frames, animated: [...window.__animated] }; });
const ys = (frames, name) => frames.filter(frame => frame[name]).map(frame => frame[name].y);
const travelling = (list, height) => list.filter(y => y < -2 && y > -height + 2);
const monotonic = (list, direction) => list.every((y, i) => i === 0 || (y - list[i - 1]) * direction >= -1);
const paperName = app => (app.key === 'maps' ? 'map' : app.root.slice(1));

async function motion(browser, reducedMotion) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  if (reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const key of ['settings', 'settings', 'mail', 'mail', 'attention', 'maps', 'maps']) {
    const app = byKey(key);
    const part = paperName(app);
    for (const [step, act] of [['open', () => openApp(page, app)], ['close', () => page.locator(app.close).click()]]) {
      const label = `${reducedMotion ? 'reduced: ' : ''}${key} ${step}`;
      await watchMotion(page);
      await act();
      if (step === 'open') await page.locator(app.title).first().waitFor({ state: 'visible' });
      await settle(page);
      const { frames, animated } = await seenFrames(page);
      for (const frame of frames) for (const [name, at] of Object.entries(frame)) {
        assert.equal(at.x, 48, `${label}: ${name} never leaves the right of the rail`);
        assert.equal(at.opacity, 1, `${label}: ${name} does not fade`);
      }
      // An opening is seen on the paper, or on the plate when the screen's code came after the plate had arrived.
      const moved = [...travelling(ys(frames, part), 900), ...(step === 'open' ? travelling(ys(frames, 'plate'), 900) : [])];
      if (reducedMotion) {
        assert.equal(frames.flatMap(Object.values).filter(at => at.y !== 0).length, 0, `${label}: immediate`);
      } else {
        assert.ok(moved.length > 0, `${label}: it is seen to slide (${JSON.stringify(ys(frames, part).slice(0, 20))})`);
        assert.deepEqual(animated, ['transform'], `${label}: only the transform is animated`);
        for (const name of step === 'open' ? [part, 'plate'] : [part]) assert.ok(monotonic(ys(frames, name), step === 'open' ? 1 : -1), `${label}: ${name}: one way, once (${JSON.stringify(ys(frames, name))})`);
      }
      if (step === 'close') assert.equal(ys(frames, 'plate').filter(y => y !== 0).length, 0, `${label}: the plate goes at once`);
      assert.equal(Boolean(frames.at(-1)[part]), step === 'open', `${label}: where it ends`);
      if (step === 'open') assert.equal(frames.at(-1)[part].y, 0, `${label}: at its place`);
    }
  }
  if (!reducedMotion) {
    // The shadow under the lower edge, clipped to the panel's rectangle.
    await openApp(page, byKey('settings'));
    await settle(page);
    assert.notEqual(await page.locator('#h5-settings .h5-layer').evaluate(el => getComputedStyle(el).boxShadow), 'none', 'the paper has its shadow');
    assert.equal(await page.locator('#h5-settings').evaluate(el => getComputedStyle(el).overflow), 'hidden', 'nothing is drawn outside the rectangle');
    // Closed while it comes down and opened while it goes up: it turns from where it is.
    await closeAll(page);
    await watchMotion(page);
    await openApp(page, byKey('settings'));
    await page.waitForTimeout(80);
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForTimeout(60);
    await openApp(page, byKey('settings'));
    await settle(page);
    const turned = ys((await seenFrames(page)).frames, 'h5-settings');
    assert.ok(turned.every((y, i) => i === 0 || Math.abs(y - turned[i - 1]) < 500), `no jump (${JSON.stringify(turned)})`);
    assert.equal(turned.at(-1), 0);
  }
  await closeAll(page);
  await context.close();
}

// One panel taking another's place slides down over it; the old one stays still until it has arrived. A page over Settings slides down and goes back up.
async function switching(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await openApp(page, byKey('settings'));
  await page.locator('#h5-settings-title').waitFor({ state: 'visible' });
  await settle(page);
  for (const [from, to] of [['settings', 'mail'], ['mail', 'maps'], ['maps', 'settings'], ['settings', 'attention'], ['attention', 'learn'], ['learn', 'settings']]) {
    const old = paperName(byKey(from));
    const next = paperName(byKey(to));
    await watchMotion(page);
    await openApp(page, byKey(to));
    await page.locator(byKey(to).title).first().waitFor({ state: 'visible' });
    await settle(page);
    const { frames } = await seenFrames(page);
    const label = `${from} to ${to}`;
    assert.ok(travelling(ys(frames, next), 900).length > 0, `${label}: the new one slides (${JSON.stringify(ys(frames, next).slice(0, 20))})`);
    assert.equal(ys(frames, old).filter(y => y !== 0).length, 0, `${label}: the old one stays still`);
    for (const frame of frames) {
      if (!frame[next] || frame[next].y !== 0) assert.ok(frame[old] || !frame[next], `${label}: the old one is there until the new one has arrived (${JSON.stringify(frame)})`);
      assert.deepEqual([frame.plate?.y, frame.plate?.opacity], [0, 1], `${label}: the plate stays`);
    }
    assert.equal(Boolean(frames.at(-1)[old]), false, `${label}: the old one is gone`);
  }
  // A page over Settings.
  const page2 = byKey('browser');
  for (const [step, act] of [['open', () => page.evaluate(() => window.H5UI.actions.openSettings('app:browser'))], ['back', () => page.locator(page2.back).click()]]) {
    await watchMotion(page);
    await act();
    await settle(page);
    const { frames } = await seenFrames(page);
    const list = ys(frames, page2.root.slice(1));
    assert.ok(travelling(list, 900).length > 0, `a page over Settings, ${step}: it slides (${JSON.stringify(list.slice(0, 20))})`);
    assert.ok(monotonic(list, step === 'open' ? 1 : -1), `a page over Settings, ${step}: one way`);
    assert.equal(ys(frames, 'h5-settings').filter(y => y !== 0).length, 0, `a page over Settings, ${step}: Settings stays`);
    assert.equal(await page.locator(page2.root).count(), step === 'open' ? 1 : 0);
  }
  // Closed with the page open: the page goes up with Settings.
  await page.evaluate(() => window.H5UI.actions.openSettings('app:browser'));
  await settle(page);
  await watchMotion(page);
  await page.locator(page2.close).click();
  await settle(page);
  const { frames } = await seenFrames(page);
  assert.ok(travelling(ys(frames, page2.root.slice(1)), 900).length > 0, 'the page is seen to go up when Settings closes');
  // The command bar comes down from the top edge and goes back up, without fading.
  for (const [step, act] of [['open', 'openCommandBar'], ['close', 'closeCommandBar']]) {
    const seen = await page.evaluate(name => new Promise(done => {
      const list = [];
      const until = performance.now() + 600;
      const tick = () => {
        const el = document.querySelector('.h5-command-paper');
        if (el) list.push({ y: Math.round(el.getBoundingClientRect().y), opacity: Number(getComputedStyle(el.parentElement).opacity) * Number(getComputedStyle(el).opacity) });
        if (performance.now() < until) requestAnimationFrame(tick);
        else done(list);
      };
      window.H5UI.actions[name]();
      tick();
    }), act);
    assert.ok(seen.some(at => at.y < 0), `command bar ${step}: it comes from above the window (${JSON.stringify(seen.slice(0, 10))})`);
    assert.ok(seen.every(at => at.opacity === 1), `command bar ${step}: no fade`);
  }
  await context.close();
}

// A screen whose code arrives late: the opening is still one slide. Within the plate's slide the paper joins it; after it, the paper is there in place.
async function lateChunk(browser, delay) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  let held = 0;
  await page.route(`${ORIGIN}/js/chunks/**`, async route => { held += 1; await new Promise(done => setTimeout(done, delay)); await route.fallback(); });
  await watchMotion(page);
  await openApp(page, byKey('mesh'));
  await page.locator('#h5-mesh-page .h5-app-sheet-title').waitFor({ state: 'visible' });
  await settle(page);
  const { frames } = await seenFrames(page);
  const label = `chunk ${delay}ms late`;
  assert.ok(held > 0, `${label}: the screen's code was still to come`);
  const plate = ys(frames, 'plate');
  assert.ok(travelling(plate, 900).length > 0 && monotonic(plate, 1), `${label}: the plate slides once (${JSON.stringify(plate)})`);
  const both = frames.filter(frame => frame.plate && frame['h5-mesh-page']);
  assert.ok(both.length > 0);
  for (const frame of both) assert.ok(Math.abs(frame.plate.y - frame['h5-mesh-page'].y) <= 2, `${label}: the paper is where the plate is (${JSON.stringify(frame)})`);
  await context.close();
}

async function phone(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  await openApp(page, byKey('settings'));
  await settle(page);
  const sheet = await rect(page, '#h5-settings .h5-layer');
  assert.ok(sheet.h < 844 && sheet.h > 600 && sheet.w === 390, `the phone keeps its sheet (${JSON.stringify(sheet)})`);
  await closeAll(page);
  await openApp(page, byKey('usage-time'));
  await page.locator('#h5-usage-time-page .h5-layer').waitFor({ state: 'visible' });
  await settle(page);
  const usage = await rect(page, '#h5-usage-time-page .h5-layer');
  assert.ok(usage.h < 844 && usage.h > 600 && usage.w === 390, `an app page is the phone's layer too (${JSON.stringify(usage)})`);
  await closeAll(page);
  await openApp(page, byKey('attention'));
  // T-Attention is a destination's page: the menu button in place of a close button, and the drawer's Sessions leads out of it.
  await page.locator('#h5-attention-sheet #h5-attention-menu').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-attention-close').count(), 0, 'no close button on a phone');
  assert.equal(await page.locator('#h5-panel-plate').count(), 0, 'no plate on a phone');
  await settle(page);
  await page.locator('#h5-attention-menu').tap();
  await page.locator('#h5-drawer-rail .h5-nav-item[data-view="sessions"]').tap();
  await page.locator('#h5-attention-sheet').waitFor({ state: 'detached' });
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await computer(browser, { width: 1440, height: 900 }, true);
    await computer(browser, { width: 1280, height: 640 }, false);
    await motion(browser, false);
    await motion(browser, true);
    await switching(browser);
    for (const delay of [60, 700]) await lateChunk(browser, delay);
    await phone(browser);
    assert.deepEqual(pageErrors, []);
    console.log('h5 panel: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
