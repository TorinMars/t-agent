'use strict';
// Where this engine gets its updates ("Updates from the main engine" in docs/design/update-check-and-versions.md): from GitHub, or from the main engine over
// the service link (Automatic: GitHub first, the main engine when GitHub cannot be read). The rule, the setting "Get updates from", and the asking engine's calls to the main engine (routes/update-source.js answers them).
// Loading this module opens nothing: the main engine is looked at only when a main engine is marked in the database that is given.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateVersionManifest } = require('../lib/version-utils');

const STATE_KEY = 'update_source_v1';
const MAIN_MARK_KEY = 'main_engine_v1'; // the mark of services/main-engine.js, read here so that an engine without a main loads none of it
const CAPABILITY = 'update:source';
const ROUTE = '/v1/update-source';
const SETTINGS = Object.freeze(['auto', 'main', 'github']);
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const INFO_TIMEOUT_MS = 8_000;
const VERSION_TIMEOUT_MS = 90_000; // the archive's checksum is made while the answer waits
const TRANSFER_IDLE_MS = 120_000;
const MAX_BUNDLE_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const INCOMING_REF = 'refs/t-agent/update-incoming';

const fault = (code, details) => Object.assign(new Error(code), details ? { details } : {});

// One streamed GET of the main engine, over https or the service link's tunnel. Resolves the response (any status); `timeoutMs` is an idle limit.
function openPeer(peer, pathname, { headers = {}, timeoutMs = TRANSFER_IDLE_MS } = {}) {
  const { TUNNEL_PROTOCOL, getHub } = require('../lib/service-link-tunnel');
  const target = new URL(pathname, `${peer.baseUrl}/`);
  const client = target.protocol === TUNNEL_PROTOCOL ? getHub() : target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(target, { method: 'GET', headers: { Accept: '*/*', ...headers, Authorization: `Bearer ${peer.token}` }, timeout: timeoutMs }, resolve);
    req.on('timeout', () => req.destroy(new Error('REMOTE_TIMEOUT')));
    req.on('error', reject);
    req.end();
  });
}

// The code of an error answer of the main engine ({ error }), or null.
function errorCodeOf(response) {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    response.on('data', chunk => { size += chunk.length; if (size <= 4096) chunks.push(chunk); });
    response.on('error', () => resolve(null));
    response.on('end', () => {
      try {
        const code = JSON.parse(Buffer.concat(chunks).toString('utf8')).error;
        resolve(/^[A-Z0-9_]{1,64}$/.test(code) ? code : null);
      } catch { resolve(null); }
    });
  });
}

// The GET of a file of the main engine into `file`, at most `maxBytes`. Resolves { size, sha256 }.
async function downloadFrom(peer, pathname, file, { maxBytes, open = openPeer } = {}) {
  let response;
  try { response = await open(peer, pathname); } catch (error) { throw fault('UPDATE_MAIN_UNREACHABLE', error.message); }
  if (response.statusCode !== 200) {
    const code = await errorCodeOf(response);
    throw fault(code === 'UPDATE_SOURCE_BUSY' ? 'UPDATE_MAIN_BUSY' : code === 'UPDATE_SOURCE_MOVED' ? 'UPDATE_MAIN_MOVED' : 'UPDATE_MAIN_FAILED', code || `HTTP ${response.statusCode}`);
  }
  const hash = crypto.createHash('sha256');
  let size = 0;
  const { Transform } = require('node:stream');
  const count = new Transform({
    transform(chunk, encoding, done) {
      size += chunk.length;
      if (size > maxBytes) { done(fault('UPDATE_MAIN_TOO_LARGE')); return; }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try { await require('node:stream/promises').pipeline(response, count, fs.createWriteStream(file, { mode: 0o600 })); }
  catch (error) { throw error.message === 'UPDATE_MAIN_TOO_LARGE' ? error : fault('UPDATE_MAIN_UNREACHABLE', error.message); }
  return { size, sha256: hash.digest('hex') };
}

function createUpdateSource(options = {}) {
  const {
    db,
    mainEngine = () => require('./main-engine').getMainEngine(),
    request = (...args) => require('./remote-client').request(...args),
    readInfo = peer => require('./remote-info').readRemoteInfo({ baseUrl: peer.baseUrl, token: peer.token, serverId: peer.remoteServerId }, { timeoutMs: INFO_TIMEOUT_MS }),
    open = openPeer,
  } = options;

  const parsed = row => {
    if (!row) return null;
    try { return JSON.parse(row.value); } catch { return null; }
  };
  const setting = () => { const value = parsed(db.prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY)); return value && SETTINGS.includes(value.source) ? value.source : 'auto'; };
  function setSetting(source) {
    if (!SETTINGS.includes(source)) throw Object.assign(new Error('VALIDATION_FAILED'), { statusCode: 400 });
    db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify({ source }));
    return source;
  }

  // The marked main engine when it is another engine: { main, engine }. Else { note: why there is none, engine }.
  function otherMain() {
    if (!parsed(db.prepare('SELECT value FROM system_state WHERE key = ?').get(MAIN_MARK_KEY))) return { note: 'NO_MAIN', engine: null };
    const main = mainEngine();
    const named = main.named();
    if (!named) return { note: 'NO_MAIN', engine: null };
    if (main.isMainSelf()) return { note: 'SELF', engine: named };
    return { main, engine: { instance_id: named.instance_id, name: named.name } };
  }
  const fromGithub = (chosen, note, engine) => ({ setting: chosen, source: 'github', note, error: null, engine, peer: null });

  // The main engine as the source, asked now: source `main` (with `error` when it cannot be used), or GitHub when it cannot serve updates.
  async function askMain(chosen, { main, engine }) {
    const fromMain = (error, peer = null) => ({ setting: chosen, source: 'main', note: null, error, engine, peer });
    const peer = main.peerFor(engine.instance_id);
    if (!peer) return fromMain('UPDATE_MAIN_NOT_LINKED');
    if (!peer.online) return fromMain('UPDATE_MAIN_UNREACHABLE');
    let info;
    try { info = await readInfo(peer); }
    catch (error) { return fromMain(error && error.statusCode === 401 ? 'UPDATE_MAIN_UNAUTHORIZED' : 'UPDATE_MAIN_UNREACHABLE'); }
    if (!info || (info.engine_id && info.engine_id !== engine.instance_id)) return fromMain('UPDATE_MAIN_UNREACHABLE');
    if (!Array.isArray(info.capabilities) || !info.capabilities.includes(CAPABILITY)) return fromGithub(chosen, 'MAIN_CANNOT_SERVE', engine);
    return fromMain(null, peer);
  }

  // { setting, source: 'main' | 'github', note, error, engine: { instance_id, name } | null, peer }
  //   The source a check starts with. `auto` is GitHub and asks nothing of the main engine (fallback() does, after GitHub could not be read).
  //   note: CHOSEN, NO_MAIN, SELF, MAIN_CANNOT_SERVE (setting `main` with an older main engine, or one whose install has no Git), GITHUB_UNREADABLE (fallback).
  //   error (setting `main` that cannot be used now): UPDATE_MAIN_NOT_LINKED, UPDATE_MAIN_UNREACHABLE, UPDATE_MAIN_UNAUTHORIZED. Nothing else is
  //   used in that case: the person is told.
  async function resolve() {
    const chosen = setting();
    if (chosen === 'github') return fromGithub(chosen, 'CHOSEN', null);
    const found = otherMain();
    if (found.note) return fromGithub(chosen, found.note, found.engine);
    if (chosen === 'auto') return fromGithub(chosen, null, found.engine);
    return askMain(chosen, found);
  }

  // Asked after GitHub could not be read: with the setting `auto`, the main engine when it can serve now (note GITHUB_UNREADABLE), else null.
  async function fallback() {
    const chosen = setting();
    if (chosen !== 'auto') return null;
    const found = otherMain();
    if (found.note) return null;
    const answer = await askMain(chosen, found);
    return answer.source === 'main' && !answer.error ? { ...answer, note: 'GITHUB_UNREADABLE' } : null;
  }

  // The newest version the main engine offers: { commit, branch, manifest, archive: { size, sha256 } | null }. `archive`: also its archive's checksum.
  async function version(from, { archive = false } = {}) {
    let answer;
    try { answer = await request(from.peer.baseUrl, `${ROUTE}/version${archive ? '?archive=1' : ''}`, from.peer.token, { timeoutMs: VERSION_TIMEOUT_MS }); }
    catch (error) {
      if (error && error.statusCode === 401) throw fault('UPDATE_MAIN_UNAUTHORIZED');
      if (error && error.statusCode) throw fault(error.message === 'UPDATE_SOURCE_OTHER_BRANCH' ? 'UPDATE_MAIN_OTHER_BRANCH' : error.message === 'UPDATE_SOURCE_BUSY' ? 'UPDATE_MAIN_BUSY' : 'UPDATE_MAIN_FAILED', error.message);
      throw fault('UPDATE_MAIN_UNREACHABLE', error && error.message);
    }
    // Only the marked main engine is accepted as a source.
    if (!answer || answer.instance_id !== from.engine.instance_id || !COMMIT.test(String(answer.commit || ''))) throw fault('UPDATE_MAIN_FAILED');
    let manifest;
    try { manifest = validateVersionManifest(answer.manifest); } catch { throw fault('UPDATE_MAIN_FAILED'); }
    const given = answer.archive && Number.isInteger(answer.archive.size) && SHA256.test(String(answer.archive.sha256 || '')) ? answer.archive : null;
    if (archive && !given) throw fault('UPDATE_MAIN_FAILED');
    return { commit: answer.commit, manifest, archive: given };
  }

  // Brings the announced commit of a Git install into refs/remotes/<remote>/<branch> from a bundle of the main engine. Nothing is changed unless the
  // bundle verifies, its tip is the announced commit, that commit holds the announced version, and it is a fast-forward of HEAD.
  // `git(args)` runs git in the install folder and resolves its output. Resolves the commit.
  async function fetchCommit(git, from, offered, { remote, branch }) {
    const { commit, manifest } = offered;
    const has = async object => { try { await git(['cat-file', '-e', `${object}^{commit}`]); return true; } catch { return false; } };
    const check = async () => {
      let found;
      try { found = validateVersionManifest(JSON.parse(await git(['show', `${commit}:VERSION.json`]))); }
      catch { throw fault('UPDATE_MAIN_VERSION_MISMATCH'); }
      if (found.app_version !== manifest.app_version) throw fault('UPDATE_MAIN_VERSION_MISMATCH');
      const head = String(await git(['rev-parse', 'HEAD'])).trim();
      let base = '';
      try { base = String(await git(['merge-base', head, commit])).trim(); } catch { /* unrelated histories */ }
      if (base !== head) throw fault('BRANCH_DIVERGED');
    };
    if (await has(commit)) await check();
    else {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-bundle-'));
      const bundle = path.join(folder, 'update.bundle');
      try {
        const head = String(await git(['rev-parse', 'HEAD'])).trim();
        await downloadFrom(from.peer, `${ROUTE}/bundle?commit=${commit}&base=${encodeURIComponent(head)}`, bundle, { maxBytes: MAX_BUNDLE_BYTES, open });
        let heads;
        try {
          await git(['bundle', 'verify', bundle]);
          heads = String(await git(['bundle', 'list-heads', bundle])).split('\n').filter(Boolean).map(line => line.trim().split(/\s+/));
        } catch { throw fault('UPDATE_MAIN_BUNDLE_INVALID'); }
        if (heads.length !== 1 || heads[0][0] !== commit || heads[0][1] !== `refs/heads/${branch}`) throw fault('UPDATE_MAIN_TIP_MISMATCH');
        try {
          try { await git(['fetch', '--no-tags', bundle, `+refs/heads/${branch}:${INCOMING_REF}`]); }
          catch { throw fault('UPDATE_MAIN_BUNDLE_INVALID'); }
          await check();
        } finally {
          try { await git(['update-ref', '-d', INCOMING_REF]); } catch { /* it was never made */ }
        }
      } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    }
    await git(['update-ref', `refs/remotes/${remote}/${branch}`, commit]);
    return commit;
  }

  // The source archive of the announced commit, for an install without Git, checked against the checksum of the version answer.
  async function downloadArchive(from, offered, file) {
    const got = await downloadFrom(from.peer, `${ROUTE}/archive?commit=${offered.commit}`, file, { maxBytes: MAX_ARCHIVE_BYTES, open });
    if (got.size !== offered.archive.size || got.sha256 !== offered.archive.sha256) throw fault('UPDATE_MAIN_ARCHIVE_CHECKSUM');
  }

  // The source archive of a pinned T-Agent Browser release, by its SHA-256, from the main engine into `file` ("The app's source from a pinned
  // t-browser release" in docs/design/browser-app-updates.md). Resolves false when there is no main engine to ask: none is marked, it cannot serve now,
  // or the setting is "GitHub". The caller checks size and SHA-256.
  async function browserArchive(sha256, file, { maxBytes }) {
    const chosen = setting();
    if (chosen === 'github' || !SHA256.test(String(sha256))) return false;
    const found = otherMain();
    if (found.note) return false;
    const from = await askMain(chosen, found);
    if (from.source !== 'main' || from.error) return false;
    await downloadFrom(from.peer, `${ROUTE}/browser-app/${sha256}`, file, { maxBytes, open });
    return true;
  }

  return { setting, setSetting, resolve, fallback, version, fetchCommit, downloadArchive, browserArchive };
}

// What the page and tcli are told about the rule (no address, no token).
const view = ({ setting, source, note, error, engine }) => ({ setting, source, note, error, engine_name: engine ? engine.name : null });

module.exports = { createUpdateSource, openPeer, downloadFrom, view, CAPABILITY, ROUTE, SETTINGS, STATE_KEY };
