// The pure parts of Settings → Plugin market → Browser extension → Browser workflows (scripts/h5-shell/browser-workflows-model.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'browser-workflows-model.mjs')).href);
const NOW = new Date(2026, 11, 2, 12, 0).getTime(); // Dec 2, 12:00 local time
const at = (month, day, hour = 9, minute = 2) => new Date(2026, month - 1, day, hour, minute).getTime();
const tag = text => `[${text}]`;
const WORKFLOW = {
  id: 'wf_aaaaaaaaaa', name: 'Export the weekly report', site: 'acme.example',
  vars: [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: null, kind: 'choice' }],
  steps: [{ id: 's1', do: 'go', url: 'https://acme.example/reports' }, { id: 's2', do: 'press', key: 'Enter', expect_url: 'acme.example/reports/search*' }],
  source: { recording_id: 'rec_1', engine: 'T01', at: at(12, 2, 8, 51) },
};

test('time text: today, yesterday, an earlier day in the language of the page', async () => {
  const { whenText, dayText } = await load();
  assert.equal(whenText(at(12, 2, 9, 2), NOW), 'Today 09:02');
  assert.equal(whenText(at(12, 1, 18, 30), NOW), 'Yesterday 18:30');
  assert.equal(whenText(at(11, 25, 9, 1), NOW), 'Nov 25 09:01');
  assert.match(whenText(at(11, 25, 9, 1), NOW, { lang: 'zh' }), /09:01$/);
  assert.match(whenText(new Date(2025, 5, 3, 7, 5).getTime(), NOW), /2025.*07:05$/, 'another year says the year');
  assert.equal(whenText(at(12, 2, 9, 2), NOW, { t: tag }), '[Today] 09:02');
  assert.equal(whenText(0, NOW), '');
  assert.equal(whenText('x', NOW), '');
  assert.equal(dayText(at(12, 2), NOW), 'Dec 2');
});

test('the chip and the words of each last run', async () => {
  const { runChip, lastRunLine } = await load();
  const engine = { instance_id: 'inst-1', name: 'T01' };
  const base = { id: 'wr_aaaaaaaaaa', engine, session: { name: 'claude-1' }, steps_total: 7, steps_done: 0, started_at: at(12, 2, 9, 0), finished_at: at(12, 2, 9, 2), failed: null };
  assert.deepEqual(runChip(null), { tone: 'default', text: 'Not run yet', running: false });
  assert.deepEqual(runChip({ ...base, outcome: 'ok', steps_done: 7 }), { tone: 'success', text: 'Done', running: false });
  assert.deepEqual(runChip({ ...base, outcome: 'stopped', steps_done: 3, failed: { step: 4, code: 'WORKFLOW_TARGET_NOT_FOUND', message: 'x' } }), { tone: 'warning', text: 'Stopped at step 4', running: false });
  assert.equal(runChip({ ...base, outcome: 'failed', steps_done: 5, failed: null }).text, 'Stopped at step 6', 'without a failed step it is the one after the last done');
  assert.equal(runChip({ ...base, outcome: 'denied', failed: { step: 2, code: 'X', message: '' } }).text, 'Not allowed at step 2');
  assert.equal(runChip({ ...base, outcome: 'needs_person', failed: { step: 2, code: 'WORKFLOW_NEEDS_PERSON', message: '' } }).text, 'Waiting for you at step 2');
  const lost = runChip({ ...base, outcome: 'stopped', steps_done: 2, failed: { step: 3, code: 'WORKFLOW_RUN_LOST', message: 'The run did not report its end' } });
  assert.deepEqual(lost, { tone: 'warning', text: 'Did not finish', running: false }, 'a run that never reported its end');
  // A running run: the step counter is known on its own engine only.
  const going = { ...base, outcome: 'running', finished_at: null, live: { step: 3 } };
  assert.deepEqual(runChip(going, { thisEngine: 'inst-1' }), { tone: 'info', text: 'Running · step 3 of 7 · claude-1', running: true });
  assert.equal(runChip(going, { thisEngine: 'inst-1', t: tag }).text, '[Running] · [step 3 of 7] · claude-1', 'the pieces are translated one by one');
  assert.equal(runChip(going, { thisEngine: 'inst-2' }).text, 'Running on T01', 'another engine: only where it runs');
  assert.equal(runChip({ ...going, live: undefined }, { thisEngine: 'inst-1' }).text, 'Running · claude-1', 'no step counter yet');
  // The row line: when and where after the chip, nothing while it runs or when it never ran.
  assert.deepEqual(lastRunLine({ ...base, outcome: 'ok' }, { now: NOW }), { tone: 'success', text: 'Done', running: false, when: 'Today 09:02', where: 'T01' });
  assert.equal(lastRunLine(going, { now: NOW, thisEngine: 'inst-1' }).when, '');
  assert.deepEqual(lastRunLine(null, { now: NOW }), { tone: 'default', text: 'Not run yet', running: false, when: '', where: '' });
});

test('the list answer, and whether a run is open', async () => {
  const { normalizeList, anyRunning } = await load();
  const list = normalizeList({ engine: { instance_id: 'i', name: 'T01' }, workflows: [{ id: 'wf_a' }, null, { name: 'no id' }], limits: { workflows: 50 } });
  assert.deepEqual(list.workflows, [{ id: 'wf_a' }]);
  assert.equal(list.limit, 50);
  assert.deepEqual(normalizeList(null), { engine: null, workflows: [], limit: 50 });
  assert.deepEqual(normalizeList('x').workflows, []);
  assert.equal(anyRunning([{ last_run: null }, { last_run: { outcome: 'ok' } }]), false);
  assert.equal(anyRunning([{ last_run: { outcome: 'ok' } }, { last_run: { outcome: 'running' } }]), true);
  assert.equal(anyRunning(null), false);
});

test('the form of the workflow dialog: what changed and what a save sends', async () => {
  const { formState, changed, patchBody, nameProblem, withValues, inputValues } = await load();
  assert.deepEqual(inputValues(WORKFLOW), { search: 'Q3 revenue', period: '' }, 'an input that must be given is an empty text');
  const form = formState(WORKFLOW);
  assert.equal(changed(WORKFLOW, form), false);
  assert.equal(changed(WORKFLOW, { ...form, name: '  Export the weekly report ' }), false, 'the name is compared trimmed');
  assert.equal(changed(WORKFLOW, { ...form, name: 'Weekly' }), true);
  assert.equal(changed(WORKFLOW, { ...form, values: { ...form.values, search: 'Q4' } }), true);
  const typedBack = { ...form, values: { ...form.values, search: 'Q4' } };
  typedBack.values.search = 'Q3 revenue';
  assert.equal(changed(WORKFLOW, typedBack), false, 'typing the loaded value back is no change');
  assert.deepEqual(patchBody(WORKFLOW, form), {});
  assert.deepEqual(patchBody(WORKFLOW, { ...form, name: ' Weekly ' }), { name: 'Weekly' });
  assert.deepEqual(patchBody(WORKFLOW, { name: WORKFLOW.name, values: { search: 'Q4', period: '' } }), { defaults: { search: 'Q4' } }, 'only the inputs that changed');
  assert.deepEqual(patchBody(WORKFLOW, { name: 'W', values: { search: '', period: 'Last week' } }), { name: 'W', defaults: { search: '', period: 'Last week' } }, 'an emptied default is an empty text, not null');
  assert.equal(nameProblem(''), 'Enter a name');
  assert.equal(nameProblem('   '), 'Enter a name');
  assert.equal(nameProblem('x'.repeat(81)), 'The name is at most 80 characters');
  assert.equal(nameProblem('Weekly'), '');
  const run = withValues(WORKFLOW, { name: 'x', values: { search: 'Q4', period: '' } });
  assert.equal(run.vars[0].default, 'Q4');
  assert.equal(run.vars[1].default, null, 'an input still without a value stays "must be given"');
  assert.equal(run.name, WORKFLOW.name);
  assert.equal(WORKFLOW.vars[0].default, 'Q3 revenue', 'the stored document is not changed');
});

test('the sentences of the steps with their inputs marked', async () => {
  const { sentenceParts, stepLines, sourceLine } = await load();
  assert.deepEqual(sentenceParts('Type {search} into “Search reports”'), [{ text: 'Type ' }, { text: '{search}', input: true }, { text: ' into “Search reports”' }]);
  assert.deepEqual(sentenceParts('Press Enter'), [{ text: 'Press Enter' }]);
  assert.deepEqual(sentenceParts('{a}{b_2}'), [{ text: '{a}', input: true }, { text: '{b_2}', input: true }]);
  assert.deepEqual(sentenceParts('A {Not an input} here'), [{ text: 'A {Not an input} here' }], 'only an input name between braces');
  assert.deepEqual(sentenceParts(null), []);
  const lines = stepLines(WORKFLOW, ['Go to acme.example/reports', 'Press Enter']);
  assert.deepEqual(lines, [{ n: 1, text: 'Go to acme.example/reports', after: '' }, { n: 2, text: 'Press Enter', after: 'then the page is acme.example/reports/search*' }]);
  assert.equal(stepLines(WORKFLOW, undefined)[0].text, 'go', 'without the sentences the kind of step');
  assert.equal(sourceLine(WORKFLOW, NOW), 'made from a recording on T01, Dec 2');
  assert.equal(sourceLine({ source: { engine: 'T01', at: 0 } }, NOW), 'made from a recording on T01');
  assert.equal(sourceLine({ source: null }, NOW), '');
});

test('the rows of Last runs', async () => {
  const { runRow } = await load();
  const run = { id: 'wr_a', engine: { instance_id: 'i', name: 'T01' }, session: { name: 'claude-1', task_title: 'Weekly report' }, outcome: 'stopped', started_at: at(11, 25, 9, 0), finished_at: at(11, 25, 9, 1), steps_total: 7, steps_done: 5, failed: { step: 6, code: 'WORKFLOW_TARGET_NOT_FOUND', message: 'no button “Export report”' } };
  assert.deepEqual(runRow(run, { now: NOW }), { id: 'wr_a', when: 'Nov 25 09:01', where: 'T01', who: 'claude-1 · Weekly report', reason: 'no button “Export report”', tone: 'warning', text: 'Stopped at step 6' });
  const lost = runRow({ ...run, failed: { step: 6, code: 'WORKFLOW_RUN_LOST', message: 'The run did not report its end' } }, { now: NOW });
  assert.equal(lost.reason, '', 'a lost run has no reason line');
  assert.equal(runRow({ ...run, session: null, outcome: 'ok', failed: null }, { now: NOW }).who, '');
});

test('the rows of New from a recording and the suggested name', async () => {
  const { recordingRow, suggestedName, foundInputs, warningLines, countText } = await load();
  const recording = { recording_id: 'rec_1', started_at: at(12, 2, 8, 40), stopped_at: at(12, 2, 8, 51), origins: ['https://acme.example', 'https://cdn.acme.example'], actions: 38, by: { task_title: 'Weekly report', name: 'claude-1' } };
  assert.deepEqual(recordingRow(recording, NOW), { id: 'rec_1', site: 'acme.example +1', detail: 'Today 08:51 · 38 actions · recorded by claude-1' });
  assert.equal(recordingRow({ ...recording, actions: 1, by: null, origins: ['https://acme.example/x?y'] }, NOW).detail, 'Today 08:51 · 1 action');
  assert.equal(recordingRow({ recording_id: 'r' }, NOW).site, '');
  assert.equal(recordingRow(recording, NOW, { t: tag }).detail, '[Today] 08:51 · 38 [actions] · [recorded by claude-1]');
  assert.equal(countText(1, 'step', 'steps'), '1 step');
  assert.equal(countText(7, 'step', 'steps', tag), '7 [steps]');
  assert.equal(suggestedName({ name: 'Export the weekly report' }, recording, NOW), 'Export the weekly report', 'the engine suggests one');
  assert.equal(suggestedName({ workflow: { site: 'acme.example' } }, recording, NOW), 'acme.example, Dec 2');
  assert.equal(suggestedName({}, recording, NOW), 'acme.example, Dec 2', 'the first origin when the preview names no site');
  assert.equal(suggestedName(null, null, NOW), 'workflow');
  assert.equal(suggestedName({ name: 'y'.repeat(120) }, recording, NOW).length, 80);
  assert.deepEqual(foundInputs(WORKFLOW), [{ name: 'search', label: 'Search', value: 'Q3 revenue' }, { name: 'period', label: 'Period', value: '' }]);
  assert.deepEqual(warningLines([{ code: 'OTHER_TABS', message: '3 recorded items in other tabs were left out' }, { code: 'X' }, null, { code: 'SECRET_FIELD', step: 2, message: 'Step 2 is a field' }]),
    [{ code: 'OTHER_TABS', message: '3 recorded items in other tabs were left out', step: null }, { code: 'SECRET_FIELD', message: 'Step 2 is a field', step: 2 }]);
  assert.deepEqual(warningLines(undefined), []);
});
