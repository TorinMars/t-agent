'use strict';
// Step 6 of the Bitwarden check: the same extensions in Playwright's own Chromium, to tell Electron's gaps from the extension's.
// Usage: node chromium-compare.js <bitwarden-dir> <out-dir>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer } = require('./test-server');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const [bwDir, outDir] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  const probeDir = path.join(__dirname, 'probe-ext');
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bw-chromium-')), {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${bwDir},${probeDir}`, `--load-extension=${bwDir},${probeDir}`],
  });
  try {
    const page = await ctx.newPage();
    const messages = [];
    const hook = w => w.on('console', m => messages.push(m.text()));
    ctx.serviceWorkers().forEach(hook); ctx.on('serviceworker', hook);
    await page.goto(`${base}/login`);
    await sleep(12000);
    for (const w of ctx.serviceWorkers()) console.log('service worker:', w.url());
    for (const m of messages) if (m.startsWith('PROBE:')) console.log(m.slice(6));
    console.log('other SW console:', JSON.stringify(messages.filter(m => !m.startsWith('PROBE:')).slice(0, 12)));
    const bw = ctx.serviceWorkers().find(w => w.url().includes('background.js') && !w.url().includes('probe'));
    const id = bw && new URL(bw.url()).host;
    console.log('bitwarden id', id);
    if (id) {
      const popup = await ctx.newPage();
      await popup.setViewportSize({ width: 380, height: 600 });
      await popup.goto(`chrome-extension://${id}/popup/index.html`);
      await sleep(3000);
      console.log('popup text:', JSON.stringify((await popup.innerText('body')).slice(0, 120)));
      await popup.screenshot({ path: path.join(outDir, 'chromium-popup.png') });
    }
  } finally { await ctx.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
