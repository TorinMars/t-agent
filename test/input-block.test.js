// The rules of the input row over the prompt (scripts/h5-shell/input-block.mjs; "The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md):
// which row a session gets (every combination of its inputs), what is drawn, whose input the prompt mark shows, what a tap on it does with the focus and the two
// keyboards of a touch screen, the clamp, the mouse handle's right inset, the one-row size, a tap on the terminal's own prompt row, the recording
// clock, the return after Claude's question, the shortcuts, the prompt row finder and the placement on it.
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

test('a terminal session gets the row on a phone and on a computer: over the prompt, a shell as Claude', async () => {
  const { inputRowKind } = await load();
  assert.equal(inputRowKind({ shown: true }), 'prompt', 'every terminal: its input line, Claude\'s or a shell\'s');
  assert.equal(inputRowKind({ shown: false }), null, 'nothing is shown');
  assert.equal(inputRowKind({ shown: true, chat: true }), 'chat', 'a Claude chat: the same row under the conversation');
  assert.equal(inputRowKind({ shown: true, chat: true, enabled: false }), null, 'the switch is off: the classic composer');
  assert.equal(inputRowKind({ shown: true, enabled: false }), null, 'the switch is off: the classic bar');
  assert.equal(inputRowKind({ shown: true, enabled: false }), null);
  assert.equal(inputRowKind(), null);
});

test('what is drawn: our row, the folded mark, nothing for a question or before a prompt row was seen', async () => {
  const { rowMode } = await load();
  assert.equal(rowMode({ kind: null }), null);
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: true }), 'open');
  assert.equal(rowMode({ kind: 'prompt', open: false, placed: true }), 'collapsed');
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: false }), 'none', 'no prompt row seen yet');
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: true, question: true }), 'none', 'Claude asks');
  assert.equal(rowMode({ kind: 'prompt', open: false, placed: true, question: true }), 'none');
  assert.equal(rowMode({ kind: 'prompt' }), 'none', 'a new page: open, not placed yet');
  assert.equal(rowMode({ kind: 'prompt', open: true, placed: true, away: true }), 'none', 'another screen is in the prompt\'s place');
  assert.equal(rowMode({ kind: 'prompt', open: false, placed: true, away: true }), 'none', 'no folded mark either');
  assert.equal(rowMode({ kind: 'chat', open: false, placed: false, question: true }), 'chat', 'a chat\'s row is always there, never folded, also while a request waits');
});

test('a terminal\'s row lies over the terminal, a chat\'s does not', async () => {
  const { rowOverTerminal } = await load();
  assert.deepEqual(['open', 'collapsed', 'none', 'chat', null].map(mode => rowOverTerminal(mode)), [true, true, true, false, false]);
});

test('whose input the button on the mark hands over', async () => {
  const { rowOwner } = await load();
  assert.equal(rowOwner({ mode: 'open' }), 'ours');
  assert.equal(rowOwner({ mode: 'collapsed' }), 'terminal');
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
  assert.deepEqual(promptTap({ mode: 'none', touch: true, keyboard: 'terminal' }), { open: true, focus: null, keyboard: 'terminal' }, 'nothing is drawn: nothing changes');
});

test('the tap band of an input line: 44px centred on it, ended by what lies below', async () => {
  const { tapBand } = await load();
  assert.deepEqual(tapBand({ top: 100, bottom: 116 }), { top: 86, bottom: 130 });
  assert.deepEqual(tapBand({ top: 100, bottom: 116, limit: 116 }), { top: 72, bottom: 116 }, 'it grows upward instead');
  assert.deepEqual(tapBand({ top: 100, bottom: 160 }), { top: 100, bottom: 160 }, 'a taller box is its own band');
  assert.equal(tapBand({ top: 100, bottom: 100 }), null, 'a line that is not drawn has none');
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
  assert.equal(onPromptRow(654, { ...at, slack: 0 }), true, 'never less than the 44px tap band');
  assert.equal(onPromptRow(639, { ...at, slack: 0 }), false);
  assert.equal(onPromptRow(626, { ...at, lines: 3 }), true, 'an input of three rows (625..670) has its row above');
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
  // No open row (folded, the classic bar): the card keeps 8px from the bottom and is not on top.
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

test('the recording clock and what the bubbles need of the Translation settings', async () => {
  const { clockText, voiceTranslation } = await load();
  assert.equal(clockText(0), '0:00');
  assert.equal(clockText(7400), '0:07');
  assert.equal(clockText(65000), '1:05');
  assert.equal(voiceTranslation(null), null);
  assert.deepEqual(voiceTranslation({ enabled: true, hasApiKey: true }), { translate: true, review: false, release: 'spoken-send' });
  assert.deepEqual(voiceTranslation({ enabled: false, hasApiKey: true, review_before_send: true }), { translate: false, review: true, release: 'spoken-send' });
  assert.equal(voiceTranslation({ enabled: true, hasApiKey: false }).translate, false);
  assert.equal(voiceTranslation({ enabled: false, shared_from: 'K01' }).translate, true, 'a linked engine translates');
  const releases = [['send_translated', 'translate-send', 'spoken-send'], ['send_spoken', 'spoken-send', 'spoken-send'], ['box_translated', 'translate-box', 'spoken-box'], ['box_spoken', 'spoken-box', 'spoken-box']];
  for (const [stored, on, off] of releases) {
    assert.equal(voiceTranslation({ enabled: true, hasApiKey: true, voice_release: stored }).release, on);
    assert.equal(voiceTranslation({ enabled: false, voice_release: stored }).release, off, 'without a translator: the as-spoken form');
  }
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

// ── Following Claude's prompt row: the placement (finding the row: test/terminal-input-line.test.js) ──
test('the row is placed on the prompt row and keeps its last place while the row is unknown', async () => {
  const { followWanted } = await load();
  assert.equal(followWanted({ row: 4, cell: 17, gap: 3 }), 71);
  assert.equal(followWanted({ row: 4, cell: 17, gap: 3, drawn: 70.5 }), 70.5, 'the drawn row wins over rows times cell');
  assert.equal(followWanted({ row: null, cell: 17, gap: 3, drawn: 70.5, last: 9 }), 9, 'no prompt row: a drawn box is nothing');
  assert.equal(followWanted({ row: 0, cell: 17, gap: 3, last: 200 }), 3);
  assert.equal(followWanted({ row: 4, cell: 17, gap: 203 }), 271, 'the terminal moved up for a keyboard: the row goes with it');
  assert.equal(followWanted({ row: null, cell: 17, gap: 3, last: 71 }), 71, 'unknown: where it was drawn last');
  assert.equal(followWanted({ row: null, cell: 17, gap: 3 }), null, 'never known: no place');
  assert.equal(followWanted({ row: 4, cell: 0, gap: 3 }), null, 'no cell height');
  assert.equal(followWanted({ row: 4, cell: 17, gap: NaN, last: 9 }), 9, 'no drawn screen');
  assert.equal(followWanted(), null);
});

// Timers by hand: `run(ms)` lets the time pass.
function clock() {
  let now = 0;
  let next = 0;
  const waiting = new Map();
  return {
    setTimeout: (fn, ms) => { waiting.set(++next, { at: now + ms, fn }); return next; },
    clearTimeout: id => { waiting.delete(id); },
    run(ms) {
      now += ms;
      for (const [id, item] of [...waiting]) if (item.at <= now) { waiting.delete(id); item.fn(); }
    },
  };
}

test('the prompt is gone only after a settle time without it at the live bottom, and is back at once', async () => {
  const { createAwayGate, PROMPT_SETTLE_MS } = await load();
  assert.ok(PROMPT_SETTLE_MS >= 150 && PROMPT_SETTLE_MS <= 250);
  const timers = clock();
  const heard = [];
  const gate = createAwayGate({ onChange: away => heard.push(away), timers });
  gate.see(false);
  gate.see(true);
  timers.run(16);
  gate.see(false); // one frame without it
  timers.run(1000);
  assert.deepEqual(heard, [], 'a frame in between hides nothing');
  gate.see(true);
  timers.run(PROMPT_SETTLE_MS - 1);
  gate.see(true); // a second redraw without it does not restart the wait
  assert.deepEqual(heard, []);
  timers.run(1);
  assert.deepEqual(heard, [true]);
  gate.see(null); // scrolled back into the history: no news
  timers.run(1000);
  assert.deepEqual(heard, [true], 'still away');
  gate.see(false);
  assert.deepEqual(heard, [true, false], 'back at once');
  gate.see(null);
  timers.run(1000);
  assert.deepEqual(heard, [true, false], 'scrolled back with the prompt: the row stays');
  gate.see(true);
  gate.reset(); // another session is shown
  timers.run(1000);
  assert.deepEqual(heard, [true, false], 'the wait ends with its session');
});

test('without the row a touch screen keeps the terminal\'s keyboard: in a shell always, in Claude only after a prompt was seen', async () => {
  const { keysWhenAway } = await load();
  assert.equal(keysWhenAway({ away: false, had: true, agent: null }), false);
  assert.equal(keysWhenAway({ away: true, had: false, agent: null }), true, 'a shell whose prompt is never recognised');
  assert.equal(keysWhenAway({ away: true, had: false, agent: 'claude' }), false, 'a Claude session that is starting');
  assert.equal(keysWhenAway({ away: true, had: true, agent: 'claude' }), true);
  assert.equal(keysWhenAway(), false);
});

test('the row is folded and opened per kind of terminal, and a shell starts folded on a computer', async () => {
  const { foldKind, startsOpen, rowTakesFocus, ASK_DELAY_MS } = await load('input-block.mjs');
  assert.equal(foldKind('claude'), 'claude');
  assert.equal(foldKind(null), 'other');
  assert.equal(foldKind('codex'), 'other', 'every terminal that is not Claude\'s');
  assert.equal(startsOpen({ agent: 'claude', pointer: true }), true);
  assert.equal(startsOpen({ agent: 'claude', pointer: false }), true);
  assert.equal(startsOpen({ agent: null, pointer: true }), false, 'a shell on a computer keeps its own keys');
  assert.equal(startsOpen({ agent: null, pointer: false }), true, 'on a touch screen it starts open');
  assert.equal(rowTakesFocus({ pointer: true, inBar: true }), true);
  assert.equal(rowTakesFocus({ pointer: true, inBar: false }), false, 'the focus is elsewhere');
  assert.equal(rowTakesFocus({ pointer: true, inBar: true, how: { focus: false } }), false);
  assert.equal(rowTakesFocus({ pointer: false, inBar: true }), false, 'no keyboard comes by itself on a touch screen');
  assert.equal(rowTakesFocus({ pointer: false, how: { focus: true } }), true, 'asked for');
  assert.equal(ASK_DELAY_MS, 1000);
});
