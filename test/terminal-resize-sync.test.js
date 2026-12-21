// "Resizing in step with the PTY" in docs/design/terminals.md: a page that speaks the binary protocol gets `resize_sync` in the history and a `resized` frame for
// every `resize`, in the output stream exactly where the server's snapshot changes size (the output before it was written for the old size, the output after it for
// the new one). A page without proto=2 gets neither. The remote proxy passes the frame through. Only the PTY is a fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-resize-sync-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'resize-sync-test-secret-resize-sync-test-secret';
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
const shells = [];
const stubModule = (name, exports) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
stubModule('../lib/node-pty-runtime', { repairSpawnHelperPermissions() {} });
stubModule('node-pty', { spawn(shell, args, options) {
  const pty = { pid: process.pid, options, sizes: [], killed: false, onData(fn) { this.data = fn; }, onExit(fn) { this.exit = fn; }, write() {}, pause() {}, resume() {}, resize(cols, rows) { this.sizes.push([cols, rows]); }, kill() { this.killed = true; this.exit?.(); } };
  shells.push(pty);
  return pty;
} });
const db = require('../db');
const WebSocket = require('ws');
const express = require('express');
const { createAccessToken } = require('../services/engine-auth');
const { encryptToken } = require('../lib/token-crypto');
const { consumeTerminalTicket } = require('../services/terminal-tickets');
const engineTasks = require('../services/engine-tasks');
const terminal = require('../routes/terminal');
const { handleRemoteTerminalUpgrade } = require('../services/remote-terminal-proxy');

const servers = [];
test.after(async () => {
  for (const row of db.prepare('SELECT id FROM tasks').all()) terminal.closeTaskTerminals(row.id);
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); })));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
const listen = server => new Promise(resolve => { servers.push(server); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// Collects what a page socket receives: control frames (binary JSON) and output text, in order.
function collect(ws) {
  const frames = [];
  ws.on('message', (data, binary) => { frames.push(binary ? { control: JSON.parse(data.toString()) } : { text: data.toString() }); });
  return frames;
}
const until = async (check, what) => {
  for (let i = 0; i < 200 && !check(); i += 1) await wait(10);
  assert.ok(check(), what);
};
const resize = (ws, cols, rows) => ws.send(Buffer.from(JSON.stringify({ type: 'resize', cols, rows })), { binary: true });

async function setup() {
  const engineApp = express();
  engineApp.use(express.json());
  engineApp.use('/v1', require('../routes/engine-v1'));
  const engineServer = http.createServer(engineApp);
  const engineWss = new WebSocket.Server({ noServer: true });
  engineServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://engine.local');
    const match = url.pathname.match(/^\/v1\/terminal-sessions\/(\d+)\/stream$/);
    const authorization = match && consumeTerminalTicket(url.searchParams.get('ticket'));
    if (!authorization) { socket.destroy(); return; }
    engineWss.handleUpgrade(req, socket, head, ws => terminal.handleWs(ws, req, { login: authorization.principalId }, authorization.taskId, authorization.terminalId));
  });
  const enginePort = await listen(engineServer);
  const token = createAccessToken(db, { principalId: 'owner' }).token;
  const remoteId = db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)')
    .run('owner', 'engine', `http://127.0.0.1:${enginePort}`, encryptToken(token, process.env.SESSION_SECRET)).lastInsertRowid;
  const task = engineTasks.createTask('owner', { title: 'resize sync' });
  const terminalId = terminal.createTerminal(task.id).terminal_id;
  const gateway = http.createServer();
  const wss = new WebSocket.Server({ noServer: true });
  gateway.on('upgrade', (req, socket, head) => {
    if (req.url.startsWith('/direct')) { wss.handleUpgrade(req, socket, head, ws => terminal.handleWs(ws, req, { login: 'owner' }, task.id, terminalId)); return; }
    void handleRemoteTerminalUpgrade(req, socket, head, wss, { login: 'owner' });
  });
  const port = await listen(gateway);
  return { task, terminalId, remoteId, port };
}

test('proto=2: resize_sync in the history, a resized frame between the output for the old and the new size; older pages get neither', async () => {
  const { task, terminalId, port } = await setup();
  const pty = () => shells.at(-1);
  // A page that speaks the binary protocol.
  const page = new WebSocket(`ws://127.0.0.1:${port}/direct?taskId=${task.id}&terminalId=${terminalId}&clientId=a&proto=2`);
  const frames = collect(page);
  await until(() => frames.some(f => f.control?.type === 'history'), 'the history');
  const history = frames.find(f => f.control?.type === 'history').control;
  assert.equal(history.resize_sync, true);
  // Output for the old size, the resize, output for the new size: the frame sits between them.
  pty().data('OLD-1\r\n');
  await until(() => frames.some(f => f.text === 'OLD-1\r\n'), 'old output');
  resize(page, 61, 17);
  await until(() => pty().sizes.at(-1)?.[0] === 61, 'the PTY got the size'); // the program answers after it
  pty().data('NEW-1\r\n');
  await until(() => frames.some(f => f.text === 'NEW-1\r\n') && frames.some(f => f.control?.type === 'resized'), 'resized and new output');
  const order = frames.filter(f => f.text || f.control?.type === 'resized').map(f => f.text || `resized ${f.control.cols}x${f.control.rows}`);
  assert.deepEqual(order, ['OLD-1\r\n', 'resized 61x17', 'NEW-1\r\n']);
  assert.deepEqual(pty().sizes.at(-1), [61, 17]);
  // Every resize is answered, in order, also one that changes nothing.
  resize(page, 61, 17);
  resize(page, 70, 20);
  await until(() => frames.filter(f => f.control?.type === 'resized').length === 3, 'one frame per resize');
  assert.deepEqual(frames.filter(f => f.control?.type === 'resized').map(f => [f.control.cols, f.control.rows]), [[61, 17], [61, 17], [70, 20]]);
  // A size that is refused gets no answer.
  resize(page, 0, 5);
  await wait(100);
  assert.equal(frames.filter(f => f.control?.type === 'resized').length, 3);
  // A new connection of the same terminal: the history carries the size, and the resize that came first says nothing.
  page.close();
  await wait(100);
  const again = new WebSocket(`ws://127.0.0.1:${port}/direct?taskId=${task.id}&terminalId=${terminalId}&clientId=a&proto=2`);
  const framesAgain = collect(again);
  await until(() => framesAgain.some(f => f.control?.type === 'history'), 'the history of the new connection');
  const second = framesAgain.find(f => f.control?.type === 'history').control;
  assert.deepEqual([second.cols, second.rows], [70, 20]);
  again.close();
  await wait(100);
  // An older page (no proto=2): text history, no resize_sync, no frame (a JSON text frame would be typed into the shell by an old page).
  const old = new WebSocket(`ws://127.0.0.1:${port}/direct?taskId=${task.id}&terminalId=${terminalId}&clientId=b`);
  const oldFrames = [];
  old.on('message', data => oldFrames.push(data.toString()));
  await until(() => oldFrames.length > 0, 'the old history');
  assert.ok(!oldFrames[0].includes('resize_sync'));
  old.send(JSON.stringify({ type: 'resize', cols: 90, rows: 30 }));
  await until(() => pty().sizes.at(-1)?.[0] === 90, 'the resize is applied');
  await wait(100);
  assert.ok(!oldFrames.some(text => text.includes('resized')), 'no resized frame for an older page');
  old.close();
});

test('the remote proxy passes resize_sync and the resized frame through', async () => {
  const { task, terminalId, remoteId, port } = await setup();
  const page = new WebSocket(`ws://127.0.0.1:${port}/api/remote-servers/${remoteId}/terminal/ws?taskId=${task.id}&terminalId=${terminalId}&clientId=page&proto=2`);
  const frames = collect(page);
  await until(() => frames.some(f => f.control?.type === 'history'), 'the history');
  assert.equal(frames.find(f => f.control?.type === 'history').control.resize_sync, true);
  resize(page, 77, 21);
  await until(() => frames.some(f => f.control?.type === 'resized'), 'the resized frame through the proxy');
  assert.deepEqual([frames.find(f => f.control?.type === 'resized').control.cols, frames.find(f => f.control?.type === 'resized').control.rows], [77, 21]);
  page.close();
});
