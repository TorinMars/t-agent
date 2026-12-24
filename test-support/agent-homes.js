// Temporary agent homes for tests and for test servers started by hand ("Agent homes of tests" in docs/design/page-bundles-and-tests.md).
// A server finds the agents' folders through these variables; without them it works in the folders of the person who runs it.
//
//   env: serverEnv({ PORT: '0', ... })           the environment of a server or another child a test starts
//   useTemporaryAgentHomes()                     a script that runs the server code in its own process
//   node test-support/agent-homes.js npm start   a server started by hand
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// [variable, folder name]. TA_LEGACY_CLAUDE_HOME stands for <account home>/.claude, which is reached through HOME only (lib/claude-home.js).
const AGENT_HOMES = Object.freeze([['CLAUDE_CONFIG_DIR', 'claude'], ['CODEX_HOME', 'codex'], ['TA_LEGACY_CLAUDE_HOME', 'legacy-claude']]);

// Creates one empty folder per variable inside `dir` and returns { variable: folder }.
function createAgentHomes(dir) {
  return Object.fromEntries(AGENT_HOMES.map(([name, folder]) => {
    const home = path.join(dir, folder);
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    return [name, home];
  }));
}

// A named pasteboard instead of the person's, for the Mac clipboard helper a test server may start (apps/clipboard-macos/main.swift).
const TEST_PASTEBOARD = 't-agent-test';

// The jobs a starting server runs with real programs of the computer, switched off: the plan usage readings (the person's `claude`, with its sign-in),
// the T-Attention desktop window and the Mac app rebuild (swiftc). NODE_ENV=test turns them off too, but a test of production behaviour does not have it.
// UPDATE_CHECK_ENABLED=false: no test server checks for versions or downloads anything by itself (config.js).
const START_UP_JOBS_OFF = Object.freeze({ AGENT_USAGE_SCHEDULE: 'off', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_BROWSER_APP_AUTOBUILD: '0', UPDATE_CHECK_ENABLED: 'false' });

let own = null;
function ownHomes() {
  if (!own) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-agent-homes-'));
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    own = createAgentHomes(dir);
  }
  return own;
}

const isTemporary = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value).startsWith(path.resolve(os.tmpdir()) + path.sep);
const accountHome = () => { try { return os.userInfo().homedir; } catch { return os.homedir(); } };

// `base` plus `overrides`, with agent homes that are not the person's. A variable named in `overrides` is the caller's choice. A HOME in `overrides`
// that is not the account's own moves the default folders with it, so the variables are removed. Otherwise a value already inside the temporary
// directory (the test runner's, or one a test set for itself) is kept, and anything else is replaced.
// The start-up jobs that run real programs are off (START_UP_JOBS_OFF) unless `overrides` names the switch.
function serverEnv(overrides = {}, base = process.env) {
  const env = { ...base, ...overrides };
  const ownHome = Boolean(overrides.HOME) && path.resolve(overrides.HOME) !== path.resolve(accountHome());
  for (const [name] of AGENT_HOMES) {
    if (Object.hasOwn(overrides, name)) continue;
    if (ownHome) delete env[name];
    else if (!isTemporary(env[name])) env[name] = ownHomes()[name];
  }
  if (!Object.hasOwn(overrides, 'TA_CLIPBOARD_PASTEBOARD')) env.TA_CLIPBOARD_PASTEBOARD = TEST_PASTEBOARD;
  for (const [name, off] of Object.entries(START_UP_JOBS_OFF)) if (!Object.hasOwn(overrides, name)) env[name] = off;
  return env;
}

// The same for this process: for a script that loads routes or services itself.
function useTemporaryAgentHomes(env = process.env) {
  for (const [name] of AGENT_HOMES) if (!isTemporary(env[name])) env[name] = ownHomes()[name];
}

module.exports = { TEST_PASTEBOARD, START_UP_JOBS_OFF, AGENT_HOMES, createAgentHomes, serverEnv, useTemporaryAgentHomes };

if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    process.stderr.write('Usage: node test-support/agent-homes.js <command> [arguments]\n');
    process.exit(2);
  }
  const child = require('node:child_process').spawn(command, args, { stdio: 'inherit', env: serverEnv() });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.on('error', error => { process.stderr.write(`${error.message}\n`); process.exit(127); });
  child.on('exit', code => process.exit(code ?? 1));
}
