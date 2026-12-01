#!/usr/bin/env node
// The last step of a release, after the release commit is pushed (see "Releases and pushing" in AGENTS.md): an annotated tag vX.Y.Z on the
// release commit and a GitHub Release with the note of that version from "Recent versions" in DESIGN.md.
//
//   node scripts/release-publish.js                 tag the release commit of the current version, push the tag, create the GitHub Release
//   node scripts/release-publish.js --dry-run       print what it would do and change nothing
//   node scripts/release-publish.js --no-release    the tag only (no GitHub Release)
//   node scripts/release-publish.js --no-push       keep the tag local (also skips the GitHub Release, which needs the tag on the remote)
//   node scripts/release-publish.js --backfill      tags for every earlier version that has none (no GitHub Releases), from the history of
//                                                   VERSION.json: the first commit of the main line that carries a version is its release commit
//
// It never moves or deletes a tag: a version that is tagged already is left as it is. The update check does not use tags or GitHub Releases
// (it reads VERSION.json on main); they are for people who read the history.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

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

function publish({ dryRun, push, release, branch, remote }) {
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
  }
  console.log(`${tag} at ${entry.commit.slice(0, 8)}: ${steps.join(', ') || 'nothing to do'}`);
}

function main(argv) {
  const known = ['--dry-run', '--no-release', '--no-push', '--backfill'];
  const unknown = argv.find(arg => !known.includes(arg));
  if (unknown) throw new Error(`Unknown option ${unknown}. Usage: node scripts/release-publish.js [--dry-run] [--no-release] [--no-push] [--backfill]`);
  const options = {
    dryRun: argv.includes('--dry-run'),
    push: !argv.includes('--no-push'),
    release: !argv.includes('--no-release'),
    branch: process.env.RELEASE_BRANCH || 'main',
    remote: process.env.RELEASE_REMOTE || 'origin',
  };
  if (argv.includes('--backfill')) backfill(options); else publish(options);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = { noteFor };
