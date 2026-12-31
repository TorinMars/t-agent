// `tcli session` ("tcli session" in docs/design/tcli.md): the CLI (scripts/tcli-session.js) spawned as a terminal runs it, against the relay
// (routes/tcli-session.js) over the real services (services/session-messages.js, services/session-directory.js, services/prompt-delivery.js) on fake terminals,
// and a second engine "K01" over HTTP (GET /v1/tcli/sessions and the prompt host's /v1/attention/prompt-runs, followed by remotePrompts of
// services/attention-main.js). Covered: the targets (ids, the engine prefix, unique and ambiguous titles, self), every state (idle, busy within and past the
// wait, stopped -> started, deleted -> resumed in a new terminal, deleted without its conversation -> a new one with the note, archived, task gone), --no-open,
// a shell with and without --shell, the owner rule, the limits, the origin line, cancel (Ctrl-C), the record, --json and the exit codes, the relay's gate and
// the record on the T-Attention task.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');

const { createSessionDirectory, engineSessionsHandler } = require('../services/session-directory');
const { createSessionMessages, recordOnSessionTask, originLine } = require('../services/session-messages');
const { createPromptDelivery, NOT_RESUMED } = require('../services/prompt-delivery');
const { createPromptHost } = require('../services/attention-prompt-host');
const { remotePrompts } = require('../services/attention-main');
const { createEngineAttentionRouter } = require('../routes/attention');
const { createSessionRelayRouter } = require('../routes/tcli-session');

const TCLI = path.join(__dirname, '..', 'scripts', 'tcli.js');
const CONV = id => `${id}-1111-2222-3333-444444444444`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const quiet = { warn() {}, log() {}, info() {} };

// One engine of fake terminals: `terms` holds `<task>:<terminal>` -> { title, agent ('claude' | null), state ('idle' | 'busy' | 'stopped'), conversation }.
// A session that is opened or started is busy, then idle after `readyMs`.
function fakeEngine(t, name, { readyMs = 40 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t-agent-tcli-session-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(path.join(dir, 'db.sqlite'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo', user_id TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, archived_at TEXT);
    CREATE TABLE task_terminals (task_id INTEGER NOT NULL, terminal_id TEXT NOT NULL, title TEXT NOT NULL, PRIMARY KEY (task_id, terminal_id));
    CREATE TABLE task_default_terminal_removed (task_id INTEGER PRIMARY KEY);
    CREATE TABLE task_links (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, added_by TEXT NOT NULL DEFAULT '');
    CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME);`);
  const engine = { name, db, terms: new Map(), conversations: new Set(), sent: [], opened: [], started: [], seq: 0 };
  engine.task = (id, title, { user = 'me', archived = false } = {}) => db.prepare('INSERT INTO tasks (id, title, user_id, archived_at) VALUES (?, ?, ?, ?)').run(id, title, user, archived ? '2026-12-01T00:00:00.000Z' : null);
  engine.term = (task, id, { title = id, agent = 'claude', state = 'idle', conversation = agent ? CONV(`${task}${id}`.replace(/[^0-9a-z]/g, '').padEnd(8, '0').slice(0, 8)) : null } = {}) => {
    engine.terms.set(`${task}:${id}`, { title, agent, state, conversation });
    if (conversation) engine.conversations.add(conversation);
    db.prepare('INSERT OR REPLACE INTO task_terminals (task_id, terminal_id, title) VALUES (?, ?, ?)').run(task, id, title);
    return engine.terms.get(`${task}:${id}`);
  };
  const ready = entry => setTimeout(() => { entry.state = 'idle'; }, readyMs);
  const terms = engine.terms;
  const agentSession = (task, id) => { const entry = terms.get(`${task}:${id}`); return entry && entry.agent === 'claude' && entry.conversation ? { agent: 'claude', id: entry.conversation } : null; };
  engine.terminals = {
    listTerminals: task => [...terms].filter(([key]) => key.startsWith(`${task}:`)).map(([key, entry]) => ({ terminal_id: key.split(':')[1], title: entry.title, ...(entry.agent ? { agent: entry.agent } : {}) })),
    promptState: (task, id) => (terms.get(`${task}:${id}`) || { state: 'gone' }).state,
    terminalSince: (task, id) => ((terms.get(`${task}:${id}`) || {}).state === 'stopped' ? null : Date.UTC(2026, 11, 10, 8, 0, 0)),
    deliverySessions: { agentSession, conversationExists: (task, id) => engine.conversations.has(id) },
  };
  engine.sessions = {
    taskState: task => { const row = db.prepare('SELECT archived_at FROM tasks WHERE id = ?').get(Number(task)); return !row ? 'gone' : row.archived_at ? 'archived' : 'ok'; },
    inspect: (task, id) => { const entry = terms.get(`${task}:${id}`); return entry ? { state: entry.state, agent: entry.agent } : { state: 'gone', agent: null }; },
    conversationExists: (task, id) => engine.conversations.has(id),
    openSession: (task, { title, resumeId, replaces }) => {
      const id = `new${++engine.seq}`;
      engine.opened.push({ task, id, title, resumeId, replaces });
      const entry = engine.term(task, id, { title: title || id, state: 'busy', conversation: resumeId || CONV(`fresh00${engine.seq}`.slice(0, 8)) });
      ready(entry);
      return { terminal_id: id, title, resumed: Boolean(resumeId) };
    },
    startTerminal: (task, id) => { const entry = terms.get(`${task}:${id}`); engine.started.push(id); entry.state = 'busy'; ready(entry); return true; },
    send: (task, id, text) => { engine.sent.push({ task: Number(task), terminal: id, text }); return true; },
    agentSession,
    onActivity: () => () => {},
  };
  engine.directory = createSessionDirectory({ db, terminals: engine.terminals });
  engine.delivery = createPromptDelivery({ sessions: engine.sessions, pollMs: 15 });
  return engine;
}

async function listen(t, app) {
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

// A fetch request with the shape of services/remote-client.js request.
async function request(baseUrl, route, token, opts = {}) {
  const response = await fetch(baseUrl + route, {
    method: opts.method || 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(opts.timeoutMs || 30000),
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!response.ok) throw Object.assign(new Error(body && /^[A-Z0-9_]+$/.test(body.error || '') ? body.error : `REMOTE_HTTP_${response.status}`), { statusCode: response.status, peerBody: body });
  if (!text) throw new Error('INVALID_REMOTE_RESPONSE');
  return body;
}

// The second engine K01: its sessions route and its prompt host, behind a bearer token.
async function remoteEngine(t) {
  const k01 = fakeEngine(t, 'K01');
  const app = express();
  const auth = (req, res, next) => (req.get('Authorization') === 'Bearer k01-token' ? (req.engineAuth = { scopes: new Set(['*']) }, next()) : res.status(401).json({ error: 'UNAUTHORIZED' }));
  app.get('/v1/tcli/sessions', auth, (req, res, next) => (k01.old ? res.status(404).json({ error: 'NOT_FOUND' }) : next()), engineSessionsHandler({ directory: k01.directory, owner: () => 'me' }));
  k01.host = createPromptHost({ delivery: k01.delivery });
  app.use('/v1/attention', createEngineAttentionRouter({ service: {}, authenticate: auth, promptHost: () => k01.host }));
  k01.base = await listen(t, app);
  return k01;
}

// This engine T01 with its relay, the caller's own terminal 1:t-me, and K01 linked.
async function network(t, { limits, record } = {}) {
  const t01 = fakeEngine(t, 'T01');
  const k01 = await remoteEngine(t);
  t01.task(1, 'Planner');
  t01.term(1, 't-me', { title: 'Lead' });
  const peer = { id: 'link-k01', name: 'K01', online: true, instanceId: 'engine-k01', baseUrl: k01.base, token: 'k01-token' };
  t01.peerOwners = [];
  t01.records = [];
  t01.messages = createSessionMessages({
    directory: t01.directory, delivery: t01.delivery,
    remote: remotePrompts({ serviceLinks: { peers: () => [peer] }, request, instance: () => 'engine-t01', waitS: 1, retryMs: 50, log: quiet }).adapter,
    peers: owner => { t01.peerOwners.push(owner); return [peer]; },
    request, identity: () => ({ instance_id: 'engine-t01', name: 'T01' }),
    record: record || (async entry => { t01.records.push(entry); return true; }),
    senderNames: (task, terminal) => ({ task_title: task === 1 ? 'Planner' : '', title: terminal === 't-me' ? 'Lead' : terminal }),
    ...(limits ? { limits } : {}), log: quiet,
  });
  const app = express();
  app.use('/api/tcli', createSessionRelayRouter({ db: t01.db, verifyToken: (task, terminal, token) => token === `tok-${task}-${terminal}`, isLocal: () => true, messages: t01.messages }));
  app.use((req, res) => res.status(418).json({ error: 'PASSED_ON' }));
  t01.base = await listen(t, app);
  return { t01, k01, peer };
}

// The CLI as a terminal runs it. -> { code, stdout, stderr, child }
function cli(base, args, { input, task = 1, terminal = 't-me', token, onStderr } = {}) {
  const child = spawn(process.execPath, [TCLI, ...args], {
    env: { PATH: process.env.PATH, TA_HOOK_URL: `${base}/api/hook?task=${task}&terminal=${terminal}`, TA_HOOK_TOKEN: token || `tok-${task}-${terminal}` },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; if (onStderr) onStderr(stderr, child); });
  child.stdin.end(input === undefined ? undefined : input);
  const done = new Promise(resolve => child.on('close', code => resolve({ code, stdout, stderr })));
  done.child = child;
  return done;
}

// The same CLI in this process (tcli's main() with the terminal's environment): faster than a child, for the cases that need no signal.
function inproc(base, args, { input, task = 1, terminal = 't-me', token, onStderr } = {}) {
  const { Readable } = require('node:stream');
  let stdout = '';
  let stderr = '';
  const out = { write: text => { stdout += text; return true; } };
  const err = { write: text => { stderr += text; if (onStderr) onStderr(stderr); return true; } };
  const stdin = input === undefined ? Object.assign(Readable.from([]), { isTTY: true }) : Readable.from([Buffer.from(input)]);
  const env = { PATH: process.env.PATH, TA_HOOK_URL: `${base}/api/hook?task=${task}&terminal=${terminal}`, TA_HOOK_TOKEN: token || `tok-${task}-${terminal}` };
  return require('../scripts/tcli.js').main(args, { env, stdin, stdout: out, stderr: err, cwd: process.cwd() }).then(code => ({ code, stdout, stderr }));
}

test('list: the sessions of this engine and of K01, with state, agent and the caller marked; archived and deleted ones only with --all', async t => {
  const { t01, k01 } = await network(t);
  t01.task(2, 'Build server');
  t01.term(2, 't-fix', { title: 'Fix tests', state: 'busy' });
  t01.term(2, 'default', { title: 'Terminal 1', agent: null });
  t01.task(3, 'Old work', { archived: true });
  t01.term(3, 't-old', { title: 'Old' });
  t01.task(4, 'Someone else', { user: 'bob' });
  t01.term(4, 't-bob', { title: 'Bob' });
  k01.task(5, 'Docs');
  k01.term(5, 't-k', { title: 'Writer', state: 'stopped' });
  t01.directory.noteDeleted({ task_id: 2, terminal_id: 't-gone', title: 'Earlier', agent: 'claude', agent_session: { agent: 'claude', id: CONV('aaaaaaaa') } });

  const plain = await cli(t01.base, ['session', 'list']);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^T01\/1:t-me {2}idle {2}claude, this session/m);
  assert.match(plain.stdout, /^T01\/2:t-fix {2}busy {2}claude/m);
  assert.match(plain.stdout, /^ {2}Build server \/ Fix tests$/m);
  assert.match(plain.stdout, /^T01\/2:default {2}idle {2}shell/m);
  assert.match(plain.stdout, /^K01\/5:t-k {2}stopped {2}claude$/m);
  assert.ok(!plain.stdout.includes('Old work') && !plain.stdout.includes('t-gone'), 'archived and deleted only with --all');
  assert.ok(!plain.stdout.includes('Bob'), 'another person\'s sessions are never listed');
  assert.deepEqual([...new Set(t01.peerOwners)], ['me'], 'the linked engines are those of the caller\'s owner');

  const all = await inproc(t01.base, ['session', 'list', '--all', '--json']);
  const answer = JSON.parse(all.stdout);
  const gone = answer.sessions.find(entry => entry.terminal_id === 't-gone');
  assert.deepEqual([gone.state, gone.resumable, gone.target], ['deleted', false, 'T01/2:t-gone'], 'a deleted terminal whose transcript is gone cannot be resumed');
  assert.ok(answer.sessions.some(entry => entry.terminal_id === 't-old' && entry.task_archived === true));
  assert.deepEqual(answer.engines.map(engine => [engine.name, engine.local, engine.online]), [['T01', true, true], ['K01', false, true]]);

  const filtered = await inproc(t01.base, ['session', 'list', '--task', 'build', '--engine', 'T01']);
  assert.equal(filtered.stdout.split('\n').filter(line => /^T01\//.test(line)).length, 2);

  k01.old = true;
  const old = await inproc(t01.base, ['session', 'list']);
  assert.equal(old.code, 0);
  assert.match(old.stdout, /Not listed: K01 needs an update of T-Agent for tcli session \(ENGINE_NEEDS_UPDATE\)/);
  assert.equal((await inproc(t01.base, ['session', 'list', '--engine', 'K01'])).code, 4, 'the engine that was asked for could not answer');
});

test('send to an idle session by title: typed at once with the origin line, recorded, and the CLI says where it went', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  const target = t01.term(2, 't-fix', { title: 'Fix tests' });
  const result = await cli(t01.base, ['session', 'send', 'build server', 'The', 'API', 'changed.']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'Sent to T01/Build server / Fix tests (2:t-fix)');
  assert.equal(t01.sent.length, 1);
  const origin = originLine({ engine: 'T01', taskId: 1, terminalId: 't-me', taskTitle: 'Planner', terminalTitle: 'Lead' });
  assert.equal(t01.sent[0].text, `${origin}\nThe API changed.`);
  assert.match(origin, /^\[Message via tcli from "Planner \/ Lead" \(T01\/1:t-me\); answer with tcli session send if a reply is wanted\]$/);
  assert.equal(t01.records.length, 1);
  assert.equal(t01.records[0].conversation, target.conversation);
  assert.match(t01.records[0].text, /^Message from Planner \/ Lead \(T01\/1:t-me\) via tcli: The API changed\.$/);

  // --plain leaves the origin line out; a file and stdin are the same text.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tcli-session-file-')), 'note.md');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  fs.writeFileSync(file, 'line one\nline two\n');
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-fix', '--file', file, '--plain'])).code, 0);
  assert.equal(t01.sent[1].text, 'line one\nline two');
  const json = await inproc(t01.base, ['session', 'send', 'Build server / Fix tests', '-', '--json'], { input: 'from stdin\n' });
  assert.equal(json.code, 0, json.stderr);
  const view = JSON.parse(json.stdout);
  assert.deepEqual([view.state, view.terminal_id, view.target.engine, view.target.task_title, view.recorded], ['sent', 't-fix', 'T01', 'Build server', true]);
  assert.ok(t01.sent[2].text.endsWith('\nfrom stdin'));
  // `/rename <name>` is a command for the session: typed as it is, so it renames.
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-fix', '/rename', 'New name'])).code, 0);
  assert.equal(t01.sent[3].text, '/rename New name');
});

test('targets: an unknown, an ambiguous and the caller\'s own session; usage errors', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  t01.term(2, 't-a', { title: 'Same' });
  t01.term(2, 't-b', { title: 'Same' });
  const unknown = await inproc(t01.base, ['session', 'send', 'Nothing like it', 'hi']);
  assert.equal(unknown.code, 3);
  assert.match(unknown.stderr, /No session matches "Nothing like it"; see tcli session list \(SESSION_NOT_FOUND\)/);
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-zzz', 'hi'])).code, 3);
  const ambiguous = await inproc(t01.base, ['session', 'send', 'Same', 'hi']);
  assert.equal(ambiguous.code, 3);
  assert.match(ambiguous.stderr, /2 sessions match "Same"; name one by its id \(SESSION_AMBIGUOUS\)/);
  assert.match(ambiguous.stderr, /^ {2}T01\/2:t-a {2}idle {2}Build server \/ Same$/m);
  const ambiguousJson = await inproc(t01.base, ['session', 'send', 'Build server', 'hi', '--json']);
  assert.equal(ambiguousJson.code, 3);
  assert.equal(JSON.parse(ambiguousJson.stderr).candidates.length, 2);
  for (const target of ['1:t-me', 'T01/1:t-me', 'Planner / Lead']) {
    const self = await inproc(t01.base, ['session', 'send', target, 'hi']);
    assert.equal(self.code, 6, target);
    assert.match(self.stderr, /SESSION_SELF/);
  }
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-a'])).code, 1, 'no text');
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-a', 'x', '--wait', '241'])).code, 1);
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-a', 'x'.repeat(4001)])).code, 1);
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-a', 'x', '--file', 'nope.md'])).code, 1, 'two sources');
  const near = await inproc(t01.base, ['session', 'send', '2:t-a', 'x'.repeat(3990)]);
  assert.equal(near.code, 1, 'the origin line counts');
  assert.match(near.stderr, /with its origin line; at most 4000 \(shorten it, or add --plain\) \(TEXT_TOO_LONG\)/);
  assert.equal(t01.sent.length, 0, 'nothing was typed');
});

test('the owner rule: another person\'s task is not found by id or by title', async t => {
  const { t01 } = await network(t);
  t01.task(4, 'Bob task', { user: 'bob' });
  t01.term(4, 't-bob', { title: 'Bob' });
  assert.equal((await inproc(t01.base, ['session', 'send', '4:t-bob', 'hi'])).code, 3);
  assert.equal((await inproc(t01.base, ['session', 'send', 'Bob task', 'hi'])).code, 3);
  assert.equal(t01.sent.length, 0);
});

test('a busy session: waited for until it is idle; --wait 0 fails at once with exit 5', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  const entry = t01.term(2, 't-fix', { title: 'Fix tests', state: 'busy' });
  const now = await inproc(t01.base, ['session', 'send', '2:t-fix', 'hi', '--wait', '0']);
  assert.equal(now.code, 5);
  assert.match(now.stderr, /busy and --wait is 0: the message was not sent \(BUSY\)/);
  let waited = false;
  const result = await inproc(t01.base, ['session', 'send', '2:t-fix', 'later'], { onStderr: text => {
    if (waited || !text.includes('Ctrl-C cancels')) return;
    waited = true;
    assert.equal(t01.sent.length, 0, 'not typed into a busy session');
    entry.state = 'idle';
  } });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /Waiting for T01\/Build server \/ Fix tests to be idle \(until \d\d:\d\d\)\. Ctrl-C cancels\./);
  assert.equal(t01.sent.length, 1);
});

test('a session that shows a question or is starting: not sent, with its own error', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  const entry = t01.term(2, 't-fix', { title: 'Fix tests', state: 'busy' });
  entry.notReady = 'trust';
  const inspect = t01.sessions.inspect;
  t01.sessions.inspect = (task, id) => ({ ...inspect(task, id), notReady: entry.notReady });
  const result = await inproc(t01.base, ['session', 'send', '2:t-fix', 'hi', '--wait', '0']);
  assert.equal(result.code, 5);
  assert.match(result.stderr, /not ready for input \(it is starting or shows a question\): the message was not sent \(NOT_READY\)/);
  assert.equal(t01.sent.length, 0);
});

test('a busy session past the wait ends as busy_timeout (exit 5 in the CLI)', async () => {
  const clock = { now: Date.UTC(2026, 11, 10, 9, 0, 0) };
  const sent = [];
  const sessions = {
    taskState: () => 'ok', inspect: () => ({ state: 'busy', agent: 'claude' }), conversationExists: () => true, openSession: () => null, startTerminal: () => true,
    send: (task, terminal, text) => { sent.push(text); return true; }, agentSession: () => null,
  };
  const directory = { list: () => [{ task_id: 2, task_title: 'Build', task_archived: false, terminal_id: 't-fix', title: 'Fix', agent: 'claude', state: 'busy', conversation: null, last_activity: null }] };
  const messages = createSessionMessages({ directory, delivery: createPromptDelivery({ sessions, now: () => clock.now, pollMs: 10 }), identity: () => ({ instance_id: 'i', name: 'T01' }), now: () => clock.now, log: quiet });
  const caller = { owner: 'me', task_id: 1, terminal_id: 't-me' };
  const { run_id: id } = await messages.send(caller, { target: '2:t-fix', text: 'hi', wait_min: 1 });
  await sleep(40);
  assert.equal((await messages.status(caller, id)).state, 'waiting');
  clock.now += 61_000;
  const view = await messages.status(caller, id, 2000);
  assert.deepEqual([view.state, view.reason, view.minutes], ['failed', 'busy_timeout', 1]);
  assert.equal(sent.length, 0);
  const { REASONS, CODES } = require('../scripts/tcli-session');
  assert.equal(REASONS.busy_timeout[1], CODES.notNow);
  assert.equal(await messages.status({ ...caller, terminal_id: 'other' }, id), null, 'a run is only its own terminal\'s');
});

test('not running: a stopped session is started again; --no-open fails with exit 5 and opens nothing', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  t01.term(2, 't-fix', { title: 'Fix tests', state: 'stopped' });
  const refused = await inproc(t01.base, ['session', 'send', '2:t-fix', 'hi', '--no-open']);
  assert.equal(refused.code, 5);
  assert.match(refused.stderr, /not running and --no-open was given: the message was not sent \(NOT_OPEN\)/);
  assert.deepEqual(t01.started, []);
  const result = await inproc(t01.base, ['session', 'send', '2:t-fix', 'hi']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(t01.started, ['t-fix']);
  assert.match(result.stdout.trimEnd(), /^Sent to T01\/Build server \/ Fix tests \(2:t-fix\)\nIt was not running: it was opened again and resumed its conversation\.$/);
});

test('a deleted terminal: its conversation continues in a new terminal; without its transcript a new conversation starts with the note', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  const conversation = CONV('bbbbbbbb');
  t01.conversations.add(conversation);
  t01.directory.noteDeleted({ task_id: 2, terminal_id: 't-old', title: 'Fix tests', agent: 'claude', agent_session: { agent: 'claude', id: conversation } });
  assert.equal(t01.directory.noteDeleted({ task_id: 2, terminal_id: 't-sh', title: 'sh', agent: null, agent_session: null }), false, 'a shell is not kept');
  const listed = JSON.parse((await inproc(t01.base, ['session', 'list', '--all', '--json'])).stdout).sessions.find(entry => entry.terminal_id === 't-old');
  assert.deepEqual([listed.state, listed.resumable], ['deleted', true]);
  const resumed = await inproc(t01.base, ['session', 'send', '2:t-old', 'carry on']);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.deepEqual(t01.opened.map(entry => [entry.resumeId, entry.replaces, entry.title]), [[conversation, 't-old', 'Fix tests']]);
  assert.match(resumed.stdout.trimEnd(), /^Sent to T01\/Build server \/ Fix tests \(2:new1\)\nIts terminal was deleted: the conversation continues in a new terminal, new1\.$/);
  assert.ok(t01.sent[0].text.endsWith('\ncarry on') && !t01.sent[0].text.startsWith(NOT_RESUMED));

  t01.directory.noteDeleted({ task_id: 2, terminal_id: 't-lost', title: 'Lost', agent: 'claude', agent_session: { agent: 'claude', id: CONV('cccccccc') } });
  const fresh = await inproc(t01.base, ['session', 'send', '2:t-lost', 'start over', '--json']);
  assert.equal(fresh.code, 0, fresh.stderr);
  const view = JSON.parse(fresh.stdout);
  assert.deepEqual([view.rebound, view.resumed, view.rebound_from], [true, false, 't-lost']);
  assert.ok(t01.sent[1].text.startsWith(NOT_RESUMED), 'the note comes first');
  assert.equal(t01.opened[1].resumeId, null);
});

test('refused: a shell without --shell, an archived task; a task that went away while waiting is exit 3', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  t01.term(2, 'default', { title: 'Terminal 1', agent: null });
  const shell = await inproc(t01.base, ['session', 'send', '2:default', 'ls']);
  assert.equal(shell.code, 6);
  assert.match(shell.stderr, /plain shell: the text would run as a command\. Add --shell only when the user asked for a command there \(SESSION_SHELL\)/);
  const allowed = await inproc(t01.base, ['session', 'send', '2:default', 'ls -la', '--shell']);
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.deepEqual(t01.sent, [{ task: 2, terminal: 'default', text: 'ls -la' }], 'a shell gets no origin line');
  assert.equal(t01.records.length, 0, 'a shell has no conversation to note it on');

  t01.task(3, 'Old work', { archived: true });
  t01.term(3, 't-old', { title: 'Old' });
  const archived = await inproc(t01.base, ['session', 'send', '3:t-old', 'hi']);
  assert.equal(archived.code, 6);
  assert.match(archived.stderr, /The task "Old work" is archived; restore it first\. tcli never makes a new task \(SESSION_TASK_ARCHIVED\)/);

  t01.task(4, 'Short lived');
  const busy = t01.term(4, 't-x', { title: 'X', state: 'busy' });
  const gone = await inproc(t01.base, ['session', 'send', '4:t-x', 'hi'], { onStderr: text => {
    if (!text.includes('Ctrl-C cancels') || busy.state === 'idle') return;
    t01.db.prepare('DELETE FROM tasks WHERE id = 4').run();
    busy.state = 'idle';
  } });
  assert.equal(gone.code, 3);
  assert.match(gone.stderr, /The task is gone: the message was not sent \(TASK_GONE\)/);
});

test('Ctrl-C cancels a message that waits: nothing is typed afterwards and the exit code is 130', async t => {
  const { t01 } = await network(t);
  t01.task(2, 'Build server');
  const entry = t01.term(2, 't-fix', { title: 'Fix tests', state: 'busy' });
  let signalled = false;
  const result = await cli(t01.base, ['session', 'send', '2:t-fix', 'hi'], { onStderr: (text, child) => { if (!signalled && text.includes('Ctrl-C cancels')) { signalled = true; child.kill('SIGINT'); } } });
  assert.equal(result.code, 130, result.stderr);
  assert.match(result.stderr, /Cancelling\.\.\.\ntcli: Cancelled: the message was not sent \(CANCELLED\)/);
  entry.state = 'idle';
  await sleep(200);
  assert.equal(t01.sent.length, 0);
});

test('the limits: a sender gets 429 past its per-minute limit and per target pair (exit 7, with the time to wait)', async t => {
  const { t01 } = await network(t, { limits: { senderPerMinute: 3, senderPerHour: 60, pairPerHour: 2 } });
  t01.task(2, 'Build server');
  t01.term(2, 't-a', { title: 'A' });
  t01.term(2, 't-b', { title: 'B' });
  t01.term(2, 't-c', { title: 'C' });
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-a', 'one'])).code, 0);
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-a', 'two'])).code, 0);
  const pair = await inproc(t01.base, ['session', 'send', '2:t-a', 'three']);
  assert.equal(pair.code, 7);
  assert.match(pair.stderr, /This session sent 2 messages in an hour to one session .*wait \d+ s, and do not answer an answer in a loop \(SESSION_RATE_LIMITED\)/);
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-b', 'four'])).code, 0);
  const sender = await inproc(t01.base, ['session', 'send', '2:t-c', 'five', '--json']);
  assert.equal(sender.code, 7);
  const body = JSON.parse(sender.stderr);
  assert.deepEqual([body.error, body.window, body.exit], ['SESSION_RATE_LIMITED', 'a minute', 7]);
  assert.ok(body.retry_after >= 1 && body.retry_after <= 60);
  // Another sender terminal has its own count.
  t01.term(1, 't-two', { title: 'Second' });
  assert.equal((await inproc(t01.base, ['session', 'send', '2:t-c', 'six'], { terminal: 't-two' })).code, 0);
  assert.equal(t01.sent.length, 4);
});

test('another engine: a message by K01/<task>:<terminal> or by title is delivered there through its prompt host, waiting and opening as here', async t => {
  const { t01, k01 } = await network(t);
  k01.task(5, 'Docs');
  const writer = k01.term(5, 't-k', { title: 'Writer', state: 'busy' });
  const pending = cli(t01.base, ['session', 'send', 'K01/5:t-k', 'review the page', '--json']);
  await sleep(300);
  assert.equal(k01.sent.length, 0);
  writer.state = 'idle';
  const result = await pending;
  assert.equal(result.code, 0, result.stderr);
  const view = JSON.parse(result.stdout);
  assert.deepEqual([view.state, view.target.engine, view.target.instance_id, view.terminal_id], ['sent', 'K01', 'engine-k01', 't-k']);
  assert.match(k01.sent[0].text, /^\[Message via tcli from "Planner \/ Lead" \(T01\/1:t-me\); .*\]\nreview the page$/);
  assert.equal(t01.records[0].conversation, writer.conversation, 'recorded by the sending engine on the target conversation');

  writer.state = 'stopped';
  const started = await inproc(t01.base, ['session', 'send', 'Docs', 'again']);
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stdout, /^Sent to K01\/Docs \/ Writer \(5:t-k\)\nIt was not running: it was opened again/);
  assert.deepEqual(k01.started, ['t-k']);

  writer.state = 'stopped';
  const refused = await inproc(t01.base, ['session', 'send', 'K01/5:t-k', 'x', '--no-open']);
  assert.equal(refused.code, 5, refused.stderr);
  assert.match(refused.stderr, /NOT_OPEN/);

  k01.old = true;
  const old = await inproc(t01.base, ['session', 'send', 'K01/5:t-k', 'x']);
  assert.equal(old.code, 4);
  assert.match(old.stderr, /K01 needs an update of T-Agent for tcli session \(ENGINE_NEEDS_UPDATE\)/);
});

test('another engine that is offline: exit 4 for its ids; a title search says it was not searched', async t => {
  const { t01, peer } = await network(t);
  peer.online = false;
  const byId = await inproc(t01.base, ['session', 'send', 'K01/5:t-k', 'x']);
  assert.equal(byId.code, 4);
  assert.match(byId.stderr, /K01 is offline \(ENGINE_OFFLINE\)/);
  const byTitle = await inproc(t01.base, ['session', 'send', 'Docs', 'x']);
  assert.equal(byTitle.code, 3);
  assert.match(byTitle.stderr, /not searched: K01 is offline/);
});

test('the relay: a request without the terminal headers goes on, a wrong token is 403, a scheduled script\'s grant is refused, help works anywhere', async t => {
  const { t01 } = await network(t);
  assert.equal((await fetch(`${t01.base}/api/tcli/sessions`)).status, 418, 'passed on to the next routes');
  const wrong = await cli(t01.base, ['session', 'list'], { token: 'nope' });
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /TCLI_AUTH_INVALID/);
  const grants = { verify: () => ({ grant: { id: 'g1', task_id: 1, item_title: 'Nightly' } }), allows: () => true };
  const app = express();
  app.use('/api/tcli', createSessionRelayRouter({ db: t01.db, verifyToken: () => false, isLocal: () => true, messages: t01.messages, grants }));
  const base = await listen(t, app);
  const refused = await fetch(`${base}/api/tcli/sessions`, { headers: { 'X-T-Agent-Grant': 'tsg_x' } });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'TCLI_GRANT_SCOPE');
  const help = await new Promise(resolve => {
    const child = spawn(process.execPath, [TCLI, 'session', 'help'], { env: { PATH: process.env.PATH } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('close', code => resolve({ code, out }));
  });
  assert.equal(help.code, 0);
  for (const line of help.out.split('\n')) assert.ok(line.length <= 50, `a help line fits a phone: ${line}`);
});

test('the record: a note on the T-Attention task of the conversation (here or through the main engine); none without that task', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tcli-session-attention-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(path.join(dir, 'db.sqlite'));
  t.after(() => db.close());
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  const service = require('../services/attention').createAttentionService({ db });
  const item = service.create({ title: 'Claude session', external_ref: `claude:${CONV('dddddddd')}`, source: 'claude' });
  const local = recordOnSessionTask({ main: () => ({ mode: () => 'local' }), service: () => service });
  assert.equal(await local({ conversation: CONV('dddddddd'), text: 'Message from A / B (T01/1:t) via tcli: hi' }), true);
  const events = service.events(item.id);
  assert.ok(events.some(event => event.type === 'activity' && event.data && event.data.kind === 'note' && /via tcli: hi/.test(event.data.text)), JSON.stringify(events));
  assert.equal(await local({ conversation: CONV('eeeeeeee'), text: 'x' }), false, 'no task, nothing is made');
  assert.equal(service.getByRef(`claude:${CONV('eeeeeeee')}`), null);

  const calls = [];
  const through = recordOnSessionTask({
    main: () => ({ mode: () => 'through', handle: async call => { calls.push(`${call.method} ${call.path}`); return call.method === 'GET' ? { status: 200, body: { item: { id: 77 } } } : { status: 200, body: {} }; } }),
    service: () => { throw new Error('not used'); },
  });
  assert.equal(await through({ conversation: CONV('dddddddd'), text: 'x' }), true);
  assert.deepEqual(calls, [`GET /by-ref/${encodeURIComponent(`claude:${CONV('dddddddd')}`)}`, 'PATCH /77']);
});

test('GET /v1/tcli/sessions lists only the tasks the link may see, also for one task id', async t => {
  const k01 = fakeEngine(t, 'K01');
  k01.task(5, 'Seen');
  k01.term(5, 't-a', { title: 'A' });
  k01.task(6, 'Hidden');
  k01.term(6, 't-b', { title: 'B' });
  const app = express();
  app.get('/v1/tcli/sessions', engineSessionsHandler({ directory: k01.directory, owner: () => 'me', visible: (req, rows) => rows.filter(row => row.id !== 6) }));
  const base = await listen(t, app);
  const all = await (await fetch(`${base}/v1/tcli/sessions`)).json();
  assert.deepEqual(all.sessions.map(entry => entry.terminal_id), ['t-a']);
  assert.deepEqual((await (await fetch(`${base}/v1/tcli/sessions?task=6`)).json()).sessions, []);
});
