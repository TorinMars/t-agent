// The desktop window with a main engine ("With a main engine" in docs/design/attention-desktop-window.md): this machine's part is already the main engine's
// whole list, so a linked engine that takes part (its /v1/info lists `attention:main`) is not read as a part of its own (its tasks would show twice, under
// two device tags); an older engine is listed as before, an engine whose capabilities are not known yet too (until they are), and without a main engine
// nothing changes. Also the helper behind it, services/remote-attention.js `lists`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-widget-main-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'widget-main-test-secret-widget-main-test-secret-0123';
fs.mkdirSync(process.env.TASKS_BASE_DIR, { recursive: true });

const express = require('express');
const db = require('../db');
const { defaultService } = require('../services/attention');
const { createRemoteAttention } = require('../services/remote-attention');
const { createWidgetSettings } = require('../services/attention-widget');
const { createAttentionWidgetRoutes } = require('../routes/attention-widget');

const OWNER = 'owner';
const TOKEN = 'widget-token-0123456789-abcdefghijklmnopqrstuv';
const AUTH = { Authorization: `Bearer ${TOKEN}` };
const service = defaultService();
const servers = [];
test.after(() => { for (const server of servers) server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)); servers.push(server); });
async function get(url) {
  const response = await fetch(url, { headers: AUTH });
  return { status: response.status, body: await response.json() };
}
const later = ms => new Promise(resolve => setTimeout(resolve, ms));
const remoteRow = name => Number(db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher, enabled) VALUES (?, ?, ?, ?, 1)').run(OWNER, name, `http://${name.toLowerCase()}.test`, 'x').lastInsertRowid);

// The window's helper for linked engines, in memory. `capabilities`: row name -> true (takes part), false (an older engine), or undefined (not known yet:
// `lists` answers null until `learn` is called, as after the background read of /v1/info). Every engine holds the same two tasks, as the main engine's
// whole list does (this machine's part is that list).
function fakeRemote() {
  const capabilities = new Map();
  const calls = [];
  const items = name => [{ id: 1, title: `Own task of ${name}`, status: 'todo', sort_order: 1, parent_id: null, updated_at: '2026-12-01T00:00:00.000Z', created_at: '2026-12-01T00:00:00.000Z' }];
  return {
    capabilities, calls,
    remote: {
      lists: (row, name) => { calls.push(`lists ${row.name} ${name}`); return capabilities.has(row.name) ? capabilities.get(row.name) : null; },
      call: async (row, { method, path: pathname = '' }) => {
        calls.push(`${method} ${row.name} ${pathname}`);
        return { items: method === 'GET' && !pathname.includes('status=') ? items(row.name) : [] };
      },
    },
  };
}

async function windowApp({ remote, mode, ...rest }) {
  const routes = createAttentionWidgetRoutes({
    service, launcher: { verifyToken: value => value === TOKEN, status: async () => ({}) }, settings: createWidgetSettings({ db }), db, remote, owner: () => OWNER,
    localName: () => 'K01', localInstanceId: () => 'k01-instance', remoteInstanceId: row => `instance-${row.name}`, mainMode: mode, ...rest,
  });
  const app = express();
  app.use('/api/attention/widget', routes.bearer);
  return `${await listen(app)}/api/attention/widget`;
}

function seed() {
  db.prepare('DELETE FROM attention_items').run();
  db.prepare('DELETE FROM remote_servers').run();
  service.create({ title: 'Task on the main engine', status: 'review' }, { actor: 'user' });
  return { t01: remoteRow('T01'), old: remoteRow('Old') };
}

test('with a main engine, an engine that takes part is not a part of its own: every task shows once', async () => {
  for (const mode of ['through', 'main']) {
    const { t01, old } = seed();
    const fake = fakeRemote();
    fake.capabilities.set('T01', true);
    fake.capabilities.set('Old', false);
    const base = await windowApp({ remote: fake.remote, mode: () => mode });
    const { body } = await get(`${base}/items`);
    assert.deepEqual(body.engines.map(engine => engine.key), ['local', `remote:${old}`], `${mode}: the engine that takes part is left out, the older one is listed`);
    assert.deepEqual(body.items.map(item => item.title).sort(), ['Own task of Old', 'Task on the main engine'], `${mode}: the task of the main engine once`);
    assert.ok(!fake.calls.some(entry => entry.includes(' T01 ') && !entry.startsWith('lists')), `${mode}: the engine that takes part is not read`);
    assert.ok(!body.items.some(item => item.key.startsWith(`remote:${t01}:`)));
  }
});

test('without a main engine nothing changes: every linked engine is listed', async () => {
  const { t01, old } = seed();
  const fake = fakeRemote();
  fake.capabilities.set('T01', true);
  fake.capabilities.set('Old', false);
  const base = await windowApp({ remote: fake.remote, mode: () => 'none' });
  const { body } = await get(`${base}/items`);
  assert.deepEqual(body.engines.map(engine => engine.key), ['local', `remote:${t01}`, `remote:${old}`]);
  assert.equal(body.items.length, 3);
  assert.ok(!fake.calls.some(entry => entry.startsWith('lists')), 'the capability is not even asked');
});

test('an engine whose capabilities are not known yet is listed as before, and left out soon after they are known', async () => {
  const { t01 } = seed();
  const fake = fakeRemote();
  const base = await windowApp({ remote: fake.remote, mode: () => 'through', enginesTtlMs: 60_000 });
  let { body } = await get(`${base}/items`);
  assert.ok(body.engines.some(engine => engine.key === `remote:${t01}`), 'unknown: listed');
  fake.capabilities.set('T01', true); // the background read of /v1/info answered
  fake.capabilities.set('Old', false);
  await later(2100); // the list of engines is made again soon, not after enginesTtlMs
  ({ body } = await get(`${base}/tick`));
  body = body.list;
  assert.ok(!body.engines.some(engine => engine.key === `remote:${t01}`), 'known: left out');
  assert.equal(body.items.filter(item => item.title === 'Own task of T01').length, 0);
  assert.equal(body.items.filter(item => item.title === 'Task on the main engine').length, 1);
});

test('remote attention lists(): the kept answer, null while none is known, one background read, not repeated at once after a failure', async () => {
  let clock = 0;
  let reads = 0;
  let offline = false;
  const readInfo = async () => { reads += 1; if (offline) throw Object.assign(new Error('REMOTE_OFFLINE'), { statusCode: 502 }); return { capabilities: ['attention:remote', 'attention:main'] }; };
  const remote = createRemoteAttention({ request: async () => ({}), readInfo, now: () => clock });
  const row = { id: 1, base_url: 'http://t01.test', token_cipher: 'x' };
  assert.equal(remote.lists(row, 'attention:main', 't'), null, 'nothing known yet');
  assert.equal(remote.lists(row, 'attention:main', 't'), null);
  await later(5);
  assert.equal(reads, 1, 'one background read');
  assert.equal(remote.lists(row, 'attention:main', 't'), true);
  assert.equal(remote.lists(row, 'attention:other', 't'), false);
  assert.equal(reads, 1, 'known and fresh: nothing is read');
  clock += 31_000;
  offline = true;
  assert.equal(remote.lists(row, 'attention:main', 't'), true, 'an old answer is still used');
  await later(5);
  assert.equal(reads, 2);
  assert.equal(remote.lists(row, 'attention:main', 't'), true, 'a failed read keeps it');
  await later(5);
  assert.equal(reads, 2, 'not asked again at once after a failure');
  const other = { id: 2, base_url: 'http://k02.test', token_cipher: 'x' };
  assert.equal(remote.lists(other, 'attention:main', 't'), null);
  await later(5);
  assert.equal(remote.lists(other, 'attention:main', 't'), null, 'never read: still unknown');
  assert.equal(reads, 3, 'a failed first read is not repeated at once either');
});
