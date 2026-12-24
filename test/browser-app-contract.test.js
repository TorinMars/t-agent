// The files the server and T-Agent Browser must agree on: copies in lib/browser-app-contract/, kept by scripts/sync-browser-app-contract.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, parseArgs, FILES } = require('../scripts/sync-browser-app-contract');

const ROOT = path.join(__dirname, '..');
const CONTRACT = path.join(ROOT, 'lib', 'browser-app-contract');
const read = file => fs.readFileSync(file, 'utf8');

test('the copies load, and require only each other and Node', () => {
  for (const name of FILES) {
    require(path.join(CONTRACT, name));
    for (const [, id] of read(path.join(CONTRACT, name)).matchAll(/require\(['"]([^'"]+)['"]\)/g)) {
      assert.ok(id.startsWith('node:') || FILES.includes(`${id.replace(/^\.\//, '')}.js`), `${name} requires ${id}`);
    }
  }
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

test('without a folder nothing is compared or written, and it says how to name one', t => {
  const { lines, call, copy } = folders(t);
  assert.equal(call({}), 2);
  assert.match(lines[0], /--from <dir> or T_BROWSER_DIR/);
  assert.equal(fs.existsSync(copy('diag-scrub.js')), false);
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

// Comment lines may differ: t-browser names its own paths in them.
const code = file => read(file).split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
const checkout = process.env.T_BROWSER_DIR;

test('the copies hold the code of a real t-browser checkout', { skip: !checkout && 'set T_BROWSER_DIR to a t-browser checkout' }, () => {
  for (const name of FILES) assert.equal(code(path.join(CONTRACT, name)), code(path.join(checkout, 'main', name)), name);
});
