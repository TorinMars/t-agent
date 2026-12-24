// The Markdown notes of the mind map view in real Chromium ("Markdown notes" in docs/design/mind-maps.md), with /api/mindmaps mocked here: the side panel of a
// computer, the full screen dialog of a phone, saving without a button, the drawn blocks (task boxes, code, diagrams), the toolbar and the keys.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { phoneGo } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOT_DIR = process.env.MM_SHOTS || null;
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

async function openPage(browser, { touch, viewport, language, sync }) {
  const context = await browser.newContext({ viewport: viewport || (touch ? { width: 390, height: 844 } : { width: 1280, height: 800 }), isMobile: touch, hasTouch: touch, acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${currentCase}: ${error.message}`));
  const server = createServer();
  if (language) await context.addCookies([{ name: 'ta-lang', value: language, url: ORIGIN }]);
  await page.addInitScript(lang => { if (lang) { try { localStorage.setItem('ta-lang', lang); } catch { /* none */ } } }, language || null);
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
    if (sync && pathname === '/api/mindmaps' && request.method() === 'GET') return json({ maps: [...server.maps.values()].map(({ data, ...rest }) => ({ ...rest, size: 1 })), sync: { enabled: true, engines: [], older: [] } });
    const head = sync && pathname.match(/^\/api\/mindmaps\/([^/]+)\/head$/);
    if (head) return json({ revision: server.maps.get(head[1]).revision, by_name: 'Other' });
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
    await phoneGo(page, 'maps');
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
const NOTE = [
  '# Plan', '', 'Intro with **bold** and a [site](https://example.com/a).', '', '- [x] done', '- [ ] todo', '  - [ ] nested', '',
  '| Step | Owner | Days |', '|:-----|:-----:|-----:|', '| Design | Ann | 2 |', '| Build | Bo | 12 |', '',
  '```js', 'const answer = 42; // the number', 'function ask(question) { return `${question}?`; }', '```', '',
  '> Keep it small.', '', '<script>window.pwned = 1</script>', '', '![remote](https://evil.test/p.png)', '', '<img src="https://evil.test/q.png">', '',
].join('\n');
const DIAGRAMS = '## Flow\n\n```mermaid\nflowchart LR\n  A[Draft] --> B{Review}\n  B -->|ok| C[Ship]\n  B -->|no| A\n```\n\n```mermaid\nflowchart LR\n  A --> --> B[\n```\n\n```mermaid\nflowchart TD\n  A["<img src=https://evil.test/m.png>"]\n  B@{ img: "https://evil.test/n.png" }\n```\n\n```mermaid\nsequenceDiagram\n  Ann->>Bo: <b>Hi</b>\n  link Ann: Home @ https://evil.test/home\n```';
const data = () => ({ nodeData: { id: 'r', topic: 'Root', children: [
  { id: 'a', topic: 'Alpha', note: NOTE, children: [] },
  { id: 'o', topic: 'Old', note: 'plain line one\nplain line two\n\n', children: [] },
  { id: 'd', topic: 'Diagrams', note: DIAGRAMS, children: [] },
  { id: 'e', topic: 'Empty', children: [] },
] }, arrows: [], summaries: [], direction: 1 });

async function openNoteMap(browser, { touch, viewport, language, sync = false } = {}) {
  const opened = await openPage(browser, { touch, viewport, language, sync });
  const { page, server } = opened;
  const outside = [];
  page.on('request', request => { if (!request.url().startsWith(ORIGIN) && !/^(data|blob):/.test(request.url())) outside.push(request.url()); });
  await page.route('https://evil.test/**', route => route.abort());
  const map = server.make('Note map', data());
  await openView(page, touch);
  await (touch ? page.locator('.mm-row-open').first().tap() : page.locator('.mm-row-open').first().click());
  await page.locator('.me-tpc').nth(4).waitFor();
  await settled(page);
  const saved = topic => server.maps.get(map.id).data.nodeData.children.find(node => node.topic === topic).note;
  const savedIs = async (topic, value, message) => {
    for (let i = 0; i < 100 && saved(topic) !== value; i += 1) await page.waitForTimeout(50);
    check(saved(topic) === value, `${message}: ${JSON.stringify(saved(topic))}`);
  };
  return { ...opened, map, saved, savedIs, outside };
}
const panel = page => page.locator('#mm-note-panel');
const input = page => page.locator('.mm-block-input');
const block = (page, text) => page.locator('.mm-block', { hasText: text }).first();
const emptySpot = page => page.evaluate(() => { const box = document.querySelector('.mm-canvas').getBoundingClientRect(); return { x: box.left + 30, y: box.bottom - 30 }; });
// The box's text and selection, written as `|` or `[[..]]` (scripts/mindmap/note-edit.mjs tests use the same form).
const setBox = (page, text) => page.evaluate(marked => {
  let value = marked; let start = value.indexOf('[['); let end;
  if (start >= 0) { value = value.replace('[[', ''); end = value.indexOf(']]'); value = value.replace(']]', ''); } else { start = value.indexOf('|'); end = start; value = value.replace('|', ''); }
  const area = document.querySelector('.mm-block-input');
  area.select();
  if (value) document.execCommand('insertText', false, value); else document.execCommand('delete');
  area.setSelectionRange(start, end);
}, text);
const getBox = page => page.evaluate(() => {
  const { value, selectionStart: s, selectionEnd: e } = document.querySelector('.mm-block-input');
  return s === e ? `${value.slice(0, s)}|${value.slice(s)}` : `${value.slice(0, s)}[[${value.slice(s, e)}]]${value.slice(e)}`;
});
const boxIs = async (page, expected, message) => { const now = await getBox(page); check(now === expected, `${message}: ${JSON.stringify(now)} instead of ${JSON.stringify(expected)}`); };
const shot = async (page, name) => { if (SHOT_DIR) { await settled(page); await page.screenshot({ path: path.join(SHOT_DIR, name) }); } };

const CASES = {
  async 'computer: the panel, the map beside it and the selection'(browser) {
    const { context, page, server, saved, savedIs } = await openNoteMap(browser, { viewport: { width: 1440, height: 900 } });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const full = (await page.locator('.mm-canvas').boundingBox()).width;
    await topicEl(page, 'Alpha').click();
    await page.keyboard.press('F4');
    await panel(page).waitFor();
    const size = await panel(page).boundingBox();
    check(Math.round(size.width) === 440 && size.x + size.width >= 1439, `the panel is 440px at the right: ${JSON.stringify(size)}`);
    check((await page.locator('.mm-canvas').boundingBox()).width <= full - 440, 'the map makes room');
    check(await page.locator('.mm-dialog').count() === 0 && await page.getByRole('button', { name: 'Save', exact: true }).count() === 0, 'no dialog and no Save button');
    check(await page.locator('.mm-note-topic').textContent() === 'Alpha', 'the header names the topic');
    check(await input(page).count() === 0 && await page.evaluate(() => document.activeElement.classList.contains('mm-block')), 'the first block has the focus, nothing is edited');
    await page.locator('.mm-block .hljs-keyword').first().waitFor();
    await shot(page, 'notes-panel.png');
    await block(page, 'todo').click({ position: { x: 200, y: 10 } });
    await shot(page, 'notes-editing.png');
    await page.keyboard.press('Escape');

    // F4 with the focus in the panel closes it; Escape ends a block's edit first.
    await page.keyboard.press('F4');
    await panel(page).waitFor({ state: 'hidden' });
    check(Math.round((await page.locator('.mm-canvas').boundingBox()).width) === Math.round(full), 'the map has its width back');
    await page.keyboard.press('F4');
    await panel(page).waitFor();
    await block(page, 'Keep it small').click();
    await input(page).waitFor();
    await page.keyboard.press('Escape');
    check(await input(page).count() === 0 && await panel(page).isVisible(), 'Escape ends the edit of a block first');
    await page.keyboard.press('Delete');
    check((await topics(page)).includes('Alpha'), 'a key in the panel is not a key of the map');
    await page.keyboard.press('Escape');
    await panel(page).waitFor({ state: 'hidden' });
    await page.waitForTimeout(1300);
    check(puts(server) === 0 && saved('Alpha') === NOTE, `an untouched note is not written: ${puts(server)}`);

    // The panel follows the selection, and the block being edited is written to its own topic first.
    await page.keyboard.press('F4');
    await panel(page).waitFor();
    await block(page, 'Keep it small').click();
    await setBox(page, '> Keep it very small.|');
    await topicEl(page, 'Old').click();
    await page.waitForFunction(() => document.querySelector('.mm-note-topic').textContent === 'Old');
    await savedIs('Alpha', NOTE.replace('Keep it small.', 'Keep it very small.').replace(/\s+$/, ''), 'the block is saved to the topic it belongs to');
    await savedIs('Old', 'plain line one\nplain line two\n\n', 'the next note is untouched, its last lines included');
    await topicEl(page, 'Alpha').click();
    await block(page, 'very small').waitFor();
    // Undo on the map takes the note change back.
    await page.keyboard.press(`${mod}+z`);
    await page.locator('.mm-block', { hasText: /Keep it small\./ }).waitFor();
    await savedIs('Alpha', NOTE, 'undo restores the note byte for byte');

    // Nothing selected: the panel says so.
    const spot = await emptySpot(page);
    await page.mouse.click(spot.x, spot.y);
    await page.locator('.mm-note-empty').waitFor();
    check(await page.locator('.mm-note-toolbar').isHidden(), 'no toolbar without a topic');
    // The map stays usable: a new topic, and the panel shows its (empty) note without taking the keyboard.
    await topicEl(page, 'Empty').click();
    await page.keyboard.press('Enter');
    await newTopic(page, 'Fresh');
    await page.waitForFunction(() => document.querySelector('.mm-note-topic').textContent === 'Fresh');

    // The separator: keys and a drag, between 320 and 720.
    const separator = page.locator('.mm-note-separator');
    await separator.focus();
    await page.keyboard.press('ArrowLeft');
    check(Math.round((await panel(page).boundingBox()).width) === 456, 'an arrow key widens the panel');
    const at = await separator.boundingBox();
    const drag = async x => { const now = await separator.boundingBox(); await page.mouse.move(now.x + 3, at.y + 300); await page.mouse.down(); await page.mouse.move(x, at.y + 300, { steps: 4 }); await page.mouse.up(); };
    await drag(100);
    check(Math.round((await panel(page).boundingBox()).width) === 720, 'no wider than 720');
    await drag(1400);
    check(Math.round((await panel(page).boundingBox()).width) === 320, 'no narrower than 320');

    // Expand and back.
    await topicEl(page, 'Alpha').click();
    await page.locator('#mm-note-expand').click();
    const big = await panel(page).boundingBox();
    check(Math.round(big.width) === 960 && big.height > 750, `the large dialog: ${JSON.stringify(big)}`);
    check(await panel(page).getAttribute('role') === 'dialog', 'it is a dialog');
    await shot(page, 'notes-expanded.png');
    await page.locator('#mm-note-expand').click();
    check(Math.round((await panel(page).boundingBox()).width) === 320, 'back to the side panel');
    await page.locator('#mm-note-close').click();
    await panel(page).waitFor({ state: 'hidden' });

    // An empty note opens in a text box; a new note reaches the saved map; leaving the map writes an open box.
    await topicEl(page, 'Empty').click();
    await page.keyboard.press('F4');
    await input(page).waitFor();
    await page.keyboard.type('written');
    await page.locator('#mm-back').click();
    await savedIs('Empty', 'written', 'leaving the map writes the open box');
    await context.close();
  },

  async 'computer: the drawn note, task boxes, code and diagrams'(browser) {
    const { context, page, savedIs, saved, outside } = await openNoteMap(browser, { viewport: { width: 1440, height: 900 } });
    await topicEl(page, 'Alpha').click();
    await page.keyboard.press('F4');
    await panel(page).waitFor();
    check(await page.locator('.mm-block table th').count() === 3 && await page.locator('.mm-block th[align="right"]').count() === 1, 'the table with its alignment');
    check(await page.locator('.mm-block input.mm-task').count() === 3 && await page.locator('.mm-block input.mm-task:checked').count() === 1, 'the task boxes');
    await page.locator('.mm-block .hljs-keyword').first().waitFor();
    check(await page.locator('.mm-code-lang').textContent() === 'js', 'the language label');
    check(await page.locator('.mm-note-body script, .mm-note-body img').count() === 0, 'no script and no picture');
    await page.locator('.mm-code-block').hover();
    await page.evaluate(() => document.addEventListener('copy', event => { window.copied = event.target.value; }, true)); // http://h5.test is not a secure context: the hidden field and the copy command
    await page.locator('.mm-code-copy').click();
    check(await page.evaluate(() => window.copied) === 'const answer = 42; // the number\nfunction ask(question) { return `${question}?`; }', 'Copy puts the code on the clipboard');
    check(await input(page).count() === 0, 'Copy starts no edit');

    await page.locator('.mm-task').nth(1).click();
    check(await input(page).count() === 0, 'a task box is ticked without entering the block');
    await savedIs('Alpha', NOTE.replace('- [ ] todo', '- [x] todo').replace(/\s+$/, ''), 'one character changed');
    await page.locator('.mm-task').nth(2).focus();
    await page.keyboard.press(' ');
    await savedIs('Alpha', NOTE.replace('- [ ] todo', '- [x] todo').replace('- [ ] nested', '- [x] nested').replace(/\s+$/, ''), 'Space ticks a box');
    check(await page.evaluate(() => document.activeElement.classList.contains('mm-task') && document.activeElement.checked), 'the box keeps the focus');

    await topicEl(page, 'Diagrams').click();
    await page.locator('.mm-mermaid svg').first().waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('.mm-mermaid svg').length === 2 && document.querySelectorAll('.mm-mermaid-error').length === 2, null, { timeout: 30000 });
    check((await page.locator('.mm-mermaid svg').first().textContent()).includes('Review'), 'the diagram has its labels');
    check(await page.locator('.mm-mermaid-failed pre').count() === 2, 'a broken or refused diagram shows its source');
    check(await page.evaluate(() => [...document.querySelectorAll('.mm-mermaid svg *')].every(node => !/^(script|img|image|iframe|a)$/i.test(node.localName) && ![...node.attributes].some(a => a.name.startsWith('on') || /evil\.test/.test(a.value)))), 'nothing live in the drawing');
    check(await page.evaluate(() => !document.querySelector('body > [id^="dmm-mermaid"], body > #mm-mermaid-1')), 'nothing is left behind in the page');
    await shot(page, 'notes-mermaid.png');
    check(outside.length === 0, `nothing outside the page was asked for: ${outside}`);
    check(await page.evaluate(() => window.pwned === undefined), 'nothing ran');
    check(saved('Diagrams') === DIAGRAMS, 'drawing changes nothing');
    await context.close();
  },

  async 'computer: the toolbar and the keys'(browser) {
    const { context, page, saved, savedIs } = await openNoteMap(browser, { viewport: { width: 1440, height: 900 } });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await topicEl(page, 'Empty').click();
    await page.keyboard.press('F4');
    await input(page).waitFor();
    const tool = id => page.locator(`[data-tool="${id}"]`).click();
    for (const [id, before, after] of [
      ['bold', 'a [[b]] c', 'a **[[b]]** c'], ['italic', 'a [[b]] c', 'a *[[b]]* c'], ['strike', 'a [[b]] c', 'a ~~[[b]]~~ c'], ['code', 'a [[b]] c', 'a `[[b]]` c'],
      ['link', 'a [[b]] c', 'a [b](|) c'], ['bullet', 'item|', '- item|'], ['number', 'item|', '1. item|'], ['task', 'item|', '- [ ] item|'], ['quote', 'item|', '> item|'],
      ['codeblock', 'x|', '```\n[[x]]\n```'], ['table', '|', '| [[Column 1]] | Column 2 |\n| --- | --- |\n|  |  |'], ['rule', 'x|', 'x\n\n---\n\n|'],
    ]) {
      await setBox(page, before);
      await tool(id);
      await boxIs(page, after, `the ${id} button`);
      check(await page.evaluate(() => document.activeElement.classList.contains('mm-block-input')), `${id}: the box keeps the focus`);
    }
    await setBox(page, 'Ti|tle');
    await tool('heading');
    await page.getByRole('menuitem', { name: 'Heading 2' }).click();
    await boxIs(page, '## Ti|tle', 'the heading menu');
    // The box's own undo takes a toolbar edit back.
    await setBox(page, 'a [[b]] c');
    await tool('bold');
    await page.keyboard.press(`${mod}+z`);
    check(await input(page).inputValue() === 'a b c', `the box's undo: ${await input(page).inputValue()}`);

    for (const [key, after] of [[`${mod}+b`, '**[[w]]**'], [`${mod}+i`, '*[[w]]*'], [`${mod}+e`, '`[[w]]`'], [`${mod}+k`, '[w](|)'], [`${mod}+Shift+x`, '~~[[w]]~~']]) {
      await setBox(page, '[[w]]');
      await page.keyboard.press(key);
      await boxIs(page, after, key);
    }
    await setBox(page, '- one|');
    await page.keyboard.press('Enter');
    await boxIs(page, '- one\n- |', 'Enter continues the list');
    await page.keyboard.press('Tab');
    await boxIs(page, '- one\n  - |', 'Tab indents');
    await page.keyboard.press('Shift+Tab');
    await boxIs(page, '- one\n- |', 'Shift+Tab outdents');
    await page.keyboard.press('Enter');
    await boxIs(page, '- one\n\n|', 'an empty item ends the list');
    await setBox(page, '> said|');
    await page.keyboard.press('Enter');
    await boxIs(page, '> said\n> |', 'Enter continues the quote');
    await setBox(page, 'word|');
    await page.keyboard.press('Tab');
    await boxIs(page, 'word  |', 'Tab outside a list');
    await setBox(page, 'see [[here]]');
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'https://example.com/p');
      document.querySelector('.mm-block-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await boxIs(page, 'see [here](https://example.com/p)|', 'a pasted address makes the link');

    // While an input method composes, the keys are its own.
    await setBox(page, '- zh|');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: '\u4e2d', selectionStart: 1, selectionEnd: 1 });
    const prevented = await page.evaluate(() => ['Enter', 'Tab', 'Escape'].map(key => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true, keyCode: 229 });
      document.querySelector('.mm-block-input').dispatchEvent(event);
      return event.defaultPrevented;
    }));
    await page.locator('[data-tool="bold"]').click();
    check(prevented.every(value => !value) && await input(page).inputValue() === '- zh\u4e2d', `composition is left alone: ${prevented} ${await input(page).inputValue()}`);
    await cdp.send('Input.insertText', { text: '\u4e2d\u6587' });
    check(await input(page).inputValue() === '- zh\u4e2d\u6587', `the composed text goes in: ${await input(page).inputValue()}`);
    await page.keyboard.press(`${mod}+Enter`);
    check(await input(page).count() === 0, 'Mod+Enter ends the edit of the block');
    await savedIs('Empty', '- zh\u4e2d\u6587', 'the block is saved');

    // A toolbar button with no block edited opens one at the end.
    await tool('bullet');
    await input(page).waitFor();
    await page.keyboard.type('more');
    await page.keyboard.press('Escape');
    await savedIs('Empty', '- zh\u4e2d\u6587\n\n- more', 'a new block at the end');

    // The limit: a counter near it, and a note over it is refused with the box left open.
    await page.locator('.mm-note-rest').click();
    await input(page).waitFor();
    await page.evaluate(() => document.execCommand('insertText', false, 'a'.repeat(19000)));
    check(await page.locator('.mm-note-counter').isVisible(), 'the counter appears');
    await page.evaluate(() => document.execCommand('insertText', false, 'a'.repeat(1500)));
    await topicEl(page, 'Old').click();
    await page.waitForTimeout(200);
    check(await input(page).count() === 1 && await page.locator('.mm-note-topic').textContent() === 'Empty', 'over the limit the box stays open');
    check(saved('Empty') === '- zh\u4e2d\u6587\n\n- more', 'and nothing is written');
    await context.close();
  },

  async 'computer: a map changed elsewhere keeps what is typed'(browser) {
    const { context, page, server, map } = await openNoteMap(browser, { viewport: { width: 1440, height: 900 }, sync: true });
    await topicEl(page, 'Alpha').click();
    await page.keyboard.press('F4');
    await block(page, 'Keep it small').click();
    await setBox(page, '> typed here, not saved|');
    const stored = server.maps.get(map.id);
    stored.data = JSON.parse(JSON.stringify(stored.data));
    stored.data.nodeData.children[0].note = 'changed elsewhere';
    stored.revision += 1;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('#mm-newer').waitFor();
    check(await input(page).count() === 1, 'the box stays while the newer version is offered');
    await page.locator('#mm-newer-reload').click();
    await page.locator('.mm-note-notice:not([hidden])').waitFor();
    check(await input(page).inputValue() === '> typed here, not saved', 'the typed text is still there');
    check(await block(page, 'changed elsewhere').count() === 1, 'beside the newer note');

    // A new block in the middle that is not written yet comes back in its place, not over the block that follows it.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await panel(page).waitFor({ state: 'hidden' });
    await topicEl(page, 'Old').click();
    await page.keyboard.press('F4');
    await panel(page).waitFor();
    await block(page, 'plain line').click();
    await setBox(page, 'first\n\nlast|');
    await page.keyboard.press('Escape');
    await waitSaved(page);
    await block(page, 'first').click();
    await page.locator('[data-tool="newblock"]').click();
    await page.keyboard.type('middle');
    const again = server.maps.get(map.id);
    again.data = JSON.parse(JSON.stringify(again.data));
    again.data.nodeData.children[3].topic = 'Renamed';
    again.revision += 1;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('#mm-newer').waitFor();
    await page.locator('#mm-newer-reload').click();
    await page.locator('.mm-note-notice:not([hidden])').waitFor();
    check(await input(page).inputValue() === 'middle' && await block(page, 'last').count() === 1 && await block(page, 'first').count() === 1, 'the new block is back between its neighbours');
    await context.close();
  },

  async 'phone: the full screen dialog, the toolbar and Done'(browser) {
    const { context, page, savedIs, saved, outside } = await openNoteMap(browser, { touch: true });
    const openNote = async name => {
      await topicEl(page, name).tap();
      await page.locator('#mm-more').tap();
      await page.locator('.mm-menu-item', { hasText: /^Note$/ }).tap();
      await page.locator('#mm-note').waitFor();
    };
    await openNote('Alpha');
    check(await panel(page).isHidden() && await page.locator('.mm-dialog').evaluate(node => node.getBoundingClientRect().width) >= 389, 'a full screen dialog, no side panel');
    check(await input(page).count() === 0, 'nothing is being edited at the start');
    await page.locator('.mm-block .hljs-keyword').first().waitFor();
    await page.locator('.mm-task').nth(1).tap();
    await savedIs('Alpha', NOTE.replace('- [ ] todo', '- [x] todo').replace(/\s+$/, ''), 'a tap ticks a box');
    await block(page, 'Keep it small').tap();
    await input(page).waitFor();
    await setBox(page, '> Keep it [[small]].');
    await page.locator('[data-tool="bold"]').tap();
    await boxIs(page, '> Keep it **[[small]]**.', 'the toolbar by touch');
    await page.evaluate(() => window.setVisual(500));
    await page.waitForFunction(() => { const box = document.querySelector('.mm-block-input').getBoundingClientRect(); const bar = document.querySelector('.mm-note-toolbar').getBoundingClientRect(); return box.bottom <= bar.top + 1 && bar.bottom <= 500; });
    const bar = await page.locator('.mm-note-toolbar').evaluate(node => ({ scroll: node.scrollWidth, client: node.clientWidth, height: node.getBoundingClientRect().height }));
    check(bar.scroll > bar.client && bar.height < 60, `the toolbar is one row that scrolls: ${JSON.stringify(bar)}`);
    await shot(page, 'notes-phone.png');
    await page.evaluate(() => window.setVisual(null));
    await page.getByRole('button', { name: 'Done' }).tap();
    await page.locator('#mm-note').waitFor({ state: 'detached' });
    await savedIs('Alpha', NOTE.replace('- [ ] todo', '- [x] todo').replace('small.', '**small**.').replace(/\s+$/, ''), 'Done writes the open block');
    await openNote('Old');
    await page.getByRole('button', { name: 'Done' }).tap();
    check(saved('Old') === 'plain line one\nplain line two\n\n', 'an untouched note stays as it was');
    check(outside.length === 0, `nothing outside the page was asked for: ${outside}`);
    await context.close();
  },

  async 'phone: starting a new block with a finger'(browser) {
    const { context, page, server, savedIs, saved } = await openNoteMap(browser, { touch: true });
    const openNote = async name => {
      await topicEl(page, name).tap();
      await page.locator('#mm-more').tap();
      await page.locator('.mm-menu-item', { hasText: /^Note$/ }).tap();
      await page.locator('#mm-note').waitFor();
    };
    const done = async () => { await page.getByRole('button', { name: 'Done' }).tap(); await page.locator('#mm-note').waitFor({ state: 'detached' }); };
    const fresh = page.locator('[data-tool="newblock"]');
    // A real tap near the lower edge of what is visible of the room under the last block.
    const tapRest = async () => {
      const room = await page.locator('.mm-note-rest').boundingBox();
      const body = await page.locator('.mm-note-body').boundingBox();
      const bottom = Math.min(room.y + room.height, body.y + body.height);
      check(bottom - room.y >= 95, `96px of room to tap: ${JSON.stringify({ room, body })}`);
      await page.touchscreen.tap(195, bottom - 10);
    };
    // The box is the `at`th block of `count` and holds nothing.
    const emptyBoxAt = async (at, count, message) => {
      const now = await page.evaluate(() => { const all = [...document.querySelectorAll('.mm-block')]; const box = document.querySelector('.mm-block-input'); return { at: box ? all.indexOf(box.parentElement) : -1, count: all.length, value: box && box.value, focused: box === document.activeElement }; });
      check(now.at === at && now.count === count && now.value === '' && now.focused, `${message}: ${JSON.stringify(now)}`);
    };
    const whole = NOTE.replace(/\s+$/, '');

    await openNote('Alpha');
    check(await page.locator('.mm-note-toolbar button').first().getAttribute('aria-label') === 'New block', 'New block is the first button');
    await page.locator('.mm-block .hljs-keyword').first().waitFor();
    await shot(page, 'new-block-toolbar.png');
    await block(page, 'Keep it small').tap();
    await input(page).waitFor();
    const count = await page.locator('.mm-block').count();
    const at = await page.locator('.mm-block-editing').evaluate(node => [...node.parentElement.children].indexOf(node));
    await page.evaluate(() => window.setVisual(500));
    await fresh.tap();
    await emptyBoxAt(at + 1, count + 1, 'the button while editing: an empty block directly below');
    check(await page.evaluate(() => { const box = document.querySelector('.mm-block-input').getBoundingClientRect(); return box.bottom <= document.querySelector('.mm-note-toolbar').getBoundingClientRect().top + 1; }), 'the new block is above the toolbar');
    await shot(page, 'new-block-below.png');
    await fresh.tap();
    await emptyBoxAt(at + 1, count + 1, 'again on an empty block: still one');
    check(puts(server) === 0 && saved('Alpha') === NOTE, 'an empty new block writes nothing');
    await page.keyboard.type('between');
    await page.evaluate(() => window.setVisual(null));
    await done();
    const inserted = NOTE.replace('> Keep it small.', '> Keep it small.\n\nbetween').replace(/\s+$/, '');
    await savedIs('Alpha', inserted, 'the other blocks keep their bytes');

    // Left empty, it goes; nothing edited, the button starts one at the end.
    await openNote('Alpha');
    const size = await page.locator('.mm-block').count();
    await block(page, 'between').tap();
    await fresh.tap();
    await block(page, 'Plan').tap();
    check(await page.locator('.mm-block').count() === size && await page.locator('.mm-block-empty').count() === 0, 'an empty new block is dropped');
    await done();
    await openNote('Alpha');
    await fresh.tap();
    await emptyBoxAt(size, size + 1, 'the button with nothing edited: at the end');
    await done();
    await savedIs('Alpha', inserted, 'and it left nothing');

    // A long note: the room is there after scrolling to its end, also while another block is edited.
    await openNote('Alpha');
    await page.locator('.mm-block .hljs-keyword').first().waitFor();
    await page.locator('.mm-note-body').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await shot(page, 'new-block-room-long.png');
    await tapRest();
    await emptyBoxAt(size, size + 1, 'a tap under a long note');
    await page.keyboard.type('last');
    await page.locator('.mm-note-body').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await tapRest();
    await emptyBoxAt(size + 1, size + 2, 'a tap under the block just written');
    await done();
    await savedIs('Alpha', `${inserted}\n\nlast`, 'the written block is saved');

    // A short note, and Enter twice at the end.
    await openNote('Empty');
    await emptyBoxAt(0, 1, 'an empty note opens its first block');
    await page.keyboard.type('one');
    await tapRest();
    await emptyBoxAt(1, 2, 'a tap under the first block of a new note');
    await page.keyboard.type('two');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await emptyBoxAt(2, 3, 'Enter twice starts the next block');
    await page.keyboard.type('- item');
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter');
    await emptyBoxAt(3, 4, 'Enter after the list ended starts the next block');
    await page.keyboard.type('```\ncode\n\n\nmore');
    check(await input(page).inputValue() === '```\ncode\n\n\nmore', 'inside an open fence Enter stays');
    await done();
    await savedIs('Empty', 'one\n\ntwo\n\n- item\n\n```\ncode\n\n\nmore', 'the blocks written');
    await openNote('Old');
    await tapRest();
    await emptyBoxAt(1, 2, 'a tap under a short note');
    await done();
    check(saved('Old') === 'plain line one\nplain line two\n\n', 'an untouched note stays as it was');
    await context.close();
  },

  async 'computer: starting a new block'(browser) {
    const { context, page, savedIs } = await openNoteMap(browser, { viewport: { width: 1440, height: 900 } });
    await topicEl(page, 'Empty').click();
    await page.keyboard.press('F4');
    await input(page).waitFor();
    const heights = await page.locator('.mm-note-toolbar button').evaluateAll(nodes => new Set(nodes.map(node => node.offsetTop)).size);
    check(heights === 1, `the toolbar of the 440px panel is one row: ${heights}`);
    await page.keyboard.type('one');
    await page.locator('.mm-note-rest').click();
    check(await input(page).inputValue() === '' && await page.locator('.mm-block').count() === 2, 'a click under the block being written starts the next');
    await page.keyboard.type('three');
    await page.keyboard.press('ArrowUp'); // within one line: the caret stays
    await page.locator('.mm-block', { hasText: 'one' }).click();
    await page.locator('[data-tool="newblock"]').click();
    check(await input(page).inputValue() === '' && await page.locator('.mm-block').count() === 3, 'the button: a block below the one edited');
    await shot(page, 'new-block-panel.png');
    await page.keyboard.type('two');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    check(await input(page).inputValue() === '' && await page.locator('.mm-block').count() === 4, 'Enter twice: a block below');
    await page.keyboard.type('between');
    await page.keyboard.press('Escape');
    await savedIs('Empty', 'one\n\ntwo\n\nbetween\n\nthree', 'each in its place');
    await context.close();
  },

  async 'Chinese UI'(browser) {
    const { context, page } = await openNoteMap(browser, { viewport: { width: 1440, height: 900 }, language: 'zh' });
    await topicEl(page, 'Alpha').click();
    await page.keyboard.press('F4');
    await panel(page).waitFor();
    check(await page.locator('[data-tool="bold"]').getAttribute('aria-label') === '\u7c97\u4f53', 'the toolbar is in Chinese');
    check(await page.locator('[data-tool="newblock"]').getAttribute('aria-label') === '\u65b0\u5efa\u5757', 'New block is in Chinese');
    check((await block(page, 'Intro').textContent()).trim() === 'Intro with bold and a site.', 'the note itself is not translated');
    await page.locator('.mm-block .hljs-keyword').first().waitFor();
    await block(page, 'Intro').click();
    await page.locator('[data-tool="heading"]').click();
    await shot(page, 'notes-zh.png');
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
      try { await run(browser); }
      catch (error) { check(false, error.message.split('\n').slice(0, 6).join(' | ')); for (const context of browser.contexts()) await context.close().catch(() => {}); }
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], 'all checks pass');
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('The mind map notes passed.');
})().catch(error => { console.error(error); console.error(failures); process.exit(1); });
