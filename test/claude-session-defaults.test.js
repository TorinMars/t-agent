// "Defaults for new Claude sessions" in docs/design/agent-backends.md: the saved model, thinking effort and approval level are the flags a NEW Claude session is
// started with, and only it. Pure rules (lib/claude-session-defaults.js), the validation and sync of the saved values (services/agent-config.js), the commands of
// routes/terminal.js, and real shells with a FAKE `claude` that saves its arguments (no real CLI, no model, no provider call).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-session-defaults-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const argsDir = path.join(root, 'args');
for (const folder of [home, bin, argsDir]) fs.mkdirSync(folder);
process.env.HOME = home;
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR']) delete process.env[name];
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
printf '%s\\n' "$@" > '${argsDir}'/claude-$$.txt
echo "FAKE-ARGFILE=claude-$$.txt"
echo "FAKE-CLAUDE-END"
sleep 60
`, { mode: 0o755 });
for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
process.env.PATH = `${bin}:${process.env.PATH}`;

const defaults = require('../lib/claude-session-defaults');
const agentConfig = require('../services/agent-config');
const db = require('../db');
const tasks = require('../services/engine-tasks');
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);
// The stand-in of services/agent-backends.js: a key for DeepSeek.
require('../services/agent-backends').createAgentBackends = () => ({ resolve: (owner, backend) => (backend === 'deepseek' ? { keySource: 'own', apiKey: 'sk-test-session-defaults', region: '', claudeModel: '', claudeSmallModel: '' } : null) });
const terminal = require('../routes/terminal');
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');
const store = agentConfig.createAgentConfigStore(db);

class Socket extends EventEmitter {
  readyState = 1;
  output = '';
  send(data) {
    if (Buffer.isBuffer(data)) { const message = JSON.parse(data.toString()); if (message.type === 'history' && typeof message.data === 'string') this.output += message.data; return; }
    this.output += data;
  }
  close() { this.readyState = 3; this.emit('close'); }
}
const until = async (check, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise(resolve => setTimeout(resolve, 25)); }
  return check();
};
// Starts the shell of a terminal and answers the arguments the fake `claude` got, one per item.
async function argumentsOf(taskId, id) {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=page-${id}&proto=2` }, { login: 'owner' });
  assert.ok(await until(() => ws.output.includes('FAKE-CLAUDE-END')), `the fake claude ran: ${ws.output.slice(-300)}`);
  const file = ws.output.match(/FAKE-ARGFILE=(.*)/)[1].trim();
  return fs.readFileSync(path.join(argsDir, file), 'utf8').split('\n').slice(0, -1);
}
const task = title => tasks.createTask('owner', { title });
const HOOK = ' --settings "$TA_CLAUDE_SETTINGS"'; // the session hook, added to every command while the hook endpoint is known
const claudeFolder = made => path.join(home, '.config', 't-agent', 'claude', 'projects', made.work_dir.replace(/[^A-Za-z0-9]/g, '-'));

test.after(() => {
  terminal.shutdownTerminals();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('sessionFlags: only valid values become flags, in a fixed order; no value passes nothing', () => {
  assert.equal(defaults.sessionFlags({}), '');
  assert.equal(defaults.sessionFlags(null), '');
  assert.equal(defaults.sessionFlags({ model: '', effort: '', permission: '' }), '');
  assert.equal(defaults.sessionFlags({ permission: 'default' }), '', '`default` is no value');
  assert.equal(defaults.sessionFlags({ permission: 'plan', effort: 'high', model: 'opus' }), ' --model opus --effort high --permission-mode plan');
  assert.equal(defaults.sessionFlags({ model: 'claude-opus-4-5-20251101' }), ' --model claude-opus-4-5-20251101');
  assert.equal(defaults.sessionFlags({ model: 'sonnet[1m]' }), " --model 'sonnet[1m]'", 'a glob character is quoted for the shell');
  for (const effort of defaults.EFFORTS) assert.equal(defaults.sessionFlags({ effort }), ` --effort ${effort}`);
  for (const permission of defaults.PERMISSIONS) assert.equal(defaults.sessionFlags({ permission }), ` --permission-mode ${permission}`);
});

test('sessionFlags: a value that could reach the shell is dropped, never typed', () => {
  for (const model of ['opus; rm -rf ~', 'a b', '$(id)', '`id`', 'x\ny', "it's", '-rf', 'a'.repeat(81)]) assert.equal(defaults.sessionFlags({ model }), '', model);
  assert.equal(defaults.sessionFlags({ effort: 'high; id', permission: 'plan && id' }), '');
  assert.equal(defaults.sessionFlags({ effort: 'HIGH', permission: 'bypass' }), '');
  assert.equal(defaults.sessionFlags({ model: 42, effort: ['high'], permission: {} }), '');
});

test('sessionFlags: a provider backend chooses its own model and thinking; the approval level still applies', () => {
  const all = { model: 'opus', effort: 'max', permission: 'acceptEdits' };
  assert.equal(defaults.sessionFlags(all, { backend: 'deepseek' }), ' --permission-mode acceptEdits');
  assert.equal(defaults.sessionFlags(all, { backend: 'glm' }), ' --permission-mode acceptEdits');
  assert.equal(defaults.sessionFlags(all, { backend: null }), ' --model opus --effort max --permission-mode acceptEdits');
  assert.equal(defaults.sessionFlags({ model: 'opus', effort: 'low' }, { backend: 'glm' }), '');
});

test('the saved defaults are validated: new levels in, strange names out; the other saved keys stay', () => {
  assert.deepEqual(agentConfig.cleanValues('claude', { model: ' opus ', effort: 'max', permission: 'dontAsk' }), { model: 'opus', effort: 'max', permission: 'dontAsk' });
  assert.deepEqual(agentConfig.cleanValues('claude', { model: '', effort: '', permission: '' }), { model: '', effort: '', permission: '' });
  const refused = (values, text) => assert.throws(() => agentConfig.cleanValues('claude', values), error => error.code === 'INVALID_VALUE' && text.test(error.userMessage), JSON.stringify(values));
  refused({ effort: 'extreme' }, /not one of the allowed values/);
  refused({ permission: 'bypass' }, /not one of the allowed values/);
  for (const model of ['opus; id', 'two words', '$(id)', 'x'.repeat(81)]) refused({ model }, /not a valid name/);
});

test('a push never writes the one-session effort max into settings.json, and still writes the rest', () => {
  const place = fs.mkdtempSync(path.join(root, 'push-'));
  const service = agentConfig.createAgentConfig({ env: {}, home: place });
  const result = service.apply('claude', { effort: 'max', permission: 'dontAsk', model: 'opus' });
  assert.deepEqual(result.changed.sort(), ['model', 'permission']);
  const settings = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  assert.equal(settings.effortLevel, undefined);
  assert.equal(settings.permissions.defaultMode, 'dontAsk');
  assert.deepEqual(service.apply('claude', { effort: 'high' }).changed, ['effort']);
});

test('the defaults travel with the settings sync as before, with the new levels', () => {
  const exported = (agentConfig.exportForSync({ db }, 'sync-owner'));
  assert.equal(exported, null, 'nothing saved: no shared value');
  agentConfig.importFromSync({ db }, 'sync-owner', { claude: { model: 'sonnet', effort: 'max', permission: 'plan' } });
  assert.deepEqual(agentConfig.exportForSync({ db }, 'sync-owner'), { claude: { model: 'sonnet', effort: 'max', permission: 'plan' } });
  assert.deepEqual(agentConfig.newSessionFlags(db, 'sync-owner'), ' --model sonnet --effort max --permission-mode plan');
  assert.throws(() => agentConfig.importFromSync({ db }, 'sync-owner', { claude: { effort: 'extreme' } }), /INVALID_SYNC_VALUE/);
  agentConfig.importFromSync({ db }, 'sync-owner', null);
  assert.equal(agentConfig.newSessionFlags(db, 'sync-owner'), '');
});

test('newSessionFlags reads the owner\'s own defaults and drops a value that went bad in storage', () => {
  store.setDefaults('flags-a', 'claude', { model: 'opus', effort: 'low' });
  store.setDefaults('flags-b', 'claude', { permission: 'plan' });
  assert.equal(agentConfig.newSessionFlags(db, 'flags-a'), ' --model opus --effort low');
  assert.equal(agentConfig.newSessionFlags(db, 'flags-b'), ' --permission-mode plan');
  assert.equal(agentConfig.newSessionFlags(db, 'nobody'), '');
  db.prepare('UPDATE system_state SET value = ? WHERE key = ?').run(JSON.stringify({ defaults: { claude: { model: 'x; id', effort: 'high' } } }), 'agent-config:flags-a');
  assert.equal(agentConfig.newSessionFlags(db, 'flags-a'), ' --effort high');
});

test('a new Claude session is typed with the defaults; a resume, a started session and a plain terminal never get them', async () => {
  store.setDefaults('owner', 'claude', { model: 'opus', effort: 'xhigh', permission: 'acceptEdits' });
  const made = task('defaults new');
  const fresh = terminal.createTerminal(made.id, { agent: 'claude' });
  const id = db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(fresh.terminal_id).agent_session_id;
  // Not started yet (a restart before the first start): the same new session, with the defaults.
  assert.equal(terminal.reopenCommand(made.id, fresh.terminal_id, made.work_dir), `claude --session-id ${id} --model opus --effort xhigh --permission-mode acceptEdits${HOOK}`);
  const args = await argumentsOf(made.id, fresh.terminal_id);
  assert.deepEqual(args.slice(0, 8), ['--session-id', id, '--model', 'opus', '--effort', 'xhigh', '--permission-mode', 'acceptEdits']);
  assert.ok(args.includes('--settings'), 'T-Agent\'s own flags follow');

  // The transcript exists now: the terminal comes back as a resume, without the defaults, even though they are still saved.
  fs.mkdirSync(claudeFolder(made), { recursive: true });
  fs.writeFileSync(path.join(claudeFolder(made), `${id}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
  assert.equal(terminal.reopenCommand(made.id, fresh.terminal_id, made.work_dir), `claude --resume ${id}${HOOK}`);

  // A resume made from the Recent list.
  const sessionId = 'a11e9e00-0000-4000-8000-0000000000aa';
  fs.writeFileSync(path.join(claudeFolder(made), `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'earlier' } })}\n`);
  const resumed = terminal.createTerminal(made.id, { agent: 'claude', session_id: sessionId });
  const resumeArgs = await argumentsOf(made.id, resumed.terminal_id);
  assert.deepEqual(resumeArgs.slice(0, 2), ['--resume', sessionId]);
  for (const flag of ['--model', '--effort', '--permission-mode']) assert.equal(resumeArgs.includes(flag), false, `a resume has no ${flag}`);
  assert.equal(terminal.reopenCommand(made.id, resumed.terminal_id, made.work_dir), `claude --resume ${sessionId}${HOOK}`);

  // A fork copies a session: it is not a new one.
  const forked = terminal.createTerminal(made.id, { agent: 'claude', fork_from: fresh.terminal_id });
  const forkArgs = await argumentsOf(made.id, forked.terminal_id);
  assert.deepEqual(forkArgs.slice(0, 3), ['--resume', id, '--fork-session']);
  for (const flag of ['--model', '--effort', '--permission-mode']) assert.equal(forkArgs.includes(flag), false, `a fork has no ${flag}`);
  terminal.closeTaskTerminals(made.id);
});

test('a terminal whose folder is written through a symbolic link resumes: the transcript is under the real path', () => {
  const made = tasks.createTask('link-owner', { title: 'defaults link' });
  const alias = fs.mkdtempSync(path.join(root, 'alias-'));
  const link = path.join(alias, 'folder');
  fs.symlinkSync(made.work_dir, link);
  const fresh = terminal.createTerminal(made.id, { agent: 'claude' });
  const id = db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(fresh.terminal_id).agent_session_id;
  assert.equal(terminal.reopenCommand(made.id, fresh.terminal_id, link), `claude --session-id ${id}${HOOK}`, 'no transcript yet: a new session');
  fs.mkdirSync(claudeFolder(made), { recursive: true }); // Claude names the project after the real path
  fs.writeFileSync(path.join(claudeFolder(made), `${id}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
  assert.equal(terminal.reopenCommand(made.id, fresh.terminal_id, link), `claude --resume ${id}${HOOK}`);
  terminal.closeTaskTerminals(made.id);
});

test('nothing saved: the command of a new session is what it always was', () => {
  const made = tasks.createTask('quiet-owner', { title: 'defaults none' });
  const row = terminal.createTerminal(made.id, { agent: 'claude' });
  const id = db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(row.terminal_id).agent_session_id;
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude --session-id ${id}${HOOK}`);
  store.setDefaults('quiet-owner', 'claude', { model: '', effort: '', permission: '' });
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude --session-id ${id}${HOOK}`, 'empty values pass nothing');
  assert.equal(terminal.reopenCommand(made.id, 'default', made.work_dir), null, 'a plain terminal types nothing');
});

test('a session on DeepSeek gets only the approval level; Official gets all three', async () => {
  store.setDefaults('owner', 'claude', { model: 'sonnet', effort: 'high', permission: 'plan' });
  const made = task('defaults backend');
  const provider = terminal.createTerminal(made.id, { agent: 'claude', backend: 'deepseek' });
  const providerArgs = await argumentsOf(made.id, provider.terminal_id);
  assert.deepEqual(providerArgs.slice(0, 4), ['--session-id', providerArgs[1], '--permission-mode', 'plan']);
  assert.equal(providerArgs.includes('--model') || providerArgs.includes('--effort'), false);
  const official = terminal.createTerminal(made.id, { agent: 'claude' });
  const officialArgs = await argumentsOf(made.id, official.terminal_id);
  assert.deepEqual([officialArgs[2], officialArgs[3], officialArgs[4], officialArgs[5], officialArgs[6], officialArgs[7]], ['--model', 'sonnet', '--effort', 'high', '--permission-mode', 'plan']);
  terminal.closeTaskTerminals(made.id);
});
