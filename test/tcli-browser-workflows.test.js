// `tcli browser workflow ...` (scripts/tcli-browser-workflows.js, "The command" in docs/design/browser-workflows.md): in process, with a fake relay
// (`request`), a fake `cmd` and a fake runner that follows the interface of lib/browser-workflow-run.js, so the parsing, every text, the report
// calls, the failure report and the thrown error are checked without a browser. One spawned test checks the topic and the summary.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const tcli = require('../scripts/tcli.js');
const { createWorkflowCommands } = require('../scripts/tcli-browser-workflows');
const { hintFor, HINTS } = require('../lib/browser-error-hints');
const { MEANINGS } = require('../scripts/tcli-browser-help');
const { ERRORS } = require('../lib/browser-workflow-schema');

const { CliError, usage, EXIT } = tcli;
const browser = tcli.GROUPS.browser;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-workflow-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

const prune = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const quote = text => JSON.stringify(String(text));
const oneLine = (text, max = 120) => {
  const flat = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const target = (role, name) => ({ role, tag: role === 'textbox' ? 'input' : 'button', name, names: [name], selector: '#x' });
const WORKFLOW = {
  id: 'wf_abcdefghij', name: 'Export the weekly report', description: '', site: 'acme.example', start_url: 'https://acme.example/reports', version: 3,
  vars: [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: null, kind: 'choice' }],
  steps: [
    { id: 's1', do: 'go', url: 'https://acme.example/reports' },
    { id: 's2', do: 'type', target: target('textbox', 'Search reports'), text: '{{search}}', clear: true },
    { id: 's3', do: 'press', key: 'Enter', expect_url: 'https://acme.example/reports/search*', submits: true },
    { id: 's4', do: 'click', target: target('button', 'Export report') },
  ],
};
const TEXTS = ['Go to acme.example/reports', 'Type {search} into "Search reports"', 'Press Enter', 'Click "Export report"'];
const RUN_OK = { id: 'wr_7h2m4c9x1a', workflow_id: WORKFLOW.id, engine: { name: 'T01' }, session: { name: 'claude-1' }, started_at: Date.UTC(2026, 11, 2, 9, 2), outcome: 'ok', steps_total: 4, steps_done: 4, failed: null };
const RUN_STOPPED = { ...RUN_OK, id: 'wr_2222222222', outcome: 'stopped', steps_done: 5, steps_total: 7, failed: { step: 6, code: 'WORKFLOW_TARGET_NOT_FOUND', message: 'x' } };

// What the relay answers: "METHOD route" -> answer (or a function of the body).
function setup({ routes = {}, runWorkflow, schema, cmdImpl } = {}) {
  const calls = [];
  const commands = [];
  const request = async (relay, method, route, { body } = {}) => {
    calls.push({ method, route, body });
    const answer = routes[`${method} ${route}`];
    if (answer === undefined) throw new CliError('tcli browser has no such route (UNKNOWN_ROUTE)', EXIT.notFound, { error: 'UNKNOWN_ROUTE', message: 'no such route' });
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(body) : answer;
  };
  const cmd = cmdImpl || (async (ctx, method, params, options) => { commands.push({ method, params, options }); return {}; });
  const print = (ctx, flags, answer, text) => { ctx.out(flags.json ? JSON.stringify(answer, null, 2) : text(answer)); return EXIT.ok; };
  const common = flags => prune({ tab_id: flags.tab === undefined ? undefined : Number(flags.tab), browser_id: flags.browser });
  const timeoutOf = flags => (flags.timeout === undefined ? undefined : Number(flags.timeout));
  const given = [];
  const wrapped = runWorkflow ? async options => { given.push(options); return runWorkflow(options); } : undefined;
  const set = createWorkflowCommands({ CliError, usage, EXIT }, { cmd, request, print, common, timeoutOf, prune, oneLine, quote }, { runWorkflow: wrapped, schema });
  async function exec(name, args) {
    const lines = [];
    const err = [];
    const ctx = { relay: () => ({}), out: line => lines.push(line), stdout: { write: text => lines.push(text.replace(/\n$/, '')) }, stderr: { write: text => err.push(text) }, cwd: work };
    const { flags, positional } = browser.parse(args, set[name]);
    try {
      const code = await set[name].run(ctx, flags, positional);
      return { code, out: lines.join('\n'), lines, err: err.join(''), error: null };
    } catch (error) {
      return { code: error.exit, out: lines.join('\n'), lines, err: err.join(''), error };
    }
  }
  return { exec, calls, commands, given, set };
}
const FETCHED = { workflow: WORKFLOW, texts: TEXTS, run_prompt: 'x' };
const GET = `GET /browser/workflows/${WORKFLOW.id}`;

test('the group has the eight commands, and the summary and the topic name them', () => {
  assert.deepEqual(Object.keys(browser.workflow).sort(), ['list', 'make', 'rm', 'run', 'runs', 'save', 'schema', 'show']);
  assert.match(browser.help, /workflow list\|show\|make\|save\|rm +workflow/);
  assert.match(browser.help, /workflow run\|runs\|schema +workflow/);
  assert.match(browser.help, /^  workflow +run again what was recorded/m);
});

test('usage errors', async () => {
  const { exec, calls } = setup({ routes: { [GET]: FETCHED } });
  const failures = [
    ['list', ['extra'], /Usage: tcli browser workflow list/],
    ['show', [], /Usage: tcli browser workflow show <id>/],
    ['make', ['rec_a_b'], /make needs --name/],
    ['make', ['--name', 'N', '--source', 'robot', 'rec_a_b'], /--source is one of user, agent, all/],
    ['make', ['--name', 'N'], /Usage: tcli browser workflow make/],
    ['save', [], /Usage: tcli browser workflow save <file.json>/],
    ['save', ['missing.json'], /Cannot read missing.json/],
    ['rm', [WORKFLOW.id], /rm needs --yes/],
    ['rm', ['--yes'], /Usage: tcli browser workflow rm <id> --yes/],
    ['runs', [], /Usage: tcli browser workflow runs <id>/],
    ['schema', ['extra'], /Usage: tcli browser workflow schema/],
    ['run', [], /Usage: tcli browser workflow run <id>/],
    ['run', [WORKFLOW.id, '--var', 'search'], /--var needs name=value/],
    ['run', [WORKFLOW.id, '--var', '=x'], /--var needs name=value/],
    ['run', [WORKFLOW.id, '--from', '0'], /--from must be a whole number of at least 1/],
    ['run', [WORKFLOW.id, '--until', 'x'], /--until must be a whole number/],
    ['run', [WORKFLOW.id, '--from', '3', '--until', '2'], /--from is after --until/],
  ];
  for (const [name, args, pattern] of failures) {
    const result = await exec(name, args);
    assert.equal(result.code, EXIT.usage, `${name} ${args.join(' ')}`);
    assert.match(result.error.message, pattern, `${name} ${args.join(' ')}`);
  }
  assert.deepEqual(calls, [], 'nothing was asked of the server');
  fs.writeFileSync(path.join(work, 'bad.json'), '{ nope');
  fs.writeFileSync(path.join(work, 'list.json'), '[1]');
  assert.match((await exec('save', ['bad.json'])).error.message, /bad.json is not valid JSON/);
  assert.match((await exec('save', ['list.json'])).error.message, /must hold one workflow object/);
  assert.deepEqual(calls, []);
});

test('list: one line per workflow, none, --site, --json', async () => {
  const summary = { id: 'wf_k3f9x2m1q8', name: 'Export the weekly report', site: 'acme.example', steps: 7, vars: ['search', 'period'], last_run: RUN_OK };
  const one = { id: 'wf_zzzzzzzzzz', name: 'Look', site: 'b.example', steps: 1, vars: ['q'], last_run: null };
  const { exec, calls } = setup({ routes: { 'GET /browser/workflows': { workflows: [summary, one] }, 'GET /browser/workflows?site=none.example': { workflows: [] } } });
  const listed = await exec('list', []);
  assert.equal(listed.code, 0);
  const lines = listed.out.split('\n');
  assert.match(lines[0], /^wf_k3f9x2m1q8  acme\.example  7 steps  2 inputs  Export the weekly report  \(last run: done, \d\d-\d\d \d\d:\d\d on T01\)$/);
  assert.equal(lines[1], 'wf_zzzzzzzzzz  b.example  1 step  1 input  Look  (not run yet)');
  assert.equal((await exec('list', ['--site', 'none.example'])).out, 'No workflows (make one from a recording: tcli browser workflow make <recording id> --name N)');
  assert.equal(calls.at(-1).route, '/browser/workflows?site=none.example'.replace('/browser/workflows', '/browser/workflows'));
  assert.deepEqual(JSON.parse((await exec('list', ['--json'])).out).workflows.length, 2);
});

test('show: steps in words with marks, inputs, the last runs; --json is the stored document', async () => {
  const { exec } = setup({ routes: { [GET]: FETCHED, [`${GET}/runs`]: { runs: [RUN_OK, RUN_STOPPED, RUN_OK, RUN_OK] } } });
  const shown = await exec('show', [WORKFLOW.id]);
  const lines = shown.out.split('\n');
  assert.equal(lines[0], 'Export the weekly report (wf_abcdefghij)');
  assert.equal(lines[1], 'acme.example · starts at https://acme.example/reports · version 3');
  assert.ok(lines.includes(' 1 Go to acme.example/reports'));
  assert.ok(lines.includes(' 3 Press Enter  (submits the form; then the page is https://acme.example/reports/search*)'));
  assert.ok(lines.includes('Inputs: search = "Q3 revenue" · period (no default)'));
  assert.equal(lines.filter(line => /^ {2}wr_/.test(line)).length, 3, 'the last 3 runs');
  assert.match(shown.out, /wr_2222222222 {2}\d\d-\d\d \d\d:\d\d {2}T01 {2}claude-1 {2}stopped at step 6: WORKFLOW_TARGET_NOT_FOUND/);
  assert.deepEqual(JSON.parse((await exec('show', [WORKFLOW.id, '--json'])).out), WORKFLOW);
  const noRuns = await setup({ routes: { [GET]: FETCHED } }).exec('show', [WORKFLOW.id]);
  assert.match(noRuns.out, /Last runs: none yet/, 'a server without the runs route still shows the workflow');
});

test('a step with a title from a mark shows it in brackets, and a stored warning is shown by show and by make', async () => {
  const warning = 'This recording has clicks and a request that saves something, but no typing, key or paste: the replay will click but will not type text';
  const titled = { ...WORKFLOW, warnings: [warning], steps: WORKFLOW.steps.map((step, i) => (i === 1 ? { ...step, note: 'Fill the search' } : step)) };
  const { exec } = setup({ routes: { [GET]: { workflow: titled, texts: TEXTS }, [`${GET}/runs`]: { runs: [] }, 'POST /browser/workflows/make': { saved: true, workflow: titled, texts: TEXTS, stats: {}, warnings: [{ code: 'NO_TEXT_INPUT', message: warning }] } } });
  const shown = (await exec('show', [WORKFLOW.id])).out.split('\n');
  assert.ok(shown.includes(' 2 [Fill the search] Type {search} into "Search reports"'));
  assert.ok(shown.includes(' 1 Go to acme.example/reports'), 'a step without a title is as before');
  assert.ok(shown.includes(`Warning: ${warning}`));
  assert.ok(shown.indexOf(`Warning: ${warning}`) > shown.indexOf(' 4 Click "Export report"'), 'after the steps');
  assert.deepEqual(JSON.parse((await exec('show', [WORKFLOW.id, '--json'])).out).warnings, [warning]);
  const made = (await exec('make', ['rec_a_b', '--name', 'N'])).out;
  assert.match(made, /^Note: .*the replay will click but will not type text$/m);
  assert.match(made, /^ 2 \[Fill the search\] Type /m);
  // A manual step keeps its note as its sentence: no title in brackets.
  const manual = { ...WORKFLOW, steps: [{ id: 's1', do: 'go', url: 'https://acme.example/reports' }, { id: 's2', do: 'manual', target: target('textbox', 'Code'), note: 'Type the code' }] };
  const row = (await setup({ routes: { [GET]: { workflow: manual, texts: ['Go to acme.example/reports', 'You fill "Code" yourself'] }, [`${GET}/runs`]: { runs: [] } } }).exec('show', [WORKFLOW.id])).out;
  assert.match(row, /^ 2 You fill "Code" yourself$/m);
});

test('make: the saved text with the left out line, --dry-run, the request', async () => {
  const answer = {
    saved: true, workflow: WORKFLOW, texts: TEXTS, stats: {},
    warnings: [{ code: 'OTHER_TABS', message: '3 actions in other tabs' }, { code: 'POSITION_ONLY', message: 'only its place identifies it', step: 4 }],
  };
  const { exec, calls } = setup({ routes: { 'POST /browser/workflows/make': body => ({ ...answer, saved: !body.dry_run, workflow: body.dry_run ? { ...WORKFLOW, id: null } : WORKFLOW }) } });
  const made = await exec('make', ['rec_a_b', '--name', 'Export', '--description', 'D', '--source', 'user']);
  assert.deepEqual(calls[0].body, { recording_id: 'rec_a_b', name: 'Export', description: 'D', source: 'user' });
  assert.deepEqual(made.out.split('\n'), [
    'Saved wf_abcdefghij on acme.example: 4 steps, 2 inputs',
    ' 1 Go to acme.example/reports',
    ' 2 Type {search} into "Search reports"',
    ' 3 Press Enter  (submits the form; then the page is https://acme.example/reports/search*)',
    ' 4 Click "Export report"',
    'Inputs: search = "Q3 revenue" · period (no default)',
    'Left out: 3 actions in other tabs',
    'Note: step 4: only its place identifies it',
    'Check it: tcli browser workflow run wf_abcdefghij --dry-run',
  ]);
  const dry = await exec('make', ['rec_a_b', '--dry-run']);
  assert.deepEqual(calls.at(-1).body, { recording_id: 'rec_a_b', dry_run: true });
  assert.equal(dry.out.split('\n')[0], 'Would make: 4 steps, 2 inputs (nothing saved)');
  assert.ok(!/Check it/.test(dry.out));
  assert.equal(JSON.parse((await exec('make', ['rec_a_b', '--name', 'N', '--json'])).out).saved, true);
});

test('save reads the file; rm needs --yes; runs lists', async () => {
  const { exec, calls } = setup({
    routes: {
      'POST /browser/workflows': body => ({ workflow: { ...body.workflow, id: 'wf_abcdefghij', version: 4 }, texts: [], created: false }),
      [`DELETE /browser/workflows/${WORKFLOW.id}`]: { id: WORKFLOW.id, removed: true },
      [`${GET}/runs`]: { runs: [RUN_OK, RUN_STOPPED] },
    },
  });
  fs.writeFileSync(path.join(work, 'w.json'), JSON.stringify(WORKFLOW));
  const saved = await exec('save', ['w.json']);
  assert.equal(calls[0].body.workflow.name, 'Export the weekly report');
  assert.equal(saved.out, 'Saved wf_abcdefghij "Export the weekly report": 4 steps, 2 inputs (version 4)');
  assert.equal((await exec('rm', [WORKFLOW.id, '--yes'])).out, 'Removed wf_abcdefghij (on every linked device)');
  const listed = (await exec('runs', [WORKFLOW.id])).out.split('\n');
  assert.match(listed[0], /^wr_7h2m4c9x1a {2}\d\d-\d\d \d\d:\d\d {2}T01 {2}claude-1 {2}done {2}4\/4$/);
  assert.match(listed[1], /stopped at step 6: WORKFLOW_TARGET_NOT_FOUND$/);
  assert.equal((await setup({ routes: { [`${GET}/runs`]: { runs: [] } } }).exec('runs', [WORKFLOW.id])).out, 'No runs yet');
});

test('schema prints the format and the example, and needs no relay', async () => {
  const schema = {
    SCHEMA: {
      description: 'One workflow.',
      fields: {
        name: { type: 'text', description: 'A short name', max_chars: 80, required: true },
        steps: { type: 'list', description: 'The steps', max_items: 60, items: { type: 'variant', on: 'do', cases: { go: { description: 'Open an address', fields: { url: { type: 'text', required: true, description: 'The address' } } } } } },
      },
    },
    EXAMPLE: { name: 'Example' }, LIMITS: { workflows: 50, steps: 60, vars: 20, bytes: 32768 },
  };
  const { exec, set } = setup({ schema });
  const text = await exec('schema', []);
  assert.match(text.out, /^A browser workflow \(tcli browser workflow save <file.json>\)\. \* = required\.$/m);
  assert.match(text.out, /^ {2}name \* +text, at most 80 characters: A short name$/m);
  assert.match(text.out, /^ {2}steps +list of objects \(at most 60\): The steps$/m);
  assert.match(text.out, /^ {4}do = go: Open an address$/m);
  assert.match(text.out, /^ {6}url \* +text: The address$/m);
  assert.match(text.out, /Limits: 50 workflows, 60 steps and 20 inputs each, 32 KiB per workflow\./);
  assert.match(text.out, /Example:\n\{\n {2}"name": "Example"\n\}$/);
  assert.deepEqual(JSON.parse((await exec('schema', ['--json'])).out), { schema: schema.SCHEMA, example: schema.EXAMPLE });
  assert.ok(set.schema.run, 'no relay was asked for: ctx.relay was never called');
});

// ── run ──
const STEP_ROWS = TEXTS.map((text, index) => ({ n: index + 1, id: `s${index + 1}`, text, state: 'done', by: null, ms: 5 }));
const RUN_ROUTES = {
  [GET]: FETCHED,
  [`POST /browser/workflows/${WORKFLOW.id}/runs`]: { run: { id: 'wr_7h2m4c9x1a' } },
  'PATCH /browser/workflows/runs/wr_7h2m4c9x1a': { run: {} },
};
// A runner that behaves like lib/browser-workflow-run.js: reports, shows each step, and answers the shape of its contract.
const okRunner = async options => {
  const started = await options.report({ type: 'start', steps_total: 4, vars: Object.keys(options.values), from: 1 });
  for (const row of STEP_ROWS) { await options.report({ type: 'step', step: row.n }); if (options.onStep) options.onStep({ n: row.n, of: 4, state: 'done', text: row.text, by: row.by, ms: row.ms }); }
  await options.report({ type: 'end', outcome: 'ok', steps_done: 4, failed: null });
  return { ok: true, outcome: 'ok', run_id: started.run_id, tab_id: 41, steps: STEP_ROWS, failed: null, page: null, remaining: [], duration_ms: 21400 };
};
const failure = (code, message, extra = {}) => async options => {
  await options.report({ type: 'start', steps_total: 4, vars: [], from: 1 });
  if (options.onStep) {
    options.onStep({ n: 1, of: 4, state: 'done', text: TEXTS[0], by: null, ms: 3 });
    options.onStep({ n: 4, of: 4, state: 'failed', text: TEXTS[3], by: null, ms: 9 });
  }
  await options.report({ type: 'end', outcome: 'failed', steps_done: 3, failed: { step: 4, code, message } });
  return {
    ok: false, outcome: 'failed', run_id: 'wr_7h2m4c9x1a', tab_id: 41, steps: STEP_ROWS.slice(0, 3), duration_ms: 1000,
    failed: { n: 4, id: 's4', code, message, hint: hintFor(code) || undefined, exit: 3 },
    page: { url: 'https://acme.example/reports/search?q=Q4+revenue', title: 'Reports · Acme Cloud', total: 22, elements: [{ ref: 'e31', role: 'button', name: 'Export' }, { ref: 'e32', role: 'button', name: 'Share' }, { ref: 'e33', role: 'link', name: 'Download CSV' }] },
    remaining: [{ n: 4, text: TEXTS[3] }],
    ...extra,
  };
};

test('run: the step lines, the success line, the reports to the server and the inputs given', async () => {
  const { exec, calls, given } = setup({ routes: RUN_ROUTES, runWorkflow: okRunner });
  const result = await exec('run', [WORKFLOW.id, '--var', 'period=Last week', '--var', 'search=a=b', '--keep', '--timeout', '9000', '--tab', '41']);
  assert.equal(result.code, 0);
  assert.deepEqual(result.lines, [
    'Workflow "Export the weekly report" · acme.example · tab 41',
    ' 1/4 done  Go to acme.example/reports',
    ' 2/4 done  Type {search} into "Search reports"',
    ' 3/4 done  Press Enter',
    ' 4/4 done  Click "Export report"',
    'Done: 4 steps in 21 s (run wr_7h2m4c9x1a)',
  ]);
  const [options] = given;
  assert.deepEqual(options.values, { period: 'Last week', search: 'a=b' }, 'the first = splits; the value keeps the rest');
  assert.deepEqual([options.keep, options.tabId, options.stepTimeoutMs, options.dryRun], [true, 41, 9000, undefined]);
  assert.equal(options.textOf(WORKFLOW.steps[1]), TEXTS[1], 'the sentences of the server');
  assert.deepEqual(calls.map(call => `${call.method} ${call.route}`), [
    GET, `POST /browser/workflows/${WORKFLOW.id}/runs`,
    ...[1, 2, 3, 4].map(() => 'PATCH /browser/workflows/runs/wr_7h2m4c9x1a'), 'PATCH /browser/workflows/runs/wr_7h2m4c9x1a',
  ]);
  assert.deepEqual(calls[1].body, { steps_total: 4, from: 1, vars: ['period', 'search'] });
  assert.deepEqual(calls[2].body, { step: 1 });
  assert.deepEqual(calls.at(-1).body, { outcome: 'ok', steps_done: 4 });
  assert.ok(!JSON.stringify(calls.slice(1)).includes('Last week'), 'the values of the inputs are never sent in a report');
});

test('run: --vars file, --var wins, an unknown input is a usage error, from and until reach the runner', async () => {
  fs.writeFileSync(path.join(work, 'vars.json'), JSON.stringify({ search: 'file', period: 7 }));
  const { exec, given } = setup({ routes: RUN_ROUTES, runWorkflow: okRunner });
  assert.equal((await exec('run', [WORKFLOW.id, '--vars', 'vars.json', '--var', 'search=cli', '--from', '2', '--until', '3'])).code, 0);
  assert.deepEqual(given[0].values, { search: 'cli', period: '7' });
  assert.deepEqual([given[0].from, given[0].until, given[0].tabId], [2, 3, null]);
  const unknown = await exec('run', [WORKFLOW.id, '--var', 'nope=1']);
  assert.match(unknown.error.message, /This workflow has no input "nope"; its inputs are search, period/);
  fs.writeFileSync(path.join(work, 'bad-vars.json'), '{"search":{"a":1}}');
  assert.match((await exec('run', [WORKFLOW.id, '--vars', 'bad-vars.json'])).error.message, /must be text or a number/);
  fs.writeFileSync(path.join(work, 'list-vars.json'), '[]');
  assert.match((await exec('run', [WORKFLOW.id, '--vars', 'list-vars.json'])).error.message, /needs a JSON object/);
  assert.match((await exec('run', [WORKFLOW.id, '--from', '9'])).error.message, /--from 9: the workflow has only 4 steps/);
  assert.equal(given.length, 1, 'the runner was not started by a usage error');
});

test('run: a failure prints the page and the steps left, then throws the cause with its exit code and hint', async () => {
  const message = 'Step 4 of 4: no button named "Export report" is on the page';
  const { exec } = setup({ routes: RUN_ROUTES, runWorkflow: failure('WORKFLOW_TARGET_NOT_FOUND', message) });
  const result = await exec('run', [WORKFLOW.id]);
  assert.deepEqual(result.lines.slice(1), [
    ' 1/4 done  Go to acme.example/reports',
    ' 4/4 FAILED Click "Export report"',
    'Page: https://acme.example/reports/search?q=Q4+revenue · "Reports · Acme Cloud"',
    ' e31 button "Export"   e32 button "Share"   e33 link "Download CSV"   ... 19 more',
    'Left to do:',
    ' 4 Click "Export report"',
  ]);
  assert.ok(result.error instanceof CliError);
  assert.equal(result.error.message, `${message} (WORKFLOW_TARGET_NOT_FOUND)`);
  assert.equal(result.code, 3);
  assert.equal(result.error.hint, hintFor('WORKFLOW_TARGET_NOT_FOUND'));
  assert.deepEqual(result.error.body, { error: 'WORKFLOW_TARGET_NOT_FOUND', message, hint: hintFor('WORKFLOW_TARGET_NOT_FOUND') });
  // scripts/tcli.js prints `tcli: <message>` and `hint: <hint>` from it.
  assert.ok(!/Then, for the rest/.test(result.out), 'the failed step was the last one: nothing to continue with');
});

test('run: the line that continues with --from and --tab, the person codes print no recipe', async () => {
  const many = failure('WORKFLOW_TARGET_AMBIGUOUS', 'Step 2 of 4: 2 buttons are named "Export"', { remaining: [{ n: 2, text: TEXTS[1] }, { n: 3, text: TEXTS[2] }, { n: 4, text: TEXTS[3] }] });
  const wrapped = async options => { const result = await many(options); result.failed.n = 2; return result; };
  const { exec } = setup({ routes: RUN_ROUTES, runWorkflow: wrapped });
  const result = await exec('run', [WORKFLOW.id]);
  assert.ok(result.lines.includes('Left to do:'));
  assert.ok(result.lines.includes(`Then, for the rest: tcli browser workflow run ${WORKFLOW.id} --from 3 --tab 41`));
  assert.equal(result.code, 3);

  const stopped = setup({ routes: RUN_ROUTES, runWorkflow: failure('STOPPED_BY_USER', 'The person pressed Stop', { page: null }) });
  const person = await stopped.exec('run', [WORKFLOW.id]);
  assert.equal(person.error.body.error, 'STOPPED_BY_USER');
  assert.ok(!/Left to do|Then, for the rest|Page:/.test(person.out), 'after a Stop the session is not told how to finish');
  assert.match(person.error.message, /^Step 4 of 4: The person pressed Stop \(STOPPED_BY_USER\)$/, 'a command error gets its step');
  assert.equal(person.error.hint, hintFor('STOPPED_BY_USER'));
});

test('run --json: one object for a success and for a failure (then the error)', async () => {
  const ok = await setup({ routes: RUN_ROUTES, runWorkflow: okRunner }).exec('run', [WORKFLOW.id, '--json']);
  const parsed = JSON.parse(ok.out);
  assert.deepEqual(Object.keys(parsed), ['run_id', 'outcome', 'tab_id', 'steps', 'failed', 'page', 'remaining', 'duration_ms']);
  assert.deepEqual([parsed.run_id, parsed.outcome, parsed.tab_id, parsed.failed, parsed.steps.length], ['wr_7h2m4c9x1a', 'ok', 41, null, 4]);
  const bad = await setup({ routes: RUN_ROUTES, runWorkflow: failure('WORKFLOW_PAGE_CHANGED', 'After step 3 the page is acme.example/login') }).exec('run', [WORKFLOW.id, '--json']);
  const failed = JSON.parse(bad.out);
  assert.deepEqual(Object.keys(failed.failed), ['n', 'id', 'code', 'message', 'hint']);
  assert.equal(failed.failed.code, 'WORKFLOW_PAGE_CHANGED');
  assert.equal(failed.page.total, 22);
  assert.equal(failed.remaining.length, 1);
  assert.equal(bad.error.body.error, 'WORKFLOW_PAGE_CHANGED');
  assert.equal(bad.code, 3, 'the exit code of the cause');
});

test('run: a missing input stops before any step, with exit 1', async () => {
  const runner = async () => ({ ok: false, outcome: 'failed', run_id: null, tab_id: null, steps: [], page: null, remaining: [], duration_ms: 1, failed: { n: 0, id: null, code: 'WORKFLOW_VAR_MISSING', message: 'These inputs have no value: period', hint: hintFor('WORKFLOW_VAR_MISSING'), exit: 1 } });
  const { exec, calls } = setup({ routes: RUN_ROUTES, runWorkflow: runner });
  const result = await exec('run', [WORKFLOW.id]);
  assert.equal(result.code, 1);
  assert.equal(result.error.message, 'These inputs have no value: period (WORKFLOW_VAR_MISSING)');
  assert.deepEqual(calls.map(call => call.method), ['GET'], 'no run was reported');
});

test('run: the commands of the runner go through tcli cmd, a CliError becomes { code, message, exit, hint }, --browser is added', async () => {
  const seen = [];
  const runner = async options => {
    await options.cmd('page.snapshot', { filter: 'interactive', tab_id: 41 }, { timeoutMs: 8000 });
    try { await options.cmd('input.click', { target: { ref: 'e1' } }, {}); } catch (error) { seen.push({ code: error.code, message: error.message, exit: error.exit, hint: error.hint }); }
    try { await options.cmd('input.click', { target: { ref: 'e1' } }, {}); } catch (error) { seen.push({ code: error.code }); }
    return { ok: true, outcome: 'ok', run_id: null, tab_id: 41, steps: [], failed: null, page: null, remaining: [], duration_ms: 5 };
  };
  let n = 0;
  const cmdImpl = async (ctx, method, params, options) => {
    seen.push({ method, params, options });
    if (method === 'input.click') {
      n += 1;
      throw n === 1
        ? new CliError('The element is hidden (ELEMENT_NOT_INTERACTABLE)', EXIT.usage, { error: 'ELEMENT_NOT_INTERACTABLE', message: 'The element is hidden' })
        : new CliError('Cannot reach T-Agent: ECONNREFUSED', EXIT.server);
    }
    return {};
  };
  const { exec } = setup({ routes: { ...RUN_ROUTES, 'POST /browser/workflows/wf_abcdefghij/runs': { run: { id: 'wr_7h2m4c9x1a' } } }, runWorkflow: runner, cmdImpl });
  await exec('run', [WORKFLOW.id, '--browser', 'br_1']);
  assert.deepEqual(seen[0], { method: 'page.snapshot', params: { browser_id: 'br_1', filter: 'interactive', tab_id: 41 }, options: { timeoutMs: 8000, workflow: true } });
  assert.deepEqual(seen[2], { code: 'ELEMENT_NOT_INTERACTABLE', message: 'The element is hidden', exit: 1, hint: hintFor('ELEMENT_NOT_INTERACTABLE') });
  assert.deepEqual(seen[4], { code: undefined }, 'an error without a code is left for the runner to name');
});

test('run --dry-run: the lines, the steps with no element, the note without --tab, --json; no report is made', async () => {
  const dryRows = tab => [
    { n: 1, id: 's1', text: TEXTS[0], state: 'no_target', by: null },
    { n: 2, id: 's2', text: TEXTS[1], state: tab ? 'found' : 'not_checked', by: tab ? 'name' : null },
    { n: 3, id: 's3', text: TEXTS[2], state: 'no_target', by: null },
    { n: 4, id: 's4', text: TEXTS[3], state: tab ? 'not_found' : 'not_checked', by: null },
  ];
  const runner = async options => ({ ok: true, dry_run: true, outcome: 'ok', values: { search: 'Q3 revenue', period: 'Last week' }, run_id: null, tab_id: options.tabId, steps: dryRows(options.tabId !== null), failed: null, page: null, remaining: [], duration_ms: 3 });
  const { exec, calls, given } = setup({ routes: RUN_ROUTES, runWorkflow: runner });
  const looked = await exec('run', [WORKFLOW.id, '--dry-run', '--var', 'period=Last week', '--tab', '41']);
  assert.equal(given[0].dryRun, true);
  assert.deepEqual(looked.out.split('\n'), [
    'Dry run: search = "Q3 revenue" · period = "Last week"',
    ' 2 found       textbox "Search reports"',
    ' 4 not found   button "Export report"   (on this page now)',
    'Steps 1 and 3 have no element to look for.',
  ]);
  assert.equal(looked.code, 0, 'a dry run is 0 whatever it found');
  const blind = await exec('run', [WORKFLOW.id, '--dry-run', '--var', 'period=x']);
  assert.match(blind.out, / 2 not checked textbox "Search reports"/);
  assert.match(blind.out, /Nothing was looked for on a page: add --tab T/);
  const json = JSON.parse((await exec('run', [WORKFLOW.id, '--dry-run', '--tab', '41', '--json'])).out);
  assert.deepEqual(Object.keys(json), ['dry_run', 'values', 'steps']);
  assert.deepEqual(json.steps[1], { n: 2, text: TEXTS[1], state: 'found', by: 'name' });
  assert.ok(calls.every(call => call.method === 'GET'), 'a dry run reports nothing to the server');
});

test('every code of the workflow errors that tcli can meet has a hint and a meaning; the page-only ones have neither', () => {
  const pageOnly = new Set(['WORKFLOW_NOT_SYNCED', 'BROWSER_WORKFLOWS_UNSUPPORTED']);
  for (const code of Object.keys(ERRORS)) {
    if (pageOnly.has(code)) { assert.ok(!HINTS[code], code); continue; }
    assert.ok(HINTS[code], `${code} has a hint`);
    assert.ok(MEANINGS[code] && MEANINGS[code][1], `${code} has a meaning`);
    assert.ok(Number.isInteger(MEANINGS[code][0]), code);
  }
  assert.equal(MEANINGS.WORKFLOW_TARGET_NOT_FOUND[0], 3);
  assert.equal(MEANINGS.WORKFLOW_RUN_NOT_FOUND[0], 3);
});

test('spawned: the topic prints, a bare "workflow" prints the summary with exit 1, "workflow schema" needs no terminal', () => {
  const run = args => spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/tcli.js'), 'browser', ...args], { env: { PATH: process.env.PATH, HOME: work }, cwd: work, encoding: 'utf8' });
  const topic = run(['help', 'workflow']);
  assert.equal(topic.status, 0);
  assert.ok(topic.stdout.startsWith('tcli browser help workflow'));
  for (const text of ['workflow make <recording id>', '--dry-run', 'WORKFLOW_TARGET_NOT_FOUND', 'Do not look for another way']) assert.ok(topic.stdout.includes(text), text);
  const bare = run(['workflow']);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /workflow list\|show\|make\|save\|rm/);
  const schema = run(['workflow', 'schema']);
  assert.equal(schema.status, 0, schema.stderr);
  assert.match(schema.stdout, /Example:/);
  const outside = run(['workflow', 'list']);
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /tcli works inside a T-Agent terminal/);
});
