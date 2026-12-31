// A page older than the version that installed itself (scripts/h5-shell/page-refresh.mjs; "A page older than the install" in
// docs/design/update-check-and-versions.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const model = import('../scripts/h5-shell/page-refresh.mjs');
const at = (version, over = {}) => ({ local_version: version, status: 'current', restart_pending: false, ...over });

async function page() {
  const { createPageRefresh, AWAY_MS } = await model;
  const world = { busy: false, claimed: new Set(), reloads: 0, shown: [], now: 1000, away: AWAY_MS };
  world.refresh = createPageRefresh({
    busy: () => world.busy,
    claim: key => (world.claimed.has(key) ? false : Boolean(world.claimed.add(key))),
    reload: () => { world.reloads += 1; },
    show: version => world.shown.push(version),
    now: () => world.now,
  });
  world.refresh.observe(at('1.0.0'));
  return world;
}

test('newer only when reloading is all it takes', async () => {
  const { newerInstalled } = await model;
  assert.equal(newerInstalled('1.0.0', at('1.0.1')), '1.0.1');
  assert.equal(newerInstalled('1.0.0', at('1.0.0')), null);
  assert.equal(newerInstalled('1.1.0', at('1.0.0')), null);
  assert.equal(newerInstalled(null, at('1.0.1')), null);
  for (const over of [{ status: 'updating' }, { status: 'blocked' }, { status: 'restart_pending' }, { restart_pending: true }]) {
    assert.equal(newerInstalled('1.0.0', at('1.0.1', over)), null, JSON.stringify(over));
  }
});

test('one notice for each newer version, none while another reload is on its way', async () => {
  const w = await page();
  w.refresh.observe(at('1.0.1'), { quiet: true });
  assert.deepEqual(w.shown, []);
  w.refresh.observe(at('1.0.1'));
  w.refresh.observe(at('1.0.1'));
  w.refresh.observe(at('1.0.2'));
  assert.deepEqual(w.shown, ['1.0.1', '1.0.2']);
  assert.equal(w.reloads, 0);
});

test('coming back after a while reloads once, not while busy and not after a short look away', async () => {
  const w = await page();
  w.refresh.observe(at('1.0.1'));
  w.refresh.hidden();
  w.now += w.away - 1;
  assert.equal(w.refresh.returned(), false);
  w.refresh.hidden();
  w.now += w.away;
  assert.equal(w.refresh.returned(), true);
  w.busy = true;
  assert.equal(w.refresh.reloadOnce(), false);
  assert.equal(w.reloads, 0);
  w.busy = false;
  assert.equal(w.refresh.reloadOnce(), true);
  assert.equal(w.refresh.reloadOnce(), false);
  assert.equal(w.reloads, 1);
});

test('at most one reload by itself for a version in a tab', async () => {
  const w = await page();
  w.claimed.add('version:1.0.1'); // this tab reloaded for it already
  w.refresh.observe(at('1.0.1'));
  assert.equal(w.refresh.reloadOnce(), false);
  assert.equal(w.reloads, 0);
});

test('a chunk that cannot be loaded: reload, or say it while busy; not explained without a newer version', async () => {
  const same = await page();
  assert.equal(same.refresh.partFailed(), false);
  const w = await page();
  w.refresh.observe(at('1.0.1'));
  w.busy = true;
  assert.equal(w.refresh.partFailed(), true);
  assert.deepEqual(w.shown, ['1.0.1', '1.0.1'], 'said again, also after "Later"');
  assert.equal(w.reloads, 0);
  w.busy = false;
  assert.equal(w.refresh.partFailed(), true);
  assert.equal(w.reloads, 1);
});
