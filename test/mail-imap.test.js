// The IMAP layer of the mail reader (services/mail-imap.js) against a small IMAP server of the tests (test-support/fake-imap.js) on 127.0.0.1: the real
// imapflow talks to it, so the commands are real IMAP. Covered: login and its failure (the code is never in an error), the 163 ID rule, folders with
// special-use flags, a page of messages with snippets and paging, search, reading a message (plain, HTML only, attachments, inline images) without
// setting \Seen (BODY.PEEK from a read-only folder), mark, archive and its undo (a folder with \Archive, Gmail's All Mail, no archive), stale and unknown ids, the
// limits (a long read, a large attachment, a call that is not answered), and one connection per account that is reused and then closed. Made-up addresses
// only; nothing leaves this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeImap, buildMessage } = require('../test-support/fake-imap');
const { createMailImap } = require('../services/mail-imap');
const ids = require('../lib/mail-ids');

const servers = [];
const imaps = [];
test.after(async () => { for (const imap of imaps) imap.closeAll(); await Promise.all(servers.map(server => server.close())); });

const ACCOUNT_ID = 'ma-testaaaa';
async function setup({ messages, folders, capabilities, requireId, hang, password = 'code-1', limits, uidValidity } = {}) {
  const raw = {
    plain: buildMessage({ from: 'Bob <bob@x.test>', to: 'ann@qq.test', subject: 'Hello \u4f60\u597d', text: 'Plain body \u4f60\u597d see https://a.test/x', date: 'Mon, 07 Dec 2026 09:00:00 +0000' }),
    html: buildMessage({ from: 'carol@x.test', to: 'ann@qq.test', subject: 'Only html', html: '<div>Only <i>html</i> mail</div><img src="https://t.test/p.png">', date: 'Tue, 08 Dec 2026 10:00:00 +0000' }),
    mixed: buildMessage({
      from: 'Dan <dan@x.test>', to: 'ann@qq.test', cc: 'eve@x.test', subject: 'Report', text: 'See the files', html: '<p>See <b>the</b> files</p><img src="cid:logo1"><script>alert(1)</script>', date: 'Wed, 09 Dec 2026 11:00:00 +0000',
      attachments: [{ filename: 'report.pdf', contentType: 'application/pdf', content: 'PDF-DATA-1234' }, { filename: 'logo.png', contentType: 'image/png', content: 'PNGDATA', cid: 'logo1', inline: true }],
    }),
  };
  const list = messages || [{ raw: raw.plain, date: raw.plain && 'Mon, 07 Dec 2026 09:00:00 +0000' }, { raw: raw.html, date: 'Tue, 08 Dec 2026 10:00:00 +0000' }, { raw: raw.mixed, date: 'Wed, 09 Dec 2026 11:00:00 +0000' }];
  const server = createFakeImap({
    users: { 'ann@qq.test': { password: 'code-1', folders: folders || [{ path: 'INBOX', uidValidity, messages: list }, { path: 'Archive', specialUse: '\\Archive', messages: [] }, { path: 'Trash', specialUse: '\\Trash', messages: [] }] } },
    capabilities, requireId, hang,
  });
  const { port } = await server.listen();
  servers.push(server);
  const imap = createMailImap({ limits: { callMs: 4000, idleMs: 60, ...limits } });
  imaps.push(imap);
  const account = { id: ACCOUNT_ID, address: 'ann@qq.test', password, preset: 'custom', host: '127.0.0.1', port, security: 'none' };
  return { server, imap, account, raw, idOf: (uid, folder = 'INBOX') => ids.makeId({ account: ACCOUNT_ID, folder, uidValidity: String((server.folder('ann@qq.test', folder) || {}).uidValidity || 1000), uid }) };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const drain = async stream => { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return Buffer.concat(chunks); };

test('a login that works is tested; a wrong code says so with the preset hint and never shows the code', async () => {
  const { imap, account, server } = await setup();
  const result = await imap.test(account);
  assert.deepEqual(result, { folders: 3, messages: 3 });
  // The preset's own server cannot be reached here: a custom account points at the fake server, with a wrong code.
  await assert.rejects(imap.test({ ...account, password: 'wrong-code-9' }), error => {
    assert.equal(error.code, 'MAIL_AUTH_FAILED');
    assert.equal(error.statusCode, 424, 'not 401: that would sign the page out');
    assert.equal(JSON.stringify({ message: error.message, extra: error.extra, stack: error.stack }).includes('wrong-code-9'), false, 'the code is not in the error');
    return true;
  });
  assert.equal(server.logins.bad, 1);
});

test('the hint of the provider is part of a refused login', async () => {
  const { imap, account } = await setup();
  await assert.rejects(imap.test({ ...account, password: 'nope' }), error => /refused the login/.test(error.message) && error.code === 'MAIL_AUTH_FAILED');
});

test('an unreachable server is MAIL_UNREACHABLE, and so is one that does not answer in time', async () => {
  const { imap, account } = await setup({ hang: 'EXAMINE', limits: { callMs: 400 } });
  await assert.rejects(imap.messages(account, {}), { code: 'MAIL_UNREACHABLE', statusCode: 504 }, 'the time limit of one call');
  await assert.rejects(imap.test({ ...account, port: 1 }), { code: 'MAIL_UNREACHABLE' });
  assert.equal(imap.openConnections(), 0, 'a call that timed out leaves no connection');
});

test('the ID command is sent with the client name, so a 163 style server that wants it opens the folder', async () => {
  const { imap, account, server } = await setup({ requireId: true });
  const page = await imap.messages(account, {});
  assert.equal(page.messages.length, 3);
  assert.equal(server.ids[0].name, 'T-Agent');
  assert.equal(server.ids[0].vendor, 'T-Agent');
  assert.ok(server.commands.indexOf('ID ("name" "T-Agent" "version" "1.0" "vendor" "T-Agent" "support-url" "https://github.com/postalsys/imapflow/issues")') < server.commands.findIndex(line => /^EXAMINE|^SELECT/.test(line)), 'ID goes before the folder is opened');
});

test('folders: special use, the inbox first, the counts of the inbox', async () => {
  const { imap, account } = await setup();
  const folders = await imap.folders(account);
  assert.deepEqual(folders.map(folder => [folder.path, folder.kind]), [['INBOX', 'inbox'], ['Archive', 'archive'], ['Trash', 'trash']]);
  assert.equal(folders[0].messages, 3);
  assert.equal(folders[0].unseen, 3);
});

test('a page of messages: newest first, sender, snippet, unread, attachments; paging by uid', async () => {
  const { imap, account, idOf } = await setup();
  const page = await imap.messages(account, { limit: 2 });
  assert.deepEqual(page.messages.map(message => message.subject), ['Report', 'Only html']);
  assert.equal(page.nextBeforeUid, 2, 'more below uid 2');
  const [report, html] = page.messages;
  assert.equal(report.id, idOf(3));
  assert.deepEqual(report.from, { name: 'Dan', address: 'dan@x.test' });
  assert.equal(report.unread, true);
  assert.equal(report.hasAttachments, true, 'the inline logo does not count, the pdf does');
  assert.equal(report.snippet, 'See the files');
  assert.equal(html.hasAttachments, false);
  assert.equal(html.snippet, 'Only html mail');
  assert.equal(report.date, '2026-12-09T11:00:00.000Z');
  const next = await imap.messages(account, { limit: 2, beforeUid: page.nextBeforeUid });
  assert.deepEqual(next.messages.map(message => message.subject), ['Hello \u4f60\u597d']);
  assert.equal(next.messages[0].snippet, 'Plain body \u4f60\u597d see https://a.test/x');
  assert.equal(next.nextBeforeUid, 0);
});

test('search: text, sender, subject, dates and unread, even with Chinese text', async () => {
  const { imap, account, server } = await setup();
  const subjects = async query => (await imap.messages(account, { query })).messages.map(message => message.subject);
  assert.deepEqual(await subjects({ text: 'only' }), ['Only html']);
  assert.deepEqual(await subjects({ from: 'dan' }), ['Report']);
  assert.deepEqual(await subjects({ subject: 'Hello' }), ['Hello \u4f60\u597d']);
  assert.deepEqual(await subjects({ subject: '\u4f60\u597d' }), ['Hello \u4f60\u597d']);
  assert.deepEqual(await subjects({ since: '2026-12-08' }), ['Report', 'Only html']);
  assert.deepEqual(await subjects({ before: '2026-12-08' }), ['Hello \u4f60\u597d']);
  assert.deepEqual(await subjects({ text: 'nothing like this' }), []);
  server.folder('ann@qq.test', 'INBOX').messages[1].flags.add('\\Seen');
  assert.deepEqual(await subjects({ unread: true }), ['Report', 'Hello \u4f60\u597d']);
  await assert.rejects(imap.messages(account, { query: { since: 'yesterday' } }), { code: 'MAIL_INVALID' });
  await assert.rejects(imap.messages(account, { folder: 'No/Such' }), { code: 'MAIL_NOT_FOUND' });
});

test('reading a message: text, cleaned HTML, attachments, inline images; and it is never marked read', async () => {
  const { imap, account, server, idOf } = await setup();
  const message = await imap.message(account, idOf(3));
  assert.equal(message.subject, 'Report');
  assert.deepEqual(message.cc, [{ name: '', address: 'eve@x.test' }]);
  assert.equal(message.text.trim(), 'See the files');
  assert.match(message.html, /<p>See <b>the<\/b> files<\/p>/);
  assert.match(message.html, /<img src="data:image\/png;base64,UE5HREFUQQ==" referrerpolicy="no-referrer">/, 'the cid image is inlined as a data URL');
  assert.equal(message.html.includes('<script'), false);
  assert.equal(message.remoteImages, 0);
  assert.deepEqual(message.attachments.map(item => [item.index, item.filename, item.contentType, item.size, item.inline]), [[1, 'report.pdf', 'application/pdf', 15, false], [2, 'logo.png', 'image/png', 9, true]]);
  assert.equal(message.unread, true);
  // The peek rule: still unread on the server, and no command could have set \Seen.
  assert.deepEqual(server.flagsOf('ann@qq.test', 'INBOX', 3), []);
  await imap.message(account, idOf(1));
  await imap.message(account, idOf(2));
  const fetches = server.commands.filter(line => line.startsWith('UID FETCH'));
  assert.ok(fetches.some(line => line.includes('BODY.PEEK[]')), 'the source is fetched with PEEK');
  assert.ok(fetches.every(line => !/BODY\[/.test(line)), `no fetch without PEEK: ${fetches.join(' | ')}`);
  assert.ok(server.commands.some(line => line === 'EXAMINE INBOX'), 'the folder is opened read-only');
  assert.equal(server.commands.some(line => /^SELECT /.test(line)), false, 'a read never opens a folder for writing');
  for (const uid of [1, 2, 3]) assert.deepEqual(server.flagsOf('ann@qq.test', 'INBOX', uid), []);
});

test('an HTML-only message has its text made from the HTML, and its remote images are counted', async () => {
  const { imap, account, idOf } = await setup();
  const message = await imap.message(account, idOf(2));
  assert.match(message.text, /Only html mail/);
  assert.equal(message.remoteImages, 1);
  assert.match(message.html, /<img src="https:\/\/t\.test\/p\.png"/);
});

test('an attachment is streamed by number or by name; a missing one and a too large one are refused', async () => {
  const { imap, account, idOf } = await setup({ limits: { attachmentBytes: 1000 } });
  const seen = [];
  const sink = async file => { seen.push({ filename: file.filename, contentType: file.contentType, size: file.size, data: (await drain(file.stream)).toString() }); return 'done'; };
  assert.equal(await imap.attachment(account, idOf(3), '1', sink), 'done');
  await imap.attachment(account, idOf(3), 'REPORT.pdf', sink);
  assert.deepEqual(seen, [
    { filename: 'report.pdf', contentType: 'application/pdf', size: 15, data: 'PDF-DATA-1234' },
    { filename: 'report.pdf', contentType: 'application/pdf', size: 15, data: 'PDF-DATA-1234' },
  ]);
  await assert.rejects(imap.attachment(account, idOf(3), 'nope.zip', sink), { code: 'MAIL_NOT_FOUND', message: /no attachment "nope\.zip"/ });
  await assert.rejects(imap.attachment(account, idOf(3), '9', sink), { code: 'MAIL_NOT_FOUND' });
  const big = await setup({ limits: { attachmentBytes: 5 } });
  await assert.rejects(big.imap.attachment(big.account, big.idOf(3), '1', sink), { code: 'MAIL_ATTACHMENT_TOO_LARGE', statusCode: 413 });
});

test('a long message is read up to the limit and says so', async () => {
  const { imap, account, idOf } = await setup({ limits: { textBytes: 300 } });
  const message = await imap.message(account, idOf(3));
  assert.equal(message.truncated, true);
});

test('mark read and unread change only \\Seen, and an unknown message is not found', async () => {
  const { imap, account, server, idOf } = await setup();
  assert.deepEqual(await imap.setSeen(account, idOf(1), true), { id: idOf(1), unread: false });
  assert.deepEqual(server.flagsOf('ann@qq.test', 'INBOX', 1), ['\\Seen']);
  assert.deepEqual(await imap.setSeen(account, idOf(1), false), { id: idOf(1), unread: true });
  assert.deepEqual(server.flagsOf('ann@qq.test', 'INBOX', 1), []);
  await assert.rejects(imap.setSeen(account, idOf(99), true), { code: 'MAIL_NOT_FOUND', statusCode: 404 });
  assert.ok(server.commands.some(line => line === 'SELECT INBOX'), 'a write opens the folder for writing');
});

test('an id from before the folder was rebuilt is stale, not another message', async () => {
  const { imap, account, server, idOf } = await setup({ uidValidity: 1000 });
  const old = idOf(1);
  server.folder('ann@qq.test', 'INBOX').uidValidity = 2000;
  await assert.rejects(imap.message(account, old), { code: 'MAIL_STALE_ID', statusCode: 409 });
  await assert.rejects(imap.setSeen(account, old, true), { code: 'MAIL_STALE_ID' });
  await assert.rejects(imap.archive(account, old), { code: 'MAIL_STALE_ID' });
  await assert.rejects(imap.message(account, 'not-an-id'), { code: 'MAIL_INVALID_ID', statusCode: 400 });
});

test('archive moves the message to the archive folder and gives its new id; the undo moves it back; nothing is deleted', async () => {
  const { imap, account, server, idOf } = await setup();
  const done = await imap.archive(account, idOf(2));
  assert.equal(done.folder, 'Archive');
  assert.equal(done.archived, true);
  assert.deepEqual(ids.parseId(done.id), { account: ACCOUNT_ID, folder: 'Archive', uidValidity: '1000', uid: 1 });
  assert.deepEqual(server.messagesOf('ann@qq.test', 'INBOX').map(item => item.uid), [1, 3]);
  assert.equal(server.messagesOf('ann@qq.test', 'Archive').length, 1);
  assert.equal(server.messagesOf('ann@qq.test', 'Trash').length, 0);
  const back = await imap.move(account, done.id, 'INBOX');
  assert.equal(back.folder, 'INBOX');
  assert.equal(back.archived, false);
  assert.equal(server.messagesOf('ann@qq.test', 'Archive').length, 0);
  assert.equal(server.messagesOf('ann@qq.test', 'INBOX').length, 3, 'the message is in the inbox again');
  assert.equal((await imap.message(account, back.id)).subject, 'Only html');
  await assert.rejects(imap.archive(account, (await imap.archive(account, idOf(1))).id), { code: 'MAIL_ALREADY_ARCHIVED' });
  await assert.rejects(imap.move(account, idOf(3), 'Trash'), { code: 'MAIL_INVALID', message: /trash/ }, 'never to the trash or the junk folder');
  await assert.rejects(imap.move(account, idOf(3), 'No/Such'), { code: 'MAIL_NOT_FOUND' });
});

test('Gmail archives to All Mail (the message leaves the inbox) when the server has X-GM-EXT-1 and no archive folder', async () => {
  const gmail = await setup({
    capabilities: ['X-GM-EXT-1'],
    folders: [{ path: 'INBOX', messages: [{ raw: buildMessage({ from: 'a@x.test', to: 'ann@qq.test', subject: 'G1', text: 'one' }) }] }, { path: '[Gmail]/All Mail', specialUse: '\\All', messages: [] }, { path: '[Gmail]/Trash', specialUse: '\\Trash', messages: [] }],
  });
  const done = await gmail.imap.archive(gmail.account, gmail.idOf(1));
  assert.equal(done.folder, '[Gmail]/All Mail');
  assert.equal(gmail.server.messagesOf('ann@qq.test', 'INBOX').length, 0);
  assert.equal(gmail.server.messagesOf('ann@qq.test', '[Gmail]/All Mail').length, 1);
  assert.equal(gmail.server.messagesOf('ann@qq.test', '[Gmail]/Trash').length, 0);
});

test('a mailbox with no archive folder says so and creates nothing', async () => {
  const none = await setup({ folders: [{ path: 'INBOX', messages: [{ raw: buildMessage({ from: 'a@x.test', to: 'ann@qq.test', subject: 'N1', text: 'one' }) }] }, { path: 'Sent', specialUse: '\\Sent', messages: [] }] });
  await assert.rejects(none.imap.archive(none.account, none.idOf(1)), error => error.code === 'MAIL_NO_ARCHIVE' && error.statusCode === 409 && /does not create folders/.test(error.message));
  assert.equal(none.server.commands.some(line => /^CREATE/.test(line)), false);
  assert.equal(none.server.messagesOf('ann@qq.test', 'INBOX').length, 1);
});

test('one connection per account: calls run one after another on it, it is reused, and it closes when idle', async () => {
  const { imap, account, server, idOf } = await setup({ limits: { idleMs: 150 } });
  await Promise.all([imap.messages(account, {}), imap.message(account, idOf(1)), imap.folders(account), imap.setSeen(account, idOf(2), true)]);
  assert.equal(server.logins.good, 1, 'four calls, one login');
  assert.equal(server.openSockets(), 1);
  assert.equal(imap.openConnections(), 1);
  await imap.messages(account, {});
  assert.equal(server.logins.good, 1, 'reused');
  await sleep(500);
  assert.equal(imap.openConnections(), 0, 'closed after the idle time');
  await imap.messages(account, {});
  assert.equal(server.logins.good, 2, 'a new connection when it is needed again');
});

test('a changed code is a new connection, and a dropped account closes its own', async () => {
  const { imap, account, server } = await setup({ limits: { idleMs: 5000 } });
  await imap.messages(account, {});
  server.setPassword('ann@qq.test', 'code-2');
  await assert.rejects(imap.messages(account, {}).then(() => imap.messages({ ...account, password: 'old' }, {})), { code: 'MAIL_AUTH_FAILED' });
  await imap.messages({ ...account, password: 'code-2' }, {});
  imap.dropAccount(ACCOUNT_ID);
  assert.equal(imap.openConnections(), 0);
});

test('the unread count comes with the first page only, and a search does not change it', async () => {
  const { imap, account, server } = await setup();
  server.folder('ann@qq.test', 'INBOX').messages[0].flags.add('\\Seen');
  assert.equal((await imap.messages(account, { limit: 1 })).unread, 2);
  assert.equal((await imap.messages(account, { query: { text: 'only' } })).unread, 2);
  assert.equal((await imap.messages(account, { query: { unread: true } })).unread, 2);
  assert.equal((await imap.messages(account, { limit: 1, beforeUid: 3 })).unread, undefined);
});

test('mark all as read marks the newest unread messages of a search up to the cap, and Undo marks exactly those unread', async () => {
  const { imap, account, server, idOf } = await setup();
  server.folder('ann@qq.test', 'INBOX').messages[0].flags.add('\\Seen');
  const capped = await imap.markAllRead(account, { max: 1 });
  assert.deepEqual(capped, { ids: [idOf(3)], total: 2 });
  assert.deepEqual(await imap.markAllRead(account, { query: { text: 'nothing like this' }, max: 500 }), { ids: [], total: 0 });
  const rest = await imap.markAllRead(account, { query: { text: 'only' }, max: 500 });
  assert.deepEqual(rest, { ids: [idOf(2)], total: 1 });
  const back = await imap.setSeenMany(account, [idOf(3), idOf(2), idOf(99)], false);
  assert.deepEqual(back.ids, [idOf(3), idOf(2)], 'a message that is gone is left out');
  assert.deepEqual(server.flagsOf('ann@qq.test', 'INBOX', 3), []);
  assert.deepEqual(server.flagsOf('ann@qq.test', 'INBOX', 1), ['\\Seen'], 'one read before stays read');
});

test('a preview of an HTML message that starts with a lot of style code is read further', async () => {
  const style = `<style>${'.a { color: red; } '.repeat(400)}</style>`;
  const raw = buildMessage({ from: 'x@x.test', to: 'ann@qq.test', subject: 'Styled', html: `<html><head>${style}</head><body><p>The real words</p></body></html>`, date: 'Mon, 07 Dec 2026 09:00:00 +0000' });
  const { imap, account } = await setup({ messages: [{ raw }] });
  assert.equal((await imap.messages(account, {})).messages[0].snippet, 'The real words');
});
