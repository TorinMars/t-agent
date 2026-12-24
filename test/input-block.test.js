// The rules of the input row over the prompt (scripts/h5-shell/input-block.mjs; "The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md):
// which row a session gets (every combination of its inputs), what is drawn, whose input the prompt mark shows, what a tap on it does with the focus and the two
// keyboards of a touch screen, the clamp, the mouse handle's right inset, the one-row size, a tap on the terminal's own prompt row, the held mic and its choice
// bubbles, the return after Claude's question, the shortcuts, the prompt row finder and the placement on it.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'input-block.mjs')).href);
// A terminal area of 1000 x 600 at (300, 100) in page coordinates; the handle's touch box is 44 x 56.
const AREA = { left: 300, top: 100, right: 1300, bottom: 700 };
const handleAt = (side, bottomFromArea) => {
  const bottom = AREA.bottom - bottomFromArea;
  const left = side === 'right' ? AREA.right - 44 : AREA.left;
  return { left, right: left + 44, top: bottom - 56, bottom };
};

test('a terminal session gets the row on a phone and on a computer: over the prompt for Claude, docked for any other terminal', async () => {
  const { inputRowKind } = await load();
  assert.equal(inputRowKind({ shown: true, agent: 'claude' }), 'prompt');
  assert.equal(inputRowKind({ shown: true, agent: null }), 'dock', 'a plain shell');
  assert.equal(inputRowKind({ shown: true, agent: 'codex' }), 'dock', 'a terminal without Claude\'s prompt row');
  assert.equal(inputRowKind({ shown: false, agent: 'claude' }), null, 'nothing is shown');
  assert.equal(inputRowKind({ shown: true, agent: 'claude', chat: true }), null, 'a chat keeps its composer');
  assert.equal(inputRowKind({ shown: true, agent: 'claude', enabled: false }), null, 'the switch is off: the classic bar');
  assert.equal(inputRowKind({ shown: true, agent: null, enabled: false }), null);
  assert.equal(inputRowKind(), null);
});

test('what is drawn: our row, the folded mark, nothing for a question or before a prompt row was seen, the docked row', async () => {
  const { rowMode } = await load();
  assert.equal(rowMode({ kind: null }), null);
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: true }), 'open');
  assert.equal(rowMode({ kind: 'prompt', open: false, placed: true }), 'collapsed');
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: false }), 'none', 'no prompt row seen yet');
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: true, question: true }), 'none', 'Claude asks');
  assert.equal(rowMode({ kind: 'prompt', open: false, placed: true, question: true }), 'none');
  assert.equal(rowMode({ kind: 'dock', open: false, placed: false, question: true }), 'dock', 'a docked row is always there');
  assert.equal(rowMode({ kind: 'prompt' }), 'none', 'a new page: open, not placed yet');
});

test('whose input the prompt mark shows', async () => {
  const { rowOwner } = await load();
  assert.equal(rowOwner({ mode: 'open' }), 'ours');
  assert.equal(rowOwner({ mode: 'collapsed', focused: true }), 'terminal');
  assert.equal(rowOwner({ mode: 'dock', focused: true }), 'ours');
  assert.equal(rowOwner({ mode: 'dock', focused: false }), 'idle');
  assert.equal(rowOwner({ mode: 'none' }), null);
  assert.equal(rowOwner(), null);
});

test('a tap on the prompt mark hands the row over; a keyboard that is up is swapped, none comes by itself', async () => {
  const { promptTap } = await load();
  // A computer: the focus always follows.
  assert.deepEqual(promptTap({ mode: 'open' }), { open: false, focus: 'terminal', keyboard: null });
  assert.deepEqual(promptTap({ mode: 'collapsed' }), { open: true, focus: 'field', keyboard: null });
  // A touch screen with no keyboard up: only whose row it is changes.
  assert.deepEqual(promptTap({ mode: 'open', touch: true }), { open: false, focus: null, keyboard: null });
  assert.deepEqual(promptTap({ mode: 'collapsed', touch: true }), { open: true, focus: null, keyboard: null });
  // The system keyboard is up for our row: the terminal's own keyboard takes its place.
  assert.deepEqual(promptTap({ mode: 'open', touch: true, keyboard: 'system', focused: true }), { open: false, focus: null, keyboard: 'terminal' });
  assert.deepEqual(promptTap({ mode: 'open', touch: true, focused: true }), { open: false, focus: null, keyboard: 'terminal' }, 'the field has the focus: its keyboard is coming');
  // The terminal's keyboard is up: the system keyboard takes its place.
  assert.deepEqual(promptTap({ mode: 'collapsed', touch: true, keyboard: 'terminal' }), { open: true, focus: 'field', keyboard: 'system' });
  // The terminal's keyboard up over our open row (shown from the floating window): folding keeps it.
  assert.deepEqual(promptTap({ mode: 'open', touch: true, keyboard: 'terminal' }), { open: false, focus: null, keyboard: 'terminal' });
  // A docked row is never folded: the tap moves the focus between the field and the terminal.
  assert.deepEqual(promptTap({ mode: 'dock', focused: true }), { open: true, focus: 'terminal', keyboard: null });
  assert.deepEqual(promptTap({ mode: 'dock', focused: false }), { open: true, focus: 'field', keyboard: null });
  assert.deepEqual(promptTap({ mode: 'dock', touch: true, focused: true }), { open: true, focus: 'terminal', keyboard: 'terminal' });
  assert.deepEqual(promptTap({ mode: 'dock', touch: true, focused: false }), { open: true, focus: 'field', keyboard: 'system' });
  assert.deepEqual(promptTap({ mode: 'none', touch: true, keyboard: 'terminal' }), { open: true, focus: null, keyboard: 'terminal' }, 'nothing is drawn: nothing changes');
});

test('a tap on the terminal\'s own prompt row: the row and one row of slack above and below', async () => {
  const { onPromptRow } = await load();
  // The screen's bottom edge at y 700, rows of 15px, two rows under the prompt row: the prompt row is 655..670.
  const at = { bottom: 700, row: 2, cell: 15 };
  assert.equal(onPromptRow(660, at), true);
  assert.equal(onPromptRow(641, at), true, 'the row above');
  assert.equal(onPromptRow(684, at), true, 'the row below');
  assert.equal(onPromptRow(639, at), false);
  assert.equal(onPromptRow(686, at), false);
  assert.equal(onPromptRow(660, { ...at, slack: 0 }), true);
  assert.equal(onPromptRow(654, { ...at, slack: 0 }), false);
  assert.equal(onPromptRow(660, { ...at, row: null }), false, 'no prompt row known');
  assert.equal(onPromptRow(660, { ...at, cell: 0 }), false);
  assert.equal(onPromptRow(NaN, at), false);
});

test('the clamp keeps the bottom edge in the area and the top of a tall box inside it', async () => {
  const { clampBottom } = await load();
  assert.equal(clampBottom(96, 56, AREA), 96);
  assert.equal(clampBottom(-20, 56, AREA), 0, 'not below the bottom');
  assert.equal(clampBottom(900, 56, AREA), 544, 'the top of a 56px box stays at the top of the 600px area');
  assert.equal(clampBottom(300, 200, AREA), 300);
  assert.equal(clampBottom(500, 200, AREA), 400, 'a tall box (200px) stops lower');
  assert.equal(clampBottom(100, 700, AREA), 0, 'a box taller than the area sits at the bottom');
  // A short window: only the shown value is clamped, the stored one is the caller's and unchanged.
  const short = { ...AREA, bottom: 100 + 300 };
  assert.equal(clampBottom(400, 56, short), 244);
  assert.equal(clampBottom(400, 56, AREA), 400, 'a taller window shows the wanted distance again');
  assert.equal(clampBottom(NaN, 56, AREA), 0);
});

test('the handle on the right gives the box a 56px inset only while the vertical ranges overlap by at least 1px', async () => {
  const { rightInset, handleOnRight, overlap } = await load();
  const handle = handleAt('right', 40); // its box is 40..96 above the area's bottom
  assert.equal(handleOnRight(AREA, handle), true);
  assert.equal(handleOnRight(AREA, handleAt('left', 40)), false);
  assert.equal(handleOnRight(AREA, null), false);
  // The default box (96..152) touches it at 96: no overlap.
  assert.equal(rightInset({ area: AREA, handle, bottom: 96, height: 56 }), 0);
  assert.equal(rightInset({ area: AREA, handle, bottom: 95, height: 56 }), 56, '1px of overlap');
  assert.equal(rightInset({ area: AREA, handle, bottom: 60, height: 56 }), 56);
  assert.equal(rightInset({ area: AREA, handle, bottom: 0, height: 56 }), 56, 'the box covers the handle\'s lower part');
  assert.equal(rightInset({ area: AREA, handle, bottom: 0, height: 40 }), 0, 'a box of 40px under 40px: none');
  assert.equal(rightInset({ area: AREA, handle, bottom: 0, height: 41 }), 56);
  assert.equal(rightInset({ area: AREA, handle, bottom: 200, height: 56 }), 0, 'a box far above');
  assert.equal(rightInset({ area: AREA, handle, bottom: 60, height: 200 }), 56, 'a tall box that grows over the handle');
  assert.equal(rightInset({ area: AREA, handle: null, bottom: 60, height: 56 }), 0, 'no handle');
  assert.equal(rightInset({ area: AREA, handle: handleAt('left', 40), bottom: 60, height: 56 }), 0, 'a handle on the left needs no inset on the right');
  assert.equal(overlap(0, 10, 10, 20), 0);
  assert.equal(overlap(0, 11, 10, 20), 1);
});

test('the shortcut is Ctrl+; and nothing else', async () => {
  const { isOpenShortcut, SHORTCUT_LABEL } = await load();
  assert.equal(SHORTCUT_LABEL, 'Ctrl+;');
  const key = (extra = {}) => ({ key: ';', code: 'Semicolon', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, ...extra });
  assert.equal(isOpenShortcut(key()), true);
  assert.equal(isOpenShortcut(key({ key: ';', code: 'KeyQ' })), true, 'the character counts on any layout');
  assert.equal(isOpenShortcut(key({ key: 'ö', code: 'Semicolon' })), true, 'and so does the physical key');
  for (const change of [{ ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { key: 'a', code: 'KeyA' }]) assert.equal(isOpenShortcut(key(change)), false, JSON.stringify(change));
  assert.equal(isOpenShortcut(null), false);
});

test('the browser request card keeps clear of the open row: at the bottom, under a row with a tall footer below it, above it, or on top in a window too short for both', async () => {
  const { requestPlace, REQUEST_GAP } = await load();
  assert.equal(REQUEST_GAP, 8);
  // No open row (folded, docked, the classic bar): the card keeps 8px from the bottom and is not on top.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 150, box: null }), { bottom: 8, over: false });
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 0, box: { bottom: 96, top: 152 } }), { bottom: 8, over: false }, 'a card not measured yet changes nothing');
  // The box at its default place (96px, 56px high): the card is above it, 8px clear.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 150, box: { bottom: 96, top: 152 } }), { bottom: 160, over: false });
  // The box grown by a draft: the card follows its top.
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 150, box: { bottom: 96, top: 300 } }), { bottom: 308, over: false });
  // The box dragged up so that the card fits under it with 8px on both sides (166px): the card stays at the bottom; one px less room puts it above.
  assert.deepEqual(requestPlace({ areaHeight: 800, cardHeight: 150, box: { bottom: 166, top: 222 } }), { bottom: 8, over: false });
  assert.deepEqual(requestPlace({ areaHeight: 800, cardHeight: 150, box: { bottom: 165, top: 221 } }), { bottom: 229, over: false });
  // Above fits exactly (top + 8 + card + 8 = area): still above.
  assert.deepEqual(requestPlace({ areaHeight: 380, cardHeight: 150, box: { bottom: 96, top: 214 } }), { bottom: 222, over: false });
  // A window too short for both: the card goes as high as the area allows and is the layer on top.
  assert.deepEqual(requestPlace({ areaHeight: 282, cardHeight: 150, box: { bottom: 96, top: 152 } }), { bottom: 124, over: true });
  // Not even the card fits in the area: it stays 8px from the bottom, on top.
  assert.deepEqual(requestPlace({ areaHeight: 120, cardHeight: 150, box: { bottom: 0, top: 56 } }), { bottom: 8, over: true });
});

test('the row is exactly one terminal row', async () => {
  const { boxSize, BLOCK, clampBottom } = await load();
  assert.deepEqual(boxSize(15), { height: 15, measured: true });
  assert.deepEqual(boxSize(18), { height: 18, measured: true });
  assert.deepEqual(boxSize(15.5), { height: 15.5, measured: true }, 'a fractional cell height is kept');
  // Not measured (hidden terminal, no number): one row of the fallback height.
  for (const bad of [0, -1, NaN, Infinity, undefined, null, '15', {}]) assert.deepEqual(boxSize(bad), { height: BLOCK.ROW_FALLBACK, measured: false }, `fallback for ${String(bad)}`);
  // A draft of several lines adds a row per line, upward: the bottom edge stays and only the top reaches further, kept inside the area.
  const row = boxSize(15).height;
  assert.equal(clampBottom(590, row, AREA), 600 - row, 'one row reaches the very top');
  assert.equal(clampBottom(590, 3 * row, AREA), 600 - 3 * row, 'three rows stop lower');
});

test('the request card and the right inset follow the height of the line', async () => {
  const { requestPlace, rightInset, REQUEST_GAP } = await load();
  const h = 15;
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 100, box: { bottom: 96, top: 96 + h } }), { bottom: 96 + h + REQUEST_GAP, over: false });
  assert.deepEqual(requestPlace({ areaHeight: 600, cardHeight: 100, box: { bottom: 130, top: 130 + h } }), { bottom: REQUEST_GAP, over: false });
  const handle = handleAt('right', 96);
  assert.equal(rightInset({ area: AREA, handle, bottom: 96, height: h }), 56);
  assert.equal(rightInset({ area: AREA, handle, bottom: 96 + 56 + 10, height: h }), 0);
  assert.equal(rightInset({ area: AREA, handle, bottom: 96 + 56 - 1, height: h }), 56, 'one shared pixel is enough');
  assert.equal(rightInset({ area: AREA, handle, bottom: 96 + 56 - 0.5, height: h }), 0, 'half a pixel is not');
});

test("the voice shortcut is Ctrl+' and nothing else", async () => {
  const { isVoiceShortcut, VOICE_SHORTCUT_LABEL } = await load();
  assert.equal(VOICE_SHORTCUT_LABEL, "Ctrl+'");
  const key = (extra = {}) => ({ key: "'", code: 'Quote', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, ...extra });
  assert.equal(isVoiceShortcut(key()), true);
  assert.equal(isVoiceShortcut(key({ code: 'KeyQ' })), true, 'the character counts on any layout');
  assert.equal(isVoiceShortcut(key({ key: 'ä' })), true, 'and so does the physical key');
  for (const change of [{ ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { key: ';', code: 'Semicolon' }]) assert.equal(isVoiceShortcut(key(change)), false, JSON.stringify(change));
  assert.equal(isVoiceShortcut(null), false);
});

test('the held mic: a release more than 32px from the icon sends nothing, a short press with nothing heard records nothing', async () => {
  const { micFar, micShort, clockText } = await load();
  const icon = { left: 100, top: 50, right: 124, bottom: 65 };
  assert.equal(micFar({ x: 112, y: 57 }, icon), false, 'on it');
  assert.equal(micFar({ x: 124 + 32, y: 57 }, icon), false, '32px is still on');
  assert.equal(micFar({ x: 124 + 33, y: 57 }, icon), true);
  assert.equal(micFar({ x: 100 - 33, y: 57 }, icon), true);
  assert.equal(micFar({ x: 112, y: 50 - 33 }, icon), true);
  assert.equal(micFar({ x: 124 + 24, y: 65 + 24 }, icon), true, 'the straight distance counts: 33.9px');
  assert.equal(micShort(299, false), true);
  assert.equal(micShort(300, false), false);
  assert.equal(micShort(100, true), false, 'something was recognised');
  assert.equal(clockText(0), '0:00');
  assert.equal(clockText(7400), '0:07');
  assert.equal(clockText(65000), '1:05');
});

test('the choice bubbles of the held mic: which there are and which a plain release does', async () => {
  const { voiceTranslation, voiceBubbles, plainRelease } = await load();
  assert.equal(voiceTranslation(null), null);
  assert.deepEqual(voiceTranslation({ enabled: true, hasApiKey: true }), { translate: true, review: false });
  assert.deepEqual(voiceTranslation({ enabled: false, hasApiKey: true, review_before_send: true }), { translate: false, review: true });
  assert.equal(voiceTranslation({ enabled: true, hasApiKey: false }).translate, false);
  assert.equal(voiceTranslation({ enabled: false, shared_from: 'K01' }).translate, true, 'a linked engine translates');
  const seen = translation => voiceBubbles(translation).map(b => `${b.id}:${b.label}${b.default ? '*' : ''}`);
  assert.deepEqual(seen({ translate: true, review: false }), ['translate-box:To input box', 'translate-send:Send*', 'spoken-box:To input box', 'spoken-send:Send']);
  assert.deepEqual(seen({ translate: true, review: true }), ['translate-box:To input box*', 'translate-send:Send', 'spoken-box:To input box', 'spoken-send:Send']);
  assert.deepEqual(seen({ translate: false, review: true }), ['spoken-box:To input box', 'spoken-send:Send*']);
  assert.deepEqual(voiceBubbles(null), [], 'not known: no bubbles');
  assert.equal(plainRelease(null), 'default');
  assert.equal(plainRelease({ translate: true, review: true }), 'default');
  assert.equal(plainRelease({ translate: false }), 'spoken-send');
});

test('where the held pointer is: a bubble under it or near it, the mic, or far', async () => {
  const { voicePoint } = await load();
  const mic = { left: 200, top: 100, right: 224, bottom: 116 };
  const bubbles = [{ id: 'a', left: 80, top: 30, right: 150, bottom: 58 }, { id: 'b', left: 154, top: 62, right: 224, bottom: 90 }];
  const at = (x, y, list = bubbles) => voicePoint({ x, y }, mic, list);
  assert.equal(at(100, 40), 'a');
  assert.equal(at(70, 40), 'a', 'within 12px');
  assert.equal(at(67, 40), 'far', '13px, and far from the mic');
  assert.equal(at(210, 108), 'mic');
  assert.equal(at(210, 96), 'mic', 'nearer the mic than a bubble');
  assert.equal(at(210, 92), 'b', 'nearer a bubble than on the mic');
  assert.equal(at(256, 108), 'mic', '32px from the mic');
  assert.equal(at(257, 108), 'far');
  assert.equal(at(100, 40, []), 'far', 'no bubbles shown');
});

test('the bubbles are placed above the line at the mic, inside the terminal area', async () => {
  const { bubblePlace } = await load();
  const area = { left: 0, top: 0, right: 800, bottom: 600 };
  const mic = { left: 770, top: 500, right: 794, bottom: 516 };
  const size = { area, width: 200, height: 72 };
  assert.deepEqual(bubblePlace({ mic, ...size }), { left: 594, top: 422 });
  assert.deepEqual(bubblePlace({ mic, top: 468, ...size }), { left: 594, top: 390 }, 'a draft of several lines is not covered');
  assert.deepEqual(bubblePlace({ mic: { left: 770, top: 20, right: 794, bottom: 36 }, ...size }), { left: 594, top: 42 }, 'no room above: below the mic');
  assert.equal(bubblePlace({ mic: { left: 90, top: 500, right: 114, bottom: 516 }, ...size }).left, 4, 'kept inside on the left');
  assert.equal(bubblePlace({ mic: { left: 790, top: 500, right: 814, bottom: 516 }, ...size }).left, 596, 'and on the right');
});

test('a line the question folded comes back only when nothing else happened', async () => {
  const { reopenAfterQuestion } = await load();
  const base = { folded: { session: 'a' }, touched: false, session: 'a', on: true, question: '', focusInside: true };
  assert.deepEqual(reopenAfterQuestion(base), { open: true, focus: true });
  assert.deepEqual(reopenAfterQuestion({ ...base, focusInside: false }), { open: true, focus: false }, 'the focus stays where it is');
  for (const change of [{ folded: null }, { touched: true }, { session: 'b' }, { on: false }, { question: 'accept' }]) {
    assert.deepEqual(reopenAfterQuestion({ ...base, ...change }), { open: false, focus: false }, JSON.stringify(change));
  }
});

// ── Following Claude's prompt row: the finder and the placement ──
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

test('the prompt row is found under the rule, with any number of agents under it', async () => {
  const { findPromptRow } = await load();
  for (const agents of [0, 1, 6]) {
    const rows = [...transcript, ...footer({ agents })];
    assert.equal(findPromptRow(rows), transcript.length + 1, `${agents} agents`);
  }
});

test('a labelled rule, typed and wrapped text, a narrow terminal, wide characters and shell mode are all found', async () => {
  const { findPromptRow } = await load();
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
  for (const [name, rows] of Object.entries(cases)) assert.equal(findPromptRow([...transcript, ...rows]), transcript.length + 1, name);
});

test('no prompt row without a footer', async () => {
  const { findPromptRow } = await load();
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
  for (const [name, rows] of Object.entries(cases)) assert.equal(promptAt(findPromptRow, rows), null, name);
});

test('the lowest prompt that fits wins, and only the bottom of the screen is looked at', async () => {
  const { findPromptRow, PROMPT_SCAN_ROWS } = await load();
  const rows = [...footer({ prompt: ['\u276f\u00a0old'] }), ...transcript, ...footer({ prompt: ['\u276f\u00a0new'] })];
  assert.equal(promptAt(findPromptRow, rows), '\u276f\u00a0new');
  assert.equal(findPromptRow([...footer(), ...Array.from({ length: PROMPT_SCAN_ROWS }, () => 'x')]), null);
});

test('the row is placed on the prompt row and keeps its last place while the row is unknown', async () => {
  const { followWanted } = await load();
  assert.equal(followWanted({ row: 4, cell: 17, gap: 3 }), 71);
  assert.equal(followWanted({ row: 0, cell: 17, gap: 3, last: 200 }), 3);
  assert.equal(followWanted({ row: 4, cell: 17, gap: 203 }), 271, 'the terminal moved up for a keyboard: the row goes with it');
  assert.equal(followWanted({ row: null, cell: 17, gap: 3, last: 71 }), 71, 'unknown: where it was drawn last');
  assert.equal(followWanted({ row: null, cell: 17, gap: 3 }), null, 'never known: no place');
  assert.equal(followWanted({ row: 4, cell: 0, gap: 3 }), null, 'no cell height');
  assert.equal(followWanted({ row: 4, cell: 17, gap: NaN, last: 9 }), 9, 'no drawn screen');
  assert.equal(followWanted(), null);
});
