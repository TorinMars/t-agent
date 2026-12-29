// The accounts and the merged reading of the mail reader (services/mail.js) on a database in memory and fake IMAP servers on 127.0.0.1: an account is stored
// only after its login worked, sealed as a whole (the code never in the row, an answer, an error or a log line), edited, removed, the switch, the merge of
// several accounts in one list with a cursor that loses and repeats nothing, an account that fails beside one that works, and the hand-over of accounts to the
// main engine. Made-up addresses only.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createFakeImap, buildMessage } = require('../test-support/fake-imap');
const { createMail, KEY } = require('../services/mail');
const { createMailImap } = require('../services/mail-imap');

const SECRET = 'mail-service-test-secret-mail-service-test';
const servers = [];
const imaps = [];
test.after(async () => { for (const imap of imaps) imap.closeAll(); await Promise.all(servers.map(server => server.close())); });

async function fakeServer(address, password, subjects) {
  const messages = subjects.map(([subject, date]) => ({ raw: buildMessage({ from: `Sender <s@${address.split('@')[1]}>`, to: address, subject, text: `body of ${subject}`, date }), date }));
  const server = createFakeImap({ users: { [address]: { password, folders: [{ path: 'INBOX', messages }, { path: 'Archive', specialUse: '\\Archive', messages: [] }] } } });
  const { port } = await server.listen();
  servers.push(server);
  return { server, port };
}
function newService({ imap } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const real = imap || createMailImap({ limits: { callMs: 3000, idleMs: 100 } });
  imaps.push(real);
  let n = 0;
  const service = createMail({ db, sessionSecret: SECRET, imap: real, makeId: () => `ma-test${String(++n).padStart(4, '0')}` });
  return { db, service, imap: real };
}
const fields = (address, password, port, extra = {}) => ({ preset: 'custom', address, password, host: '127.0.0.1', port, security: 'none', ...extra });

// Everything written to the console while a block runs.
async function spying(block) {
  const lines = [];
  const originals = {};
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) { originals[name] = console[name]; console[name] = (...args) => { lines.push(args.map(String).join(' ')); }; }
  try { await block(); } finally { Object.assign(console, originals); }
  return lines.join('\n');
}

test('an account is stored only after its login worked, sealed, and no answer shows the code', async () => {
  const { port } = await fakeServer('ann@qq.test', 'code-ann-1', [['One', 'Mon, 07 Dec 2026 09:00:00 +0000']]);
  const { db, service } = newService();
  const logs = await spying(async () => {
    await assert.rejects(service.addAccount(fields('ann@qq.test', 'wrong-code-zz', port)), error => {
      assert.equal(error.code, 'MAIL_AUTH_FAILED');
      assert.equal(JSON.stringify({ m: error.message, e: error.extra }).includes('wrong-code-zz'), false);
      return true;
    });
    assert.deepEqual(service.status().accounts, [], 'a failed login stores nothing');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 0);
    const added = await service.addAccount(fields('ann@qq.test', 'code-ann-1', port, { label: 'Ann QQ' }));
    assert.deepEqual(added.test, { folders: 2, messages: 1 });
    assert.equal(added.account.password.set, true);
    assert.equal(added.account.label, 'Ann QQ');
    assert.match(added.account.id, /^ma-test000\d$/);
    assert.equal(JSON.stringify(added).includes('code-ann-1'), false);
    assert.equal(JSON.stringify(service.status()).includes('code-ann-1'), false);
    assert.equal(JSON.stringify(service.presetList()).includes('code-ann-1'), false);
    await service.messages({});
    await assert.rejects(service.message(`${added.account.id}.SU5CT1g.1000.999`), { code: 'MAIL_NOT_FOUND' });
  });
  assert.equal(logs.includes('code-ann-1'), false, 'the code is never logged');
  assert.equal(logs.includes('wrong-code-zz'), false);
  const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
  assert.ok(row, 'one row holds the accounts');
  assert.equal(KEY, 'mail_accounts_v1');
  for (const plain of ['code-ann-1', 'ann@qq.test', '127.0.0.1']) assert.equal(row.value.includes(plain), false, `${plain} is sealed`);
  assert.match(row.value, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'iv.tag.data of lib/token-crypto.js');
  // A service with another secret cannot read it: an empty state, not a crash.
  const other = createMail({ db, sessionSecret: 'another-secret-another-secret-0000', imap: newService().imap });
  assert.deepEqual(other.status().accounts, []);
});

test('the same mailbox twice, an unusable combination and the limit of accounts are refused', async () => {
  const { port } = await fakeServer('ann@qq.test', 'code-1', []);
  const { service } = newService();
  await service.addAccount(fields('ann@qq.test', 'code-1', port));
  await assert.rejects(service.addAccount(fields('ANN@qq.test', 'code-1', port)), { code: 'MAIL_ACCOUNT_EXISTS', statusCode: 409 });
  await assert.rejects(service.addAccount({ preset: 'custom', address: 'x@y.test', password: 'p', host: 'mail.y.test', security: 'none' }), { code: 'MAIL_INVALID', message: /unencrypted/ });
  await assert.rejects(service.addAccount({ preset: 'outlook', address: 'x@outlook.com', password: 'p' }), { code: 'MAIL_INVALID', message: /OAuth/ });
  const stub = { test: async () => ({ folders: 1, messages: 0 }), dropAccount() {}, closeAll() {} };
  const many = newService({ imap: stub }).service;
  for (let i = 1; i <= 10; i += 1) await many.addAccount(fields(`u${i}@x.test`, 'p', 1143));
  await assert.rejects(many.addAccount(fields('u11@x.test', 'p', 1143)), { code: 'MAIL_LIMIT', statusCode: 409 });
});

test('an account is edited (a new code is tried first) and removed; the switch turns everything off and back', async () => {
  const { server, port } = await fakeServer('ann@qq.test', 'code-1', [['One', 'Mon, 07 Dec 2026 09:00:00 +0000']]);
  const { service } = newService();
  const { account } = await service.addAccount(fields('ann@qq.test', 'code-1', port));
  assert.equal((await service.updateAccount(account.id, { label: 'Home' })).account.label, 'Home');
  server.setPassword('ann@qq.test', 'code-2');
  await assert.rejects(service.messages({}), { code: 'MAIL_AUTH_FAILED' }, 'the code changed on the server');
  await assert.rejects(service.updateAccount(account.id, { password: 'still-wrong' }), { code: 'MAIL_AUTH_FAILED' });
  await service.updateAccount(account.id, { password: 'code-2' });
  assert.equal((await service.messages({})).messages.length, 1);
  await assert.rejects(service.updateAccount(account.id, { address: 'other@qq.test' }), { code: 'MAIL_INVALID' });
  await assert.rejects(service.updateAccount('ma-nothere1', { label: 'x' }), { code: 'MAIL_ACCOUNT_NOT_FOUND', statusCode: 404 });
  assert.equal(service.setEnabled(false), false);
  assert.equal(service.status().enabled, false);
  await assert.rejects(service.messages({}), { code: 'MAIL_DISABLED', statusCode: 403 });
  await assert.rejects(service.addAccount(fields('b@qq.test', 'p', port)), { code: 'MAIL_DISABLED' });
  assert.equal(service.status().accounts.length, 1, 'the accounts stay while it is off');
  service.setEnabled(true);
  assert.equal((await service.messages({})).messages.length, 1);
  assert.throws(() => service.setEnabled('yes'), { code: 'MAIL_INVALID' });
  service.removeAccount(account.id);
  assert.deepEqual(service.status().accounts, []);
  assert.throws(() => service.removeAccount(account.id), { code: 'MAIL_ACCOUNT_NOT_FOUND' });
});

test('several accounts are one list by date; the cursor pages through them without losing or repeating a message', async () => {
  const day = n => `${['Mon, 07', 'Tue, 08', 'Wed, 09', 'Thu, 10', 'Fri, 11', 'Sat, 12'][n]} Dec 2026 10:00:00 +0000`;
  const one = await fakeServer('ann@qq.test', 'c1', [['a1', day(0)], ['a2', day(2)], ['a3', day(4)], ['a4', day(5)]]);
  const two = await fakeServer('ann@163.test', 'c2', [['b1', day(1)], ['b2', day(3)]]);
  const { service } = newService();
  const first = (await service.addAccount(fields('ann@qq.test', 'c1', one.port, { label: 'QQ' }))).account;
  const second = (await service.addAccount(fields('ann@163.test', 'c2', two.port, { label: '163' }))).account;
  assert.notEqual(first.color, second.color, 'each account gets its own colour');
  const all = await service.messages({ limit: 100 });
  assert.deepEqual(all.messages.map(message => message.subject), ['a4', 'a3', 'b2', 'a2', 'b1', 'a1']);
  assert.deepEqual(all.messages.map(message => [message.accountLabel, message.accountColor]).slice(0, 2), [['QQ', first.color], ['QQ', first.color]]);
  assert.equal(all.nextCursor, null);
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 10; page += 1) {
    const answer = await service.messages({ limit: 2, ...(cursor ? { cursor } : {}) });
    seen.push(...answer.messages.map(message => message.subject));
    cursor = answer.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(seen, ['a4', 'a3', 'b2', 'a2', 'b1', 'a1'], 'every message once, newest first');
  const justTwo = await service.messages({ account: second.id, limit: 1 });
  assert.deepEqual(justTwo.messages.map(message => message.subject), ['b2']);
  assert.deepEqual((await service.messages({ account: second.id, limit: 1, cursor: justTwo.nextCursor })).messages.map(message => message.subject), ['b1']);
  assert.deepEqual((await service.messages({ q: 'body of a', limit: 100 })).messages.map(message => message.subject), ['a4', 'a3', 'a2', 'a1']);
  assert.deepEqual((await service.messages({ unread: '1', subject: 'b', limit: 100 })).messages.map(message => message.subject), ['b2', 'b1']);
  await assert.rejects(service.messages({ account: 'ma-nothere1' }), { code: 'MAIL_ACCOUNT_NOT_FOUND' });
  await assert.rejects(service.messages({ q: 'x'.repeat(300) }), { code: 'MAIL_INVALID' });
  assert.deepEqual((await service.folders({ account: first.id })).folders.map(folder => folder.kind), ['inbox', 'archive']);
});

test('an account that fails does not blank the list of the others; all failing is an error', async () => {
  const good = await fakeServer('ann@qq.test', 'c1', [['ok1', 'Mon, 07 Dec 2026 09:00:00 +0000']]);
  const bad = await fakeServer('ann@163.test', 'c2', [['bad1', 'Tue, 08 Dec 2026 09:00:00 +0000']]);
  const { service } = newService();
  await service.addAccount(fields('ann@qq.test', 'c1', good.port, { label: 'QQ' }));
  await service.addAccount(fields('ann@163.test', 'c2', bad.port, { label: '163' }));
  bad.server.setPassword('ann@163.test', 'changed');
  const answer = await service.messages({});
  assert.deepEqual(answer.messages.map(message => message.subject), ['ok1']);
  assert.equal(answer.errors.length, 1);
  assert.deepEqual([answer.errors[0].label, answer.errors[0].code], ['163', 'MAIL_AUTH_FAILED']);
  good.server.setPassword('ann@qq.test', 'changed');
  await new Promise(resolve => setTimeout(resolve, 350)); // the connection that worked is closed when idle: the next call logs in again
  await assert.rejects(service.messages({}), error => error.code === 'MAIL_AUTH_FAILED' && Array.isArray(error.extra.errors) && error.extra.errors.length === 2);
});

test('mark, archive and the undo go through an id of the right account; a message of another account is not mixed up', async () => {
  const one = await fakeServer('ann@qq.test', 'c1', [['m1', 'Mon, 07 Dec 2026 09:00:00 +0000']]);
  const { service } = newService();
  const { account } = await service.addAccount(fields('ann@qq.test', 'c1', one.port));
  const [message] = (await service.messages({})).messages;
  assert.equal((await service.message(message.id)).unread, true);
  assert.deepEqual(await service.mark(message.id, true), { id: message.id, unread: false });
  await assert.rejects(service.mark(message.id, 'read'), { code: 'MAIL_INVALID' });
  const archived = await service.archive(message.id);
  assert.equal(archived.folder, 'Archive');
  assert.equal((await service.messages({ account: account.id, folder: 'Archive' })).messages.length, 1);
  const back = await service.unarchive(archived.id);
  assert.equal(back.folder, 'INBOX');
  assert.equal((await service.messages({})).messages.length, 1);
  await assert.rejects(service.message(message.id.replace(account.id, 'ma-test9999')), { code: 'MAIL_ACCOUNT_NOT_FOUND' });
  await assert.rejects(service.message('garbage'), { code: 'MAIL_INVALID_ID' });
});

test('accounts left on one engine are handed over: exported with their codes, imported once, released', async () => {
  const { port } = await fakeServer('ann@qq.test', 'code-1', []);
  const here = newService().service;
  await here.addAccount(fields('ann@qq.test', 'code-1', port, { label: 'Ann' }));
  const exported = here.exportAccounts();
  assert.equal(exported[0].password, 'code-1', 'the hand-over carries the code to the main engine only');
  const main = newService().service;
  assert.deepEqual(main.importAccounts(exported), [exported[0].id]);
  assert.equal(main.status().accounts[0].label, 'Ann');
  assert.deepEqual(main.importAccounts(exported), [exported[0].id], 'twice is the same account');
  assert.equal(main.status().accounts.length, 1);
  assert.deepEqual(main.importAccounts([{ id: 'bad' }, { id: 'ma-aaaaaaaa', address: 'nope', password: 'x' }]), []);
  assert.equal((await main.messages({})).errors.length, 0);
  here.releaseAccounts([exported[0].id]);
  assert.deepEqual(here.status().accounts, []);
  assert.throws(() => main.importAccounts('x'), { code: 'MAIL_INVALID' });
});

test('the unread count and mark all as read cover the chosen mailboxes, with a cap and an exact Undo', async () => {
  const one = await fakeServer('ann@qq.test', 'code-1', [['A', 'Mon, 07 Dec 2026 09:00:00 +0000'], ['B', 'Tue, 08 Dec 2026 09:00:00 +0000']]);
  const two = await fakeServer('ann@work.test', 'code-2', [['C', 'Wed, 09 Dec 2026 09:00:00 +0000']]);
  const { service } = newService();
  const first = await service.addAccount(fields('ann@qq.test', 'code-1', one.port));
  await service.addAccount(fields('ann@work.test', 'code-2', two.port));
  assert.equal((await service.messages({ limit: 1 })).unread, 3);
  const alone = await service.markAll({ account: first.account.id });
  assert.equal(alone.ids.length, 2);
  assert.equal(alone.capped, false);
  assert.equal((await service.messages({})).unread, 1);
  const all = await service.markAll({});
  assert.equal(all.ids.length, 1);
  assert.equal((await service.messages({})).unread, 0);
  const undone = await service.markMany([...alone.ids, ...all.ids], false);
  assert.equal(undone.ids.length, 3);
  assert.equal((await service.messages({})).unread, 3);
  await assert.rejects(service.markMany(['garbage'], false), { code: 'MAIL_INVALID_ID' });
  await assert.rejects(service.markMany(Array.from({ length: 501 }, () => all.ids[0]), false), { code: 'MAIL_INVALID' });
  service.setEnabled(false);
  await assert.rejects(service.markAll({}), { code: 'MAIL_DISABLED' });
});
