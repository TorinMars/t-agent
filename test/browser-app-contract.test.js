// The files the server and T-Agent Browser must agree on: copies in lib/browser-app-contract/, kept by scripts/sync-browser-app-contract.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, parseArgs, FILES } = require('../scripts/sync-browser-app-contract');
const { run: checkPin } = require('../scripts/browser-app-pin');
const { readPin } = require('../services/browser-app-fetch');

const ROOT = path.join(__dirname, '..');
const CONTRACT = path.join(ROOT, 'lib', 'browser-app-contract');
const FROZEN = path.join(ROOT, 'apps', 'browser');
const read = file => fs.readFileSync(file, 'utf8');

test('the copies load, and require only each other and Node', () => {
  for (const name of FILES) {
    require(path.join(CONTRACT, name));
    for (const [, id] of read(path.join(CONTRACT, name)).matchAll(/require\(['"]([^'"]+)['"]\)/g)) {
      assert.ok(id.startsWith('node:') || FILES.includes(`${id.replace(/^\.\//, '')}.js`), `${name} requires ${id}`);
    }
  }
});

test('the server loads nothing from apps/browser', () => {
  const sources = ['server.js'];
  for (const folder of ['services', 'routes', 'lib']) {
    for (const file of fs.readdirSync(path.join(ROOT, folder), { recursive: true })) {
      if (/\.[cm]?js$/.test(file)) sources.push(path.join(folder, file));
    }
  }
  const found = [];
  for (const file of sources) {
    for (const [, id] of read(path.join(ROOT, file)).matchAll(/(?:\brequire\(|\bimport\(|\bfrom\s)\s*['"`](\.[^'"`]*)['"`]/g)) {
      const target = path.resolve(ROOT, path.dirname(file), id);
      if (target === FROZEN || target.startsWith(FROZEN + path.sep)) found.push(`${file}: ${id}`);
    }
  }
  assert.deepEqual(found, []);
});

// A temporary t-agent root (`root`) and t-browser folder (`browser`) with made-up file contents.
function folders(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-app-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'agent');
  const browser = path.join(dir, 'browser');
  fs.mkdirSync(path.join(browser, 'main'), { recursive: true });
  fs.mkdirSync(root);
  for (const name of FILES) fs.writeFileSync(path.join(browser, 'main', name), `// ${name}\n`);
  const lines = [];
  const call = options => {
    lines.length = 0;
    return run({ env: {}, root, log: line => lines.push(line), error: line => lines.push(line), ...options });
  };
  return { root, browser, lines, call, copy: name => path.join(root, 'lib', 'browser-app-contract', name) };
}

test('check names missing and differing copies, write brings them in sync', t => {
  const { browser, lines, call, copy } = folders(t);
  assert.equal(call({ check: true, from: browser }), 1);
  for (const name of FILES) assert.ok(lines.includes(`missing: lib/browser-app-contract/${name}`), name);
  assert.equal(fs.existsSync(copy(FILES[0])), false, 'check writes nothing');

  assert.equal(call({ from: browser }), 0);
  assert.equal(call({ check: true, from: browser }), 0);
  assert.ok(lines.includes(`source: ${path.join(browser, 'main')}`));

  fs.writeFileSync(copy('tab-model.js'), 'edited\n');
  assert.equal(call({ check: true, env: { T_BROWSER_DIR: browser } }), 1);
  assert.deepEqual(lines.slice(1), ['differs: lib/browser-app-contract/tab-model.js']);
  assert.equal(call({ env: { T_BROWSER_DIR: browser } }), 0);
  assert.equal(read(copy('tab-model.js')), '// tab-model.js\n');
});

test('without a folder nothing is taken as the source', t => {
  const { lines, call, copy } = folders(t);
  assert.equal(call({}), 2);
  assert.match(lines[0], /--from/);
  assert.equal(fs.existsSync(copy('tab-model.js')), false);
});

test('a folder without the files is refused and nothing is written', t => {
  const { browser, lines, call, copy } = folders(t);
  assert.equal(call({ from: path.join(browser, 'nowhere') }), 2);
  fs.rmSync(path.join(browser, 'main', 'bookmarks.js'));
  assert.equal(call({ from: browser }), 2);
  assert.match(lines[0], /missing in .*: bookmarks\.js/);
  assert.equal(fs.existsSync(copy('tab-model.js')), false);
});

test('the command line takes --check and --from', () => {
  assert.deepEqual(parseArgs(['--check', '--from', '/x']), { check: true, from: '/x' });
  assert.equal(parseArgs(['--from']), null);
  assert.equal(parseArgs(['--chek']), null);
});

// T_BROWSER_DIR: a t-browser checkout or an unpacked release archive. Only the pinned release's version has to be equal.
const source = process.env.T_BROWSER_DIR;
const atPin = () => { try { return JSON.parse(read(path.join(source, 'package.json'))).version === readPin(ROOT).version; } catch { return false; } };

test('the copies equal the pinned t-browser source', { skip: (!source || !atPin()) && 'set T_BROWSER_DIR to the source of the pinned release' }, () => {
  for (const name of FILES) assert.equal(read(path.join(CONTRACT, name)), read(path.join(source, 'main', name)), name);
});

test('the committed pin is valid', async () => {
  const lines = [];
  assert.equal(await checkPin({ check: true, log: line => lines.push(line), error: line => lines.push(line) }), 0, lines.join('\n'));
  assert.match(lines[0], /^browser-app\.pin\.json: TorinMars\/t-browser v\d+\.\d+\.\d+/);
});
