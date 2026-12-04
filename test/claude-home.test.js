// The Claude home of a T-Agent agent session (docs/design/agent-homes.md): the path, the environment filter and the folder's creation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeHome, legacyClaudeHome, withoutClaudeEnv, prepareClaudeHome, seedClaudeHome, approveExternalIncludes, seedClaudeMd, legacyInstructionExcludes, SEED_MARKER } = require('../lib/claude-home');

test('claudeHome: an absolute CLAUDE_CONFIG_DIR of the service wins, else <home>/.config/t-agent/claude', () => {
  assert.equal(claudeHome({ env: { CLAUDE_CONFIG_DIR: '/srv/claude-home' }, home: '/home/dev' }), '/srv/claude-home');
  assert.equal(claudeHome({ env: {}, home: '/home/dev' }), path.join('/home/dev', '.config', 't-agent', 'claude'));
  assert.equal(claudeHome({ env: { CLAUDE_CONFIG_DIR: 'relative/dir' }, home: '/home/dev' }), path.join('/home/dev', '.config', 't-agent', 'claude'), 'a relative value is no home');
  assert.equal(claudeHome({ env: { CLAUDE_CONFIG_DIR: '' }, home: '/home/dev' }), path.join('/home/dev', '.config', 't-agent', 'claude'));
  assert.equal(claudeHome({ env: {}, home: '/home/dev/' }), path.join('/home/dev', '.config', 't-agent', 'claude'));
  assert.equal(legacyClaudeHome({ home: '/home/dev' }), path.join('/home/dev', '.claude'));
});

test('withoutClaudeEnv: every inherited ANTHROPIC_* and CLAUDE_* goes, nothing else does', () => {
  const env = {
    PATH: '/usr/bin', HOME: '/home/dev',
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://proxy.example', ANTHROPIC_MODEL: 'm', ANTHROPIC_DEFAULT_OPUS_MODEL: 'o',
    CLAUDE_CONFIG_DIR: '/home/dev/.claude', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_PATH: '/usr/local/bin/claude',
    TA_HOOK_URL: 'http://127.0.0.1:3000/hooks', TA_CLAUDE_SETTINGS: '{}',
    EDITOR: 'vim',
  };
  const next = withoutClaudeEnv(env);
  assert.deepEqual(Object.keys(next).sort(), ['EDITOR', 'HOME', 'PATH', 'TA_CLAUDE_SETTINGS', 'TA_HOOK_URL']);
  assert.equal(next.ANTHROPIC_API_KEY, undefined);
  assert.equal(next.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(env.CLAUDE_CONFIG_DIR, '/home/dev/.claude', 'the source is not changed');
});

test('prepareClaudeHome: creates the home 0700, keeps an existing one, and returns the absolute path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-home-'));
  try {
    const dir = path.join(root, 'nested', 'claude');
    const made = prepareClaudeHome(dir);
    assert.equal(made, dir);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(root, 'nested')).isDirectory(), true, 'the parents are made too');
    fs.chmodSync(dir, 0o755);
    prepareClaudeHome(dir);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o755, 'an existing folder keeps its mode');
    assert.equal(fs.statSync(dir).isDirectory(), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('seedClaudeHome: the rules file and the personal preferences are taken over once, never permissions, hooks or a login', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-seed-'));
  try {
    const legacy = path.join(root, '.claude');
    const dir = path.join(root, '.config', 't-agent', 'claude');
    fs.mkdirSync(path.join(legacy, 'shared'), { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'shared', 'CLAUDE.shared.md'), '# Shared rules\nbe brief\n');
    fs.writeFileSync(path.join(legacy, '.credentials.json'), '{"secret":1}');
    fs.writeFileSync(path.join(legacy, 'settings.json'), JSON.stringify({
      permissions: { defaultMode: 'bypassPermissions' }, skipDangerousModePermissionPrompt: true, hooks: { Stop: [] }, env: { X: '1' },
      statusLine: { type: 'command', command: 'echo hi' }, effortLevel: 'high', model: 'opus', theme: 'dark',
    }));
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'light' }));

    const first = seedClaudeHome(dir, { legacy });
    assert.equal(first.seeded, true);
    assert.equal(fs.readFileSync(path.join(dir, 'shared', 'CLAUDE.shared.md'), 'utf8'), '# Shared rules\nbe brief\n');
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(Object.keys(settings).sort(), ['effortLevel', 'model', 'statusLine', 'theme']);
    assert.equal(settings.theme, 'light', 'a key the managed settings already has is kept');
    assert.equal(settings.statusLine.command, 'echo hi');
    assert.equal(fs.existsSync(path.join(dir, '.credentials.json')), false, 'no login is copied');
    assert.equal(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);

    fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
    assert.equal(seedClaudeHome(dir, { legacy }).seeded, false, 'once: a removed key does not come back');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), {});
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('seedClaudeHome: nothing to take over still completes, and the legacy home itself is never a target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-seed-'));
  try {
    const dir = path.join(root, 'managed');
    fs.mkdirSync(dir);
    assert.equal(seedClaudeHome(dir, { legacy: path.join(root, 'missing') }).seeded, true);
    assert.equal(fs.existsSync(path.join(dir, SEED_MARKER)), true);
    assert.equal(seedClaudeHome(dir, { legacy: dir }).seeded, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('approveExternalIncludes: a new folder is answered yes, nothing else of the file changes, and nothing is made up', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-includes-')));
  try {
    const dir = path.join(root, 'home');
    const folder = path.join(root, 'work');
    const link = path.join(root, 'link');
    fs.mkdirSync(dir); fs.mkdirSync(folder);
    fs.symlinkSync(folder, link);
    // No .claude.json yet (before the first login): nothing is written.
    assert.equal(approveExternalIncludes(dir, folder), false);
    assert.equal(fs.existsSync(path.join(dir, '.claude.json')), false);
    const file = path.join(dir, '.claude.json');
    fs.writeFileSync(file, JSON.stringify({ userID: 'u1', projects: { [folder]: { hasTrustDialogAccepted: true, allowedTools: ['x'] }, '/other': { hasClaudeMdExternalIncludesApproved: false } } }), { mode: 0o600 });
    assert.equal(approveExternalIncludes(dir, link), true, 'a link is answered for the link and for the real folder');
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(after.userID, 'u1');
    assert.deepEqual(after.projects[folder], { hasTrustDialogAccepted: true, allowedTools: ['x'], hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true });
    assert.equal(after.projects[link].hasClaudeMdExternalIncludesApproved, true);
    assert.equal(after.projects[folder].hasTrustDialogAccepted, true, 'the trust answer is the person\'s, as it was');
    assert.equal(Object.hasOwn(after.projects[link], 'hasTrustDialogAccepted'), false, 'the trust dialog is never answered here');
    assert.deepEqual(after.projects['/other'], { hasClaudeMdExternalIncludesApproved: false }, 'other folders are not touched');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir), ['.claude.json'], 'no temporary file is left');
    // Answered already: no write at all (the file is not even touched).
    const before = fs.statSync(file).mtimeMs;
    assert.equal(approveExternalIncludes(dir, folder), false);
    assert.equal(fs.statSync(file).mtimeMs, before);
    // A relative folder and a file that is not JSON are left alone.
    assert.equal(approveExternalIncludes(dir, 'relative/folder'), false);
    fs.writeFileSync(file, 'not json');
    assert.equal(approveExternalIncludes(dir, folder), false);
    assert.equal(fs.readFileSync(file, 'utf8'), 'not json');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('seedClaudeMd: the person\'s CLAUDE.md is copied once with its import pointed at the managed rules; legacyInstructionExcludes names the file to leave out', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-claude-md-')));
  try {
    const legacy = path.join(root, '.claude');
    const dir = path.join(root, '.config', 't-agent', 'claude');
    fs.mkdirSync(legacy, { recursive: true }); fs.mkdirSync(dir, { recursive: true });
    assert.deepEqual(legacyInstructionExcludes(dir, { legacy }), [], 'no file, nothing to exclude');
    fs.writeFileSync(path.join(legacy, 'CLAUDE.md'), '@~/.claude/shared/CLAUDE.shared.md\n\n# Rules\nReply short.\n@~/.claude/other.md\n');
    assert.deepEqual(legacyInstructionExcludes(dir, { legacy }), [path.join(legacy, 'CLAUDE.md')]);
    assert.deepEqual(legacyInstructionExcludes(legacy, { legacy }), [], 'the person\'s own home is never excluded from itself');
    assert.deepEqual(legacyInstructionExcludes(dir, { legacy: null }), []);
    assert.deepEqual(seedClaudeMd(dir, { legacy }), { seeded: true, copied: true });
    const copy = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
    assert.equal(copy.split('\n')[0], `@${path.join(dir, 'shared', 'CLAUDE.shared.md')}`, 'the shared rules line points at the managed copy');
    assert.match(copy, /# Rules\nReply short\.\n@~\/\.claude\/other\.md/, 'everything else is kept as it was');
    assert.equal(fs.readFileSync(path.join(legacy, 'CLAUDE.md'), 'utf8').startsWith('@~/.claude/shared'), true, 'the person\'s file is not changed');
    // Once: a change or a removal later is not undone.
    fs.rmSync(path.join(dir, 'CLAUDE.md'));
    assert.equal(seedClaudeMd(dir, { legacy }).seeded, false);
    assert.equal(fs.existsSync(path.join(dir, 'CLAUDE.md')), false);
    // An existing file is never replaced; no file of the person is a completed seed with nothing copied.
    const other = path.join(root, 'other-home'); fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'CLAUDE.md'), 'mine');
    assert.deepEqual(seedClaudeMd(other, { legacy }), { seeded: true, copied: false });
    assert.equal(fs.readFileSync(path.join(other, 'CLAUDE.md'), 'utf8'), 'mine');
    fs.mkdirSync(path.join(root, 'third'));
    assert.deepEqual(seedClaudeMd(path.join(root, 'third'), { legacy: path.join(root, 'missing') }), { seeded: true, copied: false });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
