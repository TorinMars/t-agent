'use strict';
// A harness of test/browser-app-sites-electron.test.js: it starts the real app (apps/browser/main/index.js) in the same process and drives the
// question before unsaved changes are lost from inside it. Playwright cannot be attached for this: it answers a page's leave dialog by itself and
// stops answering afterwards. The dialog is replaced by an answer of the harness. Prints one "RESULT {json}" line and exits.
const path = require('node:path');
const { app, dialog, webContents, BrowserWindow } = require('electron');

const BASE = process.env.TA_LEAVE_BASE;
const asked = [];
let answer = 0; // 0 Stay, 1 Leave
dialog.showMessageBoxSync = (_window, options) => { asked.push(options); return answer; };
require(path.join(__dirname, '..', '..', '..', 'apps', 'browser', 'main', 'index.js'));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, what) {
  for (let n = 0; n < 150; n += 1) { const value = await read(); if (value) return value; await sleep(100); }
  throw new Error(`timed out waiting for ${what}`);
}
const uiOf = win => win.webContents;
const tabs = win => uiOf(win).executeJavaScript('window.tagentBrowser.tabs.list()');
const call = (win, code) => uiOf(win).executeJavaScript(code);
const tabContents = url => webContents.getAllWebContents().find(c => c.getURL() === url);

// Opens `url` in the window, presses in it (a page may only ask after the person used it) and makes it ask before it goes.
async function formTab(win, url) {
  const tab = await call(win, `window.tagentBrowser.tabs.create(${JSON.stringify(url)})`);
  const contents = await until(() => { const found = tabContents(url); return found && !found.isLoading() ? found : null; }, url);
  await sleep(200);
  contents.focus();
  for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: 40, y: 25, button: 'left', clickCount: 1 });
  await sleep(200);
  await contents.executeJavaScript("addEventListener('beforeunload', event => event.preventDefault()); 1", true);
  return tab.id;
}

async function run() {
  const results = {};
  const first = await until(() => BrowserWindow.getAllWindows()[0], 'a window');
  await until(async () => (await tabs(first).catch(() => null))?.tabs.some(tab => tab.title === 'Site page'), 'the start page');

  const id = await formTab(first, `${BASE}/form`);
  const has = async () => (await tabs(first)).tabs.some(tab => tab.id === id);
  await call(first, `window.tagentBrowser.tabs.close(${id})`);
  await until(() => asked.length === 1, 'the question on close');
  await sleep(300);
  results.question = { message: asked[0].message, detail: asked[0].detail, buttons: asked[0].buttons, defaultId: asked[0].defaultId };
  results.stayOnClose = await has();
  await call(first, `window.tagentBrowser.tabs.navigate(${id}, ${JSON.stringify(`${BASE}/other`)})`);
  await until(() => asked.length === 2, 'the question on navigation');
  await sleep(300);
  results.stayOnNavigation = Boolean(tabContents(`${BASE}/form`));
  await call(first, `window.tagentBrowser.tabs.reload(${id})`);
  await until(() => asked.length === 3, 'the question on reload');
  await sleep(300);
  answer = 1;
  await call(first, `window.tagentBrowser.tabs.close(${id})`);
  await until(async () => !await has(), 'the tab to close');
  results.leaveOnClose = asked.length === 4;

  // A tab without a handler closes without a question.
  const plain = await call(first, `window.tagentBrowser.tabs.create(${JSON.stringify(`${BASE}/plain`)})`);
  await until(() => tabContents(`${BASE}/plain`), 'the plain page');
  await sleep(300);
  await call(first, `window.tagentBrowser.tabs.close(${plain.id})`);
  await until(async () => !(await tabs(first)).tabs.some(tab => tab.id === plain.id), 'the plain tab to close');
  results.noQuestionWithoutHandler = asked.length === 4;

  // A second window with a form and a plain tab.
  answer = 0;
  const known = new Set(BrowserWindow.getAllWindows());
  const moved = await call(first, `window.tagentBrowser.tabs.create(${JSON.stringify(`${BASE}/moved`)})`);
  await until(() => tabContents(`${BASE}/moved`), 'the page to move');
  await call(first, `window.tagentBrowser.tabs.detach(${moved.id})`);
  const second = await until(() => BrowserWindow.getAllWindows().find(win => !known.has(win)), 'a second window');
  await until(async () => (await tabs(second).catch(() => null))?.tabs.length === 1, 'its tab');
  await formTab(second, `${BASE}/window-form`);
  second.close();
  await until(() => asked.length === 5, 'the question on window close');
  await sleep(500);
  results.stayOnWindowClose = !second.isDestroyed() && (await tabs(second)).tabs.length === 2;
  answer = 1;
  second.close();
  await until(() => second.isDestroyed(), 'the window to close');
  results.leaveOnWindowClose = asked.length === 6 && BrowserWindow.getAllWindows().length === 1;
  return results;
}

app.whenReady().then(async () => {
  try { process.stdout.write(`RESULT ${JSON.stringify(await run())}\n`); app.exit(0); } catch (error) {
    process.stdout.write(`RESULT ${JSON.stringify({ error: String(error && error.stack || error), asked: asked.length })}\n`);
    app.exit(1);
  }
});
