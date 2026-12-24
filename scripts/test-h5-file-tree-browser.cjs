// The read-only file tree of the MUI page (scripts/h5-shell/FileTree.jsx, Headless Tree) in real Chromium:
// - phone 390x844 (touch): "Docs" in row 2 opens the design document, whose "Files" button opens the tree in a sheet from the top (the tree's
//   "Design document" button leads back); the root is read on open, a folder only when it is expanded (one request each), a
//   folder of 450 entries is read in pages of 200 with a "Load more" row; a missing folder and an empty folder show a note; a tap on a file opens it in
//   the file viewer over the tree with a back arrow; the back arrow and the Android back button (history back) return to the tree with its folders and
//   its scroll position kept; Close closes both; the tree is drawn again for another task; every row is 44px high; nothing is resized on the PTY.
// - phone 320x640 (touch): eight buttons do not fit, so "Docs" is left out of row 2 (the saved commands list has it); its Files button leads to the tree.
// - both widths: the design document and the tree slide down from the top, 88% of the height, over the dimmed page (phone: the full width of the window;
//   computer: the left edge and width of the terminal area, whatever narrows it: sidebar open or folded, the T-Attention panel, a resized window);
//   Close, a click beside the sheet and Escape close them; a swipe up from the handle on a phone; the page and the PTY are not resized; scrolling a list
//   (finger at 390x844, wheel at 1440x900) moves only that list, also at its end and when it is too short to scroll.
// - computer 1440x900 (mouse): the tree is the same sheet; a file opens in the sheet over it, back and Escape return one
//   layer; a remote Engine's tree is read through `/api/remote-servers/:id/tasks/:task/files`.
// H5_SHOT_DIR=<dir> saves screenshots (phone at 3x). Chinese names are written with \u escapes (test/i18n.test.js).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const DESIGN = '\u8bbe\u8ba1.md'; // a Chinese file name
const PAGE = 200; // the page size of services/task-files.js

const pad = n => String(n).padStart(4, '0');
// The working directories, as the server would list them (folders first, then by name). A value of null is a folder that is gone (404).
const TREES = {
  '/api/tasks/1/files': {
    '': [['big', 'directory'], ['docs', 'directory'], ['gone', 'directory'], ['src', 'directory'], ['README.md', 'file'], ['link', 'symlink']],
    big: Array.from({ length: 450 }, (_, i) => [`f-${pad(i)}.txt`, 'file']),
    docs: [['empty', 'directory'], ['a.md', 'file'], [DESIGN, 'file']],
    'docs/empty': [],
    gone: null,
    src: [['app.js', 'file']],
  },
  '/api/tasks/2/files': { '': [['notes.md', 'file']] },
  '/api/remote-servers/7/tasks/5/files': { '': [['srv', 'directory'], ['remote.txt', 'file']], srv: [['deep.txt', 'file']] },
};
const CONTENT = {
  'README.md': '# Read me\n\nHello.\n',
  'docs/a.md': '# Doc A\n\nText of A.\n',
  [`docs/${DESIGN}`]: '# Design\n',
  'src/app.js': 'const app = 1;\n',
  'remote.txt': 'remote text\n',
};
for (let i = 0; i < 450; i += 1) CONTENT[`big/f-${pad(i)}.txt`] = `file ${i}\n`;

async function openPage(browser, { viewport, touch = true }) {
  const scale = SHOTS && touch ? { deviceScaleFactor: 3 } : {};
  // The top sheets are checked to leave through the top (a slide), so this script names `reducedMotion`: the runner's preload (reduced motion for every browser script) leaves it alone. With reduced motion a sheet fades instead of sliding ("Motion" in docs/design/page-motion.md; scripts/test-h5-motion-sheets-browser.cjs).
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  const errors = [];
  const lists = []; // "<base> <path>@<offset>" of every list request
  const reads = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the classic bottom bar, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const p = url.pathname;
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'Lab', status: 'online' }]);
    if (p === '/api/tasks' && route.request().method() === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing', work_dir: '/work/docs' }]);
    if (p === '/api/remote-servers/7/tasks') return json([{ id: 5, title: 'Remote job', status: 'doing', work_dir: '/srv/job' }]);
    if (/^\/api(\/remote-servers\/7)?\/task-groups$/.test(p)) return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    const terms = p.match(/^\/api(?:\/remote-servers\/7)?\/tasks\/(\d+)\/terminals$/);
    if (terms) return json([{ terminal_id: `t${terms[1]}`, title: 'Terminal 1' }]);
    if (p === '/api/remote-servers/7/info') return json({ capabilities: [] });
    const content = p.match(/^(.*\/files)\/content$/);
    if (content && TREES[content[1]]) {
      const file = url.searchParams.get('path');
      reads.push(file);
      return CONTENT[file] !== undefined ? json({ path: file, content: CONTENT[file], revision: 'r1', eol: '\n', bom: false }) : json({ error: 'FILE_NOT_FOUND' }, 404);
    }
    if (TREES[p]) {
      const folder = url.searchParams.get('path') || '';
      const offset = Number(url.searchParams.get('offset') || 0);
      lists.push(`${p} ${folder || '.'}@${offset}`);
      const entries = TREES[p][folder];
      if (entries === undefined || entries === null) return json({ error: 'FILE_NOT_FOUND' }, 404);
      const pageEntries = entries.slice(offset, offset + PAGE).map(([name, type]) => ({ name, path: folder ? `${folder}/${name}` : name, type }));
      await new Promise(resolve => setTimeout(resolve, 60)); // a request takes some time: the loading state is drawn
      return json({ entries: pageEntries, nextOffset: offset + pageEntries.length < entries.length ? offset + pageEntries.length : null, root: '/work', writable: false });
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const row = page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first();
  if (!(await row.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await row[how]();
  await page.waitForFunction(() => window.sockets.length >= 1 && window.sockets.at(-1).readyState === 1);
  return { context, page, how, errors, lists, reads };
}

const rowOf = (page, filePath) => page.locator(`#h5-files-tree [data-path="${filePath}"]`);
const names = page => page.evaluate(() => [...document.querySelectorAll('#h5-files-tree [role="treeitem"]')].map(node => node.textContent));
const resizes = page => page.evaluate(() => window.sockets.reduce((sum, socket) => sum + socket.sent.filter(data => data.includes('"resize"')).length, 0));
// The sheet has stopped sliding (its transform is none or the identity).
// The tree is reached from the Docs button (the design document sheet) and its Files button; on a computer row narrower than 560px (the T-Attention
// panel open beside it) Docs is an item of More tools.
async function openTree(page, how = 'tap') {
  if (await page.locator('#h5-design').isVisible()) await page.locator('#h5-design')[how]();
  else { await page.locator('#h5-more')[how](); await page.locator('#h5-more-docs')[how](); }
  await page.locator('#h5-design-files')[how]();
  await page.locator('#h5-files-sheet .h5-files-panel').waitFor({ state: 'visible' });
}
const settled = (page, selector) => page.waitForFunction(sel => { const node = document.querySelector(sel); return node && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(node).transform); }, selector, { timeout: 3000 });

// Records the inline transforms of the file sheets from now on (MUI's Slide writes the off-screen end position there when a sheet closes).
const watchSlides = page => page.evaluate(() => {
  window.slides = [];
  if (window.slideWatcher) return;
  window.slideWatcher = new MutationObserver(records => {
    for (const { target } of records) if (target.matches('.h5-design-panel, .h5-files-panel')) window.slides.push(target.style.transform);
  });
  window.slideWatcher.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style'] });
});
// The sheet is in its place: at the very top, 88% of the height, over a dimmed page that keeps its layout. A phone: the width of the window. A wide
// screen: the left edge and the width of the terminal area.
async function assertTopSheet(page, selector, label) {
  await settled(page, selector);
  const { vw, vh, box, terminal, anchored, covered, backdrop } = await page.evaluate(sel => {
    const node = document.querySelector(sel);
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const below = document.elementFromPoint(innerWidth / 2, innerHeight - 10);
    return {
      vw: innerWidth, vh: innerHeight, box: { x: r.x, y: r.y, width: r.width, height: r.height },
      terminal: (({ x, width }) => ({ x, width }))(document.getElementById('h5-terminal').getBoundingClientRect()),
      anchored: Boolean(node.closest('.MuiDrawer-anchorTop')),
      covered: Boolean(hit && node.contains(hit)), backdrop: Boolean(below && below.classList.contains('MuiBackdrop-root')),
    };
  }, selector);
  const expected = vw >= 900 ? terminal : { x: (vw - Math.min(vw, 1200)) / 2, width: Math.min(vw, 1200) };
  assert.ok(anchored, `${label}: anchored to the top`);
  assert.ok(Math.abs(box.y) <= 1 && Math.abs(box.height - vh * 0.88) <= 2, `${label}: at the top, 88% of the height (${JSON.stringify(box)})`);
  assert.ok(Math.abs(box.width - expected.width) <= 0.5 && Math.abs(box.x - expected.x) <= 0.5, `${label}: in line with ${vw >= 900 ? 'the terminal area' : 'the window'} (sheet ${JSON.stringify(box)}, expected ${JSON.stringify(expected)})`);
  assert.ok(covered, `${label}: nothing lies over the sheet`);
  assert.ok(backdrop, `${label}: the strip below the sheet is the dimmed backdrop`);
}
// The sheet left through the top of the screen (a negative translateY).
const assertSlidUp = async (page, label) => assert.ok((await page.evaluate(() => window.slides)).some(value => /translateY\(-\d/.test(value)), `${label}: left through the top`);

// Opens one of the two views (the Docs button; its Files button for the tree), checks its place and closes it every way.
async function checkTopSheets(page, how, phone) {
  const views = [
    { name: 'design document', selector: '#h5-design-sheet .h5-design-panel', close: '#h5-design-close', open: () => page.locator('#h5-design')[how]() },
    { name: 'file tree', selector: '#h5-files-sheet .h5-files-panel', close: '#h5-files-close', open: () => openTree(page, how) },
  ];
  const appSize = async () => { const { width, height } = await page.locator('#h5-app').boundingBox(); return { width: Math.round(width), height: Math.round(height) }; };
  const app = await appSize();
  const before = await resizes(page);
  for (const view of views) {
    const label = `${page.viewportSize().width}px ${view.name}`;
    const sheet = page.locator(view.selector);
    const open = async () => { await view.open(); await sheet.waitFor({ state: 'visible' }); await settled(page, view.selector); };
    await watchSlides(page);
    await open();
    await assertTopSheet(page, view.selector, label);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `top-sheet-${page.viewportSize().width}-${view.name.replace(' ', '-')}.png`) });
    await watchSlides(page);
    await page.locator(view.close)[how]();
    await sheet.waitFor({ state: 'hidden' });
    await assertSlidUp(page, label);
    await open();
    await page.mouse.click(page.viewportSize().width / 2, page.viewportSize().height - 10);
    await sheet.waitFor({ state: 'hidden' });
    await open();
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    if (phone) {
      await open();
      const handle = await page.locator(`${view.selector} .h5-design-handle`).boundingBox();
      assert.ok(handle.y > page.viewportSize().height * 0.8, `${label}: the handle is at the bottom edge of the sheet`);
      const cdp = await page.context().newCDPSession(page);
      const x = handle.x + handle.width / 2;
      let y = handle.y + handle.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 0; i < 12; i++) { y -= 40; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await page.waitForTimeout(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
      await sheet.waitFor({ state: 'hidden' });
    } else {
      assert.equal(await page.locator(`${view.selector} .h5-design-handle`).count(), 0, `${label}: no handle with a mouse`);
    }
  }
  assert.deepEqual(await appSize(), app, 'the page behind keeps its size');
  assert.equal(await resizes(page), before, 'no PTY resize');
}

// A wide screen: the sheet has the left edge and the width of the terminal area, and that area is where this state of the layout should put it.
async function assertAligned(page, selector, label, x, width) {
  await settled(page, selector);
  const { sheet, terminal, height, vh } = await page.evaluate(async sel => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); // the layout and its observers have run
    const pick = ({ x: left, width: size }) => ({ x: left, width: size });
    const r = document.querySelector(sel).getBoundingClientRect();
    return { sheet: pick(r), height: r.height, vh: innerHeight, terminal: pick(document.getElementById('h5-terminal').getBoundingClientRect()) };
  }, selector);
  assert.ok(Math.abs(terminal.x - x) <= 0.5 && Math.abs(terminal.width - width) <= 0.5, `${label}: the terminal area is at ${x}, ${width} wide (${JSON.stringify(terminal)})`);
  assert.ok(Math.abs(sheet.x - terminal.x) <= 0.5, `${label}: same left edge as the terminal area (sheet ${JSON.stringify(sheet)}, terminal ${JSON.stringify(terminal)})`);
  assert.ok(Math.abs(sheet.width - terminal.width) <= 0.5, `${label}: same width as the terminal area (sheet ${JSON.stringify(sheet)}, terminal ${JSON.stringify(terminal)})`);
  assert.ok(Math.abs(height - vh * 0.88) <= 2, `${label}: 88% of the height (${height} of ${vh})`);
}

// Both sheets follow the terminal area on a wide screen, also while they are open.
async function checkTerminalAlignment(browser) {
  const RAIL = 48; // the navigation rail of a computer
  const SIDEBAR = RAIL + 304; // the rail and the task list
  const { context, page, errors } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  const views = [
    { name: 'file tree', selector: '#h5-files-sheet .h5-files-panel', close: '#h5-files-close', open: () => openTree(page, 'click') },
    { name: 'design document', selector: '#h5-design-sheet .h5-design-panel', close: '#h5-design-close', open: async () => { if (await page.locator('#h5-design').isVisible()) await page.locator('#h5-design').click(); else { await page.locator('#h5-more').click(); await page.locator('#h5-more-docs').click(); } } },
  ];
  const fold = value => page.evaluate(on => document.documentElement.toggleAttribute('data-sidebar-collapsed', on), value); // the header button is under the modal
  for (const view of views) {
    const sheet = page.locator(view.selector);
    const open = async () => { await view.open(); await sheet.waitFor({ state: 'visible' }); };
    const close = async () => { await page.locator(view.close).click(); await sheet.waitFor({ state: 'hidden' }); };
    await open();
    await assertAligned(page, view.selector, `${view.name}, sidebar open`, SIDEBAR, 1440 - SIDEBAR);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `pc-1440-aligned-${view.name.replace(' ', '-')}.png`) });
    await fold(true);
    await assertAligned(page, view.selector, `${view.name}, sidebar folded while open`, RAIL, 1440 - RAIL);
    await fold(false);
    await assertAligned(page, view.selector, `${view.name}, sidebar back while open`, SIDEBAR, 1440 - SIDEBAR);
    await page.setViewportSize({ width: 1100, height: 700 });
    await assertAligned(page, view.selector, `${view.name}, window narrowed while open`, SIDEBAR, 1100 - SIDEBAR);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await assertAligned(page, view.selector, `${view.name}, window widened while open (no 1200px cap)`, SIDEBAR, 1920 - SIDEBAR);
    await page.setViewportSize({ width: 1440, height: 900 });
    await assertAligned(page, view.selector, `${view.name}, window back while open`, SIDEBAR, 1440 - SIDEBAR);
    await close();

    // The real header button; the sheet opens where the terminal now is.
    await page.locator('#h5-sidebar-toggle').click();
    await open();
    await assertAligned(page, view.selector, `${view.name}, opened with the sidebar folded`, RAIL, 1440 - RAIL);
    await close();
    await page.locator('#h5-sidebar-toggle').click();

    // The T-Attention side sheet gives way to a sheet (attention-feed.mjs): opening one closes it. The side sheet floats over the page, so the terminal
    // keeps its width either way. With it open, a press outside would only close it, so the sheet is opened from the store.
    await page.evaluate(() => window.H5UI.actions.openAttention());
    await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
    await page.evaluate(name => (name === 'file tree' ? window.H5UI.actions.openFiles() : window.H5UI.actions.openDesign()), view.name);
    await page.locator(view.selector).waitFor({ state: 'visible' });
    await page.waitForFunction(() => !window.H5UI.get().attention.open);
    await assertAligned(page, view.selector, `${view.name}, opened from the T-Attention panel`, SIDEBAR, 1440 - SIDEBAR);
    // Any column that narrows the terminal from the right is followed too (set by hand on the page box).
    await page.evaluate(() => { document.getElementById('h5-app').style.right = '560px'; });
    await assertAligned(page, view.selector, `${view.name}, a column on the right`, SIDEBAR, 1440 - SIDEBAR - 560);
    await page.evaluate(() => { document.getElementById('h5-app').style.right = ''; });
    await assertAligned(page, view.selector, `${view.name}, the column gone`, SIDEBAR, 1440 - SIDEBAR);
    await close();

    // Down to phone width while it is open: the phone geometry, and back.
    await open();
    await page.setViewportSize({ width: 800, height: 900 });
    await settled(page, view.selector);
    const narrow = await sheet.boundingBox();
    assert.ok(Math.abs(narrow.x) <= 0.5 && Math.abs(narrow.width - 800) <= 0.5, `${view.name}: the full width under the breakpoint (${JSON.stringify(narrow)})`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await assertAligned(page, view.selector, `${view.name}, wide again`, SIDEBAR, 1440 - SIDEBAR);
    await close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
}

// Where the sheet, the page and the terminal behind it are, and where the list is scrolled.
const positions = (page, panel, list) => page.evaluate(({ panel: panelSel, list: listSel }) => {
  const app = document.getElementById('h5-app');
  const terminal = document.getElementById('h5-terminal');
  const viewport = document.querySelector('.xterm-viewport');
  const box = document.querySelector(listSel);
  return {
    sheet: { top: document.querySelector(panelSel).getBoundingClientRect().top },
    list: { scrollTop: box.scrollTop, max: box.scrollHeight - box.clientHeight },
    page: {
      windowY: window.scrollY, documentTop: document.scrollingElement.scrollTop, bodyTop: document.body.scrollTop, visualTop: window.visualViewport.offsetTop,
      appTop: app.getBoundingClientRect().top, appScroll: app.scrollTop, terminalTop: terminal.getBoundingClientRect().top, terminalScroll: terminal.scrollTop, xtermScroll: viewport ? viewport.scrollTop : 0,
    },
  };
}, { panel, list });

// One finger moves over the list (real touch input), or the wheel turns over it. Only the list may move: the sheet stays at the top at every step.
async function assertOnlyListMoves(page, view, input, direction, where) {
  const label = `${page.viewportSize().width}px ${view.name}, ${input} ${direction}, ${where}`;
  await page.evaluate(({ list, at }) => {
    const box = document.querySelector(list);
    const max = box.scrollHeight - box.clientHeight;
    box.scrollTop = at === 'top' ? 0 : at === 'middle' ? Math.round(max / 2) : max;
  }, { list: view.list, at: where });
  const before = await positions(page, view.panel, view.list);
  const area = await page.locator(view.list).boundingBox();
  const x = area.x + area.width / 2;
  const assertSheetInPlace = async step => {
    const { sheet } = await positions(page, view.panel, view.list);
    assert.ok(Math.abs(sheet.top - before.sheet.top) <= 0.5, `${label}: the sheet stays in place at ${step} (top ${before.sheet.top} -> ${sheet.top})`);
  };
  if (input === 'finger') {
    const distance = 240;
    const sign = direction === 'up' ? -1 : 1;
    let y = area.y + area.height / 2 - sign * distance / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i += 1) {
      y += sign * distance / 8;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      await page.waitForTimeout(16);
      await assertSheetInPlace(`step ${i}`);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(x, area.y + area.height / 2);
    for (let i = 1; i <= 3; i += 1) {
      await page.mouse.wheel(0, direction === 'up' ? -300 : 300);
      await page.waitForTimeout(60);
      await assertSheetInPlace(`step ${i}`);
    }
  }
  await page.waitForTimeout(250); // a closing slide would have started, and the list has come to rest
  const after = await positions(page, view.panel, view.list);
  assert.ok(await page.locator(view.panel).isVisible(), `${label}: the sheet stays open`);
  assert.ok(Math.abs(after.sheet.top - before.sheet.top) <= 0.5, `${label}: the sheet is in place afterwards (${before.sheet.top} -> ${after.sheet.top})`);
  assert.deepEqual(after.page, before.page, `${label}: the page and the terminal do not move`);
  // A finger moving up and a wheel turning down both go towards the end of the list.
  const forward = (input === 'finger') === (direction === 'up');
  const room = forward ? before.list.max - before.list.scrollTop : before.list.scrollTop;
  if (room > 1) assert.ok(forward ? after.list.scrollTop > before.list.scrollTop : after.list.scrollTop < before.list.scrollTop, `${label}: the list scrolls (${before.list.scrollTop} -> ${after.list.scrollTop} of ${before.list.max})`);
  else assert.ok(Math.abs(after.list.scrollTop - before.list.scrollTop) <= 1, `${label}: the list is at its end and stays there`);
}

// Scrolling inside a sheet moves only its list, at the top, in the middle and at the end of a long list and in a list too short to scroll. A swipe up from
// the handle at the bottom edge still closes the sheet.
async function checkListScrolling(browser, viewport, touch) {
  const { context, page, errors } = await openPage(browser, touch ? { viewport } : { viewport, touch: false });
  const how = touch ? 'tap' : 'click';
  const input = touch ? 'finger' : 'wheel';
  let design = Array.from({ length: 300 }, (_, i) => `Paragraph ${i}\n`).join('\n');
  await page.route(`${ORIGIN}/api/tasks/1/files/content?path=DESIGN.md`, route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ path: 'DESIGN.md', content: design, revision: 'r1', eol: '\n', bom: false }) }));
  const tree = { name: 'file tree', panel: '#h5-files-sheet .h5-files-panel', list: '#h5-files-body' };
  const doc = { name: 'design document', panel: '#h5-design-sheet .h5-design-panel', list: '#h5-design-body' };
  const check = async (view, spots) => {
    for (const where of spots) for (const direction of ['up', 'down']) await assertOnlyListMoves(page, view, input, direction, where);
  };
  const swipeHandle = async view => { // the list has just been scrolled to its end: the handle still closes the sheet
    const handle = await page.locator(`${view.panel} .h5-design-handle`).boundingBox();
    const x = handle.x + handle.width / 2;
    let y = handle.y + handle.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 0; i < 12; i += 1) { y -= 40; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await page.waitForTimeout(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await page.locator(view.panel).waitFor({ state: 'hidden' });
  };

  await openTree(page, how);
  await rowOf(page, 'README.md').waitFor();
  await settled(page, tree.panel);
  await check(tree, ['top']); // the short list: six rows, nothing to scroll
  assert.equal((await positions(page, tree.panel, tree.list)).list.max, 0, 'the list of six rows is too short to scroll');
  await rowOf(page, 'big')[how]();
  await rowOf(page, 'big/f-0199.txt').waitFor();
  assert.ok((await positions(page, tree.panel, tree.list)).list.max > 1000, 'the expanded list is long enough to scroll');
  await check(tree, ['top', 'middle', 'bottom']);
  if (touch) await swipeHandle(tree);
  else { await page.locator('#h5-files-close').click(); await page.locator(tree.panel).waitFor({ state: 'hidden' }); }

  const openDesign = async () => {
    await page.locator('#h5-design')[how]();
    await page.locator('#h5-design-body p').first().waitFor();
    await settled(page, doc.panel);
  };
  await openDesign();
  assert.ok((await positions(page, doc.panel, doc.list)).list.max > 1000, 'the document is long enough to scroll');
  await check(doc, ['top', 'middle', 'bottom']);
  await page.locator('#h5-design-close')[how]();
  await page.locator(doc.panel).waitFor({ state: 'hidden' });
  design = '# Short\n\nOne line.\n';
  await openDesign();
  await check(doc, ['top']);
  if (touch) await swipeHandle(doc);
  else { await page.locator('#h5-design-close').click(); await page.locator(doc.panel).waitFor({ state: 'hidden' }); }
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Scrolling a list moves only the list ──
    await checkListScrolling(browser, { width: 390, height: 844 }, true);
    await checkListScrolling(browser, { width: 1440, height: 900 }, false);

    // ── The two views as top sheets, at both widths ──
    for (const [viewport, how, phone] of [[{ width: 390, height: 844 }, 'tap', true], [{ width: 1440, height: 900 }, 'click', false]]) {
      const { context, page, errors } = await openPage(browser, phone ? { viewport } : { viewport, touch: false });
      await checkTopSheets(page, how, phone);
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }

    await checkTerminalAlignment(browser);

    // ── Phone 390x844, touch ──
    {
      const { context, page, errors, lists, reads } = await openPage(browser, { viewport: { width: 390, height: 844 } });
      const resizesBefore = await resizes(page);
      assert.equal(await page.locator('#h5-files').count(), 0, 'no Files button in row 2: Docs leads to the tree');
      assert.equal(await page.locator('#h5-files-sheet').count(), 0, 'the sheet is not drawn before it is opened');
      assert.deepEqual(lists, [], 'nothing is listed before the tree is opened');
      await page.locator('#h5-design').tap();
      const viewerFiles = page.locator('#h5-design-files');
      assert.equal(await viewerFiles.getAttribute('aria-label'), 'Files');
      assert.equal(await viewerFiles.getAttribute('title'), 'Files');
      await viewerFiles.tap();
      const sheet = page.locator('#h5-files-sheet .h5-files-panel');
      await sheet.waitFor({ state: 'visible' });
      await page.locator('#h5-design-sheet .h5-design-panel').waitFor({ state: 'hidden' }); // the design document makes way for the tree
      await rowOf(page, 'README.md').waitFor();
      assert.deepEqual(lists, ['/api/tasks/1/files .@0'], 'only the root is read');
      assert.deepEqual(await names(page), ['big', 'docs', 'gone', 'src', 'README.md', 'link​link'.replace('​', '')], 'folders first, the symbolic link marked');
      assert.equal(await page.locator('#h5-files-path').textContent(), '/work/fix-login');
      assert.equal(await page.locator('#h5-files-tree').getAttribute('role'), 'tree');
      assert.equal(await rowOf(page, 'docs').getAttribute('role'), 'treeitem');
      assert.equal(await rowOf(page, 'docs').getAttribute('aria-expanded'), 'false');
      // 44px rows in touch mode (measured once the slide has ended: a moving sheet gives fractions of a pixel).
      await settled(page, '#h5-files-sheet .h5-files-panel');
      const heights = await page.evaluate(() => [...document.querySelectorAll('#h5-files-tree .MuiListItemButton-root')].map(node => node.getBoundingClientRect().height));
      assert.ok(heights.every(h => h >= 44), `rows are 44px high (${heights})`);
      for (const id of ['h5-files-design', 'h5-files-reload', 'h5-files-close']) {
        const box = await page.locator(`#${id}`).boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, `${id} is a 44px target`);
        assert.equal(await page.locator(`#${id}`).getAttribute('aria-label'), await page.locator(`#${id}`).getAttribute('title'));
      }
      await settled(page, '#h5-files-sheet .h5-files-panel');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-file-tree-phone.png') });

      // A folder is read when it is expanded, once.
      await rowOf(page, 'docs').tap();
      await rowOf(page, `docs/${DESIGN}`).waitFor();
      assert.equal(await rowOf(page, 'docs').getAttribute('aria-expanded'), 'true');
      assert.deepEqual(lists.slice(1), ['/api/tasks/1/files docs@0']);
      await rowOf(page, 'docs/empty').tap();
      await page.locator('#h5-files-tree .h5-files-note', { hasText: 'Empty folder' }).waitFor();
      await rowOf(page, 'docs/empty').tap(); // closed again: nothing is read again when it opens
      await rowOf(page, 'docs/empty').tap();
      await page.locator('#h5-files-tree .h5-files-note', { hasText: 'Empty folder' }).waitFor();
      assert.equal(lists.filter(entry => entry.includes('docs/empty')).length, 1, 'a folder is read once');
      // A folder that is gone shows a note.
      await rowOf(page, 'gone').tap();
      await page.locator('#h5-files-tree .h5-files-note[data-error="true"]', { hasText: 'This folder no longer exists' }).waitFor();
      // A symbolic link is not opened.
      const readsBefore = reads.length;
      await rowOf(page, 'link').tap({ force: true }); // aria-disabled: Playwright would wait for it to be enabled
      await page.getByText('Symbolic links are not opened').first().waitFor();
      assert.equal(reads.length, readsBefore);

      // Paging: 450 entries in pages of 200, with a "Load more" row.
      await rowOf(page, 'big').tap();
      await rowOf(page, 'big/f-0199.txt').waitFor();
      assert.equal(await rowOf(page, 'big/f-0200.txt').count(), 0);
      const more = page.locator('#h5-files-tree .h5-files-more');
      assert.equal(await more.count(), 1);
      assert.equal(await more.textContent(), 'Load more');
      await more.scrollIntoViewIfNeeded();
      await more.tap();
      await rowOf(page, 'big/f-0399.txt').waitFor();
      await more.scrollIntoViewIfNeeded();
      await more.tap();
      await rowOf(page, 'big/f-0449.txt').waitFor();
      assert.equal(await more.count(), 0, 'no "Load more" after the last page');
      assert.deepEqual(lists.filter(entry => entry.includes(' big@')), ['/api/tasks/1/files big@0', '/api/tasks/1/files big@200', '/api/tasks/1/files big@400']);
      assert.equal(await page.locator('#h5-files-tree [data-path^="big/"]').count(), 450);

      // Open a file deep in the list: the viewer lies over the tree with a back arrow.
      const target = rowOf(page, 'big/f-0300.txt');
      await target.scrollIntoViewIfNeeded();
      const scrollBefore = await page.evaluate(() => document.getElementById('h5-files-body').scrollTop);
      assert.ok(scrollBefore > 1000, `the tree is scrolled (${scrollBefore})`);
      const listsBefore = lists.length;
      await target.tap();
      const viewer = page.locator('#h5-design-sheet .h5-design-panel');
      await viewer.waitFor({ state: 'visible' });
      await page.locator('#h5-design-body .h5-file-line').first().waitFor();
      assert.equal(await page.locator('#h5-design-title').textContent(), 'f-0300.txt');
      assert.equal(await page.locator('#h5-design-path').textContent(), '/work/fix-login/big/f-0300.txt');
      const back = page.locator('#h5-design-back');
      assert.equal(await back.getAttribute('aria-label'), 'Back to files');
      assert.equal(await back.getAttribute('title'), 'Back to files');
      assert.equal(await page.locator('#h5-design-files').count(), 0, 'no Files button when the tree is under the viewer');
      await back.tap();
      await viewer.waitFor({ state: 'hidden' });
      assert.ok(await sheet.isVisible(), 'the tree is shown again');
      assert.equal(await page.evaluate(() => document.getElementById('h5-files-body').scrollTop), scrollBefore, 'the scroll position is kept');
      assert.equal(await rowOf(page, 'docs').getAttribute('aria-expanded'), 'true', 'the expanded folders are kept');
      assert.equal(await rowOf(page, 'big/f-0300.txt').getAttribute('aria-selected'), 'false');
      assert.equal(lists.length, listsBefore, 'nothing is listed again');

      // A Markdown file is rendered; the Android back button returns to the tree, then closes it.
      await rowOf(page, 'docs/a.md').scrollIntoViewIfNeeded();
      await rowOf(page, 'docs/a.md').tap();
      await page.locator('#h5-design-body h1', { hasText: 'Doc A' }).waitFor();
      await settled(page, '#h5-design-sheet .h5-design-panel');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-file-tree-phone-viewer.png') });
      await page.waitForTimeout(100); // the history entries of the layers are pushed
      await page.goBack();
      await viewer.waitFor({ state: 'hidden' });
      assert.ok(await sheet.isVisible(), 'back returns to the tree');
      await page.waitForTimeout(100);
      await page.goBack();
      await sheet.waitFor({ state: 'hidden' });
      assert.equal(new URL(page.url()).pathname, '/h5', 'the page is not left');

      // Opened again: as it was left. Close in the viewer closes both.
      await openTree(page);
      assert.equal(await rowOf(page, 'docs').getAttribute('aria-expanded'), 'true');
      await rowOf(page, 'README.md').scrollIntoViewIfNeeded();
      await rowOf(page, 'README.md').tap();
      await page.locator('#h5-design-body h1', { hasText: 'Read me' }).waitFor();
      await page.locator('#h5-design-close').tap();
      await viewer.waitFor({ state: 'hidden' });
      await sheet.waitFor({ state: 'hidden' });

      assert.equal(await resizes(page), resizesBefore, 'the tree and the viewer send no resize to the PTY');

      // Another task: a new tree from its own working directory.
      await page.locator('#h5-open-tasks').tap();
      await page.locator('.h5-task-item', { hasText: 'Write docs' }).tap();
      await page.locator('#h5-tasks .h5-terminal-list[aria-label="Write docs"] .h5-terminal-main').first().tap();
      await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
      await openTree(page);
      await rowOf(page, 'notes.md').waitFor();
      // The tree's Design document button: DESIGN.md over the tree, its back arrow returns to the tree.
      await page.locator('#h5-files-design').tap();
      await page.locator('#h5-design-sheet .h5-design-panel').waitFor({ state: 'visible' });
      await page.locator('#h5-design-back').tap();
      await page.locator('#h5-design-sheet .h5-design-panel').waitFor({ state: 'hidden' });
      assert.ok(await sheet.isVisible(), 'back from the design document returns to the tree');
      assert.equal(await rowOf(page, 'docs').count(), 0, 'the old tree is gone');
      assert.equal(await page.locator('#h5-files-path').textContent(), '/work/docs');
      assert.equal(lists.at(-1), '/api/tasks/2/files .@0');
      await page.locator('#h5-files-close').tap();
      await sheet.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Phone 320x640, touch: Files is left out of row 2, the viewer leads to the tree ──
    {
      const { context, page, errors, lists } = await openPage(browser, { viewport: { width: 320, height: 640 } });
      assert.equal(await page.locator('#h5-design').isVisible(), true, 'the seven tools fit at 320px, Docs among them');
      const widths = await page.evaluate(() => [...document.querySelectorAll('#h5-actions > button, #h5-actions > label')].filter(node => getComputedStyle(node).display !== 'none').map(node => Math.round(node.getBoundingClientRect().width)));
      assert.ok(widths.every(w => w >= 44), `row 2 keeps 44px buttons (${widths})`);
      await page.locator('#h5-design').tap();
      const viewerFiles = page.locator('#h5-design-files');
      await viewerFiles.waitFor();
      assert.equal(await viewerFiles.getAttribute('aria-label'), 'Files');
      await viewerFiles.tap();
      await page.locator('#h5-design-sheet .h5-design-panel').waitFor({ state: 'hidden' });
      await rowOf(page, 'README.md').waitFor();
      assert.deepEqual(lists, ['/api/tasks/1/files .@0']);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ── Computer 1440x900, mouse ──
    {
      const { context, page, errors, lists } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
      await openTree(page, 'click');
      const panel = page.locator('#h5-files-sheet .h5-files-panel');
      await panel.waitFor({ state: 'visible' });
      await rowOf(page, 'src').waitFor();
      await assertTopSheet(page, '#h5-files-sheet .h5-files-panel', '1440px file tree');
      const rowHeight = (await rowOf(page, 'src').boundingBox()).height;
      assert.ok(rowHeight >= 34 && rowHeight < 44, `compact rows with a mouse (${rowHeight})`);
      // Keyboard: the arrows move in the tree, ArrowRight opens a folder, Enter opens a file.
      await rowOf(page, 'src').click();
      await rowOf(page, 'src/app.js').waitFor();
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => document.activeElement && document.activeElement.dataset.path === 'src/app.js', null, { timeout: 3000 }); // the focus moves after a frame
      await page.keyboard.press('Enter');
      const viewer = page.locator('#h5-design-sheet .h5-design-panel');
      await viewer.waitFor({ state: 'visible' });
      await page.locator('#h5-design-body .h5-file-line').first().waitFor();
      assert.equal(await page.locator('#h5-design-title').textContent(), 'app.js');
      assert.ok(await page.locator('#h5-design-back').isVisible());
      await assertTopSheet(page, '#h5-design-sheet .h5-design-panel', '1440px file viewer');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'pc-1440-file-tree-viewer.png') });
      // Escape returns one layer: the viewer, then the tree.
      await page.locator('#h5-design-body').click();
      await page.keyboard.press('Escape');
      await viewer.waitFor({ state: 'hidden' });
      assert.ok(await panel.isVisible());
      assert.equal(await rowOf(page, 'src').getAttribute('aria-expanded'), 'true');
      assert.equal(await rowOf(page, 'src/app.js').getAttribute('aria-selected'), 'false');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'pc-1440-file-tree.png') });
      // The back arrow too; Close hides the panel.
      await rowOf(page, 'README.md').click();
      await page.locator('#h5-design-body h1', { hasText: 'Read me' }).waitFor();
      await page.locator('#h5-design-back').click();
      await viewer.waitFor({ state: 'hidden' });
      await page.locator('#h5-files-close').click();
      await panel.waitFor({ state: 'hidden' });
      await openTree(page, 'click');
      await page.locator('#h5-files-tree [data-path="README.md"]').click();
      await page.locator('#h5-design-body h1', { hasText: 'Read me' }).waitFor();
      await page.keyboard.press('Escape');
      await viewer.waitFor({ state: 'hidden' });
      // The viewer has left the page, but the focus comes back to the tree a moment later; an Escape before that lands on the body and closes nothing.
      await page.waitForFunction(() => document.querySelector('#h5-files-sheet .h5-files-panel').contains(document.activeElement));
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });

      // A remote Engine: the tree is read through the remote proxy, and it is a new tree.
      await page.locator('.h5-task-item', { hasText: 'Remote job' }).click();
      const remoteRow = page.locator('#h5-tasks .h5-terminal-list[aria-label="Remote job"] .h5-terminal-main').first();
      await remoteRow.waitFor();
      await remoteRow.click();
      await openTree(page, 'click');
      await rowOf(page, 'remote.txt').waitFor();
      assert.equal(await page.locator('#h5-files-path').textContent(), '/srv/job');
      await rowOf(page, 'srv').click();
      await rowOf(page, 'srv/deep.txt').waitFor();
      assert.deepEqual(lists.filter(entry => entry.startsWith('/api/remote-servers/')), ['/api/remote-servers/7/tasks/5/files .@0', '/api/remote-servers/7/tasks/5/files srv@0']);
      await rowOf(page, 'remote.txt').click();
      await page.locator('#h5-design-body .h5-file-line', { hasText: 'remote text' }).waitFor();
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('h5 file tree browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
