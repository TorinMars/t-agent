// The Android-only apps on the page ("Built in step 10" in docs/design/apps-built-steps-6-11.md; scripts/h5-shell/android-apps.mjs, command-index.mjs, AllApps.jsx, CommandBar.jsx,
// Settings.jsx, public/js/h5.js `openNativeApp`) in real Chromium, every route mocked (made-up apps, tasks and sessions; no engine, no data folder). The page is given the Android
// app's `tagentApp` listener (apps/android: every message is kept in window.__posted) and the user agent of the app.
//   - inside the app (phone 390x844, touch): the search bar and All apps list T-Music, VPN, Skip ads and Floating ball with their own icons; a tap posts `openApp:<id>` to the
//     listener; their menu is Open and Turn off (no pin); Turn off moves one to "Turned off" and a tap turns it on and opens it; the requests carry `platform=web,android`;
//     the Settings home's "Android-only apps" line opens App settings (`settings`);
//   - an older build of the app (no `T-AgentApps/1`): a tap sends `settings`, never `openApp:`;
//   - a browser (no listener): none of the four is listed anywhere, and the requests carry no platform.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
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
const NATIVE = ['music', 'vpn', 'skip-ads', 'floating-ball'];
const UA_BASE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }] };
const WEB_APPS = [
  ['maps', 'Mind maps', 'Outline notes and plans', 'mindmap', true], ['protos', 'Prototypes', 'Screens an agent drew for you to review', 'prototypes', true], ['learn', 'Learn', 'Listen, coach, mistakes and progress for English', 'learn', true],
  ['mail', 'Mail', 'Read your mailboxes; agents read them with tcli mail', 'mail', true], ['news', 'News', 'Read your news feeds', 'news', true],
  ['browser', 'Browser extension', 'Lets agent sessions use your Chrome', 'globe', false],
  ['usage-time', 'Usage time', 'Where your time goes', 'clockCircle', false], ['memories', 'Memories', 'Notes to remember and the weekly digest', 'designDoc', false],
];
const NATIVE_APPS = [
  ['music', 'T-Music', 'Songs on this phone', 'musicNote'], ['vpn', 'VPN', 'A VPN profile on this phone', 'shield'], ['skip-ads', 'Skip ads', 'Skips the opening ads of other apps', 'closeCircle'],
  ['floating-ball', 'Floating ball', 'A ball over other apps for quick actions', 'floatBall'],
];

// `mode`: 'app' (the Android app, new), 'old' (an older build: no T-AgentApps/1) or 'browser'.
async function openPage(browser, mode) {
  const inApp = mode !== 'browser';
  const userAgent = mode === 'app' ? `${UA_BASE} T-AgentAndroid/2.257.0 T-AgentSettings/1 T-AgentApps/1` : mode === 'old' ? `${UA_BASE} T-AgentAndroid/2.250.0 T-AgentSettings/1` : UA_BASE;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const calls = [];
  const db = { off: new Set() };
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(inApp => {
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
    window.__posted = [];
    // The Android app's web message listeners (apps/android: WebView puts each on the window by its name); every message is kept.
    if (inApp) for (const name of ['tagentOpen', 'tagentHaptic', 'tagentKeyboard', 'tagentApp']) window[name] = { postMessage: body => window.__posted.push([name, body]) };
  }, inApp);
  await page.addInitScript(activityStreamMock);
  const view = platform => {
    const withNative = platform === 'web,android';
    const entries = [
      ...WEB_APPS.map(([id, title, summary, icon, pinnable]) => ({ id, title, summary, icon, kind: 'app', platforms: ['web'], pinnable })),
      ...(withNative ? NATIVE_APPS.map(([id, title, summary, icon]) => ({ id, title, summary, icon, kind: 'app', platforms: ['android'], pinnable: false })) : []),
    ];
    return { platform, apps: entries.map(entry => ({ ...entry, default: 'on', on: !db.off.has(entry.id), can_disable: true, pinned: false })), pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 } };
  };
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
    if (p === '/api/tasks/terminal-activity' || p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/learn/enabled') return json({ enabled: true });
    if (p === '/api/prototypes') return json({ prototypes: [] });
    if (p === '/api/usage-time/summary') return json({ enabled: true, surfaces: {} });
    if (p.startsWith('/api/apps')) {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      const platform = url.searchParams.get('platform') || 'web';
      calls.push({ method, path: p, platform: url.searchParams.get('platform'), body });
      if (p === '/api/apps' && method === 'GET') return json(view(platform));
      const put = p.match(/^\/api\/apps\/([a-z-]+)$/);
      if (put && method === 'PUT' && typeof body.on === 'boolean') { if (body.on) db.off.delete(put[1]); else db.off.add(put[1]); return json({ changed: true, ...view(platform) }); }
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, calls, db };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
// What the page asked of the app: every `tagentApp` message but `edge:ready`, which the page posts by itself when it is drawn (`readyCount`).
const posted = page => page.evaluate(() => window.__posted.filter(([name, body]) => name === 'tagentApp' && body !== 'edge:ready').map(([, body]) => body));
const waitPosted = async (page, count) => { await page.waitForFunction(n => window.__posted.filter(([name, body]) => name === 'tagentApp' && body !== 'edge:ready').length >= n, count); };
const readyCount = page => page.evaluate(() => window.__posted.filter(([name, body]) => name === 'tagentApp' && body === 'edge:ready').length);
const waitBar = async page => {
  await page.locator('#h5-command-input').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-command-input');
  await page.waitForFunction(() => {
    const el = document.querySelector('.h5-command-paper');
    if (!el) return false;
    const top = el.getBoundingClientRect().top;
    const was = window.__barTop;
    window.__barTop = top;
    return was === top && !el.getAnimations().length;
  }, null, { polling: 100, timeout: 5000 });
};
const waitBarClosed = page => page.waitForFunction(() => !window.H5UI.get().commandBar && !document.getElementById('h5-command-input'), null, { timeout: 5000 });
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
const tileIds = page => page.locator('#h5-all-apps-grid .h5-all-apps-tile').evaluateAll(nodes => nodes.map(node => node.dataset.id));
const menuItems = page => page.locator('#h5-app-menu .h5-app-menu-item').evaluateAll(nodes => nodes.map(node => node.dataset.item));
const waitMenu = async page => {
  await page.locator('#h5-app-menu').waitFor({ state: 'visible' });
  await page.waitForFunction(() => { const menu = document.getElementById('h5-app-menu'); return menu && menu.contains(document.activeElement); }, null, { timeout: 10000 });
  await page.waitForTimeout(250);
};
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
const openBar = async page => { await page.locator('#h5-search').tap(); await waitBar(page); };
const noEmptyIcons = (page, selector) => page.locator(selector).evaluateAll(nodes => nodes.filter(node => !node.querySelector('path, circle')).length);

async function insideTheApp(browser) {
  const { context, page, calls, db } = await openPage(browser, 'app');
  await showTerminal(page);
  // The search bar's empty state: the four are in the grid of the apps, after the page's own; a tap posts openApp and closes the bar.
  await openBar(page);
  const tiles = (await page.locator('#h5-command-list .h5-command-tile[data-group="all"]').evaluateAll(nodes => nodes.map(node => node.dataset.id))).filter(id => id !== 'all-apps');
  assert.deepEqual(tiles, ['maps', 'protos', 'learn', 'mail', 'news', 'browser', 'usage-time', 'memories', 'editor', ...NATIVE], 'the apps of the page, then the four of the Android app');
  assert.equal(await noEmptyIcons(page, '#h5-command-list .h5-command-tile svg'), 0, 'every tile draws its icon');
  await page.waitForTimeout(400);
  await shot(page, 'phone-command-empty');
  // The bar's own read carries the platform (the bar and the rail read the pins and the Settings home reads the web list, which holds none of them).
  assert.equal(calls[calls.length - 1].platform, 'web,android', `the bar reads the apps of the page and of the app: ${JSON.stringify(calls)}`);
  await page.locator('#h5-command-list .h5-command-tile[data-id="vpn"]').tap();
  await waitBarClosed(page);
  await waitPosted(page, 1);
  assert.deepEqual(await posted(page), ['openApp:vpn']);
  // A typed text finds each one; Enter posts its own id.
  const typed = [['music', 'music'], ['skip', 'skip-ads'], ['floating', 'floating-ball']];
  let count = 1;
  for (const [text, id] of typed) {
    await openBar(page);
    await page.locator('#h5-command-input').fill(text);
    await page.locator(`#h5-command-list .h5-command-row[data-id="${id}"]`).waitFor();
    if (text === 'floating') { await page.waitForTimeout(300); await shot(page, 'phone-command-search'); }
    await page.keyboard.press('Enter');
    await waitBarClosed(page);
    count += 1;
    await waitPosted(page, count);
    assert.equal((await posted(page))[count - 1], `openApp:${id}`);
  }
  // Turn off from a result: the row moves to "Turned off" (PUT with the platform), Enter turns it on again and opens it.
  await openBar(page);
  await page.locator('#h5-command-input').fill('skip');
  await page.locator('#h5-command-list .h5-command-row[data-id="skip-ads"]').waitFor();
  await page.keyboard.press('ControlOrMeta+p');
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'off'], 'Open and Turn off: a native app is not pinned and has no settings page');
  await page.locator('#h5-app-menu .h5-app-menu-item[data-item="off"]').click();
  await page.locator('#h5-command-list [data-group="off"] .h5-command-row[data-id="skip-ads"]').waitFor();
  assert.deepEqual(calls.filter(call => call.method === 'PUT').map(call => [call.path, call.platform, call.body]), [['/api/apps/skip-ads', 'web,android', { on: false }]]);
  assert.ok(db.off.has('skip-ads'));
  await page.locator('#h5-command-list [data-group="off"] .h5-command-row[data-id="skip-ads"]').tap();
  await waitBarClosed(page);
  count += 1;
  await waitPosted(page, count);
  assert.equal((await posted(page))[count - 1], 'openApp:skip-ads');
  assert.ok(!db.off.has('skip-ads'), 'a tap on an app that is off turns it on first');

  // All apps: the four tiles with their icons; a tap posts; Open and Turn off in the menu.
  await openBar(page);
  await page.locator('#h5-command-all').tap();
  await waitBarClosed(page);
  await waitAll(page);
  assert.deepEqual(await tileIds(page), ['maps', 'protos', 'learn', 'mail', 'news', 'browser', 'usage-time', 'memories', 'editor', ...NATIVE]);
  assert.equal(await noEmptyIcons(page, '#h5-all-apps-grid svg'), 0, 'every tile draws its icon');
  const small = await page.locator('#h5-all-apps-grid .h5-all-apps-open').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).filter(r => r.width < 44 || r.height < 44).length);
  assert.equal(small, 0, 'every tile is a touch target');
  assert.equal(await page.locator('.h5-all-apps-tile[data-id="vpn"] .h5-all-apps-pinned').count(), 0, 'a native app is never pinned');
  await page.waitForTimeout(400);
  await shot(page, 'phone-all-apps');
  await page.locator('.h5-all-apps-tile[data-id="music"] .h5-all-apps-open').tap();
  await page.locator('#h5-all-apps-grid').waitFor({ state: 'detached' });
  count += 1;
  await waitPosted(page, count);
  assert.equal((await posted(page))[count - 1], 'openApp:music');
  assert.deepEqual((await posted(page)).filter(body => !body.startsWith('openApp:')), [], 'nothing but openApp so far');
  assert.equal(await readyCount(page), 1, 'edge:ready once for the page load');

  // The Settings home: the line "Android-only apps" opens the app's own App settings.
  await page.evaluate(() => window.H5UI.actions.openServiceSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  const line = page.locator('#h5-settings-android-only');
  await line.waitFor();
  // A phone's row is one line: the name only (it opens the app's own App settings, which hold the four apps).
  assert.equal(await line.textContent(), 'Android-only apps');
  await page.waitForTimeout(400);
  await shot(page, 'phone-settings-home');
  await line.tap();
  count += 1;
  await waitPosted(page, count);
  assert.equal((await posted(page))[count - 1], 'settings');
  await context.close();
}

async function olderApp(browser) {
  const { context, page } = await openPage(browser, 'old');
  await showTerminal(page);
  await openBar(page);
  assert.ok(await page.locator('#h5-command-list .h5-command-tile[data-id="vpn"]').isVisible(), 'an older build of the app lists them too');
  await page.locator('#h5-command-list .h5-command-tile[data-id="vpn"]').tap();
  await waitBarClosed(page);
  await waitPosted(page, 1);
  assert.deepEqual(await posted(page), ['settings'], 'an older build does not know openApp: it gets the App settings request');
  await context.close();
}

async function inABrowser(browser) {
  const { context, page, calls } = await openPage(browser, 'browser');
  await showTerminal(page);
  await openBar(page);
  assert.equal(await page.locator('#h5-command-list .h5-command-tile[data-id="vpn"]').count(), 0);
  assert.deepEqual((await page.locator('#h5-command-list .h5-command-tile[data-group="all"]').evaluateAll(nodes => nodes.map(node => node.dataset.id))).filter(id => id !== 'all-apps'), ['maps', 'protos', 'learn', 'mail', 'news', 'browser', 'usage-time', 'memories', 'editor']);
  for (const text of ['vpn', 'music', 'skip ads', 'floating ball']) {
    await page.locator('#h5-command-input').fill(text);
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#h5-command-list .h5-command-row[data-kind="app"]').count(), 0, `"${text}" finds no app in a browser`);
  }
  await page.keyboard.press('Escape');
  await waitBarClosed(page);
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  assert.deepEqual((await tileIds(page)).filter(id => NATIVE.includes(id)), [], 'hidden, not off: not in Add apps either');
  await page.locator('#h5-all-apps-close').tap();
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-settings-android-only').count(), 0, 'the Android-only apps line is for the Android app');
  assert.ok(calls.length && calls.every(call => call.platform === null), `no platform query in a browser: ${JSON.stringify(calls)}`);
  assert.deepEqual(await page.evaluate(() => window.__posted), []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await insideTheApp(browser);
    await olderApp(browser);
    await inABrowser(browser);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('android apps ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
