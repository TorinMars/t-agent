'use strict';
// The browser's own tap highlight is off for the whole page ("The browser's tap highlight" in docs/design/page-shell.md).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const BUILT = new Set(['h5-shell.js', 'markdown-view.js', 'mindmap-ui.js', 'notebook-ui.js']);

function walk(folder) {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const file = `${folder}/${entry.name}`;
    return entry.isDirectory() ? walk(file) : [file];
  });
}

test('public/css/h5.css turns the tap highlight off on the whole page', () => {
  const css = read('public/css/h5.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /(^|\n)\s*(html|:root)\s*\{[^{}]*-webkit-tap-highlight-color\s*:\s*transparent\s*[;}]/);
});

test('no source of the page gives the tap highlight a colour', () => {
  const files = [
    ...walk('scripts/h5-shell'),
    'public/css/h5.css',
    ...fs.readdirSync(path.join(root, 'public/js')).filter(name => name.endsWith('.js') && !BUILT.has(name)).map(name => `public/js/${name}`),
  ];
  // Both spellings: the CSS property, and the camel case of a style object or an element's style.
  const setting = /(?:-webkit-tap-highlight-color|[Ww]ebkitTapHighlightColor)['"]?\s*[:=,]\s*([^;,}\n)]+)/g;
  const other = files.flatMap(file => [...read(file).matchAll(setting)]
    .filter(match => !/^['"`]?transparent['"`]?(\s*!important)?$/.test(match[1].trim()))
    .map(match => `${file}: ${match[0]}`));
  assert.deepEqual(other, []);
});
