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

const block = en => [{ kind: 'paragraph', sentences: [{ en, zh: `zh(${en})`, pair: true }] }];
const zhOf = entry => entry.parts.map(part => (part.type === 'code' ? 'code' : (part.blocks ? part.blocks.flatMap(item => item.sentences.map(sentence => sentence.zh)).join(' ') : null)));

test('a reply is cut into pieces at block ends; a long block is not cut inside', async () => {
  const { blockPieces, LINE_PIECE } = await load();
  assert.equal(LINE_PIECE, 1500);
  assert.deepEqual(blockPieces('One.\n\nTwo.\n- three\n- four\n  more\n## Head\nfive', 12), ['One.\n\nTwo.', '- three', '- four\n  more', '## Head\nfive']);
  assert.deepEqual(blockPieces('a'.repeat(30), 10), ['a'.repeat(30)]);
  assert.deepEqual(blockPieces('One.\nTwo.\n\nThree.', 100), ['One.\nTwo.\n\nThree.']);
});

test('only the text is sent; hiding and showing asks nothing again', async () => {
  const { createTranslations } = await load();
  const sent = [];
  const store = createTranslations(async text => { sent.push(text); return block(text); });
  const source = 'First.\n\n```js\nsecret();\n```\n\n\u5df2\u5b8c\u6210\n\n```\nx\n```\n\nLast.';
  await store.toggle('a', source);
  assert.deepEqual(sent, ['First.', 'Last.']);
  assert.deepEqual(zhOf(store.get('a')), ['zh(First.)', 'code', '\u5df2\u5b8c\u6210', 'code', 'zh(Last.)']);
  assert.equal(store.showing('a'), true);
  await store.toggle('a', source);
  assert.equal(store.showing('a'), false);
  await store.toggle('a', source);
  assert.equal(store.get('a').shown, true);
  assert.equal(sent.length, 2);
});

const long = count => Array.from({ length: count }, (_, i) => `Paragraph ${i} ${'x'.repeat(1400)}.`).join('\n\n');

test('at most three pieces at a time, each drawn as it comes; a failed one keeps the others and Retry asks only for it', async () => {
  const { createTranslations } = await load();
  const waiting = new Map();
  let running = 0;
  let most = 0;
  const sent = [];
  const store = createTranslations(text => new Promise((resolve, reject) => {
    const name = text.split(' ').slice(0, 2).join(' ');
    sent.push(name);
    running += 1;
    most = Math.max(most, running);
    waiting.set(name, { resolve: () => { running -= 1; resolve(block(name)); }, reject: () => { running -= 1; reject(Object.assign(new Error('Busy'), { status: 502 })); } });
  }));
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const done = store.toggle('a', long(5));
  await tick();
  assert.deepEqual(sent, ['Paragraph 0', 'Paragraph 1', 'Paragraph 2']);
  waiting.get('Paragraph 1').resolve();
  await tick();
  assert.equal(store.get('a').status, 'busy');
  assert.deepEqual(zhOf(store.get('a')), [null, 'zh(Paragraph 1)', null, null, null]);
  assert.equal(store.showing('a'), true);
  waiting.get('Paragraph 0').reject();
  waiting.get('Paragraph 2').resolve();
  await tick();
  waiting.get('Paragraph 3').resolve();
  waiting.get('Paragraph 4').resolve();
  await done;
  assert.equal(most, 3);
  assert.deepEqual([store.get('a').status, store.get('a').message], ['failed', 'Busy']);
  assert.deepEqual(zhOf(store.get('a')), [null, 'zh(Paragraph 1)', 'zh(Paragraph 2)', 'zh(Paragraph 3)', 'zh(Paragraph 4)']);
  sent.length = 0;
  const again = store.toggle('a', long(5));
  await tick();
  assert.deepEqual(sent, ['Paragraph 0']);
  waiting.get('Paragraph 0').resolve();
  await again;
  assert.equal(store.get('a').status, 'done');
});

test('a failure can be tried again; no translator set up is its own state', async () => {
  const { createTranslations, requestLines, requestChinese } = await load();
  const answers = [[502, { error: 'DeepSeek rate limit reached; please retry later' }], [409, { error: 'Translation service not configured yet' }], [200, { blocks: block('Good.'), translated: true }]];
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push([url, options.method, options.headers['X-Requested-With'], JSON.parse(options.body)]);
    const [status, body] = answers.shift();
    return { ok: status < 400, status, text: async () => JSON.stringify(body) };
  };
  const store = createTranslations(text => requestLines(text, fetcher));
  await store.toggle('a', 'Good.');
  assert.deepEqual([store.get('a').status, store.get('a').message], ['failed', 'DeepSeek rate limit reached; please retry later']);
  await store.toggle('a', 'Good.');
  assert.deepEqual(store.get('a'), { status: 'setup' });
  store.dismiss('a');
  assert.equal(store.get('a'), null);
  await store.toggle('a', 'Good.');
  assert.equal(store.get('a').status, 'done');
  assert.deepEqual(calls[0], ['/api/translate/zh-lines', 'POST', 'XMLHttpRequest', { text: 'Good.' }]);
  answers.push([200, { text: '\u597d', translated: true }]);
  assert.equal(await requestChinese('Good.', fetcher), '\u597d');
  assert.equal(calls.at(-1)[0], '/api/translate/zh');
  const offline = createTranslations(async () => { throw new TypeError('Failed to fetch'); });
  await offline.toggle('a', 'Good.');
  assert.deepEqual([offline.get('a').status, offline.get('a').message], ['failed', '']);
  offline.hide('a');
  assert.equal(offline.get('a'), null);
});

test('putting it away keeps it: a running one finishes unseen, a finished one is hidden', async () => {
  const { createTranslations } = await load();
  let answer;
  const store = createTranslations(() => new Promise(resolve => { answer = resolve; }));
  const running = store.toggle('a', 'Good.');
  store.hide('a');
  answer(block('Good.'));
  await running;
  assert.deepEqual([store.get('a').status, store.get('a').shown], ['done', false]);
  await store.toggle('a', 'Good.');
  store.hide('a');
  assert.equal(store.get('a').shown, false);
});
