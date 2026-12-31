// The build of the VPN core (scripts/android-app/build-core.js, "The core" in docs/design/android-vpn.md): the source pins mihomo without replacing it,
// a build is cached under the hash of its inputs, the program and its licence notice are put in place, a failed or wrong build leaves nothing, and the APK check
// finds a core that is missing or was changed by packaging. `go` is a stub here; the real Go build and tests are test/android-core-go.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('../scripts/android-app/build-core.js');
const build = require('../scripts/android-app/build.js');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function scene() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-core-'));
  const src = path.join(dir, 'core');
  fs.mkdirSync(path.join(src, 'capture'), { recursive: true });
  fs.writeFileSync(path.join(src, 'core.json'), JSON.stringify({ version: '9.9.9', go: 'go1.26.12' }));
  fs.writeFileSync(path.join(src, 'go.mod'), 'module tagent-core\n\ngo 1.26\n\nrequire (\n\tgithub.com/metacubex/mihomo v1.19.34\n)\n');
  fs.writeFileSync(path.join(src, 'main.go'), 'package main\n');
  fs.writeFileSync(path.join(src, 'capture', 'a.go'), 'package capture\n');
  fs.writeFileSync(path.join(src, 'LICENSE'), 'GNU GENERAL PUBLIC LICENSE\n');
  fs.writeFileSync(path.join(dir, 'VERSION.json'), JSON.stringify({ app_version: '3.1.4' }));
  const places = { root: dir, core: src, lib: path.join(dir, 'jni', 'libtagentcore.so'), licenses: path.join(dir, 'licenses'), cache: path.join(dir, 'cache') };
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), crypto.randomBytes(4096)]);
  const runs = [];
  let output = elf;
  const run = (go, args, options) => {
    runs.push({ go, args, env: options.env, cwd: options.cwd });
    const out = args[args.indexOf('-o') + 1];
    if (output) fs.writeFileSync(out, output);
    return { status: output ? 0 : 1 };
  };
  return { dir, src, places, elf, runs, run, setOutput: value => { output = value; }, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the repository source pins mihomo, does not replace it, and names its Go toolchain', () => {
  const info = core.readCore();
  assert.match(info.mihomo, /^v\d+\.\d+\.\d+$/);
  assert.match(info.go, /^go\d+\.\d+\.\d+$/);
  const mod = fs.readFileSync(path.join(core.CORE_DIR, 'go.mod'), 'utf8');
  assert.doesNotMatch(mod, /^replace\s/m, 'no module is replaced');
  for (const file of ['LICENSE', 'NOTICE', 'go.sum']) assert.ok(fs.existsSync(path.join(core.CORE_DIR, file)), file);
  assert.match(fs.readFileSync(path.join(core.CORE_DIR, 'LICENSE'), 'utf8'), /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
});

test('a replaced mihomo or a bad toolchain name is refused', () => {
  const s = scene();
  try {
    fs.appendFileSync(path.join(s.src, 'go.mod'), '\nreplace github.com/metacubex/mihomo => ../mine\n');
    assert.throws(() => core.readCore(s.src), /must not replace mihomo/);
    fs.writeFileSync(path.join(s.src, 'go.mod'), 'module x\n');
    assert.throws(() => core.readCore(s.src), /does not pin/);
    fs.writeFileSync(path.join(s.src, 'core.json'), JSON.stringify({ version: '1', go: 'latest' }));
    assert.throws(() => core.readCore(s.src), /go must be/);
  } finally { s.done(); }
});

test('a build is static linux/arm64 with the versions stamped, put in place with its notice, and cached', () => {
  const s = scene();
  try {
    const first = core.buildCore({ places: s.places, go: '/x/go', run: s.run, env: { HOME: s.dir }, log: () => {} });
    assert.equal(s.runs.length, 1);
    const { args, env, cwd } = s.runs[0];
    assert.equal(cwd, s.src);
    assert.equal(env.GOOS, 'linux');
    assert.equal(env.GOARCH, 'arm64');
    assert.equal(env.CGO_ENABLED, '0');
    assert.equal(env.GOTOOLCHAIN, 'go1.26.12');
    assert.deepEqual(args.slice(0, 3), ['build', '-tags', 'with_gvisor']);
    assert.ok(args.includes('-trimpath'));
    const flags = args[args.indexOf('-ldflags') + 1];
    assert.match(flags, /-X main\.Version=9\.9\.9/);
    assert.match(flags, /-X github\.com\/metacubex\/mihomo\/constant\.Version=v1\.19\.34/);
    assert.deepEqual(fs.readFileSync(s.places.lib), s.elf);
    assert.equal(fs.statSync(s.places.lib).mode & 0o111, 0o111, 'executable');
    assert.equal(first.sha256, sha(s.elf));
    const notice = JSON.parse(fs.readFileSync(path.join(s.places.licenses, 'tagent-core.json'), 'utf8'));
    assert.equal(notice.license, 'GPL-3.0');
    assert.equal(notice.mihomo, 'v1.19.34');
    assert.equal(notice.source_url, 'https://github.com/TorinMars/t-agent/tree/v3.1.4/apps/android/core');
    assert.equal(notice.mihomo_source_url, 'https://github.com/MetaCubeX/mihomo/tree/v1.19.34');
    assert.equal(notice.modified, false);
    assert.equal(fs.readFileSync(path.join(s.places.licenses, 'tagent-core-GPL-3.0.txt'), 'utf8'), 'GNU GENERAL PUBLIC LICENSE\n');
    // Unchanged source: the cache is used, Go is not run (not even needed).
    fs.rmSync(s.places.lib);
    core.buildCore({ places: s.places, go: null, run: s.run, env: { HOME: s.dir }, log: () => {} });
    assert.equal(s.runs.length, 1);
    assert.deepEqual(fs.readFileSync(s.places.lib), s.elf);
    // android_version names the release tag that holds the source: the app may be older than the engine.
    fs.writeFileSync(path.join(s.dir, 'VERSION.json'), JSON.stringify({ app_version: '3.1.4', android_version: '3.0.9' }));
    core.buildCore({ places: s.places, go: null, run: s.run, env: { HOME: s.dir }, log: () => {} });
    assert.match(JSON.parse(fs.readFileSync(path.join(s.places.licenses, 'tagent-core.json'), 'utf8')).source_url, /\/tree\/v3\.0\.9\/apps\/android\/core$/);
    // A changed source file is a new build.
    fs.appendFileSync(path.join(s.src, 'capture', 'a.go'), '// changed\n');
    core.buildCore({ places: s.places, go: '/x/go', run: s.run, env: { HOME: s.dir }, log: () => {} });
    assert.equal(s.runs.length, 2);
  } finally { s.done(); }
});

test('a failed build, a build that is not an executable, or no Go leaves nothing in place', () => {
  for (const [name, setup, pattern] of [
    ['go fails', s => s.setOutput(null), /go build failed/],
    ['not ELF', s => s.setOutput(Buffer.alloc(4096, 1)), /not an ELF/],
    ['no Go', () => {}, /no Go 1\.21 or newer/],
  ]) {
    const s = scene();
    try {
      setup(s);
      assert.throws(() => core.buildCore({ places: s.places, go: name === 'no Go' ? null : '/x/go', run: s.run, env: { HOME: s.dir }, log: () => {} }), pattern, name);
      assert.equal(fs.existsSync(s.places.lib), false, name);
      assert.deepEqual(fs.existsSync(s.places.cache) ? fs.readdirSync(s.places.cache) : [], [], name);
    } finally { s.done(); }
  }
});

test('the input hash covers every source file and the toolchain', () => {
  const info = { version: '1', go: 'go1.26.12', mihomo: 'v1.19.34' };
  const files = [['a.go', Buffer.from('a')], ['b/c.go', Buffer.from('c')]];
  const base = core.inputHash(info, files);
  assert.equal(core.inputHash(info, files), base);
  assert.notEqual(core.inputHash({ ...info, go: 'go1.26.13' }, files), base);
  assert.notEqual(core.inputHash(info, [files[0], ['b/c.go', Buffer.from('d')]]), base);
  assert.notEqual(core.inputHash(info, [files[0]]), base);
});

test('the APK check finds the built core, a missing one, and one changed by packaging', { skip: spawnSync('zip', ['-v']).error ? 'no zip on this machine' : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-apk-'));
  try {
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), crypto.randomBytes(2048)]);
    const builtCore = path.join(dir, 'built.so');
    fs.writeFileSync(builtCore, elf);
    const pack = (name, bytes) => {
      const root = path.join(dir, name);
      fs.mkdirSync(path.join(root, 'lib', 'arm64-v8a'), { recursive: true });
      if (bytes) fs.writeFileSync(path.join(root, 'lib', 'arm64-v8a', 'libtagentcore.so'), bytes);
      else fs.writeFileSync(path.join(root, 'other.txt'), 'x');
      const apk = path.join(dir, `${name}.apk`);
      assert.equal(spawnSync('zip', ['-qr', apk, '.'], { cwd: root }).status, 0);
      return apk;
    };
    assert.equal(build.checkCoreInApk(pack('good', elf), { core: builtCore }), null);
    assert.match(build.checkCoreInApk(pack('stripped', elf.subarray(0, elf.length - 8)), { core: builtCore }), /is not the built tagent-core/);
    assert.match(build.checkCoreInApk(pack('none', null), { core: builtCore }), /has no lib\/arm64-v8a\/libtagentcore\.so/);
    assert.match(build.checkCoreInApk(pack('good2', elf), { core: path.join(dir, 'gone.so') }), /is missing/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
