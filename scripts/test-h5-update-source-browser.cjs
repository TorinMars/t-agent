// "Get updates from" (Settings, Connection, the device's card; scripts/h5-shell/UpdateSourceSetting.jsx) and the Update dialog following it, in real Chromium
// with the API mocked, at a computer and a phone size: the three choices, saving, the echo after a reload, "Updates come from" and the GitHub version
// source in the dialog, the line while the main engine cannot be reached, and no row on an engine without another main engine.
// H5_SHOT_DIR=<dir> saves screenshots of the Settings row at both sizes.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { openGroup } = require('./settings-test-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const world = (over = {}) => ({ setting: 'auto', note: null, error: null, saved: [], ...over });
const sourceOf = w => (w.note || w.setting === 'github' ? 'github' : 'main');
const view = w => ({ setting: w.setting, source: sourceOf(w), note: w.setting === 'github' ? 'CHOSEN' : w.note, error: w.error, engine_name: 'Home' });
const status = w => ({
  status: 'current', local_version: '1.0.0', remote_version: '1.0.0', boot_id: 'b1', install_type: 'git', is_update_admin: true, log: [],
  source: sourceOf(w), source_engine: 'Home', source_note: view(w).note, version_url: sourceOf(w) === 'main' ? null : 'origin/main:VERSION.json',
});

async function serve(w, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const method = request.method();
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/system/update-source') {
    if (method === 'PUT') { w.setting = request.postDataJSON().source; w.saved.push(w.setting); }
    return json(route, view(w));
  }
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, status(w));
  if (pathname === '/api/system/version') return json(route, { app_version: '1.0.0', boot_id: 'b1', engine_name: 'Laptop' });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'Laptop', default_name: 'laptop', custom: true });
  if (pathname === '/api/remote-servers') return json(route, []);
  if (pathname === '/api/service-links') return json(route, { supported: true, links: [] });
  if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'Alpha', status: 'doing' }]);
  if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (/\/terminal-activity$|\/terminal-subagents$/.test(pathname)) return json(route, {});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json(route, [{ terminal_id: 'default', title: 'Shell' }]);
  if (/\/terminal\/(ack|control)$/.test(pathname)) return json(route, {});
  return json(route, { error: 'not mocked' }, 404);
}

const SIZES = {
  1440: { viewport: { width: 1440, height: 900 } },
  390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};

async function open(browser, w, width) {
  const context = await browser.newContext(SIZES[width]);
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1');
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  return { context, page };
}
const openSettings = async page => {
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await openGroup(page, 'info');
  await page.locator('#h5-sec-device-info, #h5-set-engines').first().waitFor({ state: 'attached' });
};
const select = page => page.locator('#h5-update-source-choice');
const helper = page => page.locator('#h5-update-source-choice-helper-text').textContent();
const dialogText = async (page, width) => {
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.locator('#h5-settings').waitFor({ state: 'hidden' });
  if (width === 390) { await page.locator('#h5-header-more').tap(); await page.locator('#h5-header-update').tap(); }
  else await page.locator('#h5-update').click();
  const dialog = page.locator('#h5-update-dialog [role="dialog"]');
  await dialog.waitFor();
  await page.locator('#h5-update-from').waitFor();
  return dialog.innerText();
};

async function choosing(browser, width) {
  const w = world();
  const { context, page } = await open(browser, w, width);
  await openSettings(page);
  await select(page).waitFor();
  assert.deepEqual(await select(page).locator('option').allTextContents(), ['Automatic', 'The main engine', 'GitHub']);
  assert.equal(await select(page).inputValue(), 'auto');
  assert.equal(await helper(page), 'Updates come from Home.');
  await select(page).scrollIntoViewIfNeeded();
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `update-source-setting-${width}.png`) }); }
  await select(page).selectOption('github');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from GitHub.');
  await select(page).selectOption('main');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from Home.');
  await select(page).selectOption('github');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from GitHub.');
  assert.deepEqual(w.saved, ['github', 'main', 'github']);

  await page.reload();
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  await openSettings(page);
  await select(page).waitFor();
  assert.equal(await select(page).inputValue(), 'github', 'the saved choice is echoed after a reload');
  const github = await dialogText(page, width);
  assert.match(github, /Updates come from\s+GitHub/);
  assert.match(github, /origin\/main:VERSION\.json/);
  await page.locator('#h5-update-dialog [role="dialog"] button', { hasText: 'Close' }).last().click();
  await page.locator('#h5-update-dialog [role="dialog"]').waitFor({ state: 'hidden' });

  await openSettings(page);
  await select(page).selectOption('auto');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from Home.');
  await page.reload();
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  const main = await dialogText(page, width);
  assert.match(main, /Home \(main engine\)/);
  assert.equal(main.includes('GitHub version source'), false);
  await context.close();
}

async function unreachableAndAlone(browser) {
  const gone = await open(browser, world({ error: 'UPDATE_MAIN_UNREACHABLE' }), 1440);
  await openSettings(gone.page);
  await select(gone.page).waitFor();
  assert.equal(await helper(gone.page), 'Updates come from Home, which cannot be reached now.');
  await gone.context.close();
  const alone = await open(browser, world({ note: 'NO_MAIN' }), 1440);
  await openSettings(alone.page);
  await alone.page.locator('#h5-sec-device-info').waitFor({ state: 'attached' });
  await alone.page.waitForTimeout(300); // a check that something does not happen
  assert.equal(await select(alone.page).count(), 0, 'no row without another main engine');
  await alone.context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    await choosing(browser, 1440);
    await choosing(browser, 390);
    await unreachableAndAlone(browser);
    assert.deepEqual(pageErrors, []);
    console.log('ok: the update source setting');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
