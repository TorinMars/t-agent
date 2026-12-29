// The web links of a task (services/task-links.js, routes/task-links.js; docs/design/task-links.md) on the three task APIs the page uses: this
// machine's (/api/tasks), an Engine's (/v1/tasks) and the proxy of a linked Engine (/api/remote-servers/:id/tasks).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-task-links-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'task-links-test-secret-task-links-test-secret';

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports(req, res, next) { req.session = { user: { login: 'owner', work_dir: path.join(root, 'tasks') } }; next(); },
};

const express = require('express');
const db = require('../db');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');

const ZH = '\u53d1\u5e03\u770b\u677f'; // a Chinese link name
const ZH_PATH = '\u8bbe\u8ba1';
const servers = [];
const listen = app => new Promise((resolve, reject) => {
  const server = app.listen(0, '127.0.0.1');
  server.once('listening', () => { servers.push(server); resolve(`http://127.0.0.1:${server.address().port}`); });
  server.once('error', reject);
});

let backends;
let remoteId;
let olderId;
let proxyBase;
let engineHeaders;
let engineBase;
const sentToOlder = [];

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', require('../routes/tasks'));
  const local = await listen(app);
  const engineApp = express();
  engineApp.use(express.json());
  engineApp.use('/v1', require('../routes/engine-v1'));
  engineBase = await listen(engineApp);
  const olderApp = express();
  olderApp.use((req, res) => {
    sentToOlder.push(`${req.method} ${req.path}`);
    res.json({ engine_id: 'older', capabilities: ['tasks:read', 'tasks:write'] });
  });
  const older = await listen(olderApp);
  const token = createAccessToken(db, { role: 'operator', principalId: 'owner' }).token;
  engineHeaders = { Authorization: `Bearer ${token}` };
  const addServer = (name, base) => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', name, base, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  remoteId = addServer('engine', engineBase);
  olderId = addServer('older', older);
  const proxyApp = express();
  proxyApp.use(express.json());
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  proxyBase = await listen(proxyApp);
  backends = [
    { name: 'local', base: `${local}/api/tasks`, headers: {} },
    { name: 'engine', base: `${engineBase}/v1/tasks`, headers: engineHeaders },
    { name: 'proxy', base: `${proxyBase}/api/remote-servers/${remoteId}/tasks`, headers: {} },
  ];
});

test.after(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function call(backend, suffix, { method = 'GET', body } = {}) {
  const response = await fetch(backend.base + suffix, {
    method, headers: { ...backend.headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}

async function makeTask(backend, title) {
  const made = await call(backend, '', { method: 'POST', body: { title, work_dir: path.join(root, 'work', title) } });
  assert.equal(made.status, 201);
  return made.data.id;
}
const urls = links => links.map(link => link.url);
const u = n => `https://example.com/${n}`;

for (const name of ['local', 'engine', 'proxy']) {
  test(`${name}: add, list, merge, remove and put back`, async () => {
    const backend = backends.find(item => item.name === name);
    const id = await makeTask(backend, `links-${name}`);
    assert.deepEqual((await call(backend, `/${id}/links`)).data, { links: [] });
    let added = await call(backend, `/${id}/links`, { method: 'POST', body: { links: [{ url: 'https://github.com/o/r/pull/3' }] } });
    assert.equal(added.status, 200);
    assert.deepEqual(added.data.links.map(({ url, name: label, added_by }) => [url, label, added_by]), [['https://github.com/o/r/pull/3', 'PR #3', '']]);
    added = await call(backend, `/${id}/links`, { method: 'POST', body: { links: [{ url: u('a'), name: `  ${ZH} ` }, { url: u(ZH_PATH), added_by: 'claude' }] } });
    assert.deepEqual(added.data.links.map(link => link.name), ['PR #3', ZH, `example.com \u00b7 ${ZH_PATH}`]);
    assert.equal(added.data.links[2].added_by, 'claude');
    added = await call(backend, `/${id}/links`, { method: 'POST', body: { links: [{ url: u('first') }], at: 0 } });
    assert.equal(added.data.links[0].url, u('first'));

    // The task list carries them.
    const listed = (await call(backend, '')).data.find(task => task.id === id);
    assert.deepEqual(listed.links, added.data.links);

    // The dialog loaded these; meanwhile another device adds one; the save drops one, renames one, adds one and reorders.
    const loaded = added.data.links;
    await call(backend, `/${id}/links`, { method: 'POST', body: { links: [{ url: u('elsewhere') }] } });
    const [first, pr, zh, design] = loaded;
    const saved = await call(backend, `/${id}/links`, {
      method: 'PUT',
      body: { links: [{ id: design.id, url: design.url, name: 'Design' }, { url: u('new') }, { id: pr.id, url: pr.url, name: '' }, { id: first.id, url: first.url, name: first.name }], seen: loaded.map(link => link.id) },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(urls(saved.data.links), [design.url, u('new'), pr.url, first.url, u('elsewhere')]);
    assert.deepEqual([saved.data.links[0].name, saved.data.links[0].added_by, saved.data.links[2].name], ['Design', 'claude', 'PR #3']);
    assert.ok(!urls(saved.data.links).includes(zh.url), 'the row the dialog removed is gone');

    // A row removed elsewhere stays removed although the dialog still has it.
    await call(backend, `/${id}/links/${first.id}`, { method: 'DELETE' });
    const stale = await call(backend, `/${id}/links`, { method: 'PUT', body: { links: saved.data.links, seen: saved.data.links.map(link => link.id) } });
    assert.ok(!urls(stale.data.links).includes(first.url));

    const removed = await call(backend, `/${id}/links/${design.id}`, { method: 'DELETE' });
    assert.deepEqual(removed.data.removed, { url: design.url, name: 'Design', added_by: 'claude', at: 0 });
    assert.ok(!urls(removed.data.links).includes(design.url));
    const back = await call(backend, `/${id}/links`, { method: 'POST', body: { links: [removed.data.removed], at: removed.data.removed.at } });
    assert.deepEqual([back.data.links[0].url, back.data.links[0].name, back.data.links[0].added_by], [design.url, 'Design', 'claude']);

    const gone = await call(backend, `/${id}/links/999999`, { method: 'DELETE' });
    assert.deepEqual([gone.status, gone.data.code, gone.data.error], [404, 'NOT_FOUND', 'There is no such link']);
    const none = await call(backend, '/999999/links');
    assert.deepEqual([none.status, none.data.code], [404, 'NOT_FOUND']);
  });

  // PATCH is not forwarded by the proxy of a linked Engine.
  if (name !== 'proxy') test(`${name}: one link is edited or moved, the others stay as they are`, async () => {
    const backend = backends.find(item => item.name === name);
    const id = await makeTask(backend, `edit-${name}`);
    const added = await call(backend, `/${id}/links`, { method: 'POST', body: { links: [{ url: u('a'), name: 'A', added_by: 'claude' }, { url: u('b'), name: 'B' }, { url: u('c'), name: 'C' }] } });
    const [a, b, c] = added.data.links;
    const patch = (linkId, body) => call(backend, `/${id}/links/${linkId}`, { method: 'PATCH', body });

    let answer = await patch(a.id, { url: u('a2') });
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    assert.deepEqual(answer.data.before, { url: u('a'), name: 'A', added_by: 'claude', at: 0 });
    assert.deepEqual(answer.data.links, [{ ...a, url: u('a2') }, b, c]);
    answer = await patch(b.id, { name: '' });
    assert.deepEqual(answer.data.link, { ...b, name: 'example.com \u00b7 b' });

    answer = await patch(c.id, { at: 0 });
    assert.deepEqual([answer.data.before.at, answer.data.at, answer.data.links.map(link => link.id)], [2, 0, [c.id, a.id, b.id]]);
    assert.deepEqual(answer.data.link, c);
    answer = await patch(c.id, { at: 99 });
    assert.deepEqual(answer.data.links.map(link => link.id), [a.id, b.id, c.id]);

    const rows = (await call(backend, `/${id}/links`)).data.links;
    for (const [body, code] of [[{ url: 'ftp://example.com' }, 'INVALID_URL'], [{ name: 'x'.repeat(61) }, 'NAME_TOO_LONG'], [{}, 'INVALID_REQUEST'], [{ at: -1 }, 'INVALID_REQUEST']]) {
      const refused = await patch(a.id, body);
      assert.deepEqual([refused.status, refused.data.code], [400, code]);
    }
    assert.equal((await patch(999999, { name: 'x' })).data.code, 'NOT_FOUND');
    assert.deepEqual((await call(backend, `/${id}/links`)).data.links, rows);
  });

  test(`${name}: refusals change nothing`, async () => {
    const backend = backends.find(item => item.name === name);
    const id = await makeTask(backend, `refused-${name}`);
    const post = body => call(backend, `/${id}/links`, { method: 'POST', body });
    let answer = await post({ links: [{ url: u('ok') }, { url: 'ftp://example.com' }] });
    assert.deepEqual([answer.status, answer.data.code, answer.data.index], [400, 'INVALID_URL', 1]);
    answer = await post({ links: [{ url: u('ok'), name: 'x'.repeat(61) }] });
    assert.deepEqual([answer.status, answer.data.code, answer.data.index], [400, 'NAME_TOO_LONG', 0]);
    assert.equal((await post({})).data.code, 'INVALID_REQUEST');
    assert.equal((await call(backend, `/${id}/links`, { method: 'PUT', body: { links: [] } })).data.code, 'INVALID_REQUEST');
    assert.deepEqual((await call(backend, `/${id}/links`)).data.links, []);

    const thirty = Array.from({ length: 30 }, (_, n) => ({ url: u(n) }));
    assert.equal((await post({ links: thirty })).data.links.length, 30);
    answer = await post({ links: [{ url: u('31') }] });
    assert.deepEqual([answer.status, answer.data.code, answer.data.error], [400, 'TOO_MANY_LINKS', 'A task can hold at most 30 links']);
    const rows = (await call(backend, `/${id}/links`)).data.links;
    const over = await call(backend, `/${id}/links`, { method: 'PUT', body: { links: [...rows, { url: u('31') }], seen: rows.map(link => link.id) } });
    assert.equal(over.data.code, 'TOO_MANY_LINKS');
    assert.equal((await call(backend, `/${id}/links`)).data.links.length, 30);
  });
}

test('links stay with an archived task and go with a deleted one', async () => {
  const local = backends[0];
  const id = await makeTask(local, 'archived-then-deleted');
  await call(local, `/${id}/links`, { method: 'POST', body: { links: [{ url: u('kept') }] } });
  await call(local, `/${id}/archive`, { method: 'POST', body: {} });
  const archived = (await call(local, '?archived=1')).data.find(task => task.id === id);
  assert.deepEqual(urls(archived.links), [u('kept')]);
  await call(local, `/${id}`, { method: 'DELETE' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_links WHERE task_id = ?').get(id).n, 0);
});

test('the capability is advertised, and an engine without it is sent nothing', async () => {
  const info = await (await fetch(`${engineBase}/v1/info`, { headers: engineHeaders })).json();
  assert.ok(info.capabilities.includes('tasks:links'));
  const older = { base: `${proxyBase}/api/remote-servers/${olderId}/tasks`, headers: {} };
  for (const [suffix, options] of [['/1/links', {}], ['/1/links', { method: 'POST', body: { links: [{ url: u('a') }] } }], ['/1/links', { method: 'PUT', body: { links: [], seen: [] } }], ['/1/links/1', { method: 'DELETE' }]]) {
    const answer = await call(older, suffix, options);
    assert.deepEqual([answer.status, answer.data.code], [501, 'LINKS_UNSUPPORTED']);
  }
  assert.ok(sentToOlder.every(line => line === 'GET /v1/info'), sentToOlder.join(', '));
});
