'use strict';
// A turn that a background result started: one line, the reply before it left as it was, no row for a command that was not sent to the background
// ("Background results" in docs/design/claude-chat-background.md).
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
    rows(open, kept) { return S.toRows(state, open, kept); },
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
  assert.deepEqual([line(h.rows()).reply, line(h.rows()).open, line(h.rows()).full], [true, true, true], 'a single result is shown in full');
  const [mine, theirs] = h.rows().filter(row => row.type === 'text');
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
  assert.deepEqual(rows.map(row => row.type), ['user', 'text', 'bg', 'bg', 'text', 'user']);
  assert.deepEqual(rows.filter(row => row.type === 'bg').map(row => [row.inside, Boolean(row.reply), Boolean(row.full)]), [[false, false, false], [true, true, true]]);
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

// Grouped results ("Grouped results" in docs/design/claude-chat-background.md).
const notice = (name, status = 'completed') => `<task-notification>\n<task-id>${name}</task-id>\n<status>${status}</status>\n<summary>Agent "${name}" ${status === 'failed' ? 'failed: no' : 'finished'}</summary>\n</task-notification>`;
async function conversation(steps) {
  const S = await load();
  let n = 10;
  const messages = [entry(1, 'user', 'Go.', { origin: 'human' }), entry(2, 'assistant', [fx.text('Started.')])];
  for (const [name, reply, extra = {}] of steps) {
    n += 1;
    if (name === 'me') messages.push(entry(n, 'user', reply, { origin: 'human' }));
    else if (name === 'shell') messages.push(entry(n, 'user', `<bash-input>${reply}</bash-input>`));
    else {
      messages.push(entry(n, 'user', notice(name, extra.status), { origin: 'task-notification' }));
      if (reply) { n += 1; messages.push(entry(n, 'assistant', [fx.text(reply)])); }
    }
  }
  const state = S.reduce(S.createChat(), { type: 'history', next: null, messages });
  return { S, state, rows: (open, kept) => S.toRows(state, open, kept) };
}
const shape = rows => rows.map(row => (row.type === 'bg' ? `bg ${row.item.text.split('"')[1]}${row.full ? ' full' : row.open ? ' open' : ''}` : row.type === 'bg-group' ? `group ${row.members.split('\n').length} ${row.later}` : row.type === 'text' ? `text ${row.item.text}` : row.type));
const four = [['A', 'a.'], ['B', 'b.'], ['C', 'c.'], ['D', 'd.']];

test('results in a row: the newest reply in full, the others one group line; a tap lists them', async () => {
  const c = await conversation(four);
  assert.deepEqual(shape(c.rows()), ['user', 'text Started.', 'group 3 false', 'bg D full', 'text d.']);
  const group = c.rows().find(row => row.type === 'bg-group');
  assert.equal(c.rows().at(-1).lastFoot, true);
  const { toggledGroup, toggled } = await import('../scripts/h5-shell/chat/background-turns.mjs');
  const members = group.members.split('\n');
  const opened = toggledGroup(new Set(), members, false);
  assert.deepEqual(shape(c.rows(opened)), ['user', 'text Started.', 'group 3 false', 'bg A', 'bg B', 'bg C', 'bg D full', 'text d.']);
  const one = toggled(opened, members[1], false);
  assert.deepEqual(shape(c.rows(one)).slice(3, 7), ['bg A', 'bg B open', 'text b.', 'bg C']);
  const inside = c.rows(one).find(row => row.type === 'text' && row.item.text === 'b.');
  assert.deepEqual([inside.grouped, inside.full, inside.lastFoot, inside.foot], [true, undefined, undefined, 'b.'], 'an older turn keeps its floating actions');
  assert.deepEqual(shape(c.rows(toggledGroup(one, members, true))), shape(c.rows()), 'shut again');
});

test('a single leftover stays its own line, a result without a reply goes into the group and never takes the reply\'s place', async () => {
  assert.deepEqual(shape((await conversation([['A', 'a.'], ['B', 'b.']])).rows()), ['user', 'text Started.', 'bg A', 'bg B full', 'text b.']);
  assert.deepEqual(shape((await conversation([['A', 'a.'], ['B', 'b.'], ['C', ''], ['D', '']])).rows()), ['user', 'text Started.', 'bg A', 'bg B full', 'text b.', 'group 2 true']);
  assert.deepEqual(shape((await conversation([['A', ''], ['B', '']])).rows()), ['user', 'text Started.', 'group 2 null']);
});

test('the person\'s message and a ! command end a run', async () => {
  const c = await conversation([['A', 'a.'], ['B', 'b.'], ['C', 'c.'], ['me', 'Thanks.'], ['D', 'd.'], ['shell', 'ls'], ['E', 'e.'], ['F', 'f.']]);
  assert.deepEqual(shape(c.rows()), ['user', 'text Started.', 'group 2 false', 'bg C full', 'text c.', 'user', 'bg D full', 'text d.', 'shell', 'bg E', 'bg F full', 'text f.']);
});

test('a failed task and a reply that ended in an error are never grouped', async () => {
  const c = await conversation([['A', 'a.'], ['B', 'b.'], ['X', 'x.', { status: 'failed' }], ['C', 'c.'], ['D', 'd.'], ['E', 'e.']]);
  assert.deepEqual(shape(c.rows()), ['user', 'text Started.', 'group 2 false', 'bg X', 'group 2 false', 'bg E full', 'text e.']);
  const h = await harness();
  h.sdk(ended({ uuid: fx.uuid(981) })).status('running').say('m2', 'Half of it.').sdk({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'], uuid: fx.uuid(982) }).status('idle');
  h.sdk(ended({ uuid: fx.uuid(983), summary: 'Agent "Two" finished' })).status('running').say('m3', 'Two.').status('idle');
  h.sdk(ended({ uuid: fx.uuid(984), summary: 'Agent "Three" finished' })).status('running').say('m4', 'Three.').status('idle');
  assert.equal(h.rows().filter(row => row.type === 'bg-group').length, 0);
  assert.equal(h.rows().filter(row => row.type === 'bg')[0].open, true, 'the one that ended in an error opens by itself');
});

test('a result that waits for the person is never grouped, and folds once it was answered and the session is opened again', async () => {
  const h = await harness();
  const decision = state => ({ id: 'd_0123456789ab', tool_use_id: 'tu_d', state, question: 'Which side?', options: [{ label: 'Left' }, { label: 'Right' }] });
  h.event({ type: 'decisions', decisions: [decision('open')] });
  const result = (n, name, content) => h.sdk(ended({ uuid: fx.uuid(1000 + n), task_id: name, summary: `Agent "${name}" finished` })).status('running')
    .sdk({ type: 'assistant', uuid: `u${n}`, message: { id: `mm${n}`, role: 'assistant', content } }).status('idle');
  result(1, 'Ask', [fx.text('One question.'), fx.toolUse('tu_d', 'mcp__t-agent-decisions__record_decision', { question: 'Which side?' })]);
  result(2, 'Two', [fx.text('Two.')]);
  result(3, 'Three', [fx.text('Three.')]);
  result(4, 'Four', [fx.text('Four.')]);
  const of = rows => rows.filter(row => row.type === 'bg').map(row => [row.item.text.split('"')[1], row.open, Boolean(row.full)]);
  assert.deepEqual(of(h.rows()), [['Ask', true, true], ['Four', true, true]]);
  const ask = h.rows().find(row => row.type === 'bg');
  h.event({ type: 'decisions', decisions: [decision('answered')] });
  assert.deepEqual(of(h.rows(new Set(), new Map([[ask.key, { open: true, full: true }]]))), [['Ask', true, true], ['Four', true, true]], 'seen on this visit: it keeps its shape');
  assert.deepEqual(of(h.rows()), [['Four', true, true]], 'folded on the next opening');
});

test('what was seen keeps its shape when more arrive: only the unseen ones fold', async () => {
  const c = await conversation(four);
  const keys = c.rows(new Set(['*bg'])).filter(row => row.type === 'bg').map(row => row.key);
  const kept = new Map([[keys[1], { open: true, full: true }]]);
  assert.deepEqual(shape(c.rows(new Set(), kept)), ['user', 'text Started.', 'bg A', 'bg B full', 'text b.', 'bg C', 'bg D full', 'text d.']);
  assert.equal(c.rows(new Set(), kept).find(row => row.type === 'text' && row.item.text === 'b.').lastFoot, true, 'it keeps its button row');
  assert.deepEqual(shape(c.rows(new Set([`x${keys[1]}`]), kept))[3], 'bg B', 'the person shut it');
});

test('the keys of one visit', async () => {
  const { ofVisit } = await import('../scripts/h5-shell/chat/background-turns.mjs');
  assert.deepEqual(['g:n:task:u:0', 'n:task:u:0', 'xn:task:live:u', 'turn:3:a:b', 'f:a:u:0:tool', 'todo:x'].map(ofVisit), [true, true, true, true, false, false]);
});

test('a search result inside a group line says that the group has to be opened', async () => {
  const { rowOfItem } = await import('../scripts/h5-shell/chat/history-model.mjs');
  const c = await conversation(four);
  const item = c.state.items.find(entry => entry.kind === 'text' && entry.text === 'b.');
  assert.equal(c.rows().some(row => row.key === item.key), false, 'shut away');
  const at = rowOfItem(c.state, keys => c.rows(new Set(['*bg', ...keys])), item);
  assert.equal(at.grouped, true);
  const { toggled, toggledGroup } = await import('../scripts/h5-shell/chat/background-turns.mjs');
  assert.equal(c.rows(toggledGroup(toggled(new Set(at.open), at.bg, false), [at.bg], false)).some(row => row.key === item.key), true);
});
