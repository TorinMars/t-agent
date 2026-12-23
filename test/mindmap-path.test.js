// The path of the selected topic ("The path of the selected topic" in docs/design/mind-maps.md): the parts and the collapse rule of scripts/mindmap/path-row.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = import('../scripts/mindmap/path-row.mjs');
const nodes = names => names.map((topic, i) => ({ id: `n${i}`, topic }));
const chain = depth => nodes(Array.from({ length: depth }, (_, i) => `Level ${i}`));

test('a part is the first line of a topic, trimmed, without marks; an empty one is Untitled', async () => {
  const { pathParts, firstLine } = await load;
  assert.equal(firstLine('  **Mobile** app \nsecond line'), 'Mobile app');
  assert.equal(firstLine('\n\n  later'), 'later');
  assert.deepEqual(pathParts(nodes(['Root', '', '  \n ', null]), 'Untitled').map(part => part.label), ['Root', 'Untitled', 'Untitled', 'Untitled']);
});

test('a long text is cut at 24 characters, by characters: Chinese, mixed text and emoji stay whole', async () => {
  const { cut, units, CUT } = await load;
  assert.equal(CUT, 24);
  assert.equal(cut('x'.repeat(24)), 'x'.repeat(24));
  assert.equal(cut('x'.repeat(25)), `${'x'.repeat(23)}\u2026`);
  const chinese = '\u8f93\u5165\u6846'.repeat(10);
  assert.equal(Array.from(cut(chinese)).length, 24);
  for (const text of [`${'a'.repeat(22)}\ud83d\ude00\ud83d\ude00\ud83d\ude00`, `VPN ${'\ud842\udfb7'.repeat(30)}`, `${'\u7ec8'.repeat(22)}\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u7aef\u7aef`]) {
    const short = cut(text);
    assert.ok(short.endsWith('\u2026'));
    assert.doesNotMatch(short, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|\u200d\u2026/);
  }
  assert.equal(units('ab\u4e2d\u6587'), 6);
});

test('depth 1 to 12: all parts when they fit; else the first, the middle ones hidden, and the last two', async () => {
  const { pathParts, collapse } = await load;
  for (let depth = 1; depth <= 12; depth += 1) {
    const parts = pathParts(chain(depth));
    const all = collapse(parts, 1000);
    assert.deepEqual([all.head.length, all.hidden.length, all.tail.length], [depth, 0, 0]);
    const narrow = collapse(parts, 10);
    if (depth < 4) assert.deepEqual([narrow.head.length, narrow.hidden.length], [depth, 0], 'nothing to hide');
    else {
      assert.deepEqual([narrow.head, narrow.tail], [parts.slice(0, 1), parts.slice(-2)]);
      assert.deepEqual(narrow.hidden, parts.slice(1, -2));
    }
  }
  const parts = pathParts(chain(5)); // 5 x 7 + 4 x 3 = 47
  assert.equal(collapse(parts, 47).hidden.length, 0);
  assert.equal(collapse(parts, 46).hidden.length, 2);
});
