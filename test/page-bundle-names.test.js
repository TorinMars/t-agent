// The final file names of the page's chunks (scripts/build-page-bundles.js, `finalNames` and `finalize`): stable names without a content hash, so one
// edit of shared code does not rename the files that import it ("Page bundles and chunks" in docs/design/page-bundles-and-tests.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { finalNames, finalize, sharedSlug, ROOT } = require('../scripts/build-page-bundles');

const input = bytesInOutput => ({ bytesInOutput });
const chunk = (inputs, extra = {}) => ({ inputs, imports: [], bytes: 1, ...extra });
const names = outputs => [...finalNames({ outputs }).values()];
const suffix = paths => crypto.createHash('sha256').update([...paths].sort().join('\n')).digest('hex').slice(0, 6);

test('a shared chunk is named after its largest input, a node_modules file after its package too', () => {
  assert.equal(sharedSlug({ 'scripts/h5-shell/small.js': input(1), 'scripts/h5-shell/TopLayer.jsx': input(9) }), 'TopLayer');
  assert.equal(sharedSlug({ 'node_modules/@mui/material/Card/Card.js': input(5) }), 'mui-material-Card');
  assert.equal(sharedSlug({ 'node_modules/@lezer/css/dist/index.js': input(5) }), 'lezer-css', 'index is dropped');
  assert.equal(sharedSlug({ 'node_modules/a/node_modules/@b/c/x y+z.mjs': input(5) }), 'b-c-x-y-z', 'the last node_modules, other characters become -');
  assert.equal(sharedSlug({ 'node_modules/react-dom/cjs/react-dom-client.production.js': input(5) }), 'react-dom-react-dom-client.production');
  assert.equal(sharedSlug({ 'b.js': input(5), 'a.js': input(5) }), 'a', 'a tie goes to the path order');
  assert.equal(sharedSlug({}), 'runtime', 'the runtime helpers of esbuild have no source');
});

test('a lazy screen keeps its name, shared code is shared-<slug>, and equal names all get a suffix from their inputs', () => {
  const outputs = {
    'public/js/h5-shell.js': chunk({ 'scripts/h5-shell/entry.jsx': input(1) }, { entryPoint: 'scripts/h5-shell/entry.jsx' }),
    'public/js/chunks/screen-settings-ABCD2345.js': chunk({ 'scripts/h5-shell/screen-settings.jsx': input(1) }, { entryPoint: 'scripts/h5-shell/screen-settings.jsx' }),
    'public/js/chunks/chunk-AAAAAAAA.js': chunk({ 'node_modules/@mui/material/Card/Card.js': input(5) }),
    'public/js/chunks/chunk-BBBBBBBB.js': chunk({ 'a/model.js': input(5) }),
    'public/js/chunks/chunk-CCCCCCCC.js': chunk({ 'b/model.js': input(5), 'b/other.js': input(1) }),
  };
  const got = finalNames({ outputs });
  assert.equal(got.get('public/js/chunks/screen-settings-ABCD2345.js'), 'public/js/chunks/screen-settings.js');
  assert.equal(got.get('public/js/chunks/chunk-AAAAAAAA.js'), 'public/js/chunks/shared-mui-material-Card.js');
  assert.equal(got.get('public/js/chunks/chunk-BBBBBBBB.js'), `public/js/chunks/shared-model-${suffix(['a/model.js'])}.js`);
  assert.equal(got.get('public/js/chunks/chunk-CCCCCCCC.js'), `public/js/chunks/shared-model-${suffix(['b/model.js', 'b/other.js'])}.js`);
  assert.ok(!got.has('public/js/h5-shell.js'), 'the entry keeps its name');
  // The names do not depend on the order of the outputs or on esbuild's hashes.
  const reversed = Object.fromEntries(Object.entries(outputs).reverse().map(([key, value]) => [key.replace(/-AAAAAAAA|-BBBBBBBB|-CCCCCCCC/, match => ({ '-AAAAAAAA': '-QQQQQQQQ', '-BBBBBBBB': '-RRRRRRRR', '-CCCCCCCC': '-SSSSSSSS' })[match]), value]));
  assert.deepEqual(names(reversed).sort(), [...got.values()].sort());
});

test('two outputs that still have one name fail the build', () => {
  const same = { 'a/x.js': input(5) };
  assert.throws(() => finalNames({ outputs: { 'public/js/chunks/chunk-AAAAAAAA.js': chunk(same), 'public/js/chunks/chunk-BBBBBBBB.js': chunk(same) } }), /two outputs/);
});

test('finalize rewrites exactly the specifiers of the chunks, in every output, and speaks of the final names in the metafile', () => {
  const file = (rel, text) => ({ path: path.join(ROOT, rel), contents: Buffer.from(text) });
  const result = {
    outputFiles: [
      file('public/js/h5-shell.js', 'import"/js/chunks/chunk-AAAAAAAA.js";const a=()=>import("/js/chunks/screen-x-ABCD2345.js");const s="/js/chunks/other-ZZZZZZZZ.js";'),
      file('public/js/chunks/chunk-AAAAAAAA.js', 'export const a=1;'),
      file('public/js/chunks/screen-x-ABCD2345.js', 'import"/js/chunks/chunk-AAAAAAAA.js";'),
    ],
    metafile: {
      inputs: {},
      outputs: {
        'public/js/h5-shell.js': chunk({ 'a/entry.js': input(1) }, { entryPoint: 'a/entry.js', imports: [{ path: 'public/js/chunks/chunk-AAAAAAAA.js', kind: 'import-statement' }, { path: 'public/js/chunks/screen-x-ABCD2345.js', kind: 'dynamic-import' }] }),
        'public/js/chunks/chunk-AAAAAAAA.js': chunk({ 'a/lib.js': input(3) }),
        'public/js/chunks/screen-x-ABCD2345.js': chunk({ 'a/x.js': input(2) }, { entryPoint: 'a/x.js', imports: [{ path: 'public/js/chunks/chunk-AAAAAAAA.js', kind: 'import-statement' }] }),
      },
    },
  };
  const { metafile, files } = finalize(result);
  assert.equal(files.get('public/js/h5-shell.js').toString(), 'import"/js/chunks/shared-lib.js";const a=()=>import("/js/chunks/screen-x.js");const s="/js/chunks/other-ZZZZZZZZ.js";', 'an address of no chunk stays');
  assert.equal(files.get('public/js/chunks/screen-x.js').toString(), 'import"/js/chunks/shared-lib.js";');
  assert.deepEqual([...files.keys()].sort(), ['public/js/chunks/screen-x.js', 'public/js/chunks/shared-lib.js', 'public/js/h5-shell.js']);
  assert.deepEqual(Object.keys(metafile.outputs).sort(), [...files.keys()].sort());
  assert.deepEqual(metafile.outputs['public/js/h5-shell.js'].imports.map(entry => entry.path), ['public/js/chunks/shared-lib.js', 'public/js/chunks/screen-x.js']);
  assert.equal(metafile.outputs['public/js/h5-shell.js'].bytes, files.get('public/js/h5-shell.js').length);
});
