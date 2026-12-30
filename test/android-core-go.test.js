// The Go tests of the VPN core (apps/android/core, "The core" in docs/design/android-vpn.md), with the race detector: the reload of a running core (./reload), the capture (CA, filters, the
// HTTP/HTTPS/HTTP2 proxy, records, cURL, diagnostics, routing), the control socket, the UID client, the protect hook and the trust store (certs). Then a build for the phone (linux/arm64) proves that the
// program and its mihomo still compile together. An expensive test of scripts/test-manifest.js: it runs only when the core's source or the Go toolchain changed.
// Skipped where no Go 1.21 or newer is found (CI has none; the Android build machine has it) or when TA_SKIP_ANDROID_CORE is set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('../scripts/android-app/build-core.js');

const go = process.env.TA_SKIP_ANDROID_CORE ? null : core.findGo();
const skip = go ? false : 'no Go 1.21 or newer (or TA_SKIP_ANDROID_CORE is set)';
const info = core.readCore();

function goRun(args, extraEnv, timeout) {
  const env = { ...core.goEnv(info), ...extraEnv };
  return spawnSync(go, args, { cwd: core.CORE_DIR, env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
}

test('go test -race passes for the capture, the control socket, the UID client, the protect hook and the trust store', { skip, timeout: 540000 }, () => {
  // Tests run on this machine: its own OS and architecture, with cgo for the race detector.
  const run = goRun(['test', '-race', '-count=1', '-timeout', '240s', './capture', './control', './uid', './protect', './certs', './reload', './routes'], { GOOS: '', GOARCH: '', CGO_ENABLED: '1' }, 480000);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});

test('the linux-only tests of the trust store compile for the phone (they run where the tests run on linux)', { skip, timeout: 540000 }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-certs-')), 'certs.test');
  try {
    const run = goRun(['test', '-c', '-o', out, './certs'], {}, 480000);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});

test('the core builds for the phone (linux/arm64, static, with gvisor)', { skip, timeout: 540000 }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-core-')), 'core');
  try {
    const run = goRun(core.buildArgs(info, out), {}, 480000);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const head = fs.readFileSync(out).subarray(0, 20);
    assert.equal(head.readUInt32BE(0), 0x7f454c46, 'ELF');
    assert.equal(head.readUInt16LE(18), 183, 'EM_AARCH64');
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});
