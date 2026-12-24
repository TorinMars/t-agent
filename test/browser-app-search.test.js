// The search engines of T-Agent Browser's address field in lib/browser-app-contract/search-engines.js (a copy of t-browser's): the list, the
// check of a custom address and the address of a search. "Search engine" in t-browser's docs/design/browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ENGINES, ERRORS, checkCustomUrl, normalizeSearch, changeSearch, searchTemplate, searchAddress } = require('../lib/browser-app-contract/search-engines');
const { normalizeInput } = require('../lib/browser-app-contract/tab-model');

const GOOGLE = { engine: 'google', customUrl: '' };
const CUSTOM = 'https://find.example/s?q=%s';

test('the engines, in order, with Google first and as the default', () => {
  assert.deepEqual(ENGINES.map(engine => [engine.id, engine.url]), [
    ['google', 'https://www.google.com/search?q=%s'],
    ['bing', 'https://www.bing.com/search?q=%s'],
    ['baidu', 'https://www.baidu.com/s?wd=%s'],
    ['duckduckgo', 'https://duckduckgo.com/?q=%s'],
  ]);
  assert.equal(searchTemplate(undefined), ENGINES[0].url);
  assert.equal(normalizeInput('two words').url, 'https://www.google.com/search?q=two%20words');
});

test('the words arrive as typed: Chinese, &, #, +, %, $& and half a surrogate pair', () => {
  for (const words of ['\u5929\u6c14 \u9884\u62a5', 'a&b=c', '#1 + 2', '100% %s', "$& $' $1", 'x?y/z']) {
    for (const engine of ENGINES) {
      const url = new URL(searchAddress(engine.url, words));
      assert.equal(url.searchParams.get(engine.id === 'baidu' ? 'wd' : 'q'), words, `${engine.id}: ${words}`);
    }
  }
  assert.equal(searchAddress(CUSTOM, 'a\ud800'), 'https://find.example/s?q=a%EF%BF%BD');
  assert.equal(searchAddress('https://x.example/%s?q=%s', '$&'), 'https://x.example/%24%26?q=%24%26');
});

test('a custom address: http or https with %s in the path, the query or the fragment', () => {
  for (const good of [CUSTOM, 'http://localhost:8080/search/%s', 'https://x.example/#q=%s', 'HTTPS://x.example?q=%s', ' https://x.example/?q=%s&l=zh ']) {
    assert.deepEqual(checkCustomUrl(good), { ok: true, url: good.trim() }, good);
  }
  const bad = {
    '': 'empty', 'x.example/?q=%s': 'scheme', 'ftp://x.example/%s': 'scheme', 'javascript:%s': 'scheme', 'https:x.example/%s': 'scheme',
    'https://x.example/search': 'placeholder', 'https://x.example': 'placeholder', 'https://%s.example/': 'host', 'https://x.%s/?q=%s': 'host',
    'https://user:pass@x.example/?q=%s': 'login', 'https://user@x.example/?q=%s': 'login', 'https:///?q=%s': 'invalid',
    'https://x .example/?q=%s': 'invalid', 'https://x.example:port/?q=%s': 'invalid', [`https://x.example/?q=%s&${'a'.repeat(2000)}`]: 'long',
  };
  for (const [address, error] of Object.entries(bad)) assert.deepEqual(checkCustomUrl(address), { ok: false, error: ERRORS[error] }, address);
  assert.equal(checkCustomUrl(undefined).ok, false);
});

test('a stored or requested choice: invalid values give Google, a bad request changes nothing', () => {
  for (const bad of [undefined, null, 'bing', {}, { engine: 'other' }, { engine: 'custom' }, { engine: 'custom', customUrl: 'https://x.example/' }]) {
    assert.deepEqual(normalizeSearch(bad), GOOGLE, JSON.stringify(bad));
  }
  assert.deepEqual(normalizeSearch({ engine: 'bing', customUrl: 'nonsense' }), { engine: 'bing', customUrl: '' });
  assert.deepEqual(changeSearch(GOOGLE, { engine: 'custom', customUrl: CUSTOM }), { ok: true, search: { engine: 'custom', customUrl: CUSTOM } });
  assert.deepEqual(changeSearch({ engine: 'custom', customUrl: CUSTOM }, { engine: 'baidu' }), { ok: true, search: { engine: 'baidu', customUrl: CUSTOM } });
  assert.deepEqual(changeSearch({ engine: 'baidu', customUrl: CUSTOM }, { engine: 'custom' }), { ok: true, search: { engine: 'custom', customUrl: CUSTOM } });
  for (const request of [undefined, { engine: 'x' }, { engine: 'custom' }, { engine: 'custom', customUrl: '' }, { engine: 'custom', customUrl: 'file:///%s' }]) {
    assert.equal(changeSearch(GOOGLE, request).ok, false, JSON.stringify(request));
  }
});
