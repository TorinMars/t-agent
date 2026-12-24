// The customizable slots of the mouse handle's fan (scripts/h5-shell/fan-layout.mjs, fan-items.mjs `fanContent` with a layout; "Customizable buttons" in
// docs/design/page-terminal-mouse-ball.md): validation and completion of a stored list, swapping and replacing, Customize buttons that cannot leave the fan,
// restoring the defaults, and the fan's content in the person's own order. The dialog on the real page is scripts/test-h5-fan-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const ALL = { touch: true, sessions: true, needs: true, newSession: true, docs: true, commands: true, voice: true, copy: true, width: true };

test('the defaults: 13 slots (5 + 8) in the fixed order, Customize buttons in the place of Draft keyboard and Keys and tools in the place of Esc, 15 functions to choose from', async () => {
  const { DEFAULT_LAYOUT, SLOTS, INNER, LAYOUT_KEY, unusedFunctions, slotName } = await load('fan-layout.mjs');
  const { FUNCTION_ITEMS } = await load('fan-items.mjs');
  assert.equal(SLOTS, 13);
  assert.equal(INNER, 5);
  assert.equal(LAYOUT_KEY, 'h5-fan-layout');
  assert.deepEqual([...DEFAULT_LAYOUT], ['scroll', 'mouse', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'customize', 'voice', 'paste', 'copy', 'width', 'float']);
  assert.equal(FUNCTION_ITEMS.length, 15);
  assert.deepEqual(unusedFunctions(DEFAULT_LAYOUT), ['esc', 'draft'], 'Esc and Draft keyboard are the functions that are in no slot');
  assert.deepEqual([slotName(0), slotName(4), slotName(5), slotName(12)], [{ arc: 1, index: 1 }, { arc: 1, index: 5 }, { arc: 2, index: 1 }, { arc: 2, index: 8 }]);
});

test('reading a stored value: unknown ids and repeats go, a short list is completed from the defaults, Customize buttons always comes back', async () => {
  const { parseLayout, completeLayout, DEFAULT_LAYOUT, SLOTS } = await load('fan-layout.mjs');
  assert.equal(parseLayout(null), null);
  assert.equal(parseLayout(''), null);
  assert.equal(parseLayout('not json'), null);
  assert.equal(parseLayout('{"a":1}'), null, 'not a list');
  assert.deepEqual(parseLayout(JSON.stringify(DEFAULT_LAYOUT)), [...DEFAULT_LAYOUT]);
  const odd = completeLayout(['esc', 'bogus', 'esc', 7, null, 'paste', 'customize']);
  assert.deepEqual(odd.slice(0, 3), ['esc', 'paste', 'customize'], 'unknown ids, repeats and non-text are dropped');
  assert.equal(odd.length, SLOTS);
  assert.equal(new Set(odd).size, SLOTS, 'each function once');
  assert.deepEqual(odd.slice(3), ['scroll', 'mouse', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'voice', 'copy', 'width'], 'filled with the default functions it lacks, in their order');
  assert.deepEqual(completeLayout([]), [...DEFAULT_LAYOUT]);
  assert.deepEqual(completeLayout(undefined), [...DEFAULT_LAYOUT]);
  const full = ['scroll', 'mouse', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'draft', 'voice', 'paste', 'copy', 'width', 'esc'];
  const healed = completeLayout(full);
  assert.equal(healed[SLOTS - 1], 'customize', 'a list without Customize buttons gets it back in the last slot');
  assert.equal(healed.includes('esc'), false, 'the function that gave way is out of the fan, not duplicated');
  assert.equal(completeLayout([...full, 'customize', 'extra']).length, SLOTS, 'a longer list is cut');
  // A layout stored before Keys and tools existed (the default of that time, changed in one slot) is kept as it is: Esc stays where the person had it and the new function is in no slot.
  const before = ['mouse', 'scroll', 'sessions', 'needs', 'newSession', 'docs', 'commands', 'customize', 'voice', 'paste', 'copy', 'width', 'esc'];
  assert.deepEqual(parseLayout(JSON.stringify(before)), before, 'a stored layout is not changed by the new function');
  assert.equal(parseLayout(JSON.stringify(before)).includes('float'), false);
});

test('choosing a function: a used one swaps the two slots, an unused one replaces, and Customize buttons cannot be taken out', async () => {
  const { chooseFunction, DEFAULT_LAYOUT, unusedFunctions } = await load('fan-layout.mjs');
  const swapped = chooseFunction(DEFAULT_LAYOUT, 0, 'float');
  assert.equal(swapped[0], 'float');
  assert.equal(swapped[12], 'scroll', 'the other slot takes the function this slot had');
  assert.equal(new Set(swapped).size, 13);
  const replaced = chooseFunction(DEFAULT_LAYOUT, 1, 'draft');
  assert.equal(replaced[1], 'draft');
  assert.equal(replaced.includes('mouse'), false);
  assert.deepEqual(unusedFunctions(replaced), ['mouse', 'esc']);
  const esc = chooseFunction(DEFAULT_LAYOUT, 12, 'esc');
  assert.equal(esc[12], 'esc', 'Esc can be put back where it was');
  assert.deepEqual(unusedFunctions(esc), ['float', 'draft'], 'then Keys and tools is out of the fan');
  assert.deepEqual(chooseFunction(DEFAULT_LAYOUT, 7, 'draft'), [...DEFAULT_LAYOUT], 'Customize buttons would leave the fan: refused');
  const moved = chooseFunction(DEFAULT_LAYOUT, 7, 'paste');
  assert.equal(moved[7], 'paste');
  assert.equal(moved[9], 'customize', 'Customize buttons can be moved by swapping');
  assert.deepEqual(chooseFunction(DEFAULT_LAYOUT, 3, 'needs'), [...DEFAULT_LAYOUT], 'the function it already has: nothing changes');
  assert.deepEqual(chooseFunction(DEFAULT_LAYOUT, 99, 'esc'), [...DEFAULT_LAYOUT], 'a slot that does not exist');
  assert.deepEqual(chooseFunction(DEFAULT_LAYOUT, 2, 'nothing'), [...DEFAULT_LAYOUT], 'a function that does not exist');
  assert.deepEqual(DEFAULT_LAYOUT.length, 13, 'the default list is not changed');
});

test('keeping it: the default layout is stored as nothing (restore defaults clears the key), any other as its JSON', async () => {
  const { serializeLayout, parseLayout, chooseFunction, DEFAULT_LAYOUT, isDefaultLayout } = await load('fan-layout.mjs');
  assert.equal(serializeLayout(DEFAULT_LAYOUT), null);
  const custom = chooseFunction(DEFAULT_LAYOUT, 0, 'float');
  assert.equal(isDefaultLayout(custom), false);
  const text = serializeLayout(custom);
  assert.deepEqual(JSON.parse(text), custom);
  assert.deepEqual(parseLayout(text), custom, 'what is stored is what is read');
  assert.equal(serializeLayout(chooseFunction(custom, 0, 'scroll')), null, 'swapping back is the default again');
});

test('the fan in the person\'s own order: slots in order, a function the page lacks is left out and the rest move up, colours follow the function', async () => {
  const { fanContent } = await load('fan-items.mjs');
  const { chooseFunction, DEFAULT_LAYOUT } = await load('fan-layout.mjs');
  assert.deepEqual(fanContent(ALL, null).arc.map(i => i.id), fanContent(ALL).arc.map(i => i.id), 'no layout: the default order');
  const layout = chooseFunction(chooseFunction(DEFAULT_LAYOUT, 0, 'float'), 1, 'draft'); // Keys and tools first, Scroll last, Draft keyboard in place of Mouse
  const content = fanContent(ALL, layout);
  assert.deepEqual(content.arc.map(i => i.id), layout);
  assert.equal(content.arc.length, 13);
  assert.deepEqual(content.arc.slice(0, 2).map(i => [i.id, i.group]), [['float', 'input'], ['draft', 'input']], 'a button has the colour of its function, wherever it sits');
  assert.equal(content.arc.find(i => i.id === 'scroll').group, 'tool');
  assert.deepEqual(content.column.map(i => i.id), ['hide', 'move', 'settings', 'keyboard'], 'the column is not part of the layout');
  const noTouch = fanContent({ ...ALL, touch: false }, layout).arc.map(i => i.id);
  assert.equal(noTouch.includes('draft'), false, 'a function the page does not have is left out, not greyed');
  assert.equal(noTouch.length, 12);
  assert.equal(noTouch[1], 'sessions', 'the buttons after it move up');
  assert.equal(fanContent({}, layout).arc.every(i => !i.needs), true);
  assert.equal(fanContent(ALL, ['bogus', 'esc']).arc.map(i => i.id).join(), 'esc', 'unknown ids are ignored');
  assert.equal(fanContent(ALL, layout).arc.some(i => i.id === 'customize'), true, 'the way back is always there');
});
