// The top layers without the page (scripts/h5-shell/layers-model.mjs, layer-subs.mjs): which layer is open and the order of the back steps.
// "The layers" in docs/design/page-navigation.md.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/layers-model.mjs');

test('the layers of the registry, Settings first', async () => {
  const { LAYER_IDS } = await load();
  assert.deepEqual(LAYER_IDS, ['settings', 'protos', 'maps', 'learn', 'editor']);
});

test('which layer is open: Settings, or the open app when it is a layer; Mail and the rest are not layers', async () => {
  const { openLayer } = await load();
  assert.equal(openLayer({}), null);
  assert.equal(openLayer({ settingsOpen: true }), 'settings');
  assert.equal(openLayer({ app: { id: 'maps' } }), 'maps');
  assert.equal(openLayer({ app: { id: 'learn', target: null } }), 'learn');
  assert.equal(openLayer({ app: { id: 'mail' } }), null);
  assert.equal(openLayer({ settingsOpen: true, app: { id: 'learn' } }), 'settings');
});

test('one layer at a time: opening another closes the open one; a tap on the open one closes it', async () => {
  const { layersToClose, toggleLayer } = await load();
  assert.deepEqual(layersToClose('settings', 'learn'), ['settings']);
  assert.deepEqual(layersToClose('learn', 'learn'), []);
  assert.deepEqual(layersToClose(null, 'learn'), []);
  assert.equal(toggleLayer('learn', 'learn'), 'close');
  assert.equal(toggleLayer('settings', 'learn'), 'open');
  assert.equal(toggleLayer(null, 'maps'), 'open');
});

test('the back steps: a sub-page, then the layer, one at a time', async () => {
  const { backStep } = await load();
  assert.equal(backStep({}), null);
  assert.equal(backStep({ layer: 'settings' }), 'layer');
  assert.equal(backStep({ layer: 'settings', sub: true }), 'sub');
  // The whole Back sequence of a layer with a sub-page.
  const steps = [];
  let state = { layer: 'protos', sub: true };
  for (let i = 0; i < 3; i += 1) {
    const step = backStep(state);
    steps.push(step);
    state = step === 'sub' ? { layer: 'protos', sub: false } : {};
  }
  assert.deepEqual(steps, ['sub', 'layer', null]);
});

test('sub-pages are counted for the back button and tell their listeners', async () => {
  const { openSubs, trackSub, onSubsChange } = await import('../scripts/h5-shell/layer-subs.mjs');
  let fired = 0;
  const stop = onSubsChange(() => { fired += 1; });
  const done = trackSub();
  assert.equal(openSubs(), 1);
  done();
  done(); // saying it twice changes nothing
  assert.equal(openSubs(), 0);
  assert.equal(fired, 2);
  stop();
});
