'use strict';
// What a build that a release attaches was made from ("Distribution" in docs/design/private-network.md, "Updates" in docs/design/android-app.md). A build script writes
// built-from.json beside its products: { inputs: <SHA-256 of every source file the build reads>, outputs: { <product>: <SHA-256> } }. scripts/release-publish.js attaches
// or stores a product only when this record matches the sources in the working tree and the products themselves, so an old build is never released as a new one.
// The source files are the ones git knows or would add under the listed paths (ignored build products and caches are left out), and never anything in a dist folder.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const RECORD = 'built-from.json';
const PRODUCTS = {
  mesh: { dist: 'apps/mesh/dist/release', inputs: ['apps/mesh', 'scripts/mesh/build.js'] },
  // The APK holds the private network's phone member, so apps/mesh is one of its sources, and the keyboard's pins and patches in apps/input-shared are too. The version of VERSION.json is compared with t-agent.json instead.
  android: { dist: 'apps/android/dist', inputs: ['apps/android', 'apps/mesh', 'apps/input-shared', 'scripts/android-app'] },
};

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const isSource = name => name && !name.split('/').includes('dist');
const gitList = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(isSource);

// The digest of the sources of a product in the working tree of `root`, or null when git cannot list them (not a checkout).
function inputDigest(root, product) {
  let names;
  try { names = gitList(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...PRODUCTS[product].inputs]); } catch { return null; }
  const hash = crypto.createHash('sha256');
  for (const name of [...new Set(names)].sort()) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(root, name)); } catch { continue; } // deleted but still in the index: its missing name changes the digest
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest('hex');
}

// The source files of a product that are not as `commit` has them (changed, added or deleted).
function differsFrom(root, commit, product) {
  const paths = PRODUCTS[product].inputs;
  const changed = gitList(root, ['diff', '--name-only', '--no-renames', '-z', commit, '--', ...paths]);
  const added = gitList(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...paths]);
  return [...new Set([...changed, ...added])].sort();
}

const recordFile = (root, product) => path.join(root, PRODUCTS[product].dist, RECORD);
const removeRecord = (root, product) => fs.rmSync(recordFile(root, product), { force: true });

// `inputs`: the digest taken before the build started (null: write nothing). `outputs`: product names relative to the dist folder.
function writeRecord(root, product, inputs, outputs) {
  if (!inputs) return false;
  const dist = path.join(root, PRODUCTS[product].dist);
  const sums = Object.fromEntries(outputs.map(name => [name, sha256(fs.readFileSync(path.join(dist, name)))]));
  fs.writeFileSync(recordFile(root, product), `${JSON.stringify({ inputs, outputs: sums }, null, 2)}\n`);
  return true;
}

// Why the build of a product cannot be used as it is, or null when every name in `outputs` was built from the sources in the working tree.
function staleReason(root, product, outputs) {
  const dist = path.join(root, PRODUCTS[product].dist);
  let record;
  try { record = JSON.parse(fs.readFileSync(recordFile(root, product), 'utf8')); } catch { return 'no record of what the build here was made from'; }
  if (!record || !record.inputs || record.inputs !== inputDigest(root, product)) return 'the sources changed since the build here was made';
  for (const name of outputs) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(dist, name)); } catch { return `${name} is missing`; }
    if (!record.outputs || record.outputs[name] !== sha256(bytes)) return `${name} is not the file of the recorded build`;
  }
  return null;
}

module.exports = { PRODUCTS, RECORD, inputDigest, differsFrom, removeRecord, writeRecord, staleReason };
