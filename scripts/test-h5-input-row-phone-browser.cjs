// The input row over the prompt on a phone (Terminal.jsx, InputLine.jsx, scripts/h5-shell/input-block.mjs, h5.js `rowKeyboard`; "The input row over the
// prompt" in docs/design/page-terminal-and-bottom-bar.md) in real headless Chromium with a touch screen at 390 and 320px, in English and in Chinese
// (scripts/h5-input-row-kit.cjs; the computer is scripts/test-h5-input-block-browser.cjs). The system keyboard is a stub of the visual viewport.
// A Claude terminal has no key row and no tools row: our row lies on Claude's prompt row, one terminal row high, with the green mark, the hint and the mic,
// and no keyboard comes by itself; a tap on the row gives the field the focus (the system keyboard); the send arrow sends; a long draft
// grows upward to four rows; a tap on the mark folds it (the red hollow mark, the caption "Terminal's input" for a moment) and a tap again brings it back
// with the draft; a keyboard that is up is swapped in place: the terminal's own keyboard floats over the terminal, which is moved and not resized, at its
// own height, so the row stands directly above whichever keyboard is up; the keys of its top row and its Hide key; a tap on the terminal's own prompt row shows and hides the terminal's keyboard; Claude's question
// hides the row; with the handle hidden or its fan off the row has a plus for the floating window of keys and tools; a pull up on the row opens Recent sessions, a swipe
// to the right the drawer, the send arrow held makes a new line; Return of the system keyboard sends and a text with Chinese has its Translate button; footers of different heights; a plain shell has the same row and keyboards on its own prompt, gone while a command runs or a full-screen program shows; the switch off keeps the classic
// bar with its key row and tools row. First: the mouse handle lies over the row (keyboard down and up) and under the drawer, Recent sessions, a menu and
// the saved commands list. H5_SHOT_DIR=<dir> saves screenshots (3x).
const assert = require('node:assert/strict');
const { ontoPrompt, focusIs, CLEAR, columnCovered, around, near, pageErrors, useOrigin, openPage, rect, place, sentOf, resizesOf, shot, screenOf, drawFooter, grownChecks, tapBandChecks, dialogField, drawList, onPrompt, inputIs, settle, modeIs, claudeOn, launch, promptOf, SHOTS, SHELL_PROMPT, drawShell, runCommand } = require('./h5-input-row-kit.cjs');
useOrigin('http://localhost:4598');
const GREEN = 'rgb(102, 187, 106)';
const KEYBOARD = 300; // the system keyboard's height in the stub
const oskOf = page => rect(page, '#h5-osk-float');
const keyboard = (page, height) => page.evaluate(value => window.setKeyboard(value), height);
const stateOf = page => page.evaluate(() => { const s = window.H5UI.get(); return { osk: Boolean(s.osk), keyboard: s.keyboard || null, soft: Boolean(s.softKeyboard) }; });
const oskIs = (page, on) => page.waitForFunction(value => Boolean(window.H5UI.get().osk) === value && Boolean(document.getElementById('h5-osk-float')) === value, on, { timeout: 4000 });
const rowTop = async page => (await rect(page, '#h5-row-prompt')).top;
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
// Where the mark is in every frame in which the terminal's box changes size with the system keyboard up: this observer is made after the page's own, so it
// reads what that frame paints. `watchedMark` stops it and returns the places.
const watchMark = page => page.evaluate(() => {
  window.markTops = [];
  window.markWatch = new ResizeObserver(() => { if (window.H5UI.get().softKeyboard) window.markTops.push(document.getElementById('h5-row-prompt').getBoundingClientRect().top); });
  window.markWatch.observe(document.getElementById('h5-terminal'));
});
const watchedMark = page => page.evaluate(() => { window.markWatch.disconnect(); return window.markTops; });
const asker = (page, server) => async kind => {
  server.question = kind;
  await page.evaluate(value => {
    const state = window.H5UI.get();
    const at = state.shownTarget;
    const all = state.terminalActivity || {};
    const source = all[at.sourceKey] || {};
    window.H5UI.set({ terminalActivity: { ...all, [at.sourceKey]: { ...source, [at.taskId]: { ...source[at.taskId], [at.terminalId]: value || 'done' } } } });
  }, kind);
};

// The row of terminal keys on top of the terminal's keyboard sends what the key row sends; the punctuation keys of the bottom row type their characters;
// the keys are flat, in the terminal's font.
async function terminalKeys(page, label, tag) {
  const look = await page.evaluate(() => {
    const keys = [...document.querySelectorAll('#h5-osk button')];
    const top = [...document.querySelectorAll('#h5-osk .h5-osk-keys button')];
    return {
      shadows: keys.filter(key => getComputedStyle(key).boxShadow !== 'none').length,
      top: top.map(key => key.getAttribute('aria-label') || key.textContent), topHeight: [...new Set(top.map(key => Math.round(key.getBoundingClientRect().height)))],
      topFits: top.every(key => { const b = key.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.width >= 30; }),
      bottom: [...document.querySelectorAll('#h5-osk .h5-osk-row:last-child button')].map(key => key.dataset.char || key.dataset.key || key.dataset.layer),
      font: getComputedStyle(document.querySelector('#h5-osk [data-char="q"]')).fontFamily === window.terms.at(-1).options.fontFamily,
    };
  });
  assert.equal(look.shadows, 0, `${label}: no key has a shadow`);
  assert.equal(look.top.length, 9, `${label}: nine keys in the top row (${look.top})`);
  assert.equal(look.top[1], 'Tab', `${label}: Tab is named as the key, not as a browser tab`);
  assert.deepEqual(look.topHeight, [40], `${label}: 40px high`);
  assert.ok(look.topFits, `${label}: every key of the top row is inside the screen`);
  assert.deepEqual(look.bottom, ['num', '/', 'Space', '-', '.', 'Enter'], `${label}: the bottom row`);
  assert.ok(look.font, `${label}: the letters are in the terminal's font`);
  const typedBy = async (selectors, expected, what) => {
    const from = (await sentOf(page)).length;
    for (const selector of selectors) await page.locator(`#h5-osk ${selector}`).tap();
    await page.waitForFunction(count => window.sockets.at(-1).sent.length >= count, from + expected.length);
    assert.deepEqual((await sentOf(page)).slice(from), expected, `${label}: ${what}`);
  };
  await typedBy(['.h5-osk-keys [data-key="Escape"]', '.h5-osk-keys [data-key="Tab"]'], ['\x1b', '\t'], 'Esc and Tab');
  await typedBy(['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'].map(key => `.h5-osk-keys [data-key="${key}"]`), ['\x1b[D', '\x1b[B', '\x1b[A', '\x1b[C'], 'the arrows');
  const ctrl = page.locator('#h5-osk [data-modifier="ctrl"]');
  await ctrl.tap();
  assert.equal(await ctrl.getAttribute('aria-pressed'), 'true', `${label}: Ctrl latched`);
  await shot(page, `${tag}-ctrl`);
  await typedBy(['[data-char="c"]'], ['\x03'], 'Ctrl then c');
  assert.equal(await ctrl.getAttribute('aria-pressed'), 'false', `${label}: the latch goes off`);
  await typedBy(['[data-char="/"]', '[data-char="-"]', '[data-char="."]'], ['/', '-', '.'], 'the punctuation keys');
  await page.locator('#h5-osk [data-layer="num"]').tap();
  await shot(page, `${tag}-123`);
  await page.locator('#h5-osk [data-layer="abc"]').tap();
}

async function phone(browser, width, zh) {
  const label = `${width}${zh ? ' zh' : ''}`;
  const tag = `phone-${width}${zh ? '-zh' : ''}`;
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width, height: 760 }, touch: true, storage: { ...CLEAR, ...(zh ? { 'ta-lang': 'zh' } : {}) }, ...(zh ? { locale: 'zh-CN' } : {}) });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'touch', `${label}: touch input mode`);
  await claudeOn(page);
  await modeIs(page, 'none');
  const bare = await page.evaluate(() => ({ keys: document.querySelectorAll('#h5-keys').length, tools: getComputedStyle(document.getElementById('h5-actions')).visibility, recent: document.getElementById('h5-cycle')?.getBoundingClientRect().width > 4 && getComputedStyle(document.getElementById('h5-actions')).visibility !== 'hidden', position: getComputedStyle(document.getElementById('h5-bottom')).position }));
  assert.deepEqual(bare, { keys: 0, tools: 'hidden', recent: false, position: 'absolute' }, `${label}: no key row, no tools row, no Recent button; the bar reserves nothing`);
  const before = (await resizesOf(page)).length;

  // Our row on Claude's prompt row: one terminal row, from the first column to the right edge, and no keyboard by itself.
  const under = await drawFooter(page, 0);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  const screen = await screenOf(page);
  const cellWidth = await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect().width / window.terms.at(-1).cols);
  const open = await place(page);
  near(open.b.height, screen.cell, 0.6, `${label}: exactly one terminal row high`);
  near(open.b.left, screen.left + 2 * cellWidth, 0.6, `${label}: from where the program's text begins`);
  near(open.b.right, open.a.right, 0.5, `${label}: to the right edge`);
  await focusIs(page, 'none', `${label}: nothing takes the focus by itself`);
  assert.deepEqual(await stateOf(page), { osk: false, keyboard: null, soft: false }, `${label}: no keyboard by itself`);
  const mark = await promptOf(page);
  assert.deepEqual([mark.owner, mark.text, mark.background], ['ours', '', 'rgba(0, 0, 0, 0)'], `${label}: no mark of ours, a clear button on Claude's`);
  assert.deepEqual(await around(page), { left: 'mark', above: 'terminal', below: 'terminal' }, `${label}: only the text's cells are covered`);
  near(mark.width, 2 * cellWidth, 0.6, `${label}: two cells`);
  near(mark.height, screen.cell, 0.6, `${label}: one row`);
  const look = await page.evaluate(() => {
    const input = document.getElementById('h5-translate-input');
    const style = getComputedStyle(input);
    const xterm = window.terms.at(-1).options;
    const mic = document.getElementById('h5-line-mic').getBoundingClientRect();
    const hit = (x, y) => { const node = document.elementFromPoint(x, y); return node && node.closest('button') ? node.closest('button').id : ''; };
    const prompt = document.getElementById('h5-row-prompt').getBoundingClientRect();
    return { font: style.fontFamily === xterm.fontFamily && style.fontSize === `${xterm.fontSize}px`, placeholder: input.placeholder, fits: input.scrollWidth <= input.clientWidth + 1, micWidth: mic.width, micHeight: mic.height,
      micAbove: hit(mic.left + mic.width / 2, mic.top - 12), micBelow: hit(mic.left + mic.width / 2, mic.bottom + 12), markAbove: hit(prompt.left + 4, prompt.top - 12), markBelow: hit(prompt.left + 4, prompt.bottom + 12), markRight: hit(prompt.right + 6, prompt.top + 4),
      plus: document.querySelectorAll('#h5-line-tools').length, send: document.getElementById('h5-translate-send').getBoundingClientRect().width };
  });
  assert.ok(look.font, `${label}: the terminal's font and size`);
  assert.ok(look.fits, `${label}: the hint fits the row (${look.placeholder})`);
  if (zh) assert.ok(/[\u4e00-\u9fff]/.test(look.placeholder) && /[\u4e00-\u9fff]/.test(mark.label), `${label}: Chinese words`);
  else assert.ok(['Hold Send: new line', 'Chinese → English'].includes(look.placeholder), look.placeholder);
  near(look.micWidth, 44, 0.5, `${label}: the mic's box is 44px wide`);
  near(look.micHeight, screen.cell, 0.6, `${label}: and drawn one row high`);
  assert.deepEqual([look.micAbove, look.micBelow, look.markAbove, look.markBelow, look.markRight], ['h5-line-mic', 'h5-line-mic', 'h5-row-prompt', 'h5-row-prompt', ''], `${label}: the tap areas of the mic and the mark are 44px high around the row; the field begins right after the mark`);
  assert.deepEqual([look.plus, look.send], [0, 0], `${label}: no plus on a phone with its handle, no send arrow while empty`);
  await shot(page, `${tag}-ours`);

  // Near the line is on the line.
  await tapBandChecks(page, { label });
  await onPrompt(page, under);

  // A tap on the row: the field takes the focus (the system keyboard comes); the terminal is moved, not resized, and the row goes with its prompt row.
  await page.locator('#h5-translate-input').tap();
  await focusIs(page, 'field');
  await watchMark(page);
  await keyboard(page, KEYBOARD);
  await page.waitForFunction(() => window.H5UI.get().softKeyboard === true);
  // The header folds to one row for the typing: the terminal's box has its size then.
  await page.locator('.h5-header[data-collapsed]').waitFor();
  await frames(page);
  await onPrompt(page, under);
  const typingTop = await rowTop(page);
  near(typingTop, open.b.top - KEYBOARD + (await page.evaluate(() => window.innerHeight - document.getElementById('h5-terminal').getBoundingClientRect().bottom)) - (760 - KEYBOARD - (await rect(page, '#h5-terminal')).bottom), KEYBOARD + screen.cell, `${label}: moved up with the keyboard`); // (a row of slack: the header may still be settling)
  assert.ok((await rect(page, '#h5-bottom')).bottom + under * screen.cell <= 760 - KEYBOARD + 1, `${label}: the row and the footer rows are above the keyboard`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-translate-input')).caretColor), GREEN, `${label}: a green caret`);
  await page.keyboard.type(zh ? '\u5148\u770b\u4e00\u4e0b\u8d39\u7528' : 'Also check the fee');
  const arrow = await rect(page, '#h5-translate-send');
  near(arrow.width, 44, 0.5, `${label}: the send arrow's box is 44px wide`);
  assert.ok((await rect(page, '#h5-line-mic')).right <= arrow.left + 0.5, `${label}: the mic is left of the arrow`);
  await shot(page, `${tag}-typing`);
  // "Translate and send" is there only while the text holds Chinese: a short label between the mic and the arrow.
  const translate = page.locator('#h5-line-translate');
  for (const [text, chinese] of [['Check it', false], ['Check \u8d39', true], ['Check ', false], ['\u5148\u770b\u4e00\u4e0b\u8d39\u7528', true]]) {
    await page.locator('#h5-translate-input').fill(text);
    await translate.waitFor({ state: chinese ? 'visible' : 'detached', timeout: 4000 });
    if (text !== 'Check ') await shot(page, `${tag}-row-${chinese ? 'chinese' : 'english'}`);
  }
  assert.deepEqual([await translate.textContent(), await translate.getAttribute('aria-label'), await translate.getAttribute('title')], zh ? ['\u8bd1', '\u7ffb\u8bd1\u5e76\u53d1\u9001', '\u7ffb\u8bd1\u5e76\u53d1\u9001'] : ['EN', 'Translate and send', 'Translate and send'], `${label}: its label and name`);
  const boxes = await Promise.all(['#h5-line-mic', '#h5-line-translate', '#h5-translate-send'].map(id => rect(page, id)));
  near(boxes[1].width, 44, 0.5, `${label}: 44px wide`);
  assert.ok(boxes[0].right <= boxes[1].left + 0.5 && boxes[1].right <= boxes[2].left + 0.5, `${label}: mic, translate, arrow`);
  near(boxes[1].top, boxes[2].top, 0.5, `${label}: on the row's line`);
  assert.ok((await rect(page, '#h5-translate-input')).right <= boxes[0].left + 0.5, `${label}: the controls do not lie on the text`);
  await page.locator('#h5-translate-input').fill(zh ? '\u5148\u770b\u4e00\u4e0b\u8d39\u7528' : 'Also check the fee');

  // A long draft grows upward, to four rows on a phone, then scrolls inside; the bottom edge stays on the prompt row.
  await page.locator('#h5-translate-input').fill('one\ntwo\nthree\nfour\nfive\nsix');
  await page.waitForFunction(cell => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().height - 4 * cell) < 1.5, screen.cell);
  await onPrompt(page, under);
  assert.equal(await columnCovered(page), true, `${label}: the terminal's own rule and prompt are not seen beside the draft`);
  await shot(page, `${tag}-long`);
  await grownChecks(page, [2, 3, 4], { label });
  await page.locator('#h5-translate-input').fill(zh ? '\u5148\u770b\u4e00\u4e0b\u8d39\u7528' : 'Also check the fee');
  await page.waitForFunction(cell => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().height - cell) < 1, screen.cell);

  // The swap: a tap on the mark while the system keyboard is up. Our row folds, the system keyboard goes down, the terminal's own keyboard comes, at its
  // own height: the mark stands directly above it, and the terminal was not resized.
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'collapsed');
  // (The terminal's keyboard waits for the system keyboard to go, or at most h5.js `OSK_SWAP_MS`.) The header unfolds with the draft's focus gone.
  await page.locator('.h5-header[data-collapsed]').waitFor({ state: 'detached' });
  await frames(page);
  const painted = await watchedMark(page);
  assert.ok(painted.length >= 2 && painted.every(top => Math.abs(top - typingTop) <= 0.6), `${label}: the mark is where it belongs in every frame as the header folds and unfolds: ${painted.join(', ')} vs ${typingTop}`);
  // The field's blur is the system keyboard going down to the page, so the terminal's keyboard is already up, and the mark stands directly above it.
  await oskIs(page, true);
  await page.waitForTimeout(100);
  const oskRowTop = typingTop + KEYBOARD - (await oskOf(page)).height;
  near(await rowTop(page), oskRowTop, 1, `${label}: the mark stands directly above the terminal's keyboard`);
  const note = await page.evaluate(() => { const node = document.getElementById('h5-row-note'); const r = node && node.getBoundingClientRect(); const box = node && node.firstElementChild.getBoundingClientRect(); const mark = document.getElementById('h5-row-prompt').getBoundingClientRect(); return node ? { text: node.textContent, right: r.right, top: r.top, cells: (box.left - mark.left) / (mark.width / 2), opaque: getComputedStyle(node.firstElementChild).backgroundColor, width: document.getElementById('h5-terminal').getBoundingClientRect().right } : null; });
  assert.ok(note, `${label}: the caption says whose input it is now`);
  assert.equal(note.text, zh ? '\u7ec8\u7aef\u7684\u8f93\u5165\u6846' : 'Terminal\'s input');
  near(note.top, oskRowTop, 1, `${label}: on the folded row itself, whose own input is empty`);
  near(note.cells, Math.round(note.cells), 0.06, `${label}: its box begins on a cell of the terminal, no half letter beside it`);
  assert.match(note.opaque, /^rgb\(/, `${label}: opaque`);
  near(note.right, note.width, 0.6, `${label}: at the right`);
  await keyboard(page, 0);
  await oskIs(page, true);
  await page.waitForFunction(() => window.H5UI.get().softKeyboard === false);
  await page.waitForTimeout(100);
  const osk = await oskOf(page);
  assert.ok(osk.height >= 225 && osk.height <= 255, `${label}: the terminal's keyboard has its own height (${osk.height}), not the system keyboard's ${KEYBOARD}`);
  near(osk.bottom, 760, 0.5, `${label}: at the bottom of the page`);
  near(await rowTop(page), oskRowTop, 1, `${label}: and stays there`);
  await onPrompt(page, under);
  const folded = await promptOf(page);
  assert.deepEqual([folded.owner, folded.text, folded.background], ['terminal', '', 'rgba(0, 0, 0, 0)'], `${label}: the terminal's input: nothing drawn`);
  near((await rect(page, '#h5-bottom')).width, 0, 0.6, `${label}: the row is not drawn`);
  await focusIs(page, 'none');
  assert.equal(await page.locator('#h5-line-mic').count(), 0, `${label}: no mic on the terminal's input`);
  await shot(page, `${tag}-swap-osk`);
  await page.waitForFunction(() => !document.getElementById('h5-row-note'), null, { timeout: 4000 });
  // Its keys type into the terminal.
  const sent = (await sentOf(page)).length;
  await page.locator('#h5-osk [data-char="g"]').tap();
  await page.waitForFunction(count => window.sockets.at(-1).sent.length > count, sent);
  assert.ok((await sentOf(page)).slice(sent).some(item => item.includes('g')), `${label}: the key went to the terminal`);
  await terminalKeys(page, label, tag);

  // And back: a tap on the mark. The field takes the focus, the terminal's keyboard stays until the system keyboard is up, the draft is there.
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'open');
  await focusIs(page, 'field');
  assert.equal((await stateOf(page)).osk, true, `${label}: the terminal's keyboard holds the place`);
  near(await rowTop(page), oskRowTop, 1, `${label}: the row stays`);
  await keyboard(page, KEYBOARD);
  await oskIs(page, false);
  await page.waitForTimeout(100);
  near(await rowTop(page), typingTop, 1, `${label}: and is where it was with the system keyboard up`);
  assert.equal(await page.evaluate(() => document.getElementById('h5-translate-input').value), zh ? '\u5148\u770b\u4e00\u4e0b\u8d39\u7528' : 'Also check the fee', `${label}: the draft is kept`);
  await settle(page);

  // A tap on the send arrow sends the text as typed; on a phone the keyboard goes after a send.
  await page.locator('#h5-translate-send').tap();
  await page.waitForFunction(text => window.sockets.at(-1).sent.some(item => item.includes(text)), zh ? '\u5148\u770b\u4e00\u4e0b\u8d39\u7528' : 'Also check the fee', { timeout: 5000 });
  assert.equal(server.translations.length, 0, `${label}: no translation`);
  await inputIs(page, '');
  await focusIs(page, 'none', `${label}: the field lets the focus go after a send`);
  await keyboard(page, 0);
  await page.waitForFunction(() => window.H5UI.get().softKeyboard === false);
  await onPrompt(page, under);
  near(await rowTop(page), open.b.top, 1, `${label}: back at the bottom`);

  // With no keyboard up a tap on the mark only changes whose row it is.
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'collapsed');
  await page.waitForTimeout(700);
  assert.deepEqual(await stateOf(page), { osk: false, keyboard: null, soft: false }, `${label}: no keyboard comes by itself`);
  await shot(page, `${tag}-folded`);
  // A tap on the terminal's own input (Claude's prompt row) shows the terminal's keyboard; a tap higher up in the terminal does not.
  const promptRow = await rect(page, '#h5-row-prompt');
  await page.touchscreen.tap(width / 2, promptRow.top - 200);
  await page.waitForTimeout(300);
  assert.equal((await stateOf(page)).osk, false, `${label}: the rest of the terminal is not the input`);
  // 12px above its line is on it too.
  await page.touchscreen.tap(width / 2, promptRow.top - 12);
  await oskIs(page, true);
  await onPrompt(page, under);
  await page.touchscreen.tap(width / 2, (await rowTop(page)) + 4);
  await oskIs(page, false);
  await page.waitForTimeout(100);
  await page.touchscreen.tap(width / 2, promptRow.top + promptRow.height / 2);
  await oskIs(page, true);
  await onPrompt(page, under);
  const natural = await oskOf(page);
  assert.ok((await rect(page, '#h5-row-prompt')).bottom + under * screen.cell <= natural.top + 1, `${label}: the prompt and the footer rows are above the terminal's keyboard`);
  // "Hide keyboard" of the top row hides it, and nothing of that tap reaches the terminal.
  const beforeHide = (await sentOf(page)).length;
  await page.locator('#h5-osk [data-hide]').tap();
  await oskIs(page, false);
  await page.waitForTimeout(400);
  assert.equal((await stateOf(page)).osk, false, `${label}: the tap landed on nothing under the key`);
  assert.equal((await sentOf(page)).length, beforeHide, `${label}: no input from that tap`);
  await page.touchscreen.tap(width / 2, promptRow.top + promptRow.height / 2);
  await oskIs(page, true);
  // The footer grows while a keyboard is up: the mark follows its row.
  const three = await drawFooter(page, 0);
  await onPrompt(page, three);
  await page.touchscreen.tap(width / 2, (await rowTop(page)) + 4);
  await oskIs(page, false);
  await page.waitForTimeout(100);
  near(await rowTop(page), promptRow.top, 1, `${label}: the terminal is back where it was`);
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'open');
  await page.waitForTimeout(700);
  assert.equal((await stateOf(page)).osk, false, `${label}: unfolded with no keyboard up: no keyboard comes`);
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', `${label}: and the field does not take the focus by itself`);

  // Claude's question: the row is not drawn; it comes back when the question is over, with no keyboard.
  const ask = asker(page, server);
  await ask('select');
  await modeIs(page, 'none');
  assert.equal((await promptOf(page)).hidden, true);
  await shot(page, `${tag}-question`);
  await ask(null);
  await modeIs(page, 'open');
  await page.waitForTimeout(300);
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', `${label}: back without the focus: no keyboard comes`);
  assert.equal((await stateOf(page)).osk, false);
  assert.equal((await resizesOf(page)).length, before, `${label}: none of this resized the terminal`);
  await context.close();
}

// Another screen in the prompt's place (background tasks): no row, the small group of keys, a tap on the terminal for its keyboard; then the prompt is back.
// A dialog's free-text field on a phone: the row on it, and the small group of keys while the highlight is on another option.
async function dialog(browser) {
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR });
  await claudeOn(page);
  await dialogField(page, { ask: asker(page, server), gone: () => page.locator('#h5-float-ask').waitFor({ state: 'visible' }) });
  await context.close();
}

async function list(browser) {
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR });
  await claudeOn(page);
  // Before any prompt was drawn (a session that starts): no row, and no keys either.
  await drawList(page);
  await page.waitForTimeout(600);
  assert.equal(await page.locator('#h5-float-ask').count(), 0, 'no keys before there was a prompt');
  let under = await drawFooter(page, 0);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  await page.locator('#h5-translate-input').tap();
  await keyboard(page, KEYBOARD);
  await page.keyboard.type('half a thought');
  await drawList(page);
  await modeIs(page, 'none');
  assert.equal((await promptOf(page)).hidden, true);
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', 'the field lets the focus go');
  await keyboard(page, 0);
  await page.waitForFunction(() => window.H5UI.get().softKeyboard === false);
  await page.locator('#h5-float-ask').waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  await shot(page, 'phone-390-background-tasks');
  const sent = (await sentOf(page)).length;
  await page.locator('#h5-float-ask button[data-key="Enter"]').tap();
  await page.waitForFunction(count => window.sockets.at(-1).sent.length > count, sent);
  const at = await screenOf(page);
  await page.touchscreen.tap(120, at.top + 100);
  await oskIs(page, true);
  await page.waitForTimeout(400);
  await page.touchscreen.tap(120, at.top + 100);
  await oskIs(page, false);
  under = await drawFooter(page, 0);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  await inputIs(page, 'half a thought');
  await page.locator('#h5-float-ask').waitFor({ state: 'detached' });
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', 'no keyboard comes by itself');
  await page.waitForTimeout(400);
  await shot(page, 'phone-390-background-tasks-closed');
  await context.close();
}

// The row on a shell's prompt. -> the rows under it.
async function ontoShell(page) {
  await claudeOn(page);
  const under = await drawShell(page);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  await settle(page);
  return under;
}
// Our row on the shell's input line; a tap on it brings the system keyboard; folded, a tap on the prompt row brings the terminal's own keyboard with its keys;
// a running command and a full-screen program have no row, and the terminal's keyboard is a tap away. No PTY resize.
async function shellRow(browser, width) {
  const label = `a shell at ${width}px`;
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width, height: 760 }, touch: true, storage: CLEAR, terminal: 'Shell 1' });
  const under = await ontoShell(page);
  const resizes = (await resizesOf(page)).length;
  const screen = await screenOf(page);
  const cell = (screen.right - screen.left) / await page.evaluate(() => window.terms.at(-1).cols);
  const row = await place(page);
  near(row.b.left, screen.left + SHELL_PROMPT.length * cell, 1, `${label}: where the shell's input begins`);
  const hit = () => page.evaluate(() => { const b = document.getElementById('h5-bottom').getBoundingClientRect(); const node = document.elementFromPoint(b.left + 20, b.top + b.height / 2); return node?.closest('#h5-translate') ? 'field' : node?.closest('.h5-xterm') ? 'terminal' : 'other'; });
  assert.equal(await hit(), 'field', `${label}: our field lies on the input line`);
  await page.locator('#h5-translate-input').tap();
  await focusIs(page, 'field');
  await page.evaluate(height => window.setKeyboard(height), KEYBOARD);
  await page.keyboard.type('ls');
  await page.waitForTimeout(400);
  await onPrompt(page, under);
  await shot(page, `phone-${width}-shell-open`);
  await page.evaluate(() => { document.activeElement.blur(); window.setKeyboard(0); });
  await page.waitForTimeout(400);
  // The mark folds the row: the shell's own input shows.
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'collapsed');
  assert.equal(await hit(), 'terminal', `${label}: the terminal's own input shows`);
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().osk)), false, 'no keyboard comes by itself');
  const promptY = async () => { const r = await rect(page, '#h5-row-prompt'); return r.top + r.height / 2; };
  await page.touchscreen.tap(width / 2, await promptY());
  await oskIs(page, true);
  await page.waitForTimeout(400);
  const keys = await page.evaluate(() => [...document.querySelectorAll('#h5-osk .h5-osk-keys button')].map(key => key.getAttribute('aria-label') || key.textContent));
  for (const name of ['Esc', 'Tab', 'Ctrl', 'Alt', 'Left arrow', 'Down arrow', 'Up arrow', 'Right arrow']) assert.ok(keys.some(key => key.startsWith(name)), `${label}: the key ${name} (${keys})`);
  await onPrompt(page, under);
  await shot(page, `phone-${width}-shell-folded-keyboard`);
  const from = (await sentOf(page)).length;
  await page.locator('#h5-osk .h5-osk-keys button[data-key="ArrowUp"]').tap();
  await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).includes('\x1b[A'), from);
  await page.touchscreen.tap(width / 2, await promptY());
  await oskIs(page, false);
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'open');
  // A running command: no row; the small group of keys, and a tap on the terminal for its keyboard.
  await runCommand(page);
  await modeIs(page, 'none');
  // The group comes only after a second without an input line.
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#h5-float-ask').count(), 0, `${label}: no group for a short command`);
  await page.locator('#h5-float-ask').waitFor({ state: 'visible', timeout: 3000 });
  await page.waitForTimeout(400);
  await shot(page, `phone-${width}-shell-running`);
  await atTop(page, label);
  // The group of a shell: Ctrl+C first, 44px targets, inside the screen.
  const group = await page.evaluate(() => [...document.querySelectorAll('#h5-float-ask button')].map(button => { const r = button.getBoundingClientRect(); return { id: button.dataset.shortcut || button.dataset.key, left: r.left, right: r.right, width: r.width, height: r.height }; }));
  assert.deepEqual(group.map(key => key.id), ['ctrl-c', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape'], label);
  for (const key of group) assert.ok(key.width >= 43.5 && key.height >= 43.5 && key.left >= 0 && key.right <= width, `${label}: a 44px key on the screen (${JSON.stringify(key)})`);
  const before = (await sentOf(page)).length;
  await page.locator('#h5-float-ask [data-shortcut="ctrl-c"]').tap();
  await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).includes('\x03'), before);
  const tapTerminal = async () => { const at = await rect(page, '#h5-terminal'); await page.touchscreen.tap(width / 3, at.top + 100); };
  await tapTerminal();
  await oskIs(page, true);
  await page.locator('#h5-float-ask').waitFor({ state: 'detached' }); // the keyboard's own row has the keys
  await page.waitForTimeout(400);
  await tapTerminal();
  await oskIs(page, false);
  await page.locator('#h5-float-ask').waitFor({ state: 'visible' });
  await drawShell(page);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  await inputIs(page, 'ls');
  await page.locator('#h5-float-ask').waitFor({ state: 'detached' });
  // A full-screen program: no row, the keyboard on a tap.
  await page.evaluate(() => new Promise(done => window.terms.at(-1).write('\x1b[?1049h\x1b[2J~\r\n~\x1b[1;1H', done)));
  await modeIs(page, 'none');
  await page.waitForTimeout(300);
  await tapTerminal();
  await oskIs(page, true);
  await page.waitForTimeout(400);
  await tapTerminal();
  await oskIs(page, false);
  assert.equal((await resizesOf(page)).length, resizes, `${label}: no PTY resize`);
  // The shell's row folded leaves the Claude session's row open: each kind of terminal has its own state.
  await page.evaluate(() => new Promise(done => window.terms.at(-1).write('\x1b[?1049l', done)));
  await drawShell(page);
  await modeIs(page, 'open');
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'collapsed');
  await page.evaluate(() => window.H5UI.actions.openTasks());
  await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude 1' }).tap();
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude 1' && window.sockets.at(-1).readyState === 1);
  await page.evaluate(() => window.sockets.at(-1).emit(JSON.stringify({ type: 'history', data: 'ready $ ', cols: 80, rows: 24 })));
  await page.waitForTimeout(300);
  await ontoPrompt(page);
  await context.close();
}
// The small group of a shell stands in the top third of the terminal area and clear of the mouse handle.
async function atTop(page, label) {
  const area = await rect(page, '#h5-terminal');
  const box = await rect(page, '#h5-float-ask');
  const handle = await rect(page, '#h5-mouse-handle .h5-mouse-handle-bar');
  assert.ok(box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.top + (area.bottom - area.top) / 3, `${label}: the group at the top: ${JSON.stringify(box)} in ${JSON.stringify(area)}`);
  assert.ok(box.right <= handle.left || box.left >= handle.right || box.bottom <= handle.top || box.top >= handle.bottom, `${label}: clear of the handle: ${JSON.stringify(box)} and ${JSON.stringify(handle)}`);
}
// A shell that never showed a prompt the page knows (or a session that starts inside a program) can still be typed in.
async function shellUnseen(browser, width) {
  const server = { translations: [], question: null };
  // The mouse handle at its default place.
  const { context, page } = await openPage(browser, server, { viewport: { width, height: width < 390 ? 640 : 760 }, touch: true, storage: {}, terminal: 'Shell 1', history: 'Password: ' });
  await modeIs(page, 'none');
  await page.locator('#h5-float-ask').waitFor({ state: 'visible' });
  await page.locator('#h5-mouse-handle .h5-mouse-handle-bar').waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  await atTop(page, `a shell never seen at ${width}px`);
  const at = await screenOf(page);
  // A double tap copies; the keyboard would move the text under it, so none comes.
  await page.touchscreen.tap(130, at.top + 80);
  await page.touchscreen.tap(130, at.top + 80);
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().osk)), false, 'a double tap on a shell shows no keyboard');
  await page.touchscreen.tap(130, at.top + 80);
  await oskIs(page, true);
  const from = (await sentOf(page)).length;
  await page.locator('#h5-osk [data-char="a"]').tap();
  await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).includes('a'), from);
  await context.close();
}

// Fingers on the row (CDP): a pull up that starts on the row, on its mark or, folded, on the terminal's prompt row opens Recent sessions; a swipe to the
// right pulls the drawer out; a small move stays a tap; the microphone keeps the finger; the send arrow held makes a new line.
async function fingers(browser, terminal) {
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR, terminal });
  const claude = terminal === 'Claude 1';
  if (claude) await ontoPrompt(page); else await ontoShell(page);
  const label = claude ? 'over the prompt' : 'over the shell prompt';
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const drag = async (from, dx, dy) => {
    await touch('touchStart', from.x, from.y);
    for (let i = 1; i <= 12; i += 1) { await touch('touchMove', from.x + dx * i / 12, from.y + dy * i / 12); await page.waitForTimeout(16); }
    await page.waitForTimeout(120);
    await touch('touchEnd');
  };
  const middle = async selector => { const r = await rect(page, selector); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const switcher = () => page.evaluate(() => Boolean(window.H5UI.get().switcher));
  const opens = async (from, what) => {
    const mode = (await place(page)).mode;
    await drag(from, 0, -380);
    await page.waitForFunction(() => window.H5UI.get().switcher && document.querySelector('.h5-switcher-sheet'), null, { timeout: 4000 }).catch(() => assert.fail(`${label}: a pull up on ${what} opens Recent sessions`));
    await page.waitForTimeout(450);
    const sheet = await rect(page, '.h5-switcher-sheet');
    near(sheet.bottom, 760, 1, `${label}: from ${what} the sheet stands on the page's bottom edge`);
    if (what === 'the field') await shot(page, `phone-recent-${claude ? 'prompt' : 'shell'}`);
    await page.evaluate(() => window.H5UI.actions.closeSwitcher());
    await page.waitForFunction(() => !document.querySelector('#h5-switcher'));
    assert.equal((await place(page)).mode, mode, `${label}: the pull up on ${what} was no tap`);
    assert.deepEqual(await stateOf(page), { osk: false, keyboard: null, soft: false }, `${label}: and no keyboard came`);
  };
  await opens(await middle('#h5-translate-input'), 'the field');
  await opens(await middle('#h5-row-prompt'), 'the mark');
  // A few px are still a tap: the mark folds the row.
  await drag(await middle('#h5-row-prompt'), 1, -4);
  await modeIs(page, 'collapsed');
  assert.equal(await switcher(), false);
  const mark = await middle('#h5-row-prompt');
  await opens(mark, 'the folded mark');
  await opens({ x: 200, y: mark.y }, 'the folded prompt row');
  // The terminal above it keeps its own scroll.
  await drag({ x: 200, y: mark.y - 150 }, 0, -200);
  await page.waitForTimeout(350);
  assert.equal(await switcher(), false, 'the rest of the terminal opens nothing');
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'open');
  // The terminal's own input holds text: the caption keeps off the row and stands on the rule above it, again from a cell's edge.
  await page.evaluate(() => window.H5UI.set({ terminalPromptText: true }));
  await page.locator('#h5-row-prompt').tap();
  await page.locator('#h5-row-note').waitFor();
  const caption = await page.evaluate(() => { const note = document.getElementById('h5-row-note'); const m = document.getElementById('h5-row-prompt').getBoundingClientRect(); return { bottom: note.getBoundingClientRect().bottom, top: m.top, cells: (note.firstElementChild.getBoundingClientRect().left - m.left) / (m.width / 2) }; });
  near(caption.bottom, caption.top, 0.6, 'on the rule while the terminal holds text');
  near(caption.cells, Math.round(caption.cells), 0.06, 'from a whole cell');
  await shot(page, 'phone-caption-rule');
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'open');
  await page.evaluate(() => { document.activeElement.blur(); window.H5UI.set({ terminalPromptText: false }); });
  await drag(await middle('#h5-translate-input'), 1, -4);
  await focusIs(page, 'field', `${label}: a tap on the row is a tap`);
  await page.evaluate(() => document.activeElement.blur());
  // Sideways: the drawer.
  await drag(await middle('#h5-translate-input'), 170, 6);
  await page.waitForFunction(() => window.H5UI.get().tasksOpen === true, null, { timeout: 4000 });
  assert.equal(await switcher(), false);
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await page.waitForFunction(() => !document.getElementById('h5-tasks'));
  // The microphone keeps the finger: no sheet, nothing is sent.
  const mic = await middle('#h5-line-mic');
  await touch('touchStart', mic.x, mic.y);
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  for (let i = 1; i <= 10; i += 1) await touch('touchMove', mic.x - 20 * i, mic.y - 40 * i);
  assert.equal(await switcher(), false, `${label}: the microphone keeps the finger`);
  await touch('touchEnd');
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'idle', null, { timeout: 8000 });
  assert.deepEqual(server.translations, []);
  // The arrow held for half a second makes a new line and sends nothing; a tap right after it sends as typed.
  await page.locator('#h5-translate-input').fill('git status');
  await page.locator('#h5-translate-send[data-shown]').waitFor();
  assert.match(await page.locator('#h5-translate-send').getAttribute('aria-label'), /Hold: new line/);
  const arrow = await middle('#h5-translate-send');
  const typed = text => page.evaluate(value => window.sockets.at(-1).sent.filter(item => item.includes(value)).length, text);
  await touch('touchStart', arrow.x, arrow.y);
  await page.waitForTimeout(700);
  await touch('touchEnd');
  await inputIs(page, 'git status\n');
  await page.waitForTimeout(400);
  assert.equal(await typed('git status'), 0, `${label}: held, nothing sent`);
  // A new press right after that release (its own click is dropped, for at most 300 ms) is a press of its own.
  await page.locator('#h5-translate-input').fill('git diff');
  await page.locator('#h5-translate-send[data-shown]').tap();
  await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('git diff')), null, { timeout: 5000 });
  assert.deepEqual([await typed('git diff'), server.translations], [1, []], `${label}: a tap right after the hold sends as typed`);
  await context.close();
}

// No handle at all (its code does not load): after a moment the row has the plus, when the page has the floating window to show; never while the handle is there.
async function noHandle(browser) {
  const { context, page } = await openPage(browser, { translations: [], question: null }, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR });
  await ontoPrompt(page);
  await page.waitForTimeout(3200);
  assert.equal(await page.locator('#h5-line-tools').count(), 0, 'the handle is drawn: no plus');
  await context.close();
  const second = await openPage(browser, { translations: [], question: null }, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR, abort: /screen-mouse-ball/ });
  await ontoPrompt(second.page);
  await second.page.evaluate(() => { window.toggled = 0; window.H5UI.actions.toggleKeysTools = () => { window.toggled += 1; }; });
  assert.equal(await second.page.locator('#h5-mouse-handle').count(), 0);
  await second.page.locator('#h5-line-tools').waitFor({ timeout: 6000 });
  await second.page.locator('#h5-line-tools').tap();
  assert.equal(await second.page.evaluate(() => window.toggled), 1, 'the plus shows the floating window');
  await second.context.close();
}

// The mouse handle lies over the page's bottom layer ("Layers" in docs/design/page-terminal-mouse-ball.md): put just above the row, where the mic's 44px tap
// area reaches into its box, the disc is the handle's at its middle and four edges and a tap there is not the row's; level with the row, the row ends left
// of its box. What covers the page comes over it. `height`: the system keyboard's.
async function handleLayer(browser, height) {
  const label = `handle, keyboard ${height}`;
  let context = null;
  let page = null;
  // A page with the handle's saved place; the row on its prompt, the system keyboard up when `height` says so.
  const open = async (place = CLEAR['h5-mouse-handle']) => {
    if (context) await context.close();
    ({ context, page } = await openPage(browser, { translations: [], question: null }, { viewport: { width: 390, height: 760 }, touch: true, storage: { ...CLEAR, 'h5-mouse-ball-hinted': 'shown', 'h5-mouse-handle': place } }));
    await ontoPrompt(page);
    if (height) {
      await page.locator('#h5-translate-input').focus();
      await keyboard(page, height);
      await page.waitForFunction(() => window.H5UI.get().softKeyboard === true);
      await page.waitForTimeout(600);
    }
    await page.locator('#h5-mouse-handle').waitFor({ state: 'visible' });
    await page.waitForTimeout(700); // the handle is placed again every 500ms
  };
  // The handle's centre at `x` of the terminal's width and `above` px over the row's top.
  const put = async (x, above) => {
    const y = await page.evaluate(({ up }) => {
      const area = document.getElementById('h5-terminal').getBoundingClientRect();
      const top = Math.max(area.top, 0);
      const bottom = Math.min(area.bottom, window.visualViewport.height);
      return (document.getElementById('h5-bottom').getBoundingClientRect().top - up - top) / (bottom - top);
    }, { up: above });
    await open(JSON.stringify({ x, y: Number(y.toFixed(3)) }));
  };
  // Is each of the disc's five points (its middle, 2px inside each edge) the handle's?
  const points = () => page.evaluate(() => {
    const r = document.querySelector('#h5-mouse-handle .h5-mouse-disc').getBoundingClientRect();
    const x = r.left + r.width / 2; const y = r.top + r.height / 2;
    return [[x, y], [x, r.top + 2], [x, r.bottom - 2], [r.left + 2, y], [r.right - 2, y]].map(([a, b]) => Boolean(document.elementFromPoint(a, b)?.closest('#h5-mouse-handle')));
  });
  const disc = () => rect(page, '#h5-mouse-handle .h5-mouse-disc');
  await open();
  await put(1, 29);
  if (SHOTS) {
    const at = await rect(page, '#h5-mouse-handle');
    await page.screenshot({ path: `${SHOTS}/handle-${height}.png`, clip: { x: at.left - 110, y: at.top - 10, width: 390 - at.left + 110, height: 90 } });
  }
  assert.deepEqual(await points(), [true, true, true, true, true], `${label}: above the row, the disc is the handle's`);
  const box = await rect(page, '#h5-mouse-handle');
  const mic = await rect(page, '#h5-line-mic');
  assert.ok(box.bottom > mic.top - 12 && box.right > mic.left, `${label}: the handle's box reaches into the mic's tap area`);
  await page.evaluate(() => document.activeElement.blur());
  await page.touchscreen.tap((await disc()).left + 16, (await disc()).bottom - 3);
  await page.waitForTimeout(150);
  await focusIs(page, 'none', `${label}: a tap on the disc is not a tap on the line`);
  // Level with the row: side by side.
  const row = await rect(page, '#h5-bottom');
  await put(1, -row.height / 2);
  assert.ok((await rect(page, '#h5-bottom')).right <= (await rect(page, '#h5-mouse-handle')).left + 0.5, `${label}: the row ends left of the handle's box`);
  assert.deepEqual(await points(), [true, true, true, true, true], `${label}: beside the row`);
  // What covers the page or waits for the person is over the handle. In the middle of the width, where the list of saved commands reaches.
  await put(0.6, 29);
  assert.deepEqual(await points(), [true, true, true, true, true], `${label}: over the terminal`);
  const covered = async (what, open, ready, close) => {
    await open();
    await page.locator(ready).first().waitFor({ state: 'visible' });
    await page.waitForTimeout(450);
    assert.equal((await points())[0], false, `${label}: ${what} is over the handle`);
    await close();
    await page.locator(ready).first().waitFor({ state: 'hidden' });
    await page.waitForTimeout(300);
  };
  const escape = () => page.keyboard.press('Escape');
  await covered('the saved commands list', () => page.evaluate(() => window.H5UI.actions.openCommands()), '.h5-add-menu', () => page.locator('#h5-terminal').tap({ position: { x: 10, y: 10 } }));
  await covered('the drawer', () => page.evaluate(() => window.H5UI.actions.openTasks()), '#h5-tasks', () => page.evaluate(() => window.H5UI.actions.closeTasks()));
  await covered('the Recent sheet', () => page.evaluate(() => window.H5UI.actions.openSwitcher()), '.h5-switcher-sheet', () => page.evaluate(() => window.H5UI.actions.closeSwitcher()));
  await covered('a menu', () => page.locator('#h5-header-more').tap(), '#h5-header-more-menu', escape);
  await context.close();
}

// The Return of the on-screen keyboard and the presses on the row's controls, with that keyboard up.
async function returns(browser) {
  const server = { translations: [], question: null, config: { enabled: true, hasApiKey: true, review_before_send: true } };
  const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR });
  await ontoPrompt(page);
  const field = page.locator('#h5-translate-input');
  assert.equal(await field.getAttribute('enterkeyhint'), 'send', 'the key says Send');
  const up = async () => {
    await field.tap();
    await focusIs(page, 'field');
    await keyboard(page, KEYBOARD);
    await page.waitForFunction(() => window.H5UI.get().softKeyboard === true);
  };
  const down = async () => { await keyboard(page, 0); await page.waitForFunction(() => window.H5UI.get().softKeyboard === false); };
  // What reached the terminal since `from`, after things had the time to happen twice.
  const since = async from => { await page.waitForTimeout(400); return (await sentOf(page)).slice(from).filter(item => !item.startsWith('{')); };
  const press = kind => field.evaluate((el, what) => {
    const key = extra => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...extra }));
    const line = () => el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertLineBreak', bubbles: true, cancelable: true }));
    if (what === 'composing') { key({ keyCode: 229, isComposing: true }); key({ isComposing: true }); }
    else if (what === 'beforeinput') { key({ key: 'Unidentified', keyCode: 229 }); line(); }
    else if (what === 'both') { key(); line(); }
  }, kind);
  // Each way of pressing Return sends the text once and empties the field.
  for (const [kind, act] of [['key', () => page.keyboard.press('Enter')], ['beforeinput', () => press('beforeinput')], ['both', () => press('both')]]) {
    await up();
    await field.fill(`ls ${kind}`);
    const from = (await sentOf(page)).length;
    await act();
    assert.deepEqual(await since(from), [`ls ${kind}`, '\r'], `${kind}: sent once`);
    await inputIs(page, '');
    await down();
  }
  await up();
  let from = (await sentOf(page)).length;
  await page.keyboard.press('Enter');
  await press('beforeinput');
  assert.deepEqual(await since(from), [], 'Return in an empty field sends nothing');
  await inputIs(page, '');
  await field.fill('ni');
  await press('composing');
  assert.deepEqual(await since(from), [], 'an Enter of a composition sends nothing');
  await inputIs(page, 'ni');
  // Pasted text keeps its line breaks and is not a Return.
  await field.fill('');
  await field.evaluate(el => { el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', data: 'a\nb', bubbles: true, cancelable: true })); });
  await page.keyboard.insertText('a\nb');
  assert.deepEqual(await since(from), [], 'a paste sends nothing');
  await inputIs(page, 'a\nb');

  // No press on a control takes the focus: its pointerdown is cancelled (a long press on Android moves the focus otherwise).
  await page.evaluate(() => {
    window.presses = [];
    window.blurs = 0;
    window.addEventListener('pointerdown', event => { const button = event.target.closest('button'); if (button) setTimeout(() => window.presses.push([button.id, event.defaultPrevented])); }, true);
    document.getElementById('h5-translate-input').addEventListener('blur', () => { window.blurs += 1; });
  });
  const cdp = await context.newCDPSession(page);
  const hold = async selector => {
    const r = await rect(page, selector);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.left + r.width / 2, y: r.top + r.height / 2 }] });
    await page.waitForTimeout(900);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await field.fill('first');
  await hold('#h5-translate-send');
  assert.deepEqual(await since(from), [], 'the held arrow and its release send nothing');
  await inputIs(page, 'first\n');
  await focusIs(page, 'field', 'the held arrow keeps the focus');
  await page.keyboard.type('\u4f60');
  await page.locator('#h5-line-translate').tap();
  await inputIs(page, 'Translated text'); // "Review before sending": the English comes into the field
  assert.deepEqual(server.translations, ['first\n\u4f60'], 'the button translates');
  await focusIs(page, 'field', 'the translate button keeps the focus');
  assert.equal(await page.locator('#h5-line-translate').count(), 0, 'no button for the English');
  // The microphone held, then slid far away: nothing is sent, so what is checked is the press itself.
  const mic = await rect(page, '#h5-line-mic');
  const at = (x, y) => [{ x, y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(mic.left + mic.width / 2, mic.top + mic.height / 2) });
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  await page.waitForTimeout(600);
  await focusIs(page, 'field', 'the held microphone keeps the focus');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(30, 100) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'idle', null, { timeout: 8000 });
  await focusIs(page, 'field', 'and after it');
  assert.equal(await page.evaluate(() => window.blurs), 0, 'the field never lost the focus');
  await field.fill('git status');
  from = (await sentOf(page)).length;
  await page.locator('#h5-translate-send').tap();
  assert.deepEqual(await since(from), ['git status', '\r'], 'a tap on the arrow sends as typed');
  assert.deepEqual(await page.evaluate(() => window.presses), ['h5-translate-send', 'h5-line-translate', 'h5-line-mic', 'h5-translate-send'].map(id => [id, true]), 'every press is cancelled at pointerdown');
  await context.close();
}

(async () => {
  const browser = await launch();
  try {
    await handleLayer(browser, 0);
    await handleLayer(browser, KEYBOARD);
    await phone(browser, 390, false);
    await phone(browser, 320, false);
    await phone(browser, 390, true);
    await phone(browser, 320, true);
    await returns(browser);
    await list(browser);
    await dialog(browser);
    await fingers(browser, 'Claude 1');
    await fingers(browser, 'Shell 1');
    await noHandle(browser);

    // ── A plain shell on a phone: the same row on the shell's prompt, the same two keyboards ──
    await shellRow(browser, 390);
    await shellRow(browser, 320);
    await shellUnseen(browser, 390);
    await shellUnseen(browser, 320);

    // ── The handle is hidden, or its fan is off: the row has a plus that shows and hides the floating window "Keys and tools" ──
    for (const key of ['h5-mouse-handle-shown', 'h5-handle-fan']) {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: { ...CLEAR, [key]: 'off' } });
      await claudeOn(page);
      const under = await drawFooter(page, 0);
      await modeIs(page, 'open');
      await onPrompt(page, under);
      const plus = page.locator('#h5-line-tools');
      await plus.waitFor({ state: 'visible' });
      const box = await rect(page, '#h5-line-tools');
      near(box.width, 44, 0.5, `${key}: the plus is 44px wide`);
      assert.ok(box.right <= (await rect(page, '#h5-line-mic')).left + 0.5, 'left of the mic');
      assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().keysTools)), false);
      await plus.tap();
      await page.waitForFunction(() => window.H5UI.get().keysTools === true);
      await page.waitForTimeout(400);
      await shot(page, `phone-plus-${key === 'h5-handle-fan' ? 'fan-off' : 'handle-hidden'}`);
      await onPrompt(page, under);
      await plus.tap();
      await page.waitForFunction(() => window.H5UI.get().keysTools === false);
      await context.close();
    }

    // ── A taller footer: the row is on the prompt wherever it is ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: CLEAR });
      await claudeOn(page);
      for (const extra of [0, 4, 9]) {
        const under = await page.evaluate(count => new Promise(done => {
          const term = window.terms.at(-1);
          const rule = '\u2500'.repeat(term.cols - 1);
          const below = [rule, '  F5.2 H \u2022 55%', ...Array.from({ length: count }, (_, i) => `  \u25cb agent ${i + 1}`)];
          const rows = ['\u25cf Done.', '', rule, '\u276f\u00a0', ...below];
          term.write(`\x1b[2J\x1b[${term.rows - rows.length + 1};1H${rows.join('\r\n')}\x1b[?25h\x1b[${term.rows - below.length};3H`, () => done(below.length));
        }), extra);
        await modeIs(page, 'open');
        await onPrompt(page, under);
        near((await place(page)).b.height, (await screenOf(page)).cell, 0.6, `a footer of ${under} rows: one row`);
        if (extra === 9) await shot(page, 'phone-tall-footer');
      }
      await context.close();
    }

    // ── The switch off: the classic bottom bar of a phone, with its key row and tools row; on again from the More menu ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { viewport: { width: 390, height: 760 }, touch: true, storage: { ...CLEAR, 'h5-input-block': 'off' } });
      await page.waitForTimeout(300);
      await drawFooter(page, 0);
      const off = await page.evaluate(() => ({ block: document.getElementById('h5-bottom').getAttribute('data-block'), keys: document.querySelectorAll('#h5-keys').length, tools: getComputedStyle(document.getElementById('h5-actions')).visibility, mark: document.querySelectorAll('#h5-row-prompt').length, draft: document.querySelectorAll('[data-action="draft"]').length }));
      assert.deepEqual(off, { block: null, keys: 1, tools: 'visible', mark: 0, draft: 1 }, 'the classic bar');
      await page.locator('#h5-header-more').tap();
      const item = page.locator('#h5-input-block');
      await item.waitFor({ state: 'visible' });
      assert.equal(await item.getAttribute('aria-checked'), 'false');
      await page.waitForTimeout(400); // the menu has grown to its size
      const box = await item.boundingBox();
      assert.ok(box.height >= 43.5, `a 44px row in touch input mode (${box.height})`);
      await shot(page, 'phone-switch');
      await item.tap();
      assert.equal(await item.getAttribute('aria-checked'), 'true');
      await page.keyboard.press('Escape');
      await modeIs(page, 'open');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#h5-keys').length), 0, 'the key row is gone with the switch on');
      await context.close();
    }

    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('input row (phone) browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
