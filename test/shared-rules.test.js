// Shared rules (services/shared-rules.js, routes/shared-rules.js, docs/design/shared-rules.md): the stored text and its checks, writing it on this
// machine (the notice, the import line in CLAUDE.md, symlinks, the replaced copies, a hand edit put back), the settings sync adapter, carrying over the
// removed rules and skills sync, and the routes. Every folder is a throwaway one: nothing of the real ~/.claude or ~/.tagent is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const rules = require('../services/shared-rules');
const syncStore = require('../services/settings-sync-store');
const { createSharedRulesRouter } = require('../routes/shared-rules');

const temps = [];
test.after(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const EMPTY = sha('');

function sandbox({ env = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-shared-rules-'));
  temps.push(root);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const data = path.join(root, 'data');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const logged = [];
  const scheduled = [];
  let clock = Date.parse('2026-12-05T10:00:00Z');
  const service = rules.createSharedRules({
    db, env, home, dataDir: data, log: { info: line => logged.push(line), warn: line => logged.push(line) }, schedule: fn => scheduled.push(fn), now: () => (clock += 1000),
  });
  const claude = path.join(home, '.config', 't-agent', 'claude');
  const file = path.join(claude, 'shared', 'CLAUDE.shared.md');
  const md = path.join(claude, 'CLAUDE.md');
  const replaced = () => (fs.existsSync(path.join(data, 'shared-rules', 'replaced')) ? fs.readdirSync(path.join(data, 'shared-rules', 'replaced')).sort() : []);
  const read = target => fs.readFileSync(target, 'utf8');
  return { root, home, data, db, service, claude, file, md, logged, scheduled, replaced, read };
}
const IMPORT = file => `@${file}`; // the Claude home of the sandbox is not ~/.claude, so the import names the absolute path
const written = content => `${rules.NOTICE}\n\n${content}`;

// ---- Nothing saved yet ----

test('nothing saved: the editor starts from this machine\'s file without a notice, and nothing is written', () => {
  const box = sandbox();
  let view = box.service.view();
  assert.equal(view.configured, false);
  assert.equal(view.content, '');
  assert.equal(view.content_revision, EMPTY);
  assert.equal(view.path, box.file);
  assert.equal(view.import_line, IMPORT(box.file));
  assert.equal(view.import_line_present, false);
  assert.deepEqual(box.service.apply('start'), { skipped: 'no-value' });
  assert.equal(fs.existsSync(box.claude), false, 'no folder is made');

  fs.mkdirSync(path.dirname(box.file), { recursive: true });
  fs.writeFileSync(box.file, '<!-- Synced by T-Agent from Home Mac. Edit it on Home Mac or in the T-Agent page (Settings > Connection > Rules and skills sync); changes made here are replaced. -->\n\n# Rules\n');
  view = box.service.view();
  assert.equal(view.content, '# Rules\n', 'the old receiver notice is not part of the text');
  assert.equal(view.content_revision, sha('# Rules\n'));
  assert.equal(rules.exportForSync({ db: box.db }), null);
});

test('a ~/.claude home imports the file through ~/', () => {
  const home = '/Users/me';
  assert.equal(rules.layout({ env: { CLAUDE_CONFIG_DIR: '/Users/me/.claude' }, home }).importLine, '@~/.claude/shared/CLAUDE.shared.md');
  assert.equal(rules.layout({ env: { CLAUDE_CONFIG_DIR: '/opt/claude' }, home }).importLine, '@/opt/claude/shared/CLAUDE.shared.md');
});

// ---- Saving ----

test('save checks the body, the size and the revision the editor started from', () => {
  const box = sandbox();
  const code = fn => { try { fn(); } catch (error) { return [error.statusCode, error.code, error.extra]; } return null; };
  assert.deepEqual(code(() => box.service.save(null)), [400, 'SHARED_RULES_INVALID', { field: 'body' }]);
  assert.deepEqual(code(() => box.service.save({ content: 5, base_revision: EMPTY })), [400, 'SHARED_RULES_INVALID', { field: 'content' }]);
  assert.deepEqual(code(() => box.service.save({ content: 'x', base_revision: 'r1' })), [400, 'SHARED_RULES_INVALID', { field: 'base_revision' }]);
  assert.deepEqual(code(() => box.service.save({ content: 'a\0b', base_revision: EMPTY })), [400, 'SHARED_RULES_INVALID', { field: 'content', reason: 'nul' }]);
  assert.deepEqual(code(() => box.service.save({ content: 'a\ud800b', base_revision: EMPTY })), [400, 'SHARED_RULES_INVALID', { field: 'content', reason: 'utf8' }]);
  assert.deepEqual(code(() => box.service.save({ content: 'x'.repeat(rules.MAX_BYTES + 1), base_revision: EMPTY })), [413, 'SHARED_RULES_TOO_LARGE', { max_bytes: rules.MAX_BYTES }]);
  assert.equal(rules.exportForSync({ db: box.db }), null, 'nothing was stored');

  box.service.save({ content: 'One.\n', base_revision: EMPTY });
  const stale = code(() => box.service.save({ content: 'Two.\n', base_revision: EMPTY }));
  assert.deepEqual(stale, [409, 'SHARED_RULES_CHANGED', { current: { content: 'One.\n', content_revision: sha('One.\n') } }]);
  assert.equal(box.service.view().content, 'One.\n');
});

test('save stores the text, tells the sync, writes the file with its notice and adds the import line once', () => {
  const box = sandbox();
  fs.mkdirSync(box.claude, { recursive: true });
  fs.writeFileSync(box.md, '# My own rules\n\nKeep these.\n');
  fs.chmodSync(box.md, 0o600);
  const changed = [];
  const off = syncStore.onSettingChanged(group => changed.push(group));
  try {
    const view = box.service.save({ content: '# Shared\n\nShort sentences.\n', base_revision: EMPTY });
    assert.equal(view.configured, true);
    assert.equal(view.content, '# Shared\n\nShort sentences.\n');
    assert.equal(view.import_line_present, true);
    assert.equal(view.last.action, 'written');
    assert.deepEqual(changed, ['shared-rules']);
  } finally { off(); }
  assert.deepEqual(rules.exportForSync({ db: box.db }), { content: '# Shared\n\nShort sentences.\n' });
  assert.equal(box.read(box.file), written('# Shared\n\nShort sentences.\n'));
  assert.equal(box.read(box.md), `${rules.IMPORT_COMMENT}\n${IMPORT(box.file)}\n\n# My own rules\n\nKeep these.\n`, 'the rest of CLAUDE.md stays');
  assert.equal(fs.statSync(box.md).mode & 0o777, 0o600, 'CLAUDE.md keeps its mode');
  assert.deepEqual(box.replaced(), [], 'there was no text to keep');

  // The same text again writes nothing; a new text keeps the one it replaces.
  assert.deepEqual(box.service.apply('start'), { action: 'unchanged' });
  box.service.save({ content: 'Newer.\n', base_revision: sha('# Shared\n\nShort sentences.\n') });
  assert.equal(box.read(box.file), written('Newer.\n'));
  assert.equal(box.read(box.md).split(IMPORT(box.file)).length, 2, 'the import line is there once');
  const kept = box.replaced();
  assert.equal(kept.length, 1);
  assert.equal(box.read(path.join(box.data, 'shared-rules', 'replaced', kept[0])), written('# Shared\n\nShort sentences.\n'));
  assert.equal(fs.statSync(path.join(box.data, 'shared-rules', 'replaced', kept[0])).mode & 0o777, 0o600);
});

test('a missing CLAUDE.md is created, and the old sync\'s comment above the import line is replaced', () => {
  const box = sandbox();
  box.service.save({ content: 'A.\n', base_revision: EMPTY });
  assert.equal(box.read(box.md), `${rules.IMPORT_COMMENT}\n${IMPORT(box.file)}\n`);

  const other = sandbox();
  fs.mkdirSync(other.claude, { recursive: true });
  fs.writeFileSync(other.md, `${rules.OLD_IMPORT_COMMENT}\n${IMPORT(other.file)}\n\n# Mine\n`);
  other.service.save({ content: 'A.\n', base_revision: EMPTY });
  assert.equal(other.read(other.md), `${rules.IMPORT_COMMENT}\n${IMPORT(other.file)}\n\n# Mine\n`);
  assert.equal(rules.withImportLine('x\n@a\n', '@a'), 'x\n@a\n', 'a line the person placed is left where it is');
});

test('a hand edit of the file is kept in a copy and put back at the next start', () => {
  const box = sandbox();
  box.service.save({ content: 'Shared.\n', base_revision: EMPTY });
  fs.writeFileSync(box.file, `${rules.NOTICE}\n\nEdited by hand.\n`);
  const result = box.service.start();
  assert.equal(result.action, 'written');
  assert.equal(box.read(box.file), written('Shared.\n'));
  assert.equal(box.read(result.replaced), `${rules.NOTICE}\n\nEdited by hand.\n`);
  assert.equal(box.service.view().last.replaced, result.replaced);
});

test('only the 20 newest replaced copies are kept', () => {
  const box = sandbox();
  let revision = EMPTY;
  for (let i = 0; i < 24; i += 1) revision = box.service.save({ content: `Text ${i}.\n`, base_revision: revision }).content_revision;
  const kept = box.replaced();
  assert.equal(kept.length, 20);
  assert.equal(box.read(path.join(box.data, 'shared-rules', 'replaced', kept.at(-1))), written('Text 22.\n'));
});

test('symlinked files are written through; a link that points nowhere fails without throwing', () => {
  const box = sandbox();
  const dotfiles = path.join(box.root, 'dotfiles');
  fs.mkdirSync(dotfiles);
  fs.writeFileSync(path.join(dotfiles, 'CLAUDE.md'), '# Dotfiles\n');
  fs.mkdirSync(box.claude, { recursive: true });
  fs.symlinkSync(path.join(dotfiles, 'CLAUDE.md'), box.md);
  box.service.save({ content: 'A.\n', base_revision: EMPTY });
  assert.ok(fs.lstatSync(box.md).isSymbolicLink(), 'the link stays');
  assert.match(box.read(path.join(dotfiles, 'CLAUDE.md')), /# Dotfiles/);
  assert.match(box.read(path.join(dotfiles, 'CLAUDE.md')), new RegExp(`^${rules.IMPORT_COMMENT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  fs.rmSync(box.file);
  fs.symlinkSync(path.join(box.root, 'nowhere.md'), box.file);
  const view = box.service.save({ content: 'B.\n', base_revision: sha('A.\n') });
  assert.equal(view.last.action, 'failed');
  assert.equal(view.last.code, 'SHARED_RULES_FILE_UNSAFE');
  assert.equal(rules.exportForSync({ db: box.db }).content, 'B.\n', 'the text is stored all the same, for the other devices');
  assert.ok(box.logged.some(line => /\[shared-rules\] the shared rules could not be written \(save\) \[SHARED_RULES_FILE_UNSAFE\]/.test(line)));
  assert.equal(fs.existsSync(path.join(box.root, 'nowhere.md')), false, 'nothing was made at the link\'s target');
});

// ---- The settings sync ----

test('the sync adapter stores a valid text, writes it here later, and refuses anything else', () => {
  const box = sandbox();
  rules.setSharedRules(box.service);
  try {
    rules.importFromSync({ db: box.db }, 'owner', { content: 'From K01.\n' });
    assert.deepEqual(rules.exportForSync({ db: box.db }), { content: 'From K01.\n' });
    assert.equal(fs.existsSync(box.file), false, 'not inside the sync call');
    assert.equal(box.scheduled.length, 1);
    box.scheduled.shift()();
    assert.equal(box.read(box.file), written('From K01.\n'));
    for (const bad of ['text', { content: 5 }, { content: 'a\0b' }, { content: 'x'.repeat(rules.MAX_BYTES + 1) }, []]) {
      assert.throws(() => rules.importFromSync({ db: box.db }, 'owner', bad), /INVALID_SYNC_VALUE/);
    }
    assert.deepEqual(rules.exportForSync({ db: box.db }), { content: 'From K01.\n' }, 'a bad value changes nothing');
    rules.importFromSync({ db: box.db }, 'owner', null);
    assert.equal(rules.exportForSync({ db: box.db }), null);
    box.scheduled.shift()();
    assert.equal(box.read(box.file), written('From K01.\n'), 'a cleared value leaves the file as it is');
  } finally { rules.setSharedRules(null); }
});

// ---- Carrying over the removed rules and skills sync ----

test('the former source carries its shared rules file over once; the old row goes on every machine', () => {
  const source = sandbox();
  fs.mkdirSync(path.dirname(source.file), { recursive: true });
  fs.writeFileSync(source.file, '# Shared rules\n\nFrom the source.\n');
  syncStore.writeState(source.db, rules.OLD_KEY, { role: 'source', skills: ['deploy'] });
  const changed = [];
  const off = syncStore.onSettingChanged(group => changed.push(group));
  try { assert.equal(source.service.start().action, 'written'); } finally { off(); }
  assert.deepEqual(changed, ['shared-rules']);
  assert.deepEqual(rules.exportForSync({ db: source.db }), { content: '# Shared rules\n\nFrom the source.\n' });
  assert.equal(syncStore.readState(source.db, rules.OLD_KEY), null);
  assert.equal(source.read(source.file), written('# Shared rules\n\nFrom the source.\n'));
  assert.deepEqual(source.replaced(), [], 'the same text: nothing to keep');
  assert.deepEqual(source.service.carryOver(), { carried: false }, 'only once');

  // A receiver keeps its old file until the shared text arrives, and does not share its copy.
  const receiver = sandbox();
  fs.mkdirSync(path.dirname(receiver.file), { recursive: true });
  fs.writeFileSync(receiver.file, '<!-- Synced by T-Agent from Home Mac. -->\n\nOld copy.\n');
  syncStore.writeState(receiver.db, rules.OLD_KEY, { role: 'receive', following: { name: 'Home Mac' } });
  assert.deepEqual(receiver.service.start(), { skipped: 'no-value' });
  assert.equal(rules.exportForSync({ db: receiver.db }), null);
  assert.equal(syncStore.readState(receiver.db, rules.OLD_KEY), null);
  assert.equal(receiver.read(receiver.file), '<!-- Synced by T-Agent from Home Mac. -->\n\nOld copy.\n');

  // A source on an engine that already has a shared text keeps the shared text.
  const late = sandbox();
  fs.mkdirSync(path.dirname(late.file), { recursive: true });
  fs.writeFileSync(late.file, 'Mine.\n');
  syncStore.writeState(late.db, rules.KEY, { content: 'Shared already.\n' });
  syncStore.writeState(late.db, rules.OLD_KEY, { role: 'source' });
  late.service.start();
  assert.deepEqual(rules.exportForSync({ db: late.db }), { content: 'Shared already.\n' });
  assert.equal(late.read(late.file), written('Shared already.\n'));
  assert.equal(late.read(path.join(late.data, 'shared-rules', 'replaced', late.replaced()[0])), 'Mine.\n', 'its own text is kept in a copy');
});

// ---- The routes ----

test('routes: GET and PUT /api/shared-rules, with the errors as codes', async () => {
  const box = sandbox();
  const pass = (req, res, next) => next();
  const app = express();
  app.use('/api/shared-rules', createSharedRulesRouter({ getService: () => box.service, requireAuth: pass, clientOrigin: pass }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/api/shared-rules`;
  const call = async (method, body) => {
    const response = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return [response.status, await response.json()];
  };
  try {
    const [status, first] = await call('GET');
    assert.equal(status, 200);
    assert.equal(first.configured, false);
    const [saved, view] = await call('PUT', { content: 'Hello.\n', base_revision: first.content_revision });
    assert.equal(saved, 200);
    assert.equal(view.content, 'Hello.\n');
    assert.deepEqual(await call('PUT', { content: 'Again.\n', base_revision: first.content_revision }), [409, { error: 'SHARED_RULES_CHANGED', current: { content: 'Hello.\n', content_revision: sha('Hello.\n') } }]);
    assert.deepEqual(await call('PUT', { content: 7, base_revision: view.content_revision }), [400, { error: 'SHARED_RULES_INVALID', field: 'content' }]);
    assert.deepEqual(await call('PUT', { content: 'x'.repeat(rules.MAX_BYTES + 1), base_revision: view.content_revision }), [413, { error: 'SHARED_RULES_TOO_LARGE', max_bytes: rules.MAX_BYTES }]);
    assert.deepEqual(await call('PUT', JSON.stringify({ content: '"'.repeat(1024 * 1024) })), [413, { error: 'SHARED_RULES_TOO_LARGE', max_bytes: rules.MAX_BYTES }], 'a body over the parser limit');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('the shared rules are a core setting: the main engine answers both routes, and its second router holds them', () => {
  const table = require('../lib/main-settings-routes');
  assert.ok(table.TABLE.some(entry => entry.method === 'GET' && entry.group === 'shared-rules' && entry.path.test('/shared-rules')));
  assert.ok(table.TABLE.some(entry => entry.method === 'PUT' && entry.group === 'shared-rules' && entry.path.test('/shared-rules')));
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const inner = server.slice(server.indexOf('mainSettings.createInnerApp(['), server.indexOf(']));', server.indexOf('mainSettings.createInnerApp([')));
  // Every page path of the table is mounted in the main engine's second copy of the routers, or a forwarded request would find nothing there.
  const prefixes = [...inner.matchAll(/\['(\/[^']+)'/g)].map(match => match[1]);
  for (const entry of table.TABLE) {
    const sample = entry.path.source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/');
    const first = `/${sample.split('/')[1]}`;
    assert.ok(prefixes.some(prefix => first === prefix || first.startsWith(prefix) || prefix.startsWith(first)), `${entry.method} ${entry.path} is mounted for the main engine`);
  }
});
