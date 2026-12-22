'use strict';
// Shared by the tests that start the real T-Agent Browser (apps/browser) with Playwright's Electron launcher.

// Only for a computer whose clipboard nobody uses: the cases in which Chromium itself copies (a page's or an extension's
// navigator.clipboard) write the system pasteboard, which cannot be redirected, so they run only with this.
const systemClipboard = process.env.TA_TEST_SYSTEM_CLIPBOARD === '1';

// The app's main process keeps what it copies in memory: Electron's clipboard is the person's own pasteboard on macOS. uiWindow() does this for
// every launch. It does not cover what Chromium copies itself (contents.copy(), the Edit menu roles, a page's own copy): no test triggers those.
async function useMemoryClipboard(app) {
  await app.evaluate(({ clipboard }) => {
    if (globalThis.__taMemoryClipboard) return;
    globalThis.__taMemoryClipboard = true;
    let text = '';
    const memory = {
      readText: () => text,
      writeText: value => { text = String(value); },
      write: data => { text = String((data && data.text) || ''); },
      clear: () => { text = ''; },
      writeHTML: () => {}, writeImage: () => {}, writeRTF: () => {}, writeBookmark: () => {}, writeBuffer: () => {}, writeFindText: () => {},
    };
    Object.assign(clipboard, memory);
    if (Object.keys(memory).some(name => clipboard[name] !== memory[name])) throw new Error('the clipboard of the app could not be replaced');
  });
}

// The page of the first UI window, with the browser's UI loaded in it. app.firstWindow() alone is not enough: every tab is a page too, and a page
// may be handed over while it still navigates; a call into it then fails with "Execution context was destroyed".
async function uiWindow(app, ms = 30000) {
  await app.firstWindow();
  if (!systemClipboard) await useMemoryClipboard(app);
  const deadline = Date.now() + ms;
  let page;
  while (!(page = app.windows().find(each => /\/ui\/dist\/index\.html$/.test(each.url())))) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for the browser's UI page; pages: ${app.windows().map(each => each.url()).join(', ')}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await page.waitForLoadState('load');
  return page;
}

// For a call into a UI window that is being closed: its frame goes before its web contents count as destroyed.
const isClosingWindowError = error => /Render frame was disposed|Object has been destroyed/.test(String(error && error.message));

module.exports = { uiWindow, isClosingWindowError, systemClipboard };
