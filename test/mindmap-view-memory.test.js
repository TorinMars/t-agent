// The map open last and each map's zoom and position (scripts/mindmap/view-memory.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

test('the last map is named by the engine instance id and the map id', async () => {
  const { formatLast, parseLast } = await import('../scripts/mindmap/view-memory.mjs');
  assert.equal(formatLast('inst-1', 'map-9'), 'inst-1|map-9');
  assert.equal(formatLast('', 'map-9'), null, 'an engine without an instance id cannot be named');
  assert.deepEqual(parseLast('inst-1|map-9'), { instance: 'inst-1', id: 'map-9' });
  assert.equal(parseLast(null), null);
  assert.equal(parseLast('nothing'), null);
  assert.equal(parseLast('inst|'), null);
});

test('the last map is opened from the service that has it, and waits for the lists', async () => {
  const { resolveLast } = await import('../scripts/mindmap/view-memory.mjs');
  const ref = { instance: 'K', id: 'm1' };
  const sources = [{ key: 'local', instanceId: 'T' }, { key: 'remote:1', instanceId: 'K' }];
  const ready = maps => ({ status: 'ready', maps: maps.map(id => ({ id })) });
  assert.deepEqual(resolveLast(ref, [], new Map()), { state: 'wait' }, 'the services are not known yet');
  assert.deepEqual(resolveLast(ref, sources, new Map([['local', ready(['m1'])]])), { state: 'open', src: sources[0] }, 'the copy on this engine will do');
  assert.deepEqual(resolveLast(ref, sources, new Map([['local', ready(['m1'])], ['remote:1', ready(['m1'])]])), { state: 'open', src: sources[1] }, 'the named engine first');
  assert.deepEqual(resolveLast(ref, sources, new Map([['local', ready([])], ['remote:1', { status: 'loading', maps: [] }]])), { state: 'wait' });
  assert.deepEqual(resolveLast(ref, sources, new Map([['local', ready([])], ['remote:1', ready([])]])), { state: 'gone' }, 'deleted');
  assert.deepEqual(resolveLast(ref, sources, new Map([['local', ready(['other'])], ['remote:1', { status: 'offline', maps: [] }]])), { state: 'gone' }, 'its engine is offline');
  assert.deepEqual(resolveLast(null, sources, new Map()), { state: 'gone' });
});

test('the zoom and position of each map are remembered, newest 60 kept', async () => {
  const { parseViews, rememberView, viewOf, VIEWS_MAX } = await import('../scripts/mindmap/view-memory.mjs');
  assert.deepEqual(parseViews(null), {});
  assert.deepEqual(parseViews('not json'), {});
  assert.deepEqual(parseViews('[1]'), {});
  assert.deepEqual(parseViews(JSON.stringify({ a: { s: 0.8, x: 10, y: -5, at: 3 }, bad: { s: 'x' }, zero: { s: 0, x: 1, y: 1 } })), { a: { s: 0.8, x: 10, y: -5, at: 3 } });
  let views = rememberView({}, 'a', { s: 1.5, x: 4, y: 5 }, 100);
  assert.deepEqual(viewOf(views, 'a'), { s: 1.5, x: 4, y: 5 });
  assert.equal(viewOf(views, 'b'), null, 'a map never opened here is fitted');
  assert.equal(rememberView(views, 'b', { s: NaN, x: 0, y: 0 }, 101), views, 'a bad view is not stored');
  for (let i = 0; i < VIEWS_MAX + 5; i += 1) views = rememberView(views, `m${i}`, { s: 1, x: i, y: 0 }, 200 + i);
  assert.equal(Object.keys(views).length, VIEWS_MAX);
  assert.equal(viewOf(views, 'a'), null, 'the oldest were forgotten');
  assert.notEqual(viewOf(views, `m${VIEWS_MAX + 4}`), null);
});

test('the zoom and position are read from the library transform and written back', async () => {
  const { parseTransform, transformOf } = await import('../scripts/mindmap/view-memory.mjs');
  assert.deepEqual(parseTransform('translate3d(-120.5px, 33px, 0) scale(0.75)'), { x: -120.5, y: 33, s: 0.75 });
  assert.deepEqual(parseTransform(transformOf({ x: 7, y: -8, s: 2 })), { x: 7, y: -8, s: 2 });
  assert.equal(parseTransform(''), null);
  assert.equal(parseTransform('scale(2)'), null);
});
