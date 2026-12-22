const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/js/terminal-paste-fold');
const C = require('../public/js/continue-drafts');

const lines = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
const one = block => F.add('', {}, true, block);

test('a paste is folded above 4 lines or 800 characters', () => {
  assert.equal(F.folds(lines(4)), false);
  assert.equal(F.folds(`${lines(4)}\n`), false, 'a final line break is no fifth line');
  assert.equal(F.folds(lines(5)), true);
  assert.equal(F.folds(lines(5).replace(/\n/g, '\r\n')), true);
  assert.equal(F.folds('x'.repeat(800)), false);
  assert.equal(F.folds('x'.repeat(801)), true);
});

test('the marker counts line breaks and numbers go up until the box is emptied', () => {
  assert.equal(one(lines(56)).marker, '[Pasted text #1 +55 lines]');
  assert.equal(one('x'.repeat(801)).marker, '[Pasted text #1]');
  const first = one(lines(5));
  const second = F.add(`${first.marker} `, first.blocks, false, lines(6));
  assert.equal(second.marker, '[Pasted text #2 +5 lines]');
  assert.equal(F.add('typed', second.blocks, false, lines(5)).marker, '[Pasted text #3 +4 lines]', 'dropped blocks keep their numbers');
  assert.equal(F.add('', second.blocks, true, lines(5)).marker, '[Pasted text #1 +4 lines]', 'emptied: from 1 again');
  assert.equal(F.add(first.marker, second.blocks, true, lines(5)).marker, '[Pasted text #3 +4 lines]', 'undone after emptying: goes on');
});

test('expand keeps the whitespace of a block; a hand-edited marker or a missing block is plain text', () => {
  const block = '  if (a) {\n\treturn  1;\n\n\n  }\n';
  const { blocks, marker } = one(block);
  assert.equal(F.expand(`see ${marker} now`, blocks), `see ${block} now`);
  assert.equal(F.expand('[Pasted text #1 +9 lines]', blocks), '[Pasted text #1 +9 lines]');
  assert.equal(F.expand('[Pasted text #2 +5 lines]', blocks), '[Pasted text #2 +5 lines]');
  assert.deepEqual(F.attached('nothing here', blocks), {});
  assert.deepEqual(F.attached(marker, blocks), blocks);
  const nested = one(`${lines(5)}\n[Pasted text #1]`);
  assert.equal(F.expand(nested.marker, nested.blocks), nested.blocks[1], 'one pass');
  assert.equal(F.strip(`see ${marker} now`, blocks), 'see now');
});

test('the marker at the caret, for Backspace and Delete', () => {
  const { blocks, marker } = one(lines(5));
  const text = `ab ${marker} cd`;
  assert.deepEqual(F.markerAt(text, 3 + marker.length, blocks, true), { from: 3, to: 3 + marker.length });
  assert.deepEqual(F.markerAt(text, 3, blocks, false), { from: 3, to: 3 + marker.length });
  assert.equal(F.markerAt(text, 5, blocks, true), null);
  assert.equal(F.markerAt(text, 3, blocks, true), null);
});

test('a translation gets back every marker of its source: lost ones at the end, doubled ones removed', () => {
  const a = one(lines(5));
  const b = F.add(a.marker, a.blocks, false, lines(6));
  const source = `${a.marker} and ${b.marker}`;
  assert.equal(F.restore(`Look at ${a.marker} and ${b.marker}`, source, b.blocks), `Look at ${a.marker} and ${b.marker}`);
  assert.equal(F.restore(`Look at ${a.marker}.\n`, source, b.blocks), `Look at ${a.marker}.\n${b.marker}`);
  assert.equal(F.restore('[pasted text #1]', a.marker, a.blocks), `[pasted text #1]\n${a.marker}`, 'a changed marker does not count');
  assert.equal(F.restore(`${a.marker} x ${a.marker}`, a.marker, a.blocks), `${a.marker} x `);
});

test('a draft carries its blocks, counts them against the limit and reads without them', () => {
  const ident = { instance: 'engine-1', task: '1', terminal: 'c1' };
  const id = C.sessionId(ident);
  const now = 1_000_000_000_000;
  const value = extra => ({ ...ident, text: '[Pasted text #1 +4 lines]', at: now, client: 'computer', device: 'computer0001', ...extra });
  assert.deepEqual(C.cleanDraft(value({ pastes: { 1: lines(5) } }), id, now).pastes, { 1: lines(5) });
  assert.equal('pastes' in C.cleanDraft(value(), id, now), false, 'an old draft');
  assert.equal('pastes' in C.cleanDraft(value({ pastes: { x: 'a', 2: 3 } }), id, now), false, 'malformed entries are left out');
  assert.equal(C.cleanDraft(value({ pastes: { 1: 'x'.repeat(4000) } }), id, now), null, 'text and blocks over the limit');
  const box = { remote: C.cleanDraft(value({ pastes: { 1: 'one' } }), id, now), known: '', box: '[Pasted text #1 +4 lines]', base: '', focused: false, device: 'phone0000001' };
  assert.equal(C.arrival({ ...box, boxPastes: { 1: 'one' } }).act, 'same');
  assert.equal(C.arrival({ ...box, boxPastes: { 1: 'other' } }).act, 'offer', 'the same marker over another block');
});

test('the controller writes the blocks, swaps them with the session and keeps a large one in this box', () => {
  const keys = {};
  const store = { get: name => keys[name], set: (name, v) => { keys[name] = v; }, send() {}, keys: () => Object.keys(keys) };
  const input = { value: '' };
  let pastes = {};
  let clock = 1_000_000_000_000;
  const drafts = C.createDrafts({ input, store, device: 'computer0001', kind: 'computer', now: () => (clock += 3000),
    getPastes: () => pastes, setText: (text, next) => { input.value = text; pastes = { ...next }; } });
  const a = { instance: 'engine-1', task: '1', terminal: 'c1' };
  const b = { ...a, terminal: 'c2' };
  const bind = ident => drafts.bind({ ident, pageKey: ident.terminal });
  const put = (text, next) => { input.value = text; pastes = next; drafts.input(); };
  bind(a);
  put('[Pasted text #1 +4 lines]', { 1: lines(5) });
  assert.deepEqual(keys[C.draftKey(C.sessionId(a))].pastes, { 1: lines(5) });
  bind(b);
  assert.deepEqual([input.value, pastes], ['', {}]);
  put('[Pasted text #1 +4 lines]', { 1: 'other\n\n\n\n' });
  bind(a);
  assert.deepEqual(pastes, { 1: lines(5) }, 'the same text, its own block');
  put('[Pasted text #1 +4 lines]', { 1: 'x\n'.repeat(3000) });
  bind(b);
  bind(a);
  assert.equal(pastes[1].length, 6000, 'too large to share: still here');
  assert.deepEqual(keys[C.draftKey(C.sessionId(a))].pastes, { 1: lines(5) });
  drafts.sent();
});
