// Putting a plugin of kind vscode into VS Code (services/vscode-extension-install.js, the /api/attention/market/plugins/:name/vscode routes and
// `t-attention plugins install-vscode`). Every run goes through the fake `code` of test-support/fake-code-extensions.js in a temp folder; a
// real VS Code is never started. Data folders are temporary, the real ~/.tagent is never used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { createAttentionService } = require('../services/attention');
const { createAttentionRoutes } = require('../routes/attention');
const installModule = require('../services/vscode-extension-install');
const store = require('../lib/plugin-store');
const { writeCodeShim, readZip } = require('../test-support/fake-code-extensions');

const { createVscodeExtensionInstaller, VscodeInstallError } = installModule;
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 't-attention.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tvsx-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let count = 0;
const newDir = name => { const dir = path.join(tmp, `${name}-${count += 1}`); fs.mkdirSync(dir, { recursive: true }); return dir; };
const shim = writeCodeShim(path.join(tmp, 'bin'));

// The installer over a fake VS Code manager: where `code` is (null: not installed), the environment and the extensions folder of the browser VS Code.
function setUp({ cli = shim, fail = null, listFail = false, user = null } = {}) {
  const state = newDir('state');
  const dataDir = newDir('data');
  const webDir = path.join(newDir('web'), 'server', 'extensions');
  const executions = [];
  const env = { PATH: process.env.PATH, FAKE_CODE_DIR: state, ...(fail ? { FAKE_CODE_FAIL: fail } : {}), ...(listFail ? { FAKE_CODE_LIST_FAIL: '1' } : {}) };
  const vscode = { cliContext: async () => ({ cli, env, user }), webExtensionsDir: () => { fs.mkdirSync(webDir, { recursive: true }); return webDir; } };
  const execFileImpl = (file, args, options, callback) => {
    executions.push({ file, args, options });
    return require('node:child_process').execFile(file, args, options, callback);
  };
  const tmpRoot = newDir('tmproot');
  const installer = createVscodeExtensionInstaller({ dataDir, vscode: () => vscode, execFileImpl, tmpRoot, log: { warn() {} } });
  const calls = () => (fs.existsSync(path.join(state, 'calls.jsonl')) ? fs.readFileSync(path.join(state, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []);
  return { installer, state, dataDir, webDir, executions, calls, tmpRoot };
}
const rejectsCode = async (promise, code) => assert.rejects(promise, error => { assert.equal(error.code, code, error.message); return true; });
const PLUGIN = 't-agent-vscode';
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'vscode', PLUGIN, 'package.json'), 'utf8'));

test('install puts the built-in plugin into the desktop VS Code and the browser VS Code, with argument arrays and no shell', async () => {
  const s = setUp();
  const answer = await s.installer.installExtension({ plugin: PLUGIN });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.extension, { id: 't-agent.t-agent-vscode', version: PKG.version });
  assert.deepEqual(answer.results.map(item => [item.target, item.ok, item.version]), [['desktop', true, PKG.version], ['web', true, PKG.version]]);

  const installs = s.executions.filter(item => item.args.includes('--install-extension'));
  assert.equal(installs.length, 2);
  const [desktop, web] = installs.map(item => item.args);
  assert.deepEqual(desktop.slice(0, 1), ['--install-extension']);
  assert.match(desktop[1], new RegExp(`${path.basename(s.tmpRoot)}/tagent-vsix-[^/]+/t-agent-vscode-${PKG.version}\\.vsix$`));
  assert.deepEqual(desktop.slice(2), ['--force']);
  assert.deepEqual(web.slice(0, 2), ['--extensions-dir', s.webDir]);
  assert.deepEqual(web.slice(2, 3), ['--install-extension']);
  assert.equal(web[4], '--force');
  for (const run of s.executions) {
    assert.ok(Array.isArray(run.args), 'an argument array');
    assert.equal(run.file, shim);
    assert.equal(run.options.shell, undefined, 'no shell');
    assert.equal(run.options.env.SESSION_SECRET, undefined);
  }
  // What `code` was given is the plugin as a package, and the temp folder is gone.
  const packed = readZip(fs.readFileSync(path.join(s.state, 'last.vsix')));
  assert.deepEqual(Object.keys(packed).slice(0, 2), ['[Content_Types].xml', 'extension.vsixmanifest']);
  assert.equal(JSON.parse(packed['extension/package.json']).name, PLUGIN);
  assert.deepEqual(fs.readdirSync(s.tmpRoot), []);
  assert.ok(fs.statSync(s.webDir).isDirectory(), 'the extensions folder of the browser VS Code exists');
});

test('status reads what each VS Code has; a missing `code` is an answer, not an error', async () => {
  const s = setUp();
  const before = await s.installer.status({ plugin: PLUGIN });
  assert.deepEqual(before, { plugin: PLUGIN, extension: { id: 't-agent.t-agent-vscode', version: PKG.version }, cli: { found: true }, targets: {
    desktop: { installed: false, version: null, up_to_date: false }, web: { installed: false, version: null, up_to_date: false } } });
  await s.installer.installExtension({ plugin: PLUGIN, target: 'web' });
  const after = await s.installer.status({ plugin: PLUGIN });
  assert.deepEqual(after.targets.desktop, { installed: false, version: null, up_to_date: false });
  assert.deepEqual(after.targets.web, { installed: true, version: PKG.version, up_to_date: true });
  assert.ok(s.executions.some(item => item.args.includes('--list-extensions') && item.args.includes('--show-versions')));

  const none = setUp({ cli: null });
  assert.deepEqual((await none.installer.status({ plugin: PLUGIN })).cli, { found: false });
  assert.deepEqual((await none.installer.status({ plugin: PLUGIN })).targets, {});
  const broken = setUp({ listFail: true });
  const state = await broken.installer.status({ plugin: PLUGIN });
  assert.equal(state.targets.desktop.error, 'VSCODE_LIST_FAILED');
});

test('one target can be chosen; a bad target, an unknown plugin and a plugin of another kind are refused before anything runs', async () => {
  const s = setUp();
  const desktopOnly = await s.installer.installExtension({ plugin: PLUGIN, target: 'desktop' });
  assert.deepEqual(desktopOnly.results.map(item => item.target), ['desktop']);
  assert.equal(s.executions.filter(item => item.args.includes('--extensions-dir')).length, 0);
  const before = s.executions.length;
  await rejectsCode(s.installer.installExtension({ plugin: PLUGIN, target: 'cloud' }), 'VSCODE_INVALID_TARGET');
  await rejectsCode(s.installer.installExtension({ plugin: 'nothing-here' }), 'VSCODE_PLUGIN_NOT_FOUND');
  await rejectsCode(s.installer.installExtension({ plugin: '../etc' }), 'VSCODE_PLUGIN_NOT_FOUND');
  await rejectsCode(s.installer.installExtension({ plugin: 'email' }), 'VSCODE_PLUGIN_KIND');
  await rejectsCode(s.installer.status({ plugin: 'claude' }), 'VSCODE_PLUGIN_KIND');
  assert.equal(s.executions.length, before);
});

test('without the `code` program the error is VSCODE_NOT_INSTALLED (409) and nothing is written', async () => {
  const s = setUp({ cli: null });
  await assert.rejects(s.installer.installExtension({ plugin: PLUGIN }), error => {
    assert.ok(error instanceof VscodeInstallError);
    assert.deepEqual([error.code, error.statusCode], ['VSCODE_NOT_INSTALLED', 409]);
    assert.match(error.message, /VSCODE_CLI_PATH/);
    return true;
  });
  assert.deepEqual(fs.readdirSync(s.tmpRoot), []);
});

test('a target that fails does not stop the other; when every target fails the error is VSCODE_INSTALL_FAILED (502) with the results', async () => {
  const half = setUp({ fail: 'web' });
  const answer = await half.installer.installExtension({ plugin: PLUGIN });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.results.map(item => [item.target, item.ok]), [['desktop', true], ['web', false]]);
  assert.equal(answer.results[1].error, 'VSCODE_INSTALL_FAILED');
  assert.match(answer.results[1].detail, /Failed Installing Extensions/);

  const all = setUp({ fail: 'all' });
  await assert.rejects(all.installer.installExtension({ plugin: PLUGIN }), error => {
    assert.deepEqual([error.code, error.statusCode], ['VSCODE_INSTALL_FAILED', 502]);
    assert.deepEqual(error.results.map(item => [item.target, item.ok]), [['desktop', false], ['web', false]]);
    return true;
  });
  assert.deepEqual(fs.readdirSync(all.tmpRoot), [], 'the temp folder is removed after a failure too');
});

test('an installed or linked vscode plugin works; one with code or a bad package.json is refused', async () => {
  const s = setUp();
  const put = (name, pkg, { manifest = {} } = {}) => {
    const dir = path.join(s.dataDir, 'plugins', 'vscode', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, version: '1.0.0', kind: 'vscode', description: 'x', ...manifest }));
    fs.writeFileSync(path.join(dir, '.install.json'), JSON.stringify({ name, kind: 'vscode', version: '1.0.0', source: { type: 'git', url: 'https://example.test/x.git', commit: 'a'.repeat(40) } }));
    if (pkg) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  };
  const base = { name: 'theme-demo', publisher: 'acme', version: '2.0.0', engines: { vscode: '^1.60.0' } };
  put('theme-demo', base);
  put('with-code', { ...base, name: 'with-code', main: './x.js' });
  put('no-package', null);
  put('wrong-kind', base, { manifest: { kind: 'notifier' } });
  const answer = await s.installer.installExtension({ plugin: 'theme-demo', target: 'desktop' });
  assert.deepEqual(answer.extension, { id: 'acme.theme-demo', version: '2.0.0' });
  await rejectsCode(s.installer.installExtension({ plugin: 'with-code' }), 'VSCODE_EXTENSION_INVALID');
  await rejectsCode(s.installer.installExtension({ plugin: 'no-package' }), 'VSCODE_EXTENSION_INVALID');
  await rejectsCode(s.installer.installExtension({ plugin: 'wrong-kind' }), 'VSCODE_PLUGIN_KIND');
  // A dev link counts too.
  const linked = newDir('linked');
  fs.writeFileSync(path.join(linked, 'manifest.json'), JSON.stringify({ name: 'dev-ext', version: '1.0.0', kind: 'vscode', description: 'x' }));
  fs.writeFileSync(path.join(linked, 'package.json'), JSON.stringify({ ...base, name: 'dev-ext' }));
  store.writeLinks(s.dataDir, [{ name: 'dev-ext', kind: 'vscode', path: linked, linkedAt: new Date().toISOString() }]);
  assert.equal((await s.installer.installExtension({ plugin: 'dev-ext', target: 'desktop' })).extension.id, 'acme.dev-ext');
});

test('installs run one at a time', async () => {
  const s = setUp();
  let running = 0;
  let overlap = false;
  const slow = createVscodeExtensionInstaller({
    dataDir: s.dataDir, tmpRoot: s.tmpRoot, log: { warn() {} },
    vscode: () => ({ cliContext: async () => ({ cli: shim, env: { PATH: process.env.PATH, FAKE_CODE_DIR: s.state }, user: null }), webExtensionsDir: () => s.webDir }),
    execFileImpl: (file, args, options, callback) => {
      running += 1;
      if (running > 1) overlap = true;
      require('node:child_process').execFile(file, args, options, (...result) => { running -= 1; callback(...result); });
    },
  });
  await Promise.all([slow.installExtension({ plugin: PLUGIN }), slow.installExtension({ plugin: PLUGIN })]);
  assert.equal(overlap, false);
});

// ---------- HTTP and CLI ----------
async function httpSetUp(t, options = {}) {
  const s = setUp(options);
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8'));
  const service = createAttentionService({ db });
  const routes = createAttentionRoutes({ service, vscodeInstaller: s.installer });
  const app = express();
  app.use('/api/attention', routes.bearer);
  app.use(express.json());
  app.use('/api/attention', (req, res, next) => { req.session = { user: { login: 'local' } }; next(); }, routes.router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { routes.closeStreams(); server.close(); db.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { ...s, service, origin, base: `${origin}/api/attention` };
}
const call = async (url, { method = 'GET', body, token } = {}) => {
  const res = await fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cache: res.headers.get('cache-control') };
};

test('routes: GET the state and POST the install; the rules of the other market routes apply', async t => {
  const s = await httpSetUp(t);
  const url = `${s.base}/market/plugins/${PLUGIN}/vscode`;
  const state = await call(url);
  assert.equal(state.status, 200);
  assert.equal(state.cache, 'no-store');
  assert.equal(state.body.cli.found, true);
  const done = await call(url, { method: 'POST', body: { target: 'web' } });
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.results.map(item => [item.target, item.ok]), [['web', true]]);
  assert.equal((await call(url)).body.targets.web.up_to_date, true);
  assert.equal((await call(url, { method: 'POST' })).status, 200, 'no body: both targets');
  assert.deepEqual([(await call(url, { method: 'POST', body: { target: 'x' } })).status, (await call(url, { method: 'POST', body: { target: 'x' } })).body.error], [400, 'VSCODE_INVALID_TARGET']);
  assert.equal((await call(`${s.base}/market/plugins/nothing/vscode`)).status, 404);
  assert.deepEqual((await call(`${s.base}/market/plugins/email/vscode`, { method: 'POST' })).body.error, 'VSCODE_PLUGIN_KIND');

  const market = s.service.createToken({ name: 'plugins', market: true });
  const plain = s.service.createToken({ name: 'plain' });
  const terminal = s.service.issueTerminalToken({ taskId: 1, terminalId: 'a' });
  assert.equal((await call(url, { token: market.token })).status, 200, 'a token with "Can manage plugins"');
  for (const token of [plain.token, terminal.token]) {
    assert.equal((await call(url, { token })).status, 403);
    const denied = await call(url, { method: 'POST', token });
    assert.deepEqual([denied.status, denied.body.error], [403, 'TOKEN_NOT_ALLOWED']);
  }
});

test('routes: a missing `code` is 409 VSCODE_NOT_INSTALLED, a failed install is 502 with the results', async t => {
  const missing = await httpSetUp(t, { cli: null });
  const url = `${missing.base}/market/plugins/${PLUGIN}/vscode`;
  assert.equal((await call(url)).body.cli.found, false);
  const refused = await call(url, { method: 'POST' });
  assert.deepEqual([refused.status, refused.body.error], [409, 'VSCODE_NOT_INSTALLED']);
  const failing = await httpSetUp(t, { fail: 'all' });
  const failed = await call(`${failing.base}/market/plugins/${PLUGIN}/vscode`, { method: 'POST' });
  assert.deepEqual([failed.status, failed.body.error], [502, 'VSCODE_INSTALL_FAILED']);
  assert.deepEqual(failed.body.results.map(item => item.ok), [false, false]);
});

function runCli(args, { env } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, HOME: newDir('cli-home'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

test('CLI: plugins install-vscode <name> [--target T]', async t => {
  const s = await httpSetUp(t);
  const env = { TA_ATTENTION_URL: s.origin, TA_ATTENTION_TOKEN: s.service.createToken({ name: 'cli', market: true }).token };
  const both = await runCli(['plugins', 'install-vscode', PLUGIN], { env });
  assert.equal(both.code, 0, both.stderr);
  assert.match(both.stdout, new RegExp(`Installed t-agent\\.t-agent-vscode ${PKG.version.replace(/\./g, '\\.')} into VS Code\\ndesktop: installed ${PKG.version.replace(/\./g, '\\.')}\\nweb: installed`));
  const json = await runCli(['plugins', 'install-vscode', PLUGIN, '--target', 'web', '--json'], { env });
  assert.deepEqual(JSON.parse(json.stdout).results.map(item => item.target), ['web']);
  assert.equal((await runCli(['plugins', 'install-vscode', PLUGIN, '--target', 'cloud'], { env })).code, 1, 'usage error');
  assert.equal((await runCli(['plugins', 'install-vscode'], { env })).code, 1);
  assert.equal((await runCli(['plugins', 'install-vscode', 'email'], { env })).code === 0, false);
  const denied = await runCli(['plugins', 'install-vscode', PLUGIN], { env: { ...env, TA_ATTENTION_TOKEN: s.service.createToken({ name: 'plain' }).token } });
  assert.equal(denied.code, 2);
});

test('the capability is listed and the plugin kinds know the vscode folder', () => {
  assert.equal(installModule.CAPABILITY, 'attention:vscode-install');
  assert.deepEqual([...store.KINDS], ['listener', 'notifier', 'vscode']);
  assert.equal(store.kindFolder('vscode'), 'vscode');
  assert.equal(store.kindFolder('notifier'), 'notifiers');
  assert.ok(store.builtInNames().has('t-agent-vscode'));
  assert.match(fs.readFileSync(path.join(ROOT, 'routes', 'engine-v1.js'), 'utf8'), /require\('\.\.\/services\/vscode-extension-install'\)\.CAPABILITY/);
});

// Code inside VS Code is for the plugins of this repository only, decided by where the plugin is.
test('the built-in plugin may have code; a plugin that is installed or linked may not, even under its name', async () => {
  const s = setUp();
  await s.installer.installExtension({ plugin: PLUGIN, target: 'desktop' });
  const packed = readZip(fs.readFileSync(path.join(s.state, 'last.vsix')));
  for (const file of ['extension/extension.js', 'extension/java/parse.js', 'extension/java/resolve.js']) assert.ok(packed[file], file);
  assert.match(packed['extension.vsixmanifest'].toString(), /ExtensionKind" Value="workspace"/);

  const write = (folder, name) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ name, version: '9.0.0', kind: 'vscode', description: 'x', builtIn: true }));
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: PLUGIN, publisher: 't-agent', version: '9.0.0', engines: { vscode: '^1.60.0' }, main: './extension.js' }));
    fs.writeFileSync(path.join(folder, 'extension.js'), '');
    // What marks a folder of the data folder as installed.
    fs.writeFileSync(path.join(folder, store.INSTALL_FILE), JSON.stringify({ source: { type: 'git' } }));
  };
  // An installed plugin of another name that carries the built-in extension's name.
  const copy = setUp();
  write(path.join(store.kindDir(copy.dataDir, 'vscode'), 'look-alike'), 'look-alike');
  await rejectsCode(copy.installer.installExtension({ plugin: 'look-alike' }), 'VSCODE_EXTENSION_INVALID');
  // Under the built-in plugin's own name, on an install whose repository does not have it: installed and linked.
  for (const how of ['installed', 'linked']) {
    const dataDir = newDir('data');
    const folder = how === 'installed' ? path.join(store.kindDir(dataDir, 'vscode'), PLUGIN) : newDir('mine');
    write(folder, PLUGIN);
    if (how === 'linked') store.writeLinks(dataDir, [{ name: PLUGIN, kind: 'vscode', path: folder }]);
    const calls = [];
    const installer = createVscodeExtensionInstaller({ dataDir, builtInDir: newDir('builtin'), execFileImpl: (...a) => calls.push(a), vscode: () => ({ cliContext: async () => ({ cli: shim, env: {}, user: null }) }) });
    await rejectsCode(installer.installExtension({ plugin: PLUGIN }), 'VSCODE_EXTENSION_INVALID');
    assert.equal(calls.length, 0, how);
  }
  // A link inside the repository's plugin folder is not a shipped plugin.
  const builtInDir = newDir('builtin');
  const elsewhere = newDir('elsewhere');
  write(elsewhere, 'linked-in');
  fs.mkdirSync(path.join(builtInDir, 'vscode'));
  fs.symlinkSync(elsewhere, path.join(builtInDir, 'vscode', 'linked-in'));
  const installer = createVscodeExtensionInstaller({ dataDir: newDir('data'), builtInDir, vscode: () => ({ cliContext: async () => ({ cli: null }) }) });
  await rejectsCode(installer.status({ plugin: 'linked-in' }), 'VSCODE_EXTENSION_INVALID');
});

test('an installed 0.1.0 shows as having an update', async () => {
  const s = setUp();
  const builtInDir = newDir('old-builtin');
  const old = path.join(builtInDir, 'vscode', PLUGIN);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({ name: PLUGIN, version: '0.1.0', kind: 'vscode', description: 'x' }));
  fs.writeFileSync(path.join(old, 'package.json'), JSON.stringify({ name: PLUGIN, publisher: 't-agent', version: '0.1.0', engines: { vscode: '^1.60.0' } }));
  const env = { PATH: process.env.PATH, FAKE_CODE_DIR: s.state };
  const vscode = () => ({ cliContext: async () => ({ cli: shim, env, user: null }), webExtensionsDir: () => s.webDir });
  await createVscodeExtensionInstaller({ dataDir: s.dataDir, builtInDir: builtInDir, vscode }).installExtension({ plugin: PLUGIN });
  const state = await s.installer.status({ plugin: PLUGIN });
  assert.deepEqual(state.targets.desktop, { installed: true, version: '0.1.0', up_to_date: false });
  assert.deepEqual(state.targets.web, { installed: true, version: '0.1.0', up_to_date: false });
});
