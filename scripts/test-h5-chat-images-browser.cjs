// Images of a Claude chat message ("The composer" in docs/design/claude-chat-composer.md) against the real server of this checkout (temporary data and agent
// homes, the scripted stand-in in the place of the Agent SDK) in headless Chromium: a phone (touch, the upload of the window "Keys and tools" that "+" opens) and a computer (a paste, a
// drop), in English and Chinese. An image added to the message shows as a thumbnail over the box, Remove takes it off, two are sent with the text, and
// the page throws nothing meanwhile. The thumbnail's text is the file's own name in Chinese too, and copying does not carry the marks of keep().
// SCREENSHOTS=<dir> saves pictures. Claude is never started.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const { startChatServer, until } = require('../test-support/fake-chat-server');

const SHOTS = process.env.SCREENSHOTS || '';
const TASK = 'Images task';
const MARK = '\u2063';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// The names are texts the Chinese dictionaries know: a name that is not kept would be translated.
const NAMES = ['Release notes', 'Delete 3 files', 'chart.png'];

// An image pasted or dropped into the box, as the browser hands it over (made in the page: the clipboard of the computer is not touched).
const give = (page, kind, names) => page.locator('#h5-translate-input').evaluate((box, { kind, names, png }) => {
  const data = new DataTransfer();
  const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0));
  for (const name of names) data.items.add(new File([bytes], name, { type: 'image/png' }));
  box.focus();
  box.dispatchEvent(kind === 'paste'
    ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
}, { kind, names, png: PNG });

async function images(browser, base, { width, height, touch, zh }, task, terminal) {
  const name = `${touch ? 'phone' : 'computer'}${zh ? '-zh' : ''}`;
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...(zh ? { locale: 'zh-CN' } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (zh) await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  const shot = async step => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `chat-images-${name}-${step}.png`) }); } };
  try {
    await page.goto(`${base}/h5?openTerminal=local:${task}:${terminal}`);
    await page.waitForFunction(id => window.H5UI && window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId === id && window.H5UI.get().chat, terminal).catch(async error => {
      throw new Error(`${name}: the session did not open: ${JSON.stringify(await page.evaluate(() => ({ target: window.H5UI.get().shownTarget, chat: Boolean(window.H5UI.get().chat), empty: window.H5UI.get().empty, notices: window.H5UI.get().notices.map(n => n.message) })))} ${error.message}`);
    });
    await page.locator('#h5-line-tools').waitFor();
    await settled(page);
    const pictures = page.locator('#h5-chat-images .h5-chat-image');
    const add = async (names, kind) => {
      if (!touch) { await give(page, kind, names); return; }
      const upload = page.locator('#h5-line-tools');
      await settled(page);
      const chooser = page.waitForEvent('filechooser');
      await upload.tap();
      await (await chooser).setFiles(names.map(file => ({ name: file, mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })));
    };
    const shown = async (count, step) => {
      await until(async () => errors.length || (await pictures.count()) === count, `${step}: ${count} thumbnails (${name})`, 10_000).catch(() => {});
      await shot(step);
      const parts = await page.evaluate(() => ['.h5-header', '#h5-terminal', '#h5-translate-input'].filter(selector => !document.querySelector(selector)));
      assert.deepEqual({ errors, missing: parts }, { errors: [], missing: [] }, `${step} (${name})`);
      assert.equal(await pictures.count(), count, `${step} (${name})`);
    };

    await add([NAMES[0]], 'paste');
    await shown(1, 'one');
    const picture = await pictures.first().locator('img').evaluate(node => ({ alt: node.alt, drawn: node.complete && node.naturalWidth > 0, bottom: node.getBoundingClientRect().bottom, box: document.getElementById('h5-translate-input').getBoundingClientRect().top }));
    assert.ok(picture.drawn, 'the picture is drawn');
    assert.ok(picture.bottom <= picture.box, `over the box ${JSON.stringify(picture)}`);
    assert.equal(unmarked(picture.alt), NAMES[0], `the file's own name (${name})`);
    const remove = pictures.first().locator('button');
    assert.equal(await remove.getAttribute('aria-label'), zh ? '\u79FB\u9664\u56FE\u7247' : 'Remove image');
    await (touch ? remove.tap() : remove.click());
    await shown(0, 'removed');

    await add(NAMES.slice(1), 'drop');
    await shown(2, 'two');
    assert.deepEqual((await pictures.locator('img').evaluateAll(nodes => nodes.map(node => node.alt))).map(unmarked), NAMES.slice(1));
    // Everything of the composer selected and copied: the text that leaves the page has no mark.
    const copied = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('h5-chat-images').parentElement);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const data = new DataTransfer();
      const event = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      const text = event.defaultPrevented ? data.getData('text/plain') : String(selection);
      selection.removeAllRanges();
      return text;
    });
    assert.ok(!copied.includes(MARK), 'a copy carries no mark');

    const text = `Two pictures from the ${name}`;
    const box = page.locator('#h5-translate-input');
    await box.fill(text);
    await box.press('Enter');
    const sent = page.locator('.h5-chat-user', { hasText: text });
    await sent.waitFor();
    await shown(0, 'sent');
    // While Claude starts, the message waits above the box and is not in the list (test/claude-chat-state.test.js): wait until Claude has it.
    await page.locator('.h5-chat-answer').first().waitFor();
    await page.locator('.h5-chat-queued').waitFor({ state: 'detached' });
    // Thumbnails in the message, not words (scripts/test-h5-chat-sent-pictures-browser.cjs covers them).
    assert.equal(await sent.locator('.h5-chat-sent-picture img').count(), 2);
    assert.doesNotMatch(await sent.innerText(), zh ? /\u5F20\u56FE\u7247/ : /images/);
    assert.equal(await box.inputValue(), '');
    assert.deepEqual(errors, []);
    console.log(`images of a chat message, ${name}: ok`);
  } finally { await context.close(); }
}

async function main() {
  const server = await startChatServer('ta-chat-images-');
  let browser = null;
  const failed = [];
  try {
    const task = (await server.api('POST', '/api/tasks', { title: TASK, work_dir: server.work })).id;
    browser = await chromium.launch({ headless: true });
    // English first: the language is shared by the engine, so a page opened after the first Chinese one is Chinese (it reloads itself).
    for (const zh of [false, true]) {
      for (const view of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900, touch: false }]) {
        const terminal = (await server.api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
        await images(browser, server.base, { ...view, zh }, task, terminal).catch(error => { console.error(error.message); failed.push(error); });
      }
    }
    assert.equal(failed.length, 0, `${failed.length} of 4 views failed`);
  } catch (error) {
    console.error(server.output().slice(-2000));
    throw error;
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
