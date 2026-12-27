// Preload for the headless browser scripts (scripts/test-*-browser.cjs). Not a test itself: scripts/run-tests.js passes it with `--require` to the
// browser scripts it starts, and only to them (never through NODE_OPTIONS, which every child process would inherit, such as a fake TUI started
// inside a PTY). See "Browser preload" in docs/design/page-bundles-and-tests.md. Features, the first two off without their variable:
//
// - CHROME_PATH: every `chromium.launch(...)` that does not name an `executablePath` itself uses that browser. Many scripts already pass
//   CHROME_PATH on their own; the older ones launch Playwright's default Chromium, which is not installed on every machine.
// - TA_TEST_LOADS_FILE: every browser context the script creates through `chromium` (`launch()` then `newContext()` / `newPage()`, and
//   `launchPersistentContext()`) records the URL pathname of every request, and at process exit the set is written to that file as
//   `{ "paths": [...], "contexts": <number of contexts seen> }` (nothing is written by a process that saw no context). The runner turns it into the load record of the script ("Load records" in
//   docs/design/page-bundles-and-tests.md). Recording never makes a script fail: every step is guarded, and the file is written synchronously
//   because many scripts end with `process.exit(0)`.
// - Reduced motion (always on): every browser context the script creates without saying `reducedMotion` gets `reducedMotion: 'reduce'`, so the
//   page's own animations ("The page's own motion" in docs/design/page-motion.md: a page that fades out while it goes, a list row's copy that fades
//   where it was, a page that grows from 92%) do not race the script's checks of places, sizes and elements. A script that names `reducedMotion` or
//   `emulateMedia` anywhere in its source decides for itself and is left alone (the motion scripts measure the motion).
// - The session view at start (on unless the script asks otherwise): the page opens T-Attention over the session of a fresh load by default ("Open at
//   start", "Which session opens at start" in docs/design/shared-page-state.md), which the scripts written for the session view do not expect. Every
//   document of every context gets the page's own one-shot mark "reloaded by itself, showing the session" (`h5-reload-view` in sessionStorage) before
//   its scripts run, so each load behaves as with "The last session". A script that names `h5-open-at-start` anywhere in its source decides for itself.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const chromePath = process.env.CHROME_PATH;
const loadsFile = process.env.TA_TEST_LOADS_FILE;

// The browser script this process runs, and whether it decides the motion itself.
const script = process.argv.slice(1).find(arg => /-browser\.cjs$/.test(arg));
let reduceMotion = Boolean(script);
let sessionStart = Boolean(script);
try {
  const source = script ? fs.readFileSync(path.resolve(script), 'utf8') : '';
  if (/reducedMotion|emulateMedia\(/.test(source)) reduceMotion = false;
  if (source.includes('h5-open-at-start')) sessionStart = false;
} catch { /* unreadable: leave both on */ }

if (chromePath || loadsFile || reduceMotion || sessionStart) {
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

    if (reduceMotion) {
      // Options get `reducedMotion: 'reduce'` unless they say otherwise: `newContext(options)`, `newPage(options)`, `launchPersistentContext(dir, options)`.
      const reduce = (options = {}) => (options && typeof options === 'object' && !('reducedMotion' in options) ? { ...options, reducedMotion: 'reduce' } : options);
      const defaults = (target, name, at) => {
        try {
          const original = target[name];
          if (typeof original !== 'function') return;
          target[name] = function (...args) { const next = [...args]; next[at] = reduce(next[at]); return original.apply(this, next); };
        } catch { /* a frozen object: skip */ }
      };
      const reduceBrowser = browser => {
        try {
          if (!browser || browser.__taReduced) return;
          Object.defineProperty(browser, '__taReduced', { value: true });
          defaults(browser, 'newContext', 0);
          defaults(browser, 'newPage', 0);
        } catch { /* ignore */ }
      };
      defaults(chromium, 'launchPersistentContext', 1);
      wrap(chromium, 'launch', reduceBrowser);
    }
    if (sessionStart) {
      const mark = () => { try { window.sessionStorage.setItem('h5-reload-view', 'session'); } catch { /* a sandboxed frame */ } };
      // Wraps a method that resolves with a context or a page: the init script is in place before the caller gets it.
      const marked = (target, name) => {
        try {
          const original = target[name];
          if (typeof original !== 'function') return;
          target[name] = function (...args) {
            const result = original.apply(this, args);
            if (!result || typeof result.then !== 'function') return result;
            return result.then(async value => { if (value && typeof value.addInitScript === 'function') await value.addInitScript(mark); return value; });
          };
        } catch { /* a frozen object: skip */ }
      };
      const markBrowser = browser => {
        try {
          if (!browser || browser.__taMarked) return;
          Object.defineProperty(browser, '__taMarked', { value: true });
          marked(browser, 'newContext');
          marked(browser, 'newPage');
        } catch { /* ignore */ }
      };
      marked(chromium, 'launchPersistentContext');
      wrap(chromium, 'launch', markBrowser);
    }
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
