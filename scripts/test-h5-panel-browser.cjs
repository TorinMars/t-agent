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
// A moment for what follows a change, then until no panel of the page is on its way (a loaded machine takes longer than any fixed time).
const settle = async page => { await page.waitForTimeout(500); await page.waitForFunction(() => !document.getAnimations().some(a => a.playState === 'running' && String(a.id).startsWith('h5-motion:panel'))); };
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
// docs/design/page-navigation.md). Nothing here samples a moving panel at a moment in time: the page records every animation it starts, every CSS
// transition and every part taken away, in order; and where a state in the middle is looked at, the animations are held (paused) until it has been.
const recordMotion = page => page.evaluate(() => {
  const nameOf = el => {
    if (el.id === 'h5-panel-plate') return 'plate';
    if (el.id === 'h5-mindmap') return 'map';
    if (el.classList && el.classList.contains('h5-layer')) return el.closest('.MuiModal-root').id;
    if (el.matches && el.matches('#h5-command-bar .MuiDialog-container, .h5-command-paper')) return 'command'; // not the scrim behind it, which fades
    return null;
  };
  window.__log = [];
  window.__held = null;
  if (window.__recording) return;
  window.__recording = true;
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const animation = animate.call(this, frames, options);
    const name = nameOf(this);
    if (!name) return animation;
    const entry = { type: 'animate', name, from: frames[0].transform, to: frames.at(-1).transform, properties: [...new Set(frames.flatMap(Object.keys))] };
    window.__log.push(entry);
    animation.addEventListener('finish', () => window.__log.push({ type: 'finish', name }));
    if (window.__held) { animation.pause(); window.__held.push({ name, animation }); }
    return animation;
  };
  for (const type of ['transitionrun', 'transitionend']) document.addEventListener(type, event => {
    const name = nameOf(event.target);
    if (name) window.__log.push({ type, name, property: event.propertyName });
  }, true);
  // A part is gone when it leaves the page or is hidden (the plate is remembered by its id).
  const shown = new Map();
  const look = () => {
    const now = new Map();
    for (const el of document.querySelectorAll('#h5-panel-plate, .h5-layer, #h5-mindmap:not([hidden])')) if (el.style.visibility !== 'hidden') now.set(el, nameOf(el));
    for (const [el, name] of shown) if (!now.has(el)) window.__log.push({ type: 'gone', name });
    shown.clear();
    for (const [el, name] of now) shown.set(el, name);
  };
  new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'hidden'] });
  look();
});
const clearLog = page => page.evaluate(() => { window.__log = []; });
const logged = page => page.evaluate(() => window.__log);
const holdMotion = page => page.evaluate(() => { window.__held = []; });
const releaseMotion = page => page.evaluate(() => { const held = window.__held || []; window.__held = null; for (const { animation } of held) if (animation.playState === 'paused') animation.play(); });
const animations = (log, name) => log.filter(entry => entry.type === 'animate' && entry.name === name);
const indexOf = (log, type, name) => log.findIndex(entry => entry.type === type && entry.name === name);
const ABOVE = 'translateY(-100%)';
const paperName = app => (app.key === 'maps' ? 'map' : app.root.slice(1));
const onlyTransform = (log, label) => {
  for (const entry of log) {
    if (entry.type === 'animate' && entry.name !== 'command') assert.deepEqual(entry.properties, ['transform'], `${label}: ${entry.name} animates its transform only`);
    if (entry.type === 'transitionrun') assert.notEqual(entry.property, 'opacity', `${label}: ${entry.name} does not fade`);
  }
};
const open = (page, name) => page.locator(name === 'map' ? '#h5-mindmap' : `#${name} .h5-layer`);

async function motion(browser, reducedMotion) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  if (reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  await recordMotion(page);
  // Every app of the panel (a page over Settings has its own check in `switching`), the first opening with its code still to be read and some again after.
  for (const key of [...APPS.filter(entry => !entry.back).map(entry => entry.key), 'settings', 'mail', 'maps']) {
    const app = byKey(key);
    const part = paperName(app);
    for (const [step, act] of [['open', () => openApp(page, app)], ['close', () => page.locator(app.close).click()]]) {
      const label = `${reducedMotion ? 'reduced: ' : ''}${key} ${step}`;
      await clearLog(page);
      await act();
      if (step === 'open') await page.locator(app.title).first().waitFor({ state: 'visible' });
      else await open(page, part).waitFor({ state: 'hidden' });
      await settle(page);
      const log = await logged(page);
      onlyTransform(log, label);
      const moved = [...animations(log, part), ...animations(log, 'plate')];
      if (reducedMotion) assert.equal(moved.length, 0, `${label}: immediate`);
      else if (step === 'open') {
        // Seen once: the plate's slide, and the paper's own only as part of it (or its own slide from the top), never a second one.
        assert.ok(moved.length > 0, `${label}: it is seen to slide`);
        for (const name of ['plate', part]) assert.ok(animations(log, name).length <= 1, `${label}: ${name} slides once at most`);
        for (const entry of moved) assert.deepEqual([entry.from, entry.to], [ABOVE, 'none'], `${label}: ${entry.name} comes from above the window`);
      } else {
        assert.deepEqual(animations(log, part).map(entry => [entry.from, entry.to]), [['none', ABOVE]], `${label}: the panel goes back up`);
        assert.equal(animations(log, 'plate').length, 0, `${label}: the plate does not travel`);
        assert.ok(indexOf(log, 'gone', 'plate') >= 0 && indexOf(log, 'gone', 'plate') < indexOf(log, 'finish', part), `${label}: the plate goes at once`);
      }
      if (step === 'open') assert.deepEqual(await rect(page, key === 'maps' ? '#h5-mindmap' : `${app.root} .h5-layer`).then(r => [r.x, r.y]), [48, 0], `${label}: at its place`);
    }
  }
  if (!reducedMotion) {
    // The shadow under the lower edge, clipped to the panel's rectangle.
    await openApp(page, byKey('settings'));
    await settle(page);
    assert.notEqual(await page.locator('#h5-settings .h5-layer').evaluate(el => getComputedStyle(el).boxShadow), 'none', 'the paper has its shadow');
    assert.equal(await page.locator('#h5-settings').evaluate(el => getComputedStyle(el).overflow), 'hidden', 'nothing is drawn outside the rectangle');
    // Closed while it comes down, and opened again while it goes up: it turns from where it is.
    await closeAll(page);
    await open(page, 'h5-settings').waitFor({ state: 'hidden' });
    await clearLog(page);
    await holdMotion(page);
    await openApp(page, byKey('settings'));
    await page.waitForFunction(() => window.__held.some(entry => entry.name === 'h5-settings' || entry.name === 'plate'));
    await page.locator('#h5-settings-title').waitFor({ state: 'attached' });
    await page.waitForFunction(() => window.__held.some(entry => entry.name === 'h5-settings'));
    for (const [step, act] of [['closed on its way down', 'closeSettings'], ['opened on its way up', 'openSettings']]) {
      await page.evaluate(() => { for (const { animation } of window.__held) if (animation.playState === 'paused') animation.currentTime = 80; });
      const count = animations(await logged(page), 'h5-settings').length;
      await page.evaluate(name => window.H5UI.actions[name](), act);
      await page.waitForFunction(n => window.__log.filter(entry => entry.type === 'animate' && entry.name === 'h5-settings').length > n, count);
      const turn = animations(await logged(page), 'h5-settings').at(-1);
      assert.match(turn.from, /^matrix/, `${step}: it starts where it is seen (${JSON.stringify(turn)})`);
    }
    await releaseMotion(page);
    await settle(page);
  }
  await closeAll(page);
  await context.close();
}

// One panel taking another's place slides down over it; the old one stays still until it has arrived, and the focus is in the new one as it comes. A page
// over Settings slides down and goes back up.
async function switching(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await openApp(page, byKey('settings'));
  await page.locator('#h5-settings-title').waitFor({ state: 'visible' });
  await settle(page);
  await recordMotion(page);
  for (const [from, to] of [['settings', 'mail'], ['mail', 'maps'], ['maps', 'settings'], ['settings', 'attention'], ['attention', 'learn'], ['learn', 'settings']]) {
    const old = paperName(byKey(from));
    const next = paperName(byKey(to));
    const label = `${from} to ${to}`;
    await clearLog(page);
    await holdMotion(page);
    await openApp(page, byKey(to));
    await page.waitForFunction(name => window.__held.some(entry => entry.name === name), next);
    // In the middle of the change: the old one is still there, unmoved and inert, over the plate.
    assert.equal(await open(page, old).count(), 1, `${label}: the old one is there while the new one comes`);
    assert.ok(await open(page, old).evaluate(el => Boolean(el.closest('[inert]'))), `${label}: the old one is inert`);
    assert.equal(await page.locator('#h5-panel-plate').count(), 1, `${label}: the plate stays`);
    if (next !== 'map') assert.ok(await open(page, next).evaluate(el => el.closest('.MuiModal-root').contains(document.activeElement)), `${label}: the focus is in the new one as it comes down`);
    let log = await logged(page);
    assert.deepEqual(animations(log, next).map(entry => [entry.from, entry.to]), [[ABOVE, 'none']], `${label}: the new one slides down`);
    await releaseMotion(page);
    await page.waitForFunction(name => window.__log.some(entry => entry.type === 'gone' && entry.name === name), old);
    log = await logged(page);
    onlyTransform(log, label);
    assert.equal(animations(log, old).length, 0, `${label}: the old one stays still`);
    assert.equal(animations(log, 'plate').length, 0, `${label}: the plate stays still`);
    assert.equal(indexOf(log, 'gone', 'plate'), -1, `${label}: the plate stays`);
    assert.ok(indexOf(log, 'finish', next) >= 0 && indexOf(log, 'finish', next) < indexOf(log, 'gone', old), `${label}: the old one is taken away after the new one has arrived (${JSON.stringify(log)})`);
    await settle(page);
  }
  // A page over Settings.
  const page2 = byKey('browser');
  const name = page2.root.slice(1);
  for (const [step, act, ends] of [['open', () => page.evaluate(() => window.H5UI.actions.openSettings('app:browser')), [ABOVE, 'none']], ['back', () => page.locator(page2.back).click(), ['none', ABOVE]]]) {
    await clearLog(page);
    await act();
    await page.locator(page2.root).waitFor({ state: step === 'open' ? 'attached' : 'detached' });
    await settle(page);
    const log = await logged(page);
    assert.deepEqual(animations(log, name).map(entry => [entry.from, entry.to]), [ends], `a page over Settings, ${step}: it slides`);
    assert.equal(animations(log, 'h5-settings').length, 0, `a page over Settings, ${step}: Settings stays`);
  }
  // Closed with the page open: the page goes up with Settings.
  await page.evaluate(() => window.H5UI.actions.openSettings('app:browser'));
  await page.locator(page2.close).waitFor();
  await settle(page);
  await clearLog(page);
  await page.locator(page2.close).click();
  await page.locator(page2.root).waitFor({ state: 'detached' });
  assert.deepEqual(animations(await logged(page), name).map(entry => [entry.from, entry.to]), [['none', ABOVE]], 'the page is seen to go up when Settings closes');
  // The command bar comes down from the top edge and goes back up, without fading.
  for (const [step, act] of [['open', 'openCommandBar'], ['close', 'closeCommandBar']]) {
    await clearLog(page);
    await page.evaluate(action => window.H5UI.actions[action](), act);
    // MUI takes the bar away by its own timer, so the start of the transition is what is waited for, then the bar's end state.
    await page.waitForFunction(() => window.__log.some(entry => entry.type === 'transitionrun' && entry.name === 'command' && entry.property === 'transform'));
    await page.locator('#h5-command-input').waitFor({ state: step === 'open' ? 'visible' : 'detached' });
    assert.equal((await logged(page)).some(entry => entry.name === 'command' && entry.property === 'opacity'), false, `command bar ${step}: no fade`);
  }
  await context.close();
}

// The focus goes back to the page as a panel starts to go up, also after dialogs in it, and what is typed then reaches the terminal.
async function focusReturn(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await page.locator('.xterm').first().click();
  await openApp(page, byKey('settings'));
  await page.evaluate(() => window.H5UI.actions.openSettings('connection-details'));
  await page.locator('#h5-devices-advanced-toggle').click();
  await page.locator('#h5-engine-connect-open').click();
  const dialog = page.locator('.MuiDialog-root .MuiDialog-paper').last();
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('#h5-close-settings').focus();
  await page.keyboard.press('Escape');
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'hidden' });
  assert.ok(await inTerminal(page), 'after a dialog in Settings, closed with Escape: the focus is on the terminal');
  await openApp(page, byKey('settings'));
  await page.locator('#h5-settings-title').waitFor({ state: 'visible' });
  await settle(page);
  await recordMotion(page);
  await holdMotion(page);
  await page.locator('#h5-close-settings').click();
  await page.waitForFunction(() => window.__held.some(entry => entry.name === 'h5-settings'));
  // The panel is still on its way up (held).
  await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('xterm-helper-textarea'));
  assert.equal(await page.locator('#h5-settings .h5-layer').evaluate(el => Boolean(el.closest('[inert]'))), true, 'the leaving panel is inert');
  await page.keyboard.type('q');
  await page.waitForFunction(() => window.sockets.some(socket => socket.sent.some(data => data === 'q' || data.includes('"q"'))));
  assert.equal(await page.locator('#h5-settings .h5-layer').count(), 1, 'typed while the panel was still there');
  await releaseMotion(page);
  await page.locator('#h5-settings .h5-layer').waitFor({ state: 'hidden' });
  await context.close();
}

// All apps gives the focus back by the same rule, as it starts to go up: to the terminal after a mouse press on the rail, to the rail button that was opened by key.
async function appsFocus(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  const list = page.locator('#h5-all-apps');
  for (const how of ['escape', 'button', 'key']) {
    await page.locator('.xterm').first().click();
    if (how === 'key') { await page.locator('#h5-nav-apps').focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); }
    else await page.locator('#h5-nav-apps').click();
    await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
    await list.evaluate(node => { window.__inert = false; new MutationObserver(() => { if (node.inert) window.__inert = true; }).observe(node, { attributes: true, attributeFilter: ['inert'] }); });
    if (how === 'button') await page.locator('#h5-all-apps-close').click(); else await page.keyboard.press('Escape');
    const expected = how === 'key' ? 'h5-nav-apps' : 'xterm-helper-textarea';
    await page.waitForFunction(want => document.activeElement.id === want || document.activeElement.classList.contains(want), expected);
    await list.waitFor({ state: 'detached' });
    assert.ok(await page.evaluate(want => document.activeElement.id === want || document.activeElement.classList.contains(want), expected), `All apps closed by ${how}: the focus is on ${expected}`);
    assert.ok(await page.evaluate(() => window.__inert), 'All apps was inert on its way up');
  }
  await context.close();
}

// A screen whose code arrives late: the opening is still one slide. While the plate still moves the paper joins it; after it has arrived, the paper is there
// in place.
async function lateChunk(browser, arrived) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  let release;
  const gate = new Promise(done => { release = done; });
  let held = 0;
  await page.route(`${ORIGIN}/js/chunks/**`, async route => { held += 1; await gate; await route.fallback(); });
  await recordMotion(page);
  if (!arrived) await holdMotion(page);
  await openApp(page, byKey('mesh'));
  await page.waitForFunction(() => window.__log.some(entry => entry.type === 'animate' && entry.name === 'plate'));
  if (arrived) await page.waitForFunction(() => window.__log.some(entry => entry.type === 'finish' && entry.name === 'plate'));
  else await page.evaluate(() => { window.__held[0].animation.currentTime = 100; });
  release();
  await page.locator('#h5-mesh-page .h5-app-sheet-title').waitFor({ state: 'visible' });
  const label = arrived ? 'code after the plate has arrived' : 'code while the plate moves';
  assert.ok(held > 0, `${label}: the screen's code was still to come`);
  const log = await logged(page);
  assert.equal(animations(log, 'plate').length, 1, `${label}: the plate slides once`);
  if (arrived) assert.equal(animations(log, 'h5-mesh-page').length, 0, `${label}: no second slide`);
  else {
    await page.waitForFunction(() => window.__held.some(entry => entry.name === 'h5-mesh-page'));
    assert.deepEqual(await page.evaluate(() => window.__held.map(entry => [entry.name, Math.round(entry.animation.currentTime)])), [['plate', 100], ['h5-mesh-page', 100]], `${label}: the paper joins the plate`);
    await releaseMotion(page);
  }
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
    await focusReturn(browser);
    await appsFocus(browser);
    for (const arrived of [false, true]) await lateChunk(browser, arrived);
    await phone(browser);
    assert.deepEqual(pageErrors, []);
    console.log('h5 panel: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
