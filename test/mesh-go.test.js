// The Go tests of the private network's member helper (apps/mesh, "The helper" in docs/design/private-network.md), with the race detector: configuration checks, the inbound forwarding
// to 127.0.0.1, the gateway, ping, the SOCKS5 and HTTP CONNECT proxy and the control socket, with two userspace stacks back to back over loopback UDP (no network). Then both release
// builds (darwin arm64 and amd64) must compile. An expensive test of scripts/test-manifest.js. Skipped where no Go 1.21 or newer is found or TA_SKIP_MESH_GO is set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findGo } = require('../scripts/android-app/build-core.js');

const go = process.env.TA_SKIP_MESH_GO ? null : findGo();
const skip = go ? false : 'no Go 1.21 or newer (or TA_SKIP_MESH_GO is set)';
const DIR = path.join(__dirname, '..', 'apps', 'mesh');
const goRun = (args, env, timeout) => spawnSync(go, args, { cwd: DIR, env: { ...process.env, GOTOOLCHAIN: 'local', ...env }, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });

test('go vet and go test -race pass for the member helper', { skip, timeout: 600000 }, () => {
  const vet = goRun(['vet', './...'], {}, 240000);
  assert.equal(vet.status, 0, `${vet.stdout}\n${vet.stderr}`);
  const run = goRun(['test', '-race', '-count=1', '-timeout', '240s', './...'], { CGO_ENABLED: '1' }, 480000);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});

test('the helper builds for macOS on both architectures', { skip, timeout: 600000 }, () => {
  for (const arch of ['arm64', 'amd64']) {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-mesh-')), 'tagent-mesh');
    try {
      const run = goRun(['build', '-trimpath', '-o', out, './cmd/tagent-mesh'], { GOOS: 'darwin', GOARCH: arch, CGO_ENABLED: '0' }, 480000);
      assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
      assert.ok(fs.statSync(out).size > 1_000_000);
    } finally { fs.rmSync(path.dirname(out), { recursive: true, force: true }); }
  }
});
