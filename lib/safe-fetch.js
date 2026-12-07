'use strict';
// A GET of an address the person typed (the engine fetches a rule file from it, "Import from a URL" in docs/design/android-app.md), safe against
// server-side request forgery:
//  - https only, port 443 only, no user name or password in the address;
//  - the host name is resolved here and every answer must be a public address: no private, loopback, link-local, carrier-grade NAT, documentation,
//    multicast or reserved range, in IPv4 or IPv6 (an IPv4-mapped IPv6 address counts as its IPv4 address); an address typed as a literal is checked the same way;
//  - the connection is pinned to the address that was checked (the `lookup` of the request returns it), so the name cannot change its answer between the
//    check and the connection (DNS rebinding);
//  - a redirect is followed (at most 3) only after the same checks of the new address;
//  - the body is cut at `maxBytes` (an answer that is larger is an error), the whole request has a deadline (15 s), and only a 200 answer counts.
// The resolver and the request function are parameters, so a test needs no network.
const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;

class SafeFetchError extends Error {
  constructor(code, message, extra = {}) { super(message || code); this.name = 'SafeFetchError'; this.code = code; Object.assign(this, extra); }
}

const BLOCKED = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [
  ['::', 128], ['::1', 128], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) BLOCKED.addSubnet(address, bits, 'ipv6');

// The IPv4 address inside an IPv6 address that only wraps one (IPv4-mapped ::ffff:a.b.c.d, NAT64 64:ff9b::/96, 6to4 2002::/16), else null.
function embeddedV4(address) {
  const groups = expandV6(address);
  if (!groups) return null;
  const bytes = groups.flatMap(group => [group >> 8, group & 255]);
  const pick = offset => bytes.slice(offset, offset + 4).join('.');
  if (groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff) return pick(12);
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every(group => group === 0)) return pick(12);
  if (groups[0] === 0x2002) return pick(2);
  return null;
}
function expandV6(address) {
  let text = address.split('%')[0];
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const parts = tail[1].split('.').map(Number);
    text = `${text.slice(0, -tail[1].length)}${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest].map(group => parseInt(group, 16));
  return groups.length === 8 && groups.every(group => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

// Whether an address (IPv4 or IPv6 as text) may be connected to: public unicast only.
function isPublicAddress(address) {
  const family = net.isIP(String(address).split('%')[0]);
  if (!family) return false;
  const text = String(address).split('%')[0];
  if (family === 4) return !BLOCKED.check(text, 'ipv4');
  const wrapped = embeddedV4(text);
  if (wrapped && BLOCKED.check(wrapped, 'ipv4')) return false;
  return !BLOCKED.check(text, 'ipv6');
}

// The default resolver: every address of the host name.
const defaultResolve = host => new Promise((resolve, reject) => {
  dns.lookup(host, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses.map(item => item.address))));
});

function parseAddress(text) {
  let url;
  try { url = new URL(text); } catch { throw new SafeFetchError('URL_INVALID', 'The address is not a valid URL'); }
  if (url.protocol !== 'https:') throw new SafeFetchError('URL_NOT_HTTPS', 'Only https addresses are allowed');
  if (url.username || url.password) throw new SafeFetchError('URL_INVALID', 'The address must not hold a user name or password');
  if (url.port && url.port !== '443') throw new SafeFetchError('URL_INVALID', 'Only the https port 443 is allowed');
  if (!url.hostname) throw new SafeFetchError('URL_INVALID', 'The address has no host');
  return url;
}

// The address to connect to: the host as a literal, or its name resolved; every answer must be public.
async function pinnedAddress(url, resolve) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new SafeFetchError('URL_BLOCKED_ADDRESS', 'This address points to a private or local network');
    return host;
  }
  let addresses;
  try { addresses = await resolve(host); } catch { throw new SafeFetchError('FETCH_DNS', 'The host name did not resolve'); }
  if (!Array.isArray(addresses) || !addresses.length) throw new SafeFetchError('FETCH_DNS', 'The host name did not resolve');
  if (!addresses.every(isPublicAddress)) throw new SafeFetchError('URL_BLOCKED_ADDRESS', 'This address points to a private or local network');
  return addresses[0];
}

// One request to a checked address; resolves { status, headers, body (Buffer) }. `deadline` is the time (ms) the whole fetch must end by.
function once({ url, address, request, maxBytes, deadline, headers }) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const done = (fn, value) => { if (!finished) { finished = true; clearTimeout(timer); fn(value); } };
    const timer = setTimeout(() => { done(reject, new SafeFetchError('FETCH_TIMEOUT', 'The address did not answer in time')); req.destroy(); }, Math.max(1, deadline - Date.now()));
    const family = net.isIP(address);
    const req = request({
      protocol: 'https:', hostname: url.hostname.replace(/^\[|\]$/g, ''), port: 443, path: `${url.pathname}${url.search}`, method: 'GET', servername: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname,
      headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'T-Agent-rule-fetch', 'Accept-Encoding': 'identity', ...headers },
      // The connection goes to the address that was checked, whatever the name says now.
      lookup: (host, options, callback) => (options && options.all ? callback(null, [{ address, family }]) : callback(null, address, family)),
    }, response => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400) { response.resume(); return done(resolve, { status, headers: response.headers, body: Buffer.alloc(0) }); }
      const length = Number(response.headers['content-length']);
      if (Number.isFinite(length) && length > maxBytes) { response.destroy(); req.destroy(); return done(reject, new SafeFetchError('FETCH_TOO_LARGE', 'The file is too large')); }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) { response.destroy(); req.destroy(); done(reject, new SafeFetchError('FETCH_TOO_LARGE', 'The file is too large')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => done(resolve, { status, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', () => done(reject, new SafeFetchError('FETCH_FAILED', 'The download failed')));
      response.on('aborted', () => done(reject, new SafeFetchError('FETCH_FAILED', 'The download failed')));
    });
    req.on('error', () => done(reject, new SafeFetchError('FETCH_FAILED', 'The address could not be reached')));
    req.end();
  });
}

// GET `address` and return { status: 200, url (the last one), body (text) }. Throws SafeFetchError (codes: URL_INVALID, URL_NOT_HTTPS, URL_BLOCKED_ADDRESS,
// FETCH_DNS, FETCH_TOO_LARGE, FETCH_TIMEOUT, FETCH_FAILED, FETCH_STATUS with `.status`, FETCH_TOO_MANY_REDIRECTS).
async function safeFetch(address, { resolve = defaultResolve, request = https.request, maxBytes = 1024 * 1024, timeoutMs = TIMEOUT_MS, maxRedirects = MAX_REDIRECTS, headers = {}, now = Date.now } = {}) {
  const deadline = now() + timeoutMs;
  let current = address;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = parseAddress(current);
    const target = await pinnedAddress(url, resolve);
    const answer = await once({ url, address: target, request, maxBytes, deadline, headers });
    if (answer.status >= 300 && answer.status < 400) {
      const location = answer.headers && answer.headers.location;
      if (!location) throw new SafeFetchError('FETCH_STATUS', `The address answered ${answer.status} without a place to go`, { status: answer.status });
      let next;
      try { next = new URL(location, url).toString(); } catch { throw new SafeFetchError('URL_INVALID', 'The redirect is not a valid URL'); }
      current = next;
      continue;
    }
    if (answer.status !== 200) throw new SafeFetchError('FETCH_STATUS', `The address answered ${answer.status}`, { status: answer.status });
    return { status: 200, url: current, body: answer.body.toString('utf8') };
  }
  throw new SafeFetchError('FETCH_TOO_MANY_REDIRECTS', 'Too many redirects');
}

module.exports = { safeFetch, isPublicAddress, SafeFetchError, MAX_REDIRECTS, TIMEOUT_MS };
