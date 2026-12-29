// The pure helpers of the Mail page (scripts/h5-shell/mail-model.mjs; "The inbox page" in docs/design/mail.md): the message id of a link, the search words, the
// list query, the time of a row, sizes, and the list edits.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'mail-model.mjs')).href);

test('a message id of a link is checked; ?mail=1 is the list', async () => {
  const { isMailId, targetOf } = await load();
  const id = 'ma-abcd1234.SU5CT1g.1000.55';
  assert.equal(isMailId(id), true);
  assert.deepEqual(targetOf(id), { id });
  for (const bad of ['1', '', 'ma-abcd1234', 'ma-ABCD1234.SU5CT1g.1.2', 'x.y.1.2', 'ma-abcd1234.SU5CT1g.1.x', undefined, null, 5]) { assert.equal(isMailId(bad), false, String(bad)); assert.deepEqual(targetOf(bad), {}); }
});

test('the search words: from:, to:, subject:, since:, before:, is:unread, quotes, and what is not a word stays text', async () => {
  const { parseSearch } = await load();
  assert.deepEqual(parseSearch(''), {});
  assert.deepEqual(parseSearch('invoice'), { q: 'invoice' });
  assert.deepEqual(parseSearch('from:bob subject:"May invoice" since:2026-11-01 before:2026-12-01 is:unread'), { from: 'bob', subject: 'May invoice', since: '2026-11-01', before: '2026-12-01', unread: true });
  assert.deepEqual(parseSearch('to:ann@x.test pay soon'), { to: 'ann@x.test', q: 'pay soon' });
  assert.deepEqual(parseSearch('"exact phrase" more'), { q: 'exact phrase more' });
  assert.deepEqual(parseSearch('since:yesterday'), { q: 'since:yesterday' }, 'a date that is not a date is text');
  assert.deepEqual(parseSearch('color:red'), { q: 'color:red' }, 'an unknown word is text');
  assert.deepEqual(parseSearch('from:a from:b'), { from: 'a', q: 'from:b' }, 'the second of a kind is text');
  assert.deepEqual(parseSearch('\u4f60\u597d from:\u738b'), { from: '\u738b', q: '\u4f60\u597d' });
});

test('the list query: the filters and the cursor; a folder only with an account', async () => {
  const { listQuery } = await load();
  assert.equal(listQuery({}), 'limit=30');
  assert.equal(listQuery({ account: 'ma-aaaaaaa1', folder: 'Archive', unread: true, search: 'from:bob invoice', cursor: 'abc', limit: 10 }), 'account=ma-aaaaaaa1&folder=Archive&unread=1&q=invoice&from=bob&cursor=abc&limit=10');
  assert.equal(listQuery({ folder: 'Archive' }), 'limit=30', 'a folder belongs to an account');
  assert.equal(listQuery({ search: 'is:unread' }), 'unread=1&limit=30');
});

test('the time of a row, the size of an attachment and the names of people', async () => {
  const { timeLabel, fullTime, sizeText, senderOf, personText } = await load();
  const now = new Date('2026-12-11T12:00:00');
  assert.equal(timeLabel('2026-12-11T09:05:00', now, 'en-US'), '09:05 AM');
  assert.equal(timeLabel('2026-12-01T09:05:00', now, 'en-US'), 'Dec 1');
  assert.equal(timeLabel('2025-11-01T09:05:00', now, 'en-US'), 'Nov 1, 2025');
  assert.equal(timeLabel('', now), '');
  assert.equal(timeLabel('nonsense', now), '');
  assert.match(fullTime('2026-12-10T09:30:00.000Z', 'en-US'), /Dec 10, 2026/);
  assert.equal(fullTime(''), '');
  assert.deepEqual([0, 900, 2048, 20480, 5 * 1024 * 1024].map(sizeText), ['0 B', '900 B', '2 KB', '20 KB', '5.0 MB']);
  assert.equal(senderOf({ name: 'Dan', address: 'dan@x.test' }), 'Dan');
  assert.equal(senderOf({ name: '', address: 'dan@x.test' }), 'dan@x.test');
  assert.equal(senderOf(null), '');
  assert.equal(personText({ name: 'Dan', address: 'dan@x.test' }), 'Dan <dan@x.test>');
  assert.equal(personText({ name: '', address: 'dan@x.test' }), 'dan@x.test');
  assert.equal(personText({ name: 'dan@x.test', address: 'dan@x.test' }), 'dan@x.test');
});

test('the list edits: a page appended without repeats, a message removed or marked, the neighbour that takes its place', async () => {
  const { appendPage, withoutMessage, withUnread, neighbour, folderChoices } = await load();
  const list = [{ id: 'a', unread: true }, { id: 'b', unread: true }, { id: 'c', unread: false }];
  assert.deepEqual(appendPage(list, [{ id: 'c' }, { id: 'd' }]).map(item => item.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(withoutMessage(list, 'b').map(item => item.id), ['a', 'c']);
  assert.equal(withUnread(list, 'c', true)[2].unread, true);
  assert.equal(withUnread(list, 'zz', true).length, 3);
  assert.deepEqual(withUnread(list, ['a', 'c'], false).map(item => Boolean(item.unread)).filter(Boolean).length <= 1, true);
  assert.equal(neighbour(list, 'a'), 'b', 'the next one');
  assert.equal(neighbour(list, 'c'), 'b', 'the last one: the one before');
  assert.equal(neighbour([{ id: 'only' }], 'only'), null);
  assert.equal(neighbour(list, 'nope'), null);
  assert.deepEqual(folderChoices([{ path: 'INBOX', kind: 'inbox' }, { path: 'Work/2026', name: '2026' }, null].filter(Boolean)), [{ path: 'INBOX', name: 'INBOX', kind: 'inbox' }, { path: 'Work/2026', name: '2026', kind: 'folder' }]);
  assert.deepEqual(folderChoices(undefined), []);
});

test('date headings, the body of "Mark all as read" and the rows kept in the Unread view', async () => {
  const { dateGroup, markAllBody, withKept } = await load();
  const now = new Date(2026, 11, 29, 12, 0);
  assert.equal(dateGroup(new Date(2026, 11, 29, 0, 0).toISOString(), now), 'today');
  assert.equal(dateGroup(new Date(2026, 11, 28, 23, 59).toISOString(), now), 'yesterday');
  assert.equal(dateGroup(new Date(2026, 11, 28, 0, 0).toISOString(), now), 'yesterday');
  assert.equal(dateGroup(new Date(2026, 11, 27, 23, 59).toISOString(), now), 'earlier');
  assert.equal(dateGroup('', now), 'earlier');
  assert.deepEqual(markAllBody({ account: 'ma-aaaaaaa1', folder: 'Work', search: 'from:bob hi' }), { account: 'ma-aaaaaaa1', folder: 'Work', from: 'bob', q: 'hi' });
  assert.deepEqual(markAllBody(), {});
  const page = [{ id: 'b', date: '2026-12-09' }];
  assert.deepEqual(withKept(page, [{ id: 'a', date: '2026-12-10' }, { id: 'b', date: '2026-12-09' }]).map(item => item.id), ['a', 'b']);
  assert.equal(withKept(page, []), page);
});
