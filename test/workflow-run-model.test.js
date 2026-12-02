// The pure logic of the Run dialog of a browser workflow (scripts/h5-shell/workflow-run-model.mjs): the routes, the engines that are asked and named,
// the order of the sessions and the one chosen, the inputs, the body of the run request and the sentences.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'workflow-run-model.mjs')).href);
const session = (task, terminal, extra = {}) => ({ key: `${task}|${terminal}`, task_id: task, terminal_id: terminal, task_title: `Task ${task}`, name: terminal, agent: 'claude', state: 'idle', can_take: true, last_browser_at: null, ...extra });
const answerOf = (sessions, connected = true) => ({ engine: { instance_id: 'i', name: 'E' }, browser: { connected, name: connected ? 'Chrome' : null }, sessions });
const engine = (key, name) => ({ key, name, instanceId: null, source: { key } });

test('the routes of an engine: its own, or the proxy of a linked one', async () => {
  const { targetsPath, runPath, workflowPath } = await load();
  assert.equal(targetsPath('local'), '/api/browser-workflows/targets');
  assert.equal(runPath('local', 'wf_abc'), '/api/browser-workflows/wf_abc/run');
  assert.equal(targetsPath('remote:7'), '/api/remote-servers/7/browser-workflows/targets');
  assert.equal(runPath('remote:7', 'wf_abc'), '/api/remote-servers/7/browser-workflows/wf_abc/run');
  assert.equal(workflowPath('wf_abc'), '/api/browser-workflows/wf_abc');
});

test('only an agent terminal can run a workflow', async () => {
  const { isRunAgent } = await load();
  for (const agent of ['claude', 'codex', 'opencode']) assert.equal(isRunAgent(agent), true);
  for (const agent of ['', null, 'notebook', 'shell']) assert.equal(isRunAgent(agent), false);
});

test('engineList: this engine first, hidden devices left out, an offline or older one named instead of asked', async () => {
  const { engineList, outcomeStatus } = await load();
  const sources = [
    { key: 'local', name: 'T01', label: '' },
    { key: 'remote:7', label: 'K01', capabilities: ['browser:workflows'] },
    { key: 'remote:8', label: 'K02', capabilities: ['tasks:archive'] },
    { key: 'remote:9', label: 'K03', offline: true },
    { key: 'remote:10', label: 'K04', hidden: true },
    { key: 'remote:11', label: 'K05', capabilities: null },
  ];
  const list = engineList(sources, source => source.label || source.name);
  assert.deepEqual(list.map(item => [item.key, item.name, item.skip]), [['local', 'T01', null], ['remote:7', 'K01', null], ['remote:8', 'K02', 'older'], ['remote:9', 'K03', 'unreachable'], ['remote:11', 'K05', null]]);
  assert.equal(outcomeStatus(null), 'ok');
  assert.equal(outcomeStatus({ status: 501, message: 'BROWSER_WORKFLOWS_UNSUPPORTED' }), 'older');
  assert.equal(outcomeStatus({ status: 502, message: 'REMOTE_OFFLINE' }), 'unreachable');
  assert.equal(outcomeStatus({ message: 'Failed to fetch' }), 'unreachable');
});

test('normalizeTargets keeps what is well formed and refuses another shape', async () => {
  const { normalizeTargets } = await load();
  assert.equal(normalizeTargets(null), null);
  assert.equal(normalizeTargets({ error: 'x' }), null);
  const result = normalizeTargets({ engine: { name: 'T01' }, browser: { connected: true, name: 'Chrome' }, sessions: [session(1, 'c1'), { task_id: 2 }, null, session(3, 'c3', { can_take: 'yes', state: 'odd' })] });
  assert.equal(result.connected, true);
  assert.deepEqual(result.sessions.map(row => [row.task_id, row.can_take, row.state]), [[1, true, 'idle'], [3, false, 'running']]);
});

test('buildList: sessions of connected browsers only, those that can take it first, then the newest browser use, then the engines, then the given order', async () => {
  const { buildList, normalizeTargets } = await load();
  const answer = (...args) => normalizeTargets(answerOf(...args));
  const t01 = { engine: engine('local', 'T01'), status: 'ok', targets: answer([session(1, 'busy', { can_take: false, state: 'running', last_browser_at: 900 }), session(1, 'old', { last_browser_at: 100 }), session(1, 'none')]) };
  const k01 = { engine: engine('remote:7', 'K01'), status: 'ok', targets: answer([session(5, 'new', { last_browser_at: 500 }), session(5, 'same', { last_browser_at: 100 })]) };
  const k02 = { engine: engine('remote:8', 'K02'), status: 'ok', targets: answer([session(6, 'x')], false) };
  const k03 = { engine: engine('remote:9', 'K03'), status: 'older', targets: null };
  const k04 = { engine: engine('remote:10', 'K04'), status: 'unreachable', targets: null };
  const list = buildList([t01, k01, k02, k03, k04]);
  assert.deepEqual(list.rows.map(row => row.name), ['new', 'old', 'same', 'none', 'busy']);
  assert.equal(list.rows[0].id, 'remote:7|5|new');
  assert.deepEqual(list.older, ['K03']);
  assert.deepEqual(list.unreachable, ['K04']);
  assert.deepEqual(list.capable, ['T01', 'K01', 'K02']);
  assert.equal(list.anyBrowser, true);
  assert.equal(buildList([{ ...k01, targets: answer([], false) }, k03]).anyBrowser, false);
});

test('pickSession keeps the person\'s choice while it can take the run, else the first that can, else none', async () => {
  const { pickSession } = await load();
  const rows = [{ id: 'a', can_take: false }, { id: 'b', can_take: true }, { id: 'c', can_take: true }];
  assert.equal(pickSession(rows, null), 'b');
  assert.equal(pickSession(rows, 'c'), 'c');
  assert.equal(pickSession(rows, 'a'), 'b');
  assert.equal(pickSession(rows, 'gone'), 'b');
  assert.equal(pickSession([rows[0]], 'a'), null);
  assert.equal(pickSession([], null), null);
});

test('the inputs start from their defaults, and one without a default is required', async () => {
  const { initialValues, missingInputs, isRequired } = await load();
  const workflow = { vars: [{ name: 'search', default: 'Q3' }, { name: 'period', default: '' }, { name: 'who', default: null }] };
  assert.deepEqual(initialValues(workflow), { search: 'Q3', period: '', who: '' });
  assert.equal(isRequired(workflow.vars[1]), false);
  assert.equal(isRequired(workflow.vars[2]), true);
  assert.deepEqual(missingInputs(workflow, initialValues(workflow)), ['who']);
  assert.deepEqual(missingInputs(workflow, { search: '', period: '', who: '  ' }), ['who']);
  assert.deepEqual(missingInputs(workflow, { search: '', period: '', who: 'x' }), []);
  assert.deepEqual(missingInputs({ vars: [] }, {}), []);
});

test('runBody names the session and every input, and the version of the workflow shown', async () => {
  const { runBody } = await load();
  const workflow = { id: 'wf_a', updated_at: 42, vars: [{ name: 'search', default: 'Q3' }, { name: 'period', default: '' }] };
  const row = { task_id: 7, terminal_id: 'c1', name: 'claude-1' };
  assert.deepEqual(runBody(workflow, { search: 'Q4', period: 'Last week' }, row), { task_id: 7, terminal_id: 'c1', vars: { search: 'Q4', period: 'Last week' }, updated_at: 42 });
  assert.deepEqual(runBody({ ...workflow, updated_at: undefined, vars: [] }, {}, row), { task_id: 7, terminal_id: 'c1', vars: {} });
});

test('the state line of a session', async () => {
  const { stateText, agoText } = await load();
  const now = 10 * 60 * 60 * 1000;
  assert.equal(agoText(now - 30 * 1000, now), 'just now');
  assert.equal(agoText(now - 2 * 60000, now), '2 min ago');
  assert.equal(agoText(now - 3 * 3600000, now), '3 h ago');
  assert.equal(agoText(now - 50 * 3600000, now), '2 d ago');
  assert.equal(stateText({ state: 'idle', last_browser_at: now - 2 * 60000 }, now), 'Idle · used the browser 2 min ago');
  assert.equal(stateText({ state: 'idle', last_browser_at: null }, now), 'Idle');
  assert.equal(stateText({ state: 'running' }, now), 'Working');
  assert.equal(stateText({ state: 'waiting' }, now), 'Waiting for you');
});

test('names are joined in a sentence, and an engine that cannot be asked is named with its reason', async () => {
  const { joinNames, engineNotes, noBrowser } = await load();
  assert.equal(joinNames(['T01']), 'T01');
  assert.equal(joinNames(['T01', 'K01']), 'T01 or K01');
  assert.equal(joinNames(['T01', 'K01', 'K02']), 'T01, K01 or K02');
  const list = { older: ['K01'], unreachable: ['K02', 'K03'], capable: ['T01'] };
  assert.deepEqual(engineNotes(list), ['K01 runs an older version without workflows.', 'K02 or K03 could not be reached.']);
  assert.deepEqual(noBrowser(list), { title: 'No browser is connected.', text: 'Open Chrome with the T-Agent extension on T01, then try again. K01 runs an older version without workflows. K02 or K03 could not be reached.' });
  assert.equal(noBrowser({ older: ['K01'], unreachable: [], capable: [] }).text, 'K01 runs an older version without workflows.');
});

test('the reasons a fixed session cannot take the run', async () => {
  const { sessionProblem, failureText } = await load();
  const ok = (targets, status = 'ok') => ({ engine: { name: 'K01' }, status, targets });
  const connected = { connected: true, sessions: [] };
  assert.match(sessionProblem(ok(null, 'older'), null).title, /older version/);
  assert.match(sessionProblem(ok(null, 'unreachable'), null).title, /could not be reached/);
  assert.equal(sessionProblem(ok({ connected: false, sessions: [] }), null).title, 'No browser is connected.');
  assert.equal(sessionProblem(ok(connected), null).title, 'This session was not found.');
  assert.equal(sessionProblem(ok(connected), { name: 'claude-1', can_take: false }).title, 'claude-1 is busy.');
  assert.equal(sessionProblem(ok(connected), { name: 'claude-1', can_take: true }), null);
  assert.match(failureText({ message: 'SESSION_BUSY' }, { name: 'claude-1' }), /^claude-1 started working a moment ago/);
  assert.equal(failureText({ message: 'VALIDATION_FAILED' }, { name: 'claude-1' }), '');
});
