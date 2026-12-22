// T-Agent's own copy of Claude Code ("Claude Code of T-Agent" in docs/design/agent-homes.md): the npm package `@anthropic-ai/claude-code`, installed at a pinned
// version into <home>/.config/t-agent/claude-cli, next to the Claude home of the sessions. A Claude session of T-Agent starts this program when it exists, so every
// engine runs the version the flags and hooks of T-Agent were checked with, whatever `claude` the person has on their PATH (a plain terminal of the person is not
// touched: a `claude` typed there stays the person's own). The package is not copied into T-Agent: it is fetched from the npm registry when the person asks.
// Node built-ins only, like lib/claude-home.js.
//   PINNED_VERSION                      the version T-Agent was checked with (the update of T-Agent moves it). It is also the `claudeCodeVersion` of the Agent
//                                       SDK in package.json: the two move together (test/claude-versions.test.js)
//   managedDir({ home })                the folder of the install
//   binaryPath({ home })                the program of the install, or null when it is not installed
//   sourceChoice({ home })              'managed' | 'system': what the person chose (managed unless they switched to the system's `claude`)
//   setSourceChoice(source, { home })   writes the choice
//   preferredPath({ home, env })        the managed program to use now (installed, chosen, and no operator override), else null
//   installedVersion({ home })          the version of the install ('' when none), read from the package file, no process started
//   install({ home, version, run })     npm install, one at a time -> { version }; throws an Error with `code` and an English `message`
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PINNED_VERSION = '2.1.355';
const PACKAGE = '@anthropic-ai/claude-code';
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const CHOICE_FILE = 'source';

const managedDir = ({ home = os.homedir() } = {}) => path.join(home, '.config', 't-agent', 'claude-cli');

const isExecutable = file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

function binaryPath({ home } = {}) {
  const file = path.join(managedDir({ home }), 'node_modules', '.bin', process.platform === 'win32' ? 'claude.cmd' : 'claude');
  return isExecutable(file) ? file : null;
}

function installedVersion({ home } = {}) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(managedDir({ home }), 'node_modules', PACKAGE, 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : '';
  } catch { return ''; }
}

function sourceChoice({ home } = {}) {
  try { return fs.readFileSync(path.join(managedDir({ home }), CHOICE_FILE), 'utf8').trim() === 'system' ? 'system' : 'managed'; } catch { return 'managed'; }
}

function setSourceChoice(source, { home } = {}) {
  if (source !== 'managed' && source !== 'system') throw Object.assign(new Error('INVALID_CLAUDE_SOURCE'), { statusCode: 400 });
  const dir = managedDir({ home });
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(dir, CHOICE_FILE), `${source}\n`, { mode: 0o644 });
  return source;
}

// An operator who names CLAUDE_PATH (the program to use, see lib/find-program.js) or an absolute CLAUDE_CONFIG_DIR has made their own choice: nothing here overrides it.
function preferredPath({ home, env = process.env } = {}) {
  if (env && (env.CLAUDE_PATH || (env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR)))) return null;
  if (sourceChoice({ home }) !== 'managed') return null;
  return binaryPath({ home });
}

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, statusCode: 500, ...extra });
let installing = null;

const runDefault = (file, args, options) => new Promise(resolve => {
  execFile(file, args, { ...options, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

// Installs `version` (the pinned one by default). One install at a time: a second call gets the one that runs. `run(file, args, options)` is replaceable in tests.
function install({ home = os.homedir(), version = PINNED_VERSION, run = runDefault, npm = 'npm', env = process.env } = {}) {
  if (installing) return installing;
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) return Promise.reject(Object.assign(new Error('INVALID_CLAUDE_VERSION'), { statusCode: 400 }));
  installing = (async () => {
    const dir = managedDir({ home });
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    const manifest = path.join(dir, 'package.json');
    if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, `${JSON.stringify({ name: 't-agent-claude-cli', private: true }, null, 2)}\n`);
    // `--prefix` keeps everything in this folder; no audit, no funding notice, no lock file of the person's projects is read (the folder is its own project).
    const args = ['install', '--prefix', dir, '--no-audit', '--no-fund', '--no-save', '--loglevel=error', `${PACKAGE}@${version}`];
    const result = await run(npm, args, { cwd: dir, env: { ...env, npm_config_update_notifier: 'false' }, timeout: INSTALL_TIMEOUT_MS });
    if (result.error) {
      const text = `${result.stderr || ''}${result.stdout || ''}`.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0, 300);
      if (result.error.code === 'ENOENT') throw fail('NPM_NOT_FOUND', 'npm was not found on this computer, so Claude Code could not be installed.');
      throw fail('CLAUDE_INSTALL_FAILED', `Claude Code could not be installed${text ? `: ${text}` : '.'}`);
    }
    const found = installedVersion({ home });
    if (found !== version || !binaryPath({ home })) throw fail('CLAUDE_INSTALL_INCOMPLETE', 'Claude Code was downloaded but its program is missing. Your platform may not be supported.');
    return { version: found };
  })().finally(() => { installing = null; });
  return installing;
}

const isInstalling = () => Boolean(installing);

module.exports = { PINNED_VERSION, PACKAGE, managedDir, binaryPath, installedVersion, sourceChoice, setSourceChoice, preferredPath, install, isInstalling };
