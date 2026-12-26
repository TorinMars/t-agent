// TerminalInputLine (public/js/terminal-input-line.js): where is the program's input line, and does it already hold typed text? Fake xterm buffers (the xterm 5.5 buffer API) stand for the screens
// of Claude Code and shells; a few cases go through a real headless xterm to prove the API is used the way xterm provides it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/headless');
const { read } = require('../public/js/terminal-input-line');

const CLAUDE = '❯';
const RULE = '─'.repeat(40);

// A row is a string with optional styled parts: [[d:dim text]], [[i:inverse text]], [[g:palette color 8 text]].
function parseRow(text, cols) {
  const cells = [];
  const pattern = /\[\[([dig]):([^\]]*)\]\]|([^[]+|\[)/g;
  let match;
  while ((match = pattern.exec(text))) {
    const style = match[1] || '';
    for (const ch of match[2] !== undefined ? match[2] : match[3]) cells.push({ ch, dim: style === 'd', inverse: style === 'i', fg: style === 'g' ? 8 : -1 });
  }
  while (cells.length < cols) cells.push({ ch: '', dim: false, inverse: false, fg: -1 });
  return cells.slice(0, cols);
}
function fakeBuffer(rows, { cursor, wrapped = [], cols = 40, baseY = 0 }) {
  const lines = rows.map((row, y) => {
    const cells = parseRow(row, cols);
    return {
      isWrapped: wrapped.includes(y),
      length: cols,
      getCell: x => {
        const c = cells[x];
        return c && {
          getChars: () => c.ch, getWidth: () => 1, isDim: () => (c.dim ? 1 : 0), isInverse: () => (c.inverse ? 1 : 0),
          isFgPalette: () => c.fg >= 0, getFgColor: () => c.fg,
        };
      },
    };
  });
  return { baseY, cursorY: cursor[1] - baseY, cursorX: cursor[0], length: lines.length, getLine: y => lines[y] };
}

test('Claude Code: an empty box with a dim placeholder is empty', () => {
  // What Claude Code 2.x draws: a rule above and below (borderStyle round without left and right), the pointer, and the placeholder as
  // invert(first letter) + dim(rest).
  const rows = ['previous answer', RULE, `${CLAUDE} [[i:T]][[d:ry "fix lint errors"]]`, RULE, '  [[d:? for shortcuts]]'];
  assert.deepEqual(read(fakeBuffer(rows, { cursor: [2, 2] })), { known: true, hasText: false });
  // The pointer itself is dim while the box is empty: it is still the marker.
  const dimPointer = ['', RULE, `[[d:${CLAUDE}]] [[i:T]][[d:ry "refactor x"]]`, RULE];
  assert.deepEqual(read(fakeBuffer(dimPointer, { cursor: [2, 2] })), { known: true, hasText: false });
  // An empty box without a placeholder, the cursor drawn as an inverse space.
  assert.deepEqual(read(fakeBuffer(['', RULE, `${CLAUDE} [[i: ]]`, RULE], { cursor: [2, 2] })), { known: true, hasText: false });
});

test('Claude Code: typed text in the box counts', () => {
  const rows = ['', RULE, `${CLAUDE} fix the login page[[i: ]]`, RULE, '  [[d:esc to clear]]'];
  assert.deepEqual(read(fakeBuffer(rows, { cursor: [20, 2] })), { known: true, hasText: true });
  // One letter with the caret drawn on it (inverse, nothing dim after it) is text, not a placeholder.
  assert.deepEqual(read(fakeBuffer(['', RULE, `${CLAUDE} [[i:a]]`, RULE], { cursor: [2, 2] })), { known: true, hasText: true });
  // The old boxed layout: a side border, ">" and the right border.
  const boxed = ['╭' + RULE + '╮', `│ > hello                │`, '╰' + RULE + '╯'];
  assert.deepEqual(read(fakeBuffer(boxed, { cursor: [9, 1] })), { known: true, hasText: true });
  const boxedEmpty = ['╭' + RULE + '╮', `│ > [[i:T]][[d:ry "how does x work?"]]   │`, '╰' + RULE + '╯'];
  assert.deepEqual(read(fakeBuffer(boxedEmpty, { cursor: [4, 1] })), { known: true, hasText: false });
});

test('Claude Code: multi-line input is read from its marker row, wherever the cursor is', () => {
  const rows = ['old message', RULE, `${CLAUDE} first line`, '  second line', '  third[[i: ]]', RULE, '  [[d:? for shortcuts]]'];
  assert.deepEqual(read(fakeBuffer(rows, { cursor: [7, 4] })), { known: true, hasText: true }, 'cursor on the last row');
  assert.deepEqual(read(fakeBuffer(rows, { cursor: [2, 3] })), { known: true, hasText: true }, 'cursor on a middle row');
  // Only the first row holds text and the cursor is on an empty row below it.
  const trailing = ['', RULE, `${CLAUDE} text`, '  [[i: ]]', RULE];
  assert.deepEqual(read(fakeBuffer(trailing, { cursor: [2, 3] })), { known: true, hasText: true });
  // The cursor on a later line of the box, the marker row above it holding only text: text below the cursor row is found too.
  const below = ['', RULE, `${CLAUDE} [[i: ]]`, '  later text', RULE];
  assert.deepEqual(read(fakeBuffer(below, { cursor: [2, 2] })), { known: true, hasText: true });
  // A user message of the transcript above the box's top border is not part of the input.
  const transcript = [`${CLAUDE} an older prompt`, RULE, '', RULE];
  assert.deepEqual(read(fakeBuffer(transcript, { cursor: [0, 2] })), { known: false, hasText: false });
});

test('shells: "$", "%", "#" and starship prompts, empty and with text', () => {
  assert.deepEqual(read(fakeBuffer(['ls', 'a b', 'user@host:~/work$ '], { cursor: [18, 2] })), { known: true, hasText: false });
  assert.deepEqual(read(fakeBuffer(['user@host:~/work$ git status'], { cursor: [28, 0] })), { known: true, hasText: true });
  assert.deepEqual(read(fakeBuffer(['torin@mac t-agent % '], { cursor: [20, 0] })), { known: true, hasText: false });
  assert.deepEqual(read(fakeBuffer(['root@box:/# make'], { cursor: [16, 0] })), { known: true, hasText: true });
  assert.deepEqual(read(fakeBuffer(['~/work on main', `${CLAUDE} `], { cursor: [2, 1] })), { known: true, hasText: false });
  assert.deepEqual(read(fakeBuffer(['~/work on main', `${CLAUDE} npm test`], { cursor: [10, 1] })), { known: true, hasText: true });
  // A zsh-autosuggestions suggestion (palette color 8) is not typed text.
  assert.deepEqual(read(fakeBuffer(['me % [[g:git status]]'], { cursor: [5, 0] })), { known: true, hasText: false });
  // A right prompt (RPROMPT) at the end of the row is not typed text.
  const rprompt = 'me % ' + ' '.repeat(25) + '[main 12:00]';
  assert.equal(rprompt.length, 42);
  assert.deepEqual(read(fakeBuffer([rprompt.slice(0, 40)], { cursor: [5, 0] })), { known: true, hasText: false });
  // Typed text that reaches the last column is still text.
  assert.deepEqual(read(fakeBuffer(['me % ' + 'x'.repeat(35)], { cursor: [39, 0] })), { known: true, hasText: true });
});

test('a long line that wraps is one line', () => {
  const rows = ['user@host:~$ echo aaaaaaaaaaaaaaaaaaaaaaa', 'aaaaaaa'];
  assert.deepEqual(read(fakeBuffer(rows, { cursor: [7, 1], wrapped: [1] })), { known: true, hasText: true }, 'the cursor on the wrapped row');
  // The prompt alone fills the first row and the cursor sits on the wrapped row: still empty.
  const longPrompt = ['/a/very/long/working/directory/name/here', '$ '];
  assert.deepEqual(read(fakeBuffer(longPrompt, { cursor: [2, 1], wrapped: [1] })), { known: true, hasText: false });
  // Without the wrap flag, the second row is a row of its own without a marker.
  assert.deepEqual(read(fakeBuffer(['user@host:~$ echo', 'aaaaaaa'], { cursor: [7, 1] })), { known: false, hasText: false });
});

test('no marker, a border or no buffer gives "unknown", which the page treats as empty', () => {
  assert.deepEqual(read(fakeBuffer(['some output', 'more output'], { cursor: [0, 1] })), { known: false, hasText: false });
  assert.deepEqual(read(fakeBuffer(['', RULE], { cursor: [3, 1] })), { known: false, hasText: false });
  assert.deepEqual(read(null), { known: false, hasText: false });
  assert.deepEqual(read({}), { known: false, hasText: false });
  // A blockquote line of output starting with ">" is not taken as a prompt above the cursor.
  assert.deepEqual(read(fakeBuffer(['> quoted text', 'output'], { cursor: [0, 1] })), { known: false, hasText: false });
});

test('scrollback: the cursor row is baseY + cursorY', () => {
  const rows = ['me % old command', 'output', 'me % '];
  assert.deepEqual(read(fakeBuffer(rows, { cursor: [5, 2], baseY: 1 })), { known: true, hasText: false });
});

// The same rules on a real xterm screen (the headless build of the xterm the page loads), written with real escape sequences.
async function realScreen(data, { cols = 40, rows = 8 } = {}) {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
  await new Promise(resolve => term.write(data, resolve));
  return term;
}
test('a real xterm screen: dim placeholder, inverse cursor, wrap and scrollback', async () => {
  const rule = '─'.repeat(30);
  let term = await realScreen(`${rule}\r\n${CLAUDE} \x1b[7mT\x1b[27m\x1b[2mry "fix lint errors"\x1b[22m\r\n${rule}\r\n\x1b[2;3H`);
  assert.deepEqual(read(term.buffer.active), { known: true, hasText: false }, 'Claude Code placeholder');
  term.dispose();
  term = await realScreen(`${rule}\r\n${CLAUDE} hello\x1b[7m \x1b[27m\r\n${rule}\r\n\x1b[2;8H`);
  assert.deepEqual(read(term.buffer.active), { known: true, hasText: true }, 'Claude Code with text');
  term.dispose();
  term = await realScreen(`me % \x1b[90mgit status\x1b[39m\x1b[1;6H`);
  assert.deepEqual(read(term.buffer.active), { known: true, hasText: false }, 'a bright black suggestion (SGR 90 is palette color 8)');
  term.dispose();
  term = await realScreen(`me % ${'y'.repeat(50)}`, { cols: 40 });
  assert.equal(term.buffer.active.getLine(1).isWrapped, true);
  assert.deepEqual(read(term.buffer.active), { known: true, hasText: true }, 'a soft-wrapped line');
  term.dispose();
  term = await realScreen(`${Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\r\n')}\r\nme % `, { rows: 5 });
  assert.ok(term.buffer.active.baseY > 0, 'the screen has scrolled');
  assert.deepEqual(read(term.buffer.active), { known: true, hasText: false }, 'after scrolling');
  term.dispose();
  term = await realScreen(`${Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\r\n')}\r\nme % ls`, { rows: 5 });
  assert.deepEqual(read(term.buffer.active), { known: true, hasText: true }, 'after scrolling, with text');
  term.dispose();
});

// Claude Code 2.1.323 draws its pointer as U+276F + U+00A0 (a no-break space, `PRt`/`B` in its prompt input), not U+276F + " ". The reader used to
// accept only " " after a marker, so it never found Claude Code's input line and text already on it counted as empty: a translation after a pasted
// image link went onto the same line and was sent with it. The link is what the page types after an upload (OSS URL + a trailing space); at a phone's
// width Claude Code breaks it over separate rows of its own (the text column is the terminal width minus 4), the cursor after the space.
const NBSP = ' ';
const LINK = 'https://tagent-img.oss-cn-beijing.aliyuncs.com/terminal-images/2026-11-13/0b3c1f9e-2d4a-4c1b-9e8f-6a7b8c9d0e1f.png';
function claudeLinkRows(cols, { focused = true } = {}) {
  const text = `${LINK} `;
  const width = cols - 4;
  const parts = [];
  for (let i = 0; i < text.length; i += width) parts.push(text.slice(i, i + width));
  const rows = parts.map((part, i) => `${i ? '  ' : `${CLAUDE}${NBSP}`}${part}`);
  if (focused) rows[rows.length - 1] += '[[i: ]]'; // the drawn caret after the trailing space
  return { rows, cursor: [2 + parts.at(-1).length, rows.length - 1] };
}

test('Claude Code: the pointer is followed by a no-break space', () => {
  const filled = ['', RULE, `${CLAUDE}${NBSP}fix the login page[[i: ]]`, RULE, '  [[d:? for shortcuts]]'];
  assert.deepEqual(read(fakeBuffer(filled, { cursor: [20, 2] })), { known: true, hasText: true });
  // Placeholders after the same pointer are still empty, and so is a box with only the caret.
  const placeholder = ['', RULE, `${CLAUDE}${NBSP}[[i:T]][[d:ry "fix lint errors"]]`, RULE, '  [[d:? for shortcuts]]'];
  assert.deepEqual(read(fakeBuffer(placeholder, { cursor: [2, 2] })), { known: true, hasText: false });
  assert.deepEqual(read(fakeBuffer(['', RULE, `[[d:${CLAUDE}${NBSP}]][[i: ]]`, RULE], { cursor: [2, 2] })), { known: true, hasText: false });
  // Multi-line input with the cursor on a later row: the marker row above it is found.
  const multi = ['', RULE, `${CLAUDE}${NBSP}first line`, '  second[[i: ]]', RULE];
  assert.deepEqual(read(fakeBuffer(multi, { cursor: [8, 3] })), { known: true, hasText: true });
  // A no-break space typed alone is not text.
  assert.deepEqual(read(fakeBuffer(['', RULE, `${CLAUDE}${NBSP}${NBSP}[[i: ]]`, RULE], { cursor: [3, 2] })), { known: true, hasText: false });
});

test('Claude Code: a pasted image link on the input line counts as text, at any width', () => {
  for (const cols of [36, 40, 45, 50, 60, 80, 120]) {
    const rule = '─'.repeat(cols);
    for (const focused of [true, false]) {
      const { rows, cursor } = claudeLinkRows(cols, { focused });
      const screen = ['previous answer', rule, ...rows, rule, '  [[d:? for shortcuts]]'];
      cursor[1] += 2;
      assert.deepEqual(read(fakeBuffer(screen, { cursor, cols })), { known: true, hasText: true }, `${cols} columns, ${focused ? 'focused' : 'unfocused'}`);
    }
  }
});

test('a real xterm screen: Claude Code with a pasted image link, the pointer followed by U+00A0', async () => {
  for (const cols of [40, 45, 57]) {
    const rule = '─'.repeat(cols);
    const text = `${LINK} `;
    const width = cols - 4;
    const parts = [];
    for (let i = 0; i < text.length; i += width) parts.push(text.slice(i, i + width));
    const body = parts.map((part, i) => `${i ? '  ' : `${CLAUDE}${NBSP}`}${part}${i === parts.length - 1 ? '\x1b[7m \x1b[27m' : ''}`).join('\r\n');
    const term = await realScreen(`previous answer\r\n${rule}\r\n${body}\r\n${rule}\r\n  \x1b[2m? for shortcuts\x1b[22m\x1b[${2 + parts.length};${3 + parts.at(-1).length}H`, { cols, rows: 12 });
    assert.equal(term.buffer.active.getLine(2).getCell(1).getChars(), NBSP, 'xterm keeps the no-break space in the cell');
    assert.deepEqual(read(term.buffer.active), { known: true, hasText: true }, `${cols} columns`);
    term.dispose();
  }
  const empty = await realScreen(`${'─'.repeat(30)}\r\n${CLAUDE}${NBSP}\x1b[7mT\x1b[27m\x1b[2mry "fix lint errors"\x1b[22m\r\n${'─'.repeat(30)}\x1b[2;3H`);
  assert.deepEqual(read(empty.buffer.active), { known: true, hasText: false }, 'the placeholder after the same pointer');
  empty.dispose();
});

// ── Finding the program's input line for the row over it (`recognise`) ──
const { recognise, trackCursor, PROFILES, SCAN_ROWS } = require('../public/js/terminal-input-line');
const AGENTS = PROFILES.filter(profile => profile.family === 'agent');
const cellWidth = ch => (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uff00-\uff60\u{1f300}-\u{1faff}]/u.test(ch) ? 2 : 1);
// The drawn rows of a screen as strings, the cursor untracked (no cursor evidence): the frame alone decides.
function promptRowOf(rows) {
  const lines = rows.map(row => {
    const cells = [];
    for (const ch of row) { cells.push({ ch, width: cellWidth(ch) }); if (cellWidth(ch) === 2) cells.push({ ch: '', width: 0 }); }
    return {
      isWrapped: false,
      length: Math.max(cells.length, 100),
      getCell: x => { const c = cells[x] || { ch: '', width: 1 }; return { getChars: () => c.ch, getWidth: () => c.width, isDim: () => 0, isInverse: () => 0, isFgPalette: () => false, getFgColor: () => -1 }; },
    };
  });
  const found = recognise({ baseY: 0, cursorY: 0, cursorX: 0, length: lines.length, type: 'normal', getLine: y => lines[y] }, { profiles: AGENTS });
  return found.state === 'input' ? found.row : null;
}

const rule = cols => '\u2500'.repeat(cols);
// The footer as Claude Code 2.1.357 draws it (captured from the CLI at 100 and 60 columns); agent rows as with running background agents.
const footer = ({ cols = 100, prompt = ['\u276f\u00a0'], agents = 0, label = '' } = {}) => [
  label ? `${rule(cols - label.length - 4)} ${label} ${rule(2)}` : rule(cols),
  ...prompt,
  rule(cols),
  '  F5.2 H \u2022 55%',
  `  \u23f5\u23f5 auto mode on${agents ? ` \u00b7 ${agents} background tasks \u00b7 \u2193 to manage` : ' (shift+tab to cycle) \u00b7 \u2190 for agents'}`,
  ...(agents ? ['', '  \u25cf main', ...Array.from({ length: agents }, () => '  \u25cb general-purpose  Reading test helpers      2m 15s \u00b7 \u2193 315.2k tokens')] : []),
];
const transcript = ['\u276f The service restarted and the list is empty.', '', '\u23fa I looked at the logs.', '\u276f\u00a0again please', '', '                                          \u25cf high \u00b7 /effort'];
const promptAt = (find, rows) => { const at = find(rows); return at === null ? null : rows[at]; };

test('the prompt row is found under the rule, with any number of agents under it', () => {
  for (const agents of [0, 1, 6]) {
    const rows = [...transcript, ...footer({ agents })];
    assert.equal(promptRowOf(rows), transcript.length + 1, `${agents} agents`);
  }
});

test('a labelled rule, typed and wrapped text, a narrow terminal, wide characters and shell mode are all found', () => {
  const cases = {
    label: footer({ label: 'Layout tidy-up' }),
    typed: footer({ prompt: ['\u276f\u00a0fix the list'] }),
    wrapped: footer({ cols: 60, prompt: ['\u276f\u00a0a very long draft that has to wrap onto a second row of', '  the prompt because it is wider than sixty columns', '  \u4e2d\u6587\u5bbd\u5b57\u7b26\u4e5f\u8981\u6362\u884c', '', '  fourth'] }),
    narrow: footer({ cols: 60, agents: 2, label: 'A rather long session name here' }),
    wide: footer({ prompt: ['\u276f\u00a0\u4e2d\u6587\u8f93\u5165 \ud83d\ude00'] }),
    plainSpace: footer({ prompt: ['\u276f text'] }),
    trimmed: footer({ prompt: ['\u276f'] }),
    shellMode: footer({ prompt: ['!\u00a0ls'] }),
  };
  for (const [name, rows] of Object.entries(cases)) assert.equal(promptRowOf([...transcript, ...rows]), transcript.length + 1, name);
});

test('no prompt row without a footer', () => {
  const cases = {
    empty: [],
    blank: ['', '', ''],
    shell: ['$ ls', 'README.md', '$ '],
    transcriptOnly: transcript,
    // Dialogs and lists in place of the prompt: their rows are not directly under a rule, or have no rule below.
    trust: [rule(100), ' Trust this folder?', '', ' \u276f No, exit', '   Yes, I trust this folder'],
    permission: [...transcript, rule(100), ' Bash command', '', ' Do you want to proceed?', '\u276f 1. Yes', '  2. No', '', ' Esc to cancel'],
    ruleAboveOnly: [rule(100), '\u276f 1. Yes', '  2. No', 'Esc to cancel', rule(100)],
    markdownRule: [rule(100), '\u276f quoted line', 'more text'],
    topRow: ['\u276f\u00a0', rule(100)],
  };
  for (const [name, rows] of Object.entries(cases)) assert.equal(promptAt(promptRowOf, rows), null, name);
});

test('the lowest prompt that fits wins, and only the bottom of the screen is looked at', () => {
  const rows = [...footer({ prompt: ['\u276f\u00a0old'] }), ...transcript, ...footer({ prompt: ['\u276f\u00a0new'] })];
  assert.equal(promptAt(promptRowOf, rows), '\u276f\u00a0new');
  assert.equal(promptRowOf([...footer(), ...Array.from({ length: SCAN_ROWS }, () => 'x')]), null);
});

// The screens measured on a real Claude Code 2.1.358 (fullscreen and classic renderer) and a zsh, rebuilt with made-up text: the same frame, the same place of
// the cursor (row and column), shown or hidden, the same screen buffer. The table is in docs/design/page-terminal-and-bottom-bar.md.
const COLS = 100;
const ROWS = 30;
const BAR = rule(COLS);
const HIDE = '\x1b[?25l';
const SHOW = '\x1b[?25h';
const ALT = '\x1b[?1049h';
const P = '\u276f\u00a0';
const draw = (rows, top) => `${rows.map((row, i) => `\x1b[${top + i + 1};1H${row}`).join('')}`;
const at = (row, col) => `\x1b[${row + 1};${col + 1}H`;
const box = (prompt, top = 25) => draw([BAR, ...prompt, BAR, '  H5.5 M \u2022 100%', '  \u23f8 manual mode on'], top);
async function screen(data, { cols = COLS, rows = ROWS } = {}) {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
  const cursor = trackCursor(term);
  await new Promise(resolve => term.write(data, resolve));
  return { term, cursor, see: (profiles = AGENTS) => recognise(term.buffer.active, { cursorVisible: cursor.visible(), profiles }) };
}
const input = (row, firstRow, lastRow, column, hasText, profile = 'claude', kind = 'prompt') => ({ state: 'input', kind, row, firstRow, lastRow, column, hasText, profile });
const none = { state: 'none', kind: null, row: null, firstRow: null, lastRow: null, column: null, hasText: false, profile: null };
const LIST = ['\u2594'.repeat(COLS), '  Select a colour', '    1.  Red', '  \u276f 2.  Green', '  esc to cancel'];

const SEL = '\x1b[38;2;177;185;249m\u276f\x1b[39m';
const BLUE = '\x1b[38;2;177;185;249m';
const GREY = '\x1b[38;2;168;168;168m';
const PLAIN = '\x1b[39m';
const ask = (...field) => [BAR, '  Ask \u00b7 A or B', '', '    1. A', '       Choose option A.', '    2. B', '       Choose option B.', '', ...field];
const MEASURED = {
  'the empty prompt with a suggestion': [ALT + box([`${P}\x1b[2mTry "add a test"\x1b[22m`]) + at(26, 2), input(26, 26, 26, 2, false)],
  'a draft of one line': [ALT + box([`${P}hello draft`]) + at(26, 13), input(26, 26, 26, 2, true)],
  'the cursor inside a draft': [ALT + box([`${P}hello draft`]) + at(26, 5), input(26, 26, 26, 2, true)],
  'a draft of three lines, the cursor on the last': [ALT + box([`${P}one`, '  two', '  three'], 23) + at(26, 7), input(24, 24, 26, 2, true)],
  'a draft of three lines, the cursor on the first': [ALT + box([`${P}one`, '  two', '  three'], 23) + at(24, 5), input(24, 24, 26, 2, true)],
  'a draft that fills the row and goes on': [ALT + box([`${P}${'y'.repeat(98)}`, '  yy'], 24) + at(26, 4), input(25, 25, 26, 2, true)],
  'wide characters': [ALT + box([`${P}\u4e2d\u6587 test`]) + at(26, 11), input(26, 26, 26, 2, true)],
  'shell mode': [ALT + box(['!\u00a0ls -l']) + at(26, 7), input(26, 26, 26, 2, true)],
  'the slash menu above the prompt': [ALT + draw(['  \u276f /first    Does a thing', '    /second   Does another'], 22) + box([`${P}/`]) + at(26, 3), input(26, 26, 26, 2, true)],
  'the shortcut list under the prompt': [ALT + draw([BAR, P, BAR, '  ! for shell mode', '  / for commands'], 20) + at(21, 2), input(21, 21, 21, 2, false)],
  'a turn running': [ALT + draw(['\u2736 Working\u2026'], 23) + box([P]) + at(26, 2), input(26, 26, 26, 2, false)],
  'a permission dialog while a draft waits in the box': [ALT + draw(['  Do you want to proceed?', '  1. Yes', '  4. No'], 16) + box([`${P}draft`]) + at(26, 7), input(26, 26, 26, 2, true)],
  'the classic renderer, the normal buffer': [draw([BAR, P, BAR, '  \u23f8 manual mode on'], 5) + at(6, 2), input(6, 6, 6, 2, false)],
  'the model picker (the cursor hidden on the selected row)': [ALT + HIDE + draw(LIST, 16) + at(19, 2), none],
  'the resume picker (the cursor hidden at the bottom)': [ALT + HIDE + draw(['  Resume session', '  \u2315 type to search', '  esc to close'], 22) + at(29, 0), none],
  'background tasks': [ALT + HIDE + draw(['\u2594'.repeat(COLS), '  Background', '  No tasks currently running', '  \u276f Earlier in this session (0)', '  esc to close'], 22) + at(27, 2), none],
  'the question about a folder': [HIDE + draw([BAR, ' Trust this folder?', '', ' \u276f No, exit', '   Yes, I trust this folder'], 1) + at(4, 1), none],
  'a question with choices': [ALT + HIDE + draw([BAR, '  Ask \u00b7 Choose', '  \u276f 1. A', '    2. B', '  enter to select \u00b7 esc to cancel'], 18) + at(20, 2), none],
  'the transcript view': [ALT + HIDE + draw([BAR, '  Showing detailed transcript \u00b7 ctrl+o to toggle'], 28) + at(29, 0), none],
  'the settings search: a search field': [ALT + draw(['\u2594'.repeat(COLS), '  Settings  Status   Config', '', '  \u2315 \x1b[2mSearch settings\u2026\x1b[22m', '', '  \u276f Auto-compact   on'], 2) + at(5, 4), input(5, 5, 5, 4, false, 'claude-search', 'search')],
  'the history search under the box (classic)': [draw([BAR, `${P}draft`, BAR, '  H5.5 M', '  search prompts: '], 5) + at(9, 18), input(9, 9, 9, 18, false, 'claude-search', 'search')],
  'the settings search, classic': [draw([BAR, '  Settings  Status', '', '  \u2315 Search settings\u2026'], 5) + SHOW + at(8, 4), input(8, 8, 8, 4, true, 'claude-search', 'search')],
  'a question, the free-text option before typing': [ALT + draw(ask(`  ${SEL} ${GREY}3. ${PLAIN}\x1b[2mType something else\x1b[22m`), 19) + at(27, 7), input(27, 27, 27, 7, false, 'claude-option', 'option')],
  'a question, its field with text': [ALT + draw(ask(`  ${SEL} ${GREY}3. ${PLAIN}my own answer`), 19) + at(27, 20), input(27, 27, 27, 7, true, 'claude-option', 'option')],
  'a question, its field wrapped, the cursor on the second row': [ALT + draw(ask(`  ${SEL} ${GREY}3. ${PLAIN}a long answer`, '      that goes on'), 18) + at(27, 18), input(26, 26, 27, 7, true, 'claude-option', 'option')],
  'a question, the highlight on another option': [ALT + HIDE + draw(['  Ask \u00b7 A or B', '  \u276f 1. A', '    2. B', '    3. my own answer'], 20) + at(21, 2), none],
  'a permission, the No field before typing': [ALT + draw([' Do you want to proceed?', '   1. Yes', ` ${SEL} ${GREY}4. ${BLUE}No, ${PLAIN}\x1b[2mand tell Claude what to do differently\x1b[22m`], 25) + at(27, 10), input(27, 27, 27, 10, false, 'claude-option', 'option')],
  'a permission, the No field with text': [ALT + draw([` ${SEL} ${GREY}4. ${BLUE}No, ${PLAIN}do not run it`], 27) + at(27, 23), input(27, 27, 27, 10, true, 'claude-option', 'option')],
};

test('the measured screens of Claude Code: where the input line is, and when there is none', async () => {
  for (const [name, [data, expected]] of Object.entries(MEASURED)) {
    const { term, see } = await screen(data);
    assert.deepEqual(see(), expected, name);
    term.dispose();
  }
});

test('a shell: its input line is reported, a running command cannot be told, a full-screen program has none', async () => {
  const cases = {
    'a prompt': ['empty % ', { state: 'input', kind: 'prompt', row: 0, firstRow: 0, lastRow: 0, column: 8, hasText: false, profile: 'shell' }],
    'a draft': ['empty % echo hello', { state: 'input', kind: 'prompt', row: 0, firstRow: 0, lastRow: 0, column: 8, hasText: true, profile: 'shell' }],
    'a wrapped draft': [`empty % ${'z'.repeat(100)}`, { state: 'input', kind: 'prompt', row: 0, firstRow: 0, lastRow: 1, column: 8, hasText: true, profile: 'shell' }],
    'a command running': ['empty % sleep 3\r\n', { ...none, state: 'unknown' }],
    'a pager': [`${ALT}1\r\n2\r\n:`, none],
    'an editor': [`${ALT}\x1b[2J~\r\n~\x1b[1;1H`, none],
    'a program that hides the cursor': [`${HIDE}50% done`, none],
  };
  for (const [name, [data, expected]] of Object.entries(cases)) {
    const { term, see } = await screen(data);
    assert.deepEqual(see(PROFILES), expected, name);
    term.dispose();
  }
});

test('a shell: the prompts of zsh, bash and root, a continuation line and Python, empty and with text', async () => {
  const prompts = ['user@host dir % ', 'host% ', 'TM1% ', 'mac-2024% ', 'torin@mac ~ 2024 % ', 'user@host:~$ ', 'root@box:/# ', '# ', 'db=# ', '$ ', '\u276f ', '> ', '>>> '];
  for (const prompt of prompts) {
    for (const draft of ['', 'echo hi']) {
      const { term, see } = await screen(`output\r\n${prompt}${draft}`);
      const found = see(PROFILES);
      assert.deepEqual([found.state, found.profile, found.row, found.column, found.hasText], ['input', 'shell', 1, prompt.length, Boolean(draft)], JSON.stringify(prompt + draft));
      term.dispose();
    }
  }
  // The cursor at the start of the draft (Ctrl+A) is still in the input.
  const { term, see } = await screen(`me % echo hi${at(0, 5)}`);
  assert.equal(see(PROFILES).state, 'input');
  term.dispose();
});

test('a shell: a line of output is not a prompt because the cursor stands on it', async () => {
  const lines = [
    'Downloading 45%', 'Downloading 45% ', '[####    ] 45%', '[####    ] 45% ', '[#       ] 8%', '|#####     | 50% done ', '######              30% ',
    '50% done', 'CPU 99.5% idle', 'Total: $5', 'Password: ', 'Continue? [y/N] ', 'Enter a value: ', '>>>>>>> branch ', 'quoted > text ',
  ];
  for (const line of lines) {
    const { term, see } = await screen(`output\r\n${line}`);
    assert.deepEqual(see(PROFILES), { ...none, state: 'unknown' }, JSON.stringify(line));
    assert.deepEqual(read(term.buffer.active), { known: false, hasText: false }, `translate-and-send: ${JSON.stringify(line)}`);
    term.dispose();
  }
  // A prompt-like line with the cursor before its marker, or right on the blank after it, is not the input either.
  for (const data of [`price $ 4${at(0, 2)}`, 'me %\x1b[1;5H']) {
    const { term, see } = await screen(data);
    assert.equal(see(PROFILES).state, 'unknown', JSON.stringify(data));
    term.dispose();
  }
});

test('a Claude session asks about agent programs only: a shell prompt after it is left takes no row', async () => {
  const { term, see } = await screen(`${box([`${P}/exit`], 5)}${at(12, 0)}Resume this session with:\r\nempty % `);
  assert.deepEqual(see(), none);
  assert.equal(see(PROFILES).profile, 'shell');
  term.dispose();
});

test('what only looks like a prompt does not count', async () => {
  const cases = {
    'a selection mark in a list, the cursor shown on it': draw(['  Pick one', '\u276f Green', '  Red'], 3) + at(4, 2),
    'an earlier message of the person': draw([`${P}an earlier message`, '', '\u23fa Done.'], 3) + at(6, 0),
    'a printed box away from the cursor': draw([BAR, `${P}printed by a command`, BAR], 3) + at(10, 0),
  };
  for (const [name, data] of Object.entries(cases)) {
    const { term, see } = await screen(data);
    assert.deepEqual(see(), none, name);
    term.dispose();
  }
});

test('a hidden cursor: an older Claude Code that draws its own still has its prompt, boxed or ruled; a list has none', async () => {
  const older = await screen(`${HIDE}${box([`${P}hi\x1b[7m \x1b[27m`])}${at(29, 0)}`);
  assert.deepEqual(older.see(), input(26, 26, 26, 2, true));
  older.term.dispose();
  const wide = '\u2500'.repeat(30);
  const boxed = `\u256d${wide}\u256e\r\n\u2502 > hello                      \u2502\r\n\u2570${wide}\u256f\r\n  ? for shortcuts`;
  for (const data of [boxed + at(1, 9), HIDE + boxed]) {
    const { term, see } = await screen(data);
    assert.deepEqual(see(), input(1, 1, 1, 4, true, 'claude-boxed'));
    term.dispose();
  }
});

test('the rows are those of the live screen, after scrolling too', async () => {
  const { term, see } = await screen(`${Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\r\n')}${box([P])}${at(26, 2)}`);
  assert.ok(term.buffer.active.baseY > 0);
  assert.equal(see().row, 26);
  term.dispose();
});

test('another program is one new entry of the table', async () => {
  const made = { name: 'made-up', family: 'agent', markers: ['\u00bb'], frame: { rule: /^={4,}/, side: false, continuation: /^\./ }, dimPlaceholder: false, hiddenCursor: 'none' };
  const rows = draw(['==========', '\u00bb \x1b[2mfaint counts here\x1b[22m', '.more', '=========='], 3) + at(5, 3);
  const { term, cursor, see } = await screen(rows);
  assert.deepEqual(see(), none);
  assert.deepEqual(see([...AGENTS, made]), input(4, 4, 5, 2, true, 'made-up'));
  await new Promise(resolve => term.write(HIDE, resolve));
  assert.equal(cursor.visible(), false);
  assert.deepEqual(see([...AGENTS, made]), none, 'its entry says a hidden cursor means no input');
  term.dispose();
});

test('no buffer is unknown', () => {
  assert.equal(recognise(null).state, 'unknown');
  assert.equal(recognise({}).state, 'unknown');
});

// ── Cursor visibility ──
test('the cursor tracking follows DECTCEM, the resets and a reset of the terminal; xterm still handles the sequences', async () => {
  const { term, cursor } = await screen('');
  const write = data => new Promise(resolve => term.write(data, resolve));
  const hidden = () => term._core.coreService.isCursorHidden;
  assert.equal(cursor.visible(), true);
  await write(HIDE);
  assert.deepEqual([cursor.visible(), hidden()], [false, true]);
  await write(SHOW);
  assert.deepEqual([cursor.visible(), hidden()], [true, false]);
  await write('\x1b[?2004;25l');
  assert.equal(cursor.visible(), false, 'among other modes');
  assert.equal(term.modes.bracketedPasteMode, false);
  await write('\x1b[?2004h');
  assert.equal(cursor.visible(), false, 'another mode says nothing');
  await write('\x1b[!p');
  assert.equal(cursor.visible(), true, 'a soft reset');
  await write(`${HIDE}\x1bc`);
  assert.equal(cursor.visible(), true, 'a full reset');
  await write(HIDE);
  term.reset();
  cursor.reset();
  assert.equal(cursor.visible(), true);
  term.dispose();
});

test('a replayed session keeps its cursor state, and terminals keep their own', async () => {
  const { TerminalSnapshot } = require('../lib/terminal-snapshot');
  for (const [end, visible] of [[HIDE, false], [SHOW, true]]) {
    const server = new TerminalSnapshot(COLS, ROWS);
    await server.write(ALT + box([`${P}draft`]) + at(26, 7) + end);
    const { data } = await server.snapshot(state => state);
    await server.dispose();
    const page = await screen('');
    const other = await screen(HIDE);
    page.term.reset();
    page.cursor.reset();
    await new Promise(resolve => page.term.write(data, resolve));
    assert.equal(page.cursor.visible(), visible);
    assert.equal(page.term.buffer.active.type, 'alternate');
    assert.equal(other.cursor.visible(), false);
    page.term.dispose();
    other.term.dispose();
  }
});

test('a search field is no input to read, a dialog field is; a field is known only by a shown cursor', async () => {
  const search = await screen(ALT + draw(['  \u2315 compact'], 5) + at(5, 11));
  assert.deepEqual(read(search.term.buffer.active, { cursorVisible: true }), { known: false, hasText: false });
  search.term.dispose();
  const field = await screen(ALT + draw(['  \u276f 3. my answer'], 5) + at(5, 16));
  assert.deepEqual(read(field.term.buffer.active, { cursorVisible: true }), { known: true, hasText: true });
  for (const cursorVisible of [false, null]) assert.notEqual(recognise(field.term.buffer.active, { cursorVisible, profiles: AGENTS }).kind, 'option');
  field.term.dispose();
});
