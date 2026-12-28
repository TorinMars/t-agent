// The pictures of the person's messages in a Claude chat ("Pictures of the person's messages" in docs/design/claude-chat-page.md) against the real
// server of this checkout (temporary data and agent homes, the scripted stand-in in the place of the Agent SDK) in headless Chromium, a phone (390,
// touch) and a computer (1280): the thumbnails of a kept conversation keep their room before the pictures arrive; a tap or click opens the viewer
// with next and previous and closing it leaves the place; a message sent from the page shows its pictures at once, and after a reload they come
// from the server; a long press on a picture opens the message's menu. SCREENSHOTS=<dir> saves pictures. Claude is never started.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const { startChatServer, until } = require('../test-support/fake-chat-server');
const { image, png } = require('../test-support/chat-pictures');

const SHOTS = process.env.SCREENSHOTS || '';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const block = picture => ({ type: 'image', source: { type: 'base64', media_type: picture.media_type, data: picture.data } });

// Claude Code's transcript of the session, as far as the chat reads it.
function transcript(server, session) {
  const folder = path.join(server.claude, 'projects', fs.realpathSync(server.work).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const said = text => ({ role: 'assistant', id: `msg_${text.length}`, content: [{ type: 'text', text }] });
  const turns = [];
  for (let i = 0; i < 8; i += 1) turns.push(['user', { role: 'user', content: `Question ${i}` }], ['assistant', said(`Answer ${i}. `.repeat(12))]);
  turns.push(['user', { role: 'user', content: [block(image(600, 400)), { type: 'text', text: 'What is wrong on this screen?' }] }], ['assistant', said('The button is cut off.')]);
  turns.push(['user', { role: 'user', content: [block(image(300, 600, [200, 80, 60])), block(image(900, 300, [60, 160, 90])), block(image(50, 50, [240, 180, 0]))] }], ['assistant', said('Three pictures: a tall one, a wide one and a small one.')]);
  const entries = turns.map(([type, message], i) => ({ uuid: uuid(i + 1), type, message }));
  fs.writeFileSync(path.join(folder, `${session}.jsonl`), `${entries.map((entry, i) => JSON.stringify({
    parentUuid: i ? entries[i - 1].uuid : null, isSidechain: false, cwd: server.work, sessionId: session, timestamp: new Date(Date.now() - 600000 + i * 1000).toISOString(), ...entry,
  })).join('\n')}\n`);
  return entries;
}

const rects = page => page.locator('.h5-chat-scroll .h5-chat-user, .h5-chat-sent-picture').evaluateAll(nodes => nodes.map(node => {
  const r = node.getBoundingClientRect();
  return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
}));
const loaded = locator => locator.evaluateAll(nodes => nodes.every(node => node.complete && node.naturalWidth > 0));

async function view(browser, server, task, { width, height, touch }) {
  const name = touch ? 'phone' : 'computer';
  const terminal = (await server.api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
  const session = (await server.api('GET', `/api/tasks/${task}/terminals/${terminal}/chat`)).session_id;
  const entries = transcript(server, session);
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 2 } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = async step => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `sent-pictures-${name}-${step}.png`) }); } };
  const press = locator => (touch ? locator.tap() : locator.click());
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  try {
    // The pictures do not arrive until the page was measured.
    await page.route('**/chat/pictures/**', async route => { await held; await route.continue(); });
    const address = `${server.base}/h5?openTerminal=local:${task}:${terminal}`;
    await page.goto(address);
    const pictures = page.locator('.h5-chat-sent-picture');
    await until(async () => (await pictures.count()) === 4, `four thumbnails (${name})`);
    await settled(page);
    const before = await rects(page);
    assert.equal(await loaded(pictures.locator('img')), false, 'measured before the pictures');
    release();
    await until(() => loaded(pictures.locator('img')), `the pictures load (${name})`);
    await settled(page);
    assert.deepEqual(await rects(page), before, 'nothing moved when the pictures came');
    const boxes = await pictures.evaluateAll(nodes => nodes.map(node => [Math.round(node.getBoundingClientRect().width), Math.round(node.getBoundingClientRect().height), node.getAttribute('aria-label')]));
    assert.deepEqual(boxes, [[120, 80, 'Picture 1 of 1'], [touch ? 44 : 44, 80, 'Picture 1 of 3'], [160, 80, 'Picture 2 of 3'], [80, 80, 'Picture 3 of 3']]);
    const three = page.locator('.h5-chat-user').filter({ has: page.locator('[aria-label="Picture 3 of 3"]') });
    assert.equal(await three.locator('.h5-chat-bubble').innerText(), '', 'no empty text line');
    await shot('messages');

    // The viewer: the message's own pictures, next and previous, and back to the same place.
    const place = () => page.locator('.h5-chat-scroll').evaluate(node => node.scrollTop);
    // A click scrolls what it presses into view: that comes first. The input box loses the focus too (it is two rows with it, one without).
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await three.locator('[aria-label="Picture 2 of 3"]').scrollIntoViewIfNeeded();
    await settled(page);
    const was = await place();
    const viewer = page.getByRole('dialog');
    await press(three.locator('[aria-label="Picture 2 of 3"]'));
    await viewer.waitFor();
    await settled(page);
    const shownSrc = () => viewer.locator('img').evaluate(node => node.getAttribute('src'));
    assert.match(await shownSrc(), new RegExp(`/chat/pictures/${entries.at(-2).uuid}/1$`));
    await shot('viewer');
    await page.keyboard.press('ArrowRight');
    await until(async () => (await shownSrc()).endsWith('/2'), 'next');
    await page.keyboard.press('ArrowLeft');
    await until(async () => (await shownSrc()).endsWith('/1'), 'previous');
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    assert.equal(await place(), was, 'the same place');
    assert.equal(await page.locator('.h5-chat-pop').count(), 0, 'no menu from the viewer');

    if (touch) {
      // A long press (Android's contextmenu) on a picture opens the message's menu, not the viewer.
      const first = page.locator('[aria-label="Picture 1 of 1"]');
      await first.dispatchEvent('contextmenu');
      await page.locator('.h5-chat-pop').waitFor();
      assert.equal(await viewer.count(), 0);
      await page.keyboard.press('Escape');
    }

    // A message sent from here: its pictures at once, from the data of the page.
    await page.locator('#h5-translate-input').evaluate((box, data) => {
      const transfer = new DataTransfer();
      for (const [i, item] of data.entries()) transfer.items.add(new File([Uint8Array.from(atob(item), char => char.charCodeAt(0))], `shot${i}.png`, { type: 'image/png' }));
      box.focus();
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, [png(400, 300, [120, 90, 220]).toString('base64')]);
    await page.locator('#h5-chat-images .h5-chat-image').waitFor();
    const text = `Sent from the ${name}`;
    await page.locator('#h5-translate-input').fill(text);
    await page.locator('#h5-translate-input').press('Enter');
    const sent = page.locator('.h5-chat-user', { hasText: text });
    const thumb = sent.locator('.h5-chat-sent-picture img');
    await thumb.waitFor();
    assert.match(await thumb.getAttribute('src'), /^blob:/);
    await until(() => loaded(thumb), 'the sent picture is drawn');
    assert.equal(Math.round((await sent.locator('.h5-chat-sent-picture').boundingBox()).width), 107);

    // Claude Code writes it down under the page's id (the stand-in does the same): after a reload it comes from the server.
    const id = await sent.evaluate(node => node.closest('[data-row]').dataset.row.replace(/^u:/, ''));
    await page.locator('.h5-chat-scroll .h5-chat-answer', { hasText: 'hello' }).waitFor();
    await page.goto(address);
    await thumb.waitFor();
    await until(() => loaded(thumb), 'still there after a reload');
    assert.match(await thumb.getAttribute('src'), new RegExp(`/chat/pictures/${id}/0$`));
    assert.equal(await sent.count(), 1);
    await press(sent.locator('.h5-chat-sent-picture'));
    await viewer.waitFor();
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log(`sent pictures, ${name}: ok`);
  } catch (error) {
    await shot('failed');
    throw new Error(`${name}: ${error.stack}\n${errors.join('\n')}`);
  } finally { release(); await context.close(); }
}

async function main() {
  const server = await startChatServer('ta-chat-sent-pictures-');
  let browser = null;
  try {
    const task = (await server.api('POST', '/api/tasks', { title: 'Sent pictures', work_dir: server.work })).id;
    browser = await chromium.launch({ headless: true });
    for (const size of [{ width: 390, height: 844, touch: true }, { width: 1280, height: 800, touch: false }]) await view(browser, server, task, size);
  } catch (error) {
    console.error(server.output().slice(-2000));
    throw error;
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
