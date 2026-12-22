// The Editor app against the REAL server (its own data folder, homes and port) and a temporary working directory: open, edit and save; the conflict dialog
// after the test changed the file on disk; a reload of a clean file; new file and rename; and, on a server that has the editor's routes (stat, names,
// trash), quick open and delete with Undo. A server without them is checked on focus, by reading ("Changes on disk" in docs/design/file-editor.md).
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const ROOT = path.resolve(__dirname, '..');
const WAIT = { timeout: 20000 };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function startServer(temp) {
  const data = path.join(temp, 'server-data');
  const home = path.join(temp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'file-editor-e2e-test-secret-'.repeat(2),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: home, ZDOTDIR: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${output}`)), 30000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (found) { clearTimeout(timer); resolve(Number(found[1])); }
    });
  });
  return { base: `http://127.0.0.1:${port}`, child };
}
async function until(check, message, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-file-editor-e2e-')));
  const work = path.join(temp, 'work');
  fs.mkdirSync(path.join(work, 'src'), { recursive: true });
  fs.writeFileSync(path.join(work, 'src', 'main.py'), 'print("one")\r\nprint("two")\r\n');
  const read = name => fs.readFileSync(path.join(work, name), 'utf8');
  let server;
  let browser;
  try {
    server = await startServer(temp);
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${server.base}/h5`);
    const made = await page.evaluate(async dir => {
      const res = await fetch('/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify({ title: 'Editor e2e', work_dir: dir }) });
      return { status: res.status, body: await res.json() };
    }, work);
    assert.ok(made.status === 200 || made.status === 201, JSON.stringify(made));
    const newRoutes = await page.evaluate(async id => (await fetch(`/api/tasks/${id}/files/stat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: '{"paths":[]}' })).ok, made.body.id);
    await page.reload();
    const item = page.locator('#h5-tasks .h5-task-item', { hasText: 'Editor e2e' });
    await item.waitFor(WAIT);
    await item.click();
    await page.locator('#h5-tasks .h5-terminal-list[aria-label="Editor e2e"] .h5-terminal-main').first().click();
    await page.waitForFunction(() => document.getElementById('h5-task-name')?.textContent === 'Editor e2e', null, WAIT);
    await page.locator('#h5-nav-editor').click();

    const row = name => page.locator(`#h5-editor-tree .h5-editor-row[data-path="${name}"]`);
    const shown = name => page.waitForFunction(file => document.getElementById('h5-editor-text')?.dataset.path === file, name, WAIT);
    const text = () => page.locator('#h5-editor-text .cm-content').evaluate(node => [...node.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n'));
    const atEnd = async () => { await page.locator('#h5-editor-text .cm-content').click(); await page.keyboard.press(`${mod}+a`); await page.keyboard.press('ArrowRight'); };

    // Open, edit, save: the line ends of the file are kept.
    await row('src').click();
    await row('src/main.py').click();
    await shown('src/main.py');
    await page.locator('#h5-editor-eol', { hasText: 'CRLF' }).waitFor(WAIT);
    await atEnd();
    await page.keyboard.type('print("three")');
    await page.keyboard.press(`${mod}+s`);
    await until(() => read('src/main.py') === 'print("one")\r\nprint("two")\r\nprint("three")', 'saved with CRLF');

    // The file changed on disk under unsaved text: the save meets the conflict dialog.
    await atEnd();
    await page.keyboard.type(' # mine');
    fs.writeFileSync(path.join(work, 'src', 'main.py'), 'print("theirs")\r\n');
    await page.keyboard.press(`${mod}+s`);
    await page.locator('#h5-editor-conflict').waitFor(WAIT);
    assert.equal(read('src/main.py'), 'print("theirs")\r\n');
    await page.locator('#h5-editor-conflict-overwrite').click();
    await until(() => /# mine$/.test(read('src/main.py')), 'Overwrite');

    // A clean file is read again after a change on disk (by the timer with stat, else on focus).
    await page.locator('#h5-editor-state', { hasText: 'Saved' }).waitFor(WAIT);
    fs.writeFileSync(path.join(work, 'src', 'main.py'), 'print("from disk")\r\n');
    if (!newRoutes) await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await until(async () => (await text()).includes('from disk'), 'reloaded');

    // A new file, then a rename.
    await page.locator('#h5-editor-new-file').click();
    await page.locator('#h5-editor-name').fill('note.md', { timeout: 8000 }).catch(async error => { await page.screenshot({ path: `${process.env.H5_SHOT_DIR || os.tmpdir()}/editor-server-failure.png` }); throw error; });
    await page.keyboard.press('Enter');
    await shown('note.md');
    await until(() => fs.existsSync(path.join(work, 'note.md')), 'created');
    await row('note.md').click();
    // The preview of a click leaves the focus on the row, also after the file has arrived.
    await shown('note.md');
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.path), 'note.md', 'the focus stays in the tree');
    await page.keyboard.press('F2');
    await page.locator('#h5-editor-name').fill('notes.md');
    await page.keyboard.press('Enter');
    await shown('notes.md');
    await until(() => fs.existsSync(path.join(work, 'notes.md')) && !fs.existsSync(path.join(work, 'note.md')), 'renamed');

    if (newRoutes) {
      await page.keyboard.press(`${mod}+p`);
      await page.locator('#h5-editor-quick-input').fill('main');
      await page.locator('#h5-editor-quick-list [data-path="src/main.py"]').waitFor(WAIT);
      assert.equal(await page.locator('#h5-editor-quick-note').count(), 0);
      await page.keyboard.press('Escape');
      await row('notes.md').click({ button: 'right' });
      await page.locator('#h5-editor-tree-menu [data-action="delete"]').click();
      await until(() => !fs.existsSync(path.join(work, 'notes.md')), 'deleted to the trash');
      await page.getByRole('button', { name: 'Undo' }).last().click();
      await until(() => fs.existsSync(path.join(work, 'notes.md')), 'restored');
    }
    assert.deepEqual(errors, []);
    console.log(`ok real server (${newRoutes ? 'with' : 'without'} stat, names and trash)`);
  } finally {
    if (browser) await browser.close();
    if (server) server.child.kill('SIGKILL');
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
