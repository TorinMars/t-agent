// The Recent row of a phone ("Recent row" in docs/design/session-switcher.md): the two characters of a tile, the order of the tiles, when there is a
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
const rowsModule = import('../scripts/h5-shell/recent-rows.mjs');

const row = (key, name, taskTitle = 'T-Agent') => ({ key, name, taskTitle });
const labelsOf = async list => { const { tileLabels } = await rulesModule; const labels = tileLabels(list); return list.map(entry => labels.get(entry.key)); };

test('a tile reads the first two characters of the name, in any language', async () => {
  assert.deepEqual(await labelsOf([row('a', 'Chat one'), row('b', ' - [x] build')]), ['Ch', 'xb'], 'spaces and punctuation are skipped');
  assert.deepEqual(await labelsOf([row('a', '\u4fee\u590d\u767b\u5f55'), row('b', '🚀 deploy'), row('c', 'é́clair'), row('d', '🇯🇵 trip'), row('e', '👩‍💻 work')]),
    ['\u4fee\u590d', '🚀d', 'é́c', '🇯🇵t', '👩‍💻w'], 'by grapheme: a letter with its marks and an emoji with its parts count as one');
  assert.deepEqual(await labelsOf([row('a', '***', 'Docs'), row('b', '', '')]), ['Do', '?'], 'a name with nothing to read takes the task\'s');
});

const sizes = { slop: 8, open: 96, openShare: 0.25, flick: 16 };

test('a drag on the row is a pull only when it is claimed upward', async () => {
  const { claimPull } = await rulesModule;
  const at = move => claimPull({ ...move, sizes });
  assert.equal(at({ up: 5 }), null, 'not decided yet');
  assert.equal(at({ up: 8 }), 'pull');
  assert.equal(at({ up: 40, dx: 30 }), 'pull', 'mostly upward');
  assert.equal(at({ up: 20, dx: 30 }), 'drop', 'the row\'s scroll');
  assert.equal(at({ up: -12 }), 'drop', 'downward');
  assert.equal(at({ up: 2, lifted: true }), 'drop', 'a tap');
  assert.equal(at({ up: 26, lifted: true }), 'pull', 'a flick seen only at its end');
});

test('a let-go opens past the smaller of 96px and a quarter of the way, or by a quick flick up; else it goes back', async () => {
  const { releasePull } = await rulesModule;
  const at = move => releasePull({ ...move, sizes });
  assert.equal(at({ distance: 95, travel: 500 }), 'back');
  assert.equal(at({ distance: 96, travel: 500 }), 'open');
  assert.equal(at({ distance: 49, travel: 200 }), 'back', 'a short sheet: a quarter of the way');
  assert.equal(at({ distance: 50, travel: 200 }), 'open');
  assert.equal(at({ distance: 95 }), 'back', 'the chunk is not there: the travel is not known');
  assert.equal(at({ distance: 96 }), 'open');
  assert.equal(at({ distance: 16, travel: 500, velocity: 0.5 }), 'open', 'a flick');
  assert.equal(at({ distance: 15, travel: 500, velocity: 2 }), 'back', 'too little to be a flick');
  assert.equal(at({ distance: 300, travel: 500, velocity: -0.5 }), 'back', 'flicked down again');
});

test('the place of the sheet follows the finger between the row and open, and the row copy shows its share', async () => {
  const { pullOffset, rowShare, fadeThrough, createPull } = await rulesModule;
  assert.deepEqual([1, 0.75, 0.5, 0.25, 0].map(share => Object.values(fadeThrough(share))), [[1, 0], [0.5, 0], [0, 0], [0, 0.5], [0, 1]], 'the copy goes before the header comes');
  assert.deepEqual([0, 100, 500, -20].map(distance => pullOffset(distance, 400)), [400, 300, 0, 400]);
  assert.deepEqual([400, 200, 0].map(offset => rowShare(offset, 400)), [1, 0.5, 0]);
  assert.equal(rowShare(0, 0), 0);
  const pull = createPull();
  pull.move(40);
  assert.deepEqual([pull.attached, pull.travel(), pull.distance], [false, null, 40], 'moves before the sheet is there are kept');
  const seen = [];
  const detach = pull.attach({ travel: () => 300, move: distance => seen.push(distance), open: () => seen.push('open') });
  pull.move(-5);
  pull.open();
  assert.deepEqual([pull.attached, pull.travel(), seen], [true, 300, [0, 'open']]);
  detach();
  assert.equal(pull.attached, false);
});

test('tiles that would read the same are told apart', async () => {
  assert.deepEqual(await labelsOf([row('a', 'Claude', 'Payments'), row('b', 'Claude', '\u7f51\u7ad9\u6539\u7248'), row('c', 'Build')]), ['Pa', '\u7f51\u7ad9', 'Bu'], 'a shared name: the task\'s two');
  assert.deepEqual(await labelsOf([row('a', 'Deploy web'), row('b', 'Debug API')]), ['Db', 'DI'], 'the first and the last of the name');
  assert.deepEqual(await labelsOf([row('a', 'Claude', 'SELF'), row('b', 'Claude', 'SELF'), row('c', 'C1 notes')]), ['C2', 'C3', 'C1'], 'the same name in one task: a number, skipping one already taken');
});

test('the order of the tiles is that of the Recent list, the shown session first', async () => {
  const { recentRows } = await rowsModule;
  const list = ['a', 'b', 'c'].map(id => ({ sourceKey: 'local', taskId: '1', terminalId: id, title: id, agent: 'claude' }));
  const order = (entries, shown) => recentRows(entries, { shown: shown && { sourceKey: 'local', taskId: 1, terminalId: shown } }).map(entry => entry.terminalId);
  assert.deepEqual(order(list, 'a'), ['a', 'b', 'c']);
  assert.deepEqual(order(list, 'c'), ['c', 'a', 'b'], 'a switch brings it to the front at once, before the list is noted');
  assert.deepEqual(order([list[1], list[0], list[2]], 'a'), ['a', 'b', 'c'], 'another device changes the others only');
});

test('a tile keeps its number when the order changes', async () => {
  const { tileLabels } = await rulesModule;
  const claude = key => row(key, 'Claude', 'SELF');
  const given = new Map();
  const of = list => Object.fromEntries(tileLabels(list, given));
  assert.deepEqual(of([claude('b'), claude('a')]), { a: 'C1', b: 'C2' }, 'by key, not by place');
  assert.deepEqual(of([claude('a'), claude('b')]), { a: 'C1', b: 'C2' });
  assert.deepEqual(of([claude('0'), claude('b'), claude('a')]), { a: 'C1', b: 'C2', 0: 'C3' }, 'a new one takes no number away');
  assert.deepEqual(of([claude('0'), claude('b')]), { b: 'C2', 0: 'C3' }, 'one that is gone leaves the others theirs');
  assert.deepEqual(of([claude('0'), row('n', 'C2 notes'), claude('b')]), { b: 'C1', 0: 'C3', n: 'C2' }, 'a number another tile reads is given up');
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
