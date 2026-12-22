// The routes of T-Agent's own Claude Code (routes/claude-code.js): the status, the background install and the choice of the `claude` sessions start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const managed = require('../lib/claude-managed');
const { createClaudeCodeRouter } = require('../routes/claude-code');

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-code-route-')));
const systemBin = path.join(home, 'sys', 'claude');
fs.mkdirSync(path.dirname(systemBin), { recursive: true });
fs.writeFileSync(systemBin, '#!/bin/sh\n', { mode: 0o755 });
const finder = { executablePath: () => systemBin };
let release; let installs = 0; let failNext = false;
const install = ({ home: at }) => { installs += 1; return new Promise((resolve, reject) => { release = () => { if (failNext) return reject(Object.assign(new Error('Claude Code could not be installed: offline'), { code: 'CLAUDE_INSTALL_FAILED' })); const dir = managed.managedDir({ home: at }); fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true }); fs.mkdirSync(path.join(dir, 'node_modules', managed.PACKAGE), { recursive: true }); fs.writeFileSync(path.join(dir, 'node_modules', managed.PACKAGE, 'package.json'), JSON.stringify({ version: managed.PINNED_VERSION })); fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'claude'), '#!/bin/sh\n', { mode: 0o755 }); return resolve({ version: managed.PINNED_VERSION }); }; }); };

let server; let base;
test.before(async () => {
  const app = express();
  app.use('/api/claude-code', createClaudeCodeRouter({ home, env: {}, systemFinder: finder, install, requireAuth: (req, res, next) => next() }));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/claude-code`;
});
test.after(async () => { await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }); fs.rmSync(home, { recursive: true, force: true }); });

const call = async (method, url = '', body) => {
  const response = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', origin: base.replace(/\/api.*/, '') }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
};

test('before the install: the system\'s claude is in use, the pinned version is named', async () => {
  const answer = await call('GET');
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.cache, 'no-store');
  assert.deepEqual(answer.body, { pinned: managed.PINNED_VERSION, installed_version: '', source: 'managed', using: 'system', system_path: systemBin, state: 'idle', overridden: false, auto_update: true });
});

test('install: answers 202 at once, says installing until it is done, then the install is in use; a second call starts no second install', async () => {
  const started = await call('POST', '/install');
  assert.equal(started.status, 202);
  assert.equal(started.body.state, 'installing');
  assert.equal((await call('POST', '/install')).body.state, 'installing');
  assert.equal(installs, 1);
  release();
  for (let i = 0; i < 50 && (await call('GET')).body.state !== 'idle'; i += 1) await new Promise(resolve => setTimeout(resolve, 20));
  const done = await call('GET');
  assert.equal(done.body.state, 'idle');
  assert.equal(done.body.installed_version, managed.PINNED_VERSION);
  assert.equal(done.body.using, 'managed');
});

test('the choice: the system\'s claude, and back; a bad value is refused', async () => {
  assert.equal((await call('PUT', '', { source: 'system' })).body.using, 'system');
  assert.equal((await call('GET')).body.source, 'system');
  assert.equal((await call('PUT', '', { source: 'managed' })).body.using, 'managed');
  const bad = await call('PUT', '', { source: 'nope' });
  assert.deepEqual([bad.status, bad.body], [400, { error: 'INVALID_CLAUDE_SOURCE' }]);
});

test('a failed install keeps its message in the status until the next try', async () => {
  failNext = true;
  await call('POST', '/install');
  release();
  for (let i = 0; i < 50 && (await call('GET')).body.state === 'installing'; i += 1) await new Promise(resolve => setTimeout(resolve, 20));
  const failed = await call('GET');
  assert.equal(failed.body.state, 'failed');
  assert.equal(failed.body.error, 'Claude Code could not be installed: offline');
  failNext = false;
  assert.equal((await call('POST', '/install')).body.state, 'installing', 'a new try clears the failure');
  release();
});

test('the automatic update: the switch is saved, a differing version is named as pending or running', async () => {
  release();
  for (let i = 0; i < 50 && (await call('GET')).body.state === 'installing'; i += 1) await new Promise(resolve => setTimeout(resolve, 20));
  const dir = managed.managedDir({ home });
  fs.writeFileSync(path.join(dir, 'node_modules', managed.PACKAGE, 'package.json'), JSON.stringify({ version: '2.1.1' }));
  assert.equal((await call('GET')).body.update, 'pending');
  const off = await call('PUT', '', { auto_update: false });
  assert.deepEqual([off.body.auto_update, off.body.update, off.body.source], [false, undefined, 'managed']);
  const bad = await call('PUT', '', { auto_update: 'yes' });
  assert.deepEqual([bad.status, bad.body], [400, { error: 'INVALID_CLAUDE_AUTO_UPDATE' }]);
  assert.equal((await call('PUT', '', { auto_update: true })).body.update, 'pending');
  assert.equal((await call('POST', '/install')).body.update, 'running');
  release();
});
