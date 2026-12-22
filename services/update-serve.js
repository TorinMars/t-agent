'use strict';
// What the main engine gives the engines linked to it for their updates ("Updates from the main engine" in docs/design/update-check-and-versions.md): the
// version at its HEAD, a Git bundle or a source archive of that commit, made on demand in a temporary folder. routes/update-source.js is the only caller.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { validateVersionManifest } = require('../lib/version-utils');
const { fileSha256 } = require('./release-store');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const COMMIT = /^[0-9a-f]{40}$/;
const MAX_BUNDLE_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const GIT_TIMEOUT_MS = 90_000;
const MAX_JOBS = 3;

const fault = (code, statusCode) => Object.assign(new Error(code), { statusCode });

function createUpdateServe({ root = PROJECT_ROOT, branch = () => require('../config').gitBranch, maxJobs = MAX_JOBS, maxBundleBytes = MAX_BUNDLE_BYTES } = {}) {
  const git = args => new Promise((resolve, reject) => {
    execFile('git', args, { cwd: root, timeout: GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      // The output of git holds paths of this machine: it stays in the log.
      (error, stdout, stderr) => (error ? reject(Object.assign(fault('UPDATE_SOURCE_FAILED', 500), { details: String(stderr).slice(-500) })) : resolve(String(stdout).trim())));
  });
  const gitInstall = () => fs.existsSync(path.join(root, '.git'));

  // At most `maxJobs` requests make or send code and assets at one time. Returns the function that gives the place back.
  let jobs = 0;
  function acquire() {
    if (jobs >= maxJobs) throw fault('UPDATE_SOURCE_BUSY', 429);
    jobs += 1;
    let done = false;
    return () => { if (!done) { done = true; jobs -= 1; } };
  }

  async function head() {
    if (!gitInstall()) throw fault('UPDATE_SOURCE_UNAVAILABLE', 404);
    let current = '';
    try { current = await git(['symbolic-ref', '--short', 'HEAD']); } catch { /* a detached HEAD */ }
    // A checkout on another branch (work in progress) is never handed to the other engines.
    if (current !== branch()) throw fault('UPDATE_SOURCE_OTHER_BRANCH', 409);
    const commit = await git(['rev-parse', 'HEAD']);
    const manifest = validateVersionManifest(JSON.parse(await git(['show', `${commit}:VERSION.json`])));
    return { commit, branch: current, manifest };
  }

  // Runs `make(file)` in a folder of its own and resolves { file, size, cleanup }.
  async function temporary(name, maxBytes, make) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-source-'));
    const cleanup = () => fs.rmSync(folder, { recursive: true, force: true });
    try {
      const file = path.join(folder, name);
      await make(file);
      const { size } = fs.statSync(file);
      if (size > maxBytes) throw fault('UPDATE_SOURCE_TOO_LARGE', 413);
      return { file, size, cleanup };
    } catch (error) { cleanup(); throw error; }
  }

  async function atHead(commit) {
    if (!COMMIT.test(String(commit || ''))) throw fault('VALIDATION_FAILED', 400);
    const current = await head();
    if (current.commit !== commit) throw fault('UPDATE_SOURCE_MOVED', 409);
    return current;
  }

  // The bundle of the branch up to `commit`: from `base` (the asking engine's commit) when this engine has it in the history, else the whole branch.
  async function bundle(commit, base) {
    const current = await atHead(commit);
    let exclude = [];
    if (COMMIT.test(String(base || '')) && base !== commit) {
      try { if (await git(['merge-base', base, commit]) === base) exclude = [`^${base}`]; } catch { /* a commit this engine does not have */ }
    }
    return temporary('update.bundle', maxBundleBytes, file => git(['bundle', 'create', file, `refs/heads/${current.branch}`, ...exclude]));
  }

  // The layout of GitHub's archive: one root folder. The same commit gives the same bytes.
  async function archive(commit) {
    await atHead(commit);
    return temporary('update.tar.gz', MAX_ARCHIVE_BYTES, file => git(['archive', '--format=tar.gz', '--prefix=t-agent/', `--output=${file}`, commit]));
  }

  async function version({ withArchive = false } = {}) {
    const current = await head();
    if (!withArchive) return { ...current, archive: null };
    const made = await archive(current.commit);
    try { return { ...current, archive: { size: made.size, sha256: await fileSha256(made.file) } }; }
    finally { made.cleanup(); }
  }

  return { gitInstall, acquire, version, bundle, archive };
}

let shared = null;
const sharedUpdateServe = () => (shared ||= createUpdateServe());

module.exports = { createUpdateServe, sharedUpdateServe };
