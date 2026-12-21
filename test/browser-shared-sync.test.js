// The modules shared by the Chrome extension and the T-Agent Browser app live in lib/browser-shared/; the extension
// (loaded unpacked from extensions/chrome/) holds byte-identical copies made by scripts/sync-browser-shared.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

test('the extension copies of the shared modules are identical to lib/browser-shared/', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-browser-shared.js'), '--check'], { stdio: 'pipe' });
});

test('the shared modules load as ES modules from lib/browser-shared/', async () => {
  const wire = await import(path.join(ROOT, 'lib', 'browser-shared', 'wire.js'));
  const site = await import(path.join(ROOT, 'lib', 'browser-shared', 'site.js'));
  assert.ok(wire.FEATURE);
  assert.equal(typeof site.siteOf, 'function');
});
