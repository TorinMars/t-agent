// The top layers without the page (scripts/h5-shell/layers-model.mjs, layer-subs.mjs): which layer is open, the launcher, the order of the back steps and the pull tab's decisions.
// "The layers" in docs/design/page-navigation.md.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/layers-model.mjs');

test('the layers come from the registry, in the launcher order', async () => {
  const { LAYER_IDS, launcherItems } = await load();
  assert.deepEqual(LAYER_IDS, ['settings', 'protos', 'maps', 'learn']);
  assert.deepEqual(launcherItems().map(item => item.title), ['Settings', 'Prototypes', 'Mind maps', 'Learn']);
  assert.ok(launcherItems().every(item => item.icon && item.summary));
});

test('the launcher leaves out Learn while English learning is off and the apps that are off', async () => {
  const { launcherItems } = await load();
  assert.deepEqual(launcherItems({ learnEnabled: false }).map(item => item.id), ['settings', 'protos', 'maps']);
  assert.deepEqual(launcherItems({ appsOff: ['maps'] }).map(item => item.id), ['settings', 'protos', 'learn']);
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

test('the back steps: the launcher, then a sub-page, then the layer, one at a time', async () => {
  const { backStep } = await load();
  assert.equal(backStep({}), null);
  assert.equal(backStep({ layer: 'settings' }), 'layer');
  assert.equal(backStep({ layer: 'settings', sub: true }), 'sub');
  assert.equal(backStep({ launcher: true }), 'launcher');
  assert.equal(backStep({ launcher: true, layer: 'learn', sub: true }), 'launcher');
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

test('the pull tab opens the layer used last while it is listed, else the launcher', async () => {
  const { launcherItems, pullTarget } = await load();
  const all = launcherItems();
  assert.equal(pullTarget('learn', all), 'learn');
  assert.equal(pullTarget(null, all), null);
  assert.equal(pullTarget('mail', all), null);
  assert.equal(pullTarget('learn', launcherItems({ learnEnabled: false })), null);
});

test('the pull tab: a move down past the slop is a pull, a sideways or upward move is the page\'s; the let-go opens past 48px or on a flick', async () => {
  const { claimTabPull, releaseTabPull, PULL_TAB } = await load();
  assert.equal(claimTabPull({ dx: 2, dy: 3 }), null);
  assert.equal(claimTabPull({ dx: 0, dy: 10 }), 'pull');
  assert.equal(claimTabPull({ dx: 12, dy: 8 }), 'native');
  assert.equal(claimTabPull({ dx: 0, dy: -10 }), 'native');
  assert.equal(releaseTabPull({ dy: PULL_TAB.open }), 'open');
  assert.equal(releaseTabPull({ dy: PULL_TAB.open - 1 }), 'stay');
  assert.equal(releaseTabPull({ dy: 20, velocity: 0.8 }), 'open');
  assert.equal(releaseTabPull({ dy: 5, velocity: 0.8 }), 'stay');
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
