// A message sent while a turn runs ("History" in docs/design/claude-chat.md) is still there after a reload, in the same place: the real server of
// this checkout (temporary data and agent homes, the scripted stand-in in the place of the Agent SDK, which writes such a message down as Claude
// Code does) in headless Chromium, a phone (390, touch) and a computer (1280). Claude is never started.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const { startChatServer, until } = require('../test-support/fake-chat-server');

const SHOTS = process.env.SCREENSHOTS || '';
const MEANWHILE = 'By the way, keep the old name';

// The conversation as it stands: messages with their ids, answers, and the step rows.
const drawn = page => page.locator('.h5-chat-scroll [data-row]').evaluateAll(nodes => nodes.map(node => {
  if (node.querySelector('.h5-chat-user')) return `user ${node.querySelector('.h5-chat-bubble').textContent}`;
  const answer = node.querySelector('.h5-chat-md');
  if (answer) return `answer ${answer.textContent.trim()}`;
  return `step ${node.dataset.row.split(':')[0]}`;
}));

async function view(browser, server, task, { width, height, touch }) {
  const name = touch ? 'phone' : 'computer';
  const terminal = (await server.api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const address = `${server.base}/h5?openTerminal=local:${task}:${terminal}`;
    await page.goto(address);
    const box = page.locator('#h5-translate-input');
    const send = async text => { await box.fill(text); await box.press('Enter'); };
    await page.locator('#h5-line-tools').waitFor();
    await settled(page);
    await send('Run the command `sleep 3`');
    const allow = page.locator('.h5-chat-allow');
    await (touch ? allow.tap() : allow.click());
    await until(async () => (await page.locator('.h5-chat-root[data-state="running"]').count()) === 1, 'the step runs');
    await send(MEANWHILE);
    await page.locator('.h5-chat-scroll .h5-chat-answer', { hasText: 'done' }).waitFor();
    await page.locator('.h5-chat-root[data-state="idle"]').waitFor();
    await settled(page);
    const before = await drawn(page);
    const at = before.findIndex(row => row === `user ${MEANWHILE}`);
    assert.ok(at > 0 && before.slice(at + 1).includes('answer done'), JSON.stringify(before));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `queued-history-${name}-live.png`) });

    await page.goto(address);
    await page.locator('.h5-chat-user', { hasText: MEANWHILE }).waitFor();
    await settled(page);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `queued-history-${name}-reloaded.png`) });
    assert.deepEqual(await drawn(page), before);
    assert.deepEqual(errors, []);
    console.log(`queued message after a reload, ${name}: ok`);
  } catch (error) {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `queued-history-${name}-failed.png`) });
    throw new Error(`${name}: ${error.stack}\n${errors.join('\n')}`);
  } finally { await context.close(); }
}

async function main() {
  const server = await startChatServer('ta-chat-queued-history-');
  let browser = null;
  try {
    const task = (await server.api('POST', '/api/tasks', { title: 'Queued history', work_dir: server.work })).id;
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
