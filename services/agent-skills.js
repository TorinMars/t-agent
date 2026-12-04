'use strict';
// The agent skills that come with T-Agent (see "Agent skills" in docs/design/attention-cli-and-listener.md): one SKILL.md each under rules/skills/<name>/, the same file for Claude Code.
// This module installs them on the machine that runs this server, for the user who runs the agents (the terminal user when the service runs
// as root and drops privileges, like the listener install in services/attention-plugins.js):
//   <claude>/skills/<name>/SKILL.md   <claude> = the managed Claude home (lib/claude-home.js: an absolute $CLAUDE_CONFIG_DIR, else
//                                     <home>/.config/t-agent/claude; "The Claude home of a session" in docs/design/agent-homes.md)
// The skills:
//   t-attention  report work to T-Attention. Per machine: `${TA_ATTENTION_CLI:-t-attention}` becomes `${TA_ATTENTION_CLI:-<checkout>/scripts/t-attention.js}`.
//   tcli         manage files in the OSS bucket of "Image and file upload". Per machine: `${TA_TCLI:+node} "${TA_TCLI:-tcli}"` becomes
//                `node "${TA_TCLI:-<checkout>/scripts/tcli.js}"`.
// Both commands also work outside a T-Agent terminal that way, where the variable is not set (routes/terminal.js sets it in every T-Agent shell).
// A skill folder that the rules and skills sync owns (it carries .t-agent-sync.json, services/rule-sync.js) is never overwritten: it is reported, and so
// is a symlinked folder or a file at that name. These skills are never shared by the sync (SKILL_NAMES); a receiver replaces a copy it received before
// with this install (see "T-Agent's own skills" in docs/design/rules-and-skills-sync.md)..
// Automatic update: an installed skill is replaced by the new rendering when T-Agent's copy changes (autoUpdate, once at server start). The installer records the hash
// of every text it writes (STATE_KEY); a copy whose hash differs from the record was edited by hand and is kept (`modified`). See "Automatic update" in
// docs/design/attention-cli-and-listener.md.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveTerminalUser, terminalEnvFor } = require('../lib/terminal-user');
const { claudeHome } = require('../lib/claude-home');

const ROOT = path.resolve(__dirname, '..');
// The marker file of the rules and skills sync (services/rule-sync.js MARKER), named here so that loading this module never loads the sync.
const SYNC_MARKER = '.t-agent-sync.json';
const AGENTS = Object.freeze(['claude']);
// What the installer wrote, per agent and skill: { <agent>: { <skill>: { hash, at, auto } } } (device scope: it describes files of this machine).
const STATE_KEY = 'agent_skills_v1';
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
// The T-Agent version that wrote a copy, kept in its record so the page can say which version is installed (null when VERSION.json cannot be read).
function appVersion() {
  try { const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'VERSION.json'), 'utf8')).app_version; return typeof version === 'string' ? version : null; } catch { return null; }
}

// The record store: memory by default (tests, and creating the installer opens no database); the shared installer uses the database.
function memoryStore() {
  let value = {};
  return { read: () => value, write: next => { value = next; } };
}
function databaseStore() {
  const db = () => require('../db');
  return {
    read() {
      const row = db().prepare('SELECT value FROM system_state WHERE key = ?').get(STATE_KEY);
      try { const value = row ? JSON.parse(row.value) : {}; return value && typeof value === 'object' ? value : {}; } catch { return {}; }
    },
    write(next) {
      db().prepare(`INSERT INTO system_state (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(STATE_KEY, JSON.stringify(next));
    },
  };
}

class AgentSkillError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'AgentSkillError'; this.code = code; this.statusCode = statusCode; }
}

const isMissing = error => error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
function lstatOrNull(file) {
  try { return fs.lstatSync(file); } catch (error) { if (isMissing(error)) return null; throw error; }
}
function readTextOrNull(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (error) { if (isMissing(error) || error.code === 'EISDIR') return null; throw error; }
}

// A path that can stand inside "..." in a POSIX shell without changing meaning: no quote, no expansion, no `}` that would end ${...}.
const SHELL_SAFE = /^[^"$`\\}\n\r\0]+$/;
const safePath = cliPath => Boolean(cliPath) && SHELL_SAFE.test(cliPath);

// The command as each skill writes it (`token`), and what the installer puts in its place for a CLI at `cliPath` (`replace`). A CLI path that cannot be
// written safely leaves the token as it is: the variable inside a T-Agent terminal, else the command on PATH.
const ATTENTION_TOKEN = '${TA_ATTENTION_CLI:-t-attention}';
// With TA_TCLI set this runs `node "$TA_TCLI"` (the script need not be executable); without it, `tcli` from PATH. The installed copy always runs node.
const TCLI_TOKEN = '${TA_TCLI:+node} "${TA_TCLI:-tcli}"';
const SKILLS = Object.freeze([
  Object.freeze({
    name: 't-attention',
    description: 'Teaches Claude Code to register its work and its sub-agents in T-Attention, to ask you when it needs you, and to wait for your confirmation of finished work.',
    sourceFile: path.join(ROOT, 'rules', 'skills', 't-attention', 'SKILL.md'),
    cliPath: path.join(ROOT, 'scripts', 't-attention.js'),
    token: ATTENTION_TOKEN,
    replace: cliPath => `\${TA_ATTENTION_CLI:-${cliPath}}`,
  }),
  Object.freeze({
    name: 'tcli',
    description: 'Teaches Claude Code to list, upload, download, copy, move and delete files in the bucket of "Image and file upload" with the tcli command.',
    sourceFile: path.join(ROOT, 'rules', 'skills', 'tcli', 'SKILL.md'),
    cliPath: path.join(ROOT, 'scripts', 'tcli.js'),
    token: TCLI_TOKEN,
    replace: cliPath => `node "\${TA_TCLI:-${cliPath}}"`,
  }),
  Object.freeze({
    name: 'browser',
    description: 'Teaches Claude Code to drive the user’s browser with tcli browser, learn how a site works, and build up a reusable site entry with tcli site (the site capability library).',
    sourceFile: path.join(ROOT, 'rules', 'skills', 'browser', 'SKILL.md'),
    cliPath: path.join(ROOT, 'scripts', 'tcli.js'),
    token: TCLI_TOKEN,
    replace: cliPath => `node "\${TA_TCLI:-${cliPath}}"`,
  }),
]);
const SKILL_NAMES = Object.freeze(SKILLS.map(skill => skill.name));
const findSkill = name => SKILLS.find(skill => skill.name === name) || null;

// The skill text for this machine.
function renderSkill(name, source, cliPath) {
  const skill = findSkill(name);
  if (!skill || !safePath(cliPath)) return source;
  return source.split(skill.token).join(skill.replace(cliPath));
}

// The agent config folders of the user who runs the agents: { claude, user }. Claude's is the managed home the sessions run on, so the
// person's own ~/.claude keeps only what it had.
function agentDirs({ env = process.env, homedir = os.homedir, terminalUser = () => resolveTerminalUser({ env }) } = {}) {
  let user = null;
  try { user = terminalUser().user || null; } catch { user = null; }
  const where = user ? { env: terminalEnvFor(user, env), home: user.home } : { env, home: homedir() };
  return {
    claude: claudeHome(where),
    user,
  };
}

// The rules and skills sync's marker in a skill folder, if any: { source } (the name of the service that shared it, when the marker says).
function syncOwner(dir) {
  const stat = lstatOrNull(path.join(dir, SYNC_MARKER));
  if (!stat) return null;
  let source = null;
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, SYNC_MARKER), 'utf8'));
    if (value && value.source && typeof value.source.name === 'string') source = value.source.name;
  } catch { /* an unreadable marker still means the sync owns the folder */ }
  return { source };
}

function chownTo(file, user) {
  if (!user) return;
  try { fs.chownSync(file, user.uid, user.gid); } catch { /* not root */ }
}

// mkdir -p with mode 0755, handing every folder it made to the agents' user.
function makeDirs(dir, user) {
  const missing = [];
  for (let at = dir; !lstatOrNull(at); at = path.dirname(at)) {
    missing.unshift(at);
    if (path.dirname(at) === at) break;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  for (const made of missing) { try { fs.chmodSync(made, 0o755); } catch { /* kept */ } chownTo(made, user); }
}

// Write to a temporary file next to the target, then rename it over the target: a reader sees the old or the new content, never half of it.
function writeAtomic(file, data, user) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temp, data, { mode: 0o644, flag: 'wx' });
    fs.chmodSync(temp, 0o644);
    chownTo(temp, user);
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* nothing was written */ }
    throw error;
  }
}

// options: env, homedir, terminalUser() -> { user }, dataDir (the server's data folder; default lib/data-home.js), now() -> Date, and
// skills: { <name>: { sourceFile, cliPath } } to read another source file or write another CLI path for a skill (tests), store: { read(), write(value) } for the
// records of what was written, log: { info, warn }.
function createAgentSkills({ env = process.env, homedir = os.homedir, terminalUser = () => resolveTerminalUser({ env }), dataDir = null, skills = {}, now = () => new Date(), store = memoryStore(), log = console } = {}) {
  const dirs = () => agentDirs({ env, homedir, terminalUser });
  const backupRoot = () => path.join(dataDir || require('../lib/data-home').paths({ env }).root, 'backups');
  const settingsOf = name => {
    const skill = findSkill(name);
    if (!skill) throw new AgentSkillError('AGENT_SKILL_UNKNOWN', `No such agent skill: ${name}`, 404);
    const own = (skills && skills[name]) || {};
    return { ...skill, sourceFile: own.sourceFile || skill.sourceFile, cliPath: own.cliPath === undefined ? skill.cliPath : own.cliPath };
  };

  function wanted(name) {
    const skill = settingsOf(name);
    const source = readTextOrNull(skill.sourceFile);
    if (source === null) throw new AgentSkillError('AGENT_SKILL_SOURCE_MISSING', `The skill file of this install is missing: ${skill.sourceFile}`, 500);
    return renderSkill(name, source, skill.cliPath);
  }

  const recordOf = (agent, name) => {
    const all = store.read();
    const record = all[agent] && all[agent][name];
    return record && typeof record.hash === 'string' ? record : null;
  };
  const writeRecord = (agent, name, text, auto) => {
    const all = store.read();
    // Only the records of the agents we install for are kept (an older record of another agent is dropped with this write).
    const kept = Object.fromEntries(Object.entries(all).filter(([key]) => AGENTS.includes(key)));
    store.write({ ...kept, [agent]: { ...(all[agent] || {}), [name]: { hash: sha(text), at: now().toISOString(), auto, version: appVersion() } } });
  };
  const dropRecord = (agent, name) => {
    const all = store.read();
    if (!all[agent] || !all[agent][name]) return;
    const { [name]: gone, ...rest } = all[agent]; // eslint-disable-line no-unused-vars
    store.write({ ...all, [agent]: rest });
  };
  // inspect() adds the text and the record for the callers inside this module; the answers leave them out.
  const publicState = ({ text, record, ...state }) => state; // eslint-disable-line no-unused-vars

  // One agent's install state. conflict: 'rule-sync' (the sync owns the folder), 'symlink' (the folder is a link), 'not-a-directory'.
  function inspect(root, name, content, agent = null) {
    const dir = path.join(root, 'skills', name);
    const file = path.join(dir, 'SKILL.md');
    const stat = lstatOrNull(dir);
    const state = { installed: false, path: file, current: false, conflict: null, modified: false, auto_updated_at: null, version: null };
    if (!stat) return state;
    if (stat.isSymbolicLink()) state.conflict = 'symlink';
    else if (!stat.isDirectory()) return { ...state, conflict: 'not-a-directory' };
    const text = readTextOrNull(file);
    state.installed = text !== null;
    state.current = text !== null && text === content;
    state.text = text;
    if (agent) {
      const record = recordOf(agent, name);
      state.record = record;
      // Edited by hand: there is a record of what was written, and the text now is neither that nor the new rendering.
      state.modified = Boolean(record && text !== null && !state.current && sha(text) !== record.hash);
      state.auto_updated_at = record && record.auto && text !== null && sha(text) === record.hash ? record.at : null;
      // The T-Agent version that wrote this copy, when the record says (an older record does not).
      state.version = record && text !== null && sha(text) === record.hash && typeof record.version === 'string' ? record.version : null;
    }
    if (!state.conflict) {
      const owner = syncOwner(dir);
      if (owner) { state.conflict = 'rule-sync'; state.sync_source = owner.source; }
    }
    return state;
  }

  // One skill: { name, description, claude, cli: { path, found } }.
  function skillStatus(name, where = dirs()) {
    const skill = settingsOf(name);
    const content = wanted(name);
    const out = { name, description: skill.description };
    for (const agent of AGENTS) out[agent] = publicState(inspect(where[agent], name, content, agent));
    out.cli = { path: skill.cliPath, found: Boolean(skill.cliPath && lstatOrNull(skill.cliPath)) };
    return out;
  }

  // Every skill: { skills: [...], user }. A skill whose source file is missing (a broken install) is listed with
  // `error` (the message) and never current, so the others can still be installed.
  function broken(name, where, error) {
    const skill = settingsOf(name);
    const out = { name, description: skill.description, error: error.message };
    for (const agent of AGENTS) out[agent] = publicState(inspect(where[agent], name, null, agent));
    out.cli = { path: skill.cliPath, found: Boolean(skill.cliPath && lstatOrNull(skill.cliPath)) };
    return out;
  }
  function list() {
    const where = dirs();
    const one = name => {
      try { return skillStatus(name, where); } catch (error) { if (error instanceof AgentSkillError) return broken(name, where, error); throw error; }
    };
    return { skills: SKILL_NAMES.map(one), user: where.user ? where.user.name : null };
  }

  // Writes one skill's SKILL.md. Per agent: action 'installed' | 'updated' | 'unchanged' | 'refused' (with conflict). Other files stay.
  function installSkill(name) {
    const content = wanted(name);
    const where = dirs();
    const results = {};
    for (const agent of AGENTS) {
      const before = inspect(where[agent], name, content, agent);
      if (before.conflict) { results[agent] = { action: 'refused', path: before.path, conflict: before.conflict, sync_source: before.sync_source || null }; continue; }
      if (before.current) {
        // Already the new text: keep the record in step, so a later automatic update knows this copy is unmodified.
        if (!before.record || before.record.hash !== sha(content)) writeRecord(agent, name, content, false);
        results[agent] = { action: 'unchanged', path: before.path };
        continue;
      }
      makeDirs(path.dirname(before.path), where.user);
      writeAtomic(before.path, content, where.user);
      writeRecord(agent, name, content, false); // also the manual Update of a hand-edited copy: it is replaced and recorded
      results[agent] = { action: before.installed ? 'updated' : 'installed', path: before.path };
    }
    return { ok: AGENTS.every(agent => results[agent].action !== 'refused'), name, results };
  }
  const install = name => ({ ...installSkill(name), status: list() });

  // Did this install write `text`? The installer puts the path of this install's command into every copy (`replace`), so a copy that holds exactly that
  // was rendered here. A copy with another path, with the bare token, or a command path that cannot be written safely proves nothing: false.
  function writtenByThisInstall(name, text) {
    const skill = settingsOf(name);
    return typeof text === 'string' && safePath(skill.cliPath) && text.includes(skill.replace(skill.cliPath));
  }

  // The automatic update (once at server start): per skill and agent, only a copy that is already installed is touched.
  //   unmodified (its hash is the recorded one)  -> replaced by the new rendering, recorded as automatic
  //   hand-edited (another hash than the record)  -> kept; the status says `modified`
  //   no record, and the copy names this install's command (installed by this install before the records existed)
  //                                               -> the old file is copied to <data folder>/backups/skills-<UTC time>/<agent>/<name>/SKILL.md, then replaced
  //   no record, any other copy                   -> kept: it was written by another install (another checkout on this machine, a server started from
  //                                                  a development copy or by a test with an empty database) or by hand, so it is not this install's to
  //                                                  replace. Before 2026-12-02 every copy without a record was replaced, and a test server took over the
  //                                                  person's installed skills, with the development checkout's command in them.
  // Folders owned by the sync, symlinks and files at that name are never written. One log line per skill updated; a failure is one line and never thrown.
  function autoUpdate({ names = SKILL_NAMES } = {}) {
    const updated = [];
    let where;
    try { where = dirs(); } catch (error) { log.warn(`[agent-skills] automatic update skipped: ${error.message}`); return { updated, backup: null }; }
    const stamp = now().toISOString().replace(/[:.]/g, '-');
    let backup = null;
    for (const name of names) {
      let content;
      try { content = wanted(name); } catch (error) { log.warn(`[agent-skills] automatic update of ${name} skipped: ${error.message}`); continue; }
      for (const agent of AGENTS) {
        try {
          const state = inspect(where[agent], name, content, agent);
          if (state.conflict || !state.installed) continue;
          if (state.current) {
            if (!state.record || state.record.hash !== sha(content)) writeRecord(agent, name, content, false);
            continue;
          }
          if (state.modified) continue;
          if (!state.record && !writtenByThisInstall(name, state.text)) continue;
          if (!state.record) {
            if (!backup) { backup = path.join(backupRoot(), `skills-${stamp}`); for (let n = 2; lstatOrNull(backup); n += 1) backup = path.join(backupRoot(), `skills-${stamp}-${n}`); }
            const to = path.join(backup, agent, name, 'SKILL.md');
            fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
            fs.writeFileSync(to, state.text, { mode: 0o600 });
          }
          writeAtomic(state.path, content, where.user);
          writeRecord(agent, name, content, true);
          updated.push({ name, agent, from: sha(state.text).slice(0, 8), to: sha(content).slice(0, 8) });
          log.info(`[agent-skills] updated ${name} for ${agent}: ${sha(state.text).slice(0, 8)} -> ${sha(content).slice(0, 8)}`);
        } catch (error) {
          log.warn(`[agent-skills] automatic update of ${name} for ${agent} failed: ${error.message}`);
        }
      }
    }
    return { updated, backup };
  }

  // The skill the person turned on for every device ("Skills on every device" in docs/design/agent-skills-everywhere.md): installed when it is missing, brought up
  // to date when it is older, with the rules of the automatic update (a copy edited by hand, or written by another install, is kept). Per agent:
  // action 'installed' | 'updated' | 'unchanged' | 'refused' (with conflict) | 'kept' (an older copy that is not this install's to replace; `modified`: edited by hand).
  function ensureSkill(name) {
    const content = wanted(name);
    const where = dirs();
    const results = {};
    for (const agent of AGENTS) {
      const before = inspect(where[agent], name, content, agent);
      if (before.conflict) results[agent] = { action: 'refused', path: before.path, conflict: before.conflict, sync_source: before.sync_source || null };
      else if (!before.installed) results[agent] = installSkill(name).results[agent];
      else if (before.current) {
        if (!before.record || before.record.hash !== sha(content)) writeRecord(agent, name, content, false);
        results[agent] = { action: 'unchanged', path: before.path };
      } else {
        // The automatic update decides: it replaces an unmodified copy of this install and keeps any other (it logs and never throws).
        autoUpdate({ names: [name] });
        const after = inspect(where[agent], name, content, agent);
        if (after.current) results[agent] = { action: 'updated', path: before.path };
        else results[agent] = { action: 'kept', path: before.path, modified: before.modified };
      }
    }
    return { ok: AGENTS.every(agent => results[agent].action !== 'refused' && results[agent].action !== 'kept'), name, results };
  }

  // The skill the person turned off for every device: removed only when T-Agent wrote it and nobody changed it since: a copy whose hash is the recorded
  // one, or whose text is exactly this install's rendering. A copy edited by hand, one the rules and skills sync owns, a symlink or a file
  // at that name is never removed. Only SKILL.md and, when it is then empty, the folder go; other files in the folder stay.
  // Per agent: action 'removed' | 'absent' | 'refused' (with conflict) | 'kept' (not T-Agent's to remove; `modified`).
  function removeSkill(name) {
    settingsOf(name);
    let content = null;
    try { content = wanted(name); } catch (error) { if (!(error instanceof AgentSkillError)) throw error; }
    const where = dirs();
    const results = {};
    for (const agent of AGENTS) {
      const state = inspect(where[agent], name, content, agent);
      if (state.conflict) { results[agent] = { action: 'refused', path: state.path, conflict: state.conflict, sync_source: state.sync_source || null }; continue; }
      if (!state.installed) { results[agent] = { action: 'absent', path: state.path }; continue; }
      const recorded = Boolean(state.record && sha(state.text) === state.record.hash) || (content !== null && state.text === content);
      if (!recorded) { results[agent] = { action: 'kept', path: state.path, modified: Boolean(state.record) }; continue; }
      fs.rmSync(state.path, { force: true });
      try { fs.rmdirSync(path.dirname(state.path)); } catch { /* other files stay in the folder */ }
      dropRecord(agent, name);
      results[agent] = { action: 'removed', path: state.path };
    }
    return { ok: AGENTS.every(agent => results[agent].action !== 'refused' && results[agent].action !== 'kept'), name, results };
  }

  return { list, skillStatus, install, installSkill, ensureSkill, removeSkill, autoUpdate };
}

let shared = null;
function getAgentSkills() {
  if (!shared) shared = createAgentSkills({ store: databaseStore() });
  return shared;
}

module.exports = {
  createAgentSkills, getAgentSkills, renderSkill, agentDirs, AgentSkillError, SKILLS, SKILL_NAMES, STATE_KEY, ATTENTION_TOKEN, TCLI_TOKEN, SYNC_MARKER, AGENTS,
};
