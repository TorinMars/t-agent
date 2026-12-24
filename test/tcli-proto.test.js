// `tcli proto` (scripts/tcli-proto.js) and its relay (routes/tcli-prototype.js; "tcli proto" in docs/design/tcli.md): the credential gate, the CLI spawned as a
// terminal runs it against a small HTTP server built from the relay router (a real prototype service in a temporary folder): new, push, pull, comments, reply,
// resolve, open, rm and exit codes, the folder rules, and shot (when Playwright and its browser are in this install, else the exit 4 path).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { createPrototypeService } = require('../services/prototype');
const { createPrototypeBackend } = require('../services/prototype-home');
const { createPrototypeRelayRouter } = require('../routes/tcli-prototype');
const { createProtoGroup, protoIdOf, commentIdOf, HELP, TOPICS } = require('../scripts/tcli-proto');
const tcliModule = require('../scripts/tcli');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const SAMPLE = path.resolve(__dirname, '../test-support/prototype-sample');
const TOKEN = 'e'.repeat(64);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-proto-'));
const dataDir = path.join(work, 'data');
fs.mkdirSync(dataDir);

const db = new Database(':memory:');
db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
const verifyToken = (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN;
const AUTH = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': TOKEN };
// A scheduled script's grant: valid, with every scope; the prototype relay still refuses it (it names no scope).
const grants = { verify: token => (token === 'good-grant' ? { grant: { id: 'g1', task_id: 12 } } : { error: 'GRANT_INVALID' }), allows: () => true };
const service = createPrototypeService({ dataDir, log: () => {} });
const backend = createPrototypeBackend({ service });
let server;
let otherMachine;
let base;
let otherBase;
const listen = app => new Promise(resolve => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => resolve(s)); });
const passOn = (req, res) => res.status(418).json({ passed_on: true });

test.before(async () => {
  const app = express();
  app.use('/api/tcli', createPrototypeRelayRouter({ db, verifyToken, backend, grants, instanceId: () => 'engine-test', publicBase: () => 'https://t.example' }));
  app.use(passOn);
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const other = express();
  other.use('/api/tcli', createPrototypeRelayRouter({ db, verifyToken, isLocal: () => false, backend }));
  other.use(passOn);
  otherMachine = await listen(other);
  otherBase = `http://127.0.0.1:${otherMachine.address().port}`;
});
test.after(() => {
  for (const s of [server, otherMachine]) { s.closeAllConnections(); s.close(); }
  db.close();
  fs.rmSync(work, { recursive: true, force: true });
});

// The CLI runs with a temporary HOME; Playwright keeps looking for its browsers in the real one.
const BROWSERS = (() => { try { const exe = require('playwright').chromium.executablePath(); return exe.slice(0, exe.indexOf('ms-playwright') + 'ms-playwright'.length); } catch { return ''; } })();
const env = (overrides = {}) => ({ PATH: process.env.PATH, HOME: work, TMPDIR: work, ...(BROWSERS ? { PLAYWRIGHT_BROWSERS_PATH: BROWSERS } : {}), TA_HOOK_URL: `${base}/hooks/terminal-activity?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN, ...overrides });
function tcli(args, { environment = env(), cwd = work } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env: environment, cwd });
    const out = []; const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
    child.stdin.end();
  });
}
const json = result => JSON.parse(result.out);
const copy = (from, to) => { fs.mkdirSync(to, { recursive: true }); for (const name of fs.readdirSync(from)) fs.copyFileSync(path.join(from, name), path.join(to, name)); return to; };
const api = async (method, route, { body, headers = AUTH, root = base } = {}) => {
  const response = await fetch(`${root}/api/tcli/prototypes${route}`, { method, headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

test('the relay: the terminal credential only, this machine only, no scheduled-script grant', async () => {
  assert.equal((await api('GET', '', { headers: {} })).status, 418, 'no credential: passed on to the login gate');
  assert.equal((await api('GET', '', { headers: AUTH, root: otherBase })).status, 418, 'another machine: passed on');
  const wrong = await api('GET', '', { headers: { ...AUTH, 'X-T-Agent-Token': 'f'.repeat(64) } });
  assert.equal(wrong.status, 403);
  assert.equal((await api('GET', '', { headers: { 'X-T-Agent-Grant': 'bad' } })).status, 403);
  const scheduled = await api('GET', '', { headers: { 'X-T-Agent-Grant': 'good-grant' } });
  assert.equal(scheduled.status, 403);
  assert.match(scheduled.body.error, /GRANT_SCOPE/);
  assert.equal((await api('GET', '')).status, 200);
  assert.equal((await api('GET', '/nope/x/y')).status, 404);
  // The page-only routes are not here.
  assert.equal((await api('GET', '/sessions')).status, 404);
  assert.equal((await api('POST', '/pr-aaaaaaaaaa/revise', { body: {} })).status, 404);
});

test('help: the first screen, the topics, and a wrong topic', async () => {
  const first = await tcli(['proto', 'help']);
  assert.equal(first.code, 0);
  assert.equal(first.out, HELP);
  for (const topic of Object.keys(TOPICS)) {
    const text = await tcli(['proto', 'help', topic]);
    assert.equal(text.code, 0, topic);
    assert.equal(text.out, TOPICS[topic]);
  }
  assert.match(TOPICS.author, /390 x 844/);
  assert.match(TOPICS.author, /data-go/);
  assert.match(TOPICS.author, /data: URLs/);
  assert.match(TOPICS.author, /style\.css/);
  assert.match(TOPICS.author, /tcli proto shot/);
  assert.match(TOPICS.author, /Real content/);
  const bad = await tcli(['proto', 'help', 'nothing']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /topics are author, folder, comments/);
  assert.equal((await tcli(['proto'])).code, 1);
  assert.equal((await tcli(['proto', 'bogus'])).code, 1);
  assert.ok(HELP.split('\n').every(line => line.length <= 60), 'the help fits a narrow terminal');
});

test('outside a T-Agent terminal: exit 2; usage mistakes: exit 1; not found: exit 3', async () => {
  const outside = await tcli(['proto', 'list'], { environment: { PATH: process.env.PATH, HOME: work } });
  assert.equal(outside.code, 2);
  assert.match(outside.err, /works inside a T-Agent terminal/);
  assert.equal((await tcli(['proto', 'new'])).code, 1);
  assert.equal((await tcli(['proto', 'new', '--title', 'x', '--device', 'watch'])).code, 1);
  assert.equal((await tcli(['proto', 'show'])).code, 1);
  assert.equal((await tcli(['proto', 'show', 'not-an-id'])).code, 1);
  assert.equal((await tcli(['proto', 'show', 'pr-aaaaaaaaaa'])).code, 3);
  assert.equal((await tcli(['proto', 'comments', 'pr-aaaaaaaaaa'])).code, 3);
  assert.equal((await tcli(['proto', 'rm', 'pr-aaaaaaaaaa', '--yes'])).code, 3);
  assert.equal((await tcli(['proto', 'rm', 'pr-aaaaaaaaaa'])).code, 1, 'rm needs --yes before it asks the server');
  assert.equal((await tcli(['proto', 'list', '--bogus'])).code, 1);
  const unreachable = await tcli(['proto', 'list'], { environment: env({ TA_HOOK_URL: 'http://127.0.0.1:1/hooks/terminal-activity?task=12&terminal=term-a' }) });
  assert.equal(unreachable.code, 4);
  assert.equal(protoIdOf('see https://x.test/h5?proto=pr-abcde12345&screen=a', msg => new Error(msg)), 'pr-abcde12345');
  assert.equal(protoIdOf('https://x.test/open?to=%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Da', msg => new Error(msg)), 'pr-abcde12345', 'the app-first link');
  assert.deepEqual(['3', '#3', 'c3'].map(ref => commentIdOf(ref, msg => new Error(msg))), ['c3', 'c3', 'c3']);
  assert.throws(() => commentIdOf('0', msg => new Error(msg)));
  assert.throws(() => commentIdOf('x', msg => new Error(msg)));
});

test('new, push, pull, show, list, open: the design loop', async () => {
  const made = await tcli(['proto', 'new', '--title', 'Coffee order', '--device', 'phone', '--description', 'Order a flat white', '--json']);
  assert.equal(made.code, 0, made.err);
  const prototype = json(made);
  assert.match(prototype.id, /^pr-[a-z0-9]{10}$/);
  assert.equal(prototype.link, `https://t.example/open?to=${encodeURIComponent(`/h5?proto=${prototype.id}`)}`, 'the app-first link');
  assert.equal(prototype.pageLink, `https://t.example/h5?proto=${prototype.id}`, 'the plain page address stays in the answer');
  assert.deepEqual(prototype.createdBy, { instanceId: 'engine-test', taskId: 12, terminalId: 'term-a' }, 'made by this terminal, engine-neutral');
  const text = await tcli(['proto', 'new', '--title', 'Second']);
  assert.match(text.out, /Created pr-[a-z0-9]{10}  Second  \(phone\)\nLink: https:\/\/t\.example\/open\?to=%2Fh5%3Fproto%3Dpr-/);
  const id = prototype.id;

  const dir = copy(SAMPLE, path.join(work, 'sample'));
  const pushed = await tcli(['proto', 'push', id, '--dir', dir, '--message', 'first draft', '--json']);
  assert.equal(pushed.code, 0, pushed.err);
  const record = json(pushed);
  assert.deepEqual([record.version, record.start, record.screens.map(screen => `${screen.id}:${screen.name}`)], [1, 'home', ['home:Menu', 'detail:Flat white', 'cart:Cart']]);
  assert.ok(record.css.includes('--brand'));
  const stored = await service.get(id);
  assert.deepEqual(stored.versions[0].by, { instanceId: 'engine-test', taskId: 12, terminalId: 'term-a' });
  assert.equal(stored.versions[0].message, 'first draft');

  const shown = await tcli(['proto', 'show', id]);
  assert.match(shown.out, new RegExp(`Coffee order  \\(${id}, phone, version 1`));
  assert.match(shown.out, /Comments: 0 open, 0 resolved/);
  assert.match(shown.out, /home \(start\)  Menu  -> cart, detail/);
  assert.match(shown.out, /detail  Flat white  -> cart/);
  assert.match(shown.out, /v1 .* first draft/);

  const listed = await tcli(['proto', 'list']);
  assert.match(listed.out, new RegExp(`${id}  v1   3 screens   0 open  phone`));
  assert.ok(Array.isArray(json(await tcli(['proto', 'list', '--json'])).prototypes));

  const opened = await tcli(['proto', 'open', id, '--screen', 'cart']);
  assert.equal(opened.out.trim(), `https://t.example/open?to=${encodeURIComponent(`/h5?proto=${id}&screen=cart`)}`, 'app-first, the screen inside the target');
  assert.equal((await tcli(['proto', 'open', id])).out.trim(), `https://t.example/open?to=${encodeURIComponent(`/h5?proto=${id}`)}`);
  const web = await tcli(['proto', 'open', id, '--screen', 'cart', '--web']);
  assert.equal(web.out.trim(), `https://t.example/h5?proto=${id}&screen=cart`, '--web: the plain page address');
  assert.equal(json(await tcli(['proto', 'open', id, '--web', '--json'])).link, `https://t.example/h5?proto=${id}`);
  // Both link forms name the prototype, as an argument of any command.
  assert.match((await tcli(['proto', 'show', opened.out.trim()])).out, new RegExp(`Coffee order  \\(${id}`));
  assert.match((await tcli(['proto', 'show', web.out.trim()])).out, new RegExp(`Coffee order  \\(${id}`));
  assert.equal((await tcli(['proto', 'open', id, '--screen', 'nope'])).code, 3);

  // pull writes the layout push reads; an edit and a push is version 2; --version reads an older one.
  const edit = path.join(work, 'edit');
  const pulled = await tcli(['proto', 'pull', id, '--dir', edit]);
  assert.equal(pulled.code, 0, pulled.err);
  assert.deepEqual(fs.readdirSync(edit).sort(), ['cart.html', 'detail.html', 'home.html', 'screens.json', 'style.css']);
  fs.writeFileSync(path.join(edit, 'home.html'), fs.readFileSync(path.join(edit, 'home.html'), 'utf8').replace('Flat white', 'Flat white (new)'));
  const second = await tcli(['proto', 'push', id, '--dir', edit, '--message', 'rename', '--start', 'detail', '--json']);
  assert.deepEqual([json(second).version, json(second).start], [2, 'detail']);
  const old = path.join(work, 'old');
  assert.equal((await tcli(['proto', 'pull', id, '--dir', old, '--version', '1'])).code, 0);
  assert.ok(!fs.readFileSync(path.join(old, 'home.html'), 'utf8').includes('(new)'));
  assert.equal((await tcli(['proto', 'pull', id, '--dir', old, '--version', '99'])).code, 3);
  fs.writeFileSync(path.join(old, 'stale.html'), 'x');
  const stale = await tcli(['proto', 'pull', id, '--dir', old]);
  assert.equal(stale.code, 1);
  assert.match(stale.err, /stale\.html/);
  assert.equal((await tcli(['proto', 'push', id, '--dir', path.join(work, 'missing')])).code, 1);
  const empty = path.join(work, 'empty');
  fs.mkdirSync(empty);
  const none = await tcli(['proto', 'push', id, '--dir', empty]);
  assert.equal(none.code, 1);
  assert.match(none.err, /no \.html file/);
  assert.equal((await service.get(id)).version, 2, 'a refused push made no version');
});

test('comments, reply and resolve: what the model reads and answers', async () => {
  const { id } = (await service.list()).find(row => row.title === 'Coffee order');
  assert.match((await tcli(['proto', 'comments', id])).out, /No open comments/);
  await service.addComment(id, { screen: 'home', x: 0.25, y: 0.5, text: 'Make the prices larger', device: 'phone' });
  await service.addComment(id, { screen: 'cart', x: 0.5, y: 0.9, text: 'Where is the tip?' });
  const open = await tcli(['proto', 'comments', id, '--open']);
  assert.equal(open.code, 0);
  assert.match(open.out, /2 open comments/);
  assert.match(open.out, /#1 \[open\] home \(25%, 50%\) phone v2 by person: Make the prices larger/);
  assert.match(open.out, /#2 \[open\] cart \(50%, 90%\)/);
  const asJson = json(await tcli(['proto', 'comments', id, '--json']));
  assert.deepEqual(asJson.comments.map(comment => comment.n), [1, 2]);
  assert.equal(asJson.comments[0].x, 0.25);

  const replied = await tcli(['proto', 'reply', id, '#2', '--text', 'Added a tip row in v3']);
  assert.equal(replied.code, 0, replied.err);
  const resolved = await tcli(['proto', 'resolve', id, '1', '--note', 'Prices are 20px now']);
  assert.equal(resolved.code, 0, resolved.err);
  const stored = await service.get(id);
  assert.deepEqual(stored.comments.map(comment => [comment.status, comment.replies.map(reply => reply.author)]), [['resolved', ['agent']], ['open', ['agent']]]);
  assert.equal(stored.comments[0].resolvedBy, 'agent');
  const left = await tcli(['proto', 'comments', id]);
  assert.match(left.out, /1 open comment\n/);
  assert.match(left.out, /agent .*: Added a tip row in v3/);
  assert.ok(!left.out.includes('Make the prices larger'));
  const all = await tcli(['proto', 'comments', id, '--all']);
  assert.match(all.out, /\[resolved\]/);
  assert.equal((await tcli(['proto', 'reply', id, '9', '--text', 'x'])).code, 3);
  assert.equal((await tcli(['proto', 'reply', id, '1'])).code, 1);
  assert.equal((await tcli(['proto', 'comments', id, '--open', '--all'])).code, 1);
});

test('versions, diff and restore: the history for the agent', async () => {
  const id = json(await tcli(['proto', 'new', '--title', 'History', '--json'])).id;
  const dir = path.join(work, 'hist');
  const write = (name, text) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  write('home.html', '<title>Home</title>\n<h1>Hello</h1>\n<p>one</p>\n');
  write('cart.html', '<title>Cart</title>\n<h1>Cart</h1>\n');
  write('style.css', 'h1 { color: red; }\n');
  assert.equal((await tcli(['proto', 'push', id, '--dir', dir, '--message', 'first'])).code, 0);
  write('home.html', '<title>Home</title>\n<h1>Hello there</h1>\n<p>one</p>\n');
  fs.rmSync(path.join(dir, 'cart.html'));
  write('orders.html', '<title>Orders</title>\n<h1>Orders</h1>\n');
  assert.equal((await tcli(['proto', 'push', id, '--dir', dir, '--message', 'second'])).code, 0);
  write('style.css', 'h1 { color: blue; }\n');
  assert.equal((await tcli(['proto', 'push', id, '--dir', dir, '--message', 'third'])).code, 0);

  const listed = await tcli(['proto', 'versions', id]);
  assert.equal(listed.code, 0, listed.err);
  const lines = listed.out.trim().split('\n');
  assert.match(lines[0], new RegExp(`^${id}: 3 kept versions, newest first$`));
  assert.match(lines[1], /^  v3 \(latest\)  \S+ \S+  agent  {2}2 screens  third$/);
  assert.match(lines[3], /^  v1  .*  agent {3}2 screens {2}first$/);
  const listedJson = json(await tcli(['proto', 'versions', id, '--json']));
  assert.deepEqual(listedJson.versions.map(entry => [entry.n, entry.screens]), [[3, 2], [2, 2], [1, 2]]);
  assert.equal((await tcli(['proto', 'versions'])).code, 1);
  assert.equal((await tcli(['proto', 'versions', 'pr-aaaaaaaaaa'])).code, 3);

  const changed = await tcli(['proto', 'diff', id, '1', '2']);
  assert.equal(changed.code, 0, changed.err);
  assert.match(changed.out, new RegExp(`^${id}: version 1 -> version 2\nScreens: 1 added, 1 removed, 1 changed, 0 unchanged`));
  assert.match(changed.out, /~ changed {2}home {2}Home {2}\(html\)/);
  assert.match(changed.out, /\+ added {4}orders {2}Orders/);
  assert.match(changed.out, /- removed {2}cart {2}Cart/);
  assert.match(changed.out, /--- home\.html \(version 1\)\n\+\+\+ home\.html \(version 2\)\n@@ -1,3 \+1,3 @@\n <title>Home<\/title>\n-<h1>Hello<\/h1>\n\+<h1>Hello there<\/h1>/);
  assert.ok(!changed.out.includes('--- cart.html'), 'no diff for added and removed screens');

  const styled = await tcli(['proto', 'diff', id, 'v2', 'latest']);
  assert.match(styled.out, /version 2 -> version 3/);
  assert.match(styled.out, /Screens: 0 added, 0 removed, 2 changed, 0 unchanged; style\.css changed/);
  assert.match(styled.out, /~ changed {2}home {2}Home {2}\(style\.css\)/);
  assert.match(styled.out, /--- style\.css \(version 2\)\n\+\+\+ style\.css \(version 3\)[\s\S]*-h1 \{ color: red; \}\n\+h1 \{ color: blue; \}/);
  const same = await tcli(['proto', 'diff', id, '3', 'latest']);
  assert.match(same.out, /No difference: the two versions are the same/);

  const asJson = json(await tcli(['proto', 'diff', id, '1', '3', '--json']));
  assert.deepEqual([asJson.a, asJson.b, asJson.counts], [1, 3, { added: 1, removed: 1, changed: 1, unchanged: 0 }]);
  assert.deepEqual(asJson.screens.map(entry => `${entry.id}:${entry.status}`), ['home:changed', 'orders:added', 'cart:removed']);
  assert.equal(asJson.cssChanged, true);
  assert.ok(asJson.diffs[0].text.includes('+<h1>Hello there</h1>'));
  const limited = await tcli(['proto', 'diff', id, '1', '2', '--lines', '1']);
  assert.match(limited.out, /\.\.\. \d+ more diff lines?/);
  assert.equal((await tcli(['proto', 'diff', id, '1'])).code, 1);
  assert.equal((await tcli(['proto', 'diff', id, 'one', '2'])).code, 1);
  assert.equal((await tcli(['proto', 'diff', id, '1', '2', '--lines', '0'])).code, 1);
  assert.equal((await tcli(['proto', 'diff', id, '1', '40'])).code, 3, 'a version that is not kept');

  const restored = await tcli(['proto', 'restore', id, '1']);
  assert.equal(restored.code, 0, restored.err);
  assert.match(restored.out, new RegExp(`^Restored version 1 of ${id} as version 4, 2 screens\nLink: https://t\\.example/open\\?to=%2Fh5%3Fproto%3D${id}`));
  const record = await service.get(id);
  assert.equal(record.version, 4);
  assert.deepEqual(record.screens.map(screen => screen.id), ['cart', 'home']);
  assert.equal(record.versions.at(-1).message, 'Restored version 1');
  assert.deepEqual(record.versions.at(-1).by, { instanceId: 'engine-test', taskId: 12, terminalId: 'term-a' }, 'by the session that restored it');
  assert.equal(json(await tcli(['proto', 'restore', id, '2', '--json'])).version, 5);
  assert.equal((await tcli(['proto', 'restore', id, '77'])).code, 3);
  assert.equal((await tcli(['proto', 'restore', id])).code, 1);
  assert.equal((await tcli(['proto', 'restore', id, 'latest'])).code, 1);
  // pull --version still reads an older one.
  assert.equal((await tcli(['proto', 'pull', id, '--dir', path.join(work, 'hist-old'), '--version', '1'])).code, 0);
  assert.match(HELP, /versions <prototype>/);
  assert.match(HELP, /diff <prototype> <a> <b>/);
  assert.match(HELP, /restore <prototype> <n>/);
  assert.match(TOPICS.folder, /tcli proto restore/);
});

test('rm needs --yes, then removes it', async () => {
  const { id } = (await service.list()).find(row => row.title === 'Second');
  const refused = await tcli(['proto', 'rm', id]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /ask the user/);
  assert.equal((await service.get(id)).title, 'Second');
  assert.equal((await tcli(['proto', 'rm', id, '--yes'])).code, 0);
  assert.equal((await tcli(['proto', 'show', id])).code, 3);
});

test('shot: a PNG of the screen when this install has Playwright and its browser, else exit 4 with the way through the browser', async t => {
  const { id } = (await service.list()).find(row => row.title === 'Coffee order');
  let available = false;
  try { const { chromium } = require('playwright'); available = fs.existsSync(chromium.executablePath()); } catch { /* not installed */ }
  // The fallback, with no browser (the group's hook): exit 4 and the hint.
  const group = createProtoGroup({ parseArgs: tcliModule.parseArgs, callJson: tcliModule.callJson, usage: tcliModule.usage, EXIT: tcliModule.EXIT, CliError: tcliModule.CliError });
  const lines = [];
  const relay = () => ({ origin: base, headers: AUTH });
  await assert.rejects(group.run('shot', [id], { relay, out: line => lines.push(line), stdout: process.stdout, stderr: process.stderr, cwd: work, chromium: () => null }), error => {
    assert.equal(error.exit, 4);
    assert.match(error.message, /tcli browser open/);
    assert.match(error.message, /tcli browser shot/);
    assert.match(error.message, /tcli browser open "https:\/\/t\.example\/h5\?proto=pr-[a-z0-9]{10}&screen=/, 'the hint uses the plain page link, not the app-first one');
    return true;
  });
  assert.equal((await tcli(['proto', 'shot', id, '--screen', 'nope'])).code, 3);
  assert.equal((await tcli(['proto', 'shot', id, '--device', 'watch'])).code, 1);
  if (!available) { t.diagnostic('Playwright or its Chromium is not installed here: the real shot was not run'); return; }
  const out = path.join(work, 'shots', 'cart.png');
  const shot = await tcli(['proto', 'shot', id, '--screen', 'cart', '--out', out]);
  assert.equal(shot.code, 0, shot.err);
  assert.equal(shot.out.trim(), out);
  const png = fs.readFileSync(out);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [390, 844], 'the phone size at 1x');
  const temp = await tcli(['proto', 'shot', id, '--device', 'desktop', '--json']);
  assert.equal(temp.code, 0, temp.err);
  const info = json(temp);
  assert.ok(info.path.startsWith(work) && fs.existsSync(info.path));
  fs.unlinkSync(info.path);
});

// A comment that was made where the content of a box was scrolled: the words of its place, and the picture of it.
test('a comment with an anchor: its place in words and in --json, and shot --comment', async t => {
  const id = json(await tcli(['proto', 'new', '--title', 'Places', '--json'])).id;
  const rows = Array.from({ length: 40 }, (_, n) => `<div class="row">Row ${n + 1}</div>`).join('');
  const home = `<title>Home</title><style>body{margin:0}.stage{height:800px;overflow:auto}.row{height:40px}</style><main class="stage"><h2>Log</h2>${rows}</main>`;
  await service.push(id, { screens: [{ id: 'home', html: home }, { id: 'old', html: '<p>x</p>' }] });
  const anchor = { path: 'body > main > div:nth-of-type(31)', tag: 'div', name: 'div.row', text: 'Row 31', only: true, near: 'Log', ox: 0.25, oy: 0.5, frame: { width: 390, height: 844 },
    scrolls: [{ path: 'body > main', name: 'main.stage', top: 700, left: 0, height: 1650, width: 390, viewHeight: 800, viewWidth: 390 }] };
  await service.addComment(id, { screen: 'home', x: 0.25, y: 0.6, text: 'This row', anchor });
  await service.addComment(id, { screen: 'home', x: 0.5, y: 0.5, text: 'Without' });
  await service.addComment(id, { screen: 'old', x: 0.5, y: 0.5, text: 'A screen that goes' });
  const words = (await tcli(['proto', 'comments', id])).out;
  assert.ok(words.includes(['#1 [open] home (25%, 60%) phone v1 by person: This row', '    on <div.row> "Row 31"  at body > main > div:nth-of-type(31)', '    under "Log"', '    scrolled 700 px in main.stage (1650 px of content, 800 px in sight)', '#2 [open] home (50%, 50%) phone v1 by person: Without', '#3 '].join('\n')), words);
  const listed = json(await tcli(['proto', 'comments', id, '--json'])).comments;
  assert.deepEqual([listed[0].anchor.text, listed[0].where.length, 'where' in listed[1]], ['Row 31', 3, false]);
  assert.match(TOPICS.comments, /shot <id> --comment 3/);

  assert.equal((await tcli(['proto', 'shot', id, '--comment', '9'])).code, 3);
  assert.equal((await tcli(['proto', 'shot', id, '--comment', '1', '--screen', 'home'])).code, 1);
  assert.equal((await tcli(['proto', 'shot', id, '--comment', 'x'])).code, 1);
  if (!BROWSERS || !fs.existsSync(require('playwright').chromium.executablePath())) { t.diagnostic('Playwright or its Chromium is not installed here: the real shots were not run'); return; }
  await service.push(id, { screens: [{ id: 'home', html: '<p>All new</p>' }] }); // version 2: without the row
  const out = path.join(work, 'places');
  const all = json(await tcli(['proto', 'shot', id, '--comment', 'all', '--out', out, '--json']));
  assert.deepEqual(all.shots.map(entry => [entry.comment, entry.version, entry.place, path.basename(entry.path)]), [[1, 1, 'on', 'comment-1.png'], [2, 1, 'fractions', 'comment-2.png'], [3, 1, 'fractions', 'comment-3.png']]);
  const png = fs.readFileSync(all.shots[0].path);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [390, 844]);
  const latest = await tcli(['proto', 'shot', id, '--comment', '1,3', '--version', 'latest', '--out', out]);
  assert.equal(latest.code, 0, latest.err);
  assert.match(latest.out, /comment-1\.png {2}#1 home v2: place uncertain/);
  assert.match(latest.out, /#3: no picture, the screen "old" is not in version 2/);
  const one = path.join(work, 'one.png');
  assert.match((await tcli(['proto', 'shot', id, '--comment', '#1', '--out', one])).out, /one\.png {2}#1 home v1: on its element/);
  assert.ok(fs.existsSync(one));
});
