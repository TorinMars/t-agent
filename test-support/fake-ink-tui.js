#!/usr/bin/env node
// A small full-screen program that redraws like Ink (the library under Claude Code): it keeps a multi-line frame at the bottom (long lines that wrap, a
// table, a rule, a prompt box and a status line) and, to redraw, erases the lines it believes the previous frame took (counted for the width it knows) by
// moving the cursor up, then draws the frame again. It redraws on a timer, on SIGWINCH and whenever it prints a line above the frame. Typing `q` stops the
// timer (the frame stays and still follows a resize); used by scripts/test-terminal-resize-sync-browser.cjs.
const out = text => process.stdout.write(text);
let previous = 0;
let tick = 0;
let log = 0;
let running = true;
const width = () => process.stdout.columns || 80;
const rows = c => [
  `● ${'Reading the changed files and checking every caller of the function that was renamed in the last step; '.repeat(2)}`,
  `┌${'─'.repeat(Math.max(1, c - 2))}┐`,
  `│ ${'name'.padEnd(12)}│ ${'status'.padEnd(10)}│ ${'a long cell that makes this row wrap on a narrow screen '.repeat(2)}`,
  `│ ${'alpha'.padEnd(12)}│ ${'done'.padEnd(10)}│ ${'another long cell with more words to fill the row '.repeat(2)}`,
  `└${'─'.repeat(Math.max(1, c - 2))}┘`,
  '─'.repeat(c),
  `❯ typing ${tick}`,
  '─'.repeat(c),
  `  ⏵⏵ bypass permissions on (shift+tab to cycle)   ${'*+·'[tick % 3]} tick ${tick}`,
];
const height = (lines, c) => lines.reduce((sum, line) => sum + Math.max(1, Math.ceil([...line].length / c)), 0);
function erase() {
  let text = '';
  for (let i = 0; i < previous; i += 1) text += '\x1b[2K' + (i < previous - 1 ? '\x1b[1A' : '');
  out(`${text}\x1b[G`);
  previous = 0;
}
function draw() {
  const c = width();
  const lines = rows(c);
  erase();
  out(`${lines.join('\n')}\n`);
  previous = height(lines, c) + 1;
}
process.stdin.setRawMode?.(true);
process.stdin.on('data', data => { if (String(data).includes('q')) { running = false; draw(); } });
process.on('SIGWINCH', draw);
draw();
setInterval(() => {
  if (!running) return;
  tick += 1;
  if (tick % 7 === 0) { erase(); log += 1; out(`log line ${log}: ${'a message from a tool that is long enough to wrap on a phone '.repeat(2)}\n`); }
  draw();
}, 8);
