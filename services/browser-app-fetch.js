'use strict';
// The T-Agent Browser source of a pinned t-browser release ("The app's source from a pinned t-browser release" in
// docs/design/browser-app-updates.md): the pin is checked, the release's source archive is downloaded from GitHub (else from the main engine) into
// <data home>/browser-app/archives/, checked by size and SHA-256, and unpacked into <data home>/browser-app/src/.
// The pin is browser-app.pin.json in the install folder (readPin). Nothing runs at load and nothing is scheduled.
const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { httpsRequest } = require('./vpn-core-binary');
const { SHA256, browserAppDir, archivesDir, sourcesDir, sourceName, archiveFile } = require('../lib/browser-app-archives');
const { readSourceTar, MAX_BYTES } = require('../lib/source-tar');
const { pidAlive } = require('../lib/data-home');

const PIN_FILE = 'browser-app.pin.json';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_TAR_BYTES = MAX_BYTES + 32 * 1024 * 1024; // the files, their headers and the padding
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
const PIN_KEYS = ['repository', 'version', 'tag', 'commit', 'asset', 'size', 'sha256', 'source_hash'];
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const COMMIT = /^[0-9a-f]{40}$/;
const REQUIRED = ['package.json', 'main/index.js'];

// Constant sentences: an error may reach a page, so none holds a path of this machine (the cause stays on `cause`, for the log).
const MESSAGES = {
  PIN_INVALID: 'The pin of the browser app is not valid',
  DOWNLOAD_FAILED: 'The source of the browser app could not be downloaded',
  SIZE_MISMATCH: 'The downloaded source archive does not have the pinned size',
  CHECKSUM_MISMATCH: 'The downloaded source archive does not match its pinned SHA-256',
  ARCHIVE_UNSAFE: 'The source archive holds entries that are not accepted',
  SOURCE_INCOMPLETE: 'The source archive does not hold the whole browser app',
  STORE_FAILED: 'The source of the browser app could not be saved',
};

class BrowserAppFetchError extends Error {
  constructor(code, { cause, reason } = {}) {
    super(MESSAGES[code], cause ? { cause } : undefined);
    this.name = 'BrowserAppFetchError';
    this.code = code;
    if (reason) this.reason = reason;
  }
}
const wrap = (error, code) => (error instanceof BrowserAppFetchError ? error : new BrowserAppFetchError(code, { cause: error }));

// The pin as a frozen copy of exactly its fields, or PIN_INVALID.
function validatePin(pin) {
  const bad = reason => { throw new BrowserAppFetchError('PIN_INVALID', { reason }); };
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) bad('not an object');
  if (Object.keys(pin).some(key => !PIN_KEYS.includes(key))) bad('an unknown field');
  const isText = (key, pattern) => typeof pin[key] === 'string' && pattern.test(pin[key]);
  if (!isText('repository', REPOSITORY) || pin.repository.split('/').some(part => /^\.+$/.test(part))) bad('repository');
  if (!isText('version', VERSION)) bad('version');
  if (pin.tag !== `v${pin.version}`) bad('tag');
  if (!isText('commit', COMMIT)) bad('commit');
  if (pin.asset !== `t-browser-${pin.version}-src.tar.gz`) bad('asset');
  if (!Number.isInteger(pin.size) || pin.size < 1 || pin.size > MAX_ARCHIVE_BYTES) bad('size');
  if (!isText('sha256', SHA256)) bad('sha256');
  if (!isText('source_hash', SHA256)) bad('source_hash');
  return Object.freeze(Object.fromEntries(PIN_KEYS.map(key => [key, pin[key]])));
}

// The checked pin of the install folder `root`: null when there is none, PIN_INVALID when it cannot be used.
function readPin(root = path.resolve(__dirname, '..'), fs = nodeFs) {
  let value = null;
  try { value = JSON.parse(fs.readFileSync(path.join(root, PIN_FILE), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new BrowserAppFetchError('PIN_INVALID', { cause: error, reason: 'not readable JSON' });
  }
  return validatePin(value);
}

const assetUrl = pin => `https://github.com/${pin.repository}/releases/download/${pin.tag}/${pin.asset}`;

// The main engine as the second source (services/update-source.js). Resolves false when there is none to ask.
function mainEngineArchive(sha256, file, options) {
  return require('./update-source').createUpdateSource({ db: require('../db') }).browserArchive(sha256, file, options);
}

// `root`: the data home. `request(url, { headers }) -> { status, headers, body }`: the HTTPS GET, which follows redirects itself (the default follows
// them only to GitHub's release hosts and honours the engine's proxy). `fromMain(sha256, file, { maxBytes }) -> boolean`: the main engine.
function createBrowserAppFetch({
  root = () => require('../lib/data-home').paths().root,
  fs = nodeFs,
  request = httpsRequest,
  fromMain = mainEngineArchive,
  now = Date.now,
  isAlive = pidAlive,
  log = line => console.warn(line),
} = {}) {
  const home = () => (typeof root === 'function' ? root() : root);
  const running = new Map(); // one archive or source job per key in this process
  const failures = new Map(); // sha256 -> { error, pauseMs, retryAt }

  const once = (key, run) => {
    if (!running.has(key)) running.set(key, run().finally(() => running.delete(key)));
    return running.get(key);
  };
  const lstat = file => { try { return fs.lstatSync(file); } catch { return null; } };
  const remove = file => fs.rmSync(file, { recursive: true, force: true });
  const makeDirs = (...dirs) => { for (const dir of dirs) fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE }); };

  // A temporary name ends in "-<pid>"; it is left over when that process is gone (or is this one, which runs one job per key).
  function removeLeftovers(dir, prefix) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (!name.startsWith(prefix)) continue;
      const pid = Number(name.slice(name.lastIndexOf('-') + 1));
      if (pid === process.pid || !isAlive(pid)) remove(path.join(dir, name));
    }
  }

  function sha256Of(file) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
    });
  }

  // Throws SIZE_MISMATCH or CHECKSUM_MISMATCH unless `file` is the pinned archive.
  async function check(file, pin) {
    const stat = lstat(file);
    if (!stat || !stat.isFile() || stat.size !== pin.size) throw new BrowserAppFetchError('SIZE_MISMATCH');
    if (await sha256Of(file) !== pin.sha256) throw new BrowserAppFetchError('CHECKSUM_MISMATCH');
  }

  async function fromGithub(pin, temp) {
    let answer;
    try { answer = await request(assetUrl(pin), { headers: { 'User-Agent': 't-agent-browser-app' } }); }
    catch (error) { throw wrap(error, 'DOWNLOAD_FAILED'); }
    if (answer.status !== 200) {
      answer.body.resume();
      throw new BrowserAppFetchError('DOWNLOAD_FAILED', { reason: `HTTP ${answer.status}` });
    }
    let size = 0;
    const limit = new Transform({
      transform(chunk, encoding, done) {
        size += chunk.length;
        if (size > pin.size) done(new BrowserAppFetchError('SIZE_MISMATCH'));
        else done(null, chunk);
      },
    });
    try { await pipeline(answer.body, limit, fs.createWriteStream(temp, { mode: FILE_MODE })); }
    catch (error) { throw wrap(error, 'DOWNLOAD_FAILED'); }
    await check(temp, pin);
  }

  // GitHub, then the main engine; either copy passes the same check before it takes the archive's name.
  async function download(pin, target) {
    const temp = `${target}.part-${process.pid}`;
    try {
      try {
        await fromGithub(pin, temp);
      } catch (failure) {
        remove(temp);
        log(`[browser-app-fetch] GitHub did not give ${pin.asset}: ${failure.code}${failure.reason ? ` (${failure.reason})` : ''}`);
        let given = false;
        try {
          given = await fromMain(pin.sha256, temp, { maxBytes: pin.size });
          if (given) await check(temp, pin);
        } catch (error) {
          given = false;
          log(`[browser-app-fetch] the main engine did not give ${pin.asset}: ${error.code || error.message}`);
        }
        if (!given) throw failure;
      }
      fs.renameSync(temp, target);
    } finally { remove(temp); }
  }

  // Resolves { file, sha256, size } once the pinned archive is in place. After a failure the same error is given again, without a download, until a
  // growing pause is over (`retry_at` on the error); `due` asks now.
  function ensureArchive(value, { due = false } = {}) {
    let pin;
    try { pin = validatePin(value); } catch (error) { return Promise.reject(error); }
    return once(`archive:${pin.sha256}`, async () => {
      const failed = failures.get(pin.sha256);
      try {
        const base = home();
        const target = archiveFile(base, pin.sha256);
        const done = { file: target, sha256: pin.sha256, size: pin.size };
        makeDirs(browserAppDir(base), archivesDir(base));
        if (lstat(target)) {
          try { await check(target, pin); failures.delete(pin.sha256); return done; }
          catch (error) { if (!(error instanceof BrowserAppFetchError)) throw error; remove(target); }
        }
        if (!due && failed && now() < failed.retryAt) throw failed.error;
        removeLeftovers(archivesDir(base), `${pin.sha256}.tar.gz.part-`);
        await download(pin, target);
        failures.delete(pin.sha256);
        return done;
      } catch (cause) {
        const error = wrap(cause, 'STORE_FAILED');
        if (!failed || error !== failed.error) {
          const pauseMs = failed ? Math.min(failed.pauseMs * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
          error.retry_at = now() + pauseMs;
          failures.set(pin.sha256, { error, pauseMs, retryAt: error.retry_at });
        }
        throw error;
      }
    });
  }

  // A source folder that was renamed into place is whole; anything else under its name is not used.
  const complete = dir => Boolean(lstat(dir)?.isDirectory()) && REQUIRED.every(name => lstat(path.join(dir, name))?.isFile());

  async function unpack(pin, file, staging) {
    const top = `t-browser-${pin.version}`;
    let entries;
    try {
      const tar = await promisify(zlib.gunzip)(fs.readFileSync(file), { maxOutputLength: MAX_TAR_BYTES });
      entries = readSourceTar(tar, top);
    } catch (error) { throw new BrowserAppFetchError('ARCHIVE_UNSAFE', { cause: error, reason: error.reason }); }
    const files = new Set(entries.filter(entry => entry.type === 'file').map(entry => entry.parts.join('/')));
    if (!REQUIRED.every(name => files.has(name))) throw new BrowserAppFetchError('SOURCE_INCOMPLETE');
    makeDirs(staging);
    try {
      for (const entry of entries) {
        const at = path.join(staging, ...entry.parts);
        if (entry.type === 'dir') { makeDirs(at); continue; }
        makeDirs(path.dirname(at));
        // `wx`: never over an entry written before (a repeated name, or two that differ only in case on this disk).
        fs.writeFileSync(at, entry.data, { flag: 'wx', mode: entry.executable ? 0o755 : 0o644 });
      }
    } catch (error) {
      if (['EEXIST', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw new BrowserAppFetchError('ARCHIVE_UNSAFE', { cause: error, reason: 'two entries with one name' });
      throw error;
    }
  }

  // Resolves { dir, version, sha256, source_hash }: `dir` holds package.json and main/index.js. `source_hash` is the pin's, not computed here.
  function ensureSource(value, options) {
    let pin;
    try { pin = validatePin(value); } catch (error) { return Promise.reject(error); }
    return once(`source:${sourceName(pin)}`, async () => {
      try {
        const base = home();
        const name = sourceName(pin);
        const dir = path.join(sourcesDir(base), name);
        const done = { dir, version: pin.version, sha256: pin.sha256, source_hash: pin.source_hash };
        if (complete(dir)) return done;
        const { file } = await ensureArchive(pin, options);
        makeDirs(browserAppDir(base), sourcesDir(base));
        removeLeftovers(sourcesDir(base), `.${name}.partial-`);
        const staging = path.join(sourcesDir(base), `.${name}.partial-${process.pid}`);
        try {
          await unpack(pin, file, staging);
          if (!complete(dir)) {
            remove(dir);
            try { fs.renameSync(staging, dir); } catch (error) { if (!complete(dir)) throw error; }
          }
        } finally { remove(staging); }
        return done;
      } catch (error) { throw wrap(error, 'STORE_FAILED'); }
    });
  }

  // Keeps the archives and source folders of `pins` (the current one and the one before) and removes everything else under browser-app/.
  // A link is removed as a link, never followed; a temporary name of a running process stays.
  function prune(pins) {
    const keep = (Array.isArray(pins) ? pins : [pins]).filter(Boolean).map(validatePin);
    try {
      const base = browserAppDir(home());
      if (!lstat(base)?.isDirectory()) return [];
      const wanted = { archives: new Set(keep.map(pin => `${pin.sha256}.tar.gz`)), src: new Set(keep.map(sourceName)) };
      const removed = [];
      const drop = relative => { remove(path.join(base, relative)); removed.push(relative); };
      const busy = name => {
        const found = /(?:\.part|\.partial)-(\d+)$/.exec(name);
        return Boolean(found) && isAlive(Number(found[1]));
      };
      for (const name of fs.readdirSync(base)) {
        if (!Object.hasOwn(wanted, name) || !lstat(path.join(base, name))?.isDirectory()) { drop(name); continue; }
        for (const child of fs.readdirSync(path.join(base, name))) if (!wanted[name].has(child) && !busy(child)) drop(`${name}/${child}`);
      }
      return removed.sort();
    } catch (error) { throw wrap(error, 'STORE_FAILED'); }
  }

  return { ensureArchive, ensureSource, prune };
}

// The one fetcher of this process on the data home: the rebuild and the main engine's route share its downloads and its pause after a failure.
let shared = null;
const sharedBrowserAppFetch = () => (shared ||= createBrowserAppFetch());

module.exports = { createBrowserAppFetch, sharedBrowserAppFetch, readPin, PIN_FILE, validatePin, assetUrl, BrowserAppFetchError, MAX_ARCHIVE_BYTES, RETRY_FIRST_MS, RETRY_MAX_MS };
