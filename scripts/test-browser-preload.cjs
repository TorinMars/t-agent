// Preload for the headless browser scripts (scripts/test-*-browser.cjs). Not a test itself: scripts/run-tests.js passes it with `--require` to the
// browser scripts it starts, and only to them (never through NODE_OPTIONS, which every child process would inherit, such as a fake TUI started
// inside a PTY). See "Browser preload" in docs/design/page-bundles-and-tests.md.
//
// When CHROME_PATH is set, every `chromium.launch(...)` that does not name an `executablePath` itself uses that browser. Many scripts already pass
// CHROME_PATH on their own; the older ones launch Playwright's default Chromium, which is not installed on every machine. Without CHROME_PATH this
// file does nothing.
'use strict';
const path = require('node:path');

if (process.env.CHROME_PATH) {
  let playwright = null;
  for (const base of [path.join(process.cwd(), 'node_modules'), path.join(__dirname, '..', 'node_modules')]) {
    try { playwright = require(path.join(base, 'playwright')); break; } catch { /* try the next place */ }
  }
  const chromium = playwright && playwright.chromium;
  if (chromium && !chromium.__taChromePath) {
    const launch = chromium.launch.bind(chromium);
    chromium.launch = (options = {}) => launch({ ...options, executablePath: options.executablePath || process.env.CHROME_PATH });
    Object.defineProperty(chromium, '__taChromePath', { value: true });
  }
}
