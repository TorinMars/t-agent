// Quick phrases of the chat view (docs/design/claude-chat-composer.md, "Quick phrases"): the merge rules and the limit (services/page-state-merge.js,
// services/page-state.js), the order rule and the page's copy (public/js/page-state.js), what a tap inserts (scripts/h5-shell/quick-phrases-model.mjs),
// and `tcli phrases` against its relay (routes/tcli-phrases.js) over a real page state on an in-memory database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-phrases-data-'));
delete process.env.TAGENT_HOME;
const express = require('express');
const Database = require('better-sqlite3');

const merge = require('../services/page-state-merge');
const { createPageState } = require('../services/page-state');
const { createPhraseRelayRouter } = require('../routes/tcli-phrases');
const page = require('../public/js/page-state.js');

const T = '11111111-1111-4111-8111-111111111111';
const K = '22222222-2222-4222-8222-222222222222';
const phrase = (id, extra = {}) => ({ id, text: id, instance: '', task: '', order: 1, at: 1, by: T, ...extra });
const stateOf = (...list) => ({ recent: {}, keys: {}, phrases: Object.fromEntries(list.map(item => [item.id, item])) });

test('merge: per phrase the later version wins; adds and deletes of two sides are all kept; the same from either side; no section when empty', () => {
  const a = stateOf(phrase('p-a'), phrase('p-b', { text: 'old', at: 2 }), phrase('p-c', { at: 1 }));
  const b = stateOf(phrase('p-b', { text: 'new', at: 3, by: K }), { id: 'p-c', gone: true, at: 5, by: K }, phrase('p-d', { by: K }));
  const ab = merge.merge(a, b, 100).state;
  assert.equal(merge.stableJson(ab), merge.stableJson(merge.merge(b, a, 100).state));
  assert.deepEqual(merge.pageView(ab).phrases.map(item => item.text), ['p-a', 'new', 'p-d']);
  assert.equal(merge.merge(ab, a, 100).changed, false);
  assert.equal(merge.merge(ab, ab, 100).changed, false);
  assert.equal('phrases' in merge.cleanState({ recent: {}, keys: {} }), false, 'a state without phrases reads as before');
  assert.equal('phrases' in merge.pageView({ recent: {}, keys: {} }), false);
  const old = merge.trim(stateOf({ id: 'p-c', gone: true, at: 1, by: T }), 1 + merge.GONE_KEEP_MS + 1);
  assert.deepEqual(old.phrases, undefined, 'an old tombstone goes');
  const many = stateOf(...Array.from({ length: merge.PHRASE_MAX + 20 }, (_, index) => phrase(`p-${index}`, { order: index })));
  assert.equal(Object.keys(merge.trim(many, 100).phrases).length, merge.PHRASE_MAX + 20, 'a merge never drops a live phrase');
});

test('a page change: trimmed text, scope whole or empty, 500 characters; anything else is refused', () => {
  const change = merge.changeState({ phrases: [{ id: 'p-a', text: '  \u5148\u8bbe\u8ba1\u539f\u578b\u518d\u5f00\u53d1  ', order: 2 }] }, { at: 9, by: T });
  assert.deepEqual(change.phrases['p-a'], { id: 'p-a', text: '\u5148\u8bbe\u8ba1\u539f\u578b\u518d\u5f00\u53d1', instance: '', task: '', order: 2, at: 9, by: T });
  assert.doesNotThrow(() => merge.changeState({ phrases: [{ id: 'p-a', text: '\u5b57'.repeat(merge.PHRASE_TEXT_MAX) }] }, { at: 1, by: T }));
  for (const bad of [{ id: 'P A', text: 'x' }, { id: 'p-a', text: ' ' }, { id: 'p-a', text: 'x'.repeat(merge.PHRASE_TEXT_MAX + 1) }, { id: 'p-a', text: 'x', task: '3' }, { id: 'p-a', text: 'x', instance: T }]) {
    assert.throws(() => merge.changeState({ phrases: [bad] }, { at: 1, by: T }), /INVALID_PAGE_STATE/, JSON.stringify(bad).slice(0, 40));
  }
});

test('a moved task takes its phrases along', () => {
  const state = stateOf(phrase('p-a', { instance: T, task: '3' }), phrase('p-b'));
  const next = merge.merge(state, merge.moveState({ from: { instance: T, task: 3 }, to: { instance: K, task: 8 }, title: 'x' }, { at: 5, by: T }), 100).state;
  assert.deepEqual([next.phrases['p-a'].instance, next.phrases['p-a'].task, next.phrases['p-b'].task], [K, '8', '']);
});

test('order: a move changes only the moved phrase, within its own group', () => {
  const list = [phrase('p-a', { order: 1 }), phrase('p-b', { order: 2 }), phrase('p-c', { order: 3 }), phrase('p-t', { order: 0, instance: T, task: '1' })];
  const moved = (id, where) => { const order = page.phraseOrder(list, id, where); return order === null ? null : page.sortPhrases(list.map(item => (item.id === id ? { ...item, order } : item))).filter(item => !item.task).map(item => item.id); };
  assert.deepEqual(moved('p-c', 'up'), ['p-a', 'p-c', 'p-b']);
  assert.deepEqual(moved('p-a', 'down'), ['p-b', 'p-a', 'p-c']);
  assert.deepEqual(moved('p-c', 'top'), ['p-c', 'p-a', 'p-b']);
  assert.deepEqual(moved('p-a', 'bottom'), ['p-b', 'p-c', 'p-a']);
  assert.deepEqual(moved('p-a', '2'), ['p-b', 'p-a', 'p-c']);
  assert.equal(moved('p-a', 'up'), null, 'already first');
  assert.equal(moved('p-t', 'up'), null, 'the only one of its task');
});

test('what a tap inserts: a space unless the text before is empty or ends in white space or punctuation, Chinese punctuation too', async () => {
  const model = await import('../scripts/h5-shell/quick-phrases-model.mjs');
  for (const before of ['', 'a ', 'a\n', '\u597d\uff0c', '\u597d\u3002', '\u8bf4\uff1a', '\uff08', 'x.', 'x?', 'x)', '“', '\uff01', '\u3001']) assert.equal(model.phrasePiece(before, 'P'), 'P', JSON.stringify(before));
  for (const before of ['a', '\u597d', 'T-Agent 1', 'x+']) assert.equal(model.phrasePiece(before, 'P'), ' P', JSON.stringify(before));
  const list = [phrase('p-all'), phrase('p-own', { instance: T, task: '4' }), phrase('p-other', { instance: K, task: '4' })];
  const own = model.phrasesFor(list, { instance: T, task: '4' });
  assert.deepEqual([own.task.map(item => item.id), own.all.map(item => item.id)], [['p-own'], ['p-all']]);
  assert.deepEqual(model.phrasesFor(list, null).task, []);
  assert.deepEqual(model.taskIdentity({ sourceKey: 'remote:2', taskId: 4 }, [{ key: 'remote:2', instanceId: K }]), { instance: K, task: '4' });
  assert.equal(model.taskIdentity({ sourceKey: 'remote:3', taskId: 4 }, []), null);
});

// ---- The server and tcli ----
const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const TOKEN = 'a'.repeat(64);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-phrases-'));
const db = new Database(':memory:');
db.exec(`
  CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT, user_id TEXT);
  CREATE TABLE task_terminals (task_id INTEGER NOT NULL, terminal_id TEXT NOT NULL, agent TEXT, PRIMARY KEY (task_id, terminal_id));
`);
db.prepare("INSERT INTO tasks (id, title, user_id) VALUES (12, 'Work', 'owner')").run();
db.prepare("INSERT INTO task_terminals VALUES (12, 'term-a', 'claude')").run();
const service = createPageState({ db, owner: () => 'me', identity: () => ({ instance_id: T, name: 'T01' }) });
let base;
let server;
test.before(async () => {
  const app = express();
  app.use('/api/tcli', createPhraseRelayRouter({ db, service: () => service, owner: () => 'me', instance: () => T, verifyToken: (task, terminal, token) => task === 12 && token === TOKEN }));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); db.close(); fs.rmSync(work, { recursive: true, force: true }); });

const terminalEnv = () => ({ PATH: process.env.PATH, HOME: work, TA_HOOK_URL: `${base}/hooks/terminal-activity?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN });
const run = (args, env = terminalEnv()) => new Promise(resolve => {
  const child = spawn(process.execPath, [CLI, ...args], { env, cwd: work });
  const out = []; const err = [];
  child.stdout.on('data', c => out.push(c));
  child.stderr.on('data', c => err.push(c));
  child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
});

test('tcli phrases: add (all and --here), list, edit, move, rm; the exit codes; the limit', async () => {
  assert.equal((await run(['phrases', 'list'], { PATH: process.env.PATH, HOME: work })).code, 2);
  assert.match((await run(['phrases', 'help'])).out, /tcli phrases add "<text>" \[--here\]/);
  assert.match((await run(['phrases', 'list'])).out, /No quick phrases/);
  const one = await run(['phrases', 'add', '\u5b89\u5353\u7aef', '--json']);
  assert.equal(one.code, 0, one.err);
  const first = JSON.parse(one.out).phrase;
  assert.equal(first.scope, 'all');
  const here = JSON.parse((await run(['phrases', 'add', 'tagent', '--here', '--json'])).out).phrase;
  assert.deepEqual([here.scope, here.task, here.here], ['task', '12', true]);
  assert.match((await run(['phrases', 'add', 'tagent', '--here'])).out, /Already there/);
  const two = JSON.parse((await run(['phrases', 'add', 'mac\u7aef', '--json'])).out).phrase;
  assert.match((await run(['phrases', 'move', two.id, 'top'])).out, /Moved/);
  const list = JSON.parse((await run(['phrases', 'list', '--json'])).out).phrases;
  assert.deepEqual(list.filter(item => item.scope === 'all').map(item => item.text), ['mac\u7aef', '\u5b89\u5353\u7aef']);
  assert.match((await run(['phrases', 'edit', first.id, '\u5b89\u5353', '--here'])).out, /\[this task\]\s+\u5b89\u5353/);
  assert.match((await run(['phrases', 'edit', first.id, '--all'])).out, /\[all\]\s+\u5b89\u5353/);
  assert.equal((await run(['phrases', 'rm', here.id])).code, 0);
  assert.equal((await run(['phrases', 'rm', here.id])).code, 3, 'gone');
  assert.equal((await run(['phrases', 'add', 'x'.repeat(merge.PHRASE_TEXT_MAX + 1)])).code, 1);
  assert.equal((await run(['phrases', 'move', two.id, 'sideways'])).code, 1);
  // The page sees the same list, with the version raised.
  assert.deepEqual(service.read('me').phrases.map(item => item.text), ['mac\u7aef', '\u5b89\u5353']);
  service.change('me', { phrases: Array.from({ length: merge.PHRASE_MAX - 2 }, (_, index) => ({ id: `p-full-${index}`, text: `n${index}`, order: 100 + index })) });
  assert.throws(() => service.change('me', { phrases: [{ id: 'p-over', text: 'over' }] }), /PHRASE_LIMIT/);
  const over = await run(['phrases', 'add', 'over']);
  assert.equal(over.code, 1);
  assert.match(over.err, /remove one first/);
});
