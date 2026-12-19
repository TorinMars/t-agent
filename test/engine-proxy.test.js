// The engine proxy of lib/engine-proxy.js ("The engine proxy" in docs/design/vpn-engine-proxy.md): which hosts go through it (pure), the variables of the
// process (the person's own are never touched, the rest is given back exactly), and Node's own requests (http, https and fetch go to a stub proxy for a
// public host name and straight for a loopback server; a core that is not ready makes every request direct). A stub proxy and local servers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const { shouldProxy, createEngineProxy, createOtherProxy, systemProxyOn, ownAddresses, NO_PROXY, DISPATCHER } = require('../lib/engine-proxy');
const localProxy = require('../lib/local-proxy');

test('shouldProxy: public names and addresses go through the proxy; loopback, private ranges, link-local, .local and the engine\'s own never do', () => {
  for (const host of ['github.com', 'api.anthropic.com', 'www.gstatic.com', '1.1.1.1', '8.8.8.8', '172.32.0.1', '172.15.255.1', '100.63.0.1', '100.128.0.1', '2606:4700:4700::1111', '[2606:4700:4700::1111]', 'EXAMPLE.org.']) {
    assert.equal(shouldProxy(host), true, host);
  }
  for (const host of [
    'localhost', 'a.localhost', '127.0.0.1', '127.1.2.3', '0.0.0.0', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.1.57', '169.254.1.1',
    '100.64.0.1', '100.127.255.255', '224.0.0.1', '255.255.255.255', 'mac.local', 'T01.LOCAL', 'nas', 'kids-tv', '::1', '[::1]', '::', 'fe80::1', 'fe80::abcd%en0',
    'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:192.168.0.5', '0:0:0:0:0:0:0:1', '', '   ', '2130706433', '0x7f.1', '127.1',
  ]) {
    assert.equal(shouldProxy(host), false, JSON.stringify(host));
  }
  assert.equal(shouldProxy('::ffff:8.8.8.8'), true, 'a mapped public address is public');
  assert.equal(shouldProxy('t01.example.com', { own: ['T01.example.com'] }), false, 'the name of this computer');
  assert.equal(shouldProxy('203.0.113.9', { own: ['203.0.113.9'] }), false, 'an address of this computer');
  assert.equal(shouldProxy('engine.example.net', { direct: ['engine.example.net'] }), false, 'a linked engine');
  assert.equal(shouldProxy('other.example.net', { direct: ['engine.example.net'] }), true);
  assert.ok(ownAddresses().length > 0);
  assert.equal(NO_PROXY, localProxy.NO_PROXY);
});

// A stub proxy: it records what it is asked and answers a request or a tunnelled request with "via-proxy".
function stubProxy() {
  const seen = [];
  const answer = 'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nvia-proxy';
  const server = http.createServer((req, res) => { seen.push(`HTTP ${req.method} ${req.url}`); res.end('via-proxy'); });
  server.on('connect', (req, socket) => {
    seen.push(`CONNECT ${req.url}`);
    socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
    socket.once('data', () => socket.end(answer));
    socket.on('error', () => {});
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}
function stubTarget() {
  const server = http.createServer((req, res) => res.end('direct'));
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });
const get = (url, options = {}) => new Promise((resolve, reject) => {
  http.get(url, options, response => { let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolve(body)); }).on('error', reject);
});
// A request that fails (or times out after 1 s) answers "error <code>".
const tryGet = (url, options = {}) => new Promise(resolve => {
  const request = http.get(url, { ...options, timeout: options.timeout || 1000 }, response => { response.resume(); resolve('answered'); });
  request.on('timeout', () => request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
  request.on('error', error => resolve(`error ${error.code || error.message}`));
});

test('the variables: taken over while active, whoever set them, and given back exactly; no file is written', () => {
  // Nothing of the person's: the variables are set and removed again.
  const env = { PATH: '/usr/bin', KEEP: '1' };
  const proxy = createEngineProxy({ env, own: () => [], directHosts: () => [] });
  try {
    proxy.activate(17890);
    assert.equal(proxy.envMode(), 'applied');
    for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) assert.equal(env[name], 'http://127.0.0.1:17890', name);
    for (const name of ['ALL_PROXY', 'all_proxy']) assert.equal(env[name], 'socks5h://127.0.0.1:17890', name);
    for (const name of ['NO_PROXY', 'no_proxy']) assert.equal(env[name], NO_PROXY, name);
    proxy.activate(17891); // another port: the variables follow
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:17891');
    proxy.deactivate();
    assert.deepEqual(env, { PATH: '/usr/bin', KEEP: '1' }, 'exactly what was there before');
    assert.equal(proxy.envMode(), null);
    proxy.deactivate(); // twice is harmless
    assert.deepEqual(env, { PATH: '/usr/bin', KEEP: '1' });
  } finally { proxy.deactivate(); }

  // Variables of the person: overridden while the engine proxy is ready (an explicit choice), the very same values back after, also after a change of port.
  for (const mine of [
    { HTTPS_PROXY: 'http://corp.example:3128' },
    { all_proxy: 'socks5://10.0.0.2:1080', ALL_PROXY: 'socks5://10.0.0.2:1080' },
    { NO_PROXY: '' },
    { no_proxy: 'example.org', http_proxy: 'http://10.1.1.1:8080' },
  ]) {
    const own = { PATH: '/usr/bin', ...mine };
    const second = createEngineProxy({ env: own });
    try {
      second.activate(17890);
      assert.equal(second.envMode(), 'applied');
      assert.equal(own.HTTPS_PROXY, 'http://127.0.0.1:17890', 'the engine proxy wins');
      assert.equal(own.NO_PROXY, NO_PROXY);
      assert.equal(second.previousEnv().HTTPS_PROXY, mine.HTTPS_PROXY, 'what was replaced is kept');
      second.activate(17892);
      second.deactivate();
    } finally { second.deactivate(); }
    assert.deepEqual(own, { PATH: '/usr/bin', ...mine }, `restored exactly: ${JSON.stringify(mine)}`);
  }

  // The variables the start-up look for a proxy app set: overridden while active, given back after (the engine goes back to what it did before).
  const url = 'http://127.0.0.1:7897';
  const auto = { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY, no_proxy: NO_PROXY };
  const started = { PATH: '/usr/bin', ...auto };
  const third = createEngineProxy({ env: started });
  try {
    third.activate(17890);
    assert.equal(started.HTTPS_PROXY, 'http://127.0.0.1:17890', 'the engine proxy wins');
    assert.equal(started.ALL_PROXY, 'socks5h://127.0.0.1:17890');
    third.deactivate();
    assert.deepEqual(started, { PATH: '/usr/bin', ...auto }, 'the proxy app\'s variables are back, ALL_PROXY is gone');
  } finally { third.deactivate(); }
});

test('proxy.other: env, local_app, system or null, in that order, never an address; the other proxy is not changed', async () => {
  const url = 'http://127.0.0.1:7897';
  const auto = { HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY };
  const make = ({ env = {}, autoEnv = null, listening = [], system = null, platform = 'darwin' } = {}) => {
    const engine = createEngineProxy({ env });
    let scutilCalls = 0;
    const other = createOtherProxy({
      engine, env, autoApplied: () => autoEnv, platform, everyMs: 60_000,
      probe: async port => listening.includes(port),
      scutil: async () => { scutilCalls += 1; if (system instanceof Error) throw system; return system; },
    });
    return { engine, env, other, calls: () => scutilCalls };
  };
  const SYSTEM_ON = '<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n}\n';
  const SYSTEM_OFF = '<dictionary> {\n  HTTPEnable : 0\n  ExceptionsList : <array> {\n  }\n}\n';

  // nothing
  let h = make({ system: SYSTEM_OFF });
  assert.equal(await h.other.refresh(), null);
  assert.equal(h.other.kind(), null);
  // system, only on darwin; failures and the other systems are null
  h = make({ system: SYSTEM_ON });
  assert.equal(await h.other.refresh(), 'system');
  h = make({ system: SYSTEM_ON, platform: 'linux' });
  assert.equal(await h.other.refresh(), null);
  assert.equal(h.calls(), 0, 'no scutil away from macOS');
  h = make({ system: new Error('no scutil') });
  assert.equal(await h.other.refresh(), null, 'a failure is null');
  h = make({ system: null });
  assert.equal(await h.other.refresh(), null);
  for (const text of ['SOCKSEnable : 1', 'HTTPSEnable : 1', 'ProxyAutoConfigEnable : 1']) assert.equal(systemProxyOn(text), true, text);
  assert.equal(systemProxyOn('HTTPEnable : 0\nHTTPPort : 1'), false);
  assert.equal(systemProxyOn(null), false);
  // a listener of a proxy app beats the system proxy
  h = make({ listening: [7890], system: SYSTEM_ON });
  assert.equal(await h.other.refresh(), 'local_app');
  // the proxy app found at start beats the system proxy, with no listener now
  h = make({ env: { ...auto }, autoEnv: auto, system: SYSTEM_ON });
  assert.equal(h.other.kind(), 'local_app', 'the variables that the start-up look set are not the person\'s own');
  // the person's variables beat everything
  h = make({ env: { HTTPS_PROXY: 'http://corp.example:3128' }, listening: [7897], system: SYSTEM_ON });
  await h.other.refresh();
  assert.equal(h.other.kind(), 'env');
  h = make({ env: { all_proxy: 'socks5://10.0.0.2:1080' } });
  assert.equal(h.other.kind(), 'env');
  h = make({ env: { HTTP_PROXY: '   ', NO_PROXY: 'example.org' } });
  assert.equal(h.other.kind(), null, 'empty proxy variables and NO_PROXY alone are no proxy');
  // an auto value the person changed is theirs
  h = make({ env: { ...auto, HTTPS_PROXY: 'http://other.example:1' }, autoEnv: auto });
  assert.equal(h.other.kind(), 'env');

  // While the engine proxy is active the answer is about what it replaced, never about its own variables; the other proxy is given back unchanged.
  h = make({ env: { HTTPS_PROXY: 'http://corp.example:3128' } });
  h.engine.activate(17890);
  assert.equal(h.other.kind(), 'env');
  assert.equal(h.env.HTTPS_PROXY, 'http://127.0.0.1:17890');
  h.engine.deactivate();
  assert.equal(h.env.HTTPS_PROXY, 'http://corp.example:3128');
  h = make({ env: { ...auto }, autoEnv: auto, system: SYSTEM_OFF });
  h.engine.activate(17890);
  assert.equal(h.other.kind(), 'local_app', 'our own variables never count as another proxy');
  h.engine.deactivate();
  h = make({});
  h.engine.activate(17890);
  assert.equal(h.other.kind(), null, 'the engine proxy alone is not "another proxy"');
  h.engine.deactivate();

  // the look is cached
  h = make({ system: SYSTEM_ON });
  await h.other.refresh();
  await h.other.refresh();
  assert.equal(h.calls(), 1);
  // only the kind, never an address
  assert.ok([null, 'env', 'local_app', 'system'].includes(h.other.kind()));
});

test('local-proxy remembers what its start-up look set', () => {
  const env = {};
  const before = localProxy.autoApplied();
  const result = localProxy.applyAtStartSync({ env, log: () => {}, run: () => ({ applied: true, port: 7897, env: { HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY } }) });
  assert.equal(result.applied, true);
  assert.deepEqual(localProxy.autoApplied(), { HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY });
  assert.notEqual(localProxy.autoApplied(), localProxy.autoApplied(), 'a copy');
  // restore the module's state for the other tests of this process
  if (!before) localProxy.applyAtStartSync({ env: {}, log: () => {}, run: () => null });
});

test('requests: a public name goes to the proxy through http, https and fetch; loopback and an explicit agent stay direct; a core that is not ready or off is direct', async () => {
  const proxy = await stubProxy();
  const target = await stubTarget();
  const engine = createEngineProxy({ env: {}, own: () => ['203.0.113.77'], directHosts: () => ['linked.example.net'] });
  const originals = { request: http.request, get: http.get, sRequest: https.request, sGet: https.get, dispatcher: globalThis[DISPATCHER] };
  try {
    // Not active: nothing is changed, a public name is not asked of the proxy.
    assert.equal(http.request, originals.request);
    assert.equal(engine.isActive(), false);

    engine.activate(proxy.port);
    assert.equal(engine.installed(), true);
    assert.notEqual(http.request, originals.request, 'the wrappers are installed while active');

    assert.equal(await get('http://public.example.test/a'), 'via-proxy', 'http to a public name');
    assert.ok(proxy.seen.includes('HTTP GET http://public.example.test/a'), proxy.seen.join(' | ') + ' (the absolute form, as a proxy expects)');
    assert.equal(await get(`http://127.0.0.1:${target.port}/`), 'direct', 'loopback is direct');
    assert.equal(await get(`http://localhost:${target.port}/`), 'direct', 'localhost is direct');
    const before = proxy.seen.length;
    assert.match(await tryGet('http://linked.example.net/', {}), /^error /, 'a linked engine is direct (and does not resolve here)');
    assert.match(await tryGet('http://203.0.113.77:9/', { timeout: 300 }), /^error /, 'an address of this computer is direct');
    assert.equal(proxy.seen.length, before, 'the proxy was asked for none of them');

    // https goes through a tunnel (CONNECT) to the proxy.
    await new Promise(resolve => https.get('https://secure.example.test/b', { timeout: 1000 }, response => { response.resume(); resolve(); }).on('error', () => resolve()).on('timeout', function onTimeout() { this.destroy(); }));
    assert.ok(proxy.seen.includes('CONNECT secure.example.test:443'), proxy.seen.join(' | '));

    // fetch: the global dispatcher.
    assert.equal(await (await fetch('http://fetched.example.test/c')).text(), 'via-proxy', 'fetch to a public name');
    assert.ok(proxy.seen.some(line => line === 'CONNECT fetched.example.test:80'), proxy.seen.join(' | '));
    assert.equal(await (await fetch(`http://127.0.0.1:${target.port}/`)).text(), 'direct', 'fetch to loopback is direct');

    // A request with an agent of its own is not changed (the GitHub calls of lib/local-proxy.js), so it is never proxied twice.
    const count = proxy.seen.length;
    assert.match(await tryGet('http://own-agent.example.test/', { agent: new http.Agent({ keepAlive: false }), timeout: 300 }), /^error /);
    assert.equal(proxy.seen.length, count, 'an explicit agent is used as it is');

    // The core stops: every request is direct again at once, and the routers are gone.
    engine.deactivate();
    assert.equal(engine.isActive(), false);
    assert.equal(http.request, originals.request, 'the functions are back');
    assert.equal(http.get, originals.get);
    assert.equal(https.request, originals.sRequest);
    assert.equal(https.get, originals.sGet);
    assert.equal(globalThis[DISPATCHER], originals.dispatcher || globalThis[DISPATCHER]);
    const after = proxy.seen.length;
    assert.match(await tryGet('http://public.example.test/d', { timeout: 500 }), /^error /, 'direct: the name does not resolve here');
    await assert.rejects(fetch('http://fetched.example.test/e'));
    assert.equal(proxy.seen.length, after, 'the proxy is not asked while off');
    assert.equal(await get(`http://127.0.0.1:${target.port}/`), 'direct');
  } finally {
    engine.deactivate();
    await close(proxy.server);
    await close(target.server);
  }
});

test('requests: the decision is made for each request; a wrapper left in place while the proxy is off sends everything direct', async () => {
  const proxy = await stubProxy();
  const engine = createEngineProxy({ env: {}, own: () => [], directHosts: () => [] });
  try {
    engine.activate(proxy.port);
    const router = http.request;
    engine._state.active = false; // the state of the moment says not ready
    assert.match(await tryGet('http://late.example.test/', { timeout: 500 }), /^error /);
    assert.equal(proxy.seen.length, 0, 'fail open: nothing goes to a proxy that is not ready');
    engine._state.active = true;
    assert.equal(await get('http://late.example.test/'), 'via-proxy', 'ready again: the same router proxies');
    assert.equal(http.request, router);
    // A change of port builds the proxy's agents again and keeps the wrappers.
    const other = await stubProxy();
    engine.activate(other.port);
    assert.equal(http.request, router, 'the same wrappers');
    assert.equal(await get('http://moved.example.test/'), 'via-proxy');
    assert.ok(other.seen.some(line => /moved\.example\.test/.test(line)), 'the new port is used');
    await close(other.server);
  } finally { engine.deactivate(); await close(proxy.server); }
});

test('requests: the GitHub call sites that give their own agent are not proxied twice', async () => {
  const proxy = await stubProxy();
  const env = {};
  const engine = createEngineProxy({ env, own: () => [], directHosts: () => [] });
  try {
    engine.activate(proxy.port);
    // lib/local-proxy.js builds its agent from the HTTPS_PROXY the engine proxy set.
    const options = localProxy.githubRequestOptions(env);
    assert.ok(options.agent, 'the variable gives the agent');
    await new Promise(resolve => https.get('https://api.github.example.test/x', { ...options, timeout: 1000 }, response => { response.resume(); resolve(); }).on('error', () => resolve()).on('timeout', function onTimeout() { this.destroy(); }));
    assert.equal(proxy.seen.filter(line => line.startsWith('CONNECT api.github.example.test')).length, 1, proxy.seen.join(' | '));
  } finally { engine.deactivate(); await close(proxy.server); }
});

test('a port that does not accept a connection is no reason for an error in activate', () => {
  const engine = createEngineProxy({ env: {} });
  try {
    assert.throws(() => engine.activate(0), TypeError);
    assert.throws(() => engine.activate('1'), TypeError);
    engine.activate(1); // nothing listens: only a request would find out
    assert.equal(engine.isActive(), true);
  } finally { engine.deactivate(); }
  assert.equal(net.isIP('127.0.0.1'), 4);
});
