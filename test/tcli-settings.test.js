// `tcli settings`, `app`, `system`, `task` and `session new|open|rename|stop` ("tcli settings" in docs/design/agent-settings.md) against the real server.js with a
// temporary data folder and a signed-in page: each level with a terminal token, the person's answer, who cannot give it, the record and Undo, no secret in any
// answer, expiry of a request, and the CLI output.
const test = require('node:test');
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
const LOGIN = '/torin/hide/login';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The server's environment: nothing of the Claude or T-Agent session that runs the test, and every agent home in the temporary folder, so no file of the
// person's own settings or rules is read or written.
const ownEnv = temp => serverEnv({ HOME: temp, CLAUDE_CONFIG_DIR: path.join(temp, 'claude'), CODEX_HOME: path.join(temp, 'codex') },
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE|CODEX|TA_|T_AGENT_)/.test(name))));

async function startServer(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tcli-settings-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...ownEnv(temp), HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', SESSION_SECRET: 'tcli-settings-test-secret-'.repeat(3), T_AGENT_DATA_DIR: temp, T_AGENT_DB_PATH: path.join(temp, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`startup timed out: ${output}`)), 20000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => { output += chunk; const m = output.match(/Server running at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
  });
  const base = `http://127.0.0.1:${port}`;
  const request = async (route, { method, body, headers = {} } = {}) => {
    const response = await fetch(base + route, { method: method || (body === undefined ? 'GET' : 'POST'), redirect: 'manual', headers: { 'X-Requested-With': 'XMLHttpRequest', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, text, cookie: (/(?:^|[,\s])(connect\.sid=[^;]+)/.exec(response.headers.get('set-cookie') || '') || [])[1] };
  };
  const start = await request(`${LOGIN}/setup/start`, { body: {} });
  const confirm = await request(`${LOGIN}/setup/confirm`, { body: { code: totp(start.data.secret, Math.floor(Date.now() / 30000)) }, headers: { Cookie: start.cookie } });
  assert.equal(confirm.status, 200, confirm.text);
  const page = (route, options = {}) => request(route, { ...options, headers: { Cookie: confirm.cookie, ...options.headers } });

  // A task with its default terminal, and that terminal's hook token, as a terminal's environment holds them.
  const made = await page('/api/tasks', { body: { title: 'Agent task' } });
  assert.equal(made.status, 201, made.text);
  const taskId = made.data.id;
  const db = new Database(path.join(temp, 'db.sqlite'), { readonly: true });
  const secret = Buffer.from(db.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get().value, 'hex');
  db.close();
  let terminals = (await page(`/api/tasks/${taskId}/terminals`)).data;
  terminals = Array.isArray(terminals) ? terminals : terminals.terminals;
  if (!terminals.length) terminals = [(await page(`/api/tasks/${taskId}/terminals`, { body: { agent: 'claude' } })).data];
  const terminalId = terminals[0].terminal_id;
  const token = crypto.createHmac('sha256', secret).update(`${taskId}:${terminalId}`).digest('hex');
  const headers = { 'X-T-Agent-Task': String(taskId), 'X-T-Agent-Terminal': terminalId, 'X-T-Agent-Token': token };
  const agent = (route, options = {}) => request(`/api/tcli/agent${route}`, { ...options, headers });
  const env = { PATH: process.env.PATH, TA_HOOK_URL: `${base}/hook?task=${taskId}&terminal=${terminalId}`, TA_HOOK_TOKEN: token };
  const cli = (...args) => {
    const running = spawn(process.execPath, [path.join(root, 'scripts', 'tcli.js'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    running.stdout.on('data', chunk => { stdout += chunk; });
    running.stderr.on('data', chunk => { stderr += chunk; });
    const done = new Promise(resolve => running.on('close', code => resolve({ code, stdout, stderr })));
    return Object.assign(done, { child: running });
  };
  // The open request as a page sees it.
  const waiting = async () => {
    for (let i = 0; i < 100; i += 1) {
      const activity = await page('/api/tasks/terminal-activity?kinds=1');
      const found = (activity.data.setting_requests || [])[0];
      if (found) return found;
      await sleep(50);
    }
    throw new Error('no request appeared');
  };
  const answer = (id, value) => page(`/api/agent-changes/requests/${id}/answer`, { body: { answer: value } });
  return { base, request, page, agent, cli, waiting, answer, headers, taskId, terminalId, token, output: () => output };
}

test('settings and operations of an agent session, through the real server', { timeout: 90000 }, async t => {
  const server = await startServer(t);
  const { agent, page, request, cli, waiting, answer, headers, taskId, terminalId } = server;

  assert.equal((await agent('/settings/sessions.shared-rules')).data.value || '', '', 'the server has its own, empty Claude home');

  // Planted secrets, saved as the page saves them.
  const PLANTED = ['PLANTEDtranslate0001', 'PLANTEDspeech0002', 'PLANTEDdeepseek0003', 'PLANTEDglm0004', 'PLANTEDoss0005secret', 'PLANTEDbailian0006'];
  const saved = [
    await page('/api/translate/config', { method: 'PUT', body: { provider: 'deepseek', apiKey: PLANTED[0], enabled: true } }),
    await page('/api/speech/config', { method: 'PUT', body: { apiKey: PLANTED[1] } }),
    await page('/api/agent-backends/settings', { method: 'PUT', body: { backend: 'deepseek', api_key: PLANTED[2] } }),
    await page('/api/agent-backends/settings', { method: 'PUT', body: { backend: 'glm', api_key: PLANTED[3] } }),
    await page('/api/oss/config', { method: 'PUT', body: { provider: 'oss', enabled: true, region: 'oss-cn-beijing', bucket: 'planted-bucket', accessKeyId: 'LTAIplantedid0000', accessKeySecret: PLANTED[4] } }),
    await page('/api/learn/speech/bailian-key', { method: 'PUT', body: { api_key: PLANTED[5], workspace: 'ws-planted' } }),
  ];
  t.diagnostic(`secrets saved: ${saved.map(item => item.status).join(' ')}`);
  assert.ok(saved.filter(item => item.status === 200).length >= 4, saved.map(item => `${item.status} ${item.text.slice(0, 120)}`).join('\n'));

  // ---- read ----
  const list = await agent('/settings');
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.data.settings.filter(item => item.error).map(item => `${item.id} ${item.error}`), [], 'every setting can be read');
  const seen = [list.text];
  for (const item of list.data.settings) seen.push((await agent(`/settings/${item.id}`)).text);
  assert.equal((await agent('/settings/translation.api-key')).data.value, 'set');
  assert.equal((await agent('/settings/nothing.here')).status, 404);
  const filtered = await agent('/settings?q=usage%20time');
  assert.ok(filtered.data.settings.some(item => item.id === 'app.usage-time'));

  // ---- normal ----
  const off = await agent('/settings/app.usage-time', { body: { value: 'off' } });
  assert.equal(off.status, 200, off.text);
  assert.deepEqual([off.data.changed, off.data.old, off.data.value, off.data.undoable], [true, true, false, true]);
  const appsNow = await page('/api/apps');
  assert.equal(appsNow.data.apps.find(item => item.id === 'usage-time').on, false, 'the page sees the change');
  assert.equal((await agent('/settings/app.usage-time', { body: { value: 'off' } })).data.changed, false);
  const model = await agent('/settings/sessions.model', { body: { value: 'opus' } });
  assert.equal(model.status, 200, model.text);
  await agent('/settings/sessions.effort', { body: { value: 'high' } });
  assert.equal((await page('/api/agent-config')).data.defaults.claude.model, 'opus', 'the other defaults are kept');
  const bad = await agent('/settings/learn.daily-goal', { body: { value: PLANTED[0] } });
  assert.equal(bad.data.error, 'INVALID_VALUE');
  seen.push(bad.text);
  assert.equal((await agent('/settings/translation.enabled', { body: { value: 'off' } })).data.value, false);
  assert.equal((await page('/api/translate/config')).data.providers.deepseek.has_key ?? true, true, 'the key is kept');

  // ---- page only ----
  for (const id of ['security.password', 'translation.api-key', 'keys.deepseek', 'plugins.installed', 'security.cli-tokens', 'translation.endpoint']) {
    const refused = await agent(`/settings/${id}`, { body: { value: 'x' } });
    assert.deepEqual([refused.status, refused.data.error], [403, 'PAGE_ONLY'], id);
    assert.match(refused.data.message, /Settings/);
  }

  // ---- record and undo ----
  let history = (await agent('/history')).data.changes;
  const first = history.find(item => item.setting === 'app.usage-time');
  assert.deepEqual([first.result, first.old_text, first.new_text, first.undoable, first.terminal_id], ['applied', 'On', 'Off', true, terminalId]);
  assert.equal(first.old, undefined, 'the raw value stays on the server');
  const undone = await agent('/undo', { body: { id: first.id } });
  assert.equal(undone.data.value, true, undone.text);
  assert.equal((await agent('/undo', { body: { id: first.id } })).data.error, 'NOT_UNDOABLE');
  // Changed since: refused.
  const modelChange = (await agent('/history')).data.changes.find(item => item.setting === 'sessions.model');
  await page('/api/agent-config/defaults', { method: 'PUT', body: { tool: 'claude', values: { model: 'sonnet' } } });
  assert.equal((await agent('/undo', { body: { id: modelChange.id } })).data.error, 'CHANGED_SINCE');
  // The person undoes on the page.
  const goal = (await agent('/settings/learn.daily-goal', { body: { value: '7' } })).data;
  const pageUndo = await page(`/api/agent-changes/${goal.change_id}/undo`, { body: {} });
  assert.equal(pageUndo.status, 200, pageUndo.text);
  assert.equal(pageUndo.data.value, goal.old);
  assert.equal((await page('/api/agent-changes')).status, 200);

  // ---- confirm ----
  const asked = await agent('/settings/security.access-alerts', { body: { value: 'off' } });
  assert.equal(asked.status, 202, asked.text);
  const id = asked.data.request.id;
  assert.equal((await agent('/settings/security.access-alerts')).data.value, true, 'nothing changes before the answer');
  const card = await waiting();
  assert.deepEqual([card.id, card.kind, card.title, card.old_text, card.new_text, card.answers], [id, 'setting', 'Alert me about new devices', 'On', 'Off', ['deny', 'allow_once']]);
  // No token answers it: not the terminal's, not through the relay, the engine API or the browser approvals.
  for (const [route, extra] of [
    [`/api/agent-changes/requests/${id}/answer`, headers],
    [`/api/agent-changes/requests/${id}/answer`, { Authorization: `Bearer ${server.token}` }],
    [`/api/tcli/agent/requests/${id}/answer`, headers],
    [`/api/remote/v1/agent-changes/requests/${id}/answer`, headers],
    [`/api/remote/v1/browser-approvals/${id}/answer`, headers],
    [`/api/browser-approvals/${id}/answer`, headers],
    [`/api/device-settings/1/agent-changes/requests/${id}/answer`, headers],
  ]) {
    const tried = await request(route, { body: { answer: 'allow_once' }, headers: extra });
    assert.ok(tried.status >= 400 || tried.status === 302, `${route}: ${tried.status} ${tried.text.slice(0, 200)}`);
  }
  assert.equal((await page(`/api/browser-approvals/${id}/answer`, { body: { answer: 'allow_once' } })).status, 404);
  assert.equal((await agent(`/requests/${id}`)).data.state, 'waiting');
  assert.equal((await answer(id, 'allow_origin')).data.error, 'BAD_ANSWER');
  const allowed = await answer(id, 'allow_once');
  assert.equal(allowed.data.outcome, 'allowed', allowed.text);
  assert.equal((await agent(`/requests/${id}`)).data.state, 'applied');
  assert.equal((await page('/api/access/settings')).data.access_alerts, false);
  assert.equal((await answer(id, 'deny')).data.won, false);

  // Denied, and a value that changed while waiting.
  const second = (await agent('/settings/engines.commands', { body: { value: 'off' } })).data.request;
  assert.equal((await answer(second.id, 'deny')).data.outcome, 'denied');
  assert.equal((await agent(`/requests/${second.id}`)).data.state, 'denied');
  const third = (await agent('/settings/sessions.permission', { body: { value: 'bypassPermissions' } })).data.request;
  await page('/api/agent-config/defaults', { method: 'PUT', body: { tool: 'claude', values: { permission: 'plan' } } });
  assert.equal((await answer(third.id, 'allow_once')).data.outcome, 'stale');
  assert.equal((await agent('/settings/sessions.permission')).data.value, 'plan');
  history = (await agent('/history')).data.changes;
  assert.ok(history.some(item => item.result === 'denied') && history.some(item => item.result === 'stale'));

  // Too many at once, and cancel.
  const flip = async name => agent(`/settings/${name}`, { body: { value: (await agent(`/settings/${name}`)).data.value ? 'off' : 'on' } });
  const open = [];
  for (const name of ['engines.commands', 'engines.file-access', 'engines.accept-sign-in']) open.push((await flip(name)).data.request);
  const extra = await flip('engines.company-computer');
  assert.deepEqual([extra.status, extra.data.error], [429, 'TOO_MANY_REQUESTS'], extra.text);
  for (const item of open) assert.equal((await request(`/api/tcli/agent/requests/${item.id}`, { method: 'DELETE', headers })).data.state, 'cancelled');

  // ---- --engine ----
  const unknown = await agent('/settings?engine=K99');
  assert.equal(unknown.data.error, 'ENGINE_NOT_FOUND');

  // ---- operations ----
  const created = await agent('/tasks', { body: { title: 'From the agent' } });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.data.task.title, 'From the agent');
  assert.equal((await agent(`/tasks/${created.data.task.id}/rename`, { body: { title: 'Renamed' } })).data.result.title, 'Renamed');
  assert.equal((await agent('/tasks/Renamed/archive', { body: {} })).data.done, true, 'no running session: at once');
  assert.equal((await agent(`/tasks/${created.data.task.id}/restore`, { body: {} })).data.result.archived, false);
  assert.equal((await agent(`/sessions/rename`, { body: { target: `${taskId}:${terminalId}`, title: 'Main' } })).status, 200);
  // Move to another group, and the sessions of a task: a shell, so no model is started.
  const groups = (await page('/api/task-groups')).data;
  const current = (await page('/api/tasks')).data.find(item => item.id === created.data.task.id).status;
  const group = groups.find(item => item.key !== current);
  const moved = await agent(`/tasks/${created.data.task.id}/move`, { body: { group: group.name } });
  assert.equal(moved.data.result.status, group.key, moved.text);
  assert.equal((await agent(`/tasks/${created.data.task.id}/move`, { body: { group: 'nowhere' } })).data.error, 'TASK_GROUP_NOT_FOUND');
  const started = await agent('/sessions/new', { body: { task: String(created.data.task.id), shell: true, title: 'A shell' } });
  assert.equal(started.status, 200, started.text);
  const shell = started.data.session.target;
  assert.equal((await agent('/sessions/rename', { body: { target: shell, title: 'Renamed shell' } })).data.done, true);
  assert.equal((await agent('/sessions/open', { body: { target: shell } })).data.already, true, 'it runs already');
  const stop = await agent('/sessions/stop', { body: { target: shell } });
  assert.equal(stop.status, 202, 'a running session asks: ' + stop.text);
  assert.equal((await answer(stop.data.request.id, 'allow_once')).data.outcome, 'allowed');
  assert.equal((await agent(`/requests/${stop.data.request.id}`)).data.state, 'applied');
  const reopened = await agent('/sessions/open', { body: { target: shell } });
  const stillThere = reopened.status === 200;
  assert.ok(stillThere ? reopened.data.done === true : reopened.data.error === 'SESSION_NOT_FOUND', reopened.text);
  t.diagnostic(`after stop, open answers: ${reopened.text.slice(0, 160)}`);
  if (stillThere) {
    const again = (await agent('/sessions/stop', { body: { target: shell } })).data.request;
    assert.equal((await answer(again.id, 'allow_once')).data.outcome, 'allowed');
  }
  assert.equal((await agent('/sessions/stop', { body: { target: '999999:none' } })).status, 404);
  // The view of a Claude session: only terminal or chat, never the caller's own session, and a shell has one view. No model is started.
  assert.equal((await agent('/sessions/view', { body: { target: shell, ui: 'both' } })).data.error, 'INVALID_SESSION_UI');
  assert.equal((await agent('/sessions/view', { body: { target: `${taskId}:${terminalId}`, ui: 'chat' } })).data.error, 'SESSION_SELF');
  const notClaude = await agent('/sessions/view', { body: { target: stillThere ? shell : `${taskId}:${terminalId}`, ui: 'chat' } });
  assert.ok(['CHAT_SWITCH_UNSUPPORTED', 'SESSION_SELF'].includes(notClaude.data.error), notClaude.text);
  const usage = await cli('session', 'view', shell);
  assert.equal(usage.code !== 0 && /tcli session view <task>:<terminal> terminal\|chat/.test(usage.stderr), true, usage.stderr);
  const viewRefused = await cli('session', 'view', shell, 'chat');
  assert.notEqual(viewRefused.code, 0, viewRefused.stdout);
  assert.equal((await agent('/system')).status, 200);
  const restart = await agent('/system/restart', { body: {} });
  assert.equal(restart.status, 202, restart.text);
  assert.equal((await answer(restart.data.request.id, 'deny')).data.outcome, 'denied');
  assert.equal((await agent('/apps')).data.apps.length > 3, true);

  // ---- the CLI ----
  const got = await cli('settings', 'get', 'app.usage-time');
  assert.deepEqual([got.code, got.stdout], [0, 'app.usage-time = on\n'], got.stderr);
  const set = await cli('app', 'off', 'usage-time');
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /app\.usage-time: on -> off\nUndo: tcli settings undo ch_/);
  assert.match((await cli('settings', 'history', '--limit', '1')).stdout, /app\.usage-time: On -> Off {2}\(can be undone\)/);
  assert.equal((await cli('settings', 'undo')).code, 0);
  const listed = await cli('settings', 'list', '--q', 'translation');
  assert.match(listed.stdout, /translation\.api-key = set {2}\(page\)/);
  seen.push(listed.stdout, (await cli('settings', 'list', '--json')).stdout, (await cli('settings', 'history', '--json', '--limit', '200')).stdout);
  const refused = await cli('settings', 'set', 'security.password', 'x');
  assert.equal(refused.code, 6, refused.stderr);
  assert.match(refused.stderr, /changed on the page only: Settings, Account and security \(PAGE_ONLY\)/);
  const engineCommands = (await agent('/settings/engines.commands')).data.value ? 'off' : 'on';
  const running = cli('settings', 'set', 'engines.commands', engineCommands);
  const pending = await waiting();
  await answer(pending.id, 'deny');
  const denied = await running;
  assert.equal(denied.code, 6, denied.stderr);
  assert.match(denied.stderr, /Waiting for the user[\s\S]*The user denied it/);
  const timed = await cli('settings', 'set', 'engines.commands', engineCommands, '--wait', '1');
  assert.equal(timed.code, 5, timed.stderr);
  assert.match((await cli('task', 'list')).stdout, /Agent task/);

  // ---- tcli task link: the session's own task, then another one; recorded, no confirmation ----
  assert.equal((await cli('task', 'link', 'list')).stdout.trim(), 'No links');
  const addedLink = await cli('task', 'link', 'add', 'https://github.com/o/r/pull/5');
  assert.equal(addedLink.code, 0, addedLink.stderr);
  assert.match(addedLink.stdout, /^Added \d+  PR #5  https:\/\/github\.com\/o\/r\/pull\/5  \((claude|agent)\)/);
  assert.equal((await cli('task', 'link', 'add', 'https://example.com/staging', '--name', 'Staging')).code, 0);
  const linkList = JSON.parse((await cli('task', 'link', 'list', '--json')).stdout);
  assert.equal(linkList.task.id, taskId);
  assert.deepEqual(linkList.links.map(link => link.name), ['PR #5', 'Staging']);
  assert.equal((await page('/api/tasks')).data.find(item => item.id === taskId).links.length, 2, 'the page sees them');
  // edit and move: one link changes, the old and the new value are said.
  const [prLink, staging] = linkList.links;
  const edited = await cli('task', 'link', 'edit', 'staging', '--url', 'https://example.com/live', '--name', 'Live');
  assert.equal(edited.code, 0, edited.stderr);
  assert.match(edited.stdout, /^Edited \d+  Live  https:\/\/example\.com\/live/);
  assert.match(edited.stdout, /url: https:\/\/example\.com\/staging -> https:\/\/example\.com\/live\n  name: Staging -> Live/);
  const renamed = JSON.parse((await cli('task', 'link', 'edit', String(staging.id), '--name', '', '--json')).stdout);
  assert.deepEqual([renamed.result.link.id, renamed.result.link.name, renamed.result.link.added_by], [staging.id, 'example.com \u00b7 live', staging.added_by]);
  assert.equal((await cli('task', 'link', 'edit', String(staging.id), '--name', 'Staging')).code, 0);
  assert.equal((await cli('task', 'link', 'edit', 'staging')).code, 1, 'nothing to change');
  assert.notEqual((await cli('task', 'link', 'edit', 'staging', '--url', 'ftp://example.com')).code, 0);
  assert.equal((await cli('task', 'link', 'edit', 'nothing', '--name', 'x')).code, 3);
  const movedLink = await cli('task', 'link', 'move', 'Staging', '1');
  assert.equal(movedLink.code, 0, movedLink.stderr);
  assert.match(movedLink.stdout, /^Moved \d+  Staging.*\n  position: 2 -> 1/);
  assert.match((await cli('task', 'link', 'move', 'Staging', '99')).stdout, /position: 1 -> 2/);
  for (const bad of ['0', 'x', '-1', '1.5']) assert.equal((await cli('task', 'link', 'move', 'Staging', bad)).code, 1, bad);
  assert.deepEqual(JSON.parse((await cli('task', 'link', 'list', '--json')).stdout).links.map(link => link.id), [prLink.id, staging.id]);
  assert.match((await cli('task', 'link', 'rm', 'staging')).stdout, /^Removed \d+  Staging/);
  assert.match((await cli('task', 'link', 'rm', 'https://github.com/o/r/pull/5')).stdout, /^Removed/);
  assert.equal((await cli('task', 'link', 'add', 'ftp://example.com')).code !== 0, true);
  assert.equal((await cli('task', 'link', 'rm', 'nothing')).code, 3);
  const another = (await agent('/tasks', { body: { title: 'Another task' } })).data.task;
  assert.equal((await cli('task', 'link', 'add', 'https://example.com/x', '--task', 'Another task')).code, 0);
  assert.match((await cli('task', 'link', 'list', '--task', String(another.id))).stdout, /example\.com/);
  assert.equal((await cli('task', 'link', 'edit', 'https://example.com/x', '--name', 'Other', '--task', 'Another task')).code, 0);
  assert.match((await cli('task', 'link', 'list', '--task', String(another.id))).stdout, /Other  https:\/\/example\.com\/x/);
  assert.equal((await cli('task', 'link', 'list')).stdout.trim(), 'No links', 'the own task is not changed by that');
  assert.equal((await cli('task', 'link', 'bogus')).code, 1);
  const recorded = (await agent('/history')).data.changes.filter(item => /link/.test(item.title || ''));
  assert.ok(recorded.some(item => item.title === 'Add a link to a task' && item.result === 'applied'));
  assert.ok(recorded.some(item => item.title === 'Remove a link from a task'));
  assert.ok(recorded.some(item => item.title === 'Edit a link of a task' && item.result === 'applied'));
  assert.ok(recorded.some(item => item.title === 'Move a link of a task' && item.result === 'applied'));
  assert.match((await cli('system', 'status')).stdout, /^Version /m);

  // No planted secret anywhere: answers, errors, history, the log.
  seen.push((await agent('/history?limit=200')).text, (await page('/api/agent-changes?limit=200')).text, server.output());
  const everything = seen.join('\n');
  for (const value of PLANTED) assert.ok(!everything.includes(value), `a secret shows: ${value}`);
});
