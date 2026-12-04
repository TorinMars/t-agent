const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const python = spawnSync('python3', ['--version']).status === 0;
const script = path.join(__dirname, '../scripts/agent-sync.py');
const BEGIN = '<!-- t-agent:managed:begin -->';

function machine(remote) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sync-'));
  const rules = path.join(root, 'remote');
  for (const [rel, text] of Object.entries(remote)) {
    fs.mkdirSync(path.dirname(path.join(rules, rel)), { recursive: true });
    fs.writeFileSync(path.join(rules, rel), text);
  }
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const sync = (args = [], env = {}) => spawnSync('python3', [script, 'all', '--verbose', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, T_AGENT_SYNC_CACHE: path.join(root, 'cache'), T_AGENT_RULES_BASE: `file://${rules}`, ...env },
  });
  const file = rel => path.join(home, rel);
  const read = rel => fs.readFileSync(file(rel), 'utf8');
  return { root, rules, home, sync, file, read };
}

const REMOTE = {
  'claude/CLAUDE.md': '## Remote rules\n- Rule one\n',
  'claude/settings.json': JSON.stringify({ model: 'sonnet', permissions: { defaultMode: 'auto', allow: ['Bash(ls)'] } }),
};

test('When node file sync manages the config the startup script skips the config but still syncs the rules', { skip: !python }, () => {
  const m = machine(REMOTE);
  fs.writeFileSync(m.file('.claude/settings.json'), '{"model":"node"}');
  fs.writeFileSync(m.file('.claude/settings.json.t-agent-file-sync-managed'), 't-agent-file-sync\n');
  const result = m.sync();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(m.read('.claude/settings.json'), '{"model":"node"}');
  assert.match(m.read('.claude/CLAUDE.md'), /Rule one/);
  fs.utimesSync(m.file('.claude/settings.json.t-agent-file-sync-managed'), new Date(0), new Date(0));
  m.sync();
  assert.equal(JSON.parse(m.read('.claude/settings.json')).model, 'sonnet');
});

test('Rules are written into the managed block and local content is kept; the config is merged recursively', { skip: !python }, () => {
  const m = machine(REMOTE);
  fs.writeFileSync(m.file('.claude/CLAUDE.md'), '# My rules\n- Local only\n');
  fs.writeFileSync(m.file('.claude/settings.json'), JSON.stringify({ theme: 'dark', model: 'opus', permissions: { allow: ['Bash(git status)'], defaultMode: 'manual' }, statusLine: { type: 'command' } }));
  const result = m.sync();
  assert.equal(result.status, 0, result.stderr);

  const claudeRules = m.read('.claude/CLAUDE.md');
  assert.ok(claudeRules.startsWith('# My rules\n- Local only\n'));
  assert.ok(claudeRules.includes(BEGIN) && claudeRules.includes('- Rule one'));

  const settings = JSON.parse(m.read('.claude/settings.json'));
  assert.equal(settings.model, 'sonnet');
  assert.equal(settings.permissions.defaultMode, 'auto');
  assert.deepEqual(settings.permissions.allow, ['Bash(git status)', 'Bash(ls)']);
  assert.equal(settings.theme, 'dark');
  assert.deepEqual(settings.statusLine, { type: 'command' });

  assert.equal(fs.readFileSync(m.file('.claude/settings.json.t-agent.bak'), 'utf8').includes('"opus"'), true, 'A backup is made before the first modification');
  assert.equal(fs.existsSync(m.file('.codex')), false, 'Codex is not synced: its folder is not even made');
});

test('The file is not rewritten when nothing changed, and a remote update only replaces the managed block', { skip: !python }, () => {
  const m = machine(REMOTE);
  m.sync();
  const before = ['.claude/CLAUDE.md', '.claude/settings.json'].map(f => fs.statSync(m.file(f)).mtimeMs);
  const second = m.sync();
  assert.match(second.stderr, /Claude is already up to date/);
  assert.deepEqual(['.claude/CLAUDE.md', '.claude/settings.json'].map(f => fs.statSync(m.file(f)).mtimeMs), before);

  fs.writeFileSync(m.file('.claude/CLAUDE.md'), `# Top local rules\n\n${m.read('.claude/CLAUDE.md')}\n# Bottom local rules\n`);
  fs.writeFileSync(path.join(m.rules, 'claude/CLAUDE.md'), `## Remote rules v2\n- New rule\n${BEGIN}\n`);
  const third = m.sync();
  assert.equal(third.status, 0, third.stderr);
  const text = m.read('.claude/CLAUDE.md');
  assert.ok(text.startsWith('# Top local rules') && text.trimEnd().endsWith('# Bottom local rules'));
  assert.ok(text.includes('- New rule') && !text.includes('- Rule one'));
  assert.equal(text.split(BEGIN).length - 1, 1, 'Markers inside the remote content are stripped, so the block is not duplicated');
});

test('Nothing is overwritten when the local file has a problem, and the exit code is unaffected', { skip: !python }, () => {
  const m = machine(REMOTE);
  fs.writeFileSync(m.file('.claude/settings.json'), '{ { this is not valid JSON');
  const result = m.sync();
  assert.equal(result.status, 0);
  assert.match(result.stderr, /settings\.json/);
  assert.equal(m.read('.claude/settings.json'), '{ { this is not valid JSON');
  assert.ok(m.read('.claude/CLAUDE.md').includes('- Rule one'), 'Rule sync is unaffected');
  const broken = machine({ ...REMOTE, 'claude/settings.json': '[1, 2]' });
  assert.match(broken.sync().stderr, /must be a JSON object/);
});

test('A missing remote file leaves the local one alone; an unreachable remote uses the cache and returns quickly', { skip: !python }, () => {
  const m = machine({ 'claude/CLAUDE.md': '## Rules only\n' });
  fs.writeFileSync(m.file('.claude/settings.json'), '{"theme":"dark"}');
  const first = m.sync();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(m.read('.claude/settings.json'), '{"theme":"dark"}');

  const cached = machine(REMOTE);
  cached.sync();
  fs.rmSync(cached.file('.claude/CLAUDE.md'));
  const start = Date.now();
  const offline = cached.sync([], { T_AGENT_RULES_BASE: 'http://127.0.0.1:1' });
  assert.equal(offline.status, 0);
  assert.ok(Date.now() - start < 4000, 'An unreachable remote must not block for long');
  assert.ok(cached.read('.claude/CLAUDE.md').includes('- Rule one'), 'When the network fails the cache restores the rules');
});

function writeOverride(m, rel, text) {
  const target = path.join(m.home, '.config/t-agent/overrides', rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

test('A local override wins over the remote, while keys without an override still follow remote updates', { skip: !python }, () => {
  const m = machine(REMOTE);
  writeOverride(m, 'claude/settings.json', JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(npm test)'] } }));
  assert.equal(m.sync().status, 0);

  let settings = JSON.parse(m.read('.claude/settings.json'));
  assert.equal(settings.model, 'opus', 'sonnet, which wins over the remote');
  assert.equal(settings.permissions.defaultMode, 'auto', 'Keys without an override still come from the remote');
  assert.deepEqual(settings.permissions.allow, ['Bash(ls)', 'Bash(npm test)']);

  // After the remote later changes a key without an override: it takes effect; a key with an override: still the local value
  fs.writeFileSync(path.join(m.rules, 'claude/settings.json'), JSON.stringify({ model: 'haiku', permissions: { defaultMode: 'plan' } }));
  assert.equal(m.sync().status, 0);
  settings = JSON.parse(m.read('.claude/settings.json'));
  assert.equal(settings.model, 'opus');
  assert.equal(settings.permissions.defaultMode, 'plan');
});

test('Local overrides are applied even when the remote has no config file', { skip: !python }, () => {
  const m = machine({ 'claude/CLAUDE.md': '## Rules\n' });
  writeOverride(m, 'claude/settings.json', '{"model":"opus"}');
  assert.equal(m.sync().status, 0);
  assert.deepEqual(JSON.parse(m.read('.claude/settings.json')), { model: 'opus' });
});

test('A broken override file stops the config from syncing and leaves the local config alone', { skip: !python }, () => {
  const m = machine(REMOTE);
  fs.writeFileSync(m.file('.claude/settings.json'), '{"model":"local"}');
  writeOverride(m, 'claude/settings.json', '{ { broken');
  const result = m.sync();
  assert.equal(result.status, 0);
  assert.match(result.stderr, /local override.*is not valid JSON/);
  assert.equal(m.read('.claude/settings.json'), '{"model":"local"}');
  assert.ok(m.read('.claude/CLAUDE.md').includes('- Rule one'), 'Rule sync is unaffected');
});

test('The old tool name codex is refused by the command line, and an old Codex override or folder is never read or written', { skip: !python }, () => {
  const m = machine(REMOTE);
  fs.mkdirSync(m.file('.codex'), { recursive: true });
  fs.writeFileSync(m.file('.codex/config.toml'), 'model = "mine"\n');
  writeOverride(m, 'codex/config.toml', 'model = "pinned"\n');
  const refused = spawnSync('python3', [script, 'codex'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: m.home, T_AGENT_SYNC_CACHE: path.join(m.root, 'cache'), T_AGENT_RULES_BASE: `file://${m.rules}` } });
  assert.notEqual(refused.status, 0);
  assert.equal(m.sync().status, 0);
  assert.equal(m.read('.codex/config.toml'), 'model = "mine"\n');
  assert.deepEqual(fs.readdirSync(m.file('.codex')), ['config.toml']);
});

test('A changed terminal activity hook replaces its older copy; the person\'s own hooks and the listener stay', { skip: !python }, () => {
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rules', 'claude', 'settings.json'), 'utf8'));
  const m = machine({ ...REMOTE, 'claude/settings.json': JSON.stringify({ hooks: rules.hooks }) });
  const curl = query => ({ type: 'command', command: `[ -n "$TA_HOOK_URL" ] && curl -s -m 1 -o /dev/null -X POST -H "X-TA-Token: $TA_HOOK_TOKEN" "$TA_HOOK_URL&${query}" || true` });
  // What `ta` wrote before the waiting kinds: one Notification group without a kind, next to the person's own Notification hook.
  const older = { matcher: 'permission_prompt|elicitation_dialog|agent_needs_input', hooks: [curl('event=attention')] };
  const own = { matcher: 'idle_prompt', hooks: [{ type: 'command', command: 'say done' }] };
  const mixed = { hooks: [curl('event=attention'), { type: 'command', command: 'echo mine' }] };
  fs.writeFileSync(m.file('.claude/settings.json'), JSON.stringify({ model: 'opus', hooks: { Notification: [older, own, mixed], UserPromptSubmit: [{ hooks: [curl('event=start')] }] } }));
  assert.equal(m.sync().status, 0);
  const settings = JSON.parse(m.read('.claude/settings.json'));
  assert.deepEqual(settings.hooks.Notification, [own, mixed, ...rules.hooks.Notification.filter(group => !group.hooks.every(hook => hook.command === 'say done'))],
    'the older activity group is gone; a group with a command of the person\'s own is never dropped');
  assert.deepEqual(settings.hooks.UserPromptSubmit, rules.hooks.UserPromptSubmit, 'an unchanged activity group stays once');
  assert.deepEqual(settings.hooks.PreToolUse, rules.hooks.PreToolUse, 'the question tools arrive');
  const again = m.read('.claude/settings.json');
  m.sync();
  assert.equal(m.read('.claude/settings.json'), again, 'a second run changes nothing');
});
