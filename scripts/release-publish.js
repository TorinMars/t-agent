#!/usr/bin/env node
// The last step of a release, after the release commit is pushed (see "Releases and pushing" in AGENTS.md): an annotated tag vX.Y.Z on the
// release commit and a GitHub Release with the note of that version from "Recent versions" in DESIGN.md.
//
//   node scripts/release-publish.js                 tag the release commit of the current version, push the tag, create the GitHub Release
//   node scripts/release-publish.js --dry-run       print what it would do and change nothing
//   node scripts/release-publish.js --no-release    the tag only (no GitHub Release)
//   node scripts/release-publish.js --no-push       keep the tag local (also skips the GitHub Release, which needs the tag on the remote)
//   node scripts/release-publish.js --no-android    the GitHub Release without the Android app
//   node scripts/release-publish.js --backfill      tags for every earlier version that has none (no GitHub Releases), from the history of
//                                                   VERSION.json: the first commit of the main line that carries a version is its release commit
//
// It never moves or deletes a tag: a version that is tagged already is left as it is. The update check does not use tags or GitHub Releases
// (it reads VERSION.json on main); they are for people who read the history, and for the Android app: the Release of each version carries
// t-agent-<version>.apk and t-agent-<version>.json, which every engine of that version fetches to update the phones ("Updates" in
// docs/design/android-app.md).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const root = process.env.RELEASE_ROOT || path.resolve(__dirname, '..'); // the override is for the test
const VERSION = /^\d+\.\d+\.\d+$/;

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}
const tryGit = args => { try { return git(args); } catch { return null; } };

// The note of one version: its "> vX.Y.Z note" line in DESIGN.md, without the prefix. Empty when the version has no line.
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
  const design = fs.existsSync(path.join(root, 'DESIGN.md')) ? fs.readFileSync(path.join(root, 'DESIGN.md'), 'utf8') : '';
  const missing = releaseCommits(branch).filter(entry => !tagExists(`v${entry.version}`));
  if (!missing.length) { console.log('Every version has a tag already'); return; }
  if (dryRun) {
    console.log(`${missing.length} tags to create (dry run, nothing changed): v${missing[0].version} ... v${missing[missing.length - 1].version}`);
    return;
  }
  for (const entry of missing) createTag(entry, noteFor(entry.version, design));
  console.log(`Created ${missing.length} tags: v${missing[0].version} ... v${missing[missing.length - 1].version}`);
  if (!push) return;
  // In portions: one push with hundreds of refs is slow to report and hard to retry.
  for (let index = 0; index < missing.length; index += 100) {
    const names = missing.slice(index, index + 100).map(entry => `refs/tags/v${entry.version}`);
    git(['push', remote, ...names]);
  }
  console.log(`Pushed ${missing.length} tags to ${remote}`);
}

// The Android app of this version as two assets of its GitHub Release: built first (scripts/android-app/build.js) when apps/android/dist does not
// hold this version, then t-agent-<version>.apk and its description t-agent-<version>.json (the APK first, so an engine never finds a description
// without its file). Returns a line for the log; a failure is reported there and does not undo the release. Only T01 builds the phone apps (its
// key signs every version, so each one installs over the last).
function attachApp(tag, version, gh, assets) {
  const appDir = path.join(root, 'apps', 'android');
  if (!fs.existsSync(appDir)) return null;
  const names = { apk: `t-agent-${version}.apk`, meta: `t-agent-${version}.json` };
  if (assets.includes(names.apk) && assets.includes(names.meta)) return `The Android app ${version} is attached already`;
  const dist = path.join(appDir, 'dist');
  const read = () => { try { return JSON.parse(fs.readFileSync(path.join(dist, 't-agent.json'), 'utf8')); } catch { return null; } };
  let meta = read();
  if (!meta || meta.version !== version) {
    const builder = process.env.RELEASE_ANDROID_BUILD || path.join(root, 'scripts', 'android-app', 'build.js');
    const build = spawnSync(process.execPath, [builder], { cwd: root, stdio: ['ignore', process.stderr, 'inherit'] });
    meta = read();
    if (build.status !== 0 || !meta || meta.version !== version) return `The Android app was not attached: the build of ${version} failed`;
  }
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
function attachMapping(tag, version, gh, assets) {
  const name = `t-agent-${version}-mapping.txt.gz`;
  const file = path.join(root, 'apps', 'android', 'dist', 'mapping', name);
  if (assets.includes(name)) return `The mapping of ${version} is attached already`;
  if (!fs.existsSync(file)) return null;
  try { execFileSync(gh, ['release', 'upload', tag, file, '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return `The mapping of ${version} was not attached: the upload to ${tag} failed`; }
  return `Attached the mapping of ${version}`;
}

// The member helper of the private network (apps/mesh, "Distribution" in docs/design/private-network.md): tagent-mesh-darwin-arm64 and tagent-mesh-darwin-amd64 with a .sha256 file
// each, built first (scripts/mesh/build.js) when apps/mesh/dist/release lacks them. The engine fetches the file of its own version and checks the hash. The program first, its
// checksum last, so an engine never finds a checksum without its program.
function attachMesh(tag, gh, assets) {
  if (!fs.existsSync(path.join(root, 'apps', 'mesh'))) return null;
  const dir = path.join(root, 'apps', 'mesh', 'dist', 'release');
  const names = ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-amd64'];
  const files = [...names, ...names.map(name => `${name}.sha256`)];
  if (files.every(name => assets.includes(name))) return 'The private network helper is attached already';
  if (!files.every(name => fs.existsSync(path.join(dir, name)))) {
    const builder = process.env.RELEASE_MESH_BUILD || path.join(root, 'scripts', 'mesh', 'build.js');
    try { execFileSync(process.execPath, [builder], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return 'The private network helper was not attached: the build failed'; }
  }
  for (const name of files) {
    if (assets.includes(name)) continue;
    try { execFileSync(gh, ['release', 'upload', tag, path.join(dir, name), '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return `The private network helper was not attached: the upload of ${name} failed`; }
  }
  return 'Attached the private network helper (darwin arm64 and amd64)';
}

function attachAndroidApp(tag, version, gh) {
  if (!fs.existsSync(path.join(root, 'apps', 'android')) && !fs.existsSync(path.join(root, 'apps', 'mesh'))) return null;
  let assets;
  try {
    assets = JSON.parse(execFileSync(gh, ['release', 'view', tag, '--json', 'assets'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).assets.map(asset => asset.name);
  } catch { return `The Android app was not attached: the assets of ${tag} could not be read`; }
  const android = fs.existsSync(path.join(root, 'apps', 'android')) ? [attachApp(tag, version, gh, assets), attachMapping(tag, version, gh, assets)] : [];
  const lines = [...android, attachMesh(tag, gh, assets)].filter(Boolean);
  return lines.length ? lines.join('\n') : null;
}

function publish({ dryRun, push, release, android, branch, remote }) {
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
    const attached = android ? attachAndroidApp(tag, version, gh) : null;
    if (attached) console.log(attached);
  }
  console.log(`${tag} at ${entry.commit.slice(0, 8)}: ${steps.join(', ') || 'nothing to do'}`);
}

function main(argv) {
  const known = ['--dry-run', '--no-release', '--no-push', '--no-android', '--backfill'];
  const unknown = argv.find(arg => !known.includes(arg));
  if (unknown) throw new Error(`Unknown option ${unknown}. Usage: node scripts/release-publish.js [--dry-run] [--no-release] [--no-push] [--no-android] [--backfill]`);
  const options = {
    dryRun: argv.includes('--dry-run'),
    push: !argv.includes('--no-push'),
    release: !argv.includes('--no-release'),
    android: !argv.includes('--no-android'),
    branch: process.env.RELEASE_BRANCH || 'main',
    remote: process.env.RELEASE_REMOTE || 'origin',
  };
  if (argv.includes('--backfill')) backfill(options); else publish(options);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = { noteFor, attachAndroidApp };
