// The bar and the rail show the core and the pinned apps ("Navigation (layout C)" and "Built in step 6" in docs/design/apps-built-steps-6-11.md; scripts/h5-shell/apps-nav.mjs,
// BottomNav.jsx, NavRail.jsx) in real Chromium, every route mocked (made-up apps, tasks and sessions; no engine, no data folder). The mock keeps the rules of
// services/apps-enabled.js: the pins are one list in the order of their pin time; `seeded` says whether the person had the old bar.
//   - phone 390x844 and 360x844 (touch): the bar is Sessions, Attention, the pinned app (the first pin only), Apps, Settings; 44px targets; no pin: four items; the sheet of the apps
//     (half height, four columns, Recent, the native apps inside the Android app, a second tap closes; reduced motion); the hidden Needs you button stays;
//     a pin from All apps is on the bar at once (no new read of the list) and an unpin takes it away; the pinned app opens its page and is the current item; Back is unchanged; the
//     one-time notice "The bar has changed" (the person had the old bar): once, names the pinned app, "Open All apps" opens the page, not again after a reload, never for a fresh
//     install; the drawer has no Prototypes row.
//   - computer 1440 wide at 600 to 1200px high (mouse): the rail is Sessions, Attention, a divider, every app that is on (the pins first), Apps, Update, Settings; what does
//     not fit is left to Apps; the panel closes by a second press, Escape or a click beside it; an unpin and its Undo from the panel.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x): the bar with a pin and without, the notice, the rail.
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
const WEB_APPS = [
  ['maps', 'Mind maps', 'Outline notes and plans', 'mindmap'], ['protos', 'Prototypes', 'Screens an agent drew for you to review', 'prototypes'],
  ['learn', 'Learn', 'Listen, coach, mistakes and progress for English', 'learn'], ['mail', 'Mail', 'Read your mailboxes; agents read them with tcli mail', 'mail'],
  ['memories', 'Memories', 'Notes to remember and the weekly digest', 'designDoc'],
];
// Every app of the registry that has a screen of the page or of Android: what a person who has seen them all has in `h5-apps-known`.
const REGISTRY_IDS = ['maps', 'protos', 'learn', 'mail', 'browser', 'usage-time', 'memories', 'engine-proxy', 'mesh', 'clipboard', 'editor', 'music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery'];

async function openPage(browser, { viewport, touch = true, pins = ['learn'], seeded = null, storage = null, context: shared = null, known = null, off = [], android = false, reduced = false }) {
  const context = shared || await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS && touch ? { deviceScaleFactor: 3 } : {}), ...(reduced ? { reducedMotion: 'reduce' } : {}), ...(android ? { userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 T-AgentAndroid/2.257.0 T-AgentSettings/1 T-AgentApps/1' } : {}) });
  const page = await context.newPage();
  const calls = [];
  const db = { off: new Set(off), pins: [...pins], seeded };
  if (android) await page.addInitScript(() => { window.sent = []; window.tagentApp = { postMessage: message => window.sent.push(message) }; });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(([pinned, seen]) => {
    if (seen && !localStorage.getItem('h5-apps-known')) localStorage.setItem('h5-apps-known', JSON.stringify(Object.fromEntries(seen.map(id => [id, 5]))));
    if (pinned && !localStorage.getItem('h5-apps-pinned')) localStorage.setItem('h5-apps-pinned', pinned);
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
  }, [storage, known]);
  await page.addInitScript(activityStreamMock);
  const active = () => db.pins.filter(id => !db.off.has(id));
  const view = () => ({
    platform: 'web',
    apps: [...WEB_APPS, ...(android ? [['music', 'T-Music', 'Songs on this phone', 'musicNote'], ['vpn', 'VPN', 'A VPN profile on this phone', 'shield']] : [])].map(([id, title, summary, icon]) => ({ id, title, summary, icon, kind: 'app', platforms: ['web'], default: 'on', on: !db.off.has(id), can_disable: true, pinnable: true, pinned: active().includes(id) })),
    pins: { order: active(), bar: active()[0] || null, rail: active(), max_bar: 1, max_rail: null }, seeded: db.seeded,
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    const method = request.method();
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
    if (p === '/api/tasks/terminal-activity') return json({});
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/learn/enabled') return json({ enabled: !db.off.has('learn') });
    if (p === '/api/prototypes') return json({ prototypes: [] });
    if (p === '/api/mail/accounts' || p === '/api/mail/messages') return json({ accounts: [], messages: [] });
    if (p.startsWith('/api/apps')) {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      calls.push({ method, path: p, body });
      if (p === '/api/apps' && method === 'GET') return json(view());
      const put = p.match(/^\/api\/apps\/([a-z-]+)$/);
      if (put && method === 'PUT') {
        const id = put[1];
        if (typeof body.on === 'boolean') { if (body.on) db.off.delete(id); else db.off.add(id); return json({ changed: true, ...view() }); }
        if (!body.pinned) { db.pins = db.pins.filter(other => other !== id); return json({ changed: true, ...view() }); }
        if (!db.pins.includes(id)) db.pins.push(id);
        return json({ changed: true, ...view() });
      }
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, calls, db };
}

function fingers(page, context) {
  let cdp = null;
  const send = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  };
  return {
    async hold(locator, ms = 700) {
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      await send('touchStart', box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(ms);
      await send('touchEnd');
    },
  };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const barItems = page => page.locator('#h5-bnav .h5-bnav-item').evaluateAll(nodes => nodes.map(node => node.id));
const railItems = page => page.locator('#h5-columns-nav .h5-nav-item').evaluateAll(nodes => nodes.map(node => node.id));
const waitAll = async page => {
  await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const el = document.querySelector('.h5-all-apps-paper');
    if (!el) return false;
    const top = el.getBoundingClientRect().top;
    const was = window.__allTop;
    window.__allTop = top;
    return was === top && !el.getAnimations().length;
  }, null, { polling: 100, timeout: 5000 });
};
const waitAllClosed = page => page.waitForFunction(() => !window.H5UI.get().allApps && !document.getElementById('h5-all-apps'), null, { timeout: 5000 });
const waitMenu = async page => {
  await page.locator('#h5-app-menu').waitFor({ state: 'visible' });
  await page.waitForFunction(() => { const menu = document.getElementById('h5-app-menu'); return menu && menu.contains(document.activeElement); }, null, { timeout: 10000 });
  await page.waitForTimeout(250);
};
const pickItem = async (page, item) => { await page.locator(`#h5-app-menu .h5-app-menu-item[data-item="${item}"]`).click(); await page.locator('#h5-app-menu').waitFor({ state: 'detached' }); };
const getCalls = calls => calls.filter(call => call.method === 'GET').length;

async function showTerminal(page) {
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await row.tap();
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude: login fix');
  await page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.waitForTimeout(300);
}

// ── Phone ──
async function phoneChecks(browser) {
  const { context, page, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 }, pins: ['learn', 'maps'] });
  await showTerminal(page);
  const finger = fingers(page, context);
  // The bar: Sessions, Attention, the first pin (Learn: the second pin, Mind maps, is not on the bar), Settings; every item is a 44px target at least.
  await page.waitForFunction(() => document.getElementById('h5-bnav-learn'));
  assert.deepEqual(await barItems(page), ['h5-bnav-sessions', 'h5-attention', 'h5-bnav-learn', 'h5-bnav-apps', 'h5-bnav-settings'], 'Sessions, Attention, the first pin, Apps, Settings');
  assert.equal(await page.locator('#h5-bnav-learn .h5-bnav-label').textContent(), 'Learn');
  for (const box of await page.locator('#h5-bnav .h5-bnav-item').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))) assert.ok(box.height >= 44 && box.width >= 44, 'a 44px target');
  assert.equal(await page.locator('#h5-bnav-needs').count(), 1, 'the hidden Needs you button is still there');
  assert.equal(await page.locator('#h5-attention .MuiBadge-badge').count(), 1, 'the Attention badge is there');
  assert.equal(await page.locator('#h5-tasks-protos, #h5-tasks-nav').count(), 0, 'no Prototypes row in the drawer');
  await shot(page, 'phone-bar-with-pin');

  // The pinned app opens its page and is the current item; Sessions closes it (the back button too).
  await page.locator('#h5-bnav-learn').tap();
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'learn');
  assert.equal(await page.locator('#h5-bnav-learn').getAttribute('aria-current'), 'page');
  await page.waitForTimeout(500);
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !window.H5UI.get().app);
  assert.equal(await page.locator('#h5-bnav [aria-current="page"]').getAttribute('id'), 'h5-bnav-sessions', 'Back returns to Sessions');

  // A pin from All apps is on the bar at once: Prototypes takes the bar's place from Learn, with no new read of the list (the answer of the pin is what the bar follows).
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  await page.waitForTimeout(200);
  const reads = getCalls(calls);
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="protos"] .h5-all-apps-open'));
  await waitMenu(page);
  await pickItem(page, 'pin');
  await page.waitForFunction(() => document.getElementById('h5-bnav-protos'));
  assert.deepEqual(await barItems(page), ['h5-bnav-sessions', 'h5-attention', 'h5-bnav-protos', 'h5-bnav-apps', 'h5-bnav-settings'], 'the pin is on the bar');
  assert.equal(getCalls(calls), reads, 'the bar did not ask the server: it took the answer of the pin');
  assert.deepEqual(db.pins, ['protos', 'maps'], 'the bar\'s old pin was dropped; the other pin stays behind the new one');
  // An unpin takes it away at once: the next pin is the bar's; with the last one gone, three items.
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="protos"] .h5-all-apps-open'));
  await waitMenu(page);
  await pickItem(page, 'unpin');
  await page.waitForFunction(() => !document.getElementById('h5-bnav-protos') && document.getElementById('h5-bnav-maps'));
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="maps"] .h5-all-apps-open'));
  await waitMenu(page);
  await pickItem(page, 'unpin');
  await page.waitForFunction(() => !document.getElementById('h5-bnav-maps'));
  assert.deepEqual(await barItems(page), ['h5-bnav-sessions', 'h5-attention', 'h5-bnav-apps', 'h5-bnav-settings'], 'nothing pinned: four items');
  await page.evaluate(() => window.H5UI.actions.closeAllApps());
  await waitAllClosed(page);
  await page.waitForTimeout(500);
  await shot(page, 'phone-bar-without-pin');
  for (const box of await page.locator('#h5-bnav .h5-bnav-item').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))) assert.ok(box.height >= 44 && box.width >= 44, 'a 44px target');
  // Another device pins: the list comes with the next read of the page state / the list (here asked for).
  db.pins = ['protos'];
  await page.evaluate(() => window.H5UI.actions.loadApps());
  await page.waitForFunction(() => document.getElementById('h5-bnav-protos'));
  assert.deepEqual(await barItems(page), ['h5-bnav-sessions', 'h5-attention', 'h5-bnav-protos', 'h5-bnav-apps', 'h5-bnav-settings']);
  // Turning an app off takes its pin from the bar (the answer says it is not in the list any more).
  await page.evaluate(() => window.H5UI.actions.setAppsData({ apps: [], pins: { order: [] } }));
  await page.waitForFunction(() => !document.getElementById('h5-bnav-protos'));
  await context.close();
}

// ── The one-time notice ──
async function noticeChecks(browser) {
  // A person who had the old bar: the banner comes once, names the pinned app and says where the others went.
  const first = await openPage(browser, { viewport: { width: 390, height: 844 }, pins: ['maps'], seeded: 'migrated' });
  await showTerminal(first.page);
  const banner = first.page.locator('.h5-notice-banner', { hasText: 'The bar has changed' });
  await banner.waitFor({ state: 'visible', timeout: 10000 });
  const message = await banner.locator('.h5-notice-message').textContent();
  assert.equal(message.trim(), 'Mind maps is on the bar. Learn and Prototypes are in search and All apps.');
  await first.page.waitForTimeout(700);
  await shot(first.page, 'phone-notice');
  assert.equal(await first.page.evaluate(() => localStorage.getItem('h5-bar-notice')), '1', 'remembered in the shared page state key');
  await banner.tap(); // a tap on the banner does its one thing: it opens All apps
  await first.page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
  await first.page.evaluate(() => window.H5UI.actions.closeAllApps());
  await waitAllClosed(first.page);
  // A reload (or another device, which shares the key): not again.
  const key = await first.page.evaluate(() => localStorage.getItem('h5-bar-notice'));
  await first.page.reload();
  await first.page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await first.page.waitForTimeout(3500);
  assert.equal(await first.page.locator('.h5-notice-banner', { hasText: 'The bar has changed' }).count(), 0, 'once');
  assert.equal(key, '1');
  await first.context.close();
  // A fresh install: the pin is seeded and nothing is said.
  const fresh = await openPage(browser, { viewport: { width: 390, height: 844 }, pins: ['maps'], seeded: 'fresh' });
  await showTerminal(fresh.page);
  await fresh.page.waitForTimeout(3500);
  assert.equal(await fresh.page.locator('.h5-notice-banner', { hasText: 'The bar has changed' }).count(), 0, 'a fresh install had no old bar');
  await fresh.context.close();
  // A notice already shown on another device (the shared key arrived with the page state): nothing.
  const other = await openPage(browser, { viewport: { width: 390, height: 844 }, pins: ['maps'], seeded: 'migrated', storage: null });
  await other.page.evaluate(() => localStorage.setItem('h5-bar-notice', '1'));
  await other.page.reload();
  await other.page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await other.page.waitForTimeout(3500);
  assert.equal(await other.page.locator('.h5-notice-banner', { hasText: 'The bar has changed' }).count(), 0);
  await other.context.close();
}

// ── The "New app" notice ("Built in step 11" in docs/design/apps-built-steps-6-11.md) ──
async function newAppChecks(browser) {
  const without = id => REGISTRY_IDS.filter(other => other !== id);
  const banner = (page, text) => page.locator('.h5-notice-banner', { hasText: text });
  // The registry has an app this person has not seen (Memories): one banner "New app: Memories" with Open; recorded as seen; not again after a reload.
  const first = await openPage(browser, { viewport: { width: 390, height: 844 }, known: without('memories') });
  await showTerminal(first.page);
  const note = banner(first.page, 'New app: Memories');
  await note.waitFor({ state: 'visible', timeout: 10000 });
  assert.equal((await note.locator('.h5-notice-message').textContent()).trim(), 'Notes to remember and the weekly digest');
  await first.page.waitForTimeout(700);
  await shot(first.page, 'phone-new-app-notice');
  assert.equal(await first.page.evaluate(() => Boolean(JSON.parse(localStorage.getItem('h5-apps-known')).memories)), true, 'recorded in the shared page state key when shown');
  await note.tap(); // a tap on a banner does its one thing: Open opens the app
  await first.page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'memories');
  await first.page.evaluate(() => window.H5UI.actions.closeMemories());
  await first.page.reload();
  await first.page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await first.page.waitForTimeout(3800);
  assert.equal(await banner(first.page, 'New app').count(), 0, 'once');
  await first.context.close();
  // A first visit (no map): every app is recorded and nothing is said.
  const fresh = await openPage(browser, { viewport: { width: 390, height: 844 } });
  await showTerminal(fresh.page);
  await fresh.page.waitForTimeout(3800);
  assert.equal(await banner(fresh.page, 'New app').count(), 0, 'a first visit says nothing');
  assert.deepEqual(await fresh.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('h5-apps-known'))).sort()), [...REGISTRY_IDS].sort(), 'every app is recorded');
  await fresh.context.close();
  // An app that is off, on a computer (a card has its actions as buttons): "Turn on" turns it on and says so. "The bar has changed" is first, never together.
  const off = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false, known: without('memories'), off: ['memories'], pins: ['maps'], seeded: 'migrated' });
  await off.page.locator('#h5-columns-nav').waitFor({ state: 'visible' });
  const bar = off.page.locator('.h5-notice-card', { hasText: 'The bar has changed' });
  await bar.waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await off.page.locator('.h5-notice-card', { hasText: 'New app' }).count(), 0, 'one notice at a time');
  await off.page.evaluate(() => window.H5UI.set({ notices: [] })); // the person dismissed it
  const turn = off.page.locator('.h5-notice-card', { hasText: 'New app: Memories' });
  await turn.waitFor({ state: 'visible', timeout: 10000 });
  assert.deepEqual(await turn.locator('.h5-notice-action-button').evaluateAll(nodes => nodes.map(node => node.dataset.action)), ['Turn on']);
  await shot(off.page, 'wide-new-app-notice');
  await turn.hover();
  await turn.locator('.h5-notice-action-button[data-action="Turn on"]').click();
  await off.page.locator('.h5-notice', { hasText: 'Memories turned on' }).first().waitFor({ state: 'visible' });
  assert.equal(off.db.off.has('memories'), false);
  assert.deepEqual(off.calls.filter(call => call.method === 'PUT').map(call => [call.path, call.body]), [['/api/apps/memories', { on: true }]]);
  await off.context.close();
}

// ── The sheet of the apps (the bar's Apps item) ──
async function sheetChecks(browser) {
  for (const [width, reduced] of [[390, false], [360, false], [390, true]]) {
    const { context, page } = await openPage(browser, { viewport: { width, height: 844 }, pins: ['mail'], android: true, reduced });
    await showTerminal(page);
    await page.waitForFunction(() => document.getElementById('h5-bnav-mail'));
    // Five equal items, whole labels, 44px targets.
    const items = await page.locator('#h5-bnav .h5-bnav-item').evaluateAll(nodes => nodes.map(node => { const label = node.querySelector('.h5-bnav-label'); const box = node.getBoundingClientRect(); return { width: box.width, height: box.height, cut: label.getBoundingClientRect().width > box.width + 0.5 || label.scrollWidth > label.clientWidth + 1 }; }));
    assert.equal(items.length, 5);
    assert.ok(items.every(item => Math.abs(item.width - width / 5) < 1 && item.height >= 44 && !item.cut), `five equal items with whole labels: ${JSON.stringify(items)}`);
    await page.locator('#h5-bnav-apps').tap();
    await waitAll(page);
    assert.equal(await page.locator('#h5-bnav-apps').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().needsOpen)), false, 'a tap on Apps is not the swipe of Needs you');
    const body = page.locator('#h5-all-apps [data-sheet-body]');
    assert.equal(await body.getAttribute('data-stop'), 'half');
    assert.ok(Math.abs((await body.boundingBox()).y - 844 * 0.4) < 4, 'at half height first');
    const columns = await page.locator('#h5-all-apps-grid .h5-all-apps-tile').evaluateAll(nodes => new Set(nodes.map(node => Math.round(node.getBoundingClientRect().x))).size);
    assert.equal(columns, 4, 'four columns');
    // The native apps of the Android app are listed, and a tap asks the app for their screen.
    assert.equal(await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="music"]').count(), 1);
    await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="music"] .h5-all-apps-open').scrollIntoViewIfNeeded();
    await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="music"] .h5-all-apps-open').tap();
    await waitAllClosed(page);
    await page.waitForFunction(() => window.sent.some(message => String(message).startsWith('openApp:')), null, { timeout: 5000 }).catch(() => {});
    assert.deepEqual(await page.evaluate(() => window.sent.filter(message => String(message).startsWith('openApp:'))), ['openApp:music']);
    // Opened again: the app used last is in the Recent row. A second tap on Apps closes the sheet.
    await page.locator('#h5-bnav-apps').tap();
    await waitAll(page);
    assert.deepEqual(await page.locator('#h5-apps-recent .h5-apps-recent-tile').evaluateAll(nodes => nodes.map(node => node.dataset.id)), ['music']);
    await shot(page, `phone-sheet-${width}${reduced ? '-reduced' : ''}`);
    // A drag up on its title row takes it to the full height.
    const cdp = await context.newCDPSession(page);
    const head = await page.locator('#h5-all-apps-title').boundingBox();
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: head.x + 10, y }] });
    await touch('touchStart', head.y + 10);
    for (let i = 1; i <= 10; i += 1) { await touch('touchMove', head.y + 10 - i * 25); await page.waitForTimeout(16); }
    await touch('touchEnd');
    await page.waitForFunction(() => document.querySelector('#h5-all-apps [data-sheet-body]').dataset.stop === 'full');
    await page.locator('#h5-bnav-apps').tap();
    await waitAllClosed(page);
    // An app that is not on the bar marks Apps as the current item.
    await page.locator('#h5-bnav-apps').tap();
    await waitAll(page);
    await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="memories"] .h5-all-apps-open').tap();
    await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'memories');
    assert.equal(await page.locator('#h5-bnav-apps').getAttribute('aria-current'), 'page');
    await context.close();
  }
  // In a browser the Android-only apps are not listed.
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 } });
  await showTerminal(page);
  await page.locator('#h5-bnav-apps').tap();
  await waitAll(page);
  assert.equal(await page.locator('.h5-all-apps-tile[data-id="music"]').count(), 0);
  await context.close();
}

// ── Computer ──
async function wideChecks(browser) {
  const { context, page, calls, db } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false, pins: ['mail', 'maps', 'protos', 'learn'] });
  await page.locator('#h5-columns-nav').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('h5-nav-memories'));
  // Core, a divider, every app that is on (the pins first, in their order; the rest in the registry's order), Apps, then Settings at the bottom.
  const all = ['h5-nav-sessions', 'h5-nav-attention', 'h5-nav-mail', 'h5-nav-maps', 'h5-nav-protos', 'h5-nav-learn', 'h5-nav-memories', 'h5-nav-apps', 'h5-nav-settings'];
  await page.waitForFunction(() => !document.getElementById('h5-nav-usage-time'));
  assert.deepEqual(await railItems(page), all);
  assert.equal(await page.locator('#h5-columns-nav .h5-nav-divider').count(), 1, 'one divider, before the apps');
  assert.ok((await page.locator('#h5-nav-settings').boundingBox()).y > 800, 'Settings at the bottom of the rail');
  await shot(page, 'wide-rail');
  // What does not fit the height is left to Apps; nothing scrolls in the rail; an open app without an item marks Apps as current.
  for (const height of [400, 768, 900, 1200]) {
    await page.setViewportSize({ width: 1440, height });
    await page.waitForTimeout(250);
    const state = await page.evaluate(() => {
      const nav = document.getElementById('h5-columns-nav');
      const box = nav.querySelector('.h5-nav-apps-box').getBoundingClientRect();
      const items = [...nav.querySelectorAll('.h5-nav-item')].map(node => ({ id: node.id, rect: node.getBoundingClientRect() }));
      return { scroll: nav.scrollHeight - nav.clientHeight, ids: items.map(item => item.id), inside: items.every(item => item.rect.bottom <= window.innerHeight), height: items.filter(item => !['h5-nav-settings'].includes(item.id)).every(item => Math.round(item.rect.height) === 40), appsIn: document.getElementById('h5-nav-apps').getBoundingClientRect().bottom <= box.bottom + 0.5 };
    });
    assert.ok(state.scroll <= 0 && state.inside && state.height && state.appsIn, `the rail at ${height}px: ${JSON.stringify(state)}`);
    assert.deepEqual(state.ids.slice(0, -2), all.slice(0, state.ids.length - 2), 'the same order, cut at the end');
    if (height === 400) assert.ok(state.ids.length < all.length, 'some apps are behind Apps');
    else if (height >= 900) assert.deepEqual(state.ids, all);
  }
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.waitForFunction(() => !document.getElementById('h5-nav-memories'));
  await page.evaluate(() => window.H5UI.actions.openMemories());
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'memories');
  assert.equal(await page.locator('#h5-nav-apps').getAttribute('aria-current'), 'page');
  await page.evaluate(() => window.H5UI.actions.closeMemories());
  await page.setViewportSize({ width: 1440, height: 900 });
  // A pinned app opens its page and is the current item (Learn).
  await page.locator('#h5-nav-learn').click();
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'learn');
  assert.equal(await page.locator('#h5-nav-learn').getAttribute('aria-current'), 'page');
  await page.locator('#h5-nav-sessions').click();
  await page.waitForFunction(() => !window.H5UI.get().app);
  // The Apps panel: a second press closes it; so do Escape and a click beside it.
  const open = () => page.evaluate(() => Boolean(window.H5UI.get().allApps));
  await page.locator('#h5-nav-apps').click();
  await waitAll(page);
  await page.locator('#h5-nav-apps').click();
  await waitAllClosed(page);
  await page.locator('#h5-nav-apps').click();
  await waitAll(page);
  await page.keyboard.press('Escape');
  await waitAllClosed(page);
  await page.locator('#h5-nav-apps').click();
  await waitAll(page);
  await page.mouse.click(1200, 400);
  await waitAllClosed(page);
  assert.equal(await open(), false);
  // Unpin from the panel: the app goes back to the registry's order, with no new read; Undo pins it in its old place.
  await page.locator('#h5-nav-apps').click();
  await waitAll(page);
  const reads = getCalls(calls);
  await page.locator('.h5-all-apps-tile[data-id="mail"] .h5-all-apps-open').click({ button: 'right' });
  await waitMenu(page);
  await pickItem(page, 'unpin');
  await page.waitForFunction(() => !document.querySelector('#h5-nav-mail[data-pinned]'));
  assert.deepEqual((await railItems(page)).slice(2, 6), ['h5-nav-maps', 'h5-nav-protos', 'h5-nav-learn', 'h5-nav-mail']);
  assert.equal(getCalls(calls), reads);
  await page.locator('.h5-notice', { hasText: 'Unpinned Mail' }).first().locator('button', { hasText: 'Undo' }).click();
  await page.waitForFunction(() => document.querySelector('#h5-nav-mail[data-pinned]'));
  assert.deepEqual(db.pins.filter(id => id), ['mail', 'maps', 'protos', 'learn']);
  await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns-nav .h5-nav-item')][2].id === 'h5-nav-mail');
  // A choice closes the panel and opens the app.
  if (!(await open())) await page.locator('#h5-nav-apps').click();
  await waitAll(page);
  await page.locator('.h5-all-apps-tile[data-id="maps"] .h5-all-apps-open').click();
  await waitAllClosed(page);
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'maps');
  await page.locator('#h5-mindmap').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-nav-maps').getAttribute('aria-current'), 'page');
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await phoneChecks(browser);
    await noticeChecks(browser);
    await newAppChecks(browser);
    await sheetChecks(browser);
    await wideChecks(browser);
  } finally {
    await browser.close();
  }
  const errors = pageErrors.filter(text => !/ResizeObserver loop/.test(text));
  assert.deepEqual(errors, [], 'no page errors');
  console.log('bar and rail pins browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
