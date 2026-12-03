// The Claude home of a T-Agent agent session ("The Claude home of a session" in docs/design/agent-homes.md):
// a session does not use the default login state or the default environment of the computer. The home is the
// operator's own CLAUDE_CONFIG_DIR when the service names an absolute one, else <home>/.config/t-agent/claude,
// and the environment of the shell starts without every inherited ANTHROPIC_* and CLAUDE_* variable.
// Node built-ins only, like lib/agent-backends.js: the services that read agent files load this file.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR_MODE = 0o700;
// What a Claude terminal does not inherit from the service: the provider and login variables, the model and
// context settings, the config dir itself. A backend adds its own after this (lib/agent-backends.js `claudeEnv`).
const CLAUDE_ENV = /^(ANTHROPIC_|CLAUDE_)/;

// The absolute config dir of a Claude session. `home` is the home of the user the shells run as (the terminal
// user when a root service drops privileges); an absolute CLAUDE_CONFIG_DIR of the service is the operator's
// own independent home and is used as it is.
function claudeHome({ env = process.env, home = os.homedir() } = {}) {
  const given = env && env.CLAUDE_CONFIG_DIR;
  if (typeof given === 'string' && path.isAbsolute(given)) return path.resolve(given);
  return path.join(home, '.config', 't-agent', 'claude');
}

// The home a session used before T-Agent managed its own (read only, to import one session on resume).
function legacyClaudeHome({ home = os.homedir() } = {}) {
  return path.join(home, '.claude');
}

// A copy of `env` without the inherited Claude and Anthropic variables (the config dir included: the caller sets it).
function withoutClaudeEnv(env = process.env) {
  const next = {};
  for (const [key, value] of Object.entries(env)) if (!CLAUDE_ENV.test(key)) next[key] = value;
  return next;
}

// Creates the home (0700) and gives the folders it creates to the terminal user when the service runs as root.
// Returns the absolute path. Idempotent: an existing folder is left as it is.
function prepareClaudeHome(dir, { user = null } = {}) {
  const target = path.resolve(dir);
  const missing = [];
  for (let at = target; !fs.existsSync(at); at = path.dirname(at)) {
    missing.unshift(at);
    if (path.dirname(at) === at) break;
  }
  fs.mkdirSync(target, { recursive: true, mode: DIR_MODE });
  if (user && Number.isInteger(user.uid)) {
    for (const created of missing) {
      try { fs.chownSync(created, user.uid, Number.isInteger(user.gid) ? user.gid : -1); } catch { /* not root: the folders are ours already */ }
    }
  }
  return target;
}

module.exports = { CLAUDE_ENV, claudeHome, legacyClaudeHome, withoutClaudeEnv, prepareClaudeHome };
