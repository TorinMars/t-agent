'use strict';
// Reading Claude's screen (lib/claude-screen.js) as it is drawn in a terminal, and how the real check gets to the input box. The question about the folder
// is the one a real run showed (2026-12-23): its pointer, on "No, exit", looks like the input box's prompt.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readClaudeScreen, createBoxWatch, BOX_STABLE_MS } = require('../lib/claude-screen');
const { createScreen, reachInputBox } = require('../scripts/claude-chat-real-check-terminal');

const RULE = '\u2500'.repeat(60);
const POINTER = '\u276f';
const trust = pointerOnYes => [
  'claude --session-id 00000000-0000-4000-8000-000000000000 --model haiku --name "$TA_SESSION_NAME" --settings "$TA_CLAUDE_SETTINGS"',
  RULE,
  ' Trust this folder?',
  ' /private/tmp/check/work',
  ' Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions',
  ` ${pointerOnYes ? ' ' : POINTER} No, exit`,
  ` ${pointerOnYes ? POINTER : ' '} Yes, I trust this folder`,
  ' Enter to confirm \u00b7 Esc to cancel',
];
const REFUSED = [...trust(false), "Claude Code didn't start because this folder isn't trusted.", 'Run claude again and choose Yes, or run it in another folder.', 'torin@127 work %'];
const READY = ['Trust this folder? was asked before', '', RULE, `${POINTER} Try "fix lint errors"`, RULE, '  ? for shortcuts'];
const OLDER_TRUST = [' Do you trust the files in this folder?', ` ${POINTER} 1. Yes, proceed`, '   2. No, exit'];

test('the screens of a start are told apart', () => {
  assert.deepEqual(readClaudeScreen(trust(false)), { kind: 'trust', pointer: 5, yes: 6 });
  assert.deepEqual(readClaudeScreen(trust(true)), { kind: 'trust', pointer: 6, yes: 6 });
  assert.deepEqual(readClaudeScreen(OLDER_TRUST), { kind: 'trust', pointer: 1, yes: 1 });
  assert.equal(readClaudeScreen(REFUSED).kind, 'refused');
  assert.equal(readClaudeScreen(READY).kind, 'input');
  assert.equal(readClaudeScreen(['\u256d' + RULE, '\u2502 > ', '\u2570' + RULE]).kind, 'input', 'the box of earlier versions');
  assert.equal(readClaudeScreen([RULE, ' Bash command', ' Do you want to proceed?', ` ${POINTER} 1. Yes`, '   2. No']).kind, 'question');
  assert.equal(readClaudeScreen([RULE, ' Resume from summary?', ` ${POINTER} Resume from summary`, '   Resume full session', ' Enter to confirm \u00b7 Esc to cancel']).kind, 'question');
  assert.equal(readClaudeScreen(['$ ', `${POINTER} ls`]).kind, 'other', "a shell's prompt is no input box");
});

test('a terminal emulator reads what is placed with cursor movements, and answers queries', async () => {
  const answers = [];
  const screen = createScreen(data => answers.push(data), 80, 10);
  await screen.write(`\x1b[2J\x1b[3;1H${RULE}\x1b[4;1H${POINTER}\x1b[1C\x1b[5;1H${RULE}\x1b[6n`);
  assert.equal(readClaudeScreen(screen.rows()).kind, 'input');
  assert.equal(answers.length, 1, 'the cursor position was answered');
});

// A stand-in for Claude: it shows `first`, moves the pointer on an arrow and takes Enter.
function standIn(first) {
  let rows = first;
  const sent = [];
  return {
    sent,
    read: () => rows,
    send(keys) {
      sent.push(keys);
      if (keys === '\x1b[B') rows = trust(true);
      else if (keys === '\r') rows = readClaudeScreen(rows).pointer === readClaudeScreen(rows).yes ? READY : REFUSED;
    },
  };
}
const reach = claude => { let time = 0; return reachInputBox({ read: claude.read, send: claude.send, pause: async () => { time += 1000; }, now: () => time, rounds: 40 }); };

test('the check moves the pointer to Yes, sees it there, and only then presses Enter', async () => {
  const claude = standIn(trust(false));
  await reach(claude);
  assert.deepEqual(claude.sent, ['\x1b[B', '\r']);
});

test('an unknown question or a refusal fails the check, and no Enter is sent', async () => {
  const unknown = standIn([' Use this API key?', ` ${POINTER} No`, '   Yes', ' Enter to confirm']);
  await assert.rejects(reach(unknown), /does not know/);
  assert.deepEqual(unknown.sent, []);
  await assert.rejects(reach(standIn(REFUSED)), /not trusted/);
  const stuck = standIn(trust(false));
  stuck.send = keys => stuck.sent.push(keys); // the pointer does not move
  await assert.rejects(reach(stuck), /no "Yes" row/);
  assert.ok(!stuck.sent.includes('\r'));
});

// The welcome screen of a new session as a real run saved it (2026-12-23): a decoration draws for two minutes over the rows above a complete input box.
const welcome = (tick, top = 8) => {
  const marks = Array.from({ length: top }, (row, at) => (at === tick % top ? `${' '.repeat(10 + tick * 3)}\u2736   \u2802` : ''));
  marks[1] = ` \u2590\u259b\u2588\u2588\u2588\u259b\u2588   Claude Code v2.1.357${' '.repeat(tick)}\u273b`;
  return [...marks, '  \u2709 You\'ve got mail \u00b7 a letter from the Claude Code team \u00b7 /letter to open', `${RULE} Views check \u2500`, `${POINTER} Try "refactor <filepath>"`, RULE, '  H5.5 M \u2022 100%', '  \u23f5\u23f5 auto mode on (shift+tab to cycle)'];
};
// The time the box has rested at each look, one look every 500 ms.
const looks = screens => { const watch = createBoxWatch(); return screens.map((rows, at) => watch.see(readClaudeScreen(rows), at * 500)); };

test('the box is ready when it rests, whatever is drawn elsewhere', () => {
  assert.deepEqual(looks([0, 1, 2, 3].map(tick => welcome(tick))), [0, 500, 1000, BOX_STABLE_MS]);
  // The welcome area is still being laid out: the box moves down and the time starts again.
  assert.deepEqual(looks([welcome(0, 3), welcome(1, 5), welcome(2, 8), welcome(3, 8)]), [0, 0, 0, 500]);
  const asked = [0, 1, 2, 3, 4].map(tick => [...welcome(tick).slice(0, 8), ...trust(false).slice(1)]);
  assert.ok(asked.every(rows => readClaudeScreen(rows).kind === 'trust'));
  assert.deepEqual(looks(asked), [-1, -1, -1, -1, -1], 'a question is never ready');
});

test('text of the person in the box is not ready for a prompt; a placeholder is', async () => {
  const read = async prompt => {
    const screen = createScreen(() => {}, 80, 8);
    await screen.write(`${RULE}\r\n${prompt}\r\n${RULE}\r\n  ? for shortcuts`);
    return readClaudeScreen(screen.rows(), screen.solid()).kind;
  };
  const cursor = text => `\x1b[7m${text}\x1b[27m`;
  const dim = text => `\x1b[2m${text}\x1b[22m`;
  const grey = text => `\x1b[38;5;244m${text}\x1b[39m`;
  assert.equal(await read(`${POINTER} ${cursor('T')}${dim('ry "refactor <filepath>"')}`), 'input');
  assert.equal(await read(`${POINTER} Try "refactor <filepath>"`), 'input', 'the suggestion, however it is drawn');
  assert.equal(await read(`${POINTER} ${cursor('P')}${dim('ress up to edit queued messages')}`), 'input');
  assert.equal(await read(`${POINTER} ${grey('Ask anything')}`), 'input');
  assert.equal(await read(`${POINTER} ${cursor(' ')}`), 'input');
  assert.equal(await read(`${POINTER} fix the build${cursor(' ')}`), 'typed');
  assert.equal(await read(`${POINTER} y${cursor(' ')}`), 'typed');
});

test('the check says what it waits for when the screen changes, and keeps the screen of a long wait', async () => {
  const screens = [[' Loading 1'], welcome(0, 3), welcome(1, 5), welcome(2, 8), welcome(3, 8), welcome(4, 8), welcome(5, 8)];
  const said = [];
  const kept = [];
  let at = -1;
  await reachInputBox({ read: () => screens[Math.min(Math.max(at, 0), screens.length - 1)], send() {}, stableMs: 1500, log: text => said.push(text), keep: (label, text) => kept.push([label, text]),
    pause: async () => { at += 1; }, now: () => Math.max(at, 0) * 500, slowMs: 1000, rounds: 20 });
  assert.deepEqual(said, ['waiting for the input box: the screen is other', 'waiting for the input box: the screen is input, the box not at rest yet', 'waiting for the input box: the screen is input, the box at rest']);
  assert.deepEqual(kept.map(([label]) => label), ['still waiting after 1.5 s: input, the box not at rest yet', 'ready after 3.0 s']);
  assert.match(kept[0][1], /-- rows that just changed --\n1: /);
});

test('a box in its bash mode is the person\'s, a menu is a question, and words higher up in the conversation are neither', () => {
  assert.equal(readClaudeScreen([RULE, '! ', RULE, '  ! for bash mode']).kind, 'typed');
  assert.equal(readClaudeScreen([' Settings', `   Theme  dark`, ' Esc to close']).kind, 'question');
  const unknown = ['do you want to know? press enter to continue', ...Array.from({ length: 8 }, (row, at) => `line ${at}`), 'an input of another shape_'];
  assert.equal(readClaudeScreen(unknown).kind, 'other');
});
