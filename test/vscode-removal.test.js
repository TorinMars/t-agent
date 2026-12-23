// What is left of VS Code in the browser after its removal: the 410 page of an old link (routes/vscode-gone.js), the clean-up of the server it
// downloaded (db/index.js), and the Bearer check of the Remote ADB upgrade that lived with it (middleware/engine-auth.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const express = require('express');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-removal-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.T_AGENT_DATA_DIR = path.join(tmp, 'own');

test('an old link to VS Code in the browser is 410 for a signed-in person and the login gate 404 for anyone else', async t => {
  const { createLoginGate } = require('../lib/login-gate');
  const app = express();
  let signedIn = false;
  app.use(createLoginGate({ loginPath: '/me/login', isAuthenticated: () => signedIn }));
  app.use('/vscode', require('../routes/vscode-gone'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const old = `${origin}/vscode/engine-1/?folder=%2Ftmp&ta_launch=tvl_x`;

  assert.equal((await fetch(old)).status, 404);
  signedIn = true;
  for (const [url, method] of [[old, 'GET'], [`${origin}/vscode`, 'GET'], [`${origin}/VSCode/engine-1/static/x.js`, 'GET'], [old, 'POST']]) {
    const answer = await fetch(url, { method });
    assert.equal(answer.status, 410, `${method} ${url}`);
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.equal(answer.headers.get('set-cookie'), null);
    const text = await answer.text();
    assert.match(text, /VS Code in the browser was removed/);
    assert.match(text, /href="\/"/);
    assert.doesNotMatch(text, /tvl_x|folder/, 'nothing of the request is echoed');
  }
});

test('server.js mounts the 410 page behind the login gate', () => {
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const gate = source.indexOf('app.use(createLoginGate(');
  const gone = source.indexOf("app.use('/vscode', require('./routes/vscode-gone'))");
  assert.ok(gate > 0 && gone > gate);
});

const openDatabase = data => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: path.join(tmp, 'home'), T_AGENT_DATA_DIR: data }, stdio: 'pipe' });
const write = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('the downloaded VS Code server goes when the database opens; extensions, settings and plugins stay', () => {
  const data = path.join(tmp, 'data');
  write(path.join(data, 'vscode', 'cli', 'serve-web', 'abc', 'server.sh'));
  write(path.join(data, 'vscode', 'run', 'a.token'));
  write(path.join(data, 'vscode', 'serve-web.pid'), '{}');
  write(path.join(data, 'vscode', 'server', 'extensions', 'mine', 'package.json'));
  write(path.join(data, 'plugins', 'vscode', 'demo', 'package.json'));
  openDatabase(data);
  assert.deepEqual(fs.readdirSync(path.join(data, 'vscode')), ['server']);
  assert.ok(fs.existsSync(path.join(data, 'vscode', 'server', 'extensions', 'mine', 'package.json')));
  assert.ok(fs.existsSync(path.join(data, 'plugins', 'vscode', 'demo', 'package.json')));
  openDatabase(data); // nothing left to do
});

test('a `vscode` that is a link is left alone', () => {
  const data = path.join(tmp, 'linked');
  const elsewhere = path.join(tmp, 'elsewhere');
  write(path.join(elsewhere, 'cli', 'keep'));
  fs.mkdirSync(data, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(data, 'vscode'));
  openDatabase(data);
  assert.ok(fs.existsSync(path.join(elsewhere, 'cli', 'keep')));
});

test('the Bearer check of an upgrade: no token 401, an unknown one 401, the wrong scope 403', () => {
  const { authorizeBearer } = require('../middleware/engine-auth');
  const lookup = token => (token === 'good' ? { scopes: ['terminal:execute'] } : token === 'narrow' ? { scopes: ['files:read'] } : null);
  assert.deepEqual(authorizeBearer(undefined, 'terminal:execute', { lookup }), { status: 401 });
  assert.deepEqual(authorizeBearer('Basic abc', 'terminal:execute', { lookup }), { status: 401 });
  assert.deepEqual(authorizeBearer('Bearer nope', 'terminal:execute', { lookup }), { status: 401 });
  assert.deepEqual(authorizeBearer('Bearer narrow', 'terminal:execute', { lookup }), { status: 403 });
  assert.equal(authorizeBearer('Bearer good', 'terminal:execute', { lookup }).ok, true);
});

test('no route of the task API opens VS Code on the server: an older page that still calls it gets the plain 404', () => {
  for (const file of ['tasks.js', 'engine-v1.js', 'remote-servers.js']) {
    const source = fs.readFileSync(path.join(ROOT, 'routes', file), 'utf8');
    assert.doesNotMatch(source, /['`]\/:id(?:\/tasks\/:taskId)?\/vscode\b/, file);
  }
});
