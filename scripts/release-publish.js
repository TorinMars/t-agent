#!/usr/bin/env node
// The last step of a release, after the release commit is pushed (see "Releases and pushing" in AGENTS.md): an annotated tag vX.Y.Z on the
// release commit and a GitHub Release with the note of that version from "Recent versions" in DESIGN.md (--backfill also reads the older notes in
// docs/versions-archive.md).
//
//   node scripts/release-publish.js                 tag the release commit of the current version, push the tag, create the GitHub Release
//   node scripts/release-publish.js --dry-run       print what it would do (also whether the Android app and the network helper would be built) and change nothing
//   node scripts/release-publish.js --no-release    the tag only (no GitHub Release)
//   node scripts/release-publish.js --no-push       keep the tag local (also skips the GitHub Release, which needs the tag on the remote)
//   node scripts/release-publish.js --no-android    the GitHub Release without the Android app
//   node scripts/release-publish.js --no-store      do not hand the assets to the T-Agent this runs in
//   node scripts/release-publish.js --backfill      tags for every earlier version that has none (no GitHub Releases), from the history of
//                                                   VERSION.json: the first commit of the main line that carries a version is its release commit
//
// It never moves or deletes a tag: a version that is tagged already is left as it is. The update check does not use tags or GitHub Releases
// (it reads VERSION.json on main); they are for people who read the history, and for the Android app: the Release of each version carries
// t-agent-<version>.apk and t-agent-<version>.json, which every engine of that version fetches to update the phones ("Updates" in
// docs/design/android-app.md).
// A build that is here already is used only when its record says it was made from these sources, and only while those sources are the ones of the release commit
// (scripts/build-record.js).
// Run in a T-Agent terminal, it also hands the assets to that T-Agent's release store (routes/release-store.js), from where the engines linked to the main
// engine get them without GitHub ("The release store" in docs/design/update-check-and-versions.md).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { PRODUCTS, differsFrom, staleReason } = require('./build-record');
const { readNoteLines } = require('../lib/version-notes');

const root = process.env.RELEASE_ROOT || path.resolve(__dirname, '..'); // the override is for the test
const VERSION = /^\d+\.\d+\.\d+$/;
const MESH_NAMES = ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-amd64'];
const MESH_FILES = [...MESH_NAMES, ...MESH_NAMES.map(name => `${name}.sha256`)];
const APP_FILES = ['t-agent.apk', 't-agent.json'];

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}
const tryGit = args => { try { return git(args); } catch { return null; } };

// The note of one version: its "> vX.Y.Z note" line in the given text (DESIGN.md, or all the notes), without the prefix. Empty when the version has no line.
function noteFor(version, designText) {
  const prefix = `> v${version} `;
  const line = String(designText || '').split('\n').find(row => row.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : '';
}

function versionAt(commit) {
  const text = tryGit(['show', `${commit}:VERSION.json`]);
  if (!text) return null;
  try {
    const version = JSON.parse(text).app_version;
    return VERSION.test(version) ? version : null;
  } catch { return null; }
}

// Every version of the main line with its release commit (the first commit that carries it), oldest first.
function releaseCommits(branch) {
  const commits = git(['log', '--first-parent', '--reverse', '--format=%H %cI', branch, '--', 'VERSION.json']).split('\n').filter(Boolean);
  const seen = new Set();
  const list = [];
  for (const row of commits) {
    const [commit, date] = row.split(' ');
    const version = versionAt(commit);
    if (!version || seen.has(version)) continue;
    seen.add(version);
    list.push({ version, commit, date });
  }
  return list;
}

const tagExists = tag => tryGit(['rev-parse', '-q', '--verify', `refs/tags/${tag}`]) !== null;

function createTag({ version, commit, date }, note) {
  // The tag's date is the release commit's date, so tags made later still sort by release.
  const env = { ...process.env, GIT_COMMITTER_DATE: date || '' };
  if (!date) delete env.GIT_COMMITTER_DATE;
  git(['tag', '-a', `v${version}`, commit, '-m', note ? `v${version} ${note}` : `v${version}`], { env });
}

function backfill({ dryRun, push, branch, remote }) {
  const notes = readNoteLines(root).join('\n');
  const missing = releaseCommits(branch).filter(entry => !tagExists(`v${entry.version}`));
  if (!missing.length) { console.log('Every version has a tag already'); return; }
  if (dryRun) {
    console.log(`${missing.length} tags to create (dry run, nothing changed): v${missing[0].version} ... v${missing[missing.length - 1].version}`);
    return;
  }
  for (const entry of missing) createTag(entry, noteFor(entry.version, notes));
  console.log(`Created ${missing.length} tags: v${missing[0].version} ... v${missing[missing.length - 1].version}`);
  if (!push) return;
  // In portions: one push with hundreds of refs is slow to report and hard to retry.
  for (let index = 0; index < missing.length; index += 100) {
    const names = missing.slice(index, index + 100).map(entry => `refs/tags/v${entry.version}`);
    git(['push', remote, ...names]);
  }
  console.log(`Pushed ${missing.length} tags to ${remote}`);
}

// Why the sources here are not the ones of the release commit, or null. A build from them would not be that release's.
function movedSources(product, commit) {
  if (!commit) return null;
  const files = differsFrom(root, commit, product);
  if (!files.length) return null;
  return `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''} not as in the release commit ${commit.slice(0, 8)}`;
}

const readAppMeta = () => { try { return JSON.parse(fs.readFileSync(path.join(root, PRODUCTS.android.dist, 't-agent.json'), 'utf8')); } catch { return null; } };

// Why the Android build in apps/android/dist is not one of this version made from these sources, or null.
function appStale(version) {
  const meta = readAppMeta();
  if (!meta || meta.version !== version) return `no build of ${version} here`;
  return staleReason(root, 'android', APP_FILES);
}

const meshStale = () => staleReason(root, 'mesh', MESH_FILES);

// The Android app of this version as two assets of its GitHub Release: built first (scripts/android-app/build.js) when apps/android/dist does not
// hold a build of this version made from these sources. The engines of this version fetch them from there.
function attachApp(tag, version, gh, assets, commit) {
  const appDir = path.join(root, 'apps', 'android');
  if (!fs.existsSync(appDir)) return null;
  const names = { apk: `t-agent-${version}.apk`, meta: `t-agent-${version}.json` };
  if (assets.includes(names.apk) && assets.includes(names.meta)) return `The Android app ${version} is attached already`;
  const dist = path.join(appDir, 'dist');
  const moved = movedSources('android', commit);
  if (moved) return `The Android app was not attached: ${moved}. Run this again from a checkout of that commit`;
  if (appStale(version)) {
    const builder = process.env.RELEASE_ANDROID_BUILD || path.join(root, 'scripts', 'android-app', 'build.js');
    const build = spawnSync(process.execPath, [builder], { cwd: root, stdio: ['ignore', process.stderr, 'inherit'] });
    if (build.status !== 0 || readAppMeta()?.version !== version) return `The Android app was not attached: the build of ${version} failed`;
    const still = appStale(version);
    if (still) return `The Android app was not attached: after the build, ${still}`;
  }
  const meta = readAppMeta();
  let bytes;
  try { bytes = fs.readFileSync(path.join(dist, 't-agent.apk')); } catch { return 'The Android app was not attached: apps/android/dist/t-agent.apk is missing'; }
  if (bytes.length !== meta.size || crypto.createHash('sha256').update(bytes).digest('hex') !== meta.sha256) {
    return 'The Android app was not attached: apps/android/dist/t-agent.apk does not match t-agent.json';
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-android-'));
  try {
    fs.writeFileSync(path.join(temp, names.apk), bytes);
    fs.writeFileSync(path.join(temp, names.meta), `${JSON.stringify({ version, version_code: meta.version_code, built_at: meta.built_at, size: meta.size, sha256: meta.sha256 }, null, 2)}\n`);
    for (const name of [names.apk, names.meta]) {
      execFileSync(gh, ['release', 'upload', tag, path.join(temp, name), '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    }
  } catch { return `The Android app was not attached: the upload to ${tag} failed`; }
  finally { fs.rmSync(temp, { recursive: true, force: true }); }
  return `Attached the Android app ${version} (${meta.size} bytes)`;
}

// R8's mapping of a version (apps/android/dist/mapping/t-agent-<version>-mapping.txt.gz, kept by the build) as one more asset, t-agent-<version>-mapping.txt.gz,
// so that an engine can read a crash of that version back into the names of the source ("Retrace" in docs/design/android-crash-reports.md). Independent of the
// app's own two assets; nothing happens when the build did not keep a mapping of this version.
function attachMapping(tag, version, gh, assets, commit) {
  const name = `t-agent-${version}-mapping.txt.gz`;
  const file = path.join(root, 'apps', 'android', 'dist', 'mapping', name);
  if (assets.includes(name)) return `The mapping of ${version} is attached already`;
  if (!fs.existsSync(file)) return null;
  const stale = movedSources('android', commit) || staleReason(root, 'android', [`mapping/${name}`]);
  if (stale) return `The mapping of ${version} was not attached: ${stale}`;
  try { execFileSync(gh, ['release', 'upload', tag, file, '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return `The mapping of ${version} was not attached: the upload to ${tag} failed`; }
  return `Attached the mapping of ${version}`;
}

// The member helper of the private network (apps/mesh, "Distribution" in docs/design/private-network.md): tagent-mesh-darwin-arm64 and tagent-mesh-darwin-amd64 with a .sha256 file
// each, built first (scripts/mesh/build.js) unless apps/mesh/dist/release was made from these sources. The engine fetches the file of its own version and checks the hash. The
// programs first, their checksums last, so an engine never finds a checksum without its program; all four are uploaded together, so a checksum is never of another build.
function attachMesh(tag, gh, assets, commit) {
  if (!fs.existsSync(path.join(root, 'apps', 'mesh'))) return null;
  const dir = path.join(root, PRODUCTS.mesh.dist);
  if (MESH_FILES.every(name => assets.includes(name))) return 'The private network helper is attached already';
  const moved = movedSources('mesh', commit);
  if (moved) return `The private network helper was not attached: ${moved}. Run this again from a checkout of that commit`;
  if (meshStale()) {
    const builder = process.env.RELEASE_MESH_BUILD || path.join(root, 'scripts', 'mesh', 'build.js');
    try { execFileSync(process.execPath, [builder], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return 'The private network helper was not attached: the build failed'; }
    const still = meshStale();
    if (still) return `The private network helper was not attached: after the build, ${still}`;
  }
  for (const name of MESH_FILES) {
    try { execFileSync(gh, ['release', 'upload', tag, path.join(dir, name), '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return `The private network helper was not attached: the upload of ${name} failed`; }
  }
  return 'Attached the private network helper (darwin arm64 and amd64)';
}

// The assets of this version that this tree holds, in the order to store them (a program or an app before the file that describes it):
// { assets: [{ name, file }] or [{ name, bytes }], skipped: [why a build that is here is left out] }. A build that is not of these sources is left out.
function releaseAssets(version, { android = true, commit } = {}) {
  const assets = [];
  const skipped = [];
  const dist = path.join(root, PRODUCTS.android.dist);
  const meta = readAppMeta();
  const apk = path.join(dist, 't-agent.apk');
  if (android && meta?.version === version && fs.existsSync(apk)) {
    const stale = movedSources('android', commit) || appStale(version);
    const bytes = fs.readFileSync(apk);
    if (stale) skipped.push(`the Android app (${stale})`);
    else if (bytes.length === meta.size && crypto.createHash('sha256').update(bytes).digest('hex') === meta.sha256) {
      assets.push({ name: `t-agent-${version}.apk`, file: apk });
      assets.push({ name: `t-agent-${version}.json`, bytes: Buffer.from(`${JSON.stringify({ version, version_code: meta.version_code, built_at: meta.built_at, size: meta.size, sha256: meta.sha256 }, null, 2)}\n`) });
      const mapping = `t-agent-${version}-mapping.txt.gz`;
      if (fs.existsSync(path.join(dist, 'mapping', mapping)) && !staleReason(root, 'android', [`mapping/${mapping}`])) assets.push({ name: mapping, file: path.join(dist, 'mapping', mapping) });
    }
  }
  const mesh = path.join(root, PRODUCTS.mesh.dist);
  if (MESH_FILES.every(name => fs.existsSync(path.join(mesh, name)))) {
    const stale = movedSources('mesh', commit) || meshStale();
    if (stale) skipped.push(`the private network helper (${stale})`);
    else for (const name of MESH_NAMES) assets.push({ name, file: path.join(mesh, name) }, { name: `${name}.sha256`, file: path.join(mesh, `${name}.sha256`) });
  }
  return { assets, skipped };
}

// What a release would do with the builds, for --dry-run: nothing is built or changed.
function buildPlan(version, commit, { android }) {
  const plan = (label, product, stale) => {
    const moved = movedSources(product, commit);
    if (moved) return `${label}: would not be attached (${moved})`;
    const reason = stale();
    return reason ? `${label}: would be built (${reason})` : `${label}: no rebuild (the build here was made from these sources)`;
  };
  const lines = [];
  if (android && fs.existsSync(path.join(root, 'apps', 'android'))) lines.push(plan('Android app', 'android', () => appStale(version)));
  if (fs.existsSync(path.join(root, 'apps', 'mesh'))) lines.push(plan('Private network helper', 'mesh', meshStale));
  return lines;
}

// The T-Agent of the terminal this runs in (TA_HOOK_URL, TA_HOOK_TOKEN), or null.
function terminalRelay(env = process.env) {
  if (!env.TA_HOOK_URL || !env.TA_HOOK_TOKEN) return null;
  try {
    const url = new URL(env.TA_HOOK_URL);
    const task = url.searchParams.get('task');
    const terminal = url.searchParams.get('terminal');
    if (!['http:', 'https:'].includes(url.protocol) || !task || !terminal) return null;
    return { origin: url.origin, headers: { 'X-T-Agent-Task': task, 'X-T-Agent-Terminal': terminal, 'X-T-Agent-Token': env.TA_HOOK_TOKEN } };
  } catch { return null; }
}

const STORE_TIMEOUT_MS = 120_000; // without an answer or progress; RELEASE_STORE_TIMEOUT_MS is for the test

function postAsset(relay, version, asset, timeout) {
  const body = asset.bytes || fs.readFileSync(asset.file);
  const url = new URL(`/api/tcli/release/asset?${new URLSearchParams({ version, name: asset.name, tree: root })}`, relay.origin);
  const client = require(url.protocol === 'https:' ? 'node:https' : 'node:http');
  return new Promise((resolve, reject) => {
    const req = client.request(url, { method: 'POST', headers: { ...relay.headers, 'Content-Type': 'application/octet-stream', 'Content-Length': body.length }, timeout }, res => {
      const chunks = [];
      res.on('data', chunk => { if (chunks.length < 64) chunks.push(chunk); });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode === 200) { resolve(); return; }
        let code = `HTTP ${res.statusCode}`;
        try { code = JSON.parse(Buffer.concat(chunks).toString('utf8')).error || code; } catch { /* the status says it */ }
        // A T-Agent from before the store answers its login gate's 404.
        reject(new Error(res.statusCode === 404 ? 'this T-Agent has no release store yet: update it, then run this again' : code));
      });
    });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.end(body);
  });
}

// The last step: the assets into the release store of the T-Agent this runs in. Returns a line for the log (null: nothing to store). A failure is
// reported there and does not undo the release.
async function storeAssets(version, { android, commit, env = process.env }) {
  let stored = 0;
  let total = 0;
  let note = null;
  // Nothing here may fail a release: the tag and the GitHub Release are done already.
  try {
    const { assets, skipped } = releaseAssets(version, { android, commit });
    if (skipped.length) note = `Not stored for the other engines: ${skipped.join('; ')}`;
    total = assets.length;
    if (!total) return note;
    const relay = terminalRelay(env);
    if (!relay) return 'The assets were not stored for the other engines: this does not run inside a T-Agent terminal';
    for (const asset of assets) { await postAsset(relay, version, asset, Number(env.RELEASE_STORE_TIMEOUT_MS) || STORE_TIMEOUT_MS); stored += 1; }
  } catch (error) {
    const reason = String(error.message || error.code || 'unknown error').split('\n')[0];
    return `The assets were not stored for the other engines (${stored} of ${total}): ${reason}`;
  }
  return [`Stored ${stored} release assets in this T-Agent for the linked engines`, note].filter(Boolean).join('\n');
}

function attachAndroidApp(tag, version, gh, commit) {
  if (!fs.existsSync(path.join(root, 'apps', 'android')) && !fs.existsSync(path.join(root, 'apps', 'mesh'))) return null;
  let assets;
  try {
    assets = JSON.parse(execFileSync(gh, ['release', 'view', tag, '--json', 'assets'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).assets.map(asset => asset.name);
  } catch { return `The Android app was not attached: the assets of ${tag} could not be read`; }
  const android = fs.existsSync(path.join(root, 'apps', 'android')) ? [attachApp(tag, version, gh, assets, commit), attachMapping(tag, version, gh, assets, commit)] : [];
  const lines = [...android, attachMesh(tag, gh, assets, commit)].filter(Boolean);
  return lines.length ? lines.join('\n') : null;
}

async function publish({ dryRun, push, release, android, store, branch, remote }) {
  const version = JSON.parse(fs.readFileSync(path.join(root, 'VERSION.json'), 'utf8')).app_version;
  if (!VERSION.test(version)) throw new Error(`The version in VERSION.json is not X.Y.Z: ${version}`);
  const tag = `v${version}`;
  const head = git(['rev-parse', 'HEAD']);
  if (versionAt(head) !== version) throw new Error(`VERSION.json of the last commit is not ${version}: commit the release first`);
  // The release commit: the first commit of this branch that carries the version (HEAD itself right after a release).
  const entry = releaseCommits('HEAD').find(item => item.version === version);
  if (!entry) throw new Error(`No commit carries version ${version}`);
  if (push) {
    const remoteHead = tryGit(['rev-parse', '-q', '--verify', `refs/remotes/${remote}/${branch}`]);
    if (!remoteHead || tryGit(['merge-base', '--is-ancestor', entry.commit, remoteHead]) === null) {
      throw new Error(`The release commit ${entry.commit.slice(0, 8)} is not on ${remote}/${branch}: push the release first (and fetch)`);
    }
  }
  const note = noteFor(version, fs.existsSync(path.join(root, 'DESIGN.md')) ? fs.readFileSync(path.join(root, 'DESIGN.md'), 'utf8') : '');
  const steps = [];
  if (!tagExists(tag)) steps.push('tag');
  if (push) steps.push('push');
  if (push && release) steps.push('release');
  if (dryRun) {
    console.log(`${tag} at ${entry.commit.slice(0, 8)}: ${steps.join(', ') || 'nothing to do'} (dry run, nothing changed)${note ? `\n${note}` : ''}`);
    if (release) for (const line of buildPlan(version, entry.commit, { android })) console.log(line);
    if (store) {
      const expected = [
        ...(android && fs.existsSync(path.join(root, 'apps', 'android')) ? [`t-agent-${version}.apk`, `t-agent-${version}.json`, `t-agent-${version}-mapping.txt.gz`] : []),
        ...(fs.existsSync(path.join(root, 'apps', 'mesh')) ? ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-arm64.sha256', 'tagent-mesh-darwin-amd64', 'tagent-mesh-darwin-amd64.sha256'] : []),
      ];
      if (expected.length) console.log(`Would store in this T-Agent for the linked engines: ${expected.join(', ')}`);
    }
    return;
  }
  if (steps.includes('tag')) createTag(entry, note);
  if (push) git(['push', remote, `refs/tags/${tag}`]);
  if (push && release) {
    const gh = process.env.RELEASE_GH || 'gh';
    let exists = true;
    try { execFileSync(gh, ['release', 'view', tag], { cwd: root, stdio: 'ignore' }); } catch { exists = false; }
    if (exists) console.log(`The GitHub Release ${tag} exists already`);
    else execFileSync(gh, ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes', note || tag], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    const attached = android ? attachAndroidApp(tag, version, gh, entry.commit) : null;
    if (attached) console.log(attached);
  }
  console.log(`${tag} at ${entry.commit.slice(0, 8)}: ${steps.join(', ') || 'nothing to do'}`);
  if (store) {
    const stored = await storeAssets(version, { android, commit: entry.commit });
    if (stored) console.log(stored);
  }
}

async function main(argv) {
  const known = ['--dry-run', '--no-release', '--no-push', '--no-android', '--no-store', '--backfill'];
  const unknown = argv.find(arg => !known.includes(arg));
  if (unknown) throw new Error(`Unknown option ${unknown}. Usage: node scripts/release-publish.js [--dry-run] [--no-release] [--no-push] [--no-android] [--no-store] [--backfill]`);
  const options = {
    dryRun: argv.includes('--dry-run'),
    push: !argv.includes('--no-push'),
    release: !argv.includes('--no-release'),
    android: !argv.includes('--no-android'),
    store: !argv.includes('--no-store'),
    branch: process.env.RELEASE_BRANCH || 'main',
    remote: process.env.RELEASE_REMOTE || 'origin',
  };
  if (argv.includes('--backfill')) backfill(options); else await publish(options);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1); });
}

module.exports = { noteFor, attachAndroidApp, releaseAssets, storeAssets };
