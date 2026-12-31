// Every app's screen uses the shared frame on the wide layout ("The panel" in docs/design/page-navigation.md, "The gate for new features" in
// docs/design/apps-and-navigation.md): TopLayer.jsx, directly or through AppSheet.jsx (a page opened from Settings stands inside Settings' own frame, PanelPage.jsx). No app screen draws a frame of its own there, so no app feels
// different from another. A new app with a screen fails here until it is named below with its frame. scripts/test-h5-panel-browser.cjs measures the result.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'scripts', 'h5-shell', name), 'utf8');

// The file that draws the frame of each app with a screen of the page. The mind maps' view is a plain script with the panel's rectangle (h5.js `fitMindmapView`).
const SCREENS = {
  attention: 'Attention.jsx', settings: 'Settings.jsx', learn: 'Learn.jsx', protos: 'Prototypes.jsx', mail: 'Mail.jsx', news: 'NewsApp.jsx',
  'usage-time': 'UsageTimeApp.jsx', memories: 'MemoriesApp.jsx', 'engine-proxy': 'EngineProxyApp.jsx', mesh: 'MeshApp.jsx', clipboard: 'ClipboardApp.jsx', editor: 'EditorApp.jsx',
};
const FRAMES = ['TopLayer', 'AppSheet'];

test('every app with a screen of the page uses the shared frame', async () => {
  const { REGISTRY } = await import('../lib/apps-registry.mjs');
  for (const entry of REGISTRY) {
    if (entry.screen !== 'lazy') continue;
    const file = SCREENS[entry.id];
    assert.ok(file, `${entry.id}: name the file of its screen in test/app-frame.test.js; it uses TopLayer or AppSheet`);
    assert.match(read(file), new RegExp(`<(${FRAMES.join('|')})\\b[^>]*`), `${file} draws the shared frame`);
  }
});

test('the frames of the apps are the one layer on a phone too, and a page of Settings is drawn in Settings’ own panel or layer', () => {
  for (const file of ['AppSheet.jsx', 'Mail.jsx']) {
    const source = read(file);
    assert.match(source, /<TopLayer\b[^>]*?wide=\{wide\}/s, `${file} draws the panel when wide and a top layer on a phone`);
    assert.doesNotMatch(source, /<(Dialog|Drawer)\b/, `${file} has no frame of its own`);
  }
  // A page opened from Settings stands in its pane (a computer) or is a sub-page of its layer (a phone): no file opens a second panel or a dialog for it.
  for (const file of ['PanelPage.jsx', 'AppPage.jsx', 'PluginPage.jsx', 'PluginMarketGroup.jsx']) assert.doesNotMatch(read(file), /<(TopLayer|Drawer)\b/, `${file} draws no frame of its own`);
  assert.doesNotMatch(read('PanelPage.jsx'), /<Dialog\b/, 'PanelPage.jsx has no dialog');
  assert.match(read('PanelPage.jsx'), /<LayerSub\b/, 'a phone’s page is a sub-page of the layer');
});

test('the panel has one size: TopLayer takes no size option', () => {
  const source = read('TopLayer.jsx');
  assert.match(source, /sx: \[PAPER_SX, wide && PANEL_SX\]/);
  const signature = source.slice(source.indexOf('export function TopLayer('), source.indexOf('const context'));
  assert.doesNotMatch(signature, /\b(full|width|maxWidth|paperSx)\b/);
});
