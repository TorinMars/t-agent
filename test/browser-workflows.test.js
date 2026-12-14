// Browser workflows, package S: the document (its validation), the store, the run records and the text a session is asked to run.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { EXAMPLE, SCHEMA, LIMITS, validateWorkflow, WorkflowError } = require('../lib/browser-workflow-schema');
const { createBrowserWorkflows, runPrompt } = require('../services/browser-workflows');

const clone = value => JSON.parse(JSON.stringify(value));
const target = (extra = {}) => ({ role: 'button', tag: 'button', name: 'Go', names: ['Go'], selector: '#go', ...extra });
const small = (extra = {}) => ({
  name: 'Open the page', site: 'acme.example', start_url: 'https://acme.example/',
  steps: [{ id: 's1', do: 'go', url: 'https://acme.example/' }], ...extra,
});
const problemOf = (input, field) => validateWorkflow(input).problems.find(item => item.field === field);

function store(options = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const clock = { now: 1000 };
  const changed = [];
  const service = createBrowserWorkflows({
    db, now: () => clock.now, deviceName: () => 'T01', settingChanged: group => changed.push(group),
    engineInfo: () => ({ instance_id: 'inst-1', name: 'T01' }), ...options,
  });
  return { db, clock, changed, service };
}

test('the example of the design is valid and comes back unchanged', () => {
  const { workflow, problems } = validateWorkflow(EXAMPLE);
  assert.deepEqual(problems, []);
  assert.deepEqual(workflow, EXAMPLE);
  assert.equal(SCHEMA.type, 'object');
});

test('every problem is answered at once, with the field', () => {
  const { problems } = validateWorkflow({
    name: '', start_url: 'ftp://acme.example', vars: [{ name: 'Bad Name', label: 'x' }, { name: 'q', label: 'Q' }, { name: 'q', label: 'Q2' }],
    steps: [{ do: 'press', key: 'a' }, { do: 'click' }, { do: 'dance' }, { do: 'type', text: '{{zzz}}', target: target() }],
  });
  const fields = problems.map(item => item.field);
  for (const field of ['name', 'start_url', 'vars[0].name', 'vars[2].name', 'steps[0].key', 'steps[1].target', 'steps[2].do', 'steps[3].text']) assert.ok(fields.includes(field), `${field} in ${fields.join(', ')}`);
});

test('the rules of the format: ids, inputs, templates, site, keys, waits', () => {
  assert.equal(problemOf(small({ steps: [{ id: 's1', do: 'go', url: 'https://acme.example/' }, { id: 's1', do: 'go', url: 'https://acme.example/b' }] }), 'steps[1].id').problem, '"s1" is used twice');
  assert.match(problemOf(small({ site: 'other.example' }), 'site').problem, /must be the host of start_url \(acme\.example\)/);
  assert.equal(validateWorkflow(small({ site: undefined })).workflow.site, 'acme.example', 'a missing site is the host of start_url');
  assert.equal(validateWorkflow(small({ site: 'www.Acme.example' })).workflow.site, 'acme.example');
  assert.ok(problemOf(small({ steps: [{ id: 's1', do: 'go', url: 'file:///etc/passwd' }] }), 'steps[0].url'));
  assert.deepEqual(validateWorkflow(small({ steps: [{ do: 'go', url: '{{base}}/x' }], vars: [{ name: 'base', label: 'Base', default: 'https://acme.example' }] })).problems, [], 'a go step may start with an input');
  const unused = validateWorkflow(small({ vars: [{ name: 'q', label: 'Q', default: 'a' }] }));
  assert.match(unused.problems[0].problem, /not used by any step/);
  assert.match(problemOf(small({ steps: [{ do: 'wait', for: { text: 'a', selector: '#b' } }] }), 'steps[0].for').problem, /exactly one/);
  assert.match(problemOf(small({ steps: [{ do: 'wait', for: {} }] }), 'steps[0].for').problem, /exactly one/);
  assert.ok(problemOf(small({ steps: [{ do: 'press', key: 'k' }] }), 'steps[0].key'), 'a single character needs Control or Meta');
  assert.deepEqual(validateWorkflow(small({ steps: [{ do: 'press', key: 'a', modifiers: ['Control', 'Control'] }] })).workflow.steps[0].modifiers, ['Control']);
  assert.ok(problemOf(small({ steps: [{ do: 'press', key: 'Hyper' }] }), 'steps[0].key'));
  assert.ok(problemOf(small({ steps: [{ do: 'click', target: target(), count: 3 }] }), 'steps[0].count'));
  assert.ok(problemOf(small({ steps: [{ do: 'click', target: target(), timeout_ms: 50 }] }), 'steps[0].timeout_ms'));
  assert.ok(problemOf(small({ steps: [{ do: 'manual' }] }), 'steps[0].note'));
  assert.ok(problemOf(small({ steps: [{ do: 'select', target: target(), values: [] }] }), 'steps[0].values'));
  assert.ok(problemOf(small({ steps: [{ do: 'check', target: target() }] }), 'steps[0].checked'));
});

test('unknown keys are dropped, strings trimmed, defaults filled, step ids made', () => {
  const { workflow, problems } = validateWorkflow(small({
    name: '  Open the page  ', evil: 1,
    steps: [{ do: 'click', target: target({ extra: 'x', role: '' }), junk: true }, { do: 'type', target: target(), text: 'hello' }],
  }));
  assert.deepEqual(problems, []);
  assert.equal(workflow.name, 'Open the page');
  assert.equal('evil' in workflow, false);
  assert.deepEqual(workflow.steps.map(item => item.id), ['s1', 's2']);
  assert.equal('junk' in workflow.steps[0], false);
  assert.equal('extra' in workflow.steps[0].target, false);
  assert.equal(workflow.steps[0].target.role, '');
  assert.equal(workflow.steps[1].clear, true);
  assert.equal(workflow.description, '');
});

test('limits: steps, inputs, names, document size', () => {
  const steps = Array.from({ length: 61 }, (_, i) => ({ id: `s${i + 1}`, do: 'go', url: 'https://acme.example/' }));
  const many = validateWorkflow(small({ steps }));
  assert.equal(many.problems[0].code, 'WORKFLOW_TOO_LARGE');
  const vars = Array.from({ length: 21 }, (_, i) => ({ name: `v${i}`, label: `V${i}`, default: 'a' }));
  assert.equal(validateWorkflow(small({ vars })).problems.find(item => item.field === 'vars').code, 'WORKFLOW_TOO_LARGE');
  assert.ok(problemOf(small({ name: 'x'.repeat(81) }), 'name'));
  assert.ok(problemOf(small({ description: 'x'.repeat(501) }), 'description'));
  assert.ok(problemOf(small({ vars: [{ name: 'q', label: 'Q', default: 'x'.repeat(501) }], steps: [{ do: 'type', target: target(), text: '{{q}}' }] }), 'vars[0].default'));
  const big = small({ steps: Array.from({ length: 60 }, () => ({ do: 'type', target: target({ names: ['a'.repeat(80), 'b'.repeat(80), 'c'.repeat(80), 'd'.repeat(80)], selector: 's'.repeat(500) }), text: 't'.repeat(2000) })) });
  assert.equal(validateWorkflow(big).problems[0].code, 'WORKFLOW_TOO_LARGE');
  const { service } = store();
  assert.throws(() => service.save(big), error => error.code === 'WORKFLOW_TOO_LARGE' && error.status === 413);
  assert.throws(() => service.save(small({ steps })), error => error.code === 'WORKFLOW_TOO_LARGE');
});

test('save: INVALID_WORKFLOW lists the problems; a secret is refused with the field', () => {
  const { service } = store();
  assert.throws(() => service.save(small({ name: '', steps: [] })), error => {
    assert.ok(error instanceof WorkflowError);
    assert.equal(error.code, 'INVALID_WORKFLOW');
    assert.equal(error.status, 400);
    assert.match(error.message, /^The workflow has 2 problems \(the format: tcli browser workflow schema\):\n {2}name: is required\n {2}steps: needs at least 1$/);
    assert.deepEqual(error.problems.map(item => item.field), ['name', 'steps']);
    return true;
  });
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const secret = small({ vars: [{ name: 'q', label: 'Q', default: jwt }], steps: [{ do: 'type', target: target(), text: '{{q}}' }] });
  assert.throws(() => service.save(secret), error => error.code === 'WORKFLOW_HAS_SECRET' && error.field === 'vars[0].default' && /"vars\[0\]\.default" looks like a secret/.test(error.message));
  const opaque = small({ steps: [{ do: 'type', target: target(), text: 'sk_' + 'live_abcdefghijklmnop1234567890' }] });
  assert.throws(() => service.save(opaque), error => error.code === 'WORKFLOW_HAS_SECRET' && error.field === 'steps[0].text');
  const query = small({ steps: [{ do: 'go', url: 'https://acme.example/a?token=abc123' }] });
  assert.throws(() => service.save(query), error => error.code === 'WORKFLOW_HAS_SECRET' && error.field === 'steps[0].url', 'a secret query is refused, not silently blanked');
  assert.deepEqual(service.list(), []);
});

test('save, replace, version and clocks', () => {
  const { service, clock, changed, db } = store();
  clock.now = 5000;
  const first = service.save(EXAMPLE);
  assert.equal(first.created, true);
  assert.match(first.workflow.id, /^wf_[a-z0-9]{10}$/);
  assert.notEqual(first.workflow.id, EXAMPLE.id, 'an unknown id makes a new workflow');
  assert.deepEqual([first.workflow.created_at, first.workflow.updated_at, first.workflow.updated_by, first.workflow.version], [5000, 5000, 'T01', 1]);
  assert.deepEqual(changed, ['browser-workflows']);
  assert.deepEqual(service.get(first.workflow.id), first.workflow);

  clock.now = 4000; // the clock went back: the stamp still goes forward
  const second = service.save({ ...first.workflow, name: 'Renamed', created_at: 1, version: 99 });
  assert.equal(second.created, false);
  assert.equal(second.workflow.id, first.workflow.id);
  assert.equal(second.workflow.created_at, 5000, 'created_at is kept');
  assert.equal(second.workflow.updated_at, 5001);
  assert.equal(second.workflow.version, 2);
  assert.equal(service.list().length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state').get().n, 1);

  const bad = service.save({ ...small(), id: 'not-an-id' });
  assert.match(bad.workflow.id, /^wf_[a-z0-9]{10}$/, 'an id of the wrong form is a missing one');
  assert.throws(() => service.get('nope'), error => error.code === 'BAD_WORKFLOW_ID');
  assert.throws(() => service.get('wf_0000000000'), error => error.code === 'WORKFLOW_NOT_FOUND' && error.status === 404);
});

test('the limit of 50 workflows', () => {
  const { service } = store();
  for (let i = 0; i < LIMITS.workflows; i += 1) service.save(small({ name: `W${i}` }));
  assert.throws(() => service.save(small({ name: 'one more' })), error => error.code === 'WORKFLOW_LIMIT' && error.status === 409);
  const id = service.list()[0].id;
  assert.equal(service.save({ ...service.get(id), name: 'Replaced' }).created, false, 'a replace is not a new one');
});

test('list: newest first, by site, with the summary', () => {
  const { service, clock } = store();
  clock.now = 100; const a = service.save(small({ name: 'A' })).workflow;
  clock.now = 200;
  const b = service.save(EXAMPLE).workflow;
  assert.deepEqual(service.list().map(item => item.name), ['Export the weekly report', 'A']);
  assert.deepEqual(service.list({ site: 'https://www.acme.example/x' }).map(item => item.id), [b.id, a.id]);
  assert.deepEqual(service.list({ site: 'other.example' }), []);
  assert.deepEqual(service.list()[0], { id: b.id, name: b.name, site: 'acme.example', steps: 7, vars: ['search', 'period'], updated_at: 200, updated_by: 'T01', last_run: null });
});

test('patch: name, description, defaults; a cleared default becomes null', () => {
  const { service, clock, changed } = store();
  clock.now = 10;
  const { workflow } = service.save(EXAMPLE);
  changed.length = 0;
  clock.now = 20;
  const patched = service.patch(workflow.id, { name: 'Weekly', description: 'Every Monday', defaults: { search: null, period: 'Last month' } }, { by: 'K01' });
  assert.equal(patched.name, 'Weekly');
  assert.equal(patched.description, 'Every Monday');
  assert.equal(patched.vars[0].default, null);
  assert.equal(patched.vars[1].default, 'Last month');
  assert.deepEqual([patched.version, patched.updated_by, patched.updated_at, patched.created_at], [2, 'K01', 20, 10]);
  assert.deepEqual(patched.steps, workflow.steps);
  assert.deepEqual(changed, ['browser-workflows']);
  assert.throws(() => service.patch(workflow.id, { defaults: { nope: 'x' } }), error => error.code === 'INVALID_WORKFLOW' && error.problems[0].field === 'defaults.nope');
  assert.throws(() => service.patch(workflow.id, { name: '' }), error => error.code === 'INVALID_WORKFLOW');
  assert.throws(() => service.patch(workflow.id, { defaults: { search: 'a'.repeat(501) } }), error => error.code === 'INVALID_WORKFLOW');
  assert.equal(service.get(workflow.id).name, 'Weekly', 'a refused change leaves the workflow as it was');
});

test('remove writes a tombstone, drops the runs and clears on a new save of the id', () => {
  const { service, db, changed } = store();
  const { workflow } = service.save(small());
  service.startRun(workflow.id, { steps_total: 1 });
  changed.length = 0;
  assert.deepEqual(service.remove(workflow.id), { id: workflow.id, removed: true });
  assert.deepEqual(changed, ['browser-workflows']);
  assert.throws(() => service.get(workflow.id), error => error.code === 'WORKFLOW_NOT_FOUND');
  assert.throws(() => service.remove(workflow.id), error => error.code === 'WORKFLOW_NOT_FOUND');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM system_state WHERE key = ?').get('browser_workflow_runs_v1').n, 0, 'the runs are gone');
  const tombstones = JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get('browser_workflows_tombstones_v1').value);
  assert.deepEqual(Object.keys(tombstones), [workflow.id]);
  assert.equal(tombstones[workflow.id].updated_by, 'T01');
});

test('runs: the record, the owner, live in memory only, 10 kept, 30 days, a lost run', () => {
  const { service, clock, changed, db } = store();
  clock.now = 1000;
  const { workflow } = service.save(EXAMPLE);
  const session = { key: 'inst-1|7|term-9', name: 'Claude', task_title: 'Reports', agent: 'claude' };
  const run = service.startRun(workflow.id, { session, steps_total: 7, vars: ['search', 'Bad Name'], owner: '7|term-9' });
  assert.match(run.id, /^wr_[a-z0-9]{10}$/);
  assert.deepEqual({ ...run, id: undefined }, {
    id: undefined, workflow_id: workflow.id, workflow_version: 1, engine: { instance_id: 'inst-1', name: 'T01' }, session,
    started_at: 1000, finished_at: null, outcome: 'running', steps_total: 7, steps_done: 0, from: 1, failed: null, vars: ['search'],
  });
  assert.deepEqual(changed.slice(-1), ['browser-workflows']);

  changed.length = 0;
  clock.now = 2000;
  const stepped = service.updateRun(run.id, { step: 3 }, { owner: '7|term-9' });
  assert.deepEqual(stepped.live, { step: 3 });
  assert.deepEqual(changed, [], 'a step is not a setting change');
  assert.equal(JSON.parse(db.prepare('SELECT value FROM system_state WHERE key = ?').get('browser_workflow_runs_v1').value)[workflow.id][0].steps_done, 0, 'a step is kept in memory only');
  assert.throws(() => service.updateRun(run.id, { step: 9 }, { owner: '7|term-9' }), error => error.code === 'VALIDATION_FAILED');

  assert.throws(() => service.updateRun(run.id, { step: 1 }, { owner: '8|term-9' }), error => error.code === 'WORKFLOW_RUN_NOT_FOUND' && error.status === 404);
  assert.throws(() => service.updateRun(run.id, { step: 1 }, {}), error => error.code === 'WORKFLOW_RUN_NOT_FOUND');
  assert.throws(() => service.updateRun('wr_0000000000', { step: 1 }, { owner: '7|term-9' }), error => error.code === 'WORKFLOW_RUN_NOT_FOUND');

  assert.throws(() => service.updateRun(run.id, { outcome: 'bogus' }, { owner: '7|term-9' }), error => error.code === 'VALIDATION_FAILED');

  clock.now = 3000;
  const ended = service.updateRun(run.id, { outcome: 'failed', steps_done: 2, failed: { step: 3, code: 'WORKFLOW_TARGET_NOT_FOUND', message: 'x'.repeat(300) } }, { owner: '7|term-9' });
  assert.equal(ended.outcome, 'failed');
  assert.equal(ended.finished_at, 3000);
  assert.equal(ended.steps_done, 2);
  assert.equal(ended.failed.message.length, 200);
  assert.equal('live' in ended, false);
  assert.deepEqual(changed, ['browser-workflows']);
  assert.equal(service.updateRun(run.id, { outcome: 'ok', steps_done: 7 }, { owner: '7|term-9' }).outcome, 'failed', 'a finished run does not change again');
  assert.equal(service.runs(workflow.id)[0].outcome, 'failed');
  assert.deepEqual(service.summaryOf(workflow).last_run.id, run.id);

  // 10 kept
  for (let i = 0; i < 12; i += 1) { clock.now += 10; service.startRun(workflow.id, { owner: 'x|y' }); }
  const kept = service.runs(workflow.id);
  assert.equal(kept.length, 10);
  assert.ok(kept[0].started_at > kept[9].started_at, 'newest first');

  // a lost run reads as stopped; the record itself stays running
  const lone = store();
  lone.clock.now = 1000;
  const wf = lone.service.save(small()).workflow;
  const r = lone.service.startRun(wf.id, { steps_total: 1, owner: 'a|b' });
  lone.clock.now += LIMITS.lostRunMs - 1;
  assert.equal(lone.service.runs(wf.id)[0].outcome, 'running');
  lone.clock.now += 2;
  const lost = lone.service.runs(wf.id)[0];
  assert.equal(lost.outcome, 'stopped');
  assert.deepEqual(lost.failed, { step: 1, code: 'WORKFLOW_RUN_LOST', message: 'The run did not report its end' });
  assert.equal(JSON.parse(lone.db.prepare('SELECT value FROM system_state WHERE key = ?').get('browser_workflow_runs_v1').value)[wf.id][0].outcome, 'running');
  lone.clock.now += 5;
  assert.equal(lone.service.updateRun(r.id, { step: 1 }, { owner: 'a|b' }).outcome, 'running', 'a report is a sign of life: the run is not lost');

  // none older than 30 days
  lone.clock.now += LIMITS.runMaxAgeMs + 1;
  assert.deepEqual(lone.service.runs(wf.id), []);
  assert.equal(lone.service.summaryOf(wf).last_run, null);
});

test('a run after a restart: the owner comes from the session key, live is gone', () => {
  const { service, db, clock } = store();
  clock.now = 1000;
  const { workflow } = service.save(small());
  const run = service.startRun(workflow.id, { session: { key: 'inst-1|7|term-9', name: 'C' }, steps_total: 1, owner: '7|term-9' });
  const again = createBrowserWorkflows({ db, now: () => clock.now, deviceName: () => 'T01', settingChanged: () => {} });
  assert.equal(again.runs(workflow.id)[0].live, undefined);
  assert.equal(again.updateRun(run.id, { outcome: 'ok', steps_done: 1 }, { owner: '7|term-9' }).outcome, 'ok');
  assert.throws(() => again.updateRun(run.id, { outcome: 'ok' }, { owner: '8|term-9' }), error => error.code === 'WORKFLOW_RUN_NOT_FOUND');
});

test('run input values are never part of a run record', () => {
  const { service, db } = store();
  const { workflow } = service.save(EXAMPLE);
  service.startRun(workflow.id, { vars: ['search'], owner: 'a|b', values: { search: 'TOPSECRETVALUE' } });
  assert.ok(!db.prepare('SELECT value FROM system_state').all().some(row => row.value.includes('TOPSECRETVALUE')));
});

test('runPrompt: only changed inputs, POSIX quoting, double quotes removed from the name', () => {
  const workflow = { ...EXAMPLE, name: 'Export "the" report' };
  assert.equal(runPrompt(workflow, {}), 'Run the browser workflow "Export the report": tcli browser workflow run wf_k3f9x2m1q8. If a step fails, read what it printed, finish the steps left by hand only if you are sure what they mean, and tell me what changed on the page.');
  assert.equal(runPrompt(workflow, { search: 'Q3 revenue', period: 'Last week' }), runPrompt(workflow, {}), 'defaults are left out');
  assert.match(runPrompt(workflow, { search: 'Q4 revenue', period: 'Last week' }), /run wf_k3f9x2m1q8 --var search='Q4 revenue'\. If a step fails/);
  assert.match(runPrompt(workflow, { search: "it's", period: 'Last month' }), /--var search='it'\\''s' --var period='Last month'\./);
  const none = { ...workflow, vars: [{ name: 'must', label: 'Must', default: null, kind: 'text' }] };
  assert.match(runPrompt(none, { must: 'a' }), /--var must='a'\./);
  assert.match(runPrompt(workflow, { search: 'a', unknown: 'b' }), /--var search='a'\. /, 'an unknown name is ignored');
  const { service } = store();
  assert.equal(service.runPrompt(workflow, {}), runPrompt(workflow, {}));
});

test('warnings: a short list of sentences is kept, an empty one is not stored, a long or odd one is refused', () => {
  const sentence = 'This recording has clicks and a request that saves something, but no typing, key or paste: the replay will click but will not type text';
  assert.deepEqual(validateWorkflow({ ...EXAMPLE, warnings: [sentence] }).workflow.warnings, [sentence]);
  for (const empty of [undefined, []]) {
    const { workflow, problems } = validateWorkflow({ ...EXAMPLE, warnings: empty });
    assert.deepEqual(problems, []);
    assert.equal('warnings' in workflow, false, 'no field when there is no warning');
  }
  assert.ok(validateWorkflow({ ...EXAMPLE, warnings: ['x'.repeat(301)] }).problems.some(item => item.field === 'warnings[0]'));
  assert.ok(validateWorkflow({ ...EXAMPLE, warnings: ['a', 'b', 'c', 'd', 'e', 'f'] }).problems.some(item => item.field === 'warnings'));
  assert.ok(validateWorkflow({ ...EXAMPLE, warnings: 'text' }).problems.some(item => item.field === 'warnings'));
});
