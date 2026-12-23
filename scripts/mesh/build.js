#!/usr/bin/env node
// Builds the member helper of the private network from apps/mesh ("Distribution" in docs/design/private-network.md):
//   node scripts/mesh/build.js            tagent-mesh-darwin-arm64 and tagent-mesh-darwin-amd64 with a .sha256 file each, in apps/mesh/dist/release (what
//                                         scripts/release-publish.js attaches to the GitHub Release) with built-from.json, the record of the sources they were made
//                                         from (scripts/build-record.js), and tagent-mesh for this computer in apps/mesh/dist
//   node scripts/mesh/build.js --local    only tagent-mesh for this computer (what a development engine uses)
//   node scripts/mesh/build.js --go-version   prints the go command found (for the test manifest)
// Needs Go 1.21 or newer (TAGENT_GO, ~/.local/go/bin/go or go on the PATH). Static, CGO off, no symbols.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { findGo } = require('../android-app/build-core');
const { inputDigest, removeRecord, writeRecord } = require('../build-record');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'apps', 'mesh');
const DIST = path.join(DIR, 'dist');
const TARGETS = [['darwin', 'arm64', 'arm64'], ['darwin', 'amd64', 'amd64']];

function build(go, goos, goarch, output) {
  const run = spawnSync(go, ['build', '-trimpath', '-buildvcs=false', '-ldflags', '-s -w -buildid=', '-o', output, './cmd/tagent-mesh'], {
    cwd: DIR, encoding: 'utf8', env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0', GOTOOLCHAIN: 'local' }, timeout: 600000,
  });
  if (run.status !== 0) throw new Error(`go build ${goos}/${goarch} failed: ${run.stderr || run.error}`);
}

function main(argv) {
  const go = findGo();
  if (argv.includes('--go-version')) { if (!go) process.exit(1); console.log(spawnSync(go, ['version'], { encoding: 'utf8' }).stdout.trim()); return; }
  if (!go) throw new Error('No Go 1.21 or newer found (set TAGENT_GO)');
  fs.mkdirSync(DIST, { recursive: true });
  const hostArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const goos = process.platform === 'darwin' ? 'darwin' : process.platform;
  build(go, goos, hostArch, path.join(DIST, 'tagent-mesh'));
  console.log(`built ${path.relative(ROOT, path.join(DIST, 'tagent-mesh'))}`);
  if (argv.includes('--local')) return;
  const out = path.join(DIST, 'release');
  fs.mkdirSync(out, { recursive: true });
  const inputs = inputDigest(ROOT, 'mesh'); // before the build: a source changed while it runs makes the record stale
  removeRecord(ROOT, 'mesh');
  const made = [];
  for (const [os, arch, name] of TARGETS) {
    const file = path.join(out, `tagent-mesh-${os}-${name}`);
    build(go, os, arch, file);
    const sum = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    fs.writeFileSync(`${file}.sha256`, `${sum}  tagent-mesh-${os}-${name}\n`);
    console.log(`built ${path.relative(ROOT, file)} ${sum}`);
    made.push(path.basename(file), `${path.basename(file)}.sha256`);
  }
  if (!writeRecord(ROOT, 'mesh', inputs, made)) console.log('no record of the sources written (git could not list them): a release will build again');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}
module.exports = { TARGETS, DIST, DIR };
