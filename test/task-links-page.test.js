// The pure parts of the page's task links ("The page" in docs/design/task-links.md): the fit of the link bar, the rows of the Links dialog, and the
// links in the search and command bar.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const TaskLink = require('../public/js/task-link');

const load = name => import(pathToFileURL(path.join(__dirname, '../scripts/h5-shell', name)).href);
const ZH = '\u53d1\u5e03\u770b\u677f'; // a Chinese link name

test('the bar shows what fits, and keeps room for the pill when not all do', async () => {
  const { fitCount } = await load('task-links-model.mjs');
  const widths = [50, 60, 70, 80];
  assert.equal(fitCount(widths, 272, { gap: 4, pill: 40 }), 4, 'all of them: no pill');
  assert.equal(fitCount(widths, 271, { gap: 4, pill: 40 }), 3);
  assert.equal(fitCount(widths, 159, { gap: 4, pill: 40 }), 2);
  assert.equal(fitCount(widths, 157, { gap: 4, pill: 40 }), 1);
  assert.equal(fitCount(widths, 10, { gap: 4, pill: 40 }), 0);
  assert.equal(fitCount([], 10), 0);
});

test('pasted lines become rows, other lines stay, and the list stops at 30', async () => {
  const { takeLines, rowsOfLinks } = await load('task-links-model.mjs');
  const out = takeLines([], `https://github.com/a/b/pull/7\nnot a link\nhttps://x.example.com/ ${ZH}`, TaskLink);
  assert.deepEqual(out.rows.map(row => row.name), ['PR #7', ZH]);
  assert.equal(out.rest, 'not a link');
  assert.equal(out.bad, 'not a link');
  const many = rowsOfLinks(Array.from({ length: 29 }, (_, id) => ({ id: id + 1, url: 'https://e.example/', name: 'e' })));
  const over = takeLines(many, 'https://a.example/\nhttps://b.example/', TaskLink);
  assert.equal(over.rows.length, 30);
  assert.equal(over.rest, 'https://b.example/');
  assert.equal(over.full, true);
});

test('the save body keeps ids, names an empty name and says what was seen', async () => {
  const { rowsOfLinks, rowsChanged, saveBody, moveRow } = await load('task-links-model.mjs');
  const loaded = rowsOfLinks([{ id: 1, url: 'https://a.example/', name: 'A', added_by: 'claude' }, { id: 2, url: 'https://b.example/', name: 'B' }]);
  assert.equal(rowsChanged(loaded, loaded), false);
  const moved = moveRow(loaded, 'l1', 1);
  assert.equal(rowsChanged(loaded, moved), true);
  assert.deepEqual(saveBody(loaded, [{ ...moved[0], name: ' ' }], TaskLink), { links: [{ id: 2, url: 'https://b.example/', name: 'b.example' }], seen: [1, 2] });
});

test('the search finds a link by name, host and task title', async () => {
  const { searchCommands, actionOf } = await load('command-index.mjs');
  const links = [{ ref: 'local|1', id: 3, url: 'https://figma.com/x', name: ZH, host: 'figma.com', taskTitle: 'Console' }];
  for (const query of [ZH, 'figma', 'console']) {
    const group = searchCommands(query, { links }).groups.find(entry => entry.id === 'links');
    assert.ok(group, query);
    assert.equal(group.rows[0].title, ZH);
    assert.deepEqual(actionOf(group.rows[0]), { type: 'link', ref: 'local|1', url: 'https://figma.com/x' });
  }
  assert.equal(searchCommands('zzz', { links }).rows.length, 0);
});
