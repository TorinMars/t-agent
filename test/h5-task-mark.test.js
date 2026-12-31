'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/task-mark.mjs');

test('the mark text: initials of two words, two characters of one, one CJK character or emoji', async () => {
  const { markText } = await load();
  const text = title => markText(title).text;
  assert.equal(text('SELF-TAGENT'), 'ST');
  assert.equal(text('Fix login'), 'FL');
  assert.equal(text('data_pipeline/v2'), 'DP');
  assert.equal(text('web.shop'), 'WS');
  assert.equal(text('infra'), 'IN');
  assert.equal(text('x'), 'X');
  assert.equal(text('  [wip] - notes '), 'WN');
  assert.deepEqual(markText('\u8bb0\u8d26\u5c0f\u5de5\u5177'), { text: '\u8bb0', wide: true });
  assert.deepEqual(markText('\ud83c\udfa8 Design system'), { text: '\ud83c\udfa8', wide: true });
  assert.deepEqual(markText('\ud83d\udc69\u200d\ud83d\udcbb dev'), { text: '\ud83d\udc69\u200d\ud83d\udcbb', wide: true }, 'one grapheme');
  assert.deepEqual(markText('e\u0301tude'), { text: '\u00c9T', wide: false });
  assert.deepEqual(markText(''), { text: '', wide: false });
  assert.deepEqual(markText('---'), { text: '', wide: false });
});

// The contrast of two colours (WCAG 2).
const luminance = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0);
const contrast = (a, b) => { const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };

test('the mark colour is that of the task identity, and the ink reads on every colour', async () => {
  const { markColor } = await load();
  const { TAG_COLORS, TAG_NEUTRAL, tagColor } = await import('../scripts/h5-shell/task-order.mjs');
  const { recentRows } = await import('../scripts/h5-shell/recent-rows.mjs');
  const theme = require('node:fs').readFileSync(require('node:path').join(__dirname, '../scripts/h5-shell/theme.mjs'), 'utf8');
  const ink = /TASK_MARK = Object\.freeze\(\{[^}]*ink: '(#[0-9a-f]{6})'/.exec(theme)[1];
  for (const color of [...TAG_COLORS, TAG_NEUTRAL]) assert.ok(contrast(ink, color) >= 7, `${ink} on ${color}`);
  assert.equal(markColor(''), TAG_NEUTRAL);
  assert.equal(markColor(undefined), TAG_NEUTRAL);
  assert.equal(markColor('abc:5'), tagColor('abc:5').color);
  assert.ok(new Set([1, 2, 3, 4, 5, 6, 7, 8].map(id => markColor(`engine:${id}`))).size > 3, 'tasks of one engine differ');

  // The same task has the same identity on the engine that holds it ("local") and on one that links it.
  const entry = { sourceKey: 'local', taskId: 5, terminalId: 't' };
  const here = recentRows([entry], { sources: [{ key: 'local', instanceId: 'AAA' }] })[0];
  const there = recentRows([{ ...entry, sourceKey: 'remote:2' }], { sources: [{ key: 'local', instanceId: 'BBB' }, { key: 'remote:2', instanceId: 'AAA' }] })[0];
  assert.equal(here.taskIdentity, 'AAA:5');
  assert.equal(there.taskIdentity, 'AAA:5');
  assert.equal('taskIdentity' in recentRows([entry])[0], false, 'no instance id, no identity');
});
