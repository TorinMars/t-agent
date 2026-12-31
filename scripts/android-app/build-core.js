#!/usr/bin/env node
// Builds the VPN core of the Android app from its source in apps/android/core ("The core" in docs/design/android-vpn.md): tagent-core, which is mihomo
// (unmodified, a Go module pinned in go.mod) plus the HTTP/HTTPS capture. It is a linux/arm64 static program (CGO off) that Android runs as its own process.
//   apps/android/app/src/main/jniLibs/arm64-v8a/libtagentcore.so   the program (named lib*.so so that Android installs it executable into nativeLibraryDir)
//   apps/android/app/src/main/assets/licenses/tagent-core.json       what is bundled: name, versions, licence, the source addresses (Open source notices)
//   apps/android/app/src/main/assets/licenses/tagent-core-GPL-3.0.txt the licence text (apps/android/core/LICENSE)
// None of these is committed. A build is cached in apps/android/.cache/ under the hash of its inputs (every file of apps/android/core, the Go version, the flags),
// so an unchanged source is not built again. Run by Gradle before every build (apps/android/app/build.gradle.kts) and by hand:
//   node scripts/android-app/build-core.js [--go-version]
// It needs Go 1.21 or newer (TAGENT_GO, ~/.local/go/bin/go, or go on the PATH); the pinned toolchain of core.json is then used (GOTOOLCHAIN, which Go downloads
// once when the local Go differs). The module and build caches are GOMODCACHE / GOCACHE when set, else under ~/.local/gopath.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { androidVersion } = require('../../lib/product-version');

const ROOT = path.join(__dirname, '..', '..');
const APP_DIR = path.join(ROOT, 'apps', 'android');
const CORE_DIR = path.join(APP_DIR, 'core');
const LIB = path.join(APP_DIR, 'app', 'src', 'main', 'jniLibs', 'arm64-v8a', 'libtagentcore.so');
const LICENSES = path.join(APP_DIR, 'app', 'src', 'main', 'assets', 'licenses');
const CACHE = path.join(APP_DIR, '.cache');
const REPOSITORY = 'https://github.com/TorinMars/t-agent';

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function readCore(dir = CORE_DIR) {
  const core = JSON.parse(fs.readFileSync(path.join(dir, 'core.json'), 'utf8'));
  if (!/^go\d+\.\d+\.\d+$/.test(core.go || '')) throw new Error('core.json: go must be like go1.26.12');
  const mod = fs.readFileSync(path.join(dir, 'go.mod'), 'utf8');
  const match = /github\.com\/metacubex\/mihomo (v\d+\.\d+\.\d+)\b/.exec(mod);
  if (!match) throw new Error('go.mod does not pin github.com/metacubex/mihomo');
  if (/^replace\s+github\.com\/metacubex\/mihomo/m.test(mod)) throw new Error('go.mod must not replace mihomo: it is used unmodified');
  return { ...core, mihomo: match[1] };
}

// Every file of the source, sorted, as [relative path, bytes].
function sourceFiles(dir = CORE_DIR) {
  const out = [];
  const walk = sub => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(sub, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) out.push([rel.split(path.sep).join('/'), fs.readFileSync(path.join(dir, rel))]);
    }
  };
  walk('');
  return out;
}

function ldflags(core) {
  return `-s -w -buildid= -X main.Version=${core.version} -X github.com/metacubex/mihomo/constant.Version=${core.mihomo}`;
}

function buildArgs(core, output) {
  return ['build', '-tags', 'with_gvisor', '-trimpath', '-buildvcs=false', '-ldflags', ldflags(core), '-o', output, '.'];
}

function inputHash(core, files) {
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify({ go: core.go, args: buildArgs(core, 'out'), goos: 'linux', goarch: 'arm64' }));
  for (const [name, bytes] of files) hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  return hash.digest('hex');
}

// A go command of 1.21 or newer (GOTOOLCHAIN needs it), or null.
function findGo({ env = process.env, homedir = os.homedir() } = {}) {
  const candidates = [env.TAGENT_GO, path.join(homedir, '.local', 'go', 'bin', 'go'), 'go'].filter(Boolean);
  for (const candidate of candidates) {
    const run = spawnSync(candidate, ['version'], { encoding: 'utf8', timeout: 20000, env: { ...env, GOTOOLCHAIN: 'local' } });
    const match = /go(\d+)\.(\d+)/.exec(run.stdout || '');
    if (!run.error && match && (Number(match[1]) > 1 || Number(match[2]) >= 21)) return candidate;
  }
  return null;
}

function goEnv(core, { env = process.env, homedir = os.homedir() } = {}) {
  const base = path.join(homedir, '.local', 'gopath');
  return {
    ...env,
    GOOS: 'linux', GOARCH: 'arm64', CGO_ENABLED: '0',
    GOTOOLCHAIN: core.go,
    GOFLAGS: '-mod=readonly',
    GOPATH: env.GOPATH || base,
    GOMODCACHE: env.GOMODCACHE || path.join(env.GOPATH || base, 'pkg', 'mod'),
    GOCACHE: env.GOCACHE || path.join(base, 'cache'),
  };
}

// The app version this build belongs to (android_version of VERSION.json, else app_version): its release tag holds the exact source of the core.
function appVersion(places) {
  return androidVersion(JSON.parse(fs.readFileSync(path.join(places.root || ROOT, 'VERSION.json'), 'utf8')));
}

function writeNotice(core, places) {
  fs.mkdirSync(places.licenses, { recursive: true });
  fs.copyFileSync(path.join(places.core, 'LICENSE'), path.join(places.licenses, 'tagent-core-GPL-3.0.txt'));
  fs.writeFileSync(path.join(places.licenses, 'tagent-core.json'), `${JSON.stringify({
    name: 'tagent-core', version: core.version, license: 'GPL-3.0', mihomo: core.mihomo,
    source_url: `${REPOSITORY}/tree/v${appVersion(places)}/apps/android/core`,
    mihomo_source_url: `https://github.com/MetaCubeX/mihomo/tree/${core.mihomo}`,
    mihomo_source_archive_url: `https://github.com/MetaCubeX/mihomo/archive/refs/tags/${core.mihomo}.tar.gz`,
    modified: false,
  }, null, 2)}\n`);
}

const PLACES = { core: CORE_DIR, lib: LIB, licenses: LICENSES, cache: CACHE };

function buildCore({ places = PLACES, go = findGo(), run = spawnSync, env = process.env, log = console.log } = {}) {
  const core = readCore(places.core);
  const hash = inputHash(core, sourceFiles(places.core));
  const cached = path.join(places.cache, `tagent-core-${hash.slice(0, 16)}`);
  if (!fs.existsSync(cached)) {
    if (!go) throw new Error('no Go 1.21 or newer found: install Go (for example into ~/.local/go) or set TAGENT_GO');
    fs.mkdirSync(places.cache, { recursive: true });
    const temp = `${cached}.tmp`;
    log(`build-core: building tagent-core ${core.version} (mihomo ${core.mihomo}, ${core.go})`);
    const result = run(go, buildArgs(core, temp), { cwd: places.core, env: goEnv(core, { env }), stdio: 'inherit', timeout: 30 * 60 * 1000 });
    if (result.error || result.status !== 0) {
      fs.rmSync(temp, { force: true });
      throw new Error(`go build failed${result.error ? `: ${result.error.message}` : ` (exit ${result.status})`}`);
    }
    const bytes = fs.readFileSync(temp);
    if (bytes.length < 1024 || bytes.readUInt32BE(0) !== 0x7f454c46) {
      fs.rmSync(temp, { force: true });
      throw new Error('the built core is not an ELF executable');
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
  writeNotice(core, places);
  return { hash, sha256: sha256(bytes), core };
}

module.exports = { readCore, sourceFiles, inputHash, buildArgs, ldflags, findGo, goEnv, buildCore, PLACES, LIB, CORE_DIR, REPOSITORY };

if (require.main === module) {
  if (process.argv.includes('--go-version')) {
    // The toolchain of the expensive test (scripts/test-manifest.js): the Go that a build would use, or none.
    const go = findGo();
    console.log(go ? spawnSync(go, ['version'], { encoding: 'utf8', env: { ...process.env, GOTOOLCHAIN: 'local' } }).stdout.trim() : 'no go');
    process.exit(0);
  }
  try {
    const result = buildCore();
    console.log(`build-core: tagent-core ${result.core.version} in place (sha256 ${result.sha256.slice(0, 12)}...)`);
  } catch (error) {
    console.error(`build-core: ${error.message}`);
    process.exit(1);
  }
}
