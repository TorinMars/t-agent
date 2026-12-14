// routes/browser-workflows.js ("Routes" in docs/design/browser-workflows.md): the tcli relay, the page router, the linked-engine router and the proxies of
// routes/remote-servers.js. The store, the converter, the terminal module and the browser bridge are fakes; the recordings are real files in a temporary
// folder; the /v1 and proxy tests use the real engine router with a throwaway data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-workflow-routes-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.TASKS_BASE_DIR = path.join(root, 'tasks');
process.env.SESSION_SECRET = 'workflow-routes-test-secret-workflow-routes-test-secret';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const authPath = require.resolve('../middleware/auth');
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports(req, res, next) { req.session = { user: { login: 'owner' } }; next(); } };

const express = require('express');
const { createBrowserRecordings } = require('../services/browser-recordings');
const { WorkflowError, LIMITS } = require('../lib/browser-workflow-schema');
const { mountWorkflowRelay, createBrowserWorkflowsRouter, createWorkflowEngineRouter } = require('../routes/browser-workflows');

const WF = 'wf_abcde12345';
const WF2 = 'wf_zzzzz99999';
const CONTEXT = { task_id: '7', terminal_id: 'term-1' };

// ── Fakes ──
function fakeStore(initial = []) {
  const flows = new Map(initial.map(workflow => [workflow.id, workflow]));
  const runs = new Map();
  const calls = [];
  let clock = 5000;
  let counter = 0;
  const store = {
    calls, flows, runs,
    list: ({ site } = {}) => [...flows.values()].filter(workflow => !site || workflow.site === site).map(workflow => ({ id: workflow.id, name: workflow.name, site: workflow.site, steps: workflow.steps.length, vars: workflow.vars.map(item => item.name), updated_at: workflow.updated_at, updated_by: workflow.updated_by, last_run: null })),
    get(id) { const found = flows.get(id); if (!found) throw new WorkflowError('WORKFLOW_NOT_FOUND'); return found; },
    save(input, { by }) {
      calls.push(['save', input, by]);
      const created = !input.id || !flows.has(input.id);
      const id = created ? `wf_made${String(++counter).padStart(6, '0')}` : input.id;
      const workflow = { ...input, id, updated_at: (clock += 10), updated_by: by, version: 1 };
      flows.set(id, workflow);
      return { workflow, created };
    },
    patch(id, change, options) { calls.push(['patch', id, change, options]); const workflow = { ...store.get(id), ...change, updated_at: (clock += 10) }; flows.set(id, workflow); return workflow; },
    remove(id) { store.get(id); flows.delete(id); return { id, removed: true }; },
    runs(id) { store.get(id); return runs.get(id) || []; },
    startRun(id, options) { calls.push(['startRun', id, options]); const run = { id: 'wr_run0000001', workflow_id: id, outcome: 'running', ...options }; runs.set(id, [run]); return run; },
    updateRun(runId, change, { owner }) {
      calls.push(['updateRun', runId, change, owner]);
      const run = [...runs.values()].flat().find(item => item.id === runId);
      if (!run || run.owner !== owner) throw new WorkflowError('WORKFLOW_RUN_NOT_FOUND');
      Object.assign(run, change);
      return run;
    },
    runPrompt: (workflow, values) => `PROMPT ${workflow.id} ${JSON.stringify(values)}`,
  };
  return store;
}

const flow = (extra = {}) => ({
  id: WF, name: 'Search reports', description: '', site: 'acme.example', start_url: 'https://acme.example/',
  vars: [{ name: 'search', label: 'Search', default: null, kind: 'text' }, { name: 'period', label: 'Period', default: 'Last week', kind: 'text' }],
  steps: [{ id: 's1', do: 'go', url: 'https://acme.example/' }, { id: 's2', do: 'click', target: { role: 'button', tag: 'button', name: 'Go', names: [], selector: '#go' } }],
  source: null, created_at: 1000, updated_at: 3000, updated_by: 'T01', version: 2, ...extra,
});

const text = { stepText: step => `T:${step.do}` };

function fakeBridge({ connected = true, name = 'Chrome' } = {}) {
  const state = { connected, name };
  return {
    state,
    engineInfo: () => ({ instance_id: 'inst-1', name: 'T01' }),
    status: () => ({ connected: state.connected, browsers: state.connected ? [{ browser_id: 'b1', name: state.name, active: true }] : [] }),
    sessionKey: context => (context && context.task_id ? `inst-1|${context.task_id}|${context.terminal_id}` : null),
  };
}

function fakeTerminal(states = {}) {
  const sent = [];
  const live = [
    { task_id: '7', task_title: 'Reports', terminal_id: 'term-1', title: 'Claude 1', agent: 'claude', state: 'idle', since: 0 },
    { task_id: '8', task_title: 'Secret', terminal_id: 'term-2', title: 'Claude 2', agent: 'claude', state: 'running', since: 0 },
  ];
  return {
    sent, live,
    promptState: (taskId, terminalId) => states[`${taskId}|${terminalId}`] || (() => { const row = live.find(item => Number(item.task_id) === taskId && item.terminal_id === terminalId); return !row ? 'gone' : (row.state === 'running' ? 'busy' : 'idle'); })(),
    sendPrompt: (taskId, terminalId, prompt) => { sent.push([taskId, terminalId, prompt]); return !states.sendFails; },
    liveAgentSessions: () => live,
    terminalNames: (taskId, terminalId) => ({ task: taskId === 7 ? 'Reports' : null, terminal: terminalId === 'term-1' ? 'Claude 1' : null }),
  };
}

function fakeSessions(bridge, terminal) {
  return () => ({
    list: browserId => ({
      engine: { instance_id: 'inst-1', name: 'T01' },
      sessions: terminal.live.map(row => ({ key: bridge.sessionKey(row), task_id: row.task_id, terminal_id: row.terminal_id, task_title: row.task_title, name: row.title, agent: row.agent, engine: 'T01', state: row.state, last_browser_at: browserId ? 123 : null })),
      total: terminal.live.length,
    }),
    describeSession: context => (context.task_id === '7' ? { name: 'Claude 1', task_title: 'Reports', agent: 'claude' } : null),
  });
}

let recordingFolders = 0;
function makeRecordings() {
  const recordings = createBrowserRecordings({ dir: path.join(root, `recordings-${recordingFolders += 1}`) });
  const id = 'rec_abc123_xyz789';
  recordings.start(id, { tab_id: 5, url: 'https://acme.example/reports', task_id: 7, terminal_id: 'term-1' });
  recordings.append(id, [
    { seq: 1, at: 1, kind: 'nav', tab_id: 5, url: 'https://acme.example/reports' },
    { seq: 2, at: 2, kind: 'click', tab_id: 5, url: 'https://acme.example/reports', target: { tag: 'button', name: 'Export' } },
    { seq: 3, at: 3, kind: 'input', tab_id: 5, url: 'https://acme.example/reports', target: { tag: 'input', name: 'Search' }, value: 'Q3' },
    { seq: 4, at: 4, kind: 'request', tab_id: 5, url: 'https://acme.example/api' },
  ]);
  return { recordings, id };
}

function setup({ flows = [flow()], terminalStates = {}, connected = true, convertResult } = {}) {
  const store = fakeStore(flows);
  const bridge = fakeBridge({ connected });
  const terminal = fakeTerminal(terminalStates);
  const { recordings, id } = makeRecordings();
  const seen = { lines: null, options: null };
  const convert = async (lines, options) => {
    seen.options = options;
    seen.lines = [];
    for await (const line of lines) seen.lines.push(JSON.parse(line));
    return convertResult !== undefined ? convertResult : {
      draft: { name: '', description: '', site: 'acme.example', start_url: 'https://acme.example/', vars: [], steps: [{ id: 's1', do: 'go', url: 'https://acme.example/' }] },
      warnings: [{ code: 'OTHER_TABS', message: 'x' }], stats: { items: 3, used: 3, other_tabs: 0, secret_fields: 0 },
    };
  };
  const deps = { bridge: () => bridge, recordings: () => recordings, workflows: () => store, convert, text, terminal: () => terminal, sessions: fakeSessions(bridge, terminal) };
  return { store, bridge, terminal, recordings, recordingId: id, seen, deps };
}

const servers = [];
test.after(async () => { await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }))); });
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app).listen(0, '127.0.0.1');
    server.once('listening', () => { servers.push(server); resolve(`http://127.0.0.1:${server.address().port}`); });
    server.once('error', reject);
  });
}
async function call(base, method, route, { headers = {}, body } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) { init.body = typeof body === 'string' ? body : JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
  const response = await fetch(new URL(route, base), init);
  const raw = await response.text();
  let parsed = null; try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
  return { status: response.status, body: parsed, headers: response.headers };
}

async function relayApp(deps, context = CONTEXT) {
  const app = express();
  const router = express.Router();
  router.use((req, res, next) => { req.terminalContext = context; next(); });
  mountWorkflowRelay(router, { ...deps, sendError: () => {} });
  router.use((error, req, res, next) => (error && error.type ? res.status(400).json({ error: 'BAD_JSON' }) : next(error))); // the relay router's own jsonErrors
  app.use('/api/tcli/browser', router);
  return listen(app);
}
async function pageApp(deps) {
  const app = express();
  app.use('/api/browser-workflows', createBrowserWorkflowsRouter(deps));
  return listen(app);
}

// ── The relay ──
test('relay: list, show, save, remove and the id check', async () => {
  const { store, deps } = setup({ flows: [flow(), flow({ id: WF2, site: 'other.example', name: 'Other' })] });
  const base = await relayApp(deps);
  const list = await call(base, 'GET', '/api/tcli/browser/workflows');
  assert.equal(list.status, 200);
  assert.equal(list.body.workflows.length, 2);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await call(base, 'GET', '/api/tcli/browser/workflows?site=other.example')).body.workflows.map(item => item.id), [WF2]);

  const show = await call(base, 'GET', `/api/tcli/browser/workflows/${WF}`);
  assert.equal(show.status, 200);
  assert.equal(show.body.workflow.id, WF);
  assert.deepEqual(show.body.texts, ['T:go', 'T:click']);
  assert.equal(show.body.run_prompt, `PROMPT ${WF} {}`);
  const missing = await call(base, 'GET', '/api/tcli/browser/workflows/wf_0000000000');
  assert.deepEqual([missing.status, missing.body.error], [404, 'WORKFLOW_NOT_FOUND']);
  const bad = await call(base, 'GET', '/api/tcli/browser/workflows/nope');
  assert.deepEqual([bad.status, bad.body.error], [400, 'BAD_WORKFLOW_ID']);

  const saved = await call(base, 'POST', '/api/tcli/browser/workflows', { body: { workflow: flow({ id: undefined, name: 'New one' }) } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.created, true);
  assert.deepEqual(saved.body.texts, ['T:go', 'T:click']);
  assert.deepEqual(store.calls.find(entry => entry[0] === 'save').slice(2), ['T01']);
  const noBody = await call(base, 'POST', '/api/tcli/browser/workflows', { body: {} });
  assert.deepEqual([noBody.status, noBody.body.error], [400, 'INVALID_WORKFLOW']);
  const broken = await call(base, 'POST', '/api/tcli/browser/workflows', { body: '{nope' });
  assert.equal(broken.status, 400);

  assert.deepEqual((await call(base, 'DELETE', `/api/tcli/browser/workflows/${WF}`)).body, { id: WF, removed: true });
  assert.equal((await call(base, 'DELETE', `/api/tcli/browser/workflows/${WF}`)).status, 404);
});

test('relay: a store error with problems is answered with them', async () => {
  const { store, deps } = setup();
  store.save = () => { throw new WorkflowError('INVALID_WORKFLOW', 'The workflow has 1 problems', { problems: [{ field: 'name', problem: 'is required' }] }); };
  const base = await relayApp(deps);
  const answer = await call(base, 'POST', '/api/tcli/browser/workflows', { body: { workflow: {} } });
  assert.equal(answer.status, 400);
  assert.deepEqual(answer.body, { error: 'INVALID_WORKFLOW', message: 'The workflow has 1 problems', problems: [{ field: 'name', problem: 'is required' }] });
  store.save = () => { throw new Error('boom with a secret'); };
  const crash = await call(base, 'POST', '/api/tcli/browser/workflows', { body: { workflow: {} } });
  assert.deepEqual(crash.body, { error: 'INTERNAL_ERROR', message: 'Internal error' });
});

test('relay: make saves, dry_run saves nothing, and the converter gets the right items', async () => {
  const { store, deps, recordingId, seen } = setup();
  const base = await relayApp(deps);
  const dry = await call(base, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: recordingId, dry_run: true } });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.saved, false);
  assert.equal(dry.body.workflow.id, null);
  assert.equal(dry.body.workflow.name, 'acme.example, ' + dry.body.name.split(', ')[1]);
  assert.deepEqual(dry.body.texts, ['T:go']);
  assert.deepEqual(dry.body.warnings, [{ code: 'OTHER_TABS', message: 'x' }]);
  assert.equal(store.calls.filter(entry => entry[0] === 'save').length, 0);
  assert.deepEqual(seen.lines.map(item => item.kind), ['nav', 'click', 'input', 'request'], 'the kinds that make steps and the ones it reads for its notes (marks, pastes, requests, text changes), in order');
  assert.deepEqual([seen.options.source, seen.options.mainTab], ['all', 5]);

  const made = await call(base, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: recordingId, name: 'My export', description: 'D', source: 'user' } });
  assert.equal(made.status, 200);
  assert.equal(made.body.saved, true);
  assert.equal(made.body.workflow.name, 'My export');
  assert.equal(made.body.workflow.description, 'D');
  assert.equal(made.body.workflow.source.recording_id, recordingId);
  assert.equal(made.body.workflow.source.engine, 'T01');
  assert.equal(seen.options.source, 'user');
  assert.equal(store.calls.filter(entry => entry[0] === 'save').length, 1);
});

test('relay: marks, pastes, requests and DOM items reach the converter, and the warning about missing input is kept with the workflow', async () => {
  const warning = { code: 'NO_TEXT_INPUT', message: 'This recording has clicks and a request that saves something, but no typing, key or paste: the replay will click but will not type text' };
  const { store, deps, recordings, recordingId, seen } = setup({ convertResult: {
    draft: { name: '', description: '', site: 'acme.example', start_url: 'https://acme.example/', vars: [], steps: [{ id: 's1', do: 'go', url: 'https://acme.example/' }] },
    warnings: [warning, { code: 'OTHER_TABS', message: 'x' }], stats: {},
  } });
  recordings.append(recordingId, [
    { seq: 5, at: 5, kind: 'mark', tab_id: 5, url: 'https://acme.example/reports', text: 'Open the menu', source: 'agent' },
    { seq: 6, at: 6, kind: 'paste', tab_id: 5, url: 'https://acme.example/reports', text: 'x' },
    { seq: 7, at: 7, kind: 'dom', tab_id: 5, url: 'https://acme.example/reports', summary: { added: 1, removed: 0, attrs: 0, text: 2 }, appeared: [] },
    { seq: 8, at: 8, kind: 'console', tab_id: 5, url: 'https://acme.example/reports' },
  ]);
  const base = await relayApp(deps);
  const made = await call(base, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: recordingId, name: 'With warning' } });
  assert.equal(made.status, 200);
  assert.deepEqual(seen.lines.map(item => item.kind), ['nav', 'click', 'input', 'request', 'mark', 'paste', 'dom'], 'a console item is not read');
  assert.deepEqual(made.body.workflow.warnings, [warning.message], 'only this warning stays with the workflow');
  assert.deepEqual(made.body.warnings.map(item => item.code), ['NO_TEXT_INPUT', 'OTHER_TABS'], 'and every warning is in the answer');
  const saved = store.calls.filter(entry => entry[0] === 'save').at(-1);
  assert.deepEqual(saved[1].warnings, [warning.message]);
});

test('relay: make errors pass through (recording, source, converter, empty draft)', async () => {
  const { deps, recordingId } = setup();
  const base = await relayApp(deps);
  const unknown = await call(base, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: 'rec_nope_nope' } });
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'RECORDING_NOT_FOUND']);
  const bad = await call(base, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: 'bad id' } });
  assert.deepEqual([bad.status, bad.body.error], [404, 'RECORDING_NOT_FOUND']);
  const source = await call(base, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: recordingId, source: 'robot' } });
  assert.deepEqual([source.status, source.body.error], [400, 'VALIDATION_FAILED']);
  const empty = setup({ convertResult: { draft: null, warnings: [], stats: {} } });
  const emptyBase = await relayApp(empty.deps);
  const none = await call(emptyBase, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: empty.recordingId } });
  assert.deepEqual([none.status, none.body.error], [422, 'WORKFLOW_RECORDING_EMPTY']);
  const thrown = setup();
  thrown.deps.convert = async () => { throw new WorkflowError('WORKFLOW_TOO_LARGE', 'The workflow has more than 60 steps'); };
  const thrownBase = await relayApp(thrown.deps);
  const large = await call(thrownBase, 'POST', '/api/tcli/browser/workflows/make', { body: { recording_id: thrown.recordingId } });
  assert.deepEqual([large.status, large.body.error], [413, 'WORKFLOW_TOO_LARGE']);
});

test('relay: run records are started and reported, and only by the terminal that started them', async () => {
  const { store, deps } = setup();
  const base = await relayApp(deps);
  const started = await call(base, 'POST', `/api/tcli/browser/workflows/${WF}/runs`, { body: { steps_total: 2, from: 1, vars: ['search', 'search'] } });
  assert.equal(started.status, 200);
  assert.equal(started.body.run.outcome, 'running');
  const call0 = store.calls.find(entry => entry[0] === 'startRun');
  assert.deepEqual(call0[2], {
    session: { key: 'inst-1|7|term-1', name: 'Claude 1', task_title: 'Reports', agent: 'claude' }, engine: { instance_id: 'inst-1', name: 'T01' },
    steps_total: 2, from: 1, vars: ['search'], owner: '7|term-1',
  });
  const step = await call(base, 'PATCH', '/api/tcli/browser/workflows/runs/wr_run0000001', { body: { step: 2 } });
  assert.equal(step.status, 200);
  const ended = await call(base, 'PATCH', '/api/tcli/browser/workflows/runs/wr_run0000001', { body: { outcome: 'failed', steps_done: 1, failed: { step: 2, code: 'WORKFLOW_TARGET_NOT_FOUND', message: 'm'.repeat(300) } } });
  assert.equal(ended.body.run.failed.message.length, 200);
  assert.equal(ended.body.run.outcome, 'failed');

  const other = await relayApp(deps, { task_id: '9', terminal_id: 'term-9' });
  const stranger = await call(other, 'PATCH', '/api/tcli/browser/workflows/runs/wr_run0000001', { body: { step: 2 } });
  assert.deepEqual([stranger.status, stranger.body.error], [404, 'WORKFLOW_RUN_NOT_FOUND']);
  const unknown = await call(base, 'PATCH', '/api/tcli/browser/workflows/runs/not-a-run', { body: { step: 2 } });
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'WORKFLOW_RUN_NOT_FOUND']);
  for (const body of [{}, { step: 0 }, { outcome: 'weird', steps_done: 1 }, { outcome: 'ok' }]) {
    assert.equal((await call(base, 'PATCH', '/api/tcli/browser/workflows/runs/wr_run0000001', { body })).status, 400, JSON.stringify(body));
  }
  for (const body of [{}, { steps_total: 99 }, { steps_total: 2, from: 3 }, { steps_total: 2, vars: ['Bad Name'] }]) {
    assert.equal((await call(base, 'POST', `/api/tcli/browser/workflows/${WF}/runs`, { body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(base, 'POST', '/api/tcli/browser/workflows/wf_0000000000/runs', { body: { steps_total: 2 } })).status, 404);
  const runs = await call(base, 'GET', `/api/tcli/browser/workflows/${WF}/runs`);
  assert.equal(runs.body.runs.length, 1);
});

test('relay: through the real relay router the terminal headers are required, and an unrelated token is refused', async () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare('INSERT INTO tasks (id, user_id) VALUES (7, ?)').run('owner');
  const { deps } = setup();
  const { createBrowserRelayRouter } = require('../routes/browser-ext');
  const token = 'a'.repeat(64);
  const app = express();
  const router = createBrowserRelayRouter({ ...deps, db, verifyToken: (task, terminal, given) => task === 7 && terminal === 'term-1' && given === token, isLocal: () => true });
  // The relay passes only its own helpers to the workflow routes, so the fakes are put in place of the defaults through the store module.
  app.use('/api/tcli/browser', router);
  const base = await listen(app);
  const headers = { 'X-T-Agent-Task': '7', 'X-T-Agent-Terminal': 'term-1', 'X-T-Agent-Token': token };
  const store = fakeStore([flow()]);
  const module_ = require('../services/browser-workflows');
  const original = module_.getBrowserWorkflows;
  module_.getBrowserWorkflows = () => store;
  try {
    const none = await call(base, 'GET', '/api/tcli/browser/workflows', { headers: { 'X-T-Agent-Task': '7' } });
    assert.equal(none.status, 401);
    const wrong = await call(base, 'GET', '/api/tcli/browser/workflows', { headers: { ...headers, 'X-T-Agent-Token': 'b'.repeat(64) } });
    assert.equal(wrong.status, 403);
    const ok = await call(base, 'GET', '/api/tcli/browser/workflows', { headers });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.workflows[0].id, WF);
    assert.equal((await call(base, 'GET', '/api/tcli/browser/nothing-here', { headers })).body.error, 'UNKNOWN_ROUTE');
  } finally { module_.getBrowserWorkflows = original; }
});

// ── The page ──
test('page: list, recordings, targets, show, patch, delete', async () => {
  const { store, deps, recordingId } = setup();
  const base = await pageApp(deps);
  const list = await call(base, 'GET', '/api/browser-workflows');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.engine, { instance_id: 'inst-1', name: 'T01' });
  assert.deepEqual(list.body.limits, { workflows: LIMITS.workflows });
  assert.equal(list.body.workflows[0].id, WF);
  assert.equal(list.headers.get('cache-control'), 'no-store');

  const recs = await call(base, 'GET', '/api/browser-workflows/recordings');
  assert.equal(recs.body.recordings.length, 1);
  assert.deepEqual(recs.body.recordings[0], {
    recording_id: recordingId, started_at: recs.body.recordings[0].started_at, stopped_at: null, origins: ['https://acme.example'],
    actions: 2, by: { task_title: 'Reports', name: 'Claude 1' },
  });
  assert.deepEqual(recs.body.engine, { instance_id: 'inst-1', name: 'T01' });

  const targets = await call(base, 'GET', '/api/browser-workflows/targets');
  assert.deepEqual(targets.body.browser, { connected: true, name: 'Chrome' });
  assert.deepEqual(targets.body.sessions.map(row => [row.task_id, row.state, row.can_take, row.last_browser_at]), [['7', 'idle', true, 123], ['8', 'running', false, 123]]);
  assert.deepEqual(Object.keys(targets.body.sessions[0]).sort(), ['agent', 'can_take', 'key', 'last_browser_at', 'name', 'state', 'task_id', 'task_title', 'terminal_id']);

  const one = await call(base, 'GET', `/api/browser-workflows/${WF}`);
  assert.deepEqual(Object.keys(one.body).sort(), ['run_prompt', 'runs', 'texts', 'workflow']);
  assert.equal((await call(base, 'GET', '/api/browser-workflows/wf_0000000000')).status, 404);

  const patched = await call(base, 'PATCH', `/api/browser-workflows/${WF}`, { body: { name: 'Renamed', defaults: { period: null } } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.workflow.name, 'Renamed');
  assert.deepEqual(store.calls.find(entry => entry[0] === 'patch').slice(1), [WF, { name: 'Renamed', defaults: { period: null } }, { by: 'T01' }]);
  for (const body of [{ name: 5 }, { defaults: { period: 5 } }, { defaults: [] }]) assert.equal((await call(base, 'PATCH', `/api/browser-workflows/${WF}`, { body })).status, 400);

  assert.deepEqual((await call(base, 'DELETE', `/api/browser-workflows/${WF}`)).body, { id: WF, removed: true });
});

test('page: targets without a browser still list the live sessions', async () => {
  const { deps } = setup({ connected: false });
  const base = await pageApp(deps);
  const targets = await call(base, 'GET', '/api/browser-workflows/targets');
  assert.deepEqual(targets.body.browser, { connected: false, name: null });
  assert.equal(targets.body.sessions.length, 2);
  assert.equal(targets.body.sessions[0].last_browser_at, null);
});

test('page: preview and create from a recording, or from a document', async () => {
  const { store, deps, recordingId } = setup();
  const base = await pageApp(deps);
  const preview = await call(base, 'POST', '/api/browser-workflows/preview', { body: { recording_id: recordingId } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.saved, false);
  assert.match(preview.body.name, /^acme\.example, [A-Z][a-z]{2} \d{1,2}$/);
  assert.equal(preview.body.workflow.id, null);
  assert.equal(store.calls.length, 0);

  const noName = await call(base, 'POST', '/api/browser-workflows', { body: { recording_id: recordingId } });
  assert.deepEqual([noName.status, noName.body.error], [400, 'VALIDATION_FAILED']);
  const created = await call(base, 'POST', '/api/browser-workflows', { body: { recording_id: recordingId, name: 'Mine' } });
  assert.equal(created.status, 200);
  assert.equal(created.body.workflow.name, 'Mine');
  assert.deepEqual(created.body.warnings, [{ code: 'OTHER_TABS', message: 'x' }]);
  assert.equal(created.body.saved, undefined);
  const fromDocument = await call(base, 'POST', '/api/browser-workflows', { body: { workflow: flow({ id: undefined, name: 'Doc' }) } });
  assert.equal(fromDocument.status, 200);
  assert.deepEqual(Object.keys(fromDocument.body).sort(), ['texts', 'workflow']);
  assert.equal(fromDocument.body.workflow.name, 'Doc');
});

// ── Run in a session: every check, in its order ──
test('run: the checks in order, the prompt that is sent, and nothing sent when busy', async () => {
  const setupRun = options => setup(options);
  const post = (base, body, id = WF) => call(base, 'POST', `/api/browser-workflows/${id}/run`, { body });
  const good = { task_id: '7', terminal_id: 'term-1', vars: { search: 'Q4 revenue' } };

  const { terminal, deps } = setupRun();
  const base = await pageApp(deps);
  const sent = await post(base, good);
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body, { sent: true, session: { name: 'Claude 1', task_title: 'Reports' }, prompt: `PROMPT ${WF} {"search":"Q4 revenue"}` });
  assert.deepEqual(terminal.sent, [[7, 'term-1', sent.body.prompt]]);
  assert.equal((await post(base, { ...good, task_id: 7 })).status, 200, 'a task id as a number is fine');

  const code = async (body, id) => { const answer = await post(base, body, id); return [answer.status, answer.body.error]; };
  const before = terminal.sent.length;
  assert.deepEqual(await code(good, 'wf_0000000000'), [404, 'WORKFLOW_NOT_FOUND']);
  assert.deepEqual(await code(good, 'bad'), [400, 'BAD_WORKFLOW_ID']);
  assert.deepEqual(await code({ ...good, updated_at: 3001 }), [409, 'WORKFLOW_NOT_SYNCED']);
  assert.equal((await post(base, { ...good, updated_at: 3000 })).status, 200);
  before === terminal.sent.length || terminal.sent.pop();
  const count = terminal.sent.length;
  assert.deepEqual(await code({ ...good, updated_at: 'x' }), [400, 'VALIDATION_FAILED']);
  assert.deepEqual(await code({ ...good, vars: {} }), [400, 'WORKFLOW_VAR_MISSING']);
  assert.match((await post(base, { ...good, vars: {} })).body.message, /^These inputs have no value: search$/);
  assert.deepEqual(await code({ ...good, vars: { search: '' } }), [400, 'WORKFLOW_VAR_MISSING']);
  assert.deepEqual(await code({ ...good, vars: { search: 'a', other: 'b' } }), [400, 'VALIDATION_FAILED']);
  assert.deepEqual(await code({ ...good, vars: { search: 'a\nb' } }), [400, 'VALIDATION_FAILED']);
  assert.deepEqual(await code({ ...good, vars: { search: 'a\u0007b' } }), [400, 'VALIDATION_FAILED']);
  assert.deepEqual(await code({ ...good, vars: { search: 'a'.repeat(501) } }), [400, 'VALIDATION_FAILED']);
  assert.deepEqual(await code({ ...good, vars: { search: 5 } }), [400, 'VALIDATION_FAILED']);
  assert.equal((await post(base, { ...good, vars: { search: 'a'.repeat(500) } })).status, 200);
  terminal.sent.pop();
  assert.deepEqual(await code({ ...good, task_id: '99' }), [404, 'SESSION_NOT_FOUND']);
  assert.deepEqual(await code({ ...good, terminal_id: '../x' }), [404, 'SESSION_NOT_FOUND']);
  assert.equal(terminal.sent.length, count);

  const busy = setupRun({ terminalStates: { '7|term-1': 'busy' } });
  const busyBase = await pageApp(busy.deps);
  const busyAnswer = await post(busyBase, good);
  assert.deepEqual([busyAnswer.status, busyAnswer.body.error, busyAnswer.body.message], [409, 'SESSION_BUSY', 'The session is working; the run was not sent']);
  assert.equal(busy.terminal.sent.length, 0);
  const stopped = await pageApp(setupRun({ terminalStates: { '7|term-1': 'stopped' } }).deps);
  assert.deepEqual((await post(stopped, good)).body.error, 'SESSION_NOT_RUNNING');
  const plain = setupRun();
  plain.terminal.live.length = 0; // idle shell that is not an agent session
  const plainBase = await pageApp({ ...plain.deps, terminal: () => ({ ...plain.terminal, promptState: () => 'idle' }) });
  const notAgent = await post(plainBase, good);
  assert.deepEqual([notAgent.status, notAgent.body.error], [400, 'VALIDATION_FAILED']);
  const failing = setupRun({ terminalStates: { sendFails: true } });
  const failingBase = await pageApp(failing.deps);
  assert.deepEqual([(await post(failingBase, good)).status], [409]);
  const offline = setupRun({ connected: false });
  const offlineBase = await pageApp(offline.deps);
  const none = await post(offlineBase, good);
  assert.deepEqual([none.status, none.body.error], [503, 'BROWSER_NOT_CONNECTED']);
  assert.equal(offline.terminal.sent.length, 0);
});

test('run: a prompt does not leak into errors, and the defaults need no values', async () => {
  const { terminal, deps } = setup({ flows: [flow({ vars: [{ name: 'period', label: 'Period', default: 'Last week', kind: 'text' }] })] });
  const base = await pageApp(deps);
  const answer = await call(base, 'POST', `/api/browser-workflows/${WF}/run`, { body: { task_id: '7', terminal_id: 'term-1' } });
  assert.equal(answer.status, 200);
  assert.equal(terminal.sent[0][2], `PROMPT ${WF} {}`);
  const bad = await call(base, 'POST', `/api/browser-workflows/${WF}/run`, { body: { task_id: '7', terminal_id: 'term-1', vars: { period: 'line\nbreak secret-value' } } });
  assert.equal(bad.status, 400);
  assert.ok(!JSON.stringify(bad.body).includes('secret-value'));
});

// ── Linked engines ──
function engineApp(deps, { hidden = [] } = {}) {
  const app = express();
  const requireEngineAuth = scope => (req, res, next) => {
    const match = /^Bearer (\w+)$/.exec(req.get('authorization') || '');
    if (!match) return res.status(401).json({ error: 'ENGINE_TOKEN_REQUIRED' });
    if (match[1] === 'noscope') return res.status(403).json({ error: 'ENGINE_SCOPE_REQUIRED', required_scope: scope });
    req.engineAuth = { tokenId: match[1] === 'link' ? 1 : 2 };
    return next();
  };
  const visibility = () => ({ hiddenFrom: linkId => (linkId ? taskId => hidden.includes(Number(taskId)) : () => false) });
  app.use('/v1/browser/workflows', createWorkflowEngineRouter({ ...deps, requireEngineAuth, visibility, linkIdOf: req => (req.engineAuth.tokenId === 1 ? 'link-1' : null) }));
  return listen(app);
}

test('engine router: tokens, scope, and only the tasks the link may see', async () => {
  const { terminal, deps } = setup();
  const base = await engineApp(deps, { hidden: [8] });
  assert.equal((await call(base, 'GET', '/v1/browser/workflows/targets')).status, 401);
  assert.equal((await call(base, 'GET', '/v1/browser/workflows/targets', { headers: { Authorization: 'Bearer noscope' } })).status, 403);
  assert.equal((await call(base, 'POST', `/v1/browser/workflows/${WF}/run`, { body: {} })).status, 401);

  const link = { Authorization: 'Bearer link' };
  const seen = await call(base, 'GET', '/v1/browser/workflows/targets', { headers: link });
  assert.deepEqual(seen.body.sessions.map(row => row.task_id), ['7'], 'task 8 is hidden from this link');
  const all = await call(base, 'GET', '/v1/browser/workflows/targets', { headers: { Authorization: 'Bearer other' } });
  assert.deepEqual(all.body.sessions.map(row => row.task_id), ['7', '8'], 'a token that is not a link sees every task');

  const ok = await call(base, 'POST', `/v1/browser/workflows/${WF}/run`, { headers: link, body: { task_id: '7', terminal_id: 'term-1', vars: { search: 'x' } } });
  assert.equal(ok.status, 200);
  assert.equal(terminal.sent.length, 1);
  const hiddenRun = await call(base, 'POST', `/v1/browser/workflows/${WF}/run`, { headers: link, body: { task_id: '8', terminal_id: 'term-2', vars: { search: 'x' } } });
  assert.deepEqual([hiddenRun.status, hiddenRun.body.error], [404, 'SESSION_NOT_FOUND']);
  assert.equal(terminal.sent.length, 1, 'nothing is typed into a task the link may not see');
  const visibleToOthers = await call(base, 'POST', `/v1/browser/workflows/${WF}/run`, { headers: { Authorization: 'Bearer other' }, body: { task_id: '8', terminal_id: 'term-2', vars: { search: 'x' }, } });
  assert.deepEqual([visibleToOthers.status, visibleToOthers.body.error], [409, 'SESSION_BUSY'], 'a token that is not a link reaches the session (it is busy), the link got 404');
});

test('engine router: a workflow this engine does not have yet is "not synced" when the page names its version', async () => {
  const { deps } = setup({ flows: [] });
  const base = await engineApp(deps);
  const link = { Authorization: 'Bearer link' };
  const synced = await call(base, 'POST', `/v1/browser/workflows/${WF}/run`, { headers: link, body: { task_id: '7', terminal_id: 'term-1', updated_at: 3000 } });
  assert.deepEqual([synced.status, synced.body.error], [409, 'WORKFLOW_NOT_SYNCED']);
  const plain = await call(base, 'POST', `/v1/browser/workflows/${WF}/run`, { headers: link, body: { task_id: '7', terminal_id: 'term-1' } });
  assert.deepEqual([plain.status, plain.body.error], [404, 'WORKFLOW_NOT_FOUND']);
});

// ── The real /v1 router and the proxies ──
test('/v1 and the proxy: the capability, the token, the forward with updated_at, the refusal kept, and 501 before anything is sent', async () => {
  const db = require('../db');
  const { createAccessToken } = require('../services/engine-auth');
  const { encryptToken } = require('../lib/token-crypto');
  const { CAPABILITY } = require('../services/browser-workflows');
  assert.equal(CAPABILITY, 'browser:workflows');

  const engine = express();
  engine.use(express.json());
  engine.use('/v1', require('../routes/engine-v1'));
  const engineBase = await listen(engine);
  const token = createAccessToken(db, { role: 'operator', principalId: 'owner' }).token;
  const bearer = { Authorization: `Bearer ${token}` };

  assert.equal((await fetch(`${engineBase}/v1/browser/workflows/targets`)).status, 401);
  const info = await (await fetch(`${engineBase}/v1/info`, { headers: bearer })).json();
  assert.ok(info.capabilities.includes(CAPABILITY), 'the capability is in /v1/info');
  const targets = await call(engineBase, 'GET', '/v1/browser/workflows/targets', { headers: bearer });
  assert.equal(targets.status, 200);
  assert.deepEqual(Object.keys(targets.body).sort(), ['browser', 'engine', 'sessions']);

  // A stand-in engine records the body of the run and can refuse it.
  const hits = [];
  let refuse = false;
  const stand = express();
  stand.use(express.json());
  stand.get('/v1/info', (req, res) => res.json({ capabilities: [CAPABILITY] }));
  stand.get('/v1/browser/workflows/targets', (req, res) => { hits.push('targets'); res.json({ engine: { instance_id: 'k', name: 'K01' }, browser: { connected: false, name: null }, sessions: [] }); });
  stand.post('/v1/browser/workflows/:id/run', (req, res) => {
    hits.push({ id: req.params.id, body: req.body });
    if (refuse) return res.status(409).json({ error: 'SESSION_BUSY', message: 'The session is working; the run was not sent' });
    return res.json({ sent: true, session: { name: 'n', task_title: 't' }, prompt: 'p' });
  });
  const old = express();
  const oldHits = [];
  old.use((req, res, next) => { oldHits.push(`${req.method} ${req.path}`); next(); });
  old.get('/v1/info', (req, res) => res.json({ capabilities: ['tasks:read'] }));
  const cipher = encryptToken(token, process.env.SESSION_SECRET);
  const insert = (name, url) => db.prepare('INSERT INTO remote_servers (owner_id, name, base_url, token_cipher) VALUES (?, ?, ?, ?)').run('owner', name, url, cipher).lastInsertRowid;
  const standId = insert('stand', await listen(stand));
  const oldId = insert('old', await listen(old));

  const store = fakeStore([flow()]);
  const module_ = require('../services/browser-workflows');
  const original = module_.getBrowserWorkflows;
  module_.getBrowserWorkflows = () => store;
  const proxyApp = express();
  proxyApp.use(express.json());
  proxyApp.use('/api/remote-servers', require('../routes/remote-servers'));
  const proxyBase = await listen(proxyApp);
  try {
    const run = `/api/remote-servers/${standId}/browser-workflows/${WF}/run`;
    const sessionBody = { task_id: '3', terminal_id: 'term-2', vars: { search: 'x' }, stray: 'dropped' };
    const forwarded = await call(proxyBase, 'POST', run, { body: sessionBody });
    assert.equal(forwarded.status, 200);
    assert.equal(forwarded.body.sent, true);
    assert.deepEqual(hits.at(-1), { id: WF, body: { task_id: '3', terminal_id: 'term-2', vars: { search: 'x' }, updated_at: 3000 } });
    assert.equal((await call(proxyBase, 'GET', `/api/remote-servers/${standId}/browser-workflows/targets`)).body.engine.name, 'K01');

    refuse = true;
    const refused = await call(proxyBase, 'POST', run, { body: sessionBody });
    assert.deepEqual([refused.status, refused.body], [409, { error: 'SESSION_BUSY', message: 'The session is working; the run was not sent' }]);
    assert.deepEqual((await call(proxyBase, 'POST', `/api/remote-servers/${standId}/browser-workflows/wf_0000000000/run`, { body: sessionBody })).body.error, 'WORKFLOW_NOT_FOUND');
    assert.deepEqual((await call(proxyBase, 'POST', `/api/remote-servers/${standId}/browser-workflows/nope/run`, { body: sessionBody })).body.error, 'BAD_WORKFLOW_ID');

    for (const [method, suffix] of [['GET', '/targets'], ['POST', `/${WF}/run`]]) {
      const answer = await call(proxyBase, method, `/api/remote-servers/${oldId}/browser-workflows${suffix}`, { body: method === 'POST' ? sessionBody : undefined });
      assert.deepEqual([answer.status, answer.body.error], [501, 'BROWSER_WORKFLOWS_UNSUPPORTED']);
      assert.equal(answer.body.message, 'This device runs an older version without browser workflows; update it first');
    }
    assert.ok(!oldHits.some(hit => hit.includes('workflows')), 'nothing is sent to an engine without the capability');
    assert.equal((await call(proxyBase, 'GET', '/api/remote-servers/999999/browser-workflows/targets')).status, 404);
  } finally { module_.getBrowserWorkflows = original; }
});
