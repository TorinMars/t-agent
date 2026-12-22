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

// The home a session used before T-Agent managed its own (read only, to import one session on resume). It is found through HOME, so tests have
// TA_LEGACY_CLAUDE_HOME to put a temporary folder in the place of the account's own one; a `home` that is another folder is used as given.
function legacyClaudeHome({ home = os.homedir(), env = process.env } = {}) {
  const other = env && env.TA_LEGACY_CLAUDE_HOME;
  if (other && path.isAbsolute(other) && path.resolve(home) === path.resolve(accountHome())) return path.resolve(other);
  return path.join(home, '.claude');
}

function accountHome() {
  try { return os.userInfo().homedir; } catch { return os.homedir(); }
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

// What a new managed home takes over once from the person's own Claude home ("What the managed home starts with" in docs/design/agent-homes.md): their
// shared rules file (the source of the former rules sync kept it there; services/shared-rules.js writes the managed copy) and their personal preferences. Never a login, hooks, `env` or anything about permissions
// (`permissions`, `skipDangerousModePermissionPrompt`): those the person sets in Settings. A key already in the managed settings is never replaced, and the
// seed runs once (the marker file), so a key the person removes later does not come back.
const SEED_MARKER = '.t-agent-seeded';
const SEED_SETTINGS_KEYS = ['statusLine', 'model', 'modelSettings', 'effortLevel', 'switchModelsOnFlag', 'theme'];
const SEED_RULES_MAX = 256 * 1024;

function seedClaudeHome(dir, { legacy }) {
  const marker = path.join(dir, SEED_MARKER);
  if (!legacy || path.resolve(legacy) === path.resolve(dir) || fs.existsSync(marker)) return { seeded: false };
  const done = { rules: false, settings: [] };
  try {
    const from = path.join(legacy, 'shared', 'CLAUDE.shared.md');
    const to = path.join(dir, 'shared', 'CLAUDE.shared.md');
    const st = fs.lstatSync(from);
    if (st.isFile() && st.size <= SEED_RULES_MAX && !fs.existsSync(to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: DIR_MODE });
      fs.writeFileSync(to, fs.readFileSync(from), { mode: 0o644 });
      done.rules = true;
    }
  } catch { /* no rules file of the person */ }
  try {
    const source = JSON.parse(fs.readFileSync(path.join(legacy, 'settings.json'), 'utf8'));
    const file = path.join(dir, 'settings.json');
    let own = {};
    try { own = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none yet */ }
    for (const key of SEED_SETTINGS_KEYS) {
      if (source && Object.hasOwn(source, key) && !Object.hasOwn(own, key)) { own[key] = source[key]; done.settings.push(key); }
    }
    if (done.settings.length) {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(own, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
    }
  } catch { /* no settings of the person, or not valid JSON */ }
  fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), ...done }) + '\n', { mode: 0o600 });
  return { seeded: true, ...done };
}

// "Allow external CLAUDE.md file imports?" ("Imports of the shared rules" in docs/design/agent-homes.md): Claude Code asks once per project folder, and keeps the answer in
// `<home>/.claude.json` under `projects.<folder>`. The managed home has no answers yet, so every new folder asked again, although the rules file it names (the
// person's own `~/.claude/shared/CLAUDE.shared.md`) is the one T-Agent shares. A session of T-Agent starts with the answer "yes" written for its folder (and the
// folder's real path, when it differs). Nothing is written when the home has no `.claude.json` yet (the first session asks once, after its login), when the
// answer is there already, or when the file cannot be read as JSON. The trust dialog of the folder is a different question and is never answered here.
// Returns true when the file was changed. The write is atomic (a temporary file, then a rename), so a reader never sees half a file.
const EXTERNAL_KEYS = ['hasClaudeMdExternalIncludesApproved', 'hasClaudeMdExternalIncludesWarningShown'];
function approveExternalIncludes(dir, folder, { user = null } = {}) {
  const file = path.join(dir, '.claude.json');
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const folders = [];
  for (const name of [folder, (() => { try { return fs.realpathSync(folder); } catch { return null; } })()]) {
    if (typeof name === 'string' && path.isAbsolute(name) && !folders.includes(name)) folders.push(name);
  }
  if (!folders.length) return false;
  const projects = data.projects && typeof data.projects === 'object' && !Array.isArray(data.projects) ? data.projects : {};
  let changed = false;
  for (const name of folders) {
    const entry = projects[name] && typeof projects[name] === 'object' ? projects[name] : {};
    if (EXTERNAL_KEYS.every(key => entry[key] === true)) continue;
    for (const key of EXTERNAL_KEYS) entry[key] = true;
    projects[name] = entry;
    changed = true;
  }
  if (!changed) return false;
  data.projects = projects;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    if (user && Number.isInteger(user.uid)) { try { fs.chownSync(tmp, user.uid, Number.isInteger(user.gid) ? user.gid : -1); } catch { /* not root */ } }
    fs.renameSync(tmp, file);
  } catch { try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ } return false; }
  return true;
}

// The person's own `~/.claude/CLAUDE.md` is not a file of T-Agent's sessions ("Instruction files of the person" in docs/design/agent-homes.md). Claude Code also reads a
// `.claude/CLAUDE.md` in every folder above the one it runs in, so a session anywhere under the person's home folder loads `~/.claude/CLAUDE.md` as a project file whatever
// CLAUDE_CONFIG_DIR says (found 2026-12-04: it made Claude ask about its import of the shared rules in every new folder). A session of the managed home therefore excludes
// that file (`claudeMdExcludes` of the settings added to the command line) and has its own copy in `<home>/CLAUDE.md`, made once by `seedClaudeMd`.
// -> the absolute paths to exclude, [] when the home is the person's own (an operator's CLAUDE_CONFIG_DIR may be the ~/.claude itself).
function legacyInstructionExcludes(dir, { legacy }) {
  if (!legacy || path.resolve(legacy) === path.resolve(dir)) return [];
  const file = path.join(path.resolve(legacy), 'CLAUDE.md');
  return fs.existsSync(file) ? [file] : []; // no file, nothing to exclude (the next session start looks again)
}

// `<legacy>/CLAUDE.md` copied once into `<dir>/CLAUDE.md` (never over an existing file), with its import of the shared rules pointed at the managed copy
// (the line services/shared-rules.js writes: `@<dir>/shared/CLAUDE.shared.md`). The marker makes it happen once, so a file the person changes or removes later is left alone.
const MD_SEED_MARKER = '.t-agent-seeded-claude-md';
const SEED_MD_MAX = 256 * 1024;
function seedClaudeMd(dir, { legacy }) {
  const marker = path.join(dir, MD_SEED_MARKER);
  if (!legacy || path.resolve(legacy) === path.resolve(dir) || fs.existsSync(marker)) return { seeded: false };
  let copied = false;
  try {
    const from = path.join(legacy, 'CLAUDE.md');
    const to = path.join(dir, 'CLAUDE.md');
    const st = fs.lstatSync(from);
    if (st.isFile() && st.size <= SEED_MD_MAX && !fs.existsSync(to)) {
      const managedImport = `@${path.join(dir, 'shared', 'CLAUDE.shared.md')}`;
      const text = fs.readFileSync(from, 'utf8').split(/\r?\n/).map(line => (/^@(~\/\.claude|.*\/\.claude)\/shared\/CLAUDE\.shared\.md\s*$/.test(line.trim()) ? managedImport : line)).join('\n');
      const tmp = `${to}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text, { mode: 0o644 });
      fs.renameSync(tmp, to);
      copied = true;
    }
  } catch { /* the person has no CLAUDE.md */ }
  fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), copied }) + '\n', { mode: 0o600 });
  return { seeded: true, copied };
}

module.exports = { legacyInstructionExcludes, seedClaudeMd, MD_SEED_MARKER, approveExternalIncludes, SEED_MARKER, SEED_SETTINGS_KEYS, seedClaudeHome, CLAUDE_ENV, claudeHome, legacyClaudeHome, withoutClaudeEnv, prepareClaudeHome };
