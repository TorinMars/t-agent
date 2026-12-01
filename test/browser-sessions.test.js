// services/browser-sessions.js over a stubbed terminal module and a fake extension (no real terminals, no real browser): the session list's order, limit
// and states, the labels of a session, and session.interrupt writing one Esc ("Wire: sessions and requests" in docs/design/browser-permissions.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const { bridgeServer, fakeExtension, waitFor } = require('./helpers/fake-browser-ext');
const { createBrowserSessions } = require('../services/browser-sessions');

const ENGINE = { instance_id: 'inst-9f2c', name: 'T01' };
const FEATURES = ['session.bind', 'ext.req', 'tab.state'];
const KEY = (task, terminal) => `inst-9f2c|${task}|${terminal}`;

function stubTerminal(items) {
  const state = { items, interrupted: [], accept: true };
  return {
    state,
    liveAgentSessions: () => state.items,
    interruptTerminal: (task, terminal) => { state.interrupted.push([task, terminal]); return state.accept; },
  };
}
const item = (task, terminal, extra = {}) => ({ task_id: String(task), task_title: `Task ${task}`, terminal_id: terminal, title: `session-${terminal}`, agent: 'claude', state: 'idle', since: 1, ...extra });

async function setup(items, { now = Date.now } = {}) {
  const terminal = stubTerminal(items);
  const env = await bridgeServer({ bridgeOptions: { engine: () => ENGINE, now } });
  const sessions = createBrowserSessions({ bridge: env.bridge, terminal: () => terminal });
  sessions.register();
  const paired = env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Chrome' });
  const ext = await fakeExtension(env.wsUrl, paired.token, { features: FEATURES });
  let n = 0;
  const ask = async (method, params = {}) => {
    n += 1;
    const id = `q_${n}`;
    ext.send({ type: 'req', id, method, params });
    return waitFor(() => ext.messages.find(message => message.type === 'res' && message.id === id));
  };
  return { ...env, terminal, sessions, paired, ext, ask };
}

test('sessions.list: the engine, the rows with their keys and labels, the last browser use', async () => {
  let clock = 50_000;
  const env = await setup([item(21, 'term-b', { state: 'running', title: 'claude-1', task_title: 'Fix login redirect' }), item(22, 'term-c', { agent: 'codex', state: 'waiting' })], { now: () => clock });
  try {
    await env.bridge.command('tabs.list', {}, { context: { task_id: 22, terminal_id: 'term-c' } });
    const answer = await env.ask('sessions.list');
    assert.equal(answer.ok, true);
    assert.deepEqual(answer.result.engine, ENGINE);
    assert.equal(answer.result.total, 2);
    assert.deepEqual(answer.result.sessions[0], { key: KEY(22, 'term-c'), task_id: '22', terminal_id: 'term-c', task_title: 'Task 22', name: 'session-term-c', agent: 'codex', engine: 'T01', state: 'waiting', last_browser_at: 50_000 });
    assert.deepEqual(answer.result.sessions[1], { key: KEY(21, 'term-b'), task_id: '21', terminal_id: 'term-b', task_title: 'Fix login redirect', name: 'claude-1', agent: 'claude', engine: 'T01', state: 'running', last_browser_at: null });
  } finally { await env.ext.close(); await env.close(); }
});

test('sessions.list: newest browser use first, then running first, then by task title; null last', async () => {
  let clock = 1000;
  const env = await setup([
    item(1, 'a', { task_title: 'Zebra', state: 'idle' }),
    item(2, 'b', { task_title: 'Mango', state: 'idle' }),
    item(3, 'c', { task_title: 'Apple', state: 'idle' }),
    item(4, 'd', { task_title: 'Pear', state: 'running' }),
    item(5, 'e', { task_title: 'Fig', state: 'done' }),
    item(6, 'f', { task_title: 'Kiwi', state: 'idle' }),
    item(7, 'g', { task_title: 'Plum', state: 'bogus' }),
  ], { now: () => clock });
  try {
    await env.bridge.command('tabs.list', {}, { context: { task_id: 2, terminal_id: 'b' } });
    clock += 10;
    await env.bridge.command('tabs.list', {}, { context: { task_id: 6, terminal_id: 'f' } });
    clock += 10;
    await env.bridge.command('tabs.list', {}, { context: { task_id: 2, terminal_id: 'b' } });
    const { result } = await env.ask('sessions.list');
    // b (used last), f, then no use: running (Pear), done (Fig), idle by title (Apple, Plum as idle, Zebra).
    assert.deepEqual(result.sessions.map(row => row.task_title), ['Mango', 'Kiwi', 'Pear', 'Fig', 'Apple', 'Plum', 'Zebra']);
    assert.equal(result.sessions.find(row => row.task_title === 'Plum').state, 'idle', 'an unknown state is idle');
    assert.deepEqual(result.sessions.map(row => row.last_browser_at).slice(0, 3), [1020, 1010, null]);
  } finally { await env.ext.close(); await env.close(); }
});

test('sessions.list: at most 50 rows, total counts all; an unreadable terminal module is an empty list', async () => {
  const many = Array.from({ length: 60 }, (_, index) => item(index + 1, `t${index}`, { task_title: `Task ${String(index).padStart(2, '0')}` }));
  const env = await setup(many);
  try {
    const { result } = await env.ask('sessions.list');
    assert.equal(result.sessions.length, 50);
    assert.equal(result.total, 60);
    assert.equal(result.sessions[0].task_title, 'Task 00');
    env.terminal.liveAgentSessions = () => { throw new Error('boom'); };
    const empty = (await env.ask('sessions.list')).result;
    assert.deepEqual([empty.sessions.length, empty.total], [0, 0]);
  } finally { await env.ext.close(); await env.close(); }
});

test('describeSession: the labels of a live terminal, null for another', async () => {
  const env = await setup([item(21, 'term-b', { title: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' })]);
  try {
    assert.deepEqual(env.sessions.describeSession({ task_id: 21, terminal_id: 'term-b' }), { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' });
    assert.equal(env.sessions.describeSession({ task_id: 21, terminal_id: 'nope' }), null);
    assert.equal(env.sessions.describeSession(null), null);
  } finally { await env.ext.close(); await env.close(); }
});

test('session.interrupt: one Esc for a live session this browser knows; SESSION_NOT_FOUND otherwise', async () => {
  const env = await setup([item(21, 'term-b', { state: 'running' }), item(22, 'term-c')]);
  try {
    // Not known to this browser yet.
    const unknown = await env.ask('session.interrupt', { session_key: KEY(21, 'term-b') });
    assert.deepEqual([unknown.ok, unknown.error.code], [false, 'SESSION_NOT_FOUND']);
    assert.deepEqual(env.terminal.state.interrupted, []);
    // After a command, or a tab state that names it, it is known.
    await env.bridge.command('tabs.list', {}, { context: { task_id: 21, terminal_id: 'term-b' } });
    const done = await env.ask('session.interrupt', { session_key: KEY(21, 'term-b') });
    assert.deepEqual([done.ok, done.result], [true, { interrupted: true }]);
    assert.deepEqual(env.terminal.state.interrupted, [[21, 'term-b']], 'one Esc, for the one terminal');
    env.ext.event('tab.state', { tab_id: 3, session_key: KEY(22, 'term-c'), state: 'stopped', by: 'panel' });
    await waitFor(() => env.bridge.knowsSession(env.paired.browser_id, KEY(22, 'term-c')));
    assert.equal((await env.ask('session.interrupt', { session_key: KEY(22, 'term-c') })).ok, true);
    assert.deepEqual(env.terminal.state.interrupted, [[21, 'term-b'], [22, 'term-c']]);
    // A key of another engine, a malformed key, a terminal that is gone, a terminal that refuses.
    for (const key of ['other-engine|21|term-b', 'inst-9f2c|21', 'inst-9f2c|21|term-b|x', '', 'inst-9f2c|abc|term-b', undefined, 7]) {
      const bad = await env.ask('session.interrupt', { session_key: key });
      assert.equal(bad.error.code, 'SESSION_NOT_FOUND', String(key));
    }
    env.terminal.state.items = [item(22, 'term-c')];
    assert.equal((await env.ask('session.interrupt', { session_key: KEY(21, 'term-b') })).error.code, 'SESSION_NOT_FOUND');
    env.terminal.state.items = [item(21, 'term-b')];
    env.terminal.state.accept = false;
    assert.equal((await env.ask('session.interrupt', { session_key: KEY(21, 'term-b') })).error.code, 'SESSION_NOT_FOUND');
    assert.equal(env.terminal.state.interrupted.length, 3, 'the refused one was tried once');
  } finally { await env.ext.close(); await env.close(); }
});
