'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isStableSelector, locate } = require('../lib/browser-workflow-locate');

const el = (ref, over = {}) => ({ ref, tag: 'button', role: 'button', name: '', text: '', selector: `button:nth-of-type(${ref.slice(1)})`, ...over });
const target = (over = {}) => ({ role: 'button', tag: 'button', name: 'Export report', names: ['Export report'], selector: '#export', ...over });

test('isStableSelector: ids and one attribute are stable, paths and generated ids are not', () => {
  assert.equal(isStableSelector('#export'), true);
  assert.equal(isStableSelector('select[name="period"]'), true);
  assert.equal(isStableSelector('button[data-testid="save-btn"]'), true);
  assert.equal(isStableSelector('form:nth-of-type(1) > button:nth-of-type(2)'), false);
  assert.equal(isStableSelector('div:nth-of-type(2)'), false);
  assert.equal(isStableSelector('#r\\:1\\:'), false);
  assert.equal(isStableSelector('#ember123'), false);
  assert.equal(isStableSelector(`#${'a'.repeat(41)}`), false);
  assert.equal(isStableSelector(`#${'a'.repeat(40)}`), true);
  assert.equal(isStableSelector(''), false);
  assert.equal(isStableSelector(undefined), false);
  assert.equal(isStableSelector('#a > b'), false);
});

test('rule 1: a stable selector that one element has, with the recorded tag', () => {
  const found = locate(target(), [el('e1', { selector: '#export', name: 'Export report' }), el('e2', { name: 'Share' })], { kind: 'click' });
  assert.deepEqual(found, { ok: true, ref: 'e1', by: 'selector' });
});

test('rule 1: a click needs the name too, a field does not', () => {
  const elements = [el('e1', { selector: '#export', name: 'Something else' })];
  const click = locate(target(), elements, { kind: 'click' });
  assert.equal(click.ok, false);
  assert.equal(click.code, 'WORKFLOW_TARGET_UNSURE');
  const field = locate({ role: 'textbox', tag: 'input', name: 'Search', names: ['Search'], selector: '#q' }, [el('e1', { tag: 'input', role: 'textbox', selector: '#q', name: 'Other' })], { kind: 'type' });
  assert.deepEqual(field, { ok: true, ref: 'e1', by: 'selector' });
  // A click with no recorded name is not held back by it.
  assert.equal(locate(target({ name: '', names: [] }), [el('e1', { selector: '#export' })], { kind: 'click' }).by, 'selector');
});

test('rule 1: the tag must be the recorded one', () => {
  const found = locate(target(), [el('e1', { tag: 'div', role: '', selector: '#export', name: 'Export report' })], { kind: 'click' });
  assert.notEqual(found.by, 'selector');
});

test('a generated id is not stable: the name decides', () => {
  const t = target({ selector: '#btn123' });
  const found = locate(t, [el('e1', { selector: '#btn123', name: 'Export report' }), el('e2', { selector: '#x', name: 'Share' })], { kind: 'click' });
  assert.deepEqual(found, { ok: true, ref: 'e1', by: 'name' });
});

test('rule 2: role and name, case, spaces and the text count', () => {
  const t = target({ selector: 'form:nth-of-type(1) > button:nth-of-type(2)' });
  assert.deepEqual(locate(t, [el('e1', { name: '  EXPORT   report ' })], { kind: 'click' }), { ok: true, ref: 'e1', by: 'name' });
  assert.deepEqual(locate(t, [el('e1', { name: '', text: 'Export report' })], { kind: 'click' }), { ok: true, ref: 'e1', by: 'name' });
  assert.deepEqual(locate({ ...t, names: ['export report', 'x'], name: 'x' }, [el('e1', { name: 'Export Report' })], { kind: 'click' }).ref, 'e1');
  // The role decides: a link with the same name is another element.
  assert.equal(locate(t, [el('e1', { role: 'link', tag: 'a', name: 'Export report' })], { kind: 'click' }).ok, false);
});

test('rule 2: with no recorded role the tag is compared', () => {
  const t = { tag: 'button', name: 'Go', names: ['Go'], selector: 'div:nth-of-type(1)' };
  assert.equal(locate(t, [el('e1', { role: '', name: 'Go' })], { kind: 'click' }).ok, true);
});

test('rule 2: two same-named buttons are ambiguous, unless exactly one has the recorded selector', () => {
  const t = target({ selector: 'form:nth-of-type(1) > button:nth-of-type(2)' });
  const two = [el('e1', { name: 'Export report' }), el('e2', { name: 'Export report' })];
  assert.deepEqual(locate(t, two, { kind: 'click' }), { ok: false, code: 'WORKFLOW_TARGET_AMBIGUOUS', count: 2, need_query: false });
  const tie = [el('e1', { name: 'Export report' }), el('e2', { name: 'Export report', selector: t.selector })];
  assert.deepEqual(locate(t, tie, { kind: 'click' }), { ok: true, ref: 'e2', by: 'name+position' });
});

test('rule 3: position only is enough for a field and not for a click or a key', () => {
  const path = 'form:nth-of-type(1) > input:nth-of-type(1)';
  const field = { role: 'textbox', tag: 'input', name: 'Gone', names: ['Gone'], selector: path };
  const elements = [el('e1', { tag: 'input', role: 'textbox', name: 'Renamed', selector: path })];
  for (const kind of ['type', 'select', 'check']) assert.deepEqual(locate(field, elements, { kind }), { ok: true, ref: 'e1', by: 'position' });
  assert.deepEqual(locate(field, elements, { kind: 'click' }), { ok: false, code: 'WORKFLOW_TARGET_UNSURE', count: 1, need_query: false });
});

test('nothing matches: not found, and the locator asks for the selector once', () => {
  const t = target();
  const asked = locate(t, [el('e1', { name: 'Share' })], { kind: 'click' });
  assert.deepEqual(asked, { ok: false, code: 'WORKFLOW_TARGET_NOT_FOUND', count: 0, need_query: true });
  assert.equal(locate(t, [el('e1', { name: 'Share' })], { kind: 'click', queried: [] }).need_query, false);
  assert.equal(locate({ role: 'button', name: 'x', names: ['x'] }, [], { kind: 'click' }).need_query, false);
});

test('a target that is not interactive is found through the query answer', () => {
  const t = { role: '', tag: 'div', name: 'Card', names: ['Card'], selector: '#card' };
  const queried = [{ ref: 'e9', tag: 'div', role: '', name: 'Card', text: 'Card', selector: '#card' }];
  assert.deepEqual(locate(t, [el('e1')], { kind: 'click', queried }), { ok: true, ref: 'e9', by: 'selector' });
  // A query that returns an element of another tag does not match.
  assert.equal(locate(t, [el('e1')], { kind: 'click', queried: [{ ...queried[0], tag: 'span' }] }).ok, false);
});

test('an element in both the snapshot and the query counts once', () => {
  const element = el('e1', { selector: '#export', name: 'Export report' });
  assert.equal(locate(target(), [element], { kind: 'click', queried: [element] }).by, 'selector');
});
