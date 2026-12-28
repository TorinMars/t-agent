// The web links of a task on the page ("The page" in docs/design/task-links.md): the page at `/` with the real task routes, the real WebSocket handler and
// real shells in real Chromium, on a computer (1440 and 1180px) and a phone. A linked engine without the capability is mocked.
// The link bar with its items and the "+N" pill, the Links menu, a link's own menu with Remove and Undo, the Links dialog (paste, a non-link line,
// rename, reorder by keys and by drag, remove, Cancel, Save, the merge), the phone's button, sheet and dialog, the terminal's rows, the freshness
// triggers, the search and the Chinese interface.
// H5_SHOT_DIR=<dir> saves pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { WebSocketServer } = require('ws');
const root = path.resolve(__dirname, '..');
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'h5-task-links-')));
process.env.T_AGENT_DATA_DIR = path.join(scratch, 'data');
process.env.TASKS_BASE_DIR = path.join(scratch, 'tasks');
require('../test-support/agent-homes').useTemporaryAgentHomes(); // the terminals of this process never use the person's agent homes
const auth = require.resolve('../middleware/auth');
require.cache[auth] = { id: auth, filename: auth, loaded: true, exports: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } };

const db = require('../db');
const terminal = require('../routes/terminal');

const app = express();
app.use(express.json({ limit: '32mb' }));
app.use('/api/tasks', require('../routes/tasks'));
app.use('/api/task-groups', require('../routes/task-groups'));
// A linked engine of an older version: no 'tasks:links', so its entries are disabled with a hint.
app.get('/api/remote-servers', (req, res) => res.json([{ id: 9, name: 'OLD', status: 'online', instance_id: '99999999-9999-4999-8999-999999999999', base_url: '' }]));
app.get('/api/remote-servers/9/tasks', (req, res) => res.json([{ id: 1, title: 'Legacy', status: 'todo', work_dir: '/w/legacy', archived_at: null }]));
app.get('/api/remote-servers/9/task-groups', (req, res) => res.json([{ key: 'todo', name: 'To do', sort_order: 1 }]));
app.get('/api/remote-servers/9/info', (req, res) => res.json({ capabilities: ['tasks:read'] }));
app.get('/api/remote-servers/9/tasks/:id/terminals', (req, res) => res.json([]));
app.get('/auth/me', (req, res) => res.json({ work_dir: null, effective_work_dir: process.env.TASKS_BASE_DIR }));
app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false, urls: [], linked: [] }));
app.get('/', (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
app.use(express.static(path.join(root, 'public'), { index: false }));
app.use((req, res) => res.status(404).json({ error: 'not mocked' }));

const WAIT = { timeout: 15000 };
const SHOTS = process.env.H5_SHOT_DIR || '';
const ZH_NAME = '\u53d1\u5e03\u770b\u677f'; // a Chinese link name
let base;
const send = async (method, route, body) => {
  const response = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.ok(response.ok, `${method} ${route}: ${response.status}`);
  return response.json();
};
const linksOf = async id => (await send('GET', `/api/tasks/${id}/links`)).links;
const names = async id => (await linksOf(id)).map(link => link.name);
const newTask = title => send('POST', '/api/tasks', { title });

const SAMPLE = [
  ['https://github.com/acme/web-console/pull/482', 'PR #482'],
  ['https://docs.acme.dev/web-console/layout-tidy-up', 'Design doc'],
  ['https://staging.web-console.acme.dev/', 'Staging'],
  ['https://www.figma.com/file/Qx81/Console-header', 'Figma: header'],
  ['https://github.com/acme/web-console/actions/runs/9931', 'CI run 9931', 'claude'],
  ['https://github.com/acme/web-console/issues/77', 'Issue #77'],
];
const addSample = (id, list = SAMPLE) => send('POST', `/api/tasks/${id}/links`, { links: list.map(([url, name, by]) => ({ url, name, added_by: by || '' })) });

async function openPage(browser, { width, height, phone = false, lang = 'en' }) {
  const context = await browser.newContext({ viewport: { width, height }, ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : { deviceScaleFactor: 2 }) });
  await context.addCookies([{ name: 'ta-lang', value: lang, url: base }]);
  await context.addInitScript(language => {
    try { localStorage.setItem('ta-lang', language); } catch { /* not the page origin */ }
    window.__opened = [];
    // The person's clipboard is never written: what the page copies is kept here.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__copied = String(text); } } });
    window.open = url => { window.__opened.push(String(url)); return null; };
  }, lang);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  return { context, page, errors };
}
const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(450); // the transitions of a menu or a dialog
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const drawer = async page => { await page.waitForTimeout(600); if (await page.locator('#h5-open-tasks').getAttribute('aria-expanded') !== 'true') await page.locator('#h5-open-tasks').click(); await page.locator('#h5-tasks .h5-task-item').first().waitFor(WAIT); };
async function openSession(page, title, phone) {
  if (phone) await drawer(page);
  const main = page.locator(`#h5-tasks .h5-terminal-list[aria-label*="${title}"] .h5-terminal-main`).first();
  await page.locator('.h5-task-item', { hasText: title }).first().waitFor(WAIT);
  await page.waitForTimeout(600); // the lists that were open are read again
  if (!(await main.isVisible())) await page.locator('.h5-task-item', { hasText: title }).first().click();
  await main.click();
  await page.locator('.h5-xterm:not([hidden]) .xterm-rows > div').first().waitFor(WAIT);
  await page.waitForFunction(name => (window.H5UI.get().taskLinks || {}).title === name, title, WAIT);
}
const rows = page => page.locator('.h5-xterm:not([hidden]) .xterm-rows > div').count();
const barNames = page => page.locator('#h5-tasklink-bar [data-link-item]:not([data-hidden])').allTextContents();
const moreMenu = async page => { await page.locator('#h5-header-more').click(); await page.locator('#h5-header-more-menu').waitFor(); };
const dialog = page => page.locator('#h5-tasklinks-dialog');
const rowNames = page => dialog(page).locator('.h5-tasklink-name input').evaluateAll(list => list.map(input => input.value));
const closed = locator => locator.waitFor({ state: 'detached', ...WAIT });

async function computer(browser) {
  const task = await newTask('WEB-CONSOLE');
  await send('POST', `/api/tasks/${task.id}/terminals`, {});
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900 });
  await page.goto(`${base}/`);
  await openSession(page, 'WEB-CONSOLE');
  assert.equal(await page.locator('#h5-tasklink-bar').count(), 0, 'no bar without links');
  assert.equal(await page.locator('#h5-header-links').count(), 0, 'no phone button on a computer');
  await page.waitForTimeout(500);
  const before = await rows(page);

  // "Add links…" of the header: paste several lines and a line that is not a link.
  await moreMenu(page);
  assert.equal(await page.locator('#h5-header-links-item').textContent(), 'Add links\u2026');
  assert.equal(await page.locator('#h5-header-links-item').getAttribute('aria-disabled'), null, 'a current server keeps links');
  await shot(page, 'pc-empty');
  await page.locator('#h5-header-links-item').click();
  await dialog(page).waitFor();
  const paste = page.locator('#h5-tasklinks-paste');
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-tasklinks-paste');
  assert.ok(await page.locator('#h5-tasklinks-save').isDisabled(), 'Save waits for a change');
  await paste.fill('https://github.com/acme/web-console/pull/482\nnot a link\nhttps://docs.acme.dev/web-console/layout-tidy-up Design doc');
  await paste.press('Enter');
  assert.deepEqual(await rowNames(page), ['PR #482', 'Design doc']);
  assert.equal(await paste.inputValue(), 'not a link');
  assert.match(await dialog(page).locator('.MuiFormHelperText-root').textContent(), /^Not a link: not a link$/);
  await paste.fill('');
  // A paste of the clipboard becomes rows at once.
  await paste.evaluate(node => { const data = new DataTransfer(); data.setData('text/plain', 'https://staging.web-console.acme.dev/'); node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); });
  assert.equal((await rowNames(page)).length, 3);
  assert.equal((await rowNames(page))[2], 'staging.web-console.acme.dev');
  assert.equal(await paste.inputValue(), '');
  await page.locator('#h5-tasklinks-save').click();
  await closed(dialog(page));
  assert.deepEqual(await barNames(page), ['PR #482', 'Design doc', 'staging.web-console.acme.dev']);
  await page.waitForTimeout(500);
  const after = await rows(page);
  assert.ok(after < before, `the terminal gives the bar its room: ${before} -> ${after}`);
  assert.equal(await page.locator('#h5-tasklink-bar').evaluate(node => node.getBoundingClientRect().height), 26);
  assert.equal(await page.locator('.h5-tasklink-item').first().evaluate(node => node.getBoundingClientRect().height), 24);
  assert.equal(await page.locator('.h5-tasklink-item').first().getAttribute('title'), 'PR #482\nhttps://github.com/acme/web-console/pull/482');
  assert.equal(await page.locator('.h5-tasklink-item').first().getAttribute('href'), 'https://github.com/acme/web-console/pull/482');

  // A click opens an outside link through OpenLink, a link to a page of this T-Agent in place.
  await page.locator('.h5-tasklink-item').first().click();
  assert.deepEqual(await page.evaluate(() => window.__opened), ['https://github.com/acme/web-console/pull/482']);
  await send('POST', `/api/tasks/${task.id}/links`, { links: [{ url: `${base}/h5?settings=rules`, name: ZH_NAME }] });
  await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // the freshness trigger: the window got the focus
  await page.locator('.h5-tasklink-item', { hasText: ZH_NAME }).waitFor(WAIT);
  await page.locator('.h5-tasklink-item', { hasText: ZH_NAME }).locator('.h5-tasklink-own').waitFor(WAIT);
  await page.locator('.h5-tasklink-item', { hasText: ZH_NAME }).click();
  await page.waitForFunction(() => window.H5UI.get().settingsOpen, null, WAIT);
  assert.equal((await page.evaluate(() => window.__opened)).length, 1, 'an own page opens in place');
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
  await page.waitForTimeout(400);
  await send('DELETE', `/api/tasks/${task.id}/links/${(await linksOf(task.id)).at(-1).id}`);

  // Items that do not fit are behind the "+N" pill, at 1440 and at 1180.
  await addSample(task.id, SAMPLE.slice(3));
  const many = Array.from({ length: 6 }, (_, index) => [`https://example.com/reference/page-${index}`, `Reference document ${index}`]);
  await addSample(task.id, many);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('#h5-tasklink-more').waitFor({ state: 'visible', ...WAIT });
  const all = await names(task.id);
  const checkFit = async width => {
    const shown = await barNames(page);
    const pill = await page.locator('#h5-tasklink-more').textContent();
    assert.equal(pill, `+${all.length - shown.length}`, `${width}: the pill counts the hidden links`);
    assert.deepEqual(shown, all.slice(0, shown.length), `${width}: in order`);
    const box = await page.locator('#h5-tasklink-bar').evaluate(node => ({ height: node.getBoundingClientRect().height, over: [...node.querySelectorAll('[data-link-item]:not([data-hidden]), #h5-tasklink-more')].some(item => item.getBoundingClientRect().right > node.getBoundingClientRect().right) }));
    assert.deepEqual(box, { height: 26, over: false }, `${width}: no wrap, nothing cut`);
    return shown.length;
  };
  const wideCount = await checkFit(1440);
  await shot(page, 'pc-bar-1440');
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.waitForTimeout(400);
  const narrowCount = await checkFit(1180);
  assert.ok(narrowCount < wideCount, `${narrowCount} < ${wideCount}`);
  await shot(page, 'pc-bar-1180');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);

  // The Links menu.
  await page.locator('#h5-tasklink-more').click();
  await page.locator('#h5-tasklinks-menu .h5-tasklinks-row').first().waitFor();
  assert.equal(await page.locator('#h5-tasklinks-menu .h5-tasklinks-row').count(), all.length);
  assert.equal(await page.locator('#h5-tasklinks-menu .MuiMenu-paper').evaluate(node => node.getBoundingClientRect().width), 320);
  assert.match(await page.locator('#h5-tasklinks-menu .h5-tasklinks-row').first().textContent(), /PR #482github\.com/);
  await shot(page, 'pc-menu');
  await page.keyboard.press('Escape');
  await closed(page.locator('#h5-tasklinks-menu .h5-tasklinks-row').first());

  // A link's own menu: Copy link, Remove with Undo (back at its place, with who added it).
  const item = name => page.locator('#h5-tasklink-bar .h5-tasklink-item', { hasText: name });
  await item('Design doc').click({ button: 'right' });
  await page.locator('#h5-tasklink-menu [data-item="copy"]').waitFor();
  assert.deepEqual(await page.locator('#h5-tasklink-menu [role="menuitem"]').allTextContents(), ['Open', 'Copy link', 'Edit\u2026', 'Remove']);
  await shot(page, 'pc-link-menu');
  await page.locator('#h5-tasklink-menu [data-item="copy"]').click();
  await page.waitForFunction(() => (window.H5UI.get().notice || {}).message === 'Link copied', null, WAIT);
  assert.equal(await page.evaluate(() => window.__copied), 'https://docs.acme.dev/web-console/layout-tidy-up');
  await item('CI run 9931').click({ button: 'right' });
  await page.locator('#h5-tasklink-menu [data-item="remove"]').click();
  await page.waitForFunction(() => (window.H5UI.get().notice || {}).message === 'Link removed', null, WAIT);
  assert.ok(!(await names(task.id)).includes('CI run 9931'));
  await page.locator('.h5-notice-action-button', { hasText: 'Undo' }).first().click();
  await page.waitForFunction(() => window.H5UI.get().taskLinks.links.some(link => link.name === 'CI run 9931'), null, WAIT);
  assert.deepEqual(await names(task.id), all, 'back at its place');
  assert.equal((await linksOf(task.id)).find(link => link.name === 'CI run 9931').added_by, 'claude');

  // A press outside: with nothing unsaved it closes; with text in the paste field the dialog stays.
  await page.locator('#h5-tasklink-edit').click();
  await dialog(page).locator('.h5-tasklink-row').nth(2).waitFor();
  await page.waitForTimeout(400);
  await page.mouse.click(20, 20);
  await closed(dialog(page));
  await page.locator('#h5-tasklink-edit').click();
  await dialog(page).locator('.h5-tasklink-row').nth(2).waitFor();
  await page.locator('#h5-tasklinks-paste').fill('https://half.typed');
  await page.mouse.click(20, 20);
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#h5-tasklinks-paste').inputValue(), 'https://half.typed');
  await page.locator('#h5-tasklinks-cancel').click();
  await closed(dialog(page));
  // The dialog: rename, reorder by keys and by drag, remove; Cancel changes nothing, Save shows the new bar.
  const openEdit = async () => { await page.locator('#h5-tasklink-edit').click(); await dialog(page).locator('.h5-tasklink-row').nth(2).waitFor(); await page.waitForFunction(() => document.activeElement && document.activeElement.closest('.h5-tasklink-name')); };
  await openEdit();
  assert.equal(await page.locator('#h5-tasklinks-dialog-title').textContent(), 'Links of WEB-CONSOLE');
  assert.match(await dialog(page).locator('.h5-tasklink-by').first().textContent(), /^added by Claude$/);
  assert.equal(await dialog(page).locator('.MuiDialog-paper').evaluate(node => node.getBoundingClientRect().width), 560);
  await shot(page, 'pc-dialog');
  await dialog(page).locator('.h5-tasklink-name input').first().fill('Pull request');
  await dialog(page).locator('.h5-tasklink-grip').first().focus();
  await page.keyboard.press('ArrowDown');
  assert.deepEqual((await rowNames(page)).slice(0, 3), ['Design doc', 'Pull request', 'staging.web-console.acme.dev']);
  const grip = await dialog(page).locator('.h5-tasklink-grip').first().boundingBox();
  const third = await dialog(page).locator('.h5-tasklink-row').nth(2).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, third.y + third.height - 4, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector('.h5-tasklink-float'), null, WAIT);
  assert.deepEqual((await rowNames(page)).slice(0, 3), ['Pull request', 'staging.web-console.acme.dev', 'Design doc'], 'dragged below the third row');
  // A press outside keeps what was edited and not saved.
  await page.mouse.click(20, 20);
  await page.waitForTimeout(500);
  assert.equal(await dialog(page).locator('.h5-tasklink-name input').first().inputValue(), 'Pull request', 'the unsaved rows stay');
  await dialog(page).locator('.h5-tasklink-remove').nth(1).click();
  await page.locator('#h5-tasklinks-cancel').click();
  await closed(dialog(page));
  assert.deepEqual(await names(task.id), all, 'Cancel changes nothing');

  await openEdit();
  await dialog(page).locator('.h5-tasklink-name input').first().fill('Pull request');
  await dialog(page).locator('.h5-tasklink-remove').nth(1).click();
  // Another device adds a link while the dialog is open: the save merges and keeps it.
  await send('POST', `/api/tasks/${task.id}/links`, { links: [{ url: 'https://late.example.com/', name: 'Late', added_by: 'codex' }] });
  await page.locator('#h5-tasklinks-save').click();
  await closed(dialog(page));
  const saved = await names(task.id);
  assert.equal(saved[0], 'Pull request');
  assert.ok(!saved.includes('Design doc'));
  assert.equal(saved.at(-1), 'Late', 'the link added elsewhere stays');
  await page.waitForFunction(() => window.H5UI.get().taskLinks.links.at(-1).name === 'Late', null, WAIT);
  assert.equal((await barNames(page))[0], 'Pull request');

  // A refusal of the server is shown in the dialog at its row and nothing is lost.
  await openEdit();
  await dialog(page).locator('.h5-tasklink-url input').nth(1).fill('nope');
  await page.locator('#h5-tasklinks-save').click();
  await dialog(page).locator('[role="alert"]', { hasText: 'This is not a web link that can be saved' }).waitFor(WAIT);
  assert.equal(await dialog(page).locator('.h5-tasklink-url input').nth(1).inputValue(), 'nope');
  await page.keyboard.press('Escape');
  await closed(dialog(page));

  // The task menu has "Links…"; the header menu has "Links" (opens the menu).
  await moreMenu(page);
  assert.equal(await page.locator('#h5-header-links-item').textContent(), 'Links');
  await page.locator('#h5-header-links-item').click();
  await page.locator('#h5-tasklinks-menu .h5-tasklinks-row').first().waitFor();
  await page.keyboard.press('Escape');
  await closed(page.locator('#h5-tasklinks-menu .h5-tasklinks-row').first());
  await page.locator('.h5-task-row', { hasText: 'WEB-CONSOLE' }).first().hover();
  await page.locator('.h5-task-row', { hasText: 'WEB-CONSOLE' }).first().locator('.h5-task-more').click();
  const entry = page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'Links\u2026' });
  assert.notEqual(await entry.getAttribute('aria-disabled'), 'true', 'the task menu entry is on');
  await entry.click();
  await dialog(page).locator('.h5-tasklink-row').first().waitFor();
  await page.locator('#h5-tasklinks-cancel').click();
  await closed(dialog(page));

  // The search finds links by name, host and task title; Enter opens one.
  const openedBefore = (await page.evaluate(() => window.__opened)).length;
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await page.locator('#h5-command-input').fill('figma');
  await page.locator('.h5-command-row[data-kind="link"]', { hasText: 'Figma: header' }).waitFor(WAIT);
  await shot(page, 'pc-search');
  await page.locator('.h5-command-row[data-kind="link"]', { hasText: 'Figma: header' }).click();
  await page.waitForFunction(count => window.__opened.length > count, openedBefore, WAIT);
  assert.equal((await page.evaluate(() => window.__opened)).at(-1), 'https://www.figma.com/file/Qx81/Console-header');

  // An engine whose version has no links: the entries are disabled with the hint, and nothing else appears.
  await page.locator('.h5-task-item', { hasText: 'Legacy' }).first().click();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Legacy"] .h5-terminal-main').first().click();
  await page.waitForFunction(() => { const links = window.H5UI.get().taskLinks; return links && links.title === 'Legacy' && links.hint; }, null, WAIT);
  await page.locator('#h5-tasks .h5-task-row', { hasText: 'Legacy' }).first().hover();
  await page.locator('#h5-tasks .h5-task-row', { hasText: 'Legacy' }).first().locator('.h5-task-more').click();
  const disabled = page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'Links\u2026' });
  await disabled.waitFor(WAIT);
  assert.equal(await disabled.getAttribute('aria-disabled'), 'true');
  assert.match(await disabled.textContent(), /This engine's version does not support links yet/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#h5-tasklink-bar').count(), 0);
  await moreMenu(page);
  assert.equal(await page.locator('#h5-header-links-item').getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');

  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log('ok - computer');
  return task;
}

async function phone(browser) {
  const task = await newTask('PHONE');
  await send('POST', `/api/tasks/${task.id}/terminals`, {});
  const { context, page, errors } = await openPage(browser, { width: 390, height: 844, phone: true });
  await page.goto(`${base}/`);
  await openSession(page, 'PHONE', true);
  assert.equal(await page.locator('#h5-header-links').count(), 0, 'no button without links');
  await moreMenu(page);
  await shot(page, 'phone-empty');
  await page.locator('#h5-header-links-item', { hasText: 'Add links' }).click();
  await dialog(page).waitFor();
  await page.locator('#h5-tasklinks-paste').fill(SAMPLE.map(([url]) => url).join('\n'));
  await page.locator('#h5-tasklinks-paste').press('Enter');
  await shot(page, 'phone-dialog-new');
  await page.locator('#h5-tasklinks-save').click();
  await closed(dialog(page));
  const button = page.locator('#h5-header-links');
  await button.waitFor(WAIT);
  assert.equal(await button.textContent(), '6');
  assert.equal(await page.locator('#h5-tasklink-bar').count(), 0, 'a phone has no bar');
  const box = await button.boundingBox();
  // In the header's side-by-side group ("Touch targets" in docs/design/page-bundles-and-tests.md): 36px wide, touching New session.
  assert.ok(box.width === 36 && box.height === 44, JSON.stringify(box));
  const next = await page.locator('#h5-header-new-session').boundingBox();
  assert.ok(Math.abs(next.x - box.x - box.width) < 0.5, `beside New session, no gap: ${JSON.stringify([box, next])}`);
  const more = await page.locator('#h5-header-more').boundingBox();
  assert.ok(box.x + box.width <= more.x, 'left of More');
  assert.ok((await page.locator('#h5-task-name').boundingBox()).width >= 60, 'the task name keeps its room');
  await shot(page, 'phone-bar');

  await button.click();
  const sheet = page.locator('#h5-tasklinks-sheet');
  await sheet.locator('.h5-tasklinks-sheet-row').first().waitFor();
  assert.equal(await sheet.locator('.h5-tasklinks-sheet-row').count(), 6);
  assert.ok((await sheet.locator('.h5-tasklinks-sheet-row').first().boundingBox()).height >= 44);
  await shot(page, 'phone-sheet');
  // A long press on a row: its own menu.
  const rowBox = await sheet.locator('.h5-tasklinks-sheet-row').nth(1).boundingBox();
  const cdp = await context.newCDPSession(page);
  const point = { x: rowBox.x + 100, y: rowBox.y + rowBox.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.locator('#h5-tasklink-menu [data-item="remove"]').waitFor(WAIT);
  await shot(page, 'phone-link-menu');
  assert.deepEqual(await page.evaluate(() => window.__opened), [], 'a long press does not open the link');
  await page.locator('#h5-tasklink-menu [data-item="remove"]').click();
  await page.waitForFunction(() => (window.H5UI.get().notice || {}).message === 'Link removed', null, WAIT);
  assert.equal((await linksOf(task.id)).length, 5);
  await shot(page, 'phone-undo');
  // A tap opens a link and closes the sheet.
  await sheet.locator('.h5-tasklinks-sheet-row').first().click();
  await closed(sheet.locator('.h5-tasklinks-sheet-row').first());
  assert.equal((await page.evaluate(() => window.__opened)).length, 1);
  await button.click();
  await page.locator('#h5-tasklinks-sheet-edit').click();
  await dialog(page).locator('.h5-tasklink-row').nth(4).waitFor();
  const paper = await dialog(page).locator('.MuiDialog-paper').boundingBox();
  assert.ok(Math.round(paper.x) === 16 && Math.round(paper.width) === 390 - 32, `16px margins: ${JSON.stringify(paper)}`);
  assert.ok((await dialog(page).locator('.h5-tasklink-grip').first().boundingBox()).height >= 44);
  assert.ok((await dialog(page).locator('.h5-tasklink-remove').first().boundingBox()).width >= 44);
  await shot(page, 'phone-dialog');
  // A finger drags a handle down.
  const first = await rowNames(page);
  const grip = await dialog(page).locator('.h5-tasklink-grip').first().boundingBox();
  const second = await dialog(page).locator('.h5-tasklink-row').nth(1).boundingBox();
  const x = grip.x + grip.width / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: grip.y + grip.height / 2 }] });
  for (let step = 1; step <= 12; step += 1) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: grip.y + (second.y + second.height / 2 + 6 - grip.y - grip.height / 2) * step / 12 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => !document.querySelector('.h5-tasklink-float'), null, WAIT);
  assert.deepEqual((await rowNames(page)).slice(0, 2), [first[1], first[0]]);
  await page.locator('#h5-tasklinks-cancel').click();
  await closed(dialog(page));
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log('ok - phone');
}

// A list the page holds can be older than the links of a task (added in another window, or a list asked before a save and answered after it): the links
// must still be there when the person comes back to a session.
async function stale(browser) {
  const first = await newTask('STALE-ONE');
  const second = await newTask('STALE-TWO');
  await send('POST', `/api/tasks/${first.id}/terminals`, {});
  await send('POST', `/api/tasks/${second.id}/terminals`, {});
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900 });
  await page.goto(`${base}/`);
  await openSession(page, 'STALE-TWO');
  await openSession(page, 'STALE-ONE');
  await openSession(page, 'STALE-TWO');
  const bar = names => page.waitForFunction(want => [...document.querySelectorAll('#h5-tasklink-bar [data-link-item]')].map(item => item.textContent).join('|') === want, names, WAIT);

  // Added elsewhere while this window shows another task: there is no push and no focus change.
  await send('POST', `/api/tasks/${first.id}/links`, { links: [{ url: 'https://one.example.com/', name: 'One' }] });
  await openSession(page, 'STALE-ONE');
  await bar('One');

  // A task list asked before a save and answered after it does not take the new link away.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let asked;
  const fetched = new Promise(resolve => { asked = resolve; });
  await page.route(url => url.pathname === '/api/tasks', async route => {
    const response = await route.fetch();
    asked();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.evaluate(() => window.H5UI.actions.openTasks());
  await fetched;
  await page.locator('#h5-tasklink-edit').click();
  await page.waitForFunction(() => document.activeElement && document.activeElement.closest('.h5-tasklink-name'));
  await page.locator('#h5-tasklinks-paste').fill('https://two.example.com/ Two');
  await page.locator('#h5-tasklinks-paste').press('Enter');
  await page.locator('#h5-tasklinks-save').click();
  await closed(dialog(page));
  await bar('One|Two');
  const answered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tasks');
  release();
  await answered;
  await page.waitForTimeout(500);
  assert.deepEqual(await barNames(page), ['One', 'Two'], 'the older list did not take the link away');
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log('ok - stale lists');
}

async function chinese(browser, task) {
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900, lang: 'zh' });
  await page.goto(`${base}/`);
  await openSession(page, 'WEB-CONSOLE');
  await moreMenu(page);
  assert.equal(await page.locator('#h5-header-links-item').textContent(), '\u94fe\u63a5');
  await page.locator('#h5-header-links-item').click();
  await page.locator('#h5-tasklinks-add').click();
  await dialog(page).locator('.h5-tasklink-row').first().waitFor();
  assert.equal((await page.locator('#h5-tasklinks-dialog-title').textContent()).replaceAll('\u2063', ''), 'WEB-CONSOLE \u7684\u94fe\u63a5'); // keep() marks the task's title
  assert.match(await dialog(page).locator('.h5-tasklink-by').first().textContent(), /\u7531 Claude \u6dfb\u52a0/);
  await dialog(page).locator('.h5-tasklink-name input').first().fill(ZH_NAME);
  await page.locator('#h5-tasklinks-save').click();
  await closed(dialog(page));
  assert.equal((await names(task.id))[0], ZH_NAME);
  await shot(page, 'pc-chinese');
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log('ok - Chinese');
}

(async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => terminal.handleWs(ws, req, { login: 'owner' }));
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let failed = false;
  try {
    const task = await computer(browser);
    await phone(browser);
    await stale(browser);
    await chinese(browser, task);
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    await browser.close();
    for (const task of db.prepare('SELECT id FROM tasks').all()) terminal.closeTaskTerminals(task.id);
    wss.close();
    server.closeAllConnections?.();
    server.close();
    db.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
})();
