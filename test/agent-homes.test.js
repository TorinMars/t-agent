// No test and no test server works in the agent homes of the person who runs it ("Agent homes of tests" in docs/design/page-bundles-and-tests.md).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AGENT_HOMES, serverEnv, useTemporaryAgentHomes } = require('../test-support/agent-homes');
const { legacyClaudeHome } = require('../lib/claude-home');
const { runFile } = require('../scripts/run-tests');

const ROOT = path.resolve(__dirname, '..');
const NAMES = AGENT_HOMES.map(([name]) => name);
const inTemp = value => path.resolve(value || '/').startsWith(path.resolve(os.tmpdir()) + path.sep);
const account = os.userInfo().homedir;

test('a test process of the runner has empty agent homes inside the temporary directory', () => {
  assert.deepEqual(NAMES, ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'TA_LEGACY_CLAUDE_HOME']);
  for (const name of NAMES) assert.ok(inTemp(process.env[name]), `${name} must be inside the temporary directory, got ${process.env[name]} (run this through scripts/run-tests.js)`);
});

test('the runner replaces the homes it inherits and removes its folders when the file ends', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-agent-homes-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homesRoot = path.join(root, 'homes');
  fs.mkdirSync(homesRoot);
  fs.writeFileSync(path.join(root, 'see.test.js'), `require('node:test')('see', () => {
  require('node:fs').writeFileSync('seen.json', JSON.stringify(${JSON.stringify(NAMES)}.map(n => [process.env[n], require('node:fs').readdirSync(process.env[n])])));
});\n`);
  const env = { ...process.env, ...Object.fromEntries(NAMES.map(name => [name, '/nonexistent/person'])) };
  const result = await runFile({ root, file: 'see.test.js', timeoutSec: 30, env, homesRoot });
  assert.equal(result.status, 'passed', result.output);
  const seen = JSON.parse(fs.readFileSync(path.join(root, 'seen.json'), 'utf8'));
  for (const [home, files] of seen) {
    assert.ok(home.startsWith(homesRoot + path.sep), home);
    assert.deepEqual(files, []);
  }
  assert.deepEqual(fs.readdirSync(homesRoot), []);
});

test('serverEnv never passes on the homes of the person', () => {
  const person = Object.fromEntries(NAMES.map(name => [name, path.join(account, '.config', name)]));
  const env = serverEnv({ PORT: '0' }, { ...person, PATH: '/bin' });
  assert.equal(env.PORT, '0');
  assert.equal(env.PATH, '/bin');
  for (const name of NAMES) assert.ok(inTemp(env[name]) && fs.statSync(env[name]).isDirectory(), name);
  // A value in the temporary directory, and one the caller names, are kept.
  const set = path.join(os.tmpdir(), 'set-by-a-test');
  assert.equal(serverEnv({}, { CLAUDE_CONFIG_DIR: set }).CLAUDE_CONFIG_DIR, set);
  assert.equal(serverEnv({ CLAUDE_CONFIG_DIR: '/x' }, person).CLAUDE_CONFIG_DIR, '/x');
  // A temporary HOME holds the default folders itself.
  const moved = serverEnv({ HOME: path.join(os.tmpdir(), 'home') }, person);
  for (const name of NAMES) assert.equal(moved[name], undefined, name);
  assert.ok(inTemp(serverEnv({ HOME: account }, person).CLAUDE_CONFIG_DIR));
  const own = { ...person };
  useTemporaryAgentHomes(own);
  for (const name of NAMES) assert.ok(inTemp(own[name]), name);
});

test('TA_LEGACY_CLAUDE_HOME stands for the account\'s own ~/.claude only', () => {
  const env = { TA_LEGACY_CLAUDE_HOME: path.join(os.tmpdir(), 'legacy') };
  assert.equal(legacyClaudeHome({ home: account, env }), env.TA_LEGACY_CLAUDE_HOME);
  assert.equal(legacyClaudeHome({ home: '/srv/other', env }), '/srv/other/.claude');
  assert.equal(legacyClaudeHome({ home: account, env: {} }), path.join(account, '.claude'));
});

// A test server must not start the person's programs: a server with NODE_ENV=production once read the plan usage through the real `claude` and built
// the desktop window with swiftc.
test('serverEnv switches off the start-up jobs that run real programs, also for a production server', () => {
  const base = { PATH: '/bin', AGENT_USAGE_SCHEDULE: 'on', TA_MAC_APP_AUTOBUILD: '1' };
  const env = serverEnv({ NODE_ENV: 'production' }, base);
  assert.equal(require('../services/agent-usage').scheduleEnabled(env), false);
  assert.match(require('../services/attention-widget').blockedReason(env), /TA_WIDGET_DISABLED/);
  assert.match(require('../services/mac-app-autobuild').blockedReason(env), /TA_MAC_APP_AUTOBUILD/);
  assert.equal(env.UPDATE_CHECK_ENABLED, 'false');
  // A test of one of these jobs names its switch.
  assert.equal(serverEnv({ AGENT_USAGE_SCHEDULE: 'on' }, base).AGENT_USAGE_SCHEDULE, 'on');
});

// The environment of a server a test starts comes from serverEnv; code that loads the terminal routes into a script calls useTemporaryAgentHomes.
test('no test or browser script starts a server with the parent environment unchanged', () => {
  const files = ['test', 'scripts'].flatMap(dir => fs.readdirSync(path.join(ROOT, dir))
    .filter(name => (dir === 'test' ? name.endsWith('.js') : /^test-.*\.c?js$/.test(name)))
    .map(name => `${dir}/${name}`));
  const startsServer = /\b(?:spawn|spawnSync|fork|execFile|execFileSync)\([^;]*?['"`/]server\.js['"`]/;
  const problems = [];
  let servers = 0;
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    if (startsServer.test(text)) {
      servers += 1;
      if (!/\bserverEnv\(/.test(text) || /\.\.\.(?:process\.env|inherited)\b|\bObject\.assign\([^)]*process\.env/.test(text)) problems.push(`${file}: build the server's environment with serverEnv()`);
    }
    if (file.startsWith('scripts/') && /require\(['"]\.\.\/routes\/terminal['"]\)/.test(text) && !/useTemporaryAgentHomes\(\)/.test(text)) {
      problems.push(`${file}: call useTemporaryAgentHomes() before loading the terminal routes`);
    }
  }
  assert.ok(servers > 25, `the scan found only ${servers} files that start a server`);
  assert.deepEqual(problems, []);
});
