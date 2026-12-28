// The whole translation sentence by sentence ("Reading help" in docs/design/claude-chat-page.md): the blocks and numbers the server makes, the strict
// reading of the model's answer, the fallback of a block, the route, and where the page finds each sentence. No provider and no page.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { blocksOf, sentenceSpans, buildLinesPrompt, parseLines, translateLines } = require('../services/translate-lines');
const { createTranslateRouter } = require('../routes/translate');
const { LinkedServiceError } = require('../services/linked-capabilities');

const REPLY = 'First one. Second one, e.g. this.\n\n## A head\n- item `a.b` works. It does.\n  continued\n2) numbered\n\n```js\nskip(). Me.\n```\n> quoted line\n\n| a | b |\n| - | - |\n| c | d |\n\n\u5df2\u5b8c\u6210\u3002';
const answerFor = (list, change = x => x) => JSON.stringify({ sentences: change(list.map(({ n }) => ({ n, zh: `z${n}` }))) });
const chatWith = change => async (system, user) => answerFor(JSON.parse(user).sentences, change);
const block = async source => `whole<${source.split('\n')[0]}>`;
const zh = result => result.blocks.map(item => item.sentences.map(sentence => sentence.zh));

test('a reply is cut into blocks without its code, and each block into sentences', () => {
  assert.deepEqual(blocksOf(REPLY).map(item => [item.kind, item.source.split('\n')[0]]), [
    ['paragraph', 'First one. Second one, e.g. this.'], ['heading', 'A head'], ['item', 'item `a.b` works. It does.'], ['item', 'numbered'],
    ['quote', 'quoted line'], ['table', '| a | b |'], ['paragraph', '\u5df2\u5b8c\u6210\u3002'],
  ]);
  assert.deepEqual(blocksOf('1. a\n   - b').map(item => [item.ordered, item.start, item.depth]), [[true, 1, 0], [false, undefined, 1]]);
  const text = '- First one. Second one, e.g. this.\n\u597d\u3002';
  assert.deepEqual(sentenceSpans(text).map(([a, b]) => text.slice(a, b)), ['First one.', 'Second one, e.g. this.']);
});

test('the sentences are the unit of reading help', () => {
  const pick = require('../services/learn-pick');
  // services/learn-pick.js keeps the same split; once it exports it, the two must agree.
  if (pick.sentenceSpans) for (const text of [REPLY, 'A. b? C!\n# D.', 'see (x.) Then']) assert.deepEqual(sentenceSpans(text), pick.sentenceSpans(text));
});

test('the sentences are numbered through the piece; the answer carries each with its English', async () => {
  const sent = [];
  const result = await translateLines('One. Two.\n\n- Three.', { chat: async (system, user, options) => { sent.push({ system, user: JSON.parse(user), options }); return chatWith()(system, user); }, block });
  assert.deepEqual(sent[0].user, { sentences: [{ n: 1, text: 'One.' }, { n: 2, text: 'Two.' }, { n: 3, text: 'Three.' }] });
  assert.match(sent[0].system, /never renumber/);
  assert.deepEqual([sent[0].options.json, sent[0].options.thinking, sent[0].options.maxTokens > 0, sent[0].options.maxTokens <= 8000], [true, false, true, true]);
  assert.deepEqual(result, { translated: true, blocks: [
    { kind: 'paragraph', sentences: [{ en: 'One.', zh: 'z1', pair: true }, { en: 'Two.', zh: 'z2', pair: true }] },
    { kind: 'item', depth: 0, ordered: false, sentences: [{ en: 'Three.', zh: 'z3', pair: true }] },
  ] });
  assert.equal(buildLinesPrompt([{ n: 1, en: 'x' }]).user, '{"sentences":[{"n":1,"text":"x"}]}');
});

test('the answer is read strictly', () => {
  const answer = list => parseLines(JSON.stringify({ sentences: list }), 3);
  assert.deepEqual([...answer([{ n: 1, zh: 'a' }, { n: 2, zh: '- b\nc' }, { n: 3, zh: 'd' }])], [[1, 'a'], [2, 'b c'], [3, 'd']]);
  assert.deepEqual([...answer([{ n: 1, zh: 'a' }, { n: 3, zh: 'c' }]).keys()], [1, 3], 'a gap: only that number is missing');
  assert.deepEqual([...answer([{ n: 1, zh: 'a' }, { n: 2, zh: 'b' }, { n: 2, zh: 'b2' }, { n: 3, zh: 'c' }]).keys()], [1, 3], 'answered twice');
  assert.deepEqual([...answer([{ n: 1, zh: '' }, { n: 2, zh: 'b' }, { n: 3, zh: 'c' }]).keys()], [2, 3]);
  assert.equal(answer([{ n: 1, zh: 'a' }, { n: 2, zh: 'b' }, { n: 3, zh: 'c' }, { n: 4, zh: 'd' }]).size, 0, 'an extra number: nothing can be trusted');
  assert.equal(answer([{ n: 1, zh: 'a' }, { n: 2, zh: 'b' }]).size, 0, 'joined and renumbered');
  assert.equal(parseLines('sorry', 3).size, 0);
  assert.equal(parseLines('```json\n{"sentences":[{"n":1,"zh":"a"}]}\n```', 1).size, 1);
});

test('a block whose numbers do not match is translated as one whole, nothing is missing', async () => {
  const asked = [];
  const result = await translateLines('A. B.\n\nC.\n\nD. E.', { chat: chatWith(list => list.filter(item => item.n !== 3)), block: async source => { asked.push(source); return 'W'; } });
  assert.deepEqual(asked, ['C.']);
  assert.deepEqual(zh(result), [['z1', 'z2'], ['W'], ['z4', 'z5']]);
  assert.deepEqual(result.blocks[1], { kind: 'paragraph', whole: true, sentences: [{ en: 'C.', zh: 'W', pair: true }] });
  const all = await translateLines('A. B.\n\nC.', { chat: async () => 'not json', block });
  assert.deepEqual(zh(all), [['whole<A. B.>'], ['whole<C.>']]);
  assert.equal(all.blocks[0].sentences[0].en, 'A. B.');
});

test('a table is asked whole and is not paired; text without Latin letters is not sent', async () => {
  const sent = [];
  const result = await translateLines(REPLY, { chat: async (system, user) => { sent.push(...JSON.parse(user).sentences.map(item => item.text)); return chatWith()(system, user); }, block });
  assert.ok(!sent.some(text => text.includes('skip') || text.includes('|') || text.includes('\u5b8c')));
  const table = result.blocks.find(item => item.kind === 'table');
  assert.deepEqual([table.whole, table.sentences[0].pair], [true, false]);
  assert.deepEqual(result.blocks.at(-1).sentences, [{ en: '\u5df2\u5b8c\u6210\u3002', zh: '\u5df2\u5b8c\u6210\u3002', pair: false }]);
});

test('an engine that cannot number is asked block by block', async () => {
  const result = await translateLines('A. B.\n\nC.', { chat: null, block });
  assert.deepEqual(zh(result), [['whole<A. B.>'], ['whole<C.>']]);
});

async function withRouter(options, work) {
  const app = express();
  app.use(createTranslateRouter({ requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, ...options }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    await work(async body => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/zh-lines`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    });
  } finally { server.closeAllConnections(); server.close(); }
}

test('the route answers the service, and falls back to whole blocks for a linked engine of an earlier version', async () => {
  const service = { isConfigured: () => true, translateLines: async (owner, text) => ({ blocks: [owner, text], translated: true }) };
  await withRouter({ service }, async call => assert.deepEqual((await call({ text: 'Hi.' })).body, { blocks: ['me', 'Hi.'], translated: true }));
  const routes = [];
  const linked = {
    run: async (feature, { route, body, older }) => {
      routes.push(route);
      if (route === '/translate/zh-lines') throw new LinkedServiceError(409, { error: older });
      return { text: `L(${body.text})` };
    },
  };
  await withRouter({ service: { isConfigured: () => false }, linked }, async call => {
    const answer = await call({ text: 'A. B.\n\nC.' });
    assert.equal(answer.status, 200);
    assert.deepEqual(zh(answer.body), [['L(A. B.)'], ['L(C.)']]);
    assert.deepEqual(routes, ['/translate/zh-lines', '/translate/zh', '/translate/zh']);
  });
});

test('the translator checks the text and needs a provider as /zh does', async () => {
  const Database = require('better-sqlite3');
  const fs = require('node:fs');
  const path = require('node:path');
  const { createTranslator } = require('../services/translator');
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  const translator = createTranslator({ db, sessionSecret: 'x'.repeat(32) });
  await assert.rejects(translator.translateLines('me', ''), /Enter the text/);
  await assert.rejects(translator.translateLines('me', 'a'.repeat(20001)), error => error.statusCode === 413);
  await assert.rejects(translator.translateLines('me', 'Hello.'), error => error.statusCode === 409 && error.message === 'Translation service not configured yet');
  db.close();
});

test('each sentence is found in the drawn rows, in order; a tap and a pointer pick the lit pair', async () => {
  const { locate, sentenceHolding, sentencesOf, litOf, pinAfterTap, outOfView, createPairStore } = await import('../scripts/h5-shell/chat/line-pairs.mjs');
  const texts = ['Eyes on it. Yes. The first retry waits 2 seconds.', 'Yes. Done (see the docs).'];
  const places = locate(texts, [
    { id: 'a', en: 'Yes.' }, { id: 'b', en: 'The **first** retry waits 2 seconds.' }, { id: 'c', en: 'Yes.' }, { id: 'd', en: 'Done (see [the docs](https://x.example/y)).' }, { id: 'e', en: 'Not there.' },
  ]);
  assert.deepEqual([...places.keys()], ['a', 'b', 'c', 'd']);
  const cut = id => texts[places.get(id).row].slice(places.get(id).start, places.get(id).end);
  assert.deepEqual([places.get('a').row, cut('a'), cut('b'), places.get('c').row, cut('d')], [0, 'Yes.', 'The first retry waits 2 seconds.', 1, 'Done (see the docs).']);
  assert.equal(sentenceHolding(places, 0, places.get('b').start + 2), 'b');
  assert.equal(sentenceHolding(places, 1, 500), null);
  const parts = [{ type: 'code' }, { type: 'piece', blocks: null }, { type: 'piece', blocks: [{ sentences: [{ en: 'A.', pair: true }, { en: 'x', pair: false }] }] }];
  assert.deepEqual(sentencesOf(parts), [{ id: '2.0.0', en: 'A.' }]);
  assert.deepEqual(litOf({ hover: null, word: { id: 'w' }, pin: { id: 'p' } }), { id: 'w' });
  assert.equal(pinAfterTap({ id: '1' }, { id: '1' }), null);
  assert.equal(pinAfterTap({ id: '1' }, null), null);
  assert.deepEqual(pinAfterTap({ id: '1' }, { id: '2' }), { id: '2' });
  const view = { top: 100, bottom: 500 };
  assert.deepEqual([outOfView({ top: 10, bottom: 50 }, view), outOfView({ top: 600, bottom: 620 }, view), outOfView({ top: 200, bottom: 220 }, view), outOfView(null, view)], ['above', 'below', '', '']);
  const store = createPairStore();
  store.hitTest('t', () => true)();
  assert.equal(store.onSentence('t', {}), false);
  store.hitTest('t', () => true);
  assert.equal(store.onSentence('t', {}), true);
});
