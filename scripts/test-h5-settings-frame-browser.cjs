// Browser test of the frame of Settings (scripts/h5-shell/Settings.jsx, SettingsIndex.jsx; "The Settings home" in docs/design/apps-and-navigation.md) in
// real Chromium, with the server mocked:
// - 1440 x 900, 600 and 480 with a pointer: the foot of the list (the version, the language, Log out) is inside the window and stays there while the
//   list scrolls above it; the Environment row's name is whole and its badge counts what differs; the group's page is 768px wide.
// - "On this page": listed for a group with three or more headings, marks the part in view, a press scrolls it to the top and focuses it; not drawn for
//   a group with fewer, nor in a pane under 1040px.
// - 390 x 844 in touch input mode: every row of the first page is one line of 48px, the quick switches are first, ten rows and more fit the first screen,
//   the foot's buttons are 44px high, and a search hides the switches and the section names.
// H5_SHOT_DIR=<dir> saves screenshots, in English and in Chinese.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup } = require('./settings-test-helper.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function mockServer() {
  const report = claude => ({ checked_at: 1, platform: 'darwin', tools: [
    { id: 'git', name: 'git', status: 'ok', value: claude === '1' ? '2.39.5' : '2.50.1' }, { id: 'claude', name: 'Claude Code', status: 'ok', value: claude },
    claude === '1' ? { id: 'swift', name: 'Swift', status: 'missing', value: '' } : { id: 'swift', name: 'Swift', status: 'ok', value: '6.0' },
  ] });
  const apps = ['maps', 'learn', 'mail', 'browser', 'usage-time', 'memories'].map(id => ({ id, title: { maps: 'Mind maps', learn: 'Learn', mail: 'Mail', browser: 'Browser extension', 'usage-time': 'Usage time', memories: 'Memories' }[id], summary: '', icon: id, kind: 'app', platforms: ['web'], default: true, on: true, can_disable: true, pinnable: true, pinned: false }));
  const routes = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/system/version': { app_version: '2.357.1', boot_id: 'b1' },
    '/api/apps': { platform: 'web', apps, pins: { order: [], bar: '', rail: [], max_bar: 1, max_rail: 3 } },
    '/api/device-settings/devices': { devices: [{ id: 2, name: 'K01', online: true, supported: true, environment: true }] },
    '/api/environment/tools': report('2'),
    '/api/device-settings/2/environment/tools': report('1'),
    '/api/shared-rules': { configured: true, content: '# Shared\n', content_revision: '1'.repeat(64), size: 9, max_bytes: 262144, path: '~/r.md', claude_md_path: '~/CLAUDE.md', import_line: '@~/r.md', import_line_present: true, last: null },
    '/api/agent-skills': { skills: ['t-attention', 'tcli'].map(name => ({ name, description: `The ${name} skill.`, claude: { installed: true, current: true, conflict: null, path: `/home/t/.claude/skills/${name}/SKILL.md` } })), user: null },
    '/api/agent-skills/wanted': { configured: true, skills: { tcli: true }, last: {}, applied_at: null },
    '/api/agent-config': { schema_version: 1, defaults: { claude: { model: 'opus', permission_mode: '', effort: 'high' } }, overrides: {}, status: {}, servers: [{ key: 'local', name: 'T01', local: true }] },
    '/api/restart-continue': { enabled: true },
  };
  window.fetch = async (url, options = {}) => {
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    const known = routes[String(url).split('?')[0]];
    return known && (options.method || 'GET') === 'GET' ? reply(known) : reply({ error: 'NOT_FOUND' }, 404);
  };
}

async function openPage(browser, { width = 1440, height = 900, zh = false, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}), deviceScaleFactor: SHOTS && width < 600 ? 3 : 1, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.evaluate(lang => { if (lang) localStorage.setItem('ta-lang', lang); }, zh ? 'zh' : '');
  await page.addStyleTag({ content: read('public/css/h5.css') });
  await page.evaluate(mockServer);
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js', 'public/js/voice-input.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  await page.evaluate(() => {
    window.H5UI.actions.attentionPrefs = () => ({ sound: true });
    window.H5UI.actions.attentionSetSound = () => {};
    window.H5UI.set({ sources: [{ key: 'local', label: '', name: 'T01', offline: false, hidden: false, listed: true, instanceId: null, capabilities: null }], hiddenDevices: { supported: true, keys: [] }, settingsOpen: true });
  });
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled(page);
  return { context, page, errors };
}

const box = (page, selector) => page.locator(selector).first().evaluate(node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; });
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const entries = page => page.locator('.h5-settings-index-entry').allTextContents();
const marked = page => page.locator('.h5-settings-index-entry[aria-current="location"]').allTextContents();
const badge = page => page.locator('#h5-settings-group-environment .h5-settings-group-note');

async function testFoot(browser) {
  for (const height of [900, 600, 480]) {
    const { context, page, errors } = await openPage(browser, { height });
    await badge(page).waitFor();
    const check = async label => {
      const [foot, list, window_] = [await box(page, '.h5-settings-foot'), await box(page, '.h5-settings-scroll'), height];
      assert.ok(foot.bottom <= window_ + 0.5 && foot.top > 0, `${label}: the foot is in the window (${foot.top}..${foot.bottom} of ${window_})`);
      assert.ok(list.bottom <= foot.top + 0.5, `${label}: the list ends above the foot`);
      for (const id of ['#h5-lang', '#h5-logout', '#h5-settings-version']) { const item = await box(page, id); assert.ok(item.width > 0 && item.bottom <= foot.bottom + 0.5 && item.right <= foot.right + 0.5, `${label}: ${id} is whole`); }
      return foot;
    };
    const before = await check(`${height}`);
    assert.equal(Math.round(before.height), 40, 'the foot row');
    const scroll = await page.locator('.h5-settings-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; return { room: node.clientHeight, all: node.scrollHeight }; });
    if (height < 900) assert.ok(scroll.all > scroll.room, 'the list scrolls');
    assert.deepEqual(await check(`${height}, scrolled`), before, 'the foot does not move');
    assert.equal(await page.locator('#h5-logout').textContent(), 'Log out');
    assert.equal(await page.locator('#h5-lang').textContent(), '\u4e2d\u6587');
    assert.equal(await page.locator('#h5-settings-version').textContent(), 'T-Agent v2.357.1');
    await shot(page, `frame-${height}`);
    assert.deepEqual(errors, []);
    await context.close();
  }
}

async function testRowsAndColumn(browser) {
  const { context, page, errors } = await openPage(browser);
  await badge(page).waitFor();
  assert.equal(await badge(page).textContent(), '3', 'two differences and one missing');
  const row = page.locator('#h5-settings-group-environment');
  assert.equal(await row.getAttribute('title'), '2 differences \u00b7 1 missing');
  assert.equal(await row.getAttribute('aria-label'), 'Environment, 2 differences, 1 missing');
  assert.deepEqual(await row.locator('.MuiListItemText-primary').evaluate(node => [node.textContent, node.scrollWidth <= node.clientWidth]), ['Environment', true], 'the name is whole');
  assert.equal(Math.round((await box(page, '#h5-settings-group-environment .h5-settings-group-note')).height), 18);
  const count = await page.locator('#h5-settings-all-apps .h5-settings-row-count').textContent();
  assert.match(count, /^\d+$/);
  assert.equal(await page.locator('#h5-settings-all-apps').getAttribute('aria-label'), `All apps, ${count}`);
  assert.equal(await page.locator('#h5-settings-all-apps .MuiListItemText-primary').textContent(), 'All apps');
  assert.equal(Math.round((await box(page, '.h5-settings-column')).width), 768, 'the column');
  // Search: one line each, the name and where it is.
  await page.locator('#h5-settings-search').fill('pass');
  await page.locator('#h5-settings-result-passkeys').waitFor();
  assert.equal(Math.round((await box(page, '#h5-settings-result-passkeys')).height) <= 34, true, 'a result is one line');
  assert.equal(await page.locator('#h5-settings-result-passkeys .h5-settings-result-place').textContent(), 'Account and security \u00b7 T01');
  await shot(page, 'frame-search-1440');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testIndex(browser) {
  const { context, page, errors } = await openPage(browser, { height: 520 }) /* short: the second heading can scroll to the top */;
  await page.locator('#h5-settings-index').waitFor();
  const names = await entries(page);
  assert.ok(names.length >= 3, `entries: ${names}`);
  assert.equal(await page.locator('#h5-settings-index').getAttribute('aria-label'), 'On this page');
  const ids = await page.locator('.h5-settings-index-entry').evaluateAll(nodes => nodes.map(node => node.dataset.heading));
  assert.equal(await page.locator(ids.map(id => `h4#${id}`).join(', ')).count(), 0, 'no inner parts');
  assert.deepEqual(await marked(page), [names[0]], 'the first part is in view');
  const pane = await box(page, '.h5-settings-body');
  const column = await box(page, '.h5-settings-column');
  const index = await box(page, '#h5-settings-index');
  assert.equal(Math.round(index.left - column.right), 24, 'the gap');
  assert.equal(Math.round(index.width), 200);
  assert.ok(index.right <= pane.right, 'inside the pane');
  await page.locator('.h5-settings-index-entry').nth(1).click();
  await page.waitForFunction(id => { const pane_ = document.querySelector('.h5-settings-body'); const top = document.getElementById(id).getBoundingClientRect().top - pane_.getBoundingClientRect().top; return Math.abs(top - 12) < 2 && document.activeElement.id === id; }, ids[1]);
  assert.deepEqual(await marked(page), [names[1]]);
  assert.equal(Math.round((await box(page, '#h5-settings-index')).top), Math.round(index.top), 'it stays in place');
  await shot(page, 'frame-index-520');
  // The person scrolls: the mark follows.
  await page.mouse.move(pane.left + 100, pane.top + 100);
  await page.mouse.wheel(0, -5000);
  await page.waitForFunction(name => [...document.querySelectorAll('.h5-settings-index-entry[aria-current="location"]')].map(node => node.textContent).join() === name, names[0]);
  await page.mouse.wheel(0, 9000);
  await page.waitForFunction(name => [...document.querySelectorAll('.h5-settings-index-entry[aria-current="location"]')].map(node => node.textContent).join() === name, names.at(-1));
  // A group with fewer than three headings has none.
  await openGroup(page, 'phone-mac-apps');
  await page.waitForFunction(() => !document.getElementById('h5-settings-index'));
  assert.equal(await page.locator('#h5-set-phone-mac-apps h3[id]:visible').count() < 3, true);
  await openGroup(page, 'new-sessions');
  await page.locator('#h5-settings-index').waitFor();
  // A pane under 1040px has none, and it comes back with the room.
  await page.setViewportSize({ width: 1300, height: 520 });
  await page.waitForFunction(() => !document.getElementById('h5-settings-index'));
  assert.equal(Math.round((await box(page, '.h5-settings-column')).width) <= 768, true);
  await page.setViewportSize({ width: 1440, height: 520 });
  await page.locator('#h5-settings-index').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
}

async function testPhone(browser) {
  const { context, page, errors } = await openPage(browser, { width: 390, height: 844, touch: true });
  await badge(page).waitFor();
  const heights = await page.locator('#h5-settings-groups .h5-settings-row, #h5-settings-quick .h5-switch-row').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height)));
  assert.deepEqual([...new Set(heights)], [48], `every row is 48px: ${heights}`);
  assert.ok((await box(page, '#h5-settings-quick')).bottom <= (await box(page, '#h5-settings-section-general')).top + 0.5, 'the quick switches are first');
  const fit = await page.evaluate(() => {
    const list = document.querySelector('.h5-settings-list').getBoundingClientRect();
    return [...document.querySelectorAll('.h5-settings-row, #h5-settings-quick .h5-switch-row')].filter(node => node.getBoundingClientRect().bottom <= Math.min(list.bottom, innerHeight) + 0.5).length;
  });
  assert.ok(fit >= 10, `${fit} rows fit the first screen`);
  assert.equal(await page.locator('#h5-settings-groups .MuiListItemText-secondary').count(), 0, 'one line');
  assert.equal(await page.locator('#h5-settings-app-learn .h5-settings-row-state').textContent(), 'On');
  await shot(page, 'frame-390-top');
  await page.locator('#h5-logout').scrollIntoViewIfNeeded();
  for (const id of ['#h5-lang', '#h5-logout']) { const item = await box(page, id); assert.ok(item.height >= 43.5 && item.width >= 43.5, `${id} is ${item.width}x${item.height}`); }
  await shot(page, 'frame-390-end');
  await page.locator('#h5-settings-search').fill('pass');
  await page.locator('#h5-settings-result-passkeys').waitFor();
  assert.equal(await page.locator('#h5-settings-quick, .h5-settings-section').count(), 0, 'no switches and section names while searching');
  await shot(page, 'frame-390-search');
  assert.deepEqual(errors, []);
  await context.close();
}

async function takeShots(browser) {
  for (const zh of [false, true]) {
    const lang = zh ? 'zh' : 'en';
    const wide = await openPage(browser, { zh });
    await badge(wide.page).waitFor();
    await wide.page.locator('#h5-settings-index').waitFor();
    await shot(wide.page, `${lang}-1440x900-new-sessions`);
    await openGroup(wide.page, 'account-security');
    await settled(wide.page);
    await shot(wide.page, `${lang}-1440x900-account`);
    await wide.context.close();
    const short = await openPage(browser, { zh, height: 600 });
    await short.page.locator('#h5-settings-index').waitFor();
    await shot(short.page, `${lang}-1440x600`);
    await short.context.close();
    const phone = await openPage(browser, { zh, width: 390, height: 844, touch: true });
    await badge(phone.page).waitFor();
    await shot(phone.page, `${lang}-390-top`);
    await phone.page.locator('#h5-logout').scrollIntoViewIfNeeded();
    await shot(phone.page, `${lang}-390-end`);
    await phone.page.locator('#h5-settings-search').fill('a');
    await shot(phone.page, `${lang}-390-search`);
    await phone.context.close();
  }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testFoot(browser);
    await testRowsAndColumn(browser);
    await testIndex(browser);
    await testPhone(browser);
    if (SHOTS) await takeShots(browser);
    console.log('h5 settings frame browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
