const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const script = path.join(__dirname, '../scripts/install-claude-code.sh');
const run = args => spawnSync('bash', [script, ...args], { encoding: 'utf8', input: '' });

test('The install script has valid syntax and its help lists every option', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0);
  const result = run(['--help']);
  assert.equal(result.status, 0);
  for (const flag of ['--check', '--upgrade', '--no-modify-path', '--passphrase', '--skip']) assert.match(result.stdout, new RegExp(flag));
});

test('The install script rejects unknown options and unsupported --skip items', () => {
  assert.equal(run(['--bogus']).status, 2);
  assert.equal(run(['--skip', 'homebrew']).status, 2);
  assert.equal(run(['--skip', 'sync']).status, 2);
  assert.equal(run(['--skip', 'ta']).status, 2);
  assert.match(run(['--help']).stdout, /claude, ssh or pm2/);
});

test('In the install script a variable name must not be directly followed by a CJK character (under UTF-8 it would be read as part of the variable name)', () => {
  const source = require('node:fs').readFileSync(script, 'utf8');
  const offenders = source.split('\n').map((line, index) => [index + 1, line])
    .filter(([, line]) => /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7f]/.test(line));
  assert.deepEqual(offenders, []);
});

// ---- PM2 / Node.js install steps: use a local file:// fake mirror, no network ----
function pm2Sandbox({ wrongChecksum = false, withPm2 = false } = {}) {
  const fs = require('node:fs');
  const os = require('node:os');
  const crypto = require('node:crypto');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm2-install-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  const nodeOs = process.platform === 'darwin' ? 'darwin' : 'linux';
  const nodeArch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const name = `node-v24.9.9-${nodeOs}-${nodeArch}`;
  const pkg = path.join(root, 'pkg', name, 'bin');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'node'), '#!/bin/sh\necho v24.9.9\n', { mode: 0o755 });
  fs.writeFileSync(path.join(pkg, 'npm'), `#!/bin/sh
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$1 $2 $3" in
  "config get prefix") echo "$here"; exit 0 ;;
esac
prefix="$here"; [ "$3" = "--prefix" ] && prefix="$4"
mkdir -p "$prefix/bin" && printf '#!/bin/sh\\necho 7.0.0-fake\\n' > "$prefix/bin/pm2" && chmod +x "$prefix/bin/pm2"
`, { mode: 0o755 });
  const mirror = path.join(root, 'mirror/latest-v24.x');
  fs.mkdirSync(mirror, { recursive: true });
  const tarball = `${name}.tar.gz`;
  spawnSync('tar', ['-czf', path.join(mirror, tarball), '-C', path.join(root, 'pkg'), name]);
  const sum = wrongChecksum ? '0'.repeat(64) : crypto.createHash('sha256').update(fs.readFileSync(path.join(mirror, tarball))).digest('hex');
  fs.writeFileSync(path.join(mirror, 'SHASUMS256.txt'), `${sum}  ${tarball}\n`);
  if (withPm2) fs.writeFileSync(path.join(home, '.local/bin/pm2'), '#!/bin/sh\necho 6.0.0-existing\n', { mode: 0o755 });
  const run = extra => spawnSync('bash', [script, '--skip', 'claude', '--skip', 'ssh', ...extra], {
    encoding: 'utf8', input: '',
    env: { HOME: home, SHELL: '/bin/bash', PATH: `${home}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      T_AGENT_NODE_MIRROR: withPm2 ? 'file:///nonexistent' : `file://${path.join(root, 'mirror')}` },
  });
  return { root, home, run, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const systemHasNode = ['/usr/bin/node', '/bin/node', '/usr/sbin/node', '/sbin/node'].some(p => require('node:fs').existsSync(p));

test('Without Node.js the official package is downloaded into the user directory, its SHA-256 is verified, and then PM2 is installed', { skip: systemHasNode }, () => {
  const box = pm2Sandbox();
  try {
    const result = box.run([]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Node\.js installed: v24\.9\.9/);
    assert.match(result.stdout, /PM2\s+installed\s+pm2 7\.0\.0-fake/);
    const fs = require('node:fs');
    assert.ok(fs.existsSync(path.join(box.home, '.local/node/bin/node')));
    assert.ok(fs.existsSync(path.join(box.home, '.local/node/bin/pm2')));
    const rc = fs.readFileSync(path.join(box.home, process.platform === 'darwin' ? '.bash_profile' : '.bashrc'), 'utf8');
    assert.equal(rc.split('.local/node/bin').length - 1, 1, 'PATH is written only once');
    const again = box.run([]);
    assert.equal(again.status, 0);
    assert.doesNotMatch(again.stdout, /installing Node/);
    assert.match(again.stdout, /PM2\s+installed/);
  } finally { box.cleanup(); }
});

test('Installation is refused when the Node.js package checksum does not match', { skip: systemHasNode }, () => {
  const box = pm2Sandbox({ wrongChecksum: true });
  try {
    const result = box.run([]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /failed verification/);
    assert.match(result.stdout, /PM2\s+failed/);
    assert.ok(!require('node:fs').existsSync(path.join(box.home, '.local/node')));
  } finally { box.cleanup(); }
});

test('When PM2 is already installed nothing is downloaded; --skip pm2 and --check do not install', () => {
  const box = pm2Sandbox({ withPm2: true });
  try {
    const result = box.run([]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PM2\s+installed\s+pm2 6\.0\.0-existing/);
    assert.ok(!require('node:fs').existsSync(path.join(box.home, '.local/node')));
    assert.match(box.run(['--skip', 'pm2']).stdout, /PM2\s+skipped/);
  } finally { box.cleanup(); }
  if (!systemHasNode) {
    const bare = pm2Sandbox();
    try {
      const check = bare.run(['--check']);
      assert.equal(check.status, 0);
      assert.match(check.stdout, /PM2\s+not installed/);
      assert.ok(!require('node:fs').existsSync(path.join(bare.home, '.local/node')));
    } finally { bare.cleanup(); }
  }
});
