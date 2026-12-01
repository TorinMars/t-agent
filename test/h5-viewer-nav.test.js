// Stepping through the pictures of a document in the full-screen viewer, the close-after-double-tap rule and the scroll memory of the file sheet
// (scripts/h5-shell/viewer-nav.mjs, scripts/h5-shell/scroll-memory.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

// A fake element: `tag` is 'img' or 'mermaid', `inside` is the diagram box it sits in.
const fake = (tag, props = {}) => ({
  tag, ...props,
  matches: selector => (selector === 'img' ? tag === 'img' : false),
  closest: selector => (selector === '.mermaid' && (tag === 'mermaid' || props.inside) ? { tag: 'mermaid' } : null),
});

test('the items of a document are its pictures and rendered diagrams in document order, and the opened one is found', async () => {
  const { collectItems, indexOfElement } = await import('../scripts/h5-shell/viewer-nav.mjs');
  const a = fake('img', { name: 'a' });
  const d = fake('mermaid', { name: 'd' });
  const inner = fake('img', { name: 'inner', inside: true });
  const broken = fake('mermaid', { name: 'broken' });
  const b = fake('img', { name: 'b' });
  const root = { querySelectorAll: () => [a, d, inner, broken, b] };
  const { items, elements } = collectItems(root, element => (element === broken ? null : { name: element.name }));
  assert.deepEqual(items.map(item => item.name), ['a', 'd', 'b'], 'a picture inside a diagram and a diagram that was not drawn are left out');
  assert.equal(indexOfElement(elements, b), 2);
  assert.equal(indexOfElement(elements, d), 1);
  assert.equal(indexOfElement(elements, fake('img')), 0, 'an element that is not listed opens the first');
  assert.deepEqual(collectItems(null, () => ({})), { items: [], elements: [] });
});

test('stepping stops at the ends and the counter is hidden for one item', async () => {
  const { stepIndex, counterText } = await import('../scripts/h5-shell/viewer-nav.mjs');
  assert.equal(stepIndex(2, 1, 7), 3);
  assert.equal(stepIndex(2, -1, 7), 1);
  assert.equal(stepIndex(6, 1, 7), 6, 'no wrap at the end');
  assert.equal(stepIndex(0, -1, 7), 0, 'no wrap at the start');
  assert.equal(stepIndex(0, 1, 1), 0);
  assert.equal(stepIndex(3, 1, 0), 0);
  assert.equal(counterText(2, 7), '3 / 7');
  assert.equal(counterText(0, 1), '');
  assert.equal(counterText(0, 0), '');
});

test('a swipe is a fast, mostly horizontal move; a swipe down closes; anything else does nothing', async () => {
  const { swipeAction } = await import('../scripts/h5-shell/viewer-nav.mjs');
  assert.equal(swipeAction(-120, 10, 200), 'next');
  assert.equal(swipeAction(120, -10, 200), 'previous');
  assert.equal(swipeAction(10, 150, 200), 'close');
  assert.equal(swipeAction(-20, 5, 100), null, 'too short');
  assert.equal(swipeAction(-120, 100, 200), null, 'a diagonal move is neither');
  assert.equal(swipeAction(-120, 0, 1500), null, 'a slow drag is not a swipe');
  assert.equal(swipeAction(0, -150, 200), null, 'a swipe up does nothing');
});

test('a tap on the black area closes after the double-tap time, and another tap within it cancels the close', async () => {
  const { createTapCloser } = await import('../scripts/h5-shell/viewer-nav.mjs');
  let now = 0;
  const timers = [];
  const clock = { setTimer: (fn, delay) => { const timer = { fn, at: now + delay }; timers.push(timer); return timer; }, clearTimer: timer => { timer.dead = true; } };
  const advance = ms => { now += ms; for (const timer of timers) if (!timer.dead && timer.at <= now) { timer.dead = true; timer.fn(); } };
  let closed = 0;
  const closer = createTapCloser({ delay: 350, onClose: () => { closed += 1; }, ...clock });
  closer.schedule();
  assert.equal(closer.pending(), true);
  advance(349);
  assert.equal(closed, 0, 'not yet: a second tap may still come');
  advance(1);
  assert.equal(closed, 1);
  assert.equal(closer.pending(), false);
  closer.schedule();
  advance(200);
  closer.cancel(); // the second tap of a double tap
  advance(1000);
  assert.equal(closed, 1, 'a double tap zooms and does not close');
  closer.schedule();
  advance(100);
  closer.schedule(); // a new single tap restarts the wait
  advance(300);
  assert.equal(closed, 1);
  advance(60);
  assert.equal(closed, 2);
});

test('the scroll memory is per file (engine, task and path), kept in memory, and forgets the top', async () => {
  const { scrollKey, createScrollMemory } = await import('../scripts/h5-shell/scroll-memory.mjs');
  const a = scrollKey({ imageBase: '/api/tasks/7/files/image?path=', path: 'docs/a.md' });
  const sameFileOtherEngine = scrollKey({ imageBase: '/api/remote-servers/2/tasks/7/files/image?path=', path: 'docs/a.md' });
  const otherTask = scrollKey({ imageBase: '/api/tasks/8/files/image?path=', path: 'docs/a.md' });
  const otherPath = scrollKey({ imageBase: '/api/tasks/7/files/image?path=', path: 'docs/b.md' });
  assert.equal(new Set([a, sameFileOtherEngine, otherTask, otherPath]).size, 4);
  assert.equal(scrollKey({ imageBase: '/api/tasks/7/files/image?path=', path: 'docs/a.md' }), a, 'the same file has the same key');
  assert.equal(scrollKey(null), null);
  assert.equal(scrollKey({ dir: '/w', path: 'x.md' }) !== scrollKey({ dir: '/w', path: 'x.md', absolute: true }), true);
  const memory = createScrollMemory();
  assert.equal(memory.get(a), 0, 'a file never scrolled opens at the top');
  memory.set(a, 840.4);
  assert.equal(memory.get(a), 840);
  assert.equal(memory.get(otherPath), 0);
  memory.set(a, 0);
  assert.equal(memory.get(a), 0, 'scrolled back to the top: nothing to restore');
  assert.equal(memory.size(), 0);
  memory.set(null, 50);
  assert.equal(memory.size(), 0);
});
