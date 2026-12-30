// The person's own routing rules ("Own rules" in docs/design/android-vpn.md) and the route log ("Recent connections" in docs/design/vpn-log.md): the profile
// with the rules in it (order, a missing group, bad input), the merge of two devices' lists, the routes, the engine's store and `tcli vpn routes|rules`.
// Fakes only: the provider is a function, no network, no real core.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const YAML = require('yaml');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-vpn-routes-'));
process.env.T_AGENT_DATA_DIR = process.env.T_AGENT_DATA_DIR || path.join(root, 'data');
const servers = [];
test.after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } fs.rmSync(root, { recursive: true, force: true }); });

const rules = require('../services/vpn-rules');
const { createVpn } = require('../services/vpn');
const { createVpnRouteLog, cleanEntry } = require('../services/vpn-route-log');
const { createVpnAppConfigRouter, createVpnRouter } = require('../routes/vpn');
const { createVpnLogUploadRouter, createVpnLogRelayRouter } = require('../routes/vpn-log');
const tcli = require('../scripts/tcli');
const tcliVpn = require('../scripts/tcli-vpn');

const PROFILE = `proxies:
  - { name: "HK 1", type: ss, server: srv.node.test, port: 8388, cipher: aes-128-gcm, password: not-a-real-pw }
proxy-groups:
  - { name: PROXY, type: select, proxies: ["HK 1", DIRECT] }
rules:
  - DOMAIN,srv.node.test,DIRECT
  - DOMAIN-SUFFIX,example.com,PROXY
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
`;
const URL_A = 'https://provider.example.test/sub?token=SECRET-TOKEN';
const rule = (id, type, value, target, at = 1) => ({ id, type, value, target, at, by: 'a' });
const linesOf = text => YAML.parse(text).rules;

let made = 0;
function make(db) {
  const database = db || new Database(':memory:');
  database.exec('CREATE TABLE IF NOT EXISTS system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const clock = { now: 1_000_000 };
  const events = [];
  let ids = 0;
  const prefix = `r${(made += 1)}x`;
  const service = createVpn({
    db: database, sessionSecret: 's', now: () => clock.now, owner: () => 'me', log: { warn() {} }, vpnLog: null,
    settingChanged: () => {}, event: (name, topic) => events.push(topic), usedIds: () => [], newId: () => `${prefix}${String(ids += 1).padStart(5, '0')}`,
    fetchProfile: async () => ({ status: 200, body: Buffer.from(PROFILE) }),
  });
  return { db: database, clock, events, service };
}

test('own rules go before all the rules of the profile, the more exact first; a rule of a missing group is left out', () => {
  const made = rules.applyRules(PROFILE, [
    rule('aaaaaa', 'suffix', 'example.org', 'REJECT'), rule('bbbbbb', 'host', 'api.example.com', 'DIRECT'), rule('cccccc', 'ip', '203.0.113.9', 'PROXY'),
    rule('dddddd', 'suffix', 'a.example.org', 'DIRECT'), rule('eeeeee', 'host', 'x.example.net', 'GONE'), rule('ffffff', 'ip', '2001:db8::1', 'DIRECT'),
  ]);
  assert.deepEqual(linesOf(made.text).slice(0, 6), [
    'IP-CIDR,203.0.113.9/32,PROXY,no-resolve', 'DOMAIN,api.example.com,DIRECT', 'IP-CIDR6,2001:db8::1/128,DIRECT,no-resolve',
    'DOMAIN-SUFFIX,a.example.org,DIRECT', 'DOMAIN-SUFFIX,example.org,REJECT', 'DOMAIN,srv.node.test,DIRECT',
  ]);
  assert.equal(made.applied.has('eeeeee'), false);
  assert.ok(!made.text.includes('GONE'));
  assert.equal(rules.applyRules(PROFILE, [rule('eeeeee', 'host', 'x.example.net', 'GONE')]).text, PROFILE, 'nothing to add leaves the text as it is');
  assert.equal(rules.applyRules('not: [valid', [rule('aaaaaa', 'host', 'a.com', 'DIRECT')]).text, 'not: [valid');
  assert.deepEqual(linesOf(rules.applyRules('proxies: []\n', [rule('aaaaaa', 'host', 'a.com', 'DIRECT')]).text), ['DOMAIN,a.com,DIRECT']);
});

test('nothing that could add a line or a field gets into a rule; shared endings are not offered as a whole domain', () => {
  for (const bad of ['a.com,DIRECT', 'a.com\nMATCH,DIRECT', 'a b.com', 'http://a.com', 'a.com/x', '1.2.3.4', '']) assert.equal(rules.cleanValue('host', bad), null, JSON.stringify(bad));
  for (const bad of ['com.cn', 'com', 'aliyuncs.com', 'github.io']) assert.equal(rules.cleanValue('suffix', bad), null, bad);
  assert.equal(rules.cleanValue('ip', '1.2.3.4/8'), null);
  for (const bad of ['a,b', 'a\nb', ' a', '']) assert.equal(rules.groupNameOk(bad), false, JSON.stringify(bad));
  assert.equal(rules.suffixOf('api.voice.example.com'), 'example.com');
  assert.equal(rules.suffixOf('a.b.example.com.cn'), 'example.com.cn');
  assert.equal(rules.suffixOf('x.oss-cn-beijing.aliyuncs.com'), 'oss-cn-beijing.aliyuncs.com');
  assert.equal(rules.suffixOf('com.cn'), null);
});

test('the service: add, change, delete; a bad one is refused; the phone is told only when what it gets changed; the profile route and the engine core have the rules', async () => {
  const { service, events, clock } = make();
  await service.save('me', { subscription_url: URL_A });
  events.length = 0;
  const added = service.addRule('me', { type: 'host', value: 'Api.Example.com.', target: 'DIRECT' });
  assert.deepEqual(added.rules.map(item => [item.value, item.target, item.applied]), [['api.example.com', 'DIRECT', true]]);
  assert.deepEqual(added.groups, ['PROXY']);
  assert.deepEqual(events, ['vpn-profile']);
  const served = await service.profile('me');
  assert.equal(linesOf(served.text)[0], 'DOMAIN,api.example.com,DIRECT');
  assert.equal(service.cachedProfile('me').sha256, served.sha256);
  assert.equal(service.cachedProfile('me').text, served.text);
  clock.now += 1000;
  const changed = service.updateRule('me', added.id, { target: 'PROXY' });
  assert.equal(changed.rules.length, 1);
  assert.equal(changed.rules[0].target, 'PROXY');
  assert.throws(() => service.addRule('me', { type: 'host', value: 'a.com', target: 'NOPE' }), { code: 'VPN_RULE_TARGET_UNKNOWN' });
  assert.throws(() => service.addRule('me', { type: 'suffix', value: 'com.cn', target: 'DIRECT' }), { code: 'VPN_RULE_VALUE_INVALID' });
  assert.throws(() => service.addRule('me', { type: 'process', value: 'x', target: 'DIRECT' }), { code: 'VPN_RULE_INVALID' });
  assert.throws(() => service.removeRule('me', 'nothing1'), { code: 'VPN_RULE_NOT_FOUND' });
  events.length = 0;
  assert.deepEqual(service.removeRule('me', added.id).rules, []);
  assert.deepEqual(events, ['vpn-profile']);
  assert.equal((await service.profile('me')).text, PROFILE);
});

test('two devices: rules added on both are both kept, the later edit wins, a deletion wins over an older edit, and a bad value from a peer is refused', async () => {
  const a = make();
  const b = make();
  await a.service.save('me', { subscription_url: URL_A });
  await b.service.save('me', { subscription_url: URL_A });
  const sync = (from, to) => to.service.importFromSync('me', from.service.exportForSync('me'));
  const first = a.service.addRule('me', { type: 'host', value: 'a.com', target: 'DIRECT' });
  b.service.addRule('me', { type: 'host', value: 'b.com', target: 'REJECT' });
  assert.equal(b.service.aheadOfSync('me', a.service.exportForSync('me')), true);
  sync(a, b);
  sync(b, a);
  assert.deepEqual(a.service.rulesView('me').rules.map(item => item.value).sort(), ['a.com', 'b.com']);
  assert.deepEqual(a.service.exportForSync('me').rules, b.service.exportForSync('me').rules);
  b.clock.now += 5000;
  b.service.removeRule('me', first.id);
  sync(b, a);
  assert.deepEqual(a.service.rulesView('me').rules.map(item => item.value), ['b.com']);
  assert.throws(() => a.service.importFromSync('me', { ...a.service.exportForSync('me'), rules: [{ id: 'abcdef', type: 'host', value: 'x.com\nMATCH,DIRECT', target: 'DIRECT', at: 1 }] }), /INVALID_SYNC_VALUE/);
  // a value of an engine that knows no rules (none in it) loses none
  const { rules: _rules, rules_gone: _gone, ...old } = a.service.exportForSync('me');
  a.service.importFromSync('me', old);
  assert.equal(a.service.rulesView('me').rules.length, 1);
});

async function listen(app) {
  const server = http.createServer(app);
  servers.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test('the routes of the app and of the page', async () => {
  const { service } = make();
  await service.save('me', { subscription_url: URL_A });
  const pass = (req, res, next) => { req.session = { user: { login: 'me' } }; next(); };
  const app = express();
  app.use('/app', createVpnAppConfigRouter({ service: () => service, requireAuth: pass, clientOrigin: (req, res, next) => next() }));
  app.use('/page', createVpnRouter({ service: () => service, requireAuth: pass, clientOrigin: (req, res, next) => next() }));
  const base = await listen(app);
  const call = async (method, url, body) => { const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return [res.status, await res.json()]; };
  const [status, added] = await call('POST', '/app/rules', { type: 'suffix', value: 'voice.example.net', target: 'DIRECT' });
  assert.equal(status, 200);
  assert.equal((await call('POST', `/page/rules/${added.id}`, { target: 'REJECT' }))[1].rules[0].target, 'REJECT');
  assert.equal((await call('GET', '/page/rules'))[1].rules.length, 1);
  assert.deepEqual(await call('POST', '/app/rules', { type: 'host', value: 'a.com', target: 'X' }).then(([code, body]) => [code, body.error]), [400, 'VPN_RULE_TARGET_UNKNOWN']);
  assert.deepEqual((await call('DELETE', `/app/rules/${added.id}`))[1].rules, []);
});

const entry = (over = {}) => ({ t: new Date(Date.now() - 5000).toISOString(), app: 'local.tagent.android', host: 'asr.example.com', port: 443, net: 'tcp', rule: 'DomainSuffix(example.com)', route: 'proxy', group: 'PROXY', node: 'HK 1', ok: true, n: 1, ...over });

test('the route log keeps only checked fields, for 3 days, within its size limit', () => {
  const dir = path.join(root, 'routes-a');
  const clock = { now: Date.now() };
  const log = createVpnRouteLog({ dir, now: () => clock.now, log: { warn() {} } });
  assert.deepEqual(log.add([entry({ secret: 'x', path: '/a' }), entry({ host: 'https://a.com/path?q=1' }), entry({ net: 'icmp' }), entry({ ok: false, error: 'dial tcp 1.2.3.4:443: boom' })], 'Pixel'), { accepted: 2, rejected: 2 });
  const got = log.read({});
  assert.ok(!JSON.stringify(got).includes('secret') && !JSON.stringify(got).includes('path') && !JSON.stringify(got).includes('1.2.3.4'));
  assert.equal(got.find(item => !item.ok).error, 'other');
  assert.equal(log.read({ failed: true }).length, 1);
  assert.equal(log.read({ host: 'nothing' }).length, 0);
  assert.equal(log.read({ app: 'tagent', route: 'proxy' }).length, 2);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).mode & 0o777, 0o600);
  clock.now += 4 * 86_400_000;
  assert.equal(log.read({}).length, 0);
  assert.equal(fs.readdirSync(dir).length, 0);
  const small = createVpnRouteLog({ dir: path.join(root, 'routes-b'), limits: { dayBytes: 400 }, log: { warn() {} } });
  assert.deepEqual(small.add([entry(), entry(), entry()], 'P'), { accepted: 1, rejected: 2 });
  assert.equal(small.clear(), 1);
  assert.equal(cleanEntry(entry({ t: 'no' }), Date.now()), null);
});

test('the upload route and tcli vpn routes, rules and summary through the relay', async () => {
  const { service } = make();
  await service.save('me', { subscription_url: URL_A });
  service.addRule('me', { type: 'host', value: 'asr.example.com', target: 'DIRECT' });
  const routes = createVpnRouteLog({ dir: path.join(root, 'routes-c'), log: { warn() {} } });
  const TOKEN = 'e'.repeat(64);
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id TEXT)');
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (12, 'owner')").run();
  const app = express();
  app.use('/up', createVpnLogUploadRouter({ routes: () => routes, requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, clientOrigin: (req, res, next) => next() }));
  app.use('/api/tcli', createVpnLogRelayRouter({ db, verifyToken: (task, terminal, token) => task === 12 && terminal === 'term-a' && token === TOKEN, routes: () => routes, vpn: () => service, servesApps: () => true }));
  const base = await listen(app);
  const up = await fetch(`${base}/up/routes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-T-Agent-Device': 'Pixel' }, body: JSON.stringify({ routes: [entry(), entry({ host: 'srv.node.test', rule: 'Domain(srv.node.test)', route: 'direct', ok: false, error: 'timeout', n: 3 })] }) });
  assert.deepEqual(await up.json(), { accepted: 2, rejected: 0 });
  const env = { TA_HOOK_URL: `${base}/hook?task=12&terminal=term-a`, TA_HOOK_TOKEN: TOKEN };
  const run = async argv => {
    let out = '';
    let err = '';
    const code = await tcli.main(['vpn', ...argv], { env, stdout: { write: text => { out += text; } }, stderr: { write: text => { err += text; } } });
    return { code, out, err };
  };
  const listed = await run(['routes', '--failed']);
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, /local\.tagent\.android {2}srv\.node\.test:443\/tcp {2}Domain\(srv\.node\.test\) -> DIRECT {2}FAILED \(timeout\) {2}x3/);
  assert.equal((await run(['routes', '--direct', '--proxied'])).code, 1);
  const all = await run(['rules']);
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /1\. DOMAIN asr\.example\.com -> DIRECT {2}\[own\]/);
  assert.match(all.out, /\. DOMAIN \(a node server\) -> DIRECT {2}\[subscription\]/);
  assert.match(all.out, /PROXY \(select\): HK 1, DIRECT/);
  for (const secret of ['not-a-real-pw', 'srv.node.test', '8388', 'SECRET-TOKEN', 'provider.example.test']) assert.ok(!all.out.includes(secret), `rules show ${secret}`);
  const json = await run(['rules', '--json']);
  assert.ok(!json.out.includes('not-a-real-pw') && !json.out.includes('srv.node.test'));
  const match = await run(['rules', '--match', 'www.example.com']);
  assert.match(match.out, /first sure hit is rule 3\. DOMAIN-SUFFIX example\.com -> PROXY/);
  const direct = await run(['rules', '--match', '9.9.9.9']);
  assert.match(direct.out, /cannot be decided offline and may hit first \(1\)/);
  assert.match((await run(['rules', '--type', 'geoip'])).out, /GEOIP CN -> DIRECT/);
  assert.match((await run(['rules', '--target', 'REJECT'])).out, /Groups:/);
  const summary = tcliVpn.formatRoutes(tcliVpn.summarizeRoutes(routes.read({})));
  assert.match(summary, /proxy \(PROXY\): asr\.example\.com 1/);
  assert.match(summary, /3x srv\.node\.test timeout via DIRECT/);
  assert.equal((await run(['routes', '--clear'])).code, 0);
  assert.equal(routes.read({}).length, 0);
});
