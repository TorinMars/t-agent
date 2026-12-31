'use strict';
// Files an answer references ("Files in an answer" in docs/design/claude-chat-page.md), against the shipped page and a stand-in engine that serves
// real files through the /api/fs router: the thumbnail frames, the row's height, a web picture only after its tap, the viewer and the file chips, at
// 390px (touch) and 1440px. SCREENSHOTS=<folder> writes pictures.
const assert = require('node:assert/strict');
const { held: holdPress } = require('./h5-press-helper.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { createFsReadRouter } = require('../routes/fs-read');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };

// A small PNG of two colours.
function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) row.set((x + y) % 80 < 40 ? [r, g, b] : [40, 40, 48], 1 + x * 3);
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-files-')));
const file = (name, data) => { fs.writeFileSync(path.join(dir, name), data); return path.join(dir, name); };
const BEFORE = file('before.png', png(360, 240, [66, 165, 245]));
file('after.png', png(120, 240, [102, 187, 106]));
// The sizes of the owner's report (2026-12-28): a phone screenshot and a strip.
file('tall.png', png(780, 1688, [255, 167, 38]));
file('strip.png', png(780, 96, [171, 71, 188]));
file('hair.png', png(2000, 20, [38, 166, 154]));
const VIDEO = file('demo.mp4', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(300000)]));
const PDF = file('report.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2000)]));
fs.mkdirSync(path.join(dir, 'my notes'));
const NOTES = file('my notes/run log.txt', 'line\n'.repeat(5000));
const CODE = file('chat-rows.jsx', 'x\n'.repeat(600));
const WEB = 'https://pictures.example.com/cat.png?q=1';
const OWN = 'https://files.example.com/uploads/shot.png';
const ANSWER = [
  'Here is the change.', '',
  `![Before](${BEFORE})`, '![After](after.png)', '',
  `The row is drawn in [chat-rows.jsx:516](${CODE}:516), and the list keeps its place when it does.`, '',
  `[The recording](${VIDEO}) [The report](${PDF}) [Gone](${dir}/gone.mp4) [The log](<${NOTES}>)`, '',
  `![Lost](${dir}/lost.png)`, '',
  `![A cat](${WEB})`,
].join('\n');

function createEngine() {
  const history = [
    { uuid: fx.uuid(1), type: 'user', parent_tool_use_id: null, timestamp: new Date(fx.at(1)).toISOString(), message: { role: 'user', content: 'Show me.' } },
    { uuid: fx.uuid(2), type: 'assistant', parent_tool_use_id: null, timestamp: new Date(fx.at(2)).toISOString(), message: { id: 'msg_f', role: 'assistant', content: [fx.text(ANSWER)] } },
  ];
  const chat = fx.createChatStub({ history, info: { ...fx.INFO, cwd: dir } });
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.use('/api/fs', createFsReadRouter({ reader: require('../services/fs-read').createFsReader({ terminalUser: () => null }) }));
  app.get('/api/oss/config', (req, res) => res.json({ uploadProvider: 'oss', providers: { oss: { publicBaseUrl: 'https://files.example.com/uploads' } } }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: dir }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: dir }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: dir }]));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  // The file viewer reads a file inside the working directory through the task file API.
  app.get('/api/tasks/1/files/content', (req, res) => res.json({ content: fs.readFileSync(path.join(dir, String(req.query.path)), 'utf8') }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

async function openChat(page, wide) {
  const answer = page.locator('#h5-terminal .h5-chat-answer').first();
  await page.waitForTimeout(500);
  if (!(await answer.isVisible())) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    await task.waitFor(WAIT);
    await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.or(answer).first().waitFor(WAIT);
    if (!(await answer.isVisible())) await (wide ? row.click() : row.tap());
  }
  await answer.waitFor(WAIT);
}

async function check(browser, base, wide) {
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  const web = [];
  const reads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().includes('/api/fs/')) reads.push(`${request.method()} ${request.url().split('/api/fs/')[1].split('?')[0]} ${decodeURIComponent(request.url().split('path=')[1] || '')}`); });
  // The web pictures are answered here, and every request for them is counted.
  await context.route(/^https:\/\/(pictures|files)\.example\.com\//, route => { web.push(route.request().url()); return route.fulfill({ contentType: 'image/png', body: png(200, 100, [239, 83, 80]) }); });
  // The local pictures are held back, to measure the frames before they arrive.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await context.route(/\/api\/fs\/image\?/, async route => { await held; await route.continue(); });
  await page.goto(`${base}/h5`);
  await openChat(page, wide);
  const answer = page.locator('#h5-terminal .h5-chat-answer').first();
  const frames = answer.locator('.h5-chat-frame');
  await answer.locator('.h5-chat-file').nth(3).waitFor(WAIT);
  await answer.locator('.h5-chat-web').waitFor(WAIT);
  await answer.locator('img').first().waitFor({ state: 'attached', ...WAIT });
  await settled(page);
  const heights = () => frames.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
  const rowHeight = () => answer.evaluate(node => node.getBoundingClientRect().height);
  assert.equal(await frames.count(), 3);
  // The missing picture has no held answer of its own; wait for its words before the row is measured.
  const before = await heights();
  assert.deepEqual(before, [120, 120, 120]);
  release();
  await answer.locator('.h5-chat-frame[data-missing]').waitFor(WAIT);
  await page.waitForFunction(() => [...document.querySelectorAll('#h5-terminal .h5-chat-frame img')].every(image => image.complete && image.naturalWidth), null, WAIT);
  await settled(page);
  assert.deepEqual(await heights(), [120, 120, 120]);
  const tall = await rowHeight();
  assert.match(await answer.locator('.h5-chat-frame[data-missing]').textContent(), /File not found|File does not exist/);
  const widths = await frames.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  assert.ok(Math.abs(widths[0] - 179) <= 3, `the wide picture's frame follows its ratio: ${widths[0]}`);
  assert.equal(widths[1], 80, 'the least width');
  const [first, second] = await frames.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()));
  assert.ok(Math.abs(first.top - second.top) < 1, 'side by side');
  // Chips: their height, names, sizes and the missing one.
  const chips = answer.locator('.h5-chat-file');
  await answer.locator('.h5-chat-file[data-missing]').waitFor(WAIT);
  await answer.locator('.h5-chat-file-size').nth(1).waitFor(WAIT);
  assert.deepEqual(await chips.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)), Array(4).fill(wide ? 32 : 44));
  assert.match(await chips.nth(0).textContent(), /The recording293 KB/);
  assert.match(await chips.nth(1).textContent(), /The report2 KB/);
  assert.match(await chips.nth(2).textContent(), /Gone(File not found|File does not exist)/);
  assert.ok(await chips.nth(2).isDisabled());
  assert.equal(await chips.nth(3).textContent(), 'The log');
  // What was asked: a HEAD for each video, audio and PDF chip, nothing for another file or for a link in a sentence.
  assert.deepEqual(reads.filter(read => !read.includes(' image ')).sort(), [`HEAD raw ${dir}/gone.mp4`, `HEAD raw ${VIDEO}`, `HEAD raw ${PDF}`].sort());
  // The link in the sentence is text of its paragraph: the lines keep their height.
  const link = answer.locator('a.h5-chat-filelink');
  assert.equal(await link.count(), 1);
  const lines = await link.evaluate(node => {
    const block = node.closest('p');
    const written = block.innerHTML;
    const height = block.getBoundingClientRect().height;
    const line = parseFloat(getComputedStyle(block).lineHeight);
    node.replaceWith(node.textContent);
    const bare = block.getBoundingClientRect().height;
    block.innerHTML = written;
    return { height, bare, line };
  });
  assert.ok(Math.abs(lines.height - lines.bare) < 0.5 && lines.height % lines.line < 0.5, JSON.stringify(lines));
  assert.ok(Math.abs(await rowHeight() - tall) < 1, 'the row did not change its height');
  // A held press tints the link's text until release.
  const pressedLink = await holdPress(page, link, `filelink-${wide ? 'computer' : 'phone'}`);
  assert.match(pressedLink.down, /linear-gradient/, 'a file link tints while held');
  assert.equal(pressedLink.up, 'none');
  // The web picture: nothing left the page yet.
  assert.deepEqual(web, []);
  assert.equal(await answer.locator('.h5-chat-web').textContent(), 'Show picture from pictures.example.com');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, wide ? 'computer-1440.png' : 'phone-390.png') });
  const press = locator => (wide ? locator.click() : locator.tap());
  await press(answer.locator('.h5-chat-web'));
  await until(() => web.length === 1, 'the web picture is asked for after the tap');
  await frames.nth(3).waitFor(WAIT);
  assert.equal((await heights())[3], 120);
  // The viewer: all pictures of the answer that can be shown.
  await press(frames.nth(0));
  await page.locator('#h5-viewer-count').waitFor(WAIT);
  assert.equal(await page.locator('#h5-viewer-count').textContent(), '1 / 3');
  await settled(page);
  if (SHOTS && !wide) await page.screenshot({ path: path.join(SHOTS, 'phone-390-viewer.png') });
  await press(page.locator('#h5-viewer-close'));
  await page.locator('#h5-viewer').waitFor({ state: 'detached', ...WAIT });
  await frames.nth(1).focus();
  await page.keyboard.press('Enter');
  await page.locator('#h5-viewer-count').waitFor(WAIT);
  assert.equal(await page.locator('#h5-viewer-count').textContent(), '2 / 3');
  // The arrow keys go through the pictures.
  await page.keyboard.press('ArrowRight');
  await until(async () => (await page.locator('#h5-viewer-count').textContent()) === '3 / 3', 'ArrowRight shows the next picture', 3000);
  await page.keyboard.press('ArrowLeft');
  await until(async () => (await page.locator('#h5-viewer-count').textContent()) === '2 / 3', 'ArrowLeft shows the one before', 3000);
  await page.keyboard.press('Escape');
  await page.locator('#h5-viewer').waitFor({ state: 'detached', ...WAIT });
  // A tap on the video chip opens the file viewer on it.
  await press(chips.nth(0));
  await page.locator('#h5-design-title').waitFor(WAIT);
  assert.equal(await page.locator('#h5-design-title').textContent(), 'demo.mp4');
  // A tap on the link in the sentence opens its file, at its line.
  await page.reload();
  await openChat(page, wide);
  await press(answer.locator('a.h5-chat-filelink'));
  await page.locator('#h5-design-title').waitFor(WAIT);
  assert.equal(await page.locator('#h5-design-title').textContent(), 'chat-rows.jsx');
  await page.locator('#h5-design-body .h5-file-line.is-target').waitFor(WAIT);
  assert.equal(await page.locator('#h5-design-body .h5-file-line.is-target').getAttribute('data-line'), '516');
  assert.deepEqual(errors, []);
  await context.close();
}

async function until(done, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

// An upload-storage address is loaded like a local picture.
async function ownStorage(browser, base, engine) {
  engine.chat.history[1].message.content = [fx.text(`![Uploaded](${OWN})\n\n![A cat](${WEB})`)];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const web = [];
  await context.route(/^https:\/\/(pictures|files)\.example\.com\//, route => { web.push(route.request().url()); return route.fulfill({ contentType: 'image/png', body: png(200, 100, [239, 83, 80]) }); });
  await page.goto(`${base}/h5`);
  await openChat(page, true);
  await page.locator('#h5-terminal .h5-chat-frame img').first().waitFor(WAIT);
  await page.locator('#h5-terminal .h5-chat-web').waitFor(WAIT);
  await until(() => web.length >= 1, 'the uploaded picture is loaded');
  assert.deepEqual(web, [OWN]);
  await context.close();
}

// Every frame stays inside the reading column, a wide picture's frame follows its ratio, a lone picture's caption has the column's width, and the
// conversation keeps its place when a frame gets lower.
async function thumbnails(browser, base, engine, wide) {
  const lines = count => Array.from({ length: count }, (_, i) => `Line ${i + 1} of the answer.`).join('\n\n');
  const long = '\u5706\u5f62\u56fe\u6807\u7684\u4f1a\u8bdd\u9875'; // the caption of the report, in Chinese
  engine.chat.history[1].message.content = [fx.text([
    lines(12), '',
    `![${long}](tall.png)`, '',
    '![Icon row, enlarged](strip.png)', '',
    '![First of three in a row](tall.png) ![Second of three in a row](tall.png) ![Third of three in a row](tall.png)', '',
    '![A hairline](hair.png)', '',
    '- ![In a list](strip.png)', '',
    '| Name | Picture |', '| --- | --- |', '| strip | ![In a table](strip.png) |', '',
    'The line after the pictures.', '', lines(40),
  ].join('\n'))];
  const open = async () => {
    const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 }
      : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
    const page = await context.newPage();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await context.route(/\/api\/fs\/image\?/, async route => { await held; await route.continue(); });
    await page.goto(`${base}/h5`);
    await openChat(page, wide);
    await page.locator('#h5-terminal .h5-chat-frame').nth(7).waitFor(WAIT);
    await settled(page);
    return { context, page, release };
  };
  const loaded = page => page.waitForFunction(() => [...document.querySelectorAll('#h5-terminal .h5-chat-frame img')].every(image => image.complete && image.naturalWidth), null, WAIT);
  // The lazy pictures are asked for when they come near the view: bring each one there.
  const loadAll = async page => {
    for (let index = 0; index < 8; index += 1) await page.locator('#h5-terminal .h5-chat-frame').nth(index).scrollIntoViewIfNeeded();
    await loaded(page);
    await settled(page);
  };
  const after = page => page.locator('#h5-terminal .h5-chat-md p', { hasText: 'The line after the pictures.' }).evaluate(node => node.getBoundingClientRect().top);
  const toEnd = page => page.locator('#h5-terminal .h5-chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  const distance = page => page.locator('#h5-terminal .h5-chat-scroll').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight);

  // At the end: the last lines stay where they are while the pictures load.
  let run = await open();
  await toEnd(run.page);
  await settled(run.page);
  const top = await after(run.page);
  run.release();
  await run.page.waitForFunction(() => document.querySelectorAll('#h5-terminal .h5-chat-frame img')[7].naturalWidth, null, WAIT);
  await settled(run.page);
  assert.ok(await distance(run.page) < 1, 'still at the end');
  assert.ok(Math.abs(await after(run.page) - top) < 1, `the last lines moved: ${await after(run.page) - top}`);
  await loadAll(run.page);
  const boxes = await run.page.locator('#h5-terminal .h5-chat-md').first().evaluate(md => {
    const rect = node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    return { column: rect(md), pictures: [...md.querySelectorAll('.h5-chat-pic')].map(pic => {
      const image = pic.querySelector('img');
      const caption = pic.querySelector('.h5-chat-caption');
      return { frame: rect(pic.querySelector('.h5-chat-frame')), image: rect(image), natural: image.naturalWidth, caption: caption && { ...rect(caption), cut: caption.scrollWidth > caption.clientWidth } };
    }) };
  });
  const note = JSON.stringify(boxes);
  for (const { frame, image, natural } of boxes.pictures) {
    assert.ok(frame.left >= boxes.column.left - 0.5 && frame.right <= boxes.column.right + 0.5, `a frame leaves the column: ${note}`);
    assert.ok(image.left >= frame.left - 0.5 && image.right <= frame.right + 0.5 && image.top >= frame.top - 0.5 && image.bottom <= frame.bottom + 0.5, `a picture leaves its frame: ${note}`);
    assert.ok(Math.min(image.width, image.height * natural) <= natural + 0.5, note);
  }
  const [tall, strip, first, second, third, hair, listed, tabled] = boxes.pictures;
  assert.equal(tall.frame.height, 120);
  assert.equal(tall.frame.width, 80, 'the least width');
  assert.ok(!tall.caption.cut, `the caption of a lone picture is whole: ${note}`);
  assert.ok(strip.frame.height < 120 && strip.image.width <= 780, note);
  assert.ok(Math.abs(strip.frame.width - Math.min(boxes.column.width, 782)) < 1.5, `as wide as the column or the picture: ${note}`);
  assert.ok(Math.abs((strip.image.width / strip.image.height) - 780 / 96) < 0.2, `no empty bands: ${note}`);
  assert.equal(hair.frame.height, 24, 'the least height');
  for (const picture of [listed, tabled]) assert.ok(picture.frame.height < 120, `in a list and in a table: ${note}`);
  assert.ok(!listed.caption.cut, `alone in its list item: ${note}`);
  for (const picture of [first, second, third]) { assert.equal(picture.frame.height, 120); assert.equal(picture.caption.width, 120, 'the least width of a caption'); }
  assert.ok(Math.abs(second.frame.left - first.frame.left - 128) < 1, `120px and 8px apart: ${note}`);
  if (wide) assert.equal(third.frame.top, first.frame.top);
  else assert.ok(third.frame.top > first.caption.bottom, `the third wraps: ${note}`);
  if (SHOTS) {
    await run.page.locator('#h5-terminal .h5-chat-frame').first().evaluate(node => node.scrollIntoView({ block: 'start' }));
    await settled(run.page);
    await run.page.screenshot({ path: path.join(SHOTS, wide ? 'thumbs-computer-1440.png' : 'thumbs-phone-390.png') });
  }
  await run.context.close();

  // Scrolled up, with the wide pictures above the view: what is read stays where it is.
  run = await open();
  await run.page.locator('#h5-terminal .h5-chat-frame').nth(7).evaluate(node => {
    const scroll = node.closest('.h5-chat-scroll');
    scroll.scrollTop += node.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top + 80; // past the last picture's caption and the table's foot
  });
  await settled(run.page);
  await run.page.locator('#h5-terminal .h5-chat-latest').waitFor(WAIT); // the list has seen that the person left the end
  const read = await after(run.page);
  run.release();
  await run.page.waitForFunction(() => document.querySelectorAll('#h5-terminal .h5-chat-frame img')[7].naturalWidth && document.querySelectorAll('#h5-terminal .h5-chat-frame img')[1].naturalWidth, null, WAIT);
  await settled(run.page);
  assert.ok(Math.abs(await after(run.page) - read) < 1.5, `the place moved: ${await after(run.page) - read}`);
  await run.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    await check(browser, base, false);
    await check(browser, base, true);
    await ownStorage(browser, base, engine);
    await thumbnails(browser, base, engine, false);
    await thumbnails(browser, base, engine, true);
    console.log('chat files browser checks passed');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
