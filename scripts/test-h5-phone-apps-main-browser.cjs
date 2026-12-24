// The phone apps work only with the main engine ("Phone apps" in "Main engine" of docs/design/settings-sync.md; "The Apps group" in
// docs/design/linked-device-settings.md) in real Chromium at 412px, with GET /api/main-engine mocked:
// - in a browser on an engine that is not the main one, Settings › Apps has one line naming the main engine and "Open <name> in the browser",
//   and no iPhone or Android part; no screen covers the page;
// - inside the Android app and the iPhone app on that engine, a full-screen screen covers the page (scripts/h5-shell/PhoneAppGate.jsx): it names
//   the main engine, says how to connect and that App settings has sign out; "App settings" posts `settings` to the app;
// - on the main engine, with no main marked and with an older server (404), the parts are there and the apps are not covered;
// - in Chinese.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const { openGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

const SELF = { instance_id: '11111111-1111-4111-8111-111111111111', name: 'T01' };
const MAIN = { instance_id: '22222222-2222-4222-8222-222222222222', name: 'B01' };
const candidates = [{ ...SELF, self: true, online: true, supported: true, company_computer: false, reason: null }, { ...MAIN, self: false, online: true, supported: true, company_computer: false, reason: null }];
// The answers of GET /api/main-engine.
const VIEWS = {
  elsewhere: { main: { ...MAIN, self: false, online: true, linked: true, supported: true }, candidates, apps_main: { ...MAIN, url: 'https://b01.example.com' } },
  elsewhereNoUrl: { main: { ...MAIN, self: false, online: true, linked: true, supported: true }, candidates, apps_main: { ...MAIN, url: null } },
  self: { main: { ...SELF, self: true, online: true, linked: true, supported: true }, candidates, apps_main: null },
  none: { main: null, candidates, apps_main: null },
  old: 404,
};
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function serve(w, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/main-engine') {
    w.reads += 1;
    const view = VIEWS[w.view];
    return view === 404 ? json(route, { error: 'Not found' }, 404) : json(route, view);
  }
  if (pathname === '/api/system/android-app') return json(route, { available: false });
  if (pathname === '/api/system/app-info') return json(route, { addresses: [], app: null, server: { version: '2.230.0', install_dir: '/srv/t-agent' } });
  if (pathname === '/api/system/version') return json(route, { app_version: '2.230.0', boot_id: 'boot-a', engine_name: 'T01', restart: { supported: true, reason: null } });
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.230.0', remote_version: '2.230.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [] });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'T01', default_name: 't01', custom: true });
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

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
// `app`: null (a browser), 'android' (its web message listeners on the window) or 'iphone' (WebKit's script message handlers).
async function open(browser, w, { lang = 'en', app = null } = {}) {
  const agent = app === 'android' ? `${ANDROID_UA} T-AgentAndroid/2.229.0` : app === 'iphone' ? `${ANDROID_UA} T-AgentiOS/2.229.0` : ANDROID_UA;
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: agent });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ language, kind }) => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1');
    if (language === 'zh') localStorage.setItem('ta-lang', 'zh');
    window.__posted = [];
    if (kind === 'android') {
      for (const name of ['tagentOpen', 'tagentHaptic', 'tagentKeyboard', 'tagentApp']) window[name] = { postMessage: body => window.__posted.push([name, body]) };
    } else if (kind === 'iphone') {
      const handlers = {};
      for (const name of ['tagentOpen', 'tagentHaptic', 'tagentApp']) handlers[name] = { postMessage: body => window.__posted.push([name, body]) };
      window.webkit = { messageHandlers: handlers };
    }
  }, { language: lang, kind: app });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-open-tasks').waitFor({ state: 'attached' });
  return { context, page };
}
async function openApps(page) {
  // Inside an app the page's Settings button opens the app's native settings; the sheet opens as its "Service settings" (openServiceSettings).
  await page.evaluate(() => (window.H5UI.actions.settingsInApp() ? window.H5UI.actions.openServiceSettings() : window.H5UI.actions.openSettings()));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'apps');
  await page.locator('#h5-sec-phone-apps, #h5-sec-android-app').first().waitFor();
}
const text = (page, selector) => page.locator(selector).textContent();
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const settle = page => page.waitForTimeout(300);

const SCENARIOS = {
  async 'a browser on an engine that is not the main one: one line in Settings › Apps with the link, no phone parts, nothing covers the page'(browser) {
    const w = { view: 'elsewhere', reads: 0 };
    const { context, page } = await open(browser, w);
    await openApps(page);
    assert.equal(await text(page, '#h5-phone-apps-main'), 'The phone apps work only with B01, the main engine. Set them up in Settings there.');
    const link = page.locator('#h5-phone-apps-open-main');
    assert.equal(await link.textContent(), 'Open B01 in the browser');
    assert.equal(await link.getAttribute('href'), 'https://b01.example.com');
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.ok((await link.boundingBox()).height >= 44, 'a 44px target');
    for (const part of ['#h5-sec-iphone-app', '#h5-sec-android-app']) assert.equal(await page.locator(part).count(), 0, `${part} is not drawn`);
    assert.equal(await page.locator('#h5-app-gate').count(), 0, 'a browser is never covered');
    assert.equal(await noOverflow(page), true);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'phone-apps-note-412.png') });
    // Without a known address of the main engine: the line only.
    w.view = 'elsewhereNoUrl';
    await page.reload();
    await page.locator('#h5-open-tasks').waitFor({ state: 'attached' });
    await openApps(page);
    assert.match(await text(page, '#h5-phone-apps-main'), /^The phone apps work only with B01/);
    assert.equal(await page.locator('#h5-phone-apps-open-main').count(), 0);
    await context.close();
  },

  async 'the Android app on that engine: the screen covers the page, names the main engine, and App settings opens the app\'s settings'(browser) {
    const w = { view: 'elsewhere', reads: 0 };
    const { context, page } = await open(browser, w, { app: 'android' });
    const gate = page.locator('#h5-app-gate');
    await page.locator('#h5-app-gate-title').waitFor();
    assert.equal(await text(page, '#h5-app-gate-title'), 'Sign in to the main engine');
    assert.equal(await text(page, '#h5-app-gate-text'), 'The T-Agent app works only with B01, the main engine. This engine can no longer be used in the app.');
    assert.equal(await text(page, '#h5-app-gate-steps'), 'To keep using the app, make a pairing code in Settings › Apps on B01. Then open App settings here, choose Account and security › Connect to another T-Agent and scan the code. Account and security also has Sign out of this app.');
    const paper = await page.locator('#h5-app-gate .MuiDialog-paper').boundingBox();
    assert.deepEqual([paper.x, paper.y, paper.width, paper.height], [0, 0, 412, 915], 'full screen');
    assert.equal(await page.locator('#h5-app-gate-title').evaluate(node => node.tagName), 'H2');
    // No way around it: Escape does nothing, and the page under it cannot be reached.
    await page.keyboard.press('Escape');
    await settle(page);
    assert.equal(await gate.count(), 1);
    assert.equal(await page.evaluate(() => { const el = document.elementFromPoint(200, 450); return Boolean(el && el.closest('#h5-app-gate')); }), true, 'the screen is on top');
    const openMain = page.locator('#h5-app-gate-open-main');
    assert.equal(await openMain.textContent(), 'Open B01 in the browser');
    assert.equal(await openMain.getAttribute('href'), 'https://b01.example.com');
    const settings = page.locator('#h5-app-gate-settings');
    assert.equal(await settings.textContent(), 'App settings');
    for (const button of [openMain, settings]) assert.ok((await button.boundingBox()).height >= 44, 'a 44px target');
    await settings.tap();
    assert.deepEqual(await page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentApp')), [['tagentApp', 'edge:ready'], ['tagentApp', 'settings']]);
    assert.equal(await noOverflow(page), true);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'phone-apps-gate-android-412.png') });
    // The mark moves to this engine: the next load serves the app again.
    w.view = 'self';
    await page.reload();
    await page.locator('#h5-open-tasks').waitFor({ state: 'attached' });
    await openApps(page);
    assert.equal(await gate.count(), 0, 'this engine is the main one now');
    await page.locator('#h5-sec-android-app').waitFor();
    await context.close();
  },

  async 'the iPhone app on that engine: the same screen, App settings through WebKit, no link without an address'(browser) {
    const w = { view: 'elsewhereNoUrl', reads: 0 };
    const { context, page } = await open(browser, w, { app: 'iphone' });
    await page.locator('#h5-app-gate-title').waitFor();
    assert.match(await text(page, '#h5-app-gate-text'), /^The T-Agent app works only with B01, the main engine\./);
    assert.equal(await page.locator('#h5-app-gate-open-main').count(), 0);
    await page.locator('#h5-app-gate-settings').tap();
    assert.deepEqual(await page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentApp')), [['tagentApp', 'settings']], 'edge:ready is for the Android app only');
    await context.close();
  },

  async 'the main engine, no mark and an older server: the parts are there and the apps are not covered'(browser) {
    for (const view of ['self', 'none', 'old']) {
      for (const app of [null, 'android']) {
        const w = { view, reads: 0 };
        const { context, page } = await open(browser, w, { app });
        await openApps(page);
        await page.locator('#h5-sec-android-app').waitFor();
        assert.equal(await page.locator('#h5-phone-apps-main').count(), 0, `${view}: no note`);
        assert.equal(await page.locator('#h5-sec-iphone-app').count(), app ? 0 : 1, `${view}: the iPhone part in a browser only`);
        assert.equal(await page.locator('#h5-app-gate').count(), 0, `${view} ${app || 'browser'}: not covered`);
        assert.ok(w.reads >= 1, `${view}: the page asked`);
        await context.close();
      }
    }
  },

  async 'Chinese'(browser) {
    const w = { view: 'elsewhere', reads: 0 };
    const { context, page } = await open(browser, w, { lang: 'zh' });
    await openApps(page);
    const note = await text(page, '#h5-phone-apps-main');
    assert.match(note, /B01/);
    assert.match(note, /[\u4e00-\u9fff]/);
    assert.doesNotMatch(note, /works only/);
    assert.match(await text(page, '#h5-phone-apps-open-main'), /B01/);
    assert.doesNotMatch(await text(page, '#h5-phone-apps-open-main'), /Open/);
    assert.equal(await text(page, '#h5-settings-page-title'), '\u624b\u673a\u4e0e Mac \u5e94\u7528');
    await context.close();
    const inApp = await open(browser, { view: 'elsewhere', reads: 0 }, { lang: 'zh', app: 'android' });
    await inApp.page.locator('#h5-app-gate-title').waitFor();
    for (const selector of ['#h5-app-gate-title', '#h5-app-gate-text', '#h5-app-gate-steps', '#h5-app-gate-settings', '#h5-app-gate-open-main']) {
      const value = await text(inApp.page, selector);
      assert.match(value, /[\u4e00-\u9fff]/, `${selector} is translated: ${value}`);
    }
    assert.match(await text(inApp.page, '#h5-app-gate-text'), /B01/);
    assert.match(await text(inApp.page, '#h5-app-gate-steps'), /B01/);
    if (SHOTS) await inApp.page.screenshot({ path: path.join(SHOTS, 'phone-apps-gate-zh-412.png') });
    await inApp.context.close();
  },
};

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      await run(browser);
      console.log(`  ok: ${name}`);
    }
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
  console.log('phone apps main engine browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
