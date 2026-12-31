// The release store (services/release-store.js), its relay (routes/release-store.js), the one way release assets are fetched (services/release-asset.js),
// the private-repository paths, and what scripts/release-publish.js hands over. A local stand-in answers for GitHub; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const express = require('express');
const { createReleaseStore, assetLimit } = require('../services/release-store');
const { createReleaseAssets } = require('../services/release-asset');
const { createReleaseRelayRouter } = require('../routes/release-store');
const { fetchRelease, assetOpener } = require('../services/android-apk');
const { createMeshBinary } = require('../services/mesh-binary');
const { githubTarballUrl, stageGithubArchive } = require('../services/archive-updater');
const { releaseAssets, storeAssets } = require('../scripts/release-publish');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-store-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let folders = 0;
const newStore = () => createReleaseStore({ dir: path.join(root, `store-${folders += 1}`) });
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const answer = (statusCode, body = '', headers = {}) => Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
const text = async stream => { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return Buffer.concat(chunks).toString(); };

test('the store takes only the known names, within their sizes, and keeps the newest three versions', async () => {
  const store = newStore();
  assert.ok(assetLimit('1.0.0', 't-agent-1.0.0.apk'));
  assert.equal(assetLimit('1.0.0', 't-agent-1.0.1.apk'), 0);
  assert.equal(assetLimit('../1', 't-agent-../1.apk'), 0);
  await assert.rejects(() => store.put('1.0.0', 'server.js', Readable.from(['x'])), /INVALID_RELEASE_ASSET/);
  await assert.rejects(() => store.put('1.0.0', 't-agent-1.0.0.json', Readable.from([Buffer.alloc(70 * 1024)])), /RELEASE_ASSET_TOO_LARGE/);
  await assert.rejects(() => store.put('1.0.0', 't-agent-1.0.0.apk', Readable.from([])), /INVALID_RELEASE_ASSET/);
  assert.deepEqual(fs.readdirSync(path.join(store.dir, '1.0.0')), [], 'no part of a refused asset stays');
  for (const version of ['1.9.0', '1.10.0', '1.2.0', '2.0.0']) await store.put(version, `t-agent-${version}.apk`, Readable.from([version]));
  assert.deepEqual(fs.readdirSync(store.dir).sort(), ['1.10.0', '1.9.0', '2.0.0']);
  assert.equal(store.file('1.2.0', 't-agent-1.2.0.apk'), null);
  assert.equal((await store.info('2.0.0', 't-agent-2.0.0.apk')).sha256, sha('2.0.0'));
});

test('the newest three folders with an app and the newest three with a helper are kept, so an old helper stays while newer apps arrive', async () => {
  const store = newStore();
  const app = version => store.put(version, `t-agent-${version}.apk`, Readable.from([version]));
  const helper = version => store.put(version, 'tagent-mesh-darwin-arm64', Readable.from([version]));
  await helper('1.0.0');
  for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']) await app(version);
  assert.deepEqual(fs.readdirSync(store.dir).sort(), ['1.0.0', '1.2.0', '1.3.0', '1.4.0']);
  assert.ok(store.file('1.0.0', 'tagent-mesh-darwin-arm64'), 'the helper stays');
  // Three newer helpers push it out; its app is long gone from the newest three apps.
  for (const version of ['1.2.0', '1.3.0', '1.4.0']) await helper(version);
  assert.deepEqual(fs.readdirSync(store.dir).sort(), ['1.2.0', '1.3.0', '1.4.0']);
});

test('an asset comes from the own store, else from the main engine, else from GitHub', async () => {
  const store = newStore();
  const asked = [];
  let mainHas = true;
  const assets = createReleaseAssets({
    store: () => store,
    source: () => ({ resolve: async () => ({ source: 'main', error: null, peer: { name: 'Home' } }) }),
    token: () => '',
    peerOpen: async (peer, pathname, { headers }) => { asked.push(['main', pathname, headers]); return mainHas ? answer(200, 'from main') : answer(404, '{}'); },
    get: async url => { asked.push(['github', url.href]); return answer(200, 'from github'); },
  });
  const open = (headers = {}) => assets.open({ repository: 'o/r', version: '1.0.0', name: 't-agent-1.0.0.apk', headers });
  assert.equal(await text(await open({ Range: 'bytes=5-', 'If-Range': 'x' })), 'from main');
  assert.deepEqual(asked.pop(), ['main', '/v1/update-source/assets/1.0.0/t-agent-1.0.0.apk', { Range: 'bytes=5-' }]);
  mainHas = false;
  assert.equal(await text(await open()), 'from github');
  assert.equal(asked.pop()[1], 'https://github.com/o/r/releases/download/v1.0.0/t-agent-1.0.0.apk');
  asked.length = 0;
  await store.put('1.0.0', 't-agent-1.0.0.apk', Readable.from(['from the store']));
  const part = await open({ Range: 'bytes=5-7' });
  assert.deepEqual([part.statusCode, part.headers['content-range'], await text(part)], [206, 'bytes 5-7/14', 'the']);
  assert.equal((await open({ Range: 'bytes=99-' })).statusCode, 416);
  assert.deepEqual(asked, []);
});

test('the Android app and the network helper use that one way, and keep their own checks', async () => {
  const apk = Buffer.from('an app of the release');
  const meta = { version: '1.0.0', version_code: 1000000, built_at: '2026-01-01T00:00:00Z', size: apk.length, sha256: sha(apk) };
  const helper = Buffer.from('a helper program');
  const store = newStore();
  await store.put('1.0.0', 't-agent-1.0.0.apk', Readable.from([apk]));
  await store.put('1.0.0', 't-agent-1.0.0.json', Readable.from([JSON.stringify(meta)]));
  await store.put('1.0.0', 'tagent-mesh-darwin-arm64', Readable.from([helper]));
  await store.put('1.0.0', 'tagent-mesh-darwin-arm64.sha256', Readable.from([`${sha(helper)}  tagent-mesh-darwin-arm64\n`]));
  const assets = createReleaseAssets({ store: () => store, source: () => ({ resolve: async () => ({ source: 'github' }), fallback: async () => null }), token: () => '', get: async () => answer(404) });
  const dir = path.join(root, 'android');
  await fetchRelease({ repository: 'o/r', version: '1.0.0', dir, open: assetOpener(assets, 'o/r', '1.0.0') });
  assert.deepEqual(fs.readFileSync(path.join(dir, 't-agent.apk')), apk);
  await assert.rejects(() => fetchRelease({ repository: 'o/r', version: '1.0.1', dir, open: assetOpener(assets, 'o/r', '1.0.1') }), /ANDROID_APP_NOT_RELEASED/);
  const binary = createMeshBinary({
    dir: path.join(root, 'mesh'), version: '1.0.0', repository: 'o/r', platform: 'darwin', arch: 'arm64',
    fetchAsset: async name => { const res = await assets.open({ repository: 'o/r', version: '1.0.0', name }); return { status: res.statusCode, body: res }; },
  });
  assert.deepEqual(fs.readFileSync((await binary.ensure(), binary.path())), helper);
});

test('Automatic: GitHub is asked first, and the main engine only when GitHub does not give the file', async () => {
  const asked = [];
  let github = () => answer(200, 'from github');
  let other = { source: 'main', error: null, peer: {} };
  const assets = createReleaseAssets({
    store: () => newStore(), token: () => '', source: () => ({ resolve: async () => ({ source: 'github' }), fallback: async () => other }),
    peerOpen: async () => { asked.push('main'); return answer(200, 'from main'); },
    get: async () => { asked.push('github'); return github(); },
  });
  const open = () => assets.open({ repository: 'o/r', version: '1.0.0', name: 'a.bin' });
  assert.equal(await text(await open()), 'from github');
  assert.deepEqual(asked.splice(0), ['github']);
  github = () => answer(404);
  assert.equal(await text(await open()), 'from main');
  assert.deepEqual(asked.splice(0), ['github', 'main']);
  github = () => { throw new Error('ENOTFOUND'); };
  assert.equal(await text(await open()), 'from main');
  other = null;
  await assert.rejects(open, /ENOTFOUND/);
  github = () => answer(404);
  assert.equal((await open()).statusCode, 404);
});

test('a private repository: the asset is read through the API with the token, which the storage it redirects to never gets', async () => {
  const asked = [];
  const assets = createReleaseAssets({
    store: () => newStore(), source: () => ({ resolve: async () => ({ source: 'github' }), fallback: async () => null }), token: () => 'secret',
    get: async (url, headers) => {
      asked.push([url.host, url.pathname, headers.Authorization || null, headers.Range || null]);
      if (url.pathname.endsWith('/releases/tags/v1.0.0')) return answer(200, JSON.stringify({ assets: [{ name: 'a.bin', url: 'https://api.github.com/repos/o/r/releases/assets/7' }] }));
      if (url.pathname.endsWith('/assets/7')) return answer(302, '', { location: 'https://release-assets.githubusercontent.com/signed' });
      return answer(206, 'bytes');
    },
  });
  const res = await assets.open({ repository: 'o/r', version: '1.0.0', name: 'a.bin', headers: { Range: 'bytes=1-' } });
  assert.equal(await text(res), 'bytes');
  assert.deepEqual(asked, [
    ['api.github.com', '/repos/o/r/releases/tags/v1.0.0', 'Bearer secret', null],
    ['api.github.com', '/repos/o/r/releases/assets/7', 'Bearer secret', 'bytes=1-'],
    ['release-assets.githubusercontent.com', '/signed', null, 'bytes=1-'],
  ]);
  assert.equal((await assets.open({ repository: 'o/r', version: '1.0.0', name: 'missing' })).statusCode, 404);
  await assert.rejects(() => assets.open({ repository: '../..', version: '1.0.0', name: 'a.bin' }), /RELEASE_ASSET_REPOSITORY/);
});

test('a private repository: the source archive comes from the API tarball with the token in a header', async () => {
  assert.equal(githubTarballUrl('o/r', 'main'), 'https://api.github.com/repos/o/r/tarball/main');
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.url, req.headers.authorization]); res.statusCode = 404; res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(() => stageGithubArchive({ repository: 'o/r', ref: 'main', expectedVersion: '1.0.0', token: 'secret_1', apiBase: `http://127.0.0.1:${server.address().port}` }),
      error => !String(error.message).includes('secret_1'));
  } finally { server.closeAllConnections(); server.close(); }
  assert.deepEqual(seen[0], ['/repos/o/r/tarball/main', 'Bearer secret_1']);
});

test('the relay takes an asset from a terminal of this machine, on the main engine, for the version of the release tree', async () => {
  const store = newStore();
  const tree = path.join(root, 'tree');
  fs.mkdirSync(tree);
  fs.writeFileSync(path.join(tree, 'VERSION.json'), JSON.stringify({ app_version: '1.0.0' }));
  const state = { mark: null, self: false };
  const db = { prepare: sql => ({ get: () => (/FROM tasks/.test(sql) ? { id: 1, user_id: 1 } : undefined), all: () => [] }) };
  const app = express();
  app.use('/api/tcli', createReleaseRelayRouter({
    db, verifyToken: (task, terminal, token) => token === 'ok', store: () => store,
    mainEngine: () => ({ mark: () => state.mark, isMainSelf: () => state.self }),
  }));
  app.use((req, res) => res.status(401).json({ error: 'LOGIN' }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-T-Agent-Task': '1', 'X-T-Agent-Terminal': 'default', 'X-T-Agent-Token': 'ok' };
  const post = async (query, extra = {}) => {
    const res = await fetch(`${origin}/api/tcli/release/asset?${new URLSearchParams(query)}`, { method: 'POST', headers: { ...headers, ...extra }, body: 'bytes' });
    return [res.status, (await res.json()).error];
  };
  const good = { version: '1.0.0', name: 't-agent-1.0.0.apk', tree };
  try {
    assert.deepEqual(await post(good), [200, undefined]);
    assert.ok(store.file('1.0.0', good.name));
    assert.equal((await post(good, { 'X-T-Agent-Token': 'no' }))[0], 403);
    assert.deepEqual(await post(good, { 'X-Forwarded-For': '10.0.0.1' }), [401, 'LOGIN']);
    assert.deepEqual(await post({ ...good, version: '1.0.1', name: 't-agent-1.0.1.apk' }), [409, 'RELEASE_VERSION_MISMATCH']);
    assert.deepEqual(await post({ ...good, name: 'server.js' }), [400, 'INVALID_RELEASE_ASSET']);
    // A product version older than the release: its assets are taken under that version.
    fs.writeFileSync(path.join(tree, 'VERSION.json'), JSON.stringify({ app_version: '1.0.5', android_version: '1.0.0', mesh_version: '0.9.0' }));
    assert.deepEqual(await post(good), [200, undefined]);
    assert.deepEqual(await post({ ...good, version: '0.9.0', name: 'tagent-mesh-darwin-arm64' }), [200, undefined]);
    assert.deepEqual(await post({ ...good, version: '1.0.5', name: 't-agent-1.0.5.apk' }), [200, undefined]);
    assert.deepEqual(await post({ ...good, version: '1.0.1', name: 't-agent-1.0.1.apk' }), [409, 'RELEASE_VERSION_MISMATCH']);
    assert.deepEqual(await post({ ...good, version: '' }), [409, 'RELEASE_VERSION_MISMATCH']);
    fs.writeFileSync(path.join(tree, 'VERSION.json'), JSON.stringify({ app_version: '1.0.0' }));
    state.mark = { instance_id: 'x' };
    assert.deepEqual(await post(good), [409, 'NOT_MAIN_ENGINE']);
    state.self = true;
    assert.deepEqual(await post(good), [200, undefined]);
  } finally { server.closeAllConnections(); server.close(); }
});

test('release-publish.js stores only what this tree built, and says so when it is not inside a T-Agent terminal', async () => {
  // This repository's tree has no built app of the version 0.0.0, so no app is sent anywhere; a helper built here goes only when it is of these sources.
  const { assets, skipped } = releaseAssets('0.0.0');
  assert.deepEqual(assets.filter(asset => asset.name.startsWith('t-agent-')), []);
  const said = await storeAssets('0.0.0', { android: true, env: {} });
  const left = skipped.length ? `Not stored for the other engines: ${skipped.join('; ')}` : null;
  assert.equal(said, assets.length ? 'The assets were not stored for the other engines: this does not run inside a T-Agent terminal' : left);
});
