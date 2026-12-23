'use strict';
// The "Public address" setting (docs/design/public-address.md): validation and normalisation (lib/public-address.js, shared with the
// settings card), the stored value (services/public-address.js), the page route (routes/public-address.js) and the allowlist of a linked device's page.
const test = require('node:test');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { normalizePublicAddress } = require('../lib/public-address');
const { createPublicAddress, CAPABILITY, KEY } = require('../services/public-address');
const { createPublicAddressRouter } = require('../routes/public-address');
const { allowedRoute, bodyFor } = require('../routes/device-settings');

const GOOD = [
  ['https://t01.example.com', 'https://t01.example.com'],
  ['https://t01.example.com/', 'https://t01.example.com'],
  ['  https://t01.example.com/ ', 'https://t01.example.com'],
  ['HTTPS://T01.Example.COM', 'https://t01.example.com'],
  ['http://t01.example.com:8080', 'http://t01.example.com:8080'],
  ['http://192.168.1.5:3001/', 'http://192.168.1.5:3001'],
  ['https://[::1]:3000', 'https://[::1]:3000'],
  ['https://t01.example.com:443', 'https://t01.example.com'],
  ['', ''],
  ['   ', ''],
];
const BAD = ['t01.example.com', 't01.example.com/app', 'ftp://t01.example.com', 'https://', 'https://t01.example.com/app', 'https://t01.example.com/app/',
  'https://user@t01.example.com', 'https://user:pass@t01.example.com', 'https://t01.example.com?x=1', 'https://t01.example.com/?x=1', 'https://t01.example.com#top',
  'https://t01.example.com//', 'https://t01 example.com', 'https://t01.example.com:abc', 'https://t01.example.com\\x', 'javascript:alert(1)', '//t01.example.com', 42, {}, ['https://a.com']];

test('a good address is stored normalised: lower case host, no trailing slash, empty means not set', () => {
  for (const [input, address] of GOOD) {
    const done = normalizePublicAddress(input);
    assert.equal(done.ok, true, String(input));
    assert.equal(done.address, address, String(input));
  }
  assert.deepEqual(normalizePublicAddress('https://t01.example.com:8443'), { ok: true, address: 'https://t01.example.com:8443', host: 't01.example.com:8443', proto: 'https' });
  assert.equal(normalizePublicAddress(undefined).address, '');
  assert.equal(normalizePublicAddress(null).address, '');
});

test('anything that is not http(s) plus a host (and a port) is refused', () => {
  for (const input of BAD) assert.deepEqual(normalizePublicAddress(input), { ok: false, error: 'INVALID_PUBLIC_ADDRESS' }, JSON.stringify(input));
});

function memory() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  return db;
}

test('the service keeps one normalised value and reads nothing odd back', () => {
  const db = memory();
  const service = createPublicAddress({ db: () => db });
  assert.deepEqual(service.read(), { address: '', host: '', proto: '' });
  assert.deepEqual(service.write('https://T01.example.com/'), { address: 'https://t01.example.com' });
  assert.deepEqual(service.read(), { address: 'https://t01.example.com', host: 't01.example.com', proto: 'https' });
  assert.throws(() => service.write('t01.example.com/app'), error => error.message === 'INVALID_PUBLIC_ADDRESS' && error.statusCode === 400);
  assert.equal(service.read().address, 'https://t01.example.com', 'a refused value changes nothing');
  assert.deepEqual(service.write(''), { address: '' }, 'clearing goes back to the page’s own address');
  assert.equal(service.read().address, '');
  // A hand-edited row that is not valid is ignored instead of used.
  db.prepare('INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)').run(KEY, JSON.stringify({ address: 'https://a.com/path' }));
  assert.equal(service.read().address, '');
  db.prepare('INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)').run(KEY, 'not json');
  assert.equal(service.read().address, '');
  assert.equal(CAPABILITY, 'public-address:links');
});

test('the page route reads and saves, and answers 400 INVALID_PUBLIC_ADDRESS', async () => {
  const db = memory();
  const app = express();
  app.use(express.json());
  app.use('/api/public-address', createPublicAddressRouter({ service: () => createPublicAddress({ db: () => db }) }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const call = (method, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/public-address/settings', method, headers: { 'content-type': 'application/json' } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
  try {
    assert.deepEqual((await call('GET')).body, { address: '' });
    const saved = await call('PUT', { address: 'https://t01.example.com/' });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { address: 'https://t01.example.com' });
    assert.equal(saved.cache, 'no-store');
    assert.deepEqual((await call('GET')).body, { address: 'https://t01.example.com' });
    const refused = await call('PUT', { address: 'https://user:pw@t01.example.com' });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body, { error: 'INVALID_PUBLIC_ADDRESS' });
    assert.deepEqual((await call('GET')).body, { address: 'https://t01.example.com' });
    assert.equal((await call('PUT', {})).body.address, '', 'no value clears it');
  } finally { server.close(); }
});

test('a linked device’s page may read and write the address through the allowlist, and nothing near it', () => {
  assert.ok(allowedRoute('GET', '/public-address/settings'));
  const put = allowedRoute('PUT', '/public-address/settings');
  assert.ok(put);
  assert.deepEqual(bodyFor(put, { address: 'https://a.com', extra: 1 }), { address: 'https://a.com' });
  assert.equal(allowedRoute('DELETE', '/public-address/settings'), null);
  assert.equal(allowedRoute('GET', '/public-address/settings/'), null);
  assert.equal(allowedRoute('GET', '/public-address'), null);
});

test('the card’s model follows what is typed and what is saved', async () => {
  const { addressState, linkExample } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'public-address.mjs')).href);
  const own = 'http://127.0.0.1:3001';
  // Empty: today's behaviour, the helper shows the page's own address, Save off.
  assert.deepEqual(addressState({ text: '', saved: '', own }), { valid: true, normalized: '', changed: false, links: own, usesOwn: true });
  // Typing a valid address: Save on, the helper switches to it.
  assert.deepEqual(addressState({ text: 'https://t01.example.com/', saved: '', own }), { valid: true, normalized: 'https://t01.example.com', changed: true, links: 'https://t01.example.com', usesOwn: false });
  // The saved one typed back: no change.
  assert.equal(addressState({ text: 'https://t01.example.com', saved: 'https://t01.example.com', own }).changed, false);
  // Invalid: Save off, the helper keeps the address in use now (saved, else own).
  assert.deepEqual(addressState({ text: 't01.example.com/app', saved: '', own }), { valid: false, normalized: null, changed: false, links: own, usesOwn: true });
  assert.equal(addressState({ text: 'x', saved: 'https://a.com', own }).links, 'https://a.com');
  // Clearing a saved address is a valid change back to the page's own.
  assert.deepEqual(addressState({ text: '', saved: 'https://a.com', own }), { valid: true, normalized: '', changed: true, links: own, usesOwn: true });
  assert.equal(linkExample('https://t01.example.com'), 'https://t01.example.com/h5?proto=…');
});

test('the engine says it can keep the address', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'routes', 'engine-v1.js'), 'utf8'), /require\('\.\.\/services\/public-address'\)\.CAPABILITY/);
  assert.equal(require('../services/public-address').CAPABILITY, 'public-address:links');
});
