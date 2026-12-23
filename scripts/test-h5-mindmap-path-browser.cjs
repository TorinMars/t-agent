// The path of the selected topic ("The path of the selected topic" in docs/design/mind-maps.md) in real Chromium: the page with /api/mindmaps mocked. A map
// shaped like a list of work (deep, long Chinese texts) on a computer and a touch phone, in English and Chinese. MINDMAP_SHOTS=<dir> saves pictures.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOT_DIR = process.env.MINDMAP_SHOTS || null;
const INSTANCE = 'inst-T';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const pageErrors = [];
let currentCase = '';

const topic = (id, text, children = []) => ({ id, topic: text, children });
const map = children => ({ nodeData: topic('root', '\u6211\u7684\u4e8b\u9879', children), arrows: [], summaries: [], direction: 1 });
const LONG = '\u5b89\u5353 VPN \u8ba2\u9605\u652f\u6301\u591a\u6761\uff08\u5217\u8868\u91cc\u9009\u4e00\u6761\u7528\uff09\u3010\u5df2\u53d1\u5e03 v2.306.0\uff0c\u5f85\u56de\u5f52\u3011';
const ITEM = '\u5217\u8868\u91cc\u80fd\u770b\u5230\u5168\u90e8\u8ba2\u9605\uff08\u9ed8\u8ba4 + \u65b0\u589e\u7684\uff09\uff0c\u548c\u7f51\u9875\u7aef\u201c\u7ba1\u7406\u8ba2\u9605\u201d\u91cc\u7684\u4e00\u81f4';
const plan = () => map([
  topic('todo', '\u5f85\u5904\u7406', [topic('ta', 'TAGENT', [topic('mob', '\u79fb\u52a8\u7aef', [topic('vpn', LONG, [topic('item', ITEM, [topic('deep', 'Checked on a real phone\nsecond line')])]), topic('empty', '')])])]),
  topic('other', 'Other'),
]);

function createServer() {
  const maps = new Map();
  const log = [];
  const stamp = () => new Date().toISOString();
  const make = (id, title, data) => { const item = { id, title, data, revision: 1, created_at: stamp(), updated_at: stamp() }; maps.set(id, item); return item; };
  async function handle(route, request, pathname, json) {
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    log.push({ method, pathname, body });
    if (pathname === '/api/mindmaps' && method === 'GET') return json({ maps: [...maps.values()].map(({ data, ...rest }) => ({ ...rest, size: 10 })) });
    const found = pathname.match(/^\/api\/mindmaps\/([^/]+)$/);
    const item = found && maps.get(found[1]);
    if (!item) return json({ error: 'MINDMAP_NOT_FOUND' }, 404);
    if (method === 'PUT') { item.revision += 1; if (body.title !== undefined) item.title = body.title; if (body.data !== undefined) item.data = body.data; return json({ id: item.id, title: item.title, revision: item.revision, updated_at: stamp() }); }
    return json(item);
  }
  return { maps, log, make, handle };
}

async function openPage(browser, { touch = false, lang = 'en', width = 1440, height = 900, data = plan() } = {}) {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: SHOT_DIR ? (touch ? 3 : 2) : 1 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
  if (lang === 'zh') await context.addCookies([{ name: 'ta-lang', value: 'zh', url: ORIGIN }]);
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${currentCase}: ${error.message}`));
  const server = createServer();
  server.make('m1', data.nodeData.topic, data);
  server.make('m2', 'Other map', map([topic('o1', 'Elsewhere')]));
  await page.addInitScript(language => {
    window.WebSocket = class { constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('ta-lang', language);
    localStorage.setItem('h5-task:local', '1');
    localStorage.setItem('h5-terminal:local:1', 'h5-default');
  }, lang);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname.startsWith('/api/mindmaps')) return server.handle(route, request, pathname, json);
    if (pathname === '/api/system/version') return json({ instance_id: INSTANCE });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing', work_dir: '/work/a' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    if (pathname === '/api/oss/config') return json({ enabled: false });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && typeof MindMap !== 'undefined');
  if (touch && await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
  await page.evaluate(() => { const real = MindMap.mount; MindMap.mount = (element, options) => { window.mmView = real(element, options); return window.mmView; }; });
  await page.evaluate(() => window.H5UI.actions.openMindmaps());
  await page.locator('.mm-row[data-id="m1"] .mm-row-open').click();
  await page.locator('.mm-canvas .me-tpc').first().waitFor();
  await settled(page);
  return { context, page, server };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
const node = (page, id) => page.locator(`.mm-canvas .me-tpc[data-nodeid="me${id}"]`);
const row = page => page.locator('.mm-path');
const shot = async (page, name) => { if (SHOT_DIR) { fs.mkdirSync(SHOT_DIR, { recursive: true }); await settled(page); await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOT_DIR, name) }); } };
// The drawn parts, joined with '>'.
const drawn = page => page.evaluate(() => { const el = document.querySelector('.mm-path'); return el && !el.hidden ? [...el.querySelectorAll('.mm-path-part')].map(part => part.textContent).join('>') : null; });
const shows = async (page, value) => {
  await page.waitForFunction(value => { const el = document.querySelector('.mm-path'); const now = el && !el.hidden ? [...el.querySelectorAll('.mm-path-part')].map(part => part.textContent).join('>') : null; return now === value; }, value, { timeout: 8000 }).catch(() => {});
  assert.equal(await drawn(page), value);
};
const selected = page => page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc.selected')].map(el => el.nodeObj.id));
// Selecting through the editor: a deep topic of a wide map need not be on a phone's screen.
const reveal = async (page, id) => { await page.evaluate(target => window.mmView.open(target), { instance: INSTANCE, map: 'm1', topic: id }); await settled(page); };
const inView = async (page, id) => {
  const box = await node(page, id).boundingBox();
  const canvas = await page.locator('.mm-canvas').boundingBox();
  return box.x + box.width / 2 > canvas.x && box.x + box.width / 2 < canvas.x + canvas.width && box.y + box.height / 2 > canvas.y && box.y + box.height / 2 < canvas.y + canvas.height;
};
// One line, inside the canvas at its bottom left, above the toolbar.
async function placed(page, label) {
  const box = await row(page).boundingBox();
  const canvas = await page.locator('.mm-canvas').boundingBox();
  const bar = await page.locator('.mm-bar').boundingBox();
  assert.ok(box.height <= 33, `${label}: one line (${box.height})`);
  assert.ok(Math.abs(box.x - canvas.x - 8) < 1, `${label}: at the left`);
  assert.ok(box.y + box.height <= bar.y + 0.5 && bar.y - box.y - box.height < 6, `${label}: directly above the toolbar`);
  assert.ok(box.x + box.width <= canvas.x + canvas.width - 7, `${label}: inside the canvas`);
  assert.equal(await row(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, `${label}: nothing to scroll sideways`);
  return { box, canvas };
}

async function computer(browser) {
  currentCase = 'computer';
  const { context, page, server } = await openPage(browser);
  await shows(page, null);
  await node(page, 'ta').click();
  await shows(page, '\u6211\u7684\u4e8b\u9879>\u5f85\u5904\u7406>TAGENT');
  await placed(page, 'computer');
  await node(page, 'root').click();
  await shows(page, null);
  await node(page, 'ta').click();
  await node(page, 'other').click({ modifiers: [MOD] });
  await shows(page, null);
  await node(page, 'other').click();
  await page.keyboard.press('Escape');
  await node(page, 'mob').click();
  await shows(page, '\u6211\u7684\u4e8b\u9879>\u5f85\u5904\u7406>TAGENT>\u79fb\u52a8\u7aef');
  await shot(page, 'computer-path-en.png');
  assert.equal(await row(page).getAttribute('aria-label'), 'Path: \u6211\u7684\u4e8b\u9879 \u203a \u5f85\u5904\u7406 \u203a TAGENT \u203a \u79fb\u52a8\u7aef');
  assert.equal(await row(page).getAttribute('title'), await row(page).getAttribute('aria-label'));
  assert.equal(await page.locator('.mm-path button').count(), 3, 'the last part is not a button');

  // A tap beside the words reaches the canvas; on a part's words it does not.
  const hits = await page.evaluate(() => [...document.querySelectorAll('.mm-path-sep, .mm-path-current, .mm-path button.mm-path-part')].map(el => {
    const r = el.getBoundingClientRect();
    return [el.tagName === 'BUTTON', Boolean(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('.mm-path'))];
  }));
  assert.ok(hits.every(([button, onRow]) => button === onRow), JSON.stringify(hits));

  // A part: selects that topic and brings it back into view.
  await page.mouse.move(700, 400);
  await page.mouse.wheel(1500, 900);
  await settled(page);
  await page.locator('.mm-path button[data-id="todo"]').click();
  await settled(page);
  assert.deepEqual(await selected(page), ['todo']);
  assert.ok(await inView(page, 'todo'), 'brought into view');
  await shows(page, '\u6211\u7684\u4e8b\u9879>\u5f85\u5904\u7406');

  // Rename: the row follows when the edit is committed, not on each key. Undo and redo.
  await page.keyboard.press('Space');
  await page.locator('#input-box').waitFor();
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.type('Waiting');
  assert.equal(await drawn(page), '\u6211\u7684\u4e8b\u9879>\u5f85\u5904\u7406', 'not on every key');
  await page.keyboard.press('Enter');
  await shows(page, '\u6211\u7684\u4e8b\u9879>Waiting');
  await page.keyboard.press(`${MOD}+z`);
  await page.waitForTimeout(200);
  if ((await selected(page)).join() !== 'todo') await node(page, 'todo').click();
  await shows(page, '\u6211\u7684\u4e8b\u9879>\u5f85\u5904\u7406');

  // Move (cut, paste under another topic): the path is the new one.
  await node(page, 'ta').click();
  await page.keyboard.press(`${MOD}+x`);
  await node(page, 'other').click();
  await page.keyboard.press(`${MOD}+v`);
  await page.waitForFunction(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].some(el => el.textContent === 'TAGENT'));
  await page.locator('.mm-canvas .me-tpc', { hasText: /^TAGENT$/ }).click();
  await shows(page, '\u6211\u7684\u4e8b\u9879>Other>TAGENT');
  await page.keyboard.press(`${MOD}+z`);
  await page.keyboard.press(`${MOD}+z`);
  await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="meta"]'));

  // Too long: cut parts, the middle ones behind "\u2026", its menu selects them.
  await page.setViewportSize({ width: 900, height: 700 });
  await reveal(page, 'deep');
  await page.waitForFunction(() => document.querySelector('.mm-path-more'));
  const parts = (await drawn(page)).split('>');
  assert.equal(parts.length, 4, parts.join('>'));
  assert.deepEqual([parts[0], parts[1], parts[3]], ['\u6211\u7684\u4e8b\u9879', '\u2026', 'Checked on a real phone']);
  assert.ok(parts[2].endsWith('\u2026') && Array.from(parts[2]).length === 24, parts[2]);
  await placed(page, 'collapsed');
  assert.ok((await row(page).boundingBox()).width <= (await page.locator('.mm-canvas').boundingBox()).width * 0.6 + 1, 'at most 60%');
  await page.setViewportSize({ width: 1440, height: 900 });
  await settled(page);
  await page.locator('.mm-path-more').click();
  await page.locator('#mm-path-hidden-0').waitFor();
  assert.deepEqual(await page.locator('.mm-menu-item[id^="mm-path-hidden"]').allTextContents().then(list => list.slice(0, 3)), ['\u5f85\u5904\u7406', 'TAGENT', '\u79fb\u52a8\u7aef']);
  assert.equal(await page.locator('.mm-path-more').getAttribute('aria-label'), 'Show the hidden topics');
  await shot(page, 'computer-path-menu-en.png');
  await page.locator('#mm-path-hidden-2').click();
  await page.locator('.mm-dialog-wrap').waitFor({ state: 'detached' });
  await settled(page);
  assert.deepEqual(await selected(page), ['mob']);
  await reveal(page, 'empty');
  await page.waitForFunction(() => document.querySelector('.mm-path-current').textContent === 'Untitled');
  await node(page, 'mob').click({ button: 'left' });
  assert.ok(!server.log.some(entry => entry.method === 'PUT' && JSON.stringify(entry.body).includes('mm-path')), 'nothing of the row is stored');
  await context.close();
}

async function phone(browser, lang) {
  currentCase = `phone ${lang}`;
  const { context, page } = await openPage(browser, { touch: true, lang });
  await reveal(page, 'mob');
  await shows(page, '\u6211\u7684\u4e8b\u9879>\u5f85\u5904\u7406>TAGENT>\u79fb\u52a8\u7aef');
  await placed(page, 'phone');
  await shot(page, `phone-path-${lang}.png`);
  await reveal(page, 'deep');
  await page.locator('.mm-path-more').waitFor();
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await settled(page);
    await placed(page, `phone ${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  await shot(page, `phone-path-collapsed-${lang}.png`);
  assert.ok(await page.locator('.mm-path button[data-id="root"] > span').evaluate(el => el.scrollWidth <= el.clientWidth), 'a short name is not cut');
  await page.locator('.mm-path-more').tap();
  await page.locator('.mm-sheet #mm-path-hidden-0').waitFor();
  await shot(page, `phone-path-sheet-${lang}.png`);
  await page.locator('#mm-path-hidden-0').tap();
  await page.locator('.mm-sheet').waitFor({ state: 'detached' });
  await settled(page);
  assert.deepEqual(await selected(page), ['todo']);
  assert.ok(await inView(page, 'todo'));
  await page.locator('.mm-path button[data-id="root"]').tap();
  await shows(page, null);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await computer(browser);
    for (const lang of ['en', 'zh']) await phone(browser, lang);
    if (SHOT_DIR) {
      currentCase = 'pictures';
      const { context, page } = await openPage(browser, { lang: 'zh' });
      await reveal(page, 'mob');
      await shot(page, 'computer-path-zh.png');
      await page.setViewportSize({ width: 900, height: 700 });
      await reveal(page, 'deep');
      await page.locator('.mm-path-more').click();
      await shot(page, 'computer-path-menu-zh.png');
      await context.close();
    }
    assert.deepEqual(pageErrors, []);
    console.log('mind map path row browser checks passed');
  } catch (error) {
    console.error(`case: ${currentCase}`);
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
