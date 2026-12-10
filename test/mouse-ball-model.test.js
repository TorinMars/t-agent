// The mouse ball of the phone terminal (scripts/h5-shell/mouse-ball-model.mjs): the cursor offset with its edge rule, the clamp, the handle's axis,
// the stretch out of the handle and the glide back, the cell under a point, the selection range over one or several rows (also in a scrolled view), the dwell reducer with a fake clock and the scroll speed,
// and the mouse handle (the axis and the stretch on either edge, its default place, the snap to the nearest edge, the long press slop, the stored place,
// the look's numbers and the wheel's scroll: the gain and its sign, the ease, the lines, the detents, the lift's speed and the fling).
// The real page is scripts/test-h5-mouse-ball-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'mouse-ball-model.mjs')).href);
const AREA = { left: 0, top: 56, right: 390, bottom: 656 }; // a 390px phone, a 600px tall terminal under the 56px header
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`);

test('the edge rule: the cursor reaches the right and bottom edges while the ball is still 36px short of them, moving twice as fast over the band', async () => {
  const { cursorOffset, cursorFor, edgeOffset, OFFSET, EDGE_MARGIN, EDGE_GAIN, EDGE_SPAN } = await load();
  assert.deepEqual([OFFSET, EDGE_MARGIN, EDGE_GAIN, EDGE_SPAN], [46, 36, 2, 240]);
  assert.deepEqual(cursorOffset({ x: 200, y: 300 }, AREA), { x: 46, y: 46 }, 'away from the edges: the full offset');
  assert.deepEqual(cursorFor({ x: 200, y: 300 }, AREA), { x: 154, y: 254 });
  // The breakpoints, 118 / 72 / 36 px before the far edge.
  assert.equal(edgeOffset(118, 600), 46, 'the band starts 118px before the edge');
  assert.equal(edgeOffset(72, 600), 0, 'straight above at 72px');
  assert.equal(edgeOffset(36, 600), -36, 'on the edge at 36px: the cursor is 36px right of the ball');
  assert.equal(edgeOffset(10, 600), -10, 'closer: still on the edge');
  assert.equal(cursorOffset({ x: 300, y: 300 }, AREA).y, 46, 'the upward offset does not change near the right edge');
  assert.equal(cursorFor({ x: 390 - 36, y: 300 }, AREA).x, 389.5, 'the last point with the ball 36px short');
  assert.equal(cursorFor({ x: 200, y: 656 - 36 }, AREA).y, 655.5, 'the bottom edge too');
  // Continuous and never moving back, on both axes and in small areas (where the margin shrinks with the area): every point is reached.
  for (const span of [600, 390, 240, 160, 100, 60, 30]) {
    const area = { left: 0, top: 0, right: span, bottom: span };
    let last = -Infinity;
    for (let b = 0; b <= span; b += 0.25) {
      const now = cursorFor({ x: b, y: b }, area);
      assert.ok(now.x >= last - 1e-9 && now.x - Math.max(last, 0) <= EDGE_GAIN * 0.25 + 1e-9, `span ${span}: smooth at ${b} (${last} -> ${now.x})`);
      assert.equal(now.x, now.y, 'the same rule on both axes');
      last = now.x;
    }
    assert.equal(cursorFor({ x: 0, y: 0 }, area).x, 0, `span ${span}: the first point is reached`);
    assert.equal(cursorFor({ x: span, y: span }, area).x, span - 0.5, `span ${span}: the last point is reached`);
  }
});

test('the cursor stays inside the visible cells, and at the right edge it reaches the last column', async () => {
  const { cursorFor, cellFromPoint } = await load();
  const bounds = { left: 4, top: 60, right: 386, bottom: 650 };
  assert.deepEqual(cursorFor({ x: 20, y: 70 }, AREA, bounds), { x: 4, y: 60 }, 'top-left: clamped to the first cell');
  const edge = cursorFor({ x: 390, y: 300 }, AREA, bounds);
  assert.equal(edge.x, 385.5, 'right edge: just inside the last cell');
  const screen = { left: 4, top: 60, right: 386, bottom: 650 };
  const cols = 53;
  assert.equal(cellFromPoint(edge, screen, cols, 33).col, cols, 'the boundary after the last column: a selection includes it');
  const bottom = cursorFor({ x: 200, y: 656 }, AREA, bounds);
  assert.equal(bottom.y, 649.5);
  assert.equal(cellFromPoint(bottom, screen, cols, 33).row, 32, 'the last row');
});

test('a drag on the mouse handle: its axis is decided after 10px; up or down scrolls, a slide to either side is the mouse', async () => {
  const { handleAxis, AXIS_SLOP } = await load();
  assert.equal(AXIS_SLOP, 10);
  assert.equal(handleAxis(0, 0), null);
  assert.equal(handleAxis(-9, 0), null, 'under 10px: not decided yet');
  assert.equal(handleAxis(-6, 7), null, 'under 10px in any direction');
  assert.equal(handleAxis(-10, 0), 'mouse', 'to the left: the mouse');
  assert.equal(handleAxis(-9, 5), 'mouse', 'more sideways than up or down');
  assert.equal(handleAxis(-8, -7), 'mouse', 'a little upward still counts as sideways');
  assert.equal(handleAxis(-7, 8), 'scroll', 'more down than sideways: scrolling');
  assert.equal(handleAxis(-8, -8), 'scroll', 'a diagonal is a scroll');
  assert.equal(handleAxis(0, 12), 'scroll', 'down');
  assert.equal(handleAxis(0, -12), 'scroll', 'up');
  assert.equal(handleAxis(12, 0), 'mouse', 'to the right: the mouse too (the handle is on no side)');
  assert.equal(handleAxis(30, -2), 'mouse');
  assert.equal(handleAxis(5, 30), 'scroll', 'down and a little sideways: scrolling');
});

test('the stretch: its progress over 40px to the left, the handle growing into the ball, and the glide back', async () => {
  const { stretchProgress, stretchShape, barAnchor, glideTarget, DETACH, HANDLE, TAIL_WIDTH, BALL_SIZE } = await load();
  const WIDTH = HANDLE.width;
  assert.equal(DETACH, 40);
  const start = { x: 380, y: 500 };
  assert.equal(stretchProgress(start, { x: 380, y: 500 }), 0);
  near(stretchProgress(start, { x: 355, y: 500 }), 25 / 40, '25px: not detached yet');
  near(stretchProgress(start, { x: 355, y: 540 }), 25 / 40, 'only the travel to the left counts');
  assert.equal(stretchProgress(start, { x: 340, y: 500 }), 1, '40px: detached');
  assert.equal(stretchProgress(start, { x: 300, y: 500 }), 1, 'never more than 1');
  assert.equal(stretchProgress(start, { x: 395, y: 500 }), 0, 'back to the right: 0');
  // The tail hangs on the handle's bar: the touch height inside it, or its nearest end.
  const bar = { left: 381, top: 480, right: 387, bottom: 530 };
  assert.deepEqual(barAnchor(bar, 500), { x: 384, y: 500 });
  assert.deepEqual(barAnchor(bar, 300), { x: 384, y: 480 }, 'a touch above the bar: its top');
  assert.deepEqual(barAnchor(bar, 700), { x: 384, y: 530 }, 'below it: its bottom');
  const root = barAnchor(bar, 500);
  const none = stretchShape(root, { x: 384, y: 500 }, 0);
  assert.equal(none.size, WIDTH, 'at 0 the head is the bar');
  near(none.scale, WIDTH / BALL_SIZE, 'its scale of the ball');
  const half = stretchShape(root, { x: 360, y: 510 }, 0.5);
  assert.equal(half.size, WIDTH + (BALL_SIZE - WIDTH) / 2, 'halfway: halfway to the ball');
  assert.deepEqual(half.head, { x: 360, y: 510 }, 'the head is under the finger');
  assert.deepEqual(half.tail, { x1: 384, y1: 500, x2: 360, y2: 510, width: TAIL_WIDTH }, 'the tail from the bar to the head, at most 20px wide');
  const small = stretchShape(root, { x: 375, y: 500 }, 0.2);
  assert.equal(small.tail.width, Math.min(small.size, TAIL_WIDTH), 'the tail is as wide as the head, at most 20px (the bar is wider than that now)');
  const full = stretchShape(root, { x: 340, y: 500 }, 1);
  assert.equal(full.size, BALL_SIZE, 'at 1 it is the 52px ball');
  assert.equal(full.scale, 1);
  assert.equal(stretchShape(root, { x: 395, y: 500 }, 0).head.x, 384, 'never right of the handle');
  assert.equal(stretchShape(root, { x: 340, y: 500 }, 3).size, BALL_SIZE, 'the progress is clamped');
  // The glide back: the middle of the bar, inside the visible terminal.
  assert.deepEqual(glideTarget(bar, AREA), { x: 384, y: 505 });
  assert.deepEqual(glideTarget({ left: 381, top: 700, right: 387, bottom: 740 }, AREA), { x: 384, y: 656 }, 'a bar under the keyboard: the bottom of the visible terminal');
  assert.equal(BALL_SIZE, 52);
});

test('the ball keeps the grab point, but in the edge band the grab offset shrinks, so the cursor reaches the edge; it stays inside the area', async () => {
  const { ballFor } = await load();
  const start = { x: 200, y: 300 };
  assert.deepEqual(ballFor({ x: 150, y: 250 }, { x: 10, y: -5 }, start, AREA), { x: 160, y: 245 }, 'it follows the finger from where it was grabbed');
  // Grabbed on its right side (the centre 18px left of the finger): at the right edge the centre is under the finger.
  assert.equal(ballFor({ x: 390, y: 300 }, { x: -18, y: 0 }, start, AREA).x, 390);
  // A touch that began within the margin (the docked ball) keeps its grab: no jump.
  const dock = { x: 362, y: 456 };
  assert.deepEqual(ballFor(dock, { x: 6, y: 4 }, dock, AREA), { x: 368, y: 460 }, 'no jump at the touch');
  assert.equal(ballFor({ x: 390, y: 456 }, { x: 6, y: 4 }, dock, AREA).x, 390, 'at the edge: no grab left, and clamped');
  assert.deepEqual(ballFor({ x: -40, y: 900 }, { x: 0, y: 0 }, start, AREA), { x: 0, y: 656 }, 'clamped inside the area');
});

test('the cell under a point: a column boundary and a buffer row, with the scrolled view', async () => {
  const { cellFromPoint } = await load();
  const screen = { left: 4, top: 60, right: 404, bottom: 660 }; // 40 cols of 10px, 30 rows of 20px
  assert.deepEqual(cellFromPoint({ x: 4, y: 60 }, screen, 40, 30), { col: 0, row: 0 });
  assert.deepEqual(cellFromPoint({ x: 48, y: 79 }, screen, 40, 30), { col: 4, row: 0 }, 'the nearest boundary (4.4 cells)');
  assert.deepEqual(cellFromPoint({ x: 50, y: 80 }, screen, 40, 30), { col: 5, row: 1 }, '4.6 cells: the boundary after the fifth');
  assert.deepEqual(cellFromPoint({ x: 100, y: 100 }, screen, 40, 30, 250), { col: 10, row: 252 }, 'scrolled: the buffer row is the screen row plus viewportY');
  assert.deepEqual(cellFromPoint({ x: 999, y: 999 }, screen, 40, 30, 5), { col: 40, row: 34 }, 'outside: the nearest cell');
});

test('the selection from the press point to the cursor is one start and a length, in either direction, over rows', async () => {
  const { selectionRange } = await load();
  assert.deepEqual(selectionRange({ col: 3, row: 2 }, { col: 9, row: 2 }, 40), { col: 3, row: 2, length: 6 }, 'one row, to the right');
  assert.deepEqual(selectionRange({ col: 9, row: 2 }, { col: 3, row: 2 }, 40), { col: 3, row: 2, length: 6 }, 'one row, to the left');
  assert.equal(selectionRange({ col: 7, row: 4 }, { col: 7, row: 4 }, 40), null, 'nothing between them');
  assert.deepEqual(selectionRange({ col: 21, row: 5 }, { col: 27, row: 6 }, 40), { col: 21, row: 5, length: 19 + 27 }, 'two rows: the rest of the first and the start of the next');
  assert.deepEqual(selectionRange({ col: 10, row: 103 }, { col: 30, row: 100 }, 40), { col: 30, row: 100, length: 3 * 40 - 20 }, 'upwards over several rows, in the scrolled buffer');
  assert.deepEqual(selectionRange({ col: 0, row: 7 }, { col: 40, row: 7 }, 40), { col: 0, row: 7, length: 40 }, 'a whole row up to the boundary after its last column');
});

test('the dwell: 600 ms still presses; a move of more than 6px restarts it; lifting or cancelling ends it', async () => {
  const { dwellStep, dwellProgress, DWELL_IDLE, DWELL_MS, DWELL_SLOP } = await load();
  assert.equal(DWELL_MS, 600);
  assert.equal(DWELL_SLOP, 6);
  let state = dwellStep(DWELL_IDLE, { type: 'down', x: 100, y: 100, t: 1000 });
  assert.equal(state.phase, 'waiting');
  assert.equal(dwellProgress(state, 1300), 0.5, 'half the ring');
  state = dwellStep(state, { type: 'move', x: 104, y: 103, t: 1200 });
  assert.equal(state.since, 1000, 'a move of 5px is still "still"');
  assert.equal(dwellStep(state, { type: 'tick', t: 1599 }).phase, 'waiting');
  const pressed = dwellStep(state, { type: 'tick', t: 1600 });
  assert.equal(pressed.phase, 'pressed', 'pressed at 600 ms');
  assert.equal(dwellProgress(pressed, 1600), 1);
  // A real move restarts the clock from the new place.
  state = dwellStep(state, { type: 'move', x: 110, y: 100, t: 1500 });
  assert.deepEqual(state, { phase: 'waiting', since: 1500, x: 110, y: 100 });
  assert.equal(dwellStep(state, { type: 'tick', t: 1700 }).phase, 'waiting', 'the old wait is gone');
  assert.equal(dwellStep(state, { type: 'tick', t: 2100 }).phase, 'pressed');
  // A move that comes after the wait was over presses first (where the ball stood), and then only selects.
  const late = dwellStep(state, { type: 'move', x: 160, y: 140, t: 2200 });
  assert.deepEqual(late, { phase: 'pressed', since: 2200, x: 110, y: 100 });
  assert.equal(dwellStep(late, { type: 'move', x: 300, y: 300, t: 2300 }), late, 'pressed stays pressed while moving');
  assert.equal(dwellStep(late, { type: 'up' }), DWELL_IDLE);
  assert.equal(dwellStep(state, { type: 'cancel' }), DWELL_IDLE);
  assert.equal(dwellProgress(DWELL_IDLE, 5000), 0);
  assert.equal(dwellStep(DWELL_IDLE, { type: 'tick', t: 9999 }), DWELL_IDLE, 'no finger: nothing happens');
});

test('scrolling with the button down: within 24px of the top (older) or bottom (newer) edge, faster nearer the edge', async () => {
  const { scrollSpeed, SCROLL_ZONE, SCROLL_MIN, SCROLL_MAX } = await load();
  const bounds = { left: 0, top: 60, right: 390, bottom: 660 };
  assert.equal(SCROLL_ZONE, 24);
  assert.equal(scrollSpeed(300, bounds), 0, 'the middle: no scrolling');
  assert.equal(scrollSpeed(60 + 24, bounds), 0, 'just outside the top zone');
  assert.equal(scrollSpeed(60, bounds), -SCROLL_MAX, 'at the top edge: fastest, upwards');
  assert.equal(scrollSpeed(659.5, bounds) > 0, true, 'at the bottom: downwards');
  near(scrollSpeed(660, bounds), SCROLL_MAX, 'at the very bottom edge');
  near(scrollSpeed(60 + 12, bounds), -(SCROLL_MIN + (SCROLL_MAX - SCROLL_MIN) / 2), 'halfway into the zone: halfway between the speeds');
  assert.ok(Math.abs(scrollSpeed(65, bounds)) > Math.abs(scrollSpeed(75, bounds)), 'nearer is faster');
});

test('intersect: the visible part of two rects, or null', async () => {
  const { intersect } = await load();
  assert.deepEqual(intersect({ left: 0, top: 56, right: 390, bottom: 740 }, { left: 0, top: 0, right: 390, bottom: 500 }), { left: 0, top: 56, right: 390, bottom: 500 });
  assert.equal(intersect({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 20, top: 0, right: 30, bottom: 10 }), null);
});

test('joinSelection: soft-wrapped rows continue, rows a program wrapped itself are one line again, anything else keeps its line break', async () => {
  const { joinSelection } = await load();
  const COLS = 36;
  const row = (text, extra = {}) => ({ text, wrapped: false, full: true, length: text.trimEnd().length, ...extra });
  const join = rows => joinSelection(rows, COLS);
  assert.equal(join([row('one line')]), 'one line');
  assert.equal(join([row('The quick brown fox '), row('jumps over', { wrapped: true })]), 'The quick brown fox jumps over', 'xterm soft wrap: as is');
  // The program cut the line at a space because the next word did not fit.
  assert.equal(join([row('She worked hard to accomplish her'), row('goal before the deadline.')]), 'She worked hard to accomplish her goal before the deadline.', 'one space');
  assert.equal(join([row('She worked hard to accomplish her'), row('goal before the deadline, and then'), row('rested.')]), 'She worked hard to accomplish her goal before the deadline, and then rested.', 'several rows');
  // The row ends far from the edge but the next word is long: it would not have fitted.
  assert.equal(join([row('Short line here'), row('unbelievablylongwordthatwouldnotfitonthatline')]), 'Short line here unbelievablylongwordthatwouldnotfitonthatline');
  assert.equal(join([row('A short line'), row('another line')]), 'A short line\nanother line', 'a row that did not need to break ends its line');
  assert.equal(join([row('https://example.com/a/very/long/pa'), row('th/in/the/middle')]), 'https://example.com/a/very/long/path/in/the/middle', 'a cut word: joined with nothing');
  assert.equal(join([row('see https://example.com/a/very/lon'), row('continues here')]), 'see https://example.com/a/very/lon continues here', 'a row with words: one space');
  assert.equal(join([row('A line that fills the whole width of'), row('')]), 'A line that fills the whole width of\n', 'a blank row stays');
  assert.equal(join([row('Items that run to the edge of screen'), row('- second item')]), 'Items that run to the edge of screen\n- second item', 'a list item starts a line');
  assert.equal(join([row('A line that fills the whole width of'), row('2. numbered')]), 'A line that fills the whole width of\n2. numbered');
  assert.equal(join([row('wrapped here at the very edge of th'), row('   indented rest')]), 'wrapped here at the very edge of th indented rest', 'the indent of the rest is dropped');
  assert.equal(join([row('She worked hard to accomplish her', { full: false }), row('goal before the deadline.')]), 'She worked hard to accomplish her\ngoal before the deadline.', 'a selection that stops inside a row does not join');
});

test('the edge scroll counts whole lines per frame and keeps the fraction', async () => {
  const { scrollStep } = await load();
  assert.deepEqual(scrollStep(0, 0, 16), { lines: 0, carry: 0 }, 'no speed: nothing, the fraction is dropped');
  assert.deepEqual(scrollStep(0.7, 0, 16), { lines: 0, carry: 0 });
  let step = scrollStep(0, 40, 16); // 0.64 of a line
  assert.equal(step.lines, 0);
  near(step.carry, 0.64, 'the fraction is kept');
  step = scrollStep(step.carry, 40, 16);
  assert.equal(step.lines, 1, 'two frames make a line');
  near(step.carry, 0.28, 'and the rest is kept');
  step = scrollStep(0, -40, 50);
  assert.equal(step.lines, -2, 'upward: negative lines');
  near(step.carry, 0, 'nothing left');
  let lines = 0;
  let carry = 0;
  for (let i = 0; i < 60; i++) ({ lines: step.lines, carry } = scrollStep(carry, 4, 1000 / 60), lines += step.lines);
  near(lines + carry, 4, '4 lines per second over one second of frames');
  assert.ok(lines >= 3, `whole lines were scrolled on the way (${lines})`);
});

test('the button goes to the program while it reports the mouse, else to the page; what each tracking mode is sent', async () => {
  const { buttonMode, programReports } = await load();
  assert.equal(buttonMode('none'), 'page', 'no mouse reporting: the page selects');
  assert.equal(buttonMode(undefined), 'page', 'an xterm without modes: the page');
  for (const mode of ['x10', 'vt200', 'drag', 'any']) assert.equal(buttonMode(mode), 'program', mode);
  assert.deepEqual(programReports('x10'), { release: false, motion: false, wheel: false, hover: false }, 'x10: the press only');
  assert.deepEqual(programReports('vt200'), { release: true, motion: false, wheel: true, hover: false }, 'vt200: press, release and wheel');
  assert.deepEqual(programReports('drag'), { release: true, motion: true, wheel: true, hover: false }, 'drag: and the motion with the button held, no hover');
  assert.deepEqual(programReports('any'), { release: true, motion: true, wheel: true, hover: true }, 'any (1003): and the hover with no button before the press');
});

test('the mouse handle: a sideways slide to either side pulls the ball out, up or down scrolls, the stretch points to the slide\'s side', async () => {
  const { handleAxis, slideSide, stretchProgress, stretchShape, HANDLE, BALL_SIZE } = await load();
  assert.equal(handleAxis(-12, 0), 'mouse', 'to the left');
  assert.equal(handleAxis(12, 0), 'mouse', 'to the right: the ball comes out on either side');
  assert.equal(handleAxis(9, 4), null, 'under 10px: not decided yet');
  assert.equal(handleAxis(7, 8), 'scroll', 'more down than sideways');
  assert.equal(handleAxis(-7, -8), 'scroll', 'more up than sideways');
  assert.equal(handleAxis(10, 10), 'scroll', 'as much up or down as sideways: a scroll');
  assert.equal(handleAxis(-11, 10), 'mouse');
  assert.equal(slideSide(-12), 'left');
  assert.equal(slideSide(12), 'right');
  near(stretchProgress({ x: 10, y: 0 }, { x: 30, y: 0 }, 'right'), 0.5, 'half of the 40px to the right');
  assert.equal(stretchProgress({ x: 10, y: 0 }, { x: 0, y: 0 }, 'right'), 0, 'back the other way: 0');
  assert.equal(stretchProgress({ x: 10, y: 0 }, { x: 80, y: 0 }, 'right'), 1);
  near(stretchProgress({ x: 380, y: 0 }, { x: 360, y: 0 }), 0.5, 'the default side is the left');
  near(stretchProgress({ x: 380, y: 0 }, { x: 360, y: 0 }, 'left'), 0.5, 'to the left');
  assert.equal(stretchProgress({ x: 380, y: 0 }, { x: 400, y: 0 }, 'left'), 0, 'back to the right: 0');
  const root = { x: 20, y: 400 };
  const right = stretchShape(root, { x: 14, y: 410 }, 0, 'right', HANDLE.width);
  assert.deepEqual(right.head, { x: 20, y: 410 }, 'never left of the handle for a slide to the right');
  assert.equal(right.size, HANDLE.width, 'it starts at the disc\'s width');
  const out = stretchShape(root, { x: 60, y: 400 }, 1, 'right', HANDLE.width);
  assert.equal(out.size, BALL_SIZE);
  assert.equal(out.head.x, 60);
  assert.equal(stretchShape({ x: 382, y: 0 }, { x: 390, y: 0 }, 0).head.x, 382, 'never right of the handle for a slide to the left');
});

test('the mouse handle\'s place: fractions of the area, the default height, kept inside the terminal on every side', async () => {
  const { handleCentre, placeFor, clampCentre, HANDLE, DEFAULT_PLACE } = await load();
  const area = { left: 0, top: 56, right: 390, bottom: 740 }; // the design's phone: the terminal from 56 to 740
  assert.deepEqual(DEFAULT_PLACE, { x: 1, y: null });
  assert.equal(HANDLE.reach, HANDLE.width / 2 + HANDLE.inset, 'the disc\'s radius and its inset');
  assert.deepEqual(handleCentre(DEFAULT_PLACE, area), { x: 370, y: 672 }, 'the default: the right edge 4px in (the 32px disc from 354 to 386), 68px above the bottom');
  assert.deepEqual(handleCentre({ x: 0, y: 0.5 }, area), { x: 20, y: 398 }, 'the left edge, half way down');
  assert.deepEqual(handleCentre({ x: 0.5, y: 0.5 }, area), { x: 195, y: 398 }, 'anywhere: the middle of the terminal');
  assert.deepEqual(handleCentre({ x: 0.25, y: 0.75 }, area), { x: 97.5, y: 569 });
  assert.equal(handleCentre({ x: 0.5, y: 0 }, area).y, 56 + HANDLE.reach, 'the whole disc stays below the top');
  assert.equal(handleCentre({ x: 0.5, y: 1 }, area).y, 740 - HANDLE.reach, 'and above the bottom');
  assert.equal(handleCentre({ x: 0, y: 0.5 }, area).x, HANDLE.reach, 'and inside the left edge');
  assert.equal(handleCentre({ x: 1, y: 0.5 }, area).x, 390 - HANDLE.reach, 'and the right one');
  // The same fractions on another size (a rotation, the keyboard): the place follows the area.
  assert.deepEqual(handleCentre({ x: 0.5, y: 0.5 }, { left: 0, top: 0, right: 844, bottom: 390 }), { x: 422, y: 195 });
  assert.deepEqual(handleCentre({ x: 1, y: 0.9 }, { left: 0, top: 56, right: 390, bottom: 400 }), { x: 370, y: 56 + 0.9 * 344 }, 'a shorter area (the keyboard) keeps the fraction');
  assert.equal(handleCentre(DEFAULT_PLACE, { left: 0, top: 0, right: 390, bottom: 30 }).y, 15, 'a terminal too small: its middle');
  assert.equal(handleCentre({ x: 0.5, y: 0.5 }, { left: 0, top: 0, right: 30, bottom: 300 }).x, 15, 'too narrow: its middle');
  // Let go at a centre: it stays where it is, kept inside, as fractions.
  const kept = placeFor({ x: 100, y: 300 }, area);
  assert.deepEqual(kept.centre, { x: 100, y: 300 }, 'it stays where the finger left it, no snap to an edge');
  near(kept.place.x, 100 / 390, 'x as a fraction of the width');
  near(kept.place.y, (300 - 56) / 684, 'y as a fraction of the height');
  const back = handleCentre(kept.place, area);
  near(back.x, kept.centre.x, 'the stored place gives the same centre back');
  near(back.y, kept.centre.y, 'in both directions');
  const low = placeFor({ x: 900, y: 900 }, area);
  assert.deepEqual(low.centre, { x: 390 - HANDLE.reach, y: 740 - HANDLE.reach }, 'let go outside the terminal: kept inside');
  assert.deepEqual([low.place.x < 1, low.place.y < 1], [true, true]);
  assert.deepEqual(placeFor({ x: -50, y: 10 }, area).centre, { x: HANDLE.reach, y: 56 + HANDLE.reach });
  assert.deepEqual(clampCentre({ x: -50, y: 10 }, area, 18, 84), { x: 9, y: 98 }, 'a box kept inside');
  assert.deepEqual(clampCentre({ x: 500, y: 900 }, area, 18, 84), { x: 381, y: 698 });
});

test('the mouse handle\'s long press: held still within 6px', async () => {
  const { heldStill, HOLD_SLOP, HOLD_MS } = await load();
  assert.deepEqual([HOLD_SLOP, HOLD_MS], [6, 500]);
  assert.equal(heldStill({ x: 0, y: 0 }, { x: 0, y: 0 }), true);
  assert.equal(heldStill({ x: 0, y: 0 }, { x: 3, y: 4 }), true, '5px: still');
  assert.equal(heldStill({ x: 0, y: 0 }, { x: 6, y: 0 }), true, 'exactly 6px: still');
  assert.equal(heldStill({ x: 0, y: 0 }, { x: 5, y: 4 }), false, 'more than 6px: a slide');
});

test('the mouse handle\'s stored place: { x, y } read back safely, the first version\'s { edge, y } still loads, garbage is the default', async () => {
  const { parsePlace, serializePlace, DEFAULT_PLACE, handleCentre } = await load();
  assert.deepEqual(parsePlace('{"x":0.25,"y":0.5}'), { x: 0.25, y: 0.5 });
  assert.deepEqual(parsePlace('{"x":0,"y":0}'), { x: 0, y: 0 }, 'the corner is a place');
  assert.deepEqual(parsePlace('{"x":1,"y":null}'), { x: 1, y: null });
  assert.deepEqual(parsePlace('{"x":0.4}'), { x: 0.4, y: null }, 'no height: the default height');
  // The first version: the edge and the height.
  assert.deepEqual(parsePlace('{"edge":"left","y":0.25}'), { x: 0, y: 0.25 }, 'left is the left edge position');
  assert.deepEqual(parsePlace('{"edge":"right","y":null}'), { x: 1, y: null }, 'right is the right edge position');
  assert.deepEqual(parsePlace('{"edge":"right"}'), { x: 1, y: null });
  const area = { left: 0, top: 56, right: 390, bottom: 740 };
  assert.deepEqual(handleCentre(parsePlace('{"edge":"right","y":null}'), area), { x: 370, y: 672 }, 'an old right place sits where it sat: 4px in from the right edge');
  assert.deepEqual(handleCentre(parsePlace('{"edge":"left","y":0.5}'), area), { x: 20, y: 398 }, 'an old left place too');
  assert.deepEqual(parsePlace('{"x":0.5,"y":0.5,"edge":"left"}'), { x: 0.5, y: 0.5 }, 'a free place wins over a stray edge');
  for (const bad of [null, undefined, '', 'not json', '42', 'null', '[]', '{"edge":"top","y":0.5}', '{"y":0.5}', '{"edge":1}', '{"x":2}', '{"x":-0.1,"y":0.5}', '{"x":"0.5"}', '{"x":null}']) {
    assert.deepEqual(parsePlace(bad), DEFAULT_PLACE, `falls back to the default: ${bad}`);
  }
  for (const bad of ['{"x":0.3,"y":1.5}', '{"x":0.3,"y":-0.1}', '{"x":0.3,"y":"0.5"}', '{"x":0.3,"y":true}']) {
    assert.deepEqual(parsePlace(bad), { x: 0.3, y: null }, `a bad height keeps x: ${bad}`);
  }
  assert.equal(serializePlace({ x: 0.123456, y: 0.987654 }), '{"x":0.123,"y":0.988}');
  assert.equal(serializePlace({ x: 1, y: null }), '{"x":1,"y":null}');
  assert.equal(serializePlace({ x: 7, y: -2 }), '{"x":1,"y":0}', 'written only as a valid place');
  assert.equal(serializePlace({ x: 'a', y: 'b' }), '{"x":1,"y":null}');
  assert.equal(serializePlace({ edge: 'left', y: 0.5 }), '{"x":1,"y":0.5}', 'an old place object is no place: the default x');
  assert.deepEqual(parsePlace(serializePlace({ x: 0.8, y: 0.2 })), { x: 0.8, y: 0.2 }, 'round trip');
});

test('the handle\'s disc has the Android ball\'s numbers: 32px, a 0.75px band, a 1.25px ring, the 0.95 times scaled wheel with five ribs', async () => {
  const { HANDLE, HANDLE_LOOK: look } = await load();
  assert.deepEqual([HANDLE.width, HANDLE.height, HANDLE.moveScale, HANDLE.inset, HANDLE.reach], [32, 32, 1.1, 4, 20]);
  assert.equal(HANDLE.hitWidth, 44);
  assert.ok(HANDLE.hitHeight >= 44, 'the box is at least 44px in each direction');
  assert.ok(HANDLE.hitWidth >= HANDLE.moveSize && HANDLE.hitHeight >= HANDLE.moveSize, 'the moved disc with its ring fits the box');
  assert.ok(HANDLE.moveSize / 2 <= HANDLE.reach, 'and the clamp of the disc\'s centre keeps the moved disc inside too');
  assert.ok(HANDLE.moveSize >= HANDLE.width * HANDLE.moveScale + look.moveRing * HANDLE.moveScale);
  assert.deepEqual([look.radius, look.band, look.ring, look.moveRing], [16, 0.75, 1.25, 2]);
  near(look.ringOuter, 15.25, 'the ring\'s outer edge is 0.75px in from the rim');
  near(look.ringMiddle, 14.625, 'its middle');
  assert.equal(look.wheel.length, 6, 'tabs, rim and body, each an outline shape and the part inside it');
  assert.deepEqual(look.wheel.map(shape => shape.fill), ['outline', 'ring', 'outline', 'ring', 'outline', 'wheel']);
  const [tabOut, , rimOut, , bodyOut, body] = look.wheel;
  near(tabOut.halfWidth, 7.4 * 0.95, 'the tabs');
  near(rimOut.halfHeight, 10.7 * 0.95, 'the rim');
  near(bodyOut.corner, 2.2 * 0.95, 'the body\'s outline');
  near(body.halfHeight, 10.85 * 0.95, 'the body');
  assert.ok(bodyOut.halfHeight + 0.5 < look.ringMiddle - look.ring / 2, 'the wheel clears the ring');
  assert.equal(look.ribs.length, 5);
  near(look.ribs[0], -8.4 * 0.95, 'the first rib');
  near(look.ribs[2], 0, 'the middle rib');
  near(look.ribs[4], 8.4 * 0.95, 'the last rib');
  near(look.ribWidth, 1.1 * 0.95, 'the ribs\' thickness');
  near(look.ribHalf, 1.85 * 0.95, 'half the ribs\' length');
});

test('the wheel\'s ribs turn like a drum: the rest layout is the five ribs of the look, a whole spacing is the rest layout again, the others fade and hide on the back half', async () => {
  const { HANDLE_LOOK: look, RIB_TOTAL, ribLayout } = await load();
  const shown = turn => ribLayout(turn).filter(rib => rib.scale > 0);
  assert.equal(ribLayout(0).length, RIB_TOTAL);
  const rest = shown(0);
  assert.equal(rest.length, 5, 'five ribs at rest, the others on the back half');
  rest.forEach((rib, index) => { near(rib.y, look.ribs[index], `rib ${index} at rest`); assert.equal(rib.scale, 1, 'full size and opacity at rest'); });
  assert.deepEqual(ribLayout(), ribLayout(0), 'no turn is the rest layout');
  // A whole number of spacings is the same set of heights (other ribs in the places), whichever way it turned, and a full circle too.
  for (const turn of [1, 2, 3, 7, 10, -4, 9]) {
    const ys = shown(turn).map(rib => rib.y).sort((a, b) => a - b);
    ys.forEach((y, index) => near(y, look.ribs[index], `turn ${turn}, rib ${index}`));
    assert.ok(shown(turn).every(rib => rib.scale === 1));
  }
  // A quarter of a spacing moves the ribs of the rest span by a quarter of 4.2 * 0.95 px, down.
  const quarter = shown(0.25);
  [-2, -1, 0, 1].forEach((step, index) => assert.ok(quarter.some(rib => Math.abs(rib.y - (step + 0.25) * 4.2 * 0.95) < 1e-9), `the rib ${index} moved down by a quarter spacing`));
  // The ribs thin out and fade beyond the rest span, never past the wheel's body, and every height stays inside the body capsule.
  for (let turn = 0; turn < RIB_TOTAL; turn += 0.05) {
    for (const rib of ribLayout(turn)) {
      assert.ok(rib.scale >= 0 && rib.scale <= 1);
      if (rib.scale > 0) assert.ok(Math.abs(rib.y) < look.body.halfHeight - look.ribWidth / 2, `rib at ${rib.y} stays inside the body at turn ${turn}`);
    }
    // Moving a little never makes a rib jump: the continuity of every height and size (ribs that wrap to the other side are the one hidden at the side).
    const a = ribLayout(turn);
    const b = ribLayout(turn + 0.01);
    a.forEach((rib, index) => { if (rib.scale > 0 && b[index].scale > 0) { assert.ok(Math.abs(rib.y - b[index].y) < 0.1, 'continuous height'); assert.ok(Math.abs(rib.scale - b[index].scale) < 0.2, 'continuous fade'); } });
  }
  const partway = shown(0.3).filter(rib => rib.scale < 1);
  assert.ok(partway.length >= 1 && partway.every(rib => rib.scale > 0 && Math.abs(rib.y) > look.ribs[4]), 'a rib past the rest span is thinner and fainter');
  assert.ok(shown(0.45).length <= 5);
});

test('the wheel turns by one rib spacing for every detent of scroll, ribs moving down when the content moves toward later lines, and settles back to the rest layout', async () => {
  const { RIB_TOTAL, RIB_SETTLE, WHEEL, ribLayout, settleTurn, turnAfter } = await load();
  near(turnAfter(0, WHEEL.detent), 1, 'one detent is one spacing');
  near(turnAfter(0, 5), 0.25, 'a quarter of a detent');
  near(turnAfter(0, 2 * WHEEL.detent), 2, 'two detents');
  assert.ok(turnAfter(0, 5) > 0 && ribLayout(turnAfter(0, 5)).some(rib => rib.scale > 0 && Math.abs(rib.y) < 1 && rib.y > 0.5), 'toward later lines (positive): the ribs move down');
  near(turnAfter(0, -5), RIB_TOTAL - 0.25, 'toward older lines: it turns the other way, kept from 0 up to the circle');
  near(turnAfter(RIB_TOTAL - 0.1, 0.3 * WHEEL.detent), 0.2, 'it wraps around the circle');
  assert.equal(turnAfter(3, 0), 3, 'no scroll, no turn');
  assert.equal(turnAfter(0.5, 3 * RIB_TOTAL * WHEEL.detent), 0.5, 'a number of whole circles is the same place');
  // The settle: toward the nearest whole spacing, never past it, reaching it in under 150 ms from the worst place (half a spacing), and 0 once there.
  assert.equal(settleTurn(0, 16), 0);
  let turn = 3.4;
  let gap = 0.4;
  while (turn) {
    turn = settleTurn(turn, 16);
    if (turn) { assert.ok(Math.abs(turn - 3) < gap, 'closer to the whole spacing at every step'); gap = Math.abs(turn - 3); }
  }
  let half = 4.5 - 0.0001;
  let time = 0;
  while (half) { half = settleTurn(half, 16); time += 16; }
  assert.ok(time <= 150, `settles from the worst place in at most 150 ms (${time} ms)`);
  assert.equal(settleTurn(2.9, 0), 2.9, 'no time, no step');
  assert.equal(settleTurn(2.99, 1000), 0, 'a whole spacing is the rest layout: 0');
  assert.deepEqual(ribLayout(settleTurn(7.015, 16)), ribLayout(0), 'the rest layout at the end');
});

test('the wheel: the scroll is 3 times the finger\'s travel, like a mouse wheel: finger down toward later (newer) lines, finger up toward older ones', async () => {
  const { WHEEL, wheelContent, STALE_MS } = await load();
  assert.deepEqual({ ...WHEEL }, { gain: 3, detent: 20, flingSpeed: 900, maxSpeed: 9000, tau: 325, stopSpeed: 30, window: 100 }, 'the Android ball\'s constants');
  assert.equal(STALE_MS, 3000);
  assert.equal(wheelContent(10), 30, 'finger down 10px: 30px toward later (newer) lines');
  assert.equal(wheelContent(-10), -30, 'finger up 10px: 30px toward older lines');
  assert.equal(wheelContent(0) + 0, 0);
  assert.ok(wheelContent(1) > 0 && wheelContent(-1) < 0, 'the sign is the finger\'s: down positive');
});

test('the smooth scroll: the ease is exact for any frame time, converges and never passes the target', async () => {
  const { SMOOTH, easeStep } = await load();
  assert.deepEqual({ ...SMOOTH }, { tau: 90, rest: 0.5 }, 'about 90 ms, rest within half a pixel');
  assert.ok(SMOOTH.tau >= 80 && SMOOTH.tau <= 100, 'a short ease: 80 to 100 ms');
  assert.equal(easeStep(3, 10, 0), 3, 'no time, no step');
  assert.equal(easeStep(3, 10, -5), 3, 'a negative time is no step either');
  near(easeStep(0, 10, SMOOTH.tau), 10 * (1 - Math.exp(-1)), 'one time constant closes 63% of the distance');
  assert.equal(easeStep(0, 10, Infinity), 10, 'an infinite time is the target');
  assert.equal(easeStep(2, 10, 50, 0, 0), 10, 'a time constant of 0 is the target');
  // The same end for one long frame, many short ones or uneven ones: the frame rate does not matter.
  const run = frames => frames.reduce((shown, dt) => easeStep(shown, 100, dt), -40);
  const total = 480;
  const one = run([total]);
  near(run(Array(30).fill(total / 30)), one, '30 frames of 16 ms');
  near(run(Array(8).fill(total / 8)), one, '8 slow frames of 60 ms');
  near(run([5, 100, 1, 250, 124]), one, 'uneven frames');
  near(one, 100 + (-40 - 100) * Math.exp(-total / SMOOTH.tau), 'the closed form');
  // Monotonic in both directions, and it never overshoots, however long the frame.
  for (const [from, to] of [[0, 50], [50, 0], [-7, -3], [4, -9]]) {
    let shown = from;
    for (const dt of [1, 16, 16, 33, 200, 1000, 16, 5000]) {
      const next = easeStep(shown, to, dt);
      assert.ok(Math.sign(to - next) === Math.sign(to - shown) || next === to, `no overshoot ${from} -> ${to} (${shown} -> ${next})`);
      assert.ok(Math.abs(to - next) <= Math.abs(to - shown) + 1e-12, 'always closer');
      shown = next;
    }
    assert.ok(Math.abs(to - shown) < 1e-6, 'converges');
  }
  // "within": at that distance it is on the target, so the loop can stop.
  assert.equal(easeStep(0, 10, 16, 9), 10, 'one frame leaves less than 9: on the target');
  assert.notEqual(easeStep(0, 10, 16, 0.5), 10, 'farther than the rest distance: still going');
  assert.equal(easeStep(9.8, 10, 16, 0.5), 10, 'a last 0.2 is the target');
  assert.equal(easeStep(10, 10, 16), 10, 'on it: stays');
  let n = 0;
  for (let shown = 0; shown !== 7; n += 1) { shown = easeStep(shown, 7, 16, 0.5 / 16); assert.ok(n < 400, 'it ends'); }
  assert.ok(n * 16 < 1000, `a line closes in under a second (${n} frames)`);
});

test('the smooth scroll: the shown position is whole lines to send plus a fraction of a line for the picture', async () => {
  const { splitShown, renderShift } = await load();
  assert.deepEqual(splitShown(0), { lines: 0, fraction: 0 });
  const up = splitShown(1.2);
  assert.equal(up.lines, 1, 'later: the nearest line');
  near(up.fraction, 0.2, 'and the rest as the fraction');
  const down = splitShown(-2.7);
  assert.equal(down.lines, -3, 'older: the nearest line');
  near(down.fraction, 0.3, 'and the rest, positive');
  assert.deepEqual(splitShown(0.5), { lines: 1, fraction: -0.5 }, 'a half goes later');
  assert.deepEqual(splitShown(-0.5), { lines: 0, fraction: -0.5 }, 'a negative half goes toward zero, never a negative zero');
  assert.ok(!Object.is(splitShown(-0.2).lines, -0) && !Object.is(splitShown(-0.2).fraction, -0));
  // Lines already sent are taken off, and the fraction is the same.
  assert.deepEqual(splitShown(5.25, 5), { lines: 0, fraction: 0.25 }, 'five lines are sent: nothing more to send');
  assert.deepEqual(splitShown(5.75, 5), { lines: 1, fraction: -0.25 }, 'past the half: the next line, the picture a quarter behind it');
  assert.deepEqual(splitShown(-1.25, 2), { lines: -3, fraction: -0.25 });
  // The sum is always the shown position, the fraction never reaches a whole half-line on the plus side.
  for (let shown = -6; shown <= 6; shown += 0.0625) {
    const { lines, fraction } = splitShown(shown, 1);
    near(1 + lines + fraction, shown, `lines + fraction is the position (${shown})`);
    assert.ok(fraction >= -0.5 && fraction < 0.5, `the fraction is within half a line (${shown}: ${fraction})`);
  }
  // The picture's shift: the rows drawn are those of `rendered`, the picture is at `logical + fraction`.
  assert.equal(renderShift(10, 10, 0) + 0, 0, 'drawn where it should be: no shift');
  near(renderShift(10, 10, 0.25), -0.25, 'a quarter of a row further on: the rows go up a quarter');
  near(renderShift(10, 10, -0.25), 0.25, 'and behind: down');
  near(renderShift(10, 12, 0.5), -1, 'xterm still draws two lines behind: the shift is capped at a row');
  near(renderShift(14, 10, 0.5), 1, 'or ahead');
  assert.equal(renderShift(10, 11, -0.25), -0.75, 'told one line more: the rows still at the old line go up by the rest');
});

test('the wheel: a detent tick for every 20px of scroll, either way, counting again after a turn', async () => {
  const { detentStep } = await load();
  assert.deepEqual(detentStep(0, 19), { ticks: 0, travel: 19 });
  assert.deepEqual(detentStep(19, 1), { ticks: 1, travel: 0 }, 'the 20th px ticks');
  assert.deepEqual(detentStep(0, 65), { ticks: 3, travel: 5 }, 'a big step crosses several');
  assert.deepEqual(detentStep(0, -45), { ticks: 2, travel: -5 }, 'the other way too');
  assert.deepEqual(detentStep(15, -10), { ticks: 0, travel: -10 }, 'a turn of direction starts counting again');
  assert.deepEqual(detentStep(7, 0), { ticks: 0, travel: 7 }, 'no distance, no change');
  let travel = 0;
  let ticks = 0;
  for (let i = 0; i < 100; i += 1) { const step = detentStep(travel, 3); travel = step.travel; ticks += step.ticks; }
  assert.equal(ticks, 15, '300px: 15 ticks, however it is cut into steps');
});

test('the wheel: the finger\'s speed from its last 100ms, and the speed a lift flings at', async () => {
  const { addSample, fingerSpeed, flingStart, WHEEL } = await load();
  let samples = [];
  assert.equal(fingerSpeed(samples), 0, 'no samples');
  samples = addSample(samples, 500, 0);
  assert.equal(fingerSpeed(samples), 0, 'one sample');
  for (let t = 16; t <= 160; t += 16) samples = addSample(samples, 500 - t * 2, t); // 2px per ms up: 2000px per second
  assert.ok(samples.every(sample => 160 - sample.t <= WHEEL.window) && samples.length >= 2, 'only the last 100ms stay');
  near(fingerSpeed(samples), -2000, 'the finger moves up at 2000 px/s');
  // A finger that rested before the lift (the lift is the sample after a long pause) does not fling.
  const rested = addSample(samples, 500 - 320, 460);
  assert.equal(rested.length, 2);
  assert.equal(fingerSpeed(rested), 0);
  assert.equal(fingerSpeed([{ y: 0, t: 5 }, { y: 10, t: 5 }]), 0, 'no time between the samples');
  // The fling follows the finger's sign (down: later lines), from 900 px/s of scroll (300 px/s of finger), at most 9000.
  assert.equal(flingStart(2000), 6000, 'finger down 2000 px/s: 6000 px/s toward later lines');
  assert.equal(flingStart(-2000), -6000, 'finger up: toward older lines');
  assert.equal(flingStart(299), 0, 'under 900 px/s of scroll: no fling');
  assert.equal(flingStart(-299), 0);
  assert.equal(flingStart(300), 900, 'exactly 900: a fling');
  assert.equal(flingStart(-300), -900);
  assert.equal(flingStart(100000), 9000, 'capped');
  assert.equal(flingStart(-100000), -9000);
  assert.equal(flingStart(0) + 0, 0);
});

test('the wheel: the fling slows down exponentially (time constant 325 ms), stops under 30 px/s and is exact for any frame length', async () => {
  const { flingStep, WHEEL } = await load();
  assert.deepEqual(flingStep(0, 16), { distance: 0, speed: 0 }, 'not moving');
  assert.deepEqual(flingStep(900, 0), { distance: 0, speed: 900 }, 'no time, no step');
  const tau = WHEEL.tau;
  const one = flingStep(1000, tau);
  near(one.speed, 1000 / Math.E, 'after one time constant the speed is 1/e');
  near(one.distance, (1000 * tau * (1 - 1 / Math.E)) / 1000, 'and the distance is the integral');
  // Frame-time exact: the same total distance and speed in 16ms frames, in 50ms frames and in one step.
  const run = frame => { let speed = 1000; let total = 0; for (let t = 0; t < 800; t += frame) { const step = flingStep(speed, frame); speed = step.speed; total += step.distance; } return { speed, total }; };
  const fine = run(16);
  const coarse = run(50);
  const once = (() => { const step = flingStep(1000, 800); return { speed: step.speed, total: step.distance }; })();
  near(fine.total, once.total, '16ms frames');
  near(coarse.total, once.total, '50ms frames');
  near(fine.speed, once.speed, 'the speed too');
  assert.deepEqual(flingStep(-1000, tau).distance < 0, true, 'older lines: negative');
  // It stops under 30 px/s: from 900 px/s that is after tau * ln(30) ms = 1105 ms.
  let speed = 900;
  let t = 0;
  while (speed && t < 5000) { speed = flingStep(speed, 16).speed; t += 16; }
  assert.ok(t >= 1090 && t <= 1130, `stopped after ${t}ms`);
  assert.equal(flingStep(-40, 16).speed < 0, true, 'well above 30: still moving');
  assert.equal(flingStep(-30.1, 1000).speed, 0, 'under 30 after the step: stopped');
});

test('gestureArea: the handle\'s touch box, 8px taller above and below, widened to a screen edge it is within 24px of, in whole CSS pixels', async () => {
  const { gestureArea, GESTURE_MARGIN, GESTURE_EDGE, HANDLE } = await load();
  assert.deepEqual([GESTURE_MARGIN, GESTURE_EDGE], [8, 24]);
  assert.equal(HANDLE.hitWidth, 44);
  assert.equal(HANDLE.hitHeight, 56);
  // Near the right edge (the default place: the box from 348 to 392 on a 390px view): from the box's left to the width of the view; 8px more above and below.
  assert.equal(gestureArea({ left: 348, top: 100, viewWidth: 390 }), '348,92,44,72', 'the box reaches 2px past the edge of the view: the width stays the box\'s');
  assert.equal(gestureArea({ left: 346, top: 100, viewWidth: 390 }), '346,92,44,72', 'the box ends at the edge');
  assert.equal(gestureArea({ left: 330, top: 100, viewWidth: 390 }), '330,92,60,72', 'within 24px of the right edge: widened to it');
  // Near the left edge: from x 0 to the box's right side.
  assert.equal(gestureArea({ left: 0, top: 100, viewWidth: 390 }), '0,92,44,72');
  assert.equal(gestureArea({ left: -2, top: 100, viewWidth: 390 }), '0,92,42,72', 'a box a little outside the screen starts at 0');
  assert.equal(gestureArea({ left: 23, top: 100, viewWidth: 390 }), '0,92,67,72', 'within 24px of the left edge: widened to it');
  // In the middle of the screen: the box itself, no widening.
  assert.equal(gestureArea({ left: 24, top: 100, viewWidth: 390 }), '24,92,44,72', '24px from the edge is not within it');
  assert.equal(gestureArea({ left: 173, top: 100, viewWidth: 390 }), '173,92,44,72');
  assert.equal(gestureArea({ left: 322, top: 100, viewWidth: 390 }), '322,92,44,72', '24px from the right edge: the box itself');
  assert.equal(gestureArea({ left: 323, top: 100, viewWidth: 390 }), '323,92,67,72');
  // Near the top of the view the margin stops at 0 and the height shrinks with it.
  assert.equal(gestureArea({ left: 173, top: 3, viewWidth: 390 }), '173,0,44,67');
  assert.equal(gestureArea({ left: 173, top: 0, viewWidth: 390 }), '173,0,44,64');
  // Fractions grow the area outward, never inward.
  assert.equal(gestureArea({ left: 173.4, top: 100.3, viewWidth: 390.4 }), '173,92,45,73');
  // A narrow view: the box is near both edges and takes the whole width.
  assert.equal(gestureArea({ left: 10, top: 10, viewWidth: 60 }), '0,2,60,72');
});

test('the Android app\'s floating ball has no bridge to the page any more (removed 2026-12-10), and the spring of the old handle is gone', async () => {
  const model = await load();
  for (const gone of ['springPull', 'springSpeed', 'SPRING', 'SPRING_MS']) assert.equal(model[gone], undefined, `${gone} is gone`);
  for (const gone of ['ballMessage', 'carryLines', 'terminalBox', 'BALL_FORMS', 'BALL_PHASES', 'BALL_SCROLL_MAX', 'BALL_COORD_MAX']) {
    assert.equal(model[gone], undefined, `${gone} is gone`);
  }
  // The page's own cursor is still kept inside the visible cells.
  assert.deepEqual(model.insideCells({ x: -5, y: 900 }, { left: 4, top: 60, right: 386, bottom: 700 }), { x: 4, y: 699.5 });
});

test('the pointer: a classic arrow with its tip at the origin, mirrored near the right and bottom edges so its body is never cut off', async () => {
  const { POINTER, pointerFlip, cursorFor, BALL_SIZE } = await load();
  assert.equal(BALL_SIZE, 52);
  assert.ok(POINTER.path.startsWith('M0 0'), 'the tip is the origin: where the mouse is');
  assert.ok(POINTER.width >= 8.5 && POINTER.width <= 9.5 && POINTER.height >= 13 && POINTER.height <= 14, `about 9 x 13.5px, 3/4 of the first 12 x 18 (${POINTER.width} x ${POINTER.height})`);
  near(POINTER.width, 11.7 * 0.75, 'exactly 3/4 of the first width');
  near(POINTER.height, 18 * 0.75, 'and of the first height');
  // Every point of the path lies within width x height, and the outline is 3/4 of the first 1.5px around it: at least 1px of dark edge to read on light text.
  const numbers = POINTER.path.match(/-?[\d.]+/g).map(Number);
  assert.ok(Math.max(...numbers) <= POINTER.height + 1e-9);
  near(POINTER.outline, 1.5 * 0.75, 'the outline scales with it');
  assert.ok(POINTER.outline >= 1, 'a dark edge of at least 1px stays');
  const area = { left: 0, top: 56, right: 390, bottom: 656 };
  const reachX = POINTER.width + POINTER.outline;
  const reachY = POINTER.height + POINTER.outline;
  assert.deepEqual(pointerFlip({ x: 200, y: 300 }, area), { x: false, y: false }, 'away from the edges: the arrow as it is');
  assert.deepEqual(pointerFlip({ x: 390 - reachX, y: 300 }, area), { x: false, y: false }, 'the body just fits');
  assert.deepEqual(pointerFlip({ x: 390 - reachX + 0.1, y: 300 }, area), { x: true, y: false }, 'mirrored sideways once it would pass the right edge');
  assert.deepEqual(pointerFlip({ x: 200, y: 656 - reachY + 0.1 }, area), { x: false, y: true }, 'and upward at the bottom');
  assert.deepEqual(pointerFlip({ x: 389.5, y: 655.5 }, area), { x: true, y: true }, 'in the last cell: both');
  assert.deepEqual(pointerFlip({ x: 0, y: 56 }, area), { x: false, y: false }, 'the top left corner: no flip');
  // The whole range the cursor can take: the arrow, mirrored or not, stays inside the area on every side.
  // The body without its outline: from the tip toward the body's side. (The outline around the tip itself may pass the edge by that much.)
  const extent = (tip, flip) => ({
    left: tip.x - (flip.x ? reachX : POINTER.outline), right: tip.x + (flip.x ? 0 : reachX),
    top: tip.y - (flip.y ? reachY : POINTER.outline), bottom: tip.y + (flip.y ? 0 : reachY),
  });
  for (let b = 0; b <= 390; b += 1.5) {
    for (let c = 56; c <= 656; c += 6) {
      const tip = cursorFor({ x: b, y: c }, area);
      const box = extent(tip, pointerFlip(tip, area));
      assert.ok(box.right <= area.right + 1e-9 && box.bottom <= area.bottom + 1e-9, `the body is not cut off at the right or bottom (ball ${b}, ${c}: ${JSON.stringify(box)})`);
      assert.ok(box.left >= area.left - POINTER.outline - 1e-9 && box.top >= area.top - POINTER.outline - 1e-9, 'nor over the left or top edge beyond its outline');
    }
  }
  // An area narrower or shorter than the arrow cannot hold it either way: it is left as it is.
  assert.deepEqual(pointerFlip({ x: 5, y: 5 }, { left: 0, top: 0, right: 10, bottom: 10 }), { x: false, y: false });
});
