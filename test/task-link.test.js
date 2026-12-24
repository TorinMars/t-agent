// The pure rules of task links (public/js/task-link.js, docs/design/task-links.md): which URLs are accepted, default names, pasted text.
const test = require('node:test');
const assert = require('node:assert/strict');
const TaskLink = require('../public/js/task-link');

const ZH = '\u8bbe\u8ba1\u6587\u6863'; // a Chinese path segment

test('limits', () => assert.deepEqual([TaskLink.MAX_LINKS, TaskLink.MAX_URL, TaskLink.MAX_NAME], [30, 2048, 60]));

test('allowed URLs are normalised', () => {
  assert.equal(TaskLink.clean('https://GitHub.com/a/b'), 'https://github.com/a/b');
  assert.equal(TaskLink.clean('http://127.0.0.1:3000/h5?proto=1#x'), 'http://127.0.0.1:3000/h5?proto=1#x');
  assert.equal(TaskLink.clean(`https://example.com/${ZH}`), `https://example.com/${encodeURIComponent(ZH)}`);
});

test('refused URLs', () => {
  const long = `https://example.com/${'a'.repeat(2048)}`;
  for (const url of ['', 'example.com', 'ftp://example.com/x', 'javascript:alert(1)', 'file:///etc/hosts', 'http:example.com', 'https://', 'https://user@example.com/',
    'https://user:pw@example.com/', 'https://exa mple.com/', ' https://example.com', 'https://example.com/\n', 'https://example.com/a\u0007', long, null, 5]) {
    assert.equal(TaskLink.clean(url), '', String(url).slice(0, 40));
  }
});

test('the host with a port that is not the default', () => {
  assert.equal(TaskLink.host('https://example.com:443/a'), 'example.com');
  assert.equal(TaskLink.host('http://10.8.8.10:3000/h5'), '10.8.8.10:3000');
  assert.equal(TaskLink.host('nope'), '');
});

test('default names', () => {
  const name = TaskLink.defaultName;
  assert.equal(name('https://github.com/o/r/pull/12'), 'PR #12');
  assert.equal(name('https://www.github.com/o/r/pull/12/files'), 'PR #12');
  assert.equal(name('https://github.com/o/r/issues/7'), 'Issue #7');
  assert.equal(name('https://github.com/o/r/actions/runs/99/job/1'), 'CI run 99');
  assert.equal(name('https://github.com/o/r'), 'github.com \u00b7 r');
  assert.equal(name('https://gitlab.com/o/r/pull/12'), 'gitlab.com \u00b7 12');
  assert.equal(name('https://www.example.com/'), 'example.com');
  assert.equal(name('https://example.com/docs/plan/'), 'example.com \u00b7 plan');
  assert.equal(name(`https://example.com/${ZH}`), `example.com \u00b7 ${ZH}`);
  assert.equal(name('https://example.com/a%20b%0Ac'), 'example.com \u00b7 a b c');
  assert.equal(name('https://example.com/%E0%A4%A'), 'example.com \u00b7 %E0%A4%A');
  assert.equal(name('nope'), '');
});

test('a long default name is cut at 28 characters', () => {
  const made = TaskLink.defaultName(`https://example.com/${'abcdefghij'.repeat(5)}`);
  assert.equal([...made].length, 28);
  assert.ok(made.endsWith('\u2026'));
  const zh = TaskLink.defaultName(`https://example.com/${ZH.repeat(10)}`);
  assert.equal([...zh].length, 28);
  assert.equal(TaskLink.defaultName('https://example.com/1234567890abc'), 'example.com \u00b7 1234567890abc', 'exactly 27 is kept');
});

test('a pasted text', () => {
  const text = `\nhttps://github.com/o/r/pull/1\r\n  https://example.com/x   ${ZH} board \n\nnot a link\nftp://x/y\nhttps://example.com/y ${'n'.repeat(70)}\n`;
  const read = TaskLink.parseLines(text);
  assert.deepEqual(read.links.map(link => [link.url, link.name.slice(0, 12), [...link.name].length]), [
    ['https://github.com/o/r/pull/1', '', 0],
    ['https://example.com/x', `${ZH} board`, 10],
    ['https://example.com/y', 'n'.repeat(12), 60],
  ]);
  assert.deepEqual(read.rejected, ['not a link', 'ftp://x/y']);
  assert.deepEqual(TaskLink.parseLines(''), { links: [], rejected: [] });
});
