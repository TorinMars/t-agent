'use strict';
// Stage 1 of the Bitwarden check: load the extension into T-Agent Browser, wait, and print what happened.
// Usage: node explore.js <unpacked-extension-dir> <out-dir>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { startServer } = require('./test-server');

const APP = path.join(__dirname, '..', '..');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const [extDir, outDir] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bw-spike-'));
  const log = path.join(outDir, 'events.jsonl');
  fs.rmSync(log, { force: true });
  const app = await _electron.launch({
    executablePath: ELECTRON, args: [APP], timeout: 60000,
    env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/login`, TA_BROWSER_EXTENSIONS_DIR: extDir, TA_BROWSER_EXTENSIONS_LOG: log },
  });
  try {
    const ext = await app.evaluate(async () => { const s = global.taExtensionsSpike; try { const e = await s.ready; return { id: e.id, name: e.name, version: e.version }; } catch (e) { return { error: String(e) }; } });
    console.log('extension:', JSON.stringify(ext));
    await sleep(10000);
    const info = await app.evaluate(async ({ session, webContents }) => {
      const s = session.fromPartition('persist:tagent-browser');
      const running = s.serviceWorkers.getAllRunning();
      return { running, contents: webContents.getAllWebContents().map(c => ({ id: c.id, url: c.getURL(), type: c.getType() })) };
    });
    console.log(JSON.stringify(info, null, 1));
    const shot = async (name, pick) => {
      const b64 = await app.evaluate(async ({ webContents }, [pickSrc]) => {
        const c = webContents.getAllWebContents().find(eval(pickSrc));
        if (!c) return null;
        return (await c.capturePage()).toPNG().toString('base64');
      }, [pick]);
      if (b64) fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(b64, 'base64'));
      return b64 ? path.join(outDir, name + '.png') : null;
    };
    console.log('tab shot', await shot('tab-login', "c => c.getURL().includes('/login')"));
    // Content scripts: the isolated worlds the extension created in the page (listed through the DevTools protocol of the tab).
    const worlds = await app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      const seen = [];
      c.debugger.attach('1.3');
      c.debugger.on('message', (_e, method, params) => { if (method === 'Runtime.executionContextCreated') seen.push({ name: params.context.name, origin: params.context.origin, aux: params.context.auxData }); });
      await c.debugger.sendCommand('Runtime.enable');
      await new Promise(r => setTimeout(r, 300));
      c.reload();
      await new Promise(r => setTimeout(r, 4000));
      c.debugger.detach();
      return seen;
    });
    console.log('execution contexts after reload:', JSON.stringify(worlds));
    fs.writeFileSync(path.join(outDir, 'worlds.json'), JSON.stringify(worlds, null, 1));
    // Content scripts: what did the extension add to the page?
    const dom = await app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      return c.executeJavaScript(`JSON.stringify({ customElements: [...document.querySelectorAll('*')].map(e => e.tagName.toLowerCase()).filter(t => t.includes('-')), bw: [...document.querySelectorAll('[data-bwautofill],[data-bwlocked]')].length, attrs: [...document.querySelectorAll('input')].map(i => [...i.attributes].map(a => a.name).join(',')) })`);
    });
    console.log('dom', dom);
    // Web-accessible resources: the fido2 page script and the overlay iframes are loaded from the page through chrome-extension:// URLs.
    const war = await app.evaluate(async ({ webContents }, id) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().includes('/login'));
      return c.executeJavaScript(`(async () => {
        const r = {};
        try { const res = await fetch('chrome-extension://${id}/content/fido2-page-script.js'); r.fetchPageScript = res.status + ' ' + (await res.text()).length + ' bytes'; } catch (e) { r.fetchPageScript = 'failed: ' + e.message; }
        r.scriptTag = await new Promise(resolve => { const s = document.createElement('script'); s.src = 'chrome-extension://${id}/content/fido2-page-script.js'; s.onload = () => resolve('loaded'); s.onerror = () => resolve('error'); document.head.appendChild(s); setTimeout(() => resolve('timeout'), 4000); });
        r.credentialsCreateIsNativeAfterScript = /\\[native code\\]/.test(Function.prototype.toString.call(navigator.credentials.create));
        r.iframe = await new Promise(resolve => { const f = document.createElement('iframe'); f.src = 'chrome-extension://${id}/overlay/menu-list.html'; f.onload = () => resolve('loaded'); f.onerror = () => resolve('error'); document.body.appendChild(f); setTimeout(() => resolve('timeout'), 4000); });
        r.credentialsCreateIsNative = /\\[native code\\]/.test(Function.prototype.toString.call(navigator.credentials.create));
        return JSON.stringify(r);
      })()`);
    }, ext.id);
    console.log('web-accessible resources:', war);
    // The popup (the toolbar button).
    const popupId = await app.evaluate(async ({ webContents }, id) => global.taExtensionsSpike.openPopup(id), ext.id);
    console.log('popup web contents', popupId);
    await sleep(4000);
    // Headless: Chromium reports no preferred size for a hidden window, so the library never shows the popup (a trivial popup behaves the same, see probe.js); give it a size by hand to capture it.
    await app.evaluate(async ({ webContents, BrowserWindow }) => { const c = webContents.getAllWebContents().find(x => x.getURL().includes('popup/index.html')); BrowserWindow.fromWebContents(c).setBounds({ x: 100, y: 100, width: 380, height: 600 }); });
    await sleep(1500);
    const bounds = await app.evaluate(async ({ webContents, BrowserWindow }) => { const c = webContents.getAllWebContents().find(x => x.getURL().includes('popup/index.html')); const w = BrowserWindow.fromWebContents(c); return { bounds: w.getBounds(), visible: w.isVisible(), size: await c.executeJavaScript('[document.documentElement.scrollWidth, document.documentElement.scrollHeight]') }; });
    console.log('popup bounds', JSON.stringify(bounds));
    console.log('popup shot', await shot('popup', "c => c.getURL().startsWith('chrome-extension://') && c.getURL().includes('popup')"));
    const popupText = await app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(x => x.getURL().startsWith('chrome-extension://') && x.getURL().includes('popup'));
      return c ? { url: c.getURL(), text: await c.executeJavaScript('document.body.innerText.slice(0, 400)') } : null;
    });
    console.log('popup', JSON.stringify(popupText));
    await sleep(3000);
    fs.writeFileSync(path.join(outDir, 'explore.json'), JSON.stringify({ ext, info }, null, 1));
  } finally { await app.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
