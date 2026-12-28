#!/usr/bin/env node
// Browser workflows, end to end ("End to end" in docs/design/browser-workflows.md): the REAL server (its own data folder and port, NODE_ENV=test), the REAL
// `scripts/tcli.js` run with the environment of a real terminal of that server, the REAL page in headless Chromium, and two fakes: a FAKE browser extension
// (a WebSocket client that follows the wire protocol and holds a small page model) and a FAKE `claude` first on PATH (it writes the environment of its terminal
// and every line typed into it to files). Nothing else is faked: no model, no real Chrome.
//  1. A recording made by `tcli browser record start` / `stop` from real recorder items (the shapes of extensions/chrome/page.js installRecorder);
//  2. `tcli browser workflow make`, `list`, `show`, a run with another input (every command of the fake extension has the session and the workflow label,
//     the run record is ok), the dry run, a run where a button was renamed (exit 3, the page and the steps left, no acting command after it, the record
//     failed), a run where the person pressed Stop (exit 1, the record stopped), `runs`, `schema`;
//  3. the page: Settings lists the workflow and opens it, "Run browser workflow" of the session menu types the prompt into the idle session (the fake
//     claude gets one line that runs the workflow), a second run is refused while the session works, a stale `updated_at` is 409 WORKFLOW_NOT_SYNCED.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { fakeExtension } = require('../test/helpers/fake-browser-ext');
const { openPluginPage } = require('./settings-test-helper.cjs');
const { serverEnv } = require('../test-support/agent-homes');

const ROOT = path.resolve(__dirname, '..');
const WAIT = { timeout: 20000 };
const LIMIT_MS = 300000;
const HOME_URL = 'https://acme.example/reports';
const SEARCH_URL = 'https://acme.example/reports/search';

async function startServer(temp, env) {
  const data = path.join(temp, 'server-data');
  // The terminal this test runs in may be a T-Agent terminal itself: its TA_* variables belong to that outer T-Agent and never reach the test server.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TA_/.test(key)));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'workflows-e2e-test-secret-'.repeat(3),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: path.join(temp, 'home'), ZDOTDIR: path.join(temp, 'home'),
      CLAUDE_CONFIG_DIR: path.join(temp, 'home', '.claude'), ...env,
    }, inherited),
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
  return { base: `http://127.0.0.1:${port}`, port, child, log: () => output };
}

// The fake agent: writes the TA_* environment of its terminal, then stays alive and appends every line typed into it to input.log.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs'); const path = require('path');
const out = process.env.FAKE_AGENT_DIR;
if (!process.stdin.isTTY) process.exit(0); // only the terminal of the test counts: a probe of the server (a version check) is not the agent
const env = {};
for (const [key, value] of Object.entries(process.env)) if (/^TA_/.test(key)) env[key] = value;
fs.writeFileSync(path.join(out, 'env.json'), JSON.stringify(env));
console.log('FAKE-CLAUDE-READY');
// Claude's input box: T-Agent types a prompt only there.
const rule = '\\u2500'.repeat(40);
console.log(rule + '\\n\\u276f \\n' + rule);
process.stdout.write('\\x1b[2A\\r\\x1b[2C'); // the cursor on the prompt row, as Claude Code leaves it
// A typed line starts a turn, as Claude Code's UserPromptSubmit hook says (event=start); the Stop hook (event=stop) ends it 4 s later.
const hook = event => fetch(process.env.TA_HOOK_URL + '&event=' + event, { method: 'POST', headers: { 'X-TA-Token': process.env.TA_HOOK_TOKEN } }).catch(() => {});
process.stdin.on('data', chunk => {
  fs.appendFileSync(path.join(out, 'input.log'), chunk.toString().replace(/\\x1b\\[20[01]~/g, '').replace(/\\r/g, '\\n'));
  hook('start');
  setTimeout(() => hook('stop'), 4000);
});
setTimeout(() => {}, 300000);
`;

async function until(check, message, ms = WAIT.timeout) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (error) { last = error.message; }
    if (Date.now() > end) throw new Error(`${message} (last: ${JSON.stringify(last)})`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
  const res = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(b ? { body: JSON.stringify(b) } : {}) });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}, [method, url, body]);

// A plain HTTP request with any Origin (the pairing route is called from the extension's origin).
const rawPost = (port, route, body, headers) => new Promise((resolve, reject) => {
  const request = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...headers } }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* not JSON */ } resolve({ status: response.statusCode, json }); });
  });
  request.on('error', reject);
  request.end(JSON.stringify(body));
});

// ── The fake page of the fake extension: two addresses and the elements of each ──
const el = (ref, tag, role, name, selector, extra = {}) => ({ ref, tag, role, name, text: name, selector, ...extra });
function createWorld() {
  const world = {
    url: HOME_URL, typed: [], renamed: false, renamedApply: false, stopAt: null,
    elementsAt() {
      if (this.url.startsWith(SEARCH_URL)) {
        return [
          el('e1', 'input', 'textbox', 'Search reports', '#q', { type: 'text' }),
          el('e2', 'select', 'combobox', 'Period', 'select[name="period"]'),
          el('e3', 'button', 'button', world.renamedApply ? 'Filter' : 'Apply filters', world.renamedApply ? 'form > button.filter' : 'form:nth-of-type(1) > button:nth-of-type(2)'),
          el('e4', 'button', 'button', world.renamed ? 'Download' : 'Export report', world.renamed ? '#download' : '#export'),
        ];
      }
      return [el('e1', 'input', 'textbox', 'Search reports', '#q', { type: 'text' })];
    },
  };
  return world;
}

// The handler of the fake extension: answers every command from the world; `calls` keeps what it was sent (method, params, the session of the frame).
function extensionHandler(world, calls) {
  return (method, params, message) => {
    calls.push({ method, params, session: message.session || null });
    if (world.stopAt === method) { const error = new Error('The person pressed Stop'); error.code = 'STOPPED_BY_USER'; throw error; }
    switch (method) {
      case 'tabs.list': return { tabs: [] };
      case 'tabs.open': world.url = params.url; return { tab: { tab_id: 41, url: params.url } };
      case 'tabs.navigate': world.url = params.url; return { tab: { tab_id: params.tab_id, url: params.url } };
      case 'page.snapshot': return { url: world.url, title: 'Reports', elements: world.elementsAt() };
      case 'page.query': return { elements: [] };
      case 'input.type':
        world.typed.push(params.text);
        if (params.submit) world.url = `${SEARCH_URL}?q=${encodeURIComponent(params.text)}`;
        return { ok: true };
      case 'input.select': case 'input.click': case 'input.press': case 'input.check': return { ok: true };
      case 'page.wait': {
        if (params.url_includes && !world.url.includes(params.url_includes)) { const error = new Error('The page did not reach it'); error.code = 'TIMEOUT'; throw error; }
        return { ok: true };
      }
      case 'record.start': return { recording_id: 'rec_wfe2e_a1', tab_id: 7, url: HOME_URL, options: {} };
      case 'record.stop': return { recording_id: params.recording_id || 'rec_wfe2e_a1', items: 17, duration_ms: 20000 };
      default: return {};
    }
  };
}

// Items of a recording, in the shapes of extensions/chrome/page.js installRecorder (the search, the period, Apply, Export).
function recordedItems() {
  const items = [];
  let seq = 0;
  let at = Date.now() - 60000;
  const add = (kind, data, gap = 200) => { at += gap; items.push({ seq: ++seq, at, kind, tab: 7, tab_id: 7, url: HOME_URL, ...data }); };
  const q = { tag: 'input', role: '', name: '', text: '', selector: '#q', type: 'text', nearest: { tag: 'input', depth: 0, role: 'textbox', name: 'Search reports', text: '', selector: '#q' } };
  add('click', { target: q, button: 'left' }, 1000);
  for (const value of ['Q', 'Q3', 'Q3 ', 'Q3 r', 'Q3 revenue']) add('input', { target: q, value }, 90);
  add('key', { key: 'Enter', modifiers: [] });
  add('submit', { target: { tag: 'form', selector: 'form' } }, 5);
  add('nav', { from: HOME_URL, to: `${SEARCH_URL}?q=Q3+revenue`, transition: 'navigation' }, 100);
  const period = { tag: 'select', role: '', name: 'period', text: '', selector: 'select[name="period"]', type: 'select-one', nearest: { tag: 'select', depth: 0, role: 'combobox', name: 'Period', text: '', selector: 'select[name="period"]' } };
  add('click', { target: period, button: 'left' }, 2000);
  add('input', { target: period, value: 'Last week' });
  add('change', { target: period, fields: { period: 'Last week' } }, 2);
  const button = (name, selector) => ({ tag: 'span', role: '', name: '', text: name, selector: `${selector} > span`, nearest: { tag: 'button', depth: 1, role: 'button', name, text: name, selector } });
  add('click', { target: button('Apply filters', 'form:nth-of-type(1) > button:nth-of-type(2)'), button: 'left' }, 2000);
  add('click', { target: button('Export report', '#export'), button: 'left' }, 2000);
  add('nav', { from: `${SEARCH_URL}?q=Q3+revenue`, to: `${SEARCH_URL}?q=Q3+revenue&export=1`, transition: 'navigation' }, 300);
  return items;
}

// Runs scripts/tcli.js as a terminal of the server does (its TA_* environment), with a time limit. Returns { status, stdout, stderr }.
// Asynchronous: the fake extension lives in this process and must answer while tcli waits.
function tcli(env, args, { timeout = 60000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/tcli.js'), ...args], { cwd: ROOT, env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TA_/.test(key))), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

const acting = calls => calls.filter(call => !['page.snapshot', 'page.query'].includes(call.method));

async function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-workflows-e2e-')));
  const home = path.join(temp, 'home');
  const bin = path.join(temp, 'bin');
  const agentDir = path.join(temp, 'agent');
  for (const dir of [home, bin, agentDir, path.join(temp, 'work')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), FAKE_CLAUDE, { mode: 0o755 });
  for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\nexport FAKE_AGENT_DIR='${agentDir}'\n`);
  const server = await startServer(temp, { PATH: `${bin}:${process.env.PATH}`, FAKE_AGENT_DIR: agentDir });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  let extension = null;
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${server.base}/h5`);
    const task = await api(page, 'POST', '/api/tasks', { title: 'WF-E2E', work_dir: path.join(temp, 'work') });
    assert.ok(task.status === 200 || task.status === 201, `the task was made: ${JSON.stringify(task)}`);
    const taskId = task.body.id;
    await page.reload();
    const row = '#h5-tasks .h5-task-row:has(.h5-task-title:text-is("WF-E2E"))';
    await page.locator(row).waitFor(WAIT);
    await page.locator(`${row} .h5-task-add`).click();
    const choices = page.locator('#h5-new-session #h5-term-menu-actions button');
    await choices.first().waitFor(WAIT);
    await choices.filter({ hasText: 'Claude' }).first().click();
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT });
    // A new Claude session is a chat; browser workflows are run in a terminal session.
    const chat = (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body.find(item => item.agent === 'claude');
    const switched = await api(page, 'POST', `/api/tasks/${taskId}/terminals/${chat.terminal_id}/chat/switch`, { ui: 'terminal' });
    assert.equal(switched.status, 200, `switched to the terminal: ${JSON.stringify(switched)}`);
    const envFile = path.join(agentDir, 'env.json');
    const terminalEnv = await until(() => fs.existsSync(envFile) && JSON.parse(fs.readFileSync(envFile, 'utf8')), 'the fake claude started in the terminal');
    assert.ok(terminalEnv.TA_HOOK_URL && terminalEnv.TA_HOOK_TOKEN, 'the terminal has the tcli environment');
    const terminals = (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body;
    const terminalId = terminals.find(item => item.agent === 'claude').terminal_id;

    // ── The fake extension: pair it with a code from the page, connect, say hello with the features of the current extension ──
    const code = await api(page, 'POST', '/api/browser-ext/pair-code', {});
    assert.equal(code.status, 200, JSON.stringify(code));
    const paired = await rawPost(server.port, '/api/browser-ext/pair', { code: code.body.code, name: 'Chrome on Test', version: '1.0.0', user_agent: 'UA' }, { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' });
    assert.equal(paired.status, 200, JSON.stringify(paired));
    const world = createWorld();
    const calls = [];
    const features = ['open.record', 'record.types', 'record.max_body', 'record.agent_actions', 'record.dom_text', 'open.keep', 'close.auto', 'snapshot.filter', 'input.fill', 'input.check', 'session.bind', 'ext.req'];
    extension = await fakeExtension(`ws://127.0.0.1:${server.port}/api/browser-ext/ws`, paired.json.token, { handler: extensionHandler(world, calls), features });
    assert.equal(extension.welcome.type, 'welcome', JSON.stringify(extension.welcome));
    const mark = () => calls.length;
    const since = from => calls.slice(from);
    const runsOf = async id => { const answer = JSON.parse((await tcli(terminalEnv, ['browser', 'workflow', 'runs', id, '--json'])).stdout); return answer.runs || answer; };

    // ── 1. A recording of real recorder items ──
    let out = await tcli(terminalEnv, ['browser', 'record', 'start']);
    assert.equal(out.status, 0, `record start: ${out.stdout}${out.stderr}`);
    assert.match(out.stdout, /Recording rec_wfe2e_a1/);
    extension.event('record.items', { recording_id: 'rec_wfe2e_a1', items: recordedItems() });
    await until(async () => (await tcli(terminalEnv, ['browser', 'record', 'show', 'rec_wfe2e_a1'])).stdout.includes('rec_wfe2e_a1'), 'the recording has items');
    out = await tcli(terminalEnv, ['browser', 'record', 'stop']);
    assert.equal(out.status, 0, `record stop: ${out.stdout}${out.stderr}`);

    // ── 2a. make (dry run first: nothing saved), then for real ──
    out = await tcli(terminalEnv, ['browser', 'workflow', 'make', 'rec_wfe2e_a1', '--dry-run']);
    assert.equal(out.status, 0, `make --dry-run: ${out.stdout}${out.stderr}`);
    assert.match(out.stdout, /Would make: 5 steps, 2 inputs \(nothing saved\)/);
    assert.match((await tcli(terminalEnv, ['browser', 'workflow', 'list'])).stdout, /No workflows/, 'a dry run saved nothing');
    out = await tcli(terminalEnv, ['browser', 'workflow', 'make', 'rec_wfe2e_a1']);
    assert.notEqual(out.status, 0, 'make without --name is refused');
    out = await tcli(terminalEnv, ['browser', 'workflow', 'make', 'rec_wfe2e_a1', '--name', 'Export the weekly report', '--json']);
    assert.equal(out.status, 0, `make: ${out.stdout}${out.stderr}`);
    const made = JSON.parse(out.stdout);
    const wf = made.workflow.id;
    assert.match(wf, /^wf_[a-z0-9]{10}$/);
    assert.equal(made.workflow.site, 'acme.example');
    assert.equal(made.workflow.steps.length, 5);
    assert.deepEqual(made.workflow.vars.map(item => item.name), ['search_reports', 'period']);
    assert.equal(made.workflow.source && made.workflow.source.recording_id, 'rec_wfe2e_a1', 'the workflow names its recording');
    assert.ok(made.workflow.source && made.workflow.source.engine, 'and the engine');
    out = await tcli(terminalEnv, ['browser', 'workflow', 'list']);
    assert.match(out.stdout, new RegExp(`${wf}\\s+acme.example\\s+5 steps\\s+2 inputs\\s+Export the weekly report`), out.stdout);
    out = await tcli(terminalEnv, ['browser', 'workflow', 'show', wf]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /Inputs: search_reports = "Q3 revenue" · period = "Last week"/);
    assert.match(out.stdout, /Type \{search_reports\} into “Search reports”/);

    // ── 2b. dry run on a tab: found, nothing acted ──
    let at = mark();
    out = await tcli(terminalEnv, ['browser', 'workflow', 'run', wf, '--dry-run', '--tab', '41']);
    assert.equal(out.status, 0, `dry run: ${out.stdout}${out.stderr}`);
    assert.match(out.stdout, /Dry run: search_reports = "Q3 revenue" · period = "Last week"/);
    assert.equal(acting(since(at)).length, 0, `a dry run acts on nothing: ${JSON.stringify(since(at).map(c => c.method))}`);
    assert.ok(since(at).filter(c => c.method === 'page.snapshot').length <= 1, 'at most one snapshot');

    // ── 2c. a run with another input, to the end ──
    world.url = HOME_URL;
    at = mark();
    out = await tcli(terminalEnv, ['browser', 'workflow', 'run', wf, '--var', 'search_reports=Q4 revenue']);
    assert.equal(out.status, 0, `run: ${out.stdout}${out.stderr}`);
    assert.match(out.stdout, /Done: 5 steps/);
    const ran = since(at);
    assert.deepEqual(acting(ran).map(c => c.method), ['tabs.open', 'input.type', 'page.wait', 'input.select', 'input.click', 'input.click', 'page.wait'], JSON.stringify(acting(ran).map(c => c.method)));
    assert.deepEqual(world.typed, ['Q4 revenue'], 'the typed value is the new input');
    for (const call of ran) {
      assert.ok(call.session && call.session.key, `${call.method} carries the session of the bridge`);
      assert.ok(call.params.workflow && /^wr_[a-z0-9]{10}$/.test(call.params.workflow.run_id), `${call.method} carries the workflow label`);
      assert.equal(call.params.workflow.name, 'Export the weekly report');
    }
    for (const call of ran.filter(c => c.method !== 'tabs.open')) assert.equal(call.params.tab_id, 41, `${call.method} has the run's tab`);
    const doneList = await runsOf(wf);
    assert.equal(doneList[0].outcome, 'ok');
    assert.equal(doneList[0].steps_done, 5);
    assert.deepEqual(doneList[0].vars, ['search_reports'], 'a run keeps the names of the inputs, never the values');
    assert.ok(!JSON.stringify(doneList).includes('Q4 revenue'), 'no typed value in the record');
    assert.equal(doneList[0].session && doneList[0].session.agent, 'claude');

    // ── 2d. a run where the page renamed the Export button: exit 3, the page and the steps left, nothing acted after, the record failed ──
    world.url = HOME_URL; world.renamed = true;
    at = mark();
    out = await tcli(terminalEnv, ['browser', 'workflow', 'run', wf, '--timeout', '1500']);
    assert.equal(out.status, 3, `a renamed button is exit 3: ${out.stdout}${out.stderr}`);
    assert.match(out.stdout, /FAILED Click “Export report”/);
    assert.match(out.stdout, /Page: https:\/\/acme\.example\/reports\/search/);
    assert.match(out.stdout, /Left to do:/);
    assert.ok(!/Then, for the rest/.test(out.stdout), 'the failed step is the last one: no steps are left for a --from line');
    assert.match(out.stderr, /WORKFLOW_TARGET_NOT_FOUND/);
    assert.match(out.stderr, /hint:/);
    const failedCalls = since(at);
    assert.equal(acting(failedCalls).filter(c => c.method === 'input.click').length, 1, 'only the Apply click ran: the missing button was not clicked');
    world.renamed = false;
    let runs = await runsOf(wf);
    assert.equal(runs[0].outcome, 'failed');
    assert.equal(runs[0].failed.code, 'WORKFLOW_TARGET_NOT_FOUND');
    assert.equal(runs[0].failed.step, 5, 'failed at the Export click');
    assert.equal(runs[0].steps_done, 4);

    // ── 2d2. the Apply button renamed: a failure in the middle prints the way to go on with the rest ──
    world.url = HOME_URL; world.renamedApply = true;
    at = mark();
    out = await tcli(terminalEnv, ['browser', 'workflow', 'run', wf, '--timeout', '1500']);
    assert.equal(out.status, 3, `${out.stdout}${out.stderr}`);
    assert.match(out.stdout, /FAILED Click “Apply filters”/);
    assert.match(out.stdout, new RegExp(`Then, for the rest: tcli browser workflow run ${wf} --from 5 --tab 41`), out.stdout);
    assert.equal(acting(since(at)).filter(c => c.method === 'input.click').length, 0, 'nothing is clicked after the failure');
    world.renamedApply = false;

    // ── 2e. the person pressed Stop: exit 1, the record stopped ──
    world.url = HOME_URL; world.stopAt = 'input.select';
    at = mark();
    out = await tcli(terminalEnv, ['browser', 'workflow', 'run', wf]);
    assert.equal(out.status, 1, `Stop is exit 1: ${out.stdout}${out.stderr}`);
    assert.match(out.stderr, /STOPPED_BY_USER/);
    assert.ok(!/Then, for the rest/.test(out.stdout), 'no recipe for finishing by hand after the person said stop');
    assert.equal(acting(since(at)).filter(c => c.method === 'input.click').length, 0, 'nothing is clicked after Stop');
    world.stopAt = null;
    runs = await runsOf(wf);
    assert.equal(runs[0].outcome, 'stopped');
    assert.equal(runs[0].failed.code, 'STOPPED_BY_USER');
    assert.match((await tcli(terminalEnv, ['browser', 'workflow', 'runs', wf])).stdout, /stopped at step 3: STOPPED_BY_USER/);
    assert.match((await tcli(terminalEnv, ['browser', 'workflow', 'schema'])).stdout, /start_url/);

    // ── 3. The page ──
    const listed = await api(page, 'GET', '/api/browser-workflows');
    assert.equal(listed.status, 200, JSON.stringify(listed));
    assert.equal(listed.body.workflows.length, 1);
    assert.equal(listed.body.workflows[0].last_run.outcome, 'stopped');
    await page.locator('#h5-nav-settings').click();
    await openPluginPage(page, 'feature:browser'); // the workflows are in the Browser extension's page
    await page.locator('#h5-browser-workflows .h5-workflow-row').first().waitFor(WAIT);
    const rowText = await page.locator('#h5-browser-workflows .h5-workflow-row').first().textContent();
    assert.ok(rowText.includes('Export the weekly report') && rowText.includes('acme.example'), `Settings lists the workflow: ${rowText}`);
    await page.locator('#h5-browser-workflows .h5-workflow-row').first().click();
    await page.locator('#h5-workflow-dialog').waitFor(WAIT);
    // The dialog shows "Loading…" until the workflow arrives: wait for its steps, and let the assertion below report what it holds if they never come.
    await page.waitForFunction(() => /search_reports/.test((document.getElementById('h5-workflow-dialog') || {}).textContent || ''), null, WAIT).catch(() => {});
    const dialogText = await page.locator('#h5-workflow-dialog').textContent();
    assert.ok(/search_reports/.test(dialogText), `the dialog shows the steps and inputs: ${dialogText.slice(0, 300)}`);
    await page.keyboard.press('Escape');

    // The session can take a run; a stale version is refused before anything is typed.
    const targets = await until(async () => { const answer = await api(page, 'GET', '/api/browser-workflows/targets'); const mine = answer.body.sessions.find(s => s.terminal_id === terminalId); return mine && mine.can_take && answer.body; }, 'the session is idle and can take a run');
    assert.equal(targets.browser.connected, true);
    const typedSoFar = () => (fs.existsSync(path.join(agentDir, 'input.log')) ? fs.readFileSync(path.join(agentDir, 'input.log'), 'utf8') : '');
    const stale = await api(page, 'POST', `/api/browser-workflows/${wf}/run`, { task_id: taskId, terminal_id: terminalId, vars: {}, updated_at: Date.now() + 100000 });
    assert.equal(stale.status, 409, JSON.stringify(stale));
    assert.equal(stale.body.error, 'WORKFLOW_NOT_SYNCED');
    assert.ok(!typedSoFar().includes('Run the browser workflow'), 'nothing was typed for a stale version');

    // 3a. Run from Settings (the row's Run): the dialog lists the idle session, Run types the prompt of the workflow into it.
    const promptsTyped = () => typedSoFar().split('\n').filter(line => line.includes('Run the browser workflow')).length;
    const canTake = async () => (await api(page, 'GET', '/api/browser-workflows/targets')).body.sessions.some(s => s.terminal_id === terminalId && s.can_take);
    await page.locator('#h5-browser-workflows .h5-workflow-row .h5-workflow-run').first().click();
    await page.locator('#h5-workflow-run').waitFor(WAIT);
    assert.equal(await page.locator('#h5-workflow-run').count(), 1, 'one element has the id of the Run dialog');
    await page.locator('#h5-workflow-run-sessions input').first().waitFor(WAIT);
    await page.locator('#h5-workflow-run-input-search_reports').fill('Q2 revenue');
    await page.locator('#h5-workflow-run-go').click();
    await page.locator('#h5-workflow-run').waitFor({ state: 'detached', ...WAIT });
    await until(() => promptsTyped() === 1, 'the prompt of the Settings run reached the fake claude');
    assert.match(typedSoFar(), new RegExp(`Run the browser workflow "Export the weekly report": tcli browser workflow run ${wf} --var search_reports='Q2 revenue'`), typedSoFar());

    // The session works now: a second run is refused with SESSION_BUSY and nothing more is typed.
    const again = await api(page, 'POST', `/api/browser-workflows/${wf}/run`, { task_id: taskId, terminal_id: terminalId, vars: { search_reports: 'Other' } });
    assert.equal(again.status, 409, `a working session takes no second run: ${JSON.stringify(again)}`);
    assert.equal(again.body.error, 'SESSION_BUSY');
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(promptsTyped(), 1, 'nothing typed while it works');

    // 3b. Run from the dialog of the workflow (its Run button), after the session is idle again.
    await until(canTake, 'the session is idle again', 60000);
    await page.locator('#h5-browser-workflows .h5-workflow-row .h5-workflow-open').first().click();
    await page.locator('#h5-workflow-dialog').waitFor(WAIT);
    await page.locator('#h5-workflow-input-search_reports').fill('Edited not saved');
    await page.locator('#h5-workflow-dialog-run').click();
    await page.locator('#h5-workflow-run').waitFor(WAIT);
    assert.equal(await page.locator('#h5-workflow-run-input-search_reports').inputValue(), 'Edited not saved', 'the Run dialog starts from the values of the form that opened it');
    assert.equal(await page.locator('#h5-workflow-run').count(), 1, 'one element has the id of the Run dialog, with the workflow dialog under it');
    await page.locator('#h5-workflow-run-sessions input').first().waitFor(WAIT);
    await page.locator('#h5-workflow-run-go').click();
    await page.locator('#h5-workflow-run').waitFor({ state: 'detached', ...WAIT });
    await until(() => promptsTyped() === 2, 'the prompt of the run from the workflow dialog reached the fake claude');
    assert.match(typedSoFar(), /--var search_reports='Edited not saved'/, 'and carries the edited value');
    await page.keyboard.press('Escape');

    // 3c. Run with the session given (a fresh load opens the session last looked at).
    await until(canTake, 'the session is idle again', 60000);
    await page.goto(`${server.base}/h5`);
    await page.locator('#h5-header-more').waitFor({ state: 'visible', ...WAIT });
    const runChunk = fs.readdirSync(path.join(__dirname, '../public/js/chunks')).find(name => /^screen-workflow-run-[A-Z0-9]{8}\.js$/.test(name));
    await page.waitForFunction(() => window.H5UI.get().shownTarget);
    await page.evaluate(url => import(url).then(module => module.runWorkflowDialog(window.H5UI, { session: window.H5UI.get().shownTarget })), `/js/chunks/${runChunk}`);
    await page.locator('#h5-workflow-run').waitFor(WAIT);
    await page.locator('#h5-workflow-run-picks input').first().waitFor(WAIT);
    await page.locator('#h5-workflow-run-go').click();
    await page.locator('#h5-workflow-run').waitFor({ state: 'detached', ...WAIT });
    await until(() => promptsTyped() === 3, 'the prompt of the run from the session menu reached the fake claude');
    assert.equal(typedSoFar().split('\n').filter(line => line.includes('Run the browser workflow')).every(line => line.includes(`tcli browser workflow run ${wf}`)), true);

    // 3d. New from a recording (Settings): the recording is listed, the preview and the name go to the real routes, the new row appears.
    await page.locator('#h5-nav-settings').click();
    await openPluginPage(page, 'feature:browser'); // the workflows are in the Browser extension's page
    await page.locator('#h5-browser-workflows-new').click();
    await page.locator('#h5-workflow-recordings input').first().waitFor(WAIT);
    await page.locator('#h5-workflow-recordings input').first().check();
    await page.locator('#h5-workflow-new-next').click();
    await page.locator('#h5-workflow-new-name').waitFor(WAIT);
    await page.locator('#h5-workflow-new-name').fill('Second copy');
    await page.locator('#h5-workflow-new-create').click();
    await page.locator('#h5-workflow-new').waitFor({ state: 'detached', ...WAIT });
    await until(async () => (await api(page, 'GET', '/api/browser-workflows')).body.workflows.some(item => item.name === 'Second copy'), 'the made workflow is listed');
    assert.deepEqual(errors.filter(text => !/WebSocket|favicon/i.test(text)), [], 'no page errors');
    console.log('workflows e2e: all steps passed');
  } finally {
    if (extension) extension.close();
    await browser.close();
    server.child.kill('SIGTERM');
    await new Promise(resolve => { server.child.once('exit', resolve); setTimeout(resolve, 5000); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const limit = setTimeout(() => { console.error('workflows e2e: time limit'); process.exit(1); }, LIMIT_MS);
main().then(() => { clearTimeout(limit); process.exit(0); }, error => { console.error(error); process.exit(1); });
