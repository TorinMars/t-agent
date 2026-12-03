// The agent skills installer (services/agent-skills.js, routes/agent-skills.js) with both bundled skills, t-attention and tcli, and the text of
// rules/skills/tcli/SKILL.md. The first t-attention installer (services/attention-skill.js) has its own tests in test/attention-skill.test.js. Every
// folder is a throwaway one: HOME, CLAUDE_CONFIG_DIR, CODEX_HOME and the data folder are made per test; the real ~/.claude, ~/.codex and ~/.tagent
// are never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const express = require('express');
const skills = require('../services/agent-skills');
const { createAgentSkillsRouter } = require('../routes/agent-skills');
const { createAttentionSkillRouter } = require('../routes/attention-skill');
const attentionSkill = require('../services/attention-skill');

const TCLI = skills.SKILLS.find(skill => skill.name === 'tcli');
const ATTENTION = skills.SKILLS.find(skill => skill.name === 't-attention');
const TCLI_SOURCE = fs.readFileSync(TCLI.sourceFile, 'utf8');
const temps = [];
test.after(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });

function sandbox({ claudeEnv = false, codexEnv = false, tcliSource = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-agent-skills-'));
  temps.push(root);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const env = { HOME: home };
  if (claudeEnv) env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config');
  if (codexEnv) env.CODEX_HOME = path.join(root, 'codex-home');
  // Claude's is the managed home of the sessions (lib/claude-home.js) when the service names no CLAUDE_CONFIG_DIR.
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.config', 't-agent', 'claude');
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  const dataDir = path.join(root, 'data');
  const own = { 't-attention': { cliPath: '/opt/t agent/scripts/t-attention.js' }, tcli: { cliPath: '/opt/t agent/scripts/tcli.js' }, browser: { cliPath: '/opt/t agent/scripts/tcli.js' } };
  if (tcliSource !== null) { own.tcli.sourceFile = path.join(root, 'tcli.source.md'); fs.writeFileSync(own.tcli.sourceFile, tcliSource); }
  const service = skills.createAgentSkills({ env, homedir: () => home, terminalUser: () => ({ user: null }), dataDir, skills: own, now: () => new Date('2026-11-12T10:20:30.456Z') });
  return { root, home, env, claude, codex, dataDir, own, service, file: (dir, name) => path.join(dir, 'skills', name, 'SKILL.md') };
}

test('the list has both skills in order, each with a description and the state for both agents', () => {
  const box = sandbox();
  const view = box.service.list();
  assert.deepEqual(Object.keys(view).sort(), ['old_task_tracker', 'skills', 'user']);
  assert.deepEqual(view.skills.map(skill => skill.name), ['t-attention', 'tcli', 'browser']);
  for (const skill of view.skills) {
    assert.ok(skill.description.length > 40 && !skill.description.includes('\n'), `${skill.name}: one line`);
    assert.deepEqual(skill.claude, { installed: false, path: box.file(box.claude, skill.name), current: false, conflict: null, modified: false, auto_updated_at: null });
    assert.deepEqual(skill.codex, { installed: false, path: box.file(box.codex, skill.name), current: false, conflict: null, modified: false, auto_updated_at: null });
    assert.equal(skill.cli.path, box.own[skill.name].cliPath);
  }
  assert.deepEqual(view.old_task_tracker, { claude: false, codex: false });
  assert.equal(view.user, null);
});

test('install writes each skill for Claude and Codex with this machine\'s CLI path, and is idempotent', () => {
  const box = sandbox();
  const tcli = box.service.install('tcli');
  assert.equal(tcli.ok, true);
  assert.equal(tcli.name, 'tcli');
  assert.deepEqual([tcli.results.claude.action, tcli.results.codex.action], ['installed', 'installed']);
  const written = fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8');
  assert.equal(written, fs.readFileSync(box.file(box.codex, 'tcli'), 'utf8'), 'identical for both agents');
  assert.ok(written.includes('node "${TA_TCLI:-/opt/t agent/scripts/tcli.js}" oss ls'), 'node runs the script of this install, or $TA_TCLI');
  assert.ok(!written.includes(skills.TCLI_TOKEN), 'no plain fallback is left');
  assert.ok(!written.includes('${TA_TCLI:+node}'));
  assert.equal(written, skills.renderSkill('tcli', TCLI_SOURCE, '/opt/t agent/scripts/tcli.js'));
  assert.equal(fs.statSync(path.dirname(box.file(box.claude, 'tcli'))).mode & 0o777, 0o755);
  assert.equal(fs.statSync(box.file(box.codex, 'tcli')).mode & 0o777, 0o644);
  // Installing one skill leaves the other alone.
  const after = tcli.status.skills;
  assert.equal(after.find(skill => skill.name === 'tcli').claude.current, true);
  assert.equal(after.find(skill => skill.name === 't-attention').claude.installed, false);

  const attention = box.service.install('t-attention');
  assert.deepEqual([attention.results.claude.action, attention.results.codex.action], ['installed', 'installed']);
  assert.ok(fs.readFileSync(box.file(box.codex, 't-attention'), 'utf8').includes('"${TA_ATTENTION_CLI:-/opt/t agent/scripts/t-attention.js}"'));
  const browser = box.service.install('browser');
  assert.deepEqual([browser.results.claude.action, browser.results.codex.action], ['installed', 'installed']);
  assert.ok(browser.status.skills.every(skill => skill.claude.current && skill.codex.current));

  const again = box.service.install('tcli');
  assert.deepEqual([again.results.claude.action, again.results.codex.action], ['unchanged', 'unchanged']);
  assert.deepEqual(fs.readdirSync(path.dirname(box.file(box.claude, 'tcli'))), ['SKILL.md'], 'no temporary file is left');
});

test('a changed source is reported as not current and updated; other files in the folder stay', () => {
  const box = sandbox({ tcliSource: TCLI_SOURCE });
  box.service.install('tcli');
  const dir = path.dirname(box.file(box.claude, 'tcli'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
  fs.writeFileSync(box.own.tcli.sourceFile, `${TCLI_SOURCE}\nOne more line.\n`);
  const state = box.service.list().skills.find(skill => skill.name === 'tcli');
  assert.equal(state.claude.installed, true);
  assert.equal(state.claude.current, false);
  const result = box.service.install('tcli');
  assert.deepEqual([result.results.claude.action, result.results.codex.action], ['updated', 'updated']);
  assert.ok(fs.readFileSync(box.file(box.codex, 'tcli'), 'utf8').endsWith('One more line.\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'mine');
});

test('CLAUDE_CONFIG_DIR and CODEX_HOME are respected; the terminal user decides where the skills go', () => {
  const box = sandbox({ claudeEnv: true, codexEnv: true });
  box.service.install('tcli');
  assert.ok(fs.existsSync(path.join(box.root, 'claude-config', 'skills', 'tcli', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(box.root, 'codex-home', 'skills', 'tcli', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(box.home, '.claude')) && !fs.existsSync(path.join(box.home, '.codex')));

  const userHome = path.join(box.root, 'dev-home');
  fs.mkdirSync(userHome);
  const service = skills.createAgentSkills({ env: { HOME: box.home }, homedir: () => box.home, terminalUser: () => ({ user: { name: 'dev', home: userHome, uid: process.getuid(), gid: process.getgid() } }), dataDir: box.dataDir });
  const result = service.install('tcli');
  assert.equal(result.status.user, 'dev');
  assert.equal(result.results.codex.path, path.join(userHome, '.codex', 'skills', 'tcli', 'SKILL.md'));
  assert.equal(result.results.claude.path, path.join(userHome, '.config', 't-agent', 'claude', 'skills', 'tcli', 'SKILL.md'), 'the managed home of the shell user');
  assert.ok(fs.existsSync(path.join(userHome, '.config', 't-agent', 'claude', 'skills', 'tcli', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(userHome, '.claude')));
});

test('without CLAUDE_CONFIG_DIR the skills go to the managed home, never to <home>/.claude', () => {
  const box = sandbox();
  assert.deepEqual(skills.agentDirs({ env: {}, homedir: () => box.home, terminalUser: () => ({ user: null }) }).claude, path.join(box.home, '.config', 't-agent', 'claude'));
  const result = box.service.install('tcli');
  assert.equal(result.results.claude.path, path.join(box.home, '.config', 't-agent', 'claude', 'skills', 'tcli', 'SKILL.md'));
  assert.ok(fs.existsSync(path.join(box.home, '.config', 't-agent', 'claude', 'skills', 'tcli', 'SKILL.md')));
  assert.equal(fs.existsSync(path.join(box.home, '.claude')), false, 'the person\'s own Claude is not written');
});

test('render: the tcli command runs node on this install\'s script; an unsafe path keeps the plain fallback', () => {
  const text = `run ${skills.TCLI_TOKEN} oss ls`;
  assert.equal(skills.renderSkill('tcli', text, '/a/b/tcli.js'), 'run node "${TA_TCLI:-/a/b/tcli.js}" oss ls');
  for (const bad of ['/a/"b"/t.js', '/a/$HOME/t.js', '/a/`x`/t.js', '/a/}/t.js', '/a\\b/t.js', '/a/\nb', '', null]) assert.equal(skills.renderSkill('tcli', text, bad), text, String(bad));
  assert.equal(skills.renderSkill('nope', text, '/a/b/tcli.js'), text, 'an unknown skill is left as it is');
  assert.equal(skills.renderSkill('t-attention', `x ${skills.TCLI_TOKEN}`, '/a/t.js'), `x ${skills.TCLI_TOKEN}`, 'each skill replaces only its own command');
});

test('the shell form works: with TA_TCLI it runs node on that script, without it the command on PATH, and the installed form runs node on its path', () => {
  const box = sandbox();
  const script = path.join(box.root, 'fake-tcli.js');
  fs.writeFileSync(script, 'console.log("ran " + process.argv.slice(2).join(" "));\n', { mode: 0o644 }); // not executable on purpose
  const bin = path.join(box.root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'tcli'), '#!/bin/sh\necho "path $*"\n', { mode: 0o755 });
  const nodeDir = path.dirname(process.execPath);
  const run = (line, extra) => execFileSync('/bin/sh', ['-c', line], { env: { PATH: `${bin}:${nodeDir}:/usr/bin:/bin`, ...extra }, encoding: 'utf8' }).trim();
  assert.equal(run(`${skills.TCLI_TOKEN} oss ls`, { TA_TCLI: script }), 'ran oss ls');
  assert.equal(run(`${skills.TCLI_TOKEN} oss ls`, {}), 'path oss ls');
  const installed = skills.renderSkill('tcli', `${skills.TCLI_TOKEN} oss ls`, script);
  assert.equal(run(installed, {}), 'ran oss ls');
  assert.equal(run(installed, { TA_TCLI: script }), 'ran oss ls');
});

test('refusals: a folder owned by the rules and skills sync, a symlinked folder or a file at its place is never written', () => {
  const box = sandbox();
  const synced = path.dirname(box.file(box.claude, 'tcli'));
  fs.mkdirSync(synced, { recursive: true });
  fs.writeFileSync(path.join(synced, 'SKILL.md'), 'synced copy');
  fs.writeFileSync(path.join(synced, skills.SYNC_MARKER), JSON.stringify({ source: { name: 'Studio' } }));
  fs.mkdirSync(path.join(box.codex, 'skills'), { recursive: true });
  const elsewhere = path.join(box.root, 'dotfiles', 'tcli');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), 'linked');
  fs.symlinkSync(elsewhere, path.join(box.codex, 'skills', 'tcli'));
  const state = box.service.list().skills.find(skill => skill.name === 'tcli');
  assert.equal(state.claude.conflict, 'rule-sync');
  assert.equal(state.claude.sync_source, 'Studio');
  assert.equal(state.codex.conflict, 'symlink');
  const result = box.service.install('tcli');
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.claude, { action: 'refused', path: box.file(box.claude, 'tcli'), conflict: 'rule-sync', sync_source: 'Studio' });
  assert.equal(result.results.codex.conflict, 'symlink');
  assert.equal(fs.readFileSync(path.join(synced, 'SKILL.md'), 'utf8'), 'synced copy');
  assert.equal(fs.readFileSync(path.join(elsewhere, 'SKILL.md'), 'utf8'), 'linked');
  // The other skill is not affected.
  assert.equal(box.service.install('t-attention').ok, true);
  fs.rmSync(path.join(box.codex, 'skills', 'tcli'));
  fs.writeFileSync(path.join(box.codex, 'skills', 'tcli'), 'a file');
  assert.equal(box.service.install('tcli').results.codex.conflict, 'not-a-directory');
});

test('an unknown skill is a 404 error, a missing source a 500 one', () => {
  const box = sandbox();
  assert.throws(() => box.service.install('task-tracker'), error => error.code === 'AGENT_SKILL_UNKNOWN' && error.statusCode === 404);
  assert.throws(() => box.service.install('__proto__'), error => error.code === 'AGENT_SKILL_UNKNOWN');
  const broken = skills.createAgentSkills({ env: box.env, homedir: () => box.home, terminalUser: () => ({ user: null }), dataDir: box.dataDir, skills: { tcli: { sourceFile: path.join(box.root, 'nope.md') } } });
  assert.throws(() => broken.install('tcli'), error => error.code === 'AGENT_SKILL_SOURCE_MISSING' && error.statusCode === 500);
  const listed = broken.list().skills;
  assert.match(listed[1].error, /^The skill file of this install is missing: .*nope\.md$/);
  assert.equal(listed[1].claude.current, false);
  assert.equal(listed[0].error, undefined);
  assert.equal(broken.install('t-attention').ok, true, 'the other skill still installs');
});

test('remove-old moves task-tracker into the backups once t-attention is in place', () => {
  const box = sandbox();
  const old = path.join(box.claude, 'skills', 'task-tracker');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'SKILL.md'), 'old');
  assert.deepEqual(box.service.list().old_task_tracker, { claude: true, codex: false });
  box.service.install('tcli');
  assert.deepEqual(box.service.removeOld().skipped.map(item => item.reason), ['not-installed', 'missing'], 'tcli does not count');
  box.service.install('t-attention');
  const result = box.service.removeOld();
  const backup = path.join(box.dataDir, 'backups', 'task-tracker-2026-11-12T10-20-30-456Z');
  assert.deepEqual(result.moved, [{ agent: 'claude', from: old, to: path.join(backup, 'claude', 'task-tracker') }]);
  assert.equal(fs.readFileSync(path.join(backup, 'claude', 'task-tracker', 'SKILL.md'), 'utf8'), 'old');
  assert.deepEqual(result.status.old_task_tracker, { claude: false, codex: false });
  assert.deepEqual(result.status.skills.map(skill => skill.name), ['t-attention', 'tcli', 'browser'], 'the status is the full list');
});

test('the first installer is a view of the same files: what one installs, the other sees', () => {
  const box = sandbox();
  const old = attentionSkill.createAttentionSkill({ env: box.env, homedir: () => box.home, terminalUser: () => ({ user: null }), dataDir: box.dataDir, cliPath: '/opt/t agent/scripts/t-attention.js' });
  box.service.install('t-attention');
  const status = old.status();
  assert.deepEqual(Object.keys(status).sort(), ['claude', 'cli', 'codex', 'old_task_tracker', 'user']);
  assert.equal(status.claude.current, true, 'the same text');
  assert.equal(old.install().results.codex.action, 'unchanged');
  assert.equal(attentionSkill.AttentionSkillError, skills.AgentSkillError);
});

// ---- Routes ----

function listen(app) {
  return new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
}
function request(server, method, url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path: url, headers, agent: false }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => { let json = null; try { json = body ? JSON.parse(body) : null; } catch { json = { text: body }; } resolve({ status: res.statusCode, body: json }); });
    });
    req.on('error', reject);
    req.end();
  });
}

test('routes: the login is needed, writes need same-origin proof; list, install per skill, remove-old, and the old routes as aliases', async () => {
  const box = sandbox();
  let loggedIn = false;
  const requireAuth = (req, res, next) => (loggedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' }));
  const app = express();
  app.use('/api/agent-skills', createAgentSkillsRouter({ getService: () => box.service, requireAuth }));
  const oldService = attentionSkill.createAttentionSkill({ env: box.env, homedir: () => box.home, terminalUser: () => ({ user: null }), dataDir: box.dataDir });
  app.use('/api/attention/skill', createAttentionSkillRouter({ getService: () => oldService, requireAuth }));
  const server = await listen(app);
  const XHR = { 'X-Requested-With': 'XMLHttpRequest' };
  try {
    assert.equal((await request(server, 'GET', '/api/agent-skills')).status, 401);
    assert.equal((await request(server, 'POST', '/api/agent-skills/tcli/install', XHR)).status, 401);
    assert.ok(!fs.existsSync(box.file(box.claude, 'tcli')), 'nothing written without the login');
    loggedIn = true;
    const list = await request(server, 'GET', '/api/agent-skills');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.skills.map(skill => skill.name), ['t-attention', 'tcli', 'browser']);
    assert.equal((await request(server, 'POST', '/api/agent-skills/tcli/install')).body.error, 'CLIENT_ORIGIN_REQUIRED', 'a write without proof');
    assert.equal((await request(server, 'POST', '/api/agent-skills/tcli/install', { ...XHR, Origin: 'https://evil.example' })).status, 403);
    const installed = await request(server, 'POST', '/api/agent-skills/tcli/install', XHR);
    assert.equal(installed.status, 200);
    assert.equal(installed.body.name, 'tcli');
    assert.equal(installed.body.results.claude.action, 'installed');
    assert.ok(fs.existsSync(box.file(box.codex, 'tcli')));
    const unknown = await request(server, 'POST', '/api/agent-skills/nope/install', XHR);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'AGENT_SKILL_UNKNOWN');

    // The old routes: t-attention only, the old shape.
    const old = await request(server, 'GET', '/api/attention/skill');
    assert.deepEqual(Object.keys(old.body).sort(), ['claude', 'cli', 'codex', 'old_task_tracker', 'user']);
    const oldInstall = await request(server, 'POST', '/api/attention/skill/install', XHR);
    assert.equal(oldInstall.body.results.claude.action, 'installed');
    assert.equal(oldInstall.body.status.claude.current, true);
    const fresh = await request(server, 'GET', '/api/agent-skills');
    assert.equal(fresh.body.skills[0].claude.installed, true, 'the new list sees what the old route wrote');

    fs.mkdirSync(path.join(box.codex, 'skills', 'task-tracker'), { recursive: true });
    const moved = await request(server, 'POST', '/api/agent-skills/t-attention/remove-old', XHR);
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.body.moved.map(item => item.agent), ['codex']);
    assert.ok(Array.isArray(moved.body.status.skills));
    fs.mkdirSync(path.join(box.claude, 'skills', 'task-tracker'), { recursive: true });
    const movedOld = await request(server, 'POST', '/api/attention/skill/remove-old', XHR);
    assert.deepEqual(movedOld.body.moved.map(item => item.agent), ['claude']);
    assert.deepEqual(movedOld.body.status.old_task_tracker, { claude: false, codex: false });
    assert.equal((await request(server, 'POST', '/api/agent-skills/tcli/remove-old', XHR)).status, 404, 'remove-old belongs to t-attention');
  } finally { server.close(); }
});

test('server.js mounts the agent skills router, and the old routes before the T-Attention router', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mount = source.indexOf("app.use('/api/agent-skills', require('./routes/agent-skills').createAgentSkillsRouter());");
  const old = source.indexOf("app.use('/api/attention/skill', require('./routes/attention-skill').createAttentionSkillRouter());");
  const attention = source.indexOf("app.use('/api/attention', attentionRoutes.router);");
  const gate = source.indexOf('app.use(createLoginGate(');
  assert.ok(mount > gate && old > gate && old < attention, 'after the login gate; the old routes before the attention router');
});

// ---- The tcli skill text ----

// The commands and flags of the tcli CLI contract (scripts/tcli.js) the skill may use.
const OSS_COMMANDS = new Set(['ls', 'stat', 'get', 'put', 'cp', 'mv', 'rm', 'url']);
const FLAGS = new Set(['recursive', 'all', 'max', 'json', 'force', 'prefix', 'content-type', 'yes', 'expires']);
const SHORT_FLAGS = new Set(['o', 'H', 'X', 'd']);
// `tcli browser` (scripts/tcli-browser.js): its commands, its sub-commands of net and record, and every flag they take.
const BROWSER = require('../scripts/tcli.js').GROUPS.browser;
const BROWSER_COMMANDS = new Set([...Object.keys(BROWSER.commands), 'net', 'record', 'download', 'workflow', 'help']);
const BROWSER_SUBCOMMANDS = { net: new Set(Object.keys(BROWSER.net)), record: new Set(Object.keys(BROWSER.record)), download: new Set(Object.keys(BROWSER.download)), workflow: new Set(Object.keys(BROWSER.workflow)) };
for (const command of [...Object.values(BROWSER.commands), ...Object.values(BROWSER.net), ...Object.values(BROWSER.record), ...Object.values(BROWSER.download), ...Object.values(BROWSER.workflow)]) {
  for (const flag of [...(command.values || []), ...(command.bools || []), ...(command.multi || [])]) FLAGS.add(flag);
}
for (const flag of ['tab', 'browser', 'timeout']) FLAGS.add(flag);
// `tcli notify` (scripts/tcli-notify.js): a message, or `notify status`.
const NOTIFY = require('../scripts/tcli.js').GROUPS.notify;
for (const flag of NOTIFY.values) FLAGS.add(flag);

test('tcli SKILL.md: valid frontmatter, only commands and flags of the CLI contract, short enough', () => {
  // The skill is loaded whole into the agent's context each time it triggers, so its size is a limit ("Help topics and the two skills" in docs/design/tcli.md).
  assert.ok(Buffer.byteLength(TCLI_SOURCE) <= 9 * 1024, `${Buffer.byteLength(TCLI_SOURCE)} bytes`);
  const match = /^---\n([\s\S]*?)\n---\n/.exec(TCLI_SOURCE);
  assert.ok(match, 'frontmatter between --- lines at the top');
  const fields = Object.fromEntries(match[1].split('\n').map(line => { const at = line.indexOf(':'); return [line.slice(0, at).trim(), line.slice(at + 1).trim()]; }));
  assert.deepEqual(Object.keys(fields).sort(), ['description', 'name']);
  assert.equal(fields.name, 'tcli');
  assert.ok(fields.description.length >= 100 && fields.description.length <= 500, `description of ${fields.description.length} characters (Codex takes at most 500)`);
  for (const word of ['OSS', 'upload', 'download', 'link', 'image']) assert.ok(fields.description.includes(word), word);

  // Every command after the CLI token, and every inline `oss <command>` mention.
  const calls = [...TCLI_SOURCE.matchAll(/\$\{TA_TCLI:\+node\} "\$\{TA_TCLI:-tcli\}" ([a-z]+)(?: ([a-z]+))?(?: ([a-z]+))?/g)];
  assert.ok(calls.length >= 10);
  for (const [, group, command, sub] of calls) {
    assert.ok(group === 'oss' || group === 'browser' || group === 'notify' || group === 'help', `group ${group}`);
    if (group === 'notify') assert.ok(command === undefined || command === 'status', `notify ${command}`);
    if (group === 'oss') assert.ok(OSS_COMMANDS.has(command), `oss ${command}`);
    if (group === 'browser') assert.ok(BROWSER_COMMANDS.has(command), `browser ${command}`);
    if (group === 'browser' && BROWSER_SUBCOMMANDS[command]) assert.ok(BROWSER_SUBCOMMANDS[command].has(sub), `browser ${command} ${sub}`);
  }
  const used = new Set([...TCLI_SOURCE.matchAll(/`oss ([a-z]+)/g)].map(found => found[1]));
  assert.deepEqual([...used].filter(name => !OSS_COMMANDS.has(name)), []);
  for (const name of OSS_COMMANDS) assert.ok(used.has(name), `explains oss ${name}`);
  const flags = new Set([...TCLI_SOURCE.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map(found => found[1]));
  assert.deepEqual([...flags].filter(flag => !FLAGS.has(flag)), []);
  const shorts = new Set([...TCLI_SOURCE.matchAll(/(?<=[\s`])-([a-zA-Z])(?=[\s`])/g)].map(found => found[1]));
  assert.deepEqual([...shorts].filter(flag => !SHORT_FLAGS.has(flag)), []);
  // Every rm is confirmed with --yes, and every --expires is inside 60..604800.
  for (const [line] of TCLI_SOURCE.matchAll(/^.*"\$\{TA_TCLI:-tcli\}" oss rm .*$/gm)) assert.ok(line.includes('--yes'), line);
  for (const [, seconds] of TCLI_SOURCE.matchAll(/--expires (\d+)/g)) assert.ok(Number(seconds) >= 60 && Number(seconds) <= 604800, seconds);

  // The installer can put the path in; the safety rules, the error messages and where to send the user are there.
  assert.ok(TCLI_SOURCE.includes(skills.TCLI_TOKEN));
  for (const text of ['OSS_NOT_CONFIGURED', 'OSS_AGENT_ACCESS_OFF', 'Settings → Tasks and files → Image and file upload', 'Let agent sessions manage OSS files (tcli)', 'agent/<YYYY-MM-DD>/', 'Never delete without confirmation', 'Never overwrite without confirmation', 'Never move without confirmation', 'credentials']) {
    assert.ok(TCLI_SOURCE.includes(text), text);
  }
  assert.ok(!/pm2 (?:restart|stop|delete|reload)|systemctl|launchctl/.test(TCLI_SOURCE));
  assert.ok(!/accessKeySecret|ALIBABA_CLOUD|OSS_ACCESS_KEY/i.test(TCLI_SOURCE), 'no hint at where the secret is kept');
  assert.ok(!/[\u4e00-\u9fff]/.test(TCLI_SOURCE), 'English only');
  // The browser part: the tab rule, the redaction rule and where to pair.
  // The notify part: when to use it, no secrets, the user's rules are not worked around, its errors.
  for (const text of ['## Notify the user', 'NOTIFY_NOT_CONFIGURED', 'NOTIFY_AGENT_ACCESS_OFF', 'Never put secrets', 'do not try again', 'Let agent sessions send messages (tcli notify)', 'at most a few messages per task']) {
    assert.ok(TCLI_SOURCE.includes(text), text);
  }
  // The browser part is short: what it is, that the browser skill comes first, and the help command (the rules moved to the browser skill, the detail to `tcli browser help`).
  for (const text of ['## Browser', 'Load the `browser` skill before', '"${TA_TCLI:-tcli}" browser help']) assert.ok(TCLI_SOURCE.includes(text), text);
  assert.ok(!TCLI_SOURCE.includes('TAB_NOT_ALLOWED'), 'the browser rules are in the browser skill');
  for (const word of ['storage', 'Chrome', 'Telegram']) assert.ok(TCLI_SOURCE.slice(0, TCLI_SOURCE.indexOf('\n---\n', 4)).includes(word), `the description names ${word}`);
});

const BROWSER_SKILL = skills.SKILLS.find(skill => skill.name === 'browser');
const BROWSER_SOURCE = fs.readFileSync(BROWSER_SKILL.sourceFile, 'utf8');

test('browser SKILL.md: front matter, short, English only, the rules before the first command, the table of help topics', async () => {
  assert.ok(Buffer.byteLength(BROWSER_SOURCE) <= 8 * 1024, `${Buffer.byteLength(BROWSER_SOURCE)} bytes`);
  assert.ok(!/[\u4e00-\u9fff]/.test(BROWSER_SOURCE), 'English only');
  const match = /^---\n([\s\S]*?)\n---\n/.exec(BROWSER_SOURCE);
  assert.ok(match, 'frontmatter');
  const fields = Object.fromEntries(match[1].split('\n').map(line => { const at = line.indexOf(':'); return [line.slice(0, at).trim(), line.slice(at + 1).trim()]; }));
  assert.deepEqual(Object.keys(fields).sort(), ['description', 'name']);
  assert.equal(fields.name, 'browser');
  assert.ok(fields.description.length >= 100 && fields.description.length <= 500, `${fields.description.length} characters`);
  for (const word of ['browser', 'site entry', 'tcli site']) assert.ok(fields.description.includes(word), word);
  assert.ok(BROWSER_SOURCE.includes(skills.TCLI_TOKEN));
  // The rules that must never be lost.
  for (const text of ['browser status', 'No browser is connected', 'Settings → Tasks and files → Browser extension', 'TAB_NOT_ALLOWED', 'TAB_NOT_SCRIPTABLE', 'TAB_AMBIGUOUS', '"T-Agent"', 'TAB_HANDED_TO_OTHER', 'SITE_NOT_ALLOWED', 'STOPPED_BY_USER', 'Never retry', '<redacted:N>', '--raw', 'Ask before anything that changes something', 'CAPTCHA', 'Never store real secrets', 'SITE_HAS_SECRET', 'snapshot', 'instead of sleeping', '--keep', 'tcli browser help <topic>']) {
    assert.ok(BROWSER_SOURCE.includes(text), text);
  }
  // Every help topic of the command is in the table, and the skill names only commands that exist.
  const { TOPIC_NAMES } = require('../scripts/tcli-browser-help');
  for (const topic of TOPIC_NAMES) assert.match(BROWSER_SOURCE, new RegExp(`^\\| \`${topic}\` \\|`, 'm'), `table row for ${topic}`);
  for (const [, command, sub] of BROWSER_SOURCE.matchAll(/"\$\{TA_TCLI:-tcli\}" browser ([a-z]+)(?: ([a-z]+))?/g)) {
    assert.ok(BROWSER_COMMANDS.has(command), command);
    if (BROWSER_SUBCOMMANDS[command] && sub) assert.ok(BROWSER_SUBCOMMANDS[command].has(sub), `${command} ${sub}`);
  }
  for (const flag of new Set([...BROWSER_SOURCE.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map(found => found[1]))) assert.ok(FLAGS.has(flag), `--${flag}`);
  // The overview names every command of the CLI.
  for (const name of Object.keys(BROWSER.commands)) assert.match(BROWSER_SOURCE, new RegExp(`\`${name}[\`|,]`), `overview names ${name}`);
  for (const name of ['net', 'record', 'download', 'workflow']) assert.ok(BROWSER_SOURCE.includes(`\`${name} `), name);
  // The two skills point to each other.
  assert.ok(TCLI_SOURCE.includes('`browser` skill'));
  assert.ok(BROWSER_SOURCE.includes('tcli browser help'));
  assert.ok(!/pm2 (?:restart|stop|delete|reload)|systemctl|launchctl/.test(BROWSER_SOURCE));
});

test('every bundled skill has a source file whose name matches its folder', () => {
  for (const skill of skills.SKILLS) {
    const source = fs.readFileSync(skill.sourceFile, 'utf8');
    assert.equal(path.basename(path.dirname(skill.sourceFile)), skill.name);
    assert.match(source, new RegExp(`^---\\nname: ${skill.name}\\n`));
    assert.ok(source.includes(skill.token), `${skill.name} uses its command token`);
  }
  assert.equal(ATTENTION.token, attentionSkill.CLI_TOKEN);
});

// ---- Automatic update ("Automatic update" in docs/design/attention-cli-and-listener.md) ----
const sha = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
function autoBox() {
  const box = sandbox({ tcliSource: 'tcli skill v1\n' });
  let value = {};
  const store = { read: () => value, write: next => { value = next; }, peek: () => value };
  const lines = [];
  const log = { info: line => lines.push(['info', line]), warn: line => lines.push(['warn', line]) };
  const make = (extra = {}) => skills.createAgentSkills({ env: box.env, homedir: () => box.home, terminalUser: () => ({ user: null }), dataDir: box.dataDir, skills: box.own, now: () => new Date('2026-12-02T01:02:03.456Z'), store, log, ...extra });
  const backups = () => (fs.existsSync(path.join(box.dataDir, 'backups')) ? fs.readdirSync(path.join(box.dataDir, 'backups')).filter(name => name.startsWith('skills-')) : []);
  const source = text => fs.writeFileSync(box.own.tcli.sourceFile, text);
  return { ...box, store, lines, make, backups, source };
}

test('automatic update: an unmodified installed copy is replaced at start, with one log line and the time in the status', () => {
  const box = autoBox();
  box.make().install('tcli');
  box.source('tcli skill v2\n');
  assert.equal(box.make().list().skills[1].claude.current, false);
  const result = box.make().autoUpdate();
  assert.deepEqual(result.updated.map(item => `${item.name}:${item.agent}`), ['tcli:claude', 'tcli:codex']);
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'tcli skill v2\n');
  assert.equal(fs.readFileSync(box.file(box.codex, 'tcli'), 'utf8'), 'tcli skill v2\n');
  assert.equal(box.lines.length, 2);
  assert.match(box.lines[0][1], /^\[agent-skills\] updated tcli for claude: [0-9a-f]{8} -> [0-9a-f]{8}$/);
  assert.equal(box.backups().length, 0, 'a recorded copy needs no backup');
  const status = box.make().list().skills[1];
  assert.equal(status.claude.current, true);
  assert.equal(status.claude.modified, false);
  assert.equal(status.claude.auto_updated_at, '2026-12-02T01:02:03.456Z');
  assert.deepEqual(Object.keys(box.make().attentionStatus().claude).sort(), ['conflict', 'current', 'installed', 'path'], 'the alias keeps its first shape');
  // A manual install later clears the "automatic" mark: the last change is not automatic any more.
  box.source('tcli skill v3\n');
  box.make().install('tcli');
  assert.equal(box.make().list().skills[1].claude.auto_updated_at, null);
});

test('automatic update: a hand-edited copy is kept and reported as modified; the manual Update replaces it and records the hash', () => {
  const box = autoBox();
  box.make().install('tcli');
  fs.writeFileSync(box.file(box.claude, 'tcli'), 'my own words\n');
  box.source('tcli skill v2\n');
  const result = box.make().autoUpdate();
  assert.deepEqual(result.updated.map(item => item.agent), ['codex']);
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'my own words\n');
  const status = box.make().list().skills[1];
  assert.equal(status.claude.modified, true);
  assert.equal(status.claude.current, false);
  assert.equal(status.codex.modified, false);
  assert.deepEqual(box.make().autoUpdate().updated, [], 'still kept at the next start');
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'my own words\n');
  const manual = box.make().install('tcli');
  assert.equal(manual.results.claude.action, 'updated');
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'tcli skill v2\n');
  assert.equal(box.store.peek().claude.tcli.hash, sha('tcli skill v2\n'));
  assert.equal(manual.status.skills[1].claude.modified, false);
});

test('automatic update: a legacy copy without a record that names this install\'s command is backed up and replaced; a second start changes nothing', () => {
  const box = autoBox();
  // What this install wrote before the records existed: its own command path is in the text.
  const legacy = 'an old tcli skill: node "${TA_TCLI:-/opt/t agent/scripts/tcli.js}" help\n';
  fs.mkdirSync(path.dirname(box.file(box.claude, 'tcli')), { recursive: true });
  fs.writeFileSync(box.file(box.claude, 'tcli'), legacy);
  const first = box.make().autoUpdate();
  assert.deepEqual(first.updated.map(item => item.agent), ['claude']);
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'tcli skill v1\n');
  assert.deepEqual(box.backups(), ['skills-2026-12-02T01-02-03-456Z']);
  assert.equal(fs.readFileSync(path.join(box.dataDir, 'backups', box.backups()[0], 'claude', 'tcli', 'SKILL.md'), 'utf8'), legacy);
  assert.equal(box.store.peek().claude.tcli.hash, sha('tcli skill v1\n'));
  const lines = box.lines.length;
  assert.deepEqual(box.make().autoUpdate().updated, []);
  assert.equal(box.lines.length, lines, 'nothing logged when all are current');
  assert.equal(box.backups().length, 1, 'no new backup');
});

test('automatic update: a copy without a record that another install wrote is never replaced (a test server, another checkout, a hand-made file)', () => {
  // Found 2026-12-02: a server started by a test (an empty database, the person's real home folder) had no record of the installed skills, took
  // them for its own legacy copies and replaced them with the development checkout's rendering. A copy is ours only when it names our command.
  const box = autoBox();
  const copies = {
    claude: 'the skill of the live install: node "${TA_TCLI:-/Users/someone/t-agent/scripts/tcli.js}" help\n',
    codex: 'a hand-made skill with no path: ${TA_TCLI:+node} "${TA_TCLI:-tcli}" help\n',
  };
  for (const [agent, text] of Object.entries(copies)) {
    fs.mkdirSync(path.dirname(box.file(box[agent], 'tcli')), { recursive: true });
    fs.writeFileSync(box.file(box[agent], 'tcli'), text);
  }
  for (let start = 0; start < 2; start += 1) {
    assert.deepEqual(box.make().autoUpdate().updated, [], 'nothing is updated');
    for (const [agent, text] of Object.entries(copies)) assert.equal(fs.readFileSync(box.file(box[agent], 'tcli'), 'utf8'), text, `${agent}: the copy is as it was`);
  }
  assert.equal(box.backups().length, 0, 'and nothing is backed up');
  assert.deepEqual(box.store.peek(), {}, 'no record is written for a copy that is not ours');
  // The person installs it here on purpose: from then on it is this install's and follows it.
  box.make().installSkill('tcli');
  box.source('tcli skill v2\n');
  assert.deepEqual(box.make().autoUpdate().updated.map(item => item.agent).sort(), ['claude', 'codex']);
  // A server started under test never runs the automatic update at all.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /if \(process\.env\.NODE_ENV !== 'test'\) setImmediate\(\(\) => \{\n\s+try \{ require\('\.\/services\/agent-skills'\)\.getAgentSkills\(\)\.autoUpdate\(\)/);
});

test('automatic update: a skill that is not installed stays not installed; the sync marker, a symlink and a file are never written', () => {
  const box = autoBox();
  assert.deepEqual(box.make().autoUpdate().updated, []);
  assert.ok(!fs.existsSync(path.join(box.claude, 'skills')) && !fs.existsSync(path.join(box.codex, 'skills')));
  // The sync owns the Claude folder, the Codex folder is a link, and another skill's place is a file.
  const owned = path.dirname(box.file(box.claude, 'tcli'));
  fs.mkdirSync(owned, { recursive: true });
  fs.writeFileSync(path.join(owned, 'SKILL.md'), 'received\n');
  fs.writeFileSync(path.join(owned, '.t-agent-sync.json'), JSON.stringify({ source: { name: 'Studio' } }));
  const elsewhere = path.join(box.root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), 'linked\n');
  fs.mkdirSync(path.join(box.codex, 'skills'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(box.codex, 'skills', 'tcli'));
  fs.writeFileSync(path.join(box.claude, 'skills', 'browser'), 'a file');
  assert.deepEqual(box.make().autoUpdate().updated, []);
  assert.equal(fs.readFileSync(path.join(owned, 'SKILL.md'), 'utf8'), 'received\n');
  assert.equal(fs.readFileSync(path.join(elsewhere, 'SKILL.md'), 'utf8'), 'linked\n');
  assert.equal(fs.readFileSync(path.join(box.claude, 'skills', 'browser'), 'utf8'), 'a file');
  assert.equal(box.backups().length, 0);
  assert.deepEqual(box.store.peek(), {});
});

test('automatic update: a missing source file is one warning line and never throws', () => {
  const box = autoBox();
  box.make().install('tcli');
  fs.rmSync(box.own.tcli.sourceFile);
  assert.doesNotThrow(() => box.make().autoUpdate());
  const warning = box.lines.find(([level]) => level === 'warn');
  assert.match(warning[1], /^\[agent-skills\] automatic update of tcli skipped/);
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'tcli skill v1\n');
});

test('the record has a declared device key and server.js runs the update after the listeners are up', () => {
  assert.equal(skills.STATE_KEY, 'agent_skills_v1');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'server-state-keys.js'), 'utf8'), /'agent_skills_v1', 'device'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /getAgentSkills\(\)\.autoUpdate\(\)/);
});
