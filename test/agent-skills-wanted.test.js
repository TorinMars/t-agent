// "Skills on every device" (services/agent-skills-wanted.js, docs/design/agent-skills-everywhere.md): the stored choice and its validation, the
// settings sync adapter, and how an engine applies the choice to itself (install a missing or older skill, remove only what T-Agent wrote, nothing
// without a choice, failures kept per skill and never thrown). Every folder is a throwaway one: nothing of the real ~/.claude is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const skills = require('../services/agent-skills');
const wantedModule = require('../services/agent-skills-wanted');
const syncStore = require('../services/settings-sync-store');
const { createAgentSkillsRouter } = require('../routes/agent-skills');

const temps = [];
test.after(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });
const QUIET = { info() {}, warn() {} };

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-skills-wanted-'));
  temps.push(root);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const claude = path.join(home, '.config', 't-agent', 'claude');
  const own = {};
  for (const name of skills.SKILL_NAMES) {
    own[name] = { sourceFile: path.join(root, `${name}.source.md`), cliPath: `/opt/t-agent/scripts/${name}.js` };
    fs.writeFileSync(own[name].sourceFile, `---\nname: ${name}\n---\n# ${name} one\n`);
  }
  const installer = skills.createAgentSkills({ env: { HOME: home }, homedir: () => home, terminalUser: () => ({ user: null }), dataDir: path.join(root, 'data'), skills: own, log: QUIET });
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const scheduled = [];
  const wanted = wantedModule.createAgentSkillsWanted({ db, getSkills: () => installer, log: QUIET, schedule: fn => scheduled.push(fn), now: () => Date.parse('2026-12-05T10:00:00Z') });
  const file = name => path.join(claude, 'skills', name, 'SKILL.md');
  return { root, home, claude, own, installer, db, wanted, scheduled, file };
}

// ---- The store and its validation ----

test('no row: nothing is configured, apply does nothing, and installed skills stay', () => {
  const box = sandbox();
  box.installer.install('tcli');
  assert.deepEqual(box.wanted.view(), { configured: false, skills: {}, last: {}, applied_at: null });
  assert.deepEqual(box.wanted.apply('start'), { skipped: 'no-choice' });
  assert.ok(fs.existsSync(box.file('tcli')), 'an installed skill is not removed');
  assert.ok(!fs.existsSync(box.file('browser')), 'nothing is installed');
  assert.equal(wantedModule.exportForSync({ db: box.db }), null);
});

test('save keeps the other names, stores sorted JSON, tells the sync, and refuses a bad input', () => {
  const box = sandbox();
  const changed = [];
  const off = syncStore.onSettingChanged(group => changed.push(group));
  try {
    const first = box.wanted.save({ tcli: true });
    assert.deepEqual(first.skills, { tcli: true });
    assert.equal(first.configured, true);
    const second = box.wanted.save({ browser: false, 't-attention': true });
    assert.deepEqual(second.skills, { 't-attention': true, tcli: true, browser: false });
    assert.deepEqual(changed, ['agent-skills-wanted', 'agent-skills-wanted']);
    assert.equal(box.db.prepare("SELECT value FROM system_state WHERE key = 'agent_skills_wanted_v1'").get().value, '{"skills":{"browser":false,"t-attention":true,"tcli":true}}');
    for (const bad of [null, [], 'tcli', {}, { nope: true }, { tcli: 'yes' }, { tcli: 1 }]) {
      assert.throws(() => box.wanted.save(bad), error => error.code === 'AGENT_SKILLS_WANTED_INVALID' && error.statusCode === 400, JSON.stringify(bad));
    }
    assert.deepEqual(box.wanted.view().skills, { 't-attention': true, tcli: true, browser: false }, 'a refused save changes nothing');
  } finally { off(); }
});

test('the sync adapter round-trips, keeps a skill of a newer engine, refuses a bad value and clears on null', () => {
  const box = sandbox();
  const deps = { db: box.db };
  assert.equal(wantedModule.exportForSync(deps), null);
  wantedModule.importFromSync(deps, 'owner', { skills: { tcli: true, 'future-skill': false } });
  assert.deepEqual(wantedModule.exportForSync(deps), { skills: { 'future-skill': false, tcli: true } });
  assert.deepEqual(box.wanted.view().skills, { tcli: true }, 'this version shows only the skills it ships');
  box.wanted.save({ browser: true });
  assert.equal(wantedModule.exportForSync(deps).skills['future-skill'], false, 'the name of a newer engine is not lost');
  for (const bad of ['x', [], { skills: [] }, { skills: { tcli: 'on' } }, { skills: { 'Bad Name': true } }, { skills: Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`s${k}`, true])) }]) {
    assert.throws(() => wantedModule.importFromSync(deps, 'owner', bad), /INVALID_SYNC_VALUE/);
  }
  wantedModule.importFromSync(deps, 'owner', null);
  assert.equal(wantedModule.exportForSync(deps), null);
});

test('a value from the sync is applied later through the shared service, never inside the sync call', () => {
  const box = sandbox();
  wantedModule.setAgentSkillsWanted(box.wanted);
  try {
    wantedModule.importFromSync({ db: box.db }, 'owner', { skills: { tcli: true } });
    assert.ok(!fs.existsSync(box.file('tcli')), 'not written inside the call');
    assert.equal(box.scheduled.length, 1);
    box.scheduled[0]();
    assert.ok(fs.existsSync(box.file('tcli')));
    assert.equal(box.wanted.view().last.tcli.action, 'installed');
  } finally { wantedModule.setAgentSkillsWanted(null); }
});

// ---- Applying the choice ----

test('a turned-on skill is installed when missing and updated when older; the others are left alone', () => {
  const box = sandbox();
  const saved = box.wanted.save({ tcli: true, 't-attention': true });
  assert.equal(saved.last.tcli.action, 'installed');
  assert.equal(saved.last['t-attention'].action, 'installed');
  assert.ok(fs.existsSync(box.file('tcli')) && fs.existsSync(box.file('t-attention')));
  assert.ok(!fs.existsSync(box.file('browser')), 'a skill without a choice is not installed');
  assert.equal(saved.applied_at, '2026-12-05T10:00:00.000Z');
  assert.equal(box.wanted.apply('again').results.tcli.action, 'unchanged');

  // T-Agent updates: the skill text changes, the copy is older and was written by the installer, so it is replaced.
  fs.writeFileSync(box.own.tcli.sourceFile, '---\nname: tcli\n---\n# tcli two\n');
  assert.equal(box.wanted.apply('sync').results.tcli.action, 'updated');
  assert.ok(fs.readFileSync(box.file('tcli'), 'utf8').includes('# tcli two'));
});

test('a turned-on skill that was edited by hand or comes from the rules and skills sync is not overwritten', () => {
  const box = sandbox();
  box.installer.install('tcli');
  fs.writeFileSync(box.file('tcli'), 'my own words\n');
  fs.writeFileSync(box.own.tcli.sourceFile, '---\nname: tcli\n---\n# tcli two\n');
  fs.mkdirSync(path.dirname(box.file('browser')), { recursive: true });
  fs.writeFileSync(box.file('browser'), 'from the sync\n');
  fs.writeFileSync(path.join(path.dirname(box.file('browser')), '.t-agent-sync.json'), JSON.stringify({ source: { name: 'K01' } }));
  const view = box.wanted.save({ tcli: true, browser: true });
  assert.equal(fs.readFileSync(box.file('tcli'), 'utf8'), 'my own words\n', 'the hand edit stays');
  assert.equal(view.last.tcli.action, 'kept');
  assert.equal(view.last.tcli.conflict, 'modified');
  assert.equal(fs.readFileSync(box.file('browser'), 'utf8'), 'from the sync\n');
  assert.equal(view.last.browser.action, 'refused');
  assert.equal(view.last.browser.conflict, 'rule-sync');
});

test('a turned-off skill is removed only when T-Agent wrote it and nobody changed it', () => {
  const box = sandbox();
  for (const name of skills.SKILL_NAMES) box.installer.install(name);
  fs.writeFileSync(path.join(path.dirname(box.file('tcli')), 'notes.txt'), 'mine'); // another file in the folder
  fs.writeFileSync(box.file('browser'), 'edited by hand\n');
  const view = box.wanted.save({ 't-attention': false, tcli: false, browser: false });
  assert.equal(view.last['t-attention'].action, 'removed');
  assert.ok(!fs.existsSync(path.dirname(box.file('t-attention'))), 'an empty folder goes with its SKILL.md');
  assert.equal(view.last.tcli.action, 'removed');
  assert.ok(!fs.existsSync(box.file('tcli')) && fs.readFileSync(path.join(path.dirname(box.file('tcli')), 'notes.txt'), 'utf8') === 'mine', 'a folder with other files stays');
  assert.equal(view.last.browser.action, 'kept', 'an edited copy is the person\'s now');
  assert.equal(fs.readFileSync(box.file('browser'), 'utf8'), 'edited by hand\n');
  // The install record of a removed skill is gone, so a later install starts clean.
  assert.equal(box.installer.list().skills.find(skill => skill.name === 'tcli').claude.installed, false);
  assert.equal(box.wanted.apply('again').results.tcli.action, 'absent');
});

test('a turned-off skill is never removed when it is the person\'s own, a link, a file or the sync\'s', () => {
  const box = sandbox();
  const skillsDir = path.join(box.claude, 'skills');
  fs.mkdirSync(path.join(skillsDir, 'tcli'), { recursive: true });
  fs.writeFileSync(box.file('tcli'), 'the person wrote a skill called tcli\n'); // no record, not our text
  fs.mkdirSync(path.join(box.root, 'elsewhere'));
  fs.writeFileSync(path.join(box.root, 'elsewhere', 'SKILL.md'), 'linked\n');
  fs.symlinkSync(path.join(box.root, 'elsewhere'), path.join(skillsDir, 'browser'));
  fs.mkdirSync(path.join(skillsDir, 't-attention'));
  fs.writeFileSync(box.file('t-attention'), 'shared\n');
  fs.writeFileSync(path.join(skillsDir, 't-attention', '.t-agent-sync.json'), JSON.stringify({ source: { name: 'K01' } }));
  fs.mkdirSync(path.join(skillsDir, 'my-own-skill'));
  fs.writeFileSync(path.join(skillsDir, 'my-own-skill', 'SKILL.md'), 'unrelated\n');
  const view = box.wanted.save({ tcli: false, browser: false, 't-attention': false });
  assert.equal(view.last.tcli.action, 'kept');
  assert.equal(view.last.browser.action, 'refused');
  assert.equal(view.last['t-attention'].action, 'refused');
  assert.equal(fs.readFileSync(box.file('tcli'), 'utf8'), 'the person wrote a skill called tcli\n');
  assert.equal(fs.readFileSync(path.join(box.root, 'elsewhere', 'SKILL.md'), 'utf8'), 'linked\n');
  assert.equal(fs.readFileSync(box.file('t-attention'), 'utf8'), 'shared\n');
  assert.equal(fs.readFileSync(path.join(skillsDir, 'my-own-skill', 'SKILL.md'), 'utf8'), 'unrelated\n');
});

test('a failure is kept per skill with its code, logged once, and never thrown; the other skills still go on', () => {
  const box = sandbox();
  fs.rmSync(box.own.tcli.sourceFile); // a broken install: the source file of tcli is gone
  const logged = [];
  const wanted = wantedModule.createAgentSkillsWanted({ db: box.db, getSkills: () => box.installer, log: { info() {}, warn: line => logged.push(line) }, schedule: fn => fn() });
  const view = wanted.save({ tcli: true, browser: true });
  assert.equal(view.last.tcli.action, 'failed');
  assert.equal(view.last.tcli.code, 'AGENT_SKILL_SOURCE_MISSING');
  assert.match(view.last.tcli.message, /missing/);
  assert.equal(view.last.browser.action, 'installed');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /tcli.*\[AGENT_SKILL_SOURCE_MISSING\]/);

  const broken = wantedModule.createAgentSkillsWanted({ db: box.db, getSkills: () => { throw new Error('no installer'); }, log: { info() {}, warn: line => logged.push(line) }, schedule: fn => fn() });
  assert.deepEqual(broken.apply('start'), { skipped: 'no-installer' });
  const angry = wantedModule.createAgentSkillsWanted({ db: box.db, getSkills: () => ({ ensureSkill: () => { throw new Error('disk on fire'); }, removeSkill: () => { throw new Error('disk on fire'); } }), log: { info() {}, warn: line => logged.push(line) }, schedule: fn => fn() });
  assert.equal(angry.apply('start').results.browser.action, 'failed');
  assert.doesNotThrow(() => angry.scheduleApply('sync'));
});

test('the installer records the T-Agent version that wrote a copy', () => {
  const box = sandbox();
  box.installer.install('tcli');
  const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'VERSION.json'), 'utf8')).app_version;
  assert.equal(box.installer.list().skills.find(skill => skill.name === 'tcli').claude.version, version);
  fs.writeFileSync(box.file('tcli'), 'edited\n');
  assert.equal(box.installer.list().skills.find(skill => skill.name === 'tcli').claude.version, null, 'an edited copy has no known version');
  assert.equal(box.installer.list().skills.find(skill => skill.name === 'browser').claude.version, null);
});

// ---- The routes ----

function request(base, method, route, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(base + route);
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ method, hostname: url.hostname, port: url.port, path: url.pathname, headers: { 'X-Requested-With': 'XMLHttpRequest', ...(data ? { 'Content-Type': 'application/json' } : {}) } }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('routes: GET and PUT /wanted, and the list carries the choice and the last result per skill', async () => {
  const box = sandbox();
  const app = express();
  app.use(express.json());
  app.use('/api/agent-skills', createAgentSkillsRouter({ getService: () => box.installer, getWanted: () => box.wanted, requireAuth: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/agent-skills`;
  try {
    assert.deepEqual((await request(base, 'GET', '/wanted')).body, { configured: false, skills: {}, last: {}, applied_at: null });
    const put = await request(base, 'PUT', '/wanted', { skills: { tcli: true } });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.skills, { tcli: true });
    assert.equal(put.body.last.tcli.action, 'installed');
    assert.ok(fs.existsSync(box.file('tcli')), 'the save is applied to this machine');
    for (const bad of [{}, { skills: {} }, { skills: { nope: true } }, { skills: { tcli: 'yes' } }]) {
      const answer = await request(base, 'PUT', '/wanted', bad);
      assert.equal(answer.status, 400);
      assert.equal(answer.body.error, 'AGENT_SKILLS_WANTED_INVALID');
    }
    const list = (await request(base, 'GET', '/')).body;
    assert.equal(list.wanted.configured, true);
    assert.deepEqual(list.skills.map(skill => [skill.name, skill.wanted]), [['t-attention', null], ['tcli', true], ['browser', null]]);
    assert.equal(list.skills[1].last.action, 'installed');
    assert.equal(list.skills[1].claude.installed, true);
    assert.equal((await request(base, 'POST', '/tcli/install')).status, 200, 'the manual install still works');
  } finally { server.close(); }
});

test('the list still answers when the shared choice cannot be read', async () => {
  const box = sandbox();
  const app = express();
  app.use('/api/agent-skills', createAgentSkillsRouter({ getService: () => box.installer, getWanted: () => { throw new Error('no database'); }, requireAuth: (req, res, next) => next() }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const list = (await request(`http://127.0.0.1:${server.address().port}/api/agent-skills`, 'GET', '/')).body;
    assert.deepEqual(list.skills.map(skill => skill.name), ['t-attention', 'tcli', 'browser']);
    assert.equal(list.wanted, undefined);
  } finally { console.warn = warn; server.close(); }
});
