'use strict';
// The page mode of scripts/claude-chat-real-check.js (`--page`, "The page mode" in docs/design/claude-chat.md): the real page of the server the check
// started, in headless Chromium, on a computer and on a phone. It creates a Claude chat through New session, sends a message, answers a permission
// request with "Allow once", and saves three pictures of each size.
const fs = require('node:fs');
const path = require('node:path');
const { settled } = require('./browser-test-wait.cjs');

const PAGE_STEPS = ['page-answer', 'page-request', 'page-phone-answer', 'page-phone-request'];
const SIZES = {
  computer: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
};

// { chromium } or null when Playwright or its browser is missing.
function loadBrowser() {
  try {
    const { chromium } = require('playwright');
    return fs.existsSync(chromium.executablePath()) ? { chromium } : null;
  } catch { return null; }
}

// `check`: the parts of the script a step uses (base, task, taskTitle, call, until, must, clean, shots, work, word, model, limit, adopt).
// `adopt(terminal)` makes the chat the page created the one the script follows.
function createPageSteps(check, { chromium }) {
  const { call, until, must } = check;
  let browser = null;
  const views = {}; // size -> { page, errors, terminal }
  const used = new Set();

  async function view(size) {
    if (views[size]) return views[size];
    browser ||= await chromium.launch();
    const context = await browser.newContext(SIZES[size]);
    const page = await context.newPage();
    page.setDefaultTimeout(check.limit);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${check.base()}/h5`);
    const phone = size === 'phone';
    const press = locator => (phone ? locator.tap() : locator.click());
    const row = page.locator(`#h5-tasks .h5-task-row:has(.h5-task-title:text-is("${check.taskTitle}"))`);
    await page.locator('#h5-open-tasks, #h5-tasks').first().waitFor({ state: 'attached' });
    // With a chat there already, the page opens it at start and closes the task sheet of a phone: open the sheet until it stays open.
    if (used.size) await page.locator('#h5-terminal .h5-chat-root').waitFor();
    await until(async () => {
      if (phone && !(await row.isVisible())) await press(page.locator('#h5-open-tasks'));
      await row.waitFor({ timeout: 3000 }).catch(() => {});
      if (phone) { await settled(page); await page.waitForTimeout(500); }
      return row.isVisible();
    }, 'the task list');
    // New session of a task row: its "+" with a mouse; on a touch screen "New session" in its "⋯" menu (the row has no "+").
    if (phone) {
      await page.screenshot({ path: path.join(check.shots, 'debug.png') });
      console.error(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.h5-task-more')].map(n => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, getComputedStyle(n).visibility]; }))));
      await press(row.locator('.h5-task-more'));
      await press(page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'New session' }));
    } else await press(row.locator('.h5-task-add'));
    await press(page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'Claude chat' }));
    await page.locator('#h5-new-session').waitFor({ state: 'detached' });
    await page.locator('#h5-terminal .h5-chat-root').waitFor();
    const terminal = await until(async () => (await call('GET', `/api/tasks/${check.task()}/terminals`)).find(item => item.ui === 'chat' && !used.has(item.terminal_id))?.terminal_id, 'the new chat session in the server');
    used.add(terminal);
    await check.adopt(terminal);
    return (views[size] = { page, errors, press, terminal });
  }
  const shot = async (page, name) => {
    await page.waitForTimeout(400); // the fades of the page
    await page.screenshot({ path: path.join(check.shots, name) });
  };
  async function send(page, text) {
    await page.locator('#h5-translate-input').fill(text);
    await page.locator('#h5-translate-input').press('Alt+Enter');
  }
  const idle = terminal => until(async () => {
    const now = await call('GET', `/api/tasks/${check.task()}/terminals/${terminal}/chat`);
    return now.state === 'idle' && !now.queue.length;
  }, 'idle state');
  async function answer(size, prefix) {
    const { page, terminal, errors } = await view(size);
    await send(page, 'Read note.txt in this folder and reply with its first word only.');
    await page.locator('#h5-terminal .h5-chat-answer', { hasText: new RegExp(check.word, 'i') }).waitFor();
    await idle(terminal);
    await shot(page, `${prefix}-answer.png`);
    must(!errors.length, `errors of the page: ${errors.join('; ')}`);
    return 'the answer is on the page';
  }
  async function request(size, prefix) {
    const { page, terminal, press, errors } = await view(size);
    const file = `${prefix}-out.txt`;
    check.expect('permission');
    await send(page, `Create a file named ${file} containing the text ok.`);
    await page.locator('#h5-terminal .h5-chat-request[data-kind="permission"]').waitFor();
    await shot(page, `${prefix}-request.png`);
    await press(page.locator('.h5-chat-allow'));
    await page.locator('#h5-terminal .h5-chat-request').waitFor({ state: 'detached' });
    await until(() => fs.existsSync(path.join(check.work, file)), 'the file');
    await idle(terminal);
    await shot(page, `${prefix}-done.png`);
    must(!errors.length, `errors of the page: ${errors.join('; ')}`);
    return 'allowed once through the page';
  }

  return {
    actions: {
      'page-answer': () => answer('computer', 'page'),
      'page-request': () => request('computer', 'page'),
      'page-phone-answer': () => answer('phone', 'page-phone'),
      'page-phone-request': () => request('phone', 'page-phone'),
    },
    async close() { await browser?.close(); },
  };
}

module.exports = { PAGE_STEPS, loadBrowser, createPageSteps };
