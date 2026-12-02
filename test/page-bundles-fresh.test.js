// The committed page bundles (public/js/h5-shell.js, public/js/agent-chat-ui.js, public/js/chunks/*.js) are derived files: this test builds them in
// memory from the sources, with the options of the real build (scripts/build-page-bundles.js), and requires the files on disk to be exactly that.
// It is what lets the test runner select no browser script for a changed build output ("Page bundles and chunks" and "Test runner" in
// docs/design/page-bundles-and-tests.md). It reads nothing from the cache and does not depend on the runner, so the plain `node --test test/*.test.js`
// of CI runs it too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildInMemory, ROOT, CHUNKS } = require('../scripts/build-page-bundles');

const REBUILD = 'rm -f public/js/chunks/*.js && npm run build:h5-shell';

test('the bundles on disk are exactly what the sources build to, and public/js/chunks holds no other file', async () => {
  const { files } = await buildInMemory();
  const problems = [];
  for (const [rel, contents] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    let disk = null;
    try { disk = fs.readFileSync(path.join(ROOT, rel)); } catch { /* reported below */ }
    if (!disk) problems.push(`${rel}: missing on disk`);
    else if (!disk.equals(contents)) problems.push(`${rel}: differs from the build of the current sources`);
  }
  const expected = new Set([...files.keys()].map(rel => path.basename(rel)));
  for (const name of fs.readdirSync(CHUNKS)) {
    if (name.endsWith('.js') && !expected.has(name)) problems.push(`public/js/chunks/${name}: not a chunk of the current build`);
  }
  assert.deepEqual(problems, [], `The page bundles are out of date; run: ${REBUILD}\n`);
});
