// Tap, Option+click and selection translation in a Claude chat (docs/design/claude-chat-tap-translate.md), the pure logic of the page: the levels, what
// counts as a tap, where the card stands, the one card and its requests, the hint's count. No model and no page.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_TO_CHINESE_CHARS } = require('../services/translator');
const { changeState, merge, cleanState, pageView } = require('../services/page-state-merge');

const load = () => import('../scripts/h5-shell/chat/tap-translate.mjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('a level with the same text is skipped, and after the last the card closes', async () => {
  const { nextLevel } = await load();
  assert.equal(nextLevel(0, ['step', 'Next step', 'Next step']), 1);
  assert.equal(nextLevel(1, ['step', 'Next step', 'Next step']), -1);
  assert.equal(nextLevel(0, ['Done', 'Done', 'Done. More.']), 2);
  assert.equal(nextLevel(2, ['a', 'b', 'c']), -1);
});

test('a long or moved press, and a press that stops a scroll, are not taps', async () => {
  const { isTap } = await load();
  const down = { at: 10000, x: 10, y: 10, scrolled: 0 };
  assert.equal(isTap(down, { at: 10100, x: 14, y: 12 }), true);
  assert.equal(isTap(down, { at: 10700, x: 10, y: 10 }), false);
  assert.equal(isTap(down, { at: 10100, x: 19, y: 10 }), false);
  assert.equal(isTap({ ...down, scrolled: 9950 }, { at: 10100, x: 10, y: 10 }), false);
  assert.equal(isTap({ ...down, scrolled: 9000 }, { at: 10100, x: 10, y: 10 }), true);
  assert.equal(isTap(null, { at: 1, x: 0, y: 0 }), true);
});

test('one box a line, and the card above it, else below, else docked at the roomier end', async () => {
  const { mergeLines, insideLines, placeCard } = await load();
  const rect = (left, top, width) => ({ left, top, width, right: left + width, bottom: top + 16 });
  const lines = mergeLines([rect(10, 100, 50), rect(60, 101, 40), rect(10, 120, 20), rect(0, 0, 0)]);
  assert.deepEqual(lines.map(line => [line.left, line.top, line.width]), [[10, 100, 90], [10, 120, 20]]);
  assert.equal(insideLines(lines, 98, 118), true);
  assert.equal(insideLines(lines, 120, 100), false);
  const view = { left: 0, right: 390, top: 50, bottom: 700 };
  const size = { width: 300, height: 100 };
  const at = (top, bottom) => placeCard({ box: { left: 10, right: 40, top, bottom }, size, view });
  assert.deepEqual(at(300, 316), { left: 8, top: 192, side: 'above' });
  assert.deepEqual(at(80, 96), { left: 8, top: 104, side: 'below' });
  assert.deepEqual([at(100, 650).side, at(100, 650).end, at(130, 690).end], ['dock', 'bottom', 'top']);
});

test('the Chinese of the whole translation is reused only when its sentences make up exactly the text', async () => {
  const { zhFrom } = await load();
  const lines = [{ en: 'The fix is small.', zh: 'A' }, { en: 'I made the `request` safe.', zh: 'B' }, { en: 'Done.', zh: 'C' }];
  assert.equal(zhFrom(lines, 'The fix is small.'), 'A');
  assert.equal(zhFrom(lines, 'I made the request safe. Done.'), 'BC');
  assert.equal(zhFrom(lines, 'The fix is'), null);
  assert.equal(zhFrom([], 'x'), null);
});

test('a long selection goes in pieces of about 1,500 characters, and the limit is the server\'s', async () => {
  const { selectionPieces, joinTranslated, createTapCard, oneWord } = await load();
  const paragraphs = Array.from({ length: 6 }, (_, i) => `${'word '.repeat(140).trim()} ${i}.`);
  const pieces = selectionPieces(paragraphs);
  assert.ok(pieces.length >= 3 && pieces.every(piece => piece.text.length <= 1500));
  assert.equal(joinTranslated([{ zh: 'a', joint: '' }, { joint: '\n' }, { zh: 'c', joint: '\n' }]), 'a\nc');
  assert.equal(oneWord('isn\u2019t'), true);
  assert.equal(oneWord('two words'), false);
  let sent = 0;
  const card = createTapCard({ sentence: async () => { sent += 1; return 'x'; }, whole: () => null });
  await card.openSelection({ root: {}, range: {}, paragraphs: ['a'.repeat(MAX_TO_CHINESE_CHARS + 1)], left: [] });
  assert.deepEqual([card.get().status, sent, card.get().length], ['long', 0, MAX_TO_CHINESE_CHARS + 1]);
});

test('the pieces run three at a time, and Retry asks only for what is missing', async () => {
  const { createTapCard } = await load();
  const waiting = [];
  const asked = [];
  const card = createTapCard({ sentence: text => new Promise((resolve, reject) => { asked.push(text); waiting.push({ resolve, reject }); }), whole: () => null });
  const paragraphs = Array.from({ length: 5 }, (_, i) => `${i}${'a'.repeat(1400)}`);
  const done = card.openSelection({ root: {}, range: {}, paragraphs, left: ['steps'] });
  await tick();
  assert.equal(asked.length, 3);
  waiting[1].reject(Object.assign(new Error('The model is busy'), { status: 502 }));
  await tick();
  waiting[0].resolve('one');
  waiting[2].resolve('three');
  await done;
  assert.deepEqual([card.get().status, card.get().message], ['failed', 'The model is busy']);
  assert.equal(asked.length, 3, 'no new piece after a failure');
  const before = asked.length;
  const again = card.retry();
  await tick();
  waiting.slice(before).forEach(item => item.resolve('z'));
  await again;
  assert.equal(card.get().status, 'done');
  assert.equal(asked.filter(text => text.startsWith('0')).length, 1, 'a translated piece is not asked again');
});

test('a word is saved once its card has shown for a second, not before; sentences are asked once; no connection and no translator are said', async () => {
  const { createTapCard, KEEP_MS } = await load();
  const timers = new Map();
  let ids = 0;
  const kept = [];
  const sentences = [];
  let fail = null;
  const card = createTapCard({
    meaning: async () => ({ status: 'done', data: { meaning: 'm' } }),
    keep: async (key, hit) => { kept.push(hit.word); return true; },
    sentence: async text => { if (fail) throw fail; sentences.push(text); return `zh ${text}`; },
    whole: () => null,
  }, { setTimer: (run, ms) => { assert.equal(ms, KEEP_MS); ids += 1; timers.set(ids, run); return ids; }, clearTimer: id => timers.delete(id) });
  const spot = { key: 'k', root: {}, word: 'idle', sentence: 'It is idle.', texts: ['idle', 'It is idle.', 'It is idle. More.'], spans: [], via: 'touch' };
  await card.open(spot);
  assert.equal(card.get().status, 'done');
  await card.widen();
  assert.equal(timers.size, 0, 'widened before a second: not saved');
  assert.deepEqual([card.get().level, card.get().zh], [1, 'zh It is idle.']);
  await card.widen();
  assert.equal(card.get().level, 2);
  await card.widen();
  assert.equal(card.get(), null, 'the fourth tap closes');
  await card.open(spot);
  await card.widen();
  assert.equal(sentences.filter(text => text === 'It is idle.').length, 1, 'kept');
  card.close();
  await card.open(spot);
  timers.get(ids)();
  await tick();
  assert.deepEqual(kept, ['idle']);
  assert.equal(card.get().kept, true);
  card.close();
  fail = new TypeError('Failed to fetch');
  await card.open({ ...spot, key: 'other' });
  await card.widen();
  assert.deepEqual([card.get().status, card.get().message], ['failed', '']);
  fail = Object.assign(new Error('Translation service not configured yet'), { status: 409 });
  await card.retry();
  assert.equal(card.get().status, 'setup');
});

test('the Option+click uses are counted per person, and no use of another device is lost', async () => {
  const { usedCount, withUse, HINT_KEY, USES_HINT } = await load();
  assert.equal(usedCount(null), 0);
  const one = withUse(null, 1000000);
  const two = withUse(one, 2000000);
  assert.equal(usedCount(two), 2);
  const change = (value, at, by) => changeState({ keys: { [HINT_KEY]: JSON.parse(value) } }, { at, by });
  const merged = merge(cleanState(change(one, 1, 'a')), change(withUse(null, 3000000), 2, 'b'), 4000000).state;
  assert.equal(usedCount(JSON.stringify(pageView(merged).keys[HINT_KEY])), 2);
  assert.equal(USES_HINT, 3);
});
