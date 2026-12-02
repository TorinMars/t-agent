// Preload for the headless browser scripts (scripts/test-*-browser.cjs). Not a test itself: scripts/run-tests.js passes it with `--require` to the
// browser scripts it starts, and only to them (never through NODE_OPTIONS, which every child process would inherit, such as a fake TUI started
// inside a PTY). See "Browser preload" in docs/design/page-bundles-and-tests.md. Two independent features, each off without its variable:
//
// - CHROME_PATH: every `chromium.launch(...)` that does not name an `executablePath` itself uses that browser. Many scripts already pass
//   CHROME_PATH on their own; the older ones launch Playwright's default Chromium, which is not installed on every machine.
// - TA_TEST_LOADS_FILE: every browser context the script creates through `chromium` (`launch()` then `newContext()` / `newPage()`, and
//   `launchPersistentContext()`) records the URL pathname of every request, and at process exit the set is written to that file as
//   `{ "paths": [...], "contexts": <number of contexts seen> }` (nothing is written by a process that saw no context). The runner turns it into the load record of the script ("Load records" in
//   docs/design/page-bundles-and-tests.md). Recording never makes a script fail: every step is guarded, and the file is written synchronously
//   because many scripts end with `process.exit(0)`.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const chromePath = process.env.CHROME_PATH;
const loadsFile = process.env.TA_TEST_LOADS_FILE;

if (chromePath || loadsFile) {
  let playwright = null;
  for (const base of [path.join(process.cwd(), 'node_modules'), path.join(__dirname, '..', 'node_modules')]) {
    try { playwright = require(path.join(base, 'playwright')); break; } catch { /* try the next place */ }
  }
  const chromium = playwright && playwright.chromium;
  if (chromium && !chromium.__taPreload) {
    Object.defineProperty(chromium, '__taPreload', { value: true });
    const paths = new Set();
    let contexts = 0;
    const watch = context => {
      try {
        if (!context || context.__taWatched || typeof context.on !== 'function') return context;
        Object.defineProperty(context, '__taWatched', { value: true });
        contexts++;
        context.on('request', request => {
          try { paths.add(new URL(request.url()).pathname); } catch { /* not a URL: not a file of the page */ }
        });
      } catch { /* recording must never fail a script */ }
      return context;
    };
    // Wraps an async method of `target` so that the context(s) it resolves with are watched.
    const wrap = (target, name, pick) => {
      try {
        const original = target[name];
        if (typeof original !== 'function') return;
        target[name] = function (...args) {
          const result = original.apply(this, args);
          return result && typeof result.then === 'function' ? result.then(value => { try { pick(value); } catch { /* ignore */ } return value; }) : result;
        };
      } catch { /* a frozen object: skip */ }
    };
    const watchBrowser = browser => {
      try {
        if (!browser || browser.__taWrapped) return;
        Object.defineProperty(browser, '__taWrapped', { value: true });
        wrap(browser, 'newContext', watch);
        wrap(browser, 'newPage', page => watch(page && typeof page.context === 'function' ? page.context() : null));
      } catch { /* ignore */ }
    };

    if (chromePath) {
      const launch = chromium.launch.bind(chromium);
      chromium.launch = (options = {}) => launch({ ...options, executablePath: options.executablePath || chromePath });
    }
    if (loadsFile) {
      wrap(chromium, 'launch', watchBrowser);
      wrap(chromium, 'launchPersistentContext', watch);
      // Only a process that saw a context writes: `node --test <script>` runs the script in a child that gets the same --require, and the parent
      // (which never opens a browser) must not overwrite what the child wrote.
      process.on('exit', () => {
        try { if (contexts > 0) fs.writeFileSync(loadsFile, JSON.stringify({ paths: [...paths].sort(), contexts })); } catch { /* ignore */ }
      });
    }
  }
}
