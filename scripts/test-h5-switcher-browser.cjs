// The Recent sessions sheet (Switcher.jsx, "Session switcher" in docs/design/session-switcher.md) in real Chromium with mocked servers, on a phone
// (390x844, touch) and a computer (1440x900, a mouse). The switch button (#h5-cycle) opens a bottom sheet over the terminal area, above the tool row (the
// pressed button stays visible): 8px top corners, a handle, the title with "Clear list", "Next session that needs you" while a session waits, then one row
// per session (the rows of the Recent tab), the current one first without a remove button. With a pointer the previous one is selected, in touch input mode
// the current one (the owner's decision, 2026-12-25). A second press (of the button; on a phone the action, or Cmd/Ctrl+J) goes to the previous session, a
// tap on a row or Enter opens that row; a tap on the scrim, a swipe down, Back and Escape close without switching. The x of a row removes it from the list (Undo in a
// snackbar), "Clear list" empties it. The phone sheet is as wide as the screen and at most 60% of its height, then the list scrolls; the computer sheet is
// 560px wide, centred on the terminal area, with the keys Up / Down (wrapping), Home / End, Enter, Delete and Escape and a line that names them; Cmd+J (Ctrl+J
// outside the terminal on other systems, Ctrl+Shift+J anywhere) opens and closes it and does nothing with a dialog open. Reduced motion: no slide.
// A session of another engine (K01) is a row too, and the list is remembered (the shared page state; here, without a server for it, in this browser).
// A session made through the fan's New session (`addSession(ref, { replaceCurrent: true })`) takes the shown session's place in the list: the old entry is
// forgotten (a tombstone in the shared page state), the new one is first, and a failed or cancelled creation, or the "+" of a row, removes nothing.
// On a phone a close by a finger or Back leaves no focus outline on the title and no field focused; a hardware keyboard's close keeps the focus there.
// H5_SHOT_DIR=<dir> saves screenshots there.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing' }, { id: 2, title: 'Write docs', status: 'doing' }];
const TERMINALS = {
  1: [{ terminal_id: 'default', title: 'Terminal 1' }, { terminal_id: 'c1', title: 'Claude work', agent: 'claude' }],
  2: [{ terminal_id: 'd1', title: 'Docs shell' }],
};
const REMOTE_TASKS = [{ id: 5, title: 'Build server', status: 'doing' }];
const REMOTE_TERMINALS = { 5: [{ terminal_id: 'k1', title: 'Build shell' }] };
// Write docs / Docs shell finished and was not seen (it needs the person); K01's build shell runs.
const ACTIVITY = { 2: { d1: 'done' } };
const REMOTE_ACTIVITY = { 5: { k1: 'running' } };
const GROUPS = [{ key: 'doing', name: 'In progress', sort_order: 1 }];
let made = 0; // the terminals the mocked server made (POST), n1, n2, ...
let failNext = false; // the next POST fails

async function openPage(browser, viewport, { touch, reducedMotion = false }) {
  // Reduced motion is set when the context is made, before the page loads: switching it on a page that has a drawer sliding in leaves that drawer half closed.
  const context = await browser.newContext({ viewport, ...(reducedMotion ? { reducedMotion: 'reduce' } : {}), ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the classic bottom bar row of a Claude terminal, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    window.sockets = [];
    // Every terminal answers its history at once: a prompt line naming it, so its card can show it.
    window.FakeSocket = class {
      constructor(url) {
        this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this);
        const id = new URL(url).searchParams.get('terminalId');
        setTimeout(() => { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: JSON.stringify({ type: 'history', data: `PREVIEW-${id} $ `, cols: 60, rows: 20 }) }); }, 0);
      }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  });
  await page.route(`${ORIGIN}/**`, route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'K01', status: 'online', base_url: 'http://10.0.0.7:14002', enabled: true }]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/remote-servers/7/tasks' && method === 'GET') return json(REMOTE_TASKS);
    if (p === '/api/task-groups' || p === '/api/remote-servers/7/task-groups') return json(GROUPS);
    if (p === '/api/tasks/terminal-activity') return json(ACTIVITY);
    if (p === '/api/remote-servers/7/terminal-activity') return json(REMOTE_ACTIVITY);
    if (/terminal-subagents$/.test(p)) return json({});
    if (/\/terminal\/ack$/.test(p)) return json({ success: true });
    const local = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (local && method === 'POST') {
      if (failNext) { failNext = false; return json({ error: 'boom' }, 500); }
      const row = { terminal_id: `n${(made += 1)}`, title: `Made ${made}` };
      TERMINALS[local[1]].push(row);
      return json(row, 201);
    }
    if (local && method === 'GET') return json(TERMINALS[local[1]] || []);
    const remote = p.match(/^\/api\/remote-servers\/7\/tasks\/(\d+)\/terminals$/);
    if (remote && method === 'GET') return json(REMOTE_TERMINALS[remote[1]] || []);
    if (p === '/api/remote-servers/7/info') return json({ capabilities: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page, errors };
}

const shown = page => page.evaluate(() => ({ terminal: document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId, task: document.getElementById('h5-task-name').textContent }));
const waitShown = (page, task, terminal) => page.waitForFunction(([name, id]) => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId === id
  && document.getElementById('h5-task-name').textContent === name, [task, terminal], { timeout: 10000 });
// Shows a session the way the task list does (h5.js `openRow`), and waits until it is on screen and has said its prompt.
async function visit(page, ref, terminal, task) {
  await page.evaluate(([r, id]) => window.H5UI.actions.openRow(r, { kind: 'terminal', id }), [ref, terminal]);
  await waitShown(page, task, terminal);
  await page.waitForFunction(id => (document.querySelector(`.h5-xterm[data-terminal-id="${id}"]:not([hidden]) .xterm-rows`)?.textContent || '').includes(`PREVIEW-${id}`), terminal);
}
// The four sessions, oldest first: Fix login / Terminal 1, Write docs / Docs shell, K01 Build server / Build shell, Fix login / Claude work (shown).
async function visitAll(page) {
  await page.waitForFunction(() => (window.H5UI.get().taskList.tasks || []).length === 3, null, { timeout: 15000 });
  await visit(page, 'local|1', 'default', 'Fix login');
  await visit(page, 'local|2', 'd1', 'Write docs');
  await visit(page, 'remote:7|5', 'k1', 'Build server');
  await visit(page, 'local|1', 'c1', 'Fix login');
  await page.waitForFunction(() => window.H5UI.get().recent.length === 4);
}
const switcher = page => page.locator('#h5-switcher');
const waitClosed = page => page.waitForFunction(() => !document.getElementById('h5-switcher') && !window.H5UI.get().switcher);
const settled = page => page.waitForTimeout(400); // the 225ms rise
// The page took its sheet's history entry back off (back.mjs: `history.go(-1)` after the sheet is gone, a moment later): a reload or a navigation started before
// that traversal ends is aborted (net::ERR_ABORTED).
const historySettled = page => page.waitForFunction(() => !(history.state && history.state.h5Layer));
const WARNING = 'rgb(255, 167, 38)'; // the dark theme's warning.main (orange 400)
// The rows of the sheet, first to last: key, selected, current, status, name, when, device tag, task, state, remove button, box.
const rows = page => page.evaluate(() => [...document.querySelectorAll('#h5-switcher .h5-recent-row')].map(row => {
  const box = row.getBoundingClientRect();
  const remove = row.querySelector('.h5-recent-remove');
  const rb = remove ? remove.getBoundingClientRect() : null;
  return {
    key: row.dataset.key, selected: row.dataset.selected === 'true', current: row.dataset.current === 'true', status: row.dataset.status,
    name: row.querySelector('.h5-recent-name')?.textContent, when: row.querySelector('.h5-recent-when')?.textContent || '', tag: row.querySelector('.h5-device-tag')?.textContent || null,
    task: row.querySelector('.h5-task-mark')?.title || '', state: row.querySelector('.h5-recent-state')?.textContent || '', look: row.querySelector('.h5-ind')?.dataset.look, border: row.querySelector('.h5-ind') ? getComputedStyle(row.querySelector('.h5-ind')).borderTopColor : null,
    remove: remove ? { label: remove.getAttribute('aria-label'), title: remove.getAttribute('title'), width: Math.round(rb.width), height: Math.round(rb.height), right: Math.round(rb.right) } : null,
    top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right), height: Math.round(box.height),
    focused: row.contains(document.activeElement),
  };
}));
const keysOf = list => list.map(row => row.key);
const selectedKey = async page => (await rows(page)).find(row => row.selected)?.key;
const sheetBox = (page, edgeId = 'h5-actions') => page.evaluate(edgeId => {
  const sheet = document.querySelector('#h5-switcher .h5-switcher-sheet').getBoundingClientRect();
  const scrim = document.querySelector('#h5-switcher .h5-switcher-scrim');
  const edge = document.getElementById(edgeId).getBoundingClientRect().top;
  const cs = getComputedStyle(document.querySelector('#h5-switcher .h5-switcher-sheet'));
  return { left: sheet.left, right: sheet.right, top: sheet.top, bottom: sheet.bottom, width: sheet.width, height: sheet.height, edge, radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomLeftRadius], scrim: getComputedStyle(scrim).backgroundColor, scrimBox: scrim.getBoundingClientRect().toJSON() };
}, edgeId);
const FOOTER = '\u2191 \u2193 to move \u00b7 Enter to open \u00b7 Delete removes from the list \u00b7 Esc to close';

async function touchSwipe(page, cdp, from, to, steps = 12) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(120); // a slow swipe: no flick
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Phone ──
    {
      const { context, page, errors } = await openPage(browser, { width: 390, height: 844 }, { touch: true });
      await page.locator('#h5-tasks').waitFor({ state: 'visible' });
      await page.evaluate(() => window.H5UI.actions.closeTasks());
      await visitAll(page);
      const cdp = await context.newCDPSession(page);
      // Touch input mode has no opener on screen: the Recent row took the sheet's place (scripts/test-h5-recent-row-browser.cjs). The sheet stays for a
      // hardware keyboard's Cmd/Ctrl+J; this script opens it with that key's action. A "second press" is `pressSwitcher`, as for the computer's button.
      assert.equal(await page.locator('#h5-cycle').count(), 0, 'no Recent button in the tools row in touch input mode');
      const openSheet = () => page.evaluate(() => window.H5UI.actions.openSwitcher());
      const cycle = { tap: async () => { if (await page.evaluate(() => Boolean(window.H5UI.get().switcher))) await page.evaluate(() => window.H5UI.actions.pressSwitcher()); else await openSheet(); } };

      await cycle.tap();
      await switcher(page).waitFor({ state: 'visible' });
      await settled(page);
      assert.equal(await switcher(page).getAttribute('role'), 'dialog');
      assert.equal(await switcher(page).getAttribute('aria-label'), 'Recent sessions');
      assert.deepEqual(await page.evaluate(() => Object.keys(window.H5UI.get().switcher).sort()), ['press', 'seq'], 'no preview lines are collected');
      const box = await sheetBox(page);
      assert.equal(box.width, 390, 'phone: the full width');
      assert.ok(Math.abs(box.bottom - 844) <= 1, `on the bottom edge, over the rows it is pulled up from: ${JSON.stringify(box)}`);
      assert.deepEqual(box.radius, ['8px', '8px', '0px'], '8px top corners');
      assert.equal(box.scrim, 'rgba(0, 0, 0, 0.32)', 'the drawer strength');
      assert.ok(Math.abs(box.scrimBox.bottom - 844) <= 1 && box.scrimBox.top <= 1, 'the scrim covers the whole page');
      assert.equal(await page.locator('#h5-switcher .h5-switcher-handle').isVisible(), true, 'a drag handle');
      assert.equal(await page.locator('#h5-switcher h2').textContent(), 'Recent sessions');
      assert.equal(await page.locator('#h5-switcher-clear').textContent(), 'Clear list');
      assert.equal(await page.locator('#h5-switcher .h5-switcher-keys').count(), 0, 'no key line on a phone');

      let list = await rows(page);
      assert.deepEqual(keysOf(list), ['local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default'], 'most recently shown first, the other engine among them');
      assert.equal(list[0].current, true);
      assert.equal(list[0].when, 'now', 'short times, as in the Recent tab');
      assert.equal(list[0].remove, null, 'the current session has no remove button');
      assert.deepEqual(list.map(row => row.selected), [true, false, false, false], 'the current session is selected');
      assert.equal(list[0].focused, true, 'and holds the focus');
      assert.equal(list[1].name, 'Build shell');
      assert.equal(list[1].tag, 'K01');
      assert.deepEqual(list.filter(row => row.key.startsWith('local|')).map(row => row.tag), [null, null, null], 'a row of this engine has no tag');
      assert.equal(list[1].task, 'Build server');
      assert.equal(list[1].state, 'Running');
      assert.match(list[1].when, /^(now|\d+m)$/);
      assert.equal(list[2].status, 'waiting');
      assert.equal(list[2].state, 'Needs you');
      assert.deepEqual([list[2].look, list[2].border], ['need', WARNING], `"Needs you" is the tile's border in the warning colour: ${list[2].border}`);
      for (const row of list.slice(1)) {
        assert.deepEqual([row.remove.label, row.remove.title], ['Remove from Recent', 'Remove from Recent']);
        assert.ok(row.remove.width >= 44 && row.remove.height >= 44, `a 44px target on touch: ${row.remove.width}x${row.remove.height}`);
        assert.equal(row.height, 44, 'rows are one line of 44px on touch');
      }
      assert.equal(await page.locator('#h5-switcher .h5-recent-more').count(), 0, 'no "..." menu in the sheet');
      assert.equal(await page.locator('#h5-switcher-next').textContent(), 'Next session that needs you · Docs shell', 'the first row while a session waits');
      assert.ok(box.height <= 844 * 0.6 + 1, 'at most 60% of the screen');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'recent-sheet-phone.png') });

      // A second press switches to the previous session, though the current row is selected.
      await cycle.tap();
      await waitShown(page, 'Build server', 'k1');
      await waitClosed(page);
      // And a press and a second press again: back to Fix login / Claude work.
      await cycle.tap();
      await cycle.tap();
      await waitShown(page, 'Fix login', 'c1');
      await waitClosed(page);

      // Enter on the selected (current) row only closes the sheet.
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      await page.keyboard.press('Enter');
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'c1', task: 'Fix login' }, 'Enter on the current row does not switch');
      // Delete on it does nothing, and once the keys moved the selection a second press opens the selected row.
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      await page.keyboard.press('Delete');
      await page.waitForTimeout(150);
      assert.equal((await rows(page)).length, 4, 'the current session cannot be removed');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await cycle.tap();
      await waitShown(page, 'Write docs', 'd1');
      await waitClosed(page);
      await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'c1' }));
      await waitShown(page, 'Fix login', 'c1');

      // Cmd/Ctrl+J from a hardware keyboard: pressed again it goes to the previous session, as another press.
      const shortcut = await page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '') ? 'Meta+j' : 'Control+Shift+J'));
      await page.keyboard.press(shortcut);
      await switcher(page).waitFor();
      await settled(page);
      assert.equal(await selectedKey(page), 'local|1|c1');
      await page.keyboard.press(shortcut);
      await waitShown(page, 'Write docs', 'd1');
      await waitClosed(page);
      await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'c1' }));
      await waitShown(page, 'Fix login', 'c1');

      // A tap on a row opens that session and closes the sheet.
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      await page.locator('#h5-switcher .h5-recent-row[data-key="local|2|d1"] .h5-recent-main').tap();
      await waitShown(page, 'Write docs', 'd1');
      await waitClosed(page);
      assert.equal(await page.locator('#h5-switcher-next').count(), 0);

      // "Next session that needs you" opens the session that waits (here Write docs is shown, so another one has to wait: none does).
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      assert.equal(await page.locator('#h5-switcher-next').count(), 0, 'no row when no other session waits (Write docs is the one, and it is shown)');
      await page.keyboard.press('Escape');
      await waitClosed(page);
      await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'c1' }));
      await waitShown(page, 'Fix login', 'c1');
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      await page.locator('#h5-switcher-next').tap();
      await waitShown(page, 'Write docs', 'd1');
      await waitClosed(page);

      // Closing without switching: Back, the scrim, a swipe down on the sheet, Escape. The focus goes back to the button each time.
      await cycle.tap();
      await switcher(page).waitFor();
      await page.waitForFunction(() => history.state && history.state.h5Layer >= 1);
      await page.goBack();
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'd1', task: 'Write docs' }, 'Back closes without switching');
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      await page.touchscreen.tap(195, 60); // the scrim above the sheet
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'd1', task: 'Write docs' }, 'a tap outside closes without switching');
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      const handle = await page.locator('#h5-switcher .h5-switcher-handle').boundingBox();
      await touchSwipe(page, cdp, { x: 195, y: handle.y + 6 }, { x: 198, y: handle.y + 190 });
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'd1', task: 'Write docs' }, 'a swipe down closes without switching');
      await cycle.tap();
      await switcher(page).waitFor();
      await settled(page);
      await touchSwipe(page, cdp, { x: 195, y: handle.y + 6 }, { x: 195, y: handle.y + 30 });
      await settled(page);
      assert.equal(await switcher(page).count(), 1, 'a short swipe springs back');
      await page.keyboard.press('Escape');
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'd1', task: 'Write docs' }, 'Escape closes without switching');

      // Kept in the shared page state (this mocked server has none, so it stays in this browser, public/js/page-state.js).
      const stored = await page.evaluate(() => window.TAPageState.recent().map(entry => `${entry.instance}|${entry.task}|${entry.terminal}`));
      assert.deepEqual(stored, ['~local|2|d1', '~local|1|c1', '~remote:7|5|k1', '~local|1|default']);
      assert.equal(await page.evaluate(() => localStorage.getItem('h5-recent-sessions')), null, 'the old per-browser key is not written');
      await historySettled(page);
      await page.reload();
      await page.waitForFunction(() => window.H5UI.get().recent.length === 4, null, { timeout: 15000 });
      await waitShown(page, 'Write docs', 'd1');

      // Remove from Recent with the x of a row: only the list changes; Undo brings the row back in its place. Open on [d1 current, c1, k1, default].
      await page.evaluate(() => window.H5UI.actions.openSwitcher());
      await switcher(page).waitFor();
      await settled(page);
      assert.equal(await selectedKey(page), 'local|2|d1');
      await page.locator('#h5-switcher .h5-recent-row[data-key="local|1|c1"] .h5-recent-remove').tap();
      await page.waitForFunction(() => !document.querySelector('#h5-switcher .h5-recent-row[data-key="local|1|c1"]'));
      list = await rows(page);
      assert.deepEqual(keysOf(list), ['local|2|d1', 'remote:7|5|k1', 'local|1|default'], 'only that row went');
      assert.equal(list.find(row => row.selected).key, 'local|2|d1', 'the current row keeps the selection');
      assert.ok(!(await page.evaluate(() => window.H5UI.get().recent.map(entry => `${entry.sourceKey}|${entry.taskId}|${entry.terminalId}`))).includes('local|1|c1'), 'it left the Recent list');
      assert.deepEqual(await shown(page), { terminal: 'd1', task: 'Write docs' }, 'the shown session did not change');
      const snack = page.locator('.h5-notice-action', { hasText: 'Removed from Recent' });
      await snack.waitFor();
      await page.waitForTimeout(300);
      assert.equal(await switcher(page).count(), 1, 'the sheet stays open');
      await snack.locator('.h5-notice-action-button').tap();
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 4);
      assert.deepEqual(keysOf(await rows(page)), ['local|2|d1', 'local|1|c1', 'remote:7|5|k1', 'local|1|default'], 'Undo: the same order');

      // Clear list: every row but the current one goes; Undo brings them back.
      await page.locator('#h5-switcher-clear').tap();
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 1);
      assert.equal(await page.locator('#h5-switcher-clear').count(), 0, 'nothing left to clear');
      assert.equal(await page.locator('#h5-switcher .h5-recent-row').first().getAttribute('data-current'), 'true');
      const cleared = page.locator('.h5-notice-action', { hasText: 'Recent list cleared' });
      await cleared.waitFor();
      await cleared.locator('.h5-notice-action-button').tap();
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 4);
      await page.keyboard.press('Escape');
      await waitClosed(page);

      // A short screen: the sheet is at most 60% of it and the list scrolls; the header stays.
      await page.setViewportSize({ width: 390, height: 340 });
      await page.waitForTimeout(300);
      // The rise is watched frame by frame: the sheet comes up from below to its place and never passes it, and the box that holds it is never scrolled.
      // (The selected row used to be scrolled into view with `scrollIntoView` while the sheet was still below its place: that scrolled the holding box, so
      // the sheet rose past its place and jumped back when the motion ended; seen on a phone, 2026-12-02.)
      await page.evaluate(() => {
        window.__rise = [];
        const start = performance.now();
        const tick = () => {
          const root = document.getElementById('h5-switcher');
          const sheet = document.querySelector('#h5-switcher .h5-switcher-sheet');
          if (root && sheet) window.__rise.push({ scroll: root.scrollTop, top: Math.round(sheet.getBoundingClientRect().top) });
          if (performance.now() - start < 1500) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page.evaluate(() => window.H5UI.actions.openSwitcher());
      await switcher(page).waitFor();
      await settled(page);
      const small = await sheetBox(page);
      const rise = await page.evaluate(() => window.__rise);
      assert.ok(rise.length > 3, `the rise was watched: ${rise.length} frames`);
      assert.deepEqual(rise.filter(frame => frame.scroll !== 0), [], 'the box that holds the sheet is never scrolled while it rises');
      assert.deepEqual(rise.filter(frame => frame.top < Math.round(small.top) - 1), [], `the sheet never rises past its place (${Math.round(small.top)})`);
      assert.ok(rise[0].top > small.top + 20, `it starts below its place: ${rise[0].top} > ${small.top}`);
      assert.ok(rise.every((frame, index) => index === 0 || frame.top <= rise[index - 1].top + 1), 'and only moves up');
      // The selected row is in view inside the list, also after the keys moved the selection to the last row (only the list scrolls).
      const rowInList = () => page.evaluate(() => {
        const list = document.querySelector('#h5-switcher .h5-switcher-list').getBoundingClientRect();
        const row = document.querySelector('#h5-switcher [data-selected="true"]').closest('li').getBoundingClientRect();
        return { inside: row.top >= list.top - 1 && row.bottom <= list.bottom + 1, root: document.getElementById('h5-switcher').scrollTop };
      });
      assert.deepEqual(await rowInList(), { inside: true, root: 0 }, 'the selected row is in view when the sheet opens');
      await page.keyboard.press('End');
      await page.waitForTimeout(100);
      assert.deepEqual(await rowInList(), { inside: true, root: 0 }, 'the last row scrolls into view inside the list');
      assert.ok(small.height <= 340 * 0.6 + 1, `at most 60% of a short screen: ${small.height}`);
      const scroll = await page.evaluate(() => { const l = document.querySelector('#h5-switcher .h5-switcher-list'); return { more: l.scrollHeight > l.clientHeight, overflow: getComputedStyle(l).overflowY }; });
      assert.deepEqual(scroll, { more: true, overflow: 'auto' }, 'the list scrolls');
      await page.evaluate(() => { document.querySelector('#h5-switcher .h5-switcher-list').scrollTop = 9999; });
      assert.equal((await sheetBox(page)).top, small.top, 'the sheet itself stays');
      await page.keyboard.press('Escape');
      await waitClosed(page);
      await page.setViewportSize({ width: 390, height: 844 });
      assert.deepEqual(errors, [], 'no page errors on the phone');
      await context.close();
    }

    // ── A finger leaves no focus box on the title; a hardware keyboard keeps it (the owner's report) ──
    {
      const { context, page, errors } = await openPage(browser, { width: 390, height: 844 }, { touch: true });
      await page.locator('#h5-tasks').waitFor({ state: 'visible' });
      await page.evaluate(() => window.H5UI.actions.closeTasks());
      await visitAll(page);
      const cdp = await context.newCDPSession(page);
      await page.locator('#h5-recent-row').waitFor();
      // The upward swipe on the Recent row, then the sheet at rest.
      const pull = async () => {
        await page.waitForFunction(() => !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'));
        await settled(page);
        const row = await page.locator('#h5-recent-row').boundingBox();
        const y = row.y + 20;
        await touchSwipe(page, cdp, { x: 360, y }, { x: 360, y: y - 260 });
        await switcher(page).waitFor();
        await page.waitForFunction(() => window.H5UI.get().switcher && !window.H5UI.get().switcher.pull);
        await settled(page);
      };
      const title = () => page.evaluate(() => {
        const node = document.getElementById('h5-title-switch');
        return { visible: node.classList.contains('Mui-focusVisible'), outline: getComputedStyle(node).outlineStyle, focused: document.activeElement === node };
      });
      const clean = async what => {
        await waitClosed(page);
        await settled(page);
        assert.deepEqual(await title(), { visible: false, outline: 'none', focused: false }, `${what}: no box on the title`);
        assert.equal(await page.evaluate(() => Boolean(document.activeElement && document.activeElement.matches('input, textarea, [contenteditable="true"]'))), false, `${what}: no field takes the focus, so no keyboard opens`);
      };
      await pull();
      const handle = await page.locator('#h5-switcher .h5-switcher-handle').boundingBox();
      await touchSwipe(page, cdp, { x: 195, y: handle.y + 6 }, { x: 195, y: handle.y + 260 });
      await clean('a swipe down');
      await pull();
      await page.touchscreen.tap(195, 60);
      await clean('a tap on the scrim');
      await pull();
      await page.waitForFunction(() => history.state && history.state.h5Layer >= 1);
      await page.goBack();
      await clean('Back');
      await pull();
      await page.locator('#h5-switcher .h5-recent-row[data-current="true"] .h5-recent-main').tap();
      await clean('a tap on the current row');
      await pull();
      await page.locator('#h5-switcher .h5-recent-row[data-key="local|2|d1"] .h5-recent-main').tap();
      await waitShown(page, 'Write docs', 'd1');
      await clean('a tap on another row');
      await pull();
      await page.locator('#h5-switcher .h5-recent-row[data-key="local|1|default"] .h5-recent-remove').tap();
      await page.waitForFunction(() => !document.querySelector('#h5-switcher .h5-recent-row[data-key="local|1|default"]'));
      await page.touchscreen.tap(195, 60);
      await clean('removing a row, then closing');
      // A hardware keyboard: Escape and Enter give the focus, and its outline, to the title. A finger that opened it does not change that.
      await page.evaluate(() => window.H5UI.set({ hasKeyboard: true }));
      const shortcut = await page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '') ? 'Meta+j' : 'Control+Shift+J'));
      for (const [key, open] of [['Escape', 'shortcut'], ['Enter', 'shortcut'], ['Escape', 'swipe']]) {
        if (open === 'swipe') await pull();
        else {
          await page.keyboard.press(shortcut);
          await switcher(page).waitFor();
          await settled(page);
        }
        await page.keyboard.press(key);
        await waitClosed(page);
        await settled(page);
        assert.deepEqual(await title(), { visible: true, outline: 'solid', focused: true }, `${key} after ${open}: the title keeps a visible focus`);
      }
      // Opened by the keys, closed by a finger: no box.
      await page.keyboard.press(shortcut);
      await switcher(page).waitFor();
      await settled(page);
      await page.touchscreen.tap(195, 60);
      await clean('the shortcut, then a tap on the scrim');
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }

    // ── Reduced motion: no slide, the short fade ("Motion" in docs/design/page-motion.md) ──
    {
      const { context, page, errors } = await openPage(browser, { width: 390, height: 844 }, { touch: true, reducedMotion: true });
      await page.locator('#h5-tasks').waitFor({ state: 'visible' });
      await page.evaluate(() => window.H5UI.actions.closeTasks());
      await visitAll(page);
      await page.evaluate(() => window.H5UI.actions.openSwitcher());
      await switcher(page).waitFor({ state: 'visible' });
      // The sheet stands on the Recent row here: with reduced motion nothing slides, it is in its place with a short fade of the whole.
      const style = await page.evaluate(() => ({ transform: document.querySelector('#h5-switcher .h5-switcher-pull').style.transform, moving: document.getAnimations().filter(a => a.id === 'h5-motion:row-pull').length }));
      assert.deepEqual(style, { transform: 'translate(0px, 0px)', moving: 0 }, `reduced motion: no slide (${JSON.stringify(style)})`);
      await page.keyboard.press('Escape');
      await waitClosed(page);
      await context.close();
      const normal = await openPage(browser, { width: 390, height: 844 }, { touch: true });
      await normal.page.locator('#h5-tasks').waitFor({ state: 'visible' });
      await normal.page.evaluate(() => window.H5UI.actions.closeTasks());
      await visitAll(normal.page);
      const rises = await normal.page.evaluate(() => new Promise(resolve => {
        window.H5UI.actions.openSwitcher();
        const end = performance.now() + 3000;
        const step = () => {
          const found = document.getAnimations().some(a => a.id === 'h5-motion:row-pull' && a.effect.getKeyframes().some(f => f.transform));
          if (found || performance.now() > end) resolve(found); else requestAnimationFrame(step);
        };
        step();
      }));
      assert.equal(rises, true, 'the sheet rises out of the row with a transform animation');
      assert.deepEqual(errors, []);
      await normal.context.close();
    }

    // ── Computer ──
    {
      const { context, page, errors } = await openPage(browser, { width: 1440, height: 900 }, { touch: false });
      await visitAll(page);
      const cycle = page.locator('#h5-cycle');
      const ids = await page.evaluate(() => [...document.querySelectorAll('#h5-bottom button, #h5-bottom label')].filter(el => el.getBoundingClientRect().width > 0 && !el.closest('.h5-add-menu')).map(el => el.id));
      assert.deepEqual(ids, ['h5-image', 'h5-voice', 'h5-commands', 'h5-design', 'h5-cycle', 'h5-more', 'h5-translate-send'], 'the switch button is in the row, between Docs and More tools');
      assert.equal(await page.locator('#h5-more .MuiBadge-badge').count(), 0, 'More tools carries no count');
      const size = await cycle.boundingBox();
      assert.ok(Math.abs(size.width - 40) <= 1 && Math.abs(size.height - 40) <= 1, `a 40px icon button like the others: ${JSON.stringify(size)}`);

      await cycle.click();
      await switcher(page).waitFor({ state: 'visible' });
      await settled(page);
      let box = await sheetBox(page, 'h5-bottom');
      const area = await page.evaluate(() => { const t = document.getElementById('h5-terminal').getBoundingClientRect(); const a = document.getElementById('h5-app').getBoundingClientRect(); return { left: a.left, width: a.width, top: t.top }; });
      assert.equal(box.width, 560, 'computer: 560px wide');
      assert.ok(Math.abs((box.left + box.right) / 2 - (area.left + area.width / 2)) <= 1, `centred on the terminal area: ${box.left}..${box.right}`);
      assert.ok(Math.abs(box.bottom - box.edge) <= 1, 'above the bottom row');
      assert.ok(Math.abs(box.scrimBox.top - area.top) <= 1, 'the scrim covers the terminal area');
      assert.equal(await page.locator('#h5-switcher .h5-switcher-keys').textContent(), FOOTER, 'the key line is on a computer');
      assert.equal(await page.locator('#h5-switcher .h5-switcher-handle').isVisible(), false, 'no grip with a pointer');
      let list = await rows(page);
      assert.deepEqual(keysOf(list), ['local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default']);
      assert.equal(list[1].selected, true);
      assert.ok(list.every(row => row.height === 32), 'rows are one line of 32px with a pointer');
      assert.ok(list.slice(1).every(row => row.remove && row.remove.width === 32), 'a 32px x with a pointer');
      assert.equal(await cycle.getAttribute('aria-expanded'), 'true');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'recent-sheet-computer.png') });

      // Keys: Down moves (and wraps), Up moves, Home / End jump; the focus follows.
      await page.keyboard.press('ArrowDown');
      assert.equal(await selectedKey(page), 'local|2|d1');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.equal(await selectedKey(page), 'local|1|c1', 'down from the last row wraps to the first');
      await page.keyboard.press('ArrowUp');
      assert.equal(await selectedKey(page), 'local|1|default', 'up from the first row wraps to the last');
      await page.keyboard.press('Home');
      assert.equal(await selectedKey(page), 'local|1|c1');
      await page.keyboard.press('End');
      assert.equal(await selectedKey(page), 'local|1|default');
      assert.equal((await rows(page)).find(row => row.selected).focused, true, 'the focus is on the selected row');
      // Delete does nothing on the current session.
      await page.keyboard.press('Home');
      await page.keyboard.press('Delete');
      await page.waitForTimeout(150);
      assert.equal((await rows(page)).length, 4, 'the current session cannot be removed');
      // Delete and Backspace remove the selected row; the next one takes the selection; Undo brings it back.
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Delete');
      await page.waitForFunction(() => !document.querySelector('#h5-switcher .h5-recent-row[data-key="remote:7|5|k1"]'));
      assert.equal(await selectedKey(page), 'local|2|d1', 'the row that took its place is selected');
      const snack = page.locator('.h5-notice-action', { hasText: 'Removed from Recent' });
      await snack.waitFor();
      await snack.locator('.h5-notice-action-button').click();
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 4);
      assert.deepEqual(keysOf(await rows(page)), ['local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default'], 'Undo: back in its place');
      await page.keyboard.press('End');
      await page.keyboard.press('Backspace');
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 3);
      assert.equal(await selectedKey(page), 'local|2|d1', 'the last row was removed: the new last row is selected');
      await page.locator('.h5-notice-action', { hasText: 'Removed from Recent' }).locator('.h5-notice-action-button').click();
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 4);
      // The x of a row with the mouse.
      const target = (await rows(page))[2];
      await page.mouse.move((target.left + target.right) / 2, (target.top + target.bottom) / 2);
      await page.locator(`#h5-switcher .h5-recent-row[data-key="${target.key}"] .h5-recent-remove`).click();
      await page.waitForFunction(key => !document.querySelector(`#h5-switcher .h5-recent-row[data-key="${key}"]`), target.key);
      await page.locator('.h5-notice-action', { hasText: 'Removed from Recent' }).locator('.h5-notice-action-button').click();
      await page.waitForFunction(() => document.querySelectorAll('#h5-switcher .h5-recent-row').length === 4);

      // Enter opens the selected row.
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await waitShown(page, 'Write docs', 'd1');
      await waitClosed(page);
      // A second press of the button switches to the selected (previous) session; a click on a row opens it; Escape and the scrim close.
      await cycle.click();
      await cycle.click();
      await waitShown(page, 'Fix login', 'c1');
      await waitClosed(page);
      await cycle.click();
      await switcher(page).waitFor();
      await settled(page);
      await page.locator('#h5-switcher .h5-recent-row[data-key="local|1|default"] .h5-recent-main').click();
      await waitShown(page, 'Fix login', 'default');
      await waitClosed(page);
      await cycle.click();
      await switcher(page).waitFor();
      await settled(page);
      await page.keyboard.press('Escape');
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'default', task: 'Fix login' }, 'Escape closes without switching');
      await cycle.click();
      await switcher(page).waitFor();
      await settled(page);
      await page.mouse.click(box.left - 20 < 0 ? 5 : box.left - 20, 300); // the scrim beside the sheet
      await waitClosed(page);
      assert.deepEqual(await shown(page), { terminal: 'default', task: 'Fix login' });

      // Cmd+J (Ctrl+J elsewhere) opens and closes the sheet.
      const apple = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || ''));
      await page.evaluate(() => document.querySelector('.xterm-helper-textarea')?.focus());
      if (apple) {
        await page.keyboard.press('Control+j');
        await page.waitForTimeout(250);
        assert.equal(await switcher(page).count(), 0, 'Ctrl+J stays the terminal\'s line feed on a Mac');
        await page.keyboard.press('Meta+j');
      } else {
        assert.equal(await page.evaluate(() => Boolean(document.activeElement && document.activeElement.closest('.xterm'))), true, 'the terminal has the focus');
        await page.keyboard.press('Control+j');
        await page.waitForTimeout(250);
        assert.equal(await switcher(page).count(), 0, 'Ctrl+J inside the terminal stays the terminal\'s line feed');
        await page.keyboard.press('Control+Shift+J');
      }
      await switcher(page).waitFor({ state: 'visible' });
      await settled(page);
      assert.equal(await selectedKey(page), 'local|1|c1', 'the shortcut opens the same sheet');
      await page.keyboard.press(apple ? 'Meta+j' : 'Control+Shift+J');
      await waitClosed(page);
      // With a dialog open it does nothing.
      await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'fake-dialog'; document.body.appendChild(d); d.setAttribute('open', ''); });
      await page.keyboard.press(apple ? 'Meta+j' : 'Control+Shift+J');
      await page.waitForTimeout(250);
      assert.equal(await switcher(page).count(), 0, 'no sheet over a dialog');
      await page.evaluate(() => document.getElementById('fake-dialog').remove());
      assert.equal(await page.evaluate(() => window.H5UI.actions.openSwitcher.length), 0);

      // A wider window: the sheet stays 560px.
      await page.setViewportSize({ width: 1920, height: 1080 });
      await cycle.click();
      await switcher(page).waitFor();
      await settled(page);
      box = await sheetBox(page, 'h5-bottom');
      assert.equal(box.width, 560);
      assert.ok(box.height <= 1080 * 0.6 + 1);
      await page.keyboard.press('Escape');
      await waitClosed(page);

      // The narrow row (under 560px): Saved commands and Docs go into More tools; the switch button stays and opens the sheet.
      await page.setViewportSize({ width: 900, height: 900 });
      await page.waitForFunction(() => document.getElementById('h5-bottom').clientWidth < 560 && !document.getElementById('h5-commands'));
      assert.equal(await cycle.isVisible(), true, 'the switch button stays in the narrow row');
      await cycle.click();
      await switcher(page).waitFor();
      await settled(page);
      const narrowBox = await sheetBox(page, 'h5-bottom');
      assert.ok(narrowBox.width <= 560 && narrowBox.width === Math.round(await page.evaluate(() => document.getElementById('h5-app').getBoundingClientRect().width)), `a window narrower than the sheet: the sheet fills the area (${narrowBox.width})`);
      await page.keyboard.press('Escape');
      await waitClosed(page);
      assert.deepEqual(errors, [], 'no page errors on the computer');
      await context.close();
    }

    // ── A session made through the fan replaces the shown one in Recent ("Recent sessions (h5.js)" in docs/design/shared-page-state.md) ──
    {
      const { context, page, errors } = await openPage(browser, { width: 390, height: 844 }, { touch: true });
      await visitAll(page); // shown: Fix login / Claude work; the list: c1, k1, d1, default
      const recentKeys = () => page.evaluate(() => window.H5UI.get().recent.map(entry => `${entry.sourceKey}|${entry.taskId}|${entry.terminalId}`));
      const sharedKeys = () => page.evaluate(() => window.TAPageState.recent().map(entry => `${entry.instance}|${entry.task}|${entry.terminal}`));
      const makeTerminal = async fan => {
        await page.evaluate(replace => window.H5UI.actions.addSession('local|1', replace ? { replaceCurrent: true } : undefined), fan);
        await page.locator('#h5-new-session').waitFor();
        await page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'Terminal' }).click();
      };
      const waitMade = async id => { await waitShown(page, 'Fix login', id); await page.waitForFunction(() => !document.getElementById('h5-new-session')); };
      // The "+" of a row: the session shown before stays in the list.
      await makeTerminal(false);
      await waitMade('n1');
      await page.waitForFunction(() => window.H5UI.get().recent.length === 5);
      assert.deepEqual(await recentKeys(), ['local|1|n1', 'local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default'], 'the "+" keeps the old session under the new one');
      // The fan, but the creation fails: nothing is removed, and the dialog says so.
      failNext = true;
      await makeTerminal(true);
      await page.waitForFunction(() => /Could not create the terminal/.test((document.getElementById('h5-new-session') || {}).textContent || ''));
      assert.deepEqual(await recentKeys(), ['local|1|n1', 'local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default'], 'a failed creation removes nothing');
      // The dialog is closed without a session; the marker of the fan does not stay: the next "+" removes nothing either.
      await page.locator('#h5-term-menu-cancel').click();
      await page.locator('#h5-new-session').waitFor({ state: 'detached' });
      await makeTerminal(false);
      await waitMade('n2');
      await page.waitForFunction(() => window.H5UI.get().recent.length === 6);
      assert.deepEqual(await recentKeys(), ['local|1|n2', 'local|1|n1', 'local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default'], 'a cancelled fan creation leaves nothing behind');
      // The fan: the session shown at the press (n2) goes, the new one (n3) is first, the rest stays.
      await makeTerminal(true);
      await waitMade('n3');
      await page.waitForFunction(() => !window.H5UI.get().recent.some(entry => entry.terminalId === 'n2'));
      assert.deepEqual(await recentKeys(), ['local|1|n3', 'local|1|n1', 'local|1|c1', 'remote:7|5|k1', 'local|2|d1', 'local|1|default'], 'the fan replaces the shown session');
      assert.equal((await sharedKeys()).includes('~local|1|n2'), false, 'it is gone from the shared page state too');
      assert.equal((await sharedKeys())[0], '~local|1|n3');
      assert.ok(TERMINALS[1].some(row => row.terminal_id === 'n2'), 'the session itself stays in its task');
      // It stays gone after a reload (the tombstone is kept), and the session can be opened from its task.
      await historySettled(page);
      await page.reload();
      await page.waitForFunction(() => window.H5UI.get().recent.length === 5, null, { timeout: 15000 });
      assert.equal((await recentKeys()).includes('local|1|n2'), false);
      await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'n2' }));
      await waitShown(page, 'Fix login', 'n2');
      await page.waitForFunction(() => window.H5UI.get().recent[0] && window.H5UI.get().recent[0].terminalId === 'n2');
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }

    console.log('Recent sessions sheet: phone (place above the tool row, scrim, rows, selection, second press, tap a row, next session row, Back / scrim / swipe down / Escape, remove with Undo, Clear list, 60% height and scroll), reduced motion, computer (560px, key line, Up / Down wrap, Home / End, Delete, Enter, x, Cmd/Ctrl+J, dialog guard, wide window, narrow row) and pane passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
