// "iPhone app" in Settings → Info (scripts/h5-shell/IphoneApp.jsx; "Pairing" in docs/design/ios-app.md) in real Chromium at 390px, with
// POST /api/system/app-pairing mocked: "Show a pairing code" draws the QR code (the server's SVG as a picture), the addresses and the linked engine
// it names, the countdown, Copy setup link and New code; an expired code hides the QR code; a refused request says why; inside the iPhone app
// (its script message handlers) the part offers "App settings" instead, and Sound and vibration offers the four strengths, played through the app.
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
  return { pairs: 0, answer: null, ...over };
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
    return json(route, { link: `${LINK}${w.pairs}`, qr_svg: QR, expires_at: Date.now() + (w.ttl || 5 * 60 * 1000), urls: ['https://t01.example.com', 'http://192.168.1.20:3000'], linked: ['K01'] });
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

async function open(browser, w, { lang = 'en', app = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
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
      // The iPhone app's script message handlers (apps/ios); every message is kept for the checks.
      window.__posted = [];
      const handler = name => ({ postMessage: body => window.__posted.push([name, body]) });
      window.webkit = { messageHandlers: { tagentOpen: handler('tagentOpen'), tagentHaptic: handler('tagentHaptic'), tagentKeyboard: handler('tagentKeyboard'), tagentApp: handler('tagentApp') } };
    }
  }, { language: lang, inApp: app });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}
async function openDevices(page) {
  await page.locator('#h5-open-tasks').waitFor();
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'info');
  await page.waitForFunction(() => (document.getElementById('h5-engine-local-version') || {}).textContent === 'v2.101.0');
}
async function openInfo(page) {
  await page.locator('#h5-open-tasks').waitFor();
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'info');
  await page.locator('#h5-sec-iphone-app').waitFor();
}
const text = (page, selector) => page.locator(selector).textContent();
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const SCENARIOS = {
  async 'a browser shows a pairing code: QR, addresses, linked engine, countdown, copy and a new code'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await openInfo(page);
    assert.equal(await text(page, '#h5-sec-iphone-app-title'), 'iPhone app');
    const show = page.locator('#h5-iphone-app-pair');
    assert.ok((await show.boundingBox()).height >= 44, 'a 44px target');
    await show.tap();
    await page.locator('#h5-iphone-app-qr').waitFor();
    assert.equal(w.pairs, 1);
    const qr = await page.locator('#h5-iphone-app-qr').evaluate(node => ({ src: node.getAttribute('src'), w: node.getBoundingClientRect().width, alt: node.alt, ok: node.complete && node.naturalWidth > 0 }));
    assert.ok(qr.src.startsWith('data:image/svg+xml;charset=utf-8,'), qr.src.slice(0, 40));
    assert.equal(qr.w, 200);
    assert.equal(qr.alt, 'Pairing code');
    const items = await page.locator('#h5-iphone-app-code li').allTextContents();
    assert.deepEqual(items, ['https://t01.example.com', 'http://192.168.1.20:3000', 'Used when this one is down: K01']);
    assert.match(await text(page, '#h5-iphone-app-left'), /^Code expires in [45]:\d\d$/);
    await page.locator('#h5-iphone-app-copy').tap();
    await page.waitForFunction(() => document.getElementById('h5-iphone-app-copy').textContent === 'Copied');
    assert.deepEqual(await page.evaluate(() => window.__copied), [`${LINK}1`]);
    await page.locator('#h5-iphone-app-new').tap();
    await page.waitForFunction(() => document.getElementById('h5-iphone-app-copy') && document.getElementById('h5-iphone-app-copy').textContent === 'Copy setup link');
    assert.equal(w.pairs, 2);
    assert.equal(await noOverflow(page), true);
    if (SHOTS) {
      await page.locator('#h5-sec-iphone-app').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, 'iphone-app-390.png') });
    }
    await context.close();
  },
  async 'an expired code hides the QR code and asks for a new one'(browser) {
    const w = world({ ttl: 1500 });
    const { context, page } = await open(browser, w);
    await openInfo(page);
    await page.locator('#h5-iphone-app-pair').tap();
    await page.locator('#h5-iphone-app-qr').waitFor();
    await page.waitForFunction(() => document.getElementById('h5-iphone-app-left').textContent === 'This code has expired. Make a new one.', null, { timeout: 5000 });
    assert.equal(await page.locator('#h5-iphone-app-qr').count(), 0);
    assert.equal(await page.locator('#h5-iphone-app-copy').count(), 0);
    w.ttl = 0;
    await page.locator('#h5-iphone-app-new').tap();
    await page.locator('#h5-iphone-app-qr').waitFor();
    await context.close();
  },
  async 'a refused request says why'(browser) {
    for (const [error, expected] of [
      ['APP_PAIR_NOT_AVAILABLE', 'The iPhone app signs in like a browser, so this T-Agent needs access with an authenticator first (the login of remote access).'],
      ['APP_PAIR_NO_ADDRESS', 'This T-Agent has no address a phone can reach: open this page on its local network or remote address, not on 127.0.0.1.'],
      ['APP_PAIR_FAILED', 'Could not make a pairing code. Try again.'],
    ]) {
      const w = world({ answer: { status: error === 'APP_PAIR_FAILED' ? 500 : 409, body: { error } } });
      const { context, page } = await open(browser, w);
      await openInfo(page);
      await page.locator('#h5-iphone-app-pair').tap();
      await page.locator('#h5-iphone-app-error').waitFor();
      assert.equal(await text(page, '#h5-iphone-app-error'), expected);
      assert.equal(await page.locator('#h5-iphone-app-qr').count(), 0);
      await context.close();
    }
  },
  async 'inside the iPhone app: App settings, and four vibration strengths played by the app'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { app: true });
    await openInfo(page);
    assert.equal(await page.locator('#h5-iphone-app-pair').count(), 0, 'no pairing code inside the app');
    await page.locator('#h5-iphone-app-settings').tap();
    await page.waitForFunction(() => window.__posted.some(([name]) => name === 'tagentApp'));
    assert.deepEqual(await page.evaluate(() => window.__posted.filter(([name]) => name === 'tagentApp')), [['tagentApp', 'settings']]);
    await openGroup(page, 'sound-vibration');
    await page.locator('#h5-sec-key-haptics').waitFor();
    assert.equal(await page.locator('#h5-key-haptics-switch').count(), 0, 'not the one-switch row of Safari');
    const medium = page.locator('#h5-key-haptics-medium');
    await medium.waitFor();
    await medium.check();
    await page.waitForFunction(() => window.__posted.some(([name, body]) => name === 'tagentHaptic' && body === 'medium'));
    assert.equal(w.pairs, 0);
    if (SHOTS) {
      await page.locator('#h5-sec-key-haptics').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, 'iphone-app-haptics-390.png') });
    }
    await context.close();
  },
  async 'Chinese'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { lang: 'zh' });
    await openInfo(page);
    assert.equal(await text(page, '#h5-sec-iphone-app-title'), 'iPhone \u5e94\u7528');
    await page.locator('#h5-iphone-app-pair').tap();
    await page.locator('#h5-iphone-app-qr').waitFor();
    await page.waitForFunction(() => /\u540e\u5931\u6548$/.test(document.getElementById('h5-iphone-app-left').textContent));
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
  console.log('iPhone app settings part passed.');
})().catch(error => { console.error(error); process.exit(1); });
