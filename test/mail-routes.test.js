// The HTTP side of the mail reader: the page's router (routes/mail.js, /api/mail), the relay of `tcli mail` (routes/tcli-mail.js: the terminal credential,
// this machine only, no account management), and where the accounts live (services/mail-home.js): on this engine, through the main engine with the main's
// home routes (the allow list, an offline main, an older main), and the hand-over of accounts to a main engine that appears. Real service, in-memory
// database and fake IMAP servers on 127.0.0.1; made-up addresses only.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const { createFakeImap, buildMessage } = require('../test-support/fake-imap');
const { createMail } = require('../services/mail');
const { createMailImap } = require('../services/mail-imap');
const { createMailBackend, allowsHomeRequest, FEATURE } = require('../services/mail-home');
const { createMailRouter } = require('../routes/mail');
const { createMailRelayRouter } = require('../routes/tcli-mail');

const servers = [];
const imaps = [];
const fakes = [];
test.after(async () => {
  for (const imap of imaps) imap.closeAll();
  await Promise.all(fakes.map(fake => fake.close()));
  for (const server of servers) { server.closeAllConnections(); server.close(); }
});
const listen = app => new Promise(resolve => { const server = http.createServer(app); servers.push(server); server.listen(0, '127.0.0.1', () => resolve(server)); });
const urlOf = server => `http://127.0.0.1:${server.address().port}`;
async function call(base, method, route, body, headers = {}) {
  const response = await fetch(`${base}${route}`, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers, text };
}

async function mailbox() {
  const fake = createFakeImap({
    users: { 'ann@qq.test': { password: 'code-ann', folders: [
      { path: 'INBOX', messages: [
        { raw: buildMessage({ from: 'Bob <bob@x.test>', to: 'ann@qq.test', subject: 'First', text: 'first body', date: 'Mon, 07 Dec 2026 09:00:00 +0000' }), date: 'Mon, 07 Dec 2026 09:00:00 +0000' },
        { raw: buildMessage({ from: 'Dan <dan@x.test>', to: 'ann@qq.test', subject: 'Report', text: 'see file', html: '<p>see <b>file</b></p><script>1</script>', attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', content: 'PDFBYTES' }], date: 'Tue, 08 Dec 2026 09:00:00 +0000' }), date: 'Tue, 08 Dec 2026 09:00:00 +0000' },
      ] },
      { path: 'Archive', specialUse: '\\Archive', messages: [] },
    ] } },
  });
  const { port } = await fake.listen();
  fakes.push(fake);
  return { fake, port, fields: { preset: 'custom', address: 'ann@qq.test', password: 'code-ann', host: '127.0.0.1', port, security: 'none', label: 'Ann' } };
}
function newEngine({ home = null } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
  const imap = createMailImap({ limits: { callMs: 4000, idleMs: 100 } });
  imaps.push(imap);
  const service = createMail({ db, sessionSecret: 'mail-routes-test-secret-mail-routes-test', imap });
  const backend = createMailBackend({ service, home });
  return { db, service, backend };
}
const TOKEN = 'd'.repeat(64);
// A scheduled script's grant: valid, with every scope; the mail relay still refuses it (it names no scope).
const grants = { verify: token => (token === 'good-grant' ? { grant: { id: 'g1', task_id: 12 } } : { error: 'GRANT_INVALID' }), allows: () => true };
const AUTH = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': TOKEN };

// An engine with its page, its relay and the main's home router on three little servers.
async function engine(options) {
  const parts = newEngine(options);
  const page = express();
  page.use('/api/mail', createMailRouter({ backend: parts.backend }));
  const relay = express();
  relay.use('/api/tcli', createMailRelayRouter({ db: parts.db, verifyToken: (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN, backend: parts.backend, grants }));
  relay.use((req, res) => res.status(418).json({ passed_on: true }));
  const foreign = express();
  foreign.use('/api/tcli', createMailRelayRouter({ db: parts.db, verifyToken: () => true, isLocal: () => false, backend: parts.backend }));
  foreign.use((req, res) => res.status(418).json({ passed_on: true }));
  const homeApp = express();
  homeApp.use('/mail', createMailRouter({ backend: parts.backend, trustForwarded: true }));
  const [pageServer, relayServer, foreignServer, homeServer] = await Promise.all([listen(page), listen(relay), listen(foreign), listen(homeApp)]);
  return { ...parts, page: `${urlOf(pageServer)}/api/mail`, relay: `${urlOf(relayServer)}/api/tcli/mail`, relayRoot: urlOf(relayServer), foreign: `${urlOf(foreignServer)}/api/tcli/mail`, home: urlOf(homeServer) };
}

test('the page: presets, add an account (the login is tried), list, read, search, mark, archive and the undo, an attachment', async () => {
  const { fields } = await mailbox();
  const main = await engine();
  const presets = await call(main.page, 'GET', '/presets');
  assert.deepEqual(presets.body.presets.map(item => item.id), ['qq', '163', '126', 'gmail', 'icloud', 'exmail', 'aliyun', 'custom']);
  assert.equal(presets.body.unsupported[0].id, 'outlook');
  assert.equal((await call(main.page, 'POST', '/accounts', { ...fields, password: 'bad-code-x' })).status, 424);
  const added = await call(main.page, 'POST', '/accounts', fields);
  assert.equal(added.status, 201);
  assert.deepEqual(added.body.account.password, { set: true });
  assert.equal(added.text.includes('code-ann'), false, 'an answer never holds the code');
  const status = await call(main.page, 'GET', '/status');
  assert.equal(status.body.enabled, true);
  assert.equal(status.body.accounts.length, 1);
  assert.deepEqual(status.body.where, { mode: 'none', main: null, local: true });
  assert.equal(status.text.includes('code-ann'), false);
  assert.equal((await call(main.page, 'POST', '/accounts', fields)).status, 409);
  assert.equal((await call(main.page, 'POST', '/accounts', 'not json', { 'Content-Type': 'text/plain' })).status, 400);

  const list = await call(main.page, 'GET', '/messages?limit=10');
  assert.deepEqual(list.body.messages.map(message => message.subject), ['Report', 'First']);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  const found = await call(main.page, 'GET', `/messages?q=${encodeURIComponent('first body')}&account=${added.body.account.id}`);
  assert.deepEqual(found.body.messages.map(message => message.subject), ['First']);
  assert.deepEqual((await call(main.page, 'GET', '/folders?account=' + added.body.account.id)).body.folders.map(folder => folder.path), ['INBOX', 'Archive']);
  const report = list.body.messages[0];
  const read = await call(main.page, 'GET', `/messages/${encodeURIComponent(report.id)}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.html.includes('<script'), false);
  assert.deepEqual(read.body.attachments.map(item => item.filename), ['r.pdf']);

  const file = await call(main.page, 'GET', `/messages/${encodeURIComponent(report.id)}/attachments/1`);
  assert.equal(file.status, 200);
  assert.equal(file.text, 'PDFBYTES');
  assert.match(file.headers.get('content-disposition'), /^attachment; filename="r\.pdf"; filename\*=UTF-8''r\.pdf$/);
  assert.equal(file.headers.get('content-type'), 'application/octet-stream', 'never served as the type the sender claimed');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await call(main.page, 'GET', `/messages/${encodeURIComponent(report.id)}/attachments/zip`)).body.error, 'MAIL_NOT_FOUND');
  const asJson = await call(main.page, 'GET', `/messages/${encodeURIComponent(report.id)}/attachments/r.pdf/base64`);
  assert.deepEqual([asJson.body.filename, asJson.body.size, Buffer.from(asJson.body.data, 'base64').toString()], ['r.pdf', 8, 'PDFBYTES']);

  assert.deepEqual((await call(main.page, 'POST', `/messages/${encodeURIComponent(report.id)}/mark`, { read: true })).body, { id: report.id, unread: false });
  assert.equal((await call(main.page, 'POST', `/messages/${encodeURIComponent(report.id)}/mark`, { read: 'yes' })).status, 400);
  const archived = await call(main.page, 'POST', `/messages/${encodeURIComponent(report.id)}/archive`, {});
  assert.equal(archived.body.folder, 'Archive');
  const back = await call(main.page, 'POST', `/messages/${encodeURIComponent(archived.body.id)}/unarchive`, { folder: 'INBOX' });
  assert.equal(back.body.folder, 'INBOX');
  assert.equal((await call(main.page, 'GET', '/messages')).body.messages.length, 2);
  assert.equal((await call(main.page, 'GET', '/messages')).body.unread, 1);
  const marked = await call(main.page, 'POST', '/messages/mark-all', {});
  assert.equal(marked.body.ids.length, 1);
  assert.equal((await call(main.page, 'GET', '/messages')).body.unread, 0);
  assert.equal((await call(main.page, 'POST', '/messages/mark-many', { ids: marked.body.ids, read: false })).body.ids.length, 1);
  assert.equal((await call(main.page, 'GET', '/messages')).body.unread, 1);
  assert.equal((await call(main.page, 'GET', '/messages/garbage')).body.error, 'MAIL_INVALID_ID');
  assert.equal((await call(main.page, 'PUT', '/enabled', { enabled: false })).body.enabled, false);
  assert.equal((await call(main.page, 'GET', '/messages')).body.error, 'MAIL_DISABLED');
  await call(main.page, 'PUT', '/enabled', { enabled: true });
  assert.equal((await call(main.page, 'PATCH', `/accounts/${added.body.account.id}`, { label: 'Renamed' })).body.account.label, 'Renamed');
  assert.equal((await call(main.page, 'DELETE', `/accounts/${added.body.account.id}`)).status, 204);
  assert.deepEqual((await call(main.page, 'GET', '/accounts')).body.accounts, []);
});

test('the relay: the terminal credential only, this machine only; it reads, searches, marks and archives, and never manages accounts or shows a code', async () => {
  const { fields } = await mailbox();
  const main = await engine();
  const { body: { account } } = await call(main.page, 'POST', '/accounts', fields);
  assert.equal((await call(main.relay, 'GET', '/accounts')).status, 418, 'no credential: passed on to the login gate');
  assert.equal((await call(main.foreign, 'GET', '/accounts', undefined, AUTH)).status, 418, 'another machine: passed on');
  assert.equal((await call(main.relay, 'GET', '/accounts', undefined, { ...AUTH, 'X-T-Agent-Token': 'e'.repeat(64) })).status, 403);
  const accounts = await call(main.relay, 'GET', '/accounts', undefined, AUTH);
  assert.equal(accounts.status, 200);
  assert.equal(accounts.text.includes('code-ann'), false);
  assert.deepEqual(accounts.body.accounts.map(item => item.address), ['ann@qq.test']);
  const list = await call(main.relay, 'GET', '/messages?unread=1', undefined, AUTH);
  assert.equal(list.body.messages.length, 2);
  const id = list.body.messages[0].id;
  assert.equal((await call(main.relay, 'GET', `/messages/${encodeURIComponent(id)}`, undefined, AUTH)).status, 200);
  assert.equal((await call(main.relay, 'POST', `/messages/${encodeURIComponent(id)}/mark`, { read: true }, AUTH)).body.unread, false);
  const archived = await call(main.relay, 'POST', `/messages/${encodeURIComponent(id)}/archive`, {}, AUTH);
  assert.equal(archived.body.folder, 'Archive');
  // What an agent may not do.
  for (const [method, route, body] of [
    ['POST', '/accounts', fields], ['PATCH', `/accounts/${account.id}`, { label: 'x' }], ['DELETE', `/accounts/${account.id}`, undefined], ['PUT', '/enabled', { enabled: false }],
    ['POST', `/messages/${encodeURIComponent(archived.body.id)}/unarchive`, {}], ['POST', '/messages/mark-all', {}], ['POST', '/messages/mark-many', { ids: [], read: false }],
  ]) {
    const refused = await call(main.relay, method, route, body, AUTH);
    assert.equal(refused.status, 403, `${method} ${route}`);
    assert.equal(refused.body.error, 'MAIL_PAGE_ONLY');
  }
  assert.equal((await call(main.relay, 'POST', '/import', { accounts: [] }, AUTH)).status, 404, 'the hand-over route is not on the relay');
  assert.equal((await call(main.relay, 'GET', '/nothing', undefined, AUTH)).body.error, 'UNKNOWN_ROUTE');
  assert.equal((await call(main.page, 'GET', '/accounts')).body.accounts.length, 1, 'the account is still there');
  // A scheduled script's grant is refused.
  const scheduled = await call(main.relay, 'GET', '/accounts', undefined, { 'X-T-Agent-Grant': 'good-grant' });
  assert.equal(scheduled.status, 403);
  assert.match(scheduled.body.error, /GRANT_SCOPE/);
  assert.equal((await call(main.relay, 'GET', '/accounts', undefined, { 'X-T-Agent-Grant': 'bad' })).status, 403);
});

test('the main engine answers only the routes of the allow list', () => {
  const id = 'ma-abcd1234.SU5CT1g.1000.5';
  for (const [method, path] of [
    ['GET', '/mail/status'], ['PUT', '/mail/enabled'], ['GET', '/mail/accounts'], ['POST', '/mail/accounts'], ['PATCH', '/mail/accounts/ma-abcd1234'], ['DELETE', '/mail/accounts/ma-abcd1234'], ['POST', '/mail/import'],
    ['POST', '/mail/folders'], ['POST', '/mail/messages/list'], ['GET', `/mail/messages/${id}`], ['GET', `/mail/messages/${id}/attachments/r.pdf/base64`],
    ['POST', `/mail/messages/${id}/mark`], ['POST', `/mail/messages/${id}/archive`], ['POST', `/mail/messages/${id}/unarchive`],
    ['POST', '/mail/messages/mark-all'], ['POST', '/mail/messages/mark-many'],
  ]) assert.equal(allowsHomeRequest(method, path), true, `${method} ${path}`);
  for (const [method, path] of [
    ['GET', '/mail/messages'], ['DELETE', `/mail/messages/${id}`], ['GET', `/mail/messages/${id}/attachments/r.pdf`], ['POST', '/mail/accounts/ma-abcd1234'], ['GET', '/mail/accounts/ma-abcd1234/password'],
    ['PATCH', '/mail/accounts/x'], ['GET', '/prototypes'], ['GET', '/mail/../settings'], ['POST', '/mail/send'],
  ]) assert.equal(allowsHomeRequest(method, path), false, `${method} ${path}`);
  assert.equal(allowsHomeRequest('GET', undefined), false);
});

// The helper of an engine that is not the main one: its call() runs the request on the main's home router, as the link would.
function fakeHome(main, state = {}) {
  const calls = [];
  const helper = {
    state: { mode: 'other', instance_id: 'main-id', name: 'T01', reason: null, ...state },
    calls,
    home() { return { peer: null, ...helper.state }; },
    async reach() { return { ...helper.state, ok: !helper.state.reason }; },
    async call(feature, request) {
      calls.push({ feature, ...request });
      if (helper.state.reason) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 });
      assert.equal(feature, FEATURE);
      assert.ok(allowsHomeRequest(request.method, request.path), `${request.method} ${request.path} is allowed`);
      return call(main.home, request.method, request.path, request.body);
    },
  };
  return helper;
}

test('through the main engine: nothing is kept here, every call goes to it, an attachment too', async () => {
  const { fields } = await mailbox();
  const main = await engine();
  const home = fakeHome(main);
  const other = await engine({ home });
  const added = await call(other.page, 'POST', '/accounts', fields);
  assert.equal(added.status, 201);
  assert.equal(added.text.includes('code-ann'), false);
  assert.equal(main.service.status().accounts.length, 1, 'the account is on the main engine');
  assert.equal(other.service.status().accounts.length, 0, 'and not here');
  assert.equal(other.db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 0, 'nothing is stored on this engine');
  const status = await call(other.page, 'GET', '/status');
  assert.deepEqual(status.body.where, { mode: 'through', main: { instance_id: 'main-id', name: 'T01', self: false, online: true }, local: false });
  assert.equal(status.body.accounts.length, 1);
  const list = await call(other.page, 'GET', '/messages?limit=5&unread=1');
  assert.deepEqual(list.body.messages.map(message => message.subject), ['Report', 'First']);
  const report = list.body.messages[0];
  assert.equal((await call(other.page, 'GET', `/messages/${encodeURIComponent(report.id)}`)).body.subject, 'Report');
  const file = await call(other.page, 'GET', `/messages/${encodeURIComponent(report.id)}/attachments/r.pdf`);
  assert.equal(file.text, 'PDFBYTES');
  assert.match(file.headers.get('content-disposition'), /filename="r\.pdf"/);
  assert.equal((await call(other.page, 'POST', `/messages/${encodeURIComponent(report.id)}/mark`, { read: true })).body.unread, false);
  const marked = await call(other.page, 'POST', '/messages/mark-all', {});
  assert.equal((await call(other.page, 'POST', '/messages/mark-many', { ids: marked.body.ids, read: false })).body.ids.length, marked.body.ids.length);
  const archived = await call(other.page, 'POST', `/messages/${encodeURIComponent(report.id)}/archive`, {});
  assert.equal((await call(other.page, 'POST', `/messages/${encodeURIComponent(archived.body.id)}/unarchive`, { folder: 'INBOX' })).body.folder, 'INBOX');
  assert.equal((await call(other.page, 'GET', '/folders?account=' + added.body.account.id)).body.folders.length, 2);
  // An agent on this engine reaches the main's mail the same way, and still cannot manage accounts.
  assert.equal((await call(other.relay, 'GET', '/messages', undefined, AUTH)).body.messages.length, 2);
  assert.equal((await call(other.relay, 'DELETE', `/accounts/${added.body.account.id}`, undefined, AUTH)).body.error, 'MAIL_PAGE_ONLY');
  assert.ok(home.calls.length > 8);
  assert.equal(home.calls.some(request => request.path === '/mail/messages'), false, 'a list goes as POST /mail/messages/list');
  assert.equal((await call(other.page, 'DELETE', `/accounts/${added.body.account.id}`)).status, 204);
  assert.equal(main.service.status().accounts.length, 0);
});

test('a main engine that is away, or too old, is said so; an older main means each engine keeps its own', async () => {
  const { fields } = await mailbox();
  const main = await engine();
  const home = fakeHome(main, { reason: 'OFFLINE' });
  const other = await engine({ home });
  const offline = await call(other.page, 'GET', '/messages');
  assert.equal(offline.status, 503);
  assert.equal(offline.body.error, 'MAIL_MAIN_OFFLINE');
  assert.match(offline.body.message, /main engine T01 is not reachable/);
  assert.equal((await call(other.page, 'POST', '/accounts', fields)).status, 503, 'an account is not added here while the main is away');
  assert.equal(other.service.status().accounts.length, 0);
  home.state.reason = 'UNSUPPORTED';
  const own = await call(other.page, 'POST', '/accounts', fields);
  assert.equal(own.status, 201, 'an older main: this engine keeps its own accounts');
  assert.equal((await call(other.page, 'GET', '/status')).body.where.mode, 'none');
  assert.equal(other.service.status().accounts.length, 1);
});

test('accounts left on an engine are handed over to the main engine when one appears, once', async () => {
  const { fields } = await mailbox();
  const main = await engine();
  const home = fakeHome(main, { mode: 'none', reason: null, instance_id: null, name: null });
  const other = await engine({ home });
  await call(other.page, 'POST', '/accounts', fields);
  assert.equal(other.service.status().accounts.length, 1);
  await other.backend.migrate({ force: true });
  assert.equal(main.service.status().accounts.length, 0, 'no main yet: nothing moves');
  Object.assign(home.state, { mode: 'other', instance_id: 'main-id', name: 'T01' });
  await other.backend.migrate({ force: true });
  assert.equal(main.service.status().accounts.length, 1, 'now the main has it');
  assert.equal(main.service.exportAccounts()[0].password, 'code-ann', 'with its code');
  assert.equal(other.service.status().accounts.length, 0, 'and this engine has none');
  assert.equal((await call(other.page, 'GET', '/messages')).body.messages.length, 2);
  const before = home.calls.length;
  await other.backend.migrate({ force: true });
  assert.equal(home.calls.length, before, 'nothing left to hand over');
  const refused = await call(main.page, 'POST', '/import', { accounts: [] });
  assert.equal(refused.status, 404, 'the hand-over route exists only on the copy for other engines');
  assert.equal((await call(main.home, 'POST', '/mail/import', { accounts: [] })).status, 201);
});
