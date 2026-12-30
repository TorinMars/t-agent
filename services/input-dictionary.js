'use strict';
// The keyboard's copy of rime-ice and of the English word frequency list ("The dictionary" in docs/design/input.md): this engine fetches the pinned files of apps/input-shared/pins.json once,
// keeps it in <data home>/input-dictionary/ (outside git) and serves it to the signed-in app. Only a file with the pinned SHA-256 is ever served.
// The request to GitHub uses the engine's local proxy when it has one (lib/local-proxy.js).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { githubRequestOptions } = require('../lib/local-proxy');

const ASSET_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'raw.githubusercontent.com']);
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 60_000;
const RETRY_MS = 60_000;

const pinned = name => require('../apps/input-shared/pins.json')[name || 'rime-ice'];

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 't-agent-input-dictionary' }, timeout: TIMEOUT_MS, ...githubRequestOptions() }, resolve);
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

function createInputDictionary({ dir, name = 'rime-ice', pin = pinned(name), get = httpsGet, now = Date.now, log = message => console.warn(message) }) {
  const file = path.join(dir, `${name}-${pin.version}${path.extname(new URL(pin.url).pathname)}`);
  let verified = false;
  let running = null;
  let received = 0;
  let size = 0;
  let failedAt = null;

  async function open(url, redirects = 0) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !ASSET_HOSTS.has(target.hostname)) throw new Error('unexpected download host');
    const response = await get(target);
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      response.resume();
      if (!response.headers.location || redirects >= MAX_REDIRECTS) throw new Error('bad redirect');
      return open(new URL(response.headers.location, target).toString(), redirects + 1);
    }
    if (response.statusCode !== 200) { response.resume(); throw new Error(`HTTP ${response.statusCode}`); }
    return response;
  }

  const hashOf = async name => {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(name)) hash.update(chunk);
    return hash.digest('hex');
  };

  async function obtain() {
    // A file of an earlier run is used as it is, once its SHA-256 is right.
    if (fs.existsSync(file) && await hashOf(file) === pin.sha256) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const part = `${file}.part`;
    try {
      const response = await open(pin.url);
      size = Number(response.headers['content-length']) || 0;
      const hash = crypto.createHash('sha256');
      await pipeline(response, new Transform({
        transform(chunk, encoding, done) {
          received += chunk.length;
          if (received > MAX_BYTES) return done(new Error('the download is too large'));
          hash.update(chunk);
          return done(null, chunk);
        },
      }), fs.createWriteStream(part, { mode: 0o600 }));
      if (hash.digest('hex') !== pin.sha256) throw new Error('checksum mismatch');
      fs.renameSync(part, file);
    } finally {
      fs.rmSync(part, { force: true });
    }
  }

  function start() {
    received = 0;
    size = 0;
    failedAt = null;
    running = obtain().then(() => { verified = true; }, error => {
      failedAt = now();
      log(`Input dictionary: the download from GitHub failed: ${error.message}`);
    }).finally(() => { running = null; });
  }

  // What the app is told: { state: 'ready' | 'fetching' | 'failed', version, sha256, size, received }. Asking starts the fetch when it is due.
  function status() {
    if (verified && !fs.existsSync(file)) verified = false;
    if (!verified && !running && (failedAt === null || now() - failedAt >= RETRY_MS)) start();
    const base = { version: pin.version, sha256: pin.sha256 };
    if (verified) { const total = fs.statSync(file).size; return { ...base, state: 'ready', size: total, received: total }; }
    return { ...base, state: running ? 'fetching' : 'failed', size, received };
  }

  return { status, file: () => (verified && fs.existsSync(file) ? file : null), idle: () => running || Promise.resolve() };
}

const shared = new Map();
const sharedInputDictionary = (name = 'rime-ice') => {
  if (!shared.has(name)) shared.set(name, createInputDictionary({ name, dir: path.join(require('../lib/data-home').paths().root, 'input-dictionary') }));
  return shared.get(name);
};

module.exports = { createInputDictionary, sharedInputDictionary };
