// The rule that a mind map's title follows its root topic while the two are the same (lib/mindmap-title.js; "The title follows the root topic" in
// docs/design/mind-maps.md), shared by the page (scripts/mindmap/app.js) and the server (services/mindmap.js `update`).
const test = require('node:test');
const assert = require('node:assert/strict');
const { clipTitle, rootTextOf, titleAfterRootEdit } = require('../lib/mindmap-title');

test('clipTitle: one line, trimmed, at most 200 characters (code points)', () => {
  assert.equal(clipTitle('  Plan  '), 'Plan');
  assert.equal(clipTitle('a\nb\r\nc\u2028d\u2029e\u0085f\vg\fh'), 'a b c d e f g h');
  assert.equal(clipTitle(`${'x'.repeat(199)}  y`), 'x'.repeat(199), 'no trailing space after the cut');
  assert.equal([...clipTitle('\u{1F600}'.repeat(250))].length, 200);
  assert.equal(clipTitle(null), '');
  assert.equal(clipTitle(undefined), '');
  assert.equal(clipTitle(' \n '), '');
});

test('titleAfterRootEdit: linked titles follow, others stay', () => {
  assert.equal(titleAfterRootEdit('Untitled map', 'Untitled map', 'Q1 launch'), 'Q1 launch', 'linked');
  assert.equal(titleAfterRootEdit('My title', 'Untitled map', 'Q1 launch'), 'My title', 'not linked');
  assert.equal(titleAfterRootEdit('Plan', '  Plan\n', 'Next'), 'Next', 'the old root is compared as a title');
  assert.equal(titleAfterRootEdit('Plan', 'Plan', ' Two\nlines '), 'Two lines', 'the new title is the new root as a title');
  assert.equal(titleAfterRootEdit('Plan', 'Plan', ''), 'Plan', 'an empty root never empties the title');
  assert.equal(titleAfterRootEdit('Plan', 'Plan', ' \n '), 'Plan');
  assert.equal(titleAfterRootEdit('Plan', 'Plan', 'Plan'), 'Plan', 'no change');
  assert.equal(titleAfterRootEdit('x'.repeat(200), 'x'.repeat(300), 'y'.repeat(300)), 'y'.repeat(200), 'a long root: compared and taken clipped');
  assert.equal(titleAfterRootEdit('\u8ba1\u5212', '\u8ba1\u5212', '\u65b0\u8ba1\u5212'), '\u65b0\u8ba1\u5212', 'any language');
});

test('rootTextOf: the root topic of stored data; the title for a map never saved', () => {
  assert.equal(rootTextOf({ nodeData: { topic: 'Root' } }, 'Title'), 'Root');
  assert.equal(rootTextOf(null, 'Title'), 'Title');
  assert.equal(rootTextOf(undefined, 'Title'), 'Title');
  assert.equal(rootTextOf({ root: { topic: 'A' } }, 'Title'), '', 'data in another shape has no root text');
  assert.equal(rootTextOf({ nodeData: { topic: 5 } }), '');
});
