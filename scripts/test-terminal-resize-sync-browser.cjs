// A terminal program that redraws its frame by moving the cursor up (Ink, the library under Claude Code) must not be drawn wrongly after the page changes the
// size of the terminal ("Resizing in step with the PTY" in docs/design/terminals.md). The page at `/` with the real task routes, the real WebSocket handler,
// a real shell and a fake Ink-like program (test-support/fake-ink-tui.js) that redraws every few milliseconds, in real Chromium at phone size.
// The screen of the page's xterm is compared with the server's own snapshot of the same terminal (what a reload shows) after: a storm of size changes while
// the program draws, a size change while the terminal is hidden (another session shown) and shown again, and a reload at another size. With RESIZE_SYNC=0 the
// server behaves like an older one (no `resized` frames): the page then resizes at once, as before, and the comparison shows the damage.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { WebSocketServer } = require('ws');
const root = path.resolve(__dirname, '..');
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'h5-resize-sync-')));
process.env.T_AGENT_DATA_DIR = path.join(scratch, 'data');
process.env.TASKS_BASE_DIR = path.join(scratch, 'tasks');
require('../test-support/agent-homes').useTemporaryAgentHomes(); // the terminals of this process never use the person's agent homes
const auth = require.resolve('../middleware/auth');
require.cache[auth] = { id: auth, filename: auth, loaded: true, exports: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } };
const LEGACY = process.env.RESIZE_SYNC === '0';

// The server's own copy of every terminal: the snapshot parsers are recorded as they are made.
const snapshotModule = require('../lib/terminal-snapshot');
const snapshots = [];
const RealSnapshot = snapshotModule.TerminalSnapshot;
snapshotModule.TerminalSnapshot = class extends RealSnapshot { constructor(...args) { super(...args); snapshots.push(this); } };

const db = require('../db');
const terminal = require('../routes/terminal');
const app = express();
app.use(express.json({ limit: '32mb' }));
app.use('/api/tasks', require('../routes/tasks'));
app.use('/api/task-groups', require('../routes/task-groups'));
app.get('/api/remote-servers', (req, res) => res.json([]));
app.get('/auth/me', (req, res) => res.json({ work_dir: null, effective_work_dir: process.env.TASKS_BASE_DIR }));
app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
app.get('/', (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
app.use(express.static(path.join(root, 'public'), { index: false }));
app.use((req, res) => res.status(404).json({ error: 'not mocked' }));

const WAIT = { timeout: 20000 };
const TUI = path.join(root, 'test-support/fake-ink-tui.js');
// An older server: no `resize_sync` in the history and no `resized` frames.
function legacy(ws) {
  const send = ws.send.bind(ws);
  ws.send = (data, ...rest) => {
    if (Buffer.isBuffer(data)) {
      try {
        const message = JSON.parse(data.toString());
        if (message.type === 'resized') return undefined;
        if (message.type === 'history') { delete message.resize_sync; return send(Buffer.from(JSON.stringify(message)), ...rest); }
      } catch { /* terminal output */ }
    }
    return send(data, ...rest);
  };
}
const screenOfPage = (page, id) => page.evaluate(want => {
  const rows = [...document.querySelector(`.h5-xterm[data-terminal-id="${want}"] .xterm-rows`).children];
  return rows.map(row => row.textContent.replace(/\u00a0/g, ' ').trimEnd());
}, id);
function screenOfServer(snapshot) {
  const { buffer, rows } = snapshot.terminal;
  const lines = [];
  for (let i = 0; i < rows; i += 1) lines.push((buffer.active.getLine(buffer.active.baseY + i)?.translateToString(true) || '').trimEnd());
  return lines;
}
const sizeOfPage = (page, id) => page.evaluate(want => {
  const rows = document.querySelector(`.h5-xterm[data-terminal-id="${want}"] .xterm-rows`).children.length;
  return rows;
}, id);
// The program stops redrawing (`q`); both screens are read when nothing moves any more.
async function settled(page, id, snapshot, label) {
  await page.waitForTimeout(600);
  let page_ = await screenOfPage(page, id);
  let server = screenOfServer(snapshot);
  for (let i = 0; i < 20 && JSON.stringify(page_) !== JSON.stringify(server); i += 1) { await page.waitForTimeout(100); page_ = await screenOfPage(page, id); server = screenOfServer(snapshot); }
  const same = JSON.stringify(page_) === JSON.stringify(server);
  return { label, same, page: page_, server, sizes: `page rows ${page_.length}, server ${snapshot.terminal.cols}x${snapshot.terminal.rows}` };
}
const report = result => {
  if (result.same) return;
  const n = Math.max(result.page.length, result.server.length);
  const lines = [];
  for (let i = 0; i < n; i += 1) if ((result.page[i] || '') !== (result.server[i] || '')) lines.push(`  row ${i}\n    page  : ${result.page[i] || ''}\n    server: ${result.server[i] || ''}`);
  console.log(`${result.label} (${result.sizes}): the page differs from the server's screen in ${lines.length} rows\n${lines.slice(0, 6).join('\n')}`);
};

(async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => { if (LEGACY) legacy(ws); terminal.handleWs(ws, req, { login: 'owner' }); });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const results = [];
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const response = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Resize' }) });
    const task = await response.json();
    const make = async name => (await (await fetch(`${base}/api/tasks/${task.id}/terminals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: name }) })).json());
    const a = await make('Alpha');
    const b = await make('Beta');
    await page.goto(`${base}/`);
    const pick = async name => {
      if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').click();
      const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: name });
      if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Resize' }).first().click();
      await row.first().click();
      await page.locator('#h5-tasks').waitFor({ state: 'hidden', ...WAIT });
    };
    await pick('Alpha');
    await page.locator(`.h5-xterm[data-terminal-id="${a.terminal_id}"]`).waitFor(WAIT);
    await page.waitForTimeout(800);
    await page.keyboard.type(`node ${TUI}\n`);
    await page.waitForFunction(id => document.querySelector(`.h5-xterm[data-terminal-id="${id}"] .xterm-rows`)?.textContent.includes('bypass permissions'), a.terminal_id, WAIT);
    const snapshot = snapshots[0];
    const stop = async () => { await page.keyboard.type('q'); };
    const start = async () => { await page.keyboard.type(`node ${TUI}\n`); };

    // 1. A storm of size changes while the program draws.
    const widths = [360, 412, 320, 390, 344, 400, 330, 390];
    for (const width of widths) { await page.setViewportSize({ width, height: 844 - (width % 50) }); await page.waitForTimeout(40 + (width % 7) * 15); }
    await stop();
    results.push(await settled(page, a.terminal_id, snapshot, 'size storm'));

    // 2. The terminal is hidden (Beta shown), the window changes, Alpha is shown again while its program draws.
    await page.keyboard.press('Control+C');
    await start();
    await page.waitForTimeout(300);
    const before2 = `${snapshot.terminal.cols}x${snapshot.terminal.rows}`;
    await pick('Beta');
    await page.locator(`.h5-xterm[data-terminal-id="${b.terminal_id}"]`).waitFor(WAIT);
    await page.setViewportSize({ width: 340, height: 700 });
    await page.waitForTimeout(300);
    await pick('Alpha');
    await page.waitForTimeout(150);
    await stop();
    results.push(await settled(page, a.terminal_id, snapshot, 'hidden, resized, shown again'));
    console.log(`PTY size before hiding ${before2}, after showing again ${snapshot.terminal.cols}x${snapshot.terminal.rows}`);

    // 3. A reload at another size (the saved screen is replayed at the PTY's size, then the page asks for its own).
    await page.keyboard.press('Control+C');
    await start();
    await page.waitForTimeout(300);
    const before3 = `${snapshot.terminal.cols}x${snapshot.terminal.rows}`;
    await page.setViewportSize({ width: 410, height: 800 });
    await page.reload();
    await page.locator(`.h5-xterm[data-terminal-id="${a.terminal_id}"]`).waitFor(WAIT);
    await page.waitForTimeout(150);
    await page.locator('.h5-xterm:not([hidden]) .xterm-helper-textarea').focus();
    await stop();
    results.push(await settled(page, a.terminal_id, snapshots[0], 'reload at another size'));
    console.log(`PTY size before the reload ${before3}, after ${snapshots[0].terminal.cols}x${snapshots[0].terminal.rows}`);
    assert.deepEqual(errors, [], 'no page error');
    await context.close();
  } finally {
    await browser.close();
    terminal.shutdownTerminals?.();
    wss.close();
    server.closeAllConnections?.();
    server.close();
    db.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  results.forEach(report);
  const bad = results.filter(result => !result.same);
  console.log(`${LEGACY ? 'legacy server' : 'resize sync'}: ${results.map(r => `${r.label}=${r.same ? 'same' : 'DIFFERENT'}`).join(', ')}`);
  if (LEGACY) { process.exit(0); }
  assert.equal(bad.length, 0, 'the page shows what the server shows');
  console.log('ok');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
