// The translation must have control characters stripped and be collapsed into one line before entering the terminal, otherwise a translation result could inject key sequences or submit early.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/js/terminal-translate.js'), 'utf8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(`${source}\nglobalThis.T = TerminalTranslate;`, context);

test('sanitize strips escape sequences and control characters', () => {
  assert.equal(context.T.sanitize('fix \u001b[31mthe\u001b[0m bug'), 'fix [31mthe [0m bug');
  assert.equal(context.T.sanitize('a\u0007b\u0000c\u007fd'), 'a b c d');
  assert.equal(context.T.sanitize('line one\r\nline two line three'), 'line one line two line three');
  assert.equal(context.T.sanitize('  keep   spaces  tidy '), 'keep spaces tidy');
  assert.equal(context.T.sanitize('\u001b\u001b'), '');
});

// ── The session context of translate-and-send ──
const plain = value => JSON.parse(JSON.stringify(value)); // objects made inside the vm context have another prototype
// A buffer like xterm's: `rows` are { text, wrapped } from the top; getLine / translateToString(trimRight) / isWrapped / length.
const fakeBuffer = rows => ({
  length: rows.length,
  getLine: y => (rows[y] === undefined ? undefined : {
    isWrapped: Boolean(rows[y].wrapped),
    translateToString: trim => (trim ? rows[y].text.replace(/\s+$/, '') : rows[y].text),
  }),
});
const rowsOf = (...lines) => lines.map(line => (typeof line === 'string' ? { text: line } : line));

test('context: the tail of the terminal as plain text, soft-wrapped rows joined, trailing blank rows dropped', () => {
  const buffer = fakeBuffer(rowsOf('$ ls', 'a long line that wraps ', { text: 'onto the next row', wrapped: true }, 'done', '', '   ', ''));
  assert.deepEqual(plain(context.T.context(buffer, 'Task')), { title: 'Task', recent: '$ ls\na long line that wraps onto the next row\ndone' });
});

test('context: at most 2,000 characters, the end kept, whole lines', () => {
  const rows = rowsOf(...Array.from({ length: 400 }, (_, i) => `line number ${i} of the log`));
  const { recent } = context.T.context(fakeBuffer(rows), '');
  assert.ok(recent.length <= 2000);
  assert.ok(recent.endsWith('line number 399 of the log'));
  assert.ok(recent.length > 1900, 'the budget is used');
  assert.equal(context.T.context(fakeBuffer(rowsOf('x'.repeat(5000))), '').recent.length, 2000, 'one huge line is cut to the limit');
});

test('context: lines that look like secrets are dropped, ordinary lines stay', () => {
  const secrets = [
    'export ANTHROPIC_API_KEY=abcd1234efgh', 'password: hunter2hunter2', 'Authorization: Bearer abcdefgh12345678', 'token = "xyz-123-456"',
    'key sk-live-ABCDEFGHIJKLMNOPQRSTUVWX1234', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', '-----BEGIN RSA PRIVATE KEY-----',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc', 'blob Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A',
  ];
  for (const line of secrets) assert.equal(context.T.looksSecret(line), true, line);
  const plain = ['npm test', 'Error: window is not defined', 'edit test/h5-settings-tabs-browser-script.cjs now', 'git status --short', 'passed: 12 tests', 'The token budget is large'];
  for (const line of plain) assert.equal(context.T.looksSecret(line), false, line);
  const { recent } = context.T.context(fakeBuffer(rowsOf('before', secrets[0], 'middle', secrets[2], 'after')), '');
  assert.equal(recent, 'before\nmiddle\nafter');
});

test('context: nothing to send gives null; a title is one trimmed line; a missing or broken buffer is no error', () => {
  assert.equal(context.T.context(fakeBuffer(rowsOf('', ' ')), ''), null);
  assert.deepEqual(plain(context.T.context(fakeBuffer(rowsOf('')), '  My\n task  ')), { title: 'My task', recent: '' });
  assert.deepEqual(plain(context.T.context(undefined, 'T')), { title: 'T', recent: '' });
  assert.equal(context.T.context({ length: 1, getLine() { throw new Error('boom'); } }, ''), null);
  assert.equal(context.T.context(undefined, 5), null, 'a title that is not text is none');
});

test('hasChinese finds a CJK ideograph anywhere in the text', () => {
  assert.equal(context.T.hasChinese('Fix this window'), false);
  assert.equal(context.T.hasChinese(''), false);
  assert.equal(context.T.hasChinese(`Fix this window ${String.fromCodePoint(0x73b0, 0x5728)}`), true);
  assert.equal(context.T.hasChinese(String.fromCodePoint(0x4fee, 0x590d)), true);
  assert.equal(context.T.hasChinese('café — naïve 100%'), false);
  assert.equal(context.T.hasChinese(null), false);
});
