const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listSessions, startupCommand, officialModelFlag, sessionFile, claudeInfo } = require('../lib/agent-sessions');

// The managed Claude home of a session ("The Claude home of a session" in docs/design/agent-homes.md); the service names no other one here.
delete process.env.CLAUDE_CONFIG_DIR;
const claudeRoot = home => path.join(home, '.config', 't-agent', 'claude');

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sessions-'));
  const dir = path.join(home, 'work', 'proj');
  fs.mkdirSync(dir, { recursive: true });
  return { home, dir };
}
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

test('startupCommand builds new and resume commands and rejects bad ids', () => {
  assert.equal(startupCommand('claude'), 'claude');
  assert.equal(startupCommand('codex'), null, 'Codex is not an agent any more');
  assert.equal(startupCommand('opencode', 'ses_abcd1234ef56'), null, 'OpenCode is not an agent any more');
  assert.equal(startupCommand('claude', 'abcd1234-ef56'), 'claude --resume abcd1234-ef56');
  assert.equal(startupCommand('bash'), null);
  assert.throws(() => startupCommand('claude', 'x; rm -rf /'), /INVALID_SESSION_ID/);
});

test('lists Claude sessions of the directory with the first prompt as title', () => {
  const { home, dir } = setup();
  const folder = path.join(claudeRoot(home), 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'aaaaaaaa-1111.jsonl'), jsonl([
    { type: 'user', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', message: { content: 'fix \u767b\u5f55 login' } },
  ]));
  const rows = listSessions('claude', dir, home);
  assert.deepEqual(rows.map(row => [row.id, row.title]), [['aaaaaaaa-1111', 'fix \u767b\u5f55 login']]);
  assert.deepEqual(listSessions('claude', path.join(home, 'other'), home), []);
});

test('listSessions reads the managed Claude home only, never the legacy home', () => {
  const { home, dir } = setup();
  const project = dir.replace(/[^A-Za-z0-9]/g, '-');
  const managed = path.join(claudeRoot(home), 'projects', project);
  const legacy = path.join(home, '.claude', 'projects', project);
  fs.mkdirSync(managed, { recursive: true });
  fs.mkdirSync(legacy, { recursive: true });
  const session = text => jsonl([{ type: 'user', message: { content: text } }]);
  fs.writeFileSync(path.join(managed, 'aaaaaaaa-0001.jsonl'), session('managed one'));
  fs.writeFileSync(path.join(legacy, 'aaaaaaaa-0002.jsonl'), session('legacy one'));
  assert.deepEqual(listSessions('claude', dir, home).map(row => [row.id, row.title]), [['aaaaaaaa-0001', 'managed one']]);
  assert.equal(sessionFile('claude', dir, home, 'aaaaaaaa-0002'), path.join(managed, 'aaaaaaaa-0002.jsonl'), 'a resume still finds it: it is imported');
});

test('sessionFile imports the Claude session of the legacy home on resume, 0600, and leaves the legacy file', () => {
  const { home, dir } = setup();
  const project = dir.replace(/[^A-Za-z0-9]/g, '-');
  const id = 'aaaaaaaa-0003';
  const legacy = path.join(home, '.claude', 'projects', project, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  const text = jsonl([{ type: 'user', message: { content: 'before the change' } }, { type: 'assistant', message: { role: 'assistant', model: 'deepseek-flash', content: [] } }]);
  fs.writeFileSync(legacy, text);
  assert.deepEqual(listSessions('claude', dir, home), [], 'the legacy home is not listed');
  const file = sessionFile('claude', dir, home, id);
  assert.equal(file, path.join(claudeRoot(home), 'projects', project, `${id}.jsonl`));
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the one file, whole');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(legacy, 'utf8'), text, 'the legacy file is left where it is');
  assert.equal(sessionFile('claude', dir, home, id), file, 'a later resume uses the imported file');
  assert.deepEqual(listSessions('claude', dir, home).map(row => row.id), [id], 'the imported session is listed from now on');
  assert.equal(officialModelFlag('claude', file), ' --model default', 'the model hint of a resume on Official reads the imported transcript');
});

test('a Claude session whose answers name a DeepSeek model is listed with backend deepseek; others, synthetic rows and an unanswered session have none', () => {
  const { home, dir } = setup();
  const folder = path.join(claudeRoot(home), 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const user = { type: 'user', message: { content: 'hello' } };
  const answer = model => ({ type: 'assistant', message: { role: 'assistant', model, content: [] } });
  fs.writeFileSync(path.join(folder, 'dddddddd-1111.jsonl'), jsonl([user, answer('deepseek-flash'), answer('<synthetic>')]));
  fs.writeFileSync(path.join(folder, 'dddddddd-2222.jsonl'), jsonl([user, answer('claude-sonnet-4-5')]));
  fs.writeFileSync(path.join(folder, 'dddddddd-3333.jsonl'), jsonl([user]));
  fs.writeFileSync(path.join(folder, 'dddddddd-4444.jsonl'), jsonl([user, answer('deepseek-v4-pro'), answer('claude-sonnet-4-5')]));
  const byId = Object.fromEntries(listSessions('claude', dir, home).map(row => [row.id, row.backend]));
  assert.deepEqual(byId, { 'dddddddd-1111': 'deepseek', 'dddddddd-2222': undefined, 'dddddddd-3333': undefined, 'dddddddd-4444': undefined });
});

test('listing the sessions of Codex is refused like any unknown agent', () => {
  const { home, dir } = setup();
  assert.throws(() => listSessions('codex', dir, home), /INVALID_AGENT/);
});

test('a sub-agent log is judged by its last real row: a late background notice, a row longer than the tail, an empty file', () => {
  const { runningSubagentsIn } = require('../lib/agent-sessions');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-rows-'));
  const write = (name, text) => fs.writeFileSync(path.join(folder, name), text);
  const finished = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } };
  const toolUse = { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] } };
  const notice = { type: 'user', isMeta: true, origin: { kind: 'task-notification', producer: 'session-task' }, message: { content: '<task-notification>' } };
  write('agent-notice.jsonl', jsonl([finished, notice]));
  assert.equal(runningSubagentsIn(folder), 0, 'a notice after the final message does not restart the sub-agent');
  write('agent-working.jsonl', jsonl([toolUse, notice]));
  assert.equal(runningSubagentsIn(folder), 1, 'a notice in the middle of the work leaves it running');
  write('agent-woken.jsonl', jsonl([finished, notice, { type: 'api-request' }]));
  assert.equal(runningSubagentsIn(folder), 2, 'a sub-agent the notice woke runs again');
  write('agent-huge.jsonl', `${JSON.stringify({ type: 'user', message: { content: 'x'.repeat(200 * 1024) } })}\n`);
  assert.equal(runningSubagentsIn(folder), 3, 'a row longer than the tail cannot be read: not known to be finished');
  write('agent-empty.jsonl', '');
  assert.equal(runningSubagentsIn(folder), 3, 'an empty log is not counted');
  assert.equal(runningSubagentsIn(path.join(folder, 'missing')), 0);
});

test('a sub-agent whose turn ends through a tool (SubagentHandback, toolEndsTurn) is finished, until it is woken again', () => {
  const { runningSubagentsIn } = require('../lib/agent-sessions');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-handback-'));
  const write = (name, rows) => fs.writeFileSync(path.join(folder, name), jsonl(rows));
  const prompt = { type: 'user', message: { content: 'go' } };
  const handback = { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'SubagentHandback' }] } };
  const handbackResult = { type: 'user', toolEndsTurn: true, message: { content: [{ type: 'tool_result' }] } };
  const notice = { type: 'user', isMeta: true, origin: { kind: 'task-notification', producer: 'session-task' }, message: { content: '<task-notification>' } };
  write('agent-handback.jsonl', [prompt, { type: 'api-request' }, handback, handbackResult]);
  assert.equal(runningSubagentsIn(folder), 0, 'a tool result that ends the turn finishes the sub-agent');
  write('agent-woken.jsonl', [prompt, handback, handbackResult, { type: 'api-request' }]);
  assert.equal(runningSubagentsIn(folder), 1, 'an api-request after the ending row means it was woken again');
  write('agent-plain.jsonl', [prompt, { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }]);
  assert.equal(runningSubagentsIn(folder), 1, 'a plain end_turn is still finished');
  write('agent-waiting.jsonl', [prompt, { type: 'api-request' }, handback]);
  assert.equal(runningSubagentsIn(folder), 2, 'a tool_use row with no result yet is running');
  write('agent-plain-result.jsonl', [prompt, handback, { type: 'user', message: { content: [{ type: 'tool_result' }] } }]);
  assert.equal(runningSubagentsIn(folder), 3, 'a result of a tool that does not end the turn is running');
  write('agent-late.jsonl', [prompt, handback, handbackResult, notice]);
  assert.equal(runningSubagentsIn(folder), 3, 'a late background notice after the ending row leaves it finished');
});

test('runningSubagents counts the sub-agents of a Claude session whose log is unfinished and recent', () => {
  const { runningSubagents, SUBAGENT_STALE_MS } = require('../lib/agent-sessions');
  const { home, dir } = setup();
  const id = 'aaaaaaaa-2222';
  const folder = path.join(claudeRoot(home), 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'), id, 'subagents');
  fs.mkdirSync(folder, { recursive: true });
  const write = (name, rows, ageMs = 0) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, jsonl(rows));
    if (ageMs) { const when = new Date(Date.now() - ageMs); fs.utimesSync(file, when, when); }
  };
  write('agent-a1.meta.json', [{ agentType: 'general-purpose' }]);
  write('agent-a1.jsonl', [{ type: 'user', message: { content: 'go' } }, { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] } }]);
  write('agent-a2.jsonl', [{ type: 'user', message: { content: 'go' } }, { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }]);
  write('agent-a3.jsonl', [{ type: 'user', message: { content: [{ type: 'tool_result' }] } }]);
  write('agent-a4.jsonl', [{ type: 'assistant', message: { stop_reason: 'tool_use' } }], SUBAGENT_STALE_MS + 60000); // stale: killed with its parent
  fs.writeFileSync(path.join(folder, 'agent-a5.jsonl'), `${JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn' } })}\n{"type":"assis`); // partial last line
  write('notes.jsonl', [{ type: 'user' }]); // not a sub-agent log
  fs.symlinkSync(path.join(folder, 'agent-a1.jsonl'), path.join(folder, 'agent-a6.jsonl')); // links are skipped
  assert.equal(runningSubagents(dir, id, home), 2);
  assert.equal(runningSubagents(dir, 'bbbbbbbb-3333', home), 0);
  assert.equal(runningSubagents(dir, '../../etc', home), 0);
  assert.equal(runningSubagents(null, id, home), 0);
});

test('Claude project folder names: every other character becomes "-", and a name over 200 characters is cut and gets a hash of the path', () => {
  const { claudeProjectName } = require('../lib/agent-sessions');
  assert.equal(claudeProjectName('/Users/a b/proj.x'), '-Users-a-b-proj-x');
  // Java's String.hashCode over the whole path, as Claude Code uses (absolute value, base 36).
  const long = `/${'a'.repeat(199)}hello`;
  let hash = 0;
  for (const char of long) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  assert.equal(claudeProjectName(long), `-${'a'.repeat(199)}-${Math.abs(hash).toString(36)}`);
  assert.equal(claudeProjectName(long).length, 201 + Math.abs(hash).toString(36).length);
  const { home } = setup();
  const dir = path.join(home, 'x'.repeat(210));
  const folder = path.join(claudeRoot(home), 'projects', claudeProjectName(dir));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'abcdef12-3456.jsonl'), jsonl([{ type: 'user', message: { content: 'long path' } }]));
  assert.deepEqual(listSessions('claude', dir, home).map(row => row.title), ['long path']);
});

// Counts every file that is opened or read through fs while `run` works (listing folders and stat calls are not reads).
function countReads(run) {
  const { mock } = require('node:test');
  const spies = ['openSync', 'readSync', 'readFileSync'].map(name => mock.method(fs, name));
  try {
    const value = run();
    return { value, opened: spies[0].mock.callCount() + spies[2].mock.callCount(), calls: spies.reduce((sum, spy) => sum + spy.mock.callCount(), 0) };
  } finally { for (const spy of spies) spy.mock.restore(); }
}
// The session files of a test were written a moment ago; the cache only keeps a file that has been still for 2 s, so the clock is put ahead.
function clockAhead(t) {
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  t.after(() => mock.timers.reset());
}

test('a second listing of unchanged Claude session files reads no file, and only a changed file is read again', t => {
  clockAhead(t);
  const { home, dir } = setup();
  const folder = path.join(claudeRoot(home), 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const file = n => path.join(folder, `aaaaaaaa-000${n}.jsonl`);
  for (const n of [1, 2, 3]) fs.writeFileSync(file(n), jsonl([{ type: 'user', message: { content: `prompt ${n}` } }, { type: 'ai-title', aiTitle: `Session ${n}` }]));
  const first = countReads(() => listSessions('claude', dir, home));
  assert.equal(first.opened, 6, 'the first listing reads the head and the tail of each of the three files');
  assert.deepEqual(first.value.map(row => row.title).sort(), ['Session 1', 'Session 2', 'Session 3']);

  const second = countReads(() => listSessions('claude', dir, home));
  assert.equal(second.calls, 0, 'nothing changed: no file is opened or read (before: 6 opens, up to 768 KiB each file)');
  assert.deepEqual(second.value, first.value, 'and the answer is the same, times included');

  fs.appendFileSync(file(2), jsonl([{ type: 'custom-title', customTitle: 'Renamed in Claude' }]));
  const third = countReads(() => listSessions('claude', dir, home));
  assert.equal(third.opened, 2, 'only the file that changed is read again');
  assert.deepEqual(third.value.map(row => row.title).sort(), ['Renamed in Claude', 'Session 1', 'Session 3']);
  assert.equal(countReads(() => listSessions('claude', dir, home)).calls, 0);

  // A new file and a removed file follow the folder listing.
  fs.writeFileSync(file(4), jsonl([{ type: 'user', message: { content: 'prompt 4' } }]));
  fs.rmSync(file(1));
  const fourth = countReads(() => listSessions('claude', dir, home));
  assert.equal(fourth.opened, 2);
  assert.deepEqual(fourth.value.map(row => row.title).sort(), ['Renamed in Claude', 'Session 3', 'prompt 4']);
});

test('a session file written again with its old size and times (a task rename does that) is read again', t => {
  clockAhead(t);
  const { home, dir } = setup();
  const folder = path.join(claudeRoot(home), 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'dddddddd-0001.jsonl');
  const rows = text => jsonl([{ type: 'user', message: { content: text } }]);
  fs.writeFileSync(file, rows('prompt AAA'));
  const written = new Date(Date.now() - 90_000); // a whole millisecond, so the rewritten file can get exactly the same time
  fs.utimesSync(file, written, written);
  assert.deepEqual(listSessions('claude', dir, home).map(row => row.title), ['prompt AAA']);
  assert.equal(countReads(() => listSessions('claude', dir, home)).calls, 0, 'cached');
  // As lib/agent-session-move.js rewrites it: a temporary file with the old times takes the place of the file. Same length, same mtime.
  const stat = fs.statSync(file);
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, rows('prompt BBB'));
  fs.utimesSync(temp, stat.atime, stat.mtime);
  fs.renameSync(temp, file);
  assert.equal(fs.statSync(file).size, stat.size);
  assert.equal(fs.statSync(file).mtimeMs, stat.mtimeMs, 'size and modification time alone would not show the change');
  assert.deepEqual(listSessions('claude', dir, home).map(row => row.title), ['prompt BBB']);
});

test('the file cache: bounded, least recently used first, never pushing out what the listing in progress uses, and not trusting a fresh file', () => {
  const { createFileCache } = require('../lib/agent-sessions');
  let clock = 100_000;
  let reads = 0;
  const cache = createFileCache({ max: 3, racyMs: 1000, now: () => clock });
  const stat = (inode, at = 0, size = 10) => ({ ino: inode, size, mtimeMs: at, ctimeMs: at });
  const get = (name, fileStat) => cache.get(name, fileStat, () => { reads += 1; return `value of ${name}`; });

  cache.begin();
  assert.equal(get('a', stat(1)), 'value of a');
  assert.equal(get('a', stat(1)), 'value of a');
  assert.equal(reads, 1, 'the same file is read once');
  for (const changed of [stat(1, 0, 11), stat(1, 5), stat(2), { ...stat(1), ctimeMs: 7 }]) {
    const before = reads;
    get('a', changed);
    assert.equal(reads, before + 1, 'another size, modification time, inode or change time: read again');
  }
  // Changed less than racyMs before the read: a second write in the same timestamp tick would not show, so it is not kept.
  reads = 0;
  get('fresh', stat(9, clock - 500));
  get('fresh', stat(9, clock - 500));
  assert.equal(reads, 2);
  clock += 1000;
  get('fresh', stat(9, clock - 1500));
  get('fresh', stat(9, clock - 1500));
  assert.equal(reads, 3, 'kept once the file has been still long enough');
  assert.throws(() => cache.get('broken', stat(8), () => { throw new Error('unreadable'); }), /unreadable/);

  // At most `max` files: the least recently used one goes first.
  cache.clear();
  reads = 0;
  cache.begin();
  for (const name of ['a', 'b', 'c']) get(name, stat(1));
  cache.begin();
  get('a', stat(1)); // used again: b is now the oldest
  get('d', stat(1));
  assert.equal(cache.size(), 3);
  reads = 0;
  cache.begin();
  get('a', stat(1));
  get('c', stat(1));
  get('d', stat(1));
  assert.equal(reads, 0);
  get('b', stat(1));
  assert.equal(reads, 1, 'b was dropped');

  // A listing of more files than the cache holds keeps `max` of them instead of pushing its own entries out one after the other.
  cache.clear();
  const many = ['f1', 'f2', 'f3', 'f4', 'f5'];
  cache.begin();
  for (const name of many) get(name, stat(1));
  assert.equal(cache.size(), 3);
  reads = 0;
  cache.begin();
  for (const name of many) get(name, stat(1));
  assert.equal(reads, 2, 'three of the five are served from the cache on every listing (a plain LRU would read all five again)');
  assert.equal(cache.size(), 3);
});

// Agent backends ("Resume on Official" and "Resuming an earlier session" in docs/design/agent-backends.md).
const claudeFolder = (home, dir) => path.join(claudeRoot(home), 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
const answer = model => ({ type: 'assistant', message: { role: 'assistant', model, content: [] } });

test('a Claude session names GLM like DeepSeek, and claudeInfo gives the newest model and the newest claude model', () => {
  const { home, dir } = setup();
  const folder = claudeFolder(home, dir);
  fs.mkdirSync(folder, { recursive: true });
  const user = { type: 'user', message: { content: 'hello' } };
  fs.writeFileSync(path.join(folder, 'eeeeeeee-1111.jsonl'), jsonl([user, answer('claude-opus-4-8'), answer('glm-5.4[1m]')]));
  fs.writeFileSync(path.join(folder, 'eeeeeeee-2222.jsonl'), jsonl([user, answer('GLM-5.3-flash')]));
  const byId = Object.fromEntries(listSessions('claude', dir, home).map(row => [row.id, row.backend]));
  assert.deepEqual(byId, { 'eeeeeeee-1111': 'glm', 'eeeeeeee-2222': 'glm' });
  const info = claudeInfo(path.join(folder, 'eeeeeeee-1111.jsonl'));
  assert.equal(info.model, 'glm-5.4[1m]');
  assert.equal(info.claudeModel, 'claude-opus-4-8');
  assert.equal(claudeInfo(path.join(folder, 'eeeeeeee-2222.jsonl')).claudeModel, '');
});

test('officialModelFlag: Claude asks for the newest claude model, else default, and only when the newest model is not a claude one', () => {
  const { home, dir } = setup();
  const folder = claudeFolder(home, dir);
  fs.mkdirSync(folder, { recursive: true });
  const user = { type: 'user', message: { content: 'hello' } };
  const write = (id, rows) => { fs.writeFileSync(path.join(folder, `${id}.jsonl`), jsonl(rows)); return sessionFile('claude', dir, home, id); };
  assert.equal(officialModelFlag('claude', write('aaaaaaaa-0001', [user, answer('claude-sonnet-4-5'), answer('deepseek-flash[1m]')])), ' --model claude-sonnet-4-5');
  assert.equal(officialModelFlag('claude', write('aaaaaaaa-0002', [user, answer('deepseek-flash[1m]'), answer('<synthetic>')])), ' --model default');
  assert.equal(officialModelFlag('claude', write('aaaaaaaa-0003', [user, answer('deepseek-flash'), answer('claude-opus-4-8')])), '', 'newest is Claude: nothing');
  assert.equal(officialModelFlag('claude', write('aaaaaaaa-0004', [user])), '', 'no answer yet');
  assert.equal(officialModelFlag('claude', write('aaaaaaaa-0005', [user, answer('claude-x y;rm'), answer('glm-5.4')])), ' --model default', 'a name that is not a model name is never typed');
  assert.equal(officialModelFlag('claude', null), '');
  assert.equal(officialModelFlag('codex', path.join(folder, 'aaaaaaaa-0001.jsonl')), '');
  assert.equal(sessionFile('claude', dir, home, 'missing-session'), null);
  assert.equal(sessionFile('claude', dir, home, 'x; rm'), null);
});


test('officialModelFlag and sessionFile know nothing of Codex any more', () => {
  const { home, dir } = setup();
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, 'rollout-2026-12-01T10-00-00-bbbbbbbb-0001.jsonl');
  fs.writeFileSync(file, jsonl([{ type: 'session_meta', payload: { id: 'bbbbbbbb-0001', cwd: dir } }, { type: 'turn_context', payload: { model: 'glm-5.4' } }]));
  assert.equal(officialModelFlag('codex', file), '');
  assert.equal(sessionFile('codex', dir, home, 'bbbbbbbb-0001'), null);
});

// "Reading and resuming sessions" in docs/design/agent-homes.md: Claude Code names the project folder after the REAL path of its working directory, so a task
// folder written through a symbolic link finds its transcripts under the real path's name.
function linked() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sessions-link-'))); // /var -> /private/var on macOS: the real side is resolved
  const home = path.join(base, 'home');
  const real = path.join(base, 'volume', 'work', 'proj');
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(home);
  fs.symlinkSync(path.join(base, 'volume'), path.join(base, 'alias'));
  const viaLink = path.join(base, 'alias', 'work', 'proj');
  assert.notEqual(viaLink, real);
  return { home, real, viaLink, base };
}

test('sessionFile finds a transcript kept under the real path when the folder is written through a symbolic link', () => {
  const { home, real, viaLink } = linked();
  const id = 'aaaaaaaa-0101';
  const folder = claudeFolder(home, real);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  fs.writeFileSync(file, jsonl([{ type: 'user', message: { content: 'hello' } }]));
  assert.equal(sessionFile('claude', real, home, id), file);
  assert.equal(sessionFile('claude', viaLink, home, id), file, 'the link path finds the real path\'s transcript');
  assert.equal(sessionFile('claude', viaLink, home, 'aaaaaaaa-0102'), null, 'an id without a file is not found');
  assert.deepEqual(listSessions('claude', viaLink, home).map(row => row.id), [id], 'the list reads the same folder');
});

test('sessionFile still finds a transcript kept under the name of the link path, and lists each session once', () => {
  const { home, real, viaLink } = linked();
  const old = 'aaaaaaaa-0201';
  const both = 'aaaaaaaa-0202';
  const linkFolder = claudeFolder(home, viaLink);
  const realFolder = claudeFolder(home, real);
  fs.mkdirSync(linkFolder, { recursive: true });
  fs.mkdirSync(realFolder, { recursive: true });
  fs.writeFileSync(path.join(linkFolder, `${old}.jsonl`), jsonl([{ type: 'user', message: { content: 'old' } }]));
  fs.writeFileSync(path.join(linkFolder, `${both}.jsonl`), jsonl([{ type: 'user', message: { content: 'link copy' } }]));
  fs.writeFileSync(path.join(realFolder, `${both}.jsonl`), jsonl([{ type: 'user', message: { content: 'real copy' } }]));
  assert.equal(sessionFile('claude', viaLink, home, old), path.join(linkFolder, `${old}.jsonl`));
  assert.equal(sessionFile('claude', viaLink, home, both), path.join(realFolder, `${both}.jsonl`), 'the real path wins');
  assert.deepEqual(listSessions('claude', viaLink, home).map(row => row.id).sort(), [old, both].sort());
});

test('sessionFile imports a legacy transcript of the real path for a folder written through a link; a missing folder uses its own name', () => {
  const { home, real, viaLink, base } = linked();
  const id = 'aaaaaaaa-0301';
  const legacy = path.join(home, '.claude', 'projects', real.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, jsonl([{ type: 'user', message: { content: 'before' } }]));
  assert.equal(sessionFile('claude', viaLink, home, id), path.join(claudeFolder(home, real), `${id}.jsonl`));
  const gone = path.join(base, 'alias', 'work', 'gone');
  const goneFolder = claudeFolder(home, gone);
  fs.mkdirSync(goneFolder, { recursive: true });
  fs.writeFileSync(path.join(goneFolder, 'aaaaaaaa-0302.jsonl'), jsonl([{ type: 'user', message: { content: 'x' } }]));
  assert.equal(sessionFile('claude', gone, home, 'aaaaaaaa-0302'), path.join(goneFolder, 'aaaaaaaa-0302.jsonl'));
});

test('runningSubagents reads the sub-agents under the real path of a folder written through a link', () => {
  const { runningSubagents } = require('../lib/agent-sessions');
  const { home, real, viaLink } = linked();
  const id = 'aaaaaaaa-0401';
  const folder = path.join(claudeFolder(home, real), id, 'subagents');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'agent-a1.jsonl'), jsonl([{ type: 'user', message: { content: 'go' } }, { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] } }]));
  assert.equal(runningSubagents(viaLink, id, home), 1);
});

// ---------- other background work: commands, tasks, monitors ("Running background work" in docs/design/attention-cli-and-listener.md) ----------
// Rows as Claude Code writes them (the ids, times and texts are invented).
const bgNow = Date.parse('2026-12-12T12:00:00.000Z');
const at = minutesAgo => new Date(bgNow - minutesAgo * 60000).toISOString();
const shellStart = (id, minutesAgo = 1) => ({ type: 'user', timestamp: at(minutesAgo), message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'started' }] },
  toolUseResult: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: id } });
const taskStart = (id, minutesAgo = 1) => ({ type: 'user', timestamp: at(minutesAgo), message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'started' }] }, toolUseResult: { backgroundTaskId: id } });
const monitorStart = (id, { minutesAgo = 1, persistent = false, timeoutMs = 600000 } = {}) => ({ type: 'user', timestamp: at(minutesAgo), message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'started' }] },
  toolUseResult: { taskId: id, timeoutMs, persistent } });
const notice = (id, status = 'completed') => `<task-notification>\n<task-id>${id}</task-id>\n${status ? `<status>${status}</status>\n` : ''}<summary>invented summary</summary>\n</task-notification>`;
const noticeRows = {
  queue: (id, status) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: at(0), sessionId: 's', content: notice(id, status) }),
  attachment: (id, status) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: notice(id, status), commandMode: 'task-notification' } }),
  user: (id, status) => ({ type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: notice(id, status) } }),
};
const stopCall = (id, name = 'TaskStop') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_stop', name, input: name === 'KillShell' ? { shell_id: id } : { task_id: id } }] } });
const stopResult = id => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_stop', content: 'stopped' }] }, toolUseResult: { message: 'stopped', task_id: id, task_type: 'local_bash', command: 'invented' } });
const transcriptOf = rows => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'background-rows-')), '11111111-2222-4333-8444-555555555555.jsonl');
  fs.writeFileSync(file, jsonl(rows));
  return file;
};
const bgCount = (rows, options = {}) => {
  const { runningBackgroundIn } = require('../lib/agent-sessions');
  return runningBackgroundIn(transcriptOf(rows), { now: bgNow, ...options });
};

test('a background command, task or monitor that started and has no end row is running', () => {
  assert.deepEqual(bgCount([shellStart('bshell001'), taskStart('btask0001'), monitorStart('bmonitor01')]), { shells: 1, monitors: 1, tasks: 1 });
  assert.deepEqual(bgCount([{ type: 'user', message: { content: 'nothing started' } }]), { shells: 0, monitors: 0, tasks: 0 });
  assert.deepEqual(bgCount([shellStart('bshell001'), shellStart('bshell002')]), { shells: 2, monitors: 0, tasks: 0 });
});

test('a task-notification with a status ends it, in each of the three forms Claude Code writes', () => {
  for (const [form, make] of Object.entries(noticeRows)) {
    for (const status of ['completed', 'failed', 'stopped', 'killed']) {
      assert.deepEqual(bgCount([shellStart('bshell001'), monitorStart('bmonitor01'), make('bshell001', status)]), { shells: 0, monitors: 1, tasks: 0 }, `${form} ${status}`);
    }
  }
  assert.deepEqual(bgCount([monitorStart('bmonitor01'), shellStart('bshell001'), noticeRows.queue('bmonitor01'), noticeRows.user('bshell001')]), { shells: 0, monitors: 0, tasks: 0 });
});

test('a monitor line (a notification with an event and no status) and the end of another task do not end it', () => {
  const event = { type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>bmonitor01</task-id>\n<summary>invented</summary>\n<event>invented line</event>\n</task-notification>' };
  assert.deepEqual(bgCount([monitorStart('bmonitor01'), event, event, noticeRows.queue('bsomethingelse')]), { shells: 0, monitors: 1, tasks: 0 });
  assert.deepEqual(bgCount([monitorStart('bmonitor01'), { ...noticeRows.queue('bmonitor01'), operation: 'dequeue' }]), { shells: 0, monitors: 1, tasks: 0 }, 'only an enqueue row is the notice');
  assert.deepEqual(bgCount([shellStart('bshell001'), { type: 'api-request-blob', content: notice('bshell001') }, { type: 'user', message: { content: notice('bshell001') } }]), { shells: 1, monitors: 0, tasks: 0 }, 'text in other rows is not a notice');
});

test('TaskStop and KillShell end it, by the call or by the result', () => {
  assert.deepEqual(bgCount([shellStart('bshell001'), monitorStart('bmonitor01'), stopCall('bshell001')]), { shells: 0, monitors: 1, tasks: 0 });
  assert.deepEqual(bgCount([shellStart('bshell001'), stopCall('bshell001', 'KillShell')]), { shells: 0, monitors: 0, tasks: 0 });
  assert.deepEqual(bgCount([monitorStart('bmonitor01'), stopResult('bmonitor01')]), { shells: 0, monitors: 0, tasks: 0 });
  assert.deepEqual(bgCount([shellStart('bshell001'), { type: 'user', message: { content: [] }, toolUseResult: { task_id: 'bshell001', retrieval_status: 'success' } }]), { shells: 1, monitors: 0, tasks: 0 }, 'a read of the output is not a stop');
});

test('a monitor that is not persistent ends at its timeout; a persistent one keeps running', () => {
  assert.deepEqual(bgCount([monitorStart('bmonitor01', { minutesAgo: 9, timeoutMs: 600000 })]), { shells: 0, monitors: 1, tasks: 0 }, 'inside the timeout');
  assert.deepEqual(bgCount([monitorStart('bmonitor01', { minutesAgo: 12, timeoutMs: 600000 })]), { shells: 0, monitors: 0, tasks: 0 }, 'past the timeout and the grace');
  assert.deepEqual(bgCount([monitorStart('bmonitor01', { minutesAgo: 600, persistent: true, timeoutMs: 3600000 })], { processStartedAt: bgNow - 3 * 86400000 }), { shells: 0, monitors: 1, tasks: 0 }, 'persistent, in a process that is days old');
});

test('stale: without the process start, a start older than 12 hours is not counted; with it, what started before the process is gone', () => {
  const rows = [shellStart('bshell001', 13 * 60), shellStart('bshell002', 11 * 60), monitorStart('bmonitor01', { minutesAgo: 13 * 60, persistent: true })];
  assert.deepEqual(bgCount(rows), { shells: 1, monitors: 0, tasks: 0 });
  assert.deepEqual(bgCount(rows, { processStartedAt: bgNow - 14 * 3600000 }), { shells: 2, monitors: 1, tasks: 0 }, 'a process that is older: they all run');
  assert.deepEqual(bgCount(rows, { processStartedAt: bgNow - 5 * 3600000 }), { shells: 0, monitors: 0, tasks: 0 }, 'a process that started after them: they died with the old one');
  assert.deepEqual(bgCount([shellStart('bshell001', 5)], { processStartedAt: () => bgNow - 6 * 60000 }), { shells: 1, monitors: 0, tasks: 0 }, 'a function is called only when needed');
  let asked = 0;
  bgCount([{ type: 'user', message: { content: 'nothing started' } }], { processStartedAt: () => { asked += 1; return null; } });
  assert.equal(asked, 0, 'the process is not asked about when nothing is open');
});

test('a partial last line is not read, a whole last row without a newline is, and a file that grew is read from where it stopped', () => {
  const { runningBackgroundIn } = require('../lib/agent-sessions');
  const file = transcriptOf([shellStart('bshell001')]);
  const whole = JSON.stringify(shellStart('bshell002'));
  fs.appendFileSync(file, whole.slice(0, 40));
  assert.equal(runningBackgroundIn(file, { now: bgNow }).shells, 1, 'a partial line');
  fs.appendFileSync(file, whole.slice(40));
  assert.equal(runningBackgroundIn(file, { now: bgNow }).shells, 2, 'a whole row with no newline yet');
  const cache = new Map();
  assert.equal(runningBackgroundIn(file, { now: bgNow, cache }).shells, 2);
  fs.appendFileSync(file, `\n${JSON.stringify(noticeRows.queue('bshell001'))}\n`);
  assert.equal(runningBackgroundIn(file, { now: bgNow, cache }).shells, 1, 'the new rows are added to what was read');
  assert.equal(cache.get(file).offset, fs.statSync(file).size, 'the offset moved to the end of the last whole line');
  fs.writeFileSync(file, jsonl([monitorStart('bmonitor01')])); // the file was replaced by a shorter one
  assert.deepEqual(runningBackgroundIn(file, { now: bgNow, cache }), { shells: 0, monitors: 1, tasks: 0 });
  assert.deepEqual(runningBackgroundIn(path.join(os.tmpdir(), 'no-such-transcript.jsonl'), { now: bgNow }), { shells: 0, monitors: 0, tasks: 0 });
});

test('rows split over the read chunks and long rows of other kinds are handled', () => {
  const rows = [shellStart('bshell001'), { type: 'api-request-blob', content: 'y'.repeat(5 * 1024 * 1024) }, { type: 'user', message: { content: 'z'.repeat(5 * 1024 * 1024) } }, monitorStart('bmonitor01'), noticeRows.queue('bshell001')];
  assert.deepEqual(bgCount(rows), { shells: 0, monitors: 1, tasks: 0 });
});

test('runningBackground adds the sub-agents and leaves commands out once Claude is gone from the terminal', () => {
  const { runningBackground } = require('../lib/agent-sessions');
  const { home, dir } = setup();
  const id = '11111111-2222-4333-8444-555555555555';
  const project = path.join(claudeRoot(home), 'projects', path.resolve(dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(path.join(project, id, 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(project, `${id}.jsonl`), jsonl([shellStart('bshell001', 0), monitorStart('bmonitor01', { minutesAgo: 0 })]));
  fs.writeFileSync(path.join(project, id, 'subagents', 'agent-one.jsonl'), jsonl([{ type: 'user', message: { content: 'work' } }]));
  assert.deepEqual(runningBackground(dir, id, home, bgNow), { subagents: 1, shells: 1, monitors: 1, tasks: 0, total: 3 });
  assert.deepEqual(runningBackground(dir, id, home, bgNow, { claudeAlive: false }), { subagents: 1, shells: 0, monitors: 0, tasks: 0, total: 1 });
  assert.deepEqual(runningBackground(dir, 'not an id', home), { subagents: 0, shells: 0, monitors: 0, tasks: 0, total: 0 });
  assert.equal(runningBackground(dir, '99999999-2222-4333-8444-555555555555', home).total, 0, 'a session with no transcript');
});

test('the Claude process start comes from the nearest ancestor named claude', () => {
  const { claudeProcessStartedAt } = require('../lib/agent-sessions');
  const table = {
    300: '  200  00:00 node /x/hook.js', 200: '  100  00:00 /bin/sh -c node /x/hook.js', 100: '   50  1-02:03:04 /Users/me/.local/bin/claude --resume abc', 50: '    1  05:00:00 claude daemon run',
  };
  const exec = (...args) => { const pid = args.at(-1); if (!table[pid]) throw new Error('no such process'); return `${table[pid]}\n`; };
  assert.equal(claudeProcessStartedAt(300, 1_000_000_000, exec), 1_000_000_000 - ((24 + 2) * 3600 + 3 * 60 + 4) * 1000);
  assert.equal(claudeProcessStartedAt(50, 1_000_000_000, exec), 1_000_000_000 - 5 * 3600 * 1000);
  assert.equal(claudeProcessStartedAt(200, 1_000_000_000, (...args) => (args.at(-1) === '200' ? '  1  00:05 /bin/sh -c x\n' : '')), null, 'no claude among the ancestors');
  assert.equal(claudeProcessStartedAt(300, 1, () => { throw new Error('no ps'); }), null);
  const node = { 10: '  1  02:00 node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js' };
  assert.equal(claudeProcessStartedAt(10, 10_000_000, (...args) => node[args.at(-1)]), 10_000_000 - 120_000);
});
