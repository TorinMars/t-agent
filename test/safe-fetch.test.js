// lib/safe-fetch.js: the guarded GET of an address the person typed. A fake resolver and a fake request stand in for the network: private, loopback and
// link-local addresses (also as an answer of the resolver, as a literal, wrapped in IPv6 and after a redirect), the pinned connection, the size limit, the
// deadline, the redirect limit and the status.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { safeFetch, isPublicAddress, SafeFetchError } = require('../lib/safe-fetch');

// A fake `https.request`: `routes` maps a host name to a function (options) -> { status, headers, chunks[] } or 'hang' or 'error'.
function fakeNetwork(routes) {
  const seen = [];
  const request = (options, onResponse) => {
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; };
    req.end = () => {
      seen.push(options);
      const answer = routes[options.hostname] ? routes[options.hostname](options) : { status: 404, chunks: [] };
      if (answer === 'hang') return;
      if (answer === 'error') { setImmediate(() => req.emit('error', new Error('boom'))); return; }
      const response = new EventEmitter();
      response.statusCode = answer.status;
      response.headers = answer.headers || {};
      response.resume = () => {};
      response.destroy = () => { response.destroyed = true; };
      setImmediate(() => {
        onResponse(response);
        for (const chunk of answer.chunks || []) { if (!response.destroyed) response.emit('data', Buffer.from(chunk)); }
        if (!response.destroyed) response.emit('end');
      });
    };
    return req;
  };
  return { request, seen };
}
const resolver = table => async host => { if (!(host in table)) throw new Error('ENOTFOUND'); return table[host]; };
const code = promise => promise.then(() => null, error => error.code);

test('addresses: only public unicast addresses are allowed', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublicAddress(address), true, address);
  for (const address of [
    '127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '198.18.0.1', '224.0.0.1',
    '255.255.255.255', '192.0.2.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.1.2.3',
    '64:ff9b::7f00:1', '2002:7f00:1::1', 'not an address', '',
  ]) assert.equal(isPublicAddress(address), false, address);
});

test('a public answer is fetched, pinned to the address that was checked', async () => {
  const network = fakeNetwork({ 'rules.example.com': () => ({ status: 200, chunks: ['{"a":', '1}'] }) });
  const answer = await safeFetch('https://rules.example.com/a.json?x=1#frag', { resolve: resolver({ 'rules.example.com': ['93.184.216.34'] }), request: network.request });
  assert.deepEqual(answer, { status: 200, url: 'https://rules.example.com/a.json?x=1#frag', body: '{"a":1}' });
  const options = network.seen[0];
  assert.equal(options.path, '/a.json?x=1');
  assert.equal(options.servername, 'rules.example.com');
  await new Promise(resolve => options.lookup('rules.example.com', {}, (error, address, family) => { assert.deepEqual([error, address, family], [null, '93.184.216.34', 4]); resolve(); }));
  await new Promise(resolve => options.lookup('rules.example.com', { all: true }, (error, list) => { assert.deepEqual(list, [{ address: '93.184.216.34', family: 4 }]); resolve(); }));
});

test('a private, loopback or link-local address is refused: typed as a literal, or as the answer of the name', async () => {
  const network = fakeNetwork({});
  const resolve = resolver({ 'a.example.com': ['93.184.216.34', '10.0.0.5'], 'local.example.com': ['127.0.0.1'], 'v6.example.com': ['::1'], 'meta.example.com': ['169.254.169.254'] });
  for (const address of ['https://127.0.0.1/a.json', 'https://[::1]/a.json', 'https://10.1.2.3/a.json', 'https://169.254.169.254/latest', 'https://[::ffff:192.168.0.1]/a.json',
    'https://a.example.com/a.json', 'https://local.example.com/a', 'https://v6.example.com/a', 'https://meta.example.com/a']) {
    assert.equal(await code(safeFetch(address, { resolve, request: network.request })), 'URL_BLOCKED_ADDRESS', address);
  }
  assert.equal(network.seen.length, 0, 'no request was made to any of them');
});

test('a redirect to a private address is refused; a redirect to another public host is followed', async () => {
  const network = fakeNetwork({
    'one.example.com': () => ({ status: 302, headers: { location: 'https://internal.example.com/x' } }),
    'two.example.com': () => ({ status: 301, headers: { location: '/second' } }),
    'three.example.com': () => ({ status: 200, chunks: ['ok'] }),
    'ip.example.com': () => ({ status: 302, headers: { location: 'https://127.0.0.1/x' } }),
    'plain.example.com': () => ({ status: 302, headers: { location: 'http://three.example.com/x' } }),
    'loop.example.com': () => ({ status: 302, headers: { location: 'https://loop.example.com/again' } }),
    'nowhere.example.com': () => ({ status: 302, headers: {} }),
  });
  const resolve = resolver({
    'one.example.com': ['93.184.216.34'], 'internal.example.com': ['192.168.1.9'], 'two.example.com': ['93.184.216.35'], 'three.example.com': ['93.184.216.36'],
    'ip.example.com': ['93.184.216.37'], 'plain.example.com': ['93.184.216.38'], 'loop.example.com': ['93.184.216.39'], 'nowhere.example.com': ['93.184.216.40'],
  });
  assert.equal(await code(safeFetch('https://one.example.com/a', { resolve, request: network.request })), 'URL_BLOCKED_ADDRESS');
  assert.equal(await code(safeFetch('https://ip.example.com/a', { resolve, request: network.request })), 'URL_BLOCKED_ADDRESS');
  assert.equal(await code(safeFetch('https://plain.example.com/a', { resolve, request: network.request })), 'URL_NOT_HTTPS');
  assert.equal(await code(safeFetch('https://loop.example.com/a', { resolve, request: network.request })), 'FETCH_TOO_MANY_REDIRECTS');
  assert.equal(await code(safeFetch('https://nowhere.example.com/a', { resolve, request: network.request })), 'FETCH_STATUS');
  const hops = fakeNetwork({ 'two.example.com': () => ({ status: 301, headers: { location: 'https://three.example.com/final' } }), 'three.example.com': () => ({ status: 200, chunks: ['done'] }) });
  const answer = await safeFetch('https://two.example.com/start', { resolve, request: hops.request });
  assert.equal(answer.body, 'done');
  assert.equal(answer.url, 'https://three.example.com/final');
});

test('only https on port 443 without a user name; a bad address and a name that does not resolve', async () => {
  const network = fakeNetwork({});
  const resolve = resolver({ 'rules.example.com': ['93.184.216.34'] });
  const run = address => code(safeFetch(address, { resolve, request: network.request }));
  assert.equal(await run('http://rules.example.com/a'), 'URL_NOT_HTTPS');
  assert.equal(await run('ftp://rules.example.com/a'), 'URL_NOT_HTTPS');
  assert.equal(await run('file:///etc/passwd'), 'URL_NOT_HTTPS');
  assert.equal(await run('https://user:pw@rules.example.com/a'), 'URL_INVALID');
  assert.equal(await run('https://rules.example.com:8443/a'), 'URL_INVALID');
  assert.equal(await run('not a url'), 'URL_INVALID');
  assert.equal(await run('https://missing.example.com/a'), 'FETCH_DNS');
  assert.equal(network.seen.length, 0);
});

test('a file that is too large is an error: by its announced length and by the bytes that arrive', async () => {
  const network = fakeNetwork({
    'big.example.com': () => ({ status: 200, headers: { 'content-length': '5000' }, chunks: ['x'] }),
    'stream.example.com': () => ({ status: 200, chunks: ['a'.repeat(600), 'b'.repeat(600)] }),
    'fits.example.com': () => ({ status: 200, chunks: ['a'.repeat(1000)] }),
  });
  const resolve = resolver({ 'big.example.com': ['93.184.216.34'], 'stream.example.com': ['93.184.216.35'], 'fits.example.com': ['93.184.216.36'] });
  assert.equal(await code(safeFetch('https://big.example.com/a', { resolve, request: network.request, maxBytes: 1000 })), 'FETCH_TOO_LARGE');
  assert.equal(await code(safeFetch('https://stream.example.com/a', { resolve, request: network.request, maxBytes: 1000 })), 'FETCH_TOO_LARGE');
  assert.equal((await safeFetch('https://fits.example.com/a', { resolve, request: network.request, maxBytes: 1000 })).body.length, 1000);
});

test('a server that never answers ends at the deadline; a failed connection and a status other than 200 are errors', async () => {
  const network = fakeNetwork({ 'slow.example.com': () => 'hang', 'down.example.com': () => 'error', 'gone.example.com': () => ({ status: 404, chunks: ['no'] }), 'bad.example.com': () => ({ status: 500, chunks: [] }) });
  const resolve = resolver({ 'slow.example.com': ['93.184.216.34'], 'down.example.com': ['93.184.216.35'], 'gone.example.com': ['93.184.216.36'], 'bad.example.com': ['93.184.216.37'] });
  const started = Date.now();
  assert.equal(await code(safeFetch('https://slow.example.com/a', { resolve, request: network.request, timeoutMs: 60 })), 'FETCH_TIMEOUT');
  assert.ok(Date.now() - started < 2000);
  assert.equal(await code(safeFetch('https://down.example.com/a', { resolve, request: network.request })), 'FETCH_FAILED');
  const error = await safeFetch('https://gone.example.com/a', { resolve, request: network.request }).catch(value => value);
  assert.ok(error instanceof SafeFetchError);
  assert.equal(error.code, 'FETCH_STATUS');
  assert.equal(error.status, 404);
  assert.equal(await code(safeFetch('https://bad.example.com/a', { resolve, request: network.request })), 'FETCH_STATUS');
});
