#!/usr/bin/env node
// Builds the page's React bundle with esbuild code splitting (ES modules), so the lazy screens share their code in chunks the browser loads once:
//
// - public/js/h5-shell.js: the Material UI shell (scripts/h5-shell/entry.jsx), a `<script type="module">` of public/h5.html. It draws the first
//   screen; the screens that open on demand (Settings, T-Attention, the design and file sheets, see scripts/h5-shell/lazy-screens.jsx) are
//   `import()`ed when first opened.
// - public/js/chunks/*.js: the shared code and the lazy screens. Their file names are stable (no content hash), so one edit does not rename the files
//   that import it: a lazy screen is named after its entry module (`screen-settings.js`), shared code `shared-<slug>.js` after its largest input (see
//   `finalNames`). The modules ask for each other by the absolute /js/chunks/ URLs without ?v=; lib/static-assets.js adds the content hash with an
//   import map. This folder is emptied first, so it holds exactly the chunks of the current build. Only releases commit the built files.
//
// `npm run build:h5-shell` runs this file. Options: --metafile=<file> writes esbuild's metafile; --quiet.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'js');
const CHUNKS = path.join(OUT, 'chunks');
// The esbuild options of the real build, once: the freshness test (test/page-bundles-fresh.test.js) and the test runner (scripts/run-tests.js, the
// load records) build with the same options in memory and compare with the files on disk.
function buildOptions(extra = {}) {
  return {
    absWorkingDir: ROOT,
    entryPoints: { 'h5-shell': 'scripts/h5-shell/entry.jsx' },
    bundle: true,
    splitting: true,
    format: 'esm',
    minify: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    outdir: OUT,
    entryNames: '[name]',
    // The hash keeps esbuild's own names apart; `finalize` then renames every chunk and rewrites the imports to the final names.
    chunkNames: 'chunks/[name]-[hash]',
    publicPath: '/js/',
    metafile: true,
    // The paths of the inputs decide the bytes and the names of the chunks. A git worktree links node_modules to the main checkout, and without this
    // option esbuild resolves each dependency to that real path (../../../node_modules/...), so the same sources would build to other files there.
    // With it the paths stay node_modules/..., and every checkout builds the same bytes.
    preserveSymlinks: true,
    ...extra,
  };
}

const HASHED_CHUNK = /^(.*\/chunks\/)([\w.-]+)-[A-Z0-9]{8}\.js$/; // esbuild's `[name]-[hash]`, as a key of metafile.outputs
const HASHED_URL = /\/js\/chunks\/[\w.-]+-[A-Z0-9]{8}\.js/g; // the specifier of a chunk in an output
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The slug of a shared chunk: its largest input (by the bytes it has in the output; ties: path order). A file of node_modules is
// `<package>-<file base name>` (`@x/y` is `x-y`; a base name `index` is dropped), another file its base name without the extension.
function sharedSlug(inputs) {
  const [largest] = Object.entries(inputs || {}).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput || byCode(a[0], b[0]));
  if (!largest) return 'runtime'; // no source of its own: esbuild's runtime helpers
  const parts = largest[0].split('/');
  const base = parts[parts.length - 1].replace(/\.[^.]*$/, '');
  const at = parts.lastIndexOf('node_modules');
  let slug = base;
  if (at >= 0) {
    const name = parts[at + 1].startsWith('@') ? `${parts[at + 1].slice(1)}-${parts[at + 2]}` : parts[at + 1];
    slug = base === 'index' ? name : `${name}-${base}`;
  }
  return slug.replace(/[^\w.-]/g, '-');
}

// The final name of every chunk of a metafile: Map(key of metafile.outputs -> final key). A lazy screen or module (a chunk with `entryPoint`) keeps
// esbuild's name without the hash; shared code is `shared-<slug>.js`. When several chunks would get one name, each of them gets the first 6 hex
// digits of the SHA-256 of its sorted input paths (not an order number: names must not swap between builds).
function finalNames(metafile) {
  const chunks = [];
  for (const [key, output] of Object.entries(metafile.outputs)) {
    const match = HASHED_CHUNK.exec(key);
    if (match) chunks.push({ key, dir: match[1], name: output.entryPoint ? match[2] : `shared-${sharedSlug(output.inputs)}`, inputs: output.inputs });
  }
  const counts = new Map();
  for (const chunk of chunks) counts.set(chunk.name, (counts.get(chunk.name) || 0) + 1);
  const names = new Map();
  const taken = new Set(Object.keys(metafile.outputs).filter(key => !HASHED_CHUNK.test(key)));
  for (const chunk of chunks) {
    const suffix = counts.get(chunk.name) > 1
      ? `-${crypto.createHash('sha256').update(Object.keys(chunk.inputs || {}).sort().join('\n')).digest('hex').slice(0, 6)}`
      : '';
    const key = `${chunk.dir}${chunk.name}${suffix}.js`;
    if (taken.has(key)) throw new Error(`two outputs of the page bundles are named ${key}`);
    taken.add(key);
    names.set(chunk.key, key);
  }
  return names;
}

// esbuild's result (write: false) turned into the final files: the chunks renamed, every specifier of a chunk in every output rewritten (by the
// exact map of old URL to new URL), and the metafile speaking of the final names. { metafile, files: Map(repository path -> Buffer) }.
function finalize(result) {
  const names = finalNames(result.metafile);
  const urlOf = key => key.replace(/^.*?public\//, '/');
  const urls = new Map([...names].map(([from, to]) => [urlOf(from), urlOf(to)]));
  const rename = key => names.get(key) || key;
  const files = new Map();
  for (const file of result.outputFiles) {
    const key = path.relative(ROOT, file.path).split(path.sep).join('/');
    const text = Buffer.from(file.contents).toString('utf8').replace(HASHED_URL, url => urls.get(url) || url);
    files.set(rename(key), Buffer.from(text));
  }
  const outputs = {};
  for (const [key, output] of Object.entries(result.metafile.outputs)) {
    const imports = (output.imports || []).map(entry => ({ ...entry, path: rename(entry.path) }));
    outputs[rename(key)] = { ...output, imports, bytes: files.has(rename(key)) ? files.get(rename(key)).length : output.bytes };
  }
  return { metafile: { ...result.metafile, outputs }, files };
}

async function bundle(extra) {
  return finalize(await esbuild.build(buildOptions({ ...extra, write: false })));
}

// Builds the bundles without writing a file. Resolves { metafile, files: Map(repository path -> Buffer) } (the paths are the keys of
// metafile.outputs, for example "public/js/chunks/screen-settings.js").
async function buildInMemory() {
  return bundle({ logLevel: 'silent' });
}

async function build() {
  const args = process.argv.slice(2);
  const metafileArg = args.find(arg => arg.startsWith('--metafile='));
  const quiet = args.includes('--quiet');
  const { metafile, files } = await bundle({ logLevel: quiet ? 'error' : 'warning' });
  fs.rmSync(CHUNKS, { recursive: true, force: true });
  for (const [rel, contents] of files) {
    const file = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  if (metafileArg) fs.writeFileSync(metafileArg.slice('--metafile='.length), JSON.stringify(metafile));
  if (!quiet) report(metafile);
}

// The files the browser loads with each entry before it runs (its static imports, followed through), and their sizes.
function report(metafile) {
  const outputs = metafile.outputs;
  const name = file => path.relative(ROOT, path.resolve(ROOT, file));
  const statics = file => (outputs[file].imports || []).filter(entry => entry.kind === 'import-statement').map(entry => entry.path);
  for (const entry of Object.keys(outputs).filter(file => outputs[file].entryPoint)) {
    const seen = new Set();
    const visit = file => { if (seen.has(file)) return; seen.add(file); for (const next of statics(file)) visit(next); };
    visit(entry);
    const bytes = [...seen].reduce((sum, file) => sum + outputs[file].bytes, 0);
    console.log(`${name(entry)}: ${seen.size} file(s) before it runs, ${bytes} bytes`);
  }
  const lazy = Object.keys(outputs).filter(file => file.endsWith('.js') && !outputs[file].entryPoint);
  console.log(`${lazy.length} chunk(s) in ${name(CHUNKS)}`);
}

if (require.main === module) build().catch(error => { console.error(error.message || error); process.exit(1); });

module.exports = { buildOptions, buildInMemory, finalNames, finalize, sharedSlug, ROOT, OUT, CHUNKS };
