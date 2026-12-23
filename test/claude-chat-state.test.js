'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('../test-support/claude-chat-fixtures');

const load = () => Promise.all([
  import('../scripts/h5-shell/chat/chat-state.mjs'),
  import('../scripts/h5-shell/chat/chat-format.mjs'),
  import('../scripts/h5-shell/chat/chat-api.mjs'),
]);

async function harness() {
  const [S, F, A] = await load();
  let state = S.createChat();
  let seq = 0;
  const h = {
    S, F, A,
    get state() { return state; },
    do(action) { state = S.reduce(state, action); return h; },
    event(event) { seq += 1; return h.do({ type: 'event', event: { seq, at: fx.at(seq), ...event } }); },
    sdk(message) { return h.event({ type: 'sdk', message }); },
    status(name) { return h.event({ type: 'state', state: name }); },
    rows(open) { return S.toRows(state, open); },
    types(open) { return S.toRows(state, open).map(row => row.type); },
  };
  return h;
}

test('a streamed answer grows from deltas and is replaced by the final block', async () => {
  const h = await harness();
  h.status('running');
  h.event({ type: 'delta', message_id: 'm1', index: 0, kind: 'text', text: 'Hel' });
  h.event({ type: 'delta', message_id: 'm1', index: 0, kind: 'text', text: 'lo' });
  h.event({ type: 'delta', message_id: 'm1', index: 1, kind: 'tool_input', text: '{"a":' });
  assert.deepEqual(h.state.items.map(item => [item.kind, item.text, item.streaming]), [['text', 'Hello', true]]);
  const key = h.state.items[0].key;
  h.sdk(fx.assistant('m1', [fx.text('Hello world')]));
  assert.deepEqual(h.state.items.map(item => [item.key, item.text, item.streaming]), [[key, 'Hello world', false]]);
});

test('a tool call gets its result by id, and a tool result is never a user message', async () => {
  const h = await harness();
  h.status('running');
  h.sdk(fx.assistant('m1', [fx.toolUse('t1', 'Bash', { command: 'ls' })]));
  assert.equal(h.state.items[0].status, 'running');
  h.sdk(fx.userResult('t1', 'a\nb'));
  assert.equal(h.state.items[0].status, 'done');
  assert.equal(h.state.items[0].result.text, 'a\nb');
  h.sdk(fx.assistant('m2', [fx.toolUse('t2', 'Bash', { command: 'false' })]));
  h.sdk(fx.userResult('t2', 'Error: Exit code 1\nboom', { error: true }));
  assert.equal(h.state.items[1].status, 'error');
  assert.equal(h.F.resultNote(h.state.items[1]).kind, 'exit');
  assert.deepEqual(h.types(), ['tool', 'tool']);
});

test('sub-agent messages are indented under their call', async () => {
  const h = await harness();
  h.status('running');
  h.sdk(fx.assistant('m1', [fx.toolUse('a1', 'Agent', { description: 'Search' })]));
  h.sdk(fx.assistant('m2', [fx.toolUse('c1', 'Grep', { pattern: 'x' })], { parent_tool_use_id: 'a1' }));
  assert.deepEqual(h.rows().map(row => [row.item.name, row.depth]), [['Agent', 0], ['Grep', 1]]);
  h.sdk(fx.userResult('c1', 'ok', { parent: 'a1' }));
  h.sdk(fx.userResult('a1', 'done'));
  assert.deepEqual(h.rows().map(row => row.depth), [0]);
  assert.equal(h.rows()[0].children, 1);
  // No step of it says the result, so the result follows the steps.
  assert.deepEqual(h.rows(new Set([h.rows()[0].key])).map(row => [row.type, row.depth]), [['tool', 0], ['tool', 1], ['result', 1]]);
});

test('three finished calls in a row fold into one line; the run in progress stays open', async () => {
  const h = await harness();
  h.status('running');
  for (const n of [1, 2, 3, 4]) {
    h.sdk(fx.assistant(`m${n}`, [fx.toolUse(`t${n}`, n < 4 ? 'Read' : 'Grep', {})]));
    h.sdk(fx.userResult(`t${n}`, 'x'));
  }
  assert.deepEqual(h.types(), ['tool', 'tool', 'tool', 'tool']);
  h.sdk(fx.assistant('m9', [fx.text('Done.')]));
  assert.deepEqual(h.types(), ['fold', 'text']);
  const fold = h.rows()[0];
  assert.equal(h.F.foldSummary(fold.tools), 'Read 3, Grep 1');
  assert.deepEqual(h.types(new Set([fold.key])), ['fold', 'tool', 'tool', 'tool', 'tool', 'text']);
});

test('requests wait in order and leave when resolved, here or elsewhere', async () => {
  const h = await harness();
  h.event({ type: 'request', request: fx.PERMISSION });
  h.event({ type: 'request', request: fx.QUESTION });
  h.event({ type: 'request', request: fx.PERMISSION });
  assert.deepEqual(h.state.pending.map(entry => entry.id), ['req-1', 'req-2']);
  h.event({ type: 'request_resolved', id: 'req-1', outcome: 'allowed' });
  assert.deepEqual(h.state.pending.map(entry => entry.id), ['req-2']);
  h.do({ type: 'resolved', id: 'req-2' });
  assert.equal(h.state.pending.length, 0);
});

test('a sent message waits as a queued row until Claude is handed it, or is taken back', async () => {
  const h = await harness();
  h.status('running');
  h.do({ type: 'send', id: 'u1', text: 'first' });
  h.do({ type: 'send', id: 'u2', text: 'second' });
  h.do({ type: 'sent', id: 'u1' });
  assert.deepEqual(h.types(), ['queued', 'queued']);
  h.event({ type: 'queue', items: [{ id: 'u1', text: 'first' }, { id: 'u2', text: 'second' }, { id: 'u9', text: 'from the phone' }] });
  assert.deepEqual(h.rows().map(row => [row.item.text, row.removable]), [['first', true], ['second', true], ['from the phone', true]]);
  h.do({ type: 'takenBack', id: 'u2' });
  h.event({ type: 'queue', items: [{ id: 'u9', text: 'from the phone' }] });
  h.event({ type: 'user', id: 'u1', text: 'first', images: 0, source: 'page' });
  assert.deepEqual(h.rows().map(row => [row.type, row.item.text]), [['user', 'first'], ['queued', 'from the phone']]);
  h.status('idle');
  h.do({ type: 'send', id: 'u3', text: 'third' });
  h.event({ type: 'user', id: 'u3', text: 'third' });
  h.event({ type: 'queue', items: [] });
  assert.equal(h.state.items.filter(item => item.id === 'u3').length, 1);
  assert.equal(h.state.held.length, 0);
  h.do({ type: 'send', id: 'u4', text: 'fails' });
  h.do({ type: 'sendFailed', id: 'u4' });
  assert.equal(h.state.held.length, 0);
});

test('a reset drops everything; the next load starts again', async () => {
  const h = await harness();
  h.do({ type: 'history', messages: fx.historyMessages(), next: '3' });
  h.event({ type: 'reset', reason: 'conversation_reset' });
  assert.equal(h.state.items.length, 0);
  assert.equal(h.state.lastSeq, 0);
  assert.equal(h.state.reset, 1);
});

test('history merges with what the stream already gave without showing anything twice', async () => {
  const h = await harness();
  const all = fx.historyMessages();
  h.do({ type: 'snapshot', snapshot: { state: 'idle', last_seq: 0, pending: [], queue: [] } });
  h.do({ type: 'history', messages: all.slice(-6), next: 'x' });
  const newest = h.state.items.length;
  h.do({ type: 'history', messages: all.slice(0, -4), next: null });
  const keys = h.state.items.map(item => item.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(h.state.items.length > newest);
  assert.equal(h.state.items.filter(item => item.kind === 'tool').length, 7);
  assert.ok(h.state.items.every(item => item.kind !== 'tool' || item.result), 'a result that came with the newer page finds its call');
  assert.deepEqual(h.state.items.filter(item => item.kind === 'user').map(item => item.text), ['How does the page get built?', 'Run the build and fix the warning.']);
  // the event of a message the history already holds
  h.sdk({ type: 'assistant', uuid: all[all.length - 1].uuid, message: all[all.length - 1].message });
  assert.equal(h.state.items.filter(item => item.text === all[all.length - 1].message.content[0].text).length, 1);
});

test('results, compaction, retries, limits and refusals are one line each; unknown types are ignored', async () => {
  const h = await harness();
  h.sdk({ type: 'result', subtype: 'success', is_error: false });
  h.sdk({ type: 'something_new' });
  h.event({ type: 'mystery' });
  h.sdk({ type: 'system', subtype: 'mystery' });
  assert.equal(h.state.items.length, 0);
  h.sdk({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10 });
  h.sdk({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10 });
  h.sdk({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['it broke'] });
  h.sdk({ type: 'system', subtype: 'compact_boundary', uuid: 'c1' });
  h.sdk({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } });
  h.sdk({ type: 'system', subtype: 'model_refusal_no_fallback' });
  assert.deepEqual(h.types(), ['note', 'note', 'divider', 'note', 'note']);
  assert.equal(h.state.items[0].detail, '2/10');
  assert.equal(h.state.items[1].tone, 'error');
});

test('a turn that ends leaves nothing running', async () => {
  const h = await harness();
  h.status('running');
  h.sdk(fx.assistant('m1', [fx.toolUse('t1', 'Bash', {})]));
  h.event({ type: 'delta', message_id: 'm2', index: 0, kind: 'text', text: 'x' });
  h.status('stopped');
  assert.equal(h.state.items[0].status, 'stopped');
  assert.equal(h.state.items[1].streaming, false);
});

test('tool lines and header words', async () => {
  const { F } = await harness();
  const cwd = '/work/demo';
  assert.deepEqual(F.toolSummary('Read', { file_path: `${cwd}/lib/x.js`, limit: 80 }, cwd), { text: 'lib/x.js:1-80', path: `${cwd}/lib/x.js` });
  const edit = F.toolSummary('Edit', { file_path: 'a.js', old_string: 'a\nb', new_string: 'a\nc\nd' }, cwd);
  assert.deepEqual([edit.plus, edit.minus], [2, 1]);
  assert.equal(F.toolSummary('mcp__srv__do', { q: 'hi' }).text, 'hi');
  assert.equal(F.toolLabel('mcp__srv__do'), 'srv: do');
  assert.equal(F.clip(Array(50).fill('x').join('\n')).hidden, 10);
  assert.equal(F.modelLabel({ model: 'claude-opus-5-6-20261101' }), 'Opus 5.6');
  assert.ok(!F.modesOf({ permission_mode: 'default' }).some(([id]) => id === 'bypassPermissions'));
  assert.ok(F.modesOf({ allow_bypass: true }).some(([id]) => id === 'bypassPermissions'));
  assert.equal(F.contextPercent({ context: { used: 76000, total: 200000 } }), 38);
});

test('the controller reads snapshot, history and events, and reconnects after the last event', async () => {
  const { A } = await harness();
  const calls = [];
  let streams = 0;
  const reply = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  const stream = events => {
    const chunks = [new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))];
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (chunks.length ? { value: chunks.shift(), done: false } : { done: true }) }) } };
  };
  const fetcher = async url => {
    calls.push(url);
    if (url.endsWith('/chat')) return reply({ state: 'idle', last_seq: 5, pending: [], queue: [], info: fx.INFO });
    if (url.includes('/history')) return reply({ messages: fx.historyMessages(), next: null });
    streams += 1;
    return stream(streams === 1 ? [{ seq: 6, type: 'state', state: 'running' }] : []);
  };
  const controller = A.createChatController({ base: '/b/chat', fetcher, retryMin: 5 });
  controller.start();
  for (let i = 0; i < 200 && streams < 2; i += 1) await new Promise(resolve => setTimeout(resolve, 5));
  controller.destroy();
  assert.deepEqual(calls.slice(0, 3), ['/b/chat', '/b/chat/history?limit=50', '/b/chat/events?after=5']);
  assert.equal(calls[3], '/b/chat/events?after=6');
  assert.equal(controller.state.state, 'running');
});

test('an engine without chat says so', async () => {
  const { A } = await harness();
  const controller = A.createChatController({ base: '/b/chat', fetcher: async () => ({ ok: false, status: 501, text: async () => '{"error":"CHAT_UNSUPPORTED"}' }) });
  controller.start();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(controller.getSnapshot().unsupported, true);
  controller.destroy();
});

test('what a newer server adds is ignored without a warning', async t => {
  const warnings = ['warn', 'error'].map(name => t.mock.method(console, name, () => {}));
  const h = await harness();
  h.do({ type: 'snapshot', snapshot: { state: 'running', usage: { context: null }, todos: [{ id: '1' }], tasks: [], something_new: true, last_seq: 0 } });
  for (const type of ['usage', 'todos', 'tasks', 'switched', 'something_new']) h.event({ type, usage: {}, todos: [], tasks: [], ui: 'terminal' });
  assert.deepEqual(h.state.items, []);
  assert.equal(h.state.lastSeq, 5);
  assert.equal(warnings.reduce((count, spy) => count + spy.mock.callCount(), 0), 0);
});

test('a sub-agent message of the history is never a message of the conversation, also before its call is loaded', async () => {
  const h = await harness();
  const child = { uuid: 'c-1', type: 'assistant', parent_tool_use_id: 'a1', timestamp: fx.at(3), message: { id: 'm-child', role: 'assistant', content: [fx.text('Looked at it')] } };
  const prompt = { uuid: 'c-0', type: 'user', parent_tool_use_id: 'a1', timestamp: fx.at(2), message: { role: 'user', content: 'Search the folder' } };
  h.do({ type: 'history', messages: [prompt, child], next: 'older' });
  assert.deepEqual(h.rows(), []);
  h.do({ type: 'history', messages: [{ uuid: 'p-1', type: 'assistant', parent_tool_use_id: null, timestamp: fx.at(1), message: { id: 'm1', role: 'assistant', content: [fx.toolUse('a1', 'Agent', { description: 'Search' })] } }], next: null });
  assert.deepEqual(h.rows().map(row => [row.type, row.depth, row.children]), [['tool', 0, 1]]);
});

// A fetch of the controller: a snapshot, a history that answers `history()`, and a stream that gives `events` and ends.
function server({ history, events = [] }) {
  const calls = { history: 0, streams: 0 };
  const json = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
  const fetcher = async (url, options = {}) => {
    if (url.includes('/history')) return json(...history(++calls.history));
    if (url.includes('/events')) {
      calls.streams += 1;
      let sent = false;
      return { ok: true, status: 200, body: { getReader: () => ({ read: () => {
        if (!sent && events.length) { sent = true; return Promise.resolve({ done: false, value: new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')) }); }
        if (events.length) return Promise.resolve({ done: true });
        return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      } }) } };
    }
    return json(200, { state: 'idle', last_seq: 0 });
  };
  return { fetcher, calls };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

test('a history that times out shows a line with Retry, keeps the stream, and is not asked again by scrolling', async () => {
  const [, , A] = await load();
  const timeout = [504, { error: 'CHAT_HISTORY_TIMEOUT' }];
  const message = { uuid: 'u-1', type: 'user', timestamp: fx.at(1), message: { role: 'user', content: 'Hello' } };
  const { fetcher, calls } = server({ history: n => (n === 1 || n === 3 ? timeout : [200, { messages: [message], next: 'u-1' }]) });
  const controller = A.createChatController({ base: '/b/chat', fetcher, retryMin: 5 });
  controller.start();
  await settle();
  assert.equal(controller.getSnapshot().olderFailed, 'The conversation is too long to read in time');
  assert.deepEqual([calls.history, calls.streams, controller.getSnapshot().loading], [1, 1, false]);
  await controller.retryOlder();
  await settle();
  assert.deepEqual([controller.getSnapshot().olderFailed, controller.state.items.length], ['', 1]);
  await controller.older();
  await controller.older(); // failed: only Retry asks again
  assert.equal(calls.history, 3);
  controller.destroy();
});

test('a session switched to the terminal ends its stream for good', async () => {
  const [, , A] = await load();
  const { fetcher, calls } = server({ history: () => [200, { messages: [], next: null }], events: [{ seq: 1, type: 'switched', ui: 'terminal' }] });
  let switched = 0;
  const controller = A.createChatController({ base: '/b/chat', fetcher, retryMin: 5, onSwitched: () => { switched += 1; } });
  controller.start();
  await settle();
  controller.pause();
  controller.resume();
  await settle();
  assert.deepEqual([switched, calls.streams, controller.getSnapshot().switched], [1, 1, true]);
  controller.destroy();
});

test('an opened call shows its input in words, raw JSON only for a tool the page does not know', async () => {
  const { toolDetail, agentType } = await import('../scripts/h5-shell/chat/chat-format.mjs');
  const kinds = (name, input, result = null) => toolDetail(name, input, result).map(part => part.kind);
  const ok = text => ({ text, error: false });
  assert.deepEqual(kinds('Grep', { pattern: 'x', path: '/w' }, ok('a')), ['output']);
  assert.deepEqual(toolDetail('Grep', { pattern: 'x', path: '/w', glob: '*.js', '-i': true, '-n': true, '-C': 2, odd: 1 })[0].items,
    [{ words: 'Files: {1}', arg: '*.js' }, { words: 'Ignores case' }, { words: '{1} lines around', arg: '2' }, { raw: 'odd: 1' }]);
  assert.deepEqual(kinds('Glob', { pattern: '*' }), []);
  assert.deepEqual(kinds('WebFetch', { url: 'u', prompt: 'p' }, ok('a')), ['prompt', 'output']);
  assert.deepEqual(toolDetail('WebSearch', { query: 'q', blocked_domains: ['a.com', 'b.com'] })[0].items, [{ words: 'Not from: {1}', arg: 'a.com, b.com' }]);
  const todos = { todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress' }] };
  assert.deepEqual(kinds('TodoWrite', todos, ok('Todos have been modified')), ['todos']);
  assert.deepEqual(toolDetail('TodoWrite', todos)[0].todos.map(todo => [todo.label, todo.text]), [['Done', 'one'], ['In progress', 'two']]);
  const questions = { questions: [{ question: 'Red or blue?' }, { question: 'Why?' }] };
  const asked = result => toolDetail('AskUserQuestion', questions, result);
  assert.deepEqual(asked({ ...ok('x'), answers: { 'Red or blue?': 'Blue', 'Why?': 'because' } }), [{ kind: 'answers', items: [{ question: 'Red or blue?', answer: 'Blue' }, { question: 'Why?', answer: 'because' }] }]);
  assert.deepEqual(asked(ok('User has answered your questions: "Red or blue?"="Red".'))[0].items.map(item => item.answer), ['Red', '']);
  assert.deepEqual(asked({ text: 'Declined', error: true }).map(part => part.kind), ['answers', 'output']);
  assert.deepEqual(toolDetail('ExitPlanMode', { plan: '# Plan' }, ok('Approved.\nand the plan again')).map(part => part.text), ['# Plan', 'Approved.']);
  assert.deepEqual(kinds('Agent', { prompt: 'p', subagent_type: 'Explore' }, ok('done')), ['prompt']);
  assert.equal(agentType('Agent', { subagent_type: 'Explore' }), 'Explore');
  assert.deepEqual(kinds('mcp__a__b', { q: 1 }, ok('r')), ['code', 'output']);
});

test('the result of a sub-agent follows its steps only when the last step does not say it', async () => {
  const S = await import('../scripts/h5-shell/chat/chat-state.mjs');
  const rows = (items, open = ['t:a']) => S.toRows({ items, held: [], queue: [], state: 'idle' }, new Set(open)).map(row => row.type);
  const call = (result, error = false) => ({ kind: 'tool', key: 't:a', id: 'a', name: 'Agent', input: {}, status: 'done', result: { text: result, error } });
  const step = text => ({ kind: 'text', key: 'x', text, parent: 'a' });
  assert.deepEqual(rows([call('Found it.\nagentId: 1'), step('Found it.')]), ['tool', 'text']);
  assert.deepEqual(rows([call('Something else'), step('Found it.')]), ['tool', 'text', 'result']);
  assert.deepEqual(rows([call('Launched')]), ['tool', 'result']);
  assert.deepEqual(rows([call('Found it.', true), step('Found it.')]), ['tool', 'text', 'result']);
  assert.deepEqual(rows([call('Launched')], []), ['tool']);
});

test('the model in the list and the effort levels offered for it', async () => {
  const { modelEntry, effortsOf, shortModel } = await import('../scripts/h5-shell/chat/chat-format.mjs');
  const models = [{ id: 'default', name: 'Default (recommended)', efforts: ['low', 'high'] }, { id: 'opus', name: 'Opus 9', efforts: ['low'] }, { id: 'haiku', name: 'Haiku 9', efforts: [] }];
  assert.equal(modelEntry({ models }).id, 'default');
  assert.equal(modelEntry({ models, model: 'claude-opus-9-1' }).id, 'opus', 'the full id the process reports belongs to its family');
  assert.deepEqual(effortsOf({ models, model: 'opus' }), { levels: ['low'], reason: null });
  assert.deepEqual(effortsOf({ models, model: 'haiku' }), { levels: [], reason: 'This model has no effort levels' });
  assert.equal(effortsOf({ models: [], model: 'claude-new-1' }).levels.length, 5, 'a model nobody listed: all levels');
  assert.equal(effortsOf({ models, backend: 'glm' }).levels.length, 0);
  assert.equal(shortModel({ models, model: 'default' }), 'Default');
});
