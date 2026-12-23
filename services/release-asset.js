'use strict';
// One way to fetch a release asset, for the Android app, its R8 mapping and the private network helper ("Release assets" in
// docs/design/update-check-and-versions.md): this engine's own release store, then the main engine when the setting "Get updates from" is it, then GitHub,
// then (Automatic) the main engine when GitHub does not give the file.
// Every caller checks what it gets (a SHA-256 of the release), whatever the source.
const fs = require('node:fs');
const https = require('node:https');
const { Readable } = require('node:stream');
const { ROUTE, openPeer } = require('./update-source');

const ASSET_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const API = 'https://api.github.com';
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
const MAX_RELEASE_JSON = 1024 * 1024;

// A response that has no body: { statusCode, headers } like an IncomingMessage.
function answer(statusCode, headers = {}, body = Readable.from([])) {
  body.statusCode = statusCode;
  body.headers = headers;
  return body;
}

// A stored file as the answer to a GET, with one byte range when asked.
function fromFile(file, range) {
  const { size } = fs.statSync(file);
  const asked = /^bytes=(\d+)-(\d*)$/.exec(String(range || ''));
  if (!asked) return answer(200, { 'content-length': String(size), 'accept-ranges': 'bytes' }, fs.createReadStream(file));
  const start = Number(asked[1]);
  const end = Math.min(asked[2] ? Number(asked[2]) : size - 1, size - 1);
  if (start >= size || end < start) return answer(416, { 'content-range': `bytes */${size}` });
  return answer(206, { 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` }, fs.createReadStream(file, { start, end }));
}

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: TIMEOUT_MS, ...require('../lib/local-proxy').githubRequestOptions() }, resolve);
    req.on('timeout', () => req.destroy(new Error('REMOTE_TIMEOUT')));
    req.on('error', reject);
  });
}

function createReleaseAssets({
  store = () => require('./release-store').sharedReleaseStore(),
  source = () => require('./update-source').createUpdateSource({ db: require('../db') }),
  token = () => require('../config').githubToken,
  get = httpsGet,
  peerOpen = openPeer,
} = {}) {
  // GET following GitHub's redirects. The token stays with the API: the storage a redirect names is asked without it.
  async function follow(url, headers, redirects = 0) {
    const target = new URL(url);
    const api = target.origin === API;
    if (target.protocol !== 'https:' || (!api && !ASSET_HOSTS.has(target.hostname)) || target.username || target.password) throw new Error('RELEASE_ASSET_HOST');
    const { Authorization: credential, ...plain } = headers;
    const response = await get(target, api && credential ? headers : plain);
    if (![301, 302, 303, 307, 308].includes(response.statusCode)) return response;
    response.resume();
    if (!response.headers.location || redirects >= MAX_REDIRECTS) throw new Error('RELEASE_ASSET_REDIRECT');
    return follow(new URL(response.headers.location, target).toString(), headers, redirects + 1);
  }

  async function fromGithub(repository, version, name, headers) {
    if (!REPOSITORY.test(String(repository || '')) || String(repository).split('/').some(part => /^\.+$/.test(part))) throw new Error('RELEASE_ASSET_REPOSITORY');
    const base = { 'User-Agent': 't-agent-release-asset', Accept: 'application/octet-stream', ...headers };
    const secret = token();
    if (!secret) return follow(`https://github.com/${repository}/releases/download/v${version}/${name}`, base);
    // A private repository: the plain download address does not take a token, so the asset is read through the API.
    const authorized = { ...base, Authorization: `Bearer ${secret}` };
    const { Range: range, 'If-Range': ifRange, ...listing } = authorized;
    const release = await follow(`${API}/repos/${repository}/releases/tags/v${version}`, { ...listing, Accept: 'application/vnd.github+json' });
    if (release.statusCode !== 200) return release;
    const chunks = [];
    let length = 0;
    for await (const chunk of release) {
      length += chunk.length;
      if (length > MAX_RELEASE_JSON) throw new Error('RELEASE_ASSET_TOO_LARGE');
      chunks.push(chunk);
    }
    const found = (JSON.parse(Buffer.concat(chunks).toString('utf8')).assets || []).find(item => item && item.name === name);
    if (!found || !String(found.url || '').startsWith(`${API}/repos/${repository}/releases/assets/`)) return answer(404);
    return follow(found.url, authorized);
  }

  // The answer to a GET of one asset: a stream with `statusCode` and `headers`. `headers` may ask for one byte range.
  async function open({ repository, version, name, headers = {} }) {
    const own = store().file(version, name);
    if (own) return fromFile(own, headers.Range);
    // The main engine's answer when it has the file (200, 206 or 416), else null.
    const fromPeer = async look => {
      try {
        const from = await look(source());
        if (!from || from.source !== 'main' || from.error) return null;
        // No If-Range: the tunnel of a link refuses it, and the caller checks the SHA-256 of the whole file.
        const response = await peerOpen(from.peer, `${ROUTE}/assets/${version}/${encodeURIComponent(name)}`, { headers: headers.Range ? { Range: headers.Range } : {} });
        if ([200, 206, 416].includes(response.statusCode)) return response;
        response.resume();
      } catch (error) { console.warn(`[release-asset] ${name} of ${version} from the main engine: ${error.message}`); }
      return null;
    };
    const chosen = await fromPeer(found => found.resolve());
    if (chosen) return chosen;
    let response = null;
    let failure = null;
    try { response = await fromGithub(repository, version, name, headers); }
    catch (error) { failure = error; }
    if (response && [200, 206, 416].includes(response.statusCode)) return response;
    const other = await fromPeer(found => found.fallback());
    if (other) {
      if (response) response.resume();
      return other;
    }
    if (failure) throw failure;
    return response;
  }

  return { open };
}

let shared = null;
const sharedReleaseAssets = () => (shared ||= createReleaseAssets());

module.exports = { createReleaseAssets, sharedReleaseAssets, fromFile };
