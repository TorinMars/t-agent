// The task mark of a Recent row: the small round sign that says which task a session belongs to ("Task mark" in docs/design/page-task-list.md). Pure
// functions, used by RecentRow.jsx.
import { tileChars } from './recent-row.mjs';
import { tagColor } from './task-order.mjs';

// One grapheme of these scripts, or an emoji, says enough by itself and is drawn alone (and larger).
const WIDE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const SEPARATORS = /[\s\-_/.]+/u;

// The text of a task's mark, from its name: a name that starts with a CJK character or an emoji gives that one grapheme (so a person can give a task its own
// sign by starting its name with an emoji); two or more words give the initials of the first two; one word gives its first two characters. Latin letters
// are upper case. -> { text, wide }; `text` is '' for a name with nothing to read.
export function markText(title) {
  const words = String(title || '').normalize('NFC').split(SEPARATORS).map(tileChars).filter(word => word.length);
  if (!words.length) return { text: '', wide: false };
  const first = words[0][0];
  if (WIDE.test(first)) return { text: first, wide: true };
  const chars = words.length > 1 ? [first, words[1][0]] : words[0].slice(0, 2);
  return { text: chars.join('').toUpperCase(), wide: false };
}

// The colour of a task's mark, the same on every device and engine: from `identity`, the engine's instance id and the task id. Without one (the instance
// id is not known) it is the neutral colour of the device tags.
export const markColor = identity => tagColor(identity).color;
