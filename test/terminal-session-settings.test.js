// The settings a switch to the chat takes from the terminal ("Switching between terminal and chat" in docs/design/claude-chat.md): the sources, their
// order, and what is not carried.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { settingsAtSwitch } = require('../lib/terminal-session-settings');
const { readModeLine } = require('../lib/claude-screen');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-terminal-settings-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let files = 0;
const file = entries => {
  const name = path.join(root, `${files += 1}.jsonl`);
  fs.writeFileSync(name, entries.map(entry => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n'));
  return name;
};
const at = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const asked = (mode, minute = 1, more = {}) => ({ type: 'user', entrypoint: 'cli', permissionMode: mode, timestamp: at(minute), message: { role: 'user', content: 'go' }, ...more });
const answered = (model, effort, minute = 2, more = {}) => ({ type: 'assistant', entrypoint: 'cli', effort, timestamp: at(minute), message: { role: 'assistant', model, content: [] }, ...more });
const mode = permissionMode => ({ type: 'permission-mode', permissionMode });
const said = (text, minute = 3) => ({ type: 'user', entrypoint: 'cli', timestamp: at(minute), message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } });
const RULE = '\u2500'.repeat(30);
const screen = line => ['\u23fa bypass permissions on, as the answer said', '', RULE, '\u276f ', RULE, '  H5.5 M', `  ${line}`];
const carried = (entries, rest = {}) => settingsAtSwitch({ file: file(entries), ...rest });

test('the mode line under the input box is read, never the words above it', () => {
  assert.equal(readModeLine(screen('\u23f5\u23f5 bypass permissions on (shift+tab to cycle)')), 'bypassPermissions');
  assert.equal(readModeLine(screen('\u23f5\u23f5 accept edits on')), 'acceptEdits');
  assert.equal(readModeLine(screen('\u23f8 plan mode on')), 'plan');
  assert.equal(readModeLine(screen('\u23f8 manual mode on')), 'default');
  assert.equal(readModeLine(screen('\u23f5\u23f5 auto mode on \u00b7 2 background tasks')), 'auto');
  assert.equal(readModeLine(screen('\u23f5\u23f5 don\u2019t ask on')), 'dontAsk');
  assert.equal(readModeLine(screen('Press Ctrl-C again to exit')), null);
  assert.equal(readModeLine(['\u23f5\u23f5 auto mode on', '$ ']), null);
});

test('the newest answer and message of the main thread give the three values; side chains and tool inputs do not', () => {
  const side = answered('claude-haiku-5-5', 'low', 4, { isSidechain: true });
  const entries = [asked('plan', 0), answered('claude-sonnet-5-5', 'low', 0), asked('acceptEdits'), answered('claude-opus-5-5', 'high'),
    { ...answered('claude-opus-5-5', 'high'), message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', input: { model: 'haiku', effort: 'low' } }] } },
    side, asked('bypassPermissions', 5, { isSidechain: true }), answered('<synthetic>', 'low', 6), '{"type":"assistant"'];
  assert.deepEqual(carried(entries), { permission_mode: 'acceptEdits', model: 'claude-opus-5-5', effort: 'high' });
});

test('the screen is above the transcript for the mode, in both directions', () => {
  const entries = [asked('bypassPermissions'), answered('claude-opus-5-5', 'max'), mode('bypassPermissions')];
  assert.equal(carried(entries, { screen: screen('\u23f8 manual mode on') }).permission_mode, 'default');
  assert.equal(carried([asked('default')], { screen: screen('\u23f5\u23f5 bypass permissions on') }).permission_mode, 'bypassPermissions');
});

test('without the screen the more careful mode of the transcript counts, and the widest mode is not carried', () => {
  assert.equal(carried([asked('auto'), mode('plan')]).permission_mode, 'plan');
  assert.equal(carried([asked('acceptEdits'), mode('auto')]).permission_mode, 'acceptEdits');
  assert.equal('permission_mode' in carried([asked('bypassPermissions'), mode('bypassPermissions')]), false);
  // Written as a process ends, or by a chat process: not the mode it ran in.
  assert.equal(carried([asked('plan'), mode('default'), { type: 'cost-state', modelUsage: {} }]).permission_mode, 'plan');
  assert.equal(carried([asked('acceptEdits', 1, { entrypoint: 'sdk-ts' }), mode('plan')]).permission_mode, 'acceptEdits');
});

test('/model and /effort after the last answer count, with a 1M name', () => {
  const before = [asked('default'), answered('claude-opus-5-5', 'high')];
  assert.deepEqual(carried([...before, said('Set model to `Sonnet 5.5` and saved as your default for new sessions with `low` effort')]), { permission_mode: 'default', model: 'claude-sonnet-5-5', effort: 'low' });
  assert.equal(carried([...before, said('Set model to `Opus 5.5 (1M context)`')]).model, 'claude-opus-5-5[1m]');
  assert.equal(carried([...before, said('Set model to `opus (claude-opus-5-6)`')]).model, 'opus');
  assert.equal(carried([...before, said('Set effort level to max (this session only): Maximum')]).effort, 'max');
  assert.equal(carried([...before, said('Set effort level to auto')]).effort, null);
  assert.equal(carried([...before, said('Kept model as `Haiku 5.5`')]).model, 'claude-opus-5-5');
  assert.equal('model' in carried([...before, said('Set model to Default (recommended)')], { saved: { model: 'opus' } }), false);
});

test('an alias or a 1M variant the session uses is kept for its model', () => {
  const entries = [asked('default'), answered('claude-opus-5-5', 'high')];
  const models = [{ id: 'opus', resolved: 'claude-opus-5-5' }, { id: 'sonnet[1m]', resolved: 'claude-sonnet-5-5[1m]' }];
  assert.equal(carried(entries, { saved: { model: 'opus' }, models }).model, 'opus');
  assert.equal(carried(entries, { saved: { model: 'sonnet' }, models }).model, 'claude-opus-5-5');
  assert.equal(carried(entries, { defaults: { model: 'opus[1m]' } }).model, 'opus[1m]');
  assert.equal(carried([...entries, { type: 'cost-state', modelUsage: { 'claude-opus-5-5[1m]': {} } }]).model, 'claude-opus-5-5[1m]');
});

test('records older than the start of the terminal do not replace what the chat holds', () => {
  const entries = [asked('plan', 1), answered('claude-opus-5-5', 'high', 2)];
  const since = Date.parse(at(10));
  assert.deepEqual(carried(entries, { since, saved: { model: 'sonnet', effort: 'low', permission_mode: 'default' } }), {});
  assert.deepEqual(carried(entries, { since, saved: {} }), { permission_mode: 'plan', model: 'claude-opus-5-5', effort: 'high' });
  assert.equal(carried([...entries, answered('claude-fable-5-2', 'max', 11)], { since, saved: { model: 'sonnet' } }).model, 'claude-fable-5-2');
});

test('a provider backend carries the mode only; a provider model and invalid values are left out', () => {
  assert.deepEqual(carried([asked('plan'), answered('deepseek-flash', 'max')], { backend: 'deepseek' }), { permission_mode: 'plan' });
  assert.deepEqual(carried([asked('plan'), answered('claude-opus-5-5', 'high'), answered('deepseek-flash', 'max')]), { permission_mode: 'plan' });
  assert.deepEqual(carried([asked('everything'), answered('claude-x; rm', 'huge')]), {});
});

test('a missing or unreadable transcript carries nothing, and an error is a warning', () => {
  assert.deepEqual(settingsAtSwitch({ file: null }), {});
  const warnings = [];
  assert.deepEqual(settingsAtSwitch({ file: path.join(root, 'absent.jsonl') }, { warn: text => warnings.push(text) }), {});
  assert.equal(warnings.length, 1);
});
