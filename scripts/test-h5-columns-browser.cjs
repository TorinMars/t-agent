// The multi-column view of the page (scripts/h5-shell/Columns.jsx, columns.mjs), in real Chromium with mocked servers, at 1440x900 and 1920x1080:
// the header switch shows the default number of iframes of the page in pane mode (`/h5?pane=<id>`) and goes back to the normal view (the same
// terminal again); a reload keeps the mode, the order and the ids; add and close a column (the last one cannot be closed, at most 12, a closed pane
// gets 'forget'); sideways scrolling when the columns do not fit; focus by a click into a column (none taken on load); pane messages
// from a foreign origin, from the top page itself or about another column are ignored; the top page holds no terminal socket while the strip is
// shown; the switch is not offered below the wide breakpoint, on a phone, or on a pane page. While the strip is shown, a ?openChat= link leaves the
// hidden normal view alone and sends `open` to the focused column (else the first).
// Widths: up to four columns share the strip's width (the window less the 72px navigation rail); with more each one is a quarter of it (never below
// 340px) and the strip scrolls sideways; a window resize changes the widths (1920: 462px each; 1000: 340px, so three overflow).
// Scrolling (1440x900, 5 columns): each column is a quarter of the strip (342px), the strip overflows with its own scrollbar and edge shadows only where columns are hidden; a sideways wheel inside a pane scrolls the strip and a
// vertical one does not; Shift+wheel over the top bar scrolls it; Ctrl+Alt+Right inside a pane moves the focus and scrolls, and never reaches the
// terminal; a new column is scrolled into view; 12 columns, not 13; with reduced motion the strip scrolls at once.
// Headers (1440x900): no tab strip; one header per column right above its pane with the device tag and the names from the panes (the panes draw no
// header of their own); a click on a header focuses its column; the actions show on hover or keyboard focus (the focused column always shows "⋯" and
// close); "Project · session ▾" opens and closes that pane's task sheet; every item of the "⋯" menu (terminal width both ways, the width choices,
// maximize and restore, rename with the field focused in the pane, restart asking first, reload of that pane only, close); running and needs you from
// the terminal activity, the bar's summary and "1 needs you" focusing that column; the column list with state words, choosing a column; a header held
// or dragged with the mouse reorders the columns (a lifted copy and a line where it lands, the columns slide on the drop, no pane is reloaded, their DOM
// order never changes), the order is stored and back after a reload; Escape; Ctrl+Alt+Shift+Left / Right from the top page and from inside a pane;
// 12 columns in the list, the last one chosen; close from a header. A touch screen at 1280x800 (44px headers with "⋯" and close always shown, tap, a
// moving finger, a held finger). Reduced motion: moves are instant.
// H5_SHOT_DIR=<dir> saves screenshots of the header switch, of the strip at 1920x1080, of 5 overflowing columns at 1440x900, of the headers, of a
// column that needs the person, of the "⋯" menu, of the column list, of a header mid-drag (2x), of the touch headers, and of the top bar with the
// Update button's red dot (columns-update-bar.png, 2x).
// Update (1440x900): the page's one updater (#h5-update) sits near the bottom of the navigation rail, above Settings, in both views, with its red dot;
// its dialog shows above the strip and gives the focus back; opening the columns adds no second update-status poll.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { confirmNext, confirmTexts, autoConfirm } = require('./h5-confirm-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const FOREIGN = 'http://foreign.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const PANE_URL = /^\/h5\?pane=[a-z0-9]{1,16}$/;
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(root, 'VERSION.json'), 'utf8')).app_version;

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing' }];
const TERMINALS = { 1: [{ terminal_id: 'default', title: 'Terminal 1' }], 2: [{ terminal_id: 'd1', title: 'Docs shell' }] };
const REMEMBERED = { 'h5-task:local': '1', 'h5-terminal:local:1': 'default' };
const pageErrors = [];

// `tags`: the server knows the shared task order and names this machine, so the task list tags its rows with the device (and a pane tells its tab).
// `tablet`: a touch screen at a wide size (touch events, no mouse hover).
// `update`: what /api/system/update-status (and check-update) answer, else they are not mocked; the returned `server` counts the reads and from which frames.
async function openPage(browser, { viewport, touch = false, tablet = false, tags = false, storage = REMEMBERED, url = '/h5', scale = 1, reducedMotion = 'no-preference', update = null }) {
  const server = { status: update, reads: 0, paneReads: 0, checks: 0 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion, ...(touch ? { isMobile: true, hasTouch: true } : tablet ? { hasTouch: true } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  // The remembered storage is written once, by the top page (not again on a reload, and not by the columns).
  await page.addInitScript(saved => {
    if (window === window.top && !sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      for (const [key, value] of Object.entries(saved || {})) localStorage.setItem(key, value);
    }
    // The top page itself must never move the focus into a column (a pane takes it only when the person clicks it).
    if (window === window.top) {
      window.frameFocusCalls = 0;
      const own = HTMLIFrameElement.prototype.focus;
      HTMLIFrameElement.prototype.focus = function focus(...args) { window.frameFocusCalls += 1; return own.apply(this, args); };
    }
    // Every pane message a column receives, from its start, in the top page's `paneInbox`: [pane id, data, origin].
    if (window !== window.top) {
      window.addEventListener('message', event => {
        if (!event.data || event.data.type !== 't-agent-pane') return;
        try { (window.top.paneInbox = window.top.paneInbox || []).push([new URLSearchParams(location.search).get('pane'), event.data, event.origin]); } catch { /* another origin */ }
      });
    }
    window.sockets = [];
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  }, storage);
  await page.addInitScript(activityStreamMock);
  await context.route(`${FOREIGN}/**`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Foreign</title><p>foreign page</p>' }));
  await context.route(`${ORIGIN}/**`, async route => {
    const address = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (address.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(address.pathname)) return route.fulfill({ contentType: TYPES[path.extname(address.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', address.pathname)) });
    if (address.pathname === '/api/remote-servers') return json([]);
    if (server.status && address.pathname === '/api/system/update-status') {
      server.reads += 1;
      const frame = route.request().frame();
      if (frame && frame.parentFrame()) server.paneReads += 1;
      return json(server.status);
    }
    if (server.status && address.pathname === '/api/system/check-update') { server.checks += 1; return json(server.status); }
    if (server.status && address.pathname === '/api/system/update-notified') return json({ success: true });
    if (server.status && address.pathname === '/api/service-links') return json([]);
    if (tags && address.pathname === '/api/system/version') return json({ app_version: APP_VERSION, boot_id: 'b1', engine_name: 'MacBook', instance_id: 'mac-instance-1' });
    if (tags && address.pathname === '/api/task-order') return json({ order: [], updated_at: 1 });
    if (address.pathname === '/api/tasks' && method === 'GET') return json(TASKS);
    if (address.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (address.pathname === '/api/tasks/terminal-activity') return json({});
    if (address.pathname === '/api/tasks/terminal-subagents') return json({});
    if (/^\/api\/tasks\/\d+\/terminal\/ack$/.test(address.pathname)) return json({ success: true });
    const terminals = address.pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/^\/api\/tasks\/\d+\/agent\/conversations$/.test(address.pathname)) return json([]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}${url}`);
  return { context, page, server };
}

// The terminal sockets of the top page that are not closed (the columns have their own windows and sockets).
const openTerminalSockets = page => page.evaluate(() => window.sockets.filter(s => s.readyState !== 3 && s.url.includes('/terminal/ws')).map(s => s.url));
const terminalSocketCount = page => page.evaluate(() => window.sockets.filter(s => s.url.includes('/terminal/ws')).length);
// The ids of the shown columns in the order they are seen (their CSS `order`: their elements keep the order they were created in).
const frameIds = page => page.evaluate(() => [...document.querySelectorAll('#h5-columns .h5-column')].filter(el => getComputedStyle(el).display !== 'none').sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order)).map(el => el.dataset.paneId));
const frameSrcs = page => page.evaluate(() => [...document.querySelectorAll('#h5-columns iframe')].map(el => el.getAttribute('src')));
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('h5-columns') || 'null'));
const opens = page => page.evaluate(() => (window.paneInbox || []).filter(([, data]) => data.event === 'open'));
// The minimum column width the page should use: a quarter of the strip's visible width, never below 340px (columns.mjs minColumnWidth).
const expectedMinWidth = page => page.evaluate(() => Math.max(340, Math.floor(document.getElementById('h5-columns-strip').clientWidth / 4)));
const columnWidths = page => page.evaluate(() => { const strip = document.getElementById('h5-columns-strip'); return { scroll: strip.scrollWidth, client: strip.clientWidth, overflow: strip.hasAttribute('data-overflow'), widths: [...strip.querySelectorAll('.h5-column')].filter(el => getComputedStyle(el).display !== 'none').map(el => el.getBoundingClientRect().width) }; });
// Waits until every shown column is `width` px wide (within 1px), then returns the strip's widths.
async function widthsBecome(page, width) {
  try {
    await page.waitForFunction(w => {
      const strip = document.getElementById('h5-columns-strip');
      return [...strip.querySelectorAll('.h5-column')].filter(el => getComputedStyle(el).display !== 'none').every(el => Math.abs(el.getBoundingClientRect().width - w) <= 1)
        && strip.hasAttribute('data-overflow') === (strip.scrollWidth > strip.clientWidth + 1); // and the overflow mark measured after them (next frame)
    }, width, { timeout: 3000 });
  } catch { /* the assertion below reports them */ }
  return columnWidths(page);
}
const stripState = page => page.evaluate(() => {
  const strip = document.getElementById('h5-columns-strip');
  const box = strip.getBoundingClientRect();
  const focused = document.querySelector('.h5-column[data-focused]');
  return {
    left: strip.scrollLeft, max: strip.scrollWidth - strip.clientWidth, scroll: strip.scrollWidth, client: strip.clientWidth,
    overflow: strip.hasAttribute('data-overflow'), scrollClass: strip.classList.contains('h5-columns-scroll'),
    edges: [...document.querySelectorAll('.h5-columns-edge')].filter(el => el.hasAttribute('data-shown') && getComputedStyle(el).opacity === '1').map(el => el.dataset.side),
    widths: [...strip.querySelectorAll('.h5-column')].map(el => el.getBoundingClientRect().width),
    focus: focused ? focused.dataset.paneId : null,
    focusWhole: focused ? (() => { const r = focused.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; })() : null,
    active: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.paneId || null : null,
  };
});
// Waits until exactly these edge shadows are shown (after their short fade), then returns them.
async function edgesShown(page, sides) {
  const want = [...sides].sort().join(',');
  try {
    await page.waitForFunction(w => [...document.querySelectorAll('.h5-columns-edge')].filter(el => el.hasAttribute('data-shown') && getComputedStyle(el).opacity === '1').map(el => el.dataset.side).sort().join(',') === w
      && [...document.querySelectorAll('.h5-columns-edge:not([data-shown])')].every(el => getComputedStyle(el).opacity === '0'), want, { timeout: 3000 });
  } catch { /* the assertion below reports what is shown */ }
  return (await stripState(page)).edges.sort();
}
const paneFrame = (page, id) => page.frames().find(frame => frame.url().endsWith(`/h5?pane=${id}`));
async function waitFrames(page, count) {
  await page.waitForFunction(n => document.querySelectorAll('#h5-columns .h5-column').length === n && [...document.querySelectorAll('#h5-columns .h5-column')].every(el => getComputedStyle(el).display !== 'none'), count, { timeout: 5000 });
}
async function shownTerminal(page, name) {
  await page.waitForFunction(text => document.getElementById('h5-session-name') && document.getElementById('h5-session-name').textContent === text
    && window.sockets.some(s => s.readyState === 1 && s.url.includes('terminalId=default')), name, { timeout: 8000 });
}


// ── Column headers and reordering ──
const domIds = page => page.evaluate(() => [...document.querySelectorAll('#h5-columns .h5-column')].map(el => el.dataset.paneId));
// The shown columns from left to right as laid out (offsetLeft in the strip: a slide in progress does not count).
const placeIds = page => page.evaluate(() => [...document.querySelectorAll('#h5-columns .h5-column')].filter(el => el.offsetParent).sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId));
// The headers in the order they are seen: each is inside its column, so they follow the columns.
const headIds = page => page.evaluate(() => [...document.querySelectorAll('#h5-columns .h5-column-head')].filter(el => el.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(el => el.dataset.paneId));
const headOf = id => `#h5-columns .h5-column-head[data-pane-id="${id}"]`;
const actOf = (id, action) => `${headOf(id)} [data-action="${action}"]`;
// Which of a header's action buttons are drawn (display is not none).
const shownActs = (page, id) => page.evaluate(sel => [...document.querySelectorAll(`${sel} .h5-column-act`)].filter(el => getComputedStyle(el).display !== 'none').map(el => el.dataset.action), headOf(id));
// A column closed from its header: the pointer goes over the header (its actions show on hover), then on its close button.
// Closing shows "Column closed" with Undo; what the column keeps is forgotten when that notice is over (`finish`: now, instead of waiting 8 s).
async function closeFromHeader(page, id, { finish = true } = {}) {
  await page.locator(headOf(id)).scrollIntoViewIfNeeded();
  await page.locator(`${headOf(id)} .h5-column-dot`).hover();
  await page.locator(actOf(id, 'close')).click();
  if (finish) await page.evaluate(() => window.H5UI.actions.finishColumnCloses());
}
// A mark in each pane's window and a count of iframe loads: a pane that was reloaded (its iframe moved in the DOM, or loaded again) loses its mark.
const markPanes = page => page.evaluate(() => {
  window.paneLoads = 0;
  for (const el of document.querySelectorAll('#h5-columns iframe')) {
    el.contentWindow.paneMark = `mark-${el.dataset.paneId}`;
    el.keptWindow = el.contentWindow;
    el.addEventListener('load', () => { window.paneLoads += 1; });
  }
});
const panesKept = page => page.evaluate(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentWindow === el.keptWindow && el.contentWindow.paneMark === `mark-${el.dataset.paneId}`) && window.paneLoads === 0);
// Records, every frame, which columns are seen sliding (a running animation with a transform), until `movedColumns`.
const watchMoves = page => page.evaluate(() => {
  window.columnMoves = new Set();
  const tick = () => {
    for (const el of document.querySelectorAll('#h5-columns .h5-column')) {
      if (el.getAnimations().some(a => a.playState === 'running') && getComputedStyle(el).transform !== 'none') window.columnMoves.add(el.dataset.paneId);
    }
    window.moveWatch = requestAnimationFrame(tick);
  };
  tick();
});
const movedColumns = page => page.evaluate(() => { cancelAnimationFrame(window.moveWatch); return [...window.columnMoves].sort(); });
const settled = page => page.waitForFunction(() => !document.querySelector('.h5-column-head-float') && document.getAnimations().filter(a => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.h5-column')).length === 0, null, { timeout: 3000 });
// A mouse press on a header (on its state dot, not a button), an optional hold, a move along the strip to x in steps, and the release (`midway` runs before it).
async function mouseDrag(page, id, toX, { hold = false, steps = 12, midway } = {}) {
  const box = await page.locator(`${headOf(id)} .h5-column-dot`).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  if (hold) await page.waitForTimeout(550);
  for (let index = 1; index <= steps; index += 1) { await page.mouse.move(x + ((toX - x) * index) / steps, y); await page.waitForTimeout(16); }
  if (midway) await midway();
  await page.mouse.up();
}
const columnCenter = async (page, id) => { const box = await page.locator(headOf(id)).boundingBox(); return box.x + box.width / 2; };
const said = page => page.locator('#h5-columns-live').textContent();
// The panes say their task and session; wait until every given header shows a session from its pane.
async function panesNamed(page, ids) {
  await page.waitForFunction(list => list.every(id => document.querySelector(`#h5-columns .h5-column-head[data-pane-id="${id}"] .h5-column-session`)), ids, { timeout: 10000 });
}
const headName = (page, id) => page.evaluate(sel => { const el = document.querySelector(sel); return [el.querySelector('.h5-column-title'), el.querySelector('.h5-column-session')].filter(Boolean).map(node => node.textContent).join(' '); }, headOf(id));
const inbox = (page, id, event) => page.evaluate(([own, kind]) => (window.paneInbox || []).filter(([pane, data]) => pane === own && data.event === kind).map(([, data]) => data), [id, event]);

(async () => {
  // Scrollbars are drawn (headless Chromium hides them by default), so the strip's own scrollbar takes its place as on a real screen.
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── 1440x900: the whole cycle ──
    {
      const label = '1440x900';
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
      await shownTerminal(page, 'Terminal 1');
      // The way in is the Columns destination of the navigation rail (the header has no switch any more).
      const open = page.locator('#h5-nav-columns');
      assert.equal(await open.getAttribute('aria-label'), 'Columns', `${label}: the destination has its aria-label`);
      assert.equal(await open.getAttribute('aria-current'), null);
      assert.equal(await page.locator('#h5-nav-sessions').getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('#h5-columns-open').count(), 0, `${label}: no header switch`);
      assert.equal(await page.locator('#h5-columns').count(), 0, `${label}: the normal view at first`);

      // On: floor((1440 - 72) / 340) = 4 columns, each an iframe of /h5?pane=<id>, sharing the strip right of the navigation rail evenly (4 x 342) with
      // no sideways scrolling; the page under it is hidden and holds no terminal socket.
      await open.click();
      await waitFrames(page, 4);
      const minWidth = await expectedMinWidth(page);
      assert.equal(minWidth, 342, `${label}: a quarter of the strip`);
      const four = await widthsBecome(page, 342);
      assert.ok(four.scroll <= four.client + 1 && !four.overflow, `${label}: four columns fit (${JSON.stringify(four)})`);
      assert.ok(four.widths.length === 4 && four.widths.every(w => Math.abs(w - 342) <= 1), `${label}: each 342px (${four.widths})`);
      assert.deepEqual(await edgesShown(page, []), [], `${label}: no edge shadow when nothing is hidden`);
      // A fifth column does not fit: the strip scrolls sideways instead of squeezing, and the new column was scrolled into view.
      await page.locator('#h5-columns-add').click();
      await waitFrames(page, 5);
      const ids = await frameIds(page);
      assert.equal(new Set(ids).size, 5, `${label}: five distinct ids (${ids})`);
      for (const src of await frameSrcs(page)) assert.match(src, PANE_URL, `${label}: an iframe of the page in pane mode`);
      assert.equal(await page.locator('#h5-app').isVisible(), false, `${label}: the normal page is hidden under the strip`);
      assert.equal(await page.locator('#h5-tasks').isVisible(), false, `${label}: and its sidebar`);
      assert.deepEqual(await openTerminalSockets(page), [], `${label}: the top page closed its terminal socket`);
      assert.deepEqual(await stored(page), { on: true, ids, tab: 'columns' }, `${label}: mode, ids and the tab are remembered`);
      assert.equal(await page.locator('#h5-nav-sessions').getAttribute('aria-label'), 'Sessions', `${label}: Sessions leaves the view`);
      assert.equal(await page.locator('#h5-nav-columns').getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('#h5-columns-add').getAttribute('aria-label'), 'Add column');
      assert.equal(await page.locator('.h5-column-head [data-action="close"]').first().getAttribute('title'), 'Close column');
      // No tab strip: each column has one header, drawn by the top page at the column's top, right above its iframe.
      const fit = await page.evaluate(() => {
        const strip = document.getElementById('h5-columns-strip');
        const column = document.querySelector('.h5-column');
        const head = column.querySelector(':scope > .h5-column-head');
        return { scroll: strip.scrollWidth, client: strip.clientWidth, left: strip.scrollLeft, width: column.getBoundingClientRect().width, bar: document.getElementById('h5-columns-bar').getBoundingClientRect().bottom, top: column.getBoundingClientRect().top, headTop: head.getBoundingClientRect().top, headBottom: head.getBoundingClientRect().bottom, headHeight: head.getBoundingClientRect().height, frame: column.querySelector('iframe').getBoundingClientRect().top, heads: document.querySelectorAll('.h5-column .h5-column-head').length, tabs: document.querySelectorAll('#h5-columns-tabs, .h5-column-tab').length, snap: getComputedStyle(strip).scrollSnapType };
      });
      assert.ok(fit.scroll > fit.client + 50, `${label}: five columns do not fit: the strip scrolls (${JSON.stringify(fit)})`);
      assert.ok(Math.abs(fit.width - minWidth) <= 1, `${label}: each stays a quarter of the strip, ${minWidth} (${fit.width})`);
      await page.waitForFunction(() => { const strip = document.getElementById('h5-columns-strip'); return strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1; }, null, { timeout: 3000 });
      assert.ok(fit.bar <= fit.top + 0.5 && Math.abs(fit.headTop - fit.top) <= 0.5 && Math.abs(fit.headBottom - fit.frame) <= 0.5, `${label}: the header is at the column's top, right above its pane (${JSON.stringify(fit)})`);
      assert.equal(fit.heads, 5, `${label}: one header per column`);
      assert.equal(fit.tabs, 0, `${label}: no tab strip`);
      assert.equal(fit.headHeight, 38, `${label}: a 38px header with a mouse`);
      assert.equal(fit.snap, 'none', `${label}: no snapping (a small sideways scroll stays where it is)`);
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      // No focus is taken on load by the top page: it calls no focus on an iframe. (The page inside each iframe is today the normal page, which
      // focuses its terminal when it shows one; pane mode must not do that on load. Then no column is [data-focused] until it is clicked.)
      assert.equal(await page.evaluate(() => window.frameFocusCalls), 0, `${label}: the top page focuses no column`);
      // The panes load (each is the page itself; the second agent makes it a pane).
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
      assert.equal(await page.locator('#h5-columns').count(), 1);
      for (const id of ids) assert.equal(await paneFrame(page, id).locator('#h5-columns, #h5-columns-nav').count(), 0, `${label}: a pane never offers columns of its own`);
      assert.deepEqual(await openTerminalSockets(page), [], `${label}: still no terminal socket in the top page`);

      // Focus: a click into the second column focuses it (outline), then a click into the fifth (partly hidden) moves it there.
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 200 }));
      await page.waitForFunction(() => document.getElementById('h5-columns-strip').scrollLeft === 200, null, { timeout: 3000 });
      const box = async index => (await page.locator('#h5-columns iframe').nth(index).boundingBox());
      let b = await box(1);
      await page.mouse.click(b.x + b.width / 2, b.y + 120);
      await page.waitForFunction(id => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === id; }, ids[1], { timeout: 3000 });
      assert.equal(await page.locator('.h5-column[data-focused] > .h5-column-head[data-focused]').count(), 1, `${label}: the focused column's header is picked out`);
      assert.equal(await page.locator('.h5-column-outline').count(), 0, `${label}: no outline around the column any more`);
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), ids[1], `${label}: its iframe has the focus`);
      b = await box(4);
      await page.mouse.click(b.x + 60, b.y + 120); // the fifth column is partly hidden: a click on what shows of it focuses it
      await page.waitForFunction(id => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === id; }, ids[4], { timeout: 3000 });
      // and scrolls it whole into view.
      await page.waitForFunction(() => { const strip = document.getElementById('h5-columns-strip'); const box = document.querySelector('.h5-column[data-focused]').getBoundingClientRect(); return box.right <= strip.getBoundingClientRect().right + 1; }, null, { timeout: 3000 });
      assert.equal(await page.locator('.h5-column[data-focused]').count(), 1, `${label}: one focused column`);

      // Messages: a pane about itself is read; one about another column, one from the top page and one from a foreign origin are ignored.
      const nameOf = index => page.locator('.h5-column-head .h5-column-title').nth(index).textContent();
      // (A new pane has said that it shows no task yet: "Choose a task", where a pane that said nothing would be "Column N".)
      assert.match(await nameOf(0), /^(Column 1|Choose a task)$/);
      await paneFrame(page, ids[0]).evaluate(id => parent.postMessage({ type: 't-agent-pane', paneId: id, event: 'title', title: 'Fix login', session: 'Terminal 1' }, location.origin), ids[0]);
      await page.waitForFunction(() => document.querySelector('.h5-column-head .h5-column-title').textContent === 'Fix login' && document.querySelector('.h5-column-head .h5-column-session').textContent === '\u00b7 Terminal 1', null, { timeout: 3000 });
      assert.equal(await page.locator('#h5-columns iframe').first().getAttribute('title'), 'Column 1: Fix login · Terminal 1');
      await paneFrame(page, ids[0]).evaluate(id => parent.postMessage({ type: 't-agent-pane', paneId: id, event: 'title', title: 'Spoofed' }, location.origin), ids[1]);
      await page.evaluate(id => window.postMessage({ type: 't-agent-pane', paneId: id, event: 'title', title: 'From the top' }, location.origin), ids[1]);
      await paneFrame(page, ids[0]).evaluate(id => parent.postMessage({ type: 't-agent-pane', paneId: id, event: 'ready' }, location.origin), ids[0]);
      await page.waitForFunction(id => document.querySelector(`.h5-column[data-pane-id="${id}"][data-ready]`), ids[0], { timeout: 3000 });
      assert.match(await nameOf(1), /^(Column 2|Choose a task)$/, `${label}: a message about another column, or from the top page, is ignored`);
      // A pane's own 'focus' message is read. The real focus is still in the fifth column (clicked above), and the top page's own check of its active
      // element (every 300 ms) may not have seen that yet: when it does, it rightly moves the focus back to the fifth column. That check must have
      // nothing left to report, so the focus leaves the iframes first (a person using the first column would have moved it there too).
      await page.evaluate(() => document.activeElement.blur());
      await page.waitForFunction(() => document.activeElement === document.body, null, { timeout: 3000 });
      await paneFrame(page, ids[0]).evaluate(id => parent.postMessage({ type: 't-agent-pane', paneId: id, event: 'focus' }, location.origin), ids[0]);
      await page.waitForFunction(id => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === id; }, ids[0], { timeout: 3000 });
      // The third column is sent to another origin (its window stays the iframe's), and posts from there.
      // Column 3's own pane has already said 'ready' (pane mode): forget it, so what follows shows whether the foreign page can set it.
      await page.evaluate(id => { const columns = window.H5UI.get().columns; window.H5UI.set({ columns: { ...columns, ready: { ...columns.ready, [id]: false } } }); }, ids[2]);
      await page.evaluate(([id, url]) => { document.querySelector(`#h5-columns iframe[data-pane-id="${id}"]`).src = url; }, [ids[2], `${FOREIGN}/page`]);
      await page.waitForFunction(() => true);
      let foreign = null;
      for (let i = 0; i < 50 && !foreign; i += 1) { foreign = page.frames().find(frame => frame.url().startsWith(FOREIGN)); if (!foreign) await page.waitForTimeout(100); }
      assert.ok(foreign, 'the foreign page loaded in the third column');
      await foreign.waitForLoadState();
      for (const event of ['title', 'focus', 'ready']) await foreign.evaluate(([id, kind]) => parent.postMessage({ type: 't-agent-pane', paneId: id, event: kind, title: 'Evil' }, '*'), [ids[2], event]);
      await paneFrame(page, ids[1]).evaluate(id => parent.postMessage({ type: 't-agent-pane', paneId: id, event: 'title', title: 'Write docs' }, location.origin), ids[1]);
      await page.waitForFunction(() => document.querySelectorAll('.h5-column-head .h5-column-title')[1].textContent === 'Write docs', null, { timeout: 3000 });
      assert.match(await nameOf(2), /^(Column 3|Choose a task)$/, `${label}: a foreign origin's title is ignored`);
      assert.equal(await page.locator(`.h5-column[data-pane-id="${ids[2]}"][data-ready]`).count(), 0, `${label}: and its ready`);
      assert.equal(await page.evaluate(() => document.querySelector('.h5-column[data-focused]').dataset.paneId), ids[0], `${label}: and its focus`);

      // Reload: the strip comes back with the same ids in the same order, and the top page opens no terminal socket at all (not even the early one).
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.reload();
      await waitFrames(page, 5);
      assert.deepEqual(await frameIds(page), ids, `${label}: a reload keeps mode, order and ids`);
      await page.waitForTimeout(1200);
      assert.equal(await terminalSocketCount(page), 0, `${label}: after the reload the top page never opened a terminal socket`);
      assert.equal(await page.evaluate(() => window.frameFocusCalls), 0, `${label}: no focus taken by the top page after the reload`);

      // Add: a new id at the end, scrolled into view.
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.locator('#h5-columns-add').click();
      await waitFrames(page, 6);
      const six = await frameIds(page);
      assert.deepEqual(six.slice(0, 5), ids);
      assert.equal(ids.includes(six[5]), false, `${label}: a new column gets a new id`);
      assert.deepEqual((await stored(page)).ids, six);
      const scroll = await page.evaluate(() => { const strip = document.getElementById('h5-columns-strip'); return { scroll: strip.scrollWidth, client: strip.clientWidth, left: strip.scrollLeft, width: document.querySelector('.h5-column').getBoundingClientRect().width }; });
      assert.ok(scroll.scroll >= 6 * minWidth - 2 && scroll.scroll > scroll.client + 50, `${label}: six columns do not fit: the strip scrolls sideways (${JSON.stringify(scroll)})`);
      assert.ok(Math.abs(scroll.width - minWidth) <= 1, `${label}: each a quarter of the strip (${scroll.width})`);
      await page.waitForFunction(() => { const strip = document.getElementById('h5-columns-strip'); return strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1; }, null, { timeout: 3000 }); // the new one's smooth scroll ended
      // A sideways wheel over the top bar moves the strip and it stays where it was moved (no snapping back).
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.waitForTimeout(300);
      const bar = await page.locator('#h5-columns-bar').boundingBox();
      await page.mouse.move(bar.x + bar.width - 20, bar.y + bar.height / 2);
      await page.mouse.wheel(300, 0);
      await page.waitForTimeout(900);
      const moved = await page.evaluate(() => document.getElementById('h5-columns-strip').scrollLeft);
      assert.ok(Math.abs(moved - 300) <= 2, `${label}: a sideways wheel over a bar scrolls the strip by its amount (${moved})`);

      // Close the second column: it gets 'forget' first; the other iframes stay the same elements (not reloaded); the id is forgotten.
      await page.evaluate(() => { window.forgets = []; document.querySelectorAll('#h5-columns iframe').forEach(el => { el.marker = el.dataset.paneId; }); });
      for (const id of six) {
        const frame = paneFrame(page, id);
        await frame.evaluate(own => window.addEventListener('message', event => { if (event.data && event.data.type === 't-agent-pane') parent.forgets.push([own, event.data.event, event.origin]); }), id);
      }
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await closeFromHeader(page, six[1]);
      await waitFrames(page, 5);
      assert.deepEqual(await frameIds(page), six.filter(id => id !== six[1]));
      // (the press on its header made it the focused column first: `focused` messages are not counted here)
      assert.deepEqual(await page.evaluate(() => window.forgets.filter(([, event]) => event !== 'focused')), [[six[1], 'forget', ORIGIN]], `${label}: the closed pane got 'forget' from this origin`);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.marker === el.dataset.paneId)), true, `${label}: the other columns were not reloaded`);
      assert.deepEqual((await stored(page)).ids, six.filter(id => id !== six[1]), `${label}: the closed id is forgotten`);
      // Closing can be undone: "Column closed" with Undo. The layout is written without the column at once; the pane is told to forget only when the notice is over.
      {
        const before = await frameIds(page);
        const target = before[2];
        await page.evaluate(() => { window.forgets = []; });
        await closeFromHeader(page, target, { finish: false });
        assert.equal(await page.locator('.h5-notice', { hasText: 'Column closed' }).count(), 1, `${label}: the notice says the column is closed`);
        assert.deepEqual((await stored(page)).ids, before.filter(id => id !== target), `${label}: the layout is written without the column at once`);
        assert.equal(await page.evaluate(() => window.forgets.filter(([, event]) => event === 'forget').length), 0, `${label}: the pane is not told to forget yet`);
        assert.equal(await page.locator(`#h5-columns .h5-column[data-pane-id="${target}"]`).evaluate(el => getComputedStyle(el).display), 'none');
        await page.locator('.h5-notice [data-action="Undo"]').click();
        await waitFrames(page, before.length);
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.style.order - b.style.order).map(el => el.dataset.paneId)), before, `${label}: Undo puts the column back at its place`);
        assert.deepEqual((await stored(page)).ids, before, `${label}: and in the layout`);
        await page.evaluate(() => window.H5UI.actions.finishColumnCloses());
        assert.equal(await page.evaluate(() => window.forgets.filter(([, event]) => event === 'forget').length), 0, `${label}: an undone close forgets nothing`);
        // Without Undo the column is gone once the notice is over, and the pane forgets.
        await closeFromHeader(page, target, { finish: false });
        await page.evaluate(() => window.H5UI.actions.finishColumnCloses());
        await waitFrames(page, before.length - 1);
        assert.deepEqual(await page.evaluate(() => window.forgets.filter(([, event]) => event === 'forget').map(([id]) => id)), [target], `${label}: the pane forgets when the notice is over`);
        // A reload within the notice time ends with the column closed: no ghost column.
        const again = await frameIds(page);
        const last = again.at(-1);
        await closeFromHeader(page, last, { finish: false });
        await page.reload();
        await waitFrames(page, again.length - 1);
        assert.deepEqual(await frameIds(page), again.filter(id => id !== last), `${label}: a reload within the notice leaves the column closed`);
      }
      // Close down to one: the last one cannot be closed.
      while ((await frameIds(page)).length > 1) {
        const left = await frameIds(page);
        await closeFromHeader(page, left.at(-1));
        await waitFrames(page, left.length - 1);
      }
      await page.locator('.h5-column-head .h5-column-dot').hover();
      assert.equal(await page.locator('.h5-column-head [data-action="close"]').isDisabled(), true, `${label}: the last column cannot be closed (its header's close button is disabled)`);
      await page.locator('.h5-column-head [data-action="close"]').click({ force: true });
      await page.waitForTimeout(400);
      assert.deepEqual(await frameIds(page), [six[0]]);
      const one = await frameIds(page);
      const width = await page.evaluate(() => document.querySelector('.h5-column').getBoundingClientRect().width);
      assert.equal(Math.round(width), 1440 - 72, `${label}: one column takes the whole width right of the navigation rail (${width})`);

      // Off: the normal view again, showing the same terminal, connected again; the ids stay for the next time.
      await page.locator('#h5-nav-sessions').click();
      await page.locator('#h5-columns').waitFor({ state: 'detached' });
      await page.locator('#h5-app').waitFor({ state: 'visible' });
      await shownTerminal(page, 'Terminal 1');
      assert.equal(await page.locator('.h5-xterm:not([hidden])').count(), 1, `${label}: the terminal is shown again`);
      assert.equal((await openTerminalSockets(page)).length, 1, `${label}: one terminal socket again`);
      assert.deepEqual(await stored(page), { on: false, ids: one, tab: 'columns' });
      await page.locator('#h5-nav-columns').click();
      await waitFrames(page, 1);
      assert.deepEqual(await frameIds(page), one, `${label}: on again, the same columns`);
      await page.waitForTimeout(100);
      assert.deepEqual(await openTerminalSockets(page), []);

      // Below the wide breakpoint the strip and the switch go away and the normal page connects again; back above it the strip returns.
      await page.setViewportSize({ width: 800, height: 900 });
      await page.locator('#h5-columns').waitFor({ state: 'detached' });
      await shownTerminal(page, 'Terminal 1');
      assert.equal(await page.locator('#h5-columns-nav').isVisible(), false, `${label}: no navigation rail below the wide breakpoint`);
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitFrames(page, 1);
      assert.deepEqual(await frameIds(page), one);
      await page.waitForTimeout(100);
      assert.deepEqual(await openTerminalSockets(page), [], `${label}: wide again: the socket is closed again`);
      await context.close();
    }

    // ── 1440x900, five columns: minimum width, scrollbar, edge shadows, sideways scrolling from inside a pane, keys, 12 at most ──
    {
      const label = 'scroll 1440x900';
      const ids5 = ['s1', 's2', 's3', 's4', 's5'];
      const storage = { ...REMEMBERED, 'h5-columns': JSON.stringify({ on: true, ids: ids5 }) };
      for (const id of ids5) { storage[`pane:${id}:h5-task:local`] = '1'; storage[`pane:${id}:h5-terminal:local:1`] = 'default'; }
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, storage, scale: SHOTS ? 2 : 1 });
      await waitFrames(page, 5);
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
      const minWidth = await expectedMinWidth(page);
      assert.equal(minWidth, 342, `${label}: a quarter of the strip`);
      await widthsBecome(page, minWidth);
      let st = await stripState(page);
      assert.ok(st.widths.every(w => Math.abs(w - minWidth) <= 1), `${label}: each column is a quarter of the strip, ${minWidth} (${st.widths})`);
      assert.ok(st.scroll > st.client && st.scroll >= 5 * minWidth - 2, `${label}: the strip overflows (${JSON.stringify(st)})`);
      assert.equal(st.overflow, true, `${label}: data-overflow`);
      assert.equal(st.scrollClass, true, `${label}: the strip has its scrollbar class`);
      const bar = await page.evaluate(() => { const strip = document.getElementById('h5-columns-strip'); return strip.offsetHeight - strip.clientHeight; });
      assert.equal(bar, 10, `${label}: the strip draws its own 10px scrollbar, not an overlay one (${bar})`);
      assert.deepEqual(await edgesShown(page, ['right']), ['right'], `${label}: at the start only the right edge shadow`);
      // The pane's terminal is sized to its column (its resize message).
      const paneCols = await page.waitForFunction(() => {
        const win = document.querySelector('#h5-columns iframe[data-pane-id="s1"]').contentWindow;
        const sizes = (win.sockets || []).flatMap(s => s.sent).map(text => { try { return JSON.parse(text); } catch { return null; } }).filter(m => m && m.type === 'resize');
        return sizes.length ? sizes[sizes.length - 1].cols : 0;
      }, null, { timeout: 10000 });
      console.log(`${label}: the first pane's terminal has ${await paneCols.jsonValue()} columns`);
      assert.ok(await paneCols.jsonValue() >= 30, `${label}: the pane's terminal fills its column (${await paneCols.jsonValue()})`);

      // A sideways wheel inside the first pane (over its terminal) scrolls the strip; xterm does not see it.
      const frame1 = await page.locator('#h5-columns iframe[data-pane-id="s1"]').boundingBox();
      await page.mouse.move(frame1.x + frame1.width / 2, frame1.y + frame1.height / 2);
      // (At a device scale of 2 the browser reports half of Playwright's delta: the pane forwards what it got.)
      await paneFrame(page, 's1').evaluate(() => { window.wheels = []; window.addEventListener('wheel', event => window.wheels.push([event.deltaX, event.defaultPrevented]), true); }); // after the pane's own listener, same node and phase
      await page.mouse.wheel(250, 0);
      await page.waitForFunction(() => document.getElementById('h5-columns-strip').scrollLeft >= 100, null, { timeout: 3000 });
      st = await stripState(page);
      const seen = await paneFrame(page, 's1').evaluate(() => window.wheels);
      assert.equal(seen.length, 1, `${label}: one wheel event in the pane`);
      assert.ok(Math.abs(st.left - seen[0][0]) <= 2, `${label}: the strip moved by the wheel's amount (${st.left}, ${JSON.stringify(seen)})`);
      assert.equal(seen[0][1], true, `${label}: and the pane cancelled it (xterm and the browser do not act on it)`);
      assert.deepEqual(await edgesShown(page, ['left', 'right']), ['left', 'right'], `${label}: in the middle both edge shadows`);
      // A vertical wheel there does not move the strip.
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.waitForTimeout(100);
      await page.mouse.move(frame1.x + frame1.width / 2, frame1.y + frame1.height / 2);
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(500);
      assert.equal((await stripState(page)).left, 0, `${label}: a vertical wheel inside a pane leaves the strip alone`);
      // Shift+wheel over the top bar scrolls the strip.
      const bar1 = await page.locator('#h5-columns-bar').boundingBox();
      await page.mouse.move(bar1.x + bar1.width - 20, bar1.y + bar1.height / 2);
      await page.keyboard.down('Shift');
      await page.mouse.wheel(0, 200);
      await page.keyboard.up('Shift');
      await page.waitForFunction(() => document.getElementById('h5-columns-strip').scrollLeft >= 50, null, { timeout: 3000 });
      // At the end: only the left shadow.
      await page.evaluate(() => { const strip = document.getElementById('h5-columns-strip'); strip.scrollTo({ left: strip.scrollWidth }); });
      assert.deepEqual(await edgesShown(page, ['left']), ['left'], `${label}: at the end only the left edge shadow`);

      // Ctrl+Alt+Right inside a pane: the focus moves to the next column, into its frame, and it is scrolled whole into view; the key never
      // reaches the first pane's terminal.
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.waitForTimeout(200);
      await page.mouse.click(frame1.x + frame1.width / 2, frame1.y + frame1.height / 2);
      await page.waitForFunction(() => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === 's1'; }, null, { timeout: 3000 });
      const pane1 = paneFrame(page, 's1');
      const sentBefore = await pane1.evaluate(() => window.sockets.flatMap(s => s.sent).filter(text => !text.startsWith('{')).length);
      const focusOn = id => page.waitForFunction(want => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === want; }, id, { timeout: 3000 });
      for (const id of ['s2', 's3', 's4', 's5']) { await page.keyboard.press('Control+Alt+ArrowRight'); await focusOn(id); }
      await page.waitForFunction(() => { const strip = document.getElementById('h5-columns-strip'); const r = document.querySelector('.h5-column[data-focused]').getBoundingClientRect(); return r.right <= strip.getBoundingClientRect().right + 1; }, null, { timeout: 3000 });
      st = await stripState(page);
      assert.equal(st.focusWhole, true, `${label}: the focused fifth column is whole in view (${JSON.stringify(st)})`);
      assert.ok(st.left > 0, `${label}: the strip scrolled to it`);
      assert.equal(st.active, 's5', `${label}: its frame has the focus`);
      assert.equal(await pane1.evaluate(() => window.sockets.flatMap(s => s.sent).filter(text => !text.startsWith('{')).length), sentBefore, `${label}: the key never reached the first pane's terminal`);
      // From inside the fifth pane (the focus is in its frame now) and from the top page: back to the first.
      await page.keyboard.press('Control+Alt+ArrowLeft');
      await focusOn('s4');
      await page.locator('#h5-columns-add').focus();
      for (const id of ['s3', 's2', 's1']) { await page.keyboard.press('Control+Alt+ArrowLeft'); await focusOn(id); }
      await page.waitForFunction(() => document.getElementById('h5-columns-strip').scrollLeft <= 1, null, { timeout: 3000 });

      if (SHOTS) {
        await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 180 }));
        await page.waitForTimeout(800);
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, 'columns-scroll-1440x900.png') });
        await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(SHOTS, 'columns-scroll-start-1440x900.png') });
      }

      // Adding a column scrolls it whole into view, smoothly (not in the same frame).
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.waitForTimeout(200);
      await page.locator('#h5-columns-add').click();
      await waitFrames(page, 6);
      await page.waitForFunction(() => { const strip = document.getElementById('h5-columns-strip'); const last = [...strip.querySelectorAll('.h5-column')].at(-1).getBoundingClientRect(); const box = strip.getBoundingClientRect(); return last.left >= box.left - 1 && last.right <= box.right + 1; }, null, { timeout: 3000 });
      const smooth = await page.evaluate(() => { const before = document.getElementById('h5-columns-strip').scrollLeft; window.H5UI.actions.stepColumn(-1); return [before, document.getElementById('h5-columns-strip').scrollLeft]; });
      assert.ok(smooth[0] > 0, `${label}: the new column was scrolled into view (${smooth})`);
      // 12 columns at most.
      while (!(await page.locator('#h5-columns-add').isDisabled())) await page.locator('#h5-columns-add').click();
      await waitFrames(page, 12);
      await page.locator('#h5-columns-add').click({ force: true });
      await page.waitForTimeout(200);
      assert.equal((await frameIds(page)).length, 12, `${label}: twelve columns, not thirteen`);
      assert.equal((await stored(page)).ids.length, 12);
      st = await stripState(page);
      assert.ok(st.widths.every(w => Math.abs(w - minWidth) <= 1), `${label}: twelve columns are each a quarter of the strip`);
      await context.close();
    }

    // ── 1440x900: one header per column (device tag and names from the panes), the actions and their visibility, the "⋯" menu, the column list and
    // "needs you", hold-drag of a header to reorder with the mouse, keys, reload, twelve columns ──
    {
      const label = 'headers 1440x900';
      const ids4 = ['c1', 'c2', 'c3', 'c4'];
      const storage = { ...REMEMBERED, 'h5-columns': JSON.stringify({ on: true, ids: ids4 }) };
      for (const id of ids4) { storage[`pane:${id}:h5-task:local`] = id === 'c2' ? '2' : '1'; storage[`pane:${id}:h5-terminal:local:${id === 'c2' ? 2 : 1}`] = id === 'c2' ? 'd1' : 'default'; }
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, storage, tags: true, scale: SHOTS ? 2 : 1 });
      await waitFrames(page, 4);
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
      assert.deepEqual(await headIds(page), ids4, `${label}: one header per column, in column order`);
      assert.equal(await page.locator('#h5-columns-tabs, .h5-column-tab').count(), 0, `${label}: no tab strip`);
      const bar = await page.evaluate(() => [...document.getElementById('h5-columns-bar').querySelectorAll('[id]')].map(el => el.id).filter(id => id.startsWith('h5-columns-')));
      assert.deepEqual(bar.filter(id => !id.endsWith('-dot')), ['h5-columns-list', 'h5-columns-add'], `${label}: the column list, then + Column (Update and the switch are in the navigation rail; no map column button) (${bar})`);
      assert.equal(await page.locator('#h5-columns-list').textContent(), '4 columns');
      // The pane hides its own page header: the column's header is the only one.
      for (const id of ids4) assert.equal(await paneFrame(page, id).locator('.h5-header, #h5-open-tasks, #h5-refresh').count(), 0, `${label}: the pane ${id} draws no header of its own`);
      // The device tag (the pane's own title message, from its tagged task row) and "task · session".
      await panesNamed(page, ids4);
      assert.equal(await page.locator(`${headOf('c1')} .h5-device-tag`).textContent(), 'MacBook', `${label}: the header has the device tag of the pane's task`);
      assert.equal(await headName(page, 'c1'), 'Fix login · Terminal 1');
      assert.equal(await headName(page, 'c2'), 'Write docs · Docs shell');
      assert.equal(await page.locator(headOf('c1')).getAttribute('aria-label'), 'Fix login, Terminal 1, idle', `${label}: the header is labelled with the column's task, session and state`);
      // A remote device as a pane would say it (another engine name, its own colour); a long name is cut with an ellipsis.
      await paneFrame(page, 'c4').evaluate(() => parent.postMessage({ type: 't-agent-pane', paneId: 'c4', event: 'title', title: 'Deploy the very long named service to production', session: 'Release shell', device: { name: 'K01', instanceId: 'k01-instance', local: false } }, location.origin));
      await page.waitForFunction(sel => { const tag = document.querySelector(`${sel} .h5-device-tag`); return tag && tag.textContent === 'K01'; }, headOf('c4'), { timeout: 3000 });
      assert.equal(await page.locator(`${headOf('c4')} .h5-column-title`).evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), true, `${label}: a long name is cut with an ellipsis`);
      assert.equal(await page.locator('.h5-column-head[data-focused]').count(), 0, `${label}: no header picked out before a column is focused`);

      // Visibility with a mouse: an unfocused header shows no action until hovered; the focused one always shows "⋯" and close; keyboard focus
      // inside a header shows them all.
      await page.mouse.move(700, 600);
      assert.deepEqual(await shownActs(page, 'c3'), [], `${label}: an unfocused header without hover shows no action`);
      await page.locator(`${headOf('c3')} .h5-column-dot`).hover();
      assert.deepEqual(await shownActs(page, 'c3'), ['width', 'maximize', 'more', 'close'], `${label}: hover shows fit, maximize, "⋯" and close`);
      for (const action of ['width', 'maximize', 'more', 'close']) {
        const button = page.locator(actOf('c3', action));
        assert.equal(await button.getAttribute('aria-label'), await button.getAttribute('title'), `${label}: ${action} has aria-label = title`);
      }
      assert.equal(await page.locator(actOf('c3', 'maximize')).getAttribute('title'), 'Maximize');
      await page.locator(`${headOf('c3')} .h5-column-dot`).click(); // a click on the header focuses its column and moves the keyboard into it
      await page.waitForFunction(() => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === 'c3'; }, null, { timeout: 3000 });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), 'c3', `${label}: a click on a header moves the keyboard into its column`);
      await page.mouse.move(700, 600);
      assert.deepEqual(await shownActs(page, 'c3'), ['more', 'close'], `${label}: the focused column always shows "⋯" and close`);
      const look = await page.evaluate(sel => ({ line: getComputedStyle(document.querySelector(sel), '::before').backgroundColor, other: getComputedStyle(document.querySelector('.h5-column-head[data-pane-id="c1"]'), '::before').backgroundColor }), headOf('c3'));
      assert.notEqual(look.line, look.other, `${label}: the focused header has its primary top line (${JSON.stringify(look)})`);
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.h5-column[data-pane-id="c1"] iframe')).filter === 'brightness(0.9)', null, { timeout: 3000 }).catch(() => {});
      assert.equal(await page.locator('.h5-column[data-pane-id="c1"] iframe').evaluate(el => getComputedStyle(el).filter), 'brightness(0.9)', `${label}: an unfocused column is dimmed`);
      assert.equal(await page.locator('.h5-column[data-pane-id="c3"] iframe').evaluate(el => getComputedStyle(el).filter), 'none', `${label}: the focused one is not`);
      await page.locator(`${headOf('c1')} .h5-column-switch`).focus();
      assert.deepEqual(await shownActs(page, 'c1'), ['width', 'maximize', 'more', 'close'], `${label}: keyboard focus inside a header shows its actions`);

      // "Project · session ▾" opens that column's task sheet: the message reaches its pane, whose sheet opens with the keyboard in it.
      await page.locator(`${headOf('c2')} .h5-column-switch`).click();
      await paneFrame(page, 'c2').waitForFunction(() => window.H5UI.get().tasksOpen === true, null, { timeout: 3000 });
      assert.deepEqual(await inbox(page, 'c2', 'tasks'), [{ type: 't-agent-pane', event: 'tasks', toggle: true }], `${label}: the pane got the tasks message`);
      await page.waitForFunction(sel => document.querySelector(sel).getAttribute('aria-expanded') === 'true', `${headOf('c2')} .h5-column-switch`, { timeout: 3000 });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), 'c2', `${label}: the keyboard is in that column`);
      assert.equal(await page.evaluate(() => document.querySelector('.h5-column[data-focused]').dataset.paneId), 'c2');
      await page.locator(`${headOf('c2')} .h5-column-switch`).click(); // a second press hides it again
      await paneFrame(page, 'c2').waitForFunction(() => window.H5UI.get().tasksOpen === false, null, { timeout: 3000 });

      // The "⋯" menu: every item, and what each does.
      const openMenu = async id => {
        await page.locator(`${headOf(id)} .h5-column-dot`).hover();
        await page.locator(actOf(id, 'more')).click();
        await page.locator('#h5-column-menu [role="menu"]').waitFor();
      };
      const pickItem = async action => { await page.locator(`#h5-column-menu [data-action="${action}"]`).click(); await page.locator('#h5-column-menu').waitFor({ state: 'hidden' }); };
      await openMenu('c1');
      const items = await page.evaluate(() => [...document.querySelectorAll('#h5-column-menu [role="menuitem"], #h5-column-menu hr')].map(el => (el.tagName === 'HR' ? '-' : el.textContent)));
      assert.deepEqual(items, ['Switch task or session…', 'Wide terminal', `Maximize${process.platform === 'darwin' ? '⌘⇧↩' : 'Ctrl+Shift+Enter'}`, '-', 'Rename session', 'Restart session', 'Reload column', '-', 'Close column'], `${label}: the menu items (${items})`);
      if (SHOTS) await page.waitForTimeout(500); // (the menu grows in)
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'columns-menu-1440x900.png'), clip: { x: 0, y: 0, width: 720, height: 420 } });
      await pickItem('width');
      await paneFrame(page, 'c1').waitForFunction(() => window.H5UI.get().terminalWidth.mode === 'wide', null, { timeout: 3000 });
      await page.waitForFunction(sel => document.querySelector(sel).getAttribute('aria-pressed') === 'true', actOf('c1', 'width'), { timeout: 3000 });
      await openMenu('c1');
      assert.equal(await page.locator('#h5-column-menu [data-action="width"]').textContent(), 'Fit the terminal width', `${label}: a wide terminal offers Fit`);
      await pickItem('width');
      await paneFrame(page, 'c1').waitForFunction(() => window.H5UI.get().terminalWidth.mode === 'fit', null, { timeout: 3000 });
      // The header's width button switches it too, and a right click on it gives the choices of the normal header.
      await page.locator(`${headOf('c1')} .h5-column-dot`).hover();
      await page.locator(actOf('c1', 'width')).click();
      await paneFrame(page, 'c1').waitForFunction(() => window.H5UI.get().terminalWidth.mode === 'wide', null, { timeout: 3000 });
      await page.locator(actOf('c1', 'width')).click({ button: 'right' });
      await page.locator('#h5-column-width-menu [role="menuitemradio"]').first().waitFor();
      await page.locator('#h5-column-width-menu [data-cols="500"]').click();
      await paneFrame(page, 'c1').waitForFunction(() => window.H5UI.get().terminalWidth.mode === 'wide' && window.H5UI.get().terminalWidth.cols === 500, null, { timeout: 3000 });
      await page.evaluate(() => document.querySelector('#h5-columns iframe[data-pane-id="c1"]').contentWindow.H5UI.actions.setTerminalWidth({ mode: 'fit', cols: 160 }));
      // Maximize (and Restore) from the menu: the single entry point of the columns.
      await openMenu('c1');
      await pickItem('maximize');
      await page.waitForFunction(() => window.H5UI.get().columns.maximized === 'c1', null, { timeout: 3000 });
      await openMenu('c1');
      assert.match(await page.locator('#h5-column-menu [data-action="maximize"]').textContent(), /^Restore columns/);
      await pickItem('maximize');
      await page.waitForFunction(() => window.H5UI.get().columns.maximized === null, null, { timeout: 3000 });
      // The header's maximize button.
      await page.locator(`${headOf('c4')} .h5-column-dot`).hover();
      await page.locator(actOf('c4', 'maximize')).click();
      await page.waitForFunction(() => window.H5UI.get().columns.maximized === 'c4', null, { timeout: 3000 });
      await page.locator('#h5-columns-restore').click();
      await page.waitForFunction(() => window.H5UI.get().columns.maximized === null, null, { timeout: 3000 });
      // Rename: the pane's task sheet opens with the name field of its session, holding the keyboard; Escape cancels.
      await openMenu('c1');
      await pickItem('rename');
      const pane1 = paneFrame(page, 'c1');
      await pane1.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-term-rename-input' && document.activeElement.value === 'Terminal 1', null, { timeout: 3000 });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), 'c1', `${label}: rename moves the keyboard into the column`);
      await page.keyboard.press('Escape');
      await pane1.waitForFunction(() => !document.getElementById('h5-term-rename-input'), null, { timeout: 3000 });
      // Restart: the pane asks first, as the row's menu does; answered with Cancel, nothing is restarted.
      // The question is the one confirm dialog of the column's own page, answered here with Cancel.
      await autoConfirm(pane1);
      await confirmNext(pane1, false);
      await openMenu('c1');
      await pickItem('restart');
      let asked = [];
      for (let i = 0; i < 40 && !asked.length; i += 1) { await page.waitForTimeout(50); asked = await confirmTexts(pane1); }
      assert.equal(asked.length, 1, `${label}: restart asks first`);
      assert.match(asked[0], /This ends the terminal/);
      // Reload column: only that pane's page loads again.
      await markPanes(page);
      await openMenu('c4');
      await pickItem('reload');
      await page.waitForFunction(() => window.paneLoads === 1, null, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.querySelector('#h5-columns iframe[data-pane-id="c4"]').contentWindow.paneMark), undefined, `${label}: the column's page was loaded again`);
      assert.equal(await page.evaluate(() => document.querySelector('#h5-columns iframe[data-pane-id="c1"]').contentWindow.paneMark), 'mark-c1', `${label}: the others were not`);
      await page.waitForFunction(() => document.querySelector('#h5-columns iframe[data-pane-id="c4"]').contentWindow.H5Pane, null, { timeout: 10000 });

      // States: running and needs you from the top page's terminal activity; the bar sums them up and "1 needs you" goes to that column.
      await page.evaluate(() => window.H5UI.actions.focusColumn('c1'));
      await page.evaluate(() => window.H5UI.set({ terminalActivity: { local: { 1: { default: 'running' }, 2: { d1: 'done' } } } }));
      await page.waitForFunction(() => document.querySelector('.h5-column-head[data-pane-id="c2"]').dataset.state === 'waiting', null, { timeout: 3000 });
      assert.equal(await page.locator('#h5-columns-summary').textContent(), '3 running', `${label}: the bar counts the running columns`);
      assert.equal(await page.locator('#h5-columns-needs').textContent(), '1 needs you');
      assert.equal(await page.locator(headOf('c2')).getAttribute('aria-label'), 'Write docs, Docs shell, needs you');
      assert.equal(await page.locator(`${headOf('c2')} .h5-column-needs`).textContent(), 'Needs you', `${label}: the header says it`);
      const tint = await page.evaluate(sel => getComputedStyle(document.querySelector(sel), '::before').backgroundColor, headOf('c2'));
      assert.equal(tint, 'rgb(255, 167, 38)', `${label}: and has an orange top line (${tint})`);
      if (SHOTS) { await page.mouse.move(700, 600); await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, 'columns-needs-you-1440x900.png'), clip: { x: 0, y: 0, width: 1440, height: 160 } }); }
      await page.locator('#h5-columns-needs').click();
      await page.waitForFunction(() => document.querySelector('.h5-column[data-focused]').dataset.paneId === 'c2', null, { timeout: 3000 });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), 'c2', `${label}: "1 needs you" focuses that column`);
      // The column list: every column with its state word; choosing one focuses it.
      await page.locator('#h5-columns-list').click();
      await page.locator('#h5-columns-list-menu [role="menu"]').waitFor();
      const listed = await page.evaluate(() => [...document.querySelectorAll('#h5-columns-list-menu .h5-columns-list-item')].map(el => [el.dataset.paneId, el.querySelector('.h5-columns-list-state').textContent]));
      assert.deepEqual(listed, [['c1', 'running'], ['c2', 'focused'], ['c3', 'running'], ['c4', 'running']], `${label}: the column list (${JSON.stringify(listed)})`);
      if (SHOTS) await page.waitForTimeout(500); // (the menu grows in)
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'columns-list-1440x900.png'), clip: { x: 0, y: 0, width: 720, height: 320 } });
      await page.locator('#h5-columns-list-menu .h5-columns-list-item[data-pane-id="c3"]').click();
      await page.waitForFunction(() => document.querySelector('.h5-column[data-focused]').dataset.paneId === 'c3' && document.activeElement && document.activeElement.dataset.paneId === 'c3', null, { timeout: 3000 });
      await page.evaluate(() => window.H5UI.set({ terminalActivity: {} }));
      await page.locator('#h5-columns-list-menu').waitFor({ state: 'detached' }); // (its closing menu still covers the page for a moment)
      if (SHOTS) { await page.mouse.move(700, 600); await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, 'columns-headers-1440x900.png'), clip: { x: 0, y: 0, width: 1440, height: 160 } }); }

      // Hold-drag of a header with the mouse (a move of more than 4px picks it up): c1 to the place of c3.
      await markPanes(page);
      await watchMoves(page);
      const focusCalls = await page.evaluate(() => window.frameFocusCalls);
      let mid = null;
      await mouseDrag(page, 'c1', (await columnCenter(page, 'c3')) + 10, {
        midway: async () => {
          await page.waitForTimeout(250);
          mid = await page.evaluate(() => {
            const line = document.querySelector('#h5-columns-strip > .h5-column-drop-line');
            const c3 = document.querySelector('.h5-column[data-pane-id="c3"]');
            return {
              float: Boolean(document.querySelector('#h5-columns .h5-column-head-float .h5-column-head-float-lifted')),
              slot: [...document.querySelectorAll('.h5-column[data-drag-slot]')].map(el => el.dataset.paneId),
              line: Boolean(line && !line.hidden) && Math.abs(new DOMMatrix(getComputedStyle(line).transform).m41 + 1.5 - (c3.offsetLeft + c3.offsetWidth)) <= 2,
              frames: getComputedStyle(document.querySelector('#h5-columns iframe')).pointerEvents,
              moved: [...document.querySelectorAll('#h5-columns .h5-column')].filter(el => el.style.transform).length,
            };
          });
          if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'columns-drag-1440x900.png'), clip: { x: 0, y: 0, width: 1440, height: 300 } });
        },
      });
      assert.deepEqual(mid, { float: true, slot: ['c1'], line: true, frames: 'none', moved: 0 }, `${label}: mid-drag: a lifted copy of the header, the dimmed place, the line where it lands, no pointer to the panes, no column moved yet (${JSON.stringify(mid)})`);
      const after1 = ['c2', 'c3', 'c1', 'c4'];
      await page.waitForFunction(want => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === want, after1.join(), { timeout: 3000 });
      await settled(page);
      assert.deepEqual(await headIds(page), after1, `${label}: the drop reorders the headers`);
      assert.deepEqual(await placeIds(page), after1, `${label}: and the columns`);
      assert.deepEqual(await frameIds(page), after1);
      assert.deepEqual((await stored(page)).ids, after1, `${label}: the new order is stored`);
      assert.deepEqual(await domIds(page), ids4, `${label}: the columns' elements were not moved in the DOM (only their CSS order)`);
      assert.deepEqual(await movedColumns(page), ['c1', 'c2', 'c3'], `${label}: the columns that changed place slid there (FLIP)`);
      assert.equal(await panesKept(page), true, `${label}: no pane was reloaded (each window and its mark survived)`);
      assert.equal(await page.evaluate(() => window.frameFocusCalls), focusCalls, `${label}: the click after the drag was swallowed`);
      assert.equal(await page.evaluate(() => document.querySelector('.h5-column[data-focused]').dataset.paneId), 'c1', `${label}: the moved column has the focus`);
      assert.match(await said(page), /^Column moved to position 3 of 4$/);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#h5-columns iframe')).pointerEvents), 'auto', `${label}: the panes take the pointer again`);
      // Border: the first column shown has no left border, the others a plain divider.
      const borders = await page.evaluate(order => order.map(id => { const style = getComputedStyle(document.querySelector(`.h5-column[data-pane-id="${id}"]`)); return [style.borderLeftWidth, style.borderLeftColor]; }), after1);
      assert.deepEqual(borders.map(([width]) => width), ['0px', '1px', '1px', '1px']);
      assert.equal(borders[1][1], 'rgba(255, 255, 255, 0.12)', `${label}: the divider is the theme's divider colour (${borders[1][1]})`);

      // A mouse held still for 400ms picks the header up too: c4 to the front.
      await watchMoves(page);
      let held = null;
      {
        const box = await page.locator(`${headOf('c4')} .h5-column-dot`).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(550);
        held = await page.evaluate(() => Boolean(document.querySelector('.h5-column-head-float')));
        const to = (await page.locator(headOf('c2')).boundingBox()).x + 10;
        for (let index = 1; index <= 14; index += 1) { await page.mouse.move(box.x + box.width / 2 + ((to - box.x - box.width / 2) * index) / 14, box.y + box.height / 2); await page.waitForTimeout(16); }
        await page.mouse.up();
      }
      assert.equal(held, true, `${label}: a mouse held still picks the header up`);
      const after2 = ['c4', 'c2', 'c3', 'c1'];
      await page.waitForFunction(want => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === want, after2.join(), { timeout: 3000 });
      await settled(page);
      assert.deepEqual(await placeIds(page), after2, `${label}: held and dragged to the front`);
      assert.deepEqual(await movedColumns(page), ['c1', 'c2', 'c3', 'c4'], `${label}: every column slid`);
      assert.equal(await panesKept(page), true, `${label}: still no pane reloaded`);
      // Ctrl+Alt+Left / Right follow the new order: from c4 (first) right is c2.
      await page.locator('#h5-columns-add').focus();
      await page.evaluate(() => window.H5UI.actions.focusColumn('c4'));
      await page.keyboard.press('Control+Alt+ArrowRight');
      await page.waitForFunction(() => document.querySelector('.h5-column[data-focused]').dataset.paneId === 'c2', null, { timeout: 3000 });

      // Escape puts a dragged column back.
      {
        const box = await page.locator(`${headOf('c2')} .h5-column-dot`).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        for (let index = 1; index <= 10; index += 1) { await page.mouse.move(box.x + box.width / 2 + 30 * index, box.y + box.height / 2); await page.waitForTimeout(16); }
        await page.keyboard.press('Escape');
        await page.mouse.up();
      }
      await settled(page);
      assert.deepEqual(await placeIds(page), after2, `${label}: Escape puts the column back`);
      assert.equal(await said(page), 'Reorder cancelled');

      // Keys: Ctrl+Alt+Shift+Right from the top page moves the focused column (c2) one place right; the keyboard stays where it was.
      await page.evaluate(() => window.H5UI.actions.focusColumn('c2'));
      await page.locator('#h5-columns-add').focus();
      await watchMoves(page);
      await page.keyboard.press('Control+Alt+Shift+ArrowRight');
      const after3 = ['c4', 'c3', 'c2', 'c1'];
      await page.waitForFunction(want => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === want, after3.join(), { timeout: 3000 });
      await settled(page);
      assert.deepEqual(await placeIds(page), after3, `${label}: Ctrl+Alt+Shift+Right moved the focused column`);
      assert.deepEqual(await movedColumns(page), ['c2', 'c3'], `${label}: the two columns slid`);
      assert.equal(await said(page), 'Column moved to position 3 of 4', `${label}: and the move is said`);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-columns-add', `${label}: the keyboard stayed on the top page`);
      // A header button with the keyboard focus keeps it when its column moves.
      await page.locator(`${headOf('c2')} .h5-column-switch`).focus();
      await page.keyboard.press('Control+Alt+Shift+ArrowLeft');
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === 'c4,c2,c3,c1', null, { timeout: 3000 });
      await settled(page);
      assert.equal(await page.evaluate(() => document.activeElement.closest('.h5-column-head')?.dataset.paneId), 'c2', `${label}: the moved header keeps the keyboard focus`);
      // At an end it stays.
      await page.evaluate(() => window.H5UI.actions.focusColumn('c4'));
      await page.keyboard.press('Control+Alt+Shift+ArrowLeft');
      await page.waitForTimeout(100);
      assert.deepEqual(await placeIds(page), ['c4', 'c2', 'c3', 'c1'], `${label}: the first column cannot move further left`);
      assert.equal(await said(page), 'Column moved to position 1 of 4');
      // From inside a pane: its own column moves, and the key never reaches its terminal.
      const frame3 = await page.locator('#h5-columns iframe[data-pane-id="c3"]').boundingBox();
      await page.mouse.click(frame3.x + frame3.width / 2, frame3.y + frame3.height / 2);
      await page.waitForFunction(() => document.querySelector('.h5-column[data-focused]').dataset.paneId === 'c3', null, { timeout: 3000 });
      const pane3 = paneFrame(page, 'c3');
      const typed = () => pane3.evaluate(() => window.sockets.flatMap(s => s.sent).filter(text => !text.startsWith('{')).length);
      const typedBefore = await typed();
      await page.keyboard.press('Control+Alt+Shift+ArrowRight');
      const after4 = ['c4', 'c2', 'c1', 'c3'];
      await page.waitForFunction(want => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === want, after4.join(), { timeout: 3000 });
      await settled(page);
      assert.deepEqual(await placeIds(page), after4, `${label}: Ctrl+Alt+Shift+Right inside a pane moved its column`);
      assert.equal(await typed(), typedBefore, `${label}: the key never reached the pane's terminal`);
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), 'c3', `${label}: the keyboard is still in the moved pane`);
      assert.equal(await panesKept(page), true, `${label}: no pane reloaded by any of the moves`);
      assert.deepEqual(await domIds(page), ids4, `${label}: the DOM order never changed`);

      // Reload: the order comes back (headers and columns), with the same ids.
      await page.reload();
      await waitFrames(page, 4);
      assert.deepEqual(await headIds(page), after4, `${label}: after a reload the headers keep the order`);
      assert.deepEqual(await placeIds(page), after4, `${label}: and the columns`);
      assert.deepEqual(await domIds(page), after4, `${label}: (a fresh page creates them in that order)`);

      // Twelve columns: the column list names all of them, also those out of view; choosing the last scrolls it whole into view and focuses it.
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
      while (!(await page.locator('#h5-columns-add').isDisabled())) await page.locator('#h5-columns-add').click();
      await waitFrames(page, 12);
      const twelve = await placeIds(page);
      assert.equal(twelve.length, 12);
      assert.equal(await page.locator('#h5-columns-list').textContent(), '12 columns');
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.waitForTimeout(300);
      await page.locator('#h5-columns-list').click();
      await page.locator('#h5-columns-list-menu [role="menu"]').waitFor();
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-columns-list-menu .h5-columns-list-item')].map(el => el.dataset.paneId)), twelve, `${label}: the list has every column in order`);
      const last = twelve.at(-1);
      await page.locator(`#h5-columns-list-menu .h5-columns-list-item[data-pane-id="${last}"]`).click();
      await page.waitForFunction(id => { const strip = document.getElementById('h5-columns-strip'); const el = document.querySelector('.h5-column[data-focused]'); if (!el || el.dataset.paneId !== id) return false; const r = el.getBoundingClientRect(); const b = strip.getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1; }, last, { timeout: 6000 });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.paneId), last, `${label}: and moves the keyboard into it`);
      // Close from a header (a column out of view): it goes, the others stay.
      await closeFromHeader(page, twelve[0]);
      await waitFrames(page, 11);
      assert.deepEqual(await placeIds(page), twelve.slice(1));
      assert.deepEqual((await stored(page)).ids, twelve.slice(1), `${label}: closed from its header`);
      await context.close();
    }

    // ── A touch screen at a wide size (1280x800): 44px headers with "⋯" and close always shown; a tap on a header focuses; a finger held on it
    // picks it up; a moving finger does not ──
    {
      const label = 'touch 1280x800';
      const ids3 = ['p1', 'p2', 'p3'];
      const { context, page } = await openPage(browser, { viewport: { width: 1280, height: 800 }, tablet: true, storage: { ...REMEMBERED, 'h5-columns': JSON.stringify({ on: true, ids: ids3 }) }, scale: SHOTS ? 2 : 1 });
      await waitFrames(page, 3);
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'touch');
      const heads = await page.evaluate(() => [...document.querySelectorAll('.h5-column-head')].map(el => ({
        height: el.getBoundingClientRect().height, grip: Boolean(el.querySelector('.h5-column-grip')),
        acts: [...el.querySelectorAll('.h5-column-act')].filter(b => getComputedStyle(b).display !== 'none').map(b => [b.dataset.action, Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]),
      })));
      for (const head of heads) assert.deepEqual(head, { height: 44, grip: false, acts: [['more', 44, 44], ['close', 44, 44]] }, `${label}: a 44px header, "⋯" and close always shown at 44px, fit and maximize only in the menu (${JSON.stringify(head)})`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'columns-touch-1280x800.png'), clip: { x: 0, y: 0, width: 1280, height: 140 } });
      await markPanes(page);
      const cdp = await context.newCDPSession(page);
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      const centerOf = async id => { const box = await page.locator(`${headOf(id)} .h5-column-dot`).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
      // A tap focuses the column.
      let at = await centerOf('p2');
      await touch('touchStart', at.x, at.y);
      await page.waitForTimeout(60);
      await touch('touchEnd');
      await page.waitForFunction(() => { const el = document.querySelector('.h5-column[data-focused]'); return el && el.dataset.paneId === 'p2'; }, null, { timeout: 3000 });
      // The menu offers fit and maximize there.
      await page.locator(actOf('p2', 'more')).click();
      await page.locator('#h5-column-menu [data-action="maximize"]').waitFor();
      const itemHeight = await page.locator('#h5-column-menu [data-action="width"]').evaluate(el => el.offsetHeight); // (the menu may still be growing in)
      assert.ok(itemHeight >= 44, `${label}: menu items are 44px high (${itemHeight})`);
      await page.keyboard.press('Escape');
      await page.locator('#h5-column-menu').waitFor({ state: 'hidden' });
      // A finger that moves at once does not pick the header up.
      at = await centerOf('p1');
      await touch('touchStart', at.x, at.y);
      for (let index = 1; index <= 6; index += 1) { await touch('touchMove', at.x + 8 * index, at.y); await page.waitForTimeout(16); }
      const quick = await page.evaluate(() => Boolean(document.querySelector('.h5-column-head-float')));
      await touch('touchEnd');
      assert.equal(quick, false, `${label}: a moving finger never picks a header up`);
      await page.waitForTimeout(300);
      assert.deepEqual(await placeIds(page), ids3);
      // Held still for 400ms: picked up (and moved): p1 to the end.
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.waitForTimeout(200);
      await watchMoves(page);
      at = await centerOf('p1');
      const to = (await columnCenter(page, 'p3')) + 10;
      await touch('touchStart', at.x, at.y);
      await page.waitForTimeout(550);
      const picked = await page.evaluate(() => Boolean(document.querySelector('.h5-column-head-float')));
      for (let index = 1; index <= 14; index += 1) { await touch('touchMove', at.x + ((to - at.x) * index) / 14, at.y); await page.waitForTimeout(16); }
      await touch('touchEnd');
      assert.equal(picked, true, `${label}: a finger held still picks the header up`);
      const after = ['p2', 'p3', 'p1'];
      await page.waitForFunction(want => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === want, after.join(), { timeout: 3000 });
      await settled(page);
      assert.deepEqual(await placeIds(page), after, `${label}: the columns follow`);
      assert.deepEqual(await movedColumns(page), ['p1', 'p2', 'p3'], `${label}: and slide`);
      assert.equal(await panesKept(page), true, `${label}: no pane reloaded`);
      assert.deepEqual((await stored(page)).ids, after);
      await context.close();
    }

    // ── Reduced motion: the strip scrolls at once ──
    {
      const label = 'reduced motion';
      const ids5 = ['r1', 'r2', 'r3', 'r4', 'r5'];
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, storage: { ...REMEMBERED, 'h5-columns': JSON.stringify({ on: true, ids: ids5 }) }, reducedMotion: 'reduce' });
      await waitFrames(page, 5);
      const jump = await page.evaluate(() => {
        const strip = document.getElementById('h5-columns-strip');
        window.H5UI.actions.stepColumn(-1); // no focus: the last column
        return { left: strip.scrollLeft, max: strip.scrollWidth - strip.clientWidth };
      });
      assert.ok(jump.max > 0 && Math.abs(jump.left - jump.max) <= 1, `${label}: scrolled to the last column in the same frame (${JSON.stringify(jump)})`);
      // A move is instant: no column slides, and the order is there at once.
      await page.evaluate(() => document.getElementById('h5-columns-strip').scrollTo({ left: 0 }));
      await page.evaluate(() => window.H5UI.actions.focusColumn('r1'));
      await watchMoves(page);
      await page.locator('#h5-columns-add').focus();
      await page.keyboard.press('Control+Alt+Shift+ArrowRight');
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === 'r2,r1,r3,r4,r5', null, { timeout: 3000 });
      await page.waitForTimeout(300);
      assert.deepEqual(await movedColumns(page), [], `${label}: the columns jump to their places`);
      assert.deepEqual(await placeIds(page), ['r2', 'r1', 'r3', 'r4', 'r5']);
      // A dragged header: its copy follows without a transition and the columns jump to their new places on the drop.
      await watchMoves(page);
      const box = await page.locator(`${headOf('r3')} .h5-column-dot`).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      for (let index = 1; index <= 8; index += 1) { await page.mouse.move(box.x + box.width / 2 - 40 * index, box.y + box.height / 2); await page.waitForTimeout(16); }
      const instant = await page.evaluate(() => document.querySelector('.h5-column-head-float') && document.querySelector('.h5-column-head-float').style.transition);
      await page.mouse.up();
      assert.equal(instant, 'none', `${label}: the lifted copy moves without a transition (${instant})`);
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns .h5-column')].sort((a, b) => a.offsetLeft - b.offsetLeft).map(el => el.dataset.paneId).join() === 'r2,r3,r1,r4,r5', null, { timeout: 3000 });
      await page.waitForTimeout(300);
      assert.deepEqual(await movedColumns(page), [], `${label}: the columns jump after a drop`);
      await context.close();
      // Without it the same step is smooth: nothing has moved yet in the same frame.
      const normal = await openPage(browser, { viewport: { width: 1440, height: 900 }, storage: { ...REMEMBERED, 'h5-columns': JSON.stringify({ on: true, ids: ids5 }) } });
      await waitFrames(normal.page, 5);
      const glide = await normal.page.evaluate(() => { const strip = document.getElementById('h5-columns-strip'); window.H5UI.actions.stepColumn(-1); return strip.scrollLeft; });
      assert.ok(glide < 5, `motion: a smooth scroll (${glide} right after the step)`);
      await normal.page.waitForFunction(() => { const strip = document.getElementById('h5-columns-strip'); return strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1; }, null, { timeout: 3000 });
      await normal.context.close();
    }

    // ── 1920x1080: first use opens 4 columns of 462px (1848px of strip right of the rail); a fifth scrolls; a window resize changes the widths; screenshot ──
    {
      const label = '1920x1080';
      const { context, page } = await openPage(browser, { viewport: { width: 1920, height: 1080 } });
      await shownTerminal(page, 'Terminal 1');
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'columns-header-1920.png'), clip: { x: 1320, y: 0, width: 600, height: 60 } }); }
      await page.locator('#h5-nav-columns').click();
      await waitFrames(page, 4);
      for (const src of await frameSrcs(page)) assert.match(src, PANE_URL);
      const fit = await widthsBecome(page, 462);
      assert.ok(fit.scroll <= fit.client + 1 && !fit.overflow, `${label}: four columns fit (${JSON.stringify(fit)})`);
      assert.ok(fit.widths.length === 4 && fit.widths.every(w => Math.abs(w - 462) <= 1), `${label}: each a quarter, 462px (${fit.widths})`);
      assert.deepEqual(await openTerminalSockets(page), []);
      // A ?openChat= link while the strip is shown and no column is focused: the first column gets `open` once its
      // page has loaded; the hidden normal view still brings back its remembered terminal, shown when the strip is left.
      const shown = await frameIds(page);
      await page.goto(`${ORIGIN}/h5?openChat=1:conv-9`);
      await waitFrames(page, 4);
      await page.waitForFunction(() => (window.paneInbox || []).some(([, data]) => data.event === 'open'), null, { timeout: 10000 });
      assert.deepEqual(await opens(page), [[shown[0], { type: 't-agent-pane', event: 'open', sourceKey: 'local', taskId: 1, conversationId: 'conv-9' }, ORIGIN]], `${label}: the link went to the first column`);
      // (The outline is checked in the 1440 case: here the pages inside the columns, still the normal page until pane mode, take the focus on load.)
      await page.waitForTimeout(500);
      assert.equal(await terminalSocketCount(page), 0, `${label}: the top page opened no terminal socket`);
      await page.locator('#h5-nav-sessions').click();
      await shownTerminal(page, 'Terminal 1');
      assert.equal(await page.locator('#h5-agent').isVisible(), false, `${label}: the normal view did not open the chat`);
      await page.locator('#h5-nav-columns').click();
      await waitFrames(page, 4);
      if (SHOTS) {
        await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
        await page.waitForTimeout(1500);
        const b = await page.locator('#h5-columns iframe').nth(1).boundingBox();
        await page.mouse.click(b.x + b.width / 2, b.y + 300);
        await page.waitForTimeout(500);
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, 'columns-1920x1080.png') });
      }
      // A fifth column: the strip scrolls and each column stays a quarter (462px).
      await page.locator('#h5-columns-add').click();
      await waitFrames(page, 5);
      let wide = await widthsBecome(page, 462);
      assert.ok(wide.overflow && wide.scroll >= 5 * 462 - 2, `${label}: five columns overflow (${JSON.stringify(wide)})`);
      assert.ok(wide.widths.every(w => Math.abs(w - 462) <= 1), `${label}: each stays 462px (${wide.widths})`);
      // A narrower window: a quarter would be 232px, so each column is 340px; with three of them (1020px of 928px) the strip still overflows.
      await page.setViewportSize({ width: 1000, height: 800 });
      let narrow = await widthsBecome(page, 340);
      assert.equal(await expectedMinWidth(page), 340, `${label} -> 1000: never below 340`);
      assert.ok(narrow.widths.every(w => Math.abs(w - 340) <= 1), `${label} -> 1000: each 340px (${narrow.widths})`);
      while ((await frameIds(page)).length > 3) {
        const left = await frameIds(page);
        await closeFromHeader(page, left.at(-1));
        await waitFrames(page, left.length - 1);
      }
      narrow = await widthsBecome(page, 340);
      assert.ok(narrow.widths.length === 3 && narrow.widths.every(w => Math.abs(w - 340) <= 1), `${label} -> 1000: three columns of 340px (${narrow.widths})`);
      assert.ok(narrow.scroll > narrow.client && narrow.overflow, `${label} -> 1000: three columns overflow (${JSON.stringify(narrow)})`);
      // Wide again: the three share 1848px (616px each, more than a quarter).
      await page.setViewportSize({ width: 1920, height: 1080 });
      wide = await widthsBecome(page, 616);
      assert.ok(wide.widths.every(w => Math.abs(w - 616) <= 1) && !wide.overflow, `${label}: back to 1920, three share the width (${JSON.stringify(wide)})`);
      // And a fourth and fifth: a quarter each again.
      await page.locator('#h5-columns-add').click();
      await page.locator('#h5-columns-add').click();
      await waitFrames(page, 5);
      wide = await widthsBecome(page, 462);
      assert.ok(wide.widths.every(w => Math.abs(w - 462) <= 1) && wide.overflow, `${label}: five at 1920 are 462px each and scroll (${JSON.stringify(wide)})`);
      await context.close();
    }

    // ── 1440x900: the Update button of the navigation rail (#h5-update, the page's one updater) in both views ──
    {
      const label = 'update';
      const status = over => ({ status: 'available', local_version: '1.0.0', remote_version: '2.0.0', boot_id: 'b1', install_type: 'git', is_update_admin: true, log: [], ...over });
      const { context, page, server } = await openPage(browser, { viewport: { width: 1440, height: 900 }, update: status(), scale: SHOTS ? 2 : 1 });
      await shownTerminal(page, 'Terminal 1');
      const button = page.locator('#h5-update');
      await page.locator('#h5-update[data-attention="true"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#h5-columns-update').count(), 0, `${label}: no second Update button`);
      assert.ok(await page.evaluate(() => Boolean(document.getElementById('h5-update').closest('#h5-columns-nav'))), `${label}: in the navigation rail`);
      const reads = server.reads;
      assert.ok(reads >= 1, `${label}: the updater read the state (${reads})`);
      await page.locator('#h5-nav-columns').click();
      await waitFrames(page, 4);
      await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns iframe')].every(el => el.contentDocument && el.contentDocument.getElementById('h5-app')), null, { timeout: 10000 });
      await button.waitFor({ state: 'visible' });
      const bar = await page.evaluate(() => {
        const rect = el => { const r = (typeof el === 'string' ? document.getElementById(el) : el).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: (r.left + r.right) / 2, width: r.width, height: r.height }; };
        return {
          nav: rect('h5-columns-nav'), update: rect('h5-update'), settings: rect('h5-nav-settings'), list: rect('h5-columns-list'), add: rect('h5-columns-add'), barBox: rect('h5-columns-bar'),
          icon: rect(document.querySelector('#h5-update svg')), settingsIcon: rect(document.querySelector('#h5-nav-settings svg')),
          dot: !document.getElementById('h5-update-dot').querySelector('.MuiBadge-badge').classList.contains('MuiBadge-invisible'),
        };
      });
      assert.ok(bar.update.top < bar.settings.top && Math.abs(bar.update.mid - bar.nav.mid) <= 0.5 && Math.abs(bar.settings.mid - bar.nav.mid) <= 0.5, `${label}: above Settings, both centred in the rail (${JSON.stringify(bar)})`);
      assert.ok(Math.abs(bar.update.height - bar.settings.height) <= 0.5 && bar.update.height >= 48, `${label}: as big as Settings, 48px targets (${JSON.stringify(bar)})`);
      assert.ok(Math.abs(bar.icon.width - bar.settingsIcon.width) <= 0.5 && Math.abs(bar.icon.width - 22) <= 0.5, `${label}: a 22px icon like Settings' (${JSON.stringify(bar.icon)})`);
      assert.ok(bar.barBox.left >= bar.nav.right - 0.5 && bar.list.left >= bar.barBox.left && bar.add.right <= bar.barBox.right + 0.5, `${label}: the column list and + Column in the bar right of the rail (${JSON.stringify(bar)})`);
      assert.equal(await button.getAttribute('aria-label'), 'Update');
      assert.equal(await button.getAttribute('title'), 'Update');
      assert.equal(await button.getAttribute('aria-haspopup'), 'dialog');
      assert.equal(await button.getAttribute('data-attention'), 'true', `${label}: an update is available: data-attention`);
      assert.ok(bar.dot, `${label}: and the red dot`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'columns-update-bar.png'), clip: { x: 0, y: 600, width: 360, height: 300 } });
      // One updater: the same element in both views, and the panes read nothing.
      await page.waitForTimeout(1500);
      assert.equal(server.reads, reads, `${label}: opening the columns starts no second poll of update-status`);
      assert.equal(server.paneReads, 0, `${label}: the panes do not read it`);
      assert.equal(await page.locator('#h5-update').count(), 1, `${label}: one updater`);

      // A click opens its dialog above the strip; Close and Escape give the focus back to the button.
      const dialogOnTop = () => page.evaluate(() => {
        const paper = document.querySelector('#h5-update-dialog .MuiDialog-paper');
        const r = paper.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(hit && hit.closest('#h5-update-dialog')) && Number(getComputedStyle(document.getElementById('h5-update-dialog')).zIndex) > Number(getComputedStyle(document.getElementById('h5-columns-nav')).zIndex);
      });
      const checks = server.checks;
      await button.click();
      await page.locator('#h5-update-dialog').waitFor({ state: 'visible' });
      await page.locator('#h5-update-now').waitFor({ state: 'visible' });
      assert.equal(server.checks, checks + 1, `${label}: opening it checks for a new version`);
      assert.ok(await dialogOnTop(), `${label}: the dialog is above the strip and the rail`);
      assert.equal(await page.locator('#h5-update-latest').textContent(), '2.0.0');
      await page.locator('#h5-update-dismiss').click();
      await page.locator('#h5-update-dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-update', `${label}: Close gives the focus back to the button`);
      await page.keyboard.press('Enter');
      await page.locator('#h5-update-dialog').waitFor({ state: 'visible' });
      await page.locator('#h5-update-now').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.locator('#h5-update-dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-update', `${label}: Escape gives it back too`);
      // Up to date: the check the dialog makes clears the dot.
      server.status = status({ status: 'current', remote_version: '1.0.0' });
      await button.click();
      await page.locator('#h5-update-dialog #h5-update-state').filter({ hasText: 'Already up to date' }).waitFor({ timeout: 5000 });
      await page.locator('#h5-update-dismiss').click();
      await page.locator('#h5-update-dialog').waitFor({ state: 'hidden' });
      assert.equal(await button.getAttribute('data-attention'), null, `${label}: up to date: no data-attention`);
      assert.ok(await page.evaluate(() => document.querySelector('#h5-update-dot .MuiBadge-badge').classList.contains('MuiBadge-invisible')), `${label}: and no dot`);
      assert.equal(server.reads, reads, `${label}: still the one poll`);

      // The single view: the same button, still visible in the rail.
      await page.locator('#h5-nav-sessions').click();
      await page.locator('#h5-columns').waitFor({ state: 'detached' });
      assert.equal(await button.isVisible(), true, `${label}: the same updater in the single view`);
      assert.equal(server.reads, reads, `${label}: and still the one poll`);
      await context.close();
    }

    // ── Not offered: a phone, and a page in pane mode (even with the view remembered as on) ──
    {
      const on = { ...REMEMBERED, 'h5-columns': JSON.stringify({ on: true, ids: ['a1', 'b2'] }) };
      const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true, storage: on });
      await page.locator('#h5-app').waitFor({ state: 'visible' });
      await page.waitForTimeout(800);
      assert.equal(await page.locator('#h5-columns').count(), 0, 'phone: no strip');
      assert.equal(await page.locator('#h5-columns-nav').isVisible(), false, 'phone: no navigation rail');
      await context.close();
      const pane = await openPage(browser, { viewport: { width: 1440, height: 900 }, storage: on, url: '/h5?pane=a1' });
      await pane.page.locator('#h5-app').waitFor({ state: 'visible' });
      await pane.page.waitForTimeout(800);
      assert.equal(await pane.page.locator('#h5-columns, #h5-nav-columns, #h5-nav-maps[data-tab]').count(), 0, 'a top-level ?pane= page: no strip and no Columns destination');
      assert.equal(await pane.page.locator('#h5-nav-sessions').isVisible(), true, 'its navigation rail has the other destinations');
      await pane.context.close();
    }

    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 columns browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
