// The site of an address (extensions/chrome/site.js) and its data (psl-data.js, built by scripts/build-psl.js). No network needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'psl-data.js');
const load = () => import('../site.js');

test('subdomains of one domain are one site', async () => {
  const { siteOf } = await load();
  const a = siteOf('https://app.acme.example/path?q=1');
  const b = siteOf('https://login.acme.example/');
  assert.equal(a.key, 'https://acme.example');
  assert.equal(b.key, a.key);
  assert.equal(a.label, 'acme.example');
  assert.equal(a.host, 'app.acme.example');
  assert.equal(a.scheme, 'https');
});

test('the port is not part of the key of a domain name', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://acme.example:8443/').key, 'https://acme.example');
});

test('http and https are different sites; the http label shows the scheme', async () => {
  const { siteOf } = await load();
  const s = siteOf('https://acme.example/');
  const h = siteOf('http://acme.example/');
  assert.notEqual(s.key, h.key);
  assert.equal(h.key, 'http://acme.example');
  assert.equal(h.label, 'http://acme.example');
  assert.equal(s.label, 'acme.example');
});

test('IPv4 addresses: the port counts', async () => {
  const { siteOf } = await load();
  const a = siteOf('http://127.0.0.1:3000/');
  const b = siteOf('http://127.0.0.1:8080/');
  assert.equal(a.key, 'http://127.0.0.1:3000');
  assert.equal(a.label, '127.0.0.1:3000');
  assert.notEqual(a.key, b.key);
  assert.equal(siteOf('http://127.0.0.1/').key, 'http://127.0.0.1');
});

test('IPv6 address in brackets', async () => {
  const { siteOf } = await load();
  const s = siteOf('http://[::1]:3000/x');
  assert.equal(s.key, 'http://[::1]:3000');
  assert.equal(s.label, '[::1]:3000');
  assert.equal(siteOf('https://[::1]/').key, 'https://[::1]');
});

test('localhost and single-label hosts keep the port', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('http://localhost:5173/').key, 'http://localhost:5173');
  assert.equal(siteOf('http://localhost:5173/').label, 'localhost:5173');
  assert.equal(siteOf('http://localhost/').key, 'http://localhost');
  assert.equal(siteOf('https://intranet/').key, 'https://intranet');
  assert.equal(siteOf('http://intranet:81/').key, 'http://intranet:81');
});

test('app.localhost has two labels and no rule: its own site', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('http://app.localhost:3000/').key, 'http://app.localhost');
  assert.equal(siteOf('http://other.app.localhost/').key, 'http://app.localhost');
});

test('addresses that are not http(s) have no site', async () => {
  const { siteOf } = await load();
  for (const u of ['about:blank', 'chrome://settings', 'file:///tmp/a.html', 'chrome-extension://abc/page.html', 'data:text/plain,hi', 'ftp://acme.example/', 'not a url', '', undefined, null]) {
    assert.equal(siteOf(u), null, String(u));
  }
});

test('a punycode IDN host and a unicode host give the same site', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://xn--bcher-kva.example/').key, 'https://xn--bcher-kva.example');
  assert.equal(siteOf('https://shop.xn--bcher-kva.de/').key, 'https://xn--bcher-kva.de');
  assert.equal(siteOf('https://shop.bücher.de/').key, 'https://xn--bcher-kva.de');
});

test('a trailing dot and upper case do not change the site', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://acme.example./').key, 'https://acme.example');
  assert.equal(siteOf('https://App.ACME.Example/').key, 'https://acme.example');
});

test('private suffixes: every user of github.io is a different site', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://alice.github.io/').key, 'https://alice.github.io');
  assert.equal(siteOf('https://bob.github.io/').key, 'https://bob.github.io');
  assert.equal(siteOf('https://a.b.github.io/').key, 'https://b.github.io');
});

test('a host that is a public suffix is its own site', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://github.io/').key, 'https://github.io');
  assert.equal(siteOf('https://co.uk/').key, 'https://co.uk');
  assert.equal(siteOf('https://co.uk/').label, 'co.uk');
});

test('multi-label public suffix: foo.co.uk', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://www.foo.co.uk/').key, 'https://foo.co.uk');
  assert.equal(siteOf('https://foo.co.uk/').label, 'foo.co.uk');
});

test('an unlisted top-level domain uses the rule *', async () => {
  const { siteOf } = await load();
  assert.equal(siteOf('https://a.b.zzzz/').key, 'https://b.zzzz');
  assert.equal(siteOf('https://zzzz/').key, 'https://zzzz');
});

test('wildcard and exception rules', async () => {
  const { siteOf } = await load();
  // "*.ck" makes x.ck a public suffix; "!www.ck" makes www.ck registrable.
  assert.equal(siteOf('https://shop.x.ck/').key, 'https://shop.x.ck');
  assert.equal(siteOf('https://x.ck/').key, 'https://x.ck');
  assert.equal(siteOf('https://a.www.ck/').key, 'https://www.ck');
  assert.equal(siteOf('https://www.ck/').key, 'https://www.ck');
});

test('inSites matches by site key', async () => {
  const { inSites } = await load();
  assert.equal(inSites('https://login.acme.example/', ['https://acme.example']), true);
  assert.equal(inSites('http://acme.example/', ['https://acme.example']), false);
  assert.equal(inSites('https://other.example/', ['https://acme.example']), false);
  assert.equal(inSites('about:blank', ['https://acme.example']), false);
  assert.equal(inSites('https://acme.example/', undefined), false);
  assert.equal(inSites('http://127.0.0.1:3000/', ['http://127.0.0.1:3000']), true);
  assert.equal(inSites('http://127.0.0.1:3001/', ['http://127.0.0.1:3000']), false);
});

test('the data file is ASCII only, under 250 KB, with a header and enough rules', () => {
  const buf = fs.readFileSync(DATA);
  assert.ok(buf.length < 250 * 1024, `size ${buf.length}`);
  assert.ok(buf.length > 50 * 1024, 'the list is not reduced');
  for (const b of buf) assert.ok(b < 0x80, 'non-ASCII byte');
  const text = buf.toString('utf8');
  assert.match(text, /^\/\/ The Public Suffix List/);
  assert.match(text, /publicsuffix\.org/);
  assert.match(text, /List version: \d{4}-\d\d-\d\d/);
  assert.match(text, /List commit: [0-9a-f]{40}/);
});

test('the data file holds the rules in punycode, with wildcard and exception rules', async () => {
  const { PSL } = await import('../psl-data.js');
  const rules = PSL.split(' ');
  assert.ok(rules.length > 9000, `rules ${rules.length}`);
  for (const r of rules) assert.match(r, /^!?(\*\.)?[a-z0-9_-]+(\.[a-z0-9_-]+)*$/, r);
  const set = new Set(rules);
  for (const r of ['com', 'co.uk', 'github.io', '*.ck', '!www.ck']) assert.ok(set.has(r), r);
  assert.ok(rules.some(r => r.includes('xn--')), 'IDN rules are punycode');
});

test('the build script is deterministic and converts to punycode', () => {
  const { parse, render, asciiRule } = require('../../../scripts/build-psl.js');
  const dat = '// VERSION: 2026-01-02_03-04-05_UTC\n// COMMIT: ' + 'a'.repeat(40) + '\n\n// ===BEGIN ICANN DOMAINS===\ncom\n*.ck\n!www.ck\nコム\n\nco.uk // trailing\n';
  const a = render(parse(dat), 'x');
  assert.equal(a, render(parse(dat), 'x'));
  assert.ok(!/[^\x00-\x7f]/.test(a));
  assert.match(a, /export const PSL = "com \*\.ck !www\.ck xn--tckwe co\.uk";/);
  assert.equal(asciiRule('!www.ck'), '!www.ck');
  assert.equal(asciiRule('*.xn--bcher-kva.de'), '*.xn--bcher-kva.de');
});
