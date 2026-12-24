#!/usr/bin/env node
// Builds the phone's member of the private network from apps/mesh ("The phone as a member" in docs/design/private-network.md): tagent-mesh-tun, a static linux/arm64 program
// (CGO off) that the app starts as a process of its own, the same way as the VPN core (docs/design/android-vpn.md "The fd launcher"): on the tun descriptor of the private network's VPN,
// or without one beside the T-Agent VPN, as a member with its own network stack and a local proxy ("Together with the T-Agent VPN").
//   apps/android/app/src/main/jniLibs/arm64-v8a/libtagentmesh.so       the program (named lib*.so so that Android installs it executable into nativeLibraryDir)
//   apps/android/app/src/main/assets/licenses/wireguard-go-MIT.txt      the licence of the WireGuard module it contains
// Neither is committed. A build is cached in apps/android/.cache/ under the hash of its inputs (every file of apps/mesh except dist, the Go version, the flags). Run by Gradle
// before every build (apps/android/app/build.gradle.kts) and by hand: node scripts/android-app/build-mesh.js
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findGo } = require('./build-core');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = path.join(ROOT, 'apps', 'mesh');
const APP_DIR = path.join(ROOT, 'apps', 'android');
const PLACES = {
  source: SOURCE,
  lib: path.join(APP_DIR, 'app', 'src', 'main', 'jniLibs', 'arm64-v8a', 'libtagentmesh.so'),
  licenses: path.join(APP_DIR, 'app', 'src', 'main', 'assets', 'licenses'),
  cache: path.join(APP_DIR, '.cache'),
};
const ARGS = ['build', '-trimpath', '-buildvcs=false', '-ldflags', '-s -w -buildid=', '-o'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// Every source file (not the dist folder), sorted, as [relative path, bytes].
function sourceFiles(dir = SOURCE) {
  const out = [];
  const walk = sub => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(sub, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'dist') walk(rel); } else if (entry.isFile()) out.push([rel.split(path.sep).join('/'), fs.readFileSync(path.join(dir, rel))]);
    }
  };
  walk('');
  return out;
}

function inputHash(files) {
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify({ args: ARGS, goos: 'linux', goarch: 'arm64', pkg: './cmd/tagent-mesh-tun' }));
  for (const [name, bytes] of files) hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  return hash.digest('hex');
}

function buildMesh({ places = PLACES, go = findGo(), run = spawnSync, env = process.env, log = console.log } = {}) {
  const hash = inputHash(sourceFiles(places.source));
  const cached = path.join(places.cache, `tagent-mesh-tun-${hash.slice(0, 16)}`);
  if (!fs.existsSync(cached)) {
    if (!go) throw new Error('no Go 1.21 or newer found: install Go (for example into ~/.local/go) or set TAGENT_GO');
    fs.mkdirSync(places.cache, { recursive: true });
    const temp = `${cached}.tmp`;
    log('build-mesh: building tagent-mesh-tun for arm64');
    const result = run(go, [...ARGS, temp, './cmd/tagent-mesh-tun'], {
      cwd: places.source, env: { ...env, GOOS: 'linux', GOARCH: 'arm64', CGO_ENABLED: '0', GOTOOLCHAIN: 'local', GOFLAGS: '-mod=readonly' }, stdio: 'inherit', timeout: 30 * 60 * 1000,
    });
    if (result.error || result.status !== 0) {
      fs.rmSync(temp, { force: true });
      throw new Error(`go build failed${result.error ? `: ${result.error.message}` : ` (exit ${result.status})`}`);
    }
    const bytes = fs.readFileSync(temp);
    if (bytes.length < 1024 || bytes.readUInt32BE(0) !== 0x7f454c46) {
      fs.rmSync(temp, { force: true });
      throw new Error('the built program is not an ELF executable');
    }
    fs.renameSync(temp, cached);
  }
  const bytes = fs.readFileSync(cached);
  let current = null;
  try { current = sha256(fs.readFileSync(places.lib)); } catch { /* not there yet */ }
  if (current !== sha256(bytes)) {
    fs.mkdirSync(path.dirname(places.lib), { recursive: true });
    fs.writeFileSync(places.lib, bytes, { mode: 0o755 });
  }
  fs.mkdirSync(places.licenses, { recursive: true });
  fs.copyFileSync(path.join(places.source, 'LICENSE.wireguard'), path.join(places.licenses, 'wireguard-go-MIT.txt'));
  return { hash, sha256: sha256(bytes) };
}

module.exports = { buildMesh, sourceFiles, inputHash, PLACES, ARGS };

if (require.main === module) {
  try {
    const result = buildMesh();
    console.log(`build-mesh: tagent-mesh-tun in place (sha256 ${result.sha256.slice(0, 12)}...)`);
  } catch (error) {
    console.error(`build-mesh: ${error.message}`);
    process.exit(1);
  }
}
