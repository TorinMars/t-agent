// Mind map topics bound to agent sessions (docs/design/mind-map-session-links.md): the topic's fields (scripts/mindmap/doc.mjs), who a topic sends to and
// what is sent (scripts/mindmap/session-send.mjs), the save guard of services/mindmap.js, two devices sending at once (services/mindmap-merge.js), the page's
// resolver (scripts/h5-shell/map-session-links.mjs), the page's endpoint over the real message service and delivery (routes/mindmap-sessions.js) and that the
// endpoint is behind the login.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const { createMindmapService } = require('../services/mindmap');
const { decide } = require('../services/mindmap-merge');
const { createSessionMessages, PERSON_LIMITS } = require('../services/session-messages');
const { createPromptDelivery } = require('../services/prompt-delivery');
const { cleanStart } = require('../services/attention-prompt-host');
const { createMindmapSessionRouter } = require('../routes/mindmap-sessions');
const { mapOriginLine } = require('../lib/map-session-link');
const { serverEnv } = require('../test-support/agent-homes');

const docModule = import('../scripts/mindmap/doc.mjs');
const sendModule = import('../scripts/mindmap/session-send.mjs');
const pageModule = import('../scripts/h5-shell/map-session-links.mjs');

const topic = (id, extra = {}, children = []) => ({ id, topic: id, ...extra, children });
const REF = { instance: 'engine-a', task: 3, terminal: 't-1' };
const AT = '2026-12-23T08:00:00.000Z';

test('session and sent are kept when well formed, dropped otherwise; copies lose them', async () => {
  const { sanitizeDoc, plainDoc, withoutTaskLinks } = await docModule;
  const bad = [{ ...REF, task: '3' }, { ...REF, task: 0 }, { ...REF, instance: 'a b' }, { ...REF, terminal: '../x' }, { instance: 'a', task: 1 }, 'a/1:t', null];
  const badSent = [{ at: 'yesterday' }, { at: 5 }, {}, 'x', { at: '2026-13-45T99:00:00Z' }];
  const doc = sanitizeDoc({ nodeData: topic('root', { session: { ...REF, name: 'extra' }, sent: { at: AT, by: 'x' }, task: { instance: 'm', id: 1 } },
    [...bad.map((session, i) => topic(`b${i}`, { session })), ...badSent.map((sent, i) => topic(`s${i}`, { sent }))]) });
  const root = plainDoc(doc).nodeData;
  assert.deepEqual([root.session, root.sent, root.task], [REF, { at: AT }, { instance: 'm', id: 1 }], 'a topic may have a task link and a session');
  assert.ok(root.children.every(node => !('session' in node) && !('sent' in node)));
  assert.deepEqual(withoutTaskLinks(topic('p', { session: REF }, [topic('c', { sent: { at: AT }, note: 'n' })])), topic('p', {}, [topic('c', { note: 'n' })]));
});

test('the nearest bound topic on the way to the root, the topic itself included', async () => {
  const { boundTopic } = await sendModule;
  const root = topic('root', { session: REF });
  const mid = topic('mid');
  const near = topic('near', { session: { ...REF, terminal: 't-2' } });
  assert.equal(boundTopic([root, mid]), root);
  assert.equal(boundTopic([root, near, mid]), near);
  assert.equal(boundTopic([root, near]), near);
  assert.equal(boundTopic([topic('a'), topic('b')]), null);
});

test('the message: plain text, note, outline; sent ones left out of "Send subtopics" only; Chinese', async () => {
  const { buildMessage, hasUnsent, SEND_MAX } = await sendModule;
  const node = { id: 'w', topic: '**Release** `v2`', note: 'Before Friday.\n\nAsk first.', children: [
    topic('a', { topic: '\u5199\u53d1\u5e03\u8bf4\u660e', note: '\u4e2d\u6587\u5907\u6ce8\n\u7b2c\u4e8c\u884c' }, [topic('a1', { topic: 'Draft' })]),
    topic('b', { topic: 'Done already', sent: { at: AT } }, [topic('b1', { topic: 'Added later' })]),
    topic('c', { topic: 'Tag it' }),
  ] };
  const whole = buildMessage(node, { mode: 'topic' });
  assert.equal(whole.text, 'Release v2\n\nBefore Friday.\n\nAsk first.\n\n- \u5199\u53d1\u5e03\u8bf4\u660e\n  \u4e2d\u6587\u5907\u6ce8\n  \u7b2c\u4e8c\u884c\n  - Draft\n- Done already\n  - Added later\n- Tag it');
  assert.deepEqual(whole.ids, ['w', 'a', 'a1', 'b', 'b1', 'c'], 'sent on purpose: the sent ones are in it');
  assert.deepEqual(buildMessage(node, { mode: 'topic', subtopics: false }), { text: 'Release v2\n\nBefore Friday.\n\nAsk first.', ids: ['w'] });
  const rest = buildMessage(node, { mode: 'subtopics' });
  assert.equal(rest.text, 'Release v2\n\n- \u5199\u53d1\u5e03\u8bf4\u660e\n  \u4e2d\u6587\u5907\u6ce8\n  \u7b2c\u4e8c\u884c\n  - Draft\n- Added later\n- Tag it', 'what is under a sent topic and not sent takes its place');
  assert.deepEqual(rest.ids, ['a', 'a1', 'b1', 'c']);
  assert.equal(hasUnsent(node), true);
  const none = topic('w', {}, [topic('x', { sent: { at: AT } })]);
  assert.deepEqual(buildMessage(none, { mode: 'subtopics' }), { text: '', ids: [] });
  assert.equal(hasUnsent(none), false);
  assert.equal(SEND_MAX, 20000);
  assert.ok(buildMessage(topic('w', { note: 'x'.repeat(SEND_MAX) }), {}).text.length > SEND_MAX, 'the builder clips nothing: the dialog refuses');
});

test('the save guard keeps session and sent for a client without the feature', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-sessions-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const service = createMindmapService({ dataDir, log: () => {} });
  const made = await service.create({ title: 'm', data: { nodeData: topic('root', {}, [topic('a', { session: REF, sent: { at: AT }, task: { instance: 'm', id: 1 } })]) } });
  let revision = 1;
  const save = async features => {
    await service.update(made.id, { revision, data: { nodeData: topic('root', {}, [topic('a')]) }, ...(features ? { features } : {}) });
    revision += 1;
    return (await service.get(made.id)).data.nodeData.children[0];
  };
  let stored = await save(['task']); // an editor that knows task links and not sessions
  assert.deepEqual([stored.session, stored.sent, stored.task], [REF, { at: AT }, undefined]);
  stored = await save(['task', 'session']);
  assert.deepEqual([stored.session, stored.sent], [undefined, undefined], 'removed on purpose');
});

test('two devices send different subtopics at once: the newer map wins and the other mark is kept in the conflict copy', () => {
  const data = (a, b) => ({ nodeData: topic('root', { session: REF }, [topic('a', a ? { sent: { at: AT } } : {}), topic('b', b ? { sent: { at: AT } } : {})]) });
  const entry = (mapData, vv, at, by) => ({ kind: 'map', id: '11111111-1111-4111-8111-111111111111', title: 'm', data: mapData, revision: 2, created_at: AT, updated_at: AT, sync: { vv, at, by, by_name: by } });
  const result = decide(entry(data(true, false), { a: 2, b: 1 }, 10, 'a'), entry(data(false, true), { a: 1, b: 2 }, 20, 'b'));
  assert.ok(result.store.data.nodeData.children[1].sent);
  assert.ok(result.copy.data.nodeData.children[0].sent, 'the merge is per map: the losing send is in the copy, not lost');
});

test('the page: the live activity and the state of a reference', async () => {
  const { liveState, sessionView, lookup } = await pageModule;
  const sources = [{ key: 'local', instanceId: 'engine-a', offline: false }];
  const tasks = [{ source: 'local', id: 3, sessionStates: { 't-1': 'select' } }];
  assert.equal(liveState(REF, { tasks, sources }), 'select');
  assert.equal(liveState({ ...REF, terminal: 'other' }, { tasks, sources }), 'idle');
  assert.equal(liveState({ ...REF, task: 9 }, { tasks, sources }), null);
  const open = [{ source: 'local', id: 3, sessions: { note: null, rows: [{ kind: 'terminal', id: 't-1', status: 'running', waiting: null }] } }];
  assert.equal(liveState(REF, { tasks: open, sources }), 'running');
  const entry = { ...REF, engine: 'A', task_title: 'Work', title: '', state: 'stopped', ui: 'chat', asking: false };
  assert.deepEqual([sessionView(entry, null).activity, sessionView(entry, null).running, sessionView(entry, null).name, sessionView(entry, null).view], ['idle', false, 'Work', 'chat']);
  assert.deepEqual([sessionView(entry, 'running').activity, sessionView(entry, 'running').running], ['working', true]);
  assert.deepEqual([sessionView(entry, 'waiting').activity, sessionView(entry, 'waiting').asking], ['needs', false], 'a finished turn takes a message');
  assert.deepEqual([sessionView(entry, 'accept').activity, sessionView(entry, 'accept').asking], ['needs', true]);
  const data = { engines: [{ instance_id: 'engine-a', online: true }, { instance_id: 'engine-b', online: false, error: 'ENGINE_OFFLINE' }, { instance_id: 'engine-c', online: true, error: 'ENGINE_NEEDS_UPDATE' }], sessions: [{ ...REF }] };
  assert.equal(lookup(REF, null).state, 'loading');
  assert.equal(lookup(REF, data, sources).state, 'ok');
  assert.equal(lookup({ ...REF, terminal: 'gone' }, data, sources).state, 'missing');
  assert.equal(lookup({ ...REF, instance: 'engine-b' }, data, sources).state, 'offline');
  assert.equal(lookup({ ...REF, instance: 'engine-c' }, data, sources).state, 'unsupported');
  assert.equal(lookup({ ...REF, instance: 'engine-z' }, data, sources).state, 'offline');
});

test('the origin line of a mind map and the longer limit of the prompt host', () => {
  assert.equal(mapOriginLine({ map_title: 'Plan "A"\n', topic_text: '\u53d1\u5e03\u0007\u5de5\u4f5c' }), '[From the mind map "Plan \'A\'", topic "\u53d1\u5e03 \u5de5\u4f5c"]');
  assert.equal(cleanStart({ task_id: 1, terminal_id: 't', text: 'x'.repeat(20500) }).text.length, 20500);
  assert.throws(() => cleanStart({ task_id: 1, terminal_id: 't', text: 'x'.repeat(21001) }), /1 to 21000/);
});

test('the page endpoint: list, send through the delivery, refusals, a busy session waits', async t => {
  const terms = { 't-idle': { state: 'idle', agent: 'claude' }, 't-busy': { state: 'busy', agent: 'claude' }, 't-chat': { state: 'idle', agent: 'claude', ui: 'chat' }, 't-shell': { state: 'idle', agent: 'shell' }, 't-old': { state: 'deleted', agent: 'claude' } };
  const typed = [];
  const delivery = createPromptDelivery({ pollMs: 10, sessions: {
    taskState: () => 'ok', inspect: (task, id) => ({ state: terms[id].state, agent: terms[id].agent }), conversationExists: () => false,
    openSession: () => { throw new Error('no'); }, startTerminal: () => false, send: (task, id, text) => { typed.push({ id, text }); return true; }, agentSession: () => null,
  } });
  const directory = { list: () => Object.entries(terms).map(([id, entry]) => ({ task_id: 1, task_title: 'Work', task_archived: false, terminal_id: id, title: id, agent: entry.agent, state: entry.state, conversation: null, ...(entry.ui ? { ui: entry.ui } : {}) })) };
  const messages = createSessionMessages({ directory, delivery, identity: () => ({ instance_id: 'engine-a', name: 'A' }), peers: () => [], log: { warn() {} } });
  const app = express();
  app.use('/api/mindmap-sessions', createMindmapSessionRouter({ messages, person: true, caller: () => ({ owner: 'me', task_id: 0, terminal_id: 'page' }) }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = async (method, route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/mindmap-sessions${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  const send = (terminal, text = 'Do it', extra = {}) => call('POST', '/send', { target: { instance: 'engine-a', task: 1, terminal }, text, map_title: 'Plan', topic_text: 'Release', ...extra });

  const list = (await call('GET', '/sessions')).body.sessions;
  assert.deepEqual(list.map(entry => [entry.terminal, entry.ui]), [['t-idle', 'terminal'], ['t-busy', 'terminal'], ['t-chat', 'chat']], 'no shell and no deleted session');

  for (const terminal of ['t-idle', 't-chat']) {
    const sent = await send(terminal);
    assert.deepEqual([sent.status, sent.body.state], [202, 'sent']);
  }
  assert.deepEqual(typed.map(entry => [entry.id, entry.text]), [['t-idle', '[From the mind map "Plan", topic "Release"]\nDo it'], ['t-chat', '[From the mind map "Plan", topic "Release"]\nDo it']], 'each once, with the origin line');
  assert.equal((await send('t-idle', 'x'.repeat(20000))).body.state, 'sent', '20 000 characters are taken');
  assert.deepEqual([(await send('t-idle', 'x'.repeat(20001))).body.error, (await send('t-idle', '  ')).body.error], ['TEXT_TOO_LONG', 'TEXT_REQUIRED']);
  assert.deepEqual([(await send('t-shell')).body.error, (await send('t-shell', 'ls', { shell: true })).body.error], ['SESSION_SHELL', 'SESSION_SHELL'], 'never into a plain shell, whatever the request says');
  assert.equal((await send('t-old')).body.error, 'SESSION_NOT_FOUND', 'a deleted session is not continued');
  assert.equal((await send('nothing')).status, 404);
  assert.equal((await call('POST', '/send', { target: { instance: 'engine-a', task: '1', terminal: 't-idle' }, text: 'x' })).body.error, 'INVALID_TARGET');

  typed.length = 0;
  const waiting = await send('t-busy');
  assert.equal(waiting.body.state, 'waiting');
  assert.equal(typed.length, 0);
  terms['t-busy'].state = 'idle';
  const run = (await call('GET', `/runs/${waiting.body.run_id}?wait=10`)).body;
  assert.equal(run.state, 'sent');
  assert.equal(typed.length, 1);
  assert.equal((await call('GET', '/runs/sm_0000000000000000')).status, 404);
  assert.ok(PERSON_LIMITS.senderPerMinute > 10);
});

test('the page endpoint is behind the login like the other page routes', { timeout: 60000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'map-session-login-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'map-session-test-secret-'.repeat(3), T_AGENT_DATA_DIR: temp, TAGENT_HOME: temp, T_AGENT_DB_PATH: path.join(temp, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: temp }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`startup timed out: ${output}`)), 30000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`exited: ${output}`)); });
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', chunk => { output += chunk; const found = output.match(/Server running at http:\/\/localhost:(\d+)/); if (found) { clearTimeout(timer); resolve(Number(found[1])); } });
  });
  const base = `http://127.0.0.1:${port}/api/mindmap-sessions/sessions`;
  // Forwarded from elsewhere while the server takes only this machine: nothing is there to see.
  assert.equal((await fetch(base, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 404);
  const own = await fetch(base);
  assert.equal(own.status, 200);
  assert.deepEqual((await own.json()).sessions, []);
  assert.equal((await fetch(base.replace('/sessions', '/send'), { method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'Content-Type': 'application/json' }, body: '{}' })).status, 403, 'another site cannot send');
});
