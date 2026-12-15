// The rules of the input block on the left edge (scripts/h5-shell/input-block.mjs; "The input block on the left edge" in docs/design/page-terminal-and-bottom-bar.md): when
// the mode is on (every combination of its inputs), the stored distance and its bad values, the clamp for a tall box and a short window, the stored value kept while only
// the shown one is clamped, a drag, the mouse handle's right inset and its left-edge clearance, and the shortcut. The real page is scripts/test-h5-input-block-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'input-block.mjs')).href);
// A terminal area of 1000 x 600 at (300, 100) in page coordinates; the handle's touch box is 44 x 56.
const AREA = { left: 300, top: 100, right: 1300, bottom: 700 };
const handleAt = (side, bottomFromArea) => {
  const bottom = AREA.bottom - bottomFromArea;
  const left = side === 'right' ? AREA.right - 44 : AREA.left;
  return { left, right: left + 44, top: bottom - 56, bottom };
};

test('the mode is on only for a computer, the single view, a Claude session, an area of 560px or more and the switch on', async () => {
  const { inputBlockOn } = await load();
  const base = { input: 'pointer', agent: 'claude', width: 800, enabled: true };
  assert.equal(inputBlockOn(base), true);
  const bad = [
    { input: 'touch' }, { input: undefined }, { agent: null }, { agent: 'notebook' }, { agent: 'codex' }, { agent: '' },
    { width: 559 }, { width: 0 }, { width: undefined }, { width: NaN }, { enabled: false },
  ];
  for (const change of bad) assert.equal(inputBlockOn({ ...base, ...change }), false, JSON.stringify(change));
  assert.equal(inputBlockOn({ ...base, width: 560 }), true, '560px is enough');
  assert.equal(inputBlockOn({ ...base, enabled: undefined }), true, 'a switch never set is on');
  assert.equal(inputBlockOn(), false);
  // Every combination of the four conditions: on only when all hold.
  for (const input of ['pointer', 'touch']) for (const agent of ['claude', null]) for (const width of [540, 560]) for (const enabled of [true, false]) {
    assert.equal(inputBlockOn({ input, agent, width, enabled }), input === 'pointer' && agent === 'claude' && width >= 560 && enabled, JSON.stringify({ input, agent, width, enabled }));
  }
});

test('the stored distance is one whole number; anything else is 96', async () => {
  const { parseBottom, bottomText, BLOCK } = await load();
  assert.equal(BLOCK.DEFAULT_BOTTOM, 96);
  assert.equal(parseBottom('176'), 176);
  assert.equal(parseBottom('0'), 0);
  assert.equal(parseBottom(' 40 '), 40);
  for (const bad of [null, undefined, '', 'abc', '-5', '12.5', '1e3', '99999999', '{"x":1}', 5, NaN]) assert.equal(parseBottom(bad), 96, String(bad));
  assert.equal(bottomText(176.4), '176');
  assert.equal(bottomText(-3), '0');
  assert.equal(parseBottom(bottomText(250)), 250);
});

test('the clamp keeps the bottom edge in the area and the top of a tall box inside it', async () => {
  const { clampBottom } = await load();
  assert.equal(clampBottom(96, 56, AREA), 96);
  assert.equal(clampBottom(-20, 56, AREA), 0, 'not below the bottom');
  assert.equal(clampBottom(900, 56, AREA), 544, 'the top of a 56px box stays at the top of the 600px area');
  assert.equal(clampBottom(300, 200, AREA), 300);
  assert.equal(clampBottom(500, 200, AREA), 400, 'a tall box (200px) stops lower');
  assert.equal(clampBottom(100, 700, AREA), 0, 'a box taller than the area sits at the bottom');
  // A short window: only the shown value is clamped, the stored one is the caller's and unchanged.
  const short = { ...AREA, bottom: 100 + 300 };
  assert.equal(clampBottom(400, 56, short), 244);
  assert.equal(clampBottom(400, 56, AREA), 400, 'a taller window shows the stored distance again');
});

test('shownBottom clamps without changing what it was given, and a drag stores what is shown', async () => {
  const { shownBottom, dragBottom, dragStarts } = await load();
  const stored = 400;
  const short = { ...AREA, bottom: 100 + 300 };
  assert.equal(shownBottom(stored, { area: short, height: 56 }), 244);
  assert.equal(stored, 400);
  assert.equal(shownBottom(stored, { area: AREA, height: 56 }), 400, 'it returns');
  // Moving the pointer down lowers the box; up raises it.
  assert.equal(dragBottom(176, 500, 550), 126);
  assert.equal(dragBottom(176, 500, 420), 256);
  assert.equal(shownBottom(dragBottom(176, 500, 900), { area: AREA, height: 56 }), 0, 'dragged below: the bottom of the area');
  assert.equal(shownBottom(dragBottom(176, 500, -900), { area: AREA, height: 56 }), 544, 'dragged above: the top of the area');
  // A drag stores the shown value: in a short window, from 244, 20px down.
  assert.equal(shownBottom(dragBottom(244, 300, 320), { area: short, height: 56 }), 224);
  // 4px or less is a click, more is a drag.
  assert.equal(dragStarts(0, 4), false);
  assert.equal(dragStarts(2, 3), false);
  assert.equal(dragStarts(1, 3), false);
  assert.equal(dragStarts(3, 3), true, 'the distance is the straight line: 4.2px');
  assert.equal(dragStarts(0, 5), true);
  assert.equal(dragStarts(60, 0), true, 'sideways travel counts too: the press is a drag, and the move is vertical only');
});

test('the handle on the right gives the box a 56px inset only while the vertical ranges overlap by at least 1px', async () => {
  const { rightInset, handleSide, overlap } = await load();
  const handle = handleAt('right', 40); // its box is 40..96 above the area's bottom
  assert.equal(handleSide(AREA, handle), 'right');
  // The default box (96..152) touches it at 96: no overlap.
  assert.equal(rightInset({ area: AREA, handle, bottom: 96, height: 56 }), 0);
  assert.equal(rightInset({ area: AREA, handle, bottom: 95, height: 56 }), 56, '1px of overlap');
  assert.equal(rightInset({ area: AREA, handle, bottom: 60, height: 56 }), 56);
  assert.equal(rightInset({ area: AREA, handle, bottom: 0, height: 56 }), 56, 'the box covers the handle\'s lower part');
  assert.equal(rightInset({ area: AREA, handle, bottom: 0, height: 40 }), 0, 'a box of 40px under 40px: none');
  assert.equal(rightInset({ area: AREA, handle, bottom: 0, height: 41 }), 56);
  assert.equal(rightInset({ area: AREA, handle, bottom: 200, height: 56 }), 0, 'a box far above');
  assert.equal(rightInset({ area: AREA, handle, bottom: 60, height: 200 }), 56, 'a tall box that grows over the handle');
  assert.equal(rightInset({ area: AREA, handle: null, bottom: 60, height: 56 }), 0, 'no handle');
  assert.equal(rightInset({ area: AREA, handle: handleAt('left', 40), bottom: 60, height: 56 }), 0, 'a handle on the left needs no inset on the right');
  assert.equal(overlap(0, 10, 10, 20), 0);
  assert.equal(overlap(0, 11, 10, 20), 1);
});

test('with the handle on the left edge the block stays 8px clear of its touch box', async () => {
  const { shownBottom, handleSide, forbidden, BLOCK } = await load();
  const handle = handleAt('left', 200); // its box is 200..256 above the bottom
  assert.equal(handleSide(AREA, handle), 'left');
  assert.equal(handleSide(AREA, { left: 600, right: 644, top: 300, bottom: 356 }), null, 'a handle in the middle is not handled');
  assert.equal(handleSide(AREA, null), null);
  const zone = forbidden({ area: AREA, handle, height: 56 });
  assert.deepEqual(zone, { lo: 200 - 8 - 56, hi: 256 + 8 });
  const clear = bottom => { const edge = AREA.bottom - bottom; const top = edge - 56; return edge <= handle.top - BLOCK.HANDLE_GAP + 0.001 || top >= handle.bottom + BLOCK.HANDLE_GAP - 0.001; };
  // A stored place in the zone is moved out, to the side the block was on (`previous`), else the nearer end; the stored value itself is the caller's.
  for (let wanted = 0; wanted <= 544; wanted += 7) {
    for (const previous of [null, 0, 100, 400, 544]) assert.ok(clear(shownBottom(wanted, { area: AREA, handle, height: 56, previous })), `${wanted} from ${previous}`);
  }
  assert.equal(shownBottom(220, { area: AREA, handle, height: 56, previous: 100 }), zone.lo, 'coming from below: under the handle');
  assert.equal(shownBottom(220, { area: AREA, handle, height: 56, previous: 400 }), zone.hi, 'coming from above: over the handle');
  assert.equal(shownBottom(150, { area: AREA, handle, height: 56 }), zone.lo, 'no side known: the nearer end');
  assert.equal(shownBottom(250, { area: AREA, handle, height: 56 }), zone.hi);
  assert.equal(shownBottom(400, { area: AREA, handle, height: 56 }), 400, 'outside the zone: unchanged');
  // Dragging across jumps over the handle, never into its zone.
  let previous = 100;
  const seen = [];
  for (let wanted = 100; wanted <= 400; wanted += 10) { previous = shownBottom(wanted, { area: AREA, handle, height: 56, previous }); seen.push(previous); }
  assert.ok(seen.every(clear), 'never inside');
  assert.equal(seen.at(-1), 400, 'and past it the block follows again');
  // A taller (growing) box has a wider zone: 150px high, it must clear the handle with its whole height.
  const tall = shownBottom(150, { area: AREA, handle, height: 150, previous: 0 });
  assert.ok(AREA.bottom - tall - 150 >= handle.bottom + 8 || AREA.bottom - tall <= handle.top - 8, `a 150px box at ${tall}`);
  // No room above (the handle near the top): the block goes below, and the other way round.
  const high = handleAt('left', 560); // 560..616 above the bottom, the area is 600 high
  assert.equal(shownBottom(560, { area: AREA, handle: high, height: 56, previous: null }), forbidden({ area: AREA, handle: high, height: 56 }).lo);
  const low = handleAt('left', 0); // touching the bottom
  assert.equal(shownBottom(10, { area: AREA, handle: low, height: 56, previous: null }), forbidden({ area: AREA, handle: low, height: 56 }).hi, 'no room below: over the handle');
});

test('the shortcut is Ctrl+; and nothing else', async () => {
  const { isOpenShortcut, SHORTCUT_LABEL } = await load();
  assert.equal(SHORTCUT_LABEL, 'Ctrl+;');
  const key = (extra = {}) => ({ key: ';', code: 'Semicolon', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, ...extra });
  assert.equal(isOpenShortcut(key()), true);
  assert.equal(isOpenShortcut(key({ key: ';', code: 'KeyQ' })), true, 'the character counts on any layout');
  assert.equal(isOpenShortcut(key({ key: 'ö', code: 'Semicolon' })), true, 'and so does the physical key');
  for (const change of [{ ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { key: 'a', code: 'KeyA' }]) assert.equal(isOpenShortcut(key(change)), false, JSON.stringify(change));
  assert.equal(isOpenShortcut(null), false);
});

test('the browser request card keeps clear of the open box: at the bottom, under a box dragged up, above it, or on top in a window too short for both', async () => {
  const { requestPlace, REQUEST_GAP } = await load();
  assert.equal(REQUEST_GAP, 8);
  // No open box (a collapsed block, the classic bar, a column): the card keeps 8px from the bottom and is not on top.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 150, box: null }), { bottom: 8, over: false });
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 0, box: { bottom: 96, top: 152 } }), { bottom: 8, over: false }, 'a card not measured yet changes nothing');
  // The box at its default place (96px, 56px high): the card is above it, 8px clear.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 150, box: { bottom: 96, top: 152 } }), { bottom: 160, over: false });
  // The box grown by a draft: the card follows its top.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 150, box: { bottom: 96, top: 300 } }), { bottom: 308, over: false });
  // The box dragged up so that the card fits under it with 8px on both sides (166px): the card stays at the bottom; one px less room puts it above.
  assert.deepEqual(requestPlace({ areaHeight: 800, cardHeight: 150, box: { bottom: 166, top: 222 } }), { bottom: 8, over: false });
  assert.deepEqual(requestPlace({ areaHeight: 800, cardHeight: 150, box: { bottom: 165, top: 221 } }), { bottom: 229, over: false });
  // Above fits exactly (top + 8 + card + 8 = area): still above.
  assert.deepEqual(requestPlace({ areaHeight: 380, cardHeight: 150, box: { bottom: 96, top: 214 } }), { bottom: 222, over: false });
  // A window too short for both: the card goes as high as the area allows and is the layer on top.
  assert.deepEqual(requestPlace({ areaHeight: 282, cardHeight: 150, box: { bottom: 96, top: 152 } }), { bottom: 124, over: true });
  // Not even the card fits in the area: it stays 8px from the bottom, on top.
  assert.deepEqual(requestPlace({ areaHeight: 120, cardHeight: 150, box: { bottom: 0, top: 56 } }), { bottom: 8, over: true });
});

test('the open box is three terminal rows high at one line, the controls keep their room, and the fallback is 56px', async () => {
  const { boxSize, BOX } = await load();
  // Three rows of the measured cell height (13px text: 15px cell; 17px cell; 20px cell). The field fills the box less 4px above and below, between 32 and 40px.
  assert.deepEqual(boxSize(15), { height: 45, field: 37, pad: 4, rows: true });
  assert.deepEqual(boxSize(17), { height: 51, field: 40, pad: 5.5, rows: true });
  assert.deepEqual(boxSize(20), { height: 60, field: 40, pad: 10, rows: true });
  assert.equal(boxSize(17.5).height, 52.5, 'a fractional cell height is kept as it is (three rows, exactly)');
  // The box is always the field and the room around it, and never lower than the controls need (32px field + 2 x 4px).
  for (const cell of [8, 10, 12, 13.33, 14, 15, 16, 18, 19, 24, 30, 40]) {
    const size = boxSize(cell);
    assert.ok(Math.abs(size.height - (size.field + 2 * size.pad)) < 1e-9, `cell ${cell}: height is field + 2 x pad`);
    assert.ok(size.field >= BOX.FIELD_MIN && size.field <= BOX.FIELD_MAX, `cell ${cell}: the field stays between 32 and 40px`);
    assert.ok(size.pad >= BOX.PAD_MIN, `cell ${cell}: at least 4px above and below`);
    assert.ok(size.height >= BOX.FIELD_MIN + 2 * BOX.PAD_MIN, `cell ${cell}: not lower than the controls need`);
    assert.equal(size.height, Math.max(3 * cell, 40), `cell ${cell}: the larger of three rows and the controls' minimum`);
    assert.equal(size.rows, 3 * cell >= 40, `cell ${cell}: rows says whether the three rows decide`);
  }
  // A small font: three rows are lower than the controls need, so the larger of the two (40px) is used.
  assert.deepEqual(boxSize(10), { height: 40, field: 32, pad: 4, rows: false });
  assert.deepEqual(boxSize(13), { height: 40, field: 32, pad: 4, rows: false });
  // Not measured (hidden terminal, no number): today's 56px box with a 40px field and 8px around it.
  for (const bad of [0, -1, NaN, Infinity, undefined, null, '15', {}]) assert.deepEqual(boxSize(bad), { height: 56, field: 40, pad: 8, rows: false }, `fallback for ${String(bad)}`);
  // A draft of several lines adds what its field grows by to the height at one line (the field's height plus the same room), so a box's top is always field + 2 x pad
  // above its bottom edge; the position is the distance of the bottom edge, so a taller box changes only how far its top reaches: the clamp keeps it inside the area.
  const { clampBottom, shownBottom } = await load();
  const size = boxSize(15);
  const grown = size.height + (160 - size.field);
  assert.equal(grown, 45 + 123);
  assert.equal(clampBottom(96, size.height, AREA), 96, 'a box of three rows fits at the default place');
  assert.equal(clampBottom(500, grown, AREA), 600 - grown, 'a grown box is kept inside the top of the area');
  assert.equal(shownBottom(96, { area: AREA, height: size.height }), 96);
  assert.equal(shownBottom(590, { area: AREA, height: size.height }), 600 - 45, 'the top of the lower box is kept inside the area too');
});

test('the request card and the right inset follow the height of the box', async () => {
  const { requestPlace, rightInset, boxSize, REQUEST_GAP } = await load();
  const h = boxSize(15).height;
  // The card sits above a box of three rows 8px over its top edge, under it when the box was dragged up far enough.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 100, box: { bottom: 96, top: 96 + h } }), { bottom: 96 + h + REQUEST_GAP, over: false });
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 100, box: { bottom: 130, top: 130 + h } }), { bottom: REQUEST_GAP, over: false });
  // The handle on the right at the box's height: the inset applies while the vertical ranges share a pixel, whatever the box's height.
  const handle = handleAt('right', 96);
  assert.equal(rightInset({ area: AREA, handle, bottom: 96, height: h }), 56);
  assert.equal(rightInset({ area: AREA, handle, bottom: 96 + 56 + 10, height: h }), 0);
  assert.equal(rightInset({ area: AREA, handle, bottom: 96 + 56 - 1, height: h }), 56, 'one shared pixel is enough');
  assert.equal(rightInset({ area: AREA, handle, bottom: 96 + 56 - 0.5, height: h }), 0, 'half a pixel is not');
});
