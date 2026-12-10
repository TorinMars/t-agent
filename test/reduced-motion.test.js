// The page reads the system's "reduce motion" setting in one place ("Motion" in docs/design/page-motion.md): scripts/h5-shell/motion.mjs
// for code and `sx` blocks (`prefersReducedMotion`, `useReducedMotion`, `REDUCED`), and the global rule of public/css/h5.css for CSS. A new file that
// asks the media query itself would follow its own rule (and miss the theme's), so this test fails on any other mention in code.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ALLOWED = new Set(['scripts/h5-shell/motion.mjs', 'public/css/h5.css']);
// Built bundles and vendored files: their sources are scanned instead.
const BUILT = /^public\/js\/(h5-shell|mindmap-ui|notebook-ui|markdown-view)\.js$|^public\/js\/chunks\//;

function walk(dir) {
  const out = [];
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(relative));
    else if (/\.(js|mjs|jsx|css|html)$/.test(entry.name)) out.push(relative);
  }
  return out;
}
const sources = () => [...walk('public/js'), ...walk('public/css'), ...fs.readdirSync(path.join(ROOT, 'public')).filter(name => name.endsWith('.html')).map(name => `public/${name}`),
  ...walk('scripts/h5-shell'), ...walk('scripts/mindmap'), ...walk('scripts/notebook')].filter(file => !BUILT.test(file));
// Code and CSS without comments, lines kept (a comment may name the setting).
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' ')).split('\n').map(line => line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');

test('only motion.mjs and the global rule of h5.css read prefers-reduced-motion', () => {
  const found = [];
  for (const file of sources()) {
    if (ALLOWED.has(file)) continue;
    strip(fs.readFileSync(path.join(ROOT, file), 'utf8')).split('\n').forEach((line, index) => {
      if (/prefers-reduced-motion/.test(line)) found.push(`${file}:${index + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(found, [], 'Read the setting through scripts/h5-shell/motion.mjs (prefersReducedMotion, useReducedMotion, REDUCED) or rely on the global rule '
    + 'of public/css/h5.css ("Motion" in docs/design/page-motion.md).');
});

test('the global rule of h5.css stops every transition and animation but the named exceptions', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public/css/h5.css'), 'utf8');
  const block = /@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/.exec(css);
  assert.ok(block, 'the global block is there');
  for (const want of ['transition-duration: 0s !important', 'animation-duration: 0s !important', 'animation-iteration-count: 1 !important', 'scroll-behavior: auto !important']) {
    assert.ok(block[1].includes(want), want);
  }
  for (const keep of ['[data-motion="keep"]', '.MuiCircularProgress-root', '.nb-spinner', '.xterm']) assert.ok(block[1].includes(keep), `exception ${keep}`);
});

test('every React root of the page draws with PageTheme (the theme that follows the setting)', () => {
  const shell = walk('scripts/h5-shell').filter(file => /\.jsx$/.test(file));
  const bare = shell.filter(file => file !== 'scripts/h5-shell/PageTheme.jsx' && /<ThemeProvider\b/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
  assert.deepEqual(bare, [], 'use <PageTheme> (PageTheme.jsx) instead of a ThemeProvider with the fixed theme');
});

test('a phone sheet from the bottom is a BottomSheet (the finger can close it), never a bare Drawer from the bottom', () => {
  const bare = walk('scripts/h5-shell').filter(file => /\.jsx$/.test(file) && file !== 'scripts/h5-shell/BottomSheet.jsx'
    && /anchor=(["']|\{["'])bottom/.test(strip(fs.readFileSync(path.join(ROOT, file), 'utf8'))));
  assert.deepEqual(bare, [], 'use <BottomSheet> (BottomSheet.jsx; "Bottom sheets" in docs/design/page-dialogs.md)');
});
