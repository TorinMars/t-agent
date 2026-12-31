// The News app (docs/design/news.md): the parser, the store (seeding, retention, read state), the refresh, the proxy option of lib/safe-fetch.js, the
// routes and what the main engine runs for another engine. No network: fixture feeds and a fake request.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');
const express = require('express');
const { parseFeed, decodeBytes, decodeEntities } = require('../services/news-feed');
const { createNewsService, readFeed, DEFAULT_FEEDS, KEEP_PER_FEED, FRESH_MS, FAILED_RETRY_MS, SOURCE_BUDGET_MS, REMOVED_KEEP_MS } = require('../services/news');
const { createNewsBackend, allowsHomeRequest, timeoutMs } = require('../services/news-home');
const { createNewsRouter } = require('../routes/news');
const { safeFetch, SafeFetchError } = require('../lib/safe-fetch');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const database = () => { const db = new Database(':memory:'); db.exec(SCHEMA); return db; };

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Fixture &amp; Co</title>
<item><title><![CDATA[One <b>&amp; only</b>]]></title><link>/posts/one</link><guid isPermaLink="false">g-1</guid><pubDate>Tue, 29 Dec 2026 08:00:00 GMT</pubDate>
<dc:creator>Ada</dc:creator><description>&lt;p&gt;Short &amp;amp; sweet&lt;/p&gt;</description><content:encoded><![CDATA[<p>Full <a href="more">text</a> <img src="/i.png"></p>]]></content:encoded></item>
<item><title>Two &#8217;s &amp;#8217;</title><guid>https://fixture.example/posts/two</guid></item>
<item><description>Only a description, no title or date</description><link>https://fixture.example/three</link></item>
</channel></rss>`;
const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title type="text">Atom feed</title>
<entry><title type="html">A &amp;lt;tag&amp;gt;</title><id>tag:x,1</id><link rel="self" href="https://x.example/self"/><link rel="alternate" type="text/html" href="entry/1"/>
<updated>2026-12-20T10:00:00Z</updated><author><name>Grace</name></author><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>a &lt; b</p></div></content></entry>
<entry><title>B</title><id>tag:x,2</id><link href="https://x.example/2"/><published>2026-12-21T10:00:00Z</published><summary>plain summary</summary></entry></feed>`;
const RDF = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel rdf:about="https://r.example/"><title>RDF</title></channel><item rdf:about="https://r.example/1"><title>R1</title><link>https://r.example/1</link><dc:date>2026-12-01T00:00:00Z</dc:date></item></rdf:RDF>`;

test('RSS 2.0: CDATA, entities, content:encoded, relative links, a missing title or guid', () => {
  const feed = parseFeed(RSS, 'https://fixture.example/feed.xml');
  assert.equal(feed.title, 'Fixture & Co');
  assert.equal(feed.items.length, 3);
  const [one, two, three] = feed.items;
  assert.equal(one.title, 'One & only');
  assert.equal(one.url, 'https://fixture.example/posts/one');
  assert.equal(one.guid, 'g-1');
  assert.equal(one.author, 'Ada');
  assert.equal(one.published, Date.parse('2026-12-29T08:00:00Z'));
  assert.equal(one.summary, '<p>Short &amp; sweet</p>');
  assert.equal(one.content, '<p>Full <a href="https://fixture.example/posts/more">text</a> <img src="https://fixture.example/i.png"></p>');
  assert.equal(two.title, 'Two \u2019s \u2019');
  assert.equal(two.url, 'https://fixture.example/posts/two', 'a guid that is an address stands for the link');
  assert.equal(two.published, null);
  assert.equal(three.title, 'Only a description, no title or date');
  assert.equal(three.guid, 'https://fixture.example/three');
});

test('Atom and RDF', () => {
  const atom = parseFeed(ATOM, 'https://x.example/feed/');
  assert.equal(atom.title, 'Atom feed');
  assert.equal(atom.items[0].title, 'A <tag>', 'an HTML title decodes to the text it shows');
  assert.equal(atom.items[0].url, 'https://x.example/feed/entry/1');
  assert.match(atom.items[0].content, /<p>a &lt; b<\/p>/);
  assert.equal(atom.items[0].author, 'Grace');
  assert.equal(atom.items[1].summary, 'plain summary');
  const rdf = parseFeed(RDF, 'https://r.example/');
  assert.deepEqual([rdf.title, rdf.items[0].title, rdf.items[0].published], ['RDF', 'R1', Date.parse('2026-12-01T00:00:00Z')]);
});

test('not a feed, a document type with entities, charsets', () => {
  assert.throws(() => parseFeed('<!doctype html><html><body>hi</body></html>', 'https://a.example/'), /RSS or Atom/);
  assert.throws(() => parseFeed('{"a":1}', 'https://a.example/'), /RSS or Atom/);
  const bomb = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><rss><channel><title>&b;</title><item><title>&b;</title><guid>1</guid></item></channel></rss>`;
  const feed = parseFeed(bomb, 'https://a.example/');
  assert.equal(feed.items[0].title, '&b;', 'no entity of the document is expanded');
  assert.equal(decodeEntities('&amp;lt; &nosuch; &#x41; &#1114112;'), '&lt; &nosuch; A &#1114112;');
  const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf\u00e9</a>', 'latin1');
  assert.match(decodeBytes(latin), /caf\u00e9/);
  assert.match(decodeBytes(latin, 'text/xml; charset="iso-8859-1"'), /caf\u00e9/);
  assert.match(decodeBytes(Buffer.from('<a>\u4e2d</a>'), 'text/xml; charset=nonsense'), /\u4e2d/);
});

const item = (n, extra = {}) => ({ guid: `g${n}`, url: `https://a.example/${n}`, title: `T${n}`, author: '', published: n * 1000, summary: '', content: `<p>${n}<script>x()</script></p>`, ...extra });
const feedOf = items => ({ title: 'Fixture', items });

test('the default feeds are added once; a removed one does not come back', () => {
  const db = database();
  let at = 1_000_000;
  const service = createNewsService({ db, now: () => at });
  const names = service.feeds().feeds.map(feed => feed.name);
  assert.deepEqual(names, DEFAULT_FEEDS.map(([name]) => name));
  assert.equal(names[6], 'ITHome');
  assert.ok(service.feeds().feeds.every(feed => feed.builtin && feed.enabled));
  const gone = service.feeds().feeds[0];
  service.removeFeed(gone.id);
  assert.equal(service.feeds().feeds.length, 6);
  service.restoreFeed(gone.id);
  assert.equal(service.feeds().feeds.length, 7);
  service.removeFeed(gone.id);
  at += REMOVED_KEEP_MS + 1;
  const again = createNewsService({ db, now: () => at });
  assert.equal(again.feeds().feeds.length, 6);
  assert.throws(() => again.restoreFeed(gone.id), { code: 'NEWS_NOT_FOUND' });
});

test('the newest 200 articles per feed stay, the read state stays with the row, undated items keep their order', () => {
  const db = database();
  const service = createNewsService({ db, now: () => 10_000_000 });
  const [feed] = service.feeds().feeds;
  const items = Array.from({ length: KEEP_PER_FEED + 30 }, (_, i) => item(i + 1));
  assert.equal(service.store(feed.id, items), KEEP_PER_FEED);
  const first = service.list({ feed: feed.id, limit: 200 });
  assert.equal(first.articles.length, KEEP_PER_FEED);
  assert.equal(first.articles[0].title, `T${KEEP_PER_FEED + 30}`);
  assert.equal(first.unread, KEEP_PER_FEED);
  const read = first.articles[0].id;
  service.mark(read, true);
  assert.equal(service.store(feed.id, [...items, item(9999)]), 1);
  const after = service.list({ feed: feed.id, limit: 200 });
  assert.equal(after.articles.length, KEEP_PER_FEED);
  assert.equal(after.articles.find(row => row.id === read).read, true);
  const other = service.feeds().feeds[1];
  service.store(other.id, [item(1, { published: null }), item(2, { published: null })]);
  assert.deepEqual(service.list({ feed: other.id }).articles.map(row => row.title), ['T1', 'T2']);
});

test('pages, filters, mark all and undo, the content cleaned on the way out', () => {
  const db = database();
  const service = createNewsService({ db, now: () => 10_000_000 });
  const [a, b] = service.feeds().feeds;
  service.store(a.id, [item(1), item(3), item(5)]);
  service.store(b.id, [item(2, { guid: 'x2' }), item(4, { guid: 'x4' })]);
  const page = service.list({ limit: 2 });
  assert.deepEqual(page.articles.map(row => row.title), ['T5', 'T4']);
  const next = service.list({ limit: 2, cursor: page.nextCursor });
  assert.deepEqual(next.articles.map(row => row.title), ['T3', 'T2']);
  assert.deepEqual(service.list({ cursor: next.nextCursor, limit: 2 }).nextCursor, null);
  const { ids } = service.markAll({ feed: b.id });
  assert.equal(ids.length, 2);
  assert.equal(service.list({ unread: true }).articles.length, 3);
  service.markMany(ids, false);
  assert.equal(service.list({ unread: true }).articles.length, 5);
  service.updateFeed(b.id, { enabled: false });
  assert.equal(service.list({}).articles.length, 3);
  const opened = service.article(page.articles[0].id);
  assert.equal(opened.html, '<p>5</p>');
  assert.equal(opened.source, a.name);
  assert.throws(() => service.article(999999), { code: 'NEWS_NOT_FOUND' });
  assert.throws(() => service.mark(page.articles[0].id, 'yes'), { code: 'NEWS_INVALID' });
});

test('a link-only item answers its discussion and points instead of text; a body with nothing to show is empty', () => {
  const db = database();
  const service = createNewsService({ db });
  const id = service.feeds().feeds[0].id;
  const hn = '<p>Article URL: <a href="https://a.example/x">https://a.example/x</a></p> <p>Comments URL: <a href="https://news.example/item?id=1&amp;p=2">https://news.example/item?id=1&amp;p=2</a></p> <p>Points: 141</p> <p># Comments: 27</p>';
  const item = (guid, summary) => ({ guid, url: `https://a.example/${guid}`, title: guid, author: '', published: guid.length, summary, content: '' });
  service.store(id, [item('h', hn), item('nn', '<p> </p>'), item('ask', `<p>A question</p>${hn}`), item('pict', '<p><img src="https://a.example/i.png"></p>')]);
  const opened = Object.fromEntries(service.list({}).articles.map(row => [row.title, service.article(row.id)]));
  assert.deepEqual([opened.h.html, opened.h.link], ['', { comments: 'https://news.example/item?id=1&p=2', points: 141, count: 27 }]);
  assert.deepEqual([opened.nn.html, opened.nn.link], ['', null]);
  assert.match(opened.ask.html, /A question/);
  assert.equal(opened.ask.link, null);
  assert.match(opened.pict.html, /<img/);
});

test('refresh: only stale feeds unless forced, one failing feed keeps its error, concurrent refreshes share one run', async () => {
  const db = database();
  let at = 10_000_000;
  const reads = [];
  let release;
  let gate = null;
  const read = async url => {
    reads.push(url);
    if (gate) await gate;
    if (url.includes('openai')) throw new SafeFetchError('FETCH_STATUS', 'The address answered 500');
    return feedOf([item(1, { guid: url })]);
  };
  const service = createNewsService({ db, read, now: () => at, log: () => {} });
  gate = new Promise(resolve => { release = resolve; });
  const first = service.refresh();
  const second = service.refresh({ force: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(reads.length <= 4, 'at most four at a time');
  release();
  gate = null;
  const [one, two] = await Promise.all([first, second]);
  assert.equal(reads.length, DEFAULT_FEEDS.length, 'each feed once');
  assert.equal(one.added, DEFAULT_FEEDS.length - 1);
  assert.deepEqual(two, one);
  const feeds = service.feeds().feeds;
  assert.equal(feeds[0].error, 'The address answered 500');
  assert.equal(feeds[1].error, '');
  assert.deepEqual(await service.refresh(), { added: 0, pending: false });
  assert.equal(reads.length, 7);
  at += FRESH_MS;
  await service.refresh();
  assert.equal(reads.length, 14);
  await service.refresh({ force: true });
  assert.equal(reads.length, 21);
});

test('refresh answers pending when the run takes longer than a call may wait', async () => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const service = createNewsService({ db: database(), read: async () => { await slow; return feedOf([]); }, waitMs: 20 });
  assert.deepEqual(await service.refresh(), { added: 0, pending: true });
  release();
});

// A service with one source, a fake clock that the pauses and the reads move, and a read that follows a script.
function retrying(script, { takes = 0 } = {}) {
  let at = 10_000_000;
  const calls = [];
  const pauses = [];
  const db = database();
  const service = createNewsService({
    db, now: () => at, log: () => {},
    sleep: async ms => { pauses.push(ms); at += ms; },
    read: async (url, options) => {
      calls.push(options.timeoutMs);
      at += Math.min(takes, options.timeoutMs);
      const step = script[Math.min(calls.length, script.length) - 1];
      if (step) throw step;
      return feedOf([item(1)]);
    },
  });
  for (const feed of service.feeds().feeds.slice(1)) service.removeFeed(feed.id);
  return { service, calls, pauses, error: () => service.feeds().feeds[0].error, pass: ms => { at += ms; } };
}
const unreachable = () => new SafeFetchError('FETCH_FAILED', 'The address could not be reached');

test('a passing failure is tried again: it then succeeds, or gives up after three attempts', async () => {
  for (const failure of [unreachable(), new SafeFetchError('FETCH_TIMEOUT', 'late'), new SafeFetchError('FETCH_STATUS', 'bad gateway', { status: 502 })]) {
    const ok = retrying([failure, null]);
    assert.equal((await ok.service.refresh()).added, 1);
    assert.deepEqual([ok.calls.length, ok.pauses, ok.error()], [2, [1000], '']);
  }
  const never = retrying([unreachable()]);
  await never.service.refresh();
  assert.deepEqual([never.calls.length, never.pauses, never.error()], [3, [1000, 3000], 'The address could not be reached']);
});

test('a refused address, a 4xx, a large file and an answer that is not a feed are not tried again', async () => {
  const { FeedError } = require('../services/news-feed');
  const failures = [new SafeFetchError('FETCH_STATUS', 'gone', { status: 404 }), new SafeFetchError('URL_BLOCKED_ADDRESS', 'no'), new SafeFetchError('FETCH_TOO_LARGE', 'big'), new FeedError()];
  for (const failure of failures) {
    const run = retrying([failure]);
    await run.service.refresh();
    assert.deepEqual([run.calls.length, run.pauses], [1, []], failure.message);
  }
});

test('all attempts of a source stay within its time budget', async () => {
  const slow = retrying([new SafeFetchError('FETCH_TIMEOUT', 'late')], { takes: 60_000 });
  await slow.service.refresh();
  assert.deepEqual(slow.calls, [20_000, SOURCE_BUDGET_MS - 21_000]);
  assert.ok(slow.calls.reduce((a, b) => a + b, 0) + slow.pauses.reduce((a, b) => a + b, 0) <= SOURCE_BUDGET_MS);
});

test('a source whose last read failed is due again after one minute, a good one after ten', async () => {
  const failed = retrying([new SafeFetchError('FETCH_STATUS', 'gone', { status: 404 }), null]);
  await failed.service.refresh();
  failed.pass(FAILED_RETRY_MS - 1);
  await failed.service.refresh();
  assert.equal(failed.calls.length, 1);
  failed.pass(1);
  await failed.service.refresh();
  assert.deepEqual([failed.calls.length, failed.error()], [2, '']);
  failed.pass(FAILED_RETRY_MS);
  await failed.service.refresh();
  assert.equal(failed.calls.length, 2);
  failed.pass(FRESH_MS);
  await failed.service.refresh();
  assert.equal(failed.calls.length, 3);
});

test('adding a feed reads it first and says why it cannot be read', async () => {
  const db = database();
  const service = createNewsService({ db, read: async url => { if (url.includes('bad')) throw new SafeFetchError('URL_NOT_HTTPS', 'Only https addresses are allowed'); return { title: 'Its own title', items: [item(1)] }; } });
  const added = await service.addFeed({ url: 'blog.example.com/feed' });
  assert.deepEqual([added.name, added.url, added.builtin], ['Its own title', 'https://blog.example.com/feed', false]);
  await assert.rejects(service.addFeed({ url: 'https://blog.example.com/feed' }), { code: 'NEWS_FEED_EXISTS' });
  await assert.rejects(service.addFeed({ url: 'http://bad.example.com/' }), { code: 'NEWS_FEED_UNREADABLE', message: 'Only https addresses are allowed' });
  await assert.rejects(service.addFeed({ url: '  ' }), { code: 'NEWS_INVALID' });
  service.removeFeed(added.id);
  const back = await service.addFeed({ url: 'https://blog.example.com/feed', name: 'Mine' });
  assert.deepEqual([back.id, back.name], [added.id, 'Mine']);
});

test('readFeed asks with its own name, a feed Accept header and 5 MB, and decodes the answer', async () => {
  let options;
  const fetch = async (url, given) => { options = given; return { url: 'https://fixture.example/feed', body: Buffer.from(RSS), headers: { 'content-type': 'application/rss+xml; charset=utf-8' } }; };
  const feed = await readFeed('https://fixture.example/feed', { fetch, env: { HTTPS_PROXY: 'http://127.0.0.1:1' } });
  assert.equal(feed.items.length, 3);
  assert.equal(options.headers['User-Agent'], 'T-Agent-News');
  assert.match(options.headers.Accept, /rss\+xml.*atom\+xml/);
  assert.equal(options.maxBytes, 5 * 1024 * 1024);
  assert.equal(options.raw, true);
  assert.ok(options.proxyAgent, 'the proxy variables are honoured');
  for (const [encoding, pack] of [['br', zlib.brotliCompressSync], ['gzip', zlib.gzipSync]]) {
    const packed = async () => ({ url: 'https://fixture.example/feed', body: pack(Buffer.from(RSS)), headers: { 'content-encoding': encoding } });
    assert.equal((await readFeed('https://fixture.example/feed', { fetch: packed, env: {} })).items.length, 3, encoding);
  }
  const bomb = async () => ({ url: 'https://fixture.example/feed', body: zlib.gzipSync(Buffer.alloc(6 * 1024 * 1024)), headers: { 'content-encoding': 'gzip' } });
  await assert.rejects(readFeed('https://fixture.example/feed', { fetch: bomb, env: {} }), { code: 'NEWS_FEED_UNREADABLE' });
  await readFeed('https://fixture.example/feed', { fetch, env: {} });
  assert.equal(options.proxyAgent, null);
});

// A request function: `behave(options)` answers 'error' (cannot connect), 'hang', or a status.
function fakeRequest(behave) {
  const seen = [];
  const request = (options, onResponse) => {
    seen.push(options);
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const what = behave(options);
      if (what === 'error') { req.emit('error', new Error('ECONNREFUSED')); return; }
      if (what === 'hang') return;
      const response = new EventEmitter();
      Object.assign(response, { statusCode: what, headers: { 'content-type': 'text/xml' }, resume() {}, destroy() {} });
      onResponse(response);
      setImmediate(() => { response.emit('data', Buffer.from('ok')); response.emit('end'); });
    });
    return req;
  };
  return { request, seen };
}
const resolve = async () => ['93.184.216.34'];
const agent = {};

test('safeFetch with a proxy agent: through the proxy, direct once when it cannot connect, never for an answer, the checks kept', async () => {
  const through = fakeRequest(() => 200);
  const answer = await safeFetch('https://a.example/', { resolve, request: through.request, proxyAgent: agent, raw: true });
  assert.equal(answer.body.toString(), 'ok');
  assert.equal(answer.headers['content-type'], 'text/xml');
  assert.equal(through.seen.length, 1);
  assert.equal(through.seen[0].agent, agent);
  await new Promise(done => through.seen[0].lookup('a.example', {}, (error, address) => { assert.equal(address, '93.184.216.34'); done(); }));

  const down = fakeRequest(options => (options.agent ? 'error' : 200));
  assert.equal((await safeFetch('https://a.example/', { resolve, request: down.request, proxyAgent: agent })).body, 'ok');
  assert.deepEqual(down.seen.map(item => Boolean(item.agent)), [true, false]);

  const hangs = fakeRequest(options => (options.agent ? 'hang' : 200));
  assert.equal((await safeFetch('https://a.example/', { resolve, request: hangs.request, proxyAgent: agent, timeoutMs: 100 })).body, 'ok');

  const refused = fakeRequest(() => 403);
  await assert.rejects(safeFetch('https://a.example/', { resolve, request: refused.request, proxyAgent: agent }), { code: 'FETCH_STATUS' });
  assert.equal(refused.seen.length, 1);

  const none = fakeRequest(() => 'error');
  await assert.rejects(safeFetch('https://a.example/', { resolve, request: none.request, proxyAgent: agent }), { code: 'FETCH_FAILED' });
  assert.equal(none.seen.length, 2);

  await assert.rejects(safeFetch('https://a.example/', { resolve: async () => ['127.0.0.1'], request: through.request, proxyAgent: agent }), { code: 'URL_BLOCKED_ADDRESS' });
  await assert.rejects(safeFetch('http://a.example/', { resolve, request: through.request, proxyAgent: agent }), { code: 'URL_NOT_HTTPS' });

  const polluted = async () => ['31.13.95.18', '2001::82d3:f96'];
  assert.equal((await safeFetch('https://a.example/', { resolve: polluted, request: fakeRequest(() => 200).request, proxyAgent: agent })).body, 'ok', 'a Teredo answer of a polluted DNS does not stop the proxy route');
  await assert.rejects(safeFetch('https://a.example/', { resolve: polluted, request: fakeRequest(() => 200).request }), { code: 'URL_BLOCKED_ADDRESS' });
  await assert.rejects(safeFetch('https://a.example/', { resolve: async () => ['2001::82d3:f96'], request: fakeRequest(() => 200).request, proxyAgent: agent }), { code: 'URL_BLOCKED_ADDRESS' });
  await assert.rejects(safeFetch('https://a.example/', { resolve: async () => ['31.13.95.18', '10.0.0.1'], request: fakeRequest(() => 200).request, proxyAgent: agent }), { code: 'URL_BLOCKED_ADDRESS' });

  const plain = fakeRequest(() => 200);
  await safeFetch('https://a.example/', { resolve, request: plain.request });
  assert.equal('agent' in plain.seen[0], false, 'nothing changes without the option');
});

async function withServer(router, run) {
  const app = express();
  app.use('/api/news', router);
  const server = await new Promise(done => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
  const call = (method, url, body) => new Promise((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: `/api/news${url}`, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => done({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', fail);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  try { await run(call); } finally { server.close(); }
}

test('the routes answer the feeds and articles, and refuse with a code and a sentence', async () => {
  const service = createNewsService({ db: database(), read: async () => feedOf([item(1)]), log: () => {} });
  await withServer(createNewsRouter({ backend: createNewsBackend({ service }) }), async call => {
    const feeds = (await call('GET', '/feeds')).body.feeds;
    assert.equal(feeds.length, 7);
    assert.equal((await call('POST', '/refresh', {})).body.pending, false);
    const list = (await call('POST', '/articles/list', { limit: 3 })).body;
    assert.equal(list.articles.length, 3);
    const id = list.articles[0].id;
    assert.equal((await call('GET', `/articles/${id}`)).body.title, 'T1');
    assert.equal((await call('POST', `/articles/${id}/mark`, { read: true })).status, 200);
    assert.equal((await call('POST', '/articles/mark-all', {})).body.ids.length, 6);
    assert.equal((await call('POST', '/articles/mark-many', { ids: [id], read: false })).status, 200);
    assert.equal((await call('PATCH', `/feeds/${feeds[0].id}`, { enabled: false })).body.enabled, false);
    assert.equal((await call('DELETE', `/feeds/${feeds[0].id}`)).status, 204);
    assert.equal((await call('POST', `/feeds/${feeds[0].id}/restore`, {})).status, 200);
    const missing = await call('GET', '/articles/999999');
    assert.deepEqual([missing.status, missing.body.error], [404, 'NEWS_NOT_FOUND']);
    assert.equal((await call('POST', '/feeds', { url: '' })).body.error, 'NEWS_INVALID');
  });
});

test('the main engine runs exactly the listed requests for another engine', () => {
  const allowed = [['GET', '/news/feeds'], ['POST', '/news/feeds'], ['PATCH', '/news/feeds/nf-0123abcd'], ['DELETE', '/news/feeds/nf-0123abcd'], ['POST', '/news/feeds/nf-0123abcd/restore'],
    ['POST', '/news/articles/list'], ['GET', '/news/articles/12'], ['POST', '/news/articles/12/mark'], ['POST', '/news/articles/mark-all'], ['POST', '/news/articles/mark-many'], ['POST', '/news/refresh']];
  for (const [method, url] of allowed) assert.equal(allowsHomeRequest(method, url), true, `${method} ${url}`);
  for (const [method, url] of [['GET', '/news/articles'], ['DELETE', '/news/articles/1'], ['GET', '/news/feeds/nf-0123abcd'], ['POST', '/news/refresh/x'], ['GET', '/news/../mail/status'], ['POST', '/news/feeds/../../x']]) {
    assert.equal(allowsHomeRequest(method, url), false, `${method} ${url}`);
  }
  assert.ok(timeoutMs('POST', '/news/refresh') > 45000);
  assert.ok(timeoutMs('POST', '/news/refresh') < 60000, 'inside the call to the main engine');
  assert.equal(timeoutMs('GET', '/news/feeds'), null);
});

test('another main engine: every call goes there; an older or an absent one', async () => {
  const calls = [];
  let answer = { status: 200, body: { feeds: [] } };
  let at = { mode: 'other', reason: null, name: 'T01' };
  const home = { home: () => at, reach: async () => at, call: async (feature, request) => { calls.push([feature, request.method, request.path]); return answer; } };
  const service = { feeds: () => ({ feeds: ['local'] }) };
  const backend = createNewsBackend({ service, home });
  assert.deepEqual(await backend.feeds(), { feeds: [] });
  assert.deepEqual(calls, [['news', 'GET', '/news/feeds']]);
  answer = { status: 409, body: { error: 'NEWS_FEED_EXISTS', message: 'This feed is already added' } };
  await assert.rejects(backend.feeds(), { code: 'NEWS_FEED_EXISTS', statusCode: 409 });
  answer = { status: 404, body: { error: 'PERSONAL_HOME_NOT_ALLOWED' } };
  await assert.rejects(backend.feeds(), { code: 'NEWS_MAIN_OFFLINE' });
  at = { mode: 'other', reason: 'OFFLINE', name: 'T01' };
  await assert.rejects(backend.feeds(), { code: 'NEWS_MAIN_OFFLINE', statusCode: 503 });
  at = { mode: 'other', reason: 'UNSUPPORTED', name: 'T01' };
  assert.deepEqual(await backend.feeds(), { feeds: ['local'] }, 'an older main engine: this engine keeps its own');
  at = { mode: 'none' };
  assert.equal(backend.mode(), 'none');
});
