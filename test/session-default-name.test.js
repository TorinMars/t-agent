// The default name of a new session: "<task name> <YYYY-MM-DD>" (scripts/h5-shell/session-default-name.mjs; "The default name of a new session" in docs/design/page-task-list.md).
const test = require('node:test');
const assert = require('node:assert/strict');

let mod;
test.before(async () => { mod = await import('../scripts/h5-shell/session-default-name.mjs'); });

const day = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 30); // a local time

test('a task name and the local date', () => {
  assert.equal(mod.defaultSessionName('TAGENT DEV', day(2026, 12, 16)), 'TAGENT DEV 2026-12-16');
});

test('the month and the day are padded to two digits', () => {
  assert.equal(mod.localDate(day(2026, 1, 5)), '2026-01-05');
  assert.equal(mod.localDate(day(2026, 9, 9)), '2026-09-09');
  assert.equal(mod.defaultSessionName('Plan', day(2027, 3, 1)), 'Plan 2027-03-01');
});

test('the date is the local one, also late in the evening and just after midnight', () => {
  assert.equal(mod.localDate(day(2026, 12, 31, 23)), '2026-12-31');
  assert.equal(mod.localDate(day(2027, 1, 1, 0)), '2027-01-01');
});

test('a task with no name gives no default (no name that starts with a space)', () => {
  for (const name of ['', '   ', null, undefined, '\n\t']) assert.equal(mod.defaultSessionName(name, day(2026, 12, 16)), '');
  assert.equal(mod.sessionName('', '', day(2026, 12, 16)), '');
});

test('extra spaces and control characters in the task name collapse into single spaces', () => {
  assert.equal(mod.defaultSessionName('  Fix   the\tbug \n ', day(2026, 12, 16)), 'Fix the bug 2026-12-16');
});

test('an invalid date gives no default', () => {
  assert.equal(mod.localDate(new Date(NaN)), '');
  assert.equal(mod.defaultSessionName('Plan', new Date(NaN)), '');
});

test('a Chinese task name is kept', () => {
  assert.equal(mod.defaultSessionName('\u4efb\u52a1\u540d\u79f0', day(2026, 12, 16)), '\u4efb\u52a1\u540d\u79f0 2026-12-16');
});

test('a name the person typed is kept as typed (cleaned like the server does)', () => {
  assert.equal(mod.sessionName('My   shell', 'TAGENT DEV', day(2026, 12, 16)), 'My shell');
  assert.equal(mod.sessionName('2026-12-01 old', 'TAGENT DEV', day(2026, 12, 16)), '2026-12-01 old');
  assert.equal(mod.sessionName('   ', 'TAGENT DEV', day(2026, 12, 16)), 'TAGENT DEV 2026-12-16', 'a blank name gives the default');
  assert.equal(mod.sessionName('', 'TAGENT DEV', day(2026, 12, 16)), 'TAGENT DEV 2026-12-16');
});

test('a long task name is cut so the whole name fits the server limit and the date stays', () => {
  const long = mod.defaultSessionName('A'.repeat(60), day(2026, 12, 16));
  assert.equal(long.length, mod.MAX_TITLE);
  assert.ok(long.endsWith(' 2026-12-16'));
  const spaced = mod.defaultSessionName(`${'word '.repeat(10)}tail`, day(2026, 12, 16));
  assert.ok(spaced.length <= mod.MAX_TITLE && spaced.endsWith(' 2026-12-16') && !spaced.includes('  '), spaced);
  // 40 UTF-16 units: an emoji (two units) is never cut in half
  const emoji = mod.defaultSessionName('😀'.repeat(30), day(2026, 12, 16));
  assert.ok(emoji.length <= mod.MAX_TITLE, `${emoji.length}`);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(emoji) && !/(^|[^\ud800-\udbff])[\udc00-\udfff]/.test(emoji), 'no lone surrogate');
  assert.equal(mod.defaultSessionName('A'.repeat(29), day(2026, 12, 16)).length, 40, 'exactly fitting is not cut');
});

test('only a new terminal or agent session takes the default', () => {
  assert.equal(mod.takesDefault({}), true);
  assert.equal(mod.takesDefault({ agent: 'claude' }), true);
  assert.equal(mod.takesDefault({ agent: 'claude', backend: 'glm' }), true);
  assert.equal(mod.takesDefault({ agent: 'claude', session_id: 'abc' }), false, 'an earlier session keeps its own name');
  assert.equal(mod.takesDefault({ agent: 'claude', fork_from: 'x' }), false);
  assert.equal(mod.takesDefault({ agent: 'notebook' }), false, 'a notebook name is a file name');
});
