// Images of a Claude chat message ("The composer" in docs/design/claude-chat-page.md) against the real server of this checkout (temporary data and agent
// homes, the scripted stand-in in the place of the Agent SDK) in headless Chromium: a phone (touch, the "+" menu's upload) and a computer (a paste, a
// drop), in English and Chinese. An image added to the message shows as a thumbnail over the box, Remove takes it off, two are sent with the text, and
// the page throws nothing meanwhile. The thumbnail's text is the file's own name in Chinese too, and copying does not carry the marks of keep().
// SCREENSHOTS=<dir> saves pictures. Claude is never started.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const { serverEnv } = require('../test-support/agent-homes');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const TASK = 'Images task';
const MARK = '\u2063';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// The names are texts the Chinese dictionaries know: a name that is not kept would be translated.
const NAMES = ['Release notes', 'Delete 3 files', 'chart.png'];

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-images-'));
let server = null;
let output = '';
let base = '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(50);
  }
}

async function startServer() {
  const [data, home, work] = ['data', 'claude-home', 'work'].map(name => path.join(temp, name));
  for (const made of [data, home, work, path.join(temp, 'home')]) fs.mkdirSync(made, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TA_|TAGENT_|T_AGENT_|CLAUDE|ANTHROPIC_)/.test(key)));
  server = spawn(process.execPath, ['-r', path.join(root, 'scripts', 'claude-chat-real-check-server.js'), path.join(root, 'server.js')], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true,
    env: serverEnv({
      HOME: path.join(temp, 'home'), CLAUDE_CONFIG_DIR: home, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', AUTH_USERS: '',
      UPDATE_CHECK_ENABLED: 'false', SETTINGS_SYNC_ENABLED: 'false', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_CLAUDE_HOME_UNTOUCHED: '1',
      TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: '1',
    }, env),
  });
  for (const pipe of [server.stdout, server.stderr]) pipe.on('data', part => { output = (output + part).slice(-20_000); });
  base = `http://127.0.0.1:${await until(() => /Server running at http:\/\/localhost:(\d+)/.exec(output)?.[1], 'the server', 30_000)}`;
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise(resolve => server.once('exit', resolve));
  server.kill('SIGTERM');
  await Promise.race([gone, sleep(8000)]);
  try { process.kill(-server.pid, 'SIGKILL'); } catch { /* the group is gone */ }
}
async function api(method, url, body) {
  const response = await fetch(base + url, { method, headers: { Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  assert.ok(response.ok, `${method} ${url} answered ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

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

async function images(browser, { width, height, touch, zh }, task, terminal) {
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
    await page.locator('#h5-chat-plus').waitFor();
    await settled(page);
    const pictures = page.locator('#h5-chat-images .h5-chat-image');
    const add = async (names, kind) => {
      if (!touch) { await give(page, kind, names); return; }
      await page.locator('#h5-chat-plus').tap();
      await page.locator('#h5-chat-add-image').waitFor();
      await settled(page);
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#h5-chat-add-image').tap();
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
    await box.press('Alt+Enter');
    const sent = page.locator('.h5-chat-user', { hasText: text });
    await sent.waitFor();
    await shown(0, 'sent');
    assert.match(await sent.innerText(), zh ? /2 \u5F20\u56FE\u7247/ : /2 images/);
    assert.equal(await box.inputValue(), '');
    assert.deepEqual(errors, []);
    console.log(`images of a chat message, ${name}: ok`);
  } finally { await context.close(); }
}

async function main() {
  await startServer();
  const task = (await api('POST', '/api/tasks', { title: TASK, work_dir: path.join(temp, 'work') })).id;
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const failed = [];
  try {
    // English first: the language is shared by the engine, so a page opened after the first Chinese one is Chinese (it reloads itself).
    for (const zh of [false, true]) {
      for (const view of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900, touch: false }]) {
        const terminal = (await api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
        await images(browser, { ...view, zh }, task, terminal).catch(error => { console.error(error.message); failed.push(error); });
      }
    }
    assert.equal(failed.length, 0, `${failed.length} of 4 views failed`);
  } finally { await browser.close(); }
}

main().catch(error => {
  console.error(error);
  console.error(output.slice(-2000));
  process.exitCode = 1;
}).finally(async () => {
  await stopServer();
  fs.rmSync(temp, { recursive: true, force: true });
});
