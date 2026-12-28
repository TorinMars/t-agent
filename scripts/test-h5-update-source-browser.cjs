// "Get updates from" (Settings, Connection, the device's card; scripts/h5-shell/UpdateSourceSetting.jsx) and the Update dialog following it, in real Chromium
// with the API mocked, at a computer and a phone size: the three choices, saving, the echo after a reload, "Updates come from" and the GitHub version
// source in the dialog, the line while the main engine cannot be reached, no row on an engine without another main engine, the reason in the dialog when
// GitHub could not be read, and "Update all" with GitHub as the source (no wait for the main engine).
// H5_SHOT_DIR=<dir> saves screenshots of the Settings row at both sizes.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { openGroup } = require('./settings-test-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const world = (over = {}) => ({ setting: 'auto', note: null, error: null, saved: [], ...over });
const sourceOf = w => (w.note || w.setting !== 'main' ? 'github' : 'main');
const AUTO = 'Automatic: from GitHub; from the main engine when GitHub cannot be read.';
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
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { ...status(w), ...w.statusOver });
  if (pathname === '/api/system/version') return json(route, { app_version: '1.0.0', boot_id: 'b1', engine_name: 'Laptop' });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'Laptop', default_name: 'laptop', custom: true });
  if (pathname === '/api/remote-servers') return json(route, w.servers || []);
  if (/^\/api\/remote-servers\/\d+\/check-update$/.test(pathname)) { await w.holdMain; return json(route, w.mainCheck); }
  if (pathname === '/api/system/restart-all') {
    if (route.request().method() === 'POST') w.asked.push(JSON.parse(route.request().postData()));
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ target: '2.324.0', self: { id: 'local', name: 'Laptop', state: 'ready', busy: [], idle: true }, engines: [], multi: false, quiet_minutes: 10, request: null, is_update_admin: true }) });
  }
  if (/update-when-idle$/.test(pathname) && method === 'POST') { w.asked.push(pathname); return json(route, { requested: true, state: 'waiting', waiting_for: [{ code: 'terminal_running', count: 1 }] }); }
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

const openDialog = async (page, width) => {
  if (width === 390) { await page.locator('#h5-header-more').tap(); await page.locator('#h5-header-update').tap(); }
  else await page.locator('#h5-update').click();
  await page.locator('#h5-update-dialog [role="dialog"]').waitFor();
};
async function open(browser, w, width, zh = false) {
  const context = await browser.newContext(SIZES[width]);
  if (zh) await context.addInitScript(() => localStorage.setItem('ta-lang', 'zh'));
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
const chosen = page => page.locator('#h5-update-source-choice ~ input').inputValue();
const choose = async (page, value) => {
  await select(page).click();
  await page.locator(`li[data-value="${value}"]`).click();
  await page.locator('li[data-value]').first().waitFor({ state: 'detached' });
};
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
  await select(page).click();
  assert.deepEqual(await page.locator('li[data-value]').allTextContents(), ['Automatic', 'The main engine', 'GitHub']);
  await page.keyboard.press('Escape');
  await page.locator('li[data-value]').first().waitFor({ state: 'detached' });
  assert.equal(await chosen(page), 'auto');
  assert.equal(await helper(page), AUTO);
  await select(page).scrollIntoViewIfNeeded();
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `update-source-setting-${width}.png`) }); }
  await choose(page, 'github');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from GitHub.');
  await choose(page, 'main');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from Home.');
  await choose(page, 'github');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from GitHub.');
  assert.deepEqual(w.saved, ['github', 'main', 'github']);

  await page.reload();
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  await openSettings(page);
  await select(page).waitFor();
  assert.equal(await chosen(page), 'github', 'the saved choice is echoed after a reload');
  const github = await dialogText(page, width);
  assert.match(github, /Updates come from\s+GitHub/);
  assert.match(github, /origin\/main:VERSION\.json/);
  await page.locator('#h5-update-dialog [role="dialog"] button', { hasText: 'Close' }).last().click();
  await page.locator('#h5-update-dialog [role="dialog"]').waitFor({ state: 'hidden' });

  await openSettings(page);
  await choose(page, 'auto');
  await page.waitForFunction(want => document.getElementById('h5-update-source-choice-helper-text').textContent === want, AUTO);
  await choose(page, 'main');
  await page.waitForFunction(() => document.getElementById('h5-update-source-choice-helper-text').textContent === 'Updates come from Home.');
  await page.reload();
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  const main = await dialogText(page, width);
  assert.match(main, /Home \(main engine\)/);
  assert.equal(main.includes('GitHub version source'), false);
  await context.close();
}

async function unreachableAndAlone(browser) {
  const gone = await open(browser, world({ setting: 'main', error: 'UPDATE_MAIN_UNREACHABLE' }), 1440);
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

// A linked engine (Laptop) that has all the main engine (Home) gives, while Home has a newer version still to install: it says that it waits, in the
// status, the version, the line, its own row and the hint. With the main engine at the same version, the texts are the usual ones.
const AHEAD = {
  statusOver: { local_version: '2.320.0', remote_version: '2.320.0', source_engine_id: 'home-id' },
  servers: [{ id: 3, name: 'Home', instance_id: 'home-id', status: 'online' }],
  mainCheck: { status: 'available', local_version: '2.320.0', remote_version: '2.324.0', install_type: 'git', update_when_idle: { requested: false, state: 'idle', blocked_by: [{ code: 'terminal_running', count: 1 }] } },
};
async function waitingForMain(browser, width, zh) {
  let release;
  const { context, page } = await open(browser, world({ ...AHEAD, setting: 'main', holdMain: new Promise(resolve => { release = resolve; }) }), width, zh);
  await openDialog(page, width);
  // The main engine's answer is held: no "Already up to date" that would change a moment later.
  const checking = zh ? '\u68c0\u67e5\u4e2d\u2026' : 'Checking\u2026';
  await page.locator('.h5-update-linked-row[data-engine="3"][data-state="checking"]').waitFor();
  assert.equal(await page.locator('#h5-update-state').innerText(), checking);
  assert.equal(await page.locator('#h5-update-status').innerText(), checking);
  assert.equal(await page.locator('#h5-update-source-note').count(), 0);
  assert.equal(await page.locator('.h5-update-linked-row[data-engine="local"] .h5-update-linked-state').innerText(), checking);
  release();
  const state = page.locator('#h5-update-state');
  const line = zh ? '\u6709\u65b0\u7248\u672c 2.324.0\u3002Home \u66f4\u65b0\u540e\uff0c\u672c\u673a\u624d\u80fd\u66f4\u65b0\u3002' : '2.324.0 is available. This engine can update after Home has updated.';
  await page.waitForFunction(want => document.getElementById('h5-update-state')?.textContent.replace(/\u2063/g, '') === want, line, { timeout: 8000 });
  const text = unmarked(await page.locator('#h5-update-dialog [role="dialog"]').innerText());
  if (zh) {
    assert.match(text, /\u7b49\u5f85 Home/);
    assert.match(text, /2\.324\.0\uff08Home \u66f4\u65b0\u540e\uff09/);
  } else {
    assert.equal(await page.locator('#h5-update-status').innerText(), 'Waiting for Home');
    assert.equal(await page.locator('#h5-update-latest').innerText(), '2.324.0 (after Home)');
    assert.equal(text.includes('Already up to date'), false);
    assert.equal(await page.locator('#h5-update-source-note').count(), 0);
    assert.equal(await page.locator('.h5-update-linked-row[data-engine="local"] .h5-update-linked-state').innerText(), '2.320.0 \u2192 2.324.0 \u00b7 Waits for Home to update first');
    assert.equal(await page.locator('.h5-update-linked-row[data-engine="local"] .h5-update-linked-pill').count(), 0);
    assert.equal(await page.locator('.h5-update-linked-row[data-engine="3"] .h5-update-linked-state').innerText(), '2.320.0 \u2192 2.324.0 \u00b7 Update all waits for 1 terminal to be idle');
    assert.match(await page.locator('#h5-update-all-hint').innerText(), /Home first, then update this engine\.$/);
  }
  assert.equal(await state.count(), 1);
  if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, `update-waiting-main-${width}${zh ? '-zh' : ''}.png`) }); }
  await context.close();
}
async function mainAndEqual(browser) {
  const equal = await open(browser, world({ ...AHEAD, setting: 'main', mainCheck: { status: 'current', local_version: '2.320.0', remote_version: '2.320.0', install_type: 'git' } }), 1440);
  await openDialog(equal.page, 1440);
  await equal.page.locator('.h5-update-linked-row[data-engine="3"][data-state="unavailable"]').waitFor();
  assert.equal(await equal.page.locator('#h5-update-state').innerText(), 'Already up to date');
  assert.equal(await equal.page.locator('#h5-update-status').innerText(), 'Up to date');
  await equal.context.close();
  // The main engine's own dialog: it looks at GitHub and keeps the usual texts, whatever a linked engine says.
  const self = await open(browser, world({ note: 'SELF', statusOver: { local_version: '2.324.0', remote_version: '2.324.0' }, servers: [{ id: 4, name: 'Laptop 2', instance_id: 'other', status: 'online' }], mainCheck: { status: 'available', local_version: '2.320.0', remote_version: '2.324.0', install_type: 'git' } }), 1440);
  await openDialog(self.page, 1440);
  await self.page.locator('.h5-update-linked-row[data-engine="4"][data-state="ready"]').waitFor();
  assert.equal(await self.page.locator('#h5-update-state').innerText(), 'Already up to date');
  assert.equal(await self.page.locator('#h5-update-status').innerText(), 'Up to date');
  if (SHOTS) { await self.page.waitForTimeout(500); await self.page.screenshot({ path: path.join(SHOTS, 'update-main-engine-1440.png') }); }
  await self.context.close();
}

// Automatic with GitHub readable: the linked engine waits for nobody, and "Update all" asks both engines at the first press. After GitHub could not be
// read, the dialog names the main engine and says why.
async function githubAndFallback(browser, width) {
  const w = world({ asked: [], ...AHEAD, statusOver: { status: 'available', local_version: '2.320.0', remote_version: '2.324.0', source_engine_id: 'home-id', is_update_admin: true } });
  const { context, page } = await open(browser, w, width);
  await openDialog(page, width);
  await page.locator('.h5-update-linked-row[data-engine="3"][data-state="ready"]').waitFor();
  assert.equal(await page.locator('#h5-update-from').innerText(), 'GitHub');
  assert.equal(/Waits for|Waiting for Home|\(after Home\)|first, then/.test(await page.locator('#h5-update-dialog [role="dialog"]').innerText()), false);
  await page.locator('#h5-update-all').click();
  await page.waitForFunction(() => !document.querySelector('.h5-update-linked-row[data-state="asking"]'));
  assert.deepEqual(w.asked, [{ confirm: true, mode: 'idle', add: [3], skip: [] }], 'one request for both engines');
  await context.close();

  const fallen = await open(browser, world({ statusOver: { source: 'main', source_note: 'GITHUB_UNREADABLE', source_engine_id: 'home-id', version_url: null } }), width);
  await openDialog(fallen.page, width);
  await fallen.page.locator('#h5-update-source-note').waitFor();
  assert.equal(await fallen.page.locator('#h5-update-source-note').innerText(), 'GitHub could not be read, so this engine uses Home.');
  assert.equal(await fallen.page.locator('#h5-update-from').innerText(), 'Home (main engine)');
  if (SHOTS) { await fallen.page.waitForTimeout(500); await fallen.page.screenshot({ path: path.join(SHOTS, `update-github-unreadable-${width}.png`) }); }
  await fallen.context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    await choosing(browser, 1440);
    await choosing(browser, 390);
    await unreachableAndAlone(browser);
    for (const width of [1440, 390]) await waitingForMain(browser, width, false);
    await waitingForMain(browser, 1440, true);
    await mainAndEqual(browser);
    for (const width of [1440, 390]) await githubAndFallback(browser, width);
    assert.deepEqual(pageErrors, []);
    console.log('ok: the update source setting');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
