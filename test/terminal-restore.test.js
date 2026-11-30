// Sessions after a service restart ("Sessions after a service restart" in docs/design/terminals.md): the terminals whose shell was live are
// remembered, and a restart brings them back with no page. node-pty is mocked; a fresh load of routes/terminal.js on the same data directory stands for
// a restart (a clean stop runs shutdownTerminals, a crash runs nothing).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-restore-'));
process.env.T_AGENT_DATA_DIR = root;
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
const home = path.join(root, 'home');
fs.mkdirSync(home);
process.env.HOME = home;
const db = require('../db');
const tasks = require('../services/engine-tasks');
const { bootId } = require('../lib/boot-id');

const terminalPath = path.resolve(__dirname, '../routes/terminal.js');
const KEY = 'live_terminals_v1';
const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

// One "process": a fresh copy of the terminal module with its own mock shells.
function load({ failSpawnFor = null } = {}) {
  const shells = [];
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(terminalPath, 'utf8'), {
    module: mod, __dirname: path.dirname(terminalPath), process, console, URL,
    setInterval, clearInterval, setTimeout, clearTimeout, Buffer,
    require(name) {
      if (name === '../lib/node-pty-runtime') return { repairSpawnHelperPermissions() {} };
      if (name === 'node-pty') return { spawn(shell, args, options) {
        if (failSpawnFor && options.cwd === failSpawnFor) throw new Error('spawn denied');
        const pty = { options, input: [], onData(fn) { this.data = fn; }, onExit(fn) { this.exit = fn; },
          write(text) { this.input.push(text); }, pause() {}, resume() {}, resize() {}, kill() { this.exit(); } };
        shells.push(pty);
        return pty;
      } };
      return require(name.startsWith('.') ? path.resolve(path.dirname(terminalPath), name) : name);
    },
  });
  const terminal = mod.exports;
  terminal.setHookEndpoint('http://127.0.0.1:4567/hooks/terminal-activity');
  terminal.setAttentionTerminals({ url: 'http://127.0.0.1:4567', issue: (t, id) => `att-${t}-${id}`, revoke() {} });
  return { terminal, shells };
}
class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close'); }
  history() { return this.sent.filter(Buffer.isBuffer).map(buffer => JSON.parse(buffer.toString())).find(message => message.type === 'history'); }
}
const attach = (terminal, taskId, id) => {
  const ws = new Socket();
  terminal.handleWs(ws, { url: `/terminal/ws?taskId=${taskId}&terminalId=${id}&clientId=page&proto=2` }, { login: 'owner' });
  return ws;
};
const stored = () => { const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY); return row ? JSON.parse(row.value) : {}; };
const setStored = value => db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(KEY, JSON.stringify(value));
// A timer that fires only when the test says so.
const manualTimer = () => {
  const timers = [];
  return { timers, setTimer: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer() {}, fire() { const timer = timers.shift(); timer.fn(); return timer; } };
};
const names = () => db.prepare('SELECT terminal_id FROM task_terminals').all();

test.beforeEach(() => { db.prepare('DELETE FROM system_state WHERE key = ?').run(KEY); });
test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const newTask = title => tasks.createTask('owner', { title });
const newTerminal = (terminal, task, options) => terminal.createTerminal(task.id, options).terminal_id;

test('a shell is remembered when it starts and forgotten when it exits, closes or is deleted; a restart in place keeps it', async () => {
  const { terminal, shells } = load();
  const delayed = manualTimer();
  terminal.setForgetTimer(delayed);
  const task = newTask('remember');
  const [a, b, c, d] = [1, 2, 3, 4].map(() => newTerminal(terminal, task));
  assert.deepEqual(stored(), {}, 'a terminal that never started a shell is not remembered');
  for (const id of [a, b, c, d]) attach(terminal, task.id, id);
  assert.deepEqual(Object.keys(stored()).sort(), [a, b, c, d].map(id => `${task.id}:${id}`).sort());
  shells[0].exit(); // the shell of `a` ended by itself
  await tick();
  assert.ok(stored()[`${task.id}:${a}`], 'not forgotten at once');
  delayed.fire();
  assert.ok(!stored()[`${task.id}:${a}`], 'exit');
  terminal.controlSession(task.id, 'close', b);
  assert.ok(!stored()[`${task.id}:${b}`], 'close');
  terminal.controlSession(task.id, 'delete', c);
  assert.ok(!stored()[`${task.id}:${c}`], 'delete');
  terminal.controlSession(task.id, 'restart-workdir', d);
  await tick();
  assert.ok(stored()[`${task.id}:${d}`], 'restart in place keeps it');
  terminal.closeTaskTerminals(task.id);
  assert.deepEqual(stored(), {}, 'closing the task forgets the rest');
  terminal.shutdownTerminals();
});

test('a script run is never remembered', () => {
  const { terminal } = load();
  const task = newTask('script');
  terminal.runScript(task.id, { title: 'job', script: 'true' });
  assert.deepEqual(stored(), {});
  terminal.shutdownTerminals();
});

for (const how of ['clean stop', 'crash']) {
  test(`what was live is still remembered after a ${how}, and the next process starts it with no page`, async () => {
    const first = load();
    const task = newTask(`restart ${how}`);
    const id = newTerminal(first.terminal, task);
    attach(first.terminal, task.id, id);
    if (how === 'clean stop') first.terminal.shutdownTerminals();
    await tick();
    assert.ok(stored()[`${task.id}:${id}`]);
    const second = load();
    const timer = manualTimer();
    const summary = second.terminal.restoreSessions({ ...timer, log() {} });
    assert.equal(second.shells.length, 0, 'nothing starts before the first timer');
    assert.equal(summary.restoring, 1);
    timer.fire();
    assert.equal(second.shells.length, 1);
    await summary.done;
    second.terminal.shutdownTerminals();
    first.terminal.shutdownTerminals();
  });
}

test('the order, the limit of 12, the pacing of 1.5 s, the 7-day rule and the skipped rows', async () => {
  const { terminal } = load();
  const task = newTask('many');
  const archived = newTask('archived');
  const moving = newTask('moving');
  const ids = Array.from({ length: 14 }, () => newTerminal(terminal, task));
  const old = newTerminal(terminal, task);
  const book = newTerminal(terminal, task, { agent: 'notebook' });
  const onArchived = newTerminal(terminal, archived);
  const onMoving = newTerminal(terminal, moving);
  const gone = 'no-such-terminal';
  db.prepare('UPDATE tasks SET archived_at = CURRENT_TIMESTAMP WHERE id = ?').run(archived.id);
  const now = Date.now();
  const value = {};
  ids.forEach((id, i) => { value[`${task.id}:${id}`] = now - 1000 * (i + 1); });
  value[`${task.id}:${old}`] = now - 8 * 24 * 3600 * 1000;
  value[`${task.id}:${book}`] = now - 10;
  value[`${archived.id}:${onArchived}`] = now - 20;
  value[`${moving.id}:${onMoving}`] = now - 30;
  value[`${task.id}:${gone}`] = now - 40;
  value['999999:default'] = now - 50;
  setStored(value);
  const move = require('../services/task-move');
  const realIsMoving = move.isMoving;
  move.isMoving = id => id === moving.id || realIsMoving(id);
  const second = load();
  const timer = manualTimer();
  const lines = [];
  const summary = second.terminal.restoreSessions({ ...timer, log: line => lines.push(line) });
  move.isMoving = realIsMoving;
  assert.equal(summary.remembered, 20);
  assert.equal(summary.restoring, 12);
  assert.equal(summary.waiting, 2);
  assert.deepEqual(summary.skipped, { 'older than 7 days': 1, notebook: 1, 'task archived': 1, 'task moving': 1, 'terminal gone': 1, 'task gone': 1 });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /20 remembered, 12 to restore .* 2 left for a page to open/);
  const delays = [];
  while (timer.timers.length) { delays.push(timer.fire().ms); }
  assert.deepEqual(delays, [0, ...Array(11).fill(1500)]);
  assert.equal(second.shells.length, 12);
  assert.deepEqual(second.shells.map(shell => shell.options.env.TA_HOOK_URL.split('terminal=')[1]), ids.slice(0, 12), 'most recently used first');
  const after = stored();
  assert.ok(after[`${task.id}:${ids[12]}`] && after[`${task.id}:${ids[13]}`], 'the ones over the limit stay remembered');
  assert.ok(!after[`${task.id}:${old}`] && !after[`${task.id}:${book}`] && !after[`${archived.id}:${onArchived}`] && !after[`${task.id}:${gone}`], 'what can never come back is forgotten');
  assert.equal(after[`${task.id}:${ids[0]}`], now - 1000, 'a restore does not renew the last use');
  await summary.done;
  second.terminal.shutdownTerminals();
  terminal.shutdownTerminals();
});

test('a restored shell has the environment of a page-started one; an agent terminal types its command once; a page that attaches gets that shell', async () => {
  const first = load();
  const task = newTask('agent');
  const sessionId = '11111111-2222-4333-8444-555555555555';
  const agent = newTerminal(first.terminal, task, { agent: 'claude', session_id: sessionId });
  const plain = newTerminal(first.terminal, task);
  attach(first.terminal, task.id, agent);
  attach(first.terminal, task.id, plain);
  first.terminal.shutdownTerminals();
  await tick();
  const second = load();
  const timer = manualTimer();
  const summary = second.terminal.restoreSessions({ ...timer, log() {} });
  timer.fire(); timer.fire();
  assert.equal(second.shells.length, 2);
  for (const shell of second.shells) {
    assert.match(shell.options.env.TA_HOOK_URL, /^http:\/\/127\.0\.0\.1:4567\/hooks\/terminal-activity\?task=/);
    assert.ok(shell.options.env.TA_HOOK_TOKEN);
    assert.match(shell.options.env.TA_ATTENTION_TOKEN, /^att-/);
    assert.equal(shell.options.cols, 220, 'the default size until a page reports its own');
  }
  const agentShell = second.shells.find(shell => shell.options.env.TA_HOOK_URL.endsWith(`terminal=${agent}`));
  const plainShell = second.shells.find(shell => shell.options.env.TA_HOOK_URL.endsWith(`terminal=${plain}`));
  assert.equal(agentShell.input.filter(text => /^claude /.test(text)).length, 1);
  assert.match(agentShell.input[0], new RegExp(`--(resume|session-id) ${sessionId}`));
  assert.deepEqual(plainShell.input, []);
  // A page opens both: no second shell, no second command, and the history message says restored.
  const ws = attach(second.terminal, task.id, agent);
  attach(second.terminal, task.id, plain);
  await tick();
  assert.equal(second.shells.length, 2);
  assert.equal(agentShell.input.filter(text => /^claude /.test(text)).length, 1);
  const history = ws.history();
  assert.equal(history.restored, true);
  assert.equal(history.boot_id, bootId);
  await summary.done;
  second.terminal.shutdownTerminals();
});

test('a shell a page starts is not restored: its history message has no restored flag, and carries the boot id', async () => {
  const { terminal } = load();
  const task = newTask('page');
  const id = newTerminal(terminal, task);
  const ws = attach(terminal, task.id, id);
  await tick();
  const history = ws.history();
  assert.equal(history.restored, undefined);
  assert.equal(history.boot_id, bootId);
  assert.equal(require('../services/update-manager').bootId, bootId, 'the version answer tells the same id');
  terminal.shutdownTerminals();
});

test('a terminal that fails to start is logged in one line and skipped; the restore runs once', async () => {
  const dir = path.join(root, 'broken-dir');
  fs.mkdirSync(dir);
  const first = load();
  const task = newTask('failing');
  db.prepare('UPDATE tasks SET work_dir = ? WHERE id = ?').run(dir, task.id);
  const bad = newTerminal(first.terminal, task);
  const good = newTerminal(first.terminal, newTask('fine'));
  const goodTask = db.prepare('SELECT task_id FROM task_terminals WHERE terminal_id = ?').get(good).task_id;
  const now = Date.now();
  setStored({ [`${task.id}:${bad}`]: now - 1, [`${goodTask}:${good}`]: now - 2 });
  const second = load({ failSpawnFor: dir });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  const timer = manualTimer();
  let summary;
  try {
    summary = second.terminal.restoreSessions({ ...timer, log() {} });
    assert.equal(second.terminal.restoreSessions({ ...timer, log() {} }), summary, 'a second call answers the first');
    while (timer.timers.length) timer.fire();
    assert.deepEqual(await summary.done, { started: 1, running: 0, failed: 1 });
  } finally { console.warn = originalWarn; }
  assert.equal(timer.timers.length, 0);
  assert.equal(second.shells.length, 1);
  assert.equal(warnings.filter(line => line.includes('[terminal] restore of')).length, 1);
  assert.ok(stored()[`${task.id}:${bad}`], 'a failed start stays remembered for the next restart');
  second.terminal.shutdownTerminals();
  first.terminal.shutdownTerminals();
});

test('a terminal opened by a page before its turn is left alone', async () => {
  const first = load();
  const task = newTask('race');
  const id = newTerminal(first.terminal, task);
  attach(first.terminal, task.id, id);
  first.terminal.shutdownTerminals();
  await tick();
  const second = load();
  const timer = manualTimer();
  const summary = second.terminal.restoreSessions({ ...timer, log() {} });
  attach(second.terminal, task.id, id);
  timer.fire();
  assert.equal(second.shells.length, 1);
  assert.deepEqual(await summary.done, { started: 0, running: 1, failed: 0 });
  second.terminal.shutdownTerminals();
});

test('/v1/info lists terminal:restore', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../routes/engine-v1.js'), 'utf8');
  assert.match(source, /'terminal:restore'/);
});

test('a shell that ends by itself is forgotten after the delay only if the service lives on and the terminal has no new shell', async () => {
  const { terminal, shells } = load();
  const delayed = manualTimer();
  terminal.setForgetTimer({ ...delayed, delayMs: 1500 });
  const task = newTask('delay');
  const [stop, live, again] = [1, 2, 3].map(() => newTerminal(terminal, task));
  for (const id of [stop, live, again]) attach(terminal, task.id, id);
  for (const shell of shells) shell.exit();
  await tick();
  assert.equal(delayed.timers.length, 3);
  assert.equal(delayed.timers[0].ms, 1500);
  assert.equal(Object.keys(stored()).length, 3, 'nothing is forgotten before the delay');
  // The new shell of `again` starts before its timer fires.
  attach(terminal, task.id, again);
  // `stop`: the service is stopping (pm2 killed the shells first); its timer finds the flag, the other two are checked after the stop too.
  const timers = [...delayed.timers];
  delayed.timers.length = 0;
  timers[1].fn(); // `live`: the service lives on
  assert.ok(!stored()[`${task.id}:${live}`], 'the service lives on: forgotten after the delay');
  timers[2].fn(); // `again`: a new shell
  assert.ok(stored()[`${task.id}:${again}`], 'a new shell in the meantime: remembered');
  terminal.markStopping();
  timers[0].fn();
  assert.ok(stored()[`${task.id}:${stop}`], 'stopping set in the meantime: remembered');
  terminal.shutdownTerminals();
});

test('exit then a stop within the delay: still remembered and restored at the next start', async () => {
  const first = load();
  const delayed = manualTimer();
  first.terminal.setForgetTimer(delayed);
  const task = newTask('tree kill');
  const id = newTerminal(first.terminal, task);
  attach(first.terminal, task.id, id);
  first.shells[0].exit(); // the shell dies from the tree kill before the server's handler runs
  await tick();
  // the process exits: the timer never fires
  const second = load();
  const timer = manualTimer();
  const summary = second.terminal.restoreSessions({ ...timer, log() {} });
  assert.equal(summary.restoring, 1);
  timer.fire();
  assert.equal(second.shells.length, 1);
  await summary.done;
  second.terminal.shutdownTerminals();
});
