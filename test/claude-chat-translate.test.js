// The whole translation of "Reading help" in docs/design/claude-chat-page.md: what of a reply is sent to the translator, and what is kept of the answer. No provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_TO_CHINESE_CHARS } = require('../services/translator');

const load = () => import('../scripts/h5-shell/chat/chat-translate.mjs');

test('code blocks are cut out of a reply', async () => {
  const { segmentsOf, translatable } = await load();
  assert.deepEqual(segmentsOf('I changed it:\n\n```js\nconst a = 1;\n```\n- one\n\n  ~~~\n  ``` inside\n  ~~~\n\nDone with `x`.\n````md\n```\nnot closed'), [
    { type: 'text', text: 'I changed it:' }, { type: 'code', lang: 'js' }, { type: 'text', text: '- one' }, { type: 'code', lang: '' },
    { type: 'text', text: 'Done with `x`.' }, { type: 'code', lang: 'md' },
  ]);
  assert.deepEqual(segmentsOf('``` not a fence ```'), [{ type: 'text', text: '``` not a fence ```' }]);
  assert.equal(translatable('\u597d\u7684\u3002\n```sh\nnpm test\n```'), false);
  assert.equal(translatable('Done.'), true);
});

test('a long text is cut at paragraph ends, then lines, sentences and words, and joins back', async () => {
  const { splitText, TRANSLATE_MAX } = await load();
  assert.equal(TRANSLATE_MAX, MAX_TO_CHINESE_CHARS);
  const join = pieces => pieces.map(piece => piece.joint + piece.text).join('');
  for (const [source, max, texts] of [
    ['aaaa\nbb\n\ncccc\n\ndd', 12, ['aaaa\nbb', 'cccc\n\ndd']],
    ['aaaa\nbbbb\ncccc', 10, ['aaaa\nbbbb', 'cccc']],
    ['One two. Three four. Five.', 20, ['One two. Three four.', 'Five.']],
    ['alpha beta gamma', 11, ['alpha beta', 'gamma']],
    ['abcdefghij', 4, ['abcd', 'efgh', 'ij']],
    ['short', 100, ['short']],
  ]) {
    const pieces = splitText(source, max);
    assert.deepEqual(pieces.map(piece => piece.text), texts, source);
    assert.equal(join(pieces), source);
  }
});

test('only the text is sent, in order; hiding and showing asks nothing again', async () => {
  const { createTranslations } = await load();
  const sent = [];
  const store = createTranslations(async text => { sent.push(text); return `zh(${text})`; });
  const source = 'First.\n\n```js\nsecret();\n```\n\n\u5df2\u5b8c\u6210\n\n```\nx\n```\n\nLast.';
  await store.toggle('a', source);
  assert.deepEqual(sent, ['First.', 'Last.']);
  assert.deepEqual(store.get('a').parts.map(part => part.text || part.type), ['zh(First.)', 'code', '\u5df2\u5b8c\u6210', 'code', 'zh(Last.)']);
  await store.toggle('a', source);
  assert.equal(store.get('a').shown, false);
  await store.toggle('a', source);
  assert.equal(store.get('a').shown, true);
  assert.equal(sent.length, 2);
});

test('a failure can be tried again; no translator set up is its own state', async () => {
  const { createTranslations, requestChinese } = await load();
  const answers = [[502, { error: 'DeepSeek rate limit reached; please retry later' }], [409, { error: 'Translation service not configured yet' }], [200, { text: '\u597d', translated: true }]];
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push([url, options.method, options.headers['X-Requested-With'], JSON.parse(options.body)]);
    const [status, body] = answers.shift();
    return { ok: status < 400, status, text: async () => JSON.stringify(body) };
  };
  const store = createTranslations(text => requestChinese(text, fetcher));
  await store.toggle('a', 'Good.');
  assert.deepEqual(store.get('a'), { status: 'failed', message: 'DeepSeek rate limit reached; please retry later' });
  await store.toggle('a', 'Good.');
  assert.deepEqual(store.get('a'), { status: 'setup' });
  store.dismiss('a');
  assert.equal(store.get('a'), null);
  await store.toggle('a', 'Good.');
  assert.equal(store.get('a').status, 'done');
  assert.deepEqual(calls[0], ['/api/translate/zh', 'POST', 'XMLHttpRequest', { text: 'Good.' }]);
  const offline = createTranslations(async () => { throw new TypeError('Failed to fetch'); });
  await offline.toggle('a', 'Good.');
  assert.deepEqual(offline.get('a'), { status: 'failed', message: '' });
});

test('putting it away keeps it: a running one finishes unseen, a finished one is hidden', async () => {
  const { createTranslations } = await load();
  let answer;
  const store = createTranslations(() => new Promise(resolve => { answer = resolve; }));
  const running = store.toggle('a', 'Good.');
  store.hide('a');
  answer('\u597d');
  await running;
  assert.deepEqual([store.get('a').status, store.get('a').shown], ['done', false]);
  await store.toggle('a', 'Good.');
  store.hide('a');
  assert.equal(store.get('a').shown, false);
});
