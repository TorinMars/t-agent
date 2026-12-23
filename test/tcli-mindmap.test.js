// `tcli mindmap` (scripts/tcli-mindmap.js) and its relay (routes/tcli-mindmap.js; "Mind maps (tcli mindmap)" in docs/design/tcli.md): the credential gate, the
// page's own mind map API behind it, the CLI spawned as a terminal runs it against a small HTTP server built from the relay router (a real mind map service in a
// temporary folder), the retry after a 409, the main engine being offline, and the converters module that must run without any package.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { createMindmapService, MindmapError } = require('../services/mindmap');
const { createMindmapRelayRouter } = require('../routes/tcli-mindmap');
const { serverEnv } = require('../test-support/agent-homes');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const TOKEN = 'd'.repeat(64);
const MISSING = '11111111-1111-4111-8111-111111111111';
const UUID_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-mindmap-'));
const dataDir = path.join(work, 'data');
fs.mkdirSync(dataDir);

const db = new Database(':memory:');
db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
const verifyToken = (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN;
const AUTH = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': TOKEN };

const service = createMindmapService({ dataDir, log: () => {} });
// What a test makes happen between the CLI's read and its save: the service's `update` runs `interfere` first, once per call it is set for.
let interfere = null;
const flaky = { ...service, update: async (id, body) => { if (interfere) { const run = interfere; await run(id); } return service.update(id, body); } };
// A stand-in for the mind map sync (services/mindmap-sync.js), set by the tests of an engine that is not the main one.
let fakeSync = null;
// A stand-in for this machine's tasks (`--task`), the engine 'here' owning them.
const taskRows = new Map([[5, { id: 5, title: 'Task five', meta: { keep: 1 } }], [6, { id: 6, title: 'Task six', meta: null }]]);
let taskWriteFails = false;
// A stand-in for the message service of `tcli session` (services/session-messages.js), for `topic bind` and `topic send`.
const sends = [];
let sendState = 'sent';
const fakeMessages = () => ({
  resolve: async (caller, target) => {
    if (target !== 'Release agent') throw Object.assign(new Error('Session not found'), { statusCode: 404, code: 'SESSION_NOT_FOUND' });
    return { engine: { instance_id: 'here', name: 'T01' }, entry: { task_id: 5, terminal_id: 't-1', title: 'Release agent', task_title: 'Task five', agent: 'claude', state: 'idle' } };
  },
  send: async (caller, body, options) => { sends.push({ target: body.target, text: body.text, origin: options.origin }); return { run_id: 'sm_0123456789abcdef', state: sendState, target: {} }; },
  status: async () => ({ state: sendState, ...(sendState === 'failed' ? { reason: 'busy_timeout' } : {}) }),
});
const fakeTasks = {
  self: () => 'here', owner: () => 'here',
  get: id => (taskRows.has(id) ? { ...taskRows.get(id) } : null),
  update: (id, body) => { if (taskWriteFails) throw new Error('nope'); taskRows.set(id, { ...taskRows.get(id), ...body }); },
};
let server;
let otherMachine;
let base;
let otherBase;

const listen = app => new Promise(resolve => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => resolve(s)); });
const passOn = (req, res) => res.status(418).json({ passed_on: true, path: req.path });

test.before(async () => {
  const app = express();
  app.use('/api/tcli', createMindmapRelayRouter({ db, verifyToken, service: flaky, sync: () => fakeSync, tasks: () => fakeTasks, messages: fakeMessages }));
  app.use(passOn);
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const other = express();
  other.use('/api/tcli', createMindmapRelayRouter({ db, verifyToken, isLocal: () => false, service: flaky }));
  other.use(passOn);
  otherMachine = await listen(other);
  otherBase = `http://127.0.0.1:${otherMachine.address().port}`;
});
test.after(() => {
  for (const s of [server, otherMachine]) { s.closeAllConnections(); s.close(); }
  db.close();
  fs.rmSync(work, { recursive: true, force: true });
});

const api = async (method, route, { body, headers = AUTH, root = base } = {}) => {
  const response = await fetch(`${root}/api/tcli/mindmaps${route}`, { method, headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

function terminalEnv(overrides = {}) {
  return { PATH: process.env.PATH, HOME: work, TA_HOOK_URL: `${base}/hooks/terminal-activity?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN, ...overrides };
}
function tcli(args, { env = terminalEnv(), input } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd: work });
    const out = []; const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? undefined : input);
  });
}
const mm = (...args) => tcli(['mindmap', ...args]);
const ok = async (...args) => {
  const result = await mm(...args);
  assert.equal(result.code, 0, `tcli mindmap ${args.join(' ')} -> ${result.code}: ${result.err}`);
  return result;
};
const write = (name, text) => { const file = path.join(work, name); fs.writeFileSync(file, text); return file; };
// Where a topic is: the tree of a stored map as indented "text" lines.
const outline = record => {
  const lines = [];
  const walk = (node, depth) => { lines.push(`${'  '.repeat(depth)}${node.topic}`); (node.children || []).forEach(child => walk(child, depth + 1)); };
  walk(record.data.nodeData, 0);
  return lines.join('\n');
};
const idOf = out => { const found = UUID_TEXT.exec(out); assert.ok(found, out); return found[0]; };
const topicIdOf = (out, text) => { const found = new RegExp(`- ${text}  \\[([\\w-]+)\\]`).exec(out); assert.ok(found, `${text} in ${out}`); return found[1]; };

// ---------- The relay ----------

test('relay: no headers or another machine passes on; a missing or wrong credential is refused', async () => {
  assert.deepEqual((await api('GET', '', { headers: {} })).body, { passed_on: true, path: '/api/tcli/mindmaps' }, 'without the X-T-Agent headers the request goes on to the login gate');
  assert.equal((await api('GET', '', { headers: { ...AUTH }, root: otherBase })).status, 418, 'another machine goes on, even with a good credential');
  const partial = await api('GET', '', { headers: { 'X-T-Agent-Task': '12' } });
  assert.deepEqual([partial.status, partial.body.error], [401, 'TCLI_AUTH_REQUIRED']);
  const wrong = await api('GET', '', { headers: { ...AUTH, 'X-T-Agent-Token': 'e'.repeat(64) } });
  assert.deepEqual([wrong.status, wrong.body.error], [403, 'TCLI_AUTH_INVALID']);
  const unknownTask = await api('GET', '', { headers: { ...AUTH, 'X-T-Agent-Task': '99' } });
  assert.deepEqual([unknownTask.status, unknownTask.body.error], [403, 'TCLI_AUTH_INVALID']);
  const post = await api('POST', '', { headers: { ...AUTH, 'X-T-Agent-Token': 'e'.repeat(64) }, body: { title: 'x' } });
  assert.equal(post.status, 403, 'a write is refused before its body is read');
  assert.equal((await service.list()).length, 0);
});

test('relay: the page API behind the gate, with revisions, 409, 404 and the 8 MB limit', async () => {
  const created = await api('POST', '', { body: { title: 'Relay map', data: { nodeData: { id: 'r', topic: 'Relay map', children: [] } } } });
  assert.equal(created.status, 201);
  const { id } = created.body;
  assert.equal(created.body.revision, 1);
  assert.deepEqual((await api('GET', '')).body.maps.map(map => map.id), [id]);
  assert.equal((await api('GET', `/${id}`)).body.title, 'Relay map');
  assert.equal((await api('GET', `/${id}/head`)).body.revision, 1);
  const saved = await api('PUT', `/${id}`, { body: { revision: 1, title: 'Renamed' } });
  assert.deepEqual([saved.status, saved.body.revision, saved.body.title], [200, 2, 'Renamed']);
  const stale = await api('PUT', `/${id}`, { body: { revision: 1, title: 'Late' } });
  assert.deepEqual([stale.status, stale.body.error, stale.body.current_revision], [409, 'MINDMAP_CONFLICT', 2]);
  assert.equal((await api('PUT', `/${id}`, { body: { title: 'No revision' } })).body.error, 'INVALID_MINDMAP');
  assert.equal((await api('PUT', `/${id}`, { body: '{"revision":' })).status, 400, 'a broken body is INVALID_MINDMAP');
  assert.equal((await api('GET', `/${MISSING}`)).status, 404);
  assert.equal((await api('GET', '/not-an-id')).body.error, 'MINDMAP_NOT_FOUND');
  const huge = await api('POST', '', { body: JSON.stringify({ title: 'Huge', data: { nodeData: { topic: 'x'.repeat(9 * 1024 * 1024) } } }) });
  assert.deepEqual([huge.status, huge.body.error], [413, 'MINDMAP_TOO_LARGE']);
  const unknown = await api('PATCH', `/${id}`, { body: {} });
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'UNKNOWN_ROUTE']);
  assert.equal((await api('DELETE', `/${id}`)).status, 204);
  assert.equal((await api('GET', `/${id}`)).status, 404);
  assert.equal((await api('GET', '')).body.maps.length, 0);
});

test('relay: uses the sync function it was given, so a main engine that is away is the page\'s 503', async () => {
  fakeSync = {
    pageList: async () => ({ maps: [], sync: { main: { instance_id: 'i', name: 'K01', self: false, online: false } } }),
    pageGet: async () => { throw new MindmapError(503, 'MINDMAP_HOME_OFFLINE', 'This map is kept on K01, the main engine, which can\'t be reached right now'); },
  };
  try {
    const list = await api('GET', '');
    assert.equal(list.body.sync.main.online, false);
    const one = await api('GET', `/${MISSING}`);
    assert.deepEqual([one.status, one.body.error], [503, 'MINDMAP_HOME_OFFLINE']);
  } finally { fakeSync = null; }
});

// ---------- The CLI ----------

test('help, the group list and a call outside a T-Agent terminal', async () => {
  const help = await mm('help');
  assert.equal(help.code, 0);
  for (const command of ['list [--search T]', 'show <map>', 'create <title>', 'rename <map> <title>', 'rm <map> --yes', 'export <map>', 'topic add', 'topic edit', 'topic mv', 'topic rm']) assert.ok(help.out.includes(command), command);
  assert.match((await tcli(['help'])).out, /mindmap\s+read and edit the user's mind maps/);
  const outside = await tcli(['mindmap', 'list'], { env: { PATH: process.env.PATH, HOME: work } });
  assert.equal(outside.code, 2);
  assert.match(outside.err, /tcli works inside a T-Agent terminal/);
  assert.equal((await mm('nope')).code, 1);
  assert.equal((await mm('topic', 'nope')).code, 1);
  assert.equal((await mm('topic')).code, 1);
});

test('create: blank, from Markdown, from outline text on stdin, from JSON; show prints the tree with ids', async () => {
  assert.equal((await ok('list')).out.trim(), 'No mind maps');

  const blank = await ok('create', 'Alpha');
  const blankId = idOf(blank.out);
  assert.equal(blank.out.trim(), blankId, 'prints the new id and nothing else');
  const stored = await service.get(blankId);
  assert.equal(stored.title, 'Alpha');
  assert.equal(stored.data.nodeData.topic, 'Alpha', 'the root is the title');
  assert.equal(stored.data.direction, 1, 'the one layout');

  const shown = (await ok('show', blankId)).out;
  assert.match(shown, new RegExp(`^Alpha  \\(map ${blankId}, revision 1, 1 topics\\)\\n- Alpha  \\[${stored.data.nodeData.id}\\] \\(root\\)\\n$`));

  const md = write('plan.md', '# Plan\n\n> The plan note\n\n- Phase 1\n  - [Task A](https://example.com/a)\n  - Task B\n    More about B\n- Phase 2\n');
  const fromMd = await ok('create', 'Plan map', '--from', md);
  const mdId = idOf(fromMd.out);
  const tree = (await ok('show', 'plan map')).out; // by title, any case
  assert.match(tree, new RegExp(`^Plan map  \\(map ${mdId}, revision 1, 5 topics\\)`));
  assert.match(tree, /^- Plan  \[[\w-]+\] \(root\)\n  > The plan note\n  - Phase 1  \[[\w-]+\]\n    - Task A  \[[\w-]+\] https:\/\/example\.com\/a\n    - Task B  \[[\w-]+\]\n      > More about B\n  - Phase 2  \[[\w-]+\]\n$/m);
  assert.match((await ok('show', mdId, '--depth', '1')).out, /- Phase 1  \[[\w-]+\] \(\+2 below\)\n {2}- Phase 2/);
  assert.equal((await service.get(mdId)).title, 'Plan map', 'the map is named by the title argument, its root by the file');

  const fromStdin = await mm('create', 'Stdin map', '--from', '-', '--format', 'txt', '--json');
  assert.equal(fromStdin.code, 1, 'no input at all is an empty file, not a map');
  const outlineMap = await tcli(['mindmap', 'create', 'Outline map', '--from', '-', '--format', 'txt'], { input: 'Top\n\tLeft\n\t\tDeep\n\tRight\n' });
  assert.equal(outlineMap.code, 0, outlineMap.err);
  assert.equal(outline(await service.get(idOf(outlineMap.out))), 'Top\n  Left\n    Deep\n  Right');
  const several = await tcli(['mindmap', 'create', 'Several roots', '--from', '-'], { input: '- one\n- two\n' });
  assert.equal(outline(await service.get(idOf(several.out))), 'Several roots\n  one\n  two', 'several top-level items go under a root named by the title');

  const whole = write('whole.json', JSON.stringify({ title: 'ignored', data: { nodeData: { id: 'a1', topic: 'From JSON', hyperLink: 'javascript:alert(1)', style: { color: 'red' }, children: [{ id: 'a2', topic: 'Child', direction: 0 }] }, direction: 0 } }));
  const fromRecord = await ok('create', 'Json map', '--from', whole);
  const jsonDoc = (await service.get(idOf(fromRecord.out))).data;
  assert.equal(outline({ data: jsonDoc }), 'From JSON\n  Child');
  assert.equal(jsonDoc.nodeData.hyperLink, undefined, 'passed through sanitizeDoc: no javascript: link');
  assert.equal(jsonDoc.nodeData.style, undefined);
  assert.equal(jsonDoc.nodeData.children[0].direction, undefined, 'no direction on topics');
  assert.equal(jsonDoc.direction, 1);
  const bare = write('bare.json', JSON.stringify({ nodeData: { topic: 'Bare', children: [{ topic: 'Kid' }] } }));
  assert.equal(outline({ data: (await service.get(idOf((await ok('create', 'Bare', '--from', bare)).out))).data }), 'Bare\n  Kid');

  const asJson = JSON.parse((await ok('create', 'With json', '--json')).out);
  assert.equal(asJson.title, 'With json');
  assert.equal(asJson.revision, 1);

  // Refusals: exit 1 and nothing is made.
  const before = (await service.list()).length;
  for (const args of [['create'], ['create', '  '], ['create', 'x'.repeat(201)], ['create', 'Bad', '--from', path.join(work, 'missing.md')], ['create', 'Bad', '--from', write('notes.dat', 'x')], ['create', 'Bad', '--from', write('broken.json', '{'), '--format', 'json'], ['create', 'Bad', '--from', write('empty.md', '\n\n')], ['create', 'Bad', '--format', 'md'], ['create', 'Bad', '--from', md, '--format', 'opml']]) {
    const result = await mm(...args);
    assert.equal(result.code, 1, `${args.join(' ')}: ${result.err}`);
  }
  assert.equal((await service.list()).length, before);
});

test('list: one line per map, --search, --json', async () => {
  const lines = (await ok('list')).out.trim().split('\n');
  assert.equal(lines.length, (await service.list()).length);
  assert.match(lines[0], /^[0-9a-f-]{36} {2}\d{4}-\d\d-\d\d \d\d:\d\d {2} +[\d.]+ [KB]B?\s* {2}.+$/);
  assert.equal((await ok('list', '--search', 'PLAN')).out.trim().split('\n').length, 1);
  assert.match((await ok('list', '--search', 'zzz')).out, /No mind map has "zzz" in its title/);
  const json = JSON.parse((await ok('list', '--json', '--search', 'alpha')).out);
  assert.deepEqual(json.maps.map(map => map.title), ['Alpha']);
  assert.equal((await mm('list', 'extra')).code, 1);
});

test('the map: an id, an exact title in any case, several titles (exit 1 with ids), none (exit 3)', async () => {
  const a = idOf((await ok('create', 'Twin')).out);
  const b = idOf((await ok('create', 'twin')).out);
  const ambiguous = await mm('show', 'TWIN');
  assert.equal(ambiguous.code, 1);
  assert.ok(ambiguous.err.includes(a) && ambiguous.err.includes(b), ambiguous.err);
  assert.match(ambiguous.err, /use an id/);
  const none = await mm('show', 'No such map');
  assert.equal(none.code, 3);
  assert.match(none.err, /No mind map titled "No such map"/);
  assert.equal((await mm('show', MISSING)).code, 3, 'an id that does not exist');
  assert.equal((await mm('rm', 'Twin', '--yes')).code, 1, 'rm by an ambiguous title refuses too');
  assert.equal((await service.list()).filter(map => map.title.toLowerCase() === 'twin').length, 2);
  await ok('rm', a, '--yes');
  await ok('rm', b, '--yes');
});

test('rename and rm: rm needs --yes, a removed map is gone', async () => {
  const id = idOf((await ok('create', 'Temp name')).out);
  const renamed = await ok('rename', 'temp name', 'Final', 'name');
  assert.match(renamed.out, /Renamed to "Final name"/);
  const record = await service.get(id);
  assert.deepEqual([record.title, record.revision], ['Final name', 2]);
  assert.equal(record.data.nodeData.topic, 'Temp name', 'rename changes the title only');
  assert.equal((await mm('rename', id, '  ')).code, 1);
  assert.equal((await mm('rename', id)).code, 1);

  const without = await mm('rm', id);
  assert.equal(without.code, 1);
  assert.match(without.err, /add --yes/);
  assert.equal((await service.get(id)).title, 'Final name', 'nothing was removed');
  const removed = await ok('rm', 'Final name', '--yes');
  assert.match(removed.out, /Removed "Final name" /);
  assert.equal((await mm('show', id)).code, 3);
  assert.equal((await mm('rm', id, '--yes')).code, 3, 'removing it again is not found');
  assert.deepEqual(JSON.parse((await ok('rm', idOf((await ok('create', 'Json rm')).out), '--yes', '--json')).out).removed, true);
});

test('export: md, txt, opml, mm, json to stdout and to a file (never over an existing one without --force)', async () => {
  const id = idOf((await ok('create', 'Export me', '--from', write('export.md', '# Root\n\n- [A](https://example.com)\n  - A1\n    a note\n- B\n'))).out);
  const md = (await ok('export', id)).out;
  assert.equal(md, '# Root\n\n- [A](https://example.com)\n  - A1\n    a note\n- B\n');
  assert.equal((await ok('export', id, '--format', 'txt')).out, 'Root\n\tA\n\t\tA1\n\tB\n');
  const opml = (await ok('export', id, '--format', 'opml')).out;
  assert.match(opml, /<opml version="2\.0">/);
  assert.match(opml, /<title>Export me<\/title>/);
  assert.match(opml, /text="A1" _note="a note"/);
  assert.match(opml, /url="https:\/\/example\.com"/);
  const freemind = (await ok('export', id, '--format', 'mm')).out;
  assert.match(freemind, /<map version="1\.0\.1">/);
  assert.match(freemind, /TEXT="A" POSITION="right" LINK="https:\/\/example\.com"/);
  const exported = JSON.parse((await ok('export', id, '--format', 'json')).out);
  assert.equal(exported.title, 'Export me');
  assert.equal(exported.data.nodeData.children[0].hyperLink, 'https://example.com');
  // Round trip: the JSON export is accepted by create --from.
  const again = idOf((await ok('create', 'Round trip', '--from', write('round.json', JSON.stringify(exported)))).out);
  assert.equal(outline(await service.get(again)), outline(await service.get(id)).replace(/^Root/, 'Root'));

  const file = path.join(work, 'out.md');
  const saved = await ok('export', id, '-o', file);
  assert.match(saved.out, /^Saved .*out\.md \(/);
  assert.equal(fs.readFileSync(file, 'utf8'), md);
  const refused = await mm('export', id, '-o', file);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /exists; add --force/);
  fs.writeFileSync(file, 'old');
  assert.equal((await mm('export', id, '--format', 'txt', '-o', file)).code, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'old', 'an existing file is not touched');
  await ok('export', id, '--format', 'txt', '-o', file, '--force');
  assert.equal(fs.readFileSync(file, 'utf8'), 'Root\n\tA\n\t\tA1\n\tB\n');
  assert.deepEqual(fs.readdirSync(work).filter(name => name.includes('tcli-part')), [], 'no part file is left');
  assert.equal((await ok('export', id, '-o', '-')).out, md, '-o - is stdout');
  assert.equal((await mm('export', id, '--format', 'xmind')).code, 1);
  await ok('rm', id, '--yes');
  await ok('rm', again, '--yes');
});

test('topic add: under root, by id, by a unique text; an ambiguous text is exit 1; a note, a link, --before and --after', async () => {
  const id = idOf((await ok('create', 'Tree', '--from', write('tree.md', '# Tree\n\n- Branch\n  - Leaf\n- Twig\n  - Leaf\n- Last\n'))).out);
  let shown = (await ok('show', id)).out;
  const branch = topicIdOf(shown, 'Branch');

  const underRoot = (await ok('topic', 'add', 'Tree', 'root', 'New', 'first', 'level')).out.trim();
  assert.match(underRoot, /^mm[\w-]+$/, 'prints the new topic id');
  const underId = (await ok('topic', 'add', id, branch, 'Under id', '--note', 'a note\nsecond line', '--link', 'https://example.com/x')).out.trim();
  const underText = (await ok('topic', 'add', id, 'Last', 'Under text')).out.trim();
  let record = await service.get(id);
  assert.equal(outline(record), 'Tree\n  Branch\n    Leaf\n    Under id\n  Twig\n    Leaf\n  Last\n    Under text\n  New first level');
  const added = record.data.nodeData.children[0].children[1];
  assert.deepEqual([added.id, added.note, added.hyperLink], [underId, 'a note\nsecond line', 'https://example.com/x']);
  assert.equal(record.data.nodeData.children[3].id, underRoot);
  assert.equal(underText, record.data.nodeData.children[2].children[0].id);
  assert.equal(record.revision, 4, 'one save per command');
  assert.equal(record.data.direction, 1);
  assert.equal(JSON.stringify(record.data).includes('"direction":0'), false);

  const ambiguous = await mm('topic', 'add', id, 'Leaf', 'Nope');
  assert.equal(ambiguous.code, 1);
  assert.match(ambiguous.err, /"Leaf" is the text of 2 topics; use an id/);
  assert.match(ambiguous.err, /\[mm[\w-]+\] Tree > Branch > Leaf/);
  assert.match(ambiguous.err, /\[mm[\w-]+\] Tree > Twig > Leaf/);
  assert.equal((await mm('topic', 'add', id, 'Nothing like it', 'x')).code, 3);
  assert.equal((await mm('topic', 'add', id, 'root', 'x', '--link', 'javascript:alert(1)')).code, 1);
  assert.equal((await mm('topic', 'add', id, 'root', 'x', '--before', 'a', '--after', 'b')).code, 1);
  assert.equal((await mm('topic', 'add', id, 'root')).code, 1);
  assert.equal((await mm('topic', 'add', id, 'root', 'x'.repeat(20001))).code, 1, 'over the topic text limit');
  assert.equal((await service.get(id)).revision, 4, 'refusals save nothing');

  await ok('topic', 'add', id, 'root', 'Before Branch', '--before', 'Branch');
  await ok('topic', 'add', id, 'root', 'After Twig', '--after', 'Twig');
  await ok('topic', 'add', id, 'root', 'By id', '--before', branch);
  assert.deepEqual((await service.get(id)).data.nodeData.children.map(child => child.topic), ['Before Branch', 'By id', 'Branch', 'Twig', 'After Twig', 'Last', 'New first level']);
  assert.equal((await mm('topic', 'add', id, 'root', 'x', '--before', 'Leaf')).code, 3, 'a sibling is looked up among the children of the parent');
  const asJson = JSON.parse((await ok('topic', 'add', id, 'root', 'Json one', '--json')).out);
  assert.equal(asJson.map, id);
  assert.match(asJson.id, /^mm/);
  await ok('rm', id, '--yes');
});

test('topic edit: text, note, link; an empty note or link removes it', async () => {
  const id = idOf((await ok('create', 'Edit map', '--from', write('edit.md', '# Edit map\n\n- [Item](https://example.com/one)\n  a note here\n- Other\n'))).out);
  const item = topicIdOf((await ok('show', id)).out, 'Item');
  assert.match((await ok('topic', 'edit', id, 'Item', '--text', 'Item renamed')).out, new RegExp(`Edited \\[${item}\\]`));
  let node = (await service.get(id)).data.nodeData.children[0];
  assert.deepEqual([node.id, node.topic, node.note, node.hyperLink], [item, 'Item renamed', 'a note here', 'https://example.com/one']);
  await ok('topic', 'edit', id, item, '--note', 'new note', '--link', 'https://example.com/two');
  node = (await service.get(id)).data.nodeData.children[0];
  assert.deepEqual([node.note, node.hyperLink], ['new note', 'https://example.com/two']);
  await ok('topic', 'edit', id, item, '--link', '');
  node = (await service.get(id)).data.nodeData.children[0];
  assert.equal(node.hyperLink, undefined);
  assert.equal(node.note, 'new note');
  await ok('topic', 'edit', id, item, '--note', '');
  node = (await service.get(id)).data.nodeData.children[0];
  assert.equal('note' in node, false);
  await ok('topic', 'edit', id, 'root', '--text', 'Edit map (root)');
  assert.equal((await service.get(id)).data.nodeData.topic, 'Edit map (root)');
  assert.equal((await service.get(id)).title, 'Edit map (root)', 'the title was the root text, so it follows it');
  assert.equal((await mm('topic', 'edit', id, item)).code, 1, 'nothing to change');
  assert.equal((await mm('topic', 'edit', id, item, '--text', ' ')).code, 1);
  assert.equal((await mm('topic', 'edit', id, 'Missing topic', '--text', 'x')).code, 3);
  await ok('rm', id, '--yes');
});

// "The title follows the root topic" in docs/design/mind-maps.md: the server applies the rule to tcli's saves (data without a title).
test('topic edit root: the title follows the root while they are the same; rename makes them independent; create keeps root = title', async () => {
  const id = idOf((await ok('create', 'Linked')).out);
  const titleOf = async () => (await service.get(id)).title;
  const rootOf = async () => (await service.get(id)).data.nodeData.topic;
  await ok('topic', 'edit', id, 'root', '--text', 'Linked two');
  assert.equal(await titleOf(), 'Linked two');
  await ok('topic', 'add', id, 'root', 'A child');
  assert.equal(await titleOf(), 'Linked two', 'another topic changes nothing');
  await ok('rename', id, 'Own', 'title');
  assert.equal(await rootOf(), 'Linked two', 'a rename changes the title only');
  await ok('topic', 'edit', id, 'root', '--text', 'Third');
  assert.deepEqual([await titleOf(), await rootOf()], ['Own title', 'Third'], 'not linked: the title stays');
  await ok('rename', id, 'Third');
  await ok('topic', 'edit', id, 'root', '--text', 'Fourth');
  assert.equal(await titleOf(), 'Fourth', 'equal again: linked again');
  const shown = JSON.parse((await ok('topic', 'edit', id, 'root', '--text', 'Fifth', '--json')).out);
  assert.equal(shown.map, id);
  assert.equal(await titleOf(), 'Fifth');
  // A file whose root differs from the title: they are independent from the start.
  const other = idOf((await ok('create', 'Named map', '--from', write('named.md', '# Its root\n\n- a\n'))).out);
  await ok('topic', 'edit', other, 'root', '--text', 'New root');
  assert.equal((await service.get(other)).title, 'Named map');
  // The page's save sends its title, which is kept as sent.
  const record = await service.get(id);
  const answer = await api('PUT', `/${id}`, { body: { revision: record.revision, title: 'Page title', data: { ...record.data, nodeData: { ...record.data.nodeData, topic: 'Page root' } } } });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.title, 'Page title');
  await ok('rm', id, '--yes');
  await ok('rm', other, '--yes');
});

test('topic mv: refuses the root and a move into its own branch; keeps the order; shifts summaries', async () => {
  const id = idOf((await ok('create', 'Move map', '--from', write('move.md', '# Move map\n\n- A\n  - A1\n    - A1x\n  - A2\n- B\n- C\n- D\n'))).out);
  const refusedRoot = await mm('topic', 'mv', id, 'root', 'A');
  assert.equal(refusedRoot.code, 1);
  assert.match(refusedRoot.err, /root topic cannot be moved/);
  const own = await mm('topic', 'mv', id, 'A', 'A1x');
  assert.equal(own.code, 1);
  assert.match(own.err, /into its own branch/);
  assert.equal((await mm('topic', 'mv', id, 'A', 'A')).code, 1, 'into itself');
  assert.equal((await mm('topic', 'mv', id, 'A1', 'Nowhere')).code, 3);
  assert.equal((await service.get(id)).revision, 1);

  assert.match((await ok('topic', 'mv', id, 'A1x', 'B')).out, /Moved \[mm[\w-]+\] under \[mm[\w-]+\]/);
  assert.equal(outline(await service.get(id)), 'Move map\n  A\n    A1\n    A2\n  B\n    A1x\n  C\n  D');
  await ok('topic', 'mv', id, 'D', 'root', '--before', 'A');
  assert.deepEqual((await service.get(id)).data.nodeData.children.map(child => child.topic), ['D', 'A', 'B', 'C']);
  await ok('topic', 'mv', id, 'D', 'root', '--after', 'B');
  assert.deepEqual((await service.get(id)).data.nodeData.children.map(child => child.topic), ['A', 'B', 'D', 'C'], 'a move inside one parent closes the gap first');
  await ok('topic', 'mv', id, 'A', 'root');
  assert.deepEqual((await service.get(id)).data.nodeData.children.map(child => child.topic), ['B', 'D', 'C', 'A'], 'to the end');
  assert.equal((await mm('topic', 'mv', id, 'B', 'root', '--before', 'B')).code, 1);
  await ok('rm', id, '--yes');

  // The ranges of a summary (children `start`..`end` of its parent) follow the children that come and go.
  const doc = { nodeData: { id: 'root1', topic: 'Sum', children: ['a', 'b', 'c', 'd'].map(x => ({ id: `n${x}`, topic: x })) }, arrows: [{ id: 'ar1', label: '', from: 'nb', to: 'nd', delta1: { x: 1, y: 1 }, delta2: { x: 1, y: 1 } }], summaries: [{ id: 's1', parent: 'root1', start: 1, end: 2, label: '' }] };
  const sumId = idOf((await ok('create', 'Sum map', '--from', write('sum.json', JSON.stringify(doc)))).out);
  await ok('topic', 'add', sumId, 'root', 'front', '--before', 'a');
  assert.deepEqual((await service.get(sumId)).data.summaries.map(s => [s.start, s.end]), [[2, 3]], 'a topic added before the range moves it');
  await ok('topic', 'add', sumId, 'root', 'inside', '--before', 'c');
  assert.deepEqual((await service.get(sumId)).data.summaries.map(s => [s.start, s.end]), [[2, 4]], 'a topic added inside the range widens it');
  await ok('topic', 'rm', sumId, 'front', '--yes');
  assert.deepEqual((await service.get(sumId)).data.summaries.map(s => [s.start, s.end]), [[1, 3]]);
  await ok('topic', 'rm', sumId, 'd', '--yes');
  await ok('topic', 'rm', sumId, 'nb', '--yes');
  assert.equal((await service.get(sumId)).data.arrows.length, 0, 'an arrow to a removed topic goes with it');
  await ok('rm', sumId, '--yes');
});

test('topic rm: needs --yes, removes the branch, never the root', async () => {
  const id = idOf((await ok('create', 'Rm map', '--from', write('rm.md', '# Rm map\n\n- A\n  - A1\n  - A2\n- B\n'))).out);
  const without = await mm('topic', 'rm', id, 'A');
  assert.equal(without.code, 1);
  assert.match(without.err, /add --yes/);
  assert.equal((await service.get(id)).revision, 1);
  const root = await mm('topic', 'rm', id, 'root', '--yes');
  assert.equal(root.code, 1);
  assert.match(root.err, /root topic cannot be removed/);
  assert.match((await ok('topic', 'rm', id, 'A', '--yes')).out, /Removed \[mm[\w-]+\] and 2 below it/);
  assert.equal(outline(await service.get(id)), 'Rm map\n  B');
  assert.equal((await mm('topic', 'rm', id, 'A', '--yes')).code, 3);
  assert.match((await ok('topic', 'rm', id, 'B', '--yes')).out, /^Removed \[mm[\w-]+\]\n$/);
  assert.equal((await mm('topic', 'rm', id)).code, 1);
  await ok('rm', id, '--yes');
});

test('--task: add, edit and remove a link; show and json export carry it; the task gets its way back', async () => {
  const id = idOf((await ok('create', 'Linked plan')).out);
  const topic = (await ok('topic', 'add', id, 'root', 'Write', '--task', '5')).out.trim();
  const stored = async () => (await service.get(id)).data.nodeData.children[0].task;
  assert.deepEqual(await stored(), { instance: 'here', id: 5 });
  assert.deepEqual(taskRows.get(5).meta, { keep: 1, mindmap: { instance: 'here', map: id, topic, title: 'Linked plan' } });
  assert.match((await ok('show', id)).out, new RegExp(`- Write  \\[${topic}\\] task:5`));
  assert.deepEqual(JSON.parse((await ok('show', id, '--json')).out).data.nodeData.children[0].task, { instance: 'here', id: 5 });
  assert.deepEqual(JSON.parse((await ok('export', id, '--format', 'json')).out).data.nodeData.children[0].task, { instance: 'here', id: 5 });
  assert.doesNotMatch((await ok('export', id)).out, /task/);
  // Other edits keep it; the instance:id form names another engine, whose task cannot be told the way back: a warning, exit 0.
  await ok('topic', 'edit', id, topic, '--text', 'Write it');
  assert.deepEqual(await stored(), { instance: 'here', id: 5 });
  const away = await ok('topic', 'edit', id, topic, '--task', 'other-engine:9');
  assert.match(away.err, /Warning: task 9 was not given its way back/);
  assert.deepEqual(await stored(), { instance: 'other-engine', id: 9 });
  assert.deepEqual(taskRows.get(5).meta, { keep: 1 }, 'the replaced task loses its way back');
  await ok('topic', 'edit', id, topic, '--task', '6');
  assert.equal(taskRows.get(6).meta.mindmap.topic, topic);
  await ok('topic', 'edit', id, topic, '--task', '');
  assert.equal(await stored(), undefined, 'a save that names the feature removes the link');
  assert.equal(taskRows.get(6).meta, null);
  taskWriteFails = true;
  const failed = await mm('topic', 'edit', id, topic, '--task', '5');
  taskWriteFails = false;
  assert.equal(failed.code, 0);
  assert.match(failed.err, /Warning: task 5/);
  const missing = await mm('topic', 'edit', id, topic, '--task', '404');
  assert.equal(missing.code, 3, missing.err);
  assert.equal((await mm('topic', 'edit', id, topic, '--task', 'abc')).code, 1);
  // A map made from a JSON export is a copy: no links.
  const file = write('linked.json', (await ok('export', id, '--format', 'json')).out);
  const copy = idOf((await ok('create', 'Copy', '--from', file)).out);
  assert.equal((await service.get(copy)).data.nodeData.children[0].task, undefined);
  for (const made of [id, copy]) await ok('rm', made, '--yes');
});

test('a map the page never saved (data: null) shows its title as the root and takes topics', async () => {
  const bare = await service.create({ title: 'Never saved' });
  assert.equal(bare.data, null);
  assert.match((await ok('show', bare.id)).out, /1 topics\)\n- Never saved {2}\[[\w-]+\] \(root\)/);
  await ok('topic', 'add', bare.id, 'root', 'First');
  assert.equal(outline(await service.get(bare.id)), 'Never saved\n  First');
  assert.equal((await service.get(bare.id)).data.direction, 1);
  await ok('rm', bare.id, '--yes');
});

test('a change between the read and the save: the same change is applied to the fresh revision, once', async () => {
  const id = idOf((await ok('create', 'Race', '--from', write('race.md', '# Race\n\n- Base\n'))).out);
  // Someone else adds a topic (through the service, as the page would) between tcli's read and its save.
  const elsewhere = async (mapId, label) => {
    const current = await service.get(mapId);
    const data = JSON.parse(JSON.stringify(current.data));
    data.nodeData.children.push({ id: `else${label}`, topic: `Elsewhere ${label}`, children: [] });
    await service.update(mapId, { revision: current.revision, data });
  };
  let runs = 0;
  interfere = async mapId => { interfere = null; runs += 1; await elsewhere(mapId, 'one'); };
  try {
    const added = await ok('topic', 'add', id, 'Base', 'Mine');
    assert.equal(runs, 1);
    assert.match(added.out, /^mm[\w-]+$/m);
    const record = await service.get(id);
    assert.equal(outline(record), 'Race\n  Base\n    Mine\n  Elsewhere one', 'both changes are there');
    assert.equal(record.revision, 3, 'created, the other change, ours');

    // Renaming the map meets a change too.
    interfere = async mapId => { interfere = null; await elsewhere(mapId, 'two'); };
    await ok('rename', id, 'Race renamed');
    assert.deepEqual([(await service.get(id)).title, (await service.get(id)).revision], ['Race renamed', 5]);

    // A second clash: exit 1, a clear message, and tcli's change is not saved.
    interfere = async mapId => { await elsewhere(mapId, `again${Math.random()}`); };
    const twice = await mm('topic', 'add', id, 'root', 'Never saved');
    assert.equal(twice.code, 1);
    assert.match(twice.err, /changed twice while it was being edited, so nothing was saved/);
    assert.match(twice.err, /MINDMAP_CONFLICT/);
    assert.ok(!outline(await service.get(id)).includes('Never saved'));
  } finally { interfere = null; }
  // If the topic the change names is gone in the fresh document, the retry says so (exit 3) and saves nothing.
  const fresh = await service.get(id);
  interfere = async mapId => {
    interfere = null;
    const current = await service.get(mapId);
    const data = JSON.parse(JSON.stringify(current.data));
    data.nodeData.children = data.nodeData.children.filter(child => child.topic !== 'Base');
    await service.update(mapId, { revision: current.revision, data });
  };
  try {
    const gone = await mm('topic', 'edit', id, 'Base', '--text', 'Base 2');
    assert.equal(gone.code, 3);
  } finally { interfere = null; }
  assert.equal(outline(await service.get(id)).includes('Base'), false);
  assert.ok(fresh.revision < (await service.get(id)).revision);
  await ok('rm', id, '--yes');
});

test('the main engine is away: list says so (exit 4) and a map says what the server says', async () => {
  fakeSync = {
    pageList: async () => ({ maps: [], sync: { main: { instance_id: 'i', name: 'K01', self: false, online: false } } }),
    pageGet: async () => { throw new MindmapError(503, 'MINDMAP_HOME_OFFLINE', 'This map is kept on K01, the main engine, which can\'t be reached right now'); },
    pageUpdate: async () => { throw new MindmapError(503, 'MINDMAP_HOME_OFFLINE', 'This map is kept on K01, the main engine, which can\'t be reached right now'); },
    pageCreate: async () => { throw new MindmapError(503, 'MINDMAP_HOME_OFFLINE', 'K01, the main engine, is offline. Mind maps open again when it is back.'); },
  };
  try {
    const list = await mm('list');
    assert.equal(list.code, 4);
    assert.equal(list.err.trim(), 'tcli: K01, the main engine, is offline. Mind maps open again when it is back.');
    assert.equal((await mm('list', '--json')).code, 4);
    assert.equal((await mm('show', 'Some title')).code, 4, 'a title cannot be looked up while the list is out of reach');
    const show = await mm('show', MISSING);
    assert.equal(show.code, 4);
    assert.match(show.err, /This map is kept on K01, the main engine, which can't be reached right now \(MINDMAP_HOME_OFFLINE\)/);
    const create = await mm('create', 'Offline');
    assert.deepEqual([create.code, /K01, the main engine, is offline/.test(create.err)], [4, true]);
    assert.equal((await mm('topic', 'add', MISSING, 'root', 'x')).code, 4);
  } finally { fakeSync = null; }
  // A company computer whose home is away lists its cache, with the page's sentence on stderr.
  fakeSync = { pageList: async () => ({ maps: [], sync: { cache_only: true, home_name: 'Home Mac', home_online: false, waiting: 2 } }) };
  try {
    const cached = await mm('list');
    assert.equal(cached.code, 0);
    assert.match(cached.err, /Home Mac can't be reached\. These are the maps opened on this computer lately;.* 2 changes wait\./);
  } finally { fakeSync = null; }
});

test('errors: a wrong credential is exit 2, an unreachable T-Agent is exit 4, --json errors are JSON', async () => {
  assert.equal((await tcli(['mindmap', 'list'], { env: terminalEnv({ TA_HOOK_TOKEN: 'e'.repeat(64) }) })).code, 2);
  const unreachable = await tcli(['mindmap', 'list'], { env: terminalEnv({ TA_HOOK_URL: 'http://127.0.0.1:9/hooks?task=12&terminal=term-a' }) });
  assert.equal(unreachable.code, 4);
  assert.match(unreachable.err, /Cannot reach T-Agent/);
  const failure = await mm('show', MISSING, '--json');
  assert.equal(failure.code, 3);
  assert.equal(JSON.parse(failure.err).error, 'MINDMAP_NOT_FOUND');
});

// ---------- The converters that run on a real install ----------

const MINDMAP_DIR = path.resolve(__dirname, '../scripts/mindmap');

// The module specifiers of a file: static imports, re-exports and dynamic import() calls with a literal.
function specifiersOf(file) {
  const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found = [];
  for (const match of source.matchAll(/(?:^|[;\s}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)) found.push(match[1]);
  for (const match of source.matchAll(/(?:^|[;\s])import\s*['"]([^'"]+)['"]/g)) found.push(match[1]);
  for (const match of source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(match[1]);
  for (const match of source.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(match[1]);
  return found;
}

test('text-formats.mjs: its static import graph has no package, only files of scripts/mindmap or node: built-ins', () => {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of specifiersOf(file)) {
      if (specifier.startsWith('node:')) continue;
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), `${path.relative(MINDMAP_DIR, file)} imports the package "${specifier}": a real install (npm ci --omit=dev) has no dev packages, so tcli could not load it`);
      const target = path.resolve(path.dirname(file), specifier);
      assert.ok(fs.existsSync(target), `${specifier} from ${file}`);
      visit(target);
    }
  };
  visit(path.join(MINDMAP_DIR, 'text-formats.mjs'));
  assert.ok(seen.has(path.join(MINDMAP_DIR, 'doc.mjs')));
  assert.ok(!seen.has(path.join(MINDMAP_DIR, 'xmind.mjs')), 'xmind.mjs imports fflate, a dev dependency');
  // The walker itself recognises a package import.
  const probe = path.join(work, 'probe.mjs');
  fs.writeFileSync(probe, "import { x } from 'fflate';\nexport * from 'left-pad';\nconst y = await import('zod');\n");
  assert.deepEqual(specifiersOf(probe), ['fflate', 'left-pad', 'zod']);
});

test('text-formats.mjs and doc.mjs load and work on their own, in a folder with no node_modules above it', async () => {
  const isolated = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-mindmap-isolated-'));
  try {
    const copy = path.join(isolated, 'mindmap');
    fs.mkdirSync(copy);
    for (const name of ['text-formats.mjs', 'doc.mjs', 'image.mjs']) fs.copyFileSync(path.join(MINDMAP_DIR, name), path.join(copy, name));
    const script = `const f = await import(${JSON.stringify(path.join(copy, 'text-formats.mjs'))}); const d = await import(${JSON.stringify(path.join(copy, 'doc.mjs'))});
      const doc = f.docFromNodes(f.parseOutline('# T\\n- a\\n  - b').nodes, 'x'); process.stdout.write(f.toMarkdown([doc.nodeData]) + '|' + d.countTopics(doc.nodeData));`;
    const out = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: isolated, env: { PATH: process.env.PATH } });
      const chunks = []; const errors = [];
      child.stdout.on('data', c => chunks.push(c));
      child.stderr.on('data', c => errors.push(c));
      child.on('close', code => (code === 0 ? resolve(Buffer.concat(chunks).toString()) : reject(new Error(Buffer.concat(errors).toString()))));
    });
    assert.equal(out, '# T\n\n- a\n  - b|3');
  } finally { fs.rmSync(isolated, { recursive: true, force: true }); }
});

test('formats.mjs and xmind.mjs still export what the page and the older tests import', async () => {
  const text = await import('../scripts/mindmap/text-formats.mjs');
  const formats = await import('../scripts/mindmap/formats.mjs');
  const xmind = await import('../scripts/mindmap/xmind.mjs');
  for (const name of Object.keys(text)) assert.equal(formats[name], text[name], `formats.${name}`);
  for (const name of ['importFile', 'TEXT_LIMIT', 'XmindError', 'parseHtmlList']) assert.ok(name in formats, name);
  assert.equal(xmind.iconsFor, text.iconsFor);
  assert.equal(xmind.escapeXml, text.escapeXml);
  assert.equal(new formats.FormatError('x') instanceof text.FormatError, true, 'one FormatError class');
});

// ---------- The real server.js ----------

// The relay as server.js mounts it (before the body parsers and the gates), with a terminal token made the way routes/terminal.js makes it: an HMAC of
// task and terminal with the secret in engine_identity. A temporary data folder; the CLI is spawned against the real port.
test('server.js: the relay sits before the parsers and the gates, and tcli mindmap works end to end', { timeout: 60000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-tcli-mindmap-'));
  const dbPath = path.join(temp, 'db.sqlite');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', SESSION_SECRET: 'tcli-mindmap-test-secret-'.repeat(3), T_AGENT_DATA_DIR: temp, T_AGENT_DB_PATH: dbPath, TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', ACCESS_MODE: 'local' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`startup timed out: ${output}`)), 20000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => { output += chunk; const found = output.match(/Server running at http:\/\/localhost:(\d+)/); if (found) { clearTimeout(timer); resolve(Number(found[1])); } });
  });
  const origin = `http://127.0.0.1:${port}`;

  const live = new Database(dbPath);
  let taskId;
  let secret;
  try {
    taskId = live.prepare("INSERT INTO tasks (title, user_id) VALUES ('Mind map relay', 'local')").run().lastInsertRowid;
    // A hook token works only while its terminal exists ("Terminal hook token" in docs/design/tcli.md).
    live.prepare("INSERT INTO task_terminals (task_id, terminal_id, title) VALUES (?, 'term-s', 'Terminal')").run(taskId);
    secret = Buffer.from(live.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get().value, 'hex');
  } finally { live.close(); }
  const token = require('node:crypto').createHmac('sha256', secret).update(`${Number(taskId)}:term-s`).digest('hex');
  const headers = { 'X-T-Agent-Task': String(taskId), 'X-T-Agent-Terminal': 'term-s', 'X-T-Agent-Token': token };
  const env = terminalEnv({ TA_HOOK_URL: `${origin}/hooks/terminal-activity?task=${taskId}&terminal=term-s`, TA_HOOK_TOKEN: token });

  const wrong = await fetch(`${origin}/api/tcli/mindmaps`, { headers: { ...headers, 'X-T-Agent-Token': 'f'.repeat(64) } });
  assert.deepEqual([wrong.status, (await wrong.json()).error], [403, 'TCLI_AUTH_INVALID']);
  const anonymous = await fetch(`${origin}/api/tcli/mindmaps`);
  assert.notEqual((await anonymous.json().catch(() => ({}))).error, 'TCLI_AUTH_REQUIRED', 'without the headers the relay passes the request on');
  // The relay's own limit (8 MB plus a margin) answers, not the global 32 MB parser: a 9 MB body is the mind map error.
  const huge = await fetch(`${origin}/api/tcli/mindmaps`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Huge', data: { nodeData: { topic: 'x'.repeat(9 * 1024 * 1024) } } }) });
  assert.deepEqual([huge.status, (await huge.json()).error], [413, 'MINDMAP_TOO_LARGE']);

  const run = async (...args) => { const result = await tcli(['mindmap', ...args], { env }); assert.equal(result.code, 0, `${args.join(' ')}: ${result.err}`); return result.out; };
  const id = idOf(await run('create', 'Real server', '--from', write('real.md', '# Real server\n\n- One\n  - Two\n')));
  const added = (await run('topic', 'add', id, 'Two', 'Three', '--note', 'n')).trim();
  const shown = await run('show', 'real server');
  assert.match(shown, new RegExp(`Three  \\[${added}\\]`));
  assert.match(shown, /revision 2, 4 topics/);
  // The page's own API (behind the login gate, trusted in local-only mode) sees the same map and the same revision.
  const page = await (await fetch(`${origin}/api/mindmaps/${id}`)).json();
  assert.deepEqual([page.title, page.revision, page.data.direction], ['Real server', 2, 1]);
  assert.equal((await run('export', id)).includes('- Three'), true);
  await run('rm', id, '--yes');
  assert.equal((await fetch(`${origin}/api/mindmaps/${id}`)).status, 404);
  assert.ok(!output.includes(token), 'the token is never logged');
});

test('topic bind, send and unbind: the nearest bound topic, --yes, the sent marks, a failed send', async () => {
  const id = idOf((await ok('create', 'Work list')).out);
  await ok('topic', 'add', id, 'Work list', 'Release');
  const work = topicIdOf((await ok('show', id)).out, 'Release');
  await ok('topic', 'add', id, work, 'Write the note', '--note', 'Say what changed.');
  const bound = await ok('topic', 'bind', id, work, 'Release agent');
  assert.match(bound.out, /Bound \[[\w-]+\] to T01\/5:t-1 \(Task five \/ Release agent\)/);
  assert.match((await ok('show', id)).out, /session:here\/5:t-1/);
  assert.notEqual((await mm('topic', 'bind', id, work, 'nobody')).code, 0);

  const preview = await mm('topic', 'send', id, 'Write the note');
  assert.equal(preview.code, 1);
  assert.match(preview.err, /Not sent\. It would send to here\/5:t-1, bound to "Release":\n\nWrite the note\n\nSay what changed\.\n\nAdd --yes/);
  assert.equal(sends.length, 0);
  assert.match((await ok('topic', 'send', id, 'Write the note', '--yes')).out, /Sent to here\/5:t-1/);
  assert.deepEqual(sends.map(entry => [entry.target, entry.text, entry.origin]), [['here/5:t-1', 'Write the note\n\nSay what changed.', '[From the mind map "Work list", topic "Release"]']]);
  assert.match((await ok('show', id)).out, /Write the note.*sent:\d{4}-\d\d-\d\dT\d\d:\d\dZ/);

  sendState = 'failed';
  const failed = await mm('topic', 'send', id, work, '--with-subtopics', '--yes');
  assert.notEqual(failed.code, 0);
  assert.match(failed.err, /busy_timeout/);
  sendState = 'sent';
  assert.equal(((await ok('show', id)).out.match(/sent:/g) || []).length, 1, 'no mark for what was not sent');

  await ok('topic', 'unbind', id, work);
  assert.doesNotMatch((await ok('show', id)).out, /session:/);
  const unbound = await mm('topic', 'send', id, 'Write the note', '--yes');
  assert.equal(unbound.code, 1);
  assert.match(unbound.err, /No session is bound/);
});

test('an edit through tcli keeps the Done group of a map', async () => {
  const made = await service.create({ title: 'Done kept', data: { nodeData: { id: 'r', topic: 'Done kept', children: [{ id: 'g', topic: 'Finished', role: 'done', expanded: false, children: [{ id: 'g1', topic: 'Old', children: [] }] }, { id: 'p', topic: 'Pending', children: [] }] } } });
  await ok('topic', 'add', made.id, 'Pending', 'New one');
  await ok('topic', 'mv', made.id, 'New one', 'Finished');
  const group = (await service.get(made.id)).data.nodeData.children[0];
  assert.equal(group.role, 'done');
  assert.equal(group.expanded, false);
  assert.deepEqual(group.children.map(child => child.topic), ['Old', 'New one']);
});
