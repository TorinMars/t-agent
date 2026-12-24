#!/usr/bin/env node
// Builds the chrome UI of T-Agent Browser (item 1.4, "Chrome UI status (item 1.4)" in docs/design/browser-app-shell.md) into apps/browser/ui/dist/:
//   ui.js      the React + MUI 9 bundle of apps/browser/ui/entry.jsx (one classic script, esbuild like the page's bundles)
//   i18n.js    the page's language door and Chinese dictionary, as the page loads them: public/js/local-keys.js, i18n.js and i18n-zh-ui.js in this order
//   index.html the page of the UI window (apps/browser/ui/index.html, copied)
//   internal.js, internal.html  the browser's own pages tagent-browser://downloads, history and bookmarks (item 1.5; apps/browser/ui/internal-entry.jsx), served by main/internal-pages.js
//   confirm.js, confirm.html  the confirmation window of extension support (apps/browser/ui/confirm-entry.jsx, main/confirm-window.js)
//   signin.js, signin.html  the HTTP sign-in window (apps/browser/ui/signin-entry.jsx, main/signin-window.js)
//   update.js, update.html  the update dialog (apps/browser/ui/update-entry.jsx, main/update-host.js)
//   overlay.js, overlay.html  the view above a tab an agent session has: take over and the questions (item 2.5; apps/browser/ui/overlay-entry.jsx)
// The output is committed (as public/js/h5-shell.js is), so the app runs without a build step; `node scripts/build-browser-ui.js --check` fails when it is stale.
// `npm run build:browser-ui` runs this file.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const UI = path.join(ROOT, 'apps', 'browser', 'ui');
const OUT = path.join(UI, 'dist');
const I18N_SOURCES = ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js'];

function buildOptions(extra = {}) {
  return {
    absWorkingDir: ROOT,
    entryPoints: { ui: 'apps/browser/ui/entry.jsx', internal: 'apps/browser/ui/internal-entry.jsx', overlay: 'apps/browser/ui/overlay-entry.jsx', confirm: 'apps/browser/ui/confirm-entry.jsx', signin: 'apps/browser/ui/signin-entry.jsx', update: 'apps/browser/ui/update-entry.jsx' },
    bundle: true,
    format: 'iife',
    minify: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    outdir: OUT,
    preserveSymlinks: true, // a git worktree links node_modules: build the same bytes there
    logLevel: 'silent',
    write: false,
    ...extra,
  };
}

// Every output file as Map(file name -> Buffer), not written.
async function buildInMemory() {
  const result = await esbuild.build(buildOptions());
  const files = new Map();
  for (const file of result.outputFiles) files.set(path.basename(file.path), Buffer.from(file.contents));
  // Written with \u escapes: the built file holds no Chinese character, as the rule of test/i18n.test.js asks of everything outside the dictionaries.
  const ascii = text => text.replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  files.set('i18n.js', Buffer.from(ascii(I18N_SOURCES.map(file => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n;\n'))));
  files.set('index.html', fs.readFileSync(path.join(UI, 'index.html')));
  files.set('internal.html', fs.readFileSync(path.join(UI, 'internal.html')));
  files.set('overlay.html', fs.readFileSync(path.join(UI, 'overlay.html')));
  files.set('confirm.html', fs.readFileSync(path.join(UI, 'confirm.html')));
  files.set('signin.html', fs.readFileSync(path.join(UI, 'signin.html')));
  files.set('update.html', fs.readFileSync(path.join(UI, 'update.html')));
  return files;
}

// The names of files whose bytes differ from what is on disk.
async function stale() {
  const files = await buildInMemory();
  return [...files].filter(([name, bytes]) => { try { return !fs.readFileSync(path.join(OUT, name)).equals(bytes); } catch { return true; } }).map(([name]) => name);
}

async function main() {
  if (process.argv.includes('--check')) {
    const names = await stale();
    if (names.length) { console.error(`Stale: ${names.join(', ')}. Run node scripts/build-browser-ui.js`); process.exit(1); }
    return;
  }
  const files = await buildInMemory();
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, bytes] of files) fs.writeFileSync(path.join(OUT, name), bytes);
  if (!process.argv.includes('--quiet')) console.log(`apps/browser/ui/dist: ${[...files].map(([name, bytes]) => `${name} ${Math.round(bytes.length / 1024)} KB`).join(', ')}`);
}

if (require.main === module) main().catch(error => { console.error(error); process.exit(1); });
module.exports = { buildInMemory, stale, OUT };
