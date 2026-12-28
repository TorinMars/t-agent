'use strict';
// What Claude Code shows on a terminal, read from the rows of the visible screen (a terminal emulator's, never the raw output stream). Used before
// T-Agent types a prompt into a resumed session ("Switching between terminal and chat" in docs/design/claude-chat.md) and by the real check
// (scripts/claude-chat-real-check-terminal.js). A question of Claude's start has a menu with a pointer that looks like the input box's prompt, so only
// the input box itself counts as "takes input": its prompt row between two rules, with nothing typed in it. Ready also means that the box is at rest
// (createBoxWatch): what is drawn elsewhere, such as a welcome animation, a spinner or a clock, says nothing about it.
const RULE = /^\s*[\u256d\u2570\u250c\u2514]?\s*[\u2500\u2501]{3,}/;       // the line above and below the input box
const PROMPT = /^\s*(?:\u2502\s*)?[\u276f>](?:\s|$)/;                        // the input box's row
const NUMBERED = /^\s*(?:\u2502\s*)?[\u276f>]\s*\d+[.)]\s/;                  // a numbered choice, not the input box
const POINTER = /^\s*[\u276f>](?:\s|$)/;
const YES = /^\s*(?:[\u276f>]\s*)?(?:\d+[.)]\s*)?Yes\b/;
const MODE = /^\s*(?:\u2502\s*)?[!#](?:\s|$)/;                          // the box in its bash or memory mode: the person's
const HINT_ROWS = 8;                                                         // a menu's hint is among the last rows
const BOX_ROWS = 12;                                                         // the most rows an empty or short input box takes
const SUGGESTION = /^Try "/;                                                 // the placeholder of an empty box, however it is coloured
// How long the box stays the same before it counts as at rest: Claude lays out its start and redraws after a resize in bursts of well under a second,
// so this is a few times that, and short against the minutes a sender waits.
const BOX_STABLE_MS = 1500;
// How long a screen may be neither Claude's input box at rest nor anything this reader knows before a sender goes back to the rule it had before the
// box was read (idle by the hooks): an unknown look of the box (a version, a theme, a status line) must not hold prompts back for ever.
const UNKNOWN_SCREEN_MS = 30 * 1000;
// The question about the folder, as today's and earlier versions word it.
const TRUST = [/Trust this folder\?/i, /Do you trust the files in this folder/i];
const REFUSED = /didn't start because this folder isn't trusted/i;
// Words of a choice or a permission question.
const ASKS = /enter to \w+|esc to (?:cancel|close|exit|go back|dismiss)|do you want to |\(y\/n\)|select login method|paste code here/i;

function inputRow(rows) {
  for (let at = rows.length - 1; at > 0; at -= 1) {
    const mode = MODE.test(rows[at]);
    if (!(PROMPT.test(rows[at]) || mode) || NUMBERED.test(rows[at]) || !RULE.test(rows[at - 1])) continue;
    const below = rows.slice(at + 1, at + 1 + BOX_ROWS).findIndex(row => RULE.test(row));
    if (below >= 0) return { at, end: at + 1 + below, mode };
  }
  return null;
}

// The permission mode Claude Code names under its input box ("bypass permissions on", "manual mode on", ...), or null (no box, or a hint stands there
// instead). Only the rows under the box count: the conversation above may quote the same words.
const MODE_LINE = /(?:^|\s)(?:\u23f5\u23f5|\u25b6\u25b6|\u25b8\u25b8|\u23f8|\u2016)\s*(bypass permissions|accept edits|plan mode|auto mode|manual mode|don['\u2019]t ask) on\b/i;
const MODE_WORDS = { 'bypass permissions': 'bypassPermissions', 'accept edits': 'acceptEdits', 'plan mode': 'plan', 'auto mode': 'auto', 'manual mode': 'default' };
function readModeLine(rows) {
  const lines = rows.map(row => String(row).replace(/\u00a0/g, ' ').trimEnd());
  const box = inputRow(lines);
  if (!box) return null;
  for (const row of lines.slice(box.end + 1)) {
    const found = MODE_LINE.exec(row);
    if (found) return MODE_WORDS[found[1].toLowerCase()] || 'dontAsk';
  }
  return null;
}

// Whether the box holds text of the person: characters of the normal look. A placeholder is dim or coloured (its first letter under the cursor inverse),
// so `solid`, the rows with such cells blanked, does not have it.
function typedIn(rows, solid, { at, end }) {
  const text = [];
  for (let row = at; row < end; row += 1) {
    const from = row === at ? rows[row].search(/[\u276f>]/) + 1 : 0;
    text.push(String(solid[row] || '').slice(from).replace(/\u00a0/g, ' ').replace(/\u2502\s*$/, '').replace(/^\s*\u2502?/, '').trim());
  }
  const typed = text.join(' ').trim();
  return Boolean(typed) && !SUGGESTION.test(rows[at].replace(/^[\s\u2502]*[\u276f>]\s*/, ''));
}

// The rows of an xterm terminal's visible screen: { rows, solid } as text, `solid` without dim, inverse and coloured cells.
function screenLines(terminal) {
  const buffer = terminal.buffer.active;
  const rows = [];
  const solid = [];
  for (let at = 0; at < terminal.rows; at += 1) {
    const line = buffer.getLine(buffer.baseY + at);
    rows.push(line ? line.translateToString(true) : '');
    let text = '';
    for (let x = 0; line && x < line.length; x += 1) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      text += cell.isDim() || cell.isInverse() || !cell.isFgDefault() ? ' '.repeat(cell.getWidth()) : cell.getChars() || ' ';
    }
    solid.push(text.trimEnd());
  }
  return { rows, solid };
}

// Watches the input box of one screen: `see(state, now)` answers for how long (ms) the box of that state has been the same (the two rules and the prompt
// row, at the same rows), -1 without a box.
function createBoxWatch() {
  let box = null;
  let since = 0;
  return {
    see(state, now) {
      if ((state.box || null) !== box) { box = state.box || null; since = now; }
      return box ? now - since : -1;
    },
  };
}

// { kind: 'input', box }            Claude's empty input box is there and nothing is asked; `box` names its three parts and their rows
// { kind: 'typed', box }            the same, with text in the box
// { kind: 'trust', pointer, yes }   the question about the folder; the rows of the pointer and of the "Yes" choice (-1: not found)
// { kind: 'refused' }               Claude said it did not start because the folder is not trusted
// { kind: 'question' }              another question or menu
// { kind: 'other' }                 anything else (a shell, Claude drawing or working)
function readClaudeScreen(rows, solid = rows) {
  const lines = rows.map(row => String(row).replace(/\u00a0/g, ' ').trimEnd());
  const box = inputRow(lines);
  if (box && !lines.slice(box.at - 1).some(row => ASKS.test(row))) {
    return { kind: box.mode || typedIn(lines, solid, box) ? 'typed' : 'input', box: [box.at, box.end, lines[box.at - 1], lines[box.at], lines[box.end]].join('|') };
  }
  const words = lines.map(row => row.trim()).join(' ');
  if (REFUSED.test(words)) return { kind: 'refused' };
  if (TRUST.some(pattern => pattern.test(words))) {
    const yes = lines.findIndex(row => YES.test(row));
    let pointer = -1;
    for (let at = lines.length - 1; at >= 0 && pointer < 0; at -= 1) if (POINTER.test(lines[at])) pointer = at;
    return { kind: 'trust', pointer, yes };
  }
  const last = lines.filter(row => row.trim()).slice(-HINT_ROWS).join(' '); // words higher up are the conversation's
  if (ASKS.test(last) || lines.some(row => NUMBERED.test(row))) return { kind: 'question' };
  return { kind: 'other' };
}

module.exports = { readClaudeScreen, readModeLine, screenLines, createBoxWatch, BOX_STABLE_MS, UNKNOWN_SCREEN_MS };
