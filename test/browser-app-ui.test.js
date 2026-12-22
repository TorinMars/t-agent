// The pure logic of the chrome UI of T-Agent Browser (item 1.4, apps/browser/ui/model.mjs): the tab list as a reducer over the main process's
// events, the address field's display rules, the lock state, the zoom label and where a dragged tab lands.
const test = require('node:test');
const assert = require('node:assert/strict');

const tab = (id, extra = {}) => ({ id, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false, ...extra });

test('the tab reducer follows the events of the tab surface', async () => {
  const { EMPTY, reduce, fromList, activeTab } = await import('../apps/browser/ui/model.mjs');
  let state = reduce(EMPTY, 'list', { tabs: [tab(1), tab(2)], activeId: 1 });
  assert.deepEqual(state.order, [1, 2]);
  assert.equal(activeTab(state).id, 1);
  state = reduce(state, 'created', { tab: tab(3), index: 1 });
  assert.deepEqual(state.order, [1, 3, 2]);
  state = reduce(state, 'activated', { id: 3 });
  state = reduce(state, 'title', { id: 3, title: 'Three' });
  state = reduce(state, 'url', { id: 3, url: 'https://a.test/', canGoBack: true, canGoForward: false });
  state = reduce(state, 'loading', { id: 3, loading: true });
  state = reduce(state, 'favicon', { id: 3, favicon: 'data:x' });
  assert.deepEqual(activeTab(state), tab(3, { title: 'Three', url: 'https://a.test/', canGoBack: true, loading: true, favicon: 'data:x' }));
  state = reduce(state, 'moved', { id: 3, index: 0 });
  assert.deepEqual(state.order, [3, 1, 2]);
  // Item 2.2: the agent-control mark of a tab.
  assert.equal(reduce(state, 'agent', { id: 3, agent: true }).tabs[3].agent, true);
  assert.equal(reduce(reduce(state, 'agent', { id: 3, agent: true }), 'agent', { id: 3, agent: false }).tabs[3].agent, false);
  state = reduce(state, 'closed', { id: 3 });
  assert.deepEqual(state.order, [1, 2]);
  assert.equal(state.activeId, null, 'the main process says which tab comes next');
  assert.equal(reduce(state, 'title', { id: 99, title: 'x' }), state, 'an unknown tab changes nothing');
  assert.equal(reduce(state, 'nonsense', {}), state);
  // A tab that comes back from another window (the same id again) is not listed twice.
  assert.deepEqual(reduce(state, 'created', { tab: tab(2), index: 0 }).order, [2, 1]);
  assert.deepEqual(fromList(null), { tabs: {}, order: [], activeId: null });
});

test('the address field shows nothing for a blank page, and the lock follows the scheme', async () => {
  const { addressText, tabTitle, lockState, zoomIsShown, zoomLabel, initialOf } = await import('../apps/browser/ui/model.mjs');
  assert.equal(addressText('about:blank'), '');
  assert.equal(addressText('https://a.test/x'), 'https://a.test/x');
  assert.equal(tabTitle(tab(1)), 'New Tab');
  assert.equal(tabTitle(tab(1, { url: 'https://a.test/' })), 'https://a.test/');
  assert.equal(tabTitle(tab(1, { title: 'A' })), 'A');
  assert.deepEqual(['https://a', 'HTTP://a', 'about:blank', 'tagent-browser://downloads', 'chrome-extension://abc/p.html', 'file:///x', 'data:text/plain,a', ''].map(lockState),
    ['secure', 'insecure', 'internal', 'internal', 'extension', 'file', 'other', 'other']);
  assert.equal(zoomIsShown(100), false);
  assert.equal(zoomIsShown(99.6), false);
  assert.equal(zoomIsShown(125), true);
  assert.equal(zoomLabel(124.6), '125%');
  assert.equal(initialOf(tab(1, { url: 'https://www.example.com/a' })), 'E');
});

test('a dragged tab lands in the gap under the pointer, and leaves the window only when nothing accepted it away from the strip', async () => {
  const { dropIndex, shouldDetach } = await import('../apps/browser/ui/model.mjs');
  assert.equal(dropIndex({ from: 0, hoverIndex: 2, after: true, count: 4 }), 2);
  assert.equal(dropIndex({ from: 0, hoverIndex: 2, after: false, count: 4 }), 1);
  assert.equal(dropIndex({ from: 3, hoverIndex: 0, after: false, count: 4 }), 0);
  assert.equal(dropIndex({ from: 3, hoverIndex: 0, after: true, count: 4 }), 1);
  assert.equal(dropIndex({ from: 1, hoverIndex: 1, after: true, count: 4 }), null, 'its own place');
  assert.equal(dropIndex({ from: 0, hoverIndex: 0, after: false, count: 1 }), null);
  const base = { dropEffect: 'none', clientX: 300, clientY: 20, stripHeight: 40, windowHeight: 800, windowWidth: 1280, tabCount: 3 };
  assert.equal(shouldDetach(base), false, 'dropped on the strip');
  assert.equal(shouldDetach({ ...base, clientY: 400 }), true);
  assert.equal(shouldDetach({ ...base, clientY: -90 }), true);
  assert.equal(shouldDetach({ ...base, clientY: 400, dropEffect: 'move' }), false, 'a target accepted it');
  assert.equal(shouldDetach({ ...base, clientY: 400, tabCount: 1 }), false, 'the only tab stays');
});

test('item 1.5: the star and the suggestion list (model.mjs)', async () => {
  const { canBookmark, moveHighlight, suggestionLabel } = await import('../apps/browser/ui/model.mjs');
  assert.deepEqual(['https://a.test/', 'http://a.test', 'tagent-browser://history/', 'about:blank', '', 'file:///x', 'javascript:1'].map(canBookmark), [true, true, true, false, false, false, false]);
  assert.equal(moveHighlight(-1, 3, 1), 0);
  assert.equal(moveHighlight(2, 3, 1), -1, 'past the last row is the typed text');
  assert.equal(moveHighlight(-1, 3, -1), 2, 'up from the typed text wraps to the last row');
  assert.equal(moveHighlight(0, 3, -1), -1);
  assert.equal(moveHighlight(0, 0, 1), -1);
  assert.equal(suggestionLabel({ title: 'T', url: 'https://u/' }), 'T');
  assert.equal(suggestionLabel({ title: '', url: 'https://u/' }), 'https://u/');
});

test('item 1.5: the logic of the downloads, history and bookmarks pages (internal-model.mjs)', async () => {
  const m = await import('../apps/browser/ui/internal-model.mjs');
  assert.deepEqual(['downloads', 'HISTORY', 'bookmarks', 'other', ''].map(m.pageOfLocation), ['downloads', 'history', 'bookmarks', 'downloads', 'downloads']);
  assert.deepEqual([0, 999, 1000, 1536, 1_500_000, 100_000_000, 2_000_000_000, -1, NaN].map(m.formatBytes), ['0 B', '999 B', '1 KB', '1.5 KB', '1.5 MB', '100 MB', '2 GB', '', '']);
  const entry = (state, extra = {}) => ({ state, totalBytes: 1000, receivedBytes: 250, filename: 'a.bin', url: 'https://x.test/a.bin', missing: false, ...extra });
  assert.equal(m.percentOf(entry('progressing')), 25);
  assert.equal(m.percentOf(entry('progressing', { totalBytes: 0 })), null);
  assert.deepEqual(m.statusOf(entry('progressing')), { kind: 'progressing', received: '250 B', total: '1 KB', percent: 25 });
  assert.equal(m.statusOf(entry('paused')).kind, 'paused');
  assert.deepEqual(m.statusOf(entry('completed', { receivedBytes: 1000 })), { kind: 'completed', size: '1 KB' });
  assert.deepEqual(m.statusOf(entry('completed', { missing: true })), { kind: 'missing' });
  assert.deepEqual(['cancelled', 'interrupted'].map(state => m.statusOf(entry(state)).kind), ['cancelled', 'interrupted']);
  assert.deepEqual(['progressing', 'paused', 'completed', 'cancelled', 'interrupted'].map(state => m.actionsOf(entry(state))), [['pause', 'cancel'], ['resume', 'cancel'], ['open', 'show', 'remove'], ['retry', 'remove'], ['retry', 'remove']]);
  assert.deepEqual(m.actionsOf(entry('completed', { missing: true })), ['retry', 'remove']);
  assert.deepEqual(m.filterDownloads([entry('completed'), entry('completed', { filename: 'b.zip', url: 'https://y.test/' })], 'zip').map(item => item.filename), ['b.zip']);
  assert.equal(m.filterDownloads([entry('completed')], ' ').length, 1);
  assert.equal(m.hostOfUrl('https://www.example.com/x'), 'example.com');
  assert.equal(m.letterOf('Title', 'https://www.example.com/x'), 'E');
  assert.equal(m.letterOf('Title', ''), 'T');
  // day groups
  const at = (d, h) => new Date(2026, 11, d, h, 0).getTime();
  const groups = m.groupByDay([{ id: 3, time: at(21, 15) }, { id: 2, time: at(21, 9) }, { id: 1, time: at(20, 23) }, { id: 0, time: at(10, 1) }]);
  assert.deepEqual(groups.map(group => [group.key, group.entries.length]), [['2026-12-21', 2], ['2026-12-20', 1], ['2026-12-10', 1]]);
  const now = new Date(2026, 11, 21, 16, 0);
  assert.deepEqual(groups.map(group => m.dayKind(group.day, now)), ['today', 'yesterday', 'other']);
  assert.deepEqual(m.CLEAR_RANGES.map(range => range.value), ['hour', 'day', 'week', 'month', 'all']);
  // bookmark tree helpers
  const tree = [
    { id: 'bar', kind: 'folder', title: 'Bookmarks bar', root: true, children: [{ id: 'w', kind: 'folder', title: 'Work', children: [{ id: 'x', kind: 'folder', title: 'Deep', children: [] }, { id: 'b', kind: 'bookmark', title: 'B', url: 'https://b/' }] }] },
    { id: 'other', kind: 'folder', title: 'Other bookmarks', root: true, children: [] },
  ];
  assert.deepEqual(m.folderList(tree).map(item => [item.id, item.depth]), [['bar', 0], ['w', 1], ['x', 2], ['other', 0]]);
  assert.deepEqual(m.folderList(tree, 'w').map(item => item.id), ['bar', 'other'], 'a folder cannot be moved into itself or its own folders');
  assert.equal(m.findNode(tree, 'x').title, 'Deep');
  assert.equal(m.findNode(tree, 'nope'), null);
  assert.deepEqual(m.pathTo(tree, 'x'), ['Bookmarks bar', 'Work', 'Deep']);
  assert.equal(m.pathTo(tree, 'nope'), null);
});

test('sound and the bookmarks bar width (model.mjs)', async () => {
  const { soundState, fittingCount, reduce, EMPTY } = await import('../apps/browser/ui/model.mjs');
  assert.equal(soundState(tab(1)), null);
  assert.equal(soundState(tab(1, { audible: true })), 'audible');
  assert.equal(soundState(tab(1, { audible: true, muted: true })), 'muted');
  assert.equal(fittingCount([100, 100, 100], 400, 4), Infinity);
  assert.equal(fittingCount([100, 100, 100], 210, 4), 2);
  assert.equal(fittingCount([100], 50, 4), 0);
  const state = reduce(EMPTY, 'list', { tabs: [tab(1)], activeId: 1 });
  assert.equal(reduce(state, 'flags', { id: 1, pinned: true, muted: false, audible: true }).tabs[1].pinned, true);
});
