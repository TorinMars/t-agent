// Continuing an interrupted turn after a service restart ("Continuing an interrupted turn" in docs/design/terminals.md). node-pty is mocked; a fresh load of
// routes/terminal.js on the same data directory is a restart (a clean stop runs shutdownTerminals, a crash runs nothing). The resumed agent is the mock shell
// whose foreground process is named `claude` (or `zsh`, a shell prompt).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-restart-continue-')));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
for (const name of ['CLAUDE_CONFIG_DIR']) delete process.env[name];
const db = require('../db');
const tasks = require('../services/engine-tasks');
const { claudeProjectName } = require('../lib/agent-sessions');
const restore = require('../lib/terminal-restore');
const { INPUT_BOX } = require('../test-support/fake-pty');
require('../services/peer-fs-settings').peerFsSettings().setEnabled(false);

const terminalPath = path.resolve(__dirname, '../routes/terminal.js');
const TURNS = 'live_turns_v1';
const LIVE = 'live_terminals_v1';
const UNSETTLED = 'restart_unsettled_v1';
const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await tick(10); }
  return check();
};
const FAST = { minAgeMs: 0, intervalMs: 150, pollMs: 15 };
// A shell's screen is read after its start, not at once: Continue says BUSY until Claude's input box is there.
const atInputBox = (terminal, made) => until(() => terminal.promptState(made.task.id, made.id) === 'idle');
const REFUSAL = 'That session is running in the background (c1a0de00-1111-4000-8000-000000000001). Run `claude attach c1a0de00-1111-4000-8000-000000000001` to open it, or `claude stop c1a0de00-1111-4000-8000-000000000001` first.\r\n';

// One "process": a fresh copy of the terminal module with its own mock shells. `foreground` names what holds the foreground of the next shells.
function load({ foreground = 'claude', background = false } = {}) {
  const shells = [];
  const box = { foreground, screen: INPUT_BOX }; // what the shells draw at their start
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(terminalPath, 'utf8'), {
    module: mod, __dirname: path.dirname(terminalPath), process, console, URL,
    setInterval, clearInterval, setTimeout, clearTimeout, Buffer,
    require(name) {
      if (name === '../lib/boot-id') return { bootId: require('node:crypto').randomUUID() }; // every process has its own
      if (name === '../lib/node-pty-runtime') return { repairSpawnHelperPermissions() {} };
      // A Claude session that runs in the background (`claude --bg`): the listing knows it, so the terminal types `claude attach <id>`.
      if (name === '../lib/claude-background' && background) return { ...require('../lib/claude-background'), attachCommand: () => 'claude attach c1a0de00' };
      if (name === 'node-pty') return { spawn(shell, args, options) {
        const pty = { options, input: [], wrote: [], process: box.foreground, onData(fn) { this.data = fn; const drawn = box.screen; if (drawn) setImmediate(() => fn(drawn)); }, onExit(fn) { this.exit = fn; },
          write(text) { this.input.push(text); this.wrote.push({ at: Date.now(), text }); }, pause() {}, resume() {}, resize() {}, kill() { this.exit(); } };
        shells.push(pty);
        return pty;
      } };
      return require(name.startsWith('.') ? path.resolve(path.dirname(terminalPath), name) : name);
    },
  });
  const terminal = mod.exports;
  terminal.setInputBoxStableMs(0);
  terminal.setHookEndpoint('http://127.0.0.1:4567/hooks/terminal-activity');
  terminal.setAttentionTerminals({ url: 'http://127.0.0.1:4567', issue: (t, id) => `att-${t}-${id}`, revoke() {} });
  return { terminal, shells, box };
}
class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close'); }
}
const attach = (terminal, taskId, id) => {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=page&proto=2` }, { login: 'owner' });
  return ws;
};
const stateOf = key => { const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(key); return row ? JSON.parse(row.value) : null; };
const setState = (key, value) => db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(value));
const manualTimer = () => {
  const timers = [];
  return { timers, setTimer: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {}, fire() { const timer = timers.shift(); timer.fn(); return timer; } };
};
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
let counter = 0;

// A task with a Claude terminal whose conversation has a transcript, so it can be resumed.
function agentTerminal(terminal, title = 'continue') {
  counter += 1;
  const task = tasks.createTask('owner', { title: `${title} ${counter}` });
  const dir = path.join(root, 'tasks', `work-${counter}`);
  fs.mkdirSync(dir, { recursive: true });
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, task.id);
  const sessionId = `c1a0de00-1111-4000-8000-${String(counter).padStart(12, '0')}`;
  const folder = path.join(home, '.config', 't-agent', 'claude', 'projects', claudeProjectName(dir));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), jsonl([{ type: 'user', message: { content: 'hi' } }]));
  const id = terminal.createTerminal(task.id, { agent: 'claude', session_id: sessionId }).terminal_id;
  return { task, id, key: `${task.id}:${id}`, sessionId };
}
const hook = (terminal, shell, task, id, event, extra = {}) => terminal.reportHook(task.id, id, shell.options.env.TA_HOOK_TOKEN, event, undefined, extra);
const typed = shell => shell.input.filter(text => text.includes(restore.CONTINUE_TEXT));
// The first process: a live agent terminal in the middle of a turn ('running'), waiting for an answer ('waiting') or with its turn over ('done').
async function firstProcess(state, { clean = true } = {}) {
  const first = load();
  const delayed = manualTimer();
  first.terminal.setForgetTimer(delayed);
  const made = agentTerminal(first.terminal);
  attach(first.terminal, made.task.id, made.id);
  const shell = first.shells[0];
  if (state === 'running') hook(first.terminal, shell, made.task, made.id, 'start');
  if (state === 'waiting') { hook(first.terminal, shell, made.task, made.id, 'start'); hook(first.terminal, shell, made.task, made.id, 'attention', { kind: 'accept' }); }
  if (state === 'done') { hook(first.terminal, shell, made.task, made.id, 'start'); hook(first.terminal, shell, made.task, made.id, 'stop'); while (delayed.timers.length) delayed.fire(); }
  if (clean) first.terminal.shutdownTerminals();
  await tick();
  return { ...made, first, delayed };
}
const restart = (options = {}) => {
  const second = load(options.load);
  const timer = manualTimer();
  const summary = second.terminal.restoreSessions({ ...timer, log() {}, continues: FAST, ...options.restore });
  while (timer.timers.length) timer.fire();
  return { second, summary };
};

test.beforeEach(() => { db.prepare('DELETE FROM system_state WHERE key IN (?, ?, ?)').run(TURNS, LIVE, UNSETTLED); });
test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('a turn in progress when the service stops is continued once after a clean stop, and the person is told', async () => {
  const made = await firstProcess('running');
  assert.equal(stateOf(TURNS)[made.key].state, 'running');
  const { second, summary } = restart();
  await summary.done;
  assert.ok(await until(() => typed(second.shells[0]).length === 1), 'the prompt was typed');
  assert.match(typed(second.shells[0])[0], /^\x1b\[200~The service restarted and your last turn was cut off\. Check what was already done and continue from where you stopped\.\x1b\[201~$/);
  assert.ok(await until(() => second.terminal.restartReportView().done));
  assert.deepEqual({ ...second.terminal.restartReportView(), at: 0 }, { boot_id: second.terminal.restartReportView().boot_id, at: 0, enabled: true, done: true, interrupted: 1, continued: 1, waiting: 0 });
  assert.equal(stateOf(TURNS)[made.key].continued > 0, true, 'the continue is recorded in the same state');
  const marks = second.terminal.activityExtra([made.task.id]);
  assert.equal(marks.restart_marks[made.task.id][made.id], 'continued');
  // The person opens the session: the marker goes.
  second.terminal.acknowledgeActivity(made.task.id, made.id);
  assert.equal(second.terminal.activityExtra([made.task.id]).restart_marks, undefined);
  second.terminal.shutdownTerminals();
});

test('a crash covers the same: the state written at the change is read by the next process', async () => {
  const made = await firstProcess('running', { clean: false });
  assert.equal(stateOf(TURNS)[made.key].state, 'running', 'written when the turn started, no handler ran');
  const { second, summary } = restart();
  await summary.done;
  assert.ok(await until(() => typed(second.shells[0]).length === 1));
  second.terminal.shutdownTerminals();
  made.first.terminal.shutdownTerminals();
});

test('a second restart right after does not stack prompts, and a restart before the prompt was typed types it once', async () => {
  const made = await firstProcess('running');
  const one = restart({ restore: { continues: { ...FAST, minAgeMs: 1e9 } } }); // never ready: nothing typed before the next stop
  await one.summary.done;
  await tick(60);
  assert.equal(typed(one.second.shells[0]).length, 0);
  one.second.terminal.shutdownTerminals();
  assert.equal(stateOf(TURNS)[made.key].state, 'running', 'a decided-but-unsent continue is kept for the next start');
  const two = restart();
  await two.summary.done;
  assert.ok(await until(() => typed(two.second.shells[0]).length === 1));
  two.second.terminal.shutdownTerminals();
  assert.ok(stateOf(TURNS)[made.key].continued, 'recorded');
  const three = restart();
  await three.summary.done;
  await tick(100);
  assert.equal(typed(three.second.shells[0]).length, 0, 'the same interruption is never continued twice');
  assert.equal(three.second.terminal.restartReportView(), null);
  three.second.terminal.shutdownTerminals();
});

test('a session waiting for an answer, a finished turn and a plain terminal are not continued', async () => {
  const waiting = await firstProcess('waiting');
  const { second, summary } = restart();
  await summary.done;
  await tick(100);
  assert.equal(typed(second.shells[0]).length, 0);
  const view = second.terminal.restartReportView();
  assert.deepEqual([view.interrupted, view.continued, view.waiting, view.done], [1, 0, 1, true]);
  assert.equal(second.terminal.activityExtra([waiting.task.id]).restart_marks[waiting.task.id][waiting.id], 'waiting');
  second.terminal.shutdownTerminals();
  db.prepare('DELETE FROM system_state WHERE key = ?').run(UNSETTLED); // nobody handled it: the next restart would list it again

  await firstProcess('done');
  const finished = restart();
  await finished.summary.done;
  await tick(100);
  assert.equal(typed(finished.second.shells[0]).length, 0);
  assert.equal(finished.second.terminal.restartReportView(), null, 'nothing was interrupted: nothing is shown');
  finished.second.terminal.shutdownTerminals();

  const first = load();
  const task = tasks.createTask('owner', { title: 'plain' });
  const plain = first.terminal.createTerminal(task.id, {}).terminal_id;
  const ws = attach(first.terminal, task.id, plain);
  hook(first.terminal, first.shells[0], task, plain, 'start');
  first.terminal.shutdownTerminals();
  await tick();
  assert.ok(!(stateOf(TURNS) || {})[`${task.id}:${plain}`], 'a terminal that is not an agent has no turn');
  ws.close();
});

test('a turn cut off more than 30 minutes before the restore is not continued; the limit is a named constant', async () => {
  assert.equal(restore.CONTINUE_MAX_AGE_MS, 30 * 60 * 1000);
  const made = await firstProcess('running');
  const stored = stateOf(TURNS);
  stored[made.key].at = Date.now() - 31 * 60 * 1000;
  setState(TURNS, stored);
  const { second, summary } = restart();
  await summary.done;
  await tick(100);
  assert.equal(typed(second.shells[0]).length, 0);
  const view = second.terminal.restartReportView();
  assert.deepEqual([view.interrupted, view.continued, view.waiting], [1, 0, 1]);
  second.terminal.shutdownTerminals();
});

test('with the switch off nothing is typed, the sessions are still reported as interrupted', async () => {
  const made = await firstProcess('running');
  const { second, summary } = restart({ restore: { enabled: false } });
  await summary.done;
  await tick(100);
  assert.equal(typed(second.shells[0]).length, 0);
  const view = second.terminal.restartReportView();
  assert.deepEqual([view.enabled, view.interrupted, view.continued, view.waiting, view.done], [false, 1, 0, 0, true]);
  assert.equal(second.terminal.activityExtra([made.task.id]).restart_marks[made.task.id][made.id], 'off');
  second.terminal.shutdownTerminals();
});

test('the switch is read from the setting when the restore does not say', async () => {
  const service = require('../services/restart-continue');
  assert.equal(service.enabledNow(), true, 'on by default');
  service.setEnabled(db, false);
  assert.equal(service.enabledNow(), false);
  const made = await firstProcess('running');
  const { second, summary } = restart({ restore: { enabled: undefined } });
  await summary.done;
  await tick(100);
  assert.equal(typed(second.shells[0]).length, 0);
  assert.equal(second.terminal.restartReportView().enabled, false);
  second.terminal.shutdownTerminals();
  service.setEnabled(db, true);
  assert.equal(db.prepare('SELECT 1 FROM system_state WHERE key = ?').get(service.KEY), undefined, 'no row while on');
  assert.ok(made);
});

test('NAMED: the prompt is never typed into a shell prompt, also when Claude Code refused to resume a background session', async () => {
  const made = await firstProcess('running');
  const { second, summary } = restart({ load: { foreground: 'zsh' } });
  second.shells[0].data(REFUSAL); // exactly the refusal text, then the shell prompt
  second.shells[0].data('torin@host project % ');
  await summary.done;
  assert.ok(await until(() => second.terminal.restartReportView().done));
  await tick(100);
  assert.equal(second.shells[0].input.filter(text => !/^claude /.test(text) && text !== '\r').length, 0, `nothing typed into the shell: ${JSON.stringify(second.shells[0].input)}`);
  assert.equal(typed(second.shells[0]).length, 0);
  const view = second.terminal.restartReportView();
  assert.deepEqual([view.interrupted, view.continued, view.waiting], [1, 0, 1], 'reported as not continued');
  assert.ok(!(stateOf(TURNS) || {})[made.key], 'and not tried again at the next restart');
  second.terminal.shutdownTerminals();
});

test('a Claude background session opened with `claude attach` gets no continue prompt, though the agent holds the foreground', async () => {
  const made = await firstProcess('running');
  const { second, summary } = restart({ load: { foreground: 'claude', background: true } });
  await summary.done;
  await tick(200);
  assert.ok(second.shells[0].input.some(text => text.includes('claude attach c1a0de00')), `the terminal was brought back with the attach command: ${JSON.stringify(second.shells[0].input)}`);
  assert.equal(typed(second.shells[0]).length, 0, 'the daemon owns the turn: the restart did not cut it off');
  assert.equal(second.terminal.restartReportView(), null, 'and it is not reported as interrupted');
  assert.ok(!(stateOf(TURNS) || {})[made.key], 'nor remembered for the next restart');
  second.terminal.shutdownTerminals();
});

test('a shell prompt without the refusal text is not typed into either: the agent must hold the foreground', async () => {
  await firstProcess('running');
  const { second, summary } = restart({ load: { foreground: 'zsh' }, restore: { continues: { ...FAST, pollMs: 15 } } });
  await summary.done;
  await tick(150);
  assert.equal(typed(second.shells[0]).length, 0);
  second.terminal.shutdownTerminals();
});

test('a person who types before the prompt is ready is left alone', async () => {
  const made = await firstProcess('running');
  const { second, summary } = restart({ restore: { continues: { ...FAST, minAgeMs: 400 } } });
  await summary.done;
  const ws = attach(second.terminal, made.task.id, made.id);
  ws.emit('message', Buffer.from('y'), false);
  assert.ok(await until(() => second.terminal.restartReportView().done));
  assert.equal(typed(second.shells[0]).length, 0);
  assert.deepEqual([second.terminal.restartReportView().continued, second.terminal.restartReportView().waiting], [0, 1]);
  second.terminal.shutdownTerminals();
});

test('continues are paced: at least the interval between two prompts, and the turn of each is its own', async () => {
  const first = load();
  const a = agentTerminal(first.terminal, 'pace a');
  const b = agentTerminal(first.terminal, 'pace b');
  for (const made of [a, b]) attach(first.terminal, made.task.id, made.id);
  first.shells.forEach((shell, i) => hook(first.terminal, shell, [a, b][i].task, [a, b][i].id, 'start'));
  first.terminal.shutdownTerminals();
  await tick();
  const { second, summary } = restart({ restore: { continues: { ...FAST, intervalMs: 300 } } });
  await summary.done;
  assert.ok(await until(() => second.shells.every(shell => typed(shell).length === 1)));
  const times = second.shells.map(shell => shell.wrote.find(entry => entry.text.includes(restore.CONTINUE_TEXT)).at).sort();
  assert.ok(times[1] - times[0] >= 280, `spacing ${times[1] - times[0]} ms`);
  assert.equal(second.terminal.restartReportView().continued, 2);
  second.terminal.shutdownTerminals();
});

test('old and unreadable data keep working: no turns key, garbage, and the older number shape of live_terminals_v1', async () => {
  const task = tasks.createTask('owner', { title: 'old data' });
  const first = load();
  const id = first.terminal.createTerminal(task.id, {}).terminal_id;
  setState(LIVE, { [`${task.id}:${id}`]: Date.now() - 1000 }); // a number, as before
  setState(TURNS, { 'not a key': { state: 'running', at: 1 }, [`${task.id}:${id}`]: 'garbage', '1:x': { state: 'bogus', at: 'no' } });
  const { second, summary } = restart();
  assert.equal(summary.restoring, 1);
  await summary.done;
  assert.equal(second.shells.length, 1);
  assert.equal(second.terminal.restartReportView(), null);
  second.terminal.shutdownTerminals();
});

test('a closed or archived session is forgotten with its turn; /v1/info advertises the capability and carries the report', async () => {
  const made = await firstProcess('running', { clean: false });
  made.first.terminal.controlSession(made.task.id, 'close', made.id);
  const { second, summary } = restart(); // the closed session is not remembered any more, so it is neither restored nor reported
  await summary.done;
  assert.equal(second.shells.length, 0);
  assert.equal(second.terminal.restartReportView(), null);
  second.terminal.shutdownTerminals();
  assert.equal(require('../services/restart-continue').CAPABILITY, 'terminal:restore-continue');
  const source = fs.readFileSync(path.resolve(__dirname, '../routes/engine-v1.js'), 'utf8');
  assert.match(source, /restart-continue'\)\.CAPABILITY/);
  assert.ok(require('../services/version-skew').SHARED_CAPABILITIES.includes('terminal:restore-continue'));
  made.first.terminal.shutdownTerminals();
});

// What the resumed Claude draws after `--resume`: several chunks, later than the echo window of the last input.
async function redraw(shell) {
  await tick(300);
  for (let i = 0; i < 6; i += 1) shell.data(`redraw ${i}\r\n`);
}

test('a page that reconnects (resize, terminal replies) and the resumed agent redrawing are not "used": the turn is still continued', async () => {
  const made = await firstProcess('running');
  const { second, summary } = restart({ restore: { continues: { ...FAST, minAgeMs: 1500 } } });
  await summary.done;
  const ws = attach(second.terminal, made.task.id, made.id);
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'resize', cols: 80, rows: 30 })), true);
  ws.emit('message', Buffer.from('\x1b[?1;2c'), false); // device attributes, answered by the page's xterm itself
  ws.emit('message', Buffer.from('\x1b[I'), false); // focus
  await redraw(second.shells[0]);
  assert.ok(await until(() => second.terminal.restartReportView().done, 8000));
  assert.equal(typed(second.shells[0]).length, 1, 'continued');
  assert.equal(second.terminal.restartReportView().continued, 1);
  second.terminal.shutdownTerminals();
});

test('a turn the agent starts by itself (its hook) is a new turn, also after its output had already looked busy', async () => {
  const made = await firstProcess('running');
  const { second, summary } = restart({ restore: { continues: { ...FAST, minAgeMs: 2500 } } });
  await summary.done;
  attach(second.terminal, made.task.id, made.id).emit('message', Buffer.from(JSON.stringify({ type: 'resize', cols: 80, rows: 30 })), true);
  await redraw(second.shells[0]);
  await tick(700); // the output heuristic says running by now
  hook(second.terminal, second.shells[0], made.task, made.id, 'start');
  assert.ok(await until(() => second.terminal.restartReportView().done, 8000));
  assert.equal(typed(second.shells[0]).length, 0, 'nothing typed over a real turn');
  assert.equal(second.terminal.activityExtra([made.task.id]).restart_marks, undefined, 'its next turn started: settled');
  second.terminal.shutdownTerminals();
});

const reminderCalls = () => {
  const calls = [];
  return { calls, reminder: { replaceOlder: boot => calls.push(['older', boot]), update: (boot, rows) => calls.push(['update', rows]) } };
};

test('the detail names each interrupted session; Continue types the same prompt only into an idle agent, and settles it', async () => {
  const made = await firstProcess('running');
  const { calls, reminder } = reminderCalls();
  const { second, summary } = restart({ restore: { enabled: false, reminder } });
  await summary.done;
  assert.ok(await until(() => second.terminal.restartReportView().done && calls.some(call => call[0] === 'update')));
  const [session] = second.terminal.restartDetail().sessions;
  assert.deepEqual([session.task_id, session.terminal_id, session.kind, session.outcome, session.settled, session.subagents], [made.task.id, made.id, 'terminal', 'off', false, false]);
  assert.match(session.task_title, /^continue /);
  assert.ok(session.title && session.at > 0);
  assert.equal(second.terminal.restartDetail([999999]).sessions.length, 0, 'a linked engine sees only its tasks');
  assert.ok(await atInputBox(second.terminal, made));
  second.shells[0].process = 'zsh';
  assert.deepEqual({ ...second.terminal.continueInterrupted(made.task.id, made.id) }, { ok: false, code: 'SHELL_PROMPT' });
  second.shells[0].process = 'claude';
  hook(second.terminal, second.shells[0], made.task, made.id, 'attention', { kind: 'accept' });
  assert.equal(second.terminal.continueInterrupted(made.task.id, made.id).code, 'BUSY');
  assert.equal(typed(second.shells[0]).length, 0);
  hook(second.terminal, second.shells[0], made.task, made.id, 'stop');
  assert.equal(second.terminal.continueInterrupted(made.task.id, made.id).ok, true);
  assert.equal(typed(second.shells[0]).length, 1);
  assert.equal(second.terminal.restartDetail().sessions[0].settled, true);
  assert.equal(second.terminal.continueInterrupted(made.task.id, made.id).code, 'NOT_INTERRUPTED', 'once');
  assert.equal(calls.at(-1)[1][0].settled, true);
  second.terminal.shutdownTerminals();
});

test('a continued session whose sub-agents were stopped stays in the list until the person opens it', async () => {
  const made = await firstProcess('running');
  const stored = stateOf(TURNS);
  stored[made.key].subagents = true;
  setState(TURNS, stored);
  const { second, summary } = restart();
  await summary.done;
  assert.ok(await until(() => second.terminal.restartReportView().done));
  hook(second.terminal, second.shells[0], made.task, made.id, 'start'); // the continue's own turn
  const [session] = second.terminal.restartDetail().sessions;
  assert.deepEqual([session.outcome, session.subagents, session.settled], ['continued', true, false]);
  second.terminal.acknowledgeActivity(made.task.id, made.id);
  assert.equal(second.terminal.restartDetail().sessions[0].settled, true);
  second.terminal.shutdownTerminals();
});

test('sub-agents still running at the stop are said in the list', async () => {
  const made = await firstProcess('running');
  const stored = stateOf(TURNS);
  stored[made.key].subagents = true;
  setState(TURNS, stored);
  const { second, summary } = restart({ restore: { enabled: false } });
  await summary.done;
  assert.equal(second.terminal.restartDetail().sessions[0].subagents, true);
  second.terminal.shutdownTerminals();
});

test('a restart that leaves a session waiting makes one T-Attention task, closed when the session is opened; a continued one makes none', async () => {
  const items = () => db.prepare("SELECT status, title, attention_reason, link_url, external_ref FROM attention_items WHERE source = 'restart' ORDER BY id").all();
  db.prepare('DELETE FROM attention_items').run();
  await firstProcess('running');
  const fine = restart();
  await fine.summary.done;
  assert.ok(await until(() => fine.second.terminal.restartReportView().done));
  await tick(150);
  assert.equal(items().length, 0, 'it continued by itself: the notice alone');
  fine.second.terminal.shutdownTerminals();
  db.prepare('DELETE FROM system_state WHERE key IN (?, ?, ?)').run(TURNS, LIVE, UNSETTLED);

  const made = await firstProcess('waiting');
  const { second, summary } = restart();
  await summary.done;
  assert.ok(await until(() => items().length === 1), 'made once the restore ended');
  assert.deepEqual([items()[0].status, items()[0].title], ['waiting_user', 'Service restarted: 1 session needs you']);
  assert.match(items()[0].link_url, /^\/\?restartList=/);
  second.terminal.acknowledgeActivity(made.task.id, made.id);
  assert.ok(await until(() => items()[0].status === 'done'), 'closed by the server');
  assert.equal(items().length, 1);
  second.terminal.shutdownTerminals();
});

test('a second restart lists what nobody handled, keeps Continue for it and replaces the T-Attention task', async () => {
  const items = () => db.prepare("SELECT status, title, result FROM attention_items WHERE source = 'restart' ORDER BY id").all();
  db.prepare('DELETE FROM attention_items').run();
  const made = await firstProcess('running');
  const one = restart({ restore: { enabled: false } });
  await one.summary.done;
  assert.ok(await until(() => items().length === 1));
  assert.equal(stateOf(UNSETTLED)[made.key].outcome, 'off');
  const since = stateOf(UNSETTLED)[made.key].since;
  one.second.terminal.shutdownTerminals();
  assert.equal(stateOf(UNSETTLED)[made.key].since, since, 'the stop settles nothing');

  const two = restart();
  await two.summary.done;
  assert.ok(await until(() => items().length === 2), 'the new boot has its own task');
  assert.deepEqual(items().map(item => [item.status, item.result]), [['done', 'Replaced by a newer restart'], ['waiting_user', null]]);
  assert.equal(items()[1].title, 'Service restarted: 1 session needs you');
  const [session] = two.second.terminal.restartDetail().sessions;
  assert.deepEqual([session.terminal_id, session.outcome, session.earlier, session.settled], [made.id, 'off', true, false]);
  assert.equal(two.second.terminal.restartReportView().interrupted, 1);
  assert.equal(two.second.terminal.activityExtra([made.task.id]).restart_marks[made.task.id][made.id], 'off');
  assert.ok(await atInputBox(two.second.terminal, made));
  assert.equal(two.second.terminal.continueInterrupted(made.task.id, made.id).ok, true, 'the 30 minute rule is not for the person');
  assert.equal(stateOf(UNSETTLED), null, 'settled: not kept');
  assert.ok(await until(() => items()[1].status === 'done'));
  two.second.terminal.shutdownTerminals();
});

test('an entry is dropped after a day and when its session is gone', async () => {
  const made = await firstProcess('running');
  const one = restart({ restore: { enabled: false, reminder: null } });
  await one.summary.done;
  one.second.terminal.shutdownTerminals();
  const stored = stateOf(UNSETTLED);
  setState(UNSETTLED, { [made.key]: { ...stored[made.key], since: Date.now() - restore.UNSETTLED_MAX_AGE_MS }, [`${made.task.id}:gone`]: stored[made.key] });
  const two = restart({ restore: { reminder: null } });
  await two.summary.done;
  assert.equal(two.second.terminal.restartDetail().sessions.length, 0);
  assert.equal(two.second.terminal.restartReportView(), null);
  two.second.terminal.shutdownTerminals();
});
