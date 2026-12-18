'use strict';
// Stage 2 of the Bitwarden check: load our own probe extension (probe-ext/) next to nothing else, collect its "PROBE:" console lines and check
// the page for what the scripting calls did. Usage: node probe.js <out-dir>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { startServer } = require('./test-server');

const APP = path.join(__dirname, '..', '..');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const [outDir] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bw-probe-'));
  const log = path.join(outDir, 'probe-events.jsonl');
  fs.rmSync(log, { force: true });
  const app = await _electron.launch({
    executablePath: ELECTRON, args: [APP], timeout: 60000,
    env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/login`, TA_BROWSER_EXTENSIONS_DIR: path.join(__dirname, 'probe-ext'), TA_BROWSER_EXTENSIONS_LOG: log },
  });
  try {
    await app.evaluate(() => global.taExtensionsSpike.ready);
    await sleep(14000);
    const page = await app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      return c.executeJavaScript('JSON.stringify({ probeMain: window.__probeMain || null, probeRegisteredMain: window.__probeRegisteredMain || null, probeIsolatedVisibleInMain: window.__probeIsolated || null })');
    });
    console.log('page (main world, before reload):', page);
    await app.evaluate(async ({ webContents }) => { const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login')); c.reload(); });
    await sleep(2500);
    const page2 = await app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      return c.executeJavaScript('JSON.stringify({ probeMain: window.__probeMain || null, probeRegisteredMain: window.__probeRegisteredMain || null })');
    });
    console.log('page (main world, after reload):', page2);
    // Does the library's popup (shown only after Chromium reports a preferred size) appear for a trivial popup page?
    const extId = await app.evaluate(async () => (await global.taExtensionsSpike.ready).id);
    await app.evaluate(async (_e, id) => global.taExtensionsSpike.openPopup(id), extId);
    await sleep(3000);
    console.log('probe popup window:', JSON.stringify(await app.evaluate(async ({ webContents, BrowserWindow }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('popup.html'));
      const w = c && BrowserWindow.fromWebContents(c);
      return w ? { bounds: w.getBounds(), visible: w.isVisible() } : null;
    })));
    // Web-accessible resource loaded from the page by a script tag (how Bitwarden's page script for passkeys is injected), with a plain static manifest entry.
    const war = await app.evaluate(async ({ webContents }, id) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      return c.executeJavaScript(`new Promise(resolve => { delete window.__probeRegisteredMain; const s = document.createElement('script'); s.src = 'chrome-extension://${id}/probe-main.js'; s.onload = () => resolve('loaded, ran=' + Boolean(window.__probeRegisteredMain)); s.onerror = () => resolve('error'); document.head.appendChild(s); setTimeout(() => resolve('timeout'), 4000); })`);
    }, extId);
    console.log('web-accessible script tag from page:', war);
    const dyn = await app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      return c.executeJavaScript(`new Promise(resolve => { const url = document.documentElement.dataset.probeGetUrl; const s = document.createElement('script'); s.src = url; s.onload = () => resolve({ url, result: 'loaded, ran=' + Boolean(window.__probeDyn) }); s.onerror = () => resolve({ url, result: 'error' }); document.head.appendChild(s); setTimeout(() => resolve({ url, result: 'timeout' }), 4000); })`);
    });
    console.log('use_dynamic_url resource via chrome.runtime.getURL:', JSON.stringify(dyn));
    for (const line of fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)) {
      const e = JSON.parse(line);
      if (e.kind === 'sw-console' && e.message.startsWith('PROBE:')) console.log(e.message.slice(6));
      else if (e.kind === 'sw-console' && e.level >= 2) console.log('SW-ERR', e.message);
    }
  } finally { await app.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
