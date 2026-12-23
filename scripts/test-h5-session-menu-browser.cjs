// The "⋯" of a session row (scripts/h5-shell/TermMenu.jsx, `SessionPopup`) in real Chromium at 390px (touch) and 1440px (mouse): a popup right under the button,
// right-aligned to it and inside the screen, turned over above the button when there is no room below (a short window, the on-screen keyboard), for a session of
// the selected task and of another task; every way it closes; the rename field keeping the focus; and the "⋯" of a task, which opens the same popup under its button.
// Its two levels: the rare actions behind "More", a submenu beside the popup with a pointer (hover, click, the keys) and the popup's own place under a
// "Back" row with touch input or where there is no room beside it; a second level of one item is that item. The system's Back and Escape go one step.
// H5_SHOT_DIR=<dir> saves screenshots of both levels there.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];
const TASKS = [{ id: 1, title: 'Alpha', status: 'doing' }, { id: 2, title: 'Beta', status: 'doing' }, { id: 3, title: 'Gamma', status: 'doing' }];
const terminals = (id, count) => Array.from({ length: count }, (_, i) => ({ terminal_id: i ? `t${id}-${i + 1}` : 'default', title: `Terminal ${i + 1}` }));
const LISTS = { 1: terminals(1, 30), 2: terminals(2, 14), 3: [{ terminal_id: 'g1', title: 'Chat one', agent: 'claude', ui: 'chat' }] }; // Beta is long, so its first row can be scrolled to the top of the list
LISTS[1][2] = { ...LISTS[1][2], title: 'Claude work', agent: 'claude' };
const RESTART = 'Restart in the working directory';

async function openPage(browser, wide) {
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(process.env.H5_SHOT_DIR ? { deviceScaleFactor: 3 } : {}) });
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
    // The on-screen keyboard: only the visual viewport gets shorter, as on an iPhone.
    const viewport = new EventTarget();
    let keyboard = 0;
    Object.defineProperties(viewport, { height: { get: () => window.innerHeight - keyboard }, width: { get: () => window.innerWidth }, offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 } });
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    window.setKeyboard = height => { keyboard = height; viewport.dispatchEvent(new Event('resize')); };
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const { pathname } = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/tasks') return json(TASKS);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    const list = pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (list) return json(LISTS[list[1]] || []);
    if (pathname === '/api/oss/config') return json({ enabled: false });
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}

function helpers(page, wide, label) {
  const press = locator => (wide ? locator.click() : locator.tap());
  const list = name => page.locator(`#h5-tasks .h5-terminal-list[aria-label="${name}"]`);
  const more = (name, index) => list(name).locator('.h5-terminal-row').nth(index).locator('.h5-terminal-more');
  const popup = page.locator('#h5-session-menu');
  const items = page.locator('#h5-session-menu [role="menuitem"]');
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  const open = async (name, index) => { await more(name, index).scrollIntoViewIfNeeded(); await press(more(name, index)); await items.first().waitFor(); await settled(); };
  const gone = async what => popup.waitFor({ state: 'detached', timeout: 3000 }).catch(() => assert.fail(`${label}: ${what} closes the popup`));
  const boxes = (name, index) => page.evaluate(([list_, row]) => {
    const rect = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
    return {
      button: rect(document.querySelectorAll(`#h5-tasks .h5-terminal-list[aria-label="${list_}"] .h5-terminal-row`)[row].querySelector('.h5-terminal-more')),
      paper: rect(document.querySelector('.h5-session-menu-paper')),
      items: [...document.querySelectorAll('#h5-session-menu [role="menuitem"]')].map(rect),
      inner: { width: innerWidth, height: innerHeight },
    };
  }, [name, index]);
  return { press, list, more, popup, items, open, gone, boxes, settled };
}

function assertInside(g, label) {
  assert.ok(g.paper.left >= 0 && g.paper.right <= g.inner.width && g.paper.top >= 0 && g.paper.bottom <= g.inner.height, `${label}: inside the viewport ${JSON.stringify(g)}`);
}
function assertBelow(g, label) {
  assert.ok(Math.abs(g.paper.top - g.button.bottom) <= 3, `${label}: the popup's top is at the button's bottom ${JSON.stringify([g.button, g.paper])}`);
  assert.ok(Math.abs(g.paper.right - g.button.right) <= 3, `${label}: right-aligned to the button ${JSON.stringify([g.button, g.paper])}`);
  assertInside(g, label);
}
function assertAbove(g, label) {
  assert.ok(Math.abs(g.paper.bottom - g.button.top) <= 3, `${label}: the popup is turned over, its bottom at the button's top ${JSON.stringify([g.button, g.paper])}`);
  assert.ok(Math.abs(g.paper.right - g.button.right) <= 3, `${label}: right-aligned to the button ${JSON.stringify([g.button, g.paper])}`);
  assertInside(g, label);
}

async function setup(page, h, wide) {
  if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await h.press(page.locator('.h5-task-item', { hasText: 'Alpha' }));
  await h.press(h.list('Alpha').locator('.h5-terminal-main').first());
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Alpha');
  if (!wide) { await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); await page.locator('#h5-open-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'visible' }); }
  await h.list('Phone terminals').locator('.h5-terminal-row').nth(29).waitFor();
  await page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
}

// The second level of the open menu: beside the popup with a pointer, in its place with touch. The menu is left open on its first level (a computer: the
// submenu closed with ArrowLeft, the focus on "More").
async function secondLevel(page, h, wide, label, expected, name, index) {
  const more = page.locator('#h5-session-menu [aria-haspopup="menu"]');
  const sub = page.locator('#h5-session-submenu');
  const back = page.locator('#h5-session-menu [data-track-detail="Back"]');
  const under = page.locator(wide ? '#h5-session-submenu > [role="menuitem"]' : '#h5-session-menu-actions > [role="menuitem"]:not([data-track-detail="Back"])');
  await h.press(more);
  await (wide ? sub : back).waitFor();
  await h.settled();
  assert.deepEqual(await under.allTextContents(), expected, `${label}: behind More`);
  const looks = await under.evaluateAll(nodes => nodes.map(node => ({ danger: node.classList.contains('danger'), color: getComputedStyle(node).color, height: node.getBoundingClientRect().height, ruled: node.classList.contains('MuiMenuItem-divider') })));
  assert.deepEqual(looks.map(item => item.danger), expected.map(text => text === RESTART), `${label}: only Restart is a danger item`);
  assert.equal(looks.at(-1).color, 'rgb(244, 67, 54)', `${label}: in the error colour`);
  assert.deepEqual(looks.map(item => item.ruled), expected.map((text, at) => at === expected.length - 2), `${label}: a divider above Restart`);
  const boxes = await h.boxes(name, index);
  if (wide) {
    assert.equal(await back.count(), 0, `${label}: no Back row with a pointer`);
    const place = await page.evaluate(() => {
      const box = node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      return { paper: box(document.querySelector('.h5-session-menu-paper')), sub: box(document.querySelector('.h5-session-submenu-paper')), more: box(document.querySelector('#h5-session-menu [aria-haspopup="menu"]')), first: box(document.querySelector('#h5-session-submenu [role="menuitem"]')), width: innerWidth, height: innerHeight };
    });
    assert.ok(place.sub.left >= place.paper.right - 1 || place.sub.right <= place.paper.left + 1, `${label}: the submenu is beside the popup ${JSON.stringify(place)}`);
    assert.ok(place.sub.left >= 0 && place.sub.right <= place.width && place.sub.top >= 0 && place.sub.bottom <= place.height, `${label}: inside the window ${JSON.stringify(place)}`);
    assert.ok(Math.abs(place.first.top - place.more.top) <= 2 || place.sub.bottom >= place.height - 9, `${label}: its first item is level with "More" ${JSON.stringify(place)}`);
    if (process.env.H5_SHOT_DIR) await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `session-menu-1440-${name === 'Beta' ? 'other' : 'row'}${index}.png`) });
    await page.keyboard.press('ArrowLeft');
    await sub.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-haspopup')), 'menu', `${label}: the focus is back on "More"`);
  } else {
    assert.equal(await sub.count(), 0, `${label}: no submenu with touch`);
    assert.equal((await h.items.allTextContents())[0], 'Back', `${label}: the first row goes back`);
    for (const item of boxes.items) assert.ok(item.height >= 44, `${label}: a 44px item (${item.height})`);
    assertInside(boxes, `${label} second level`);
    if (process.env.H5_SHOT_DIR) await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `session-menu-390-second-${name === 'Beta' ? 'other' : 'row'}${index}.png`) });
    await back.tap();
    await more.waitFor();
  }
  await h.settled();
}

// The system's Back and Escape are one step: from the second level to the first (the focus on "More"), then the menu closes. The page stays on its session.
async function oneStepBack(page, h, wide, label) {
  const more = page.locator('#h5-session-menu [aria-haspopup="menu"]');
  const second = page.locator(wide ? '#h5-session-submenu' : '#h5-session-menu [data-track-detail="Back"]');
  const at = () => page.evaluate(() => ({ url: location.href, task: document.getElementById('h5-task-name').textContent, drawer: Boolean(document.querySelector('#h5-tasks')?.checkVisibility()) }));
  const before = await at();
  const escape = () => page.keyboard.press('Escape');
  const systemBack = () => page.goBack();
  for (const [name, step] of [['Back', systemBack], ['Escape', escape], ['Back', systemBack]]) { // the third round: the entries were not used up
    await h.open('Phone terminals', 1);
    await h.press(more);
    await second.waitFor();
    await h.settled();
    await step();
    await second.waitFor({ state: 'detached', timeout: 3000 }).catch(() => assert.fail(`${label}: ${name} leaves the second level`));
    await h.settled();
    assert.deepEqual(await h.items.allTextContents(), ['Rename', 'More', 'Delete session'], `${label}: ${name} shows the first level`);
    await page.waitForFunction(() => document.activeElement.getAttribute('aria-haspopup') === 'menu', null, { timeout: 2000 }).catch(() => assert.fail(`${label}: ${name} puts the focus on "More"`));
    await step();
    await h.gone(`${name} on the first level`);
    assert.deepEqual(await at(), before, `${label}: ${name} stays on the session`);
  }
  // The "Back" row (or ArrowLeft) gives the second level's history entry back: one Back then closes the menu.
  await h.open('Phone terminals', 1);
  await h.press(more);
  await second.waitFor();
  await h.settled();
  if (wide) await page.keyboard.press('ArrowLeft'); else await second.tap();
  await second.waitFor({ state: 'detached' });
  await page.waitForTimeout(100);
  await page.goBack();
  await h.gone('Back after the "Back" row');
  assert.deepEqual(await at(), before, `${label}: and stays on the session`);
}

// The submenu with the keys and the pointer alone.
async function submenuInput(page, h, label) {
  const more = page.locator('#h5-session-menu [aria-haspopup="menu"]');
  const sub = page.locator('#h5-session-submenu');
  const focused = () => page.evaluate(() => document.activeElement.textContent);
  await h.open('Phone terminals', 1);
  await more.hover();
  await sub.waitFor();
  assert.equal(await more.getAttribute('aria-expanded'), 'true', `${label}: a resting pointer opens it`);
  await page.locator('#h5-session-submenu > [role="menuitem"]').first().hover();
  await page.waitForTimeout(450);
  assert.equal(await sub.count(), 1, `${label}: it stays while the pointer is in it`);
  await h.items.filter({ hasText: 'Rename' }).hover();
  await sub.waitFor({ state: 'detached', timeout: 2000 });
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  for (const [open, close] of [['ArrowRight', 'ArrowLeft'], ['Enter', 'Escape']]) {
    await h.open('Phone terminals', 1);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), 'More', `${label}: the arrows reach More`);
    await page.keyboard.press(open);
    await sub.waitFor();
    await page.waitForFunction(() => document.activeElement.closest('#h5-session-submenu'));
    assert.equal(await focused(), 'Remember this', `${label}: ${open} moves into the submenu`);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), 'Start command…', `${label}: the arrows move inside it`);
    await page.keyboard.press(close);
    await sub.waitFor({ state: 'detached' });
    assert.equal(await h.popup.count(), 1, `${label}: ${close} closes only the submenu`);
    assert.equal(await focused(), 'More', `${label}: and returns to More`);
    await page.keyboard.press('Escape');
    await h.gone('Escape');
  }
  // Choosing an item of the submenu closes both.
  await h.open('Phone terminals', 1);
  await more.click();
  await page.locator('#h5-session-submenu [role="menuitem"]', { hasText: 'Remember this' }).click();
  await h.gone('choosing in the submenu');
  await page.locator('#h5-remember-text').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#h5-task-dialog').waitFor({ state: 'detached' });
  // A narrow window with a mouse has no room beside the popup: the second level takes its place, and the keys go back.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(350);
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').click();
  await h.list('Phone terminals').locator('.h5-terminal-row').nth(29).waitFor();
  await h.settled();
  await h.open('Phone terminals', 1);
  await more.click();
  await page.locator('#h5-session-menu [data-track-detail="Back"]').waitFor();
  assert.equal(await sub.count(), 0, `${label}: no submenu without room`);
  await h.settled();
  assertInside(await h.boxes('Phone terminals', 1), `${label} narrow window`);
  await page.keyboard.press('Escape');
  await more.waitFor();
  assert.equal(await h.popup.count(), 1, `${label}: Escape goes back to the first level`);
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(350);
}

async function run(browser, wide) {
  const label = wide ? 'PC 1440px' : 'phone 390px';
  const { context, page } = await openPage(browser, wide);
  const h = helpers(page, wide, label);
  await setup(page, h, wide);
  const SELECTED = 'Phone terminals';

  // ── Under the button: the selected task, then a task that is not selected ──
  // Its items do not move once they exist: a press whose mouse-down and mouse-up land on different items is lost by the browser (the click goes to the list).
  await page.evaluate(() => {
    window.firstBox = null;
    const watch = new MutationObserver(() => {
      const paper = document.querySelector('.h5-session-menu-paper');
      const item = paper && paper.querySelector('[role="menuitem"]:last-child');
      if (!item) return;
      watch.disconnect();
      const box = item.getBoundingClientRect();
      window.firstBox = { top: box.top, bottom: box.bottom, transform: getComputedStyle(paper).transform };
    });
    watch.observe(document.body, { childList: true, subtree: true });
  });
  await h.open(SELECTED, 1);
  assertBelow(await h.boxes(SELECTED, 1), `${label} selected task`);
  const first = await page.evaluate(() => window.firstBox);
  const last = (await h.boxes(SELECTED, 1)).items.at(-1);
  assert.ok(first.transform === 'none' && Math.abs(first.top - last.top) <= 1 && Math.abs(first.bottom - last.bottom) <= 1, `${label}: the items are in their final place from the first frame ${JSON.stringify([first, last])}`);
  assert.deepEqual(await h.items.allTextContents(), ['Rename', 'More', 'Delete session'], `${label}: the first level`);
  assert.equal(await page.locator('#h5-session-menu-actions').getAttribute('aria-label'), 'Terminal 2', `${label}: the list is named after the session`);
  assert.equal(await page.locator('#h5-term-menu .h5-menu-panel').count(), 0, `${label}: no sheet from the bottom`);
  if (!wide) for (const item of (await h.boxes(SELECTED, 1)).items) assert.ok(item.height >= 44, `${label}: a 44px item (${item.height})`);
  if (!wide && process.env.H5_SHOT_DIR) await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, 'session-menu-390.png') });
  await secondLevel(page, h, wide, label, ['Remember this', 'Start command…', 'Reopen', 'Move up', 'Move down', RESTART], SELECTED, 1);
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  // A Claude session: its view and its backend stay on the first level.
  await h.open(SELECTED, 2);
  assert.deepEqual(await h.items.allTextContents(), ['Rename', 'Switch to chat', 'Switch backend…', 'More', 'Delete session'], `${label}: the first level of a Claude session`);
  if (!wide && process.env.H5_SHOT_DIR) await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, 'session-menu-390-claude.png') });
  await secondLevel(page, h, wide, label, ['Remember this', 'Fork to another backend…', 'Reopen', 'Move up', 'Move down', RESTART], SELECTED, 2);
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  // A second level of one item is that item.
  await page.locator('#h5-task-list').evaluate(node => { node.scrollTop = 1e6; });
  await h.press(page.locator('.h5-task-item', { hasText: 'Gamma' }));
  await h.list('Gamma').locator('.h5-terminal-row').first().waitFor();
  await h.open('Gamma', 0);
  assert.deepEqual(await h.items.allTextContents(), ['Rename', 'Switch to terminal', 'Remember this', 'Delete session'], `${label}: one rare action takes the place of "More"`);
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  await h.press(page.locator('.h5-task-item', { hasText: 'Gamma' }));
  await h.list('Gamma').waitFor({ state: 'detached' });

  await page.evaluate(() => { document.getElementById('h5-task-list').scrollTop = 1e6; });
  await h.press(page.locator('.h5-task-item', { hasText: 'Beta' }));
  await h.list('Beta').locator('.h5-terminal-row').nth(13).waitFor();
  await h.more('Beta', 0).evaluate(node => node.scrollIntoView({ block: 'start' }));
  await h.open('Beta', 0);
  assertBelow(await h.boxes('Beta', 0), `${label} other task`);
  assert.deepEqual(await h.items.allTextContents(), ['Rename', 'More', 'Delete session'], `${label}: the first level for another task`);
  await secondLevel(page, h, wide, label, ['Remember this', 'Start command…', 'Move down', RESTART], 'Beta', 0);
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  await h.press(page.locator('.h5-task-item', { hasText: 'Beta' }));
  await h.list('Beta').waitFor({ state: 'detached' });

  // ── The ways it closes; what is behind it stays ──
  const stays = async what => { if (!wide) assert.equal(await page.locator('#h5-tasks').isVisible(), true, `${label}: ${what} leaves the task sheet open`); };
  await page.evaluate(() => { document.getElementById('h5-task-list').scrollTop = 0; });
  const atFirst = async () => { await page.evaluate(() => { document.getElementById('h5-task-list').scrollTop = 0; }); await page.waitForTimeout(60); await h.open(SELECTED, 1); };

  await atFirst();
  if (wide) await page.mouse.click(1000, 500); else await page.touchscreen.tap(380, 700);
  await h.gone('a tap beside it');
  await stays('a tap beside it');

  await atFirst();
  await page.goBack();
  await h.gone('the back button');
  await stays('the back button');

  await atFirst();
  await page.evaluate(() => { document.getElementById('h5-task-list').scrollTop += 40; });
  await h.gone('scrolling the list');

  await atFirst();
  if (wide) { await page.mouse.move(1000, 500); await page.mouse.wheel(0, 40); }
  else await page.locator('#h5-session-menu .MuiBackdrop-root').evaluate(node => node.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true })));
  await h.gone('a drag beside it');

  // A terminal printing scrolls its own viewport, which has nothing to do with the list; a scroll inside the popup is the popup's own.
  await atFirst();
  await page.evaluate(() => { const view = document.querySelector('.xterm-viewport') || document.createElement('div'); if (!view.isConnected) document.body.append(view); view.dispatchEvent(new Event('scroll')); });
  await page.locator('.h5-session-menu-paper').evaluate(node => node.dispatchEvent(new Event('scroll')));
  await page.waitForTimeout(150);
  assert.equal(await h.popup.count(), 1, `${label}: a scroll elsewhere leaves the popup open`);
  await page.keyboard.press('Escape');
  await h.gone('Escape');

  await atFirst();
  await page.evaluate(() => window.H5UI.actions.collapseAll());
  await h.gone('its row going away');
  await page.locator('.h5-task-item', { hasText: 'Alpha' }).evaluate(node => node.click());
  await h.list(SELECTED).locator('.h5-terminal-row').nth(29).waitFor();

  await atFirst();
  await page.evaluate(() => window.H5UI.actions[window.H5UI.get().wide ? 'toggleSidebar' : 'closeTasks']());
  await h.gone(wide ? 'folding the sidebar' : 'the task sheet closing');
  if (wide) await page.evaluate(() => window.H5UI.actions.toggleSidebar());
  else { await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); await page.locator('#h5-open-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'visible' }); }
  await h.list(SELECTED).locator('.h5-terminal-row').nth(29).waitFor();

  // ── Choosing an item closes it; Rename's field keeps the focus ──
  await atFirst();
  await h.press(h.items.filter({ hasText: 'Rename' }));
  await h.gone('Rename');
  await page.locator('#h5-term-rename-input').waitFor();
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-term-rename-input', `${label}: the rename field has the focus`);
  await page.locator('#h5-term-rename-input').press('Escape');
  await page.locator('#h5-term-rename').waitFor({ state: 'detached' });

  // ── The "⋯" of a task opens the same popup under its button (one pattern for tasks and sessions) ──
  const taskMore = page.locator('.h5-task-more').first();
  await h.press(taskMore);
  await h.popup.waitFor({ state: 'visible' });
  await h.settled();
  assert.equal(await page.locator('#h5-term-menu .h5-menu-panel').count(), 0, `${label}: the task menu is not a sheet from the bottom`);
  const taskBoxes = await page.evaluate(() => {
    const box = node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
    return { button: box(document.querySelector('.h5-task-more')), paper: box(document.querySelector('.h5-session-menu-paper')) };
  });
  assert.ok(Math.abs(taskBoxes.paper.top - taskBoxes.button.bottom) <= 3 && Math.abs(taskBoxes.paper.right - taskBoxes.button.right) <= 3, `${label}: the task menu sits under its button ${JSON.stringify(taskBoxes)}`);
  await page.keyboard.press('Escape');
  await h.gone('Escape on the task menu');

  await oneStepBack(page, h, wide, label);
  if (wide) await submenuInput(page, h, label);

  // ── The last row of a short window: above the button, not cut off ──
  await page.setViewportSize({ width: wide ? 1440 : 390, height: 460 });
  await page.waitForTimeout(350);
  await h.more(SELECTED, 29).evaluate(node => node.scrollIntoView({ block: 'end' })); // at the end of the visible list, whatever is listed after it
  await page.waitForTimeout(60);
  await h.open(SELECTED, 29);
  // On a phone the drawer's destination rows (T-Attention, Mind maps, Settings) lie below the list, so the popup of its last row may still fit below
  // the button (over those rows); it turns over only when it does not.
  const short = await h.boxes(SELECTED, 29);
  if (!wide && short.button.bottom + short.paper.height <= 460) assertBelow(short, `${label} short viewport`);
  else assertAbove(short, `${label} short viewport`);
  await page.keyboard.press('Escape');
  await h.gone('Escape');
  await page.setViewportSize({ width: wide ? 1440 : 390, height: wide ? 900 : 844 });
  await page.waitForTimeout(350);

  if (!wide) {
    // ── The on-screen keyboard counts as the end of the screen: a row that would fit below in the full window turns over above it ──
    await page.evaluate(() => window.setKeyboard(420));
    await page.waitForTimeout(350);
    await page.locator('#h5-task-list').evaluate(node => { node.scrollTop = 0; });
    await page.waitForTimeout(60);
    await h.open(SELECTED, 3);
    const g = await h.boxes(SELECTED, 3);
    assertAbove(g, `${label} keyboard open`);
    assert.ok(g.paper.bottom <= 844 - 420 + 1, `${label}: above the keyboard ${JSON.stringify(g.paper)}`);
    await page.keyboard.press('Escape');
    await h.gone('Escape');
    await page.evaluate(() => window.setKeyboard(0));
  }
  await context.close();
  console.log(`  ${label}: ok`);
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await run(browser, false);
    await run(browser, true);
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('The popup of a session row passed (390px and 1440px).');
})().catch(error => { console.error(error); process.exit(1); });
