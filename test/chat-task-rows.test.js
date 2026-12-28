// The background tasks of a chat ("The side panel" in docs/design/claude-chat-page.md): what the server keeps of the SDK's
// messages (a sub-agent's type and tokens, a monitor and its last event) and the pure rules of the count. The messages have the shape of the SDK
// 0.3.355 (Claude Code 2.1.355).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTasks } = require('../lib/chat-progress');
const { readMonitorEvents } = require('../lib/chat-monitor-events');

const format = () => import('../scripts/h5-shell/chat/chat-format.mjs');
const started = (task_id, extra) => ({ type: 'system', subtype: 'task_started', task_id, tool_use_id: `toolu_${task_id}`, description: task_id, is_backgrounded: true, task_type: 'local_bash', ...extra });
const monitorCall = id => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: 'Monitor', input: {} }] } });

test('a sub-agent keeps its type and tokens, a monitor is told by its call', () => {
  const tasks = createTasks(() => 1000);
  tasks.read(started('a', { task_type: 'local_agent', subagent_type: 'general-purpose' }));
  assert.equal(tasks.list()[0].tokens, undefined);
  tasks.read({ subtype: 'task_progress', task_id: 'a', description: 'Reading', subagent_type: 'general-purpose', usage: { total_tokens: 11705, tool_uses: 1 } });
  assert.deepEqual([tasks.list()[0].agent_type, tasks.list()[0].tokens, tasks.list()[0].description], ['general-purpose', 11705, 'Reading']);
  tasks.read({ subtype: 'task_notification', task_id: 'a', status: 'completed', usage: { total_tokens: 13937 } });
  assert.equal(tasks.list()[0].tokens, 13937);
  tasks.note(monitorCall('toolu_m'));
  tasks.read(started('m'));
  tasks.read(started('s'));
  assert.deepEqual(tasks.list().map(task => Boolean(task.monitor)), [false, true, false]);
  assert.deepEqual(tasks.monitors(), ['m']);
  assert.equal(tasks.event('s', 2000), null);
  assert.equal(tasks.event('m', 2000).find(task => task.id === 'm').last_event_at, 2000);
  assert.equal(tasks.event('m', 1500), null, 'an older event changes nothing');
  tasks.ended();
  assert.deepEqual(tasks.monitors(), []);
});

test('a monitor\'s last event is read from the lines the transcript gained', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-monitor-')), 's.jsonl');
  const notice = (id, body) => `<task-notification>\n<task-id>${id}</task-id>\n<summary>Monitor event: "x"</summary>\n${body}\n</task-notification>`;
  const queued = (content, timestamp) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp, content });
  fs.writeFileSync(file, `${queued(notice('m', '<event>tick1</event>'), '2026-12-27T17:43:11.000Z')}\n${queued(notice('e', '<status>completed</status>\n<event>x</event>'), '2026-12-27T17:43:12.000Z')}\n`);
  const first = readMonitorEvents(file);
  assert.deepEqual([...first.events], [['m', Date.parse('2026-12-27T17:43:11.000Z')]]);
  const half = queued(notice('m', '<event>tick2</event>'), '2026-12-27T17:43:17.000Z');
  fs.appendFileSync(file, half.slice(0, 20));
  const second = readMonitorEvents(file, first.offset);
  assert.deepEqual([second.offset, second.events.size], [first.offset, 0], 'a line still being written waits');
  fs.appendFileSync(file, `${half.slice(20)}\n${JSON.stringify({ type: 'user', origin: { kind: 'task-notification' }, timestamp: '2026-12-27T17:43:23.000Z', message: { content: notice('n', '<event>y</event>') } })}\n`);
  assert.deepEqual([...readMonitorEvents(file, second.offset).events], [['m', Date.parse('2026-12-27T17:43:17.000Z')], ['n', Date.parse('2026-12-27T17:43:23.000Z')]]);
  assert.equal(readMonitorEvents(`${file}.none`, 5).offset, 5);
});

const task = (id, extra = {}) => ({ id, tool_use_id: `toolu_${id}`, type: 'local_bash', description: id, status: 'running', background: true, started_at: 1000, ...extra });
const call = (id, name, input) => ({ kind: 'tool', key: `k${id}`, id: `toolu_${id}`, name, input, status: 'done' });

test('the footer counts by kind: shells, monitors, agents, another kind under its own name', async () => {
  const { taskList, taskCounts } = await format();
  const counts = tasks => taskCounts(taskList([], tasks));
  const agent = id => task(id, { type: 'local_agent', agent_type: 'Explore' });
  assert.deepEqual(counts([]), []);
  assert.deepEqual(counts([agent('a'), task('m', { monitor: true }), task('s')]), ['1 shell', '1 monitor', '1 agent']);
  assert.deepEqual(counts([agent('a'), agent('b'), agent('c'), task('s'), task('t')]), ['2 shells', '3 agents']);
  assert.deepEqual(counts([task('m', { monitor: true }), task('n', { monitor: true })]), ['2 monitors']);
  const mixed = [task('w', { type: 'local_workflow' }), task('x', { type: 'mcp_task' }), agent('a'), task('over', { status: 'completed' }), task('fore', { background: false })];
  assert.deepEqual(counts(mixed), ['1 agent', '1 workflow', '1 mcp']);
});

test('tokens as Claude Code writes them', async () => {
  const { tokenCount } = await format();
  assert.deepEqual([undefined, 0, 800, 1000, 315200, 999999, 1250000].map(tokenCount), ['', '', '800', '1.0k', '315.2k', '1.0M', '1.3M']);
});

test('under the box there is one count of the background work: what goes on now counts nothing, also for tasks not marked as background', async () => {
  const { inBackground, taskList, turnWords } = await format();
  // Five tasks in the background, and two commands the SDK does not mark as background whose calls the page does not have (a sub-agent's own steps).
  const list = taskList([], [...['a', 'b', 'c', 'd', 'e'].map(id => task(id)), task('x', { background: false }), task('y', { background: false })]);
  assert.equal(list.filter(inBackground).length, 5);
  const rest = list.filter(entry => !inBackground(entry));
  assert.equal(rest.length, 2);
  assert.deepEqual(turnWords(rest, true), [], 'the footer: the turn only');
  assert.deepEqual(turnWords(list, false), [['{1} background tasks running', 7]], 'the classic line has no other count');
});

test('the panel counts the background tasks as the footer does, and lists what the turn waits for apart', async () => {
  const { panelGroups, inBackground } = await format();
  const entry = (key, state, background) => ({ key, state, task: background === null ? null : { background } });
  const ids = groups => [groups.beside.map(item => item.key), groups.turn.map(item => item.key)];
  const beside = entry('a', 'running', true);
  const turn = entry('b', 'running', false);
  const call = entry('c', 'running', null); // a sub-agent known only by its call
  const ended = entry('d', 'done', true);
  const all = [turn, beside, call, ended];
  assert.deepEqual(ids(panelGroups(all)), [['a'], ['b', 'c']]);
  assert.equal(panelGroups(all).beside.length, all.filter(inBackground).length);
  assert.deepEqual(ids(panelGroups([beside, ended])), [['a'], []]);
  assert.deepEqual(ids(panelGroups([turn])), [[], ['b']]);
  assert.deepEqual(ids(panelGroups([ended])), [[], []]);
});
