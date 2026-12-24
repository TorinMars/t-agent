// "Mac app" in Settings → Apps (scripts/h5-shell/MacApp.jsx) in real Chromium at 390px, with GET /api/system/app-info mocked: the installed
// app's version against the server ("Up to date" / "Older than the server: rebuild it"), not installed, the build command with the install folder
// and a Copy button, the web addresses with their labels and Copy buttons, nothing on a server that is not macOS (`app: null`) or on an older
// server (404), and no horizontal overflow on a phone; the status line of the automatic rebuild (rebuilding, updated with or without a restart
// of the app, failed with its reason, nothing when idle or skipped) and an app built from the current shell code counting as up to date.
// Then the page as the Mac app sees it, on this Mac's own server (a loopback origin, the app's user agent, the `tagentReopen` bridge stood in): the
// notice when the installed build is not the running one, "Later" and a newer build, "Reopen", an app without the handler, the card's line and button,
// and the sentence of a recording with no sound.
// H5_SHOT_DIR=<dir> saves a screenshot.
const { chromium } = require('playwright');
const { openGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const LOCAL_ORIGIN = 'http://127.0.0.1:4617'; // loopback: what the app shows; the microphone needs a secure page
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

const ADDRESSES = [
  { kind: 'local', label: 'This computer', url: 'http://127.0.0.1:3000' },
  { kind: 'lan', label: 'Local network (en0)', url: 'http://192.168.1.20:3000' },
  { kind: 'remote', label: 'Remote (frp)', url: 'http://203.0.113.7:23456' },
];
const INSTALLED_OLD = { installed: true, path: '/Users/me/Applications/T-Agent.app', version: '2.100.0', matches_server: false };
function world(over = {}) {
  return { appInfo: { addresses: ADDRESSES, app: INSTALLED_OLD, server: { version: '2.101.0', install_dir: '/Users/me/t-agent' } }, reads: 0, ...over };
}
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function serve(w, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  if (pathname === '/api/speech/token') return json(route, { url: 'wss://speech.example/ws', token: 't', model: 'm', language: 'zh' });
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/system/app-info') {
    w.reads += 1;
    return w.appInfo === 404 ? json(route, { error: 'Not found' }, 404) : json(route, w.appInfo);
  }
  if (pathname === '/api/system/version') return json(route, { app_version: '2.101.0', boot_id: 'boot-a', engine_name: 'MacBook', restart: { supported: true, reason: null } });
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.101.0', remote_version: '2.101.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [] });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'MacBook', default_name: 'mbp', custom: true });
  if (pathname === '/api/remote-servers') return json(route, []);
  if (pathname === '/api/service-links') return json(route, { supported: true, links: [] });
  if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (pathname === '/auth/me') return json(route, { effective_work_dir: '/home/me/tasks' });
  if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'Alpha', status: 'doing' }]);
  if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json(route, {});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json(route, [{ terminal_id: 'default', title: 'Terminal 1' }]);
  if (/\/terminal\/(ack|control)$/.test(pathname)) return json(route, { success: true });
  return json(route, { error: 'not mocked' }, 404);
}

async function open(browser, w, { lang = 'en' } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(language => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    // The copies land here (a plain-HTTP test origin has no clipboard of its own).
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__copied.push(text); } } });
    localStorage.setItem('h5-task:local', '1');
    if (language === 'zh') localStorage.setItem('ta-lang', 'zh');
  }, lang);
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}
async function openApps(page) {
  await page.locator('#h5-open-tasks').waitFor();
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'apps');
}
const text = (page, selector) => page.locator(selector).textContent();
async function openGroupByAction(page) {
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'apps');
  await page.locator('#h5-mac-app-autobuild').waitFor();
}

// The Mac app's page: a computer window on a loopback origin whose user agent says which app build runs; `handler` is the app's reopen bridge
// (window.__posted), which an app built before it lacks. The microphone gives only zeros; the speech service answers a finished recording with nothing.
async function openApp(browser, w, { appVersion = '2.100.0', build = '', handler = true, origin = LOCAL_ORIGIN, lang = 'en', later = '' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) T-AgentApp/${appVersion}${build ? ` T-AgentBuild/${build}` : ''}` });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ hasHandler, language, dismissed }) => {
    window.WebSocket = class {
      constructor(url) { this.speech = url.includes('speech.example'); this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) {
        if (!this.speech || typeof data !== 'string') return;
        const event = name => this.onmessage?.({ data: JSON.stringify({ header: { event: name } }) });
        if (data.includes('run-task')) setTimeout(() => event('task-started'), 20);
        if (data.includes('finish-task')) setTimeout(() => event('task-finished'), 50);
      }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { const audio = new AudioContext(); await audio.resume(); return audio.createMediaStreamDestination().stream; };
    window.__posted = [];
    if (hasHandler) window.webkit = { messageHandlers: { tagentReopen: { postMessage: value => window.__posted.push(value) } } };
    localStorage.setItem('h5-task:local', '1');
    if (language === 'zh') localStorage.setItem('ta-lang', 'zh');
    if (dismissed && !localStorage.getItem('h5-mac-app-reopen-later')) localStorage.setItem('h5-mac-app-reopen-later', dismissed);
  }, { hasHandler: handler, language: lang, dismissed: later });
  await page.addInitScript(activityStreamMock);
  await page.route(`${origin}/**`, route => serve(w, route));
  await page.goto(`${origin}/h5`);
  await page.locator('#h5-voice').waitFor({ state: 'attached' });
  return { context, page };
}
const installed = over => world({ appInfo: { addresses: ADDRESSES, app: { ...INSTALLED_OLD, version: '2.101.0', matches_server: true, hash: null, ...over }, server: { version: '2.101.0', install_dir: '/Users/me/t-agent' } } });
const card = page => page.locator('.h5-notice-card', { hasText: 'The T-Agent app was updated' });
const settled = async (page, w) => {
  const end = Date.now() + 5000;
  while (w.reads === 0 && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(w.reads >= 1, 'app-info was read');
  await page.waitForTimeout(300);
};
const record = async page => {
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput?.enabled);
  await page.evaluate(() => document.getElementById('h5-voice').click());
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening');
  await page.waitForTimeout(1600);
  await page.evaluate(() => document.getElementById('h5-voice').click());
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'idle', null, { timeout: 10000 });
};
const REOPEN_SOUND = 'No sound from the microphone. The T-Agent app was updated while it was open: reopen it.';
const SETTINGS_SOUND = 'No sound from the microphone. Check the input device in the system\u2019s sound settings.'.replace('\u2019', "'");

const SCENARIOS = {
  async 'an older app: its version, rebuild, the command and the addresses, each copied'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await openApps(page);
    const section = page.locator('#h5-sec-mac-app');
    await section.waitFor();
    assert.equal(await text(page, '#h5-sec-mac-app-title'), 'Mac app');
    assert.equal(await text(page, '#h5-mac-app-state'), 'Older than the server: rebuild it');
    assert.equal(await text(page, '#h5-mac-app-version'), 'App v2.100.0 \u00b7 Server v2.101.0');
    assert.equal(await text(page, '#h5-mac-app-path'), '/Users/me/Applications/T-Agent.app');
    assert.equal(await text(page, '#h5-mac-app-command'), 'cd /Users/me/t-agent && npm run build:mac-app -- --install');
    assert.equal(await section.locator('.h5-mac-app-label').first().textContent(), 'Rebuild and install it in a terminal on this Mac:');
    assert.equal(await text(page, '#h5-mac-app-addresses-title'), 'Web addresses');
    const labels = await page.locator('#h5-mac-app-addresses .h5-mac-app-label').allTextContents();
    assert.deepEqual(labels, ['This computer', 'Local network (en0)', 'Remote (frp)']);
    for (const [index, entry] of ADDRESSES.entries()) assert.equal(await text(page, `#h5-mac-app-address-${index}`), entry.url);
    // Copy: the command, then an address; the button says Copied.
    const copyCommand = page.locator('#h5-mac-app-command-copy');
    const box = await copyCommand.boundingBox();
    assert.ok(box.height >= 44, `the Copy button is ${box.height}px high`);
    await copyCommand.tap();
    await page.waitForFunction(() => document.getElementById('h5-mac-app-command-copy').textContent === 'Copied');
    await page.locator('#h5-mac-app-address-1-copy').tap();
    await page.waitForFunction(() => window.__copied.length === 2);
    assert.deepEqual(await page.evaluate(() => window.__copied), ['cd /Users/me/t-agent && npm run build:mac-app -- --install', 'http://192.168.1.20:3000']);
    // No sideways scrolling at phone width.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const width = await page.evaluate(() => { const r = document.getElementById('h5-sec-mac-app').getBoundingClientRect(); return r.right; });
    assert.ok(width <= 390, `the card ends at ${width}px`);
    if (SHOTS) {
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, 'mac-app-390.png') });
    }
    await context.close();
  },
  async 'up to date, and a folder with spaces is quoted'(browser) {
    const w = world({ appInfo: { addresses: ADDRESSES.slice(0, 1), app: { ...INSTALLED_OLD, version: '2.101.0', matches_server: true }, server: { version: '2.101.0', install_dir: "/Users/me/My Apps/t-agent's" } } });
    const { context, page } = await open(browser, w);
    await openApps(page);
    await page.locator('#h5-sec-mac-app').waitFor();
    assert.equal(await text(page, '#h5-mac-app-state'), 'Up to date');
    assert.equal(await text(page, '#h5-mac-app-command'), "cd '/Users/me/My Apps/t-agent'\\''s' && npm run build:mac-app -- --install");
    assert.equal(await page.locator('#h5-sec-mac-app .h5-mac-app-label').first().textContent(), 'Build and install it in a terminal on this Mac:');
    assert.equal(await page.locator('#h5-mac-app-addresses .h5-mac-app-label').count(), 1);
    await context.close();
  },
  async 'not installed'(browser) {
    const w = world({ appInfo: { addresses: ADDRESSES, app: { installed: false, path: null, version: null, matches_server: false }, server: { version: '2.101.0', install_dir: '/Users/me/t-agent' } } });
    const { context, page } = await open(browser, w);
    await openApps(page);
    await page.locator('#h5-sec-mac-app').waitFor();
    assert.equal(await text(page, '#h5-mac-app-state'), 'Not installed');
    assert.equal(await page.locator('#h5-mac-app-version').count(), 0);
    assert.equal(await page.locator('#h5-mac-app-path').count(), 0);
    assert.equal(await text(page, '#h5-mac-app-command'), 'cd /Users/me/t-agent && npm run build:mac-app -- --install');
    await context.close();
  },
  async 'nothing on a server that is not macOS, or on an older server'(browser) {
    for (const appInfo of [{ addresses: ADDRESSES, app: null, server: { version: '2.101.0', install_dir: '/srv/t-agent' } }, 404]) {
      const w = world({ appInfo });
      const { context, page } = await open(browser, w);
      await openApps(page);
      await page.waitForFunction(() => true);
      const end = Date.now() + 5000;
      while (w.reads === 0 && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(w.reads >= 1, 'the route was read');
      await page.waitForTimeout(300); // the answer is drawn (or not) right after it arrives
      assert.equal(await page.locator('#h5-sec-mac-app').count(), 0);
      await context.close();
    }
  },
  async 'the status line of the automatic rebuild after an update'(browser) {
    const base = { state: 'idle', at: '2026-11-19T10:00:00.000Z', version: '2.101.0', reason: null, restart_needed: false };
    const cases = [
      [{ ...base, state: 'idle' }, null],
      [{ ...base, state: 'skipped', reason: 'Another T-Agent server is rebuilding the app' }, null],
      [{ ...base, state: 'waiting' }, ['Rebuilding the app for this version\u2026', 'waiting']],
      [{ ...base, state: 'building' }, ['Rebuilding the app for this version\u2026', 'building']],
      [{ ...base, state: 'updated', restart_needed: true }, ['Updated to 2.101.0. Quit and reopen the app to use it.', 'updated']],
      [{ ...base, state: 'updated', restart_needed: false }, ['Updated to 2.101.0.', 'updated']],
      [{ ...base, state: 'failed', reason: 'swiftc was not found. Install the Xcode command line tools: xcode-select --install' }, ['Could not rebuild the app: swiftc was not found. Install the Xcode command line tools: xcode-select --install', 'failed']],
    ];
    for (const [autobuild, expected] of cases) {
      const w = world();
      w.appInfo = { ...w.appInfo, autobuild };
      const { context, page } = await open(browser, w);
      await openApps(page);
      await page.locator('#h5-sec-mac-app').waitFor();
      if (!expected) assert.equal(await page.locator('#h5-mac-app-autobuild').count(), 0, `nothing for ${autobuild.state}`);
      else {
        assert.equal(await text(page, '#h5-mac-app-autobuild-text'), expected[0]);
        assert.equal(await page.locator('#h5-mac-app-autobuild').getAttribute('data-state'), expected[1]);
      }
      // The copy-command row stays in every state (after a failure the person can build by hand).
      assert.equal(await text(page, '#h5-mac-app-command'), 'cd /Users/me/t-agent && npm run build:mac-app -- --install');
      if (SHOTS && autobuild.state === 'failed') {
        await page.locator('#h5-sec-mac-app').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, 'mac-app-failed-390.png') });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await context.close();
    }
    // Not installed: no rebuild line, whatever the state says.
    const absent = world({ appInfo: { addresses: ADDRESSES, app: { installed: false, path: null, version: null, matches_server: false }, server: { version: '2.101.0', install_dir: '/Users/me/t-agent' }, autobuild: { ...base, state: 'failed', reason: 'x' } } });
    const { context, page } = await open(browser, absent);
    await openApps(page);
    await page.locator('#h5-sec-mac-app').waitFor();
    assert.equal(await page.locator('#h5-mac-app-autobuild').count(), 0);
    await context.close();
  },
  async 'an older version built from the current shell code is up to date'(browser) {
    const w = world({ appInfo: { addresses: ADDRESSES, app: { ...INSTALLED_OLD, shell_current: true }, server: { version: '2.101.0', install_dir: '/Users/me/t-agent' } } });
    const { context, page } = await open(browser, w);
    await openApps(page);
    await page.locator('#h5-sec-mac-app').waitFor();
    assert.equal(await text(page, '#h5-mac-app-state'), 'Up to date');
    assert.equal(await text(page, '#h5-mac-app-version'), 'App v2.100.0 \u00b7 Server v2.101.0');
    assert.equal(await page.locator('#h5-sec-mac-app .h5-mac-app-label').first().textContent(), 'Build and install it in a terminal on this Mac:');
    await context.close();
  },
  async 'the Mac app: a notice that stays when the installed build differs, Reopen posts to the app, Later is remembered for that build'(browser) {
    const w = installed();
    const { context, page } = await openApp(browser, w);
    await card(page).waitFor();
    assert.equal(await card(page).locator('.h5-notice-message').textContent(), 'Reopen it to use the new version. Until then the microphone may not work in it.');
    assert.equal(await card(page).locator('.h5-notice-close').count(), 0, 'no close button');
    await card(page).click(); // a click on the card does not take it away
    await page.keyboard.press('Escape');
    await page.waitForTimeout(12000); // longer than any card stays
    assert.equal(await card(page).count(), 1);
    assert.equal(await card(page).locator('[data-action="Reopen"]').isVisible(), true, 'the choices show without the pointer');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'mac-app-reopen-notice.png') });
    await card(page).locator('[data-action="Reopen"]').click();
    await page.waitForFunction(() => window.__posted.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__posted), ['reopen']);
    await card(page).waitFor({ state: 'detached' });
    await page.reload();
    await card(page).waitFor();
    await card(page).locator('[data-action="Later"]').click();
    await card(page).waitFor({ state: 'detached' });
    w.reads = 0;
    await page.reload();
    await settled(page, w);
    assert.equal(await card(page).count(), 0, 'Later hides it for this build');
    w.appInfo.app.version = '2.102.0';
    await page.reload();
    await card(page).waitFor();
    await context.close();
  },
  async 'the Mac app: nothing when the builds match, on a linked engine\u2019s page or in a browser; an app without the handler is told to quit'(browser) {
    for (const [w, options] of [
      [installed(), { appVersion: '2.101.0' }],
      [installed({ hash: 'ab'.repeat(32), version: '2.999.0' }), { build: 'ab'.repeat(32) }],
      [installed({ installed: false, version: null }), {}],
    ]) {
      const { context, page } = await openApp(browser, w, options);
      await settled(page, w);
      assert.equal(await card(page).count(), 0);
      await context.close();
    }
    const linked = installed();
    const { context, page } = await openApp(browser, linked, { origin: ORIGIN });
    await page.waitForTimeout(800);
    assert.deepEqual([linked.reads, await card(page).count()], [0, 0]);
    await context.close();
    const differs = await openApp(browser, installed({ hash: 'cd'.repeat(32) }), { build: 'ab'.repeat(32), appVersion: '2.101.0' });
    await card(differs.page).waitFor();
    await differs.context.close();
    const older = await openApp(browser, installed(), { handler: false });
    await card(older.page).waitFor();
    assert.equal(await card(older.page).locator('.h5-notice-message').textContent(), 'Reopen it to use the new version. Until then the microphone may not work in it. Quit it (\u2318Q) and open it again.');
    assert.equal(await card(older.page).locator('[data-action="Reopen"]').count(), 0);
    assert.equal(await card(older.page).locator('[data-action="Later"]').count(), 1);
    await older.context.close();
  },
  async 'the Mac app: a recording without sound says to reopen it, even after Later'(browser) {
    const w = installed();
    const { context, page } = await openApp(browser, w, { later: '2.101.0' });
    await settled(page, w);
    assert.equal(await card(page).count(), 0);
    await record(page);
    await page.getByText(REOPEN_SOUND).first().waitFor();
    assert.equal(await page.getByText(SETTINGS_SOUND).count(), 0);
    await card(page).waitFor();
    await context.close();
    // The builds match: the usual sentence.
    const same = await openApp(browser, installed(), { appVersion: '2.101.0' });
    await record(same.page);
    await same.page.getByText(SETTINGS_SOUND).first().waitFor();
    assert.equal(await same.page.getByText(REOPEN_SOUND).count(), 0);
    await same.context.close();
  },
  async 'the Mac app: the Settings card says what the notice says, with Reopen; Chinese'(browser) {
    const w = installed();
    w.appInfo.autobuild = { state: 'updated', at: null, version: '2.101.0', reason: null, restart_needed: false };
    const { context, page } = await openApp(browser, w);
    await card(page).waitFor();
    await openGroupByAction(page);
    assert.equal(await text(page, '#h5-mac-app-autobuild-text'), 'Updated to 2.101.0. Quit and reopen the app to use it.');
    await page.locator('#h5-mac-app-reopen').click();
    assert.deepEqual(await page.evaluate(() => window.__posted), ['reopen']);
    await context.close();
    // The running app is the installed one again: the server still says restart_needed, the card does not.
    const done = installed();
    done.appInfo.autobuild = { state: 'updated', at: null, version: '2.101.0', reason: null, restart_needed: true };
    const after = await openApp(browser, done, { appVersion: '2.101.0' });
    await openGroupByAction(after.page);
    assert.equal(await text(after.page, '#h5-mac-app-autobuild-text'), 'Updated to 2.101.0.');
    assert.equal(await after.page.locator('#h5-mac-app-reopen').count(), 0);
    await after.context.close();
    const zh = await openApp(browser, installed(), { lang: 'zh' });
    const notice = zh.page.locator('.h5-notice-card', { hasText: 'T-Agent \u5e94\u7528\u5df2\u66f4\u65b0' });
    await notice.waitFor();
    assert.equal(await notice.locator('.h5-notice-message').textContent(), '\u91cd\u65b0\u6253\u5f00\u540e\u624d\u4f1a\u7528\u4e0a\u65b0\u7248\u672c\u3002\u5728\u8fd9\u4e4b\u524d\uff0c\u5e94\u7528\u91cc\u7684\u9ea6\u514b\u98ce\u53ef\u80fd\u7528\u4e0d\u4e86\u3002');
    assert.deepEqual(await notice.locator('.h5-notice-action-button').allTextContents(), ['\u91cd\u65b0\u6253\u5f00', '\u7a0d\u540e']);
    await record(zh.page);
    await zh.page.getByText('\u9ea6\u514b\u98ce\u6ca1\u6709\u58f0\u97f3\u3002T-Agent \u5e94\u7528\u5728\u6253\u5f00\u671f\u95f4\u88ab\u66f4\u65b0\u4e86\uff0c\u8bf7\u91cd\u65b0\u6253\u5f00\u5b83\u3002').first().waitFor();
    await zh.context.close();
  },
  async 'Chinese'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { lang: 'zh' });
    await page.locator('#h5-open-tasks').waitFor();
    await page.evaluate(() => window.H5UI.actions.openSettings());
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    await openGroup(page, 'apps');
    await page.locator('#h5-sec-mac-app').waitFor();
    assert.equal(await text(page, '#h5-sec-mac-app-title'), 'Mac \u5e94\u7528');
    assert.equal(await text(page, '#h5-mac-app-state'), '\u6bd4\u670d\u52a1\u65e7\uff1a\u8bf7\u91cd\u65b0\u6784\u5efa');
    assert.deepEqual(await page.locator('#h5-mac-app-addresses .h5-mac-app-label').allTextContents(), ['\u672c\u673a', '\u5c40\u57df\u7f51 (en0)', '\u8fdc\u7a0b\uff08frp\uff09']);
    await context.close();
    // The rebuild lines in Chinese, the reason included.
    const zh = {
      waiting: [{ state: 'waiting' }, '\u6b63\u5728\u4e3a\u8fd9\u4e2a\u7248\u672c\u91cd\u65b0\u6784\u5efa\u5e94\u7528\u2026'],
      updated: [{ state: 'updated', restart_needed: true }, '\u5df2\u66f4\u65b0\u5230 2.101.0\u3002\u9000\u51fa\u5e94\u7528\u518d\u91cd\u65b0\u6253\u5f00\u540e\u751f\u6548\u3002'],
      failed: [{ state: 'failed', reason: 'swiftc was not found. Install the Xcode command line tools: xcode-select --install' }, '\u65e0\u6cd5\u91cd\u65b0\u6784\u5efa\u5e94\u7528\uff1a\u672a\u627e\u5230 swiftc\u3002\u8bf7\u5b89\u88c5 Xcode \u547d\u4ee4\u884c\u5de5\u5177\uff1axcode-select --install'],
    };
    for (const [over, expected] of Object.values(zh)) {
      const wz = world();
      wz.appInfo = { ...wz.appInfo, autobuild: { at: null, version: '2.101.0', reason: null, restart_needed: false, ...over } };
      const opened = await open(browser, wz, { lang: 'zh' });
      await opened.page.locator('#h5-open-tasks').waitFor();
      await opened.page.evaluate(() => window.H5UI.actions.openSettings());
      await opened.page.locator('#h5-settings').waitFor({ state: 'visible' });
      await openGroup(opened.page, 'apps');
      await opened.page.locator('#h5-mac-app-autobuild').waitFor();
      await opened.page.waitForFunction(value => document.getElementById('h5-mac-app-autobuild-text').textContent === value, expected).catch(() => {});
      assert.equal(await text(opened.page, '#h5-mac-app-autobuild-text'), expected);
      await opened.context.close();
    }
  },
};

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      await run(browser);
      console.log(`  ok: ${name}`);
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('Mac app settings card passed.');
})().catch(error => { console.error(error); process.exit(1); });
