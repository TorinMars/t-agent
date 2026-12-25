// The shell notebook in the page ("Shell notebook: the page" in docs/design/shell-notebook-page.md), in real headless Chromium against a stand-in
// engine (express on a free port) that implements the notebook API and stream of the contract with a scripted shell (no real PTY):
// - New session: Shell notebook after New Terminal with its flask and caption; its sub-list (New notebook, the task's .ipynb files with file and
//   time, Back); New notebook makes a notebook row and opens its view (no terminal socket).
// - The view as a terminal whose history can be edited: the prompt row (Enter runs and the command moves up, Shift+Enter and an unfinished command
//   add a line), editing and running an earlier command, the arrows and command mode, delete with Undo (sent when the capsule ends or the notebook is
//   left), the cell's menu and "+ Code · + Text", run all with a failure, Stop returning the queued last cell to the row, input on the output line,
//   the full-screen line, a long output's last 40 lines, following and "New output", text cells, long cells folding, ops of another client while
//   this page types, the header's buttons and menu, no box on a cell and every row a terminal row high.
// - 1440x900 with a mouse, 390x844 touch (tap to select then edit, 44px targets, the sheet) and the Chinese interface.
// SCREENSHOTS=<dir> saves pictures of each step.
const assert = require('node:assert/strict');
const { backCloses } = require('./h5-back-helper.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-notebook-browser-')); // nothing here can reach the person's data
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const ESC = '\u001b';
const CHOICES = ['Claude', 'Terminal', 'Notebook'];
const AT_1 = new Date(2026, 10, 23, 14, 21).getTime();
const AT_2 = new Date(2026, 10, 20, 9, 5).getTime();

// ── The stand-in engine ──
function createEngine() {
  const state = { terminals: [], notebooks: new Map(), posts: [], inputs: [], opsPosts: [], runs: [], seq: 0 };
  const code = (id, source = '') => ({ id, type: 'code', source, count: null, state: 'idle', exit: null, duration_ms: null, started_at: null, ended_at: null, lines: [], dropped: 0 });
  function makeNotebook(tid, title, file, cells) {
    const nb = { id: tid, task_id: 1, title, path: file, folder: '/home/t/tasks/self', revision: 1,
      kernel: { state: 'stopped', shell: 'zsh', running: null, queue: [], waiting_input: false, counter: 0 }, cells, clients: new Set(), waiter: null };
    state.notebooks.set(tid, nb);
    return nb;
  }
  const doc = nb => ({ id: nb.id, task_id: nb.task_id, title: nb.title, path: nb.path, folder: nb.folder, revision: nb.revision, kernel: nb.kernel, cells: nb.cells });
  const send = (nb, event) => { for (const res of nb.clients) res.write(`data: ${JSON.stringify(event)}\n\n`); };
  const cellOf = (nb, id) => nb.cells.find(cell => cell.id === id);
  // A running cell that is deleted lives on until its run ends, as in the engine (services/notebook-kernels.js keeps the run's cell object).
  const liveCell = (nb, id) => cellOf(nb, id) || (nb.current && nb.current.id === id ? nb.current : null);
  const patch = (nb, id, change) => { Object.assign(liveCell(nb, id), change); send(nb, { type: 'cell', id, patch: change }); };
  const output = (nb, id, from, lines) => { const cell = liveCell(nb, id); cell.lines = cell.lines.slice(0, from).concat(lines); send(nb, { type: 'output', id, from, lines, dropped: cell.dropped }); };
  const kernel = (nb, change) => { Object.assign(nb.kernel, change); send(nb, { type: 'kernel', kernel: nb.kernel }); };
  const later = ms => new Promise(resolve => setTimeout(resolve, ms));

  function finish(nb, id, exit, end) {
    const cell = liveCell(nb, id);
    const ended = Date.now();
    patch(nb, id, { state: end, exit, ended_at: ended, duration_ms: ended - cell.started_at });
    const cleared = end === 'failed' || end === 'stopped' || end === 'interrupted';
    if (cleared) for (const other of nb.kernel.queue) patch(nb, other, { state: 'idle' });
    kernel(nb, { running: null, waiting_input: false, queue: cleared ? [] : nb.kernel.queue, state: nb.kernel.state === 'stopped' ? 'stopped' : 'idle' });
    nb.waiter = null;
    setTimeout(() => pump(nb), 10);
  }
  async function execute(nb, cell) {
    const id = cell.id;
    const [word, arg, pause] = cell.source.trim().split(/\s+/);
    const running = () => cellOf(nb, id) && cellOf(nb, id).state === 'running' && nb.kernel.running === id;
    if (word === 'echo') { await later(150); if (!running()) return; output(nb, id, 0, cell.source.trim().split('\n').map(line => line.replace(/^echo\s*/, ''))); finish(nb, id, 0, 'done'); return; }
    if (word === 'color') { output(nb, id, 0, [`${ESC}[31mred${ESC}[0m and ${ESC}[1;32mbold green`, `still green${ESC}[0m plain`, `${ESC}[38;5;208morange${ESC}[0m ${ESC}[7minverse${ESC}[0m`]); finish(nb, id, 0, 'done'); return; }
    if (word === 'progress') { output(nb, id, 0, ['Downloading 10%']); await later(100); output(nb, id, 0, ['Downloading 100%', 'done']); finish(nb, id, 0, 'done'); return; }
    if (word === 'stream') {
      const total = Number(arg) || 1000;
      for (let at = 0; at < total; at += 250) {
        if (!running()) return;
        output(nb, id, at, Array.from({ length: Math.min(250, total - at) }, (_, k) => `line ${at + k + 1}`));
        await later(Number(pause) || 20);
      }
      finish(nb, id, 0, 'done');
      return;
    }
    if (word === 'fail') { await later(80); output(nb, id, 0, ['! [rejected] main -> main (fetch first)', 'error: failed to push some refs']); finish(nb, id, 1, 'failed'); return; }
    if (word === 'htop' || word === 'vim') { await later(50); const cellNow = cellOf(nb, id); cellNow.program = word; patch(nb, id, { state: 'fullscreen', exit: 130, program: word, ended_at: Date.now(), duration_ms: 50 }); kernel(nb, { running: null, queue: [], state: 'idle' }); for (const other of nb.kernel.queue) patch(nb, other, { state: 'idle' }); setTimeout(() => pump(nb), 10); return; }
    if (word === 'read') {
      output(nb, id, 0, ['Release now? [y/N] ']);
      kernel(nb, { waiting_input: true });
      const text = await new Promise(resolve => { nb.waiter = { input: resolve, stop: () => resolve(null) }; });
      if (text === null) return;
      output(nb, id, 0, [`Release now? [y/N] ${text}`, `got ${text}`]);
      finish(nb, id, 0, 'done');
      return;
    }
    if (word === 'wait') { await new Promise(resolve => { nb.waiter = { input: () => {}, stop: resolve }; }); return; }
    await later(30);
    if (running()) finish(nb, id, 0, 'done');
  }
  function pump(nb) {
    if (nb.kernel.running || !nb.kernel.queue.length || nb.kernel.state === 'starting' || nb.kernel.state === 'stopped') return;
    const id = nb.kernel.queue[0];
    const counter = nb.kernel.counter + 1;
    patch(nb, id, { state: 'running', count: counter, started_at: Date.now(), exit: null, ended_at: null, duration_ms: null });
    kernel(nb, { state: 'busy', running: id, queue: nb.kernel.queue.slice(1), counter });
    nb.current = cellOf(nb, id);
    void execute(nb, nb.current);
  }
  function applyOps(nb, list) {
    for (const op of list) {
      const at = nb.cells.findIndex(cell => cell.id === op.id);
      if (op.op === 'insert') nb.cells.splice(Math.min(op.index, nb.cells.length), 0, op.cell.type === 'code' ? code(op.cell.id || `s${++state.seq}`, op.cell.source) : { id: op.cell.id, type: 'markdown', source: op.cell.source });
      else if (op.op === 'set' && at >= 0) nb.cells[at].source = op.source;
      else if (op.op === 'type' && at >= 0) nb.cells[at] = op.type === 'code' ? code(nb.cells[at].id, nb.cells[at].source) : { id: nb.cells[at].id, type: 'markdown', source: nb.cells[at].source };
      else if (op.op === 'delete' && at >= 0) nb.cells.splice(at, 1);
      else if (op.op === 'move' && at >= 0) { const [cell] = nb.cells.splice(at, 1); nb.cells.splice(op.index, 0, cell); }
    }
    nb.revision += 1;
  }

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: '/home/t/tasks/self' }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(state.terminals));
  app.post('/api/tasks/1/terminals', (req, res) => {
    const body = req.body || {};
    state.posts.push(body);
    if (body.agent === 'notebook') {
      const file = body.session_id || `notebooks/notebook${state.terminals.filter(row => row.agent === 'notebook').length ? `-${state.terminals.length}` : ''}.ipynb`;
      const existing = state.terminals.find(row => row.agent === 'notebook' && row.notebook === file);
      if (existing) return res.json({ ...existing, existing: true });
      const tid = `nb${++state.seq}`;
      const title = body.title || (body.session_id ? path.basename(file, '.ipynb') : `Notebook ${state.terminals.filter(row => row.agent === 'notebook').length + 1}`);
      const row = { terminal_id: tid, title, agent: 'notebook', notebook: file, work_dir: '/home/t/tasks/self' };
      state.terminals.push(row);
      makeNotebook(tid, title, file, [code(`c${++state.seq}`)]);
      return res.status(201).json(row);
    }
    const row = { terminal_id: `t${++state.seq}`, title: body.title || `Terminal ${state.terminals.length + 1}`, agent: body.agent || null };
    state.terminals.push(row);
    return res.status(201).json(row);
  });
  app.get('/api/tasks/1/agent-sessions', (req, res) => res.json(req.query.agent === 'notebook'
    ? [{ id: 'notebooks/release-check.ipynb', title: 'release-check', updated_at: AT_1 }, { id: 'notebooks/disk-cleanup.ipynb', title: 'disk-cleanup', updated_at: AT_2 }] : []));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  const nbOf = (req, res) => { const nb = state.notebooks.get(req.params.tid); if (!nb) res.status(404).json({ error: 'NOTEBOOK_NOT_FOUND' }); return nb; };
  app.get('/api/tasks/1/notebooks/:tid', (req, res) => { const nb = nbOf(req, res); if (nb) res.json(doc(nb)); });
  app.get('/api/tasks/1/notebooks/:tid/events', (req, res) => {
    const nb = nbOf(req, res);
    if (!nb) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'snapshot', notebook: doc(nb) })}\n\n`);
    nb.clients.add(res);
    req.on('close', () => nb.clients.delete(res));
  });
  app.post('/api/tasks/1/notebooks/:tid/ops', (req, res) => {
    const nb = nbOf(req, res);
    if (!nb) return;
    state.opsPosts.push(req.body);
    applyOps(nb, req.body.ops || []);
    send(nb, { type: 'ops', revision: nb.revision, ops: req.body.ops, by: req.body.client });
    res.json({ revision: nb.revision });
  });
  app.post('/api/tasks/1/notebooks/:tid/run', (req, res) => {
    const nb = nbOf(req, res);
    if (!nb) return;
    state.runs.push({ ids: req.body.ids, sources: req.body.ids.map(id => (cellOf(nb, id) || {}).source) });
    for (const id of req.body.ids) {
      const cell = cellOf(nb, id);
      if (!cell || cell.type !== 'code' || nb.kernel.queue.includes(id) || nb.kernel.running === id) continue;
      nb.kernel.queue.push(id);
      patch(nb, id, { state: 'queued' });
    }
    if (nb.kernel.state === 'stopped') { kernel(nb, { state: 'starting' }); setTimeout(() => { kernel(nb, { state: 'idle' }); pump(nb); }, 60); }
    else { send(nb, { type: 'kernel', kernel: nb.kernel }); pump(nb); }
    res.json({ kernel: nb.kernel });
  });
  const stopRunning = (nb, end) => {
    const id = nb.kernel.running;
    const waiter = nb.waiter;
    if (id) finish(nb, id, end === 'stopped' ? 130 : null, end);
    if (waiter) waiter.stop();
  };
  app.post('/api/tasks/1/notebooks/:tid/interrupt', (req, res) => { const nb = nbOf(req, res); if (!nb) return; stopRunning(nb, 'stopped'); res.json({ kernel: nb.kernel }); });
  app.post('/api/tasks/1/notebooks/:tid/restart', (req, res) => {
    const nb = nbOf(req, res);
    if (!nb) return;
    stopRunning(nb, 'interrupted');
    kernel(nb, { state: 'starting', queue: [] });
    setTimeout(() => kernel(nb, { state: 'idle' }), 60);
    res.json({ kernel: nb.kernel });
  });
  app.post('/api/tasks/1/notebooks/:tid/stop', (req, res) => { const nb = nbOf(req, res); if (!nb) return; kernel(nb, { state: 'stopped' }); stopRunning(nb, 'interrupted'); res.json({ kernel: nb.kernel }); });
  app.post('/api/tasks/1/notebooks/:tid/input', (req, res) => {
    const nb = nbOf(req, res);
    if (!nb) return;
    if (!nb.kernel.running) return res.status(409).json({ error: 'NO_RUNNING_CELL' });
    state.inputs.push(req.body.text);
    if (nb.waiter) nb.waiter.input(req.body.text);
    return res.json({ ok: true });
  });
  app.post('/api/tasks/1/notebooks/:tid/clear', (req, res) => {
    const nb = nbOf(req, res);
    if (!nb) return;
    for (const cell of nb.cells) if (cell.type === 'code' && (!req.body.ids || req.body.ids.includes(cell.id))) { output(nb, cell.id, 0, []); patch(nb, cell.id, { state: 'idle', exit: null, duration_ms: null, started_at: null, ended_at: null }); }
    res.json({ revision: nb.revision });
  });
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, state, code, makeNotebook, doc, send, applyOps,
    // Deletes a notebook row: its stream ends normally, as the engine does.
    remove(tid) { const nb = state.notebooks.get(tid); state.notebooks.delete(tid); state.terminals = state.terminals.filter(row => row.terminal_id !== tid); for (const res of nb.clients) res.end(); } };
}

// ── The page ──
async function openPage(browser, base, wide, extra = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...extra }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}), ...extra });
  // The page never touches the computer's clipboard here.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; }, readText: async () => 'git diff --stat' }, configurable: true });
  });
  if (extra.locale === 'zh-CN') await context.addInitScript(() => localStorage.setItem('ta-lang', 'zh'));
  const page = await context.newPage();
  const errors = [];
  const sockets = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', socket => sockets.push(socket.url()));
  await page.goto(`${base}/h5`);
  return { context, page, errors, sockets, wide, press: locator => (wide ? locator.click() : locator.tap()) };
}
// Waits for a condition of the stand-in engine (polled; the page's requests arrive on their own time).
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const cellsOf = page => page.locator('#h5-notebook .nb-cell');
const codeCell = (page, n) => page.locator('#h5-notebook .nb-cell[data-type="code"]').nth(n);
const rowOf = page => page.locator('#h5-notebook textarea.nb-row-input');
const resultText = cell => cell.locator('.nb-meta').textContent();
const waitFor = async (page, fn, arg) => page.waitForFunction(fn, arg, WAIT);
const waitResult = async (page, cell, pattern) => waitFor(page, ([node, source]) => new RegExp(source).test(node.querySelector('.nb-meta')?.textContent || ''), [await cell.elementHandle(), pattern.source]);
const focusedIn = (page, locator) => locator.evaluate(node => node === document.activeElement || node.contains(document.activeElement));
// The sources of the transcript, without the prompt row.
const sourcesOf = page => page.evaluate(() => [...document.querySelectorAll('#h5-notebook .nb-cell textarea.nb-input:not(.nb-md-input)')].map(node => node.value));

async function openSheet(t) {
  if (!t.wide && !(await t.page.locator('#h5-tasks').isVisible())) await t.page.locator('#h5-open-tasks').tap();
  await t.page.locator('#h5-tasks .h5-task-item', { hasText: 'SELF-TAGENT' }).waitFor(WAIT);
  if (!t.wide) await settled(t.page);
}
async function openDialog(t) {
  const { page, wide } = t;
  await openSheet(t);
  const row = '#h5-tasks .h5-task-row:has(.h5-task-title:text-is("SELF-TAGENT"))';
  if (wide) await page.locator(`${row} .h5-task-add`).click();
  else {
    await page.locator(`${row} .h5-task-more`).tap();
    await page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'New session' }).tap();
  }
  await page.locator('#h5-new-session #h5-term-menu-actions button').first().waitFor(WAIT);
  await settled(page);
}
const choiceLabels = page => page.locator('#h5-new-session #h5-term-menu-actions button .h5-choice-label').allTextContents();

async function postOps(engine, nb, client, ops) {
  engine.applyOps(nb, ops);
  engine.send(nb, { type: 'ops', revision: nb.revision, ops, by: client });
}
// The cells of a notebook set by this test as another device would (through the engine): `sources` in the transcript, then an empty last cell (the
// prompt row's), so none of them stands in the row.
async function setSources(page, engine, nb, sources) {
  const ops = nb.cells.map(cell => ({ op: 'delete', id: cell.id }));
  [...sources, ''].forEach((source, index) => ops.push({ op: 'insert', index, cell: { id: `x${++engine.state.seq}`, type: 'code', source } }));
  await postOps(engine, nb, 'test', ops);
  await waitFor(page, list => JSON.stringify([...document.querySelectorAll('#h5-notebook .nb-cell textarea.nb-input')].map(node => node.value)) === JSON.stringify(list), sources);
  await waitFor(page, () => document.querySelector('#h5-notebook textarea.nb-row-input').value === '');
}
const cellMenu = async (t, cell) => {
  if (t.wide) await cell.hover();
  else await cell.locator('.nb-gut').tap();
  await t.press(cell.locator('.nb-more'));
  await t.page.locator('.nb-menu').waitFor(WAIT);
};
const pick = (t, action) => t.press(t.page.locator(`.nb-menu .nb-menu-item[data-action="${action}"]`));
const menuItems = page => page.locator('.nb-menu .nb-menu-item').evaluateAll(nodes => nodes.map(node => `${node.textContent}${node.disabled ? ' (off)' : ''}`));

// No cell is a box: no border, no outline, no background of its own; every line is as high as a terminal row.
async function flatAndOnTheGrid(page, label) {
  const found = await page.evaluate(() => {
    const root = document.querySelector('#h5-notebook .nb-root');
    const row = parseFloat(getComputedStyle(root).getPropertyValue('--nb-r'));
    const boxed = [...root.querySelectorAll('.nb-cell, .nb-code, .nb-output, .nb-hl, .nb-input')].filter(node => {
      const css = getComputedStyle(node);
      return ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(css[`border${side}Width`]) > 0) || css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.boxShadow !== 'none';
    }).map(node => node.className);
    const off = [...root.querySelectorAll('.nb-line, .nb-gap, .nb-note, .nb-full, .nb-fold, .nb-stopped-here, .nb-cell[data-type="code"]:not([data-selected]):not(:hover) > .nb-first')].filter(node => {
      const height = node.getBoundingClientRect().height;
      return height > 0 && Math.abs(height / row - Math.round(height / row)) * row > 0.5;
    }).map(node => `${node.className}: ${node.getBoundingClientRect().height} (row ${row})`);
    return { row, boxed, off };
  });
  assert.ok(found.row >= 12 && found.row <= 20, `${label}: the terminal's row height (${found.row})`);
  assert.deepEqual(found.boxed, [], `${label}: no box, border or background on a cell`);
  assert.deepEqual(found.off, [], `${label}: every row is a terminal row high`);
}

async function computer(browser, base, engine) {
  const t = await openPage(browser, base, true);
  const { page } = t;
  const label = 'computer';
  // New session: Shell notebook after New Terminal, with its flask and its caption.
  await openDialog(t);
  assert.deepEqual(await choiceLabels(page), CHOICES, `${label}: the kinds, Shell notebook last`);
  const row = page.locator('#h5-new-session #h5-term-menu-actions button').nth(2);
  assert.equal(await row.locator('.h5-choice-mark').getAttribute('data-mark'), 'notebook');
  assert.equal(await row.locator('.h5-choice-mark svg path').getAttribute('stroke-width'), '1.5', `${label}: the self-drawn flask`);
  assert.equal(await row.locator('.h5-choice-note').textContent(), 'cells that share one shell');
  await row.locator('xpath=following-sibling::span').click(); // the chevron: the earlier notebooks
  await page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'release-check' }).waitFor(WAIT);
  assert.deepEqual(await choiceLabels(page), ['Back', 'New notebook', 'release-check', 'disk-cleanup'], `${label}: the sub-list`);
  await page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'New notebook' }).click();
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(engine.state.posts.at(-1), { agent: 'notebook' });
  await page.locator('#h5-notebook .nb-root').waitFor(WAIT);
  await rowOf(page).waitFor(WAIT);
  const tid = engine.state.terminals.at(-1).terminal_id;
  const nb = engine.state.notebooks.get(tid);

  // The empty notebook: the prompt row and a dim line, no cell.
  await page.locator('#h5-notebook .nb-empty', { hasText: 'Type a command and press Enter' }).waitFor(WAIT);
  assert.equal(await cellsOf(page).count(), 0);
  await shot(page, 'computer-empty.png');
  // The header: one line, Run all off, no Stop, the shell's state as text, the flask tile.
  assert.equal(await page.locator('.h5-header-notebook #h5-session-name').textContent(), 'Notebook 1');
  await waitFor(page, () => (document.querySelector('.h5-header-notebook #h5-open-tasks') || {}).title === 'notebooks/notebook.ipynb · Saved');
  assert.equal(await page.locator('#h5-notebook-chip').textContent(), 'shell stopped');
  assert.equal(await page.locator('#h5-notebook-run-all').isDisabled(), true, `${label}: nothing to run`);
  assert.equal(await page.locator('#h5-notebook-stop').count(), 0);
  const runAllBox = await page.locator('#h5-notebook-run-all').boundingBox();
  assert.deepEqual([runAllBox.width, runAllBox.height], [32, 32], `${label}: 32px header buttons`);
  assert.equal(await page.locator('.h5-header-notebook .h5-header-tile svg path[stroke-width="1.5"]').count() >= 1, true, `${label}: the flask in the header`);
  assert.equal(await page.locator('#h5-term-width').count(), 0);
  assert.equal(t.sockets.filter(url => url.includes('terminalId=nb')).length, 0, `${label}: no terminal socket for the notebook`);
  const box = await page.locator('#h5-notebook').boundingBox();
  const header = await page.locator('.h5-header').boundingBox();
  assert.ok(Math.abs(box.y - (header.y + header.height)) <= 1 && box.x >= 352 - 1 && Math.abs(box.y + box.height - 900) <= 1, `${label}: the view lies over the terminal area`);

  // Type in the prompt row, Enter: the command moves up, runs, and the row is empty again.
  const prompt = rowOf(page);
  await prompt.click();
  await page.keyboard.type('echo hello');
  await waitFor(page, () => document.querySelector('#h5-notebook-sub').textContent.endsWith('Saved'));
  assert.equal(nb.cells[0].source, 'echo hello', `${label}: the text reached the engine`);
  assert.equal(await cellsOf(page).count(), 0, `${label}: a command that never ran stays in the row`);
  await page.keyboard.press('Enter');
  const first = codeCell(page, 0);
  await first.locator('.nb-line', { hasText: 'hello' }).waitFor(WAIT);
  await waitResult(page, first, /^✓ \d\.\ds$/);
  assert.equal(await prompt.inputValue(), '', `${label}: the row is empty`);
  assert.equal(await focusedIn(page, prompt), true, `${label}: the focus stays in the row`);
  assert.deepEqual(engine.state.runs.at(-1), { ids: [nb.cells[0].id], sources: ['echo hello'] });
  assert.match(await first.getAttribute('aria-label'), /^Cell 1, code, done$/);
  assert.equal(await first.locator('.nb-meta').getAttribute('title').then(title => /^Run 1 · \d\d:\d\d$/.test(title)), true, `${label}: the tooltip`);
  await waitFor(page, () => document.getElementById('h5-notebook-chip')?.textContent === 'zsh · idle');
  assert.equal(await page.locator('.nb-foot-state').textContent(), 'zsh · idle');
  assert.equal(await page.locator('.nb-foot-keys').textContent(), 'Enter runs · Shift+Enter new line · Esc commands');

  // Colours carry over lines.
  await page.keyboard.type('color');
  await page.keyboard.press('Enter');
  const colors = codeCell(page, 1);
  await colors.locator('.nb-line').nth(2).waitFor(WAIT);
  const spans = await colors.locator('.nb-line').evaluateAll(lines => lines.map(line => [...line.querySelectorAll('span')].map(span => [span.textContent, span.style.color, span.style.fontWeight, span.style.backgroundColor])));
  assert.deepEqual(spans[0][0], ['red', 'rgb(204, 0, 0)', '', '']);
  assert.deepEqual(spans[1][0], ['still green', 'rgb(78, 154, 6)', '700', '']);
  assert.equal(spans[2][1][3], 'rgb(224, 224, 224)', `${label}: inverse`);

  // Shift+Enter adds a line, and so does Enter while the command is not finished.
  await page.keyboard.type('echo one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('echo two');
  assert.equal(await prompt.inputValue(), 'echo one\necho two', `${label}: Shift+Enter`);
  await prompt.fill('');
  await prompt.click();
  await page.keyboard.type('for f in a b; do');
  let runs = engine.state.runs.length;
  await page.keyboard.press('Enter');
  await page.keyboard.type('echo $f');
  await page.keyboard.press('Enter');
  await page.keyboard.type('done');
  assert.equal(await prompt.inputValue(), 'for f in a b; do\necho $f\ndone', `${label}: an unfinished command takes Enter as a line`);
  assert.equal(engine.state.runs.length, runs);
  await page.keyboard.press('Enter');
  await until(() => engine.state.runs.length === runs + 1, `${label}: the finished loop runs`);
  await waitResult(page, codeCell(page, 2), /^✓/);
  assert.equal(await codeCell(page, 2).locator('.nb-tok-keyword').first().textContent(), 'for');
  await flatAndOnTheGrid(page, label);
  await shot(page, 'computer-idle-typed.png');

  // An earlier command changed and run again, in its place; the cursor goes to the next.
  const firstInput = first.locator('textarea');
  await firstInput.click();
  await firstInput.fill('echo again');
  runs = engine.state.runs.length;
  await page.keyboard.press('Enter');
  await first.locator('.nb-line', { hasText: 'again' }).waitFor(WAIT);
  assert.deepEqual(engine.state.runs.at(-1).sources, ['echo again']);
  assert.equal(await focusedIn(page, colors.locator('textarea')), true, `${label}: the cursor moved to the next cell`);
  // Cmd/Ctrl+Enter runs in place.
  await firstInput.click();
  runs = engine.state.runs.length;
  await page.keyboard.press('Control+Enter');
  await until(() => engine.state.runs.length === runs + 1, `${label}: Ctrl+Enter runs`);
  assert.equal(await focusedIn(page, firstInput), true, `${label}: and stays`);

  // The arrows: Up from the empty row goes to the last cell, Down past it comes back; Esc is command mode.
  await prompt.click();
  await page.keyboard.press('ArrowUp');
  assert.equal(await focusedIn(page, codeCell(page, 2).locator('textarea')), true, `${label}: Up from the row`);
  assert.equal(await codeCell(page, 2).getAttribute('data-selected'), '');
  await codeCell(page, 2).locator('textarea').evaluate(node => node.setSelectionRange(node.value.length, node.value.length));
  await page.keyboard.press('ArrowDown');
  assert.equal(await focusedIn(page, prompt), true, `${label}: Down past the last cell`);
  await page.keyboard.press('Escape');
  assert.equal(await codeCell(page, 2).evaluate(node => node === document.activeElement), true, `${label}: command mode`);
  assert.match(await page.locator('.nb-foot-keys').textContent(), /^Command mode · /);
  assert.equal(await page.locator('.nb-announce').textContent(), 'Command mode');
  await page.keyboard.press('k');
  assert.equal(await colors.evaluate(node => node === document.activeElement), true);
  await shot(page, 'computer-selected.png');
  // A / B add a cell above / below, M makes it text, Y a command again, D D deletes it with Undo.
  const count = await cellsOf(page).count();
  await page.keyboard.press('a');
  await waitFor(page, n => document.querySelectorAll('#h5-notebook .nb-cell').length === n, count + 1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('m');
  await waitFor(page, () => document.activeElement?.dataset?.type === 'markdown');
  await page.keyboard.press('y');
  await waitFor(page, () => document.activeElement?.dataset?.type === 'code');
  const ops = engine.state.opsPosts.length;
  await until(() => nb.cells.length === count + 1 && nb.cells.every(cell => cell.type === 'code'), `${label}: the engine has the added cell`);
  const kept = nb.cells.length;
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.locator('.h5-notice', { hasText: 'Cell deleted' }).waitFor(WAIT);
  assert.equal(await cellsOf(page).count(), count, `${label}: hidden at once`);
  assert.equal(nb.cells.length, kept, `${label}: nothing is sent while Undo is offered`);
  await page.locator('.h5-notice-action-button[data-action="Undo"]').click();
  await waitFor(page, n => document.querySelectorAll('#h5-notebook .nb-cell').length === n, count + 1);
  assert.equal(engine.state.opsPosts.slice(ops).flatMap(post => post.ops).filter(op => op.op === 'delete').length, 0, `${label}: Undo loses nothing`);
  // The capsule ends: the delete is sent then.
  await page.locator('#h5-notebook .nb-cell').nth(1).focus();
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.mouse.move(700, 500); // a capsule under the pointer stays
  await until(() => nb.cells.length === kept - 1, `${label}: sent when the capsule ends`, 15000);
  assert.equal(await cellsOf(page).count(), count);

  await menusAndOrder(t, engine, nb);
  await running(t, engine, nb);
  await longOutput(t, engine, nb);
  await textCells(t, engine, nb);
  await folding(t, engine, nb);
  await otherClient(t, engine, nb);
  await headerMenu(t, engine, nb);

  // A full-screen program: stopped, with a way to a terminal of the task. A deletion waiting for Undo is sent when the notebook is left.
  await setSources(page, engine, nb, ['vim', 'echo leaving']);
  await cellMenu(t, codeCell(page, 1));
  await pick(t, 'delete');
  assert.equal(nb.cells.length, 3);
  await page.locator('#h5-notebook-run-all').click();
  const full = codeCell(page, 0).locator('.nb-full');
  await full.waitFor(WAIT);
  assert.equal(await full.locator('.nb-full-text').textContent(), 'vim draws a full screen, which a cell cannot show. It was stopped.');
  await shot(page, 'computer-fullscreen.png');
  await full.locator('.nb-open-terminal').click();
  await page.locator('#h5-notebook').waitFor({ state: 'hidden', ...WAIT });
  assert.deepEqual(engine.state.posts.at(-1), {}, `${label}: Open in a terminal makes a New Terminal in the task`);
  await until(() => nb.cells.length === 2, `${label}: the waiting delete is sent on leaving`);

  // Back to the notebook, then its row is deleted elsewhere: the view closes.
  await page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Notebook 1' }).locator('.h5-terminal-main').click();
  await page.locator('#h5-notebook .nb-cell').first().waitFor(WAIT);
  engine.remove(tid);
  await page.locator('#h5-notebook').waitFor({ state: 'hidden', ...WAIT });
  assert.deepEqual(t.errors, [], `${label}: no page errors`);
  await t.context.close();
}

async function menusAndOrder(t, engine, nb) {
  const { page } = t;
  await setSources(page, engine, nb, ['echo a', 'echo b', 'echo c']);
  await cellMenu(t, codeCell(page, 1));
  assert.deepEqual(await menuItems(page), ['Run', 'Run from here', 'Run all above', 'Clear output (off)', 'Copy command', 'Copy output (off)', 'Move up', 'Move down', 'Make text', 'Delete']);
  await shot(page, 'computer-menu.png');
  let runs = engine.state.runs.length;
  await pick(t, 'run-from');
  await until(() => engine.state.runs.length === runs + 1, 'Run from here');
  assert.deepEqual(engine.state.runs.at(-1).sources, ['echo b', 'echo c']);
  await waitResult(page, codeCell(page, 2), /^✓/);
  await cellMenu(t, codeCell(page, 1));
  await pick(t, 'run-above');
  await until(() => engine.state.runs.length === runs + 2, 'Run all above');
  assert.deepEqual(engine.state.runs.at(-1).sources, ['echo a']);
  await waitResult(page, codeCell(page, 0), /^✓/);
  await cellMenu(t, codeCell(page, 1));
  await pick(t, 'copy');
  await waitFor(page, () => window.copied === 'echo b');
  await cellMenu(t, codeCell(page, 1));
  await pick(t, 'copy-output');
  await waitFor(page, () => window.copied === 'b\n');
  await cellMenu(t, codeCell(page, 1));
  await pick(t, 'up');
  await until(() => nb.cells[0].source === 'echo b', 'Move up');
  assert.deepEqual((await sourcesOf(page)).slice(0, 2), ['echo b', 'echo a']);
  await cellMenu(t, codeCell(page, 0));
  await pick(t, 'down');
  await until(() => nb.cells[1].source === 'echo b', 'Move down');
  await cellMenu(t, codeCell(page, 1));
  await pick(t, 'clear');
  await waitFor(page, node => !node.querySelector('.nb-line') && node.dataset.tone === 'none', await codeCell(page, 1).elementHandle());
  // Between two cells: "+ Code · + Text" under the pointer.
  const gap = page.locator('#h5-notebook .nb-item').nth(1).locator('.nb-gap');
  await gap.hover();
  await gap.locator('.nb-insert-btn', { hasText: '+ Code' }).click();
  await until(() => nb.cells.length === 5 && nb.cells[1].source === '', 'a cell between');
  assert.equal(await focusedIn(page, codeCell(page, 1).locator('textarea')), true);
  await page.keyboard.type('echo between');
  await until(() => nb.cells[1].source === 'echo between', 'its text is saved');
  // The row's menu: Paste.
  await page.locator('#h5-notebook .nb-add').click();
  assert.deepEqual(await menuItems(page), ['Text cell', 'Paste', 'Run all', 'Clear all outputs']);
  await pick(t, 'paste');
  await waitFor(page, () => document.querySelector('#h5-notebook .nb-row-input').value === 'git diff --stat');
  await rowOf(page).fill('');
}

async function running(t, engine, nb) {
  const { page } = t;
  const prompt = rowOf(page);
  // Run all with a failing cell stops there.
  await setSources(page, engine, nb, ['echo a', 'fail', 'echo c']);
  await page.locator('#h5-notebook-run-all').click();
  await codeCell(page, 1).locator('.nb-stopped-here').waitFor(WAIT);
  await waitResult(page, codeCell(page, 1), /^exit 1 · /);
  assert.equal(await codeCell(page, 1).locator('.nb-meta').evaluate(node => getComputedStyle(node).color), 'rgb(229, 115, 115)');
  assert.equal(await codeCell(page, 1).locator('.nb-gut').evaluate(node => getComputedStyle(node).color), 'rgb(244, 67, 54)');
  assert.equal(await codeCell(page, 1).locator('.nb-output').evaluate(node => getComputedStyle(node, '::before').backgroundColor), 'rgb(244, 67, 54)', 'the failed rule');
  assert.equal(await codeCell(page, 2).getAttribute('data-state'), 'idle');
  assert.equal(await codeCell(page, 2).locator('.nb-meta').textContent(), '', 'not run: no result');
  assert.equal(await codeCell(page, 1).getAttribute('aria-label'), 'Cell 2, code, failed, exit 1');
  await shot(page, 'computer-failed.png');

  // Stop: the running cell is stopped, the queued command of the row comes back to the row.
  await setSources(page, engine, nb, []);
  await prompt.click();
  await page.keyboard.type('wait');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.getElementById('h5-notebook-chip')?.textContent === 'zsh · running cell 1');
  await page.keyboard.type('echo last');
  await page.keyboard.press('Enter');
  await waitResult(page, codeCell(page, 1), /^queued$/);
  assert.equal(await prompt.inputValue(), '');
  await page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Notebook 1' }).locator('.h5-terminal-sub', { hasText: 'Notebook · Running cell 1' }).waitFor(WAIT);
  await waitFor(page, () => /^\d:\d\d$/.test(document.querySelector('#h5-notebook .nb-meta').textContent));
  assert.equal(await codeCell(page, 0).locator('.nb-spinner').count(), 1);
  await shot(page, 'computer-running.png');
  await codeCell(page, 0).hover();
  assert.equal(await codeCell(page, 0).locator('.nb-run').getAttribute('aria-label'), 'Stop', 'the run control of a running cell is Stop');
  await page.locator('#h5-notebook-stop').click();
  await waitResult(page, codeCell(page, 0), /^stopped · /);
  await waitFor(page, () => document.querySelector('#h5-notebook .nb-row-input').value === 'echo last');
  assert.equal(await cellsOf(page).count(), 1, 'the queued last cell is in the row again');
  await page.locator('#h5-notebook-stop').waitFor({ state: 'detached', ...WAIT });

  // A command that asks: the input stands on its last output line; "Hide what I type"; Enter sends.
  await prompt.fill('read');
  await prompt.press('Enter');
  const reader = codeCell(page, 1);
  const field = reader.locator('.nb-stdin-input');
  await field.waitFor(WAIT);
  await waitFor(page, () => document.getElementById('h5-notebook-chip')?.textContent === 'zsh · waiting for input');
  assert.equal(await reader.locator('.nb-stdin-ask').textContent(), 'Release now? [y/N] ');
  assert.equal(await reader.locator('.nb-line').first().isVisible(), false, 'the line is drawn once');
  assert.equal(await field.evaluate(node => getComputedStyle(node).borderTopWidth), '0px', 'no box around the input');
  await waitFor(page, () => document.activeElement?.classList.contains('nb-stdin-input'));
  await shot(page, 'computer-waiting.png');
  await reader.locator('.nb-hide').click();
  assert.equal(await field.getAttribute('type'), 'password');
  assert.equal(await reader.locator('.nb-hide').getAttribute('aria-pressed'), 'true');
  await field.fill('y');
  await field.press('Enter');
  await reader.locator('.nb-line', { hasText: 'got y' }).waitFor(WAIT);
  assert.equal(engine.state.inputs.at(-1), 'y');
  await reader.locator('.nb-stdin').waitFor({ state: 'detached', ...WAIT });

  // Restart asks first.
  await setSources(page, engine, nb, ['wait']);
  await page.locator('#h5-notebook-run-all').click();
  await waitFor(page, () => document.getElementById('h5-notebook-chip')?.textContent === 'zsh · running cell 1');
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-more-menu .h5-notebook-action', { hasText: 'Restart shell' }).click();
  await page.locator('#nb-restart').waitFor(WAIT);
  assert.equal(await page.locator('#nb-restart-text').textContent(), 'Variables, the working directory and the running cell 1 are lost. The outputs stay in the notebook.');
  await page.keyboard.press('Escape');
  await page.locator('#nb-restart').waitFor({ state: 'detached', ...WAIT });
  assert.equal(nb.kernel.state, 'busy', 'Escape keeps the shell');
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-more-menu .h5-notebook-action', { hasText: 'Restart shell' }).click();
  await backCloses(page, '#nb-restart', '#h5-notebook');
  assert.equal(nb.kernel.state, 'busy', 'Back keeps the shell');
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-more-menu .h5-notebook-action', { hasText: 'Restart shell' }).click();
  await page.locator('#nb-restart button', { hasText: 'Restart' }).click();
  await waitResult(page, codeCell(page, 0), /^not finished/);

  // Stop shell: a dim line says what is gone.
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-more-menu .h5-notebook-action', { hasText: 'Stop shell' }).click();
  await page.locator('#h5-notebook .nb-gone-shell').waitFor(WAIT);
  assert.equal(await page.locator('.nb-foot-state').textContent(), 'shell stopped · the next command starts a new one');
  await shot(page, 'computer-stopped-shell.png');
}

async function longOutput(t, engine, nb) {
  const { page } = t;
  await setSources(page, engine, nb, ['stream 300']);
  await page.locator('#h5-notebook-run-all').click();
  const long = codeCell(page, 0);
  await waitResult(page, long, /^✓/);
  await waitFor(page, node => node.querySelector('.nb-out-count')?.textContent === '… 260 earlier lines', await long.elementHandle());
  assert.equal(await long.locator('.nb-line').count(), 40);
  assert.equal(await long.locator('.nb-line').first().textContent(), 'line 261');
  assert.equal((await long.locator('.nb-note').innerText()).replace(/\s+/g, ' '), '… 260 earlier lines · Show all · Download');
  await long.locator('.nb-show-all').click();
  await waitFor(page, node => node.querySelectorAll('.nb-line').length === 300, await long.elementHandle());
  assert.equal(await long.locator('.nb-show-all').textContent(), 'Show less');
  const download = page.waitForEvent('download');
  await long.locator('.nb-download').click();
  const file = await download;
  assert.equal(file.suggestedFilename(), 'notebook-cell-1.txt');
  assert.equal(fs.readFileSync(await file.path(), 'utf8').split('\n').length, 301);
  await long.locator('.nb-show-all').click();
  await waitFor(page, node => node.querySelectorAll('.nb-line').length === 40, await long.elementHandle());

  // The view follows what arrives; scrolled up it stays, and a pill says there is more.
  await setSources(page, engine, nb, ['stream 40', 'stream 40', 'stream 40']);
  await page.locator('#h5-notebook-run-all').click();
  await waitResult(page, codeCell(page, 2), /^✓/);
  await rowOf(page).click();
  await page.keyboard.type('stream 20000 100');
  await page.keyboard.press('Enter');
  const atEnd = () => { const node = document.querySelector('#h5-notebook .nb-scroll'); return node.scrollHeight - node.scrollTop - node.clientHeight < 24; };
  await waitFor(page, () => document.querySelectorAll('#h5-notebook .nb-line').length >= 40);
  await waitFor(page, atEnd);
  await page.locator('#h5-notebook .nb-scroll').hover();
  await page.mouse.wheel(0, -2000);
  await page.locator('#h5-notebook .nb-pill').waitFor(WAIT);
  assert.equal(await page.locator('#h5-notebook .nb-pill').textContent(), '↓ New output');
  const top = await page.locator('#h5-notebook .nb-scroll').evaluate(node => node.scrollTop);
  await shot(page, 'computer-new-output.png');
  assert.equal(await page.locator('#h5-notebook .nb-scroll').evaluate(node => node.scrollTop), top, 'scrolled up, the view stays');
  await page.locator('#h5-notebook .nb-pill').click();
  await waitFor(page, atEnd);
  await page.locator('#h5-notebook .nb-pill').waitFor({ state: 'hidden', ...WAIT });
  await page.locator('#h5-notebook-stop').click();
  await until(() => !nb.kernel.running, 'the long command is stopped'); // the next part replaces the cells
}

async function textCells(t, engine, nb) {
  const { page } = t;
  await setSources(page, engine, nb, ['echo a']);
  // "+" of the row: a text cell at the end.
  await page.locator('#h5-notebook .nb-add').click();
  await pick(t, 'text');
  const text = page.locator('#h5-notebook .nb-cell[data-type="markdown"]');
  const editor = text.locator('textarea');
  await editor.waitFor(WAIT);
  await waitFor(page, () => document.activeElement?.classList.contains('nb-md-input'));
  await page.keyboard.type('# Release check');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Run **before** each release.');
  assert.equal(await text.locator('.nb-tag').textContent(), 'text');
  await shot(page, 'computer-text-editing.png');
  await page.keyboard.press('Escape');
  await text.locator('.nb-md h1', { hasText: 'Release check' }).waitFor(WAIT);
  await until(() => nb.cells.some(cell => cell.type === 'markdown' && cell.source === '# Release check\nRun **before** each release.'), 'the text is saved');
  await text.locator('.nb-md').dblclick();
  await editor.waitFor(WAIT);
  await page.keyboard.press('Escape');
  // Raw HTML is shown as text.
  const id = await text.getAttribute('data-id');
  await postOps(engine, nb, 'phone', [{ op: 'set', id, source: '<img src=x onerror="window.pwned=1">' }]);
  await waitFor(page, one => (document.querySelector(`#h5-notebook .nb-cell[data-id="${one}"] .nb-md`)?.textContent || '').includes('<img'), id);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.equal(await text.locator('.nb-md img').count(), 0);
}

// Long commands and texts fold to 8 lines ("Long cells fold"): Show all / Show less, Z, opening to edit, Run, ops from another device.
async function folding(t, engine, nb) {
  const { page, wide } = t;
  const label = wide ? 'computer fold' : 'phone fold';
  const long = Array.from({ length: 42 }, (_, i) => `echo line ${i + 1}`).join('\n');
  await setSources(page, engine, nb, ['echo above', long, 'echo short']);
  const cell = codeCell(page, 1);
  const btn = cell.locator('.nb-fold button');
  const folded = node => node.evaluate(one => one.hasAttribute('data-folded'));
  const shownLines = node => node.evaluate(one => Math.round(one.querySelector('.nb-code').clientHeight / parseFloat(getComputedStyle(one.querySelector('.nb-hl')).lineHeight)));
  await waitFor(page, node => node.hasAttribute('data-folded'), await cell.elementHandle());
  assert.equal(await btn.textContent(), 'Show all 42 lines');
  assert.equal(await shownLines(cell), 8, `${label}: the first 8 lines show`);
  assert.equal(await cell.locator('textarea').inputValue(), long);
  assert.equal(await codeCell(page, 0).locator('.nb-fold').isVisible(), false, `${label}: no button on a short cell`);
  await shot(page, `${wide ? 'computer' : 'phone'}-folded.png`);
  await t.press(btn);
  await waitFor(page, node => !node.hasAttribute('data-folded'), await cell.elementHandle());
  assert.equal(await btn.textContent(), 'Show less');
  assert.equal(await shownLines(cell), 42);
  await t.press(btn);
  await waitFor(page, node => node.hasAttribute('data-folded'), await cell.elementHandle());
  await cell.focus();
  await page.keyboard.press('z');
  assert.equal(await folded(cell), false, `${label}: Z opens`);
  await page.keyboard.press('z');
  assert.equal(await folded(cell), true, `${label}: Z folds`);
  // Run of a folded cell runs every line and leaves it folded.
  const runs = engine.state.runs.length;
  await cell.focus();
  await page.keyboard.press('Control+Enter');
  await until(() => engine.state.runs.length === runs + 1, `${label}: the folded cell runs`);
  assert.deepEqual(engine.state.runs.at(-1).sources, [long]);
  await waitResult(page, cell, /^✓/);
  assert.equal(await folded(cell), true);
  // Enter in command mode opens it to edit.
  await cell.focus();
  await page.keyboard.press('Enter');
  await waitFor(page, node => !node.hasAttribute('data-folded') && document.activeElement === node.querySelector('textarea'), await cell.elementHandle());
  await page.keyboard.press('Escape');
  assert.equal(await folded(cell), false, `${label}: an opened cell stays open`);
  // An op from another device that makes a cell long folds it, unless its editor has the focus.
  const short = codeCell(page, 2);
  const shortId = await short.getAttribute('data-id');
  const thirty = Array.from({ length: 30 }, (_, i) => `echo remote ${i + 1}`).join('\n');
  await postOps(engine, nb, 'phone', [{ op: 'set', id: shortId, source: thirty }]);
  await waitFor(page, node => node.hasAttribute('data-folded'), await short.elementHandle());
  assert.equal(await short.locator('.nb-fold button').textContent(), 'Show all 30 lines');
  // A text cell folds when rendered; a click into the folded text opens it.
  const textId = `fold0text${wide ? 'w' : 'p'}`;
  await postOps(engine, nb, 'phone', [{ op: 'insert', index: 0, cell: { id: textId, type: 'markdown', source: Array.from({ length: 30 }, (_, i) => `- item ${i + 1}`).join('\n') } }]);
  const text = page.locator(`#h5-notebook .nb-cell[data-id="${textId}"]`);
  await text.locator('.nb-md li').nth(29).waitFor({ state: 'attached', ...WAIT });
  await waitFor(page, node => node.hasAttribute('data-folded'), await text.elementHandle());
  await t.press(text.locator('.nb-md li').first());
  await waitFor(page, node => !node.hasAttribute('data-folded'), await text.elementHandle());
  await postOps(engine, nb, 'test', [{ op: 'delete', id: textId }]);
  await text.waitFor({ state: 'detached', ...WAIT });
}

// What another device does while this page types: nothing typed here is lost.
async function otherClient(t, engine, nb) {
  const { page } = t;
  await setSources(page, engine, nb, ['echo a']);
  const prompt = rowOf(page);
  await prompt.click();
  await page.keyboard.type('echo mine');
  const mine = () => nb.cells.find(cell => cell.source.startsWith('echo mine'));
  await until(() => mine(), 'the typed cell reached the engine');
  await postOps(engine, nb, 'phone', [{ op: 'insert', index: nb.cells.length, cell: { id: `p${++engine.state.seq}`, type: 'code', source: 'echo theirs' } }]);
  // Theirs is the last cell now (the row's); mine moved into the transcript with the cursor still in it.
  await waitFor(page, () => document.querySelector('#h5-notebook .nb-row-input').value === 'echo theirs' && document.activeElement?.value === 'echo mine');
  await page.keyboard.type(' too');
  await until(() => mine() && mine().source === 'echo mine too', 'what is typed on goes into the same cell');
  assert.deepEqual(await sourcesOf(page), ['echo a', 'echo mine too']);
}

async function headerMenu(t, engine, nb) {
  const { page } = t;
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-more-menu .h5-notebook-action').first().waitFor(WAIT);
  assert.deepEqual(await page.locator('#h5-header-more-menu .h5-notebook-action').allTextContents(), ['Rename', 'Download .ipynb', 'Clear outputs', 'Stop shell', 'Restart shell']);
  assert.equal(await page.locator('#h5-header-more').getAttribute('aria-label'), 'Notebook menu');
  const ipynb = page.waitForEvent('download');
  await page.locator('#h5-header-more-menu .h5-notebook-action', { hasText: 'Download .ipynb' }).click();
  const saved = await ipynb;
  assert.equal(saved.suggestedFilename(), 'notebook.ipynb');
  assert.equal(JSON.parse(fs.readFileSync(await saved.path(), 'utf8')).nbformat, 4);
  await page.locator('#h5-header-more').click();
  await page.locator('#h5-header-more-menu .h5-notebook-action', { hasText: 'Clear outputs' }).click();
  await waitFor(page, () => !document.querySelector('#h5-notebook .nb-line'));
}

// Every button and field of the view that shows takes a finger: 44 x 44, by its box or by the area around it.
const smallTargets = page => page.evaluate(() => [...document.querySelectorAll('#h5-notebook button, #h5-notebook input, .nb-menu-item')].filter(node => {
  const box = node.getBoundingClientRect();
  if (!box.width || node.closest('[hidden]') || getComputedStyle(node).visibility === 'hidden') return false;
  if (node.tagName === 'INPUT') return false; // the input line: a tap anywhere on its row reaches it
  const after = getComputedStyle(node, '::after');
  const around = after.content !== 'none';
  const height = Math.max(box.height, around ? parseFloat(after.height) || 0 : 0);
  const width = Math.max(box.width, around ? parseFloat(after.width) || 0 : 0);
  return height < 43.5 || width < 43.5;
}).map(node => `${node.className}:${node.textContent}:${Math.round(node.getBoundingClientRect().width)}x${Math.round(node.getBoundingClientRect().height)}`));

async function phone(browser, base, engine) {
  const tid = `nb${++engine.state.seq}`;
  engine.state.terminals.unshift({ terminal_id: tid, title: 'Release check', agent: 'notebook', notebook: 'notebooks/release-check.ipynb' });
  const done = (id, source, lines) => ({ ...engine.code(id, source), count: 1, state: 'done', exit: 0, duration_ms: 200, ended_at: AT_1, lines });
  const nb = engine.makeNotebook(tid, 'Release check', 'notebooks/release-check.ipynb', [
    { id: 'pm', type: 'markdown', source: '## Release check\nRun these from the top.' },
    done('p1', 'echo 2.155.0', ['2.155.0']), done('p2', 'git status --short', [' M scripts/notebook/view.js']), engine.code('p3', ''),
  ]);
  nb.kernel.counter = 2;
  const t = await openPage(browser, base, false);
  const { page } = t;
  const label = 'phone';
  await openSheet(t);
  const listShown = await page.locator('#h5-tasks .h5-terminal-list').first().isVisible().catch(() => false);
  if (!listShown) await page.locator('#h5-tasks .h5-task-item', { hasText: 'SELF-TAGENT' }).tap();
  await page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Release check' }).locator('.h5-terminal-main').tap();
  await page.locator('#h5-notebook .nb-cell').nth(2).waitFor(WAIT);
  await page.locator('#h5-tasks').waitFor({ state: 'hidden', ...WAIT });
  await settled(page);
  assert.equal(await page.locator('.h5-header-notebook #h5-session-name').textContent(), 'Release check');
  assert.equal(await page.locator('#h5-notebook-run-all').count(), 0, `${label}: Run all is in the menu`);
  const foot = await page.locator('#h5-notebook .nb-foot').boundingBox();
  assert.ok(foot.y + foot.height <= page.viewportSize().height + 1, `${label}: the footer is on the screen`);
  assert.equal((await page.locator('.nb-foot').innerText()).replace(/\s+/g, ' ').trim(), 'shell stopped · the next command starts a new one · 3 cells');
  await flatAndOnTheGrid(page, label);
  await shot(page, 'phone-idle.png');

  // The first tap selects (no keyboard), the second edits.
  const cell = codeCell(page, 0);
  await cell.locator('.nb-code').tap();
  assert.equal(await cell.getAttribute('data-selected'), '');
  assert.equal(await cell.evaluate(node => node === document.activeElement), true, `${label}: selected, not edited`);
  for (const name of ['.nb-run', '.nb-more']) {
    const box = await cell.locator(name).boundingBox();
    assert.deepEqual([Math.round(box.width), Math.round(box.height)], [44, 44], `${label}: ${name} is 44px`);
  }
  await shot(page, 'phone-selected.png');
  assert.deepEqual(await smallTargets(page), [], `${label}: 44px targets`);
  await cell.locator('textarea').tap();
  assert.equal(await focusedIn(page, cell.locator('textarea')), true, `${label}: the second tap edits`);
  // Enter is a new line on a touch screen.
  await page.keyboard.press('Enter');
  assert.equal(await cell.locator('textarea').inputValue(), 'echo 2.155.0\n');
  await page.keyboard.press('Backspace');

  // The menu is a bottom sheet.
  await cell.locator('.nb-more').tap();
  await page.locator('.nb-menu-layer[data-sheet] .nb-menu').waitFor(WAIT);
  await settled(page);
  assert.ok((await menuItems(page)).includes('Add code below'));
  assert.deepEqual(await smallTargets(page), [], `${label}: 44px rows of the sheet`);
  const sheet = await page.locator('.nb-menu').boundingBox();
  assert.ok(Math.abs(sheet.y + sheet.height - page.viewportSize().height) <= 1 && sheet.width === 390, `${label}: the sheet is at the bottom`);
  await shot(page, 'phone-menu.png');
  await backCloses(page, '.nb-menu-layer', '#h5-notebook');
  await cell.locator('.nb-more').tap();
  await page.locator('.nb-menu-layer[data-sheet] .nb-menu').waitFor(WAIT);
  await pick(t, 'delete');
  await page.locator('.h5-notice', { hasText: 'Cell deleted' }).waitFor(WAIT);
  await shot(page, 'phone-deleted.png');
  await page.locator('.h5-notice-action-button[data-action="Undo"]').tap();
  await waitFor(page, () => document.querySelectorAll('#h5-notebook .nb-cell').length === 3);

  // The prompt row: Enter adds a line, the arrow runs.
  const prompt = rowOf(page);
  await prompt.tap();
  await page.keyboard.type('read');
  await page.keyboard.press('Enter');
  assert.equal(await prompt.inputValue(), 'read\n', `${label}: Enter is a new line`);
  await page.keyboard.press('Backspace');
  await page.locator('#h5-notebook .nb-send').tap();
  const reader = codeCell(page, 2);
  await reader.locator('.nb-stdin-input').waitFor(WAIT);
  await waitFor(page, () => document.getElementById('h5-notebook-kernel')?.textContent === 'zsh · waiting for input');
  await settled(page);
  await shot(page, 'phone-waiting.png');
  await reader.locator('.nb-stdin-input').tap();
  await page.keyboard.type('n');
  await page.keyboard.press('Enter');
  await reader.locator('.nb-line', { hasText: 'got n' }).waitFor(WAIT);
  assert.equal(engine.state.inputs.at(-1), 'n');

  // The header's menu leads with Run all and Stop.
  await page.locator('#h5-header-more').tap();
  await page.locator('#h5-header-more-menu .h5-notebook-action').first().waitFor(WAIT);
  assert.deepEqual((await page.locator('#h5-header-more-menu .h5-notebook-action').allTextContents()).slice(0, 2), ['Run all', 'Stop']);
  await page.keyboard.press('Escape');
  await page.locator('#h5-header-more-menu').waitFor({ state: 'detached', ...WAIT });

  await folding(t, engine, nb);
  await setSources(page, engine, nb, ['stream 100']);
  await page.locator('#h5-header-more').tap();
  await page.locator('#h5-header-more-menu .h5-notebook-action[data-action="run-all"]').tap();
  await waitResult(page, codeCell(page, 0), /^✓/);
  await page.locator('#h5-notebook .nb-show-all').waitFor(WAIT);
  assert.deepEqual(await smallTargets(page), [], `${label}: 44px targets of the control line`);
  await shot(page, 'phone-long-output.png');
  assert.deepEqual(t.errors, [], `${label}: no page errors`);
  await t.context.close();
}

// The Chinese interface: the view's own words are translated, what a program or a person wrote is not.
async function chinese(browser, base, engine) {
  const tid = `nb${++engine.state.seq}`;
  engine.state.terminals.unshift({ terminal_id: tid, title: 'Release check', agent: 'notebook', notebook: 'notebooks/zh.ipynb' });
  engine.makeNotebook(tid, 'Release check', 'notebooks/zh.ipynb', [{ ...engine.code('z1', 'echo Delete'), count: 1, state: 'done', exit: 0, duration_ms: 200, ended_at: AT_1, lines: ['Delete'] }]);
  const t = await openPage(browser, base, true, { locale: 'zh-CN' });
  const { page } = t;
  await openSheet(t);
  const list = page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Release check' }).first();
  if (!(await list.isVisible())) await page.locator('#h5-tasks .h5-task-item', { hasText: 'SELF-TAGENT' }).click();
  await list.locator('.h5-terminal-main').click();
  const cell = codeCell(page, 0);
  await cell.locator('.nb-line', { hasText: 'Delete' }).waitFor(WAIT);
  // The expected words come from the dictionaries: this file holds no Chinese of its own.
  global.I18n = require(path.join(root, 'public/js/i18n.js'));
  for (const name of ['ui', 'extra']) require(path.join(root, `public/js/i18n-zh-${name}.js`));
  global.I18n.set('zh');
  const zh = text => { const words = global.I18n.t(text); assert.notEqual(words, text, `no Chinese for ${text}`); return words; };
  await waitFor(page, words => document.querySelector('.nb-foot-keys').textContent === words, zh('Enter runs · Shift+Enter new line · Esc commands'));
  assert.equal(await page.locator('.nb-foot-state').textContent(), zh('shell stopped · the next command starts a new one'));
  assert.equal(await cell.locator('.nb-line').textContent(), 'Delete', 'output is not translated');
  assert.equal(await cell.locator('textarea').inputValue(), 'echo Delete');
  assert.equal(await cell.getAttribute('aria-label'), zh('Cell 1, code, done'));
  await cellMenu(t, cell);
  assert.deepEqual(await menuItems(page), ['Run', 'Run from here', 'Run all above (off)', 'Clear output', 'Copy command', 'Copy output', 'Move up (off)', 'Move down (off)', 'Make text', 'Delete']
    .map(item => (item.endsWith(' (off)') ? `${zh(item.slice(0, -6))} (off)` : zh(item))));
  await shot(page, 'computer-chinese.png');
  assert.deepEqual(t.errors, [], 'chinese: no page errors');
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = engine.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await computer(browser, base, engine);
    console.log('ok computer: the prompt row, run, edit and run again, keys, delete and Undo, menus, run all, stop, input, restart, long output, following, text cells, folding, another client, header, full screen');
    await phone(browser, base, engine);
    console.log('ok phone: tap to select and edit, 44px targets, the sheet, the prompt row, input, folding, long output');
    await chinese(browser, base, engine);
    console.log('ok Chinese: the view\'s words are translated, output and commands are not');
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
