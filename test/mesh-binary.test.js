// The download of the member helper (services/mesh-binary.js, "Distribution" in docs/design/private-network.md): the asset of the engine's own version and system, the SHA-256 check,
// a program built in the checkout taking the place of a download, the pause after a failure, and no download without a folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createMeshBinary, assetName } = require('../services/mesh-binary');

const BODY = Buffer.from('#!/bin/sh\necho helper\n');
const SUM = crypto.createHash('sha256').update(BODY).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-mesh-binary-'));
const answer = (status, body) => ({ status, headers: {}, body: Readable.from(body ? [Buffer.from(body)] : []) });

function fetcher(table) {
  const urls = [];
  const request = async url => { urls.push(url); const hit = table[url.split('/').pop()]; return hit ? answer(hit.status || 200, hit.body) : answer(404); };
  return { request, urls };
}

test('the asset names are for macOS on both architectures only', () => {
  assert.equal(assetName('darwin', 'arm64'), 'tagent-mesh-darwin-arm64');
  assert.equal(assetName('darwin', 'x64'), 'tagent-mesh-darwin-amd64');
  assert.equal(assetName('linux', 'x64'), null);
  assert.equal(assetName('win32', 'x64'), null);
});

test('it fetches the checksum and the program of its version, checks the hash and makes the program executable', async () => {
  const dir = tmp();
  const { request, urls } = fetcher({ 'tagent-mesh-darwin-arm64.sha256': { body: `${SUM}  tagent-mesh-darwin-arm64\n` }, 'tagent-mesh-darwin-arm64': { body: BODY } });
  const binary = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', request, platform: 'darwin', arch: 'arm64' });
  assert.equal(binary.status().state, 'missing');
  assert.equal(await binary.ensure(), true);
  assert.deepEqual(urls, ['https://github.com/TorinMars/t-agent/releases/download/v2.279.0/tagent-mesh-darwin-arm64.sha256', 'https://github.com/TorinMars/t-agent/releases/download/v2.279.0/tagent-mesh-darwin-arm64']);
  assert.equal(binary.path(), path.join(dir, 'tagent-mesh-2.279.0'));
  assert.equal(fs.statSync(binary.path()).mode & 0o777, 0o755);
  assert.deepEqual(binary.status(), { state: 'ready', source: 'release', version: '2.279.0' });
  assert.equal(await binary.ensure(), true);
  assert.equal(urls.length, 2, 'a program in place is not fetched again');
});

test('the version the engine passes is mesh_version: the file of that release is fetched', async () => {
  const dir = tmp();
  const { meshVersion } = require('../lib/product-version');
  const { request, urls } = fetcher({ 'tagent-mesh-darwin-arm64.sha256': { body: `${SUM}\n` }, 'tagent-mesh-darwin-arm64': { body: BODY } });
  const binary = createMeshBinary({ dir, version: meshVersion({ app_version: '2.300.0', mesh_version: '2.279.0' }), repository: 'TorinMars/t-agent', request, platform: 'darwin', arch: 'arm64' });
  assert.equal(await binary.ensure(), true);
  assert.ok(urls.every(url => url.includes('/download/v2.279.0/')));
  assert.equal(binary.path(), path.join(dir, 'tagent-mesh-2.279.0'));
  // services/mesh.js reads it through the same rule.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'services', 'mesh.js'), 'utf8'), /meshVersion\(JSON\.parse/);
});

test('a program that does not match its checksum is refused and not kept', async () => {
  const dir = tmp();
  const { request } = fetcher({ 'tagent-mesh-darwin-arm64.sha256': { body: `${'0'.repeat(64)}\n` }, 'tagent-mesh-darwin-arm64': { body: BODY } });
  const binary = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', request, platform: 'darwin', arch: 'arm64', later: () => () => {} });
  assert.equal(await binary.ensure(), false);
  assert.equal(binary.status().state, 'failed');
  assert.equal(binary.status().code, 'MESH_HASH');
  assert.deepEqual(fs.readdirSync(dir), [], 'no half file is left');
  assert.equal(binary.path(), null);
});

test('a missing release asset is a failure with a pause; the second call before the pause does not ask again', async () => {
  const dir = tmp();
  const { request, urls } = fetcher({});
  let now = 1000;
  const timers = [];
  const binary = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', request, platform: 'darwin', arch: 'arm64', now: () => now, later: (fn, ms) => { timers.push(ms); return () => {}; } });
  assert.equal(await binary.ensure(), false);
  assert.equal(binary.status().code, 'MESH_NOT_FOUND');
  assert.deepEqual(timers, [60000]);
  const before = urls.length;
  assert.equal(await binary.ensure(), false);
  assert.equal(urls.length, before);
  now += 61000;
  await binary.ensure();
  assert.ok(urls.length > before);
});

test('a program built in the checkout is used as it is, and no folder means no download', async () => {
  const dir = tmp();
  const dev = path.join(dir, 'dev-binary');
  fs.writeFileSync(dev, 'x', { mode: 0o755 });
  const { request, urls } = fetcher({});
  const withDev = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', request, devPath: dev, platform: 'darwin', arch: 'arm64' });
  assert.equal(withDev.path(), dev);
  assert.deepEqual(withDev.status(), { state: 'ready', source: 'dev', version: '2.279.0' });
  assert.equal(await withDev.ensure(), true);
  const none = createMeshBinary({ dir: null, version: '2.279.0', repository: 'TorinMars/t-agent', request, platform: 'darwin', arch: 'arm64' });
  assert.equal(await none.ensure(), false);
  assert.equal(urls.length, 0);
  assert.equal(createMeshBinary({ dir, version: '2.279.0', repository: 'x/y', platform: 'linux', arch: 'x64' }).status().state, 'unsupported');
});

test('an address that leaves the repository is refused', async () => {
  const { request, urls } = fetcher({});
  const binary = createMeshBinary({ dir: tmp(), version: '2.279.0', repository: '../evil', request, platform: 'darwin', arch: 'arm64', later: () => () => {} });
  assert.equal(await binary.ensure(), false);
  assert.equal(binary.status().code, 'MESH_FETCH_REPOSITORY');
  assert.equal(urls.length, 0);
});

const copies = names => {
  const dir = tmp();
  for (const name of names) fs.writeFileSync(path.join(dir, name), 'x');
  return dir;
};
const KEPT = ['control.key', 'helper.json', 'tagent-mesh-2.279.0.tmp', 'tagent-mesh-2.1.0.bak', 'tagent-mesh-darwin-arm64', 'wg.key'];
const OLD = ['tagent-mesh-2.9.0', 'tagent-mesh-2.99.0', 'tagent-mesh-2.100.0'];

test('after a download the older copies go; the current one, the newest other and every other file stay', async () => {
  const dir = copies([...KEPT.filter(name => !name.endsWith('.tmp')), ...OLD]);
  const { request } = fetcher({ 'tagent-mesh-darwin-arm64.sha256': { body: `${SUM}\n` }, 'tagent-mesh-darwin-arm64': { body: BODY } });
  const binary = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', request, platform: 'darwin', arch: 'arm64' });
  assert.equal(await binary.ensure(), true);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...KEPT.filter(name => !name.endsWith('.tmp')), 'tagent-mesh-2.100.0', 'tagent-mesh-2.279.0'].sort());
});

test('a program that is there already also removes the older copies, whether it is asked for by ensure or by path', async () => {
  for (const ask of [binary => binary.ensure(), binary => binary.path()]) {
    const dir = copies([...KEPT, ...OLD, 'tagent-mesh-2.279.0']);
    const binary = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', platform: 'darwin', arch: 'arm64' });
    await ask(binary);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...KEPT, 'tagent-mesh-2.100.0', 'tagent-mesh-2.279.0'].sort());
  }
});

test('an older copy that cannot be removed is left, the others go, and nothing fails', async t => {
  const dir = copies([...OLD, 'tagent-mesh-2.279.0']);
  const remove = fs.rmSync;
  t.mock.method(fs, 'rmSync', (file, options) => {
    if (file === path.join(dir, 'tagent-mesh-2.99.0')) throw Object.assign(new Error('not allowed'), { code: 'EPERM' });
    return remove(file, options);
  });
  const binary = createMeshBinary({ dir, version: '2.279.0', repository: 'TorinMars/t-agent', platform: 'darwin', arch: 'arm64' });
  assert.equal(await binary.ensure(), true);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['tagent-mesh-2.100.0', 'tagent-mesh-2.279.0', 'tagent-mesh-2.99.0']);
});
