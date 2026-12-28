// What the Claude chat view does beyond messages ("Shell commands" in docs/design/claude-chat-commands.md), in real headless Chromium against a
// stand-in engine (express on a free port) with the `/chat` routes of test-support/claude-chat-fixtures.js; Claude is never started.
// - `!` commands: the box in shell mode, the running row with Stop, the output, "Show all", Copy;
// - MCP servers: the count under the box, the screen (a panel on a computer, a sheet on a phone), reconnect, on or off, the sign-in with the
//   pasted address;
// - the screens of /permissions, /hooks, /memory, /status, /config and /login, the slash list's tags, and a command that needs the terminal;
// - 1440x900 with a mouse and 390x844 with touch.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { withPlaces } = require('../lib/chat-commands');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-commands-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD }, pageSize: 2500 });
  chat.commands = withPlaces(chat.commands); // as the server lists them
  const terminals = [{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }];
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: CWD }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminals/t1/chat/switch', express.json(), (req, res) => { chat.calls.push({ method: 'POST', path: req.path, body: req.body }); res.status(409).json({ error: 'CHAT_SWITCHING' }); });
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const pages = [];
async function openChat(browser, base, wide) {
  const context = await browser.newContext({ ...(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  pages.push(page);
  await page.goto(`${base}/h5`);
  const shown = page.locator('#h5-terminal .h5-chat-answer').first();
  await page.waitForTimeout(300); // the start may open the session by itself
  if (!(await shown.isVisible().catch(() => false))) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    await task.waitFor(WAIT);
    await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.or(shown).first().waitFor(WAIT);
    if (!(await shown.isVisible())) await (wide ? row.click() : row.tap());
  }
  await shown.waitFor(WAIT);
  await settled(page);
  return { context, page, errors, wide };
}
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const calls = (engine, suffix, method = 'POST') => engine.chat.calls.filter(call => call.method === method && call.path.endsWith(suffix));
const draft = page => page.locator('#h5-translate-input');
const send = async (page, text) => { await draft(page).fill(text); await draft(page).press('Enter'); };
const ended = (engine, run, more) => engine.chat.push({ type: 'shell', shell: { id: run.id, command: run.command, status: 'done', at: Date.now(), cwd: CWD, exit_code: 0, stdout: '', stderr: '', duration_ms: 200, ...more } });

async function shellCommands(engine, t, size) {
  const { page, wide } = t;
  await draft(page).fill('!git status');
  await page.locator('#h5-bottom[data-shell] .h5-chat-shell-hint').waitFor(WAIT);
  assert.match(await page.locator('.h5-chat-shell-hint').textContent(), /! shell .* self /);
  await shot(page, `commands-shell-draft-${size}.png`);
  if (wide) await draft(page).press('Enter'); else await page.locator('#h5-translate-send').tap();
  await until(() => calls(engine, '/shell').length === 1, 'the command goes to the shell route');
  const run = calls(engine, '/shell')[0].body;
  assert.equal(run.command, 'git status');
  assert.equal(calls(engine, '/messages').length, 0, 'not a message');
  const row = page.locator('.h5-chat-shell').last();
  await row.locator('.h5-chat-shell-stop').waitFor(WAIT);
  assert.equal(await draft(page).inputValue(), '');
  await (wide ? row.locator('.h5-chat-shell-stop').click() : row.locator('.h5-chat-shell-stop').tap());
  await until(() => calls(engine, `/shell/${run.id}/stop`).length === 1, 'Stop');
  ended(engine, run, { stdout: ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n'), exit_code: 1 });
  await page.locator('.h5-chat-shell[data-state="failed"]').waitFor(WAIT);
  assert.ok(!(await row.locator('.h5-chat-shell-output').textContent()).includes('six'));
  assert.match(await row.textContent(), /exit 1/);
  await shot(page, `commands-shell-output-${size}.png`);
  await (wide ? row.locator('.h5-chat-shell-all').click() : row.locator('.h5-chat-shell-all').tap());
  assert.match(await row.locator('.h5-chat-shell-output').textContent(), /seven/);
}

async function mcpScreen(engine, t, size) {
  const { page, wide } = t;
  const press = locator => (wide ? locator.click() : locator.tap());
  engine.chat.info.mcp_servers = engine.chat.mcp.map(server => ({ name: server.name, status: server.status }));
  engine.chat.push({ type: 'info', info: engine.chat.info });
  const look = page.locator('#h5-chat-mcp-look');
  await look.waitFor(WAIT);
  assert.equal(await look.textContent(), '2 MCP need a look');
  const rows = await page.locator('.h5-chat-footer > *').count();
  assert.equal(rows, 2, 'never a third row');
  await press(look);
  const screen = page.locator('#h5-chat-screen');
  const server = name => screen.locator('.h5-chat-mcp-server', { hasText: name });
  await server('postgres').waitFor(WAIT);
  await shot(page, `commands-mcp-${size}.png`);
  await press(server('postgres').locator('.h5-chat-mcp-row'));
  await press(server('postgres').locator('.h5-chat-mcp-reconnect'));
  await page.getByText('Still failing: spawn pg-mcp ENOENT').first().waitFor(WAIT);
  await press(server('playwright').locator('.h5-chat-mcp-switch'));
  await until(async () => (await server('playwright').getAttribute('data-status')) === 'connected', 'turned on');
  assert.deepEqual(calls(engine, '/mcp/playwright/toggle')[0].body, { enabled: true });
  await press(server('github').locator('.h5-chat-mcp-row'));
  await page.evaluate(() => { window.open = () => null; });
  await press(server('github').locator('.h5-chat-mcp-signin'));
  await server('github').locator('.h5-chat-mcp-address input').fill('http://localhost:5000/callback?code=abc');
  await shot(page, `commands-mcp-signin-${size}.png`);
  await press(server('github').locator('.h5-chat-mcp-finish'));
  await until(async () => (await server('github').getAttribute('data-status')) === 'connected', 'signed in');
  await press(page.locator('#h5-chat-screen-close'));
  await screen.waitFor({ state: 'detached', ...WAIT });
  await send(page, '/mcp');
  await screen.waitFor(WAIT);
  assert.equal(calls(engine, '/messages').length, 0, '/mcp is not sent to Claude');
  await press(page.locator('#h5-chat-screen-close'));
  await screen.waitFor({ state: 'detached', ...WAIT });
}

async function commandScreens(engine, t, size) {
  const { page, wide } = t;
  const press = locator => (wide ? locator.click() : locator.tap());
  const screen = page.locator('#h5-chat-screen');
  const close = async () => { await press(page.locator('#h5-chat-screen-close')); await screen.waitFor({ state: 'detached', ...WAIT }); };
  const open = async name => { await send(page, `/${name}`); await page.locator(`#h5-chat-screen[data-screen="${name}"]`).waitFor(WAIT); };
  await draft(page).fill('/');
  await page.locator('#h5-chat-slash-suggest .h5-chat-suggest-tag').first().waitFor(WAIT);
  await shot(page, `commands-slash-${size}.png`);
  await draft(page).fill('');
  await open('permissions');
  await screen.locator('.h5-chat-rule-remove').first().waitFor(WAIT);
  await shot(page, `commands-permissions-${size}.png`);
  await press(screen.locator('.h5-chat-rule-remove').first());
  await page.getByText('The rule was removed').first().waitFor(WAIT);
  await screen.locator('.h5-chat-rule-input input').fill('Bash(ls:*)');
  await press(screen.locator('.h5-chat-rule-deny'));
  await until(() => calls(engine, '/permissions').length === 2, 'the rule is added');
  assert.deepEqual(calls(engine, '/permissions')[1].body, { action: 'add', behavior: 'deny', rule: 'Bash(ls:*)' });
  await close();
  await open('hooks');
  await screen.getByText('node .claude/hooks/check.js').waitFor(WAIT);
  await shot(page, `commands-hooks-${size}.png`);
  await close();
  await open('memory');
  await screen.getByText('27 notes').waitFor(WAIT);
  await press(screen.locator('.h5-chat-automemory'));
  await until(() => calls(engine, '/config').length === 1, 'the memory switch');
  await shot(page, `commands-memory-${size}.png`);
  await close();
  await open('status');
  await screen.getByText('1 connected · 1 needs sign-in · 1 failed').waitFor(WAIT);
  await shot(page, `commands-status-${size}.png`);
  await close();
  await open('config');
  await press(screen.locator('.h5-chat-screen-row[data-key="respondToBashCommands"] .h5-chat-config-switch'));
  await until(() => calls(engine, '/config').length === 2, 'the switch');
  assert.deepEqual(calls(engine, '/config')[1].body, { key: 'respondToBashCommands', value: false });
  await press(screen.locator('.h5-chat-config-style'));
  await press(page.locator('.h5-chat-style-option', { hasText: 'Concise' }));
  await screen.locator('.h5-chat-config-style', { hasText: 'Concise' }).waitFor(WAIT);
  await shot(page, `commands-config-${size}.png`);
  await close();
  await open('login');
  await page.evaluate(() => { window.open = () => null; });
  await press(screen.locator('.h5-chat-login-open'));
  await screen.locator('.h5-chat-login-link').waitFor(WAIT);
  await screen.locator('.h5-chat-login-code input').fill('abc#def');
  await shot(page, `commands-login-${size}.png`);
  await press(screen.locator('.h5-chat-login-go'));
  await screen.locator('.h5-chat-login-done').waitFor(WAIT);
  await close();
  await send(page, '/theme');
  const only = page.locator('.h5-chat-terminal-only');
  await only.waitFor(WAIT);
  await shot(page, `commands-terminal-${size}.png`);
  await press(only.locator('.h5-chat-open-terminal'));
  await until(() => calls(engine, '/switch').length === 1, 'the switch with the command');
  assert.deepEqual(calls(engine, '/switch')[0].body, { ui: 'terminal', command: '/theme' });
  assert.equal(calls(engine, '/messages').length, 0, 'no command went to Claude');
}

(async () => {
  const browser = await chromium.launch();
  const servers = [];
  try {
    for (const wide of [true, false]) {
      const engine = createEngine();
      const server = engine.app.listen(0, '127.0.0.1');
      servers.push(server);
      await new Promise(resolve => server.once('listening', resolve));
      const t = await openChat(browser, `http://127.0.0.1:${server.address().port}`, wide);
      await shellCommands(engine, t, wide ? 'computer' : 'phone');
      await mcpScreen(engine, t, wide ? 'computer' : 'phone');
      await commandScreens(engine, t, wide ? 'computer' : 'phone');
      assert.deepEqual(t.errors, []);
      await t.context.close();
    }
    console.log('Claude chat commands: OK');
  } catch (error) {
    if (SHOTS && pages.length) await pages[pages.length - 1].screenshot({ path: path.join(SHOTS, 'commands-failed.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    for (const server of servers) { server.closeAllConnections(); server.close(); }
  }
})().catch(error => { console.error(error); process.exit(1); });
