const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createAgentConfig, createAgentConfigStore, cleanValues, locations, exportForSync, importFromSync, AgentConfigError } = require('../services/agent-config');

const roots = [];
function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-ac-'));
  roots.push(dir);
  return dir;
}
test.after(() => { for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true }); });
const service = dir => createAgentConfig({ env: {}, home: dir });
// The managed Claude home of a service user (lib/claude-home.js): the settings page edits the settings of T-Agent's sessions.
const managed = dir => path.join(dir, '.config', 't-agent', 'claude');

test('Claude: writes permissions, model, effort and status line, keeps the rest of settings.json, and writing again changes nothing', () => {
  const dir = home();
  fs.mkdirSync(managed(dir), { recursive: true });
  const file = path.join(managed(dir), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ theme: 'dark', permissions: { allow: ['Bash(ls)'] }, hooks: { Stop: [] } }));
  const values = { permission: 'plan', model: 'opus', effort: 'high', statusLine: 'basename "$PWD"', alwaysThinking: 'true', cleanupDays: '30', language: '' };
  const result = service(dir).apply('claude', values);
  assert.deepEqual(result.changed.sort(), ['alwaysThinking', 'cleanupDays', 'effort', 'model', 'permission', 'statusLine']);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.permissions, { allow: ['Bash(ls)'], defaultMode: 'plan' });
  assert.equal(saved.model, 'opus');
  assert.equal(saved.effortLevel, 'high');
  assert.deepEqual(saved.statusLine, { type: 'command', command: 'basename "$PWD"' });
  assert.equal(saved.alwaysThinkingEnabled, true);
  assert.equal(saved.cleanupPeriodDays, 30);
  assert.equal(saved.theme, 'dark');
  assert.equal('language' in saved, false);
  assert.deepEqual(service(dir).apply('claude', values).changed, []);
  // Also write the local override file, so it is not overwritten by the remote defaults from agent-sync.py
  const override = JSON.parse(fs.readFileSync(path.join(dir, '.config/t-agent/overrides/claude/settings.json'), 'utf8'));
  assert.equal(override.model, 'opus');
  assert.equal(override.permissions.defaultMode, 'plan');
});

test('Claude: an invalid JSON config file is left unchanged and reported', () => {
  const dir = home();
  fs.mkdirSync(managed(dir), { recursive: true });
  const file = path.join(managed(dir), 'settings.json');
  fs.writeFileSync(file, '{ broken');
  assert.throws(() => service(dir).apply('claude', { model: 'opus' }), error => error instanceof AgentConfigError && error.code === 'CONFIG_INVALID');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
});

test('Codex is not a tool of T-Agent any more: nothing is read or written there, and the old tool name is refused', () => {
  const dir = home();
  fs.mkdirSync(path.join(dir, '.codex'));
  const file = path.join(dir, '.codex', 'config.toml');
  fs.writeFileSync(file, 'model = "old"\n');
  assert.throws(() => service(dir).apply('codex', { model: 'gpt-5.5' }), error => error instanceof AgentConfigError && error.code === 'UNKNOWN_TOOL');
  assert.equal(fs.readFileSync(file, 'utf8'), 'model = "old"\n');
  const current = service(dir).read();
  assert.equal('codex' in current, false);
  assert.deepEqual(Object.keys(current.paths), ['claude']);
  assert.equal(fs.existsSync(path.join(dir, '.config/t-agent/overrides/codex')), false);
});

test('Read current values: restore each tool’s existing config into form values; a broken file is flagged and does not fail the read', () => {
  const dir = home();
  fs.mkdirSync(managed(dir), { recursive: true });
  fs.writeFileSync(path.join(managed(dir), 'settings.json'), JSON.stringify({ model: 'sonnet', statusLine: { type: 'command', command: 'x' }, alwaysThinkingEnabled: false }));
  const current = service(dir).read();
  assert.equal(current.claude.model, 'sonnet');
  assert.equal(current.claude.statusLine, 'x');
  assert.equal(current.claude.alwaysThinking, 'false');
  assert.equal(current.claude.permission, '');
  fs.writeFileSync(path.join(managed(dir), 'settings.json'), 'nope');
  const broken = service(dir).read();
  assert.equal(broken.errors.claude, 'CONFIG_INVALID');
});

test('Claude locations follow the managed home; an absolute CLAUDE_CONFIG_DIR is used as it is; the person’s ~/.claude is not touched', () => {
  const dir = home();
  assert.equal(locations({}, dir).claude.file, path.join(managed(dir), 'settings.json'));
  const custom = path.join(dir, 'my-claude');
  assert.equal(locations({ CLAUDE_CONFIG_DIR: custom }, dir).claude.file, path.join(custom, 'settings.json'));
  assert.equal(locations({ CLAUDE_CONFIG_DIR: 'relative' }, dir).claude.file, path.join(managed(dir), 'settings.json'), 'a relative value is not a home');

  // A push with no CLAUDE_CONFIG_DIR writes the managed file and leaves the person's own file alone.
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ model: 'sonnet' }));
  const result = service(dir).apply('claude', { model: 'opus' });
  assert.equal(result.file, path.join(managed(dir), 'settings.json'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(managed(dir), 'settings.json'), 'utf8')).model, 'opus');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8')).model, 'sonnet', 'the person’s own settings are not changed');
});

test('Validation: unknown tools, unknown items, values outside the enum, invalid numbers, line breaks and invalid lists are all rejected', () => {
  assert.throws(() => cleanValues('vim', {}), /UNKNOWN_TOOL/);
  assert.throws(() => cleanValues('claude', { hacked: 'x' }), /UNKNOWN_FIELD/);
  assert.throws(() => cleanValues('claude', { permission: 'root' }), /INVALID_VALUE/);
  assert.throws(() => cleanValues('claude', { cleanupDays: '-1' }), /INVALID_VALUE/);
  assert.throws(() => cleanValues('claude', { model: 'a\nb' }), /INVALID_VALUE/);
  assert.throws(() => cleanValues('codex', { model: 'gpt' }), /UNKNOWN_TOOL/);
  assert.throws(() => cleanValues('claude', { model: 5 }), /INVALID_VALUE/);
  assert.deepEqual(cleanValues('claude', { model: '  opus  ', permission: '' }), { model: 'opus', permission: '' });
});

test('Client save: keys present in the override (including an empty string) win over the global default', () => {
  const database = new Database(':memory:');
  database.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const store = createAgentConfigStore(database);
  store.setDefaults('u', 'claude', { model: 'sonnet', permission: 'auto', effort: 'high' });
  store.setOverride('u', '7', 'claude', { model: 'opus', permission: '' });
  const state = store.get('u');
  assert.deepEqual(store.effective(state, '7', 'claude'), { model: 'opus', permission: '', effort: 'high' });
  assert.deepEqual(store.effective(state, 'local', 'claude'), { model: 'sonnet', permission: 'auto', effort: 'high' });
  assert.deepEqual(store.get('other').defaults, { claude: {} });
});

test('Client save and settings sync: the Codex part of an older row is dropped on read, and an older engine\'s shared value is accepted without it', () => {
  const database = new Database(':memory:');
  database.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  database.prepare('INSERT INTO system_state (key, value) VALUES (?, ?)').run('agent-config:u', JSON.stringify({
    defaults: { claude: { model: 'sonnet' }, codex: { model: 'gpt-5.5' } },
    servers: { 7: { claude: { model: 'opus' }, codex: { model: 'gpt-x' } }, 8: { codex: { model: 'gpt-y' } } },
    status: { 7: { ok: true } },
  }));
  const store = createAgentConfigStore(database);
  const state = store.get('u');
  assert.deepEqual(state.defaults, { claude: { model: 'sonnet' } });
  assert.deepEqual(state.servers, { 7: { claude: { model: 'opus' } }, 8: {} });
  assert.deepEqual(state.status, { 7: { ok: true } });
  store.setOverride('u', '7', 'claude', { model: 'haiku' });
  assert.equal('codex' in JSON.parse(database.prepare('SELECT value FROM system_state WHERE key = ?').get('agent-config:u').value).defaults, false, 'gone with the next write');
  assert.deepEqual(exportForSync({ db: database }, 'u'), { claude: { model: 'sonnet' } });

  importFromSync({ db: database }, 'u', { claude: { model: 'opus', effort: 'high' }, codex: { model: 'gpt-5.5', sandbox: 'nonsense' } });
  assert.deepEqual(store.get('u').defaults, { claude: { model: 'opus', effort: 'high' } }, 'the Codex values are ignored, even invalid ones');
  assert.throws(() => importFromSync({ db: database }, 'u', { vim: {} }), /INVALID_SYNC_VALUE/);
  assert.throws(() => importFromSync({ db: database }, 'u', { claude: { model: 5 } }), /INVALID_SYNC_VALUE/);
});
