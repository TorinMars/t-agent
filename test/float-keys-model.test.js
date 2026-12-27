// The floating window "Keys and tools" (scripts/h5-shell/float-keys-model.mjs, float-keys-state.mjs, key-pad.jsx's table through the model; "The floating
// window: keys and tools" in docs/design/page-terminal-mouse-ball.md): its sizes at 320 and 390 px and with a pointer, the free area (the prompt and footer
// rows of a terminal, a chat, the keyboard up), the default place and a dragged one kept inside (the handle's clamp), the stored place, the keys of the two
// parts, the tools the page has, the parts of a chat, the group while Claude asks, and the fan's switch. The real page is scripts/test-h5-float-keys-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const PHONE = { left: 0, top: 88, right: 390, bottom: 692 }; // a 390 x 844 phone: the terminal under the header and above the bottom bar
const NARROW = { left: 0, top: 88, right: 320, bottom: 500 };
// The ids of the key row's table, read from the source of key-pad.jsx (a .jsx file cannot be imported here).
const fs = require('node:fs');
const padIds = () => {
  const source = fs.readFileSync(path.join(dir, 'key-pad.jsx'), 'utf8');
  const tables = source.slice(source.indexOf('export const KEYS = ['), source.indexOf('export const ALL_KEYS'));
  return [...tables.matchAll(/\{ (?:key|modifier|shortcut): '([^']+)'/g)].map(match => match[1]);
};

test('the sizes: five cells to a row, 44 px targets in touch input mode, dense with a pointer; it fits a 320 px terminal', async () => {
  const { FLOAT, windowSize, sizesFor, MAIN_KEYS } = await load('float-keys-model.mjs');
  assert.deepEqual(sizesFor(true), { cell: 44, row: 44, head: 44 });
  assert.deepEqual(sizesFor(false), { cell: 36, row: 32, head: 32 });
  assert.equal(MAIN_KEYS.length, 2 * FLOAT.COLS, 'the first part is two full rows');
  assert.deepEqual(windowSize({ touch: true }), { width: 230, height: 143 }, 'no tools: the top row and two rows of keys');
  assert.deepEqual(windowSize({ touch: true, more: true, moreCount: 9 }), { width: 230, height: 231 }, 'more keys: two more rows');
  assert.deepEqual(windowSize({ touch: true, tools: 7 }), { width: 230, height: 240 }, 'seven tools: a hairline and two rows under the keys');
  assert.deepEqual(windowSize({ touch: true, tools: 5 }), { width: 230, height: 196 }, 'five tools: one row');
  assert.deepEqual(windowSize({ touch: true, chat: true, more: true, moreCount: 9, tools: 5 }), { width: 230, height: 152 }, 'a chat: one row of four keys, no more keys');
  assert.deepEqual(windowSize({ touch: false, tools: 4 }), { width: 190, height: 148 });
  assert.ok(windowSize({ touch: true }).width + 2 * FLOAT.MARGIN <= 320, 'a 320 px phone');
});

test('the free area: under the header, above the prompt and footer rows of a terminal, nothing kept free over a chat', async () => {
  const { freeArea } = await load('float-keys-model.mjs');
  assert.deepEqual(freeArea(PHONE, { cell: 17 }), { left: 4, top: 92, right: 386, bottom: 692 - 51 - 4 }, 'the prompt row is not known: three rows');
  assert.deepEqual(freeArea(PHONE, { cell: 20, promptRow: 2 }), { left: 4, top: 92, right: 386, bottom: 692 - 60 - 4 }, 'two rows under the prompt row: three rows are kept');
  assert.equal(freeArea(PHONE, { cell: 17, promptRow: 0 }).bottom, 692 - 17 - 4, 'the prompt on the last row');
  assert.equal(freeArea(PHONE, {}).bottom, 692 - 51 - 4, 'a row not measured yet counts as 17 px');
  assert.equal(freeArea(PHONE, { chat: true, cell: 17, promptRow: 5 }).bottom, 688, 'a chat: its composer is outside the area already');
  const short = { left: 0, top: 88, right: 390, bottom: 188 };
  assert.equal(freeArea(short, { cell: 17, promptRow: 30 }).bottom, 188 - 40 - 4, 'the kept rows never take more than 40% of the area');
});

test('the input row over the prompt: the window stands above it, or under the footer when the prompt is high in the terminal', async () => {
  const { areaBesideRow, FLOAT } = await load('float-keys-model.mjs');
  const area = { left: 0, top: 88, right: 390, bottom: 844 };
  assert.deepEqual(areaBesideRow(area, { top: 700, bottom: 714 }, { cell: 14, height: 230 }), { ...area, bottom: 686 }, 'above, less the rule');
  assert.deepEqual(areaBesideRow(area, { top: 116, bottom: 130 }, { cell: 14, height: 230 }), { ...area, top: 130 + FLOAT.FOOT_ROWS * 14 }, 'a fresh session: under the footer');
  assert.equal(areaBesideRow(area, { top: 380, bottom: 394 }, { cell: 14, height: 230 }).bottom, 366, 'above while it fits there');
  assert.equal(areaBesideRow({ ...area, bottom: 400 }, { top: 300, bottom: 314 }, { cell: 14, height: 230 }).bottom, 286, 'it fits nowhere: the taller part');
});

test('the place: by default above the prompt with room for the handle, a dragged one is kept wholly inside, the keyboard only moves it up', async () => {
  const { freeArea, windowSize, windowCentre, floatPlaceFor, fitHeight } = await load('float-keys-model.mjs');
  const size = windowSize({ touch: true });
  const free = freeArea(PHONE, { cell: 17 });
  const home = windowCentre(null, free, size);
  assert.equal(home.y + size.height / 2, free.bottom, 'its bottom edge on the free area\'s bottom: right above the prompt row');
  assert.equal(home.x + size.width / 2, free.right - 48, '48 px left at the right edge for the mouse handle');
  // A 320 px phone: no room for the handle's strip and the window: it is kept inside.
  const narrow = freeArea(NARROW, { cell: 17 });
  const tight = windowCentre(null, narrow, size);
  assert.ok(tight.x - size.width / 2 >= narrow.left && tight.x + size.width / 2 <= narrow.right);
  // Dragged beyond every edge: kept inside, and the place kept is what is shown.
  for (const point of [{ x: -500, y: -500 }, { x: 5000, y: 5000 }, { x: 200, y: 5000 }, { x: -9, y: 300 }]) {
    const { centre, place } = floatPlaceFor(point, free, size);
    assert.ok(centre.x - size.width / 2 >= free.left && centre.x + size.width / 2 <= free.right && centre.y - size.height / 2 >= free.top && centre.y + size.height / 2 <= free.bottom, JSON.stringify(point));
    assert.ok(place.x >= 0 && place.x <= 1 && place.y >= 0 && place.y <= 1);
    const again = windowCentre(place, free, size);
    assert.ok(Math.abs(again.x - centre.x) < 1e-6 && Math.abs(again.y - centre.y) < 1e-6, 'the kept place is where it was let go');
  }
  // The on-screen keyboard: the area gets shorter, the same place is clamped into it (the window moves up with the visible area).
  const { place } = floatPlaceFor({ x: 150, y: 600 }, free, size);
  const up = freeArea({ ...PHONE, bottom: 420 }, { cell: 17 });
  const moved = windowCentre(place, up, size);
  assert.ok(moved.y + size.height / 2 <= up.bottom && moved.y - size.height / 2 >= up.top, 'inside the shorter area');
  // An area shorter than the window: it takes the height there is (its body scrolls) and stands in it.
  const tiny = freeArea({ left: 0, top: 88, right: 390, bottom: 240 }, { cell: 17 });
  const tall = windowSize({ touch: true, more: true, moreCount: 9 });
  assert.equal(fitHeight(tiny, tall), tiny.bottom - tiny.top);
  assert.equal(fitHeight(free, tall), tall.height);
});

test('the stored place and the shown switch: per device, read safely, the fan\'s button toggles and tells who listens', async () => {
  const state = await load('float-keys-state.mjs');
  assert.deepEqual([state.SHOWN_KEY, state.PLACE_KEY], ['h5-float-keys-shown', 'h5-float-keys']);
  assert.equal(state.parseFloatPlace(null), null);
  assert.equal(state.parseFloatPlace('not json'), null);
  assert.equal(state.parseFloatPlace('{"x":2,"y":0.5}'), null, 'outside 0 to 1');
  assert.equal(state.parseFloatPlace('{"x":0.5}'), null);
  assert.deepEqual(state.parseFloatPlace('{"x":0.25,"y":1}'), { x: 0.25, y: 1 });
  assert.equal(state.serializeFloatPlace({ x: 0.123456, y: 0.9 }), '{"x":0.123,"y":0.9}');
  assert.equal(state.serializeFloatPlace(null), null);
  // The registry of browser storage, as the page has it.
  const kept = new Map();
  globalThis.TALocalKeys = { get: key => (kept.has(key) ? kept.get(key) : null), set: (key, value) => { if (value === null) kept.delete(key); else kept.set(key, value); return true; } };
  try {
    let told = 0;
    const stop = state.subscribe(() => { told += 1; });
    assert.equal(state.floatShown(), false, 'hidden until it is chosen');
    assert.equal(state.toggleFloat(), true);
    assert.equal(kept.get('h5-float-keys-shown'), 'on');
    assert.equal(state.floatShown(), true);
    assert.equal(state.toggleFloat(), false, 'chosen again: hidden');
    assert.equal(kept.has('h5-float-keys-shown'), false);
    state.setFloatShown(true);
    assert.equal(told, 3, 'every change is announced');
    stop();
    state.setFloatShown(false);
    assert.equal(told, 3);
    state.setFloatPlace({ x: 0.5, y: 0.25 });
    assert.deepEqual(state.floatPlace(), { x: 0.5, y: 0.25 });
    // The fan: the button runs the switch and shows the state.
    const { runFan, fanEnv } = await load('fan-actions.mjs');
    const ui = { actions: {}, get: () => ({ input: 'touch' }) };
    const doc = { getElementById: () => null, documentElement: { hasAttribute: () => false } };
    assert.equal(fanEnv(ui, doc).floatOn, false);
    assert.equal(runFan(ui, 'float', doc), true);
    assert.equal(state.floatShown(), true);
    assert.equal(fanEnv(ui, doc).floatOn, true);
    assert.equal(runFan(ui, 'float', doc), true);
    assert.equal(state.floatShown(), false);
  } finally { delete globalThis.TALocalKeys; }
});

test('the keys: two rows of the keys that are pressed, the arrows as on a keyboard, and every other key of the key row behind "more"', async () => {
  const { MAIN_KEYS, ASK_KEYS, moreKeys } = await load('float-keys-model.mjs');
  const all = padIds();
  assert.equal(all.length, 18, 'the key row has 7 + 11 keys');
  assert.deepEqual([...MAIN_KEYS], ['Escape', 'Tab', 'ArrowUp', 'Backspace', 'more', 'ctrl', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Enter']);
  assert.equal(MAIN_KEYS.indexOf('ArrowDown') - MAIN_KEYS.indexOf('ArrowUp'), 5, 'Down is right under Up');
  for (const id of MAIN_KEYS) if (id !== 'more') assert.ok(all.includes(id), `${id} is a key of the key row`);
  assert.deepEqual(moreKeys(all), ['alt', 'shift', 'ctrl-c', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete']);
  assert.equal(new Set([...MAIN_KEYS.filter(id => id !== 'more'), ...moreKeys(all)]).size, all.length, 'every key of the key row is in the window, once');
  assert.deepEqual([...ASK_KEYS], ['ArrowUp', 'ArrowDown', 'Enter', 'Escape']);
  for (const id of ASK_KEYS) assert.ok(all.includes(id));
});

test('the tools: the buttons of the bottom tools row without Recent sessions, only what the page has now', async () => {
  const { TOOL_ITEMS, CHAT_KEYS, floatTools, toolsEnv } = await load('float-keys-model.mjs');
  assert.deepEqual(TOOL_ITEMS.map(item => item.id), ['view', 'keyboard', 'draft', 'image', 'slash', 'commands', 'voice', 'docs']);
  assert.equal(TOOL_ITEMS.some(item => /recent|cycle|session/i.test(item.id)), false, 'Recent sessions is the Recent row');
  const every = () => true;
  const page = { picker: true, voice: true };
  const ids = env => floatTools(env).map(item => item.id);
  assert.deepEqual(ids(toolsEnv({ input: 'touch', viewSwitch: { view: 'terminal' } }, every, page)), ['view', 'keyboard', 'draft', 'image', 'commands', 'voice', 'docs'], 'a Claude session in its terminal on a phone');
  assert.deepEqual(ids(toolsEnv({ input: 'touch' }, every, page)), ['keyboard', 'draft', 'image', 'commands', 'voice', 'docs'], 'a plain terminal has no other view');
  assert.deepEqual(ids(toolsEnv({ input: 'pointer' }, every, page)), ['image', 'commands', 'voice', 'docs'], 'a computer has no on-screen keyboards');
  assert.deepEqual(ids(toolsEnv({ input: 'touch', chat: {}, viewSwitch: { view: 'chat' } }, every, page)), ['view', 'image', 'slash', 'commands', 'voice', 'docs'], 'a chat: its row is the draft box, and it has the commands of its session');
  assert.deepEqual(ids(toolsEnv({ input: 'touch', chat: {} }, name => name !== 'openChatCommands', page)), ['image', 'commands', 'voice', 'docs'], 'a chat with the classic composer has them in its plus');
  assert.deepEqual([...CHAT_KEYS], ['Escape', 'ArrowUp', 'ArrowDown', 'Enter']);
  assert.deepEqual(ids(toolsEnv({ input: 'touch' }, () => false, {})), ['keyboard', 'draft'], 'what the page lacks is left out');
});

test('while Claude asks: four keys at the bottom right, only in touch input mode, over a terminal, with the window hidden', async () => {
  const { askSize, askCentre, freeArea } = await load('float-keys-model.mjs');
  const { askShown } = await load('float-keys-state.mjs');
  assert.equal(askShown({ touch: true, chat: false, question: 'select', shown: false }), true);
  assert.equal(askShown({ touch: true, chat: false, question: 'accept', shown: false }), true);
  assert.equal(askShown({ touch: true, chat: false, question: '', shown: false }), false, 'gone after the answer');
  assert.equal(askShown({ touch: true, chat: false, question: '', away: true, shown: false }), true, 'a list in the place of the prompt');
  assert.equal(askShown({ touch: false, chat: false, question: '', away: true, shown: false }), false);
  assert.equal(askShown({ touch: true, chat: false, question: 'select', shown: true }), false, 'the window has the keys already');
  assert.equal(askShown({ touch: false, chat: false, question: 'select', shown: false }), false, 'a computer has a keyboard');
  assert.equal(askShown({ touch: true, chat: true, question: 'select', shown: false }), false, 'a chat asks with its own card');
  const { askKeys, ASK_KEYS } = await load('float-keys-model.mjs');
  assert.deepEqual(askKeys('claude'), ASK_KEYS, 'Claude asks: its answer keys');
  assert.deepEqual(askKeys(null), ['ctrl-c', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape'], 'a shell has Ctrl+C first');
  const size = askSize(true);
  assert.deepEqual(size, { width: 186, height: 54 });
  const five = askSize(true, 5);
  assert.ok(five.width > size.width && five.width <= 320 - 8, `five keys fit a 320px phone: ${five.width}`);
  for (const area of [PHONE, NARROW]) {
    const free = freeArea(area, { cell: 17 });
    const at = askCentre(free, size, 'claude');
    const high = askCentre(free, five, null);
    assert.ok(high.y - five.height / 2 >= free.top && high.y + five.height / 2 < free.top + (free.bottom - free.top) / 3, 'another terminal: at the top');
    assert.ok(high.x + five.width / 2 <= free.right && high.x - five.width / 2 >= free.left);
    assert.ok(at.x + size.width / 2 <= free.right && at.x - size.width / 2 >= free.left && at.y + size.height / 2 <= free.bottom, 'inside, above the kept rows');
    assert.ok(at.x > (free.left + free.right) / 2, 'on the right half');
  }
});
