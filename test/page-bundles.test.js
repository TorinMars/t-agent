// The page's ES module bundles (scripts/build-page-bundles.js): public/js/h5-shell.js with its chunks in
// public/js/chunks. What the first screen downloads stays small, the screens that open on demand are not part of it, React and highlight.js exist
// once, the chunk names are stable, and lib/static-assets.js preloads the chunks and names each by its content hash in an import map.
const test = require('node:test');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStaticAssets } = require('../lib/static-assets');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const CHUNKS = path.join(PUBLIC, 'js', 'chunks');
const LONG = 'public, max-age=31536000, immutable';
const read = urlPath => fs.readFileSync(path.join(PUBLIC, urlPath), 'utf8');
// The /js/ URLs a module imports: statically (import … from "…" / import "…") and dynamically (import("…")).
const importsOf = source => ({
  statics: [...source.matchAll(/(?:^|;)\s*import\s*(?:[^"'();]*?from\s*)?"(\/js\/[^"]+)"/g)].map(match => match[1]),
  dynamics: [...source.matchAll(/\bimport\("(\/js\/[^"]+)"\)/g)].map(match => match[1]),
});
// The files a module needs before it runs: itself and its static imports, followed through.
function eagerFiles(urlPath) {
  const seen = new Set();
  const visit = url => { if (seen.has(url)) return; seen.add(url); importsOf(read(url)).statics.forEach(visit); };
  visit(urlPath);
  return [...seen];
}

test('the first screen loads the shell and a few chunks, much less than the old single bundle, without the screens that open on demand', () => {
  const eager = eagerFiles('/js/h5-shell.js');
  assert.ok(eager.length <= 4, `the shell and at most three chunks: ${eager}`);
  // The byte limit of the first screen (762 KiB) was cancelled on 2026-11-30 at the user's request; the chunk count and the screens that stay out of it are still checked.
  const text = eager.map(read).join('\n');
  for (const [marker, screen] of [['h5-usage-layout', 'the Usage data group'], ['.MuiSwitch-switchBase,.MuiCheckbox-root', 'the usage data recorder'], ['h5-settings-tabs', 'Settings'], ['h5-attention-reject', 'the T-Attention panel'], ['h5-design-outline', 'the design sheet'], ['h5-files-tree', 'the file tree'], ['h5-plugin-page-body', 'the plugin pages of the Plugin market'], ['h5-learn-pool', 'the Learn page'], ['h5-update-auto-switch', 'the Update dialog'], ['h5-copy-wrap-hint', 'the copy view and the other terminal dialogs'], ['h5-vscode-license', 'the VS Code launcher']]) {
    assert.ok(!text.includes(marker), `${screen} is not in the first download`);
  }
  // React (react-dom) is there once, in a chunk.
  const reactDom = eager.filter(url => read(url).includes('__reactContainer'));
  assert.equal(reactDom.length, 1, 'react-dom is in one file of the first download');
  assert.match(reactDom[0], /^\/js\/chunks\//);
});

test('React and highlight.js exist once among the bundles, and every chunk on disk belongs to the current build', () => {
  const files = ['/js/h5-shell.js', ...fs.readdirSync(CHUNKS).map(name => `/js/chunks/${name}`)];
  const holding = marker => files.filter(url => read(url).includes(marker));
  assert.equal(holding('__reactContainer').length, 1, 'one react-dom');
  const hljs = holding('Falling back to no-highlight mode');
  assert.equal(hljs.length, 1, 'one highlight.js, for the design sheet');
  assert.ok(!eagerFiles('/js/h5-shell.js').includes(hljs[0]), 'the first screen does not');
  // Every chunk is reached from an entry (no file of an older build was left behind), and every chunk a module names exists.
  const reached = new Set();
  const visit = url => {
    if (reached.has(url)) return;
    assert.ok(fs.existsSync(path.join(PUBLIC, url)), `${url} exists`);
    reached.add(url);
    const { statics, dynamics } = importsOf(read(url));
    [...statics, ...dynamics].forEach(visit);
  };
  visit('/js/h5-shell.js');
  assert.deepEqual(files.filter(url => !reached.has(url)), [], 'no stale chunk');
  for (const url of files.slice(1)) {
    assert.match(url, /^\/js\/chunks\/[\w.-]+\.js$/);
    assert.doesNotMatch(url, /-[A-Z0-9]{8}\.js$/, `${url} has a stable name, without a content hash`);
  }
  assert.equal(new Set(files.map(url => url.toLowerCase())).size, files.length, 'no two names differ only in case (a Mac would keep one file)');
  // The screens (and the Recent tab of the task list, the Update dialog and the terminal's dialogs) are chunks the shell imports when they open; usage-recorder is the recorder of usage data (usage-track.mjs), loaded when recording is on;
  // screen-command is the search and command bar (CommandBar.jsx), loaded when it first opens (or when the search icon is pointed at);
  // screen-all-apps is the All apps page with pin and unpin (AllApps.jsx), loaded when it first opens (or when its link in the bar or Manage apps is pointed at);
  // screen-skew is the task list's banner of an engine on an older version (VersionSkew.jsx), loaded only while one is named;
// screen-start-command is the unfolded initial command field of the New session dialog, loaded when it is first unfolded;
// key-feedback is the haptic tick and the key bubble of the page's own keyboard (Osk.jsx), loaded at the first key press;
// screen-recent-strip is the Recent row under the session page (RecentStrip.jsx), loaded in touch input mode with two recent sessions or more;
// screen-mouse-ball is the mouse ball of the phone terminal (MouseBall.jsx), loaded only while it is on;
// screen-name-ask is the "Name this session" dialog after Claude's /clear (screen-name-ask.jsx), loaded the first time it is asked for;
// screen-workflow-run is the Run dialog of a browser workflow (WorkflowRun.jsx), loaded when it first opens;
// screen-needs is the Needs you sheet (NeedsSheet.jsx), loaded when it first opens (the touch of the bottom bar asks for it);
// screen-usage-time and screen-memories are the apps Usage time and Memories (UsageTimeApp.jsx, MemoriesApp.jsx), loaded when they first open;
// screen-news is the app News (NewsApp.jsx), loaded when it first opens;
// screen-clipboard is the app Shared clipboard (ClipboardApp.jsx), loaded when it first opens;
  // screen-editor is the Editor app with CodeMirror (EditorApp.jsx), loaded when it first opens; each editor-lang-* is one language, loaded when a file of it opens;
// screen-mesh is the app Private network (MeshApp.jsx), loaded when it first opens;
// screen-engine-proxy is the app Engine proxy (EngineProxyApp.jsx), loaded when it first opens;
// screen-all-apps is the list of the apps (AllApps.jsx), loaded when it first opens (or when an Apps button is pointed at);
// ChatComposer holds the parts of a Claude chat's composer, and chat-mount its view (scripts/h5-shell/chat/), loaded while one is shown;
// screen-view-switch is the Terminal/Chat control of a Claude session, its bar, switching state and question (ViewSwitch.jsx), loaded when one is shown;
// screen-learn-listen is the Listen player of the Learn page (LearnListen.jsx), loaded by the Learn chunk when it first opens.
  const dynamic = new Set(files.flatMap(url => importsOf(read(url)).dynamics).map(url => url.replace(/\.js$/, '').replace('/js/chunks/', '')));
  assert.deepEqual([...dynamic].sort(), ['ChatComposer', 'chat-mount', ...['cpp', 'css', 'go', 'html', 'java', 'javascript', 'json', 'legacy', 'markdown', 'php', 'python', 'rust', 'sql', 'xml', 'yaml'].map(name => `editor-lang-${name}`), 'key-feedback', 'markdown-view-entry', 'passkey-hint', 'screen-all-apps', 'screen-attention', 'screen-clipboard', 'screen-command', 'screen-design', 'screen-dialogs', 'screen-editor', 'screen-engine-proxy', 'screen-files', 'screen-learn', 'screen-learn-listen', 'screen-mail', 'screen-memories', 'screen-mesh', 'screen-mouse-ball', 'screen-name-ask', 'screen-needs', 'screen-news', 'screen-prototypes', 'screen-recent', 'screen-recent-strip', 'screen-restart', 'screen-settings', 'screen-skew', 'screen-start-command', 'screen-switcher', 'screen-task-dialog', 'screen-task-links', 'screen-update', 'screen-update-ready', 'screen-updated', 'screen-usage-time', 'screen-view-switch', 'screen-workflow-run', 'usage-recorder', 'usage-time-sender']);
});

test('shell-core.mjs names every module entry.jsx imports, so the first screen stays in one shared chunk', () => {
  const dir = path.join(ROOT, 'scripts', 'h5-shell');
  const specifiers = source => [...source.matchAll(/^import\s+(?:[^'";]*?\s+from\s+)?'([^']+)';/gm)].map(match => match[1]);
  const core = new Set(specifiers(fs.readFileSync(path.join(dir, 'shell-core.mjs'), 'utf8')));
  const entry = specifiers(fs.readFileSync(path.join(dir, 'entry.jsx'), 'utf8'));
  assert.ok(entry.length > 5);
  assert.deepEqual(entry.filter(name => !core.has(name)), []);
  for (const name of fs.readdirSync(dir).filter(file => /^screen-.*\.jsx$/.test(file))) {
    assert.match(fs.readFileSync(path.join(dir, name), 'utf8'), /^import '\.\/shell-core\.mjs';$/m, `${name} imports shell-core.mjs`);
  }
});

test('a module script of a page gets a modulepreload link and an import map entry for each chunk, with the hash of its content', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chunks-'));
  try {
    const write = (name, content) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), content); };
    const hash = name => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').slice(0, 16);
    write('js/app.js', 'import{a as x}from"/js/chunks/shared-a.js";import"/js/chunks/shared-b.js";console.log(x);const later=()=>import("/js/chunks/screen-c.js");');
    write('js/chunks/shared-a.js', 'import"/js/chunks/shared-d.js";export const a=1;');
    write('js/chunks/shared-b.js', 'import"/js/chunks/shared-d.js";');
    write('js/chunks/shared-d.js', 'export const d=1;');
    write('js/chunks/screen-c.js', 'export default 1;');
    write('js/lazy-ui.js', 'console.log("lazy");');
    const page = '<html><head><style></style>\n  <link rel="stylesheet" href="/css/x.css"></head><body>\n  <script type="module" src="/js/app.js"></script>\n  <script defer src="/js/other.js"></script>\n</body></html>';
    const assets = createStaticAssets({ publicDir: dir, listTtlMs: 0 });
    const html = assets.rewritePage(page);
    const url = name => `/js/chunks/${name}.js?v=${hash(`js/chunks/${name}.js`)}`;
    const links = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map(match => match[1]);
    assert.deepEqual(links, ['shared-a', 'shared-d', 'shared-b'].map(url), 'the static imports, followed through, each once; not the dynamic import');
    assert.ok(html.indexOf('shared-b.js?v=') < html.indexOf('<script type="module" src="/js/app.js?v='), 'before the module script, which carries its hash');
    assert.match(html, /<body>\n {2}<link rel="modulepreload" href="\/js\/chunks\/shared-a\.js\?v=[0-9a-f]{16}">\n {2}<link rel="modulepreload"[^\n]*\n {2}<link rel="modulepreload"[^\n]*\n {2}<script type="module"/, 'with the indent of its tag');
    const map = JSON.parse(/<script type="importmap">([^<]*)<\/script>/.exec(html)[1]).imports;
    assert.deepEqual(map, Object.fromEntries(['screen-c', 'shared-a', 'shared-b', 'shared-d'].map(name => [`/js/chunks/${name}.js`, url(name)])), 'every chunk, sorted, the lazy ones too');
    const mapAt = html.indexOf('<script type="importmap">');
    for (const later of ['<link rel="stylesheet"', '<link rel="modulepreload"', '<script>window.TAAssets=', '<script type="module"', '<script defer']) assert.ok(mapAt < html.indexOf(later), `the import map stands before ${later}`);
    for (const link of links) assert.equal(map[link.split('?')[0]], link, 'the preload URL is the URL of the import map, so the chunk is downloaded once');
    const lazy = JSON.parse(/window\.TAAssets=(\{[^;<]*\});/.exec(html)[1]);
    assert.deepEqual(Object.keys(lazy), ['/js/lazy-ui.js'], 'chunks are not among the hashes a loader uses');
    const chunk = name => path.join(dir, 'js', 'chunks', name);
    assert.equal(assets.cacheControl({ query: {} }, chunk('shared-a.js')), 'no-cache', 'a plain chunk URL is revalidated like every script');
    assert.equal(assets.cacheControl({ query: { v: hash('js/chunks/shared-a.js') } }, chunk('shared-a.js')), LONG);
    assert.equal(assets.cacheControl({ query: { v: '0123456789abcdef' } }, chunk('shared-a.js')), 'no-cache');
    assert.deepEqual(assets.modulePreloads('/js/other.js'), [], 'a missing module has none');
    // A chunk that is gone is neither preloaded nor mapped (the import fails as it would without the link).
    fs.rmSync(chunk('shared-b.js'));
    assert.deepEqual(assets.modulePreloads('/js/app.js'), ['/js/chunks/shared-a.js', '/js/chunks/shared-d.js']);
    assert.doesNotMatch(assets.rewritePage(page), /shared-b/);
    // A page without a module script gets no import map.
    assert.doesNotMatch(assets.rewritePage('<head><link rel="stylesheet" href="/css/x.css"></head>'), /importmap/);
    // A `<` in a file name can not end the script (names are limited to [\w.-], so this only guards the escaping).
    assert.doesNotMatch(/<script type="importmap">([^<]*)<\/script>/.exec(html)[1], /</);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
