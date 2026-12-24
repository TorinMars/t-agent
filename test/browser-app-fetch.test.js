// The source of a pinned t-browser release (services/browser-app-fetch.js, lib/source-tar.js, "The app's source from a pinned t-browser release" in
// docs/design/browser-app-updates.md): the pin, the download and its checks, the main engine as second source, unpacking and pruning. Temporary
// folders only; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const https = require('node:https');
const http = require('node:http');
const { Readable } = require('node:stream');
const { execFileSync } = require('node:child_process');
const express = require('express');
const { createBrowserAppFetch, validatePin, assetUrl, MAX_ARCHIVE_BYTES, RETRY_FIRST_MS } = require('../services/browser-app-fetch');
const { createUpdateSource, CAPABILITY } = require('../services/update-source');
const { createEngineUpdateSourceRouter } = require('../routes/update-source');
const { readSourceTar } = require('../lib/source-tar');
const { archiveFile, sourceName } = require('../lib/browser-app-archives');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-browser-fetch-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const tmp = () => fs.mkdtempSync(path.join(base, 'home-'));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const TOP = 't-browser-3.0.0';
const DEAD = 999999;

// A tar writer for the entries a normal tool would not make.
function header({ name, type = '0', size = 0, mode = 0o644, link = '' }) {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100);
  block.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('        ', 148);
  block.write(type, 156);
  block.write(link, 157, 100);
  block.write('ustar\x0000', 257);
  block.write(`${block.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}
function tarOf(entries) {
  const blocks = entries.flatMap(entry => {
    const data = Buffer.from(entry.data || '');
    return [header({ ...entry, size: data.length }), data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
const GOOD = [
  { name: `${TOP}/`, type: '5' },
  { name: `${TOP}/package.json`, data: '{"version":"3.0.0"}' },
  { name: `${TOP}/main/`, type: '5' },
  { name: `${TOP}/main/index.js`, data: '// main\n' },
];
const pinFor = (bytes, extra = {}) => ({
  repository: 'TorinMars/t-browser', version: '3.0.0', tag: 'v3.0.0', commit: 'a'.repeat(40), asset: 't-browser-3.0.0-src.tar.gz',
  size: bytes.length, sha256: sha(bytes), source_hash: 'b'.repeat(64), ...extra,
});
const good = zlib.gzipSync(tarOf(GOOD));
const answer = (status, body) => ({ status, headers: {}, body: Readable.from(body ? [body] : []) });
// A fetcher over a temporary data home: GitHub answers `body`, and there is no main engine unless one is given.
function setup({ body = good, status = 200, ...options } = {}) {
  const root = options.root || tmp();
  const urls = [];
  const lines = [];
  const fetcher = createBrowserAppFetch({
    root, request: async url => { urls.push(url); return answer(status, body); }, fromMain: async () => false, log: line => lines.push(line), ...options,
  });
  return { root, urls, lines, fetcher };
}
const rejectsWith = (promise, code) => assert.rejects(promise, error => { assert.equal(error.code, code); assert.doesNotMatch(error.message, /\//); return true; });
const listing = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

test('the pin is accepted only with exactly its fields in their forms', () => {
  const pin = pinFor(good);
  assert.deepEqual({ ...validatePin(pin) }, pin);
  const bad = [null, [], 'x', { ...pin, extra: 1 }, { ...pin, repository: 'a' }, { ...pin, repository: '../x' }, { ...pin, repository: 'a/b/c' },
    { ...pin, version: '3.0' }, { ...pin, version: '03.0.0' }, { ...pin, tag: 'v3.0.1' }, { ...pin, commit: 'A'.repeat(40) }, { ...pin, commit: 'a'.repeat(39) },
    { ...pin, asset: 't-browser-3.0.1-src.tar.gz' }, { ...pin, size: 0 }, { ...pin, size: 1.5 }, { ...pin, size: '10' }, { ...pin, size: MAX_ARCHIVE_BYTES + 1 },
    { ...pin, sha256: 'a'.repeat(63) }, { ...pin, source_hash: undefined }, { ...pin, version: ['3.0.0'] }];
  for (const value of bad) assert.throws(() => validatePin(value), error => error.code === 'PIN_INVALID', JSON.stringify(value));
});

test('a git archive of a release is downloaded, checked and unpacked, and then used as it is', async () => {
  const repo = tmp();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  const long = `ui/${'folder-with-a-long-name/'.repeat(6)}${'n'.repeat(120)}.js`;
  for (const [name, text] of Object.entries({ 'package.json': '{}', 'main/index.js': '// main\n', 'scripts/run.sh': '#!/bin/sh\n', [long]: 'long\n' })) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  fs.chmodSync(path.join(repo, 'scripts/run.sh'), 0o755);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'release');
  const archive = execFileSync('git', ['archive', '--format=tar.gz', `--prefix=${TOP}/`, 'HEAD'], { cwd: repo });
  const pin = pinFor(archive);
  const { root, urls, fetcher } = setup({ body: archive });
  const found = await fetcher.ensureSource(pin);
  assert.deepEqual(found, { dir: path.join(root, 'browser-app', 'src', `3.0.0-${pin.sha256.slice(0, 12)}`), version: '3.0.0', sha256: pin.sha256, source_hash: pin.source_hash });
  assert.deepEqual(urls, ['https://github.com/TorinMars/t-browser/releases/download/v3.0.0/t-browser-3.0.0-src.tar.gz']);
  assert.equal(assetUrl(pin), urls[0]);
  assert.equal(fs.readFileSync(path.join(found.dir, long), 'utf8'), 'long\n');
  assert.ok(fs.statSync(path.join(found.dir, 'scripts/run.sh')).mode & 0o100);
  for (const dir of ['browser-app', 'browser-app/archives', 'browser-app/src', `browser-app/src/${path.basename(found.dir)}`]) assert.equal(fs.statSync(path.join(root, dir)).mode & 0o777, 0o700, dir);
  assert.equal(fs.statSync(archiveFile(root, pin.sha256)).mode & 0o777, 0o600);
  await fetcher.ensureSource(pin);
  await fetcher.ensureArchive(pin);
  assert.equal(urls.length, 1);
  assert.deepEqual(listing(path.join(root, 'browser-app', 'src')), [path.basename(found.dir)]);
});

test('an archive made with tar is read too', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, TOP, 'main'), { recursive: true });
  fs.writeFileSync(path.join(dir, TOP, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, TOP, 'main', 'index.js'), '// main\n');
  execFileSync('tar', ['-czf', 'a.tar.gz', TOP], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const archive = fs.readFileSync(path.join(dir, 'a.tar.gz'));
  const { fetcher } = setup({ body: archive });
  const found = await fetcher.ensureSource(pinFor(archive));
  assert.equal(fs.readFileSync(path.join(found.dir, 'main', 'index.js'), 'utf8'), '// main\n');
});

test('a wrong size, a wrong checksum or another status leaves nothing behind, and the pause holds until it is over', async () => {
  const other = Buffer.from(good);
  other[other.length - 1] ^= 1;
  for (const [options, pin, code] of [
    [{ body: good }, pinFor(good, { size: good.length + 1 }), 'SIZE_MISMATCH'],
    [{ body: other }, pinFor(good), 'CHECKSUM_MISMATCH'],
    [{ status: 404 }, pinFor(good), 'DOWNLOAD_FAILED'],
  ]) {
    const { root, fetcher } = setup(options);
    await rejectsWith(fetcher.ensureArchive(pin), code);
    assert.deepEqual(listing(path.join(root, 'browser-app', 'archives')), [], code);
  }
  let time = 1000;
  const { urls, fetcher } = setup({ status: 500, now: () => time });
  const pin = pinFor(good);
  await assert.rejects(fetcher.ensureArchive(pin), error => error.retry_at === 1000 + RETRY_FIRST_MS);
  await rejectsWith(fetcher.ensureArchive(pin), 'DOWNLOAD_FAILED');
  assert.equal(urls.length, 1);
  await rejectsWith(fetcher.ensureArchive(pin, { due: true }), 'DOWNLOAD_FAILED');
  assert.equal(urls.length, 2);
  time += 10 * RETRY_FIRST_MS;
  await rejectsWith(fetcher.ensureArchive(pin), 'DOWNLOAD_FAILED');
  assert.equal(urls.length, 3);
});

test('reading stops as soon as more than the pinned size arrives', async () => {
  let sent = 0;
  const body = new Readable({ read() { sent += 1; this.push(sent > 1000 ? null : Buffer.alloc(64 * 1024)); } });
  const { root, fetcher } = setup({ request: async () => ({ status: 200, headers: {}, body }) });
  await rejectsWith(fetcher.ensureArchive(pinFor(good)), 'SIZE_MISMATCH');
  assert.ok(sent < 100, `read ${sent} chunks`);
  assert.equal(body.destroyed, true);
  assert.deepEqual(listing(path.join(root, 'browser-app', 'archives')), []);
});

test('a broken file under the archive name is downloaded again', async () => {
  const { root, urls, fetcher } = setup();
  const pin = pinFor(good);
  fs.mkdirSync(path.dirname(archiveFile(root, pin.sha256)), { recursive: true });
  fs.writeFileSync(archiveFile(root, pin.sha256), 'half');
  await fetcher.ensureArchive(pin);
  assert.equal(urls.length, 1);
  assert.equal(sha(fs.readFileSync(archiveFile(root, pin.sha256))), pin.sha256);
});

// The default request, with https.get replaced: it follows GitHub's release hosts only and uses the proxy of the engine.
function fakeHttps(t, hops) {
  const asked = [];
  t.mock.method(https, 'get', (url, options, callback) => {
    asked.push({ url: url.toString(), options });
    const hop = hops[asked.length - 1];
    const res = Readable.from(hop.body ? [hop.body] : []);
    res.statusCode = hop.status;
    res.headers = hop.location ? { location: hop.location } : {};
    queueMicrotask(() => callback(res));
    return { on() {} };
  });
  return asked;
}

test('a redirect is followed to the release storage and refused to another host or to plain http', async t => {
  const proxy = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
  t.after(() => { if (proxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = proxy; });
  const pin = pinFor(good);
  const fetcher = () => createBrowserAppFetch({ root: tmp(), fromMain: async () => false, log() {} });
  await t.test('followed', async s => {
    const asked = fakeHttps(s, [{ status: 302, location: 'https://release-assets.githubusercontent.com/x' }, { status: 200, body: good }]);
    await fetcher().ensureArchive(pin);
    assert.equal(asked.length, 2);
    assert.ok(asked.every(hop => hop.options.agent), 'through the proxy');
  });
  for (const location of ['https://downloads.example.invalid/x', 'http://github.com/x']) {
    await t.test(location, async s => {
      const asked = fakeHttps(s, [{ status: 302, location }]);
      await rejectsWith(fetcher().ensureArchive(pin), 'DOWNLOAD_FAILED');
      assert.equal(asked.length, 1);
    });
  }
});

test('every entry that is not a file or folder below the top folder refuses the whole archive', async () => {
  const cases = {
    absolute: { name: '/etc/x', data: 'x' },
    parent: { name: `${TOP}/../x`, data: 'x' },
    'dot part': { name: `${TOP}/./x`, data: 'x' },
    backslash: { name: `${TOP}/a\\b`, data: 'x' },
    outside: { name: 'other/x', data: 'x' },
    'file as the top folder': { name: TOP, data: 'x' },
    'symbolic link': { name: `${TOP}/link`, type: '2', link: '/etc' },
    'hard link': { name: `${TOP}/hard`, type: '1', link: `${TOP}/package.json` },
    'character device': { name: `${TOP}/dev`, type: '3' },
    'block device': { name: `${TOP}/blk`, type: '4' },
    pipe: { name: `${TOP}/fifo`, type: '6' },
    'long name extension': { name: '././@LongLink', type: 'L', data: 'x' },
    'extended link target': { name: 'pax', type: 'x', data: '16 linkpath=/etc\n' },
    'extended parent path': { name: 'pax', type: 'x', data: '30 path=t-browser-3.0.0/../../x\n' },
    'global path': { name: 'pax', type: 'g', data: '10 path=x\n' },
    'repeated name': { name: `${TOP}/package.json`, data: 'again' },
    'file below a file': { name: `${TOP}/package.json/x`, data: 'x' },
  };
  for (const [label, entry] of Object.entries(cases)) {
    const archive = zlib.gzipSync(tarOf([...GOOD, entry, { name: `${TOP}/later`, data: 'x' }]));
    const { root, fetcher } = setup({ body: archive });
    await rejectsWith(fetcher.ensureSource(pinFor(archive)), 'ARCHIVE_UNSAFE').catch(error => { throw new Error(`${label}: ${error.message}`); });
    assert.deepEqual(listing(path.join(root, 'browser-app', 'src')), [], label);
  }
  const broken = tarOf(GOOD);
  broken[0] ^= 1;
  for (const archive of [zlib.gzipSync(broken), zlib.gzipSync(tarOf(GOOD).subarray(0, 1024)), Buffer.from('not gzip')]) {
    const { fetcher } = setup({ body: archive });
    await rejectsWith(fetcher.ensureSource(pinFor(archive)), 'ARCHIVE_UNSAFE');
  }
});

test('the reader limits the number of entries and the unpacked size', () => {
  const tar = tarOf(GOOD);
  assert.equal(readSourceTar(tar, TOP).length, 4);
  assert.throws(() => readSourceTar(tar, TOP, { maxEntries: 3 }), /too many entries/);
  assert.throws(() => readSourceTar(tar, TOP, { maxBytes: 10 }), /too large/);
});

test('an archive without the app is incomplete', async () => {
  const archive = zlib.gzipSync(tarOf(GOOD.slice(0, 2)));
  const { root, fetcher } = setup({ body: archive });
  await rejectsWith(fetcher.ensureSource(pinFor(archive)), 'SOURCE_INCOMPLETE');
  assert.deepEqual(listing(path.join(root, 'browser-app', 'src')), []);
});

test('half-written folders and files of an earlier run are removed and never taken for complete ones', async () => {
  const { root, fetcher } = setup();
  const pin = pinFor(good);
  const src = path.join(root, 'browser-app', 'src');
  const name = sourceName(pin);
  fs.mkdirSync(path.join(src, `.${name}.partial-${DEAD}`), { recursive: true });
  fs.mkdirSync(path.join(src, name));
  fs.writeFileSync(path.join(src, name, 'package.json'), 'half');
  fs.mkdirSync(path.join(root, 'browser-app', 'archives'), { recursive: true });
  fs.writeFileSync(`${archiveFile(root, pin.sha256)}.part-${DEAD}`, 'half');
  const found = await fetcher.ensureSource(pin);
  assert.equal(fs.readFileSync(path.join(found.dir, 'package.json'), 'utf8'), '{"version":"3.0.0"}');
  assert.deepEqual(listing(src), [name]);
  assert.deepEqual(listing(path.join(root, 'browser-app', 'archives')), [`${pin.sha256}.tar.gz`]);
});

test('pruning keeps the given pins, follows no link and stays inside browser-app', () => {
  const root = tmp();
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 'keep'), 'x');
  fs.writeFileSync(path.join(root, 'db.sqlite'), 'x');
  const current = pinFor(good);
  const previous = pinFor(good, { version: '2.9.0', tag: 'v2.9.0', asset: 't-browser-2.9.0-src.tar.gz', sha256: 'c'.repeat(64) });
  const fetcher = createBrowserAppFetch({ root, isAlive: pid => pid === 1 });
  assert.deepEqual(fetcher.prune([current]), []);
  const app = path.join(root, 'browser-app');
  for (const dir of [`src/${sourceName(current)}`, `src/${sourceName(previous)}`, 'src/1.0.0-old', 'src/.x.partial-1', `src/.x.partial-${DEAD}`, 'archives', 'junk']) fs.mkdirSync(path.join(app, dir), { recursive: true });
  for (const name of [`${current.sha256}.tar.gz`, `${previous.sha256}.tar.gz`, `${'d'.repeat(64)}.tar.gz`]) fs.writeFileSync(path.join(app, 'archives', name), 'x');
  fs.symlinkSync(outside, path.join(app, 'src', 'link'));
  assert.throws(() => fetcher.prune([{ version: '1' }]), error => error.code === 'PIN_INVALID');
  assert.deepEqual(fetcher.prune([current, previous]), [`archives/${'d'.repeat(64)}.tar.gz`, `src/.x.partial-${DEAD}`, 'src/1.0.0-old', 'src/link', 'junk'].sort());
  assert.deepEqual(listing(path.join(app, 'src')), ['.x.partial-1', sourceName(previous), sourceName(current)].sort());
  assert.deepEqual(listing(path.join(app, 'archives')), [`${current.sha256}.tar.gz`, `${previous.sha256}.tar.gz`].sort());
  assert.deepEqual(listing(outside), ['keep']);
  fs.rmSync(app, { recursive: true });
  fs.symlinkSync(outside, app);
  assert.deepEqual(fetcher.prune([]), []);
  assert.deepEqual(listing(outside), ['keep']);
  assert.ok(fs.existsSync(path.join(root, 'db.sqlite')));
});

test('a stand-in main engine gives the archive when GitHub does not, and its copy is checked too', async () => {
  const pin = pinFor(good);
  const asked = [];
  const gives = bytes => async (sha256, file, options) => { asked.push([sha256, options.maxBytes]); fs.writeFileSync(file, bytes); return true; };
  const given = setup({ status: 500, fromMain: gives(good) });
  await given.fetcher.ensureSource(pin);
  assert.deepEqual(asked, [[pin.sha256, pin.size]]);
  assert.match(given.lines[0], /GitHub did not give .*DOWNLOAD_FAILED \(HTTP 500\)/);
  for (const fromMain of [gives(Buffer.from('other')), async () => { throw new Error('UPDATE_MAIN_UNREACHABLE'); }]) {
    const { root, fetcher } = setup({ status: 500, fromMain });
    await rejectsWith(fetcher.ensureArchive(pin), 'DOWNLOAD_FAILED');
    assert.deepEqual(listing(path.join(root, 'browser-app', 'archives')), []);
  }
});

// The real asking side and the real route, in this process.
test('an engine gets the archive the main engine holds, under the guards of the other update routes', async t => {
  const pin = pinFor(good);
  const mainHome = tmp();
  fs.mkdirSync(path.dirname(archiveFile(mainHome, pin.sha256)), { recursive: true });
  fs.writeFileSync(archiveFile(mainHome, pin.sha256), good);
  fs.writeFileSync(path.join(mainHome, 'db.sqlite'), 'private');
  const linkedName = 'e'.repeat(64);
  fs.symlinkSync(path.join(mainHome, 'db.sqlite'), archiveFile(mainHome, linkedName));
  const state = { isMain: true, scopes: ['files:read'], linked: true };
  const app = express();
  app.use('/v1/update-source', createEngineUpdateSourceRouter({
    dataRoot: () => mainHome, log() {},
    serve: () => ({ acquire: () => () => {} }),
    requireEngineAuth: scope => (req, res, next) => {
      if (req.get('authorization') !== 'Bearer link-token') return res.status(401).json({ error: 'ENGINE_TOKEN_INVALID' });
      if (!state.scopes.includes(scope)) return res.status(403).json({ error: 'ENGINE_SCOPE_REQUIRED' });
      req.engineAuth = { tokenId: 't' };
      next();
    },
    serviceLinks: () => ({ linkForToken: () => (state.linked ? { id: 'l1', name: 'worker' } : null) }),
    mainEngine: () => ({ isMainSelf: () => state.isMain }),
    ownPin: () => null,
  }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const peer = { baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'link-token', online: true };
  const get = (pathname, headers = {}) => fetch(`${peer.baseUrl}/v1/update-source/browser-app/${pathname}`, { headers: { Authorization: 'Bearer link-token', ...headers } });

  assert.deepEqual(await (await get(`${pin.sha256}/info`)).json(), { sha256: pin.sha256, size: good.length });
  const part = await get(pin.sha256, { Range: 'bytes=2-9' });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), good.subarray(2, 10));
  for (const name of ['f'.repeat(64), linkedName, pin.sha256.toUpperCase(), 'abc', '..%2f..%2fdb.sqlite', `${pin.sha256}.tar.gz`]) {
    for (const suffix of ['', '/info']) {
      const missing = await get(`${name}${suffix}`);
      assert.equal(missing.status, 404, name);
      assert.equal((await missing.json()).error, 'BROWSER_APP_ARCHIVE_NOT_FOUND', name);
    }
  }
  for (const [change, status, code] of [[{ scopes: [] }, 403, 'ENGINE_SCOPE_REQUIRED'], [{ linked: false }, 403, 'LINKED_ONLY'], [{ isMain: false }, 409, 'NOT_MAIN_ENGINE']]) {
    const before = { ...state };
    Object.assign(state, change);
    const refused = await get(pin.sha256);
    assert.deepEqual([refused.status, (await refused.json()).error], [status, code]);
    Object.assign(state, before);
  }

  const rows = new Map(Object.entries({ main_engine_v1: JSON.stringify({ instance_id: 'main-id', name: 'Home' }) }));
  const source = ({ setting, capabilities = [CAPABILITY] } = {}) => {
    const values = new Map(rows);
    if (setting) values.set('update_source_v1', JSON.stringify({ source: setting }));
    return createUpdateSource({
      db: { prepare: () => ({ get: key => (values.has(key) ? { value: values.get(key) } : undefined) }) },
      mainEngine: () => ({ named: () => ({ instance_id: 'main-id', name: 'Home' }), isMainSelf: () => false, peerFor: () => peer }),
      readInfo: async () => ({ engine_id: 'main-id', capabilities }),
    });
  };
  const ask = (options, sha256 = pin.sha256) => source(options).browserArchive(sha256, path.join(tmp(), 'got'), { maxBytes: pin.size });
  assert.equal(await ask(), true);
  assert.equal(await ask({ setting: 'main' }), true);
  assert.equal(await ask({ setting: 'github' }), false);
  assert.equal(await ask({ capabilities: [] }), false);
  await assert.rejects(ask({}, 'f'.repeat(64)), /UPDATE_MAIN_FAILED/);

  const { root, fetcher } = setup({ status: 500, fromMain: (sha256, file, options) => source().browserArchive(sha256, file, options) });
  const found = await fetcher.ensureSource(pin);
  assert.equal(found.dir.startsWith(root), true);
});

// The main engine fetches its own pin's archive when a linked engine asks for it and it is not held yet.
test('the route downloads its own pinned archive on demand, once for requests at the same time, and only that one', async t => {
  const pin = pinFor(good);
  const home = tmp();
  const calls = [];
  let status = 500;
  let release = null;
  const gate = () => new Promise(resolve => { release = resolve; });
  let waiting = null;
  const fetcher = createBrowserAppFetch({
    root: home, fromMain: async () => false, log() {},
    request: async url => { calls.push(url); if (waiting) await waiting; return answer(status, status === 200 ? good : null); },
  });
  const app = express();
  app.use('/v1/update-source', createEngineUpdateSourceRouter({
    dataRoot: () => home, log() {}, ownPin: () => pin, fetcher: () => fetcher,
    serve: () => ({ acquire: () => () => {} }),
    requireEngineAuth: () => (req, res, next) => { req.engineAuth = { tokenId: 't' }; next(); },
    serviceLinks: () => ({ linkForToken: () => ({ id: 'l1' }) }),
    mainEngine: () => ({ isMainSelf: () => true }),
  }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const get = name => fetch(`http://127.0.0.1:${server.address().port}/v1/update-source/browser-app/${name}`);
  t.mock.method(console, 'error', () => {});

  assert.equal((await get('f'.repeat(64))).status, 404);
  assert.equal(calls.length, 0, 'another SHA-256 is never downloaded');
  const failed = await get(pin.sha256);
  assert.deepEqual([failed.status, (await failed.json()).error], [502, 'BROWSER_APP_ARCHIVE_UNAVAILABLE']);
  assert.deepEqual(listing(path.join(home, 'browser-app', 'archives')), []);
  assert.equal((await get(pin.sha256)).status, 502, 'the failure is not taken for success');

  // A fresh fetcher stands for the time after the pause; the two requests share one download.
  const second = createBrowserAppFetch({ root: home, fromMain: async () => false, log() {}, request: async url => { calls.push(url); await waiting; return answer(200, good); } });
  Object.assign(fetcher, second);
  const before = calls.length;
  waiting = gate();
  const both = [get(pin.sha256), get(`${pin.sha256}/info`)];
  while (calls.length === before) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 50));
  release();
  const [file, info] = await Promise.all(both);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), good);
  assert.deepEqual(await info.json(), { sha256: pin.sha256, size: good.length });
  assert.equal(calls.length, before + 1);
});
