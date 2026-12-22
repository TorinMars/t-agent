// T-Agent Browser: the right click menus (page, tab, tab list, bookmarks bar) as pure templates, pinned tabs in the tab list and the session file,
// the "view source" address rule, the chosen save path of a download and the labels' translation. "Menus" in docs/design/browser-app-shell.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const main = name => require(`../apps/browser/main/${name}`);
const { pageMenuTemplate, engineName, nameFromUrl } = main('context-menu');
const { tabMenuTemplate, tabListTemplate, closeOthersIds, closeRightIds } = main('tab-menus');
const { folderTemplate, overflowTemplate, itemTemplate, managerUrl } = main('bookmark-menus');
const { shorten, fill, labelsOf, toElectron } = main('popup-menu');
const { TabList, viewSourceUrl, isViewSourceUrl, tabMayLoad, normalizeInput, internalPageName } = main('tab-model');
const { buildSnapshot, parseSnapshot, ClosedTabStack } = main('session-restore');
const { watchDownloads, createDownloadList, chosenPaths } = main('downloads');

const ids = template => template.map(item => (item.type === 'separator' ? '-' : item.action || item.label));
const by = (template, action) => template.find(item => item.action === action);
const params = extra => ({
  x: 10, y: 20, pageURL: 'https://a.test/page', linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false,
  misspelledWord: '', dictionarySuggestions: [], editFlags: { canUndo: false, canRedo: false, canCut: true, canCopy: true, canPaste: false, canSelectAll: true }, ...extra,
});
const ctx = { canGoBack: true, canGoForward: false, engine: 'Google', platform: 'darwin' };

test('the page itself: navigation, saving, printing, the source and Inspect last', () => {
  const template = pageMenuTemplate(params(), ctx);
  assert.deepEqual(ids(template), ['back', 'forward', 'reload', '-', 'savePage', 'print', 'viewSource', '-', 'inspect']);
  assert.equal(by(template, 'back').enabled, true);
  assert.equal(by(template, 'forward').enabled, false);
  assert.equal(by(template, 'viewSource').enabled, true);
  assert.deepEqual(by(template, 'inspect').args, [10, 20]);
  assert.equal(by(pageMenuTemplate(params({ pageURL: 'view-source:https://a.test/' }), ctx), 'viewSource').enabled, false);
});

test('a link, an image, a video: their own groups, and only addresses a tab may load open', () => {
  assert.deepEqual(ids(pageMenuTemplate(params({ linkURL: 'https://b.test/x' }), ctx)), ['openLinkInTab', 'openLinkInWindow', 'copyText', 'saveAs', '-', 'inspect']);
  assert.deepEqual(ids(pageMenuTemplate(params({ linkURL: 'mailto:a@b.test' }), ctx)), ['copyText', '-', 'inspect']);
  const image = pageMenuTemplate(params({ mediaType: 'image', srcURL: 'https://a.test/i.png' }), ctx);
  assert.deepEqual(image.filter(item => item.label).map(item => item.label), ['Open Image in New Tab', 'Save Image As\u2026', 'Copy Image', 'Copy Image Address', 'Inspect']);
  assert.deepEqual(by(image, 'copyImage').args, [10, 20]);
  // A linked image shows both groups.
  assert.equal(pageMenuTemplate(params({ linkURL: 'https://b.test/', mediaType: 'image', srcURL: 'https://a.test/i.png' }), ctx).filter(item => item.type === 'separator').length, 2);
  const video = pageMenuTemplate(params({ mediaType: 'video', srcURL: 'https://a.test/v.mp4', mediaFlags: { isLooped: true, canLoop: true, canToggleControls: true, isControlsVisible: false } }), ctx);
  assert.deepEqual(video.filter(item => item.label).map(item => item.label), ['Open Video in New Tab', 'Save Video As\u2026', 'Copy Video Address', 'Loop', 'Show Controls', 'Inspect']);
  assert.equal(video.find(item => item.label === 'Loop').checked, true);
  assert.equal(video.find(item => item.label === 'Show Controls').checked, false);
});

test('selected text: copy, search with the chosen engine, look up on macOS; the text is shortened', () => {
  const long = 'a   very long selection\nthat goes on and on and on and on';
  const template = pageMenuTemplate(params({ selectionText: long }), ctx);
  assert.deepEqual(ids(template), ['copy', 'search', 'lookUp', '-', 'inspect']);
  const search = by(template, 'search');
  assert.deepEqual(search.vars, ['Google', 'a very long selection that go\u2026']);
  assert.deepEqual(search.args, [long.trim()]);
  assert.equal(fill(search.label, search.vars), 'Search Google for \u201ca very long selection that go\u2026\u201d');
  assert.deepEqual(ids(pageMenuTemplate(params({ selectionText: 'x' }), { ...ctx, engine: null, platform: 'linux' })), ['copy', 'search', '-', 'inspect']);
  assert.equal(engineName({ engine: 'bing' }), 'Bing');
  assert.equal(engineName({ engine: 'custom', customUrl: 'https://s.test/?q=%s' }), null);
});

test('an editable field: spelling, then the editing items enabled by the flags', () => {
  const template = pageMenuTemplate(params({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten'] }), ctx);
  assert.deepEqual(ids(template), ['replaceWord', 'replaceWord', 'addWord', '-', 'undo', 'redo', '-', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll', '-', 'inspect']);
  assert.equal(template[0].label, 'the');
  assert.equal(template[0].user, true, 'a suggestion is not translated');
  assert.equal(by(template, 'undo').enabled, false);
  assert.equal(by(template, 'cut').enabled, true);
  assert.equal(by(template, 'paste').enabled, false);
  assert.deepEqual(ids(pageMenuTemplate(params({ isEditable: true, selectionText: 'word' }), ctx)).slice(-5), ['-', 'search', 'lookUp', '-', 'inspect']);
});

test('the browser\'s own pages get the editing group of a field and nothing else', () => {
  const pageURL = 'tagent-browser://history/';
  assert.deepEqual(pageMenuTemplate(params({ pageURL }), ctx), []);
  assert.deepEqual(pageMenuTemplate(params({ pageURL, linkURL: 'https://a.test/' }), ctx), []);
  assert.deepEqual(ids(pageMenuTemplate(params({ pageURL, isEditable: true, selectionText: 'abc' }), ctx)), ['undo', 'redo', '-', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll', '-', 'inspect']);
});

test('no menu at all for a tab an agent session holds', () => {
  assert.deepEqual(pageMenuTemplate(params({ linkURL: 'https://b.test/' }), { ...ctx, held: true }), []);
});

test('the file name offered by Save As', () => {
  assert.equal(nameFromUrl('https://a.test/dir/pic%20one.png?x=1'), 'pic one.png');
  assert.equal(nameFromUrl('https://a.test/'), 'a.test');
  assert.equal(nameFromUrl('data:image/png;base64,AAAA'), 'download');
});

const tab = (id, extra = {}) => ({ id, url: `https://t${id}.test/`, title: `T${id}`, pinned: false, muted: false, audible: false, ...extra });
const enabled = template => template.filter(item => item.label === undefined ? false : item.enabled !== false).map(item => item.action);

test('the tab menu: every action, with what does not apply disabled', () => {
  const tabs = [tab(1, { pinned: true }), tab(2), tab(3, { muted: true })];
  const template = tabMenuTemplate(tabs, 2, { canReopen: false });
  assert.deepEqual(ids(template), ['newTabRight', '-', 'reload', 'duplicate', 'pin', 'mute', 'toNewWindow', '-', 'close', 'closeOthers', 'closeRight', '-', 'reopenClosed']);
  assert.equal(by(template, 'reopenClosed').enabled, false);
  assert.equal(by(template, 'closeOthers').enabled, true);
  const pinned = tabMenuTemplate(tabs, 1, {});
  assert.ok(by(pinned, 'unpin'));
  assert.ok(by(tabMenuTemplate(tabs, 3, {}), 'unmute'));
  assert.equal(by(tabMenuTemplate(tabs, 3, {}), 'closeRight').enabled, false);
  assert.equal(by(tabMenuTemplate([tab(1)], 1, {}), 'toNewWindow').enabled, false);
  assert.equal(by(tabMenuTemplate([tab(1)], 1, {}), 'closeOthers').enabled, false);
  assert.deepEqual(tabMenuTemplate(tabs, 99), []);
});

test('the tab menu of a tab an agent session holds: only New Tab to the Right and Reopen Closed Tab', () => {
  const template = tabMenuTemplate([tab(1), tab(2), tab(3)], 2, { held: true, canReopen: true });
  assert.deepEqual(enabled(template), ['newTabRight', 'reopenClosed']);
});

test('Close Other Tabs and Close Tabs to the Right keep the pinned ones', () => {
  const tabs = [tab(1, { pinned: true }), tab(2, { pinned: true }), tab(3), tab(4), tab(5)];
  assert.deepEqual(closeOthersIds(tabs, 4), [3, 5]);
  assert.deepEqual(closeOthersIds(tabs, 1), [3, 4, 5]);
  assert.deepEqual(closeRightIds(tabs, 1), [3, 4, 5]);
  assert.deepEqual(closeRightIds(tabs, 4), [5]);
});

test('the list of every tab marks the one in front, sound and agent sessions; titles are not translated', () => {
  const template = tabListTemplate([tab(1, { audible: true }), tab(2, { muted: true }), tab(3)], 3, id => id === 2);
  assert.deepEqual(template.map(item => item.checked), [false, false, true]);
  assert.equal(fill(template[0].label, template[0].vars), 'T1 (playing sound)');
  assert.equal(fill(template[1].label, template[1].vars), 'T2 (muted) (agent session)');
  assert.equal(template[2].user, true);
  assert.deepEqual(template[2].args, [3]);
});

const folder = {
  id: 'f', kind: 'folder', title: 'Work', children: [
    { id: 'a', kind: 'bookmark', title: 'A', url: 'https://a.test/', parentId: 'f' },
    { id: 'g', kind: 'folder', title: 'Sub', parentId: 'f', children: [{ id: 'b', kind: 'bookmark', title: 'B', url: 'https://b.test/', parentId: 'g' }] },
  ],
};

test('a folder menu: Open All (N), its bookmarks and sub-menus', () => {
  const template = folderTemplate(folder);
  assert.equal(fill(template[0].label, template[0].vars), 'Open All (2)');
  assert.equal(template[2].label, 'A');
  assert.equal(template[3].submenu[0].vars[0], 1);
  assert.equal(template[3].submenu[2].label, 'B');
  const empty = folderTemplate({ id: 'e', kind: 'folder', title: 'E', children: [] });
  assert.equal(empty[0].enabled, false);
  assert.equal(empty[2].label, '(empty)');
  assert.deepEqual(overflowTemplate(folder.children).map(item => item.label), ['A', 'Sub']);
});

test('the right click menu of a bookmark, a folder and the bar', () => {
  assert.deepEqual(ids(itemTemplate(folder.children[0])), ['openTab', 'openWindow', '-', 'edit', 'delete', '-', 'addPage', 'addFolder', '-', 'toggleBar']);
  assert.deepEqual(itemTemplate(folder.children[0]).find(item => item.action === 'addPage').args, ['f']);
  assert.deepEqual(ids(itemTemplate(folder)), ['openAll', '-', 'edit', 'delete', '-', 'addPage', 'addFolder', '-', 'toggleBar']);
  assert.deepEqual(ids(itemTemplate(null)), ['addPage', 'addFolder', '-', 'toggleBar']);
  assert.deepEqual(itemTemplate(null)[0].args, ['bar']);
  assert.equal(internalPageName(managerUrl({ folder: 'bar', edit: 'x y' })), 'bookmarks');
});

test('labels are translated, filled, and the person\'s own text is left alone', () => {
  const template = [{ label: 'Search {1} for \u201c{2}\u201d', vars: ['Google', 'a & b'], action: 's', args: [1] }, { label: 'Back', user: true }, { type: 'separator' }, { label: 'Open All ({1})', vars: [2], submenu: [{ label: 'Copy' }] }];
  assert.deepEqual(labelsOf(template), ['Search {1} for \u201c{2}\u201d', 'Open All ({1})', 'Copy']);
  const ran = [];
  const words = new Map([['Search {1} for \u201c{2}\u201d', '{1}: {2}'], ['Copy', 'C']]);
  const built = toElectron(template, words, (...args) => ran.push(args));
  assert.equal(built[0].label, 'Google: a && b');
  assert.equal(built[1].label, 'Back');
  assert.equal(built[3].submenu[0].label, 'C');
  built[0].click(null, null, { metaKey: true });
  assert.deepEqual(ran, [['s', [1], { metaKey: true }]]);
  assert.equal(shorten('x'.repeat(100), 10), `${'x'.repeat(9)}\u2026`);
});

test('the Chinese of every menu label is in the dictionary', () => {
  const dictionary = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n-zh-ui.js'), 'utf8');
  const all = [
    ...pageMenuTemplate(params({ linkURL: 'https://b.test/' }), ctx), ...pageMenuTemplate(params({ mediaType: 'image', srcURL: 'https://a.test/i.png' }), ctx),
    ...pageMenuTemplate(params({ mediaType: 'video', srcURL: 'https://a.test/v', mediaFlags: { canToggleControls: true } }), ctx), ...pageMenuTemplate(params({ mediaType: 'audio', srcURL: 'https://a.test/a' }), ctx),
    ...pageMenuTemplate(params(), ctx), ...pageMenuTemplate(params({ isEditable: true, misspelledWord: 'x', selectionText: 'y' }), ctx), ...pageMenuTemplate(params({ selectionText: 'y' }), { ...ctx, engine: null }),
    ...tabMenuTemplate([tab(1), tab(2)], 1), ...tabMenuTemplate([tab(1, { pinned: true, muted: true })], 1), ...folderTemplate(folder), ...folderTemplate({ children: [] }),
    ...itemTemplate(folder), ...itemTemplate(folder.children[0]),
  ];
  const missing = labelsOf(all).filter(label => !dictionary.includes(`${JSON.stringify(label)}:`));
  assert.deepEqual([...new Set(missing)], []);
});

test('view source: only of an http(s) page, only as a tab the menu makes', () => {
  assert.equal(viewSourceUrl('https://a.test/'), 'view-source:https://a.test/');
  assert.equal(viewSourceUrl('view-source:http://a.test/'), 'view-source:http://a.test/');
  for (const bad of ['about:blank', 'file:///etc/hosts', 'javascript:1', 'data:text/html,x', 'tagent-browser://history/', 'view-source:file:///x', '']) assert.equal(viewSourceUrl(bad), null, bad);
  assert.equal(isViewSourceUrl('view-source:https://a.test/'), true);
  assert.equal(isViewSourceUrl('https://a.test/'), false);
  assert.equal(tabMayLoad('view-source:https://a.test/'), false);
  assert.equal(normalizeInput('view-source:https://a.test/').kind, 'blocked');
});

test('pinned tabs stay first: pin, unpin, new tabs, moves and inserts', () => {
  const list = new TabList();
  for (let n = 0; n < 4; n += 1) list.add({});
  const order = () => list.tabs.map(each => each.id);
  assert.equal(list.setPinned(3, true), 0);
  assert.equal(list.setPinned(1, true), 1);
  assert.deepEqual(order(), [3, 1, 2, 4]);
  assert.equal(list.add({}, { afterId: 3 }).id, 5);
  assert.deepEqual(order(), [3, 1, 5, 2, 4], 'a new tab next to a pinned one goes after the pinned ones');
  assert.equal(list.move(5, 0), 2, 'an unpinned tab cannot move among the pinned');
  assert.equal(list.move(3, 9), 1, 'a pinned tab cannot leave the pinned');
  assert.deepEqual(order(), [1, 3, 5, 2, 4]);
  assert.equal(list.setPinned(1, false), 1, 'an unpinned tab goes to the start of the others');
  assert.deepEqual(order(), [3, 1, 5, 2, 4]);
  assert.equal(list.insert({ id: 90, pinned: true }, 9), 1);
  assert.equal(list.setPinned(77, true), -1);
});

test('the session file keeps pinned tabs, and the closed-tab stack remembers them', () => {
  const snapshot = buildSnapshot({ windows: [{ tabs: [{ url: 'https://a.test/', title: 'A', pinned: true }, { url: 'https://b.test/', title: 'B' }, { url: 'view-source:https://a.test/', title: 'S' }], activeIndex: 1 }] });
  const read = parseSnapshot(JSON.stringify(snapshot));
  assert.deepEqual(read.windows[0].tabs, [{ url: 'https://a.test/', title: 'A', pinned: true }, { url: 'https://b.test/', title: 'B' }], 'a view source tab is not restored');
  const stack = new ClosedTabStack();
  stack.push({ url: 'https://a.test/', pinned: true });
  assert.equal(stack.pop().pinned, true);
});

test('a file chosen in Save As is where that download goes, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-save-as-'));
  try {
    let listener = null;
    const list = createDownloadList({ dir, fs });
    watchDownloads({ session: { on: (_name, fn) => { listener = fn; } }, list, folder: () => dir, fs, shell: {} });
    const saved = [];
    const item = url => ({ getURL: () => url, getFilename: () => 'a.txt', setSavePath: target => saved.push(target), getMimeType: () => '', getTotalBytes: () => 1, on() {}, once() {} });
    chosenPaths.set('https://a.test/a.txt', path.join(dir, 'chosen.txt'));
    listener({}, item('https://a.test/a.txt'));
    listener({}, item('https://a.test/a.txt'));
    assert.deepEqual(saved, [path.join(dir, 'chosen.txt'), path.join(dir, 'a.txt')]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
