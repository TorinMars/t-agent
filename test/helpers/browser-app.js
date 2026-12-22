'use strict';
// Shared by the tests that start the real T-Agent Browser (apps/browser) with Playwright's Electron launcher.

// The page of the first window, with the browser's UI loaded in it. app.firstWindow() alone may hand over the window before its own page has
// loaded: a call into it then fails with "Execution context was destroyed", above all on a busy machine.
async function uiWindow(app) {
  const page = await app.firstWindow();
  await page.waitForURL(/\/ui\/dist\/index\.html$/, { timeout: 30000 });
  return page;
}

// For a call into a UI window that is being closed: its frame goes before its web contents count as destroyed.
const isClosingWindowError = error => /Render frame was disposed|Object has been destroyed/.test(String(error && error.message));

module.exports = { uiWindow, isClosingWindowError };
