'use strict';
// Reading Claude's screen (lib/claude-screen.js) as it is drawn in a terminal, and how the real check gets to the input box. The question about the folder
// is the one a real run showed (2026-12-23): its pointer, on "No, exit", looks like the input box's prompt.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readClaudeScreen } = require('../lib/claude-screen');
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
const reach = claude => reachInputBox({ read: claude.read, send: claude.send, quiet: () => true, pause: async () => {}, rounds: 40 });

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

test('the check says what it waits for when the screen changes, and keeps the screen of a long wait', async () => {
  const screens = [[' Loading 1'], [' Loading 2'], [' Loading 3'], READY];
  const said = [];
  const kept = [];
  let at = -1;
  await reachInputBox({ read: () => screens[Math.min(Math.max(at, 0), 3)], send() {}, quiet: () => at >= 3, log: text => said.push(text), keep: (label, text) => kept.push([label, text]),
    pause: async () => { at += 1; }, now: () => Math.max(at, 0) * 15_000, rounds: 20 });
  assert.deepEqual(said, ['waiting for the input box: the screen is other, still drawing', 'waiting for the input box: the screen is input, quiet']);
  assert.deepEqual(kept.map(([label]) => label), ['still waiting after 30.0 s: other, still drawing', 'ready after 45.0 s']);
  assert.match(kept[0][1], /Loading 3\n-- rows that just changed --\n0:  Loading 3/);
});
