'use strict';
// Shared by the tests that start the real T-Agent Browser (apps/browser) with Playwright's Electron launcher.

// The page of the first UI window, with the browser's UI loaded in it. app.firstWindow() alone is not enough: every tab is a page too, and a page
// may be handed over while it still navigates; a call into it then fails with "Execution context was destroyed".
async function uiWindow(app, ms = 30000) {
  await app.firstWindow();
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

module.exports = { uiWindow, isClosingWindowError };
