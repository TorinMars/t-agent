'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runWorkflow } = require('../lib/browser-workflow-run');

const RUN_ID = 'wr_abcdefghij';
const el = (ref, over = {}) => ({ ref, tag: 'button', role: 'button', name: '', text: '', selector: `button:nth-of-type(${ref.slice(1)})`, ...over });

function workflow(over = {}) {
  return {
    id: 'wf_k3f9x2m1q8', name: 'Export the weekly report', site: 'acme.example', start_url: 'https://acme.example/reports',
    vars: [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: 'Last week', kind: 'choice' }],
    steps: [
      { id: 's1', do: 'go', url: 'https://acme.example/reports' },
      { id: 's2', do: 'type', target: { role: 'textbox', tag: 'input', name: 'Search reports', names: ['Search reports'], selector: '#q' }, text: '{{search}}', clear: true },
      { id: 's3', do: 'press', key: 'Enter', expect_url: 'https://acme.example/reports/search*' },
      { id: 's4', do: 'select', target: { role: 'combobox', tag: 'select', name: 'Period', names: ['Period'], selector: 'select[name="period"]' }, values: ['{{period}}'] },
      { id: 's5', do: 'click', target: { role: 'button', tag: 'button', name: 'Export report', names: ['Export report'], selector: '#export' } },
      { id: 's6', do: 'wait', for: { text: 'Export ready' }, timeout_ms: 15000 },
    ],
    ...over,
  };
}

const PAGE = [
  el('e1', { tag: 'input', role: 'textbox', name: 'Search reports', selector: '#q', value: '' }),
  el('e2', { tag: 'select', role: 'combobox', name: 'Period', selector: 'select[name="period"]' }),
  el('e3', { name: 'Export report', selector: '#export' }),
  el('e4', { name: 'Share', selector: '#share' }),
];

// A scripted `cmd`: records every call; `handlers[method]` may return a value, throw an error object or be a function of (params, call index).
function scripted(handlers = {}) {
  const calls = [];
  const cmd = async (method, params, options) => {
    calls.push({ method, params, options });
    const handler = handlers[method];
    const outcome = typeof handler === 'function' ? handler(params, calls.filter(c => c.method === method).length, calls) : handler;
    if (outcome instanceof Error) throw outcome;
    if (method === 'page.snapshot' && outcome === undefined) return { url: 'https://acme.example/reports', title: 'Reports', elements: PAGE };
    if (method === 'tabs.open' && outcome === undefined) return { tab: { tab_id: 41, url: params.url } };
    return outcome === undefined ? {} : outcome;
  };
  return { cmd, calls };
}
const failure = (code, message = code, exit = 1, hint) => Object.assign(new Error(message), { code, exit, hint });

function clock() {
  let t = 1000;
  return { now: () => t, sleep: async ms => { t += ms; } };
}

function recorder() {
  const messages = [];
  return {
    messages,
    report: async message => { messages.push(message); return message.type === 'start' ? { run_id: RUN_ID } : {}; },
  };
}

const acting = calls => calls.filter(c => !['page.snapshot', 'page.query'].includes(c.method));

test('a run: the commands in order, each with the tab and the label; the first go opens the tab', async () => {
  const { cmd, calls } = scripted();
  const rec = recorder();
  const lines = [];
  const result = await runWorkflow({ workflow: workflow(), values: { search: 'Q4 revenue' }, cmd, report: rec.report, onStep: s => lines.push(s), ...clock() });
  assert.equal(result.ok, true);
  assert.equal(result.outcome, 'ok');
  assert.equal(result.run_id, RUN_ID);
  assert.equal(result.tab_id, 41);
  assert.deepEqual(acting(calls).map(c => c.method), ['tabs.open', 'input.type', 'input.press', 'page.wait', 'input.select', 'input.click', 'page.wait']);
  const [open, type, press, urlWait, select, click, textWait] = acting(calls);
  assert.deepEqual(open.params.url, 'https://acme.example/reports');
  assert.equal(open.params.tab_id, undefined);
  assert.deepEqual(type.params.target, { ref: 'e1' });
  assert.equal(type.params.text, 'Q4 revenue');
  assert.equal(type.params.clear, true);
  assert.deepEqual(press.params.key, 'Enter');
  assert.deepEqual(urlWait.params.url_includes, 'https://acme.example/reports/search');
  assert.deepEqual(select.params.values, ['Last week']);
  assert.deepEqual(click.params.target, { ref: 'e3' });
  assert.deepEqual(textWait.params.text, 'Export ready');
  assert.equal(textWait.params.timeout_ms, 15000);
  for (const call of calls.filter(c => c.method !== 'tabs.open')) assert.equal(call.params.tab_id, 41);
  for (const call of calls) {
    assert.equal(call.params.workflow.run_id, RUN_ID);
    assert.equal(call.params.workflow.name, 'Export the weekly report');
    assert.equal(call.params.workflow.of, 6);
    assert.ok(call.params.workflow.step >= 1 && call.params.workflow.step <= 6);
  }
  assert.deepEqual(lines.map(l => [l.n, l.of, l.state]), [[1, 6, 'done'], [2, 6, 'done'], [3, 6, 'done'], [4, 6, 'done'], [5, 6, 'done'], [6, 6, 'done']]);
  assert.equal(result.steps.length, 6);
  assert.deepEqual(result.remaining, []);
  assert.equal(result.failed, null);
});

test('with a tab the first go is a tabs.navigate and nothing is opened; keep goes to tabs.open', async () => {
  const withTab = scripted();
  await runWorkflow({ workflow: workflow(), tabId: 7, cmd: withTab.cmd, ...clock() });
  assert.equal(withTab.calls.some(c => c.method === 'tabs.open'), false);
  const nav = withTab.calls.find(c => c.method === 'tabs.navigate');
  assert.equal(nav.params.tab_id, 7);
  assert.equal(nav.params.url, 'https://acme.example/reports');
  const kept = scripted();
  await runWorkflow({ workflow: workflow(), keep: true, cmd: kept.cmd, ...clock() });
  assert.equal(kept.calls.find(c => c.method === 'tabs.open').params.keep, true);
});

test('an element that appears on the third poll is used as soon as it is there', async () => {
  const c = clock();
  const { cmd, calls } = scripted({
    'page.snapshot': (params, index) => ({ url: 'https://acme.example/reports', title: 'Reports', elements: index < 3 ? [] : PAGE }),
  });
  const result = await runWorkflow({ workflow: workflow({ steps: [workflow().steps[4]] }), tabId: 5, cmd, ...c });
  assert.equal(result.ok, true);
  assert.equal(calls.filter(call => call.method === 'page.snapshot').length, 3);
  assert.equal(c.now(), 1000 + 2 * 700);
});

test('a timeout: not found after the step timeout, nothing is clicked', async () => {
  const { cmd, calls } = scripted({ 'page.snapshot': () => ({ url: 'https://acme.example/reports', title: 'Reports', elements: [PAGE[3]] }) });
  const result = await runWorkflow({ workflow: workflow({ steps: [workflow().steps[4]] }), tabId: 5, cmd, stepTimeoutMs: 2000, ...clock() });
  assert.equal(result.ok, false);
  assert.equal(result.failed.code, 'WORKFLOW_TARGET_NOT_FOUND');
  assert.equal(result.failed.exit, 3);
  assert.match(result.failed.message, /^Step 1 of 1: no button named "Export report" is on the page$/);
  assert.match(result.failed.hint, /Read the page below/);
  assert.equal(acting(calls).length, 0);
  assert.equal(calls.some(c => c.method === 'page.query'), true);
  assert.deepEqual(result.page.elements, [{ ref: 'e4', role: 'button', name: 'Share' }]);
  assert.equal(result.page.url, 'https://acme.example/reports');
  assert.deepEqual(result.remaining.map(r => r.n), [1]);
});

test('the step timeout comes from the step, then the option, then 8 s', async () => {
  const durations = async (step, stepTimeoutMs) => {
    const c = clock();
    const { cmd } = scripted({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: [] }) });
    await runWorkflow({ workflow: workflow({ steps: [{ ...workflow().steps[4], ...step }] }), tabId: 5, cmd, stepTimeoutMs, ...c });
    return c.now() - 1000;
  };
  assert.ok(await durations({}, null) >= 7000 && await durations({}, null) <= 8000);
  assert.ok(await durations({ timeout_ms: 1500 }, null) <= 1500);
  assert.ok(await durations({}, 3000) <= 3000);
});

test('an element found only through page.query (not interactive) is clicked', async () => {
  const step = { id: 's1', do: 'click', target: { role: '', tag: 'div', name: 'Card', names: ['Card'], selector: '#card' } };
  const { cmd, calls } = scripted({ 'page.query': () => ({ elements: [{ ref: 'e9', tag: 'div', role: '', name: 'Card', text: 'Card', selector: '#card' }] }) });
  const result = await runWorkflow({ workflow: workflow({ steps: [step] }), tabId: 5, cmd, ...clock() });
  assert.equal(result.ok, true);
  const query = calls.find(c => c.method === 'page.query');
  assert.equal(query.params.selector, '#card');
  assert.equal(query.params.all, true);
  assert.equal(query.params.limit, 3);
  assert.deepEqual(calls.find(c => c.method === 'input.click').params.target, { ref: 'e9' });
});

test('expect_url: met, and not met (WORKFLOW_PAGE_CHANGED with the address of a fresh snapshot)', async () => {
  const wf = workflow({ steps: [workflow().steps[2]] });
  const met = scripted();
  assert.equal((await runWorkflow({ workflow: wf, tabId: 5, cmd: met.cmd, ...clock() })).ok, true);
  const notMet = scripted({
    'page.wait': () => failure('TIMEOUT', 'The page did not reach it'),
    'page.snapshot': () => ({ url: 'https://acme.example/login', title: 'Sign in', elements: [el('e1', { name: 'Sign in' })] }),
  });
  const result = await runWorkflow({ workflow: wf, tabId: 5, cmd: notMet.cmd, ...clock() });
  assert.equal(result.failed.code, 'WORKFLOW_PAGE_CHANGED');
  assert.equal(result.failed.message, 'After step 1 the page is https://acme.example/login, not https://acme.example/reports/search*');
  assert.equal(result.failed.exit, 1);
  assert.equal(result.page.title, 'Sign in');
  assert.equal(result.outcome, 'failed');
});

test('REF_NOT_FOUND once is retried with a fresh snapshot, twice fails the step', async () => {
  const wf = workflow({ steps: [workflow().steps[4]] });
  let first = true;
  const once = scripted({ 'input.click': params => { if (first) { first = false; return failure('REF_NOT_FOUND', 'Unknown or stale ref', 3); } return undefined; } });
  const ok = await runWorkflow({ workflow: wf, tabId: 5, cmd: once.cmd, ...clock() });
  assert.equal(ok.ok, true);
  assert.equal(once.calls.filter(c => c.method === 'input.click').length, 2);
  assert.equal(once.calls.filter(c => c.method === 'page.snapshot').length, 2);
  const twice = scripted({ 'input.click': () => failure('REF_NOT_FOUND', 'Unknown or stale ref', 3, 'take a new snapshot') });
  const bad = await runWorkflow({ workflow: wf, tabId: 5, cmd: twice.cmd, ...clock() });
  assert.equal(bad.ok, false);
  assert.equal(bad.failed.code, 'REF_NOT_FOUND');
  assert.equal(twice.calls.filter(c => c.method === 'input.click').length, 2);
});

test('an ambiguous target and a position-only click stop the run; a position-only field is filled', async () => {
  const two = [el('e1', { name: 'Export report', selector: 'form > a' }), el('e2', { name: 'Export report', selector: 'form > b' })];
  const ambiguous = scripted({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: two }) });
  const a = await runWorkflow({ workflow: workflow({ steps: [workflow().steps[4]] }), tabId: 5, cmd: ambiguous.cmd, stepTimeoutMs: 700, ...clock() });
  assert.equal(a.failed.code, 'WORKFLOW_TARGET_AMBIGUOUS');
  assert.match(a.failed.message, /^Step 1 of 1: 2 elements match the button named "Export report"$/);
  assert.equal(acting(ambiguous.calls).length, 0);

  const path = 'form:nth-of-type(1) > button:nth-of-type(2)';
  const unsureStep = { id: 's1', do: 'click', target: { role: 'button', tag: 'button', name: 'Gone', names: ['Gone'], selector: path } };
  const unsure = scripted({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: [el('e1', { name: 'Renamed', selector: path })] }) });
  const u = await runWorkflow({ workflow: workflow({ steps: [unsureStep] }), tabId: 5, cmd: unsure.cmd, stepTimeoutMs: 700, ...clock() });
  assert.equal(u.failed.code, 'WORKFLOW_TARGET_UNSURE');
  assert.equal(acting(unsure.calls).length, 0);

  const fieldStep = { id: 's1', do: 'type', target: { role: 'textbox', tag: 'input', name: 'Gone', names: ['Gone'], selector: 'form:nth-of-type(1) > input:nth-of-type(1)' }, text: 'x' };
  const field = scripted({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: [el('e1', { tag: 'input', role: 'textbox', name: 'Renamed', selector: fieldStep.target.selector })] }) });
  const f = await runWorkflow({ workflow: workflow({ vars: [], steps: [fieldStep] }), tabId: 5, cmd: field.cmd, ...clock() });
  assert.equal(f.ok, true);
  assert.equal(f.steps[0].by, 'position');
});

test('a wait step that does not come true is WORKFLOW_WAIT_TIMEOUT', async () => {
  const { cmd } = scripted({ 'page.wait': () => failure('TIMEOUT', 'timed out') });
  const result = await runWorkflow({ workflow: workflow({ steps: [workflow().steps[5]] }), tabId: 5, cmd, ...clock() });
  assert.equal(result.failed.code, 'WORKFLOW_WAIT_TIMEOUT');
  assert.equal(result.failed.message, 'Step 1 of 1: the text "Export ready" did not appear in 15 s');
});

test('a command error passes its code, exit and hint through, and nothing is sent after it', async () => {
  const { cmd, calls } = scripted({ 'input.type': () => failure('ELEMENT_NOT_INTERACTABLE', 'It is covered', 1, 'Scroll it into view') });
  const result = await runWorkflow({ workflow: workflow(), tabId: 5, cmd, ...clock() });
  assert.equal(result.failed.code, 'ELEMENT_NOT_INTERACTABLE');
  assert.equal(result.failed.exit, 1);
  assert.equal(result.failed.hint, 'Scroll it into view');
  assert.equal(result.failed.n, 2);
  assert.equal(result.failed.id, 's2');
  const typeIndex = calls.findIndex(c => c.method === 'input.type');
  assert.ok(calls.slice(typeIndex + 1).every(c => c.method === 'page.snapshot'), 'only the page read follows');
  assert.equal(calls.slice(typeIndex + 1).length, 1);
  assert.deepEqual(result.remaining.map(r => r.n), [2, 3, 4, 5, 6]);
  assert.equal(result.steps.at(-1).state, 'failed');
});

test('no page is read after the person stopped, denied or a question is open', async () => {
  for (const code of ['STOPPED_BY_USER', 'ACTION_DENIED', 'ACTION_TIMEOUT', 'SITE_NOT_ALLOWED', 'WAITING_FOR_USER', 'TAB_HANDED_TO_OTHER', 'BROWSER_NOT_CONNECTED']) {
    const { cmd, calls } = scripted({ 'input.click': () => failure(code, 'no', 2, 'a hint') });
    const result = await runWorkflow({ workflow: workflow({ steps: [workflow().steps[4]] }), tabId: 5, cmd, ...clock() });
    assert.equal(result.failed.code, code);
    assert.equal(result.page, null, code);
    assert.equal(calls.filter(c => c.method === 'page.snapshot').length, 1, `${code}: only the snapshot that found the element`);
  }
  const stopped = scripted({ 'page.snapshot': () => failure('STOPPED_BY_USER', 'stopped') });
  const result = await runWorkflow({ workflow: workflow({ steps: [workflow().steps[4]] }), tabId: 5, cmd: stopped.cmd, ...clock() });
  assert.equal(result.outcome, 'stopped');
  assert.equal(stopped.calls.length, 1);
});

test('the outcome follows the cause', async () => {
  const outcomeOf = async code => {
    const { cmd } = scripted({ 'input.click': () => failure(code) });
    return (await runWorkflow({ workflow: workflow({ steps: [workflow().steps[4]] }), tabId: 5, cmd, ...clock() })).outcome;
  };
  assert.equal(await outcomeOf('STOPPED_BY_USER'), 'stopped');
  assert.equal(await outcomeOf('ACTION_DENIED'), 'denied');
  assert.equal(await outcomeOf('ACTION_TIMEOUT'), 'denied');
  assert.equal(await outcomeOf('SITE_NOT_ALLOWED'), 'needs_person');
  assert.equal(await outcomeOf('WAITING_FOR_USER'), 'needs_person');
  assert.equal(await outcomeOf('TIMEOUT'), 'failed');
});

test('the failure page is the first 40 elements as ref, role and name', async () => {
  const many = Array.from({ length: 60 }, (_, i) => el(`e${i + 1}`, { name: `Item ${i + 1}`, selector: `#i${i}` }));
  const { cmd } = scripted({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: many }), 'input.click': () => failure('TIMEOUT', 'slow') });
  const wf = workflow({ steps: [{ id: 's1', do: 'click', target: { role: 'button', tag: 'button', name: 'Item 3', names: ['Item 3'], selector: '#i2' } }] });
  const result = await runWorkflow({ workflow: wf, tabId: 5, cmd, ...clock() });
  assert.equal(result.page.elements.length, 40);
  assert.equal(result.page.total, 60);
  assert.deepEqual(Object.keys(result.page.elements[0]), ['ref', 'role', 'name']);
});

test('--from and --until run only those steps; a run without a tab opens the start address', async () => {
  const { cmd, calls } = scripted();
  const result = await runWorkflow({ workflow: workflow(), from: 5, until: 5, cmd, values: {}, ...clock() });
  assert.equal(result.ok, true);
  assert.deepEqual(acting(calls).map(c => c.method), ['tabs.open', 'input.click']);
  assert.equal(calls[0].params.url, 'https://acme.example/reports');
  assert.deepEqual(result.steps.map(s => s.n), [5]);
  const second = scripted();
  const part = await runWorkflow({ workflow: workflow(), from: 2, until: 3, tabId: 9, cmd: second.cmd, ...clock() });
  assert.deepEqual(part.steps.map(s => s.n), [2, 3]);
  assert.equal(part.steps[0].text.length > 0, true);
});

test('an input with neither a value nor a default is WORKFLOW_VAR_MISSING and nothing is sent', async () => {
  const wf = workflow({ vars: [{ name: 'period', label: 'Period', default: null, kind: 'choice' }, { name: 'search', label: 'S', default: 'x', kind: 'text' }] });
  const { cmd, calls } = scripted();
  const rec = recorder();
  const result = await runWorkflow({ workflow: wf, cmd, report: rec.report, ...clock() });
  assert.equal(result.failed.code, 'WORKFLOW_VAR_MISSING');
  assert.equal(result.failed.message, 'These inputs have no value: period');
  assert.equal(calls.length, 0);
  assert.equal(rec.messages.length, 0);
  const given = await runWorkflow({ workflow: wf, values: { period: 'Last week' }, tabId: 5, cmd: scripted().cmd, ...clock() });
  assert.equal(given.ok, true);
});

test('manual: a filled field lets the run go on; an empty one stops it as WORKFLOW_NEEDS_PERSON', async () => {
  const step = { id: 's1', do: 'manual', target: { role: 'textbox', tag: 'input', name: 'Password', names: ['Password'], selector: '#pw' }, note: 'You fill the password' };
  const wf = workflow({ vars: [], steps: [step, { id: 's2', do: 'press', key: 'Enter' }] });
  const page = value => ({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: [el('e1', { tag: 'input', role: 'textbox', name: 'Password', selector: '#pw', ...value })] }) });
  for (const filled of [{ value: 'hunter2' }, { value: '<redacted:8>' }, { checked: true }]) {
    const { cmd, calls } = scripted(page(filled));
    const result = await runWorkflow({ workflow: wf, tabId: 5, cmd, ...clock() });
    assert.equal(result.ok, true, JSON.stringify(filled));
    assert.equal(acting(calls).map(c => c.method).join(), 'input.press');
  }
  for (const empty of [{ value: '' }, { value: '<redacted:0>' }, {}]) {
    const { cmd, calls } = scripted(page(empty));
    const result = await runWorkflow({ workflow: wf, tabId: 5, cmd, ...clock() });
    assert.equal(result.failed.code, 'WORKFLOW_NEEDS_PERSON', JSON.stringify(empty));
    assert.equal(result.outcome, 'needs_person');
    assert.equal(result.failed.message, 'Step 1 of 2 needs the person: the field "Password" is filled by them');
    assert.equal(acting(calls).length, 0);
  }
  // No target at all: always the person.
  const bare = await runWorkflow({ workflow: workflow({ vars: [], steps: [{ id: 's1', do: 'manual', note: 'Solve the puzzle' }] }), tabId: 5, cmd: scripted().cmd, ...clock() });
  assert.equal(bare.failed.code, 'WORKFLOW_NEEDS_PERSON');
});

test('a dry run sends at most one snapshot and no acting command', async () => {
  const { cmd, calls } = scripted();
  const result = await runWorkflow({ workflow: workflow(), tabId: 5, dryRun: true, cmd, ...clock() });
  assert.equal(result.ok, true);
  assert.equal(result.dry_run, true);
  assert.deepEqual(calls.map(c => c.method), ['page.snapshot']);
  assert.deepEqual(result.values, { search: 'Q3 revenue', period: 'Last week' });
  assert.deepEqual(result.steps.map(s => s.state), ['no_target', 'found', 'no_target', 'found', 'found', 'no_target']);
  assert.equal(result.steps[1].by, 'selector');
  const missing = scripted({ 'page.snapshot': () => ({ url: 'u', title: 't', elements: [PAGE[3]] }) });
  const second = await runWorkflow({ workflow: workflow(), tabId: 5, dryRun: true, cmd: missing.cmd, ...clock() });
  assert.deepEqual(second.steps.map(s => s.state), ['no_target', 'not_found', 'no_target', 'not_found', 'not_found', 'no_target']);
});

test('a dry run without a tab sends nothing at all', async () => {
  const { cmd, calls } = scripted();
  const result = await runWorkflow({ workflow: workflow(), dryRun: true, cmd, ...clock() });
  assert.equal(calls.length, 0);
  assert.deepEqual(result.steps.map(s => s.state), ['no_target', 'not_checked', 'no_target', 'not_checked', 'not_checked', 'no_target']);
});

test('report is called for the start, each step and the end; a rejecting report does not fail the run', async () => {
  const rec = recorder();
  await runWorkflow({ workflow: workflow(), values: { search: 'x' }, tabId: 5, cmd: scripted().cmd, report: rec.report, ...clock() });
  assert.deepEqual(rec.messages[0], { type: 'start', steps_total: 6, vars: ['search'], from: 1 });
  assert.deepEqual(rec.messages.filter(m => m.type === 'step').map(m => m.step), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(rec.messages.at(-1), { type: 'end', outcome: 'ok', steps_done: 6, failed: null });

  const failing = recorder();
  const { cmd } = scripted({ 'input.click': () => failure('TIMEOUT', 'x'.repeat(300)) });
  await runWorkflow({ workflow: workflow(), tabId: 5, cmd, report: failing.report, ...clock() });
  const end = failing.messages.at(-1);
  assert.equal(end.outcome, 'failed');
  assert.equal(end.steps_done, 4);
  assert.equal(end.failed.step, 5);
  assert.equal(end.failed.code, 'TIMEOUT');
  assert.equal(end.failed.message.length, 200);

  const rejecting = await runWorkflow({ workflow: workflow(), tabId: 5, cmd: scripted().cmd, report: async () => { throw new Error('down'); }, ...clock() });
  assert.equal(rejecting.ok, true);
  assert.equal(rejecting.run_id, null);
});

test('without a run id the label has none (the gate then shows no line)', async () => {
  const { cmd, calls } = scripted();
  await runWorkflow({ workflow: workflow(), tabId: 5, cmd, ...clock() });
  assert.equal('run_id' in calls[0].params.workflow, false);
  assert.equal(calls[0].params.workflow.of, 6);
});

test('a typed value never appears in steps[].text or in what report gets', async () => {
  const secretish = 'Zq9-private-search-term';
  const rec = recorder();
  const lines = [];
  const result = await runWorkflow({ workflow: workflow(), values: { search: secretish }, tabId: 5, cmd: scripted().cmd, report: rec.report, onStep: s => lines.push(s), textOf: step => `${step.do} ${step.text || ''}`, ...clock() });
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(result.steps).includes(secretish), false);
  assert.equal(JSON.stringify(rec.messages).includes(secretish), false);
  assert.equal(JSON.stringify(lines).includes(secretish), false);
  assert.match(result.steps[1].text, /\{\{search\}\}/);
});

test('a failing onStep or textOf never stops a run', async () => {
  const result = await runWorkflow({ workflow: workflow(), tabId: 5, cmd: scripted().cmd, onStep: () => { throw new Error('x'); }, textOf: () => { throw new Error('y'); }, ...clock() });
  assert.equal(result.ok, true);
  assert.equal(result.steps[0].text, 'go');
});
