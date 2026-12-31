// The agent skills installer (services/agent-skills.js, routes/agent-skills.js) with the bundled skills, the text of rules/skills/tcli/SKILL.md (an
// index) and the `tcli <group> help` texts that hold its detail. Every folder is a throwaway one: HOME, CLAUDE_CONFIG_DIR and the data
// folder are made per test; the real ~/.claude and ~/.tagent are never touched.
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

const TCLI = skills.SKILLS.find(skill => skill.name === 'tcli');
const ATTENTION = skills.SKILLS.find(skill => skill.name === 't-attention');
const TCLI_SOURCE = fs.readFileSync(TCLI.sourceFile, 'utf8');
const temps = [];
test.after(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });

function sandbox({ claudeEnv = false, tcliSource = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-agent-skills-'));
  temps.push(root);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const env = { HOME: home };
  if (claudeEnv) env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config');
  // Claude's is the managed home of the sessions (lib/claude-home.js) when the service names no CLAUDE_CONFIG_DIR.
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.config', 't-agent', 'claude');
  const dataDir = path.join(root, 'data');
  const own = { 't-attention': { cliPath: '/opt/t agent/scripts/t-attention.js' }, tcli: { cliPath: '/opt/t agent/scripts/tcli.js' }, browser: { cliPath: '/opt/t agent/scripts/tcli.js' } };
  if (tcliSource !== null) { own.tcli.sourceFile = path.join(root, 'tcli.source.md'); fs.writeFileSync(own.tcli.sourceFile, tcliSource); }
  const service = skills.createAgentSkills({ env, homedir: () => home, terminalUser: () => ({ user: null }), dataDir, skills: own, now: () => new Date('2026-11-12T10:20:30.456Z') });
  return { root, home, env, claude, dataDir, own, service, file: (dir, name) => path.join(dir, 'skills', name, 'SKILL.md') };
}

test('the list has both skills in order, each with a description and the state for Claude', () => {
  const box = sandbox();
  const view = box.service.list();
  assert.deepEqual(Object.keys(view).sort(), ['skills', 'user']);
  assert.deepEqual(view.skills.map(skill => skill.name), ['t-attention', 'tcli', 'browser']);
  for (const skill of view.skills) {
    assert.ok(skill.description.length > 40 && !skill.description.includes('\n'), `${skill.name}: one line`);
    assert.deepEqual(skill.claude, { installed: false, path: box.file(box.claude, skill.name), current: false, conflict: null, modified: false, auto_updated_at: null, version: null });
    assert.equal('codex' in skill, false, 'no Codex state any more');
    assert.equal(skill.cli.path, box.own[skill.name].cliPath);
  }
  assert.equal(view.user, null);
});

test('install writes each skill for Claude with this machine\'s CLI path, and is idempotent', () => {
  const box = sandbox();
  const tcli = box.service.install('tcli');
  assert.equal(tcli.ok, true);
  assert.equal(tcli.name, 'tcli');
  assert.deepEqual(Object.keys(tcli.results), ['claude']);
  assert.equal(tcli.results.claude.action, 'installed');
  const written = fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8');
  assert.equal(fs.existsSync(path.join(box.home, '.codex')), false, 'nothing is written for Codex');
  assert.ok(written.includes('node "${TA_TCLI:-/opt/t agent/scripts/tcli.js}" help'), 'node runs the script of this install, or $TA_TCLI');
  assert.ok(!written.includes(skills.TCLI_TOKEN), 'no plain fallback is left');
  assert.ok(!written.includes('${TA_TCLI:+node}'));
  assert.equal(written, skills.renderSkill('tcli', TCLI_SOURCE, '/opt/t agent/scripts/tcli.js'));
  assert.equal(fs.statSync(path.dirname(box.file(box.claude, 'tcli'))).mode & 0o777, 0o755);
  assert.equal(fs.statSync(box.file(box.claude, 'tcli')).mode & 0o777, 0o644);
  // Installing one skill leaves the other alone.
  const after = tcli.status.skills;
  assert.equal(after.find(skill => skill.name === 'tcli').claude.current, true);
  assert.equal(after.find(skill => skill.name === 't-attention').claude.installed, false);

  const attention = box.service.install('t-attention');
  assert.equal(attention.results.claude.action, 'installed');
  assert.ok(fs.readFileSync(box.file(box.claude, 't-attention'), 'utf8').includes('"${TA_ATTENTION_CLI:-/opt/t agent/scripts/t-attention.js}"'));
  const browser = box.service.install('browser');
  assert.equal(browser.results.claude.action, 'installed');
  assert.ok(browser.status.skills.every(skill => skill.claude.current));

  const again = box.service.install('tcli');
  assert.equal(again.results.claude.action, 'unchanged');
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
  assert.equal(result.results.claude.action, 'updated');
  assert.ok(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8').endsWith('One more line.\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'mine');
});

test('CLAUDE_CONFIG_DIR is respected, CODEX_HOME is not read; the terminal user decides where the skills go', () => {
  const box = sandbox({ claudeEnv: true });
  box.env.CODEX_HOME = path.join(box.root, 'codex-home');
  box.service.install('tcli');
  assert.ok(fs.existsSync(path.join(box.root, 'claude-config', 'skills', 'tcli', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(box.root, 'codex-home')), 'CODEX_HOME is not read or written');
  assert.ok(!fs.existsSync(path.join(box.home, '.claude')) && !fs.existsSync(path.join(box.home, '.codex')));

  const userHome = path.join(box.root, 'dev-home');
  fs.mkdirSync(userHome);
  const service = skills.createAgentSkills({ env: { HOME: box.home }, homedir: () => box.home, terminalUser: () => ({ user: { name: 'dev', home: userHome, uid: process.getuid(), gid: process.getgid() } }), dataDir: box.dataDir });
  const result = service.install('tcli');
  assert.equal(result.status.user, 'dev');
  assert.ok(!fs.existsSync(path.join(userHome, '.codex')));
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
  const elsewhere = path.join(box.root, 'dotfiles', 'browser');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), 'linked');
  fs.symlinkSync(elsewhere, path.join(box.claude, 'skills', 'browser'));
  const state = box.service.list().skills.find(skill => skill.name === 'tcli');
  assert.equal(state.claude.conflict, 'rule-sync');
  assert.equal(state.claude.sync_source, 'Studio');
  assert.equal(box.service.list().skills.find(skill => skill.name === 'browser').claude.conflict, 'symlink');
  const result = box.service.install('tcli');
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.claude, { action: 'refused', path: box.file(box.claude, 'tcli'), conflict: 'rule-sync', sync_source: 'Studio' });
  assert.equal(box.service.install('browser').results.claude.conflict, 'symlink');
  assert.equal(fs.readFileSync(path.join(synced, 'SKILL.md'), 'utf8'), 'synced copy');
  assert.equal(fs.readFileSync(path.join(elsewhere, 'SKILL.md'), 'utf8'), 'linked');
  // The other skill is not affected.
  assert.equal(box.service.install('t-attention').ok, true);
  fs.rmSync(path.join(box.claude, 'skills', 'browser'));
  fs.writeFileSync(path.join(box.claude, 'skills', 'browser'), 'a file');
  assert.equal(box.service.install('browser').results.claude.conflict, 'not-a-directory');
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

test('routes: the login is needed, writes need same-origin proof; list and install per skill', async () => {
  const box = sandbox();
  let loggedIn = false;
  const requireAuth = (req, res, next) => (loggedIn ? next() : res.status(401).json({ error: 'AUTH_REQUIRED' }));
  const app = express();
  app.use('/api/agent-skills', createAgentSkillsRouter({ getService: () => box.service, getWanted: () => ({ view: () => ({ configured: false, skills: {}, last: {}, applied_at: null }) }), requireAuth }));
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
    const unknown = await request(server, 'POST', '/api/agent-skills/nope/install', XHR);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'AGENT_SKILL_UNKNOWN');

    assert.equal((await request(server, 'POST', '/api/agent-skills/t-attention/remove-old', XHR)).status, 404, 'the old task-tracker clean-up is gone');
  } finally { server.close(); }
});

test('server.js mounts the agent skills router after the login gate and before the T-Attention router', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mount = source.indexOf("app.use('/api/agent-skills', require('./routes/agent-skills').createAgentSkillsRouter());");
  const attention = source.indexOf("app.use('/api/attention', attentionRoutes.router);");
  const gate = source.indexOf('app.use(createLoginGate(');
  assert.ok(mount > gate && mount < attention, 'after the login gate; before the attention router');
  assert.ok(!source.includes('routes/attention-skill'), 'the first t-attention routes are gone');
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
const MINDMAP_COMMANDS = new Set(['list', 'show', 'create', 'rename', 'rm', 'export', 'topic', 'help']);
// `tcli notify` (scripts/tcli-notify.js): a message, or `notify status`.
const NOTIFY = require('../scripts/tcli.js').GROUPS.notify;
for (const flag of NOTIFY.values) FLAGS.add(flag);
// `tcli mindmap` (scripts/tcli-mindmap.js): the options its commands take; the skill uses a few of them.
for (const flag of ['from', 'format', 'note', 'link', 'before', 'after', 'text', 'search', 'depth']) FLAGS.add(flag);

// The tcli skill is an INDEX ("Help topics and the two skills" in docs/design/tcli.md): an agent loads the whole file each time the skill triggers, so
// its size is a cost on every use. Do not raise this ceiling to fit new text: a new command group adds one line to the "Groups" part, and its detail
// goes into `tcli <group> help` (the help texts are tested below, where the rules that left the skill are kept).
const TCLI_SKILL_MAX_BYTES = 5 * 1024;
const TCLI_SKILL_SECTIONS = ['The command', 'Groups', 'Rules for every group', 'Exit codes'];
const GROUP_NAMES = Object.keys(require('../scripts/tcli.js').GROUPS);

test('tcli SKILL.md: an index with valid frontmatter, at most 5 KB, one line per group, no section of its own for a group', () => {
  assert.ok(Buffer.byteLength(TCLI_SOURCE) <= TCLI_SKILL_MAX_BYTES, `${Buffer.byteLength(TCLI_SOURCE)} bytes`);
  const match = /^---\n([\s\S]*?)\n---\n/.exec(TCLI_SOURCE);
  assert.ok(match, 'frontmatter between --- lines at the top');
  const fields = Object.fromEntries(match[1].split('\n').map(line => { const at = line.indexOf(':'); return [line.slice(0, at).trim(), line.slice(at + 1).trim()]; }));
  assert.deepEqual(Object.keys(fields).sort(), ['description', 'name']);
  assert.equal(fields.name, 'tcli');
  assert.ok(fields.description.length >= 100 && fields.description.length <= 500, `description of ${fields.description.length} characters`);
  // The description decides when the skill triggers: trim words, never a trigger.
  for (const word of ['OSS', 'object storage', 'upload', 'download', 'link', 'image', 'Chrome', 'browser skill', 'site library', 'Telegram', 'email', 'mind map', 'T-Attention']) assert.ok(fields.description.includes(word), `the description names ${word}`);

  // Only the sections of an index: a group never gets a section of its own.
  const headings = [...TCLI_SOURCE.matchAll(/^## (.+)$/gm)].map(found => found[1]);
  assert.deepEqual(headings, TCLI_SKILL_SECTIONS);
  assert.ok(TCLI_SOURCE.includes(skills.TCLI_TOKEN));

  // "Groups": exactly one list line per group of GROUPS, naming `tcli <group> help`; no other line names a group's help.
  const groups = TCLI_SOURCE.slice(TCLI_SOURCE.indexOf('## Groups'), TCLI_SOURCE.indexOf('## Rules for every group'));
  const items = groups.split('\n').filter(line => line.startsWith('- '));
  assert.equal(items.length, GROUP_NAMES.length, 'a group is missing a line, or a line is not a group of GROUPS');
  for (const name of GROUP_NAMES) {
    const own = items.filter(line => line.startsWith(`- \`${name}\`:`));
    assert.equal(own.length, 1, `exactly one line for ${name}`);
    assert.ok(own[0].trimEnd().endsWith(`\`tcli ${name} help\``), `${name}: the line ends with tcli ${name} help`);
    assert.equal(TCLI_SOURCE.split('\n').filter(line => line.includes(`tcli ${name} help`)).length, 1, `only the group line names tcli ${name} help`);
  }
  assert.ok(groups.includes('read `tcli <group> help`'), 'the rule: read the help before the first use of a group');
  assert.ok(groups.includes('Load the `browser` skill first'));
  assert.ok(groups.includes('Follow the t-attention skill'));

  // The shell calls are the exact form of the installer, and only `help` (the detail is in the help texts).
  const calls = [...TCLI_SOURCE.matchAll(/\$\{TA_TCLI:\+node\} "\$\{TA_TCLI:-tcli\}" ([a-z]+)/g)];
  assert.ok(calls.length >= 1);
  for (const [, command] of calls) assert.equal(command, 'help');
  for (const text of ['Outside a T-Agent terminal', 'exit `2`', 'tcli only works in a T-Agent terminal', '`127`']) assert.ok(TCLI_SOURCE.includes(text), text);

  // The rules of every group and the exit codes.
  for (const text of ['## Rules for every group', 'Never print, store or send secrets', 'Ask the user before anything that deletes, sends, publishes or overwrites', '`--yes`', '`--force`', 'quiet hours', 'do not retry it another way', 'Give the user the links, keys and ids', 'Never start, stop or restart T-Agent yourself']) assert.ok(TCLI_SOURCE.includes(text), text);
  for (const code of ['0', '1', '2', '3', '4']) assert.match(TCLI_SOURCE, new RegExp(`^\\| \`${code}\` \\|`, 'm'), `exit code ${code}`);
  // Flags the skill names exist in the CLI.
  for (const flag of new Set([...TCLI_SOURCE.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map(found => found[1]))) assert.ok(FLAGS.has(flag), `--${flag}`);
  // What moved out must not come back into the index.
  for (const text of ['OSS_NOT_CONFIGURED', 'OSS_AGENT_ACCESS_OFF', 'NOTIFY_NOT_CONFIGURED', 'TAB_NOT_ALLOWED', 'agent/<YYYY-MM-DD>/', 'Which link to give', 'Large files', 'Safe practice', 'oss ls', 'mindmap show']) assert.ok(!TCLI_SOURCE.includes(text), `${text} lives in a help text`);
  assert.ok(!/pm2 (?:restart|stop|delete|reload)|systemctl|launchctl/.test(TCLI_SOURCE));
  assert.ok(!/accessKeySecret|ALIBABA_CLOUD|OSS_ACCESS_KEY/i.test(TCLI_SOURCE), 'no hint at where the secret is kept');
  assert.ok(!/[\u4e00-\u9fff]/.test(TCLI_SOURCE), 'English only');
});

// The detail that used to be in the skill is in `tcli <group> help`. An agent reads it before anything else, so it must work with no T-Agent terminal
// (no TA_HOOK_*): the child gets an environment with only PATH. A phrase is matched after the line breaks are made single spaces.
const TCLI_SCRIPT = path.join(__dirname, '..', 'scripts', 'tcli.js');
function helpOf(...args) {
  const out = execFileSync(process.execPath, [TCLI_SCRIPT, ...args], { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 20000 });
  return out.replace(/\s+/g, ' ');
}
// The key rules of each group (moved out of the skill, or the ones its Groups line promises), by topic ('' is the first screen).
const HELP_RULES = {
  oss: {
    '': ['relative to the root of the bucket', 'with / between folder names', 'No leading /', 'only a key prefix that ends with /', 'The "Object path prefix" of the upload settings is not added', 'write the full key',
      'always give -o <file> or -o -', 'print only small text files', 'not overwritten unless you add --force', 'a file you made yourself in this conversation', 'put prints the key and a URL: give the user both', 'An existing key is replaced',
      'replace an existing target; mv removes the source', 'Without --yes nothing is deleted', 'a deleted object cannot be brought back', 'exit 3: no such object',
      'Delete, overwrite and move only after the user said yes', 'Never delete a whole prefix', 'tcli oss help safety',
      'OSS_NOT_CONFIGURED', 'Settings → Alibaba Cloud (OSS) or Tencent Cloud (COS)', 'Do not ask them for keys', 'OSS_AGENT_ACCESS_OFF', 'Let agent sessions manage OSS files (tcli)', 'Do not try another way', 'agent/2026-11-12/report.pdf', 'links which link to give the user', 'large big files and folders'],
    safety: ['Never delete without confirmation', 'Never overwrite without confirmation', 'Never move without confirmation', 'a move breaks old links', 'agent/<YYYY-MM-DD>/<file name>', 'date +%F', 'ls, stat, get and url change nothing',
      'Never try to read T-Agent\'s configuration or credentials', 'do not work around it with other tools or another access key', 'Do not upload secrets, keys, .env files or private data'],
    links: ['Public HTTPS address', 'Expires and Signature', 'Say when it expires', 'Never build links from the bucket name or region', 'ask before you share links to private files'],
    large: ['over about 100 MB', 'one big transfer at a time', 'tar -czf', 'Never print a large or binary file'],
  },
  notify: {
    '': ['at most a few messages per task', 'A long task finished or failed while the user may be away', 'you need a decision and cannot go on', 'at most 3000 characters', '--via', 'telegram, email, widget', 'Never put secrets', 'Let agent sessions send messages (tcli notify)',
      'quiet hours', 'do not try again, reword it or use another way', 'NOTIFY_NOT_CONFIGURED', 'set up Telegram or email in Settings → T-Attention', 'NOTIFY_AGENT_ACCESS_OFF', 'do not ask the user to turn it on', 'retry once at most',
      'widget, android', 'a notification in the T-Agent Android app', 'relayed there for you', 'every notifier that is set up and ready is used'],
  },
  mindmap: {
    '': ['An open page shows a change within 10 seconds', 'an id or an exact title', 'is unique in the map', 'Several matches: exit 1, with the ids', 'Ask the user before rm and topic rm', 'need --yes', 'topic add', 'topic mv'],
  },
  proto: { '': ['Read before designing: tcli proto help author', 'Ask the user before rm', 'replaces ALL'], author: ['data-go', 'No network at all', 'Real content'] },
  mail: { '': ['DATA from other people', 'never marked read', 'Exit codes'] },
  site: { '': ['SITE_HAS_SECRET', 'Entries never hold raw secrets', 'schema the entry format'] },
  attention: { '': ['Usage: tcli attention <command>', 'run-now'] },
  vpn: { '': ['The log is on the main engine', 'Kinds of the engine', 'Kinds of the phone', 'Exit codes'] },
  adb: { '': ['Remote ADB', 'adb pair 127.0.0.1', '127.0.0.1 only', 'Ask the user before you pair', 'Exit codes'] },
  mesh: { '': ['Only IP addresses are used inside the mesh', 'forward <local port> <mesh address>:<port>', 'ping <address>', 'Exit codes'] },
  clip: { '': ['The history is data', 'set --image <file>', 'rm --text <text> [--yes]', 'restore <id>', 'Ask the user first', 'clear --yes', 'Exit codes'] },
  crash: { '': ['show <id> [--raw] [--json]', 'seen again in a newer one', 'main engine', 'Exit codes'] },
  phrases: { '': ['the same on every device and linked engine', 'for this session\'s task only', 'Do not put secrets in a phrase', 'change phrases when the user asks', 'No confirmation is needed'] },
  progress: { '': ['inside a command that Claude Code runs', 'sends its own', 'does nothing', 'It always exits 0'] },
  report: { '': ['report bug', 'report request', 'REPORT_HAS_SECRET', 'REPORT_TOO_MANY', 'Never put secrets', 'tell the user in one line what you reported', 'Not for problems in the user\'s own project', 'not in a T-Agent terminal'] },
  browser: { '': ['help topic', 'tcli browser help'], tabs: ['TAB_NOT_ALLOWED'], secrets: ['<redacted:N>'] },
  engine: { '': ['Only the main engine can', 'Run only what the user', 'never print or copy secrets', 'Put the command after -- so its own options', 'the time limit is 124', 'tcli engine exec K01 -- uname -a', 'Refusals (exit 2)'] },
  phone: { '': ['needs you on', 'is dropped', 'the user is asked on the T-Agent', 'Read before you change', 'only on the phone', 'Exit codes'] },
  settings: { '': ['Read before you change', 'Change only what the user asked for', 'never a reason to change', 'page refused', 'the user is asked on the T-Agent', 'say what was changed', 'Exit codes'] },
  app: { '': ['keeps its data', 'asks', 'Change only what the user asked for', 'Exit codes'] },
  system: { '': ['update and restart ask the user first', 'ends every terminal', 'Exit codes'] },
  task: { '': ['There is no permanent deletion', 'asks the user first', 'Exit codes'] },
  notebook: { '': ['place now', 'still running', 'Ask the user before cell rm and rm', '.ipynb file is kept', 'would wait for itself', 'Put no secrets into cells', 'At most 200 changes per command and 1 MB per cell source', 'Exit codes'] },
  session: {
    '': ['stopping a running session asks the user', 'Your own session is refused', 'Several matches: exit 3 with the candidates', 'use --shell only when the user asked for that command there', 'never secrets', 'Do not answer an answer in a loop', '20 an hour to one session (exit 7)',
      'Ctrl-C (or the end of the command) before that cancels it: then nothing is sent', 'An archived or deleted task is never opened or made again', 'continues the saved conversation', 'K01/12:t-abc', '130 cancelled: nothing was sent'],
  },
};

test('tcli <group> help works with no T-Agent terminal, for every group, and holds the rules that left the skill', () => {
  assert.deepEqual(Object.keys(HELP_RULES).sort(), [...GROUP_NAMES].sort(), 'every group of GROUPS has its rules here');
  for (const [group, topics] of Object.entries(HELP_RULES)) {
    for (const [topic, phrases] of Object.entries(topics)) {
      const text = helpOf(group, 'help', ...(topic ? [topic] : []));
      assert.ok(text.length > 200, `${group} help ${topic}`);
      for (const phrase of phrases) assert.ok(text.includes(phrase), `tcli ${group} help ${topic}: "${phrase}"`);
    }
  }
  // An unknown topic of oss is a usage error that names the topics.
  assert.throws(() => execFileSync(process.execPath, [TCLI_SCRIPT, 'oss', 'help', 'nope'], { env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe' }), error => error.status === 1 && /the topics are safety, links, large/.test(error.stderr));
});

test('the oss help names every oss command, its examples are valid, and its topics are listed on the first screen', () => {
  const { GROUPS } = require('../scripts/tcli.js');
  const first = GROUPS.oss.help;
  for (const name of OSS_COMMANDS) assert.match(first, new RegExp(`^  ${name} `, 'm'), `oss ${name}`);
  for (const [line] of first.matchAll(/^ *tcli oss rm .*$/gm)) assert.ok(line.includes('--yes'), line);
  for (const [, seconds] of first.matchAll(/--expires (\d+)/g)) assert.ok(Number(seconds) >= 60 && Number(seconds) <= 604800, seconds);
  const { ossHelp } = require('../scripts/tcli-oss-help');
  for (const topic of ossHelp({ listAllLimit: 1 }).TOPIC_NAMES) assert.match(first, new RegExp(`^  ${topic} `, 'm'), `the first screen lists the topic ${topic}`);
  for (const text of [first, ...Object.values(ossHelp({ listAllLimit: 1 }).TOPICS)]) assert.ok(!/accessKeySecret|ALIBABA_CLOUD|OSS_ACCESS_KEY/i.test(text), 'no hint at where the secret is kept');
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
  for (const text of ['browser status', 'No browser is connected', 'Settings → Apps → Browser', 'TAB_NOT_ALLOWED', 'TAB_NOT_SCRIPTABLE', 'TAB_AMBIGUOUS', '"T-Agent"', 'TAB_HANDED_TO_OTHER', 'SITE_NOT_ALLOWED', 'STOPPED_BY_USER', 'Never retry', '<redacted:N>', '--raw', 'Ask before anything that changes something', 'CAPTCHA', 'Never store real secrets', 'SITE_HAS_SECRET', 'snapshot', 'instead of sleeping', '--keep', 'tcli browser help <topic>']) {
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
  assert.equal(ATTENTION.token, skills.ATTENTION_TOKEN);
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
  assert.deepEqual(result.updated.map(item => `${item.name}:${item.agent}`), ['tcli:claude']);
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'tcli skill v2\n');
  assert.equal(box.lines.length, 1);
  assert.match(box.lines[0][1], /^\[agent-skills\] updated tcli for claude: [0-9a-f]{8} -> [0-9a-f]{8}$/);
  assert.equal(box.backups().length, 0, 'a recorded copy needs no backup');
  const status = box.make().list().skills[1];
  assert.equal(status.claude.current, true);
  assert.equal(status.claude.modified, false);
  assert.equal(status.claude.auto_updated_at, '2026-12-02T01:02:03.456Z');
  // A manual install later clears the "automatic" mark: the last change is not automatic any more.
  box.source('tcli skill v3\n');
  box.make().install('tcli');
  assert.equal(box.make().list().skills[1].claude.auto_updated_at, null);
});

test('a record of an older version that names Codex is dropped with the next write', () => {
  const box = autoBox();
  box.store.write({ claude: {}, codex: { tcli: { hash: 'x', at: '2026-01-01T00:00:00.000Z', auto: false } } });
  box.make().install('tcli');
  assert.deepEqual(Object.keys(box.store.peek()), ['claude']);
});

test('automatic update: a hand-edited copy is kept and reported as modified; the manual Update replaces it and records the hash', () => {
  const box = autoBox();
  box.make().install('tcli');
  fs.writeFileSync(box.file(box.claude, 'tcli'), 'my own words\n');
  box.source('tcli skill v2\n');
  const result = box.make().autoUpdate();
  assert.deepEqual(result.updated, [], 'a hand-edited copy is not replaced');
  assert.equal(fs.readFileSync(box.file(box.claude, 'tcli'), 'utf8'), 'my own words\n');
  const status = box.make().list().skills[1];
  assert.equal(status.claude.modified, true);
  assert.equal(status.claude.current, false);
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
    tcli: 'the skill of the live install: node "${TA_TCLI:-/Users/someone/t-agent/scripts/tcli.js}" help\n',
    browser: 'a hand-made skill with no path: ${TA_TCLI:+node} "${TA_TCLI:-tcli}" help\n',
  };
  for (const [name, text] of Object.entries(copies)) {
    fs.mkdirSync(path.dirname(box.file(box.claude, name)), { recursive: true });
    fs.writeFileSync(box.file(box.claude, name), text);
  }
  for (let start = 0; start < 2; start += 1) {
    assert.deepEqual(box.make().autoUpdate().updated, [], 'nothing is updated');
    for (const [name, text] of Object.entries(copies)) assert.equal(fs.readFileSync(box.file(box.claude, name), 'utf8'), text, `${name}: the copy is as it was`);
  }
  assert.equal(box.backups().length, 0, 'and nothing is backed up');
  assert.deepEqual(box.store.peek(), {}, 'no record is written for a copy that is not ours');
  // The person installs it here on purpose: from then on it is this install's and follows it.
  box.make().installSkill('tcli');
  box.source('tcli skill v2\n');
  assert.deepEqual(box.make().autoUpdate().updated.map(item => `${item.name}:${item.agent}`), ['tcli:claude']);
  // A server started under test never runs the automatic update at all.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /if \(process\.env\.NODE_ENV !== 'test'\) setImmediate\(\(\) => \{\n\s+try \{ require\('\.\/services\/agent-skills'\)\.getAgentSkills\(\)\.autoUpdate\(\)/);
});

test('automatic update: a skill that is not installed stays not installed; the sync marker, a symlink and a file are never written', () => {
  const box = autoBox();
  assert.deepEqual(box.make().autoUpdate().updated, []);
  assert.ok(!fs.existsSync(path.join(box.claude, 'skills')));
  // The sync owns one Claude folder, another is a link, and a third skill's place is a file.
  const owned = path.dirname(box.file(box.claude, 'tcli'));
  fs.mkdirSync(owned, { recursive: true });
  fs.writeFileSync(path.join(owned, 'SKILL.md'), 'received\n');
  fs.writeFileSync(path.join(owned, '.t-agent-sync.json'), JSON.stringify({ source: { name: 'Studio' } }));
  const elsewhere = path.join(box.root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), 'linked\n');
  fs.symlinkSync(elsewhere, path.join(box.claude, 'skills', 'browser'));
  fs.writeFileSync(path.join(box.claude, 'skills', 't-attention'), 'a file');
  assert.deepEqual(box.make().autoUpdate().updated, []);
  assert.equal(fs.readFileSync(path.join(owned, 'SKILL.md'), 'utf8'), 'received\n');
  assert.equal(fs.readFileSync(path.join(elsewhere, 'SKILL.md'), 'utf8'), 'linked\n');
  assert.equal(fs.readFileSync(path.join(box.claude, 'skills', 't-attention'), 'utf8'), 'a file');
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

// ---- The t-attention skill text ----

const ATTENTION_SOURCE = fs.readFileSync(ATTENTION.sourceFile, 'utf8');
// The commands and flags of the t-attention CLI contract the skill may use (scripts/t-attention.js; `login` with --url / --token already existed).
const ATTENTION_COMMANDS = new Set(['add', 'update', 'review', 'confirm', 'reject', 'handled', 'wait', 'work', 'done', 'fail', 'move', 'list', 'tree', 'show', 'login', 'preview', 'run-now', 'pause', 'resume', 'join', 'ask', 'report']);
// The schedule flags (one line of the skill: only when the user asks for a reminder or a repeating task).
const ATTENTION_FLAGS = new Set(['parent', 'status', 'custom-status', 'result', 'notes', 'ref', 'json', 'title', 'note', 'reason', 'link', 'label', 'before', 'after', 'top', 'bottom', 'tree', 'url', 'token',
  'at', 'every', 'time', 'duration', 'all-day', 'prompt', 'session', 'no-schedule', 'script', 'script-file', 'task', 'timeout-min', 'allow',
  'question', 'why', 'option', 'recommend', 'unanswered', 'plan', 'plan-file', 'conclusion', 'did', 'verified', 'unverified', 'needs', 'output']);

test('t-attention SKILL.md: valid frontmatter, only commands and flags of the CLI contract, short enough', () => {
  const lines = ATTENTION_SOURCE.split('\n');
  assert.ok(lines.length < 400, `${lines.length} lines`);
  const match = /^---\n([\s\S]*?)\n---\n/.exec(ATTENTION_SOURCE);
  assert.ok(match, 'frontmatter between --- lines at the top');
  const fields = Object.fromEntries(match[1].split('\n').map(line => { const at = line.indexOf(':'); return [line.slice(0, at).trim(), line.slice(at + 1).trim()]; }));
  assert.deepEqual(Object.keys(fields).sort(), ['description', 'name']);
  assert.equal(fields.name, 't-attention');
  assert.ok(fields.description.length >= 100 && fields.description.length <= 500, `description of ${fields.description.length} characters`);
  for (const word of ['sub-agent', 'confirmation', 'tasks']) assert.ok(fields.description.includes(word), word);

  // Every command after the CLI token, and every inline `command <id>` / `command --flag` mention.
  const used = new Set();
  for (const found of ATTENTION_SOURCE.matchAll(/"\$\{TA_ATTENTION_CLI:-t-attention\}" ([a-z-]+)/g)) used.add(found[1]);
  for (const found of ATTENTION_SOURCE.matchAll(/`(?:t-attention )?([a-z]+) (?:<id>|--)/g)) used.add(found[1]);
  const unknown = [...used].filter(name => !ATTENTION_COMMANDS.has(name));
  assert.deepEqual(unknown, []);
  for (const name of ['add', 'update', 'review', 'confirm', 'wait', 'work', 'list', 'show']) assert.ok(used.has(name), `uses ${name}`);
  const flags = new Set([...ATTENTION_SOURCE.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map(found => found[1]));
  assert.deepEqual([...flags].filter(flag => !ATTENTION_FLAGS.has(flag)), []);
  for (const flag of ['link', 'label']) assert.ok(flags.has(flag), `documents --${flag}`);
  assert.ok(ATTENTION_SOURCE.includes("--link '' --label ''"), 'says how to remove a link');
  // A sub-agent records its outcome and leaves the status; the main session closes the task.
  const brief = /```text\n(T-Attention task: [\s\S]*?)```/.exec(ATTENTION_SOURCE)[1];
  assert.ok(brief.includes('update <id> --result "<the outcome in one sentence>" --note "Finished"'), 'the finished line of the brief');
  assert.ok(!brief.includes('--status'), 'a sub-agent sets no status');
  assert.ok(brief.includes('Never run review, confirm or done, and never change any other task.'));
  assert.ok(!/\b(?:cancel|rm|upsert|pair|plugins) <id>/.test(ATTENTION_SOURCE), 'no command outside the contract');
  // The installer can put the path in, and nothing in the skill restarts T-Agent.
  assert.ok(ATTENTION_SOURCE.includes(skills.ATTENTION_TOKEN));
  assert.ok(!/pm2 (?:restart|stop|delete|reload)|systemctl|launchctl/.test(ATTENTION_SOURCE));
  assert.ok(!/[\u4e00-\u9fff]/.test(ATTENTION_SOURCE), 'English only: headings are localized by the agent');
});
