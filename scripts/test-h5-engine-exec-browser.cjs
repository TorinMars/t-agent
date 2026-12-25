// Browser test of "Let the main engine run commands here" in Settings → Connection (scripts/h5-shell/EngineExec.jsx), with the routes mocked: the switch is read
// when the group opens and echoes the server's value, a change is saved at once, a refused save shows the error and the value in effect, the recent runs are
// listed (a command, a copy, a running one with Stop), Stop posts to the run and the list is read again, an older server (404) shows nothing, and the Chinese
// page shows the dictionary text.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup: openSettingsGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');

const RUNS = [
  { id: 'r-live', kind: 'exec', direction: 'in', engine: 'K01', by: 'task 4 "Deploy", terminal t1', command: 'tail -f /var/log/app.log', cwd: '/home/dev', status: 'running', started_at: '2026-12-11T10:00:00.000Z', ms: null, code: null, signal: null, bytes: 0 },
  { id: 'r-done', kind: 'exec', direction: 'in', engine: 'K01', by: null, command: 'make test', cwd: '/home/dev/app', status: 'exited', started_at: '2026-12-11T09:00:00.000Z', ms: 2500, code: 2, signal: null, bytes: 0 },
  { id: 'r-copy', kind: 'put', direction: 'in', engine: 'K01', by: null, path: '/home/dev/a.txt', status: 'exited', started_at: '2026-12-11T08:00:00.000Z', ms: 40, code: null, signal: null, bytes: 2048 },
];

async function openPage(browser, { supported = true, enabled = true, zh = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'public/css/h5.css'), 'utf8') });
  if (zh) {
    await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
    for (const file of ['local-keys.js', 'i18n.js', 'i18n-zh-ui.js']) await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'public/js', file), 'utf8') });
    assert.equal(await page.evaluate(() => I18n.get()), 'zh');
  }
  await page.evaluate(({ supported, enabled, runs }) => {
    window.calls = [];
    window.exec = { supported, enabled, failNext: null, runs: JSON.parse(JSON.stringify(runs)) };
    window.fetch = async (url, options = {}) => {
      const method = options.method || 'GET';
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ method, url, body });
      const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.startsWith('/api/engine-exec/') && !exec.supported) return new Response('Cannot GET', { status: 404 });
      if (url === '/api/engine-exec/settings') {
        if (method === 'PUT') {
          if (exec.failNext) { const failed = exec.failNext; exec.failNext = null; return reply(failed.body, failed.status); }
          exec.enabled = body.enabled;
        }
        return reply({ enabled: exec.enabled });
      }
      if (url === '/api/engine-exec/recent') return reply({ runs: exec.runs });
      const stop = /^\/api\/engine-exec\/recent\/([^/]+)\/stop$/.exec(url);
      if (stop && method === 'POST') { exec.runs = exec.runs.map(run => (run.id === stop[1] ? { ...run, status: 'stopped', ms: 9000 } : run)); return reply({ run: {} }); }
      if (url === '/api/remote-servers') return reply([]);
      return new Response('Not found', { status: 404 });
    };
  }, { supported, enabled, runs: RUNS });
  await addShell(page);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  const execCalls = () => page.evaluate(() => window.calls.filter(call => call.url.startsWith('/api/engine-exec/')));
  return { page, errors, execCalls, openGroup: () => openSettingsGroup(page, 'connection') };
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    {
      const { page, errors, execCalls, openGroup } = await openPage(browser, { enabled: true });
      assert.equal((await execCalls()).length, 0, 'nothing is read until the group is opened');
      await openGroup();
      await page.waitForFunction(() => { const input = document.getElementById('h5-engine-exec-enabled'); return input && !input.disabled; });
      assert.equal(await page.isChecked('#h5-engine-exec-enabled'), true, 'the saved value (on) is echoed');
      assert.equal(await page.getAttribute('#h5-engine-exec-enabled', 'aria-label'), 'Let the main engine run commands here');
      assert.match(await page.locator('#h5-engine-exec').textContent(), /every run is recorded on both/);

      // The recent runs.
      await page.waitForFunction(() => document.querySelectorAll('.h5-engine-exec-run').length === 3);
      const rows = await page.$$eval('.h5-engine-exec-run', nodes => nodes.map(node => ({ id: node.dataset.run, what: node.querySelector('.h5-engine-exec-what').textContent, meta: node.querySelector('.h5-engine-exec-meta').textContent, stop: Boolean(node.querySelector('.h5-engine-exec-stop')) })));
      assert.deepEqual(rows.map(row => row.id), ['r-live', 'r-done', 'r-copy']);
      assert.equal(rows[0].what, 'tail -f /var/log/app.log');
      assert.match(rows[0].meta, /From K01/);
      assert.match(rows[0].meta, /Running/);
      assert.equal(rows[0].stop, true);
      assert.match(rows[1].meta, /Exit code 2/);
      assert.match(rows[1].meta, /2\.5 s/);
      assert.equal(rows[1].stop, false, 'a finished run has no Stop');
      assert.match(rows[2].what, /^Copy to this device: \/home\/dev\/a\.txt$/);
      assert.match(rows[2].meta, /2\.0 KiB/);

      // Stop posts to the run, then the list is read again.
      await page.click('.h5-engine-exec-run[data-run="r-live"] .h5-engine-exec-stop');
      await page.waitForFunction(() => document.querySelector('.h5-engine-exec-run[data-run="r-live"]').dataset.status === 'stopped');
      assert.ok((await execCalls()).some(call => call.method === 'POST' && call.url === '/api/engine-exec/recent/r-live/stop'));
      assert.equal(await page.locator('.h5-engine-exec-stop').count(), 0);

      // Turn it off: saved at once.
      await page.click('#h5-engine-exec-enabled');
      await page.waitForFunction(() => window.exec.enabled === false && document.getElementById('h5-engine-exec-enabled-saved').textContent === 'Saved');
      assert.deepEqual((await execCalls()).filter(call => call.method === 'PUT').map(call => call.body), [{ enabled: false }]);

      // A refused save: the error is shown and the value in effect comes back.
      await page.evaluate(() => { window.exec.failNext = { status: 500, body: { error: 'INTERNAL_ERROR' } }; });
      await page.click('#h5-engine-exec-enabled');
      await page.waitForFunction(() => /INTERNAL_ERROR/.test((document.getElementById('h5-engine-exec-feedback') || {}).textContent) && !document.getElementById('h5-engine-exec-enabled').disabled);
      assert.match(await page.locator('#h5-engine-exec-feedback').textContent(), /^Something went wrong \(INTERNAL_ERROR\)\.$/);
      assert.equal(await page.isChecked('#h5-engine-exec-enabled'), false, 'still off, as on the server');

      const outside = await page.evaluate(() => [...document.querySelectorAll('#h5-engine-exec, #h5-engine-exec *')].filter(el => { const box = el.getBoundingClientRect(); return box.width > 0 && (box.right > document.documentElement.clientWidth + 0.5 || box.left < -0.5); }).map(el => el.id || el.className));
      assert.deepEqual(outside, [], 'nothing of the part is outside the screen');
      assert.deepEqual(errors, []);
      await page.close();
    }

    // Three runs at first and every running one, then the rest in place.
    {
      const { page, errors, openGroup } = await openPage(browser, { enabled: true });
      await page.evaluate(() => {
        const done = window.exec.runs[1];
        window.exec.runs = [done, { ...done, id: 'r-2' }, { ...done, id: 'r-3' }, { ...done, id: 'r-4' }, window.exec.runs[0], { ...done, id: 'r-6' }];
      });
      await openGroup();
      await page.locator('#h5-engine-exec-all').waitFor();
      const visible = () => page.locator('.h5-engine-exec-run:visible').evaluateAll(nodes => nodes.map(node => node.dataset.run));
      assert.deepEqual(await visible(), ['r-done', 'r-2', 'r-3', 'r-live'], 'the first three and the running one');
      assert.equal(await page.locator('#h5-engine-exec-all').textContent(), 'Show all 6 runs');
      assert.equal(await page.getAttribute('#h5-engine-exec-all', 'aria-expanded'), 'false');
      await page.click('#h5-engine-exec-all');
      await page.locator('.h5-engine-exec-run[data-run="r-6"]').waitFor({ state: 'visible' });
      assert.equal((await visible()).length, 6);
      assert.equal(await page.locator('#h5-engine-exec-all').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }

    // Off by the server, empty list.
    {
      const { page, errors, openGroup } = await openPage(browser, { enabled: false });
      await page.evaluate(() => { window.exec.runs = []; });
      await openGroup();
      await page.waitForFunction(() => { const input = document.getElementById('h5-engine-exec-enabled'); return input && !input.disabled; });
      assert.equal(await page.isChecked('#h5-engine-exec-enabled'), false);
      await page.waitForFunction(() => /No commands or copies yet\./.test(document.getElementById('h5-engine-exec-empty').textContent));
      assert.deepEqual(errors, []);
      await page.close();
    }

    // An older server without the routes: no switch and no error.
    {
      const { page, errors, execCalls, openGroup } = await openPage(browser, { supported: false });
      await openGroup();
      await page.waitForFunction(() => window.calls.some(call => call.url === '/api/engine-exec/settings'));
      await page.waitForFunction(() => { const node = document.getElementById('h5-engine-exec'); return node && node.hidden; });
      assert.equal(await page.locator('#h5-engine-exec-enabled').count(), 0);
      assert.equal((await execCalls()).filter(call => call.method === 'PUT').length, 0);
      assert.deepEqual(errors, []);
      await page.close();
    }

    // The Chinese page shows the dictionary text.
    {
      const { page, errors, openGroup } = await openPage(browser, { enabled: true, zh: true });
      await openGroup();
      await page.waitForFunction(() => { const input = document.getElementById('h5-engine-exec-enabled'); return input && !input.disabled; });
      assert.equal(await page.getAttribute('#h5-engine-exec-enabled', 'aria-label'), zh('Let the main engine run commands here'));
      await page.waitForFunction(() => document.querySelectorAll('.h5-engine-exec-run').length === 3);
      assert.match(await page.locator('.h5-engine-exec-run[data-run="r-done"] .h5-engine-exec-meta').textContent(), new RegExp(zh('Exit code')));
      assert.equal(await page.locator('#h5-engine-exec-runs-title').textContent(), zh('Recent runs'));
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('h5 engine exec switch browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

// The Chinese text of an English key, read from the dictionary file (the test itself holds no Chinese).
function zh(key) {
  const source = fs.readFileSync(path.join(root, 'public/js/i18n-zh-ui.js'), 'utf8');
  const line = source.split('\n').find(text => text.startsWith(`  ${JSON.stringify(key)}:`));
  return JSON.parse(line.slice(line.indexOf(':') + 1).trim().replace(/,$/, ''));
}
