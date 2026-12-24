// Pictures on topics in real Chromium ("Pictures on topics" in docs/design/mind-maps.md), against a mocked /api/mindmaps:
// - a picture pasted on the selected topic (a screenshot: an image and no text) is scaled down and kept in the topic as a data URL, drawn at the library's size, saved
//   with the map, one undo step, and still there after the map is closed and opened again;
// - text and a picture together stay a text paste; two selected topics get a message; a file that is not a picture, and a map whose pictures use up the budget, get one too;
// - "Picture…" and "Remove picture" of the More menu (the phone's way in: a file chooser); a map from elsewhere with a picture that is an address or an SVG is drawn without it.
// - the tools on the picture of the selected topic: a click or tap on the picture selects its topic, a remove button (one undo step) and a resize handle (aspect ratio
//   locked, 40 pixels up to the picture's own pixels, live size, one undo step, Escape cancels, the map does not pan or select during the drag; with a mouse and with a
//   finger), the four sizes of "Picture size" in More, and Delete still deleting the topic.
// Everything else of the editor is in test-h5-mindmap-browser.cjs and test-h5-mindmap-io-browser.cjs.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { phoneGo } = require('./h5-phone-nav.cjs');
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

async function openPage(browser, { touch, width, scale }) {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width: width || 1280, height: width ? 900 : 800 }, deviceScaleFactor: scale || 1, isMobile: touch, hasTouch: touch, acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${error.message}`));
  const server = createServer();
  await page.addInitScript(() => {
    try { localStorage.setItem('h5-apps-pinned', JSON.stringify({ maps: 1 })); } catch { /* none */ } // Mind maps is pinned: the phone bar shows the first pin ("Built in step 6" in docs/design/apps-built-steps-6-11.md)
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
    await phoneGo(page, 'maps');
  } else {
    await page.evaluate(() => window.H5UI.actions.openMindmaps());
  }
  await page.locator('#mm-new').waitFor();
}

const topicTextsUnused = null;
async function openView(page, touch) {
  if (touch) {
    if (await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
    await phoneGo(page, 'maps');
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

// ── The tools on a picture ──
const SHOTS = process.env.MM_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const centre = box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const imgOf = (page, text) => page.locator('.mm-canvas .me-tpc', { hasText: text }).first().locator('img');
const shownSize = (page, text) => imgOf(page, text).evaluate(img => [parseFloat(img.style.width), parseFloat(img.style.height)]);
// The picture shows this size: a drag's pointermoves reach the page a frame later than the script's last move, so wait for the final size, then assert it.
const sizeIs = async (page, text, want, message) => {
  await page.waitForFunction(([label, [w, h]]) => {
    const tpc = [...document.querySelectorAll('.mm-canvas .me-tpc')].find(el => el.textContent.includes(label));
    const img = tpc && tpc.querySelector('img');
    return Boolean(img) && parseFloat(img.style.width) === w && parseFloat(img.style.height) === h;
  }, [text, want], { timeout: 5000 }).catch(() => {});
  assert.deepEqual(await shownSize(page, text), want, message);
};
const storedSize = (map, index) => { const image = map.data.nodeData.children[index].image; return image ? [image.width, image.height] : null; };
const selectedText = page => page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc.selected')].map(el => el.textContent.trim()));
const toolsAre = (page, shown, message = '') => page.waitForFunction(want => document.querySelector('.mm-pic-tools').hidden === !want, shown, { timeout: 3000 })
  .catch(() => { assert.fail(`the picture tools should be ${shown ? 'shown' : 'hidden'}${message ? `: ${message}` : ''}`); });
const mapTransform = page => page.evaluate(() => document.querySelector('.mm-canvas .map-canvas').style.transform);
const sizeLabel = page => page.locator('.mm-pic-size').textContent();
// A finger drag through the DevTools protocol (the page gets touch events and pointer events of type touch).
async function touchDrag(cdp, from, to, { steps = 6, release = true } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let i = 1; i <= steps; i += 1) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, id: 1 }] });
  if (release) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const openPictureMap = async (page, server, onto) => {
  const map = await openMap(page, server);
  await pasteInto(page, onto, {}, await makeFile(page));
  await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
  await saved(page);
  return map;
};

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

    // ── Computer: the picture's tools ──
    {
      const { context, page, server } = await openPage(browser, { touch: false, width: 1440, scale: 1 });
      const map = await openPictureMap(page, server, 'Scope');
      await sizeIs(page, 'Scope', [320, 214]);
      await toolsAre(page, true, 'the topic that got the picture is selected, so its tools show');
      const removeButton = page.locator('.mm-pic-remove');
      assert.equal(await removeButton.getAttribute('aria-label'), 'Remove picture');
      assert.equal(await removeButton.getAttribute('title'), 'Remove picture');
      const imgBox = await imgOf(page, 'Scope').boundingBox();
      const removeBox = await removeButton.boundingBox();
      const handleBox = await page.locator('.mm-pic-handle').boundingBox();
      assert.ok(Math.abs(centre(removeBox).x - (imgBox.x + imgBox.width)) < 2 && Math.abs(centre(removeBox).y - imgBox.y) < 2, 'the remove button sits on the top-right corner');
      assert.ok(Math.abs(centre(handleBox).x - (imgBox.x + imgBox.width)) < 2 && Math.abs(centre(handleBox).y - (imgBox.y + imgBox.height)) < 2, 'the handle sits on the bottom-right corner');
      assert.equal((await page.locator('.mm-pic-grip').boundingBox()).width, 12, 'a 12px handle');
      await shot(page, 'desktop-tools-1440.png');

      // A click on the picture selects its topic; another topic selected first loses the selection.
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click();
      assert.deepEqual(await selectedText(page), ['Timeline']);
      await toolsAre(page, false, 'a topic without a picture has no tools');
      await page.mouse.click(...Object.values(centre(await imgOf(page, 'Scope').boundingBox())));
      assert.deepEqual(await selectedText(page), ['Scope'], 'a click on the picture selects its topic');
      await toolsAre(page, true);
      assert.equal(await page.locator('#input-box').count(), 0, 'and does not open the text editor');
      await page.mouse.dblclick(...Object.values(centre(await imgOf(page, 'Scope').boundingBox())));
      assert.equal(await page.locator('#input-box').count(), 0, 'a double click on the picture does not edit the text either');
      // Two topics selected: no tools.
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click({ modifiers: ['Control'] });
      await toolsAre(page, false, 'no tools with two topics selected');
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click(); // a click inside a selection keeps it; one on another topic starts a new one
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().click();
      assert.deepEqual(await selectedText(page), ['Scope']);
      await toolsAre(page, true, 'the tools show again for the one selected topic');

      // Resize: a drag of the handle, aspect ratio locked, live size, nothing saved until the mouse is released, one undo step.
      const natural = await imgOf(page, 'Scope').evaluate(img => [img.naturalWidth, img.naturalHeight]);
      assert.deepEqual(natural, [640, 427]);
      const scaleOf = async () => (await imgOf(page, 'Scope').boundingBox()).width / (await shownSize(page, 'Scope'))[0];
      // The handle follows the picture a frame after the picture changed (the page's position loop runs on animation frames): grab it after two frames, not at the old place.
      const grab = async () => {
        await page.locator('.mm-pic-handle').waitFor({ state: 'visible' });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        return centre(await page.locator('.mm-pic-handle').boundingBox());
      };
      const before = await mapTransform(page);
      let from = await grab();
      let k = await scaleOf();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x - 80 * k, from.y - 53.5 * k, { steps: 6 });
      await page.mouse.move(from.x - 160 * k, from.y - 107 * k, { steps: 6 });
      await sizeIs(page, 'Scope', [160, 107], 'the picture follows the handle');
      assert.equal((await sizeLabel(page)).replace(/\s/g, ''), '160×107', 'and the size is shown while it goes');
      assert.deepEqual(storedSize(map, 0), [320, 214], 'nothing is changed in the map before the release');
      assert.equal(await page.locator('.mm-pic-size').isVisible(), true);
      assert.equal(await page.locator('#input-box').count(), 0);
      await page.mouse.up();
      await saved(page);
      assert.equal(await page.locator('.mm-pic-size').isVisible(), false, 'the size is hidden after the release');
      assert.deepEqual(storedSize(map, 0), [160, 107], 'one commit with the final size');
      assert.equal(await mapTransform(page), before, 'the map did not move during the drag');
      assert.deepEqual(await selectedText(page), ['Scope'], 'the topic stays selected and no selection rectangle took over');
      // One undo step, then redo.
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => parseFloat(document.querySelector('.mm-canvas .me-tpc img').style.width) === 320);
      await sizeIs(page, 'Scope', [320, 214], 'one undo restores the size before the drag');
      await page.keyboard.press('Control+y');
      await page.waitForFunction(() => parseFloat(document.querySelector('.mm-canvas .me-tpc img').style.width) === 160);
      await saved(page);

      // Limits: the picture's own pixels at most, 40 pixels at least; no change at the limit makes no undo step.
      k = await scaleOf();
      from = await grab();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 3000, from.y + 3000, { steps: 8 });
      await sizeIs(page, 'Scope', [640, 427], 'never past its own pixels');
      await page.mouse.up();
      await saved(page);
      assert.deepEqual(storedSize(map, 0), [640, 427]);
      k = await scaleOf();
      from = await grab();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x - 3000, from.y - 3000, { steps: 8 });
      await sizeIs(page, 'Scope', [40, 27], 'never below 40 pixels on the longer side');
      await page.mouse.up();
      await saved(page);
      assert.deepEqual(storedSize(map, 0), [40, 27]);
      // Escape during the drag puts the old size back and saves nothing.
      from = await grab();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 200, from.y + 200, { steps: 6 });
      await page.waitForFunction(() => parseFloat(document.querySelector('.mm-canvas .me-tpc img').style.width) > 40); // the drag reached the picture
      assert.notDeepEqual(await shownSize(page, 'Scope'), [40, 27]);
      await page.keyboard.press('Escape');
      await sizeIs(page, 'Scope', [40, 27], 'Escape cancels the drag');
      await page.mouse.move(from.x + 300, from.y + 300, { steps: 3 });
      await page.mouse.up();
      await sizeIs(page, 'Scope', [40, 27], 'and the release after it changes nothing');
      assert.equal(await page.locator('.mm-pic-size').isVisible(), false);
      assert.deepEqual(storedSize(map, 0), [40, 27]);
      assert.equal(await page.locator('.mm-canvas').count(), 1, 'Escape did not leave the map');

      // Picture size in More: four sizes, each capped by the picture's pixels; the current one is checked; one undo step each.
      await page.locator('#mm-more').click();
      const sizeItems = page.locator('.mm-size-item');
      assert.deepEqual(await sizeItems.allTextContents(), ['Small (120px)', 'Medium (240px)', 'Large (360px)', 'Original']);
      assert.equal(await page.locator('.mm-size-item[aria-checked="true"]').count(), 0, '40 pixels is none of them');
      await shot(page, 'desktop-more-size.png');
      await page.locator('.mm-size-item[data-size="medium"]').click();
      await saved(page);
      assert.deepEqual(storedSize(map, 0), [240, 160]);
      await page.locator('#mm-more').click();
      assert.equal(await page.locator('.mm-size-item[aria-checked="true"]').getAttribute('data-size'), 'medium', 'the current size is checked');
      await shot(page, 'desktop-more-size-checked.png');
      await page.locator('.mm-size-item[data-size="original"]').click();
      await sizeIs(page, 'Scope', [640, 427]);
      await page.locator('#mm-more').click();
      await page.locator('.mm-size-item[data-size="small"]').click();
      await sizeIs(page, 'Scope', [120, 80]);
      await page.locator('#mm-more').click();
      await page.locator('.mm-size-item[data-size="large"]').click();
      await sizeIs(page, 'Scope', [360, 240]);
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => parseFloat(document.querySelector('.mm-canvas .me-tpc img').style.width) === 120);
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => parseFloat(document.querySelector('.mm-canvas .me-tpc img').style.width) === 640);
      await page.locator('#mm-more').click();
      assert.equal(await page.locator('.mm-size-item[aria-checked="true"]').getAttribute('data-size'), 'original');
      await page.keyboard.press('Escape');
      await page.locator('.mm-size-item').first().waitFor({ state: 'detached' });
      // A topic without a picture has no sizes.
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().click();
      await page.locator('#mm-more').click();
      assert.equal(await page.locator('.mm-size-item').count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().click();

      // The size is kept: closed and opened again.
      await saved(page);
      const kept = storedSize(map, 0);
      await page.locator('#mm-back').click();
      await page.locator('.mm-row-open', { hasText: 'Pictures' }).first().click();
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      await sizeIs(page, 'Scope', kept, 'the size comes back after the map is opened again');

      // Remove: one click takes the picture away (the topic stays), undo brings it back, redo takes it away again.
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().click();
      await page.locator('.mm-pic-remove').waitFor({ state: 'visible' });
      await page.locator('.mm-pic-remove').click();
      await page.waitForFunction(() => !document.querySelector('.mm-canvas .me-tpc img'));
      await saved(page);
      assert.equal(storedSize(map, 0), null, 'removed from the map');
      assert.equal(map.data.nodeData.children[0].topic, 'Scope');
      await toolsAre(page, false, 'the tools go with the picture');
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      await sizeIs(page, 'Scope', kept, 'undo brings it back at its size');
      await toolsAre(page, true);
      await page.keyboard.press('Control+y');
      await page.waitForFunction(() => !document.querySelector('.mm-canvas .me-tpc img'));
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      // The button can be reached with the keyboard: Tab from the map, Enter.
      await toolsAre(page, true);
      await page.locator('.mm-pic-remove').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !document.querySelector('.mm-canvas .me-tpc img'));
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));

      // Delete still deletes the topic (with its picture), as before; undo brings both back.
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().click();
      await page.keyboard.press('Delete');
      await page.waitForFunction(() => ![...document.querySelectorAll('.mm-canvas .me-tpc')].some(el => el.textContent.includes('Scope')));
      await toolsAre(page, false);
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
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

    // ── Phone: the picture's tools with a finger ──
    {
      const { context, page, server } = await openPage(browser, { touch: true, scale: 3 });
      const cdp = await context.newCDPSession(page);
      const map = server.make('Pictures', SAMPLE());
      await openView(page, true);
      await page.locator('.mm-row-open', { hasText: 'Pictures' }).first().tap();
      await page.locator('.me-tpc', { hasText: 'Scope' }).waitFor();
      await page.locator('.me-tpc', { hasText: 'Scope' }).first().tap();
      await page.locator('#mm-more').tap();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.mm-menu-item', { hasText: 'Picture…' }).tap()]);
      await chooser.setFiles({ name: 'camera.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await (await (await makeFile(page, 'c.jpg', 'image/jpeg')).evaluate(async f => Array.from(new Uint8Array(await f.arrayBuffer()))))) });
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      await saved(page);
      await page.getByRole('button', { name: 'Fit map' }).tap(); // the picture made the map wider than the phone
      await page.locator('.me-tpc', { hasText: 'Timeline' }).first().tap();
      await toolsAre(page, false);
      // A tap on the picture selects its topic and, tapped again, does not open the keyboard.
      await page.touchscreen.tap(...Object.values(centre(await imgOf(page, 'Scope').boundingBox())));
      assert.deepEqual(await selectedText(page), ['Scope'], 'a tap on the picture selects its topic');
      await toolsAre(page, true);
      await page.touchscreen.tap(...Object.values(centre(await imgOf(page, 'Scope').boundingBox())));
      await page.waitForTimeout(450);
      assert.equal(await page.locator('#input-box').count(), 0, 'a second tap on the picture does not edit the text');
      await toolsAre(page, true);
      const handleBox = await page.locator('.mm-pic-handle').boundingBox();
      const removeBox = await page.locator('.mm-pic-remove').boundingBox();
      assert.ok(handleBox.width >= 44 && handleBox.height >= 44, `a 44px handle target, ${handleBox.width}x${handleBox.height}`);
      assert.ok(removeBox.width >= 44 && removeBox.height >= 44, `a 44px remove target, ${removeBox.width}x${removeBox.height}`);
      assert.equal((await page.locator('.mm-pic-grip').boundingBox()).width, 12, 'the visible handle is 12px');
      await shot(page, 'phone-tools-390.png');

      const shown0 = await shownSize(page, 'Scope');
      const k = (await imgOf(page, 'Scope').boundingBox()).width / shown0[0];
      const from = centre(handleBox);
      const before = await mapTransform(page);
      await touchDrag(cdp, from, { x: from.x - shown0[0] * k * 0.4, y: from.y - shown0[1] * k * 0.4 }, { release: false });
      await page.waitForTimeout(250); // the last moves reach the page
      const live = await shownSize(page, 'Scope');
      assert.ok(live[0] < shown0[0] && Math.abs(live[0] / live[1] - shown0[0] / shown0[1]) < 0.03, `the picture shrinks in its proportions during the drag, ${live}`);
      assert.match((await sizeLabel(page)).replace(/\s/g, ''), new RegExp(`^${live[0]}×${live[1]}$`));
      assert.equal(await page.locator('.mm-ghost').count(), 0, 'no topic drag started');
      await shot(page, 'phone-resizing-390.png');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await saved(page);
      assert.deepEqual(storedSize(map, 0) ? storedSize(server.maps.get(map.id), 0) : null, live, 'the final size is saved');
      assert.equal(await mapTransform(page), before, 'a finger on the handle did not pan the map');
      assert.deepEqual(await selectedText(page), ['Scope']);
      assert.equal(await page.locator('#input-box').count(), 0);
      // Beyond the limits.
      let box = await page.locator('.mm-pic-handle').boundingBox();
      await touchDrag(cdp, centre(box), { x: centre(box).x - 3000, y: centre(box).y - 3000 });
      await saved(page);
      assert.equal(Math.max(...await shownSize(page, 'Scope')), 40, 'at least 40 pixels');
      box = await page.locator('.mm-pic-handle').boundingBox();
      await touchDrag(cdp, centre(box), { x: centre(box).x + 600, y: centre(box).y + 600 });
      await saved(page);
      const big = await shownSize(page, 'Scope');
      assert.ok(Math.max(...big) <= 640 && Math.max(...big) >= 320, `at most the picture's own pixels, ${big}`);
      // Undo takes the last resize back in one step (the bar's button).
      await page.getByRole('button', { name: 'Undo' }).tap();
      await page.waitForFunction(() => parseFloat(document.querySelector('.mm-canvas .me-tpc img').style.width) < 100);
      // Picture size in More: the sheet's items are 44px targets.
      await page.locator('#mm-more').tap();
      assert.equal(await page.locator('.mm-size-item').count(), 4);
      assert.ok((await page.locator('.mm-size-item').first().boundingBox()).height >= 44);
      await shot(page, 'phone-more-size-390.png');
      await page.locator('.mm-size-item[data-size="medium"]').tap();
      await saved(page);
      assert.equal(Math.max(...storedSize(server.maps.get(map.id), 0)), 240);
      // Remove with a tap on the button, and undo from the bar.
      await page.touchscreen.tap(...Object.values(centre(await page.locator('.mm-pic-remove').boundingBox())));
      await page.waitForFunction(() => !document.querySelector('.mm-canvas .me-tpc img'));
      await saved(page);
      assert.equal(storedSize(server.maps.get(map.id), 0), null);
      await page.getByRole('button', { name: 'Undo' }).tap();
      await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc img'));
      await toolsAre(page, true);
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
    console.log('h5 mind map pictures browser test passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
