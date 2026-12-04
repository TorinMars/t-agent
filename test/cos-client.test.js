const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createCosClient, signPostPolicy, signParts } = require('../services/cos-client');
const { createFakeCos, check, postSignature, SECRET_ID, SECRET_KEY, BUCKET, REGION, HOST } = require('./helpers/fake-cos');

async function setup(t, options) {
  const fake = await createFakeCos(options);
  t.after(() => fake.close());
  return { fake, client: createCosClient(fake.options()) };
}
const read = async stream => { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return Buffer.concat(chunks); };

test('put, head, get and delete round trip, with keys that need escaping', async t => {
  const { fake, client } = await setup(t);
  const key = 'agent/2026-11-12/a b (1)!*\'.txt';
  await client.put(key, Buffer.from('hello'), { headers: { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="a.txt"' } });
  assert.equal(fake.objects.get(key).type, 'text/plain');
  const head = await client.head(key);
  assert.equal(head.res.headers['content-length'], '5');
  assert.equal(head.res.headers['content-type'], 'text/plain');
  assert.equal((await client.get(key)).content.toString(), 'hello');
  const streamed = await client.getStream(key);
  assert.equal((await read(streamed.stream)).toString(), 'hello');
  assert.equal(streamed.res.headers['content-length'], '5');
  await client.delete(key);
  assert.equal(fake.objects.size, 0);
});

test('a missing object is a 404 with the code NoSuchKey and the message holds no key', async t => {
  const { client } = await setup(t);
  for (const run of [() => client.get('nope.txt'), () => client.head('nope.txt'), () => client.getStream('nope.txt')]) {
    await assert.rejects(run, error => error.status === 404 && error.code === 'NoSuchKey' && !error.message.includes(SECRET_ID) && !error.message.includes(SECRET_KEY));
  }
});

test('putStream sends a known length as it is and keeps a stream of unknown length in a temporary file first', async t => {
  const { fake, client } = await setup(t);
  await client.putStream('known.bin', Readable.from([Buffer.from('abc'), Buffer.from('def')]), { contentLength: 6, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(fake.objects.get('known.bin').body.toString(), 'abcdef');
  await client.putStream('unknown.bin', Readable.from([Buffer.from('12'), Buffer.from('345')]), {});
  assert.equal(fake.objects.get('unknown.bin').body.toString(), '12345');
  await client.putStream('empty.bin', Readable.from([]), { contentLength: 0 });
  assert.equal(fake.objects.get('empty.bin').body.length, 0);
});

test('list reads objects, folders and the next marker, and decodes URL-encoded keys', async t => {
  const { fake, client } = await setup(t);
  for (const key of ['a/1.txt', 'a/2.txt', 'a/sub/3.txt', 'b c/4.txt', 'top.txt']) fake.store(key, Buffer.from(key));
  const top = await client.list({ delimiter: '/', 'max-keys': 100 });
  assert.deepEqual(top.objects.map(object => object.name), ['top.txt']);
  assert.deepEqual(top.prefixes.sort(), ['a/', 'b c/']);
  assert.equal(top.isTruncated, false);
  assert.equal(top.nextMarker, null);
  const inA = await client.list({ prefix: 'a/', delimiter: '/' });
  assert.deepEqual(inA.objects.map(object => object.name), ['a/1.txt', 'a/2.txt']);
  assert.deepEqual(inA.prefixes, ['a/sub/']);
  assert.equal(inA.objects[0].size, 'a/1.txt'.length);
  assert.equal(inA.objects[0].storageClass, 'STANDARD');
  // Without a delimiter COS names no marker: the last key is where the next page starts.
  const first = await client.list({ 'max-keys': 2 });
  assert.equal(first.isTruncated, true);
  assert.equal(first.nextMarker, 'a/2.txt');
  const next = await client.list({ 'max-keys': 2, marker: first.nextMarker });
  assert.deepEqual(next.objects.map(object => object.name), ['a/sub/3.txt', 'b c/4.txt']);
});

test('copy keeps the source metadata unless new ones are given, and deleteMulti reports what was removed', async t => {
  const { fake, client } = await setup(t);
  fake.store('src.html', Buffer.from('<b>x</b>'), { type: 'text/html', disposition: 'attachment; filename="s.html"', meta: { owner: 'me' } });
  const plain = await client.copy('copy-1.html', 'src.html');
  assert.match(plain.data.etag, /^"?[0-9a-f]{32}"?$/);
  assert.equal(fake.objects.get('copy-1.html').type, 'text/html');
  assert.equal(fake.objects.get('copy-1.html').meta.owner, 'me');
  await client.copy('copy-2.html', 'src.html', { headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="s.html"' }, meta: { owner: 'me' } });
  assert.equal(fake.objects.get('copy-2.html').type, 'application/octet-stream');
  assert.equal(fake.objects.get('copy-2.html').meta.owner, 'me');
  await client.copy('dir/with space & more.html', 'src.html');
  assert.ok(fake.objects.has('dir/with space & more.html'));
  const removed = await client.deleteMulti(['copy-1.html', 'dir/with space & more.html', 'never-was.html'], { quiet: false });
  assert.deepEqual(removed.deleted.map(item => item.Key), ['copy-1.html', 'dir/with space & more.html', 'never-was.html']);
  assert.deepEqual([...fake.objects.keys()].sort(), ['copy-2.html', 'src.html']);
});

test('a refused request carries only the COS error code and the status, never COS text that repeats the key', async t => {
  const { fake, client } = await setup(t);
  fake.failNext(403, 'AccessDenied');
  await assert.rejects(client.put('x.txt', Buffer.from('1')), error => {
    assert.equal(error.code, 'AccessDenied');
    assert.equal(error.status, 403);
    assert.equal(error.message, 'The COS request failed (AccessDenied)');
    assert.equal(JSON.stringify(error).includes(SECRET_ID), false);
    return true;
  });
  const wrong = createCosClient(fake.options({ accessKeySecret: 'another-secret' }));
  await assert.rejects(wrong.put('x.txt', Buffer.from('1')), error => error.code === 'SignatureDoesNotMatch' && !error.message.includes('another-secret'));
  const unknown = createCosClient(fake.options({ accessKeyId: 'AKIDsomeone-else' }));
  await assert.rejects(unknown.get('x.txt'), error => error.code === 'InvalidAccessKeyId');
});

test('a connection that fails is an error with a network code and no address in the message', async t => {
  const fake = await createFakeCos();
  const options = fake.options();
  await fake.close();
  const client = createCosClient(options);
  await assert.rejects(client.get('x'), error => error.code === 'ECONNREFUSED' && !error.message.includes('127.0.0.1'));
});

test('a signed link is a signed GET on the bucket host that the service accepts, and one for another key does not verify', async t => {
  const { client } = await setup(t);
  const url = new URL(await client.signatureUrlV4('GET', 3600, {}, 'agent/a b.png'));
  assert.equal(url.protocol, 'https:');
  assert.equal(url.host, HOST);
  assert.equal(decodeURIComponent(url.pathname), '/agent/a b.png');
  const query = Object.fromEntries(url.searchParams.entries());
  assert.equal(query['q-sign-algorithm'], 'sha1');
  assert.equal(query['q-ak'], SECRET_ID);
  assert.equal(query['q-header-list'], 'host');
  const [start, end] = query['q-key-time'].split(';').map(Number);
  assert.ok(end - start === 3600 && Math.abs(start - Date.now() / 1000) < 5);
  const authorization = url.search.slice(1);
  const verify = pathname => check({ authorization, method: 'GET', pathname, query: {}, headers: { host: HOST } });
  assert.equal(verify('/agent/a b.png'), '');
  assert.equal(verify('/agent/other.png'), 'SignatureDoesNotMatch');
  assert.equal(JSON.stringify(query).includes(SECRET_KEY), false);
});

test('the signatures follow the COS documents: a request, and a POST policy by its own steps', () => {
  // A request, from the steps of "Request signature": the string that is signed is built by hand here.
  const keyTime = '1700000000;1700000900';
  const parts = signParts({ secretId: 'AKID', secretKey: 'KEY', method: 'GET', pathname: '/a.txt', query: { prefix: 'a b' }, headers: { Host: 'h.example', 'Content-Type': 'x' }, keyTime });
  assert.equal(parts['q-header-list'], 'host', 'only the host and x-cos-* headers are signed');
  assert.equal(parts['q-url-param-list'], 'prefix');
  assert.equal(check({ authorization: Object.entries(parts).map(([k, v]) => `${k}=${v}`).join('&'), method: 'GET', pathname: '/a.txt', query: { prefix: 'a b' }, headers: { host: 'h.example' }, secretId: 'AKID', secretKey: 'KEY', now: 1700000100 * 1000 }), '');
  // A POST policy: SHA1 of the policy text, signed with the HMAC key of the time window.
  const policy = JSON.stringify({ expiration: '2026-12-04T10:00:00.000Z', conditions: [{ bucket: 'b-1' }] });
  assert.equal(signPostPolicy('KEY', keyTime, policy), postSignature('KEY', keyTime, policy));
  assert.notEqual(signPostPolicy('KEY', keyTime, policy), signPostPolicy('KEY', keyTime, `${policy} `));
  assert.match(signPostPolicy('KEY', keyTime, policy), /^[0-9a-f]{40}$/);
});

test('the real host is signed even when the test connects elsewhere, and the bucket host follows the region', () => {
  assert.equal(createCosClient({ region: REGION, bucket: BUCKET, accessKeyId: 'a', accessKeySecret: 'b' }).host, HOST);
});
