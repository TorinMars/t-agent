// The rules of "English learning mode" ("English learning mode" in docs/design/claude-chat-page.md) that need no page: which messages are checked,
// which words of the better sentence are tinted, the count of questions, and which reply is marked by itself. test/claude-chat-learn-mode.test.js.
import sentence from '../../../lib/learn-sentence.js';
import { segmentsOf } from './chat-translate.mjs';
import { WORD, wordMatches } from './reading-help.mjs';

// A message written in Chinese (no English sentence): it is said in English instead of checked. The same rule as the server's.
export const needsTranslation = sentence.needsTranslation;
export const LEARN_MODE_KEY = 'h5-learn-mode'; // shared page state: '1' on, anything else off
export const CHECK_MAX = 2000;
export const CHECK_WORDS = 3;
export const FIND_MAX = 50;
export const AROUND_MAX = 1200;
export const QUESTION_MAX = 500;
export const SENTENCE_MAX = 600; // what POST /api/learn/sentence-ask takes
export const WORD_MAX = 40;
export const ASKED_MAX = 10; // the questions of a sentence the server keeps

// Learn must be there: its switch on and the app not turned off (`appsOn` is null while not known).
export const learnAvailable = state => Boolean(state) && state.learnEnabled !== false && !(Array.isArray(state.appsOn) && !state.appsOn.includes('learn'));
export const modeValue = raw => raw === '1';

// What of a message is sent to be checked, or '' when it is not checked: the typed part (a quoted question of the chat at the start is left out),
// outside fenced code blocks, with three English words or more or written in Chinese (needsTranslation), not a slash or `!` command, at most
// CHECK_MAX characters.
export function checkText(message) {
  let text = String(message || '').replace(/\r\n?/g, '\n').trim();
  text = text.replace(/^(?:>[^\n]*(?:\n|$))+/, '').trim();
  if (!text || text.startsWith('/') || text.startsWith('!')) return '';
  const outside = segmentsOf(text).filter(part => part.type === 'text').map(part => part.text).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!outside || outside.length > CHECK_MAX) return '';
  return (outside.match(WORD) || []).length >= CHECK_WORDS || needsTranslation(outside) ? outside : '';
}

const key = word => word.replace(/[^\p{L}\p{N}']+/gu, '').toLowerCase();

// The better sentence as [{ text, tint }]: the words that are not in what was written (a word-by-word longest common subsequence, letter case
// and punctuation aside) are tinted; neighbouring tinted words are one piece.
export function tintParts(written, better) {
  const from = String(written || '').split(/\s+/).map(key).filter(Boolean);
  const tokens = String(better || '').split(/(\s+)/);
  const words = [];
  tokens.forEach((token, index) => { if (key(token)) words.push({ index, key: key(token) }); });
  const rows = from.length + 1;
  const cols = words.length + 1;
  const table = new Uint16Array(rows * cols);
  for (let i = from.length - 1; i >= 0; i -= 1) {
    for (let j = words.length - 1; j >= 0; j -= 1) {
      table[i * cols + j] = from[i] === words[j].key ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    }
  }
  const tinted = new Set();
  let i = 0;
  let j = 0;
  while (j < words.length) {
    if (i < from.length && from[i] === words[j].key) { i += 1; j += 1; } else if (i < from.length && table[(i + 1) * cols + j] >= table[i * cols + j + 1]) i += 1;
    else { tinted.add(words[j].index); j += 1; }
  }
  const parts = [];
  const add = (text, tint) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.tint === tint) last.text += text; else parts.push({ text, tint });
  };
  tokens.forEach((token, index) => {
    if (!tinted.has(index)) { add(token, false); return; }
    // The punctuation around a tinted word stays plain.
    const [, lead, word, tail] = /^([^\p{L}\p{N}']*)(.*?)([^\p{L}\p{N}']*)$/su.exec(token);
    add(lead, false);
    add(word, true);
    add(tail, false);
  });
  // A space between two tinted words belongs to them.
  for (let at = parts.length - 2; at > 0; at -= 1) {
    if (/^\s+$/.test(parts[at].text) && parts[at - 1].tint && parts[at + 1].tint) parts.splice(at - 1, 3, { text: parts[at - 1].text + parts[at].text + parts[at + 1].text, tint: true });
  }
  return parts;
}

export const questionCount = messages => Math.min(ASKED_MAX, Array.isArray(messages) ? messages.filter(message => message && message.role === 'user').length : 0);

// The newest finished turn of the rows: its help key and its text, or null.
export function newestFinished(rows) {
  for (let i = (rows || []).length - 1; i >= 0; i -= 1) if (rows[i].foot !== undefined && rows[i].help) return { key: rows[i].help, source: rows[i].foot };
  return null;
}

// The paragraph around the word, at most AROUND_MAX characters, with the word's place kept in it.
export function aroundText(paragraph, sentence, max = AROUND_MAX) {
  const text = String(paragraph || '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const at = Math.max(0, text.indexOf(sentence.slice(0, 40)));
  const from = Math.max(0, Math.min(text.length - max, at - Math.floor((max - sentence.length) / 2)));
  return text.slice(from, from + max);
}

// The word marked in a sentence, for the quote in the discussion: [before, word, after].
export function markedWord(sentence, word, nth) {
  const found = word ? wordMatches(sentence, word) : [];
  const at = found[nth || 0] ?? found[0];
  return at === undefined ? [sentence, '', ''] : [sentence.slice(0, at), sentence.slice(at, at + word.length), sentence.slice(at + word.length)];
}
