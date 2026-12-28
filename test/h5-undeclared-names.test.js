// Every name the page's sources use is declared, imported or a global the page really has ("Undeclared names" in
// docs/design/page-bundles-and-tests.md). esbuild bundles a call of a function that is nowhere declared without a word, so a forgotten import ships and
// throws only when that code first runs (an image added to a chat message, v2.333.0 to v2.337.0).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const root = path.resolve(__dirname, '..');
const words = text => text.trim().split(/\s+/);

// What the browser and the language give a script. Only names in use are listed; a new one is added when the page starts to use it. Browser globals that read
// like ordinary names (name, event, status, open, close, find, stop, top, parent, length, screen ...) stay out: written bare they are nearly always a
// forgotten declaration, and code that means the browser's says window.name.
const BROWSER = new Set(words(`
  undefined NaN Infinity globalThis Array ArrayBuffer Boolean DataView Date Error Float32Array Int16Array Intl JSON Map Math Number Object Promise RegExp Set
  String Symbol TypeError Uint16Array Uint32Array Uint8Array WeakMap WeakSet decodeURIComponent encodeURIComponent parseFloat parseInt
  window self document location history navigator performance crypto caches CSS alert atob btoa fetch matchMedia getComputedStyle innerWidth innerHeight
  setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame queueMicrotask createImageBitmap
  AbortController AudioWorkletNode Blob ClipboardItem CustomEvent DOMMatrixReadOnly DOMParser Element Event EventSource File FileReader FormData HTMLIFrameElement Headers Highlight
  IntersectionObserver MouseEvent MutationObserver Node NodeFilter Request ResizeObserver Response TextDecoder TextEncoder URL URLSearchParams WebSocket
  WheelEvent XMLHttpRequest`));

// The page's own globals: name -> the file that makes it (h5.html loads it, or it is loaded on demand).
const js = name => `public/js/${name}.js`;
const OWN = {
  I18n: js('i18n'), LearnCollect: js('learn-collect'), MindMap: js('mindmap'), Notebook: js('notebook'), OpenLink: js('open-link'), OssDirect: js('oss-direct'),
  TALocalKeys: js('local-keys'), TaskLink: js('task-link'), TAPasskey: js('passkey-codec'), TARestart: js('restart-recover'), TerminalClipboard: js('terminal-clipboard'),
  TerminalFileLinks: js('terminal-file-links'), TerminalGestures: js('terminal-gestures'), TerminalIme: js('terminal-ime'), TerminalImePairs: js('terminal-ime-pairs'),
  TerminalInputLine: js('terminal-input-line'), TerminalKeys: js('terminal-keys'), TerminalOwner: js('terminal-owner'), TerminalProtocol: js('terminal-protocol'),
  TerminalTranslate: js('terminal-translate'), TerminalViewport: js('terminal-viewport'),
  notify: 'scripts/h5-shell/entry.jsx', // window.notify
  MindMapUI: 'package.json', NotebookUI: 'package.json', // the --global-name of their builds
};
// The terminal library (public/vendor/xterm, h5.html).
const VENDOR = new Set(['Terminal', 'FitAddon', 'Unicode11Addon']);
// A file that is also read by Node (CommonJS) may look for its module object.
const COMMONJS = new Set(['module', 'exports', 'require']);
// What Node gives such a file and the browser does not: only where the file asks first (`typeof Buffer`).
const NODE = new Set(['Buffer', 'process']);

// The built bundles of public/js; every other file there is written by hand.
const BUILT = new Set(['h5-shell.js', 'markdown-view.js', 'mindmap-ui.js', 'notebook-ui.js']);

function sources() {
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`);
      else if (/\.(jsx|mjs|js)$/.test(entry.name)) files.push(`${dir}/${entry.name}`);
    }
  };
  for (const dir of ['scripts/h5-shell', 'scripts/mindmap', 'scripts/notebook']) walk(dir);
  for (const name of fs.readdirSync(path.join(root, 'public/js'))) if (name.endsWith('.js') && !BUILT.has(name)) files.push(`public/js/${name}`);
  return files;
}

// The names `code` uses without declaring or importing them: [{ name, line }], one per name; `imports`: its relative imports.
function undeclared(code) {
  const ast = parse(code, { sourceType: 'unambiguous', plugins: ['jsx'] });
  const module = ast.program.sourceType === 'module';
  const imports = ast.program.body.filter(node => node.source && /^\.\.?\//.test(node.source.value)).map(node => node.source.value);
  let names = [];
  traverse(ast, {
    Program(program) {
      names = Object.entries(program.scope.globals).map(([name, node]) => ({ name, line: node.loc.start.line }));
      program.stop();
    },
  });
  const known = name => BROWSER.has(name) || Object.hasOwn(OWN, name) || VENDOR.has(name) || (!module && (COMMONJS.has(name) || (NODE.has(name) && code.includes(`typeof ${name} `))));
  return { imports, names: names.filter(({ name }) => !known(name)) };
}

test('every name the page uses is declared, imported or a global of the page', () => {
  const queue = sources();
  const seen = new Set(queue);
  assert.ok(queue.length > 450, `found ${queue.length} files`);
  const problems = [];
  for (const file of queue) { // it grows: the shared files of lib/ and services/ that the page bundles are checked too
    const { imports, names } = undeclared(fs.readFileSync(path.join(root, file), 'utf8'));
    for (const { name, line } of names) problems.push(`${file}:${line} ${name}`);
    for (const specifier of imports) {
      const target = path.posix.join(path.posix.dirname(file), specifier);
      if (!seen.has(target) && /^(lib|services)\//.test(target)) { seen.add(target); queue.push(target); }
    }
  }
  assert.ok(seen.has('lib/own-link.js') && seen.has('services/attention-schedule.js'), 'the shared files are read');
  assert.deepEqual(problems, [], `Used but never declared or imported (it throws when that code runs):\n${problems.join('\n')}\n`);
});

test('the check sees a missing import wherever a name is used', () => {
  const found = code => undeclared(code).names.map(({ name, line }) => `${line} ${name}`);
  assert.deepEqual(found("import { t } from './common.jsx';\nexport const Picture = ({ image }) => <img title={t('Image')} alt={keep(image.name)} />;"), ['2 keep']);
  assert.deepEqual(found("import Box from 'x';\nexport const A = () => <Box><Icon name=\"close\" /></Box>;"), ['2 Icon'], 'a component');
  assert.deepEqual(found("import Box from 'x';\nexport const A = () => <Menus.Item sx={{ ...ROW }} />;").sort(), ['2 Menus', '2 ROW'], 'a member and a spread');
  assert.deepEqual(found('export function a(list) {\n  count = list.length;\n}'), ['2 count'], 'an assignment');
  assert.deepEqual(found('export const a = () => event.target;'), ['1 event'], 'a browser global that reads like an ordinary name');
  assert.deepEqual(found("import x from 'x';\nmodule.exports = x;"), ['2 module'], 'module is not there in an ES module');
  assert.deepEqual(found('function a({ b, c: [d] }, ...e) { for (const f of e) label: { b(d, f); break label; } }\nif (typeof module !== "undefined") module.exports = { a };'), []);
  assert.deepEqual(found('module.exports = text => Buffer.byteLength(text);'), ['1 Buffer'], 'a name of Node only');
  assert.deepEqual(found("module.exports = text => (typeof Buffer !== 'undefined' ? Buffer.byteLength(text) : text.length);"), [], 'asked for first');
  assert.deepEqual(found("export const a = () => <main data-x=\"1\"><svg.b /></main>;"), ['1 svg'], 'plain elements and attributes are no names');
});

test("the page's own globals exist", () => {
  for (const [name, file] of Object.entries(OWN)) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(text, file === 'package.json' ? new RegExp(`--global-name=${name}\\b`) : new RegExp(`(^const |\\.)${name} = `, 'm'), `${file} makes ${name}`);
  }
});
