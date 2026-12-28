// How long the marks of a reply take ("Reading help: the words of a reply" in docs/design/learn-english.md), before and after the change to numbered
// sentences and small pieces in parallel, with a stand-in model that takes a fixed time to start and a fixed time a character of its answer. No model
// is called and nothing is stored. `node scripts/time-reading-help.cjs`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-reading-time-'));
delete process.env.TAGENT_HOME;
const Database = require('better-sqlite3');
const { createLearn } = require('../services/learn');
const { createLearnPick, sentenceSpans } = require('../services/learn-pick');

const START_MS = 800; // until the first character of an answer
const CHAR_MS = 4; // about 60 tokens a second
const WORD_EVERY = 200; // characters of text for each word the model names, at most 20 a request
const ZH = '\u91cd\u8bd5\u7684';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const name = index => `w${[...String(index)].map(digit => 'abcdefghij'[digit]).join('')}`;
const reply = chars => {
  const out = [];
  for (let index = 0; out.join('\n\n').length < chars; index += 4) {
    out.push([0, 1, 2, 3].map(n => `The upload job retries the ${name(index + n)} request as soon as the storage service rejects it.`).join(' '));
  }
  return out.join('\n\n');
};
// The words a stand-in names in these sentences: spread over them.
function named(sentences) {
  const chars = sentences.join(' ').length;
  const count = Math.min(20, Math.max(1, Math.round(chars / WORD_EVERY)));
  const step = Math.max(1, Math.floor(sentences.length / count));
  return sentences.flatMap((sentence, index) => (index % step ? [] : [{ n: index + 1, sentence, word: /\bw[a-j]+\b/.exec(sentence)[0], zh: ZH }])).slice(0, count);
}
async function model(words, numbered) {
  const answer = JSON.stringify({ words: words.map(({ n, word, zh, sentence }) => (numbered ? { n, word, zh } : { word, zh, sentence })) });
  await sleep(START_MS + answer.length * CHAR_MS);
  return { answer, chars: answer.length };
}

// Before: pieces of 8,000 characters one after another, the sentences copied into the answer, nothing shown until the last piece.
async function before(text, markPieces) {
  const started = Date.now();
  let chars = 0;
  let marks = 0;
  for (const piece of markPieces(text, 8000)) {
    const words = named(sentenceSpans(piece).map(([from, to]) => piece.slice(from, to)));
    chars += (await model(words, false)).chars;
    marks += words.length;
  }
  const all = Date.now() - started;
  return { first: all, all, chars, marks };
}

// After: the page's own code over the server's own, only the model stood in for.
async function after(text, createReadingHelp) {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  let chars = 0;
  const pick = createLearnPick({
    db, learn: createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '' }), isConfigured: () => true, lookupPhonetic: () => '',
    chat: async (owner, system, user) => {
      const got = await model(named(JSON.parse(user).sentences.map(item => item.text)), true);
      chars += got.chars;
      return got.answer;
    },
  });
  const help = createReadingHelp({ mark: piece => pick.readingHelp('me', { text: piece }) });
  const started = Date.now();
  let first = 0;
  help.subscribe(() => { if (!first && help.turn('k').words.length) first = Date.now() - started; });
  await help.toggle('k', text);
  const all = Date.now() - started;
  db.close();
  return { first, all, chars, marks: help.turn('k').words.length };
}

(async () => {
  const { markPieces, createReadingHelp } = await import('./h5-shell/chat/reading-help.mjs');
  const seconds = ms => `${(ms / 1000).toFixed(1)}s`;
  console.log(`stand-in model: ${START_MS}ms to start, ${CHAR_MS}ms a character of the answer`);
  for (const size of [1200, 6000, 14000]) {
    const text = reply(size);
    for (const [label, run] of [['before', () => before(text, markPieces)], ['after', () => after(text, createReadingHelp)]]) {
      const got = await run();
      console.log(`${text.length} characters, ${label}: first marks ${seconds(got.first)}, all marks ${seconds(got.all)}, ${got.marks} marks, ${got.chars} characters answered`);
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
