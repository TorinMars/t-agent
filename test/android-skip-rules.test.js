// services/android-skip-rules.js and routes/android-skip-rules.js: the rule sets of the Android app (import of a file and of an address, the switches, the
// off-apps list, export, delete, the phone's bundle, the converter route that stores nothing, the daily refresh of an address set). In-memory database and
// a fake fetch (no network); the address guard has its own test (test/safe-fetch.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const { createAndroidSkipRules } = require('../services/android-skip-rules');
const { createAndroidSkipRulesRouter } = require('../routes/android-skip-rules');
const { SafeFetchError } = require('../lib/safe-fetch');
const rules = require('../lib/skip-rules');

const DAY = 24 * 60 * 60 * 1000;
const ours = (...list) => JSON.stringify({ format: rules.FORMAT, version: 1, name: 'Mine', rules: list });
const splash = (id, extra = {}) => ({ id, app: 'com.example.app', text: ['Skip'], ...extra });
const popup = (id, extra = {}) => ({ id, kind: 'popup', app: 'com.example.app', when: [{ text: 'Hi' }], click: 'back', ...extra });
const litiaotiao = (...hashes) => JSON.stringify(hashes.map(hash => ({ [hash]: JSON.stringify({ popup_rules: [{ id: 'Update', action: 'Later' }], ltt_service: 1 }) })));

function make({ fetchText, name = 'DevA', instance = 'inst-a' } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const clock = { now: 1_000_000 };
  const changes = [];
  const service = createAndroidSkipRules({ db, now: () => (clock.now += 1), deviceName: () => name, instanceId: () => instance, fetchText, settingChanged: group => changes.push(group) });
  return { db, service, clock, changes };
}
const fetchReturning = body => async url => ({ status: 200, url, body: typeof body === 'function' ? body(url) : body });

test('a file is imported as a set; the view shows it without the rules and the phone gets its enabled rules', () => {
  const { service, changes } = make();
  const set = service.importFile(ours(splash('r1'), popup('p1'), splash('r2', { enabled: false })), { fileName: 'mine.json' });
  assert.match(set.id, /^s[0-9a-f]{12}$/);
  assert.equal(set.name, 'Mine');
  assert.deepEqual(set.source, { type: 'file', file_name: 'mine.json', format: 'tagent' });
  assert.equal(set.rule_count, 3);
  assert.deepEqual(set.kinds, { splash: 2, popup: 1 });
  assert.equal(set.owner, 'inst-a');
  assert.deepEqual(changes, ['android-skip-rules'], 'the sync is told');
  const view = service.view();
  assert.equal(view.builtin.enabled, true);
  assert.equal(view.sets.length, 1);
  assert.equal('rules' in view.sets[0], false, 'the view has no rules');
  const bundle = service.bundle();
  assert.equal(bundle.format, rules.FORMAT);
  assert.equal(bundle.builtin, true);
  assert.deepEqual(bundle.rules.map(rule => rule.id), [`${set.id}.1`, `${set.id}.2`], 'a disabled rule is left out and ids carry the set');
  assert.equal(rules.validateRuleObject(bundle).ok, true, 'the bundle is a rule file of our format');
  assert.match(bundle.stamp, /^[0-9a-f]{16}$/);
});

test('the bundle changes with every switch: a set, a rule set off, the built-in rules, an app', () => {
  const { service } = make();
  const first = service.bundle().stamp;
  const set = service.importFile(ours(splash('r1')), { fileName: 'a.json' });
  const second = service.bundle().stamp;
  assert.notEqual(first, second);
  service.patch(set.id, { enabled: false });
  assert.deepEqual(service.bundle().rules, []);
  assert.notEqual(service.bundle().stamp, second);
  service.patchBuiltin({ enabled: false });
  assert.equal(service.bundle().builtin, false);
  service.patchOffApps({ add: ['com.example.app'] });
  assert.deepEqual(service.bundle().off_apps, ['com.example.app']);
});

test('errors name the rule: an invalid file stores nothing', () => {
  const { service, changes } = make();
  assert.throws(() => service.importFile(ours({ id: 'x', app: 'bad', text: ['Skip'] }), { fileName: 'a.json' }), error => {
    assert.equal(error.code, 'SKIP_RULES_INVALID');
    assert.deepEqual(error.errors, [{ index: 0, field: 'app', code: 'INVALID_VALUE', message: 'Rule 1, app: This value is not allowed' }]);
    return true;
  });
  assert.equal(service.view().sets.length, 0);
  assert.deepEqual(changes, []);
});

test('limits: ten sets, and the size of all rules together', () => {
  const { service } = make();
  for (let index = 0; index < 10; index += 1) service.importFile(ours(splash(`r${index}`)), { fileName: `f${index}.json` });
  assert.throws(() => service.importFile(ours(splash('x')), { fileName: 'more.json' }), { code: 'SKIP_RULES_TOO_MANY_SETS' });
  const other = make();
  const big = Array.from({ length: 2000 }, (_, index) => splash(`rule-${index}`, { text: ['Skip'], desc: ['x'.repeat(30)], view_id: ['y'.repeat(90)], activity: 'a'.repeat(150) }));
  other.service.importFile(ours(...big), { fileName: 'one.json' });
  other.service.importFile(ours(...big), { fileName: 'two.json' });
  assert.throws(() => other.service.importFile(ours(...big), { fileName: 'three.json' }), { code: 'SKIP_RULES_STORE_FULL' });
});

test('an address: fetched, imported with its address, and the same address again updates that set', async () => {
  let body = ours(splash('r1'));
  const { service } = make({ fetchText: fetchReturning(() => body) });
  const first = await service.importUrl('https://raw.example.com/rules/AllRules.json#top');
  assert.equal(first.name, 'Mine');
  assert.equal(first.source.type, 'url');
  assert.equal(first.source.url, 'https://raw.example.com/rules/AllRules.json');
  assert.equal(first.rule_count, 1);
  service.patch(first.id, { name: 'My name', enabled: false });
  body = ours(splash('r1'), splash('r2'));
  const second = await service.importUrl('https://raw.example.com/rules/AllRules.json');
  assert.equal(second.id, first.id, 'one set per address');
  assert.equal(second.rule_count, 2);
  assert.equal(second.name, 'My name', 'a rename is kept');
  assert.equal(second.enabled, false, 'the switch is kept');
  assert.equal(service.view().sets.length, 1);
  await assert.rejects(service.importUrl('http://raw.example.com/a.json'), { code: 'SKIP_RULES_URL_NOT_HTTPS' });
  await assert.rejects(service.importUrl('nonsense'), { code: 'SKIP_RULES_URL_INVALID' });
});

test('an address that answers a web page, a private address, a big file and a timeout give clear errors', async () => {
  const answers = {
    page: async () => ({ status: 200, body: '<!DOCTYPE html><html><body>app</body></html>' }),
    blocked: async () => { throw new SafeFetchError('URL_BLOCKED_ADDRESS', 'x'); },
    large: async () => { throw new SafeFetchError('FETCH_TOO_LARGE', 'x'); },
    timeout: async () => { throw new SafeFetchError('FETCH_TIMEOUT', 'x'); },
    status: async () => { throw new SafeFetchError('FETCH_STATUS', 'x', { status: 404 }); },
  };
  for (const [name, handler] of Object.entries(answers)) {
    const { service } = make({ fetchText: handler });
    const failed = await service.importUrl(`https://rules.example.com/${name}.json`).catch(error => error);
    assert.ok(failed instanceof Error, name);
    if (name === 'page') {
      assert.equal(failed.code, 'SKIP_RULES_INVALID');
      assert.equal(failed.errors[0].code, 'IS_HTML_PAGE');
      assert.equal(failed.errors[0].message, 'This address is a web page, not a rule file. Use the raw JSON address');
    } else {
      assert.equal(failed.code, { blocked: 'SKIP_RULES_URL_BLOCKED_ADDRESS', large: 'SKIP_RULES_FETCH_TOO_LARGE', timeout: 'SKIP_RULES_FETCH_TIMEOUT', status: 'SKIP_RULES_FETCH_STATUS' }[name]);
      assert.equal(failed.statusCode, name === 'blocked' ? 400 : 502);
    }
    assert.equal(service.view().sets.length, 0, `${name}: nothing stored`);
  }
});

test('a LiTiaotiao file is converted at import: format, summary and the address for the refresh', async () => {
  const { service } = make({ fetchText: fetchReturning(() => litiaotiao(-123, 456)) });
  const set = await service.importUrl('https://raw.example.com/x/AllRules.json');
  assert.equal(set.source.format, 'litiaotiao');
  assert.equal(set.name, 'AllRules');
  assert.equal(set.rule_count, 2);
  assert.equal(set.summary.apps, 2);
  assert.deepEqual(set.summary.ignored_flags, { ltt_service: 2 });
  const file = service.importFile(litiaotiao(7), { fileName: 'Mine.json' });
  assert.equal(file.source.format, 'litiaotiao');
  assert.equal(file.name, 'Mine');
  const exported = service.exportSet(set.id);
  assert.equal(exported.format, rules.FORMAT);
  assert.equal(rules.validateRuleObject(exported).ok, true, 'the export is our format and can be imported again');
  assert.equal(exported.rules.length, 2);
});

test('rules the page converted are imported as they are, with the address kept for the refresh', async () => {
  let fetched = 0;
  const { service } = make({ fetchText: async () => { fetched += 1; return { status: 200, body: litiaotiao(5) }; } });
  const text = ours(popup('a'));
  const summary = { format: 'litiaotiao', apps: 1, rules_converted: 1, skipped_total: 0, repaired: 0, ignored_flags: { x: 1 }, rules_skipped: [], apps_skipped: [] };
  const set = service.importConverted(text, { url: 'https://raw.example.com/AllRules.json', summary });
  assert.equal(fetched, 0, 'no second fetch');
  assert.equal(set.source.type, 'url');
  assert.equal(set.source.format, 'litiaotiao');
  assert.equal(set.summary.rules_converted, 1);
  assert.equal(set.name, 'Mine');
  await service.refresh(set.id);
  assert.equal(fetched, 1, 'the daily refresh uses the kept address and converts again');
  assert.throws(() => service.importConverted(ours({ id: 'x' }), {}), { code: 'SKIP_RULES_INVALID' });
});

test('convert stores nothing and refuses what is not a LiTiaotiao file', async () => {
  const { service, changes } = make({ fetchText: fetchReturning(() => litiaotiao(9)) });
  const done = await service.convert({ text: litiaotiao(1, 2), fileName: 'AllRules.json' });
  assert.equal(done.rules.format, rules.FORMAT);
  assert.equal(done.rules.name, 'AllRules');
  assert.equal(done.summary.rules_converted, 2);
  const viaUrl = await service.convert({ url: 'https://raw.example.com/L.json' });
  assert.equal(viaUrl.rules.rules.length, 1);
  await assert.rejects(service.convert({ text: ours(splash('a')), fileName: 'x.json' }), error => error.code === 'SKIP_RULES_INVALID' && error.errors[0].code === 'NOT_LITIAOTIAO');
  assert.equal(service.view().sets.length, 0);
  assert.deepEqual(changes, []);
});

test('switches, rename, delete and the off-apps list', () => {
  const { service } = make();
  const set = service.importFile(ours(splash('r1')), { fileName: 'a.json' });
  assert.equal(service.patch(set.id, { enabled: false }).enabled, false);
  assert.equal(service.patch(set.id, { name: '  New  ' }).name, 'New');
  assert.throws(() => service.patch(set.id, { name: '' }), { code: 'SKIP_RULES_INVALID_REQUEST' });
  assert.throws(() => service.patch(set.id, { enabled: 'yes' }), { code: 'SKIP_RULES_INVALID_REQUEST' });
  assert.throws(() => service.patch('s000000000000', { enabled: true }), { code: 'SKIP_RULES_SET_NOT_FOUND' });
  assert.deepEqual(service.patchBuiltin({ enabled: false }), { enabled: false });
  assert.throws(() => service.patchBuiltin({ enabled: 'no' }), { code: 'SKIP_RULES_INVALID_REQUEST' });
  assert.deepEqual(service.patchOffApps({ add: ['com.b.app', 'com.a.app'] }).off_apps, ['com.a.app', 'com.b.app']);
  assert.deepEqual(service.patchOffApps({ remove: ['com.a.app'] }).off_apps, ['com.b.app']);
  assert.throws(() => service.patchOffApps({ add: ['nope'] }), { code: 'SKIP_RULES_INVALID_PACKAGE' });
  assert.deepEqual(service.view().off_apps, ['com.b.app']);
  assert.deepEqual(service.remove(set.id), { removed: true, id: set.id });
  assert.equal(service.view().sets.length, 0);
  assert.throws(() => service.remove(set.id), { code: 'SKIP_RULES_SET_NOT_FOUND' });
});

test('refresh: a failure keeps the old rules and shows last_error; a success clears it', async () => {
  let mode = 'ok';
  const { service, clock } = make({ fetchText: async () => {
    if (mode === 'down') throw new SafeFetchError('FETCH_FAILED', 'x');
    return { status: 200, body: mode === 'bad' ? ours({ id: 'x' }) : ours(splash('r1'), splash('r2')) };
  } });
  const set = await service.importUrl('https://raw.example.com/a.json');
  mode = 'down';
  await assert.rejects(service.refresh(set.id), { code: 'SKIP_RULES_FETCH_FAILED' });
  let now = service.view().sets[0];
  assert.deepEqual(now.last_error, { code: 'SKIP_RULES_FETCH_FAILED', message: 'The address could not be reached' });
  assert.equal(now.rule_count, 2, 'the old rules stay');
  mode = 'bad';
  await assert.rejects(service.refresh(set.id), { code: 'SKIP_RULES_INVALID' });
  now = service.view().sets[0];
  assert.equal(now.last_error.code, 'SKIP_RULES_INVALID');
  assert.match(now.last_error.message, /^Rule 1, /);
  assert.equal(now.rule_count, 2);
  mode = 'ok';
  clock.now += 10;
  assert.equal((await service.refresh(set.id)).last_error, null);
  const file = service.importFile(ours(splash('a')), { fileName: 'f.json' });
  await assert.rejects(service.refresh(file.id), { code: 'SKIP_RULES_NOT_URL' });
});

test('the daily refresh: only address sets this engine imported, only after a day, and one failure does not stop the others', async () => {
  const fetched = [];
  const behaviour = {};
  const fetchText = async url => { fetched.push(url); if (behaviour[url]) throw behaviour[url]; return { status: 200, body: ours(splash('r1')) }; };
  const { service, clock, db } = make({ fetchText });
  await service.importUrl('https://raw.example.com/a.json');
  await service.importUrl('https://raw.example.com/bad.json');
  service.importFile(ours(splash('f')), { fileName: 'f.json' });
  behaviour['https://raw.example.com/bad.json'] = new SafeFetchError('FETCH_FAILED', 'x');
  fetched.length = 0;
  assert.deepEqual(await service.refreshDue(), [], 'nothing is due yet');
  clock.now += DAY - 10_000;
  assert.deepEqual(await service.refreshDue(), []);
  clock.now += 20_000;
  const results = await service.refreshDue();
  assert.deepEqual(results.map(result => result.ok).sort(), [false, true]);
  assert.deepEqual(fetched.sort(), ['https://raw.example.com/a.json', 'https://raw.example.com/bad.json']);
  fetched.length = 0;
  assert.deepEqual(await service.refreshDue(), [], 'both were tried just now, a failed one waits a day as well');
  // A set that another engine imported is that engine's to refresh.
  const row = JSON.parse(db.prepare('SELECT value FROM system_state').get().value);
  for (const set of Object.values(row.sets)) set.owner = 'inst-other';
  db.prepare('UPDATE system_state SET value = ?').run(JSON.stringify(row));
  clock.now += 2 * DAY;
  assert.deepEqual(await service.refreshDue(), []);
  assert.deepEqual(fetched, []);
});

// ---- Routes ----
async function listen(app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  test.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
async function call(base, method, route, body) {
  const init = { method, headers: {} };
  if (body !== undefined) { init.body = typeof body === 'string' ? body : JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
  const response = await fetch(new URL(route, base), init);
  const text = await response.text();
  let parsed = null; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers };
}

test('routes: import a file and an address, list, switch, rename, export, refresh, off-apps and delete', async () => {
  const { service } = make({ fetchText: fetchReturning(() => ours(splash('r1'))) });
  const app = express();
  app.use('/api/android-app/skip-rules', createAndroidSkipRulesRouter({ rules: () => service }));
  const base = await listen(app);
  const route = '/api/android-app/skip-rules';

  const empty = await call(base, 'GET', route);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'no-store');
  assert.equal(empty.body.format, rules.FORMAT);
  assert.deepEqual(empty.body.sets, []);

  const file = await call(base, 'POST', `${route}/import`, { content: ours(splash('r1'), popup('p1')), file_name: 'mine.json' });
  assert.equal(file.status, 200);
  const id = file.body.set.id;
  const url = await call(base, 'POST', `${route}/import`, { url: 'https://raw.example.com/x.json' });
  assert.equal(url.body.set.source.type, 'url');

  const summaryOnly = await call(base, 'GET', `${route}?summary=1`);
  assert.equal(summaryOnly.body.sets.length, 2);
  assert.equal('rules' in summaryOnly.body, false);
  assert.equal((await call(base, 'GET', route)).body.rules.length, 3);

  assert.equal((await call(base, 'PATCH', `${route}/sets/${id}`, { enabled: false, name: 'Renamed' })).body.set.name, 'Renamed');
  assert.equal((await call(base, 'PATCH', `${route}/builtin`, { enabled: false })).body.enabled, false);
  assert.deepEqual((await call(base, 'PATCH', `${route}/off-apps`, { add: ['com.example.app'] })).body.off_apps, ['com.example.app']);
  assert.deepEqual((await call(base, 'POST', `${route}/off-apps`, { add: ['com.other.app'] })).body.off_apps, ['com.example.app', 'com.other.app'], 'POST is the same as PATCH');
  // The Android app edits the rules itself and has no PATCH: POST does the same for the built-in switch and a set.
  assert.equal((await call(base, 'POST', `${route}/builtin`, { enabled: true })).body.enabled, true, 'POST /builtin is the same as PATCH');
  assert.equal((await call(base, 'POST', `${route}/sets/${id}`, { enabled: true })).body.set.enabled, true, 'POST /sets/:id is the same as PATCH');
  assert.equal((await call(base, 'PATCH', `${route}/sets/${id}`, { enabled: false })).body.set.enabled, false);
  assert.equal((await call(base, 'POST', `${route}/sets/${url.body.set.id}/refresh`)).status, 200);

  const exported = await call(base, 'GET', `${route}/sets/${id}/export`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition'), /attachment; filename="t-agent-skip-rules\.json"/);
  assert.equal(rules.validateRuleObject(exported.body).ok, true);

  assert.equal((await call(base, 'DELETE', `${route}/sets/${id}`)).status, 200);
  assert.equal((await call(base, 'DELETE', `${route}/sets/${id}`)).status, 404);
  assert.equal((await call(base, 'GET', `${route}/sets/${id}/export`)).body.error, 'SKIP_RULES_SET_NOT_FOUND');
});

test('routes: errors are JSON with an English code, the rule number and a status', async () => {
  const { service } = make({ fetchText: async () => { throw new SafeFetchError('URL_BLOCKED_ADDRESS', 'x'); } });
  const app = express();
  app.use('/api/android-app/skip-rules', createAndroidSkipRulesRouter({ rules: () => service }));
  const base = await listen(app);
  const route = '/api/android-app/skip-rules';
  const invalid = await call(base, 'POST', `${route}/import`, { content: ours({ id: 'a', app: 'com.example.app' }) });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'SKIP_RULES_INVALID');
  assert.deepEqual(invalid.body.errors, [{ index: 0, field: null, code: 'NO_MATCHER', message: 'Rule 1: The rule needs at least one of text, text_regex, desc or view_id' }]);
  assert.equal((await call(base, 'POST', `${route}/import`, { url: 'https://10.0.0.1/a.json' })).body.error, 'SKIP_RULES_URL_BLOCKED_ADDRESS');
  assert.equal((await call(base, 'POST', `${route}/import`, {})).body.error, 'SKIP_RULES_INVALID_REQUEST');
  assert.equal((await call(base, 'POST', `${route}/import`, '{broken')).body.error, 'SKIP_RULES_INVALID_REQUEST');
  assert.equal((await call(base, 'PATCH', `${route}/sets/nope`, { enabled: true })).status, 404);
  assert.equal((await call(base, 'POST', `${route}/sets/nope/refresh`)).status, 404);
  assert.equal((await call(base, 'PATCH', `${route}/off-apps`, { add: ['bad'] })).body.error, 'SKIP_RULES_INVALID_PACKAGE');
  assert.equal(service.view().sets.length, 0);
});

test('routes: convert answers our format and the summary and stores nothing', async () => {
  const { service, changes } = make({ fetchText: fetchReturning(() => litiaotiao(-8)) });
  const app = express();
  app.use('/api/android-app/skip-rules', createAndroidSkipRulesRouter({ rules: () => service }));
  const base = await listen(app);
  const route = '/api/android-app/skip-rules';
  const file = await call(base, 'POST', `${route}/convert`, { content: litiaotiao(1, -2), file_name: 'AllRules.json' });
  assert.equal(file.status, 200);
  assert.equal(file.body.rules.format, rules.FORMAT);
  assert.equal(file.body.rules.name, 'AllRules');
  assert.equal(file.body.rules.rules.length, 2);
  assert.equal(file.body.summary.apps, 2);
  const url = await call(base, 'POST', `${route}/convert`, { url: 'https://raw.example.com/L.json' });
  assert.equal(url.body.rules.rules[0].app_hash, -8);
  const notLt = await call(base, 'POST', `${route}/convert`, { content: ours(splash('a')) });
  assert.equal(notLt.status, 400);
  assert.equal(notLt.body.errors[0].code, 'NOT_LITIAOTIAO');
  const page = await call(base, 'POST', `${route}/convert`, { content: '<html></html>' });
  assert.equal(page.body.errors[0].message, 'This address is a web page, not a rule file. Use the raw JSON address');
  assert.equal(service.view().sets.length, 0, 'nothing is stored');
  assert.deepEqual(changes, [], 'and the sync is not told');
  assert.equal((await call(base, 'GET', `${route}?summary=1`)).body.sets.length, 0);
});
