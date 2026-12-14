// The navigation of the page (scripts/h5-shell/nav-model.mjs): the rail's destinations and keys, the phone bar and the page that is current.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/nav-model.mjs');

test('the navigation rail: the arrow keys move between its destinations', async () => {
  const { railKey } = await load();
  assert.equal(railKey('ArrowDown', 0, 2), 1);
  assert.equal(railKey('ArrowDown', 1, 2), 0, 'wraps');
  assert.equal(railKey('ArrowUp', 0, 2), 1, 'wraps the other way');
  assert.equal(railKey('ArrowRight', 0, 2), 1);
  assert.equal(railKey('ArrowLeft', 1, 2), 0);
  assert.equal(railKey('Home', 1, 2), 0);
  assert.equal(railKey('End', 0, 2), 1);
  for (const key of ['Enter', ' ', 'Tab', 'Escape', 'a']) assert.equal(railKey(key, 0, 2), -1, `${key} is not a move (Enter and Space open, Tab leaves)`);
  assert.equal(railKey('ArrowDown', 0, 0), -1);
});

test('the page navigation rail: its destinations and the one that is the current page', async () => {
  const { railDestinations, railView, NAV_WIDTH } = await load();
  assert.equal(NAV_WIDTH, 72);
  assert.deepEqual(railDestinations(true).map(item => item.id), ['h5-nav-sessions', 'h5-nav-columns', 'h5-nav-attention'], 'nothing pinned: the core only');
  assert.deepEqual(railDestinations(false).map(item => item.id), ['h5-nav-sessions', 'h5-nav-attention'], 'no Columns where the view cannot be shown');
  assert.equal(railDestinations(true).find(item => item.view === 'attention').toggle, true, 'Attention toggles a panel, it is not a page');
  assert.deepEqual(railDestinations(true, ['maps', 'protos', 'learn']).map(item => item.id), ['h5-nav-sessions', 'h5-nav-columns', 'h5-nav-attention', 'h5-nav-maps', 'h5-nav-protos', 'h5-nav-learn'], 'three pinned apps follow the core, in the order of the pins');
  assert.deepEqual(railDestinations(false, ['learn']).map(item => item.id), ['h5-nav-sessions', 'h5-nav-attention', 'h5-nav-learn']);
  assert.deepEqual(railDestinations(true, ['maps', 'protos', 'learn', 'mail']).map(item => item.view), ['sessions', 'columns', 'attention', 'maps', 'protos', 'learn'], 'at most three pinned apps');
  assert.ok(railDestinations(true, ['maps']).filter(item => item.pinned).every(item => item.view === 'maps'), 'a pinned item is marked, the rail draws a divider before the first');
  assert.deepEqual(railDestinations(true, []), railDestinations(true), 'no pins is the default');
  assert.equal(railView({}), 'sessions');
  assert.equal(railView({ columns: null }), 'sessions', 'a framed page has no columns view');
  assert.equal(railView({ columns: { shown: false, tab: 'maps' } }), 'sessions', 'the view is off (or the screen is narrow)');
  assert.equal(railView({ columns: { shown: true, tab: 'columns' } }), 'columns');
  assert.equal(railView({ columns: { shown: true, tab: 'maps' } }), 'maps');
  assert.equal(railView({ columns: { shown: true, tab: 'bogus' } }), 'columns');
  assert.equal(railView({ settingsOpen: true, columns: { shown: true, tab: 'maps' } }), 'settings', 'Settings is current while it is open, in either view');
  assert.equal(railView({ app: { id: 'learn' }, columns: { shown: true, tab: 'columns' } }), 'learn', 'the Learn page is current while it is open, in either view');
  assert.equal(railView({ settingsOpen: true, app: { id: 'learn' } }), 'settings');
  assert.equal(railView({ app: { id: 'protos' }, columns: { shown: true, tab: 'columns' } }), 'protos', 'the Prototypes page is current while it is open');
  assert.equal(railView({ app: { id: 'mail' }, columns: { shown: true, tab: 'columns' } }), 'columns', 'Mail is a dialog over the page, not a destination');
  assert.equal(railView({ app: { id: 'maps' } }), 'sessions', 'the full-window mind maps are not a destination of the rail (its Mind maps item is the columns view tab)');
});

test('the phone bottom navigation: the rail\'s destinations without Columns, then Settings, and the one that is shown', async () => {
  const { phoneDestinations, phoneView } = await load();
  assert.deepEqual(phoneDestinations().map(item => [item.view, item.id]), [['sessions', 'h5-bnav-sessions'], ['attention', 'h5-attention'], ['settings', 'h5-bnav-settings']], 'nothing pinned: three destinations');
  assert.deepEqual(phoneDestinations(['maps']).map(item => [item.view, item.id]), [['sessions', 'h5-bnav-sessions'], ['attention', 'h5-attention'], ['maps', 'h5-bnav-maps'], ['settings', 'h5-bnav-settings']], 'the pinned app: four destinations');
  assert.deepEqual(phoneDestinations(['learn', 'maps']).map(item => item.id), ['h5-bnav-sessions', 'h5-attention', 'h5-bnav-learn', 'h5-bnav-settings'], 'the bar shows the first pin only');
  assert.deepEqual(phoneDestinations(['protos']).map(item => item.id), ['h5-bnav-sessions', 'h5-attention', 'h5-bnav-protos', 'h5-bnav-settings'], 'Prototypes is no longer a row of the task drawer: it is in the bar while pinned');
  assert.equal(phoneView({ app: { id: 'protos' } }), 'protos');
  assert.ok(phoneDestinations().every(item => !item.toggle), 'on a phone every destination is a page');
  assert.equal(phoneView({}), 'sessions');
  assert.equal(phoneView({ attentionOpen: true }), 'attention');
  assert.equal(phoneView({ app: { id: 'maps' } }), 'maps');
  assert.equal(phoneView({ app: { id: 'learn' } }), 'learn');
  assert.equal(phoneView({ app: { id: 'mail' } }), 'sessions', 'Mail is a dialog over the page, not a destination');
  assert.equal(phoneView({ attentionOpen: true, app: { id: 'learn' } }), 'attention');
  assert.equal(phoneView({ settingsOpen: true, attentionOpen: true, app: { id: 'maps' } }), 'settings', 'the page on top wins');
});
