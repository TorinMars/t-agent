'use strict';
// The pure parts of the frame of Settings: "On this page" (scripts/h5-shell/settings-index-model.mjs) and the count of the Environment row's badge
// (environment-compare.mjs `summaryCount`).
const test = require('node:test');
const assert = require('node:assert/strict');

const index = () => import('../scripts/h5-shell/settings-index-model.mjs');
const heading = (id, visible = true, text = id.toUpperCase()) => ({ id, text, visible });

test('the index lists the visible headings, from three on', async () => {
  const { indexEntries } = await index();
  assert.deepEqual(indexEntries([heading('a'), heading('b'), heading('hidden', false), heading('c'), heading('', true, 'no id'), heading('empty', true, '')]),
    [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }]);
  assert.deepEqual(indexEntries([heading('a'), heading('b'), heading('c', false)]), []);
});

test('the marked entry is the last heading that reached the top', async () => {
  const { currentEntry } = await index();
  const tops = [{ id: 'a', top: 90 }, { id: 'b', top: 300 }, { id: 'c', top: 600 }];
  assert.equal(currentEntry(tops, { line: 64 }), 'a');
  assert.equal(currentEntry([{ id: 'a', top: -500 }, { id: 'b', top: 12 }, { id: 'c', top: 600 }], { line: 64 }), 'b');
  assert.equal(currentEntry(tops, { line: 64, atEnd: true }), 'c');
  assert.equal(currentEntry([], {}), '');
});

test('the badge counts differences and missing tools', async () => {
  const { summaryCount } = await import('../scripts/h5-shell/environment-compare.mjs');
  assert.equal(summaryCount({ differences: 2, missing: 1 }), 3);
  assert.equal(summaryCount({ differences: 0, missing: 0 }), 0);
});
