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
  assert.equal(startupCommand('codex', 'abcd1234-ef56'), 'codex resume abcd1234-ef56');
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

test('lists only Codex sessions whose cwd matches', () => {
  const { home, dir } = setup();
  const day = path.join(home, '.codex', 'sessions', '2026', '10', '25');
  fs.mkdirSync(day, { recursive: true });
  const meta = (id, cwd) => ({ type: 'session_meta', payload: { id, cwd } });
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), jsonl([meta('bbbbbbbb-2222', dir),
    { type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text: 'add tests' }] } }]));
  fs.writeFileSync(path.join(day, 'rollout-b.jsonl'), jsonl([meta('cccccccc-3333', '/elsewhere')]));
  assert.deepEqual(listSessions('codex', dir, home).map(row => [row.id, row.title]), [['bbbbbbbb-2222', 'add tests']]);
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

test('a second listing of unchanged Codex sessions reads no file: not the rollouts of other folders, not the name index', t => {
  clockAhead(t);
  const { home, dir } = setup();
  const day = path.join(home, '.codex', 'sessions', '2026', '11', '02');
  fs.mkdirSync(day, { recursive: true });
  const meta = (id, cwd) => ({ type: 'session_meta', payload: { id, cwd, timestamp: '2026-11-02T10:00:00.000Z' } });
  const prompt = text => ({ type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text }] } });
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), jsonl([meta('bbbbbbbb-0001', dir), prompt('first here')]));
  fs.writeFileSync(path.join(day, 'rollout-b.jsonl'), jsonl([meta('bbbbbbbb-0002', dir), prompt('second here')]));
  for (let n = 0; n < 5; n += 1) fs.writeFileSync(path.join(day, `rollout-other-${n}.jsonl`), jsonl([meta(`cccccccc-000${n}`, '/elsewhere'), prompt('not here')]));
  const index = path.join(home, '.codex', 'session_index.jsonl');
  fs.writeFileSync(index, jsonl([{ id: 'bbbbbbbb-0002', thread_name: 'Named thread' }]));

  const first = countReads(() => listSessions('codex', dir, home));
  assert.equal(first.opened, 8, 'the first listing reads the index and the head of all seven rollouts');
  assert.deepEqual(first.value.map(row => [row.id, row.title]).sort(), [['bbbbbbbb-0001', 'first here'], ['bbbbbbbb-0002', 'Named thread']]);
  const second = countReads(() => listSessions('codex', dir, home));
  assert.equal(second.calls, 0, 'nothing changed: no file is read (before: 8 opens on every listing)');
  assert.deepEqual(second.value, first.value);
  // The cache is per file, so another folder's listing reuses what was read.
  assert.equal(countReads(() => listSessions('codex', '/elsewhere', home)).calls, 0);

  fs.appendFileSync(index, jsonl([{ id: 'bbbbbbbb-0001', thread_name: 'Renamed later' }]));
  const third = countReads(() => listSessions('codex', dir, home));
  assert.equal(third.opened, 1, 'only the index changed');
  assert.deepEqual(third.value.map(row => row.title).sort(), ['Named thread', 'Renamed later']);
});

test('a session file written again with its old size and times (a task rename does that) is read again', t => {
  clockAhead(t);
  const { home, dir } = setup();
  const moved = path.join(home, 'work', 'prox');
  const day = path.join(home, '.codex', 'sessions', '2026', '11', '03');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, 'rollout-move.jsonl');
  const rows = cwd => jsonl([{ type: 'session_meta', payload: { id: 'dddddddd-0001', cwd } }]);
  fs.writeFileSync(file, rows(dir));
  const written = new Date(Date.now() - 90_000); // a whole millisecond, so the rewritten file can get exactly the same time
  fs.utimesSync(file, written, written);
  assert.deepEqual(listSessions('codex', dir, home).map(row => row.id), ['dddddddd-0001']);
  assert.equal(countReads(() => listSessions('codex', dir, home)).calls, 0, 'cached');
  // As lib/agent-session-move.js rewrites it: a temporary file with the old times takes the place of the file. Same length, same mtime.
  const stat = fs.statSync(file);
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, rows(moved));
  fs.utimesSync(temp, stat.atime, stat.mtime);
  fs.renameSync(temp, file);
  assert.equal(fs.statSync(file).size, stat.size);
  assert.equal(fs.statSync(file).mtimeMs, stat.mtimeMs, 'size and modification time alone would not show the change');
  assert.deepEqual(listSessions('codex', dir, home), [], 'the old folder no longer has it');
  assert.deepEqual(listSessions('codex', moved, home).map(row => row.id), ['dddddddd-0001'], 'the new folder does');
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
const turn = model => ({ type: 'turn_context', payload: { model } });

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

test('a Codex session names its backend by the newest turn model, else by the provider of its session_meta', () => {
  const { home, dir } = setup();
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  const meta = (id, provider) => ({ type: 'session_meta', payload: { id, cwd: dir, timestamp: '2026-12-01T10:00:00.000Z', ...(provider ? { model_provider: provider } : {}) } });
  const write = (name, rows) => fs.writeFileSync(path.join(day, `rollout-2026-12-01T10-00-00-${name}.jsonl`), jsonl(rows));
  write('ffffffff-0001', [meta('ffffffff-0001', 'ta-deepseek'), turn('deepseek-flash')]);
  write('ffffffff-0002', [meta('ffffffff-0002', 'ta-glm'), turn('glm-5.4'), turn('gpt-5.5')]); // moved back to Official: the newest turn decides
  write('ffffffff-0003', [meta('ffffffff-0003', 'ta-glm')]); // no turn yet: the provider decides
  write('ffffffff-0004', [meta('ffffffff-0004', 'openai'), turn('gpt-5.5')]);
  write('ffffffff-0005', [meta('ffffffff-0005'), turn('glm-5.4')]);
  const byId = Object.fromEntries(listSessions('codex', dir, home).map(row => [row.id, row.backend]));
  assert.deepEqual(byId, { 'ffffffff-0001': 'deepseek', 'ffffffff-0002': undefined, 'ffffffff-0003': 'glm', 'ffffffff-0004': undefined, 'ffffffff-0005': 'glm' });
});

test('a Codex turn model far from the head is found through the tail', () => {
  const { home, dir } = setup();
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  const filler = { type: 'response_item', payload: { role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(4000) }] } };
  const rows = [{ type: 'session_meta', payload: { id: 'ffffffff-0009', cwd: dir, timestamp: '2026-12-01T10:00:00.000Z' } }, turn('gpt-5.5')];
  for (let n = 0; n < 200; n += 1) rows.push(filler); // more than the 256 KiB head
  rows.push(turn('deepseek-flash'), filler);
  const file = path.join(day, 'rollout-2026-12-01T10-00-00-ffffffff-0009.jsonl');
  fs.writeFileSync(file, jsonl(rows));
  assert.equal(listSessions('codex', dir, home)[0].backend, 'deepseek');
  assert.equal(officialModelFlag('codex', file), ' -m gpt-5.5', 'the other model is found in the head when the tail has none');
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
  assert.equal(officialModelFlag('opencode', path.join(folder, 'aaaaaaaa-0001.jsonl')), '');
  assert.equal(sessionFile('claude', dir, home, 'missing-session'), null);
  assert.equal(sessionFile('claude', dir, home, 'x; rm'), null);
});

test('officialModelFlag: Codex asks for the newest model that is no provider\'s, and only after a provider turn', () => {
  const { home, dir } = setup();
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  const write = (id, rows) => {
    fs.writeFileSync(path.join(day, `rollout-2026-12-01T10-00-00-${id}.jsonl`), jsonl([{ type: 'session_meta', payload: { id, cwd: dir } }, ...rows]));
    return sessionFile('codex', dir, home, id);
  };
  assert.equal(officialModelFlag('codex', write('bbbbbbbb-0001', [turn('gpt-5.5'), turn('gpt-5.4'), turn('glm-5.4')])), ' -m gpt-5.4');
  assert.equal(officialModelFlag('codex', write('bbbbbbbb-0002', [turn('deepseek-flash'), turn('glm-5.4')])), '', 'only providers: Codex uses the person\'s own default');
  assert.equal(officialModelFlag('codex', write('bbbbbbbb-0003', [turn('glm-5.4'), turn('gpt-5.5')])), '', 'newest is not a provider');
  assert.equal(officialModelFlag('codex', write('bbbbbbbb-0004', [])), '');
  assert.equal(sessionFile('codex', dir, home, 'bbbbbbbb-0001').endsWith('-bbbbbbbb-0001.jsonl'), true);
  assert.equal(sessionFile('codex', dir, home, 'bbbbbbbb-9999'), null);
});
