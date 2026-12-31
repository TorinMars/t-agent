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
// The app and the network helper have versions of their own (`android_version`, `mesh_version` of VERSION.json, else the release's; lib/product-version.js):
// a release that did not change one builds and uploads nothing of it, and only links the release that holds it. It stops when the sources of such a product
// differ from that version's (release it with `scripts/release.js --android` or `--mesh`), and repairs that release when its assets are missing.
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
const { androidVersion, meshVersion } = require('../lib/product-version');
const { compareSemver } = require('../lib/version-utils');

const root = process.env.RELEASE_ROOT || path.resolve(__dirname, '..'); // the override is for the test
const VERSION = /^\d+\.\d+\.\d+$/;
const MESH_NAMES = ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-amd64'];
const MESH_FILES = [...MESH_NAMES, ...MESH_NAMES.map(name => `${name}.sha256`)];
const APP_FILES = ['t-agent.apk', 't-agent.json'];
const LABELS = { android: 'Android app', mesh: 'private network helper' };
const appNames = version => ({ apk: `t-agent-${version}.apk`, meta: `t-agent-${version}.json`, mapping: `t-agent-${version}-mapping.txt.gz` });
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const hasApp = () => fs.existsSync(path.join(root, 'apps', 'android'));
const hasMesh = () => fs.existsSync(path.join(root, 'apps', 'mesh'));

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

// Builds the Android app of `version` (the one of VERSION.json) unless apps/android/dist already holds it, made from these sources. Returns why not, or null.
function buildApp(version) {
  if (!appStale(version)) return null;
  const builder = process.env.RELEASE_ANDROID_BUILD || path.join(root, 'scripts', 'android-app', 'build.js');
  const build = spawnSync(process.execPath, [builder], { cwd: root, stdio: ['ignore', process.stderr, 'inherit'] });
  if (build.status !== 0 || readAppMeta()?.version !== version) return `the build of ${version} failed`;
  const still = appStale(version);
  return still ? `after the build, ${still}` : null;
}

const metaBytes = (version, meta) => Buffer.from(`${JSON.stringify({ version, version_code: meta.version_code, built_at: meta.built_at, size: meta.size, sha256: meta.sha256 }, null, 2)}\n`);

// The APK in apps/android/dist with its t-agent.json, or why not.
function readApk() {
  const meta = readAppMeta();
  let bytes;
  try { bytes = fs.readFileSync(path.join(root, PRODUCTS.android.dist, 't-agent.apk')); } catch { return { problem: 'apps/android/dist/t-agent.apk is missing' }; }
  if (!meta || bytes.length !== meta.size || sha256(bytes) !== meta.sha256) return { problem: 'apps/android/dist/t-agent.apk does not match t-agent.json' };
  return { meta, bytes };
}

// The APK first, then its description, to the release `tag`. Returns why not, or null.
function uploadApp(tag, version, gh, { meta, bytes }) {
  const names = appNames(version);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-android-'));
  try {
    fs.writeFileSync(path.join(temp, names.apk), bytes);
    fs.writeFileSync(path.join(temp, names.meta), metaBytes(version, meta));
    for (const name of [names.apk, names.meta]) {
      execFileSync(gh, ['release', 'upload', tag, path.join(temp, name), '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    }
  } catch { return `the upload to ${tag} failed`; }
  finally { fs.rmSync(temp, { recursive: true, force: true }); }
  return null;
}

// The Android app of this version as two assets of its GitHub Release: built first (scripts/android-app/build.js) when apps/android/dist does not
// hold a build of this version made from these sources. The engines fetch them from there.
function attachApp(tag, version, gh, assets, commit) {
  if (!hasApp()) return null;
  const names = appNames(version);
  if (assets.includes(names.apk) && assets.includes(names.meta)) return `The Android app ${version} is attached already`;
  const moved = movedSources('android', commit);
  if (moved) return `The Android app was not attached: ${moved}. Run this again from a checkout of that commit`;
  const failed = buildApp(version);
  if (failed) return `The Android app was not attached: ${failed}`;
  const app = readApk();
  const problem = app.problem || uploadApp(tag, version, gh, app);
  return problem ? `The Android app was not attached: ${problem}` : `Attached the Android app ${version} (${app.meta.size} bytes)`;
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

// Builds the network helper unless apps/mesh/dist/release was made from these sources. Returns why not, or null.
function buildMesh() {
  if (!meshStale()) return null;
  const builder = process.env.RELEASE_MESH_BUILD || path.join(root, 'scripts', 'mesh', 'build.js');
  try { execFileSync(process.execPath, [builder], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return 'the build failed'; }
  const still = meshStale();
  return still ? `after the build, ${still}` : null;
}

// The programs first, their checksums last, so an engine never finds a checksum without its program. Returns why not, or null.
function uploadMesh(tag, gh) {
  const dir = path.join(root, PRODUCTS.mesh.dist);
  for (const name of MESH_FILES) {
    try { execFileSync(gh, ['release', 'upload', tag, path.join(dir, name), '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { return `the upload of ${name} failed`; }
  }
  return null;
}

// The member helper of the private network (apps/mesh, "Distribution" in docs/design/private-network.md): tagent-mesh-darwin-arm64 and tagent-mesh-darwin-amd64 with a .sha256 file
// each, built first (scripts/mesh/build.js) unless apps/mesh/dist/release was made from these sources. The engine fetches the file of the helper's version and checks the hash. All
// four are uploaded together, so a checksum is never of another build.
function attachMesh(tag, gh, assets, commit) {
  if (!hasMesh()) return null;
  if (MESH_FILES.every(name => assets.includes(name))) return 'The private network helper is attached already';
  const moved = movedSources('mesh', commit);
  if (moved) return `The private network helper was not attached: ${moved}. Run this again from a checkout of that commit`;
  const problem = buildMesh() || uploadMesh(tag, gh);
  return problem ? `The private network helper was not attached: ${problem}` : 'Attached the private network helper (darwin arm64 and amd64)';
}

// ---- A product whose version is older than the release: nothing changed in it, so it stays on the release of that version ----

// The commit of a version: its tag, else the release commit in the history. Null when neither is there.
function versionCommit(version) {
  if (tagExists(`v${version}`)) return `v${version}`;
  return releaseCommits('HEAD').find(item => item.version === version)?.commit || null;
}

// Stops the release when a product kept at an older version has other sources than that version: the engines would get an app or a helper without the change.
function guardUnchanged(product, version, release) {
  const label = LABELS[product];
  if (compareSemver(version, release) > 0) throw new Error(`VERSION.json names version ${version} of the ${label}, which is newer than the release ${release}`);
  const commit = versionCommit(version);
  let files;
  try { files = commit ? differsFrom(root, commit, product) : null; } catch { files = null; }
  const fix = `make a new release with node scripts/release.js patch --${product}`;
  if (!files) throw new Error(`The sources of the ${label} cannot be compared with v${version} (no tag and no commit of it): ${fix}`);
  if (!files.length) return;
  const list = `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  throw new Error(`The ${label} changed since v${version} (${list}), but VERSION.json still names ${version} for it: ${fix}`);
}

const ghText = (gh, args) => execFileSync(gh, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function downloadAsset(gh, tag, name) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-release-check-'));
  try {
    ghText(gh, ['release', 'download', tag, '--pattern', name, '--dir', temp]);
    return fs.readFileSync(path.join(temp, name));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

// What the GitHub Release of `version` holds, read only: { exists, url, assets, sums } (sums: the published description of the app, or the published .sha256 files
// of the helper, by name), or { unknown: why } when it cannot be read, so nothing is built or written over what may be there.
function surveyRelease(product, version, gh) {
  const tag = `v${version}`;
  let view;
  try { view = JSON.parse(ghText(gh, ['release', 'view', tag, '--json', 'assets,url'])); }
  catch (error) {
    if (/release not found/i.test(String(error.stderr || ''))) return { exists: false, url: null, assets: [], sums: {} };
    return { unknown: `the release ${tag} could not be read` };
  }
  const assets = (view.assets || []).map(asset => asset.name);
  const wanted = product === 'android' ? [appNames(version).meta] : MESH_NAMES.map(name => `${name}.sha256`);
  const sums = {};
  try {
    for (const name of wanted) if (assets.includes(name)) sums[name] = downloadAsset(gh, tag, name);
    if (product === 'android' && sums[appNames(version).meta]) JSON.parse(sums[appNames(version).meta].toString('utf8'));
  } catch { return { unknown: `the published checksums of ${tag} could not be read` }; }
  return { exists: true, url: view.url || null, assets, sums };
}

const requiredNames = (product, version) => (product === 'android' ? [appNames(version).apk, appNames(version).meta] : MESH_FILES);

// The build of an older version that is here, against what is published: { present, mismatch: why it is not the published one, stale: why it cannot be
// shown to be of these sources, assets: what may be stored for the linked engines }. A rebuild of one version has other bytes, so only the published
// checksums prove a file.
function localProduct(product, version, remote) {
  if (product === 'android') {
    const names = appNames(version);
    const published = remote.sums[names.meta];
    const meta = readAppMeta();
    if (meta?.version !== version || !fs.existsSync(path.join(root, PRODUCTS.android.dist, 't-agent.apk'))) return { present: false, assets: [] };
    const app = readApk();
    if (app.problem) return { present: true, mismatch: app.problem, assets: [] };
    if (published && JSON.parse(published.toString('utf8')).sha256 !== app.meta.sha256) return { present: true, mismatch: `the build of ${version} here is not the published one (SHA-256)`, assets: [] };
    const stale = published ? null : appStale(version);
    if (stale) return { present: true, stale, assets: [] };
    const mapping = path.join(root, PRODUCTS.android.dist, 'mapping', names.mapping);
    const mappingStale = fs.existsSync(mapping) ? staleReason(root, 'android', ['t-agent.apk', `mapping/${names.mapping}`]) : null;
    const assets = [{ name: names.apk, file: path.join(root, PRODUCTS.android.dist, 't-agent.apk') }, { name: names.meta, bytes: published || metaBytes(version, app.meta) }];
    if (fs.existsSync(mapping) && !mappingStale) assets.push({ name: names.mapping, file: mapping });
    return { present: true, mappingStale, assets };
  }
  const dir = path.join(root, PRODUCTS.mesh.dist);
  if (!MESH_FILES.every(name => fs.existsSync(path.join(dir, name)))) return { present: false, assets: [] };
  let proven = true;
  for (const name of MESH_NAMES) {
    const published = remote.sums[`${name}.sha256`];
    if (!published) { proven = false; continue; }
    if (published.toString('utf8').trim().split(/\s+/)[0].toLowerCase() !== sha256(fs.readFileSync(path.join(dir, name)))) {
      return { present: true, mismatch: `the helper ${version} built here is not the published one (SHA-256)`, assets: [] };
    }
  }
  const stale = proven ? null : meshStale();
  if (stale) return { present: true, stale, assets: [] };
  const assets = MESH_NAMES.flatMap(name => [{ name, file: path.join(dir, name) }, { name: `${name}.sha256`, ...(remote.sums[`${name}.sha256`] ? { bytes: remote.sums[`${name}.sha256`] } : { file: path.join(dir, `${name}.sha256`) }) }]);
  return { present: true, assets };
}

// What happens to a product of an older version: { complete, noteLine, needsBuild, remote, local }.
function planOlder(product, version, gh) {
  const remote = surveyRelease(product, version, gh);
  if (remote.unknown) return { product, version, remote, local: { present: false, assets: [] } };
  const complete = requiredNames(product, version).every(name => remote.assets.includes(name));
  const local = localProduct(product, version, remote);
  const label = product === 'android' ? 'Android app' : 'Private network helper';
  const noteLine = complete ? `${label}: v${version}, unchanged${remote.url ? ` (${remote.url})` : ''}` : null;
  return { product, version, remote, local, complete, noteLine, needsBuild: !complete && !local.mismatch && (!local.present || Boolean(local.stale)) };
}

// Why the mapping here cannot go to the release of an older version, or null: only one of the very build that is published reads its crashes right.
function mappingProblem(plan) {
  const { local, version } = plan;
  if (local.assets.some(asset => asset.name === appNames(version).mapping)) return null;
  return local.mismatch || local.stale || local.mappingStale || `no build of ${version} here to check it against`;
}

// The mapping of an older version that is missing on its release while there is one here.
const missingMapping = plan => plan.product === 'android' && plan.complete && !plan.remote.assets.includes(appNames(plan.version).mapping)
  && fs.existsSync(path.join(root, PRODUCTS.android.dist, 'mapping', appNames(plan.version).mapping));

// The release of the older version, made when it is not there (a failed upload, --no-android): its tag first.
// `made`: the releases made in this run (the app and the helper may share one).
function ensureRelease(plan, gh, { remote, made }) {
  const tag = `v${plan.version}`;
  if (plan.remote.exists || made.has(tag)) return;
  const note = noteFor(plan.version, readNoteLines(root).join('\n'));
  if (!tagExists(tag)) {
    const entry = releaseCommits('HEAD').find(item => item.version === plan.version);
    if (!entry) throw new Error(`no commit carries ${plan.version}`);
    createTag(entry, note);
  }
  git(['push', remote, `refs/tags/${tag}`]);
  execFileSync(gh, ['release', 'create', tag, '--verify-tag', '--latest=false', '--title', tag, '--notes', note || tag], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  made.add(tag);
}

// Does what a plan says. `write`: whether GitHub may be written to (not with --no-release or --no-push). Returns { lines, assets: what to store }.
function handleOlder(plan, gh, { write, remote, made }) {
  const { product, version } = plan;
  const tag = `v${version}`;
  const label = `The ${LABELS[product]}`;
  const lines = [];
  const storeNot = why => lines.push(`Not stored for the other engines: the ${LABELS[product]} ${version} (${why})`);
  if (plan.remote.unknown) {
    lines.push(`${label} ${version}: ${plan.remote.unknown}; nothing was built, uploaded or stored`);
    return { lines, assets: [] };
  }
  let local = plan.local;
  if (plan.complete) {
    lines.push(`${label} is unchanged since ${tag}`);
    if (local.mismatch) storeNot(local.mismatch);
    if (missingMapping(plan)) {
      const name = appNames(version).mapping;
      const why = mappingProblem(plan);
      if (why) lines.push(`The mapping of ${version} was not attached: ${why}`);
      else if (write) {
        try {
          execFileSync(gh, ['release', 'upload', tag, path.join(root, PRODUCTS.android.dist, 'mapping', name), '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
          lines.push(`Attached the mapping of ${version} to ${tag}`);
        } catch { lines.push(`The mapping of ${version} was not attached: the upload to ${tag} failed`); }
      }
    }
    return { lines, assets: local.assets };
  }
  if (!write) return { lines, assets: local.assets };
  if (plan.needsBuild) {
    const failed = product === 'android' ? buildApp(version) : buildMesh();
    if (failed) { lines.push(`${label} was not attached: ${failed}`); return { lines, assets: [] }; }
    local = localProduct(product, version, plan.remote);
  }
  const problem = local.mismatch || local.stale || (local.present ? null : `no build of ${version} here`);
  if (problem) { lines.push(`${label} was not attached to ${tag}: ${problem}`); return { lines, assets: [] }; }
  let failed;
  try {
    ensureRelease(plan, gh, { remote, made });
    failed = product === 'android' ? uploadApp(tag, version, gh, readApk()) : uploadMesh(tag, gh);
    // A mapping that is there already may be of the build the missing files came from: replaced with the one of this build.
    const mapping = local.assets.find(asset => asset.name === appNames(version).mapping);
    if (!failed && mapping) execFileSync(gh, ['release', 'upload', tag, mapping.file, '--clobber'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  } catch (error) { failed = String(error.message || 'failed').split('\n')[0]; }
  if (failed) { lines.push(`${label} was not attached to ${tag}: ${failed}`); return { lines, assets: [] }; }
  lines.push(`Attached the ${LABELS[product]} ${version} to ${tag}`);
  return { lines, assets: local.assets };
}

// What a plan would do, for --dry-run.
function olderPlanLine(plan) {
  const { product, version } = plan;
  const label = product === 'android' ? 'Android app' : 'Private network helper';
  if (plan.remote.unknown) return `${label}: would be left alone (${plan.remote.unknown})`;
  if (plan.complete) return `${label}: unchanged since v${version} (nothing built or uploaded)${missingMapping(plan) && !mappingProblem(plan) ? `; its mapping would be attached to v${version}` : ''}`;
  if (plan.local.mismatch) return `${label}: would not be attached to v${version} (${plan.local.mismatch})`;
  return plan.needsBuild
    ? `${label}: assets are missing on v${version}, would be built (${plan.local.stale || `no build of ${version} here`}) and uploaded there`
    : `${label}: assets are missing on v${version}, would be uploaded there from the build here`;
}

// The assets of this version that this tree holds, in the order to store them (a program or an app before the file that describes it):
// { assets: [{ name, file }] or [{ name, bytes }], skipped: [why a build that is here is left out] }. A build that is not of these sources is left out.
function releaseAssets(version, { android = true, mesh: helper = true, commit } = {}) {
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
  if (helper && MESH_FILES.every(name => fs.existsSync(path.join(mesh, name)))) {
    const stale = movedSources('mesh', commit) || meshStale();
    if (stale) skipped.push(`the private network helper (${stale})`);
    else for (const name of MESH_NAMES) assets.push({ name, file: path.join(mesh, name) }, { name: `${name}.sha256`, file: path.join(mesh, `${name}.sha256`) });
  }
  return { assets, skipped };
}

// What a release would do with the builds, for --dry-run: nothing is built or changed.
function buildPlan(version, commit, { android, mesh }) {
  const plan = (label, product, stale) => {
    const moved = movedSources(product, commit);
    if (moved) return `${label}: would not be attached (${moved})`;
    const reason = stale();
    return reason ? `${label}: would be built (${reason})` : `${label}: no rebuild (the build here was made from these sources)`;
  };
  const lines = [];
  if (android && hasApp()) lines.push(plan('Android app', 'android', () => appStale(version)));
  if (mesh && hasMesh()) lines.push(plan('Private network helper', 'mesh', meshStale));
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
async function storeAssets(version, { android, mesh, commit, older = [], env = process.env }) {
  let stored = 0;
  let total = 0;
  let note = null;
  // Nothing here may fail a release: the tag and the GitHub Release are done already.
  try {
    const current = releaseAssets(version, { android, mesh, commit });
    const assets = [...current.assets.map(asset => ({ ...asset, version })), ...older];
    const { skipped } = current;
    if (skipped.length) note = `Not stored for the other engines: ${skipped.join('; ')}`;
    total = assets.length;
    if (!total) return note;
    const relay = terminalRelay(env);
    if (!relay) return 'The assets were not stored for the other engines: this does not run inside a T-Agent terminal';
    for (const asset of assets) { await postAsset(relay, asset.version, asset, Number(env.RELEASE_STORE_TIMEOUT_MS) || STORE_TIMEOUT_MS); stored += 1; }
  } catch (error) {
    const reason = String(error.message || error.code || 'unknown error').split('\n')[0];
    return `The assets were not stored for the other engines (${stored} of ${total}): ${reason}`;
  }
  return [`Stored ${stored} release assets in this T-Agent for the linked engines`, note].filter(Boolean).join('\n');
}

function attachAndroidApp(tag, version, gh, commit, { android = true, mesh = true } = {}) {
  const app = android && hasApp();
  const helper = mesh && hasMesh();
  if (!app && !helper) return null;
  let assets;
  try {
    assets = JSON.parse(execFileSync(gh, ['release', 'view', tag, '--json', 'assets'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).assets.map(asset => asset.name);
  } catch { return `The Android app was not attached: the assets of ${tag} could not be read`; }
  const lines = [...(app ? [attachApp(tag, version, gh, assets, commit), attachMapping(tag, version, gh, assets, commit)] : []), helper ? attachMesh(tag, gh, assets, commit) : null].filter(Boolean);
  return lines.length ? lines.join('\n') : null;
}

async function publish({ dryRun, push, release, android, store, branch, remote }) {
  const info = JSON.parse(fs.readFileSync(path.join(root, 'VERSION.json'), 'utf8'));
  const version = info.app_version;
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
  // Per product: the release itself (`same`), or an older version that a release before holds (`older`). --no-android leaves the app out of both.
  const products = [
    ...(android && hasApp() ? [{ product: 'android', version: androidVersion(info) }] : []),
    ...(hasMesh() ? [{ product: 'mesh', version: meshVersion(info) }] : []),
  ];
  const older = products.filter(item => item.version !== version);
  for (const item of older) guardUnchanged(item.product, item.version, version);
  const same = { android: android && !older.some(item => item.product === 'android'), mesh: !older.some(item => item.product === 'mesh') };
  const gh = process.env.RELEASE_GH || 'gh';
  const note = noteFor(version, fs.existsSync(path.join(root, 'DESIGN.md')) ? fs.readFileSync(path.join(root, 'DESIGN.md'), 'utf8') : '');
  const steps = [];
  if (!tagExists(tag)) steps.push('tag');
  if (push) steps.push('push');
  if (push && release) steps.push('release');
  if (dryRun) {
    console.log(`${tag} at ${entry.commit.slice(0, 8)}: ${steps.join(', ') || 'nothing to do'} (dry run, nothing changed)${note ? `\n${note}` : ''}`);
    const plans = older.map(item => planOlder(item.product, item.version, gh));
    if (release) {
      for (const line of buildPlan(version, entry.commit, same)) console.log(line);
      for (const plan of plans) console.log(olderPlanLine(plan));
    }
    if (store) {
      const expected = [
        ...(same.android && hasApp() ? Object.values(appNames(version)) : []),
        ...(same.mesh && hasMesh() ? ['tagent-mesh-darwin-arm64', 'tagent-mesh-darwin-arm64.sha256', 'tagent-mesh-darwin-amd64', 'tagent-mesh-darwin-amd64.sha256'] : []),
        ...plans.flatMap(plan => plan.local.assets.map(asset => asset.name)),
      ];
      if (expected.length) console.log(`Would store in this T-Agent for the linked engines: ${expected.join(', ')}`);
    }
    return;
  }
  // Read before anything is written: the text of the release names the products that stay on an older one.
  const plans = (push && release) || store ? older.map(item => planOlder(item.product, item.version, gh)) : [];
  if (steps.includes('tag')) createTag(entry, note);
  if (push) git(['push', remote, `refs/tags/${tag}`]);
  const stored = [];
  if (push && release) {
    let exists = true;
    try { execFileSync(gh, ['release', 'view', tag], { cwd: root, stdio: 'ignore' }); } catch { exists = false; }
    if (exists) console.log(`The GitHub Release ${tag} exists already`);
    else {
      const text = [note || tag, plans.map(plan => plan.noteLine).filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
      execFileSync(gh, ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes', text], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    }
    const attached = attachAndroidApp(tag, version, gh, entry.commit, { android: same.android, mesh: same.mesh && android });
    if (attached) console.log(attached);
  }
  const made = new Set();
  for (const plan of plans) {
    const done = handleOlder(plan, gh, { write: push && release, remote, made });
    for (const line of done.lines) console.log(line);
    stored.push(...done.assets.map(asset => ({ ...asset, version: plan.version })));
  }
  console.log(`${tag} at ${entry.commit.slice(0, 8)}: ${steps.join(', ') || 'nothing to do'}`);
  if (store) {
    const said = await storeAssets(version, { android: same.android, mesh: same.mesh, commit: entry.commit, older: stored });
    if (said) console.log(said);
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
