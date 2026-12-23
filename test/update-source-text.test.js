// What the Update dialog says for a linked engine that waits for the main engine, and why an engine with an update would not take it at once
// (scripts/h5-shell/update-source-text.mjs; "Updates from the main engine" in docs/design/update-check-and-versions.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.resolve(__dirname, '../scripts/h5-shell/update-source-text.mjs')).href);
const tf = (text, ...values) => values.reduce((line, value, index) => line.replace(`{${index + 1}}`, value), text);
const linked = (over = {}) => ({ status: 'current', local_version: '2.320.0', remote_version: '2.320.0', source: 'main', source_engine: 'TM1', source_engine_id: 'tm1', ...over });
const main = (over = {}) => ({ id: 1, name: 'TM1', instance_id: 'tm1', phase: 'ready', current: '2.320.0', target: '2.324.0', ...over });
const other = { id: 2, name: 'Other', instance_id: 'x', phase: 'ready', current: '2.320.0', target: '2.330.0' };

test('a linked engine with the main engine ahead waits for it', async () => {
  const { mainAhead } = await load();
  assert.deepEqual(mainAhead(linked(), [other, main()]), { name: 'TM1', version: '2.324.0' });
  for (const phase of ['waiting', 'updating', 'failed', 'unavailable']) assert.equal(mainAhead(linked(), [main({ phase })]).version, '2.324.0', phase);
  assert.equal(mainAhead(linked({ status: 'local_newer', local_version: '2.321.0' }), [main()]).version, '2.324.0');
});

test('the usual texts stay when it does not wait', async () => {
  const { mainAhead } = await load();
  assert.equal(mainAhead(linked(), [main({ phase: 'unavailable', current: '2.320.0', target: '2.320.0' })]), null, 'linked and equal');
  assert.equal(mainAhead(linked(), [main({ phase: 'check_failed' })]), null, 'the main engine cannot be reached');
  assert.equal(mainAhead(linked(), [main({ phase: 'checking', target: undefined })]), null, 'not known yet');
  assert.equal(mainAhead(linked(), [main({ phase: 'unavailable', target: undefined, current: undefined })]), null, 'offline');
  assert.equal(mainAhead(linked(), [main({ phase: 'done', current: '2.324.0' })]), null, 'it has updated');
  assert.equal(mainAhead(linked(), [other]), null, 'no row of the main engine');
  assert.equal(mainAhead(linked(), null), null, 'no rows yet');
  assert.equal(mainAhead(linked({ status: 'available', remote_version: '2.322.0' }), [main()]), null, 'this engine has an update of its own');
  assert.equal(mainAhead(linked({ status: 'failed' }), [main()]), null);
  assert.equal(mainAhead(linked({ source: 'github', source_engine_id: null }), [main()]), null, 'a direct source');
  assert.equal(mainAhead(linked({ source: null, source_engine_id: null }), [main()]), null, 'the main engine itself');
});

test('the first reason an engine would wait, in words', async () => {
  const { blockedText } = await load();
  assert.equal(blockedText([{ code: 'terminal_running', count: 1 }, { code: 'recent_input', count: 1 }], tf), 'Update all waits for 1 terminal to be idle');
  assert.equal(blockedText([{ code: 'terminal_running', count: 3 }], tf), 'Update all waits for 3 terminals to be idle');
  assert.equal(blockedText([{ code: 'terminal_program', count: 1 }], tf), 'Update all waits for an open program such as vim or ssh to close');
  assert.equal(blockedText([{ code: 'recent_input', count: 1 }], tf), 'Update all waits until typing has stopped');
  assert.equal(blockedText(undefined, tf), '');
  assert.equal(blockedText([{ code: 'new_reason' }], tf), '');
});
