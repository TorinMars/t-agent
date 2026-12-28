'use strict';
// A turn that a background result started: one line, the reply before it left as it was, no row for a command that was not sent to the background
// ("Background results" in docs/design/claude-chat-page.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('../test-support/claude-chat-fixtures');

const load = () => import('../scripts/h5-shell/chat/chat-state.mjs');

async function harness() {
  const S = await load();
  let state = S.createChat();
  let seq = 0;
  const h = {
    S,
    get state() { return state; },
    do(action) { state = S.reduce(state, action); return h; },
    event(event) { return h.do({ type: 'event', event: { seq: ++seq, at: fx.at(seq), ...event } }); },
    sdk(message) { return h.event({ type: 'sdk', message }); },
    status(value) { return h.event({ type: 'state', state: value }); },
    say(id, text) { return h.sdk({ type: 'assistant', uuid: `u-${id}`, message: { id, role: 'assistant', content: [fx.text(text)] } }); },
    rows(open) { return S.toRows(state, open); },
  };
  h.do({ type: 'history', next: null, messages: [
    entry(1, 'user', 'Why does the sync fail?', { origin: 'human' }),
    entry(2, 'assistant', [fx.text('Because of the rate limit.')]),
  ] });
  return h.status('idle');
}
const entry = (n, type, content, extra = {}) => ({ uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, type, message: { id: `h${n}`, role: type, content }, parent_tool_use_id: null, timestamp: new Date(fx.at(n)).toISOString(), ...extra });
const ended = (extra = {}) => ({ type: 'system', subtype: 'task_notification', uuid: fx.uuid(991), task_id: 'a1', status: 'completed', summary: 'Agent "Find the cause" finished', ...extra });
const task = (type, extra = {}) => ({ type: 'tasks', tasks: [{ id: 'a1', tool_use_id: 'tu_x', type, description: '', status: 'completed', background: false, ...extra }] });
const texts = rows => rows.filter(row => row.type === 'text').map(row => row.item.text);
const line = rows => rows.find(row => row.type === 'bg');

test('the reply before a background turn keeps its key for reading help, its button row, Retry and Copy', async () => {
  const h = await harness();
  const before = h.rows().find(row => row.type === 'text');
  h.sdk(ended()).status('running').say('m2', 'The cause is found.').status('idle');
  const [first] = h.rows().filter(row => row.type === 'text');
  assert.deepEqual([first.help, first.foot, first.lastFoot, first.retry], [before.help, before.foot, true, 'Why does the sync fail?']);
  assert.deepEqual(texts(h.rows()), ['Because of the rate limit.'], 'the background reply is one line');
  assert.equal(line(h.rows()).reply, true);
  const open = new Set([line(h.rows()).key]);
  const [mine, theirs] = h.rows(open).filter(row => row.type === 'text');
  assert.equal(mine.foot, 'Because of the rate limit.');
  assert.deepEqual([theirs.foot, theirs.retry, theirs.lastFoot], ['The cause is found.', undefined, true]);
  assert.notEqual(theirs.help, mine.help);
});

test('the same from the history, and each result has its own line', async () => {
  const h = await harness();
  const notice = summary => `<task-notification>\n<task-id>${summary.length}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`;
  const fresh = h.S.reduce(h.S.createChat(), { type: 'history', next: null, messages: [
    entry(1, 'user', 'Go.', { origin: 'human' }), entry(2, 'assistant', [fx.text('Started two.')]),
    entry(3, 'user', `${notice('Agent "One" finished')}\n${notice('Agent "Two two" finished')}`, { origin: 'task-notification' }),
    entry(4, 'assistant', [fx.text('Both are done.')]),
    entry(5, 'user', 'Thanks.', { origin: 'human' }),
  ] });
  const rows = h.S.toRows(fresh);
  assert.deepEqual(rows.map(row => row.type), ['user', 'text', 'bg', 'bg', 'user']);
  assert.deepEqual(rows.filter(row => row.type === 'bg').map(row => [row.inside, Boolean(row.reply)]), [[false, false], [true, true]]);
  assert.equal(rows[1].foot, 'Started two.');
});

test('a turn that asks a question opens by itself and stays open; the person can shut it', async () => {
  const h = await harness();
  h.sdk(ended()).status('running').sdk({ type: 'assistant', uuid: 'q', message: { id: 'mq', role: 'assistant', content: [fx.text('One question.'), fx.toolUse('tu_q', 'AskUserQuestion', { questions: [] })] } });
  const row = line(h.rows());
  assert.deepEqual([row.open, row.waits], [true, true]);
  h.sdk({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_q', content: 'yes' }] } }).status('idle');
  assert.deepEqual([line(h.rows()).open, line(h.rows()).waits], [true, false]);
  const { toggled } = await import('../scripts/h5-shell/chat/background-turns.mjs');
  const shut = toggled(new Set(), row.key, true);
  assert.equal(line(h.rows(shut)).open, false);
  assert.equal(line(h.rows(toggled(shut, row.key, false))).open, true);
});

test('a permission request opens the line of its turn, and it stays open after the answer', async () => {
  const h = await harness();
  h.sdk(ended()).status('running');
  h.event({ type: 'request', request: { id: 'r1', tool: 'Bash' } });
  assert.deepEqual([line(h.rows()).waits, line(h.rows()).inside], [true, false], 'said already while nothing is inside yet');
  h.say('m2', 'I need to run a command.');
  assert.deepEqual([line(h.rows()).open, line(h.rows()).waits], [true, true]);
  h.event({ type: 'request_resolved', id: 'r1' });
  assert.deepEqual([line(h.rows()).open, line(h.rows()).waits], [true, false]);
});

test('a command that was not sent to the background says nothing when it ends', async () => {
  const command = 'sleep 595; cat /tmp/x.output';
  for (const type of ['local_bash', 'bash']) {
    const h = await harness();
    h.event(task(type)).sdk(ended({ tool_use_id: 'tu_x', summary: command }));
    assert.equal(line(h.rows()), undefined);
  }
  const main = await harness();
  main.sdk({ type: 'assistant', uuid: 'c', message: { id: 'mc', role: 'assistant', content: [fx.toolUse('tu_x', 'Bash', { command })] } }).event(task('local_bash')).sdk(ended({ tool_use_id: 'tu_x', summary: command }));
  assert.equal(line(main.rows()), undefined);
  const nested = await harness();
  nested.event(task('local_bash', { background: true })).sdk(ended({ tool_use_id: 'tu_x', summary: command }));
  assert.equal(line(nested.rows()), undefined, 'a background command of a sub-agent, whose call the page does not have');
  const own = await harness();
  own.sdk({ type: 'assistant', uuid: 'c', message: { id: 'mc', role: 'assistant', content: [fx.toolUse('tu_x', 'Bash', { command, run_in_background: true })] } }).event(task('local_bash', { background: true })).sdk(ended({ tool_use_id: 'tu_x', summary: command }));
  assert.equal(line(own.rows()).item.text, command, 'the conversation’s own background command');
});

test('a turn that starts by itself without a note leaves the reply before it as it was', async () => {
  const h = await harness();
  const before = h.rows().find(row => row.type === 'text');
  h.status('running').say('m2', 'The monitor saw a line.').status('idle');
  const [first, second] = h.rows().filter(row => row.type === 'text');
  assert.deepEqual([first.help, first.foot], [before.help, before.foot]);
  assert.equal(second.foot, 'The monitor saw a line.');
  // The person's own message is one turn with its reply, as before.
  h.status('running').event({ type: 'user', id: 'x', text: 'And now?' }).say('m3', 'Part one.').say('m4', 'Part two.').status('idle');
  const last = h.rows().filter(row => row.type === 'text').at(-1);
  assert.equal(last.foot, 'Part one.\n\nPart two.');
});

test('the words of a line: the task by its name, else Claude Code’s own words', async () => {
  const { resultWords } = await import('../scripts/h5-shell/chat/background-turns.mjs');
  const note = (text, extra = {}) => ({ text, raw: true, tone: 'dim', status: 'completed', ...extra });
  assert.deepEqual(resultWords(note('Agent "Find the cause" finished')), { label: 'Background task done', name: 'Find the cause' });
  assert.deepEqual(resultWords(note('Background command "npm test" completed (exit code 0)')), { label: 'Background task done', name: 'npm test' });
  assert.deepEqual(resultWords(note('Agent "A" failed: no', { tone: 'error', status: 'failed' })), { label: 'Background task failed', name: 'A' });
  assert.deepEqual(resultWords(note('Something else happened')), { label: '', name: 'Something else happened' });
});
