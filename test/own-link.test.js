'use strict';
// Links to this T-Agent's own pages (lib/own-link.js; "Links to this T-Agent's own pages open in place" in docs/design/open-links.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const { recognise, readPageLink, isLoopbackLink, findAddresses, wholeTarget } = require('../lib/own-link');
const { checkLink } = require('../routes/open-link');
const { ownAddresses } = require('../services/own-addresses');

const ID = 'pr-abcde12345';
const engines = {
  local: { port: 3000, urls: ['http://127.0.0.1:3000', 'http://192.168.1.20:3000', 'http://10.8.8.10:3000', 'https://tm1.example.com'] },
  'remote:2': { urls: ['http://192.168.1.30:3100', 'https://k01.example.com'] },
};
const at = (url, session = 'local', pageOrigin = 'https://page.example.net') => recognise(url, { session, pageOrigin, engines });
const proto = (engine, screen = '') => ({ engine, kind: 'proto', value: { id: ID, screen } });

test('every address of the engine: page origin, loopback, LAN, private network, public', () => {
  for (const origin of ['https://page.example.net', 'http://127.0.0.1:3000', 'http://localhost:3000', 'http://[::1]:3000',
    'http://192.168.1.20:3000', 'http://10.8.8.10:3000', 'https://tm1.example.com', 'https://TM1.Example.com:443', 'HTTPS://tm1.example.com']) {
    assert.deepEqual(at(`${origin}/h5?proto=${ID}`), proto('local'), origin);
  }
  assert.deepEqual(at(`http://10.8.8.10:3000/h5/?proto=${ID}&screen=cart`), proto('local', 'cart'));
  assert.deepEqual(at(`http://10.8.8.10:3000/H5?proto=${ID}`), proto('local'));
  assert.deepEqual(at(`http://10.8.8.10:3000/?proto=${ID}`), proto('local'));
});

test('the app-first form is unwrapped once, by the rule of /open', () => {
  assert.deepEqual(at(`http://127.0.0.1:3000/open?to=%2Fh5%3Fproto%3D${ID}`), proto('local'));
  assert.deepEqual(at(`https://tm1.example.com/open/?to=%2Fh5%3Fproto%3D${ID}%26screen%3Dcart`), proto('local', 'cart'));
  for (const to of ['https%3A%2F%2Fevil.example%2Fh5%3Fproto%3Dx', '%2F%2Fevil.example%2Fh5%3Fproto%3Dx', '%2F%5Cevil', '%252Fh5%253Fproto%253D' + ID,
    '%2Fopen%3Fto%3D%252Fh5', '%2Fapi%2Ftasks%3Fproto%3Dx', '%2Fh5']) {
    assert.equal(at(`http://127.0.0.1:3000/open?to=${to}`), null, to);
  }
  assert.equal(at(`http://127.0.0.1:3000/open?to=%2Fh5%3Fproto%3D${ID}&to=%2Fh5`), null);
});

test('refused: a foreign host with the same path, another port, other paths, credentials, no page parameter, other schemes', () => {
  for (const url of [`https://evil.example.com/h5?proto=${ID}`, `https://tm1.example.com.evil.example/h5?proto=${ID}`, `https://evil.example/open?to=%2Fh5%3Fproto%3D${ID}`,
    `http://127.0.0.1:3001/h5?proto=${ID}`, `http://10.8.8.10:3001/h5?proto=${ID}`, `https://10.8.8.10:3000/h5?proto=${ID}`, `http://127.0.0.1/h5?proto=${ID}`,
    `http://user@127.0.0.1:3000/h5?proto=${ID}`, 'https://tm1.example.com/h5', 'https://tm1.example.com/api/x?proto=1', 'https://tm1.example.com/h5?foo=1',
    `ftp://tm1.example.com/h5?proto=${ID}`, 'not a link', `https://tm1.example.com\\@evil.example/h5?proto=${ID}`]) {
    assert.equal(at(url), null, url);
  }
});

test('the other pages the address can ask for', () => {
  const kind = query => at(`https://tm1.example.com/h5?${query}`);
  assert.deepEqual(kind('learn=coach'), { engine: 'local', kind: 'learn', value: 'coach' });
  assert.deepEqual(kind('settings=android-app'), { engine: 'local', kind: 'settings', value: 'android-app' });
  assert.deepEqual(kind('map=abc%7Cm1&topic=t1').value, { instance: 'abc', map: 'm1', topic: 't1' });
  assert.equal(kind('openAttention=local%3A524').value, 'local:524');
  assert.deepEqual(kind('openTerminal=local%3A3%3Aclaude-1').value, { sourceKey: 'local', taskId: 3, terminalId: 'claude-1' });
  assert.equal(kind('map=abc%7Cm1'), null);
  assert.deepEqual(kind('restartList=abc'), { engine: 'local', kind: 'restart', value: 'abc' });
  assert.deepEqual(readPageLink(new URLSearchParams('openAttention=x&learn=&other=1')), { attention: null, learn: '' });
});

test('a linked engine: its addresses are its own, loopback means the session, the page stays this engine', () => {
  assert.deepEqual(at(`http://192.168.1.30:3100/h5?proto=${ID}`, 'remote:2'), proto('remote:2'));
  assert.deepEqual(at(`https://k01.example.com/h5?proto=${ID}`, 'local'), proto('remote:2'));
  assert.deepEqual(at(`http://127.0.0.1:3100/h5?proto=${ID}`, 'remote:2'), proto('remote:2'), 'the port of its known address');
  assert.equal(at(`http://127.0.0.1:3000/h5?proto=${ID}`, 'remote:2'), null, 'not this engine\'s port for another engine\'s session');
  assert.equal(at(`http://127.0.0.1:3100/h5?proto=${ID}`, 'local'), null);
  assert.deepEqual(at(`https://tm1.example.com/h5?proto=${ID}`, 'remote:2'), proto('local'), "a link to this page's engine printed elsewhere");
  assert.deepEqual(at(`https://page.example.net/h5?proto=${ID}`, 'remote:2'), proto('local'));
  assert.equal(isLoopbackLink('http://localhost:9/x'), true);
  assert.equal(isLoopbackLink('https://k01.example.com/x'), false);
});

test('a page reached on loopback also counts its port; the relay offers a loopback link to an own page only', () => {
  assert.deepEqual(recognise(`http://127.0.0.1:4000/h5?proto=${ID}`, { pageOrigin: 'http://localhost:4000', engines: {} }), proto('local'));
  assert.equal(checkLink(`http://127.0.0.1:3000/h5?proto=${ID}`, { port: 3000 }).ok, true);
  assert.equal(checkLink(`http://localhost:3000/open?to=%2Fh5%3Fproto%3D${ID}`, { port: 3000 }).ok, true);
  for (const url of [`http://127.0.0.1:5173/h5?proto=${ID}`, 'http://127.0.0.1:3000/', 'http://127.0.0.1:3000/dev?x=1']) {
    assert.deepEqual(checkLink(url, { port: 3000 }), { ok: false, reason: 'local-only' }, url);
  }
  assert.deepEqual(checkLink(`http://127.0.0.1:3000/h5?proto=${ID}`), { ok: false, reason: 'local-only' });
});

test('plain addresses in a line: punctuation and brackets left out, Chinese around them, two on a line, one cut short', () => {
  const link = `http://10.8.8.10:3000/h5?proto=${ID}`;
  const urls = text => findAddresses(text).map(item => item.url);
  for (const [before, after] of [['See ', '.'], ['(', ')'], ['[', '],'], ['open ', '!?'], ['**', '**'], ['"', '"'], ['<', '>'], ['\u770b\u8fd9\u91cc\uff1a', '\uff0c\u7136\u540e'], ['\u6253\u5f00', '\u3002'], ['\uff08', '\uff09'], ['', '\u5373\u53ef']]) {
    assert.deepEqual(findAddresses(`${before}${link}${after}`), [{ index: before.length, url: link }], `${before}|${after}`);
  }
  assert.deepEqual(urls(`a ${link}&screen=cart and https://example.com/x(1) end`), [`${link}&screen=cart`, 'https://example.com/x(1)']);
  assert.deepEqual(urls(`xhttp://10.8.8.10/h5 no address here`), []);
  const whole = url => { const own = at(url); return Boolean(own) && wholeTarget(own); };
  assert.equal(whole(link), true);
  assert.equal(whole(link.slice(0, -3)), false, 'cut by the screen edge');
});

test('plain addresses across soft-wrapped rows of the terminal', () => {
  const { softGroup } = require('../public/js/terminal-file-links');
  const link = `http://10.8.8.10:3000/h5?proto=${ID}`;
  const rows = [`See ${link}`.slice(0, 20), `See ${link}`.slice(20, 40), `See ${link}.`.slice(40), 'next'];
  const buffer = { getLine: y => (rows[y] === undefined ? undefined : { isWrapped: y === 1 || y === 2, length: rows[y].length, getCell: x => ({ getWidth: () => 1, getChars: () => rows[y][x] }) }) };
  for (const row of [0, 1, 2]) {
    const group = softGroup(buffer, row);
    assert.deepEqual(findAddresses(group.text).map(item => item.url), [link]);
    assert.deepEqual(group.cells[4], { x: 4, y: 0, width: 1 });
  }
});

test('the engine\'s addresses, from what is kept; a part that fails is left out', () => {
  const answer = ownAddresses({
    info: () => ({ url: 'http://127.0.0.1:3000', addresses: [{ url: 'http://127.0.0.1:3000' }, { url: 'http://192.168.1.20:3000' }] }),
    publicAddress: () => 'https://tm1.example.com', meshAddress: () => '10.8.8.10',
    linked: () => [{ name: 'K01', instance_id: 'k', urls: ['https://k01.example.com'] }],
  });
  assert.deepEqual(answer, { port: 3000, urls: ['http://127.0.0.1:3000', 'http://192.168.1.20:3000', 'https://tm1.example.com', 'http://10.8.8.10:3000'],
    linked: [{ instance_id: 'k', urls: ['https://k01.example.com'] }] });
  const fail = () => { throw new Error('no'); };
  assert.deepEqual(ownAddresses({ info: () => null, publicAddress: fail, meshAddress: fail, linked: fail, configPort: () => 3000 }), { port: 3000, urls: [], linked: [] });
});
