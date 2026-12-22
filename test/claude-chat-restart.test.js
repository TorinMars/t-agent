// Claude chat sessions across a restart of the service ("Restart and update" in docs/design/claude-chat.md): what a turn leaves behind, what the next
// start does with it, and what holds "Update all". The Agent SDK is a scripted stand-in: no program is started. Temporary data folder and agent homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-restart-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_CLAUDE_BIN']) delete process.env[name];
require('../test-support/agent-homes').useTemporaryAgentHomes();

const db = require('../db');
const terminal = require('../routes/terminal');
const engineTasks = require('../services/engine-tasks');
const { createClaudeChatHost } = require('../services/claude-chat');
const { createFakeSdk } = require('../test-support/fake-claude-sdk');
const { idleBlockers } = require('../lib/update-idle');
const { CONTINUE_TEXT } = require('../lib/terminal-restore');

const sdk = createFakeSdk();
const host = createClaudeChatHost({ adapter: terminal.chatAdapter, loadSdk: sdk.loadSdk, log: { warn() {} } });
terminal.setChatHost(host);
terminal.setForgetTimer({ setTimer: run => { setImmediate(run); return null; } });
const alive = setInterval(() => {}, 1000);
test.after(() => { clearInterval(alive); terminal.shutdownTerminals(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, what) {
  for (let i = 0; i < 300; i += 1) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(`${what} did not happen`);
}
const turns = () => JSON.parse(db.prepare("SELECT value FROM system_state WHERE key = 'live_turns_v1'").get()?.value || '{}');
const blockers = () => idleBlockers({ terminals: terminal.updateIdleTerminals(), inputs: [] }, { quietMs: 0, now: Date.now() }).map(item => item.code);

const task = engineTasks.createTask('owner', { title: 'Restart' });
const chat = () => terminal.createTerminal(task.id, { agent: 'claude', ui: 'chat' }).terminal_id;
const conversation = id => db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(id).agent_session_id;
function transcript(id) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(task.work_dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${conversation(id)}.jsonl`), `${JSON.stringify({ uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: 'hi' }, cwd: task.work_dir })}\n`);
}

test('a turn cut off by a restart is continued as a message, a question is reported, and the session says why it stopped', async () => {
  const working = chat();
  const asking = chat();
  const gone = chat();
  for (const id of [working, asking]) transcript(id);
  const now = Date.now();
  db.prepare("INSERT INTO system_state (key, value) VALUES ('live_turns_v1', ?)").run(JSON.stringify({
    [`${task.id}:${working}`]: { state: 'running', at: now - 1000 },
    [`${task.id}:${asking}`]: { state: 'waiting', at: now - 1000 },
    [`${task.id}:${gone}`]: { state: 'running', at: now - 1000 },
  }));
  terminal.controlSession(task.id, 'delete', gone);
  const summary = terminal.restoreSessions({ enabled: true, intervalMs: 0, log() {} });
  assert.equal(host.snapshot(task.id, asking).state, 'stopped');
  assert.equal(host.snapshot(task.id, asking).error.code, 'CHAT_REQUEST_LOST');
  assert.equal(host.snapshot(task.id, working).error.code, 'CHAT_RESTARTED');
  await summary.chats;
  await until(() => sdk.queries.length === 1 && sdk.last().received.length === 1, 'the continue prompt');
  assert.equal(sdk.last().received[0].message.content, CONTINUE_TEXT);
  assert.equal(sdk.last().options.resume, conversation(working));
  assert.equal(host.snapshot(task.id, asking).pending.length, 0, 'the request does not come back');
  await tick();
  const view = terminal.restartReportView();
  assert.deepEqual([view.interrupted, view.continued, view.waiting], [2, 1, 1]);
});

test('a chat turn holds "Update all", is timed, and is remembered until it ends', async () => {
  const id = chat();
  host.submit(task.id, id, { id: 'a', text: 'work' });
  assert.ok(blockers().includes('terminal_running'), 'a start that has not answered yet');
  await until(() => sdk.last().received.length && sdk.last().sessionId === conversation(id), 'the process');
  const query = sdk.last();
  query.init();
  query.state('running');
  await until(() => turns()[`${task.id}:${id}`] || terminal.clockSnapshot().some(item => item.terminal_id === id), 'the turn');
  assert.ok(terminal.clockSnapshot().some(item => item.terminal_id === id && item.state === 'running' && item.agent === 'claude'), 'the usage time clock counts it');
  assert.ok([...terminal.runningAgents()].includes('claude'));
  const asked = query.ask('Bash', { command: 'x' });
  await until(() => host.snapshot(task.id, id).pending.length === 1, 'the request');
  assert.ok(blockers().includes('terminal_running'), 'a waiting request');
  host.answer(task.id, id, host.snapshot(task.id, id).pending[0].id, { decision: 'allow' });
  await asked;
  query.result();
  query.state('idle');
  await until(() => host.snapshot(task.id, id).state === 'idle' && !turns()[`${task.id}:${id}`], 'the end of the turn');
  assert.ok(!terminal.clockSnapshot().some(item => item.terminal_id === id));

  // A turn that runs when the service stops stays remembered.
  host.submit(task.id, id, { id: 'b', text: 'more' });
  query.state('running');
  await until(() => query.received.length === 2, 'the second turn');
  terminal.markStopping();
  terminal.shutdownTerminals();
  assert.equal(turns()[`${task.id}:${id}`].state, 'running');
});
