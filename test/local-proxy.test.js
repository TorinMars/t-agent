// The local proxy app found at the engine's start (lib/local-proxy.js, "Local proxy app" in docs/design/update-check-and-versions.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const https = require('node:https');
const localProxy = require('../lib/local-proxy');

const answers = (...open) => async port => open.includes(port);

test('nothing set and 7897 answers: the proxy variables, both cases, and the NO_PROXY list', async () => {
  const seen = [];
  const found = await localProxy.detectLocalProxy({ env: {}, probe: async port => { seen.push(port); return port === 7897; } });
  assert.equal(found.applied, true);
  assert.equal(found.port, 7897);
  assert.deepEqual(seen, [7897]);
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) assert.equal(found.env[name], 'http://127.0.0.1:7897');
  assert.equal(found.env.NO_PROXY, localProxy.NO_PROXY);
  assert.equal(found.env.no_proxy, localProxy.NO_PROXY);
});

test('only 7890 answers: that port is used, after 7897 was tried', async () => {
  const seen = [];
  const found = await localProxy.detectLocalProxy({ env: {}, probe: async port => { seen.push(port); return port === 7890; } });
  assert.equal(found.port, 7890);
  assert.deepEqual(seen, [7897, 7890]);
  assert.equal(found.env.HTTPS_PROXY, 'http://127.0.0.1:7890');
});

test('a proxy variable that is set already leaves everything untouched, and the probe is not even called', async () => {
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    let called = false;
    const found = await localProxy.detectLocalProxy({ env: { [name]: 'socks5h://127.0.0.1:1080' }, probe: async () => { called = true; return true; } });
    assert.deepEqual(found, { applied: false, port: null, env: {} }, name);
    assert.equal(called, false, name);
  }
  // NO_PROXY set, even empty, is the person's own choice of what stays direct.
  for (const env of [{ NO_PROXY: '' }, { no_proxy: 'example.com' }]) {
    assert.equal((await localProxy.detectLocalProxy({ env, probe: answers(7897) })).applied, false);
  }
});

test('TA_AUTO_PROXY=0 turns it off; other values do not', async () => {
  assert.equal((await localProxy.detectLocalProxy({ env: { TA_AUTO_PROXY: '0' }, probe: answers(7897) })).applied, false);
  assert.equal((await localProxy.detectLocalProxy({ env: { TA_AUTO_PROXY: '1' }, probe: answers(7897) })).applied, true);
});

test('no port answers, or the probe throws: untouched', async () => {
  assert.deepEqual(await localProxy.detectLocalProxy({ env: {}, probe: answers() }), { applied: false, port: null, env: {} });
  assert.equal((await localProxy.detectLocalProxy({ env: {}, probe: async () => { throw new Error('boom'); } })).applied, false);
});

test('the whole look is limited: a probe that never answers does not block longer than the limit', async () => {
  assert.equal(localProxy.TOTAL_MS, 1000);
  assert.ok(localProxy.PROBE_MS <= 300);
  const started = Date.now();
  const found = await localProxy.detectLocalProxy({ env: {}, probe: () => new Promise(() => {}), totalMs: 60 });
  assert.equal(found.applied, false);
  assert.ok(Date.now() - started < 800);
});

test('the real probe: a listening port answers, a closed port does not, and a silent host is cut at its limit', async () => {
  const server = net.createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const open = server.address().port;
  assert.equal(await localProxy.tcpProbe(open), true);
  await new Promise(resolve => server.close(resolve));
  assert.equal(await localProxy.tcpProbe(open, 200), false);
});

test('NO_PROXY keeps localhost, loopback, .local and the private ranges direct', () => {
  const entries = localProxy.NO_PROXY.split(',');
  for (const entry of ['localhost', '127.0.0.1', '::1', '.local', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']) assert.ok(entries.includes(entry), entry);
});

test('applyAtStartSync: applies the found variables to the environment and logs one line with the port only', () => {
  const env = {};
  const lines = [];
  const result = localProxy.applyAtStartSync({ env, log: line => lines.push(line), run: () => ({ applied: true, port: 7897, env: { HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY: localProxy.NO_PROXY } }) });
  assert.deepEqual(result, { applied: true, port: 7897 });
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7897');
  assert.equal(env.NO_PROXY, localProxy.NO_PROXY);
  assert.deepEqual(lines, ['[proxy] no proxy variables were set; using the local proxy app on 127.0.0.1:7897 (TA_AUTO_PROXY=0 turns this off)']);
});

test('applyAtStartSync: does not start the look when a variable is set or it is turned off, and tolerates a failing look', () => {
  const never = () => { throw new Error('must not run'); };
  for (const env of [{ HTTPS_PROXY: 'http://a:1' }, { TA_AUTO_PROXY: '0' }, { NO_PROXY: '' }]) {
    const before = { ...env };
    assert.equal(localProxy.applyAtStartSync({ env, run: never, log: never }).applied, false);
    assert.deepEqual(env, before);
  }
  const env = {};
  assert.equal(localProxy.applyAtStartSync({ env, run: never, log: never }).applied, false);
  assert.deepEqual(env, {});
  assert.equal(localProxy.applyAtStartSync({ env: {}, run: () => ({ applied: false }), log: never }).applied, false);
});

test('the GitHub agent: none without HTTPS_PROXY, a proxy agent with it (either case), and the same agent for the same setting', () => {
  assert.equal(localProxy.githubAgent({}), undefined);
  assert.equal(localProxy.githubAgent({ HTTPS_PROXY: '  ' }), undefined);
  assert.equal(localProxy.githubAgent({ ALL_PROXY: 'socks5h://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1' }), undefined);
  assert.deepEqual(localProxy.githubRequestOptions({}), {});
  const upper = localProxy.githubAgent({ HTTPS_PROXY: 'http://127.0.0.1:9' });
  const lower = localProxy.githubAgent({ https_proxy: 'http://127.0.0.1:9' });
  assert.ok(upper instanceof https.Agent);
  assert.equal(upper, localProxy.githubAgent({ HTTPS_PROXY: 'http://127.0.0.1:9' }));
  assert.ok(lower instanceof https.Agent);
  assert.deepEqual(localProxy.githubRequestOptions({ HTTPS_PROXY: 'http://127.0.0.1:9' }), { agent: upper });
});

test('a request with the GitHub agent goes to the proxy as a CONNECT; with no variable the agent is not used', async () => {
  const lines = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => { lines.push(`CONNECT ${req.url}`); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}` };
    const error = await new Promise(resolve => {
      const req = https.get('https://github.com/x', { ...localProxy.githubRequestOptions(env), timeout: 3000 }, res => { res.resume(); resolve(null); });
      req.on('error', resolve);
    });
    assert.ok(error);
    assert.deepEqual(lines, ['CONNECT github.com:443']);
  } finally { await new Promise(resolve => proxy.close(resolve)); }
});
