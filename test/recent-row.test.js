// The Recent row of a phone ("Recent row" in docs/design/session-switcher.md): the two characters of a tile, the order the tiles keep, when there is a
// row, the fan without its Recent button, and the route a spoken message goes through (routes/session-voice.js over services/session-messages.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createSessionMessages } = require('../services/session-messages');
const { createSessionVoiceRouter } = require('../routes/session-voice');

const rulesModule = import('../scripts/h5-shell/recent-row.mjs');
const fanModule = import('../scripts/h5-shell/fan-actions.mjs');

const row = (key, name, taskTitle = 'T-Agent') => ({ key, name, taskTitle });
const labelsOf = async list => { const { tileLabels } = await rulesModule; const labels = tileLabels(list); return list.map(entry => labels.get(entry.key)); };

test('a tile reads the first two characters of the name, in any language', async () => {
  assert.deepEqual(await labelsOf([row('a', 'Chat one'), row('b', ' - [x] build')]), ['Ch', 'xb'], 'spaces and punctuation are skipped');
  assert.deepEqual(await labelsOf([row('a', '\u4fee\u590d\u767b\u5f55'), row('b', '🚀 deploy'), row('c', 'é́clair'), row('d', '🇯🇵 trip'), row('e', '👩‍💻 work')]),
    ['\u4fee\u590d', '🚀d', 'é́c', '🇯🇵t', '👩‍💻w'], 'by grapheme: a letter with its marks and an emoji with its parts count as one');
  assert.deepEqual(await labelsOf([row('a', '***', 'Docs'), row('b', '', '')]), ['Do', '?'], 'a name with nothing to read takes the task\'s');
});

test('tiles that would read the same are told apart', async () => {
  assert.deepEqual(await labelsOf([row('a', 'Claude', 'Payments'), row('b', 'Claude', '\u7f51\u7ad9\u6539\u7248'), row('c', 'Build')]), ['Pa', '\u7f51\u7ad9', 'Bu'], 'a shared name: the task\'s two');
  assert.deepEqual(await labelsOf([row('a', 'Deploy web'), row('b', 'Debug API')]), ['Db', 'DI'], 'the first and the last of the name');
  assert.deepEqual(await labelsOf([row('a', 'Claude', 'SELF'), row('b', 'Claude', 'SELF'), row('c', 'C1 notes')]), ['C2', 'C3', 'C1'], 'the same name in one task: a number, skipping one already taken');
});

test('the tiles keep their places while the page is open', async () => {
  const { stableOrder } = await rulesModule;
  const at = (key, lastUsed) => ({ key, lastUsed });
  assert.deepEqual(stableOrder([], [at('a', 3), at('b', 2)], { openedAt: 10 }), ['a', 'b']);
  assert.deepEqual(stableOrder(['a', 'b'], [at('b', 2), at('a', 1)], { openedAt: 10, frozen: false }), ['b', 'a'], 'before the shared list is there the row follows it');
  assert.deepEqual(stableOrder(['a', 'b', 'c'], [at('c', 20), at('a', 3), at('b', 2)], { openedAt: 10 }), ['a', 'b', 'c'], 'a switch moves nothing');
  assert.deepEqual(stableOrder(['a', 'b'], [at('n', 20), at('a', 3), at('b', 2)], { openedAt: 10 }), ['n', 'a', 'b'], 'a new one joins at the left end');
  assert.deepEqual(stableOrder(['a', 'b', 'c'], [at('a', 3), at('c', 1)], { openedAt: 10 }), ['a', 'c'], 'one that is gone leaves');
  assert.deepEqual(stableOrder(['a', 'c'], [at('a', 3), at('old', 2), at('c', 1)], { openedAt: 10 }), ['a', 'old', 'c'], 'one that answered late goes where the list has it');
});

test('there is a row in touch input mode with two sessions or more; the fan has no Recent button there', async () => {
  const { rowShown, voiceTarget } = await rulesModule;
  assert.deepEqual([rowShown({ input: 'touch', count: 2 }), rowShown({ input: 'touch', count: 1 }), rowShown({ input: 'pointer', count: 5 })], [true, false, false]);
  const { fanEnv } = await fanModule;
  const ui = input => ({ get: () => ({ input, recent: [] }), actions: { openSwitcher() {} } });
  assert.deepEqual([fanEnv(ui('touch'), null).sessions, fanEnv(ui('pointer'), null).sessions], [false, true]);
  const sources = [{ key: 'local' }, { key: 'remote:7', instanceId: 'engine-b' }, { key: 'remote:8' }];
  assert.deepEqual(['local', 'remote:7', 'remote:8'].map(sourceKey => voiceTarget({ sourceKey, taskId: 3, terminalId: 't-1' }, sources)), ['3:t-1', 'engine-b/3:t-1', null]);
});

test('a touch screen has no menu that names Recent sessions', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.match(read('scripts/h5-shell/Terminal.jsx'), /state\.chat \|\| phone \? null : <IconButton\s+id="h5-cycle"/, 'the Recent button only with a pointer');
  // A chat's only menu with "Recent sessions" is the right click's, which a touch screen does not have.
  assert.match(read('scripts/h5-shell/Terminal.jsx'), /openLineMenu = block && pointer \?/);
  assert.match(read('scripts/h5-shell/ChatComposer.jsx'), /item\('h5-chat-add-recent'/);
});

test('a spoken message reaches the session as it was said; never a plain shell', async t => {
  const typed = [];
  const directory = { list: () => [['chat', 'claude'], ['shell', 'shell']].map(([id, agent]) => ({ task_id: 1, task_title: 'Work', task_archived: false, terminal_id: id, title: id, agent, state: 'idle', conversation: null })) };
  const delivery = { start(order, hooks) { typed.push({ id: order.terminal_id, text: order.text, wait: order.busy_wait_min }); setImmediate(() => hooks.onEnd({ state: 'sent', terminal_id: order.terminal_id })); return { cancel() {} }; } };
  const messages = createSessionMessages({ directory, delivery, identity: () => ({ instance_id: 'engine-a', name: 'A' }), peers: () => [], log: { warn() {} } });
  const app = express();
  app.use('/api/session-voice', createSessionVoiceRouter({ messages, caller: () => ({ owner: 'me', task_id: 0, terminal_id: 'page' }) }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = async (method, route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/session-voice${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  const sent = await call('POST', '/send', { target: '1:chat', text: '\u8dd1\u4e00\u4e0b\u6d4b\u8bd5' });
  assert.deepEqual([sent.status, sent.body.state], [202, 'sent']);
  assert.deepEqual(typed, [{ id: 'chat', text: '\u8dd1\u4e00\u4e0b\u6d4b\u8bd5', wait: 240 }], 'exactly the text, no origin line; it waits for a busy session');
  assert.equal((await call('GET', `/runs/${sent.body.run_id}`)).body.state, 'sent');
  assert.equal((await call('GET', '/runs/sm_0000000000000000')).body.error, 'RUN_NOT_FOUND');
  assert.equal((await call('POST', '/send', { target: '1:shell', text: 'ls', shell: true })).body.error, 'SESSION_SHELL');
  assert.equal((await call('POST', '/send', { target: 'Work', text: 'x' })).body.error, 'INVALID_TARGET', 'a session is named by its ids only');
  assert.equal(typed.length, 1);
});
