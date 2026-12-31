const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { requiresRestart, SERVER_LOADED } = require('../lib/update-impact');

function git(files, before = {}, after = {}) {
  return async args => {
    if (args[0] === 'diff') {
      assert.equal(args[3], 'running');
      return files.join('\0');
    }
    const [ref, file] = args[1].split(':');
    return JSON.stringify((ref === 'running' ? before : after)[file]);
  };
}
test('static assets and release-only metadata do not require a restart', async () => {
  const before = { 'package.json': { version: '1.0.0', dependencies: { a: '1' } },
    'package-lock.json': { version: '1.0.0', packages: { '': { version: '1.0.0' } } },
    'VERSION.json': { app_version: '1.0.0', schema_version: 5 } };
  const after = structuredClone(before);
  after['package.json'].version = after['package-lock.json'].version = after['package-lock.json'].packages[''].version = '1.0.1';
  after['VERSION.json'].app_version = '1.0.1';
  after['VERSION.json'].published_at = 'today';
  assert.equal(await requiresRestart(git(['public/js/h5.js', 'test/new.test.js', ...Object.keys(before)], before, after), 'running', 'target'), false);
});
test('server, build source and dependency changes require restart', async () => {
  for (const file of ['server.js', 'routes/terminal.js', 'scripts/build-page-bundles.js', 'lib/apps-registry.mjs', 'config.js',
    'public/js/page-state.js', 'public/js/task-link.js', 'public/vendor/xterm/addon-unicode11-0.8.0.js']) {
    assert.equal(await requiresRestart(git([file]), 'running', 'target'), true);
  }
  assert.equal(await requiresRestart(git(['package.json'], { 'package.json': { dependencies: { a: '1' } } }, { 'package.json': { dependencies: { a: '2' } } }), 'running', 'target'), true);
  assert.equal(await requiresRestart(git(['VERSION.json'], { 'VERSION.json': { schema_version: 5 } }, { 'VERSION.json': { schema_version: 6 } }), 'running', 'target'), true);
});
test('missing runtime baseline or unreadable metadata requires restart', async () => {
  assert.equal(await requiresRestart(git([]), null, 'target'), true);
  assert.equal(await requiresRestart(git(['package.json']), 'running', 'target'), true);
});

test('the sources of the page bundles do not require a restart', async () => {
  const files = ['scripts/h5-shell/entry.jsx', 'scripts/h5-shell/chat/chat-mount.jsx', 'scripts/h5-shell/page-refresh.mjs', 'public/js/h5-shell.js', 'public/js/chunks/screen-settings.js', 'DESIGN.md', 'docs/design/toast.md'];
  assert.equal(await requiresRestart(git(files), 'running', 'target'), false);
});

// What "no restart" rests on: the server's code loads nothing from the bundle sources, and every module it loads from public/ counts as server code.
test('the server loads nothing from scripts/h5-shell, and what it loads from public/ is listed', () => {
  const root = path.join(__dirname, '..');
  const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const name = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(name);
    return /\.(c|m)?js$/.test(name) ? [name] : [];
  });
  const files = ['server.js', 'config.js', ...['routes', 'services', 'lib', 'db', 'middleware'].flatMap(walk)];
  const loaded = [];
  for (const file of files) {
    for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
      if (/^\s*(\/\/|\*)/.test(line)) continue;
      assert.doesNotMatch(line, /(require|import)\s*\([^)]*h5-shell|\bfrom\s+['"][^'"]*h5-shell|join\([^)]*['"]h5-shell['"]/, file);
      const relative = /require\(\s*['"](?:\.\.?\/)+(public\/[^'"]+)['"]/.exec(line);
      const joined = /require\(\s*path\.join\(__dirname,\s*'\.\.',\s*('public'[^)]*)\)/.exec(line);
      if (relative) loaded.push(relative[1].endsWith('.js') ? relative[1] : `${relative[1]}.js`);
      if (joined) loaded.push(joined[1].split(',').map(part => part.trim().replace(/'/g, '')).join('/'));
    }
  }
  assert.ok(loaded.length >= 3, loaded.join());
  for (const file of loaded) assert.match(file, SERVER_LOADED, file);
});
