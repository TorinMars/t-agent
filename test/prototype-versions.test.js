// The pure parts of version history and comparison: the change detection and the unified diff (lib/prototype-diff.js, shared by the page and `tcli proto diff`) and the
// page's model of them (scripts/h5-shell/prototypes-model.mjs): the history rows, the compare defaults, the marks, the synced scroll and the slider.
// See "Versions and comparison" in docs/design/prototypes.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const diff = require('../lib/prototype-diff');

const screen = (id, html = `<h1>${id}</h1>`, name = id.toUpperCase()) => ({ id, name, html });
const snap = (screens, css = '', extra = {}) => ({ screens, css, ...extra });
const statuses = result => result.screens.map(entry => `${entry.id}:${entry.status}`);

test('compareSnapshots: added, removed, changed and unchanged, B in its order then the removed ones', () => {
  const a = snap([screen('home'), screen('cart'), screen('old')], 'x{}', { start: 'home', device: 'phone' });
  const b = snap([screen('new'), screen('home', '<h1>Home!</h1>'), screen('cart')], 'x{}', { start: 'new', device: 'phone' });
  const result = diff.compareSnapshots(a, b);
  assert.deepEqual(statuses(result), ['new:added', 'home:changed', 'cart:unchanged', 'old:removed']);
  assert.deepEqual(result.counts, { added: 1, removed: 1, changed: 1, unchanged: 1 });
  assert.deepEqual(result.screens[1].reasons, ['html']);
  assert.deepEqual(result.start, { from: 'home', to: 'new' });
  assert.equal(result.device, null);
  assert.equal(result.cssChanged, false);
  assert.equal(result.changed, true);
});

test('compareSnapshots: a name change is a change, a css change marks every shared screen with that reason', () => {
  const a = snap([screen('home'), screen('cart')], 'a{}');
  const renamed = diff.compareSnapshots(a, snap([screen('home', '<h1>home</h1>', 'Start'), screen('cart')], 'a{}'));
  assert.deepEqual(renamed.screens.map(entry => [entry.id, entry.status, entry.reasons]), [['home', 'changed', ['name']], ['cart', 'unchanged', []]]);
  const styled = diff.compareSnapshots(a, snap([screen('home'), screen('cart'), screen('extra')], 'b{}'));
  assert.equal(styled.cssChanged, true);
  assert.deepEqual(statuses(styled), ['home:changed', 'cart:changed', 'extra:added']);
  assert.deepEqual(styled.screens.map(entry => entry.reasons), [['css'], ['css'], []], 'an added screen has no reason');
  const both = diff.compareSnapshots(a, snap([screen('home', '<p>x</p>'), screen('cart')], 'b{}'));
  assert.deepEqual(both.screens[0].reasons, ['html', 'css']);
});

test('compareSnapshots: the same version has no difference, and bad input is an empty side', () => {
  const same = snap([screen('home')], 'a{}');
  const result = diff.compareSnapshots(same, same);
  assert.equal(result.changed, false);
  assert.deepEqual(result.counts, { added: 0, removed: 0, changed: 0, unchanged: 1 });
  assert.deepEqual(statuses(diff.compareSnapshots(null, same)), ['home:added']);
  assert.deepEqual(statuses(diff.compareSnapshots(same, undefined)), ['home:removed']);
});

test('unifiedDiff: hunks with context, line numbers, and nothing for equal texts', () => {
  assert.deepEqual(diff.unifiedDiff('a\nb\n', 'a\nb\n'), { text: '', added: 0, removed: 0, truncated: false });
  const a = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].join('\n');
  const b = ['one', 'two', 'three', 'FOUR', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'].join('\n');
  const result = diff.unifiedDiff(a, b, { labelA: 'home.html (version 1)', labelB: 'home.html (version 2)' });
  assert.equal(result.added, 2);
  assert.equal(result.removed, 1);
  const lines = result.text.split('\n');
  assert.deepEqual(lines.slice(0, 3), ['--- home.html (version 1)', '+++ home.html (version 2)', '@@ -1,10 +1,11 @@'], 'the two changes are close: one hunk');
  assert.ok(lines.includes('-four') && lines.includes('+FOUR') && lines.includes(' three'));
  assert.ok(lines.includes('+eleven'));
  // Far apart: two hunks, the lines between them left out.
  const long = Array.from({ length: 30 }, (_, n) => `row ${n}`);
  const edited = long.map((line, n) => (n === 2 || n === 25 ? `${line}!` : line));
  const hunks = diff.unifiedDiff(long.join('\n'), edited.join('\n')).text.split('\n').filter(line => line.startsWith('@@'));
  assert.deepEqual(hunks, ['@@ -1,6 +1,6 @@', '@@ -23,7 +23,7 @@']);
});

test('unifiedDiff: limits the lines and cuts long ones', () => {
  const a = Array.from({ length: 80 }, (_, n) => `line ${n}`).join('\n');
  const b = Array.from({ length: 80 }, (_, n) => `LINE ${n}`).join('\n');
  const result = diff.unifiedDiff(a, b, { maxLines: 20 });
  assert.equal(result.truncated, true);
  const lines = result.text.split('\n');
  assert.equal(lines.length, 20 + 2 + 1);
  assert.match(lines.at(-1), /^\.\.\. \d+ more diff lines \(80 added, 80 removed in all\)$/);
  const long = diff.unifiedDiff('x', `y${'z'.repeat(500)}`);
  assert.ok(long.text.split('\n').every(line => line.length <= 170));
  // A text too big for the line-by-line table is shown as all replaced, not as a hang.
  const big = Array.from({ length: 2000 }, (_, n) => `a${n}`).join('\n');
  const other = Array.from({ length: 2000 }, (_, n) => `b${n}`).join('\n');
  assert.deepEqual([diff.unifiedDiff(big, other, { maxLines: 5 }).added, diff.unifiedDiff(big, other, { maxLines: 5 }).removed], [2000, 2000]);
});

test('the page model: history rows, compare defaults, marks, scroll and slider', async () => {
  const model = await import('../scripts/h5-shell/prototypes-model.mjs');
  const ME = { instanceId: 'engine-a', taskId: 7, terminalId: 'term-1' };
  const sessions = [{ instance_id: 'engine-a', task_id: 7, terminal_id: 'term-1', task_title: 'Fix login', title: 'Claude: login fix' }];
  const versions = [
    { n: 1, at: '2026-12-10T10:00:00Z', message: 'first', by: ME, screens: 3 },
    { n: 2, at: '2026-12-10T11:00:00Z', message: '', by: { ...ME, terminalId: 'gone' } },
    { n: 3, at: '2026-12-10T12:00:00Z', message: 'by hand', by: null, screens: 2 },
  ];
  const rows = model.versionRows(versions, 3, sessions);
  assert.deepEqual(rows.map(row => row.n), [3, 2, 1], 'newest first');
  assert.deepEqual(rows.map(row => [row.latest, row.by, row.screens]), [[true, 'you', 2], [false, 'agent', null], [false, 'session', 3]]);
  assert.equal(model.sessionName(rows[2].session), 'Fix login / Claude: login fix');
  assert.deepEqual(model.versionRows(null, 1, []), []);
  assert.deepEqual(model.compareDefaults(versions), { a: 2, b: 3 });
  assert.equal(model.compareDefaults([versions[0]]), null);
  assert.equal(model.compareDefaults([]), null);

  assert.deepEqual(Object.keys(model.MARKS), ['added', 'removed', 'changed', 'unchanged']);
  assert.ok(['added', 'removed', 'changed'].every(key => model.MARKS[key].word && model.MARKS[key].icon), 'a word and an icon, not only a colour');
  assert.deepEqual(model.reasonWords(['html', 'css', 'nope']), ['Screen changed', 'Styles changed']);
  const result = model.compareSnapshots(snap([screen('a'), screen('b')]), snap([screen('a'), screen('b', '<p>x</p>'), screen('c')]));
  assert.equal(model.firstCompareScreen(result, 'a'), 'b', 'the first screen that differs');
  assert.equal(model.firstCompareScreen(model.compareSnapshots(snap([screen('a')]), snap([screen('a')])), 'a'), 'a', 'else the start screen');
  assert.equal(model.firstCompareScreen({ screens: [] }, ''), '');
  const sides = model.sidesOf('c', snap([screen('a')]), snap([screen('a'), screen('c')]));
  assert.deepEqual([sides.a, sides.b && sides.b.id], [null, 'c']);

  assert.equal(model.scrollFraction({ scrollY: 500, height: 2000, viewHeight: 1000 }), 0.5);
  assert.equal(model.scrollFraction({ scrollY: 5, height: 800, viewHeight: 844 }), 0, 'nothing to scroll');
  assert.equal(model.scrollFraction({ scrollY: 5000, height: 2000, viewHeight: 1000 }), 1);
  assert.equal(model.scrollFraction(null), 0);
  assert.equal(model.needsSync(0.5, 0.5005), false);
  assert.equal(model.needsSync(0.5, 0.6), true);

  assert.equal(model.percentAt(150, 100, 200), 25);
  assert.equal(model.percentAt(0, 100, 200), 0, 'clamped');
  assert.equal(model.percentAt(900, 100, 200), 100);
  assert.equal(model.percentAt(5, 0, 0), 50);
  assert.equal(model.sliderKey('ArrowLeft', 50), 45);
  assert.equal(model.sliderKey('ArrowRight', 50), 55);
  assert.equal(model.sliderKey('ArrowRight', 98), 100);
  assert.equal(model.sliderKey('ArrowLeft', 2), 0);
  assert.equal(model.sliderKey('Home', 50), 0);
  assert.equal(model.sliderKey('End', 50), 100);
  assert.equal(model.sliderKey('a', 50), null);
  assert.equal(model.clampPercent(Number.NaN), 50);
});
