// Claude terminals follow the session Claude really runs (after /clear, /resume, a fork) through a per-process
// SessionStart hook. The real claude binary is never started here: node-pty is mocked and the hook script is fed by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-session-hook-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
delete process.env.CLAUDE_CONFIG_DIR; // the managed Claude home is <home>/.config/t-agent/claude here
const db = require('../db');
// Peer file access off: these commands are the ones without the `t-agent-peers` MCP server (test/terminal-peer-mcp.test.js has those).
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);
const tasks = require('../services/engine-tasks');
const shells = [];
const terminalPath = path.resolve(__dirname, '../routes/terminal.js');
const hookScript = path.resolve(__dirname, '../scripts/claude-session-hook.js');
const mod = { exports: {} };
vm.runInNewContext(fs.readFileSync(terminalPath, 'utf8'), {
  module: mod, __dirname: path.dirname(terminalPath), process, console, URL,
  setInterval, clearInterval, Buffer,
  require(name) {
    if (name === '../lib/node-pty-runtime') return { repairSpawnHelperPermissions() {} };
    if (name === 'node-pty') return { spawn(shell, args, options) {
      const pty = { shell, options, input: [], killed: false,
        onData(fn) { this.data = fn; }, onExit(fn) { this.exit = fn; },
        write(text) { this.input.push(text); }, pause() {}, resume() {}, resize() {},
        kill() { this.killed = true; this.exit(); },
      };
      shells.push(pty);
      return pty;
    } };
    return require(name.startsWith('.') ? path.resolve(path.dirname(terminalPath), name) : name);
  },
});
const terminal = mod.exports;
class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close'); }
}
const task = tasks.createTask('owner', { title: 'session hook' });
const other = tasks.createTask('owner', { title: 'other task' });
const claudeFolder = path.join(home, '.config', 't-agent', 'claude', 'projects', path.resolve(task.work_dir).replace(/[^A-Za-z0-9]/g, '-'));
const HOOK = '--settings "$TA_CLAUDE_SETTINGS"';
const sessionFile = id => path.join(claudeFolder, `${id}.jsonl`);

function open(taskId, id) {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=test` }, { login: 'owner' });
  return shells[shells.length - 1];
}
const boundSession = id => db.prepare('SELECT agent_session_id FROM task_terminals WHERE terminal_id = ?').get(id).agent_session_id;

test.after(() => {
  terminal.closeTaskTerminals(task.id);
  terminal.closeTaskTerminals(other.id);
  terminal.setHookEndpoint(null);
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('a new Claude terminal starts with its session id and the per-process session hook', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const sessionId = boundSession(row.terminal_id);
  assert.deepEqual(pty.input, [`claude --session-id ${sessionId} ${HOOK}\r`]);
  const env = pty.options.env;
  assert.equal(env.CLAUDE_CONFIG_DIR, path.join(home, '.config', 't-agent', 'claude'), 'the managed Claude home of the session');
  assert.equal(env.TA_HOOK_URL, `http://127.0.0.1:9/hooks/terminal-activity?task=${task.id}&terminal=${row.terminal_id}`);
  assert.match(env.TA_HOOK_TOKEN, /^[0-9a-f]{64}$/);
  const settings = JSON.parse(env.TA_CLAUDE_SETTINGS);
  assert.deepEqual(Object.keys(settings), ['hooks'], 'only adds a hook; nothing else of the person\'s settings is overridden');
  assert.ok(Object.keys(settings.hooks).includes('SessionStart') && Object.keys(settings.hooks).includes('PreToolUse'), 'the session hook and the activity hooks');
  const hook = settings.hooks.SessionStart[settings.hooks.SessionStart.length - 1].hooks[0];
  assert.equal(hook.type, 'command');
  assert.ok(hook.command.includes(`'${hookScript}'`) && hook.command.includes(`'${process.execPath}'`));
  assert.match(hook.command, />\/dev\/null 2>&1 \|\| true$/, 'prints nothing and never fails Claude');
  assert.ok(!hook.command.includes(env.TA_HOOK_TOKEN) && !pty.input.join('').includes(env.TA_HOOK_TOKEN), 'the token stays in the environment');
  terminal.controlSession(task.id, 'close', row.terminal_id);
});

const subagentFolder = id => path.join(claudeFolder, id, 'subagents');
const writeSubagent = id => {
  fs.mkdirSync(subagentFolder(id), { recursive: true });
  fs.writeFileSync(path.join(subagentFolder(id), 'agent-one.jsonl'), `${JSON.stringify({ type: 'user', message: { content: 'work' } })}\n`);
};
const subagentsOf = id => (JSON.parse(JSON.stringify(terminal.subagentSnapshot([task.id], home)))[task.id] || {})[id] || 0;

test('invalid session reports are refused and change nothing', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const token = pty.options.env.TA_HOOK_TOKEN;
  const original = boundSession(row.terminal_id);
  const cleared = '0f0e0d0c-1111-4222-8333-444455556666';
  const report = (body, extra = {}) => terminal.reportHook(extra.task ?? task.id, extra.terminal ?? row.terminal_id, extra.token ?? token, 'session', body);

  for (const source of ['clear', 'resume']) {
    assert.equal(report({ session_id: cleared, source, cwd: task.work_dir }, { token: 'f'.repeat(64) }), 403, 'wrong token');
    assert.equal(report({ session_id: cleared, source, cwd: task.work_dir }, { token: '' }), 403, 'no token');
    assert.equal(report({ session_id: cleared, source, cwd: task.work_dir }, { task: other.id }), 403, 'token of another task');
    const second = terminal.createTerminal(task.id, { agent: 'claude' });
    assert.equal(report({ session_id: cleared, source, cwd: task.work_dir }, { terminal: second.terminal_id }), 403, 'token of another terminal');
    terminal.controlSession(task.id, 'delete', second.terminal_id);
    assert.equal(report({ session_id: '../../etc', source, cwd: task.work_dir }), 400, 'malformed session id');
    assert.equal(report({ session_id: 42, source, cwd: task.work_dir }), 400, 'not a string');
    assert.equal(report(undefined), 400, 'no body');
    assert.equal(report({ session_id: cleared, source, cwd: other.work_dir }), 400, 'a session of another directory');
    assert.equal(report({ session_id: cleared, source }), 400, 'no directory');
  }
  assert.equal(boundSession(row.terminal_id), original, 'nothing rejected changed the binding');
  // A rejected report does not change the live session either: the sub-agent count still reads the original one.
  writeSubagent(cleared);
  assert.equal(subagentsOf(row.terminal_id), 0);
  fs.rmSync(path.join(claudeFolder, cleared), { recursive: true, force: true });
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('/clear moves the binding to the new session once it has a first message', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const token = pty.options.env.TA_HOOK_TOKEN;
  const original = boundSession(row.terminal_id);
  const cleared = '0f0e0d0c-1111-4222-8333-444455556667';
  const clearedAgain = '0f0e0d0c-1111-4222-8333-444455556668';
  const report = body => terminal.reportHook(task.id, row.terminal_id, token, 'session', body);
  const prompt = event => terminal.reportHook(task.id, row.terminal_id, token, event);
  const message = text => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`;
  const titleOf = () => terminal.listTerminals(task.id).find(item => item.terminal_id === row.terminal_id).title;
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(original), message('original prompt'));

  assert.equal(report({ session_id: original, source: 'startup', cwd: task.work_dir }), 204, 'startup reports the same id');
  assert.equal(boundSession(row.terminal_id), original);
  assert.equal(report({ session_id: cleared, source: 'clear', cwd: task.work_dir }), 204);
  assert.equal(boundSession(row.terminal_id), original, '/clear alone does not move the terminal to the new session');
  // A prompt event before the new session has a transcript changes nothing (an empty cleared session never replaces a conversation).
  prompt('start');
  prompt('stop');
  assert.equal(boundSession(row.terminal_id), original, 'no first message yet');
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --resume ${original} ${HOOK}`);
  assert.equal(titleOf(), 'original prompt', 'the name follows the bound session');
  // The sub-agent count follows the session the live shell really runs, also before the binding moves.
  writeSubagent(cleared);
  assert.equal(subagentsOf(row.terminal_id), 1, 'sub-agents of the cleared session are counted while its shell lives');

  // The first message: the start event comes before the transcript exists, the stop event after it.
  prompt('start');
  assert.equal(boundSession(row.terminal_id), original, 'the transcript is not there yet: the next event checks again');
  fs.writeFileSync(sessionFile(cleared), message('after clear'));
  prompt('stop');
  assert.equal(boundSession(row.terminal_id), cleared, 'the first message moves the binding');
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --resume ${cleared} ${HOOK}`);
  assert.equal(titleOf(), 'after clear', 'the name follows the new session');
  assert.equal(subagentsOf(row.terminal_id), 1);

  // A second /clear repeats it: the binding stays on the first cleared session until the newest one has a message.
  assert.equal(report({ session_id: clearedAgain, source: 'clear', cwd: task.work_dir }), 204);
  assert.equal(boundSession(row.terminal_id), cleared);
  assert.equal(subagentsOf(row.terminal_id), 0, 'the first cleared session is no longer the running one');
  writeSubagent(clearedAgain);
  assert.equal(subagentsOf(row.terminal_id), 1);
  prompt('start');
  assert.equal(boundSession(row.terminal_id), cleared);
  fs.writeFileSync(sessionFile(clearedAgain), message('after the second clear'));
  prompt('start');
  assert.equal(boundSession(row.terminal_id), clearedAgain, 'a prompt event is enough when the transcript is there');

  // A new shell resumes the newest conversation; the live id is dropped with the old shell.
  terminal.controlSession(task.id, 'restart-workdir', row.terminal_id);
  assert.deepEqual(open(task.id, row.terminal_id).input, [`claude --resume ${clearedAgain} ${HOOK}\r`]);
  assert.equal(subagentsOf(row.terminal_id), 1, 'the bound session is counted after the restart');

  // A /clear whose new session never gets a message is dropped with the shell: the next shell resumes the bound conversation.
  const unused = '0f0e0d0c-1111-4222-8333-444455556669';
  const token2 = shells[shells.length - 1].options.env.TA_HOOK_TOKEN;
  assert.equal(terminal.reportHook(task.id, row.terminal_id, token2, 'session', { session_id: unused, source: 'clear', cwd: task.work_dir }), 204);
  terminal.controlSession(task.id, 'restart-workdir', row.terminal_id);
  assert.deepEqual(open(task.id, row.terminal_id).input, [`claude --resume ${clearedAgain} ${HOOK}\r`]);
  for (const id of [original, cleared, clearedAgain]) fs.rmSync(path.join(claudeFolder, id), { recursive: true, force: true });
  terminal.controlSession(task.id, 'close', row.terminal_id);
  assert.equal(subagentsOf(row.terminal_id), 0, 'a closed shell has no sub-agents');
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('/clear asks the person to name the new session: the request is runtime state of the live shell, carried by the activity extra', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const token = pty.options.env.TA_HOOK_TOKEN;
  const original = boundSession(row.terminal_id);
  const [first, second, third] = ['0f0e0d0c-1111-4222-8333-4444555566a1', '0f0e0d0c-1111-4222-8333-4444555566a2', '0f0e0d0c-1111-4222-8333-4444555566a3'];
  const report = (id, source) => terminal.reportHook(task.id, row.terminal_id, token, 'session', { session_id: id, source, cwd: task.work_dir });
  const requests = () => (terminal.activityExtra([task.id]).naming_requests || {})[task.id]?.[row.terminal_id];
  const message = text => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`;
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(original), message('original prompt'));

  assert.equal(requests(), undefined, 'no request before a /clear');
  assert.equal(terminal.activityExtra([task.id]).naming_requests, undefined, 'the field is left out when there is none');
  assert.equal(report(original, 'startup'), 204);
  assert.equal(report(original, 'resume'), 204);
  assert.equal(requests(), undefined, 'only /clear asks');
  assert.equal(report(first, 'clear'), 204);
  assert.equal(requests().session_id, first);
  assert.equal(typeof requests().at, 'number');
  const plain = value => JSON.parse(JSON.stringify(value)); // the module runs in its own context
  assert.deepEqual(plain(terminal.namingSnapshot([task.id, other.id])), { [task.id]: { [row.terminal_id]: plain(requests()) } });
  assert.deepEqual(plain(terminal.namingSnapshot([other.id])), {}, 'only the tasks asked for');
  assert.equal(report(first, 'clear'), 204);
  assert.equal(requests().session_id, first, 'a repeated report of the same id keeps the one request');

  // Skip: the request ends, a repeated report of the same session does not ask again, a newer /clear asks again.
  assert.equal(terminal.patchTerminal(task.id, row.terminal_id, { dismiss_naming: true }).dismissed, true);
  assert.equal(requests(), undefined, 'skipped');
  assert.equal(terminal.patchTerminal(task.id, row.terminal_id, { dismiss_naming: true }).dismissed, false, 'nothing left to skip');
  assert.equal(report(first, 'clear'), 204);
  assert.equal(requests(), undefined, 'the same session is not asked about twice');
  assert.equal(report(second, 'clear'), 204);
  assert.equal(requests().session_id, second);
  assert.equal(report(third, 'clear'), 204);
  assert.equal(requests().session_id, third, 'a newer /clear replaces the request');
  assert.equal(boundSession(row.terminal_id), original, 'asking changes no binding');

  // A name ends the request and, when the new session's transcript is there (Claude wrote its custom-title), moves the binding at once.
  fs.writeFileSync(sessionFile(third), `${JSON.stringify({ type: 'custom-title', customTitle: 'Chosen name' })}\n`);
  assert.equal(terminal.patchTerminal(task.id, row.terminal_id, { title: 'Chosen name' }).title, 'Chosen name');
  assert.equal(requests(), undefined, 'saved');
  assert.equal(boundSession(row.terminal_id), third, 'the rename moved the binding: the new session has its file');
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --resume ${third} --name "$TA_SESSION_NAME" ${HOOK}`, 'a named terminal passes its name');

  // A name before the file exists ends the request and leaves the binding to the next prompt event.
  assert.equal(report(first, 'clear'), 204);
  assert.equal(requests().session_id, first, 'a newer /clear after the first session was answered asks again');
  assert.equal(boundSession(row.terminal_id), third);
  terminal.renameTerminal(task.id, row.terminal_id, 'Second name');
  assert.equal(requests(), undefined);
  assert.equal(boundSession(row.terminal_id), third, 'no transcript yet');
  fs.writeFileSync(sessionFile(first), message('after the last clear'));
  terminal.reportHook(task.id, row.terminal_id, token, 'stop');
  assert.equal(boundSession(row.terminal_id), first, 'the prompt event moves it once the file is there');

  // Closing the terminal takes the request away; a restarted shell starts without one.
  assert.equal(report(second, 'clear'), 204);
  assert.equal(requests().session_id, second);
  terminal.controlSession(task.id, 'close', row.terminal_id);
  assert.equal(requests(), undefined, 'closed');
  const next = open(task.id, row.terminal_id);
  assert.equal(requests(), undefined, 'a new shell has no request');
  assert.equal(typeof next.options.env.TA_HOOK_TOKEN, 'string');
  for (const id of [original, first, second, third]) fs.rmSync(path.join(claudeFolder, id), { recursive: true, force: true });
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('a Claude terminal with a background command or a monitor counts as running; once the terminal is back at the shell prompt it does not', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const id = boundSession(row.terminal_id);
  const now = new Date().toISOString();
  const started = (toolUseResult, extra = {}) => ({ type: 'user', timestamp: now, message: { content: [{ type: 'tool_result', content: 'started' }] }, toolUseResult, ...extra });
  const rows = [
    { type: 'user', message: { content: 'work' } },
    started({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bshell001' }),
    started({ taskId: 'bmonitor01', persistent: false, timeoutMs: 600000 }),
  ];
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(id), rows.map(item => `${JSON.stringify(item)}\n`).join(''));
  const detail = () => JSON.parse(JSON.stringify(terminal.backgroundSnapshot([task.id], home)))[task.id]?.[row.terminal_id];
  assert.equal(subagentsOf(row.terminal_id), 2, 'a command and a monitor, no sub-agent: the number is the total of all kinds');
  assert.deepEqual(detail(), { subagents: 0, shells: 1, monitors: 1, tasks: 0, total: 2 });
  writeSubagent(id);
  assert.equal(subagentsOf(row.terminal_id), 3);
  assert.equal(detail().subagents, 1);

  pty.process = 'claude';
  assert.equal(subagentsOf(row.terminal_id), 3, 'Claude holds the foreground');
  pty.process = path.basename(pty.shell);
  assert.equal(subagentsOf(row.terminal_id), 1, 'the shell prompt is back: Claude and its commands are gone, the sub-agent log rule is unchanged');
  assert.deepEqual(detail(), { subagents: 1, shells: 0, monitors: 0, tasks: 0, total: 1 });

  pty.process = 'claude';
  fs.appendFileSync(sessionFile(id), `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: now, content: '<task-notification>\n<task-id>bshell001</task-id>\n<status>completed</status>\n</task-notification>' })}\n`);
  assert.deepEqual(detail(), { subagents: 1, shells: 0, monitors: 1, tasks: 0, total: 2 }, 'the notice of the command is read from what was appended');
  fs.rmSync(path.join(claudeFolder, id), { recursive: true, force: true });
  fs.rmSync(sessionFile(id), { force: true });
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('/resume and startup still rebind the terminal; reopening then resumes that session', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const token = pty.options.env.TA_HOOK_TOKEN;
  const original = boundSession(row.terminal_id);
  const picked = '0f0e0d0c-1111-4222-8333-444455556669';
  const started = '0f0e0d0c-1111-4222-8333-44445555666a';
  const report = body => terminal.reportHook(task.id, row.terminal_id, token, 'session', body);

  // A /clear and then /resume of another conversation: the binding moves to the picked one.
  assert.equal(report({ session_id: '0f0e0d0c-1111-4222-8333-44445555666b', source: 'clear', cwd: task.work_dir }), 204);
  assert.equal(boundSession(row.terminal_id), original);
  assert.equal(report({ session_id: picked, source: 'resume', cwd: task.work_dir }), 204);
  assert.equal(boundSession(row.terminal_id), picked, '/resume moves the terminal to the picked session');
  // The picked session has no message yet (no file): a new shell starts that id again instead of the old conversation.
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --session-id ${picked} ${HOOK}`);
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(picked), `${JSON.stringify({ type: 'user', message: { content: 'picked conversation' } })}\n`);
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --resume ${picked} ${HOOK}`);
  assert.equal(terminal.listTerminals(task.id).find(item => item.terminal_id === row.terminal_id).title, 'picked conversation', 'the sidebar title follows');
  writeSubagent(picked);
  assert.equal(subagentsOf(row.terminal_id), 1);

  // A fresh start (source startup, e.g. Claude started again by hand in the same shell) rebinds too; compact keeps the id.
  assert.equal(report({ session_id: started, source: 'startup', cwd: task.work_dir }), 204);
  assert.equal(boundSession(row.terminal_id), started);
  assert.equal(subagentsOf(row.terminal_id), 0);
  assert.equal(report({ session_id: started, source: 'compact', cwd: task.work_dir }), 204);
  assert.equal(boundSession(row.terminal_id), started);

  // After a restart of the shell the new PTY types the command of the bound session.
  terminal.controlSession(task.id, 'restart-workdir', row.terminal_id);
  assert.deepEqual(open(task.id, row.terminal_id).input, [`claude --session-id ${started} ${HOOK}\r`]);
  fs.rmSync(path.join(claudeFolder, picked), { recursive: true, force: true });
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('a /rename done inside Claude reaches a named terminal; names set in T-Agent are not taken back', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude', title: 'Given' });
  const id = boundSession(row.terminal_id);
  const listed = () => terminal.listTerminals(task.id).find(item => item.terminal_id === row.terminal_id).title;
  const stored = () => db.prepare('SELECT title FROM task_terminals WHERE terminal_id = ?').get(row.terminal_id).title;
  const named = title => `${JSON.stringify({ type: 'custom-title', customTitle: title })}\n`;
  const inside = (title, session = id) => fs.appendFileSync(sessionFile(session), named(title));
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(id), named('Older'));
  assert.equal(listed(), 'Given', 'the first look only records');
  inside('Renamed inside');
  assert.equal(listed(), 'Renamed inside');
  assert.equal(stored(), 'Renamed inside');
  // A rename in T-Agent: the transcript does not change yet, then shows an older name T-Agent set, then the person's own.
  terminal.renameTerminal(task.id, row.terminal_id, 'First here');
  terminal.renameTerminal(task.id, row.terminal_id, 'Second here');
  assert.equal(listed(), 'Second here');
  inside('First here');
  assert.equal(listed(), 'Second here');
  inside('Second here');
  assert.equal(listed(), 'Second here');

  // The live shell after /clear: the cleared session is followed; a name carried over is no rename, another one is. A turn's end is enough to see it.
  const pty = open(task.id, row.terminal_id);
  const token = pty.options.env.TA_HOOK_TOKEN;
  const cleared = '0f0e0d0c-1111-4222-8333-4444555566c1';
  assert.equal(terminal.reportHook(task.id, row.terminal_id, token, 'session', { session_id: cleared, source: 'clear', cwd: task.work_dir }), 204);
  terminal.patchTerminal(task.id, row.terminal_id, { dismiss_naming: true });
  fs.writeFileSync(sessionFile(cleared), named('Second here'));
  assert.equal(listed(), 'Second here');
  inside('After the clear', cleared);
  terminal.reportHook(task.id, row.terminal_id, token, 'stop');
  assert.equal(stored(), 'After the clear');

  // `/resume` of another session brings that session's title: the row keeps its name, seen by a turn's end and by a listing. A `/rename` there is adopted.
  const resumed = '0f0e0d0c-1111-4222-8333-4444555566c2';
  fs.writeFileSync(sessionFile(resumed), named('Another conversation'));
  assert.equal(terminal.reportHook(task.id, row.terminal_id, token, 'session', { session_id: resumed, source: 'resume', cwd: task.work_dir }), 204);
  terminal.reportHook(task.id, row.terminal_id, token, 'stop');
  assert.equal(stored(), 'After the clear');
  assert.equal(listed(), 'After the clear');
  inside('Renamed after resume', resumed);
  assert.equal(listed(), 'Renamed after resume');
  // Back to the cleared session by `/resume`: no rename either.
  assert.equal(terminal.reportHook(task.id, row.terminal_id, token, 'session', { session_id: cleared, source: 'resume', cwd: task.work_dir }), 204);
  assert.equal(listed(), 'Renamed after resume');
  terminal.controlSession(task.id, 'delete', row.terminal_id);
  for (const session of [id, cleared, resumed]) fs.rmSync(sessionFile(session), { force: true });
});

test('only Claude terminals take a session report', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const plain = terminal.createTerminal(task.id);
  const pty = open(task.id, plain.terminal_id);
  assert.deepEqual(pty.input, [], 'a plain shell types nothing');
  assert.equal(terminal.reportHook(task.id, plain.terminal_id, pty.options.env.TA_HOOK_TOKEN, 'session', { session_id: '0f0e0d0c-1111-4222-8333-444455556666', cwd: task.work_dir }), 404);
  const codex = terminal.createTerminal(task.id, { agent: 'codex' });
  const codexPty = open(task.id, codex.terminal_id);
  assert.deepEqual(codexPty.input, [], 'Codex is gone: an old client\'s request is a plain shell that types nothing');
  assert.equal(terminal.reportHook(task.id, codex.terminal_id, codexPty.options.env.TA_HOOK_TOKEN, 'session', { session_id: '0f0e0d0c-1111-4222-8333-444455556666', cwd: task.work_dir }), 404);
  terminal.controlSession(task.id, 'delete', plain.terminal_id);
  terminal.controlSession(task.id, 'delete', codex.terminal_id);
});

test('without a hook endpoint the commands stay as before', () => {
  terminal.setHookEndpoint(null);
  // A server started from inside a t-agent terminal has that terminal's hook variables; they are not passed on.
  Object.assign(process.env, { TA_HOOK_URL: 'http://127.0.0.1:1/outer', TA_HOOK_TOKEN: 'outer-token', TA_CLAUDE_SETTINGS: '{"outer":true}' });
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  assert.deepEqual(pty.input, [`claude --session-id ${boundSession(row.terminal_id)}\r`]);
  assert.equal(pty.options.env.TA_CLAUDE_SETTINGS, undefined);
  assert.equal(pty.options.env.TA_HOOK_URL, undefined);
  assert.equal(pty.options.env.TA_HOOK_TOKEN, undefined);
  for (const key of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_CLAUDE_SETTINGS']) delete process.env[key];
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --session-id ${boundSession(row.terminal_id)}`);
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

// Names given in T-Agent reach Claude as its session display name (`--name`), through the PTY environment only.
const NAME = '--name "$TA_SESSION_NAME"';

test('a Claude terminal named at creation starts Claude with --name; the name itself is only in the environment', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  // Quotes, $, backticks and a newline: the shell would read them in a typed line. The name is user content in any script.
  const typedName = 'Fix "login" $HOME `id` \'x\'\n\u767b\u5f55 \u{1F600}';
  const row = terminal.createTerminal(task.id, { agent: 'claude', title: typedName });
  const pty = open(task.id, row.terminal_id);
  const sessionId = boundSession(row.terminal_id);
  assert.deepEqual(pty.input, [`claude --session-id ${sessionId} ${NAME} ${HOOK}\r`], '--name comes before --settings');
  const stored = 'Fix "login" $HOME `id` \'x\' \u767b\u5f55 \u{1F600}'; // a terminal name has no control characters: the newline became a space
  assert.equal(row.title, stored);
  assert.equal(pty.options.env.TA_SESSION_NAME, stored, 'the exact stored name');
  assert.ok(!pty.input[0].includes('login') && !pty.input[0].includes('`'), 'nothing of the name is typed');
  // A real shell gives Claude the exact name as one argument and runs nothing from it (claude is replaced by a program that prints its arguments).
  const printArgs = `'${process.execPath}' -e 'console.log(JSON.stringify(process.argv.slice(1)))' --`;
  for (const shell of ['/bin/sh', '/bin/zsh', '/bin/bash'].filter(candidate => fs.existsSync(candidate))) {
    const out = spawnSync(shell, ['-c', pty.input[0].replace(/\r$/, '').replace(/^claude/, printArgs)], { env: { PATH: process.env.PATH, ...pty.options.env }, encoding: 'utf8' });
    assert.equal(out.status, 0, `${shell}: ${out.stderr}`);
    const args = JSON.parse(out.stdout);
    assert.deepEqual(args.slice(0, 4), ['--session-id', sessionId, '--name', stored], shell);
    assert.equal(args[4], '--settings');
  }

  // Claude writes the name to the session file as its custom-title (checked against Claude Code 2.1.322); the listing shows it unchanged.
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(sessionId), [{ type: 'custom-title', customTitle: stored, sessionId }, { type: 'user', message: { content: 'hello' } }].map(item => JSON.stringify(item)).join('\n') + '\n');
  assert.equal(terminal.listTerminals(task.id).find(item => item.terminal_id === row.terminal_id).title, stored);
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('a Claude terminal without a name gets no --name and no TA_SESSION_NAME, also when the server has an outer one', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  process.env.TA_SESSION_NAME = 'outer terminal name';
  try {
    const row = terminal.createTerminal(task.id, { agent: 'claude' });
    const pty = open(task.id, row.terminal_id);
    assert.deepEqual(pty.input, [`claude --session-id ${boundSession(row.terminal_id)} ${HOOK}\r`]);
    assert.equal(pty.options.env.TA_SESSION_NAME, undefined, 'the outer terminal\'s name is not passed on');
    assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --session-id ${boundSession(row.terminal_id)} ${HOOK}`);
    terminal.controlSession(task.id, 'delete', row.terminal_id);
    // A named terminal gets its own name, not the outer one.
    const named = terminal.createTerminal(task.id, { agent: 'claude', title: 'Inner' });
    assert.equal(open(task.id, named.terminal_id).options.env.TA_SESSION_NAME, 'Inner');
    terminal.controlSession(task.id, 'delete', named.terminal_id);
  } finally { delete process.env.TA_SESSION_NAME; }
});

test('a rename in T-Agent reaches Claude at the next start: reopen and resume pass the new name', () => {
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const row = terminal.createTerminal(task.id, { agent: 'claude' });
  const pty = open(task.id, row.terminal_id);
  const sessionId = boundSession(row.terminal_id);
  assert.deepEqual(pty.input, [`claude --session-id ${sessionId} ${HOOK}\r`], 'not named yet');
  const renamed = 'Renamed \u91cd\u547d\u540d "q" $x';
  terminal.renameTerminal(task.id, row.terminal_id, renamed);
  assert.deepEqual(pty.input, [`claude --session-id ${sessionId} ${HOOK}\r`], 'nothing is typed into the running session');

  // No session file yet: the same id starts again, now with the name.
  assert.equal(terminal.reopenCommand(task.id, row.terminal_id, task.work_dir), `claude --session-id ${sessionId} ${NAME} ${HOOK}`);
  terminal.controlSession(task.id, 'restart-workdir', row.terminal_id);
  const second = open(task.id, row.terminal_id);
  assert.deepEqual(second.input, [`claude --session-id ${sessionId} ${NAME} ${HOOK}\r`]);
  assert.equal(second.options.env.TA_SESSION_NAME, renamed);

  // With a session file the terminal resumes it under the newest name.
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.writeFileSync(sessionFile(sessionId), `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
  terminal.renameTerminal(task.id, row.terminal_id, 'Second name');
  terminal.controlSession(task.id, 'restart-workdir', row.terminal_id);
  const third = open(task.id, row.terminal_id);
  assert.deepEqual(third.input, [`claude --resume ${sessionId} ${NAME} ${HOOK}\r`]);
  assert.equal(third.options.env.TA_SESSION_NAME, 'Second name');
  terminal.controlSession(task.id, 'delete', row.terminal_id);
});

test('without a hook endpoint a named Claude terminal still gets --name; an old Codex request and plain shells never do', () => {
  terminal.setHookEndpoint(null);
  const row = terminal.createTerminal(task.id, { agent: 'claude', title: 'No hook' });
  const pty = open(task.id, row.terminal_id);
  assert.deepEqual(pty.input, [`claude --session-id ${boundSession(row.terminal_id)} ${NAME}\r`]);
  assert.equal(pty.options.env.TA_SESSION_NAME, 'No hook');
  terminal.controlSession(task.id, 'delete', row.terminal_id);
  terminal.setHookEndpoint('http://127.0.0.1:9/hooks/terminal-activity');
  const codex = terminal.createTerminal(task.id, { agent: 'codex', title: 'Named Codex' });
  const codexPty = open(task.id, codex.terminal_id);
  assert.deepEqual(codexPty.input, [], 'a plain shell, not a Codex session');
  assert.equal(codexPty.options.env.TA_SESSION_NAME, undefined);
  const plain = terminal.createTerminal(task.id, { title: 'Named shell' });
  const plainPty = open(task.id, plain.terminal_id);
  assert.deepEqual(plainPty.input, []);
  assert.equal(plainPty.options.env.TA_SESSION_NAME, undefined);
  terminal.controlSession(task.id, 'delete', codex.terminal_id);
  terminal.controlSession(task.id, 'delete', plain.terminal_id);
});

function runHook(env, input) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [hookScript], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    const started = Date.now();
    child.on('close', code => resolve({ code, out, ms: Date.now() - started }));
    child.stdin.end(input);
  });
}

test('the hook script posts the session with the token header, prints nothing and exits 0', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { seen.push({ url: req.url, token: req.headers['x-ta-token'], type: req.headers['content-type'], body: JSON.parse(body) }); res.statusCode = 204; res.end(); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/hooks/terminal-activity?task=3&terminal=abc`;
  const input = JSON.stringify({ session_id: 'aaaaaaaa-bbbb', source: 'clear', cwd: '/work', transcript_path: '/x.jsonl', hook_event_name: 'SessionStart' });
  const result = await runHook({ TA_HOOK_URL: url, TA_HOOK_TOKEN: 'secret-token' }, input);
  server.close();
  assert.deepEqual(result, { code: 0, out: '', ms: result.ms });
  assert.deepEqual(seen, [{ url: '/hooks/terminal-activity?task=3&terminal=abc&event=session', token: 'secret-token', type: 'application/json', body: { session_id: 'aaaaaaaa-bbbb', source: 'clear', cwd: '/work' } }]);
});

test('the hook script does nothing outside a t-agent terminal and never fails', async () => {
  const input = JSON.stringify({ session_id: 'aaaaaaaa-bbbb', source: 'startup', cwd: '/work' });
  assert.deepEqual(await runHook({}, input).then(r => [r.code, r.out]), [0, '']);
  assert.deepEqual(await runHook({ TA_HOOK_URL: 'http://127.0.0.1:9/hooks/terminal-activity?task=1&terminal=a', TA_HOOK_TOKEN: 't' }, 'not json').then(r => [r.code, r.out]), [0, '']);
  const refused = await runHook({ TA_HOOK_URL: 'http://127.0.0.1:9/hooks/terminal-activity?task=1&terminal=a', TA_HOOK_TOKEN: 't' }, input);
  assert.deepEqual([refused.code, refused.out], [0, ''], 'the server is not reachable');
  assert.ok(refused.ms < 2500);
});
