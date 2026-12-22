// The editor's routes under <task>/files (docs/design/file-editor-api.md) on the three mounts: the local page, the Engine API and the proxy to a
// linked Engine: stat, file names, search, Java definition, git status and base, trash and restore. Temporary folders and repositories only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const express = require('express');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-editor-api-')));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'editor-api-test-secret-editor-api-test-secret';

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports(req, res, next) { req.session = { user: { login: 'owner' } }; next(); },
};
const db = require('../db');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');
const { createTaskFilesRouter } = require('../routes/task-files');

const workspace = path.join(root, 'workspace');
const outside = path.join(root, 'outside');
const write = (name, content, base = workspace) => {
  const file = path.join(base, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const git = (...args) => execFileSync('git', ['-C', workspace, '-c', 'user.email=a@example.com', '-c', 'user.name=a', ...args], { stdio: 'pipe' });

const servers = [];
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1');
    server.once('listening', () => { servers.push(server); resolve(`http://127.0.0.1:${server.address().port}`); });
    server.once('error', reject);
  });
}

let task;
let mounts;
let token;
let localBase;
let engineBase;

async function call(mount, route, { method = 'GET', body } = {}) {
  const [, base, headers] = mount;
  const response = await fetch(base + route, {
    method,
    headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}
const post = (mount, route, body) => call(mount, route, { method: 'POST', body });
const query = values => `?${new URLSearchParams(values)}`;
const addServer = (name, base, secret) => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
  .run('owner', name, base, encryptToken(secret, process.env.SESSION_SECRET)).lastInsertRowid;

test.before(async () => {
  write('notes.txt', 'alpha\nBeta beta\n');
  write('src/main/java/com/sample/Service.java', 'package com.sample;\npublic class Service {\n  int size;\n  void send(String s) {}\n}\n');
  write('src/main/java/com/sample/App.java', 'package com.sample;\nclass App {\n  void go(Service service) {\n    service.send("x");\n    int n = service.size;\n  }\n}\n');
  write('secret.txt', 'alpha outside', outside);
  fs.symlinkSync(outside, path.join(workspace, 'linked'));
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(workspace, 'link.txt'));
  git('init', '-q', '-b', 'main');
  git('add', 'notes.txt', 'src');
  git('commit', '-qm', 'start');

  const id = db.prepare('INSERT INTO tasks (title, user_id, work_dir, md_path) VALUES (?, ?, ?, ?)')
    .run('editor', 'owner', workspace, path.join(workspace, 'DESIGN.md')).lastInsertRowid;
  task = { id };
  token = createAccessToken(db, { principalId: 'owner' }).token;

  const local = express();
  local.use(express.json({ limit: '8mb' }));
  local.use('/api/tasks', require('../routes/tasks'));
  local.use('/api/remote-servers', require('../routes/remote-servers'));
  localBase = await listen(local);
  const engine = express();
  engine.use(express.json({ limit: '8mb' }));
  engine.use('/v1', require('../routes/engine-v1'));
  engineBase = await listen(engine);
  const serverId = addServer('engine', engineBase, token);
  mounts = [
    ['local', `${localBase}/api/tasks/${task.id}/files`, {}],
    ['engine', `${engineBase}/v1/tasks/${task.id}/files`, { Authorization: `Bearer ${token}` }],
    ['proxy', `${localBase}/api/remote-servers/${serverId}/tasks/${task.id}/files`, {}],
  ];
});

test.after(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('the Engine lists the capabilities, and needs a token', async () => {
  const info = await call(['info', engineBase, { Authorization: `Bearer ${token}` }], '/v1/info');
  for (const name of ['files:stat', 'files:names', 'files:search', 'files:java-definition', 'files:git', 'files:trash']) {
    assert.ok(info.body.capabilities.includes(name), name);
  }
  assert.equal((await fetch(`${engineBase}/v1/tasks/${task.id}/files/search?q=a`)).status, 401);
});

test('reads need files:read, trash and restore need files:write', async () => {
  const app = express();
  app.use(express.json());
  app.use('/none', createTaskFilesRouter({ getTask: () => ({ work_dir: workspace }), canRead: () => false, canWrite: () => false }));
  const base = await listen(app);
  const mount = ['none', `${base}/none`, {}];
  const reads = [['/stat', 'POST', { paths: [] }], ['/names'], ['/search?q=a'], ['/definition', 'POST', {}], ['/git/status'], ['/git/base?path=a']];
  for (const [route, method, body] of reads) {
    const answer = await call(mount, route, { method, body });
    assert.deepEqual([answer.status, answer.body.required_scope], [403, 'files:read'], route);
  }
  for (const [route, method, body] of [['/restore', 'POST', { trash_id: 'x' }], ['', 'DELETE', { path: 'notes.txt', trash: true }]]) {
    const answer = await call(mount, route, { method, body });
    assert.deepEqual([answer.status, answer.body.required_scope], [403, 'files:write'], route);
  }
  assert.ok(fs.existsSync(path.join(workspace, 'notes.txt')));
});

test('stat: the revision is that of GET /content and changes after a write; links and missing paths', async () => {
  for (const mount of mounts) {
    const [name] = mount;
    const read = await call(mount, `/content${query({ path: 'notes.txt' })}`);
    const answer = await post(mount, '/stat', { paths: ['notes.txt', 'src', 'gone.txt', 'link.txt', 'linked/secret.txt', 'notes.txt/x'] });
    assert.equal(answer.status, 200, name);
    const [file, folder, gone, link, through, under] = answer.body.files;
    assert.equal(file.type, 'file');
    assert.equal(file.revision, read.body.revision, name);
    assert.equal(file.size, fs.statSync(path.join(workspace, 'notes.txt')).size);
    assert.ok(Number.isInteger(file.mtime_ms));
    assert.deepEqual([folder.type, folder.revision], ['dir', null]);
    assert.deepEqual(gone, { path: 'gone.txt', exists: false, type: null, size: null, mtime_ms: null, revision: null });
    assert.deepEqual([link.exists, link.type, link.revision], [true, 'link', null]);
    assert.equal(through.exists, false);
    assert.equal(under.exists, false);
    for (const bad of [['../outside/secret.txt'], [path.join(outside, 'secret.txt')], [''], [7]]) {
      assert.equal((await post(mount, '/stat', { paths: bad })).status, 400, `${name} ${bad}`);
    }
    assert.equal((await post(mount, '/stat', { paths: Array(201).fill('a') })).body.error, 'FILE_STAT_TOO_MANY');
  }
  const before = (await post(mounts[0], '/stat', { paths: ['notes.txt'] })).body.files[0];
  write('notes.txt', 'alpha\nBeta gama\n');
  const after = (await post(mounts[0], '/stat', { paths: ['notes.txt'] })).body.files[0];
  assert.notEqual(after.revision, before.revision);
  write('notes.txt', 'alpha\nBeta beta\n');
  write('binary.bin', Buffer.from([0, 1, 2]));
  assert.equal((await post(mounts[0], '/stat', { paths: ['binary.bin'] })).body.files[0].revision, null);
  fs.unlinkSync(path.join(workspace, 'binary.bin'));
});

test('names and search on the three mounts; no result through a link', async () => {
  for (const mount of mounts) {
    const [name] = mount;
    const names = await call(mount, `/names${query({ q: 'serv' })}`);
    assert.deepEqual(names.body, { files: [{ path: 'src/main/java/com/sample/Service.java' }], truncated: false }, name);
    const all = await call(mount, '/names');
    assert.ok(all.body.files.every(file => !file.path.startsWith('link')), name);
    const found = await call(mount, `/search${query({ q: 'beta', limit: 1 })}`);
    assert.deepEqual(found.body, {
      matches: [{ path: 'notes.txt', line: 2, column: 1, length: 4, text: 'Beta beta' }], files: 1, truncated: true, limited_by: 'matches',
    }, name);
    const alpha = await call(mount, `/search${query({ q: 'alpha' })}`);
    assert.deepEqual(alpha.body.matches.map(match => match.path), ['notes.txt'], name);
    assert.deepEqual((await call(mount, `/search${query({ q: '(', regex: 1 })}`)).body, { error: 'SEARCH_PATTERN_INVALID' }, name);
    assert.equal((await call(mount, '/search')).body.error, 'SEARCH_PATTERN_INVALID');
    for (const include of ['../outside', '/etc', 'a/../../b']) {
      assert.equal((await call(mount, `/search${query({ q: 'a', include })}`)).body.error, 'FILE_PATH_INVALID', `${name} ${include}`);
    }
    const scoped = await call(mount, `/search${query({ q: 'class', include: 'src', exclude: '**/App.java', word: 1, case: 1 })}`);
    assert.deepEqual(scoped.body.matches.map(match => match.path), ['src/main/java/com/sample/Service.java'], name);
  }
});

test('Java definition: method, type, field, unsaved content, refusals and limits', async () => {
  const app = 'src/main/java/com/sample/App.java';
  const service = 'src/main/java/com/sample/Service.java';
  for (const mount of mounts) {
    const [name] = mount;
    const find = body => post(mount, '/definition', { path: app, ...body });
    assert.deepEqual((await find({ line: 4, column: 13 })).body, {
      definitions: [{ path: service, line: 4, column: 8, end_column: 12, kind: 'method', name: 'send' }],
    }, name);
    assert.deepEqual((await find({ line: 3, column: 11 })).body.definitions, [{ path: service, line: 2, column: 14, end_column: 21, kind: 'class', name: 'Service' }]);
    assert.deepEqual((await find({ line: 5, column: 21 })).body.definitions, [{ path: service, line: 3, column: 7, end_column: 11, kind: 'field', name: 'size' }]);
    const unsaved = 'package com.sample;\nclass App {\n  void later() {}\n  void go() { later(); }\n}\n';
    assert.deepEqual((await find({ line: 4, column: 16, content: unsaved })).body.definitions,
      [{ path: app, line: 3, column: 8, end_column: 13, kind: 'method', name: 'later' }], name);
    assert.deepEqual((await find({ line: 999, column: 1 })).body, { definitions: [] });
    assert.equal((await post(mount, '/definition', { path: 'notes.txt', line: 1, column: 1 })).body.error, 'DEFINITION_UNSUPPORTED');
    assert.equal((await find({ line: 0, column: 1 })).body.error, 'FILE_POSITION_INVALID');
    for (const bad of ['../App.java', '/tmp/App.java', 'linked/App.java']) {
      assert.ok((await post(mount, '/definition', { path: bad, line: 1, column: 1, content: unsaved })).status >= 400, `${name} ${bad}`);
    }
  }
  process.env.TAGENT_JAVA_DEFINITION_MAX_LOADS = '1';
  try {
    write('src/main/java/com/sample/Base.java', 'package com.sample;\nclass Base { void help() {} }\n');
    write('src/main/java/com/sample/Mid.java', 'package com.sample;\nclass Mid extends Base {}\n');
    const content = 'package com.sample;\nclass App extends Mid { void go() { help(); } }\n';
    const limited = await post(mounts[0], '/definition', { path: app, line: 2, column: 37, content });
    assert.deepEqual(limited.body, { definitions: [], limited_by: 'files' });
  } finally {
    delete process.env.TAGENT_JAVA_DEFINITION_MAX_LOADS;
    fs.rmSync(path.join(workspace, 'src/main/java/com/sample/Base.java'));
    fs.rmSync(path.join(workspace, 'src/main/java/com/sample/Mid.java'));
  }
});

test('git status and base on the three mounts', async () => {
  write('notes.txt', 'alpha\nchanged\n');
  write('new file \u4e2d.txt', 'new\n');
  for (const mount of mounts) {
    const [name] = mount;
    const status = await call(mount, '/git/status');
    assert.deepEqual([status.body.repo, status.body.branch, status.body.detached, status.body.truncated], [true, 'main', false, false], name);
    const byPath = Object.fromEntries(status.body.files.map(file => [file.path, file.status]));
    assert.equal(byPath['notes.txt'], 'modified');
    assert.equal(byPath['new file \u4e2d.txt'], 'untracked');
    assert.equal(byPath['link.txt'], undefined, 'a link is not answered');
    assert.equal(byPath.linked, undefined);
    const base = await call(mount, `/git/base${query({ path: 'notes.txt' })}`);
    assert.deepEqual(base.body, { path: 'notes.txt', exists: true, content: 'alpha\nBeta beta\n', binary: false, too_large: false }, name);
    const added = await call(mount, `/git/base${query({ path: 'new file \u4e2d.txt' })}`);
    assert.deepEqual([added.body.exists, added.body.content], [false, null]);
    for (const bad of ['../outside/secret.txt', '/etc/passwd', 'linked/secret.txt', 'link.txt']) {
      assert.ok((await call(mount, `/git/base${query({ path: bad })}`)).status >= 400, `${name} ${bad}`);
    }
  }
  write('notes.txt', 'alpha\nBeta beta\n');
  fs.unlinkSync(path.join(workspace, 'new file \u4e2d.txt'));
});

test('trash and restore on the three mounts; a taken place, a wrong id, another task', async () => {
  const otherDir = path.join(root, 'other');
  fs.mkdirSync(otherDir);
  const otherId = db.prepare('INSERT INTO tasks (title, user_id, work_dir, md_path) VALUES (?, ?, ?, ?)')
    .run('other', 'owner', otherDir, path.join(otherDir, 'DESIGN.md')).lastInsertRowid;
  for (const mount of mounts) {
    const [name] = mount;
    write('bin/deep/a.txt', 'kept');
    fs.symlinkSync(outside, path.join(workspace, 'bin/link'));
    const folder = await call(mount, '', { method: 'DELETE', body: { path: 'bin', trash: true } });
    assert.equal(folder.status, 200, name);
    assert.match(folder.body.trash_id, /^[0-9a-f]{32}$/);
    assert.ok(!fs.existsSync(path.join(workspace, 'bin')), name);
    assert.ok(fs.existsSync(path.join(outside, 'secret.txt')), 'the target of a link stays');

    const other = [name, mount[1].replace(`/tasks/${task.id}/`, `/tasks/${otherId}/`), mount[2]];
    assert.equal((await post(other, '/restore', { trash_id: folder.body.trash_id })).body.error, 'TRASH_NOT_FOUND', name);

    write('bin', 'in the way');
    assert.deepEqual(await post(mount, '/restore', { trash_id: folder.body.trash_id }), { status: 409, body: { error: 'FILE_EXISTS' } }, name);
    fs.unlinkSync(path.join(workspace, 'bin'));
    assert.deepEqual((await post(mount, '/restore', { trash_id: folder.body.trash_id })).body, { path: 'bin' }, name);
    assert.equal(fs.readFileSync(path.join(workspace, 'bin/deep/a.txt'), 'utf8'), 'kept');
    assert.ok(fs.lstatSync(path.join(workspace, 'bin/link')).isSymbolicLink());
    assert.equal((await post(mount, '/restore', { trash_id: folder.body.trash_id })).status, 404, 'used once');

    const file = await call(mount, '', { method: 'DELETE', body: { path: 'bin/deep/a.txt', trash: true } });
    fs.rmSync(path.join(workspace, 'bin'), { recursive: true });
    assert.equal((await post(mount, '/restore', { trash_id: file.body.trash_id })).status, 200, `${name}: the folders are made again`);
    assert.equal(fs.readFileSync(path.join(workspace, 'bin/deep/a.txt'), 'utf8'), 'kept');
    fs.rmSync(path.join(workspace, 'bin'), { recursive: true });

    for (const id of ['../x', 'a'.repeat(32), undefined]) assert.equal((await post(mount, '/restore', { trash_id: id })).body.error, 'TRASH_NOT_FOUND');
    for (const bad of ['', '../outside', '/etc/hosts', 'linked/secret.txt', 'link.txt']) {
      assert.ok((await call(mount, '', { method: 'DELETE', body: { path: bad, trash: true } })).status >= 400, `${name} ${bad}`);
    }
  }
  assert.ok(fs.existsSync(path.join(outside, 'secret.txt')));
});

test('the proxy answers 501 for an Engine without a capability and sends it nothing, above all no deletion', async () => {
  const seen = [];
  const old = express();
  old.use(express.json());
  old.get('/v1/info', (req, res) => res.json({ capabilities: ['files:read', 'files:write'] }));
  old.use((req, res) => { seen.push(`${req.method} ${req.path}`); res.json({ success: true }); });
  const id = addServer('old', await listen(old), 'old-token');
  const mount = ['old', `${localBase}/api/remote-servers/${id}/tasks/1/files`, {}];
  const cases = [
    ['/stat', 'POST', { paths: [] }, 'FILE_STAT_UNSUPPORTED'], ['/names', 'GET', undefined, 'FILE_NAMES_UNSUPPORTED'],
    ['/search?q=a', 'GET', undefined, 'FILE_SEARCH_UNSUPPORTED'], ['/definition', 'POST', {}, 'JAVA_DEFINITION_UNSUPPORTED'],
    ['/git/status', 'GET', undefined, 'FILE_GIT_UNSUPPORTED'], ['/git/base?path=a', 'GET', undefined, 'FILE_GIT_UNSUPPORTED'],
    ['/restore', 'POST', {}, 'FILE_TRASH_UNSUPPORTED'], ['', 'DELETE', { path: 'a', trash: true, recursive: true }, 'FILE_TRASH_UNSUPPORTED'],
  ];
  for (const [route, method, body, error] of cases) {
    assert.deepEqual(await call(mount, route, { method, body }), { status: 501, body: { error } }, route);
  }
  assert.deepEqual(seen, []);
  assert.equal((await call(mount, '', { method: 'DELETE', body: { path: 'a' } })).status, 200, 'deleting for good still goes through');
  assert.deepEqual(seen, ['DELETE /v1/tasks/1/files']);
});
