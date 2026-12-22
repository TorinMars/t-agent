// T-Agent's own copy of Claude Code ("Claude Code of T-Agent" in docs/design/agent-homes.md): the npm package `@anthropic-ai/claude-code`, installed at a pinned
// version into <home>/.config/t-agent/claude-cli, next to the Claude home of the sessions. A Claude session of T-Agent starts this program when it exists, so every
// engine runs the version the flags and hooks of T-Agent were checked with, whatever `claude` the person has on their PATH (a plain terminal of the person is not
// touched: a `claude` typed there stays the person's own). The package is not copied into T-Agent: it is fetched from the npm registry when the person asks (the first install).
// An install never writes into the folder in use: it goes into a new folder under versions/, and the file `active` is then renamed over, so a `claude` that
// runs keeps its files. The folder used before stays until the next install; older ones are removed. (A copy from before this layout lies in the folder itself.)
// When T-Agent's pin moves, lib/claude-managed-update.js installs the new version by itself.
// Node built-ins only, like lib/claude-home.js.
//   PINNED_VERSION                      the version T-Agent was checked with (the update of T-Agent moves it). It is also the `claudeCodeVersion` of the Agent
//                                       SDK in package.json: the two move together (test/claude-versions.test.js)
//   managedDir({ home })                the folder of T-Agent's copy
//   activeDir({ home })                 the folder of the install in use
//   binaryPath({ home })                the program of the install, or null when it is not installed
//   sourceChoice({ home })              'managed' | 'system': what the person chose (managed unless they switched to the system's `claude`)
//   setSourceChoice(source, { home })   writes the choice
//   autoUpdate({ home }) / setAutoUpdate(on, { home })   the switch "Keep Claude Code up to date with T-Agent" (on unless turned off)
//   overridden(env)                     the operator named CLAUDE_PATH or an absolute CLAUDE_CONFIG_DIR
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
const AUTO_FILE = 'auto-update';
const ACTIVE_FILE = 'active';
const VERSIONS_DIR = 'versions';

const managedDir = ({ home = os.homedir() } = {}) => path.join(home, '.config', 't-agent', 'claude-cli');

const isExecutable = file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

function activeDir({ home } = {}) {
  const root = managedDir({ home });
  try {
    const name = fs.readFileSync(path.join(root, ACTIVE_FILE), 'utf8').trim();
    if (/^\w[\w.-]*$/.test(name)) return path.join(root, VERSIONS_DIR, name);
  } catch { /* no switch yet: the folder itself */ }
  return root;
}

const binaryIn = dir => {
  const file = path.join(dir, 'node_modules', '.bin', process.platform === 'win32' ? 'claude.cmd' : 'claude');
  return isExecutable(file) ? file : null;
};
const binaryPath = ({ home } = {}) => binaryIn(activeDir({ home }));

const versionIn = dir => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', PACKAGE, 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : '';
  } catch { return ''; }
};
const installedVersion = ({ home } = {}) => versionIn(activeDir({ home }));

function sourceChoice({ home } = {}) {
  try { return fs.readFileSync(path.join(managedDir({ home }), CHOICE_FILE), 'utf8').trim() === 'system' ? 'system' : 'managed'; } catch { return 'managed'; }
}

function setSourceChoice(source, { home } = {}) {
  if (source !== 'managed' && source !== 'system') throw Object.assign(new Error('INVALID_CLAUDE_SOURCE'), { statusCode: 400 });
  writeSetting(CHOICE_FILE, source, { home });
  return source;
}

function writeSetting(name, value, { home }) {
  const dir = managedDir({ home });
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(dir, name), `${value}\n`, { mode: 0o644 });
}

function autoUpdate({ home } = {}) {
  try { return fs.readFileSync(path.join(managedDir({ home }), AUTO_FILE), 'utf8').trim() !== 'off'; } catch { return true; }
}

function setAutoUpdate(on, { home } = {}) {
  if (typeof on !== 'boolean') throw Object.assign(new Error('INVALID_CLAUDE_AUTO_UPDATE'), { statusCode: 400 });
  writeSetting(AUTO_FILE, on ? 'on' : 'off', { home });
  return on;
}

const overridden = (env = process.env) => Boolean(env && (env.CLAUDE_PATH || (env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR))));

// An operator who names CLAUDE_PATH (the program to use, see lib/find-program.js) or an absolute CLAUDE_CONFIG_DIR has made their own choice: nothing here overrides it.
function preferredPath({ home, env = process.env } = {}) {
  if (overridden(env)) return null;
  if (sourceChoice({ home }) !== 'managed') return null;
  return binaryPath({ home });
}

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, statusCode: 500, ...extra });
let installing = null;

const runDefault = (file, args, options) => new Promise(resolve => {
  execFile(file, args, { ...options, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

// Points `active` at the new folder (a rename, so a reader sees the old or the new one) and removes every install but that one and `previous`.
function switchTo(root, name, previous) {
  const temporary = path.join(root, `${ACTIVE_FILE}.tmp`);
  fs.writeFileSync(temporary, `${name}\n`, { mode: 0o644 });
  fs.renameSync(temporary, path.join(root, ACTIVE_FILE));
  const remove = target => { try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* in use (Windows): the next install tries again */ } };
  const versions = path.join(root, VERSIONS_DIR);
  for (const entry of fs.readdirSync(versions)) if (entry !== name && path.join(versions, entry) !== previous) remove(path.join(versions, entry));
  if (previous !== root) for (const entry of ['node_modules', 'package.json', 'package-lock.json']) remove(path.join(root, entry)); // the earlier layout
}

// Installs `version` (the pinned one by default). One install at a time: a second call gets the one that runs. `run(file, args, options)` is replaceable in tests.
function install({ home = os.homedir(), version = PINNED_VERSION, run = runDefault, npm = 'npm', env = process.env } = {}) {
  if (installing) return installing;
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) return Promise.reject(Object.assign(new Error('INVALID_CLAUDE_VERSION'), { statusCode: 400 }));
  installing = (async () => {
    const root = managedDir({ home });
    const previous = activeDir({ home });
    const name = `${version}-${Date.now().toString(36)}-${process.pid}`;
    const dir = path.join(root, VERSIONS_DIR, name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 't-agent-claude-cli', private: true }, null, 2)}\n`);
      // `--prefix` keeps everything in this folder; no audit, no funding notice, no lock file of the person's projects is read (the folder is its own project).
      const args = ['install', '--prefix', dir, '--no-audit', '--no-fund', '--no-save', '--loglevel=error', `${PACKAGE}@${version}`];
      const result = await run(npm, args, { cwd: dir, env: { ...env, npm_config_update_notifier: 'false' }, timeout: INSTALL_TIMEOUT_MS });
      if (result.error) {
        const text = `${result.stderr || ''}${result.stdout || ''}`.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0, 300);
        if (result.error.code === 'ENOENT') throw fail('NPM_NOT_FOUND', 'npm was not found on this computer, so Claude Code could not be installed.');
        throw fail('CLAUDE_INSTALL_FAILED', `Claude Code could not be installed${text ? `: ${text}` : '.'}`);
      }
      const found = versionIn(dir);
      if (found !== version || !binaryIn(dir)) throw fail('CLAUDE_INSTALL_INCOMPLETE', 'Claude Code was downloaded but its program is missing. Your platform may not be supported.');
      switchTo(root, name, previous);
      return { version: found };
    } catch (error) {
      try { if (activeDir({ home }) !== dir) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the next install removes it */ }
      throw error;
    }
  })().finally(() => { installing = null; });
  return installing;
}

const isInstalling = () => Boolean(installing);

module.exports = { PINNED_VERSION, PACKAGE, managedDir, activeDir, autoUpdate, setAutoUpdate, overridden, binaryPath, installedVersion, sourceChoice, setSourceChoice, preferredPath, install, isInstalling };
