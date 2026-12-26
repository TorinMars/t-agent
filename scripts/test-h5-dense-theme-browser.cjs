// The dense theme of a computer's menus and dialogs ("The dense theme" in docs/design/page-dialogs.md) in real Chromium, with the API mocked, at
// 1440x900 (mouse) and 390x844 (touch). With a pointer a menu item is one line of 30px with 14px text and a 20px icon in a list with 4px above and
// below, and a dialog has a 44px title row (16px title), 16px at the sides, 14px text and a 44px actions row with small buttons. In touch input mode
// the same surfaces keep their sizes. Surfaces: the session menu, the header's More menu, a select's menu in Settings, the New task dialog and a
// delete confirmation. H5_SHOT_DIR=<dir> saves screenshots; MEASURE=1 prints the numbers and asserts nothing.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { openGroup } = require('./settings-test-helper.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const MEASURE = process.env.MEASURE === '1';

async function serve(route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/system/version') return json({ app_version: '2.101.0', boot_id: 'boot-a', engine_name: 'MacBook' });
  if (pathname === '/api/remote-servers') return json([]);
  if (pathname === '/api/agent-config') return json({ schema: { claude: [] }, defaults: { claude: {} }, overrides: {}, status: {}, servers: [] });
  if (pathname === '/api/service-links') return json({ supported: true, links: [] });
  if (pathname === '/auth/me') return json({ effective_work_dir: '/home/me/tasks' });
  if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing', work_dir: '/home/me/tasks/Alpha' }]);
  if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
  return json({ error: 'NOT_FOUND' }, 404);
}

async function openPage(browser, phone) {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; setTimeout(() => { const e = new Event('open'); this.onopen?.(e); this.dispatchEvent(e); }, 20); } close() {} };
    window.Notification = class { close() {} }; window.Notification.permission = 'denied';
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, serve);
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, errors };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));

// The open menu: each item's height, text size and icon size, the list's padding and the room around a divider.
const menuLook = (page, paper) => page.evaluate(selector => {
  const node = [...document.querySelectorAll(selector)].pop();
  const list = node.querySelector('.MuiList-root');
  const items = [...list.querySelectorAll('.MuiMenuItem-root')];
  const px = value => Math.round(parseFloat(value) * 10) / 10;
  const listStyle = getComputedStyle(list);
  const divider = list.querySelector('.MuiDivider-root');
  return {
    items: items.map(item => Math.round(item.getBoundingClientRect().height)),
    text: [...new Set(items.map(item => getComputedStyle(item.querySelector('.MuiListItemText-primary') || item).fontSize))],
    icons: [...new Set(items.flatMap(item => [...item.querySelectorAll('.MuiSvgIcon-root')].map(icon => Math.round(icon.getBoundingClientRect().width))))],
    pad: [px(listStyle.paddingTop), px(listStyle.paddingBottom)],
    divider: divider ? [px(getComputedStyle(divider).marginTop), px(getComputedStyle(divider).marginBottom)] : null,
  };
}, paper);

// The open dialog: the title row, the actions row and its buttons, the text of the content and the space at its sides.
const dialogLook = (page, selector) => page.evaluate(sel => {
  const paper = [...document.querySelectorAll(`${sel} .MuiDialog-paper`)].pop();
  const height = node => (node ? Math.round(node.getBoundingClientRect().height) : null);
  const style = (node, key) => (node ? getComputedStyle(node)[key] : null);
  const title = paper.querySelector('.MuiDialogTitle-root');
  const content = paper.querySelector('.MuiDialogContent-root');
  const text = paper.querySelector('.MuiDialogContentText-root');
  const actions = paper.querySelector('.MuiDialogActions-root');
  const buttons = actions ? [...actions.querySelectorAll('.MuiButton-root')] : [];
  return {
    fullScreen: paper.classList.contains('MuiDialog-paperFullScreen'),
    title: title ? { height: height(title), size: style(title.querySelector('.MuiTypography-h6') || title, 'fontSize'), side: style(title, 'paddingLeft') } : null,
    content: content ? { side: style(content, 'paddingLeft'), text: style(text, 'fontSize') } : null,
    actions: actions ? { height: height(actions), buttons: buttons.map(button => `${height(button)}/${style(button, 'fontSize')}`) } : null,
  };
}, selector);

async function run(browser, phone) {
  const label = phone ? 'touch 390' : 'pointer 1440';
  const { context, page, errors } = await openPage(browser, phone);
  const press = locator => (phone ? locator.tap() : locator.click());
  const shot = async name => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `dense-theme-${phone ? 'p' : 'd'}-${name}.png`) }); };
  const result = {};
  const closeMenu = async paper => { await page.keyboard.press('Escape'); await page.locator(paper).waitFor({ state: 'detached' }); await settled(page); };

  // The session menu (the "⋯" of a session row).
  if (phone) await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await press(page.locator('.h5-task-item', { hasText: 'Alpha' }));
  const row = page.locator('#h5-tasks .h5-terminal-row').first();
  await row.waitFor();
  await press(row.locator('.h5-terminal-more'));
  await page.locator('#h5-session-menu [role="menuitem"]').first().waitFor();
  await settled(page);
  result.session = await menuLook(page, '.h5-session-menu-paper');
  await shot('session-menu');
  await page.keyboard.press('Escape');
  await page.locator('#h5-session-menu').waitFor({ state: 'detached' });

  // The header's More menu, with the session open.
  await press(row.locator('.h5-terminal-main'));
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Alpha');
  await settled(page);
  await press(page.locator('#h5-header-more'));
  await page.locator('#h5-header-more-menu [role="menuitem"]').first().waitFor();
  await settled(page);
  result.more = await menuLook(page, '#h5-header-more-menu');
  await shot('header-more');
  await closeMenu('#h5-header-more-menu');

  // A select's menu in Settings (New sessions: the default thinking effort of a new session).
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true, settingsTarget: null }));
  await openGroup(page, 'new-sessions');
  await settled(page);
  await press(page.locator('#h5-session-defaults-effort [role="combobox"], [role="combobox"]#h5-session-defaults-effort, #h5-session-defaults-effort').first());
  await page.locator('[id^="menu-"] .MuiMenu-paper [role="option"]').first().waitFor();
  await settled(page);
  result.select = await menuLook(page, '[id^="menu-"] .MuiMenu-paper');
  await shot('select-menu');
  await closeMenu('[id^="menu-"] .MuiMenu-paper');
  await page.evaluate(() => window.H5UI.set({ settingsOpen: false, settingsTarget: null }));
  await settled(page);

  // New task, then a delete confirmation.
  await page.evaluate(() => window.H5UI.actions.openNewTask());
  await page.locator('#h5-new-task-dialog .MuiDialog-paper').waitFor({ state: 'visible' });
  await settled(page);
  result.newTask = await dialogLook(page, '#h5-new-task-dialog');
  await shot('new-task');
  await page.keyboard.press('Escape');
  await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' });
  await page.evaluate(() => window.H5UI.set({ taskDialog: { kind: 'delete', id: 1, sourceKey: 'local', title: 'Alpha', workDir: '/home/me/tasks/Alpha' } }));
  await page.locator('#h5-task-delete-text').waitFor();
  await settled(page);
  result.confirm = await dialogLook(page, '#h5-task-dialog');
  await shot('confirm');

  assert.deepEqual(errors, [], `${label}: no page errors`);
  await context.close();
  return result;
}

function check(pointer, touch) {
  for (const [name, menu] of Object.entries({ session: pointer.session, more: pointer.more, select: pointer.select })) {
    // The header's first item carries a helper line under its name, so it is taller; every one-line item is 30px.
    const lines = name === 'more' ? menu.items.slice(1) : menu.items;
    assert.deepEqual([...new Set(lines)], [30], `${name}: every one-line item is 30px (${menu.items})`);
    assert.deepEqual(menu.text, ['14px'], `${name}: 14px text`);
    // The session menu has no item icons, only the small chevron of "More".
    if (name !== 'session') assert.ok(menu.icons.every(size => size === 20), `${name}: 20px icons (${menu.icons})`);
    assert.deepEqual(menu.pad, [4, 4], `${name}: 4px above and below the list`);
    if (menu.divider) assert.deepEqual(menu.divider, [4, 4], `${name}: 4px around a divider`);
  }
  for (const [name, dialog] of Object.entries({ 'New task': pointer.newTask, confirmation: pointer.confirm })) {
    assert.deepEqual(dialog.title, { height: 44, size: '16px', side: '16px' }, `${name}: the title row`);
    assert.equal(dialog.content.side, '16px', `${name}: 16px at the sides of the content`);
    assert.equal(dialog.actions.height, 44, `${name}: the actions row`);
    assert.deepEqual([...new Set(dialog.actions.buttons)], ['28/13px'], `${name}: small buttons`);
  }
  assert.equal(pointer.confirm.content.text, '14px', 'confirmation: 14px text');
  // Touch input keeps the finger sizes.
  for (const [name, menu] of Object.entries({ session: touch.session, more: touch.more, select: touch.select })) {
    assert.ok(menu.items.every(height => height >= 44), `touch ${name}: 44px items (${menu.items})`);
    assert.deepEqual(menu.pad, [8, 8], `touch ${name}: the list keeps 8px`);
  }
  for (const [name, dialog] of Object.entries({ 'New task': touch.newTask, confirmation: touch.confirm })) {
    assert.equal(dialog.title.size, '20px', `touch ${name}: the h6 title`);
    assert.equal(dialog.title.side, '24px', `touch ${name}: 24px at the sides`);
    assert.ok(dialog.actions.buttons.every(button => parseInt(button, 10) >= 44), `touch ${name}: 44px buttons (${dialog.actions.buttons})`);
  }
  assert.equal(touch.confirm.title.height, 64, 'touch confirmation: the 64px title row');
}

async function main() {
  const browser = await chromium.launch();
  try {
    const pointer = await run(browser, false);
    const touch = await run(browser, true);
    if (MEASURE) { console.log(JSON.stringify({ pointer, touch }, null, 1)); return; }
    check(pointer, touch);
    console.log('ok: dense menus and dialogs with a pointer, finger sizes in touch input mode');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exit(1); });
