// The decisions of the phone's surfaces that follow the finger (scripts/h5-shell/drag-model.mjs: the Sessions drawer, the calendar's sideways swipe, the
// image viewer's pull down) and of the round "+" that goes while the list scrolls (scripts/h5-shell/fab-scroll.mjs).
// "Follow the finger" in docs/design/page-motion.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);

test('the edge strip starts inside the system gesture area and ends before the terminal', async () => {
  const { EDGE, inEdge } = await load('drag-model.mjs');
  assert.ok(EDGE.from >= 20, 'iOS Safari keeps the first pixels for its back swipe');
  assert.equal(inEdge(0), false);
  assert.equal(inEdge(EDGE.from - 1), false);
  assert.equal(inEdge(EDGE.from), true);
  assert.equal(inEdge(EDGE.to), true);
  assert.equal(inEdge(EDGE.to + 1), false);
  assert.equal(inEdge(200), false);
  // In the Android app with the edge to the page, the strip starts at the edge.
  assert.equal(inEdge(0, true), true);
  assert.equal(inEdge(EDGE.from - 1, true), true);
  assert.equal(inEdge(EDGE.to + 1, true), false);
});

test('the app\'s Back gesture drives the drawer by the finger, else by the progress', async () => {
  const { appOffset, releaseDrawer } = await load('drag-model.mjs');
  assert.equal(appOffset({ x: 150, progress: 0.9, size: 320 }), 170, 'the finger\'s place says how much shows');
  assert.equal(appOffset({ x: 500, size: 320 }), 0, 'never past open');
  assert.equal(appOffset({ x: 0, progress: 0.25, size: 320 }), 240, 'no finger: the progress');
  assert.equal(appOffset({ x: NaN, size: 320 }), 320, 'nothing yet: not shown');
  // The system decides a Back gesture (commit or cancel): the drawer's own let-go rule is not asked, but stays what it was.
  assert.equal(releaseDrawer({ offset: 170, size: 320, origin: 'closed' }), 'open');
});

test('an edge touch is the drawer\'s only when it goes mostly to the right', async () => {
  const { claimEdge } = await load('drag-model.mjs');
  assert.equal(claimEdge({ dx: 2, dy: 3 }), null, 'inside the slop: too early');
  assert.equal(claimEdge({ dx: 12, dy: 3 }), 'drawer');
  assert.equal(claimEdge({ dx: 12, dy: 12 }), 'native', 'a diagonal is not claimed');
  assert.equal(claimEdge({ dx: 4, dy: 20 }), 'native', 'down is the terminal\'s or the page\'s');
  assert.equal(claimEdge({ dx: -20, dy: 2 }), 'native', 'left is not an opening');
});

test('a touch on the session\'s content is the drawer\'s only when it goes right, twice as far sideways as up or down', async () => {
  const { CONTENT_SWIPE, EDGE, claimContent, rightOfEdge } = await load('drag-model.mjs');
  assert.equal(CONTENT_SWIPE.ratio, 2);
  assert.equal(claimContent({ dx: 2, dy: 3 }), null, 'inside the slop: too early');
  assert.equal(claimContent({ dx: 12, dy: 0 }), 'drawer');
  assert.equal(claimContent({ dx: 12, dy: 6 }), 'drawer', 'exactly twice');
  assert.equal(claimContent({ dx: 12, dy: -6 }), 'drawer', 'up or down alike');
  assert.equal(claimContent({ dx: 12, dy: 7 }), 'native', 'slanted: the page scrolls');
  assert.equal(claimContent({ dx: 12, dy: -10 }), 'native', 'what the strip would claim');
  assert.equal(claimContent({ dx: 1, dy: 8 }), 'native', 'a vertical scroll');
  assert.equal(claimContent({ dx: -30, dy: 2 }), 'native', 'to the left is the side panel\'s');
  assert.equal(rightOfEdge(EDGE.to), false, 'the strip keeps its own rule');
  assert.equal(rightOfEdge(EDGE.to + 1), true);
  assert.equal(rightOfEdge(EDGE.from - 1), false, 'the first px are the system\'s');
});

test('the drawer follows the finger 1:1 and never leaves its two ends', async () => {
  const { drawerOffset } = await load('drag-model.mjs');
  assert.equal(drawerOffset(0, 50, 300), 50, 'dragged toward closing');
  assert.equal(drawerOffset(0, -30, 300), 0, 'not past open');
  assert.equal(drawerOffset(300, -120, 300), 180, 'pulled out from the edge');
  assert.equal(drawerOffset(300, -400, 300), 0);
  assert.equal(drawerOffset(0, 500, 300), 300, 'not past gone');
});

test('letting go of the drawer: a quarter of its width, or a flick', async () => {
  const { releaseDrawer } = await load('drag-model.mjs');
  const { closeDistance, SHEET_DRAG } = await load('sheet-drag.mjs');
  const size = 300;
  const far = closeDistance(size);
  assert.equal(releaseDrawer({ offset: far - 1, size, origin: 'open' }), 'open');
  assert.equal(releaseDrawer({ offset: far, size, origin: 'open' }), 'close');
  assert.equal(releaseDrawer({ offset: size - (far - 1), size, origin: 'closed' }), 'close', 'pulled out less than the distance');
  assert.equal(releaseDrawer({ offset: size - far, size, origin: 'closed' }), 'open');
  assert.equal(releaseDrawer({ offset: SHEET_DRAG.flickMinPx, size, velocity: SHEET_DRAG.flick, origin: 'open' }), 'close', 'a quick move toward closing');
  assert.equal(releaseDrawer({ offset: 5, size, velocity: SHEET_DRAG.flick, origin: 'open' }), 'open', 'a flick that moved almost nothing is not one');
  assert.equal(releaseDrawer({ offset: size - SHEET_DRAG.flickMinPx, size, velocity: -SHEET_DRAG.flick, origin: 'closed' }), 'open', 'a quick pull out');
  assert.equal(releaseDrawer({ offset: size - 2, size, velocity: -SHEET_DRAG.flick, origin: 'closed' }), 'close');
});

test('a computed transform gives its horizontal move and the picture\'s place', async () => {
  const { translateXOf, viewOfTransform } = await load('drag-model.mjs');
  assert.equal(translateXOf('none'), 0);
  assert.equal(translateXOf(''), 0);
  assert.equal(translateXOf('matrix(1, 0, 0, 1, -123.5, 0)'), -123.5);
  assert.equal(translateXOf('matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,-40,5,0,1)'), -40);
  assert.equal(translateXOf('rotate(3deg)'), 0);
  assert.deepEqual(viewOfTransform('none'), { s: 1, x: 0, y: 0 });
  assert.deepEqual(viewOfTransform('matrix(2, 0, 0, 2, 10, -20)'), { s: 2, x: 10, y: -20 });
  assert.deepEqual(viewOfTransform('matrix3d(1.5,0,0,0,0,1.5,0,0,0,0,1,0,7,8,0,1)'), { s: 1.5, x: 7, y: 8 });
  assert.deepEqual(viewOfTransform('matrix(0, 0, 0, 0, 1, 1)'), { s: 1, x: 0, y: 0 }, 'a zero scale is not a picture');
  assert.deepEqual(viewOfTransform('garbage'), { s: 1, x: 0, y: 0 });
});

test('the calendar claims a sideways move and lets the rest scroll', async () => {
  const { claimPager } = await load('drag-model.mjs');
  assert.equal(claimPager({ dx: 3, dy: 2 }), null);
  assert.equal(claimPager({ dx: -14, dy: 4 }), 'pager');
  assert.equal(claimPager({ dx: 14, dy: -4 }), 'pager');
  assert.equal(claimPager({ dx: 4, dy: 14 }), 'native');
});

test('the grid fades while it is dragged and keeps half its opacity at a whole width', async () => {
  const { pagerOpacity, PAGER } = await load('drag-model.mjs');
  assert.equal(pagerOpacity(0, 390), 1);
  assert.equal(pagerOpacity(390, 390), 1 - PAGER.fade);
  assert.equal(pagerOpacity(-390, 390), 1 - PAGER.fade);
  assert.equal(pagerOpacity(900, 390), 1 - PAGER.fade, 'no further');
  assert.ok(pagerOpacity(100, 390) < 1 && pagerOpacity(100, 390) > pagerOpacity(200, 390));
});

test('letting go of the calendar: a fifth of the width (40 to 120 px), or a flick', async () => {
  const { releasePager, PAGER } = await load('drag-model.mjs');
  const { SHEET_DRAG } = await load('sheet-drag.mjs');
  assert.equal(PAGER.share, 0.2);
  // 390 wide: 78 px.
  assert.equal(releasePager({ dx: -77, width: 390 }), 'stay');
  assert.equal(releasePager({ dx: -78, width: 390 }), 'next');
  assert.equal(releasePager({ dx: 78, width: 390 }), 'previous', 'to the right: the period before');
  // A narrow grid still needs 40 px, a wide one never more than 120.
  assert.equal(releasePager({ dx: -39, width: 100 }), 'stay');
  assert.equal(releasePager({ dx: -40, width: 100 }), 'next');
  assert.equal(releasePager({ dx: -119, width: 1000 }), 'stay');
  assert.equal(releasePager({ dx: -120, width: 1000 }), 'next');
  // A quick flick turns it at a short distance; a quick move back keeps the page.
  assert.equal(releasePager({ dx: -SHEET_DRAG.flickMinPx, width: 390, velocity: -SHEET_DRAG.flick }), 'next');
  assert.equal(releasePager({ dx: -5, width: 390, velocity: -SHEET_DRAG.flick }), 'stay');
  assert.equal(releasePager({ dx: -100, width: 390, velocity: SHEET_DRAG.flick }), 'stay');
});

test('the viewer claims a pull down and leaves the sideways swipe to the old step', async () => {
  const { claimPull, pullFade } = await load('drag-model.mjs');
  assert.equal(claimPull({ dx: 2, dy: 3 }), null);
  assert.equal(claimPull({ dx: 3, dy: 14 }), 'pull');
  assert.equal(claimPull({ dx: 14, dy: 3 }), 'native');
  assert.equal(claimPull({ dx: 0, dy: -14 }), 'native', 'up does nothing');
  assert.equal(pullFade(0, 800), 0);
  assert.equal(pullFade(200, 800), 0.5);
  assert.equal(pullFade(400, 800), 1, 'at half the height the black is gone');
  assert.equal(pullFade(900, 800), 1);
  assert.equal(pullFade(-50, 800), 0);
});

test('the round + goes while the list scrolls down and comes back when it scrolls up or reaches the top', async () => {
  const { fabScroll, FAB_SCROLL } = await load('fab-scroll.mjs');
  let state = { visible: true, anchor: 0 };
  const scroll = top => { state = fabScroll({ top, anchor: state.anchor, visible: state.visible }); return state.visible; };
  assert.equal(scroll(FAB_SCROLL.top), true, 'at the top');
  assert.equal(scroll(300), false, 'scrolling down');
  assert.equal(scroll(303), false, 'a small shake changes nothing');
  assert.equal(scroll(298), false);
  assert.equal(scroll(290), true, 'scrolling up brings it back');
  assert.equal(scroll(293), true);
  assert.equal(scroll(400), false);
  assert.equal(scroll(0), true, 'the top always shows it');
  // A long slow scroll down still counts: the anchor follows the finger.
  state = { visible: true, anchor: 100 };
  for (let top = 100; top <= 160; top += 3) scroll(top);
  assert.equal(state.visible, false);
});
