'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { convertRecording } = require('../lib/browser-workflow-convert');
const { validateWorkflow, LIMITS } = require('../lib/browser-workflow-schema');
const { stepText } = require('../lib/browser-workflow-text');

const HOME = 'https://acme.example/reports';
// A recording builder: the shapes of installRecorder (user) and agentItem / the nav items of background.js (agent). Time moves by `gap` ms per item.
function recording() {
  const items = [];
  let seq = 0;
  let at = 1764600000000;
  const add = (kind, data, gap = 200) => { at += gap; items.push({ seq: ++seq, at, kind, tab: 7, tab_id: 7, url: HOME, ...data }); return items[items.length - 1]; };
  const field = (name, extra = {}) => ({
    tag: 'input', role: '', name: '', text: '', selector: `input[name="${name}"]`, type: 'text',
    nearest: { tag: 'input', depth: 0, role: 'textbox', name, text: '', selector: `input[name="${name}"]` }, ...extra,
  });
  const btn = (name, selector, extra = {}) => ({
    tag: 'span', role: '', name: '', text: name, selector: `${selector} > span`,
    nearest: { tag: 'button', depth: 1, role: 'button', name, text: name, selector }, ...extra,
  });
  return { items, add, field, btn, lines: () => items.map(item => JSON.stringify(item)) };
}
const convert = (rec, options) => convertRecording(rec.lines(), options);

// The design's example: search, press Enter, choose a period, apply, export.
function example() {
  const r = recording();
  const q = r.field('Search reports', { selector: '#q', nearest: { tag: 'input', depth: 0, role: 'textbox', name: 'Search reports', text: '', selector: '#q' } });
  r.add('click', { target: q, button: 'left' }, 1000);
  for (const value of ['Q', 'Q3', 'Q3 ', 'Q3 r', 'Q3 re', 'Q3 rev', 'Q3 reve', 'Q3 reven', 'Q3 revenu', 'Q3 revenue']) r.add('input', { target: q, value }, 90);
  r.add('key', { key: 'Enter', modifiers: [] });
  r.add('submit', { target: { tag: 'form', selector: 'form' } }, 5);
  r.add('nav', { from: HOME, to: 'https://acme.example/reports/search?q=Q3+revenue', transition: 'navigation' }, 100);
  const period = { tag: 'select', role: '', name: 'period', text: '', selector: 'select[name="period"]', type: 'select-one', nearest: { tag: 'select', depth: 0, role: 'combobox', name: 'Period', text: '', selector: 'select[name="period"]' } };
  r.add('click', { target: period, button: 'left' }, 2000);
  r.add('input', { target: period, value: 'Last week' });
  r.add('change', { target: period, fields: { period: 'Last week' } }, 2);
  r.add('click', { target: r.btn('Apply filters', 'form:nth-of-type(1) > button:nth-of-type(2)'), button: 'left' }, 2000);
  r.add('click', { target: r.btn('Export report', '#export'), button: 'left' }, 2000);
  r.add('nav', { from: 'https://acme.example/reports/search?q=Q3+revenue', to: 'https://acme.example/reports/search?q=Q3+revenue&export=1', transition: 'navigation' }, 300);
  return r;
}

test('the example of the design: steps, inputs, sentences', async () => {
  const { draft, warnings, stats } = await convert(example(), { name: 'Export the weekly report' });
  assert.equal(draft.name, 'Export the weekly report');
  assert.equal(draft.site, 'acme.example');
  assert.equal(draft.start_url, HOME);
  assert.equal(draft.source, null);
  assert.deepEqual(draft.steps.map(s => s.id), ['s1', 's2', 's3', 's4', 's5']);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'type', 'select', 'click', 'click']);
  assert.deepEqual(draft.vars, [
    { name: 'search_reports', label: 'Search reports', default: 'Q3 revenue', kind: 'text' },
    { name: 'period', label: 'Period', default: 'Last week', kind: 'choice' },
  ]);
  const [go, type, select, apply, exp] = draft.steps;
  assert.equal(go.url, HOME);
  assert.equal(type.text, '{{search_reports}}');
  assert.equal(type.clear, true);
  assert.equal(type.submit, true);
  assert.equal(type.submits, undefined);
  assert.equal(type.expect_url, 'https://acme.example/reports/search*');
  assert.deepEqual(type.target, { role: 'textbox', tag: 'input', name: 'Search reports', names: ['Search reports'], selector: '#q', input_type: 'text' });
  assert.deepEqual(select.values, ['{{period}}']);
  assert.equal(select.target.name, 'Period');
  assert.equal(apply.target.name, 'Apply filters');
  assert.equal(apply.target.role, 'button');
  assert.equal(exp.target.selector, '#export');
  assert.equal(exp.expect_url, 'https://acme.example/reports/search*');
  assert.equal(stepText(type), 'Type {search_reports} into “Search reports”');
  assert.deepEqual(warnings.filter(w => w.code !== 'POSITION_ONLY'), []);
  assert.equal(stats.steps, 5);
  assert.equal(stats.vars, 2);
  if (!validateWorkflow.stub) assert.deepEqual(validateWorkflow({ id: 'wf_abcdefghij', created_at: 1, updated_at: 1, updated_by: 'T', version: 1, ...draft }).problems, []);
});

test('typing keystroke by keystroke is one step with the last value; the same value twice is one input', async () => {
  const r = recording();
  const a = r.field('Note');
  const b = r.field('Memo');
  for (const value of ['h', 'hi', 'hi!']) r.add('input', { target: a, value }, 80);
  r.add('click', { target: r.btn('Next', '#next') }, 800);
  r.add('input', { target: b, value: 'hi!' }, 800);
  const { draft } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'type', 'click', 'type']);
  assert.equal(draft.vars.length, 1);
  assert.equal(draft.vars[0].default, 'hi!');
  assert.equal(draft.steps[1].text, '{{note}}');
  assert.equal(draft.steps[3].text, '{{note}}');
});

test('the same field name twice makes names that stay unique', async () => {
  const r = recording();
  const a = r.field('Name');
  r.add('input', { target: a, value: 'one' });
  r.add('click', { target: r.btn('Add', '#add') }, 800);
  r.add('input', { target: a, value: 'two' }, 800);
  const { draft } = await convert(r);
  assert.deepEqual(draft.vars.map(v => v.name), ['name', 'name_2']);
});

test('Enter after typing sets submit, Enter alone is a press, Tab is left out, Control+A is kept', async () => {
  const r = recording();
  const a = r.field('Search');
  r.add('input', { target: a, value: 'abc' });
  r.add('key', { key: 'Enter', modifiers: [] }, 100);
  r.add('key', { key: 'Tab', modifiers: [] }, 3000);
  r.add('key', { key: 'Escape', modifiers: [] }, 3000);
  r.add('key', { key: 'a', modifiers: ['Control'] }, 3000);
  r.add('key', { key: 'Control', modifiers: ['Control'] }, 100);
  const { draft } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'type', 'press', 'press']);
  assert.equal(draft.steps[1].submit, true);
  assert.deepEqual(draft.steps[2], { id: 's3', do: 'press', key: 'Escape' });
  assert.deepEqual(draft.steps[3], { id: 's4', do: 'press', key: 'a', modifiers: ['Control'] });
});

test('a nav after a step is its expect_url: numbers and typed values become *, the query too', async () => {
  const r = recording();
  const a = r.field('Search');
  r.add('input', { target: a, value: 'widgets' });
  r.add('click', { target: r.btn('Open', '#open') }, 800);
  r.add('nav', { from: HOME, to: 'https://acme.example/orders/48213/widgets/details?tab=2#top' }, 150);
  const { draft } = await convert(r);
  assert.equal(draft.steps[2].expect_url, 'https://acme.example/orders/*/*/details*');
  const hex = recording();
  hex.add('click', { target: hex.btn('Open', '#open') });
  hex.add('nav', { from: HOME, to: 'https://acme.example/item/9f8e7d6c5b4a/view' }, 100);
  assert.equal((await convert(hex)).draft.steps[1].expect_url, 'https://acme.example/item/*/view');
  const same = recording();
  same.add('click', { target: same.btn('Open', '#open') });
  same.add('nav', { from: HOME, to: HOME }, 100);
  assert.equal((await convert(same)).draft.steps[1].expect_url, undefined);
});

test('a nav alone is a go step; an address typed again is not repeated', async () => {
  const r = recording();
  r.add('click', { target: r.btn('Open', '#open') });
  r.add('nav', { from: HOME, to: 'https://acme.example/other' }, 9000);
  r.add('nav', { from: 'https://acme.example/other', to: 'https://acme.example/other', source: 'agent', action: 'go' }, 100);
  const { draft } = await convert(r);
  assert.deepEqual(draft.steps.map(s => [s.do, s.url]), [['go', HOME], ['click', undefined], ['go', 'https://acme.example/other']]);
});

test('an address with a redacted query value keeps neither the value nor its mark', async () => {
  const r = recording();
  r.add('nav', { from: HOME, to: 'https://acme.example/cb?code=<redacted:12>&page=2' }, 9000);
  const { draft } = await convert(r);
  assert.equal(draft.steps[1].url, 'https://acme.example/cb?page=2');
  assert.ok(!JSON.stringify(draft).includes('redacted'));
});

test('a select of an agent (change with values) is a select step', async () => {
  const r = recording();
  const period = { tag: 'select', role: 'combobox', name: 'Period', selector: '#p', type: 'select-one' };
  r.add('change', { source: 'agent', command: 'input.select', target: period, values: ['Last week'] });
  const { draft } = await convert(r);
  assert.deepEqual(draft.steps[1].values, ['{{period}}']);
  assert.equal(draft.vars[0].kind, 'choice');
});

test('change with checked is a check step and the click before it is dropped', async () => {
  const r = recording();
  const box = { tag: 'input', role: '', name: 'remember', text: '', selector: '#remember', type: 'checkbox', checked: true, nearest: { tag: 'input', depth: 0, role: 'checkbox', name: 'Remember me', text: '', selector: '#remember' } };
  r.add('click', { target: box, button: 'left' }, 1000);
  r.add('input', { target: box, value: 'on' }, 2);
  r.add('change', { target: box, fields: { remember: 'on' } }, 2);
  r.add('click', { target: box, button: 'left' }, 2000);
  r.add('change', { target: { ...box, checked: false }, fields: {} }, 2);
  const { draft, warnings } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'check', 'check']);
  assert.deepEqual(draft.steps.slice(1).map(s => s.checked), [true, false]);
  assert.equal(draft.steps[1].target.name, 'Remember me');
  assert.equal(draft.vars.length, 0);
  assert.deepEqual(warnings, []);
});

test('a checkbox click of an older recording stays a click with TOGGLE_CLICK', async () => {
  const r = recording();
  const box = { tag: 'input', role: '', name: 'remember', selector: '#remember', type: 'checkbox', nearest: { tag: 'input', depth: 0, role: 'checkbox', name: 'Remember me', selector: '#remember' } };
  r.add('click', { target: box, button: 'left' });
  r.add('change', { target: box, fields: { remember: 'on' } }, 2);
  const { draft, warnings } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'click']);
  assert.deepEqual(warnings.map(w => [w.code, w.step]), [['TOGGLE_CLICK', 2]]);
});

test('a redacted value and a sensitive target give a manual step; the secret is nowhere in the draft', async () => {
  const r = recording();
  const pass = r.field('Access code', { sensitive: true });
  r.add('input', { target: pass, value: '<redacted:9>' });
  r.add('input', { target: pass, value: '<redacted:10>' }, 100);
  const plain = r.field('Nickname');
  r.add('input', { target: plain, value: '<redacted:4>' }, 1000);
  const sens = r.field('Comment', { sensitive: true });
  r.add('input', { target: sens, value: 'hunter2hunter2' }, 1000);
  r.add('click', { target: r.btn('Sign in', '#go') }, 1000);
  const { draft, warnings } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'manual', 'manual', 'manual', 'click']);
  assert.equal(draft.steps[1].note.length > 0, true);
  assert.equal(draft.vars.length, 0);
  assert.deepEqual(warnings.map(w => [w.code, w.step]), [['SECRET_FIELD', 2], ['SECRET_FIELD', 3], ['SECRET_FIELD', 4]]);
  const json = JSON.stringify({ draft, warnings });
  assert.ok(!json.includes('redacted'));
  assert.ok(!json.includes('hunter2'));
});

test('items of another tab are left out and counted', async () => {
  const r = recording();
  r.add('click', { target: r.btn('One', '#one') });
  r.add('click', { tab: 9, tab_id: 9, target: r.btn('Elsewhere', '#two') });
  r.add('input', { tab: 9, tab_id: 9, target: r.field('Other'), value: 'x' });
  const { draft, warnings, stats } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'click']);
  assert.equal(warnings[0].code, 'OTHER_TABS');
  assert.match(warnings[0].message, /^2 /);
  assert.equal(stats.other_tabs, 2);
  const chosen = await convert(r, { mainTab: 9 });
  assert.equal(chosen.draft.steps[1].target.name, 'Elsewhere');
});

test('--source user leaves the agent items out, agent keeps only them', async () => {
  const r = recording();
  r.add('click', { target: r.btn('Mine', '#mine') });
  r.add('click', { source: 'agent', command: 'input.click', target: { tag: 'button', role: 'button', name: 'Theirs', selector: '#theirs' }, button: 'left', count: 1 }, 1000);
  assert.deepEqual((await convert(r, { source: 'user' })).draft.steps.map(s => s.target && s.target.name), [undefined, 'Mine']);
  assert.deepEqual((await convert(r, { source: 'agent' })).draft.steps.map(s => s.target && s.target.name), [undefined, 'Theirs']);
  assert.deepEqual((await convert(r)).draft.steps.map(s => s.target && s.target.name), [undefined, 'Mine', 'Theirs']);
});

test('agent items: typing with clear and submit, a right click, a redacted press is left out', async () => {
  const r = recording();
  const t = { tag: 'input', role: 'textbox', name: 'Query', selector: '#query', type: 'text' };
  r.add('input', { source: 'agent', command: 'input.type', target: t, value: 'abc', clear: true, submit: true });
  r.add('key', { source: 'agent', command: 'input.press', key: '<redacted:1>' }, 500);
  r.add('click', { source: 'agent', command: 'input.click', target: { tag: 'a', role: 'link', name: 'Menu', selector: '#m' }, button: 'right', count: 1 }, 500);
  const { draft } = await convert(r);
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'type', 'click']);
  assert.equal(draft.steps[1].submit, true);
  assert.equal(draft.steps[2].button, 'right');
});

test('a double click is one click with count 2', async () => {
  const r = recording();
  const b = r.btn('Row', '#row');
  r.add('click', { target: b, button: 'left' });
  r.add('click', { target: b, button: 'left' }, 120);
  const { draft } = await convert(r);
  assert.equal(draft.steps.length, 2);
  assert.equal(draft.steps[1].count, 2);
});

test('Enter on a focused button is the click that follows it, not a press', async () => {
  const r = recording();
  r.add('key', { key: 'Enter', modifiers: [] });
  r.add('click', { target: r.btn('Go', '#go'), button: 'left' }, 5);
  assert.deepEqual((await convert(r)).draft.steps.map(s => s.do), ['go', 'click']);
});

test('a target with only an nth-of-type selector and no name is POSITION_ONLY', async () => {
  const r = recording();
  r.add('click', { target: { tag: 'div', role: '', name: '', text: '', selector: 'main:nth-of-type(1) > div:nth-of-type(3)' }, button: 'left' });
  r.add('click', { target: r.btn('Named', 'div:nth-of-type(2) > button') }, 900);
  const { warnings } = await convert(r);
  assert.deepEqual(warnings.map(w => [w.code, w.step]), [['POSITION_ONLY', 2]]);
  assert.match(warnings[0].message, /Step 2 will stop the run if the page moves/);
});

test('a click without an element is left out with a warning', async () => {
  const r = recording();
  r.add('click', { button: 'left' });
  r.add('click', { target: r.btn('Ok', '#ok') }, 900);
  const { draft, warnings } = await convert(r);
  assert.equal(draft.steps.length, 2);
  assert.deepEqual(warnings.map(w => w.code), ['NO_TARGET']);
});

test('more than 60 steps are refused with the count; more than 20 inputs too', async () => {
  const many = recording();
  for (let i = 0; i < 65; i++) many.add('click', { target: many.btn(`Button ${i}`, `#b${i}`), button: 'left' }, 900);
  await assert.rejects(convert(many), error => error.code === 'WORKFLOW_TOO_LARGE' && error.status === 413 && /66 steps/.test(error.message) && error.message.includes(String(LIMITS.steps)));
  const inputs = recording();
  for (let i = 0; i < 21; i++) {
    inputs.add('input', { target: inputs.field(`Field ${i}`), value: `value ${i}` }, 900);
    inputs.add('click', { target: inputs.btn(`Next ${i}`, `#n${i}`) }, 900);
  }
  await assert.rejects(convert(inputs), error => error.code === 'WORKFLOW_TOO_LARGE' && /21 inputs/.test(error.message));
});

test('nothing usable is WORKFLOW_RECORDING_EMPTY', async () => {
  await assert.rejects(convertRecording([]), { code: 'WORKFLOW_RECORDING_EMPTY', status: 422 });
  const r = recording();
  r.add('dom', { appeared: [] });
  r.add('key', { key: 'Tab', modifiers: [] });
  r.add('request', { method: 'GET', url: 'https://acme.example/api' });
  await assert.rejects(convert(r), { code: 'WORKFLOW_RECORDING_EMPTY' });
  const agentOnly = recording();
  agentOnly.add('click', { source: 'agent', target: { tag: 'a', name: 'x', selector: '#x' } });
  await assert.rejects(convert(agentOnly, { source: 'user' }), { code: 'WORKFLOW_RECORDING_EMPTY' });
});

test('bad lines are skipped, and a plain array or an async generator both work', async () => {
  const r = recording();
  r.add('click', { target: r.btn('Ok', '#ok') });
  const lines = ['not json', '', ...r.lines(), '[1]'];
  assert.equal((await convertRecording(lines)).draft.steps.length, 2);
  async function* stream() { for (const line of lines) yield line; }
  assert.equal((await convertRecording(stream())).draft.steps.length, 2);
});

test('a name with markup stays text and the name is cut to its limit', async () => {
  const r = recording();
  r.add('click', { target: r.btn('<img src=x onerror=alert(1)>', '#x') });
  const { draft } = await convert(r, { name: `<b>${'n'.repeat(200)}` });
  assert.equal(draft.steps[1].target.name, '<img src=x onerror=alert(1)>');
  assert.equal(draft.name.length, LIMITS.name);
  assert.ok(stepText(draft.steps[1]).includes('<img src=x onerror=alert(1)>'));
});

test('the same recording gives the same draft', async () => {
  const a = await convert(example(), { name: 'x' });
  const b = await convert(example(), { name: 'x' });
  assert.deepEqual(a, b);
});

// ── Marks, text typed into an editor and the warning about missing input (extension 1.4.0) ──
const editor = { tag: 'body', role: '', name: '', text: '', selector: '#editor-body', frame: { url: `${HOME}/frame`, selector: '#editor' } };
const chunk = (r, text, gap = 200) => r.add('input', { target: editor, text, editable: true, input_type: 'insertText' }, gap);

test('a mark starts a new step: nothing is merged across it, and its text is the title (note) of the next step', async () => {
  const r = recording();
  const q = r.field('Title');
  r.add('click', { target: r.btn('New document', '#new'), button: 'left' }, 500);
  r.add('mark', { source: 'agent', text: 'Fill the form' }, 300);
  r.add('click', { target: q, button: 'left' }, 300);
  r.add('input', { target: q, value: 'Plan' }, 200);
  r.add('input', { target: q, value: 'Plan A' }, 100);
  r.add('mark', { source: 'user', text: 'Same field again' }, 100);
  r.add('input', { target: q, value: 'Plan B' }, 100);
  r.add('click', { target: r.btn('Save', '#save'), button: 'left' }, 500);
  const { draft } = await convert(r, { name: 'x' });
  assert.deepEqual(draft.steps.map(s => s.do), ['go', 'click', 'type', 'type', 'click']);
  assert.equal(draft.steps[1].note, undefined);
  assert.equal(draft.steps[2].note, 'Fill the form', 'the click that opened the field was dropped and its title moved to the typing');
  assert.equal(draft.steps[3].note, 'Same field again', 'typing after a mark is a step of its own');
  assert.equal(draft.steps[4].note, undefined);
  assert.equal(validateWorkflow({ ...draft, id: undefined }).problems.length, 0);
  // Without the mark the two typings are one step.
  const plain = recording();
  plain.add('click', { target: q, button: 'left' }, 300);
  plain.add('input', { target: q, value: 'Plan A' }, 100);
  plain.add('input', { target: q, value: 'Plan B' }, 100);
  assert.deepEqual((await convert(plain)).draft.steps.map(s => s.do), ['go', 'type']);
});

test('marks count whoever made them, in any tab, and a mark longer than 200 characters is cut', async () => {
  const r = recording();
  r.add('click', { target: r.btn('Open', '#open') }, 300);
  r.add('mark', { source: 'user', tab: 9, tab_id: 9, text: `  ${'m'.repeat(250)} ` }, 100);
  r.add('click', { target: r.btn('Next', '#next') }, 300);
  const user = (await convert(r, { source: 'user' })).draft;
  assert.equal(user.steps.at(-1).note, 'm'.repeat(200));
  const agent = (await convert(r, { source: 'agent' }).catch(error => error));
  assert.equal(agent.code, 'WORKFLOW_RECORDING_EMPTY', 'a mark alone makes no step');
  // A mark that is the last item changes nothing.
  const tail = recording();
  tail.add('click', { target: tail.btn('Open', '#open') }, 300);
  tail.add('mark', { source: 'agent', text: 'Done' }, 100);
  assert.deepEqual((await convert(tail)).draft.steps.map(s => s.note), [undefined, undefined]);
});

test('text typed into an editor is added up into one type step that does not clear the field', async () => {
  const r = recording();
  r.add('click', { target: editor, button: 'left' }, 500);
  chunk(r, 'Hello ');
  chunk(r, 'world');
  r.add('input', { target: editor, text: '\u4f60\u597d', editable: true, composition: true, input_type: 'insertCompositionText' }, 300);
  r.add('key', { key: 'Enter', modifiers: [] }, 300);
  const { draft } = await convert(r, { name: 'x' });
  const type = draft.steps.find(s => s.do === 'type');
  assert.match(type.text, /^{{[a-z_0-9]+}}$/);
  assert.equal(draft.vars.find(v => v.kind === 'text').default, 'Hello world\u4f60\u597d');
  assert.equal(type.clear, false, 'an editor holds a document: never cleared');
  assert.equal(type.submit, true, 'Enter right after typing');
  assert.equal(draft.steps.filter(s => s.do === 'type').length, 1);
  assert.equal(draft.steps.some(s => s.do === 'click'), false, 'the click that put the caret there is part of the typing');
});

test('warning NO_TEXT_INPUT: clicks and a saving request or changed text, but no input, key or paste item at all', async () => {
  const noInput = () => {
    const r = recording();
    r.add('click', { target: r.btn('Save', '#save') }, 500);
    return r;
  };
  const warn = result => result.warnings.filter(w => w.code === 'NO_TEXT_INPUT');
  const sentence = 'the replay will click but will not type text';
  // A POST to the page's own origin.
  const post = noInput();
  post.add('request', { method: 'POST', url: 'https://acme.example/api/save', req_id: 'r1' });
  assert.equal(warn(await convert(post)).length, 1);
  assert.ok(warn(await convert(post))[0].message.includes(sentence));
  for (const method of ['PUT', 'PATCH']) {
    const other = noInput();
    other.add('request', { method, url: 'https://acme.example/api/save', req_id: 'r1' });
    assert.equal(warn(await convert(other)).length, 1, method);
  }
  // Not a read, and not another site.
  const get = noInput();
  get.add('request', { method: 'GET', url: 'https://acme.example/api/list', req_id: 'r1' });
  assert.equal(warn(await convert(get)).length, 0);
  const elsewhere = noInput();
  elsewhere.add('request', { method: 'POST', url: 'https://metrics.example/collect', req_id: 'r1' });
  assert.equal(warn(await convert(elsewhere)).length, 0);
  // Changed text in the DOM.
  const text = noInput();
  text.add('dom', { summary: { added: 0, removed: 0, attrs: 0, text: 3 }, appeared: [] }, 600);
  assert.equal(warn(await convert(text)).length, 1);
  const noText = noInput();
  noText.add('dom', { summary: { added: 2, removed: 0, attrs: 1 }, appeared: [] }, 600);
  assert.equal(warn(await convert(noText)).length, 0, 'no text changed');
  // Any input, key or paste item makes it quiet.
  for (const [kind, data] of [['input', { target: { tag: 'body', selector: 'body' }, text: 'x', editable: true }], ['key', { key: 'Backspace', modifiers: [] }], ['paste', { text: 'x', target: { tag: 'body', selector: 'body' } }]]) {
    const typed = noInput();
    typed.add('request', { method: 'POST', url: 'https://acme.example/api/save', req_id: 'r1' });
    typed.add(kind, data, 300);
    assert.equal(warn(await convert(typed)).length, 0, kind);
  }
  // No click: nothing to warn about.
  const onlyNav = recording();
  onlyNav.add('nav', { from: HOME, to: 'https://acme.example/next', transition: 'navigation' }, 500);
  onlyNav.add('request', { method: 'POST', url: 'https://acme.example/api/save', req_id: 'r1' });
  assert.equal(warn(await convert(onlyNav)).length, 0);
});
