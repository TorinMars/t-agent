// A small Java lexer for "Go to Definition" (parse.js). Comments are dropped; strings, text blocks and char literals are single tokens. Every `>`
// is its own token, so that `Map<K, List<V>>` needs no splitting. It accepts any input: an unterminated string or comment just ends the line or file.
'use strict';

const ID = 1;
const NUMBER = 2;
const STRING = 3;
const CHAR = 4;
const PUNCT = 5;
const EOF = 6;

// Longest first. No '>>', '>=' or '>>>': see the header.
const OPERATORS = ['<<=', '...', '->', '::', '++', '--', '&&', '||', '==', '!=', '<=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<'];

const isIdStart = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$' || (c > '\u007f' && /\p{ID_Start}/u.test(c));
const isIdPart = c => isIdStart(c) || (c >= '0' && c <= '9') || (c > '\u007f' && /\p{ID_Continue}/u.test(c));

// -> [{ k: kind, v: text, s: start offset, e: end offset }], ending with one EOF token.
function tokenize(text) {
  const out = [];
  const length = text.length;
  let i = 0;
  const push = (k, s, e) => out.push({ k, v: text.slice(s, e), s, e });
  while (i < length) {
    const c = text[i];
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f') { i += 1; continue; }
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? length : end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? length : end + 2;
      continue;
    }
    const start = i;
    if (c === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
      i += 3;
      while (i < length && !(text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"')) i += text[i] === '\\' ? 2 : 1;
      i = Math.min(length, i + 3);
      push(STRING, start, i);
      continue;
    }
    if (c === '"' || c === "'") {
      i += 1;
      while (i < length && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      if (text[i] === c) i += 1;
      i = Math.min(length, i);
      push(c === '"' ? STRING : CHAR, start, i);
      continue;
    }
    if (isIdStart(c)) {
      i += 1;
      while (i < length && isIdPart(text[i])) i += 1;
      push(ID, start, i);
      continue;
    }
    if ((c >= '0' && c <= '9') || (c === '.' && text[i + 1] >= '0' && text[i + 1] <= '9')) {
      const hex = c === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X');
      i += 1;
      while (i < length) {
        const d = text[i];
        if (/[0-9A-Za-z_.]/.test(d)) i += 1;
        else if ((d === '+' || d === '-') && (hex ? /[pP]/ : /[eE]/).test(text[i - 1])) i += 1;
        else break;
      }
      push(NUMBER, start, i);
      continue;
    }
    const operator = OPERATORS.find(op => text.startsWith(op, i));
    i += operator ? operator.length : 1;
    push(PUNCT, start, i);
  }
  out.push({ k: EOF, v: '', s: length, e: length });
  return out;
}

module.exports = { tokenize, ID, NUMBER, STRING, CHAR, PUNCT, EOF };
