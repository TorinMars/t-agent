// scripts/build-browser-app.js and scripts/browser-app-cert.js: packaging, signing and installing T-Agent Browser.app ("Packaging status (item 1.7)"
// in docs/design/browser-app.md).
// - Everywhere: a fake packager (writes the files the real one would) and fake security / codesign / plutil / iconutil / lipo / ditto / xattr (small
//   Node scripts in a temporary folder that record their argv) check the plan of steps, the signing choice (certificate or ad hoc), the Info.plist
//   inputs, the atomic replace, the install into an injected folder with its bundle id guard, the self-test and the failure paths. Nothing is
//   installed and no keychain is touched.
// - On macOS with `cd apps/browser && npm install` done: one real ad-hoc build, checked with codesign --verify and the app's own --self-test.
//   Set TA_SKIP_ELECTRON_BROWSER=1 to skip it. It takes a few minutes (it is an expensive test of scripts/test-manifest.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const build = require('../scripts/build-browser-app');
const cert = require('../scripts/browser-app-cert');
const { ICON_FILES, encodePng, render } = require('../scripts/browser-app/make-icon');
const { INFO_KEY, browserAppSourceHash, runningPattern } = require('../lib/browser-app-source');

const { buildApp, installApp, main, parseArgs, chooseSigning, extraInfo, devicePlistKeys, defaultBrowserPlistKeys, BUNDLE_ID, IGNORE } = build;
const ROOT = path.join(__dirname, '..');
const HASH = 'A'.repeat(40);

const RECORD = `const fs = require('fs'); const path = require('path'); const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: path.basename(process.argv[1]), argv }) + '\\n');`;
const FAKE_EXE = `
const argv = process.argv.slice(2);
require('fs').appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: 'app', argv, headless: process.env.TAGENT_BROWSER_HEADLESS, profile: process.env.TAGENT_BROWSER_USER_DATA }) + '\\n');
if (argv[0] === '--self-test' && !process.env.FAKE_SELF_TEST_FAIL) { console.log('T-Agent Browser self-test: ok (app 9.8.7)'); process.exit(0); }
if (argv[0] === '--self-test') { console.log('T-Agent Browser self-test: FAILED, no window'); process.exit(1); }
process.exit(9);
`;
const FAKE_HELPER = `
const argv = process.argv.slice(2);
require('fs').appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: 'helper', argv }) + '\\n');
if (argv[0] === '--self-test' && !process.env.FAKE_HELPER_FAIL) { console.log('set-default-browser self-test: ok'); process.exit(0); }
if (argv[0] === '--self-test') { console.log('set-default-browser self-test: FAILED'); process.exit(1); }
process.exit(9);
`;
const FAKES = {
  'xcode-select': `${RECORD} if (process.env.FAKE_NO_TOOLS) process.exit(2); console.log('/Library/Developer/CommandLineTools');`,
  xcrun: `${RECORD} if (argv.includes('--show-sdk-path')) console.log('/fake/MacOSX.sdk'); else console.log(path.join(path.dirname(process.argv[1]), 'swiftc'));`,
  swiftc: `${RECORD} const out = argv[argv.indexOf('-o') + 1];
if (process.env.FAKE_SWIFT_FAIL) { console.error('set-default-browser.swift:1:1: error: boom'); process.exit(1); }
fs.writeFileSync(out, '#!${process.execPath}\\n' + ${JSON.stringify(FAKE_HELPER)}); fs.chmodSync(out, 0o755);`,
  security: `${RECORD} if (process.env.FAKE_IDENTITY) console.log('  1) ${HASH} "' + process.env.FAKE_IDENTITY + '"\\n     1 valid identities found'); else console.log('     0 valid identities found');`,
  codesign: `${RECORD} if (argv[0] === '--verify' && process.env.FAKE_VERIFY_FAIL) { console.error(argv[argv.length - 1] + ': invalid signature'); process.exit(1); }
if (argv[0] === '--force' && argv[argv.length - 1].endsWith('.app')) { const dir = path.join(argv[argv.length - 1], 'Contents', '_CodeSignature'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'CodeResources'), 'sealed'); }`,
  plutil: `${RECORD} if (argv[0] === '-lint') console.log(argv[1] + ': OK'); else if (argv[0] === '-extract') { const m = fs.readFileSync(argv[argv.length - 1], 'utf8').match(new RegExp(argv[1] + '=(\\\\S+)')); if (!m) process.exit(1); console.log(m[1]); }`,
  iconutil: `${RECORD} const set = argv[2]; if (fs.readdirSync(set).length !== 10) { console.error('Failed to generate ICNS.'); process.exit(1); } fs.writeFileSync(argv[argv.length - 1], 'icns');`,
  lipo: `${RECORD} console.log(process.env.FAKE_ARCHS || 'arm64');`,
  ditto: `${RECORD} fs.cpSync(argv[0], argv[1], { recursive: true, verbatimSymlinks: true }); if (process.env.FAKE_DITTO_FAIL) process.exit(1);`,
  pgrep: `${RECORD} const count = path.join(path.dirname(process.env.FAKE_LOG), 'pgrep-count'); fs.appendFileSync(count, 'x');
if (process.env.FAKE_RUNNING_FROM && fs.statSync(count).size >= Number(process.env.FAKE_RUNNING_FROM)) { console.log('777'); process.exit(0); } process.exit(1);`,
  xattr: `${RECORD} console.error('xattr: ' + argv[argv.length - 1] + ': No such xattr: com.apple.quarantine'); process.exit(1);`,
};

// A temporary project: VERSION.json, apps/browser with the files of the app, an injected packager and the fake tools.
function fixture({ version = '9.8.7' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-app-test-')));
  const root = path.join(dir, 'project');
  const fakes = path.join(dir, 'bin');
  const tmp = path.join(dir, 'tmp');
  const appDir = path.join(root, 'apps', 'browser');
  for (const folder of [path.join(appDir, 'main'), fakes, tmp]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(root, 'VERSION.json'), JSON.stringify({ app_version: version, api_version: 1 }));
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 't-agent-browser', main: 'main/index.js' }));
  fs.writeFileSync(path.join(appDir, 'main', 'index.js'), '');
  fs.mkdirSync(path.join(appDir, 'mac'));
  fs.writeFileSync(path.join(appDir, 'mac', 'set-default-browser.swift'), '// helper\n');
  for (const [name, body] of Object.entries(FAKES)) {
    fs.writeFileSync(path.join(fakes, name), `#!${process.execPath}\n${body}\n`);
    fs.chmodSync(path.join(fakes, name), 0o755);
  }
  const logFile = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(logFile, '');
  const env = { PATH: `${fakes}:/usr/bin:/bin`, FAKE_LOG: logFile };
  const packs = [];
  // The fake packager makes <out>/<name>-darwin-<arch>/<name>.app the way @electron/packager does.
  const packager = async opts => {
    packs.push(opts);
    if (process.env.FAKE_PACK_FAIL) throw new Error('could not download Electron');
    const app = path.join(opts.out, `${opts.name}-darwin-${opts.arch}`, `${opts.name}.app`);
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `CFBundleIdentifier=${opts.appBundleId}\n${opts.extendInfo[INFO_KEY] ? `${INFO_KEY}=${opts.extendInfo[INFO_KEY]}\n` : ''}`);
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', opts.name), `#!${process.execPath}\n${FAKE_EXE}`);
    fs.chmodSync(path.join(app, 'Contents', 'MacOS', opts.name), 0o755);
    fs.copyFileSync(opts.icon, path.join(app, 'Contents', 'Resources', 'electron.icns'));
    return [path.dirname(app)];
  };
  const logs = [];
  const options = (extra = {}) => ({
    root, appDir, env, tmpDir: tmp, platform: 'darwin', hostArch: 'arm64', arch: 'arm64', pid: 4242, packager, electronVersion: '45.8.2',
    xcodeSelect: path.join(fakes, 'xcode-select'), xcrun: path.join(fakes, 'xcrun'),
    log: line => logs.push(line), ...extra, env: { ...env, ...(extra.env || {}) },
  });
  const calls = () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { dir, root, fakes, tmp, env, packs, logs, options, calls, dist: path.join(root, 'dist'), app: path.join(root, 'dist', 'T-Agent Browser.app'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a build packages, signs ad hoc without the certificate, checks, self-tests and replaces the bundle in one step', async () => {
  const fx = fixture();
  try {
    const result = await buildApp(fx.options());
    const [pack] = fx.packs;
    assert.equal(fx.packs.length, 1);
    assert.equal(pack.dir, path.join(fx.root, 'apps', 'browser'));
    assert.equal(pack.out, path.join(fx.dist, '.build-browser-4242', 'out'), 'staged next to the final place, on the same disk');
    assert.deepEqual({ name: pack.name, platform: pack.platform, arch: pack.arch, electronVersion: pack.electronVersion, appBundleId: pack.appBundleId, appVersion: pack.appVersion, buildVersion: pack.buildVersion },
      { name: 'T-Agent Browser', platform: 'darwin', arch: 'arm64', electronVersion: '45.8.2', appBundleId: 'local.t-agent.browser', appVersion: '9.8.7', buildVersion: '9.8.7' });
    assert.equal(pack.appCategoryType, 'public.app-category.productivity');
    assert.equal(pack.osxSign, false, 'packager does not sign; scripts/build-browser-app.js does, once, after packaging');
    assert.equal(pack.asar, true);
    assert.equal(pack.prune, true);
    assert.match(pack.icon, /ta-browser-app-[^/]+\/AppIcon\.icns$/);
    const sourceHash = browserAppSourceHash({ root: fx.root });
    assert.match(sourceHash, /^[0-9a-f]{64}$/);
    assert.equal(result.sourceHash, sourceHash);
    assert.deepEqual(pack.extendInfo, { LSApplicationCategoryType: 'public.app-category.productivity', ...devicePlistKeys(), ...defaultBrowserPlistKeys(), [INFO_KEY]: sourceHash });
    assert.equal(pack.extraResource.length, 1, 'the default-browser helper goes into Resources');
    assert.match(pack.extraResource[0], /ta-browser-app-[^/]+\/set-default-browser$/);
    assert.ok(IGNORE.some(re => re.test('/spikes/extensions/x.js')) && IGNORE.some(re => re.test('/README.md')) && !IGNORE.some(re => re.test('/main/index.js')) && !IGNORE.some(re => re.test('/ui/index.html')));

    const calls = fx.calls();
    const staged = path.join(fx.dist, '.build-browser-4242', 'T-Agent Browser.app');
    assert.deepEqual(calls.filter(call => call.tool === 'security').map(call => call.argv), [['find-identity', '-v', '-p', 'codesigning']]);
    const iconutil = calls.find(call => call.tool === 'iconutil');
    assert.deepEqual([iconutil.argv[0], iconutil.argv[1], path.basename(iconutil.argv[2]), iconutil.argv[3], path.basename(iconutil.argv[4])], ['-c', 'icns', 'AppIcon.iconset', '-o', 'AppIcon.icns']);
    assert.deepEqual(calls.filter(call => ['plutil', 'codesign', 'lipo'].includes(call.tool)).map(call => [call.tool, ...call.argv]), [
      ['codesign', '--force', '--sign', '-', '--timestamp=none', pack.extraResource[0]],
      ['plutil', '-lint', path.join(staged, 'Contents', 'Info.plist')],
      ['codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', staged],
      ['codesign', '--verify', '--deep', '--strict', staged],
      ['lipo', '-archs', path.join(staged, 'Contents', 'MacOS', 'T-Agent Browser')],
    ]);
    // The self-test: the packaged executable, headless, a scratch profile inside the temporary folder (never the real profile).
    const selfTests = calls.filter(call => call.tool === 'app');
    assert.equal(selfTests.length, 1);
    assert.deepEqual(selfTests[0].argv, ['--self-test']);
    assert.equal(selfTests[0].headless, '1');
    assert.ok(selfTests[0].profile.startsWith(fx.tmp), 'the self-test never sees the real profile');
    assert.equal(result.selfTest, 'passed (T-Agent Browser self-test: ok (app 9.8.7))');
    assert.deepEqual({ app: result.app, version: result.version, arch: result.arch, signing: result.signing }, { app: fx.app, version: '9.8.7', arch: 'arm64', signing: 'adhoc' });
    // Nothing is left behind.
    assert.deepEqual(fs.readdirSync(fx.tmp), []);
    assert.deepEqual(fs.readdirSync(fx.dist), ['T-Agent Browser.app']);
    assert.ok(fx.logs.at(-1).startsWith(`Built ${fx.app} (9.8.7, arm64, signed ad hoc) in `));
  } finally { fx.cleanup(); }
});

test('the local certificate is used when the keychain has it, ad hoc otherwise and with --ad-hoc', async () => {
  const fx = fixture();
  try {
    await buildApp(fx.options({ env: { FAKE_IDENTITY: cert.IDENTITY_NAME } }));
    const sign = fx.calls().find(call => call.tool === 'codesign' && call.argv.includes('--deep') && call.argv[0] === '--force');
    assert.deepEqual(sign.argv.slice(0, 5), ['--force', '--deep', '--sign', HASH, '--timestamp=none']);
    assert.match(fx.logs[0], /signing with "T-Agent Browser Local Signing"/);
    assert.match(fx.logs.at(-1), /signed with the local certificate/);
    // A certificate with another name is not ours.
    const run = async () => ({ error: null, stdout: `  1) ${HASH} "Some Other Identity"\n` });
    assert.equal((await chooseSigning(run)).kind, 'adhoc');
    assert.equal((await chooseSigning(async () => ({ error: new Error('no security'), stdout: '' }))).kind, 'adhoc');
    assert.equal((await chooseSigning(async () => ({ error: null, stdout: `  1) ${HASH} "${cert.IDENTITY_NAME}"\n` }))).kind, 'certificate');
    assert.equal((await chooseSigning(async () => { throw new Error('not asked'); }, { adHoc: true })).kind, 'adhoc');
    // --ad-hoc: the keychain is not even asked.
    fs.writeFileSync(fx.env.FAKE_LOG, '');
    await buildApp(fx.options({ adHoc: true, env: { FAKE_IDENTITY: cert.IDENTITY_NAME } }));
    assert.equal(fx.calls().filter(call => call.tool === 'security').length, 0);
    assert.deepEqual(fx.calls().find(call => call.tool === 'codesign' && call.argv.includes('--deep') && call.argv[0] === '--force').argv.slice(2, 4), ['--sign', '-']);
  } finally { fx.cleanup(); }
});

test('the version comes from VERSION.json, a second build replaces the first, and x64 is not run on an arm64 Mac', async () => {
  const fx = fixture({ version: '1.2.3' });
  try {
    await buildApp(fx.options());
    fs.writeFileSync(path.join(fx.app, 'Contents', 'old-marker'), 'old');
    fs.writeFileSync(path.join(fx.root, 'VERSION.json'), JSON.stringify({ app_version: '1.2.4' }));
    const result = await buildApp(fx.options({ arch: 'x64', env: { FAKE_ARCHS: 'x86_64' } }));
    assert.equal(fx.packs[1].appVersion, '1.2.4');
    assert.equal(fx.packs[1].arch, 'x64');
    assert.equal(result.selfTest, 'skipped: this Mac runs arm64');
    assert.ok(!fs.existsSync(path.join(fx.app, 'Contents', 'old-marker')), 'the old bundle is gone');
    assert.deepEqual(fs.readdirSync(fx.dist), ['T-Agent Browser.app']);
    fs.writeFileSync(fx.env.FAKE_LOG, '');
    assert.match((await buildApp(fx.options({ selfTest: false }))).selfTest, /skipped: --no-self-test/);
    assert.equal(fx.calls().filter(call => call.tool === 'app').length, 0);
  } finally { fx.cleanup(); }
});

test('failures stop the build with a clear message and leave the old bundle and no temporary files', async () => {
  const fx = fixture();
  try {
    await buildApp(fx.options());
    fs.writeFileSync(path.join(fx.app, 'Contents', 'old-marker'), 'old');
    const failing = async (env, pattern) => {
      await assert.rejects(buildApp(fx.options({ env })), pattern);
      assert.ok(fs.existsSync(path.join(fx.app, 'Contents', 'old-marker')), 'the old bundle stays');
      assert.deepEqual(fs.readdirSync(fx.tmp), []);
      assert.deepEqual(fs.readdirSync(fx.dist), ['T-Agent Browser.app'], 'the staging folder is removed');
    };
    await failing({ FAKE_VERIFY_FAIL: '1' }, /codesign --verify failed: .*invalid signature/);
    await failing({ FAKE_SELF_TEST_FAIL: '1' }, /The self-test of the built app failed: T-Agent Browser self-test: FAILED, no window/);
    await failing({ FAKE_ARCHS: 'x86_64' }, /architecture "x86_64" instead of "arm64"/);
    process.env.FAKE_PACK_FAIL = '1';
    try { await failing({}, /Packaging failed: could not download Electron/); } finally { delete process.env.FAKE_PACK_FAIL; }
    await assert.rejects(buildApp(fx.options({ platform: 'linux' })), /only be built on macOS/);
    await assert.rejects(buildApp(fx.options({ arch: 'ppc' })), /Unknown architecture/);
    await assert.rejects(buildApp(fx.options({ packager: async () => [] })), /Packaging made no T-Agent Browser\.app/);
    fs.rmSync(path.join(fx.root, 'apps', 'browser', 'main'), { recursive: true });
    await assert.rejects(buildApp(fx.options()), /No app sources/);
    fs.writeFileSync(path.join(fx.root, 'VERSION.json'), '{}');
    await assert.rejects(buildApp(fx.options()), /no valid app_version/);
    // Without the installed Electron or packager the message says what to run.
    const bare = fixture();
    try {
      await assert.rejects(buildApp({ ...bare.options(), electronVersion: undefined }), /Electron is not installed\. Run: cd apps\/browser && npm install/);
      await assert.rejects(buildApp({ ...bare.options(), packager: undefined }), /@electron\/packager is not installed\. Run: cd .*npm install/);
    } finally { bare.cleanup(); }
  } finally { fx.cleanup(); }
});

test('install copies with ditto into the chosen folder, replaces only this app, and refuses a foreign app', async () => {
  const fx = fixture();
  try {
    const { app } = await buildApp(fx.options());
    const installDir = path.join(fx.dir, 'Applications');
    const logs = [];
    const dest = await installApp({ app, installDir, env: fx.options().env, pid: 77, log: line => logs.push(line) });
    assert.equal(dest, path.join(installDir, 'T-Agent Browser.app'));
    assert.ok(fs.existsSync(path.join(dest, 'Contents', '_CodeSignature', 'CodeResources')));
    assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app'], 'no temporary copy is left');
    const ditto = fx.calls().find(call => call.tool === 'ditto');
    assert.deepEqual(ditto.argv, [app, path.join(installDir, '.T-Agent Browser.app.install-77')], 'copied next to the final place, then renamed');
    assert.ok(fx.calls().some(call => call.tool === 'xattr' && call.argv.join(' ') === `-dr com.apple.quarantine ${dest}`));
    assert.match(logs.at(-1), /Installed .*T-Agent Browser\.app/);
    assert.equal(logs.filter(line => /quarantine/.test(line)).length, 0, '"No such xattr" is not reported');
    // A second install replaces the first.
    fs.writeFileSync(path.join(dest, 'Contents', 'old-marker'), 'old');
    await installApp({ app, installDir, env: fx.options().env, pid: 78, log: () => {} });
    assert.ok(!fs.existsSync(path.join(dest, 'Contents', 'old-marker')));
    assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app']);
    // A failed copy leaves the installed app alone.
    fs.writeFileSync(path.join(dest, 'Contents', 'old-marker'), 'old');
    await assert.rejects(installApp({ app, installDir, env: { ...fx.options().env, FAKE_DITTO_FAIL: '1' }, log: () => {} }), /ditto failed/);
    assert.ok(fs.existsSync(path.join(dest, 'Contents', 'old-marker')));
    assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app']);
    // Another app of the same name is not touched.
    fs.writeFileSync(path.join(dest, 'Contents', 'Info.plist'), 'CFBundleIdentifier=com.example.other\n');
    await assert.rejects(installApp({ app, installDir, env: fx.options().env, log: () => {} }), /is not this app \(bundle id "com\.example\.other", expected "local\.t-agent\.browser"\)/);
    assert.ok(fs.existsSync(path.join(dest, 'Contents', 'old-marker')));
    await assert.rejects(installApp({ app: path.join(fx.dir, 'missing.app'), installDir, env: fx.options().env }), /Nothing to install/);
  } finally { fx.cleanup(); }
});

test('main: options, --install-dir builds and installs, errors give exit code 1', async () => {
  assert.deepEqual(parseArgs([]), { arch: process.arch === 'x64' ? 'x64' : process.arch, install: false, installDir: null, selfTest: true, adHoc: false, help: false, installOnly: false, stageOnly: false, finishOnly: false, expectHash: null, onlyIfClosed: false });
  assert.equal(parseArgs(['--arch', 'x86_64']).arch, 'x64');
  assert.equal(parseArgs(['--arch=arm64', '--no-self-test', '--ad-hoc']).selfTest, false);
  const withDir = parseArgs(['--install-dir', '/x/y']);
  assert.deepEqual([withDir.install, withDir.installDir], [true, '/x/y']);
  assert.throws(() => parseArgs(['--arch', 'ppc']), /Unknown architecture/);
  assert.throws(() => parseArgs(['--arch']), /needs a value/);
  assert.throws(() => parseArgs(['--bogus']), /Unknown option "--bogus"/);
  const fx = fixture();
  try {
    const out = [];
    const errors = [];
    const buildOptions = { ...fx.options(), env: undefined, log: undefined };
    delete buildOptions.env; delete buildOptions.log; delete buildOptions.arch;
    const installDir = path.join(fx.dir, 'Apps');
    assert.equal(await main(['--arch', 'arm64', '--install-dir', installDir], { env: fx.env, log: line => out.push(line), error: line => errors.push(line), buildOptions }), 0, errors.join('\n'));
    assert.ok(fs.existsSync(path.join(installDir, 'T-Agent Browser.app', 'Contents', 'Info.plist')));
    assert.ok(fs.existsSync(fx.app));
    assert.equal(await main(['--help'], { log: line => out.push(line) }), 0);
    assert.match(out.at(-1), /--install-dir/);
    assert.equal(await main(['--nope'], { error: line => errors.push(line) }), 1);
    assert.match(errors.at(-1), /Unknown option/);
    assert.equal(await main(['--arch', 'arm64'], { env: fx.env, log: () => {}, error: line => errors.push(line), buildOptions: { ...buildOptions, platform: 'linux' } }), 1);
    assert.match(errors.at(-1), /only be built on macOS/);
  } finally { fx.cleanup(); }
});

test('--install-only installs the built bundle of the expected source, and with --only-if-closed replaces nothing while the app runs', async () => {
  const fx = fixture();
  try {
    const { sourceHash } = await buildApp(fx.options());
    const installDir = path.join(fx.dir, 'Applications');
    const dest = path.join(installDir, 'T-Agent Browser.app');
    const errors = [];
    const run = (args, env = {}) => main(['--install-only', '--install-dir', installDir, ...args], {
      env: { ...fx.env, ...env }, log: () => {}, error: line => errors.push(line), buildOptions: { root: fx.root },
    });
    assert.equal(await run(['--expect-hash', 'other']), 1);
    assert.match(errors.at(-1), /not from the expected source/);
    assert.ok(!fs.existsSync(dest));
    assert.equal(await run(['--expect-hash', sourceHash], { FAKE_VERIFY_FAIL: '1' }), 1);
    assert.match(errors.at(-1), /codesign --verify failed/);
    fs.writeFileSync(fx.env.FAKE_LOG, '');
    assert.equal(await run(['--expect-hash', sourceHash, '--only-if-closed']), 0, errors.join('\n'));
    assert.equal(fx.packs.length, 1, 'nothing is built');
    assert.equal(fx.calls().filter(call => call.tool === 'pgrep').length, 0, 'nothing is installed yet, nothing can run');
    fs.writeFileSync(path.join(dest, 'Contents', 'old-marker'), 'old');
    // Running at the first look (exit code 3).
    assert.equal(await run(['--only-if-closed'], { FAKE_RUNNING_FROM: '1' }), 3);
    assert.match(errors.at(-1), /is running; it was not replaced/);
    assert.deepEqual(fx.calls().find(call => call.tool === 'pgrep').argv, ['-f', runningPattern(dest)]);
    // Opened while the copy was made: the look right before the rename.
    fs.rmSync(path.join(fx.dir, 'pgrep-count'));
    assert.equal(await run(['--only-if-closed'], { FAKE_RUNNING_FROM: '2' }), 3);
    assert.ok(fs.existsSync(path.join(dest, 'Contents', 'old-marker')), 'the installed app is untouched');
    assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app'], 'the copy is removed');
    fs.rmSync(path.join(fx.dir, 'pgrep-count'));
    assert.equal(await run(['--only-if-closed']), 0);
    assert.ok(!fs.existsSync(path.join(dest, 'Contents', 'old-marker')));
    assert.deepEqual([parseArgs(['--install-only', '--expect-hash=ab']).installOnly, parseArgs(['--expect-hash', 'ab']).expectHash], [true, 'ab']);
  } finally { fx.cleanup(); }
});

test('two phases: --stage-only checks and copies next to the installed app with progress, --finish-only renames it into place', async () => {
  const fx = fixture();
  try {
    const { sourceHash } = await buildApp(fx.options());
    const installDir = path.join(fx.dir, 'Applications');
    const dest = path.join(installDir, 'T-Agent Browser.app');
    const staged = path.join(installDir, build.STAGED_NAME);
    await installApp({ app: fx.app, installDir, env: fx.options().env, log: () => {} });
    fs.writeFileSync(path.join(dest, 'Contents', 'old-marker'), 'old');
    const lines = [];
    const errors = [];
    const run = (args, env = {}) => main([...args, '--install-dir', installDir], {
      env: { ...fx.env, ...env }, log: line => lines.push(line), error: line => errors.push(line), buildOptions: { root: fx.root },
    });
    const untouched = () => { assert.ok(fs.existsSync(path.join(dest, 'Contents', 'old-marker')), 'the installed app is untouched'); assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app']); };
    // A wrong hash, a broken signature or a failed copy stops the stage phase and leaves nothing behind.
    assert.equal(await run(['--stage-only', '--expect-hash', 'other']), 1);
    assert.match(errors.at(-1), /not from the expected source/);
    assert.equal(await run(['--stage-only'], { FAKE_VERIFY_FAIL: '1' }), 1);
    assert.match(errors.at(-1), /codesign --verify failed/);
    assert.equal(await run(['--stage-only'], { FAKE_DITTO_FAIL: '1' }), 1);
    untouched();
    assert.equal(await run(['--finish-only']), 1);
    assert.match(errors.at(-1), /no staged copy/);

    lines.length = 0;
    assert.equal(await run(['--stage-only', '--expect-hash', sourceHash]), 0, errors.join('\n'));
    const progress = lines.filter(line => line.startsWith('progress ')).map(line => JSON.parse(line.slice(9)));
    assert.equal(progress[0].step, 'checking');
    const copying = progress.filter(entry => entry.step === 'copying');
    assert.ok(copying.length >= 2 && copying[0].copied === 0 && copying.at(-1).copied === copying.at(-1).total && copying.at(-1).total > 0);
    assert.ok(fs.existsSync(staged) && fs.existsSync(path.join(dest, 'Contents', 'old-marker')), 'staged beside, nothing replaced');
    assert.equal(fx.calls().filter(call => call.tool === 'pgrep').length, 0);
    // Finish refuses while the app runs, then installs.
    fs.rmSync(path.join(fx.dir, 'pgrep-count'), { force: true });
    assert.equal(await run(['--finish-only', '--only-if-closed'], { FAKE_RUNNING_FROM: '1' }), 3);
    assert.ok(fs.existsSync(staged) && fs.existsSync(path.join(dest, 'Contents', 'old-marker')));
    fs.rmSync(path.join(fx.dir, 'pgrep-count'));
    assert.equal(await run(['--finish-only', '--only-if-closed', '--expect-hash', 'other']), 1);
    assert.equal(await run(['--finish-only', '--only-if-closed', '--expect-hash', sourceHash]), 0, errors.join('\n'));
    assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app']);
    assert.ok(!fs.existsSync(path.join(dest, 'Contents', 'old-marker')));
    // Another app of that name is not replaced, not even staged beside.
    fs.writeFileSync(path.join(dest, 'Contents', 'Info.plist'), 'CFBundleIdentifier=com.example.other\n');
    assert.equal(await run(['--stage-only']), 1);
    assert.match(errors.at(-1), /is not this app/);
    assert.deepEqual(fs.readdirSync(installDir), ['T-Agent Browser.app']);
  } finally { fx.cleanup(); }
});

test('item 1.6: the Info.plist declares http/https and the HTML document types as a browser does', () => {
  const keys = defaultBrowserPlistKeys();
  assert.deepEqual(Object.keys(extraInfo()).sort(), ['CFBundleDocumentTypes', 'CFBundleURLTypes', 'LSApplicationCategoryType',
    'NSCameraUsageDescription', 'NSLocationUsageDescription', 'NSLocationWhenInUseUsageDescription', 'NSMicrophoneUsageDescription']);
  assert.equal(keys.CFBundleURLTypes.length, 1);
  assert.deepEqual(keys.CFBundleURLTypes[0].CFBundleURLSchemes, ['http', 'https']);
  assert.equal(keys.CFBundleURLTypes[0].LSHandlerRank, 'Owner');
  assert.equal(keys.CFBundleURLTypes[0].CFBundleTypeRole, 'Viewer');
  const types = keys.CFBundleDocumentTypes.flatMap(entry => entry.LSItemContentTypes);
  assert.deepEqual(types, ['public.html', 'public.xhtml', 'com.apple.web-internet-location']);
  assert.ok(keys.CFBundleDocumentTypes.every(entry => entry.CFBundleTypeRole === 'Viewer'));
  assert.ok(keys.CFBundleDocumentTypes.some(entry => entry.CFBundleTypeExtensions.includes('webloc')));
  assert.equal(BUNDLE_ID, 'local.t-agent.browser');
});

test('item 1.6: the helper is compiled for the target, signed, self-tested and handed to packager; a broken helper stops the build', async () => {
  const fx = fixture();
  try {
    await buildApp(fx.options());
    const calls = fx.calls();
    const compile = calls.find(call => call.tool === 'swiftc');
    assert.deepEqual(compile.argv.slice(0, 6), ['-O', '-swift-version', '5', '-target', 'arm64-apple-macos12.0', '-framework']);
    assert.ok(compile.argv.includes(path.join(fx.root, 'apps', 'browser', 'mac', 'set-default-browser.swift')));
    const order = calls.filter(call => ['swiftc', 'helper'].includes(call.tool) || (call.tool === 'codesign' && call.argv[0] === '--force')).map(call => call.tool + (call.argv[0] === '--self-test' ? ':self-test' : ''));
    assert.deepEqual(order, ['swiftc', 'codesign', 'helper:self-test', 'codesign'], 'compile, sign, self-test, then packaging and the bundle signature');
    // x64 on an arm64 Mac: compiled for x86_64, not run.
    fs.writeFileSync(fx.env.FAKE_LOG, '');
    await buildApp(fx.options({ arch: 'x64', env: { FAKE_ARCHS: 'x86_64' } }));
    assert.ok(fx.calls().find(call => call.tool === 'swiftc').argv.includes('x86_64-apple-macos12.0'));
    assert.equal(fx.calls().filter(call => call.tool === 'helper').length, 0);
    // A helper that does not compile or whose self-test fails stops the build.
    await assert.rejects(buildApp(fx.options({ env: { FAKE_SWIFT_FAIL: '1' } })), /Building the default-browser helper failed: .*boom/);
    await assert.rejects(buildApp(fx.options({ env: { FAKE_HELPER_FAIL: '1' } })), /self-test of the default-browser helper failed: set-default-browser self-test: FAILED/);
    assert.deepEqual(fs.readdirSync(fx.tmp), []);
    // No swiftc or no source: built without the helper, with a note.
    fx.logs.length = 0;
    const bare = await buildApp(fx.options({ env: { FAKE_NO_TOOLS: '1' } }));
    assert.match(fx.logs.join('\n'), /swiftc was not found .*without the default-browser helper/);
    assert.equal(fx.packs.at(-1).extraResource, undefined);
    assert.match(bare.selfTest, /^passed/);
    fx.logs.length = 0;
    fs.rmSync(path.join(fx.root, 'apps', 'browser', 'mac'), { recursive: true });
    await buildApp(fx.options());
    assert.match(fx.logs.join('\n'), /set-default-browser\.swift is missing/);
  } finally { fx.cleanup(); }
});

test('the icon: ten PNG files of the right sizes with transparent corners, and the project knows the script', () => {
  const png = encodePng(32, render(32));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 32);
  const pixels = render(64);
  assert.equal(pixels[3], 0, 'the corner is transparent');
  assert.equal(pixels[(32 * 64 + 32) * 4 + 3], 255, 'the middle is opaque');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-icon-'));
  try {
    childProcess.execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'browser-app', 'make-icon.js'), path.join(dir, 'X.iconset')]);
    const files = fs.readdirSync(path.join(dir, 'X.iconset')).sort();
    assert.deepEqual(files, ICON_FILES.map(([name]) => `${name}.png`).sort());
    for (const [name, size] of ICON_FILES) assert.equal(fs.readFileSync(path.join(dir, 'X.iconset', `${name}.png`)).readUInt32BE(16), size);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the app has --self-test, the package pins its packager, and dist/ is ignored', () => {
  const index = fs.readFileSync(path.join(ROOT, 'apps', 'browser', 'main', 'index.js'), 'utf8');
  assert.match(index, /process\.argv\.includes\('--self-test'\)/);
  assert.match(index, /T-Agent Browser self-test: ok/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'browser', 'package.json'), 'utf8'));
  assert.match(pkg.devDependencies['@electron/packager'], /^\d+\.\d+\.\d+$/, 'pinned to one version');
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/);
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^dist\/$/m);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts['build:browser-app'], 'node scripts/browser-app.js'); // the wrapper over the pinned source's build script
  for (const file of ['install.sh', 'bootstrap.sh', 'services/update-manager.js', 'server.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /build-browser-app|build:browser-app/, `${file} never builds the app itself (services/browser-app-autobuild.js does, after the server started)`);
  }
});

// The certificate helper.
function certFixture({ identity = null, failAt = null } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-cert-test-')));
  const ran = [];
  let imported = false;
  const run = async (file, args) => {
    ran.push([path.basename(file), ...args]);
    if (file === 'security' && args[0] === 'find-identity') return { error: null, stdout: identity || (imported ? `  1) ${HASH} "${cert.IDENTITY_NAME}"\n` : '     0 valid identities found\n'), stderr: '' };
    if (failAt && args[0] === failAt) return { error: Object.assign(new Error('x'), { code: 1 }), stdout: '', stderr: 'boom\nthe real reason\n' };
    if (file === 'security' && args[0] === 'add-trusted-cert') imported = true;
    return { error: null, stdout: '', stderr: '' };
  };
  return { dir, ran, run, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the certificate helper: status changes nothing, --create --dry-run prints the plan, --create runs it once and cleans up', async () => {
  const fx = certFixture();
  try {
    const lines = [];
    assert.equal(await cert.main([], { run: fx.run, log: line => lines.push(line) }), 0);
    assert.match(lines.at(-1), /No certificate "T-Agent Browser Local Signing": builds are signed ad hoc\. Make it once with: node scripts\/browser-app-cert\.js --create/);
    assert.deepEqual(fx.ran, [['security', 'find-identity', '-v', '-p', 'codesigning']]);

    fx.ran.length = 0;
    assert.equal(await cert.main(['--create', '--dry-run'], { platform: 'darwin', run: fx.run, log: line => lines.push(line) }), 0);
    assert.deepEqual(fx.ran, [['security', 'find-identity', '-v', '-p', 'codesigning']], 'the dry run only reads');
    assert.ok(lines.some(line => /security add-trusted-cert -r trustRoot -p codeSign/.test(line)));
    assert.ok(!lines.some(line => /pass:[0-9a-f]{8}/.test(line)), 'the temporary password is not printed');

    fx.ran.length = 0;
    const result = await cert.createIdentity({ platform: 'darwin', run: fx.run, home: fx.dir, tmpDir: fx.dir, log: line => lines.push(line) });
    assert.deepEqual(result, { created: true, hash: HASH });
    const keychain = path.join(fx.dir, 'Library', 'Keychains', 'login.keychain-db');
    assert.deepEqual(fx.ran.map(call => call.slice(0, 2).join(' ')), ['security find-identity', 'openssl req', 'openssl pkcs12', 'security import', 'security add-trusted-cert', 'security find-identity']);
    const imp = fx.ran.find(call => call[1] === 'import');
    assert.deepEqual([imp[3], imp[4], imp[7], imp[8]], ['-k', keychain, '-T', '/usr/bin/codesign']);
    assert.deepEqual(fx.ran.find(call => call[1] === 'add-trusted-cert').slice(1, 8), ['add-trusted-cert', '-r', 'trustRoot', '-p', 'codeSign', '-k', keychain]);
    assert.deepEqual(fs.readdirSync(fx.dir).filter(name => name.startsWith('ta-browser-cert-')), [], 'the key and certificate files are removed');
    // Existing: nothing runs.
    fx.ran.length = 0;
    assert.equal((await cert.createIdentity({ platform: 'darwin', run: async (f, a) => { fx.ran.push([f, ...a]); return { error: null, stdout: `  1) ${HASH} "${cert.IDENTITY_NAME}"\n`, stderr: '' }; }, tmpDir: fx.dir, log: () => {} })).created, false);
    assert.equal(fx.ran.length, 1);
    assert.match(cert.opensslConfig(), /extendedKeyUsage = critical,codeSigning/);
  } finally { fx.cleanup(); }
});

test('the certificate helper: a failing step names the tool and the reason, and removes the temporary files', async () => {
  const fx = certFixture({ failAt: 'import' });
  try {
    await assert.rejects(cert.createIdentity({ platform: 'darwin', run: fx.run, home: fx.dir, tmpDir: fx.dir, log: () => {} }), /security import failed: the real reason/);
    assert.deepEqual(fs.readdirSync(fx.dir).filter(name => name.startsWith('ta-browser-cert-')), []);
    const errors = [];
    assert.equal(await cert.main(['--create'], { platform: 'darwin', run: fx.run, error: line => errors.push(line), log: () => {} }), 1);
    assert.match(errors.at(-1), /failed/);
    assert.equal(await cert.main(['--x'], { run: fx.run, error: line => errors.push(line) }), 1);
    await assert.rejects(cert.createIdentity({ platform: 'linux', run: fx.run }), /only be made on macOS/);
    const before = fx.ran.length;
    assert.equal(await cert.main(['--create'], { platform: 'linux', run: fx.run, error: line => errors.push(line), log: () => {} }), 1);
    assert.match(errors.at(-1), /only be made on macOS/);
    assert.equal(fx.ran.length, before, 'no tool ran');
  } finally { fx.cleanup(); }
});

// The real thing: only on macOS with `cd apps/browser && npm install` done.
function realSkipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  const modules = path.join(ROOT, 'apps', 'browser', 'node_modules');
  if (!fs.existsSync(path.join(modules, 'electron', 'dist', 'Electron.app'))) return 'Electron is not installed (cd apps/browser && npm install)';
  if (!fs.existsSync(path.join(modules, '@electron', 'packager', 'dist', 'index.js'))) return '@electron/packager is not installed (cd apps/browser && npm install)';
  if (process.arch !== 'arm64' && process.arch !== 'x64') return `unsupported architecture ${process.arch}`;
  return '';
}

test('a real ad-hoc build of apps/browser passes codesign --verify and its own --self-test, and installs into a scratch folder', { timeout: 10 * 60 * 1000 }, async t => {
  const reason = realSkipReason();
  if (reason) { t.skip(reason); return; }
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-app-real-')));
  try {
    const distDir = path.join(dir, 'dist');
    const result = await buildApp({ root: ROOT, distDir, tmpDir: dir, adHoc: true, log: () => {} });
    const app = result.app;
    assert.equal(result.signing, 'adhoc');
    assert.match(result.selfTest, /^passed \(T-Agent Browser self-test: ok/);
    childProcess.execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
    const plist = JSON.parse(childProcess.execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }));
    assert.equal(plist.CFBundleIdentifier, 'local.t-agent.browser');
    assert.equal(plist[INFO_KEY], browserAppSourceHash({ root: ROOT }));
    assert.equal(plist.CFBundleDisplayName || plist.CFBundleName, 'T-Agent Browser');
    assert.equal(plist.CFBundleShortVersionString, require('../VERSION.json').app_version);
    assert.equal(plist.LSApplicationCategoryType, 'public.app-category.productivity');
    assert.deepEqual(plist.CFBundleURLTypes[0].CFBundleURLSchemes, ['http', 'https']);
    assert.equal(plist.CFBundleURLTypes[0].LSHandlerRank, 'Owner');
    assert.ok(plist.CFBundleDocumentTypes.some(entry => entry.LSItemContentTypes.includes('public.html')));
    // The helper is in Resources and passes its own self-test; `--status` only reads (never `--set`: that would change the Mac's default browser).
    const helper = path.join(app, 'Contents', 'Resources', 'set-default-browser');
    assert.match(childProcess.execFileSync(helper, ['--self-test'], { encoding: 'utf8' }), /self-test: ok/);
    assert.match(childProcess.execFileSync(helper, ['--status'], { encoding: 'utf8' }), /^http: .*\nhttps: /);
    assert.equal(plist.CFBundleIconFile && fs.existsSync(path.join(app, 'Contents', 'Resources', plist.CFBundleIconFile.replace(/(\.icns)?$/, '.icns'))), true);
    assert.ok(fs.existsSync(path.join(app, 'Contents', 'Resources', 'app.asar')), 'the app is in an asar archive');
    // Item 2.2: the bridge commands load the shared ES modules from <app>/shared (an afterCopy hook of the build copies lib/browser-shared there).
    const asarTool = path.join(ROOT, 'apps', 'browser', 'node_modules', '@electron', 'asar');
    if (fs.existsSync(asarTool)) {
      const asar = await import(require('node:url').pathToFileURL(path.join(asarTool, 'lib', 'asar.js')).href);
      const listing = asar.listPackage(path.join(app, 'Contents', 'Resources', 'app.asar')).map(entry => entry.replace(/\\/g, '/'));
      for (const file of ['risk.js', 'site.js', 'redact.js', 'gate.js', 'recorder-page.js', 'package.json']) assert.ok(listing.includes(`/shared/${file}`), `shared/${file} is in the package`);
    }
    const dest = await installApp({ app, installDir: path.join(dir, 'Applications'), log: () => {} });
    childProcess.execFileSync('codesign', ['--verify', '--deep', '--strict', dest]);
    assert.deepEqual(fs.readdirSync(distDir), ['T-Agent Browser.app']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
