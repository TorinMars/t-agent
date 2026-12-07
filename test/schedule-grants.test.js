// Schedule grants ("Schedule grants" in docs/design/attention-schedule-runs.md): the service (services/schedule-grants.js: the table, the derived token, ensure
// and revoke, the scopes, the last use, the refusals of an open run), the credential check of the local relays (lib/terminal-relay-auth.js: a grant, a hook
// token of a deleted terminal, the list of failures), each relay with a grant (oss, mindmap, notify, site, browser; peer-fs, open-link and the agent
// compatibility relay refuse it), tcli with TA_SCHEDULE_TOKEN, and the redaction of a token.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const Database = require('better-sqlite3');
const {
  createScheduleGrants, ensureGrantsTable, hashScript, maskTokens, cleanScopes, cleanRequest, SCOPES, SECRET_KEY, TOKEN_LIKE,
} = require('../services/schedule-grants');
const auth = require('../lib/terminal-relay-auth');
const { createMindmapService } = require('../services/mindmap');
const { createMindmapRelayRouter } = require('../routes/tcli-mindmap');
const { createNotifyRelayRouter } = require('../routes/tcli-notify');
const { createSiteRelayRouter } = require('../routes/browser-sites');
const { createTcliRelayRouter } = require('../routes/tcli');
const { createPeerFsRelayRouter } = require('../routes/peer-fs');
const { createOpenLinkRelayRouter } = require('../routes/open-link');
const { createDeepSeekCompatRouter } = require('../routes/deepseek-compat');
const { redactDeep, scanText } = require('../lib/browser-redact');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const OWNER = 'engine-a';
const SCRIPT = hashScript('echo hello');
const HOOK = 'c'.repeat(64);

function database() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT, user_id TEXT);
    CREATE TABLE task_terminals (task_id INTEGER NOT NULL, terminal_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', PRIMARY KEY (task_id, terminal_id));
    CREATE TABLE task_default_terminal_removed (task_id INTEGER PRIMARY KEY);
  `);
  db.prepare("INSERT INTO tasks (id, title, user_id) VALUES (12, 'Nightly work', 'owner')").run();
  return db;
}
const issue = (grants, overrides = {}) => grants.ensure({ ownerInstance: OWNER, itemId: 5, itemTitle: 'Nightly', taskId: 12, scriptHash: SCRIPT, ...overrides });

// ---------- The service ----------

test('a grant is issued with all four scopes, its token is derived and never stored, and it works again after a restart', () => {
  const db = database();
  const grants = createScheduleGrants({ db });
  const { change, grant } = issue(grants);
  assert.equal(change, 'issued');
  assert.deepEqual(grant.scopes, ['browser', 'oss', 'notify', 'mindmap']);
  assert.match(grant.id, /^g_[0-9a-f]{16}$/);
  const token = grants.tokenFor(grant.id);
  assert.match(token, /^tsg_g_[0-9a-f]{16}_[0-9a-f]{64}$/);
  assert.equal(grants.verify(token).grant.id, grant.id);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM schedule_grants').all()).includes(token.slice(-64)), false, 'the table holds no token');
  assert.equal(JSON.stringify(grant).includes(token.slice(-64)), false, 'the page shape holds no token');
  // A new service on the same database has the same secret, so the same token.
  assert.equal(createScheduleGrants({ db }).tokenFor(grant.id), token);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM engine_identity WHERE key = ?').get(SECRET_KEY).n, 1);
  // Another engine (another secret) does not know it; a changed token is invalid.
  assert.equal(createScheduleGrants({ db: database() }).verify(token).error, 'GRANT_INVALID');
  assert.equal(grants.verify(`${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`).error, 'GRANT_INVALID');
  assert.equal(grants.verify('tsg_g_0000000000000000_' + '0'.repeat(64)).error, 'GRANT_INVALID');
  assert.equal(grants.verify('nonsense').error, 'GRANT_INVALID');
  assert.equal(grants.verify(undefined).error, 'GRANT_INVALID');
});

test('ensure: the same script is unchanged, a title or scope change updates, a changed script replaces and revokes the old grant', () => {
  const grants = createScheduleGrants({ db: database() });
  const first = issue(grants).grant;
  assert.equal(issue(grants).change, 'unchanged');
  assert.equal(issue(grants).grant.id, first.id);
  const renamed = issue(grants, { itemTitle: 'Nightly job', scopes: ['oss'] });
  assert.deepEqual([renamed.change, renamed.grant.id, renamed.grant.scopes, renamed.grant.item_title], ['updated', first.id, ['oss'], 'Nightly job']);
  const changed = issue(grants, { scriptHash: hashScript('echo other'), scopes: ['oss'] });
  assert.equal(changed.change, 'replaced');
  assert.notEqual(changed.grant.id, first.id);
  const old = grants.verify(grants.tokenFor(first.id));
  assert.equal(old.error, 'GRANT_REVOKED');
  assert.equal(old.grant.revoked_reason, 'The script changed');
  assert.equal(grants.forItem(OWNER, 5).id, changed.grant.id, 'the active one is the newest');
  // Another task of the script is a new grant too.
  assert.equal(issue(grants, { scriptHash: hashScript('echo other'), taskId: 13 }).change, 'replaced');
});

test('revoke: the token stays known (a clear error), a plain save does not undo a revoke by the person, "Issue a new one" does', () => {
  const grants = createScheduleGrants({ db: database() });
  const { grant } = issue(grants);
  const revoked = grants.revokeItem(OWNER, 5, grants.REVOKED_BY_PERSON);
  assert.deepEqual([revoked.id, revoked.revoked_reason], [grant.id, 'Revoked by you']);
  assert.equal(grants.revokeItem(OWNER, 5, 'again'), null, 'nothing active is left');
  const token = grants.tokenFor(grant.id);
  assert.equal(grants.verify(token).error, 'GRANT_REVOKED');
  const saved = issue(grants);
  assert.equal(saved.change, 'unchanged');
  assert.equal(saved.grant.revoked_at !== null, true, 'a save does not bring a revoked grant back');
  const again = issue(grants, { force: true });
  assert.equal(again.change, 'issued');
  assert.equal(grants.verify(grants.tokenFor(again.grant.id)).grant.id, again.grant.id);
  assert.equal(grants.forItem(OWNER, 5).id, again.grant.id);
  // Any other end gets a new grant on the next save (a script that was removed and put back).
  grants.revokeItem(OWNER, 5, 'The script was removed');
  assert.equal(issue(grants).change, 'issued');
});

test('last use is written at most once a minute; the scopes decide; a refusal is kept and reaches the open run only', () => {
  let clock = Date.parse('2026-12-07T10:00:00Z');
  const grants = createScheduleGrants({ db: database(), now: () => new Date(clock) });
  const { grant } = issue(grants, { scopes: ['browser', 'notify'] });
  assert.equal(grants.allows(grant, 'browser'), true);
  assert.equal(grants.allows(grant, 'oss'), false);
  assert.equal(grants.allows(grant, null), false);
  assert.equal(grants.noteUse(grant.id, 'browser'), true);
  clock += 30_000;
  assert.equal(grants.noteUse(grant.id, 'notify'), false);
  assert.deepEqual([grants.get(grant.id).last_used_at, grants.get(grant.id).last_used_scope], ['2026-12-07T10:00:00.000Z', 'browser']);
  clock += 31_000;
  assert.equal(grants.noteUse(grant.id, 'notify'), true);
  assert.equal(grants.get(grant.id).last_used_scope, 'notify');
  grants.noteRefusal(grant.id, { code: 'TCLI_GRANT_SCOPE', scope: 'oss', message: 'Not allowed' });
  assert.equal(grants.get(grant.id).last_refusal.code, 'TCLI_GRANT_SCOPE');
  assert.deepEqual(grants.endRun(grant.id), [], 'no run was open: the refusal is on the grant only');
  grants.beginRun(grant.id);
  grants.noteRefusal(grant.id, { code: 'TCLI_GRANT_SCOPE', scope: 'oss', message: 'Not allowed\nhere' });
  assert.equal(grants.runOpen(grant.id), true);
  const refusals = grants.endRun(grant.id);
  assert.deepEqual(refusals.map(entry => [entry.code, entry.scope, entry.message]), [['TCLI_GRANT_SCOPE', 'oss', 'Not allowed here']]);
  assert.equal(grants.runOpen(grant.id), false);
});

test('prune keeps the newest three revoked grants of an item and drops old revoked ones; a database from an older schema gets the table', () => {
  let clock = Date.parse('2026-12-07T10:00:00Z');
  const db = database();
  const grants = createScheduleGrants({ db, now: () => new Date(clock) });
  for (let index = 0; index < 6; index += 1) { issue(grants, { force: true }); clock += 1000; }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schedule_grants').get().n, 4, 'one active and three revoked');
  grants.revokeItem(OWNER, 5, 'The scheduled task was deleted');
  clock += 31 * 24 * 3600 * 1000;
  grants.prune();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schedule_grants').get().n, 0);
  const bare = new Database(':memory:');
  bare.exec('CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME)');
  ensureGrantsTable(bare);
  ensureGrantsTable(bare);
  assert.equal(bare.prepare('SELECT COUNT(*) AS n FROM schedule_grants').get().n, 0);
  assert.ok(bare.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_schedule_grants_item'").get());
});

test('bodies are checked: scopes, ids and the script hash', () => {
  assert.deepEqual(cleanScopes(['mindmap', 'oss', 'oss']), ['oss', 'mindmap']);
  assert.equal(cleanScopes(undefined), null);
  assert.throws(() => cleanScopes(['browser', 'everything']), { code: 'VALIDATION_FAILED' });
  assert.throws(() => cleanScopes('oss'), { code: 'VALIDATION_FAILED' });
  const good = { owner_instance: OWNER, item_id: 5, item_title: 'A\nB', task_id: 12, script_hash: SCRIPT, scopes: ['oss'], force: true };
  assert.deepEqual(cleanRequest(good), { ownerInstance: OWNER, itemId: 5, itemTitle: 'A B', taskId: 12, scriptHash: SCRIPT, scopes: ['oss'], force: true });
  for (const bad of [{}, { ...good, owner_instance: '../x' }, { ...good, item_id: 0 }, { ...good, task_id: 'x' }, { ...good, script_hash: 'abc' }]) {
    assert.throws(() => cleanRequest(bad), { code: 'VALIDATION_FAILED' });
  }
  assert.deepEqual(SCOPES, ['browser', 'oss', 'notify', 'mindmap']);
});

test('a token is masked in any text, and in the run log filter and the browser redaction', () => {
  const grants = createScheduleGrants({ db: database() });
  const token = grants.tokenFor(issue(grants).grant.id);
  assert.equal(maskTokens(`before ${token} after`).includes(token.slice(-64)), false);
  assert.equal(`x ${token} y`.match(TOKEN_LIKE).length, 1);
  assert.equal(scanText(`TA_SCHEDULE_TOKEN=${token}`).includes(token.slice(-64)), false);
  assert.equal(JSON.stringify(redactDeep({ output: `echo ${token}`, nested: [{ text: token }] })).includes(token.slice(-64)), false);
  const { redactLine } = require('../lib/attention-run-log');
  assert.equal(redactLine(`token is ${token}`).includes(token.slice(-64)), false);
});

// ---------- The credential check ----------

const fakeReq = headers => ({ get: name => headers[name.toLowerCase()], socket: { remoteAddress: '127.0.0.1' }, headers });
const hook = (task = '12', terminal = 'term-a', token = HOOK) => ({ 'x-t-agent-task': task, 'x-t-agent-terminal': terminal, 'x-t-agent-token': token });
const verifyToken = (task, terminal, token) => token === HOOK;

test('a hook token works while its terminal exists: a row, the default terminal, a delete-later session, and not after a real delete (R8)', () => {
  const db = database();
  auth.authFailures.reset();
  const check = (terminal, relay = 'oss') => auth.verifyTerminalRequest(fakeReq(hook('12', terminal)), { db, verifyToken, relay, scope: 'oss' });
  db.prepare("INSERT INTO task_terminals (task_id, terminal_id, title) VALUES (12, 'term-a', 'A')").run();
  assert.equal(check('term-a').terminalId, 'term-a');
  assert.equal(check('default').terminalId, 'default', 'the default terminal has no row and counts while it is not removed');
  // A session marked delete-later keeps its row until the deadline, and an undone one never lost it: both still work.
  assert.equal(check('term-a').error, undefined);
  // Deleted for real: the row is gone.
  db.prepare("DELETE FROM task_terminals WHERE terminal_id = 'term-a'").run();
  const gone = check('term-a');
  assert.deepEqual([gone.error, gone.detail], ['AUTH_INVALID', 'terminal-gone']);
  const shown = auth.refusal(gone);
  assert.deepEqual([shown.status, shown.code], [403, 'TCLI_AUTH_INVALID']);
  assert.match(shown.message, /its terminal was deleted.*scheduled task/);
  // The default terminal removed from the task.
  db.prepare('INSERT INTO task_default_terminal_removed (task_id) VALUES (12)').run();
  assert.equal(check('default').error, 'AUTH_INVALID');
  // A stopped session keeps its row: nothing here looks at whether it runs.
  db.prepare("INSERT INTO task_terminals (task_id, terminal_id, title) VALUES (12, 'stopped-1', 'S')").run();
  assert.equal(check('stopped-1').error, undefined);
  // The failures are listed, never with a token.
  const list = auth.authFailures.snapshot();
  assert.equal(list.count, 2);
  assert.equal(list.recent[0].code, 'TCLI_AUTH_INVALID');
  assert.equal(JSON.stringify(list).includes(HOOK), false);
  // A wrong token, a missing header and an unknown task.
  assert.equal(auth.verifyTerminalRequest(fakeReq(hook('12', 'term-a', 'bad')), { db, verifyToken }).error, 'AUTH_INVALID');
  assert.equal(auth.verifyTerminalRequest(fakeReq({ 'x-t-agent-task': '12' }), { db, verifyToken }).error, 'AUTH_REQUIRED');
  assert.equal(auth.verifyTerminalRequest(fakeReq(hook('99')), { db, verifyToken }).error, 'AUTH_INVALID');
});

test('the failure list keeps the last 50, counts all, and logs at most one line a minute', () => {
  let clock = Date.parse('2026-12-07T10:00:00Z');
  const lines = [];
  const failures = auth.createAuthFailures({ now: () => clock, log: line => lines.push(line) });
  for (let index = 0; index < 60; index += 1) failures.record({ relay: 'oss', code: 'TCLI_AUTH_INVALID', taskId: index, terminalId: 't' });
  const snapshot = failures.snapshot();
  assert.deepEqual([snapshot.count, snapshot.recent.length, snapshot.recent[0].task_id, snapshot.recent[49].task_id], [60, 50, '59', '10']);
  assert.equal(lines.length, 1, 'one line for a burst');
  assert.match(lines[0], /oss relay \(TCLI_AUTH_INVALID; task 0 terminal t\)/);
  clock += 61_000;
  failures.record({ relay: 'notify', code: 'TCLI_GRANT_REVOKED', grantId: 'g_0123456789abcdef', scope: 'notify' });
  assert.equal(lines.length, 2);
  assert.match(lines[1], /59 refusals since the last line|refusals since the last line/);
  assert.match(lines[1], /schedule grant g_0123456789abcdef/);
  assert.equal(failures.snapshot().recent[0].scope, 'notify');
});

test('a grant: allowed in its scope, refused outside it, revoked says the name and why, unknown is invalid; relays without a scope refuse it', () => {
  const db = database();
  const grants = createScheduleGrants({ db });
  auth.authFailures.reset();
  const { grant } = issue(grants, { scopes: ['oss'] });
  const token = grants.tokenFor(grant.id);
  const ask = (scope, header = token, relay = 'oss') => auth.verifyTerminalRequest(fakeReq({ 'x-t-agent-grant': header }), { db, verifyToken, relay, scope, grants });
  const ok = ask('oss');
  assert.deepEqual([ok.grant.id, ok.terminalId, ok.task.id], [grant.id, grant.id, 12]);
  assert.ok(grants.get(grant.id).last_used_at, 'the use is noted');
  const wrongScope = ask('mindmap', token, 'mindmap');
  assert.equal(wrongScope.error, 'GRANT_SCOPE');
  const shown = auth.refusal(wrongScope);
  assert.deepEqual([shown.status, shown.code, shown.message], [403, 'TCLI_GRANT_SCOPE', 'The scheduled task “Nightly” is not allowed to use mindmap']);
  assert.equal(ask(null, token, 'peer-fs').error, 'GRANT_SCOPE', 'a relay without a scope refuses a grant');
  assert.match(auth.refusal(ask(null, token, 'peer-fs')).message, /not allowed to use the peer-fs relay/);
  assert.equal(ask('oss', 'tsg_g_0000000000000000_' + '0'.repeat(64)).error, 'GRANT_INVALID');
  assert.equal(auth.refusal({ error: 'GRANT_INVALID' }).code, 'TCLI_GRANT_INVALID');
  grants.revokeItem(OWNER, 5, 'The scheduled task was deleted');
  const revoked = ask('oss');
  assert.equal(revoked.error, 'GRANT_REVOKED');
  assert.equal(auth.refusal(revoked).message, 'The authorization of the scheduled task “Nightly” was revoked: the scheduled task was deleted');
  const list = auth.authFailures.snapshot();
  assert.equal(list.count, 5);
  assert.equal(JSON.stringify(list).includes(token.slice(-64)), false);
  // A grant is only taken from this machine: the relays check it before verifyTerminalRequest (isTerminalRequest sees the header).
  assert.equal(auth.isTerminalRequest({ get: name => ({ 'x-t-agent-grant': token })[name] }, () => true), true);
  assert.equal(auth.isTerminalRequest({ get: name => ({ 'x-t-agent-grant': token })[name] }, () => false), false);
});

// ---------- The relays ----------

async function listen(app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  test.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
const getJson = async (url, headers) => { const response = await fetch(url, { headers }); const text = await response.text(); let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ } return { status: response.status, body }; };

async function relayEnvironment() {
  const db = database();
  db.prepare("INSERT INTO task_terminals (task_id, terminal_id, title) VALUES (12, 'term-a', 'A')").run();
  const grants = createScheduleGrants({ db });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-grants-mm-'));
  test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const sent = [];
  const notify = {
    rules: () => ({ publicUrl: '' }),
    directStatus: async () => ({ ok: true }),
    sendDirect: async message => { sent.push(message); return { sent: true }; },
  };
  const app = express();
  const common = { db, verifyToken, grants };
  app.use('/api/tcli', createMindmapRelayRouter({ ...common, service: createMindmapService({ dataDir, log: () => {} }) }));
  app.use('/api/tcli', createNotifyRelayRouter({ ...common, notify: () => notify, owner: () => 'owner' }));
  app.use('/api/tcli', createTcliRelayRouter({
    ...common, files: () => ({}), settings: () => ({ enabled: () => false }), owner: () => 'owner', linked: () => null,
  }));
  app.use('/api/tcli', createSiteRelayRouter({ ...common, sites: () => ({ list: () => [] }) }));
  app.use('/api/peer-fs', createPeerFsRelayRouter({ ...common, settings: { enabled: () => true } }));
  app.use('/api/tcli', createOpenLinkRelayRouter({ ...common, offer: () => ({ ok: true }) }));
  app.use('/api/deepseek', createDeepSeekCompatRouter({ ...common, request: () => { throw new Error('not reached'); } }));
  app.use((req, res) => res.status(418).json({ error: 'PASSED_ON' }));
  const base = await listen(app);
  return { db, grants, base, sent };
}

test('each relay takes a grant of its scope and refuses another scope, a revoked grant and an unknown one with the codes of tcli', async () => {
  const env = await relayEnvironment();
  const { grants } = env;
  const only = scope => {
    const grant = grants.ensure({ ownerInstance: OWNER, itemId: SCOPES.indexOf(scope) + 100, itemTitle: `Only ${scope}`, taskId: 12, scriptHash: SCRIPT, scopes: [scope] }).grant;
    return { 'X-T-Agent-Grant': grants.tokenFor(grant.id) };
  };
  const probes = {
    oss: `${env.base}/api/tcli/oss/list`,
    mindmap: `${env.base}/api/tcli/mindmaps`,
    notify: `${env.base}/api/tcli/notify/status`,
    browser: `${env.base}/api/tcli/site/list`,
  };
  const notRefused = result => !/^TCLI_/.test((result.body && result.body.error) || '');
  for (const [scope, url] of Object.entries(probes)) {
    assert.ok(notRefused(await getJson(url, only(scope))), `${scope}: its own grant passes the gate`);
    for (const other of SCOPES.filter(name => name !== scope)) {
      const refused = await getJson(url, only(other));
      assert.deepEqual([refused.status, refused.body.error], [403, 'TCLI_GRANT_SCOPE'], `${other} may not use ${scope}`);
      assert.match(refused.body.message, new RegExp(`Only ${other}.*not allowed to use ${scope}`));
    }
  }
  // Revoked, unknown, and a grant together with nothing else.
  const grant = grants.forItem(OWNER, 100 + SCOPES.indexOf('oss'));
  grants.revokeItem(OWNER, grant.item_id, 'The script was removed');
  const revoked = await getJson(probes.oss, { 'X-T-Agent-Grant': grants.tokenFor(grant.id) });
  assert.deepEqual([revoked.status, revoked.body.error], [403, 'TCLI_GRANT_REVOKED']);
  assert.match(revoked.body.message, /scheduled task “Only oss” was revoked: the script was removed/);
  const unknown = await getJson(probes.oss, { 'X-T-Agent-Grant': `tsg_g_${'0'.repeat(16)}_${'0'.repeat(64)}` });
  assert.deepEqual([unknown.status, unknown.body.error], [403, 'TCLI_GRANT_INVALID']);
  assert.equal(grants.get(grant.id).last_refusal.code, 'TCLI_GRANT_REVOKED', 'the refusal is kept on the grant');
  // A hook token still works next to it, and a deleted terminal's token is refused on every relay.
  const hookHeaders = { 'X-T-Agent-Task': '12', 'X-T-Agent-Terminal': 'term-a', 'X-T-Agent-Token': HOOK };
  assert.ok(notRefused(await getJson(probes.mindmap, hookHeaders)));
  env.db.prepare("DELETE FROM task_terminals WHERE terminal_id = 'term-a'").run();
  for (const url of Object.values(probes)) {
    const deleted = await getJson(url, hookHeaders);
    assert.deepEqual([deleted.status, deleted.body.error], [403, 'TCLI_AUTH_INVALID'], url);
    assert.match(deleted.body.message, /its terminal was deleted/);
  }
});

test('the peer file relay, the link relay and the agent compatibility relay never take a grant', async () => {
  const env = await relayEnvironment();
  const grant = grants => grants.ensure({ ownerInstance: OWNER, itemId: 9, itemTitle: 'Everything', taskId: 12, scriptHash: SCRIPT }).grant;
  const headers = { 'X-T-Agent-Grant': env.grants.tokenFor(grant(env.grants).id) };
  const peer = await getJson(`${env.base}/api/peer-fs/engines`, headers);
  assert.deepEqual([peer.status, peer.body && peer.body.error], [403, 'TCLI_GRANT_SCOPE']);
  const link = await fetch(`${env.base}/api/tcli/open-link`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com' }) });
  assert.equal(link.status, 403);
  assert.equal((await link.json()).error, 'TCLI_GRANT_SCOPE');
  const model = await fetch(`${env.base}/api/deepseek/v1/messages`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(model.status, 403);
});

test('a refused call reaches the open run of the grant and its note on the grant', async () => {
  const env = await relayEnvironment();
  const grant = env.grants.ensure({ ownerInstance: OWNER, itemId: 7, itemTitle: 'Watcher', taskId: 12, scriptHash: SCRIPT, scopes: ['oss'] }).grant;
  env.grants.beginRun(grant.id);
  const headers = { 'X-T-Agent-Grant': env.grants.tokenFor(grant.id) };
  assert.equal((await getJson(`${env.base}/api/tcli/mindmaps`, headers)).status, 403);
  env.grants.revokeItem(OWNER, 7, 'Revoked by you');
  assert.equal((await getJson(`${env.base}/api/tcli/oss/list`, headers)).body.error, 'TCLI_GRANT_REVOKED');
  const refusals = env.grants.endRun(grant.id);
  assert.deepEqual(refusals.map(entry => entry.code), ['TCLI_GRANT_SCOPE', 'TCLI_GRANT_REVOKED']);
  assert.match(refusals[1].message, /was revoked: revoked by you/);
});

// ---------- tcli with the grant ----------

function tcli(args, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, HOME: os.tmpdir(), ...env } });
    const out = []; const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
    child.stdin.end();
  });
}

test('tcli with TA_SCHEDULE_TOKEN sends the grant instead of the terminal headers; a scope it lacks, a revoked grant and a deleted terminal exit 2 with their message', async () => {
  const env = await relayEnvironment();
  const grant = env.grants.ensure({ ownerInstance: OWNER, itemId: 8, itemTitle: 'Mind map job', taskId: 12, scriptHash: SCRIPT, scopes: ['mindmap'] }).grant;
  const token = env.grants.tokenFor(grant.id);
  const run = (args, extra = {}) => tcli(args, { TA_SCHEDULE_TOKEN: token, TA_SCHEDULE_URL: env.base, ...extra });
  const listed = await run(['mindmap', 'list']);
  assert.equal(listed.code, 0, listed.err);
  assert.ok(env.grants.get(grant.id).last_used_at, 'the grant was used');
  // The origin also comes from the hook URL of the terminal.
  const viaHook = await tcli(['mindmap', 'list'], { TA_SCHEDULE_TOKEN: token, TA_HOOK_URL: `${env.base}/hooks/terminal-activity?task=12&terminal=term-a` });
  assert.equal(viaHook.code, 0, viaHook.err);
  // Not in its scopes.
  const files = await run(['oss', 'ls']);
  assert.equal(files.code, 2, files.out + files.err);
  assert.match(files.err, /TCLI_GRANT_SCOPE|Mind map job.*not allowed to use oss/);
  // Revoked.
  env.grants.revokeItem(OWNER, 8, 'Revoked by you');
  const revoked = await run(['mindmap', 'list']);
  assert.equal(revoked.code, 2);
  assert.match(revoked.err, /Mind map job.*was revoked: revoked by you/);
  // The token never shows in the output.
  assert.equal((listed.out + listed.err + revoked.err).includes(token.slice(-64)), false);
  // A hook token of a deleted terminal: the same exit code and a message that says what to do.
  env.db.prepare("DELETE FROM task_terminals WHERE terminal_id = 'term-a'").run();
  const deleted = await tcli(['mindmap', 'list'], { TA_HOOK_URL: `${env.base}/hooks/terminal-activity?task=12&terminal=term-a`, TA_HOOK_TOKEN: HOOK });
  assert.equal(deleted.code, 2);
  assert.match(deleted.err, /its terminal was deleted/);
});

// ---------- Settings: the failures of this machine ----------

test('GET /api/access/tcli-failures: the count, the newest 50 with the task and scheduled task titles, never a token', async () => {
  const { createAccessRouter } = require('../routes/access');
  const db = database();
  const grants = createScheduleGrants({ db });
  const { grant } = issue(grants);
  const failures = auth.createAuthFailures({ log: () => {} });
  failures.record({ relay: 'oss', code: 'TCLI_AUTH_INVALID', taskId: 12, terminalId: 'term-gone' });
  failures.record({ relay: 'mindmap', code: 'TCLI_GRANT_REVOKED', grantId: grant.id, scope: 'mindmap' });
  failures.record({ relay: 'notify', code: 'TCLI_AUTH_REQUIRED', taskId: 999, terminalId: 'x' });
  const app = express();
  app.use('/api/access', createAccessRouter({ service: () => ({}), failures, db }));
  const base = await listen(app);
  const answer = await getJson(`${base}/api/access/tcli-failures`);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.count, 3);
  assert.deepEqual(answer.body.recent.map(entry => [entry.relay, entry.code, entry.task_title, entry.schedule_title]), [
    ['notify', 'TCLI_AUTH_REQUIRED', null, null], ['mindmap', 'TCLI_GRANT_REVOKED', null, 'Nightly'], ['oss', 'TCLI_AUTH_INVALID', 'Nightly work', null],
  ]);
  assert.match(answer.body.since, /^\d{4}-\d\d-\d\dT/);
  assert.equal(JSON.stringify(answer.body).includes(HOOK), false);
  assert.equal(JSON.stringify(answer.body).includes(grants.tokenFor(grant.id).slice(-64)), false);
});
