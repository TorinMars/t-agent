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
