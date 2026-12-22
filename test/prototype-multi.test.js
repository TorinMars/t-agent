'use strict';
// Several elements at once: the list rules and the operations on a source (lib/prototype-edit.js), the draft's steps (prototype-edit-model.mjs), the marquee's
// choice of elements (the bridge of lib/prototype-doc.js) and the messages (prototype-handles.mjs). "Several elements" in docs/design/prototype-editing.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const edit = require('../lib/prototype-edit.js');
const { BRIDGE } = require('../lib/prototype-doc.js');

const model = () => import('../scripts/h5-shell/prototype-edit-model.mjs');
// main 1, div#a 2, b 3 (in a), div#c 4, div#d 5
const NESTED = '<main>\n  <div id="a"><b>x</b></div>\n  <!-- note -->\n  <div id="c">C</div>\n  <div id="d">D</div>\n</main>';
// ul 1, li 2, li 3, li 4: no end tags
const LIST = '<ul>\n  <li>one\n  <li>two\n  <li>three\n</ul>';
const texts = (source, eids) => eids.map(eid => { const range = edit.rangeOf(source, eid); return source.slice(range.start, range.end).replace(/<[^>]*>/g, '').trim(); });

test('the list keeps the order, drops what holds or is held, and toggles', () => {
  assert.deepEqual(edit.normalizeSelection(NESTED, [4, 2, 99, 4]), [2, 4]);
  assert.deepEqual(edit.normalizeSelection(NESTED, [2, 4, 3]), [4, 3], 'the child drops its parent, the older of the pair');
  assert.deepEqual(edit.normalizeSelection(NESTED, [3, 4, 2]), [4, 2], 'the parent drops its child');
  assert.deepEqual(edit.normalizeSelection(NESTED, [2, 4, 1]), [1]);
  assert.deepEqual(edit.normalizeSelection(NESTED, 'no'), []);
  assert.deepEqual(edit.toggleSelection(NESTED, [2, 4], 5), [2, 4, 5]);
  assert.deepEqual(edit.toggleSelection(NESTED, [2, 4, 5], 4), [2, 5]);
  const many = `<div>${'<i>x</i>'.repeat(300)}</div>`;
  assert.equal(edit.normalizeSelection(many, Array.from({ length: 300 }, (_, i) => i + 2)).length, edit.SELECTION_LIMIT);
});

test('delete and duplicate work from the end, and the copies are selected', () => {
  assert.equal(edit.removeElements(NESTED, [5, 2]).html, '<main>\n  <!-- note -->\n  <div id="c">C</div>\n</main>');
  const copied = edit.duplicateElements(NESTED, [5, 2]);
  assert.deepEqual(copied.eids, [8, 4], 'in the order of the list: the copy of d, then of a');
  assert.deepEqual(texts(copied.html, copied.eids), ['D', 'x']);
  assert.ok(copied.html.includes('<!-- note -->'));
  const list = edit.duplicateElements(LIST, [2, 4]);
  assert.deepEqual(texts(list.html, list.eids), ['one', 'three']);
  assert.deepEqual(texts(list.html, [2, 3, 4, 5, 6]), ['one', 'one', 'two', 'three', 'three']);
});

test('a group moves one place among its siblings, or not at all', () => {
  const up = edit.moveElements(NESTED, [5, 4], -1);
  assert.deepEqual(texts(up.html, up.eids), ['D', 'C']);
  assert.ok(up.html.indexOf('id="c"') < up.html.indexOf('id="d"') && up.html.indexOf('id="d"') < up.html.indexOf('id="a"'));
  assert.equal(edit.moveElements(NESTED, [2, 4], -1).html, NESTED, 'one is at the start');
  assert.equal(edit.moveElements(NESTED, [4, 5], 1).html, NESTED);
  assert.equal(edit.moveElements(NESTED, [3, 4], 1).html, NESTED, 'not siblings');
  const down = edit.moveElements(LIST, [2, 3], 1);
  assert.deepEqual(texts(down.html, [2, 3, 4]), ['three', 'one', 'two']);
  assert.deepEqual(down.eids, [3, 4]);
});

test('all go to one place in source order, and paste puts copies after an element or at the end', () => {
  const moved = edit.moveAllTo(NESTED, [5, 2], 4, 'after');
  assert.deepEqual(texts(moved.html, moved.eids), ['D', 'x']);
  assert.ok(moved.html.indexOf('id="c"') < moved.html.indexOf('id="a"') && moved.html.indexOf('id="a"') < moved.html.indexOf('id="d"'));
  assert.equal(edit.moveAllTo(NESTED, [2, 4], 3, 'after').html, NESTED, 'not into one of themselves');
  const inside = edit.moveAllTo(NESTED, [4, 5], 2, 'inside');
  assert.match(inside.html, /<div id="a"><b>x<\/b>\s*<div id="c">C<\/div>\s*<div id="d">D<\/div>\s*<\/div>/);
  const kept = edit.copyElements(LIST, [4, 2]);
  assert.deepEqual(kept, ['<li>one</li>', '<li>three</li>']);
  const pasted = edit.pasteElements('<body>\n<p>p</p>\n</body>', 0, kept);
  assert.deepEqual(texts(pasted.html, pasted.eids), ['one', 'three']);
  assert.ok(pasted.html.indexOf('<p>p</p>') < pasted.html.indexOf('<li>one'));
  const after = edit.pasteElements(NESTED, 4, kept);
  assert.ok(after.html.indexOf('id="c"') < after.html.indexOf('<li>one') && after.html.indexOf('<li>three') < after.html.indexOf('id="d"'));
});

test('the panel shows what all share and names what is mixed', () => {
  const source = '<div style="color: red; width: 10px">a</div><div style="color: red; width: 20px">b</div><div style="color: red">c</div>';
  const about = edit.describeSelection(source, [1, 2, 3]);
  assert.equal(about.count, 3);
  assert.deepEqual(about.style, { color: 'red' });
  assert.deepEqual(about.mixed, ['width']);
  assert.equal(about.text, null);
  assert.equal(edit.styleElements(source, { 1: { width: '5px' }, 2: { width: '5px' }, 3: { width: '5px' } }).match(/width: 5px/g).length, 3);
});

test('each action on several is one step, undone with its selection', async () => {
  const { startDraft, applyMany, stepHistory, htmlOf, allBeside } = await model();
  const draft = startDraft({ version: 1, screens: [{ id: 'home', name: 'Home', html: NESTED }], css: '', start: 'home' });
  for (const action of [{ op: 'remove' }, { op: 'duplicate' }, { op: 'style', property: 'color', value: 'red' }, { op: 'paste', texts: ['<i>n</i>'] }, { op: 'place', target: 2, position: 'before' }]) {
    const done = applyMany(draft, 'home', [4, 5], action);
    assert.equal(done.changed, true, action.op);
    assert.equal(done.draft.past.length, 1, action.op);
    const back = stepHistory(done.draft, 'undo', 'home', done.eids[done.eids.length - 1] || 0, done.eids);
    assert.equal(htmlOf(back.draft, 'home'), NESTED, action.op);
    assert.deepEqual(back.eids, [4, 5], action.op);
    const again = stepHistory(back.draft, 'redo', 'home', 5, back.eids);
    assert.equal(htmlOf(again.draft, 'home'), htmlOf(done.draft, 'home'), action.op);
    assert.deepEqual(again.eids, done.eids, action.op);
  }
  const first = applyMany(draft, 'home', [4, 5], { op: 'move', delta: -1, group: 'move', within: 1000 }, 100);
  assert.equal(applyMany(first.draft, 'home', first.eids, { op: 'move', delta: 1, group: 'move', within: 1000 }, 200).draft.past.length, 1, 'presses join');
  assert.deepEqual(allBeside(NESTED, 4), [2, 4, 5]);
  assert.deepEqual(allBeside(NESTED, 0), [1]);
  assert.deepEqual(allBeside('<body><p>a</p><p>b</p></body>', 1), [2, 3], 'the body selected: its children');
});

test('a marquee takes the element children of the deepest element that holds it', () => {
  const from = BRIDGE.indexOf('function marqueeItems');
  const code = BRIDGE.slice(from, BRIDGE.indexOf('function postMarquee'));
  const el = (eid, left, top, width, height, children = []) => {
    const node = { eid, hasAttribute: () => true, children, getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) };
    node.firstElementChild = children[0] || null;
    children.forEach((child, i) => { child.nextElementSibling = children[i + 1] || null; });
    return node;
  };
  const card = el(2, 0, 0, 100, 100, [el(3, 10, 10, 20, 20), el(4, 40, 10, 20, 20)]);
  const other = el(5, 0, 120, 100, 50);
  const body = el(1, 0, 0, 200, 300, [card, other]);
  const pick = Function('document', 'item', `${code}; return marqueeItems;`)({ body }, node => node.eid);
  assert.deepEqual(pick([5, 5, 30, 30]), [3], 'inside the card: its children');
  assert.deepEqual(pick([5, 5, 80, 130]), [2, 5], 'across both: the body\'s children');
  assert.deepEqual(pick([150, 200, 20, 20]), []);
  assert.deepEqual(pick([-10, -10, 500, 500]), [2, 5], 'past the body: the body at worst');
});

test('the screen\'s lists are held to numbers and a length', async () => {
  const { readHandleMessage, keyAction, unionOf, spanOf, SNAP_LIMIT } = await import('../scripts/h5-shell/prototype-handles.mjs');
  const items = [[3, 1, 2, 3, 4, 0, 0, 1, 5, 6], [0, 1, 1, 1, 1], ['4', 1, 1, 1, 1], [5, 1, 'x', 1, 1], null];
  const picked = readHandleMessage({ type: 'tagent-proto-canvas-picked', items, end: true });
  assert.deepEqual(picked, { kind: 'picked', end: true, items: [{ eid: 3, rect: { x: 1, y: 2, width: 3, height: 4 }, extra: { width: 0, height: 0 }, inline: true, left: 5, top: 6 }] });
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-marquee', phase: 'move', rect: [1, 1, 1, 1], items: Array.from({ length: 900 }, () => [1, 0, 0, 1, 1]) }).items.length, SNAP_LIMIT);
  assert.equal(readHandleMessage({ type: 'tagent-proto-canvas-marquee', phase: 'other' }), null);
  assert.deepEqual(['a', 'c', 'x', 'v', 'd'].map(key => keyAction({ key, metaKey: true }).op), ['all', 'copy', 'cut', 'paste', 'duplicate']);
  assert.equal(keyAction({ key: 'c' }), null);
  assert.deepEqual(unionOf([{ x: 1, y: 2, width: 3, height: 4 }, { x: 10, y: 0, width: 2, height: 2 }]), { x: 1, y: 0, width: 11, height: 6 });
  assert.equal(unionOf([]), null);
  assert.deepEqual(spanOf({ x: 5, y: 1 }, { x: 2, y: 4 }), { x: 2, y: 1, width: 3, height: 3 });
});
