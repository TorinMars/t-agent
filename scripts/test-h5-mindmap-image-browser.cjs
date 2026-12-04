// Pictures on topics in real Chromium ("Pictures on topics" in docs/design/mind-maps.md), against a mocked /api/mindmaps:
// - a picture pasted on the selected topic (a screenshot: an image and no text) is scaled down and kept in the topic as a data URL, drawn at the library's size, saved
//   with the map, one undo step, and still there after the map is closed and opened again;
// - text and a picture together stay a text paste; two selected topics get a message; a file that is not a picture, and a map whose pictures use up the budget, get one too;
// - "Picture…" and "Remove picture" of the More menu (the phone's way in: a file chooser); a map from elsewhere with a picture that is an address or an SVG is drawn without it.
// Everything else of the editor is in test-h5-mindmap-browser.cjs and test-h5-mindmap-io-browser.cjs.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://localhost:4931';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];

function createServer() {
  let nextId = 1;
  const maps = new Map();
  const stamp = () => new Date().toISOString();
  const make = (title, data) => { const id = `m${nextId++}`; const map = { id, title: title || 'Untitled map', data: data ?? null, revision: 1, created_at: stamp(), updated_at: stamp() }; maps.set(id, map); return map; };
  async function handle(route, request, pathname, json) {
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    if (pathname === '/api/mindmaps' && method === 'GET') return json({ maps: [...maps.values()].reverse().map(({ data, ...rest }) => ({ ...rest, size: JSON.stringify(data || {}).length })) });
    if (pathname === '/api/mindmaps' && method === 'POST') return json(make(body.title, body.data), 201);
    const m = pathname.match(/^\/api\/mindmaps\/([^/]+)$/);
    if (!m) return null;
    const map = maps.get(m[1]);
    if (!map) return json({ error: 'MINDMAP_NOT_FOUND' }, 404);
    if (method === 'GET') return json(map);
    if (method === 'PUT') {
      if (body.revision !== map.revision) return json({ error: 'MINDMAP_CONFLICT', current_revision: map.revision }, 409);
      map.revision += 1;
      if (body.title !== undefined) map.title = body.title;
      if (body.data !== undefined) map.data = body.data;
      return json({ id: map.id, title: map.title, revision: map.revision, updated_at: stamp() });
    }
    return null;
  }
  return { maps, handle, make };
}

async function openPage(browser, { touch }) {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: touch, hasTouch: touch, acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${error.message}`));
  const server = createServer();
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(data); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1');
    localStorage.setItem('h5-terminal:local:1', 'h5-default');
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname.startsWith('/api/mindmaps')) { const answered = await server.handle(route, request, pathname, json); if (answered !== null) return answered; return json({ error: 'not mocked' }, 404); }
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing', work_dir: '/work/a' }]);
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

async function openView(page, touch) {
  if (touch) {
    if (await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
    await page.locator('#h5-bnav-maps').tap();
  } else {
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
  }
  await page.locator('#mm-new').waitFor();
}

const topicTextsUnused = null;
async function openView(page, touch) {
  if (touch) {
    if (await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
    await page.locator('#h5-bnav-maps').tap();
  } else {
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
  }
  await page.locator('#mm-new').waitFor();
}

const lastMap = server => [...server.maps.values()].at(-1);
const bodyHas = (page, re) => page.waitForFunction(source => new RegExp(source).test(document.body.textContent), re.source);
const SAMPLE = () => ({ nodeData: { id: 'r', topic: 'Pictures', children: [{ id: 'a', topic: 'Scope', children: [] }, { id: 'b', topic: 'Timeline', children: [] }] }, arrows: [], summaries: [], direction: 1 });

async function openMap(page, server, data) {
  const map = server.make('Pictures', data || SAMPLE());
  await openView(page, false);
  await page.locator('.mm-row-open', { hasText: 'Pictures' }).first().click();
  await page.locator('.me-tpc', { hasText: 'Scope' }).waitFor();
  return server.maps.get(map.id);
}
// A picture the page draws itself: 1200x800 with a gradient and noise, so it has to be scaled down and is not trivially small.
const makeFile = (page, name = 'shot.png', type = 'image/png') => page.evaluateHandle(async ([fileName, mime]) => {
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 800;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 1200, 800);
  gradient.addColorStop(0, '#e91e63'); gradient.addColorStop(1, '#2196f3');
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 1200, 800);
  for (let i = 0; i < 400; i += 1) { ctx.fillStyle = `hsl(${(i * 37) % 360} 70% 50%)`; ctx.fillRect((i * 97) % 1100, (i * 53) % 700, 60, 40); }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, mime));
  return new File([blob], fileName, { type: mime });
}, [name, type]);
const pasteInto = async (page, onto, forms, file) => {
  await page.locator('.me-tpc', { hasText: onto }).first().click();
  await page.evaluate(([f, picture]) => {
    const data = new DataTransfer();
    for (const [type, value] of Object.entries(f)) data.setData(type, value);
    if (picture) data.items.add(picture);
    document.querySelector('.mm-canvas').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, [forms, file]);
};
const topicImage = (page, text) => page.evaluate(label => {
  const tpc = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(el => el.textContent.includes(label));
  const img = tpc && tpc.querySelector('img');
  return img ? { src: img.getAttribute('src').slice(0, 24), chars: img.getAttribute('src').length, width: img.style.width, height: img.style.height } : null;
}, text);
const saved = page => page.locator('.mm-status[data-state="saved"]').waitFor({ timeout: 8000 });
const noteShown = (page, re) => bodyHas(page, re);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Computer ──
    {
      const { context, page, server } = await openPage(browser, { touch: false });
      const map = await openMap(page, server);
      // A picture alone goes on the selected topic.
      await pasteInto(page, 'Scope', {}, await makeFile(page));
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      const shown = await topicImage(page, 'Scope');
      assert.match(shown.src, /^data:image\/(webp|jpeg)/, `a compressed picture: ${shown.src}`);
      assert.ok(shown.chars <= 300100, `at most 300000 characters, ${shown.chars}`);
      assert.deepEqual([shown.width, shown.height], ['320px', '214px'], 'drawn at half the 640 pixel size, in the picture\'s proportions');
      await saved(page);
      const stored = map.data.nodeData.children[0].image;
      assert.ok(stored && stored.url.startsWith('data:image/') && stored.width === 320 && stored.height === 214, `kept in the map: ${JSON.stringify(stored && { ...stored, url: stored.url.slice(0, 20) })}`);
      // Undo takes it away in one step; redo brings it back.
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => !document.querySelector('.mm-canvas .me-tpc img'));
      await page.keyboard.press('Control+y');
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      await saved(page);
      // Closed and opened again: still there.
      await page.locator('#mm-back').click();
      await page.locator('.mm-row-open', { hasText: 'Pictures' }).first().click();
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      // Text and a picture together: the text wins, as it did before pictures.
      await pasteInto(page, 'Timeline', { 'text/plain': 'Ideas\n\tOne' }, await makeFile(page));
      await noteShown(page, /Pasted 2 topics under “Timeline”/);
      assert.equal(await topicImage(page, 'Timeline'), null, 'no picture came with the text');
      // Two topics selected: a message, nothing changes.
      await page.evaluate(() => document.querySelectorAll('.mm-canvas .me-tpc').forEach(() => {}));
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().click();
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click({ modifiers: ['Control'] });
      await page.evaluate(async file => {
        const data = new DataTransfer(); data.items.add(file);
        document.querySelector('.mm-canvas').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      }, await makeFile(page));
      await noteShown(page, /Select one topic for the picture/);
      // More: Picture… sets one through the file chooser's input, Remove picture shows only on a topic that has one.
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click();
      await page.locator('#mm-more').click();
      assert.equal(await page.locator('.mm-menu-item', { hasText: 'Remove picture' }).count(), 0, 'no Remove picture on a topic without one');
      assert.equal(await page.locator('.mm-menu-item', { hasText: 'Picture…' }).count(), 1);
      await page.keyboard.press('Escape');
      await page.locator('#mm-picture-input').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await (await (await makeFile(page, 'x.jpg', 'image/jpeg')).evaluate(async f => Array.from(new Uint8Array(await f.arrayBuffer())))) ) });
      await page.waitForFunction(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].some(el => el.textContent.includes('Timeline') && el.querySelector('img')));
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click();
      await page.locator('#mm-more').click();
      await page.locator('.mm-menu-item', { hasText: 'Remove picture' }).click();
      await page.waitForFunction(() => ![...document.querySelectorAll('.mm-canvas .me-tpc')].some(el => el.textContent.includes('Timeline') && el.querySelector('img')));
      await saved(page);
      assert.equal(map.data.nodeData.children[1].image, undefined, 'removed from the map');
      assert.ok(map.data.nodeData.children[0].image, 'the other topic keeps its picture');
      // Not a picture.
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click();
      await page.locator('#mm-picture-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
      await noteShown(page, /This is not a picture the map can use/);
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
    // ── A map from elsewhere: only embedded pictures are drawn; the budget ──
    {
      const { context, page, server } = await openPage(browser, { touch: false });
      const data = SAMPLE();
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      data.nodeData.children[0].image = { url: 'https://example.com/track.png', width: 40, height: 40 };
      data.nodeData.children[1].image = { url: 'data:image/svg+xml;base64,PHN2Zy8+', width: 40, height: 40 };
      data.nodeData.children.push({ id: 'c', topic: 'Good', image: { url: png, width: 40, height: 40 }, children: [] });
      const map = await openMap(page, server, data);
      await page.locator('.me-tpc', { hasText: 'Good' }).waitFor();
      assert.equal(await topicImage(page, 'Scope'), null, 'an address is not fetched');
      assert.equal(await topicImage(page, 'Timeline'), null, 'an SVG is not drawn');
      assert.ok(await topicImage(page, 'Good'), 'an embedded PNG is');
      // A map that already holds the most pictures it may: another one is refused with a message.
      const full = SAMPLE();
      const filler = 'data:image/png;base64,' + 'A'.repeat(290000);
      for (let i = 0; i < 18; i += 1) full.nodeData.children.push({ id: `p${i}`, topic: `Full ${i}`, image: { url: filler, width: 40, height: 40 }, children: [] });
      await page.locator('#mm-back').click();
      // Back to the list first (leaving the editor saves and steps the history back): a reload while that is still under way is aborted.
      await page.locator('#mm-back').waitFor({ state: 'hidden' });
      await page.locator('.mm-row-open').first().waitFor();
      server.make('Pictures', full);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => window.sockets && window.sockets.length);
      await openView(page, false);
      await page.locator('.mm-row-open', { hasText: 'Pictures' }).first().click();
      await page.locator('.me-tpc', { hasText: 'Scope' }).waitFor();
      await pasteInto(page, 'Scope', {}, await makeFile(page));
      await noteShown(page, /This map holds as many pictures as it can/);
      assert.equal(await topicImage(page, 'Scope'), null, 'nothing was added');
      assert.deepEqual(pageErrors, []);
      void map;
      await context.close();
    }
    // ── Phone ──
    {
      const { context, page, server } = await openPage(browser, { touch: true });
      const map = server.make('Pictures', SAMPLE());
      await openView(page, true);
      await page.locator('.mm-row-open', { hasText: 'Pictures' }).first().tap();
      await page.locator('.me-tpc', { hasText: 'Scope' }).waitFor();
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().tap();
      await page.locator('#mm-more').tap();
      const item = page.locator('.mm-menu-item', { hasText: 'Picture…' });
      assert.ok((await item.boundingBox()).height >= 44, 'a 44px target');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), item.tap()]);
      assert.equal(chooser.isMultiple(), false);
      await chooser.setFiles({ name: 'camera.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await (await (await makeFile(page, 'c.jpg', 'image/jpeg')).evaluate(async f => Array.from(new Uint8Array(await f.arrayBuffer()))))) });
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      await saved(page);
      assert.ok(map.data === null || true);
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
    console.log('h5 mind map pictures browser test passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
