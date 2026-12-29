// "Not opened in 30 days" ("Usage decides" and "Built in step 11" in docs/design/apps-built-steps-6-11.md; scripts/h5-shell/apps-usage-model.mjs): the rule of the mark, with made-up
// summaries of GET /api/usage-time/summary?range=30d, and the places that draw it.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 11, 12);
// A summary of the last 30 days: recording on since `since` days, with these seconds on the surfaces (the others 0).
const summary = ({ since = 45, enabled = true, surfaces = {}, data = undefined } = {}) => ({
  range: '30d', since: NOW - 29 * DAY, until: NOW, enabled,
  surfaces: { sessions: 5000, learn: 0, mindmaps: 0, protos: 0, mail: 0, 'usage-time': 0, memories: 0, other: 0, ...surfaces },
  data: data === undefined ? { count: 100, first_at: NOW - since * DAY, retention_days: 730 } : data,
});
const row = (id, extra = {}) => ({ id, on: true, canDisable: true, ...extra });

test('an app that is on, can be turned off and had no page seconds in 30 days of recording is marked', async () => {
  const { isStale, staleIds, STALE_MARK, STALE_DAYS } = await load('apps-usage-model.mjs');
  assert.equal(STALE_MARK, 'Not opened in 30 days');
  assert.equal(STALE_DAYS, 30);
  const answer = summary({ surfaces: { learn: 600, mindmaps: 0 } });
  assert.equal(isStale(row('maps'), answer, NOW), true, 'Mind maps: 0 seconds');
  assert.equal(isStale(row('learn'), answer, NOW), false, 'Learn was opened');
  assert.deepEqual([...staleIds([row('maps'), row('learn'), row('protos'), row('mail')], answer, NOW)].sort(), ['mail', 'maps', 'protos']);
  assert.deepEqual([...staleIds(null, answer)], []);
});

test('nothing is marked unless recording covered the 30 days', async () => {
  const { isStale, recordedLong } = await load('apps-usage-model.mjs');
  assert.equal(isStale(row('maps'), summary({ enabled: false }), NOW), false, 'recording is off');
  assert.equal(isStale(row('maps'), summary({ since: 29 }), NOW), false, 'recording started less than 30 days ago');
  assert.equal(isStale(row('maps'), summary({ since: 30 }), NOW), true, 'exactly 30 days');
  assert.equal(isStale(row('maps'), summary({ data: null }), NOW), false, 'an engine that does not say when the recording began');
  assert.equal(isStale(row('maps'), summary({ data: { count: 0, first_at: null } }), NOW), false, 'no data at all');
  assert.equal(isStale(row('maps'), null, NOW), false, 'no answer');
  assert.equal(isStale(row('maps'), undefined), false);
  assert.equal(recordedLong({ ...summary(), until: undefined }, NOW), true, 'the page\'s clock when the answer has none');
  assert.equal(recordedLong({ enabled: false }, NOW), false);
});

test('core apps, apps that cannot be turned off, apps that are off and apps without a screen or a surface are never marked', async () => {
  const { isStale } = await load('apps-usage-model.mjs');
  const answer = summary();
  for (const core of ['sessions', 'attention', 'settings']) assert.equal(isStale(row(core), answer, NOW), false, `${core} is core`);
  assert.equal(isStale(row('maps', { canDisable: false }), answer, NOW), false, 'cannot be turned off');
  assert.equal(isStale(row('maps', { on: false }), answer, NOW), false, 'already off');
  assert.equal(isStale(row('browser'), answer, NOW), false, 'Browser extension has no screen and no surface');
  for (const native of ['music', 'vpn', 'skip-ads', 'floating-ball']) assert.equal(isStale(row(native), answer, NOW), false, `${native} has no surface of the page`);
  assert.equal(isStale(row('nope'), answer, NOW), false, 'an id the registry does not know');
  // The answer must name the surface: an older engine that does not know a surface says nothing about it.
  const old = summary();
  delete old.surfaces.memories;
  assert.equal(isStale(row('memories'), old, NOW), false, 'an unknown surface is not 0 seconds');
  assert.equal(isStale(row('usage-time'), old, NOW), true);
});

test('a surface of every app that can be marked is recorded by the page and listed by the server', async () => {
  const { appsFor } = await import(pathToFileURL(path.join(dir, 'apps-registry.mjs')).href);
  const { isStale } = await load('apps-usage-model.mjs');
  const { SURFACES } = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'apps-registry.mjs')).href);
  const answer = summary();
  const marked = appsFor('web').filter(entry => isStale(row(entry.id), answer, NOW));
  assert.deepEqual(marked.map(entry => entry.id).sort(), ['learn', 'mail', 'maps', 'memories', 'protos', 'usage-time']);
  for (const entry of marked) assert.ok(SURFACES.includes(entry.surface), `${entry.id}: ${entry.surface} is a surface of the usage time`);
});

test('an app that is off by default stays out of the grid, the bar and the empty state, is a row of Add apps and the last result of a search, marked Off', async () => {
  const { appRows, searchCommands, emptyState } = await load('command-index.mjs');
  const { tilesOf } = await load('all-apps-model.mjs');
  const { pinsFromAnswer } = await load('apps-nav.mjs');
  // The server computes `on` from the registry's `default` ("off" and no choice made: on false) and leaves such an app out of the pins.
  const answer = { apps: [{ id: 'maps', on: true }, { id: 'protos', on: false }, { id: 'mail', on: true }, { id: 'engine-proxy', on: true }, { id: 'mesh', on: true }, { id: 'clipboard', on: true }, { id: 'input', on: true }], pins: { order: ['maps'] } }; // Engine proxy, Private network, Shared clipboard and Keyboard are off by default too: they are on here so that Prototypes is the one app that is off
  const rows = appRows(answer);
  const tiles = tilesOf(rows);
  assert.ok(tiles.on.some(app => app.id === 'maps'));
  assert.ok(!tiles.on.some(app => app.id === 'protos'), 'not in the grid of All apps');
  assert.ok(tiles.off.some(app => app.id === 'protos'), 'it is in Add apps');
  assert.deepEqual(pinsFromAnswer({ pins: { order: ['maps'] } }), ['maps'], 'nothing of it on the bar');
  assert.ok(!emptyState({ apps: rows }).all.some(app => app.id === 'protos'), 'not in the empty state of the search bar');
  const found = searchCommands('p', { apps: rows });
  const last = found.rows.filter(item => item.kind === 'app');
  assert.equal(last[last.length - 1].id, 'protos', 'a result that is off comes last');
  assert.equal(last[last.length - 1].off, true, 'marked Off');
  assert.deepEqual(found.groups.map(group => group.id).slice(-1), ['off']);
});

test('the pages draw the mark and the Turn off button from the model, and the read of the summary is the only new request', () => {
  const all = read('scripts/h5-shell/AllApps.jsx');
  assert.match(all, /from '\.\/apps-usage-model\.mjs'/);
  assert.match(all, /\/api\/usage-time\/summary\?range=30d/);
  assert.match(all, /className="h5-all-apps-stale"/);
  assert.match(all, /className="h5-all-apps-stale-off"/);
  const page = read('scripts/h5-shell/AppPage.jsx');
  assert.match(page, /isStale\(row, summary\)/);
  assert.match(page, /id="h5-app-stale-off"/);
  assert.match(read('scripts/test-manifest.js'), /apps-usage-model\.mjs/, 'the area of the test manifest names the model');
});
