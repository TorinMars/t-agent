// A part of the page that cannot be drawn costs that part, not the page ("When a part cannot be drawn" in docs/design/page-shell.md), in headless
// Chromium against the real server of this checkout (temporary data and agent homes, no Claude). The page is a build made here, in memory, in which the
// parts of PARTS throw when the script says so: the page that ships has no such hook. One part fails at a time, on a phone (390x844, touch) and a
// computer (1440x900), and the rest stays: the line "This part could not be shown" with the error and Reload stands in its place, or a notice says it for
// a layer or a dialog, which closes and opens again once it can be drawn. One round is in Chinese. SCREENSHOTS=<dir> saves pictures.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const { buildOptions } = require('./build-page-bundles');
const { startChatServer, until } = require('../test-support/fake-chat-server');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
// The part -> its file. Each gets `window.failPart = '<name>'` (throws when drawn) and `window.drawPart['<name>']()` (draws it now).
const PARTS = {
  App: 'App.jsx', Header: 'Header.jsx', TerminalArea: 'Terminal.jsx', SessionRequest: 'Terminal.jsx', BottomArea: 'Terminal.jsx', ChatImages: 'Terminal.jsx',
  TaskDrawer: 'TaskDrawer.jsx', NewTaskDialog: 'TaskDrawer.jsx', SettingsDrawer: 'Settings.jsx', ChatView: 'chat/ChatView.jsx',
};

async function build() {
  const esbuild = require('esbuild');
  const shell = path.join(root, 'scripts', 'h5-shell');
  const found = new Set();
  const plugin = {
    name: 'parts-that-fail',
    setup(run) {
      run.onLoad({ filter: /scripts[\\/]h5-shell[\\/].*\.jsx$/ }, args => {
        const file = path.relative(shell, args.path).split(path.sep).join('/');
        const names = Object.keys(PARTS).filter(name => PARTS[name] === file);
        if (!names.length) return undefined;
        let code = fs.readFileSync(args.path, 'utf8');
        for (const name of names) {
          code = code.replace(new RegExp(`^((?:export )?function ${name}\\(.*\\) \\{)$`, 'm'), (all, head) => {
            found.add(name);
            return `${head} const drawAgain__ = testHook__.useState(0)[1]; testHook__.useEffect(() => { (window.drawPart ||= {}).${name} = () => drawAgain__(n => n + 1); }, []); if (window.failPart === '${name}') throw new Error('Made to fail: ${name}\\nsecond line');`;
          });
        }
        return { contents: `import * as testHook__ from 'react';\n${code}`, loader: 'jsx' };
      });
    },
  };
  const result = await esbuild.build(buildOptions({ write: false, logLevel: 'silent', plugins: [plugin] }));
  assert.deepEqual([...found].sort(), Object.keys(PARTS).sort(), 'every part of the list is in the sources');
  return new Map(result.outputFiles.map(file => [`/${path.relative(path.join(root, 'public'), file.path).split(path.sep).join('/')}`, Buffer.from(file.contents)]));
}

async function openPage(browser, files, server, { wide, zh = false, terminal }) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...(zh ? { locale: 'zh-CN' } : {}) });
  if (zh) await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message.split('\n')[0]));
  await page.route(url => files.has(url.pathname), route => route.fulfill({ contentType: 'text/javascript', body: files.get(new URL(route.request().url()).pathname) }));
  const start = async () => {
    await page.goto(`${server.base}/h5?openTerminal=local:${server.task}:${terminal}`);
    await page.waitForFunction(id => window.H5UI && window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId === id && (window.H5UI.get().wide || !window.H5UI.get().tasksOpen), terminal);
    await settled(page);
  };
  await start();
  return { context, page, errors, wide, zh, start, name: `${wide ? 'computer' : 'phone'}${zh ? '-zh' : ''}` };
}
const shot = async (view, name) => { if (SHOTS) { await settled(view.page); await view.page.screenshot({ path: path.join(SHOTS, `part-${view.name}-${name}.png`) }); } };
const line = page => page.locator('.h5-part-failed');
const WORDS = { false: 'This part could not be shown', true: '\u8FD9\u4E00\u90E8\u5206\u65E0\u6CD5\u663E\u793A' };
const RELOAD = { false: 'Reload', true: '\u91CD\u65B0\u52A0\u8F7D' };
const fail = (view, part) => view.page.evaluate(name => { window.failPart = name; window.drawPart[name](); }, part);

// Which of the page's parts are there: every one but the failed ones must be.
const REST = { header: '.h5-header', terminal: '#h5-terminal', composer: '#h5-translate-input' };
async function rest(view, gone, what) {
  const there = await view.page.evaluate(parts => Object.keys(parts).filter(key => { const node = document.querySelector(parts[key]); return node && node.isConnected; }), REST);
  assert.deepEqual(there, Object.keys(REST).filter(key => !gone.includes(key)), `${what}: the rest of the page (${view.name})`);
  // A phone has no bottom navigation: its way to the drawer and the rail in it is the menu button of the session header (the edge swipe when the header itself failed).
  if (view.wide || !gone.includes('header')) assert.ok(await view.page.locator(view.wide ? '#h5-rail, .h5-rail, #h5-nav-settings' : '#h5-open-tasks').first().isVisible(), `${what}: the navigation (${view.name})`);
}

// The part fails; the line stands in its place, with the first line of the error, and the error is one of the page's errors.
async function inline(view, part, gone) {
  await fail(view, part);
  await line(view.page).waitFor();
  const text = unmarked(await line(view.page).innerText());
  assert.ok(text.includes(WORDS[view.zh]) && text.includes(`Made to fail: ${part}`) && !text.includes('second line'), text);
  assert.equal(await line(view.page).getByRole('button').innerText(), RELOAD[view.zh]);
  const box = await line(view.page).boundingBox();
  const size = view.page.viewportSize();
  assert.ok(box.height > 0 && box.height <= 100 && box.x >= 0 && box.x + box.width <= size.width + 0.5 && box.y >= 0 && box.y + box.height <= size.height + 0.5, `${part}: one compact line on the page ${JSON.stringify(box)}`);
  assert.deepEqual(view.errors.splice(0), [`Made to fail: ${part}`], 'reported once');
  await rest(view, gone, part);
  await shot(view, part);
}
// Reload brings the page back.
async function reload(view) {
  await Promise.all([view.page.waitForEvent('load'), line(view.page).getByRole('button').click()]);
  await view.page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList && !window.failPart);
  assert.equal(await line(view.page).count(), 0);
  await view.start();
}
// A layer or dialog fails while it opens: it is closed, a notice says it; when it can be drawn, it opens.
async function overlay(view, part, open, isOpen, selector) {
  const { page } = view;
  await page.evaluate(() => window.H5UI.clearNotices());
  await page.evaluate(name => { window.failPart = name; }, part);
  await page.evaluate(open);
  await page.waitForFunction(() => window.H5UI.get().notices.some(notice => notice.key === 'part-failed'));
  await until(async () => !(await page.evaluate(isOpen)), `${part} closed (${view.name})`);
  const notice = await page.evaluate(() => { const at = window.H5UI.get().notices.find(entry => entry.key === 'part-failed'); return { detail: at.detail, actions: at.actions.map(action => action.label) }; });
  assert.deepEqual({ ...notice, detail: unmarked(notice.detail) }, { detail: `Made to fail: ${part}`, actions: ['Reload'] });
  await page.getByText(WORDS[view.zh]).first().waitFor();
  assert.ok(view.errors.length >= 1 && view.errors.every(error => error === `Made to fail: ${part}`), JSON.stringify(view.errors));
  view.errors.length = 0;
  await rest(view, [], part);
  assert.equal(await page.locator('#h5-app[inert]').count(), 0, 'the page takes input');
  await shot(view, part);
  await page.evaluate(() => { window.failPart = null; window.H5UI.clearNotices(); });
  await page.evaluate(open);
  await page.locator(selector).first().waitFor();
  await settled(page);
  assert.deepEqual(view.errors, []);
}

async function round(browser, files, server, options) {
  const chat = await openPage(browser, files, server, { ...options, terminal: server.chat });
  try {
    await chat.page.locator('.h5-chat-root').waitFor();
    // The defect this began with: a picture of a message cannot be drawn. The box, the send button and the conversation stay.
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await chat.page.evaluate(url => { window.failPart = 'ChatImages'; window.H5UI.set({ chatImages: [{ id: 1, url, name: 'chart.png' }] }); }, PNG);
    await line(chat.page).waitFor();
    // Disarmed at once; the line stays until the images change. A message that is sent changes them (h5.js `publishChatImages`), and an armed part
    // would then fail and report again, at any later moment of this round.
    await chat.page.evaluate(() => { window.failPart = null; });
    assert.ok(chat.errors.length >= 1 && chat.errors.every(error => error === 'Made to fail: ChatImages'), JSON.stringify(chat.errors));
    chat.errors.length = 0;
    await rest(chat, [], 'ChatImages');
    assert.ok(await chat.page.locator('.h5-chat-root').isVisible());
    await shot(chat, 'ChatImages');
    await chat.page.locator('#h5-translate-input').fill('Still here');
    await chat.page.locator('#h5-translate-input').press('Enter');
    await chat.page.locator('.h5-chat-user', { hasText: 'Still here' }).first().waitFor();
    await chat.page.evaluate(() => { window.H5UI.set({ chatImages: [] }); });
    await line(chat.page).waitFor({ state: 'detached' });
    // The conversation, a React root of its own.
    await inline(chat, 'ChatView', []);
    await reload(chat);
  } finally { await chat.context.close(); }

  const shell = await openPage(browser, files, server, { ...options, terminal: server.shell });
  try {
    const { page } = shell;
    await page.locator('#h5-terminal .xterm').first().waitFor();
    await inline(shell, 'Header', ['header']);
    await reload(shell);
    await inline(shell, 'SessionRequest', []);
    assert.ok(await page.locator('#h5-terminal .xterm').first().isVisible(), 'the terminal stays');
    await reload(shell);
    await inline(shell, 'BottomArea', ['composer']);
    assert.ok(await page.locator('#h5-terminal .xterm').first().isVisible(), 'the terminal stays');
    await reload(shell);
    await inline(shell, 'TerminalArea', ['terminal']);
    await reload(shell);
    if (options.wide) {
      await inline(shell, 'TaskDrawer', []);
      await reload(shell);
    } else {
      await overlay(shell, 'TaskDrawer', () => { window.H5UI.set({ tasksOpen: true }); window.drawPart.TaskDrawer?.(); }, () => window.H5UI.get().tasksOpen, '#h5-tasks');
      await page.evaluate(() => window.H5UI.actions.closeTasks());
      await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    }
    await overlay(shell, 'NewTaskDialog', () => window.H5UI.set({ newTaskOpen: true }), () => window.H5UI.get().newTaskOpen, '.MuiDialog-root');
    await page.evaluate(() => window.H5UI.actions.closeNewTask());
    await page.locator('.MuiDialog-root').waitFor({ state: 'detached' });
    await overlay(shell, 'SettingsDrawer', () => { window.H5UI.actions.openSettings(); window.drawPart.SettingsDrawer?.(); }, () => window.H5UI.get().settingsOpen, '#h5-settings');
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    // The frame of the page itself: nothing else is left, but the page is not blank.
    await fail(shell, 'App');
    await line(page).waitFor();
    assert.deepEqual(shell.errors.splice(0), ['Made to fail: App']);
    await shot(shell, 'App');
    await reload(shell);
  } finally { await shell.context.close(); }
  console.log(`a part that cannot be drawn, ${chat.name}: ok`);
}

async function main() {
  const files = await build();
  const server = await startChatServer('ta-part-boundary-');
  let browser = null;
  try {
    server.task = (await server.api('POST', '/api/tasks', { title: 'Parts task', work_dir: server.work })).id;
    server.chat = (await server.api('POST', `/api/tasks/${server.task}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
    server.shell = (await server.api('POST', `/api/tasks/${server.task}/terminals`, { title: 'Plain shell' })).terminal_id;
    browser = await chromium.launch({ headless: true });
    // English first: the language is shared by the engine.
    for (const options of [{ wide: false }, { wide: true }, { wide: false, zh: true }]) await round(browser, files, server, options);
  } catch (error) {
    console.error(server.output().slice(-2000));
    throw error;
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
