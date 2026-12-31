#!/usr/bin/env node
// Bumps the version in every place a release needs (see "Releases and pushing" in AGENTS.md):
// VERSION.json (app_version and published_at), package.json, and both version fields of package-lock.json.
// It also sets the product versions of VERSION.json: `android_version` (the Android app) and `mesh_version` (the private network helper) move to the new version
// only when the sources of that product (scripts/build-record.js) differ from the release of the version they have now; lib/product-version.js reads them.
//
//   node scripts/release.js patch                       2.84.21 -> 2.84.22
//   node scripts/release.js minor                       2.84.21 -> 2.85.0
//   node scripts/release.js 2.90.0 "Short note"         an exact version; the note is added to DESIGN.md as "> vX.Y.Z note"
//   node scripts/release.js patch --dry-run             prints the new version and changes nothing
//   node scripts/release.js patch --android --mesh      raise that product's version whatever its sources say (a new signing key, SDK or Go toolchain)
//
// DESIGN.md keeps the newest 20 notes; a new one moves the oldest to docs/versions-archive.md (lib/version-notes.js). The script then says so:
// the release commit includes that file too.
//
// It does not commit or push. The API, schema and remote-compatibility fields of VERSION.json are left alone.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { differsFrom } = require('./build-record');
const { androidVersion, meshVersion } = require('../lib/product-version');
const { ARCHIVE_FILE, appendVersionNote } = require('../lib/version-notes');

const root = process.env.RELEASE_ROOT || path.resolve(__dirname, '..'); // the override is for the test
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const write = (name, value) => fs.writeFileSync(path.join(root, name), `${JSON.stringify(value, null, 2)}\n`);

function nextVersion(current, bump) {
  const parts = current.split('.').map(Number);
  if (parts.length !== 3 || parts.some(part => !Number.isInteger(part))) throw new Error(`The current version is not X.Y.Z: ${current}`);
  if (bump === 'patch') return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  if (bump === 'minor') return `${parts[0]}.${parts[1] + 1}.0`;
  if (bump === 'major') return `${parts[0] + 1}.0.0`;
  if (/^\d+\.\d+\.\d+$/.test(bump)) return bump;
  throw new Error('Give patch, minor, major or an exact X.Y.Z version');
}

const PRODUCT_FIELDS = [
  { product: 'android', field: 'android_version', dir: 'apps/android', label: 'Android app', read: androidVersion },
  { product: 'mesh', field: 'mesh_version', dir: 'apps/mesh', label: 'Private network helper', read: meshVersion },
];

// The files of a product that are not as the release of `version` has them; `problem` says why that cannot be told (the product then counts as changed).
function changedSince(version, product) {
  try { execFileSync('git', ['rev-parse', '-q', '--verify', `refs/tags/v${version}^{commit}`], { cwd: root, stdio: 'ignore' }); }
  catch { return { problem: `there is no tag v${version}` }; }
  try { return { files: differsFrom(root, `v${version}`, product) }; } catch { return { problem: 'git could not compare the sources' }; }
}

// The product versions of the release `next`: [{ field, value, lines }] for the products this tree has, decided before anything is written.
function productVersions(info, next, forced) {
  return PRODUCT_FIELDS.filter(item => fs.existsSync(path.join(root, item.dir))).map(item => {
    const current = item.read(info);
    const { files, problem } = changedSince(current, item.product);
    const changed = forced.includes(item.product) || Boolean(problem) || files.length > 0;
    const lines = [changed ? `${item.label}: ${current} -> ${next}` : `${item.label}: unchanged since v${current}`];
    if (changed && forced.includes(item.product)) lines.push(`  raised by --${item.product}`);
    if (changed && problem) lines.push(`  counted as changed: ${problem}`);
    else if (changed && files.length) {
      lines.push(...files.slice(0, 10).map(file => `  ${file}`));
      if (files.length > 10) lines.push(`  and ${files.length - 10} more`);
    }
    return { field: item.field, value: changed ? next : current, lines };
  });
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const forced = PRODUCT_FIELDS.map(item => item.product).filter(product => argv.includes(`--${product}`));
  const options = ['--dry-run', ...PRODUCT_FIELDS.map(item => `--${item.product}`)];
  const [bump, note] = argv.filter(arg => !options.includes(arg));
  if (!bump) throw new Error('Usage: node scripts/release.js <patch|minor|major|X.Y.Z> ["note for DESIGN.md"] [--android] [--mesh] [--dry-run]');
  const info = read('VERSION.json');
  const pkg = read('package.json');
  const lock = read('package-lock.json');
  const current = info.app_version;
  if (pkg.version !== current || lock.version !== current || (lock.packages && lock.packages[''] && lock.packages[''].version !== current)) {
    throw new Error(`The version fields disagree (VERSION.json ${current}, package.json ${pkg.version}, package-lock.json ${lock.version}); fix them first`);
  }
  const next = nextVersion(current, bump);
  const products = productVersions(info, next, forced);
  const said = products.flatMap(item => item.lines);
  if (dryRun) { console.log([`${current} -> ${next} (dry run, nothing changed)`, ...said].join('\n')); return; }
  for (const item of products) info[item.field] = item.value;
  info.app_version = next;
  info.published_at = new Date().toISOString();
  pkg.version = next;
  lock.version = next;
  if (lock.packages && lock.packages['']) lock.packages[''].version = next;
  write('VERSION.json', info);
  write('package.json', pkg);
  write('package-lock.json', lock);
  // "Recent versions" is the last section of the DESIGN.md index (the topic files are in docs/design/), so a note is appended at the end.
  const moved = note ? appendVersionNote(root, next, note) : 0;
  console.log(`${current} -> ${next}`);
  if (moved) console.log(`Moved ${moved} older version note${moved === 1 ? '' : 's'} to ${ARCHIVE_FILE}: commit that file with the release`);
  for (const line of said) console.log(line);
}

try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
