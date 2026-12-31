// The production wiring of Claude chat sessions: what every other test replaces (the SDK loader, the adapter, the timers, the process limit, the
// transcript's home, the root spawn, the T-Attention reporter), left at its default here. The real SDK package is only imported or read: no query is
// made and no Claude program is started. Temporary data folder and agent homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-wiring-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_CLAUDE_BIN']) delete process.env[name];
require('../test-support/agent-homes').useTemporaryAgentHomes();

const db = require('../db');
const terminal = require('../routes/terminal');
const engineTasks = require('../services/engine-tasks');
const claudeSdk = require('../lib/claude-sdk');
const chat = require('../services/claude-chat');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');

const HOST_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'services', 'claude-chat.js'), 'utf8');
const SDK_DIR = path.dirname(require.resolve('@anthropic-ai/claude-agent-sdk'));
const task = engineTasks.createTask('owner', { title: 'Wiring' });
const newChat = () => terminal.createTerminal(task.id, { agent: 'claude', ui: 'chat' }).terminal_id;
test.after(() => { terminal.shutdownTerminals(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });

async function until(check, what) {
  for (let i = 0; i < 300; i += 1) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(`${what} did not happen`);
}
// The server's own host, with only the SDK module replaced (as the real check's --fake does).
async function withFakeModule(run) {
  const sdk = createFakeSdk();
  const real = claudeSdk.loadSdk;
  claudeSdk.loadSdk = sdk.loadSdk;
  try { await run(sdk); } finally { claudeSdk.loadSdk = real; }
}

test('the default loader gives the installed SDK, with what the host calls', async () => {
  const sdk = await claudeSdk.loadSdk();
  assert.equal(typeof sdk.query, 'function');
  assert.equal(typeof sdk.renameSession, 'function');
  assert.match(HOST_SOURCE, /loadSdk = \(\) => claudeSdk\.loadSdk\(\)/);
});

test('every option the host gives the SDK is one the installed SDK declares', async () => {
  const types = fs.readFileSync(path.join(SDK_DIR, 'sdk.d.ts'), 'utf8');
  await withFakeModule(async sdk => {
    const host = chat.createClaudeChatHost({ adapter: {
      ...terminal.chatAdapter,
      prepare: (taskId, id) => ({ ...terminal.chatAdapter.prepare(taskId, id), runAs: { uid: 1, gid: 1 }, mcpServers: { a: { command: 'x' } }, settings: { hooks: {} }, name: 'n', model: 'm', effort: 'low', permissionMode: 'default', allowDangerouslySkipPermissions: true, executable: '/nothing' }),
    } });
    host.submit(task.id, newChat(), { id: 'a', text: 'hi' });
    await until(() => sdk.queries.length, 'the query');
    const { options } = sdk.last();
    assert.deepEqual([options.settingsDelivery, options.mcpServersDelivery], ['initialize', 'initialize']);
    for (const name of Object.keys(options)) assert.match(types, new RegExp(`^ {4}${name}\\??[:(]`, 'm'), `${name} is not an option of the installed SDK`);
    host.dispose();
  });
});

test('an older program gets its settings and tools as flags; the version is read from the program', async () => {
  const install = (name, version) => {
    const dir = path.join(root, name, 'node_modules', '@anthropic-ai', 'claude-code');
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', version }));
    fs.writeFileSync(path.join(dir, 'bin', 'claude'), '');
    return path.join(dir, 'bin', 'claude');
  };
  const native = path.join(root, 'claude', 'versions', '2.1.200');
  fs.mkdirSync(path.dirname(native), { recursive: true });
  fs.writeFileSync(native, '');
  assert.equal(await claudeSdk.programVersion(native), '2.1.200');
  const bundle = path.join(root, 'claude', 'versions', 'bundles', '2.1.201@abc.def', 'claude.app', 'Contents', 'MacOS', 'claude');
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, '');
  assert.equal(await claudeSdk.programVersion(bundle), '2.1.201');
  assert.equal(await claudeSdk.programVersion('/nothing'), '');
  for (const [executable, settings, mcp] of [[install('old', '2.1.325'), 'argv', 'argv'], [install('middle', '2.1.326'), 'argv', 'initialize'], [install('new', '2.1.355'), 'initialize', 'initialize']]) {
    await withFakeModule(async sdk => {
      const host = chat.createClaudeChatHost({ adapter: { ...terminal.chatAdapter, prepare: (taskId, id) => ({ ...terminal.chatAdapter.prepare(taskId, id), executable, settings: {}, mcpServers: {} }) } });
      host.submit(task.id, newChat(), { id: 'a', text: 'hi' });
      await until(() => sdk.queries.length, 'the query');
      assert.deepEqual([sdk.last().options.settingsDelivery, sdk.last().options.mcpServersDelivery], [settings, mcp], executable);
      host.dispose();
    });
  }
});

test("the default store keeps waiting messages in the data folder, and the server's switch is made with its internals", async () => {
  const id = newChat();
  terminal.chatAdapter.saveQueue(task.id, id, [{ id: 'q', source: 'page', priority: 'next', text: 't', images: [{ media_type: 'image/png', data: 'aGk=' }], files: [] }]);
  assert.ok(fs.readdirSync(path.join(process.env.T_AGENT_DATA_DIR, 'chat-queue')).length);
  assert.equal(terminal.chatAdapter.loadQueue(task.id, id)[0].images[0].data, 'aGk=');
  terminal.chatAdapter.saveQueue(task.id, id, []);
  assert.equal(fs.readdirSync(path.join(process.env.T_AGENT_DATA_DIR, 'chat-queue')).length, 0);
  assert.equal(path.basename(terminal.chatAdapter.claudeHome()), path.basename(process.env.CLAUDE_CONFIG_DIR));
  assert.deepEqual(await terminal.switchSessionUi(task.id, id, { ui: 'chat' }), { terminal_id: id, ui: 'chat', changed: false, dropped: 0 });
});

test('the server adapter has everything the host asks of it', () => {
  const used = [...new Set([...HOST_SOURCE.matchAll(/\badapter\.(\w+)/g)].map(match => match[1]))];
  assert.ok(used.length > 8, used.join());
  for (const name of used) assert.equal(typeof terminal.chatAdapter[name], 'function', `chatAdapter.${name}`);
});

test("the server's own host: its adapter, process limit, timers and the transcript of the session's home", async () => {
  const id = newChat();
  const host = terminal.chats();
  await withFakeModule(async sdk => {
    assert.equal(host.snapshot(task.id, id).state, 'none');
    const sessionId = host.snapshot(task.id, id).session_id;
    const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(task.work_dir).replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: 'from the home' }, cwd: task.work_dir })}\n`);
    assert.equal((await host.history(task.id, id, {})).messages[0].message.content, 'from the home');
    host.submit(task.id, id, { id: 'a', text: 'hi' });
    await until(() => sdk.queries.length, 'the query');
    assert.equal(sdk.last().options.env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR);
    assert.equal(sdk.last().options.resume, sessionId);
    host.stop(task.id, id);
    assert.equal(sdk.last().closed, true);
  });
});

test("the steward's chat session starts with its allow rules; another session, or a steward of another engine, does not", async () => {
  const rules = require('../lib/steward-rules');
  const own = newChat();
  const other = newChat();
  const instance = require('../services/engine-identity').getEngineIdentity().engine_id;
  const store = at => db.prepare("INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES ('attention_steward_v1', ?, CURRENT_TIMESTAMP)")
    .run(JSON.stringify({ session: { instance: at, task: task.id, terminal: own }, enabled: false, at: 1, by: at }));
  // With a hook endpoint the launch has settings of its own (the activity hooks), which the rules join.
  terminal.setHookEndpoint('http://127.0.0.1:4567/hooks/terminal-activity');
  const before = terminal.chatAdapter.prepare(task.id, own).settings;
  assert.ok(before.hooks);
  const asked = before.permissions?.allow || [];
  try {
    store(instance);
    const settings = terminal.chatAdapter.prepare(task.id, own).settings;
    assert.deepEqual(settings.permissions.allow, [...asked, ...rules.allowRules()]);
    assert.deepEqual(settings.hooks, before.hooks);
    assert.deepEqual(terminal.chatAdapter.prepare(task.id, other).settings?.permissions?.allow || [], asked);
    await withFakeModule(async sdk => {
      const host = chat.createClaudeChatHost({ adapter: terminal.chatAdapter });
      host.submit(task.id, own, { id: 'a', text: 'hi' });
      await until(() => sdk.queries.length, 'the query');
      assert.deepEqual(sdk.last().options.settings.permissions.allow, [...asked, ...rules.allowRules()]);
      host.dispose();
    });
    store('another-engine');
    assert.deepEqual(terminal.chatAdapter.prepare(task.id, own).settings?.permissions?.allow || [], asked);
  } finally {
    db.prepare("DELETE FROM system_state WHERE key = 'attention_steward_v1'").run();
    terminal.setHookEndpoint(null);
  }
});

test('the default spawn of a root service starts the given command with the three pipes', async () => {
  if (process.platform === 'win32') return;
  await withFakeModule(async sdk => {
    const host = chat.createClaudeChatHost({ adapter: { ...terminal.chatAdapter, prepare: (taskId, id) => ({ ...terminal.chatAdapter.prepare(taskId, id), runAs: { uid: process.getuid(), gid: process.getgid() } }) } });
    host.submit(task.id, newChat(), { id: 'a', text: 'hi' });
    await until(() => sdk.queries.length, 'the query');
    const child = sdk.last().options.spawnClaudeCodeProcess({ command: process.execPath, args: ['-e', 'process.stdout.write("ran")'], cwd: root, env: {} });
    let out = '';
    child.stdout.on('data', data => { out += data; });
    await new Promise(resolve => child.on('close', resolve));
    assert.equal(out, 'ran');
    assert.ok(child.stdin && child.stderr);
    host.dispose();
  });
});

test('the default T-Attention reporter reaches the service of this computer', async () => {
  const warnings = [];
  const service = require('../services/attention').defaultService();
  assert.equal(typeof service.getByRef, 'function');
  assert.equal(typeof require('../services/attention-main').getAttentionMain, 'function');
  const report = chat.createAttentionReporter({ log: { warn: line => warnings.push(line) } });
  await report({ sessionId: 'no-such-session', state: 'waiting', request: { kind: 'permission', tool_name: 'Bash', input: {} } });
  assert.deepEqual(warnings, []);
});

test('the activity feed of the server lists a chat a page opened as live, and its background work at once', async () => {
  await withFakeModule(async sdk => {
    const host = chat.createClaudeChatHost({ adapter: terminal.chatAdapter });
    terminal.setChatHost(host);
    try {
      const id = newChat();
      const live = () => (terminal.activityExtra([task.id]).live || {})[task.id] || [];
      assert.ok(!live().includes(id));
      const stream = host.subscribe(task.id, id, 0, () => {});
      assert.ok(live().includes(id), 'open in a page, no process yet');
      assert.ok(!terminal.liveTerminalIds(task.id).includes(id), 'nothing has the folder open');
      stream.unsubscribe();
      assert.ok(live().includes(id), 'the page left its stream: the chat stays open');
      host.stop(task.id, id);
      assert.ok(!live().includes(id), 'closed');
      host.submit(task.id, id, { id: 'a', text: 'hi' });
      await until(() => sdk.queries.length, 'the query');
      sdk.last().emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash' }] });
      await until(() => host.sessions().some(item => item.background), 'the background task');
      assert.equal(terminal.subagentSnapshot([task.id])[task.id][id], 1, 'the polled answer says it too');
    } finally {
      host.dispose();
      terminal.setChatHost(null);
    }
  });
});
