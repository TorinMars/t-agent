'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepText, targetText, slug } = require('../lib/browser-workflow-text');

const L = '“';
const R = '”';
const button = name => ({ role: 'button', tag: 'button', name, names: name ? [name] : [], selector: '#b' });

test('stepText: every sentence of the plan', () => {
  assert.equal(stepText({ do: 'go', url: 'https://acme.example/reports?a=1#x' }), 'Go to acme.example/reports');
  assert.equal(stepText({ do: 'go', url: 'https://acme.example/' }), 'Go to acme.example');
  assert.equal(stepText({ do: 'click', target: button('Export report') }), `Click ${L}Export report${R}`);
  assert.equal(stepText({ do: 'click', target: button('Export report'), button: 'right' }), `Right-click ${L}Export report${R}`);
  assert.equal(stepText({ do: 'click', target: button('Export report'), count: 2 }), `Double-click ${L}Export report${R}`);
  assert.equal(stepText({ do: 'click', target: button('') }), 'Click the button');
  assert.equal(stepText({ do: 'click', target: { role: '', tag: 'div', name: '', names: [], selector: 'div' } }), 'Click the div');
  const field = { role: 'textbox', tag: 'input', name: 'Search reports', names: [], selector: '#q' };
  assert.equal(stepText({ do: 'type', target: field, text: '{{search}}' }), `Type {search} into ${L}Search reports${R}`);
  assert.equal(stepText({ do: 'type', target: field, text: 'Q3' }), `Type ${L}Q3${R} into ${L}Search reports${R}`);
  assert.equal(stepText({ do: 'type', target: field, text: 'x'.repeat(60) }), `Type ${L}${'x'.repeat(39)}…${R} into ${L}Search reports${R}`);
  assert.equal(stepText({ do: 'type', target: field, text: '' }), `Clear ${L}Search reports${R}`);
  assert.equal(stepText({ do: 'select', target: { ...field, name: 'Period' }, values: ['{{period}}'] }), `Choose {period} in ${L}Period${R}`);
  assert.equal(stepText({ do: 'check', target: button('Remember me'), checked: true }), `Check ${L}Remember me${R}`);
  assert.equal(stepText({ do: 'check', target: button('Remember me'), checked: false }), `Uncheck ${L}Remember me${R}`);
  assert.equal(stepText({ do: 'press', key: 'Enter' }), 'Press Enter');
  assert.equal(stepText({ do: 'press', key: 'A', modifiers: ['Control'] }), 'Press Control+A');
  assert.equal(stepText({ do: 'wait', for: { text: 'Export ready' } }), `Wait for the text ${L}Export ready${R}`);
  assert.equal(stepText({ do: 'wait', for: { selector: '#done' } }), 'Wait for the element css:#done');
  assert.equal(stepText({ do: 'wait', for: { url: 'https://acme.example/done*' } }), 'Wait for the address acme.example/done*');
  assert.equal(stepText({ do: 'manual', target: button('Password'), note: 'x' }), `You fill ${L}Password${R} yourself`);
  assert.equal(stepText({ do: 'manual', note: 'Sign in' }), 'Do this yourself: Sign in');
});

test('stepText: a long name is cut, markup stays text, odd input does not throw', () => {
  const long = stepText({ do: 'click', target: button('N'.repeat(100)) });
  assert.equal(long, `Click ${L}${'N'.repeat(39)}…${R}`);
  assert.equal(stepText({ do: 'click', target: button('<b>Hi</b> & <script>') }), `Click ${L}<b>Hi</b> & <script>${R}`);
  assert.equal(stepText(null), '');
  assert.equal(stepText({ do: 'mystery' }), 'mystery');
});

test('targetText: role and name in straight quotes', () => {
  assert.equal(targetText(button('Export report')), 'button "Export report"');
  assert.equal(targetText({ role: '', tag: 'input', name: '', names: [] }), 'input');
  assert.equal(targetText(null), '');
});

test('slug makes valid input names', () => {
  assert.equal(slug('Search reports'), 'search_reports');
  assert.equal(slug('  Period  '), 'period');
  assert.equal(slug('2nd try'), 'f_2nd_try');
  assert.equal(slug(''), 'input');
  assert.equal(slug('\\u62A5\\u544A'), 'input');
  assert.equal(slug('Café'), 'cafe');
  assert.ok(/^[a-z][a-z0-9_]{0,31}$/.test(slug('A very long field name that goes on and on and on')));
  assert.ok(slug('A very long field name that goes on and on and on').length <= 32);
});
