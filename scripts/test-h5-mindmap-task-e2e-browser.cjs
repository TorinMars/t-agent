#!/usr/bin/env node
// Mind map topics linked to tasks, end to end: the real server (its own data folder and port) and the real page, headless, with no stand-in for the view
// or for the page's task actions. Create a task from a topic, link an existing one through the search, the mark following the task, Confirm done, Send
// back, Unlink and reload, the way back from the task (also a cold load with its link), copies and imports without links, and a phone with touch.
// See docs/design/mind-map-task-links.md. Set SCREENSHOTS=<folder> to save pictures.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const ROOT = path.resolve(__dirname, '..');
const WAIT = { timeout: 20000 };
const LIMIT_MS = 180000;
const SHOTS = process.env.SCREENSHOTS || '';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function startServer(temp) {
  const data = path.join(temp, 'server-data');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'map-task-e2e-test-secret-'.repeat(3),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: path.join(temp, 'home'), ZDOTDIR: path.join(temp, 'home'),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${output}`)), 20000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (found) { clearTimeout(timer); resolve(Number(found[1])); }
    });
  });
  return { base: `http://127.0.0.1:${port}`, child, log: () => output };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settled(page); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, name) }); } };

async function openPage(browser, base, errors, { phone = false, query = '' } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : { viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5${query}`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openMindmaps && window.H5UI.actions.openMindmap);
  return { context, page };
}

// A request of the person's own page, so it goes in with the page's access.
const api = (page, method, url, body) => page.evaluate(async ({ method, url, body }) => {
  const response = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}, { method, url, body });
async function until(read, test, what) {
  const end = Date.now() + WAIT.timeout;
  for (;;) {
    const value = await read();
    if (test(value)) return value;
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

const node = (page, id) => page.locator(`.mm-canvas .me-tpc[data-nodeid="me${id}"]`);
const mark = (page, id) => node(page, id).locator('.mm-task');
const markIs = (page, id, kind, word) => page.waitForFunction(([id, kind, word]) => {
  const el = document.querySelector(`.mm-canvas .me-tpc[data-nodeid="me${id}"] .mm-task`);
  return el && el.dataset.mark === kind && el.textContent === word;
}, [id, kind, word], WAIT);
const noMark = (page, id) => page.waitForFunction(id => !document.querySelector(`.mm-canvas .me-tpc[data-nodeid="me${id}"] .mm-task`), id, WAIT);
const menu = async (page, id) => { await node(page, id).click({ button: 'right', position: { x: 8, y: 8 } }); await page.locator('#mm-topic-note').waitFor(WAIT); };
const pick = (page, id) => node(page, id).click({ position: { x: 8, y: 8 } });

async function openMap(page, id) {
  // A view that remembers a map draws the list first and opens that map when the service answered: wait for the map then, so that the list is left
  // on purpose and not from under the click. `last` is what the view reads when it is made.
  const last = await page.evaluate(() => {
    const value = window.TAPageState.store.getItem('h5-mindmap-last');
    window.H5UI.actions.openMindmaps();
    return value;
  });
  if (last) {
    await page.locator('.mm-canvas .me-tpc').first().waitFor(WAIT);
    await page.locator('#mm-back').click();
  }
  const row = page.locator(`.mm-row[data-id="${id}"] .mm-row-open`);
  await row.click();
  await page.locator('.mm-canvas .me-tpc').first().waitFor(WAIT);
  await settled(page);
}
const reloadOn = async (page, id) => {
  await page.reload();
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openMindmaps);
  await openMap(page, id);
};
// Where the view is after the way back from a task: the selected topic of the open map.
const onTopic = async (page, id, title) => {
  await page.waitForFunction(id => { const el = document.querySelector('.mm-canvas .me-tpc.selected'); return el && el.nodeObj.id === id; }, id, WAIT);
  assert.equal(await page.locator('.mm-title').inputValue(), title, 'the right map');
};

// A task opened from a map shows on T-Attention's desk (its row selected, a phone: its sub-page), with no dialog; the edit view, which has the way back
// to the map, is one step further: More, then "Edit details".
async function editFromDesk(page, desk, id, { phone = false } = {}) {
  const task = page.locator(`${desk} .h5-desk-task[data-key="local:${id}"]`);
  await task.waitFor(WAIT);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, 'no dialog over the desk');
  const press = locator => (phone ? locator.tap() : locator.click());
  await settled(page);
  await press(page.locator(`${desk} .h5-desk-more`)); // a computer: in the pane; a phone: in the header of the sub-page
  await press(page.locator('.h5-desk-menu .h5-desk-edit'));
  await page.locator('#h5-attention-edit-name').waitFor(WAIT);
}

async function computer(browser, base, errors) {
  const { context, page } = await openPage(browser, base, errors);
  const existing = (await api(page, 'POST', '/api/attention', { title: 'Fix the login page', status: 'todo' })).id;
  const topic = (id, text) => ({ id, topic: text, children: [] });
  const doc = { nodeData: { id: 'root', topic: 'Release plan', children: [topic('a', 'Write the release note'), topic('b', 'Login'), topic('c', 'Target')] }, arrows: [], summaries: [], direction: 1 };
  const map = (await api(page, 'POST', '/api/mindmaps', { title: 'Release plan', data: doc })).id;
  const other = (await api(page, 'POST', '/api/mindmaps', { title: 'Other map', data: { ...doc, nodeData: { id: 'o', topic: 'Other map', children: [] } } })).id;
  const stored = async () => Object.fromEntries((await api(page, 'GET', `/api/mindmaps/${map}`)).data.nodeData.children.map(child => [child.id, child.task || null]));
  const task = id => api(page, 'GET', `/api/attention/${id}`).then(answer => answer.item);
  await openMap(page, map);

  // Create a task from a topic: the mark, the stored link, the way back, and the notice's Open.
  await menu(page, 'a');
  await page.locator('#mm-task-create').click();
  await markIs(page, 'a', 'dot', '');
  const linkA = (await until(stored, links => links.a, 'the saved link')).a;
  const created = await task(linkA.id);
  assert.equal(created.title, 'Write the release note');
  assert.deepEqual(created.meta.mindmap, { instance: created.meta.mindmap.instance, map, topic: 'a', title: 'Release plan' });
  const open = page.getByRole('button', { name: 'Open', exact: true });
  await open.waitFor(WAIT);
  await shot(page, 'create-notice.png');
  await open.click();
  await editFromDesk(page, '#h5-desk-pane', linkA.id);
  assert.equal(await page.locator('#h5-attention-edit-name').inputValue(), 'Write the release note', 'Open leads to the task');

  // The way back from the task's edit view.
  await page.locator('#h5-attention-edit-map').waitFor(WAIT);
  await shot(page, 'task-edit-view.png');
  await page.locator('#h5-attention-edit-map').click();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', ...WAIT });
  await onTopic(page, 'a', 'Release plan');

  // Link an existing task through the search.
  await menu(page, 'b');
  await page.locator('#mm-task-link').click();
  await page.locator('#mm-task-search').fill('login page');
  await page.locator('.mm-task-pick').filter({ hasText: 'Fix the login page' }).click();
  await markIs(page, 'b', 'dot', '');
  await until(stored, links => links.b && links.b.id === existing, 'the picked task');
  await until(() => task(existing), item => item.meta && item.meta.mindmap && item.meta.mindmap.topic === 'b', 'the way back of the picked task');

  // With the note panel open: the note is saved beside the mark, the mark still opens the task entries, and the panel follows the way to a topic.
  await menu(page, 'b');
  await page.locator('#mm-task-unlink').waitFor(WAIT);
  await page.locator('#mm-topic-note').click();
  await page.locator('#mm-note-panel .mm-block-input').fill('Both forms');
  await mark(page, 'a').click();
  await page.locator('#mm-task-open').waitFor(WAIT);
  await page.keyboard.press('Escape');
  await until(() => api(page, 'GET', `/api/mindmaps/${map}`), value => value.data.nodeData.children[1].note === 'Both forms', 'the note is saved');
  await pick(page, 'b');
  await markIs(page, 'b', 'dot', '');
  assert.equal((await stored()).b.id, existing, 'the note kept the link');
  await page.evaluate(target => window.H5UI.actions.openMindmap(target), { instance: linkA.instance, map, topic: 'a' });
  await page.waitForFunction(() => document.querySelector('.mm-note-topic').textContent === 'Write the release note', null, WAIT);
  await shot(page, 'notes-and-badges.png');
  await page.locator('#mm-note-close').click();
  await page.locator('#mm-note-panel').waitFor({ state: 'hidden', ...WAIT });

  // The mark follows the task.
  await api(page, 'PATCH', `/api/attention/${existing}`, { status: 'working' });
  await markIs(page, 'b', 'dot', 'Working');
  await api(page, 'PATCH', `/api/attention/${existing}`, { status: 'review', result: 'Both forms fixed' });
  await markIs(page, 'b', 'dot', 'Review');
  await api(page, 'PATCH', `/api/attention/${linkA.id}`, { status: 'review' });
  await markIs(page, 'a', 'dot', 'Review');
  await shot(page, 'map-badges.png');
  await menu(page, 'b');
  await page.locator('#mm-task-confirm').waitFor(WAIT);
  await shot(page, 'topic-menu.png');
  await page.locator('#mm-task-confirm').click();
  await markIs(page, 'b', 'check', '');
  await until(() => task(existing), item => item.status === 'done', 'confirmed');

  // Send back, with a reason.
  await menu(page, 'a');
  await page.locator('#mm-task-reject').click();
  await page.locator('.mm-dialog-wrap').waitFor(WAIT);
  await page.keyboard.type('Add the date');
  await page.keyboard.press('Enter');
  await until(() => task(linkA.id), item => item.status !== 'review', 'sent back');
  await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="mea"] .mm-task').textContent !== 'Review', null, WAIT);

  // A pasted copy has no link.
  await pick(page, 'a');
  await page.keyboard.press(`${MOD}+c`);
  await pick(page, 'c');
  await page.keyboard.press(`${MOD}+v`);
  await page.waitForFunction(() => document.querySelectorAll('.mm-canvas .me-tpc').length === 5, null, WAIT);
  assert.equal(await page.locator('.mm-canvas .me-tpc[data-task]').count(), 2, 'the paste made no link');
  await until(() => api(page, 'GET', `/api/mindmaps/${map}`), value => value.data.nodeData.children[2].children.length === 1, 'the paste is saved');
  assert.equal((await api(page, 'GET', `/api/mindmaps/${map}`)).data.nodeData.children[2].children[0].task, undefined);

  // Unlink, reload: still unlinked (the save says it knows the field, so the server puts nothing back).
  await menu(page, 'b');
  await page.locator('#mm-task-unlink').click();
  await noMark(page, 'b');
  await until(stored, links => !links.b, 'the unlink is saved');
  await until(() => task(existing), item => !item.meta || !item.meta.mindmap, 'the way back is gone');
  await reloadOn(page, map);
  await markIs(page, 'a', 'dot', await mark(page, 'a').textContent());
  assert.equal(await mark(page, 'b').count(), 0, 'still unlinked after a reload');
  assert.equal((await stored()).b, null);

  // Export the map and import the file: no links come with it.
  await page.locator('#mm-export').click();
  const [download] = await Promise.all([page.waitForEvent('download', WAIT), page.locator('#mm-export-md, #mm-export-markdown').first().click()]);
  const file = path.join(path.dirname(await download.path()), 'export.md');
  await download.saveAs(file);
  const before = (await api(page, 'GET', '/api/mindmaps'));
  const ids = list => (Array.isArray(list) ? list : list.maps).map(entry => entry.id);
  await page.locator('#mm-back').click();
  await page.locator('input.mm-file').setInputFiles(file);
  const made = await until(() => api(page, 'GET', '/api/mindmaps'), list => ids(list).length === ids(before).length + 1, 'the imported map');
  const imported = ids(made).find(id => !ids(before).includes(id));
  const importedDoc = JSON.stringify((await api(page, 'GET', `/api/mindmaps/${imported}`)).data);
  assert.ok(importedDoc.includes('Write the release note') && !importedDoc.includes('"task"'), 'the import made no links');

  // A cold load with the link of the way back, with another map looked at last.
  await reloadOn(page, other);
  const instance = linkA.instance;
  await page.goto(`${base}/h5?map=${encodeURIComponent(`${instance}|${map}`)}&topic=a`);
  await onTopic(page, 'a', 'Release plan');
  await page.waitForTimeout(1000); // the restore of the last map must not come after it
  await onTopic(page, 'a', 'Release plan');
  assert.equal(await page.evaluate(() => location.search), '', 'taken out of the address');
  await context.close();
  return { map, linkA };
}

async function phone(browser, base, errors, { map, linkA }) {
  const { context, page } = await openPage(browser, base, errors, { phone: true });
  if (await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
  await openMap(page, map);
  await mark(page, 'a').waitFor(WAIT);
  const box = await mark(page, 'a').boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.locator('.mm-sheet #mm-task-open').waitFor(WAIT);
  await shot(page, 'phone-sheet.png');
  const heights = await page.locator('.mm-sheet .mm-menu-item:not(#mm-task-info)').evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
  assert.ok(heights.every(height => height >= 44), `touch targets: ${heights}`);
  await page.waitForTimeout(650); // the click of the tap that opened the sheet is swallowed for a moment
  await page.locator('#mm-task-open').tap();
  await editFromDesk(page, '#h5-desk-page', linkA.id, { phone: true });
  await page.locator('#h5-attention-edit-map').tap();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', ...WAIT });
  await onTopic(page, 'a', 'Release plan');
  await page.locator('#mm-more').waitFor(WAIT);
  assert.equal((await api(page, 'GET', `/api/attention/${linkA.id}`)).item.meta.mindmap.topic, 'a');
  await context.close();
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-map-task-e2e-'));
  fs.mkdirSync(path.join(temp, 'home'), { recursive: true });
  const server = await startServer(temp);
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const made = await computer(browser, server.base, errors);
    await phone(browser, server.base, errors, made);
    assert.deepEqual(errors, [], 'page errors');
    console.log('h5 mind map task links end to end: ok');
  } catch (error) {
    console.error(server.log().slice(-3000));
    throw error;
  } finally {
    await browser.close();
    server.child.kill('SIGTERM');
    await new Promise(resolve => (server.child.exitCode === null ? server.child.once('exit', resolve) : resolve()));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
const limit = setTimeout(() => { console.error('time limit'); process.exit(1); }, LIMIT_MS);
main().then(() => clearTimeout(limit)).catch(error => { console.error(error); process.exit(1); });
