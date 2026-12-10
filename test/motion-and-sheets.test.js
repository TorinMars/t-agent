// The page's one rule for the system's "reduce motion" setting (scripts/h5-shell/motion.mjs: one media query list, one listener, the change seen
// while the page is open) and the decisions of a sheet that follows the finger (scripts/h5-shell/sheet-drag.mjs: when a move is the sheet's, where
// the sheet is, close or spring back on let-go). "Motion" in docs/design/page-shell-and-columns.md, "Bottom sheets" in docs/design/page-dialogs.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);

// A fake `matchMedia` for the one query, with a switch to flip the setting.
function fakeMedia() {
  const media = { calls: 0, listeners: new Set(), matches: false };
  globalThis.matchMedia = query => {
    media.calls += 1;
    assert.equal(query, '(prefers-reduced-motion: reduce)');
    return {
      get matches() { return media.matches; },
      addEventListener: (type, fn) => { assert.equal(type, 'change'); media.listeners.add(fn); },
      removeEventListener: (type, fn) => { media.listeners.delete(fn); },
    };
  };
  media.flip = value => { media.matches = value; for (const fn of media.listeners) fn({ matches: value }); };
  return media;
}

test('motion.mjs: one media query list and one listener for every subscriber, and the change is seen at once', async () => {
  const motion = await load('motion.mjs');
  motion.resetReducedMotionForTests();
  const media = fakeMedia();
  assert.equal(motion.prefersReducedMotion(), false);
  const seen = [];
  const stopA = motion.subscribeReducedMotion(() => seen.push(['a', motion.prefersReducedMotion()]));
  const stopB = motion.subscribeReducedMotion(() => seen.push(['b', motion.prefersReducedMotion()]));
  assert.equal(media.calls, 1, 'one media query list');
  assert.equal(media.listeners.size, 1, 'one listener on it');
  media.flip(true);
  assert.equal(motion.prefersReducedMotion(), true);
  assert.deepEqual(seen, [['a', true], ['b', true]]);
  stopA();
  media.flip(false);
  assert.deepEqual(seen.slice(2), [['b', false]], 'a stopped subscriber is not called');
  stopB();
  assert.equal(media.calls, 1);
  motion.resetReducedMotionForTests();
  assert.equal(media.listeners.size, 0);
  delete globalThis.matchMedia;
  assert.equal(motion.prefersReducedMotion(), false, 'no matchMedia: motion stays on');
  assert.equal(motion.REDUCED, '@media (prefers-reduced-motion: reduce)');
  assert.ok(motion.SOFT_FADE.enter > 0 && motion.SOFT_FADE.enter <= 200 && motion.SOFT_FADE.exit <= motion.SOFT_FADE.enter, 'a short fade');
});

test('motion.mjs: an old Safari list (addListener only) still reports changes', async () => {
  const motion = await load('motion.mjs');
  motion.resetReducedMotionForTests();
  let listener = null;
  let matches = false;
  globalThis.matchMedia = () => ({ get matches() { return matches; }, addListener: fn => { listener = fn; }, removeListener: () => { listener = null; } });
  let calls = 0;
  const stop = motion.subscribeReducedMotion(() => { calls += 1; });
  matches = true;
  listener();
  assert.equal(calls, 1);
  assert.equal(motion.prefersReducedMotion(), true);
  stop();
  motion.resetReducedMotionForTests();
  delete globalThis.matchMedia;
});

test('sheet-drag.mjs: which gesture the sheet takes', async () => {
  const { claimGesture, SHEET_DRAG } = await load('sheet-drag.mjs');
  const slop = SHEET_DRAG.slop;
  assert.equal(claimGesture({ dx: 1, toward: slop - 1 }), null, 'inside the slop: not decided');
  assert.equal(claimGesture({ dx: 20, toward: 8 }), 'native', 'sideways: the content\'s gesture');
  assert.equal(claimGesture({ dx: 0, toward: 12, atEdge: true }), 'sheet', 'down at the scroll top: the sheet');
  assert.equal(claimGesture({ dx: 0, toward: 12, atEdge: false }), 'native', 'down in scrolled content: the content scrolls back first');
  assert.equal(claimGesture({ dx: 0, toward: 12, atEdge: false, grip: true }), 'sheet', 'down on the grip or header: always the sheet');
  assert.equal(claimGesture({ dx: 0, toward: -12, atEdge: true }), 'native', 'up on an open sheet: the content scrolls');
  assert.equal(claimGesture({ dx: 0, toward: -12, offset: 120 }), 'sheet', 'up on a sheet still rising: the finger has it');
});

test('sheet-drag.mjs: 1:1 with the finger, never past open; close or spring back on let-go', async () => {
  const { sheetOffset, releaseSheet, closeDistance, SHEET_DRAG } = await load('sheet-drag.mjs');
  assert.equal(sheetOffset(0, 50), 50);
  assert.equal(sheetOffset(80, -30), 50, 'taken over while rising: from where it was');
  assert.equal(sheetOffset(20, -60), 0, 'stops at open');
  assert.equal(closeDistance(400), 100, 'a quarter of the sheet');
  assert.equal(closeDistance(1000), SHEET_DRAG.maxPx, 'at most maxPx for a tall sheet');
  assert.equal(closeDistance(100), SHEET_DRAG.minPx, 'at least minPx for a short one');
  assert.equal(releaseSheet({ offset: 99, size: 400 }), 'stay', 'a short slow drag springs back');
  assert.equal(releaseSheet({ offset: 100, size: 400 }), 'close', 'past the distance: closes');
  assert.equal(releaseSheet({ offset: 30, size: 400, velocity: 0.8 }), 'close', 'a quick flick down closes');
  assert.equal(releaseSheet({ offset: 8, size: 400, velocity: 2 }), 'stay', 'a flick that hardly moved it does not');
  assert.equal(releaseSheet({ offset: 150, size: 400, velocity: -0.8 }), 'stay', 'a quick move back up keeps it open');
});

test('sheet-drag.mjs: speed over the last moments, and the place of a sheet in mid-slide', async () => {
  const { velocityOf, translateYOf, SHEET_DRAG } = await load('sheet-drag.mjs');
  assert.equal(velocityOf([]), 0);
  assert.equal(velocityOf([{ t: 0, offset: 0 }]), 0);
  assert.equal(velocityOf([{ t: 0, offset: 0 }, { t: 40, offset: 40 }]), 1);
  const slowThenStop = [{ t: 0, offset: 0 }, { t: 100, offset: 100 }, { t: 116, offset: 100 }];
  assert.equal(velocityOf(slowThenStop, 116 + SHEET_DRAG.window + 1), 0, 'a finger that stopped before lifting has no speed');
  assert.equal(velocityOf([{ t: 0, offset: 0 }, { t: 200, offset: 50 }, { t: 220, offset: 70 }, { t: 240, offset: 90 }], 240), 1, 'only the recent samples count');
  assert.equal(translateYOf('none'), 0);
  assert.equal(translateYOf(''), 0);
  assert.equal(translateYOf('matrix(1, 0, 0, 1, 0, 123.5)'), 123.5);
  assert.equal(translateYOf('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 77, 0, 1)'), 77);
  assert.equal(translateYOf('rotate(3deg)'), 0);
});
