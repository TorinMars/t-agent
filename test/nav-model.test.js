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
  const { railDestinations, railView, NAV_WIDTH, NAV_WIDTH_COMPACT } = await load();
  assert.equal(NAV_WIDTH, 72);
  assert.equal(NAV_WIDTH_COMPACT, 48);
  const ids = options => railDestinations(options).map(item => item.view);
  const core = ['sessions', 'attention'];
  assert.equal(railDestinations().find(item => item.view === 'attention').toggle, true, 'Attention toggles a panel, it is not a page');
  // Nothing known: the apps that are on by default, in the registry's order.
  assert.deepEqual(ids(), [...core, 'maps', 'protos', 'learn', 'mail', 'usage-time', 'memories', 'editor']);
  // Every app that is on, the pinned ones first in the order of the pins, the rest in the registry's order; no limit of three.
  const on = ['maps', 'protos', 'learn', 'mail', 'usage-time', 'memories', 'engine-proxy', 'mesh', 'clipboard', 'editor'];
  assert.deepEqual(ids({ on }), [...core, ...on]);
  assert.deepEqual(ids({ on, pins: ['mesh', 'mail', 'learn', 'maps'] }), [...core, 'mesh', 'mail', 'learn', 'maps', 'protos', 'usage-time', 'memories', 'engine-proxy', 'clipboard', 'editor']);
  assert.deepEqual(railDestinations({ on, pins: ['mail'] }).filter(item => item.pinned).map(item => item.view), ['mail'], 'a pinned item is marked');
  assert.deepEqual(ids({ on: ['mail'], pins: ['maps', 'mail'] }), [...core, 'mail'], 'an app that is off is not on the rail, pinned or not');
  assert.deepEqual(ids({ on: ['maps', 'learn'], pins: ['learn'], learnOn: false }), [...core, 'maps'], 'Learn goes with its switch at once');
  assert.ok(ids({ on: [...on, 'browser', 'music', 'nope'] }).every(id => !['browser', 'music', 'nope'].includes(id)), 'only apps with a screen of their own');
  assert.equal(railView({}), 'sessions');
  assert.equal(railView({ settingsOpen: true }), 'settings');
  assert.equal(railView({ app: { id: 'learn' } }), 'learn', 'the Learn page is current while it is open');
  assert.equal(railView({ settingsOpen: true, app: { id: 'learn' } }), 'settings', 'Settings is on top');
  assert.equal(railView({ app: { id: 'maps' } }), 'maps', 'the full-window mind maps are current while a map is open');
  for (const id of on) assert.equal(railView({ app: { id } }), id, `${id} is current while it is open`);
});

test('the rail shows what fits the height, keeps a place for Apps, and Apps stands for an app that did not fit', async () => {
  const { railFit, appsIsCurrent } = await load();
  assert.equal(railFit(0, 6), 0);
  assert.equal(railFit(56, 6), 0, 'the Apps button alone');
  assert.equal(railFit(116, 6), 1);
  assert.equal(railFit(115, 6), 0);
  assert.equal(railFit(356, 6), 5);
  assert.equal(railFit(2000, 6), 6, 'never more than there are');
  assert.equal(railFit(116, 6, { item: 40 }), 1, 'a computer draws 40px items');
  assert.equal(railFit(127, 6, { item: 40 }), 1);
  assert.equal(railFit(128, 6, { item: 40 }), 2);
  assert.equal(appsIsCurrent('mail', ['maps']), true);
  assert.equal(appsIsCurrent('maps', ['maps']), false);
  assert.equal(appsIsCurrent('sessions', []), false);
  assert.equal(appsIsCurrent('settings', []), false);
  assert.equal(appsIsCurrent('attention', []), false);
});

test('the phone bottom navigation: Sessions, Attention, the first pin, Apps and Settings, and the one that is shown', async () => {
  const { phoneDestinations, phoneView } = await load();
  const views = pins => phoneDestinations(pins).map(item => item.view);
  assert.deepEqual(phoneDestinations().map(item => [item.view, item.id]), [['sessions', 'h5-bnav-sessions'], ['attention', 'h5-attention'], ['apps', 'h5-bnav-apps'], ['settings', 'h5-bnav-settings']], 'nothing pinned: four destinations');
  assert.deepEqual(views(['maps']), ['sessions', 'attention', 'maps', 'apps', 'settings'], 'the pinned app: five destinations');
  assert.deepEqual(views(['learn', 'maps']), ['sessions', 'attention', 'learn', 'apps', 'settings'], 'the bar shows the first pin only');
  assert.equal(phoneView({ app: { id: 'protos' } }), 'protos');
  assert.ok(phoneDestinations().every(item => !item.toggle), 'on a phone every destination is a page');
  assert.equal(phoneView({}), 'sessions');
  assert.equal(phoneView({ attentionOpen: true }), 'attention');
  assert.equal(phoneView({ app: { id: 'maps' } }), 'maps');
  assert.equal(phoneView({ app: { id: 'mail' } }), 'mail');
  assert.equal(phoneView({ attentionOpen: true, app: { id: 'learn' } }), 'attention');
  assert.equal(phoneView({ settingsOpen: true, attentionOpen: true, app: { id: 'maps' } }), 'settings', 'the page on top wins');
});
