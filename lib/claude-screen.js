'use strict';
// What Claude Code shows on a terminal, read from the rows of the visible screen (a terminal emulator's, never the raw output stream). Used before
// T-Agent types a prompt into a resumed session ("Switching between terminal and chat" in docs/design/claude-chat.md) and by the real check
// (scripts/claude-chat-real-check-terminal.js). A question of Claude's start has a menu with a pointer that looks like the input box's prompt, so only
// the input box itself counts as "takes input": its prompt row between two rules.
const RULE = /^\s*[\u256d\u2570\u250c\u2514]?\s*[\u2500\u2501]{3,}/;       // the line above and below the input box
const PROMPT = /^\s*(?:\u2502\s*)?[\u276f>](?:\s|$)/;                        // the input box's row
const NUMBERED = /^\s*(?:\u2502\s*)?[\u276f>]\s*\d+[.)]\s/;                  // a numbered choice, not the input box
const POINTER = /^\s*[\u276f>](?:\s|$)/;
const YES = /^\s*(?:[\u276f>]\s*)?(?:\d+[.)]\s*)?Yes\b/;
const BOX_ROWS = 12;                                                         // the most rows an empty or short input box takes
// The question about the folder, as today's and earlier versions word it.
const TRUST = [/Trust this folder\?/i, /Do you trust the files in this folder/i];
const REFUSED = /didn't start because this folder isn't trusted/i;
// Words of a choice or a permission question.
const ASKS = /enter to (?:confirm|select)|esc to cancel|do you want to /i;

function inputRow(rows) {
  for (let at = rows.length - 1; at > 0; at -= 1) {
    if (!PROMPT.test(rows[at]) || NUMBERED.test(rows[at]) || !RULE.test(rows[at - 1])) continue;
    if (rows.slice(at + 1, at + 1 + BOX_ROWS).some(row => RULE.test(row))) return at;
  }
  return -1;
}

// { kind: 'input' }                 Claude's input box is there and nothing is asked
// { kind: 'trust', pointer, yes }   the question about the folder; the rows of the pointer and of the "Yes" choice (-1: not found)
// { kind: 'refused' }               Claude said it did not start because the folder is not trusted
// { kind: 'question' }              another question or menu
// { kind: 'other' }                 anything else (a shell, Claude drawing or working)
function readClaudeScreen(rows) {
  const lines = rows.map(row => String(row).replace(/\u00a0/g, ' ').trimEnd());
  const box = inputRow(lines);
  if (box >= 0 && !lines.slice(box - 1).some(row => ASKS.test(row))) return { kind: 'input' };
  const words = lines.map(row => row.trim()).join(' ');
  if (REFUSED.test(words)) return { kind: 'refused' };
  if (TRUST.some(pattern => pattern.test(words))) {
    const yes = lines.findIndex(row => YES.test(row));
    let pointer = -1;
    for (let at = lines.length - 1; at >= 0 && pointer < 0; at -= 1) if (POINTER.test(lines[at])) pointer = at;
    return { kind: 'trust', pointer, yes };
  }
  if (ASKS.test(words) || lines.some(row => NUMBERED.test(row))) return { kind: 'question' };
  return { kind: 'other' };
}

module.exports = { readClaudeScreen };
