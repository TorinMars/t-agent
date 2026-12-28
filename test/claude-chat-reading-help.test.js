// "Reading help" in docs/design/claude-chat-page.md, the pure logic of the page: the pieces that are sent, where a mark goes, where the popover stands,
// what is saved and what is kept. No model and no page.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_READING_TEXT } = require('../services/learn-pick');

const load = () => import('../scripts/h5-shell/chat/reading-help.mjs');

test('the text without its code blocks goes in pieces the server takes', async () => {
  const { markPieces, MARK_MAX } = await load();
  assert.equal(MARK_MAX, MAX_READING_TEXT);
  assert.deepEqual(markPieces('One.\n\n```js\nsecret();\n```\n\nTwo.'), ['One.\n\nTwo.']);
  assert.deepEqual(markPieces('aaaa\n\nbbbb', 6), ['aaaa', 'bbbb']);
  assert.deepEqual(markPieces('\u597d\u7684\u3002'), []);
});

test('a mark goes to its place inside its sentence, whatever Markdown the source had', async () => {
  const { placeItems, plainSentence } = await load();
  const text = 'Verify first.\nWe verify the logs, then verify again.\neach subsequent one waits twice as long.\nSee the docs for retry.';
  const at = (items, skipped) => placeItems(text, items, skipped).map(place => [text.slice(place.start, place.end), place.start]);
  assert.deepEqual(at([{ word: 'verify', sentence: 'We verify the logs, then verify again.' }]), [['verify', 17]]);
  assert.deepEqual(at([{ word: 'verify', sentence: 'We verify the logs, then verify again.', nth: 1 }]), [['verify', 39]]);
  assert.deepEqual(at([{ word: 'subsequent', sentence: '- each **subsequent** one waits twice as long.' }]), [['subsequent', 58]]);
  assert.deepEqual(at([{ word: 'retry', sentence: 'See [the docs](https://example.com/a_(b)) for `retry`.' }]).map(hit => hit[0]), ['retry']);
  assert.deepEqual(at([{ word: 'absent', sentence: 'We verify the logs' }, { word: 'logs', sentence: 'Not in the text.' }]), []);
  assert.deepEqual(at([{ word: 'verify', sentence: 'We verify the logs, then verify again.' }], offset => offset === 17), [['verify', 39]]);
  assert.equal(plainSentence('## 1. Title'), '1. Title');
  const [place] = placeItems(text, [{ word: 'logs', sentence: 'We verify the logs, then verify again.' }]);
  assert.equal(text.slice(place.from, place.to), 'We verify the logs, then verify again.');
});

test('the sentence around a tapped word, and the sentence a card keeps', async () => {
  const { sentenceAt, clipContext } = await load();
  const block = 'All 38 tests pass. It would be early to say so, so I will run it again. Done.';
  assert.deepEqual(sentenceAt(block, block.indexOf('so I'), 'so'), { sentence: 'It would be early to say so, so I will run it again.', nth: 1 });
  assert.deepEqual(sentenceAt(block, 4, 'tests'), { sentence: 'All 38 tests pass.', nth: 0 });
  const long = `${'a '.repeat(300)}needle ${'b '.repeat(300)}`;
  const cut = clipContext(long, 'needle');
  assert.equal(cut.length, 300);
  assert.ok(cut.includes('needle'));
});

test('the popover stands above, below only without room, and inside the screen', async () => {
  const { placePopover } = await load();
  const view = { left: 0, right: 390, top: 60, bottom: 700 };
  const word = { left: 20, right: 80, top: 400, bottom: 414 };
  const size = { width: 300, height: 120 };
  assert.deepEqual(placePopover({ word, clear: word, size, view }), { left: 8, top: 272, side: 'above' });
  assert.deepEqual(placePopover({ word: { ...word, left: 360, right: 388 }, clear: { top: 100, bottom: 114 }, size, view }), { left: 82, top: 122, side: 'below' });
  assert.equal(placePopover({ word, clear: { top: 90, bottom: 690 }, size, view }).top, 576);
});

test('only a card the server kept counts as saved', async () => {
  const { saveOutcome } = await load();
  assert.equal(saveOutcome(200, { card: { id: 1 }, created: true }), 'saved');
  assert.equal(saveOutcome(202, { queued: true }), 'saved');
  assert.equal(saveOutcome(200, { card: null, collecting: false }), 'none');
});

function fake({ save = 'saved', mark } = {}) {
  const calls = { mark: [], word: [], sentence: [], save: [] };
  const api = {
    mark: async text => { calls.mark.push(text); return mark ? mark() : { level: 'B1', words: [{ word: 'verify', zh: '\u6838\u5b9e', sentence: 'I verify it.' }] }; },
    word: async (word, context) => { calls.word.push([word, context]); return { word, base: 'burst', meaning: '\u7a81\u53d1', phonetic: '/b/' }; },
    sentence: async text => { calls.sentence.push(text); return '\u6211\u6838\u5b9e\u3002'; },
    save: async card => { calls.save.push(card); return save; },
  };
  return { api, calls };
}

test('what was fetched is kept: marks, meanings, sentences, and a word is posted once', async () => {
  const { createReadingHelp } = await load();
  const off = [];
  const { api, calls } = fake();
  const help = createReadingHelp(api, { onOff: key => off.push(key) });
  await help.toggle('k', 'I verify it. Small bursts come.');
  assert.equal(help.turn('k').status, 'done');
  await help.open('k', { word: 'verify', sentence: 'I verify it.' }, help.turn('k').words[0]);
  assert.equal(help.pop().meaning.data.meaning, '\u6838\u5b9e');
  assert.equal(help.pop().kept, true);
  assert.equal(calls.word.length, 0);
  assert.deepEqual(calls.save[0], { kind: 'word', en: 'verify', zh: '\u6838\u5b9e', source: 'lookup', context: 'I verify it.' });
  await help.chinese();
  help.close();
  await help.open('k', { word: 'bursts', sentence: 'Small bursts come.', nth: 0 });
  assert.equal(help.pop().meaning.data.base, 'burst');
  assert.equal(calls.save[1].en, 'burst');
  assert.equal(help.turn('k').saved, 2);
  assert.equal(help.turn('k').looked.length, 2);
  await help.toggle('k', '');
  assert.deepEqual([help.turn('k').on, help.pop(), off], [false, null, ['k']]);
  await help.toggle('k', '');
  await help.open('k', { word: 'verify', sentence: 'I verify it.' });
  await help.chinese();
  await help.open('k', { word: 'bursts', sentence: 'Small bursts come.', nth: 0 });
  assert.deepEqual([calls.mark.length, calls.word.length, calls.sentence.length, calls.save.length], [1, 1, 1, 2]);
});

test('a card that is not kept says nothing; a failure of marking keeps the help on and can be tried again', async () => {
  const { createReadingHelp } = await load();
  let fail = true;
  const { api } = fake({ save: 'none', mark: () => { if (fail) throw Object.assign(new Error('The model is busy'), { status: 502 }); return { level: 'A2', words: [] }; } });
  const help = createReadingHelp(api);
  await help.toggle('k', 'I verify it.');
  assert.deepEqual([help.turn('k').on, help.turn('k').status, help.turn('k').message], [true, 'failed', 'The model is busy']);
  await help.open('k', { word: 'verify', sentence: 'I verify it.' });
  assert.equal(help.pop().kept, false);
  assert.equal(help.turn('k').saved, 0);
  fail = false;
  await help.retry('k', 'I verify it.');
  assert.deepEqual([help.turn('k').status, help.turn('k').level], ['done', 'A2']);
});
