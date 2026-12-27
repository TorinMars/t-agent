'use strict';
// The page mode of scripts/claude-chat-real-check.js (`--page`, "The page mode" in docs/design/claude-chat.md): the real page of the server the check
// started, in headless Chromium, on a computer and on a phone. It creates a Claude chat through New session, sends a message, answers a permission
// request with "Allow once", and saves three pictures of each size.
const fs = require('node:fs');
const path = require('node:path');
const { settled, markSessionView } = require('./browser-test-wait.cjs');

const PAGE_STEPS = ['page-answer', 'page-request', 'page-phone-answer', 'page-phone-request', 'page-status', 'page-mode', 'page-running'];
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
    await context.addInitScript(markSessionView); // the session view, whatever this server's "Open at start" says (the setting is left as it is)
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
    // New session has one Claude kind: the chat is made through the API and opened from the list.
    const terminal = (await call('POST', `/api/tasks/${check.task()}/terminals`, { agent: 'claude', ui: 'chat', title: `${size} chat` })).terminal_id;
    await page.reload();
    const made = page.locator(`#h5-tasks .h5-terminal-row[data-session="${terminal}"]`);
    await until(async () => {
      if (phone && !(await made.isVisible())) await press(page.locator('#h5-open-tasks'));
      if (!(await made.isVisible())) await press(page.locator(`#h5-tasks .h5-task-title:text-is("${check.taskTitle}")`));
      await made.waitFor({ timeout: 3000 }).catch(() => {});
      return made.isVisible();
    }, 'the new chat session in the list');
    await press(made.locator('.h5-terminal-main'));
    await page.locator('#h5-terminal .h5-chat-root').waitFor();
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

  // The computer's chat, followed by the script again (a later step may have made another), with at least one turn behind it.
  async function computer() {
    const made = await view('computer');
    await check.adopt(made.terminal);
    if (!(await check.snapshot()).info.claude_code_version) {
      await send(made.page, 'Reply with the word hello. Use no tools.');
      await made.page.locator('#h5-terminal .h5-chat-answer').first().waitFor();
      await idle(made.terminal);
    }
    return made;
  }
  // The footer rows against what the session reports.
  async function status() {
    const { page, errors } = await computer();
    const row = page.locator('#h5-chat-footer');
    await row.locator('#h5-chat-selector').waitFor();
    await page.waitForTimeout(500);
    const { info } = await check.snapshot();
    const family = (/(opus|sonnet|haiku|fable)/i.exec(info.model || '') || [])[1] || info.model;
    must(family, 'the session reports no model');
    const label = (await row.locator('#h5-chat-selector').getAttribute('aria-label')).replace(/^[^:]*:\s*/, '');
    must(label.toLowerCase().includes(String(family).toLowerCase()), `the row says ${label}, the session ${info.model}`);
    const effort = label.split(' \u00B7 ')[1] || '';
    if (effort) must(effort.toLowerCase().replace('extra high', 'xhigh') === info.effort, `the row says effort ${effort}, the session ${info.effort}`);
    const mode = row.locator('#h5-chat-mode');
    must((await mode.getAttribute('data-mode')) === (info.permission_mode || 'default'), `the row says mode ${await mode.getAttribute('data-mode')}, the session ${info.permission_mode}`);
    await shot(page, 'page-status.png');
    must(!errors.length, `errors of the page: ${errors.join('; ')}`);
    return `${label} (${info.model}); ${effort ? '' : 'no effort for this model; '}mode ${await mode.textContent()}`;
  }
  // Plan mode from the row's menu; the SDK's own word for it: a status message, or the `init` of a next turn.
  async function changeMode() {
    const { page, terminal, errors } = await computer();
    const choose = async mode => {
      await page.locator('#h5-chat-mode').click();
      await page.locator(`#h5-chat-mode-menu [data-mode="${mode}"]`).click();
      await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached' });
      await until(async () => (await check.snapshot()).info.permission_mode === mode, `mode ${mode}`, 15_000);
      await until(async () => (await page.locator('#h5-chat-mode').getAttribute('data-mode')) === mode, `mode ${mode} on the page`, 15_000);
    };
    const mark = check.mark();
    const said = () => check.since(mark).find(event => event.type === 'sdk' && event.message.type === 'system' && event.message.permissionMode === 'plan');
    try {
      await choose('plan');
      let how = await until(said, 'status', 5_000).then(found => found.message.subtype, () => null);
      if (!how) {
        await send(page, 'Reply with the word hello. Use no tools.');
        await idle(terminal);
        how = said()?.message.subtype || null;
      }
      check.seen(how, 'the menu and the session say Plan, but no message of the SDK named the mode');
      await shot(page, 'page-mode.png');
      must(!errors.length, `errors of the page: ${errors.join('; ')}`);
      return `Plan, confirmed by the SDK's ${how} message`;
    } finally { await choose('default'); }
  }
  // The time of the running call goes on while a real command runs.
  async function ticking() {
    const { page, terminal, press, errors } = await computer();
    check.expect('permission');
    await send(page, 'Run the command `sleep 12` with the Bash tool in the foreground, then reply with the word done.');
    const since = page.locator('#h5-terminal .h5-chat-tool .h5-chat-since, #h5-terminal .h5-chat-status .h5-chat-since').last();
    const allow = page.locator('.h5-chat-allow');
    // A permission request, when the home asks for this command, may come after the call is drawn; its time is read only once nothing waits.
    let first = null;
    const next = await until(async () => {
      if (await allow.isVisible()) { first = null; await press(allow).catch(() => {}); return null; }
      const now = await since.textContent({ timeout: 500 }).catch(() => null);
      if (!now) return null;
      first ||= now;
      return now !== first ? now : null;
    }, 'a tick of the time', 30_000);
    await shot(page, 'page-running.png');
    await idle(terminal);
    must(!errors.length, `errors of the page: ${errors.join('; ')}`);
    return `${first} then ${next}`;
  }

  return {
    actions: {
      'page-status': status,
      'page-mode': changeMode,
      'page-running': ticking,
      'page-answer': () => answer('computer', 'page'),
      'page-request': () => request('computer', 'page'),
      'page-phone-answer': () => answer('phone', 'page-phone'),
      'page-phone-request': () => request('phone', 'page-phone'),
    },
    async close() { await browser?.close(); },
  };
}

module.exports = { PAGE_STEPS, loadBrowser, createPageSteps };
