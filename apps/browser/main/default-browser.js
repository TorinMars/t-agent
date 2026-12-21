'use strict';
// "Make T-Agent Browser the Default Browser..." (item 1.6, "Default-browser registration" in docs/design/browser-app.md). The work is done by the
// native helper set-default-browser (apps/browser/mac/set-default-browser.swift), which scripts/build-browser-app.js puts into the app's
// Resources folder. macOS shows its own confirmation sheet; this file only starts the helper and tells the person when it fails.
// No Electron import here: the app, the dialog and execFile are passed in, so test/browser-app-links.test.js runs it everywhere.
const path = require('node:path');
const fs = require('node:fs');

const HELPER_NAME = 'set-default-browser';
const HELPER_TIMEOUT_MS = 130 * 1000; // the helper itself gives up after 120 s

// Where the helper is: next to app.asar in the packaged app's Resources folder. null when it is not there (a development run, a build without swiftc).
function helperPath({ resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  if (!resourcesPath) return null;
  const file = path.join(resourcesPath, HELPER_NAME);
  return exists(file) ? file : null;
}

// Runs the helper with `args`; resolves { ok, text } (text: what it printed, or the reason it failed).
function runHelper({ execFile, helper, args }) {
  return new Promise(resolve => {
    execFile(helper, args, { timeout: HELPER_TIMEOUT_MS }, (error, stdout, stderr) => {
      const text = String((error ? (stderr || stdout || error.message) : stdout) || '').trim();
      resolve({ ok: !error, text });
    });
  });
}

// The menu item. `showError(title, message)` tells the person (Electron's dialog.showErrorBox).
async function makeDefaultBrowser({ execFile, showError, helper = helperPath() }) {
  if (!helper) {
    showError('Cannot set the default browser', 'This copy of T-Agent Browser has no helper for it. Build the app with: npm run build:browser-app');
    return { ok: false, reason: 'no-helper' };
  }
  const result = await runHelper({ execFile, helper, args: ['--set'] });
  if (!result.ok) {
    showError('The default browser was not changed', result.text || 'The helper stopped without a reason.');
    return { ok: false, reason: 'failed', text: result.text };
  }
  return { ok: true, text: result.text };
}

module.exports = { HELPER_NAME, helperPath, runHelper, makeDefaultBrowser };
