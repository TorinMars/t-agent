// "Sessions that run in the background" in docs/design/terminals.md: a Claude session started with `claude --bg` is refused by `claude --resume`, so a terminal
// started or restored for it types `claude attach <id>`. The pure decision (lib/claude-background.js), the probe with a mocked listing, and the commands of
// routes/terminal.js with a FAKE `claude` that prints a saved `claude agents --json` listing (the real CLI is never started, no session is touched).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-background-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
const bin = path.join(root, 'bin');
const argsDir = path.join(root, 'args');
const listing = path.join(root, 'listing.json');
const mode = path.join(root, 'mode');
for (const folder of [home, bin, argsDir]) fs.mkdirSync(folder);
process.env.HOME = home;
for (const name of ['TA_CLAUDE_BACKEND', 'TA_AGENT_BACKEND', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PATH']) delete process.env[name];
const configDir = path.join(home, '.config', 't-agent', 'claude');
fs.mkdirSync(configDir, { recursive: true });
// The fake: `agents --json` answers the saved listing (exit 1 without one, a hang when `mode` says so); anything else saves its arguments like a session.
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
if [ "$1" = agents ]; then
  echo "$CLAUDE_CONFIG_DIR" > '${root}/agents-config-dir'
  if [ -f '${mode}' ] && [ "$(cat '${mode}')" = hang ]; then exec sleep 5; fi
  [ -f '${listing}' ] || exit 1
  cat '${listing}'
  exit 0
fi
printf '%s\\n' "$@" > '${argsDir}'/claude-$$.txt
echo "FAKE-ARGFILE=claude-$$.txt"
echo "FAKE-CLAUDE-END"
sleep 60
`, { mode: 0o755 });
for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
process.env.PATH = `${bin}:${process.env.PATH}`;

const background = require('../lib/claude-background');
const db = require('../db');
const tasks = require('../services/engine-tasks');
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);
const terminal = require('../routes/terminal');
terminal.setHookEndpoint('http://127.0.0.1:1/hooks/terminal-activity');

const FULL = 'd67e118b-2e7e-4852-a454-6f2dcbf51e70';
const OTHER = 'b2023f18-24e1-4e73-95e8-3ebd5824d844';
const bg = (sessionId, extra = {}) => ({ pid: 49632, id: sessionId.slice(0, 8), cwd: '/work', kind: 'background', startedAt: 1797087200345, sessionId, name: 'TAGENT DEV', status: 'busy', state: 'working', ...extra });
const interactive = (sessionId) => ({ pid: 7534, cwd: '/work', kind: 'interactive', startedAt: 1797090719935, sessionId, name: 'chat', status: 'idle' });

test('the decision: a running background session is attached, anything else is resumed', () => {
  assert.deepEqual(background.decide({ sessionId: FULL, list: [bg(FULL)] }), { mode: 'attach', target: 'd67e118b' });
  assert.deepEqual(background.decide({ sessionId: FULL, list: [bg(FULL, { status: 'idle', state: 'blocked' })] }), { mode: 'attach', target: 'd67e118b' }, 'a session that waits still runs');
  assert.deepEqual(background.decide({ sessionId: FULL.toUpperCase(), list: [bg(FULL)] }), { mode: 'attach', target: 'd67e118b' }, 'ids compare without case');
  assert.deepEqual(background.decide({ sessionId: FULL, list: [bg(FULL, { state: 'stopped' })] }), { mode: 'resume' }, 'finished');
  assert.deepEqual(background.decide({ sessionId: FULL, list: [bg(FULL, { status: 'exited', state: undefined })] }), { mode: 'resume' }, 'finished (status)');
  assert.deepEqual(background.decide({ sessionId: FULL, list: [bg(OTHER), interactive('6adcea83-96a8-4b6f-b71a-9eb173b5785c')] }), { mode: 'resume' }, 'not in the registry');
  assert.deepEqual(background.decide({ sessionId: FULL, list: [interactive(FULL)] }), { mode: 'resume' }, 'an interactive session of that id is not a background one');
  assert.deepEqual(background.decide({ sessionId: FULL, list: [] }), { mode: 'resume' });
  assert.deepEqual(background.decide({ sessionId: FULL, list: null }), { mode: 'resume' }, 'a listing that failed');
  assert.deepEqual(background.decide({ sessionId: FULL, list: [null, 7, 'x', {}] }), { mode: 'resume' }, 'odd entries');
  assert.deepEqual(background.decide({ sessionId: '', list: [bg(FULL)] }), { mode: 'resume' });
});

test('the target is the listed short id, else the first 8 characters, and only a safe word is typed', () => {
  assert.equal(background.attachTarget({ id: 'abc12345' }, FULL), 'abc12345');
  assert.equal(background.attachTarget({}, FULL), 'd67e118b');
  assert.equal(background.attachTarget({ id: 'x; rm -rf ~' }, FULL), 'd67e118b', 'a listed id with shell characters is not typed');
  assert.equal(background.attachTarget({ id: '$(x)' }, '$(x);ls -la'), null);
  assert.equal(background.attachText('d67e118b'), 'claude attach d67e118b');
  assert.equal(background.attachText('a b'), null);
  assert.equal(background.attachText('`id`'), null);
  assert.equal(background.attachText(''), null);
});

test('the listing of the real format is parsed; anything else is no listing', () => {
  const sample = JSON.stringify([bg(FULL), interactive('6adcea83-96a8-4b6f-b71a-9eb173b5785c'), bg(OTHER, { name: OTHER.slice(0, 8), status: 'idle', state: 'blocked' })]);
  assert.equal(background.parseAgentList(sample).length, 3);
  assert.equal(background.parseAgentList(`${sample}\n`).length, 3);
  assert.equal(background.parseAgentList('[]').length, 0);
  for (const bad of ['', 'not json', '{"a":1}', 'null', undefined, '[1,']) assert.equal(background.parseAgentList(bad), null, String(bad));
});

test('the probe caches for a few seconds, also a failure, and never throws', () => {
  let now = 1000;
  let calls = 0;
  let answer = JSON.stringify([bg(FULL)]);
  const probe = background.createProbe({ now: () => now, ttlMs: 3000, run: () => { calls += 1; if (answer === 'throw') throw new Error('boom'); return answer; } });
  const context = { binary: '/x/claude', configDir: '/h/c', uid: undefined };
  assert.equal(probe.list(context).length, 1);
  assert.equal(probe.list(context).length, 1);
  assert.equal(calls, 1, 'the second ask is answered from the cache');
  assert.equal(probe.list({ ...context, configDir: '/h/other' }).length, 1);
  assert.equal(calls, 2, 'another Claude home is another entry');
  now += 3001;
  answer = '[]';
  assert.deepEqual(probe.list(context), []);
  assert.equal(calls, 3, 'asked again after the time');
  now += 3001;
  answer = 'throw';
  assert.equal(probe.list(context), null, 'a probe that throws is no listing');
  assert.equal(probe.list(context), null);
  assert.equal(calls, 4, 'the failure is cached too, so a hung CLI is not asked for every terminal');
  now += 3001;
  answer = JSON.stringify([bg(FULL)]);
  assert.equal(probe.list(context).length, 1, 'it recovers');
  probe.clear();
  probe.list(context);
  assert.equal(calls, 6);
});

test('the CLI is started only where background sessions have been, with the managed home, and its answer decides', () => {
  background.clearCache();
  fs.rmSync(listing, { force: true });
  fs.rmSync(path.join(root, 'agents-config-dir'), { force: true });
  assert.equal(background.hasBackgroundTraces(configDir), false);
  fs.writeFileSync(listing, JSON.stringify([bg(FULL)]));
  assert.equal(background.attachCommand(FULL, { env: { ...process.env, HOME: home } }), null, 'no trace of background sessions: the CLI is not even started');
  assert.equal(fs.existsSync(path.join(root, 'agents-config-dir')), false);

  fs.mkdirSync(path.join(configDir, 'daemon'));
  assert.equal(background.hasBackgroundTraces(configDir), true);
  background.clearCache();
  assert.equal(background.attachCommand(FULL), 'claude attach d67e118b');
  assert.equal(fs.readFileSync(path.join(root, 'agents-config-dir'), 'utf8').trim(), configDir, 'the CLI runs on the managed Claude home, like the terminal');
  assert.equal(background.runsInBackground(FULL), true);
  assert.equal(background.attachCommand(OTHER), null);
});

test('a CLI that fails, hangs, prints something else or is missing means: resume, quickly', () => {
  fs.mkdirSync(path.join(configDir, 'daemon'), { recursive: true });
  fs.rmSync(listing, { force: true });
  background.clearCache();
  assert.equal(background.attachCommand(FULL), null, 'exit 1');
  fs.writeFileSync(listing, 'Usage: claude [options]');
  background.clearCache();
  assert.equal(background.attachCommand(FULL), null, 'text instead of JSON');
  fs.writeFileSync(listing, JSON.stringify([bg(FULL)]));
  fs.writeFileSync(mode, 'hang');
  background.clearCache();
  const started = Date.now();
  assert.equal(background.attachCommand(FULL), null, 'a CLI that does not answer');
  const took = Date.now() - started;
  assert.ok(took >= 1000 && took < 4000, `the wait is the limit of about 1.5 s, not the 5 s of the CLI: ${took} ms`);
  assert.equal(background.attachCommand(FULL), null, 'the failure is cached: no second wait');
  assert.ok(Date.now() - started - took < 500);
  fs.rmSync(mode);
  background.clearCache();
  assert.equal(background.attachCommand(FULL), 'claude attach d67e118b', 'the next listing is used');
  assert.equal(background.decision(FULL, { env: { ...process.env, PATH: '/nonexistent' }, home: path.join(root, 'nohome') }).mode, 'resume', 'no program found');
  assert.equal(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('ta-claude-agents-') && fs.existsSync(path.join(os.tmpdir(), name, 'out.json')) && fs.statSync(path.join(os.tmpdir(), name)).mtimeMs > Date.now() - 60_000).length, 0, 'no temporary listing is left');
});

const claudeFolder = made => path.join(configDir, 'projects', path.resolve(made.work_dir).replace(/[^A-Za-z0-9]/g, '-'));
const HOOK = ' --settings "$TA_CLAUDE_SETTINGS"';
const write = (sessionId, made) => {
  fs.mkdirSync(claudeFolder(made), { recursive: true });
  fs.writeFileSync(path.join(claudeFolder(made), `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
};
const sessionOf = (made, id) => db.prepare('SELECT agent_session_id FROM task_terminals WHERE task_id = ? AND terminal_id = ?').get(made.id, id).agent_session_id;

test('reopenCommand: attach for a running background session, the resume command otherwise (name, settings and MCP flags stay on the resume only)', () => {
  fs.mkdirSync(path.join(configDir, 'daemon'), { recursive: true });
  const made = tasks.createTask('owner', { title: 'background reopen' });
  const row = terminal.createTerminal(made.id, { agent: 'claude', title: 'My session' });
  const id = sessionOf(made, row.terminal_id);
  write(id, made);

  fs.writeFileSync(listing, JSON.stringify([bg(OTHER)]));
  background.clearCache();
  const named = ` --name "$TA_SESSION_NAME"${HOOK}`;
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude --resume ${id}${named}`, 'not a background session: as before');

  fs.writeFileSync(listing, JSON.stringify([bg(id)]));
  background.clearCache();
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude attach ${id.slice(0, 8)}`, 'running in the background: attach, with no resume-only flag, also for a named terminal');

  fs.writeFileSync(listing, JSON.stringify([bg(id, { state: 'stopped' })]));
  background.clearCache();
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude --resume ${id}${named}`, 'finished: resume');

  fs.writeFileSync(listing, JSON.stringify([interactive(id)]));
  background.clearCache();
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude --resume ${id}${named}`);

  fs.rmSync(listing);
  background.clearCache();
  assert.equal(terminal.reopenCommand(made.id, row.terminal_id, made.work_dir), `claude --resume ${id}${named}`, 'the listing failed: as before');

  // A session whose transcript is not found, but that runs in the background, is attached too (a new session would be refused as well).
  const fresh = terminal.createTerminal(made.id, { agent: 'claude' });
  const freshId = sessionOf(made, fresh.terminal_id);
  fs.writeFileSync(listing, JSON.stringify([bg(freshId)]));
  background.clearCache();
  assert.equal(terminal.reopenCommand(made.id, fresh.terminal_id, made.work_dir), `claude attach ${freshId.slice(0, 8)}`);
  assert.equal(terminal.reopenCommand(made.id, 'default', made.work_dir), null, 'a plain terminal types nothing');
  terminal.closeTaskTerminals(made.id);
});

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
async function argumentsOf(taskId, id) {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=page-${id}&proto=2` }, { login: 'owner' });
  assert.ok(await until(() => ws.output.includes('FAKE-CLAUDE-END')), `the fake claude ran: ${ws.output.slice(-300)}`);
  const file = ws.output.match(/FAKE-ARGFILE=(.*)/)[1].trim();
  return fs.readFileSync(path.join(argsDir, file), 'utf8').split('\n').slice(0, -1);
}

test('a shell started for a background session runs `claude attach`, from a restart and from a resume made in the Recent list', async () => {
  fs.mkdirSync(path.join(configDir, 'daemon'), { recursive: true });
  const made = tasks.createTask('owner', { title: 'background shell' });
  const row = terminal.createTerminal(made.id, { agent: 'claude', session_id: OTHER });
  fs.writeFileSync(listing, JSON.stringify([bg(OTHER)]));
  background.clearCache();
  assert.deepEqual(await argumentsOf(made.id, row.terminal_id), ['attach', OTHER.slice(0, 8)], 'the first start of a terminal that resumes a running background session');

  // A resume of a session that is not running in the background keeps the old command.
  const plain = terminal.createTerminal(made.id, { agent: 'claude', session_id: FULL });
  assert.deepEqual((await argumentsOf(made.id, plain.terminal_id)).slice(0, 2), ['--resume', FULL]);

  // A restart: the shell is gone, the row says the session, the registry says it runs in the background.
  terminal.closeTaskTerminals(made.id);
  assert.deepEqual(await argumentsOf(made.id, row.terminal_id), ['attach', OTHER.slice(0, 8)], 'the shell started again types attach, and only that');
  terminal.closeTaskTerminals(made.id);
});

test('an attached background session counts as an agent that would come back (the idle check)', async () => {
  fs.mkdirSync(path.join(configDir, 'daemon'), { recursive: true });
  const made = tasks.createTask('owner', { title: 'background idle' });
  const row = terminal.createTerminal(made.id, { agent: 'claude', session_id: OTHER });
  fs.writeFileSync(listing, JSON.stringify([bg(OTHER)]));
  background.clearCache();
  await argumentsOf(made.id, row.terminal_id);
  const resumable = () => {
    const entry = terminal.updateIdleTerminals().find(item => item.agent === 'claude' && item.foreground.includes('claude'));
    return entry ? entry.resumable : null;
  };
  assert.ok(await until(() => resumable() !== null), 'the fake claude holds the foreground');
  assert.equal(resumable(), true, 'no transcript, but running in the background: it comes back by attach');
  fs.writeFileSync(listing, '[]');
  background.clearCache();
  assert.equal(resumable(), false, 'no transcript and not running in the background: it does not come back');
  terminal.closeTaskTerminals(made.id);
});
