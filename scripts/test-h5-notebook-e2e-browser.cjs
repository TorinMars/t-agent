#!/usr/bin/env node
// Shell notebook end to end: the real server (its own data folder and port) and the real page, headless. A notebook is made from the New session
// dialog, its cells run in one shell (state carries over), a failed cell, Stop, input to a running cell, a second page that sees the same live
// output, `tcli notebook` changing the open notebook from a child process, and the .ipynb on disk. See docs/design/shell-notebook.md and docs/design/shell-notebook-page.md.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const ROOT = path.resolve(__dirname, '..');
const TCLI = path.join(ROOT, 'scripts', 'tcli.js');
const WAIT = { timeout: 20000 };
const LIMIT_MS = 180000;

async function startServer(temp) {
  const data = path.join(temp, 'server-data');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'notebook-e2e-test-secret-'.repeat(3),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: path.join(temp, 'home'), ZDOTDIR: path.join(temp, 'home'),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${output}`)), 20000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (found) { clearTimeout(timer); resolve(Number(found[1])); }
    });
  });
  return { base: `http://127.0.0.1:${port}`, child, log: () => output };
}

// `tcli notebook` as a terminal of the server runs it: the hook variables are the ones a notebook's shell really has.
function tcli(env, args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [TCLI, 'notebook', ...args], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    child.on('close', code => resolve({ code, out }));
  });
}

async function openPage(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5`);
  return { context, page, errors };
}

const codeCell = (page, n) => page.locator('#h5-notebook .nb-cell[data-type="code"]').nth(n);
const outputOf = cell => cell.locator('.nb-line').allTextContents().then(lines => lines.join('\n'));
async function waitOutput(cell, pattern, message) {
  const end = Date.now() + WAIT.timeout;
  for (;;) {
    const text = await outputOf(cell);
    if (pattern.test(text)) return text;
    if (Date.now() > end) throw new Error(`${message}: output was ${JSON.stringify(text)}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function waitMeta(cell, pattern, message) {
  const end = Date.now() + WAIT.timeout;
  for (;;) {
    const text = (await cell.locator('.nb-meta-text').allTextContents()).join(' ');
    if (pattern.test(text)) return text;
    if (Date.now() > end) throw new Error(`${message}: meta was ${JSON.stringify(text)}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
// Types a command in the prompt row and runs it: it moves up as the n-th code cell of the transcript.
async function runInCell(page, n, text) {
  const row = page.locator('#h5-notebook textarea.nb-row-input');
  await row.click();
  await page.keyboard.type(text);
  await row.press('Enter');
  const cell = codeCell(page, n);
  await cell.waitFor(WAIT);
  return cell;
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-notebook-e2e-'));
  fs.mkdirSync(path.join(temp, 'home'), { recursive: true });
  // A noisy shell start file with a fancy prompt: none of it may reach a cell's output.
  fs.writeFileSync(path.join(temp, 'home', '.zshrc'), "echo 'zshrc says hello'\nPROMPT='%F{red}fancy>%f '\nRPROMPT='[right]'\n");
  fs.writeFileSync(path.join(temp, 'home', '.bashrc'), "echo 'bashrc says hello'\nPS1='fancy> '\n");
  const folder = path.join(temp, 'work');
  fs.mkdirSync(folder, { recursive: true });
  const server = await startServer(temp);
  const browser = await chromium.launch({ headless: true });
  try {
    const one = await openPage(browser, server.base);
    const { page } = one;
    const task = await page.evaluate(async work => {
      const res = await fetch('/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify({ title: 'NB-E2E', work_dir: work }) });
      return { status: res.status, body: await res.json() };
    }, folder);
    assert.ok(task.status === 200 || task.status === 201, `the task was made: ${JSON.stringify(task)}`);
    await page.reload();

    // New session -> Shell notebook (a tap makes a new notebook at once).
    const row = '#h5-tasks .h5-task-row:has(.h5-task-title:text-is("NB-E2E"))';
    await page.locator(row).waitFor(WAIT);
    await page.locator(`${row} .h5-task-add`).click();
    await page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'Notebook' }).click();
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT });
    await page.locator('#h5-notebook .nb-root').waitFor(WAIT);

    // State carries over between cells; the start file's noise and prompt stay out.
    const c1 = await runInCell(page, 0, 'export GREETING=hello-from-cell-1; cd /; mkdir -p "$OLDPWD/sub"; cd "$OLDPWD/sub"');
    await waitMeta(c1, /✓/, 'cell 1 ends with exit 0');
    const c2 = await runInCell(page, 1, 'echo "$GREETING"; basename "$PWD"; printf "\\033[31mred\\033[0m\\n"');
    const out2 = await waitOutput(c2, /hello-from-cell-1\nsub\nred/, 'cell 2 sees the variable and the directory of cell 1');
    assert.ok(!/says hello|fancy|\[right\]/.test(out2), `no start file noise or prompt in the output: ${out2}`);
    assert.equal(await c2.locator('.nb-line span[style*="color"], .nb-line [class*="sgr"], .nb-line span').count() > 0, true, 'the red text is coloured');

    // A failed cell.
    const c3 = await runInCell(page, 2, 'echo failing >&2; false');
    await waitMeta(c3, /exit 1/, 'cell 3 fails with exit 1');

    // A second page on the same notebook sees the same cells and the live output.
    const two = await openPage(browser, server.base);
    await two.page.locator(row).waitFor(WAIT);
    const listed = two.page.locator('#h5-tasks .h5-terminal-row', { hasText: 'Notebook' }).first();
    // A fresh page opens the first session of the shared Recent list at start (the notebook this test made on page one), and that opens its task
    // as well. Wait for that to settle: a tap on the task's title while it is still opening would close it again (the title toggles the list).
    // Only when the start did not open the notebook is the task opened by hand.
    const opened = await two.page.locator('#h5-notebook .nb-root').waitFor({ timeout: 8000 }).then(() => true, () => false);
    if (!opened && !(await listed.isVisible())) await two.page.locator(`${row} .h5-task-title`).click();
    await listed.click(WAIT);
    await two.page.locator('#h5-notebook .nb-root').waitFor(WAIT);
    await waitOutput(codeCell(two.page, 1), /hello-from-cell-1/, 'the second page shows the outputs');

    // Input to a running cell.
    const c4 = await runInCell(page, 3, 'printf "Name? "; read -r who; echo "hi $who"');
    await c4.locator('.nb-stdin-input').waitFor(WAIT);
    await c4.locator('.nb-stdin-input').fill('bob');
    await c4.locator('.nb-stdin-input').press('Enter');
    await waitOutput(c4, /hi bob/, 'the input reached the running cell');
    await waitOutput(codeCell(two.page, 3), /hi bob/, 'the second page saw the live output');

    // Stop a long cell: it ends as stopped, and the shell keeps its state.
    const c5 = await runInCell(page, 4, 'echo started; sleep 30');
    await waitOutput(c5, /started/, 'the long cell started');
    await page.locator('#h5-notebook-stop').click();
    await waitMeta(c5, /stopped/, 'Stop ends the cell');
    const c6 = await runInCell(page, 5, 'echo "still $GREETING"');
    await waitOutput(c6, /still hello-from-cell-1/, 'the shell kept its state after Stop');

    // `tcli notebook` from a child process: a second notebook's shell gives it a real terminal credential, then it adds a cell to the open
    // notebook and runs it, and the page shows both without a reload.
    const hookFile = path.join(temp, 'hook.env');
    const nbId = await page.evaluate(async ({ taskId, command }) => {
      const post = async (url, body) => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body) })).json();
      const base = `/api/tasks/${taskId}`;
      const shown = (await (await fetch(`${base}/terminals`)).json()).find(row => row.agent === 'notebook').terminal_id;
      const caller = (await post(`${base}/terminals`, { agent: 'notebook', title: 'Caller' })).terminal_id;
      const [first] = (await (await fetch(`${base}/notebooks/${caller}`)).json()).cells;
      await post(`${base}/notebooks/${caller}/ops`, { client: 'e2e', ops: [{ op: 'set', id: first.id, source: command }] });
      await post(`${base}/notebooks/${caller}/run`, { ids: [first.id], client: 'e2e' });
      return shown;
    }, { taskId: task.body.id, command: `printf '%s\\n%s\\n' "$TA_HOOK_URL" "$TA_HOOK_TOKEN" > '${hookFile}.part' && mv '${hookFile}.part' '${hookFile}'` });
    for (const stop = Date.now() + WAIT.timeout; !fs.existsSync(hookFile);) {
      if (Date.now() > stop) throw new Error('the shell of the second notebook did not write its hook variables');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const [hookUrl, hookSecret] = fs.readFileSync(hookFile, 'utf8').split('\n');
    const hookEnv = { TA_HOOK_URL: hookUrl, TA_HOOK_TOKEN: hookSecret };
    const added = await tcli(hookEnv, ['cell', 'add', nbId, '--source', 'echo added-by-tcli "$GREETING"']);
    assert.equal(added.code, 0, added.out);
    const addedId = /Added cell (\S+)/.exec(added.out)[1];
    const cells = page.locator('#h5-notebook .nb-cell[data-type="code"]');
    // A cell added at the end that never ran stands in the prompt row; running it moves it into the transcript.
    for (const stop = Date.now() + WAIT.timeout; !(await page.locator('#h5-notebook textarea.nb-row-input').inputValue()).includes('added-by-tcli');) {
      if (Date.now() > stop) throw new Error('the page did not show the cell tcli added');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const ran = await tcli(hookEnv, ['run', nbId, addedId, '--wait']);
    assert.equal(ran.code, 0, ran.out);
    assert.match(ran.out, /\| added-by-tcli hello-from-cell-1/);
    await waitOutput(cells.last(), /added-by-tcli hello-from-cell-1/, 'the page shows the output of the run tcli started');
    // A cell that waits for a run of its own notebook would wait for itself: refused inside the real shell.
    const own = await tcli(hookEnv, ['cell', 'add', nbId, '--source', `node "$TA_TCLI" notebook run ${nbId} --all --wait; echo "status $?"`]);
    assert.equal(own.code, 0, own.out);
    const selfRun = await tcli(hookEnv, ['run', nbId, /Added cell (\S+)/.exec(own.out)[1], '--wait']);
    assert.equal(selfRun.code, 0, selfRun.out);
    assert.match(selfRun.out, /NOTEBOOK_SELF_WAIT/);
    assert.match(selfRun.out, /status 1/);

    // The file on disk: nbformat 4 with the outputs.
    const file = path.join(folder, 'notebooks', 'notebook.ipynb');
    const end = Date.now() + 10000;
    let doc = null;
    for (;;) {
      try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { doc = null; }
      const text = doc ? JSON.stringify(doc.cells) : '';
      if (text.includes('still hello-from-cell-1')) break;
      if (Date.now() > end) throw new Error(`the .ipynb did not get the outputs: ${text.slice(0, 2000)}`);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(doc.nbformat, 4);
    assert.equal(doc.metadata.kernelspec.name, 'bash');
    assert.ok(doc.cells[1].outputs[0].text.join('').includes('hello-from-cell-1'));

    // A reload shows the same notebook with its outputs.
    await page.reload();
    await page.locator('#h5-notebook .nb-root').waitFor(WAIT);
    await waitOutput(codeCell(page, 1), /hello-from-cell-1/, 'the outputs are there after a reload');

    assert.deepEqual(one.errors, [], 'no page errors (first page)');
    assert.deepEqual(two.errors, [], 'no page errors (second page)');
    console.log('notebook e2e: all checks passed');
  } finally {
    await browser.close();
    server.child.kill('SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 500));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const limit = setTimeout(() => { console.error(`notebook e2e: over ${LIMIT_MS / 1000} s`); process.exit(1); }, LIMIT_MS);
main().then(() => { clearTimeout(limit); }, error => { console.error(error); process.exit(1); });
