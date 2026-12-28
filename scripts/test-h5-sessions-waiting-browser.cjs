// Sessions on a phone ("Sessions on a phone" in docs/design/page-terminal-and-bottom-bar.md), in real Chromium with every route mocked, 390x844 touch:
// - the waiting badge (the count of sessions other than the shown one that wait, not the T-Attention count) on the Tasks button, the Sessions destination;
// - the first row of the switcher, "Next session that needs you · <name>", which opens the session that waited longest;
// - one tap in the New session dialog starts a session (named when a name is typed), the chevron opens the earlier sessions, and the name field has no focus in
//   touch input mode;
// - a lost connection: a banner with a countdown and "Reconnect now", no status lines in the terminal output, the failed send's notice with Reconnect;
// - the header's More menu has no session actions (they are in the row menu of the task list: Copy text, Rename, Restart, Delete session), and Delete session asks nothing:
//   "Session deleted" with Undo, the engine is told `delete-later` / `undo-delete`;
// - the Draft key's dot, delete -> the next session of the task, Undo brings it back, a held arrow repeats (Tab does not), a tap on the title opens the switcher.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { autoConfirm, confirmSeen } = require('./h5-confirm-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { phoneDrawer, phoneGo } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const STREAM = '/api/tasks/terminal-activity/stream';

const TASKS = [{ id: 1, title: 'Alpha', status: 'doing' }, { id: 2, title: 'Beta', status: 'doing' }];
const TERMINALS = {
  1: [{ terminal_id: 'default', title: 'Terminal 1' }, { terminal_id: 'c1', title: 'Claude work', agent: 'claude' }, { terminal_id: 'x1', title: 'Third shell' }],
  2: [{ terminal_id: 'b1', title: 'Beta shell' }],
};
const pageErrors = [];
const posts = [];
const controls = [];
const renames = [];

async function openPage(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the classic bottom bar, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
  });
  await page.addInitScript(activityStreamMock);
  await autoConfirm(page); // the page's own confirm dialog (Confirm.jsx) answers the questions of restart and delete
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    // The scheduled tasks bound to what is deleted (docs/design/attention-prompt-schedules.md): none here.
    if (/\/attention\/bound$/.test(p)) return json({ items: [] });
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {} });
    if (p === '/api/tasks/terminal-subagents') return json({});
    const list = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (list && method === 'GET') return json(TERMINALS[list[1]] || []);
    if (list && method === 'POST') {
      const body = route.request().postDataJSON();
      posts.push([p, body]);
      const row = { terminal_id: `n${posts.length}`, title: body.title || 'New session', ...(body.agent ? { agent: body.agent } : {}) };
      TERMINALS[list[1]].push(row);
      return json(row);
    }
    const agentSessions = p.match(/^\/api\/tasks\/(\d+)\/agent-sessions$/);
    if (agentSessions) return json([{ id: 'old1', title: 'Older Claude work', updated_at: 1700000000000 }]);
    const rename = p.match(/^\/api\/tasks\/(\d+)\/terminals\/([^/]+)$/);
    if (rename && method === 'PATCH') { renames.push([rename[1], rename[2], route.request().postDataJSON().title]); const kept = (TERMINALS[rename[1]] || []).find(row => row.terminal_id === rename[2]); if (kept) kept.title = route.request().postDataJSON().title; return json({ title: route.request().postDataJSON().title }); }
    if (/\/terminal\/ack$/.test(p)) return json({ success: true });
    if (/\/terminal\/control$/.test(p)) { controls.push(route.request().postDataJSON()); return json({ success: true }); }
    if (p === '/api/attention') return json({ items: [{ id: 9, title: 'Unrelated', status: 'waiting_user', priority: 'none', source: 'claude', updated_at: new Date().toISOString(), created_at: new Date().toISOString() }], host: 'T01' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}

const push = (page, activity, kinds = {}) => page.waitForFunction(([url, snap]) => window.activityStream && window.activityStream.push(url, snap), [STREAM, { activity, subagents: {}, waiting_kind: kinds }], { timeout: 8000 });
const badge = (page, selector) => page.evaluate(sel => { const el = document.querySelector(`${sel} .MuiBadge-badge:not(.MuiBadge-invisible)`); return el ? el.textContent : null; }, selector);
const waitBadge = (page, selector, text) => page.waitForFunction(([sel, want]) => { const el = document.querySelector(`${sel} .MuiBadge-badge:not(.MuiBadge-invisible)`); return want === null ? !el : Boolean(el) && el.textContent === want; }, [selector, text], { timeout: 8000 });
const shownTerminal = page => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId);
const waitTerminal = (page, id) => page.waitForFunction(want => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId === want, id);
async function openSession(page, task, title) {
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: title });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: task }).tap();
  await row.tap();
  await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
}
const history = (page, data = 'ready $ ') => page.evaluate(text => window.sockets.at(-1).onmessage?.({ data: JSON.stringify({ type: 'history', data: text, cols: 40, rows: 20 }) }), data);
const termText = page => page.evaluate(() => { const t = document.querySelector('.h5-xterm:not([hidden])'); return t ? t.innerText : ''; });

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const { context, page } = await openPage(browser);
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    await openSession(page, 'Alpha', 'Terminal 1');
    await waitTerminal(page, 'default');
    await page.waitForFunction(() => window.sockets.some(s => s.readyState === 1));
    await history(page);

    // ── The waiting badge: none, then two waiting sessions other than the shown one (the T-Attention item is not counted) ──
    await waitBadge(page, '#h5-open-tasks', null);
    await push(page, { 1: { default: 'done', c1: 'done' }, 2: { b1: 'done' } }); // the shown session waits too: not counted
    await waitBadge(page, '#h5-open-tasks', '2');
    assert.equal(await page.locator('#h5-open-tasks').getAttribute('aria-label'), 'Tasks, 2 sessions need you, 1 item needs you');
    assert.equal(await page.locator('#h5-open-tasks .MuiBadge-badge').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(244, 67, 54)', 'the error colour');
    await phoneDrawer(page);
    assert.equal(await page.locator('#h5-drawer-rail #h5-nav-sessions').getAttribute('aria-label'), 'Sessions, 2 sessions need you');
    assert.equal(await page.locator('#h5-drawer-rail #h5-nav-attention .MuiBadge-badge').textContent(), '1', 'the Attention badge keeps its own count');
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    await page.waitForFunction(() => !document.getElementById('h5-tasks'));

    // ── The switcher: first row "Next session that needs you · <name>" (the one that waited longest: Claude work, pushed first) ──
    await page.evaluate(() => window.H5UI.actions.openSwitcher());
    const next = page.locator('#h5-switcher-next');
    await next.waitFor({ state: 'visible' });
    await page.waitForFunction(() => /Claude work/.test(document.getElementById('h5-switcher-next').textContent), null, { timeout: 8000 });
    assert.equal((await next.textContent()).replace(/\s+/g, ' ').trim(), 'Next session that needs you · Claude work');
    await next.tap();
    await waitTerminal(page, 'c1');
    await page.locator('#h5-switcher').waitFor({ state: 'detached' });
    await push(page, {});
    await waitBadge(page, '#h5-open-tasks', null);
    await page.evaluate(() => window.H5UI.actions.openSwitcher());
    await page.locator('#h5-switcher').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-switcher-next').count(), 0, 'no row when nothing waits');
    await page.evaluate(() => window.H5UI.actions.closeSwitcher());

    // ── The title: a real button with an aria-label that opens the task list (the sheet has no opener on screen in touch input mode) ──
    const title = page.locator('#h5-title-switch');
    assert.equal(await title.evaluate(el => [el.tagName === 'DIV' ? el.getAttribute('role') : el.tagName, el.getAttribute('aria-label')].join('|')), 'button|Open the task list');
    await title.tap();
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    await page.waitForFunction(() => !document.getElementById('h5-tasks'));

    // ── The Draft key's dot: while the touch draft box is hidden and holds text ──
    assert.equal(await page.locator('[data-action="draft"] .h5-draft-dot .MuiBadge-badge:not(.MuiBadge-invisible)').count(), 0, 'no dot while the box is empty');
    await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = 'a waiting draft'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('[data-action="draft"] .h5-draft-dot .MuiBadge-badge:not(.MuiBadge-invisible)'));
    assert.equal(await page.locator('[data-action="draft"] .MuiBadge-badge').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(144, 202, 249)', 'the primary colour');

    // ── Lost connection: a banner with a countdown, no status lines in the output, Reconnect now ──
    await history(page, 'clean output\r\n');
    const sockets = await page.evaluate(() => window.sockets.length);
    await page.evaluate(() => window.sockets.at(-1).onclose({ code: 1006 }));
    const banner = page.locator('#h5-lost-banner');
    await banner.waitFor({ state: 'visible' });
    assert.match(await banner.locator('.h5-lost-text').textContent(), /^Disconnected\. Reconnecting in [1-9] s$/);
    const first = Number((await banner.locator('.h5-lost-text').textContent()).match(/in (\d+) s/)[1]);
    await page.waitForFunction(n => Number((document.querySelector('#h5-lost-banner .h5-lost-text').textContent.match(/in (\d+) s/) || [0, n])[1]) < n || !document.getElementById('h5-lost-banner'), first, { timeout: 8000 }).catch(() => {});
    const text = await termText(page);
    assert.ok(!/Connection lost|Terminal disconnected|reconnecting/i.test(text), `no status lines in the terminal output (${JSON.stringify(text)})`);
    // The failed send: the notice says Not sent, offers Reconnect, and the draft stays.
    await page.evaluate(() => { document.getElementById('h5-translate-send').click(); });
    const notice = page.locator('.h5-notice-action', { hasText: 'Not sent' }); // an earlier info notice may still be on screen next to it
    await notice.waitFor({ timeout: 5000 });
    assert.equal((await notice.locator('.h5-notice-message').textContent()).trim(), 'Not sent: the terminal is not connected');
    assert.equal(await page.locator('#h5-translate-input').inputValue(), 'a waiting draft', 'the draft is kept');
    await notice.locator('.h5-notice-action-button', { hasText: 'Reconnect' }).tap();
    await page.waitForFunction(n => window.sockets.length > n, sockets, { timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById('h5-lost-banner'), null, { timeout: 5000 }); // the connection is back: the banner goes
    // No retry planned (the server closed it): "Disconnected." alone, Reconnect now tries at once.
    await page.evaluate(() => window.sockets.at(-1).onclose({ code: 1000 }));
    await banner.waitFor({ state: 'visible' });
    assert.equal((await banner.locator('.h5-lost-text').textContent()).trim(), 'Disconnected.');
    const before = await page.evaluate(() => window.sockets.length);
    await page.locator('#h5-reconnect-now').tap();
    await page.waitForFunction(n => window.sockets.length > n, before);
    await page.waitForFunction(() => !document.getElementById('h5-lost-banner'));
    await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });

    // ── Key repeat: an arrow held repeats, Tab does not ──
    await history(page);
    const keysSent = () => page.evaluate(() => window.sockets.at(-1).sent.filter(item => item.startsWith('\x1b') || item === '\t').length);
    const pressFor = async (selector, ms) => {
      await page.locator(selector).evaluate(el => el.scrollIntoView({ inline: 'center', block: 'nearest' }));
      const box = await page.locator(selector).boundingBox();
      const x = box.x + box.width / 2; const y = box.y + box.height / 2;
      await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up();
    };
    let base = await keysSent();
    await page.locator('#h5-keys [data-key="ArrowLeft"]').click();
    assert.equal((await keysSent()) - base, 1, 'a tap presses once');
    base = await keysSent();
    await pressFor('#h5-keys [data-key="ArrowLeft"]', 1000);
    assert.ok((await keysSent()) - base >= 5, `a held arrow repeats (${(await keysSent()) - base})`);
    base = await keysSent();
    await page.locator('#h5-keys-more').tap(); // Tab is behind "More keys"
    await page.locator('#h5-keys-extra').waitFor({ state: 'visible' });
    await pressFor('#h5-keys [data-key="Tab"]', 1000);
    assert.equal((await keysSent()) - base, 1, 'Tab does not repeat');
    await page.locator('#h5-keys-more').tap();
    await page.locator('#h5-keys-extra').waitFor({ state: 'detached' });

    // ── The header's More menu has no session actions any more: they are in the session row's menu of the task list ──
    await page.locator('#h5-header-more').tap();
    const menu = page.locator('#h5-header-more-menu');
    await menu.waitFor({ state: 'visible' });
    const headerIds = await menu.locator('[role="menuitem"], [role="menuitemcheckbox"]').evaluateAll(items => items.map(el => el.id));
    assert.deepEqual(headerIds.filter(id => /^h5-session-|^h5-header-remember$/.test(id)), [], 'no session action in the header menu');
    assert.deepEqual(headerIds, ['h5-term-width', 'h5-header-links-item', 'h5-input-block', 'h5-header-editor', 'h5-refresh', 'h5-header-update'], 'More: Terminal width, Input line over the prompt, Refresh the page, Update; the handle switches are in Settings, the session actions in the row menu');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    // The same actions from the row's "⋯" in the task list.
    const rowAction = async (name, label) => {
      await page.waitForTimeout(400); // a sheet that was closing is gone
      if (!(await page.evaluate(() => document.body.classList.contains('h5-tasks-open')))) await page.locator('#h5-open-tasks').tap();
      await page.locator('#h5-tasks .h5-terminal-row', { hasText: name }).locator('.h5-terminal-more').tap();
      await page.locator('#h5-session-menu').waitFor({ state: 'visible' });
      const item = page.locator('#h5-session-menu [role="menuitem"]', { hasText: label });
      if (!(await item.count())) await page.locator('#h5-session-menu [aria-haspopup="menu"]').tap();
      await item.tap();
    };
    await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Claude work' }).locator('.h5-terminal-more').tap();
    await page.locator('#h5-session-menu').waitFor({ state: 'visible' });
    const rowItems = await page.locator('#h5-session-menu [role="menuitem"]').allTextContents();
    for (const label of ['Rename', 'Switch backend…', 'More', 'Delete session']) assert.ok(rowItems.includes(label), `the row menu has ${label} (${rowItems.join(', ')})`);
    assert.equal(await page.locator('#h5-session-menu [role="menuitem"]', { hasText: 'Delete session' }).evaluate(el => getComputedStyle(el).color), 'rgb(244, 67, 54)', 'Delete session in the error colour');
    await page.locator('#h5-session-menu [aria-haspopup="menu"]').tap();
    await page.locator('#h5-session-menu [data-track-detail="Back"]').waitFor();
    const moreItems = await page.locator('#h5-session-menu [role="menuitem"]').allTextContents();
    for (const label of ['Copy text', 'Remember this', 'Fork to another backend…', 'Restart in the working directory']) assert.ok(moreItems.includes(label), `behind More there is ${label} (${moreItems.join(', ')})`);
    // Copy text opens the copy view of the shown session.
    await page.locator('#h5-session-menu [role="menuitem"]', { hasText: 'Copy text' }).tap();
    await page.locator('#h5-copy-title').waitFor({ state: 'visible' });
    await page.evaluate(() => window.H5UI.actions.closeCopy && window.H5UI.actions.closeCopy());
    await page.keyboard.press('Escape');
    // Restart asks through the page's confirm dialog and then restarts the session.
    const askedBefore = (await confirmSeen(page)).length;
    await rowAction('Claude work', 'Restart in the working directory');
    await page.waitForTimeout(300);
    assert.equal((await confirmSeen(page)).length, askedBefore + 1, 'Restart asked once');
    assert.deepEqual(controls.at(-1), { action: 'restart-workdir', terminal_id: 'c1' });
    // Rename opens the rename field in place of the row.
    await rowAction('Claude work', 'Rename');
    await page.locator('#h5-term-rename-input').waitFor({ state: 'visible' });
    await page.locator('#h5-term-rename-input').fill('Renamed');
    await page.locator('#h5-term-rename button').tap();
    await page.waitForTimeout(300);
    assert.deepEqual(renames.at(-1), ['1', 'c1', 'Renamed']);
    await page.evaluate(() => window.H5UI.actions.closeTasks());

    // ── Delete session: no question; it leaves the list at once, "Session deleted" offers Undo, and the next session of the task opens (not the first) ──
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    await waitTerminal(page, 'c1');
    const asked = (await confirmSeen(page)).length;
    await rowAction('Renamed', 'Delete session');
    await waitTerminal(page, 'x1'); // the list was default, c1, x1: the one after c1
    assert.deepEqual(controls.at(-1), { action: 'delete-later', terminal_id: 'c1' }, 'the engine is told to delete it later, not now');
    assert.equal((await confirmSeen(page)).length, asked, 'no confirmation dialog');
    const deleted = page.locator('.h5-notice-action', { hasText: 'Session deleted' });
    await deleted.waitFor({ timeout: 5000 });
    assert.ok(await deleted.evaluate(el => el.classList.contains('h5-notice-capsule')), 'feedback: a capsule');
    assert.deepEqual(await deleted.locator('.h5-notice-action-button').allTextContents(), ['Undo']);
    await page.locator('#h5-open-tasks').tap();
    assert.deepEqual(await page.locator('#h5-tasks .h5-terminal-row .h5-terminal-name').allTextContents(), ['Terminal 1', 'Third shell'], 'the session left the list at once');
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    // Undo: the engine is asked, the row is back in its place and the session that was shown comes back.
    await deleted.locator('.h5-notice-action-button').tap();
    await waitTerminal(page, 'c1');
    assert.deepEqual(controls.at(-1), { action: 'undo-delete', terminal_id: 'c1' });
    await page.locator('#h5-open-tasks').tap();
    assert.deepEqual(await page.locator('#h5-tasks .h5-terminal-row .h5-terminal-name').allTextContents(), ['Terminal 1', 'Renamed', 'Third shell'], 'back, in its place');
    await page.evaluate(() => window.H5UI.actions.closeTasks());
    // Without Undo it stays deleted; x1 was the last: the one before it opens.
    await rowAction('Renamed', 'Delete session');
    await waitTerminal(page, 'x1');
    await page.waitForTimeout(300);
    await rowAction('Third shell', 'Delete session');
    await waitTerminal(page, 'default');
    assert.deepEqual(controls.at(-1), { action: 'delete-later', terminal_id: 'x1' });

    // ── One tap starts a session; the chevron opens the earlier ones; no focus in the name field in touch mode ──
    await page.evaluate(() => window.H5UI.actions.addSession('local|1'));
    const dialog = page.locator('#h5-new-session');
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), '', 'the name field has no focus in touch mode');
    await page.locator('#h5-new-name-input').fill('Review');
    const claude = dialog.locator('.h5-choice-row', { hasText: 'Claude' });
    await claude.locator('.h5-choice-earlier').tap();
    await dialog.locator('.h5-choice-label', { hasText: 'Older Claude work' }).waitFor(); // the list shows "Loading…" until the earlier sessions arrive
    assert.deepEqual(await dialog.locator('.h5-choice-label').allTextContents(), ['Back', 'New Claude session', 'Older Claude work'], 'the chevron opens the earlier sessions');
    await dialog.locator('.h5-choice-label', { hasText: 'Back' }).tap();
    assert.equal(posts.length, 0, 'nothing was started by the chevron');
    await dialog.locator('button', { hasText: 'Claude' }).first().tap();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(posts.at(-1), ['/api/tasks/1/terminals', { agent: 'claude', ui: 'chat', title: 'Review' }], 'one tap: a Claude session with the typed name');
    await page.evaluate(() => window.H5UI.actions.addSession('local|1'));
    await dialog.waitFor({ state: 'visible' });
    await page.locator('#h5-new-name-input').fill('Scratch');
    await dialog.locator('button', { hasText: 'Terminal' }).tap();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(posts.at(-1), ['/api/tasks/1/terminals', { title: 'Scratch' }], 'one tap: a terminal with the typed name');

    assert.deepEqual(pageErrors, []);
    await context.close();
    console.log('sessions waiting browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
