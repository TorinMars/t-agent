// The mind map view on the page in real Chromium, with the /api/mindmaps endpoints mocked here (the server is a separate module): the lazily loaded bundle, the list,
// the keyboard shortcuts, the on-screen bar and the touch gestures, autosave and conflicts, the back gesture, .xmind import and export, and the terminal staying connected.
// Runs in a computer context and in a touch phone context; each case collects its failures and all of them are printed at the end.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOT_DIR = process.env.MINDMAP_SHOTS || null;
const DOUBLE_TAP_GAP = 350; // ms: longer than the double-tap window of the view, so two taps count as two separate taps
const TASKS = [{ id: 1, title: 'Alpha', status: 'doing', work_dir: '/work/a' }];
const failures = [];
const pageErrors = [];
let currentCase = '';
const check = (ok, message) => { if (!ok) { failures.push(`${currentCase}: ${message}`); console.log(`  FAILED ${message}`); } };

// In-memory /api/mindmaps. `control` lets a case make the next requests fail.
function createServer() {
  let nextId = 1;
  const maps = new Map();
  const log = [];
  const control = { failPut: 0, conflictNext: false, bundleRequests: 0, versionAsks: 0, inflight: 0, maxInflight: 0, putDelayMs: 0 };
  const stamp = () => new Date().toISOString();
  const make = (title, data) => { const id = `m${nextId++}`; const map = { id, title: title || 'Untitled map', data: data ?? null, revision: 1, created_at: stamp(), updated_at: stamp() }; maps.set(id, map); return map; };
  async function handle(route, request, pathname, json) {
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    log.push({ method, pathname, body });
    if (pathname === '/api/mindmaps' && method === 'GET') return json({ maps: [...maps.values()].reverse().map(({ data, ...rest }) => ({ ...rest, size: JSON.stringify(data || {}).length })) });
    if (pathname === '/api/mindmaps' && method === 'POST') { if ('data' in body && (body.data === null || typeof body.data !== 'object')) return json({ error: 'INVALID_MINDMAP' }, 400); const map = make(body.title, body.data); return json(map, 201); }
    const m = pathname.match(/^\/api\/mindmaps\/([^/]+)$/);
    if (!m) return null;
    const map = maps.get(m[1]);
    if (!map) return json({ error: 'MINDMAP_NOT_FOUND' }, 404);
    if (method === 'GET') return json(map);
    if (method === 'DELETE') { maps.delete(map.id); return route.fulfill({ status: 204, body: '' }); }
    if (method === 'PUT') {
      control.inflight += 1;
      control.maxInflight = Math.max(control.maxInflight, control.inflight);
      if (control.putDelayMs) await new Promise(done => setTimeout(done, control.putDelayMs));
      control.inflight -= 1;
      if (control.failPut > 0) { control.failPut -= 1; return route.abort('failed'); }
      if (control.conflictNext || body.revision !== map.revision) {
        control.conflictNext = false;
        map.revision += 10;
        return json({ error: 'MINDMAP_CONFLICT', current_revision: map.revision }, 409);
      }
      map.revision += 1;
      if (body.title !== undefined) map.title = body.title;
      if (body.data !== undefined) map.data = body.data;
      map.updated_at = stamp();
      return json({ id: map.id, title: map.title, revision: map.revision, updated_at: map.updated_at });
    }
    return null;
  }
  return { maps, log, control, handle, make };
}

async function openPage(browser, { touch }) {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: touch, hasTouch: touch, acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${currentCase}: ${error.message}`));
  const server = createServer();
  await page.addInitScript(() => {
    try { localStorage.setItem('h5-apps-pinned', JSON.stringify({ maps: 1 })); } catch { /* none */ } // Mind maps is pinned: the phone bar shows the first pin ("Built in step 6" in docs/design/apps-built-steps-6-11.md)
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1');
    localStorage.setItem('h5-terminal:local:1', 'h5-default');
    // The visual viewport can be set by a case, to stand in for an on-screen keyboard.
    const realInner = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const viewport = new EventTarget();
    let visual = null;
    Object.defineProperties(viewport, {
      height: { get: () => visual ?? realInner.get.call(window) },
      width: { get: () => window.innerWidth }, offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    window.setVisual = height => { visual = height; viewport.dispatchEvent(new Event('resize')); };
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) {
      if (pathname.endsWith('/mindmap-ui.js')) server.control.bundleRequests += 1;
      return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    }
    if (pathname.startsWith('/api/mindmaps')) { const answered = await server.handle(route, request, pathname, json); if (answered !== null) return answered; return json({ error: 'not mocked' }, 404); }
    if (pathname === '/api/system/version') server.control.versionAsks += 1;
    if (pathname === '/api/system/version') return json({ instance_id: 'inst-T' }); // this engine's instance id names the map kept as the last one
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/tasks') return json(TASKS);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    if (pathname === '/api/oss/config') return json({ enabled: false });
    if (pathname === '/api/system/check-update' || pathname === '/api/system/update-status') return json({ status: 'current', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets[0].readyState === 1);
  return { context, page, server };
}

const openView = async (page, touch) => {
  if (touch) {
    // Mind maps in the bottom navigation (the drawer, open at the start, lies over it: closed first).
    if (await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
    await page.locator('#h5-bnav-maps').tap();
  } else {
    // The full-window view (also what a computer's Mind maps destination in the navigation rail opens, see test-h5-nav-rail-browser.cjs).
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
  }
  // The list shows #mm-new; a map that is reopened (the last one, see "Mind maps reopens the map left open") shows its editor instead, and the
  // list toolbar is hidden: either one means the view is open.
  await page.waitForFunction(() => { const button = document.querySelector('#mm-new'); return (button && button.getClientRects().length > 0) || Boolean(document.querySelector('.mm-canvas .me-tpc')); });
};
// This engine's instance id is known to the page once its version answer arrived (`since`: the number of answers before the wait), and the page used it.
const instanceKnown = async (page, server, since = 0) => {
  for (let i = 0; i < 600 && server.control.versionAsks <= since; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(server.control.versionAsks > since, 'the page asked for the engine version');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const createMap = async (page, touch) => {
  const button = page.locator('#mm-new');
  await (touch ? button.tap() : button.click());
  await page.locator('.me-tpc').first().waitFor();
};
const topics = page => page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].map(el => el.textContent));
const selected = page => page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc.selected')].map(el => el.textContent));
const editing = page => page.evaluate(() => Boolean(document.querySelector('#input-box')));
const status = page => page.locator('.mm-status').textContent();
const waitSaved = page => page.locator('.mm-status[data-state="saved"]').waitFor();
const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
const newTopic = async (page, text) => { await page.locator('#input-box').waitFor(); await page.keyboard.type(text); await page.keyboard.press('Enter'); await page.waitForFunction(() => !document.querySelector('#input-box')); };

// Where the map is on the screen: the canvas, the central topic, the other topics, and what the library put on its left side.
const geometry = page => page.evaluate(() => {
  const box = el => { const { left, right, top, bottom } = el.getBoundingClientRect(); return { left, right, top, bottom }; };
  const rootTopic = document.querySelector('.mm-canvas .me-root .me-tpc');
  return { canvas: box(document.querySelector('.mm-canvas')), root: box(rootTopic), others: [...document.querySelectorAll('.mm-canvas .me-tpc')].filter(el => el !== rootTopic).map(box), leftBranches: document.querySelector('.mm-canvas .lhs').childElementCount };
});
const checkAllRight = async (page, when) => {
  const g = await geometry(page);
  check(g.leftBranches === 0, `${when}: nothing is on the left side (${g.leftBranches})`);
  check(g.others.every(topic => topic.left >= g.root.right), `${when}: every topic is to the right of the root: ${JSON.stringify(g)}`);
};
const inside = (box, canvas) => box.left >= canvas.left - 1 && box.right <= canvas.right + 1 && box.top >= canvas.top - 1 && box.bottom <= canvas.bottom + 1;
const checkAllVisible = async (page, when) => {
  const g = await geometry(page);
  check(inside(g.root, g.canvas), `${when}: the root is in view: ${JSON.stringify({ root: g.root, canvas: g.canvas })}`);
  const off = g.others.filter(topic => !inside(topic, g.canvas));
  check(off.length === 0, `${when}: every topic is in view, ${off.length} of ${g.others.length} are not`);
};
const puts = server => server.log.filter(entry => entry.method === 'PUT').length;
// Every topic of a stored document, with its depth, so a check can look for a stale side at any level.
const sidesIn = data => { const found = []; (function walk(node) { if ('direction' in node) found.push(node.topic); (node.children || []).forEach(walk); })(data.nodeData); return found; };
const topicCount = data => (function count(node) { return 1 + (node.children || []).reduce((sum, child) => sum + count(child), 0); })(data.nodeData);
const topicEl = (page, text) => page.locator('.mm-canvas .me-tpc').filter({ hasText: new RegExp(`^${text}$`) });
const topicCenter = async (page, text) => { const box = await topicEl(page, text).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, top: box.y, height: box.height }; };
// The library drags the selected topics; a drop is `in` over a topic, `before` or `after` just outside its top or bottom edge.
const mouseDrag = async (page, from, to, toY) => {
  await topicEl(page, from).click();
  await page.waitForTimeout(450); // a press right after the click counts as the second click of a double click, and the map pans instead of the topic moving
  const a = await topicCenter(page, from);
  const b = await topicCenter(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 12, a.y + 12, { steps: 3 });
  await page.mouse.move(b.x, toY === undefined ? b.y : toY(b), { steps: 8 });
  await page.mouse.up();
};
const bothSidesMap = direction => ({
  nodeData: { id: 'r', topic: 'Root', children: [
    { id: 'a', topic: 'Left one', direction: 0, children: [{ id: 'a1', topic: 'Left leaf', direction: 0, children: [] }, { id: 'a2', topic: 'Other leaf', children: [] }] },
    { id: 'b', topic: 'Right one', direction: 1, children: [] },
    { id: 'c', topic: 'Left two', direction: 0, children: [] },
    { id: 'd', topic: 'No side', children: [] },
  ] },
  arrows: [], summaries: [], direction,
});
const manyBranches = (branches, leaves) => ({
  nodeData: { id: 'r', topic: 'Central topic', children: Array.from({ length: branches }, (_, b) => ({ id: `b${b}`, topic: `Branch number ${b}`, children: Array.from({ length: leaves }, (__, l) => ({ id: `b${b}l${l}`, topic: `Leaf ${b}.${l} with some longer text`, children: [] })) })) },
  arrows: [], summaries: [], direction: 2,
});

const NOTE = '# Plan\n\nIntro with **bold** and a [site](https://example.com/a).\n\n- one\n- two\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\n- [x] done\n- [ ] todo\n\n<script>window.pwned = 1</script>\n\n![remote](https://evil.test/p.png)\n\n<img src="https://evil.test/q.png">\n';
async function noteCase(browser, touch) {
  const { context, page, server } = await openPage(browser, { touch });
  const map = server.make('Note map', { nodeData: { id: 'r', topic: 'Root', children: [{ id: 'a', topic: 'Alpha', note: NOTE, children: [] }, { id: 'o', topic: 'Old', note: 'plain line one\nplain line two', children: [] }, { id: 'e', topic: 'Empty', children: [] }] }, arrows: [], summaries: [], direction: 1 });
  let requests = 0;
  await page.route('https://evil.test/**', route => { requests += 1; return route.abort(); });
  await openView(page, touch);
  await (touch ? page.locator('.mm-row-open').first().tap() : page.locator('.mm-row-open').first().click());
  await page.locator('.me-tpc').nth(3).waitFor();
  await settled(page);
  const press = locator => (touch ? locator.tap() : locator.click());
  const savedNote = text => server.maps.get(map.id).data.nodeData.children.find(node => node.topic === text).note;
  const openNote = async name => {
    await press(topicEl(page, name));
    if (touch) await page.locator('#mm-more').tap(); else await page.keyboard.press('F4');
    if (touch) await page.locator('.mm-menu-item', { hasText: /^Note$/ }).tap();
    await page.locator('#mm-note').waitFor();
  };
  const blockCount = () => page.locator('.mm-block').count();

  // The tooltip shows the start of the note as plain text; the topic has the mark.
  const tip = await topicEl(page, 'Alpha').getAttribute('title');
  check(tip.startsWith('Plan\nIntro with bold and a site.') && !tip.includes('**') && !tip.includes('#'), `the tooltip is plain text: ${tip}`);
  check(await page.locator('.mm-canvas .me-tpc[data-note="1"]').count() === 2, 'two topics have the note mark');

  // The dialog opens with the note drawn: a heading, a paragraph with bold and a link, lists, a code block, a task list. Nothing from the note runs or loads.
  await openNote('Alpha');
  check(await page.locator('.mm-block-input').count() === 0, 'nothing is being edited at the start');
  check(await blockCount() === 8, `the note has eight blocks: ${await blockCount()}`);
  check(await page.locator('.mm-block h1', { hasText: 'Plan' }).count() === 1 && await page.locator('.mm-block strong', { hasText: 'bold' }).count() === 1, 'the heading and the bold text are drawn');
  const link = page.locator('.mm-block a[href="https://example.com/a"]');
  check(await link.count() === 1 && await link.getAttribute('target') === '_blank' && (await link.getAttribute('rel')).includes('noopener'), 'the link opens in a new tab with noopener');
  check(await page.locator('.mm-block ul li').count() === 4 && await page.locator('.mm-block pre code').count() === 1, 'the lists and the code block are drawn');
  check(await page.locator('.mm-block input[type="checkbox"]').count() === 2 && await page.locator('.mm-block input[type="checkbox"]:checked').count() === 1, 'the task list is drawn');
  check(await page.locator('.mm-note-body script, .mm-note-body img').count() === 0, 'no script and no picture in the dialog');
  check(await page.evaluate(() => window.pwned === undefined) && requests === 0, `nothing ran or loaded (${requests} remote requests)`);
  check((await page.locator('.mm-note-body').textContent()).includes('<script>window.pwned = 1</script>'), 'the HTML of the note is shown as text');

  // A tap on the list block turns that block into its source; the others stay drawn.
  await press(page.locator('.mm-block', { hasText: 'two' }).first());
  await page.locator('.mm-block-input').waitFor();
  check(await page.locator('.mm-block-input').count() === 1 && await blockCount() === 8, 'one block is a text box');
  check(await page.locator('.mm-block-input').inputValue() === '- one\n- two', 'the box holds the source of the list');
  if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, `${touch ? 'phone' : 'desktop'}-note.png`) });
  check(await page.locator('.mm-block h1').count() === 1 && await page.locator('.mm-block pre').count() === 1, 'the other blocks stay drawn');
  check(await page.evaluate(() => document.activeElement.classList.contains('mm-block-input')), 'the box has the focus');
  await page.keyboard.type('\n- three');
  // A press on another block draws this one again and edits the other; the click is not lost. (Away from the link at the end of the text: its own
  // click still only opens the link, checked above; this one is about the block gaining the edit.)
  if (touch) {
    const box = await page.locator('.mm-block', { hasText: 'Intro' }).boundingBox();
    await page.touchscreen.tap(box.x + 6, box.y + 6);
  } else {
    await page.locator('.mm-block', { hasText: 'Intro' }).click({ position: { x: 4, y: 4 } });
  }
  await page.waitForFunction(() => document.querySelector('.mm-block-input') && document.querySelector('.mm-block-input').value.startsWith('Intro'));
  check(await page.locator('.mm-block-input').inputValue() === 'Intro with **bold** and a [site](https://example.com/a).', 'the next block is being edited');
  check(await page.locator('.mm-block li', { hasText: 'three' }).count() === 1, 'the list is drawn again with the change');
  await page.keyboard.press('Escape');
  check(await page.locator('.mm-block-input').count() === 0 && await page.locator('#mm-note').count() === 1, 'Escape ends the edit of a block and keeps the dialog');

  // A blank line typed into a block makes two blocks; an emptied block goes away.
  await press(page.locator('.mm-block h1'));
  await page.locator('.mm-block-input').waitFor();
  await page.keyboard.press('End');
  await page.keyboard.type('\n\nSecond part');
  await page.keyboard.press('Escape');
  check(await blockCount() === 9 && await page.locator('.mm-block h1', { hasText: /^Plan$/ }).count() === 1, `the block was split in two: ${await blockCount()}`);
  await press(page.locator('.mm-block', { hasText: 'Second part' }));
  await page.locator('.mm-block-input').waitFor();
  await page.locator('.mm-block-input').selectText();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  check(await blockCount() === 8, `an emptied block goes away: ${await blockCount()}`);

  // Save (Mod+Enter) keeps the text: the changed list, the rest as it was.
  await page.keyboard.press('Control+Enter');
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  await waitSaved(page);
  const saved = savedNote('Alpha');
  check(saved === NOTE.replace('- one\n- two', '- one\n- two\n- three').replace(/\s+$/, ''), `the saved note: ${JSON.stringify(saved)}`);

  // An untouched note is saved as it was, to the byte, and a Cancel changes nothing.
  await openNote('Alpha');
  check(await page.locator('.mm-block li', { hasText: 'three' }).count() === 1 && await blockCount() === 8, 'the note comes back as it was saved');
  await press(page.locator('.mm-block pre'));
  await page.locator('.mm-block-input').waitFor();
  check((await page.locator('.mm-block-input').inputValue()).startsWith('```js\nconst a = 1;\n\nconst b = 2;'), 'a fenced code is one block, blank line inside included');
  await page.keyboard.type(' ');
  await page.keyboard.press('Backspace');
  await press(page.locator('.mm-dialog .mm-btn-primary'));
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  check(savedNote('Alpha') === saved, 'a note edited back to the same text is saved the same');
  const putsBefore = puts(server);
  await openNote('Alpha');
  await press(page.locator('.mm-dialog .mm-btn', { hasText: 'Cancel' }));
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  check(puts(server) === putsBefore && savedNote('Alpha') === saved, 'Cancel changes nothing');

  // An old plain-text note still shows (its line breaks too), and Save without a change stores nothing new.
  await openNote('Old');
  check(await blockCount() === 1 && (await page.locator('.mm-block').innerHTML()).includes('plain line one<br>plain line two'), `the plain note is shown: ${await page.locator('.mm-block').innerHTML()}`);
  await press(page.locator('.mm-dialog .mm-btn-primary'));
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  check(savedNote('Old') === 'plain line one\nplain line two', 'the plain note is unchanged');

  // An empty note opens with one empty block, being edited; a typed note is saved and marks the topic.
  await openNote('Empty');
  await page.locator('.mm-block-input').waitFor();
  check(await blockCount() === 1 && await page.evaluate(() => document.activeElement.classList.contains('mm-block-input')), 'an empty note opens in a text box');
  await page.keyboard.type('# New\n\n- [ ] item');
  await press(page.locator('.mm-dialog .mm-btn-primary'));
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  await waitSaved(page);
  check(savedNote('Empty') === '# New\n\n- [ ] item', `the new note is saved: ${JSON.stringify(savedNote('Empty'))}`);
  check(await page.locator('.mm-canvas .me-tpc[data-note="1"]').count() === 3, 'the topic has the mark');
  // The click under the last block adds a block at the end.
  await openNote('Empty');
  await press(page.locator('.mm-note-rest'));
  await page.locator('.mm-block-input').waitFor();
  await page.keyboard.type('after');
  await page.keyboard.press('Control+Enter');
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  await waitSaved(page);
  check(savedNote('Empty') === '# New\n\n- [ ] item\n\nafter', `a block added at the end: ${JSON.stringify(savedNote('Empty'))}`);

  // From the topic menu (a right click, or a long press on a phone: the menu is the same) the Note entry opens the same dialog.
  if (!touch) {
    await topicEl(page, 'Alpha').click({ button: 'right' });
    await page.locator('#mm-topic-note').click();
    await page.locator('#mm-note').waitFor();
    check(await blockCount() === 8, 'the topic menu opens the note');
    await page.keyboard.press('Escape');
    await page.locator('#mm-note').waitFor({ state: 'detached' });
  }
  // Keyboard: a focused block starts its edit with Enter.
  await openNote('Alpha');
  await page.locator('.mm-block:has(h1)').focus();
  await page.keyboard.press('Enter');
  await page.locator('.mm-block-input').waitFor();
  check((await page.locator('.mm-block-input').inputValue()) === '# Plan', 'Enter on a focused block edits it');
  if (touch) {
    // The box stays above the keyboard: the visible area is cut and the box is scrolled into it.
    await page.evaluate(() => window.setVisual(420));
    await page.waitForTimeout(100);
    const box = await page.locator('.mm-block-input').boundingBox();
    check(box.y + box.height <= 424, `the text box is above the keyboard: ${JSON.stringify(box)}`);
    check(await page.locator('.mm-dialog').evaluate(node => node.getBoundingClientRect().width) >= 389, 'the dialog fills a phone screen');
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('#mm-note').waitFor({ state: 'detached' });
  check(requests === 0, 'no remote request was made');
  await context.close();
}

const CASES = {
  async 'computer: lazy bundle, list and keyboard editing'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    check(server.control.bundleRequests === 0, 'the bundle is not loaded with the page');
    const before = await page.evaluate(() => window.sockets[0].sent.length);
    await openView(page, false);
    check(server.control.bundleRequests === 1, 'the bundle is loaded when the view opens');
    await createMap(page, false);
    check((await topics(page)).length === 1, 'a new map starts with a root topic');

    // Tab adds a subtopic and opens the editor on it; typing goes into it, not to the terminal.
    await page.keyboard.press('Tab');
    await newTopic(page, 'First');
    await page.keyboard.press('Enter');
    await newTopic(page, 'Second');
    await page.keyboard.press('Shift+Enter');
    await newTopic(page, 'Before Second');
    check(JSON.stringify(await topics(page)).includes('Before Second'), 'Shift+Enter adds a topic before');
    const list = await topics(page);
    check(list.indexOf('Before Second') === list.indexOf('Second') - 1, `Shift+Enter places it before: ${list}`);

    // Insert a parent, delete, undo.
    await page.keyboard.press(`${mod}+Enter`);
    await newTopic(page, 'Parent');
    await page.keyboard.press('Delete');
    check(!(await topics(page)).includes('Parent'), 'Delete removes the topic');
    await page.keyboard.press(`${mod}+z`);
    check((await topics(page)).includes('Parent'), 'undo brings it back');
    await page.keyboard.press(`${mod}+Shift+z`);
    check(!(await topics(page)).includes('Parent'), 'redo removes it again');
    await page.keyboard.press(`${mod}+z`);

    // Arrows move the selection on the screen.
    await page.keyboard.press('Home');
    check((await selected(page))[0] === 'Untitled map', 'Home goes to the central topic');
    await page.keyboard.press('ArrowRight');
    const afterRight = await selected(page);
    await page.keyboard.press('ArrowLeft');
    check((await selected(page))[0] !== afterRight[0], 'Left leaves the topic reached by Right');

    // The edit keys and text behaviour.
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('F2');
    check(await editing(page), 'F2 opens the editor');
    await page.keyboard.press('Escape');
    check(!(await editing(page)), 'Escape leaves the editor');
    await page.keyboard.press('Space');
    check(await editing(page), 'Space opens the editor');
    await page.keyboard.press('Escape');
    await page.keyboard.press('x');
    check(await editing(page), 'a character starts editing');
    await page.keyboard.type('yz');
    await page.keyboard.press('Enter');
    check((await topics(page)).includes('xyz'), `typing replaces the text: ${await topics(page)}`);

    // Enter during IME composition does not commit (isComposing, and keyCode 229 as Safari reports it).
    await page.keyboard.press('F2');
    await page.evaluate(() => {
      const box = document.querySelector('#input-box');
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, composed: true, isComposing: true }));
    });
    check(await editing(page), 'Enter with isComposing does not commit');
    await page.evaluate(() => {
      const box = document.querySelector('#input-box');
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, which: 229, bubbles: true, cancelable: true, composed: true }));
    });
    check(await editing(page), 'Enter with keyCode 229 does not commit');
    await page.keyboard.press('Escape');

    // Collapse a branch (the central topic has no fold, as in XMind), zoom, fit.
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Tab');
    await newTopic(page, 'Leaf');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press(`${mod}+/`);
    check(!(await topics(page)).includes('Leaf'), `Mod+/ folds the branch: ${await topics(page)}`);
    await page.keyboard.press(`${mod}+/`);
    check((await topics(page)).includes('Leaf'), 'and unfolds it');
    await page.keyboard.press('Home');
    const scale = () => page.evaluate(() => { const m = document.querySelector('.mm-canvas .map-canvas').style.transform.match(/scale\(([^)]+)\)/); return m ? Number(m[1]) : 1; });
    const zoom0 = await scale();
    await page.keyboard.press(`${mod}+=`);
    check((await scale()) > zoom0, 'zoom in');
    await page.keyboard.press(`${mod}+-`);
    await page.keyboard.press(`${mod}+-`);
    check((await scale()) < zoom0 + 0.0001, 'zoom out');
    await page.keyboard.press(`${mod}+0`);
    check(Math.abs((await scale()) - 1) < 0.001, 'Mod+0 is actual size');

    // Copy and paste of topics.
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    const beforePaste = (await topics(page)).length;
    await page.keyboard.press(`${mod}+c`);
    await page.keyboard.press(`${mod}+v`);
    await page.waitForFunction(count => document.querySelectorAll('.mm-canvas .me-tpc').length > count, beforePaste);

    // The terminal received none of those keys, and Mod+K did not open the search.
    const after = await page.evaluate(() => window.sockets[0].sent.length);
    check(after === before, `no key reached the terminal (${before} -> ${after})`);
    await page.keyboard.press(`${mod}+k`);
    check(await page.evaluate(() => document.activeElement.id !== 'h5-task-search-input'), 'Mod+K does not open the search');
    await page.keyboard.press('Control+k');
    check((await page.evaluate(() => window.sockets[0].sent.length)) === before, 'no key reached the terminal after Ctrl+K');

    check(await page.evaluate(() => window.sockets[0].readyState === 1), 'the terminal socket stays open');
    if (SHOT_DIR) { await page.keyboard.press(`${mod}+9`); await page.waitForTimeout(150); await page.screenshot({ path: path.join(SHOT_DIR, 'desktop.png') }); }

    // Autosave: the save settles, the data reaches the mock, and the sends are one at a time.
    await waitSaved(page);
    const saved = [...server.maps.values()][0];
    check(JSON.stringify(saved.data).includes('First'), 'the map reaches the service');
    check(server.control.maxInflight === 1, 'one save at a time');

    // Escape in the editor goes back to the list, and from the list closes the view.
    await page.keyboard.press('Escape');
    await page.locator('.mm-row-open').first().waitFor();
    check(await page.evaluate(() => document.querySelectorAll('.mm-row').length === 1), 'Escape returns to the list');
    await page.keyboard.press('Escape');
    await page.locator('#h5-mindmap').waitFor({ state: 'hidden' });
    await context.close();
  },

  // The wide layout's layer size and position ("The layers" in docs/design/page-navigation.md): at most 88% of the window high (ending at the
  // same bottom edge as Settings, Prototypes and Learn), the full width right of the rail (no 840px cap, unlike those other layers, the user's
  // decision 2026-12-16), and refitted on a plain window resize, not only on `visualViewport`'s own `resize` (the user's report, 2026-12-16: a
  // window made smaller after the layer opened left `--h5-map-height` at its old, larger value because only `visualViewport.resize` was heard).
  async 'computer: the layer is at most 88% high and the full width right of the rail, and refits on a plain window resize'(browser) {
    const { context, page } = await openPage(browser, { touch: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openView(page, false);
    await createMap(page, false); // an open map shows the bottom toolbar (.mm-bar), as in the user's report
    const read = () => page.evaluate(() => {
      const rect = document.getElementById('h5-mindmap').getBoundingClientRect();
      const bar = document.querySelector('.mm-bar').getBoundingClientRect();
      const nav = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--h5-nav-width')) || 0;
      return { rect, bar, innerWidth: window.innerWidth, innerHeight: window.innerHeight, nav };
    });
    let g = await read();
    check(g.nav === 72, `the rail is 72px wide: ${g.nav}`);
    check(g.rect.left === g.nav, `the layer starts right of the rail: ${JSON.stringify(g.rect)}`);
    check(g.rect.right === g.innerWidth, `the layer reaches the window's right edge: ${JSON.stringify(g.rect)}, window ${g.innerWidth}`);
    check(g.rect.width === g.innerWidth - g.nav, `the layer fills the rest of the width, no 840px cap: ${JSON.stringify(g)}`);
    let expected = Math.round(g.innerHeight * 0.88);
    check(g.rect.height === expected, `the layer is at most 88% of the window high: ${g.rect.height} of ${g.innerHeight} (expected ${expected})`);
    check(g.bar.bottom === g.rect.bottom, `the toolbar ends at the layer's own bottom edge: ${JSON.stringify({ bar: g.bar, rect: g.rect })}`);

    await page.setViewportSize({ width: 1440, height: 760 });
    await page.waitForTimeout(150); // the plain `resize` listener added for this (h5.js `openMindmaps`), not only `visualViewport`'s
    g = await read();
    expected = Math.round(g.innerHeight * 0.88);
    check(g.rect.height === expected, `the layer refits after a plain window resize: ${g.rect.height} of ${g.innerHeight} (expected ${expected})`);
    check(g.rect.width === g.innerWidth - g.nav, `the width still fills the rest after the resize: ${JSON.stringify(g)}`);
    await context.close();
  },

  async 'computer: any stored map opens as a tree to the right, and opening does not save it'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const stored = [['Both sides', 2], ['Left only', 0], ['Right only', 1], ['Bad direction', 'sideways'], ['No direction', undefined]];
    for (const [title, direction] of stored) server.make(title, bothSidesMap(direction));
    await openView(page, false);
    for (const [title] of stored) {
      await page.locator('.mm-row-open', { hasText: title }).click();
      await page.locator('.me-tpc').nth(6).waitFor();
      await checkAllRight(page, title);
      await checkAllVisible(page, title);
      await page.waitForTimeout(1300); // longer than the autosave delay
      check(puts(server) === 0, `${title}: opening sends no save (${puts(server)})`);
      check((await page.locator('.mm-status').getAttribute('data-state')) === 'saved', `${title}: the status stays saved`);
      await page.locator('#mm-back').click();
      await page.locator('.mm-row').first().waitFor();
    }
    check([...server.maps.values()].every(map => map.revision === 1), 'no revision was raised');
    await context.close();
  },

  async 'computer: Mind maps reopens the map left open, at its zoom and position; Fit the first time; the list when it was left or is gone'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    server.make('Other', bothSidesMap(1));
    const box = server.make('Box', bothSidesMap(1));
    await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openMindmaps);
    const view = () => page.evaluate(() => { const m = document.querySelector('.mm-canvas .map-canvas').style.transform.match(/translate3d\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px, 0(?:px)?\) scale\(([^)]+)\)/); return m ? { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) } : null; });
    const near = (a, b) => a && b && Math.abs(a.x - b.x) < 1.5 && Math.abs(a.y - b.y) < 1.5 && Math.abs(a.s - b.s) < 0.001;
    const lastKey = () => page.evaluate(() => TAPageState.get('h5-mindmap-last'));
    await page.waitForFunction(() => window.TAPageState);
    await instanceKnown(page, server);
    await openView(page, false);
    check((await page.locator('.mm-row').count()) === 2 && (await page.locator('.me-tpc').count()) === 0, 'nothing was open before: the list');
    await page.locator('.mm-row-open', { hasText: 'Box' }).click();
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    const fitted = await view();
    check(await lastKey() === `inst-T|${box.id}`, `the open map is kept in the shared state as engine and map (${await lastKey()})`);
    await page.keyboard.press(`${mod}+=`);
    await page.keyboard.press(`${mod}+=`);
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 0);
    await page.evaluate(() => { const mind = document.querySelector('.mm-canvas .map-canvas'); const m = mind.style.transform.match(/translate3d\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px, 0(?:px)?\) scale\(([^)]+)\)/); mind.style.transform = `translate3d(${Number(m[1]) + 37}px, ${Number(m[2]) - 21}px, 0) scale(${m[3]})`; });
    const left = await view();
    check(left.s > fitted.s, 'zoomed in');
    // The view is closed with the map open (another destination): Mind maps comes back with the map, as it was left.
    await page.evaluate(() => window.H5UI.actions.closeMindmaps());
    await page.locator('#h5-mindmap').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    check(near(await view(), left), `reopened at its zoom and position ${JSON.stringify(left)}, got ${JSON.stringify(await view())}`);
    check((await page.locator('.mm-title').inputValue()) === 'Box', 'the map that was open last');
    // A reload comes back the same way (the position is kept in this browser).
    const asked = server.control.versionAsks;
    await page.reload();
    await page.waitForFunction(() => window.sockets.length > 0 && window.sockets[0].readyState === 1);
    await instanceKnown(page, server, asked);
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    check(near(await view(), left), `after a reload at its zoom and position, got ${JSON.stringify(await view())}`);
    // Fit stays a button: it fits, and the fit is not what the map opens at next time.
    await page.keyboard.press(`${mod}+9`);
    await settled(page);
    check(near(await view(), fitted), 'Fit fits the map');
    // Another map, never opened here, starts fitted.
    await page.keyboard.press('Escape');
    await page.locator('.mm-row-open').first().waitFor();
    check(await lastKey() === null || await lastKey() === '', 'left for the list on purpose: nothing is kept as the last map');
    await page.locator('.mm-row-open', { hasText: 'Other' }).click();
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    check(near(await view(), fitted), 'a map not opened before on this device starts at Fit');
    // Left for the list: Mind maps opens on the list.
    await page.keyboard.press('Escape');
    await page.locator('.mm-row-open').first().waitFor();
    await page.evaluate(() => window.H5UI.actions.closeMindmaps());
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
    await page.locator('.mm-row-open').first().waitFor();
    await page.waitForTimeout(500);
    check((await page.locator('.me-tpc').count()) === 0, 'left on the list: it opens on the list');
    // A map that is gone: the list as today.
    await page.locator('.mm-row-open', { hasText: 'Box' }).click();
    await page.locator('.me-tpc').nth(6).waitFor();
    await page.evaluate(() => window.H5UI.actions.closeMindmaps());
    server.maps.delete(box.id);
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
    await page.locator('.mm-row-open').first().waitFor();
    await page.waitForTimeout(500);
    check((await page.locator('.me-tpc').count()) === 0 && (await page.locator('.mm-row').count()) === 1, 'a deleted map falls back to the list');
    await context.close();
  },

  async 'computer: a drag on empty space selects topics; scroll, Space and a drag, or a right drag move the map'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    server.make('Box', bothSidesMap(1));
    await openView(page, false);
    await page.locator('.mm-row-open', { hasText: 'Box' }).click();
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    const total = await page.locator('.mm-canvas .me-tpc').count();
    const rootBox = () => page.evaluate(() => { const r = document.querySelector('.mm-canvas .me-root .me-tpc').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; });
    const canvas = await page.evaluate(() => { const r = document.querySelector('.mm-canvas').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
    // An empty point: the canvas corner, outside every topic.
    const empty = await page.evaluate(({ left, top }) => !document.elementFromPoint(left + 6, top + 6).closest('.me-tpc'), canvas);
    check(empty, 'the corner of the canvas is empty');
    const before = await rootBox();
    await page.mouse.move(canvas.left + 6, canvas.top + 6);
    await page.mouse.down();
    await page.mouse.move((canvas.left + canvas.right) / 2, (canvas.top + canvas.bottom) / 2, { steps: 6 });
    await page.mouse.move(canvas.right - 6, canvas.bottom - 6, { steps: 6 });
    const shown = await page.evaluate(() => { const a = [...document.querySelectorAll('.selection-area, [class*="selection-area"]')].find(el => el.getBoundingClientRect().width > 20); return a ? getComputedStyle(a).borderTopColor : null; });
    await page.mouse.up();
    const picked = (await selected(page)).length;
    check(picked === total, `a drag across the whole canvas selects every topic (${picked} of ${total})`);
    check(shown === 'rgb(144, 202, 249)', `the rectangle is drawn in the primary colour (${shown})`);
    check(JSON.stringify(await rootBox()) === JSON.stringify(before), 'a left drag on empty space does not move the map');
    // A click on empty space clears the selection.
    await page.mouse.click(canvas.left + 6, canvas.top + 6);
    await page.waitForTimeout(100);
    check((await selected(page)).length === 0, `a click on empty space clears the selection (${(await selected(page)).length})`);
    // A right drag moves the map and selects nothing.
    let at = await rootBox();
    await page.mouse.move(canvas.left + 6, canvas.top + 6);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(canvas.left + 106, canvas.top + 66, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    let now = await rootBox();
    check(now.x - at.x > 60 && now.y - at.y > 30, `a right drag moves the map (${JSON.stringify(at)} -> ${JSON.stringify(now)})`);
    check((await selected(page)).length === 0, 'a right drag selects nothing');
    // Space and a drag moves the map.
    at = now;
    await page.mouse.move(canvas.left + 6, canvas.top + 6);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(canvas.left + 86, canvas.top + 46, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    now = await rootBox();
    check(now.x - at.x > 40 && now.y - at.y > 20, `Space and a drag moves the map (${JSON.stringify(at)} -> ${JSON.stringify(now)})`);
    check((await selected(page)).length === 0, 'Space and a drag selects nothing');
    // With a topic selected, Space and a drag still moves the map and does not open the editor (Space alone edits, on its release).
    await topicEl(page, 'Right one').click();
    await page.waitForTimeout(450);
    at = await rootBox();
    await page.mouse.move(canvas.left + 6, canvas.top + 6);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(canvas.left + 66, canvas.top + 36, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    now = await rootBox();
    check(now.x - at.x > 30 && !(await editing(page)), `with a topic selected, Space and a drag moves the map and does not edit (${JSON.stringify(at)} -> ${JSON.stringify(now)})`);
    await page.keyboard.press('Space');
    check(await editing(page), 'Space alone still edits the selected topic');
    await page.keyboard.press('Escape');
    // A scroll (the wheel or two fingers on a trackpad) moves the map.
    at = now;
    await page.mouse.move((canvas.left + canvas.right) / 2, (canvas.top + canvas.bottom) / 2);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(100);
    now = await rootBox();
    check(at.y - now.y > 40, `a scroll moves the map (${JSON.stringify(at)} -> ${JSON.stringify(now)})`);
    check(puts(server) === 0, `selecting and moving the map save nothing (${puts(server)})`);
    await context.close();
  },

  async 'computer: every way of adding or moving a topic stays on the right'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const map = server.make('Both sides', bothSidesMap(2));
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').nth(6).waitFor();

    // The layout switch is gone from the menu, and the library's own layout keys do nothing.
    await page.locator('#mm-more').click();
    const menu = await page.locator('.mm-menu').textContent();
    check(!/layout|both sides|logic chart/i.test(menu), `the menu has no layout item: ${menu}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Home');
    for (const key of ['ArrowUp', 'ArrowLeft']) await page.keyboard.press(`${mod}+${key}`);
    await checkAllRight(page, 'the old layout keys');

    await page.keyboard.press('Home');
    await page.keyboard.press('Tab');
    await newTopic(page, 'From root');
    await checkAllRight(page, 'add subtopic on the root');
    await page.keyboard.press('Enter');
    await newTopic(page, 'After');
    await checkAllRight(page, 'add topic after');
    await page.keyboard.press('Shift+Enter');
    await newTopic(page, 'Before');
    await checkAllRight(page, 'add topic before');
    await page.keyboard.press(`${mod}+Enter`);
    await newTopic(page, 'New parent');
    await checkAllRight(page, 'add parent topic');

    // Copy and paste, then cut and paste, onto the root.
    await topicEl(page, 'Left two').click();
    let count = (await topics(page)).length;
    await page.keyboard.press(`${mod}+c`);
    await page.keyboard.press('Home');
    await page.keyboard.press(`${mod}+v`);
    await page.waitForFunction(n => document.querySelectorAll('.mm-canvas .me-tpc').length > n, count);
    await checkAllRight(page, 'copy and paste on the root');
    await topicEl(page, 'No side').click();
    count = (await topics(page)).length;
    await page.keyboard.press(`${mod}+x`);
    await page.waitForFunction(n => document.querySelectorAll('.mm-canvas .me-tpc').length < n, count);
    await page.keyboard.press('Home');
    await page.keyboard.press(`${mod}+v`);
    await page.waitForFunction(n => document.querySelectorAll('.mm-canvas .me-tpc').length === n, count);
    await checkAllRight(page, 'cut and paste on the root');

    // Undo and redo all the way through those edits.
    for (let i = 0; i < 8; i += 1) { await page.keyboard.press(`${mod}+z`); await checkAllRight(page, `undo ${i + 1}`); }
    for (let i = 0; i < 8; i += 1) { await page.keyboard.press(`${mod}+Shift+z`); await checkAllRight(page, `redo ${i + 1}`); }

    // Drag by mouse. The library refuses a drop on the root; a deep topic becomes first level next to a first-level topic, and first-level topics change places.
    await page.keyboard.press(`${mod}+9`); // the map has outgrown the canvas by now
    await mouseDrag(page, 'Other leaf', 'Root');
    await page.waitForTimeout(100);
    check(await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .rhs > .me-wrapper > .me-parent > .me-tpc')].every(el => el.textContent !== 'Other leaf')), 'a mouse drop on the root changes nothing');
    await checkAllRight(page, 'a mouse drop on the root');
    await page.keyboard.press(`${mod}+9`); // selecting a topic scrolls the canvas: the drop target must be on the screen
    await settled(page);
    await mouseDrag(page, 'Left leaf', 'After', b => b.top + b.height + 6);
    await page.waitForFunction(() => [...document.querySelectorAll('.mm-canvas .rhs > .me-wrapper > .me-parent > .me-tpc')].some(el => el.textContent === 'Left leaf'));
    await checkAllRight(page, 'a topic dragged to first level');
    await page.keyboard.press(`${mod}+9`);
    await mouseDrag(page, 'Right one', 'Left one', b => b.top - 6);
    await page.waitForFunction(() => { const list = [...document.querySelectorAll('.mm-canvas .rhs > .me-wrapper > .me-parent > .me-tpc')].map(el => el.textContent); return list.indexOf('Right one') !== -1 && list.indexOf('Right one') < list.indexOf('Left one'); });
    await checkAllRight(page, 'a first-level topic dragged before another');
    await page.keyboard.press(`${mod}+z`);
    await checkAllRight(page, 'undo of a drag');
    await page.keyboard.press(`${mod}+Shift+z`);
    await checkAllRight(page, 'redo of a drag');

    // The first edit rewrites the map, and what is stored has one layout and no side on any topic.
    await waitSaved(page);
    const saved = server.maps.get(map.id);
    check(saved.revision > 1, 'an edit saves the map');
    check(saved.data.direction === 1, `the stored layout is right only: ${saved.data.direction}`);
    check(sidesIn(saved.data).length === 0, `no topic keeps a side: ${sidesIn(saved.data)}`);
    await context.close();
  },

  async 'computer: arrow keys walk the tree'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const wide = 'A very long first level topic that is much wider than its neighbours';
    server.make('Walk', { nodeData: { id: 'r', topic: 'Root', children: [
      { id: 'a', topic: 'Up', children: Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, topic: `Child ${i}`, children: [] })) },
      { id: 'b', topic: wide, children: [{ id: 'b1', topic: 'Only child', children: [] }] },
      { id: 'c', topic: 'Down', children: [] },
    ] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').nth(13).waitFor();
    const at = async (key, expected) => { await page.keyboard.press(key); check((await selected(page))[0] === expected, `${key} goes to ${expected}, not ${await selected(page)}`); };
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    check(['Up', wide, 'Down'].includes((await selected(page))[0]), `Right from the root goes to a child: ${await selected(page)}`);
    await topicEl(page, wide).click();
    await at('ArrowRight', 'Only child');
    await at('ArrowRight', 'Only child'); // a topic with no children has nothing to its right in the tree
    await at('ArrowLeft', wide);
    await at('ArrowUp', 'Up');
    await at('ArrowDown', wide);
    await at('ArrowDown', 'Down');
    await at('ArrowLeft', 'Root');
    await at('ArrowLeft', 'Root'); // nothing is left of the root
    // Left is the parent even when a topic of another branch is nearer on the screen.
    await topicEl(page, 'Child 0').click();
    await at('ArrowLeft', 'Up');
    await context.close();
  },

  async 'computer: Fit and Actual size keep a one-sided map in view'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    server.make('Tall map', manyBranches(30, 5));
    server.make('Wide map', { nodeData: { id: 'r', topic: 'Central topic', children: [(function chain(i) { return { id: `c${i}`, topic: `A long topic at level ${i} of the chain`, children: i < 12 ? [chain(i + 1)] : [] }; })(0)] }, arrows: [], summaries: [], direction: 1 });
    server.make('Small map', bothSidesMap(2));
    await openView(page, false);
    for (const title of ['Tall map', 'Wide map', 'Small map']) {
      await page.locator('.mm-row-open', { hasText: title }).click();
      await page.locator('.me-tpc').nth(4).waitFor();
      await checkAllRight(page, `${title} opened`);
      await checkAllVisible(page, `${title} opened`);
      if (SHOT_DIR && title !== 'Wide map') await page.screenshot({ path: path.join(SHOT_DIR, `desktop-${title.split(' ')[0].toLowerCase()}.png`) });
      await page.keyboard.press(`${mod}+0`);
      const g = await geometry(page);
      check(inside(g.root, g.canvas), `${title}: the root stays in view at actual size: ${JSON.stringify({ root: g.root, canvas: g.canvas })}`);
      await page.keyboard.press(`${mod}+9`);
      await checkAllVisible(page, `${title} after Fit`);
      await page.locator('#mm-back').click();
      await page.locator('.mm-row').first().waitFor();
    }
    check(puts(server) === 0, 'zooming and fitting do not save');
    await context.close();
  },

  async 'computer: list actions'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    server.make('One', null);
    server.make('Two', null);
    await openView(page, false);
    await page.locator('.mm-row').nth(1).waitFor();
    // Rename
    await page.locator('.mm-row', { hasText: 'Two' }).locator('[aria-label="Rename"]').click();
    await page.locator('.mm-dialog input').fill('Renamed');
    await page.keyboard.press('Enter');
    await page.locator('.mm-row', { hasText: 'Renamed' }).waitFor();
    // Delete needs a confirmation
    await page.locator('.mm-row', { hasText: 'One' }).locator('[aria-label="Delete"]').click();
    await page.locator('.mm-dialog', { hasText: 'Delete this map' }).waitFor();
    await page.locator('.mm-dialog .mm-btn').first().click(); // Cancel
    check(await page.locator('.mm-row', { hasText: 'One' }).count() === 1, 'Cancel keeps the map');
    await page.locator('.mm-row', { hasText: 'One' }).locator('[aria-label="Delete"]').click();
    await page.locator('.mm-dialog .mm-btn-danger').click();
    await page.locator('.mm-row', { hasText: 'One' }).waitFor({ state: 'detached' });
    check(server.maps.size === 1, 'the map is deleted on the service');
    await context.close();
  },

  async 'computer: conflict, retry and draft'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const mapA = server.make('Conflict map', { nodeData: { id: 'r', topic: 'Root', children: [{ id: 'c', topic: 'A', children: [] }] }, arrows: [], summaries: [], direction: 2 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').nth(1).waitFor();

    // A failed request does not lose the edit; the status says so and a retry succeeds without a new edit.
    server.control.failPut = 2;
    await page.keyboard.press('Home');
    await page.keyboard.press('Tab');
    await newTopic(page, 'After outage');
    await page.locator('.mm-status[data-state="retrying"]').waitFor({ timeout: 8000 });
    check(/retrying/.test(await status(page)), 'the status says it is retrying');
    await page.locator('.mm-status[data-state="saved"]').waitFor({ timeout: 15000 });
    check(JSON.stringify(server.maps.get(mapA.id).data).includes('After outage'), 'the edit made during the outage reached the service');

    // Conflict: the stale save is not overwritten; the person chooses.
    server.control.conflictNext = true;
    await page.keyboard.press('Tab');
    await newTopic(page, 'Lost update');
    await page.locator('.mm-dialog', { hasText: 'changed elsewhere' }).waitFor({ timeout: 8000 });
    check(await page.locator('.mm-status[data-state="conflict"]').count() === 1, 'the status shows the conflict');
    const stored = JSON.stringify(server.maps.get(mapA.id).data);
    check(!stored.includes('Lost update'), 'the conflicting save did not overwrite the map');
    await page.locator('.mm-dialog .mm-btn-primary').click();
    await page.waitForFunction(() => document.querySelector('.mm-title') && /copy/.test(document.querySelector('.mm-title').value));
    check(server.maps.size === 2, 'a new copy was created');
    check(JSON.stringify([...server.maps.values()][1].data).includes('Lost update'), 'the copy has the edits');
    await context.close();
  },

  async 'computer: a save whose answer was lost is not called a conflict'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const map = server.make('Lost answer', { nodeData: { id: 'r', topic: 'Root', children: [] }, arrows: [], summaries: [], direction: 2 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').first().waitFor();
    await page.keyboard.press('Home');
    await page.keyboard.press('Tab');
    await newTopic(page, 'Kept');
    await waitSaved(page);
    // The next save lands on the service but its answer does not come back: the retry then gets 409 with data identical to what was sent.
    let lost = false;
    await page.route(`${ORIGIN}/api/mindmaps/${map.id}`, async route => {
      if (route.request().method() === 'PUT' && !lost) {
        lost = true;
        const body = JSON.parse(route.request().postData());
        const stored = server.maps.get(map.id);
        stored.revision += 1;
        stored.title = body.title;
        stored.data = body.data;
        return route.abort('failed');
      }
      return route.fallback();
    });
    await page.keyboard.press('Tab');
    await newTopic(page, 'Answer lost');
    await page.waitForFunction(() => document.querySelector('.mm-status').dataset.state === 'saved', null, { timeout: 15000 });
    check(await page.locator('.mm-dialog').count() === 0, 'no conflict dialog');
    await context.close();
  },

  async 'computer: unsaved edits survive a reload as a draft'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const map = server.make('Draft map', { nodeData: { id: 'r', topic: 'Root', children: [] }, arrows: [], summaries: [], direction: 2 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').first().waitFor();
    server.control.failPut = 1000;
    await page.keyboard.press('Home');
    await page.keyboard.press('Tab');
    await newTopic(page, 'Only in the draft');
    await page.waitForFunction(id => Boolean(localStorage.getItem(`h5-mindmap-draft:${id}`)), map.id);
    const asked = server.control.versionAsks;
    await page.reload();
    server.control.failPut = 0;
    await page.waitForFunction(() => window.sockets.length > 0);
    await instanceKnown(page, server, asked);
    await openView(page, false); // Mind maps reopens the map that was open (with its draft): no row to press
    await page.locator('.me-tpc', { hasText: 'Only in the draft' }).waitFor({ timeout: 8000 });
    await waitSaved(page);
    check(JSON.stringify(server.maps.get(map.id).data).includes('Only in the draft'), 'the restored draft is saved');
    check(await page.evaluate(id => localStorage.getItem(`h5-mindmap-draft:${id}`), map.id) === null, 'the draft is gone after the save');
    await context.close();
  },

  async 'computer: back button goes from the editor to the list, then closes'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    server.make('Back map', { nodeData: { id: 'r', topic: 'Root', children: [] }, arrows: [], summaries: [], direction: 2 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').first().waitFor();
    await page.waitForFunction(() => history.state && history.state.h5Layer >= 2);
    await page.goBack();
    await page.locator('.mm-row').first().waitFor();
    check(await page.locator('.mm-editor').isHidden(), 'the back press leaves the editor');
    await page.goBack();
    await page.locator('#h5-mindmap').waitFor({ state: 'hidden' });
    check(page.url().startsWith(`${ORIGIN}/h5`), 'the page did not navigate away');
    await context.close();
  },

  async 'computer: import and export round trip'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const { unzipSync, strFromU8, zipSync, strToU8 } = await import('fflate');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindmap-test-'));
    try {
      await openView(page, false);
      // A real zip with the current format.
      const sheet = [{ id: 's', class: 'sheet', title: 'Sheet', rootTopic: { id: 'r', class: 'topic', title: 'Imported root', structureClass: 'org.xmind.ui.logic.right', children: { attached: [{ id: 'a', title: 'Child \u4e2d\u6587', notes: { plain: { content: 'My note' } }, labels: ['one'], href: 'https://example.com/', markers: [{ markerId: 'priority-1' }] }, { id: 'b', title: 'Bad link', href: 'javascript:alert(1)' }] } }, relationships: [{ id: 'x', end1Id: 'a', end2Id: 'b', title: 'rel <b>' }] }];
      const file = path.join(dir, 'Workbook.xmind');
      fs.writeFileSync(file, zipSync({ 'content.json': strToU8(JSON.stringify(sheet)), 'metadata.json': strToU8('{}'), 'manifest.json': strToU8('{"file-entries":{}}') }));
      const notXmind = path.join(dir, 'not.xmind');
      fs.writeFileSync(notXmind, 'hello');

      await page.locator('.mm-file').setInputFiles(notXmind);
      await page.waitForFunction(() => /not a \.xmind/.test(document.body.textContent));
      check(server.maps.size === 0, 'a file that is not a zip creates nothing');

      await page.locator('.mm-file').setInputFiles(file);
      await page.locator('.me-tpc', { hasText: 'Imported root' }).waitFor();
      const list = await topics(page);
      check(list.includes('Imported root') && list.some(text => text.includes('Child \u4e2d\u6587')), `the topics are kept: ${list}`);
      check(await page.locator('.mm-canvas .tags span', { hasText: 'one' }).count() === 1, 'labels are shown');
      check(await page.locator('.mm-canvas .me-tpc[data-note="1"]').count() === 1, 'the note is marked');
      check(await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .hyper-link')].every(a => a.href.startsWith('https:'))), 'only the safe link is kept');
      check(await page.locator('.mm-canvas .me-tpc b, .mm-canvas .svg-label b').count() === 0, 'an HTML label stays text');
      check(await page.locator('.mm-canvas .svg-label', { hasText: 'rel <b>' }).count() === 1, 'the relationship label is shown as written');

      // Export it again and look inside the file.
      const download = page.waitForEvent('download');
      await page.locator('#mm-export').click();
      await page.locator('#mm-export-xmind').click();
      const saved = await (await download).path();
      const entries = unzipSync(new Uint8Array(fs.readFileSync(saved)));
      for (const name of ['content.json', 'metadata.json', 'manifest.json']) check(entries[name], `the export has ${name}`);
      const content = JSON.parse(strFromU8(entries['content.json']));
      const exportRoot = content[0].rootTopic;
      check(content[0].class === 'sheet' && exportRoot.class === 'topic' && exportRoot.title === 'Imported root', 'the workbook has the format of content.json');
      check(exportRoot.structureClass === 'org.xmind.ui.logic.right', 'the export is a right-side tree');
      const child = exportRoot.children.attached.find(topic => topic.title === 'Child \u4e2d\u6587');
      check(child && child.notes.plain.content === 'My note' && child.labels[0] === 'one' && child.href === 'https://example.com/' && child.markers[0].markerId === 'priority-1', `the topic details survive: ${JSON.stringify(child)}`);
      check(content[0].relationships && content[0].relationships.length === 1, 'the relationship survives');

      // Whatever structure the file has, it opens to the right and exports as a right-side tree.
      await page.locator('#mm-back').click();
      await page.locator('.mm-row').first().waitFor();
      for (const structureClass of ['org.xmind.ui.map.unbalanced', 'org.xmind.ui.logic.left', 'org.xmind.ui.fishbone.leftHeaded', undefined]) {
        const other = [{ id: 's', class: 'sheet', title: 'Sheet', rootTopic: { id: 'r', class: 'topic', title: 'Other root', ...(structureClass ? { structureClass } : {}), children: { attached: ['One', 'Two', 'Three', 'Four'].map(title => ({ id: title, title, children: { attached: [{ id: `${title}x`, title: `${title} leaf` }] } })) } } }];
        const otherFile = path.join(dir, 'Other.xmind');
        fs.writeFileSync(otherFile, zipSync({ 'content.json': strToU8(JSON.stringify(other)), 'metadata.json': strToU8('{}'), 'manifest.json': strToU8('{}') }));
        await page.locator('.mm-file').setInputFiles(otherFile);
        await page.locator('.me-tpc', { hasText: 'Four leaf' }).waitFor();
        await checkAllRight(page, `an import with ${structureClass}`);
        await checkAllVisible(page, `an import with ${structureClass}`);
        check(!/not imported/.test(await page.evaluate(() => document.body.textContent)), `no loss is claimed for ${structureClass}`);
        const created = [...server.maps.values()].at(-1);
        check(created.data.direction === 1 && sidesIn(created.data).length === 0, 'the imported map is stored as a right-side tree');
        const exported = page.waitForEvent('download');
        await page.locator('#mm-export').click();
        await page.locator('#mm-export-xmind').click();
        const bytes = fs.readFileSync(await (await exported).path());
        check(JSON.parse(strFromU8(unzipSync(new Uint8Array(bytes))['content.json']))[0].rootTopic.structureClass === 'org.xmind.ui.logic.right', 'the export is a right-side tree');
        await page.locator('#mm-back').click();
        await page.locator('.mm-row').first().waitFor();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    await context.close();
  },

  async 'computer: the topic menu on a right click: path, copies of the branch and downloads'(browser) {
    const { unzipSync, strFromU8 } = await import('fflate');
    const { context, page, server } = await openPage(browser, { touch: false });
    server.make('Menu map', { nodeData: { id: 'r', topic: 'Root', children: [{ id: 'a', topic: 'Chapter 1', children: [{ id: 'a1', topic: 'Section **1.1**', children: [{ id: 'a1x', topic: 'Point', children: [] }] }, { id: 'a2', topic: 'Section 1.2', children: [] }] }, { id: 'b', topic: 'Chapter 2', children: [] }] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').nth(4).waitFor();
    await settled(page);
    // The page is not a secure context here, so the copy goes through the copy command: record what it copies.
    await page.evaluate(() => { window.copied = []; document.execCommand = () => { window.copied.push(document.activeElement.value); return true; }; });
    const copied = () => page.evaluate(() => window.copied);

    // A right click on a topic selects it and opens its menu; the system's menu does not.
    await topicEl(page, 'Section 1.2').click({ button: 'right' });
    await page.locator('#mm-topic-copy-path').waitFor();
    check((await selected(page)).join() === 'Section 1.2', `the topic is selected: ${await selected(page)}`);
    const ids = await page.evaluate(() => [...document.querySelectorAll('.mm-popmenu .mm-menu-item')].map(item => item.id));
    check(JSON.stringify(ids) === JSON.stringify(['mm-topic-note', 'mm-topic-copy-path', 'mm-topic-copy-md', 'mm-topic-copy-txt', 'mm-topic-export-xmind', 'mm-topic-export-md', 'mm-topic-export-opml', 'mm-topic-export-mm', 'mm-topic-export-txt']), `the menu items: ${ids}`);
    await page.locator('#mm-topic-copy-path').click();
    await page.locator('#mm-topic-copy-path').waitFor({ state: 'detached' });
    check(JSON.stringify(await copied()) === JSON.stringify(['Root/Chapter 1/Section 1.2']), `Copy path: ${JSON.stringify(await copied())}`);

    // The path is the text as shown, from the root.
    await topicEl(page, 'Section 1.1').click({ button: 'right' });
    await page.locator('#mm-topic-copy-path').click();
    check((await copied()).at(-1) === 'Root/Chapter 1/Section 1.1', `the path leaves the markdown marks out: ${(await copied()).at(-1)}`);
    await topicEl(page, 'Root').click({ button: 'right' });
    await page.locator('#mm-topic-copy-path').click();
    check((await copied()).at(-1) === 'Root', `the path of the root: ${(await copied()).at(-1)}`);

    // The branch as Markdown and as outline text.
    await topicEl(page, 'Chapter 1').click({ button: 'right' });
    await page.locator('#mm-topic-copy-txt').click();
    check((await copied()).at(-1) === 'Chapter 1\n\tSection **1.1**\n\t\tPoint\n\tSection 1.2', `outline text of the branch: ${JSON.stringify((await copied()).at(-1))}`);
    await topicEl(page, 'Chapter 1').click({ button: 'right' });
    await page.locator('#mm-topic-copy-md').click();
    const md = (await copied()).at(-1);
    check(md.startsWith('# Chapter 1') && md.includes('Point') && !md.includes('Chapter 2') && !md.includes('Root'), `Markdown of the branch: ${JSON.stringify(md)}`);

    // A download is the branch as a map of its own, named after the topic.
    await topicEl(page, 'Chapter 1').click({ button: 'right' });
    const download = page.waitForEvent('download');
    await page.locator('#mm-topic-export-txt').click();
    const file = await download;
    check(file.suggestedFilename() === 'Chapter 1.txt', `the file name: ${file.suggestedFilename()}`);
    check(fs.readFileSync(await file.path(), 'utf8') === 'Chapter 1\n\tSection **1.1**\n\t\tPoint\n\tSection 1.2', 'the file holds the branch only');
    await topicEl(page, 'Chapter 2').click({ button: 'right' });
    const xmindDownload = page.waitForEvent('download');
    await page.locator('#mm-topic-export-xmind').click();
    const xmind = await xmindDownload;
    const content = JSON.parse(strFromU8(unzipSync(new Uint8Array(fs.readFileSync(await xmind.path())))['content.json']));
    check(xmind.suggestedFilename() === 'Chapter 2.xmind' && content[0].rootTopic.title === 'Chapter 2', `the .xmind of one topic: ${xmind.suggestedFilename()} ${content[0].rootTopic.title}`);

    // The whole-map Export menu is unchanged.
    await page.locator('#mm-export').click();
    check(await page.locator('#mm-export-xmind').count() === 1 && await page.locator('#mm-topic-copy-path').count() === 0, 'the Export menu still has the whole map');
    await page.keyboard.press('Escape');

    // A right drag that starts on a topic moves the map and opens no menu; a right click on empty space opens none either.
    const rootBox = async () => page.locator('.mm-canvas .me-root .me-tpc').boundingBox();
    const at = await rootBox();
    const start = await topicCenter(page, 'Chapter 2');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(start.x + 90, start.y + 50, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(200);
    const now = await rootBox();
    check(now.x - at.x > 50 && now.y - at.y > 20, `a right drag on a topic moves the map (${JSON.stringify(at)} -> ${JSON.stringify(now)})`);
    check(await page.locator('#mm-topic-copy-path').count() === 0, 'a right drag opens no menu');
    // A Ctrl+click is the multi-select of the library, not a menu (macOS sends contextmenu for it as well).
    await topicEl(page, 'Chapter 2').click();
    await topicEl(page, 'Chapter 1').click({ modifiers: ['Control'] });
    check((await selected(page)).length === 2 && await page.locator('#mm-topic-copy-path').count() === 0, `Ctrl+click selects two topics and opens no menu: ${await selected(page)}`);
    // A right click while a topic is edited keeps the system's menu for the text: no topic menu.
    await topicEl(page, 'Chapter 2').click();
    await page.keyboard.press('Enter');
    await page.locator('#input-box').waitFor();
    await page.locator('#input-box').click({ button: 'right' });
    check(await page.locator('#mm-topic-copy-path').count() === 0, 'no topic menu on the text being edited');
    await context.close();
  },

  async 'phone: the topic menu on a long press'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    server.make('Menu map', { nodeData: { id: 'r', topic: 'Root', children: [{ id: 'a', topic: 'Alpha', children: [{ id: 'a1', topic: 'Leaf', children: [] }] }, { id: 'b', topic: 'Beta', children: [] }] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, true);
    await page.locator('.mm-row-open').first().tap();
    await page.locator('.me-tpc').nth(3).waitFor();
    await settled(page);
    await page.evaluate(() => { window.copied = []; document.execCommand = () => { window.copied.push(document.activeElement.value); return true; }; });
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const menuOpen = () => page.locator('.mm-sheet #mm-topic-copy-path').count().then(n => n === 1);

    // A quick tap does not open the menu; it selects as before.
    let p = await topicCenter(page, 'Leaf');
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(700);
    check(!(await menuOpen()), 'a tap opens no menu');
    check((await selected(page)).join() === 'Leaf', `a tap selects: ${await selected(page)}`);

    // A finger that moves does not open it either (the topic is dragged).
    p = await topicCenter(page, 'Beta');
    await touch('touchStart', [p]);
    for (let i = 1; i <= 6; i += 1) await touch('touchMove', [{ x: p.x + i * 6, y: p.y + i * 6 }]);
    await page.waitForTimeout(700);
    await touch('touchEnd', []);
    check(!(await menuOpen()), 'a moving finger opens no menu');
    await page.waitForFunction(() => !document.querySelector('.mm-ghost'));
    await page.locator('#mm-action-fit').tap();
    await settled(page);

    // A finger held on a topic opens its menu as a sheet and selects the topic; lifting it afterwards edits and toggles nothing.
    p = await topicCenter(page, 'Alpha');
    await touch('touchStart', [p]);
    await page.locator('.mm-sheet #mm-topic-copy-path').waitFor({ timeout: 3000 });
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    check(await menuOpen(), 'the menu stays open after the finger is lifted');
    check((await selected(page)).join() === 'Alpha', `the held topic is selected: ${await selected(page)}`);
    check(!(await editing(page)), 'lifting the finger does not open the editor');
    check(await page.evaluate(() => document.querySelectorAll('.mm-sheet .mm-menu-item').length) === 9, 'the sheet has the nine entries');
    await page.locator('#mm-topic-copy-path').tap();
    await page.locator('.mm-sheet').waitFor({ state: 'detached' });
    check(JSON.stringify(await page.evaluate(() => window.copied)) === JSON.stringify(['Root/Alpha']), `Copy path: ${JSON.stringify(await page.evaluate(() => window.copied))}`);

    // The topic that is already selected: a long press still opens the menu and does not start editing.
    p = await topicCenter(page, 'Alpha');
    await touch('touchStart', [p]);
    await page.locator('.mm-sheet #mm-topic-copy-md').waitFor({ timeout: 3000 });
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    check(!(await editing(page)), 'a long press on the selected topic does not edit it');
    await page.keyboard.press('Escape');
    await context.close();
  },

  async 'phone: every touch way of adding or moving a topic stays on the right'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    const map = server.make('Touch sides', bothSidesMap(2));
    await openView(page, true);
    await page.locator('.mm-row-open').first().tap();
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    await checkAllRight(page, 'opened on a phone');
    await page.waitForTimeout(1300);
    check(puts(server) === 0 && server.maps.get(map.id).revision === 1, 'opening on a phone does not save');
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const drag = async (from, to) => {
      await touch('touchStart', [from]);
      for (let i = 1; i <= 10; i += 1) await touch('touchMove', [{ x: from.x + (to.x - from.x) * i / 10, y: from.y + (to.y - from.y) * i / 10 }]);
      await page.waitForFunction(() => document.querySelector('.mm-ghost'));
      await touch('touchEnd', []);
      await page.waitForFunction(() => !document.querySelector('.mm-ghost'));
      await settled(page);
    };
    const tapTopic = async text => { const p = await topicCenter(page, text); await page.touchscreen.tap(p.x, p.y); await page.waitForFunction(label => [...document.querySelectorAll('.me-tpc.selected')].some(el => el.textContent === label), text); };

    // The bar: subtopic on the root, topic after on a first-level topic.
    await tapTopic('Root');
    await page.locator('#mm-action-child').tap();
    await page.keyboard.type('Bar child');
    await page.keyboard.press('Enter');
    await checkAllRight(page, 'add subtopic from the bar');
    await page.locator('#mm-action-sibling').tap();
    await page.keyboard.type('Bar sibling');
    await page.keyboard.press('Enter');
    await checkAllRight(page, 'add topic after from the bar');
    await page.locator('#mm-action-fit').tap();
    await settled(page);

    // A finger drags a deep topic onto the root, then a first-level topic to just above another.
    await drag(await topicCenter(page, 'Left leaf'), await topicCenter(page, 'Root'));
    check(await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .rhs > .me-wrapper > .me-parent > .me-tpc')].some(el => el.textContent === 'Left leaf')), 'the topic is now first level, on the right');
    await checkAllRight(page, 'a finger drag onto the root');
    await page.locator('#mm-action-fit').tap();
    await settled(page);
    const target = await topicCenter(page, 'Left one');
    await drag(await topicCenter(page, 'Right one'), { x: target.x, y: target.top + 1 });
    const order = await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .rhs > .me-wrapper > .me-parent > .me-tpc')].map(el => el.textContent));
    check(order.indexOf('Right one') !== -1 && order.indexOf('Right one') < order.indexOf('Left one'), `the first-level topic moved up: ${order}`);
    await checkAllRight(page, 'a finger drag before another topic');
    await page.locator('#mm-action-undo').tap();
    await checkAllRight(page, 'undo of a finger drag');
    await page.locator('#mm-action-redo').tap();
    await checkAllRight(page, 'redo of a finger drag');

    await waitSaved(page);
    const saved = server.maps.get(map.id);
    check(saved.data.direction === 1 && sidesIn(saved.data).length === 0, `what is stored has no side: ${JSON.stringify(sidesIn(saved.data))}`);
    check(topicCount(saved.data) === 9, `no topic was lost: ${topicCount(saved.data)}`);
    await context.close();
  },

  async 'phone: Fit keeps a one-sided map in view'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    server.make('Tall map', manyBranches(30, 5));
    server.make('Wide map', { nodeData: { id: 'r', topic: 'Central topic', children: [(function chain(i) { return { id: `c${i}`, topic: `A long topic at level ${i} of the chain`, children: i < 12 ? [chain(i + 1)] : [] }; })(0)] }, arrows: [], summaries: [], direction: 1 });
    server.make('Small map', bothSidesMap(2));
    await openView(page, true);
    for (const title of ['Tall map', 'Wide map', 'Small map']) {
      await page.locator('.mm-row-open', { hasText: title }).tap();
      await page.locator('.me-tpc').nth(4).waitFor();
      await settled(page);
      await checkAllRight(page, `${title} opened`);
      await checkAllVisible(page, `${title} opened`);
      if (SHOT_DIR && title !== 'Wide map') await page.screenshot({ path: path.join(SHOT_DIR, `phone-${title.split(' ')[0].toLowerCase()}.png`) });
      await page.locator('#mm-action-fit').tap();
      await settled(page);
      await checkAllVisible(page, `${title} after Fit`);
      await page.locator('#mm-back').tap();
      await page.locator('.mm-row').first().waitFor();
    }
    await context.close();
  },

  async 'phone: open from the drawer, touch editing with the bar'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    const beforeSent = await page.evaluate(() => window.sockets[0].sent.length);
    check(server.control.bundleRequests === 0, 'the bundle is not loaded with the page');
    await openView(page, true);
    check(server.control.bundleRequests === 1, 'the bundle is loaded when the view opens');
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    await createMap(page, true);
    await settled(page);

    // The bar: 44px targets, fitted in the width, nothing to scroll sideways.
    const bar = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('.mm-bar .mm-icon')].map(button => button.getBoundingClientRect());
      return { sizes: buttons.map(r => [Math.round(r.width), Math.round(r.height)]), right: Math.max(...buttons.map(r => r.right)), page: document.documentElement.scrollWidth, width: window.innerWidth };
    });
    check(bar.sizes.every(([w, h]) => w >= 44 && h >= 44), `the buttons are at least 44px: ${bar.sizes}`);
    check(bar.right <= bar.width && bar.page <= bar.width, `no sideways overflow: ${JSON.stringify(bar)}`);
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.mm-canvas')).touchAction === 'none'), 'the canvas takes all gestures (touch-action: none)');

    // Select the root and add a child: the editor is focused at once, inside the tap, which is what raises the iOS keyboard.
    const center = async text => page.evaluate(label => { const el = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(n => n.textContent === label); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, text);
    let p = await center('Untitled map');
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForFunction(() => document.querySelectorAll('.mm-canvas .me-tpc.selected').length === 1);
    await page.locator('#mm-action-child').tap();
    check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'input-box'), 'the topic editor has the focus right after the tap');
    await page.keyboard.type('Phone child');
    await page.keyboard.press('Enter');
    check((await topics(page)).includes('Phone child'), 'the child was added');

    // Sibling, edit, delete from the bar.
    await page.locator('#mm-action-sibling').tap();
    check(await editing(page), 'add sibling opens the editor');
    await page.keyboard.type('Sibling');
    await page.keyboard.press('Enter');
    await page.locator('#mm-action-edit').tap();
    check(await editing(page), 'edit opens the editor');
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Enter');
    check((await topics(page)).some(text => text === 'Sibling!' || text.endsWith('!')), `the edit was kept: ${await topics(page)}`);
    await page.locator('#mm-action-delete').tap();
    check(!(await topics(page)).some(text => text.endsWith('!')), 'delete removes the topic');
    await page.locator('#mm-action-undo').tap();
    check((await topics(page)).some(text => text.endsWith('!')), 'undo restores it');
    await page.locator('#mm-action-redo').tap();
    await page.locator('#mm-action-undo').tap();

    // Tap on the selected topic edits; tap elsewhere ends it.
    await page.locator('#mm-action-fit').tap();
    await settled(page);
    p = await center('Phone child');
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForFunction(() => [...document.querySelectorAll('.me-tpc.selected')].some(el => el.textContent === 'Phone child'));
    await page.waitForTimeout(DOUBLE_TAP_GAP);
    p = await center('Phone child');
    await page.touchscreen.tap(p.x, p.y);
    await page.locator('#input-box').waitFor();
    check(await page.evaluate(() => document.activeElement.id === 'input-box'), 'tap on a selected topic edits');
    await page.touchscreen.tap(30, 300);
    await page.waitForFunction(() => !document.querySelector('#input-box'));

    // Collapse a topic that has children, from the bar, and expand it back.
    p = await center('Phone child');
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForFunction(() => [...document.querySelectorAll('.me-tpc.selected')].some(el => el.textContent === 'Phone child'));
    await page.locator('#mm-action-child').tap();
    await newTopic(page, 'Grandchild'); // waits for the editor to open and to close: a tap while it is open only ends the edit
    await settled(page);
    p = await center('Phone child');
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForFunction(() => [...document.querySelectorAll('.me-tpc.selected')].some(el => el.textContent === 'Phone child'));
    await page.waitForFunction(() => document.querySelector('#mm-action-fold') && !document.querySelector('#mm-action-fold').disabled);
    await page.locator('#mm-action-fold').tap();
    check(!(await topics(page)).includes('Grandchild'), 'collapse from the bar');
    await page.locator('#mm-action-fold').tap();
    check((await topics(page)).includes('Grandchild'), 'expand from the bar');
    await page.locator('#mm-action-fit').tap();

    // The on-screen keyboard: the view shortens to the visual viewport, and the bar and the edited topic stay visible.
    const full = (await page.locator('#h5-mindmap').boundingBox()).height;
    await settled(page);
    p = await center('Phone child');
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForFunction(() => document.querySelector('.me-tpc.selected'));
    await page.locator('#mm-action-edit').tap();
    await page.evaluate(() => window.setVisual(480));
    await page.waitForFunction(() => Math.round(document.getElementById('h5-mindmap').getBoundingClientRect().height) === 480);
    const up = await page.evaluate(() => ({ bar: document.querySelector('.mm-bar').getBoundingClientRect().bottom, box: document.querySelector('#input-box').getBoundingClientRect(), attr: document.getElementById('h5-mindmap').hasAttribute('data-keyboard') }));
    check(up.bar <= 480 + 1, `the bar stays above the keyboard: ${up.bar}`);
    check(up.box.top >= 0 && up.box.bottom <= 480, `the edited topic stays visible: ${JSON.stringify(up.box)}`);
    check(up.attr, 'the view knows the keyboard is up (no safe-area padding under the bar)');
    await page.evaluate(() => window.setVisual(null));
    await page.keyboard.press('Enter');
    await page.waitForFunction(h => Math.round(document.getElementById('h5-mindmap').getBoundingClientRect().height) === h, Math.round(full));

    // A small, wrong reading without a keyboard is not believed.
    await page.evaluate(() => window.setVisual(200));
    await page.waitForTimeout(150);
    check(Math.round((await page.locator('#h5-mindmap').boundingBox()).height) === Math.round(full), 'a small reading without a keyboard does not shrink the view');
    await page.evaluate(() => window.setVisual(null));

    // The terminal saw nothing and stays connected.
    check(await page.evaluate(() => window.sockets[0].readyState === 1), 'the terminal socket stays open');
    const afterSent = await page.evaluate(() => window.sockets[0].sent.length);
    check(afterSent === beforeSent, `no input reached the terminal (${beforeSent} -> ${afterSent})`);
    if (SHOT_DIR) { await page.locator('#mm-action-fit').tap(); await page.waitForTimeout(200); await page.screenshot({ path: path.join(SHOT_DIR, 'phone.png') }); }
    await waitSaved(page);
    await page.locator('#mm-back').tap();
    await page.locator('.mm-row').first().waitFor();
    await context.close();
  },

  // Web links in a topic's text (scripts/mindmap/links.mjs, "Links in topic text" in docs/design/mind-maps.md): drawn as links, the stored text and the editor keep the raw text.
  async 'computer: links in the text of a topic'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const RAW = 'Mix [\u770b\u677f\u94fe\u63a5](https://www.example.com/board) end';
    const PNG = 'https://t-agent-1252039904.cos.ap-beijing.myqcloud.com/terminal-images/2026-12-16/a3496e23-beb5-4d72-9cb9-acddf6b819a5.png';
    const BAD = 'Bad [x](javascript:alert(1)) plain';
    const map = server.make('Links', { nodeData: { id: 'r', topic: 'Root', children: [
      { id: 'a', topic: '[\u770b\u677f\u94fe\u63a5](https://www.example.com/board)', children: [] },
      { id: 'b', topic: PNG, children: [] },
      { id: 'c', topic: RAW, children: [] },
      { id: 'd', topic: BAD, children: [] },
      { id: 'e', topic: 'Plain text only', children: [] },
    ] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').nth(5).waitFor();
    await settled(page);
    await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, 'links.png') });

    const anchors = await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc a.mm-link')].map(a => ({ text: a.textContent, href: a.getAttribute('href'), target: a.target, rel: a.rel, title: a.title })));
    check(anchors.length === 3, `three topics show a link (the bad scheme and the plain text do not): ${JSON.stringify(anchors)}`);
    check(anchors[0] && anchors[0].text === '\u770b\u677f\u94fe\u63a5' && anchors[0].href === 'https://www.example.com/board' && anchors[0].target === '_blank' && anchors[0].rel === 'noopener noreferrer', `a markdown link: label, address, new tab, rel: ${JSON.stringify(anchors[0])}`);
    check(anchors[1] && anchors[1].href === PNG && anchors[1].text.endsWith('\u2026') && anchors[1].text.length <= 48 && anchors[1].title === PNG, `a long bare address: whole address as the link, short text with an ellipsis: ${JSON.stringify(anchors[1])}`);
    const text = label => page.evaluate(l => [...document.querySelectorAll('.mm-canvas .me-tpc')].find(el => el.textContent.startsWith(l))?.textContent, label);
    check((await text('Plain')) === 'Plain text only', 'a plain text topic is unchanged');
    check((await text('Bad')) === BAD, `a bad scheme stays plain text: ${await text('Bad')}`);
    check(await page.evaluate(() => { const el = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(n => n.textContent.startsWith('Plain')); return el.querySelector('a') === null; }), 'a plain topic has no anchor');
    const oneLine = await page.evaluate(() => { const a = document.querySelectorAll('.mm-canvas .me-tpc a.mm-link')[1]; return a.getClientRects().length; });
    check(oneLine === 1, `the long address is one line (${oneLine} boxes)`);
    const color = await page.evaluate(() => getComputedStyle(document.querySelector('.mm-canvas .me-tpc a.mm-link')).color);
    check(color === 'rgb(144, 202, 249)', `the link is in the accent colour: ${color}`);

    // A click on the link opens it and neither selects nor edits the topic.
    await page.locator('.mm-canvas a.mm-link').first().click();
    const opened = await page.evaluate(() => window.__opened);
    check(opened.length === 1 && opened[0][0] === 'https://www.example.com/board' && opened[0][1] === '_blank' && /noopener/.test(opened[0][2] || ''), `the link was opened in a new tab: ${JSON.stringify(opened)}`);
    check((await selected(page)).length === 0 && !(await editing(page)), 'a click on the link selects and edits nothing');
    await page.waitForTimeout(500);
    await page.locator('.mm-canvas a.mm-link').first().dblclick();
    check((await page.evaluate(() => window.__opened.length)) === 2 && !(await editing(page)), 'a double click on the link opens it once and does not edit');
    await page.evaluate(() => { window.__opened = []; });

    // A click on the rest of the topic keeps its behaviour: it selects, and F2 edits with the raw text.
    const box = await page.locator('.mm-canvas .me-tpc').filter({ hasText: 'Mix' }).boundingBox();
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    check((await selected(page)).length === 1 && (await selected(page))[0].startsWith('Mix'), `a click beside the link selects the topic: ${await selected(page)}`);
    check((await page.evaluate(() => window.__opened.length)) === 0, 'and opens nothing');
    await page.keyboard.press('F2'); // the mouse edits with the keys (Space, F2, Enter): "Mouse" in docs/design/mind-maps.md
    await page.locator('#input-box').waitFor();
    check((await page.locator('#input-box').textContent()) === RAW, `the editor shows the raw text: ${await page.locator('#input-box').textContent()}`);
    await page.evaluate(() => getSelection().collapseToEnd()); // the editor opens with its text selected
    await page.keyboard.type(' more');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#input-box'));
    await waitSaved(page);
    const saved = server.maps.get(map.id).data.nodeData.children.map(node => node.topic);
    check(saved.includes(`${RAW} more`), `the saved text is the raw markdown: ${JSON.stringify(saved)}`);
    check(saved.includes('[\u770b\u677f\u94fe\u63a5](https://www.example.com/board)') && saved.includes(PNG) && saved.includes(BAD), 'the other topics are saved as typed');
    check((await page.locator('.mm-canvas .me-tpc a.mm-link').count()) === 3, 'the edited topic still shows its link');
    // Undo returns the raw text and the link is drawn again.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await page.waitForFunction(raw => [...document.querySelectorAll('.mm-canvas .me-tpc')].some(el => el.nodeObj && el.nodeObj.topic === raw), RAW);
    check((await page.locator('.mm-canvas .me-tpc a.mm-link').count()) === 3, 'after undo the link is drawn again');
    await context.close();
  },

  async 'phone: links in the text of a topic'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    server.make('Links', { nodeData: { id: 'r', topic: 'Root', children: [
      { id: 'a', topic: 'Board [\u770b\u677f](https://www.example.com/board)', children: [] },
      { id: 'b', topic: 'Other', children: [] },
    ] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, true);
    await page.locator('.mm-row-open').first().tap();
    await page.locator('.me-tpc').nth(2).waitFor();
    await settled(page);
    await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
    await page.locator('.mm-canvas a.mm-link').tap();
    const opened = await page.evaluate(() => window.__opened);
    check(opened.length === 1 && opened[0][0] === 'https://www.example.com/board', `a tap on the link opens it: ${JSON.stringify(opened)}`);
    check((await selected(page)).length === 0 && !(await editing(page)), 'a tap on the link selects and edits nothing');
    await page.waitForTimeout(DOUBLE_TAP_GAP);
    await page.locator('.mm-canvas a.mm-link').tap();
    await page.waitForTimeout(DOUBLE_TAP_GAP);
    check((await selected(page)).length === 0 && !(await editing(page)), 'a second tap on the link still selects and edits nothing');
    // A tap on the text beside the link selects the topic (a second tap edits it, on the raw text).
    const box = await page.locator('.mm-canvas .me-tpc').filter({ hasText: 'Board' }).boundingBox();
    await page.touchscreen.tap(box.x + 4, box.y + box.height / 2);
    await page.waitForFunction(() => document.querySelector('.me-tpc.selected'));
    check((await selected(page))[0].startsWith('Board'), `a tap beside the link selects the topic: ${await selected(page)}`);
    await page.waitForTimeout(DOUBLE_TAP_GAP);
    await page.touchscreen.tap(box.x + 4, box.y + box.height / 2);
    await page.locator('#input-box').waitFor();
    check((await page.locator('#input-box').textContent()) === 'Board [\u770b\u677f](https://www.example.com/board)', 'the editor shows the raw text');
    check((await page.evaluate(() => window.__opened.length)) === 1, 'no other link was opened');
    await context.close();
  },

  // Inline markdown in a topic's text (scripts/mindmap/markdown.mjs, "Inline markdown in topic text" in docs/design/mind-maps.md): drawn as formatted text; the stored text and the editor keep the raw text.
  async 'computer: inline markdown in the text of a topic'(browser) {
    const { context, page, server } = await openPage(browser, { touch: false });
    const RAW = 'Mix **bold** and _italic_ and ~~gone~~ and `code` [\u770b\u677f](https://www.example.com/board)';
    const map = server.make('Markdown', { nodeData: { id: 'r', topic: 'Root **big**', children: [
      { id: 'a', topic: RAW, children: [] },
      { id: 'b', topic: 'snake_case_name and 2 * 3 * 4 and **unclosed', children: [] },
      { id: 'c', topic: '**[Board](https://www.example.com/b)** \u4e2d**\u6587**\u5b57', children: [] },
      { id: 'd', topic: '<b>x</b> `**no**` \\*lit\\*', children: [] },
      { id: 'e', topic: 'Plain text only', children: [] },
      { id: 'f', topic: '`const answer = 42; // a long line of code that goes on` and then **some bold words after it** to wrap', children: [] },
    ] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, false);
    await page.locator('.mm-row-open').first().click();
    await page.locator('.me-tpc').nth(6).waitFor();
    await settled(page);
    await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, 'markdown.png') });

    const topic = label => page.locator('.mm-canvas .me-tpc').filter({ hasText: label });
    const html = async label => (await topic(label).first().locator('.text').innerHTML());
    const tags = async label => page.evaluate(l => { const el = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(n => n.textContent.includes(l)); return [...el.querySelectorAll('.text *')].map(n => n.tagName.toLowerCase()); }, label);
    check(JSON.stringify(await tags('Mix ')) === JSON.stringify(['strong', 'em', 'del', 'code', 'a']), `bold, italic, strikethrough, code and a link are elements: ${await tags('Mix ')}`);
    check((await topic('Mix ').first().textContent()) === 'Mix bold and italic and gone and code \u770b\u677f', `the markers are not shown: ${await topic('Mix ').first().textContent()}`);
    const style = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(n => n.textContent.startsWith('Mix '));
      const css = sel => getComputedStyle(el.querySelector(sel));
      return { bold: css('strong').fontWeight, italic: css('em').fontStyle, del: css('del').textDecorationLine, code: css('code').fontFamily, codeBg: css('code').backgroundColor };
    });
    check(Number(style.bold) >= 600 && style.italic === 'italic' && style.del.includes('line-through') && /mono|menlo|consolas/i.test(style.code) && style.codeBg !== 'rgba(0, 0, 0, 0)', `the elements are styled: ${JSON.stringify(style)}`);
    check((await html('snake_case_name')) === 'snake_case_name and 2 * 3 * 4 and **unclosed', `unpaired and in-word markers stay plain: ${await html('snake_case_name')}`);
    check(JSON.stringify(await tags('Board')) === JSON.stringify(['strong', 'a', 'strong']), `a link inside bold, and Chinese text around bold: ${await tags('Board')}`);
    check((await tags('<b>x</b>')).length === 1 && (await tags('<b>x</b>'))[0] === 'code', 'HTML-looking text is text, code keeps its markers');
    check((await topic('<b>x</b>').first().textContent()) === '<b>x</b> **no** *lit*', `an escape shows the character: ${await topic('<b>x</b>').first().textContent()}`);
    check((await tags('Plain text')).length === 0 && (await topic('Plain text').first().textContent()) === 'Plain text only', 'a plain topic is unchanged');
    check(await page.evaluate(() => document.querySelector('.mm-canvas .me-root .text strong') !== null), 'the root topic is formatted too');

    // Nothing is clipped or overflowing: the text of every topic fits in its box, and a bold or code run does not stick out of it.
    const fit = await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].map(el => {
      const box = el.getBoundingClientRect();
      const bad = [...el.querySelectorAll('.text, .text *')].filter(n => [...n.getClientRects()].some(r => r.right > box.right + 1 || r.left < box.left - 1 || r.bottom > box.bottom + 1 || r.top < box.top - 1));
      return { text: el.textContent.slice(0, 20), bad: bad.length };
    }).filter(item => item.bad));
    check(fit.length === 0, `no formatted text sticks out of its topic: ${JSON.stringify(fit)}`);
    const wide = await page.evaluate(() => { const el = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(n => n.textContent.startsWith('const answer')); const r = el.getBoundingClientRect(); return { width: r.width, scale: Number(document.querySelector('.mm-canvas .map-canvas').style.transform.match(/scale\(([^)]+)\)/)?.[1] || 1) }; });
    check(wide.width / wide.scale <= 35 * 16 + 40, `a long line of code wraps inside the topic's maximum width: ${JSON.stringify(wide)}`);

    // A click on the link inside the text opens it; a click beside it selects the topic, and F2 shows the raw text.
    await page.locator('.mm-canvas .me-tpc a.mm-link').filter({ hasText: '\u770b\u677f' }).click();
    const opened = await page.evaluate(() => window.__opened);
    check(opened.length === 1 && opened[0][0] === 'https://www.example.com/board', `the link still opens: ${JSON.stringify(opened)}`);
    check((await selected(page)).length === 0 && !(await editing(page)), 'a click on the link selects and edits nothing');
    const box = await topic('Mix ').first().boundingBox();
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    check((await selected(page)).length === 1, 'a click beside the link selects the topic');
    await page.keyboard.press('F2');
    await page.locator('#input-box').waitFor();
    check((await page.locator('#input-box').textContent()) === RAW, `the editor shows the raw text: ${await page.locator('#input-box').textContent()}`);
    await page.evaluate(() => getSelection().collapseToEnd());
    await page.keyboard.type(' **more**');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#input-box'));
    await waitSaved(page);
    const saved = server.maps.get(map.id).data.nodeData.children.map(node => node.topic);
    check(saved.includes(`${RAW} **more**`) && saved.includes('snake_case_name and 2 * 3 * 4 and **unclosed') && saved.includes('<b>x</b> `**no**` \\*lit\\*'), `the saved text is the raw markdown: ${JSON.stringify(saved)}`);
    check((await tags('Mix ')).join() === 'strong,em,del,code,a,strong', `the edited topic is drawn again: ${await tags('Mix ')}`);
    check(server.maps.get(map.id).data.nodeData.topic === 'Root **big**', 'the root is saved as typed');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await page.waitForFunction(raw => [...document.querySelectorAll('.mm-canvas .me-tpc')].some(el => el.nodeObj && el.nodeObj.topic === raw), RAW);
    check((await tags('Mix ')).join() === 'strong,em,del,code,a', 'after undo the raw text is drawn again');
    await context.close();
  },

  async 'phone: inline markdown in the text of a topic'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    server.make('Markdown', { nodeData: { id: 'r', topic: 'Root', children: [
      { id: 'a', topic: '**Board** [\u770b\u677f](https://www.example.com/board) and `code`', children: [] },
      { id: 'b', topic: 'snake_case_name', children: [] },
    ] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, true);
    await page.locator('.mm-row-open').first().tap();
    await page.locator('.me-tpc').nth(2).waitFor();
    await settled(page);
    await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, 'markdown-phone.png') });
    const tags = await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].find(n => n.textContent.startsWith('Board')).querySelectorAll('.text *').length);
    check(tags === 3, `the elements are drawn on the phone: ${tags}`);
    check((await page.locator('.mm-canvas .me-tpc').filter({ hasText: 'snake_case_name' }).first().textContent()) === 'snake_case_name', 'a word with underscores is unchanged');
    await page.locator('.mm-canvas a.mm-link').tap();
    const opened = await page.evaluate(() => window.__opened);
    check(opened.length === 1 && opened[0][0] === 'https://www.example.com/board', `a tap on the link inside the text opens it: ${JSON.stringify(opened)}`);
    check((await selected(page)).length === 0 && !(await editing(page)), 'a tap on the link selects and edits nothing');
    await page.waitForTimeout(DOUBLE_TAP_GAP);
    const box = await page.locator('.mm-canvas .me-tpc').filter({ hasText: 'Board' }).boundingBox();
    await page.touchscreen.tap(box.x + 3, box.y + box.height / 2);
    await page.waitForFunction(() => document.querySelector('.me-tpc.selected'));
    await page.waitForTimeout(DOUBLE_TAP_GAP);
    await page.touchscreen.tap(box.x + 3, box.y + box.height / 2);
    await page.locator('#input-box').waitFor();
    check((await page.locator('#input-box').textContent()) === '**Board** [\u770b\u677f](https://www.example.com/board) and `code`', 'the editor shows the raw text');
    await context.close();
  },

  // The Markdown note of a topic is edited block by block ("Markdown notes" in docs/design/mind-maps.md).
  async 'computer: the note is Markdown, drawn block by block, and a click turns one block into its source'(browser) {
    await noteCase(browser, false);
  },
  async 'phone: the note is Markdown, drawn block by block, and a tap turns one block into its source'(browser) {
    await noteCase(browser, true);
  },

  async 'phone: gestures on the canvas, and the back gesture'(browser) {
    const { context, page, server } = await openPage(browser, { touch: true });
    const map = server.make('Touch map', { nodeData: { id: 'r', topic: 'Root', children: [{ id: 'a', topic: 'Alpha', children: [{ id: 'a1', topic: 'Leaf', children: [] }] }, { id: 'b', topic: 'Beta', children: [] }] }, arrows: [], summaries: [], direction: 1 });
    await openView(page, true);
    await page.locator('.mm-row-open').first().tap();
    await page.locator('.me-tpc').nth(3).waitFor();
    await settled(page);
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const center = text => page.evaluate(label => { const el = [...document.querySelectorAll('.me-tpc')].find(n => n.textContent === label); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, text);
    const emptySpot = () => page.evaluate(() => { const box = document.querySelector('.mm-canvas').getBoundingClientRect(); return { x: box.left + 12, y: box.bottom - 12 }; });
    const transform = () => page.evaluate(() => document.querySelector('.mm-canvas .map-canvas').style.transform);

    // One finger on empty canvas pans.
    const before = await transform();
    const spot = await emptySpot();
    await touch('touchStart', [spot]);
    for (let i = 1; i <= 6; i += 1) await touch('touchMove', [{ x: spot.x + i * 8, y: spot.y - i * 6 }]);
    await touch('touchEnd', []);
    check((await transform()) !== before, 'one finger on empty canvas pans');
    check(await page.evaluate(() => document.querySelectorAll('.mm-canvas .me-tpc.selected').length === 0), 'a pan does not select');

    // Two fingers zoom.
    const scale = () => page.evaluate(() => Number(document.querySelector('.mm-canvas .map-canvas').style.transform.match(/scale\(([^)]+)\)/)[1]));
    const scale0 = await scale();
    await touch('touchStart', [{ x: 150, y: 500, id: 1 }, { x: 240, y: 500, id: 2 }]);
    for (let i = 1; i <= 10; i += 1) await touch('touchMove', [{ x: 150 - i * 6, y: 500, id: 1 }, { x: 240 + i * 6, y: 500, id: 2 }]);
    await touch('touchEnd', []);
    check((await scale()) > scale0, 'a pinch zooms in');
    await page.locator('#mm-action-fit').tap();
    await settled(page);

    // Drag a topic onto another: it becomes its child, and the map is saved.
    const from = await center('Beta');
    const to = await center('Alpha');
    await touch('touchStart', [from]);
    for (let i = 1; i <= 10; i += 1) await touch('touchMove', [{ x: from.x + (to.x - from.x) * i / 10, y: from.y + (to.y - from.y) * i / 10 }]);
    await page.waitForFunction(() => document.querySelector('.mm-ghost'));
    await touch('touchEnd', []);
    await page.waitForFunction(() => !document.querySelector('.mm-ghost'));
    await page.locator('.mm-status[data-state="saved"]').waitFor({ timeout: 8000 });
    const tree = server.maps.get(map.id).data.nodeData;
    const alpha = tree.children.find(node => node.topic === 'Alpha');
    check(alpha.children.some(node => node.topic === 'Beta'), `Beta moved under Alpha: ${JSON.stringify(tree)}`);

    // The back gesture: editor to list, list to terminal, and the page stays.
    await page.waitForFunction(() => history.state && history.state.h5Layer >= 2);
    await page.goBack();
    await page.locator('.mm-row').first().waitFor();
    await page.goBack();
    await page.locator('#h5-mindmap').waitFor({ state: 'hidden' });
    check(await page.evaluate(() => document.getElementById('h5-mindmap').hidden && window.sockets[0].readyState === 1), 'back to the terminal, still connected');
    await context.close();
  },
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(CASES)) {
      if (process.env.MINDMAP_ONLY && !name.includes(process.env.MINDMAP_ONLY)) continue;
      currentCase = name;
      console.log(`case: ${name}`);
      await run(browser);
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], 'all checks pass');
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('The mind map view passed.');
})().catch(error => { console.error(error); console.error(failures); process.exit(1); });
