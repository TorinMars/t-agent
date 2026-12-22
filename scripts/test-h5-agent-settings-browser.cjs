// `tcli settings` on the page ("tcli settings" in docs/design/agent-settings.md), in real Chromium against the real server.js with a temporary data folder:
// a request of an agent session is a card in T-Attention that says the old and the new value, "Allow once" there applies it (phone 390x844 and computer
// 1440x900, "Deny" on the second), and Settings, Advanced, "Changes by agent sessions" lists the changes and undoes a normal one.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');
const { totp } = require('../services/client-auth');
const { serverEnv } = require('../test-support/agent-homes');

const root = path.resolve(__dirname, '..');

// Opens T-Attention. On a phone the task drawer may be open over the bar, and it opens a moment after the page.
async function openAttention(page) {
  const button = page.locator('#h5-attention:visible, #h5-bnav-attention:visible, #h5-nav-attention:visible').first();
  await button.waitFor();
  await page.waitForTimeout(1000);
  if (page.viewportSize().width < 600 && await page.locator('#h5-tasks').isVisible()) {
    await page.mouse.click(page.viewportSize().width - 8, 400); // the scrim beside the drawer
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  }
  await button.click();
}

// The server's environment: nothing of the Claude or T-Agent session that runs the test, and every agent home in the temporary folder, so no file of the
// person's own settings or rules is read or written.
const ownEnv = temp => serverEnv({ HOME: temp, CLAUDE_CONFIG_DIR: path.join(temp, 'claude'), CODEX_HOME: path.join(temp, 'codex') },
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE|CODEX|TA_|T_AGENT_)/.test(name))));

async function startServer(temp) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...ownEnv(temp), HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', SESSION_SECRET: 'agent-settings-browser-secret-'.repeat(3), T_AGENT_DATA_DIR: temp, T_AGENT_DB_PATH: path.join(temp, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`startup timed out: ${output}`)), 20000);
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => { output += chunk; const m = output.match(/Server running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-agent-settings-browser-'));
  const { child, base } = await startServer(temp);
  let browser = null;
  try {
    const call = async (route, { body, headers = {} } = {}) => {
      const response = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: await response.json(), cookie: (/(connect\.sid=[^;]+)/.exec(response.headers.get('set-cookie') || '') || [])[1] };
    };
    const start = await call('/torin/hide/login/setup/start', { body: {} });
    const confirm = await call('/torin/hide/login/setup/confirm', { body: { code: totp(start.data.secret, Math.floor(Date.now() / 30000)) }, headers: { Cookie: start.cookie } });
    const cookie = confirm.cookie;
    const task = (await call('/api/tasks', { body: { title: 'Agent task' }, headers: { Cookie: cookie } })).data;
    let terminals = (await call(`/api/tasks/${task.id}/terminals`, { headers: { Cookie: cookie } })).data;
    terminals = Array.isArray(terminals) ? terminals : terminals.terminals;
    if (!terminals.length) terminals = [(await call(`/api/tasks/${task.id}/terminals`, { body: { agent: 'claude' }, headers: { Cookie: cookie } })).data];
    const terminalId = terminals[0].terminal_id;
    const db = new Database(path.join(temp, 'db.sqlite'), { readonly: true });
    const secret = Buffer.from(db.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get().value, 'hex');
    db.close();
    const token = crypto.createHmac('sha256', secret).update(`${task.id}:${terminalId}`).digest('hex');
    const headers = { 'X-T-Agent-Task': String(task.id), 'X-T-Agent-Terminal': terminalId, 'X-T-Agent-Token': token };
    const agent = async (route, body) => (await call(`/api/tcli/agent${route}`, { body, headers })).data;

    assert.equal((await agent('/settings/learn.daily-goal', { value: '7' })).changed, true);
    const rules = Array.from({ length: 60 }, (_, i) => `- rule number ${i}`).join('\n');

    browser = await chromium.launch();
    for (const [name, options, answer] of [['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, 'allow_once'], ['computer', { viewport: { width: 1440, height: 900 } }, 'deny']]) {
      const wanted = (await agent('/settings/security.access-alerts')).value;
      const context = await browser.newContext(options);
      const [key, value] = cookie.split('=');
      await context.addCookies([{ name: key, value, url: base }]);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${base}/`);
      const asked = await agent('/settings/security.access-alerts', { value: wanted ? 'off' : 'on' });
      // Turning it back on is applied at once, so the second round asks about something else.
      const request = asked.request || (await agent('/settings/engines.commands', { value: (await agent('/settings/engines.commands')).value ? 'off' : 'on' })).request;
      assert.ok(request, `${name}: a request waits`);
      await page.waitForTimeout(2500);
      await openAttention(page);
      const card = page.locator(`.h5-browser-request[data-request-id="${request.id}"]`);
      await card.waitFor();
      const text = await card.innerText();
      assert.match(text, /Allow .* to change/, name);
      assert.match(text, /From (On|Off) to (On|Off)\./, name);
      assert.deepEqual(await card.locator('.h5-browser-request-button').evaluateAll(nodes => nodes.map(node => node.dataset.answer)), ['deny', 'allow_once']);
      if (process.env.SHOTS) {
        await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(7000); // the notice leaves, so the card is seen whole
        await page.screenshot({ path: path.join(process.env.SHOTS, `tcli-confirm-${name === 'computer' ? 'desktop' : name}.png`) });
      }
      if (name === 'computer') {
        // The one full panel right of the rail holds it.
        const [rail, panel, box] = await Promise.all(['#h5-columns-nav', '#h5-attention-sheet', `.h5-browser-request[data-request-id="${request.id}"]`].map(selector => page.locator(selector).first().boundingBox()));
        assert.ok(box.x >= rail.x + rail.width && box.x >= panel.x && box.x + box.width <= panel.x + panel.width + 1, JSON.stringify({ rail, panel, box }));
      }
      await card.locator(`[data-answer="${answer}"]`).click();
      await card.waitFor({ state: 'detached' });
      assert.equal((await agent(`/requests/${request.id}`)).state, answer === 'deny' ? 'denied' : 'applied', name);
      assert.deepEqual(errors, [], name);
      await context.close();
    }

    // A long change (the shared rules) is on the card to its last line, by scrolling inside it.
    {
      const long = (await agent('/settings/sessions.shared-rules', { value: rules })).request;
      assert.ok(long, 'shared rules ask');
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const [key, value] = cookie.split('=');
      await context.addCookies([{ name: key, value, url: base }]);
      const page = await context.newPage();
      await page.goto(`${base}/`);
      await openAttention(page);
      const detail = page.locator(`.h5-browser-request[data-request-id="${long.id}"] .h5-browser-request-detail`);
      await detail.waitFor();
      const shown = await detail.evaluate(node => { node.scrollTop = node.scrollHeight; return { text: node.textContent, scrolled: node.scrollTop > 0, sideways: node.scrollWidth > node.clientWidth + 1 }; });
      assert.equal(shown.text, rules.split('\n').map(line => `+ ${line}`).join('\n'));
      assert.deepEqual([shown.scrolled, shown.sideways], [true, false]);
      await page.locator(`.h5-browser-request[data-request-id="${long.id}"] [data-answer="deny"]`).click();
      await context.close();
    }

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const [key, value] = cookie.split('=');
    await context.addCookies([{ name: key, value, url: base }]);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/`);
    await page.locator('#h5-nav-settings:visible').click();
    await page.locator('.h5-settings-list').getByText('Changes by agent sessions').click();
    const list = page.locator('.h5-agent-changes');
    await list.waitFor();
    const goal = list.locator('li', { hasText: 'Daily goal' });
    assert.match(await goal.innerText(), /→ 7/);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'tcli-changes.png') });
    await goal.getByRole('button', { name: 'Undo' }).click();
    await page.locator('.h5-agent-changes li', { hasText: 'Undone' }).waitFor();
    assert.notEqual((await agent('/settings/learn.daily-goal')).value, 7);
    assert.deepEqual(errors, []);
    console.log('agent settings on the page: ok');
  } finally {
    if (browser) await browser.close();
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
