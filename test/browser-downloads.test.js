// The file route of a session's download ("Downloads" in docs/design/browser-downloads.md): GET /api/tcli/browser/downloads/:id/file against the
// relay (routes/browser-ext.js), the bridge and a fake extension that answers downloads.list with the entry it holds. The extension decides
// whose an entry is; here "another session" is the fake answering DOWNLOAD_NOT_FOUND, as the real one does. Checks: a complete file is streamed
// with its headers, not ready, another session, not a regular file, a credential name, a size mismatch, the 2 GiB limit, no path in any answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { bridgeServer, fakeExtension, memoryDb } = require('./helpers/fake-browser-ext');
const { METHODS } = require('../services/browser-bridge');
const { createBrowserRelayRouter } = require('../routes/browser-ext');
const { checkDownloadFile } = require('../services/browser-downloads');
const { checkUploadFiles } = require('../services/browser-upload');

const TOKEN = 'e'.repeat(64);
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'browser-downloads-')));
let env;
let ext;
let entries = {};
const behaviourOf = new Map(); // method -> handler, for the CLI tests

const write = (name, bytes) => { const file = path.join(work, name); fs.writeFileSync(file, bytes); return file; };
const entryFor = (file, extra = {}) => {
  const size = fs.statSync(file).size;
  return { download_id: 'd_1', tab_id: 11, session_key: 'x|21|term-b', url: 'https://acme.example/f', filename: path.basename(file), path: file, mime: 'application/pdf', bytes_total: size, bytes_received: size, state: 'complete', error: null, danger: 'safe', started_at: 1, ended_at: 2, ...extra };
};

test.before(async () => {
  const db = memoryDb();
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (21, 'owner')").run();
  const holder = {};
  const app = express();
  app.use('/api/tcli/browser', createBrowserRelayRouter({ bridge: () => holder.bridge, recordings: () => null, db, isLocal: () => true, verifyToken: (task, terminal, token) => task === 21 && terminal === 'term-b' && token === TOKEN }));
  env = await bridgeServer({ app, db });
  holder.bridge = env.bridge;
  const { token } = env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Work Chrome' });
  ext = await fakeExtension(env.wsUrl, token, {
    methods: METHODS,
    handler(method, params) {
      if (behaviourOf.has(method)) return behaviourOf.get(method)(params);
      if (method !== 'downloads.list') return {};
      const entry = entries[params.download_id];
      if (entry === 'other-session') throw Object.assign(new Error('No such download of this session'), { code: 'DOWNLOAD_NOT_FOUND' });
      return { downloads: entry ? [entry] : [] };
    },
  });
});
test.after(async () => {
  ext.close();
  await env.close();
  fs.rmSync(work, { recursive: true, force: true });
});
test.beforeEach(() => { entries = {}; behaviourOf.clear(); ext.commands.length = 0; });

function get(route, { headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${env.base}/api/tcli/browser${route}`, { headers: { 'X-T-Agent-Task': '21', 'X-T-Agent-Terminal': 'term-b', 'X-T-Agent-Token': TOKEN, ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    req.on('error', reject);
  });
}
const json = result => JSON.parse(result.body.toString());

test('a complete file is streamed with its headers, the entry asked for by id with no implicit tab', async () => {
  const bytes = crypto.randomBytes(300 * 1024 + 7);
  const file = write('Q3 report ü.pdf', bytes);
  entries.d_1 = entryFor(file, { filename: 'Q3 report ü.pdf' });
  const result = await get('/downloads/d_1/file');
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-type'], 'application/octet-stream');
  assert.equal(result.headers['content-length'], String(bytes.length));
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.equal(result.headers['x-t-agent-filename'], encodeURIComponent('Q3 report ü.pdf'));
  assert.ok(result.body.equals(bytes));
  const asked = ext.commands.find(command => command.method === 'downloads.list');
  assert.equal(asked.params.download_id, 'd_1');
  assert.equal(asked.params.tab_id, null, 'null keeps the bridge from adding the last tab of the terminal');
  // An empty file.
  entries.d_1 = entryFor(write('empty.txt', ''));
  const empty = await get('/downloads/d_1/file');
  assert.equal(empty.status, 200);
  assert.equal(empty.headers['content-length'], '0');
  assert.equal(empty.body.length, 0);
  // A path through a symlink is followed to a regular file; the size is then the file's.
  fs.symlinkSync(file, path.join(work, 'link.pdf'));
  entries.d_1 = entryFor(file, { path: path.join(work, 'link.pdf') });
  const linked = await get('/downloads/d_1/file');
  assert.equal(linked.status, 200);
  assert.ok(linked.body.equals(bytes));
});

test('not complete: in progress, or failed', async () => {
  const file = write('part.bin', 'abc');
  for (const state of ['in_progress', 'failed']) {
    entries.d_1 = entryFor(file, { state, error: state === 'failed' ? 'NETWORK_FAILED' : null });
    const result = await get('/downloads/d_1/file');
    assert.equal(result.status, 409);
    assert.equal(json(result).error, 'DOWNLOAD_NOT_READY');
  }
});

test('another session, an unknown id and a bad id are not found', async () => {
  entries.d_1 = 'other-session';
  let result = await get('/downloads/d_1/file');
  assert.equal(result.status, 404);
  assert.equal(json(result).error, 'DOWNLOAD_NOT_FOUND');
  result = await get('/downloads/d_2/file');
  assert.equal(result.status, 404);
  assert.equal(json(result).error, 'DOWNLOAD_NOT_FOUND');
  // An extension that answers another entry than the one asked for.
  entries.d_3 = entryFor(write('x.bin', 'x'), { download_id: 'd_9' });
  assert.equal((await get('/downloads/d_3/file')).status, 404);
  ext.commands.length = 0;
  for (const bad of ['..', 'd_', 'd_1x', 'D_1', '1', 'd_1234567890123']) {
    const answer = await get(`/downloads/${encodeURIComponent(bad)}/file`);
    assert.equal(answer.status, 404, bad);
  }
  assert.equal(ext.commands.length, 0, 'a bad id never reaches the extension');
});

test('the path must be an absolute regular file; no answer names the path', async () => {
  const secretPlace = path.join(work, 'private-folder-name');
  fs.mkdirSync(secretPlace);
  const cases = [
    [entryFor(write('a.bin', 'a'), { path: secretPlace }), 'a folder'],
    [entryFor(write('b.bin', 'b'), { path: path.join(secretPlace, 'missing.bin') }), 'missing'],
    [entryFor(write('c.bin', 'c'), { path: 'relative/c.bin' }), 'relative'],
    [entryFor(write('d.bin', 'd'), { path: null }), 'no path'],
    [entryFor(write('e.bin', 'e'), { path: `${path.join(work, 'e.bin')}\u0000.png` }), 'NUL'],
  ];
  for (const [entry, label] of cases) {
    entries.d_1 = entry;
    const result = await get('/downloads/d_1/file');
    assert.equal(result.status, 404, label);
    assert.equal(json(result).error, 'DOWNLOAD_NOT_FOUND', label);
    assert.ok(!result.body.toString().includes('private-folder-name') && !result.body.toString().includes(work), `${label}: no path in the answer`);
  }
});

test('a credential is not handed over, by its name or through a link', async () => {
  for (const name of ['.env', '.env.production', 'id_rsa', 'id_ed25519', 'server.pem', 'cert.p12', '.netrc', '.npmrc', 'credentials.json', 'credentials']) {
    const file = write(name, 'secret');
    entries.d_1 = entryFor(file);
    const result = await get('/downloads/d_1/file');
    assert.equal(result.status, 403, name);
    assert.match(json(result).message, /credential/);
    assert.ok(!result.body.toString().includes(work), name);
  }
  // A harmless name that links to a credential.
  const key = write('id_rsa', 'secret');
  fs.symlinkSync(key, path.join(work, 'innocent.txt'));
  entries.d_1 = entryFor(path.join(work, 'innocent.txt'), { filename: 'innocent.txt' });
  assert.equal((await get('/downloads/d_1/file')).status, 403);
});

test('the size must be the one the browser reported; the limit is 2 GiB', async () => {
  const file = write('size.bin', 'twelve bytes');
  entries.d_1 = entryFor(file, { bytes_total: 5000 });
  let result = await get('/downloads/d_1/file');
  assert.equal(result.status, 409);
  assert.equal(json(result).error, 'DOWNLOAD_NOT_READY');
  // A size the browser does not know is not checked.
  entries.d_1 = entryFor(file, { bytes_total: null });
  assert.equal((await get('/downloads/d_1/file')).status, 200);
  // A sparse file just over 2 GiB (no disk space is used).
  const big = path.join(work, 'big.bin');
  fs.closeSync(fs.openSync(big, 'w'));
  fs.truncateSync(big, 2 * 1024 * 1024 * 1024 + 1);
  entries.d_1 = entryFor(big);
  result = await get('/downloads/d_1/file');
  assert.equal(result.status, 413);
  assert.match(json(result).message, /larger than 2 GiB/);
  fs.truncateSync(big, 2 * 1024 * 1024 * 1024);
  const limit = checkDownloadFile(entryFor(big));
  assert.equal(limit.size, 2 * 1024 * 1024 * 1024, 'exactly 2 GiB is allowed');
});

test('an unauthenticated call and an older extension', async () => {
  entries.d_1 = entryFor(write('ok.bin', 'ok'));
  const nobody = await get('/downloads/d_1/file', { headers: { 'X-T-Agent-Token': 'wrong' } });
  assert.ok(nobody.status === 401 || nobody.status === 403, `status ${nobody.status}`);
  assert.equal(ext.commands.length, 0);
  // An extension that does not list downloads.list.
  const old = await fakeExtension(env.wsUrl, env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Old Chrome' }).token, { methods: METHODS.filter(name => !name.startsWith('downloads.')) });
  try {
    const result = await get(`/downloads/d_1/file?browser=${encodeURIComponent(old.welcome.browser_id)}`);
    assert.equal(result.status, 400);
    assert.equal(json(result).error, 'UNKNOWN_METHOD');
  } finally { old.close(); }
});

test('the credential rules are those of the upload check', () => {
  const home = fs.mkdtempSync(path.join(work, 'home-'));
  const names = ['.env', '.env.local', 'id_rsa', 'id_ecdsa_sk', 'a.PEM', 'b.pfx', '.pypirc', 'Credentials.JSON', 'notes.txt', 'environment.txt', 'rsa.txt', 'id_rsa.pub'];
  for (const name of names) {
    const file = path.join(home, name);
    fs.writeFileSync(file, 'x');
    const refusedByUpload = (() => { try { checkUploadFiles([file], { home }); return false; } catch (error) { return /credential/.test(error.message); } })();
    const refusedByDownload = (() => { try { checkDownloadFile(entryFor(file), { home }); return false; } catch (error) { return /credential/.test(error.message); } })();
    assert.equal(refusedByDownload, refusedByUpload, name);
  }
  // A folder of keys under the home folder.
  for (const dir of ['.ssh', '.aws', '.tagent', path.join('.config', 'gh')]) {
    fs.mkdirSync(path.join(home, dir), { recursive: true });
    const file = path.join(home, dir, 'plain.txt');
    fs.writeFileSync(file, 'x');
    assert.throws(() => checkDownloadFile(entryFor(file), { home }), /credential/, dir);
  }
  assert.doesNotThrow(() => checkDownloadFile(entryFor(path.join(home, 'notes.txt')), { home }));
  assert.throws(() => checkDownloadFile(entryFor(path.join(home, 'notes.txt')), { home, maxBytes: 0 }), /larger than/);
});

// ── tcli browser download wait | list | get ──
const { spawn } = require('node:child_process');
const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const cwdFolder = fs.mkdtempSync(path.join(work, 'cwd-'));
function tcli(args, { cwd = cwdFolder } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, 'browser', ...args], {
      cwd,
      env: { PATH: process.env.PATH, HOME: work, TA_HOOK_URL: `${env.base}/hooks/terminal-activity?task=21&terminal=term-b`, TA_HOOK_TOKEN: TOKEN },
    });
    const out = [];
    const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
  });
}
const lastCommand = method => ext.commands.filter(command => command.method === method).at(-1);
const partFiles = () => fs.readdirSync(cwdFolder).filter(name => name.includes('.tcli-part-'));
const done = (extra = {}) => ({ download_id: 'd_17', tab_id: 12, session_key: 'k', url: 'https://acme.example/reports/q3.pdf', filename: 'q3.pdf', path: '/x/q3.pdf', mime: 'application/pdf', bytes_total: 214032, bytes_received: 214032, state: 'complete', error: null, danger: 'safe', started_at: 1, ended_at: 2, ...extra });

test('download wait: the three answers, the options sent, exit codes and --json', async () => {
  behaviourOf.set('downloads.wait', () => ({ download: done(), done: true }));
  let result = await tcli(['download', 'wait']);
  assert.deepEqual([result.code, result.out.trim()], [0, 'Downloaded q3.pdf (209 KB) · d_17']);
  const sent = lastCommand('downloads.wait');
  assert.equal(sent.params.timeout_ms, 30000);
  assert.equal(sent.params.tab_id, null, 'no --tab: the whole session');
  behaviourOf.set('downloads.wait', () => ({ download: done({ state: 'in_progress', bytes_received: 90000, ended_at: null }), done: false }));
  result = await tcli(['download', 'wait', '--tab', '12', '--timeout', '5000']);
  assert.deepEqual([result.code, result.out.trim()], [0, 'Still downloading q3.pdf (42%) · d_17; run it again']);
  assert.equal(lastCommand('downloads.wait').params.tab_id, 12);
  assert.equal(lastCommand('downloads.wait').params.timeout_ms, 5000);
  behaviourOf.set('downloads.wait', () => ({ download: done({ state: 'in_progress', bytes_total: null, bytes_received: 2048 }), done: false }));
  assert.match((await tcli(['download', 'wait'])).out, /Still downloading q3.pdf \(2\.0 KB so far\) · d_17; run it again/);
  // A download that waits for the person: its own line, exit 0, and --json keeps asking.
  behaviourOf.set('downloads.wait', () => ({ download: done({ state: 'in_progress', bytes_received: 90000, ended_at: null, asking: true }), done: false }));
  result = await tcli(['download', 'wait']);
  assert.deepEqual([result.code, result.out.trim()], [0, 'Waiting for the person to allow the download of q3.pdf · d_17; run it again']);
  assert.equal(JSON.parse((await tcli(['download', 'wait', '--json'])).out).download.asking, true);
  behaviourOf.set('downloads.wait', () => ({ download: done({ state: 'failed', error: 'NETWORK_FAILED' }), done: true }));
  result = await tcli(['download', 'wait']);
  assert.deepEqual([result.code, result.out.trim()], [1, 'Download failed: q3.pdf (NETWORK_FAILED) · d_17']);
  result = await tcli(['download', 'wait', '--json']);
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.out).download.error, 'NETWORK_FAILED');
  // A file name with terminal escapes is shown on one line without them.
  behaviourOf.set('downloads.wait', () => ({ download: done({ filename: 'a\u001b[31mred\nb.pdf' }), done: true }));
  result = await tcli(['download', 'wait']);
  assert.ok(!result.out.includes('\u001b'));
  assert.match(result.out, /Downloaded a \[31mred b.pdf/);
  // Nothing started: the extension's TIMEOUT.
  behaviourOf.set('downloads.wait', () => { throw Object.assign(new Error('No download started in this tab'), { code: 'TIMEOUT' }); });
  result = await tcli(['download', 'wait']);
  assert.notEqual(result.code, 0);
  assert.match(result.err, /No download started in this tab/);
  assert.equal((await tcli(['download', 'wait', '--timeout', '110001'])).code, 1);
  assert.equal((await tcli(['download', 'wait', 'extra'])).code, 1);
  assert.equal((await tcli(['download'])).code, 1);
  assert.equal((await tcli(['download', 'fly'])).code, 1);
  const help = await tcli(['help', 'downloads']);
  assert.match(help.out, /Downloads \(files your actions made the browser/);
  assert.match(help.out, /download get <id>/);
});

test('download list', async () => {
  behaviourOf.set('downloads.list', () => ({ downloads: [done(), done({ download_id: 'd_16', filename: 'old.zip', state: 'failed', error: 'NETWORK_FAILED', bytes_total: null, bytes_received: 0 }), done({ download_id: 'd_18', filename: 'big.iso', state: 'in_progress', bytes_received: 107016 })] }));
  const result = await tcli(['download', 'list', '--tab', '12']);
  assert.equal(result.code, 0);
  const lines = result.out.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^d_17\s+complete\s+209 KB\s+q3\.pdf\s+https:\/\/acme\.example\/reports\/q3\.pdf$/);
  assert.match(lines[1], /^d_16\s+failed NETWORK_FAILED\s+-\s+old\.zip/);
  assert.match(lines[2], /^d_18\s+50%\s+209 KB\s+big\.iso/);
  assert.equal(lastCommand('downloads.list').params.tab_id, 12);
  assert.equal(JSON.parse((await tcli(['download', 'list', '--json'])).out).downloads.length, 3);
  assert.equal(lastCommand('downloads.list').params.tab_id, null);
  behaviourOf.set('downloads.list', () => ({ downloads: [] }));
  assert.match((await tcli(['download', 'list'])).out, /^No downloads for this session/);
});

test('download get: the name, -o, --force, the part file, hostile names, errors', async () => {
  const bytes = crypto.randomBytes(100 * 1024 + 3);
  const file = write('source.bin', bytes);
  entries.d_17 = entryFor(file, { download_id: 'd_17', filename: 'q3.pdf' });
  // The downloaded name in the working folder.
  let result = await tcli(['download', 'get', 'd_17']);
  assert.deepEqual([result.code, result.out.trim()], [0, 'Saved q3.pdf (100 KB)']);
  const saved = path.join(cwdFolder, 'q3.pdf');
  assert.ok(fs.readFileSync(saved).equals(bytes));
  assert.deepEqual(partFiles(), [], 'the part file is gone');
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  // An existing file is refused without --force and left alone.
  fs.writeFileSync(saved, 'mine');
  result = await tcli(['download', 'get', 'd_17']);
  assert.equal(result.code, 1);
  assert.match(result.err, /q3\.pdf exists; add --force/);
  assert.equal(fs.readFileSync(saved, 'utf8'), 'mine');
  assert.deepEqual(partFiles(), []);
  result = await tcli(['download', 'get', 'd_17', '--force']);
  assert.equal(result.code, 0);
  assert.ok(fs.readFileSync(saved).equals(bytes));
  // -o: a file, a folder, --json.
  result = await tcli(['download', 'get', 'd_17', '-o', 'copy.bin']);
  assert.equal(result.out.trim(), 'Saved copy.bin (100 KB)');
  fs.mkdirSync(path.join(cwdFolder, 'in'));
  assert.equal((await tcli(['download', 'get', 'd_17', '-o', 'in'])).out.trim(), 'Saved in/q3.pdf (100 KB)');
  result = await tcli(['download', 'get', 'd_17', '-o', 'json.bin', '--json']);
  assert.deepEqual(JSON.parse(result.out), { download_id: 'd_17', file: path.join(cwdFolder, 'json.bin'), size: bytes.length, filename: 'q3.pdf' });
  // Hostile names: a leading dot, control characters, a very long name.
  for (const hostile of ['.bashrc', '.', 'a\u001b[0mb.pdf', `${'n'.repeat(250)}.pdf`]) {
    entries.d_17 = entryFor(file, { download_id: 'd_17', filename: hostile });
    result = await tcli(['download', 'get', 'd_17']);
    assert.equal(result.code, 0, JSON.stringify(hostile));
    assert.equal(result.out.trim(), 'Saved download-d_17 (100 KB)', JSON.stringify(hostile));
    fs.rmSync(path.join(cwdFolder, 'download-d_17'));
  }
  // A name with separators is cut to its last part by the route; it cannot leave the folder.
  entries.d_17 = entryFor(file, { download_id: 'd_17', filename: '../../outside.txt' });
  assert.equal((await tcli(['download', 'get', 'd_17'])).out.trim(), 'Saved outside.txt (100 KB)');
  assert.ok(!fs.existsSync(path.join(work, '..', 'outside.txt')));
  // Errors: not ready (exit 1, with its hint), not found (exit 3), a bad id.
  entries.d_17 = entryFor(file, { download_id: 'd_17', state: 'in_progress' });
  result = await tcli(['download', 'get', 'd_17']);
  assert.equal(result.code, 1);
  assert.match(result.err, /DOWNLOAD_NOT_READY/);
  assert.match(result.err, /tcli browser download wait/);
  result = await tcli(['download', 'get', 'd_99']);
  assert.equal(result.code, 3);
  assert.match(result.err, /DOWNLOAD_NOT_FOUND/);
  assert.match(result.err, /tcli browser download list/);
  assert.equal((await tcli(['download', 'get', 'q3.pdf'])).code, 1);
  assert.equal((await tcli(['download', 'get'])).code, 1);
  assert.deepEqual(partFiles(), []);
});
