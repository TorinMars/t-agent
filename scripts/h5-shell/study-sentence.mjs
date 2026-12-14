// The sentence of the study bubble ("Spelling inside a sentence" in docs/design/study-spelling.md). Pure: no React, no DOM (test/study-sentence.test.js).
// A word whose card has a usable example sentence is spelled inside it: the sentence with the word taken out as a gap that the slots fill. The rule of "usable" is
// the Learn page's Fill the gap for a word card (`contextGap` of learn-model.mjs, "Fill the gap" in docs/design/learn-english-page.md): `card.context` holds the word
// exactly once as a whole word, whatever the case; another form of the word ("expires" for "expire") does not count. Any other card is spelled alone, as before.
import { contextGap } from './learn-model.mjs';

// The most characters of the sentence (the text before and after the gap together) the bubble shows: about three lines of its 298 px at the body size. A longer
// sentence is cut around the gap with an ellipsis, so the gap, the tiles and the close button always stay inside the bubble.
export const SENTENCE_MAX = 110;

// { before, word (as written in the sentence), after } for a card, or null when the card has no usable sentence.
export function sentenceFor(card) {
  const gap = contextGap(card);
  return gap ? { before: gap.before, word: gap.word, after: gap.after } : null;
}

const chars = text => [...String(text)];
const ELLIPSIS = '\u2026';

// The text before the gap cut to its last `keep` characters, at a word boundary (a half word at the cut is dropped), with an ellipsis in front.
function cutBefore(text, keep) {
  const list = chars(text);
  if (list.length <= keep) return text;
  const tail = list.slice(list.length - keep).join('');
  const space = tail.search(/\s/);
  // A cut that lands at the start of a word keeps it whole; one inside a word drops the rest of that word.
  const startsWord = /\s/.test(list[list.length - keep - 1] || '');
  const kept = startsWord ? tail : space >= 0 ? tail.slice(space) : tail;
  return `${ELLIPSIS}${kept.replace(/^\s+/, '')}`;
}
// The text after the gap cut to its first `keep` characters, at a word boundary, with an ellipsis behind.
function cutAfter(text, keep) {
  const list = chars(text);
  if (list.length <= keep) return text;
  const head = list.slice(0, keep).join('');
  const endsWord = /\s/.test(list[keep] || '');
  const space = head.search(/\s\S*$/);
  const kept = endsWord ? head : space > 0 ? head.slice(0, space) : head;
  return `${kept.replace(/\s+$/, '')}${ELLIPSIS}`;
}

// What the bubble draws of a sentence: { head, tail, lead, rest, cut }. The slots stand between `tail` and `lead`; `tail` (the characters stuck to the gap on its left,
// such as an opening quote) and `lead` (those on its right, such as the full stop or a comma) are drawn in one group with the slots so the line never breaks between a slot
// row and its punctuation; `head` is the text before that group and `rest` the text after it. `cut` tells whether the sentence was shortened at the start or at the end.
// The text before and after the gap together is at most `max` characters (an ellipsis not counted); the gap is always kept. The gap is the word's own slots.
export function sentenceView(sentence, { max = SENTENCE_MAX } = {}) {
  if (!sentence) return null;
  const limit = Math.max(2, Math.floor(max));
  const beforeLength = chars(sentence.before).length;
  const afterLength = chars(sentence.after).length;
  let before = sentence.before;
  let after = sentence.after;
  let cutStart = false;
  let cutEnd = false;
  if (beforeLength + afterLength > limit) {
    // The shorter side keeps all it has, the other takes the room that is left; two long sides share it equally.
    const half = Math.floor(limit / 2);
    const keepBefore = beforeLength <= half ? beforeLength : afterLength <= half ? limit - afterLength : half;
    const keepAfter = beforeLength <= half ? limit - beforeLength : afterLength <= half ? afterLength : limit - half;
    if (beforeLength > keepBefore) { before = cutBefore(sentence.before, keepBefore); cutStart = true; }
    if (afterLength > keepAfter) { after = cutAfter(sentence.after, keepAfter); cutEnd = true; }
  }
  const tail = /\S*$/.exec(before)[0];
  const lead = /^\S*/.exec(after)[0];
  return { head: before.slice(0, before.length - tail.length), tail, lead, rest: after.slice(lead.length), cut: { start: cutStart, end: cutEnd } };
}

// The text of a sentence with the gap written as `gap`, for the screen reader and the tests: "after the session cookie ___ ...".
export function sentenceText(view, gap = '') {
  return view ? `${view.head}${view.tail}${gap}${view.lead}${view.rest}` : '';
}
