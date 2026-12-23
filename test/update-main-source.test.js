// Updates through the main engine (services/update-source.js, services/update-serve.js, routes/update-source.js): the source rule, the version answer,
// the bundle and archive downloads and every refusal. Two temporary Git repositories and an in-process server; no network, no GitHub.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const express = require('express');
const { createUpdateSource, downloadFrom, CAPABILITY } = require('../services/update-source');
const { createUpdateServe } = require('../services/update-serve');
const { createEngineUpdateSourceRouter, createUpdateSourceSettingsRouter } = require('../routes/update-source');
const { createReleaseStore } = require('../services/release-store');
const { stageArchive } = require('../services/archive-updater');

const MAIN = 'main-instance';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-main-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const manifest = version => ({ ...require('../VERSION.json'), app_version: version });
const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function release(cwd, version, extra = {}) {
  for (const [name, text] of Object.entries({ 'VERSION.json': JSON.stringify(manifest(version)), 'package.json': '{}', 'server.js': `// ${version}\n`, ...extra })) fs.writeFileSync(path.join(cwd, name), text);
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-qm', `v${version}`);
  return sh(cwd, 'rev-parse', 'HEAD');
}

// The main engine's checkout with two releases, and a linked engine still on the first one.
const mainRepo = path.join(root, 'main');
fs.mkdirSync(mainRepo);
sh(mainRepo, 'init', '-q', '-b', 'main');
const first = release(mainRepo, '1.0.0');
let clones = 0;
function engineRepo(at = first) {
  const dir = path.join(root, `engine-${clones += 1}`);
  execFileSync('git', ['clone', '-q', mainRepo, dir], { stdio: 'ignore' });
  sh(dir, 'reset', '-q', '--hard', at);
  sh(dir, 'update-ref', 'refs/remotes/origin/main', at);
  return dir;
}
const gitIn = dir => async args => sh(dir, ...args);
const second = release(mainRepo, '1.1.0');

const store = createReleaseStore({ dir: path.join(root, 'store') });
const state = { isMain: true, scopes: ['files:read'], linked: true };
let server;
let peer;
const serve = createUpdateServe({ root: mainRepo, branch: () => 'main' });
test.before(async () => {
  const app = express();
  app.use('/v1/update-source', createEngineUpdateSourceRouter({
    serve: () => serve, store: () => store, log() {}, instanceId: () => MAIN,
    requireEngineAuth: scope => (req, res, next) => {
      if (req.get('authorization') !== 'Bearer link-token') return res.status(401).json({ error: 'ENGINE_TOKEN_INVALID' });
      if (!state.scopes.includes(scope)) return res.status(403).json({ error: 'ENGINE_SCOPE_REQUIRED' });
      req.engineAuth = { tokenId: 't' };
      next();
    },
    serviceLinks: () => ({ linkForToken: () => (state.linked ? { id: 'l1', name: 'worker' } : null) }),
    mainEngine: () => ({ isMainSelf: () => state.isMain }),
  }));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  peer = { baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'link-token', online: true, remoteServerId: 1 };
});
test.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

function fakeDb(values = {}) {
  const rows = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
  return { prepare: sql => ({ get: key => (rows.has(key) ? { value: rows.get(key) } : undefined), run: (key, value) => { if (/INSERT/.test(sql)) rows.set(key, value); } }) };
}
const marked = { main_engine_v1: { instance_id: MAIN, name: 'Home' } };
function source({ values = marked, self = false, linked = true, capabilities = [CAPABILITY], info = null, open } = {}) {
  return createUpdateSource({
    db: fakeDb(values),
    mainEngine: () => ({ named: () => values.main_engine_v1 || null, isMainSelf: () => self, peerFor: () => (linked ? peer : null) }),
    readInfo: info || (async () => ({ engine_id: MAIN, capabilities })),
    ...(open ? { open } : {}),
  });
}
const from = () => ({ peer, engine: { instance_id: MAIN, name: 'Home' } });
const branch = { remote: 'origin', branch: 'main' };

test('the source rule in every case, and never a silent fallback when the main engine cannot be used', async () => {
  const pick = async options => { const answer = await source(options).resolve(); return [answer.source, answer.note, answer.error]; };
  assert.deepEqual(await pick({ values: {} }), ['github', 'NO_MAIN', null]);
  assert.deepEqual(await pick({ self: true }), ['github', 'SELF', null]);
  assert.deepEqual(await pick({}), ['github', null, null]);
  const main = { ...marked, update_source_v1: { source: 'main' } };
  assert.deepEqual(await pick({ values: main }), ['main', null, null]);
  assert.deepEqual(await pick({ values: { ...marked, update_source_v1: { source: 'github' } } }), ['github', 'CHOSEN', null]);
  assert.deepEqual(await pick({ values: { ...marked, update_source_v1: { source: 'main' } }, capabilities: [] }), ['github', 'MAIN_CANNOT_SERVE', null]);
  assert.deepEqual(await pick({ values: main, linked: false }), ['main', null, 'UPDATE_MAIN_NOT_LINKED']);
  assert.deepEqual(await pick({ values: main, info: async () => { throw new Error('REMOTE_TIMEOUT'); } }), ['main', null, 'UPDATE_MAIN_UNREACHABLE']);
  assert.deepEqual(await pick({ values: main, info: async () => { throw Object.assign(new Error('x'), { statusCode: 401 }); } }), ['main', null, 'UPDATE_MAIN_UNAUTHORIZED']);
  assert.deepEqual(await pick({ values: main, info: async () => ({ engine_id: 'someone-else', capabilities: [CAPABILITY] }) }), ['main', null, 'UPDATE_MAIN_UNREACHABLE']);
});

test('after GitHub could not be read, Automatic has the main engine when it can serve, and nothing else does', async () => {
  const after = async options => { const answer = await source(options).fallback(); return answer && [answer.source, answer.note]; };
  assert.deepEqual(await after({}), ['main', 'GITHUB_UNREADABLE']);
  for (const options of [{ values: {} }, { self: true }, { linked: false }, { capabilities: [] }, { info: async () => { throw new Error('REMOTE_TIMEOUT'); } },
    { values: { ...marked, update_source_v1: { source: 'github' } } }, { values: { ...marked, update_source_v1: { source: 'main' } } }]) assert.equal(await after(options), null);
});

test('the settings route keeps the choice and tells no address', async () => {
  const used = source();
  const app = express();
  app.use(createUpdateSourceSettingsRouter({ source: () => used }));
  const local = http.createServer(app);
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${local.address().port}/update-source`;
  const put = body => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(url)).json(), { setting: 'auto', source: 'github', note: null, error: null, engine_name: 'Home' });
    assert.equal((await (await put({ source: 'github' })).json()).source, 'github');
    assert.equal((await put({ source: 'elsewhere' })).status, 400);
  } finally { local.closeAllConnections(); local.close(); }
});

test('only linked engines with files:read are served, and only by the main engine', async () => {
  const ask = (token = 'link-token') => fetch(`${peer.baseUrl}/v1/update-source/version`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal((await ask('other')).status, 401);
  state.scopes = ['tasks:read'];
  assert.equal((await ask()).status, 403);
  state.scopes = ['files:read'];
  state.linked = false;
  assert.equal((await (await ask()).json()).error, 'LINKED_ONLY');
  state.linked = true;
  state.isMain = false;
  assert.equal((await (await ask()).json()).error, 'NOT_MAIN_ENGINE');
  state.isMain = true;
});

test('the version answer names the commit at the main engine\'s HEAD, and only the marked main engine is accepted', async () => {
  const offered = await source().version(from());
  assert.equal(offered.commit, second);
  assert.equal(offered.manifest.app_version, '1.1.0');
  assert.equal(offered.archive, null);
  await assert.rejects(() => source().version({ peer, engine: { instance_id: 'another', name: 'x' } }), /UPDATE_MAIN_FAILED/);
  sh(mainRepo, 'checkout', '-qb', 'work');
  try { await assert.rejects(() => source().version(from()), /UPDATE_MAIN_OTHER_BRANCH/); }
  finally { sh(mainRepo, 'checkout', '-q', 'main'); sh(mainRepo, 'branch', '-qD', 'work'); }
});

test('a bundle brings an older engine to the announced commit, ready for a fast-forward', async () => {
  const dir = engineRepo();
  // The engine does not hold the new objects yet.
  sh(dir, 'remote', 'set-head', 'origin', '-d');
  sh(dir, 'reflog', 'expire', '--expire=now', '--all');
  sh(dir, 'gc', '-q', '--prune=now');
  assert.throws(() => sh(dir, 'cat-file', '-e', `${second}^{commit}`));
  const used = source();
  assert.equal(await used.fetchCommit(gitIn(dir), from(), await used.version(from()), branch), second);
  assert.equal(sh(dir, 'rev-parse', 'refs/remotes/origin/main'), second);
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), first, 'the checkout itself is untouched');
  sh(dir, 'merge', '-q', '--ff-only', second);
  assert.equal(sh(dir, 'for-each-ref', 'refs/t-agent'), '');
});

test('a full bundle is made when the main engine does not know the asking commit', async () => {
  const made = await serve.bundle(second, 'f'.repeat(40));
  try {
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    sh(empty, 'init', '-q', '-b', 'other');
    sh(empty, 'bundle', 'verify', made.file);
    sh(empty, 'fetch', '-q', made.file, 'refs/heads/main');
    assert.equal(sh(empty, 'rev-parse', 'FETCH_HEAD'), second);
  } finally { made.cleanup(); }
  assert.equal(fs.existsSync(made.file), false);
  await assert.rejects(() => serve.bundle(first, ''), /UPDATE_SOURCE_MOVED/);
});

test('each refusal of a bundle leaves the engine as it was', async () => {
  const bytes = async (commit, base) => { const made = await serve.bundle(commit, base); try { return fs.readFileSync(made.file); } finally { made.cleanup(); } };
  const good = await bytes(second, first);
  const sends = content => async () => Object.assign(require('node:stream').Readable.from([content]), { statusCode: 200, headers: {} });
  const bare = () => {
    const dir = path.join(root, `bare-${clones += 1}`);
    execFileSync('git', ['clone', '-q', '--single-branch', mainRepo, dir], { stdio: 'ignore' });
    sh(dir, 'reset', '-q', '--hard', first);
    sh(dir, 'update-ref', 'refs/remotes/origin/main', first);
    sh(dir, 'remote', 'set-head', 'origin', '-d');
    sh(dir, 'reflog', 'expire', '--expire=now', '--all');
    sh(dir, 'gc', '-q', '--prune=now');
    return dir;
  };
  const refused = async (content, offered, code, dir = bare()) => {
    const head = sh(dir, 'rev-parse', 'HEAD');
    await assert.rejects(() => source({ open: sends(content) }).fetchCommit(gitIn(dir), from(), offered, branch), new RegExp(code));
    assert.equal(sh(dir, 'rev-parse', 'HEAD'), head);
    assert.equal(sh(dir, 'rev-parse', 'refs/remotes/origin/main'), first);
    assert.equal(sh(dir, 'for-each-ref', 'refs/t-agent'), '');
  };
  const right = { commit: second, manifest: manifest('1.1.0') };
  await refused(Buffer.from('not a bundle'), right, 'UPDATE_MAIN_BUNDLE_INVALID');
  await refused(good.subarray(0, good.length - 40), right, 'UPDATE_MAIN_BUNDLE_INVALID');
  await refused(good, { ...right, commit: 'a'.repeat(40) }, 'UPDATE_MAIN_TIP_MISMATCH');
  await refused(good, { ...right, manifest: manifest('1.2.0') }, 'UPDATE_MAIN_VERSION_MISMATCH');
  // A commit of its own on the engine: the new one is not a fast-forward of it.
  const diverged = bare();
  release(diverged, '1.0.1', { 'own.txt': 'local' });
  await refused(await bytes(second, ''), right, 'BRANCH_DIVERGED', diverged);
});

test('the archive of an install without Git is checked against the announced checksum', async () => {
  const used = source();
  const offered = await used.version(from(), { archive: true });
  assert.match(offered.archive.sha256, /^[0-9a-f]{64}$/);
  const staged = await stageArchive({ expectedVersion: '1.1.0', fetchTo: file => used.downloadArchive(from(), offered, file) });
  try { assert.equal(fs.readFileSync(path.join(staged.sourceRoot, 'server.js'), 'utf8'), '// 1.1.0\n'); } finally { staged.cleanup(); }
  const wrong = { ...offered, archive: { ...offered.archive, sha256: 'b'.repeat(64) } };
  await assert.rejects(() => stageArchive({ expectedVersion: '1.1.0', fetchTo: file => used.downloadArchive(from(), wrong, file) }), /UPDATE_MAIN_ARCHIVE_CHECKSUM/);
  await assert.rejects(() => downloadFrom(peer, `/v1/update-source/archive?commit=${second}`, path.join(root, 'big'), { maxBytes: 10 }), /UPDATE_MAIN_TOO_LARGE/);
});

test('release assets are served from the store with their checksum and byte ranges, and requests are limited', async () => {
  const content = crypto.randomBytes(4000);
  await store.put('1.1.0', 't-agent-1.1.0.apk', require('node:stream').Readable.from([content]));
  const get = (pathname, headers = {}) => fetch(`${peer.baseUrl}/v1/update-source${pathname}`, { headers: { Authorization: 'Bearer link-token', ...headers } });
  const info = await (await get('/assets/1.1.0/t-agent-1.1.0.apk/info')).json();
  assert.deepEqual([info.size, info.sha256, info.file], [4000, crypto.createHash('sha256').update(content).digest('hex'), undefined]);
  const part = await get('/assets/1.1.0/t-agent-1.1.0.apk', { Range: 'bytes=10-19' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('x-content-sha256'), info.sha256);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), content.subarray(10, 20));
  assert.equal((await get('/assets/1.1.0/other.apk')).status, 404);
  assert.equal((await get('/assets/1.1.0/..%2f..%2fsecret')).status, 404);
  const held = [serve.acquire(), serve.acquire(), serve.acquire()];
  try {
    const busy = await get('/version');
    assert.equal(busy.status, 429);
    assert.equal((await busy.json()).error, 'UPDATE_SOURCE_BUSY');
  } finally { held.forEach(release => release()); }
});

// The update manager with its git, database and source mocked, as in update-no-restart.test.js. `resolved`: the source a check starts with; `github`:
// what `git fetch` of the Git remote does (by default it works and finds `offered`); `used`: a source of its own instead of the mock.
function manager(resolved, offered, { github = null, used = null, remote = null } = {}) {
  const vm = require('node:vm');
  const filename = require.resolve('../services/update-manager');
  const realRequire = require('node:module').createRequire(filename);
  const commands = [];
  const fetched = [];
  const mocks = {
    fs: { ...fs, mkdirSync() {} },
    child_process: { execFileSync: () => 'running' },
    '../db': { prepare: () => ({ get() {}, run() {} }), backup: async () => {} },
    '../config': { gitRemote: 'origin', gitBranch: 'main', updateCheckIntervalMs: 1000 },
    '../lib/update-command': { logUpdate() {}, recentLog: () => [], clearLog() {}, runUpdateCommand: async (file, args) => {
      commands.push([file, ...args]);
      if (file !== 'git') return '';
      if (args[0] === 'fetch' && github) await github();
      if (args[0] === 'show') return JSON.stringify(args[1].startsWith('origin/') && remote ? remote : offered.manifest);
      if (args[0] === 'diff') return 'public/js/mobile.js';
      if (args[0] === 'rev-list') return '0 1';
      if (args[0] === 'rev-parse') return 'running';
      return '';
    }, runWithProgress: (label, run) => run(() => {}) },
    '../lib/data-home': { prepare: () => ({ backupsDir: path.join(root, 'backups') }) },
    '../lib/git-update-workspace': { prepareWorkspace: async () => null, trackedChanges: async () => [], dirtyError: () => new Error('WORKTREE_DIRTY') },
    './update-source': { createUpdateSource: () => ({
      resolve: async () => resolved,
      fallback: async () => null,
      ...used,
      version: async () => offered,
      fetchCommit: async () => { fetched.push(offered.commit); return offered.commit; },
    }) },
  };
  const context = { require: name => mocks[name] || realRequire(name), module: { exports: {} }, __dirname: path.dirname(filename),
    process: { env: {}, platform: process.platform, execPath: process.execPath }, setTimeout: () => ({ unref() {} }), console };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context);
  return { manager: context.module.exports, commands, fetched };
}
const fromHome = { source: 'main', note: null, error: null, engine: { instance_id: MAIN, name: 'Home' }, peer: {} };
const offeredByHome = { commit: 'c'.repeat(40), manifest: manifest('99.0.0') };
const gitFails = details => () => { throw Object.assign(new Error('GIT_FETCH_FAILED'), { details }); };
const UNREADABLE = {
  'not found': 'remote: Repository not found.\nfatal: repository \'https://github.com/o/r/\' not found',
  'not authorised': "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
  'not authorised over SSH': 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
  'not reachable': "fatal: unable to access 'https://github.com/o/r/': Could not resolve host: github.com",
  'timed out': 'code=unknown signal=SIGTERM killed=true',
};
// The real source rule over a fake database, with a main engine that can serve.
const automatic = (setting = 'auto', options = {}) => source({ values: setting === 'auto' ? marked : { ...marked, update_source_v1: { source: setting } }, ...options });

test('Automatic takes GitHub although the main engine can serve', async () => {
  const { manager: used, commands, fetched } = manager(null, offeredByHome, { used: automatic(), remote: manifest('98.0.0') });
  const state = await used.check({ force: true });
  assert.deepEqual([state.source, state.source_note, state.remote_version], ['github', null, '98.0.0']);
  assert.ok(commands.some(command => command[1] === 'fetch' && command[3] === '+refs/heads/main:refs/remotes/origin/main'));
  assert.deepEqual(fetched, []);
});

test('Automatic takes the main engine for the check and the update when GitHub cannot be read, and GitHub is tried again next time', async () => {
  for (const [name, details] of Object.entries(UNREADABLE)) {
    const { manager: used, commands, fetched } = manager(null, offeredByHome, { used: automatic(), github: gitFails(details) });
    const state = await used.apply();
    assert.deepEqual([state.source, state.source_engine, state.source_note], ['main', 'Home', 'GITHUB_UNREADABLE'], name);
    assert.ok(fetched.length, name);
    assert.ok(commands.some(command => command[1] === 'merge' && command.includes('c'.repeat(40))), name);
    assert.equal(commands.filter(command => command[1] === 'fetch').length, 1, `${name}: the update takes nothing from GitHub`);
  }
  let down = true;
  const { manager: used } = manager(null, offeredByHome, { used: automatic(), remote: manifest('98.0.0'), github: () => { if (down) gitFails(UNREADABLE['not found'])(); } });
  assert.equal((await used.check({ force: true })).source, 'main');
  down = false;
  const again = await used.check({ force: true });
  assert.deepEqual([again.source, again.source_note, again.remote_version], ['github', null, '98.0.0']);
});

test('without a main engine that can serve, or for another failure, the check fails with GitHub\'s own error', async () => {
  const fails = async (options, details, code) => {
    const { manager: used, fetched } = manager(null, offeredByHome, { used: options, github: gitFails(details) });
    await assert.rejects(() => used.check({ force: true }), new RegExp(code));
    assert.deepEqual([used.publicState().source, used.publicState().error], ['github', code]);
    assert.deepEqual(fetched, []);
  };
  await fails(source({ values: {} }), UNREADABLE['not found'], 'UPDATE_CHECK_FAILED');
  await fails(automatic('auto', { capabilities: [] }), UNREADABLE['not reachable'], 'UPDATE_CHECK_NETWORK');
  await fails(automatic('github'), UNREADABLE['not reachable'], 'UPDATE_CHECK_NETWORK');
  // A local Git problem: GitHub was not the reason.
  await fails(automatic(), "error: cannot lock ref 'refs/remotes/origin/main': Permission denied", 'UPDATE_CHECK_FAILED');
});

test('the setting The main engine never asks GitHub', async () => {
  const { manager: used, commands } = manager(null, offeredByHome, { used: automatic('main') });
  assert.equal((await used.check({ force: true })).source, 'main');
  assert.equal(commands.some(command => command[1] === 'fetch'), false);
});

test('an update from the main engine merges the verified commit and never asks the Git remote or GitHub', async () => {
  const { manager: used, commands, fetched } = manager(fromHome, { commit: 'c'.repeat(40), manifest: manifest('99.0.0') });
  const state = await used.apply();
  assert.equal(state.source, 'main');
  assert.equal(state.source_engine, 'Home');
  assert.equal(state.version_url, null);
  assert.ok(fetched.length >= 1);
  assert.ok(commands.some(command => command[1] === 'merge' && command.includes('c'.repeat(40))));
  assert.equal(commands.some(command => command[1] === 'fetch'), false);
});

test('a main engine that has not updated offers nothing, and one that cannot be reached is said plainly', async () => {
  const older = manager(fromHome, { commit: 'd'.repeat(40), manifest: manifest('0.0.1') });
  const state = await older.manager.check({ force: true });
  assert.equal(state.status, 'local_newer');
  assert.deepEqual(older.fetched, []);
  const gone = manager({ ...fromHome, error: 'UPDATE_MAIN_UNREACHABLE', peer: null });
  await assert.rejects(() => gone.manager.check({ force: true }), /UPDATE_MAIN_UNREACHABLE/);
  const failed = gone.manager.publicState();
  assert.equal(failed.error, 'UPDATE_MAIN_UNREACHABLE');
  assert.equal(failed.source, 'main');
  assert.equal(gone.commands.some(command => command[1] === 'fetch'), false);
});
