// The switch "Continue interrupted sessions after a restart" (services/restart-continue.js, routes/restart-continue.js; "Continuing an interrupted turn" in
// docs/design/terminals.md): on by default, one row while off, the settings sync value, the page route.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const service = require('../services/restart-continue');
const syncStore = require('../services/settings-sync-store');
const { createRestartContinueRouter } = require('../routes/restart-continue');

const memoryDb = () => { const db = new Database(':memory:'); db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)'); return db; };

test('on by default, one row while off, and the change is handed to the settings sync', () => {
  const db = memoryDb();
  const changed = [];
  const off = syncStore.onSettingChanged(group => changed.push(group));
  try {
    assert.equal(service.isEnabled(db), true);
    assert.equal(service.exportForSync({ db }), null);
    service.setEnabled(db, false);
    assert.equal(service.isEnabled(db), false);
    assert.deepEqual(service.exportForSync({ db }), { enabled: false });
    service.setEnabled(db, true);
    assert.equal(db.prepare('SELECT 1 FROM system_state WHERE key = ?').get(service.KEY), undefined);
    assert.deepEqual(changed, ['restart-continue', 'restart-continue']);
    assert.throws(() => service.setEnabled(db, 'yes'), { code: 'VALIDATION_FAILED' });
  } finally { off(); }
});

test('a value from a peer is checked, and null puts the default back', () => {
  const db = memoryDb();
  service.importFromSync({ db }, 'me', { enabled: false });
  assert.equal(service.isEnabled(db), false);
  service.importFromSync({ db }, 'me', { enabled: true });
  assert.equal(service.isEnabled(db), true);
  service.importFromSync({ db }, 'me', { enabled: false });
  service.importFromSync({ db }, 'me', null);
  assert.equal(service.isEnabled(db), true);
  for (const bad of [{ enabled: 'no' }, 'text', [], 5]) assert.throws(() => service.importFromSync({ db }, 'me', bad), { message: 'INVALID_SYNC_VALUE' });
  assert.equal(service.CAPABILITY, 'terminal:restore-continue');
  assert.equal(service.GROUP, 'restart-continue');
});

test('routes: GET and PUT /api/restart-continue', async () => {
  const db = memoryDb();
  const pass = (req, res, next) => next();
  const app = express();
  app.use('/api/restart-continue', createRestartContinueRouter({ getService: () => ({ enabledNow: () => service.isEnabled(db), setEnabled: value => service.setEnabled(db, value) }), requireAuth: pass, clientOrigin: pass }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/api/restart-continue`;
  const call = async (method, body) => {
    const response = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  try {
    assert.deepEqual(await call('GET'), [200, { enabled: true }]);
    assert.deepEqual(await call('PUT', { enabled: false }), [200, { enabled: false }]);
    assert.deepEqual(await call('GET'), [200, { enabled: false }]);
    assert.deepEqual(await call('PUT', { enabled: 'no' }), [400, { error: 'VALIDATION_FAILED' }]);
    assert.deepEqual(await call('PUT', {}), [400, { error: 'VALIDATION_FAILED' }]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
