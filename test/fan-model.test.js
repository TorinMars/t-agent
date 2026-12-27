// The long-press fan of the mouse handle (scripts/h5-shell/fan-model.mjs, fan-items.mjs, fan-actions.mjs, handle-options.mjs; "The long-press fan" in
// docs/design/page-terminal-mouse-ball.md): the measured arcs (radii 74.75 and 120.45 px, 5 + 8 buttons, 45 px between neighbours), the centre on the screen edge or on
// the handle, the side with more room, the slide along the edge inside the free box (a keyboard open, a short terminal), the column on the opposite edge, the
// finger's button (nearest centre, no flicker), the stay-down clock, the first uses and the content with what is left out. The real page is
// scripts/test-h5-fan-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const near = (actual, expected, message, eps = 0.05) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} != ${expected}`);
const AREA = { left: 0, top: 88, right: 390, bottom: 692 }; // the design's 844 px phone: the terminal under the header and above the key row
const HANDLE = { x: 370, y: 624 }; // the default place: the disc 20 px from the right edge, 68 px above the bottom
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('the measured numbers: radii 74.75 and 120.45, steps 35.1 and 21.6 degrees, capacity 5 + 8, a third arc 166 px out', async () => {
  const { FAN, radiusOf, stepOf, capacityOf } = await load('fan-model.mjs');
  near(radiusOf(0), 74.75, 'the first radius');
  near(radiusOf(1), 120.45, 'the second radius');
  near(radiusOf(2), 166.15, 'a third arc, 45.7 px further');
  near(stepOf(0), 35.1, 'the first step in degrees', 0.1);
  near(stepOf(1), 21.6, 'the second step in degrees', 0.1);
  assert.deepEqual([capacityOf(0), capacityOf(1), capacityOf(2)], [5, 8, 11]);
  assert.deepEqual([FAN.BTN, FAN.HOVER, FAN.GAP, FAN.COLX, FAN.COLSTEP, FAN.STAY_MS, FAN.LABELS], [36, 48, 9, 33, 46.2, 300, 3]);
});

test('13 buttons: 5 on the inner arc and 8 on the outer one, at the measured angles, centred on the screen edge at the handle height', async () => {
  const { layoutFan } = await load('fan-model.mjs');
  const layout = layoutFan({ handle: { x: 370, y: 380 }, area: AREA, count: 13, columnCount: 4 });
  assert.equal(layout.side, 'left');
  assert.equal(layout.docked, true);
  assert.deepEqual(layout.centre, { x: 390, y: 380 }, 'a docked handle: the arcs are centred on the edge at its height');
  assert.equal(layout.shift, 0);
  assert.deepEqual(layout.arcs.map(arc => arc.count), [5, 8]);
  const inner = layout.points.slice(0, 5);
  const outer = layout.points.slice(5, 13);
  inner.forEach(p => near(distance(p, layout.centre), 74.75, 'on the inner arc'));
  outer.forEach(p => near(distance(p, layout.centre), 120.45, 'on the outer arc'));
  assert.deepEqual(inner.map(p => p.arc), [0, 0, 0, 0, 0]);
  assert.deepEqual(outer.map(p => p.arc), [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(inner.map(p => Math.round(p.angle * 10) / 10), [70.2, 35.1, 0, -35.1, -70.2], 'inner angles top to bottom');
  assert.deepEqual(outer.map(p => Math.round(p.angle)), [76, 54, 32, 11, -11, -32, -54, -76]);
  // The middle button of the inner arc is straight toward the free side; the first of each arc is the highest.
  near(inner[2].y, 380, 'the middle of the inner arc is level with the centre');
  near(inner[2].x, 390 - 74.75, 'and 74.75 px toward the free side');
  assert.ok(inner[0].y < inner[4].y && outer[0].y < outer[7].y, 'top to bottom in the fixed order');
  // Neighbours 45 px apart centre to centre on an arc, and a neighbour on the other arc at least 45 px away: a 36 px button and a 9 px gap.
  for (const group of [inner, outer]) for (let i = 1; i < group.length; i += 1) near(distance(group[i - 1], group[i]), 45.1, 'neighbours on an arc', 0.2);
  for (const a of inner) for (const b of outer) assert.ok(distance(a, b) >= 45 - 1e-6, 'no button closer than 36 + 9 px to one of the other arc');
});

test('the fan slides along the edge inside the free box: at the default place it moves up so no button passes 32 px above the key row', async () => {
  const { layoutFan, freeBox } = await load('fan-model.mjs');
  const layout = layoutFan({ handle: HANDLE, area: AREA, count: 13, columnCount: 4 });
  const box = freeBox(AREA);
  assert.deepEqual(box, { y0: 120, y1: 660 });
  assert.ok(layout.shift < 0, 'it slid up');
  const ys = layout.points.slice(0, 13).map(p => p.y);
  near(Math.max(...ys), 660, 'the lowest button ends at the box bottom');
  assert.ok(Math.min(...ys) >= 120 - 1e-6, 'and none is under the header');
  near(layout.ring.y, layout.centre.y, 'the ring goes with the fan\'s centre so it never covers a button');
  near(layout.ring.x, 370, 'the ring stays where the handle is across');
  // The handle high up: the fan slides down to stay under the header.
  const high = layoutFan({ handle: { x: 370, y: 130 }, area: AREA, count: 13, columnCount: 4 });
  near(Math.min(...high.points.slice(0, 13).map(p => p.y)), 120, 'the highest button ends at the box top');
  assert.ok(high.shift > 0);
  // In the middle of the free space nothing moves.
  const middle = layoutFan({ handle: { x: 370, y: 400 }, area: AREA, count: 13, columnCount: 4 });
  assert.equal(middle.shift, 0);
});

test('the column of the handle\'s own buttons: 33 px from the opposite edge, 46.2 px apart, around the middle of the free box; it follows a keyboard', async () => {
  const { layoutFan } = await load('fan-model.mjs');
  const right = layoutFan({ handle: HANDLE, area: AREA, count: 13, columnCount: 4 });
  assert.deepEqual(right.column.map(p => p.x), [33, 33, 33, 33]);
  right.column.slice(1).forEach((p, index) => near(p.y - right.column[index].y, 46.2, 'the column spacing'));
  near((right.column[0].y + right.column[3].y) / 2, 390, 'centred on the middle of the free box');
  const five = layoutFan({ handle: HANDLE, area: AREA, count: 13, columnCount: 5 });
  assert.equal(five.column.length, 5, 'the fifth button of the column is Study mode');
  near(five.column[4].y - five.column[0].y, 4 * 46.2, 'five buttons 46.2 px apart');
  const left = layoutFan({ handle: { x: 20, y: 400 }, area: AREA, count: 13, columnCount: 4 });
  assert.equal(left.side, 'right', 'a handle in the left half opens the fan to the right');
  assert.deepEqual(left.column.map(p => p.x), [357, 357, 357, 357], 'and the column is 33 px from the right edge');
  left.points.slice(0, 13).forEach(p => assert.ok(p.x >= 390 - 390 + 20 - 1e-6 && p.x <= 390, 'the left fan is on screen'));
  // With the keyboard open the visible terminal is short: the box shrinks, the column moves up with it and the fan fits (or is centred when it cannot).
  const keyboard = { left: 0, top: 88, right: 390, bottom: 400 };
  const open = layoutFan({ handle: { x: 370, y: 332 }, area: keyboard, count: 13, columnCount: 4 });
  const ys = open.points.slice(0, 13).map(p => p.y);
  assert.ok(Math.max(...ys) <= 368 + 1e-6, 'no button below the visible terminal\'s bottom minus 32 px');
  assert.ok(Math.min(...ys) >= 120 - 1e-6, 'and none above the free box');
  assert.ok(open.column[3].y <= 368 + 1e-6 && open.column[0].y >= 120 - 1e-6, 'the column is inside the box too');
});

test('a handle moved off the edge: the arcs are centred on the handle itself, the fan opens toward the side with more room, clear of the column', async () => {
  const { layoutFan } = await load('fan-model.mjs');
  const layout = layoutFan({ handle: { x: 300, y: 400 }, area: AREA, count: 13, columnCount: 4 });
  assert.equal(layout.docked, false);
  assert.equal(layout.side, 'left');
  assert.equal(layout.centre.x, 300);
  layout.points.slice(0, 5).forEach(p => near(distance(p, layout.centre), 74.75, 'the inner arc around the handle', 0.01));
  assert.deepEqual(layout.ring, { x: 300, y: 400 });
  // Near the middle the far arc would run into the column: the centre keeps clear (the farthest button's far side plus a gap).
  const mid = layoutFan({ handle: { x: 200, y: 400 }, area: AREA, count: 13, columnCount: 4 });
  const leftmost = Math.min(...mid.points.slice(0, 13).map(p => p.x)) - 18;
  assert.ok(leftmost >= 33 + 18 + 9 - 1e-6, `clear of the column (${leftmost})`);
  // 4 px short of the edge still counts as docked; 5 px does not.
  assert.equal(layoutFan({ handle: { x: 366, y: 400 }, area: AREA, count: 13 }).docked, true);
  assert.equal(layoutFan({ handle: { x: 365, y: 400 }, area: AREA, count: 13 }).docked, false);
});

test('edges, corners, a 320 px phone and a wide desktop window', async () => {
  const { layoutFan } = await load('fan-model.mjs');
  // The four corners of the area: every button stays in the free box vertically and inside the screen horizontally.
  const check = (area, handle, label) => {
    const layout = layoutFan({ handle, area, count: 13, columnCount: 4 });
    for (const p of layout.points) {
      assert.ok(p.x - 18 >= area.left - 1e-6 && p.x + 18 <= area.right + 1e-6 || layout.docked, `${label}: a button inside the screen horizontally (${p.x})`);
      assert.ok(p.y >= layout.box.y0 - 1e-6 && p.y <= layout.box.y1 + 1e-6, `${label}: a button inside the free box (${p.y})`);
    }
    return layout;
  };
  check(AREA, { x: 370, y: 100 }, 'top right');
  check(AREA, { x: 370, y: 690 }, 'bottom right');
  check(AREA, { x: 20, y: 100 }, 'top left');
  check(AREA, { x: 20, y: 690 }, 'bottom left');
  const narrow = { left: 0, top: 64, right: 320, bottom: 500 };
  const phone = check(narrow, { x: 300, y: 450 }, '320 px phone');
  assert.equal(phone.side, 'left');
  assert.deepEqual(phone.column.map(p => p.x), [33, 33, 33, 33]);
  const farthest = Math.min(...phone.points.slice(0, 13).map(p => p.x));
  assert.ok(farthest - 18 > 33 + 18, `on 320 px the fan does not reach the column (${farthest})`);
  // A computer: the terminal pane is wide; the same sizes, the fan on the handle's edge, the column at the far edge of the pane.
  const desk = { left: 340, top: 56, right: 1440, bottom: 880 };
  const wide = check(desk, { x: 1420, y: 800 }, 'desktop');
  assert.equal(wide.side, 'left');
  assert.equal(wide.centre.x, 1440);
  assert.deepEqual(wide.column.map(p => p.x), [373, 373, 373, 373]);
  wide.points.slice(0, 5).forEach(p => near(distance(p, wide.centre), 74.75, 'the same sizes on a wide screen', 0.01));
  // Too little room (a landscape phone with a keyboard): centred in the box, never an error.
  const tiny = layoutFan({ handle: { x: 370, y: 150 }, area: { left: 0, top: 40, right: 390, bottom: 200 }, count: 13, columnCount: 4 });
  assert.ok(Number.isFinite(tiny.centre.y) && tiny.points.every(p => Number.isFinite(p.y)));
  // Fewer buttons (a computer without the draft key, a page without voice): the arcs fill from the inner one, each centred.
  const eleven = layoutFan({ handle: HANDLE, area: AREA, count: 11, columnCount: 3 });
  assert.deepEqual(eleven.arcs.map(arc => arc.count), [5, 6]);
  assert.equal(eleven.column.length, 3);
  const none = layoutFan({ handle: HANDLE, area: AREA, count: 0, columnCount: 4 });
  assert.equal(none.points.length, 4);
});

test('the finger\'s button: the nearest centre within 26 px, kept on the line between two (no flicker), none away from the buttons', async () => {
  const { layoutFan, nearestIndex, hoverNext, FAN } = await load('fan-model.mjs');
  const layout = layoutFan({ handle: { x: 370, y: 380 }, area: AREA, count: 13, columnCount: 4 });
  layout.points.forEach((p, index) => assert.equal(nearestIndex(layout, { x: p.x + 5, y: p.y - 4 }), index, 'on a button'));
  assert.equal(nearestIndex(layout, { x: 370, y: 380 }), -1, 'on the ball itself: no button');
  assert.equal(nearestIndex(layout, { x: 190, y: 380 }), -1, 'away from every button: none');
  // The finger half way between the first two buttons of the inner arc keeps the one it was on until the other is clearly nearer.
  const a = layout.points[0];
  const b = layout.points[1];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  assert.equal(hoverNext(layout, mid, 0), 0);
  assert.equal(hoverNext(layout, mid, 1), 1);
  const towardB = { x: mid.x + (b.x - a.x) * 0.2, y: mid.y + (b.y - a.y) * 0.2 };
  assert.equal(hoverNext(layout, towardB, 0), 1, 'clearly nearer to the other: it switches');
  assert.equal(hoverNext(layout, { x: a.x + FAN.PICK + 10, y: a.y }, 0), nearestIndex(layout, { x: a.x + FAN.PICK + 10, y: a.y }), 'too far from the old one: the nearest decides');
  assert.equal(hoverNext(layout, a, -1), 0);
  // The column buttons count too: across the screen.
  const c = layout.column[1];
  assert.equal(layout.points[nearestIndex(layout, c)], c);
});

test('a finger still where it pressed is on no button: the fan may have slid under it', async () => {
  const { layoutFan, isArmed, nearestIndex, FAN } = await load('fan-model.mjs');
  const layout = layoutFan({ handle: HANDLE, area: AREA, count: 13, columnCount: 4 });
  assert.notEqual(nearestIndex(layout, HANDLE), -1, 'at the default place the slid fan\'s lowest inner button is under the pressing finger');
  assert.equal(isArmed(HANDLE, { x: HANDLE.x + FAN.ARM, y: HANDLE.y }), false);
  assert.equal(isArmed(HANDLE, { x: HANDLE.x - FAN.ARM - 1, y: HANDLE.y }), true);
});

test('the stay-down clock: 300 ms on a button, a new button restarts it, none and lifting early choose nothing', async () => {
  const { STAY_IDLE, stayStep, stayProgress } = await load('fan-model.mjs');
  let state = stayStep(STAY_IDLE, { type: 'over', index: 2, t: 1000 });
  assert.deepEqual([state.index, state.ready], [2, false]);
  assert.equal(stayProgress(state, 1000), 0);
  near(stayProgress(state, 1150), 0.5, 'half way', 1e-9);
  state = stayStep(state, { type: 'tick', t: 1299 });
  assert.equal(state.ready, false, 'not yet at 299 ms');
  state = stayStep(state, { type: 'tick', t: 1300 });
  assert.equal(state.ready, true, 'chosen at 300 ms');
  assert.equal(stayProgress(state, 5000), 1);
  assert.equal(stayStep(state, { type: 'over', index: 2, t: 1400 }), state, 'the same button again changes nothing');
  const other = stayStep(state, { type: 'over', index: 3, t: 1400 });
  assert.deepEqual([other.index, other.since, other.ready], [3, 1400, false], 'another button restarts the wait');
  const away = stayStep(other, { type: 'over', index: -1, t: 1450 });
  assert.equal(stayStep(away, { type: 'tick', t: 9000 }).ready, false, 'no button: never chosen');
  assert.equal(stayProgress(away, 9000), 0);
});

test('the first three openings show every label; a stored count is read safely', async () => {
  const { showAllLabels, parseOpens } = await load('fan-model.mjs');
  assert.deepEqual([null, '0', '1', '2', '3', '9'].map(showAllLabels), [true, true, true, true, false, false]);
  assert.deepEqual(['x', '-4', '', undefined, '7'].map(parseOpens), [0, 0, 0, 0, 7]);
});

test('the pill goes over the fan on the free side for an arc button and beside a column button, inside the area', async () => {
  const { layoutFan, pillPlace } = await load('fan-model.mjs');
  const layout = layoutFan({ handle: { x: 370, y: 380 }, area: AREA, count: 13, columnCount: 4 });
  const size = { width: 160, height: 36 };
  const top = pillPlace({ layout, index: 0, area: AREA, size });
  assert.ok(top.left + size.width <= 390 - 8 + 1e-6 && top.left >= 8);
  assert.ok(top.top + size.height <= Math.min(...layout.points.slice(0, 13).map(p => p.y)) - 24, 'above the highest button');
  const column = pillPlace({ layout, index: 13, area: AREA, size });
  assert.ok(column.left >= 33 + 18, 'beside a column button, toward the middle of the screen');
  assert.equal(pillPlace({ layout, index: 99, area: AREA, size }), null);
});

test('the content: the fixed order, 13 + 5, and what the page, the engine or the device does not have is left out, not greyed', async () => {
  const { fanContent, flatItems, itemById, ARC_ITEMS, COLUMN_ITEMS } = await load('fan-items.mjs');
  const all = { touch: true, sessions: true, needs: true, newSession: true, docs: true, commands: true, voice: true, copy: true, width: true, study: true };
  const full = fanContent(all);
  assert.deepEqual(full.arc.map(i => i.id), ['scroll', 'mouse', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'customize', 'voice', 'paste', 'copy', 'width', 'float']);
  assert.deepEqual(full.column.map(i => i.id), ['hide', 'move', 'study', 'settings', 'keyboard']);
  assert.equal(ARC_ITEMS.length, 13);
  const noTask = fanContent({ ...all, newSession: false }).arc.map(i => i.id);
  assert.equal(noTask.includes('newSession'), false, 'no shown task or no addSession: New session is left out, not greyed');
  assert.deepEqual(noTask.slice(2, 5), ['sessions', 'needs', 'docs']);
  assert.deepEqual(fanContent(all).arc.slice(2, 5).map(i => [i.id, i.group, i.icon]), [['sessions', 'app', 'cycleSessions'], ['needs', 'app', 'attention'], ['newSession', 'app', 'add']]);
  assert.equal(COLUMN_ITEMS.length, 5, 'five buttons: Study mode is the third');
  assert.deepEqual(flatItems(full).map(i => i.id).length, 18);
  // Study mode is left out (not greyed) only while the Learn app is off or its settings lack the field (`study` false); with the setting off it is there (the first choice switches it on).
  assert.deepEqual(fanContent({ ...all, study: false }).column.map(i => i.id), ['hide', 'move', 'settings', 'keyboard']);
  // The Study button is the switch of Study mode: marked `on` with its note while it is switched on, the same record as before while it is off.
  const off = fanContent(all).column.find(i => i.id === 'study');
  assert.equal(off.on, undefined);
  const on = fanContent({ ...all, studyOn: true }).column.find(i => i.id === 'study');
  assert.deepEqual([on.on, on.note, on.label, on.icon], [true, 'On. Tap to switch it off', 'Study mode', 'learn']);
  // Keys and tools is the switch of the floating window: marked `on`, named "Hide keys and tools", with its note while the window is shown on this device; Esc left the default fan and stays a function.
  assert.equal(fanContent(all).arc.find(i => i.id === 'float').on, undefined);
  const shown = fanContent({ ...all, floatOn: true }).arc.find(i => i.id === 'float');
  assert.deepEqual([shown.on, shown.note, shown.label, shown.icon, shown.group], [true, 'Shown. Choose it again to hide it', 'Hide keys and tools', 'fanKeys', 'input']);
  assert.equal(fanContent({ ...all, floatOn: true }, ['float', 'esc']).arc[0].on, true, 'in a slot of the person\'s own layout too');
  assert.equal(itemById('esc').text, 'Esc');
  // The stay-down buttons are Scroll, Mouse and Move only.
  assert.deepEqual([...ARC_ITEMS, ...COLUMN_ITEMS].filter(i => i.stay).map(i => i.id), ['scroll', 'mouse', 'move']);
  // Groups: the five hues, no other.
  assert.deepEqual([...new Set([...ARC_ITEMS, ...COLUMN_ITEMS].map(i => i.group))].sort(), ['app', 'handle', 'input', 'tool', 'view']);
  // A computer: no terminal keyboard (no on-screen keyboard) and, when a slot holds it, no draft keyboard key; no voice: no Voice input.
  const computer = fanContent({ ...all, touch: false });
  assert.equal(computer.arc.some(i => i.id === 'draft'), false);
  assert.equal(computer.arc.some(i => i.id === 'customize'), true, 'Customize buttons needs nothing: it is always there');
  assert.deepEqual(computer.column.map(i => i.id), ['hide', 'move', 'study', 'settings']);
  assert.equal(fanContent({ ...all, sessions: false, voice: false }).arc.length, 11);
  assert.equal(fanContent({}).arc.map(i => i.id).join(), 'scroll,mouse,customize,paste,float', 'with nothing known: only what needs no page function');
  for (const item of [...ARC_ITEMS, ...COLUMN_ITEMS]) assert.ok(item.label && item.note && item.group, `${item.id} has a name, a line and a group`);
});

test('the actions: each button runs the page\'s own action, read at the lift, and what the page lacks is left out of the environment', async () => {
  const { fanEnv, runFan, FAN_RUN } = await load('fan-actions.mjs');
  const calls = [];
  const actions = {
    openSwitcher: () => calls.push('switcher'), openNeeds: () => calls.push('needs'), openDesign: () => calls.push('docs'), openCommands: () => calls.push('commands'),
    key: item => calls.push(`key:${JSON.stringify(item)}`), openCopy: () => calls.push('copy'), toggleTerminalWidth: () => calls.push('width'),
    openSettings: id => calls.push(`settings:${id}`), openFanButtons: () => calls.push('fan buttons'), addSession: (ref, opts) => calls.push(`new:${ref}${opts && opts.replaceCurrent ? ':replace' : ''}`),
  };
  const ui = { actions, get: () => ({ input: 'touch', terminalWidth: { mode: 'fit' }, shownTarget: { sourceKey: 'local', taskId: 7, terminalId: 3 } }) };
  const voice = { disabled: false, click: () => calls.push('voice') };
  const doc = { getElementById: id => (id === 'h5-voice' ? voice : id === 'h5-image-picker' ? {} : null), documentElement: { hasAttribute: () => false } };
  const env = fanEnv(ui, doc);
  assert.deepEqual(env, { touch: true, sessions: false, needs: true, newSession: true, docs: true, commands: true, voice: true, copy: true, width: true, study: false, studyOn: false, floatOn: false });
  assert.equal(fanEnv(ui, doc, { study: true }).study, true, 'Study mode: the learning settings have the field (the setting itself may be off)');
  assert.equal(fanEnv(ui, doc, { study: true, studyOn: true }).studyOn, true, 'Study mode: the button is switched on');
  assert.equal(fanEnv({ actions, get: () => ({ input: 'touch', learnEnabled: false }) }, doc, { study: true }).study, false, 'the Learn app is off: no Study mode');
  assert.equal(runFan(ui, 'study', doc), false, 'Study mode is the handle\'s own button (MouseBall.jsx), not a page action');
  for (const id of Object.keys(FAN_RUN)) assert.equal(runFan(ui, id, doc), true, id);
  assert.deepEqual(calls, ['switcher', 'needs', 'new:local|7:replace', 'docs', 'commands', 'key:{"action":"draft"}', 'voice', 'key:{"action":"paste"}', 'copy', 'width', 'key:{"key":"Escape"}', 'key:{"action":"keyboard"}', 'fan buttons', 'settings:mouse-handle'], 'Keys and tools (`float`) is no page action: it switches the window (test/float-keys-model.test.js)');
  assert.equal(fanEnv({ actions, get: () => ({ input: 'touch' }) }, doc).newSession, false, 'no shown task: no New session');
  assert.equal(fanEnv({ actions: {}, get: () => ({ input: 'touch', shownTarget: { sourceKey: 'local', taskId: 7 } }) }, doc).newSession, false, 'no addSession: no New session');
  assert.equal(runFan(ui, 'scroll', doc), false, 'the handle\'s own buttons are not page actions');
  // Left out: a computer has no touch keys, voice turned off or missing, no picker, a missing action.
  assert.equal(fanEnv({ actions, get: () => ({ input: 'pointer' }) }, doc).touch, false);
  assert.equal(fanEnv({ actions, get: () => ({ input: 'pointer' }) }, doc).sessions, true, 'Recent sessions: with a pointer; a phone has the Recent row');
  assert.equal(fanEnv(ui, { ...doc, documentElement: { hasAttribute: name => name === 'data-voice-off' } }).voice, false);
  assert.equal(fanEnv({ actions: {}, get: () => ({ input: 'touch' }) }, doc).commands, false);
  assert.equal(fanEnv({ actions, get: () => ({ input: 'touch' }) }, doc).width, false, 'no width state: no Terminal width');
});

test('the options of the handle: shown unless off, the fan on unless off, kept through the registry and announced', async () => {
  const store = new Map();
  globalThis.TALocalKeys = { get: key => (store.has(key) ? store.get(key) : null), set: (key, value) => { if (value === null) store.delete(key); else store.set(key, value); return true; }, forget: () => 0, storage: () => null };
  const events = [];
  globalThis.window = { dispatchEvent: event => { events.push(event.type); return true; } };
  try {
    const { handleShown, fanOn, setHandleShown, setFanOn, countOpen, fanOpens, SHOWN_KEY, FAN_KEY, OPENS_KEY, OPTIONS_EVENT } = await load('handle-options.mjs');
    assert.deepEqual([handleShown(), fanOn(), fanOpens()], [true, true, null]);
    setHandleShown(false);
    assert.equal(store.get(SHOWN_KEY), 'off');
    assert.equal(handleShown(), false);
    setHandleShown(true);
    assert.equal(store.has(SHOWN_KEY), false, 'on is the absence of the key');
    setFanOn(false);
    assert.equal(store.get(FAN_KEY), 'off');
    assert.equal(fanOn(), false);
    setFanOn(true);
    assert.equal(fanOn(), true);
    assert.deepEqual(events, [OPTIONS_EVENT, OPTIONS_EVENT, OPTIONS_EVENT, OPTIONS_EVENT]);
    countOpen(null);
    assert.equal(store.get(OPENS_KEY), '1');
    countOpen('1');
    assert.equal(store.get(OPENS_KEY), '2');
    countOpen('98');
    assert.equal(store.get(OPENS_KEY), '99');
    countOpen('99');
    assert.equal(store.get(OPENS_KEY), '99', 'capped');
  } finally {
    delete globalThis.TALocalKeys;
    delete globalThis.window;
  }
});
