// "Android app" in Settings → Apps (scripts/h5-shell/AndroidApp.jsx; "Getting the app" in docs/design/android-app.md) in real Chromium at 412px,
// with GET /api/system/android-app and POST /api/system/app-pairing mocked: "Get the app" offers the APK this engine built (or says how to build
// it), "Sign in the app" shows the one-time code, with "Open in the app" (the t-agent:// link) on an Android phone only; a refused request says
// why in the Android app's words; inside the Android app (its web message listeners on the window) the part offers "App settings" instead, the
// iPhone part is gone, links go through the app and Touch, sound and vibration offers the four strengths played through it; there the page's Settings button (the
// bottom navigation, openSettings without a target) opens the app's native settings (`tagentApp` `settings`) and the sheet opens only as "Service settings"
// (openServiceSettings, ?settings=service). The cards of the skip rules and the VPN left the page: a line says they are edited in the app, and an old link to them
// (?settings=vpn, ?settings=skip-rules) lands on the Android app part.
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
const QR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><path d="M0 0h7v7H0z"/></svg>';

const LINK = 't-agent://pair?d=eyJ2IjoxfQ';
function world(over = {}) {
  return { pairs: 0, answer: null, apk: { available: true, version: '2.214.0', size: 6396314, built_at: '2026-12-07T04:00:00.000Z', sha256: null, file_name: 't-agent-2.214.0.apk', release_url: 'https://github.com/owner/repo/releases/tag/v2.214.0' }, ...over };
}
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function serve(w, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/system/app-pairing' && request.method() === 'POST') {
    w.pairs += 1;
    if (w.answer) return json(route, w.answer.body, w.answer.status);
    return json(route, { link: `${LINK}${w.pairs}`, qr_svg: QR, expires_at: Date.now() + (w.ttl || 5 * 60 * 1000), urls: ['https://t01.example.com', 'http://192.168.1.20:3000'] });
  }
  if (pathname === '/api/system/android-app') {
    w.asks = (w.asks || 0) + 1;
    return json(route, w.answers ? w.answers[Math.min(w.asks, w.answers.length) - 1] : w.apk); // `answers`: one answer per ask, the last one stays
  }
  if (pathname === '/api/system/app-info') return json(route, { addresses: [], app: null, server: { version: '2.101.0', install_dir: '/srv/t-agent' } });
  if (pathname === '/api/system/version') return json(route, { app_version: '2.101.0', boot_id: 'boot-a', engine_name: 'T01', restart: { supported: true, reason: null } });
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.101.0', remote_version: '2.101.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [] });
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
// `oldBuild`: an app from before its native settings (no `T-AgentSettings/1` in its user agent).
async function open(browser, w, { lang = 'en', app = false, android = true, oldBuild = false } = {}) {
  const appAgent = `${ANDROID_UA} T-AgentAndroid/2.214.0${oldBuild ? '' : ' T-AgentSettings/1'}`;
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, ...(android ? { userAgent: app ? appAgent : ANDROID_UA } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ language, inApp }) => {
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
    if (inApp) {
      // The Android app's web message listeners (apps/android: WebView puts each on the window by its name); every message is kept.
      window.__posted = [];
      for (const name of ['tagentOpen', 'tagentHaptic', 'tagentKeyboard', 'tagentApp']) window[name] = { postMessage: body => window.__posted.push([name, body]) };
    }
  }, { language: lang, inApp: app });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}
async function openInfo(page) {
  await page.locator('#h5-open-tasks').waitFor();
  // Inside the app the page's own Settings button opens the app's native settings; their "Service settings" opens this sheet (openServiceSettings).
  await page.evaluate(() => (window.H5UI.actions.settingsInApp() ? window.H5UI.actions.openServiceSettings() : window.H5UI.actions.openSettings()));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'apps');
  await page.locator('#h5-sec-android-app').waitFor();
}
const text = (page, selector) => page.locator(selector).textContent();
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const SCENARIOS = {
  async 'a phone browser: the APK of this engine, then a code with Open in the app'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await openInfo(page);
    assert.equal(await text(page, '#h5-sec-android-app-title'), 'Android app');
    assert.equal(await page.locator('#h5-sec-iphone-app').count(), 1, 'the iPhone part stays in a browser');
    await page.locator('#h5-android-app-download').waitFor();
    assert.equal(await text(page, '#h5-android-app-version'), 'Version 2.214.0 \u00b7 6.1 MB');
    const download = await page.locator('#h5-android-app-download').evaluate(node => ({ href: node.getAttribute('href'), name: node.getAttribute('download'), h: node.getBoundingClientRect().height }));
    assert.deepEqual([download.href, download.name], ['/api/system/android-app/apk', 't-agent-2.214.0.apk']);
    assert.ok(download.h >= 44, 'a 44px target');
    // "Release page": a text link to the engine's GitHub Release, next to Download, in a new tab.
    const release = await page.locator('#h5-android-app-release').evaluate(node => ({ text: node.textContent, href: node.getAttribute('href'), target: node.getAttribute('target'), rel: node.getAttribute('rel'), h: node.getBoundingClientRect().height }));
    assert.deepEqual([release.text, release.href, release.target, release.rel], ['Release page', 'https://github.com/owner/repo/releases/tag/v2.214.0', '_blank', 'noopener noreferrer']);
    assert.ok(release.h >= 44, 'a 44px target');
    await page.locator('#h5-android-app-pair').tap();
    await page.locator('#h5-android-app-qr').waitFor();
    assert.equal(w.pairs, 1);
    const openApp = await page.locator('#h5-android-app-open').evaluate(node => ({ href: node.getAttribute('href'), tag: node.tagName }));
    assert.deepEqual(openApp, { href: `${LINK}1`, tag: 'A' });
    const items = await page.locator('#h5-android-app-code li').allTextContents();
    assert.deepEqual(items, ['https://t01.example.com', 'http://192.168.1.20:3000']);
    await page.locator('#h5-android-app-copy').tap();
    await page.waitForFunction(() => document.getElementById('h5-android-app-copy').textContent === 'Copied');
    assert.deepEqual(await page.evaluate(() => window.__copied), [`${LINK}1`]);
    assert.equal(await noOverflow(page), true);
    if (SHOTS) {
      await page.locator('#h5-sec-android-app').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, 'android-app-412.png') });
    }
    await context.close();
  },
  async 'no APK yet: how to build it; a computer gets no Open in the app'(browser) {
    const w = world({ apk: { available: false, release_url: null } });
    const { context, page } = await open(browser, w, { android: false });
    await openInfo(page);
    await page.locator('#h5-android-app-none').waitFor();
    assert.equal(await page.locator('#h5-android-app-release').count(), 0, 'no link without a release_url');
    assert.equal(await text(page, '#h5-android-app-none'), 'No app is built on this engine yet. On the computer that runs it, in the install folder: npm run build:android');
    assert.equal(await page.locator('#h5-android-app-download').count(), 0);
    await page.locator('#h5-android-app-pair').tap();
    await page.locator('#h5-android-app-qr').waitFor();
    assert.equal(await page.locator('#h5-android-app-open').count(), 0, 'Open in the app only on an Android phone');
    await context.close();
  },
  async 'the engine is getting the app from GitHub: a hint, asked again, then the download'(browser) {
    const ready = { available: true, version: '2.215.0', size: 6396314, built_at: '2026-12-07T04:00:00.000Z', sha256: null, file_name: 't-agent-2.215.0.apk', source: 'github' };
    const w = world({ answers: [{ available: false, fetching: true }, { available: false, fetching: true }, { available: false, fetching: true, fetch_received: 12 * 1048576, fetch_total: 29 * 1048576 }, ready] });
    const { context, page } = await open(browser, w);
    await openInfo(page);
    await page.locator('#h5-android-app-fetching').waitFor();
    assert.equal(await text(page, '#h5-android-app-fetching'), 'Getting the app of this version\u2026');
    assert.equal(await page.locator('#h5-android-app-download').count(), 0, 'no download while it is fetched');
    assert.equal(await page.locator('#h5-android-app-none').count(), 0);
    // It asks again every 3 seconds until the engine has the app, with the bytes so far once the engine knows them.
    await page.waitForFunction(() => /of 29\.0 MB$/.test(document.querySelector('#h5-android-app-fetching')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await text(page, '#h5-android-app-fetching'), 'Getting the app of this version\u2026 12.0 MB of 29.0 MB');
    await page.locator('#h5-android-app-download').waitFor({ timeout: 15000 });
    assert.equal(await page.locator('#h5-android-app-fetching').count(), 0);
    assert.equal(await text(page, '#h5-android-app-version'), 'Version 2.215.0 \u00b7 6.1 MB');
    assert.ok(w.asks >= 3, `asked ${w.asks} times`);
    const asks = w.asks;
    await page.waitForTimeout(3500);
    assert.equal(w.asks, asks, 'no more asking once the app is there');
    await context.close();
  },
  async 'a failed fetch says why and how to build the app; the Chinese text'(browser) {
    const w = world({ apk: { available: false, fetch_error: 'ANDROID_APP_NOT_RELEASED', release_url: 'https://github.com/owner/repo/releases/tag/v2.214.0' } });
    const { context, page } = await open(browser, w);
    await openInfo(page);
    await page.locator('#h5-android-app-none').waitFor();
    assert.equal(await page.locator('#h5-android-app-release').getAttribute('href'), 'https://github.com/owner/repo/releases/tag/v2.214.0', 'the last resort is shown when the engine cannot offer the app');
    // Only a GitHub Release page counts: another address in the answer is not shown.
    const odd = world({ apk: { available: false, release_url: 'https://evil.example.com/owner/repo/releases/tag/v2.214.0' } });
    const oddPage = await open(browser, odd);
    await openInfo(oddPage.page);
    await oddPage.page.locator('#h5-android-app-none').waitFor();
    assert.equal(await oddPage.page.locator('#h5-android-app-release').count(), 0);
    await oddPage.context.close();
    assert.equal(await text(page, '#h5-android-app-none'), 'The app of this version could not be downloaded (ANDROID_APP_NOT_RELEASED). It is tried again in a minute, from where it stopped. Or, on the computer that runs this engine, in the install folder: npm run build:android');
    assert.equal(await page.locator('#h5-android-app-fetching').count(), 0);
    const asks = w.asks;
    await page.waitForTimeout(3500);
    assert.equal(w.asks, asks, 'after a failure it asks again only every 20 seconds (the engine retries by itself after a minute)');
    await context.close();
    // A delta: the bytes to fetch, and the whole app's size (fetch_size), translated.
    const zh = world({ answers: [{ available: false, fetching: true, fetch_received: 12 * 1048576, fetch_total: 29 * 1048576, fetch_size: 40 * 1048576, release_url: 'https://github.com/owner/repo/releases/tag/v2.214.0' }] });
    const chinese = await open(browser, zh, { lang: 'zh' });
    await openInfo(chinese.page);
    await chinese.page.locator('#h5-android-app-fetching').waitFor();
    assert.match(await text(chinese.page, '#h5-android-app-fetching'), /[\u4e00-\u9fff].*12\.0 MB.*29\.0 MB.*40\.0 MB/, 'translated, with the progress of a delta');
    assert.doesNotMatch(await text(chinese.page, '#h5-android-app-fetching'), /changed parts|the app is/, 'nothing left in English');
    assert.equal(await text(chinese.page, '#h5-android-app-release'), '\u53d1\u5e03\u9875\u9762', 'the release page link is translated');
    await chinese.context.close();
  },
  async 'a refused request says why, in the Android app\'s words'(browser) {
    const w = world({ answer: { status: 409, body: { error: 'APP_PAIR_NOT_AVAILABLE' } } });
    const { context, page } = await open(browser, w);
    await openInfo(page);
    await page.locator('#h5-android-app-pair').tap();
    await page.locator('#h5-android-app-error').waitFor();
    assert.equal(await text(page, '#h5-android-app-error'), 'The Android app signs in like a browser, so this T-Agent needs access with an authenticator first (the login of remote access).');
    // The skip rules and the VPN are edited in the app: one line says so; an old link to their cards lands here.
    assert.equal(await page.locator('#h5-sec-vpn, #h5-sec-skip-rules').count(), 0, 'the cards left the page');
    assert.equal(await text(page, '#h5-android-app-moved'), 'VPN subscription and skip-ad rules: edit this in the Android app: Settings \u203a VPN / Skip ads.');
    await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
    await page.locator('#h5-settings').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.H5UI.actions.openSettings('vpn'));
    await page.locator('#h5-android-app-moved').waitFor({ state: 'visible' });
    await context.close();
  },
  async 'inside the Android app: App settings, no iPhone part, four strengths and links through the app'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { app: true });
    // The page's Settings button (the bottom navigation) asks the app for its native settings; the sheet stays closed.
    await page.locator('#h5-open-tasks').waitFor();
    await page.locator('#h5-bnav [data-view="settings"]').tap();
    await page.waitForFunction(() => window.__posted.some(([name, body]) => name === 'tagentApp' && body === 'settings'));
    // `edge:ready` is posted once when the page is drawn, to every version of the app (docs/design/android-edge-drawer.md).
    assert.deepEqual(await page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentApp')), [['tagentApp', 'edge:ready'], ['tagentApp', 'settings']]);
    assert.equal(await page.locator('#h5-settings').isVisible(), false, 'the page\'s own sheet does not open');
    await page.evaluate(() => { window.__posted.length = 0; });
    // An older build of the app (no native settings) keeps the page's sheet behind the button.
    const old = await open(browser, world(), { app: true, oldBuild: true });
    await old.page.locator('#h5-open-tasks').waitFor();
    await old.page.locator('#h5-bnav [data-view="settings"]').tap();
    await old.page.locator('#h5-settings').waitFor();
    assert.deepEqual(await old.page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentApp')), [['tagentApp', 'edge:ready']], 'an old app is not asked for its settings; it ignores edge:ready');
    await old.context.close();
    await openInfo(page);
    assert.equal(await text(page, '#h5-android-app-moved'), 'VPN subscription and skip-ad rules: edit this in the Android app: Settings \u203a VPN / Skip ads.');
    assert.equal(await page.locator('#h5-sec-vpn, #h5-sec-skip-rules').count(), 0, 'the cards moved into the app');
    assert.equal(await page.locator('#h5-android-app-pair').count(), 0, 'no pairing code inside the app');
    assert.equal(await page.locator('#h5-android-app-download').count(), 0, 'no download inside the app');
    assert.equal(await page.locator('#h5-sec-iphone-app').count(), 0, 'no iPhone part inside the Android app');
    await page.locator('#h5-android-app-settings').tap();
    await page.waitForFunction(() => window.__posted.some(([name]) => name === 'tagentApp'));
    assert.deepEqual(await page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentApp')), [['tagentApp', 'settings']]);
    // Links go to the app's handler; the drafts name this client "Android app".
    assert.equal(await page.evaluate(() => OpenLink.environment(window).app && OpenLink.environment(window).platform), 'android');
    await page.evaluate(() => OpenLink.open('https://example.com/docs'));
    assert.deepEqual(await page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentOpen')), [['tagentOpen', 'https://example.com/docs']]);
    await openGroup(page, 'sound-vibration');
    await page.locator('#h5-sec-key-haptics').waitFor();
    const strong = page.locator('#h5-key-haptics-strong');
    await strong.waitFor();
    await strong.check();
    await page.waitForFunction(() => window.__posted.some(([name, body]) => name === 'tagentHaptic' && body === 'strong'));
    assert.equal(w.pairs, 0);
    await context.close();
  },
  async 'Chinese'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { lang: 'zh' });
    await openInfo(page);
    assert.equal(await text(page, '#h5-sec-android-app-title'), 'Android \u5e94\u7528');
    await page.locator('#h5-android-app-download').waitFor();
    assert.equal(await text(page, '#h5-android-app-download'), '\u4e0b\u8f7d\u5e94\u7528');
    await page.locator('#h5-android-app-pair').tap();
    await page.locator('#h5-android-app-open').waitFor();
    assert.equal(await text(page, '#h5-android-app-open'), '\u5728\u5e94\u7528\u4e2d\u6253\u5f00');
    await context.close();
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
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('Android app settings part passed.');
})().catch(error => { console.error(error); process.exit(1); });
